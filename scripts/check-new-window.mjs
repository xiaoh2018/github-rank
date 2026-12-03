// 门禁：导航/文章链接能新窗口打开 + 文章正文是 VuePress 口径的排版
// 本地：真浏览器；线上：只看源码里的 href 与 href 约定（后台口令无关）
import { openCdp, runner } from './lib/cdp.mjs';

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = !!process.env.PROBE_BASE;
const rows = [];

if (REMOTE) {
  const html = await (await fetch(BASE + '/')).text();
  const nav = html.match(/id="tabRank"[^>]*/);
  rows.push(['首页导航是链接（不是按钮）', /id="tabRank"[^>]*href="\/"/.test(html) || /href="\/"[^>]*id="tabRank"/.test(html), nav ? nav[0].slice(0, 90) : '缺 tabRank']);
  rows.push(['导航带 ?page= 的链接', html.includes('href="/?page=nav"') && html.includes('href="/?page=articles"') && html.includes('href="/?page=faq"'), '']);
  rows.push(['文章卡片标题是真链接', /a\.href\s*=\s*artHref\(/.test(html), '']);
  rows.push(['上下篇是链接（aria-disabled 表示没有）', html.includes('is-off') || html.includes('adl-nb'), '']);
  runner(rows.map(([name, ok, extra]) => ({ name, ok: !!ok, extra })));
  process.exit(rows.some((r) => !r[1]) ? 1 : 0);
}

const cdp = await openCdp({ width: 1440, height: 960 });
await cdp.init({ cacheDisabled: true });
const js = (s) => cdp.js(s);

await cdp.goto(BASE + '/?page=articles', 2400);

const pills = await js(`(function(){
  var out={};
  [['rank','tabRank'],['nav','tabNav'],['art','tabArticles'],['faq','tabFaq']].forEach(function(p){
    var e=document.getElementById(p[1]);
    out[p[0]] = e ? {tag:e.tagName, href:e.getAttribute('href')} : null;
  });
  return out;
})()`);
for (const k of ['rank', 'nav', 'art', 'faq']) {
  rows.push(['导航胶囊 ' + k + ' 是 <a>', !!pills && pills[k] && pills[k].tag === 'A', pills && pills[k] ? pills[k].tag : '缺']);
}
rows.push([
  '四个胶囊的 href',
  !!pills && pills.rank.href === '/' && pills.nav.href === '/?page=nav' && pills.art.href === '/?page=articles' && pills.faq.href === '/?page=faq',
  pills ? [pills.rank.href, pills.nav.href, pills.art.href, pills.faq.href].join(' ') : ''
]);

const ctrl = await js(`(function(){
  var out=[];
  ['tabRank','tabNav','tabArticles','tabFaq'].forEach(function(id){
    var e=document.getElementById(id); if(!e) return;
    var ev=new MouseEvent('click',{bubbles:true,cancelable:true,button:0,ctrlKey:true,metaKey:false});
    e.dispatchEvent(ev);
    out.push(id + ':' + (ev.defaultPrevented ? 'eaten' : 'free'));
  });
  return out;
})()`);
rows.push(['Ctrl 点导航不被吞（浏览器自己开新窗口）', Array.isArray(ctrl) && ctrl.every((x) => /:free$/.test(x)), (ctrl || []).join(' ')]);

const card = await js(`(function(){
  var pick=[].filter.call(document.querySelectorAll('a[data-artpost]'), function(x){return (x.getAttribute('href')||'').indexOf('/articles/')===0;});
  var a=pick[0];
  if(!a) return null;
  var ev=new MouseEvent('click',{bubbles:true,cancelable:true,button:0,ctrlKey:true});
  a.dispatchEvent(ev);
  return {tag:a.tagName, href:a.getAttribute('href'), post:a.getAttribute('data-artpost'), prevented: ev.defaultPrevented};
})()`);
rows.push(['文章卡片标题是 <a> 且有 href', !!card && card.tag === 'A' && !!card.href, card ? card.tag + ' ' + card.href : '缺']);
rows.push(['Ctrl 点文章卡片不被吞', !!card && card.prevented === false, card ? String(card.prevented) : '缺']);
rows.push(['文章卡片 href 是能直接打开的静态页', !!card && /^\/articles\/.+\.html$/.test(card.href || ''), card ? card.href : '缺']);

const slug = card && card.post ? card.post : 'tech/4';
await cdp.goto(BASE + '/?page=articles&post=' + encodeURIComponent(slug), 2400);

const reader = await js(`(function(){
  var d=document.getElementById('artDlg');
  var nav=[].map.call(document.querySelectorAll('#adlNav .adl-nb'),function(e){
    return {tag:e.tagName,cls:e.className,href:e.getAttribute('href'),off:e.getAttribute('aria-disabled')};
  });
  return {open:!!d.open, ariaModal:d.getAttribute('aria-modal'), nb:nav};
})()`);
rows.push(['文章视图打开', !!reader && reader.open === true, reader ? String(reader.open) : '缺']);
// 弹窗的滚动区是 #adlScroll（#artDlgBody 本身不滚动），进度条按它的可滚性显隐。
const scrollState = await js("(function(){var s=document.getElementById('adlScroll'),p=document.getElementById('adlProg');if(!s||!p)return null;var max=s.scrollHeight-s.clientHeight;return {max:max,disp:getComputedStyle(p).display};})()");
rows.push(['正文不用滚动时不显示假的满格进度条', !!scrollState && (scrollState.max > 2 || scrollState.disp === 'none'), scrollState ? scrollState.max + ' ' + scrollState.disp : '缺']);
rows.push(['整页阅读不是模态（无 aria-modal）', !!reader && reader.ariaModal === null, reader ? String(reader.ariaModal) : '缺']);
const links = reader && Array.isArray(reader.nb) ? reader.nb : [];
rows.push(['上下篇有卡片', links.length >= 1, links.length + ' 个']);
rows.push(['有货的上下篇是 <a> 且 href 指回这篇文章路由', links.filter((x) => x.tag === 'A').every((x) => /^\/\?page=articles&post=/.test(x.href || '')), links.map((x) => x.tag + ':' + x.href).join(' ')]);
rows.push(['没货的上下篇是 <span> 且标记 aria-disabled', links.filter((x) => x.tag !== 'A').every((x) => x.off === 'true'), links.filter((x) => x.tag !== 'A').map((x) => x.off).join(' ')]);

const ctrlPrev = await js(`(function(){
  var a=document.querySelector('#adlNav a.adl-nb');
  if(!a) return 'no-link';
  var ev=new MouseEvent('click',{bubbles:true,cancelable:true,button:0,ctrlKey:true});
  a.dispatchEvent(ev);
  return ev.defaultPrevented ? 'eaten' : 'free';
})()`);
rows.push(['Ctrl 点上一篇由浏览器开新窗口', ctrlPrev === 'free' || ctrlPrev === 'no-link', String(ctrlPrev)]);

const typo = await js(`(function(){
  var b=document.querySelector('#artDlgBody');
  if(!b) return null;
  var probe=document.createElement('div');
  probe.id='__probe';
  probe.innerHTML='<h2>标题二</h2><h3>标题三</h3><p>正文</p><blockquote><p>引用</p></blockquote><p><code>inline</code></p><pre><code>block</code></pre><table><thead><tr><th>a</th></tr></thead><tbody><tr><td>1</td></tr><tr><td>2</td></tr></tbody></table><hr>';
  b.appendChild(probe);
  var cs=getComputedStyle(b);
  var h2=getComputedStyle(probe.querySelector('h2'));
  var pre=getComputedStyle(probe.querySelector('pre'));
  var code=getComputedStyle(probe.querySelector('p code'));
  var bq=getComputedStyle(probe.querySelector('blockquote'));
  var tbl=getComputedStyle(probe.querySelector('table'));
  var zebra=getComputedStyle(probe.querySelector('tbody tr:nth-child(2)'));
  var out={fs:cs.fontSize, lh:cs.lineHeight, maxw:cs.maxWidth, h2fs:h2.fontSize, h2bb:h2.borderBottomWidth, preBg:pre.backgroundColor, preColor:pre.color, codeBg:code.backgroundColor, bqBorder:bq.borderLeftWidth, bqBg:bq.backgroundColor, tblDisplay:tbl.display, tblOverflow:tbl.overflow, zebra:zebra.backgroundColor};
  probe.remove();
  return out;
})()`);
rows.push(['正文 16~18px、行高 ≥1.6（跟着字号按钮走）', !!typo && parseFloat(typo.fs) >= 16 && parseFloat(typo.fs) <= 18 && parseFloat(typo.lh) / 16 >= 1.6, typo ? typo.fs + ' / ' + typo.lh : '缺']);
// v379「简化移动端文章阅读」起，弹窗正文不再设固定行宽（由弹窗的文档网格控制），二级标题不再带下划线。
// 这里改为检查这一版设计的实际值，避免排版被无意改回旧样式。
rows.push(['正文不另设固定行宽（宽度由弹窗的文档网格控制）', !!typo && (typo.maxw === 'none' || parseFloat(typo.maxw) <= 780), typo ? typo.maxw : '缺']);
rows.push(['二级标题 22px、无下划线（v379 起的排版）', !!typo && parseFloat(typo.h2bb) === 0 && parseFloat(typo.h2fs) === 22, typo ? typo.h2fs + ' ' + typo.h2bb : '缺']);
rows.push(['代码块深底浅字', !!typo && /rgb\(40, 44, 52\)/.test(typo.preBg || '') && !/rgb\(0, 0, 0\)/.test(typo.preColor || ''), typo ? typo.preBg : '缺']);
rows.push(['行内代码有底色', !!typo && parseFloat(String(typo.codeBg).replace(/[^\d.]/g, '') || '0') >= 0 && typo.codeBg !== 'rgba(0, 0, 0, 0)', typo ? typo.codeBg : '缺']);
rows.push(['表格可横向滚动 + 斑马纹', !!typo && typo.tblDisplay === 'block' && typo.tblOverflow === 'auto' && typo.zebra !== 'rgba(0, 0, 0, 0)', typo ? typo.tblDisplay + ' ' + typo.zebra : '缺']);
rows.push(['引用无左竖线和底色，靠颜色与正文区分（v379 起的排版）', !!typo && parseFloat(typo.bqBorder) === 0 && typo.bqBg === 'rgba(0, 0, 0, 0)', typo ? typo.bqBorder + ' ' + typo.bqBg : '缺']);

const zoomProg = await js("(function(){var p=document.getElementById('adlPlus');for(var i=0;i<4;i++){if(p)p.click();}var prog=document.getElementById('adlProg'),b=document.getElementById('adlScroll');return {max:b.scrollHeight-b.clientHeight, disp:getComputedStyle(prog).display};})()");
const longProg = await js("(function(){var b=document.getElementById('adlScroll'),p=document.getElementById('adlProg');if(!b||!p)return null;var f=document.createElement('div');f.style.height='2000px';document.getElementById('artDlgBody').appendChild(f);b.dispatchEvent(new Event('scroll'));var r={max:b.scrollHeight-b.clientHeight,disp:getComputedStyle(p).display,w:Math.round(p.getBoundingClientRect().width)};f.remove();b.dispatchEvent(new Event('scroll'));r.after=getComputedStyle(p).display;r.afterMax=b.scrollHeight-b.clientHeight;return r;})()");
rows.push(['内容长到要滚动时进度条出现，删掉后按可滚性收回', !!longProg && longProg.max > 500 && longProg.disp !== 'none' && longProg.after === (longProg.afterMax > 2 ? 'block' : 'none'), longProg ? longProg.max + ' ' + longProg.disp + ' -> ' + longProg.after + ' (max ' + longProg.afterMax + ')' : '缺']);

await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await cdp.goto(BASE + '/?page=articles&post=' + encodeURIComponent(slug), 2000);
const m = await js(`(function(){return {sw:document.documentElement.scrollWidth, iw:window.innerWidth, navRight:Math.max.apply(null,[].map.call(document.querySelectorAll('#mainNav .mnav'),function(e){return e.getBoundingClientRect().right;})), open:document.getElementById('artDlg').open};})()`);
rows.push(['390 导航不溢出', !!m && m.navRight <= 390 + 1, m ? 'navRight=' + m.navRight : '缺']);
rows.push(['390 阅读视图仍打开', !!m && m.open === true, m ? String(m.open) : '缺']);

cdp.close();
const bad = runner(rows.map(([name, ok, extra]) => ({ name, ok: !!ok, extra })));
process.exit(bad ? 1 : 0);
