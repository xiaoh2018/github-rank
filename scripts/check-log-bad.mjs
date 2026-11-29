// 记录里「查过但还是坏的」地址：一行提示 + 填进批量框 + 复制清单
import { openCdp } from './lib/cdp.mjs';
const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = !!process.env.PROBE_BASE;
const PW = process.env.ADMIN_PW || 'dev';
const rows = [];
const ok = (m, c, d) => rows.push([!!c, m, d || '']);
const api = async (p, body) => {
  const r = await fetch(BASE + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { st: r.status, j: await r.json().catch(() => null) };
};

if (REMOTE) {
  const admin = await (await fetch(BASE + '/admin?v=' + Date.now())).text();
  ok('线上后台有「记录里还有坏的」提示位', admin.includes('id="logBad"'), '');
  ok('线上后台有 logBadPaint 与两个动作按钮', admin.includes('function logBadPaint') && admin.includes('logBadFill') && admin.includes('logBadCopy'), '');
} else {
  await api('/api/index-log', { password: PW, action: 'clear' });
  await api('/api/index-check', { password: PW, url: '/nope-logbad-404' });
  await api('/api/index-check', { password: PW, url: '/articles' });

  const cdp = await openCdp({ width: 1440, height: 900 });
  try {
    await cdp.goto(BASE + '/admin');
    await cdp.js(`sessionStorage.setItem('adminPw','${PW}')`);
    await cdp.goto(BASE + '/admin');
    await new Promise((r) => setTimeout(r, 900));
    await cdp.js(`document.querySelector('.side [data-tab="submit"]').click()`);
    await new Promise((r) => setTimeout(r, 300));
    await cdp.js(`(function(){var d=document.querySelector('#ickLogWrap'); if(d){d.open=true; d.dispatchEvent(new Event('toggle'));}})()`);
    await new Promise((r) => setTimeout(r, 1600));

    const t = await cdp.js(`(function(){var b=document.getElementById('logBad'); return {show: !b.hidden, txt: b.textContent.trim(), bad: window.__logBad||[]};})()`);
    ok('记录里有一条坏的时提示出现', t && t.show, JSON.stringify(t && t.txt));
    ok('提示写清「几条地址是坏的」且点名路径', t && /记录里还有 \d+ 条地址是坏的/.test(t.txt) && t.txt.includes('/nope-logbad-404'), t && t.txt);
    ok('只有真正坏的那条进清单（200 的不算）', t && t.bad.length === 1 && t.bad[0] === '/nope-logbad-404', JSON.stringify(t && t.bad));

    const f1 = await cdp.js(`(function(){document.getElementById('logBadFill').click(); var b=document.getElementById('ickBatch'); return {v:(b.value||'').split(String.fromCharCode(10)).filter(Boolean), msg:(document.getElementById('logBadMsg')||{}).textContent||''};})()`);
    ok('点「填进批量框」写绝对地址', f1 && f1.v.length === 1 && f1.v[0].indexOf('http') === 0 && f1.v[0].includes('/nope-logbad-404'), JSON.stringify(f1 && f1.v));
    ok('填完就地提示 + 给「立即查一遍」', f1 && /已填入 \d+ 条/.test(f1.msg) && /立即查一遍/.test(f1.msg), f1 && f1.msg);

    const c1 = await cdp.js(`(function(){var m=document.getElementById('logBadMsg'); m.textContent=''; document.getElementById('logBadCopy').click(); return (document.getElementById('logBadMsg')||{}).textContent||'';})()`);
    ok('点「复制清单」有反馈（或说明不支持）', c1 && (/已复制/.test(c1) || /不支持复制/.test(c1)), c1);

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await new Promise((r) => setTimeout(r, 400));
    const m = await cdp.js(`({sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth})`);
    ok('390 下不横向溢出', m.sw <= m.cw + 1, JSON.stringify(m));
  } finally {
    await cdp.close();
  }
  await api('/api/index-log', { password: PW, action: 'clear' });
}

let bad = 0;
for (const [pass, msg, detail] of rows) {
  if (!pass) bad += 1;
  console.log((pass ? 'OK   ' : 'FAIL ') + msg + (detail ? '  [' + detail + ']' : ''));
}
console.log(bad ? `\n${bad} 项失败` : `\nALL OK (${rows.length})  @${BASE}`);
process.exit(bad ? 1 : 0);