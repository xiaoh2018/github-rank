// 一条命令跑全部门禁。
// 用法：
//   node scripts/check-all.mjs                 # 跑本地全部（跳过 check-live，它要线上已部署）
//   node scripts/check-all.mjs --live          # 连 check-live 一起跑
//   node scripts/check-all.mjs --only=check-lang,check-worker
//   node scripts/check-all.mjs --skip=check-a11y --quiet
//   node scripts/check-all.mjs --json=docs/tmp-check-all.json
// 退出码：0 全绿 / 1 有失败 / 2 参数或环境错误
//
// ⚠ data/ 有未提交的改动时默认模式会拒绝运行：下面 resetData() 会在每个门禁前后执行
//   git checkout -- data/，那些改动会被直接删掉（2026-12-04 重建上下文时确认过这个风险）。
//   确实要在有改动的情况下跑，加 --no-reset（门禁之间不再还原 data/，可能互相污染），
//   或者先把改动提交 / 备份。
import { spawn, spawnSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);

const flag = (name) => args.includes('--' + name);
const value = (name, def) => {
  const hit = args.find((a) => a.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : def;
};
const NO_RESET = flag('no-reset');
const DIR = path.join(process.cwd(), 'scripts');

// 默认模式要动 data/ 之前先问一句：本地有没有还没提交的内容在那里。
// 只看「会被 checkout 抹掉」的那部分：已修改但未暂存、已暂存、合并冲突中的已跟踪文件。
// 未跟踪的新文件不受 git checkout 影响，不算在内。
// 这一段必须在下面「清理残留 headless chrome」之前：否则检查没过、脚本退出了，
// 却已经把别人正在用的浏览器关掉。
function dirtyDataFiles() {
  const r = spawnSync('git', ['status', '--porcelain', '--', 'data/'], { cwd: process.cwd(), encoding: 'utf8' });
  if (r.status !== 0) return null;
  const out = String(r.stdout || '');
  if (!out.trim()) return [];
  const files = [];
  for (const line of out.split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (line.slice(0, 2) === '??') continue;
    files.push(line.slice(3).replace(/^"|"$/g, ''));
  }
  return files;
}

if (!fs.existsSync(path.join(DIR, 'check-all.mjs'))) {
  console.error('找不到 scripts/ 目录，请在项目根目录运行');
  process.exit(2);
}

if (!NO_RESET) {
  const dirty = dirtyDataFiles();
  if (dirty === null) {
    console.error('无法确认 data/ 的状态（git status 失败），为避免误删改动，已停止。');
    console.error('确认 data/ 干净后重试，或加 --no-reset 跳过还原。');
    process.exit(2);
  }
  if (dirty.length) {
    console.error('data/ 里有 ' + dirty.length + ' 个未提交的改动，默认模式会在每个门禁前后用 git checkout 还原 data/，这些改动会被删除。');
    for (const f of dirty.slice(0, 12)) console.error('  ' + f);
    if (dirty.length > 12) console.error('  … 还有 ' + (dirty.length - 12) + ' 个');
    console.error('');
    console.error('处理方式（三选一）：');
    console.error('  1. 先提交或备份这些改动，再重新运行');
    console.error('  2. 加 --no-reset 运行：不还原 data/，但门禁之间可能互相污染');
    console.error('  3. 确认不要这些改动：git checkout -- data/ 之后再运行');
    process.exit(2);
  }
}

// 清理残留的 headless chrome。失败时抛出，由调用方决定是否提示。
function killHeadlessChromeOrThrow() {
  if (process.platform !== 'win32') return;
  // 命令用 -EncodedCommand 传递：里面带有引号和 $_，拼进 -Command "…" 时转义很容易出错。
  // 原来的写法把内层引号转成 \"，PowerShell 并不认这种转义，这一步其实一直在静默失败。
  const ps = [
    "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\"",
    "| Where-Object { $_.CommandLine -like '*--headless=new*' }",
    '| ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } catch {} }',
  ].join(' ');
  execSync('powershell -NoProfile -EncodedCommand ' + Buffer.from(ps, 'utf16le').toString('base64'), { stdio: 'ignore', timeout: 20000 });
}

// 跑之前清掉残留的 headless chrome：各门禁自己 spawn 浏览器，异常退出会留下孤儿进程，
// 后面的门禁连不上调试端口就 exit 2（表现为「随机某个门禁红一次」，第 18 轮全量跑踩过）。
// --keep-chrome 可跳过。失败只提示，不中断。
if (process.platform === 'win32' && !args.includes('--keep-chrome')) {
  const warn = (e) => console.log('（清理残留 headless chrome 失败，忽略：' + (e && e.message ? e.message : e) + '）');
  try {
    killHeadlessChromeOrThrow();
  } catch (e) {
    warn(e);
  }
}

const TIMEOUT = Number(value('timeout', '300')) * 1000;
const INCLUDE_LIVE = flag('live');
const QUIET = flag('quiet');
const ONLY = String(value('only', '')).split(',').map((s) => s.trim()).filter(Boolean);
const SKIP = String(value('skip', '')).split(',').map((s) => s.trim()).filter(Boolean);
const JSON_OUT = value('json', '');

const all = fs
  .readdirSync(DIR)
  .filter((f) => /^check-.+\.mjs$/.test(f))
  .filter((f) => !f.startsWith('check-all'))
  .sort();

let picked = all;
if (ONLY.length) picked = all.filter((f) => ONLY.some((o) => f === o || f === o + '.mjs'));
if (SKIP.length) picked = picked.filter((f) => !SKIP.some((s) => f === s || f === s + '.mjs'));
if (!INCLUDE_LIVE && !ONLY.includes('check-live.mjs')) picked = picked.filter((f) => f !== 'check-live.mjs');

if (!picked.length) {
  console.error('没有选中任何门禁：检查 --only / --skip 的写法（名字是 check-xxx.mjs）');
  process.exit(2);
}

// 选中的门禁里绝大多数要连本地预览（npm run dev）。预览没开时它们会全部失败，
// 报错五花八门（「页面没加载出来」「后台面板数量为 0」……），很容易被当成大面积回归。
// 所以开跑之前先探测一次：需要预览而预览不在，就直接停下并说明原因。
// 只看脚本里有没有出现本地预览地址，不维护名单，免得新增门禁后名单过期。
const needsPreview = picked.some((file) => {
  try {
    return /127\.0\.0\.1:\d+|localhost:\d+/.test(fs.readFileSync(path.join(DIR, file), 'utf8'));
  } catch (e) {
    return false;
  }
});
if (needsPreview && !flag('skip-preview-check')) {
  let previewUp = false;
  try {
    const res = await fetch('http://127.0.0.1:8123/api/status', { signal: AbortSignal.timeout(2500) });
    previewUp = res.ok;
  } catch (e) {
    previewUp = false;
  }
  if (!previewUp) {
    console.error('本地预览没有在运行（http://127.0.0.1:8123 没有响应）。');
    console.error('选中的门禁里大多数需要连接它，现在运行只会全部失败。');
    console.error('');
    console.error('处理方式（二选一）：');
    console.error('  1. 先在另一个终端运行 npm run dev，等它启动后再运行本命令');
    console.error('  2. 加 --skip-preview-check 运行：只适合 --only 选中的门禁都不需要预览的情况');
    process.exit(2);
  }
}

function runOne(file) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [path.join('scripts', file)], {
      cwd: process.cwd(),
      env: { ...process.env, FORCE_COLOR: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const cap = (buf) => {
      out += buf.toString('utf8');
      if (out.length > 60000) out = out.slice(-40000);
    };
    child.stdout.on('data', cap);
    child.stderr.on('data', cap);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch {}
    }, TIMEOUT);
    child.on('close', (code) => {
      clearTimeout(timer);
      const lines = out.split(/\r?\n/).filter((l) => l.trim());
      resolve({
        file,
        code,
        timedOut,
        ms: Date.now() - started,
        tail: lines.slice(-6).join('\n'),
        last: lines.slice(-1)[0] || '',
      });
    });
  });
}

