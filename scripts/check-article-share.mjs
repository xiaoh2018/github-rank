// 文章分享：手机用系统分享（navigator.share），桌面保留「复制链接」
import { openCdp } from './lib/cdp.mjs';
import fs from 'node:fs';

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = BASE.includes('github.661026.xyz');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
let bad = 0;
function push(name, ok, detail) {
  results.push({ name, ok, detail });
  if (!ok) bad++;
  console.log((ok ? 'OK    ' : 'FAIL  ') + name + (detail ? '  [' + detail + ']' : ''));
}

const STUB = "Object.defineProperty(navigator, 'share', { configurable: true, value: function (d) { window.__shared = d; return Promise.resolve(); } });";

if (REMOTE) {
  const home = await (await fetch(BASE + '/?v=' + Date.now())).text();
  const arts = await (await fetch(BASE + '/articles?page=1&v=' + Date.now())).text();
  push('首页文章弹窗有「分享」按钮', home.indexOf('id="adlShare"') >= 0, '');
  push('静态文章页有「分享」按钮', arts.indexOf('id="rShare"') >= 0, '');
  console.log('\n' + (bad === 0 ? 'ALL OK' : 'FAILED ' + bad) + ' (' + results.length + ')');
  process.exit(bad === 0 ? 0 : 1);
}

const arts0 = JSON.parse(fs.readFileSync('data/articles.json', 'utf8'));
const list = Array.isArray(arts0) ? arts0 : arts0.articles || [];
const a0 = list.find((a) => a && !a.locked && !a.draft && a.slug) || list[0];
const canonical = '/articles/' + a0.slug + '.html';

// A. 390（有 navigator.share）：弹窗 + 静态页
{
  const cdp = await openCdp({ width: 390, height: 844, mobile: true, onEvent: () => {} });
  const js = (e) => cdp.js(e);
  try {
    await cdp.init();
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: STUB });
    await cdp.goto(BASE + '/?page=articles', 2400);
    await js("(function(){var a=document.querySelector('.artcard a, .acard a, .artcard-min a');if(a)a.click();return !!a;})()");
    await wait(1200);

    const shown = await js("(function(){var b=document.getElementById('adlShare');if(!b)return 'no-btn';return b.hidden?false:true;})()");
    push('弹窗里有「分享」按钮且可见（手机）', shown === true, String(shown));
    const copyStill = await js("(function(){var b=document.getElementById('adlCopy');if(!b)return 'no';var r=b.getBoundingClientRect();return r.width>0;})()");
    push('「复制链接」仍然保留', copyStill === true, String(copyStill));

    await js("document.getElementById('adlShare').click();");
    await wait(400);
    const shared = await js('window.__shared || null');
    push('点「分享」调起系统分享', !!shared, JSON.stringify(shared));
    const okUrl = !!(shared && typeof shared.url === 'string' && /\/articles\/[a-z0-9-]+\/\d+\.html$/.test(shared.url));
    push('分享的地址是文章规范地址', okUrl === true, shared ? shared.url : 'null');
    push('分享带上了文章标题', !!(shared && typeof shared.title === 'string' && shared.title.length > 0), shared ? String(shared.title).slice(0, 24) : 'null');

    // 静态页
    await cdp.goto(BASE + canonical, 2400);
    const rShown = await js("(function(){var b=document.getElementById('rShare');if(!b)return 'no-btn';return !b.hidden;})()");
    push('静态文章页「分享」按钮可见（手机）', rShown === true, String(rShown));
    await js("document.getElementById('rShare').click();");
    await wait(400);
    const shared2 = await js('window.__shared || null');
    const okUrl2 = shared2 && typeof shared2.url === 'string' && shared2.url.includes(canonical);
    push('静态页分享的地址就是当前文章', okUrl2 === true, shared2 ? shared2.url : 'null');
    const overflow = await js('({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth})');
    push('390 不横向溢出', overflow.sw <= overflow.cw + 1, JSON.stringify(overflow));
  } finally {
    await cdp.close();
  }
}

// B. 1440（没有 navigator.share）：按钮应保持隐藏
{
  const cdp = await openCdp({ width: 1440, height: 900, onEvent: () => {} });
  const js = (e) => cdp.js(e);
  try {
    await cdp.init();
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: "Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });" });
    await cdp.goto(BASE + '/?page=articles', 2400);
    await js("(function(){var a=document.querySelector('.artcard a, .acard a, .artcard-min a');if(a)a.click();return !!a;})()");
    await wait(1200);
    const hidden = await js("(function(){var b=document.getElementById('adlShare');if(!b)return 'no-btn';return b.hidden;})()");
    push('没有系统分享能力时不显示「分享」', hidden === true, String(hidden));
  } finally {
    await cdp.close();
  }
}

console.log('\n' + (bad === 0 ? 'ALL OK' : 'FAILED ' + bad) + ' (' + results.length + ')');
process.exit(bad === 0 ? 0 : 1);
