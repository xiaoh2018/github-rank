#!/usr/bin/env node
'use strict';
// 抓取 GitHub 榜单，写入 data/repos-meta.js（generatedAt + 开发者榜）和 data/repos-<range>.js
// （每个时间范围一个文件，页面按需加载），另外保留旧版合并文件 data/repos.js 做过渡兼容。
// 只用 Node 20 内置 fetch，无依赖。任何一步失败：非零退出，不写入任何文件。

const fs = require('fs');
const path = require('path');

const MIN_STARS = 50;
const PAGE_SIZE = 100;      // GitHub 单页上限
const PAGES_PER_SEG = 3;    // 每段最多翻 3 页
const MAX_KEEP = 500;       // 每个 range 最多保留条数
const MAX_RETRY = 3;        // 403/429 最多重试次数
const TOKEN = process.env.GITHUB_TOKEN || '';
const INTERVAL_MS = TOKEN ? 2200 : 6500; // 未登录每分钟 10 次；有 token 每分钟 30 次
// 简介翻译（MyMemory 免 Key 接口）：匿名每天 5000 字符；填了联系邮箱（TRANSLATE_EMAIL）后 50000 字符
const TRANSLATE_EMAIL = process.env.TRANSLATE_EMAIL || 'xiaoh2018@gmail.com';
const TRANSLATE_BUDGET = TRANSLATE_EMAIL ? 45000 : 4500; // 每次抓取最多翻译的字符数，留余量
const ZH_FILE = path.join(__dirname, '..', 'data', 'desc-zh.json');
const README_ZH_FILE = path.join(__dirname, '..', 'data', 'readme-zh.json');
const README_BUDGET = 15000;   // 每次抓取最多翻译的 README 字符数（和简介共用 MyMemory 每日额度，留余量）
const README_TOP = 40;         // 只预翻译星标最高的前 N 个仓库的 README

const OUT_DIR = path.join(__dirname, '..', 'data');
// 旧版合并文件 data/repos.js 已冻结（不再重写）：它只在「新 Worker 还没部署」的过渡期兜底，
// 每轮都重写它会让仓库每次提交多出 1.5MB，没必要。

// 星标分段（互不重叠，由高到低）。hi 缺省表示 '>lo'
const RANGES = {
  week:  { days: 7,   segs: [{ lo: 500 }, { lo: 200, hi: 500 }, { lo: 50, hi: 200 }] },
  month: { days: 30,  segs: [{ lo: 1000 }, { lo: 200, hi: 1000 }, { lo: 50, hi: 200 }] },
  year:  { days: 365, segs: [{ lo: 2000 }, { lo: 500, hi: 2000 }, { lo: 100, hi: 500 }, { lo: 50, hi: 100 }] },
  // 总榜：全站按星标降序，不分时间、不做星标分段，单查询深翻 10 页（GitHub 搜索上限 1000 条）
  total: { days: 0,   deep: 10, minStars: 1000 },
};

const sleep = ms => new Promise(r => setTimeout(r, ms));

function dateStr(days) {
  return new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
}

// 时间统一存成 epoch 秒：ISO 字符串每个 20 字节，500 条就是 30KB
function epoch(iso) {
  const t = Date.parse(iso || '');
  return isFinite(t) ? Math.floor(t / 1000) : null;
}

function segQuery(base, seg) {
  const stars = seg.hi ? `stars:${seg.lo}..${seg.hi}` : `stars:>${seg.lo}`;
  return base.replace('stars:>' + MIN_STARS, stars);
}

function trimRepo(r) {
  return {
    name: r.full_name,
    // url 不再落盘：前端用 https://github.com/ + name 拼，省 7% 体积
    desc: r.description || '',
    lang: r.language || '',
    stars: r.stargazers_count,
    forks: r.forks_count,
    issues: r.open_issues_count,
    updated: epoch(r.updated_at),
    pushed: epoch(r.pushed_at),
    created: epoch(r.created_at),
    license: (r.license && r.license.spdx_id) || '',
    topics: (r.topics || []).slice(0, 3),
    tcount: (r.topics || []).length,
  };
}

// 全局节流：两次 search 请求之间至少间隔 INTERVAL_MS
let lastAt = 0;
async function throttle() {
  const wait = lastAt + INTERVAL_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastAt = Date.now();
}

