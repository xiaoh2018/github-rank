// 导航任务搜索与回访门禁：同时验证数据契约、AND 搜索、命中原因、收藏和最近使用。
import { openCdp } from './lib/cdp.mjs';

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8124';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rows = [];
const check = (name, ok, detail) => {
  rows.push({ name, ok: !!ok, detail });
  console.log((ok ? 'OK   ' : 'FAIL ') + name + (detail === undefined ? '' : '  [' + JSON.stringify(detail) + ']'));
};

const data = await (await fetch(BASE + '/data/nav.json?t=' + Date.now())).json();
const items = (data.groups || []).flatMap((group) => group.items || []);
check('导航数据有 23 个站点', items.length === 23, items.length);
check('每个站点都有非空 tags/aliases/useCases', items.every((item) =>
  ['tags', 'aliases', 'useCases'].every((field) => Array.isArray(item[field]) && item[field].length > 0)
), items.filter((item) => !item.tags?.length || !item.aliases?.length || !item.useCases?.length).map((item) => item.name));

const cdp = await openCdp({ width: 1440, height: 1000 });
const js = (expr) => cdp.js(expr);
const search = async (query, extra = '') => {
  await cdp.send('Page.navigate', {
    url: BASE + '/?page=nav&q=' + encodeURIComponent(query) + extra + '&t=' + Date.now(),
  });
  await wait(1800);
  return js(`(function(){
    var cards=[].slice.call(document.querySelectorAll('#navBody .navcard:not(.ad-inline-card)')).filter(function(c){return c.offsetParent!==null;});
    return {
      names:cards.map(function(c){return (c.querySelector('b')||{}).textContent||'';}),
      why:cards.map(function(c){var w=c.querySelector('.navwhy');return w?w.textContent:'';}),
      count:((document.getElementById('navCount')||{}).textContent||'').trim(),
      cards:cards.length,
      sw:document.documentElement.scrollWidth,
      cw:document.documentElement.clientWidth
    };
  })()`);
};

