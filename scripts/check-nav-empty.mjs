// 第 40 轮门禁：导航筛选空态说清筛了什么 + 清空按钮。
import { openCdp } from './lib/cdp.mjs';
const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = !!process.env.PROBE_BASE;
const results = [];
const push = (name, ok, note) => { results.push({ name, ok, note: note || '' }); console.log((ok ? 'OK   ' : 'FAIL ') + name + (note ? '  [' + note + ']' : '')); };

const cdp = await openCdp({ onEvent: () => {} });
try {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.navigate', { url: BASE + '/admin' });
  await new Promise(r => setTimeout(r, 1500));
  if (REMOTE) {
    const html = await (await fetch(BASE + '/admin?v=' + Date.now())).text();
    push('线上：导航空态含「筛了 关键词」', html.includes("（筛了 关键词「' + qs + '」）") || html.includes('（筛了 关键词「'));
    process.exit(results.some(r => !r.ok) ? 1 : 0);
  }
  await cdp.send('Runtime.evaluate', { expression: "sessionStorage.setItem('adminPw','dev'); location.reload();" });
  await new Promise(r => setTimeout(r, 1500));
  await cdp.js(`(function(){var n=document.querySelector('.side [data-tab=\"nav\"]');if(n)n.click();return 1})()`);
  await new Promise(r => setTimeout(r, 800));

  // 敲不存在的词 → 空态
  await cdp.js(`(() => { const f = document.querySelector('#navFilter'); f.value = 'zzznope'; f.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await new Promise(r => setTimeout(r, 700));
  const v = await cdp.js(`(() => {
    const pane = document.querySelector('#pane-nav');
    const card = pane ? pane.querySelector('.empty-card') : null;
    return {
      emptyText: card ? (card.textContent || '') : null,
      hasBtn: !!(pane && pane.querySelector('[data-navfreset]'))
    };
  })()`);
  push('空态说清筛了什么（筛了 关键词「zzznope」）', v.emptyText && v.emptyText.includes('筛了') && v.emptyText.includes('zzznope'), v.emptyText);
  push('空态说还有多少（全部 23 个站点）', v.emptyText && /看全部 \d+ 个站点/.test(v.emptyText), v.emptyText);
  push('空态有「清空筛选」按钮', v.hasBtn);

  // XSS 清洗
  await cdp.js(`(() => { const f = document.querySelector('#navFilter'); f.value = '<img>'; f.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await new Promise(r => setTimeout(r, 700));
  const xss = await cdp.js(`(() => { const c = document.querySelector('#pane-nav .empty-card'); return c ? (c.textContent || '') : null; })()`);
  push('关键词里的 HTML 被洗掉（<img> → img）', xss && xss.includes('img') && !xss.includes('<img'), xss);

  // 点清空 → 恢复
  await cdp.js(`(() => { const b = document.querySelector('#pane-nav [data-navfreset]'); if (b) b.click(); return 1; })()`);
  await new Promise(r => setTimeout(r, 700));
  const restored = await cdp.js(`(() => ({
    groups: document.querySelectorAll('#navAdmin .nav-g').length,
    filterVal: (document.querySelector('#navFilter')||{}).value,
    stat: (document.querySelector('#navStat')||{}).textContent
  }))()`);
  push('点清空恢复全部', restored.groups >= 3 && !restored.filterVal, JSON.stringify(restored));

  // 390 不溢出
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await new Promise(r => setTimeout(r, 600));
  const overflow = await cdp.js(`({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })`);
  push('390 整页不横向溢出', overflow.sw <= overflow.cw, JSON.stringify(overflow));
} finally { await cdp.close(); }

const fail = results.filter(r => !r.ok).length;
console.log(fail ? fail + ' FAILED' : 'ALL OK (' + results.length + ')');
process.exit(fail ? 1 : 0);