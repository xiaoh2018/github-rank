// 文章置顶门禁：数据层能置顶、列表把置顶排最前、后台有一键置顶按钮。
// 用法：先起 dev-server（8123），再 node scripts/check-article-pin.mjs
// 只碰自己造的那一篇（标题带 __门禁置顶__），跑完删掉。
import fs from 'node:fs';
import { openCdp, runner } from './lib/cdp.mjs';

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = !!process.env.PROBE_BASE;
const PW = process.env.ADMIN_PASSWORD || 'dev';
const TITLE = '__门禁置顶__ 早年的文章也要能顶上来';

const worker = fs.readFileSync('worker.js', 'utf8');
const artHtml = fs.readFileSync('articles.html', 'utf8');
const index = fs.readFileSync('index.html', 'utf8');

const post = async (body) => {
  const r = await fetch(BASE + '/api/articles', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(Object.assign({ password: PW }, body)),
  });
  return r.json().catch(() => ({ ok: false, error: '非 JSON（' + r.status + '）' }));
};
const list = async () => {
  const r = await fetch(BASE + '/api/articles?t=' + Date.now());
  const j = await r.json().catch(() => []);
  return Array.isArray(j) ? j : (j.articles || []);
};

const rows = [];
const add = (name, ok, extra) => rows.push({ name, ok: !!ok, extra: extra === undefined ? '' : (typeof extra === 'string' ? extra : JSON.stringify(extra)) });

add('批量接口认 pin / unpin 两个操作', /body\.op === 'pin'/.test(worker) && /body\.op === 'unpin'/.test(worker));
add('置顶落库写成 pinned=true、取消时删掉这个字段', /a\.pinned = true/.test(worker) && /delete a\.pinned/.test(worker));
add('后台文章行有一键置顶按钮', worker.indexOf('data-artpin') >= 0 && worker.indexOf('已置顶') >= 0);
add('前台列表渲染「置顶」小标', artHtml.indexOf('pinchip') >= 0);
add('前台内嵌文章卡也有「置顶」小标', index.indexOf('pinchip') >= 0);
add('列表排序把置顶提到最前（静态页 + 内嵌页）', (artHtml.match(/pinned/g) || []).length >= 2 && (index.match(/pinned/g) || []).length >= 2);

let id = '';
let created = false;
try {
  const made = await post({ action: 'add', article: { title: TITLE, date: '2020-01-01', summary: '', body: '置顶门禁用的临时正文。' } });
  const arr = made.articles || [];
  const hit = arr.filter((a) => a.title === TITLE)[0];
  id = hit ? String(hit.id) : '';
  created = !!id;
  add('能造出这篇临时文章', created, JSON.stringify(made).slice(0, 160));

  if (created) {
    const before = await list();
    const firstBefore = before[0] ? String(before[0].id) : '';
    add('造出来的文章 date 很老、默认不会排第一（置顶才有意义）', firstBefore !== id, 'first=' + firstBefore);

    const pinned = await post({ action: 'bulk', op: 'pin', ids: [id] });
    const pinnedHit = ((pinned.articles || []).filter((a) => String(a.id) === id)[0]) || {};
    add('置顶接口返回成功的 changed', pinned.ok === true && pinned.changed === 1, JSON.stringify(pinned).slice(0, 160));
    add('接口回包里这篇已经是 pinned', pinnedHit.pinned === true, JSON.stringify({ pinned: pinnedHit.pinned }));

    const after = await list();
    add('公开数据 /articles 也能读到 pinned 标记', (after.filter((a) => String(a.id) === id)[0] || {}).pinned === true);
  }

  if (!REMOTE) {
    const cdp = await openCdp({ width: 1440, height: 900 });
    try {
      await cdp.goto(BASE + '/articles?t=' + Date.now(), 2600);
      const card = await cdp.js(`(function(){var c=document.querySelector('#cards .acard');if(!c)return null;var pin=c.querySelector('.pinchip');return {title:(c.querySelector('h3')||{}).textContent||'',pin:!!pin,pinText:pin?pin.textContent:''};})()`);
      add('前台第一条就是刚置顶的那篇', card && card.title.indexOf('__门禁置顶__') >= 0, card);
      add('前台第一条带「置顶」标记', card && card.pin === true, card);

      await cdp.goto(BASE + '/admin', 2200);
      await cdp.js(`(function(){var p=document.getElementById('pw');if(p)p.value=${JSON.stringify(PW)};var f=document.getElementById('loginForm');if(f)f.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));return 1;})()`);
      await new Promise((r) => setTimeout(r, 1600));
      await cdp.js(`(function(){var b=document.querySelector('[data-tab="articles"]');if(b)b.click();return 1;})()`);
      await new Promise((r) => setTimeout(r, 1600));
      const adm = await cdp.js(`(function(){var bs=[].slice.call(document.querySelectorAll('#artTbody [data-artpin]'));var on=bs.filter(function(b){return b.textContent.indexOf('取消置顶')>=0;});return {n:bs.length,on:on.length,first:bs[0]?bs[0].textContent:''};})()`);
      add('后台文章列表每行都有置顶/取消置顶按钮', adm && adm.n >= 1, adm);
      add('后台能看出哪篇已置顶（按钮变「取消置顶」）', adm && adm.on >= 1, adm);
    } finally {
      await cdp.close();
    }
  }
} finally {
  if (created) {
    const un = await post({ action: 'bulk', op: 'unpin', ids: [id] }).catch(() => ({}));
    add('能取消置顶', un && un.ok === true, JSON.stringify(un).slice(0, 120));
    const rm = await post({ action: 'remove', id }).catch(() => ({}));
    add('临时文章清理干净', rm && rm.ok === true, JSON.stringify(rm).slice(0, 120));
    const left = await list().catch(() => []);
    add('列表里不再有这篇临时文章', !left.some((a) => a.title === TITLE));
  }
}

const failed = runner(rows);
process.exit(failed ? 1 : 0);