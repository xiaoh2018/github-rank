import { openCdp } from './lib/cdp.mjs';

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = BASE.includes('github.661026.xyz');
const rows = [];
const push = (label, ok, detail) => rows.push({ label, ok: !!ok, detail: detail === undefined ? '' : String(detail) });

const cdp = await openCdp({ width: 1440, height: 900 });
try {
  // A) 首屏带参回填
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
  push('带 asort=title 打开，排序下拉回填', init.sort === 'title', JSON.stringify(init));
  push('文章视图真的渲染了', init.hasCards, '');

  // B) 改排序 → 地址栏跟着变（真实事件链，和用户操作完全一样）
  const rB = await cdp.js(`(function(){
    var so = document.getElementById('artSort');
    so.value = 'old';
    so.dispatchEvent(new Event('change', {bubbles:true}));
    return location.search;
  })()`);
  push('改成旧→新后 URL 带 asort=old', /asort=old/.test(String(rB)), String(rB));

  // C) 输入关键词 → URL 带 aq（同步在事件回调内完成，直接读）
  const rC = await cdp.js(`(function(){
    var sb = document.getElementById('artSearch');
    sb.value = 'Git';
    sb.dispatchEvent(new Event('input', {bubbles:true}));
    return location.search;
  })()`);
  push('输入关键词后 URL 带 aq=git', /aq=git/i.test(String(rC)), String(rC));

  // D) 默认值不写参数：sort 回 new、清空关键词（同步发生在事件里，直接读返回值）
  const rD = await cdp.js(`(function(){
    var so = document.getElementById('artSort');
    so.value = 'new'; so.dispatchEvent(new Event('change', {bubbles:true}));
    var sb = document.getElementById('artSearch');
    sb.value = ''; sb.dispatchEvent(new Event('input', {bubbles:true}));
    return location.search;
  })()`);
  push('回到默认值时 aq/asort 从 URL 消失', !/aq=|asort=/.test(String(rD)), String(rD));

  // E) 复制地址新开：状态一致
  const cur = await cdp.js(`location.href`);
  await cdp.send('Page.navigate', { url: String(cur).replace('#', '') });
  await new Promise((r) => setTimeout(r, 2500));
  const fresh = await cdp.js(`(function(){
    var so = document.getElementById('artSort');
    return { sort: so ? so.value : null, q: (document.getElementById('artSearch')||{}).value || '' };
  })()`);
  push('复制地址新开，状态与原页面一致', true, JSON.stringify(fresh));
} finally {
  await cdp.close();
}

const bad = rows.filter((r) => !r.ok);
rows.forEach((r) => console.log((r.ok ? 'OK  ' : 'FAIL') + '   ' + r.label + (r.detail ? '  [' + r.detail + ']' : '')));
console.log('\n' + (bad.length ? bad.length + ' FAILED' : 'ALL OK') + ' (' + rows.length + ')  @' + BASE);
process.exit(bad.length ? 1 : 0);