// 门禁：本站没搜到就去 GitHub 全站找（0 命中兜底 + ?q= 可分享）
//   node scripts/check-gh-find.mjs                                       本地（dev-server 的 mock 返回 3 条 ghfind-demo/*）
//   PROBE_BASE=https://xxx.pages.dev node scripts/check-gh-find.mjs      线上（只看源码与接口，不开浏览器）
import { openCdp, runner } from './lib/cdp.mjs';

const BASE = (process.env.PROBE_BASE || 'http://127.0.0.1:8123').replace(/\/+$/, '');
const REMOTE = !!process.env.PROBE_BASE;
const JUNK = 'ghfindzzz';                    // 站内绝不可能有的词
const BUST = '&_=' + Date.now();             // 破的是 CDN/浏览器缓存，进不了 /api/gh-find 的缓存键
const rows = [];
const push = (name, ok, extra) => rows.push({ name, ok: !!ok, extra: extra === undefined ? '' : String(extra) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 接口 ----------
{
  const r = await fetch(BASE + '/api/gh-find?q=react' + BUST);
  const j = await r.json().catch(() => null);
  push('接口 /api/gh-find 返回 200', r.status === 200, r.status);
  const n = j && Array.isArray(j.items) ? j.items.length : -1;
  push(REMOTE ? '接口返回 ok + 1~20 条结果' : '接口返回 ok + 3 条结果（本地 mock）',
    j && j.ok === true && (REMOTE ? n > 0 && n <= 20 : n === 3), 'items=' + n + ' ' + JSON.stringify(j).slice(0, 100));
  const cc = String(r.headers.get('cache-control') || '');
  const ccAge = Number((cc.match(/max-age=(\d+)/) || [])[1] || 0);
  // 线上被 Zone 级 Browser Cache TTL 放大过（实测 14400），所以只要求「至少缓存 10 分钟」
  push('缓存不下于 10 分钟（max-age≥600）', ccAge >= 600, cc);
  push('每条都裁剪成前台能画的字段', j && j.items.every((it) => it.name && it.url && typeof it.stars === 'number' && typeof it.lang === 'string'), '');
  const empty = await fetch(BASE + '/api/gh-find?q=' + BUST);
  push('空关键词被挡（400）', empty.status === 400, empty.status);
  const tooLong = await fetch(BASE + '/api/gh-find?q=' + 'x'.repeat(120) + BUST);
  push('超长关键词被挡（400）', tooLong.status === 400, tooLong.status);
}

if (REMOTE) {
  const bundle = await (await fetch(BASE + '/js/bundle.js?v=' + Date.now())).text();
  push('线上前台带全站兜底逻辑', bundle.includes('ghFindRun') && bundle.includes('在 GitHub 上搜'), '');
  push('线上前台没有直连 api.github.com 搜仓库', !bundle.includes('search/repositories'), '');
  const live = await fetch(BASE + '/api/gh-find?q=react' + BUST);
  const lj = await live.json().catch(() => null);
  push('线上接口可用', live.status === 200 && lj && typeof lj.ok === 'boolean', live.status + ' ' + JSON.stringify(lj).slice(0, 80));
  process.exit(runner(rows) === 0 ? 0 : 1);
}

// ---------- 浏览器 ----------
const cdp = await openCdp({ width: 1440, height: 1100 });
const { send, js } = cdp;
await cdp.init();
const waitFor = async (expr, ms = 9000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await js(expr)) return true; await sleep(150); }
  return false;
};
const setQ = (v) => js('(function(){var q=document.getElementById("q"); if(!q) return 0; q.value=' + JSON.stringify(v) + '; q.dispatchEvent(new Event("input",{bubbles:true})); return 1;})()');

