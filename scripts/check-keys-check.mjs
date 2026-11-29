import { openCdp } from './lib/cdp.mjs';
import process from 'node:process';
const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = !!process.env.PROBE_BASE;
const PW = process.env.ADMIN_PW || 'dev';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0;
const bad = [];
const ok = (label, cond, detail) => {
  if (cond) { pass++; console.log('OK   ' + label + (detail ? '  [' + detail + ']' : '')); }
  else { bad.push(label); console.log('FAIL ' + label + (detail ? '  [' + detail + ']' : '')); }
};

if (REMOTE) {
  const html = await (await fetch(BASE + '/admin?v=' + Date.now())).text();
  ok('线上后台有「密钥自检」卡', html.includes('id="keysCheckBox"') && html.includes('id="keysReload"'), '');
  ok('线上后台有渲染与复制实现', html.includes('function keysCheckPaint') && html.includes('function loadKeysCheck') && html.includes('data-copy'), '');
} else {
  const health = await (await fetch(BASE + '/api/health?v=' + Date.now())).json();
  const key = (health.submit || {}).indexNowKey || '';
  const cdp = await openCdp({ width: 1440, height: 1000, onEvent: () => {} });
  const js = (e) => cdp.js(e);
  try {
    await cdp.init();
    await cdp.goto(BASE + '/admin', 1500);
    await js("sessionStorage.adminPw='" + PW + "';");
    await cdp.send('Page.reload');
    await wait(2400);
    await js("var t=document.querySelector('.side [data-tab=\"keys\"]'); if(t) t.click();");
    await wait(1200);

    const info = await js("(function(){var b=document.getElementById('keysCheckBox');var rows=b?b.querySelectorAll('.kc-item'):[];var out=[];for(var i=0;i<rows.length;i++){out.push({name:(rows[i].querySelector('b')||{}).textContent||'',text:(rows[i].querySelector('small')||{}).textContent||'',dot:(rows[i].querySelector('.dot')||{}).className||'',copy:!!rows[i].querySelector('[data-copy]')});}return JSON.stringify({n:rows.length,rows:out});})()");
    const d = JSON.parse(info);
    ok('「密钥自检」有 7 行', d.n === 7, 'n=' + d.n);
    const byName = (n) => d.rows.filter((r) => r.name === n)[0] || {};
    ok('IndexNow Key 行显示了 key 与来源', (byName('IndexNow Key').text || '').indexOf(key) === 0 && /后台填的|环境变量|自动生成/.test(byName('IndexNow Key').text || ''), JSON.stringify(byName('IndexNow Key')));
    ok('key 文件行说清能不能访问', /可访问且内容一致|打不开或内容不对/.test(byName('key 文件').text || ''), JSON.stringify(byName('key 文件')));
    ok('key 文件行给的是 /<key>.txt 地址', (byName('key 文件').text || '').indexOf('/' + key + '.txt') >= 0, '');
    ok('百度密钥行说清有没有配', /已配置|没配/.test(byName('百度准入密钥').text || ''), JSON.stringify(byName('百度准入密钥')));
    ok('定时令牌行说清有没有配', /已配置|还没配/.test(byName('定时自查令牌').text || ''), JSON.stringify(byName('定时自查令牌')));
    ok('站点数据行给了多久之前 + sitemap 复制', /分钟前|小时前/.test(byName('站点数据').text || '') && byName('站点数据').copy === true, JSON.stringify(byName('站点数据')));
    ok('状态点有 ok/warn 区分', d.rows.some((r) => /dot ok/.test(r.dot)) && d.rows.some((r) => /dot (warn|dot-wait)/.test(r.dot)), '');

    const copy = await js("(function(){var b=document.querySelector('#keysCheckBox [data-copy]');if(!b)return 'no-btn';var v=b.getAttribute('data-copy');b.click();return v;})()");
    ok('点「复制」有东西可复制', typeof copy === 'string' && copy.length > 8, copy.slice(0, 60));

    await js("(function(){var b=document.getElementById('keysReload');if(b)b.click();return 1;})()");
    await wait(1200);
    const again = await js("(function(){return document.querySelectorAll('#keysCheckBox .kc-item').length;})()");
    ok('「重新检查」后仍是 7 行（不是空白）', Number(again) === 7, String(again));

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await wait(600);
    const narrow = await js("(function(){return JSON.stringify({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth});})()");
    const nw = JSON.parse(narrow);
    ok('390 下不横向溢出', nw.sw === nw.cw, narrow);
  } finally {
    try { await cdp.close(); } catch (e) {}
  }
}

console.log('');
if (bad.length) { console.log(bad.length + ' 项失败'); process.exit(1); }
console.log(pass + ' 项通过');