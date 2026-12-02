// 门禁：榜单主题可分享、可回退，收藏摘要可跨榜单范围读取，旧收藏格式不丢失。
import { openCdp } from './lib/cdp.mjs';

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8126';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rows = [];
const check = (name, ok, detail) => {
  rows.push({ name, ok: !!ok, detail });
  console.log((ok ? 'OK   ' : 'FAIL ') + name + (detail === undefined ? '' : '  [' + JSON.stringify(detail) + ']'));
};

// 页面从 data/repos-week.js 读取静态数据；生产 Worker 不提供同名 JSON。
// 直接读取 window.__GHRANK_RANGES__.week，才能和访客实际加载的数据口径一致。
const order = await (await fetch(BASE + '/data/repos-week.js?t=' + Date.now())).text();
const reposWindow = {};
new Function('window', order)(reposWindow);
const rawRepos = reposWindow.__GHRANK_RANGES__ && reposWindow.__GHRANK_RANGES__.week;
const repos = rawRepos && Array.isArray(rawRepos.repos) ? rawRepos.repos : [];
const renderedOrder = repos.map((repo) => repo.name);
const byName = new Map(repos.map((repo) => [repo.name, repo]));
const weeklyRepos = renderedOrder.map((name) => byName.get(name)).filter(Boolean);
if (!weeklyRepos.some((repo) => (repo.topics || []).length)) throw new Error('榜单数据里没有带 topic 的项目');

const cdp = await openCdp({ width: 1440, height: 1000 });
const js = (expr) => cdp.js(expr);

async function openRank(query = '') {
  await cdp.send('Page.navigate', { url: BASE + '/' + query + (query ? '&' : '?') + 't=' + Date.now() });
  for (let i = 0; i < 30; i++) {
    const ready = await js("!!document.querySelector('#list .item .name') && !document.querySelector('#list .skel')");
    if (ready) return;
    await wait(200);
  }
  throw new Error('榜单没有完成渲染');
}

