/* 由 js/ 下的各模块合并而成：普通脚本，双击 index.html 即可运行 */
(function () {
'use strict';
// 尊重系统「减少动态效果」：平滑滚动交给统一助手
window.__motionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
window.__sb = function () { return window.__motionQuery && window.__motionQuery.matches ? 'auto' : 'smooth'; };
// ===== config.js =====
// 常量与分类规则（ES Module）
const RANGES = {
  week: { days: 7 },
  month: { days: 30 },
  year: { days: 365 },
  total: { days: 0 },   // 总榜：全站星标前 500，不分时间
  all: { days: 0 }      // 旧链接 ?range=all 兼容，数据同 total
};

const LANGS = ['JavaScript', 'TypeScript', 'Python', 'Go', 'Rust', 'Java', 'C++', 'C', 'C#', 'PHP', 'Ruby', 'Swift', 'Kotlin', 'Dart', 'Shell'];

const LANG_COLORS = {
  JavaScript: '#f1e05a', TypeScript: '#3178c6', Python: '#3572A5', Go: '#00ADD8', Rust: '#dea584',
  Java: '#b07219', 'C++': '#f34b7d', C: '#555555', 'C#': '#178600', PHP: '#4F5D95',
  Ruby: '#701516', Swift: '#F05138', Kotlin: '#A97BFF', Dart: '#00B4AB', Shell: '#89e051'
};

// 分类在已拉取的项目里按 topics / 描述关键词过滤（GitHub 搜索不支持 OR 分组）
// hint 是给读者看的一句话解释（title），不要放技术标签原文
const CATS = [
  { id: '', label: '全部' },
  { id: 'ai', label: 'AI 与大模型', topics: ['ai', 'llm', 'machine-learning', 'deep-learning', 'gpt', 'agents', 'ai-agents', 'openai', 'claude', 'diffusion'], kw: ['ai', 'llm', 'gpt', 'neural', 'model'] },
  { id: 'tools', label: '效率工具', topics: ['cli', 'tools', 'automation', 'productivity', 'utility'], kw: ['tool', 'cli', '自动化', '效率'] },
  { id: 'frontend', label: 'Web 前端', topics: ['frontend', 'react', 'vue', 'web', 'css', 'nextjs', 'typescript'], kw: ['web', '前端', 'react', 'vue'] },
  { id: 'devtools', label: '开发工具', topics: ['developer-tools', 'devtools', 'ide', 'editor', 'debugger'], kw: ['developer', 'ide', '编辑器'] },
  { id: 'security', label: '安全', topics: ['security', 'pentest', 'vulnerability', 'cve', 'privacy'], kw: ['security', '安全', '隐私'] },
  { id: 'data', label: '数据与后端', topics: ['database', 'sql', 'backend', 'api', 'server'], kw: ['database', '数据库', 'api', '后端'] },
  { id: 'game', label: '游戏', topics: ['game', 'gamedev', 'game-engine', 'games'], kw: ['game', '游戏'] },
  { id: 'learn', label: '学习资源', topics: ['awesome', 'tutorial', 'learning', 'interview', 'course'], kw: ['tutorial', '教程', '学习'] }
];

function matchCat(r, cat) {
  if (!cat || !cat.topics) return true;
  const topics = new Set(r.topics || []);
  if (cat.topics.some(t => topics.has(t))) return true;
  const desc = (r.desc || '').toLowerCase();
  return cat.kw.some(k => desc.includes(k));
}

// ===== state.js =====
// 页面共享状态（ES Module 单例）
const state = {
  view: 'repos',          // repos | devs | orgs
  range: 'week',
  lang: '',
  cat: '',
  topic: '',
  sort: 'stars',          // stars | trend | activity | forks | updated
  q: '',
  page: 1,
  pageSize: 20,
  favOnly: false,
  repos: [],
  trend: {},              // name -> {dStars, dRank, isNew}
  dropped: [],            // 相对上次快照掉出榜的项目
  hasBase: false,         // 是否已经有至少 1 小时前的快照可对比
  users: [],
  density: densLoad(),
};

// ===== cache.js =====
// 缓存 / 收藏 / Token / 趋势快照（ES Module）
const CACHE_TTL = 2 * 60 * 60 * 1000;     // 2 小时内直接命中
const STALE_TTL = 24 * 60 * 60 * 1000;    // 24 小时内可先显示再后台刷新
const CACHE_PREFIX = 'ghrank:cache:';
const SNAP_PREFIX = 'ghrank:snap:';
const SNAP_MAX = 6;                              // 每个查询保留最近 6 份快照
const SNAP_GAP = 60 * 60 * 1000;                 // 1 小时内不重复记快照，也不和自己比
const TOKEN_KEY = 'ghrank:token';
const FAV_KEY = 'ghrank:favs';
const LIBRARY_KEY = 'ghrank:library:v4';

function safeParse(s, fb) {
  try { return JSON.parse(s) ?? fb; } catch (e) { return fb; }
}

// ---------- 榜单缓存 ----------
function readCache(key, maxAge) {
  const c = readCacheEntry(key, maxAge);
  return c ? c.repos : null;
}

// 返回完整缓存记录（含保存时间 t），过期或不存在返回 null
function readCacheEntry(key, maxAge) {
  const c = safeParse(localStorage.getItem(key), null);
  return c && Date.now() - c.t < (maxAge || CACHE_TTL) ? c : null;
}

function saveCache(key, repos) {
  const data = JSON.stringify({ t: Date.now(), repos });
  try { localStorage.setItem(key, data); return; } catch (e) { /* 满了，淘汰后重试 */ }
  const keys = Object.keys(localStorage)
    .filter(k => k.startsWith(CACHE_PREFIX) && k !== key)
    .map(k => [k, (safeParse(localStorage.getItem(k), {}) || {}).t || 0])
    .sort((a, b) => a[1] - b[1]);
  for (const [k] of keys) {                                   // 最旧优先，装下为止
    localStorage.removeItem(k);
    try { localStorage.setItem(key, data); return; } catch (err) { /* 继续 */ }
  }
}

// ---------- 收藏 ----------
function getFavs() {
  return new Set(favSnapshots().map(x => x.name));
}
function toggleFav(name) {
  const f = getFavs();
  if (f.has(name)) {
    removeFavRepo(name);
    f.delete(name);
  } else {
    const repo = (state.repos || []).find(r => r.name === name);
    saveFavRepo(repo || { name });
    f.add(name);
  }
  return f.has(name);
}

function favEntryName(x) {
  if (typeof x === 'string') return x.trim();
  if (x && typeof x === 'object') return String(x.name || '').trim();
  return '';
}

function favRepoSnapshot(r) {
  if (!r || !r.name) return null;
  return {
    name: r.name,
    url: repoUrl(r),
    desc: String(r.desc_zh || r.desc || '').slice(0, 500),
    desc_zh: String(r.desc_zh || '').slice(0, 500),
    lang: r.lang || '',
    stars: Number(r.stars) || 0,
    forks: Number(r.forks) || 0,
    license: r.license || '',
    topics: Array.isArray(r.topics) ? r.topics.slice(0, 5) : [],
    updated: r.updated || '',
    savedAt: Date.now(),
  };
}

function favSnapshots() {
  const raw = safeParse(localStorage.getItem(FAV_KEY), []);
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  const seen = new Set();
  list.forEach(x => {
    const name = favEntryName(x);
    if (!name || seen.has(name)) return;
    seen.add(name);
    out.push(typeof x === 'string' ? { name } : Object.assign({}, x, { name }));
  });
  return out;
}

function saveFavSnapshots(list) {
  const seen = new Set();
  const clean = [];
  (list || []).forEach(x => {
    const name = favEntryName(x);
    if (!name || seen.has(name)) return;
    seen.add(name);
    clean.push(typeof x === 'string' ? { name } : Object.assign({}, x, { name }));
  });
  localStorage.setItem(FAV_KEY, JSON.stringify(clean));
  return clean;
}

function favSnapshotOf(name) {
  return favSnapshots().find(x => x.name === name) || null;
}

function saveFavRepo(r) {
  const entry = favRepoSnapshot(r);
  if (!entry) return false;
  const list = favSnapshots();
  const idx = list.findIndex(x => x.name === entry.name);
  if (idx >= 0) list[idx] = Object.assign({}, list[idx], entry);
  else list.unshift(entry);
  saveFavSnapshots(list);
  return true;
}

function removeFavRepo(name) {
  saveFavSnapshots(favSnapshots().filter(x => x.name !== name));
}

// ---------- 统一本地资料库 ----------
// 收藏继续读写 ghrank:favs，保证旧页面和旧备份可用；文章与导航回访统一存一份，
// 这样导出不必让用户分别备份三类数据，单个模块也不会覆盖另一个模块的键。
function defaultLibrary() {
  return { v: 4, t: Date.now(), articles: [], reading: {}, navigation: { tools: [], recent: [] } };
}
function readLibrary() {
  const raw = safeParse(localStorage.getItem(LIBRARY_KEY), null);
  const base = defaultLibrary();
  if (!raw || typeof raw !== 'object') return base;
  return {
    v: 4,
    t: Number(raw.t) || Date.now(),
    articles: Array.isArray(raw.articles) ? raw.articles : [],
    reading: raw.reading && typeof raw.reading === 'object' ? raw.reading : {},
    navigation: {
      tools: Array.isArray(raw.navigation && raw.navigation.tools) ? raw.navigation.tools : [],
      recent: Array.isArray(raw.navigation && raw.navigation.recent) ? raw.navigation.recent : [],
    },
  };
}
function writeLibrary(next) {
  const data = Object.assign(defaultLibrary(), next || {});
  data.v = 4;
  data.t = Date.now();
  try { localStorage.setItem(LIBRARY_KEY, JSON.stringify(data)); return data; }
  catch (e) { return readLibrary(); }
}
function clearArticleReading() {
  const lib = readLibrary();
  lib.reading = {};
  writeLibrary(lib);
  try { window.dispatchEvent(new CustomEvent('ghrank-library-change')); } catch (e) {}
}
function readLocal(key, fallback) {
  try { return safeParse(localStorage.getItem(key), fallback); } catch (e) { return fallback; }
}
function writeLocal(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; }
}

// 导航收藏/最近使用：文章静态页与首页共用同一套资料库键。
function navRead() {
  const lib = readLibrary();
  return {
    favs: readLocal('ghrank:nav-favs', []).filter(x => typeof x === 'string').slice(0, 24),
    recent: lib.navigation.recent.filter(x => typeof x === 'string').slice(0, 12),
  };
}
function navWriteFavs(list) {
  writeLocal('ghrank:nav-favs', [...new Set(list.filter(x => typeof x === 'string'))].slice(0, 24));
}
function navWriteRecent(list) {
  const clean = [...new Set(list.filter(x => typeof x === 'string'))].slice(0, 12);
  const lib = readLibrary();
  lib.navigation.recent = clean;
  writeLibrary(lib);
}

// 文章稍后阅读 / 阅读进度 / 已读状态。
function articleKey(a) {
  return String((a && (a.slug || a.id)) || '').replace(/^\/+/, '');
}
function articleReadState(a) {
  const key = articleKey(a);
  const lib = readLibrary();
  const item = key ? lib.reading[key] : null;
  return item && typeof item === 'object' ? item : { progress: 0, read: false };
}
function articleSaveLater(a, later) {
  const key = articleKey(a);
  if (!key) return;
  const lib = readLibrary();
  const list = lib.articles.filter(x => x && x.key !== key);
  if (later) {
    list.unshift({
      key, id: String(a.id || ''), slug: String(a.slug || ''), title: String(a.title || '').slice(0, 200),
      savedAt: Date.now(), date: String(a.date || '').slice(0, 20), category: String(a.category || ''),
    });
  }
  lib.articles = list;
  writeLibrary(lib);
}
function articleMostRecent() {
  const lib = readLibrary();
  const articles = lib.articles.map(x => ({ state: 'later', at: Number(x.savedAt) || 0, key: x.key, title: x.title }));
  Object.keys(lib.reading).forEach(key => {
    const r = lib.reading[key] || {};
    articles.push({ state: r.read ? 'read' : 'reading', at: Number(r.lastReadAt) || 0, key, title: r.title || '' });
  });
  return articles.filter(x => x.key).sort((a, b) => b.at - a.at)[0] || null;
}
window.__ghrankLibrary = { key: LIBRARY_KEY, read: readLibrary, write: writeLibrary, navRead, clearReading: clearArticleReading };
window.__ghrankArticle = { key: articleKey, state: articleReadState, later: articleSaveLater, recent: articleMostRecent };

// ---------- Token ----------
const getToken = () => localStorage.getItem(TOKEN_KEY) || '';
function setToken(v) {
  if (v) localStorage.setItem(TOKEN_KEY, v);
  else localStorage.removeItem(TOKEN_KEY);
}

// ---------- 趋势快照：按查询存 [{t, repos:[{n,s}]}]，最新在前 ----------
function readSnaps(q) { return safeParse(localStorage.getItem(SNAP_PREFIX + q), []); }

function pushSnap(q, repos) {
  const list = readSnaps(q);
  const last = list[0];
  if (last && Date.now() - last.t < SNAP_GAP) return;
  list.unshift({ t: Date.now(), repos: repos.map(r => ({ n: r.name, s: r.stars })) });
  try { localStorage.setItem(SNAP_PREFIX + q, JSON.stringify(list.slice(0, SNAP_MAX))); }
  catch (e) { /* 存不下就算了，趋势是增强功能 */ }
}

// 是否已有至少 1 小时前的快照可对比
function hasBaseSnap(q) {
  const cutoff = Date.now() - SNAP_GAP;
  return readSnaps(q).some(s => s.t <= cutoff);
}

// 和至少 1 小时前的快照对比：每个项目的星标增量和排名变化
function diffSnap(q, repos) {
  const cutoff = Date.now() - SNAP_GAP;
  const old = readSnaps(q).find(s => s.t <= cutoff);
  if (!old) return {};
  const map = {};
  old.repos.forEach((r, i) => { map[r.n] = { s: r.s, r: i + 1 }; });
  const out = {};
  repos.forEach((r, i) => {
    const o = map[r.name];
    out[r.name] = {
      dStars: o ? r.stars - o.s : null,
      dRank: o ? o.r - (i + 1) : null,   // 正数 = 排名上升
      isNew: !o
    };
  });
  return out;
}

// 相对上次快照掉出本榜的项目（按上次排名排序，最多 20 个）
function droppedSnap(q, repos) {
  const cutoff = Date.now() - SNAP_GAP;
  const old = readSnaps(q).find(s => s.t <= cutoff);
  if (!old) return [];
  const now = new Set(repos.map(r => r.name));
  return old.repos
    .map((r, i) => ({ name: r.n, stars: r.s, rank: i + 1 }))
    .filter(x => !now.has(x.name))
    .slice(0, 20);
}

// ---------- 新进 / 掉出（只和本机快照比，不猜） ----------
function churnOf(q, repos) {
  const list = readSnaps(q);
  if (!list.length) return null;
  const old = list[list.length - 1];
  const hours = Math.max(1, Math.round((Date.now() - old.t) / 3600000));
  const before = new Set(old.repos.map(r => r.n));
  const nowNames = new Set(repos.map(r => r.name));
  const fresh = repos.filter(r => !before.has(r.name)).map(r => r.name);
  const gone = old.repos.filter(r => !nowNames.has(r.n)).map(r => r.n);
  return { hours: hours, fresh: fresh, gone: gone };
}
function paintChurn() {
  const box = document.getElementById("list");
  if (!box) return;
  let bar = document.getElementById("churnBar");
  const info = state.view === "repos" && state.repos.length ? churnOf(buildQuery(state), visibleRepos()) : null;
  if (!info || (!info.fresh.length && !info.gone.length)) { if (bar) bar.remove(); return; }
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "churnBar";
    bar.setAttribute("role", "status");
    bar.style.cssText = "margin:0 0 10px;padding:8px 12px;border:1px solid var(--border);border-radius:12px;font-size:13px;color:var(--muted);background:var(--chip)";
    box.parentNode.insertBefore(bar, box);
  }
  bar.textContent = "";
  const t = document.createElement("span");
  t.textContent = "较 " + info.hours + " 小时前的记录：新进 " + info.fresh.length + " 个 · 掉出 " + info.gone.length + " 个";
  bar.append(t);
  if (info.fresh.length) {
    const d = document.createElement("button");
    d.type = "button";
    d.className = "btn ghost";
    d.id = "churnMore";
    d.style.cssText = "min-height:30px;margin-left:10px";
    d.textContent = "看是哪几个";
    const det = document.createElement("div");
    det.id = "churnList";
    det.hidden = true;
    det.style.cssText = "margin-top:6px;font-size:12.5px;line-height:1.9;word-break:break-all";
    det.textContent = "新进：" + info.fresh.slice(0, 5).join("、") + (info.fresh.length > 5 ? " …" : "") + (info.gone.length ? "　掉出：" + info.gone.slice(0, 5).join("、") + (info.gone.length > 5 ? " …" : "") : "");
    d.onclick = function () { det.hidden = !det.hidden; d.textContent = det.hidden ? "看是哪几个" : "收起"; };
    bar.append(d, det);
  }
}
// ===== api.js =====
// GitHub API：分段 + 分页扩量、用户榜、详情（README / Release / 贡献者）、活跃度（ES Module）



