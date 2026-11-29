// 「填进批量框」之后能一键「立即查一遍」：少点一次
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
  ok('线上后台有「立即查一遍」出口', admin.includes('data-ickgo') && admin.includes('function ickFillAndOffer'), '');
} else {
  await api('/api/index-log', { password: PW, action: 'clear' });
  await api('/api/index-check', { password: PW, url: '/nope-ickgo-404' });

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

    const f1 = await cdp.js(`(function(){document.getElementById('logBadFill').click(); var m=document.getElementById('logBadMsg'); return {txt:m.textContent, hasBtn: !!m.querySelector('[data-ickgo]'), batch:(document.getElementById('ickBatch').value||'')};})()`);
    ok('填进批量框后给「立即查一遍」', f1 && f1.hasBtn, JSON.stringify(f1 && f1.txt));
    ok('填的地址是绝对地址', f1 && f1.batch.indexOf('http') === 0, f1 && f1.batch.slice(0, 40));

    await cdp.js(`document.querySelector('[data-ickgo]').click()`);
    await new Promise((r) => setTimeout(r, 2600));
    const t2 = await cdp.js(`(function(){var t=document.querySelector('.ick-batch')||document; var txt=t.textContent||''; return {rows: (document.querySelectorAll('#ickTable tr').length||0), has: txt.indexOf('/nope-ickgo-404') >= 0};})()`);
    ok('点一次就真的跑了批量查', t2 && t2.rows >= 2, JSON.stringify(t2 && t2.rows));
    ok('结果里能看到刚填的那条', t2 && t2.has, '');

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