// 设置面板：本地数据一览 + 逐项清除 + 全部清空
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
  push('线上有「本地数据」卡', home.indexOf('id="localSum"') >= 0 && home.indexOf('id="localClear"') >= 0, '');
  push('线上有逐项清除的实现', js.indexOf('function localPaint') >= 0 && js.indexOf('data-ldel') >= 0, '');
  console.log('\n' + (bad === 0 ? 'ALL OK' : 'FAILED ' + bad) + ' (' + results.length + ')');
  process.exit(bad === 0 ? 0 : 1);
}

const cdp = await openCdp({ width: 390, height: 844, mobile: true, onEvent: () => {} });
const js = (e) => cdp.js(e);
try {
  await cdp.init();
  await cdp.goto(BASE + '/', 2000);
  await js(`(function(){
    localStorage.setItem('ghrank:favs', JSON.stringify(['facebook/react','vuejs/core']));
    localStorage.setItem('ghrank:blocked', JSON.stringify(['jquery/jquery']));
    localStorage.setItem('ghrank:dens', 'compact');
    localStorage.setItem('ghrank:cache:week', JSON.stringify({ at: Date.now(), repos: [1,2,3] }));
    return 1;
  })()`);
  await cdp.send('Page.reload');
  await wait(2000);
  await js("document.getElementById('btnSettings').click();");
  await wait(600);

  const sum = await js("(document.getElementById('localSum')||{}).textContent||''");
  push('设置面板说清本地存了几项', /本地存了 \d+ 项/.test(sum), sum.slice(0, 40));
  const count = await js("Number(document.getElementById('localCount').textContent)");
  push('统计到至少 4 项（收藏/屏蔽/密度/缓存）', count >= 4, String(count));

  await js("(function(){var d=document.getElementById('localWrap');if(d)d.open=true;return 1;})()");
  await wait(200);
  const rows = await js("document.querySelectorAll('#localBox .local-row').length");
  push('逐项列表的行数与统计一致', rows === count, rows + ' vs ' + count);
  const labels = await js("[...document.querySelectorAll('#localBox .local-name')].map(function(x){return x.textContent;})");
  push('用了人话名字（不是原始 key）', labels.includes('收藏的项目') && labels.includes('列表密度'), JSON.stringify(labels.slice(0, 6)));
  const sizes = await js("[...document.querySelectorAll('#localBox .local-size')].map(function(x){return x.textContent;})");
  push('每项显示占用大小', sizes.length === count && sizes.every((s) => /B|KB/.test(s)), JSON.stringify(sizes.slice(0, 4)));

  const before = await js("localStorage.getItem('ghrank:favs') !== null");
  await js("document.querySelector('#localBox [data-ldel=\"ghrank:favs\"]').click();");
  await wait(400);
  const after = await js("localStorage.getItem('ghrank:favs') === null && localStorage.getItem('ghrank:blocked') !== null");
  push('点单项「清除」只清这一项', before === true && after === true, '');
  const msg = await js("(document.getElementById('localMsg')||{}).textContent||''");
  push('清完给一句人话提示', /已清除/.test(msg) && /刷新/.test(msg), msg.slice(0, 40));
  const rows2 = await js("document.querySelectorAll('#localBox .local-row').length");
  push('清完列表当场变少', rows2 === count - 1, rows2 + ' vs ' + (count - 1));

  await js('window.confirm = function () { return true; };');
  await js("document.getElementById('localClear').click();");
  await wait(2600);
  const cleared = await js(`({favs:localStorage.getItem('ghrank:favs'), blocked:localStorage.getItem('ghrank:blocked'), dens:localStorage.getItem('ghrank:dens')})`);
  push('「清除全部本地数据」把收藏/屏蔽/密度都清掉', cleared.favs === null && cleared.blocked === null && cleared.dens === null, JSON.stringify(cleared));

  await js("document.getElementById('btnSettings').click();");
  await wait(500);
  await js("(function(){var d=document.getElementById('localWrap');if(d)d.open=true;return 1;})()");
  await wait(200);
  const labels2 = await js("[...document.querySelectorAll('#localBox .local-name')].map(function(x){return x.textContent;})");
  push('清空后列表里不再有收藏/屏蔽', !labels2.includes('收藏的项目') && !labels2.includes('屏蔽的项目'), JSON.stringify(labels2));

  const overflow = await js('({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth})');
  push('390 不横向溢出', overflow.sw <= overflow.cw + 1, JSON.stringify(overflow));
} finally {
  await cdp.close();
}

console.log('\n' + (bad === 0 ? 'ALL OK' : 'FAILED ' + bad) + ' (' + results.length + ')');
process.exit(bad === 0 ? 0 : 1);