// 计算 403/429 后的等待毫秒数：优先 retry-after，其次 x-ratelimit-reset
function retryWaitMs(res) {
  const ra = res.headers.get('retry-after');
  if (ra && !isNaN(Number(ra))) return Number(ra) * 1000 + 1000;
  const reset = Number(res.headers.get('x-ratelimit-reset'));
  if (reset) return Math.max(reset * 1000 - Date.now(), 0) + 1000;
  return 60000;
}

async function ghSearch(kind, q, params) {
  const url = `https://api.github.com/search/${kind}?q=${encodeURIComponent(q)}&${params}`;
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'ghrank-fetch',
  };
  if (TOKEN) headers.Authorization = 'Bearer ' + TOKEN;

  for (let attempt = 0; ; attempt++) {
    await throttle();
    let res = null;
    let netErr = '';
    try {
      res = await fetch(url, { headers });
    } catch (e) {
      netErr = e && e.message ? e.message : String(e);
    }
    if (res && res.ok) return res.json();

    const status = res ? res.status : 0;
    const limited = status === 403 || status === 429;
    // 429/403 是限速，5xx 与网络错误是上游抖动：都重试，但等待策略不同
    if ((limited || status === 0 || status >= 500) && attempt < MAX_RETRY) {
      const wait = limited ? retryWaitMs(res) : Math.min(15000, 1500 * Math.pow(2, attempt));
      const why = limited ? '被限速' : status === 0 ? '网络错误' : '上游抖动';
      console.log(`  ${status ? 'HTTP ' + status : why} ${why}，等待 ${Math.ceil(wait / 1000)}s 后重试（第 ${attempt + 1}/${MAX_RETRY} 次）${netErr ? '：' + netErr.slice(0, 80) : ''}`);
      await sleep(wait);
      continue;
    }
    const body = res ? await res.text().catch(() => '') : netErr;
    throw new Error(`${kind} 请求失败 HTTP ${status || '网络'}（查询：${q}）：${String(body).slice(0, 200)}`);
  }
}

async function fetchSegment(base, seg, rangeName) {
  const q = segQuery(base, seg);
  const items = [];
  for (let page = 1; page <= PAGES_PER_SEG; page++) {
    const data = await ghSearch('repositories', q,
      `sort=stars&order=desc&per_page=${PAGE_SIZE}&page=${page}`);
    const got = data.items || [];
    items.push(...got);
    console.log(`  [${rangeName}] ${q} 第 ${page} 页取到 ${got.length} 条，段内累计 ${items.length}`);
    if (got.length < PAGE_SIZE) break; // 没取满 100 条，不再翻页
  }
  return items;
}

// 总榜用：单查询 + 深翻页。搜索结果按 star 降序，翻得越深名次越准
async function fetchDeep(cfg, name) {
  const min = cfg.minStars || 1000;
  const q = 'stars:>' + min;
  const pages = cfg.deep || 10;
  const map = new Map();
  for (let page = 1; page <= pages; page++) {
    const data = await ghSearch('repositories', q,
      `sort=stars&order=desc&per_page=${PAGE_SIZE}&page=${page}`);
    const got = data.items || [];
    for (const r of got) if (!map.has(r.full_name)) map.set(r.full_name, r);
    console.log(`  [${name}] ${q} 第 ${page} 页取到 ${got.length} 条，累计 ${map.size}`);
    if (got.length < PAGE_SIZE) break;
  }
  return [...map.values()]
    .sort((a, b) => b.stargazers_count - a.stargazers_count)
    .slice(0, MAX_KEEP)
    .map(trimRepo);
}

async function fetchRange(name, cfg) {
  if (cfg.deep) {
    const repos = await fetchDeep(cfg, name);
    console.log(`[range ${name}] 总榜完成，保留 ${repos.length} 条`);
    return { repos };
  }
  const base = 'stars:>' + MIN_STARS + (cfg.days ? ' created:>' + dateStr(cfg.days) : '');
  console.log(`[range ${name}] 基础查询：${base}`);
  const map = new Map();
  for (const seg of cfg.segs) {
    const items = await fetchSegment(base, seg, name);
    for (const r of items) if (!map.has(r.full_name)) map.set(r.full_name, r);
    console.log(`[range ${name}] 去重后累计 ${map.size} 条`);
  }
  const repos = [...map.values()]
    .sort((a, b) => b.stargazers_count - a.stargazers_count)
    .slice(0, MAX_KEEP)
    .map(trimRepo);
  console.log(`[range ${name}] 完成，保留 ${repos.length} 条`);
  return { repos };
}

