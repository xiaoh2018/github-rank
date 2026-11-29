// 门禁：收录记录里的「推送」记录不能冒充「上次检查」
// 本地：纯函数（delta/daily/summary）+ 后台 HTML 源码断言
// 线上（PROBE_BASE）：只做源码断言（没有后台口令，不假装跑得了 UI）
const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const REMOTE = !!process.env.PROBE_BASE;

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

async function adminHtml() {
  const r = await fetch(BASE + '/admin', { headers: { 'cache-control': 'no-cache' } });
  return await r.text();
}

// —— 1) 纯函数：推送记录不参与 delta ——
if (!REMOTE) {
  globalThis.caches = {
    default: {
      async match() {
        return null;
      },
      async put() {},
      async delete() {},
    },
  };
  const mod = await import(new URL('../worker.js', import.meta.url).href);
  const L = mod.default && mod.default.__log;
  ok('worker 暴露了 __log 纯函数', !!(L && L.delta && L.summary && L.daily), {
    keys: L ? Object.keys(L) : null,
  });

  const now = Date.now();
  const at = (min) => now - min * 60000;
  const row = (o) =>
    Object.assign(
      { path: '/a', kind: 'check', at: now, status: 200, noindex: false, canonicalSelf: true, inSitemap: true },
      o
    );

  // 最新在前：check(200,在) / push(200) / check(200,在)
  const list = [row({ at: at(1) }), row({ kind: 'push', at: at(2), inSitemap: null }), row({ at: at(5) })];
  const d = L.delta(list);
  ok('推送行自身没有「和上次比」的结论', d[1].deltaSitemap === null && d[1].deltaStatus === null, {
    deltaSitemap: d[1].deltaSitemap,
    deltaStatus: d[1].deltaStatus,
  });
  ok(
    '推送之后的检查仍与「上一次检查」比（不出现假的「新进 sitemap」）',
    d[0].deltaSitemap === 'same' && d[0].deltaStatus === 'same',
    { deltaSitemap: d[0].deltaSitemap, deltaStatus: d[0].deltaStatus }
  );

  // 真实变化仍要认出来：不在 → 在
  const d2 = L.delta([row({ at: at(1) }), row({ at: at(6), inSitemap: false })]);
  ok('真实变化仍然报「新进 sitemap」', d2[0].deltaSitemap === 'new', { got: d2[0].deltaSitemap });

  // —— 2) 每日趋势：推送不算「查了一次」 ——
  const daily = L.daily(list, 7);
  const today = daily[daily.length - 1];
  ok('每日趋势把推送排除在「查了几次」之外', today.checks === 2, { checks: today.checks });

  const pushOnly = L.daily([row({ kind: 'push', at: at(1), inSitemap: null })], 7);
  ok('只有推送记录时「查了 0 次」', pushOnly[pushOnly.length - 1].checks === 0, {
    checks: pushOnly[pushOnly.length - 1].checks,
  });

  // —— 3) 今天 vs 昨天：推送不掺进次数 ——
  const sm = L.summary(list);
  ok('摘要里的「今天查了 N 次」不含推送', sm.today === 2, { today: sm.today });
  ok('全好的记录不产生「还挂着」的条目', sm.openIssues.length === 0, { open: sm.openIssues.length });
} else {
  console.log('SKIP 纯函数断言（线上没有 worker 源码上下文）');
}

// —— 4) 后台 HTML：推送行不给「推 IndexNow」，并说明不参与统计 ——
const html = await adminHtml();
ok('后台脚本里推送行不渲染「推 IndexNow」按钮', html.indexOf("e.kind !== 'push' && e.status >= 200") >= 0);
ok('后台说明推送记录不参与页面健康统计', html.indexOf('推送记录不参与页面健康统计') >= 0);

console.log('');
if (bad.length) {
  console.log('FAILED ' + bad.length + ' / ' + (pass + bad.length));
  bad.forEach((n) => console.log('  - ' + n));
  process.exit(1);
}
console.log('ALL OK (' + pass + ')  @' + BASE);