const MIN_STARS = 50;
const PAGE_SIZE = 100;          // GitHub 单页上限
const PAGES_PER_SEG = 3;        // 每段最多翻 3 页（300 条）
const MAX_TOTAL = 500;          // 合并后最多保留 500 条

// 各时间范围的星标区间（互不重叠，由高到低）
const SEGMENTS = {
  week:  [{ lo: 500 }, { lo: 200, hi: 500 }, { lo: 50, hi: 200 }],
  month: [{ lo: 1000 }, { lo: 200, hi: 1000 }, { lo: 50, hi: 200 }],
  year:  [{ lo: 2000 }, { lo: 500, hi: 2000 }, { lo: 100, hi: 500 }, { lo: 50, hi: 100 }],
  total: [{ lo: 1000 }],
  all:   [{ lo: 1000 }]
};

function dateStr(daysAgo) {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return d.toISOString().slice(0, 10);
}

window.__snapKey = function () { return SNAP_PREFIX + buildQuery(state); };
function buildQuery(state) {
  const parts = ['stars:>' + MIN_STARS];
  const days = RANGES[state.range].days;
  if (days) parts.push('created:>' + dateStr(days));
  if (state.lang) parts.push('language:"' + state.lang + '"');
  return parts.join(' ');
}

function segQuery(base, seg) {
  const stars = seg.hi ? `stars:${seg.lo}..${seg.hi}` : `stars:>${seg.lo}`;
  return base.replace('stars:>' + MIN_STARS, stars);
}

async function fetchSearch(q, kind = 'repositories', sort = 'stars', page = 1, outerSignal) {
  let url = `https://api.github.com/search/${kind}?q=${encodeURIComponent(q)}` +
      `&sort=${sort}&order=desc&per_page=${PAGE_SIZE}&page=${page}`;
  const headers = { Accept: 'application/vnd.github+json' };
  const token = getToken();
  if (token) headers.Authorization = 'Bearer ' + token;
  else if (serverMode && kind === 'repositories') url = '/api/gh-search?q=' + encodeURIComponent(q) + '&sort=' + sort + '&page=' + page + '&per_page=' + PAGE_SIZE;
  let res;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  // 外部（读者点「取消」）也要能中断：两路 abort 收拢到同一个 controller
  if (outerSignal) {
    if (outerSignal.aborted) ctrl.abort();
    else outerSignal.addEventListener('abort', () => ctrl.abort(), { once: true });
  }
  try {
    res = await fetch(url, { headers, signal: ctrl.signal });
    } catch (e) {
    clearTimeout(timer);
    throw new Error(e.name === 'AbortError'
      ? '请求超时（GitHub 接口响应太慢），请重试或稍后再来。'
      : '网络请求失败，请检查网络连接后重试。');
    }
  if ((res.status === 403 || res.status === 429) && serverMode && !token) {
    clearTimeout(timer);
    throw new Error('服务器共用的额度已用完，请在「设置」中填写你自己的 Token 后再刷新。');
  }
  if (res.status === 403 || res.status === 429) {
    clearTimeout(timer);
    throw new Error(token
      ? '已触发 GitHub 请求限制，当前 Token 的额度也已用完，请稍后再试。'
      : '已触发 GitHub 请求限制（未填 Token 时搜索每分钟只能 10 次），请稍后再试；也可以在「设置」中填写 Token。');
  }
  if (res.status === 401) { clearTimeout(timer); throw new Error('Token 无效或已过期，请在「设置」中重新填写。'); }
  if (res.status === 422) { clearTimeout(timer); throw new Error('查询条件无效，请换一个筛选条件。'); }
  if (!res.ok) { clearTimeout(timer); throw new Error('请求失败（HTTP ' + res.status + '），请稍后重试。'); }
  // 读取返回内容也要受超时保护，否则响应体卡住时整个刷新会一直停在进度文字上
  let data;
  try {
    data = await res.json();
  } catch (e) {
    throw new Error(e.name === 'AbortError'
      ? '请求超时（GitHub 接口响应太慢），请重试或稍后再来。'
      : '返回内容解析失败，请稍后重试。');
  } finally { clearTimeout(timer); }
  return data.items || [];
}

function trimRepo(r) {
  return {
    name: r.full_name, url: r.html_url, desc: r.description || '',
    lang: r.language || '', stars: r.stargazers_count, forks: r.forks_count,
    issues: r.open_issues_count, updated: r.updated_at, pushed: r.pushed_at,
    created: r.created_at, license: (r.license && r.license.spdx_id) || '',
    topics: (r.topics || []).slice(0, 5)
  };
}

// ---------- 静态数据：meta + 每个时间范围一个文件，用到才加载 ----------
// 以前四个 range 全塞在 data/repos.js（约 400KB 压缩后），页面只用其中一个。
// 现在首屏只下载 meta（约 2KB）+ 当前 range（约 100KB）。
const RANGE_FILES = {
  week: 'data/repos-week.js',
  month: 'data/repos-month.js',
  year: 'data/repos-year.js',
  total: 'data/repos-total.js',
  all: 'data/repos-total.js'   // 旧链接兼容，同一份数据
};
const rangePending = {};
const rangeUsedFallback = {};   // 用了备用文件（repos-all.js）的 range：要提示读者可能不是最新
const RANGE_TIMEOUT = 12000;    // 数据文件 12 秒没响应就当失败，别让骨架屏一直转

// 兼容旧版单文件（window.__GHRANK_DATA__）：旧 Worker 或旧缓存页面还会加载它
function staticMeta() {
  const m = window.__GHRANK_META__;
  if (m && m.generatedAt) return m;
  const old = window.__GHRANK_DATA__;
  return old && old.generatedAt ? old : null;
}

function staticUsers() {
  const m = window.__GHRANK_META__;
  if (m && m.users) return m.users;
  const old = window.__GHRANK_DATA__;
  return old && old.users ? old.users : null;
}

function staticRange(name) {
  const old = window.__GHRANK_DATA__;
  if (old && old.ranges && old.ranges[name]) return old.ranges[name];
  const map = window.__GHRANK_RANGES__;
  return (map && map[name]) || null;
}

// 按需插入 <script> 加载某个 range；失败返回 reject，调用方降级到实时拉取
function ensureRange(name) {
  const ready = staticRange(name);
  if (ready) return Promise.resolve(ready);
  const file = RANGE_FILES[name];
  if (!file) return Promise.resolve(null);
  if (rangePending[name]) return rangePending[name];
  rangePending[name] = new Promise((resolve, reject) => {
    // settle-once：主文件失败→备用文件这段里，只有第一次结算算数，
    // 否则会出现「promise 永远 pending → 骨架屏一直转」的情况。
    let settled = false;
    const finish = (ok, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      delete rangePending[name];
      if (ok) resolve(val);
      else reject(val);
    };
    // 请求被中间层吞掉（既不 onload 也不 onerror）时也要有尽头
    const timer = setTimeout(() => {
      finish(false, Object.assign(new Error('数据文件加载超时'), { rangeFile: name }));
    }, RANGE_TIMEOUT);
    const s = document.createElement('script');
    // 不带 ?v=：与 <link rel="preload"> 的 URL 保持一致，否则会重复下载；缓存由 600s/900s TTL 兜底
  s.src = file;
    s.async = true;
    s.onload = () => {
      const got = (window.__GHRANK_RANGES__ || {})[name];
      if (got && Array.isArray(got.repos)) finish(true, got);
      else finish(false, new Error('数据文件格式不对'));
    };
    s.onerror = () => {
      // 总榜文件是后加的：Worker 还没重新部署、或边缘缓存里还是旧 SITE 映射时会 404。
      // 这时退到仓库里仍然存在的旧 data/repos-all.js，页面不至于空掉；但要告诉读者「这是备用的」。
      if (file !== 'data/repos-all.js') {
        const alt = document.createElement('script');
        alt.src = 'data/repos-all.js';
        alt.async = true;
        alt.onload = () => {
          const map2 = window.__GHRANK_RANGES__ || {};
          const got = map2[name] || map2.all;
          if (got && Array.isArray(got.repos)) {
            rangeUsedFallback[name] = true;
            finish(true, got);
          } else finish(false, new Error('数据文件加载失败'));
        };
        alt.onerror = () => finish(false, Object.assign(new Error('数据文件加载失败'), { rangeFile: name }));
        document.head.appendChild(alt);
        return;
      }
      finish(false, Object.assign(new Error('数据文件加载失败'), { rangeFile: name }));
    };
    document.head.appendChild(s);
  });
  return rangePending[name];
}

// 分段 + 分页拉取，合并去重。返回 {repos, partial}；partial=中途失败，只用了已拿到的数据（不缓存）
async function loadRepos(state, bypassCache, onProgress, signal) {
  const base = buildQuery(state);
  const key = CACHE_PREFIX + base;
  if (!bypassCache) {
    const cached = readCache(key);
    if (cached) return { repos: cached, partial: false };
  } else localStorage.removeItem(key);

  const segs = SEGMENTS[state.range] || SEGMENTS.all;
  const out = [];
  const seen = new Set();
  let partial = false;
  // 总榜要翻得更深（GitHub 搜索最多 1000 条），其它时间范围仍按 3 页/段控制请求量
  const deep = state.range === 'total' || state.range === 'all';
  const maxPages = deep ? 10 : PAGES_PER_SEG;
  outer: for (const seg of segs) {
    for (let page = 1; page <= maxPages; page++) {
      if (signal && signal.aborted) { partial = out.length > 0; break outer; }
      let items;
      try {
        items = await fetchSearch(segQuery(base, seg), 'repositories', 'stars', page, signal);
      } catch (e) {
        if (out.length) { partial = true; break outer; }   // 已有数据，容忍部分失败
        throw e;
      }
      items.forEach(r => {
        if (!seen.has(r.full_name)) { seen.add(r.full_name); out.push(trimRepo(r)); }
      });
      if (onProgress) onProgress(out.length);
      if (items.length < PAGE_SIZE) break;                  // 这一段已经取完
    }
    if (out.length >= MAX_TOTAL) break;
  }
  out.sort((a, b) => b.stars - a.stars);
  const repos = out.slice(0, MAX_TOTAL);
  if (!partial) {
    saveCache(key, repos);
    pushSnap(base, repos);
  }
  return { repos, partial };
}

// 开发者榜 / 组织榜：搜索接口不返回粉丝数，所以按粉丝数排序后只显示账号
async function loadUsers(kind, bypassCache) {
  // 默认走静态数据（data/repos-meta.js 里的 users），不发请求；没有静态数据时降级到实时拉取
  const sd = !bypassCache && staticUsers();
  const staticList = sd && (kind === 'org' ? sd.orgs : sd.devs);
  if (Array.isArray(staticList)) return staticList.filter(u => !u.kind || u.kind === kind);
  const q = 'type:' + kind + ' followers:>1000';
  const key = CACHE_PREFIX + 'users:' + q;
  if (!bypassCache) {
    const cached = readCache(key);
    if (cached) return cached;
  } else localStorage.removeItem(key);
  const items = await fetchSearch(q, 'users', 'followers', 1);
  const users = items.slice(0, 50).map(u => ({ login: u.login, url: u.html_url, avatar: u.avatar_url }));
  saveCache(key, users);
  return users;
}

// ---------- 详情（抽屉用） ----------
async function gh(path, raw) {
  // 走本站 Worker 代理（/api/gh），由 Worker 用 GITHUB_TOKEN 请求 GitHub，避免访客浏览器未登录被限流；15 秒超时，慢了直接显示「暂时读取不到」
  const res = await fetch('/api/gh?path=' + encodeURIComponent(path) + (raw ? '&raw=1' : ''), { signal: timeoutSignal(15000) });
  if (res.status === 204) return null;
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return raw ? res.text() : res.json();
}

const fetchRepoDetail = name => gh('/repos/' + name);
const fetchReadme = name => gh('/repos/' + name + '/readme', true);

// 没有 Release 时接口返回 404，这里返回 null 而不是报错
async function fetchLatestRelease(name) {
  try { return await gh('/repos/' + name + '/releases/latest'); } catch (e) { return null; }
}

async function fetchContributors(name) {
  try { return (await gh('/repos/' + name + '/contributors?per_page=8')) || []; } catch (e) { return []; }
}

// ---------- 活跃度评分（0-100） ----------
// 权重：最近 push 40% + 星标量 25% + Fork 20% + open issues 15%
function activityScore(r) {
  const daysSincePush = Math.min(730, (Date.now() - (tsMs(r.pushed || r.updated) || Date.now())) / 86400000);
  const fresh = Math.max(0, 1 - daysSincePush / 365) * 40;
  const starS = Math.min(1, Math.log10(Math.max(1, r.stars)) / 5.5) * 25;
  const forkS = Math.min(1, Math.log10(Math.max(1, r.forks)) / 4.5) * 20;
  const issS = Math.min(1, Math.log10(Math.max(1, r.issues)) / 3) * 15;
  return Math.round(fresh + starS + forkS + issS);
}

// ===== ui.js =====
// 渲染层：列表 / 统计 / 语言分布 / 作者榜 / 新晋与掉队 / 详情抽屉 / 分享卡片（ES Module）





// 由 app.js 注入，避免模块之间循环依赖
const hooks = {
  onLangPick: () => {},
  onLangClear: () => {},
  onFavChanged: () => {}
};

const $ = id => document.getElementById(id);

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function fmt(n) {
  return n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k' : String(n);
}

function signed(n) {
  return (n > 0 ? '+' : n < 0 ? '−' : '±') + fmt(Math.abs(n));
}

function repoUrl(r) {
  return r.url || (r.name ? 'https://github.com/' + r.name : 'https://github.com');
}

function timeAgo(iso) {
  const t = typeof iso === 'number' ? iso * 1000 : Date.parse(iso);
  const s = Math.max(0, (Date.now() - (isFinite(t) ? t : Date.now())) / 1000);
  if (s < 3600) return '刚刚';
  if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
  if (s < 86400 * 30) return Math.floor(s / 86400) + ' 天前';
  if (s < 86400 * 365) return Math.floor(s / 86400 / 30) + ' 个月前';
  return Math.floor(s / 86400 / 365) + ' 年前';
}

// ---------- 时间与地址：静态数据是 unix 秒、没有 url，接口给的是 ISO ----------
// 统一在进入 state 前normalize 一次，抽屉 / 分享卡片 / CSV / README 相对链接就都不必各自猜格式。
function tsMs(v) {
  if (v === null || v === undefined || v === '') return 0;
  if (typeof v === 'number') return v < 1e11 ? v * 1000 : v;
  const s = String(v);
  if (/^\d+$/.test(s)) { const n = Number(s); return n < 1e11 ? n * 1000 : n; }
  const t = Date.parse(s);
  return isFinite(t) ? t : 0;
}
function isoDay(v) {
  const t = tsMs(v);
  return t ? new Date(t).toISOString().slice(0, 10) : '';
}
function isoStamp(v) {
  const t = tsMs(v);
  return t ? new Date(t).toISOString() : '';
}
function normalizeRepo(r) {
  if (!r || typeof r !== 'object') return r;
  const out = Object.assign({}, r);
  if (!out.url && out.name) out.url = 'https://github.com/' + out.name;
  out.updated = isoStamp(out.updated);
  out.pushed = isoStamp(out.pushed || out.updated);
  out.created = isoStamp(out.created);
  return out;
}

