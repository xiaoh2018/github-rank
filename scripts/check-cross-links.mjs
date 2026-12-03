// 门禁：文章、榜单 topic、导航任务之间只展示真实交集，并验证入口、返回路径和响应式布局。
// 前提：公开文章的标签要与当前榜单 topic、导航标签都有真实交集。榜单每 3 小时更新一次，
// 某一轮数据里可能恰好没有交集，这时下面的检查无从执行，脚本会说明原因并以 0 退出。
// 用法：先起 dev-server（8123），再 PROBE_BASE=http://127.0.0.1:8123 node scripts/check-cross-links.mjs
import { openCdp } from './lib/cdp.mjs';

const BASE = process.env.PROBE_BASE || process.env.URL || 'http://127.0.0.1:8123';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rows = [];
const check = (name, ok, detail) => {
  rows.push({ name, ok: !!ok, detail });
  console.log((ok ? 'OK   ' : 'FAIL ') + name + (detail === undefined ? '' : '  [' + JSON.stringify(detail) + ']'));
};

// 生产 Worker 不提供 repos-week.json；页面真实数据源是 repos-week.js 上的
// window.__GHRANK_RANGES__.week。本地开发服务兼容同一契约。
const [artsRaw, reposOrder, navRaw] = await Promise.all([
  fetch(BASE + '/data/articles.json?t=' + Date.now()).then((r) => r.json()),
  fetch(BASE + '/data/repos-week.js?t=' + Date.now()).then((r) => r.text()),
  fetch(BASE + '/data/nav.json?t=' + Date.now()).then((r) => r.json()),
]);
const reposWindow = {};
new Function('window', reposOrder)(reposWindow);
const reposRaw = reposWindow.__GHRANK_RANGES__ && reposWindow.__GHRANK_RANGES__.week;
const arts = (Array.isArray(artsRaw) ? artsRaw : []).filter((a) => a && a.title && a.draft !== true);
const repos = Array.isArray(reposRaw && reposRaw.repos) ? reposRaw.repos : [];
const navGroups = (navRaw && navRaw.groups) || [];
const navItems = navGroups.flatMap((group) => group.items || []);
const article = arts.find((a) => (a.tags || []).includes('AI')) || arts[0];
if (!article) throw new Error('没有公开文章，无法检查跨模块关联');

const TERMS = {
  ai: 'ai', 人工智能: 'ai', 设计: 'design', 图片: 'image', 图像: 'image',
  工作流: 'workflow', 自动化: 'automation', 效率: 'productivity',
};
const norm = (value) => TERMS[String(value || '').trim().toLowerCase()] || String(value || '').trim().toLowerCase();
const terms = (values) => [...new Set((values || []).map(norm).filter(Boolean))];
// 页面从标签精确取词，不允许把一句长标题当成标签再切片。
const articleTerms = terms(article.tags);
const taggedRepos = repos.filter((repo) =>
  terms(repo.topics).some((term) => articleTerms.includes(term))
);
// 导航入口由页面把文章标签映射成合法标签后，再精确查导航 tags；
// 文章正文或描述里的偶然同词不算关联，避免生成假入口。
function navTagFor(term) {
  const labels = [];
  navGroups.forEach((group) => (group.items || []).forEach((item) => {
    (item.tags || []).forEach((tag) => {
      const low = String(tag || '').trim().toLowerCase();
      if (low.includes(term) && !labels.includes(low)) labels.push(low);
    });
  }));
  return labels.sort((a, b) => a.length - b.length)[0] || '';
}
const taggedNav = articleTerms.map((term) => {
  const tag = navTagFor(term);
  if (!tag) return null;
  return navItems.find((item) => (item.tags || []).some((value) => String(value).trim().toLowerCase() === tag));
}).filter(Boolean);
// 数据前提不满足时明确说明并以 0 退出：这是「本轮数据无法验证」，不是回归。
// 全量门禁（check-all.mjs）按退出码判断，所以这里不能抛异常。
function skip(reason) {
  console.log('SKIP (' + reason + ')');
  console.log('  文章：' + article.slug + '  标签：' + (articleTerms.join(', ') || '(无)'));
  console.log('  与当前数据没有真实交集，页面不会生成对应的关联入口，本门禁的页面检查未执行。');
  console.log('  榜单数据每 3 小时更新，下一轮数据里出现交集后会自动恢复检查。');
  process.exit(0);
}
if (!taggedRepos.length) skip('文章标签与榜单 topic 没有真实交集');
if (!taggedNav.length) skip('文章标签与导航字段没有真实交集');

