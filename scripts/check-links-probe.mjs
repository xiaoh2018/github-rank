// 友链探活：能打开 / 打不开，一眼看出来
import { openCdp } from './lib/cdp.mjs';

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = BASE.includes('github.661026.xyz');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const PW = 'dev';
const OK_URL = BASE + '/';
const BAD_URL = BASE + '/no-such-page-404';

const results = [];
let bad = 0;
function push(name, ok, detail) {
  results.push({ name, ok, detail });
  if (!ok) bad++;
  console.log((ok ? 'OK    ' : 'FAIL  ') + name + (detail ? '  [' + detail + ']' : ''));
}

if (REMOTE) {
  const home = await (await fetch(BASE + '/admin?v=' + Date.now())).text();
  push('线上后台有「检查链接」按钮', home.indexOf('id="linkProbe"') >= 0 && home.indexOf('handler 探活') < 0, '');
  push('线上有探活接口与徽章样式', home.indexOf('/api/links-probe') >= 0 && home.indexOf('.lk-probe.ok') >= 0 && home.indexOf('.lk-probe.bad') >= 0, '');
  console.log('\n' + (bad === 0 ? 'ALL OK' : 'FAILED ' + bad) + ' (' + results.length + ')');
  process.exit(bad === 0 ? 0 : 1);
}

const cdp = await openCdp({ width: 390, height: 844, mobile: true, onEvent: () => {} });
const js = (e) => cdp.js(e);
const post = async (path, body) => {
  const raw = await js(`(async () => { const r = await fetch(${JSON.stringify(path)}, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(${JSON.stringify(body)}) }); return JSON.stringify(await r.json()); })()`);
  return JSON.parse(raw);
};
const getLinks = async () => JSON.parse(await js(`(async () => { const r = await fetch('/api/links'); return JSON.stringify(await r.json()); })()`));

try {
  await cdp.init();
  await cdp.goto(BASE + '/admin', 1500);
  await js("sessionStorage.adminPw='dev';");
  await cdp.send('Page.reload');
  await wait(2400);

  // ---- 接口 ----
  const noPw = await post('/api/links-probe', { urls: [OK_URL] });
  push('不带口令 403', noPw.ok === false && /口令/.test(noPw.error || ''), JSON.stringify(noPw).slice(0, 60));
  const empty = await post('/api/links-probe', { password: PW, urls: [] });
  push('没给网址 400', empty.ok === false && /没有要检查/.test(empty.error || ''), '');
  const mixed = await post('/api/links-probe', { password: PW, urls: [OK_URL, BAD_URL, 'ftp://x/y'] });
  const it = (mixed.items || []);
  push('正常地址能打开（200）', it[0] && it[0].ok === true && it[0].status === 200, JSON.stringify(it[0]));
  push('404 地址被标成打不开', it[1] && it[1].ok === false && it[1].status === 404, JSON.stringify(it[1]));
  push('非 http(s) 网址被挡', it[2] && it[2].ok === false && /不是 http/.test(it[2].note || ''), JSON.stringify(it[2]));
  const many = await post('/api/links-probe', { password: PW, urls: Array.from({ length: 25 }, (_, i) => BASE + '/?i=' + i) });
  push('一次最多检查 20 条', (many.items || []).length === 20, String((many.items || []).length));

  // ---- 后台界面 ----
  const before = (await getLinks()).links || [];
  await post('/api/links', { password: PW, action: 'add', name: '探活-正常', url: OK_URL, desc: '测试用' });
  await post('/api/links', { password: PW, action: 'add', name: '探活-404', url: BAD_URL, desc: '测试用' });
  await cdp.send('Page.reload');
  await wait(2400);
  await js("var t=document.querySelector('.side [data-tab=\"links\"]'); if(t) t.click();");
  await wait(800);

  push('面板上有「检查链接」按钮', (await js("!!document.querySelector('#linkProbe')")) === true);
  push('每行都有状态位', (await js("document.querySelectorAll('#linkBody .lk-probe').length")) >= 2, String(await js("document.querySelectorAll('#linkBody .lk-probe').length")));

  await js("document.getElementById('linkProbe').click();");
  await wait(4000);
  const okBadge = await js("(function(){var e=document.querySelector('.lk-probe.ok');return e?e.textContent:'';})()");
  push('能打开的显示绿色徽章（含耗时）', /200/.test(okBadge), okBadge);
  const badBadge = await js("(function(){var e=document.querySelector('.lk-probe.bad');return e?{t:e.textContent,ti:e.title}:null;})()");
  push('打不开的显示红色徽章并说清原因', badBadge && /404/.test(badBadge.t) && /404/.test(badBadge.ti || ''), JSON.stringify(badBadge));
  const sum = await js("(function(){var e=document.querySelector('#pane-links .bar .save-msg');return e?e.textContent:'';})()");
  push('汇总写清「检查了几条、几条有问题」', /检查了 \d+ 条：\d+ 条能打开/.test(sum), sum);
  const overflow = await js('({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth})');
  push('390 不横向溢出', overflow.sw <= overflow.cw + 1, JSON.stringify(overflow));

  // ---- 清理 ----
  const now = (await getLinks()).links || [];
  for (const target of [OK_URL, BAD_URL]) {
    const idx = (await getLinks()).links.findIndex((l) => l.url === target);
    if (idx >= 0) await post('/api/links', { password: PW, action: 'remove', index: idx });
  }
  const after = (await getLinks()).links || [];
  push('清理回原样', after.length === before.length, before.length + ' -> ' + after.length);
} finally {
  await cdp.close();
}

console.log('\n' + (bad === 0 ? 'ALL OK' : 'FAILED ' + bad) + ' (' + results.length + ')');
process.exit(bad === 0 ? 0 : 1);
