import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const ARTICLE = '/?page=articles&post=tech%2F1';
const PORT = 10080 + Math.floor(Math.random() * 80);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'article-layout-'));
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`,
  '--no-first-run', 'about:blank'
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
let seq = 0;
const pending = new Map();
const rows = [];

async function connect() {
  for (let i = 0; i < 100; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find((item) => item.type === 'page');
      if (page) {
        ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => {
          ws.onopen = resolve;
          ws.onerror = reject;
        });
        ws.onmessage = (event) => {
          const message = JSON.parse(event.data);
          if (message.id && pending.has(message.id)) {
            pending.get(message.id)(message);
            pending.delete(message.id);
          }
        };
        return;
      }
    } catch (error) {}
    await sleep(200);
  }
  throw new Error('CDP 连不上');
}

function send(method, params = {}) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, (message) => {
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const result = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true
  });
  if (result.exceptionDetails) {
    throw new Error(
      (result.exceptionDetails.exception && result.exceptionDetails.exception.description) ||
      result.exceptionDetails.text
    );
  }
  return result.result && result.result.value;
}

async function waitFor(expression, timeout = 25000) {
  for (let elapsed = 0; elapsed < timeout; elapsed += 150) {
    try {
      if (await evaluate(expression)) return true;
    } catch (error) {}
    await sleep(150);
  }
  return false;
}

function check(name, condition, extra = '') {
  rows.push({ name, ok: Boolean(condition), extra });
}

const metrics = `(function(){
  var dialog = document.getElementById('artDlg');
  var main = document.querySelector('.adl-main');
  var aside = document.querySelector('.adl-aside');
  var doc = document.querySelector('.adl-doc');
  var body = document.getElementById('artDlgBody');
  var title = document.querySelector('.adl-ttl h2');
  var h3 = body && document.createElement('h3');
  var h5 = body && body.querySelector('h5');
  var h6 = body && body.querySelector('h6');
  var quote = body && body.querySelector('blockquote');
  var linkRow = body && body.querySelector('ul>li:has(>a:only-child)');
  var linkPara = body && body.querySelector('p:has(>a:only-child)');
  var labelLi = body && body.querySelector('ul>li:has(>strong):has(+li>a),ul>li:only-child:has(strong)');
  if(h3) body.appendChild(h3);
  var h3Size = h3 ? getComputedStyle(h3).fontSize : '';
  if(h3) h3.remove();
  var toc = document.getElementById('adlTocWrap');
  var tocList = toc && toc.querySelector('ol');
  var introNotes = document.getElementById('adlAuthorNotes');
  var info = document.querySelector('.adl-info');
  var related = document.getElementById('artDlgRelated');
  var nav = document.getElementById('adlNav');
  var end = document.querySelector('.adl-end');
  var contact = document.getElementById('contactFab');
  function rect(el){ if(!el) return null; var r=el.getBoundingClientRect(); return {x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height),bottom:Math.round(r.bottom)}; }
  return {
    open: !!(dialog && dialog.open),
    main: rect(main),
    aside: rect(aside),
    doc: rect(doc),
    body: rect(body),
    bodyType: {
      h3: h3Size,
      h5: h5 ? getComputedStyle(h5).fontSize : '',
      h6: h6 ? getComputedStyle(h6).fontSize : '',
      quoteBorder: quote ? getComputedStyle(quote).borderLeftWidth : '',
      quotePadding: quote ? getComputedStyle(quote).paddingLeft : '',
      quoteFont: quote ? getComputedStyle(quote).fontSize : '',
      h5Border: h5 ? getComputedStyle(h5).borderTopWidth : '',
      h2Border: body && body.querySelector('h2') ? getComputedStyle(body.querySelector('h2')).borderBottomWidth : 'n/a',
      linkRowBorder: linkRow ? getComputedStyle(linkRow).borderBottomWidth : '',
      linkParaBorder: linkPara ? getComputedStyle(linkPara).borderBottomWidth : '',
      labelListStyle: labelLi ? getComputedStyle(labelLi).listStyleType : '',
      linkListStyle: linkRow ? getComputedStyle(linkRow).listStyleType : '',
      quoteMargin: quote ? getComputedStyle(quote).marginTop : '',
      tocListStyle: tocList ? getComputedStyle(tocList).listStyleType : '',
      tocMarkers: tocList ? Array.from(tocList.querySelectorAll('li')).map(function (li) { return getComputedStyle(li).listStyleType; }) : [],
      tocCurrentBefore: (tocList && tocList.querySelector('a.is-cur')) ? getComputedStyle(tocList.querySelector('a.is-cur'), '::before').content : '',
      tocHeadingEcho: (function(){
        if (!tocList) return false;
        var numbered = Array.from(body.querySelectorAll('h2,h3,h4,h5,h6')).find(function(h){return /^\s*\d+\uFE0F?\u20E3/.test(h.textContent);});
        if (!numbered) return true;
        var link = tocList.querySelector('a[href="#' + numbered.id + '"]');
        return !!link && link.textContent.trim() === numbered.textContent.replace(/^\s*\d+\uFE0F?\u20E3\s*/, '').trim();
      })(),
      introNoteCount: introNotes ? introNotes.querySelectorAll('blockquote').length : 0,
      introNoteText: introNotes ? introNotes.textContent : '',
      introNoteOpen: !!(introNotes && introNotes.open)
    },
    titleEchoes: body && title ? Array.from(body.querySelectorAll('p,h1,h2,h3,h4,h5,h6')).filter(function(el){
      return !el.hidden && el.textContent.trim() === title.textContent.trim();
    }).length : 0,
    toc: rect(toc),
    related: rect(related),
    relatedVisible: !!(related && !related.hidden),
    relatedReady: related ? related.getAttribute('data-related-ready') : null,
    relatedText: related ? related.innerText : '',
    nav: rect(nav),
    navVisible: !!(nav && !nav.hidden),
    contactDisplay: contact ? getComputedStyle(contact).display : '',
    end: rect(end),
    tocOpen: !!(toc && toc.open),
    infoExists: !!info,
    tocBorder: toc ? getComputedStyle(toc).borderTopWidth : '',
    tocShadow: toc ? getComputedStyle(toc).boxShadow : '',
    tocBtn: document.getElementById('adlTocBtn') ? document.getElementById('adlTocBtn').getAttribute('aria-expanded') : '',
    scrolls: document.getElementById('adlScroll') ? getComputedStyle(document.getElementById('adlScroll')).overflowY : '',
    bodyOverflow: body ? getComputedStyle(body).overflowY : '',
    docSW: document.documentElement.scrollWidth,
    docCW: document.documentElement.clientWidth,
    page: document.body.getAttribute('data-page')
  };
})()`;

(async () => {
  await connect();
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });

  await send('Emulation.setDeviceMetricsOverride', {
    width: 1440, height: 950, deviceScaleFactor: 1, mobile: false
  });
  await send('Page.navigate', { url: BASE + ARTICLE + '&probe=' + Date.now() });
  const desktopReady = await waitFor(
    "document.getElementById('artDlg') && document.getElementById('artDlg').open && document.getElementById('artDlgBody').textContent.trim().length>20"
  );
  const desktopRelatedReady = await waitFor(
    "document.getElementById('artDlgRelated') && document.getElementById('artDlgRelated').getAttribute('data-related-ready') === '1'",
    15000
  );
  await sleep(1000);
  const desktop = await evaluate(metrics);
  check('桌面真实深链打开', desktopReady && desktop.open, desktop);
  check('桌面正文主栏 660px', desktop.main && Math.abs(desktop.main.w - 660) <= 1, desktop.main);
  check('桌面辅助栏 238px', desktop.aside && Math.abs(desktop.aside.w - 238) <= 1, desktop.aside);
  check('桌面双栏并排', desktop.main && desktop.aside && desktop.aside.x >= desktop.main.x + desktop.main.w, {
    main: desktop.main, aside: desktop.aside
  });
  check('桌面目录默认展开且状态同步', desktop.tocOpen === true && desktop.tocBtn === 'true', {
    open: desktop.tocOpen, aria: desktop.tocBtn
  });
  check('桌面不重复显示文章信息卡', desktop.infoExists === false, desktop.infoExists);
  check('桌面目录不使用卡片边框与阴影', desktop.tocBorder === '0px' && desktop.tocShadow === 'none', {
    border: desktop.tocBorder, shadow: desktop.tocShadow
  });
  check('阅读只走外层滚动容器', desktop.scrolls === 'auto' && desktop.bodyOverflow === 'visible', {
    scrolls: desktop.scrolls, bodyOverflow: desktop.bodyOverflow
  });
  check('相关阅读已渲染', desktop.relatedVisible && /相关阅读/.test(desktop.relatedText), desktop.relatedText);
  check('相关阅读异步内容加载完成', desktopRelatedReady && desktop.relatedReady === '1', desktop.relatedReady);
  check('正文首行不重复显示文章标题', desktop.titleEchoes === 0, desktop.titleEchoes);
  check('正文章节标题与列表保持简洁层级', desktop.bodyType.h3 === '22px' && desktop.bodyType.h5 === '20px' && desktop.bodyType.h6 === '16px' && desktop.bodyType.h5Border === '0px' && (desktop.bodyType.h2Border === 'n/a' || desktop.bodyType.h2Border === '0px') && desktop.bodyType.linkRowBorder === '0px' && desktop.bodyType.linkParaBorder === '0px' && desktop.bodyType.labelListStyle === 'none' && desktop.bodyType.linkListStyle === 'none' && desktop.bodyType.tocListStyle === 'none' && Number.parseFloat(desktop.bodyType.quoteMargin) <= 6, desktop.bodyType);
  check('开篇说明折叠但完整保留原文', desktop.bodyType.introNoteCount === 3 && desktop.bodyType.introNoteOpen === false && /先摸工具/.test(desktop.bodyType.introNoteText), {
    count: desktop.bodyType.introNoteCount, open: desktop.bodyType.introNoteOpen
  });
  await evaluate("document.querySelector('#adlAuthorNotes summary').click()");
  await sleep(100);
  const introOpened = await evaluate("document.getElementById('adlAuthorNotes').open");
  check('开篇说明可展开查看', introOpened === true);
  await evaluate("document.querySelector('#adlAuthorNotes summary').click()");
  await sleep(100);
  const introClosed = await evaluate("document.getElementById('adlAuthorNotes').open");
  check('开篇说明可重新收起', introClosed === false);
  check('首页阅读器引用不再显示竖线块', desktop.bodyType.quoteBorder === '0px' && desktop.bodyType.quotePadding === '0px', desktop.bodyType);
  check('正文开头提示以较轻字号呈现', Number.parseFloat(desktop.bodyType.quoteFont) < 16, desktop.bodyType);
  check('继续浏览含上一篇/下一篇', desktop.navVisible, desktop.nav);
  check('桌面无横向溢出', desktop.docSW <= desktop.docCW + 1, [desktop.docSW, desktop.docCW]);
  await evaluate("document.getElementById('adlTocBtn').click()");
  await sleep(100);
  const desktopTocClosed = await evaluate("({open:document.getElementById('adlTocWrap').open,aria:document.getElementById('adlTocBtn').getAttribute('aria-expanded')})");
  check('桌面目录可收起且 aria 状态同步', desktopTocClosed.open === false && desktopTocClosed.aria === 'false', desktopTocClosed);
  await evaluate("document.getElementById('adlTocBtn').click()");
  await sleep(100);
  const desktopTocOpened = await evaluate("({open:document.getElementById('adlTocWrap').open,aria:document.getElementById('adlTocBtn').getAttribute('aria-expanded')})");
  check('桌面目录可重新展开且 aria 状态同步', desktopTocOpened.open === true && desktopTocOpened.aria === 'true', desktopTocOpened);

  await send('Page.navigate', { url: BASE + '/articles/tech/1.html?probe=' + Date.now() });
  const staticReady = await waitFor("document.querySelector('.blistwrap.is-reading .abody') && document.querySelector('.blistwrap.is-reading .abody').textContent.trim().length>20");
  const staticLayout = await evaluate(`(function(){
    var main=document.querySelector('.blistwrap.is-reading .reader-main');
    var aside=document.querySelector('.blistwrap.is-reading .reader-aside');
    var layout=document.querySelector('.blistwrap.is-reading .reader-layout');
    function rect(el){if(!el)return null;var r=el.getBoundingClientRect();return{x:Math.round(r.x),w:Math.round(r.width),right:Math.round(r.right)};}
    return {
      main:rect(main),aside:rect(aside),
      columns:layout?getComputedStyle(layout).gridTemplateColumns:'',
      scrollWidth:document.documentElement.scrollWidth,clientWidth:document.documentElement.clientWidth
    };
  })()`);
  check('独立文章详情正文主栏实测 660px', staticReady && staticLayout && staticLayout.main && Math.abs(staticLayout.main.w - 660) <= 1, staticLayout && staticLayout.main);
  check('独立文章详情辅助目录栏实测 238px', staticReady && staticLayout && staticLayout.aside && Math.abs(staticLayout.aside.w - 238) <= 1, staticLayout && staticLayout.aside);
  check('桌面详情目录栏位于正文右侧且页面不溢出', staticReady && staticLayout && staticLayout.main && staticLayout.aside &&
    staticLayout.aside.x >= staticLayout.main.right && staticLayout.scrollWidth <= staticLayout.clientWidth + 1, staticLayout);
  const staticType = await evaluate(`(function(){
    var body=document.querySelector('.blistwrap.is-reading .abody');
    if(!body) return null;
    var h3=document.createElement('h3');
    body.appendChild(h3);
    var h3Size=getComputedStyle(h3).fontSize;
    h3.remove();
    var h5=body.querySelector('h5'), h6=body.querySelector('h6');
    var quote=body.querySelector('blockquote');
    var linkRow=body.querySelector('ul>li:has(>a:only-child)');
    var linkPara=body.querySelector('p:has(>a:only-child)');
    return {
      h3:h3Size,
      h5:h5?getComputedStyle(h5).fontSize:'',
      h6:h6?getComputedStyle(h6).fontSize:'',
      quoteBorder:quote?getComputedStyle(quote).borderLeftWidth:'',
      quotePadding:quote?getComputedStyle(quote).paddingLeft:'',
      quoteFont:quote?getComputedStyle(quote).fontSize:'',
      h5Border:h5?getComputedStyle(h5).borderTopWidth:'',
      labelListStyle:(body.querySelector('ul>li:has(>strong):has(+li>a),ul>li:only-child:has(strong)')?getComputedStyle(body.querySelector('ul>li:has(>strong):has(+li>a),ul>li:only-child:has(strong)')).listStyleType:''),
      linkListStyle:(body.querySelector('ul>li:has(>a:only-child)')?getComputedStyle(body.querySelector('ul>li:has(>a:only-child)')).listStyleType:''),
      quoteMargin:quote?getComputedStyle(quote).marginTop:'',
      tocListStyle:(document.querySelector('.reader-aside .toc ol')?getComputedStyle(document.querySelector('.reader-aside .toc ol')).listStyleType:''),
      tocMarkers:(function(){var ol=document.querySelector('.reader-aside .toc ol');return ol?Array.from(ol.querySelectorAll('li')).map(function(li){return getComputedStyle(li).listStyleType;}):[];})(),
      tocCurrentBefore:(function(){var a=document.querySelector('.reader-aside .toc a.is-cur');return a?getComputedStyle(a,'::before').content:'';})(),
      tocHeadingEcho:(function(){
        var numbered=Array.from(body.querySelectorAll('h2,h3,h4,h5,h6')).find(function(h){return /^\s*\d+\uFE0F?\u20E3/.test(h.textContent);});
        if(!numbered)return true;
        var link=document.querySelector('.reader-aside .toc a[href="#'+numbered.id+'"]');
        return !!link&&link.textContent.trim()===numbered.textContent.replace(/^\s*\d+\uFE0F?\u20E3\s*/,'').trim();
      })(),
      introNoteCount:(document.getElementById('adlAuthorNotes')?document.getElementById('adlAuthorNotes').querySelectorAll('blockquote').length:0),
      introNoteOpen:!!(document.getElementById('adlAuthorNotes')&&document.getElementById('adlAuthorNotes').open),
      introNoteText:(document.getElementById('adlAuthorNotes')?document.getElementById('adlAuthorNotes').textContent:''),
      linkRowBorder:linkRow?getComputedStyle(linkRow).borderBottomWidth:'',
      linkParaBorder:linkPara?getComputedStyle(linkPara).borderBottomWidth:'',
      scrollWidth:document.documentElement.scrollWidth,
      clientWidth:document.documentElement.clientWidth
    };
  })()`);
  check('独立文章页使用相同的章节层级与清爽列表样式', staticReady && staticType && staticType.h3 === '22px' && staticType.h5 === '20px' && staticType.h6 === '16px' && staticType.h5Border === '0px' && staticType.linkRowBorder === '0px' && staticType.linkParaBorder === '0px' && staticType.labelListStyle === 'none' && staticType.linkListStyle === 'none' && staticType.tocListStyle === 'none' && Number.parseFloat(staticType.quoteMargin) <= 6, staticType);
  check('独立文章页开篇说明折叠且保留原文', staticReady && staticType && staticType.introNoteCount === 3 && staticType.introNoteOpen === false && /先摸工具/.test(staticType.introNoteText), staticType && { count: staticType.introNoteCount, open: staticType.introNoteOpen });
  check('独立文章页引用不再显示竖线块', staticReady && staticType && staticType.quoteBorder === '0px' && staticType.quotePadding === '0px', staticType);
  check('独立文章页开头提示以较轻字号呈现', staticReady && staticType && Number.parseFloat(staticType.quoteFont) < 16, staticType);
  check('独立文章页无横向溢出', staticReady && staticType && staticType.scrollWidth <= staticType.clientWidth + 1, staticType && [staticType.scrollWidth, staticType.clientWidth]);
  const staticHeader = await evaluate(`(function(){
    var nav=document.querySelector('.wrap>header .mainnav');
    var brand=document.querySelector('.wrap>header .brand');
    var returnHome=document.querySelector('.wrap>header .head-actions>a');
    var theme=document.getElementById('btnTheme');
  var readerTheme=document.getElementById('readerTheme');
    var back=document.getElementById('rback');
    function visible(el){return !!el&&getComputedStyle(el).display!=='none'&&el.getBoundingClientRect().width>0;}
  var tr=readerTheme&&readerTheme.getBoundingClientRect();
  var br=back&&back.getBoundingClientRect();
  var header=document.querySelector('.wrap>header');
    return {
      reading:document.body.classList.contains('is-reading'),
      nav:visible(nav),brand:visible(brand),returnHome:visible(returnHome),
    header:header?getComputedStyle(header).display:'',
    theme:visible(readerTheme),themeSize:tr?{w:Math.round(tr.width),h:Math.round(tr.height)}:null,
    back:visible(back),backRect:br?{x:Math.round(br.x),y:Math.round(br.y),right:Math.round(br.right),h:Math.round(br.height)}:null,
    themeRect:tr?{x:Math.round(tr.x),y:Math.round(tr.y),right:Math.round(tr.right),h:Math.round(tr.height)}:null,
    themeLabel:readerTheme?readerTheme.getAttribute('aria-label'):'',
    themeValue:document.documentElement.getAttribute('data-theme')
    };
  })()`);
  check('独立阅读态收起重复品牌/主导航/回榜入口及空头部', staticReady && staticHeader && staticHeader.reading && staticHeader.header === 'none' && !staticHeader.nav && !staticHeader.brand && !staticHeader.returnHome, staticHeader);
  check('独立阅读态将返回与主题入口并置且触控区达标', staticReady && staticHeader && staticHeader.back && staticHeader.theme && staticHeader.themeSize && staticHeader.themeSize.w >= 40 && staticHeader.themeSize.h >= 40 && staticHeader.backRect.h >= 40 && staticHeader.backRect.y === staticHeader.themeRect.y && staticHeader.backRect.right < staticHeader.themeRect.x, staticHeader);
  check('独立阅读态主题入口具有当前状态的无障碍名称', staticReady && staticHeader && staticHeader.themeLabel.includes('当前') && staticHeader.themeValue, staticHeader);
  await evaluate("document.getElementById('readerTheme').click()");
  const themeChanged = await evaluate("({theme:document.documentElement.getAttribute('data-theme'),label:document.getElementById('readerTheme').getAttribute('aria-label'),listLabel:document.getElementById('btnTheme').getAttribute('aria-label')})");
  check('阅读态切换主题后列表入口同步状态', themeChanged && themeChanged.theme !== staticHeader.themeValue && themeChanged.label === themeChanged.listLabel, themeChanged);
  check('独立目录 marker 与当前箭头均不重复', staticReady && staticType && staticType.tocMarkers.length > 0 && staticType.tocMarkers.every(function(x){return x==='none';}) && staticType.tocCurrentBefore === 'none' && staticType.tocHeadingEcho, staticType && {
    markers:staticType.tocMarkers,currentBefore:staticType.tocCurrentBefore,headingEcho:staticType.tocHeadingEcho
  });

  await send('Page.navigate', { url: BASE + '/articles?probe=' + Date.now() });
  const listReady = await waitFor("document.querySelector('.blistwrap') && !document.querySelector('.blistwrap').classList.contains('is-reading')");
  const listHeader = await evaluate(`(function(){
    return {
      reading:document.body.classList.contains('is-reading'),
      brand:getComputedStyle(document.querySelector('.wrap>header .brand')).display,
      nav:getComputedStyle(document.querySelector('.wrap>header .mainnav')).display,
      returnHome:getComputedStyle(document.querySelector('.wrap>header .head-actions>a')).display
    };
  })()`);
  check('返回文章列表后完整站点导航恢复', listReady && !listHeader.reading && listHeader.brand !== 'none' && listHeader.nav !== 'none' && listHeader.returnHome !== 'none', listHeader);

  await send('Emulation.setDeviceMetricsOverride', {
    width: 390, height: 844, deviceScaleFactor: 2, mobile: true
  });
  await send('Page.navigate', { url: BASE + '/articles/tech/1.html?probe=' + Date.now() });
  const staticMobileReady = await waitFor("document.body.classList.contains('is-reading') && document.querySelector('.blistwrap.is-reading .abody')");
  const staticMobile = await evaluate(`(function(){
    var header=document.querySelector('.wrap>header');
    var nav=document.querySelector('.wrap>header .mainnav');
    var theme=document.getElementById('readerTheme');
    var back=document.getElementById('rback');
    var main=document.querySelector('.blistwrap.is-reading .reader-main');
    var aside=document.querySelector('.blistwrap.is-reading .reader-aside');
    var body=document.querySelector('.blistwrap.is-reading .abody');
    var toc=document.getElementById('rToc');
    var t=theme&&theme.getBoundingClientRect(), b=back&&back.getBoundingClientRect();
    var m=main&&main.getBoundingClientRect(), a=aside&&aside.getBoundingClientRect(), c=body&&body.getBoundingClientRect();
    return {
      reading:document.body.classList.contains('is-reading'),
      headerDisplay:header?getComputedStyle(header).display:'',
      nav:getComputedStyle(nav).display,
      navWidth:nav?Math.round(nav.getBoundingClientRect().width):0,
      theme:t?{w:Math.round(t.width),h:Math.round(t.height)}:null,
      back:b?{w:Math.round(b.width),h:Math.round(b.height)}:null,
      main:m?{y:Math.round(m.y),bottom:Math.round(m.bottom)}:null,
      aside:a?{y:Math.round(a.y),bottom:Math.round(a.bottom)}:null,
      body:c?{y:Math.round(c.y),bottom:Math.round(c.bottom)}:null,
      tocOpen:!!(toc&&toc.open),
      sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth
    };
  })()`);
  check('390 独立阅读页头部精简且返回/主题可触达', staticMobileReady && staticMobile && staticMobile.reading && staticMobile.headerDisplay === 'none' && staticMobile.navWidth === 0 && staticMobile.theme && staticMobile.theme.w >= 40 && staticMobile.theme.h >= 40 && staticMobile.back && staticMobile.back.w > 0 && staticMobile.back.h >= 40, staticMobile);
  check('390 独立阅读页正文在目录之前且目录默认收起', staticMobileReady && staticMobile && staticMobile.body && staticMobile.aside &&
    staticMobile.body.bottom <= staticMobile.aside.y + 1 && staticMobile.tocOpen === false, staticMobile);
  check('390 独立阅读页无横向溢出', staticMobileReady && staticMobile && staticMobile.sw <= staticMobile.cw + 1, staticMobile);

  await send('Page.navigate', { url: BASE + ARTICLE + '&probe=' + Date.now() });
  const mobileReady = await waitFor(
    "document.getElementById('artDlg') && document.getElementById('artDlg').open && document.getElementById('artDlgBody').textContent.trim().length>20"
  );
  const mobileRelatedReady = await waitFor(
    "document.getElementById('artDlgRelated') && document.getElementById('artDlgRelated').getAttribute('data-related-ready') === '1'",
    15000
  );
  await sleep(800);
  const mobile = await evaluate(metrics);
  check('390 真实深链打开', mobileReady && mobile.open);
  check('390 相关阅读异步内容加载完成', mobileRelatedReady && mobile.relatedReady === '1', mobile.relatedReady);
  check('390 正文首行不重复显示文章标题', mobile.titleEchoes === 0, mobile.titleEchoes);
  check('390 正文优先于目录', mobile.body && mobile.toc && mobile.body.bottom <= mobile.toc.y + 1, {
    body: mobile.body, toc: mobile.toc
  });
  check('390 目录默认收起', mobile.tocOpen === false && mobile.tocBtn === 'false', {
    open: mobile.tocOpen, aria: mobile.tocBtn
  });
  check('390 开篇说明默认收起且正文内容完整', mobile.bodyType.introNoteCount === 3 && mobile.bodyType.introNoteOpen === false && /先摸工具/.test(mobile.bodyType.introNoteText), {
    count: mobile.bodyType.introNoteCount, open: mobile.bodyType.introNoteOpen
  });
  await evaluate("document.getElementById('adlTocBtn').click()");
  await sleep(100);
  const mobileTocOpened = await evaluate("({open:document.getElementById('adlTocWrap').open,aria:document.getElementById('adlTocBtn').getAttribute('aria-expanded')})");
  check('390 目录可展开且 aria 状态同步', mobileTocOpened.open === true && mobileTocOpened.aria === 'true', mobileTocOpened);
  await evaluate("document.getElementById('adlTocBtn').click()");
  await sleep(100);
  const mobileTocClosed = await evaluate("({open:document.getElementById('adlTocWrap').open,aria:document.getElementById('adlTocBtn').getAttribute('aria-expanded')})");
  check('390 目录可收起且 aria 状态同步', mobileTocClosed.open === false && mobileTocClosed.aria === 'false', mobileTocClosed);
  check('390 不重复显示文章信息卡', mobile.infoExists === false, mobile.infoExists);
  check('390 目录在相关阅读之前', mobile.toc && mobile.related && mobile.toc.y < mobile.related.y, {
    toc: mobile.toc, related: mobile.related
  });
  check('390 阅读时联系悬浮按钮不遮挡正文', mobile.contactDisplay === 'none', mobile.contactDisplay);
  check('390 相关阅读在继续浏览之前', mobile.related && mobile.end && mobile.related.y < mobile.end.y, {
    related: mobile.related, end: mobile.end
  });
  check('390 无横向溢出', mobile.docSW <= mobile.docCW + 1, [mobile.docSW, mobile.docCW]);
  await evaluate("document.getElementById('artDlgX').click()");
  await sleep(180);
  const mobileAfterClose = await evaluate("({open:document.getElementById('artDlg').open,contact:getComputedStyle(document.getElementById('contactFab')).display})");
  check('390 关闭文章后恢复联系入口', mobileAfterClose.open === false && mobileAfterClose.contact !== 'none', mobileAfterClose);

  await send('Emulation.setDeviceMetricsOverride', {
    width: 320, height: 700, deviceScaleFactor: 2, mobile: true
  });
  await send('Page.navigate', { url: BASE + ARTICLE + '&probe=' + Date.now() });
  const smallReady = await waitFor("document.getElementById('artDlg') && document.getElementById('artDlg').open");
  const smallRelatedReady = await waitFor(
    "document.getElementById('artDlgRelated') && document.getElementById('artDlgRelated').getAttribute('data-related-ready') === '1'",
    15000
  );
  await sleep(800);
  const small = await evaluate(metrics);
  check('320 正文优先且目录收起', small.body && small.toc && small.body.bottom <= small.toc.y + 1 && !small.tocOpen, {
    body: small.body, toc: small.toc, open: small.tocOpen
  });
  check('320 不重复显示文章信息卡', small.infoExists === false, small.infoExists);
  check('320 相关阅读异步内容加载完成', smallReady && smallRelatedReady && small.relatedReady === '1', small.relatedReady);
  check('320 正文首行不重复显示文章标题', small.titleEchoes === 0, small.titleEchoes);
  check('320 无横向溢出', small.docSW <= small.docCW + 1, [small.docSW, small.docCW]);

  for (const row of rows) {
    console.log((row.ok ? 'OK   ' : 'FAIL ') + row.name + (row.extra ? '  ' + JSON.stringify(row.extra) : ''));
  }
  const failed = rows.filter((row) => !row.ok).length;
  console.log(failed ? `FAILED ${failed} / ${rows.length}` : `ALL OK (${rows.length})`);
  try { ws.close(); } catch (error) {}
  chrome.kill();
  process.exit(failed ? 1 : 0);
})().catch((error) => {
  console.error('ERROR ' + error.message);
  try { chrome.kill(); } catch (killError) {}
  process.exit(1);
});
