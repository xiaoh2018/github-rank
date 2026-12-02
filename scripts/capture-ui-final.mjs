// 最终视觉验收截图：真实 Chromium，覆盖前台与后台的桌面/手机/暗色状态。
// 用法：node scripts/capture-ui-final.mjs
import fs from 'node:fs';
import path from 'node:path';
import { openCdp } from './lib/cdp.mjs';

const BASE = (process.env.PROBE_BASE || 'http://127.0.0.1:8137').replace(/\/+$/, '');
const OUT = path.resolve(process.env.SCREENSHOT_DIR || 'output/playwright/current');
const PASSWORD = process.env.ADMIN_PW || 'dev';
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const waitFor = async (cdp, expression, timeout = 15000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await cdp.js(expression)) return true;
    await sleep(160);
  }
  return false;
};

const viewport = async (cdp, width, height) => {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: width < 600,
  });
  await sleep(220);
};

const goto = async (cdp, pathname, ready) => {
  await cdp.send('Page.navigate', { url: BASE + pathname });
  await waitFor(cdp, ready);
  await sleep(700);
};

const shot = async (cdp, name, fullPage = false) => {
  let height = 0;
  if (fullPage) {
    const metrics = await cdp.send('Page.getLayoutMetrics');
    const size = metrics.result && metrics.result.cssContentSize;
    height = Math.ceil((size && size.height) || 900);
    height = Math.min(height, 10000);
    const view = await cdp.js('({w: document.documentElement.clientWidth, h: innerHeight})');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: view.w,
      height,
      deviceScaleFactor: 1,
      mobile: view.w < 600,
    });
    await sleep(250);
  }
  const result = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: fullPage,
  });
  const file = path.join(OUT, name + '.png');
  const data = result.result && result.result.data;
  if (!data) throw new Error('截图未返回图像数据：' + name);
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  console.log(name + ' -> ' + file + ' (' + fs.statSync(file).size + ' bytes)');
};

const cdp = await openCdp({ width: 1440, height: 1000 });
try {
  await cdp.init();
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { sessionStorage.setItem('adminPw', ${JSON.stringify(PASSWORD)}); } catch (e) {}`,
  });

  await viewport(cdp, 1440, 1000);
  await goto(cdp, '/?page=articles', "document.querySelectorAll('#artViewList .artcard').length > 0");
  await shot(cdp, 'articles-1440');
  await goto(cdp, '/articles', "document.querySelectorAll('.cards .acard').length > 0");
  await shot(cdp, 'article-index-1440');

  await goto(cdp, '/articles/tech/1.html', "document.querySelector('#rTitle')?.textContent.length > 0");
  await shot(cdp, 'article-detail-1440');
  await cdp.js("document.documentElement.setAttribute('data-theme','dark')");
  await sleep(250);
  await shot(cdp, 'article-detail-1440-dark');

  await goto(cdp, '/faq', "document.querySelectorAll('#list details.qa').length > 2");
  await shot(cdp, 'faq-1440');

  await viewport(cdp, 390, 844);
  await goto(cdp, '/articles', "document.querySelectorAll('.cards .acard').length > 0");
  await shot(cdp, 'article-index-390');
  await goto(cdp, '/articles/tech/1.html', "document.querySelector('#rTitle')?.textContent.length > 0");
  await shot(cdp, 'article-detail-390');
  await goto(cdp, '/faq', "document.querySelectorAll('#list details.qa').length > 2");
  await shot(cdp, 'faq-390');

  await goto(cdp, '/admin', "document.querySelector('.app') && !document.querySelector('.app').hidden");
  await sleep(1000);
  await shot(cdp, 'admin-390');

  await viewport(cdp, 800, 1000);
  await goto(cdp, '/admin', "document.querySelector('.app') && !document.querySelector('.app').hidden");
  await sleep(1000);
  await shot(cdp, 'admin-800');

  await viewport(cdp, 1440, 1000);
  await goto(cdp, '/admin', "document.querySelector('.app') && !document.querySelector('.app').hidden");
  await sleep(1000);
  await shot(cdp, 'admin-1440');
} finally {
  await cdp.close();
}
