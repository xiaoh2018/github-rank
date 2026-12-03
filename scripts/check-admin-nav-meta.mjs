// 后台导航元数据保存：编辑标签/别名/用途后保存，再通过 API 读回，最后还原原结构。
import { openCdp } from './lib/cdp.mjs';

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rows = [];
const check = (name, ok, detail) => {
  rows.push({ name, ok: !!ok, detail });
  console.log((ok ? 'OK   ' : 'FAIL ') + name + (detail === undefined ? '' : '  [' + JSON.stringify(detail) + ']'));
};
const api = async (path, body) => {
  const res = await fetch(BASE + path, body ? {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  } : {});
  return res.json();
};

const before = (await api('/api/nav')).nav;
const beforeShape = JSON.stringify(before.groups || []);
const seed = JSON.parse(JSON.stringify(before));
const firstItem = seed.groups[0].items[0];
const suffix = '-' + Date.now().toString(36);
firstItem.tags = ['门禁标签' + suffix];
firstItem.aliases = ['门禁别名' + suffix];
firstItem.useCases = ['门禁用途' + suffix];

const cdp = await openCdp({ width: 1440, height: 1000 });
try {
  await cdp.send('Page.navigate', { url: BASE + '/admin' });
  await wait(1400);
  await cdp.js("sessionStorage.setItem('adminPw','dev')");
  await cdp.send('Page.reload');
  await wait(2200);
  await cdp.js("document.querySelector('.side [data-tab=\"nav\"]').click()");
  await wait(900);

  const fields = await cdp.js(`(function(){
    var tr=document.querySelector('#navAdmin tbody tr[data-g]');
    var d=tr?tr.querySelector('.nav-meta'):null;
    return {
      hasMeta:!!d,
      tags:!!tr&&!!tr.querySelector('[data-f="tags"]'),
      aliases:!!tr&&!!tr.querySelector('[data-f="aliases"]'),
      useCases:!!tr&&!!tr.querySelector('[data-f="useCases"]'),
      detailsOpen:d?d.open:null
    };
  })()`);
  check('后台每行有可展开的搜索信息', fields.hasMeta && fields.tags && fields.aliases && fields.useCases, fields);

  const alpha = await api('/api/nav', { password: 'dev', nav: seed });
  check('造数：写入三条新元数据', alpha.ok === true, alpha.error || 'ok');
  await cdp.send('Page.reload');
  await wait(2200);
  await cdp.js("document.querySelector('.side [data-tab=\"nav\"]').click()");
  await wait(900);
  const shown = await cdp.js(`(function(){
    var tr=document.querySelector('#navAdmin tbody tr[data-g]');
    tr.querySelector('.nav-meta').open=true;
    return {
      tags:tr.querySelector('[data-f="tags"]').value,
      aliases:tr.querySelector('[data-f="aliases"]').value,
      useCases:tr.querySelector('[data-f="useCases"]').value
    };
  })()`);
  check('服务端返回后后台可见新元数据', shown.tags.indexOf(suffix) >= 0 && shown.aliases.indexOf(suffix) >= 0 && shown.useCases.indexOf(suffix) >= 0, shown);

  await cdp.js(`(function(){
    var tr=document.querySelector('#navAdmin tbody tr[data-g]');
    function set(f,v){var el=tr.querySelector('[data-f="'+f+'"]');el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}));}
    set('tags','浏览器, 兼容, 门禁保存');
    set('aliases','caniuse, 兼容查询');
    set('useCases','兼容性排查, 查浏览器支持');
    return 1;
  })()`);
  await wait(300);
  await cdp.js("document.querySelector('#pane-nav [data-save=\"nav\"]').click()");
  await wait(1800);
  const after = (await api('/api/nav')).nav;
  const saved = after.groups[0].items[0];
  check('保存后 tags 落盘为数组', JSON.stringify(saved.tags) === JSON.stringify(['浏览器', '兼容', '门禁保存']), saved.tags);
  check('保存后 aliases 落盘为数组', JSON.stringify(saved.aliases) === JSON.stringify(['caniuse', '兼容查询']), saved.aliases);
  check('保存后 useCases 落盘为数组', JSON.stringify(saved.useCases) === JSON.stringify(['兼容性排查', '查浏览器支持']), saved.useCases);
} finally {
  await cdp.close();
  await api('/api/nav', { password: 'dev', nav: before });
}

const afterRestore = (await api('/api/nav')).nav;
check('导航原始结构已还原', JSON.stringify(afterRestore.groups || []) === beforeShape, 'compare');
const bad = rows.filter((row) => !row.ok).length;
console.log(bad ? '\n' + bad + ' FAILED of ' + rows.length : '\nALL OK (' + rows.length + ')');
process.exit(bad ? 1 : 0);
