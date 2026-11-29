#!/usr/bin/env node
// 把 awesome-selfhosted 清单解析成站内「自托管清单」数据（data/selfhost.json + data/selfhost.js）。
//
// 为什么自己解析、不直接调 freebie-radar 的接口：那是个要常驻 SQLite 的服务，
// 本站是纯静态 + 一个 Worker；清单本身是 MIT/CC-BY 的开源仓库，直接读 README 最稳。
//
// 干三件事：
//   1) 拉 README.md，按 `### 小节` 切，按 `- [名字](网址) - 描述` 收条目；
//   2) 从描述里挑出 `([Source Code](仓库地址))`、`([Demo](演示地址))`、`许可证`、`运行平台`；
//   3) 有 GitHub 仓库的批量查 star 与主语言（GraphQL，一次 80 个），写成一份静态数据。
//
// 用法：
//   node scripts/sync-selfhost.mjs            # 正常生成
//   node scripts/sync-selfhost.mjs --no-stars # 跳过 star 查询（离线/调试用）
//   node scripts/sync-selfhost.mjs --limit=50 # 只处理前 50 条（调试用）
// 注意：写文件用 UTF-8、LF；本文件被门禁 check-selfhost 读取，键名不要随意改。

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const README = 'https://raw.githubusercontent.com/awesome-selfhosted/awesome-selfhosted/HEAD/README.md';
const SOURCE_REPO = 'https://github.com/awesome-selfhosted/awesome-selfhosted';
const OUT_JSON = path.join(ROOT, 'data', 'selfhost.json');
const OUT_JS = path.join(ROOT, 'data', 'selfhost.js');

const args = process.argv.slice(2);
const noStars = args.includes('--no-stars');
const limitArg = args.find((a) => a.startsWith('--limit='));
const LIMIT = limitArg ? Math.max(1, parseInt(limitArg.split('=')[1], 10) || 0) : 0;

