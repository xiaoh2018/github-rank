// 本轮功能优化验收截图：截图前走真实交互，避免只截到首屏或骨架状态。
import fs from 'node:fs';
import path from 'node:path';
import { openCdp } from './lib/cdp.mjs';

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8129';
const OUT = 'docs/shots';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

fs.mkdirSync(OUT, { recursive: true });
const cdp = await openCdp({ width: 1440, height: 1000 });
const js = (expr) => cdp.js(expr);

async function waitFor(expr, timeout = 15000) {
  for (let elapsed = 0; elapsed < timeout; elapsed += 200) {
    if (await js(expr)) return;
    await sleep(200);
  }
  throw new Error('等待页面状态超时：' + expr);
}

async function viewport(width, height) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: width < 600,
  });
}

async function navigate(url, ready) {
  await cdp.send('Page.navigate', { url: BASE + url + (url.includes('?') ? '&' : '?') + 't=' + Date.now() });
  await waitFor(ready);
  await waitFor("!!document.getElementById('siteVer')");
  await assertVersion();
  await sleep(350);
}

async function assertVersion() {
  const actual = await js("(document.getElementById('siteVer')||{}).textContent||''");
  if (String(actual).trim() !== 'v368') throw new Error('截图版本不一致：' + actual);
}

async function capture(name) {
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const file = path.join(OUT, name);
  fs.writeFileSync(file, Buffer.from(shot.result.data, 'base64'));
  const { width, height } = await js('({width:innerWidth,height:innerHeight})');
  console.log('saved ' + file + ' ' + width + 'x' + height + ' ' + fs.statSync(file).size + 'B');
}

try {
  await cdp.init();

  await viewport(1440, 1000);
  await navigate(
    '/?page=articles&q=AI&tag=AI',
    "document.querySelectorAll('#artViewList .artcard').length>0",
  );
  await capture('function-article-1440.png');

  await viewport(390, 844);
  await navigate(
    '/?page=articles&q=AI&tag=AI',
    "document.querySelectorAll('#artViewList .artcard').length>0",
  );
  await capture('function-article-390.png');

  await viewport(1440, 1000);
  await navigate(
    '/?page=nav&task=tag%3A%22ai%20%E5%AF%B9%E8%AF%9D%22',
    "document.querySelectorAll('#navBody .navcard').length>0",
  );
  await capture('function-nav-1440.png');

  await viewport(390, 844);
  await navigate(
    '/?page=nav&task=tag%3A%22ai%20%E5%AF%B9%E8%AF%9D%22',
    "document.querySelectorAll('#navBody .navcard').length>0",
  );
  await capture('function-nav-390.png');

  await viewport(1440, 1000);
  await navigate('/articles/tech/1.html', "!document.querySelector('#reader').hidden");
  await waitFor("document.querySelectorAll('#rBody [data-related-topic],#rBody [data-related-nav]').length>0");
  await js("(function(){var n=document.querySelector('#rBody .artlinks');if(!n)return 'missing';n.scrollIntoView({block:'start'});return n.getBoundingClientRect().top;})()");
  await sleep(1200);
  await capture('function-reader-1440.png');

  await viewport(390, 844);
  await navigate('/articles/tech/1.html', "!document.querySelector('#reader').hidden");
  await waitFor("document.querySelectorAll('#rBody [data-related-topic],#rBody [data-related-nav]').length>0");
  await js("(function(){var n=document.querySelector('#rBody .artlinks');if(!n)return 'missing';n.scrollIntoView({block:'start'});return n.getBoundingClientRect().top;})()");
  await sleep(1200);
  await capture('function-reader-390.png');

  await viewport(1440, 1000);
  await navigate('/?topic=ai', "document.querySelectorAll('#list .item .name').length>0");
  await js("document.querySelector('#list').scrollIntoView({block:'start'})");
  await sleep(300);
  await capture('function-topic-1440.png');

  await viewport(390, 844);
  await navigate('/?topic=ai', "document.querySelectorAll('#list .item .name').length>0");
  await js("document.querySelector('#list').scrollIntoView({block:'start'})");
  await sleep(300);
  await capture('function-topic-390.png');
} finally {
  await cdp.close();
}
