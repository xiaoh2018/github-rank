// 把 data/ 下由 Action 生成的文件同步成远端最新（本地常年落后，rest-push 只推我自己改的文件）
import fs from 'node:fs';

const REPO = 'xiaoh2018/github-rank';
const BRANCH = 'main';
const FILES = [
  'data/repos.js', 'data/repos-meta.js', 'data/repos-week.js', 'data/repos-month.js',
  'data/repos-year.js', 'data/repos-total.js', 'data/repos-all.js',
  'data/desc-zh.json', 'data/readme-zh.json',
];

const meta = (txt) => {
  const m = String(txt).match(/generatedAt:\s*"([^"]+)"/);
  return m ? m[1] : '';
};
const bytes = (n) => (n >= 1024 ? (n / 1024).toFixed(1) + 'K' : n + 'B');

const GH = { accept: 'application/vnd.github+json', 'user-agent': 'sync-data' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// raw.githubusercontent 在某些网络下会被 reset/cut；退到 Git Data API（blobs 支持 >1MB，contents 不支持）
const rawOnce = async (f) => {
  const r = await fetch(`https://raw.githubusercontent.com/${REPO}/${BRANCH}/${f}?cb=${Date.now()}`, { cache: 'no-store' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.text();
};
let treeMap = null;
const apiText = async (f) => {
  if (!treeMap) {
    const t = await fetch(`https://api.github.com/repos/${REPO}/git/trees/${BRANCH}?recursive=1`, { headers: GH });
    if (!t.ok) throw new Error('tree HTTP ' + t.status);
    const j = await t.json();
    treeMap = new Map((j.tree || []).map((x) => [x.path, x.sha]));
  }
  const sha = treeMap.get(f);
  if (!sha) throw new Error('tree 里没有 ' + f);
  const b = await fetch(`https://api.github.com/repos/${REPO}/git/blobs/${sha}`, { headers: GH });
  if (!b.ok) throw new Error('blob HTTP ' + b.status);
  const bj = await b.json();
  return Buffer.from(String(bj.content || ''), 'base64').toString('utf8');
};
const readRemote = async (f) => {
  let err = null;
  for (let i = 0; i < 2; i++) {
    try { return await rawOnce(f); } catch (e) { err = e; await sleep(500); }
  }
  try {
    const text = await apiText(f);
    console.log('  （raw 不通，改走 Git Data API）', f);
    return text;
  } catch (e) {
    throw new Error(err.message + ' / api: ' + e.message);
  }
};

let changed = 0;
let failed = 0;
for (const f of FILES) {
  try {
    const text = await readRemote(f);
    if (!text || text.length < 32) { console.log('FAIL', f, '内容过短'); failed++; continue; }
    const old = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
    if (old === text) { console.log('same', f, bytes(text.length)); continue; }
    fs.writeFileSync(f, text, 'utf8');
    changed++;
    const a = meta(old);
    const b = meta(text);
    console.log('sync', f, bytes(old.length) + ' -> ' + bytes(text.length), a && b ? a + ' -> ' + b : '');
  } catch (e) {
    console.log('FAIL', f, e.message);
    failed++;
  }
}
console.log(`--- 同步完成：更新 ${changed} 个，失败 ${failed} 个`);
if (failed) process.exit(1);