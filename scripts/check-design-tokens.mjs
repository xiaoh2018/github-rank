// 门禁：四个页面共用一套版式 token（间距 / 描边 / 焦点环 / 行高），
// 卡片悬停只在「允许动效」时抬起，reduce 用户完全不位移。
// 本地：真浏览器量计算值；线上：只读首页源码（后台口令无关）。
import fs from 'node:fs';
import { openCdp, runner } from './lib/cdp.mjs';

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = !!process.env.PROBE_BASE;
const rows = [];
const KEYS = ['--space-1', '--space-2', '--space-3', '--space-4', '--space-5', '--space-6', '--row-pad-y', '--row-pad-x', '--card-gap', '--hairline', '--focus-ring'];
const PAGES = ['index.html', 'faq.html', 'articles.html'];

const done = () => {
  runner(rows.map(([name, ok, extra]) => ({ name, ok: !!ok, extra })));
  process.exit(rows.some((r) => !r[1]) ? 1 : 0);
};

if (REMOTE) {
  const html = await (await fetch(BASE + '/')).text();
  rows.push(['首页有版式 token 块', KEYS.every((k) => html.includes(k + ':')), '']);
  rows.push(['卡片用 token 定 padding 和 gap', /\.item\{[^}]*padding:var\(--row-pad-y\) var\(--row-pad-x\)[^}]*gap:var\(--card-gap\)/.test(html), '']);
  rows.push(['焦点环用 token', html.includes('box-shadow:var(--focus-ring)'), '']);
  done();
}

// ---------- 静态：三页 token 必须同名同值 ----------
function tokensOf(file) {
  const src = fs.readFileSync(file, 'utf8');
  const i = src.indexOf(':root{');
  if (i < 0) return {};
  const end = src.indexOf('}', i);
  const body = src.slice(i + 6, end);
  const map = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    if (!(m[1] in map)) map[m[1]] = m[2].trim();
  }
  return map;
}
const maps = {};
for (const f of PAGES) maps[f] = tokensOf(f);
rows.push(['三页都有完整 token 块', PAGES.every((f) => KEYS.every((k) => k in maps[f])), PAGES.map((f) => f + ':' + KEYS.filter((k) => k in maps[f]).length).join(' ')]);
const drift = [];
for (const k of KEYS) {
  const vals = PAGES.map((f) => maps[f][k]);
  if (new Set(vals).size > 1) drift.push(k + '=' + vals.join('/'));
}
rows.push(['三页 token 取值一致', drift.length === 0, drift.join(' ') || '一致']);

const src = Object.fromEntries(PAGES.map((f) => [f, fs.readFileSync(f, 'utf8')]));
const useCount = (f, needle) => src[f].split(needle).length - 1;
rows.push(['首页信封线/描边走 token', useCount('index.html', 'var(--hairline)') >= 2, useCount('index.html', 'var(--hairline)')]);
rows.push(['问答页描边走 token', useCount('faq.html', 'var(--hairline)') >= 3, useCount('faq.html', 'var(--hairline)')]);
rows.push(['文章页描边走 token', useCount('articles.html', 'var(--hairline)') >= 2, useCount('articles.html', 'var(--hairline)')]);
rows.push(['卡片 padding 不再硬编码', !/\.item\{[^}]*padding:14px 16px/.test(src['index.html']), '']);
rows.push(['悬停微抬只在 no-preference 里', /prefers-reduced-motion:no-preference\)\{[\s\S]*?#list \.item:hover\{translate:0 -1px\}/.test(src['index.html']), '']);
rows.push(['reduce 有兜底（不做位移）', src['index.html'].includes('prefers-reduced-motion:reduce'), '']);

// ---------- 浏览器：量计算值 ----------
const cdp = await openCdp({ width: 1440, height: 1000 });
await cdp.init({ cacheDisabled: true });
const js = (s) => cdp.js(s);
await cdp.goto(BASE + '/', 2600);

const box = await js(`(function(){
  var it = document.querySelector('#list .item');
  if (!it) return null;
  var cs = getComputedStyle(it), r = it.getBoundingClientRect();
  return { pad: cs.paddingTop + ' ' + cs.paddingRight + ' ' + cs.paddingBottom + ' ' + cs.paddingLeft,
           gap: cs.columnGap, bw: cs.borderTopWidth, x: r.x + r.width / 2, y: r.y + r.height / 2 };
})()`);
rows.push(['卡片 padding 仍是 14px 16px', !!box && box.pad === '14px 16px 14px 16px', box ? box.pad : '没有卡片']);
rows.push(['卡片列间距仍是 12px', !!box && (box.gap === '12px' || box.gap === 'normal'), box ? box.gap : '']);
rows.push(['卡片描边仍是 1px', !!box && box.bw === '1px', box ? box.bw : '']);

if (box) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
  await new Promise((r) => setTimeout(r, 600));
  const hov = await js(`(function(){
    var it = document.querySelector('#list .item');
    var cs = getComputedStyle(it);
    return { tf: cs.translate, dur: cs.transitionDuration };
  })()`);
  rows.push(['悬停抬起 1px（translate 0 -1px）', !!hov && /^-?\d*\.?\d*px -1px$|^0px -1px$/.test(String(hov.tf).trim()), hov ? hov.tf : '']);
  rows.push(['悬停过渡 0.15s', !!hov && /0\.15s/.test(hov.dur), hov ? hov.dur : '']);

  await js(`(function(){
    var a = document.querySelector('#list .item a[href]');
    if (a) a.focus();
    return !!a;
  })()`);
  // 焦点环是 box-shadow 过渡来的，立刻读会读到过渡中间态（第三层还是透明零值）
  await new Promise((r) => setTimeout(r, 320));
  const ring = await js(`(function(){
    var item = document.querySelector('#list .item');
    return item.matches(':focus-within') ? getComputedStyle(item).boxShadow : 'NO-FOCUS-WITHIN';
  })()`);
  rows.push(['焦点环 3px（来自 token）', typeof ring === 'string' && /3px/.test(ring), (ring || '').slice(0, 96)]);
}

// ---------- reduce：同样悬停，不应位移 ----------
await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
await cdp.goto(BASE + '/', 2200);
const rbox = await js(`(function(){
  var it = document.querySelector('#list .item');
  if (!it) return null;
  var r = it.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
})()`);
if (rbox) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rbox.x, y: rbox.y });
  await new Promise((r) => setTimeout(r, 600));
  const rtf = await js(`getComputedStyle(document.querySelector('#list .item')).translate`);
  rows.push(['reduce 下悬停不位移', rtf === 'none' || /^0px( 0px)?$/.test(String(rtf).trim()), String(rtf)]);
} else {
  rows.push(['reduce 下悬停不位移', false, '没有卡片']);
}

// ---------- 390 不横向溢出 ----------
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await cdp.goto(BASE + '/', 2200);
const m = await js(`({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, n: document.querySelectorAll('#list .item').length })`);
rows.push(['390 不横向溢出', !!m && m.sw <= m.cw + 1 && m.n > 0, m ? JSON.stringify({ sw: m.sw, cw: m.cw, n: m.n }) : '']);

await cdp.close();
done();