// ---------- 列表项 ----------
function renderItem(r, rank, maxStars, trend) {
  const favs = getFavs();
  const faved = favs.has(r.name);
  const li = el('li', 'item' + (faved ? ' faved' : ''));

  const rankEl = el('div', 'rank', rank <= 3 ? '' : String(rank).padStart(2, '0'));
  if (rank <= 3) rankEl.append(el('span', 'rank-top rank-' + rank, String(rank)));
  li.append(rankEl);

  const body = el('div');
  const a = el('a', 'name', r.name);
  a.href = repoUrl(r); a.target = '_blank'; a.rel = 'noopener noreferrer';
  a.onclick = e => { e.preventDefault(); openDrawer(r); };   // 中键 / 右键仍可新开
  body.append(a);
  const descText = (getLang() === 'zh' && r.desc_zh) ? r.desc_zh : r.desc;
  if (descText) body.append(el('p', 'desc', descText));

  // 标签紧跟在描述下面，数据行（语言 / 星标 / 活跃度 / 更新）放最后：
  // 从上往下读是「是什么 → 什么方向 → 多热」，比数据行夹在中间更顺
  const tagList = r.topics || [];
  if (tagList.length) {
    const tags = el('div', 'tags');
    const shown = tagList.slice(0, 3);
    shown.forEach(tp => {
      const one = el('button', 'tag', tp);
      one.type = 'button';
      one.title = '只看主题「' + tp + '」';
      one.setAttribute('data-topic', tp);
      one.setAttribute('aria-label', '筛选主题「' + tp + '」');
      tags.append(one);
    });
    if ((r.tcount || r.topics.length) > shown.length) {
      const extra = Math.max(0, (r.tcount || tagList.length) - shown.length);
      const more = el('span', 'tag more', '+' + extra);
      more.title = '另有 ' + extra + ' 个标签';
      tags.append(more);
    }
    body.append(tags);
  }

  const meta = el('div', 'meta');
  if (r.lang) {
    const ls = el('span');
    const dot = el('i', 'lang-dot');
    dot.style.background = LANG_COLORS[r.lang] || 'var(--muted)';
    ls.append(dot, document.createTextNode(r.lang));
    meta.append(ls);
  }
  meta.append(el('span', 'stars', '★ ' + fmt(r.stars)));

  const t = trend && trend[r.name];
  if (t) {
    if (t.isNew) meta.append(el('span', 'badge new', 'NEW'));
    else if (t.dRank > 0) meta.append(el('span', 'badge up', '↑' + t.dRank));
    else if (t.dRank < 0) meta.append(el('span', 'badge down', '↓' + (-t.dRank)));
    if (t.dStars != null) {
      const g = el('span', 'gain' + (t.dStars > 0 ? ' up' : t.dStars < 0 ? ' down' : ''), '较上次 ' + signed(t.dStars) + ' ★');
      g.title = '和至少 1 小时前的一次记录相比的星标变化';
      meta.append(g);
    }
  }

  const act = activityScore(r);
  const actEl = el('span', 'act', '活跃度 ' + act);
  actEl.title = '按最近提交、星标、Fork、Issue 综合计算（0-100）';
  meta.append(actEl);
  // Fork 数只在「按 Fork 排序」时才显示：读者默认不需要它，但按它排序时必须能核对
  if (state.sort === 'forks') meta.append(el('span', null, 'Fork ' + fmt(r.forks)));
  const updEl = el('span', null, timeAgo(r.updated) + '更新');
  updEl.title = '最近一次提交（push）距今多久';
  meta.append(updEl);

  const copy = el('button', 'mini', '复制');
  copy.title = '复制仓库链接';
  copy.setAttribute('aria-label', '复制仓库链接');
  copy.title = '复制项目名、描述和链接';
  copy.onclick = async () => {
    const text = r.name + ' ★' + fmt(r.stars) + '\n' + (r.desc ? r.desc + '\n' : '') + repoUrl(r);
    try { await navigator.clipboard.writeText(text); copy.textContent = '已复制'; }
    catch (e) { copy.textContent = '复制失败'; }
    setTimeout(() => { copy.textContent = '复制'; }, 1500);
  };
  const doBlock = () => {
    blockRepo(r.name);
    if (typeof blockUndoStart === "function") blockUndoStart(r.name);
    render();
  };
  const noThanks = el("button", "mini mblock", "不感兴趣");
  noThanks.type = "button";
  noThanks.title = "不再显示这个项目（只存在这台设备，可一键恢复）";
  noThanks.setAttribute("aria-label", "不再显示「" + (r.name || "这个项目") + "」");
  noThanks.onclick = doBlock;
  // 窄屏：信息行里不放按钮（两个按钮会把两行撑到 60px），「不感兴趣」挪到底部那行
  const noThanksM = el("button", "mini mblock mblock-m", "不感兴趣");
  noThanksM.type = "button";
  noThanksM.title = "不再显示这个项目（只存在这台设备，可一键恢复）";
  noThanksM.setAttribute("aria-label", "不再显示「" + (r.name || "这个项目") + "」");
  noThanksM.onclick = doBlock;

  const mshare = el('button', 'mini mshare', '分享');
  mshare.type = 'button';
  mshare.setAttribute('aria-label', '分享「' + (r.name || '项目') + '」');
  mshare.onclick = () => shareRepo(r, mshare);

  const share = el('button', 'mini', '卡片');
  share.title = '生成分享卡片';
  share.setAttribute('aria-label', '生成分享卡片');
  share.title = '生成分享卡片图片';
  share.onclick = () => shareCard(r, rank);
  body.append(meta);

  // 桌面操作：悬停时浮在卡片右上角；放在 .meta 里会把信息行挤成两行（卡片底部空一大块）
  const acts = el('div', 'item-acts');
  acts.append(copy, noThanks, share);
  body.append(acts);

  var mrow = el('div', 'mshare-row');
  mrow.append(noThanksM);
  mrow.append(mshare);
  body.append(mrow);
  li.append(body);

  const fav = el('button', 'fav' + (faved ? ' on' : ''), faved ? '★' : '☆');
  fav.title = '收藏 / 取消收藏';
  fav.setAttribute('aria-label', fav.title);
  fav.setAttribute('aria-pressed', String(!!faved));
  fav.onclick = () => {
    const on = toggleFav(r.name);
    if (on) saveFavRepo(r);
    fav.textContent = on ? '★' : '☆';
    fav.classList.toggle('on', on);
    fav.setAttribute('aria-pressed', String(on));
    li.classList.toggle('faved', on);
    if (state.favOnly) hooks.onFavChanged();
    favStatPaint();
  };
  li.append(fav);
  return li;
}

// ---------- 统计 / 分布 / 作者榜 ----------
function renderStats(list) {
  const box = $('stats');
  if (!list.length) { box.hidden = true; return; }
  const totalStars = list.reduce((s, r) => s + r.stars, 0);
  const langCount = {};
  list.forEach(r => { if (r.lang) langCount[r.lang] = (langCount[r.lang] || 0) + 1; });
  const topLang = Object.entries(langCount).sort((a, b) => b[1] - a[1])[0];
  box.hidden = false;
  box.className = 'stats slim';
  const parts = [el('span', null, list.length + ' 个项目'), el('span', 'statsep', '·'), el('span', null, fmt(totalStars) + ' 星')];
  if (topLang) {
    parts.push(el('span', 'statsep', '·'));
    const btn = el('button', 'stat-lang', '最热 ' + topLang[0]);
    btn.type = 'button';
    btn.title = '只看 ' + topLang[0] + '（共 ' + topLang[1] + ' 个）';
    btn.onclick = () => {
      const sel = $('lang');
      if (!sel) return;
      if (!Array.prototype.some.call(sel.options, (o) => o.value === topLang[0])) {
        sel.append(new Option(topLang[0], topLang[0]));
      }
      sel.value = topLang[0];
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      window.scrollTo({ top: 0, behavior: window.__sb() });
    };
    parts.push(btn);
  }
  box.replaceChildren.apply(box, parts);
}

function renderDist(list) {
  const box = $('dist');
  const counts = {};
  list.forEach(r => { if (r.lang) counts[r.lang] = (counts[r.lang] || 0) + 1; });
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 6);
  if (!top.length) { box.hidden = true; return; }
  const max = top[0][1];
  const rows = top.map(([lang, n]) => {
    const clickable = LANGS.includes(lang);
    const row = el('button', 'dist-row');
    row.type = 'button';
    row.disabled = !clickable;
    row.title = clickable ? '只看 ' + lang : lang;
    const track = el('span', 'dist-track');
    const fill = el('i');
    fill.style.width = Math.round(n / max * 100) + '%';
    fill.style.background = LANG_COLORS[lang] || 'var(--muted)';
    track.append(fill);
    row.append(el('span', null, lang), track, el('span', 'dist-n', String(n)));
    row.onclick = () => hooks.onLangPick(lang);
    return row;
  });
  box.hidden = false;
  if (state.lang) {
    const reset = el('button', 'mini', '清除语言筛选');
    reset.onclick = () => hooks.onLangClear();
    box.replaceChildren(el('div', 'dist-title', `当前只看 ${state.lang}，共 ${list.length} 个`), reset);
    return;
  }
  box.replaceChildren(el('div', 'dist-title', '语言分布（点击筛选）'), ...rows);
}

function renderAuthors(list) {
  const box = $('authors');
  if (list.length < 3) { box.hidden = true; return; }
  const by = {};
  list.forEach(r => {
    const o = r.name.split('/')[0];
    by[o] = by[o] || { n: 0, stars: 0 };
    by[o].n++; by[o].stars += r.stars;
  });
  const top = Object.entries(by).filter(([, v]) => v.n >= 2).sort((a, b) => b[1].stars - a[1].stars).slice(0, 6);
  if (!top.length) { box.hidden = true; return; }
  box.hidden = false;
  const max = top[0][1].stars || 1;
  box.replaceChildren(el('div', 'dist-title', '上榜项目最多的作者 / 组织（当前榜单）'),
    ...top.map(([name, v], i) => {
      const row = el('div', 'author-row');
      const rank = el('span', 'au-rank', String(i + 1).padStart(2, '0'));
      const img = document.createElement('img');
      img.className = 'au-avatar';
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.width = 22;
      img.height = 22;
      img.src = 'https://github.com/' + encodeURIComponent(name) + '.png?size=56';
      img.onerror = () => img.replaceWith(el('span', 'au-avatar au-fallback', name.charAt(0).toUpperCase()));
      const info = el('div', 'au-info');
      const nameLink = el('a', 'au-name', name);
      nameLink.href = 'https://github.com/' + encodeURIComponent(name);
      nameLink.target = '_blank';
      nameLink.rel = 'noopener noreferrer';
      info.append(nameLink, el('span', 'au-count', v.n + ' 个项目'));
      const bar = el('div', 'au-bar');
      const fill = el('i');
      fill.style.width = (v.stars / max * 100).toFixed(1) + '%';
      bar.append(fill);
      row.append(rank, img, info, bar, el('span', 'au-stars', fmt(v.stars) + ' ★'));
      return row;
    }));
}


// ---------- 榜单对比：上次记录以来的新晋 / 掉队 ----------
function renderChanges(repos, trend, dropped) {
  const box = $('changes');
  if (!repos.length) { box.hidden = true; return; }
  box.hidden = false;
  if (!state.hasBase) {
    box.replaceChildren(
      el('div', 'dist-title', '上次记录以来的变化'),
      el('p', 'note', '暂无对比记录，隔 1 小时以上再来一次即可看到新进前 20 和掉出榜单的项目。')
    );
    return;
  }
  const newcomers = repos.slice(0, 20)
    .map((r, i) => ({ r, rank: i + 1 }))
    .filter(x => trend[x.r.name] && trend[x.r.name].isNew);
  const col = (title, rows) => {
    const c = el('div', 'chg-col');
    c.append(el('div', 'dist-title', title));
    if (!rows.length) c.append(el('p', 'note', '无'));
    else rows.forEach(x => c.append(x));
    return c;
  };
  const rowNew = ({ r, rank }) => {
      const row = el('div', 'chg-row');
      const name = el('b');
      const link = el('a', null, '#' + rank + ' ' + r.name);
      link.href = 'https://github.com/' + r.name;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.title = r.name;
      name.append(link);
      row.append(name, el('span', null, '★ ' + fmt(r.stars)));
    return row;
  };
  const rowDrop = d => {
      const row = el('div', 'chg-row');
      const name = el('b');
      const link = el('a', null, '原 #' + d.rank + ' ' + d.name);
      link.href = 'https://github.com/' + d.name;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.title = d.name;
      name.append(link);
      row.append(name, el('span', null, '★ ' + fmt(d.stars)));
    return row;
  };
  const grid = el('div', 'chg-grid');
  grid.append(col('新进前 20', newcomers.map(rowNew)), col('掉出榜单', dropped.map(rowDrop)));
  box.replaceChildren(el('div', 'dist-title', '上次记录以来的变化（对比至少 1 小时前的一次记录）'), grid);
}

// ---------- 详情抽屉 ----------
let drawerTarget = '';

async function openDrawer(r) {
  drawerTarget = r.name;
  const stored = favSnapshotOf(r.name);
  if (stored && getFavs().has(r.name)) {
    r = Object.assign({}, stored, r);
    if (!r.url) r.url = repoUrl(r);
  }
  const d = $('drawer'), bd = $('drawerBack');
  d.hidden = false; bd.hidden = false;
  requestAnimationFrame(() => { d.classList.add('open'); bd.classList.add('show'); });
  $('drawerTitle').textContent = r.name;
  $('drawerTitle').href = repoUrl(r);
  $('drawerBody').replaceChildren(el('p', 'note', '加载详情…'));

  // 详情、README、Release、贡献者并行请求；任何一项慢或失败都不影响其它部分
  const [full, readme, rel, contribs] = await Promise.all([
    fetchRepoDetail(r.name).catch(() => null),
    fetchReadme(r.name).catch(() => null),
    fetchLatestRelease(r.name),
    fetchContributors(r.name)
  ]);
  if (drawerTarget !== r.name) return;   // 用户已经切到别的项目或关掉了

  const view = { full, rel, contribs, readme, zh: false, zhPartial: false, zhPending: false };
  renderDrawerBody(r, view);
  // 直开榜单时首页文章索引可能还没加载；详情先出现，随后补上真实相关文章，不阻塞 README。
  if (typeof window.__ghrankEnsureArticleLinks === 'function') {
    Promise.resolve(window.__ghrankEnsureArticleLinks()).then(() => {
      if (drawerTarget !== r.name) return;
      renderDrawerBody(r, view);
    }).catch(() => {});
  }

  // 中文 README 单独请求，到了再替换 README 部分，不再让它拖住整个抽屉
  if (readme && getLang() === 'zh') {
    const zh = await fetch('/api/readme-zh?repo=' + encodeURIComponent(r.name), { signal: timeoutSignal(20000) })
      .then(x => x.json()).catch(() => null);
    if (drawerTarget !== r.name) return;
    if (zh && zh.ok && zh.text) {
      view.readme = zh.text; view.zh = true; view.zhPartial = !!zh.partial;
      // 只替换 README 这一块，滚动位置和上面其它内容都不动
      const old = document.getElementById('readmeWrap');
      if (old) old.replaceWith(readmeBlock(r, view));
    }
  }
}

function timeoutSignal(ms) {
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), ms);
  return ctrl.signal;
}

// 按现有数据重画抽屉内容（同一个项目可以多次调用）

