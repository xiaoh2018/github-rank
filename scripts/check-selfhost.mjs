// 自托管清单页（/selfhost）：数据、渲染、筛选、深链、窄屏、Worker 路由白名单
import fs from 'node:fs';
import { openCdp } from './lib/cdp.mjs';

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = !!process.env.PROBE_BASE;
const rows = [];
const push = (label, ok, detail) => rows.push({ label, ok: !!ok, detail: detail === undefined ? '' : String(detail) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (REMOTE) {
  const page = await fetch(BASE + '/selfhost');
  const html = await page.text();
  push('/selfhost 返回 HTML 页面', page.status === 200 && /text\/html/.test(page.headers.get('content-type') || ''), page.status);
  push('标题是「自托管清单」', /<title>[^<]*自托管清单/.test(html), (html.match(/<title>([^<]*)<\/title>/) || [])[1]);
  push('页面不依赖首页 bundle（独立页）', !/js\/bundle\.js/.test(html));
  const data = await fetch(BASE + '/data/selfhost.js');
  const js = await data.text();
  push('数据文件可用且是 JS', data.status === 200 && /javascript/.test(data.headers.get('content-type') || ''), data.status);
  push('数据里有 __SELFHOST__ 与 items', js.includes('window.__SELFHOST__') && js.includes('"items"'), js.length + ' bytes');
  const sm = await (await fetch(BASE + '/sitemap.xml')).text();
  push('sitemap 收录 /selfhost', /<loc>[^<]*\/selfhost<\/loc>/.test(sm));
  finish();
}

// ---- 本地：源码与数据契约
const workerSrc = fs.readFileSync('worker.js', 'utf8');
push('Worker 白名单放行 /selfhost 与数据文件',
  workerSrc.includes("'/selfhost': ['selfhost.html'") && workerSrc.includes("'/data/selfhost.js'") && workerSrc.includes("'/data/selfhost.json'"));
push('页面路由名单 PAGE_ROUTES 含 /selfhost（否则会掉进 js/css 缓存档）', /PAGE_ROUTES = \[[^\]]*'\/selfhost'/.test(workerSrc));
push('sitemap 里有 /selfhost 一行', /\/selfhost<\/loc>/.test(workerSrc));
const idx = fs.readFileSync('index.html', 'utf8');
push('首页主导航有「自托管」入口', /class="mnav" href="\/selfhost"/.test(idx));
push('自动化里有同步步骤（Actions 会更新清单）', fs.readFileSync('.github/workflows/update-data.yml', 'utf8').includes('sync-selfhost.mjs'));

const payload = JSON.parse(fs.readFileSync('data/selfhost.json', 'utf8'));
push('数据规模合理（条目 ≥ 800、小节 ≥ 50）', payload.items.length >= 800 && payload.sections.length >= 50, payload.items.length + ' 条 / ' + payload.sections.length + ' 节');
push('条目带仓库名的过千（星标才查得准）', payload.withRepo >= 800, payload.withRepo + ' 条有仓库');
const sorted = payload.items.every((a, i, arr) => i === 0 || (arr[i - 1].s || 0) >= (a.s || 0));
push('条目按星标降序', sorted);
push('描述里不再混进许可证/平台标记', payload.items.slice(0, 60).every((it) => !/\s(MIT|GPL-\d|Apache-\d|Docker)\s*$/.test(it.d || '')), (payload.items[0] || {}).d);

// 深链测试用「条目最多的小节 + 该小节第一个项目」，避免写死名字随清单变动就红
const topSec = payload.sections.slice().sort((a, b) => b.c - a.c)[0].n;
const sampleItem = payload.items.find((it) => it.sec === topSec) || payload.items[0];
const deepUrl = '/selfhost?q=' + encodeURIComponent(sampleItem.n) + '&sec=' + encodeURIComponent(topSec);

// ---- 本地：真浏览器
const cdp = await openCdp({ width: 1440, height: 1000 });
try {
  await cdp.send('Page.navigate', { url: BASE + '/selfhost' });
  await sleep(2500);

  const first = await cdp.js(`(function(){
    var rows=[].slice.call(document.querySelectorAll('#list .sh'));
    var a=rows[0]? rows[0].querySelector('.sh-name'): null;
    return {n:rows.length, name:a? a.textContent.trim(): '', stars:(rows[0]? (rows[0].querySelector('.sh-stars')||{}).textContent||'':''), count:(document.getElementById('count')||{}).textContent||''};
  })()`);
  push('清单渲染出来（首批 ≥ 40 行）', first.n >= 40, JSON.stringify(first).slice(0, 160));
  push('首行有名字与星标', !!first.name && /★/.test(first.stars), first.name + ' ' + first.stars);
  push('顶部说明总数', /共 1\d{3} 个/.test(first.count), first.count);

  // 搜索过滤
  await cdp.js(`(function(){var q=document.getElementById('q');q.value='ollama';q.dispatchEvent(new Event('input',{bubbles:true}));return 1})()`);
  await sleep(400);
  const hit = await cdp.js(`(function(){
    var rows=[].slice.call(document.querySelectorAll('#list .sh'));
    return {n:rows.length, all:rows.every(function(r){return /ollama/i.test(r.textContent)}), count:(document.getElementById('count')||{}).textContent||''};
  })()`);
  push('搜 ollama 只剩相关条目', hit.n > 0 && hit.n < first.n && hit.all, JSON.stringify(hit).slice(0, 160));
  push('筛选后说明里带「筛出 N 个」', /筛出 \d+ 个/.test(hit.count), hit.count);

  // 地址栏可分享
  const url1 = await cdp.js('location.search');
  push('关键词写进地址（可分享）', /[?&]q=ollama/.test(url1), url1);

  await cdp.js('(function(){location.href=' + JSON.stringify(BASE + deepUrl) + ';return 1})()');
  await sleep(2500);
  const deep = await cdp.js(
    '(function(){var wantQ=' + JSON.stringify(sampleItem.n) + ',wantSec=' + JSON.stringify(topSec) + ';' +
    'var rows=[].slice.call(document.querySelectorAll("#list .sh"));' +
    'var secs=rows.map(function(r){var s=r.querySelector(".sh-sec");return s? s.textContent.trim():""});' +
    'return {q:(document.getElementById("q")||{}).value||"",sec:(document.getElementById("sec")||{}).value||"",n:rows.length,' +
    'only:secs.every(function(s){return s===wantSec}),wantQ:wantQ,wantSec:wantSec};})()'
  );
  push('深链把关键词和小节都填回去', deep.q === sampleItem.n && deep.sec === topSec, JSON.stringify({ q: deep.q, sec: deep.sec, wantQ: sampleItem.n, wantSec: topSec }));
  push('深链筛出的条目都在该小节里', deep.n > 0 && deep.only, deep.n + ' 行');

  // 小节下拉
  await cdp.js(`(function(){location.href='/selfhost';return 1})()`);
  await sleep(2500);
  const secPick = await cdp.js(`(function(){
    var sel=document.getElementById('sec');
    var opt=sel.options[1];
    sel.value=opt.value; sel.dispatchEvent(new Event('change',{bubbles:true}));
    return {want:opt.value};
  })()`);
  await sleep(400);
  const secOk = await cdp.js(
    '(function(){var want=' + JSON.stringify(secPick.want) + ';' +
    'var rows=[].slice.call(document.querySelectorAll("#list .sh"));' +
    'var secs=rows.map(function(r){var s=r.querySelector(".sh-sec");return s? s.textContent.trim():""});' +
    'return {want:want,n:rows.length,only:secs.every(function(s){return s===want}),secs:secs.slice(0,3)};})()'
  );
  push('选小节后只显示该小节', secOk.n > 0 && secOk.only, JSON.stringify(secOk).slice(0, 160));
  push('每行都标了小节', (secOk.secs || []).length > 0, (secOk.secs || []).join(' / '));

  // 再看 80 个
  await cdp.js(`(function(){location.href='/selfhost';return 1})()`);
  await sleep(2500);
  const before = await cdp.js(`document.querySelectorAll('#list .sh').length`);
  await cdp.js(`(function(){var b=document.getElementById('more'); if(b && !b.hidden) b.click(); return 1})()`);
  await sleep(300);
  const after = await cdp.js(`(function(){return {n:document.querySelectorAll('#list .sh').length, more:(document.getElementById('more')||{}).textContent||''}})()`);
  push('「再看 80 个」能增量加载', after.n >= before + 70, before + ' → ' + after.n + ' | ' + after.more);

  // 窄屏
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(600);
  const narrow = await cdp.js(`({sw:document.documentElement.scrollWidth, cw:document.documentElement.clientWidth, rows:document.querySelectorAll('#list .sh').length})`);
  push('390 宽不横向溢出', narrow.sw <= narrow.cw + 1, JSON.stringify(narrow));
  push('390 宽仍然有内容', narrow.rows >= 5, narrow.rows + ' 行');

  // 主题按钮
  const theme = await cdp.js(`(function(){
    var b=document.getElementById('btnTheme'); if(!b) return {btn:false};
    var before=document.documentElement.getAttribute('data-theme');
    b.click();
    return {btn:true, before:before, after:document.documentElement.getAttribute('data-theme')};
  })()`);
  push('主题按钮可切换配色', theme.btn && theme.before !== theme.after, JSON.stringify(theme));

  // 回榜单入口
  const back = await cdp.js(`document.querySelectorAll('a[href="/"].btn').length + document.querySelectorAll('.mnav[href="/"]').length`);
  push('页面上有回榜单的入口', back > 0, back);
} finally {
  await cdp.close();
}
finish();

function finish() {
  let bad = 0;
  for (const r of rows) {
    if (!r.ok) bad++;
    console.log((r.ok ? 'OK   ' : 'FAIL ') + r.label + (r.detail ? '  → ' + r.detail : ''));
  }
  console.log('');
  console.log(bad ? bad + ' FAILED of ' + rows.length : 'ALL OK (' + rows.length + ')  @' + BASE + (REMOTE ? ' (REMOTE)' : ''));
  process.exit(bad ? 1 : 0);
}