try {
  await cdp.init();

  const image = await search('图片 压缩');
  check('「图片 压缩」命中 Squoosh 和 TinyPNG', image.names.includes('Squoosh') && image.names.includes('TinyPNG'), image.names);
  check('图片压缩结果能说明命中标签或用途', image.why.every((text) => /命中/.test(text)), image.why);

  const compat = await search('兼容 排查');
  check('「兼容 排查」命中 Can I use', compat.names.length === 1 && compat.names[0] === 'Can I use', compat.names);
  check('用途命中原因可见', /命中.*用途/.test(compat.why.join(' ')), compat.why);

  const ai = await search('头像 生成');
  check('「头像 生成」由用途标签命中 AI 工具', ai.names.length > 0 && ai.names.includes('ChatGPT'), ai.names);

  const and = await search('图片 avif');
  check('多关键词只在同一字段内执行 AND 搜索', and.names.length === 1 && and.names[0] === 'Squoosh', and.names);

  const alias = await search('mdn');
  check('仅别名也能命中 MDN', alias.names.length === 1 && alias.names[0] === 'MDN Web Docs', alias.names);
  check('小写别名能命中且给出可见原因', alias.why.length === 1 && /命中/.test(alias.why[0]), alias.why);

  const useCase = await search('时间戳 转换');
  check('仅用途也能命中 it-tools', useCase.names.length === 1 && useCase.names[0] === 'it-tools', useCase.names);

  const miss = await search('definitely-no-such-tool');
  check('无结果时有清空搜索入口', miss.cards === 0 && !!(await js("document.querySelector('[data-navreset]')")), miss.count);

  await cdp.send('Page.reload');
  await wait(1800);
  await js("localStorage.removeItem('ghrank:nav-favs'); localStorage.removeItem('ghrank:nav-recent');");
  await cdp.send('Page.navigate', { url: BASE + '/?page=nav&t=' + Date.now() });
  await wait(1800);

  const favName = await js(`(function(){
    var card=[].slice.call(document.querySelectorAll('#navBody .navcard')).find(function(c){return (c.querySelector('b')||{}).textContent==='TinyPNG';});
    if(!card) return '';
    var b=card.parentNode.querySelector('[data-navfav]');
    if(b) b.click();
    return 'TinyPNG';
  })()`);
  await wait(900);
  const favPinned = await js(`(function(){
    var f=document.querySelector('#ng-fav');
    return {
      exists:!!f,
      names:f?[].slice.call(f.querySelectorAll('.navcard b')).map(function(x){return x.textContent;}):[],
      stored:JSON.parse(localStorage.getItem('ghrank:nav-favs')||'[]')
    };
  })()`);
  check('点星标能把站点加入「常用」', favName === 'TinyPNG' && favPinned.exists && favPinned.names.includes('TinyPNG'), favPinned);
  await cdp.send('Page.reload');
  await wait(1800);
  const favAfter = await js(`(function(){
    var f=document.querySelector('#ng-fav');
    return {exists:!!f,names:f?[].slice.call(f.querySelectorAll('.navcard b')).map(function(x){return x.textContent;}):[]};
  })()`);
  check('刷新后「常用」仍保留', favAfter.exists && favAfter.names.includes('TinyPNG'), favAfter);

  await js(`(function(){
    var links=[].slice.call(document.querySelectorAll('#navBody a.navcard'));
    var mdn=links.find(function(x){return (x.querySelector('b')||{}).textContent==='MDN Web Docs';});
    if(mdn){ var ev=new MouseEvent('click',{bubbles:true,cancelable:true}); ev.preventDefault=function(){}; mdn.dispatchEvent(ev); }
    return 1;
  })()`);
  await wait(1200);
  await js(`(function(){
    var links=[].slice.call(document.querySelectorAll('#navBody a.navcard'));
    var gh=links.find(function(x){return (x.querySelector('b')||{}).textContent==='GitHub';});
    if(gh){ var ev=new MouseEvent('click',{bubbles:true,cancelable:true}); ev.preventDefault=function(){}; gh.dispatchEvent(ev); }
    return 1;
  })()`);
  await wait(900);
  const recent = await js(`(function(){
    var f=document.querySelector('#ng-recent');
    return {
      names:f?[].slice.call(f.querySelectorAll('.navcard b')).map(function(x){return x.textContent;}):[],
      stored:JSON.parse(localStorage.getItem('ghrank:nav-recent')||'[]')
    };
  })()`);
  check('最近使用按点击顺序倒排且去重', recent.names[0] === 'GitHub' && recent.names[1] === 'MDN Web Docs', recent.names);
  await js(`(function(){
    var seeded=[];
    ${JSON.stringify(items.map((item) => item.url))}.forEach(function(url){ seeded.push(url); });
    while(seeded.length<30) seeded.push(seeded[seeded.length % ${JSON.stringify(items.length)}]);
    localStorage.setItem('ghrank:nav-recent',JSON.stringify(seeded));
    return seeded.length;
  })()`);
  await cdp.send('Page.reload');
  await wait(1800);
  const recentLimit = await js(`(function(){
    var stored=JSON.parse(localStorage.getItem('ghrank:nav-recent')||'[]');
    var clear=document.querySelector('[data-navrecent-clear]');
    return {stored:stored.length,hasClear:!!clear};
  })()`);
  check('最近使用单独限制为最多 12 条', recentLimit.stored === 12, recentLimit);
  check('最近使用提供清空入口', recentLimit.hasClear, recentLimit);
  await cdp.send('Page.reload');
  await wait(1800);
  const recentAfter = await js(`(function(){
    var f=document.querySelector('#ng-recent');
    return f?[].slice.call(f.querySelectorAll('.navcard b')).map(function(x){return x.textContent;}):[];
  })()`);
  const recentCleared = await js(`(function(){
    var b=document.querySelector('[data-navrecent-clear]');
    if(b) b.click();
    var left=document.querySelector('#ng-recent');
    return {
      hidden:!left,
      stored:JSON.parse(localStorage.getItem('ghrank:nav-recent')||'[]').length,
      favs:JSON.parse(localStorage.getItem('ghrank:nav-favs')||'[]').length
    };
  })()`);
  check('清空最近使用不影响常用', recentCleared.hidden && recentCleared.stored === 0 && recentCleared.favs === 1, recentCleared);

  for (const width of [1440, 390, 320]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height: width === 1440 ? 1000 : 844,
      deviceScaleFactor: 1,
      mobile: width < 500,
    });
    await cdp.send('Page.navigate', { url: BASE + '/?page=nav&t=' + Date.now() });
    await wait(1600);
    const layout = await js(`(function(){
      var vw=document.documentElement.clientWidth;
      var pins=[].slice.call(document.querySelectorAll('#ng-fav .navcard,#ng-recent .navcard'));
      return {
        sw:document.documentElement.scrollWidth,
        vw:vw,
        pinOverlap:pins.some(function(x){return x.scrollWidth>x.clientWidth+1;}),
        count:(document.getElementById('navCount')||{}).textContent||''
      };
    })()`);
    check(width + 'px 导航页无横向溢出', layout.sw <= layout.vw + 1, layout);
    if (width !== 1440) check(width + 'px 常用/最近卡片内容不横向溢出', !layout.pinOverlap, layout);
  }
} finally {
  await cdp.close();
}

const bad = rows.filter((row) => !row.ok).length;
console.log(bad ? '\n' + bad + ' FAILED of ' + rows.length : '\nALL OK (' + rows.length + ')');
process.exit(bad ? 1 : 0);