const results = [];
// 门禁之间没有隔离：谁写过 data/*.json 谁自己还原，漏一个就会污染后面所有门禁
// （第 17 轮全量跑出 6 个假红，全是这一条造成的）。每个门禁前后各重置一次，用 --no-reset 关掉。
function resetData(tag) {
  if (NO_RESET) return;
  const r = spawnSync('git', ['checkout', '--', 'data/'], { cwd: process.cwd(), encoding: 'utf8' });
  if (r.status !== 0) console.log('  ! 重置 data/ 失败（' + tag + '）：' + String(r.stderr || '').trim().slice(0, 120));
}
console.log('跑 ' + picked.length + ' 个门禁' + (INCLUDE_LIVE ? '（含线上 check-live）' : '') + '，单个超时 ' + TIMEOUT / 1000 + 's\n');
for (const file of picked) {
  resetData('before ' + file);
  process.stdout.write('  ' + file.replace(/\.mjs$/, '').padEnd(28));
  let r = await runOne(file);
  resetData('after ' + file);
  let ok = r.code === 0 && !r.timedOut;
  // 偶发竞态（孤儿 chrome 占端口 / 页面还没渲染完）不该判死：清一次再跑一遍
  if (!ok && !r.timedOut) {
    process.stdout.write('重试…  ');
    try { killHeadlessChromeOrThrow(); } catch (e) {}
    await new Promise((res) => setTimeout(res, 2500));
    const r2 = await runOne(file);
    resetData('retry ' + file);
    if (r2.code === 0 && !r2.timedOut) { r = { ...r2, retried: true }; ok = true; }
    else { r = r2; }
  }
  results.push(r);
  if (ok) {
    if (!QUIET) process.stdout.write('通过' + (r.retried ? '（重试 1 次）' : '  ') + (r.ms / 1000).toFixed(1) + 's\n');
    else process.stdout.write('ok\n');
  } else {
    process.stdout.write((r.timedOut ? '超时' : '失败') + '  ' + (r.ms / 1000).toFixed(1) + 's\n');
    if (r.tail) console.log(r.tail.split('\n').map((l) => '      ' + l).join('\n'));
  }
}

