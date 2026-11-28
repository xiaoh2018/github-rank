// 第 35 轮门禁：收录自查结果卡的平台链接 2×2 网格在所有宽度生效。
// 之前 2×2 只写在 @media (max-width:480px) 里 → 桌面是 flex wrap 一行挤 4 个。
import { openCdp } from './lib/cdp.mjs';

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = !!process.env.PROBE_BASE;
const results = [];
const push = (name, ok, note) => results.push({ name, ok, note: note || '' });

if (REMOTE) {
  // 线上：没有口令，只验源码级结构（grid 规则在通用区、不在 480 媒体块里）
  const html = await (await fetch(BASE + '/admin?v=' + Date.now())).text();
  const g = html.indexOf('.ick-links{display:grid');
  const m = html.indexOf('@media (max-width:480px)');
  push('线上：grid 规则在通用区（480 之前）', g >= 0 && m >= 0 && g < m, 'grid@' + g + ' 480@' + m);
  push('线上：链接按钮样式 min-height:40px 存在', html.includes('.ick-links a{display:inline-flex') && html.includes('min-height:40px'));
  let fail = 0;
  for (const r of results) { console.log((r.ok ? 'OK   ' : 'FAIL ') + r.name); if (!r.ok) fail++; }
  console.log(fail ? fail + ' FAILED' : 'ALL OK (' + results.length + ')');
  process.exit(fail ? 1 : 0);
}
const cdp = await openCdp({ onEvent: () => {} });
try {
  for (const W of [1440, 390]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: W, height: 900, deviceScaleFactor: W === 1440 ? 1 : 2, mobile: W !== 1440 });
    await cdp.send('Page.navigate', { url: BASE + '/admin' });
    await new Promise(r => setTimeout(r, 1200));
    await cdp.send('Runtime.evaluate', { expression: "sessionStorage.setItem('adminPw','dev'); location.reload();" });
    await new Promise(r => setTimeout(r, 1500));
    await cdp.send('Runtime.evaluate', { expression: "document.querySelector('.side [data-tab=\"submit\"]').click(); 'ok'" });
    await new Promise(r => setTimeout(r, 400));
    // 填地址 + 查一下
    await cdp.send('Runtime.evaluate', { expression: `(() => {
      const u = document.querySelector('#ickUrl');
      if (u) u.value = location.origin + '/articles';
      const b = Array.from(document.querySelectorAll('#pane-submit button')).find(x => (x.textContent || '').trim() === '查一下');
      if (b) b.click();
      return 'ok';
    })()` });
    await new Promise(r => setTimeout(r, 2500));
    const v = await cdp.js(`(() => {
      try {
      const out = document.querySelector('#ickOut');
      if (!out || !out.innerHTML.length) return { has: false };
      const links = Array.from(out.querySelectorAll('.ick-links a'));
      if (!links.length) return { has: false, links: 0 };
      const tops = links.map(a => Math.round(a.getBoundingClientRect().top));
      const rows = [...new Set(tops)].length;
      const widths = links.map(a => Math.round(a.getBoundingClientRect().width));
      return { has: true, links: links.length, rows, widths, maxW: Math.max(...widths),
               pageW: document.documentElement.clientWidth, pageS: document.documentElement.scrollWidth };
      } catch (e) { return { err: String(e) }; }
    })()`);
    if (W === 1440) {
      push('1440：结果卡有平台链接', v.has && v.links === 4, JSON.stringify(v));
      push('1440：四个链接排成 2 行（2×2）', v.rows === 2, 'rows=' + v.rows);
      push('1440：每个链接等宽（grid 生效）', v.widths && [...new Set(v.widths)].length === 1, JSON.stringify(v.widths));
      push('1440：整页不横向溢出', v.pageS <= v.pageW, v.pageS + '/' + v.pageW);
    } else {
      push('390：结果卡有平台链接', v.has && v.links === 4, JSON.stringify(v));
      push('390：四个链接仍是 2 行（2×2）', v.rows === 2, 'rows=' + v.rows);
      push('390：链接宽度 ≥ 150（可点）', v.widths && Math.min(...v.widths) >= 150, JSON.stringify(v.widths));
      push('390：整页不横向溢出', v.pageS <= v.pageW, v.pageS + '/' + v.pageW);
    }
  }
} finally {
  await cdp.close();
}

let fail = 0;
for (const r of results) {
  console.log((r.ok ? 'OK   ' : 'FAIL ') + r.name + (r.note ? '  [' + r.note + ']' : ''));
  if (!r.ok) fail++;
}
console.log(fail ? fail + ' FAILED' : 'ALL OK (' + results.length + ')');
process.exit(fail ? 1 : 0);