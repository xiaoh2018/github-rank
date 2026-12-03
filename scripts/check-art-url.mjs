import { openCdp } from './lib/cdp.mjs';

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = BASE.includes('github.661026.xyz');
const rows = [];
const push = (label, ok, detail) => rows.push({ label, ok: !!ok, detail: detail === undefined ? '' : String(detail) });

const cdp = await openCdp({ width: 1440, height: 900 });
try {
  // A) 首屏带参回填。地址里的参数名是 q / cat / sort（v368 起）；aq / acat / asort 是旧名，仅作兼容。
  await cdp.send('Page.navigate', { url: BASE + '/?page=articles&asort=title&acat=%E6%8A%80%E6%9C%AF' });
  await new Promise((r) => setTimeout(r, 2500));
  const init = await cdp.js(`(function(){
    var so = document.getElementById('artSort');
    var vis = document.getElementById('artView') || document.querySelector('#artViewList');
    var shown = vis ? getComputedStyle(vis.closest('section') || vis).display !== 'none' : false;
    var box = document.getElementById('artViewList');
    var hasCards = box ? !!box.querySelector('.artgrid, .artcard, .empty') : false;
    return { sort: so ? so.value : null, shown: shown, hasCards: hasCards, url: location.search };
  })()`);
  push('带旧参数 asort=title / acat=技术 打开：状态回填，地址规范化为 sort / cat', init.sort === 'title' && /[?&]sort=title(&|$)/.test(init.url) && /[?&]cat=/.test(init.url) && !/asort=|acat=/.test(init.url), JSON.stringify(init));
  push('文章视图真的渲染了', init.hasCards, '');

  // B) 改排序 → 地址栏跟着变（真实事件链，和用户操作完全一样）。新状态只用新参数名 sort。
  const rB = await cdp.js(`(function(){
    var so = document.getElementById('artSort');
    so.value = 'old';
    so.dispatchEvent(new Event('change', {bubbles:true}));
    return location.search;
  })()`);
  push('改成旧→新后 URL 带 sort=old', /(?:^|[?&])sort=old(?:&|$)/.test(String(rB)), String(rB));

  // C) 输入关键词 → URL 带 q（同步在事件回调内完成，直接读）
  const rC = await cdp.js(`(function(){
    var sb = document.getElementById('artSearch');
    sb.value = 'Git';
    sb.dispatchEvent(new Event('input', {bubbles:true}));
    return location.search;
  })()`);
  push('输入关键词后 URL 带 q=git', /(?:^|[?&])q=git(?:&|$)/.test(String(rC)), String(rC));

  // D) 默认值不写参数：sort 回 new、清空关键词。新旧参数名都不应出现。
  const rD = await cdp.js(`(function(){
    var so = document.getElementById('artSort');
    so.value = 'new'; so.dispatchEvent(new Event('change', {bubbles:true}));
    var sb = document.getElementById('artSearch');
    sb.value = ''; sb.dispatchEvent(new Event('input', {bubbles:true}));
    return location.search;
  })()`);
  push('回到默认值时 q/sort 从 URL 消失', !/(?:^|[?&])(?:q|sort|aq|asort)=/.test(String(rD)), String(rD));

  // E) 复制带筛选的地址新开：新页面的状态与地址一致。
  //    先把原页面设成非默认状态，否则比较的是两个默认页面，永远一致。
  const src = await cdp.js(`(function(){
    var so = document.getElementById('artSort');
    so.value = 'old'; so.dispatchEvent(new Event('change', {bubbles:true}));
    var sb = document.getElementById('artSearch');
    sb.value = 'Git'; sb.dispatchEvent(new Event('input', {bubbles:true}));
    return { sort: so.value, q: sb.value, href: location.href };
  })()`);
  const cur = await cdp.js(`location.href`);
  await cdp.send('Page.navigate', { url: String(src.href).replace('#', '') });
  await new Promise((r) => setTimeout(r, 2500));
  const fresh = await cdp.js(`(function(){
    var so = document.getElementById('artSort');
    return { sort: so ? so.value : null, q: (document.getElementById('artSearch')||{}).value || '' };
  })()`);
  // 关键词写进地址时统一转成小写（搜索不区分大小写），所以比较时两边都按小写算。
  push('复制地址新开，状态与原页面一致', fresh.sort === src.sort && String(fresh.q).toLowerCase() === String(src.q).toLowerCase(), JSON.stringify({ src, fresh }));
} finally {
  await cdp.close();
}

const bad = rows.filter((r) => !r.ok);
rows.forEach((r) => console.log((r.ok ? 'OK  ' : 'FAIL') + '   ' + r.label + (r.detail ? '  [' + r.detail + ']' : '')));
console.log('\n' + (bad.length ? bad.length + ' FAILED' : 'ALL OK') + ' (' + rows.length + ')  @' + BASE);
process.exit(bad.length ? 1 : 0);
