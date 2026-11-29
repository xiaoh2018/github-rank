// 批量「转为草稿」的撤销：真实走一遍 UI（勾选 → 转草稿 → 撤销上一步）
import { openCdp } from './lib/cdp.mjs';

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = BASE.includes('github.661026.xyz');
const PW = process.env.ADMIN_PW || 'dev';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
let bad = 0;
function push(name, ok, detail) {
  results.push({ name, ok, detail });
  if (!ok) bad++;
  console.log((ok ? 'OK    ' : 'FAIL  ') + name + (detail ? '  [' + detail + ']' : ''));
}

const api = (body) =>
  fetch(BASE + '/api/articles', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(Object.assign({ password: PW }, body)),
  }).then((r) => r.json());

if (REMOTE) {
  const html = await (await fetch(BASE + '/admin?v=' + Date.now())).text();
  const draftBlock = html.indexOf("op: 'draft'") >= 0 ? html.slice(html.indexOf("op: 'draft'"), html.indexOf("op: 'draft'") + 400) : '';
  push('转草稿的处理里会存撤销快照', draftBlock.indexOf('artUndoSet(prevSnapshot)') >= 0, draftBlock.slice(0, 60));
  push('撤销快照是深拷贝', html.indexOf('JSON.parse(JSON.stringify(prev || []))') >= 0, '');
  console.log('\n' + (bad === 0 ? 'ALL OK' : 'FAILED ' + bad) + ' (' + results.length + ')');
  process.exit(bad === 0 ? 0 : 1);
}

const before = await (await fetch(BASE + '/api/articles?password=' + encodeURIComponent(PW))).json();
const countBefore = (before.articles || []).length;
const created = await api({
  action: 'add',
  article: { title: '批量撤销测试', date: '2026-11-29', summary: '门禁临时文章', body: '撤销测试正文', category: '' },
});
if (!created.ok) {
  console.log('建临时文章失败：' + JSON.stringify(created).slice(0, 200));
  process.exit(2);
}
const list1 = await (await fetch(BASE + '/api/articles?password=' + encodeURIComponent(PW))).json();
const temp = (list1.articles || []).filter((a) => a && a.title === '批量撤销测试').pop();
const id = String((temp && temp.id) || '');

const cdp = await openCdp({ width: 1440, height: 900, onEvent: () => {} });
const js = (e) => cdp.js(e);

try {
  await cdp.init();
  await cdp.goto(BASE + '/admin', 1200);
  await js("sessionStorage.setItem('adminPw','" + PW + "');");
  await cdp.send('Page.reload');
  await wait(2600);
  await js(`(function(){document.querySelector('.side [data-tab="articles"]').click();return 1;})()`);
  await wait(600);

  const rowOk = await js(`(function(){return !!document.querySelector('[data-artpick="${id}"]');})()`);
  push('新建的文章出现在列表里', rowOk === true, 'id=' + id);

  await js(`(function(){var c=document.querySelector('[data-artpick="${id}"]');c.click();return 1;})()`);
  await wait(300);
  const draftBtnOn = await js(`(function(){var b=document.getElementById('artBulkDraft');return !!b && !b.disabled;})()`);
  push('勾选后「转为草稿」可点', draftBtnOn === true, String(draftBtnOn));

  await js(`(function(){document.getElementById('artBulkDraft').click();return 1;})()`);
  await wait(1400);
  const undoOn = await js(`(function(){var b=document.getElementById('artUndo');return !!b && !b.disabled;})()`);
  push('转完草稿后「撤销上一步」变可点', undoOn === true, String(undoOn));

  const toastText = await js(`(function(){var t=document.getElementById('toast');return t?t.textContent:'';})()`);
  push('提示里说明可以撤销', /可撤销/.test(String(toastText)), String(toastText).slice(0, 50));

  const afterDraft = await (await fetch(BASE + '/api/articles?password=' + encodeURIComponent(PW))).json();
  const d1 = (afterDraft.articles || []).find((a) => String(a.id) === id);
  push('服务端确实变成了草稿', !!d1 && d1.draft === true, 'draft=' + (d1 && d1.draft));

  const pub = await (await fetch(BASE + '/data/articles.json?v=' + Date.now())).json();
  const inPublic = (Array.isArray(pub) ? pub : pub.articles || []).some((a) => String(a.id) === id);
  push('草稿不在前台数据文件里', inPublic === false, 'inPublic=' + inPublic);

  await js(`(function(){document.getElementById('artUndo').click();return 1;})()`);
  await wait(1600);
  const afterUndo = await (await fetch(BASE + '/api/articles?password=' + encodeURIComponent(PW))).json();
  const d2 = (afterUndo.articles || []).find((a) => String(a.id) === id);
  push('撤销后回到发布态', !!d2 && d2.draft !== true, 'draft=' + (d2 && d2.draft));

  const undoOff = await js(`(function(){var b=document.getElementById('artUndo');return !!b && b.disabled;})()`);
  push('撤销后按钮重新禁用（不能撤两次）', undoOff === true, String(undoOff));

  const overflow = await js(`({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth})`);
  push('1440 不横向溢出', overflow.sw <= overflow.cw + 1, JSON.stringify(overflow));
} finally {
  await cdp.close();
  const left = await (await fetch(BASE + '/api/articles?password=' + encodeURIComponent(PW))).json();
  for (const a of left.articles || []) {
    if (a && a.title === '批量撤销测试') await api({ action: 'remove', id: String(a.id) }).catch(() => {});
  }
  const after = await (await fetch(BASE + '/api/articles?password=' + encodeURIComponent(PW))).json();
  const leftovers = (after.articles || []).filter((a) => a && a.title === '批量撤销测试').length;
  push('清理后没有残留的临时文章', leftovers === 0, 'leftovers=' + leftovers);
}

console.log('\n' + (bad === 0 ? 'ALL OK' : 'FAILED ' + bad) + ' (' + results.length + ')');
process.exit(bad === 0 ? 0 : 1);
