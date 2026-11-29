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
const api = async (body) => {
  const r = await fetch(BASE + '/api/links', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const list = async () => {
  const r = await fetch(BASE + '/api/links?x=' + Date.now());
  const j = await r.json();
  return j.links || [];
};
const NAMES = ['校验 · 已存在的站', '校验 · 新增的站'];
const clean = async () => {
  let arr = await list();
  for (const n of NAMES) {
    arr = await list();
    const idx = arr.findIndex((l) => l.name === n);
    if (idx >= 0) await api({ password: PW, action: 'remove', index: idx });
  }
};

if (!REMOTE) await clean();
const before = REMOTE ? [] : await list();

if (REMOTE) {
  const html = await (await fetch(BASE + '/admin')).text();
  ok('线上后台有「边填边提示」的节点', html.includes('id="addWarn"'), '');
  ok('线上后台有 linkValidate 与禁用逻辑', html.includes('function linkValidate') && html.includes('btn.disabled = hardBlock'), '');
  ok('线上重复网址的报错会点名「已有的那条」', html.includes("已经在友链里了（「") && html.includes('dup2.name'), '');
} else {
  // ---- 接口层 ----
  const seeded = await api({ password: PW, action: 'add', name: NAMES[0], url: BASE + '/?seed=1', desc: '用来制造重复' });
  ok('接口：先加一条用来制造重复', seeded.status === 200 && !!(seeded.body.links || []).find((l) => l.name === NAMES[0]), 'HTTP ' + seeded.status);

  const dup = await api({ password: PW, action: 'add', name: NAMES[1], url: BASE + '/?seed=1', desc: '' });
  ok('接口：重复网址给 409 并点名已有那条', dup.status === 409 && String(dup.body.error || '').includes(NAMES[0]), JSON.stringify(dup.body.error));

  const longName = await api({ password: PW, action: 'add', name: 'x'.repeat(41), url: BASE + '/?long=1', desc: '' });
  ok('接口：41 字名称被拒并说明上限', longName.status === 400 && String(longName.body.error || '').includes('40'), JSON.stringify(longName.body.error));

  const badUrl = await api({ password: PW, action: 'add', name: NAMES[1], url: 'example.com', desc: '' });
  ok('接口：非 http(s) 网址被拒', badUrl.status === 400 && String(badUrl.body.error || '').includes('http'), JSON.stringify(badUrl.body.error));

  // ---- 界面层 ----
  const cdp = await openCdp({ width: 1440, height: 900, onEvent: () => {} });
  const js = (e) => cdp.js(e);
  try {
    await cdp.init();
    await cdp.goto(BASE + '/admin', 1500);
    await js("sessionStorage.adminPw='dev';");
    await cdp.send('Page.reload');
    await wait(2200);
    await js("var t=document.querySelector('.side [data-tab=\"links\"]'); if(t) t.click();");
    await wait(600);
    const opened = await js("(function(){ document.getElementById('addLinkBtn').click(); var w=document.getElementById('addWarn'); return JSON.stringify({ dlg: document.getElementById('addDlg').open===true, warn: w?w.textContent:null, disabled: document.getElementById('addSubmit').disabled }); })()");
    const o = JSON.parse(opened);
    ok('界面：打开「添加友链」时就有提示位（初始为空、按钮可用）', o.dlg === true && o.warn === '' && o.disabled === false, opened);

    const longType = await js("(function(){ var n=document.getElementById('addName'); n.value='x'.repeat(41); n.dispatchEvent(new Event('input',{bubbles:true})); var w=document.getElementById('addWarn'); return JSON.stringify({ warn: w.textContent, disabled: document.getElementById('addSubmit').disabled }); })()");
    const lt = JSON.parse(longType);
    ok('界面：名称打到 41 字立刻提示且禁用保存', lt.warn.includes('最多 40') && lt.disabled === true, longType);

    const dupType = await js("(function(){ var n=document.getElementById('addName'); n.value='校验 · 新增的站'; n.dispatchEvent(new Event('input',{bubbles:true})); var u=document.getElementById('addUrl'); u.value='http://127.0.0.1:8123/?seed=1'; u.dispatchEvent(new Event('input',{bubbles:true})); var w=document.getElementById('addWarn'); return JSON.stringify({ warn: w.textContent, disabled: document.getElementById('addSubmit').disabled }); })()");
    const dt = JSON.parse(dupType);
    ok('界面：网址和已有友链重复时点名「已有的那条」并禁用保存', dt.warn.includes('已经在友链里') && dt.warn.includes(NAMES[0]) && dt.disabled === true, dupType);

    const fixed = await js("(function(){ var u=document.getElementById('addUrl'); u.value='http://127.0.0.1:8123/?unique=1'; u.dispatchEvent(new Event('input',{bubbles:true})); var w=document.getElementById('addWarn'); return JSON.stringify({ warn: w.textContent, disabled: document.getElementById('addSubmit').disabled }); })()");
    const fx = JSON.parse(fixed);
    ok('界面：改成不重复的网址后提示消失、按钮恢复', fx.warn === '' && fx.disabled === false, fixed);

    const nonHttp = await js("(function(){ var u=document.getElementById('addUrl'); u.value='example.com'; u.dispatchEvent(new Event('input',{bubbles:true})); var w=document.getElementById('addWarn'); return JSON.stringify({ warn: w.textContent }); })()");
    ok('界面：填 example.com 立刻提示要 http(s)', JSON.parse(nonHttp).warn.includes('http'), nonHttp);

    await js("document.getElementById('addDlg').close();");
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await wait(500);
    await js("document.getElementById('addLinkBtn').click();");
    await wait(400);
    const wide = await js("JSON.stringify({sw:document.documentElement.scrollWidth, cw:document.documentElement.clientWidth})");
    ok('390 下对话框与提示不横向溢出', JSON.parse(wide).sw <= JSON.parse(wide).cw, wide);
    await cdp.send('Emulation.clearDeviceMetricsOverride');
  } finally {
    await cdp.close();
    await clean();
  }
  const after = await list();
  ok('测试数据清理干净', after.length === before.length, before.length + ' -> ' + after.length);
}

console.log('\nALL OK (' + pass + ')  @' + BASE);
if (bad.length) { console.log('FAILED: ' + bad.join(' / ')); process.exit(1); }