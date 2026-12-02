// 备份（v4）：收藏 + 屏蔽 + 偏好 + 文章/阅读/导航资料；v2/v3 与老文件仍可导入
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
  push('线上备份载荷是 v4（含 blocked/prefs/library）', js.indexOf("type: 'backup', v: 4") >= 0 && js.indexOf('blocked: getBlocked()') >= 0 && js.indexOf('library,') >= 0, '');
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
  const payload = await js('typeof window.__backupPayload === "function" ? window.__backupPayload() : null');
  push('导出载荷是 v4 并包含四类本地资料', !!payload && payload.v === 4 && Array.isArray(payload.favs) && Array.isArray(payload.blocked) && !!payload.library &&
    Array.isArray(payload.library.articles) && !!payload.library.reading && Array.isArray(payload.library.navigation.tools) &&
    Array.isArray(payload.library.navigation.recent), payload && Object.keys(payload));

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

  // v4：文章稍后阅读、阅读进度、导航常用/最近一次恢复
  const v4 = {
    app: 'github-rank', type: 'backup', v: 4, t: Date.now(),
    favs: [], blocked: [], prefs: {},
    library: {
      articles: [{
        key: 'tech/1', id: '1796044337284', slug: 'tech/1', title: '设计出图 AI 提效工作台',
        savedAt: Date.now(), date: '2026-11-30', category: '技术',
      }],
      reading: {
        'tech/1': { progress: 0.47, read: false, title: '设计出图 AI 提效工作台', lastReadAt: Date.now() },
      },
      navigation: {
        tools: ['https://tinypng.com'],
        recent: ['https://github.com', 'https://developer.mozilla.org/zh-CN/'],
      },
    },
  };
  await js('window.__backupMerge(' + JSON.stringify(v4) + ", 'v4.json')");
  await wait(400);
  const lib4 = await js("JSON.parse(localStorage.getItem('ghrank:library:v4')||'null')");
  push('v4 导入文章稍后阅读', !!(lib4 && lib4.articles.some((x) => x.key === 'tech/1')), lib4 && lib4.articles);
  push('v4 导入阅读进度', !!(lib4 && lib4.reading['tech/1'] && Math.abs(lib4.reading['tech/1'].progress - 0.47) < 0.001), lib4 && lib4.reading);
  push('v4 导入导航常用与最近使用', !!(lib4 && lib4.navigation.tools.includes('https://tinypng.com') &&
    lib4.navigation.recent[0] === 'https://github.com' && lib4.navigation.recent.includes('https://developer.mozilla.org/zh-CN/')), lib4 && lib4.navigation);
  const navStored = await js(`({tools:JSON.parse(localStorage.getItem('ghrank:nav-favs')||'[]'),recent:JSON.parse(localStorage.getItem('ghrank:nav-recent')||'[]')})`);
  push('v4 导入同步兼容导航键', navStored.tools.includes('https://tinypng.com') && navStored.recent[0] === 'https://github.com', navStored);
  const msg4 = await js("document.getElementById('status').textContent");
  push('v4 导入提示说明文章与导航资料已恢复', /文章与导航本地资料/.test(msg4), msg4.slice(0, 100));

  // 再导一次：不重复
  await js('window.__backupMerge(' + JSON.stringify(v2) + ", 'backup.json')");
  await wait(400);
  const msg2 = await js("document.getElementById('status').textContent");
  push('重复导入不会重复添加', /新增 0/.test(msg2) === false && /已收藏过 2/.test(msg2) && (await js("JSON.parse(localStorage.getItem('ghrank:blocked')||'[]')")).length === 2, msg2.slice(0, 70));

  // v3：有偏好和收藏，但没有 library，仍应按旧格式导入
  const v3 = {
    app: 'github-rank', type: 'backup', v: 3, t: Date.now(),
    favs: ['sveltejs/svelte'], blocked: [], prefs: { dens: 'card' },
  };
  await js('window.__backupMerge(' + JSON.stringify(v3) + ", 'v3.json')");
  await wait(400);
  const v3res = await js(`({hasFav:(JSON.parse(localStorage.getItem('ghrank:favs')||'[]')).some(function(x){return (x&&x.name)==='sveltejs/svelte';}),dens:localStorage.getItem('ghrank:dens'),lib:localStorage.getItem('ghrank:library:v4')})`);
  push('v3 旧备份仍可导入收藏和偏好', v3res.hasFav && v3res.dens === 'card', v3res);

  // 老文件：type=favs
  await js("window.__backupMerge({ app: 'github-rank', type: 'favs', favs: ['rust-lang/rust'] }, 'old.json')");
  await wait(400);
  const favs2 = await js("JSON.parse(localStorage.getItem('ghrank:favs')||'[]')");
  const names2 = favs2.map((x) => typeof x === 'string' ? x : x && x.name);
  push('老格式（type:favs）仍能吃', names2.includes('rust-lang/rust') && names2.includes('facebook/react') && names2.length === 4, JSON.stringify(names2));

  // 纯数组（更老的手工文件）
  await js("window.__backupMerge(['vuejs/vue'], 'array.json')");
  await wait(400);
  const favs3 = await js("JSON.parse(localStorage.getItem('ghrank:favs')||'[]')");
  const names3 = favs3.map((x) => typeof x === 'string' ? x : x && x.name);
  push('纯数组文件也能吃', names3.includes('vuejs/vue') && names3.includes('sveltejs/svelte') && names3.length === 5, JSON.stringify(names3));

  // 垃圾文件：报错且不清空
  await js("window.__backupMerge({ hello: 'world' }, 'junk.json')");
  await wait(300);
  const msg3 = await js("document.getElementById('status').textContent");
  const favs4 = await js("JSON.parse(localStorage.getItem('ghrank:favs')||'[]')");
  push('不是备份的文件明确报错且不动数据', /不是备份文件/.test(msg3) && favs4.length === 5, msg3.slice(0, 40));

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