const failed = results.filter((r) => r.code !== 0 || r.timedOut);
const totalS = results.reduce((s, r) => s + r.ms, 0) / 1000;
console.log('\n' + '-'.repeat(60));
console.log(
  '共 ' + results.length + ' 个：通过 ' + (results.length - failed.length) + ' · 失败 ' + failed.length +
  ' · 用时 ' + totalS.toFixed(1) + 's'
);
if (failed.length) {
  console.log('\n失败清单：');
  for (const f of failed) console.log('  ✗ ' + f.file + (f.timedOut ? '（超时）' : '（exit ' + f.code + '）'));
}
if (JSON_OUT) {
  const payload = {
    at: new Date().toISOString(),
    cwd: process.cwd(),
    total: results.length,
    passed: results.length - failed.length,
    failed: failed.map((f) => ({ file: f.file, code: f.code, timedOut: f.timedOut, last: f.last })),
    seconds: Number(totalS.toFixed(1)),
    results: results.map((r) => ({ file: r.file, code: r.code, ms: r.ms, timedOut: r.timedOut, retried: !!r.retried, last: r.last })),
  };
  fs.writeFileSync(JSON_OUT, JSON.stringify(payload, null, 2), 'utf8');
  console.log('\n结果已写入 ' + JSON_OUT);
}
console.log(failed.length ? '\n有门禁没过。' : '\n全部通过。');
process.exit(failed.length ? 1 : 0);
