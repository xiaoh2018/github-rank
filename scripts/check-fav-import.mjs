// 收藏导入：新增 / 已收藏过 / 格式不对 / 文件不对，四类分开说
import { openCdp } from './lib/cdp.mjs';

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = BASE.includes('github.661026.xyz');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
let bad = 0;
function push(name, ok, detail) {
  results.push({ name, ok, detail });
  if (!ok) bad++;
  console.log((ok ? 'OK    ' : 'FAIL  ') + name + (detail ? '  [' + detail + ']' : ''));
}

if (REMOTE) {
  const js = await (await fetch(BASE + '/js/bundle.js?v=' + Date.now())).text();
  push('线上 bundle 有「已收藏过」的区分', js.indexOf('已收藏过 ') >= 0, '');
  push('线上 bundle 有「不是收藏备份」的报错', js.indexOf('不是收藏备份') >= 0, '');
  console.log('\n' + (bad === 0 ? 'ALL OK' : 'FAILED ' + bad) + ' (' + results.length + ')');
  process.exit(bad === 0 ? 0 : 1);
}

const cdp = await openCdp({ width: 1440, height: 900, onEvent: () => {} });
const js = (e) => cdp.js(e);
try {
  await cdp.init();
  await cdp.goto(BASE + '/', 1800);
  await js("localStorage.removeItem('ghrank:favs');");

  const r1 = await js(`JSON.stringify(window.__favMerge(['a/b','a/b','bad name','c/d'], 'test.json'))`);
  const o1 = JSON.parse(r1);
  push('混合文件：新增 2 个', o1.added === 2, r1);
  push('混合文件：文件内重复 1 条', o1.dupInFile === 1, 'dupInFile=' + o1.dupInFile);
  push('混合文件：这次是新收藏（already=0）', o1.already === 0, 'already=' + o1.already);
  push('混合文件：格式不对 1 条', o1.invalid === 1, 'invalid=' + o1.invalid);

  const msg1 = await js(`(function(){var e=document.getElementById('status');return e?e.textContent:'';})()`);
  push('提示里同时说清「文件内重复」与「格式不对」', /文件内重复 1 条/.test(msg1) && /格式不对 1 条/.test(msg1), String(msg1).slice(0, 90));
  push('提示里点名了那条坏数据', /bad name/.test(msg1), String(msg1).slice(0, 80));

  const r2 = await js(`JSON.stringify(window.__favMerge(['a/b','a/b','bad name','c/d'], 'test.json'))`);
  const o2 = JSON.parse(r2);
  push('再导一次：新增 0、已收藏过 2', o2.added === 0 && o2.already === 2, r2);
  const msg2 = await js(`(function(){var e=document.getElementById('status');return e?e.textContent:'';})()`);
  push('第二次的提示说的是「已收藏过」而不是「新增」', /已收藏过 2 个/.test(msg2) && !/新增 [1-9]/.test(msg2), String(msg2).slice(0, 90));

  const r3 = await js(`JSON.stringify(window.__favMerge(null, 'x.json'))`);
  const o3 = JSON.parse(r3);
  const msg3 = await js(`(function(){var e=document.getElementById('status');return e?e.textContent:'';})()`);
  push('不是收藏格式的文件要报错', o3.ok === false && /不是收藏备份/.test(msg3), String(msg3).slice(0, 60));

  const r4 = await js(`JSON.stringify(window.__favMerge([], 'empty.json'))`);
  const o4 = JSON.parse(r4);
  const msg4 = await js(`(function(){var e=document.getElementById('status');return e?e.textContent:'';})()`);
  push('空数组明确说「没有可用的收藏」', o4.added === 0 && /没有可用的收藏/.test(msg4), String(msg4).slice(0, 60));

  const overflow = await js(`({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth})`);
  push('1440 不横向溢出', overflow.sw <= overflow.cw + 1, JSON.stringify(overflow));

  await js("localStorage.removeItem('ghrank:favs');");
} finally {
  await cdp.close();
}

console.log('\n' + (bad === 0 ? 'ALL OK' : 'FAILED ' + bad) + ' (' + results.length + ')');
process.exit(bad === 0 ? 0 : 1);