// README 是 Markdown 源码：先把 GitHub 上常见的 HTML 片段降级成 Markdown 写法，
// 再交给 KeeMd（先整体转义再解析），这样抽屉里看到的就是渲染后的样子，也不会有注入风险。
function sanitizeReadme(t, repoUrl) {
  let s = String(t || '').replace(/\r/g, '');
  const dec = x => x.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&nbsp;/g, ' ');
  // 图片 / 链接（含 <img align="center" ...>、<a href>）
  s = s.replace(/<img\b[^>]*?src=["']?([^"'\s>]+)["']?[^>]*>/gi, function (m, src) {
    const u = dec(src);
    const altM = /alt=["']([^"']*)["']/i.exec(m);
    const a = dec((altM && altM[1]) || '');
    return u ? '![' + a + '](' + u + ')' : '';   // 相对图片留给下面的「补全成 raw 地址」处理
  });
  s = s.replace(/<a\b[^>]*?href=["']?([^"'\s>]+)["']?[^>]*>([\s\S]*?)<\/a>/gi, function (m, href, txt) {
    const u = dec(href);
    const t = dec(txt.replace(/<[^>]+>/g, '')).trim();
    return /^https?:\/\//i.test(u) && t ? '[' + t + '](' + u + ')' : t;
  });
  s = s.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, function (m, n, txt) {
    return '\n' + '#'.repeat(Math.min(Number(n), 6)) + ' ' + dec(txt.replace(/<[^>]+>/g, '')).trim() + '\n';
  });
  s = s.replace(/<(b|strong)\b[^>]*>([\s\S]*?)<\/\1>/gi, '**$2**');
  s = s.replace(/<(i|em)\b[^>]*>([\s\S]*?)<\/\1>/gi, '*$2*');
  s = s.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, '`$1`');
  s = s.replace(/<li\b[^>]*>/gi, '\n- ');
  s = s.replace(/<\/li>/gi, '');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<hr\b[^>]*>/gi, '\n---\n');
  s = s.replace(/<p\b[^>]*>/gi, '\n').replace(/<\/p>/gi, '\n');
  // 其余标签（details/summary/div/picture/table 里的属性等）去掉，文字保留
  s = s.replace(/<[^>]+>/g, '');
  s = dec(s);
  // 站内锚点（#xxx）在抽屉里点了没意义，去掉只留文字
  s = s.replace(/\[([^\]]+)\]\(#[^)]*\)/g, '$1');
  // 相对路径的图片/链接补成 GitHub 上的绝对地址，否则渲染出来是死链
  const base = String(repoUrl || '').replace(/\/$/, '');
  if (base) {
    s = s.replace(/!\[([^\]]*)\]\((?!https?:|\/|#)([^)\s]+)\)/g, (m, alt, p) => '![' + alt + '](' + base + '/raw/HEAD/' + p.replace(/^\.\//, '') + ')');
    s = s.replace(/\[([^\]]+)\]\((?!https?:|\/|#)([^)\s]+)\)/g, (m, txt, p) => '[' + txt + '](' + base + '/blob/HEAD/' + p.replace(/^\.\//, '') + ')');
  }
  s = s.replace(/\n{3,}/g, '\n\n').replace(/^\s+/, '');
  return s;
}

function readmeBlock(r, v) {
  const wrap = el('div', 'readme-wrap');
  wrap.id = 'readmeWrap';
  const head = el('div', 'readme-head');
  head.append(el('h4', null, 'README'));
  if (v.readme && v.zh) head.append(el('span', 'readme-badge', v.zhPartial ? '机器翻译 · 部分段落仍为英文' : '机器翻译 · 仅供参考'));
  wrap.append(head);
  const LIMIT = 20000;
  if (!v.readme) {
    wrap.append(el('p', 'note', '没有读取到 README。'));
    return wrap;
  }
  const body = el('div', 'article-body readme-body');
  const canRender = window.KeeMd && window.KeeMd.render;
  body.innerHTML = canRender ? window.KeeMd.render(sanitizeReadme(v.readme.slice(0, LIMIT), repoUrl(r))) : '';
  if (!canRender) body.textContent = v.readme.slice(0, LIMIT);
  wrap.append(body);
  if (v.readme.length > LIMIT) wrap.append(el('p', 'note', '（仅显示前 ' + LIMIT + ' 字符，完整内容请到 GitHub 看原文）'));
  const more = el('a', 'btn readme-more', '在 GitHub 看完整 README');
  more.href = repoUrl(r); more.target = '_blank'; more.rel = 'noopener noreferrer';
  wrap.append(more);
  return wrap;
}

function renderDrawerBody(r, v) {
  const rows = [];
  const meta = el('div', 'meta');
  meta.append(el('span', 'stars', '★ ' + fmt(r.stars)), el('span', null, 'Fork ' + fmt(r.forks)));
  if (r.license && r.license !== 'NOASSERTION') meta.append(el('span', null, r.license));
  meta.append(el('span', null, '创建于 ' + (isoDay(r.created) || '未知')));
  meta.append(el('span', 'act', '活跃 ' + activityScore(r)));
  rows.push(meta);
  const topicList = Array.isArray(r.topics) ? r.topics : [];
  if (topicList.length) {
    const tags = el('div', 'tags drawer-tags');
    topicList.forEach(tp => {
      const btn = el('button', 'tag', tp);
      btn.type = 'button';
      btn.setAttribute('data-topic', tp);
      btn.setAttribute('aria-label', '只看主题「' + tp + '」');
      btn.title = '只看主题「' + tp + '」';
      tags.append(btn);
    });
    rows.push(tags);
  }
  const related = relatedArticlesForRepo(r);
  if (related.length) rows.push(relatedArticlesBlock(related));
  if (v.full) {
    rows.push(el('p', 'note', '最近提交 ' + timeAgo(v.full.pushed_at) + ' · Watch ' + fmt(v.full.subscribers_count || 0)));
  } else {
    rows.push(el('p', 'note', '项目详情暂时读取不到，可点上方项目名去 GitHub 查看。'));
  }

  rows.push(el('h4', null, '最新 Release'));
  if (v.rel) {
    const a = el('a', 'name', (v.rel.name || v.rel.tag_name) + '（' + v.rel.tag_name + '）');
    a.href = v.rel.html_url; a.target = '_blank'; a.rel = 'noopener noreferrer';
    a.style.fontSize = '14px';
    rows.push(a, el('p', 'note', '发布于 ' + (v.rel.published_at || '').slice(0, 10)));
  } else {
    rows.push(el('p', 'note', '该项目还没有发布 Release。'));
  }

  rows.push(el('h4', null, '主要贡献者'));
  if (v.contribs.length) {
    const list = el('div', 'contribs');
    v.contribs.forEach(c => {
      const row = el('div', 'author-row');
      const img = document.createElement('img');
      img.className = 'avatar-sm'; img.src = c.avatar_url; img.alt = ''; img.width = 24; img.height = 24; img.loading = 'lazy';
      const who = el('div', 'contrib-who');
      const link = el('a', null, c.login);
      link.href = c.html_url; link.target = '_blank'; link.rel = 'noopener noreferrer';
      who.append(img, link);
      row.append(who, el('span', null, fmt(c.contributions) + ' 次提交'));
      list.append(row);
    });
    rows.push(list);
  } else {
    rows.push(el('p', 'note', '没有读取到贡献者信息。'));
  }

  rows.push(readmeBlock(r, v));
  rows.push(favDrawerRow(r));
  $('drawerBody').replaceChildren(...rows);
}

// 首页文章数据与项目 topic 使用同一张有限术语表，只在真实交集时生成入口。
const ARTICLE_LINK_TERMS = {
  'ai': 'ai', '人工智能': 'ai',
  '设计': 'design',
  '图片': 'image', '图像': 'image',
  '工作流': 'workflow',
  '自动化': 'automation',
  '效率': 'productivity'
};

function articleLinkTerm(value) {
  const key = String(value == null ? '' : value).trim().toLowerCase();
  return ARTICLE_LINK_TERMS[key] || key;
}

function articleLinkTerms(values) {
  return [...new Set((Array.isArray(values) ? values : [])
    .map(articleLinkTerm)
    .filter(Boolean))];
}

function publicArticleList() {
  const list = Array.isArray(window.__ghrankArticles) ? window.__ghrankArticles : [];
  return list.filter(a => a && a.title && a.draft !== true);
}

function articlePath(a) {
  if (a && a.slug) {
    return '/articles/' + String(a.slug).split('/').map(encodeURIComponent).join('/') + '.html';
  }
  return '/articles#' + encodeURIComponent(String((a && a.id) || ''));
}

function relatedArticlesForRepo(repo) {
  const mine = articleLinkTerms(repo && repo.topics);
  if (!mine.length) return [];
  return publicArticleList()
    .map(article => ({
      article,
      shared: articleLinkTerms(article.tags).filter(term => mine.includes(term)),
    }))
    .filter(hit => hit.shared.length)
    .sort((a, b) => b.shared.length - a.shared.length ||
      String(b.article.date || '').localeCompare(String(a.article.date || '')))
    .slice(0, 3);
}

function relatedArticlesBlock(hits) {
  const block = el('section', 'drawer-related');
  block.setAttribute('aria-labelledby', 'drawerRelatedTitle');
  const title = el('h4', null, '相关文章');
  title.id = 'drawerRelatedTitle';
  block.append(title);
  const note = el('p', 'note', '按项目 topic 与文章标签的真实交集匹配。');
  block.append(note);
  const list = el('div', 'drawer-related-links');
  hits.forEach(hit => {
    const a = el('a', null, hit.article.title || '(无标题)');
    a.href = articlePath(hit.article);
    a.setAttribute('data-related-article', String(hit.article.slug || hit.article.id || ''));
    a.append(el('span', null, '共同标签：' + hit.shared.join(' / ')));
    list.append(a);
  });
  block.append(list);
  return block;
}

function favDrawerRow(r) {
  const row = el('div', 'drawer-fav-row');
  const fav = getFavs().has(r.name);
  const btn = el('button', 'btn' + (fav ? ' on' : ''), fav ? '★ 已收藏' : '☆ 收藏项目');
  btn.type = 'button';
  btn.setAttribute('aria-pressed', String(fav));
  btn.onclick = () => {
    const on = toggleFav(r.name);
    if (on) saveFavRepo(r);
    btn.textContent = on ? '★ 已收藏' : '☆ 收藏项目';
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
    favStatPaint();
    render();
  };
  row.append(btn);
  return row;
}


function closeDrawer() {
  drawerTarget = '';
  const d = $('drawer'), bd = $('drawerBack');
  d.classList.remove('open'); bd.classList.remove('show');
  setTimeout(() => { if (!d.classList.contains('open')) { d.hidden = true; bd.hidden = true; } }, 200);
}

function initDrawer() {
  $('drawerClose').onclick = closeDrawer;
  $('drawerBack').onclick = closeDrawer;
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !$('drawer').hidden) closeDrawer();
  });
}

// ---------- Canvas 分享卡片 ----------
function shareText(r) {
  return (r.name || '') + ' ★' + fmt(r.stars) + String.fromCharCode(10) + (r.desc || '') + String.fromCharCode(10) + repoUrl(r);
}

async function shareRepo(r, btn) {
  const text = shareText(r);
  const say = (t) => {
    if (!btn) return;
    const old = btn.textContent;
    btn.textContent = t;
    setTimeout(() => { btn.textContent = old; }, 1600);
  };
  if (navigator.share) {
    try { await navigator.share({ title: r.name, text: text, url: repoUrl(r) }); say('已分享'); }
    catch (e) { if (e && e.name === 'AbortError') return; say('没分享出去'); }
    return;
  }
  try { await navigator.clipboard.writeText(text); say('已复制'); }
  catch (e) { say('复制失败'); }
}

function shareCard(r, rank) {
  const W = 900, H = 470;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const x = c.getContext('2d');
  const dark = document.documentElement.dataset.theme === 'dark';
  const bg = dark ? '#0a0e1a' : '#faf7f0', fg = dark ? '#e8ecf4' : '#1c2230';
  const muted = dark ? '#8b95a7' : '#6b7280';
  x.fillStyle = bg; x.fillRect(0, 0, W, H);
  const grad = x.createLinearGradient(0, 0, W, 0);
  grad.addColorStop(0, '#f0b429'); grad.addColorStop(1, '#ffd977');
  x.fillStyle = grad; x.fillRect(0, 0, W, 6);
  x.font = '600 20px Consolas, monospace';
  x.fillStyle = '#f0b429'; x.fillText('★ GitHub 排行榜 · 第 ' + rank + ' 名', 40, 60);
  x.fillStyle = fg; x.font = 'bold 44px "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
  x.fillText(r.name.length > 32 ? r.name.slice(0, 32) + '…' : r.name, 40, 125);
  x.fillStyle = muted; x.font = '22px "Segoe UI", "PingFang SC", sans-serif';
  const desc = r.desc || '';
  x.fillText(desc.length > 52 ? desc.slice(0, 52) + '…' : desc, 40, 170);
  x.font = 'bold 34px Consolas, monospace';
  x.fillStyle = '#f0b429'; x.fillText('★ ' + fmt(r.stars), 40, 260);
  x.fillStyle = fg; x.fillText('Fork ' + fmt(r.forks), 260, 260);
  x.fillText('活跃 ' + activityScore(r), 500, 260);
  x.fillStyle = muted; x.font = '20px "Segoe UI", sans-serif';
  if (r.lang) x.fillText('语言 ' + r.lang, 40, 305);
  x.fillText('更新于 ' + timeAgo(r.updated), 260, 305);
  x.fillStyle = '#f0b429'; x.font = '600 22px Consolas, monospace';
  x.fillText(repoUrl(r).replace('https://', ''), 40, 400);
  x.fillStyle = grad; x.fillRect(0, H - 6, W, 6);
  const a = document.createElement('a');
  a.href = c.toDataURL('image/png');
  a.download = r.name.replace('/', '_') + '-card.png';
  a.click();
}

// ===== app.js =====
// 应用入口：状态、事件、视图切换、网址同步（ES Module）






const SORTS = ['stars', 'forks', 'updated', 'trend', 'activity'];
const VIEWS = ['repos', 'devs', 'orgs'];
let reqId = 0;

// ---------- 主题 ----------
// 多主题（paper / ink / stripe / notion）由 index.html 的内联脚本统一管理，这里只保留兼容入口
function applyTheme(t) { document.documentElement.setAttribute('data-theme', t); }

// ---------- 中英文（简介 / README 中文）：默认中文，中文没有译文时显示英文原文 ----------
function getLang() { return localStorage.getItem('ghrank:lang') || 'zh'; }
function refreshLangBtn() {
  const el = $('btnLang'); if (!el) return;
  const zh = getLang() === 'zh';
  el.textContent = zh ? '描述：中文' : '描述：原文';
  el.setAttribute('aria-pressed', zh ? 'false' : 'true');
  el.title = zh
    ? '项目描述用中文翻译；再点一次改成 GitHub 原文'
    : '项目描述用 GitHub 原文，中文翻译已关闭；再点一次改回中文';
}
$('btnLang').onclick = () => {
  const toZh = getLang() !== 'zh';
  localStorage.setItem('ghrank:lang', toZh ? 'zh' : 'en');
  refreshLangBtn();
  render();
  setStatus(toZh
    ? '项目描述已切回中文翻译（页面其他文字一直是中文，这个按钮只管描述）'
    : '项目描述已切换为 GitHub 原文（中文翻译已关闭）');
};
refreshLangBtn();

// ---------- 下拉框 / 分类 ----------
$('lang').append(new Option('全部语言', ''), ...LANGS.map(l => new Option(l, l)));
CATS.forEach(c => {
  const b = el('button', 'cat', c.label);
  b.type = 'button';
  b.dataset.cat = c.id;
  b.setAttribute('aria-pressed', String(c.id === ''));
  if (c.id) b.title = '只看' + c.label + '相关的项目（再点一次取消）';
  else b.title = '显示所有分类';
  b.onclick = () => {
    if (state.cat === c.id) return;
    state.cat = c.id; state.page = 1; markCat(); syncHash(); load();
  };
  $('cats').append(b);
});
function markCat() {
  document.querySelectorAll('.cat').forEach(x => {
    const on = x.dataset.cat === state.cat;
    x.classList.toggle('on', on);
    x.setAttribute('aria-pressed', String(on));
  });
}

// ---------- 设置：Token ----------
function refreshTokenHint() {
  $('token').placeholder = getToken()
    ? '已保存（点「清除」可删），输入新值可覆盖'
    : '粘贴以 ghp_ 开头的 Token（可不填）';
  updateSourceNote();
}
$('btnSettings').onclick = () => { $('settings').hidden = !$('settings').hidden; refreshTokenHint(); };

// ---------- 手机上把「语言分布 / 作者 / 变化」收起来 ----------
// 桌面是右侧栏，读者想看的榜单在左边；手机上一列排下来，这块要是展开就挡在榜单前面，
// 而且排在列表最下面又等于没人看。折中：默认收起 + 一个按钮，点开就顶到摘要下面。
function syncInsightFold(reset) {
  const btn = $('insightBtn');
  const box = $('insights');
  if (!btn || !box) return;
  const narrow = window.matchMedia('(max-width:760px)').matches;
  if (!narrow) {
    box.hidden = false;
    btn.setAttribute('aria-expanded', 'false');
    return;
  }
  if (reset || !btn.dataset.init) {
    btn.dataset.init = '1';
    box.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
  }
}
$('insightBtn').onclick = () => {
  const box = $('insights');
  box.hidden = !box.hidden;
  $('insightBtn').setAttribute('aria-expanded', box.hidden ? 'false' : 'true');
};
let insightWide = window.matchMedia('(max-width:760px)').matches;
window.addEventListener('resize', () => {
  const narrow = window.matchMedia('(max-width:760px)').matches;
  if (narrow !== insightWide) { insightWide = narrow; syncInsightFold(true); }
});
syncInsightFold();
window.__syncInsightFold = syncInsightFold;
$('btnSaveToken').onclick = () => {
  const v = $('token').value.trim();
  if (!v) return;
  setToken(v); $('token').value = ''; refreshTokenHint();
};
$('btnClearToken').onclick = () => { setToken(''); $('token').value = ''; refreshTokenHint(); };

// ---------- 网址状态（可分享）：range/lang/cat/sort/view ----------
// 地址形如 ?range=month&lang=Python&sort=trend&view=devs，默认值不写进地址
let legacyRange = false; // 从旧链接 #week/... 进来时，地址里明确写出 range=week
  function syncHash() {
    const sp = new URLSearchParams();
    if (state.range !== 'week' || legacyRange) sp.set('range', state.range);
  if (state.lang) sp.set('lang', state.lang);
  if (state.cat) sp.set('cat', state.cat);
  if (state.topic) sp.set('topic', state.topic);
  if (state.sort !== 'stars') sp.set('sort', state.sort);
  if (state.view !== 'repos') sp.set('view', state.view);
  // 文章视图的筛选状态由首页脚本统一维护；榜单脚本不能在这里覆盖 q/cat/tag/sort。
  const currentPageMark = new URLSearchParams(location.search).get('page') || (/\/nav\/?$/.test(location.pathname) ? 'nav' : null);
  if (currentPageMark === 'articles') {
    ['page', 'post', 'q', 'cat', 'tag', 'sort'].forEach((k) => {
      const v = new URLSearchParams(location.search).get(k);
      if (v) sp.set(k, v);
    });
    history.replaceState(null, '', location.pathname + (sp.toString() ? '?' + sp.toString() : ''));
    return;
  }
  // page=nav / page=articles / page=faq 是「哪个视图」的地址标记（不是榜单的 view 参数），同步地址时必须原样保留，
  // 否则刷新/分享会掉回榜单
  const pageMark = new URLSearchParams(location.search).get('page') || (/\/nav\/?$/.test(location.pathname) ? 'nav' : null);
  if (pageMark === 'nav' || pageMark === 'articles' || pageMark === 'faq') sp.set('page', pageMark);
  // ?post= 是「哪篇文章正开着」的标记，同步筛选时必须原样保留，否则刷新会掉回列表
  const postMark = new URLSearchParams(location.search).get('post');
  if (postMark) sp.set('post', postMark);
  // ?q= 是导航页的搜索关键词（可分享的筛选视图），同步地址时也要原样保留
  const navQMark = new URLSearchParams(location.search).get('q');
  if (pageMark === 'nav' && navQMark) sp.set('q', navQMark);
  // 导航深链的 task 是文章到站内任务的入口；初始化同步时不能把它当未知参数删掉。
  const navTaskMark = new URLSearchParams(location.search).get('task');
  if (pageMark === 'nav' && navTaskMark) sp.set('task', navTaskMark);
  // 榜单视图的搜索词也写进地址（可分享 / 刷新不丢）；导航页有自己的 q，别串过去
  if (!pageMark && state.view === 'repos' && (state.q || '').trim()) sp.set('q', (state.q || '').trim());
  // 文章视图的 q / cat / tag / sort 是筛选状态；旧 aq / acat / asort 地址继续兼容。
  const sp0 = new URLSearchParams(location.search);
  if (pageMark === 'articles') {
    ['q', 'cat', 'tag', 'sort'].forEach((k) => { const v = sp0.get(k); if (v) sp.set(k, v); });
    ['aq', 'acat', 'asort'].forEach((k) => { const v = sp0.get(k); if (v) sp.set(k, v); });
  }
  const qs = sp.toString();
  history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
}
function readHash() {
  const sp = new URLSearchParams(location.search);
  if (!sp.toString() && location.hash.length > 1) {
    // 兼容旧链接 #week/-/-/stars/repos
    const p = location.hash.slice(1).split('/');
    if (p.length >= 4) {
      if (RANGES[p[0]]) { state.range = p[0]; legacyRange = true; }
      state.lang = p[1] === '-' ? '' : p[1];
      state.cat = CATS.some(c => c.id === p[2]) ? p[2] : '';
      if (SORTS.includes(p[3])) state.sort = p[3];
    }
    if (VIEWS.includes(p[4])) state.view = p[4];
    return;
  }
  if (RANGES[sp.get('range')]) state.range = sp.get('range');
  state.lang = sp.get('lang') || '';
  state.cat = CATS.some(c => c.id === sp.get('cat')) ? sp.get('cat') : '';
  state.topic = String(sp.get('topic') || '').trim();
  if (SORTS.includes(sp.get('sort'))) state.sort = sp.get('sort');
  if (VIEWS.includes(sp.get('view'))) state.view = sp.get('view');
  // 榜单搜索词（?page=nav 那种整页标记下的 q 归导航页，不要串到榜单）
  if (sp.get('q') && !sp.get('page')) state.q = sp.get('q');
  // page=articles 的筛选是首页自己的状态；不能套用榜单的 sort/cat 白名单。
  if (sp.get('page') === 'articles') return;
}

// ---------- 数据：筛选 + 排序 ----------
// 智能搜索：空格分词，每个词都要命中（名称、描述、中文译文、语言、主题）；常用中文词映射到英文主题
const SEARCH_SYN = {
  '命令行': ['cli', 'command-line', 'terminal'], '终端': ['terminal', 'cli'], '机器学习': ['machine-learning', 'deep-learning'],
  '人工智能': ['ai', 'llm'], '大模型': ['llm', 'gpt'], '绘图': ['diffusion', 'image', 'stable-diffusion'], '图片': ['image'],
  '前端': ['frontend', 'react', 'vue', 'css'], '后端': ['backend', 'server', 'api'], '数据库': ['database', 'sql'],
  '游戏': ['game', 'gamedev'], '安全': ['security', 'pentest'], '教程': ['tutorial', 'learning', 'awesome'],
  '编辑器': ['editor', 'ide'], '自动化': ['automation'], '爬虫': ['crawler', 'scraper'], '视频': ['video'],
  '音频': ['audio'], '笔记': ['notes'], '部署': ['deploy', 'docker', 'kubernetes'], '容器': ['docker', 'container'],
  '代理': ['proxy', 'vpn'], '面试': ['interview']
};

function searchMatch(r, tokens) {
  const topics = (r.topics || []).map(t => t.toLowerCase());
  const hay = [r.name, r.desc, r.desc_zh || '', r.lang || '', topics.join(' ')].join(' ').toLowerCase();
  return tokens.every(tk => {
    if (hay.includes(tk)) return true;
    const syn = SEARCH_SYN[tk] || [];
    return syn.some(s => topics.includes(s) || hay.includes(s));
  });
}

// ---------- 不感兴趣（只存在这台设备，可一键恢复） ----------
const BLOCK_KEY = 'ghrank:blocked';
function getBlocked() {
  try {
    const raw = JSON.parse(localStorage.getItem(BLOCK_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter(x => typeof x === "string") : [];
  } catch (e) { return []; }
}
function saveBlocked(list) {
  try { localStorage.setItem(BLOCK_KEY, JSON.stringify(list.slice(0, 500))); } catch (e) {}
}
function blockRepo(name) {
  const l = getBlocked();
  if (name && l.indexOf(name) < 0) { l.push(name); saveBlocked(l); }
}
function unblockAll() { saveBlocked([]); }

// 刚屏蔽的那一条给 5 秒撤销（和收藏清空、批量操作的撤销口径一致）
let blkUndoName = "";
let blkUndoTimer = null;
function blockUndoStart(name) {
  blkUndoName = String(name || "");
  if (blkUndoTimer) clearTimeout(blkUndoTimer);
  blkUndoTimer = setTimeout(function () { blkUndoName = ""; paintBlockBar(); }, 5000);
  paintBlockBar();
}
function blockUndoNow() {
  const nm = blkUndoName;
  blkUndoName = "";
  if (blkUndoTimer) { clearTimeout(blkUndoTimer); blkUndoTimer = null; }
  if (!nm) return;
  unblockOne(nm);
  const st = document.getElementById("status");
  if (st) st.textContent = "已恢复「" + nm + "」";
}
if (typeof window !== "undefined") { window.__blockUndoStart = blockUndoStart; window.__blockUndoNow = blockUndoNow; }

function blkPaint() {
  const box = document.getElementById("blkBox");
  if (!box) return;
  const list = getBlocked();
  const c = document.getElementById("blkCount");
  if (c) c.textContent = String(list.length);
  box.textContent = "";
  if (!list.length) {
    box.append(el("p", "hint", "还没有屏蔽任何项目。在卡片右上角点「不感兴趣」，它会从这里消失，并记进这张清单。"));
    return;
  }
  list.forEach(function (name) {
    const row = el("div", "blk-row");
    const a = el("a", "blk-name", name);
    a.href = "https://github.com/" + name;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    const b = el("button", "btn ghost blk-del", "解除");
    b.type = "button";
    b.setAttribute("data-blkunblock", name);
    row.append(a, b);
    box.append(row);
  });
}
function unblockOne(name) {
  saveBlocked(getBlocked().filter(function (x) { return x !== name; }));
  paintBlockBar();
  blkPaint();
  if (typeof render === "function") render();
}
function paintBlockBar() {
  let bar = document.getElementById("blockBar");
  const n = getBlocked().length;
  if (!n) { if (bar) bar.remove(); return; }
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "blockBar";
    bar.setAttribute("role", "status");
    bar.style.cssText = "display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:0 0 10px;padding:8px 12px;border:1px dashed var(--line);border-radius:12px;font-size:13px;color:var(--muted)";
    const list = document.getElementById("list");
    if (list && list.parentNode) list.parentNode.insertBefore(bar, list);
    else document.body.appendChild(bar);
  }
  bar.textContent = "";
  const sp = document.createElement("span");
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn ghost";
  btn.style.cssText = "min-height:32px";
  if (blkUndoName) {
    sp.textContent = "已屏蔽「" + blkUndoName + "」（5 秒内可以撤销）";
    btn.id = "blockUndo";
    btn.textContent = "撤销";
    btn.onclick = () => blockUndoNow();
  } else {
    sp.textContent = "已屏蔽 " + n + " 个项目（只存在这台设备）";
    btn.id = "blockRestore";
    btn.textContent = "恢复全部";
    btn.onclick = () => { unblockAll(); blkPaint(); render(); };
  }
  bar.append(sp, btn);
}

// ---------- 视图密度（紧凑 / 标准 / 卡片，只存本机） ----------
const DENS_KEY = 'ghrank:dens';
const DENS_OK = ['compact', 'standard', 'card'];
function densLoad() {
  try { const v = localStorage.getItem('ghrank:dens'); return ['compact', 'standard', 'card'].indexOf(v) >= 0 ? v : 'standard'; } catch (e) { return 'standard'; }
}
function densApply() {
  const list = $('list');
  if (list) list.setAttribute('data-dens', state.density);
  document.querySelectorAll('.dens-b').forEach(function (x) {
    x.setAttribute('aria-pressed', String(x.getAttribute('data-dens') === state.density));
  });
}
function densSet(v) {
  if (['compact', 'standard', 'card'].indexOf(v) < 0) v = 'standard';
  state.density = v;
  try { localStorage.setItem('ghrank:dens', v); } catch (e) {}
  densApply();
}

function visibleRepos() {
  const tokens = state.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  let list = state.repos.filter(r => !tokens.length || searchMatch(r, tokens));
  const cat = CATS.find(c => c.id === state.cat);
  if (cat) list = list.filter(r => matchCat(r, cat));
  if (state.topic) {
    const wanted = state.topic.toLowerCase();
    list = list.filter(r => (r.topics || []).some(t => String(t).toLowerCase() === wanted));
  }
  if (state.favOnly) {
    const known = new Map(state.repos.map(r => [r.name, r]));
    const saved = favSnapshots()
      .map(x => known.get(x.name) || x)
      .filter(x => x && x.name);
    const seen = new Set();
    list = list.concat(saved.filter(x => {
      if (seen.has(x.name)) return false;
      seen.add(x.name);
      return true;
    }));
  }
  const blockedNames = getBlocked();
  if (blockedNames.length) list = list.filter(r => blockedNames.indexOf(r.name) < 0);
  list = [...list];
  const dStars = r => {
    const d = (state.trend[r.name] || {}).dStars;
    return d == null ? -1e18 : d;
  };
  if (state.sort === 'forks') list.sort((a, b) => b.forks - a.forks);
  else if (state.sort === 'updated') list.sort((a, b) => tsMs(b.updated) - tsMs(a.updated));
  else if (state.sort === 'trend') list.sort((a, b) => dStars(b) - dStars(a));
  else if (state.sort === 'activity') list.sort((a, b) => activityScore(b) - activityScore(a));
  return list;
}

function paintTopic() {
  const bar = $('topicBar');
  if (!bar) return;
  const on = !!state.topic && state.view === 'repos';
  bar.hidden = !on;
  bar.classList.toggle('on', on);
  if ($('topicName')) $('topicName').textContent = state.topic || '';
}

function pickTopic(topic) {
  const next = String(topic || '').trim();
  if (!next) return;
  if (state.view !== 'repos') {
    state.view = 'repos';
    document.querySelectorAll('#views .btn').forEach(x => {
      const on = x.dataset.view === 'repos';
      x.classList.toggle('on', on);
      x.setAttribute('aria-pressed', String(on));
    });
    toggleRepoOnly();
  }
  state.topic = next;
  if (/(?:^|&)page=articles(?:&|$)/.test(location.search)) {
    const tab = document.getElementById('tabRank');
    if (tab) tab.click();
  }
  state.page = 1;
  syncHash();
  render();
  paintTopic();
  goList();
}

// ---------- 渲染 ----------
function setStatus(text, isError, action) {
  const s = $('status');
  s.className = isError ? 'error' : '';
  s.textContent = text;
  // 状态行只说明「发生了什么」，action 负责「下一步点哪儿」——
  // 光说「额度用完了」，读者还得自己去找「设置」按钮在哪。
  // action.run：就地执行的动作（例如「取消」），不需要跳转到别处
  if (action && typeof action.run === 'function') {
    const b = el('button', 'status-act', action.label || '取消');
    b.type = 'button';
    b.addEventListener('click', () => { try { action.run(); } catch (e) { /* 取消失败不影响界面 */ } });
    s.append(' ');
    s.append(b);
    return;
  }
  if (action && action.target) {
    const b = el('button', 'status-act', action.label || '去设置');
    b.type = 'button';
    b.onclick = () => {
      const box = $(action.target);
      if (box) box.hidden = false;
      if (typeof refreshTokenHint === 'function') refreshTokenHint();
      const inp = $('token');
      if (inp) { try { inp.focus({ preventScroll: true }); } catch (e) { inp.focus(); } }
    };
    s.append(' ');
    s.append(b);
  }
}

function renderSkeleton() {
  const n = window.matchMedia('(min-width:900px)').matches ? 6 : 4;
  $('list').replaceChildren(...Array.from({ length: n }, () => {
    const li = el('li', 'skel');
    li.innerHTML = '<i class="s1"></i><i class="s2"></i><i class="s3"></i><i class="s4"></i>';
    return li;
  }));
  $('list').setAttribute('aria-busy', 'true');
  $('pager').hidden = true;
  setStatus('加载数据…');
}

// 把技术错误翻成人话：读者不需要看 "Failed to fetch"
function errReason(e) {
  if (e && e.rangeFile) return '这个榜单的数据文件没读出来（可能正在发布新数据，或网络把它拦了）。可以重试一次，或者先切回「近 7 天」。';
  const m = String((e && e.message) || '') + ' ' + String((e && e.name) || '');
  if (/Failed to fetch|NetworkError|Load failed|network|ERR_/i.test(m) || /网络|断网|连不上|请求失败/.test(m)) return '网络连不上。可能是断网，也可能是当前网络环境访问 GitHub 受限。';
  if (/429|rate limit|too many/i.test(m)) return 'GitHub 说请求太频繁了，等一分钟再点重试。';
  if (/\b50\d\b/.test(m)) return 'GitHub 那边暂时出问题了，过一会儿再试。';
  if (/超时|timeout|abort/i.test(m)) return '等太久没响应，可能是网络很慢。';
  if (/404/.test(m)) return '数据文件没找到（可能正在发布新数据），刷新一次通常就好。';
  return '没能从 GitHub 取到数据。';
}

function showError(e, retryFn) {
  $('pager').hidden = true;
  ['stats', 'dist', 'authors', 'changes'].forEach(id => { $(id).hidden = true; });
  setStatus('');
  const box = el('div', 'errbox');
  box.append(el('b', null, '没读到数据'));
  box.append(el('p', 'errwhy', errReason(e)));
  const acts = el('div', 'erracts');
  const retry = el('button', 'btn', '重试');
  retry.type = 'button';
  retry.onclick = retryFn;
  acts.append(retry);
  const later = el('button', 'btn ghost', '稍后再看');
  later.type = 'button';
  later.onclick = () => { state.repos = []; render(); };
  acts.append(later);
  box.append(acts);
  box.append(el('p', 'errhint', '收藏和主题设置存在你自己的浏览器里，不受影响。'));
  const li = el('li', 'err-card');
  li.append(box);
  $('list').replaceChildren(li);
  $('list').removeAttribute('aria-busy');
}

function renderRepos() {
  const list = visibleRepos();
  const size = state.pageSize;
  const pages = Math.max(1, Math.ceil(list.length / size));
  if (state.page > pages) state.page = pages;
  const start = (state.page - 1) * size;
  const maxStars = list.length ? Math.max(...list.map(r => r.stars)) : 0;
  $('list').classList.remove('users-view');
  const pageNodes = [];
  list.slice(start, start + size).forEach((r, i) => {
    pageNodes.push(renderItem(r, start + i + 1, maxStars, state.trend));
    const adEvery = (window.ghrankAdEvery && window.ghrankAdEvery.list) || 10;
    if (adEvery > 0 && (i + 1) % adEvery === 0) {
      const ad = document.createElement('li');
      ad.className = 'item ad-inline';
      ad.setAttribute('data-ad-inline', 'list');
      pageNodes.push(ad);
    }
  });
  while (pageNodes.length && pageNodes[pageNodes.length - 1].classList && pageNodes[pageNodes.length - 1].classList.contains('ad-inline')) pageNodes.pop();
  if (!list.length && state.repos.length) {
    // 空态要说清「为什么空」：把当前生效的筛选逐个列出来（用 DOM 拼，不拼 HTML 字符串，免转义）
    const li = document.createElement('li');
    li.className = 'item empty-item';
    const conds = [];
    if (state.q) conds.push('关键词「' + state.q + '」');
    if (state.cat) { const c = (typeof CATS !== 'undefined' ? CATS.find((x) => x.id === state.cat) : null); conds.push('分类「' + ((c && (c.label || c.name)) || state.cat) + '」'); }
    if (state.topic) conds.push('主题「' + state.topic + '」');
    if (state.lang) conds.push('语言「' + state.lang + '」');
    if (state.range && state.range !== 'week') {
      const RN = { week: '近 7 天', month: '近 30 天', year: '近 1 年', total: '总榜' };
      conds.push('范围「' + (RN[state.range] || state.range) + '」');
    }
    const hint = conds.length
      ? '当前筛选：' + conds.join(' + ') + ' —— 这次抓到的 ' + state.repos.length + ' 个项目里没有一个符合。'
      : '这次抓到的 ' + state.repos.length + ' 个项目里没有可显示的。';
    const wrap = el('div', 'empty-c');
    wrap.append(el('b', null, '没有符合条件的项目'), el('p', 'hint', hint));
    const blockedNow = getBlocked();
    if (blockedNow.length) {
      wrap.append(el('p', 'hint', '其中有 ' + blockedNow.length + ' 个项目被你标了「不感兴趣」（只存在这台设备）。'));
      const bAll = el('button', 'btn ghost', '恢复全部屏蔽');
      bAll.id = "blockRestoreEmpty";
      bAll.onclick = () => { unblockAll(); blkPaint(); render(); };
      wrap.append(bAll);
    }
    if (state.q) {
    const b1 = el('button', 'btn ghost', '只清关键词');
      b1.onclick = () => {
        state.q = ''; state.page = 1;
        if ($('q')) $('q').value = '';
        syncHash();
        render();
      };
      wrap.append(b1);
    }
    if (state.topic) {
      const bTopic = el('button', 'btn ghost', '只清主题');
      bTopic.type = 'button';
      bTopic.onclick = () => {
        state.topic = '';
        state.page = 1;
        syncHash();
        render();
      };
      wrap.append(bTopic);
    }
    if (conds.length) {
      const btn = el('button', 'btn', '清空全部筛选');
      btn.onclick = () => {
        state.q = ''; state.cat = ''; state.lang = ''; state.topic = ''; state.page = 1;
        if ($('q')) $('q').value = '';
        if ($('lang')) $('lang').value = '';
        markCat();
        syncHash();
        render();
      };
      wrap.append(btn);
    }
    li.append(wrap);
    pageNodes.push(li);
  }
  $('list').replaceChildren(...pageNodes);
  $('list').removeAttribute('aria-busy');
  if (window.ghrankMountInline) window.ghrankMountInline();

  renderStats(list);
  renderDist(list);
  renderAuthors(list);
  renderChanges(state.repos, state.trend, state.dropped);
  paintTopic();

  if (!list.length) setStatus(state.repos.length ? '' : '该条件下暂无项目。');
  else if (state.sort === 'trend' && !state.hasBase) {
    setStatus('增量需要和至少 1 小时前的一次记录对比，隔一段时间再来就能看到。');
  } else setStatus('');

  $('pager').hidden = list.length <= size;
  $('pageInfo').textContent = `第 ${state.page} / ${pages} 页，共 ${list.length} 个`;
  $('prev').disabled = state.page <= 1;
  $('next').disabled = state.page >= pages;
  if ($('pgJump')) {
    $('pgJump').max = String(pages);
    $('pgJump').value = String(state.page);
  }
  translateDescs();
}

// 广告配置比榜单晚到（site.json 后到）：让首页脚本能要求重排一次，补上信息流占位
window.__ghrankRenderList = renderRepos;
window.__ghrankSkeleton = renderSkeleton;

// 列表简介：当前页没有中文译文的，批量请求 Worker 翻译（免 Key，结果缓存 30 天）。翻过或失败的不重复请求
const descTried = new Set();
async function translateDescs() {
  if (getLang() !== 'zh') return;
  // 本地静态预览没有 Worker 接口，直接跳过，避免控制台出现 404
  if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) return;
  const list = visibleRepos();
  const start = (state.page - 1) * state.pageSize;
  const todo = list.slice(start, start + state.pageSize)
    .filter(r => r.desc && !r.desc_zh && !descTried.has(r.desc.slice(0, 300)));
  if (!todo.length) return;
  const texts = [...new Set(todo.map(r => r.desc.slice(0, 300)))];
  texts.forEach(t => descTried.add(t));
  try {
    const res = await fetch('/api/desc-zh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ texts: texts })
    }).then(x => x.json());
    if (!res || !res.ok || !res.items) return;
    let changed = false;
    todo.forEach(r => {
      const zh = res.items[r.desc.slice(0, 300)];
      if (zh) { r.desc_zh = zh; changed = true; }
    });
    if (changed && getLang() === 'zh') renderRepos();
  } catch (e) {
    // 翻译失败就继续显示英文原文
  }
}

