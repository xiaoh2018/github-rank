// 门禁：文章「置顶」在前台卡片与后台列表都可见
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

const home = await (await fetch(BASE + '/?v=' + Date.now())).text();
const adm = await (await fetch(BASE + '/admin?v=' + Date.now())).text();

ok('前台有置顶徽章样式（.pin-badge）', home.indexOf('.pin-badge{') > 0);
ok('前台卡片会按 pinned 打徽章', home.indexOf("pin.textContent='置顶'") > 0);
ok('前台列表把置顶排前面（排序里有 pinned）', home.indexOf('a.pinned?-1:1') > 0);
ok('后台列表行会显示「置顶」', adm.indexOf('(a.pinned ?') > 0);

if (!REMOTE) {
  const add = await (await fetch(BASE + '/api/articles', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      action: 'add',
      password: 'dev',
      article: {
        title: '置顶徽章测试',
        body: '这是一段测试正文，用来验证置顶徽章。'.repeat(3),
        date: '2026-11-29',
        category: 'tech',
        pinned: true,
      },
    }),
  })).json();
  ok('能建一篇置顶文章', add && add.ok === true, add && add.error);

  const list = await (await fetch(BASE + '/api/articles?password=dev')).json();
  const row = (list.articles || []).find((a) => a.title === '置顶徽章测试');
  ok('接口里 pinned 为真', !!(row && row.pinned === true), row && row.pinned);

  const cdp = await openCdp({ width: 1440, height: 1000 });
  await cdp.send('Page.navigate', { url: BASE + '/admin' });
  await new Promise((r) => setTimeout(r, 1200));
  await cdp.js(`(function(){ sessionStorage.setItem('adminPw','dev'); return 1; })()`);
  await cdp.send('Page.reload');
  await new Promise((r) => setTimeout(r, 1600));
  await cdp.js(`(function(){ var b = document.querySelector('.side [data-tab="articles"]'); if (b) b.click(); return 1; })()`);
  await new Promise((r) => setTimeout(r, 700));
  const ui = await cdp.js(`(function(){
    var rows = [...document.querySelectorAll('#artTbody tr')];
    var hit = rows.find(function (tr) { return /置顶徽章测试/.test(tr.textContent); });
    return { found: !!hit, text: hit ? hit.textContent.replace(/\\s+/g, ' ').slice(0, 80) : '', badge: !!(hit && hit.querySelector('.draft-badge')) };
  })()`);
  ok('后台列表那行带「置顶」徽章', ui.found && /置顶/.test(ui.text) && ui.badge, ui.text);

  await cdp.close();

  const del = await (await fetch(BASE + '/api/articles', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'bulk', op: 'remove', password: 'dev', ids: [row && row.id].filter(Boolean) }),
  })).json();
  await new Promise((r) => setTimeout(r, 1500));
  const after = await (await fetch(BASE + '/api/articles?password=dev&t=' + Date.now())).json();
  ok('清理干净（没有残留测试文）', (del && del.removed === 1) && !(after.articles || []).some((a) => a.title === '置顶徽章测试'), { removed: del && del.removed });
}

if (bad.length) {
  console.log('\n' + bad.length + ' 项失败');
  process.exit(1);
}
console.log('\nALL OK (' + pass + ')  @' + BASE);