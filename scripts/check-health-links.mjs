import { openCdp } from './lib/cdp.mjs';
import process from 'node:process';
const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const PW = process.env.ADMIN_PW || 'dev';
const REMOTE = !!process.env.PROBE_BASE;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0;
const bad = [];
const ok = (label, cond, detail) => {
  if (cond) { pass++; console.log('OK   ' + label + (detail ? '  [' + detail + ']' : '')); }
  else { bad.push(label); console.log('FAIL ' + label + (detail ? '  [' + detail + ']' : '')); }
};
const post = async (body) => {
  const r = await fetch(BASE + '/api/links', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const probe = async (urls) => {
  const list2 = urls || ['http://127.0.0.1:8123/', 'http://127.0.0.1:8123/no-such-page-404'];
  const r = await fetch(BASE + '/api/links-probe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PW, urls: list2 }) });
  return r.json();
};
const list = async () => (await (await fetch(BASE + '/api/links?x=' + Date.now())).json()).links || [];
const NAMES = ['体检 · 能打开的站', '体检 · 打不开的站'];
const clean = async () => {
  let arr = await list();
  for (const n of NAMES) {
    arr = await list();
    const idx = arr.findIndex((l) => l.name === n);
    if (idx >= 0) await post({ password: PW, action: 'remove', index: idx });
  }
};

if (REMOTE) {
  const html = await (await fetch(BASE + '/admin?v=' + Date.now())).text();
  ok('线上后台把友链检查写进体检卡', html.includes('linksChecked') && html.includes("rows.push(healthRow('友链'"), '');
  ok('线上接口返回 linksChecked 字段', typeof (await (await fetch(BASE + '/api/health')).json()).linksChecked !== 'undefined', '');
} else {
  await clean();
  const before = await list();
  const h0 = await (await fetch(BASE + '/api/health')).json();
  ok('接口：健康检查里有 linksChecked 字段（没查过是 null）', 'linksChecked' in h0, JSON.stringify(h0.linksChecked));

  await post({ password: PW, action: 'add', name: NAMES[0], url: BASE + '/', desc: '' });
  await post({ password: PW, action: 'add', name: NAMES[1], url: BASE + '/no-such-page-404', desc: '' });
  const pr = await probe();
  ok('接口：探活写出「1 条打不开」的戳', pr.ok === true && pr.checkedAt && pr.checkedAt.bad === 1 && pr.checkedAt.count === 2, JSON.stringify(pr.checkedAt));
  const h1 = await (await fetch(BASE + '/api/health')).json();
  ok('接口：健康检查带上刚写下的戳', h1.linksChecked && h1.linksChecked.bad === 1 && h1.linksChecked.count === 2, JSON.stringify(h1.linksChecked));

  const cdp = await openCdp({ width: 1440, height: 900, onEvent: () => {} });
  const js = (e) => cdp.js(e);
  try {
    await cdp.init();
    await cdp.goto(BASE + '/admin', 1500);
    await js("sessionStorage.adminPw='dev';");
    await cdp.send('Page.reload');
    await wait(2600);
    const row = await js("(function(){var items=[].slice.call(document.querySelectorAll('#healthBox .status-item'));var hit=items.filter(function(it){var b=it.querySelector('b');return b && b.textContent.trim()==='友链';});if(!hit.length)return JSON.stringify({none:true});var it=hit[0];var dot=it.querySelector('.dot');return JSON.stringify({text:it.textContent.replace(/\\s+/g,' ').trim(), bad: dot?dot.classList.contains('bad'):null});})()");
    const r1 = JSON.parse(row);
    ok('体检卡里有一行「友链」，写明条数、上次检查和打不开的数量', !r1.none && r1.text.includes('共 2 条') && r1.text.includes('上次检查') && r1.text.includes('1 条打不开'), row);
    ok('有打不开的友链时这行亮红点', r1.bad === true, String(r1.bad));

    let arr = await list();
    const i404 = arr.findIndex((l) => l.name === NAMES[1]);
    await post({ password: PW, action: 'remove', index: i404 });
    await probe(['http://127.0.0.1:8123/']);
    await js("var b=document.getElementById('healthReload'); if(b) b.click();");
    await wait(2400);
    const row2 = await js("(function(){var items=[].slice.call(document.querySelectorAll('#healthBox .status-item'));var hit=items.filter(function(it){var b=it.querySelector('b');return b && b.textContent.trim()==='友链';});if(!hit.length)return JSON.stringify({none:true});var it=hit[0];var dot=it.querySelector('.dot');return JSON.stringify({text:it.textContent.replace(/\\s+/g,' ').trim(), bad: dot?dot.classList.contains('bad'):null});})()");
    const r2 = JSON.parse(row2);
    ok('都能打开时写「都能打开」且红点变绿', r2.text.includes('都能打开') && r2.bad === false, row2);

    await clean();
    await js("var b=document.getElementById('healthReload'); if(b) b.click();");
    await wait(2400);
    const row3 = await js("(function(){var items=[].slice.call(document.querySelectorAll('#healthBox .status-item'));var hit=items.filter(function(it){var b=it.querySelector('b');return b && b.textContent.trim()==='友链';});if(!hit.length)return JSON.stringify({none:true});var it=hit[0];var dot=it.querySelector('.dot');return JSON.stringify({text:it.textContent.replace(/\\s+/g,' ').trim(), bad: dot?dot.classList.contains('bad'):null});})()");
    ok('没有友链时说「还没有友链」', JSON.parse(row3).text.includes('还没有友链'), row3);

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await wait(600);
    const narrow = await js("JSON.stringify({sw:document.documentElement.scrollWidth, cw:document.documentElement.clientWidth})");
    ok('390 下体检卡不横向溢出', JSON.parse(narrow).sw <= JSON.parse(narrow).cw, narrow);
    await cdp.send('Emulation.clearDeviceMetricsOverride');
  } finally {
    await cdp.close();
  }
  const after = await list();
  ok('清理回原样', after.length === before.length, before.length + ' -> ' + after.length);
}

console.log('\nALL OK (' + pass + ')  @' + BASE);
if (bad.length) { console.log('FAILED: ' + bad.join(' / ')); process.exit(1); }