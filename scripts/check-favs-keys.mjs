// 门禁：收藏视图的键盘操作（j/k 移动 · Enter 打开 · f 取消 · Home/End）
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
ok('首页有收藏视图的光标环样式', html.indexOf('.fav-item.is-cursor') >= 0);
ok('状态行说明了键盘用法', js.indexOf('j / k 移动 · Enter 打开 · f 取消收藏') >= 0);

if (!REMOTE) {
  const cdp = await openCdp({ width: 1440, height: 1000 });
  await cdp.send('Page.navigate', { url: BASE + '/' });
  await new Promise((r) => setTimeout(r, 1200));
  // 收藏视图没有独立 URL（VIEWS 只有 repos/devs/orgs），必须点顶栏按钮
  await cdp.js(`(function(){
    localStorage.setItem('ghrank:favs', JSON.stringify(['facebook/react','vuejs/core','sveltejs/svelte']));
    var b = document.querySelector('#views .btn[data-view="favs"]');
    if (b) b.click();
    return !!b;
  })()`);
  await new Promise((r) => setTimeout(r, 600));

  async function key(k, code, vk) {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
    await new Promise((r) => setTimeout(r, 140));
  }
  const cursorOf = `(function(){var i=-1;document.querySelectorAll('.fav-item').forEach(function(li,ix){if(li.classList.contains('is-cursor'))i=ix;});return {cursor:i,name:document.activeElement?(document.activeElement.dataset.favname||''):''};})()`;

  const base = await cdp.js(`(function(){
    var items = document.querySelectorAll('.fav-item');
    return {
      count: items.length,
      firstTab: items[0] ? items[0].tabIndex : null,
      status: (document.getElementById('status') || {}).textContent || '',
      pressed: (document.querySelector('#views .btn[data-view="favs"]') || {}).getAttribute ? document.querySelector('#views .btn[data-view="favs"]').getAttribute('aria-pressed') : '',
    };
  })()`);
  ok('收藏视图渲染出 3 条', base.count === 3, base);
  ok('条目可聚焦（tabindex=-1，走 roving focus）', base.firstTab === -1, { tabIndex: base.firstTab });
  ok('状态行告诉键盘用户怎么用', String(base.status).indexOf('j / k') >= 0, { status: base.status });

  await key('j', 'KeyJ', 74);
  let cur = await cdp.js(cursorOf);
  ok('按 j 落在第 1 条（并加光标环）', cur.cursor === 0 && cur.name === 'facebook/react', cur);

  await key('j', 'KeyJ', 74);
  cur = await cdp.js(cursorOf);
  ok('再按 j 走到第 2 条', cur.cursor === 1 && cur.name === 'vuejs/core', cur);

  await key('k', 'KeyK', 75);
  cur = await cdp.js(cursorOf);
  ok('按 k 回到第 1 条', cur.cursor === 0, cur);

  await key('End', 'End', 35);
  cur = await cdp.js(cursorOf);
  ok('End 跳到最后一个', cur.cursor === 2 && cur.name === 'sveltejs/svelte', cur);

  await key('Home', 'Home', 36);
  cur = await cdp.js(cursorOf);
  ok('Home 跳回第一个', cur.cursor === 0, cur);

  // Enter 打开：把 click 换成计数（真的点会开新标签页）
  const enter = await cdp.js(`(function(){
    window.__clicked = 0;
    var a = document.querySelector('.fav-item[data-favname="facebook/react"] a.name');
    if (!a) return { ok: false, why: 'no anchor' };
    a.click = function () { window.__clicked++; };
    return { ok: true, href: a.getAttribute('href') };
  })()`);
  await key('Enter', 'Enter', 13);
  const clicked = await cdp.js('window.__clicked');
  ok('Enter 打开当前这条（点了它的链接）', enter.ok && clicked === 1, { href: enter.href, clicked });

  const before = await cdp.js(`(function(){ return { n: document.querySelectorAll('.fav-item').length }; })()`);
  await key('f', 'KeyF', 70);
  const after = await cdp.js(`(function(){ return { n: document.querySelectorAll('.fav-item').length, favs: JSON.parse(localStorage.getItem('ghrank:favs') || '[]'), cursor: (function(){var i=-1;document.querySelectorAll('.fav-item').forEach(function(li,ix){if(li.classList.contains('is-cursor'))i=ix;}); return i;})() }; })()`);
  ok('按 f 取消当前这条收藏', before.n === 3 && after.n === 2 && after.favs.indexOf('facebook/react') < 0, {
    before: before.n,
    after: after.n,
    favs: after.favs,
  });
  ok('取消后焦点仍在列表里（不丢）', after.cursor >= 0, { cursor: after.cursor });

  cdp.close();
} else {
  console.log('SKIP UI 断言（线上没有后台口令）');
}

console.log('');
if (bad.length) {
  console.log('FAILED ' + bad.length + ' / ' + (pass + bad.length));
  bad.forEach((n) => console.log('  - ' + n));
  process.exit(1);
}
console.log('ALL OK (' + pass + ')  @' + BASE);
