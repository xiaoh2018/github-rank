// 门禁：收录「定时自查」面板显示下次自动运行时间 + 上次运行结果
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

const html = await (await fetch(BASE + '/admin?v=' + Date.now())).text();
ok('后台有「下次运行」这一行（#cronNext）', html.indexOf('id="cronNext"') > 0);
ok('有 cronNextPaint 实现', html.indexOf('function cronNextPaint') > 0);

if (REMOTE) {
  ok('线上会说「下次自动运行」与「北京时间」', html.indexOf('下次自动运行') > 0 && html.indexOf('北京时间') > 0);
} else {
  const pw = JSON.stringify({ password: 'dev' });
  const cron = await (await fetch(BASE + '/api/index-cron', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: pw,
  })).json();
  ok('手动跑一次定时自查能成功', cron && cron.ok === true && cron.checked >= 1, { checked: cron.checked });

  const nx = cron.next ? new Date(cron.next) : null;
  ok('返回下次运行时间（01:00 UTC）', !!nx && nx.getUTCHours() === 1 && nx.getUTCMinutes() === 0, cron.next ? nx.toISOString() : null);
  ok('下次运行时间在未来 24 小时内', !!nx && nx.getTime() > Date.now() && nx.getTime() - Date.now() <= 86400000 + 60000, nx ? Math.round((nx.getTime() - Date.now()) / 3600000) + 'h' : null);
  ok('回了这次的运行结果', !!(cron.last && cron.last.at && cron.last.checked >= 1), cron.last);

  const log = await (await fetch(BASE + '/api/index-log', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: pw,
  })).json();
  ok('/api/index-log 带上 cron 状态', !!(log.cron && log.cron.last && log.cron.last.checked >= 1 && log.cron.next), log.cron);

  const cdp = await openCdp({ width: 1440, height: 1000 });
  await cdp.send('Page.navigate', { url: BASE + '/admin' });
  await new Promise((r) => setTimeout(r, 1200));
  await cdp.js(`(function(){ sessionStorage.setItem('adminPw','dev'); return 1; })()`);
  await cdp.send('Page.reload');
  await new Promise((r) => setTimeout(r, 1600));
  await cdp.js(`(function(){ var b = document.querySelector('.side [data-tab="submit"]'); if (b) b.click(); return 1; })()`);
  await new Promise((r) => setTimeout(r, 500));
  await cdp.js(`(function(){ var d = document.getElementById('cronWrap'); if (d) d.open = true; return 1; })()`);
  await new Promise((r) => setTimeout(r, 900));
  const ui = await cdp.js(`(function(){
    var e = document.getElementById('cronNext');
    return { text: e ? e.textContent.trim() : '' };
  })()`);
  ok('面板写着「下次自动运行 + 北京时间」', /下次自动运行：/.test(ui.text) && /北京时间/.test(ui.text), ui.text);
  ok('面板写着上次运行查了几条', /上次运行：/.test(ui.text) && /查了 \d+ 条/.test(ui.text), ui.text);

  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cdp.send('Page.reload');
  await new Promise((r) => setTimeout(r, 1500));
  await cdp.js(`(function(){ var b = document.querySelector('.side [data-tab="submit"]'); if (b) b.click(); return 1; })()`);
  await new Promise((r) => setTimeout(r, 400));
  await cdp.js(`(function(){ var d = document.getElementById('cronWrap'); if (d) d.open = true; return 1; })()`);
  await new Promise((r) => setTimeout(r, 800));
  const mob = await cdp.js(`(function(){
    var e = document.getElementById('cronNext');
    var r = e ? e.getBoundingClientRect() : { width: 0 };
    return { w: Math.round(r.width), sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth };
  })()`);
  ok('390 下这一行不撑破面板', mob.w > 100 && mob.sw <= mob.cw + 1, mob);

  await cdp.close();
}

if (bad.length) {
  console.log('\n' + bad.length + ' 项失败');
  process.exit(1);
}
console.log('\nALL OK (' + pass + ')  @' + BASE);