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
  ok('线上后台有「只看有问题的」筛选与判定函数', html.includes('function ickIsBad') && html.includes('id = "ickOnlyBad"'), '');
  ok('线上后台有「把有问题的填进批量框」', html.includes('function ickTableTools') && html.includes('ickFillBad'), '');
} else {
  const cdp = await openCdp({ width: 1440, height: 1000, onEvent: () => {} });
  const js = (e) => cdp.js(e);
  try {
    await cdp.init();
    await cdp.goto(BASE + '/admin', 1500);
    await js("sessionStorage.adminPw='" + PW + "';");
    await cdp.send('Page.reload');
    await wait(2400);
    await js("var t=document.querySelector('.side [data-tab=\"submit\"]'); if(t) t.click();");
    await wait(1000);
    await js("var d=document.querySelector('details.ick-batch'); if(d) d.open=true;");
    await js("(function(){var b=document.getElementById('ickBatch');b.value='/\\n/nope-badfilter-404';b.dispatchEvent(new Event('input',{bubbles:true}));var x=document.getElementById('ickBatchRun');x.click();return 1;})()".replace("\\\\n", "\\n"));
    await wait(3500);

    const st = await js("(function(){var cb=document.getElementById('ickOnlyBad');var f=document.getElementById('ickFillBad');var rows=document.querySelectorAll('#ickTable tbody tr');return JSON.stringify({cb:!!cb,label:cb?cb.parentNode.textContent.trim():'',fill:f?f.textContent:'',fillDisabled:f?f.disabled:null,rows:rows.length});})()");
    const s1 = JSON.parse(st);
    ok('批量结果有「只看有问题的（K）」', s1.cb === true && /只看有问题的（\d+）/.test(s1.label), st);
    ok('K 与实际坏行数一致（这批 1 条坏）', s1.label.indexOf('（1）') > 0, s1.label);
    ok('有「把 N 条有问题的填进批量框」按钮且可用', /把 1 条有问题的填进批量框/.test(s1.fill) && s1.fillDisabled === false, st);
    ok('默认显示全部 2 行', s1.rows === 2, 'rows=' + s1.rows);

    await js("(function(){var cb=document.getElementById('ickOnlyBad');cb.checked=true;cb.dispatchEvent(new Event('change',{bubbles:true}));return 1;})()");
    await wait(600);
    const f1 = await js("(function(){var rows=document.querySelectorAll('#ickTable tbody tr');var t=document.querySelector('#ickTable tbody tr td');return JSON.stringify({rows:rows.length,first:t?t.textContent:''});})()");
    const n1 = JSON.parse(f1);
    ok('勾上「只看有问题的」只剩坏行', n1.rows === 1 && n1.first.indexOf('nope-badfilter-404') >= 0, f1);

    await js("(function(){var cb=document.getElementById('ickOnlyBad');cb.checked=false;cb.dispatchEvent(new Event('change',{bubbles:true}));return 1;})()");
    await wait(600);
    const f2 = await js("(function(){return document.querySelectorAll('#ickTable tbody tr').length;})()");
    ok('取消勾选恢复全部', Number(f2) === 2, String(f2));

    await js("(function(){var f=document.getElementById('ickFillBad');f.click();return 1;})()");
    await wait(500);
    const filled = await js("(function(){var b=document.getElementById('ickBatch');var o=document.getElementById('ickBadMsg');return JSON.stringify({val:b.value,msg:o?o.textContent:''});})()");
    const fl = JSON.parse(filled);
    ok('点它把坏地址写进批量框', fl.val.indexOf('/nope-badfilter-404') >= 0 && fl.val.indexOf('/') >= 0, filled);
    ok('并给了下一步说明', /已把 1 条有问题的填进/.test(fl.msg), fl.msg);

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await wait(600);
    const narrow = await js("(function(){return JSON.stringify({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth});})()");
    const nw = JSON.parse(narrow);
    ok('390 下工具条不横向溢出', nw.sw === nw.cw, narrow);
  } finally {
    try { await cdp.close(); } catch (e) {}
  }
}

console.log('');
if (bad.length) { console.log(bad.length + ' 项失败'); process.exit(1); }
console.log(pass + ' 项通过');