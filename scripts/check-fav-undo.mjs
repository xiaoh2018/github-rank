// 前台「清空收藏」：确认 + 60 秒内可撤销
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

const SRC = '/js/bundle.js';

if (REMOTE) {
  const js = await (await fetch(BASE + SRC + '?v=' + Date.now())).text();
  push('线上有「撤销清空」按钮文案', js.indexOf('撤销清空（') >= 0, '');
  push('线上清空后提示「60 秒内可撤销」', js.indexOf('60 秒内可撤销') >= 0, '');
  push('撤销窗口是 60 秒', /FAV_UNDO_MS = 60000/.test(js), '');
  console.log('\n' + (bad === 0 ? 'ALL OK' : 'FAILED ' + bad) + ' (' + results.length + ')');
  process.exit(bad === 0 ? 0 : 1);
}

const cdp = await openCdp({ width: 1440, height: 900, onEvent: () => {} });
const js = (e) => cdp.js(e);
const favs = () => js("JSON.parse(localStorage.getItem('ghrank:favs')||'[]')");

try {
  await cdp.init();
  await cdp.goto(BASE + '/', 1800);
  await js("localStorage.setItem('ghrank:favs', JSON.stringify(['facebook/react','vuejs/core','microsoft/TypeScript']));");
  await cdp.send('Page.reload');
  await wait(1800);
  await js(`(function(){var b=document.getElementById('btnSettings');if(b)b.click();return 1;})()`);
  await wait(600);

  const btnExists = await js("!!document.getElementById('btnFavUndo')");
  push('设置面板里有「撤销清空」按钮（默认隐藏）', btnExists === true, String(btnExists));
  const hiddenFirst = await js("document.getElementById('btnFavUndo').hidden");
  push('一开始是隐藏的', hiddenFirst === true, String(hiddenFirst));

  // 点「取消」
  await js('window.confirm = function () { return false; };');
  await js("document.getElementById('btnFavClear').click();");
  await wait(400);
  const afterCancel = await favs();
  push('确认框点「取消」不会清空', afterCancel.length === 3, JSON.stringify(afterCancel));

  // 点「确定」
  await js('window.confirm = function () { return true; };');
  await js("document.getElementById('btnFavClear').click();");
  await wait(500);
  const afterClear = await favs();
  push('确认后本地收藏被清空', afterClear.length === 0, JSON.stringify(afterClear));

  const undoShown = await js("(function(){var b=document.getElementById('btnFavUndo');return b&&!b.hidden;})()");
  push('清空后「撤销清空」出现', undoShown === true, String(undoShown));
  const undoText = await js("document.getElementById('btnFavUndo').textContent");
  push('按钮上写着能恢复几个', /3 个/.test(String(undoText)), String(undoText));
  const st1 = await js("document.getElementById('status').textContent");
  push('状态行说清 60 秒内可撤销', /可撤销/.test(String(st1)) && /60 秒/.test(String(st1)), String(st1).slice(0, 60));

  // 撤销
  await js("document.getElementById('btnFavUndo').click();");
  await wait(600);
  const back = await favs();
  push('点「撤销清空」把 3 个收藏拿回来', back.length === 3, JSON.stringify(back));
  const undoHidden = await js("document.getElementById('btnFavUndo').hidden");
  push('撤销后按钮重新隐藏（不能撤两次）', undoHidden === true, String(undoHidden));
  const st2 = await js("document.getElementById('status').textContent");
  push('状态行确认「已恢复」', /已恢复 3 个收藏/.test(String(st2)), String(st2).slice(0, 40));

  const overflow = await js('({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth})');
  push('1440 不横向溢出', overflow.sw <= overflow.cw + 1, JSON.stringify(overflow));

  await js("localStorage.removeItem('ghrank:favs');");
} finally {
  await cdp.close();
}

console.log('\n' + (bad === 0 ? 'ALL OK' : 'FAILED ' + bad) + ' (' + results.length + ')');
process.exit(bad === 0 ? 0 : 1);