// ---------- 我的收藏（独立视图） ----------
function renderFavs() {
  const list = $("list");
  favCursor = -1;
  list.classList.remove("users-view");
  list.classList.add("favs-view");
  const names = favSnapshots().map(x => x.name);
  const known = new Map(state.repos.map(r => [r.name, r]));
  const nodes = names.map(function (name) {
    const snap = favSnapshotOf(name) || {};
    const r = known.get(name) || snap;
    const li = el("li", "item fav-item");
    li.tabIndex = -1;
    li.dataset.favname = name;
    const a = el("a", "name", name);
    a.href = r.url || ("https://github.com/" + name);
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    const detail = r && (r.stars || r.lang || r.desc)
      ? ("★" + fmt(Number(r.stars) || 0) + " · " + (r.lang || "语言未记录") + (r.desc ? " · " + r.desc : ""))
      : "这条是旧版收藏，只有项目名；打开一次项目或重新收藏后，会补上摘要。";
    const meta = el("p", "desc", detail);
    const rm = el("button", "mini", "取消收藏");
    rm.type = "button";
    rm.setAttribute("aria-label", "取消收藏「" + name + "」");
    rm.onclick = function () { toggleFav(name); renderFavs(); favStatPaint(); };
    li.append(a, meta, rm);
    return li;
  });
  if (!nodes.length) {
    const li = el("li", "item empty-item");
    const wrap = el("div", "empty-c");
    wrap.append(el("b", null, "还没有收藏"));
    wrap.append(el("p", "hint", "在榜单里点卡片上的 ☆ 就能收藏。收藏只存在这台设备：换浏览器、清缓存或换手机都会丢 —— 有备份就点「导入备份」，没有就偶尔「导出备份」存一份。"));
    const b1 = el("button", "btn", "去项目榜逛逛");
    b1.onclick = function () { setView("repos"); };
    const b2 = el("button", "btn ghost", "导入备份");
    b2.onclick = function () {
      var ib = document.getElementById("btnFavImport");
      if (ib) { ib.click(); return; }
      var sb = document.getElementById("btnSettings");
      if (sb) sb.click();
    };
    const b3 = el("button", "btn ghost", "看文章");
    b3.onclick = function () {
      var tb = document.getElementById("tabArticles");
      if (tb) tb.click();
      else location.href = "/articles";
    };
    const row = el("div", "empty-acts");
    row.append(b1, b2, b3);
    wrap.append(row);
    li.append(wrap);
    nodes.push(li);
  }
  list.replaceChildren(...nodes);
  setStatus(names.length ? ("共 " + names.length + " 个收藏（只存在这台设备）　·　j / k 移动 · Enter 打开 · f 取消收藏") : "还没有收藏　·　点卡片上的 ☆ 收藏，或点「导入备份」把别处的收藏拿回来");
}
// ---------- 收藏视图的键盘操作（j/k 上下 · Enter 打开 · f 取消 · Home/End 跳首尾） ----------
let favCursor = -1;
function favItems() {
  const list = $("list");
  return list ? [...list.querySelectorAll(".fav-item")] : [];
}
function favFocus(idx, scroll) {
  const items = favItems();
  if (!items.length) return;
  favCursor = Math.max(0, Math.min(items.length - 1, idx));
  items.forEach((li, i) => li.classList.toggle("is-cursor", i === favCursor));
  const li = items[favCursor];
  try { li.focus({ preventScroll: true }); } catch (e) { li.focus(); }
  if (scroll !== false) {
    try { li.scrollIntoView({ block: "nearest", behavior: window.__sb ? window.__sb() : "auto" }); } catch (e) {}
  }
}
function initFavsKeys() {
  document.addEventListener("keydown", (e) => {
    if (state.view !== "favs") return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
    if (document.querySelector("dialog[open]")) return;
    const items = favItems();
    if (!items.length) return;
    const k = e.key;
    if (k === "j" || k === "ArrowDown") { favFocus(favCursor + 1); e.preventDefault(); return; }
    if (k === "k" || k === "ArrowUp") { favFocus(favCursor - 1); e.preventDefault(); return; }
    if (k === "Home") { favFocus(0); e.preventDefault(); return; }
    if (k === "End") { favFocus(items.length - 1); e.preventDefault(); return; }
    if (k === "Enter" && favCursor >= 0) {
      const a = items[favCursor].querySelector("a.name");
      if (a) { a.click(); e.preventDefault(); }
      return;
    }
    if ((k === "f" || k === "Delete") && favCursor >= 0) {
      const name = items[favCursor].dataset.favname;
      if (!name) return;
      const keep = favCursor;
      toggleFav(name);
      favStatPaint();
      renderFavs();
      favFocus(Math.min(keep, favItems().length - 1));
      e.preventDefault();
    }
  });
}
function renderUsers() {
  const isOrg = state.view === 'orgs';
  const kindLabel = isOrg ? '组织' : '开发者';
  $('list').classList.add('users-view');
  $('list').replaceChildren(...state.users.map((u, i) => {
    const li = el('li', 'item user-item');
    li.append(el('div', 'rank', String(i + 1).padStart(2, '0')));
    const img = document.createElement('img');
    img.className = 'avatar';
    img.src = u.avatar; img.alt = ''; img.width = 40; img.height = 40; img.loading = 'lazy'; img.decoding = 'async';
    const body = el('div');
    const a = el('a', 'name', u.login);
    a.href = u.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
    const meta = el('p', 'desc');
    meta.textContent = kindLabel + ' · ' + (u.followers != null ? fmt(u.followers) + ' 粉丝' : '按粉丝数从高到低');
    body.append(a, meta);
    const home = el('a', 'mini', '主页 ↗');
    home.href = u.url; home.target = '_blank'; home.rel = 'noopener noreferrer';
    li.append(img, body, home);
    return li;
  }));
  setStatus(state.users.length ? '' : '暂无数据。');
}

