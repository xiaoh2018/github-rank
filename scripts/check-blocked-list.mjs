// 「不感兴趣」闭环：屏蔽清单里能看到、能逐条解除、能清空
import { openCdp } from './lib/cdp.mjs';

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

if (REMOTE) {
  const home = await (await fetch(BASE + '/?v=' + Date.now())).text();
  const js = await (await fetch(BASE + '/js/bundle.js?v=' + Date.now())).text();
  push('线上首页有「屏蔽的项目」清单容器', home.indexOf('id="blkWrap"') >= 0 && home.indexOf('id="blkCount"') >= 0, '');
  push('线上有逐条解除的实现', js.indexOf('function blkPaint') >= 0 && js.indexOf('data-blkunblock') >= 0, '');
  console.log('\n' + (bad === 0 ? 'ALL OK' : 'FAILED ' + bad) + ' (' + results.length + ')');
  process.exit(bad === 0 ? 0 : 1);
}

const cdp = await openCdp({ width: 390, height: 844, mobile: true, onEvent: () => {} });
const js = (e) => cdp.js(e);
const blocked = () => js("JSON.parse(localStorage.getItem('ghrank:blocked')||'[]')");

try {
  await cdp.init();
  await cdp.goto(BASE + '/', 2000);
  await js("localStorage.setItem('ghrank:blocked', JSON.stringify(['facebook/react','vuejs/core']));");
  await cdp.send('Page.reload');
  await wait(2200);
  await js("document.getElementById('btnSettings').click();");
  await wait(500);

  const hasWrap = await js("!!document.getElementById('blkWrap')");
  push('设置面板里有「屏蔽的项目」清单', hasWrap === true, String(hasWrap));
  const count1 = await js("document.getElementById('blkCount').textContent");
  push('清单标题显示条数', count1 === '2', String(count1));
  const rows1 = await js("document.querySelectorAll('#blkBox .blk-row').length");
  push('清单里两行', rows1 === 2, String(rows1));
  const names1 = await js("[...document.querySelectorAll('#blkBox .blk-name')].map(function(x){return x.textContent;})");
  push('每行写着仓库全名', JSON.stringify(names1) === JSON.stringify(['facebook/react','vuejs/core']), JSON.stringify(names1));
  const hrefs = await js("[...document.querySelectorAll('#blkBox .blk-name')].map(function(x){return x.getAttribute('href');})");
  push('仓库名链到 GitHub', hrefs.every(function (h) { return /^https:\/\/github\.com\/[^/]+\/[^/]+$/.test(h || ''); }), JSON.stringify(hrefs));
  const bar1 = await js("(function(){var b=document.getElementById('blockBar');return b&&!b.hidden;})()");
  push('列表上方提示「已屏蔽 N 个」', bar1 === true, String(bar1));

  await js("document.querySelector('#blkBox [data-blkunblock]').click();");
  await wait(500);
  const after1 = await blocked();
  push('点「解除」只解除那一个', JSON.stringify(after1) === JSON.stringify(['vuejs/core']), JSON.stringify(after1));
  const count2 = await js("document.getElementById('blkCount').textContent");
  push('清单条数跟着变成 1', count2 === '1', String(count2));

  await js("document.querySelector('#blkBox [data-blkunblock]').click();");
  await wait(500);
  const after2 = await blocked();
  push('全部解除后本地为空', Array.isArray(after2) && after2.length === 0, JSON.stringify(after2));
  const empty = await js("document.getElementById('blkBox').textContent");
  push('空态说清怎么产生屏蔽', /还没有屏蔽任何项目/.test(String(empty)) && /不感兴趣/.test(String(empty)), String(empty).slice(0, 40));
  const bar2 = await js("(function(){var b=document.getElementById('blockBar');return !b||b.hidden;})()");
  push('清空后列表上方提示消失', bar2 === true, String(bar2));

  const overflow = await js('({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth})');
  push('390 不横向溢出', overflow.sw <= overflow.cw + 1, JSON.stringify(overflow));

  await js("localStorage.removeItem('ghrank:blocked');");
} finally {
  await cdp.close();
}

console.log('\n' + (bad === 0 ? 'ALL OK' : 'FAILED ' + bad) + ' (' + results.length + ')');
process.exit(bad === 0 ? 0 : 1);
