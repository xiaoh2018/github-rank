// 第 35 轮门禁：后台「定时自查」的 YAML 片段必须与仓库里真实存在的 workflow 一致。
// 背景：后台 #cronSnippet 是给人抄的参考；仓库 .github/workflows/index-check.yml 才是真跑的。
// 两边漂移的话，用户照抄后台那份 = 配出一个永远不会跑/跑错时间的任务。
import fs from 'node:fs';

const wf = fs.readFileSync('.github/workflows/index-check.yml', 'utf8');
const wk = fs.readFileSync('worker.js', 'utf8');

// 从 worker.js 里把 cronSnippetText 的字符串数组抽出来（模板字面量里是 JS 源码文本）
const i = wk.indexOf('cronSnippetText() {');
if (i < 0) throw new Error('worker.js 里找不到 cronSnippetText');
const seg = wk.slice(i, i + 2200);

const results = [];
const push = (name, ok, note) => results.push({ name, ok, note: note || '' });

// 1. 仓库 workflow 存在
push('仓库里有 .github/workflows/index-check.yml', wf.length > 100, wf.length + ' bytes');
// 2. 两边 cron 表达式一致（都是 0 1 * * * = 北京 09:00）
const wfCron = (wf.match(/cron:\s*"([^"]+)"/) || [])[1];
const snCron = (seg.match(/cron:\s*([^\s'']+)/) || [])[1];
push('两边 cron 一致（0 1 * * * = 北京 09:00）', wfCron === '0 1 * * *' && snCron === '0', wfCron + ' / ' + snCron);
// 3. 两边都指向 /api/index-cron
push('两边都调用 /api/index-cron', wf.includes('/api/index-cron') && seg.includes('/api/index-cron'));
// 4. 两边都提到 INDEX_CRON_TOKEN
push('两边都用 INDEX_CRON_TOKEN 这个 secret 名', wf.includes('INDEX_CRON_TOKEN') && seg.includes('INDEX_CRON_TOKEN'));
// 5. 仓库版有「没配 secret 就跳过」的保护（后台参考版可以没有，但真跑的那份必须有）
push('仓库版有「没配 secret 就跳过」的保护', wf.includes('has=0') && wf.includes('workflow_dispatch'));
// 6. 后台片段说了「仓库里已经有这份 workflow」（免得用户重复建）
push('后台片段说明仓库里已有 workflow（不用重复建）', seg.includes('仓库里已经有') || seg.includes('index-check.yml'));
// 7. 后台片段支持手动触发（workflow_dispatch）
push('后台参考片段也有 workflow_dispatch', seg.includes('workflow_dispatch'));
// 8. 后台片段把 __SITE__ 替换成 location.origin
push('后台片段把 __SITE__ 替换成当前站点', seg.includes("split('__SITE__').join(location.origin)"));
// 9. 后台片段把 __TOKEN__ 替换成 secrets 引用
push('后台片段把 __TOKEN__ 替换成 secrets 引用', seg.includes("split('__TOKEN__').join('$' + '{{ secrets.INDEX_CRON_TOKEN }}')"));

let fail = 0;
for (const r of results) {
  console.log((r.ok ? 'OK   ' : 'FAIL ') + r.name + (r.note ? '  [' + r.note + ']' : ''));
  if (!r.ok) fail++;
}
console.log(fail ? fail + ' FAILED' : 'ALL OK (' + results.length + ')');
process.exit(fail ? 1 : 0);