// 仓库专用控件在开发者 / 组织视图里隐藏
function toggleRepoOnly() {
  const isRepo = state.view === 'repos';
  document.querySelectorAll('.repo-only').forEach(e => { e.hidden = !isRepo; });
  ['stats', 'dist', 'authors', 'changes', 'pager'].forEach(id => { if (!isRepo) $(id).hidden = true; });
  paintTopic();
}

function paintFresh() {
  var note = document.getElementById('srcNote');
  if (!note || !note.parentNode) return;
  var box = document.getElementById('freshness');
  if (!box) {
    box = document.createElement('p');
    box.id = 'freshness';
    box.className = 'fresh';
    box.title = '每 3 小时自动抓取一次';
    note.parentNode.insertBefore(box, note);
  }
  var meta = window.__ghrankMeta || null;
  var at = meta && meta.generatedAt ? Date.parse(meta.generatedAt) : 0;
  if (!at) { box.hidden = true; return; }
  var mins = Math.max(0, Math.round((Date.now() - at) / 60000));
  var ago = mins < 60 ? mins + ' 分钟前' : (Math.round(mins / 60) + ' 小时前');
  box.textContent = '数据更新于 ' + ago;
  box.title = '每 3 小时自动抓取一次';
  box.hidden = false;
}

function render() {
  toggleRepoOnly();
  paintBlockBar();
  paintChurn();
  densApply();
    if (state.view === 'favs') renderFavs();
  else if (state.view === 'repos') renderRepos(); else renderUsers();
  updateSourceNote();
  paintFresh();
}

// ---------- 数据加载 ----------
function applyRepos(base, repos) {
  state.repos = (repos || []).map(normalizeRepo);
  state.trend = diffSnap(base, state.repos);
  state.hasBase = hasBaseSnap(base);
  state.dropped = state.hasBase ? droppedSnap(base, state.repos) : [];
}

async function loadPeople(bypassCache) {
  const id = ++reqId;
  const kind = state.view === 'orgs' ? 'org' : 'user';
  setStatus('加载中…');
  renderSkeleton();
  try {
    const users = await loadUsers(kind, bypassCache);
    if (id !== reqId) return;
    state.users = users;
    renderUsers();
  } catch (e) {
    if (id !== reqId) return;
    showError(e, () => loadPeople(bypassCache));
  }
}

async function load(bypassCache) {
  if (state.view !== 'repos') return loadPeople(bypassCache);
  const id = ++reqId;
  const base = buildQuery(state);
  // 默认直接用静态数据（不发网络请求）；缺少对应 range 时降级到实时拉取
  const meta = bypassCache ? null : staticMeta();
  let staticMissing = false;
  if (meta) window.__ghrankMeta = meta;
  if (meta) {
    let packed = staticRange(state.range);   // 已加载过（或旧版单文件已就绪）
    if (!packed) {
      // 当前 range 还没下载过：先出骨架屏，再按需插入 script 取回这一个 range
      setStatus('加载数据…');
      renderSkeleton();
      $('pager').hidden = true;
      try { packed = await ensureRange(state.range); } catch (e) {
        packed = null;
        staticMissing = true;
        if (id !== reqId) return;
        // 没有 Token 就没法走实时兜底，直接给出可操作的错误卡，别让骨架屏一直转
        if (!localStorage.getItem(TOKEN_KEY)) {
          const err = Object.assign(new Error('榜单数据文件没读出来'), { rangeFile: state.range });
          showError(err, () => { delete rangePending[state.range]; load(); });
          return;
        }
        // 静态数据文件没拿到（CDN 抖动 / 部署中 / 被拦）——立刻告诉读者正在换路子，别让人盯着骨架
        setStatus('静态数据没读到，正在从 GitHub 实时拉取…');
      }
      if (id !== reqId) return;
    }
    if (packed) {
      // 本地「立即刷新」的结果和仓库里的静态数据，哪个新用哪个；否则旧的本地缓存会一直盖住仓库里的新数据
      const live = readCacheEntry(CACHE_PREFIX + base, STALE_TTL);
      const genAt = Date.parse(meta.generatedAt) || 0;
      if (live && live.t >= genAt) {
        applyRepos(base, live.repos);
        state.source = 'live';
        state.updatedAt = new Date(live.t).toLocaleString();
        render();
        setStatus('');
        return;
      }
      const all = packed.repos || [];
      const repos = state.lang ? all.filter(r => r.lang === state.lang) : all;
      applyRepos(base, repos);
      pushSnap(base, repos);
      const t = meta.generatedAt ? new Date(meta.generatedAt) : null;
      state.source = 'static';
      state.updatedAt = t && !isNaN(t) ? t.toLocaleString() : (meta.generatedAt || '未知');
      render();
      setStatus(rangeUsedFallback[state.range] ? '这个榜单用的是备用数据文件（repos-all.js），可能不是最新的。' : '');
      return;
    }
  }
  // 24 小时内的旧缓存先显示，再后台更新
  const stale = bypassCache ? null : readCache(CACHE_PREFIX + base, STALE_TTL);
  if (stale) {
    applyRepos(base, stale);
    render();
    setStatus('显示缓存数据，正在后台更新…');
  } else {
    setStatus(staticMissing ? '静态数据没读到，正在从 GitHub 实时拉取…' : '加载中…');
    renderSkeleton();
    $('pager').hidden = true;
  }
  // 超过 8 秒还没回来就换一句人话，避免「加载中…」挂在那里像死掉
  const slowTimer = setTimeout(() => {
    if (id === reqId) setStatus('还在拉取…GitHub 响应有点慢，最多再等十几秒。');
  }, 8000);
  try {
    const { repos, partial } = await loadRepos(state, bypassCache);
    clearTimeout(slowTimer);
    if (id !== reqId) return;
    applyRepos(base, repos);
    state.source = 'live';
    state.updatedAt = new Date().toLocaleString();
    render();
    if (partial) setStatus('部分数据加载失败，已显示能拿到的项目。');
  } catch (e) {
    clearTimeout(slowTimer);
    if (id !== reqId) return;
    state.repos = []; state.trend = {}; state.dropped = []; state.hasBase = false;
    showError(e, () => load(bypassCache));
  }
}

