import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';

const backup = fs.readFileSync('data/articles.json', 'utf8');
function restore() { fs.writeFileSync('data/articles.json', backup, 'utf8'); }
// 本脚本自己启动的预览服务；复用已有预览时为 null
let started = null;

function restart() {
  try {
    const out = execSync('netstat -ano | findstr :8123', { encoding: 'utf8' });
    for (const line of out.split(/\r?\n/)) {
      const m = /LISTENING\s+(\d+)/.exec(line);
      if (m) { try { execSync('taskkill /F /PID ' + m[1] + ' >nul 2>nul'); } catch (e) {} }
    }
  } catch (e) {}
}

async function main() {
  // 8123 上已经有预览在跑就直接复用：不杀别人的进程，也不另起一个没人回收的预览。
  let srv = null;
  if (!(await portBusy())) {
    restart();
    srv = spawn(process.execPath, ['scripts/dev-server.mjs'], { stdio: 'ignore', detached: true });
    srv.unref();
    started = srv;
    for (let i = 0; i < 50 && !(await portBusy()); i++) await new Promise((r) => setTimeout(r, 100));
  }

  const base = 'http://127.0.0.1:8123';
  const pw = 'dev';
  const add = await fetch(base + '/api/articles', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: pw, action: 'add', article: { title: 'Blog Layout Test 2026', summary: '测试 slug 与解锁提示', body: '## 标题\n\n正文内容', slug: '', unlockHint: '加微信 flyfish2026 回复「密码」获取', locked: true, password: 'abcd1234' } }),
  }).then((r) => r.json());
  console.log('add:', JSON.stringify(add).slice(0, 300));
  const list = await fetch(base + '/api/articles').then((r) => r.json());
  const art = (list.articles || []).filter(function(a){return a.title==='Blog Layout Test 2026';})[0] || {};
  console.log('slug=', art && art.slug, 'hint=', art && art.unlockHint);

  const page = await fetch(base + '/articles/' + (art && art.slug || 'x'));
  const html = await page.text();
  console.log('page status', page.status, 'len', html.length, 'hasRoot', html.includes('id="reader"'));

  const sm = await fetch(base + '/sitemap.xml').then((r) => r.text());
  console.log('sitemap has slug url:', sm.includes('/articles/' + (art && art.slug) + '.html'));
  // 先停掉本脚本启动的预览服务，再还原文件。顺序反了的话，预览服务可能在本进程
  // 退出后仍完成一次写入，把测试数据重新写回 data/articles.json。
  await stopServer(srv);
  restore();
  console.log('restored data/articles.json');
  process.exit(0);
}

async function stopServer(child) {
  if (!child || !child.pid) return;
  try { process.kill(child.pid); } catch (e) {}
  // 等端口真正释放，确认没有尚未落盘的写入
  for (let i = 0; i < 40; i++) {
    if (!(await portBusy())) return;
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function portBusy() {
  try {
    const res = await fetch('http://127.0.0.1:8123/api/status', { signal: AbortSignal.timeout(800) });
    return res.ok;
  } catch (e) {
    return false;
  }
}

main().catch(async (e) => {
  await stopServer(started);
  restore();
  console.error(e);
  process.exit(1);
});
