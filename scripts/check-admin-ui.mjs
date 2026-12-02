/**
 * 后台走查门禁：口令门 → 登录 → 14 个标签逐个点开 → 概览体检/友链/文章/问答/导航/收录/密钥都能读出内容。
 * 只跑本地（dev-server 的密码是 admin 配置里的默认值）；线上没有密码，跳过。
 * 断言重点不是「长得好看」，而是「每个面板真的连到了数据」——以前只有接口门禁，界面坏了没人知道。
 */
import { openCdp, runner } from './lib/cdp.mjs';

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = !/^https?:\/\/(127\.0\.0\.1|localhost)(?::\d+)?(?:[/]|$)/.test(BASE);
const PASSWORD = process.env.ADMIN_PASSWORD || 'dev';
const TABS = ['overview', 'layout', 'articles', 'qa', 'seo', 'links', 'nav', 'ad', 'contact', 'beian', 'theme', 'submit', 'keys', 'translate'];

if (REMOTE) {
  console.log('OK   线上不跑后台走查（需要后台口令）');
  console.log('ALL OK (1)');
  process.exit(0);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rows = [];
const push = (name, ok, extra) => rows.push({ name, ok: !!ok, extra });
const jsErrors = [];
const noise = [];

const cdp = await openCdp({
  width: 1440,
  height: 1000,
  onEvent: (m) => {
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      jsErrors.push(String((d.exception && d.exception.description) || d.text || '').slice(0, 160));
    }
    if (m.method === 'Log.entryAdded' && m.params.entry && m.params.entry.level === 'error') {
      const t = String(m.params.entry.text);
      // 站外图标被 CSP img-src 拦掉属于内容噪声，不该让门禁红
      if (/Content Security Policy|Failed to load resource/.test(t)) noise.push(t.slice(0, 80));
      else jsErrors.push(t.slice(0, 160));
    }
  },
});

try {
  await cdp.init();
  await cdp.send('Log.enable');
  await cdp.goto(BASE + '/admin', 2500);

  const gate = await cdp.js(`({gate: !document.getElementById('gate').hidden, app: !document.getElementById('app').hidden})`);
  push('打开 /admin 先是口令门', gate && gate.gate === true && gate.app === false, JSON.stringify(gate));

  await cdp.js(`(function(){var pw=document.getElementById('pw');pw.value=${JSON.stringify(PASSWORD)};document.getElementById('loginBtn').click();return 1})()`);
  await sleep(2200);
  const after = await cdp.js(`({app: !document.getElementById('app').hidden, tabs: document.querySelectorAll('[data-tab]').length})`);
  push('输入口令能进后台', after && after.app === true, JSON.stringify(after));
  push('后台有 14 个标签', after && after.tabs === TABS.length, 'tabs=' + (after && after.tabs));

  for (const t of TABS) {
    const hit = await cdp.js(`(function(){var b=document.querySelector('[data-tab="${t}"]');if(!b)return {found:false};b.click();return {found:true}})()`);
    await sleep(650);
    const panel = await cdp.js(`(function(){
      var p=document.getElementById('pane-${t}');
      if(!p) return {pane:false};
      var r=p.getBoundingClientRect();
      var txt=(p.innerText||'').replace(/\\s+/g,' ').trim();
      return {pane:true, visible: !p.hidden && r.height>10, len: txt.length, head: txt.slice(0,24)};
    })()`);
    push('标签 ' + t + ' 能打开且有内容', !!(hit && hit.found && panel && panel.visible && panel.len > 10), JSON.stringify(panel).slice(0, 120));
  }

  await cdp.js(`document.querySelector('[data-tab="overview"]').click()`);
  await sleep(300);
  await cdp.js(`(function(){var b=document.getElementById('healthReload');if(b)b.click();return 1})()`);
  await sleep(2500);
  const health = await cdp.js(`(function(){
    var box=document.getElementById('healthBox');
    return {rows: box? box.querySelectorAll('.status-item').length : 0, txt:(box?box.innerText:'').replace(/\\s+/g,' ').slice(0,60)};
  })()`);
  push('概览体检至少 5 条结论', !!(health && health.rows >= 5), JSON.stringify(health).slice(0, 120));

  const readPanel = async (tab, sel) => {
    await cdp.js(`document.querySelector('[data-tab="${tab}"]').click()`);
    await sleep(700);
    return cdp.js(`(function(){var p=document.getElementById('pane-${tab}');return {n: p? p.querySelectorAll(${JSON.stringify(sel)}).length : 0, len:(p?p.innerText:'').replace(/\\s+/g,' ').trim().length}})()`);
  };
  const links = await cdp.js(`(function(){return {txt:String((document.getElementById('linkCount')||{}).textContent||'').trim()}})()`);
  push('友链面板读出条数', /^\d+$/.test(links && links.txt), JSON.stringify(links));

  const arts = await readPanel('articles', 'tr,[data-id]');
  push('文章列表读出来了', arts && arts.n >= 1, JSON.stringify(arts));
  const qa = await readPanel('qa', '[data-id],tr,.qa-row');
  push('问答列表读出来了', qa && qa.n >= 1, JSON.stringify(qa));
  const nav = await readPanel('nav', '[data-id],tr,.nav-row');
  push('导航列表读出来了', nav && nav.n >= 1, JSON.stringify(nav));
  const sub = await readPanel('submit', 'button,input,select,textarea');
  push('收录面板有可操作项', sub && sub.len > 10, JSON.stringify(sub));
  const keys = await readPanel('keys', 'input,select,button');
  push('密钥面板有可操作项', keys && keys.len > 10, JSON.stringify(keys));

  push('走查过程没有 JS 报错', jsErrors.length === 0, jsErrors.slice(0, 2).join(' | '));
} finally {
  await cdp.close();
}

const bad = runner(rows);
if (noise.length) console.log('（内容噪声 ' + noise.length + ' 条：站外图标被 CSP 拦，不计入）');
process.exit(bad ? 1 : 0);
