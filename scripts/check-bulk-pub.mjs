import { openCdp } from './lib/cdp.mjs';

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = BASE.includes('github.661026.xyz');
const rows = [];
const push = (label, ok, detail) => rows.push({ label, ok: !!ok, detail: detail === undefined ? '' : String(detail) });

const post = async (body) =>
  fetch(BASE + '/api/articles', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(Object.assign({ password: 'dev' }, body)),
  }).then((r) => r.json());

if (REMOTE) {
  const html = await (await fetch(BASE + '/admin')).text();
  push('后台有「转为草稿」「发布选中」按钮', html.includes('id="artBulkDraft"') && html.includes('id="artBulkPub"'));
} else {
  const mk = '批量发布-' + Date.now();
  const md = '批量草稿-' + Date.now();
  const a1 = await post({ action: 'add', article: { title: mk, date: '2026-11-30', summary: '测完删', body: '正文', draft: true } });
  const a2 = await post({ action: 'add', article: { title: md, date: '2026-11-30', summary: '测完删', body: '正文', draft: false } });
  const d1 = (a1.articles || []).find((a) => a.title === mk);
  const d2 = (a2.articles || []).find((a) => a.title === md);

  const cdp = await openCdp({ width: 1440, height: 900 });
  try {
    await cdp.send('Page.navigate', { url: BASE + '/admin' });
    await new Promise((r) => setTimeout(r, 1500));
    await cdp.js(`sessionStorage.setItem('adminPw','dev')`);
    await cdp.js('location.reload()');
    await new Promise((r) => setTimeout(r, 2800));
    await cdp.js(`(function(){var n=document.querySelector('.side [data-tab="articles"]'); if(n) n.click(); return 1})()`);
    await new Promise((r) => setTimeout(r, 700));

    const btns = await cdp.js(`(function(){
      var d = document.getElementById('artBulkDraft');
      var p = document.getElementById('artBulkPub');
      return { d: !!d, p: !!p, dDis: d ? d.disabled : null, pDis: p ? p.disabled : null };
    })()`);
    push('工具栏有「转为草稿」和「发布选中」', btns.d && btns.p, JSON.stringify(btns));
    push('未勾选时两个按钮禁用', btns.dDis === true && btns.pDis === true, '');

    const pick = (title) => cdp.js(`(function(){
      var rows = document.querySelectorAll('#artTbody tr');
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].textContent.indexOf('` + title + `') >= 0) {
          var cb = rows[i].querySelector('input[type=checkbox]');
          if (cb) { cb.click(); }
          return cb ? 'clicked' : 'no-cb';
        }
      }
      return 'no-row';
    })()`);
    await pick(mk);
    const enabled = await cdp.js(`(function(){
      var d = document.getElementById('artBulkDraft');
      var p = document.getElementById('artBulkPub');
      return { dDis: d.disabled, pDis: p.disabled };
    })()`);
    push('勾选后两个按钮可用', enabled.dDis === false && enabled.pDis === false, '');

    await cdp.js(`(function(){ document.getElementById('artBulkPub').click(); return 1; })()`);
    await new Promise((r) => setTimeout(r, 500));
    const dlgOpen = await cdp.js(`(function(){ var d = document.getElementById('delDlg'); return d ? d.open : null; })()`);
    push('点发布弹出确认框', dlgOpen === true, 'delDlg.open=' + dlgOpen);
    await cdp.js(`(function(){ var b = document.getElementById('delSubmit'); if (b) b.click(); return 1; })()`);
    await new Promise((r) => setTimeout(r, 1200));

    const pubed = await post({ action: 'bulk', op: 'publish', ids: [d1.id] });
    push('批量发布接口：草稿变已发布', pubed.ok && !(pubed.articles || []).some((a) => String(a.id) === String(d1.id) && a.draft === true), 'changed=' + pubed.changed);

    const back = await post({ action: 'bulk', op: 'draft', ids: [d1.id, d2.id] });
    push('批量转草稿：两篇都变草稿', back.ok && (back.articles || []).filter((a) => a.draft === true && [d1.id, d2.id].map(String).indexOf(String(a.id)) >= 0).length === 2, 'changed=' + back.changed);

    const idem = await post({ action: 'bulk', op: 'draft', ids: [d1.id] });
    push('已是草稿再转一次不重复计数', idem.changed === 0, 'changed=' + idem.changed);

    const ov = await cdp.js(`(function(){ return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }; })()`);
    push('1440 不横向溢出', ov.sw <= ov.cw + 1, JSON.stringify(ov));
  } finally {
    await cdp.close();
    if (d1) await post({ action: 'remove', id: d1.id });
    if (d2) await post({ action: 'remove', id: d2.id });
  }
  const left = await (await fetch(BASE + '/data/articles.json?v=' + Date.now())).json();
  push('测试数据已清理', !(left || []).some((a) => /批量发布-|批量草稿-/.test(a.title || '')), 'count=' + (left || []).length);
}

const bad = rows.filter((r) => !r.ok);
rows.forEach((r) => console.log((r.ok ? 'OK  ' : 'FAIL') + '   ' + r.label + (r.detail ? '  [' + r.detail + ']' : '')));
console.log('\n' + (bad.length ? bad.length + ' FAILED' : 'ALL OK') + ' (' + rows.length + ')  @' + BASE);
process.exit(bad.length ? 1 : 0);