// 门禁：抓取脚本遇到 5xx / 网络错误要重试，而不是整轮放弃
// 背景：2026-12-01 02:06Z 的 Update data 因为 GitHub 搜索接口一次 502 Server Error 直接失败（998a0f3）
import fs from 'node:fs';

let bad = 0;
const push = (name, ok, extra) => { console.log((ok ? 'OK   ' : 'FAIL ') + name + (extra === undefined ? '' : '  → ' + extra)); if (!ok) bad++; };

const src = fs.readFileSync('scripts/fetch.js', 'utf8');

push('抓取脚本存在', src.length > 2000, src.length + ' 字符');
push('限制了最大重试次数', /const MAX_RETRY\s*=\s*([2-9]|\d{2,})/.test(src), (/const MAX_RETRY\s*=\s*(\S+)/.exec(src) || [])[1]);
push('5xx 也算可重试（不只是 403/429）', /status\s*>=\s*500/.test(src), '');
push('网络错误被 catch 住并重试', /catch\s*\(\s*e\s*\)\s*\{[\s\S]{0,160}netErr/.test(src), '');
push('5xx 用退避等待（不是死循环猛打）', /1500\s*\*\s*Math\.pow\(2,\s*attempt\)/.test(src), '');
push('限速仍走 retry-after / reset 的等待', /retryWaitMs\(/.test(src), '');
push('重试用尽后报错里带状态码与查询', /请求失败 HTTP \$\{status/.test(src) && /查询：\$\{q\}/.test(src), '');

console.log(bad ? '\nFAILED ' + bad + '/' + 7 : '\nALL OK (7)');
process.exit(bad ? 1 : 0);