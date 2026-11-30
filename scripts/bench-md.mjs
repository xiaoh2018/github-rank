// Markdown 渲染基准（JS 版）。用于 rust-anything profile / bench 的对照。
//   node scripts/bench-md.mjs            # 默认 160KB 文档跑 5 轮
//   node scripts/bench-md.mjs --kb=12    # 改文档大小
//   node scripts/bench-md.mjs --rust     # 顺便比 rust/js-rs（需先 build 出 pkg/）
//
// 注意：js/md.js 是挂在 window 上的老式脚本，必须给它 window 再用 require 加载；
// 用 new Function 加载会让 profiler 把时间算到基准脚本自己头上（94% 假热点）。
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createRequire } from 'node:module';

import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

const args = process.argv.slice(2);
const getArg = (name, dflt) => {
  const hit = args.find(a => a.startsWith('--' + name + '='));
  return hit ? hit.split('=')[1] : dflt;
};
const KB = Number(getArg('kb', 160));
const ROUNDS = Number(getArg('rounds', 5));
const WITH_RUST = args.includes('--rust');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
globalThis.window = globalThis.window || {};
require(path.join(root, 'js', 'md.js'));
// js/md.js 是经典脚本，只挂 window.KeeMd，不 module.exports
const KeeMd = globalThis.window.KeeMd;

// 一份像真实文章的 markdown：标题层级、列表、行内代码、引用、表格、代码块、链接、图片。
const BLOCK = `## 一节标题 {#sec}

这一段里有 **加粗**、*斜体*、\`inline code\` 与 [一个链接](https://example.com/x)。

- 列表项一：把 \`--foo=bar\` 传给脚本
- 列表项二：见 <https://example.com/doc>
  - 嵌套项，带 \`code\`

1. 第一步
2. 第二步

> 引用里也会有 \`代码\` 和 **强调**，还有一句很长很长的说明文字用来把行撑开。

| 名称 | 说明 | 数值 |
| --- | :-- | --: |
| alpha | 第一行 | 12 |
| beta | 第二行 | 34 |

\`\`\`js
const x = 1;
console.log(x + 2);
\`\`\`

![截图](./img/shot.png)

`;

function buildDoc(targetBytes) {
  let s = '# 基准文档\n\n';
  while (Buffer.byteLength(s, 'utf8') < targetBytes) s += BLOCK;
  return s;
}

function timeIt(label, fn, input) {
  // 预热一轮，避免首次编译/内联计入
  fn(input);
  const t0 = performance.now();
  for (let i = 0; i < ROUNDS; i++) fn(input);
  const ms = (performance.now() - t0) / ROUNDS;
  console.log(`${label.padEnd(16)} ${ms.toFixed(3)} ms/轮  (${(Buffer.byteLength(input) / 1024).toFixed(1)}KB)`);
  return ms;
}

const doc = buildDoc(KB * 1024);
console.log(`文档 ${(Buffer.byteLength(doc, 'utf8') / 1024).toFixed(1)}KB，轮数 ${ROUNDS}\n`);

const renderFn = (s) => KeeMd.render(s);
const tRender = timeIt('render (JS)', renderFn, doc);
const tHtml2md = timeIt('html2md (JS)', (s) => KeeMd.html2md(renderFn(s)), doc);

if (WITH_RUST) {
  const pkg = path.join(root, 'rust', 'js-rs', 'index.cjs');
  if (!fs.existsSync(pkg)) {
    console.log('\n[rust] 没有 rust/js-rs/index.cjs，先跑 rust-anything build rust/js-rs');
  } else {
    const rs = require(pkg);
    const tRenderRs = timeIt('render (rust)', (s) => rs.render(s), doc);
    const tHtml2mdRs = timeIt('html2md (rust)', (s) => rs.html2md(rs.render(s)), doc);
    const g = Math.pow((tRenderRs / tRender) * (tHtml2mdRs / tHtml2md), 0.5);
    console.log(`\nRust 耗时是 JS 的 ${g.toFixed(2)}×（<1 才是更快，现在${g < 1 ? '更快' : '更慢'}）`);
  }
}
