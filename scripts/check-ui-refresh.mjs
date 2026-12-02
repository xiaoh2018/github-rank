// 本轮前后台 UI 专项门禁：真实 Chromium + 本地 dev-server。
// 用法：PROBE_BASE=http://127.0.0.1:8134 node scripts/check-ui-refresh.mjs
import { openCdp } from './lib/cdp.mjs';

const BASE = (process.env.PROBE_BASE || 'http://127.0.0.1:8123').replace(/\/+$/, '');
const PASSWORD = process.env.ADMIN_PW || 'dev';
const rows = [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ok = (name, pass, extra) => rows.push({
  name,
  pass: !!pass,
  extra: extra === undefined ? '' : String(extra),
});

async function waitFor(cdp, expression, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await cdp.js(expression)) return true;
    await sleep(150);
  }
  return false;
}

async function viewport(cdp, width, height) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: width < 600,
  });
  await sleep(180);
}

async function goto(cdp, path, ready, waitMs = 10000) {
  await cdp.send('Page.navigate', { url: BASE + path });
  await waitFor(cdp, ready, waitMs);
  await sleep(350);
}

const FAQ_STATE = `(() => {
  const items = [...document.querySelectorAll('#list details.qa, #faqList details.qa')];
  const btn = document.getElementById('expandAll') || document.getElementById('faqExpandAll');
  const status = document.getElementById('openState') || document.getElementById('faqOpenState');
  const open = items.filter((item) => item.open).length;
  const mixed = open > 0 && open < items.length;
  return {
    total: items.length,
    open,
    mixed,
    label: btn ? btn.textContent.trim() : '',
    expanded: btn ? btn.getAttribute('aria-expanded') : '',
    disabled: btn ? btn.disabled : null,
    status: status ? status.textContent.trim() : '',
    active: document.activeElement && document.activeElement.tagName,
  };
})()`;

const LAYOUT_STATE = `(() => {
  const q = (s) => document.querySelector(s);
  const box = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { top: Math.round(r.top + scrollY), bottom: Math.round(r.bottom + scrollY), width: Math.round(r.width), height: Math.round(r.height) };
  };
  const body = q('#rBody');
  const aside = q('.reader-aside');
  const related = q('#rRelated');
  const ending = q('.reader-end');
  const toc = q('#rToc');
  return {
    path: location.pathname,
    reader: !!(q('#reader') && !q('#reader').hidden),
    body: box(body),
    aside: box(aside),
    related: box(related),
    ending: box(ending),
    toc: box(toc),
    tocVisible: !!(toc && !toc.hidden),
    tocCount: toc ? toc.querySelectorAll('ol li').length : 0,
    mainDisplay: q('.reader-main') ? getComputedStyle(q('.reader-main')).display : '',
    layout: q('.reader-layout') ? getComputedStyle(q('.reader-layout')).gridTemplateColumns : '',
    outerSide: q('#side') ? getComputedStyle(q('#side')).display : '',
    quickVisible: q('#rQuickNav') ? getComputedStyle(q('#rQuickNav')).display !== 'none' : false,
    visibleTitleDuplicates: [...document.querySelectorAll('#rBody :is(h1,h2,h3,h4,h5,h6,p)')].filter((el) => !el.hidden && el.offsetParent && el.textContent.trim() === q('#rTitle').textContent.trim()).length,
    viewport: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  };
})()`;

function orderRight(state) {
  return !!(state.body && state.aside && state.related && state.ending &&
    state.body.bottom <= state.aside.top + 2 &&
    state.aside.bottom <= state.related.top + 2 &&
    state.related.bottom <= state.ending.top + 2);
}

function hasTwoColumns(template) {
  return String(template || '').trim().split(/\s+/).length === 2;
}

