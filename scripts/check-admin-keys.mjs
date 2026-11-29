// 后台文章编辑器：Ctrl/⌘ + S 保存
// 用 Fetch 拦截 /api/articles，不会真的写数据。
import { openCdp } from './lib/cdp.mjs';

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = BASE.includes('github.661026.xyz');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
let bad = 0;
function push(name, ok, detail) {
  results.push({ name, ok, detail });
  if (!ok) bad++;
  console.log((ok ? 'OK    ' : 'FAIL  ') + name + (detail ? '  [' + detail + ']' : ''));
}

if (REMOTE) {
  const html = await (await fetch(BASE + '/admin?v=' + Date.now())).text();
  push('线上后台有保存快捷键提示', html.indexOf('kb-hint') >= 0 && html.indexOf('Ctrl/⌘ + S') >= 0, '');
  push('线上后台有 Ctrl+S 处理逻辑', html.indexOf("toLowerCase() !== 's'") >= 0, '');
  console.log('\n' + (bad === 0 ? 'ALL OK' : 'FAILED ' + bad) + ' (' + results.length + ')');
  process.exit(bad === 0 ? 0 : 1);
}

const bodies = [];
const cdp = await openCdp({
  width: 1440,
  height: 900,
  onEvent: (m) => {
    if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = m.params;
    if (request.method === 'POST' && request.url.indexOf('/api/articles') >= 0) {
      bodies.push({ method: request.method, postData: request.postData || '' });
      cdp
        .send('Fetch.fulfillRequest', {
          requestId,
          responseCode: 200,
          responseHeaders: [
            { name: 'content-type', value: 'application/json' },
            { name: 'cache-control', value: 'no-store' },
          ],
          body: Buffer.from(JSON.stringify({ ok: true, article: { id: 'kbd-test', slug: 'kbd-test' } })).toString('base64'),
        })
        .catch(() => {});
      return;
    }
    cdp.send('Fetch.continueRequest', { requestId }).catch(() => {});
  },
});

const js = (expr) => cdp.js(expr);

try {
  await cdp.init();
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  await cdp.goto(BASE + '/admin', 1200);
  await js("sessionStorage.setItem('adminPw','dev');");
  await cdp.send('Page.reload');
  await wait(2500);

  const hint = await js(`(function(){var e=document.querySelector('.kb-hint');return e?e.textContent.trim():'';})()`);
  push('弹窗底部写明了保存快捷键', /Ctrl|⌘/.test(String(hint)) && /S/.test(String(hint)), String(hint));

  await js(`(function(){var b=document.querySelector('.side [data-tab="articles"]');if(b)b.click();return true;})()`);
  await wait(400);
  await js(`(function(){var b=document.getElementById('artNew');if(b)b.click();return true;})()`);
  await wait(500);
  const dlgOpen = await js(`(function(){var d=document.getElementById('artDlg');return !!(d&&d.open);})()`);
  push('文章弹窗已打开', dlgOpen === true, String(dlgOpen));

  await js(`(function(){var t=document.getElementById('artTitleIn');t.value='键盘保存测试';t.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`);

  await js(`(function(){document.dispatchEvent(new KeyboardEvent('keydown',{key:'s',ctrlKey:true,bubbles:true,cancelable:true}));return true;})()`);
  await wait(900);
  push('Ctrl + S 触发了保存请求', bodies.length === 1, 'bodies=' + bodies.length);
  const body = bodies[0] ? bodies[0].postData : '';
  push('保存的是当前标题', body.indexOf('键盘保存测试') >= 0, body.slice(0, 80));
  const stillOpen = await js(`(function(){var d=document.getElementById('artDlg');return !!(d&&d.open);})()`);
  push('保存后弹窗不自动关闭（与点按钮一致）', stillOpen === true, String(stillOpen));

  await js(`(function(){document.dispatchEvent(new KeyboardEvent('keydown',{key:'s',bubbles:true,cancelable:true}));return true;})()`);
  await wait(400);
  push('单独按 s 不会保存（打字不能触发）', bodies.length === 1, 'bodies=' + bodies.length);

  await js(`(function(){var d=document.getElementById('artDlg');d.close();return true;})()`);
  await wait(300);
  await js(`(function(){document.dispatchEvent(new KeyboardEvent('keydown',{key:'s',ctrlKey:true,bubbles:true,cancelable:true}));return true;})()`);
  await wait(600);
  push('弹窗关着时 Ctrl + S 什么都不做', bodies.length === 1, 'bodies=' + bodies.length);

  const overflow = await js(`({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth})`);
  push('1440 不横向溢出', overflow.sw <= overflow.cw + 1, JSON.stringify(overflow));

  console.log('\n' + (bad === 0 ? 'ALL OK' : 'FAILED ' + bad) + ' (' + results.length + ')');
} finally {
  await cdp.close();
}
process.exit(bad === 0 ? 0 : 1);
