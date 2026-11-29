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
  ok('线上后台有「列表卡片」预览的实现', html.includes('function prevCardHtml') && html.includes('pc-sum'), '');
  ok('线上后台的卡片预览带两行截断样式', html.includes('-webkit-line-clamp:2') && html.includes('.prev-card .pc-title'), '');
} else {
  const cdp = await openCdp({ width: 1440, height: 900, onEvent: () => {} });
  const js = (e) => cdp.js(e);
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
    const blank = await js("(function(){var c=document.getElementById('prevCard'); return JSON.stringify({has:!!c, title: c?c.querySelector('.pc-title').textContent:'', sum: c?c.querySelector('.pc-sum').textContent:''});})()");
    const b = JSON.parse(blank);
    ok('打开写文章时预览里就有一张列表卡片', b.has === true, blank);
    ok('标题空着时卡片明说「标题还没写」', b.title.includes('标题还没写'), b.title);
    ok('摘要空着时卡片提示「留空会用正文开头」且提到截断', b.sum.includes('正文开头') && b.sum.includes('截断'), b.sum);

    const typed = await js("(function(){ var t=document.getElementById('artTitleIn'); t.value='校验用的标题：预览卡片'; t.dispatchEvent(new Event('input',{bubbles:true})); var s=document.getElementById('artSummary'); s.value=" + JSON.stringify('这是一段很长很长的摘要，用来验证列表卡片里的两行截断到底有没有生效，如果没生效就会整整铺满三行甚至四行，看起来就不像真实的列表卡片了；再补一点字数确保它超过两行。') + "; s.dispatchEvent(new Event('input',{bubbles:true})); var c=document.getElementById('prevCard'); var sum=c.querySelector('.pc-sum'); return JSON.stringify({title:c.querySelector('.pc-title').textContent, sumH: sum.getBoundingClientRect().height, lineH: parseFloat(getComputedStyle(sum).lineHeight), clamp: getComputedStyle(sum).webkitLineClamp});})()");
    const t = JSON.parse(typed);
    ok('改标题后卡片标题同步', t.title.includes('校验用的标题'), t.title);
    ok('长摘要在卡片里被截到两行', t.sumH <= t.lineH * 2 + 2, 'sumH=' + Math.round(t.sumH) + ' lineH=' + t.lineH + ' clamp=' + t.clamp);

    const meta = await js("(function(){ var c=document.getElementById('artCategory'); if(c){ c.value='技术'; c.dispatchEvent(new Event('change',{bubbles:true})); } var d=document.getElementById('artDate'); if(d){ d.value='2026-05-01'; d.dispatchEvent(new Event('input',{bubbles:true})); } var card=document.getElementById('prevCard'); var ms=card.querySelectorAll('.pc-meta'); var last=ms[ms.length-1]; return JSON.stringify({tag:(card.querySelector('.pc-tag')||{}).textContent||'', meta: last.textContent.replace(/\\s+/g,' ').trim()});})()");
    const m = JSON.parse(meta);
    ok('选分类后卡片显示分类胶囊', m.tag.includes('技术'), m.tag);
    ok('卡片里有日期与预计阅读时长', /2026-05-01/.test(m.meta) && /分钟读完/.test(m.meta), m.meta);

    const cover = await js("(function(){ var i=document.getElementById('artCover'); if(!i) return JSON.stringify({skip:true}); i.value='https://example.com/a.png'; i.dispatchEvent(new Event('input',{bubbles:true})); var img=document.querySelector('#prevCard .pc-cover'); return JSON.stringify({src: img?img.getAttribute('src'):null});})()");
    const cv = JSON.parse(cover);
    ok('填封面地址后卡片出现封面图', cv.skip === true || cv.src === 'https://example.com/a.png', cover);

    const hidden = await js("(function(){ document.getElementById('artPreviewBtn').click(); var g=document.querySelector('#artDlg .art-grid'); var c=document.getElementById('prevCard'); return JSON.stringify({off: g.classList.contains('preview-off'), visible: !!(c && c.offsetParent), label: document.getElementById('artPreviewBtn').textContent});})()");
    const hd = JSON.parse(hidden);
    ok('点「隐藏预览」整块卡片跟着收起', hd.off === true && hd.visible === false, hidden);
    ok('按钮文案变成「显示预览」', hd.label.includes('显示'), hd.label);

    await js("document.getElementById('artPreviewBtn').click();");
    await wait(300);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await wait(500);
    const narrow = await js("(function(){ var g=document.querySelector('#artDlg .art-grid'); var c=document.getElementById('prevCard'); var sw=document.documentElement.scrollWidth, cw=document.documentElement.clientWidth; return JSON.stringify({off:g.classList.contains('preview-off'), cardW: c?Math.round(c.getBoundingClientRect().width):0, sw:sw, cw:cw});})()");
    const nr = JSON.parse(narrow);
    ok('390 下对话框不横向溢出（卡片跟着收窄）', nr.sw <= nr.cw && (nr.off === true || nr.cardW <= 360), narrow);
  } finally {
    await js("var d=document.getElementById('artDlg'); if(d&&d.open) d.close();").catch(() => {});
    await cdp.close();
  }
}

console.log('\nALL OK (' + pass + ')  @' + BASE);
if (bad.length) { console.log('FAILED: ' + bad.join(' / ')); process.exit(1); }