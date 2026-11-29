// 门禁：文章编辑器摘要框下方常驻说明 + 导入 .md 后自动补摘要
const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = !!process.env.PROBE_BASE;

import { openCdp } from './lib/cdp.mjs';

let pass = 0;
const bad = [];
function ok(name, cond, detail) {
  if (cond) {
    pass++;
    console.log('OK   ' + name + (detail === undefined ? '' : '  → ' + JSON.stringify(detail)));
  } else {
    bad.push(name);
    console.log('FAIL ' + name + (detail === undefined ? '' : '  → ' + JSON.stringify(detail)));
  }
}

const html = await (await fetch(BASE + '/admin?v=' + Date.now())).text();

ok('后台有摘要提示条（#artSumAuto）', html.indexOf('id="artSumAuto"') > 0);
ok('后台有 sumAudit 函数', html.indexOf('function sumAudit') > 0);
ok('提示文案说清「列表 + AI 引用」', html.indexOf('也会被 AI 搜索引用') > 0);

if (REMOTE) {
  ok('线上导入口提到摘要', html.indexOf('已按正文首段自动填好') > 0);
} else {
  const cdp = await openCdp({ width: 1440, height: 1000 });
  await cdp.send('Page.navigate', { url: BASE + '/admin' });
  await new Promise((r) => setTimeout(r, 1200));
  await cdp.js(`(function(){ sessionStorage.setItem('adminPw','dev'); return 1; })()`);
  await cdp.send('Page.reload');
  await new Promise((r) => setTimeout(r, 1600));

  await cdp.js(`(function(){ var b = document.getElementById('artNew'); if (b) b.click(); return 1; })()`);
  await new Promise((r) => setTimeout(r, 450));

  const empty = await cdp.js(`(function(){
    return { hint: document.getElementById('artSumAuto').textContent.trim(), sum: document.getElementById('artSummary').value };
  })()`);
  ok('打开写文章时提示「留空会用正文开头」', /留空时列表会用正文开头/.test(empty.hint) && empty.sum === '', empty.hint);

  const md = [
    '# 导入测试的标题',
    '',
    '这是第一段正文，讲清楚这篇文章在讲什么，用来验证摘要提示。',
    '第二行继续。',
    '',
    '## 小节',
    '',
    '更多内容。',
  ].join('\n');
  await cdp.js(`(function(){
    var md = ${JSON.stringify(md)};
    var dt = new DataTransfer();
    dt.items.add(new File([md], 'import-test.md', { type: 'text/markdown' }));
    var inp = document.getElementById('artFile');
    inp.files = dt.files;
    inp.dispatchEvent(new Event('change', { bubbles: true }));
    return 1;
  })()`);
  await new Promise((r) => setTimeout(r, 800));
  const imported = await cdp.js(`(function(){
    var e = document.getElementById('artSumAuto');
    return { sum: document.getElementById('artSummary').value, hint: e.textContent.trim(),
             title: document.getElementById('artTitleIn').value,
             toast: (document.getElementById('toast') || {}).textContent || '' };
  })()`);
  ok('导入 .md 后摘要非空', imported.sum.length > 8, imported.sum);
  ok('提示给出摘要字数与「会显示在列表里」', /列表里会显示这句（\d+ 字）/.test(imported.hint), imported.hint);
  ok('标题来自 H1', imported.title === '导入测试的标题', imported.title);
  ok('导入后给了 toast', /已导入/.test(imported.toast), imported.toast);

  const typed = await cdp.js(`(function(){
    var t = document.getElementById('artSummary');
    t.value = '我自己写的一句摘要。';
    t.dispatchEvent(new Event('input', { bubbles: true }));
    return { hint: document.getElementById('artSumAuto').textContent.trim() };
  })()`);
  const wantLen = '我自己写的一句摘要。'.length;
  const hintLen = typed.hint.match(/（(\d+) 字）/);
  ok('手改摘要时字数跟着变', !!hintLen && Number(hintLen[1]) === wantLen, { hint: typed.hint, wantLen: wantLen });

  const cleared = await cdp.js(`(function(){
    var t = document.getElementById('artSummary');
    t.value = '';
    t.dispatchEvent(new Event('input', { bubbles: true }));
    return { hint: document.getElementById('artSumAuto').textContent.trim() };
  })()`);
  ok('清空摘要回到「留空时…」', /留空时列表会用正文开头/.test(cleared.hint), cleared.hint);

  const noPara = ['# 只有标题', '', '## 小节', '', '### 三级', ''].join('\n');
  await cdp.js(`(function(){
    var md = ${JSON.stringify(noPara)};
    var dt = new DataTransfer();
    dt.items.add(new File([md], 'only-headings.md', { type: 'text/markdown' }));
    var inp = document.getElementById('artFile');
    inp.files = dt.files;
    inp.dispatchEvent(new Event('change', { bubbles: true }));
    return 1;
  })()`);
  await new Promise((r) => setTimeout(r, 700));
  const noParaState = await cdp.js(`(function(){
    return { sum: document.getElementById('artSummary').value, hint: document.getElementById('artSumAuto').textContent.trim(),
             title: document.getElementById('artTitleIn').value };
  })()`);
  ok('只有小标题时不硬编摘要', noParaState.sum === '' && /留空时/.test(noParaState.hint), noParaState);
  ok('标题仍能从 H1 来', noParaState.title === '只有标题', noParaState.title);

  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cdp.send('Page.reload');
  await new Promise((r) => setTimeout(r, 1500));
  await cdp.js(`(function(){ var b = document.getElementById('artNew'); if (b) b.click(); return 1; })()`);
  await new Promise((r) => setTimeout(r, 500));
  const mob = await cdp.js(`(function(){
    var e = document.getElementById('artSumAuto');
    var r = e ? e.getBoundingClientRect() : { width: 0 };
    return { w: Math.round(r.width), sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth };
  })()`);
  ok('390 下提示条不撑破对话框', mob.w > 100 && mob.sw <= mob.cw + 1, mob);

  await cdp.close();
}

if (bad.length) {
  console.log('\n' + bad.length + ' 项失败');
  process.exit(1);
}
console.log('\nALL OK (' + pass + ')  @' + BASE);