async function fetchUsers(type) {
  const q = `type:${type} followers:>1000`;
  console.log(`[users ${type}] 查询：${q}`);
  const data = await ghSearch('users', q, 'sort=followers&order=desc&per_page=50&page=1');
  const list = (data.items || []).slice(0, 50).map(u => ({
    login: u.login,
    url: u.html_url,
    avatar: u.avatar_url,
    followers: typeof u.followers === 'number' ? u.followers : null,
  }));
  console.log(`[users ${type}] 完成，${list.length} 条`);
  return list;
}

// 序列化为 JS 对象字面量（键不加引号，值用 JSON 字符串形式，合法 JS）
function toJs(v) {
  // 紧凑输出：键不加引号、值用 JSON 形式、不加缩进换行。
  // 数据文件是给机器读的，缩进每条约占 110 字节（500 条 ≈ 55KB），换行还会让 gzip 变差。
  if (Array.isArray(v)) return '[' + v.map(toJs).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).map(k => k + ':' + toJs(v[k])).join(',') + '}';
  }
  return JSON.stringify(v);
}

function loadZhCache() {
  try { return JSON.parse(fs.readFileSync(ZH_FILE, 'utf8')); } catch (e) { return {}; }
}

async function translateOne(text) {
  const q = text.slice(0, 400);
  let url = 'https://api.mymemory.translated.net/get?q=' + encodeURIComponent(q) + '&langpair=en|zh-CN';
  if (TRANSLATE_EMAIL) url += '&de=' + encodeURIComponent(TRANSLATE_EMAIL);
  const res = await fetch(url, { headers: { 'User-Agent': 'ghrank-fetch' } });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const data = await res.json();
  const out = data.responseData && data.responseData.translatedText;
  if (data.responseStatus !== 200 || !out || /MYMEMORY WARNING|QUOTA/i.test(out)) {
    throw new Error('额度用完或翻译失败：' + (data.responseDetails || data.responseStatus));
  }
  return out;
}

// 只翻译还没有译文的简介；超出预算或出错就停止，没翻到的页面显示英文原文
async function translateDescs(repos) {
  const cache = loadZhCache();
  const todo = [...new Set(repos.map(r => r.desc).filter(d => d && !cache[d]))];
  let used = 0, done = 0;
  for (const d of todo) {
    if (used + d.length > TRANSLATE_BUDGET) break;
    try {
      cache[d] = await translateOne(d);
      used += d.length; done++;
      await sleep(300);
    } catch (e) {
      console.log('  简介翻译停止：' + e.message);
      break;
    }
  }
  console.log(`简介翻译：新增 ${done} 条，用了 ${used} 字符，剩余待翻译 ${todo.length - done} 条`);
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(ZH_FILE, JSON.stringify(cache, null, 1), 'utf8');
  return cache;
}

