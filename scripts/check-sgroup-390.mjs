// 第 37 轮门禁：收录提交面板「当前状态」在 390 下的布局质量。
// 断言：短值能跟标签同行（不再一律换行）；长值自然换行不溢出；整页不横滚。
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
    push('线上：值的 flex 是 1 1 auto（不是 1 1 100%）', html.includes('.status-item>span:not(.dot){flex:1 1 auto;min-width:0;color:var(--muted);font-size:13px;word-break:break-all}'));
    process.exit(results.some(r => !r.ok) ? 1 : 0);
  }
  await cdp.send('Runtime.evaluate', { expression: "sessionStorage.setItem('adminPw','dev'); location.reload();" });
  await new Promise(r => setTimeout(r, 1500));
  await cdp.js(`(function(){var n=document.querySelector('.side [data-tab=\"submit\"]');if(n)n.click();return 1})()`);
  await new Promise(r => setTimeout(r, 800));

  const v = await cdp.js(`(() => {
    const items = document.querySelectorAll('#pane-submit .status-item');
    const out = { total: 0, inline: 0, stacked: 0, maxH: 0 };
    items.forEach(it => {
      const b = it.querySelector('b');
      const span = it.querySelector('span:not(.dot)');
      if (!b || !span) return;
      out.total++;
      const br = b.getBoundingClientRect();
      const sr = span.getBoundingClientRect();
      // 值的顶边与标签的顶边接近（同一行）= inline
      if (Math.abs(sr.top - br.top) < 10) out.inline++;
      else out.stacked++;
      out.maxH = Math.max(out.maxH, it.getBoundingClientRect().height);
    });
    out.pageScrollW = document.documentElement.scrollWidth;
    out.pageClientW = document.documentElement.clientWidth;
    return out;
  })()`);
  push('状态条有内容', v.total >= 8, v.total + ' 项');
  push('短值能跟标签同行（不再一律换行）', v.inline >= 3, 'inline=' + v.inline + ' stacked=' + v.stacked);
  push('长值换行后单项不超过 140px', v.maxH <= 140, 'maxH=' + v.maxH);
  push('390 整页不横向溢出', v.pageScrollW <= v.pageClientW, JSON.stringify({ sw: v.pageScrollW, cw: v.pageClientW }));
} finally { await cdp.close(); }

const fail = results.filter(r => !r.ok).length;
console.log(fail ? fail + ' FAILED' : 'ALL OK (' + results.length + ')');
process.exit(fail ? 1 : 0);