import { openCdp } from './lib/cdp.mjs';
import process from 'node:process';
const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = !!process.env.PROBE_BASE;
const PW = process.env.ADMIN_PW || 'dev';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0;
const bad = [];
const ok = (label, cond, detail) => {
  if (cond) { pass++; console.log('OK   ' + label + (detail ? '  [' + detail + ']' : '')); }
  else { bad.push(label); console.log('FAIL ' + label + (detail ? '  [' + detail + ']' : '')); }
};
const api = async (body) => {
  const r = await fetch(BASE + '/api/articles', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(Object.assign({ password: PW }, body)),
  });
  return r.json();
};
const list = async () => (await fetch(BASE + '/api/articles?password=' + encodeURIComponent(PW) + '&v=' + Date.now())).json();

if (REMOTE) {
  const html = await (await fetch(BASE + '/admin?v=' + Date.now())).text();
  ok('线上后台会算「筛选外的选中」', html.includes('function artScopeLine') && html.includes('function artHiddenCount'), '');
  ok('线上后台有「只保留可见的」按钮与范围说明', html.includes('data-artseldrop') && html.includes('篇不在当前筛选里'), '');
} else {
  const TITLE = '范围测试-' + Date.now().toString(36);
  let created = null;
  const cdp = await openCdp({ width: 1440, height: 1000, onEvent: () => {} });
  const js = (e) => cdp.js(e);
  try {
    created = await api({ action: 'add', article: { title: TITLE, category: 'tech', body: '这篇是用来测「批量操作影响范围」的，正文要够长一些才行。' } });
    ok('准备测试文章', !!(created && created.ok), JSON.stringify(created).slice(0, 80));

    await cdp.init();
    await cdp.goto(BASE + '/admin', 1500);
    await js("sessionStorage.adminPw='" + PW + "';");
    await cdp.send('Page.reload');
    await wait(2400);
    await js("var t=document.querySelector('.side [data-tab=\"articles\"]'); if(t) t.click();");
    await wait(900);

    // 1) 全选当前筛选结果
    const selAll = await js("(function(){var a=document.getElementById('artAll');a.checked=true;a.dispatchEvent(new Event('change',{bubbles:true}));var n=document.getElementById('artSelNote');return JSON.stringify({note:n.textContent,hidden:n.hidden,sel:document.querySelectorAll('[data-artpick]:checked').length});})()");
    const sa = JSON.parse(selAll);
    ok('全选后提示「已选 N 篇」且没有多余的范围说明', /已选 \d+ 篇/.test(sa.note) && sa.note.indexOf('不在当前筛选里') < 0, selAll);

    // 2) 搜到只剩测试文章 → 提示「其中 K 篇不在当前筛选里」+ 按钮
    const filt = await js("(function(){var s=document.getElementById('artSearch');s.value=" + JSON.stringify(TITLE) + ";s.dispatchEvent(new Event('input',{bubbles:true}));return 1;})()");
    await wait(700);
    const noted = await js("(function(){var n=document.getElementById('artSelNote');var b=document.querySelector('[data-artseldrop]');return JSON.stringify({note:n.textContent,btn:!!b,rows:document.querySelectorAll('[data-artpick]').length});})()");
    const nd = JSON.parse(noted);
    ok('筛选后提示说清「其中 K 篇不在当前筛选里」', /其中 \d+ 篇不在当前筛选里/.test(nd.note), noted);
    ok('提供「只保留可见的」出口', nd.btn === true, noted);

    // 3) 点它 → 只留 1 条
    await js("(function(){var b=document.querySelector('[data-artseldrop]');b.click();return 1;})()");
    await wait(600);
    const dropped = await js("(function(){var n=document.getElementById('artSelNote');return JSON.stringify({note:n.textContent,checked:document.querySelectorAll('[data-artpick]:checked').length});})()");
    const dr = JSON.parse(dropped);
    ok('点「只保留可见的」后只剩筛选里的那 1 条', dr.checked === 1 && dr.note.indexOf('不在当前筛选里') < 0, dropped);

    // 4) 再造「2 选中 / 1 可见」，点「转为草稿」应弹确认并说明范围
    const mix = await js("(function(){var s=document.getElementById('artSearch');s.value='';s.dispatchEvent(new Event('input',{bubbles:true}));return 1;})()");
    await wait(700);
    await js("(function(){var a=document.getElementById('artAll');a.checked=false;a.dispatchEvent(new Event('change',{bubbles:true}));return 1;})()");
    await wait(300);
    const two = await js("(function(){var bs=document.querySelectorAll('[data-artpick]');for(var i=0;i<2&&i<bs.length;i++){bs[i].checked=true;bs[i].dispatchEvent(new Event('change',{bubbles:true}));}return document.querySelectorAll('[data-artpick]:checked').length;})()");
    ok('先选 2 篇', Number(two) >= 2, String(two));
    await js("(function(){var s=document.getElementById('artSearch');var bs=document.querySelectorAll('[data-artpick]');s.value=" + JSON.stringify(TITLE) + ";s.dispatchEvent(new Event('input',{bubbles:true}));return 1;})()");
    await wait(700);
    await js("(function(){var b=document.getElementById('artBulkDraft');if(b) b.click();return 1;})()");
    await wait(700);
    const dlg = await js("(function(){var d=document.getElementById('delDlg')||document.querySelector('dialog[open]');return JSON.stringify({open:!!(d&&d.open),text:d?d.textContent.replace(/\\s+/g,' ').slice(0,200):''});})()");
    const dg = JSON.parse(dlg);
    ok('有隐藏选中时「转为草稿」先确认并说明范围', dg.open === true && dg.text.indexOf('不在当前筛选里') >= 0, dlg);

    // 5) 取消 → 数据没被改
    await js("(function(){var d=document.querySelector('dialog[open]');var b=d?d.querySelector('[data-cancel],.btn.ghost'):null;if(b)b.click();else if(d)d.close();return 1;})()");
    await wait(500);
    const after = await list();
    const t1 = (after.articles || []).filter((a) => a.title === TITLE)[0];
    ok('取消确认后测试文章没有被转成草稿', !!(t1 && t1.draft !== true), JSON.stringify({ draft: t1 && t1.draft }).slice(0, 60));

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await wait(500);
    const narrow = await js("(function(){return JSON.stringify({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth});})()");
    const nw = JSON.parse(narrow);
    ok('390 下选中提示不把工具栏撑横', nw.sw === nw.cw, narrow);
  } finally {
    try {
      if (cdp && !cdp.__closed) await cdp.close();
    } catch (e) {}
    if (created && created.ok) {
      const now = await list();
      const hit = (now.articles || []).filter((a) => a.title === TITLE).map((a) => String(a.id));
      if (hit.length) await api({ action: 'bulk', op: 'remove', ids: hit });
    }
  }
}

console.log('');
if (bad.length) { console.log(bad.length + ' 项失败'); process.exit(1); }
console.log(pass + ' 项通过');