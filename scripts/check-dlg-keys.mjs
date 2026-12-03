// 门禁：首页文章阅读器（弹窗形态）的 End / Home 键
//  弹窗打开时焦点落在标题栏的「返回文章列表」按钮上，浏览器对 End / Home 的默认滚动
//  不会作用到正文滚动区。v381 之前这两个键按下去正文纹丝不动。
//  现在：Home 回到正文开头；End 让正文最后一行停在滚动区底部（与独立文章页一致）。
//  用真实按键（Input.dispatchKeyEvent）验证，不是直接调用页面的函数。
// 用法：先起 dev-server（8123），再 node scripts/check-dlg-keys.mjs
import { openCdp, runner } from './lib/cdp.mjs';

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const W = Number(process.env.W || 1440);
const H = Number(process.env.H || 900);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rows = [];
const push = (name, ok, extra) => rows.push({ name, ok: !!ok, extra: extra === undefined ? '' : String(extra) });

const cdp = await openCdp({ width: W, height: H });
try {
  await cdp.init();
  const KEY = { End: 35, Home: 36 };
  const press = async (k) => {
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: k, windowsVirtualKeyCode: KEY[k], nativeVirtualKeyCode: KEY[k] });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: KEY[k], nativeVirtualKeyCode: KEY[k] });
    await sleep(500);
  };
  const state = () => cdp.js(`(function(){
    var s = document.getElementById('adlScroll'), b = document.getElementById('artDlgBody'), p = document.getElementById('adlProg');
    if (!s || !b) return null;
    var r = b.getBoundingClientRect(), rs = s.getBoundingClientRect();
    return {
      open: !!(document.getElementById('artDlg') || {}).open,
      busy: b.getAttribute('aria-busy'),
      top: Math.round(s.scrollTop),
      max: Math.round(s.scrollHeight - s.clientHeight),
      // 正文最后一行相对滚动区底部的位置：0 表示正好贴底，正数表示在滚动区下方（看不见）
      gap: Math.round(r.bottom - rs.bottom),
      bodyH: Math.round(r.height),
      viewH: Math.round(rs.height),
      pct: p ? Number(p.getAttribute('data-pct')) : NaN,
    };
  })()`);

  // 深链打开一篇有正文的文章
  await cdp.goto(BASE + '/?page=articles&post=' + encodeURIComponent('tech/1') + '&cb=' + Date.now(), 3000);
  let s = await state();
  push('阅读器已打开，正文渲染完成', !!s && s.open && s.busy === null, JSON.stringify(s));
  push('打开时正文在开头（scrollTop 为 0）', !!s && s.top === 0, JSON.stringify(s));
  push('正文比滚动区高（End 的落点才有意义）', !!s && s.bodyH > s.viewH, JSON.stringify(s));

  await press('End');
  s = await state();
  // 正文比滚动区高：最后一行贴着滚动区底部（允许 4px 的亚像素误差）
  push('按 End：正文最后一行停在滚动区底部', !!s && Math.abs(s.gap) <= 4, JSON.stringify(s));
  push('按 End 后阅读进度明显前进', !!s && s.pct > 50, JSON.stringify(s));

  await press('Home');
  s = await state();
  push('按 Home：回到正文开头（scrollTop 为 0）', !!s && s.top === 0, JSON.stringify(s));
  push('按 Home 后阅读进度回到 0', !!s && s.pct === 0, JSON.stringify(s));

  // 焦点在输入框里时不抢按键。密码框平时是隐藏的，所以这里临时把它显示出来再聚焦。
  // 检查的是「阅读器没有拦下这次按键」：在输入框里 End 应当照常把光标移到行尾。
  await cdp.js(`(function(){
    window.__prevented = [];
    document.addEventListener('keydown', function(e){ window.__prevented.push(e.key + ':' + e.defaultPrevented); });
    var w = document.getElementById('artDlgLock'), pw = document.getElementById('artDlgPw');
    if (!w || !pw) return;
    w.hidden = false; pw.focus();
    pw.value = 'abcdef';
    pw.setSelectionRange(0, 0);
  })()`);
  const pwFocused = await cdp.js('document.activeElement && document.activeElement.id');
  await press('End');
  const pwState = await cdp.js(`(function(){
    var pw = document.getElementById('artDlgPw');
    return { sel: pw ? pw.selectionStart : null, prevented: window.__prevented };
  })()`);
  push('焦点在密码框时 End 照常把光标移到行尾，阅读器不拦截',
    pwFocused === 'artDlgPw' && !!pwState && pwState.sel === 6 && !pwState.prevented.includes('End:true'),
    JSON.stringify({ pwFocused, pwState }));
  await cdp.js(`(function(){ document.getElementById('artDlgBack').focus(); })()`);

  // 正文比滚动区短时，End 应当滚到滚动区底部
  await cdp.js(`(function(){
    var b = document.getElementById('artDlgBody');
    b.innerHTML = '<p>短正文</p>';
  })()`);
  await sleep(300);
  await press('End');
  s = await state();
  push('短正文：按 End 滚到滚动区底部', !!s && s.max <= 2 && Math.abs(s.top) <= 2, JSON.stringify(s));
  await press('Home');
  s = await state();
  push('短正文：按 Home 回到开头', !!s && s.top === 0, JSON.stringify(s));
} finally {
  await cdp.close();
}

const bad = runner(rows);
console.log(bad === 0 ? 'ALL OK  @' + W + 'px' : '');
process.exit(bad ? 1 : 0);
