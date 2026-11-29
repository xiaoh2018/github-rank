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
  ok('线上后台有正文统计条', html.includes('id="artStats"') && html.includes('bindArtStats'), '');
  ok('线上后台有大纲与跳转', html.includes('id="artOutlineWrap"') && html.includes('bo-item') && html.includes('id="artOutCount"'), '');
} else {
  const cdp = await openCdp({ width: 1440, height: 900, onEvent: () => {} });
  const js = (e) => cdp.js(e);
  const say = (v) => (v && typeof v === 'object' && v.__err ? 'JS错误: ' + v.__err : JSON.stringify(v));
  try {
    await cdp.init();
    await cdp.goto(BASE + '/admin', 1500);
    await js("sessionStorage.adminPw='dev';");
    await cdp.send('Page.reload');
    await wait(2200);
    await js("var t=document.querySelector('.side [data-tab=\"articles\"]'); if(t) t.click();");
    await wait(600);
    await js("document.getElementById('artNew').click();");
    await wait(700);

    const bl = await js("(function(){var s=document.getElementById('artStats');return {txt:s.textContent.trim(), live:s.getAttribute('aria-live')};})()");
    ok('打开写文章时统计条写「还没写正文」', bl && bl.txt === '还没写正文', say(bl));
    ok('统计条带 aria-live（写的时候不打断键盘）', bl && bl.live === 'polite', say(bl));

    const NL = 'String.fromCharCode(10)';
    const body =
      "'第一段有十个字'" + ' + ' + NL + ' + ' + NL + " + '第二段'" + ' + ' + NL + ' + ' + NL +
      " + '## 一节标题'" + ' + ' + NL + ' + ' + NL + " + '### 小节标题'" + ' + ' + NL + ' + ' + NL + " + '收尾'";
    const set1 = await js(
      "(function(){var b=document.getElementById('artBody'); b.value=" + body + "; b.dispatchEvent(new Event('input',{bubbles:true})); return {len:b.value.length};})()"
    );
    if (set1 && set1.__err) console.log('setter err', set1.__err);
    await wait(450);
    const st = await js("(function(){var s=document.getElementById('artStats');return {txt:s.textContent.trim()};})()");
    ok('统计条给出字数 / 段数 / 阅读时长', !!st && /字/.test(st.txt) && /段/.test(st.txt) && /分钟读完/.test(st.txt), say(st));

    const ol = await js("(function(){var w=document.getElementById('artOutlineWrap');var l=document.getElementById('artOutline');var c=document.getElementById('artOutCount');var items=l.querySelectorAll('.bo-item');return {hidden:w.hidden, n:items.length, cnt:c.textContent, first: items[0]?items[0].textContent:'', lv3:l.querySelectorAll('.bo-lv3').length};})()");
    ok('有 ## / ### 时列出大纲（2 条）', !!ol && ol.hidden === false && ol.n === 2, say(ol));
    ok('大纲条目显示标题文本（去掉 # 号）', !!ol && ol.first === '一节标题', say(ol));
    ok('### 的条目缩进一级', !!ol && ol.lv3 === 1, say(ol));

    const jp = await js("(function(){var b=document.getElementById('artBody');var items=document.querySelectorAll('#artOutline .bo-item');items[1].click();return {sel:b.selectionStart, focused:document.activeElement===b};})()");
    ok('点大纲跳到那一段（光标落点 > 0 且正文拿到焦点）', !!jp && jp.sel > 0 && jp.focused === true, say(jp));

    await js("(function(){var b=document.getElementById('artBody'); b.value='没有小标题的正文'; b.dispatchEvent(new Event('input',{bubbles:true})); return 1;})()");
    await wait(450);
    const hid = await js("(function(){return {hidden:document.getElementById('artOutlineWrap').hidden};})()");
    ok('没有小标题时大纲整块收起', !!hid && hid.hidden === true, say(hid));

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await wait(500);
    const nr = await js("(function(){var s=document.getElementById('artStats');var r=s.getBoundingClientRect();return {w:Math.round(r.width), sw:document.documentElement.scrollWidth, cw:document.documentElement.clientWidth};})()");
    ok('390 下统计条不把页面撑横', !!nr && nr.sw <= nr.cw && nr.w > 100, say(nr));
  } finally {
    await cdp.close();
  }
}
console.log('');
console.log(pass + ' 项通过' + (bad.length ? '，' + bad.length + ' 项失败：' + bad.join(' / ') : ''));
process.exit(bad.length ? 1 : 0);