// 备份（v2）：收藏 + 屏蔽 + 偏好；老文件（type:favs / 纯数组）仍能导入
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
  const home = await (await fetch(BASE + '/?v=' + Date.now())).text();
  const js = await (await fetch(BASE + '/js/bundle.js?v=' + Date.now())).text();
  push('线上按钮已改叫「导出备份 / 导入备份」', home.indexOf('导出备份') >= 0 && home.indexOf('导入备份') >= 0, '');
  push('线上备份载荷是 v2（含 blocked/prefs）', js.indexOf("type: 'backup', v: 2") >= 0 && js.indexOf('blocked: getBlocked()') >= 0, '');
  console.log('\n' + (bad === 0 ? 'ALL OK' : 'FAILED ' + bad) + ' (' + results.length + ')');
  process.exit(bad === 0 ? 0 : 1);
}

const cdp = await openCdp({ width: 390, height: 844, mobile: true, onEvent: () => {} });
const js = (e) => cdp.js(e);
const st = (k) => js("localStorage.getItem('" + k + "')");

try {
  await cdp.init();
  await cdp.goto(BASE + '/', 2000);
  await js("localStorage.clear();");
  await cdp.send('Page.reload');
  await wait(2000);

  const labels = await js("[...document.querySelectorAll('#btnFavExport,#btnFavImport')].map(function(b){return b.textContent.trim();})");
  push('按钮叫「导出备份 / 导入备份」', JSON.stringify(labels) === JSON.stringify(['导出备份', '导入备份']), JSON.stringify(labels));

  const hasMerge = await js('typeof window.__backupMerge');
  push('页面暴露了统一导入入口', hasMerge === 'function', String(hasMerge));

  const staleCopy = await js("document.documentElement.innerHTML.indexOf('导出收藏') >= 0 || document.documentElement.innerHTML.indexOf('导入收藏') >= 0");
  push('页面上不再出现旧名（导出收藏/导入收藏）', staleCopy === false, String(staleCopy));

  // v2 备份：2 收藏 + 2 屏蔽 + 3 个偏好
  const v2 = {
    app: 'github-rank', type: 'backup', v: 2, t: Date.now(),
    favs: ['facebook/react', 'vuejs/core'],
    blocked: ['jquery/jquery', 'lodash/lodash'],
    prefs: { dens: 'compact', lang: 'en', font: 20 },
  };
  await js('window.__backupMerge(' + JSON.stringify(v2) + ", 'backup.json')");
  await wait(400);
  const favs1 = await js("JSON.parse(localStorage.getItem('ghrank:favs')||'[]')");
  push('收藏导进来了', favs1.length === 2, JSON.stringify(favs1));
  const blk1 = await js("JSON.parse(localStorage.getItem('ghrank:blocked')||'[]')");
  push('屏蔽也导进来了', blk1.length === 2, JSON.stringify(blk1));
  push('列表密度偏好恢复', (await st('ghrank:dens')) === 'compact', String(await st('ghrank:dens')));
  push('描述语言偏好恢复', (await st('ghrank:lang')) === 'en', String(await st('ghrank:lang')));
  push('阅读字号偏好恢复', (await st('ghrank-reader-font')) === '20', String(await st('ghrank-reader-font')));
  const msg1 = await js("document.getElementById('status').textContent");
  push('一句话说清收藏/屏蔽/偏好三件事', /收藏/.test(msg1) && /屏蔽/.test(msg1) && /偏好/.test(msg1), msg1.slice(0, 70));

  // 再导一次：不重复
  await js('window.__backupMerge(' + JSON.stringify(v2) + ", 'backup.json')");
  await wait(400);
  const msg2 = await js("document.getElementById('status').textContent");
  push('重复导入不会重复添加', /新增 0/.test(msg2) === false && /已收藏过 2/.test(msg2) && (await js("JSON.parse(localStorage.getItem('ghrank:blocked')||'[]')")).length === 2, msg2.slice(0, 70));

  // 老文件：type=favs
  await js("window.__backupMerge({ app: 'github-rank', type: 'favs', favs: ['rust-lang/rust'] }, 'old.json')");
  await wait(400);
  const favs2 = await js("JSON.parse(localStorage.getItem('ghrank:favs')||'[]')");
  push('老格式（type:favs）仍能吃', favs2.length === 3, JSON.stringify(favs2));

  // 纯数组（更老的手工文件）
  await js("window.__backupMerge(['vuejs/vue'], 'array.json')");
  await wait(400);
  const favs3 = await js("JSON.parse(localStorage.getItem('ghrank:favs')||'[]')");
  push('纯数组文件也能吃', favs3.length === 4, JSON.stringify(favs3));

  // 垃圾文件：报错且不清空
  await js("window.__backupMerge({ hello: 'world' }, 'junk.json')");
  await wait(300);
  const msg3 = await js("document.getElementById('status').textContent");
  const favs4 = await js("JSON.parse(localStorage.getItem('ghrank:favs')||'[]')");
  push('不是备份的文件明确报错且不动数据', /不是备份文件/.test(msg3) && favs4.length === 4, msg3.slice(0, 40));

  // 非法偏好被忽略
  await js("localStorage.setItem('ghrank:dens','standard')");
  await js("window.__backupMerge({ type: 'backup', v: 2, favs: [], blocked: [], prefs: { dens: 'huge' } }, 'bad-pref.json')");
  await wait(300);
  push('非法偏好值被忽略（不写坏）', (await st('ghrank:dens')) === 'standard', String(await st('ghrank:dens')));

  const overflow = await js('({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth})');
  push('390 不横向溢出', overflow.sw <= overflow.cw + 1, JSON.stringify(overflow));

  await js('localStorage.clear();');
} finally {
  await cdp.close();
}

console.log('\n' + (bad === 0 ? 'ALL OK' : 'FAILED ' + bad) + ' (' + results.length + ')');
process.exit(bad === 0 ? 0 : 1);
