// 门禁：收录记录的「详情」里要能看到这条地址推过几次（推送历史）
const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = !!process.env.PROBE_BASE;

import { openCdp } from './lib/cdp.mjs';

let pass = 0;
const bad = [];
function ok(name, cond, detail) {
  if (cond) {
    pass++;
    console.log('OK   ' + name + (detail === undefined ? '' : '  → ' + JSON.stringify(detail)));
  } else {
    bad.push(name);
    console.log('FAIL ' + name + (detail === undefined ? '' : '  → ' + JSON.stringify(detail)));
  }
}

const html = await (await fetch(BASE + '/admin', { headers: { 'cache-control': 'no-cache' } })).text();
ok('后台脚本里有「推送历史」渲染函数', html.indexOf('function ickPushHistory(path)') >= 0);
ok('详情里把推送历史拼在检查历史之后', html.indexOf('" · 推送：" + ickPushHistory(e.path)') >= 0);

if (!REMOTE) {
  const cdp = await openCdp({ width: 1440, height: 1000 });
  await cdp.send('Page.navigate', { url: BASE + '/admin' });
  await new Promise((r) => setTimeout(r, 1000));
  await cdp.js("sessionStorage.adminPw = 'dev'; location.reload();");
  await new Promise((r) => setTimeout(r, 2200));
  await cdp.js(`(function(){var b=document.querySelector('.side [data-tab="submit"]');if(b)b.click();})()`);
  await new Promise((r) => setTimeout(r, 500));

  const now = Date.now();
  const rows = [
    { path: '/articles/tech/3.html', kind: 'check', at: now - 2 * 60000, status: 200, noindex: false, canonicalSelf: true, inSitemap: true, deltaSitemap: 'same', deltaStatus: 'same' },
    { path: '/articles/tech/3.html', kind: 'push', at: now - 5 * 60000, status: 200, noindex: false, canonicalSelf: true, inSitemap: null, deltaSitemap: null, deltaStatus: null },
    { path: '/articles/tech/3.html', kind: 'push', at: now - 30 * 60000, status: 429, noindex: false, canonicalSelf: true, inSitemap: null, deltaSitemap: null, deltaStatus: null },
    { path: '/never-pushed', kind: 'check', at: now - 40 * 60000, status: 200, noindex: false, canonicalSelf: true, inSitemap: true, deltaSitemap: null, deltaStatus: null },
  ];
  const payload = JSON.stringify({ ok: true, cap: 50, total: 4, entries: rows, summary: { whole: 4, today: 4, yesterday: 0, newToday: 0, fixedToday: 0, openIssues: [] } });

  await cdp.js(`(function(){var w=document.getElementById('ickLogWrap');if(w)w.open=true;})()`);
  await new Promise((r) => setTimeout(r, 1200));
  await cdp.js(`window.__ickLogPaint(${payload});`);
  await new Promise((r) => setTimeout(r, 300));
  await cdp.js(`window.__ickLogPaint(${payload});`);
  await new Promise((r) => setTimeout(r, 300));

  const texts = await cdp.js(`(function(){
    var btns = Array.prototype.map.call(document.querySelectorAll('[data-ickdetail]'), function (b) {
      return b.getAttribute('data-ickdetail');
    });
    btns.forEach(function (ix) {
      var b = document.querySelector('[data-ickdetail="' + ix + '"]');
      if (b && b.getAttribute('aria-expanded') === 'false') b.click();
    });
    var out = {};
    btns.forEach(function (ix) {
      var d = document.getElementById('ickDet' + ix);
      out[ix] = d ? d.textContent : '';
    });
    return out;
  })()`);

  // 只看「推送：」之后那截（前面还有「检查历史」，那里也有 ✓200）
  const pushed = String(texts['0'] || '').split('推送：')[1] || '';
  const never = String(texts['3'] || '').split('推送：')[1] || '';
  ok('详情里有「推送：」这一行', String(texts['0'] || '').indexOf('推送：') >= 0, {
    text: String(texts['0'] || '').slice(-70),
  });
  ok('推送历史里能看到成功那次（✓200）', pushed.indexOf('✓200') >= 0, { hit200: pushed.indexOf('✓200') });
  ok('推送历史里能看到被限流那次（✗429）', pushed.indexOf('✗429') >= 0, { hit429: pushed.indexOf('✗429') });
  ok('推送历史按时间顺序（先推的在前）', (function () {
    var a = pushed.indexOf('✗429');
    var b = pushed.indexOf('✓200');
    return a >= 0 && b >= 0 && a < b;
  })(), { order: [pushed.indexOf('✗429'), pushed.indexOf('✓200')] });
  ok('从没推过的地址写「还没推过」', never.indexOf('还没推过') >= 0, { text: never });
  ok('检查历史仍然只统计检查（共记 1 次，推送不算）', String(texts['0'] || '').indexOf('共记 1 次') >= 0, {
    text: String(texts['0'] || '').slice(-90),
  });

  cdp.close();
} else {
  console.log('SKIP UI 断言（线上没有后台口令）');
}

console.log('');
if (bad.length) {
  console.log('FAILED ' + bad.length + ' / ' + (pass + bad.length));
  bad.forEach((n) => console.log('  - ' + n));
  process.exit(1);
}
console.log('ALL OK (' + pass + ')  @' + BASE);
