// 第 36 轮门禁：问答筛选空态要说清「筛了什么」+ 一键清空。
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
    push('线上：空态含「筛了」与 data-qaclear 源码', html.includes('筛了') && html.includes('data-qaclear'));
    process.exit(results.some(r => !r.ok) ? 1 : 0);
  }
  await cdp.send('Runtime.evaluate', { expression: "sessionStorage.setItem('adminPw','dev'); location.reload();" });
  await new Promise(r => setTimeout(r, 1500));
  await cdp.js(`(function(){var n=document.querySelector('.side [data-tab=\"qa\"]');if(n)n.click();return 1})()`);
  await new Promise(r => setTimeout(r, 600));

  const all = await cdp.js(`document.querySelectorAll('#qaList .qa-row').length`);
  push('问答列表有数据', all >= 5, all + ' 条');

  // 组合筛选：tag=使用 + 关键词 zzz → 空态要说清筛了什么
  await cdp.js(`(() => { const t = document.querySelector('#qaTagFilter'); t.value='使用'; t.dispatchEvent(new Event('change',{bubbles:true})); const f=document.querySelector('#qaFilter'); f.value='zzznope'; f.dispatchEvent(new Event('input',{bubbles:true})); return 1; })()`);
  await new Promise(r => setTimeout(r, 500));
  const empty = await cdp.js(`(() => { var e = document.querySelector('#qaList .empty'); return e ? e.textContent : null; })()`);
  push('组合筛选空态说清筛了什么', empty && empty.includes('关键词') && empty.includes('标签'), empty);

  const hasBtn = await cdp.js(`!!document.querySelector('#qaList .empty [data-qaclear]')`);
  push('空态有「清空筛选」按钮', hasBtn);

  // 点清空 → 恢复全部
  await cdp.js(`(() => { document.querySelector('#qaList .empty [data-qaclear]').click(); return 1; })()`);
  await new Promise(r => setTimeout(r, 500));
  const restored = await cdp.js(`(() => ({ rows: document.querySelectorAll('#qaList .qa-row').length, kw: (document.querySelector('#qaFilter')||{}).value, tag: (document.querySelector('#qaTagFilter')||{}).value }))()`);
  push('点「清空筛选」恢复全部', restored.rows === all && !restored.kw && !restored.tag, JSON.stringify(restored));

  // 只筛关键词 → 空态只提关键词
  await cdp.js(`(() => { const f=document.querySelector('#qaFilter'); f.value='zzznope'; f.dispatchEvent(new Event('input',{bubbles:true})); return 1; })()`);
  await new Promise(r => setTimeout(r, 500));
  const empty2 = await cdp.js(`(() => { var e = document.querySelector('#qaList .empty'); return e ? e.textContent : null; })()`);
  push('只筛关键词时只提关键词', empty2 && empty2.includes('关键词') && !empty2.includes('标签'), empty2);

  // 390 不溢出
  await cdp.js(`(() => { document.querySelector('#qaList .empty [data-qaclear]') && document.querySelector('#qaList .empty [data-qaclear]').click(); return 1; })()`);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await new Promise(r => setTimeout(r, 600));
  const overflow = await cdp.js(`({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })`);
  push('390 整页不横向溢出', overflow.sw <= overflow.cw, JSON.stringify(overflow));
} finally { await cdp.close(); }

const fail = results.filter(r => !r.ok).length;
console.log(fail ? fail + ' FAILED' : 'ALL OK (' + results.length + ')');
process.exit(fail ? 1 : 0);