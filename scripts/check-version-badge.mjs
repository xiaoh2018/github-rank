// 页头版本徽标：每个页面都要有一个「不是链接」的版本号，让人一眼看出线上是哪一版
// 线上模式（PROBE_BASE）只比响应体里的徽标与 ASSET_V，不需要浏览器
import fs from 'node:fs';

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = !!process.env.PROBE_BASE;

let bad = 0;
const ok = (name, cond, extra) => {
  if (!cond) bad += 1;
  console.log((cond ? 'OK   ' : 'FAIL ') + name + (extra === undefined ? '' : '  → ' + extra));
};

const worker = fs.readFileSync('worker.js', 'utf8');
const verMatch = worker.match(/const ASSET_V = '(v\d+)';/);
const VER = verMatch ? verMatch[1] : '';
ok('worker.js 里有 ASSET_V', !!VER, VER);

const pages = ['index.html', 'articles.html', 'faq.html'];
const badgeRe = /<span class="sitever"[^>]*>(v\d+)<\/span>/;

for (const page of pages) {
  const html = fs.readFileSync(page, 'utf8');
  const m = html.match(badgeRe);
  ok('[' + page + '] 有版本徽标', !!m, m ? m[1] : '缺失');
  if (m) ok('[' + page + '] 徽标版本等于 ASSET_V', m[1] === VER, m[1] + ' vs ' + VER);
  // 徽标必须在前半页（页头附近），不能塞在页脚深处
  if (m) { const foot = html.indexOf('<footer'); ok('[' + page + '] 徽标在正文开头（不在页脚深处）', foot < 0 || html.indexOf(m[0]) < foot, 'pos ' + html.indexOf(m[0])); }
  // 不能是链接：徽标外面不能包 <a>，徽标内部也不能有 <a>
  const around = m ? html.slice(Math.max(0, html.indexOf(m[0]) - 120), html.indexOf(m[0])) : '';
  ok('[' + page + '] 徽标不是超链接', !!m && around.indexOf('<a ') < 0 && m[0].indexOf('<a') < 0, '');
  ok('[' + page + '] 有 .sitever 样式', html.indexOf('.sitever{') >= 0, '');
}

ok('Worker 会给徽标注入 ASSET_V', worker.indexOf('class="sitever"') >= 0 && worker.indexOf('versionAssets') >= 0, '');

// 线上/本地都拉一遍首页、文章、问答，确认服务端输出的是当前版本
const urls = ['/', '/articles', '/faq'];
for (const path of urls) {
  const res = await fetch(BASE + path, { headers: { 'cache-control': 'no-cache' } });
  const body = await res.text();
  const m = body.match(badgeRe);
  ok('[' + path + '] 响应里带徽标', !!m, m ? m[1] : '缺失');
  if (m) ok('[' + path + '] 服务端输出的版本是 ' + VER, m[1] === VER, m[1]);
}

if (REMOTE) ok('线上模式：不需要浏览器', true, '');

console.log(bad ? 'FAILED ' + bad : 'ALL OK');
process.exit(bad ? 1 : 0);
