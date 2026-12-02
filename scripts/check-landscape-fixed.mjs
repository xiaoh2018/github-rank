// 横屏低高度：固定联系/回顶按钮不能压住正文，联系面板也必须留在视口内。
import { openCdp, runner } from './lib/cdp.mjs';

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8129';
const PAGES = [
  { path: '/', root: 'main' },
  { path: '/articles', root: 'main' },
  { path: '/nav', root: '#navView' },
];
const cdp = await openCdp({ width: 844, height: 390, mobile: true });
const rows = [];
const check = (name, ok, extra) => rows.push({ name, ok, extra: extra === undefined ? '' : JSON.stringify(extra) });
const valueOf = (reply) => reply && reply.result && reply.result.result ? reply.result.result.value : undefined;

const inspect = `(() => {
  const de = document.documentElement;
  const fab = document.getElementById('contactFab');
  const top = document.getElementById('top');
  const root = document.querySelector(document.body.dataset.page === 'nav' ? '#navView' : 'main');
  const hidden = (el) => !el || el.hidden || getComputedStyle(el).display === 'none';
  const rect = (el) => el ? el.getBoundingClientRect() : null;
  const area = (a, b) => {
    if (!a || !b) return 0;
    const w = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
    const h = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
    return Math.round(w * h);
  };
  const fabRect = hidden(fab) ? null : rect(fab);
  const rootRect = rect(root);
  let contentOverlap = 0;
  const overlapHits = [];
  if (fabRect) {
    const targets = root ? root.querySelectorAll('a[href],button,input,select,textarea,p,h1,h2,h3,h4,.navcard,.item') : [];
    for (const el of targets) {
      const r = rect(el);
      if (!r || r.width < 1 || r.height < 1) continue;
      if (r.bottom < 0 || r.top > innerHeight) continue;
      if (getComputedStyle(el).visibility === 'hidden' || getComputedStyle(el).display === 'none') continue;
      const hit = area(fabRect, r);
      if (hit > 0) overlapHits.push({
        tag: el.tagName.toLowerCase(),
        cls: String(el.className || '').slice(0, 64),
        text: String(el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 48),
        area: hit,
      });
      contentOverlap += hit;
    }
  }
  return {
    vw: innerWidth,
    vh: innerHeight,
    sw: de.scrollWidth,
    cw: de.clientWidth,
    fab: fabRect ? {
      top: Math.round(fabRect.top),
      bottom: Math.round(fabRect.bottom),
      right: Math.round(fabRect.right),
      height: Math.round(fabRect.height),
    } : null,
    main: rootRect ? {
      top: Math.round(rootRect.top),
      bottom: Math.round(rootRect.bottom),
      right: Math.round(rootRect.right),
    } : null,
    overlap: contentOverlap,
    overlapHits: overlapHits.slice(0, 6),
    top: top ? {
      visible: getComputedStyle(top).opacity !== '0',
      bottom: Math.round(rect(top).bottom),
    } : null,
  };
})()`;

async function open(path) {
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'orientation', value: 'landscape' }],
  });
  await cdp.send('Page.navigate', { url: BASE + path + '?probe=' + Date.now() });
  await new Promise((r) => setTimeout(r, 2400));
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 844,
    height: 390,
    deviceScaleFactor: 1,
    mobile: true,
    screenOrientation: { type: 'landscapePrimary', angle: 90 },
  });
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'orientation', value: 'landscape' }],
  });
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'orientation', value: 'landscape' }],
  });
  await new Promise((r) => setTimeout(r, 350));
  await cdp.js('window.scrollTo(0, 0); 1');
  await new Promise((r) => setTimeout(r, 200));
  const result = await cdp.send('Runtime.evaluate', {
    expression: inspect,
    returnByValue: true,
    awaitPromise: true,
  });
  return valueOf(result);
}

try {
  await cdp.init();
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'orientation', value: 'landscape' }],
  });
  for (const { path } of PAGES) {
    const r = await open(path);
    check(path + ' 横屏无横向溢出', r && r.sw <= r.cw + 1, r);
    const fabOk = !r.fab || (r.vh - r.fab.bottom >= 60 && r.vh - r.fab.bottom <= 90);
    check(path + ' 横屏不显示悬浮联系按钮', r && !r.fab, r);
    check(path + ' 横屏正文无固定按钮遮挡', r && r.overlap === 0, r);
  }

  const openedResult = await cdp.send('Runtime.evaluate', {
    expression: `(async () => {
    if (window.scrollY > 200) window.scrollTo(0, 0);
    await new Promise((r) => setTimeout(r, 120));
    const f = document.getElementById('contactFab');
    if (!f || getComputedStyle(f).display === 'none') return { hidden: true, unavailable: true };
    f.click();
    await new Promise((r) => setTimeout(r, 240));
    const p = document.getElementById('contactPanel');
    const pr = p.getBoundingClientRect();
    const tr = document.getElementById('top').getBoundingClientRect();
    const overlap = !(pr.right <= tr.left || pr.left >= tr.right || pr.bottom <= tr.top || pr.top >= tr.bottom);
    return {
      hidden: p.hidden,
      top: Math.round(pr.top),
      bottom: Math.round(pr.bottom),
      right: Math.round(pr.right),
      vw: innerWidth,
      vh: innerHeight,
      topOverlap: overlap,
    };
  })()`,
    returnByValue: true,
    awaitPromise: true,
  });
  const opened = valueOf(openedResult);
  check('横屏不显示悬浮联系面板', opened && opened.unavailable === true && opened.hidden === true, opened);
} finally {
  await cdp.close();
}

process.exit(runner(rows) ? 1 : 0);
