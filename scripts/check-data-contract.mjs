// 数据契约门禁：榜单数据文件的字段形状、时间单位、排序与派生信息，一次性钉死。
// 背景：v357 的抽屉转圈就是「数据里时间从日期字符串变成 unix 秒、而且没有 url」，
// 但消费方没人检查，228 个门禁没一条碰得到。这条门禁专门盯这个契约。
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const rows = [];
const push = (name, ok, extra) => {
  rows.push({ name, ok: !!ok });
  console.log((ok ? 'OK   ' : 'FAIL ') + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : ''));
};
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const RANGES = ['week', 'month', 'year', 'total'];
const MIN_TS = Date.UTC(2008, 0, 1) / 1000;      // GitHub 上线那年
const MAX_TS = Date.now() / 1000 + 86400;        // 允许一天时差

const loaded = {};
const missing = [];
for (const r of RANGES) {
  const file = 'data/repos-' + r + '.js';
  if (!fs.existsSync(path.join(ROOT, file))) { missing.push(file); continue; }
  const win = {};
  try {
    new Function('window', read(file))(win);
    const bag = win.__GHRANK_RANGES__ || {};
    loaded[r] = bag[r] || (bag.week || null);
  } catch (e) {
    push(file + ' 能解析', false, e.message);
  }
}
push('四个时间窗的数据文件都存在', missing.length === 0, missing);

let current = null;
let maxStars = null;
for (const r of RANGES) {
  const d = loaded[r];
  if (!d) continue;
  current = d;
  const repos = d.repos || [];
  push(r + ' 有 repos 数组且非空', Array.isArray(repos) && repos.length > 0, repos.length);

  const badName = repos.filter((x) => typeof x.name !== 'string' || x.name.indexOf('/') < 0);
  push(r + ' 每条都有 owner/repo 形式的 name', badName.length === 0, badName.slice(0, 2).map((x) => x.name));

  const badStars = repos.filter((x) => typeof x.stars !== 'number' || !isFinite(x.stars) || x.stars < 0);
  push(r + ' stars 是数字', badStars.length === 0, badStars.slice(0, 2).map((x) => x.name));

  const badTime = [];
  for (const x of repos) {
    for (const k of ['created', 'updated', 'pushed']) {
      if (x[k] === undefined || x[k] === null || x[k] === '') continue;
      const n = Number(x[k]);
      if (typeof x[k] !== 'number' || !isFinite(n) || n < MIN_TS || n > MAX_TS) { badTime.push({ name: x.name, k, v: x[k] }); break; }
    }
    if (badTime.length >= 2) break;
  }
  push(r + ' 时间是 unix 秒且落在合理区间', badTime.length === 0, badTime);

  const badUrl = repos.filter((x) => x.url !== undefined && !/^https:\/\/github\.com\//.test(String(x.url)));
  push(r + ' 万一带 url 也是 github 绝对地址', badUrl.length === 0, badUrl.slice(0, 2).map((x) => x.url));

  const sorted = repos.every((x, i) => i === 0 || repos[i - 1].stars >= x.stars);
  push(r + ' 按星标降序', sorted, '');
  if (maxStars === null) maxStars = repos[0] ? repos[0].stars : 0;
}

// meta 里的 counts 要与实际条数一致
try {
  const win = {};
  new Function('window', read('data/repos-meta.js'))(win);
  const meta = (win.__GHRANK_META__ || win.__GHRANK__ || {});
  const counts = meta.counts || {};
  const okCounts = RANGES.every((r) => !loaded[r] || !loaded[r].repos || counts[r] === loaded[r].repos.length);
  push('repos-meta 的 counts 与各文件条数一致', okCounts, counts);
  push('repos-meta 带 generatedAt', !!meta.generatedAt, meta.generatedAt);
} catch (e) {
  push('repos-meta.js 能解析', false, e.message);
}

// 消费方：归一化必须发生在入口，且旧写法不许回来
const bundle = read('js/bundle.js');
push('bundle.js 定义了 normalizeRepo', /function\s+normalizeRepo\s*\(/.test(bundle));
push('榜单入口统一走 normalizeRepo', /\.map\(\s*normalizeRepo\s*\)/.test(bundle));
push('抽屉标题用 repoUrl', /getElementById\('drawerTitle'\)[\s\S]{0,60}href\s*=\s*repoUrl\(/.test(bundle) || /drawerTitle[\s\S]{0,40}repoUrl\(/.test(bundle));
push('不再把时间当字符串切', bundle.indexOf("(r.created || '').slice") < 0 && bundle.indexOf('(r.created||\'\').slice') < 0);
push('活跃度用 tsMs', /activityScore[\s\S]{0,400}tsMs\(/.test(bundle));
push('按更新时间排序用 tsMs', /tsMs\(b\.updated\)\s*-\s*tsMs\(a\.updated\)/.test(bundle));

const bad = rows.filter((r) => !r.ok).length;
console.log('\n' + (bad ? 'FAILED ' + bad + '/' + rows.length : 'ALL OK (' + rows.length + ')') + '  data-contract');
process.exit(bad ? 1 : 0);