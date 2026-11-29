// 第 49 轮：友链「上次检查」—— 空列表禁用按钮 + 记住检查时间
import { openCdp } from './lib/cdp.mjs';
const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = !!process.env.PROBE_BASE;
const results = [];
const push = (label, ok, detail) => { results.push({ label, ok }); console.log((ok ? 'OK    ' : 'FAIL  ') + label + (detail !== undefined ? '  [' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) + ']' : '')); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const URL_OK = BASE + '/';

if (REMOTE) {
  const html = await (await fetch(BASE + '/admin', { headers: { 'cache-control': 'no-cache' } })).text();
  push('线上后台有「上次检查」的位置与画法', html.includes('id="linkProbeAt"') && html.includes('linkProbeAtPaint') && html.includes('agoText'), '');
  push('线上后台在空列表时禁用检查按钮', html.includes('pb0.disabled = !state.links.length'), '');
  const r = await (await fetch(BASE + '/api/links')).json();
  push('线上接口带 checkedAt 字段', r.ok === true && Object.prototype.hasOwnProperty.call(r, 'checkedAt'), JSON.stringify(r.checkedAt));
} else {
  const api = async (path, body) => {
    const r = await fetch(BASE + path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
    return r.json();
  };
  // 先把测试友链清干净，让「空列表」这条可测
  let cur = (await api('/api/links')).links || [];
  for (const l of [...cur].filter((x) => /第 ?49 轮测试/.test(x.name))) {
    cur = (await api('/api/links')).links || [];
    const idx = cur.findIndex((x) => x.name === l.name);
    if (idx >= 0) await api('/api/links', { password: 'dev', action: 'remove', index: idx });
  }
  const start = await api('/api/links');
  push('接口返回 checkedAt 字段（没检查过是 null）', Object.prototype.hasOwnProperty.call(start, 'checkedAt'), start.checkedAt);

  const cdp = await openCdp({ width: 1440, height: 900, onEvent: () => {} });
  const js = (e) => cdp.js(e);
  try {
    await cdp.init();
    await cdp.goto(BASE + '/admin', 1500);
    await js("sessionStorage.adminPw='dev';");
    await cdp.send('Page.reload');
    await wait(2200);
    await js("var t=document.querySelector('.side [data-tab=\"links\"]'); if(t) t.click();");
    await wait(700);
    const emptyState = JSON.parse(await js("(function(){var b=document.getElementById('linkProbe');var a=document.getElementById('linkProbeAt');return JSON.stringify({disabled:!!b.disabled,title:b.title||'',text:(a&&a.textContent)||''});})()"));
    push('一条友链都没有时按钮禁用并说明', emptyState.disabled === true && emptyState.title.indexOf('还没有友链') >= 0, emptyState);
    const hasStamp = !!(start.checkedAt && start.checkedAt.at);
  push('空列表文案与接口一致（没检查过 / 上次检查）', hasStamp ? emptyState.text.indexOf('上次检查：') >= 0 : emptyState.text.indexOf('还没检查过') >= 0, emptyState.text);

    await api('/api/links', { password: 'dev', action: 'add', name: '第 49 轮测试', url: URL_OK, desc: '本地探活' });
    await cdp.send('Page.reload');
    await wait(2200);
    await js("var t=document.querySelector('.side [data-tab=\"links\"]'); if(t) t.click();");
    await wait(700);
    const enabled = JSON.parse(await js("(function(){var b=document.getElementById('linkProbe');return JSON.stringify({disabled:!!b.disabled,title:b.title||''});})()"));
    push('有友链后按钮可用', enabled.disabled === false && enabled.title.indexOf('检查网址') >= 0, enabled);

    await js("document.getElementById('linkProbe').click();");
    await wait(3000);
    const after = JSON.parse(await js("(function(){var a=document.getElementById('linkProbeAt');return JSON.stringify({text:(a&&a.textContent)||'',title:(a&&a.title)||''});})()"));
    push('检查完写「上次检查：刚刚 · N 条都能打开」', after.text.indexOf('上次检查：') >= 0 && /(条都能打开|条里 \d+ 条打不开)/.test(after.text), after.text);
    push('能打开的那条不算问题', /条都能打开/.test(after.text) === true, after.text);

    const saved = await api('/api/links');
    push('接口把检查时间记住了', saved.checkedAt && typeof saved.checkedAt.at === 'number' && saved.checkedAt.count >= 1, saved.checkedAt);

    await cdp.send('Page.reload');
    await wait(2200);
    await js("var t=document.querySelector('.side [data-tab=\"links\"]'); if(t) t.click();");
    await wait(700);
    const rerender = await js("(function(){var a=document.getElementById('linkProbeAt');return (a&&a.textContent)||'';})()");
    push('刷新后仍显示上次检查时间', rerender.indexOf('上次检查：') >= 0, rerender);

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await wait(600);
    const narrow = JSON.parse(await js("JSON.stringify({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth})"));
    push('390 下不横向溢出', narrow.sw <= narrow.cw + 1, narrow);
    await cdp.send('Emulation.clearDeviceMetricsOverride');
  } finally {
    await cdp.close();
    let list = (await api('/api/links')).links || [];
    for (const l of [...list].filter((x) => /第 ?49 轮测试/.test(x.name))) {
      list = (await api('/api/links')).links || [];
      const idx = list.findIndex((x) => x.name === l.name);
      if (idx >= 0) await api('/api/links', { password: 'dev', action: 'remove', index: idx });
    }
    const end = (await api('/api/links')).links || [];
    push('清理回原样', !end.some((x) => /第 ?49 轮测试/.test(x.name)), end.length);
  }
}

const bad = results.filter((r) => !r.ok).length;
console.log(bad ? '\n' + bad + ' 项失败' : '\nALL OK (' + results.length + ')');
process.exit(bad ? 1 : 0);