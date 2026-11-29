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
  ok('线上后台有问答校验函数与汇总条', html.includes('function qaValidate') && html.includes('id="qaErrSum"'), '');
  ok('线上后台标红整行并禁用「保存问答」', html.includes('.qa-errt') && html.includes('先修掉标红的问答再保存'), '');
} else {
  const cdp = await openCdp({ width: 1440, height: 1000, onEvent: () => {} });
  const js = (e) => cdp.js(e);
  try {
    await cdp.init();
    await cdp.goto(BASE + '/admin', 1500);
    await js("sessionStorage.adminPw='dev';");
    await cdp.send('Page.reload');
    await wait(2400);
    await js("var t=document.querySelector('.side [data-tab=\"qa\"]'); if(t) t.click();");
    await wait(1200);

    const initial = await js("(function(){var s=document.getElementById('qaErrSum');var p=document.getElementById('pane-qa');var b=p?p.querySelector('[data-save=\"qa\"]'):null;return JSON.stringify({has:!!s,sum:s?s.textContent:'',bad:document.querySelectorAll('#qaList .qa-row.bad').length,rows:document.querySelectorAll('#qaList .qa-row').length,disabled:b?b.disabled:null});})()");
    const init = JSON.parse(initial);
    ok('问答面板有校验汇总条，正常数据不标红', init.has === true && init.sum === '' && init.bad === 0 && init.rows >= 5, initial);
    ok('正常数据时「保存问答」可用', init.disabled === false, initial);

    const emptyQ = await js("(function(){var r=document.querySelector('#qaList .qa-row');var q=r.querySelector('.qa-q');q.setAttribute('data-orig',q.value);q.value='';q.dispatchEvent(new Event('input',{bubbles:true}));var s=document.getElementById('qaErrSum');var p=document.getElementById('pane-qa');var b=p.querySelector('[data-save=\"qa\"]');var er=r.querySelector('.qa-errt');return JSON.stringify({bad:r.classList.contains('bad'),msg:er?er.textContent:'',sum:s?s.textContent:'',disabled:b?b.disabled:null,title:b?b.title:''});})()");
    const eq = JSON.parse(emptyQ);
    ok('问题为空时那一行立刻标红并说明', eq.bad === true && eq.msg.includes('问题不能为空'), emptyQ);
    ok('汇总条点出「1 条有问题」', eq.sum.includes('1 条有问题'), eq.sum);
    ok('有错时「保存问答」被禁用并说明原因', eq.disabled === true && eq.title.includes('先修掉标红的问答'), emptyQ);

    const emptyA = await js("(function(){var r=document.querySelector('#qaList .qa-row');var q=r.querySelector('.qa-q');q.value='这个榜单多久更新一次？';q.dispatchEvent(new Event('input',{bubbles:true}));var a=r.querySelector('.qa-a');a.setAttribute('data-orig',a.value);a.value='';a.dispatchEvent(new Event('input',{bubbles:true}));var er=r.querySelector('.qa-errt');return JSON.stringify({msg:er?er.textContent:'',bad:r.classList.contains('bad')});})()");
    const ea = JSON.parse(emptyA);
    ok('答案为空时说明改成「答案不能为空」', ea.bad === true && ea.msg.includes('答案不能为空'), emptyA);

    const shortQ = await js("(function(){var r=document.querySelector('#qaList .qa-row');var q=r.querySelector('.qa-q');q.value='更新';q.dispatchEvent(new Event('input',{bubbles:true}));var a=r.querySelector('.qa-a');a.value=a.getAttribute('data-orig')||'至少五个字';a.dispatchEvent(new Event('input',{bubbles:true}));var er=r.querySelector('.qa-errt');return JSON.stringify({msg:er?er.textContent:'',bad:r.classList.contains('bad')});})()");
    const sq = JSON.parse(shortQ);
    ok('问题太短（2 个字）时给出「问题太短」', sq.bad === true && sq.msg.includes('问题太短'), shortQ);

    const fixed = await js("(function(){var r=document.querySelector('#qaList .qa-row');var q=r.querySelector('.qa-q');q.value=q.getAttribute('data-orig')||'这个榜单多久更新一次？';q.dispatchEvent(new Event('input',{bubbles:true}));var s=document.getElementById('qaErrSum');var p=document.getElementById('pane-qa');var b=p.querySelector('[data-save=\"qa\"]');return JSON.stringify({bad:document.querySelectorAll('#qaList .qa-row.bad').length,msg:document.querySelectorAll('#qaList .qa-errt').length,sum:s?s.textContent:'',disabled:b?b.disabled:null});})()");
    const fx = JSON.parse(fixed);
    ok('改回合法内容后标红与汇总一起消失、保存恢复', fx.bad === 0 && fx.msg === 0 && fx.sum === '' && fx.disabled === false, fixed);

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await wait(500);
    const narrow = await js("(function(){var s=document.getElementById('qaErrSum');return JSON.stringify({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth,sumW: s?Math.round(s.getBoundingClientRect().width):null});})()");
    const nw = JSON.parse(narrow);
    ok('390 下问答面板不横向溢出', nw.sw === nw.cw, narrow);
  } finally {
    await cdp.close();
  }
}

console.log('');
if (bad.length) { console.log(bad.length + ' 项失败'); process.exit(1); }
console.log(pass + ' 项通过');