// 第 41 轮门禁：批量查表格窄屏可用性 —— 地址列收窄 + 表头缩写 + title 提示。
import { openCdp } from './lib/cdp.mjs';
const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = !!process.env.PROBE_BASE;
const results = [];
const push = (name, ok, note) => { results.push({ name, ok, note: note || '' }); console.log((ok ? 'OK   ' : 'FAIL ') + name + (note ? '  [' + note + ']' : '')); };

const cdp = await openCdp({ onEvent: () => {} });
try {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cdp.send('Page.navigate', { url: BASE + '/admin' });
  await new Promise(r => setTimeout(r, 1500));
  if (REMOTE) {
    const html = await (await fetch(BASE + '/admin?v=' + Date.now())).text();
    push('线上：地址列已收窄（96px）', html.includes('min-width:96px;max-width:130px'));
    push('线上：表头缩写（canon./sitemap/提交）', html.includes("'canon.', 'sitemap', '提交'"));
    process.exit(results.some(r => !r.ok) ? 1 : 0);
  }
  await cdp.send('Runtime.evaluate', { expression: "sessionStorage.setItem('adminPw','dev'); location.reload();" });
  await new Promise(r => setTimeout(r, 1500));
  await cdp.js(`(function(){var n=document.querySelector('.side [data-tab=\"submit\"]');if(n)n.click();return 1})()`);
  await new Promise(r => setTimeout(r, 800));
  await cdp.js(`(() => { const b = document.querySelector('#ickBatch'); b.value = '/articles\\n/faq'; document.querySelector('#ickBatchRun').click(); return 1; })()`);
  await new Promise(r => setTimeout(r, 5000));

  const v = await cdp.js(`(() => {
    const tw = document.querySelector('.ick-tw');
    if (!tw) return null;
    const ths = Array.from(tw.querySelectorAll('th')).map(t => t.textContent);
    const path = tw.querySelector('tbody tr td');
    const cs = getComputedStyle(path);
    return { headers: ths, scrollW: tw.scrollWidth, clientW: tw.clientWidth, pathMinW: cs.minWidth, pathMaxW: cs.maxWidth };
  })()`);
  push('表格 6 列齐全', v && v.headers.length === 6, JSON.stringify(v && v.headers));
  push('表头缩写生效（canon. / sitemap / 提交）', v && v.headers.join('|').includes('canon.') && v.headers.join('|').includes('sitemap') && v.headers.join('|').includes('提交'));
  push('地址列收窄（min-width 96px）', v && v.pathMinW === '96px', v && v.pathMinW);
  push('表格总宽从 545 降到 ≤440', v && v.scrollW <= 440, v && ('scrollW=' + v.scrollW));
  push('提示（↔）仍在表格之前', await cdp.js(`(() => { const h = document.querySelector('#pane-submit .ick-hint'); const t = document.querySelector('.ick-tw'); return !!(h && t && h.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING); })()`));
  push('390 整页不横向溢出', await cdp.js(`(() => { const o = { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }; return o.sw <= o.cw; })()`));
} finally { await cdp.close(); }

const fail = results.filter(r => !r.ok).length;
console.log(fail ? fail + ' FAILED' : 'ALL OK (' + results.length + ')');
process.exit(fail ? 1 : 0);