const PLATFORMS = new Set([
  'Docker', 'PHP', 'Nodejs', 'Node.js', 'Python', 'Go', 'Java', 'Ruby', 'Rust', 'C++', 'C#', '.NET',
  'K8S', 'Helm', 'IPFS', 'deb', 'Snap', 'Flatpak', 'Ruby on Rails', 'Django', 'Laravel', 'Shell',
  'Perl', 'Elixir', 'Scala', 'Erlang', 'Haskell', 'Clojure', 'Swift', 'Kotlin', 'TypeScript',
]);
const LIC_RE = /^(?:A|L)?GPL(?:-\d\.\d)?|^MIT$|^Apache-\d\.\d$|^BSD(?:-\d-Clause)?$|^MPL-\d\.\d$|^ISC$|^Unlicense$|^CC0-1\.0$|^CC-BY-\d\.\d$|^EPL-\d\.\d$|^SSPL-\d\.\d$|^BSL-1\.0$|^Zlib$|^OFL-\d\.\d$|^WTFPL$|^EUPL-\d\.\d$/;
const TAG_RE = /`([^`\n]{1,32})`/g;

function cleanText(s) {
  return String(s || '')
    .replace(/\s*\(\[[^\]]*\]\([^)]*\)\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s*\/\s*$/, '');
}

/** "https://github.com/owner/name" / 带 /tree/... 尾巴的也认，返回 owner/name 或 null */
function ghRepoOf(url) {
  const m = /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/.exec(url || '');
  if (!m) return null;
  const owner = m[1];
  const name = m[2].replace(/\.git$/, '');
  if (!owner || !name || owner === 'marketplace' || owner === 'sponsors' || owner === 'features') return null;
  return owner + '/' + name;
}

function parse(readme) {
  const lines = readme.split(/\r?\n/);
  const items = [];
  let section = '';
  for (const line of lines) {
    const h = /^###\s+(.+?)\s*$/.exec(line);
    if (h) {
      const t = cleanText(h[1]);
      // 「Contents」「License」这类不是内容小节
      if (!/^(?:Contents|Table of Contents|License|Contributing|About)$/i.test(t)) section = t;
      continue;
    }
    if (/^##\s/.test(line)) {
      // 二级标题（List of Software / Contents）之后的小节名会在三级标题里重置，这里只清空
      section = '';
      continue;
    }
    const m = /^\s*[-*+]\s+\[(.+?)\]\((https?:\/\/[^)\s]+)\)\s*(?:[-–—:]\s*(.*))?$/.exec(line);
    if (!m) continue;
    const name = cleanText(m[1]);
    const site = m[2];
    const rest = m[3] || '';
    if (!name || !section) continue;
    if (/shields\.io|badge\.svg|img\.shields/.test(site)) continue;

    let repo = null;
    let demo = null;
    const linkRe = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;
    let lm;
    while ((lm = linkRe.exec(rest))) {
      const label = lm[1].toLowerCase();
      const href = lm[2];
      if (label.includes('source code') || label === 'source' || label === 'code') repo = ghRepoOf(href) || repo || href;
      else if (label.includes('demo') && !demo) demo = href;
    }
    if (!repo) repo = ghRepoOf(site);

    const licenses = [];
    const platforms = [];
    let tm;
    TAG_RE.lastIndex = 0;
    while ((tm = TAG_RE.exec(rest))) {
      const t = tm[1].trim();
      if (LIC_RE.test(t)) { if (!licenses.includes(t)) licenses.push(t); }
      else if (PLATFORMS.has(t)) { if (!platforms.includes(t)) platforms.push(t); }
    }

    // 描述里末尾那串反引号（MIT / Docker 之类）是许可证与平台标记，不进正文：
    // 以前整段塞进 desc，结果卡片上读成「…大语言模型。 MIT Docker/Python」。
    const descSrc = rest.replace(new RegExp(TAG_RE.source, 'g'), (mm, t) => {
      const k = String(t || '').trim();
      const parts = k.split(/\s*\/\s*/).filter(Boolean);
      const allPlat = parts.length > 1 && parts.every((p) => PLATFORMS.has(p));
      return (LIC_RE.test(k) || PLATFORMS.has(k) || allPlat) ? ' ' : mm;
    });

    items.push({
      n: name,
      d: cleanText(descSrc).slice(0, 200),
      u: site,
      demo,
      r: typeof repo === 'string' && repo.includes('/') ? repo : null,
      sec: section,
      lic: licenses.slice(0, 3),
      pf: platforms.slice(0, 3),
    });
  }
  return items;
}

function token() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN.trim();
  try {
    const out = execFileSync('git', ['credential', 'fill'], {
      input: 'protocol=https\nhost=github.com\n\n',
      encoding: 'utf8',
    });
    const line = out.split('\n').find((l) => l.startsWith('password='));
    return line ? line.slice('password='.length).trim() : '';
  } catch {
    return '';
  }
}

async function starsFor(repos, tok) {
  const map = new Map();
  if (!repos.length) return map;
  const chunks = [];
  for (let i = 0; i < repos.length; i += 80) chunks.push(repos.slice(i, i + 80));
  for (const [ci, chunk] of chunks.entries()) {
    const parts = chunk.map((full, i) => {
      const [owner, name] = full.split('/');
      return `r${i}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { stargazerCount primaryLanguage { name } }`;
    });
    const body = JSON.stringify({ query: 'query {\n' + parts.join('\n') + '\n}' });
    let json;
    try {
      const r = await fetch('https://api.github.com/graphql', {
        method: 'POST',
        headers: { authorization: 'bearer ' + tok, 'user-agent': 'ghrank-sync', 'content-type': 'application/json' },
        body,
      });
      json = await r.json();
      if (!r.ok && !json) throw new Error('HTTP ' + r.status);
    } catch (e) {
      console.warn('  ! star 查询失败（第 ' + (ci + 1) + ' 批）：' + e.message);
      continue;
    }
    const data = (json && json.data) || {};
    chunk.forEach((full, i) => {
      const node = data['r' + i];
      if (!node) return;
      map.set(full, {
        s: typeof node.stargazerCount === 'number' ? node.stargazerCount : null,
        l: (node.primaryLanguage && node.primaryLanguage.name) || '',
      });
    });
    if ((json.errors || []).length && ci === 0) console.warn('  ! 部分仓库查不到：' + json.errors.length + ' 条错误');
    process.stdout.write('  · 星标 ' + Math.min((ci + 1) * 80, repos.length) + '/' + repos.length + '\r');
  }
  process.stdout.write('\n');
  return map;
}

const res = await fetch(README, { headers: { 'user-agent': 'ghrank-sync', accept: 'text/plain' } });
if (!res.ok) {
  console.error('读 README 失败：HTTP ' + res.status);
  process.exit(1);
}
const readme = await res.text();
let items = parse(readme);
if (LIMIT) items = items.slice(0, LIMIT);
console.log('解析条目：' + items.length + '，其中带仓库的：' + items.filter((x) => x.r).length);

// 同一仓库可能被两条引用（比如同一个项目在「Analytics」「Monitoring」都出现），保留第一条
const seen = new Set();
items = items.filter((x) => {
  if (!x.r) return true;
  const k = x.r.toLowerCase();
  if (seen.has(k)) return false;
  seen.add(k);
  return true;
});

if (!noStars) {
  const tok = token();
  const gh = items.map((x) => x.r).filter((r) => r && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(r));
  if (!tok) console.warn('没有 GitHub token，跳过 star 查询（数据里 s 会是 null）');
  else {
    const info = await starsFor([...new Set(gh)], tok);
    for (const it of items) {
      if (!it.r) continue;
      const hit = info.get(it.r);
      if (hit) { it.s = hit.s; if (hit.l) it.l = hit.l; }
    }
    console.log('查到星标：' + info.size + '/' + new Set(gh).size);
  }
}

for (const it of items) {
  if (it.s === undefined) it.s = null;
  if (!it.demo) delete it.demo;
  if (!it.r) delete it.r;
  if (!it.l) delete it.l;
  if (!it.lic.length) delete it.lic;
  if (!it.pf.length) delete it.pf;
}

const sections = [];
for (const it of items) {
  let s = sections.find((x) => x.n === it.sec);
  if (!s) { s = { n: it.sec, c: 0 }; sections.push(s); }
  s.c += 1;
}

items.sort((a, b) => (b.s || -1) - (a.s || -1) || a.n.localeCompare(b.n, 'zh'));

const payload = {
  updated: new Date().toISOString(),
  source: { name: 'awesome-selfhosted', url: SOURCE_REPO, license: 'CC-BY-SA-3.0' },
  count: items.length,
  withRepo: items.filter((x) => x.r).length,
  sections,
  items,
};

fs.writeFileSync(OUT_JSON, JSON.stringify(payload) + '\n', 'utf8');
fs.writeFileSync(OUT_JS, 'window.__SELFHOST__ = ' + JSON.stringify(payload) + ';\n', 'utf8');
const kb = (n) => Math.round(n / 1024) + 'KB';
console.log('写出 data/selfhost.json ' + kb(Buffer.byteLength(fs.readFileSync(OUT_JSON))) + ' / data/selfhost.js ' + kb(Buffer.byteLength(fs.readFileSync(OUT_JS))));
console.log('小节 ' + sections.length + ' 个，条目 ' + items.length + ' 条');
