// 阅读闭环门禁：稍后阅读、正文进度恢复、读完标记、独立清除进度。
import { openCdp } from './lib/cdp.mjs';

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8126';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rows = [];
const check = (name, ok, detail) => {
  rows.push({ name, ok: !!ok, detail });
  console.log((ok ? 'OK   ' : 'FAIL ') + name + (detail === undefined ? '' : '  [' + JSON.stringify(detail) + ']'));
};

const articles = await (await fetch(BASE + '/data/articles.json?t=' + Date.now())).json();
const art = (Array.isArray(articles) ? articles : []).find((x) => x && x.draft !== true && String(x.body || '').trim());
if (!art) throw new Error('没有可测试的公开文章');
const key = String(art.slug || art.id);

const cdp = await openCdp({ width: 900, height: 700, mobile: false });
const js = (expr) => cdp.js(expr);
const lib = async () => js("JSON.parse(localStorage.getItem('ghrank:library:v4') || 'null')");

try {
  await cdp.init();
  await cdp.goto(BASE + '/articles?t=' + Date.now(), 2200);
  await js('localStorage.clear(); location.reload()');
  await wait(2000);

  const card = await js(`(function(){
    var c=document.querySelector('#cards .acard[data-id="${art.id}"]');
    var b=c&&c.querySelector('[data-later]');
    if(b) b.click();
    var now=c&&c.querySelector('[data-later]');
    var next=JSON.parse(localStorage.getItem('ghrank:library:v4')||'null');
    return {
      exists:!!c,
      pressed:now?now.getAttribute('aria-pressed'):'',
      stored:next&&next.articles||[]
    };
  })()`);
  check('稍后阅读可添加并写进统一资料库', card.exists && card.pressed === 'true' && card.stored.some((x) => x.key === key), card);

  await cdp.send('Page.reload');
  await wait(2000);
  const persisted = await js(`(function(){
    var c=document.querySelector('#cards .acard[data-id="${art.id}"]');
    var b=c&&c.querySelector('[data-later]');
    var resume=document.getElementById('resumeCard');
    return {
      visible:!!resume&&!resume.hidden&&/稍后阅读|继续阅读/.test(resume.textContent),
      on:!!b&&b.getAttribute('aria-pressed')==='true'
    };
  })()`);
  check('刷新后稍后阅读保留并显示继续入口', persisted.visible && persisted.on, persisted);

  await js(`document.querySelector('#cards .acard[data-id="${art.id}"]').click()`);
  await wait(1200);
  const opened = await js(`(function(){
    var data=JSON.parse(localStorage.getItem('ghrank:library:v4')||'null');
    return {open:!document.getElementById('reader').hidden,item:data&&data.reading&&data.reading['${key}']};
  })()`);
  check('打开阅读器不会误标已读', opened.open && (!opened.item || opened.item.read !== true), opened);

  await js(`(function(){
    var ab=document.querySelector('#reader .abody');
    var top=ab.getBoundingClientRect().top+scrollY;
    var h=ab.getBoundingClientRect().height;
    scrollTo(0,top+h*0.45-innerHeight*0.5);
  })()`);
  await wait(500);
  const mid = await lib();
  check('滚到正文中段会保存约一半进度', mid && mid.reading[key] && mid.reading[key].progress > 0.25 && mid.reading[key].progress < 0.8, mid && mid.reading[key]);

  await js(`history.back()`);
  await wait(700);
  await js(`document.querySelector('#cards .acard[data-id="${art.id}"]').click()`);
  await wait(1200);
  const resumed = await js(`(function(){
    var ab=document.querySelector('#reader .abody');
    var top=ab.getBoundingClientRect().top+scrollY;
    return {progress:scrollY>top+80, y:scrollY, top:top};
  })()`);
  check('再次打开会恢复上次阅读位置', resumed.progress, resumed);

  await js(`(function(){
    var ab=document.querySelector('#reader .abody');
    scrollTo(0,ab.getBoundingClientRect().bottom+scrollY);
  })()`);
  await wait(650);
  const done = await lib();
  check('读到正文底部后标记已读', done && done.reading[key] && done.reading[key].read === true && done.reading[key].progress >= 0.96, done && done.reading[key]);
  check('已读后自动移出稍后阅读', done && !done.articles.some((x) => x.key === key), done && done.articles);

  await cdp.send('Page.navigate', { url: BASE + '/?t=' + Date.now() });
  await wait(1800);
  await js("document.getElementById('btnSettings').click()");
  await wait(300);
  const named = await js(`(function(){
    var d=document.getElementById('localWrap'); if(d)d.open=true;
    return {
      labels:[...document.querySelectorAll('#localBox .local-name')].map(function(x){return x.textContent;}),
      clear:!!document.getElementById('readingClear'),
      help:(document.getElementById('readingMsg')||{}).textContent||''
    };
  })()`);
  check('设置页能识别统一资料库与导航本地键', ['文章与导航资料库','常用导航站点','最近使用的导航站点'].every((x) => named.labels.includes(x)), named.labels);
  check('设置页提供独立清空阅读进度入口并说明保留稍后阅读', named.clear && /保留稍后阅读/.test(named.help), named);

  await js(`(function(){
    var data=JSON.parse(localStorage.getItem('ghrank:library:v4')||'{}');
    data.articles=[{key:'${key}',id:'${art.id}',slug:'${art.slug || ''}',title:'${String(art.title).replace(/'/g, "\\'")}',savedAt:Date.now(),date:'${art.date || ''}',category:'${art.category || ''}'}];
    data.reading={}; data.reading['${key}']={progress:0.5,read:false,title:'x',lastReadAt:Date.now()};
    localStorage.setItem('ghrank:library:v4',JSON.stringify(data));
    window.confirm=function(){return true;};
    document.getElementById('readingClear').click();
  })()`);
  await wait(300);
  const cleared = await lib();
  check('清空阅读进度不会删除稍后阅读', cleared && cleared.articles.some((x) => x.key === key) && Object.keys(cleared.reading).length === 0, cleared);

  const overflow = await js('({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth})');
  check('900px 设置页无横向溢出', overflow.sw <= overflow.cw + 1, overflow);
} finally {
  await cdp.close();
}

const bad = rows.filter((row) => !row.ok).length;
console.log(bad ? '\n' + bad + ' FAILED of ' + rows.length : '\nALL OK (' + rows.length + ')');
process.exit(bad ? 1 : 0);