try {
  // 先拿到一个「站内真的有」的仓库名，用来验证「本地有命中就不出现」
  await cdp.goto(BASE + '/', 2600);
  const loaded = await waitFor('document.querySelectorAll("#list .item").length > 2', 10000);
  push('首页榜单加载完成', loaded, 'items=' + (await js('document.querySelectorAll("#list .item").length')));
  const localName = await js('((document.querySelector("#list .item .name")||{}).textContent||"").trim()');
  push('拿到一个站内已有的仓库名', /\//.test(localName), localName);

  // 1) 站内 0 命中 → 自动补一段 GitHub 全站结果
  await setQ(JUNK);
  const shown = await waitFor('(function(){var b=document.getElementById("ghFind");return !!b && !b.hidden && document.querySelectorAll("#ghFindList .ghfind-item").length===3;})()', 10000);
  push('0 命中时自动出现全站结果', shown, '');
  const box = await js(`(function(){
    var b = document.getElementById("ghFind");
    var it = document.querySelectorAll("#ghFindList .ghfind-item");
    var a = it[0] && it[0].querySelector("a");
    var stars = it[0] && it[0].querySelector(".ghfind-stars");
    var foot = document.querySelector("#ghFindFoot a");
    var empty = document.querySelector("#list .empty-item");
    return {
      hidden: b.hidden, live: b.getAttribute("aria-live"),
      title: (document.getElementById("ghFindTitle") || {}).textContent || "",
      note: (document.getElementById("ghFindNote") || {}).textContent || "",
      rows: it.length, name: a && a.textContent, href: a && a.getAttribute("href"),
      stars: stars && stars.textContent,
      foot: foot && foot.getAttribute("href"),
      emptyText: (empty && empty.textContent) || ""
    };
  })()`);
  push('说明写清「这是 GitHub 全站」', /GitHub/.test(box.title) && /GitHub/.test(box.note), box.title + ' | ' + box.note);
  push('结果行确实来自接口（ghfind-demo/alpha）', box.name === 'ghfind-demo/alpha' && box.href === 'https://github.com/ghfind-demo/alpha', box.name + ' -> ' + box.href);
  push('结果行带星标', /★/.test(box.stars || ''), box.stars);
  push('「看全部」深链带上了关键词', /github\.com\/search\?q=ghfindzzz&type=repositories/.test(box.foot || ''), box.foot);
  push('空态里给了 GitHub 搜索入口', /在 GitHub 上搜/.test(box.emptyText), '');
  push('结果区 aria-live=polite（读屏会念）', box.live === 'polite', box.live);

  // 2) 站内有命中 → 不出现（别拿全站结果盖住自己的榜单）
  await setQ(localName);
  await sleep(1200);
  push('本地有命中时不出现全站块', (await js('document.getElementById("ghFind").hidden === true')), await js('(document.getElementById("ghFindNote")||{}).textContent'));
  push('本地有命中时列表非空', (await js('document.querySelectorAll("#list .item:not(.empty-item):not(.ad-inline)").length')) > 0, '');

  // 3) 清空关键词 → 收起
  await setQ('');
  await sleep(600);
  push('清空关键词后全站块收起', (await js('document.getElementById("ghFind").hidden === true')), '');
  push('清空后地址里不再留着 q', (await js('location.search')).indexOf('q=') < 0, await js('location.search'));

  // 4) 关键词写进地址（可分享）
  await setQ(JUNK);
  await sleep(600);
  push('关键词写进地址栏', (await js('location.search')).indexOf('q=' + JUNK) >= 0, await js('location.search'));

  // 5) 直接打开 ?q= → 回填输入框 + 自动兜底
  await cdp.goto(BASE + '/?q=' + JUNK, 2800);
  const direct = await js(`(function(){
    return {
      v: (document.getElementById("q") || {}).value,
      hidden: document.getElementById("ghFind").hidden,
      rows: document.querySelectorAll("#ghFindList .ghfind-item").length,
      listRows: document.querySelectorAll("#list .item:not(.empty-item):not(.ad-inline)").length,
      empty: !!document.querySelector("#list .empty-item")
    };
  })()`);
  push('?q= 直接打开能回填搜索框', direct.v === JUNK, direct.v);
  push('?q= 直接打开也会自动兜底', direct.hidden === false && direct.rows === 3, JSON.stringify(direct));
  push('?q= 打开时站内确实是 0 条并给了空态', direct.listRows === 0 && direct.empty === true, JSON.stringify(direct));

  // 6) 390 宽：长仓库名不能把页面撑出横向滚动
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await cdp.goto(BASE + '/?q=' + JUNK, 3000);
  const narrow = await js('({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, rows: document.querySelectorAll("#ghFindList .ghfind-item").length, visible: !document.getElementById("ghFind").hidden })');
  push('390 宽下全站块仍然出现', narrow.visible === true && narrow.rows === 3, JSON.stringify(narrow));
  push('390 宽不横向溢出', narrow.sw <= narrow.iw + 1, JSON.stringify(narrow));
} finally {
  await cdp.close();
}
process.exit(runner(rows) === 0 ? 0 : 1);
