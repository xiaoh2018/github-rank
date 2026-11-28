// 第 39 轮门禁：文章筛选空态说清「筛了什么」+ 清空按钮。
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
    push('线上：文章空态含「筛了」（源码）', html.includes('conds.length ? \uFF08\u7B5B\u4E86 ') || html.includes('var conds = []'));
    process.exit(results.some(r => !r.ok) ? 1 : 0);
  }
  await cdp.send('Runtime.evaluate', { expression: "sessionStorage.setItem('adminPw','dev'); location.reload();" });
  await new Promise(r => setTimeout(r, 1500));
  await cdp.js(`(function(){var n=document.querySelector('.side [data-tab=\"articles\"]');if(n)n.click();return 1})()`);
  await new Promise(r => setTimeout(r, 800));
  const baseRows = await cdp.js(`document.querySelectorAll('#artTbody tr').length`);

  // 组合筛选：关键词 + 草稿
  await cdp.js(`(() => { const s = document.querySelector('#artSearch'); s.value = 'zzznope'; s.dispatchEvent(new Event('input', { bubbles: true })); const d = document.querySelector('#artDraftFilter'); d.value = 'draft'; d.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`);
  await new Promise(r => setTimeout(r, 600));
  const empty = await cdp.js(`(() => {
    const body = document.querySelector('#artTbody');
    const empty = body ? body.querySelector('.empty-card, [class*=empty]') : null;
    return empty ? empty.textContent : null;
  })()`);
  push('组合筛选空态说清筛了什么', empty && empty.includes('关键词') && empty.includes('草稿'), empty);

  const hasBtn = await cdp.js(`!!document.querySelector('#artTbody .empty-card [data-empty-act="artreset"]')`);
  push('空态有「清空搜索与筛选」按钮', hasBtn);

  await cdp.js(`(() => { document.querySelector('#artTbody .empty-card [data-empty-act="artreset"]').click(); return 1; })()`);
  await new Promise(r => setTimeout(r, 600));
  const after = await cdp.js(`(() => ({ rows: document.querySelectorAll('#artTbody tr').length, kw: (document.querySelector('#artSearch')||{}).value, draft: (document.querySelector('#artDraftFilter')||{}).value }))()`);
  push('点清空恢复全部', after.rows >= baseRows && !after.kw && !after.draft, JSON.stringify(after));

  // 只筛关键词 → 只提关键词不提草稿
  await cdp.js(`(() => { const s = document.querySelector('#artSearch'); s.value = 'zzznope'; s.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await new Promise(r => setTimeout(r, 600));
  const empty2 = await cdp.js(`(() => { const e = document.querySelector('#artTbody .empty-card'); return e ? e.textContent : null; })()`);
  push('只筛关键词时只提关键词', empty2 && empty2.includes('关键词') && !empty2.includes('草稿'), empty2);

  // XSS：关键词带 HTML
  await cdp.js(`(() => { const s = document.querySelector('#artSearch'); s.value = '<img>'; s.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await new Promise(r => setTimeout(r, 600));
  const xss = await cdp.js(`(() => { const e = document.querySelector('#artTbody .empty-card'); return e ? e.textContent : null; })()`);
  push('关键词里的 HTML 被洗掉', xss && !xss.includes('<img'), xss);

  // 390 不溢出
  await cdp.js(`(() => { document.querySelector('#artTbody .empty-card [data-empty-act="artreset"]') && document.querySelector('#artTbody .empty-card [data-empty-act="artreset"]').click(); return 1; })()`);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await new Promise(r => setTimeout(r, 600));
  const ov = await cdp.js(`({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })`);
  push('390 整页不横向溢出', ov.sw <= ov.cw, JSON.stringify(ov));
} finally { await cdp.close(); }

const fail = results.filter(r => !r.ok).length;
console.log(fail ? fail + ' FAILED' : 'ALL OK (' + results.length + ')');
process.exit(fail ? 1 : 0);