// ---------- 数据来源提示 ----------
function updateSourceNote() {
  const el = $('srcNote');
  if (!el) return;
  if (state.source === 'live') {
    const when = state.updatedAt ? '（' + state.updatedAt + '）' : '';
    el.textContent = '本次数据：刚从 GitHub 实时拉取' + when + '。';
  } else {
    el.textContent = '';
  }
}

// ---------- 立即刷新（需要 Token；失败时保留当前数据） ----------
let serverMode = false;   // 本次刷新是否用服务端保存的 Token（访客没填自己的 Token 时）

async function serverHasToken() {
  try {
    const r = await fetch('/api/translate', { cache: 'no-store' });
    const d = await r.json();
    return !!(d && d.ok && d.ghConfigured);
  } catch (e) {
    return false;
  }
}

async function liveRefresh() {
  serverMode = false;
  if (!getToken()) {
    if (!(await serverHasToken())) {
      setStatus('立即刷新要你自己的 GitHub Token。不填也能看榜单 —— 数据每 3 小时自动更新一次。', true, { target: 'settings' });
      return;
    }
    serverMode = true;
  }
  const id = ++reqId;
  const base = buildQuery(state);
  const btn = $('btnRefresh');
  btn.disabled = true;
  // 一次刷新一个 controller：读者点「取消」时真把在飞的请求掐掉，
  // 而不是只换一句文案、后台继续烧额度
  const ctrl = new AbortController();
  let got = 0;
  let cancelled = false;
  const t0 = Date.now();
  const say = (text) => setStatus(text, false, { label: '取消这次刷新', run: () => { cancelled = true; ctrl.abort(); } });
  say('正在用 Token 实时刷新，请稍候…');
  // 每 1.2 秒报一次「已用几秒 / 已取到几个」：慢网下读者才知道它没死
  const ticker = setInterval(() => {
    if (id !== reqId || cancelled) return;
    const sec = Math.round((Date.now() - t0) / 1000);
    say('正在实时刷新 · 已用 ' + sec + ' 秒 · 已取到 ' + got + ' 个项目');
  }, 1200);
  // 同时让服务器触发一次仓库数据更新，之后所有访客打开都能拿到新数据
  let serverMsg = '';
  if (serverMode) {
    try {
      const r = await fetch('/api/refresh', { method: 'POST', cache: 'no-store' });
      const d = await r.json();
      serverMsg = d && d.msg ? d.msg : '';
    } catch (e) {
      serverMsg = '';
    }
  }
  try {
    const { repos, partial } = await loadRepos(state, true, n => { got = n; }, ctrl.signal);
    clearInterval(ticker);
    if (id !== reqId) return;
    if (cancelled) {
      // 取消后不写缓存、不动列表：读者看到的是「停下」而不是「清空」
      setStatus('已取消这次刷新，仍在看之前的数据。数据每 3 小时自动更新一次。');
      return;
    }
    applyRepos(base, repos);
    state.source = 'live';
    state.updatedAt = new Date().toLocaleString();
    render();
    const tail = serverMsg ? ' ' + serverMsg : '';
    setStatus((partial
      ? '刷新部分成功：中途有请求失败，只拿到 ' + repos.length + ' 个项目，更新于 ' + state.updatedAt + '。'
      : '刷新成功：共 ' + repos.length + ' 个项目，更新于 ' + state.updatedAt + '。') + tail);
  } catch (e) {
    clearInterval(ticker);
    if (id !== reqId) return;
    if (cancelled) {
      setStatus('已取消这次刷新，仍在看之前的数据。数据每 3 小时自动更新一次。');
      return;
    }
    const needToken = /Token|额度|限制|凭证|凭据/i.test(String(e.message || ''));
    setStatus('实时刷新失败：' + e.message + ' 当前仍显示之前的数据。', true, needToken ? { target: 'settings' } : null);
  } finally {
    clearInterval(ticker);
    btn.disabled = false;
  }
}

// ---------- 收藏是否已导出（用来决定关闭页面时要不要提醒） ----------
const FAV_EXPORTED_KEY = 'ghrank:favs-exported';
const FAV_EXPORTED_AT = 'ghrank:favs-exported-at';

// 收藏只在这台设备的浏览器里：这行说明「几个 / 备份过没 / 有没有新改动」
function favStatPaint() {
  const box = document.getElementById('favStat');
  if (!box) return;
  const n = getFavs().size;
  const at = Number(localStorage.getItem(FAV_EXPORTED_AT) || 0);
  if (!n) { box.textContent = '还没有收藏。点卡片上的 ☆ 收藏；会同时保存项目摘要，收藏只保存在这台设备的浏览器里。'; return; }
  const stamp = at ? new Date(at).toLocaleString() : '';
  if (!at) { box.textContent = '本地有 ' + n + ' 个收藏，还没备份过：换浏览器或清缓存就没了，建议点「导出备份」存一份。'; return; }
  if (favsUnsaved()) { box.textContent = '本地有 ' + n + ' 个收藏；上次备份是 ' + stamp + '，之后还有改动，可以再导出一份。'; return; }
  box.textContent = '本地有 ' + n + ' 个收藏，已备份（' + stamp + '）。';
}
function favSnapshot() {
  const list = favSnapshots().sort((a, b) => a.name.localeCompare(b.name)).map(x => ({
    name: x.name, url: x.url || '', desc: x.desc || '', desc_zh: x.desc_zh || '',
    lang: x.lang || '', stars: Number(x.stars) || 0, forks: Number(x.forks) || 0,
    license: x.license || '', updated: x.updated || '', savedAt: Number(x.savedAt) || 0,
    topics: Array.isArray(x.topics) ? x.topics : [],
  }));
  return JSON.stringify(list);
}
function favsUnsaved() {
  if (!getFavs().size) return false;
  return localStorage.getItem(FAV_EXPORTED_KEY) !== favSnapshot();
}
function libraryHasSavedData() {
  const lib = window.GhrankLibrary ? window.GhrankLibrary.read() : readLibrary();
  return !!(
    getFavs().size ||
    (lib.articles && lib.articles.length) ||
    Object.keys(lib.reading || {}).length ||
    (lib.navigation && ((lib.navigation.tools || []).length || (lib.navigation.recent || []).length))
  );
}

// ---------- 收藏导出 / 导入（JSON 文件，换浏览器或换电脑时带过去） ----------
// 备份载荷：收藏（可转移的主内容）+ 屏蔽（本机偏好）+ 少数显示偏好
function backupPayload() {
  const prefs = {};
  const d = localStorage.getItem(DENS_KEY);
  if (d === 'compact' || d === 'standard' || d === 'card') prefs.dens = d;
  const l = localStorage.getItem('ghrank:lang');
  if (l === 'zh' || l === 'en') prefs.lang = l;
  const f = parseInt(localStorage.getItem('ghrank-reader-font'), 10);
  if (f >= 12 && f <= 32) prefs.font = f;
  const library = window.GhrankLibrary ? window.GhrankLibrary.read() : readLibrary();
  library.navigation.tools = (readLocal('ghrank:nav-favs', []) || []).filter(x => typeof x === 'string');
  library.navigation.recent = (library.navigation.recent || []).filter(x => typeof x === 'string').slice(0, 12);
  return {
    app: 'github-rank', type: 'backup', v: 4, t: Date.now(),
    favs: favSnapshots(), blocked: getBlocked(), prefs, library,
  };
}
window.__backupPayload = backupPayload;

function exportFavs() {
  const favs = [...getFavs()];
  if (!favs.length && !libraryHasSavedData()) { setStatus('还没有可导出的本地资料。', true); return; }
  const data = JSON.stringify(backupPayload(), null, 2);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
  a.download = 'github-rank-备份.json';
  a.click();
  localStorage.setItem(FAV_EXPORTED_KEY, favSnapshot());
  localStorage.setItem(FAV_EXPORTED_AT, String(Date.now()));
  favStatPaint();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// 合并收藏（导入用）：把「新增 / 已收藏过 / 文件内重复 / 格式不对 / 文件不对」分开说清楚
// —— 用户要能判断「是文件坏了」「是我早就收藏过」还是「文件里自己重复了」，这决定他下一步做什么
function mergeFavs(list, fileName, opts) {
  const name = fileName || '收藏文件';
  if (!Array.isArray(list)) {
    setStatus('「' + name + '」不是收藏备份：找不到 favs 数组（导出时生成的是 {type:"favs", favs:[…]}）。', true);
    return { ok: false, added: 0, total: getFavs().size, inFile: 0, already: 0, dupInFile: 0, invalid: 0 };
  }
  const isRepo = x => /^[\w.-]+\/[\w.-]+$/.test(x);
  const valid = list.filter(x => isRepo(favEntryName(x)));
  const invalid = list.filter(x => !isRepo(favEntryName(x)));
  const names = [...new Set(valid.map(favEntryName))];
  const dupInFile = valid.length - names.length;
  const f = getFavs();
  const already = names.filter(n => f.has(n)).length;
  const before = f.size;
  const current = favSnapshots();
  valid.forEach(x => {
    const name = favEntryName(x);
    const idx = current.findIndex(y => y.name === name);
    const normalized = typeof x === 'string' ? { name } : Object.assign({}, x, { name });
    if (idx >= 0) current[idx] = Object.assign({}, current[idx], normalized);
    else current.push(normalized);
    f.add(name);
  });
  saveFavSnapshots(current);
  render();
  favStatPaint();
  const added = f.size - before;
  const parts = [];
  if (already) parts.push('已收藏过 ' + already + ' 个');
  if (dupInFile) parts.push('文件内重复 ' + dupInFile + ' 条');
  if (invalid.length) {
    const head = invalid.slice(0, 3).map(x => '「' + String(x).slice(0, 24) + '」').join('、');
    parts.push('格式不对 ' + invalid.length + ' 条（' + head + (invalid.length > 3 ? ' 等' : '') + '）');
  }
  if (!opts || !opts.silent) {
    // 先说「合并进几个新收藏」，再说被跳过的（已收藏过 / 文件内重复 / 格式不对）
    const lead = '已导入「' + name + '」，' +
      (added ? '合并进 ' + added + ' 个新收藏' : (parts.length ? '没有新收藏' : '文件里没有可用的收藏'));
    const detail = parts.length ? '（' + parts.join(' · ') + '）' : '';
    setStatus(lead + detail + '；当前共 ' + f.size + ' 个。', !added && !already && !!invalid.length);
  }
  return { ok: true, added, total: f.size, inFile: names.length, already, dupInFile, invalid: invalid.length };
}
window.__favMerge = mergeFavs;
window.__favSnapshots = favSnapshots;
window.__favSave = saveFavRepo;
window.__favPickTopic = pickTopic;

// 统一入口：v2 备份（收藏 + 屏蔽 + 偏好）、老收藏文件（type:favs）、纯数组都接受
function mergeBackupFile(obj, fileName) {
  const name = fileName || '备份文件';
  let list = null, blocked = null, prefs = null, library = null;
  if (Array.isArray(obj)) list = obj;
  else if (obj && obj.type === 'backup') {
    list = Array.isArray(obj.favs) ? obj.favs : [];
    blocked = Array.isArray(obj.blocked) ? obj.blocked : null;
    prefs = obj.prefs && typeof obj.prefs === 'object' ? obj.prefs : null;
    library = obj.library && typeof obj.library === 'object' ? obj.library : null;
  } else if (obj && obj.type === 'favs' && Array.isArray(obj.favs)) list = obj.favs;
  if (!list) {
    setStatus('「' + name + '」不是备份文件：找不到 favs 数组（导出的是 {type:"backup", v:2, favs:[…], blocked:[…], prefs:{…}}）。', true);
    return { ok: false };
  }
  const r = mergeFavs(list, name, { silent: true });
  let blkAdded = 0;
  if (blocked) {
    const isRepo = (x) => typeof x === "string" && /^[\w.-]+\/[\w.-]+$/.test(x);
    const cur = getBlocked();
    const add = blocked.filter(isRepo).filter((x) => cur.indexOf(x) < 0);
    if (add.length) { saveBlocked(cur.concat(add)); blkAdded = add.length; }
  }
  if (blkAdded) { paintBlockBar(); if (window.__blkPaint) window.__blkPaint(); }
  const applied = [];
  if (prefs) {
    if (prefs.dens === 'compact' || prefs.dens === 'standard' || prefs.dens === 'card') {
      localStorage.setItem(DENS_KEY, prefs.dens);
      applied.push('列表密度');
      try { densApply(); } catch (e) {}
    }
    if (prefs.lang === 'zh' || prefs.lang === 'en') {
      localStorage.setItem('ghrank:lang', prefs.lang);
      applied.push('描述语言');
      try { refreshLangBtn(); render(); } catch (e) {}
    }
    if (typeof prefs.font === "number" && prefs.font >= 12 && prefs.font <= 32) {
      localStorage.setItem('ghrank-reader-font', String(prefs.font));
      applied.push('阅读字号（刷新后生效）');
    }
  }
  let libApplied = '';
  if (library) {
    const cur = window.GhrankLibrary ? window.GhrankLibrary.read() : readLibrary();
    const later = Array.isArray(library.articles) ? library.articles : [];
    const reading = library.reading && typeof library.reading === 'object' ? library.reading : {};
    const navTools = Array.isArray(library.navigation && library.navigation.tools) ? library.navigation.tools : [];
    const recent = Array.isArray(library.navigation && library.navigation.recent) ? library.navigation.recent : [];
    const known = new Set(cur.articles.map(x => x && x.key));
    later.forEach(x => {
      if (!x || !x.key || known.has(x.key)) return;
      cur.articles.push(x);
      known.add(x.key);
    });
    Object.keys(reading).forEach(key => {
      if (!key) return;
      const src = reading[key] || {};
      cur.reading[key] = Object.assign({}, cur.reading[key] || {}, src);
    });
    cur.navigation.tools = [...new Set((cur.navigation.tools || []).concat(navTools.filter(x => typeof x === 'string')))].slice(0, 24);
    cur.navigation.recent = [...new Set(recent.filter(x => typeof x === 'string').concat(cur.navigation.recent || []))].slice(0, 12);
    if (window.GhrankLibrary) window.GhrankLibrary.write(cur); else writeLibrary(cur);
    navWriteFavs(cur.navigation.tools);
    libApplied = '文章与导航本地资料';
  }
  const parts = [];
  if (r.added) parts.push('新增 ' + r.added + ' 个收藏');
  if (r.already) parts.push('已收藏过 ' + r.already + ' 个');
  if (r.dupInFile) parts.push('文件内重复 ' + r.dupInFile + ' 条');
  if (r.invalid) parts.push('格式不对 ' + r.invalid + ' 条');
  if (blkAdded) parts.push('新增 ' + blkAdded + ' 个屏蔽');
  if (applied.length) parts.push('偏好恢复：' + applied.join('、'));
  if (libApplied) parts.push(libApplied);
  if (!r.added && !r.already && !blkAdded && !applied.length && !libApplied) parts.push('文件里没有可用的内容');
  setStatus('已导入「' + name + '」：' + parts.join(' · ') + '；当前共 ' + getFavs().size + ' 个收藏。', !r.added && !r.already && !blkAdded && !applied.length && !libApplied);
  return r;
}
window.__backupMerge = mergeBackupFile;

function importFavs() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/json,.json';
  input.onchange = async () => {
    const file = input.files && input.files[0];
    if (!file) return;
    let obj = null;
    try {
      obj = JSON.parse(await file.text());
    } catch (e) { obj = null; }
    mergeBackupFile(obj, file.name);
  };
  input.click();
}