try {
  await cdp.init();
  await openRank();
  await js("localStorage.removeItem('ghrank:favs'); location.reload()");
  for (let i = 0; i < 30; i++) {
    if (await js("!!document.querySelector('#list .item .name') && !document.querySelector('#list .skel')")) break;
    await wait(200);
  }

  const tagged = await js(`(function(){
    var card=[].slice.call(document.querySelectorAll('#list .item')).find(function(li){
      return li.querySelector('[data-topic]');
    });
    if(!card) return null;
    var tag=card.querySelector('[data-topic]');
    tag.click();
    return tag.getAttribute('data-topic');
  })()`);
  await wait(700);
  const clicked = await js(`(function(){
    var ids=[].slice.call(document.querySelectorAll('#list .item .name')).map(function(a){return a.textContent;});
    return {
      topic:(new URLSearchParams(location.search)).get('topic')||'',
      bar:!document.getElementById('topicBar').hidden,
      name:(document.getElementById('topicName')||{}).textContent||'',
      cards:[].slice.call(document.querySelectorAll('#list .item')).filter(function(li){
        return li.querySelector('.name') && !li.classList.contains('ad-inline');
      }).length,
      names:ids
    };
  })()`);
  const actualTopic = tagged || clicked.topic;
  const expectedNames = weeklyRepos
    .filter((repo) => (repo.topics || []).some((item) => String(item).toLowerCase() === actualTopic.toLowerCase()))
    .slice(0, 20)
    .map((repo) => repo.name);
  check('点击 topic 写入 URL', !!tagged && clicked.topic === tagged, { tagged, clicked });
  check('topic 筛选条可见且命名正确', clicked.bar && clicked.name === tagged, clicked);
  check('topic 筛选后只保留精确匹配项目', clicked.cards > 0 && JSON.stringify(clicked.names) === JSON.stringify(expectedNames), { actual: clicked.names, expected: expectedNames });

  await cdp.send('Page.reload');
  for (let i = 0; i < 30; i++) {
    if (await js("!!document.querySelector('#list .item .name') && !document.querySelector('#list .skel')")) break;
    await wait(200);
  }
  const restored = await js("({topic:(new URLSearchParams(location.search)).get('topic')||'',bar:!document.getElementById('topicBar').hidden,name:(document.getElementById('topicName')||{}).textContent||''})");
  check('刷新后从 URL 还原 topic', restored.topic === tagged && restored.bar && restored.name === tagged, restored);

  await js("document.getElementById('topicClear').click()");
  await wait(600);
  const cleared = await js("({topic:(new URLSearchParams(location.search)).get('topic')||'',range:(new URLSearchParams(location.search)).get('range')||'',lang:(new URLSearchParams(location.search)).get('lang')||'',q:(new URLSearchParams(location.search)).get('q')||''})");
  check('清除 topic 不影响其他筛选', cleared.topic === '' && cleared.range === '' && cleared.lang === '' && cleared.q === '', cleared);

  const created = await js(`(function(){
    var card=[].slice.call(document.querySelectorAll('#list .item')).find(function(li){return li.querySelector('.fav');});
    if(!card) return null;
    card.querySelector('.fav').click();
    return [].slice.call(document.querySelectorAll('#list .item')).find(function(li){return li.querySelector('.fav');}) ? 'ok' : null;
  })()`);
  await wait(500);
  const snapshot = await js(`(function(){
    var list=JSON.parse(localStorage.getItem('ghrank:favs')||'[]');
    return list[0]||null;
  })()`);
  // GitHub 允许仓库描述为空；有描述时必须保存，没描述时至少保留名称、链接、
  // 语言和星标等判断字段，不能因为上游数据质量把一个合法收藏判成失败。
  check('收藏保存最小项目摘要快照',
    created === 'ok' && snapshot && snapshot.name && /^https:\/\/github\.com\//.test(snapshot.url || '') &&
    Number.isFinite(snapshot.stars) && Array.isArray(snapshot.topics),
    { created, snapshot });

  await openRank('?range=total&lang=JavaScript');
  await js(`(function(){
    var b=document.querySelector("#views [data-view='favs']");
    if(b) b.click();
    return 1;
  })()`);
  await wait(700);
  const favView = await js(`(function(){
    var item=document.querySelector('#list .fav-item');
    return {
      count:document.querySelectorAll('#list .fav-item').length,
      name:item?(item.querySelector('.name')||{}).textContent:'',
      detail:item?(item.querySelector('.desc')||{}).textContent:''
    };
  })()`);
  check('切换榜单范围后收藏仍显示摘要', favView.count === 1 && favView.name === snapshot.name && /★/.test(favView.detail || ''), favView);

  await js(`localStorage.setItem('ghrank:favs', JSON.stringify(['legacy/repo'])); location.reload()`);
  for (let i = 0; i < 30; i++) {
    if (await js("!!document.querySelector('#list .item .name') && !document.querySelector('#list .skel')")) break;
    await wait(200);
  }
  await js(`document.querySelector("#views [data-view='favs']").click()`);
  await wait(700);
  const legacy = await js(`(function(){
    var item=document.querySelector('#list .fav-item');
    return {count:document.querySelectorAll('#list .fav-item').length,name:item?(item.querySelector('.name')||{}).textContent:'',detail:item?(item.querySelector('.desc')||{}).textContent:''};
  })()`);
  check('旧字符串收藏兼容且给出补摘要提示', legacy.count === 1 && legacy.name === 'legacy/repo' && /旧版/.test(legacy.detail), legacy);
} finally {
  await cdp.close();
}

const bad = rows.filter((row) => !row.ok).length;
console.log(bad ? '\n' + bad + ' FAILED of ' + rows.length : '\nALL OK (' + rows.length + ')');
process.exit(bad ? 1 : 0);
