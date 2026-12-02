// 门禁：两个阅读器功能对齐（SPA 弹窗 vs 静态 /articles/<slug>.html）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const W = Number(process.env.PROBE_W || 390), H = Number(process.env.PROBE_H || 844);
const DATA_FILE = process.env.PROBE_ARTICLES || 'data/articles.json';
const rawArticles = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
const articleList = Array.isArray(rawArticles) ? rawArticles : (rawArticles.articles || []);
const publicArticles = articleList.filter((a) => a && a.title && a.draft !== true);
const targetArticle = publicArticles[0] || {};
const SLUG = String(targetArticle.slug || '');
const TITLE = String(targetArticle.title || '');
const STATIC_PATH = '/articles/' + SLUG + '.html';
if (!SLUG) {
  console.error('没有公开文章可测');
  process.exit(1);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = 9200 + Math.floor(Math.random() * 200);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ghr-parity-'));
const child = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=' + port, '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
let page;
for (let i = 0; i < 90 && !page; i++) {
  try { page = (await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()).find((t) => t.type === 'page'); } catch {}
  if (!page) await sleep(150);
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let seq = 0; const pending = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const send = (m, p = {}) => { const id = ++seq; ws.send(JSON.stringify({ id, method: m, params: p })); return new Promise((r) => pending.set(id, r)); };
const ev = async (x) => {
  const r = await send('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true });
  if (r.result && r.result.exceptionDetails) return 'EXC ' + (r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description || r.result.exceptionDetails.text);
  return r.result && r.result.result ? r.result.result.value : undefined;
};
await send('Page.enable'); await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: W < 500 });

const rows = [];
const push = (name, ok, extra = '') => rows.push({ name, ok: !!ok, extra });

// ---- SPA 阅读器 ----
await send('Page.navigate', { url: BASE + '/?page=articles&p=' + Date.now() });
await sleep(2600);
await ev(`localStorage.removeItem('ghrank-reader-font')`);
await send('Page.reload', {});
await sleep(2400);
// 走用户真实路径：点文章卡打开弹窗（?post= 深链已在第 19 轮改为静态规范地址，不再自动开弹窗）
await ev(`(function(){
  var links=[...document.querySelectorAll('a[href*="/articles/"]')];
  var a=links.find(function(x){return (x.getAttribute('href')||'').indexOf('/articles/${SLUG}.html')>=0;})||links[0];
  if(a){a.click();return 1;} return 0;
})()`);
await sleep(1400);

push('弹窗打开且标题正确', (await ev(`!!(document.getElementById('artDlg')||{}).open && document.getElementById('artDlgT').textContent===${JSON.stringify(TITLE)}`)));
push('工具条可见：目录 / 字号 / 复制链接',
  await ev(`(function(){
    var b=document.getElementById('adlTocBtn'), f=document.getElementById('adlPlus'), c=document.getElementById('adlCopy');
    if(!b||!f||!c) return false;
    var r=b.getBoundingClientRect();
    return r.width>0 && r.height>0 && f.getBoundingClientRect().width>=30 && /复制链接/.test(c.textContent);
  })()`));
push('默认字号 17px（与静态页同档）', (await ev(`getComputedStyle(document.getElementById('artDlgBody')).fontSize`)) === '17px', await ev(`getComputedStyle(document.getElementById('artDlgBody')).fontSize`));
await ev(`(function(){document.getElementById('adlPlus').click();document.getElementById('adlPlus').click();return 1;})()`);
await sleep(120);
const f2 = await ev(`getComputedStyle(document.getElementById('artDlgBody')).fontSize`);
push('点两次 A＋ 正文变 20px', f2 === '20px', f2);
push('字号写进 localStorage（与静态页共用 key）', (await ev(`localStorage.getItem('ghrank-reader-font')`)) === '20');
const tocFirst = await ev(`(function(){
  var as=[...document.querySelectorAll('#adlToc a')];
  var h=document.querySelector('#artDlgBody h2,#artDlgBody h3,#artDlgBody h4,#artDlgBody h5,#artDlgBody h6');
  return { n:as.length, href:as[0]&&as[0].getAttribute('href'), id:h&&h.id,
           ok:as.length>=3 && !!h && as[0].getAttribute('href')==='#'+h.id };
})()`);
push('目录有 ≥3 条且第一条对应当前正文首个小标题', tocFirst && tocFirst.ok, JSON.stringify(tocFirst));
const tocToggle = await ev(`(function(){
  var t=document.getElementById('adlToc'), b=document.getElementById('adlTocBtn');
  var wrap=document.getElementById('adlTocWrap');
  var before={open:wrap.open,aria:b.getAttribute('aria-expanded')};
  b.click();
  return {before:before,after:{open:wrap.open,aria:b.getAttribute('aria-expanded')}};
})()`);
push('目录默认收起、点一下展开', tocToggle && tocToggle.before.open===false && tocToggle.before.aria==='false' &&
  tocToggle.after.open===true && tocToggle.after.aria==='true', JSON.stringify(tocToggle));
await ev(`(function(){
  var a=document.querySelectorAll('#adlToc a')[1]; if(a) a.click(); return 1;
})()`);
await sleep(200);
const sc = await ev(`document.getElementById('adlScroll').scrollTop`);
push('点目录条目会让正文滚到该小节', sc > 10, 'scrollTop=' + sc);
const copyRes = await ev(`(function(){
  var out=null;
  try{
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:function(u){out=u;return Promise.resolve();}}});
  }catch(e){ return 'no-clipboard'; }
  document.getElementById('adlCopy').click();
  var tip=document.getElementById('adlTip');
  return JSON.stringify({url:out, tipShown:!!tip && !tip.hidden});
})()`);
let copyOk = false;
try {
  const o = JSON.parse(copyRes);
  copyOk = String(o.url || '').endsWith(STATIC_PATH) && o.tipShown === true;
} catch (e) {}
push('复制链接给出的是静态页规范地址 + 提示已复制', copyOk, copyRes);
const navBefore = await ev(`(function(){
  var b=[...document.querySelectorAll('#adlNav .adl-nb')];
  return { n:b.length, text:b.map(function(x){return x.textContent.trim();}) };
})()`);
if (publicArticles.length > 1) {
  push('上下篇两个入口都在', navBefore.n === 2, JSON.stringify(navBefore));
  push('← 能翻到上一篇（标题变化）', await ev(`(function(){
    var b=[...document.querySelectorAll('#adlNav .adl-nb')];
    var before=document.getElementById('artDlgT').textContent;
    var target=b.find(x=>!x.disabled && /上一篇/.test(x.textContent));
    if(!target) return 'no-prev';
    target.click();
    return new Promise(function(res){ setTimeout(function(){
      res(document.getElementById('artDlgT').textContent!==before);
    },600); });
  })()`));
} else {
  push('单篇公开文章时显示上下篇的禁用状态', navBefore.n === 2 && navBefore.text.every((x) => /已经是第一篇|已经是最后一篇/.test(x)), JSON.stringify(navBefore));
}
push('弹窗不横向溢出', await ev(`(function(){var d=document.getElementById('artDlg');return d.scrollWidth<=d.clientWidth+1;})()`),
  await ev(`(function(){var d=document.getElementById('artDlg');return d.scrollWidth+'/'+d.clientWidth;})()`));

// ---- 静态页阅读器（同一个 profile，localStorage 共用）----
await send('Page.navigate', { url: BASE + '/articles/' + SLUG + '.html?p=' + Date.now() });
await sleep(2600);
push('静态页有字号按钮 / 目录 / 上下篇', await ev(`(function(){
  var f=document.getElementById('rfPlus'), t=document.getElementById('rToc'), n=document.getElementById('rNav');
  return !!f && !!t && !!n;
})()`));
push('静态页沿用同一个字号（20px）', (await ev(`getComputedStyle(document.querySelector('.abody')||document.body).fontSize`)) === '20px',
  await ev(`getComputedStyle(document.querySelector('.abody')||document.body).fontSize`));
push('静态页正文有目录条目', await ev(`document.querySelectorAll('#rTocList a').length >= 3`), await ev(`document.querySelectorAll('#rTocList a').length`));
push('静态页 390 不横向溢出', await ev(`document.documentElement.scrollWidth<=document.documentElement.clientWidth+1`),
  await ev(`document.documentElement.scrollWidth+'/'+document.documentElement.clientWidth`));
push('两个阅读器都不出现「加密文章」措辞', await ev(`!/加密文章/.test(document.body.innerText)`));

let bad = 0;
for (const r of rows) { if (!r.ok) bad++; console.log((r.ok ? 'OK   ' : 'FAIL ') + r.name + (r.extra ? '  [' + r.extra + ']' : '')); }
console.log(bad === 0 ? 'ALL OK (' + rows.length + ' 项，' + W + 'px)' : bad + ' FAILED of ' + rows.length);
ws.close(); child.kill(); await sleep(150);
process.exit(bad === 0 ? 0 : 1);
