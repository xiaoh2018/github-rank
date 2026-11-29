import { openCdp } from './lib/cdp.mjs';
import process from 'node:process';
const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = !!process.env.PROBE_BASE;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0;
const bad = [];
const ok = (label, cond, detail) => {
  if (cond) { pass++; console.log('OK   ' + label + (detail ? '  [' + detail + ']' : '')); }
  else { bad.push(label); console.log('FAIL ' + label + (detail ? '  [' + detail + ']' : '')); }
};

if (REMOTE) {
  const html = await (await fetch(BASE + '/admin?v=' + Date.now())).text();
  ok('线上后台有站点校验函数', html.includes('function navValidate') && html.includes('id="navErrSum"'), '');
  ok('线上后台会禁用「保存导航页」并标红', html.includes('tr.bad td') && html.includes('先修掉标红的站点再保存'), '');
} else {
  const cdp = await openCdp({ width: 1440, height: 1000, onEvent: () => {} });
  const js = (e) => cdp.js(e);
  try {
    await cdp.init();
    await cdp.goto(BASE + '/admin', 1500);
    await js("sessionStorage.adminPw='dev';");
    await cdp.send('Page.reload');
    await wait(2400);
    await js("var t=document.querySelector('.side [data-tab=\"nav\"]'); if(t) t.click();");
    await wait(1200);

    const initial = await js("(function(){var s=document.getElementById('navErrSum');var b=document.querySelector('#pane-nav [data-save=\"nav\"]');var rows=document.querySelectorAll('#navAdmin tr[data-g]');return JSON.stringify({has:!!s, sum: s?s.textContent:'', hidden: s?s.hidden:null, bad: document.querySelectorAll('#navAdmin tr.bad').length, disabled: b?b.disabled:null, rows: rows.length});})()");
    const init = JSON.parse(initial);
    ok('打开导航面板就有校验入口（汇总条存在、初始为空）', init.has === true && init.sum === '' && init.hidden === true, initial);
    ok('正常数据时不标红、保存可用', init.bad === 0 && init.disabled === false, 'rows=' + init.rows);

    const typeBad = await js("(function(){var u=document.querySelector('#navAdmin tr[data-g] [data-f=\"url\"]'); u.value='example.com'; u.dispatchEvent(new Event('input',{bubbles:true}));var tr=u.closest('tr');var er=tr.nextElementSibling;var msg=(er&&er.classList.contains('nav-errt'))?er.textContent:'';var b=document.querySelector('#pane-nav [data-save=\"nav\"]');var s=document.getElementById('navErrSum');return JSON.stringify({bad: tr.classList.contains('bad'), msg: msg, disabled: b?b.disabled:null, title: b?b.title:'', sum: s?s.textContent:''});})()");
    const tb = JSON.parse(typeBad);
    ok('网址写成 example.com 立刻标红并说明要 http(s)', tb.bad === true && tb.msg.includes('http'), typeBad);
    ok('有错时「保存导航页」被禁用并说明原因', tb.disabled === true && tb.title.includes('先修掉标红的站点'), typeBad);
    ok('顶部汇总条点出「1 个站点有问题」', tb.sum.includes('1 个站点有问题'), tb.sum);

    const fixed = await js("(function(){var u=document.querySelector('#navAdmin tr[data-g] [data-f=\"url\"]'); u.value='https://example.com/tool'; u.dispatchEvent(new Event('input',{bubbles:true}));var b=document.querySelector('#pane-nav [data-save=\"nav\"]');var s=document.getElementById('navErrSum');return JSON.stringify({bad: document.querySelectorAll('#navAdmin tr.bad').length, disabled: b?b.disabled:null, sum: s?s.textContent:'', hidden: s?s.hidden:null});})()");
    const fx = JSON.parse(fixed);
    ok('改回正确网址后红边消失、计数归零', fx.bad === 0 && fx.sum === '', fixed);
    ok('修好后保存按钮恢复可用', fx.disabled === false, JSON.stringify(fx));

    const longName = await js("(function(){var n=document.querySelector('#navAdmin tr[data-g] [data-f=\"name\"]'); n.value='x'.repeat(41); n.dispatchEvent(new Event('input',{bubbles:true}));var tr=n.closest('tr');var er=tr.nextElementSibling;var msg=(er&&er.classList.contains('nav-errt'))?er.textContent:'';return JSON.stringify({bad: tr.classList.contains('bad'), msg: msg});})()");
    const ln = JSON.parse(longName);
    ok('名称超过 40 字也会标红', ln.bad === true && ln.msg.includes('最多 40'), longName);

    await js("(function(){var n=document.querySelector('#navAdmin tr[data-g] [data-f=\"name\"]'); n.value='示例站点'; n.dispatchEvent(new Event('input',{bubbles:true}));})()");
    await wait(300);
    await js("var n2=document.querySelector('#navAdmin tr[data-g] [data-f=\"name\"]'); if(n2){n2.value=n2.defaultValue||n2.value;}");
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await wait(600);
    const narrow = await js("JSON.stringify({sw:document.documentElement.scrollWidth, cw:document.documentElement.clientWidth})");
    ok('390 下导航面板不横向溢出', JSON.parse(narrow).sw <= JSON.parse(narrow).cw, narrow);
    await cdp.send('Emulation.clearDeviceMetricsOverride');
  } finally {
    await cdp.close();
  }
}

console.log('\nALL OK (' + pass + ')  @' + BASE);
if (bad.length) { console.log('FAILED: ' + bad.join(' / ')); process.exit(1); }