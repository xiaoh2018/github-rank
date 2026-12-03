import { openCdp, runner } from './lib/cdp.mjs';

const BASE = (process.env.PROBE_BASE || 'http://127.0.0.1:8123').replace(/\/+$/, '');
const PASSWORD = process.env.ADMIN_PW || 'dev';
const rows = [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const cdp = await openCdp({ width: 1440, height: 1000 });
try {
  await cdp.init();
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { sessionStorage.setItem('adminPw', ${JSON.stringify(PASSWORD)}); } catch (e) {}`,
  });

  for (const width of [1440, 800, 390]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height: 1000,
      deviceScaleFactor: 1,
      mobile: width < 600,
    });
    await cdp.send('Page.navigate', { url: BASE + '/admin?layout=' + width });

    let ready = false;
    for (let i = 0; i < 100; i++) {
      ready = await cdp.js("!!(document.querySelector('#app') && !document.querySelector('#app').hidden)");
      if (ready) break;
      await sleep(150);
    }
    if (!ready) throw new Error('后台未能登录：' + width + 'px');
    let healthReady = false;
    for (let i = 0; i < 30; i++) {
      healthReady = await cdp.js("!!document.querySelector('#healthBox .status-item')");
      if (healthReady) break;
      await sleep(150);
    }
    await sleep(100);

    const m = await cdp.js(`(() => {
      const app = document.querySelector('.app');
      const side = document.querySelector('.side');
      const main = document.querySelector('.main');
      const nav = side && side.querySelector('.nav');
      const healthItem = document.querySelector('#healthBox .status-item');
      const ar = app.getBoundingClientRect();
      const sr = side.getBoundingClientRect();
      const mr = main.getBoundingClientRect();
      return {
        width: innerWidth,
        appColumns: getComputedStyle(app).gridTemplateColumns,
        side: { x: Math.round(sr.x), y: Math.round(sr.y), w: Math.round(sr.width), h: Math.round(sr.height) },
        main: { x: Math.round(mr.x), y: Math.round(mr.y), w: Math.round(mr.width) },
        app: { w: Math.round(ar.width) },
        navDisplay: getComputedStyle(side).display,
        navOverflowX: getComputedStyle(side).overflowX,
        navScrollbarWidth: getComputedStyle(side).scrollbarWidth,
        navCount: side.querySelectorAll('.nav').length,
        navButtonWidth: nav ? Math.round(nav.getBoundingClientRect().width) : 0,
        sideScrollWidth: side.scrollWidth,
        sideClientWidth: side.clientWidth,
        healthReady: !!healthItem,
        healthSurface: healthItem ? getComputedStyle(healthItem).backgroundColor : '',
        healthBorder: healthItem ? getComputedStyle(healthItem).borderColor : '',
        documentScrollWidth: document.documentElement.scrollWidth,
        documentClientWidth: document.documentElement.clientWidth,
        accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
        errorBar: !document.querySelector('#errBar') || document.querySelector('#errBar').hidden
      };
    })()`);
    rows.push({
      name: width + 'px 主内容无横向溢出',
      ok: m && m.documentScrollWidth <= m.documentClientWidth + 1,
      extra: m,
    });

    rows.push({
      name: width + 'px 体检状态行使用统一白色表面',
      ok: m && m.healthReady && m.healthSurface === 'rgb(255, 255, 255)' &&
        m.healthBorder === 'rgb(221, 226, 224)',
      extra: m && {
        ready: m.healthReady,
        background: m.healthSurface,
        border: m.healthBorder,
      },
    });

    if (width > 900) {
      rows.push({
        name: '1440px 保留 224px 侧栏与主内容并排',
        ok: m && m.side.w === 224 && m.main.x >= m.side.x + m.side.w - 1,
        extra: m,
      });
    } else {
      rows.push({
        name: width + 'px 单列内容与横向导航',
        ok: m && m.main.x === 0 && m.main.y >= m.side.y + m.side.h - 1 &&
          m.navDisplay === 'flex' && m.navOverflowX === 'auto' &&
          m.navButtonWidth > 0 && m.navCount >= 10,
        extra: m,
      });
      rows.push({
        name: width + 'px 导航超出时留在侧栏内部滚动',
        ok: m && m.sideScrollWidth >= m.sideClientWidth,
        extra: m && [m.sideScrollWidth, m.sideClientWidth],
      });
      rows.push({
        name: width + 'px 隐藏原生导航滚动条且保留可滚动状态',
        ok: m && m.navScrollbarWidth === 'none' &&
          m.navOverflowX === 'auto' && m.sideScrollWidth > m.sideClientWidth,
        extra: m && {
          scrollbarWidth: m.navScrollbarWidth,
          overflowX: m.navOverflowX,
          scrollWidth: m.sideScrollWidth,
          clientWidth: m.sideClientWidth,
        },
      });
    }

    rows.push({
      name: width + 'px 使用统一青绿强调色且无后台错误条',
      ok: m && m.accent === '#287a70' && m.errorBar,
      extra: m && { accent: m.accent, errorBar: m.errorBar },
    });
  }
} finally {
  await cdp.close();
}

process.exitCode = runner(rows);
