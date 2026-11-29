// 文章列表「行内发布 / 转草稿」：一个按钮代替「开弹窗 → 取消勾选 → 保存」
import { openCdp } from './lib/cdp.mjs';

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = BASE.includes('github.661026.xyz');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const PW = 'dev';
const TITLE = 'InlinePublishTest';

const results = [];
let bad = 0;
function push(name, ok, detail) {
  results.push({ name, ok, detail });
  if (!ok) bad++;
  console.log((ok ? 'OK    ' : 'FAIL  ') + name + (detail ? '  [' + detail + ']' : ''));
}

if (REMOTE) {
  const home = await (await fetch(BASE + '/admin?v=' + Date.now())).text();
  push('线上后台行内有「转草稿 / 发布」按钮', home.indexOf('data-artdraft') >= 0 && home.indexOf("'转草稿'") >= 0, '');
  push('线上有对应处理（bulk 的 draft/publish）', home.indexOf("op: toDraft ? 'draft' : 'publish'") >= 0, '');
  console.log('\n' + (bad === 0 ? 'ALL OK' : 'FAILED ' + bad) + ' (' + results.length + ')');
  process.exit(bad === 0 ? 0 : 1);
}

const cdp = await openCdp({ width: 390, height: 844, mobile: true, onEvent: () => {} });
const js = (e) => cdp.js(e);
const post = async (body) => {
  const raw = await js(`(async () => { const r = await fetch('/api/articles', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(${JSON.stringify(body)}) }); return JSON.stringify(await r.json()); })()`);
  return JSON.parse(raw);
};
const listAll = async () => {
  const raw = await js(`(async () => { const r = await fetch('/api/articles'); return JSON.stringify(await r.json()); })()`);
  return JSON.parse(raw);
};
const clickRow = (sel) => `(function(){ var rows=[...document.querySelectorAll('#artTbody tr')]; var r=rows.filter(function(x){return x.textContent.indexOf("${TITLE}")>=0;})[0]; if(!r) return 'no-row'; var b=r.querySelector('${sel}'); if(!b) return 'no-btn'; b.click(); return 'clicked'; })()`;
const rowState = `(function(){ var rows=[...document.querySelectorAll('#artTbody tr')]; var r=rows.filter(function(x){return x.textContent.indexOf("${TITLE}")>=0;})[0]; if(!r) return null; var b=r.querySelector('[data-artdraft]'); return { btn: b && b.textContent.trim(), badge: !!r.querySelector('.draft-badge') }; })()`;

try {
  await cdp.init();
  await cdp.goto(BASE + '/admin', 1500);
  await js("sessionStorage.adminPw='dev';");
  await cdp.send('Page.reload');
  await wait(2400);

  const add = await post({ password: PW, action: 'add', article: { title: TITLE, body: 'Inline publish test body.', category: '技术', date: '2026-11-29', summary: 'test' } });
  if (!add.ok) throw new Error('add failed: ' + JSON.stringify(add).slice(0, 160));
  await cdp.send('Page.reload');
  await wait(2600);
  await js("var t=document.querySelector('.side [data-tab=\"articles\"]'); if(t) t.click();");
  await wait(900);

  const s1 = await js(rowState);
  push('行内有「转草稿」按钮', s1 && s1.btn === '转草稿' && s1.badge === false, JSON.stringify(s1));

  push('点了「转草稿」', (await js(clickRow('[data-artdraft]'))) === 'clicked');
  await wait(1600);
  const s2 = await js(rowState);
  push('按钮变「发布」且出现草稿徽章', s2 && s2.btn === '发布' && s2.badge === true, JSON.stringify(s2));
  const txt1 = await js('document.body.innerText');
  push('页面说明「已转为草稿」', txt1.indexOf('已转为草稿') >= 0, String(txt1.indexOf('已转为草稿')));
  const one = (await listAll()).articles.filter((a) => a.title === TITLE)[0];
  push('后台接口里已是草稿', one && one.draft === true, JSON.stringify(one && one.draft));
  const pub = await (await fetch(BASE + '/data/articles.json?v=' + Date.now())).text();
  push('前台数据文件里看不到', pub.indexOf(TITLE) < 0, '');

  push('再点「发布」', (await js(clickRow('[data-artdraft]'))) === 'clicked');
  await wait(1600);
  const s3 = await js(rowState);
  push('按钮变回「转草稿」且徽章消失', s3 && s3.btn === '转草稿' && s3.badge === false, JSON.stringify(s3));
  const txt2 = await js('document.body.innerText');
  push('页面说明「已发布」', txt2.indexOf('已发布') >= 0, String(txt2.indexOf('已发布')));
  const pub2 = await (await fetch(BASE + '/data/articles.json?v=' + Date.now())).text();
  push('前台数据文件里又出现', pub2.indexOf(TITLE) >= 0, '');

  const overflow = await js('({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth})');
  push('390 不横向溢出', overflow.sw <= overflow.cw + 1, JSON.stringify(overflow));
} finally {
  const all = await listAll().catch(() => ({ articles: [] }));
  for (const a of (all.articles || []).filter((x) => x.title === TITLE)) {
    await post({ password: PW, action: 'remove', id: a.id }).catch(() => {});
  }
  await cdp.close();
}

console.log('\n' + (bad === 0 ? 'ALL OK' : 'FAILED ' + bad) + ' (' + results.length + ')');
process.exit(bad === 0 ? 0 : 1);