// ---------- 导出 CSV（含相对上次的星标变化） ----------
function exportCSV() {
  const list = visibleRepos();
  if (!list.length) { setStatus('当前没有可导出的项目。', true); return; }
  const rows = [['排名', '仓库', '链接', '语言', '星标', '较上次增量', 'Fork', '活跃度', '简介', '最近更新']];
  list.forEach((r, i) => {
    const d = (state.trend[r.name] || {}).dStars;
    rows.push([i + 1, r.name, repoUrl(r), r.lang, r.stars, d == null ? '' : d, r.forks, activityScore(r), r.desc, r.updated]);
  });
  const esc = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  const blob = new Blob(['\ufeff' + rows.map(r => r.map(esc).join(',')).join('\r\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `github-rank-${state.range}-${state.lang || 'all'}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---------- 回到顶部（哨兵 + IntersectionObserver） ----------
const sentinel = document.createElement('div');
sentinel.style.cssText = 'position:absolute;top:400px;width:0;height:0';
document.body.prepend(sentinel);
new IntersectionObserver(([e]) => $('top').classList.toggle('show', !e.isIntersecting)).observe(sentinel);
$('top').onclick = () => { listAnchorGen++; window.scrollTo({ top: 0, behavior: window.__sb() }); };

// ---------- 事件 ----------
function setRange(r) {
  state.range = r;
  document.querySelectorAll('#ranges .btn').forEach(b => {
    const on = b.dataset.range === r;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  });
}
function setView(v) {
  if (state.view === v) return;
  state.view = v; state.page = 1; state.users = [];
  document.querySelectorAll('#views .btn').forEach(b => {
    const on = b.dataset.view === v;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  });
  toggleRepoOnly();
  syncHash();
  if (v === 'favs') { render(); return; }
  load();
}
document.querySelectorAll('#views .btn').forEach(b => { b.onclick = () => setView(b.dataset.view); });
document.querySelectorAll('#ranges .btn').forEach(b => {
  b.onclick = () => {
    if (state.range === b.dataset.range) return;
    setRange(b.dataset.range);
    state.page = 1;
    syncHash(); load();
  };
});
$('lang').onchange = e => { state.lang = e.target.value; state.page = 1; syncHash(); load(); };
$('sort').onchange = e => { state.sort = e.target.value; state.page = 1; syncHash(); render(); goList(); };
$('pageSize').onchange = e => { state.pageSize = +e.target.value; state.page = 1; syncHash(); render(); goList(); };
if ($('topicClear')) $('topicClear').onclick = () => {
  state.topic = '';
  state.page = 1;
  syncHash();
  render();
};
document.addEventListener('click', (e) => {
  const btn = e.target && e.target.closest ? e.target.closest('[data-topic]') : null;
  if (!btn) return;
  e.preventDefault();
  e.stopPropagation();
  const topic = btn.getAttribute('data-topic');
  if (state.topic === topic) {
    state.topic = '';
    state.page = 1;
    syncHash();
    render();
    if (!$('drawer').hidden) closeDrawer();
    return;
  }
  pickTopic(topic);
  if (!$('drawer').hidden) closeDrawer();
});
// 中文输入法：拼音还在输入框里（没上屏）时不要触发过滤
function imeBind(el, fn) {
  if (!el) return;
  let composing = false;
  el.addEventListener('compositionstart', () => { composing = true; });
  el.addEventListener('compositionend', () => { composing = false; fn(); });
  el.addEventListener('input', (ev) => {
    if (composing || el.isComposing || (ev && ev.isComposing)) return;
    fn();
  });
}
// 翻页后滚到「列表顶」，而不是回到页面顶：390 宽下页面顶到列表顶有约 660px
// （标题 + 工具条 + 筛选胶囊），每翻一页都要重滚一遍是纯粹的浪费。
let listAnchorGen = 0;
['wheel', 'touchstart', 'keydown'].forEach((t) => {
  window.addEventListener(t, () => { listAnchorGen++; }, { passive: true });
});
function goList() {
  // 翻页落点 = 列表顶 - 吸顶工具条高度。这里刻意用「瞬时」滚动：
  // 平滑动画会和「渲染后高度变化」抢同一个目标，实测会停在半路（多滚/少滚 200px 级）。
  const el = $('list');
  if (!el) { window.scrollTo(0, 0); return; }
  const OFFSET = 76; // 与 CSS 的 scroll-margin-top 保持一致
  const target = () => Math.max(0, Math.round(el.getBoundingClientRect().top + window.scrollY - OFFSET));
  const gen = ++listAnchorGen;
  const jump = () => window.scrollTo(0, target());
  requestAnimationFrame(() => requestAnimationFrame(jump));
  // 广告位 / 分页器这类异步插入会改变列表上方的总高度：400ms 后再锚一次。
  // 但如果这期间读者自己滚了（wheel / 触摸 / 按键），就不再拽回来 —— 校正不能和人对抢。
  setTimeout(() => {
    if (gen !== listAnchorGen) return;
    const t = target();
    if (Math.abs(window.scrollY - t) > 24) window.scrollTo(0, t);
  }, 400);
}
imeBind($('q'), () => { state.q = $('q').value; state.page = 1; syncHash(); render(); });
// ---------- 翻页位置记忆 ----------
// 离开一页时记下「看到哪里」，翻回来（上一页 / 点页码）恢复；翻到没去过的页仍回列表顶。
var pgY = {};
function pgKey() {
  return [state.view, state.range, state.sort, state.lang, state.cat, state.q, state.pageSize, state.page].join('|');
}
function restoreScroll(y) {
  const gen = ++listAnchorGen;
  const jump = () => window.scrollTo(0, y);
  requestAnimationFrame(() => requestAnimationFrame(jump));
  setTimeout(() => {
    if (gen !== listAnchorGen) return;
    if (Math.abs(window.scrollY - y) > 24) window.scrollTo(0, y);
  }, 400);
}
function setPage(n) {
  if (window.scrollY > 120) pgY[pgKey()] = Math.round(window.scrollY);
  const back = n < state.page; // 只有往回翻才恢复位置：往前走是读新内容，要从列表起点开始
  state.page = n;
  render();
  const want = pgY[pgKey()];
  if (back && typeof want === 'number' && want > 120) restoreScroll(want); else goList();
}
window.__pgY = pgY;
$('prev').onclick = () => setPage(state.page - 1);
$('next').onclick = () => setPage(state.page + 1);
if ($('pgJump')) {
  const goJump = () => {
    const total = Math.max(1, Math.ceil(visibleRepos().length / state.pageSize));
    const n = parseInt($('pgJump').value, 10);
    if (!isFinite(n)) { $('pgJump').value = String(state.page); return; }
    setPage(Math.min(total, Math.max(1, n)));
  };
  $('pgJump').addEventListener('change', goJump);
  $('pgJump').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); goJump(); }
  });
  let jumpTimer = 0;
  const stepBy = (d) => {
    const el = $('pgJump');
    if (!el) return;
    const max = Math.max(1, parseInt(el.max, 10) || 1);
    let cur = parseInt(el.value, 10);
    if (!isFinite(cur)) cur = state.page;
    el.value = String(Math.min(max, Math.max(1, cur + d)));
    if (jumpTimer) clearTimeout(jumpTimer);
    jumpTimer = setTimeout(() => { jumpTimer = 0; goJump(); }, 520);
  };
  const bindHold = (id, d) => {
    const btn = $(id);
    if (!btn || btn.__hold) return;
    btn.__hold = true;
    let t1 = 0, t2 = 0;
    const stop = () => { if (t1) clearTimeout(t1); if (t2) clearInterval(t2); t1 = t2 = 0; };
    const start = () => {
      stop();
      stepBy(d);
      t1 = setTimeout(() => { t2 = setInterval(() => stepBy(d), 90); }, 420);
    };
    btn.addEventListener('pointerdown', e => { if (e.button !== undefined && e.button !== 0) return; e.preventDefault(); start(); });
    ['pointerup', 'pointerleave', 'pointercancel', 'blur'].forEach(ev => btn.addEventListener(ev, stop));
    btn.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); stepBy(d); }
    });
  };
  bindHold('pgDec', -1);
  bindHold('pgInc', 1);
}
$('btnFavFilter').onclick = () => {
  state.favOnly = !state.favOnly;
  $('btnFavFilter').classList.toggle('on', state.favOnly);
  $('btnFavFilter').textContent = state.favOnly ? '★ 只看收藏（开）' : '☆ 只看收藏';
  $('btnFavFilter').setAttribute('aria-pressed', String(state.favOnly));
  state.page = 1;
  render();
};
$('btnRefresh').onclick = () => liveRefresh();
$('btnExport').onclick = exportCSV;
// 清空收藏：这是不可撤销的操作，所以既要点「确定」，也要留一条 60 秒的退路
let favUndoSnap = null;
let favUndoTimer = 0;
const FAV_UNDO_MS = 60000;
function favUndoPaint() {
  const b = $('btnFavUndo');
  if (!b) return;
  if (favUndoSnap) {
    b.hidden = false;
    b.textContent = '撤销清空（' + favUndoSnap.length + ' 个）';
  } else {
    b.hidden = true;
  }
}
function clearFavs() {
  const n = getFavs().size;
  if (!n) { setStatus('本地本来就没有收藏。', true); return; }
  if (!window.confirm('要清空本地 ' + n + ' 个收藏吗？清完 60 秒内还能点「撤销清空」拿回来（也可以先「导出备份」存一份）。')) return;
  favUndoSnap = favSnapshots();
  localStorage.removeItem(FAV_KEY);
  localStorage.removeItem(FAV_EXPORTED_KEY);
  localStorage.removeItem(FAV_EXPORTED_AT);
  render();
  favStatPaint();
  favUndoPaint();
  setStatus('已清空本地 ' + n + ' 个收藏（60 秒内可撤销）。');
  clearTimeout(favUndoTimer);
  favUndoTimer = setTimeout(function () { favUndoSnap = null; favUndoPaint(); }, FAV_UNDO_MS);
}
function favUndoDo() {
  if (!favUndoSnap) return;
  const list = favUndoSnap;
  favUndoSnap = null;
  clearTimeout(favUndoTimer);
  saveFavSnapshots(list);
  render();
  favStatPaint();
  favUndoPaint();
  setStatus('已恢复 ' + list.length + ' 个收藏。');
}
window.__favClear = clearFavs;
window.__favUndoDo = favUndoDo;

$('btnFavExport').onclick = exportFavs;
$('btnFavClear').onclick = clearFavs;
if ($('btnFavUndo')) $('btnFavUndo').onclick = favUndoDo;
favStatPaint();
$('btnFavImport').onclick = importFavs;

// ---- 本地数据一览（设置面板）----
const LD_NAMES = {
  'ghrank:favs': '收藏的项目',
  'ghrank:library:v4': '文章与导航资料库',
  'ghrank:nav-favs': '常用导航站点',
  'ghrank:nav-recent': '最近使用的导航站点',
  'ghrank:blocked': '屏蔽的项目',
  'ghrank:token': 'GitHub Token',
  'ghrank:dens': '列表密度',
  'ghrank:lang': '描述语言',
  'ghrank:theme': '站点主题',
  'ghrank-theme': '站点主题（问答页）',
  'ghrank-reader-font': '阅读字号',
  'ghrank-nav-open': '导航展开的分组',
  'ghrank-nav-closed': '导航收起的分组',
  'ghrank:favs-exported': '导出提醒',
  'ghrank:favs-exported-at': '导出提醒时间',
};
function ldLabel(k) {
  if (LD_NAMES[k]) return LD_NAMES[k];
  if (k.indexOf('ghrank:cache:') === 0) return '榜单缓存';
  if (k.indexOf('ghrank:snap:') === 0) return '趋势快照';
  return '其他本地数据';
}
function localDataRows() {
  const out = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || k.indexOf('ghrank') !== 0) continue;
      const v = localStorage.getItem(k) || '';
      out.push({ k: k, label: ldLabel(k), bytes: (k + v).length * 2 });
    }
  } catch (e) {}
  out.sort(function (a, b) { return b.bytes - a.bytes; });
  return out;
}
function ldFmt(bytes) { return bytes < 1024 ? bytes + ' B' : (Math.round(bytes / 102.4) / 10) + ' KB'; }
function localPaint() {
  const box = $('localBox'); if (!box) return;
  const rows = localDataRows();
  const total = rows.reduce(function (s, r) { return s + r.bytes; }, 0);
  if ($('localCount')) $('localCount').textContent = String(rows.length);
  if ($('localSum')) $('localSum').textContent = rows.length ? ('本地存了 ' + rows.length + ' 项，共 ' + ldFmt(total) + '。') : '本地没有存任何东西。';
  if (!rows.length) { box.innerHTML = '<p class="local-empty">没有需要清理的数据。</p>'; return; }
  box.innerHTML = rows.map(function (r) {
    return '<div class="local-row"><span class="local-name" title="' + r.k + '">' + r.label + '</span>' +
      '<span class="local-size">' + ldFmt(r.bytes) + '</span>' +
      '<button class="btn ghost" type="button" data-ldel="' + r.k + '">清除</button></div>';
  }).join('');
}
function localDel(k) {
  try { localStorage.removeItem(k); } catch (e) {}
  localPaint();
  const msg = $('localMsg');
  if (msg) msg.textContent = '已清除「' + ldLabel(k) + '」，刷新页面后完全生效。';
}
function localClearAll() {
  const rows = localDataRows();
  if (!rows.length) return;
  if (!window.confirm('要清除全部 ' + rows.length + ' 项本地数据吗？收藏、屏蔽、主题、字号都会恢复默认，且不能撤销。')) return;
  try { rows.forEach(function (r) { localStorage.removeItem(r.k); }); } catch (e) {}
  location.reload();
}
if ($('localBox')) {
  $('localBox').addEventListener('click', function (e) {
    const b = e.target.closest && e.target.closest('[data-ldel]');
    if (!b) return;
    localDel(b.getAttribute('data-ldel'));
  });
}
if ($('localClear')) $('localClear').addEventListener('click', localClearAll);
if ($('readingClear')) $('readingClear').addEventListener('click', function () {
  const lib = window.GhrankLibrary ? window.GhrankLibrary.read() : readLibrary();
  const readingCount = Object.keys(lib.reading || {}).length;
  const laterCount = Array.isArray(lib.articles) ? lib.articles.length : 0;
  if (!readingCount) {
    const msg = $('readingMsg');
    if (msg) msg.textContent = '没有阅读进度可清；稍后阅读保留 ' + laterCount + ' 篇。';
    return;
  }
  if (!window.confirm('要清空 ' + readingCount + ' 篇的阅读位置和已读状态吗？稍后阅读会保留。')) return;
  if (window.GhrankLibrary && window.GhrankLibrary.clearProgress) {
    window.GhrankLibrary.clearProgress();
  } else {
    clearArticleReading();
  }
  localPaint();
  const msg = $('readingMsg');
  if (msg) msg.textContent = '已清空 ' + readingCount + ' 篇阅读进度；稍后阅读仍保留 ' + laterCount + ' 篇。';
});
if ($('btnSettings')) $('btnSettings').addEventListener('click', function () { setTimeout(localPaint, 0); });
if ($('btnSettings')) $('btnSettings').addEventListener('click', function () { setTimeout(blkPaint, 0); });
if ($('blkBox')) $('blkBox').addEventListener('click', function (ev) {
  var b = ev.target.closest('[data-blkunblock]');
  if (!b) return;
  unblockOne(b.getAttribute("data-blkunblock"));
});
blkPaint();
window.__blkPaint = blkPaint;
localPaint();
window.__localPaint = localPaint;

hooks.onLangPick = lang => { state.lang = lang; $('lang').value = lang; state.page = 1; syncHash(); load(); };
hooks.onLangClear = () => { state.lang = ''; $('lang').value = ''; state.page = 1; syncHash(); load(); };
hooks.onFavChanged = render;

// 关闭或刷新页面时，如果收藏有改动还没导出，提醒用户先导出（浏览器只允许显示它自己的通用提示文字）
window.addEventListener('beforeunload', e => {
  if (favsUnsaved()) { e.preventDefault(); e.returnValue = ''; }
});

// ---------- 启动 ----------
initDrawer();
initFavsKeys();
readHash();
setRange(state.range);
document.querySelectorAll('#views .btn').forEach(b => {
  const on = b.dataset.view === state.view;
  b.classList.toggle('on', on);
  b.setAttribute('aria-pressed', String(on));
});
if (document.getElementById('btnFavFilter')) document.getElementById('btnFavFilter').setAttribute('aria-pressed', String(state.favOnly));
$('lang').value = state.lang;
if ($('q') && state.q) $('q').value = state.q;   // ?q= 分享/刷新时把关键词填回搜索框
$('sort').value = state.sort;
if ($('pageSize')) $('pageSize').value = String(state.pageSize);
markCat();
paintTopic();
toggleRepoOnly();
syncHash();
load();

// PWA：仅在 http(s) 下注册（file:// 不支持 service worker）
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => { /* 注册失败不影响使用 */ });
}

// 视图密度按钮（三档，只存本机）
document.querySelectorAll('.dens-b').forEach(function (x) {
  x.addEventListener("click", function () { densSet(x.getAttribute("data-dens")); });
});
try { state.density = densLoad(); } catch (e) {}
densApply();

})();