// 和 worker.js 的切分规则一致：代码块、表格、图片、HTML 原样保留，普通段落每段最多 300 字符
function splitMd(md) {
  const out = [];
  for (const b of md.replace(/\r/g, '').split(/\n\s*\n/)) {
    const t = b.trim();
    if (!t) continue;
    if (t.includes('```') || /^(\||<|!\[|\[!\[)/.test(t)) { out.push({ raw: true, text: t }); continue; }
    for (let i = 0; i < t.length; i += 300) out.push({ raw: false, text: t.slice(i, i + 300) });
  }
  return out;
}

// 批量预翻译 README（只翻前 README_TOP 个高星仓库，已有完整译文的跳过；额度用完立即停止）
async function translateReadmes(repos) {
  let map = {};
  try { map = JSON.parse(fs.readFileSync(README_ZH_FILE, 'utf8')); } catch (e) { map = {}; }
  const top = [...new Map(repos.map(r => [r.name, r])).values()]
    .sort((a, b) => b.stars - a.stars).slice(0, README_TOP);
  const hdr = { Accept: 'application/vnd.github.raw', 'User-Agent': 'ghrank-fetch' };
  if (TOKEN) hdr.Authorization = 'Bearer ' + TOKEN;
  let used = 0, stored = 0, stop = false;
  for (const r of top) {
    if (stop) break;
    if (map[r.name] && !map[r.name].partial) continue;
    if (used >= README_BUDGET) break;
    try {
      const res = await fetch('https://api.github.com/repos/' + r.name + '/readme', { headers: hdr });
      if (!res.ok) continue;
      const parts = splitMd((await res.text()).slice(0, 12000)).slice(0, 30);
      const out = [];
      let partial = false, okCount = 0;
      for (const p of parts) {
        if (p.raw) { out.push(p.text); continue; }
        if (stop || used + p.text.length > README_BUDGET) { out.push(p.text); partial = true; continue; }
        try {
          out.push(await translateOne(p.text));
          used += p.text.length; okCount++;
          await sleep(300);
        } catch (e) {
          out.push(p.text); partial = true; stop = true;
          console.log('  README 翻译停止：' + e.message);
        }
      }
      if (okCount > 0) {
        map[r.name] = { partial: partial, text: out.join('\n\n') };
        stored++;
      }
    } catch (e) {
      console.log('  README 读取失败（' + r.name + '）：' + e.message);
    }
  }
  console.log(`README 翻译：更新 ${stored} 个，用了 ${used} 字符`);
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(README_ZH_FILE, JSON.stringify(map, null, 1), 'utf8');
}

async function main() {
  console.log(`GitHub Token：${TOKEN ? '已设置（请求间隔 2200ms）' : '未设置（请求间隔 6500ms）'}`);
  const ranges = {};
  for (const name of Object.keys(RANGES)) {
    ranges[name] = await fetchRange(name, RANGES[name]);
  }
  const users = {
    devs: await fetchUsers('user'),
    orgs: await fetchUsers('org'),
  };

  const allRepos = Object.values(ranges).flatMap(x => x.repos);
  const zh = await translateDescs(allRepos);
  allRepos.forEach(r => { r.desc_zh = zh[r.desc] || ''; });
  await translateReadmes(allRepos);

  const generatedAt = new Date().toISOString();
  const counts = {};
  for (const name of Object.keys(ranges)) counts[name] = (ranges[name].repos || []).length;

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const writeAtomic = (file, text) => {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
  };

  // 1) meta：generatedAt + 开发者/组织榜。很小，页面首屏先拿它
  const meta =
    `window.__GHRANK_META__ = {\n` +
    `  generatedAt: ${JSON.stringify(generatedAt)},\n` +
    `  counts: ${JSON.stringify(counts)},\n` +
    `  users: ${toJs(users, '  ')}\n` +
    `};\n`;
  writeAtomic(path.join(OUT_DIR, 'repos-meta.js'), meta);

  // 2) 每个时间范围一个文件：页面只下载当前 range，首屏数据量从约 400KB 降到约 100KB
  for (const name of Object.keys(ranges)) {
    const body =
      `window.__GHRANK_RANGES__ = window.__GHRANK_RANGES__ || {};\n` +
      `window.__GHRANK_RANGES__[${JSON.stringify(name)}] = {\n` +
      `  range: ${JSON.stringify(name)},\n` +
      `  repos: ${toJs(ranges[name].repos, '  ')}\n` +
      `};\n`;
    writeAtomic(path.join(OUT_DIR, 'repos-' + name + '.js'), body);
    // /api/rank 用：同一份数据再落一份纯 JSON，Worker 里只做 JSON.parse（不 eval 任何东西）
    writeAtomic(
      path.join(OUT_DIR, 'repos-' + name + '.json'),
      JSON.stringify({ range: name, generatedAt: generatedAt, repos: ranges[name].repos })
    );
  }

  // 旧版合并文件 data/repos.js 不再生成（见文件顶部说明）：过渡期兜底用它，之后可直接删。

  console.log(
    `已写入 repos-meta.js + ${Object.keys(ranges).length} 个分范围文件（generatedAt ${generatedAt}）`
  );
  console.log('各范围条数：' + JSON.stringify(counts));
}

main().catch(err => {
  console.error('抓取失败，未写入 data/repos.js，保留旧文件：', err && err.message ? err.message : err);
  process.exitCode = 1;
});