const cdp = await openCdp({ width: 1440, height: 1000 });
const js = (expr) => cdp.js(expr);

async function goto(url, readyExpr, timeout = 12000) {
  // 静态文章 HTML 也受边缘缓存影响；带版本串强制回源，避免线上验收读到旧成品页。
  await cdp.send('Page.navigate', { url: BASE + url + (url.includes('?') ? '&' : '?') + 'v=369&t=' + Date.now() });
  for (let elapsed = 0; elapsed < timeout; elapsed += 200) {
    if (await js(readyExpr)) return;
    await wait(200);
  }
  throw new Error('等待超时：' + url);
}

try {
  await cdp.init();

  const relatedReady = "document.querySelectorAll('#rBody [data-related-topic],#rBody [data-related-nav]').length > 0";
  await goto('/articles/' + article.slug + '.html', relatedReady);
  const articleLinks = await js(`(function(){
    var topics=[].slice.call(document.querySelectorAll('#rBody [data-related-topic]')).map(function(a){
      return {text:a.textContent,href:a.getAttribute('href'),topic:a.getAttribute('data-related-topic')};
    });
    var navs=[].slice.call(document.querySelectorAll('#rBody [data-related-nav]')).map(function(a){
      return {text:a.textContent,href:a.getAttribute('href'),term:a.getAttribute('data-related-nav')};
    });
    return {topics:topics,navs:navs,w:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth};
  })()`);
  check('文章页渲染真实榜单主题入口', articleLinks.topics.length > 0, articleLinks.topics);
  check('文章页渲染真实导航任务入口', articleLinks.navs.length > 0 && articleLinks.navs.every((a) => /^\/\?page=nav&task=/.test(a.href)), articleLinks.navs);
  check('文章页关联入口没有横向溢出', articleLinks.w <= articleLinks.cw + 1, { scrollWidth: articleLinks.w, clientWidth: articleLinks.cw });

  const topic = articleLinks.topics[0] && articleLinks.topics[0].topic;
  if (!topic) throw new Error('没有可点击的主题入口');
  await goto('/?topic=' + encodeURIComponent(topic), "!!document.querySelector('#list .item .name')");
  const topicResult = await js(`(function(){
    return {
      topic:(new URLSearchParams(location.search)).get('topic')||'',
      bar:!document.getElementById('topicBar').hidden,
      names:[].slice.call(document.querySelectorAll('#list .item .name')).map(function(a){return a.textContent;}),
    };
  })()`);
  const topicRows = await js(`(function(){
    return [].slice.call(document.querySelectorAll('#list .item')).filter(function(li){
      return li.querySelector('.name');
    }).map(function(li){
      return {
        name:(li.querySelector('.name')||{}).textContent||'',
        topics:[].slice.call(li.querySelectorAll('[data-topic]')).map(function(b){return b.getAttribute('data-topic');})
      };
    });
  })()`);
  check('文章 topic 链接进入真实榜单筛选',
    topicResult.topic === topic && topicResult.bar && topicResult.names.length > 0 &&
    topicRows.every(row => row.topics.some(value => String(value).toLowerCase() === topic.toLowerCase())),
    { actual: topicResult, rows: topicRows });

  await goto('/articles/' + article.slug + '.html', relatedReady);
  const navTerm = articleLinks.navs[0] && articleLinks.navs[0].term;
  if (!navTerm) throw new Error('没有可点击的导航入口');
  await goto('/?page=nav&task=' + encodeURIComponent(navTerm), "document.querySelectorAll('#navBody .navcard').length > 0");
  const navResult = await js(`(function(){
    var cards=[].slice.call(document.querySelectorAll('#navBody .navcard:not(.ad-inline-card)'));
    return {
      q:(new URLSearchParams(location.search)).get('task')||'',
      names:cards.map(function(card){return (card.querySelector('b')||{}).textContent||'';}),
      recent:JSON.parse(localStorage.getItem('ghrank:nav-recent')||'[]').length,
    };
  })()`);
  check('文章标签进入真实导航任务搜索', navResult.q === navTerm && navResult.names.length > 0, navResult);

  // 精确标签页只应列出任务匹配项；再打开全量导航验证「真实交集才显示延伸阅读」。
  await goto('/?page=nav', "(function(){var b=document.querySelector('#navBody');return b&&b.getAttribute('data-related-ready')==='1'&&document.querySelectorAll('#navBody .navread').length>0;})()");
  const navAll = await js(`(function(){
    var cards=[].slice.call(document.querySelectorAll('#navBody .navcard:not(.ad-inline-card)'));
    return {
      names:cards.map(function(card){return (card.querySelector('b')||{}).textContent||'';}),
      related:document.querySelectorAll('#navBody [data-nav-related-article]').length,
    };
  })()`);
  check('导航页只给有真实交集的站点显示延伸阅读', navAll.related > 0 && navAll.related <= navAll.names.length, navAll);

  const related = await js(`(function(){
    var link=document.querySelector('#navBody [data-nav-related-article]');
    if(!link) return null;
    var before=JSON.parse(localStorage.getItem('ghrank:nav-recent')||'[]').length;
    var event=new MouseEvent('click',{bubbles:true,cancelable:true});
    event.preventDefault=function(){};
    link.dispatchEvent(event);
    return {href:link.getAttribute('href'),before:before,after:JSON.parse(localStorage.getItem('ghrank:nav-recent')||'[]').length};
  })()`);
  check('导航延伸阅读不被记成外部站点最近使用', !!related && related.after === related.before, related);

  await goto('/?topic=not-a-real-topic', "!!document.querySelector('#list .empty-item')");
  const noHit = await js(`(function(){
    return {
      empty:!!document.querySelector('#list .empty-item'),
      related:document.querySelectorAll('[data-related-topic],[data-related-nav],[data-related-article]').length
    };
  })()`);
  check('无主题交集时不伪造项目或关联区块', noHit.empty && noHit.related === 0, noHit);

  for (const width of [1440, 390]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: width === 1440 ? 1000 : 844, deviceScaleFactor: 1, mobile: width < 500 });
    await goto('/articles/' + article.slug + '.html', relatedReady);
    const layout = await js(`(function(){
      var root=document.documentElement;
      var reader=document.getElementById('reader');
      var links=[].slice.call(document.querySelectorAll('#rBody .artlinks a'));
      return {
        sw:root.scrollWidth,cw:root.clientWidth,
        overflow:links.some(function(a){return a.scrollWidth>a.clientWidth+1;}),
        readerW:Math.round(reader.getBoundingClientRect().width)
      };
    })()`);
    check(width + 'px 文章关联区无横向溢出', layout.sw <= layout.cw + 1 && !layout.overflow, layout);
  }

  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await goto('/?page=articles', "document.querySelectorAll('#artViewList .artcard').length > 0");
  await js("(function(){var x=window.__ghrankOpenArticleForTest;return x?x(" + JSON.stringify(article.slug) + "):null;})()");
  for (let elapsed = 0; elapsed < 12000; elapsed += 200) {
    if (await js("(function(){var d=document.getElementById('artDlg');var r=document.getElementById('artDlgRelated');return d&&d.open&&r&&r.getAttribute('data-related-ready')==='1';})()")) break;
    await wait(200);
  }
  const homeReader = await js(`(function(){
    var d=document.getElementById('artDlg');
    var related=document.getElementById('artDlgRelated');
    var links=related?[].slice.call(related.querySelectorAll('a')):[];
    return {
      open:!!(d&&d.open),
      links:links.map(function(a){return {text:a.textContent,href:a.getAttribute('href')};}),
      overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth+1
    };
  })()`);
  check('首页文章弹窗提供真实主题和导航入口',
    homeReader.open && homeReader.links.some(a => /^\/\?topic=/.test(a.href)),
    homeReader);
  check('首页文章弹窗关联区没有横向溢出', !homeReader.overflow, homeReader);

  await js("document.getElementById('artDlgX').click()");
  await goto('/?topic=ai', "!!document.querySelector('#list .item .name')");
  await js("document.querySelector('#list .item .name').click()");
  for (let elapsed = 0; elapsed < 12000; elapsed += 200) {
    const ready = await js("(function(){var d=document.getElementById('drawer');var a=Array.isArray(window.__ghrankArticles)&&window.__ghrankArticles.length;return !!d&&!d.hidden&&a;})()");
    if (ready) {
      await wait(300);
      break;
    }
    await wait(200);
  }
  const drawerRelated = await js(`(function(){
    var links=[].slice.call(document.querySelectorAll('#drawerBody .drawer-related a'));
    return {
      open:!document.getElementById('drawer').hidden,
      links:links.map(function(a){return {text:a.textContent,href:a.getAttribute('href'),slug:a.getAttribute('data-related-article')};}),
      overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth+1
    };
  })()`);
  check('项目详情只显示与 topic 真实交集的相关文章',
    drawerRelated.open && drawerRelated.links.length > 0 &&
    drawerRelated.links.every(a => a.href === '/articles/' + article.slug + '.html' && a.slug === article.slug),
    drawerRelated);
  check('项目详情关联区没有横向溢出', !drawerRelated.overflow, drawerRelated);

  await goto('/?page=nav', "document.querySelectorAll('#navBody .navcard').length > 0");
  const relationContract = await js(`(function(){
    var fn=window.__ghrankRelatedArticlesForRepo;
    if(typeof fn!=='function') return {missing:true};
    return {
      unrelated:fn({name:'contract/empty',topics:['not-a-real-topic']}).length,
      related:fn({name:'contract/ai',topics:['ai']}).map(function(x){return x.slug;}),
    };
  })()`);
  check('仓库与文章无真实交集时不生成相关文章',
    !relationContract.missing && relationContract.unrelated === 0 && relationContract.related.length > 0,
    relationContract);

  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await goto('/?page=nav', "(function(){var b=document.querySelector('#navBody');return !!b&&document.querySelectorAll('#navBody .navcard').length>0;})()");
  const navLayout = await js(`(function(){
    var root=document.documentElement;
    var cards=[].slice.call(document.querySelectorAll('#navBody .navcard-wrap'));
    return {
      sw:root.scrollWidth,cw:root.clientWidth,
      overflow:cards.some(function(card){return card.scrollWidth>card.clientWidth+1;}),
      read:document.querySelectorAll('#navBody .navread').length
    };
  })()`);
  check('390px 导航延伸阅读没有横向溢出', navLayout.sw <= navLayout.cw + 1 && !navLayout.overflow, navLayout);

  await goto('/articles/' + article.slug + '.html', "!document.querySelector('#reader').hidden");
  for (let elapsed = 0; elapsed < 12000; elapsed += 200) {
    if (await js("document.querySelectorAll('#rBody [data-related-topic],#rBody [data-related-nav]').length>0")) break;
    await wait(200);
  }
  const relatedClearance = await js(`(function(){
    var related=document.querySelector('#rBody .artlinks');
    var fab=document.querySelector('.contact-fab');
    var top=document.getElementById('top');
    var r=related&&related.getBoundingClientRect();
    var f=fab&&fab.getBoundingClientRect();
    var t=top&&top.getBoundingClientRect();
    function overlapArea(a,b){
      if(!a||!b) return 0;
      var w=Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left));
      var h=Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top));
      return w*h;
    }
    return {
      relatedWidth:r?r.width:0,
      fabOverlap:overlapArea(r,f),
      topOverlap:overlapArea(r,t),
      sw:document.documentElement.scrollWidth,
      cw:document.documentElement.clientWidth
    };
  })()`);
  check('390px 关联区不被固定联系或回顶按钮遮挡',
    relatedClearance.relatedWidth > 0 &&
    relatedClearance.fabOverlap === 0 &&
    relatedClearance.topOverlap === 0 &&
    relatedClearance.sw <= relatedClearance.cw + 1,
    relatedClearance);

  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await goto('/?topic=ai', "!!document.querySelector('#list .item .name')");
  await js("document.querySelector('#list .item .name').click()");
  for (let elapsed = 0; elapsed < 12000; elapsed += 200) {
    const ready = await js("(function(){var d=document.getElementById('drawer');var a=Array.isArray(window.__ghrankArticles)&&window.__ghrankArticles.length;return !!d&&!d.hidden&&a;})()");
    if (ready) {
      await wait(300);
      break;
    }
    await wait(200);
  }
  const mobileDrawer = await js(`(function(){
    var root=document.documentElement;
    var links=[].slice.call(document.querySelectorAll('#drawerBody .drawer-related a'));
    return {
      sw:root.scrollWidth,cw:root.clientWidth,
      overflow:links.some(function(a){return a.scrollWidth>a.clientWidth+1;}),
      targets:links.every(function(a){return a.getBoundingClientRect().height>=44;}),
      hrefs:links.map(function(a){return a.getAttribute('href');})
    };
  })()`);
  check('390px 项目详情关联入口无溢出且触控高度足够',
    mobileDrawer.sw <= mobileDrawer.cw + 1 && !mobileDrawer.overflow && mobileDrawer.targets && mobileDrawer.hrefs.length > 0,
    mobileDrawer);
} finally {
  await cdp.close();
}

const bad = rows.filter((row) => !row.ok).length;
console.log(bad ? '\n' + bad + ' FAILED of ' + rows.length : '\nALL OK (' + rows.length + ')');
process.exit(bad ? 1 : 0);
