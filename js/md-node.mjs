// Node 侧入口：浏览器仍然用 /js/md.js（经典脚本挂 window.KeeMd），
// 这里给 rust-anything / 基准脚本提供具名导出，方便 record/diff/gate。
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
globalThis.window = globalThis.window || {};
require('./md.js');

const KeeMd = globalThis.window.KeeMd;

export function render(md) {
  return KeeMd.render(md);
}
export function html2md(html) {
  return KeeMd.html2md(html);
}
export function esc(s) {
  return KeeMd.esc(s);
}
export function parse(text, fileName) {
  return KeeMd.parse(text, fileName);
}
