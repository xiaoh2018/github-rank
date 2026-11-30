// 门禁：榜单卡片点开后的详情抽屉要「真的能打开」。
// 背景（2026-12-01）：静态榜单数据里 created/updated/pushed 是 unix 秒、没有 url，
// 而抽屉里写了 (r.created || '').slice(0,10) 与 drawerTitle.href = r.url ——
// 线上点开就是一条 TypeError，抽屉永远停在「加载详情…」，标题链接变成 "undefined"。
// 过去没有任何门禁碰过抽屉，所以这个 bug 一路上了线。
import fs from 'node:fs';
import { openCdp, runner } from './lib/cdp.mjs';

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = !BASE.includes('127.0.0.1');
const rows = [];
const push = (name, ok, extra) => rows.push({ name, ok: !!ok, extra: extra === undefined ? '' : String(extra) });

const isIsoDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));

// 静态断言：数据形状的适配层必须在，旧写法不许回来（否则线上又是一条 TypeError）
const bundleSrc = (() => {
  try {
    return fs.readFileSync('js/bundle.js', 'utf8');
  } catch (e) {
    return '';
  }
})();
push('bundle 里有 normalizeRepo 适配层', /function normalizeRepo\(/.test(bundleSrc), '');
push('榜单数据统一过 normalizeRepo', /repos\s*\|\|\s*\[\]\)\.map\(normalizeRepo\)/.test(bundleSrc), '');
push('抽屉标题走 repoUrl 兜底', bundleSrc.indexOf("$('drawerTitle').href = repoUrl(r)") >= 0, '');
push('没有对 created 直接 slice 的老写法', bundleSrc.indexOf("(r.created || '').slice") < 0, '');
push('更新时间排序用 tsMs（不是 new Date(秒)）', /tsMs\(b\.updated\)\s*-\s*tsMs\(a\.updated\)/.test(bundleSrc), '');
push('CSV 导出用 repoUrl', /rows\.push\(\[i \+ 1, r\.name, repoUrl\(r\)/.test(bundleSrc), '');

// ---------- 线上：只看源码里有没有兜底，不做交互 ----------
if (REMOTE) {
  const home = await (await fetch(BASE + '/')).text();
  const js = await (await fetch(BASE + '/js/bundle.js?v=' + Date.now())).text();
  push('线上 bundle 里有地址兜底函数 repoUrl', /function repoUrl\(/.test(js), '');
  push('线上 bundle 里有 unix 秒换算 tsMs', /function tsMs\(/.test(js), '');
  push('抽屉标题不再直接吃 r.url', js.indexOf("$('drawerTitle').href = r.url") < 0, '');
  push('创建时间走 isoDay 而不是 slice', /isoDay\(r\.created\)/.test(js) && js.indexOf('(r.created || \'\').slice') < 0, '');
  push('首页仍是静态榜单文件', home.indexOf('/data/repos-week.js') >= 0, '');
  process.exit(runner(rows));
}

// ---------- 本地：真点开一个卡片 ----------
const exc = [];
const cdp = await openCdp({
  width: 1440,
  height: 1000,
  onEvent: (m) => {
    if (m.method !== 'Runtime.exceptionThrown') return;
    const d = m.params.exceptionDetails || {};
    const desc = (d.exception && d.exception.description) || d.text || '';
    exc.push(desc.split('\n')[0].slice(0, 160));
  },
});
try {
  await cdp.init({ cacheDisabled: true });
  await cdp.goto(BASE + '/?range=week&t=' + Date.now(), 2600);

  const first = await cdp.js(`(function(){
    var it=document.querySelector('#list .item:not(.ad-inline)');
    if(!it) return null;
    var a=it.querySelector('a.name');
    return a?{name:a.textContent.trim(), href:a.getAttribute('href')||''}:null;
  })()`);
  push('首页能拿到第一张卡', !!(first && first.name), first && first.name);

  await cdp.js(`document.querySelector('#list .item:not(.ad-inline) a.name').click()`);
  await new Promise((r) => setTimeout(r, 4200));

  const d = await cdp.js(`(function(){
    var dr=document.getElementById('drawer'), b=document.getElementById('drawerBody');
    var t=document.getElementById('drawerTitle');
    var txt=(b && b.innerText) || '';
    var links=[].map.call(document.querySelectorAll('#drawerBody a'),function(a){return a.getAttribute('href')||'';});
    return {open: dr ? !dr.hidden : false, title: t ? t.textContent : '', titleHref: t ? (t.getAttribute('href') || '') : '',
      stuck: txt.indexOf('加载详情') >= 0, text: txt, readme: !!document.getElementById('readmeWrap'),
      links: links.slice(0, 6)};
  })()`);

  push('点卡片后抽屉打开', d && d.open, d && d.open);
  push('抽屉不再停在「加载详情…」', d && !d.stuck, d && d.stuck);
  push('抽屉正文有实际内容（≥60 字）', d && (d.text || '').length >= 60, d && (d.text || '').length);
  push('抽屉标题是 owner/repo', d && /^[\w.-]+\/[\w.-]+$/.test(d.title || ''), d && d.title);
  push('标题链接指向 GitHub 仓库', d && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(d.titleHref || ''), d && d.titleHref);
  push('标题链接不是字符串 undefined', d && d.titleHref.indexOf('undefined') < 0, d && d.titleHref);
  push('正文里没有 undefined 字样', d && (d.text || '').indexOf('undefined') < 0, d && (d.text || '').slice(0, 60));
  const createdM = ((d && d.text) || '').match(/创建于[ \u00a0]*(\d{4}-\d{2}-\d{2})/);
  push('创建时间是 YYYY-MM-DD', !!(createdM && isIsoDay(createdM[1])), createdM ? createdM[1] : '');
  const actM = ((d && d.text) || '').match(/活跃[ \u00a0]*(\d+)/);
  push('有「活跃 NN」这类活跃度', !!actM, actM ? actM[0] : '');
  push('README 区块渲染出来了', d && d.readme, d && d.readme);

  push('抽屉里的外链都是 https', d && (d.links || []).every((u) => /^https:\/\//.test(u)), d && JSON.stringify(d.links));
  push('打开的抽屉没有 JS 异常', exc.length === 0, exc.join(' | ').slice(0, 200));

  // 关闭：Esc
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await new Promise((r) => setTimeout(r, 600));
  const closed = await cdp.js(`(function(){var dr=document.getElementById('drawer');return dr?dr.hidden:true;})()`);
  push('Esc 能关掉抽屉', !!closed, closed);

  // 窄屏：390 下也能打开、不横向溢出
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
  await cdp.goto(BASE + '/?range=week&t=' + Date.now(), 2600);
  await cdp.js(`document.querySelector('#list .item:not(.ad-inline) a.name').click()`);
  await new Promise((r) => setTimeout(r, 4200));
  const m = await cdp.js(`(function(){
    var dr=document.getElementById('drawer'), b=document.getElementById('drawerBody');
    var txt=(b && b.innerText) || '';
    var r=dr?dr.getBoundingClientRect():{width:0};
    return {open: dr ? !dr.hidden : false, stuck: txt.indexOf('加载详情') >= 0, w: Math.round(r.width),
      sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth};
  })()`);
  push('390 下抽屉也能打开', m && m.open && !m.stuck, m && m.open + '/' + m.stuck);
  push('390 下抽屉不横向溢出', m && m.sw <= m.cw + 1, m && m.sw + '/' + m.cw);
  push('390 下全程没有 JS 异常', exc.length === 0, exc.join(' | ').slice(0, 200));
} finally {
  await cdp.close();
}
process.exit(runner(rows));