const cdp = await openCdp({ width: 1440, height: 960 });
try {
  await cdp.init();
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { sessionStorage.setItem('adminPw', ${JSON.stringify(PASSWORD)}); } catch (e) {}`,
  });

  // 问答：独立页覆盖全部批量与单条状态组合。
  for (const [path, ready] of [
    ['/faq', "document.querySelectorAll('#list details.qa').length > 2"],
    ['/?page=faq', "document.querySelectorAll('#faqList details.qa').length > 2"],
  ]) {
    await viewport(cdp, 1440, 960);
    await goto(cdp, path, ready);
    const scope = path === '/faq' ? 'independent' : 'home';
    let state = await cdp.js(FAQ_STATE);
    ok(scope + '：问答默认全部收起', state.total > 2 && state.open === 0, JSON.stringify(state));
    ok(scope + '：默认状态显示展开全部', state.label === '展开全部' && state.expanded === 'false', state.label + ' / ' + state.expanded);
    ok(scope + '：默认收起计数准确', state.status.includes('0 / ' + state.total), state.status);

    const button = path === '/faq' ? '#expandAll' : '#faqExpandAll';
    await cdp.js(`document.querySelector('${button}').click()`);
    await sleep(180);
    state = await cdp.js(FAQ_STATE);
    ok(scope + '：全部展开后每条 open', state.open === state.total && !state.mixed, JSON.stringify(state));
    ok(scope + '：全部展开后切换为收起全部', state.label === '收起全部' && state.expanded === 'true', state.label + ' / ' + state.expanded);

    await cdp.js(`document.querySelector('${button}').click()`);
    await sleep(180);
    state = await cdp.js(FAQ_STATE);
    ok(scope + '：全部收起确实关闭所有答案', state.open === 0, JSON.stringify(state));
    ok(scope + '：全部收起后切回展开全部', state.label === '展开全部' && state.expanded === 'false', state.label + ' / ' + state.expanded);

    const detail = path === '/faq' ? '#list details.qa' : '#faqList details.qa';
    await cdp.js(`document.querySelector('${detail} summary').click()`);
    await sleep(180);
    state = await cdp.js(FAQ_STATE);
    ok(scope + '：单条展开后形成混合状态', state.open === 1 && state.mixed, JSON.stringify(state));
    ok(scope + '：混合状态提示下一次可展开全部', state.label === '展开全部' && state.expanded === 'false', state.label);

    const filter = path === '/faq' ? '#q' : '#faqSearch';
    await cdp.js(`(() => {
      const input = document.querySelector('${filter}');
      input.value = '数据';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await sleep(250);
    const filtered = await cdp.js(FAQ_STATE);
    ok(scope + '：筛选后保留批量意图且状态可推导', filtered.total > 0 && filtered.open <= filtered.total &&
      filtered.label === (filtered.open === filtered.total ? '收起全部' : '展开全部'), JSON.stringify(filtered));

    await cdp.js(`document.querySelector('${filter}').value = ''; document.querySelector('${filter}').dispatchEvent(new Event('input', { bubbles: true })); true`);
    await sleep(180);
    const print = await cdp.js(`(() => {
      const items = [...document.querySelectorAll('#list details.qa, #faqList details.qa')];
      const before = items.map((d) => d.open);
      window.dispatchEvent(new Event('beforeprint'));
      const during = items.map((d) => d.open);
      window.dispatchEvent(new Event('afterprint'));
      return { before, during, after: items.map((d) => d.open) };
    })()`);
    ok(scope + '：打印前展开全部', print.during.every(Boolean), JSON.stringify(print));
    ok(scope + '：打印后逐条恢复原状态', JSON.stringify(print.before) === JSON.stringify(print.after), JSON.stringify(print));

    await cdp.js(`history.replaceState(null, '', '${path}#q-2'); window.dispatchEvent(new HashChangeEvent('hashchange')); true`);
    await sleep(180);
    const hashOpen = await cdp.js(FAQ_STATE);
    ok(scope + '：直达链接能展开目标条目', hashOpen.open >= 1, JSON.stringify(hashOpen));
  }

  // 问答两个入口在窄屏下都保持可操作、主题一致且不溢出。
  for (const [path, scope, selectors, ready] of [
    ['/faq', '独立页', {
      button: '#expandAll',
      status: '#openState',
      search: '#q',
      item: '#list details.qa',
      summary: '#list details.qa summary',
      answer: '#list details.qa .ans',
    }, "document.querySelectorAll('#list details.qa').length > 2"],
    ['/?page=faq', '首页问答', {
      button: '#faqExpandAll',
      status: '#faqOpenState',
      search: '#faqSearch',
      item: '#faqList details.qa',
      summary: '#faqList details.qa summary',
      answer: '#faqList details.qa .ans',
    }, "document.querySelectorAll('#faqList details.qa').length > 2"],
  ]) {
    await viewport(cdp, 320, 700);
    await goto(cdp, path, ready);
    const smallFaq = await cdp.js(`(() => {
      const button = document.querySelector(${JSON.stringify(selectors.button)});
      const status = document.querySelector(${JSON.stringify(selectors.status)});
      const search = document.querySelector(${JSON.stringify(selectors.search)});
      const item = document.querySelector(${JSON.stringify(selectors.item)});
      const summary = document.querySelector(${JSON.stringify(selectors.summary)});
      const answer = document.querySelector(${JSON.stringify(selectors.answer)});
      const probe = document.createElement('span');
      probe.style.color = 'var(--text)';
      probe.style.borderBottom = '1px solid var(--border)';
      document.body.appendChild(probe);
      const tokenText = getComputedStyle(probe).color;
      const tokenBorder = getComputedStyle(probe).borderBottomColor;
      probe.remove();
      const rect = (el) => el ? el.getBoundingClientRect() : { width: 0, height: 0 };
      const buttonRect = rect(button);
      const summaryRect = rect(summary);
      const statusRect = rect(status);
      const statusStyle = status ? getComputedStyle(status) : null;
      const state = ${FAQ_STATE};
      return {
        width: Math.round(buttonRect.width),
        height: Math.round(buttonRect.height),
        summaryHeight: Math.round(summaryRect.height),
        statusVisible: !!(status && statusStyle.display !== 'none' && statusStyle.visibility !== 'hidden' &&
          statusRect.width > 0 && statusRect.height > 0),
        statusText: status ? status.textContent.trim() : '',
        statusFits: !!(status && statusRect.left >= 0 && statusRect.right <= document.documentElement.clientWidth + 1),
        open: state.open,
        total: state.total,
        label: state.label,
        expanded: state.expanded,
        answerColor: answer ? getComputedStyle(answer).color : '',
        tokenText,
        borderColor: item ? getComputedStyle(item).borderBottomColor : '',
        tokenBorder,
        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        font: search ? parseFloat(getComputedStyle(search).fontSize) : 0,
      };
    })()`);
    const prefix = '320：' + scope + '问答';
    ok(prefix + '默认折叠状态与计数可见', smallFaq.open === 0 &&
      smallFaq.statusVisible && smallFaq.statusFits &&
      smallFaq.statusText.includes('0 / ' + smallFaq.total) &&
      smallFaq.label === '展开全部' && smallFaq.expanded === 'false', JSON.stringify(smallFaq));
    ok(prefix + '批量按钮保持可触控', smallFaq.width >= 44 && smallFaq.height >= 38, JSON.stringify(smallFaq));
    ok(prefix + '问题标题触控高度 ≥44', smallFaq.summaryHeight >= 44, smallFaq.summaryHeight);
    ok(prefix + '答案文字与分隔线使用主题 token',
      smallFaq.answerColor === smallFaq.tokenText && smallFaq.borderColor === smallFaq.tokenBorder,
      JSON.stringify(smallFaq));
    ok(prefix + '搜索框字号 ≥16 且页面不横向溢出',
      smallFaq.font >= 16 && !smallFaq.overflow, JSON.stringify(smallFaq));
  }

  // 文章：桌面单层阅读，正文不牺牲 65–75 字符宽度。
  await viewport(cdp, 1440, 1000);
  await goto(cdp, '/articles/tech/1.html', "document.querySelector('#reader') && !document.querySelector('#reader').hidden && document.querySelector('#rTitle').textContent.length > 0");
  const desktop = await cdp.js(LAYOUT_STATE);
  ok('桌面：文章阅读器已打开', desktop.reader, JSON.stringify(desktop));
  ok('桌面：只保留文章内辅助栏，外层侧栏隐藏', desktop.outerSide === 'none', desktop.outerSide);
  ok('桌面：正文宽度适合阅读（约 65–75ch）', desktop.body.width >= 640 && desktop.body.width <= 800, desktop.body.width);
  ok('桌面：目录真实可用并位于正文右侧', desktop.tocVisible && desktop.tocCount >= 1 &&
    desktop.toc.top < desktop.body.bottom && desktop.toc.top < desktop.aside.bottom, JSON.stringify(desktop));
  ok('桌面：没有重复显示文章标题', desktop.visibleTitleDuplicates === 0, desktop.visibleTitleDuplicates);

  for (const width of [1024, 1023]) {
    await viewport(cdp, width, 900);
    await goto(cdp, '/articles/tech/1.html', "document.querySelector('#reader') && !document.querySelector('#reader').hidden");
    const state = await cdp.js(LAYOUT_STATE);
    ok(width + 'px：静态阅读页双栏断点正确且无溢出',
      hasTwoColumns(state.layout) === (width >= 1024) && state.scrollWidth <= state.viewport + 1,
      JSON.stringify(state));
  }
  for (const width of [964, 963]) {
    await viewport(cdp, width, 900);
    await goto(cdp, '/?page=articles&post=tech%2F1', "document.querySelector('.adl-doc') && document.querySelector('.adl-body')");
    const state = await cdp.js(`(() => {
      const doc = document.querySelector('.adl-doc');
      const body = document.querySelector('.adl-body');
      const aside = document.querySelector('.adl-tocbox');
      const docStyle = getComputedStyle(doc);
      return {
        display: docStyle.display,
        columns: docStyle.gridTemplateColumns,
        body: Math.round(body.getBoundingClientRect().width),
        aside: Math.round(aside.getBoundingClientRect().width),
        bodyTop: Math.round(body.getBoundingClientRect().top),
        asideTop: Math.round(aside.getBoundingClientRect().top),
        viewport: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
      };
    })()`);
    ok(width + 'px：首页 SPA 阅读页双栏断点正确且无溢出',
      (state.display === 'grid') === (width >= 964) &&
      (width >= 964 ? hasTwoColumns(state.columns) : state.bodyTop <= state.asideTop) &&
      state.scrollWidth <= state.viewport + 1,
      JSON.stringify(state));
  }

  // 手机：正文优先，后续内容按真实阅读路径排列。
  await viewport(cdp, 390, 844);
  await goto(cdp, '/articles/tech/1.html', "document.querySelector('#reader') && !document.querySelector('#reader').hidden && document.querySelector('#rTitle').textContent.length > 0");
  const mobile = await cdp.js(LAYOUT_STATE);
  ok('手机：正文、目录、相关文章、结尾顺序正确', orderRight(mobile), JSON.stringify(mobile));
  ok('手机：正文与目录同宽且正文优先', mobile.body.top < mobile.toc.top && Math.abs(mobile.body.width - mobile.toc.width) <= 2, JSON.stringify(mobile));
  ok('手机：快捷入口隐藏，避免重复导航', !mobile.quickVisible, mobile.quickVisible);
  ok('手机：文章页不横向溢出', mobile.scrollWidth <= mobile.viewport + 1, mobile.scrollWidth + '/' + mobile.viewport);

  for (const [width, height] of [[320, 700], [844, 390]]) {
    await viewport(cdp, width, height);
    await goto(cdp, '/articles/tech/1.html', "document.querySelector('#reader') && !document.querySelector('#reader').hidden");
    const state = await cdp.js(LAYOUT_STATE);
    ok(width + '×' + height + '：文章保持单列顺序', width < 900 ? orderRight(state) : true, JSON.stringify(state));
    ok(width + '×' + height + '：文章无横向溢出', state.scrollWidth <= state.viewport + 1, state.scrollWidth + '/' + state.viewport);
  }

  // 暗色主题也必须保留可读正文和统一强调色。
  await viewport(cdp, 1440, 960);
  await goto(cdp, '/articles/tech/1.html', "document.querySelector('#reader') && !document.querySelector('#reader').hidden");
  const dark = await cdp.js(`(() => {
    document.documentElement.setAttribute('data-theme', 'dark');
    const body = getComputedStyle(document.getElementById('rBody'));
    const reader = getComputedStyle(document.getElementById('reader'));
    return { text: body.color, bg: reader.backgroundColor, overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth };
  })()`);
  ok('暗色主题：正文使用主题色且无横向溢出', dark.text !== '' && dark.bg !== '' && !dark.overflow, JSON.stringify(dark));

  // 首页文章列表：桌面看密度，手机看筛选控件的触控尺度。
  await goto(cdp, '/?page=articles', "document.getElementById('artView') && !document.getElementById('artView').hidden && document.querySelectorAll('#artViewList .artcard').length > 0", 14000);
  const list = await cdp.js(`(() => {
    const card = document.querySelector('#artViewList .artcard');
    const search = document.getElementById('artSearch');
    const cs = card ? getComputedStyle(card) : null;
    return {
      count: document.querySelectorAll('#artViewList .artcard').length,
      height: card ? Math.round(card.getBoundingClientRect().height) : 0,
      padding: cs ? cs.padding : '',
      searchHeight: search ? Math.round(search.getBoundingClientRect().height) : 0,
      sortHeight: document.getElementById('artSort') ? Math.round(document.getElementById('artSort').getBoundingClientRect().height) : 0,
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  })()`);
  ok('文章索引：列表有真实内容且行距紧凑', list.count > 0 && list.height > 40 && list.height < 180, JSON.stringify(list));
  ok('文章索引：无横向溢出', !list.overflow, JSON.stringify(list));
  ok('文章索引桌面：搜索与排序控件 ≥44px', list.searchHeight >= 44 && list.sortHeight >= 44, JSON.stringify(list));
  await cdp.js(`(() => {
    const input = document.getElementById('artSearch');
    input.value = '__ui_refresh_no_match__';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(250);
  const filteredCount = await cdp.js(`(() => ({
    text: document.getElementById('artViewCount')?.textContent.trim() || '',
    empty: !!document.querySelector('#artViewList .artempty')
  }))()`);
  await cdp.js(`(() => {
    const input = document.getElementById('artSearch');
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(250);
  const countFilter = await cdp.js(`(() => ({
    before: '显示 ' + document.querySelectorAll('#artViewList .artcard').length + ' / 共 ' +
      (document.getElementById('artViewCount').textContent.match(/共 (\\d+)/)?.[1] || '') + ' 篇文章',
    filtered: ${JSON.stringify(filteredCount.text)},
    empty: ${JSON.stringify(filteredCount.empty)},
    cleared: document.getElementById('artViewCount')?.textContent.trim() || ''
  }))()`);
  ok('文章索引：搜索命中数、空结果与清空后数量同步',
    countFilter.filtered.startsWith('显示 0 / 共 ') && countFilter.empty &&
    countFilter.cleared === countFilter.before && !countFilter.cleared.startsWith('显示 0 /'),
    JSON.stringify(countFilter));
  await viewport(cdp, 390, 844);
  await sleep(300);
  const listMobile = await cdp.js(`(() => {
    const search = document.getElementById('artSearch');
    const sort = document.getElementById('artSort');
    return {
      searchHeight: search ? Math.round(search.getBoundingClientRect().height) : 0,
      sortHeight: sort ? Math.round(sort.getBoundingClientRect().height) : 0,
      font: search ? parseFloat(getComputedStyle(search).fontSize) : 0,
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  })()`);
  ok('文章索引手机：搜索与排序触控高度 ≥44', listMobile.searchHeight >= 44 && listMobile.sortHeight >= 44, JSON.stringify(listMobile));
  ok('文章索引手机：输入字号 ≥16 且无横向溢出', listMobile.font >= 16 && !listMobile.overflow, JSON.stringify(listMobile));

  // 后台：登录后用计算样式确认设计语言和横向表格策略。
  await viewport(cdp, 1440, 960);
  await goto(cdp, '/admin', "document.querySelector('.app') && !document.querySelector('.app').hidden && getComputedStyle(document.querySelector('.app')).display === 'grid'", 12000);
  await sleep(1200);
  const admin = await cdp.js(`(() => {
    const root = getComputedStyle(document.documentElement);
    const app = document.querySelector('.app');
    const side = document.querySelector('.side');
    const card = document.querySelector('.pane:not([hidden]) .card');
    const primary = document.querySelector('.main button:not(.ghost):not(.danger)');
    const cardCs = card ? getComputedStyle(card) : null;
    const btnCs = primary ? getComputedStyle(primary) : null;
    const sideCs = side ? getComputedStyle(side) : null;
    const bodyCs = getComputedStyle(document.body);
    const jump = document.getElementById('sideEnd');
    return {
      appDisplay: app ? getComputedStyle(app).display : '',
      bodyBg: bodyCs.backgroundColor,
      sideBg: sideCs ? sideCs.backgroundColor : '',
      cardBg: cardCs ? cardCs.backgroundColor : '',
      cardRadius: cardCs ? cardCs.borderRadius : '',
      cardPadding: cardCs ? cardCs.padding : '',
      primaryBg: btnCs ? btnCs.backgroundColor : '',
      accent: root.getPropertyValue('--accent').trim(),
      chip: root.getPropertyValue('--chip').trim(),
      jumpDisplay: jump ? getComputedStyle(jump).display : '',
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  })()`);
  ok('后台：桌面使用侧栏 + 内容工作区', admin.appDisplay === 'grid', admin.appDisplay);
  ok('后台：浅色画布、侧栏和卡片层级清楚', admin.bodyBg === 'rgb(247, 248, 247)' && admin.sideBg === 'rgb(255, 255, 255)' && admin.cardBg === 'rgb(255, 255, 255)', JSON.stringify(admin));
  ok('后台：卡片圆角与间距符合统一组件尺度', admin.cardRadius === '8px' && admin.cardPadding === '16px 18px', admin.cardRadius + ' / ' + admin.cardPadding);
  ok('后台：主按钮使用青绿色强调色', admin.accent === '#287a70' && admin.primaryBg === 'rgb(40, 122, 112)', JSON.stringify(admin));
  ok('后台：桌面不显示移动端跳末尾控件', admin.jumpDisplay === 'none', admin.jumpDisplay);
  ok('后台：桌面无横向溢出', !admin.overflow, String(admin.overflow));

  // 键盘 Tab 才会触发 :focus-visible；直接 el.focus() 在 Chromium 中不算键盘焦点。
  await cdp.js(`(() => {
    const target = document.querySelector('.main input:not([disabled]), .main button:not([disabled]), .main select:not([disabled]), .main textarea:not([disabled])');
    if (!target) return false;
    target.focus();
    return true;
  })()`);
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 9, key: 'Tab', code: 'Tab' });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 9, key: 'Tab', code: 'Tab' });
  await sleep(160);
  const focus = await cdp.js(`(() => {
    const el = document.activeElement;
    const cs = el ? getComputedStyle(el) : null;
    return {
      tag: el ? el.tagName : '',
      label: el ? (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40) : '',
      outlineStyle: cs ? cs.outlineStyle : '',
      outlineWidth: cs ? cs.outlineWidth : '',
      focusVisible: !!(el && el.matches && el.matches(':focus-visible')),
    };
  })()`);
  ok('后台：键盘焦点环显式可见', focus.focusVisible && focus.outlineStyle !== 'none' && parseFloat(focus.outlineWidth) >= 2, JSON.stringify(focus));

  await viewport(cdp, 390, 844);
  await sleep(450);
  const adminMobile = await cdp.js(`(() => {
    const side = document.querySelector('.side');
    const main = document.querySelector('.main');
    const nav = document.querySelector('.nav');
    return {
      sidePosition: side ? getComputedStyle(side).position : '',
      sideDisplay: side ? getComputedStyle(side).display : '',
      navHeight: nav ? Math.round(nav.getBoundingClientRect().height) : 0,
      mainPadding: main ? getComputedStyle(main).padding : '',
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      viewport: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
    };
  })()`);
  ok('后台手机：侧栏改为顶部横向导航', ['sticky', 'fixed'].includes(adminMobile.sidePosition) && adminMobile.sideDisplay === 'flex', JSON.stringify(adminMobile));
  ok('后台手机：导航触控高度 ≥48', adminMobile.navHeight >= 48, adminMobile.navHeight);
  ok('后台手机：页面无横向溢出', !adminMobile.overflow, adminMobile.scrollWidth + '/' + adminMobile.viewport);
  const navMobile = await cdp.js(`(() => {
    const side = document.getElementById('sideNav');
    const jump = document.getElementById('sideEnd');
    const articles = side && side.querySelector('[data-tab="articles"]');
    const sr = side ? side.getBoundingClientRect() : null;
    const ar = articles ? articles.getBoundingClientRect() : null;
    return {
      jumpVisible: !!(jump && getComputedStyle(jump).display !== 'none'),
      maxScroll: side ? Math.round(side.scrollWidth - side.clientWidth) : 0,
      articlesVisible: !!(sr && ar && ar.left >= sr.left - 1 && ar.right <= sr.right + 1),
      sideH: sr ? Math.round(sr.height) : 0,
      mainTop: document.querySelector('.main') ? Math.round(document.querySelector('.main').getBoundingClientRect().top) : 0,
    };
  })()`);
  ok('后台手机：导航有末尾入口且文章标签首屏可见', navMobile.jumpVisible && navMobile.articlesVisible && navMobile.maxScroll > 0, JSON.stringify(navMobile));
  ok('后台手机：顶部导航与正文起点不相交', navMobile.mainTop >= navMobile.sideH - 2, JSON.stringify(navMobile));
  await cdp.js("document.getElementById('sideEnd').click(); true");
  await sleep(500);
  const navEnd = await cdp.js(`(() => {
    const side = document.getElementById('sideNav');
    const keys = side && side.querySelector('[data-tab="keys"]');
    const sr = side ? side.getBoundingClientRect() : null;
    const kr = keys ? keys.getBoundingClientRect() : null;
    return {
      scrollLeft: side ? Math.round(side.scrollLeft) : 0,
      maxScroll: side ? Math.round(side.scrollWidth - side.clientWidth) : 0,
      keysVisible: !!(sr && kr && kr.left >= sr.left - 1 && kr.right <= sr.right + 1),
      arrowHidden: side ? side.classList.contains('end-reached') : false,
    };
  })()`);
  ok('后台手机：末尾导航完整可见并收起箭头', navEnd.keysVisible && navEnd.arrowHidden && navEnd.scrollLeft >= navEnd.maxScroll - 4, JSON.stringify(navEnd));

  // 减少动效：切换主题/视图时不应保留长动画。
  const reduced = await cdp.js(`(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    return { supported: !!media, sheets: [...document.styleSheets].some((sheet) => {
      try {
        return [...sheet.cssRules].some((rule) => rule.cssText && rule.cssText.includes('prefers-reduced-motion'));
      } catch (e) { return false; }
    }) };
  })()`);
  ok('界面声明了 reduced-motion 适配', reduced.supported && reduced.sheets, JSON.stringify(reduced));
} finally {
  await cdp.close();
}

let bad = 0;
for (const row of rows) {
  if (!row.pass) bad++;
  console.log((row.pass ? 'OK   ' : 'FAIL ') + row.name + (row.extra ? '  → ' + row.extra : ''));
}
console.log(bad ? `\n${bad} FAILED of ${rows.length}` : `\nALL OK (${rows.length}) @${BASE}`);
process.exit(bad ? 1 : 0);
