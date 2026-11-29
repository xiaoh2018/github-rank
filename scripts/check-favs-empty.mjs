// 门禁：收藏视图空态给三条出路（去榜单 / 导入备份 / 看文章），且不再指向「导出」
const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = !!process.env.PROBE_BASE;

import { openCdp } from './lib/cdp.mjs';

let pass = 0;
const bad = [];
function ok(name, cond, detail) {
  if (cond) {
    pass++;
    console.log('OK   ' + name + (detail === undefined ? '' : '  → ' + JSON.stringify(detail)));
  } else {
    bad.push(name);
    console.log('FAIL ' + name + (detail === undefined ? '' : '  → ' + JSON.stringify(detail)));
  }
}

const cb = '?v=' + Date.now();
const html = await (await fetch(BASE + '/' + cb, { headers: { 'cache-control': 'no-cache' } })).text();
const js = await (await fetch(BASE + '/js/bundle.js' + cb, { headers: { 'cache-control': 'no-cache' } })).text();

ok('空态按钮有一行样式（.empty-acts）', html.indexOf('.empty-acts{display:flex') >= 0);
ok('空态文案提到 ☆ 与「导入备份」', js.indexOf('点卡片上的 ☆') > 0 && js.indexOf('导入备份') > 0);

if (REMOTE) {
  ok('线上空态有「看文章」出路', js.indexOf('看文章') > 0 && js.indexOf('tabArticles') > 0);
} else {
  const cdp = await openCdp({ width: 1440, height: 1000 });
  await cdp.send('Page.navigate', { url: BASE + '/' });
  await new Promise((r) => setTimeout(r, 1300));

  await cdp.js(`(function(){
    localStorage.removeItem('ghrank:favs');
    var b = document.querySelector('#views .btn[data-view="favs"]');
    if (b) b.click();
    return true;
  })()`);
  await new Promise((r) => setTimeout(r, 700));

  const state = await cdp.js(`(function(){
    var acts = [...document.querySelectorAll('#list .empty-acts .btn')].map(function (b) { return b.textContent.trim(); });
    var hint = (document.querySelector('#list .empty-item .hint') || {}).textContent || '';
    var status = (document.getElementById('status') || {}).textContent || '';
    return { acts: acts, hint: hint, status: status, favs: localStorage.getItem('ghrank:favs') };
  })()`);

  ok('空态给出三个出路', state.acts.length === 3, state.acts);
  ok('第一个是「去项目榜逛逛」', state.acts[0] === '去项目榜逛逛', state.acts[0]);
  ok('第二个是「导入备份」', state.acts[1] === '导入备份', state.acts[1]);
  ok('第三个是「看文章」', state.acts[2] === '看文章', state.acts[2]);
  ok('空态说明怎么收藏 + 换设备会丢', /☆/.test(state.hint) && /导入备份/.test(state.hint), state.hint.slice(0, 40));
  ok('状态行也给出路（含「导入备份」）', /导入备份/.test(state.status), state.status);
  ok('没有收藏时不再劝「导出」', !/去设置里导出/.test(state.hint + state.status));

  const pick = await cdp.js(`(function(){
    window.__filePick = 0;
    var orig = HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click = function () { if (this.type === 'file') { window.__filePick++; return; } return orig.apply(this, arguments); };
    var b = [...document.querySelectorAll('#list .empty-acts .btn')].find(function (x) { return x.textContent.trim() === '导入备份'; });
    if (b) b.click();
    HTMLInputElement.prototype.click = orig;
    return { picks: window.__filePick };
  })()`);
  ok('点「导入备份」真的唤起文件选择', pick.picks === 1, pick);

  const art = await cdp.js(`(function(){
    var b = [...document.querySelectorAll('#list .empty-acts .btn')].find(function (x) { return x.textContent.trim() === '看文章'; });
    if (b) b.click();
    return { has: !!b };
  })()`);
  await new Promise((r) => setTimeout(r, 800));
  const artState = await cdp.js(`(function(){
    return { url: location.search || location.pathname, art: !!document.getElementById('artView') };
  })()`);
  ok('点「看文章」能切到文章视图', art.has && (artState.url.indexOf('articles') >= 0 || artState.art), artState);

  const back = await cdp.js(`(function(){
    var vb = document.querySelector('#views .btn[data-view="favs"]');
    if (vb) vb.click();
    return true;
  })()`);
  await new Promise((r) => setTimeout(r, 600));
  const backState = await cdp.js(`(function(){
    var b = [...document.querySelectorAll('#list .empty-acts .btn')].find(function (x) { return x.textContent.trim() === '去项目榜逛逛'; });
    if (b) b.click();
    return true;
  })()`);
  await new Promise((r) => setTimeout(r, 900));
  const listState = await cdp.js(`(function(){
    return { cards: document.querySelectorAll('#list .item').length, empty: !!document.querySelector('#list .empty-item') };
  })()`);
  ok('点「去项目榜逛逛」回到有内容的榜单', back && backState && listState.cards > 3 && !listState.empty, listState);

  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cdp.send('Page.navigate', { url: BASE + '/' });
  await new Promise((r) => setTimeout(r, 1200));
  await cdp.js(`(function(){ localStorage.removeItem('ghrank:favs'); var b = document.querySelector('#views .btn[data-view="favs"]'); if (b) b.click(); return true; })()`);
  await new Promise((r) => setTimeout(r, 700));
  const mob = await cdp.js(`(function(){
    var row = document.querySelector('#list .empty-acts');
    var r = row ? row.getBoundingClientRect() : { width: 0, height: 0 };
    var bs = row ? [...row.querySelectorAll('.btn')].map(function (b) { var x = b.getBoundingClientRect(); return [Math.round(x.width), Math.round(x.height)]; }) : [];
    return { w: Math.round(r.width), h: Math.round(r.height), bs: bs, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth };
  })()`);
  ok('390 下三个按钮排得下且可点', mob.w > 200 && mob.bs.length === 3 && mob.bs.every(function (b) { return b[1] >= 32; }), mob);
  ok('390 不横向溢出', mob.sw <= mob.cw + 1, { sw: mob.sw, cw: mob.cw });

  await cdp.close();
}

if (bad.length) {
  console.log('\n' + bad.length + ' 项失败');
  process.exit(1);
}
console.log('\nALL OK (' + pass + ')  @' + BASE);