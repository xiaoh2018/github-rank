// sitemap 覆盖率：sitemap 共几条 · 其中几条从没被检查过 + 一键填进批量框
import { openCdp } from './lib/cdp.mjs';
const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = !!process.env.PROBE_BASE;
const PW = process.env.ADMIN_PW || 'dev';
const rows = [];
const ok = (m, c, d) => { rows.push([!!c, m, d || '']); };
const api = async (p, body) => {
  const r = await fetch(BASE + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { st: r.status, j: await r.json().catch(() => null) };
};

if (REMOTE) {
  const admin = await (await fetch(BASE + '/admin?v=' + Date.now())).text();
  ok('线上后台有 sitemap 覆盖率提示位', admin.includes('id="smNever"'), '');
  ok('线上后台有 sitemapNeverPaint 与填空按钮', admin.includes('function sitemapNeverPaint') && admin.includes('smNeverFill'), '');
} else {
  const { st, j } = await api('/api/index-log', { password: PW, action: 'clear' });
  ok('清空记录成功', st === 200 && j && j.ok && j.total === 0, 'HTTP ' + st);
  const sm = await (await fetch(BASE + '/sitemap.xml', { cache: 'no-store' })).text();
  const smTotal = (sm.split('<loc>').length - 1);

  const cdp = await openCdp({ width: 1440, height: 900 });
  try {
    await cdp.goto(BASE + '/admin');
    await cdp.js(`sessionStorage.setItem('adminPw','${PW}')`);
    await cdp.goto(BASE + '/admin');
    await new Promise((r) => setTimeout(r, 900));
    await cdp.js(`document.querySelector('.side [data-tab="submit"]').click()`);
    await new Promise((r) => setTimeout(r, 400));
    await cdp.js(`(function(){var d=document.querySelector('#ickLogWrap'); if(d){d.open=true; d.dispatchEvent(new Event('toggle'));}})()`);
    await new Promise((r) => setTimeout(r, 1600));

    const t1 = await cdp.js(`(function(){var b=document.getElementById('smNever'); return {show: !b.hidden, txt: b.textContent.trim(), n: (window.__smNever||{}).total, never: ((window.__smNever||{}).never||[]).length};})()`);
    ok('提示里有「N 条页面」', t1 && /sitemap 共 \d+ 条页面/.test(t1.txt), JSON.stringify(t1.txt));
    ok('sitemap 条数与线上文件一致', t1 && t1.n === smTotal, `页面=${t1 && t1.n} 文件=${smTotal}`);
    ok('记录为空时「全部从没被检查过」', t1 && t1.never === smTotal, `${t1 && t1.never}/${smTotal}`);
    ok('空记录时给填空按钮', t1 && t1.txt.includes('把没检查过的填进批量框'), '');

    const fill1 = await cdp.js(`(function(){document.getElementById('smNeverFill').click(); var b=document.getElementById('ickBatch'); return {v: (b.value||'').split(String.fromCharCode(10)).filter(Boolean), msg: (document.getElementById('smNeverMsg')||{}).textContent||''};})()`);
    ok('点按钮把地址填进批量框', fill1 && fill1.v.length > 0 && fill1.v.every((x) => x.indexOf('http') === 0), JSON.stringify(fill1.v.slice(0, 2)));
    ok('填完就地给提示（含「立即查一遍」）', fill1 && /已填入 \d+ 条/.test(fill1.msg) && /立即查一遍/.test(fill1.msg), fill1 && fill1.msg);

    await api('/api/index-check', { password: PW, url: '/articles' });
    await new Promise((r) => setTimeout(r, 300));
    await cdp.js(`window.__loadIckLog()`);
    await new Promise((r) => setTimeout(r, 1500));
    const t2 = await cdp.js(`(function(){var b=document.getElementById('smNever'); var s=window.__smNever||{}; return {txt: b.textContent.trim(), never: (s.never||[]), total: s.total};})()`);
    ok('查过 /articles 后它就从不算是「没查过」', t2 && t2.never.indexOf('/articles') < 0, JSON.stringify(t2 && t2.never.slice(0, 3)));
    ok('没查过的数量少了一条', t2 && t2.never.length === smTotal - 1, `${t2 && t2.never.length}/${smTotal - 1}`);

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await new Promise((r) => setTimeout(r, 500));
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
