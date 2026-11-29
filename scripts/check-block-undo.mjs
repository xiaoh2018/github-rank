import { openCdp } from './lib/cdp.mjs';
import process from 'node:process';
const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = !!process.env.PROBE_BASE;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0;
const bad = [];
const ok = (label, cond, detail) => {
  if (cond) { pass++; console.log('OK   ' + label + (detail ? '  [' + detail + ']' : '')); }
  else { bad.push(label); console.log('FAIL ' + label + (detail ? '  [' + detail + ']' : '')); }
};

if (REMOTE) {
  const js = await (await fetch(BASE + '/js/bundle.js?v=' + Date.now())).text();
  ok('线上 bundle 有「5 秒内可以撤销」的提示文案', js.includes('5 秒内可以撤销'), '');
  ok('线上 bundle 有撤销实现（blockUndoNow + blockUndo）', js.includes('function blockUndoNow') && js.includes('blockUndo'), '');
} else {
  const cdp = await openCdp({ width: 1440, height: 1000, onEvent: () => {} });
  const js = (e) => cdp.js(e);
  try {
    await cdp.init();
    await cdp.goto(BASE + '/', 2200);
    await js("try{localStorage.removeItem('ghrank:blocked')}catch(e){}; location.reload();");
    await wait(2600);

    const pick = await js("(function(){var it=document.querySelector('#list .item');var n=it?(it.querySelector('a.name')||{}).textContent:'';var b=it?it.querySelector('.mblock'):null;return JSON.stringify({name:n,hasBtn:!!b});})()");
    const p = JSON.parse(pick);
    ok('卡片上有「不感兴趣」按钮', p.hasBtn === true && !!p.name, pick);
    const NAME = p.name;

    await js("(function(){var it=document.querySelector('#list .item');var b=it.querySelector('.mblock');b.click();return 1;})()");
    await wait(600);
    const after = await js("(function(){var bar=document.getElementById('blockBar');var u=document.getElementById('blockUndo');return JSON.stringify({bar:bar?bar.textContent:'',undo:!!u,removed:!document.querySelector('#list .item a.name')||Array.prototype.map.call(document.querySelectorAll('#list .item a.name'),function(a){return a.textContent}).indexOf(" + JSON.stringify(NAME) + ") < 0});})()");
    const a1 = JSON.parse(after);
    ok('屏蔽后那条立刻从列表消失', a1.removed === true, after);
    ok('提示条先说「已屏蔽「X」（5 秒内可以撤销）」', a1.bar.indexOf('5 秒内可以撤销') >= 0 && a1.bar.indexOf(NAME) >= 0, a1.bar);
    ok('提示条给的是「撤销」而不是「恢复全部」', a1.undo === true, after);

    await js("(function(){var u=document.getElementById('blockUndo');if(u)u.click();return 1;})()");
    await wait(700);
    const back = await js("(function(){var names=Array.prototype.map.call(document.querySelectorAll('#list .item a.name'),function(a){return a.textContent});var bar=document.getElementById('blockBar');var st=document.getElementById('status');return JSON.stringify({has:names.indexOf(" + JSON.stringify(NAME) + ")>=0,bar:bar?bar.textContent:'',status:st?st.textContent:'',blocked:localStorage.getItem('ghrank:blocked')});})()");
    const b1 = JSON.parse(back);
    ok('点「撤销」后那条回到列表', b1.has === true, back);
    ok('撤销后本地屏蔽清空、提示条消失', b1.blocked === '[]' && b1.bar === '', back);
    ok('状态行说清「已恢复「X」」', b1.status.indexOf('已恢复') >= 0 && b1.status.indexOf(NAME) >= 0, b1.status);

    // 5 秒后回落到常规提示
    await js("(function(){var it=document.querySelector('#list .item');it.querySelector('.mblock').click();return 1;})()");
    await wait(5600);
    const aged = await js("(function(){var bar=document.getElementById('blockBar');return JSON.stringify({bar:bar?bar.textContent:'',undo:!!document.getElementById('blockUndo'),restore:!!document.getElementById('blockRestore')});})()");
    const g = JSON.parse(aged);
    ok('5 秒后提示条回到「已屏蔽 N 个项目 + 恢复全部」', g.bar.indexOf('已屏蔽 1 个项目') >= 0 && g.undo === false && g.restore === true, aged);

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await wait(500);
    const narrow = await js("(function(){var bar=document.getElementById('blockBar');return JSON.stringify({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth,barH:bar?Math.round(bar.getBoundingClientRect().height):0});})()");
    const nw = JSON.parse(narrow);
    ok('390 下提示条不横向溢出', nw.sw === nw.cw, narrow);

    await js("(function(){var r=document.getElementById('blockRestore');if(r)r.click();else{localStorage.removeItem('ghrank:blocked');location.reload();}return 1;})()");
    await wait(1500);
  } finally {
    try { await cdp.close(); } catch (e) {}
  }
}

console.log('');
if (bad.length) { console.log(bad.length + ' 项失败'); process.exit(1); }
console.log(pass + ' 项通过');