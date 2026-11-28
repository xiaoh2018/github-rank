// 第 38 轮门禁：批量查结果表（.ick-tw）在 390 的滚动可发现性。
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
    push('线上：提示在表格之前且带 ↔', html.indexOf('↔ 表格列比较多') < html.indexOf('id="ickTable"') && html.includes('↔ 表格列比较多'));
    push('线上：.ick-tw 有渐隐 mask 与 at-end', html.includes('mask-image:linear-gradient(90deg,#000 0,#000 calc(100% - 18px),transparent 100%)') && html.includes('.ick-tw.at-end{mask-image:none}'));
    process.exit(results.some(r => !r.ok) ? 1 : 0);
  }
  await cdp.send('Runtime.evaluate', { expression: "sessionStorage.setItem('adminPw','dev'); location.reload();" });
  await new Promise(r => setTimeout(r, 1500));
  await cdp.js(`(function(){var n=document.querySelector('.side [data-tab=\"submit\"]');if(n)n.click();return 1})()`);
  await new Promise(r => setTimeout(r, 800));
  // 展开批量区 + 跑一次批量查
  await cdp.js(`(() => {
    const det = document.querySelector('.ick-batch');
    if (det && !det.open) { det.open = true; det.dispatchEvent(new Event('toggle')); }
    const ta = document.querySelector('#ickBatch');
    if (ta) { ta.value = location.origin + '/articles' + String.fromCharCode(10) + location.origin + '/faq'; }
    const btns = Array.from(document.querySelectorAll('#pane-submit button'));
    const b = btns.find(x => (x.textContent || '').trim().includes('批量查'));
    if (b) b.click();
    return 'ok';
  })()`);
  await new Promise(r => setTimeout(r, 3000));

  const v = await cdp.js(`(() => {
    const tw = document.querySelector('.ick-tw');
    const hint = document.querySelector('.ick-hint');
    if (!tw) return { hasTw: false };
    const twTop = tw.getBoundingClientRect().top;
    const hintTop = hint ? hint.getBoundingClientRect().top : null;
    const cs = getComputedStyle(tw);
    return {
      hasTw: true,
      hintBefore: hintTop !== null ? hintTop < twTop : null,
      hintText: hint ? (hint.textContent || '').slice(0, 50) : null,
      hasMask: (cs.maskImage || '').includes('gradient'),
      twScrollW: tw.scrollWidth, twClientW: tw.clientWidth,
      pageScrollW: document.documentElement.scrollWidth, pageClientW: document.documentElement.clientWidth
    };
  })()`);
  push('批量查结果表出现', v.hasTw, v.twScrollW + ' > ' + v.twClientW);
  push('提示在表格之前（先看到提示再看到截断）', v.hintBefore === true, v.hintText);
  push('提示带 ↔ 横向符号', v.hintText && v.hintText.includes('↔'), v.hintText);
  push('表格容器有渐隐 mask（暗示右边还有）', v.hasMask, '');
  push('390 整页不横向溢出', v.pageScrollW <= v.pageClientW, JSON.stringify({ sw: v.pageScrollW, cw: v.pageClientW }));

  // 滚到最右后 mask 消失（at-end）
  await cdp.js(`(() => { const tw = document.querySelector('.ick-tw'); if (tw) tw.scrollLeft = tw.scrollWidth; return 1; })()`);
  await new Promise(r => setTimeout(r, 400));
  const atEnd = await cdp.js(`(() => { const tw = document.querySelector('.ick-tw'); return tw ? tw.classList.contains('at-end') : null; })()`);
  push('滚到最右后渐隐消失（at-end）', atEnd === true, 'at-end=' + atEnd);
} finally { await cdp.close(); }

const fail = results.filter(r => !r.ok).length;
console.log(fail ? fail + ' FAILED' : 'ALL OK (' + results.length + ')');
process.exit(fail ? 1 : 0);