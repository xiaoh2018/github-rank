// 「相关阅读」门禁：/articles 点第一张卡片 → 阅读器底部出现 1~3 条相关阅读，
// 链接都是本站 /articles/… 规范地址，且不含当前这篇。
// 用法：先起 dev-server（8123），再 node scripts/check-related.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const base = (process.env.PROBE_BASE || process.env.URL || 'http://127.0.0.1:8123').replace(/\/+$/, '');
const url = base + '/articles';
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const port = 9500 + Math.floor(Math.random() * 300);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-rel-'));
const child = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=' + port, '--user-data-dir=' + prof, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let fails = 0;
const ok = (name, cond, detail) => { console.log((cond ? '  PASS  ' : '  FAIL  ') + name + (cond ? '' : '  [' + (detail == null ? '' : detail) + ']')); if (!cond) fails++; };

let target;
for (let i = 0; i < 40 && !target; i++) {
  try { const l = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json(); target = l.find((x) => x.type === 'page'); } catch {}
  if (!target) await sleep(250);
}
if (!target) { console.error('Chrome 没起来'); process.exit(1); }

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0;
const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const send = (method, params = {}) => { const i = ++id; ws.send(JSON.stringify({ id: i, method, params })); return new Promise((r) => pend.set(i, r)); };
const evalJs = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  return r.result && r.result.result ? r.result.result.value : undefined;
};

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url });
await sleep(2600);

const articles = await (await fetch(base + '/data/articles.json', { cache: 'no-store' })).json();
const publicArticles = articles.filter((a) => a && a.draft !== true && String(a.title || '').trim() && a.slug);
ok('公开文章数据可读取', publicArticles.length >= 1, 'public=' + publicArticles.length);
if (!publicArticles.length) {
  try { await send('Browser.close'); } catch {}
  child.kill();
  process.exit(1);
}

await send('Page.navigate', { url: base + '/articles/' + publicArticles[0].slug + '.html' });
await sleep(2600);
ok('文章详情阅读器已打开', await evalJs("!!document.querySelector('#reader') && !document.querySelector('#reader').hidden"), '');
await sleep(1500);

const desktopLayout = await evalJs(`(() => {
  const reader = document.querySelector('#reader');
  const main = document.querySelector('.reader-main');
  const aside = document.querySelector('.reader-aside');
  const title = document.querySelector('#rTitle');
  const body = document.querySelector('#rBody');
  const box = reader ? getComputedStyle(reader) : null;
  const rect = el => el ? el.getBoundingClientRect() : null;
  const filters = [...document.querySelectorAll('.filter-group,.article-count')];
  return {
    filtersHidden: filters.length > 0 && filters.every(el => getComputedStyle(el).display === 'none'),
    main: rect(main) && Math.round(rect(main).width),
    aside: rect(aside) && Math.round(rect(aside).width),
    titleX: rect(title) && Math.round(rect(title).x),
    bodyX: rect(body) && Math.round(rect(body).x),
    flatReader: !!box && box.borderTopWidth === '0px' && box.boxShadow === 'none',
    quicknav: !!document.querySelector('.reader-quicknav'),
    duplicateInfo: !!document.querySelector('.reader-note,#rAsideLinks')
  };
})()`);
ok('阅读态隐藏分类/标签筛选和计数', desktopLayout && desktopLayout.filtersHidden, JSON.stringify(desktopLayout));
ok('桌面正文 660px + 辅助栏 238px', desktopLayout && desktopLayout.main === 660 && desktopLayout.aside === 238, JSON.stringify(desktopLayout));
ok('标题与正文左边缘对齐', desktopLayout && desktopLayout.titleX === desktopLayout.bodyX, JSON.stringify(desktopLayout));
ok('阅读页去掉外层卡片', desktopLayout && desktopLayout.flatReader, JSON.stringify(desktopLayout));
ok('不再重复放快捷入口和侧栏信息', desktopLayout && !desktopLayout.quicknav && !desktopLayout.duplicateInfo, JSON.stringify(desktopLayout));

const info = await evalJs(`(() => {
  const box = document.querySelector('.related');
  if (!box) return { found: false };
  const links = [...box.querySelectorAll('a')].map(a => a.getAttribute('href') || '');
  return {
    found: true,
    h2: (box.querySelector('h2') || {}).textContent || '',
    n: links.length,
    links,
    selfTitle: (document.querySelector('#rTitle') || {}).textContent || '',
    titles: [...box.querySelectorAll('a')].map(a => a.textContent.trim()),
  };
})()`);

if (publicArticles.length > 1) {
  ok('阅读器里有「相关阅读」', !!info.found, JSON.stringify(info).slice(0, 120));
} else {
  ok('只有一篇公开文章时不显示空的相关阅读', !info.found, JSON.stringify(info).slice(0, 120));
}
if (info.found) {
  ok('标题是相关阅读', info.h2.trim() === '相关阅读', info.h2);
  ok('条数 1~3', info.n >= 1 && info.n <= 3, 'n=' + info.n);
  ok('链接都是本站 /articles/ 规范地址', info.links.every((h) => h.indexOf('/articles/') === 0 && h.endsWith('.html')), info.links.join(','));
  ok('不含当前这篇', !info.titles.some((t) => t === info.selfTitle.trim()), info.selfTitle + ' / ' + info.titles.join(' | '));
}

await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await send('Page.navigate', { url: base + '/articles/' + publicArticles[0].slug + '.html?clean-probe=' + Date.now() });
await sleep(2200);
const mobileLayout = await evalJs(`(() => {
  const body = document.querySelector('#rBody');
  const toc = document.querySelector('#rToc');
  const related = document.querySelector('.related');
  const end = document.querySelector('.reader-end');
  const rect = el => el ? el.getBoundingClientRect() : null;
  const filters = [...document.querySelectorAll('.filter-group,.article-count')];
  return {
    filtersHidden: filters.length > 0 && filters.every(el => getComputedStyle(el).display === 'none'),
    body: rect(body) && Math.round(rect(body).bottom),
    toc: rect(toc) && Math.round(rect(toc).top),
    related: rect(related) && Math.round(rect(related).top),
    end: rect(end) && Math.round(rect(end).top),
    tocOpen: !!(toc && toc.open),
    width: document.documentElement.scrollWidth,
    viewport: document.documentElement.clientWidth
  };
})()`);
ok('390 正文优先、目录默认收起', mobileLayout && mobileLayout.body <= mobileLayout.toc && !mobileLayout.tocOpen, JSON.stringify(mobileLayout));
ok('390 相关阅读与继续浏览顺序正确', mobileLayout && mobileLayout.related < mobileLayout.end, JSON.stringify(mobileLayout));
ok('390 阅读态筛选已隐藏且无横向溢出', mobileLayout && mobileLayout.filtersHidden && mobileLayout.width <= mobileLayout.viewport + 1, JSON.stringify(mobileLayout));

// 关闭再开另一篇，确认仍能渲染（防 state 残留）
if (publicArticles.length > 1) {
  await send('Page.navigate', { url: base + '/articles/' + publicArticles[1].slug + '.html' });
  await sleep(1800);
  const again = await evalJs(`document.querySelectorAll('.related li').length`);
  ok('换一篇仍有相关阅读', again >= 1, 'n=' + again);
} else {
  ok('单篇边界不会残留相关阅读状态', !info.found, JSON.stringify(info).slice(0, 120));
}

console.log(fails ? `相关阅读门禁 ${fails} 项失败` : '相关阅读门禁全部通过');
try { await send('Browser.close'); } catch {}
child.kill();
process.exit(fails ? 1 : 0);
