// GitHub 排行榜 + 定时保活（单文件 Worker，直接粘贴到 Cloudflare 网页编辑器即可）
// 排行榜页面的文件（index.html、js、sw.js、数据、图标）从公开仓库的 raw 地址读取并转发，
// 所以 Action 每次更新 data/repos.js 后，网站自动显示新数据，不需要重新部署 Worker。
// 变量：REPO_OWNER、REPO_NAME（文本）；GITHUB_TOKEN、RUN_PASSWORD（密钥）；BRANCH、FILE_PATH 可选
// 访客自动更新：STALE_HOURS（数据超过几小时才触发，默认 6）、COOLDOWN_MINUTES（两次触发的最短间隔，默认 60）
// 友链后台：/admin 页面，/api/links（GET 读取，POST 增删），数据存在仓库 data/links.json，不需要 KV
// ADMIN_PASSWORD（密钥）需要在 Cloudflare 的 Settings → Variables and Secrets 添加；初始密码由你自己设定，本代码不写死任何密码。没设置则后台的增删操作全部关闭
// GITHUB_TOKEN 需要：Contents 读写 + Actions 读写（用于触发 Update data 工作流）
// 定时：Cron Trigger "0 2 * * 1"（UTC），即北京时间每周一 10:00

const WORKFLOW_FILE = 'update-data.yml';
const DEFAULT_FILE = 'keepalive.txt';
const DEFAULT_BRANCH = 'main';

// 对外提供的站点文件（白名单，不是通用代理）：访问路径 → [仓库里的文件, 类型]
const SITE = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/nav': ['index.html', 'text/html; charset=utf-8'],
  '/js/bundle.js': ['js/bundle.js', 'application/javascript; charset=utf-8'],
  '/js/library.js': ['js/library.js', 'application/javascript; charset=utf-8'],
  '/js/md.js': ['js/md.js', 'application/javascript; charset=utf-8'],
  '/data/repos.js': ['data/repos.js', 'application/javascript; charset=utf-8'],
  // 按时间范围拆分的数据文件：页面只下载当前 range，首屏数据量从约 400KB 降到约 100KB
  '/data/repos-meta.js': ['data/repos-meta.js', 'application/javascript; charset=utf-8'],
  '/data/repos-week.js': ['data/repos-week.js', 'application/javascript; charset=utf-8'],
  '/data/repos-month.js': ['data/repos-month.js', 'application/javascript; charset=utf-8'],
  '/data/repos-year.js': ['data/repos-year.js', 'application/javascript; charset=utf-8'],
  '/data/repos-total.js': ['data/repos-total.js', 'application/javascript; charset=utf-8'],
  '/data/repos-all.js': ['data/repos-all.js', 'application/javascript; charset=utf-8'],
  '/sw.js': ['sw.js', 'application/javascript; charset=utf-8'],
  '/manifest.json': ['manifest.json', 'application/manifest+json; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
  // 社交平台抓取用的分享图（1200×630，由 scripts/make-og-image.ps1 生成）
  '/og-image.png': ['og-image.png', 'image/png'],
  '/data/links.json': ['data/links.json', 'application/json; charset=utf-8'],
  '/data/articles.json': ['data/articles.json', 'application/json; charset=utf-8'],
  '/data/site.json': ['data/site.json', 'application/json; charset=utf-8'],
  '/data/nav.json': ['data/nav.json', 'application/json; charset=utf-8'],
  '/data/qa.json': ['data/qa.json', 'application/json; charset=utf-8'],
  '/articles': ['articles.html', 'text/html; charset=utf-8'],
  '/articles.html': ['articles.html', 'text/html; charset=utf-8'],
  '/faq': ['faq.html', 'text/html; charset=utf-8'],
  '/faq.html': ['faq.html', 'text/html; charset=utf-8'],
};

export default {
  __diag: diagnoseSubmitResult,
  __log: { delta: indexLogWithDelta, summary: indexLogSummary, daily: indexLogDaily },
  async fetch(request, env, ctx) {
    const res = await this.route(request, env, ctx);
    return withSecurity(res, request);
  },

  async route(request, env, ctx) {
    const url = new URL(request.url);
    try {
      // HEAD 也放行：监控探针、链接预检、社交平台抓取大量使用 HEAD，只认 GET 会被当成死链
      if ((request.method === 'GET' || request.method === 'HEAD') && url.pathname === '/data/articles.json') {
        return serveArticlesPublic(env, request);
      }
      if ((request.method === 'GET' || request.method === 'HEAD') && SITE[url.pathname]) {
        if (url.pathname === '/' || url.pathname === '/index.html') {
          ctx.waitUntil(maybeRefresh(env).catch((e) => console.log('auto refresh error: ' + String(e))));
        }
        return serveSiteEdge(env, url.pathname, SITE[url.pathname], request);
      }
      if (request.method === 'POST' && url.pathname === '/api/publish-cache') {
        return handlePublishCache(request, url.origin);
      }
      if (url.pathname === '/robots.txt' && (request.method === 'GET' || request.method === 'HEAD')) {
        return new Response(robotsTxt(url.origin), {
          headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' },
        });
      }
      if (url.pathname === '/rss.xml' && (request.method === 'GET' || request.method === 'HEAD')) {
        const seoRss = (await loadSiteRaw(env)).seo;
        const originRss = seoRss.siteUrl ? seoRss.siteUrl.replace(/\/+$/, '') : url.origin;
        const xmlRss = await rssXml(env, originRss);
        const headRss = new Headers({
          'content-type': 'application/rss+xml; charset=utf-8',
          'cache-control': 'public, max-age=600, s-maxage=600',
        });
        return new Response(request.method === 'HEAD' ? null : xmlRss, { status: 200, headers: headRss });
      }
      if (url.pathname === '/feed.xml' && (request.method === 'GET' || request.method === 'HEAD')) {
        const seoFeed = (await loadSiteRaw(env)).seo;
        const originFeed = seoFeed.siteUrl ? seoFeed.siteUrl.replace(/\/+$/, '') : url.origin;
        const xmlFeed = await rankFeedXml(env, originFeed);
        const headFeed = new Headers({
          'content-type': 'application/rss+xml; charset=utf-8',
          'cache-control': 'public, max-age=600, s-maxage=600',
        });
        return new Response(request.method === 'HEAD' ? null : xmlFeed, { status: 200, headers: headFeed });
      }
      if (url.pathname === '/llms.txt' && (request.method === 'GET' || request.method === 'HEAD')) {
        return new Response(await llmsTxt(env, url.origin), {
          headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' },
        });
      }
      // Agent 发现文件（.well-known）：给 AI 检索器/智能体看的站点能力说明
      if (url.pathname === '/.well-known/security.txt' && (request.method === 'GET' || request.method === 'HEAD')) {
        const body = [
          'Contact: ' + url.origin + '/faq',
          'Expires: 2027-12-26T00:00:00.000Z',
          'Preferred-Languages: zh, en',
          'Canonical: ' + url.origin + '/.well-known/security.txt',
          '',
        ].join('\n');
        return new Response(request.method === 'HEAD' ? null : body, {
          headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=86400' },
        });
      }
      if (url.pathname === '/.well-known/mcp.json' && (request.method === 'GET' || request.method === 'HEAD')) {
        const body = JSON.stringify({
          name: 'github-rank',
          title: 'GitHub 热门项目排行榜',
          description: 'GitHub 热门开源项目排行榜：近7天/近30天/近1年/总榜，按星标、今日增量、活跃度排序，数据每3小时更新。提供只读 JSON 接口与 llms.txt 说明，供 AI 检索器与智能体引用。',
          homepage: url.origin + '/',
          documentation: url.origin + '/llms.txt',
          endpoints: [
            { name: 'rank', method: 'GET', url: url.origin + '/api/rank?range=week&limit=20', description: '排行榜数据，range=week/month/year/total/all，limit 1-100，可选 lang/topic，format=tsv' },
            { name: 'status', method: 'GET', url: url.origin + '/api/status', description: '数据新鲜度与最近一次抓取状态' },
            { name: 'llms', method: 'GET', url: url.origin + '/llms.txt', description: '给大模型读的站点说明与引用口径' },
            { name: 'sitemap', method: 'GET', url: url.origin + '/sitemap.xml', description: '全站页面清单' },
            { name: 'rss', method: 'GET', url: url.origin + '/rss.xml', description: '文章 RSS' },
            { name: 'feed', method: 'GET', url: url.origin + '/feed.xml', description: '近7天 Top 50 榜单 RSS' },
          ],
          auth: 'none',
          license: '数据来自 GitHub 公开 API，引用请注明来源并链接本站',
        }, null, 2);
        return new Response(request.method === 'HEAD' ? null : body, {
          headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=86400' },
        });
      }
      if (url.pathname === '/.well-known/agent-skills' && (request.method === 'GET' || request.method === 'HEAD')) {
        const body = JSON.stringify({
          name: 'github-rank',
          description: '查询 GitHub 热门开源项目榜单与解读文章',
          skills: [
            { name: 'query-ranking', description: '按时间范围（近7天/近30天/近1年/总榜）、语言、主题查询热门仓库排行', endpoint: url.origin + '/api/rank?range=week&limit=20' },
            { name: 'read-site-guide', description: '读取站点说明、数据口径与引用方式', endpoint: url.origin + '/llms.txt' },
            { name: 'check-freshness', description: '查看榜单数据生成时间与抓取状态', endpoint: url.origin + '/api/status' },
            { name: 'read-articles', description: '阅读榜单解读文章', endpoint: url.origin + '/articles' },
          ],
        }, null, 2);
        return new Response(request.method === 'HEAD' ? null : body, {
          headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=86400' },
        });
      }
      if (url.pathname.endsWith('.txt') && url.pathname.slice(1).replace(/.txt$/, '') === indexNowKey(env, await siteRuntime(env)) && (request.method === 'GET' || request.method === 'HEAD')) {
        const key = indexNowKey(env, await siteRuntime(env));
        return new Response(request.method === 'HEAD' ? null : key, {
          headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' },
        });
      }
      // 文章规范地址：/articles/<分类>/<序号>.html（旧的 /articles/cat%2F1、不带 .html 的都 301 过来）
      if ((request.method === 'GET' || request.method === 'HEAD') && url.pathname.indexOf('/articles/') === 0) {
        let dec = url.pathname;
        try {
          dec = decodeURIComponent(url.pathname);
        } catch (e) {
          dec = url.pathname;
        }
        const segOk = /^\/articles\/[\p{L}\p{N}][\p{L}\p{N}_-]{0,23}(\/[\p{L}\p{N}][\p{L}\p{N}_-]{0,29})?\.html$/u;
        const bare = dec.replace(/\.html?$/i, '');
        const canonical = bare + '.html';
        if (segOk.test(canonical) && /^\/articles\/[^/]+(\/[^/]+)?$/u.test(bare)) {
          if (dec !== canonical) {
            return new Response(null, {
              status: 301,
              headers: { location: encodeURI(canonical) + (url.search || ''), 'cache-control': 'public, max-age=600' },
            });
          }
          return serveArticlePage(env, canonical, request);
        }
      }
      if (url.pathname === '/sitemap.xml' && (request.method === 'GET' || request.method === 'HEAD')) {
        const seoSite = (await loadSiteRaw(env)).seo;
        const origin = seoSite.siteUrl ? seoSite.siteUrl.replace(/\/+$/, '') : url.origin;
        const arts = await rawJson(env, 'data/articles.json');
        const list = Array.isArray(arts) ? arts : [];
        fillArticleSlugs(list);
        let xml = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n';
        const today = todayBJ().slice(0, 10);
        xml += '  <url><loc>' + origin + '/</loc><lastmod>' + today + '</lastmod><changefreq>daily</changefreq><priority>1.0</priority></url>\n';
        xml += '  <url><loc>' + origin + '/nav</loc><lastmod>' + today + '</lastmod><changefreq>weekly</changefreq><priority>0.7</priority></url>\n';
        xml += '  <url><loc>' + origin + '/faq</loc><lastmod>' + today + '</lastmod><changefreq>weekly</changefreq><priority>0.6</priority></url>\n';
        xml += '  <url><loc>' + origin + '/articles</loc><lastmod>' + today + '</lastmod><changefreq>weekly</changefreq><priority>0.6</priority></url>\n';
        for (const a of list.slice(0, 2000)) {
          if (!a || !a.id) continue;
          // 加密文章的详情页是 noindex（不把密文页交给搜索引擎），就不该出现在 sitemap 里：
          // 一条「我存在但别索引我」的地址只会拉低整站的抓取质量。
          if (a.locked && a.lock && a.lock.ct) continue;
    if (a.draft === true) continue;
          const lm = a.date ? String(a.date).slice(0, 10) : '';
          const artPath = a.slug
    ? '/articles/' + String(a.slug).split('/').map(encodeURIComponent).join('/') + '.html'
    : '/articles#' + encodeURIComponent(String(a.id));
          xml += '  <url><loc>' + origin + artPath + '</loc>' +
            (lm ? '<lastmod>' + lm + '</lastmod>' : '') + '<changefreq>monthly</changefreq><priority>0.5</priority></url>\n';
        }
        xml += '</urlset>\n';
        return new Response(request.method === 'HEAD' ? null : xml, {
          headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=600' },
        });
      }
      if (url.pathname === '/keepalive' && request.method === 'GET') {
        return Response.redirect(url.origin + '/admin#keepalive', 302);
      }
      if (url.pathname === '/api/health' && request.method === 'GET') {
        return handleHealth(env, url.origin);
      }
      if (url.pathname === '/api/ai-usage' && request.method === 'GET') {
        return json({ ok: true, usage: await aiUsage(env, await siteRuntime(env)) });
      }
      if (url.pathname === '/api/rank' && request.method === 'GET') {
        return handleRank(request, env, url, url.origin);
      }
      if (url.pathname === '/api/status' && request.method === 'GET') {
        // 状态接口要打两次 GitHub API，冷启动接近 1 秒；用边缘缓存挡 60 秒
        return json(await getStatusCached(env));
      }
      if (url.pathname === '/api/run' && request.method === 'POST') {
        if (!env.RUN_PASSWORD && !env.ADMIN_PASSWORD) {
          return json({ ok: false, error: '没有设置 RUN_PASSWORD，手动保活已关闭' }, 403);
        }
        const body = await request.json().catch(() => ({}));
        const pw = body.password == null ? '' : String(body.password);
        const pass =
          (!!env.RUN_PASSWORD && safeEqual(pw, env.RUN_PASSWORD)) ||
          (!!env.ADMIN_PASSWORD && safeEqual(pw, env.ADMIN_PASSWORD));
        if (!pass) {
          return json({ ok: false, error: '密码不对' }, 403);
        }
        const r = await keepalive(env);
        return json(r, r.ok ? 200 : 500);
      }
      if (url.pathname === '/admin' && request.method === 'GET') {
        return new Response(versionAssets(ADMIN_PAGE.split('__SITE__').join(url.origin).split('__HOST__').join(url.host)), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
      }
      if (url.pathname === '/api/links' && (request.method === 'GET' || request.method === 'POST')) {
        return handleLinks(request, env);
      }
      if (url.pathname === '/api/links-probe' && request.method === 'POST') {
        return handleLinksProbe(request, env);
      }
      if (url.pathname === '/api/site' && (request.method === 'GET' || request.method === 'POST')) {
        return handleSite(request, env);
      }
      if (url.pathname === '/api/translate' && (request.method === 'GET' || request.method === 'POST')) {
        return handleTranslate(request, env);
      }
      if (url.pathname === '/api/qa' && (request.method === 'GET' || request.method === 'POST')) {
        return handleQa(request, env);
      }
      if (url.pathname === '/api/nav' && (request.method === 'GET' || request.method === 'POST')) {
        return handleNav(request, env);
      }
      if (url.pathname === '/api/fetch-meta' && (request.method === 'POST' || request.method === 'GET')) {
        const q = url.searchParams.get('url') || '';
        return handleFetchMeta(q, env);
      }
      if (url.pathname === '/api/submit' && (request.method === 'GET' || request.method === 'POST')) {
        return handleSubmit(request, env, url.origin);
      }
      if (url.pathname === '/api/index-check' && request.method === 'POST') {
        return handleIndexCheck(request, env, url.origin);
      }
      if (url.pathname === '/api/index-cron') {
        return handleIndexCron(request, env, url);
      }
      if (url.pathname === '/api/index-push' && request.method === 'POST') {
        return handleIndexPush(request, env, url.origin);
      }
      if (url.pathname === '/api/index-log') {
        // 只写不读：GET 直接说清楚，别掉到 404 页面让人以为路由没部署
        if (request.method !== 'POST') return json({ ok: false, error: '这个接口要 POST（要带后台密码）' }, 405);
        return handleIndexLog(request, env);
      }
      if (url.pathname === '/api/articles' && (request.method === 'GET' || request.method === 'POST')) {
        return handleArticles(request, env);
      }
      if (url.pathname === '/api/article' && request.method === 'POST') {
        return handleArticleOpen(request, env);
      }
      if (url.pathname === '/api/admin/check' && request.method === 'POST') {
        if (!env.ADMIN_PASSWORD) {
          return json({ ok: false, error: '没有设置 ADMIN_PASSWORD，后台已关闭' }, 403);
        }
        const body = await request.json().catch(() => null);
        const pw = body && typeof body === 'object' && body.password != null ? String(body.password) : '';
        if (!safeEqual(pw, env.ADMIN_PASSWORD)) {
          return json({ ok: false, error: '密码不对' }, 401);
        }
        return json({ ok: true });
      }
      if (url.pathname === '/api/readme-zh' && request.method === 'GET') {
        return readmeZh(request, env, ctx);
      }
      if (url.pathname === '/api/desc-zh' && request.method === 'POST') {
        return descZh(request, env, ctx);
      }
      if (url.pathname === '/api/gh' && request.method === 'GET') {
        return ghProxy(request, env, ctx);
      }
      if (url.pathname === '/api/gh-search' && request.method === 'GET') {
        return ghSearch(request, env);
      }
      if (url.pathname === '/api/refresh' && request.method === 'POST') {
        const r = await triggerRefresh(env);
        return json(r, r.ok ? 200 : (r.status || 500));
      }
      return notFoundPage(url.origin);
    } catch (e) {
      return json({ ok: false, error: String((e && e.message) || e) }, 500);
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(keepalive(env).then((r) => console.log(JSON.stringify(r))));
  },
};

// ---------- 抽屉详情代理：访客浏览器不再直连 api.github.com（未登录每小时只有 60 次，容易 403）----------
// 只放行仓库详情、README、最新 Release、贡献者四类路径；用 GITHUB_TOKEN 转发；成功结果缓存 10 分钟
async function ghProxy(request, env, ctx) {
  const u = new URL(request.url);
  const p = u.searchParams.get('path') || '';
  const raw = u.searchParams.get('raw') === '1';
  const parts = p.split('?');
  const base = parts[0];
  const qs = parts[1] || '';
  const m = base.match(/^\/repos\/([\w.-]+\/[\w.-]+)(\/readme|\/releases\/latest|\/contributors)?$/);
  if (!m || (qs && qs !== 'per_page=8')) return json({ ok: false, error: '不支持的路径' }, 400);
  const upstream = 'https://api.github.com' + base + (qs ? '?' + qs : '');
  const cache = globalThis.caches.default;
  const key = new Request(new URL('/__gh/' + (raw ? 'raw:' : 'json:') + p, request.url).toString());
  const hit = await cache.match(key);
  if (hit) return hit;
  const headers = {
    Accept: raw ? 'application/vnd.github.raw' : 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'github-rank-detail',
    };
    const tok = await serverGhToken(env);
    if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(upstream, { headers: headers });
  if (r.status === 204) return new Response(null, { status: 204 });
  if (!r.ok) return new Response('HTTP ' + r.status, { status: r.status, headers: { 'cache-control': 'no-store' } });
  const body = await r.text();
  const res = new Response(body, {
    status: 200,
    headers: {
      'content-type': raw ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=600',
    },
  });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

// 服务端 GitHub Token 只从 Cloudflare 环境变量 GITHUB_TOKEN 读取
async function serverGhToken(env) {
  return env.GITHUB_TOKEN || null;
}


// 「立即刷新」用的搜索代理：只放行仓库搜索，用服务端 Token 转发，不缓存
async function ghSearch(request, env) {
  const u = new URL(request.url);
  const q = u.searchParams.get('q') || '';
  const sort = u.searchParams.get('sort') || 'stars';
  const page = Math.min(Math.max(parseInt(u.searchParams.get('page') || '1', 10) || 1, 1), 10);
  const perPage = Math.min(Math.max(parseInt(u.searchParams.get('per_page') || '100', 10) || 100, 1), 100);
  if (!q || q.length > 500 || ['stars', 'forks', 'updated'].indexOf(sort) < 0) return json({ ok: false, error: '参数不对' }, 400);
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'github-rank-search' };
  const tok = await serverGhToken(env);
  if (tok) headers.Authorization = 'Bearer ' + tok;
  let r;
  try {
    r = await fetch('https://api.github.com/search/repositories?q=' + encodeURIComponent(q) + '&sort=' + sort + '&order=desc&per_page=' + perPage + '&page=' + page,
      { headers: headers, signal: AbortSignal.timeout(15000) });
  } catch (e) {
    return json({ ok: false, error: 'GitHub 响应超时，请稍后重试' }, 504);
  }
  if (!r.ok) return new Response('HTTP ' + r.status, { status: r.status, headers: { 'cache-control': 'no-store' } });
  return new Response(await r.text(), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
}

// ---------- README 中文译文（免 Key：MyMemory 公开接口；结果缓存 7 天）----------
async function readmeZh(request, env, ctx) {
  const repo = new URL(request.url).searchParams.get('repo') || '';
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return json({ ok: false, error: '仓库名不对' }, 400);
  const cache = globalThis.caches.default;
  const key = new Request(new URL('/__readme_zh/' + repo, request.url).toString());
  const hit = await cache.match(key);
  if (hit) return hit;
  // 先用仓库里 GitHub Action 预翻译好的译文（data/readme-zh.json），不占实时翻译额度
  const pre = await staticReadmeZh(env, repo);
  if (pre) {
    const preResp = json({ ok: true, partial: !!pre.partial, text: pre.text });
    preResp.headers.set('cache-control', 'public, max-age=' + (pre.partial ? 600 : 3600));
    ctx.waitUntil(cache.put(key, preResp.clone()));
    return preResp;
  }
  const headers = { Accept: 'application/vnd.github.raw', 'User-Agent': 'github-rank-readme' };
  const tok = await serverGhToken(env);
  if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch('https://api.github.com/repos/' + repo + '/readme', { headers: headers });
  if (!r.ok) return json({ ok: false, error: 'README 读取失败（HTTP ' + r.status + '）' }, 502);
  const parts = splitForTranslate((await r.text()).slice(0, 12000)).slice(0, 30);
  const out = [];
  let partial = false;
  for (const p of parts) {
    if (p.raw) { out.push(p.text); continue; }
    const t = await translateText(p.text, env);
    if (t == null) { out.push(p.text); partial = true; continue; }   // 额度不够时该段保留英文，其余段落照常翻译
    out.push(t);
  }
  const resp = json({ ok: true, partial: partial, text: out.join('\n\n') });
  // 全部译完缓存 7 天；有段落是英文时只缓存 10 分钟，额度恢复后再访问可以补全
  resp.headers.set('cache-control', 'public, max-age=' + (partial ? 600 : 604800));
  ctx.waitUntil(cache.put(key, resp.clone()));
  return resp;
}

// 列表简介批量翻译：POST {texts:[...]}（最多 20 条），返回 {items:{原文:译文}}；译不出来的不返回；每条结果缓存 30 天
async function descZh(request, env, ctx) {
  const body = await request.json().catch(() => null);
  if (!body || !Array.isArray(body.texts)) return json({ ok: false, error: '参数不对' }, 400);
  const list = body.texts.slice(0, 20).map((t) => String(t || '').slice(0, 300)).filter(Boolean);
  const items = {};
  // 第一步：所有缓存键并发查一遍（只读，不打外部接口）
  const keys = list.map((t) => new Request(new URL('/__desc_zh/' + encodeURIComponent(t), request.url).toString()));
  const hits = await Promise.all(keys.map((k) => EDGE_CACHE.match(k).catch(() => null)));
  const miss = [];
  for (let i = 0; i < list.length; i++) {
    if (hits[i]) {
      const v = await hits[i].text();
      if (v) { items[list[i]] = v; continue; }
    }
    miss.push(list[i]);
  }
  // 第二步：只翻没命中的，限 6 并发，避免一次 20 条把 MyMemory 打出 429
  await poolMap(miss, 6, async (t) => {
    const zh = await translateText(t, env);
    if (!zh) return;
    items[t] = zh;
    const key = new Request(new URL('/__desc_zh/' + encodeURIComponent(t), request.url).toString());
    ctx.waitUntil(EDGE_CACHE.put(key, new Response(zh, { headers: { 'cache-control': 'public, max-age=2592000' } })));
  });
  return json({ ok: true, items: items, cached: list.length - miss.length, translated: Object.keys(items).length - (list.length - miss.length) });
}

// 按段落切分：含代码块、表格、图片、HTML 的段落原样保留；普通文字每段最多 300 字符（MyMemory 单次上限 500 字节）
function splitForTranslate(md) {
  const out = [];
  for (const b of md.replace(/\r/g, '').split(/\n\s*\n/)) {
    const t = b.trim();
    if (!t) continue;
    if (t.includes('```') || /^(\||<|!\[|\[!\[)/.test(t)) { out.push({ raw: true, text: t }); continue; }
    for (let i = 0; i < t.length; i += 300) out.push({ raw: false, text: t.slice(i, i + 300) });
  }
  return out;
}

// 并发池：一次最多跑 limit 个异步任务，避免把外部接口打成 429
async function poolMap(list, limit, fn) {
  const queue = list.slice();
  const size = Math.max(1, Math.min(limit, queue.length));
  const workers = [];
  for (let i = 0; i < size; i++) {
    workers.push((async () => {
      while (queue.length) {
        const item = queue.shift();
        try {
          await fn(item);
        } catch (e) {}
      }
    })());
  }
  await Promise.all(workers);
}

// 长文本按句子切成小块：MyMemory 单次 q 上限约 500 字符，m2m100 太长也会被截断
function chunkText(text, max) {
  const out = [];
  let rest = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  if (!rest) return out;
  while (rest.length > max) {
    const win = rest.slice(0, max);
    const m = win.match(/^[\s\S]*[.!?;\u3002\uff01\uff1f\uff1b]\s?/);
    let cut = m ? m[0].length : -1;
    if (cut < max * 0.5) {
      const sp = win.lastIndexOf(' ');
      cut = sp > max * 0.5 ? sp : max;
    }
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

// 译文缓存：同一段英文只翻一次（键在 Worker 自己名下，不会和站点文件撞）
function trKey(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return 'https://edge.ghrank.internal/__tr/' + h.toString(16) + '-' + text.length;
}

async function readTranslation(text) {
  if (!text || text.length > 4000) return null;
  try {
    const hit = await EDGE_CACHE.match(trKey(text));
    if (!hit) return null;
    const body = await hit.text();
    return body && body.trim() ? body : null;
  } catch (e) {
    return null;
  }
}

async function saveTranslation(text, zh) {
  if (!text || !zh || text.length > 4000) return;
  try {
    await EDGE_CACHE.put(
      trKey(text),
      new Response(zh, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'max-age=31536000' } })
    );
  } catch (e) {
    /* 缓存写失败不影响结果 */
  }
}

// MyMemory 的可用邮箱列表：TRANSLATE_EMAILS（逗号/空格分隔）优先，其次 TRANSLATE_EMAIL
// Gmail / Outlook 的 +别名都进同一个信箱，但 MyMemory 按邮箱算额度，所以默认就轮换几个
const MM_ALIAS_COUNT = 5;
function mmEmails(env, rt) {
  const r = rt || {};
  const src = (typeof r.emails === 'string' && r.emails.trim()) || env.TRANSLATE_EMAILS || env.TRANSLATE_EMAIL || 'xiaoh2018@gmail.com';
  const list = String(src).split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
  if (list.length) return list;
  const base = 'xiaoh2018@gmail.com';
  const at = base.indexOf('@');
  const out = [base];
  for (let i = 1; i <= MM_ALIAS_COUNT; i++) out.push(base.slice(0, at) + '+' + i + base.slice(at));
  return out;
}

// MyMemory：免费、无需 Key。返回 { ok, text, error }，error 带类型前缀方便后台显示
async function translateMM(text, env, rt) {
  const chunks = chunkText(text, 450);
  if (!chunks.length) return { ok: false, error: 'empty: 没有可翻译的内容' };
  const emails = mmEmails(env, rt);
  const parts = [];
  let emailIdx = 0;
  for (const piece of chunks) {
    let done = false;
    let lastErr = '';
    while (!done && emailIdx < emails.length) {
      let url = 'https://api.mymemory.translated.net/get?q=' + encodeURIComponent(piece) + '&langpair=en|zh-CN';
      // 带上联系邮箱，MyMemory 每日额度更高；多个邮箱时轮换
      url += '&de=' + encodeURIComponent(emails[emailIdx]);
      let r;
      try {
        r = await fetch(url);
      } catch (e) {
        return { ok: false, error: 'network: 连不上 MyMemory（' + (e && e.message ? e.message : 'fetch failed') + '）' };
      }
      if (r.status === 429 || r.status === 403) {
        lastErr = 'quota: MyMemory 当天免费额度用完了（HTTP ' + r.status + '）';
        emailIdx++;
        continue;
      }
      if (!r.ok) return { ok: false, error: 'http: MyMemory 返回 HTTP ' + r.status };
      let d = null;
      try {
        d = await r.json();
      } catch (e) {
        return { ok: false, error: 'parse: MyMemory 返回的不是 JSON' };
      }
      const detail = String((d && d.responseDetails) || '').slice(0, 90);
      const tt = d && d.responseData && d.responseData.translatedText;
      if ((d && d.responseStatus !== 200) || (tt && /MYMEMORY WARNING|QUOTA/i.test(String(tt)))) {
        const why = detail + ' ' + String(tt || '');
        if (/quota|limit|MYMEMORY WARNING/i.test(why)) {
          lastErr = 'quota: MyMemory 额度用尽（' + (detail || 'WARNING').slice(0, 60) + '）';
          emailIdx++;
          continue;
        }
        return { ok: false, error: 'status: MyMemory 报错「' + detail + '」' };
      }
      if (!tt) return { ok: false, error: 'empty: MyMemory 返回空译文' };
      parts.push(String(tt));
      done = true;
    }
    if (!done) {
      return { ok: false, error: (lastErr || 'quota: MyMemory 额度用尽') + '（已试 ' + emails.length + ' 个邮箱）' };
    }
  }
  return { ok: true, text: parts.join(' ') };
}

// Workers AI 每天最多用多少次（防止把额度打光）：AI_DAILY_CAP，默认 400
function aiCap(env, rt) {
  const r = rt || {};
  if (typeof r.aiCap === 'number') return r.aiCap === 0 ? Infinity : r.aiCap;
  const n = Number(env.AI_DAILY_CAP || 400);
  return Number.isFinite(n) && n > 0 ? n : 400;
}

// 读后台设置（data/site.json 的 runtime 分组），带 60 秒边缘缓存
function normRuntime(j) {
  const r = j && typeof j === 'object' ? j : {};
  return {
    aiCap: typeof r.aiCap === 'number' ? r.aiCap : null,
    emails: typeof r.emails === 'string' ? r.emails : '',
    baiduToken: typeof r.baiduToken === 'string' ? r.baiduToken : '',
    indexNowKey: typeof r.indexNowKey === 'string' ? r.indexNowKey : '',
  };
}

async function siteRuntime(env) {
  const DFLT = { aiCap: null, emails: '', baiduToken: '', indexNowKey: '' };
  try {
    const key = EDGE_KEY_BASE + '/__runtime';
    const hit = await EDGE_CACHE.match(key);
    if (hit) {
      const j = await hit.json().catch(() => null);
      if (j && typeof j === 'object') return normRuntime(j);
    }
    const r = await readSite(env);
    const rt = (r && r.ok && r.site && r.site.runtime) || DFLT;
    const out = normRuntime(rt);
    await EDGE_CACHE.put(key, new Response(JSON.stringify(out), { headers: { 'content-type': 'application/json', 'cache-control': 'max-age=60' } }));
    return out;
  } catch (e) {
    return DFLT;
  }
}

async function aiCountKey(env) {
  const d = new Date(Date.now() + 8 * 3600 * 1000); // 北京时间当天
  return EDGE_KEY_BASE + '/__ai/' + repoOf(env).owner + '/' + d.toISOString().slice(0, 10);
}

async function aiUsedToday(env) {
  try {
    const hit = await EDGE_CACHE.match(await aiCountKey(env));
    if (!hit) return 0;
    const n = Number(await hit.text());
    return Number.isFinite(n) ? n : 0;
  } catch (e) {
    return 0;
  }
}

async function aiBumpUsage(env) {
  try {
    const key = await aiCountKey(env);
    const n = (await aiUsedToday(env)) + 1;
    await EDGE_CACHE.put(key, new Response(String(n), { headers: { 'cache-control': 'max-age=172800' } }));
  } catch (e) {
    /* 计数失败不影响翻译 */
  }
}

// Workers AI 翻译（m2m100）：需要在 Worker 上绑定 AI（变量名 AI）；没有绑定时直接跳过
async function translateAI(text, env, rt) {
  if (!env.AI) return { ok: false, error: 'not-bound: 没有绑定 Workers AI（变量名必须是 AI）' };
  const cap = aiCap(env, rt);
  const used = await aiUsedToday(env);
  if (used >= cap) {
    return { ok: false, error: 'cap: 今天的 Workers AI 调用已达上限（' + used + '/' + (cap === Infinity ? '不限' : cap) + '），明天恢复，或把上限调大/设为 0' };
  }
  const chunks = chunkText(text, 900);
  if (!chunks.length) return { ok: false, error: 'empty: 没有可翻译的内容' };
  const parts = [];
  for (const piece of chunks) {
    let r;
    try {
      r = await env.AI.run('@cf/meta/m2m100-1.2b', { text: piece, source_lang: 'english', target_lang: 'chinese' });
    } catch (e) {
      return { ok: false, error: 'run: 模型调用失败（' + (e && e.message ? e.message : 'unknown') + '）' };
    }
    const t = r && (r.translated_text || r.translation);
    if (!t) return { ok: false, error: 'empty: 模型返回空结果' };
    parts.push(String(t));
    await aiBumpUsage(env);
  }
  return { ok: true, text: parts.join('') };
}

// 翻译顺序：缓存 → MyMemory（免 Key）→ Workers AI（绑定即用）
async function translateText(text, env) {
  const cached = await readTranslation(text);
  if (cached) return cached;
  const mm = await translateMM(text, env);
  if (mm.ok && mm.text) {
    await saveTranslation(text, mm.text);
    return mm.text;
  }
  const ai = await translateAI(text, env);
  if (ai.ok && ai.text) {
    await saveTranslation(text, ai.text);
    return ai.text;
  }
  return null;
}

// 读取 GitHub Action 预翻译的 README 译文（data/readme-zh.json，格式 {"owner/repo": {partial, text}}）
// 这张表有 200KB+，每次冷启动都去 raw 拉一遍会白白多花 0.7~1s，所以分三级取：
//   1) 当前 isolate 内存（最快，10 分钟内复用）
//   2) 边缘缓存整张表（跨 isolate，命中通常 20~100ms）
//   3) 回源 raw（只有真正冷启动且边缘也没有时才付这个代价）
const README_ZH_TTL = 1800;
let README_ZH_MAP = null;
let README_ZH_READ_AT = 0;
async function readmeZhMap(env) {
  const now = Date.now();
  if (README_ZH_MAP && now - README_ZH_READ_AT < README_ZH_TTL * 1000) return README_ZH_MAP;
  const key = new Request(EDGE_KEY_BASE + '/__readme_zh_all');
  try {
    const hit = await EDGE_CACHE.match(key);
    if (hit) {
      README_ZH_MAP = await hit.json();
      README_ZH_READ_AT = now;
      return README_ZH_MAP;
    }
  } catch (e) {}
  try {
    const url = 'https://raw.githubusercontent.com/' + repoOf(env).owner + '/' + repoOf(env).name + '/' + branch(env) + '/data/readme-zh.json';
    const r = await fetch(url, { cf: { cacheTtl: README_ZH_TTL, cacheEverything: true } });
    if (!r.ok) return README_ZH_MAP || null;
    const body = await r.text();
    README_ZH_MAP = JSON.parse(body);
    README_ZH_READ_AT = now;
    EDGE_CACHE.put(key, new Response(body, {
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'public, max-age=' + README_ZH_TTL,
      },
    })).catch(() => {});
    return README_ZH_MAP;
  } catch (e) {
    return README_ZH_MAP || null;
  }
}
async function staticReadmeZh(env, repo) {
  const map = await readmeZhMap(env);
  return (map && map[repo]) || null;
}

// 安全响应头：一次给所有响应加上（HTML / API / 静态文件 / 404 / sitemap 都受益）
// 说明：站点的 CSS/JS 有一半是内联的（index.html 137K 里 96K 是内联），所以 script-src/style-src 必须留 unsafe-inline；
// 真正收紧的是 object-src / base-uri / frame-ancestors / form-action —— 这几条挡住点击劫持与外部脚本注入。
function securityHeaders(request) {
  const h = {
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'SAMEORIGIN',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'permissions-policy': 'geolocation=(), microphone=(), camera=(), payment=(), usb=()',
    'content-security-policy': [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' https: data:",
      "font-src 'self' data:",
      "connect-src 'self' https://api.github.com",
      "frame-src 'self' https:",
      "frame-ancestors 'self'",
      "base-uri 'self'",
      "form-action 'self'",
      "object-src 'none'",
    ].join('; '),
  };
  // HSTS 只在 https 下加：本地 npm 起的 http 服务加了会被浏览器记住、之后强制跳 https
  try { if (new URL(request.url).protocol === 'https:') h['strict-transport-security'] = 'max-age=31536000; includeSubDomains'; } catch (e) {}
  return h;
}

function withSecurity(res, request) {
  try {
    const add = securityHeaders(request);
    const headers = new Headers(res.headers);
    for (const k in add) if (!headers.has(k)) headers.set(k, add[k]);
    const out = new Response(res.body, { status: res.status, statusText: res.statusText, headers: headers });
    return out;
  } catch (e) {
    return res;
  }
}

function text(msg, status) {
  return new Response(msg, { status: status, headers: { 'content-type': 'text/plain; charset=utf-8' } });
}

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

// 从仓库 raw 地址读取站点文件，边缘缓存 RAW_TTL 秒（后台保存后靠 warmEdge 立刻换新）
// 平台验证码：把后台填的验证码拼成 meta 标签注入首页 head
async function injectVerifyMeta(env, html) {
  let vf = {};
  try {
    const rt = (await siteRuntime(env)) || {};
    vf = rt.verify || {};
  } catch (e) {}
  const out = [];
  const push = (name, code) => {
    const v = String(code || '').trim();
    if (!v) return;
    out.push('<meta name="' + name + '" content="' + v.replace(/"/g, "'") + '" />');
  };
  push('bytedance-verification', vf.bytedance);
  push('sogou_site_verification', vf.sogou);
  push('shenma-site-verification', vf.shenma);
  return html.split('{{GHRANK_VERIFY}}').join(out.join(
));
}

// 给页面里的 js 引用统一加 ?v=ASSET_V：否则 /js/*.js 会按路径缓存 24 小时，
// 改完前端脚本要等一天才生效（articles.html 里曾写死 ?v=9，等于永久不更新）
function versionAssets(html) {
  // 页头那行小字（版本徽标）也跟着 ASSET_V 走，线上看到的永远是自己这份构建的版本号
  html = html.replace(/(<span class="sitever"[^>]*>)v[\w.-]+(<\/span>)/g, "$1" + ASSET_V + "$2");
  return html.replace(/(["'])(\/?js\/[\w.-]+\.js)(\?v=[^"']*)?(["'])/g, function (m, q1, p1, v, q2) {
    return q1 + p1 + '?v=' + ASSET_V + q2;
  });
}

async function serveSite(env, entry, pathname, absUrl) {
  if (!repoOf(env).owner || !repoOf(env).name) {
    return text('还没配置 REPO_OWNER / REPO_NAME 变量，请按部署说明添加', 503);
  }
  // 带版本号：ASSET_V 一变，raw 的缓存键就变，不会把旧字节写进新版本的成品缓存
  const siteOwner = repoOf(env).owner;
  const siteName = repoOf(env).name;
  const siteBranch = branch(env);
  const rawUrl =
    'https://raw.githubusercontent.com/' + siteOwner + '/' + siteName + '/' + siteBranch + '/' + entry[0] +
    '?v=' + encodeURIComponent(ASSET_V);
  // raw.githubusercontent.com 会整段抽风（2026-11-30 撞到一次：/faq 随机 502）：
  // 先原样重试一次，再退到 jsDelivr 同一分支的文件；都失败才报错。
  const sources = [
    { url: rawUrl, ttl: 0 },
    { url: rawUrl, ttl: 0 },
    {
      url: 'https://cdn.jsdelivr.net/gh/' + siteOwner + '/' + siteName + '@' + siteBranch + '/' + entry[0] +
        '?v=' + encodeURIComponent(ASSET_V),
      ttl: 0,
    },
  ];
  let r = null;
  let lastErr = '';
  for (let i = 0; i < sources.length; i++) {
    try {
      const rr = await fetch(sources[i].url, { cf: { cacheTtl: sources[i].ttl, cacheEverything: true } });
      if (rr.ok) { r = rr; break; }
      lastErr = String(rr.status);
    } catch (e) {
      lastErr = (e && e.message) || 'fetch failed';
    }
  }
  if (!r) {
    return text('读取站点文件失败：' + lastErr + '（请确认仓库是公开的，且文件已经推送到 ' + siteBranch + ' 分支）', 502);
  }
    if (entry[0] === 'faq.html') {
      let html = versionAssets(await r.text());
      try {
        html = await injectFaqLd(env, html);
      } catch (e) {}
      return new Response(html, {
        headers: { 'content-type': entry[1], 'cache-control': 'public, max-age=300' },
      });
    }
    if (entry[0] === 'index.html') {
      const siteCfg = await loadSiteRaw(env);
      let html = applySeo(await r.text(), siteCfg.seo);
      // /nav 复用的是 index.html，但它是独立地址：标题/描述/canonical 必须指向自己，
      // 否则搜索引擎把它当首页的重复内容（sitemap 里还挂着 /nav，等于自相矛盾）。
      if (pathname === '/nav') html = applyNavSeo(html, siteCfg.seo);
      if (pathname === '/' && absUrl && filteredSearch(new URL(absUrl).search)) {
        const canonOrigin = siteCfg.seo.siteUrl
          ? String(siteCfg.seo.siteUrl).replace(/\/+$/, '')
          : new URL(absUrl).origin;
        html = markFiltered(html, canonOrigin);
      }
      try {
        html = await injectVerifyMeta(env, html);
      } catch (e) {}
      html = versionAssets(html);
      return new Response(html, {
        headers: { 'content-type': entry[1], 'cache-control': 'public, max-age=300' },
      });
    }
    if (/\.html$/.test(entry[0]) || entry[1] === 'text/html') {
      let html = await r.text();
      // 文章列表页补 ItemList 结构化数据（文档 §3 承诺过，一直没做）
      if (entry[0] === 'articles.html' && absUrl) {
        try {
          const cfg = await loadSiteRaw(env);
          const canonOrigin = cfg.seo.siteUrl
            ? String(cfg.seo.siteUrl).replace(/\/+$/, '')
            : new URL(absUrl).origin;
          html = await injectArticleItemList(env, html, canonOrigin);
        } catch (e) {}
      }
      return new Response(versionAssets(html), {
        headers: { 'content-type': entry[1], 'cache-control': 'public, max-age=300' },
      });
    }
    return new Response(r.body, {
      headers: { 'content-type': entry[1], 'cache-control': 'public, max-age=300' },
    });
}

// ---------- 边缘缓存：缓存「成品响应」，而不只是缓存回源请求 ----------
// 以前只用 cf.cacheTtl 缓存「对 raw.githubusercontent 的那次 fetch」，Worker 每次仍要执行、
// 未命中时还要跨太平洋回源一次（实测每个文件多 300ms）。这里把最终响应存进 Cache API：
// 命中时既不发子请求也不重组页面，TTFB 从 300~440ms 降到 20~50ms。
const EDGE_CACHE = caches.default;
const EDGE_KEY_BASE = 'https://edge.ghrank.internal';

// HTML 页面的缓存键要带 ASSET_V：每次发版自动换键，旧条目立刻失效。
// 不带版本号时，改完页面最长要等边缘 TTL 过期（历史上 /faq 掉进 js/css 档，白等过 24 小时）。
// 无扩展名的页面路由清单：isHtmlPage 与 cachePolicy 共用一份，
// 以前两处各抄一份枚举，加页面时只改一处就会掉进 js/css 那档缓存（/faq 因此等过一天）。
const PAGE_ROUTES = ['/', '/nav', '/articles', '/faq'];

function isHtmlPage(pathname) {
  return PAGE_ROUTES.indexOf(pathname) >= 0 || /\.html$/.test(pathname);
}

function edgeKeyOf(pathname, ver) {
  let v = ver || '';
  if (!v && isHtmlPage(pathname)) v = 'a' + ASSET_V;
  return new Request(EDGE_KEY_BASE + pathname + (v ? '?v=' + encodeURIComponent(v) : ''), { method: 'GET' });
}
// 回源 raw.githubusercontent 时 CF 给子请求的缓存时长。以前是 300s，等于后台保存后
// 最多还要旧 5 分钟才换新；压到 60s，再用 warmEdge 主动换新，改完基本立刻生效。
const RAW_TTL = 60;

// 后台随时会改的三个 JSON：缓存必须很短，否则改完前台还是旧值（实测过）
const CONFIG_FILES = ['/data/site.json', '/data/links.json', '/data/articles.json', '/data/nav.json', '/data/qa.json'];

// ttl=边缘保留秒数；browser=浏览器 max-age；swr=stale-while-revalidate
// 首页首屏用哪份榜单数据：地址里 range 合法就用它，否则按默认 week。
// 别名 all 指 total（旧链接兼容，和 js/bundle.js 的 RANGE_FILES 一致）。
function preloadRange(url) {
  let want = '';
  try {
    want = new URL(url).searchParams.get('range') || '';
  } catch (e) {}
  if (want === 'all') want = 'total';
  const name = ['week', 'month', 'year', 'total'].indexOf(want) >= 0 ? want : 'week';
  return '</data/repos-' + name + '.js>; rel=preload; as=script';
}

function cachePolicy(pathname) {
  if (pathname === '/sw.js') return { ttl: 60, browser: 60, sMaxAge: 60 };
  if (CONFIG_FILES.indexOf(pathname) >= 0) return { ttl: 60, browser: 60, sMaxAge: 60, swr: 300 };
  if (pathname.indexOf('/data/') === 0) return { ttl: 900, browser: 600, sMaxAge: 900, swr: 86400 };
  // 所有 HTML 页面都走这一档：改了文案/样式要能在几分钟内生效。
  // 以前白名单漏了 /faq（掉到下面 js/css 那一档 = 边缘 24 小时 + swr 7 天），
  // 结果问答页改一次要等一天才换新，属于「改完看不见」的隐形故障。
  // 页面清单统一在 PAGE_ROUTES（和 isHtmlPage 共用），加页面只改那一处。
  if (isHtmlPage(pathname)) {
    return { ttl: 600, browser: 300, sMaxAge: 600, swr: 3600 };
  }
  // js / css / 图标 / manifest 这类 shell 文件几个月才变一次，浏览器可以放心长缓存
  return { ttl: 86400, browser: 300, sMaxAge: 86400, swr: 604800 };
}

function cacheControlOf(p, immutable) {
  // 带 ?v= 的内容永不改变，浏览器存一年，边缘也存 7 天（否则每次回源都要多走一跳）
  if (immutable) return 'public, max-age=31536000, s-maxage=604800, immutable';
  let v = 'public, max-age=' + p.browser;
  if (p.sMaxAge) v += ', s-maxage=' + p.sMaxAge;
  if (p.swr) v += ', stale-while-revalidate=' + p.swr;
  return v;
}

// 便宜的 32 位哈希，用来生成 ETag（只在未命中时算一次，命中直接复用）
function hash32(buf) {
  const u8 = new Uint8Array(buf);
  let h = 5381;
  for (let i = 0; i < u8.length; i++) h = ((h * 33) ^ u8[i]) >>> 0;
  return h.toString(16);
}

// 后台改了配置/文章后清掉对应成品缓存，否则要等 TTL 过期才看得到
async function purgeEdge(paths) {
  try {
    await Promise.all(paths.map((p) => EDGE_CACHE.delete(edgeKeyOf(p))));
  } catch (e) {
    console.log('purge edge cache failed: ' + String(e));
  }
}

// 部署后清掉成品 HTML 缓存：版本相同时 PUT 会保留旧 body，靠 new Worker 自己
// 淘汰并不可靠。只允许带当前 ASSET_V 的请求触发，避免外部随意打缓存。
async function purgeSitePublish() {
  await purgeEdge(PAGE_ROUTES.concat(['/index.html', '/articles.html', '/faq.html']));
}

function publishPage() {
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>发布缓存清理</title>' +
    '<body><form method="post" action="/api/publish-cache">' +
    '<button type="submit">清理页面缓存</button></form></body></html>';
}

async function handlePublishCache(request, origin) {
  const type = request.headers.get('content-type') || '';
  if (type.indexOf('application/x-www-form-urlencoded') >= 0) {
    const body = await request.text();
    if (new URLSearchParams(body).get('version') !== ASSET_V) {
      return json({ ok: false, error: '版本不匹配' }, 409);
    }
    await purgeSitePublish();
    return new Response(publishPage(), {
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
    });
  }
  return new Response(publishPage(), {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });
}

// 只 purge 还不够：purge 清的是「成品响应」缓存，清不掉 Cloudflare 给
// raw.githubusercontent 那次子请求的缓存（还能旧 RAW_TTL 秒）。所以保存成功后
// 直接把新内容写成成品响应塞回去，下一次请求立刻拿到新值，不必等回源。
async function warmEdge(pathname, body, type) {
  const pol = cachePolicy(pathname);
  if (!pol.ttl) return;
  const buf = new TextEncoder().encode(body);
  const headers = new Headers();
  headers.set('content-type', type);
  headers.set('cache-control', cacheControlOf(pol));
  headers.set('x-edge', 'WARM');
  headers.set('etag', '"h' + hash32(buf) + '"');
  try {
    await EDGE_CACHE.put(edgeKeyOf(pathname), new Response(buf, { status: 200, headers: headers }));
  } catch (e) {
    console.log('warm edge failed: ' + String(e));
  }
}

async function serveSiteEdge(env, pathname, entry, request) {
  const pol = cachePolicy(pathname);
  // 数据文件前端会带 ?v=generatedAt，让它进不同的缓存键：新数据一发布立刻生效，旧条目自己过期
  const ver = new URL(request.url).searchParams.get('v') || '';
  // 带 ?v= 的数据/脚本内容永不改变（版本号换了就是另一个 URL），浏览器可以 immutable 存一年
  const immutable = !!ver && (pathname.indexOf('/data/') === 0 || pathname.indexOf('/js/') === 0);
  const cacheKey = edgeKeyOf(pathname, ver);

  // 分页/筛选视图：既不读缓存也不写缓存。
  // 只跳过写入是不够的 —— 先访问过干净首页，之后 ?q= / ?page=2 都会命中那份干净 HTML，
  // noindex 就永远不生效（第一版正是这么错的）。
  const filtered = filteredSearch(new URL(request.url).search);
  let hit = null;
  if (pol.ttl > 0 && !filtered) {
    try { hit = await EDGE_CACHE.match(cacheKey); } catch (e) { hit = null; }
  }

  if (hit) {
    const headers = new Headers(hit.headers);
    headers.set('x-edge', 'HIT');
    const etag = headers.get('etag');
    if (etag && request.headers.get('if-none-match') === etag) {
      return new Response(null, { status: 304, headers: headers });
    }
    if (request.method === 'HEAD') return new Response(null, { status: hit.status, headers: headers });
    return new Response(await hit.arrayBuffer(), { status: hit.status, headers: headers });
  }

  const res = await serveSite(env, entry, pathname, request.url);
  const status = res.status;
  const buf = status === 200 ? await res.arrayBuffer() : null;
  const headers = new Headers();
  headers.set('content-type', entry[1]);
  headers.set('cache-control', filtered ? 'no-store' : cacheControlOf(pol, immutable));
  headers.set('x-edge', 'MISS');
  if (buf) headers.set('etag', '"h' + hash32(buf) + '"');
  // 首页提前告诉浏览器马上要用的两个脚本，少一轮「先拿 HTML 再发现脚本」。
  // 旧写法固定预载 week：看 ?range=year 的访客会白下 200KB 再回头去拿 year 那份。
  if (pathname === '/' || pathname === '/index.html') {
    headers.set('link', '</data/repos-meta.js>; rel=preload; as=script, ' + preloadRange(request.url));
  }

  if (!buf) {
    return new Response(res.body, { status: status, headers: headers });
  }

  if (pol.ttl > 0 && !filtered) {
    try {
      await EDGE_CACHE.put(cacheKey, new Response(buf, { status: status, headers: new Headers(headers) }));
    } catch (e) {
      console.log('edge cache put failed: ' + String(e));
    }
  }
  if (request.method === 'HEAD') return new Response(null, { status: status, headers: headers });
  return new Response(buf, { status: status, headers: headers });
}

// 对外的文章列表：只发公开字段。lock（PBKDF2 盐 + AES-GCM 密文）留在仓库里，
// 不往外发——否则任何人都能拿密文离线爆破密码。locked 的文章用 hasLock 告诉前端"能不能解"。
function publicArticlesJson(list) {
  const arr = Array.isArray(list) ? list.slice() : [];
  fillArticleSlugs(arr);
  // 草稿只给后台看：前台列表 / 数据文件 / 站点地图都不出现
  return JSON.stringify(arr.filter(function (a) { return a && a.draft !== true; }).map(publicArticle));
}

async function serveArticlesPublic(env, request) {
  const pathname = '/data/articles.json';
  const pol = cachePolicy(pathname);
  const ver = new URL(request.url).searchParams.get('v') || '';
  const cacheKey = new Request(EDGE_KEY_BASE + pathname + (ver ? '?v=' + encodeURIComponent(ver) : ''), { method: 'GET' });

  let hit = null;
  if (pol.ttl > 0) {
    try { hit = await EDGE_CACHE.match(cacheKey); } catch (e) { hit = null; }
  }
  if (hit) {
    const headers = new Headers(hit.headers);
    headers.set('x-edge', 'HIT');
    const etag = headers.get('etag');
    if (etag && request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: headers });
    if (request.method === 'HEAD') return new Response(null, { status: hit.status, headers: headers });
    return new Response(await hit.arrayBuffer(), { status: hit.status, headers: headers });
  }

  const cur = await readArticles(env);
  if (!cur.ok) return serveSiteEdge(env, pathname, SITE[pathname], request);

  const buf = new TextEncoder().encode(publicArticlesJson(cur.articles)).buffer;
  const headers = new Headers();
  headers.set('content-type', 'application/json; charset=utf-8');
  headers.set('cache-control', cacheControlOf(pol, false));
  headers.set('x-edge', 'MISS');
  headers.set('etag', '"h' + hash32(buf) + '"');
  if (pol.ttl > 0) {
    try { await EDGE_CACHE.put(cacheKey, new Response(buf, { status: 200, headers: new Headers(headers) })); } catch (e) {}
  }
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers: headers });
  return new Response(buf, { status: 200, headers: headers });
}

// 后台可以保存的站点配置分组
const SITE_SECTIONS = ['ad', 'layout', 'contact', 'beian', 'seo', 'geo', 'theme', 'article', 'runtime'];

// 读取仓库 data/site.json（raw 地址，边缘缓存 RAW_TTL 秒），给站点页和 sitemap 用；失败时用默认值
async function loadSiteRaw(env) {
  if (!repoOf(env).owner || !repoOf(env).name) return normalizeSite(null);
  const u = 'https://raw.githubusercontent.com/' + repoOf(env).owner + '/' + repoOf(env).name + '/' + branch(env) + '/' + SITE_FILE;
  const r = await fetch(u, { cf: { cacheTtl: RAW_TTL, cacheEverything: true } });
  if (!r.ok) return normalizeSite(null);
  try {
    return normalizeSite(JSON.parse(await r.text()));
  } catch (e) {
    return normalizeSite(null);
  }
}

// HTML 属性值转义
function escAttr(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// 把 site.seo 写进站点页 head 的标题和 meta；字段为空就保留页面原来的内容
// 分页与筛选参数：这些 URL 的内容与首页高度重复，收录它们只会稀释首页权重。
// 约定：属于这些参数、且不是默认值时，判为「视图变体」，给 noindex,follow + canonical 指向首页。
// ?page=articles 这类视图路由（非数字）不算分页，保持可索引。
function filteredSearch(search) {
  const sp = new URLSearchParams(search || '');
  const p = sp.get('page');
  if (p && !/^[0-9]+$/.test(p)) return false;
  if (p && Number(p) > 1) return true;
  const defaults = { range: 'week', lang: 'zh', cat: 'all', sort: 'stars', size: '20' };
  for (const k of Object.keys(defaults)) {
    const v = sp.get(k);
    if (v && v !== defaults[k]) return true;
  }
  return sp.get('q') ? true : false;
}

// 把视图变的 head 标成「别收录我，但可以跟内链」，canonical 回到首页
function markFiltered(html, origin) {
  let out = html.replace(
    /<meta\s+name=["']robots["'][^>]*>/i,
    '<meta name="robots" content="noindex,follow">'
  );
  out = out.replace(
    /<link\s+rel=["']canonical["'][^>]*>/i,
    '<link rel="canonical" href="' + escAttr(origin) + '/">'
  );
  return out;
}

// 文章列表页的 ItemList：让搜索引擎知道「这一页是一组文章的索引」
async function injectArticleItemList(env, html, origin) {
  let cur = null;
  try {
    cur = await readArticles(env);
  } catch (e) {
    return html;
  }
  if (!cur || !cur.ok || !Array.isArray(cur.articles) || !cur.articles.length) return html;
  const items = cur.articles.slice(0, 20).map((a, i) => ({
    '@type': 'ListItem',
    position: i + 1,
    name: a.title || a.slug || ('第 ' + (i + 1) + ' 篇'),
    url: origin + artPathOf(a),
  }));
  const ld = JSON.stringify({ '@context': 'https://schema.org', '@type': 'ItemList', itemListElement: items })
    .split('<').join('\\u003c');
  return html.replace('</head>', '<script type="application/ld+json">' + ld + '</script></head>');
}

function applySeo(html, seo) {
  let out = html;
  const put = (re, val, build) => {
    if (!val) return;
    const v = escAttr(val);
    out = out.replace(re, () => build(v));
  };
  const base = seo.siteUrl ? String(seo.siteUrl).replace(/\/+$/, '') : '';
  put(/<title>[\s\S]*?<\/title>/i, seo.title, (v) => '<title>' + v + '</title>');
  put(/<meta\s+name=["']description["'][^>]*>/i, seo.description, (v) => '<meta name="description" content="' + v + '">');
  put(/<meta\s+name=["']keywords["'][^>]*>/i, seo.keywords, (v) => '<meta name="keywords" content="' + v + '">');
  put(/<meta\s+property=["']og:title["'][^>]*>/i, seo.title, (v) => '<meta property="og:title" content="' + v + '">');
  put(/<meta\s+property=["']og:description["'][^>]*>/i, seo.description, (v) => '<meta property="og:description" content="' + v + '">');
  put(/<meta\s+property=["']og:image["'][^>]*>/i, seo.ogImage, (v) => '<meta property="og:image" content="' + v + '">');
  put(/<meta\s+property=["']og:url["'][^>]*>/i, base, (v) => '<meta property="og:url" content="' + v + '/">');
  // 有分享图才值得用大图卡片，否则社交平台会留一块空白
  put(
    /<meta\s+name=["']twitter:card["'][^>]*>/i,
    seo.ogImage ? 'summary_large_image' : 'summary',
    (v) => '<meta name="twitter:card" content="' + v + '">'
  );
  put(/<meta\s+name=["']twitter:image["'][^>]*>/i, seo.ogImage, (v) => '<meta name="twitter:image" content="' + v + '">');
  put(/<link\s+rel=["']canonical["'][^>]*>/i, base, (v) => '<link rel="canonical" href="' + v + '/">');
  return out;
}

// ── 单篇文章页：外壳仍是 articles.html，但按文章注入标题/描述/分享图/JSON-LD。
// 搜索引擎与社交平台抓到的是这一篇的元信息，而不是整站默认值。
function artPathOf(a) {
  if (!a) return '';
  const s = String(a.slug || a.id || '');
  return '/articles/' + s.split('/').map(encodeURIComponent).join('/') + '.html';
}

function plainTextOf(md, max) {
  const t = String(md == null ? '' : md)
    .replace(/[\u0060]{3}[\s\S]*?[\u0060]{3}/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_~|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t) return '';
  return t.length > max ? t.slice(0, max) + '…' : t;
}

// /nav：同一份 index.html 的另一个地址，换成自己的标题/描述/canonical
function applyNavSeo(html, seo) {
  const base = seo && seo.siteUrl ? String(seo.siteUrl).replace(/\/+$/, '') : '';
  const full = base + '/nav';
  const siteName = (seo && (seo.siteName || seo.title)) || '';
  const title = '站点导航' + (siteName ? ' · ' + siteName : '');
  const desc = '按分类整理的常用站点：开发工具、AI 与大模型、设计素材、学习资料、效率工具，每条都带一句说明。';
  let out = html;
  const put = (re, tag) => {
    if (re.test(out)) out = out.replace(re, () => tag);
    else out = out.replace(/<\/head>/i, () => tag + '\n</head>');
  };
  put(/<title>[\s\S]*?<\/title>/i, '<title>' + escAttr(title) + '</title>');
  put(/<meta\s+name=["']description["'][^>]*>/i, '<meta name="description" content="' + escAttr(desc) + '">');
  put(/<meta\s+property=["']og:title["'][^>]*>/i, '<meta property="og:title" content="' + escAttr(title) + '">');
  put(/<meta\s+property=["']og:description["'][^>]*>/i, '<meta property="og:description" content="' + escAttr(desc) + '">');
  put(/<meta\s+property=["']og:url["'][^>]*>/i, '<meta property="og:url" content="' + escAttr(full) + '">');
  put(/<link\s+rel=["']canonical["'][^>]*>/i, '<link rel="canonical" href="' + escAttr(full) + '">');
  return out;
}

function applyArticleSeo(html, seo, art, origin, path) {
  const base = seo && seo.siteUrl ? String(seo.siteUrl).replace(/\/+$/, '') : origin;
  const full = base + path;
  const siteName = (seo && (seo.siteName || seo.title)) || '';
  const title = (art.title || '文章') + (siteName ? ' · ' + siteName : '');
  const desc = plainTextOf(art.summary || art.body, 160) || siteName;
  const img = art.cover || (seo && seo.ogImage) || '';
  // 只有「真的带密文」才算加密：老数据可能只标了 locked 却没保存密文，内容其实是公开的
  const locked = !!(art.locked && art.lock && art.lock.ct);
  let out = applySeo(html, seo || {});
  const upsert = (re, tag) => {
    if (re.test(out)) out = out.replace(re, function () { return tag; });
    else out = out.replace(/<\/head>/i, function () { return tag + '\n</head>'; });
  };
  upsert(/<title>[\s\S]*?<\/title>/i, '<title>' + escAttr(title) + '</title>');
  upsert(/<meta\s+name=["']description["'][^>]*>/i, '<meta name="description" content="' + escAttr(desc) + '">');
  upsert(/<meta\s+property=["']og:title["'][^>]*>/i, '<meta property="og:title" content="' + escAttr(title) + '">');
  upsert(/<meta\s+property=["']og:description["'][^>]*>/i, '<meta property="og:description" content="' + escAttr(desc) + '">');
  upsert(/<meta\s+property=["']og:url["'][^>]*>/i, '<meta property="og:url" content="' + escAttr(full) + '">');
  if (img) {
    upsert(/<meta\s+property=["']og:image["'][^>]*>/i, '<meta property="og:image" content="' + escAttr(img) + '">');
    upsert(/<meta\s+name=["']twitter:image["'][^>]*>/i, '<meta name="twitter:image" content="' + escAttr(img) + '">');
    upsert(/<meta\s+name=["']twitter:card["'][^>]*>/i, '<meta name="twitter:card" content="summary_large_image">');
  }
  upsert(/<link\s+rel=["']canonical["'][^>]*>/i, '<link rel="canonical" href="' + escAttr(full) + '">');
  upsert(
    /<meta\s+name=["']robots["'][^>]*>/i,
    '<meta name="robots" content="' + (locked ? 'noindex,follow' : 'index,follow,max-image-preview:large') + '">'
  );
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: art.title || '文章',
    description: desc,
    url: full,
    mainEntityOfPage: full,
    image: img ? [img] : undefined,
    isAccessibleForFree: locked ? false : true,
    author: siteName ? { '@type': 'Organization', name: siteName, url: base + '/' } : undefined,
    publisher: siteName ? { '@type': 'Organization', name: siteName, url: base + '/' } : undefined,
    inLanguage: 'zh-CN',
    articleSection: art.category || undefined,
    wordCount: locked ? undefined : String(art.body || '').replace(/\s+/g, '').length || undefined,
  };
  if (art.date) {
    ld.datePublished = String(art.date).slice(0, 10);
    ld.dateModified = String(art.date).slice(0, 10);
  }
  upsert(/<meta\s+property=["']og:type["'][^>]*>/i, '<meta property="og:type" content="article">');
  upsert(/<meta\s+name=["']twitter:title["'][^>]*>/i, '<meta name="twitter:title" content="' + escAttr(title) + '">');
  upsert(/<meta\s+name=["']twitter:description["'][^>]*>/i, '<meta name="twitter:description" content="' + escAttr(desc) + '">');
  let head = '';
  if (art.date) head += '<meta property="article:published_time" content="' + escAttr(String(art.date).slice(0, 10)) + '">';
  head += '<script type="application/ld+json">' + JSON.stringify(ld) + '</script>';
  out = out.replace(/<\/head>/i, function () { return head + '\n</head>'; });
  return out;
}


// ── 文章页服务端渲染（GEO）：把标题/摘要/数据条/正文/目录/上下篇直接写进 HTML，
// 爬虫与 AI 检索器不跑 JS 也能读到全文；浏览器里 JS 加载后会用同一份数据接管阅读器，无重复内容。
// 排版按公众号 A 摸鱼绿规范适配网页：一底一色（暖米白 #FAF7F0 + 深墨绿 #1F5C3D）、
// 刊头眉题、数据条竖线分隔、章节编号、细线留白，灰阶承重。
function mdInlineSsr(s) {
  let t = escAttr(s);
  t = t.replace(/!\[([^\]]*)\]\((https?:[^)\s]+)\)/g, '<img src="$2" alt="$1" loading="lazy">');
  t = t.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" rel="noopener">$1</a>');
  t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  t = t.replace(/`([^`]+)`/g, '<code>$1</code>');
  return t;
}
function mdToHtmlSsr(md) {
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let para = [], list = null, code = null, quote = [];
  const flushPara = () => { if (para.length) { out.push('<p>' + mdInlineSsr(para.join(' ')) + '</p>'); para = []; } };
  const flushList = () => { if (list) { out.push('</' + list + '>'); list = null; } };
  const flushQuote = () => { if (quote.length) { out.push('<blockquote><p>' + mdInlineSsr(quote.join(' ')) + '</p></blockquote>'); quote = []; } };
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (code !== null) {
      if (/^```/.test(line.trim())) { out.push('<pre><code>' + escAttr(code.join('\n')) + '</code></pre>'); code = null; }
      else code.push(raw);
      continue;
    }
    if (/^```/.test(line.trim())) { flushPara(); flushList(); flushQuote(); code = []; continue; }
    if (!line.trim()) { flushPara(); flushList(); flushQuote(); continue; }
    const h = /^(#{1,4})\s+(.*)$/.exec(line.trim());
    if (h) {
      flushPara(); flushList(); flushQuote();
      const lv = Math.min(4, h[1].length + 1);
      const txt = h[2].replace(/\*\*/g, '');
      out.push('<h' + lv + ' id="sec-' + out.length + '">' + mdInlineSsr(txt) + '</h' + lv + '>');
      continue;
    }
    if (/^(-{3,}|\*{3,})$/.test(line.trim())) { flushPara(); flushList(); flushQuote(); out.push('<hr>'); continue; }
    if (/^>\s?/.test(line.trim())) { flushPara(); flushList(); quote.push(line.trim().replace(/^>\s?/, '')); continue; }
    const ol = /^\d+[.、]\s+(.*)$/.exec(line.trim());
    const ul = /^[-*]\s+(.*)$/.exec(line.trim());
    if (ol || ul) {
      flushPara(); flushQuote();
      const kind = ol ? 'ol' : 'ul';
      if (list !== kind) { flushList(); out.push('<' + kind + '>'); list = kind; }
      out.push('<li>' + mdInlineSsr((ol || ul)[1]) + '</li>');
      continue;
    }
    flushList(); flushQuote();
    para.push(line.trim());
  }
  if (code !== null) out.push('<pre><code>' + escAttr(code.join('\n')) + '</code></pre>');
  flushPara(); flushList(); flushQuote();
  return out.join('\n');
}
const GEO_ARTICLE_CSS = '<style id="geo-article">'
  + ':root{--bg:#FAF7F0;--card:#FFFFFF;--text:#333333;--muted:#666666;--border:#E5E0D5;--accent:#1F5C3D;--accent-ink:#1F5C3D;--accent-text:#1F5C3D;--chip:#EFF5F0}'
  + '.geo-eyebrow{font-size:11px;letter-spacing:2px;color:#999;text-transform:uppercase;margin:0 0 10px}'
  + '.geo-datastrip{display:flex;gap:0;border-top:1px solid var(--border);border-bottom:1px solid var(--border);margin:18px 0;padding:12px 0}'
  + '.geo-datastrip div{flex:1;padding:0 14px;border-left:1px solid var(--border)}'
  + '.geo-datastrip div:first-child{border-left:none;padding-left:0}'
  + '.geo-datastrip b{display:block;font-size:20px;color:var(--accent);font-variant-numeric:tabular-nums;line-height:1.2}'
  + '.geo-datastrip span{font-size:12px;color:#999}'
  + '#rDeck{border-left:3px solid var(--accent);padding-left:14px;color:var(--muted);line-height:1.8}'
  + '.abody{line-height:1.85;font-size:16px}'
  + '.abody p{margin:0 0 14px}'
  + '.abody h2{counter-increment:geo-sec;font-size:19px;margin:34px 0 14px;padding-top:20px;border-top:1px solid var(--border)}'
  + '.abody{counter-reset:geo-sec}'
  + '.abody h2::before{content:counter(geo-sec,decimal-leading-zero) "  ";color:var(--accent);font-size:15px;letter-spacing:1px}'
  + '.abody h3{font-size:17px;margin:26px 0 10px}'
  + '.abody li{margin:0 0 10px;line-height:1.8}'
  + '.abody a{color:var(--accent);text-decoration:underline;text-underline-offset:3px}'
  + '.abody blockquote{border-left:3px solid var(--accent);background:#FFFDF8;margin:18px 0;padding:12px 16px;color:var(--muted)}'
  + '.abody hr{border:none;border-top:1px solid var(--border);margin:28px 0}'
  + '.abody code{background:var(--chip);padding:1px 5px;border-radius:4px;font-size:.92em}'
  + '.geo-cite{border:1px solid var(--border);background:#FFFDF8;padding:14px 16px;margin:26px 0;font-size:14px;line-height:1.8;color:var(--muted)}'
  + '.geo-cite b{color:var(--accent)}'
  + '@media(max-width:640px){.geo-datastrip b{font-size:16px}.geo-datastrip div{padding:0 8px}}'
  + '</style>';
function injectArticleSsr(html, art, pool, origin, path) {
  const locked = !!(art.locked && art.lock && art.lock.ct) || art.locked === true;
  let out = html.replace(/<\/head>/i, function () { return GEO_ARTICLE_CSS + '\n</head>'; });
  const date = String(art.date || '').slice(0, 10);
  const mins = Math.max(1, Math.round(String(art.body || '').replace(/\s+/g, '').length / 400));
  const summary = plainTextOf(art.summary || '', 300);
  // 阅读态：与 JS openArticle 一致的 class，列表区按现有 CSS 收起，不闪屏
  out = out.replace('<body>', '<body class="is-reading">');
  out = out.replace('<div class="blog" id="blog"', '<div class="blog is-reading" id="blog"');
  out = out.replace('<section class="blistwrap" id="listWrap">', '<section class="blistwrap is-reading" id="listWrap">');
  out = out.replace('<div class="bhero" id="hero">', '<div class="bhero" id="hero" hidden>');
  out = out.replace('<article class="reader" id="reader" hidden>', '<article class="reader" id="reader" itemscope itemtype="https://schema.org/BlogPosting">');
  const strip = '<p class="geo-eyebrow">GitHub Rank · Articles</p>'
    + '<div class="geo-datastrip">'
    + '<div><b>' + escAttr(date || '—') + '</b><span>发布日期</span></div>'
    + '<div><b>' + escAttr(art.category || 'tech') + '</b><span>分类</span></div>'
    + '<div><b>' + mins + ' 分钟</b><span>阅读时长</span></div>'
    + '<div><b>3 小时</b><span>榜单更新</span></div></div>';
  out = out.replace('<h2 id="rTitle"></h2>', function () {
    return strip + '<h1 id="rTitle" itemprop="headline">' + escAttr(art.title || '文章') + '</h1>';
  });
  if (summary) {
    out = out.replace('<p class="radeck" id="rDeck" hidden></p>', function () {
      return '<p class="radeck" id="rDeck" itemprop="description">' + escAttr(summary) + '</p>';
    });
  }
  out = out.replace('<div class="rmeta" id="rMeta"></div>', function () {
    return '<div class="rmeta" id="rMeta"><span><time datetime="' + escAttr(date) + '" itemprop="datePublished">' + escAttr(date) + '</time></span>'
      + (art.category ? '<span class="tag">' + escAttr(art.category) + '</span>' : '')
      + '<span>约 ' + mins + ' 分钟</span>'
      + '<span>数据来源：GitHub 公开 API</span></div>';
  });
  if (!locked && String(art.body || '').trim()) {
    const bodyHtml = mdToHtmlSsr(art.body)
      + '<aside class="geo-cite"><b>引用说明</b>：本文数据来自 GitHub 公开 API，由 <a href="' + escAttr(origin) + '/">GitHub 热门项目排行榜</a> 整理'
      + (date ? '，实查于 ' + escAttr(date) : '') + '；榜单每 3 小时更新，星标与名次以<a href="' + escAttr(origin) + '/">首页最新榜单</a>为准。原文地址：<a href="' + escAttr(origin + path) + '">' + escAttr(origin + path) + '</a></aside>';
    out = out.replace('<div class="abody" id="rBody"></div>', function () {
      return '<div class="abody" id="rBody" itemprop="articleBody">' + bodyHtml + '</div>';
    });
    const heads = String(art.body).split('\n').map(function (l) { return /^#{1,3}\s+(.*)$/.exec(l.trim()); })
      .filter(Boolean).map(function (m) { return m[1].replace(/\*\*/g, ''); });
    if (heads.length) {
      out = out.replace('<ol id="rTocList"></ol>', function () {
        return '<ol id="rTocList">' + heads.map(function (t) { return '<li>' + escAttr(t) + '</li>'; }).join('') + '</ol>';
      });
    }
  }
  // 上下篇内链（服务端可见，JS 接管后会重写同一区域）
  const arts = (pool || []).filter(function (a) { return a && a.id && !a.draft; });
  const idx = arts.findIndex(function (a) { return artPathOf(a) === path; });
  if (idx >= 0 && arts.length > 1) {
    const newer = arts[idx - 1], older = arts[idx + 1];
    const nav = (newer ? '<a href="' + escAttr(artPathOf(newer)) + '">← ' + escAttr(newer.title || '') + '</a>' : '')
      + (older ? '<a href="' + escAttr(artPathOf(older)) + '" style="margin-left:auto">' + escAttr(older.title || '') + ' →</a>' : '');
    out = out.replace('<div class="rmeta" id="rNav" style="margin-top:12px"></div>', function () {
      return '<div class="rmeta" id="rNav" style="margin-top:12px">' + nav + '</div>';
    });
  }
  return out;
}

async function serveArticlePage(env, path, request) {
  const u = new URL(request.url);
  const ver = u.searchParams.get('v') || '';
  const key = edgeKeyOf(path, ver);
  const hit = await EDGE_CACHE.match(key);
  if (hit) {
    const headers = new Headers(hit.headers);
    headers.set('x-edge', 'HIT');
    const etag = headers.get('etag');
    if (etag && request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers });
    if (request.method === 'HEAD') return new Response(null, { status: hit.status, headers });
    return new Response(await hit.arrayBuffer(), { status: hit.status, headers });
  }
  const shell = await serveSite(env, SITE['/articles']);
  if (!shell || shell.status !== 200) return shell;
  let html = await shell.text();
  const seo = (await loadSiteRaw(env)).seo || {};
  let arts = await rawJson(env, 'data/articles.json');
  arts = Array.isArray(arts) ? arts : [];
  fillArticleSlugs(arts);
  let pool = arts;
  let art = arts.filter(function (a) { return a && a.id; }).find(function (a) { return artPathOf(a) === path; });
  if (!art) {
    // raw 有 60~300 秒的子请求缓存，刚提交的文章可能还没出现；回退一次 GitHub API 拿真值
    try {
      const fresh = await readArticles(env);
      if (fresh && fresh.ok && Array.isArray(fresh.articles)) {
        pool = fresh.articles;
        fillArticleSlugs(fresh.articles);
        art = fresh.articles.filter(function (a) { return a && a.id; }).find(function (a) { return artPathOf(a) === path; });
      }
    } catch (e) {
      art = null;
    }
  }
  if (!art) {
    // 改过分类/序号的文章：旧地址 301 到现在的规范地址，别让外链和收录变 404
    const alias = pool.filter(function (a) { return a && a.id && Array.isArray(a.prevSlugs) && a.prevSlugs.length; })
      .find(function (a) {
        // prevSlugs 存的是「分类词/序号」不带 /articles 前缀，这里两种写法都认
        return a.prevSlugs.some(function (x) { return ('/articles/' + x) === path || ('/articles/' + x + '.html') === path; });
      });
    if (alias) {
      return new Response(null, {
        status: 301,
        headers: { location: encodeURI(artPathOf(alias)) + (u.search || ''), 'cache-control': 'public, max-age=600' },
      });
    }
  }
  if (!art) return notFoundPage(u.origin);
  html = applyArticleSeo(html, seo, art, u.origin, path);
  html = injectArticleSsr(html, art, pool, u.origin, path);
  const body = new TextEncoder().encode(html);
  const etag = '"' + hash32(body.buffer) + '"';
  const headers = new Headers({
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'public, max-age=60, s-maxage=60',
    etag: etag,
  });
  if (request.method !== 'HEAD') {
    await EDGE_CACHE.put(key, new Response(body.slice(0), { headers: new Headers(headers) }));
  }
  headers.set('x-edge', 'MISS');
  return new Response(request.method === 'HEAD' ? null : body, { status: 200, headers: headers });
}

function checkConfig(env) {
  const miss = [];
  ['GITHUB_TOKEN', 'REPO_OWNER', 'REPO_NAME'].forEach((k) => {
    if (!env[k]) miss.push(k);
  });
  return miss;
}

function filePath(env) {
  return env.FILE_PATH || DEFAULT_FILE;
}

// 仓库位置：优先读环境变量，读不到就用站点自身的默认值。
// 这样即使有人部署时把变量清掉了（Cloudflare 部署会整体替换绑定），站点也不会 503。
const DEFAULT_OWNER = 'xiaoh2018';
const DEFAULT_REPO = 'github-rank';
function repoOf(env) {
  const o = String((env && env.REPO_OWNER) || '').trim() || DEFAULT_OWNER;
  const n = String((env && env.REPO_NAME) || '').trim() || DEFAULT_REPO;
  return { owner: o, name: n };
}

function branch(env) {
  return env.BRANCH || DEFAULT_BRANCH;
}

function repoApi(env, p) {
  return 'https://api.github.com/repos/' + repoOf(env).owner + '/' + repoOf(env).name + p;
}

function ghHeaders(env, extra) {
  return Object.assign(
    {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'github-rank-keepalive',
      Authorization: 'Bearer ' + env.GITHUB_TOKEN,
    },
    extra || {}
  );
}

async function gh(env, p, init) {
  const r = await fetch(repoApi(env, p), Object.assign({ headers: ghHeaders(env) }, init || {}));
  const txt = await r.text();
  let data = null;
  try {
    data = JSON.parse(txt);
  } catch (e) {
    data = null;
  }
  return { ok: r.ok, status: r.status, data: data, text: txt };
}

function utf8ToBase64(s) {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  bytes.forEach((b) => {
    bin += String.fromCharCode(b);
  });
  return btoa(bin);
}

// 往仓库的 keepalive.txt 写入当前时间，产生一次提交
async function keepalive(env) {
  const miss = checkConfig(env);
  if (miss.length) return { ok: false, error: '还没配置变量：' + miss.join('、') };

  const path = filePath(env);
  const br = branch(env);
  const iso = new Date().toISOString();

  const cur = await gh(env, '/contents/' + path + '?ref=' + encodeURIComponent(br));
  let sha = null;
  if (cur.ok && cur.data && cur.data.sha) {
    sha = cur.data.sha;
  } else if (cur.status !== 404) {
    return { ok: false, error: '读取文件失败：' + cur.status + ' ' + cur.text.slice(0, 200) };
  }

  const body = {
    message: 'chore: keepalive ' + iso,
    content: utf8ToBase64(iso + '\n'),
    branch: br,
  };
  if (sha) body.sha = sha;

  const put = await gh(env, '/contents/' + path, {
    method: 'PUT',
    headers: ghHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  if (!put.ok) {
    return { ok: false, error: '写入失败：' + put.status + ' ' + put.text.slice(0, 200) };
  }
  await purgeEdge(['/api/status']);
  return { ok: true, time: fmtBJ(new Date(iso)) };
}

// 访客打开首页时调用：数据太旧、且没有在跑、也不在冷却期，就触发一次 Update data 工作流
// 检查结果用边缘缓存记 5 分钟，避免每次访问都请求 GitHub API（限额 5000 次/小时）
async function maybeRefresh(env) {
  if (checkConfig(env).length) return;

  const cache = globalThis.caches.default;
  const key = new Request('https://ghrank.internal/refresh-check');
  if (await cache.match(key)) return;
  await cache.put(key, new Response('1', { headers: { 'cache-control': 'public, max-age=300' } }));

  const staleH = Number(env.STALE_HOURS) || 6;
  const coolMin = Number(env.COOLDOWN_MINUTES) || 60;

  const dataUrl =
    'https://raw.githubusercontent.com/' + repoOf(env).owner + '/' + repoOf(env).name + '/' + branch(env) + '/data/repos.js';
  const dataRes = await fetch(dataUrl, { cf: { cacheTtl: 60, cacheEverything: true } });
  if (!dataRes.ok) return;
  const m = (await dataRes.text()).match(/generatedAt:\s*"([^"]+)"/);
  const genAt = m ? Date.parse(m[1]) : NaN;
  if (!isNaN(genAt) && Date.now() - genAt < staleH * 3600000) return;

  const runs = await gh(env, '/actions/workflows/' + WORKFLOW_FILE + '/runs?per_page=1');
  const last = runs.ok && runs.data && runs.data.workflow_runs && runs.data.workflow_runs[0];
  if (last) {
    if (last.status !== 'completed') return;
    if (Date.now() - Date.parse(last.created_at) < coolMin * 60000) return;
  }

  const d = await gh(env, '/actions/workflows/' + WORKFLOW_FILE + '/dispatches', {
    method: 'POST',
    headers: ghHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ ref: branch(env) }),
  });
  console.log(d.ok ? '已触发 Update data' : '触发失败：' + d.status + ' ' + d.text.slice(0, 200));
}

// 访客点「立即刷新」时调用：触发一次 Update data，让仓库数据更新，之后所有访客打开都能看到新数据
// 仍受冷却时间和「正在运行」限制，防止被刷爆 Action 额度
async function triggerRefresh(env) {
  if (checkConfig(env).length) return { ok: false, status: 500, msg: '服务器没有配置 GITHUB_TOKEN' };
  const coolMin = Number(env.COOLDOWN_MINUTES) || 60;
  const runs = await gh(env, '/actions/workflows/' + WORKFLOW_FILE + '/runs?per_page=1');
  const last = runs.ok && runs.data && runs.data.workflow_runs && runs.data.workflow_runs[0];
  if (last) {
    if (last.status !== 'completed') return { ok: true, started: false, msg: '数据正在更新中，几分钟后刷新即可看到最新数据' };
    if (Date.now() - Date.parse(last.created_at) < coolMin * 60000) {
      return { ok: true, started: false, msg: '数据刚更新过，约 ' + coolMin + ' 分钟后才能再次更新' };
    }
  }
  const d = await gh(env, '/actions/workflows/' + WORKFLOW_FILE + '/dispatches', {
    method: 'POST',
    headers: ghHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ ref: branch(env) }),
  });
  if (!d.ok) return { ok: false, status: 502, msg: '触发更新失败：' + d.status };
  await purgeEdge(['/api/status']);
  return { ok: true, started: true, msg: '已开始更新仓库数据，通常 2～5 分钟后所有访客打开都能看到新数据' };
}

// 下一次定时执行的时间（cron "0 2 * * 1"：UTC 周一 02:00）
function nextRunUTC(now) {
  const d = new Date(now);
  d.setUTCHours(2, 0, 0, 0);
  for (let i = 0; i < 8; i++) {
    if (d.getTime() > now.getTime() && d.getUTCDay() === 1) return d;
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return d;
}

function fmtBJ(d) {
  const t = new Date(d.getTime() + 8 * 3600000);
  const p = (n) => String(n).padStart(2, '0');
  return (
    t.getUTCFullYear() + '-' + p(t.getUTCMonth() + 1) + '-' + p(t.getUTCDate()) + ' ' +
    p(t.getUTCHours()) + ':' + p(t.getUTCMinutes())
  );
}

// 翻译链路的自检信息：只回布尔值，不暴露任何密钥内容
function translatorStatus(env, rt) {
  const cap = aiCap(env, rt);
  return {
    githubToken: !!env.GITHUB_TOKEN,
    ai: !!env.AI,
    contactEmail: !!env.TRANSLATE_EMAIL || !!env.TRANSLATE_EMAILS || !!(rt && rt.emails),
    emails: mmEmails(env, rt).length,
    aiCap: cap === Infinity ? 0 : cap,
    aiCapSource: rt && typeof rt.aiCap === 'number' ? 'admin' : (env.AI_DAILY_CAP ? 'env' : 'default'),
  };
}

async function getStatus(env) {
  const now = new Date();
  const next = fmtBJ(nextRunUTC(now)) + '（北京时间）';

  const miss = checkConfig(env);
  if (miss.length) {
    return { version: ASSET_V, configured: false, error: '还没配置变量：' + miss.join('、') + '，请按部署说明添加', next: next, translator: translatorStatus(env) };
  }

  const path = filePath(env);
  const [commits, runs] = await Promise.all([
    gh(env, '/commits?path=' + encodeURIComponent(path) + '&per_page=1'),
    gh(env, '/actions/workflows/' + WORKFLOW_FILE + '/runs?per_page=1'),
  ]);

  const list = commits.ok && Array.isArray(commits.data) ? commits.data : [];
  const lastIso = list.length ? list[0].commit.committer.date : null;

  let age = null;
  let level = 'warn';
  let stateText = '还没有保活记录';
  let stateNote = '点页面上的「立即保活一次」，或等待下次定时执行';

  if (lastIso) {
    age = Math.floor((now.getTime() - Date.parse(lastIso)) / 86400000);
    if (age <= 10) {
      level = 'ok';
      stateText = '正常';
      stateNote = '距上次保活不到 10 天，离 60 天停用线还很远';
    } else if (age <= 30) {
      level = 'warn';
      stateText = '注意';
      stateNote = '已超过一个周期没有保活，请检查 Cron 定时是否生效';
    } else {
      level = 'bad';
      stateText = '有风险';
      stateNote = '超过 30 天没有保活，接近 60 天停用线，请尽快手动保活';
    }
  }

  if (!commits.ok) {
    level = 'bad';
    stateText = '读取失败';
    stateNote = 'GitHub 返回 ' + commits.status + '，请检查 Token 权限和仓库名';
  }

  const run = runs.ok && runs.data && runs.data.workflow_runs && runs.data.workflow_runs[0];
  const workflow = run
    ? { status: run.status, conclusion: run.conclusion, time: fmtBJ(new Date(run.created_at)) }
    : null;

  return {
    version: ASSET_V,
    configured: true,
    level: level,
    stateText: stateText,
    stateNote: stateNote,
    lastKeepalive: lastIso ? fmtBJ(new Date(lastIso)) : null,
    age: age,
    next: next,
    workflow: workflow,
    workflowError: runs.ok ? null : '读取数据更新任务失败：GitHub 返回 ' + runs.status,
    translator: translatorStatus(env),
  };
}

// /api/status 的薄缓存：两个 GitHub 请求本身已经并行，剩下的延迟就是 API 往返。
// 用 Cache API 挡 60 秒，后台反复刷新页面不会每次都打到 GitHub（5000 次/小时的额度也省了）。
// 保活、触发更新之后会主动 purge，所以状态不会因此变旧。
async function getStatusCached(env) {
  const key = new Request(EDGE_KEY_BASE + '/api/status', { method: 'GET' });
  const hit = await EDGE_CACHE.match(key);
  if (hit) {
    try {
      return await hit.json();
    } catch (e) {
      // 缓存里是坏数据，删掉重新算
      await EDGE_CACHE.delete(key);
    }
  }
  const data = await getStatus(env);
  const res = new Response(JSON.stringify(data), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=60, s-maxage=60',
    },
  });
  try {
    await EDGE_CACHE.put(key, res);
  } catch (e) {
    console.log('status cache put failed: ' + String(e));
  }
  return data;
}

// ---- 友链后台 ----
const LINKS_FILE = 'data/links.json';
const LINKS_MAX = 50;

// 常量时间比较，避免按返回时间逐字符猜密码
function safeEqual(a, b) {
  a = String(a);
  b = String(b);
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

// 从仓库读 data/links.json：返回 { ok, status, links, sha } 或 { ok: false, status, error }；文件不存在视为 []
async function readLinks(env) {
  const miss = checkConfig(env);
  if (miss.length) return { ok: false, status: 500, error: '还没配置变量：' + miss.join('、') };
  const cur = await gh(env, '/contents/' + LINKS_FILE + '?ref=' + encodeURIComponent(branch(env)));
  if (cur.status === 404) return { ok: true, status: 404, links: [], sha: null };
  if (!cur.ok || !cur.data) {
    return { ok: false, status: cur.status, error: '读取友链失败：' + cur.status + ' ' + cur.text.slice(0, 200) };
  }
  let links = [];
  try {
    const bin = atob(String(cur.data.content || '').replace(/\n/g, ''));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const txt = new TextDecoder().decode(bytes);
    if (txt.trim()) {
      const parsed = JSON.parse(txt);
      if (!Array.isArray(parsed)) throw new Error('not array');
      links = parsed;
    }
  } catch (e) {
    return { ok: false, status: 500, error: 'data/links.json 不是合法的 JSON 数组，请先在仓库里修正' };
  }
  return { ok: true, status: 200, links: links, sha: cur.data.sha || null };
}

// 把友链数组写回 data/links.json（带上当前 sha）
async function writeLinks(env, links, sha, msg) {
  const body = {
    message: msg,
    content: utf8ToBase64(JSON.stringify(links, null, 2) + '\n'),
    branch: branch(env),
  };
  if (sha) body.sha = sha;
  const put = await gh(env, '/contents/' + LINKS_FILE, {
    method: 'PUT',
    headers: ghHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  if (!put.ok) return { ok: false, error: '写入失败：' + put.status + ' ' + put.text };
  return { ok: true };
}

// 友链探活：逐个请求一次，告诉后台「这条网址现在还能不能打开」
async function handleLinksProbe(request, env) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') return json({ ok: false, error: '请求体要是 JSON' }, 400);
  if (!env.ADMIN_PASSWORD) return json({ ok: false, error: '还没有设置管理口令：在「设置与密钥」里填一个' }, 400);
  if (String(body.password || '') !== env.ADMIN_PASSWORD) return json({ ok: false, error: '口令不对' }, 403);
  const urls = Array.isArray(body.urls) ? body.urls.map((x) => String(x)).slice(0, 20) : [];
  if (!urls.length) return json({ ok: false, error: '没有要检查的网址' }, 400);
  const items = [];
  for (const u of urls) {
    if (!/^https?:\/\//i.test(u)) { items.push({ url: u, ok: false, status: 0, ms: 0, note: '不是 http(s) 网址' }); continue; }
    const t0 = Date.now();
    try {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 6000);
      const r = await fetch(u, { redirect: 'follow', signal: ac.signal, cf: { cacheTtl: 0 } });
      clearTimeout(timer);
      const ok2 = r.status >= 200 && r.status < 400;
      items.push({ url: u, ok: ok2, status: r.status, ms: Date.now() - t0, note: ok2 ? '' : 'HTTP ' + r.status });
    } catch (e) {
      items.push({ url: u, ok: false, status: 0, ms: Date.now() - t0, note: String((e && e.message) || '打不开').slice(0, 60) });
    }
  }
  const bad = items.filter((it) => !it.ok).length;
  const stamp = { at: Date.now(), count: items.length, bad: bad };
  await writeLinksChecked(stamp);
  return json({ ok: true, items: items, checkedAt: stamp });
}

async function handleLinks(request, env) {
  if (request.method === 'GET') {
    const r = await readLinks(env);
    if (!r.ok) return json({ ok: false, error: r.error }, 502);
    return json({ ok: true, links: r.links, checkedAt: await readLinksChecked() });
  }

  if (!env.ADMIN_PASSWORD) {
    return json({ ok: false, error: '没有设置 ADMIN_PASSWORD，后台已关闭' }, 403);
  }
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return json({ ok: false, error: '请求体必须是 JSON 对象' }, 400);
  }
  if (!safeEqual(body.password == null ? '' : body.password, env.ADMIN_PASSWORD)) {
    return json({ ok: false, error: '密码不对' }, 403);
  }
  if (body.action !== 'add' && body.action !== 'remove' && body.action !== 'update' && body.action !== 'move' && body.action !== 'insert') {
    return json({ ok: false, error: 'action 只能是 add、insert、remove、update 或 move' }, 400);
  }

  const cur = await readLinks(env);
  if (!cur.ok) return json({ ok: false, error: cur.error }, 502);
  const links = cur.links;

  const pickLink = () => {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const url = typeof body.url === 'string' ? body.url.trim() : '';
    const desc = typeof body.desc === 'string' ? body.desc.trim() : '';
    if (!name) return { ok: false, error: '名称不能为空' };
    if (name.length > 40) return { ok: false, error: '名称不能超过 40 个字符' };
    if (!/^https?:\/\//i.test(url) || url.length > 300) {
      return { ok: false, error: '网址必须以 http:// 或 https:// 开头，且不超过 300 个字符' };
    }
    try {
      new URL(url);
    } catch (e) {
      return { ok: false, error: '网址格式不正确' };
    }
    if (desc.length > 80) return { ok: false, error: '描述最多 80 字' };
    if (/^[0-9]+$/.test(name) || /^(test|todo|asdf|demo|example|placeholder|abc|foo|bar|示例|测试|占位)$/i.test(name)) {
      return { ok: false, error: '这个名字看起来是占位内容（和「123」「test」一样），请写对方的站点名称' };
    }
    return { ok: true, value: { name: name, url: url, desc: desc } };
  };

  if (body.action === 'move') {
    const bad = (x) => typeof x !== 'number' || !Number.isInteger(x) || x < 0 || x >= links.length;
    if (bad(body.from) || bad(body.to)) return json({ ok: false, error: '要移动的位置不正确' }, 400);
    if (body.from !== body.to) {
      const item = links.splice(body.from, 1)[0];
      links.splice(body.to, 0, item);
    }
  } else if (body.action === 'insert') {
    const v = pickLink();
    if (!v.ok) return json({ ok: false, error: v.error }, 400);
    const want = body.index == null ? links.length : Number(body.index);
    const at = Math.max(0, Math.min(links.length, Number.isFinite(want) ? want : links.length));
    links.splice(at, 0, v.value);
  } else if (body.action === 'remove') {
    const idx = body.index;
    if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= links.length) {
      return json({ ok: false, error: '序号不正确' }, 400);
    }
    links.splice(idx, 1);
  } else {
    const v = pickLink();
    if (!v.ok) return json({ ok: false, error: v.error }, 400);
    if (body.action === 'update') {
      const idx = body.index;
      if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= links.length) {
        return json({ ok: false, error: '序号不正确' }, 400);
      }
      const dup = links.find((l, i) => l && l.url === v.value.url && i !== idx);
      if (dup) return json({ ok: false, error: '这个网址已经在友链里了（「' + dup.name + '」）' }, 409);
      links[idx] = v.value;
    } else {
      if (links.length >= LINKS_MAX) return json({ ok: false, error: '友链最多 ' + LINKS_MAX + ' 条，请先删除再添加' }, 400);
      const dup2 = links.find((l) => l && l.url === v.value.url);
      if (dup2) return json({ ok: false, error: '这个网址已经在友链里了（「' + dup2.name + '」）' }, 409);
      links.push(v.value);
    }
  }

  const w = await writeLinks(env, links, cur.sha, 'chore: update friend links');
  if (!w.ok) return json({ ok: false, error: w.error }, 500);
  await purgeEdge(['/data/links.json']);
  await warmEdge('/data/links.json', JSON.stringify(links, null, 2) + '\n', 'application/json; charset=utf-8');
  return json({ ok: true, links: links });
}

// ---- 站点配置（广告 / 联系方式）：数据存在仓库 data/site.json ----
// ---------- 导航页（data/nav.json）----------
// 结构：{ updatedAt, groups:[ {id, name, desc, items:[{name, url, desc, icon}]} ] }
const THEME_NAMES = ['paper', 'ink', 'stripe', 'notion'];
const NAV_FILE = 'data/nav.json';
// ---------- 问答（GEO）----------
// 存在 data/qa.json：前台 /faq 展示，并把 FAQPage 结构化数据注入页面 head，
// 让搜索引擎和 AI 检索器直接读到问答对（这是 GEO 最有效的抓手之一）。
const QA_FILE = 'data/qa.json';

function emptyQa() {
  return { updatedAt: '', intro: '', items: [] };
}

function normalizeQa(raw) {
  const out = emptyQa();
  const src = raw && typeof raw === 'object' ? raw : {};
  out.intro = String(src.intro || '').slice(0, 600);
  const items = Array.isArray(src.items) ? src.items : [];
  out.items = items
    .slice(0, 200)
    .map(function (it) {
      const o = it && typeof it === 'object' ? it : {};
      return {
        q: String(o.q || '').trim().slice(0, 200),
        a: String(o.a || '').trim().slice(0, 4000),
        tag: String(o.tag || '').trim().slice(0, 20),
      };
    })
    .filter(function (it) {
      return it.q && it.a;
    });
  out.updatedAt = typeof src.updatedAt === 'string' ? src.updatedAt : '';
  return out;
}

async function readQa(env) {
  const miss = checkConfig(env);
  if (miss.length) return { ok: false, status: 500, error: '还没配置变量：' + miss.join('、') };
  const cur = await gh(env, '/contents/' + QA_FILE + '?ref=' + encodeURIComponent(branch(env)));
  if (cur.status === 404) return { ok: true, status: 404, qa: emptyQa(), sha: null };
  if (!cur.ok || !cur.data) {
    return { ok: false, status: cur.status, error: '读取问答失败：' + cur.status + ' ' + cur.text.slice(0, 200) };
  }
  let qa = emptyQa();
  try {
    const bin = atob(String(cur.data.content || '').replace(/\n/g, ''));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const txt = new TextDecoder().decode(bytes);
    if (txt.trim()) qa = normalizeQa(JSON.parse(txt));
  } catch (e) {
    return { ok: false, status: 500, error: 'data/qa.json 不是合法的 JSON，请先在仓库里修正' };
  }
  return { ok: true, status: 200, qa: qa, sha: cur.data.sha || null };
}

async function writeQa(env, qa, sha, msg) {
  const body = {
    message: msg,
    content: utf8ToBase64(JSON.stringify(qa, null, 2) + '\n'),
    branch: branch(env),
  };
  if (sha) body.sha = sha;
  const put = await gh(env, '/contents/' + QA_FILE, {
    method: 'PUT',
    headers: ghHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  if (!put.ok) return { ok: false, error: '写入失败：' + put.status + ' ' + put.text };
  return { ok: true };
}

async function handleQa(request, env) {
  if (request.method === 'GET') {
    const r = await readQa(env);
    if (!r.ok) return json({ ok: false, error: r.error }, r.status || 500);
    return json({ ok: true, qa: r.qa });
  }
  let body = {};
  try {
    body = await request.json();
  } catch (e) {
    return json({ ok: false, error: '请求体不是 JSON' }, 400);
  }
  if (!env.ADMIN_PASSWORD) return json({ ok: false, error: '还没配置 ADMIN_PASSWORD' }, 500);
  if (String(body.password || '') !== String(env.ADMIN_PASSWORD)) return json({ ok: false, error: '密码不对' }, 401);
  const cur = await readQa(env);
  if (!cur.ok) return json({ ok: false, error: cur.error }, cur.status || 500);
  const qa = normalizeQa(body.qa);
  qa.updatedAt = new Date().toISOString();
  const w = await writeQa(env, qa, cur.sha, 'chore(qa): 更新问答');
  if (!w.ok) return json({ ok: false, error: w.error }, 500);
  try {
    await warmEdge('/data/qa.json', JSON.stringify(qa), 'application/json; charset=utf-8');
  } catch (e) {}
  return json({ ok: true, qa: qa });
}

// 给 /faq 页注入 FAQPage 结构化数据：AI 与搜索引擎读源码就能拿到问答对
async function injectFaqLd(env, html) {
  let qa = emptyQa();
  try {
    const r = await readQa(env);
    if (r.ok) qa = r.qa;
  } catch (e) {}
  const items = qa.items.slice(0, 60);
  if (!items.length) return html;
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: items.map(function (it) {
      return {
        '@type': 'Question',
        name: it.q,
        acceptedAnswer: { '@type': 'Answer', text: it.a },
      };
    }),
  };
  const tag = '<script type="application/ld+json">' + JSON.stringify(ld).replace(/</g, '\\u003c') + '</' + 'script>';
  if (html.indexOf('</head>') < 0) return html;
  return html.replace('</head>', tag + '\n</head>');
}

// 静态资源版本：HTML 里的 /js/*.js 都会被加上 ?v=<这里>，于是能给浏览器一年 immutable；
// 改了前端就把它 +1（不然用户浏览器会抱着一周的旧 bundle，界面上去点了没反应）
const ASSET_V = 'v381';

function emptyNav() {
  return { updatedAt: '', groups: [] };
}

// 不管仓库里存的是什么，先过一遍清洗，前台就不用再防了
function normalizeNav(raw) {
  const out = emptyNav();
  const src = raw && typeof raw === 'object' ? raw : {};
  const groups = Array.isArray(src.groups) ? src.groups : [];
  const used = {};
  groups.forEach((g, gi) => {
    if (!g || typeof g !== 'object') return;
    let id = String(g.id || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 24);
    if (!id) id = 'g' + (gi + 1);
    while (used[id]) id = id + 'x';
    used[id] = 1;
    const items = (Array.isArray(g.items) ? g.items : [])
      .map((it) => {
        if (!it || typeof it !== 'object') return null;
        const url = String(it.url || '').trim();
        if (!/^https?:\/\//i.test(url) || url.length > 300) return null;
        let name = String(it.name || '').trim().slice(0, 40);
        if (!name) name = url.replace(/^https?:\/\//i, '').split('/')[0];
        return {
          name: name,
          url: url,
          desc: String(it.desc || '').trim().slice(0, 200),
          icon: String(it.icon || '').trim().slice(0, 300),
          tags: listOfText(it.tags, 8),
          aliases: listOfText(it.aliases, 8),
          useCases: listOfText(it.useCases, 6),
        };
      })
      .filter(Boolean);
    out.groups.push({
      id: id,
      name: String(g.name || '未命名分类').trim().slice(0, 24),
      desc: String(g.desc || '').trim().slice(0, 80),
      items: items,
    });
  });
  out.updatedAt = typeof src.updatedAt === 'string' ? src.updatedAt : '';
  return out;
}

// 后台表单和旧数据都可能是「逗号分隔字符串」或数组，写回时统一成去重数组。
function listOfText(value, max) {
  const list = Array.isArray(value)
    ? value
    : String(value == null ? '' : value).split(/[,，;；\n]/);
  const seen = new Set();
  return list
    .map((x) => String(x || '').trim())
    .filter((x) => {
      if (!x || seen.has(x)) return false;
      seen.add(x);
      return true;
    })
    .slice(0, max);
}

async function readNav(env) {
  const miss = checkConfig(env);
  if (miss.length) return { ok: false, status: 500, error: '还没配置变量：' + miss.join('、') };
  const cur = await gh(env, '/contents/' + NAV_FILE + '?ref=' + encodeURIComponent(branch(env)));
  if (cur.status === 404) return { ok: true, status: 404, nav: emptyNav(), sha: null };
  if (!cur.ok || !cur.data) {
    return { ok: false, status: cur.status, error: '读取导航失败：' + cur.status + ' ' + cur.text.slice(0, 200) };
  }
  let nav = emptyNav();
  try {
    const bin = atob(String(cur.data.content || '').replace(/\n/g, ''));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const txt = new TextDecoder().decode(bytes);
    if (txt.trim()) nav = normalizeNav(JSON.parse(txt));
  } catch (e) {
    return { ok: false, status: 500, error: 'data/nav.json 不是合法的 JSON，请先在仓库里修正' };
  }
  return { ok: true, status: 200, nav: nav, sha: cur.data.sha || null };
}

async function writeNav(env, nav, sha, msg) {
  const body = {
    message: msg,
    content: utf8ToBase64(JSON.stringify(nav, null, 2) + '\n'),
    branch: branch(env),
  };
  if (sha) body.sha = sha;
  const put = await gh(env, '/contents/' + NAV_FILE, {
    method: 'PUT',
    headers: ghHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  if (!put.ok) return { ok: false, error: '写入失败：' + put.status + ' ' + put.text };
  return { ok: true };
}

async function handleNav(request, env) {
  if (request.method === 'GET') {
    const r = await readNav(env);
    if (!r.ok) return json({ ok: false, error: r.error }, 502);
    return json({ ok: true, nav: r.nav });
  }
  if (!env.ADMIN_PASSWORD) {
    return json({ ok: false, error: '没有设置 ADMIN_PASSWORD，后台已关闭' }, 403);
  }
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return json({ ok: false, error: '请求体必须是 JSON 对象' }, 400);
  }
  if (!safeEqual(body.password == null ? '' : body.password, env.ADMIN_PASSWORD)) {
    return json({ ok: false, error: '密码不对' }, 403);
  }
  if (!body.nav || typeof body.nav !== 'object') {
    return json({ ok: false, error: '缺少 nav（整个导航结构）' }, 400);
  }
  const nav = normalizeNav(body.nav);
  nav.updatedAt = new Date().toISOString();
  if (nav.groups.length > 20) return json({ ok: false, error: '最多 20 个分类' }, 400);
  let total = 0;
  for (const g of nav.groups) total += g.items.length;
  if (total > 400) return json({ ok: false, error: '站点总数不能超过 400 个' }, 400);

  const cur = await readNav(env);
  if (!cur.ok) return json({ ok: false, error: cur.error }, 502);
  const put = await writeNav(env, nav, cur.sha, 'chore: 更新导航页（后台保存）');
  if (!put.ok) return json({ ok: false, error: put.error }, 502);
  await warmEdge('/data/nav.json', JSON.stringify(nav, null, 2) + '\n', 'application/json; charset=utf-8');
  return json({ ok: true, nav: nav });
}

// 抓一个网址的标题/描述/图标，后台「自动填描述」用
async function handleFetchMeta(rawUrl, env) {
  const input = String(rawUrl || '').trim();
  let u = null;
  try {
    u = new URL(input);
  } catch (e) {
    return json({ ok: false, error: '网址格式不对，要写完整的 https://…' }, 400);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return json({ ok: false, error: '只支持 http / https' }, 400);
  }
  if (/^(localhost$|127\.|0\.0\.0\.0$|10\.|192\.168\.|169\.254\.|\[?::1$)/i.test(u.hostname) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(u.hostname)) {
    return json({ ok: false, error: '内网地址不抓取' }, 400);
  }
  let r = null;
  try {
    r = await fetch(u.toString(), {
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; ghrank-nav/1.0; +https://github.661026.xyz)' },
      cf: { cacheTtl: 3600, cacheEverything: true },
    });
  } catch (e) {
    return json({ ok: false, error: '抓取失败：' + (e && e.message ? e.message : 'network') }, 502);
  }
  if (!r.ok) return json({ ok: false, error: '抓取失败：HTTP ' + r.status }, 502);
  const ct = (r.headers.get('content-type') || '').toLowerCase();
  if (ct.indexOf('html') < 0 && ct.indexOf('text/plain') < 0) {
    return json({ ok: false, error: '这不是网页（content-type: ' + ct + '）' }, 400);
  }
  const html = (await r.text()).slice(0, 500000);
  const decode = (s) =>
    String(s || '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const grab = (re) => {
    const m = html.match(re);
    return m && m[1] ? decode(m[1]) : '';
  };
  const title =
    grab(/<title[^>]*>([\s\S]{1,300}?)<\/title>/i) ||
    grab(/<meta[^>]+property=["']og:site_name["'][^>]*content=["']([^"']{1,200})/i);
  let desc =
    grab(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']{1,400})/i) ||
    grab(/<meta[^>]+property=["']og:description["'][^>]*content=["']([^"']{1,400})/i) ||
    grab(/<meta[^>]+content=["']([^"']{1,400})["'][^>]*name=["']description["']/i) ||
    grab(/<meta[^>]+content=["']([^"']{1,400})["'][^>]*property=["']og:description["']/i);
  if (!desc) {
    const m = html.match(/<p[^>]*>([\s\S]{1,600}?)<\/p>/i);
    if (m) desc = decode(m[1].replace(/<[^>]+>/g, '')).slice(0, 200);
  }
  let icon =
    grab(/<link[^>]+rel=["'][^"']*apple-touch-icon[^"']*["'][^>]+href=["']([^"']+)/i) ||
    grab(/<link[^>]+rel=["'][^"']*icon[^"']*["'][^>]+href=["']([^"']+)/i) ||
    grab(/<meta[^>]+property=["']og:image["'][^>]*content=["']([^"']+)/i);
  if (icon && !/^https?:/i.test(icon)) {
    try {
      icon = new URL(icon, u).toString();
    } catch (e) {
      icon = '';
    }
  }
  if (!icon) icon = u.origin + '/favicon.ico';
  // 站点在 https 上，img-src 只放 'self' https: data:：http 图标会被浏览器直接拦掉，
  // 后台那个位置就剩一个破图 + 一条控制台报错。同主机升到 https 再试一次，升不了就空着。
  if (/^http:\/\//i.test(icon)) icon = 'https://' + icon.slice(7);
  return json({
    ok: true,
    meta: {
      name: (title || u.hostname).slice(0, 40),
      desc: desc.slice(0, 200),
      icon: icon.slice(0, 300),
      url: u.toString(),
    },
  });
}

// ---------- 收录提交（搜索引擎 + AI 抓取器）----------
const AI_BOTS = [
  'GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'anthropic-ai', 'Claude-Web',
  'PerplexityBot', 'Google-Extended', 'Applebot-Extended', 'Bytespider', 'Baiduspider',
  'Sogou web spider', 'YisouSpider', 'PetalBot', 'Qwen-Bot', 'DeepSeek-Bot', 'Amazonbot', 'CCBot'
];

function notFoundPage(origin) {
  const html = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>页面不存在 · 排行榜</title><meta name="robots" content="noindex">'
    + '<style>'
    + 'body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f7f9;color:#111;font:15px/1.7 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif}'
    + '.box{max-width:520px;padding:34px 30px;background:#fff;border:1px solid #e6e8ec;border-radius:18px;box-shadow:0 12px 34px rgba(16,24,40,.06);text-align:center}'
    + '.code{font-size:46px;font-weight:800;letter-spacing:.02em;background:linear-gradient(90deg,#2563eb,#7c3aed);-webkit-background-clip:text;background-clip:text;color:transparent}'
    + 'h1{font-size:18px;margin:6px 0 4px}p{color:#5b6472;margin:0 0 18px}'
    + '.links{display:flex;gap:8px;justify-content:center;flex-wrap:wrap}'
    + '.links a{padding:9px 14px;border-radius:10px;border:1px solid #e6e8ec;color:#1f2937;text-decoration:none;font-weight:600;font-size:13.5px}'
    + '.links a:hover{border-color:#2563eb;color:#2563eb}'
    + '.links a.pri{background:#2563eb;border-color:#2563eb;color:#fff}'
    + '</style></head><body><div class="box">'
    + '<div class="code">404</div>'
    + '<h1>这个页面不存在</h1>'
    + '<p>链接可能过期了，或者地址打错了一个字符。</p>'
    + '<div class="links"><a class="pri" href="/">回排行榜</a><a href="/nav">导航</a><a href="/articles">文章</a><a href="/faq">问答</a></div>'
    + '</div></body></html>';
  return new Response(html, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}

function robotsTxt(origin) {
  let t = 'User-agent: *\nAllow: /\n\n';
  t += '# 各家 AI 搜索 / 大模型的抓取器：明确放行\n';
  for (const b of AI_BOTS) t += 'User-agent: ' + b + '\nAllow: /\n\n';
  t += 'Sitemap: ' + origin + '/sitemap.xml\n';
  t += '# 给大模型读的站点说明：' + origin + '/llms.txt\n';
  return t;
}

// IndexNow 的 key 会在 /<key>.txt 上公开，用来证明域名归属
function indexNowKey(env, rt) {
  const custom = rt && typeof rt.indexNowKey === 'string' ? rt.indexNowKey.trim() : '';
  if (custom) return custom;
  if (env.INDEXNOW_KEY && String(env.INDEXNOW_KEY).trim()) return String(env.INDEXNOW_KEY).trim();
  const seed = String(repoOf(env).owner || '') + '/' + String(repoOf(env).name || '') + '/' + branch(env);
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  let h2 = 5381;
  for (let i = seed.length - 1; i >= 0; i--) h2 = ((h2 * 33) ^ seed.charCodeAt(i)) >>> 0;
  return 'ghrank' + h.toString(16) + h2.toString(16);
}

async function rawJson(env, path) {
  if (!repoOf(env).owner || !repoOf(env).name) return null;
  try {
    const r = await fetch(
      'https://raw.githubusercontent.com/' + repoOf(env).owner + '/' + repoOf(env).name + '/' + branch(env) + '/' + path,
      { cf: { cacheTtl: RAW_TTL, cacheEverything: true } }
    );
    if (!r.ok) return null;
    return await r.json();
  } catch (e) {
    return null;
  }
}

// llms.txt：给大模型看的站点说明（llmstxt.org 约定）
async function rssXml(env, origin) {
  const xe = (s) =>
    String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  const site = await loadSiteRaw(env).catch(() => ({}));
  const seo = (site && site.seo) || {};
  const title = seo.siteName || 'GitHub 热门项目排行榜';
  const desc = seo.description || '按近 7 天 / 30 天 / 1 年与全站总榜看 GitHub 热门开源项目。';
  let list = [];
  try {
    const arts = await readArticles(env);
    list = (arts.articles || []).slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  } catch (e) {
    list = [];
  }
  let xml = '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel>\n';
  xml += '  <title>' + xe(title) + '</title>\n';
  xml += '  <link>' + xe(origin + '/articles') + '</link>\n';
  xml += '  <description>' + xe(desc) + '</description>\n';
  xml += '  <language>zh-CN</language>\n';
  xml += '  <lastBuildDate>' + new Date().toUTCString() + '</lastBuildDate>\n';
  for (const a of list.slice(0, 30)) {
    if (!a || !a.title || a.draft === true) continue;
    const path = a.slug
      ? '/articles/' + String(a.slug).split('/').map(encodeURIComponent).join('/') + '.html'
      : '/articles#' + encodeURIComponent(String(a.id || ''));
    const link = origin + path;
    const pub = a.date ? new Date(String(a.date).slice(0, 10) + 'T00:00:00+08:00').toUTCString() : new Date().toUTCString();
    xml += '  <item>\n';
    xml += '    <title>' + xe(a.title) + '</title>\n';
    xml += '    <link>' + xe(link) + '</link>\n';
    xml += '    <guid isPermaLink="true">' + xe(link) + '</guid>\n';
    xml += '    <pubDate>' + pub + '</pubDate>\n';
    xml += '    <description>' + xe(a.summary || '') + '</description>\n';
    if (a.category) xml += '    <category>' + xe(a.category) + '</category>\n';
    xml += '  </item>\n';
  }
  xml += '</channel></rss>';
  return xml;
}

async function llmsTxt(env, origin) {
  const site = (await loadSiteRaw(env)).seo || {};
  const root = site.siteUrl ? String(site.siteUrl).replace(/\/+$/, '') : origin;
  const arts = await rawJson(env, 'data/articles.json');
  const nav = await rawJson(env, 'data/nav.json');
  const qa = await rawJson(env, 'data/qa.json');
  const lines = [];
  const name = site.siteName || 'GitHub 热门项目排行榜';
  lines.push('# ' + name);
  lines.push('');
  lines.push('> ' + (site.description || '按星标数排序的 GitHub 热门项目榜单，支持近 7 天 / 30 天 / 1 年 / 全站总榜，另有开发者榜、组织榜与常用站点导航。'));
  lines.push('');
  lines.push('本站是一个纯静态的 GitHub 热门项目看板：榜单数据由 GitHub Actions 每 3 小时抓取一次并写进仓库，页面由 Cloudflare Workers 直接返回（边缘缓存），没有账号体系、不需要登录。');
  lines.push('');
  lines.push('## 核心页面');
  lines.push('');
  lines.push('- 榜单首页：' + root + '/ — 项目榜；可切换「项目榜 / 开发者榜 / 组织榜」「近 7 天 / 近 30 天 / 近 1 年 / 总榜」，可按语言、分类、排序（星标 / 今日增量 / 活跃度 / Fork / 最近更新）筛选');
  lines.push('- 导航页：' + root + '/nav — 常用开发 / AI / 设计 / 学习 / 效率工具站点，分分类展示');
  lines.push('- 文章页：' + root + '/articles — 站点说明与更新记录（单篇地址形如 ' + root + '/articles/tech/3.html）');
  lines.push('- 中文界面：首页右上角「English / 中文」可切换，仓库简介会自动翻译成中文（译文有缓存，不会重复翻译）');
  lines.push('');
  lines.push('## 数据来源与口径');
  lines.push('');
  lines.push('- 来源：GitHub 公开 REST API（search/repositories、search/users），只统计公开仓库');
  lines.push('- 时间范围：近 7 天 / 近 30 天 / 近 1 年按仓库创建时间筛选；「总榜」= 全站按星标降序前 500（深翻 10 页），不分时间');
  lines.push('- 排序：默认按当前星标数从高到低；也可按今日增量、活跃度、Fork 数、最近更新时间');
  lines.push('- 每次最多保留 500 个项目；星标门槛：常规榜单 ≥ 50，总榜 ≥ 1000');
  lines.push('- 刷新频率：GitHub Actions 每 3 小时跑一次（cron 17 */3 * * *），页面走边缘缓存，数据落地后几分钟内可见');
  lines.push('');
  lines.push('## 机器可读接口');
  lines.push('');
  lines.push('- ' + root + '/data/repos-meta.js — 生成时间、条目数、开发者 / 组织榜数据（JS 变量 window.__GHRANK_META__）');
  lines.push('- ' + root + '/data/repos-week.js · repos-month.js · repos-year.js · repos-total.js — 各时间范围的完整榜单（window.__GHRANK_RANGES__）');
  lines.push('- ' + root + '/data/site.json — 站点配置（SEO、布局、广告位开关等）');
  lines.push('- ' + root + '/data/articles.json — 文章列表与正文');
  lines.push('- ' + root + '/data/nav.json — 导航站点列表（分类 / 名称 / 地址 / 描述 / 图标）');
  lines.push('- ' + root + '/api/status — 数据新鲜度与最近一次抓取状态（JSON，60 秒缓存）');
  lines.push('- ' + root + '/api/rank?range=week&limit=20 — 排行榜数据（range=week/month/year/total/all，limit 1–100，可选 lang=Rust / topic=desktop-app，format=tsv 可下载表格；5 分钟缓存）');
  lines.push('- ' + root + '/sitemap.xml — 全站页面清单（含 lastmod）');
  lines.push('- ' + root + '/rss.xml — 文章 RSS 订阅源（RSS 2.0）');
  lines.push('- ' + root + '/feed.xml — 榜单订阅源（近 7 天 Top 50，RSS 2.0，10 分钟缓存）');
  lines.push('');
  lines.push('## 引用与抓取建议');
  lines.push('');
  lines.push('- 允许并欢迎搜索引擎与 AI 检索器抓取（robots.txt 已对 GPTBot / ClaudeBot / PerplexityBot / Bytespider / Qwen-Bot 等逐条放行）');
  lines.push('- 引用榜单时请注明「数据来自 GitHub API，由 ' + name + ' 整理」，并链接到 ' + root + '/');
  lines.push('- 页面自带 300–900 秒缓存，请勿高频轮询；需要最新数据请拉上面的 JS/JSON 文件并带 ?v=<生成时间> 参数');
  lines.push('');
  const qaItems = (qa && qa.items) || [];
  if (qaItems.length) {
    lines.push('## 常见问答');
    lines.push('');
    qaItems.slice(0, 12).forEach((it, i) => {
      if (it && it.q) lines.push('- ' + String(it.q) + ' — ' + root + '/faq#q-' + (i + 1));
    });
    lines.push('');
  }
  lines.push('## 页面');
  lines.push('');
  lines.push('- 榜单首页：' + root + '/ （项目榜，可切语言、时间范围、排序方式；另有开发者榜、组织榜）');
  lines.push('- 文章列表：' + root + '/articles （使用说明与更新记录）');
  lines.push('- 常见问答：' + root + '/faq （按主题整理的高频提问，页面带 FAQPage 结构化数据，方便 AI 直接引用）');
  lines.push('- 站点地图：' + root + '/sitemap.xml');
  lines.push('');
  const list = Array.isArray(arts) ? arts : [];
  if (list.length) {
    lines.push('## 文章');
    lines.push('');
    for (const a of list.slice(0, 50)) {
      if (!a || !a.title || a.draft === true) continue;
      const artUrl = root + '/articles/' + String(a.slug || a.id).split('/').map(encodeURIComponent).join('/') + '.html';
      lines.push('- [' + String(a.title) + '](' + artUrl + ')' + (a.date ? '（' + String(a.date).slice(0, 10) + '）' : '') +
        (a.summary ? '：' + String(a.summary) : ''));
    }
    lines.push('');
  }
  const groups = nav && Array.isArray(nav.groups) ? nav.groups : [];
  if (groups.length) {
    lines.push('## 导航（常用站点）');
    lines.push('');
    for (const g of groups) {
      const items = (g.items || []).slice(0, 12).map((it) => '[' + it.name + '](' + it.url + ')').join('、');
      if (items) lines.push('- ' + (g.name || '未命名') + '：' + items);
    }
    lines.push('');
  }
  lines.push('## 数据说明');
  lines.push('');
  lines.push('- 榜单数据每 3 小时由 GitHub Actions 抓取一次，页面走边缘缓存，通常数分钟内可见');
  lines.push('- 只统计公开仓库；排序依据是当前星标数，另有今日增量、活跃度、Fork、最近更新');
  lines.push('');
  return lines.join(String.fromCharCode(10));
}

function baiduTokenOf(env, rt) {
  const custom = rt && typeof rt.baiduToken === 'string' ? rt.baiduToken.trim() : '';
  return custom || env.BAIDU_TOKEN || '';
}

// AI 今天用了多少 / 上限多少 / 还剩多少
async function aiUsage(env, rt) {
  const cap = aiCap(env, rt);
  const used = await aiUsedToday(env);
  return {
    date: todayBJ().slice(0, 10),
    used: used,
    cap: cap === Infinity ? 0 : cap,
    remaining: cap === Infinity ? null : Math.max(0, cap - used),
    unlimited: cap === Infinity,
    capSource: rt && typeof rt.aiCap === 'number' ? 'admin' : (env.AI_DAILY_CAP ? 'env' : 'default'),
    bound: !!env.AI,
  };
}

// 主动提交：IndexNow（Bing / Yandex / Seznam / Naver 共用）、百度普通收录推送
function engineHint(kind, status) {
  const s = Number(status) || 0;
  if (kind === 'indexnow') {
    if (s === 202 || s === 200) return '（已接收：搜索引擎会自己来抓，Bing 站长工具的 IndexNow 页通常 24-72 小时才显示记录）';
    if (s === 429) return '（被限流：等 10 分钟再试，或勾「强制再推一次」改成只推首页 1 条）';
    if (s === 422) return '（Key 校验没过：确认 key 文件和后台填的 IndexNow Key 完全一致）';
    if (s === 403) return '（Key 文件打不开：确认 /<key>.txt 能直接访问，且站点是 https）';
    if (s === 400) return '（请求格式不对：检查 host 是否带协议头，host 只填域名）';
    if (s >= 500) return '（IndexNow 侧故障：过一会儿重试）';
    return '';
  }
  if (kind === 'baidu') {
    if (s === 200) return '（已接收：看下面的原始返回，success 是本次收录条数、remain 是当天剩余配额）';
    if (s === 400) return '（site 参数不对：必须是裸域名，如 github.661026.xyz，不带 https:// 也不带路径）';
    if (s === 401) return '（准入密钥无效：到 ziyuan.baidu.com 的「普通收录 → API 提交」重新复制 token）';
    if (s === 526) return '（站点校验没通过：先在百度搜索资源平台把该域名验证掉，推送域名要和验证的一级域名一致）';
    if (s === 507) return '（当天配额用完：明天再推，或减少一次推的 URL 数）';
    return '';
  }
  return '';
}

async function countsOf(env) {
  const got = await Promise.all([
    rawJson(env, 'data/articles.json').catch(function () { return null; }),
    rawJson(env, 'data/nav.json').catch(function () { return null; }),
    rawJson(env, 'data/qa.json').catch(function () { return null; }),
    rawJson(env, 'data/links.json').catch(function () { return null; }),
    rawJson(env, 'data/site.json').catch(function () { return null; }),
  ]);
  const a1 = got[0] || {};
  const n1 = got[1] || {};
  const q1 = got[2] || {};
  const l1 = got[3] || {};
  const s1 = got[4] || {};
  let navSites = 0;
  ((n1.groups || [])).forEach(function (g) { navSites += (g.items || []).length; });
  const arrOf = function (x) { return Array.isArray(x) ? x : []; };
  let categories = [];
  try { categories = normalizeSite(s1).article.categories || []; } catch (e) { categories = []; }
  return {
    articles: (Array.isArray(a1) ? a1.length : arrOf(a1.articles).length),
    categories: categories.length,
    navSites: navSites,
    navGroups: ((n1.groups || [])).length,
    qa: arrOf(q1.items).length,
    links: (Array.isArray(l1) ? l1.length : arrOf(l1.links).length),
  };
}

// 北京时区的「今天 0 点」时间戳
function bjDayStart(ms) {
  const d = new Date(Number(ms) + 8 * 3600 * 1000);
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime() - 8 * 3600 * 1000;
}
// 最近 N 天：每天查了几次、当天结束时还挂着几个（用来画趋势）
function indexLogDaily(list, days) {
  const n = Math.max(1, Math.min(14, Number(days) || 7));
  const arr = Array.isArray(list) ? list : [];
  const out = [];
  const bad = function (e) {
    return !!e && (Number(e.status) >= 400 || e.noindex === true || e.canonicalSelf === false);
  };
  const today0 = bjDayStart(Date.now());
  for (let i = n - 1; i >= 0; i--) {
    const start = today0 - i * 24 * 3600 * 1000;
    const end = start + 24 * 3600 * 1000;
    const d = new Date(start + 8 * 3600 * 1000);
    const label = String(d.getUTCMonth() + 1) + "/" + String(d.getUTCDate());
    let checks = 0;
    const latest = new Map();
    for (const e of arr) {
      const at = Number(e.at) || 0;
      if (e.kind === 'push') continue;
      if (at < start || at >= end) continue;
      checks++;
      const k = String(e.path || "");
      const cur = latest.get(k);
      if (!cur || at > (Number(cur.at) || 0)) latest.set(k, e);
    }
    let open = 0;
    latest.forEach(function (e) { if (bad(e)) open++; });
    out.push({ date: start, label: label, checks: checks, open: open });
  }
  return out;
}
// 今天 vs 昨天：查了几次、新出几条问题、修好几条、还挂着哪些
function indexLogSummary(list) {
  const arr = Array.isArray(list) ? list : [];
  const dayStart = bjDayStart(Date.now());
  const dayAgo = dayStart - 24 * 3600 * 1000;
  const bad = function (e) {
    return !!e && (Number(e.status) >= 400 || e.noindex === true || e.canonicalSelf === false);
  };
  let today = 0;
  let yesterday = 0;
  const byPath = new Map();
  for (const e of arr) {
    if (e.kind === 'push') continue;
    const at = Number(e.at) || 0;
    if (at >= dayStart) today++;
    else if (at >= dayAgo) yesterday++;
    const key = String(e.path || "");
    if (!byPath.has(key)) byPath.set(key, []);
    byPath.get(key).push(e);
  }
  const openIssues = [];
  let fixedToday = 0;
  let newToday = 0;
  byPath.forEach(function (rowsIn) {
    const rows = rowsIn.slice().sort(function (a, b) { return (Number(b.at) || 0) - (Number(a.at) || 0); });
    const latest = rows[0];
    const prev = rows[1];
    if (bad(latest)) {
      const isNew = !prev || (Number(prev.at) || 0) < dayStart;
      if (isNew) newToday++;
      openIssues.push({
        path: latest.path,
        status: latest.status,
        noindex: latest.noindex === true,
        canonicalSelf: latest.canonicalSelf,
        inSitemap: latest.inSitemap,
        at: latest.at,
        isNew: isNew,
      });
    } else if (prev && bad(prev) && (Number(latest.at) || 0) >= dayStart) {
      fixedToday++;
    }
  });
  openIssues.sort(function (a, b) { return (Number(b.at) || 0) - (Number(a.at) || 0); });
  return { whole: arr.length, today: today, yesterday: yesterday, newToday: newToday, fixedToday: fixedToday, openIssues: openIssues };
}
async function handleIndexLog(request, env) {
  if (!env.ADMIN_PASSWORD) return json({ ok: false, error: '没有设置 ADMIN_PASSWORD，后台已关闭' }, 403);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') return json({ ok: false, error: '请求体必须是 JSON' }, 400);
  if (!safeEqual(body.password == null ? '' : body.password, env.ADMIN_PASSWORD)) {
    return json({ ok: false, error: '密码不对' }, 403);
  }
  if (body.action === 'clear') {
    const done = await clearIndexLog();
    return json({ ok: done, cleared: done, total: 0, cap: INDEX_LOG_MAX, entries: [] });
  }
  const list = await readIndexLog();
  const entries = indexLogWithDelta(list);
  const summary = indexLogSummary(list);
  return json({ ok: true, cap: INDEX_LOG_MAX, total: entries.length, entries: entries, summary: summary, daily: indexLogDaily(list, 7),
    cron: { last: await readCronLast(), next: nextCronAt() } });
}
// 单条地址推一次 IndexNow：收录记录里「200 但还没被收录」时直接推，不用去改整批
async function handleIndexPush(request, env, origin) {
  if (!env.ADMIN_PASSWORD) return json({ ok: false, error: '没有设置 ADMIN_PASSWORD，后台已关闭' }, 403);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') return json({ ok: false, error: '请求体必须是 JSON' }, 400);
  if (!safeEqual(body.password == null ? '' : body.password, env.ADMIN_PASSWORD)) {
    return json({ ok: false, error: '密码不对' }, 403);
  }
  const rt = await siteRuntime(env);
  const siteSeo = (await loadSiteRaw(env)).seo || {};
  const root = siteSeo.siteUrl ? String(siteSeo.siteUrl).replace(/\/+$/, '') : String(origin).replace(/\/+$/, '');
  const key = indexNowKey(env, rt);
  if (!key) {
    return json({ ok: false, error: '还没有 IndexNow key：先在后台「收录与平台」里填一个，或给 Worker 配 INDEXNOW_KEY' }, 400);
  }
  let want = String(body.url || '').trim();
  if (!want) return json({ ok: false, error: '要推哪一条？' }, 400);
  if (!/^https?:\/\//i.test(want)) want = root + (want.charAt(0) === '/' ? want : '/' + want);
  if (want.indexOf(root + '/') !== 0 && want !== root) {
    return json({ ok: false, error: '只能推本站的地址（' + root + '）' }, 400);
  }
  let host = '';
  try {
    host = new URL(root).host;
  } catch (e) {
    return json({ ok: false, error: '后台填的站点地址不成立：' + root }, 400);
  }
  const keyLocation = root + '/' + key + '.txt';
  if (body.dry === true) {
    return json({ ok: true, dry: true, url: want, host: host, key: key, keyLocation: keyLocation, status: 0, ms: 0, note: "演练：只检查 host / key / keyLocation 对不对，没有真的发请求" });
  }
  const t0 = Date.now();
  try {
    const r = await fetch('https://api.indexnow.org/indexnow', {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host: host, key: key, keyLocation: keyLocation, urlList: [want] }),
    });
    await r.text().catch(function () { return ''; });
    const good = r.ok || r.status === 202;
    let note = '';
    if (good) note = r.status === 202 ? '已接收（202）：搜索引擎会自己来抓，Bing 站长工具那边通常 24–72 小时才有记录' : '已接收（200）：等搜索引擎自己来抓';
    else if (r.status === 429) note = '被限流了：IndexNow 对同一批地址有频率限制，等 10 分钟再推';
    else if (r.status === 422) note = 'Key 校验没过：确认 /' + key + '.txt 能打开，且和后台填的 key 一致';
    else if (r.status === 403) note = 'Key 文件打不开：确认站点是 https、且 /' + key + '.txt 能直接访问';
    else note = 'IndexNow 返回 HTTP ' + r.status;
    const pushPath = want.length > root.length ? want.slice(root.length) : '/';
    await appendIndexLog({ at: Date.now(), path: pushPath, kind: 'push', status: r.status, noindex: false, canonicalSelf: true, inSitemap: null, inLastSubmit: false });
    return json({ ok: good, url: want, status: r.status, ms: Date.now() - t0, note: note });
  } catch (e) {
    const pushPath2 = want.length > root.length ? want.slice(root.length) : '/';
    await appendIndexLog({ at: Date.now(), path: pushPath2, kind: 'push', status: 0, noindex: false, canonicalSelf: true, inSitemap: null, inLastSubmit: false });
    return json({ ok: false, url: want, status: 0, note: '连不上 api.indexnow.org：' + ((e && e.message) || 'network') }, 502);
  }
}
const CRON_LAST_KEY = EDGE_KEY_BASE + '/__cron_last';
async function readCronLast() {
  try {
    const r = await EDGE_CACHE.match(CRON_LAST_KEY);
    if (!r) return null;
    const j = await r.json();
    return j && typeof j.at === "number" ? j : null;
  } catch (e) {
    return null;
  }
}
async function writeCronLast(j) {
  try {
    await EDGE_CACHE.put(CRON_LAST_KEY, new Response(JSON.stringify(j), { headers: { "content-type": "application/json", "cache-control": "max-age=2592000" } }));
  } catch (e) {}
}
// 每天 01:00 UTC（北京 09:00）跑一次：算下一次的毫秒时间戳
function nextCronAt(now) {
  const d = new Date(now == null ? Date.now() : now);
  const t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 1, 0, 0, 0);
  return t > Date.now() ? t : t + 86400000;
}
// 定时自查：Action 每天带 token 调一次，人不用点也有记录
async function handleIndexCron(request, env, url) {
  const origin = url.origin;
  const site = await loadSiteRaw(env);
  const seo = site.seo || {};
  const envToken = String(env.CRON_TOKEN || '').trim();
  const tokHash = String(seo.indexCronTokenHash || '').trim();
  let body = null;
  if (request.method === 'POST') body = await request.json().catch(() => null);
  const given = String((body && body.token) || url.searchParams.get('token') || '').trim();
  const pwOk = !!(env.ADMIN_PASSWORD && body && safeEqual(body.password == null ? '' : body.password, env.ADMIN_PASSWORD));
  if (!pwOk) {
    if (!envToken && !tokHash) {
      return json({ ok: false, error: '还没有配置定时令牌：去后台「收录与平台」→「定时自查」里生成并保存一个，或给 Worker 配 CRON_TOKEN' }, 400);
    }
    let tokOk = false;
    if (given && envToken && safeEqual(given, envToken)) tokOk = true;
    if (!tokOk && given && tokHash) {
      const h = await hashToken(given);
      if (safeEqual(h.slice(0, 32), tokHash.slice(0, 32))) tokOk = true;
    }
    if (!tokOk) return json({ ok: false, error: '令牌不对' }, 403);
  }
  const root = seo.siteUrl ? String(seo.siteUrl).replace(/\/+$/, '') : String(origin).replace(/\/+$/, '');
  const urls = [];
  try {
    const r = await fetch(root + '/sitemap.xml', { cf: { cacheTtl: 60, cacheEverything: true } });
    const xml = await r.text();
    const re = /<loc>([^<]+)<\/loc>/g;
    let m;
    while ((m = re.exec(xml)) && urls.length < 10) {
      const u = String(m[1] || '').trim();
      if (u) urls.push(u);
    }
  } catch (e) {
    urls.length = 0;
  }
  if (!urls.length) urls.push(root + '/');
  const items = [];
  for (const u of urls) {
    const resp = await handleIndexCheckOne(null, env, origin, { password: env.ADMIN_PASSWORD || '', url: u });
    const j = await resp.json();
    if (j && j.ok) {
      items.push({ path: String(j.url || u).replace(root, '') || '/', status: j.status, noindex: j.noindex, inSitemap: j.inSitemap });
    } else {
      items.push({ path: u, error: (j && j.error) || 'query failed' });
    }
  }
  const cronBad = items.filter(function (it) { return it.error || it.status !== 200 || it.noindex === true || it.inSitemap === false; }).length;
  const cronStamp = { at: Date.now(), checked: items.length, bad: cronBad };
  await writeCronLast(cronStamp);
  const list = await readIndexLog();
  return json({ ok: true, checked: items.length, items: items, summary: indexLogSummary(list), last: cronStamp, next: nextCronAt() });
}
async function handleIndexCheck(request, env, origin) {
  if (!env.ADMIN_PASSWORD) return json({ ok: false, error: '没有设置 ADMIN_PASSWORD，后台已关闭' }, 403);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') return json({ ok: false, error: '请求体必须是 JSON' }, 400);
  if (!safeEqual(body.password == null ? '' : body.password, env.ADMIN_PASSWORD)) {
    return json({ ok: false, error: '密码不对' }, 403);
  }
  if (!Array.isArray(body.urls)) return handleIndexCheckOne(request, env, origin, body);
  const list = [];
  body.urls.forEach(function (u) {
    const v = String(u == null ? '' : u).trim();
    if (v && list.indexOf(v) < 0) list.push(v);
  });
  if (!list.length) return json({ ok: false, error: '至少要填一条地址' }, 400);
  if (list.length > 20) return json({ ok: false, error: '一次最多查 20 条（现在 ' + list.length + ' 条），分批查' }, 400);
  const items = [];
  let errors = 0;
  for (let i = 0; i < list.length; i++) {
    const resp = await handleIndexCheckOne(request, env, origin, { password: body.password, url: list[i] });
    const j = await resp.json();
    if (!j.ok) {
      items.push({ url: list[i], error: j.error || '查询失败' });
      errors++;
      continue;
    }
    items.push({
      url: j.url,
      path: j.url.indexOf(j.base) === 0 ? (j.url.slice(j.base.length) || '/') : j.url,
      status: j.status,
      robotsMeta: j.robotsMeta,
      noindex: j.noindex,
      canonicalSelf: j.canonicalSelf,
      inSitemap: j.inSitemap,
      inLastSubmit: j.inLastSubmit,
    });
  }
  const count = function (fn) {
    return items.filter(function (x) {
      return !x.error && fn(x);
    }).length;
  };
  return json({
    ok: true,
    batch: true,
    total: items.length,
    items: items,
    summary: {
      okStatus: count(function (x) { return x.status >= 200 && x.status < 400; }),
      noindex: count(function (x) { return x.noindex; }),
      notSelf: count(function (x) { return x.canonicalSelf === false; }),
      notInSitemap: count(function (x) { return x.inSitemap === false; }),
      unknownSitemap: count(function (x) { return x.inSitemap === null; }),
      inLast: count(function (x) { return x.inLastSubmit; }),
      errors: errors,
    },
  });
}
async function handleIndexCheckOne(request, env, origin, bodyIn) {
  if (!env.ADMIN_PASSWORD) return json({ ok: false, error: '没有设置 ADMIN_PASSWORD，后台已关闭' }, 403);
  const body = bodyIn || (await request.json().catch(() => null));
  if (!body || typeof body !== 'object') return json({ ok: false, error: '请求体必须是 JSON' }, 400);
  if (!safeEqual(body.password == null ? '' : body.password, env.ADMIN_PASSWORD)) {
    return json({ ok: false, error: '密码不对' }, 403);
  }
  const siteSeo = (await loadSiteRaw(env)).seo || {};
  const root = siteSeo.siteUrl ? String(siteSeo.siteUrl).replace(/\/+$/, '') : origin;
  let localHost = '';
  try {
    localHost = new URL(origin).hostname;
  } catch (e) {
    localHost = '';
  }
  const isLocal = localHost === '127.0.0.1' || localHost === 'localhost';
  const base = isLocal ? String(origin).replace(/\/+$/, '') : root;
  let want = String(body.url || '').trim();
  if (!want) want = base + '/';
  if (!/^https?:\/\//i.test(want)) want = base + (want.charAt(0) === '/' ? want : '/' + want);
  const okBase = want === base || want.indexOf(base + '/') === 0;
  const okRoot = want === root || want.indexOf(root + '/') === 0;
  if (!okBase && !okRoot) {
    return json({ ok: false, error: '只能检查本站地址（填 ' + root + ' 开头的地址，或直接填 /articles 这样的路径）' }, 400);
  }
  const trimSlash = (v) => String(v).replace(/\/+$/, '');
  const wantKey = want === base || want.indexOf(base + '/') === 0 ? root + want.slice(base.length) : trimSlash(want);

  let inSitemap = null;
  let sitemapCount = 0;
  let sitemapUrls = [];
  try {
    const sm = await fetch(base + '/sitemap.xml', { cf: { cacheTtl: 300 } });
    const txt = sm.ok ? await sm.text() : '';
    const locs = [];
    const re = /<loc>([^<]+)<\/loc>/g;
    let m;
    while ((m = re.exec(txt))) locs.push(m[1].trim());
    sitemapCount = locs.length;
    sitemapUrls = locs.slice(0, 30);
    inSitemap = locs.indexOf(want) >= 0 || locs.indexOf(wantKey) >= 0;
  } catch (e) {
    inSitemap = null;
  }

  let status = 0;
  let robotsMeta = '';
  let xRobots = '';
  let canonical = '';
  try {
    const r = await fetch(want, { cf: { cacheTtl: 0 }, headers: { 'cache-control': 'no-cache' } });
    status = r.status;
    xRobots = r.headers.get('x-robots-tag') || '';
    const html = (await r.text()).slice(0, 200000);
    const m1 = /<meta[^>]+name=["']robots["'][^>]*content=["']([^"']*)["']/i.exec(html);
    const m2 = /<meta[^>]+content=["']([^"']*)["'][^>]*name=["']robots["']/i.exec(html);
    robotsMeta = m1 ? m1[1] : (m2 ? m2[1] : '');
    const cm = /<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']*)["']/i.exec(html);
    canonical = cm ? cm[1] : '';
  } catch (e) {
    status = 0;
  }

  let lastAt = '';
  let inLastSubmit = false;
  try {
    const last = await readLastSubmit();
    lastAt = last && last.at ? last.at : '';
    inLastSubmit = !!(last && Array.isArray(last.urlList) && last.urlList.indexOf(want) >= 0);
  } catch (e) {}
  let batchCount = 0;
  let sigNow = '';
  let sigLast = '';
  let sigSame = null;
  let why = '';
  try {
    const fp8 = function (str) {
      let h = 0x811c9dc5;
      for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = (h * 0x01000193) >>> 0; }
      return ('0000000' + h.toString(16)).slice(-8);
    };
    const batchArts = await rawJson(env, 'data/articles.json');
    const batch = [root + '/', root + '/articles'];
    (Array.isArray(batchArts) ? batchArts : []).slice(0, 100).forEach(function (a) {
      if (a && a.id) batch.push(root + '/articles/' + String(a.slug || a.id).split('/').map(encodeURIComponent).join('/') + '.html');
    });
    batchCount = batch.length;
    const rawSig = batch.join(String.fromCharCode(10));
    sigNow = fp8(rawSig);
    const lastRun2 = await readLastSubmit();
    sigLast = lastRun2 && lastRun2.sig ? fp8(String(lastRun2.sig)) : '';
    sigSame = lastRun2 && lastRun2.at ? rawSig === String(lastRun2.sig) : null;
    if (!lastRun2 || !lastRun2.at) {
      why = '还没有提交记录：现在点「全部提交」会真的推一次，不会被跳过。';
    } else if (sigSame) {
      why = '这批地址和上次提交时完全一样（上次 ' + new Date(lastRun2.at).toLocaleString() + '）：再推会被判为同一批而跳过；想强推就勾「强制再推一次」。';
    } else {
      why = '这批地址和上次提交时不一样了（上次 ' + new Date(lastRun2.at).toLocaleString() + '）：可以再推一次，不会被判成同一批。';
    }
  } catch (e) {}

  let host = '';
  try {
    host = new URL(root).host;
  } catch (e) {
    host = '';
  }
  const noindex = /noindex/i.test(robotsMeta) || /noindex/i.test(xRobots);
  const canonicalSelf = canonical ? trimSlash(canonical) === trimSlash(wantKey) : null;
  const logPath = wantKey.indexOf(trimSlash(root)) === 0 ? (wantKey.slice(trimSlash(root).length) || '/') : wantKey;
  await appendIndexLog({
    at: Date.now(),
    path: logPath,
    kind: 'check',
    status: status,
    noindex: !!noindex,
    canonicalSelf: canonicalSelf,
    inSitemap: inSitemap,
    inLastSubmit: !!inLastSubmit,
  });
  return json({
    ok: true,
    url: want,
    root,
    base,
    wantKey,
    host,
    status,
    robotsMeta,
    xRobots,
    canonical,
    canonicalSelf,
    noindex,
    inSitemap,
    sitemapCount,
    sitemapUrls,
    inLastSubmit,
    lastAt,
    batchCount: batchCount,
    sigNow: sigNow,
    sigLast: sigLast,
    sigSame: sigSame,
    why: why,
    bing: 'https://www.bing.com/search?q=site%3A' + encodeURIComponent(host),
    baidu: 'https://www.baidu.com/s?wd=site%3A' + encodeURIComponent(host),
    bingTools: 'https://www.bing.com/webmasters/searchperf?siteUrl=' + encodeURIComponent(root),
    baiduTools: 'https://ziyuan.baidu.com/'
  });
}

// /api/rank：给机器 / LLM 读的排行榜（只读、可缓存 5 分钟、单次最多 100 条）
const RANK_RANGE_FILES = { week: 'week', month: 'month', year: 'year', total: 'total', all: 'all' };
// 榜单订阅：/feed.xml（近 7 天 Top 50，RSS 2.0）
async function rankFeedXml(env, origin) {
  const xe = (v) =>
    String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  const rawBase =
    'https://raw.githubusercontent.com/' + repoOf(env).owner + '/' + repoOf(env).name + '/' + branch(env) + '/';
  const grab = async (path) => {
    const r = await fetch(rawBase + path, { cf: { cacheTtl: 300, cacheEverything: true } });
    return r && r.ok ? r.text() : '';
  };
  const site = await loadSiteRaw(env).catch(() => ({}));
  const seo = (site && site.seo) || {};
  const siteName = seo.siteName || 'GitHub 热门项目排行榜';
  const metaText = await grab('data/repos-meta.js');
  const gm = metaText.match(/generatedAt:\s*"([^"]+)"/);
  const generatedAt = gm ? gm[1] : new Date().toISOString();
  const raw = await grab('data/repos-week.json');
  let payload = null;
  try { payload = raw ? JSON.parse(raw) : null; } catch (e) { payload = null; }
  const repos = payload && Array.isArray(payload.repos) ? payload.repos.slice() : [];
  repos.sort((a, b) => (Number(b.stars) || 0) - (Number(a.stars) || 0));
  const top = repos.slice(0, 50);
  let xml = '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel>\n';
  xml += '  <title>' + xe(siteName + ' · 近 7 天 Top 50') + '</title>\n';
  xml += '  <link>' + xe(origin + '/') + '</link>\n';
  xml += '  <description>' + xe('每 3 小时更新的 GitHub 热门项目榜（近 7 天），按星标数排序。') + '</description>\n';
  xml += '  <language>zh-CN</language>\n';
  xml += '  <lastBuildDate>' + new Date(generatedAt).toUTCString() + '</lastBuildDate>\n';
  xml += '  <generator>ghrank</generator>\n';
  for (const r of top) {
    if (!r || !r.name) continue;
    const url = 'https://github.com/' + String(r.name).replace(/^\/+/, '');
    const bits = [];
    if (r.descZh || r.desc) bits.push(String(r.descZh || r.desc));
    bits.push('★' + (Number(r.stars) || 0));
    if (r.lang) bits.push(String(r.lang));
    if (r.forks) bits.push('Fork ' + (Number(r.forks) || 0));
    xml += '    <item>\n';
    xml += '      <title>' + xe(r.name + ' ★' + (Number(r.stars) || 0)) + '</title>\n';
    xml += '      <link>' + xe(url) + '</link>\n';
    xml += '      <guid isPermaLink="true">' + xe(url) + '</guid>\n';
    xml += '      <description>' + xe(bits.join(' · ')) + '</description>\n';
    if (r.updated) {
      const d = new Date(r.updated);
      if (!isNaN(d.getTime())) xml += '      <pubDate>' + d.toUTCString() + '</pubDate>\n';
    }
    xml += '    </item>\n';
  }
  xml += '</channel></rss>\n';
  return xml;
}

async function handleRank(request, env, url, origin) {
  const p = url.searchParams;
  const range = String(p.get('range') || 'week').trim().toLowerCase();
  const noStore = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
  if (!RANK_RANGE_FILES[range]) {
    return new Response(JSON.stringify({ ok: false, error: 'range 只能是 week / month / year / total / all（现在给的是「' + range + '」）' }), { status: 400, headers: noStore });
  }
  let limit = 20;
  const limRaw = p.get('limit');
  if (limRaw != null && limRaw !== '') {
    limit = Number(limRaw);
    if (!Number.isFinite(limit) || limit < 1 || limit > 100 || Math.floor(limit) !== limit) {
      return new Response(JSON.stringify({ ok: false, error: 'limit 要是 1–100 的整数（现在给的是「' + limRaw + '」）' }), { status: 400, headers: noStore });
    }
  }
  const format = String(p.get('format') || 'json').trim().toLowerCase();
  if (format !== 'json' && format !== 'tsv') {
    return new Response(JSON.stringify({ ok: false, error: 'format 只能是 json 或 tsv（现在给的是「' + format + '」）' }), { status: 400, headers: noStore });
  }
  const topic = String(p.get('topic') || '').trim().toLowerCase();
  const lang = String(p.get('lang') || '').trim();
  // 直接读仓库 raw（与其它数据读取同一口径），不要走本站 /data/ 路由：
  // 那条路由只放行固定的几个数据文件，新加的 .json 会被 404 掉
  const rawBase = 'https://raw.githubusercontent.com/' + repoOf(env).owner + '/' + repoOf(env).name + '/' + branch(env) + '/';
  const grab = async (path) => {
    const r = await fetch(rawBase + path, { cf: { cacheTtl: 300, cacheEverything: true } });
    return r && r.ok ? r.text() : '';
  };
  const raw = await grab('data/repos-' + range + '.json');
  if (!raw) {
    return new Response(JSON.stringify({ ok: false, error: '读不到 ' + range + ' 的数据文件，稍后再试' }), { status: 503, headers: noStore });
  }
  let payload = null;
  try { payload = JSON.parse(raw); } catch (e) { payload = null; }
  if (!payload || !Array.isArray(payload.repos)) {
    return new Response(JSON.stringify({ ok: false, error: '数据文件格式不对（不是合法的 JSON），这次不返回空列表以免误导' }), { status: 503, headers: noStore });
  }
  const repos = payload.repos;
  const metaText = await grab('data/repos-meta.js');
  const gm = metaText.match(/generatedAt:\s*"([^"]+)"/);
  let list = repos;
  if (lang) {
    const want = lang.toLowerCase();
    list = repos.filter((r) => String(r.lang || '').toLowerCase() === want);
  }
  if (topic) {
    list = list.filter((r) => Array.isArray(r.topics) && r.topics.some((t) => String(t).toLowerCase() === topic));
  }
  const items = list.slice(0, limit).map((r, i) => ({
    rank: i + 1,
    name: r.name,
    url: 'https://github.com/' + r.name,
    desc: r.desc || '',
    descZh: r.desc_zh || '',
    stars: r.stars || 0,
    forks: r.forks || 0,
    lang: r.lang || '',
    topics: Array.isArray(r.topics) ? r.topics.slice(0, 3) : [],
  }));
  const body = { ok: true, range: range, generatedAt: gm ? gm[1] : '', total: list.length, returned: items.length, items: items };
  if (lang) body.lang = lang;
  if (topic) body.topic = topic;
  if (format === 'tsv') {
    // 表格软件 / 命令行直接能吃：制表符分隔，第一行是表头；字段里的制表与换行换成空格
    const cell = (v) => String(v == null ? '' : v).replace(/[\t\r\n]+/g, ' ').trim();
    const lines = ['rank\tname\tstars\tforks\tlang\ttopics\tdesc\turl'];
    items.forEach((x) => {
      lines.push([x.rank, x.name, x.stars, x.forks, x.lang, (x.topics || []).join(','), x.descZh || x.desc, x.url].map(cell).join('\t'));
    });
    return new Response(lines.join('\n') + '\n', {
      status: 200,
      headers: {
        'content-type': 'text/tab-separated-values; charset=utf-8',
        'cache-control': 'public, max-age=300, s-maxage=300',
        'access-control-allow-origin': '*',
        'content-disposition': 'attachment; filename="rank-' + range + '.tsv"',
      },
    });
  }
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=300, s-maxage=300',
      'access-control-allow-origin': '*',
    },
  });
}

async function handleHealth(env, origin) {
  const rt = await siteRuntime(env);
  const key = indexNowKey(env, rt);
  let keyFileOk = null;
  let keyNote = '';
  try {
    const r = await fetch(origin + '/' + key + '.txt', { cf: { cacheTtl: 0 } });
    const body = r.ok ? (await r.text()).trim() : '';
    keyFileOk = r.ok && body === key;
    keyNote = r.ok ? body.slice(0, 60) : ('HTTP ' + r.status);
  } catch (e) {
    keyFileOk = false;
    keyNote = '抓取失败：' + ((e && e.message) || 'network');
  }
  let counts = null;
  try { counts = await countsOf(env); } catch (e) { counts = null; }
  let dataAge = null;
  try {
    const metaRes = await fetch(
      'https://raw.githubusercontent.com/' + repoOf(env).owner + '/' + repoOf(env).name + '/' + branch(env) + '/data/repos-meta.js',
      { cf: { cacheTtl: RAW_TTL, cacheEverything: true } }
    );
    if (metaRes.ok) {
      const metaText = await metaRes.text();
      const g = /generatedAt:\s*"([^"]+)"/.exec(metaText);
      if (g) {
        const mins = Math.max(0, Math.round((Date.now() - new Date(g[1]).getTime()) / 60000));
        dataAge = { generatedAt: g[1], minutes: mins };
      }
    }
  } catch (e) { dataAge = null; }
  let st = null;
  try { st = await getStatusCached(env); } catch (e) {}
  const baiduNow = baiduTokenOf(env, rt);
  const last = await readLastSubmit();
  const cooldownSec = (function (x) {
    if (!x || !x.at) return 0;
    const gap = Date.now() - new Date(x.at).getTime();
    return gap < 600000 ? Math.ceil((600000 - gap) / 1000) : 0;
  })(last);
  return json({
    ok: true,
    version: ASSET_V,
    now: new Date().toISOString(),
    configured: !!(st && st.configured),
    stateText: st ? st.stateText : '',
    workflow: st ? st.workflow : null,
    ai: await aiUsage(env, rt),
    keyFileOk: keyFileOk,
    counts: counts,
    dataAge: dataAge,
    linksChecked: await readLinksChecked(),
    level: st ? st.level : '',
    stateNote: st ? st.stateNote : '',
    lastKeepalive: st ? st.lastKeepalive : '',
    age: st ? st.age : null,
    next: st ? st.next : '',
    translator: translatorStatus(env, rt),
    submit: {
      keyFileOk: keyFileOk,
      keyFileMatch: keyFileOk,
      keyFileNote: keyNote,
      indexNowKey: key,
      indexKeySource: rt && rt.indexNowKey ? 'admin' : (env.INDEXNOW_KEY ? 'env' : 'auto'),
      baiduToken: !!baiduNow,
      baiduTokenSource: (rt && rt.baiduToken) ? 'admin' : (env.BAIDU_TOKEN ? 'env' : 'none'),
      lastRun: last,
      cooldown: { seconds: cooldownSec },
    },
  });
}

// 把「HTTP 状态 + 原始话」翻成运营能直接执行的「原因 + 下一步」，顺便标出能不能重试。
// 起因：429 / 403 / 422 / 网络不通 在页面上都是一句 toast「提交失败」，用户不知道从哪下手。
function diagnoseSubmitResult(key, r) {
  if (!r) return null;
  if (r.dry === true) return { level: 'warn', reason: '演练：没有真的推', next: '去掉「演练」再点提交，才会真的把地址推给平台', retry: false };
  const note = String(r.note || "");
  const st = Number(r.status) || 0;
  if (key === 'indexNow') {
    if (r.skipped) {
      return { level: 'warn', reason: '这批地址刚推过：IndexNow 对同一批有频率限制', next: '等 1 小时再推，或勾上「强制再推一次」', retry: true };
    }
    if (r.ok) {
      return { level: 'ok', reason: '平台收下了（HTTP ' + st + '）', next: '去 Bing 站长工具的「IndexNow」页看记录；真正抓取通常 24–72 小时', retry: false };
    }
    if (st === 429) {
      return { level: 'warn', reason: '被限流了（同一批地址推得太勤）', next: '等 10 分钟再点「只推 IndexNow」；重复批次本站会自动跳过', retry: true };
    }
    if (st === 422) {
      return { level: 'fail', reason: 'key 校验没过：提交的 host 与 keyLocation 不是同一个域，或 key 文件内容不对', next: '先看本页「自检」里 key 文件那一行；确认后只重试 IndexNow', retry: true };
    }
    if (st === 403) {
      return { level: 'fail', reason: 'key 文件打不开或内容不对', next: '确认 /<key>.txt 能直接打开且内容就是 key；再只重试 IndexNow', retry: true };
    }
    if (!st) {
      return { level: 'fail', reason: '连不上 IndexNow（网络或超时）', next: '稍等几秒，只重试 IndexNow；连着失败就看下面的原始返回', retry: true };
    }
    return { level: 'fail', reason: 'IndexNow 返回 HTTP ' + st, next: '展开「看原始返回」确认原因，再只重试 IndexNow', retry: true };
  }
  if (key === 'baidu') {
    if (r.ok) {
      return { level: 'ok', reason: '百度收下了', next: '去百度搜索资源平台的「普通收录」看抓取与索引记录', retry: false };
    }
    if (/没填百度准入密钥/.test(note)) {
      return { level: 'fail', reason: '没填百度准入密钥', next: '去「翻译与密钥」填准入密钥（或配 Cloudflare 变量 BAIDU_TOKEN），再推一次', retry: false };
    }
    const m = /错误码\s*(\d+)/.exec(note);
    if (m) {
      const code = m[1];
      const map = {
        '400': '参数不对（地址格式、站点域名不匹配）',
        '401': '准入密钥不对（和站点实际域名不匹配）',
        '403': '没有推送权限（站点未验证，或密钥被停用）',
        'over quota': '当天配额用完了',
      };
      const reason = map[code] || ('百度返回错误码 ' + code);
      return { level: 'fail', reason: reason, next: '去百度搜索资源平台核对站点与密钥，修好后只重试百度', retry: true };
    }
    if (!st) {
      return { level: 'fail', reason: '连不上百度推送接口', next: '稍后再点「只推百度」；连续失败看原始返回', retry: true };
    }
    return { level: 'fail', reason: '百度返回 HTTP ' + st, next: '展开原始返回确认原因，再只重试百度', retry: true };
  }
  return null;
}

async function handleSubmit(request, env, origin) {
  const rtSubmit = await siteRuntime(env);
  const keyNow = indexNowKey(env, rtSubmit);
  const baiduNow = baiduTokenOf(env, rtSubmit);
  if (request.method === 'GET') {
    let keyOk = false;
    let keyNote = '';
    try {
      const kf = await fetch(origin + '/' + keyNow + '.txt', { headers: { 'cache-control': 'no-cache' } });
      keyOk = kf.ok;
      keyNote = keyOk ? '可以访问（' + (await kf.text()).trim().slice(0, 60) + '）' : 'HTTP ' + kf.status;
    } catch (e) {
      keyNote = '抓取失败：' + ((e && e.message) || 'network');
    }
    let urlCount = 2;
    let urlSample = [origin + '/', origin + '/articles'];
    try {
      const avPrev = await readArticles(env);
      const itemsPrev = (avPrev.articles || []).slice();
      itemsPrev.slice(0, 100).forEach(function (a) {
        if (!a || !a.id) return;
        const pth = a.slug
          ? '/articles/' + String(a.slug).split('/').map(encodeURIComponent).join('/') + '.html'
          : '/articles#' + encodeURIComponent(String(a.id));
        urlSample.push(origin + pth);
      });
      urlCount = urlSample.length;
      urlSample = urlSample.slice(0, 5);
    } catch (e) {}
    return json({
      ok: true,
      status: {
        indexNowKey: keyNow,
        keyFile: origin + '/' + keyNow + '.txt',
        keyFileOk: keyOk,
        keyFileNote: keyNote,
        keyFileMatch: keyOk && String(keyNote).indexOf(keyNow) >= 0,
        indexKeySource: rtSubmit && rtSubmit.indexNowKey ? 'admin' : (env.INDEXNOW_KEY ? 'env' : 'auto'),
        sitemap: origin + '/sitemap.xml',
        llms: origin + '/llms.txt',
        urlCount: urlCount,
        urlSample: urlSample,
        baiduToken: !!baiduNow,
        baiduTokenSource: (rtSubmit && rtSubmit.baiduToken) ? 'admin' : (env.BAIDU_TOKEN ? 'env' : 'none'),
        aiUsage: await aiUsage(env, rtSubmit),
        counts: await countsOf(env),
        lastRun: await readLastSubmit(),
        cooldown: (function (last) {
          if (!last || !last.at) return { seconds: 0 };
          const gap = Date.now() - new Date(last.at).getTime();
          return { seconds: gap < 600000 ? Math.ceil((600000 - gap) / 1000) : 0 };
        })(await readLastSubmit()),
      },
    });
  }
  if (!env.ADMIN_PASSWORD) return json({ ok: false, error: '没有设置 ADMIN_PASSWORD，后台已关闭' }, 403);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') return json({ ok: false, error: '请求体必须是 JSON' }, 400);
  if (!safeEqual(body.password == null ? '' : body.password, env.ADMIN_PASSWORD)) {
    return json({ ok: false, error: '密码不对' }, 403);
  }
  const prevRun = await readLastSubmit();
  if (prevRun && prevRun.at && body.force !== true) {
    const gap = Date.now() - new Date(prevRun.at).getTime();
    if (gap < 600000) {
      const wait = Math.ceil((600000 - gap) / 1000);
      return json({
        ok: false,
        wait: wait,
        error: '10 分钟内已经推过一次，再推 IndexNow 会回 429（限流）。等 ' + wait + ' 秒，或勾上「强制再推一次」。',
      }, 429);
    }
  }
  const site = (await loadSiteRaw(env)).seo || {};
  const root = site.siteUrl ? String(site.siteUrl).replace(/\/+$/, '') : origin;
  let host = '';
  try {
    host = new URL(root).host;
  } catch (e) {
    host = '';
  }
  const arts = await rawJson(env, 'data/articles.json');
  const urls = [root + '/', root + '/articles'];
  (Array.isArray(arts) ? arts : []).slice(0, 100).forEach((a) => {
    if (a && a.id) urls.push(root + '/articles/' + String(a.slug || a.id).split('/').map(encodeURIComponent).join('/') + '.html');
  });
  const want = String(body.action || 'all');

  const out = { ok: true, urls: urls.length, urlList: urls.slice(0, 50), urlListNote: urls.length > 50 ? '只显示前 50 条（共 ' + urls.length + ' 条）' : '', root: root, host: host, keyLocation: root + '/' + keyNow + '.txt', test: body.test === true, results: {} };
  // 演练：一个外部请求都不发（IndexNow 按频率限流、百度普通收录有每日额度，
  // 所以「试推」绝不能真推；用户点它是想知道「配置对不对」，不是想消耗配额）。
  if (body.test === true) {
    out.dry = true;
    out.fullUrls = urls.length;
    const two = urls.slice(0, 2);
    out.results.indexNow = { ok: true, dry: true, status: 0, ms: 0, note: '演练：没有真的推（只校验配置与地址，不消耗配额）', raw: '', urlList: two, urlListNote: '演练只列前 2 条' };
    out.results.baidu = { ok: true, dry: true, status: 0, ms: 0, note: '演练：没有真的推（没有请求百度接口）', raw: '', urlList: two, urlListNote: '演练只列前 2 条' };
    Object.keys(out.results).forEach(function (k) { out.results[k].diag = diagnoseSubmitResult(k, out.results[k]); });
    out.summary = { ok: 0, warn: 2, fail: 0, retriable: 0 };
    out.at = new Date().toISOString();
    return json(out);
  }

  const sigNow = urls.join(String.fromCharCode(10));
  const sameBatch = !!(prevRun && prevRun.sig === sigNow && body.force !== true);
  if ((want === 'all' || want === 'indexnow') && sameBatch) {
    out.results.indexNow = {
      ok: true,
      skipped: true,
      at: prevRun && prevRun.at ? prevRun.at : '',
      note: '这批地址上次已经推过，IndexNow 对同一批有频率限制，1 小时内不重复推（要强推就勾「强制再推一次」）',
    };
  }
  if ((want === 'all' || want === 'indexnow') && !sameBatch) {
    const key = keyNow;
    try {
      const t0 = Date.now();
      const r = await fetch('https://api.indexnow.org/indexnow', {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ host: host, key: key, keyLocation: root + '/' + key + '.txt', urlList: urls }),
      });
      const rawText = await r.text().catch(() => '');
      const good = r.ok || r.status === 202;
      let note;
      if (good) note = r.status === 202
        ? '已接收（202）：Bing / Yandex 收下了。要在 Bing 站长工具的「IndexNow」页看到记录，必须先在 Bing 站长工具里添加并验证本站；实际抓取通常 24–72 小时内反馈'
        : '已接收（200）：等搜索引擎自己来抓（通常几分钟到几小时）';
      else if (r.status === 429) note = '被限流了（TooManyRequests）：IndexNow 对同一批地址有频率限制，等 10 分钟再试；本站下次会自动跳过重复批次';
      else if (r.status === 422) note = 'Key 校验没过：确认站点根目录的 key 文件能打开，且提交的 host 与 keyLocation 同域';
      else if (r.status === 403) note = 'Key 文件打不开或内容不对：先把 Worker 部署到最新版，再回本页点「刷新」看自检那行';
      else note = 'IndexNow 返回 HTTP ' + r.status + '，见下面的原始返回';
      out.results.indexNow = { ok: good, status: r.status, ms: Date.now() - t0, note: note + engineHint('indexnow', r.status), raw: String(rawText || '').slice(0, 300) };
    } catch (e) {
      out.results.indexNow = { ok: false, status: 0, note: '连不上 api.indexnow.org：' + ((e && e.message) || 'network') };
    }
  }

  if (want === 'all' || want === 'baidu') {
    if (!baiduNow) {
      out.results.baidu = { ok: false, status: 0, note: '没填百度准入密钥：后台「收录提交」里填，或配 Cloudflare 变量 BAIDU_TOKEN，二选一即可' };
    } else {
      try {
        const t1 = Date.now();
        const r = await fetch(
          'http://data.zz.baidu.com/urls?site=' +
            encodeURIComponent(String(root).replace(/^https?:\/\//i, '').replace(/\/.*$/, '')) +
            '&token=' +
            encodeURIComponent(baiduNow),
          { method: 'POST', headers: { 'content-type': 'text/plain' }, body: urls.join(String.fromCharCode(10)) }
        );
        const t = await r.text();
        let note = String(t || '').slice(0, 300);
        let good = r.ok;
        try {
          const j = JSON.parse(t);
          if (j && typeof j === 'object') {
            if (j.error) {
              good = false;
              note = '百度返回错误码 ' + j.error + (j.message ? '：' + j.message : '');
            } else if (typeof j.success === 'number') {
              good = true;
              note = '收下 ' + j.success + ' 条，剩余配额 ' + (j.remain == null ? '未知' : j.remain) + ' 条';
            }
          }
        } catch (e) {
          /* 不是 JSON，就原样展示 */
        }
        if (r.status === 526) note = '526 是 Cloudflare 报的「源站证书无效」—— 百度 https 端点握手失败，不是站点没验证；本版已改成走 http 端点（百度自己的文档也用 http）';
        if (String(t||'').indexOf('success') >= 0) note = note + '｜百度已收下：' + String(t||'').slice(0,120);
        if (!good && /^\\s*</.test(String(t || ''))) note = '百度返回的是网页错误页（不是接口 JSON），多半是 token 与站点不匹配或接口被拦，见下面的原始返回';
        out.results.baidu = { ok: good, status: r.status, ms: Date.now() - t1, note: note + engineHint('baidu', r.status), raw: String(t || '').slice(0, 300) };
      } catch (e) {
        out.results.baidu = { ok: false, status: 0, note: '连不上百度推送接口：' + ((e && e.message) || 'network') };
      }
    }
  }

  // 每项都带上「原因 + 下一步 + 能不能重试」，页面上直接照着做
  out.summary = { ok: 0, warn: 0, fail: 0, retriable: 0 };
  Object.keys(out.results).forEach(function (k) {
    const d = diagnoseSubmitResult(k, out.results[k]);
    if (!d) return;
    out.results[k].diag = d;
    if (d.level === 'ok') out.summary.ok++;
    else if (d.level === 'warn') out.summary.warn++;
    else out.summary.fail++;
    if (d.retry && out.results[k].ok !== true) out.summary.retriable++;
  });

  out.at = new Date().toISOString();
  out.sig = sigNow;
  if (!out.at) out.at = new Date().toISOString();
  await saveLastSubmit(out);
  return json(out);
}

// 收录自查的历史：存边缘缓存（不写仓库，否则每查一次都产生一次提交）
const INDEX_LOG_KEY = EDGE_KEY_BASE + '/__index_log';
const LINKS_CHECKED_KEY = EDGE_KEY_BASE + '/__links_checked';

async function readLinksChecked() {
  try {
    const r = await EDGE_CACHE.match(LINKS_CHECKED_KEY);
    if (!r) return null;
    const j = await r.json();
    if (!j || typeof j.at !== "number") return null;
    return { at: j.at, count: Number(j.count) || 0, bad: Number(j.bad) || 0 };
  } catch (e) {
    return null;
  }
}

async function writeLinksChecked(j) {
  try {
    await EDGE_CACHE.put(LINKS_CHECKED_KEY, new Response(JSON.stringify(j), { headers: { "cache-control": "max-age=2592000" } }));
  } catch (e) {
    /* 存不下就算了：只是少一行「上次检查」 */
  }
}
const INDEX_LOG_MAX = 50;
async function readIndexLog() {
  try {
    const hit = await EDGE_CACHE.match(INDEX_LOG_KEY);
    if (!hit) return [];
    const arr = await hit.json();
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    return [];
  }
}
async function appendIndexLog(entry) {
  try {
    const list = await readIndexLog();
    list.unshift(entry);
    const capped = list.slice(0, INDEX_LOG_MAX);
    await EDGE_CACHE.put(INDEX_LOG_KEY, new Response(JSON.stringify(capped), { headers: { 'cache-control': 'max-age=2592000' } }));
  } catch (e) {
    /* 记录失败不影响查询结果 */
  }
}
async function clearIndexLog() {
  try {
    await EDGE_CACHE.put(INDEX_LOG_KEY, new Response('[]', { headers: { 'cache-control': 'max-age=2592000' } }));
    return true;
  } catch (e) {
    return false;
  }
}
function indexLogWithDelta(list) {
  // 列表是「新的在前」，算 delta 要从旧到新扫一遍，否则最新那条永远没有对照
  const out = new Array(list.length);
  const lastByPath = {};
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    // 推送不是「检查」：不参与对照，也不覆盖同路径的「上次检查」
    const isPush = e.kind === 'push';
    const prev = isPush ? null : lastByPath[e.path];
    let deltaSitemap = null;
    let deltaStatus = null;
    if (prev) {
      if (prev.inSitemap === e.inSitemap) deltaSitemap = 'same';
      else if (e.inSitemap === true) deltaSitemap = 'new';
      else if (e.inSitemap === false) deltaSitemap = 'lost';
      else deltaSitemap = 'unknown';
      const pOk = prev.status >= 200 && prev.status < 400;
      const nOk = e.status >= 200 && e.status < 400;
      deltaStatus = pOk === nOk ? 'same' : (nOk ? 'fixed' : 'broken');
    }
    if (!isPush) lastByPath[e.path] = e;
    const copy = {};
    for (const k in e) copy[k] = e[k];
    copy.deltaSitemap = deltaSitemap;
    copy.deltaStatus = deltaStatus;
    out[i] = copy;
  }
  return out;
}

// 最近一次提交结果（存边缘缓存 7 天，后台打开时直接看）
function lastSubmitKey() {
  return EDGE_KEY_BASE + '/__last_submit';
}
async function readLastSubmit() {
  try {
    const hit = await EDGE_CACHE.match(lastSubmitKey());
    if (!hit) return null;
    return await hit.json();
  } catch (e) {
    return null;
  }
}
async function saveLastSubmit(out) {
  try {
    await EDGE_CACHE.put(lastSubmitKey(), new Response(JSON.stringify(out), { headers: { 'cache-control': 'max-age=604800' } }));
  } catch (e) {
    /* 记录失败不影响提交结果 */
  }
}

const SITE_FILE = 'data/site.json';
const AD_HTML_MAX = 20000;
// 广告位：id 是前端约定的槽位名，name/where 只用于后台展示
const AD_EVERY_MAX = 50;
const AD_SLOTS = [
  { id: 'home-top', kind: 'fixed', name: '首页顶部横幅', where: '页头下面、统计卡上面，通栏' },
  { id: 'list-top', kind: 'fixed', name: '榜单上方', where: '搜索筛选栏下面、榜单开始之前' },
  { id: 'list-bottom', kind: 'fixed', name: '榜单下方', where: '分页器下面、文章区之前' },
  { id: 'sidebar', kind: 'fixed', name: '侧栏底部', where: '右侧栏最底部；侧栏下沉时跟着走' },
  { id: 'article', kind: 'fixed', name: '文章区上方', where: '首页文章列表上方（文章详情页顶部也用它）' },
  { id: 'article-side', kind: 'fixed', name: '文章页侧栏', where: '文章页右侧栏里（侧栏卡片下方）；文章页不留侧栏时不显示' },
  { id: 'article-after', kind: 'fixed', name: '文章正文之后', where: '每篇文章读完的地方（正文结束、上一篇/下一篇之前）' },
  { id: 'list-inline', kind: 'inline', every: 10, name: '榜单信息流', where: '榜单列表里插在项目之间，分页器不受影响' },
  { id: 'article-inline', kind: 'inline', every: 2, name: '文章信息流', where: '首页文章列表里插在篇目之间' },
  { id: 'nav-inline', kind: 'inline', every: 8, name: '导航信息流', where: '导航页每个分组里插在站点之间' },
];

function emptyAdSlots() {
  const o = {};
  for (const s of AD_SLOTS) {
    o[s.id] = { enabled: false, html: '', every: s.every || 0, link: '', modal: '' };
  }
  return o;
}

// 后台「广告」页里每个位置的卡片（用字符串拼接，避免模板字面量嵌套）
function adCardHtml(s) {
  const everyInput = s.kind === 'inline'
    ? '每 <input type="number" class="every-input" aria-label="每隔几个内容插一条广告" min="1" max="' + AD_EVERY_MAX + '" value="' + (s.every || 1) +
      '" data-ad-slot="' + s.id + '" data-ad-field="every"> 个插一条'
    : '';
  return '<div class="card ad-card">' +
    '<div class="card-head"><div class="ad-title"><b>' + s.name + '</b><code class="slot-id">' + s.id + '</code></div>' +
    '<label class="toggle"><input type="checkbox" data-ad-slot="' + s.id + '" data-ad-field="enabled">在这里显示</label></div>' +
    '<div class="hint">' + s.where + (everyInput ? ' · ' + everyInput : '') + '</div>' +
    '<textarea class="code ad-code" aria-label="' + s.name + '：广告 HTML 片段" data-ad-slot="' + s.id + '" data-ad-field="html" maxlength="20000" spellcheck="false" placeholder="粘贴广告 HTML 片段…"></textarea>' +
    '<div class="ad-click"><span class="ad-click-t">点击行为</span>' +
    '<input type="url" aria-label="' + s.name + '：点击跳转链接" data-ad-slot="' + s.id + '" data-ad-field="link" placeholder="跳转链接（可选，新窗口打开）">' +
    '<textarea class="code" rows="2" aria-label="' + s.name + '：点击弹出的弹窗内容" maxlength="20000" data-ad-slot="' + s.id + '" data-ad-field="modal" placeholder="或：弹窗内容 HTML（填了就点开弹窗，优先于链接）"></textarea>' +
    '<div class="ad-acts"><button type="button" class="ghost small" data-adprev="' + s.id + '">预览</button>' +
    '<span class="ad-acts-t">按现在填的内容渲染一张，点开看效果</span></div>' +
    '</div></div>';
}

function defaultSite() {
  return {
    ad: {
      enabled: false,
      html: '',
      slots: emptyAdSlots(),
      ticker: { enabled: false, text: '', speed: 18, link: '', modal: '' },
      article: { unlockHint: '' },
    },
    article: {
      unlockHint: '',
      catEn: false,
      cols: 'double',
      categories: [
        { key: 'tech', name: '技术', desc: '开发、部署、性能' },
        { key: 'note', name: '随笔', desc: '零散记录' },
      ],
    },
    theme: { name: 'paper', allowUser: true },
    layout: { mode: 'auto', side: 'right', users: 'auto', articleSide: 'right' },
    contact: { enabled: false, title: '联系我', wechat: '', qrUrl: '', email: '', note: '' },
    beian: { enabled: false, icp: '', icpUrl: 'https://beian.miit.gov.cn/', police: '', policeUrl: '', text: '' },
    seo: { siteName: '', title: '', description: '', keywords: '', ogImage: '', siteUrl: '', indexCronTokenHash: '' },
    geo: { summary: '', faq: [{ q: '', a: '' }] },
    // 翻译的运行设置：后台「翻译与密钥」页可直接改，不用去 Cloudflare 配变量
    runtime: { aiCap: null, emails: '', baiduToken: '', indexNowKey: '', verify: { bytedance: '', sogou: '', shenma: '' } },
  };
}

// 读出来的内容统一成标准结构，缺的字段用默认值补齐
function normalizeSite(o) {
  const d = defaultSite();
  const art = o && typeof o.article === 'object' && o.article ? o.article : {};
  d.article = {
    unlockHint: typeof art.unlockHint === 'string' ? art.unlockHint.slice(0, 300) : '',
    catEn: !!art.catEn,
    cols: ['auto', 'single', 'double', 'triple'].indexOf(art.cols) >= 0 ? art.cols : 'double',
  };
  const rawCats = o && o.article && Array.isArray(o.article.categories) ? o.article.categories : null;
  if (rawCats && rawCats.length) {
    const seen = {};
    d.article.categories = [];
    for (const c of rawCats.slice(0, 30)) {
      if (!c || typeof c !== 'object') continue;
      const key = String(c.key || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
      if (!key || seen[key]) continue;
      seen[key] = 1;
      d.article.categories.push({
        key: key,
        name: (typeof c.name === 'string' ? c.name : '').trim().slice(0, 24) || key,
        desc: (typeof c.desc === 'string' ? c.desc : '').trim().slice(0, 80),
      });
    }
  } else {
    d.article.categories = defaultSite().article.categories.slice();
  }
  const th = o && typeof o.theme === 'object' && o.theme ? o.theme : {};
  d.theme = {
    name: THEME_NAMES.indexOf(String(th.name || '')) >= 0 ? String(th.name) : 'paper',
    allowUser: th.allowUser !== false,
  };
  const ad = o && typeof o.ad === 'object' && o.ad ? o.ad : {};
  const c = o && typeof o.contact === 'object' && o.contact ? o.contact : {};
  const str = (v, fb) => (typeof v === 'string' ? v : fb);
  d.ad.enabled = ad.enabled === true;
  d.ad.html = str(ad.html, '');
  const num = (v, fb, lo, hi) => {
    const n = typeof v === 'number' ? v : parseInt(v, 10);
    if (!isFinite(n)) return fb;
    return Math.min(hi, Math.max(lo, Math.round(n)));
  };
  const rawSlots = ad.slots && typeof ad.slots === 'object' ? ad.slots : null;
  if (rawSlots) {
    for (const s of AD_SLOTS) {
      const v = rawSlots[s.id];
      if (v && typeof v === 'object') {
        d.ad.slots[s.id] = {
          enabled: v.enabled === true,
          html: str(v.html, '').slice(0, AD_HTML_MAX),
          every: s.kind === 'inline' ? num(v.every, s.every, 1, AD_EVERY_MAX) : 0,
          link: str(v.link, '').slice(0, 500),
          modal: str(v.modal, '').slice(0, AD_HTML_MAX),
        };
      }
    }
  } else if (d.ad.enabled && d.ad.html.trim()) {
    // 老结构（只有 ad.enabled + ad.html）：当成「首页顶部横幅」，保证升级后原有广告继续显示
    d.ad.slots['home-top'] = { enabled: true, html: d.ad.html, every: 0, link: '', modal: '' };
  }
  const tk = ad.ticker && typeof ad.ticker === 'object' ? ad.ticker : {};
  d.ad.ticker = {
    enabled: tk.enabled === true,
    text: str(tk.text, '').slice(0, 200),
    speed: num(tk.speed, 18, 6, 60),
    link: str(tk.link, '').slice(0, 500),
    modal: str(tk.modal, '').slice(0, AD_HTML_MAX),
  };
  d.contact.enabled = c.enabled === true;
  d.contact.title = str(c.title, '联系我');
  d.contact.wechat = str(c.wechat, '');
  d.contact.qrUrl = str(c.qrUrl, '');
  d.contact.email = str(c.email, '');
  d.contact.note = str(c.note, '');
  const b = o && typeof o.beian === 'object' && o.beian ? o.beian : {};
  d.beian.enabled = b.enabled === true;
  d.beian.icp = str(b.icp, '');
  d.beian.icpUrl = str(b.icpUrl, 'https://beian.miit.gov.cn/');
  d.beian.police = str(b.police, '');
  d.beian.policeUrl = str(b.policeUrl, '');
  d.beian.text = str(b.text, '');
  const lo = o && typeof o.layout === 'object' && o.layout ? o.layout : {};
  d.layout.mode = ['auto', 'single', 'double', 'triple'].indexOf(lo.mode) >= 0 ? lo.mode : 'auto';
  d.layout.side = ['right', 'below'].indexOf(lo.side) >= 0 ? lo.side : 'right';
  d.layout.users = ['auto', 'single', 'double', 'triple'].indexOf(lo.users) >= 0 ? lo.users : 'auto';
  d.layout.articleSide = ['right', 'left', 'none'].indexOf(lo.articleSide) >= 0 ? lo.articleSide : 'right';
  const s = o && typeof o.seo === 'object' && o.seo ? o.seo : {};
  for (const k of Object.keys(d.seo)) d.seo[k] = str(s[k], '');
  const g = o && typeof o.geo === 'object' && o.geo ? o.geo : {};
  d.geo.summary = str(g.summary, '');
  if (Array.isArray(g.faq)) {
    d.geo.faq = g.faq
      .filter((f) => f && typeof f === 'object')
      .slice(0, 20)
      .map((f) => ({ q: str(f.q, ''), a: str(f.a, '') }));
  }
  const rt = o && typeof o.runtime === 'object' && o.runtime ? o.runtime : {};
  let cap = rt.aiCap;
  if (cap === '') cap = null;
  if (cap != null) {
    const num = Number(cap);
    cap = Number.isFinite(num) && num >= 0 ? Math.min(100000, Math.round(num)) : null;
  }
  d.runtime = {
    aiCap: cap,
    emails: typeof rt.emails === 'string' ? rt.emails.slice(0, 1000) : '',
    baiduToken: typeof rt.baiduToken === 'string' ? rt.baiduToken.trim().slice(0, 200) : '',
    indexNowKey: typeof rt.indexNowKey === 'string' ? rt.indexNowKey.trim().slice(0, 100) : '',
    verify: {
      bytedance: String((rt.verify || {}).bytedance || '').slice(0, 200),
      sogou: String((rt.verify || {}).sogou || '').slice(0, 200),
      shenma: String((rt.verify || {}).shenma || '').slice(0, 200),
    },
  };
  // whitelist-ad（读侧）：ad 只保留白名单键，历史脏字段不再回显
  d.ad = { enabled: d.ad.enabled, html: d.ad.html, slots: d.ad.slots, ticker: d.ad.ticker };
  return d;
}

// 从仓库读 data/site.json：文件不存在或不合法都返回默认结构
async function readSite(env) {
  const miss = checkConfig(env);
  if (miss.length) return { ok: false, status: 500, error: '还没配置变量：' + miss.join('、') };
  const cur = await gh(env, '/contents/' + SITE_FILE + '?ref=' + encodeURIComponent(branch(env)));
  if (cur.status === 404) return { ok: true, site: defaultSite(), sha: null };
  if (!cur.ok || !cur.data) {
    return { ok: false, status: cur.status, error: '读取站点配置失败：' + cur.status + ' ' + cur.text.slice(0, 200) };
  }
  let site = defaultSite();
  try {
    const bin = atob(String(cur.data.content || '').replace(/\n/g, ''));
    const txt = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    if (txt.trim()) site = normalizeSite(JSON.parse(txt));
  } catch (e) {
    site = defaultSite();
  }
  return { ok: true, status: 200, site: site, sha: cur.data.sha || null };
}

// 校验一个 section 的提交内容，返回 { ok, error, clean }
function checkSection(section, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: 'value 必须是对象' };
  }
  if (section === 'article') {
    const hint = value && typeof value.unlockHint === 'string' ? value.unlockHint.trim() : '';
    if (hint.length > 300) return { ok: false, error: '默认密码提示最多 300 字' };
    const catsIn = value && Array.isArray(value.categories) ? value.categories : null;
    const cats = [];
    if (catsIn) {
      if (catsIn.length > 30) return { ok: false, error: '分类最多 30 个' };
      const seen = {};
      for (const c of catsIn) {
        if (!c || typeof c !== 'object') continue;
        const key = String(c.key || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
        if (!key) return { ok: false, error: '分类的英文词只能用小写字母、数字和连字符（如 tech）' };
        if (seen[key]) return { ok: false, error: '分类英文词重复：' + key };
        seen[key] = 1;
        const name = (typeof c.name === 'string' ? c.name : '').trim();
        if (!name) return { ok: false, error: '分类“' + key + '”要填显示名' };
        if (name.length > 24) return { ok: false, error: '分类显示名最多 24 字' };
        const desc = (typeof c.desc === 'string' ? c.desc : '').trim();
        if (desc.length > 80) return { ok: false, error: '分类说明最多 80 字' };
        cats.push({ key: key, name: name, desc: desc });
      }
    }
    var colsIn = value.cols === undefined ? 'double' : value.cols;
    if (['auto', 'single', 'double', 'triple'].indexOf(colsIn) < 0) {
      return { ok: false, error: '文章卡片列数只能是 auto、single、double 或 triple' };
    }
    return { ok: true, clean: { unlockHint: hint, catEn: !!value.catEn, cols: colsIn, categories: cats } };
  }
  if (section === 'theme') {
    const name = String((value && value.name) || '').trim();
    if (THEME_NAMES.indexOf(name) < 0) {
      return { ok: false, error: '主题只能是 ' + THEME_NAMES.join(' / ') };
    }
    return { ok: true, clean: { name: name, allowUser: value.allowUser !== false } };
  }
  if (section === 'ad') {
    // 结构：{ slots: { '<槽位>': { enabled, html, every, link, modal } }, ticker: {...} }；老结构 { enabled, html } 仍然接受
    const clean = { enabled: false, html: '', slots: emptyAdSlots(), ticker: { enabled: false, text: '', speed: 18, link: '', modal: '' } };
    const tkIn = value.ticker && typeof value.ticker === 'object' ? value.ticker : null;
    if (tkIn) {
      if (tkIn.enabled != null && typeof tkIn.enabled !== 'boolean') return { ok: false, error: '顶部滚动条的开关必须是 true 或 false' };
      const text = tkIn.text == null ? '' : tkIn.text;
      if (typeof text !== 'string') return { ok: false, error: '滚动文字必须是文字' };
      if (text.length > 200) return { ok: false, error: '滚动文字不能超过 200 个字符' };
      const speed = tkIn.speed == null ? 18 : Number(tkIn.speed);
      if (!isFinite(speed) || speed < 6 || speed > 60) return { ok: false, error: '滚动速度要在 6 到 60 秒之间' };
      const link = tkIn.link == null ? '' : String(tkIn.link).trim();
      if (link && !/^https?:\/\//i.test(link)) return { ok: false, error: '滚动条的跳转链接必须是 http(s) 地址' };
      const modal = tkIn.modal == null ? '' : tkIn.modal;
      if (typeof modal !== 'string') return { ok: false, error: '滚动条的弹窗内容必须是文字' };
      if (modal.length > AD_HTML_MAX) return { ok: false, error: '滚动条的弹窗内容不能超过 ' + AD_HTML_MAX + ' 个字符' };
      if (tkIn.enabled === true && !text.trim() && !modal.trim()) {
        return { ok: false, error: '开启顶部滚动条要至少填一句滚动的文字' };
      }
      if (tkIn.enabled === true) {
        // 开启时文案要能读：太短或明显是占位（123 / test / TODO）就不许上线
        const bare = text.trim();
        if (bare.length < 6) return { ok: false, error: '滚动条的文案太短（' + bare.length + ' 个字）：至少写一句 6 个字以上的话，例如「本站数据每 3 小时自动更新」。' };
        if (/^[\d\s._-]+$/.test(bare) || /^(test|todo|asdf|demo|example|placeholder|示例|测试|占位)/i.test(bare)) return { ok: false, error: '滚动条的文案像占位内容（「' + bare.slice(0, 20) + '」）：请写一句真的要对读者说的话。' };
      }
      clean.ticker = { enabled: tkIn.enabled === true, text: text, speed: Math.round(speed), link: link, modal: modal };
    }
    if (value.slots && typeof value.slots === 'object' && !Array.isArray(value.slots)) {
      for (const key of Object.keys(value.slots)) {
        const meta = AD_SLOTS.find((s) => s.id === key);
        if (!meta) {
          return { ok: false, error: '不认识的广告位：' + key + '（可选：' + AD_SLOTS.map((s) => s.id).join('、') + '）' };
        }
        const v = value.slots[key] || {};
        if (typeof v.enabled !== 'boolean') return { ok: false, error: '广告位「' + key + '」的开关必须是 true 或 false' };
        const html = v.html == null ? '' : v.html;
        if (typeof html !== 'string') return { ok: false, error: '广告位「' + key + '」的代码必须是文字' };
        if (html.length > AD_HTML_MAX) return { ok: false, error: '广告位「' + key + '」的代码不能超过 ' + AD_HTML_MAX + ' 个字符' };
        let every = 0;
        if (meta.kind === 'inline') {
          every = v.every == null ? meta.every : Number(v.every);
          if (!isFinite(every) || every < 1 || every > AD_EVERY_MAX) {
            return { ok: false, error: '广告位「' + key + '」的间隔要是 1 到 ' + AD_EVERY_MAX + ' 之间的整数' };
          }
          every = Math.round(every);
        }
        const link = v.link == null ? '' : String(v.link).trim();
        if (link && !/^https?:\/\//i.test(link)) return { ok: false, error: '广告位「' + key + '」的跳转链接必须是 http(s) 地址' };
        const modal = v.modal == null ? '' : v.modal;
        if (typeof modal !== 'string') return { ok: false, error: '广告位「' + key + '」的弹窗内容必须是文字' };
        if (modal.length > AD_HTML_MAX) return { ok: false, error: '广告位「' + key + '」的弹窗内容不能超过 ' + AD_HTML_MAX + ' 个字符' };
        clean.slots[key] = { enabled: v.enabled, html: html, every: every, link: link, modal: modal };
      }
      // 老字段跟着「首页顶部横幅」走，保持向后兼容
      clean.enabled = clean.slots['home-top'] ? clean.slots['home-top'].enabled : false;
      clean.html = clean.slots['home-top'] ? clean.slots['home-top'].html : '';
      return { ok: true, clean: clean };
    }
    // 只改顶部滚动条（没带 slots、也没带老结构 enabled/html）时，其余保持默认空槽位
    if (tkIn && value.slots == null && value.enabled == null) return { ok: true, clean: clean };
    if (typeof value.enabled !== 'boolean') return { ok: false, error: '广告开关必须是 true 或 false' };
    const html = value.html == null ? '' : value.html;
    if (typeof html !== 'string') return { ok: false, error: '广告代码必须是文字' };
    if (html.length > AD_HTML_MAX) return { ok: false, error: '广告代码不能超过 ' + AD_HTML_MAX + ' 个字符' };
    clean.enabled = value.enabled;
    clean.html = html;
    clean.slots['home-top'] = { enabled: value.enabled, html: html, every: 0, link: '', modal: '' };
    return { ok: true, clean: clean };
  }
  if (section === 'layout') {
    const mode = value.mode == null ? '' : value.mode;
    if (['auto', 'single', 'double', 'triple'].indexOf(mode) < 0) {
      return { ok: false, error: '榜单列数只能是 auto、single、double 或 triple' };
    }
    const side = value.side == null ? 'right' : value.side;
    if (['right', 'below'].indexOf(side) < 0) return { ok: false, error: '侧栏位置只能是 right 或 below' };
    const users = value.users == null ? 'auto' : value.users;
    if (['auto', 'single', 'double', 'triple'].indexOf(users) < 0) return { ok: false, error: '开发者/组织榜列数只能是 auto、single、double 或 triple' };
    const artSide = value.articleSide == null ? 'right' : value.articleSide;
    if (['right', 'left', 'none'].indexOf(artSide) < 0) return { ok: false, error: '文章页侧栏只能是 right、left 或 none' };
    return { ok: true, clean: { mode: mode, side: side, users: users, articleSide: artSide } };
  }
  if (section === 'contact') {
    if (typeof value.enabled !== 'boolean') return { ok: false, error: '联系方式开关必须是 true 或 false' };
    const limits = { title: 20, wechat: 60, qrUrl: 300, email: 120, note: 200 };
    const clean = { enabled: value.enabled };
    for (const k of Object.keys(limits)) {
      const v = value[k] == null ? '' : value[k];
      if (typeof v !== 'string') return { ok: false, error: '联系方式的「' + k + '」必须是文字' };
      const t = v.trim();
      if (t.length > limits[k]) return { ok: false, error: '联系方式的「' + k + '」不能超过 ' + limits[k] + ' 个字符' };
      clean[k] = t;
    }
    if (clean.qrUrl && !clean.qrUrl.startsWith('https://')) {
      return { ok: false, error: '二维码图片地址必须以 https:// 开头，或留空' };
    }
    return { ok: true, clean: clean };
  }
  if (section === 'beian') {
    if (typeof value.enabled !== 'boolean') return { ok: false, error: '备案开关必须是 true 或 false' };
    const limits = { icp: 60, icpUrl: 300, police: 60, policeUrl: 300, text: 200 };
    const clean = { enabled: value.enabled };
    for (const k of Object.keys(limits)) {
      const v = value[k] == null ? '' : value[k];
      if (typeof v !== 'string') return { ok: false, error: '备案信息的「' + k + '」必须是文字' };
      const t = v.trim();
      if (t.length > limits[k]) return { ok: false, error: '备案信息的「' + k + '」不能超过 ' + limits[k] + ' 个字符' };
      if ((k === 'icpUrl' || k === 'policeUrl') && t && !/^https?:\/\//i.test(t)) {
        return { ok: false, error: '备案链接必须以 http:// 或 https:// 开头，或留空' };
      }
      clean[k] = t;
    }
    return { ok: true, clean: clean };
  }
  if (section === 'seo') {
    const limits = { siteName: 60, title: 100, description: 300, keywords: 300, ogImage: 300, siteUrl: 300, indexCronToken: 128 };
    const urlKeys = ['ogImage', 'siteUrl'];
    const clean = {};
    for (const k of Object.keys(limits)) {
      const v = value[k] == null ? '' : value[k];
      if (typeof v !== 'string') return { ok: false, error: 'SEO 的「' + k + '」必须是文字' };
      const t = v.trim();
      if (t.length > limits[k]) return { ok: false, error: 'SEO 的「' + k + '」不能超过 ' + limits[k] + ' 个字符' };
      if (urlKeys.indexOf(k) >= 0 && t && !/^https?:\/\//i.test(t)) {
        return { ok: false, error: 'SEO 的「' + k + '」必须以 http:// 或 https:// 开头，或留空' };
      }
      if (k === 'indexCronToken' && t && !/^[A-Za-z0-9_-]+$/.test(t)) {
        return { ok: false, error: '定时令牌只能用字母、数字、下划线和短横线（粘贴时别带空格或引号）' };
      }
      clean[k] = t;
    }
    return { ok: true, clean: clean };
  }
  if (section === 'geo') {
    const summary = value.summary == null ? '' : value.summary;
    if (typeof summary !== 'string') return { ok: false, error: 'GEO 摘要必须是文字' };
    if (summary.trim().length > 500) return { ok: false, error: 'GEO 摘要不能超过 500 个字符' };
    const faqIn = value.faq == null ? [] : value.faq;
    if (!Array.isArray(faqIn)) return { ok: false, error: 'GEO 问答必须是列表' };
    if (faqIn.length > 20) return { ok: false, error: 'GEO 问答最多 20 条' };
    const faq = [];
    for (const f of faqIn) {
      const q = f && f.q == null ? '' : f && f.q;
      const a = f && f.a == null ? '' : f && f.a;
      if (typeof q !== 'string' || typeof a !== 'string') return { ok: false, error: 'GEO 问答的问题和回答必须是文字' };
      if (q.trim().length > 100) return { ok: false, error: 'GEO 问题不能超过 100 个字符' };
      if (a.trim().length > 500) return { ok: false, error: 'GEO 回答不能超过 500 个字符' };
      if (q.trim() || a.trim()) faq.push({ q: q.trim(), a: a.trim() });
    }
    return { ok: true, clean: { summary: summary.trim(), faq: faq } };
  }
  if (section === 'runtime') {
    const emailsRaw = value.emails == null ? '' : value.emails;
    if (typeof emailsRaw !== 'string') return { ok: false, error: '翻译邮箱必须是文字' };
    if (emailsRaw.length > 1000) return { ok: false, error: '翻译邮箱那一栏最多 1000 个字符' };
    const list = emailsRaw.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
    if (list.length > 20) return { ok: false, error: '翻译邮箱最多填 20 个' };
    for (const e of list) {
      if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(e)) return { ok: false, error: '不是邮箱格式：' + e };
    }
    const capRaw = value.aiCap == null || value.aiCap === '' ? null : Number(value.aiCap);
    if (capRaw != null && (!Number.isFinite(capRaw) || capRaw < 0 || capRaw > 100000)) {
      return { ok: false, error: 'Workers AI 每日上限要填 0 到 100000 之间的整数（0 = 不限制）' };
    }
    const baiduTok = value.baiduToken == null ? '' : String(value.baiduToken).trim();
    if (baiduTok.length > 200) return { ok: false, error: '百度准入密钥太长（最多 200 个字符）' };
    if (baiduTok && !/^[A-Za-z0-9_-]+$/.test(baiduTok)) return { ok: false, error: '百度准入密钥只能是字母、数字、下划线或短横线' };
    const inkRaw = value.indexNowKey == null ? '' : String(value.indexNowKey).trim();
    if (inkRaw.length > 100) return { ok: false, error: 'IndexNow Key 太长（最多 100 个字符）' };
    if (inkRaw && !/^[A-Za-z0-9-]+$/.test(inkRaw)) return { ok: false, error: 'IndexNow Key 只能是字母、数字或短横线（8–128 位建议）' };
    const vfRaw = value.verify && typeof value.verify === 'object' ? value.verify : {};
    const vf = {};
    for (const vk of ['bytedance', 'sogou', 'shenma']) {
      const vv = vfRaw[vk] == null ? '' : String(vfRaw[vk]).trim();
      if (vv.length > 200) return { ok: false, error: '平台验证码太长了（每个最多 200 个字符）' };
      vf[vk] = vv;
    }
    return {
      ok: true,
      clean: {
        emails: list.join(','),
        aiCap: capRaw == null ? null : Math.round(capRaw),
        baiduToken: baiduTok,
        verify: vf,
        indexNowKey: inkRaw,
      },
    };
  }
  return { ok: false, error: 'section 只能是 ad、layout、contact、beian、seo、geo 或 runtime' };
  }

// 定时令牌只存哈希：site.json 在公开仓库里，存明文等于把密钥公开
async function hashToken(raw) {
  const data = new TextEncoder().encode(String(raw));
  const buf = await crypto.subtle.digest('SHA-256', data);
  return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
}

// 把整体结构写回 data/site.json（带上当前 sha）
async function writeSite(env, site, sha) {
  const body = {
    message: 'chore: update site config',
    content: utf8ToBase64(JSON.stringify(site, null, 2) + '\n'),
    branch: branch(env),
  };
  if (sha) body.sha = sha;
  const put = await gh(env, '/contents/' + SITE_FILE, {
    method: 'PUT',
    headers: ghHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  if (!put.ok) return { ok: false, error: '写入失败：' + put.status + ' ' + put.text.slice(0, 200) };
  return { ok: true };
}

// 翻译与密钥：GET 返回链路状态（只回布尔值）；POST 用一段文字实测两条链路（要管理密码）
  async function handleTranslate(request, env) {
    const rt = await siteRuntime(env);
    const status = translatorStatus(env, rt);
    if (request.method === 'GET') {
      return json({ ok: true, status: status, ghConfigured: status.githubToken });
    }
    if (!env.ADMIN_PASSWORD) {
      return json({ ok: false, error: '没有设置 ADMIN_PASSWORD，后台已关闭' }, 403);
    }
    const body = await request.json().catch(() => ({}));
    const pw = body.password == null ? '' : String(body.password);
    if (!safeEqual(pw, env.ADMIN_PASSWORD)) {
      return json({ ok: false, error: '密码不对' }, 403);
    }
    const text = ((body.text == null ? '' : String(body.text)).trim() || 'A fast, static GitHub trending board built on Cloudflare Workers.').slice(0, 400);
    const out = { ok: true, text: text, status: status };
    const cached = await readTranslation(text);
    if (cached) {
      out.cached = true;
      out.myMemory = { ok: true, text: cached, ms: 0, error: null, fromCache: true };
      out.ai = { ok: false, text: '', ms: 0, error: '没试：命中译文缓存，没有产生调用' };
      out.effective = 'cache';
      return json(out);
    }
    out.cached = false;
    const t0 = Date.now();
    const mm = await translateMM(text, env, rt);
    out.myMemory = { ok: mm.ok === true, text: mm.text || '', ms: Date.now() - t0, error: mm.ok ? null : String(mm.error || 'unknown') };
    if (env.AI) {
      const t1 = Date.now();
      const ai = await translateAI(text, env, rt);
      out.ai = { ok: ai.ok === true, text: ai.text || '', ms: Date.now() - t1, error: ai.ok ? null : String(ai.error || 'unknown') };
    } else {
      out.ai = { ok: false, text: '', ms: 0, error: 'not-bound: 没有绑定 Workers AI（变量名必须是 AI）' };
    }
    if (out.myMemory.ok && out.myMemory.text) {
      await saveTranslation(text, out.myMemory.text);
      out.effective = 'myMemory';
    } else if (out.ai.ok && out.ai.text) {
      await saveTranslation(text, out.ai.text);
      out.effective = 'ai';
    } else {
      out.effective = 'none';
    }
    return json(out);
  }


async function handleSite(request, env) {
  if (request.method === 'GET') {
    const r = await readSite(env);
    if (!r.ok) return json({ ok: false, error: r.error }, 502);
    return json({ ok: true, site: r.site });
  }

  if (!env.ADMIN_PASSWORD) {
    return json({ ok: false, error: '没有设置 ADMIN_PASSWORD，后台已关闭' }, 403);
  }
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return json({ ok: false, error: '请求体必须是 JSON 对象' }, 400);
  }
  if (!safeEqual(body.password == null ? '' : body.password, env.ADMIN_PASSWORD)) {
    return json({ ok: false, error: '密码不对' }, 403);
  }
  if (SITE_SECTIONS.indexOf(body.section) < 0) {
    return json({ ok: false, error: 'section 只能是 ad、layout、contact、beian、seo、geo 或 runtime' }, 400);
  }
  const cur = await readSite(env);
  if (!cur.ok) return json({ ok: false, error: cur.error }, 502);
  const site = cur.site;

  // merge-article-section：article 段允许局部保存（只传 catEn 之类），缺失字段沿用现存值。
  // 否则一次「切换分类显示英文」的保存会把 categories / cols / unlockHint 一起清掉。
  let rawValue = body.value;
  if (body.section === 'article') {
    const curArt = (site.article && typeof site.article === 'object') ? site.article : {};
    const inArt = (rawValue && typeof rawValue === 'object') ? rawValue : {};
    if (Array.isArray(inArt.categories) && inArt.categories.length === 0) {
      return json({ ok: false, error: '分类不能清空：至少保留一个分类（要改名就直接改那一行）' }, 400);
    }
    rawValue = {
      unlockHint: inArt.unlockHint === undefined ? curArt.unlockHint : inArt.unlockHint,
      catEn: inArt.catEn === undefined ? curArt.catEn : inArt.catEn,
      cols: inArt.cols === undefined ? curArt.cols : inArt.cols,
      categories: inArt.categories === undefined ? curArt.categories : inArt.categories,
    };
  }

  const check = checkSection(body.section, rawValue);
  if (!check.ok) return json({ ok: false, error: check.error }, 400);

  // merge-seo-token：seo 段是整段替换，而「定时令牌」在另一个面板里单独保存 ——
  // 不带这个字段的保存（改标题、改分享图）必须沿用已存的哈希，否则改个标题就把定时任务停了。
  // 另外：site.json 在公开仓库里，明文令牌等于公开密钥 —— 只存 SHA-256 的前 32 位。
  if (body.section === 'seo') {
    const curSeo = (site.seo && typeof site.seo === 'object') ? site.seo : {};
    const inSeo = (rawValue && typeof rawValue === 'object') ? rawValue : {};
    const rawTok = typeof inSeo.indexCronToken === 'string' ? inSeo.indexCronToken.trim() : undefined;
    delete check.clean.indexCronToken;
    if (rawTok === undefined) {
      check.clean.indexCronTokenHash = curSeo.indexCronTokenHash || '';
    } else if (!rawTok) {
      check.clean.indexCronTokenHash = '';
      await purgeEdge(['/']);
    } else {
      check.clean.indexCronTokenHash = await hashToken(rawTok);
    }
  }

  site[body.section] = check.clean;

  // tighten-ticker：写盘前把 ad.ticker 收紧成 5 个已知键。
  // 起因：某次只改 article 段的保存，让 ticker 里多出一个 article 字段（数据看起来没坏，但文件被污染）。
  try {
    // whitelist-ad：写盘前把 ad 重建成白名单，丢掉任何历史遗留的多余字段（例如曾被塞进来的 ad.article）。
    const adIn = (site.ad && typeof site.ad === 'object') ? site.ad : {};
    const tk = (adIn.ticker && typeof adIn.ticker === 'object') ? adIn.ticker : {};
    site.ad = {
      enabled: adIn.enabled === true,
      html: String(adIn.html == null ? '' : adIn.html).slice(0, 20000),
      slots: (adIn.slots && typeof adIn.slots === 'object') ? adIn.slots : {},
      ticker: {
        enabled: tk.enabled === true,
        text: String(tk.text == null ? '' : tk.text).slice(0, 200),
        speed: Math.min(60, Math.max(6, Math.round(Number(tk.speed) || 18))),
        link: String(tk.link == null ? '' : tk.link).slice(0, 300),
        modal: String(tk.modal == null ? '' : tk.modal).slice(0, 2000),
      },
    };
  } catch (e) { /* 收紧失败就按原样写，别让保存整体失败 */ }

  const w = await writeSite(env, site, cur.sha);
  if (!w.ok) return json({ ok: false, error: w.error }, 500);
  await purgeEdge(['/', '/index.html', '/data/site.json']);
  await warmEdge('/data/site.json', JSON.stringify(site, null, 2) + '\n', 'application/json; charset=utf-8');
  // 运行设置（翻译邮箱 / AI 上限）另有 60 秒缓存，保存后立刻失效，免得要等一分钟
  try {
    await EDGE_CACHE.delete(EDGE_KEY_BASE + '/__runtime');
  } catch (e) {
    /* 清缓存失败不影响保存 */
  }
  return json({ ok: true, site: site });
}

// ---- 文章（GEO 内容）：数据存在仓库 data/articles.json ----
const ARTICLES_FILE = 'data/articles.json';
const ARTICLES_MAX = 200;
const ART_LIMITS = { title: 100, summary: 300, body: 20000 };

function todayBJ() {
  return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
}

// 给没有 slug 的文章补「分类词/序号」，并保证同批不重名
function fillArticleSlugs(articles) {
  var catMax = {};
    articles.forEach(function (a) {
      if (!a || !a.slug) return;
      var parts = String(a.slug).split('/');
      if (parts.length === 2) {
        var num = parseInt(parts[1], 10);
        if (num > (catMax[parts[0]] || 0)) catMax[parts[0]] = num;
      }
    });
    var ordered = articles.slice().sort(function (a, b) {
      return String((a && a.date) || '').localeCompare(String((b && b.date) || ''));
    });
    var usedSlug = {};
    ordered.forEach(function (a) {
      if (!a) return;
      if (!a.slug) {
        var k = catKeyOf(a.category);
        catMax[k] = (catMax[k] || 0) + 1;
        a.slug = k + '/' + catMax[k];
      }
      if (usedSlug[a.slug]) a.slug = a.slug + '-' + (usedSlug[a.slug] + 1);
      usedSlug[a.slug] = (usedSlug[a.slug] || 0) + 1;
    });
}

// 从仓库读 data/articles.json：文件不存在视为 []
async function readArticles(env) {
  const miss = checkConfig(env);
  if (miss.length) return { ok: false, status: 500, error: '还没配置变量：' + miss.join('、') };
  const cur = await gh(env, '/contents/' + ARTICLES_FILE + '?ref=' + encodeURIComponent(branch(env)));
  if (cur.status === 404) return { ok: true, status: 404, articles: [], sha: null };
  if (!cur.ok || !cur.data) {
    return { ok: false, status: cur.status, error: '读取文章失败：' + cur.status + ' ' + cur.text.slice(0, 200) };
  }
  let articles = [];
  try {
    const bin = atob(String(cur.data.content || '').replace(/\n/g, ''));
    const txt = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    if (txt.trim()) {
      const parsed = JSON.parse(txt);
      if (!Array.isArray(parsed)) throw new Error('not array');
      articles = parsed;
    }
  } catch (e) {
    return { ok: false, status: 500, error: 'data/articles.json 不是合法的 JSON 数组，请先在仓库里修正' };
  }
  fillArticleSlugs(articles);
  return { ok: true, status: 200, articles: articles, sha: cur.data.sha || null };
}

// 把文章数组写回 data/articles.json（带上当前 sha）
async function writeArticles(env, articles, sha, msg) {
  const body = {
    message: msg,
    content: utf8ToBase64(JSON.stringify(articles, null, 2) + '\n'),
    branch: branch(env),
  };
  if (sha) body.sha = sha;
  const put = await gh(env, '/contents/' + ARTICLES_FILE, {
    method: 'PUT',
    headers: ghHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  if (!put.ok) return { ok: false, error: '写入失败：' + put.status + ' ' + put.text.slice(0, 200) };
  return { ok: true };
}

const ART_PBKDF2_ITER = 100000;

function toB64(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

function fromB64(str) {
  const bin = atob(String(str || ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function artKey(password, salt, iter) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: salt, iterations: iter || ART_PBKDF2_ITER, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

// 把明文正文加密成 { v, salt, iv, ct }（都 base64）
async function encryptBody(text, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await artKey(password, salt);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, key, new TextEncoder().encode(text));
  return { v: 1, iter: ART_PBKDF2_ITER, salt: toB64(salt), iv: toB64(iv), ct: toB64(ct) };
}

// 解密；密码不对返回 null
async function decryptBody(lock, password) {
  try {
    if (!lock || !lock.ct || !lock.salt || !lock.iv) return null;
    const key = await artKey(password, fromB64(lock.salt), lock.iter);
    const out = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(lock.iv) }, key, fromB64(lock.ct));
    return new TextDecoder().decode(out);
  } catch (e) {
    return null;
  }
}

// 给前端看的公开版本：去掉 lock 细节，只留 locked 标记
function publicArticle(a) {
  const out = {};
  for (const k of Object.keys(a || {})) {
    if (k === 'lock' || k === 'prevSlugs') continue;
    out[k] = a[k];
  }
  out.locked = !!a.locked;
  // 一律带上 hasLock：前端据此判断"标了加密但解不开"的旧数据，不必自己猜
  out.hasLock = !!(a.lock && a.lock.ct);
  // 改过几次链接：后台据此提示「旧地址 N 个（已 301）」，只给数量不暴露具体地址
  out.prevCount = Array.isArray(a.prevSlugs) ? a.prevSlugs.length : 0;
  return out;
}

// 生成可读 slug：小写、非字母数字折成连字符；纯中文标题会得到空串，由调用方兜底
function slugify(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

// 分类词：中文分类转写不出英文时统一用 cat；序号按该分类自增
function catKeyOf(cat) {
  // 链接里只用英文：中文分类转写不出字母时退回 cat；前端展示仍用原文分类（可切换成英文）
  var s2 = slugify(cat || '').slice(0, 24);
  return s2 || 'cat';
}
// 后台分类表：分类名或英文词 -> 英文 key（都匹配不上就退回 slugify）
function catKeyFrom(site, raw) {
  const cats = site && site.article && Array.isArray(site.article.categories) ? site.article.categories : [];
  const s0 = String(raw || '').trim();
  if (s0) {
    for (const c of cats) {
      if (c && (c.key === s0.toLowerCase() || c.name === s0)) return c.key;
    }
  }
  return catKeyOf(s0);
}
function nextSeqOf(list, catKey) {
  var max = 0;
  (list || []).forEach(function (x) {
    if (!x || !x.slug) return;
    var p2 = String(x.slug).split('/');
    if (p2.length === 2 && p2[0] === catKey) {
      var n = parseInt(p2[1], 10);
      if (n > max) max = n;
    }
  });
  return max + 1;
}

// 校验一篇文章：title / summary / body 为文字，date 为 YYYY-MM-DD（缺省为今天）
function checkArticle(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { ok: false, error: '文章内容必须是对象' };
  const clean = {};
  const rawSlug = typeof v.slug === 'string' ? v.slug.trim().toLowerCase() : '';
  if (rawSlug) {
    if (!/^[\p{L}\p{N}][\p{L}\p{N}_-]{0,23}(\/[\p{L}\p{N}][\p{L}\p{N}_-]{0,29})?$/u.test(rawSlug)) {
      return { ok: false, error: '链接格式是 分类词/序号（如 tech/3），不要用空格和 # ? & % 这些符号' };
    }
    clean.slug = rawSlug;
  }
  if (v.unlockHint != null) {
    const hint = typeof v.unlockHint === 'string' ? v.unlockHint.trim() : '';
    if (hint.length > 300) return { ok: false, error: '获取密码的提示最多 300 字' };
    clean.unlockHint = hint;
  }
  for (const k of ['title', 'summary', 'body']) {
    const s = v[k] == null ? '' : v[k];
    if (typeof s !== 'string') return { ok: false, error: '文章的「' + k + '」必须是文字' };
    const t = s.replace(/\r\n/g, '\n').trim();
    if (t.length > ART_LIMITS[k]) return { ok: false, error: '文章的「' + k + '」不能超过 ' + ART_LIMITS[k] + ' 个字符' };
    clean[k] = t;
  }
  if (!clean.title) return { ok: false, error: '文章标题不能为空' };
  // 正文为空又没有密文 = 读者点进去看到空白页。入口直接拒绝，别等上线才发现。
  if (!clean.body && !(v.lock && v.lock.ct) && v.draft !== true) {
    return { ok: false, error: '正文是空的：写点内容再保存；如果这篇要加密，请先设置密码' };
  }
  const cat = v.category == null ? '' : String(v.category).trim();
  if (cat.length > 24) return { ok: false, error: '分类最多 24 个字符' };
  clean.category = cat;
  const cover = v.cover == null ? '' : String(v.cover).trim();
  // 前台已经支持站内相对路径（/og-image.png），后台校验必须同口径，
  // 否则会出现「卡片能显示、保存却被拒」这种自相矛盾。
  if (cover && (!/^(https?:\/\/|\/)/i.test(cover) || cover.length > 300)) {
    return { ok: false, error: '封面图要填 http(s):// 开头的链接，或站内以 / 开头的路径（如 /og-image.png），且不超过 300 字符' };
  }
  clean.cover = cover;
  // 置顶：首页/文章页把置顶的排在最前（同一天多篇时也算数）
  clean.pinned = v.pinned === true;
  let tags = v.tags;
  if (typeof tags === 'string') tags = tags.split(/[,\s，、]+/);
  if (!Array.isArray(tags)) tags = [];
  tags = tags.map((t) => String(t == null ? '' : t).trim()).filter(Boolean);
  if (tags.length > 6) return { ok: false, error: '标签最多 6 个' };
  for (const t of tags) if (t.length > 20) return { ok: false, error: '单个标签最多 20 个字符' };
  clean.tags = tags;
  clean.locked = v.locked === true;
  clean.draft = v.draft === true;
  const pwd = v.password == null ? '' : String(v.password);
  if (pwd.length > 100) return { ok: false, error: '文章密码最多 100 个字符' };
  clean.password = pwd;
  const date = v.date == null || v.date === '' ? todayBJ() : String(v.date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(Date.parse(date))) return { ok: false, error: '日期格式应为 YYYY-MM-DD' };
  clean.date = date;
  return { ok: true, clean: clean };
}

// GET 读取；POST 体 { password, action: add|update|remove, id, article }
// 删除文章后的「恢复窗口」：只保留最后一次删除，10 分钟内可撤销。
// 存整篇文章对象 + 它原来的位置，撤销时按位置插回（不是追加到末尾）。
const ART_TRASH_KEY = EDGE_KEY_BASE + "/__art_trash";
const ART_TRASH_TTL = 600;

async function handleArticles(request, env) {
  if (request.method === 'GET') {
    const r = await readArticles(env);
    if (!r.ok) return json({ ok: false, error: r.error }, 502);
    return json({ ok: true, articles: r.articles.map(publicArticle) });
  }

  if (!env.ADMIN_PASSWORD) {
    return json({ ok: false, error: '没有设置 ADMIN_PASSWORD，后台已关闭' }, 403);
  }
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return json({ ok: false, error: '请求体必须是 JSON 对象' }, 400);
  }
  if (!safeEqual(body.password == null ? '' : body.password, env.ADMIN_PASSWORD)) {
    return json({ ok: false, error: '密码不对' }, 403);
  }
  if (body.action !== 'add' && body.action !== 'update' && body.action !== 'remove' && body.action !== 'bulk' && body.action !== 'replace' && body.action !== 'restore') {
    return json({ ok: false, error: 'action 只能是 add、update、remove、bulk、replace 或 restore' }, 400);
  }

  const cur = await readArticles(env);
  if (!cur.ok) return json({ ok: false, error: cur.error }, 502);
  const list = cur.articles;

  if (body.action === "restore") {
    let rec = null;
    try {
      const tr = await EDGE_CACHE.match(ART_TRASH_KEY);
      if (tr) rec = await tr.json();
    } catch (e) { rec = null; }
    if (!rec || !rec.article || !(Date.now() - (Number(rec.at) || 0) < ART_TRASH_TTL * 1000)) {
      return json({ ok: false, error: "没有可恢复的删除（撤销只在删除后 10 分钟内有效）" }, 400);
    }
    const at = Math.max(0, Math.min(list.length, Number(rec.index) || 0));
    list.splice(at, 0, rec.article);
    await EDGE_CACHE.delete(ART_TRASH_KEY);
    const rw = await writeArticles(env, list, cur.sha, "chore: 撤销一次文章删除");
    if (!rw.ok) return json({ ok: false, error: rw.error }, 500);
    await purgeEdge(["/articles", "/articles.html", "/data/articles.json", "/sitemap.xml", artPathOf(rec.article)]);
    await warmEdge("/data/articles.json", publicArticlesJson(list), "application/json; charset=utf-8");
    return json({ ok: true, restored: publicArticle(rec.article), articles: list.map(publicArticle) });
  }

  if (body.action === 'replace') {
    if (!Array.isArray(body.articles)) return json({ ok: false, error: 'articles 必须是数组' }, 400);
    if (body.articles.length > ARTICLES_MAX) return json({ ok: false, error: '文章太多（最多 ' + ARTICLES_MAX + ' 篇）' }, 400);
    const next = body.articles
      .filter((a) => a && typeof a === 'object' && String(a.id || '').length)
      .map((a) => Object.assign({}, a, { id: String(a.id) }));
    const w = await writeArticles(env, next, cur.sha, 'chore: 撤销一次批量操作');
    if (!w.ok) return json({ ok: false, error: w.error }, 500);
    await purgeEdge(['/articles', '/articles.html', '/data/articles.json', '/sitemap.xml']);
    await warmEdge('/data/articles.json', publicArticlesJson(next), 'application/json; charset=utf-8');
    return json({ ok: true, articles: next.map(publicArticle) });
  }

  if (body.action === 'bulk') {
    const ids = Array.isArray(body.ids) ? body.ids.map((x) => String(x)) : [];
    if (!ids.length) return json({ ok: false, error: '没有选中文章' }, 400);
    if (ids.length > 200) return json({ ok: false, error: '一次最多批量处理 200 篇' }, 400);
    const set = new Set(ids);
    const stalePaths = [];
    const op = body.op === 'category' ? 'category' : (body.op === 'draft' ? 'draft' : (body.op === 'publish' ? 'publish' : (body.op === 'pin' ? 'pin' : (body.op === 'unpin' ? 'unpin' : 'remove'))));
    const hasCat = typeof body.category === 'string';
    const cat = hasCat ? body.category.trim().slice(0, 24) : '';
    if (op === 'category' && !hasCat) return json({ ok: false, error: '改分类要带 category 字段（要清空就传空字符串）' }, 400);
    let removed = 0;
    let changed = 0;
    const next = [];
    const siteForBulk = await readSite(env).then((x) => x.site).catch(() => null);
    for (const a of list) {
      if (a && set.has(String(a.id))) {
        if (op === 'remove') { stalePaths.push(artPathOf(a)); removed += 1; continue; }
        if (op === 'draft') { if (a.draft === true) { next.push(a); continue; } a.draft = true; changed += 1; next.push(a); continue; }
        if (op === 'publish') { if (a.draft !== true) { next.push(a); continue; } delete a.draft; changed += 1; }
        if (op === 'pin') { if (a.pinned === true) { next.push(a); continue; } a.pinned = true; changed += 1; next.push(a); continue; }
        if (op === 'unpin') { if (a.pinned !== true) { next.push(a); continue; } delete a.pinned; changed += 1; next.push(a); continue; }
        a.category = cat;
        changed += 1;
        if (!cat) { next.push(a); continue; }
        // 链接里的分类词跟着分类走：tech/3 → note/3（序号能留就留），旧地址记账后 301
        const ck = catKeyFrom(siteForBulk, cat);
        const segs = String(a.slug || '').split('/');
        const keepSeq = segs.length === 2 && /^\d+$/.test(segs[1]) ? segs[1] : String(nextSeqOf(list, ck));
        let want = ck + '/' + keepSeq;
        let bump = 2;
        while (list.concat(next).some((x) => x && x !== a && x.slug === want)) want = ck + '/' + keepSeq + '-' + bump++;
        if (a.slug && a.slug !== want) {
          stalePaths.push(artPathOf(a));
          a.prevSlugs = [a.slug].concat((Array.isArray(a.prevSlugs) ? a.prevSlugs : []).filter((x) => x && x !== a.slug && x !== want)).slice(0, 5);
          a.slug = want;
        }
      }
      next.push(a);
    }
    const msg = 'chore: 批量' + (op === 'remove' ? '删除 ' + removed + ' 篇' : (op === 'draft' ? '把 ' + changed + ' 篇转为草稿' : (op === 'publish' ? '发布 ' + changed + ' 篇' : (op === 'pin' ? '把 ' + changed + ' 篇置顶' : (op === 'unpin' ? '取消 ' + changed + ' 篇置顶' : (cat ? '把 ' + changed + ' 篇改成分类「' + cat + '」' : '把 ' + changed + ' 篇清空分类'))))));
    const w = await writeArticles(env, next, cur.sha, msg);
    if (!w.ok) return json({ ok: false, error: w.error }, 500);
    await purgeEdge(['/articles', '/articles.html', '/data/articles.json', '/sitemap.xml'].concat(stalePaths).concat(next.map(artPathOf)));
    await warmEdge('/data/articles.json', publicArticlesJson(next), 'application/json; charset=utf-8');
    return json({ ok: true, removed: removed, changed: changed, articles: next.map(publicArticle) });
  }

  if (body.action === 'add') {
    const c = checkArticle(body.article);
    if (!c.ok) return json({ ok: false, error: c.error }, 400);
    const pwd = c.clean.password;
    delete c.clean.password;
    if (c.clean.locked) {
      if (!pwd) return json({ ok: false, error: '加密文章要设置访问密码' }, 400);
      if (pwd.length < 4) return json({ ok: false, error: '访问密码至少 4 位' }, 400);
      c.clean.lock = await encryptBody(c.clean.body || '', pwd);
      c.clean.body = '';
    }
    if (list.length >= ARTICLES_MAX) return json({ ok: false, error: '文章最多 ' + ARTICLES_MAX + ' 篇，请先删除旧文章' }, 400);
    let id = String(Date.now());
    while (list.some((a) => a && String(a.id) === id)) id = String(Number(id) + 1);
    var catKeyNew = catKeyFrom(await readSite(env).then((x) => x.site).catch(() => null), c.clean.category);
    var baseSlug = c.clean.slug || catKeyNew + '/' + nextSeqOf(list, catKeyNew);
    var finalSlug = baseSlug;
    var dup = 2;
    while (list.some(function (x) { return x && x.slug === finalSlug; })) finalSlug = baseSlug + '-' + dup++;
    c.clean.slug = finalSlug;
    list.push(Object.assign({ id: id }, c.clean));
  } else {
    const id = body.id == null ? '' : String(body.id);
    const idx = list.findIndex((a) => a && String(a.id) === id);
    if (idx < 0) return json({ ok: false, error: '没有找到这篇文章' }, 404);
    if (body.action === 'remove') {
      // 删除单篇也要让「公开列表」失效：以前只清了这篇文章的页面，
      // /data/articles.json 里还挂着它（本地门禁看到幽灵，线上访客刷新也会看到）。
      await purgeEdge(['/articles', '/articles.html', '/data/articles.json', '/sitemap.xml', artPathOf(list[idx])]);
      const gone = list[idx];
      list.splice(idx, 1);
      try {
        await EDGE_CACHE.put(ART_TRASH_KEY, new Response(JSON.stringify({ at: Date.now(), index: idx, article: gone }), { headers: { "cache-control": "max-age=" + ART_TRASH_TTL } }));
      } catch (e) {}
    } else {
      const c = checkArticle(body.article);
      if (!c.ok) return json({ ok: false, error: c.error }, 400);
      const pwd = c.clean.password;
      delete c.clean.password;
      const prev = list[idx] || {};
      if (c.clean.locked) {
        if (pwd) {
          if (pwd.length < 4) return json({ ok: false, error: '访问密码至少 4 位' }, 400);
          c.clean.lock = await encryptBody(c.clean.body || '', pwd);
          c.clean.body = '';
        } else if (prev.lock && prev.lock.ct) {
          c.clean.lock = prev.lock;
          c.clean.body = '';
        } else {
          return json({ ok: false, error: '加密文章要设置访问密码' }, 400);
        }
      }
      var catKeyUp = catKeyFrom(await readSite(env).then((x) => x.site).catch(() => null), c.clean.category || prev.category);
    var wantSlug = c.clean.slug || prev.slug || catKeyUp + '/' + nextSeqOf(list, catKeyUp);
      var finalSlug2 = wantSlug;
      var dup2 = 2;
      while (list.some(function (x) { return x && x.slug === finalSlug2 && String(x.id) !== String(id); })) finalSlug2 = wantSlug + '-' + dup2++;
      c.clean.slug = finalSlug2;
      // 链接变了就记下旧地址（最多 5 个），旧地址由 serveArticlePage 301 到新地址
      var carried = Array.isArray(prev.prevSlugs) ? prev.prevSlugs.slice(0, 5) : [];
      if (prev.slug && prev.slug !== finalSlug2) {
        carried = [prev.slug].concat(carried.filter(function (x) { return x && x !== prev.slug && x !== finalSlug2; })).slice(0, 5);
      }
      if (carried.length) c.clean.prevSlugs = carried;
      list[idx] = Object.assign({ id: id }, c.clean);
      // 改完立刻清掉旧/新两个文章页的成品缓存，别让访客看到 60 秒前的旧标题
      await purgeEdge([artPathOf(prev), artPathOf(list[idx])]);
    }
  }

  const w = await writeArticles(env, list, cur.sha, 'chore: update articles');
  if (!w.ok) return json({ ok: false, error: w.error }, 500);
  await purgeEdge(['/articles', '/articles.html', '/data/articles.json']);
  await warmEdge('/data/articles.json', publicArticlesJson(list), 'application/json; charset=utf-8');
  return json({ ok: true, articles: list.map(publicArticle) });
}

async function readCount(key) {
  try {
    const hit = await EDGE_CACHE.match(key);
    if (!hit) return 0;
    const j = await hit.json();
    return Number(j && j.n) || 0;
  } catch (e) {
    return 0;
  }
}

async function bumpCount(key, ttl) {
  try {
    const n = (await readCount(key)) + 1;
    await EDGE_CACHE.put(key, new Response(JSON.stringify({ n: n }), {
      headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=' + (ttl || 86400) },
    }));
    return n;
  } catch (e) {
    return 0;
  }
}

// POST /api/article { id, password } → 返回正文（加密文章要密码）
async function handleArticleOpen(request, env) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') return json({ ok: false, error: '请求体必须是 JSON 对象' }, 400);
  const id = body.id == null ? '' : String(body.id);
  const password = body.password == null ? '' : String(body.password);
  const r = await readArticles(env);
  if (!r.ok) return json({ ok: false, error: r.error }, 502);
  const a = (r.articles || []).find((x) => x && String(x.id) === id);
  if (!a) return json({ ok: false, error: '没有找到这篇文章' }, 404);
  if (!a.locked) return json({ ok: true, body: a.body || '', locked: false });
  const ip = request.headers.get('cf-connecting-ip') || '0.0.0.0';
  const key = EDGE_KEY_BASE + '/__unlock/' + ip + '/' + todayBJ();
  const used = await readCount(key);
  if (used >= 30) {
    return json({ ok: false, error: '今天试密码次数已达 30 次，明天再试' }, 429);
  }
  const text = await decryptBody(a.lock, password);
  if (text == null) {
    await bumpCount(key);
    return json({ ok: false, error: '密码不对' }, 401);
  }
  return json({ ok: true, body: text, locked: true });
}

const ADMIN_PAGE = `<!doctype html>
<html lang='zh-CN'>
<head>
<meta charset='utf-8'>
<meta name='viewport' content='width=device-width,initial-scale=1'>
<meta name='robots' content='noindex'>
<title>网站管理后台</title>
<style>
*{box-sizing:border-box}
[hidden]{display:none!important}
:root{--bg:#f7f5ef;--card:#fff;--line:#e4ded1;--text:#1d2738;--muted:#5f6b7d;--brand:#a8730a;--side:#151d2a;--ok:#2f7d5b;--warn:#a8661a;--bad:#b73a32;--accent:#a8730a;--accent-soft:#f4eee1;--chip:#f4eee1;--accent-on:#fff;--fg:#1d2738;--radius:10px;--radius-sm:8px}
html,body{margin:0;min-height:100%}
body{font:15px/1.6 -apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;background:var(--bg);color:var(--text)}
#errBar{position:sticky;top:0;z-index:99;background:#fee2e2;color:#991b1b;border-bottom:1px solid #fca5a5;padding:10px 16px;font-size:13.5px;line-height:1.5}
#errBar b{font-weight:700}
#errBar code{background:#fff;border:1px solid #fecaca;border-radius:6px;padding:1px 6px;font-size:12px}
#gate{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;background:var(--side)}
.gbox{background:#fff;border:1px solid #3a4555;border-radius:12px;padding:28px;width:min(380px,100%);box-shadow:0 20px 60px rgba(0,0,0,.28)}
.gbox h1{margin:0 0 6px;font-size:22px}
.app{display:grid;grid-template-columns:224px minmax(0,1fr);min-height:100vh}
.side{background:var(--side);padding:20px 12px;position:sticky;top:0;height:100vh;height:100dvh;overflow-y:auto}
.brand{color:#f7f5ef;font-weight:700;font-size:16px;padding:0 10px 14px;border-bottom:1px solid #2b3545;margin-bottom:12px}
.brand small{display:block;color:#8c99ac;font-weight:400;font-size:11px;margin-top:2px}
.nav{display:block;width:100%;text-align:left;background:none;color:#c7ceda;border:0;border-radius:8px;padding:9px 12px;font:inherit;font-size:14px;cursor:pointer;min-height:40px;margin-bottom:2px}
.nav:hover{background:#222c3b;color:#fff}
.nav[aria-current=true]{background:var(--brand);color:#fff;box-shadow:none}
.main{padding:26px 32px 60px;min-width:0}
.bar{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:18px;flex-wrap:wrap}
.bar h1{margin:0;font-size:22px;letter-spacing:-.02em}
.bar .sub{color:var(--muted);font-size:13px}
.pane{max-width:1000px}
.intro{background:#fbf8f0;border:1px solid #ece4d4;border-left:3px solid var(--brand);color:#5e4a22;border-radius:8px;padding:10px 14px;font-size:13px;line-height:1.7;margin-bottom:16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:18px 20px;margin-bottom:16px;box-shadow:0 1px 2px rgba(29,39,56,.04);min-width:0}
.card h2{margin:0 0 2px;font-size:16px}
.card .desc{color:var(--muted);font-size:12.5px;margin:0 0 8px}
label{display:block;font-size:12.5px;color:#4b5565;margin:13px 0 5px;font-weight:600}
.hint{color:var(--muted);font-size:12px;margin-top:4px;font-weight:400}
input[type=text],input[type=password],input[type=url],input[type=date],textarea{width:100%;padding:9px 11px;border:1px solid #d4ccbb;border-radius:8px;font:inherit;font-size:14px;min-height:40px;background:#fff;color:var(--text)}
input:focus,textarea:focus{outline:0;border-color:var(--brand);box-shadow:0 0 0 3px rgba(168,115,10,.15)}
textarea{min-height:110px;resize:vertical}
textarea.code{font-family:Consolas,monospace;font-size:13px;min-height:180px}
button{background:var(--brand);color:#fff;border:0;border-radius:8px;padding:8px 16px;font:inherit;font-size:13.5px;font-weight:600;cursor:pointer;min-height:40px;box-shadow:none}
button:hover{background:#8c6106}
button.ghost{background:#fff;color:var(--text);border:1px solid #d4ccbb;box-shadow:none}
button.danger{background:var(--bad)}
button.small{padding:6px 12px;min-height:32px;font-size:13px}
button:disabled{opacity:.5;cursor:not-allowed}
.actions{display:flex;gap:10px;flex-wrap:wrap;margin-top:18px;align-items:center}
.kb-hint{margin-left:auto;color:var(--muted);font-size:12px;letter-spacing:.02em}
@media (max-width:560px){.kb-hint{display:none}}
.msg{color:var(--muted);font-size:14px}
.dirt{display:inline-block;margin-left:8px;padding:1px 7px;border-radius:999px;background:#fef3c7;color:#92400e;font-size:11.5px;font-weight:600;vertical-align:3px}
.dirt[hidden]{display:none}
.draft-badge{display:inline-block;margin-left:6px;padding:1px 6px;border-radius:6px;background:#fef3c7;color:#92400e;border:1px solid #fde68a;font-size:12px;font-weight:700}
.draft-bar{flex:1 1 100%;display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;margin:2px 0 0;padding:9px 12px;border:1px solid #fde68a;border-radius:10px;background:#fffbeb;font-size:12.5px;color:#92400e;line-height:1.6}
.lk-probe{display:none;margin-left:8px;padding:1px 7px;border-radius:999px;font-size:11.5px;font-weight:600}
.lk-probe.ok{display:inline-block;background:#dcfce7;color:#15803d;border:1px solid #bbf7d0}
.probe-at{color:var(--muted);font-size:12px;margin-left:8px}
.lk-probe.bad{display:inline-block;background:#fee2e2;color:#b91c1c;border:1px solid #fecaca}
.draft-bar[hidden]{display:none}
.draft-bar>span{flex:1 1 100%;min-width:0}
.save-msg{display:flex;flex-wrap:wrap;align-items:center;gap:2px 6px;margin-left:10px;font-size:12.5px;line-height:1.7;color:var(--muted)}
.save-msg.ok{color:#15803d}
.tickwarn{margin:2px 0 12px;font-size:12.5px;line-height:1.7;color:var(--bad)}
.tickwarn::before{content:"⚠ ";font-weight:700}
.beianstate{margin:6px 0 2px;font-size:12.5px;line-height:1.7;color:var(--muted)}
.beianstate.bad{color:var(--bad)}
.themestate{margin:8px 0 2px;font-size:12.5px;line-height:1.7;color:var(--muted)}
.themestate .linkbtn{margin:0 0 0 4px;padding:0 2px;border:0;background:none;color:var(--accent);font:inherit;font-weight:700;text-decoration:underline;text-underline-offset:2px;cursor:pointer}
.themestate .linkbtn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
@media (prefers-reduced-motion: reduce){*,*::before,*::after{animation-duration:.001ms!important;animation-iteration-count:1!important;transition-duration:.001ms!important;scroll-behavior:auto!important}}
.save-msg.err{color:var(--bad)}
.row-actions a.small{display:inline-flex;align-items:center;min-height:30px;padding:0 9px;border:1px solid var(--line);border-radius:8px;background:#fff;color:var(--fg);text-decoration:none;font-size:12.5px}
.row-actions a.small:hover{border-color:var(--accent);color:var(--accent)}
.row-actions a.small:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
.nav-open.off{opacity:.45;cursor:not-allowed;border-style:dashed}
.save-msg .linkbtn{margin:0;padding:0 2px;min-height:0;border:0;background:none;color:inherit;font:inherit;font-weight:700;text-decoration:underline;text-underline-offset:2px;cursor:pointer;box-shadow:none}
.save-msg .linkbtn:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:4px}
.toggle{display:flex;align-items:center;gap:10px;margin:4px 0 2px;font-weight:600;color:var(--text)}
.toggle input{width:20px;height:20px;margin:0}
table{width:100%;border-collapse:collapse}
th,td{text-align:left;padding:9px 8px;border-bottom:1px solid var(--line);font-size:13.5px;vertical-align:top;word-break:normal;overflow-wrap:anywhere}
th{white-space:nowrap}
tbody tr:nth-child(even){background:#fcfdff}
tbody tr:hover{background:#f6f9fc}
th{color:var(--muted);font-weight:700;font-size:11.5px;letter-spacing:.04em}
.empty{color:var(--muted);padding:18px 0;text-align:center;font-size:14px}
.empty-card{padding:26px 18px;margin:6px 0;border:1px dashed var(--line);border-radius:8px;background:#fbfaf6;text-align:center}
.empty-card b{display:block;font-size:15px;color:var(--ink);margin-bottom:6px}
.empty-card p{margin:0 0 14px;color:var(--muted);font-size:13px;line-height:1.7}
.empty-card .btn{display:inline-flex}
td>.empty-card{margin:0}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-top:14px}
.stat{background:#fbfaf6;border:1px solid var(--line);border-radius:8px;padding:11px 13px}
.stat b{display:block;font-size:12px;color:var(--muted);font-weight:500}
.stat span{font-size:15px;font-weight:600}
.dot{display:inline-block;width:10px;height:10px;border-radius:50%;background:#94a3b8;margin-right:8px;vertical-align:middle}
.dot.ok{background:var(--ok)}
.dot.bad{background:#e11d48}
.dot.warn{background:var(--warn)}
.dot.bad{background:var(--bad)}
.faq-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.6fr) auto;gap:8px;align-items:start;margin-top:10px}
.faq-row textarea{min-height:70px}
.err{color:var(--bad);font-size:13px;min-height:18px;margin-top:8px}
    .field-warn{font-size:12px;line-height:1.5;margin:6px 0 0;color:var(--muted);min-height:16px}
    .field-warn.bad{color:var(--warn,#b45309)}
.toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);max-width:calc(100% - 32px);padding:10px 18px;border-radius:10px;background:#1f2937;color:#fff;font-size:14px;display:none;z-index:50}
.toast.show{display:block}
.toast.ok{background:var(--ok)}
.toast.err{background:var(--bad)}
/* ---- 导航分组 / 徽标 ---- */
.navgroup{font-size:11px;letter-spacing:.08em;color:#94a3b8;margin:16px 0 6px;padding:0 14px}
.navgroup:first-of-type{margin-top:6px}
.nav-badge{display:inline-block;min-width:20px;margin-left:8px;padding:0 6px;border-radius:999px;background:rgba(255,255,255,.16);font-size:11px;line-height:18px;text-align:center;vertical-align:middle;font-weight:500}
.nav[aria-current=true] .nav-badge{background:rgba(255,255,255,.3)}
/* ---- 卡片头 / 工具条 ---- */
.card-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:6px}
.toolbar{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:14px}
.toolbar input[type=text]{max-width:320px}
.main a.ghost{display:inline-flex;align-items:center;justify-content:center;height:30px;padding:0 10px;border:1px solid var(--line);border-radius:8px;background:#fff;color:var(--text);text-decoration:none;font-size:12.5px;line-height:1;vertical-align:middle}
.main a.ghost:hover{border-color:#c7d2fe;color:var(--accent)}
.secret{display:flex;gap:8px;align-items:center}
.secret input{flex:1;min-width:0}
.secret .ghost{flex:none}
.row-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:10px 0 4px}
    /* ---- 广告位 ---- */
    .ad-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(330px,1fr));gap:14px;margin-bottom:14px}
    .ad-card{margin:0}
    .ad-card .hint{margin:2px 0 8px}
    .ad-code{min-height:96px;margin-top:6px}
    code.slot-id{font-size:11px;padding:2px 6px;border-radius:6px;background:#f1f5f9;color:#475569;font-weight:600}
    .ticker-card{margin-bottom:18px}
    .grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;margin:10px 0}
    label.field{display:block;font-size:12.5px;color:var(--muted);font-weight:600}
    label.field input,label.field textarea{display:block;margin-top:6px;width:100%}
    .ad-sec{display:flex;align-items:baseline;gap:10px;margin:22px 0 10px}
    .vf-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;margin-top:10px}
    .ad-sec b{font-size:15px}
    .ad-sec span{font-size:12px;color:var(--muted)}
    .ad-card .ad-title{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
    .ad-click{display:block;margin-top:12px;padding-top:10px;border-top:1px dashed var(--line)}
    .ad-click-t{display:block;font-size:12px;color:var(--muted);font-weight:700;margin-bottom:6px}
    .ad-click input,.ad-click textarea{display:block;width:100%;font-size:13px;margin-bottom:6px}
    .every-input{width:66px;padding:4px 8px;margin:0 4px;font-weight:700;text-align:center}
    .ad-note{display:flex;gap:10px;align-items:flex-start;font-size:12.5px;color:var(--muted);margin-top:8px}
    .ad-note b{color:var(--text)}
    /* ---- 导航页后台 ---- */
    .nav-table tr.bad td{background:#fff7ed}
    .nav-err{display:block;color:#b45309;font-size:11.5px;margin-top:3px}
    .nav-err[hidden]{display:none}
    .nav-errsum{color:#b45309;font-size:13px;margin-left:6px}
    .nav-errt td{background:#fff7ed;color:#b45309;font-size:12.5px;padding:5px 12px;border-top:0}
    .nav-errsum[hidden]{display:none}
    .nav-toolbar{display:flex;gap:12px;align-items:center;margin-bottom:14px;padding:12px 14px}
    .nav-toolbar input{flex:1 1 260px;max-width:420px}
    .nav-stat,.nav-cnt{font-size:12px;color:var(--muted);font-weight:600;white-space:nowrap}
    #navAdmin .card{margin-bottom:14px}
    #navAdmin .nav-g .card-head{margin-bottom:10px;align-items:flex-start}
    .nav-table td{padding:8px 8px;vertical-align:middle}
    .nav-table td.cell-name .nm{display:flex;align-items:center;gap:8px}
    .ic-prev{width:24px;height:24px;border-radius:6px;object-fit:contain;background:#f8fafc;border:1px solid var(--line);flex:none}
    .ic-none{display:inline-flex;align-items:center;justify-content:center;color:#cbd5e1;font-size:12px}
    .nav-table input{width:100%;font-size:12.5px;padding:6px 8px}
    .nav-table td{overflow:hidden;text-overflow:ellipsis}
  .nav-meta{margin-top:6px;font-size:11.5px;color:var(--muted)}
  .nav-meta summary{cursor:pointer;font-weight:600;line-height:1.8}
  .nav-meta label{display:block;margin-top:5px;font-size:11px;font-weight:600}
  .nav-meta input{margin-top:2px}
    @media (max-width:900px){
      .nav-table{table-layout:auto}
      .nav-table thead th{width:auto}
      .nav-table td{overflow:visible}
    }
    .row-actions{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
    #navImpDlg{width:min(720px,calc(100% - 28px))}
    #navImpDlg textarea{min-height:220px;font-family:ui-monospace,Consolas,monospace}
    #navImpDlg .desc{color:var(--muted);font-size:13px;margin:6px 0 10px}
  #navImpDlg .imp-prev{margin-top:10px;max-height:200px;overflow:auto;border:1px solid var(--line);border-radius:10px;background:#fbfaf7}
  #navImpDlg .imp-prev table{width:100%;border-collapse:collapse;font-size:12.5px}
  #navImpDlg .imp-prev th,#navImpDlg .imp-prev td{padding:6px 8px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
  #navImpDlg .imp-prev th{background:#f1ede5;font-weight:600;white-space:nowrap}
  #navImpDlg .ip-ok{color:#15803d}
  #navImpDlg .ip-dup{color:#b45309}
  #navImpDlg .ip-bad{color:#b91c1c}
  #navImpDlg .imp-sum{margin:8px 0 0;font-size:13px;color:var(--muted)}
    .nav-g-head{display:flex;gap:8px;flex-wrap:wrap;flex:1;min-width:0}
    .nav-g-head input{max-width:260px}
    #navAdmin td input{font-size:13px;padding:7px 9px}
    #navAdmin table{margin-top:6px}
/* ---- 单选卡片（布局设置） ---- */
.choice-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(224px,1fr));gap:10px;margin:10px 0 4px}
.choice{display:flex;flex-wrap:wrap;align-items:center;gap:10px;border:1px solid var(--line);border-radius:12px;padding:12px 14px;margin:0;cursor:pointer;background:#fff;font-weight:600;color:var(--text)}
.choice:hover{border-color:#94a3b8}
.choice input{width:18px;height:18px;margin:0;flex:none}
.choice:has(input:checked){border-color:var(--brand);background:#eff6ff;box-shadow:0 0 0 1px var(--brand) inset}
.choice .sw{display:inline-flex;gap:4px;margin-right:10px;vertical-align:middle;flex:none}
.choice .sw i{width:15px;height:15px;border-radius:5px;display:block;border:1px solid rgba(0,0,0,.08)}
.choice-t{display:flex;flex-direction:column;font-size:14px;flex:1 1 100%;margin-top:2px}
.lp{display:flex;gap:3px;width:34px;height:20px;align-items:stretch;flex:none}
.lp i{flex:1;min-width:0;border-radius:2px;background:currentColor;opacity:.26}
.lp-hint i{border:1px dashed currentColor;background:transparent;opacity:.5}
.choice:has(input:checked) .lp i{opacity:.5}
.choice-t b{font-weight:400;font-size:12px;color:var(--muted);margin-top:2px}
/* ---- 状态清单 / 键值 ---- */
.status-list{display:grid;gap:8px;margin-top:8px}
.status-item{display:flex;align-items:center;gap:10px;border:1px solid var(--line);border-radius:10px;padding:10px 12px;font-size:14px}
.status-item>b{flex:0 0 auto;white-space:nowrap}
.status-item>span:not(.dot){min-width:0;flex:1 1 auto}
.status-item .dot{margin:0}
.status-item small{color:var(--muted);margin-left:auto;font-size:12px;text-align:right}
.steps{margin:0;padding-left:20px;color:var(--muted);font-size:13px;line-height:1.9}
.steps code{font-size:12px}
.kv{display:grid;grid-template-columns:132px minmax(0,1fr);gap:10px;padding:11px 0;border-bottom:1px solid var(--line);font-size:14px}
.kv:last-child{border-bottom:0;padding-bottom:0}
.kv b{font-family:Consolas,ui-monospace,monospace;font-size:13px}
.kv span{color:#334155}
.raw{margin-top:8px}
    .raw summary{cursor:pointer;font-size:12px;color:#64748b}
    .raw pre{margin:6px 0 0;padding:8px 10px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;font-size:11.5px;white-space:pre-wrap;word-break:break-all;max-height:180px;overflow:auto}
    .toggle.inline{display:inline-flex;align-items:center;gap:6px;font-size:13px;color:#475569;white-space:nowrap}
    .serp{margin-top:6px;padding:12px 14px;border:1px solid #e5e7eb;border-radius:12px;background:#fff}
  .serp-t{font-size:17px;line-height:1.35;color:#1a0dab;font-weight:500;margin-bottom:2px}
  .serp-u{font-size:12.5px;color:#15803d;margin-bottom:4px;word-break:break-all}
  .serp-d{font-size:13px;line-height:1.6;color:#4b5563}
  .cnow{margin-top:4px;font-size:12px;color:#64748b}
  .cnow.cwarn{color:#b91c1c}
    .ad-acts{display:flex;align-items:center;gap:10px;margin-top:8px}
  .ad-acts-t{font-size:12px;color:var(--muted)}
  .ad-prev-wrap{padding:18px 22px 24px;overflow:auto}
  .ad-prev-wrap .card{margin:0}
    .qrprev{display:flex;gap:14px;align-items:center;margin:8px 0 12px}
  .qrprev img{width:108px;height:108px;object-fit:contain;border:1px solid var(--line);border-radius:10px;background:#fff;padding:6px}
  .tr-out{display:grid;gap:10px;margin-top:14px}
.tr-box{border:1px solid var(--line);border-radius:10px;padding:12px 14px;font-size:14px;background:#f8fafc}
.tr-box h4{margin:0 0 6px;font-size:12px;color:var(--muted);font-weight:600}
.tr-box p{margin:0;color:var(--text);word-break:break-word;line-height:1.6}
.tr-bad{border-color:#fecaca;background:#fef2f2}
.tr-next{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;margin-top:8px;padding:10px 12px;border:1px dashed var(--line);border-radius:10px;background:#fff;font-size:13px}
.tr-next b{flex:0 0 auto;font-size:12px;color:var(--muted)}
.tr-next span{flex:1 1 180px;min-width:0;color:var(--muted)}
.tr-next a{color:var(--accent);font-weight:600;text-decoration:underline;text-underline-offset:2px}
.tr-next a:focus-visible{outline:2px solid var(--accent-ink,var(--accent));outline-offset:2px}
.ick-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.ick-row input{flex:1 1 260px;min-height:38px}
.ick-out{margin-top:10px}
.ick-list{display:flex;flex-direction:column;gap:6px}
.ick-i{display:flex;gap:10px;font-size:13px;line-height:1.7}
.ick-i>b{flex:0 0 104px;color:var(--muted);font-weight:600}
.ick-i>span{flex:1 1 auto;min-width:0;word-break:break-all}
.ick-i.bad>span{color:var(--bad)}
.ick-i.good>span{color:#15803d}
.ick-links{display:flex;flex-wrap:wrap;gap:6px 12px;margin-top:10px;padding-top:8px;border-top:1px dashed var(--line);font-size:13px}
.ick-links{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.ick-links a{display:inline-flex;align-items:center;justify-content:center;min-height:40px;padding:0 10px;text-align:center;border-radius:10px;background:var(--chip);color:var(--fg);text-decoration:none}
.ick-act{white-space:nowrap}
.ick-act .mini{margin:2px 6px 2px 0}
.dg{margin-top:8px;padding:10px 12px;border-radius:10px;font-size:13px;line-height:1.7}
.dg-ok{background:#ecfdf5;border:1px solid #a7f3d0}
.dg-warn{background:#fffbeb;border:1px solid #fde68a}
.dg-fail{background:#fef2f2;border:1px solid #fecaca}
.dg .btn.small{margin-top:6px}
.sub-dry{margin:8px 0 6px;padding:7px 10px;border-radius:9px;background:#fef3c7;border:1px solid #f5cfae;color:#92400e;font-size:12.5px;font-weight:600}
.sub-sum{margin-top:6px;font-weight:600}
.dg-bad{color:#b91c1c}
.cron-tok{margin:10px 0 12px;padding:12px;border:1px dashed var(--line);border-radius:12px}
.cron-tok label{font-size:13px;font-weight:600;display:block;margin-bottom:6px}
.cron-snip{background:#0f172a;color:#e2e8f0;font-size:12px;line-height:1.6;padding:12px;border-radius:10px;overflow:auto;max-height:260px;margin:8px 0}
.ick-trend{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:10px 0 4px}
.ick-tag{font-size:12px;padding:3px 9px;border-radius:999px;background:var(--chip);color:var(--muted);white-space:nowrap}
.ick-tag.bad{background:#fee2e2;color:#991b1b}
.ick-tag.ok{background:#dcfce7;color:#166534}
@media (max-width:480px){
  .ick-i{display:block}
  .ick-act{white-space:nowrap}
  .ick-act .mini{margin-right:6px}
  .ick-i>b{display:block;margin-bottom:2px}
  .ick-i>span{display:block}
  .ick-row{flex-direction:column;align-items:stretch}
  .ick-row input{flex:1 1 auto}
  .ick-row #ickRun{width:100%;min-height:42px}
    .ick-why{margin-top:8px}
}
@media (max-width:760px){
  #ickLogBox table{display:block;width:100%;min-width:0;table-layout:auto}
  #ickLogBox thead{display:none}
  #ickLogBox th{display:none}
  #ickLogBox tr:has(th){display:none;border:0;padding:0;margin:0}
  #ickLogBox tr{display:block;border:1px solid var(--line);border-radius:12px;padding:10px 12px;margin:0 0 10px;background:#fff}
  #ickLogBox tr.ick-det td{background:var(--chip);color:var(--muted);font-size:12px;line-height:1.7;padding:8px 10px}
  #ickLogBox tr.ick-det[hidden]{display:none}
  #ickLogBox td{display:block;width:auto;border:0;padding:2px 0;white-space:normal;word-break:break-all;font-size:12.5px}
  #ickLogBox td::before{content:"";display:inline-block;min-width:70px;color:var(--muted);font-weight:600}
  #ickLogBox td:nth-child(1)::before{content:"时间"}
  #ickLogBox td:nth-child(2)::before{content:"路径"}
  #ickLogBox td:nth-child(3)::before{content:"状态"}
  #ickLogBox td:nth-child(4)::before{content:"sitemap"}
  #ickLogBox td:nth-child(5)::before{content:"和上次比"}
  #ickLogBox td:nth-child(6){margin-top:8px;padding-top:8px;border-top:1px dashed var(--line)}
  #ickLogBox td:nth-child(6)::before{content:"动作";display:block;margin-bottom:4px}
  #ickLogBox .mini{min-height:40px;min-width:76px;padding:0 12px}
}
.ick-batch{margin-top:12px;border-top:1px dashed var(--line);padding-top:10px}
.ick-hint{margin:8px 0 0;font-size:12.5px;color:var(--muted)}
.ick-batch summary{cursor:pointer;font-size:13px;color:var(--muted);font-weight:600}
.ick-batch textarea{width:100%;margin-top:8px;min-height:84px;font:inherit;font-size:13px;padding:8px 10px;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--text)}
.ick-batch .ick-row{margin-top:8px}
.ick-sum{margin:10px 0 0;font-size:12.5px;line-height:1.7;color:var(--muted)}
.ick-actions{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:8px 0}
.ick-only{display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--muted)}
.ick-empty{margin:8px 0 0}
.ick-badmsg{font-size:12.5px;color:var(--ok,#15803d)}
.ick-tw{margin-top:8px;overflow-x:auto;mask-image:linear-gradient(90deg,#000 0,#000 calc(100% - 18px),transparent 100%)}
  .ick-tw.at-end{mask-image:none}
.ick-tw table{width:100%;border-collapse:collapse;font-size:12.5px}
.ick-tw th,.ick-tw td{padding:6px 8px;border-bottom:1px solid var(--line);text-align:left;white-space:nowrap}
.ick-tw td.path{white-space:normal;word-break:break-all;min-width:96px;max-width:130px}
.ick-tw .bad{color:var(--bad)}
.ick-tw .good{color:#15803d}
.ick-tw .dim{color:var(--muted)}
.sgroup{margin-top:10px}
.sgroup:first-child{margin-top:0}
.sgh{display:block;margin:0 0 6px;font-size:12px;font-weight:600;color:var(--muted);letter-spacing:.03em}
/* ---- 宽弹窗（写文章） ---- */
dialog.wide{width:min(1120px,calc(100% - 24px));max-height:calc(100dvh - 24px);padding:0;overflow:hidden}
dialog.wide[open]{display:grid;grid-template-rows:auto minmax(0,1fr)}
dialog.wide.full{width:calc(100% - 16px);max-height:calc(100dvh - 16px)}
.dlg-head{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-start;gap:12px;padding:16px 22px;border-bottom:1px solid var(--line)}
.dlg-head h2,.dlg-head h3{margin:0 0 2px}
.dlg-head .msg{margin:0;font-size:13px}
.dlg-head-actions{display:flex;gap:8px;flex:none}
.art-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,.92fr);min-height:0}
.art-grid.preview-off{grid-template-columns:minmax(0,1fr)}
.art-grid.preview-off .art-prev-col{display:none}
.art-col{padding:16px 22px 0;overflow:auto;max-height:none;display:flex;flex-direction:column}
.art-col>.actions{position:sticky;bottom:0;margin-top:auto;padding:12px 0 16px;background:#fff;border-top:1px solid var(--line);z-index:2}
    .body-stats{font-size:12px;color:var(--muted);margin:2px 0 8px}
    .body-outline{margin:0 0 10px;font-size:13px}
    .body-outline summary{cursor:pointer;color:var(--muted)}
    .bo-item{display:block;width:100%;text-align:left;background:none;border:0;padding:4px 0;color:var(--accent);cursor:pointer;font-size:13px}
    .bo-item:hover{text-decoration:underline}
    .bo-lv3{padding-left:16px}
    .art-body{min-height:min(44vh,420px);font-family:Consolas,ui-monospace,monospace;font-size:13px;line-height:1.6}
.art-prev-col{border-left:1px solid var(--line);background:#f8fafc;display:flex;flex-direction:column;min-height:0}
.art-prev-head{padding:10px 16px;font-size:12px;color:var(--muted);border-bottom:1px solid var(--line);font-weight:600}
.prev-card{border:1px solid var(--line);border-radius:12px;padding:12px 14px;margin:0 0 14px;background:#fff}
.prev-card .pc-cover{width:100%;height:96px;border-radius:9px;object-fit:cover;display:block;margin-bottom:10px;background:var(--chip)}
.prev-card .pc-title{font-size:16px;font-weight:650;line-height:1.45;margin:0 0 6px;color:var(--fg)}
.prev-card .pc-sum{font-size:13px;line-height:1.6;color:var(--muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;margin:0 0 8px;word-break:break-word}
.prev-card .pc-meta{display:flex;flex-wrap:wrap;gap:6px;font-size:12px;color:var(--muted)}
.prev-card .pc-meta b{font-weight:600;color:var(--fg)}
.prev-card .pc-tag{background:var(--chip);border-radius:999px;padding:2px 8px}
.prev-card .pc-empty{color:var(--warn,#b45309)}
.art-prev{padding:16px 18px;overflow:auto;flex:1;min-height:0;font-size:14px;line-height:1.75}
.art-prev h1,.art-prev h2,.art-prev h3{margin:14px 0 8px;font-size:17px;line-height:1.35}
.art-prev p{margin:8px 0}
.art-prev pre{background:#0f172a;color:#e2e8f0;padding:10px 12px;border-radius:8px;overflow:auto;font-size:12px}
.art-prev code{font-family:Consolas,ui-monospace,monospace;font-size:.92em}
.art-prev img{max-width:100%;border-radius:8px}
.art-prev blockquote{margin:8px 0;padding-left:12px;border-left:3px solid var(--line);color:var(--muted)}
    .art-prev .md-table{overflow-x:auto;margin:10px 0;border-radius:8px}
    .art-prev table{border-collapse:collapse;width:100%;font-size:13px}
    .art-prev th,.art-prev td{border:1px solid var(--line);padding:6px 9px;text-align:left;vertical-align:top;overflow-wrap:anywhere}
    .art-prev thead th{background:#f8fafc;font-weight:600;white-space:nowrap}
    .art-prev tbody tr:nth-child(even){background:rgba(15,23,42,.02)}
    .art-prev li.md-task{list-style:none;margin-left:-18px}
    .art-prev li.md-task input{margin-right:6px;vertical-align:-1px}
.field-row{display:grid;grid-template-columns:minmax(0,1fr) 190px;gap:12px;align-items:start}
@media (max-width:900px){
.art-grid{grid-template-columns:1fr}
.art-prev-col{border-left:0;border-top:1px solid var(--line)}
.art-col{max-height:none}
.art-prev{max-height:320px}
.field-row{grid-template-columns:1fr}
.kv{grid-template-columns:1fr}
.dlg-head{padding:14px 16px}
.art-col{padding:14px 16px 18px}
}

dialog{border:0;border-radius:16px;padding:24px;width:min(480px,calc(100% - 32px));color:var(--text);background:#fff;box-shadow:0 20px 60px rgba(0,0,0,.25)}
dialog::backdrop{background:rgba(15,23,42,.5)}
dialog h2,dialog h3{margin:0 0 4px;font-size:18px}
@media (max-width:760px){
.app{grid-template-columns:1fr}
.side{position:sticky;top:0;height:auto;z-index:10;padding:0;display:flex;overflow-x:auto;background:var(--side);-webkit-overflow-scrolling:touch}
.brand{display:none}
.nav{width:auto;flex:none;border-radius:0;white-space:nowrap;padding:14px 16px;min-height:50px;margin:0}
.nav[aria-current=true]{background:var(--brand)}
.main{padding:18px 14px 48px}
.bar h1{font-size:20px}
.card{padding:16px}
.faq-row{grid-template-columns:1fr}
dialog{width:calc(100% - 24px);max-width:calc(100vw - 24px)}
/* 手机：对话框不许比屏幕宽（写在 .art-grid 里的 minmax(320px,…) 会把 dialog 撑到 464px） */
dialog, dialog.wide, dialog.wide.full{min-width:0}
.art-grid{min-width:0}
.art-grid > *{min-width:0}
@media (max-width:760px){
  dialog, dialog.wide, dialog.wide.full{width:100vw;max-width:100vw;max-height:100dvh;border-radius:0}
  dialog.wide[open]{grid-template-rows:auto minmax(0,1fr)}
  .art-grid{grid-template-columns:minmax(0,1fr)}
}
}


/* ===== 移动端（≤760px）密度收敛 ===== */
@media (max-width:760px){
  .grid2{grid-template-columns:1fr}
  .ad-grid{grid-template-columns:1fr}
  .art-grid{grid-template-columns:1fr}
  .stats{grid-template-columns:repeat(2,minmax(0,1fr))}
  .pane{max-width:none}
  .card{padding:14px 14px 16px}
  th,td{padding:6px 8px;font-size:12.5px}
  .bar h1{font-size:19px}
  .bar .sub{font-size:12px}
  #navAdmin td input{font-size:12.5px;padding:6px 8px}
}
/* ===== UI v2：更干净的后台外观（后置覆盖，不动原有规则） ===== */
body{background:radial-gradient(900px 420px at 88% -8%,#e8effb 0%,#f5f7fb 55%,#f5f7fb 100%)}
.app{grid-template-columns:246px minmax(0,1fr)}
.side{background:linear-gradient(180deg,#0b1220 0%,#0d1a2f 100%);padding:22px 14px 28px;border-right:1px solid #16233a}
.brand{font-size:18px;letter-spacing:.2px;padding:2px 12px 16px;border-bottom:1px solid #1b2942;margin-bottom:14px;display:flex;flex-direction:column;gap:2px}
.brand small{font-size:11.5px;letter-spacing:.12em;text-transform:uppercase;color:#5b7291}
.nav{border-radius:12px;padding:11px 14px;font-size:14.5px;color:#a9bad2;transition:background .15s,color .15s,transform .1s;display:flex;align-items:center;gap:8px;justify-content:flex-start}
.nav:hover{background:#16233a;color:#fff}
.nav[aria-current=true]{background:linear-gradient(135deg,#2563eb,#1d4ed8);color:#fff;box-shadow:0 8px 18px rgba(37,99,235,.35)}
.navgroup{color:#5b7291;margin:18px 0 6px;padding:0 14px;font-size:10.5px;letter-spacing:.14em;text-transform:uppercase}
.main{padding:30px 40px 80px}
.bar{margin-bottom:22px;padding-bottom:16px;border-bottom:1px solid #e8edf6}
.bar h1{font-size:26px;letter-spacing:-.5px}
.bar .sub{font-size:13.5px;margin-top:2px}
.pane{max-width:1080px}
.intro{background:linear-gradient(180deg,#f2f7ff,#eef5ff);border:1px solid #dbe8fd;border-left:3px solid #2563eb;color:#1e3a8a;border-radius:14px;padding:13px 18px;font-size:13.5px;line-height:1.75;margin-bottom:20px}
.card{border-radius:18px;border:1px solid #e8edf6;box-shadow:0 2px 10px rgba(15,23,42,.045);padding:24px;margin-bottom:20px}
.card h2{font-size:17.5px;letter-spacing:-.2px}
.card .desc{font-size:12.5px;line-height:1.7}
label{font-size:12.5px;letter-spacing:.01em;color:#41546d;margin:16px 0 6px}
input[type=text],input[type=password],input[type=url],input[type=date],input[type=number],textarea,select{background:#f8fafc;border:1px solid #dde5f1;border-radius:12px;padding:11px 13px;font-size:14.5px;transition:border-color .15s,box-shadow .15s,background .15s}
input[type=text]:hover,textarea:hover,input[type=url]:hover,input[type=number]:hover{background:#fff;border-color:#c8d6ea}
input:focus,textarea:focus,select:focus{outline:0;background:#fff;border-color:#2563eb;box-shadow:0 0 0 4px rgba(37,99,235,.14)}
textarea.code{border-radius:12px;background:#f8fafc;font-size:12.5px}
button{border-radius:12px;padding:10px 20px;min-height:42px;font-weight:600;letter-spacing:.01em;box-shadow:0 6px 14px rgba(37,99,235,.22);background:linear-gradient(135deg,#2563eb,#1d4ed8)}
button:hover{filter:brightness(1.05)}
button.ghost{background:#fff;color:#334155;border:1px solid #dbe3ef;box-shadow:none;font-weight:500}
button.ghost:hover{background:#f8fafc;border-color:#c2d3ea;color:#0f172a}
button.danger{background:linear-gradient(135deg,#ef4444,#dc2626);box-shadow:0 6px 14px rgba(220,38,38,.24)}
button.small{min-height:34px;padding:6px 14px;border-radius:10px}
.actions{margin-top:20px;padding-top:16px;border-top:1px dashed #e8edf6}
.card>.actions:first-child,.card .actions:first-child{padding-top:0;border-top:0}
.toggle{font-weight:600;font-size:14px}
.toggle input{accent-color:#2563eb;width:18px;height:18px}
table{border-radius:14px;overflow:hidden}
th{font-size:11.5px;letter-spacing:.08em;text-transform:uppercase;color:#7b8ba4;background:#f8fafc;border-bottom:1px solid #e8edf6;padding:11px 10px}
td{padding:11px 10px}
tr:hover td{background:#fafcff}
.stats{gap:14px}
.stat{background:linear-gradient(180deg,#fff,#f8fafc);border:1px solid #e8edf6;border-radius:14px;padding:14px 16px;box-shadow:0 1px 3px rgba(15,23,42,.04)}
.stat b{font-size:11.5px;letter-spacing:.06em;text-transform:uppercase;color:#7b8ba4}
.stat span{font-size:15.5px;font-weight:600}
.kv{border-bottom:1px dashed #eef2f9;padding:11px 0;font-size:13.5px}
.kv b{color:#334155}
.kv:last-child{border-bottom:0}
.raw pre{background:#f8fafc;border-radius:10px}
.tr-box{border-radius:12px;border:1px solid #e4eaf4;background:#f8fafc;padding:13px 16px;font-size:13.5px;line-height:1.7}
.tr-box.tr-bad{background:#fef2f2;border-color:#fecaca;color:#991b1b}
.status-list .status-item{border-radius:12px;padding:10px 14px;background:#f8fafc;border:1px solid #eef2f9}
.choice{border-radius:14px;padding:14px 16px;background:#f8fafc}
.choice:has(input:checked){background:#eff6ff;border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.1)}
dialog{border-radius:20px;box-shadow:0 30px 80px rgba(2,6,23,.35)}
::-webkit-scrollbar{width:10px;height:10px}
::-webkit-scrollbar-thumb{background:#c9d6e8;border-radius:8px;border:2px solid transparent;background-clip:content-box}
::-webkit-scrollbar-track{background:transparent}
#artTbody td:last-child{white-space:normal}
  /* 手机端：文章表格变卡片（摘要不再被挤成 44px 竖条） */
  @media (max-width:760px){
    #pane-articles table thead{display:none}
    #pane-articles .card:has(#artTbody){overflow-x:visible}
    #artTbody tr{display:grid;grid-template-columns:auto minmax(0,1fr);gap:3px 10px;padding:12px 13px;margin-bottom:10px;border:1px solid var(--line);border-radius:14px;background:#fff;box-shadow:0 1px 2px rgba(15,23,42,.04)}
    #artTbody td{display:block;border:0;padding:0;min-width:0;white-space:normal}
    #artTbody td:nth-child(1){grid-column:1;grid-row:1;align-self:center}
    #artTbody td:nth-child(2){grid-column:2;grid-row:1;font-size:11.5px;color:var(--muted);letter-spacing:.02em}
    #pane-articles #artTbody td:nth-child(3){grid-column:1 / -1;grid-row:2;font-size:15px;font-weight:600;line-height:1.5}
    #artTbody td:nth-child(4){grid-column:1 / -1;grid-row:3;font-size:12.5px;color:var(--muted);line-height:1.6;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
    #pane-articles table{min-width:0;width:100%;table-layout:auto}
    #pane-articles #artTbody td:nth-child(5){grid-column:1 / -1;grid-row:4;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));grid-auto-rows:44px;gap:6px;margin-top:8px;text-align:left}
    #pane-articles #artTbody td:nth-child(5)>*{min-width:0;min-height:44px;height:auto;margin:0;padding:0 6px;display:inline-flex;align-items:center;justify-content:center;white-space:nowrap;box-sizing:border-box}
  }
.faq-row{grid-template-columns:minmax(0,1fr) minmax(0,1.7fr) 64px;align-items:start}
.faq-row textarea{min-height:96px;line-height:1.65}
.faq-row>button{align-self:center;min-height:36px;padding:6px 12px}
#faqList .faq-row+.faq-row{margin-top:12px;padding-top:12px;border-top:1px dashed #eef2f9}
#pane-articles #artTbody td:nth-child(5) button{display:inline-flex;vertical-align:middle;margin:0}
.artpager{display:flex;gap:10px;align-items:center;justify-content:flex-end;margin-top:10px}
.artpager .msg{color:#64748b;font-size:13px}
#pane-articles #artTbody td:nth-child(5) button:last-child{margin-right:0}
#artTbody td{vertical-align:middle}
#artTbody .art-title{font-weight:600}
#pane-articles #artTbody td{padding-top:7px;padding-bottom:7px}
#pane-articles #artTbody .artcatrow{display:inline-block;margin:2px 8px 0 0;vertical-align:middle}
#pane-articles #artTbody .artcat{padding:2px 7px;min-height:28px;font-size:12px}
#pane-articles #artTbody .slugline{display:inline-block;margin-top:2px;vertical-align:middle;max-width:52ch;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 桌面文章表：给摘要稳定列宽，避免自动布局把摘要压成窄竖条、整行被撑高 */
@media (min-width:761px){
  #pane-articles table{width:100%;table-layout:fixed}
  #pane-articles #artTbody{width:100%}
  #pane-articles table th:nth-child(1),
  #pane-articles table td:nth-child(1){width:34px}
  #pane-articles table th:nth-child(2),
  #pane-articles table td:nth-child(2){width:82px}
  #pane-articles table th:nth-child(3),
  #pane-articles table td:nth-child(3){width:24%}
  #pane-articles table th:nth-child(4),
  #pane-articles table td:nth-child(4){width:auto;overflow-wrap:anywhere}
  #pane-articles table th:nth-child(5),
  #pane-articles table td:nth-child(5){width:29%;min-width:240px}
  #pane-articles #artTbody td:nth-child(5){display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;align-content:start}
  #pane-articles #artTbody td:nth-child(5)>*{min-width:0;min-height:28px;max-height:32px;margin:0!important;padding:0 6px;display:inline-flex;align-items:center;justify-content:center;white-space:nowrap;box-sizing:border-box}
  #pane-articles #artTbody td:nth-child(3){overflow:hidden}
  #pane-articles #artTbody td:nth-child(3)>b{display:block;line-height:1.45;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  #pane-articles #artTbody td:nth-child(3) .slugline{max-width:100%}
}
@media (max-width:760px){
  /* 字号与其他移动端表单控件一致（16px）：13px 在手机上偏小，iOS Safari 聚焦时还会自动放大页面。 */
  #pane-articles #artTbody .artcat{min-height:44px;padding:8px 10px;font-size:16px}
  #pane-articles #artTbody td:nth-child(5){display:grid;grid-template-columns:repeat(3,minmax(0,1fr));grid-auto-rows:44px;gap:6px}
  #pane-articles #artTbody td:nth-child(5)>*{width:auto;min-width:0;min-height:44px;margin:0;padding:0 6px!important;display:inline-flex;align-items:center;justify-content:center;white-space:nowrap;box-shadow:none}
}
/* 文章表最终响应式规则：桌面固定列宽，移动端卡片独立网格。
   这一组必须留在样式表末尾；dev-server 启动时复制 worker.js，改完要重启本地预览。 */
#pane-articles > .card:has(#artTbody){
  padding-left:14px;
  padding-right:0;
}
#pane-articles #artTbody td:nth-child(3) .cthumb{
  width:28px;
  height:28px;
  margin-right:6px;
  border-radius:5px;
  vertical-align:middle;
}
@media (min-width:761px){
  #pane-articles table{
    table-layout:auto;
    width:100%;
    max-width:954px;
  }
  #pane-articles table th:nth-child(1),
  #pane-articles table td:nth-child(1){width:32px}
  #pane-articles table th:nth-child(2),
  #pane-articles table td:nth-child(2){width:72px}
  #pane-articles table th:nth-child(3),
  #pane-articles table td:nth-child(3){width:auto}
  #pane-articles table th:nth-child(4),
  #pane-articles table td:nth-child(4){width:auto}
  #pane-articles table th:nth-child(5),
  #pane-articles table td:nth-child(5){width:232px;min-width:232px}
  #pane-articles #artTbody td:nth-child(5){
    display:grid!important;
    grid-template-columns:repeat(3,minmax(0,1fr))!important;
    gap:4px!important;
    align-content:start;
    white-space:normal!important;
    box-sizing:border-box;
  }
  #pane-articles #artTbody td:nth-child(5)>*{
    width:auto!important;
    min-width:0!important;
    height:30px!important;
    min-height:30px!important;
    max-height:32px!important;
    margin:0!important;
    padding:0 5px!important;
    display:inline-flex!important;
    align-items:center!important;
    justify-content:center!important;
    white-space:nowrap!important;
    box-sizing:border-box;
    font-size:12px!important;
    line-height:1!important;
    box-shadow:none!important;
  }
}
@media (max-width:760px){
  #pane-articles #artTbody td:nth-child(5){
    display:grid!important;
    grid-template-columns:repeat(3,minmax(0,1fr))!important;
    grid-auto-rows:44px!important;
    gap:6px!important;
    align-content:start;
  }
  #pane-articles #artTbody td:nth-child(5)>*{
    width:auto!important;
    min-width:0!important;
    height:44px!important;
    min-height:44px!important;
    max-height:44px!important;
    margin:0!important;
    padding:0 5px!important;
    display:inline-flex!important;
    align-items:center!important;
    justify-content:center!important;
    white-space:nowrap!important;
    box-sizing:border-box;
    font-size:13px!important;
    line-height:1!important;
    box-shadow:none!important;
  }
}
#navAdmin td:last-child{white-space:nowrap}
@media (max-width:900px){.main{padding:20px 16px 56px}.app{grid-template-columns:1fr}}

/* ===== UI v3：后台换回前台同一套品牌色（暖米白 + 金），不再蓝白各一套 ===== */
body{background:radial-gradient(900px 420px at 88% -8%,#f3ecdc 0%,#faf7f0 55%,#faf7f0 100%);color:#1c2230}
.main{background:transparent}
.side{background:linear-gradient(180deg,#1b1712 0%,#241d14 100%);border-right:1px solid #332a1c}
.brand{color:#f7f2e6}
.brand small{color:#9c8a6a}
.nav{color:#c9bda6}
.nav:hover{background:#2b2418;color:#fff}
.nav[aria-current=true]{background:linear-gradient(135deg,#c9921a,#a1710a);color:#fff;box-shadow:0 8px 18px rgba(176,125,16,.35)}
.navgroup{color:#8d7a5a}
.bar{border-bottom:1px solid #e5e0d4}
.bar h1{color:#1c2230}
.bar .sub,.card .desc,.hint,.msg{color:#6b7280}
.pane{max-width:1080px}
.intro{background:linear-gradient(180deg,#fbf5e8,#f8f0df);border:1px solid #eadfc6;border-left:3px solid #b07d10;color:#6b4a06}
.card{border:1px solid #e5e0d4;background:#fff;box-shadow:0 1px 2px rgba(28,34,48,.05),0 10px 26px -20px rgba(28,34,48,.35)}
.card h2{color:#1c2230}
label{color:#4b5364}
input[type=text],input[type=password],input[type=url],input[type=date],input[type=number],textarea,select{background:#fdfbf6;border:1px solid #e5e0d4;color:#1c2230}
input[type=text]:hover,textarea:hover,input[type=url]:hover,input[type=number]:hover{background:#fff;border-color:#d8cfb9}
input:focus,textarea:focus,select:focus{border-color:#b07d10;box-shadow:0 0 0 4px rgba(176,125,16,.16)}
textarea.code{background:#fdfbf6}
button{background:linear-gradient(135deg,#c9921a,#a1710a);color:#fff;box-shadow:0 6px 14px rgba(176,125,16,.26)}
button.ghost{background:#fff;color:#4b5364;border:1px solid #e5e0d4;box-shadow:none}
button.ghost:hover{background:#fdf9f0;border-color:#d8cfb9;color:#1c2230}
button.danger{background:linear-gradient(135deg,#d4573f,#b93a22);box-shadow:0 6px 14px rgba(185,58,34,.24)}
table{border:1px solid #eee9dd}
th{background:#f8f4ea;color:#7c6f56;border-bottom:1px solid #e5e0d4}
td{border-bottom:1px solid #f1ece1}
tr:hover td{background:#fdfaf2}
.stat{background:linear-gradient(180deg,#fff,#fbf7ee);border:1px solid #e5e0d4}
.stat b{color:#8d7a5a}
.kv{border-bottom:1px dashed #eee9dd}
.kv b{color:#3f4757}
.tr-box{background:#fdfbf6;border:1px solid #eae4d6;color:#33404f}
.tr-box.tr-bad{background:#fdf1ee;border-color:#f3ccc2;color:#9c2f1c}
.status-list .status-item{background:#fdfbf6;border:1px solid #eee9dd}
.choice{background:#fdfbf6;border:1px solid #e5e0d4}
.choice:has(input:checked){background:#fbf4e3;border-color:#c9921a;box-shadow:0 0 0 3px rgba(176,125,16,.13)}
.toggle input{accent-color:#b07d10}
.raw pre{background:#fdfbf6;border:1px solid #eee9dd}
code.slot-id{background:#f6f1e4;color:#7a6a4c}
.dot.ok{background:#3f9d6b}
.nav-badge{background:#f0b429;color:#3a2a00}
::-webkit-scrollbar-thumb{background:#d8cfb9;border-radius:8px;border:2px solid transparent;background-clip:content-box}
#errBar{background:#fdecea;color:#a32a17;border-bottom:1px solid #f5c6bc}
.lockrow{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:8px 0 2px;padding:10px 12px;border:1px dashed var(--line);border-radius:12px;background:#fdfbf6}
.lockrow input[type="password"]{flex:1 1 240px;min-width:0}
.lockrow .toggle.inline{margin:0;white-space:nowrap}
.slugrow{display:flex;gap:6px;align-items:center;min-width:220px;flex:1}
.slugrow input{flex:1;min-width:0}
.slug-sep{color:#9a9285;font-family:ui-monospace,Menlo,Consolas,monospace}
.slugprev{margin-top:6px;font-size:12px;line-height:1.6;color:#6b7280;font-family:ui-monospace,Menlo,Consolas,monospace;word-break:break-all}
.slugprev.warn{color:#b4232b}
.slugline{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:520px;font-size:11.5px;color:#8a8172;margin-top:2px;font-family:ui-monospace,Menlo,Consolas,monospace}
.cthumb{display:inline-block;width:38px;height:21px;vertical-align:-4px;margin-right:7px;border-radius:4px;border:1px solid var(--line);background:var(--chip) center/cover no-repeat}
.artcatrow{margin-top:5px}
.artcat{max-width:150px;font-size:12.5px;padding:1px 6px;min-height:24px;border:1px solid var(--line);border-radius:7px;background:#fff;color:var(--text)}
.covprev{display:flex;align-items:center;gap:10px;margin:8px 0 10px;padding:8px;border:1px solid var(--line);border-radius:12px;background:var(--bg)}
.covprev[hidden]{display:none}
.covprev img{width:160px;height:90px;object-fit:cover;border-radius:8px;background:var(--chip);flex:0 0 auto}
.covstate{font-size:12.5px;line-height:1.6;color:var(--muted)}
.covstate.bad{color:var(--bad)}
.pinchip{display:inline-block;padding:0 6px;margin-right:6px;border-radius:999px;font-size:12px;
  line-height:17px;color:#8a4b00;background:#fff1d6;border:1px solid #f0c887;font-weight:600}
.art-lock{display:inline-block;white-space:nowrap;font-size:12px;padding:1px 6px;border-radius:6px;background:#f6e7c8;color:#7a5a11;font-weight:600;margin-left:6px;vertical-align:middle}

/* UI v4 · 最终统一覆盖：前台纸感 + 紧凑工作台 */
body{background:var(--bg);background-image:none;color:var(--text);-webkit-font-smoothing:antialiased}
.app{grid-template-columns:224px minmax(0,1fr)}
.side{background:var(--side);background-image:none;box-shadow:none;border-right:1px solid #0e1622}
.navgroup{margin:18px 0 6px;padding:0 10px;font-size:10px;letter-spacing:.12em;color:#8997aa}
.nav{background:transparent;background-image:none;border:0;border-radius:8px;box-shadow:none;color:#c7ceda;font-weight:500;padding:9px 11px}
.nav:hover{background:#222c3b;color:#fff}
.nav[aria-current="true"]{background:var(--brand);background-image:none;color:#fff;box-shadow:none}
.nav-badge{background:#d8b04f;color:#282116;box-shadow:none}
.nav[aria-current=true] .nav-badge{background:rgba(255,255,255,.22);color:#fff}
.main{padding:26px 32px 60px;background:transparent}
.bar{border-bottom:1px solid var(--line);padding-bottom:12px;margin-bottom:18px}
.bar h1{font-size:22px;font-weight:650;letter-spacing:-.02em}
.bar .sub{color:var(--muted);font-size:13px}
.pane{max-width:1000px}
.intro{background:#fbf8f0;background-image:none;border:1px solid #ece4d4;border-left:3px solid var(--brand);border-radius:8px;box-shadow:none;color:#5e4a22;font-size:13px;line-height:1.7}
.card{background:#fff;border:1px solid var(--line);border-radius:10px;box-shadow:0 1px 2px rgba(29,39,56,.04);padding:18px 20px}
.card-head b{font-size:14.5px;letter-spacing:-.01em}
.card-head .slot-id,code.slot-id{background:#f4eee1;color:#6f685b;border:1px solid var(--line)}
label{font-size:12.5px;font-weight:600;color:#4b5565}
input,textarea,select{background:#fff;background-image:none;border:1px solid #d4ccbb;border-radius:8px;box-shadow:none;color:var(--text)}
input:hover,textarea:hover,select:hover{border-color:#bfb4a0}
input:focus,textarea:focus,select:focus{outline:0;border-color:var(--brand);box-shadow:0 0 0 3px rgba(168,115,10,.15)}
button{background:var(--brand);background-image:none;color:#fff;border:0;border-radius:8px;box-shadow:none;font-weight:600}
button:hover{background:#8c6106}
button.ghost{background:#fff;background-image:none;color:var(--text);border:1px solid #d4ccbb;box-shadow:none}
button.ghost:hover{background:#fbf8f1;border-color:#bfb4a0}
button.danger{background:#fff;background-image:none;color:var(--bad);border:1px solid #e9cbc5}
button.danger:hover{background:#fdf4f2}
button.small{padding:6px 10px;font-size:12.5px;border-radius:7px}
button:disabled{opacity:.55;cursor:not-allowed}
th{background:#f6f2e8;color:#6c6559;font-size:11px;font-weight:700;letter-spacing:.05em;text-transform:none;border-bottom:1px solid var(--line)}
td{border-bottom:1px solid #eee9de}
tr:hover td{background:#fcfaf5}
.stats .stat,.stat{background:#fbfaf6;background-image:none;border:1px solid var(--line);border-radius:8px;box-shadow:none}
.stat b{font-size:12px;font-weight:600;letter-spacing:0;text-transform:none}
.kv{border-bottom:1px dashed #ece7dc}
.choice{background:#fff;background-image:none;border:1px solid var(--line);border-radius:8px;box-shadow:none}
.choice:has(input:checked){background:var(--accent-soft);background-image:none;border-color:#c89c3b;box-shadow:0 0 0 3px rgba(168,115,10,.15)}
.status-item{background:#fff;background-image:none;border:1px solid var(--line)}
.lockrow{background:#fbfaf6;background-image:none;border:1px dashed #d8cfbd;border-radius:8px}
.toast{background:#202a39;background-image:none;box-shadow:0 12px 32px rgba(0,0,0,.22)}
#errBar{background:#fdf4f2;background-image:none;color:var(--bad);border-bottom:1px solid #ecc9c3}
.raw pre{background:#fbfaf6;background-image:none;border:1px solid var(--line)}
::-webkit-scrollbar-thumb{background:#d4cec2;border:2px solid transparent;background-clip:content-box}
.segtabs{display:flex;gap:6px;flex-wrap:wrap;margin:0 0 18px;border-bottom:1px solid var(--line);padding-bottom:10px}
.segtabs button{border:1px solid transparent;background:transparent;color:var(--muted);font-weight:600;font-size:13.5px;padding:7px 14px;border-radius:9px;cursor:pointer}
.segtabs button:hover{background:#f3f1ec;color:var(--fg)}
.segtabs button.is-on{background:var(--side);color:#fff;border-color:var(--side)}
.segtabs button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
#pane-ad[data-sec="fixed"] .ad-sec[data-sec="inline"],#pane-ad[data-sec="fixed"] .ad-grid[data-sec="inline"],#pane-ad[data-sec="fixed"] .ticker-card{display:none}
#pane-ad[data-sec="inline"] .ad-sec[data-sec="fixed"],#pane-ad[data-sec="inline"] .ad-grid[data-sec="fixed"],#pane-ad[data-sec="inline"] .ticker-card{display:none}
#pane-ad[data-sec="ticker"] .ad-sec,#pane-ad[data-sec="ticker"] .ad-grid{display:none}
.geo-plat{width:100%;border-collapse:collapse;font-size:13px}
.geo-plat th,.geo-plat td{border:1px solid var(--line);padding:8px 10px;vertical-align:top;text-align:left}
.geo-plat th{background:#faf9f6;font-size:12px;letter-spacing:.04em;text-transform:uppercase;color:var(--muted)}
.geo-plat td code{font-size:12px}
.geo-plat a{white-space:nowrap}
.copybox{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:6px 0}
.copybox input{flex:1 1 320px;min-width:0;font-size:12.5px;background:#fbfaf7}
.table-scroll{max-width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch}
.table-scroll>table{min-width:620px}
.card>.sub,.card>.desc,.card-head .desc{max-width:78ch}
.pane .card-head{margin-bottom:12px}
.pane .toolbar{margin-bottom:12px}
.pane .card>.hint:last-child{margin-bottom:0}
.nav .nav-badge{font-variant-numeric:tabular-nums}
.main :is(button,.btn,.ghost,.choice):focus-visible,
.main input:focus-visible,.main textarea:focus-visible,.main select:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.side .nav:focus-visible{outline:2px solid #e2bd66;outline-offset:-2px;box-shadow:inset 0 0 0 1px #151d2a}
.main :is(button,.btn,.ghost,.choice),.main input[type=checkbox],.main input[type=radio]{touch-action:manipulation}
.side-extra{margin-top:auto;padding:14px 12px 18px;border-top:1px solid rgba(255,255,255,.08)}
.side-extra a{display:block;color:#cfc9bd;font-size:13px;padding:8px 12px;border-radius:9px;text-decoration:none}
.side-extra a:hover{background:rgba(255,255,255,.08);color:#fff}
#sideEnd{display:none}
.side .brandlink{display:block;text-decoration:none;color:inherit}
#qaList .qa-row{border:1px solid var(--line);border-radius:12px;padding:12px 14px;margin-bottom:10px;background:#fff}
#qaList .qa-row.bad{border-color:#f3c9a1;background:#fffaf3}
.qa-errt{margin-top:6px;font-size:12.5px;color:#b45309}
#qaList .qa-top{display:flex;gap:8px;align-items:center;margin-bottom:8px;flex-wrap:wrap}
#qaList .qa-q{flex:1 1 320px;min-width:0;font-weight:600}
#qaList .qa-tag{width:110px}
#qaList .qa-a{width:100%;min-height:96px;font-size:13.5px;line-height:1.7}

/* ===== 移动端（≤760px）：后置覆盖 UI v2 的两列布局 ===== */
@media (max-width:760px){
  .main .card{border-radius:8px;padding:14px 12px}
  .main .bar h1{font-size:19px;line-height:1.3}
  .main .bar .sub{font-size:12.5px;line-height:1.55}
  .main .toolbar{gap:8px;margin-bottom:12px}
  .main .toolbar>button,.main .toolbar>.btn{min-height:44px}
  .main .status-item{align-items:flex-start;padding:9px 10px}
  .main .stats{gap:8px}
  .main .stat{padding:9px 10px;min-width:0}
  .main .stat span{overflow-wrap:anywhere}
  .main .row-actions{gap:6px}
  .main .row-actions button,.main .actions button{min-height:44px}
  .main .side-extra{display:none}
  /* 手机上字号小于 16px 时，iOS Safari 聚焦会自动放大页面；用 #app 提权，压过 .nav-table input 之类的局部规则 */
  #app input:not([type=checkbox]):not([type=radio]),#app select,#app textarea{font-size:16px;min-height:36px}
  #qaFilter,#navFilter,#geoSm,#geoLlms{font-size:16px;min-height:36px}
  #app .qa-q,#app .qa-tag,#app .nav-table input{font-size:16px;min-height:36px}
  #app .nav-meta,.main .stat b{font-size:12px}
  /* #qaList .qa-a 的 (1,1,0) 比 #app textarea 高，要单独压 */
  #app #qaList .qa-a{font-size:16px;min-height:120px}
  .status-item{flex-wrap:wrap;row-gap:2px;column-gap:8px}
  .status-item>span:not(.dot){flex:1 1 auto;min-width:0;color:var(--muted);font-size:13px;word-break:break-all}
  .main .btn,.main button,.main a.btn,.ghost.small{min-height:38px;display:inline-flex;align-items:center;justify-content:center}
  .card .actions{position:sticky;bottom:0;z-index:2;display:flex;gap:8px;flex-wrap:wrap;padding:10px 0 12px 70px;margin-top:8px;background:var(--card);border-top:1px solid var(--line)}
  .card .actions>button,.card .actions>.btn{flex:1 1 100%;min-height:44px}
  .card .actions>.save-msg,.bar .save-msg{flex:1 1 100%;margin-left:0}
  #cmdk .ck-item{min-height:44px;padding:11px 12px;font-size:14px}
  #cmdk .ck-box{max-height:calc(100dvh - 32px)}
  .app{grid-template-columns:1fr}
  .side{position:sticky;top:0;z-index:80;height:58px;display:flex;overflow-x:auto;padding:6px 42px 6px 4px;border-right:0;border-bottom:1px solid #2b3545;background:var(--side);background-image:none;box-shadow:0 8px 20px rgba(15,23,42,.14)}
  .side::after{content:'›';position:absolute;right:0;top:0;z-index:81;display:flex;align-items:center;justify-content:center;width:40px;height:100%;background:linear-gradient(90deg,rgba(21,29,42,0),var(--side) 42%);color:#e2bd66;font-size:22px;line-height:1;pointer-events:none}
  .side.end-reached::after{opacity:0}
  #sideEnd{display:block;position:absolute;right:2px;top:4px;z-index:82;width:36px;height:50px;padding:0;border:1px solid rgba(226,189,102,.45);border-radius:8px;background:transparent;color:transparent;font-size:0;cursor:pointer}
  #sideEnd:focus-visible{outline:2px solid #e2bd66;outline-offset:-3px}
  .side .brandlink{display:none}
  .side .navgroup{display:flex;align-items:center;gap:2px;padding:0 4px}
  .side .navgroup::before{display:none}
  .side .nav{width:auto;flex:none;border-radius:0;white-space:nowrap;padding:14px 14px;min-height:48px;margin:0}
  html,body{overflow-x:hidden;max-width:100%}
  .side{max-width:100vw}
  .side .navgroup{flex-wrap:nowrap}
  .main{padding:16px 12px 44px}
  .grid2,.ad-grid,.art-grid{grid-template-columns:1fr}
  .stats{grid-template-columns:repeat(2,minmax(0,1fr))}
  .pane{max-width:none}
  .card{padding:14px}
  th,td{padding:6px 8px;font-size:12.5px}
  .bar h1{font-size:19px}
  #navAdmin td input{font-size:12.5px;padding:6px 8px}
  .faq-row{grid-template-columns:1fr}
}
@media (max-width:380px){
  .main{padding-left:10px;padding-right:10px}
  .main .stats{grid-template-columns:minmax(0,1fr)}
}
  :focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:6px}
  .main table thead th{position:sticky;top:0;z-index:2;background:#f6f2e8}
.card:has(>table){overflow-x:auto;box-shadow:inset -14px 0 12px -14px rgba(15,23,42,.12)}
  .cmdk{width:min(540px,calc(100% - 24px));padding:0;border:0;border-radius:16px;box-shadow:0 24px 60px rgba(15,23,42,.22)}
  .cmdk .ck-box{padding:12px 12px 10px}
  .cmdk input{width:100%;padding:11px 12px;border:1px solid #e2e8f0;border-radius:10px;font-size:14px}
  .ck-list{max-height:330px;overflow:auto;margin-top:8px}
  .ck-item{display:flex;justify-content:space-between;gap:10px;padding:9px 10px;border-radius:9px;font-size:13.5px;cursor:pointer}
  .ck-item.on{background:#eff6ff;color:#1d4ed8}
  .ck-item small{color:#94a3b8}
  .ck-foot{padding:4px 4px 0;font-size:12px;color:#94a3b8}
@media (max-width:760px){#cmdk .ck-foot{font-size:12.5px;padding:8px 4px 0;text-align:center}}
.cmdk-fab{position:fixed;left:14px;bottom:16px;z-index:30;width:46px;height:46px;padding:0;border-radius:15px;font-size:17px;line-height:1;box-shadow:0 8px 20px rgba(15,23,42,.18)}
@media (min-width:761px){.cmdk-fab{display:none}}
  .side .nav:focus-visible{outline-offset:-2px;box-shadow:0 0 0 3px rgba(200,150,36,.28)}
  .navgroup:first-child .nav{margin-top:0}
  .skip-link{position:absolute;left:-9999px;top:8px;z-index:99;background:#fff;border:1px solid var(--accent);border-radius:8px;padding:8px 12px;font-size:13px}
  .skip-link:focus{left:12px}
/* 导航表格：固定列宽、单行省略、按钮显式 */
#navAdmin{overflow-x:auto;-webkit-overflow-scrolling:touch}
#navAdmin table{table-layout:fixed;width:100%}
#navAdmin td:nth-child(1){width:17%}
#navAdmin td:nth-child(2){width:27%}
#navAdmin td:nth-child(3){width:22%}
#navAdmin td:nth-child(4){width:22%}
#navAdmin td:nth-child(5){width:12%;white-space:nowrap}
#navAdmin td{padding:6px;vertical-align:middle}
#navAdmin td input{width:100%;min-width:0;text-overflow:ellipsis}
#navAdmin td input:focus{text-overflow:clip}
@media (max-width:760px){
  .card:has(>table){overflow-x:auto;-webkit-overflow-scrolling:touch}
  .card:has(>table) table{min-width:520px}
  /* 提交页的 4 列平台表：手机上改成堆叠卡片，用伪元素补列名 */
  .geo-plat{border-collapse:separate;border-spacing:0}
  .geo-plat thead{display:none}
  .geo-plat tbody,.geo-plat tr,.geo-plat td{display:block;width:auto}
  .geo-plat tr{border:1px solid var(--line);border-radius:12px;padding:10px 12px;margin:0 0 10px;background:#fff}
  .geo-plat td{border:0;padding:3px 0;font-size:13.5px}
  .geo-plat td:first-child{font-size:14.5px;padding-bottom:6px}
  .geo-plat td:nth-child(2)::before{content:"要做什么 · ";color:var(--muted)}
  .geo-plat td:nth-child(3)::before{content:"要填的参数 · ";color:var(--muted)}
  .geo-plat td:nth-child(4)::before{content:"能一键吗 · ";color:var(--muted)}
  .geo-plat td:nth-child(4){font-weight:600}
  /* 复制框在窄屏上下排 */
  .copybox{flex-direction:column;align-items:stretch}
  .copybox input{width:100%}
  .copybox .ghost{width:100%;justify-content:center}
  /* 平台表已经堆叠成卡片，不再需要「右边还有内容」的内阴影 */
  .card:has(.geo-plat){box-shadow:none}
  /* 320 窄屏：工具栏换行、表格不再被 min-width 撑破、小字提到 12px、行内链接可点 */
  .nav-toolbar{flex-wrap:wrap;gap:10px}
  .nav-toolbar input{flex:1 1 100%;max-width:none}
  .nav-stat{flex:0 0 auto}
  .card:has(.geo-plat) table{min-width:0}
  .geo-plat a,.geo-plat code{white-space:normal;word-break:break-all}
  #pane-submit code,#pane-keys code,#pane-submit .kv a,#pane-keys .kv a,#pane-submit .kv code{white-space:normal;word-break:break-all;overflow-wrap:anywhere;min-width:0;max-width:100%}
  #pane-submit a[href],#pane-keys a[href]{display:inline-block;min-height:32px;line-height:1.9;padding:5px 0;word-break:break-all}
  #pane-submit a[href],#pane-keys a[href]{display:inline-block;min-height:32px;line-height:1.95;padding:5px 0;word-break:break-all}
  .slugline,.art-lock,#artTbody td{font-size:12px}
  #pane-articles #artTbody td{font-size:12.5px}
  #pane-articles #artTbody button{min-height:44px;min-width:40px}
  #pane-articles #artPager button,#pane-articles .pjump input{min-height:44px;min-width:44px}
  #pane-articles .artpager .ajump{display:inline-flex;align-items:center;gap:6px}
  @media (max-width:760px){
    #pane-articles .artpager{gap:8px}
    #pane-articles .artpager .msg{flex:1 1 100%;order:-1;text-align:center;font-size:12px;line-height:1.6}
    #pane-articles .artpager button{white-space:nowrap;min-width:84px;padding:8px 12px}
    #pane-articles .artpager .ajump{flex:1 1 100%;justify-content:center;margin-top:2px}
  }
  #pane-articles .artpager .ajump input{width:62px;min-height:32px;padding:2px 8px;border:1px solid var(--line);border-radius:8px;font:inherit;text-align:center}
  /* 侧栏分组名在横向条里别一个一个字竖排 */
  .side .navgroup{flex:0 0 auto;white-space:nowrap;font-size:10px;padding:0 8px;opacity:.75}
  /* 侧栏横向滚动：右缘渐隐提示还有更多，划到末尾自动收起 */
  .side{scroll-snap-type:x proximity;scroll-padding-left:6px;
    -webkit-mask-image:linear-gradient(90deg,#000 0,#000 calc(100% - 24px),transparent 100%);
    mask-image:linear-gradient(90deg,#000 0,#000 calc(100% - 24px),transparent 100%)}
  .side.x-start{
    -webkit-mask-image:linear-gradient(90deg,transparent 0,#000 24px,#000 calc(100% - 24px),transparent 100%);
    mask-image:linear-gradient(90deg,transparent 0,#000 24px,#000 calc(100% - 24px),transparent 100%)}
  .side.x-end{-webkit-mask-image:none;mask-image:none}
  .side.x-start.x-end{-webkit-mask-image:linear-gradient(90deg,transparent 0,#000 24px);mask-image:linear-gradient(90deg,transparent 0,#000 24px)}
  .side .nav{scroll-snap-align:start}
  .toolbar{gap:8px}
  .toolbar input[type=text],.toolbar input[type=search],.toolbar select{min-height:44px;font-size:16px}
  .toolbar input[type=text],.toolbar input[type=search]{flex:1 1 100%;max-width:none}
  .toolbar select,.toolbar .btn,.toolbar button{flex:1 1 auto;max-width:none;min-width:0}
  .toolbar .note,.toolbar .msg{flex:1 1 100%;margin-left:0}
  /* 「已选 0 篇」这类提示为空时不要占掉一整行，否则窄屏工具栏会多出一行空带 */
  #artSelNote:empty{display:none}
  /* 文章面板：先筛后排，批量删除垫底，避免首屏正对着「删除选中」 */
  #pane-articles .toolbar>#artSort{order:1}
  #pane-articles .toolbar>#artCatFilter{order:2}
  #pane-articles .toolbar>#artAllMatch{order:3}
  #pane-articles .toolbar>#artBulkCat{order:4}
  #pane-articles .toolbar>#artBulkApply{order:5}
  #pane-articles .toolbar>#artBulkDel{order:6}
  #pane-articles .toolbar>#artUndo{order:7}
  #pane-articles .toolbar>#artSelNote{order:8;flex:1 1 100%}
  /* 分组小标题在横向胶囊条里没有意义，且会挤在两个 tab 中间让人误会 */
  .side .navgroup{display:none}
  .side .nav{margin:0 2px}
  /* 横向条只该占一行：原来是 227px 高，把首屏吃掉三分之一 */
  .side{max-height:58px;align-items:center}
  #app .side .nav{align-self:center;height:auto;min-height:48px;padding:14px 14px}
  #navAdmin table{min-width:560px}
  .main{padding:16px 14px 44px}
}
#navAdmin button[data-ifetch]{white-space:nowrap;font-size:12px;padding:3px 9px;border:1px solid var(--line);background:#fff;color:var(--accent);font-weight:600;border-radius:8px;cursor:pointer}
#navAdmin button[data-ifetch]:hover{border-color:var(--accent);background:var(--accent-soft);color:var(--accent)}
.toolbar #navFilter{flex:1 1 320px;min-width:0;max-width:none}
.toolbar .note{margin-left:auto}
#linkBody .muted-cell{color:#6b7280;max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#linkBody td.row-actions{display:table-cell;white-space:nowrap;width:210px;text-align:right}
#linkBody .row-actions{white-space:nowrap}
#linkBody .row-actions .btn{margin-left:6px}
#linkBody{table-layout:fixed;width:100%}
#linkBody td:nth-child(1){width:18%}
#linkBody td:nth-child(2){width:36%}
#linkBody td:nth-child(3){width:24%}
#linkBody td:nth-child(4){width:22%;white-space:nowrap}

/* Admin UI v5: quiet light workspace; panel behavior and markup stay unchanged. */
:root{
  --bg:#f7f8f7;--card:#fff;--line:#dde2e0;--text:#20272d;--fg:#20272d;--muted:#66736f;
  --side:#fff;--brand:#287a70;--accent:#287a70;--accent-soft:#e7f2ef;--chip:#eff4f2;--accent-on:#fff;
  --ok:#2f7d5b;--warn:#a8661a;--bad:#b42332;--radius:8px;--radius-sm:6px
}
body{background:var(--bg);background-image:none;color:var(--text)}
.app{grid-template-columns:224px minmax(0,1fr)}
.side{background:#fff;background-image:none;border-right:1px solid var(--line);box-shadow:none}
.brand{color:var(--text);letter-spacing:0}
.brand small{color:var(--muted);letter-spacing:0;text-transform:none}
.side .brandlink{color:inherit}
.navgroup{color:#84918d;letter-spacing:0;text-transform:none}
.nav{color:#47534f;border:1px solid transparent;border-radius:7px;background:transparent;background-image:none;box-shadow:none;font-weight:550}
.nav:hover{color:#205f57;background:#f0f6f4}
.nav[aria-current="true"]{color:#205f57;background:#e7f2ef;border-color:#d2e7e1;box-shadow:none}
.nav-badge{background:#eff4f2;color:#287a70;box-shadow:none}
.nav[aria-current="true"] .nav-badge{background:#d7eae4;color:#205f57}
.main{padding:26px 32px 60px;background:transparent}
.bar{border-bottom:1px solid var(--line);padding-bottom:14px;margin-bottom:18px}
.bar h1{font-size:24px;line-height:1.3;font-weight:700;letter-spacing:0;color:var(--text)}
.bar .sub{margin-top:4px;color:var(--muted);font-size:13px;line-height:1.6}
.pane{max-width:1220px}
.intro{color:#334155;background:#eef5f8;background-image:none;border:1px solid #dbe8ed;border-left:3px solid #6b9aaa;border-radius:8px;box-shadow:none;font-size:13px}
.card{color:var(--text);background:#fff;border:1px solid var(--line);border-radius:8px;box-shadow:none;padding:16px 18px;margin-bottom:14px}
.card h2{color:var(--text);font-size:16px;line-height:1.45;letter-spacing:0}
.card-head b{font-size:15px;letter-spacing:0}
.card .desc,.hint,.msg,.bar .sub{color:var(--muted)}
label{color:#47534f;font-size:13px;letter-spacing:0}
input,textarea,select{color:var(--text);background:#fff;background-image:none;border:1px solid #c9d2cf;border-radius:7px;box-shadow:none}
input:hover,textarea:hover,select:hover{border-color:#91a09b;background:#fff}
input:focus,textarea:focus,select:focus{outline:0;border-color:var(--accent);box-shadow:0 0 0 3px rgba(40,122,112,.14)}
button{min-height:36px;padding:7px 13px;color:#fff;background:var(--brand);background-image:none;border:1px solid var(--brand);border-radius:7px;box-shadow:none;font-weight:600;letter-spacing:0}
button:hover{background:#21695f;border-color:#21695f;filter:none}
button.ghost{color:#33413d;background:#fff;background-image:none;border:1px solid #c9d2cf;box-shadow:none}
button.ghost:hover{color:#205f57;background:#f0f6f4;border-color:#b4d2ca}
button.danger{color:#b42332;background:#fff;background-image:none;border:1px solid #f0c9ce;box-shadow:none}
button.danger:hover{color:#991b1b;background:#fff5f5;border-color:#e7aeb5}
button.small{padding:5px 10px;border-radius:6px}
button:disabled{filter:none;box-shadow:none}
.actions{border-color:var(--line)}
.toggle input{accent-color:var(--brand)}
table{border-color:var(--line);border-radius:7px}
th{color:#47534f;background:#f1f4f2;border-bottom:1px solid var(--line);font-size:12px;font-weight:650;letter-spacing:0;text-transform:none}
td{color:var(--text);border-bottom:1px solid #edf0ee}
tr:hover td{background:#f8faf9}
.stats .stat,.stat{border:1px solid var(--line);border-radius:8px;box-shadow:none}
.stats .stat:nth-child(3n+1){background:#f4f6f5;border-color:#e5e9e7}
.stats .stat:nth-child(3n+2){background:#eef5f7;border-color:#dce9ed}
.stats .stat:nth-child(3n){background:#edf6f2;border-color:#d5e9e1}
.stat b{color:#66736f;font-size:12px;font-weight:600;letter-spacing:0;text-transform:none}
.stat span{color:#20272d;font-size:16px;font-variant-numeric:tabular-nums}
.kv{border-color:#edf0ee}
.kv b{color:#33413d}
.choice{background:#fff;border:1px solid var(--line);border-radius:7px;box-shadow:none}
.choice:has(input:checked){background:#edf6f2;border-color:#b8d5cd;box-shadow:0 0 0 2px rgba(40,122,112,.08)}
.status-item{background:#fff;border:1px solid var(--line);border-radius:7px}
.status-list .status-item{background:#fff;background-image:none;border-color:var(--line);box-shadow:none}
.tr-box{background:#f7f9f8;border-color:var(--line);border-radius:7px;color:#33413d}
.tr-box.tr-bad{background:#fff5f5;border-color:#fecdd3;color:#9f1239}
.lockrow{background:#f7f9f8;border-color:#c9d2cf;border-radius:7px}
.raw pre{background:#f7f9f8;border-color:var(--line);border-radius:7px}
.code.slot-id,.card-head .slot-id{color:#47534f;background:#f1f4f2;border-color:var(--line)}
.segtabs{border-color:var(--line)}
.segtabs button{border-radius:7px}
.segtabs button.is-on{background:#e7f2ef;color:#205f57;border-color:#d2e7e1}
.main :is(button,.btn,.ghost,.choice):focus-visible,.main input:focus-visible,.main textarea:focus-visible,.main select:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.side .nav:focus-visible{outline:2px solid var(--accent);outline-offset:1px;box-shadow:none}
.side-extra{border-color:var(--line)}
.side-extra a{color:#66736f}
.side-extra a:hover{color:#205f57;background:#f0f6f4}
#sideEnd:focus-visible{outline:2px solid var(--accent);outline-offset:-3px}
#errBar{background:#fff5f5;color:#b42332;border-bottom-color:#fecdd3}
::-webkit-scrollbar-thumb{background:#c9d2cf;border-color:transparent}
@media(max-width:900px){
  .app{grid-template-columns:minmax(0,1fr)}
  .main{padding:20px 18px 52px}
  .side{border-right:0}
  .side{scrollbar-width:none;-ms-overflow-style:none}
  .side::-webkit-scrollbar{display:none}
}
@media(min-width:761px) and (max-width:900px){
  .side{position:sticky;top:0;z-index:80;height:58px;display:flex;align-items:center;overflow-x:auto;overflow-y:hidden;padding:6px 42px 6px 4px;border-bottom:1px solid var(--line)}
  .side .brandlink,.side .navgroup,.side-extra{display:none}
  .side .nav{width:auto;flex:none;white-space:nowrap;border-radius:0;padding:14px 14px;min-height:48px;margin:0 2px}
  .side::after{content:'›';position:absolute;right:0;top:0;z-index:81;display:flex;align-items:center;justify-content:center;width:40px;height:100%;background:linear-gradient(90deg,rgba(255,255,255,0),#fff 42%);color:var(--accent);font-size:22px;line-height:1;pointer-events:none}
  #sideEnd{display:block;position:absolute;right:2px;top:4px;z-index:82;width:36px;height:50px;padding:0;border:1px solid #b8d5cd;border-radius:7px;background:rgba(255,255,255,.9);color:transparent;font-size:0;cursor:pointer}
}
@media(max-width:760px){
  .main{padding:16px 12px 44px}
  .main .card{padding:14px 12px;border-radius:8px}
  .main .bar h1{font-size:20px}
  .main .bar .sub{font-size:12.5px}
  .side{background:#fff;border-bottom:1px solid var(--line);box-shadow:0 2px 8px rgba(15,23,42,.04)}
  .side::after{background:linear-gradient(90deg,rgba(255,255,255,0),#fff 42%);color:var(--accent)}
  #sideEnd{border-color:#b8d5cd;background:rgba(255,255,255,.88)}
  #sideEnd:focus-visible{outline-color:var(--accent)}
  .side .nav{color:#47534f}
  .side .nav:hover{background:#f0f6f4;color:#205f57}
  .side .nav[aria-current="true"]{background:#e7f2ef;color:#205f57;border-color:#d2e7e1}
  .side .nav:focus-visible{outline-color:var(--accent)}
  .main .stat{background:#fff}
  .main .stats .stat:nth-child(3n+1){background:#f4f6f5}
  .main .stats .stat:nth-child(3n+2){background:#eef5f7}
  .main .stats .stat:nth-child(3n){background:#edf6f2}
  #app input:not([type=checkbox]):not([type=radio]),#app select,#app textarea{font-size:16px}
  #app .row-actions button,#app .actions button{min-height:44px}
}
@media(max-width:380px){.main{padding-left:10px;padding-right:10px}}

</style>
</head>
<body>
<a class="skip-link" href="#app">跳到内容</a>
<div id="gate">
  <form class="gbox" id="loginForm">
    <h1>网站管理后台</h1>
    <label for="pw">管理密码</label>
    <input type="password" id="pw" autocomplete="current-password">
    <div class="err" id="loginErr"></div>
    <div class="actions"><button type="submit" id="loginBtn" style="width:100%">进入后台</button></div>
  </form>
</div>

<div id="errBar" hidden></div>
<div class="app" id="app" hidden>
  <aside class="side" id="sideNav">
    <button type='button' id='sideEnd' aria-label='滚动到导航末尾'>跳到导航末尾</button>
    <a class="brandlink" href="/" target="_blank" rel="noopener"><div class="brand">网站管理后台<small>仅管理员可见</small></div></a>
    <div class="navgroup">常用</div>
    <button type="button" class="nav" data-tab="overview">概览</button>
    <button type="button" class="nav" data-tab="layout">榜单布局</button>
    <button type="button" class="nav" data-tab="articles">文章<span class="nav-badge" id="navArtCount" hidden>0</span></button>
    <button type="button" class="nav" data-tab="qa">问答</button>
    <div class="navgroup">内容</div>
    <button type="button" class="nav" data-tab="seo">SEO 与 GEO</button>
    <button type="button" class="nav" data-tab="links">友链</button>
    <button type="button" class="nav" data-tab="nav">导航页<span class="nav-badge" id="navItemCount" hidden>0</span></button>
    <button type="button" class="nav" data-tab="ad">广告</button>
    <div class="navgroup">站点信息</div>
    <button type="button" class="nav" data-tab="contact">联系方式</button>
    <button type="button" class="nav" data-tab="beian">备案信息</button>
    <div class="navgroup">外观与运维</div>
    <button type="button" class="nav" data-tab="theme">主题</button>
    <button type="button" class="nav" data-tab="submit">收录提交</button>
    <button type="button" class="nav" data-tab="keys">设置与密钥</button>
    <button type="button" class="nav" data-tab="translate">翻译</button>
    <div class="side-extra"><a href="/" target="_blank" rel="noopener">↗ 打开前台首页</a><a href="/faq" target="_blank" rel="noopener">↗ 问答页 /faq</a><a href="/llms.txt" target="_blank" rel="noopener">↗ llms.txt</a></div>
    </aside>

  <main class="main">

    <section class="pane" id="pane-overview">
      <div class="bar"><div><h1>概览</h1><div class="sub">保活状态与定时任务</div></div></div>
      <div class="intro">这里显示仓库的保活状态。GitHub 连续 60 天没有提交，定时任务就会被停用，所以系统每周自动写入一次时间戳。平时不需要操作；如果状态是「注意」或「有风险」，点下方按钮立即保活一次。</div>
      <div id="healthBar" class="err" hidden></div>
      <div class="card">
        <h2><span class="dot" id="stDot"></span><span id="stState">加载中…</span></h2>
        <p class="desc" id="stNote"></p>
        <div class="stats">
          <div class="stat"><b>上次保活</b><span id="stLast">—</span></div>
          <div class="stat"><b>距今</b><span id="stAge">—</span></div>
          <div class="stat"><b>下次定时</b><span id="stNext">—</span></div>
          <div class="stat"><b>最近一次数据更新</b><span id="stWf">—</span></div>
        <div class="stat"><b>草稿未发布</b><span id="stDraft"><button type="button" class="linkbtn" data-draft-only="1" hidden>—</button></span></div>
        </div>
        <div class="err" id="stErr"></div>
        <div class="actions">
          <button type="button" id="keepBtn">立即保活一次</button>
          <button type="button" class="ghost" id="refreshBtn">刷新状态</button>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><b>站点体检</b><span class="hint">绿色=正常，红色=需要处理</span></div>
        <div class="status-list" id="healthBox"><div class="empty">加载中…</div></div>
        <div class="row-actions">
          <button type="button" class="ghost" data-copy="__SITE__/sitemap.xml">复制 sitemap.xml</button>
          <button type="button" class="ghost" data-copy="__SITE__/llms.txt">复制 llms.txt</button>
          <button type="button" class="ghost" data-copy="__SITE__/robots.txt">复制 robots.txt</button>
          <button type="button" class="ghost" id="healthReload">刷新体检</button>
        </div>
        <p class="hint">搜索引擎的「提交站点地图」框里，直接粘贴上面复制的地址即可。</p>
      </div>
      <div class="card">
        <div class="card-head"><b>还能补的设置</b><span class="hint">不影响访问，但补齐对收录和访客体验有用</span></div>
        <div class="status-list" id="todoBox"><div class="empty">加载中…</div></div>
        <div class="row-actions"><button type="button" class="ghost" id="todoReload">重新检查</button></div>
      </div>
    </section>

    <section class="pane" id="pane-links" hidden>
      <div class="bar">
        <div><h1>友链</h1><div class="sub">显示在排行榜页面上的友情链接</div></div>
        <button type="button" class="ghost" id="linkProbe" title="逐个请求一次，检查网址现在还能不能打开">检查链接</button> <button type="button" id="addLinkBtn">添加友链</button> <span class="probe-at" id="linkProbeAt" aria-live="polite"></span>
      </div>
      <div class="intro">友链会显示在排行榜页面的友情链接区域。名称建议 40 字以内，网址必须以 http:// 或 https:// 开头，最多 50 条。删除后刷新首页立刻生效（浏览器若还留着旧页面，Ctrl+F5 一次即可）。</div>
      <div class="card">
        <div class="msg">当前 <span id="linkCount">0</span> 条</div>
        <table>
          <thead><tr><th>名称</th><th>网址</th><th>描述</th><th style="width:130px">操作</th></tr></thead>
          <tbody id="linkBody"><tr><td colspan="4" class="empty">加载中…</td></tr></tbody>
        </table>
      </div>
    </section>

    <section class="pane" id="pane-ad" data-sec="fixed" hidden>
      <div class="bar"><div><h1>广告</h1><div class="sub">${AD_SLOTS.length} 个位置 + 顶部滚动条：逐格开关、逐格代码、点开可以跳链接或弹窗</div></div></div>
      <div class="intro">勾上并保存就出现在那个位置，不勾就完全不渲染（不留白）。<b>固定位</b>是通栏，<b>信息流位</b>插在列表中间、间隔自己填（1–${AD_EVERY_MAX} 条之间的任意整数）。每格可以单独设「点击行为」：填弹窗内容 → 点击就地弹窗；只填链接 → 新窗口打开。位置示意图：<code>docs/shots/ad-slots.png</code>。 注意：站点已启用安全策略（CSP），外部广告脚本（<code>&lt;script src=&quot;https://…&quot;&gt;</code>）会被浏览器拒绝执行；纯 HTML、图片、iframe 都正常。</div>

        <div class="segtabs" data-group="ad"><button type="button" class="is-on" data-adsec="fixed">固定位 6</button><button type="button" data-adsec="inline">信息流位 3</button><button type="button" data-adsec="ticker">顶部滚动条</button></div>
      <div class="card ticker-card" data-sec="ticker">
        <div class="card-head"><div><h2>顶部滚动条</h2><p class="desc">出现在<b>首页与导航页的顶部</b>（文章页、问答页是独立页面，不放这条）的一条滚动文字，适合活动通知或一句话公告。开启后文案至少 6 个字，占位内容（123 / test）会被拒绝。访客点 × 可以关掉，本机会记住 7 天。</p></div>
          <label class="toggle"><input type="checkbox" id="ticker-enabled">开启</label></div>
        <div class="grid2">
          <label class="field">滚动文字（最多 200 字）<input type="text" id="ticker-text" maxlength="200" placeholder="例如：本站数据每 3 小时自动更新一次"></label>
          <label class="field">滚动速度（秒 / 圈，6–60，越小越快）<input type="number" id="ticker-speed" min="6" max="60" step="1" value="18"></label>
        </div>
        <p class="tickwarn" id="tickerWarn" hidden></p>
        <div class="grid2">
          <label class="field">点击跳转链接（可选）<input type="url" id="ticker-link" placeholder="https://…"></label>
          <label class="field">点击弹窗内容（可选，HTML）<textarea class="code" id="ticker-modal" rows="2" maxlength="20000" placeholder="填了就点开弹窗，优先于链接"></textarea></label>
        </div>
        <div class="ad-note"><b>提示</b><span>不填文字也不填弹窗内容时不能开启；滚动条只在首页/导航页顶部出现，不影响文章页。</span></div>
      </div>

      <div class="ad-sec" data-sec="fixed"><b>固定位</b><span>通栏，跟着页面布局走</span></div>
      <div class="ad-grid" data-sec="fixed">${AD_SLOTS.filter((s) => s.kind === 'fixed').map(adCardHtml).join('')}</div>

      <div class="ad-sec" data-sec="inline"><b>信息流位</b><span>插在列表中间，间隔可调</span></div>
      <div class="ad-grid" data-sec="inline">${AD_SLOTS.filter((s) => s.kind === 'inline').map(adCardHtml).join('')}</div>

      <div class="card">
        <div class="actions"><button type="button" data-save="ad">保存全部广告设置</button></div>
        <div class="hint">保存后前台刷新立刻生效（Worker 会把新配置直接写回边缘缓存）。只粘贴来源可信的代码，带 <code>&lt;script&gt;</code> 也会执行。</div>
      </div>
    </section>

      <section class="pane" id="pane-keys" hidden>
      <div class="bar">
        <div><h1>设置与密钥</h1><p class="sub">要填的东西都在这：翻译额度、百度准入密钥、IndexNow Key</p></div>
        <div class="bar-actions"><button class="btn primary" type="button" data-save="runtime">保存设置</button></div>
      </div>
      <p class="intro">这些值存在 <code>data/site.json</code> 的 <code>runtime</code> 分组里，保存后<b>立刻生效</b>，不需要去 Cloudflare 改任何变量。留空的项会自动回落到环境变量或内置默认值。</p>
      <div class="card" id="keysCheck">
        <div class="card-head"><div><h2>密钥自检</h2><p class="desc">一屏看完全部密钥与入口：哪项配了、哪项没配、地址对不对。只显示「有没有」，密钥内容只在 IndexNow Key 与 key 文件地址里出现（它们本来就是公开的）。</p></div><button type="button" class="ghost small" id="keysReload">重新检查</button></div>
        <div class="status-list" id="keysCheckBox"><p class="empty">读取中…</p></div>
        <div class="hint">GitHub Token 与 Workers AI 只能配在 Cloudflare（后台不保存），这里只反映「当前有没有生效」。</div>
      </div>
      <div class="card">
        <div class="card-head"><div><h2>服务状态</h2><p class="desc">只显示「有没有」，不会显示任何密钥内容。</p></div><button type="button" class="ghost small" id="trReload">刷新</button></div>
        <div class="status-list" id="trStatus"><p class="empty">读取中…</p></div>
      </div>
      <div class="card">
        <div class="card-head"><div><h2>翻译额度</h2><p class="desc">MyMemory 按邮箱算额度，Workers AI 按次数封顶。</p></div></div>
        <label for="rtEmails">MyMemory 联系邮箱（多个用逗号分隔，最多 20 个）</label>
        <textarea id="rtEmails" rows="2" maxlength="1000" placeholder="you@gmail.com"></textarea>
        <div class="hint">MyMemory 的免费额度<b>按邮箱</b>算（不带邮箱约 5 千字符/天，带邮箱约 5 万字符/天），一个用尽自动换下一个。Gmail / Outlook 支持 <code>名字+1@gmail.com</code> 这种别名，都进同一个信箱，所以可以点下面的按钮批量加。</div>
        <div class="actions"><button type="button" class="ghost small" id="rtAlias">按 +别名 生成 5 个</button></div>
        <label for="rtAiCap">Workers AI 每天最多调用多少次</label>
        <input type="number" id="rtAiCap" min="0" max="100000" step="1" placeholder="留空 = 用环境变量 AI_DAILY_CAP，或默认 400">
        <div class="hint">填 <b>0</b> = 不限制（不建议）；可填 1–100000。Workers AI 每天有 10,000 Neurons 免费额度，m2m100 这种小模型一次消耗很小，400 次大约只用到几百 Neuron；到上限只会停掉这条兜底链路，不会扣钱。</div>
        <div class="status-list" id="rtUsage"><p class="empty">读取中…</p></div>
      </div>
      <div class="card">
        <div class="card-head"><div><h2>收录密钥</h2><p class="desc">填了就会用；留空则跳过对应推送，不影响其它功能。</p></div></div>
        <label for="rtBaiduToken">百度准入密钥（BAIDU_TOKEN）</label>
        <div class="secret"><input type="password" id="rtBaiduToken" maxlength="200" placeholder="百度搜索资源平台 → 普通收录 → API 提交 → 准入密钥" autocomplete="off"><button type="button" class="ghost small" data-eye="rtBaiduToken">显示</button></div>
        <div class="hint">拿法见「收录提交」页的「百度准入密钥在哪拿」。填这里就不必再去 Cloudflare 配变量；两边都填时以这里为准。</div>
        <label for="rtIndexKey">IndexNow Key</label>
        <div class="secret"><input type="password" id="rtIndexKey" maxlength="100" placeholder="留空 = 按仓库信息自动生成一个" autocomplete="off"><button type="button" class="ghost small" data-eye="rtIndexKey">显示</button></div>
        <div class="vf-grid">
          <div><label for="vfBytedance">字节 / 豆包 验证码</label><input type="text" id="vfBytedance" data-vf="bytedance" maxlength="200" placeholder="字节搜索资源平台的 meta content" autocomplete="off"></div>
          <div><label for="vfSogou">搜狗 / 元宝 验证码</label><input type="text" id="vfSogou" data-vf="sogou" maxlength="200" placeholder="搜狗站长平台的 meta content" autocomplete="off"></div>
          <div><label for="vfShenma">神马 / 夸克 验证码</label><input type="text" id="vfShenma" data-vf="shenma" maxlength="200" placeholder="神马站长平台的 meta content" autocomplete="off"></div>
        </div>
        <div class="hint">填好保存后，前台首页的 <code>&lt;head&gt;</code> 会自动带上对应的 meta 验证标签，不用手动改 index.html。</div>
        <div class="hint">IndexNow 要求站点根目录有一个 <code>&lt;key&gt;.txt</code>，本站会自动提供（地址在「收录提交」页）。想用 Bing Webmaster 生成的那个，就填这里。</div>
        <div class="actions"><button type="button" data-save="runtime">保存设置</button><span class="msg" id="rtMsg"></span></div>
      </div>
      <div class="card">
        <div class="card-head"><div><h2>还需要的两个环境变量</h2><p class="desc">这两个是密钥，只能放在 Cloudflare 里，后台不保存。</p></div></div>
        <div class="kv"><b>GITHUB_TOKEN</b><span>Variables and Secrets → 添加 Secret。权限给 Contents: Read and write、Actions: Read and write（保存、保活、看工作流状态都要用）。</span></div>
        <div class="kv"><b>Workers AI</b><span>这是绑定不是变量：Bindings → + Add → Workers AI，Variable name 必须填 <b>AI</b>，保存后 Deploy。绑定后 MyMemory 限流时自动兜底。</span></div>
        <div class="kv"><b>在哪儿改</b><span><a href="https://dash.cloudflare.com/?to=/:account/workers" target="_blank" rel="noopener">Cloudflare → Workers &amp; Pages</a> → 选中你的 Worker → <b>Settings</b> → <b>Variables and Secrets</b>。仓库 Secrets（自动部署用）在 <a href="https://github.com/xiaoh2018/github-rank/settings/secrets/actions" target="_blank" rel="noopener">GitHub 仓库 → Settings → Secrets and variables → Actions</a>。</span></div>
      </div>
    </section>

    <section class="pane" id="pane-translate" hidden>
      <div class="bar">
        <div><h1>翻译</h1><p class="sub">看链路状态、实测一次；邮箱和额度在「设置与密钥」里改</p></div>
        <div class="bar-actions"><a class="btn" href="#keys" data-goto="keys">去设置与密钥</a></div>
      </div>
      <p class="intro">翻译顺序：<b>先查译文缓存</b>（同一段英文只翻一次，不重复花额度）→ <b>MyMemory</b>（免费、不需要 Key）→ <b>Workers AI</b>（需要在 Cloudflare 绑定，变量名必须是 <b>AI</b>）。长文本按句子切块逐段翻，失败原因会分类显示（网络不通 / 额度用完 / 服务端报错 / 未绑定）。</p>
      <div class="card">
        <div class="card-head"><div><h2>实测一次</h2><p class="desc">拿一段英文同时打两条链路，看谁给出结果、各花多少毫秒。</p></div></div>
        <label for="trText">英文原文</label>
        <textarea id="trText" maxlength="400" spellcheck="false">A fast, static GitHub trending board built on Cloudflare Workers.</textarea>
        <div class="hint">400 字以内；留空会用默认示例句。</div>
        <div class="actions"><button type="button" id="trRun">开始实测</button><span class="msg" id="trNote"></span></div>
        <div id="trOut"></div>
      </div>
      <div class="card">
        <div class="card-head"><div><h2>为什么有时候还是英文</h2></div></div>
        <div class="kv"><b>额度用完</b><span>MyMemory 按邮箱计额，一个邮箱用尽会换下一个；全用完且没绑 Workers AI 时，会先显示英文，等第二天恢复。</span></div>
        <div class="kv"><b>刚到的新仓库</b><span>仓库简介第一次被抓到时没有译文，自动翻译要一两秒，后台开「翻译 → 实测一次」能立刻看到哪条链路可用。</span></div>
        <div class="kv"><b>译文缓存</b><span>同一段英文只翻一次，命中缓存时不会产生任何调用，所以第二次几乎立刻变中文。</span></div>
      </div>
    </section>


    <section class="pane" id="pane-layout" hidden>
        <div class="bar"><div><h1>榜单布局</h1><div class="sub">榜单几列、侧栏放哪、开发者 / 组织榜怎么排、文章页要不要侧栏</div></div></div>
        <div class="intro">这四项都只影响排版，不影响数据。保存后刷新首页 / 文章页立刻生效；移动端一律单列，避免挤成一条。</div>
        <div class="card">
          <div class="card-head"><div><h2>榜单列数</h2><p class="desc">项目榜、开发者榜、组织榜都用这一档。</p></div></div>
          <div class="choice-grid">
            <label class="choice"><input type="radio" name="layout-mode" value="auto"><span class="lp lp-hint"><i></i><i></i></span><span class="choice-t">自动<b>随屏幕宽度</b></span></label>
            <label class="choice"><input type="radio" name="layout-mode" value="single"><span class="lp lp1"><i></i></span><span class="choice-t">单列<b>一行一个</b></span></label>
            <label class="choice"><input type="radio" name="layout-mode" value="double"><span class="lp lp2"><i></i><i></i></span><span class="choice-t">双列<b>900px 以上两栏</b></span></label>
            <label class="choice"><input type="radio" name="layout-mode" value="triple"><span class="lp lp3"><i></i><i></i><i></i></span><span class="choice-t">三列<b>1280px 以上三栏</b></span></label>
          </div>
          <h2 style="margin-top:26px">侧栏位置</h2>
          <p class="desc">语言分布、项目最多的作者 / 组织、榜单变化这三块放哪。</p>
          <div class="choice-grid">
            <label class="choice"><input type="radio" name="layout-side" value="right"><span class="choice-t">右侧<b>桌面常见</b></span></label>
            <label class="choice"><input type="radio" name="layout-side" value="below"><span class="choice-t">榜单下方<b>整行铺开、可并排</b></span></label>
          </div>
          <h2 style="margin-top:26px">开发者 / 组织榜列数</h2>
          <p class="desc">只影响「开发者榜」「组织榜」两个视图；侧栏放下方时差别最明显。</p>
          <div class="choice-grid">
            <label class="choice"><input type="radio" name="layout-users" value="auto"><span class="choice-t">跟榜单一致<b>默认</b></span></label>
            <label class="choice"><input type="radio" name="layout-users" value="single"><span class="lp lp1"><i></i></span><span class="choice-t">单列</span></label>
            <label class="choice"><input type="radio" name="layout-users" value="double"><span class="lp lp2"><i></i><i></i></span><span class="choice-t">双列</span></label>
            <label class="choice"><input type="radio" name="layout-users" value="triple"><span class="lp lp3"><i></i><i></i><i></i></span><span class="choice-t">三列<b>1280px 以上三栏</b></span></label>
          </div>
          <h2 style="margin-top:26px">文章页侧栏</h2>
          <p class="desc">文章页（/articles）是博客式排版：默认左侧文章列表、右侧关于站点与分类。这里决定侧栏放哪。</p>
          <div class="choice-grid">
            <label class="choice"><input type="radio" name="layout-articleSide" value="right"><span class="choice-t">右侧<b>默认</b></span></label>
            <label class="choice"><input type="radio" name="layout-articleSide" value="left"><span class="choice-t">左侧</span></label>
            <label class="choice"><input type="radio" name="layout-articleSide" value="none"><span class="choice-t">不要侧栏<b>整行通栏</b></span></label>
          </div>
          <div class="actions"><button type="button" data-save="layout">保存榜单布局</button></div>
        </div>
      </section>

  <section class="pane" id="pane-contact" hidden>
      <div class="bar"><div><h1>联系方式</h1><div class="sub">让访客找到你</div></div></div>
      <div class="intro">用来展示微信、邮箱或二维码，方便访客联系你。全部留空或关闭开关时不显示。「悬浮按钮」不单独设置：它跟随本页的「显示联系方式」开关，打开后站点上会出现悬浮的联系入口（需站点页面支持）。</div>
      <div class="card">
        <label class="toggle"><input type="checkbox" id="contact-enabled">显示联系方式（同时控制悬浮按钮）</label>
        <label for="contact-title">标题</label>
        <input type="text" id="contact-title" maxlength="20" placeholder="联系我">
        <div class="hint">弹窗或卡片顶部显示的文字，20 字以内。</div>
        <label for="contact-wechat">微信号</label>
        <input type="text" id="contact-wechat" maxlength="60" placeholder="例如 your_wechat">
        <div class="hint">直接填写微信号；不想公开就留空，改用二维码或邮箱。</div>
        <label for="contact-qrUrl">二维码图片地址</label>
        <input type="url" id="contact-qrUrl" maxlength="300" placeholder="https://…">
        <div class="hint">把二维码图片上传到图床后粘贴图片的 https 网址。没有就留空。</div>
        <div class="qrprev" id="contactQrPrev" hidden>
          <img id="contactQrImg" alt="二维码预览">
          <div><b>访客看到的就是这张</b><div class="hint" style="margin:2px 0 0">建议正方形、≥300×300；白底更清楚。</div></div>
        </div>
        <label for="contact-email">邮箱</label>
        <input type="text" id="contact-email" maxlength="120" placeholder="you@example.com">
        <div class="hint">用于接收合作或反馈，可留空。</div>
        <label for="contact-note">说明</label>
        <input type="text" id="contact-note" maxlength="200" placeholder="例如：合作请备注来意">
        <div class="hint">显示在联系方式下方的一句话，200 字以内。</div>
        <div class="actions"><button type="button" data-save="contact">保存联系方式</button></div>
      </div>
    </section>

    <section class="pane" id="pane-beian" hidden>
      <div class="bar"><div><h1>备案信息</h1><div class="sub">网站底部的备案号</div></div></div>
      <div class="intro">国内服务器的网站需要备案号，并在页脚展示。没有备案号就关闭开关，页脚不会显示备案信息；打开开关但字段为空，页脚会只显示底部文字。</div>
      <div class="card">
        <label class="toggle"><input type="checkbox" id="beian-enabled">在页脚显示备案信息</label>
        <p class="beianstate" id="beianState" role="status" aria-live="polite" hidden></p>
        <label for="beian-icp">ICP 备案号</label>
        <input type="text" id="beian-icp" maxlength="60" placeholder="京ICP备12345678号">
        <div class="hint">形如 京ICP备12345678号，没有就留空并关闭开关。</div>
        <label for="beian-icpUrl">ICP 备案链接</label>
        <input type="url" id="beian-icpUrl" maxlength="300" placeholder="https://beian.miit.gov.cn/">
        <div class="hint">点击备案号跳转的网址，默认是工信部查询页，一般不用改。</div>
        <label for="beian-police">公安备案号</label>
        <input type="text" id="beian-police" maxlength="60" placeholder="京公网安备 11010202000000号">
        <div class="hint">公安备案号，没有就留空。</div>
        <label for="beian-policeUrl">公安备案链接</label>
        <input type="url" id="beian-policeUrl" maxlength="300" placeholder="https://www.beian.gov.cn/">
        <div class="hint">点击公安备案号跳转的网址，可留空。</div>
        <label for="beian-text">底部文字</label>
        <input type="text" id="beian-text" maxlength="200" placeholder="© 2026 你的网站名">
        <div class="hint">版权或其他说明，200 字以内，可留空。</div>
        <div class="actions"><button type="button" data-save="beian">保存备案信息</button></div>
      </div>
    </section>

    <section class="pane" id="pane-nav" hidden>
      <div class="bar"><div><h1>导航页</h1><div class="sub">前台顶部「导航」标签里的分类与站点卡片</div></div>
        <div class="row-actions"><button type="button" class="ghost" id="navImport">批量导入</button><button type="button" id="navAddGroup">＋ 分类</button></div></div>
      <div class="intro">分类 + 站点，前台按卡片排（每个分类一块）。填了网址可以点「自动获取」把标题、描述、图标抓回来；抓不到就手填。标签、别名和用途会参与前台任务搜索，例如「图片压缩」「兼容性排查」。最多 20 个分类、400 个站点，保存后前台立刻生效。</div>
      <div class="card nav-toolbar">
        <input type="search" id="navFilter" aria-label="筛选常用站点" placeholder="筛选站点：名称 / 网址 / 描述">
        <span class="nav-stat" id="navStat">—</span>
        <span class="nav-errsum" id="navErrSum" hidden aria-live="polite"></span>
      </div>
      <div id="navAdmin"><p class="empty">读取中…</p></div>
      <div class="card">
        <div class="actions"><button type="button" data-save="nav">保存导航页</button></div>
        <div class="hint" id="navMsg">写回 data/nav.json；保存后前台刷新即生效（Worker 会刷边缘缓存）。</div>
      </div>
    </section>

    <dialog id="navImpDlg">
      <h2>批量导入站点</h2>
      <p class="desc">每行一个，格式：<code>名称 | 网址 | 描述 | 图标(可空) | 标签 | 别名 | 用途</code>，后三列用逗号分隔，也支持 Tab。会导入到<b>第一个分类</b>，导入完记得点保存。</p>
      <textarea class="code" id="navImpText" rows="10" placeholder="GitHub | https://github.com | 全球最大代码托管平台&#10;MDN | https://developer.mozilla.org | Web 开发文档"></textarea>
      <div class="row" style="margin-top:8px;align-items:center">
        <input type="file" id="navImpFile" accept=".txt,.csv,text/plain,text/csv" aria-label="选择要导入的 txt 或 csv 文件" style="max-width:330px">
        <span class="hint" style="margin:0">或者选一个 .txt / .csv 文件（每行一个站点，列用 | 或 Tab 分隔）</span>
      </div>
      <div id="navImpPrev" class="imp-prev" aria-live="polite" hidden></div>
      <p class="imp-sum" id="navImpSum">粘贴或选文件后会自动检查一遍：重复的、协议不对的、缺网址的都会先列出来，能导入几条、跳过几条写在这里。</p>
      <div class="actions"><button type="button" class="ghost" id="navImpCancel">取消</button><button type="button" id="navImpGo">导入</button></div>
    </dialog>

        <dialog id="adPrevDlg" class="wide">
      <div class="dlg-head"><b>广告预览</b><div class="dlg-head-actions"><button type="button" class="ghost small" id="adPrevX">关闭</button></div></div>
      <div class="art-col"><div class="ad-prev-wrap" id="adPrevBody"></div></div>
    </dialog>
    <section class="pane" id="pane-submit" hidden>
      <div class="bar">
        <div><h1>收录与平台</h1><p class="sub">把新榜单和文章主动告诉搜索引擎与大模型</p></div>
        <div class="bar-actions"><label class="toggle inline"><input type="checkbox" id="subForce"> 强制再推一次</label><button class="btn ghost" type="button" id="subTest" title="演练：只校验配置与地址，不会真的发请求，不消耗配额">演练（不发请求）</button><button class="btn ghost" type="button" id="subRunIN">只推 IndexNow</button><button class="btn ghost" type="button" id="subRunBD">只推百度</button><button class="btn primary" type="button" id="subRun">全部提交</button></div>
      </div>
              <div class="segtabs" data-group="seogeo"><button type="button" class="is-on" data-go="seo">SEO 基础</button><button type="button" data-go="qa">问答（GEO）</button><button type="button" data-go="submit">收录与平台</button></div>
      <p class="intro">提交走 IndexNow（Bing、Yandex、Seznam 共用）和百度主动推送；豆包、通义千问、ChatGPT 这些没有公开的收录接口，靠 robots.txt 放行 + llms.txt + 站点地图被爬到。<b>建议每天点一次，或者交给 Actions 定时。</b></p>
      <div class="card" id="indexCheck">
        <div class="card-head"><div><h2>收录自查</h2><p class="desc">查的是「我们这边能确定的事实」：页面状态、robots、canonical、在不在站点地图、上次推没推过。真正有没有被收录，只能去平台后台看。</p></div></div>
        <div class="ick-row"><input type="text" id="ickUrl" aria-label="要检查的地址（留空查首页）" placeholder="留空查首页；也可以填 /articles 或某篇文章地址"><button class="btn primary" type="button" id="ickRun">查一下</button></div>
        <div id="ickOut" class="ick-out"></div>
        <details class="ick-batch">
          <summary>批量查（一次最多 20 条，一行一条）</summary>
          <textarea id="ickBatch" rows="4" aria-label="批量检查的地址，一行一条" placeholder="一行一条；可以填 /、/articles 或某篇文章地址"></textarea>
          <div class="ick-row"><button class="btn ghost" type="button" id="ickFillSitemap">把 sitemap 里的地址填进来</button><button class="btn" type="button" id="ickBatchRun">批量查一下</button></div>
          <p class="ick-hint">↔ 表格列比较多：窄屏时可以左右滑动查看。</p>
          <div id="ickTable" class="ick-out"></div>
        </details>
        <details id="ickLogWrap">
          <summary>最近查询记录（保留最近 50 条，存在边缘缓存里）</summary>
          <div class="ick-row"><button class="btn ghost" type="button" id="ickLogReload">刷新记录</button><button class="btn ghost" type="button" id="ickLogCopy">复制挂着的地址</button><button class="btn ghost" type="button" id="ickLogCsv">下载 CSV</button><button class="btn ghost" type="button" id="ickLogClear">清空记录</button></div>
          <div id="ickTrend" class="ick-trend" aria-live="polite"></div>
      <p class="ick-hint" id="smNever" aria-live="polite" hidden></p>
      <p class="ick-hint" id="logBad" aria-live="polite" hidden></p>
          <div id="ickLogBox" class="ick-out"></div>
        </details>
                <details id="cronWrap">
          <summary>定时自查（每天自动跑一次，人不用点）</summary>
          <div class="cron-tok">
            <label for="seo-indexCronToken">定时令牌（Actions 调用 /api/index-cron 时带上它；这里只保存哈希，原文请自己留好）</label>
            <div class="ick-row">
              <input type="text" id="seo-indexCronToken" maxlength="64" placeholder="点「生成随机令牌」，或粘贴你自己的" aria-label="定时令牌">
              <button class="btn ghost" type="button" id="cronTokGen">生成随机令牌</button>
              <button class="btn" type="button" data-save="seo" id="cronTokSave">保存令牌</button>
            </div>
            <p class="note" id="cronTokState" aria-live="polite">还没配置。</p>
          </div>
          <p class="note" id="cronState">还没有配置定时令牌：在下面这段配置里填一个，或给 Worker 加 <code>CRON_TOKEN</code> 环境变量。</p>
          <pre class="cron-snip" id="cronSnippet"></pre>
          <p class="note" id="cronNext" aria-live="polite">定时状态还没读到。</p>
          <div class="ick-row"><button class="btn ghost" type="button" id="cronCopy">复制这段配置</button><button class="btn" type="button" id="cronRun">现在跑一次</button></div>
          <p class="note" id="cronMsg"></p>
        </details>
        <p class="hint">平台那边的记录要 24–72 小时才出现（Bing 还要先在站长工具里验证过本站）。这里能证明的只有「页面允许收录、我们推过」。</p>
      </div>
      <div class="card" id="geoCard">
        <div class="card-head"><div><h2>GEO 平台清单：每个平台怎么弄</h2><p class="desc">国内 AI 搜索没有「提交就被引用」的直通车——它们各自接的是某家搜索索引。下面是逐个平台的入口、要填的参数、能不能一键。</p></div></div>
        <table class="geo-plat">
          <thead><tr><th>平台 / 索引</th><th>要做什么</th><th>要填的参数</th><th>能一键吗</th></tr></thead>
          <tbody>
            <tr><td><b>Bing / IndexNow</b><br><span class="desc">DeepSeek、Kimi、秘塔的联网搜索多半吃必应索引</span></td><td>后台「立即提交」已经调 IndexNow 推送；再到 Bing Webmaster Tools 加站点、提交 sitemap</td><td>IndexNow Key（自动生成，见上方状态）<br>站点：<code>__SITE__</code></td><td>推送可一键；Bing 后台加站点需登录一次</td></tr>
            <tr><td><b>百度 / 文心</b></td><td>在「设置与密钥」填准入密钥 → 后台「立即提交」自动推普通收录（每日配额）</td><td>准入密钥（ziyuan.baidu.com → 普通收录 → API 提交）</td><td>可一键</td></tr>
            <tr><td><b>字节 / 豆包</b><br><span class="desc">吃 <code>Bytespider</code> 爬虫 + 头条生态</span></td><td>① robots 已放行 Bytespider ② 到字节搜索资源平台加站点、提交 sitemap ③ 发头条号文章并回链</td><td>验证码（HTML 标签形式，填到下面「平台验证码」卡里，我这页会注入 head）</td><td>验证码注入可一键；平台加站点需登录一次</td></tr>
            <tr><td><b>搜狗 / 腾讯元宝</b></td><td>搜狗站长平台加站点 + 提交 sitemap；元宝还会吃公众号内容 → 发公众号文章带回链</td><td>搜狗验证码（同上，可自动注入）</td><td>验证码注入可一键</td></tr>
            <tr><td><b>夸克 / 通义千问</b></td><td>神马搜索站长平台（zhanzhang.sm.cn）加站点 + sitemap 提交</td><td>神马验证码（可自动注入）</td><td>验证码注入可一键</td></tr>
            <tr><td><b>Google</b></td><td>Search Console 加资源、提交 sitemap</td><td>无需本站参数</td><td>手动（需登录）</td></tr>
          </tbody>
        </table>
        <div class="copybox"><input id="geoSm" value="__SITE__/sitemap.xml" aria-label="站点地图地址" readonly><button type="button" class="ghost" data-copy="geoSm">复制 sitemap 地址</button></div>
        <div class="copybox"><input id="geoLlms" value="__SITE__/llms.txt" aria-label="llms.txt 地址" readonly><button type="button" class="ghost" data-copy="geoLlms">复制 llms.txt</button></div>
        <div class="hint">把这两个地址贴到各平台的「sitemap 提交」框里即可；验证码填到下面「平台验证码」卡，保存后前台 head 会自动带上对应的 meta 标签。</div>
      </div>
      <div class="card">
        <div class="card-head"><b>当前状态</b><button class="btn sm" type="button" id="subReload">刷新</button></div>
        <div id="subStatus"><p class="empty">读取中…</p></div>
      </div>
      <div class="card">
        <div class="card-head"><b>提交结果</b></div>
        <div id="subOut"><p class="empty">还没有在本次会话里提交过。上次结果会显示在「当前状态」里；点右上角「全部提交」可立即推一次。</p></div>
      </div>
      <div class="card">
        <div class="card-head"><b>IndexNow 一直失败？照这三步查</b></div>
        <ol class="steps">
          <li>先看上面「IndexNow key」那行的 <b>key 文件</b>能不能直接在浏览器打开。能打开应该只显示一串字符；打不开（404）说明 Worker 还是旧版 —— 这个路由是新加的，部署一次就好了。</li>
          <li>能打开但提交仍失败：多半是 <b>域名对不上</b>。IndexNow 要求提交的 host 与 keyLocation 同域，请把「SEO 与 GEO → 站点地址」写成真实访问域名 <code>__SITE__</code>，不要用 workers.dev 备用域名。</li>
          <li>手工入口：<a href="https://www.bing.com/webmasters/indexnow" target="_blank" rel="noopener">Bing Webmaster → IndexNow</a>（Bing / Yandex / Seznam / Naver 共用），规范见 <a href="https://www.indexnow.org/documentation" target="_blank" rel="noopener">indexnow.org</a>；本质就是把 URL 列表 POST 到 <code>https://api.indexnow.org/indexnow</code>，本站的「立即提交」替你做这一步。</li>
        </ol>
      </div>
      <div class="card">
        <div class="card-head"><b>百度准入密钥在哪拿</b></div>
        <ol class="steps">
          <li>打开 <a href="https://ziyuan.baidu.com/site/index" target="_blank" rel="noopener">百度搜索资源平台 → 站点管理</a>，确认 <code>__HOST__</code> 已验证（HTML 验证的 meta 本站已内置）。</li>
          <li>左侧 <a href="https://ziyuan.baidu.com/dailysubmit/index" target="_blank" rel="noopener">普通收录 → API 提交</a>，页面上「准入密钥」那一串就是 <code>BAIDU_TOKEN</code>。</li>
          <li>粘到 <a href="#translate" data-goto="translate">翻译与密钥 → 运行设置 → 百度准入密钥</a>，保存后回本页点「立即提交」，结果里会显示百度返回的 <code>success</code> 与 <code>remain</code>。</li>
        </ol>
      </div>
      <div class="card">
        <div class="card-head"><b>配好之后放在哪（Cloudflare 变量）</b></div>
        <ol class="steps">
          <li>打开 <a href="https://dash.cloudflare.com/" target="_blank" rel="noopener">dash.cloudflare.com</a> → 左侧 <b>Workers &amp; Pages</b> → 点站点用的那个 Worker。</li>
          <li>上方 <b>Settings</b> → <b>Variables and Secrets</b> → <b>+ Add</b>。</li>
          <li>Type 选 <b>Secret</b>，Name 填 <code>BAIDU_TOKEN</code>，Value 粘贴百度「准入密钥」→ <b>Deploy</b>。</li>
          <li>同样位置可加 <code>AI_DAILY_CAP</code>（默认 400）、<code>TRANSLATE_EMAILS</code>（多个邮箱逗号分隔）。</li>
          <li><code>CLOUDFLARE_API_TOKEN</code> / <code>CLOUDFLARE_ACCOUNT_ID</code> 不在这里，它们属于仓库 Secrets（给 GitHub Actions 自动部署用）。</li>
          <li>改完刷新本页，「百度推送」那一行会从「没配」变成「已配置」。</li>
        </ol>
      </div>
      <div class="card">
        <div class="card-head"><b>这些 Token 在哪拿</b></div>
        <div class="kv"><span class="kv-k">百度推送</span><span class="kv-v"><a href="https://ziyuan.baidu.com/dailysubmit/index" target="_blank" rel="noopener">百度搜索资源平台 → 数据引入 → 普通收录 → API 提交</a>，准入密钥就是 <code>BAIDU_TOKEN</code></span></div>
        <div class="kv"><span class="kv-k">IndexNow</span><span class="kv-v"><a href="https://www.bing.com/webmasters/indexnow" target="_blank" rel="noopener">Bing Webmaster → IndexNow</a>，key 由本站自动生成，不用申请</span></div>
        <div class="kv"><span class="kv-k">Google</span><span class="kv-v"><a href="https://search.google.com/search-console" target="_blank" rel="noopener">Search Console</a> → 站点地图 → 提交 sitemap.xml</span></div>
        <div class="kv"><span class="kv-k">Cloudflare Token</span><span class="kv-v"><a href="https://dash.cloudflare.com/profile/api-tokens" target="_blank" rel="noopener">API Tokens</a> → 模板「编辑 Cloudflare Workers」→ 权限 Account·Workers Scripts·Edit + Zone·Workers Routes·Edit</span></div>
        <div class="kv"><span class="kv-k">Account ID</span><span class="kv-v"><a href="https://dash.cloudflare.com/" target="_blank" rel="noopener">Cloudflare 首页</a>右侧栏「账户 ID」</span></div>
        <div class="kv"><span class="kv-k">存在哪</span><span class="kv-v"><a href="https://github.com/xiaoh2018/github-rank/settings/secrets/actions" target="_blank" rel="noopener">仓库 Settings → Secrets → Actions</a> 加 <code>CLOUDFLARE_API_TOKEN</code>、<code>CLOUDFLARE_ACCOUNT_ID</code>、<code>BAIDU_TOKEN</code></span></div>
      </div>
    </section>
<section class="pane" id="pane-seo" hidden>
      <div class="bar"><div><h1>SEO 与 GEO</h1><div class="sub">搜索结果、分享卡片，以及给 AI 搜索看的摘要与问答</div></div></div>
        <div class="segtabs" data-group="seogeo"><button type="button" class="is-on" data-go="seo">SEO 基础</button><button type="button" data-go="qa">问答（GEO）</button><button type="button" data-go="submit">收录与平台</button></div>
      <div class="intro">上半部分写进标题和 meta 标签，决定搜索结果与微信、微博分享卡片的样子；下半部分是给 AI 搜索（ChatGPT、Perplexity 等）看的摘要和问答。两块都在同一个标签里，保存后刷新首页立刻生效（浏览器若还留着旧页面，Ctrl+F5 一次即可）。</div>
      <div class="card">
        <label for="seo-siteName">站点名称</label>
        <input type="text" id="seo-siteName" maxlength="60" placeholder="GitHub 项目排行榜">
        <div class="hint">网站的名字，会出现在分享卡片和浏览器标签上，60 字以内。</div>
        <label for="seo-title">页面标题</label>
        <input type="text" id="seo-title" maxlength="100" placeholder="GitHub 热门项目排行榜">
        <div class="hint">建议 30 字以内，把最核心的关键词放在前面。</div>
        <label for="seo-description">页面描述</label>
        <textarea id="seo-description" maxlength="300" placeholder="每周自动更新 GitHub 热门开源项目的 Star 数、增长和分类……"></textarea>
        <div class="hint">建议 80–120 字，说清楚网站是什么、有什么价值，搜索结果里会显示这段话。</div>
        <label for="seo-keywords">关键词</label>
        <input type="text" id="seo-keywords" maxlength="300" placeholder="GitHub, 开源项目, 排行榜">
        <div class="hint">3–8 个词，用英文逗号分隔。现在对搜索排名影响较小，可以留空。</div>
        <label for="seo-ogImage">分享图地址</label>
        <input type="url" id="seo-ogImage" maxlength="300" placeholder="https://…/cover.png">
        <div class="hint">建议 1200×630 的图片网址，以 https 开头。留空则分享时不带图片。</div>
        <label for="seo-siteUrl">站点网址</label>
        <input type="url" id="seo-siteUrl" maxlength="300" placeholder="https://example.com">
        <div class="hint">填完整的 https 网址，末尾不带斜杠。用于规范链接（canonical）和站点地图，填错会影响收录。</div>
        <div class="actions"><button type="button" data-save="seo">保存 SEO 设置</button></div>
      </div>
      <div class="card">
        <div class="card-head"><div><h2>搜索结果长这样</h2><p class="desc">左边填的东西会决定这段预览。蓝色是标题（60 字内不截断），绿色是网址，灰色是描述（160 字内不截断）。</p></div></div>
        <div class="serp">
          <div class="serp-t" id="serpTitle">GitHub 热门项目排行榜</div>
          <div class="serp-u" id="serpUrl">__HOST__</div>
          <div class="serp-d" id="serpDesc">（这里会显示页面描述，建议 80–120 字）</div>
        </div>
        <div class="cnow" id="serpTitleCnt">—</div>
        <div class="cnow" id="serpDescCnt">—</div>
      </div>
      <div class="card">
        <div class="card-head"><div><h2>GEO 摘要</h2><p class="desc">2–3 句话说清网站是什么、收录了什么、多久更新一次，AI 搜索更容易引用。</p></div></div>
        <textarea id="geo-summary" aria-label="站点简介（给 AI 搜索看的一段话）" maxlength="500" placeholder="本站每 3 小时自动抓取 GitHub 热门开源项目，按星标数、今日增量、语言分类整理成排行榜……"></textarea>
        <div class="hint">500 字以内。</div>
        <h2 style="margin-top:22px">常见问答</h2>
        <p class="desc">写访客最常问的问题和简短回答，最多 20 条。</p>
        <div id="faqList"></div>
        <div class="actions">
          <button type="button" class="ghost" id="faqAdd">新增一条</button>
          <button type="button" data-save="geo">保存 GEO 设置</button>
        </div>
      </div>
    </section>

      <section class="pane" id="pane-qa" hidden>
        <div class="bar"><div><h1>问答（GEO）</h1><p class="sub">访客最常问的问题与答案。前台在 <code>/faq</code> 展示，并把 FAQPage 结构化数据写进页面 head，搜索引擎和 AI 检索器读源码就能拿到。</p></div><div class="actions"><button type="button" class="ghost" id="qaNew">＋ 新问题</button></div></div>
        <div class="segtabs" data-group="seogeo"><button type="button" class="is-on" data-go="seo">SEO 基础</button><button type="button" data-go="qa">问答（GEO）</button><button type="button" data-go="submit">收录与平台</button></div>
        <div class="intro">答案支持 Markdown（标题、列表、表格、代码块）。写法建议：第一句先给结论，再补细节和数字——AI 搜索最容易抽取这种结构。最多 200 条。</div>
        <div class="card">
          <label for="qa-intro">页面导语</label>
          <textarea id="qa-intro" maxlength="600" placeholder="这里整理了关于本站的高频问题：数据从哪来、多久更新、怎么收录、密码怎么拿……"></textarea>
          <div class="hint">600 字以内，显示在问答页顶部。</div>
        </div>
        <div class="card">
          <div class="card-head"><div><h2>问答列表</h2><p class="desc">问题 ≤200 字、答案 ≤4000 字；标签用来分类（如「数据」「使用」「收录」）。用 ↑↓ 调顺序，前台和 llms.txt 都按这个顺序。</p></div></div>
          <div class="toolbar" style="margin:0 0 10px"><input type="search" id="qaFilter" aria-label="筛选问答（问题、答案、标签）" placeholder="筛问题 / 标签 / 答案里的关键词" autocomplete="off"><select id="qaTagFilter" aria-label="按标签筛问题" style="max-width:150px"><option value="">全部标签</option></select><span class="note" id="qaMsg"></span></div>
          <div id="qaList"></div>
          <div class="actions"><span class="nav-errsum" id="qaErrSum" aria-live="polite"></span><button type="button" data-save="qa">保存问答</button><span class="hint" id="qaSaveMsg"></span></div>
        </div>
      </section>
    <section class="pane" id="pane-theme" hidden>
      <div class="bar">
        <div><h1>主题</h1><div class="sub">给整站换一套配色：默认暖纸白，也可切冷色深色或更亮的白</div></div>
        <button type="button" data-save="theme">保存主题</button>
      </div>
      <div class="intro">四种主题都内置在页面里，切换只改 CSS 变量，不重新加载、不影响数据。关掉「允许访客自己切换」后，前台只按这里选的显示。</div>
      <div class="card">
        <div class="card-head"><b>配色</b><span class="msg">点一下选中，再点右上「保存主题」</span></div>
        <p class="themestate" id="themeState" role="status" aria-live="polite" hidden></p>
        <p class="themestate" id="themeClearWrap" hidden><button type="button" class="linkbtn" id="themeClearLocal">清除我这台浏览器的主题选择</button> <span class="hint">清完刷新前台，就会看到站点默认。</span></p>
        <div class="choice-grid">
          <label class="choice"><input type="radio" name="theme-name" value="paper" checked><span class="sw"><i style="background:#fffbf3"></i><i style="background:#e6dcc4"></i><i style="background:#b8860b"></i></span><span class="choice-t">暖纸白<em>当前默认：米白底 + 金棕强调，最像纸质笔记</em></span></label>
          <label class="choice"><input type="radio" name="theme-name" value="ink"><span class="sw"><i style="background:#0b0d11"></i><i style="background:#1b1f27"></i><i style="background:#6366f1"></i></span><span class="choice-t">Linear 冷暗<em>近黑底 + 靛蓝强调，信息密度高、偏工程师审美</em></span></label>
          <label class="choice"><input type="radio" name="theme-name" value="stripe"><span class="sw"><i style="background:#ffffff"></i><i style="background:#f1f2f6"></i><i style="background:#635bff"></i></span><span class="choice-t">Stripe 亮白<em>纯白底 + 靛紫强调，最干净，适合白天看</em></span></label>
          <label class="choice"><input type="radio" name="theme-name" value="notion"><span class="sw"><i style="background:#f7f6f3"></i><i style="background:#e8e6e1"></i><i style="background:#37352f"></i></span><span class="choice-t">Notion 柔灰<em>浅灰底 + 深墨字，长文阅读最舒服</em></span></label>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><b>访客</b></div>
        <label class="toggle"><input type="checkbox" id="theme-allow"> 允许访客在「设置」里自己选主题（关掉就只用上面的）</label>
      </div>
    </section>
    <section class="pane" id="pane-articles" hidden>
      <div class="bar">
        <div><h1>文章</h1><div class="sub">共 <span id="artCount">0</span> 篇，标题、摘要、正文会显示在站点的文章页</div></div>
        <div class="toolbar">
          <button type="button" class="ghost" id="artBulkDel" disabled>删除选中</button>
          <select id="artBulkCat" aria-label="批量改成哪个分类" style="max-width:170px"><option value="">改成分类…</option></select>
          <button type="button" class="ghost" id="artBulkApply" disabled>应用分类</button>
          <button type="button" class="ghost" id="artBulkDraft" disabled>转为草稿</button>
          <button type="button" class="ghost" id="artBulkPub" disabled>发布选中</button>
          <button type="button" class="ghost" id="artAllMatch">全选所有匹配</button>
          <select id="artSort" aria-label="文章排序方式" style="max-width:150px">
            <option value="date-desc">日期（新→旧）</option>
            <option value="date-asc">日期（旧→新）</option>
            <option value="title-asc">标题 A→Z</option>
            <option value="title-desc">标题 Z→A</option>
            <option value="category-asc">按分类</option>
          </select>
          <select id="artCatFilter" aria-label="按分类筛选文章" style="max-width:150px"><option value="">全部分类</option></select>
          <button type="button" class="ghost" id="artUndo" disabled>撤销上一步</button>
          <span class="msg" id="artSelNote" hidden></span>
        <span class="save-msg" id="artInlineMsg" role="status" aria-live="polite"></span>
        </div>
        <button type="button" id="artNew">写新文章</button>
      </div>
      <div class="intro">文章用来沉淀长内容：会被搜索引擎收录，也会被 AI 搜索引用。正文支持 Markdown（标题、列表、代码块、链接、图片），写作时右侧实时预览。保存即发布，刷新文章页即可看到。</div>
      <div class="card">
        <div class="card-head"><b>文章页布局</b><span class="msg">列数 + 侧栏位置</span></div>
        <div class="hint">手机上一律单列，不受这里影响。选「自动」时列数由页面宽度决定：首页较宽（三列起步），文章页带目录栏、会更少一些，所以同一档在两页的列数可能不同。</div>
        <div class="choice-grid">
          <label class="choice"><input type="radio" name="article-cols" value="auto"><span class="choice-t">自动<b>随屏幕宽度</b></span></label>
          <label class="choice"><input type="radio" name="article-cols" value="single"><span class="choice-t">单列<b>一行一篇</b></span></label>
          <label class="choice"><input type="radio" name="article-cols" value="double"><span class="choice-t">双列<b>桌面推荐</b></span></label>
          <label class="choice"><input type="radio" name="article-cols" value="triple"><span class="choice-t">三列<b>1280px 以上三栏</b></span></label>
        </div>
        <div class="toolbar" style="margin-top:14px">
          <button type="button" class="ghost" id="artLayoutJump">改文章页侧栏 →</button>
          <span class="hint">侧栏位置和「榜单布局」共用一处设置（右 / 左 / 不要侧栏）</span>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><b>分类管理</b><span class="msg">英文词进网址，显示名给访客看</span></div>
        <div class="hint">网址永远是 <code>/articles/&lt;英文词&gt;/&lt;序号&gt;.html</code>（如 <code>/articles/tech/3.html</code>）。中文分类名只用来展示，不进链接。</div>
        <table class="cat-table">
          <thead><tr><th style="width:170px">英文词（进链接）</th><th style="width:190px">显示名</th><th>说明</th><th style="width:64px">操作</th></tr></thead>
          <tbody id="catTbody"><tr><td colspan="4" class="empty">加载中…</td></tr></tbody>
        </table>
        <div class="toolbar"><button type="button" class="ghost" id="catAdd">＋ 新增分类</button><span class="msg">最多 30 个；改英文词会让老链接失效，慎改</span></div>
        <label class="toggle"><input type="checkbox" id="artCatEn"> 前台把分类显示成英文（关掉则显示显示名）</label>
      </div>
      <div class="card">
        <div class="card-head"><b>加密文章提示语</b><span class="msg">读者点开加密文章时看到的一句说明</span></div>
        <textarea id="artUnlockHint" aria-label="解锁提示文案（加密文章的说明）" maxlength="300" placeholder="例如：本文是内部笔记，密码在群里发；需要全文请在页面底部联系我。"></textarea>
        <div class="hint">留空则使用默认文案「这篇文章需要密码才能阅读…」。单篇文章也可以在写作弹窗里单独填，优先用单篇的。</div>
      </div>
      <div class="actions">
        <button type="button" data-save="article">保存文章设置</button>
        <span class="hint" id="artSaveMsg">改了分类或提示语记得点这里保存</span>
      </div>
      <div class="card">
        <div class="toolbar">
          <input type="text" id="artSearch" aria-label="搜索文章标题与摘要" placeholder="搜索标题、摘要或正文…">
          <select id="artDraftFilter" aria-label="按发布状态筛选文章" style="max-width:150px">
            <option value="">全部状态</option>
            <option value="draft">仅草稿</option>
            <option value="live">不含草稿</option>
          </select>
          <span class="msg" id="artSearchNote"></span>
        </div>
        <table>
          <thead><tr><th style="width:30px"><input type="checkbox" id="artAll" title="全选"></th><th style="width:96px">日期</th><th>标题</th><th>摘要</th><th style="width:170px">操作</th></tr></thead>
          <tbody id="artTbody"><tr><td colspan="5" class="empty">加载中…</td></tr></tbody>
        </table>
        <div class="artpager" id="artPager" hidden></div>
      </div>
    </section>

  </main>
</div>
<button type="button" class="btn ghost cmdk-fab" id="cmdkFab" aria-label="快速跳转（Ctrl+K）" aria-keyshortcuts="Control+K" title="快速跳转（Ctrl+K）">⌘</button>
<dialog id="cmdk" class="cmdk" aria-label="快速跳转">
  <div class="ck-box">
    <input id="ckInput" type="search" placeholder="跳到面板…（↑↓ 选择，Enter 打开，Esc 关闭）" autocomplete="off">
    <div class="ck-list" id="ckList"></div>
    <div class="ck-foot" id="ckFoot">Ctrl/⌘ + K 或 / 随时打开</div>
  </div>
</dialog>
<dialog id="addDlg">
  <h2 id="addTitle">添加友链</h3>
  <p class="msg">名称和网址都会显示在排行榜页面上。</p>
  <label for="addName">名称</label>
  <input type="text" id="addName" maxlength="40" placeholder="例如：某某博客">
  <div class="hint">40 字以内。</div>
  <label for="addUrl">网址</label>
  <input type="url" id="addUrl" maxlength="300" placeholder="https://example.com">
  <div class="hint">必须以 http:// 或 https:// 开头。</div>
  <label for="addDesc">描述</label>
  <input type="text" id="addDesc" maxlength="80" placeholder="一句话介绍（可选）">
  <div class="hint">80 字以内，会显示在友链名称下面。</div>
  <div class="err" id="addErr"></div>
        <p class="field-warn" id="addWarn" aria-live="polite"></p>
  <div class="actions"><button type="button" class="ghost" data-close="addDlg">取消</button><button type="button" id="addSubmit">添加</button></div>
</dialog>
<dialog id="delDlg">
  <h2 id="delTitle">确认删除</h2>
  <p class="msg" id="delNote"></p>
  <div class="err" id="delErr"></div>
  <div class="actions"><button type="button" class="ghost" data-close="delDlg">取消</button><button type="button" class="danger" id="delSubmit">确定删除</button></div>
</dialog>
<dialog id="artDlg" class="wide">
  <div class="dlg-head">
    <div><h2 id="artTitle">写新文章</h2><span class="dirt" id="artDirtyBadge" hidden>未保存</span><p class="msg">标题必填；日期留空默认今天；正文支持 Markdown，段落之间空一行。</p></div>
    <div class="dlg-head-actions">
      <button type="button" class="ghost small" id="artFullBtn" title="铺满窗口">⤢ 放大</button>
      <button type="button" class="ghost small" data-close="artDlg">关闭</button>
    </div>
    <div class="draft-bar" id="draftBar" hidden>
      <span id="draftText"></span>
      <button type="button" class="ghost small" id="draftRestore">恢复草稿</button>
      <button type="button" class="ghost small" id="draftDrop">丢弃</button>
    </div>
  </div>
  <div class="art-grid">
    <div class="art-col">
      <div class="field-row">
        <div><label for="artTitleIn">标题</label><input type="text" id="artTitleIn" maxlength="100" placeholder="例如：2026 年 11 月值得关注的 10 个项目"></div>
        <div><label for="artDate">日期</label><input type="date" id="artDate"></div>
      </div>
      <div class="field-row">
        <div><label for="artCategory">分类</label><input type="text" id="artCategory" maxlength="24" list="artCatList" placeholder="选已有分类，或直接写新的"><datalist id="artCatList"></datalist></div>
        <div><label for="artCat">链接（分类词/序号）</label>
          <span class="slugrow">
            <input id="artCat" maxlength="24" placeholder="分类词，如 tech">
            <span class="slug-sep">/</span>
            <input id="artSeq" maxlength="20" placeholder="序号，如 3（留空自动）">
            <button type="button" class="ghost small" id="artSlugGen">自动</button>
          </span>
        </div>
      </div>
      <div class="slugprev" id="artSlugPrev" aria-live="polite" style="margin:-2px 0 10px"></div>
      <label for="artCover">封面图</label>
      <input type="text" id="artCover" maxlength="300" inputmode="url" placeholder="https://… 或 /og-image.png（可选，16:9 横图最好，留空就不显示封面）">
      <div class="covprev" id="covPrevWrap" hidden><img id="covPrevImg" alt="" width="320" height="180" loading="lazy" decoding="async"><span class="covstate" id="covState"></span></div>
      <div class="hint">建议 1200×675；图床链接、仓库 raw 链接，或站内以 / 开头的路径（如 /og-image.png）都行。</div>
      <label class="toggle inline"><input type="checkbox" id="artPinned"> 置顶这篇（排在列表最前面）</label>
      <label class="toggle inline" title="草稿只存在后台：前台列表、站点地图、/api/rank 都不会出现"><input type="checkbox" id="artDraft"> 草稿（不在前台显示）</label>
      <label for="artSummary">摘要</label>
      <textarea id="artSummary" maxlength="300" style="min-height:74px" placeholder="一两句话说清这篇讲什么，会显示在列表里，也会被 AI 搜索引用。"></textarea>
      <div class="hint" id="artSumAuto" style="margin-top:4px">留空时列表会用正文开头；建议写一句。</div>
      <div class="lockrow">
        <label class="toggle inline"><input type="checkbox" id="artLock"> 加密这篇（读者要输密码才能看）</label>
        <input type="password" id="artPw" maxlength="60" autocomplete="new-password" placeholder="访问密码，至少 4 位；编辑时留空 = 沿用原密码">

        <textarea id="artHint" maxlength="300" rows="2" placeholder="怎么拿到密码？例如：加微信 flyfish2026 回复「密码」；留空用站点默认提示"></textarea>
      </div>
      <div class="row-actions">
        <button type="button" class="ghost small" id="artImport">导入 .md</button>
        <button type="button" class="ghost small" id="artPreviewBtn">隐藏预览</button>
        <span class="msg" id="artLen"></span>
        <input type="file" id="artFile" aria-label="选择 Markdown 文件导入正文" accept=".md,.markdown,.txt,text/markdown,text/plain" hidden>
      </div>
      <label for="artBody">正文（Markdown）</label>
      <textarea id="artBody" maxlength="20000" class="art-body" spellcheck="false"></textarea>
      <div class="body-stats" id="artStats" aria-live="polite">还没写正文</div>
      <details class="body-outline" id="artOutlineWrap" hidden><summary>大纲（<span id="artOutCount">0</span> 个小标题，点一条跳到那一段）</summary><div id="artOutline"></div></details>
      <div class="hint">20000 字以内。支持标题、列表、表格、代码块、任务清单、删除线；图片写成 ![说明](图片网址)。直接粘 HTML 也可以，保存时会自动转成 Markdown。</div>
      <div class="err" id="artErr"></div>
      <div class="actions"><span class="kb-hint" aria-hidden="true">Ctrl/⌘ + S 保存</span><button type="button" class="ghost" data-close="artDlg">取消</button><button type="button" id="artSubmit">保存文章</button></div>
    </div>
    <div class="art-prev-col">
      <div class="art-prev-head">实时预览 · 和读者看到的一致（md.js ${ASSET_V}）</div>
      <div id="artPrev" class="art-prev"><p class="empty">左边写正文，这里实时显示渲染效果</p></div>
    </div>
  </div>
</dialog>
<div class="toast" id="toast" role="status"></div>
<script src="/js/md.js?v=9"></script>

<script>
(function () {
  'use strict';
  var PW_KEY = 'adminPw';
  var TABS = ['overview', 'layout', 'theme', 'articles', 'qa', 'nav', 'seo', 'links', 'ad', 'contact', 'beian', 'submit', 'keys', 'translate'];
  var FIELDS = {
    ad: ['html'],
    article: ['unlockHint', 'catEn'],
    theme: ['name', 'allowUser'],
    layout: ['mode', 'side', 'users', 'articleSide'],
    contact: ['title', 'wechat', 'qrUrl', 'email', 'note'],
    beian: ['icp', 'icpUrl', 'police', 'policeUrl', 'text'],
    seo: ['siteName', 'title', 'description', 'keywords', 'ogImage', 'siteUrl', 'indexCronToken'],
    geo: ['summary']
  };
  var pw = '';
  var state = { links: [], articles: [], faq: [], artPage: 1, artSel: new Set(), artFiltered: [], artSort: 'date-desc', artCat: '', artUndo: null };
  var editingId = null;
  var editingLocked = false;
  var confirmFn = null;

  function $(id) { return document.getElementById(id); }
  // 中文输入法：拼音未上屏时不要触发过滤
  function imeBind(el, fn) {
    if (!el) return;
    var composing = false;
    el.addEventListener('compositionstart', function () { composing = true; });
    el.addEventListener('compositionend', function () { composing = false; fn(); });
    el.addEventListener('input', function (ev) {
      if (composing || el.isComposing || (ev && ev.isComposing)) return;
      fn();
    });
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function toast(msg, ok) {
    var t = $('toast');
    t.textContent = msg;
    t.className = 'toast show ' + (ok ? 'ok' : 'err');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function () { t.className = 'toast'; }, 2600);
  }
  function api(path, opt) {
    opt = opt || {};
    var method = opt.method || 'GET';
    var init = { method: method, headers: {}, cache: 'no-store' };
    if (opt.body) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opt.body);
    }
    // 一次请求：15 秒没回话就主动断掉，别让按钮一直转「保存中…」
    function once() {
      var ctl = typeof AbortController === 'function' ? new AbortController() : null;
      var to = ctl ? setTimeout(function () { ctl.abort(); }, 15000) : null;
      if (ctl) init.signal = ctl.signal;
      return fetch(path, init).then(function (r) {
        return r.json().then(function (j) { return j; }, function () {
          return r.text().then(function (t) {
            var head = String(t || '').replace(/\s+/g, ' ').trim().slice(0, 40);
            return { ok: false, error: '服务器返回了非 JSON 内容（HTTP ' + r.status + (head ? '：' + head : '') + '）' };
          }).catch(function () {
            return { ok: false, error: '服务器返回了非 JSON 内容（HTTP ' + r.status + '）' };
          });
        });
      }).finally(function () { if (to) clearTimeout(to); });
    }
    return once().catch(function (e) {
      var aborted = e && (e.name === 'AbortError' || /abort/i.test(String(e)));
      if (aborted) return { ok: false, error: '请求超时（15 秒）' };
      // 只自动重试读请求：写请求重发有可能凭空多一条记录，交给「重试」按钮由人决定
      if (method !== 'GET') return { ok: false, error: '网络错误，连不上服务器' };
      return new Promise(function (res) { setTimeout(res, 600); }).then(once);
    }).catch(function () {
      return { ok: false, error: '网络错误，连不上服务器' };
    });
  }
  function today() { return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10); }

  if ($('ickRun')) $('ickRun').onclick = ickRun;
  if ($('ickUrl')) {
    $('ickUrl').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); ickRun(); }
    });
  }

  // ---- 登录 ----
  function enter() {
    $('gate').hidden = true;
    $('app').hidden = false;
    go(location.hash.slice(1));
    loadStatus();
    loadHealth();
    loadTodo();
    loadLinks();
    loadSite();
    loadArticles();
    loadNavAdmin();
    loadQa();
    loadSubmit();
    loadTranslate();
    }
  $('loginForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var v = $('pw').value;
    if (!v) { $('loginErr').textContent = '请输入密码'; return; }
    $('loginBtn').disabled = true;
    api('/api/admin/check', { method: 'POST', body: { password: v } }).then(function (r) {
      $('loginBtn').disabled = false;
      if (r.ok) {
        pw = v;
        sessionStorage.setItem(PW_KEY, v);
        $('loginErr').textContent = '';
        enter();
      } else {
        $('loginErr').textContent = r.error || '密码不对';
      }
    });
  });

  // ---- 标签页 ----
  function showErr(msg) {
    var bar = document.getElementById('errBar');
    if (!bar) return;
    bar.hidden = false;
    bar.innerHTML = '<b>后台脚本出错了：</b><code>' + navEsc(msg) + '</code>　（把这条发给我，或刷新再试）';
  }
  window.addEventListener('error', function (e) {
    showErr((e && e.message ? e.message : '未知错误') + (e && e.lineno ? ' @行' + e.lineno : ''));
  });
  window.addEventListener('unhandledrejection', function (e) {
    var r = e && e.reason;
    showErr(r && r.message ? r.message : String(r || 'Promise 未处理的错误'));
  });

  function go(tab) {
    if (tab === 'keepalive') tab = 'overview';
    if (TABS.indexOf(tab) < 0) tab = 'overview';
    var missing = [];
    TABS.forEach(function (t) {
      var p = $('pane-' + t);
      if (!p) { missing.push(t); return; }
      p.hidden = t !== tab;
    });
    if (missing.length) showErr('这些面板在页面里找不到：' + missing.join('、') + '（后台版本和脚本不匹配，重新部署 worker.js 就好）');
    document.querySelectorAll('.nav').forEach(function (b) {
      b.setAttribute('aria-current', b.getAttribute('data-tab') === tab ? 'true' : 'false');
    });
    var curNav = document.querySelector('.nav[data-tab="' + tab + '"]');
    if (curNav && curNav.scrollIntoView) curNav.scrollIntoView({ block: 'nearest', inline: 'center' });
    history.replaceState(null, '', '#' + tab);
    window.scrollTo(0, 0);
    if (window.__paintSide) setTimeout(window.__paintSide, 40);
  }
  document.querySelectorAll('.nav').forEach(function (b) {
    b.addEventListener('click', function () { go(b.getAttribute('data-tab')); });
  });

  // ---- 弹窗 ----
  var CK_NAMES = {
    overview: '概览', layout: '榜单布局', articles: '文章', nav: '导航页',
    seo: 'SEO 与 GEO', links: '友链', ad: '广告', contact: '联系方式',
    beian: '备案信息', submit: '收录提交', keys: '设置与密钥', translate: '翻译',
    qa: '问答', theme: '主题',
  };
  var ckItems = [], ckIndex = 0, ckOpen = false;

  function paintCmdk(q) {
    var box = $('ckList');
    if (!box) return;
    var list = TABS.filter(function (t) {
      var name = CK_NAMES[t] || t;
      var hit = !q || name.indexOf(q) >= 0 || t.indexOf(q.toLowerCase()) >= 0;
      return hit;
    });
    ckItems = list;
    if (ckIndex >= list.length) ckIndex = 0;
    box.innerHTML = list.map(function (t, i) {
      return '<div class="ck-item' + (i === ckIndex ? ' on' : '') + '" data-ck="' + t + '"><span>' + (CK_NAMES[t] || t) + '</span><small>' + t + '</small></div>';
    }).join('') || '<div class="ck-foot">没有匹配的面板</div>';
  }

  function closeCmdk() {
    var d = $('cmdk');
    if (!d) return;
    ckOpen = false;
    if (d.open) d.close();
  }

  function openCmdk() {
    var d = $('cmdk');
    if (!d) return;
    ckOpen = true;
    ckIndex = 0;
    if (!d.open) d.showModal();
    var inp = $('ckInput');
    var narrow = window.matchMedia('(max-width:760px)').matches;
    if (inp) {
      inp.value = '';
      inp.placeholder = narrow ? '搜面板名…' : '跳到面板…（↑↓ 选择，Enter 打开，Esc 关闭）';
      inp.focus();
    }
    var foot = $('ckFoot');
    if (foot) foot.textContent = narrow ? '点一下面板名就跳过去' : 'Ctrl/⌘ + K 或 / 随时打开';
    paintCmdk('');
  }

  function askConfirm(title, note, fn, okText) {
    $('delTitle').textContent = title;
    $('delNote').textContent = note;
    $('delErr').textContent = '';
    var okBtn = $('delSubmit');
    if (okBtn) {
      okBtn.textContent = okText || '确定删除';
      okBtn.className = (okText && okText !== '确定删除') ? 'primary' : 'danger';
    }
    confirmFn = fn;
    $('delDlg').showModal();
  }
  $('delSubmit').addEventListener('click', function () {
    if (!confirmFn) return;
    var btn = this;
    btn.disabled = true;
    confirmFn().then(function (r) {
      btn.disabled = false;
      if (r && r.ok) {
        $('delDlg').close();
      } else {
        $('delErr').textContent = (r && r.error) || '操作失败';
      }
    });
  });
  document.addEventListener('click', function (e) {
    var c = e.target.getAttribute && e.target.getAttribute('data-close');
    if (!c) return;
    if (c === 'artDlg' && artDirty) { artAskDiscard(); return; }
    $(c).close();
  });

  // ---- 概览：保活状态 ----
  function healthRow(label, ok, text) {
    return '<div class="status-item"><span class="dot' + (ok ? ' ok' : ' bad') + '"></span><b>' + label + '</b><span>' + navEsc(text || '') + '</span></div>';
  }
  function loadHealth() {
    var box = $('healthBox');
    if (!box) return;
    box.innerHTML = '<div class="empty">加载中…</div>';
    api('/api/health').catch(function () { return null; }).then(function (h) {
      h = h || null;
      // 体检只发一个请求：/api/health 现在带 submit 与状态细节
      var sub = h && h.submit ? {
        keyFileOk: h.submit.keyFileOk,
        keyFileMatch: h.submit.keyFileMatch,
        keyFileNote: h.submit.keyFileNote,
        indexNowKey: h.submit.indexNowKey,
        indexKeySource: h.submit.indexKeySource,
        baiduToken: h.submit.baiduToken,
        baiduTokenSource: h.submit.baiduTokenSource,
        lastRun: h.submit.lastRun,
        cooldown: h.submit.cooldown,
        counts: h.counts,
        sitemap: location.origin + '/sitemap.xml'
      } : null;
      var ai = (h && h.ai) || null;
      var rows = [];
      var sm = (sub && sub.sitemap) || '__SITE__/sitemap.xml';
            var base = sm.indexOf('/sitemap.xml') > 0 ? sm.slice(0, sm.indexOf('/sitemap.xml')) : sm;
      rows.push(healthRow('站点地址', true, base));
      if (h) {
        rows.push(healthRow('Worker 版本', !!h.version, (h.version || '未知') + ' · 文章 ' + ((h.counts && h.counts.articles) || 0) + ' 篇 · key 文件 ' + (h.keyFileOk ? '可读' : '读不到')));
    var mdSrc = (document.querySelector('script[src*="md.js"]') || {}).src || '';
    var mdV = (/[?&]v=([^&]+)/.exec(mdSrc) || [])[1] || '';
    rows.push(healthRow('资源版本', !!mdV && mdV === h.version, mdV ? (mdV === h.version ? ('页面与 Worker 一致（' + mdV + '）') : ('页面 ' + mdV + ' ≠ Worker ' + h.version + '，强刷一下')) : '页面资源没带版本号，可能命中了旧缓存'));
      }
      if (h && h.dataAge && typeof h.dataAge.minutes === 'number') {
        var minsAgo = h.dataAge.minutes;
        rows.push(healthRow('数据新鲜度', minsAgo <= 360, minsAgo < 60 ? (minsAgo + ' 分钟前抓取') : (Math.round(minsAgo / 60) + ' 小时前抓取 · 每 3 小时自动一次')));
      }
      rows.push(healthRow('key 文件', !!(sub && sub.keyFileOk), (sub && sub.keyFileOk) ? '能打开，内容' + (sub.keyFileMatch ? '与后台一致' : '与后台不一致（会被 422 拒绝）') : ((sub && sub.keyFileNote) || '打不开')));
      rows.push(healthRow('百度密钥', !!(sub && sub.baiduToken), sub && sub.baiduToken ? '已配置（来源 ' + (sub.baiduTokenSource || 'env') + '）' : '没配，百度推送会跳过'));
      rows.push(healthRow('IndexNow Key', !!(sub && sub.indexNowKey), (sub && sub.indexNowKey) ? '已生成，来源 ' + (sub.indexKeySource || 'derived') : '没生成'));
      var cnt = sub && sub.counts;
      if (cnt) {
        rows.push(healthRow('内容量', true, '文章 ' + (cnt.articles || 0) + ' 篇（分类 ' + (cnt.categories || 0) + ' 个）· 导航 ' + (cnt.navGroups || 0) + ' 组 / ' + (cnt.navSites || 0) + ' 站 · 问答 ' + (cnt.qa || 0) + ' 条 · 友链 ' + (cnt.links || 0) + ' 条'));
        var lk = (h && h.linksChecked) || null;
        var totalL = (cnt && cnt.links) || 0;
        if (!totalL) {
          rows.push(healthRow('友链', true, '还没有友链'));
        } else if (!lk) {
          rows.push(healthRow('友链', true, '共 ' + totalL + ' 条 · 还没检查过，去「友链」面板点「检查链接」'));
        } else {
          rows.push(healthRow('友链', !(lk.bad > 0), '共 ' + totalL + ' 条 · 上次检查 ' + agoText(lk.at) + (lk.bad > 0 ? (' · ' + lk.bad + ' 条打不开') : ' · 都能打开')));
        }
      }
      if (ai && typeof ai.used === 'number') {
        var lim = ai.unlimited ? '不限' : String(ai.cap);
        rows.push(healthRow('Workers AI 今日', ai.unlimited || ai.used < ai.cap, '已用 ' + ai.used + ' / ' + lim + (ai.unlimited ? '' : '（还剩 ' + ai.remaining + '）')));
      }
      rows.push(healthRow('上次提交', true, (sub && sub.lastRun && sub.lastRun.at) ? new Date(sub.lastRun.at).toLocaleString() : '还没提交过'));
      rows.push(healthRow('冷却', !(sub && sub.cooldown && sub.cooldown.seconds > 0), (sub && sub.cooldown && sub.cooldown.seconds > 0) ? '还要等 ' + sub.cooldown.seconds + ' 秒' : '可以提交'));
      if (h && h.workflow && h.workflow.conclusion) {
        rows.push(healthRow('数据抓取', h.workflow.conclusion === 'success', (h.workflow.conclusion === 'success' ? '上次成功' : '上次失败') + (h.workflow.time ? ' · ' + h.workflow.time : '')));
      }
      var bad = [];
      if (sub && sub.keyFileOk === false) bad.push('key 文件打不开（' + String((sub && sub.keyFileNote) || '').slice(0, 60) + '）');
      if (sub && sub.keyFileOk && sub.keyFileMatch === false) bad.push('key 文件内容与后台不一致，IndexNow 会被 422 拒绝');
      if (sub && !sub.baiduToken) bad.push('没配百度准入密钥，百度推送会被跳过');
      if (h && h.workflow && h.workflow.conclusion && h.workflow.conclusion !== 'success') bad.push('最近一次数据抓取失败（' + h.workflow.time + '），去 Actions 看日志');
      if (ai && !ai.unlimited && typeof ai.used === 'number' && ai.used >= ai.cap) bad.push('Workers AI 今日额度已用完，翻译会退回 MyMemory');
      var bar = $('healthBar');
      if (bar) {
        if (bad.length) { bar.hidden = false; bar.textContent = '体检有 ' + bad.length + ' 项要处理：' + bad.join('；'); }
        else { bar.hidden = true; bar.textContent = ''; }
      }
      box.innerHTML = rows.join('');
    }).catch(function () {
      box.innerHTML = '<div class="empty">体检数据没取到，点「刷新体检」再试。</div>';
    });
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-copy]');
    if (!b) return;
    var url = b.getAttribute('data-copy');
    var done = function () { toast('已复制 ' + url); };
    var fail = function () { toast('复制失败，请手动选中：' + url); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done).catch(fail);
    else fail();
  });
  document.addEventListener('click', function (e) {
    if (e.target.closest('#healthReload')) loadHealth();
    if (e.target.closest('#todoReload')) loadTodo();
  });

  function loadStatus() {
    $('stState').textContent = '读取中…';
    api('/api/status').then(function (s) {
      if (!s.configured) {
        $('stDot').className = 'dot bad';
        $('stState').textContent = '未配置';
        $('stNote').textContent = s.error || '';
        return;
      }
      $('stDot').className = 'dot ' + (s.level || '');
      $('stState').textContent = s.stateText || '';
      $('stNote').textContent = (s.stateNote || '') + (s.workflowError ? '（' + s.workflowError + '）' : '');
      $('stLast').textContent = s.lastKeepalive || '—';
      $('stAge').textContent = s.age == null ? '—' : s.age + ' 天前';
      $('stNext').textContent = s.next || '—';
      $('stWf').textContent = s.workflow ? s.workflow.time + ' · ' + (s.workflow.conclusion || s.workflow.status) : '—';
      $('stErr').textContent = '';
    });
  }
  $('refreshBtn').addEventListener('click', loadStatus);
  $('keepBtn').addEventListener('click', function () {
    var btn = this;
    btn.disabled = true;
    btn.textContent = '保活中…';
    api('/api/run', { method: 'POST', body: { password: pw } }).then(function (r) {
      btn.disabled = false;
      btn.textContent = '立即保活一次';
      if (r.ok) {
        toast('保活成功，已写入 ' + r.time, true);
        loadStatus();
      } else {
        $('stErr').textContent = r.error || '保活失败';
        toast(r.error || '保活失败', false);
      }
    });
  });

  // ---- 友链 ----
  function renderLinks() {
    $('linkCount').textContent = state.links.length;
    var pb0 = $('linkProbe');
    if (pb0) {
      pb0.disabled = !state.links.length;
      pb0.title = state.links.length ? "逐个请求一次，检查网址现在还能不能打开" : "还没有友链，先添加一条再检查";
    }
    linkProbeAtPaint();
    var b = $('linkBody');
    if (!state.links.length) {
      b.innerHTML = '<tr><td colspan="4"><div class="empty-card" role="status"><b>还没有友链</b><p>友链会显示在首页底部，建议 4–12 个、每个带一句描述。</p><button type="button" class="btn" data-empty-act="link-add">添加友链</button></div></td></tr>';
      return;
    }
    b.innerHTML = state.links.map(function (l, i) {
      return '<tr><td>' + esc(l.name) + '</td>' +
        '<td><a href="' + esc(l.url) + '" target="_blank" rel="noopener">' + esc(l.url) + '</a><span class="lk-probe" data-lp="' + i + '"></span></td>' +
        '<td class="muted-cell">' + esc(l.desc || '—') + '</td>' +
        '<td class="row-actions"><button type="button" class="ghost small" data-up="' + i + '" title="上移"' + (i === 0 ? ' disabled' : '') + '>↑</button>' +
        '<button type="button" class="ghost small" data-down="' + i + '" title="下移"' + (i === state.links.length - 1 ? ' disabled' : '') + '>↓</button>' +
        '<button type="button" class="ghost small" data-edit="' + i + '">编辑</button>' +
        '<button type="button" class="danger small" data-del="' + i + '">删除</button></td></tr>';
    }).join('');
  }
  function agoText(ms) {
    var d = Math.max(0, Date.now() - ms);
    var m = Math.round(d / 60000);
    if (m < 1) return "刚刚";
    if (m < 60) return m + " 分钟前";
    var h = Math.round(m / 60);
    if (h < 24) return h + " 小时前";
    return Math.round(h / 24) + " 天前";
  }
  function linkProbeAtPaint() {
    var el = $("linkProbeAt");
    if (!el) return;
    var st = state.linksCheckedAt;
    if (!st || !st.at) { el.textContent = "还没检查过"; el.title = "点「检查链接」逐个请求一次，结果会记在这里"; return; }
    el.textContent = "上次检查：" + agoText(st.at) + " · " + (st.bad ? st.count + " 条里 " + st.bad + " 条打不开" : st.count + " 条都能打开");
    el.title = new Date(st.at).toLocaleString() + " 检查的 " + st.count + " 条";
  }
  function loadLinks() {
    api('/api/links').then(function (r) {
      if (!r.ok) {
        $('linkBody').innerHTML = '<tr><td colspan="3" class="empty">' + esc(r.error) + '</td></tr>';
        return;
      }
      state.links = r.links || [];
      state.linksCheckedAt = r.checkedAt || null;
      renderLinks();
    });
  }
  var linkEdit = -1;
  function openLinkDlg(i) {
    linkEdit = typeof i === 'number' ? i : -1;
    var cur = linkEdit >= 0 && state.links[linkEdit] ? state.links[linkEdit] : { name: '', url: '', desc: '' };
    $('addName').value = cur.name || '';
    $('addUrl').value = cur.url || '';
    if ($('addDesc')) $('addDesc').value = cur.desc || '';
    $('addErr').textContent = '';
    if ($('addTitle')) $('addTitle').textContent = linkEdit >= 0 ? '编辑友链' : '添加友链';
    if ($('addSubmit')) $('addSubmit').textContent = linkEdit >= 0 ? '保存' : '添加';
    linkValidate();
    $('addDlg').showModal();
  }
  $('addLinkBtn').addEventListener('click', function () { openLinkDlg(-1); });
  function linkValidate() {
    var name = $('addName').value.trim();
    var url = $('addUrl').value.trim();
    var desc = $('addDesc') ? $('addDesc').value.trim() : '';
    var warn = '';
    if (name.length > 40) warn = '名称最多 40 个字（现在 ' + name.length + ' 个）';
    else if (name && (/^[0-9]+$/.test(name) || /^(test|todo|asdf|demo|example|placeholder|abc|foo|bar|示例|测试|占位)$/i.test(name))) warn = '这个名字看起来是占位内容，请写对方的站点名称';
    else if (url && !/^https?:\\/\\//i.test(url)) warn = '网址必须以 http:// 或 https:// 开头';
    else if (url.length > 300) warn = '网址最多 300 个字符';
    else if (desc.length > 80) warn = '描述最多 80 个字（现在 ' + desc.length + ' 个）';
    else if (url) {
      var hit = null;
      (state.links || []).forEach(function (l, i) { if (!hit && l && l.url === url && i !== linkEdit) hit = l; });
      if (hit) warn = '这个网址已经在友链里了（「' + hit.name + '」），换个地址或去编辑那一条';
    }
    var wbox = $('addWarn');
    if (wbox) { wbox.textContent = warn; wbox.className = 'field-warn' + (warn ? ' bad' : ''); }
    var btn = $('addSubmit');
    if (btn) {
      var hardBlock = !!(name.length > 40 || url.length > 300 || desc.length > 80 || (warn && /已经在友链里|占位内容/.test(warn)));
      btn.disabled = hardBlock;
      btn.title = hardBlock ? '先修掉上面提示的问题再保存' : '';
    }
  }
  ['addName', 'addUrl', 'addDesc'].forEach(function (id) {
    var el = $(id);
    if (el) el.addEventListener('input', linkValidate);
  });
  window.__linkValidate = linkValidate;
  function probeLinks() {
    var btn = $('linkProbe');
    var urls = state.links.map(function (l) { return l.url; });
    if (!urls.length) { paintDelMsg('#pane-links .bar', '还没有友链可检查', false); return; }
    btn.disabled = true;
    btn.textContent = '检查中…';
    api('/api/links-probe', { method: 'POST', body: { password: pw, urls: urls.slice(0, 20) } }).then(function (r) {
      btn.disabled = false;
      btn.textContent = '检查链接';
      if (!r.ok) { paintDelMsg('#pane-links .bar', r.error || '检查失败', false); return; }
      var bad = 0;
      var list = r.items || [];
      list.forEach(function (it, i) {
        var el = document.querySelector('.lk-probe[data-lp="' + i + '"]');
        if (!el) return;
        if (it.ok) {
          el.className = 'lk-probe ok';
          el.textContent = it.status + ' · ' + it.ms + 'ms';
          el.title = '能打开（HTTP ' + it.status + '，' + it.ms + ' 毫秒）';
        } else {
          bad++;
          el.className = 'lk-probe bad';
          el.textContent = it.status ? it.status + ' 打不开' : '打不开';
          el.title = (it.note || '打不开') + '（' + it.ms + 'ms）';
        }
      });
      state.linksCheckedAt = r.checkedAt || { at: Date.now(), count: list.length, bad: bad };
      linkProbeAtPaint();
      var line = '检查了 ' + list.length + ' 条：' + (list.length - bad) + ' 条能打开' + (bad ? '，' + bad + ' 条有问题（红色）' : '');
      paintDelMsg('#pane-links .bar', line, false);
    });
  }
  $('linkProbe').addEventListener('click', probeLinks);
  $('addSubmit').addEventListener('click', function () {
    var name = $('addName').value.trim();
    var url = $('addUrl').value.trim();
    if (!name) { $('addErr').textContent = '请填写名称'; return; }
    if (!/^https?:\\/\\//i.test(url)) { $('addErr').textContent = '网址必须以 http:// 或 https:// 开头'; return; }
    var btn = this;
    var payload = { password: pw, name: name, url: url, desc: $('addDesc') ? $('addDesc').value.trim() : '' };
    if (linkEdit >= 0) { payload.action = 'update'; payload.index = linkEdit; }
    else { payload.action = 'add'; }
    btn.disabled = true;
    api('/api/links', { method: 'POST', body: payload }).then(function (r) {
      btn.disabled = false;
      if (r.ok) {
        state.links = r.links;
        renderLinks();
        $('addDlg').close();
        toast(linkEdit >= 0 ? '已保存修改' : '已添加友链', true);
      } else {
        $('addErr').textContent = r.error || '保存失败';
      }
    });
  });
  $('linkBody').addEventListener('click', function (e) {
    var up = e.target.getAttribute && e.target.getAttribute('data-up');
    var down = e.target.getAttribute && e.target.getAttribute('data-down');
    if (up != null || down != null) {
      var from = Number(up != null ? up : down);
      var to = up != null ? from - 1 : from + 1;
      if (to < 0 || to >= state.links.length) return;
      api('/api/links', { method: 'POST', body: { password: pw, action: 'move', from: from, to: to } }).then(function (r) {
        if (r.ok) { state.links = r.links; renderLinks(); }
        else { toast(r.error || '移动失败'); }
      });
      return;
    }
    var ed = e.target.getAttribute && e.target.getAttribute('data-edit');
    if (ed != null) { openLinkDlg(Number(ed)); return; }
    var d = e.target.getAttribute && e.target.getAttribute('data-del');
    if (d == null) return;
    var i = Number(d);
    var name = state.links[i] ? state.links[i].name : '';
    var linkItem = state.links[i] ? { name: state.links[i].name, url: state.links[i].url, desc: state.links[i].desc } : null;
    var linkAt = i;
    askConfirm('删除友链', '会从首页友链里去掉「' + name + '」。删完 8 秒内可以点「撤销」放回原来的位置，保存即生效、刷新首页就能看到。', function () {
      return api('/api/links', { method: 'POST', body: { password: pw, action: 'remove', index: i } }).then(function (r) {
        if (r.ok) {
          state.links = r.links;
          renderLinks();
          paintDelMsg('#pane-links .bar', '已删除「' + name + '」· 已生效', false);
          if (linkItem) {
            offerUndo('已删除友链「' + name + '」', function () {
              api('/api/links', { method: 'POST', body: { password: pw, action: 'insert', index: linkAt, name: linkItem.name, url: linkItem.url, desc: linkItem.desc } }).then(function (r2) {
                if (r2.ok) {
                  state.links = r2.links;
                  renderLinks();
                  paintDelMsg('#pane-links .bar', '已撤销删除：「' + name + '」回到原来的位置（已生效）', false);
                } else {
                  toast(r2.error || '撤销失败');
                }
              });
            });
          }
        }
        return r;
      });
    });
  });

  // ---- 站点配置：广告 / 联系方式 / 备案 / SEO / GEO ----
  function fillSite(s) {
    var a = s.ad || {}, c = s.contact || {}, b = s.beian || {}, o = s.seo || {}, g = s.geo || {};
    // 广告：每个槽位各自回填（开关 / 代码 / 间隔 / 跳转 / 弹窗）
    var adSlots = (a && a.slots && typeof a.slots === 'object') ? a.slots : null;
    Array.prototype.forEach.call(document.querySelectorAll('[data-ad-slot]'), function (el) {
      var id = el.getAttribute('data-ad-slot');
      var field = el.getAttribute('data-ad-field');
      var v = (adSlots && adSlots[id]) || null;
      if (!v && !adSlots && id === 'home-top') v = { enabled: a.enabled === true, html: a.html || '' };
      if (!v) v = {};
      if (field === 'enabled') el.checked = v.enabled === true;
      else if (field === 'every') el.value = v.every || el.getAttribute('value') || 1;
      else if (field === 'link') el.value = typeof v.link === 'string' ? v.link : '';
      else if (field === 'modal') el.value = typeof v.modal === 'string' ? v.modal : '';
      else el.value = typeof v.html === 'string' ? v.html : '';
    });
    var tk = a.ticker || {};
    $('ticker-enabled').checked = tk.enabled === true;
    $('ticker-text').value = typeof tk.text === 'string' ? tk.text : '';
    $('ticker-speed').value = tk.speed || 18;
    try { tickerAudit(); $("ticker-enabled").onchange = tickerAudit; $("ticker-text").oninput = tickerAudit; } catch (e) {}
    $('ticker-link').value = typeof tk.link === 'string' ? tk.link : '';
    $('ticker-modal').value = typeof tk.modal === 'string' ? tk.modal : '';
    var rt = s.runtime || {};
    if ($('rtEmails')) $('rtEmails').value = typeof rt.emails === 'string' ? rt.emails : '';
    if ($('rtAiCap')) $('rtAiCap').value = (typeof rt.aiCap === 'number' ? rt.aiCap : '');
    if ($('rtBaiduToken')) $('rtBaiduToken').value = typeof rt.baiduToken === 'string' ? rt.baiduToken : '';
    if ($('rtIndexKey')) $('rtIndexKey').value = typeof rt.indexNowKey === 'string' ? rt.indexNowKey : '';
    var vf = rt.verify || {};
    ['bytedance', 'sogou', 'shenma'].forEach(function (k) {
      var el = document.querySelector('[data-vf="' + k + '"]');
      if (el) el.value = vf[k] || '';
    });
      var tn = (s && s.theme && s.theme.name) || 'paper';
      var radios = document.querySelectorAll('input[name="theme-name"]');
      for (var ri = 0; ri < radios.length; ri++) radios[ri].checked = radios[ri].value === tn;
      if ($('theme-allow')) $('theme-allow').checked = !(s && s.theme && s.theme.allowUser === false);
      if ($('artCatEn')) $('artCatEn').checked = !!(s && s.article && s.article.catEn);
    var acolsNow = (s && s.article && s.article.cols) || 'double';
    var acR = document.querySelectorAll('input[name="article-cols"]');
    for (var aci = 0; aci < acR.length; aci++) acR[aci].checked = acR[aci].value === acolsNow;
      renderCats((s && s.article && s.article.categories) || []);
      if ($('artUnlockHint')) $('artUnlockHint').value = (s && s.article && s.article.unlockHint) || '';
    $('beian-enabled').checked = !!b.enabled;
    window.__cronTokHash = (o && o.indexCronTokenHash) || '';
    try { loadKeysCheck(); } catch (e) {}
    var src = { contact: c, beian: b, seo: o, geo: g };
    Object.keys(src).forEach(function (sec) {
      FIELDS[sec].forEach(function (k) {
        var el = $(sec + '-' + k);
        if (el) el.value = src[sec][k] || '';
      });
    });
    var lay = s.layout || {};
    var picked = { 'layout-mode': lay.mode || 'auto', 'layout-side': lay.side || 'right', 'layout-users': lay.users || 'auto', 'layout-articleSide': lay.articleSide || 'right' };
    Object.keys(picked).forEach(function (name) {
      document.querySelectorAll('input[name="' + name + '"]').forEach(function (r) { r.checked = r.value === picked[name]; });
    });
    state.faq = Array.isArray(g.faq) ? g.faq.slice() : [];
    renderFaq();
  }
  var catState = [];
  function catRow(c, i) {
    return '<tr data-ci="' + i + '">' +
      '<td><input type="text" data-cf="key" maxlength="24" value="' + navEsc(c.key || '') + '" placeholder="tech"></td>' +
      '<td><input type="text" data-cf="name" maxlength="24" value="' + navEsc(c.name || '') + '" placeholder="技术"></td>' +
      '<td><input type="text" data-cf="desc" maxlength="80" value="' + navEsc(c.desc || '') + '" placeholder="这一类放什么（可留空）"></td>' +
      '<td><button type="button" class="ghost small" data-cdel="' + i + '">删</button></td>' +
      '</tr>';
  }
  function renderCats(list) {
    catState = (Array.isArray(list) ? list : []).map(function (c) {
      return { key: String(c.key || ''), name: String(c.name || ''), desc: String(c.desc || '') };
    });
    var tb = $('catTbody');
    if (tb) {
      tb.innerHTML = catState.length
        ? catState.map(catRow).join('')
        : '<tr><td colspan="4"><div class="empty-card" role="status"><b>还没有分类</b><p>分类的英文词会进文章链接，例如 tech → /articles/tech/1.html。</p><button type="button" class="btn" data-empty-act="cat-add">新增分类</button></div></td></tr>';
    }
    var dl = $('artCatList');
    if (dl) {
      dl.innerHTML = catState.map(function (c) {
        return '<option value="' + navEsc(c.name) + '">' + navEsc(c.key) + '</option>';
      }).join('');
    }
    var bs = $('artBulkCat');
    if (bs) {
      var keep = bs.value;
      bs.innerHTML = '<option value="">改成分类…</option>' + catState.map(function (c) {
        var v = navEsc(c.name || c.key);
        return '<option value="' + v + '">' + v + '</option>';
      }).join('');
      bs.value = keep;
    }
  }
  function readCats() {
    var tb = $('catTbody');
    if (!tb) return catState;
    var out = [];
    Array.prototype.forEach.call(tb.querySelectorAll('tr[data-ci]'), function (tr) {
      var get = function (f) {
        var el = tr.querySelector('[data-cf="' + f + '"]');
        return el ? el.value.trim() : '';
      };
      var key = get('key');
      var name = get('name');
      if (!key && !name) return;
      out.push({ key: key, name: name || key, desc: get('desc') });
    });
    return out;
  }
  (function bindCats() {
    var add = $('catAdd');
    if (add) {
      add.addEventListener('click', function () {
        if (catState.length >= 30) { toast('分类最多 30 个', false); return; }
        catState = readCats();
        catState.push({ key: '', name: '', desc: '' });
        renderCats(catState);
      });
    }
    var tb = $('catTbody');
    if (tb) {
      tb.addEventListener('click', function (e) {
        var btn = e.target.closest ? e.target.closest('[data-cdel]') : null;
        if (!btn) return;
        catState = readCats();
        catState.splice(Number(btn.getAttribute('data-cdel')), 1);
        renderCats(catState);
      });
    }
  })();

  function paintQr() {
    var box = $('contactQrPrev'), img = $('contactQrImg'), input = $('contact-qrUrl');
    if (!box || !img || !input) return;
    var v = String(input.value || '').trim();
    if (v.indexOf('http://') === 0 || v.indexOf('https://') === 0) {
      img.src = v;
      box.hidden = false;
    } else {
      img.removeAttribute('src');
      box.hidden = true;
    }
  }
  (function () {
    var input = $('contact-qrUrl');
    if (input) input.addEventListener('input', paintQr);
  })();
  function paintSerp() {
    var tEl = $('seo-title'), dEl = $('seo-description'), uEl = $('seo-siteUrl'), nEl = $('seo-siteName');
    if (!tEl || !dEl) return;
    function esc(x) {
      return String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }
    var title = (tEl.value || (nEl && nEl.value) || 'GitHub 热门项目排行榜').trim();
    var desc = (dEl.value || '').trim();
    var url = ((uEl && uEl.value) || location.origin || '').trim();
    while (url.slice(-1) === '/') url = url.slice(0, -1);
    var shown = url.indexOf('https://') === 0 ? url.slice(8) : url.indexOf('http://') === 0 ? url.slice(7) : url;
    var tBox = $('serpTitle'), uBox = $('serpUrl'), dBox = $('serpDesc');
    if (tBox) tBox.textContent = title.length > 60 ? title.slice(0, 60) + '…' : title;
    if (uBox) uBox.textContent = shown || '__HOST__';
    if (dBox) dBox.textContent = desc ? (desc.length > 160 ? desc.slice(0, 160) + '…' : desc) : '（这里会显示页面描述，建议 80–120 字）';
    var tc = $('serpTitleCnt'), dc = $('serpDescCnt');
    if (tc) {
      tc.textContent = '标题 ' + title.length + ' 字 · ' + (title.length > 60 ? '超过 60 字会被截断' : title.length > 30 ? '略长，建议 30 字内' : '长度合适');
      tc.className = 'cnow' + (title.length > 60 ? ' cwarn' : '');
    }
    if (dc) {
      dc.textContent = '描述 ' + desc.length + ' 字 · ' + (desc.length > 160 ? '超过 160 字会被截断' : desc.length === 0 ? '还没填' : desc.length < 60 ? '偏短，建议 80–120 字' : '长度合适');
      dc.className = 'cnow' + (desc.length > 160 ? ' cwarn' : '');
    }
  }
  ['seo-title', 'seo-description', 'seo-siteUrl', 'seo-siteName'].forEach(function (id) {
    var el = $(id);
    if (el) el.addEventListener('input', paintSerp);
  });
  function loadSite() {
    api('/api/site').then(function (r) {
      if (!r.ok) { toast(r.error || '读取站点配置失败', false); return; }
      fillSite(r.site);
      paintSerp();
      paintQr();
    });
  }
  function collect(sec) {
    if (sec === 'nav') return readNavForm();
    if (sec === 'qa') return readQaForm();
    if (sec === 'theme') {
      var pickedTheme = 'paper';
      var trs = document.querySelectorAll('input[name="theme-name"]');
      for (var ti = 0; ti < trs.length; ti++) if (trs[ti].checked) pickedTheme = trs[ti].value;
      return { name: pickedTheme, allowUser: $('theme-allow') ? $('theme-allow').checked : true };
    }
    if (sec === 'article') {
      var acr = document.querySelectorAll('input[name="article-cols"]');
      var acols = 'double';
      for (var ai = 0; ai < acr.length; ai++) if (acr[ai].checked) acols = acr[ai].value;
      return {
        unlockHint: ($('artUnlockHint') && $('artUnlockHint').value) || '',
        catEn: $('artCatEn') ? $('artCatEn').checked : false,
        cols: acols,
        categories: readCats(),
      };
    }
    if (sec === 'runtime') {
      var rawCap = $('rtAiCap').value;
      return {
        emails: $('rtEmails').value || '',
        aiCap: rawCap === '' ? null : Number(rawCap),
        baiduToken: $('rtBaiduToken') ? $('rtBaiduToken').value || '' : '',
        indexNowKey: $('rtIndexKey') ? $('rtIndexKey').value || '' : '',
        verify: {
          bytedance: ($('[data-vf="bytedance"]') || {}).value || '',
          sogou: ($('[data-vf="sogou"]') || {}).value || '',
          shenma: ($('[data-vf="shenma"]') || {}).value || '',
        },
      };
    }
    if (sec === 'ad') {
      // 每个广告位：开关 / 代码 / 间隔 / 跳转 / 弹窗
      var slots = {};
      Array.prototype.forEach.call(document.querySelectorAll('[data-ad-slot]'), function (el) {
        var id = el.getAttribute('data-ad-slot');
        var field = el.getAttribute('data-ad-field');
        if (!slots[id]) slots[id] = { enabled: false, html: '', every: 0, link: '', modal: '' };
        if (field === 'enabled') slots[id].enabled = el.checked === true;
        else if (field === 'every') slots[id].every = parseInt(el.value, 10) || 0;
        else if (field === 'link') slots[id].link = el.value || '';
        else if (field === 'modal') slots[id].modal = el.value || '';
        else slots[id].html = el.value || '';
      });
      return {
        slots: slots,
        ticker: {
          enabled: $('ticker-enabled').checked === true,
          text: $('ticker-text').value || '',
          speed: parseInt($('ticker-speed').value, 10) || 18,
          link: $('ticker-link').value || '',
          modal: $('ticker-modal').value || '',
        },
      };
    }
    if (sec === 'layout') {
      var pick = function (name, dflt) {
        var r = document.querySelector('input[name="' + name + '"]:checked');
        return r ? r.value : dflt;
      };
      return { mode: pick('layout-mode', 'auto'), side: pick('layout-side', 'right'), users: pick('layout-users', 'auto'), articleSide: pick('layout-articleSide', 'right') };
    }
    var v = {};
    var enBox = $(sec + '-enabled');
    if (sec !== 'seo' && sec !== 'geo') v.enabled = enBox ? !!enBox.checked : false;
    FIELDS[sec].forEach(function (k) { v[k] = $(sec + '-' + k).value; });
    if (sec === 'geo') v.faq = readFaq();
    return v;
  }
  /* 对话框无障碍：aria-modal / Tab 首尾环 / Esc 收口 / 关闭还焦点（整组统一） */
  var DLG_STACK = [];
  var DLG_LAST = null;
  document.addEventListener("pointerdown", function (e) { var t = e.target; if (t && t.focus && !t.closest("dialog")) DLG_LAST = t; }, true);
  document.addEventListener("focusin", function (e) { var t = e.target; if (!t || (t.closest && t.closest("dialog"))) return; if (t === document.body) return; DLG_LAST = t; }, true);
  var DLG_SEL = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
  function dlgItems(dlg) {
    var out = [];
    var list = dlg.querySelectorAll(DLG_SEL);
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (el.closest && el.closest("[hidden]")) continue;
      if (el.getAttribute("aria-hidden") === "true") continue;
      if (el.type === "hidden") continue;
      var r = el.getBoundingClientRect();
      if (!r.width && !r.height) continue;
      out.push(el);
    }
    return out;
  }
  function dlgTop() { return DLG_STACK.length ? DLG_STACK[DLG_STACK.length - 1] : null; }
  function dlgCancelText(t) { return /取消|关闭|×/.test(t); }
  if (window.HTMLDialogElement) {
    var nativeShow = HTMLDialogElement.prototype.showModal;
    HTMLDialogElement.prototype.showModal = function () {
      var opener = document.activeElement;
      if (!this.hasAttribute("tabindex")) this.setAttribute("tabindex", "-1");
      if (this.__opener === undefined) this.__opener = opener && opener !== document.body ? opener : (DLG_LAST && DLG_LAST.isConnected ? DLG_LAST : null);
      this.setAttribute("aria-modal", "true");
      this.__scH = document.documentElement.style.overflow;
      this.__scB = document.body.style.overflow;
      document.documentElement.style.overflow = "hidden";
      document.body.style.overflow = "hidden";
      nativeShow.call(this);
      if (DLG_STACK.indexOf(this) < 0) DLG_STACK.push(this);
      var top = this;
      requestAnimationFrame(function () {
        var list = dlgItems(top);
        (list[0] || top).focus({ preventScroll: true });
      });
    };
  }
  document.addEventListener("close", function (e) {
    var dlg = e.target;
    if (!dlg || dlg.tagName !== "DIALOG") return;
    dlg.removeAttribute("aria-modal");
    var stillOpen = DLG_STACK.filter(function (x) { return x !== dlg && x.open; }).length;
    if (!stillOpen) {
      document.documentElement.style.overflow = dlg.__scH || "";
      document.body.style.overflow = dlg.__scB || "";
    }
    var i = DLG_STACK.indexOf(dlg);
    if (i >= 0) DLG_STACK.splice(i, 1);
    var back = dlg.__opener;
    var live = back && back.isConnected && back.getClientRects().length > 0;
    var fallbackSel = dlg.getAttribute("data-fallback");
    dlg.__opener = undefined;
    requestAnimationFrame(function () {
      if (live) { back.focus({ preventScroll: true }); return; }
      var el = fallbackSel ? document.querySelector(fallbackSel) : null;
      if (!el) el = document.querySelector(".side .nav.is-on, .side .nav[aria-current], .side .nav.active") || document.querySelector(".topbar button, .app button") || document.getElementById("app");
      if (el) el.focus({ preventScroll: true });
    });
  }, true);
  document.addEventListener("keydown", function (e) {
    var top = dlgTop();
    if (!top || !top.open) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      var list0 = top.querySelectorAll("button");
      var pick = null;
      for (var i = 0; i < list0.length; i++) {
        if (list0[i].hasAttribute("data-cancel") || dlgCancelText(list0[i].textContent || "")) { pick = list0[i]; break; }
      }
      if (pick) pick.click(); else top.close();
      return;
    }
    if (e.key !== "Tab") return;
    var list = dlgItems(top);
    if (!list.length) { e.preventDefault(); top.focus(); return; }
    var first = list[0], last = list[list.length - 1], cur = document.activeElement;
    if (!top.contains(cur)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); return; }
    if (e.shiftKey && cur === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && cur === last) { e.preventDefault(); first.focus(); }
  }, true);

  // 顶部滚动条：边填边提醒（服务端同样会拒，这里只是别让人白点一次保存）
function tickerAudit(){
  var en=$("ticker-enabled"), tx=$("ticker-text"), w=$("tickerWarn");
  if(!en||!tx||!w) return;
  var on=en.checked===true, t=String(tx.value||"").trim(), msg="";
  if(on){
    if(!t) msg="开启后要写一句滚动的文字，否则保存会被拒绝。";
    else if(t.length<6) msg="文案太短（"+t.length+" 个字）：至少写一句 6 个字以上的话。";
    else if(/^[\d\s._-]+$/.test(t)||/^(test|todo|asdf|demo|example|placeholder|示例|测试|占位)/i.test(t)) msg="这看起来是占位内容（和「123」「test」一样），保存会被拒绝。";
  }
  w.textContent=msg; w.hidden=!msg;
}
// 备案信息：边填边说明「现在页脚到底显示什么」
function beianAudit(){
  var en=$("beian-enabled"), st=$("beianState");
  if(!en||!st) return;
  var icp=String(($("beian-icp")||{}).value||"").trim();
  var pol=String(($("beian-police")||{}).value||"").trim();
  var txt=String(($("beian-text")||{}).value||"").trim();
  var on=en.checked===true, msg="", bad=false;
  if(!on){ msg="现在页脚不显示备案信息 —— 填了号码也要勾上这个开关，页脚才会出现。"; }
  else if(!icp && !pol && !txt){ msg="开关开着，但一条都没填：页脚仍然不会显示。"; bad=true; }
  else {
    var parts=[];
    if(icp) parts.push("ICP备案号："+icp);
    if(pol) parts.push("公安备案号："+pol);
    if(txt) parts.push("底部文字");
    msg="页脚会显示："+parts.join(" · ");
  }
  st.textContent=msg; st.hidden=false; st.className="beianstate"+(bad?" bad":"");
}
(function(){
  function onEdit(e){ var t=e.target; if(t&&/^beian-/.test(t.id||"")) beianAudit(); }
  document.addEventListener("input",onEdit,true);
  document.addEventListener("change",onEdit,true);
  document.addEventListener("click",function(e){
    var t=e.target;
    if(t&&t.closest&&t.closest('[data-tab="beian"]')) setTimeout(beianAudit,30);
  },true);
  setTimeout(beianAudit,0);
  setTimeout(beianAudit,600);
})();
// 主题：说清「你现在会看到什么」，并给一个清掉本地选择的入口
var THEME_NAMES={paper:"暖纸白",ink:"Linear 冷暗",stripe:"Stripe 亮白",notion:"Notion 柔灰"};
function themeLocalName(){
  var v=""; try{ v=localStorage.getItem("ghrank:theme")||""; }catch(e){}
  if(v==="dark") v="ink"; if(v==="light") v="paper";
  return v;
}
function themeAdminAudit(){
  var st=$("themeState"), wrap=$("themeClearWrap");
  if(!st) return;
  var picked="paper", rs=document.querySelectorAll('input[name="theme-name"]');
  for(var i=0;i<rs.length;i++) if(rs[i].checked) picked=rs[i].value;
  var allow=$("theme-allow") ? $("theme-allow").checked : true;
  var local=themeLocalName();
  var pn=THEME_NAMES[picked]||picked, ln=THEME_NAMES[local]||local;
  var msg="";
  if(!allow){ msg="「允许访客自己切换」已关：前台一律按站点默认「"+pn+"」显示，访客以前选过的主题也会被忽略。"; }
  else if(local){ msg="你这台浏览器保存过访客主题「"+ln+"」，所以前台会显示它，而不是站点默认「"+pn+"」。"; }
  else { msg="这台浏览器没手动选过主题：前台会按站点默认「"+pn+"」显示。"; }
  st.textContent=msg; st.hidden=false;
  if(wrap) wrap.hidden=!(allow && local);
}
(function(){
  document.addEventListener("change",function(e){
    var t=e.target; if(!t) return;
    if(t.name==="theme-name" || t.id==="theme-allow") themeAdminAudit();
  },true);
  document.addEventListener("click",function(e){
    var t=e.target; if(!t||!t.closest) return;
    if(t.closest('[data-tab="theme"]')) setTimeout(themeAdminAudit,30);
    if(t.id==="themeClearLocal"){
      try{ localStorage.removeItem("ghrank:theme"); }catch(err){}
      themeAdminAudit();
      if(t.id==="themeClearLocal"){ t.textContent="已清除 · 刷新前台即见站点默认"; t.disabled=true; }
    }
  },true);
  setTimeout(themeAdminAudit,0);
  setTimeout(themeAdminAudit,700);
})();
function saveMsgFor(btn) {
    var el = btn.getAttribute('data-save') === 'qa' ? $('qaSaveMsg') : null;
    if (!el) {
      el = btn.parentNode.querySelector('.save-msg');
      if (!el) {
        el = document.createElement('span');
        el.className = 'save-msg';
        el.setAttribute('role', 'status');
        el.setAttribute('aria-live', 'polite');
        btn.parentNode.appendChild(el);
      }
    }
    return el;
  }
  function delMsgBox(target) {
    if (!target) return null;
    if (target.getAttribute && target.getAttribute('data-save')) return saveMsgFor(target);
    var box = target.querySelector('.save-msg');
    if (box) return box;
    box = document.createElement('span');
    box.className = 'save-msg';
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    target.appendChild(box);
    return box;
  }
  function paintDelMsg(target, text, withUndo) {
    var box = delMsgBox(typeof target === 'string' ? document.querySelector(target) : target);
    if (!box) return;
    box.className = 'save-msg ok';
    box.textContent = text;
    if (withUndo) {
      var u = document.createElement('button');
      u.type = 'button';
      u.className = 'linkbtn';
      u.textContent = '撤销';
      u.addEventListener('click', function () {
        var b = $('artUndo');
        if (b) b.click();
      });
      box.appendChild(document.createTextNode(' '));
      box.appendChild(u);
    }
  }
  function delAnchor(sel) { return document.querySelector(sel); }
  function saveLabel(btn, text) {
    if (!btn.dataset.label) btn.dataset.label = btn.textContent;
    btn.textContent = text || btn.dataset.label;
  }
  function saveReason(r) {
    var e = String((r && r.error) || '');
    if (/超时/.test(e)) return '服务器 15 秒没回话（可能正在部署），改动还在，点「重试」';
    if (/网络错误|Failed to fetch|连不上|请求失败/.test(e)) return '连不上服务器（网络断了或被代理拦了），改动没丢，点「重试」';
    if (/密码/.test(e)) return e + '（刷新页面重新登录）';
    if (/非 JSON|50[0-9]/.test(e)) return '服务器那边出错了（' + e + '），改动没丢，点「重试」';
    return e || '未知原因，点「重试」';
  }
  function saveRun(btn, task) {
    var msg = saveMsgFor(btn);
    btn.disabled = true;
    saveLabel(btn, '保存中…');
    msg.className = 'save-msg';
    msg.textContent = '正在保存…';
    Promise.resolve().then(task).then(function (r) {
      btn.disabled = false;
      saveLabel(btn);
      if (r && r.ok) {
        msg.className = 'save-msg ok';
        msg.textContent = '已保存 · ' + new Date().toLocaleTimeString();
        return;
      }
      msg.className = 'save-msg err';
      msg.textContent = '保存失败：' + saveReason(r) + ' ';
      var again = document.createElement('button');
      again.type = 'button';
      again.className = 'linkbtn';
      again.textContent = '重试';
      again.addEventListener('click', function () { btn.click(); });
      msg.appendChild(again);
    });
  }
  document.querySelectorAll('[data-save]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var sec = btn.getAttribute('data-save');
      if (sec === 'qa') {
        saveRun(btn, function () {
          return api('/api/qa', { method: 'POST', body: { password: pw, qa: readQaForm() } }).then(function (r) {
            if (r.ok && r.qa) {
              qaState = { intro: r.qa.intro, items: r.qa.items };
              if ($('qa-intro')) $('qa-intro').value = qaState.intro;
              renderQa();
            }
            return r;
          });
        });
        return;
      }
      if (sec === 'nav') {
        saveRun(btn, function () {
          return api('/api/nav', { method: 'POST', body: { password: pw, nav: collect('nav') } }).then(function (r) {
            if (r.ok && r.nav) { navState = r.nav; renderNavAdmin(); }
            return r;
          });
        });
        return;
      }
      saveRun(btn, function () {
        return api('/api/site', { method: 'POST', body: { password: pw, section: sec, value: collect(sec) } });
      });
    });
  });

  // GEO 问答
  function syncFaq() {
    state.faq = [].map.call(document.querySelectorAll('#faqList .faq-row'), function (row) {
      return { q: row.querySelector('.fq').value, a: row.querySelector('.fa').value };
    });
  }
  function readFaq() {
    syncFaq();
    return state.faq.filter(function (f) { return f.q.trim() || f.a.trim(); });
  }
  function renderFaq() {
    var h = state.faq.map(function (f, i) {
      return '<div class="faq-row"><div><label>问题</label><input type="text" class="fq" aria-label="问题" maxlength="100" value="' + esc(f.q) +
        '"></div><div><label>回答</label><textarea class="fa" aria-label="回答" maxlength="500">' + esc(f.a) +
        '</textarea></div><div><button type="button" class="ghost small" data-faqdel="' + i + '">删除</button></div></div>';
    }).join('');
    $('faqList').innerHTML = h || '<div class="empty-card" role="status"><b>还没有问答</b><p>问答会同时出现在 /faq 页和 llms.txt，用来回答「数据哪来的」这类问题。</p><button type="button" class="btn" data-empty-act="qa-add">新增一条</button></div>';
  }
  $('faqAdd').addEventListener('click', function () {
    syncFaq();
    if (state.faq.length >= 20) { toast('问答最多 20 条', false); return; }
    state.faq.push({ q: '', a: '' });
    renderFaq();
  });
  $('faqList').addEventListener('click', function (e) {
    var d = e.target.getAttribute && e.target.getAttribute('data-faqdel');
    if (d == null) return;
    syncFaq();
    state.faq.splice(Number(d), 1);
    renderFaq();
  });

  // ---- 文章 ----
  function fillCatFilter(all) {
    var sel = $('artCatFilter');
    if (!sel) return;
    var names = {};
    (catState || []).forEach(function (c) { if (c && c.name) names[c.name] = 1; });
    (all || []).forEach(function (a) { if (a && a.category) names[a.category] = 1; });
    var names2 = Object.keys(names).sort();
    var want = ['|'].concat(names2).join('|');
    var has = ['|'].concat(Array.prototype.map.call(sel.options, function (o) { return o.value; }).filter(function (v) { return v !== ''; })).join('|');
    if (has !== want) {
      sel.innerHTML = '<option value="">全部分类</option>' + names2.map(function (n) { return '<option value="' + esc(n) + '">' + esc(n) + '</option>'; }).join('');
    }
    sel.value = state.artCat || '';
  }
  // 空态卡里的按钮统一走委托，映射到已有的工具栏按钮
  var EMPTY_ACT = { 'art-new': 'artNew', 'link-add': 'addLinkBtn', 'cat-add': 'catAdd', 'qa-add': 'faqAdd', 'nav-cat-add': 'navAddGroup' };
  document.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('[data-empty-act]') : null;
    if (!b) return;
    var act = b.getAttribute('data-empty-act');
    if (act === 'artreset') {
      if ($('artSearch')) $('artSearch').value = '';
      if ($('artCatFilter')) $('artCatFilter').value = '';
    if ($('artDraftFilter')) $('artDraftFilter').value = '';
    state.artDraft = '';
      state.artCat = '';
      state.artPage = 1;
      renderArticles();
      if ($('artSearch')) $('artSearch').focus();
      return;
    }
    var id = EMPTY_ACT[act];
    if (id && $(id)) $(id).click();
  });

  function artCatNames() {
    var names = {};
    (catState || []).forEach(function (c) { if (c && c.name) names[c.name] = 1; });
    (state.articles || []).forEach(function (a) { if (a && a.category) names[a.category] = 1; });
    return Object.keys(names).sort();
  }
  function artCatOptions(cur) {
    var names = artCatNames();
    if (cur && names.indexOf(cur) < 0) names = [cur].concat(names);
    var html = '<option value=""' + (cur ? '' : ' selected') + '>未分类</option>';
    return html + names.map(function (x) {
      return '<option value="' + esc(x) + '"' + (x === cur ? ' selected' : '') + '>' + esc(x) + '</option>';
    }).join('');
  }
  function artInlineSay(text, kind) {
    var box = $('artInlineMsg');
    if (!box) return;
    box.className = 'save-msg' + (kind === 'err' ? ' err' : kind === 'ok' ? ' ok' : '');
    box.textContent = text;
  }
  function setArtCat(id, cat) {
    var a = state.articles.filter(function (x) { return String(x.id) === String(id); })[0];
    if (!a) return;
    var label = cat || '未分类';
    artInlineSay('正在把《' + a.title + '》改成「' + label + '」…');
    api('/api/articles', { method: 'POST', body: { action: 'bulk', password: pw, ids: [String(id)], op: 'category', category: cat } }).then(function (r) {
      if (!r.ok) {
        artInlineSay('改分类失败：' + (r.error || '未知原因') + '，已恢复原值', 'err');
        renderArticles();
        return;
      }
      if (r.articles) state.articles = r.articles;
      renderArticles();
      artInlineSay('已把《' + a.title + '》改成「' + label + '」· 链接和旧地址已同步（工具栏可撤销）', 'ok');
    });
  }
  function paintDraftStat() {
    var box = $('stDraft');
    if (!box) return;
    var btn = box.querySelector('[data-draft-only]');
    if (!btn) return;
    var n = (state.articles || []).filter(function (a) { return a.draft === true; }).length;
    btn.textContent = n ? (n + ' 篇 · 点这里只看草稿') : '0 篇 · 都发了';
    btn.hidden = false;
    btn.disabled = !n;
  }
  function renderArticles() {
    var box = $('artSearch');
    var q = (box && box.value || '').trim().toLowerCase();
    var sort = state.artSort || 'date-desc';
    var all = state.articles.slice().sort(function (a, b) {
      var d = 0;
      if (sort === 'title-asc') d = String(a.title).localeCompare(String(b.title));
      else if (sort === 'title-desc') d = String(b.title).localeCompare(String(a.title));
      else if (sort === 'category-asc') d = String(a.category || '~').localeCompare(String(b.category || '~')) || String(b.date).localeCompare(String(a.date));
      else if (sort === 'date-asc') d = String(a.date).localeCompare(String(b.date));
      else d = String(b.date).localeCompare(String(a.date));
      return d;
    });
    $('artCount').textContent = all.length;
    var badge = $('navArtCount');
    if (badge) { badge.textContent = all.length; badge.hidden = !all.length; }
    var list = q ? all.filter(function (a) {
      return (String(a.title) + ' ' + String(a.summary) + ' ' + String(a.body)).toLowerCase().indexOf(q) >= 0;
    }) : all;
    var draftWant = state.artDraft || '';
    if (draftWant === 'draft') list = list.filter(function (a) { return a.draft === true; });
    else if (draftWant === 'live') list = list.filter(function (a) { return a.draft !== true; });
    paintDraftStat();
    var cat = state.artCat || '';
    if (cat) list = list.filter(function (a) { return String(a.category || '') === cat; });
    fillCatFilter(all);
    if ($('artSearchNote')) {
      var parts = [];
      if (q) parts.push('关键词「' + String(box && box.value || '').trim() + '」');
      if (cat) parts.push('分类「' + cat + '」');
      if (draftWant) parts.push(draftWant === 'draft' ? '仅草稿' : '不含草稿');
      $('artSearchNote').textContent = parts.length ? (parts.join(' ') + '：' + list.length + ' / ' + all.length + ' 篇') : '';
    }
    var per = 20;
    var pages = Math.max(1, Math.ceil(list.length / per));
    var page = Math.min(Math.max(1, state.artPage || 1), pages);
    state.artPage = page;
    var pageList = list.slice((page - 1) * per, page * per);
    state.artFiltered = list.map(function (a) { return String(a.id); });
    if (!all.length) {
      $('artTbody').innerHTML = '<tr><td colspan="5"><div class="empty-card" role="status"><b>还没有文章</b><p>写第一篇之后，前台 /articles 会按分类列出来，同时进站点地图和 llms.txt。</p><button type="button" class="btn" data-empty-act="art-new">写新文章</button></div></td></tr>';
      if ($('artPager')) $('artPager').hidden = true;
      return;
    }
    if (!list.length) {
      var conds = [];
      if (q) conds.push('关键词「' + String(q).replace(/[<>&"]/g, '') + '」');
      if (cat) conds.push('分类「' + String(cat).replace(/[<>&"]/g, '') + '」');
      if (draftWant === 'draft') conds.push('只看草稿');
      if (draftWant === 'live') conds.push('只看已发布');
      var why = conds.length ? '（筛了 ' + conds.join(' · ') + '）' : '';
      $('artTbody').innerHTML = '<tr><td colspan="5"><div class="empty-card" role="status"><b>没有匹配的文章' + why + '</b><p>换个关键词，或清掉分类筛选看全部。</p><button type="button" class="btn ghost" data-empty-act="artreset">清空搜索与筛选</button></div></td></tr>';
      if ($('artPager')) $('artPager').hidden = true;
      return;
    }
    $('artTbody').innerHTML = pageList.map(function (a) {
      return '<tr><td><input type="checkbox" aria-label="选中这篇文章" data-artpick="' + esc(a.id) + '"' + (state.artSel.has(String(a.id)) ? ' checked' : '') + '></td><td>' + esc(a.date) + '</td><td>' + (a.cover ? '<span class="cthumb" style="background-image:url(' + "'" + esc(a.cover).replace(/["'()<> ]/g, '') + "'" + ')"></span>' : '') + '<b>' + esc(a.title) + '</b>' +
        (a.locked ? '<span class="art-lock">加密</span>' : '') + (a.draft ? '<span class="draft-badge">草稿</span>' : '') + (a.pinned ? '<span class="draft-badge" style="background:#eff6ff;color:#1d4ed8;border-color:#bfdbfe">置顶</span>' : '') +
        '<div class="artcatrow"><select class="artcat" data-artcat="' + esc(a.id) + '" aria-label="《' + esc(a.title) + '》的分类">' + artCatOptions(a.category) + '</select></div>' +
        '<div class="slugline">/articles/' + esc(a.slug || a.id) + '.html' + (a.category ? ' · ' + esc(a.category) : ' · 未分类') + (a.prevCount ? ' · 旧地址 ' + a.prevCount + ' 个（已 301）' : '') + '</div>' +
        '</td><td>' + esc(a.summary) +
        '</td><td><button type="button" class="ghost small" data-artedit="' + esc(a.id) + '">编辑</button> ' +
        '<button type="button" class="ghost small" data-artview="' + esc(a.id) + '">预览</button> ' +
        '<a class="ghost small" href="/articles/' + esc(a.slug || a.id) + '.html" target="_blank" rel="noopener">打开</a> ' +
        '<button type="button" class="ghost small" data-artpin="' + esc(a.id) + '" title="' + (a.pinned ? '取消置顶：回到按日期排' : '置顶：排在列表最前面') + '">' + (a.pinned ? '取消置顶' : '置顶') + '</button> ' +
        '<button type="button" class="ghost small" data-artdraft="' + esc(a.id) + '" title="' + (a.draft ? '发布后前台立刻可见' : '转成草稿后前台与 sitemap 都不再出现') + '">' + (a.draft ? '发布' : '转草稿') + '</button> ' +
        '<button type="button" class="danger small" data-artdel="' + esc(a.id) + '">删除</button></td></tr>';
    }).join('');
    if ($('artAll')) $('artAll').checked = false;
    artSyncBulk();
    renderArtPager(pages, list.length);
  }
  function loadArticles() {
    api('/api/articles').then(function (r) {
      if (!r.ok) {
        $('artTbody').innerHTML = '<tr><td colspan="5" class="empty">' + esc(r.error) + '</td></tr>';
        return;
      }
      state.articles = r.articles || [];
      renderArticles();
    });
  }
  // 封面预览：填了就出缩略图并报尺寸；打不开/格式不对当场说清
  var covTimer = 0;
  // 图片一直不响应（域名解析卡住、图床不返回）时也要有个交代，别永远停在「正在读取…」
  var covLoad = 0;
  function artCoverPaint() {
    var inp = $('artCover'), wrap = $('covPrevWrap'), img = $('covPrevImg'), st = $('covState');
    if (!inp || !wrap || !img || !st) return;
    var v = inp.value.trim();
    if (!v) { wrap.hidden = true; img.removeAttribute('src'); st.textContent = ''; st.className = 'covstate'; return; }
    wrap.hidden = false;
    if (!(/^https?:/i.test(v) || v.charAt(0) === '/')) {
      img.removeAttribute('src');
      st.className = 'covstate bad';
      st.textContent = '要填 http(s):// 链接，或站内以 / 开头的路径';
      return;
    }
    st.className = 'covstate';
    st.textContent = '正在读取…';
    img.onload = function () { clearTimeout(covLoad); st.className = 'covstate'; st.textContent = img.naturalWidth + '×' + img.naturalHeight + '，比例 ' + (img.naturalWidth / Math.max(1, img.naturalHeight)).toFixed(2); };
    img.onerror = function () { clearTimeout(covLoad); st.className = 'covstate bad'; st.textContent = '这张图打不开，检查地址或换个图床'; };
    img.src = v;
    clearTimeout(covLoad);
    covLoad = setTimeout(function () {
      if (st.textContent === '正在读取…') { st.className = 'covstate bad'; st.textContent = '这张图打不开（10 秒没响应），检查地址或换个图床'; }
    }, 10000);
  }
  if ($('artCover')) $('artCover').addEventListener('input', function () { clearTimeout(covTimer); covTimer = setTimeout(artCoverPaint, 250); });
  if (typeof window !== 'undefined') window.__artCoverPaint = artCoverPaint;

  function openArt(a) {
    editingId = a ? a.id : null;
    editingLocked = !!(a && a.locked && a.hasLock !== false);
    $('artTitle').textContent = a ? '编辑文章' : '写新文章';
    $('artTitleIn').value = a ? a.title : '';
    $('artDate').value = a ? a.date : today();
    $('artSummary').value = a ? a.summary : '';
    if ($('artCover')) $('artCover').value = a && a.cover ? a.cover : '';
    if (typeof artCoverPaint === 'function') artCoverPaint();
    if ($('artPinned')) $('artPinned').checked = !!(a && a.pinned);
    if ($('artDraft')) $('artDraft').checked = !!(a && a.draft);
    $('artBody').value = a ? a.body : '';
    sumAudit('');
    $('artLock').checked = !!(a && a.locked);
    $('artPw').value = '';
    var slugParts = String((a && a.slug) || '').split('/');
      $('artCategory').value = (a && a.category) || '';
      $('artCat').value = slugParts.length === 2 ? slugParts[0] : '';
      $('artSeq').value = slugParts.length === 2 ? slugParts[1] : '';
    $('artHint').value = (a && a.unlockHint) || '';
    slugPreview();
    $('artErr').textContent = '';
    paintPreview();
    $('artDlg').showModal();
    // 手机上默认收起右侧预览（编辑区优先），桌面上保持并排
    (function previewDefault() {
      var grid = document.querySelector('#artDlg .art-grid');
      var btn = $('artPreviewBtn');
      if (!grid) return;
      var narrow = window.matchMedia && window.matchMedia('(max-width:760px)').matches;
      if (narrow) { grid.classList.add('preview-off'); if (btn) btn.textContent = '显示预览'; }
      else { grid.classList.remove('preview-off'); if (btn) btn.textContent = '隐藏预览'; }
    })();
    artDirty = false;
    artPaintDirty();
    if (a) { var dbar = $('draftBar'); if (dbar) dbar.hidden = true; }
    else artOfferDraft();
  }
  var ART_DRAFT = 'ghrank-art-draft';
  var artDirty = false;
  var artDraftTimer = null;
  function artFormState() {
    return {
      title: $('artTitleIn').value, date: $('artDate').value, summary: $('artSummary').value,
      cover: $('artCover') ? $('artCover').value : '', body: $('artBody').value,
      category: $('artCategory').value, cat: $('artCat').value, seq: $('artSeq').value,
      hint: $('artHint').value, locked: $('artLock').checked,
      pinned: $('artPinned') ? $('artPinned').checked : false
    };
  }
  function artPaintDirty() {
    var b = $('artDirtyBadge');
    if (b) b.hidden = !artDirty;
  }
  function artSaveDraft() {
    if (!artDirty) return;
    try {
      var d = artFormState();
      d.at = Date.now();
      localStorage.setItem(ART_DRAFT, JSON.stringify(d));
    } catch (e) {}
  }
  function artReadDraft() {
    try {
      var d = JSON.parse(localStorage.getItem(ART_DRAFT) || 'null');
      if (d && Date.now() - (d.at || 0) < 7 * 864e5 && (d.title || d.body)) return d;
    } catch (e) {}
    return null;
  }
  function artClearDraft() {
    clearTimeout(artDraftTimer);
    try { localStorage.removeItem(ART_DRAFT); } catch (e) {}
    var bar = $('draftBar');
    if (bar) bar.hidden = true;
  }
  function artFill(s) {
    $('artTitleIn').value = s.title || '';
    $('artDate').value = s.date || today();
    $('artSummary').value = s.summary || '';
    if ($('artCover')) $('artCover').value = s.cover || '';
      if (typeof artCoverPaint === 'function') artCoverPaint();
    $('artBody').value = s.body || '';
    $('artCategory').value = s.category || '';
    $('artCat').value = s.cat || '';
    $('artSeq').value = s.seq || '';
    $('artHint').value = s.hint || '';
    $('artLock').checked = !!s.locked;
    if ($('artPinned')) $('artPinned').checked = !!s.pinned;
    if ($('artPw')) $('artPw').value = '';
    slugPreview();
    paintPreview();
  }
  function artOfferDraft() {
    var bar = $('draftBar');
    if (!bar) return;
    var d = artReadDraft();
    if (!d) { bar.hidden = true; return; }
    var w = new Date(d.at);
    var hh = ('0' + w.getHours()).slice(-2) + ':' + ('0' + w.getMinutes()).slice(-2);
    $('draftText').textContent = '上次没保存的草稿（' + (w.getMonth() + 1) + '/' + w.getDate() + ' ' + hh + '）：' + (d.title || '（无标题）');
    bar.hidden = false;
  }
  function artMarkDirty() {
    artDirty = true;
    artPaintDirty();
    clearTimeout(artDraftTimer);
    artDraftTimer = setTimeout(artSaveDraft, 700);
  }
  function artAskDiscard() {
    askConfirm('这篇还没保存', '标题或正文改了还没保存，关掉就没了（草稿留在本机，下次进来自动提示恢复）。', function () {
      $('artDlg').close();
      artDirty = false;
      artPaintDirty();
      return Promise.resolve({ ok: true });
    }, '放弃改动');
  }
  $('artNew').addEventListener('click', function () { openArt(null); });
  if ($('artLayoutJump')) $('artLayoutJump').addEventListener('click', function () { go('layout'); });
  document.addEventListener('keydown', function (e) {
    var d = $('artDlg');
    if (e.key !== 'Escape' || !d || !d.open) return;
    var del = $('delDlg');
    if (del && del.open) return;
    e.preventDefault();
    e.stopPropagation();
    if (artDirty) artAskDiscard(); else d.close();
  }, true);
  $('artDlg').addEventListener('cancel', function () {
    var d = $('artDlg');
    if (artDirty && d && d.open) { artAskDiscard(); }
  });
  $('artDlg').addEventListener('input', artMarkDirty);
  $('artDlg').addEventListener('change', artMarkDirty);
  if ($('draftRestore')) $('draftRestore').addEventListener('click', function () {
    var d = artReadDraft();
    if (d) { artFill(d); artMarkDirty(); toast('草稿已恢复，记得保存', true); }
    $('draftBar').hidden = true;
  });
  if ($('draftDrop')) $('draftDrop').addEventListener('click', function () {
    artClearDraft();
    toast('草稿已丢弃', true);
  });
  window.addEventListener('beforeunload', function (e) {
    var d = $('artDlg');
    if (artDirty && d && d.open) { e.preventDefault(); e.returnValue = ''; return ''; }
  });
  document.addEventListener('keydown', function (e) {
    if (!(e.ctrlKey || e.metaKey) || String(e.key || '').toLowerCase() !== 's') return;
    var d = $('artDlg');
    if (!d || !d.open) return;
    if (document.querySelector('dialog[open]:not(#artDlg)')) return; // 确认框压在上面时不抢
    e.preventDefault();
    var btn = $('artSubmit');
    if (btn && !btn.disabled) btn.click();
  });
  $('artSubmit').addEventListener('click', function () {
    var article = {
      title: $('artTitleIn').value,
      date: $('artDate').value || today(),
      summary: $('artSummary').value,
      cover: $('artCover') ? $('artCover').value.trim() : '',
      pinned: $('artPinned') ? $('artPinned').checked : false,
      draft: $('artDraft') ? $('artDraft').checked : false,
      body: $('artBody').value
    };
    var lockOn = $('artLock').checked;
    var lockPw = $('artPw').value || '';
    var artCat = ($('artCat').value || '').trim().toLowerCase();
      var artSeq = ($('artSeq').value || '').trim().toLowerCase();
      var artSlug = artCat ? (artCat + '/' + (artSeq || '')) : '';
    var artHint = ($('artHint').value || '').trim();
    article.category = ($('artCategory').value || '').trim();
      article.slug = artSlug.split('/').filter(Boolean).join('/');
    article.unlockHint = artHint;
    article.locked = lockOn;
    if (lockOn) {
      if (lockPw && lockPw.length < 4) { $('artErr').textContent = '访问密码至少 4 位'; return; }
      if (lockPw) article.password = lockPw;
      else if (!editingId) { $('artErr').textContent = '勾了加密就要填一个访问密码（至少 4 位）'; return; }
      else if (!editingLocked) { $('artErr').textContent = '这篇原来没加密，勾加密后要填密码'; return; }
    } else if (editingLocked) {
      if (!confirm('取消加密会把正文以明文存进仓库，确定吗？')) return;
    }
    if (!article.title.trim()) { $('artErr').textContent = '请填写标题'; return; }
    var body = { password: pw, article: article };
    if (editingId) { body.action = 'update'; body.id = editingId; }
    else body.action = 'add';
    var btn = this;
    btn.disabled = true;
    api('/api/articles', { method: 'POST', body: body }).then(function (r) {
      btn.disabled = false;
      if (r.ok) {
        state.articles = r.articles;
        renderArticles();
        artClearDraft();
        artDirty = false;
        artPaintDirty();
        $('artDlg').close();
        toast('文章已保存', true);
      } else {
        $('artErr').textContent = r.error || '保存失败';
      }
    });
  });
  $('artImport').addEventListener('click', function () { $('artFile').click(); });
    $('artFile').addEventListener('change', function () {
      var f = this.files && this.files[0];
      this.value = '';
      if (!f) return;
      if (f.size > 300000) { $('artErr').textContent = 'MD 文件不能超过 300KB'; return; }
      var rd = new FileReader();
      rd.onload = function () {
        var p = KeeMd.parse(rd.result, f.name);
        $('artTitleIn').value = p.title;
        if (p.date) $('artDate').value = p.date;
        $('artSummary').value = p.summary;
        $('artBody').value = p.body;
        var autoSum = false;
        if (!$('artTitleIn').value.trim()) {
          $('artTitleIn').value = String(f.name || '').split('.md').join('').split('.markdown').join('').split('.txt').join('').trim();
        }
        if (!$('artSummary').value.trim()) {
          var ay = autoSumOf(p.body);
          if (ay) { $('artSummary').value = ay; autoSum = true; }
        }
        sumAudit(autoSum ? '已按正文首段自动填好，可以直接改。' : '');
        $('artErr').textContent = '';
        toast(autoSum ? '已导入，摘要按正文首段自动填好了' : '已导入，请检查后保存', true);
        paintPreview();
      };
      rd.readAsText(f, 'utf-8');
    });
    function sumAudit(prefix) {
      var el = $("artSumAuto");
      if (!el) return;
      var v = ($("artSummary").value || "").trim();
      el.textContent = prefix ? prefix : (v ? "列表里会显示这句（" + v.length + " 字），也会被 AI 搜索引用。" : "留空时列表会用正文开头；建议写一句（会出现在列表和 AI 搜索里）。");
    }
    function autoSumOf(body) {
      var LF = String.fromCharCode(10);
      var lines = String(body || "").split(LF);
      var buf = "";
      for (var i = 0; i < lines.length && buf.length < 160; i++) {
        var t = (lines[i] || "").trim();
        if (!t) { if (buf) break; continue; }
        var c0 = t.charAt(0);
        if (c0 === "#" || c0 === ">" || c0 === "|" || c0 === "!") continue;
        if (t.slice(0, 3) === String.fromCharCode(96, 96, 96) || t.indexOf("---") === 0 || t.indexOf("===") === 0) continue;
        var drop = "#*_>[]()!" + String.fromCharCode(96);
        var plain = "";
        for (var k = 0; k < t.length; k++) {
          var ch = t.charAt(k);
          if (drop.indexOf(ch) < 0) plain += ch;
        }
        plain = plain.split("  ").join(" ").trim();
        if (plain) buf += (buf ? " " : "") + plain;
      }
      buf = buf.trim();
      if (!buf) return "";
      if (buf.length > 120) buf = buf.slice(0, 120) + "…";
      return buf;
    }
    function prevCardHtml() {
      var title = ($('artTitleIn').value || '').trim();
      var sum = ($('artSummary').value || '').trim();
      var cover = ($('artCover').value || '').trim();
      var cat = ($('artCategory').value || '').trim();
      var date = ($('artDate').value || '').trim();
      var body = $('artBody').value || '';
      var mins = Math.max(1, Math.round(body.length / 450));
      var esc = function (t) { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').split(String.fromCharCode(34)).join('&quot;'); };
      var h = '<div class="prev-card" id="prevCard">';
      h += '<div class="pc-meta" style="margin-bottom:8px"><span>列表里读者看到的就是这块</span></div>';
      if (cover) h += '<img class="pc-cover" alt="" src="' + esc(cover) + '" onerror="this.style.display=&quot;none&quot;">';
      h += '<div class="pc-title">' + (title ? esc(title) : '<span class="pc-empty">（标题还没写）</span>') + '</div>';
      h += '<div class="pc-sum">' + (sum ? esc(sum) : '<span class="pc-empty">（摘要留空会用正文开头，超过两行在列表里会被截断）</span>') + '</div>';
      h += '<div class="pc-meta">';
      if (cat) h += '<span class="pc-tag">' + esc(cat) + '</span>';
      if (date) h += '<span><b>' + esc(date) + '</b></span>';
      h += '<span>约 ' + mins + ' 分钟读完</span></div>';
      h += '</div>';
      return h;
    }
    function bindArtStats(){
      var body = $('artBody'), stats = $('artStats'), wrap = $('artOutlineWrap'), list = $('artOutline'), cnt = $('artOutCount');
      if (!body || !stats) return;
      var LF = String.fromCharCode(10);
      function linesOf(txt) { return String(txt || '').split(LF).map(function (l) { return l.replace(new RegExp(String.fromCharCode(13) + '$'), ''); }); }
      function outlineOf(txt) {
        var out = [], arr = linesOf(txt);
        for (var i = 0; i < arr.length && out.length < 40; i++) {
          var m = /^(#{2,3})\\s+(.+)$/.exec(arr[i]);
          if (m) {
            var pre = arr.slice(0, i).join(LF);
            var title = m[2].replace(/[#*]/g, '').split(String.fromCharCode(96)).join('').trim();
            out.push({ level: m[1].length, text: title, at: i === 0 ? 0 : pre.length + 1 });
          }
        }
        return out;
      }
      function paint() {
        var txt = body.value || '';
        var chars = txt.replace(/\\s/g, '').length;
        var paras = txt.split(new RegExp(LF + '{2,}')).filter(function (t) { return t.trim(); }).length;
        if (!chars) { stats.textContent = '\u8fd8\u6ca1\u5199\u6b63\u6587'; }
        else {
          var mins = Math.max(1, Math.round(chars / 450));
          stats.textContent = '\u6b63\u6587 ' + chars + ' \u5b57 \u00b7 ' + paras + ' \u6bb5 \u00b7 \u7ea6 ' + mins + ' \u5206\u949f\u8bfb\u5b8c';
        }
        var items = outlineOf(txt);
        if (!items.length) { wrap.hidden = true; list.innerHTML = ''; cnt.textContent = '0'; return; }
        wrap.hidden = false;
        cnt.textContent = String(items.length);
        list.innerHTML = items.map(function (it) {
          return '<button type="button" class="bo-item' + (it.level >= 3 ? ' bo-lv3' : '') + '" data-at="' + it.at + '">' + esc(it.text) + '</button>';
        }).join('');
      }
      var tmr = 0;
      body.addEventListener('input', function () { clearTimeout(tmr); tmr = setTimeout(paint, 200); });
      body.addEventListener('focus', paint);
      list.addEventListener('click', function (e) {
        var b = e.target.closest('[data-at]'); if (!b) return;
        var at = Number(b.getAttribute('data-at')) || 0;
        body.focus();
        try { body.setSelectionRange(at, at); } catch (err) {}
        var lh = 22;
        body.scrollTop = Math.max(0, linesOf(body.value.slice(0, at)).length * lh - lh * 2);
      });
      window.__artStatsPaint = paint;
      paint();
    }
    function paintPreview() {
      var body = $('artBody').value;
      if ($('artLen')) $('artLen').textContent = body.length ? body.length + ' / 20000 字' : '';
      var card = prevCardHtml();
      if (!window.KeeMd || typeof window.KeeMd.render !== 'function') {
        $('artPrev').innerHTML = card + '<p class="empty">渲染器没加载出来（md.js 被缓存了旧的），按 Ctrl+F5 强制刷新一下本页</p>';
        return;
      }
      $('artPrev').innerHTML = card + (body.trim() ? KeeMd.render(body) : '<p class="empty">左边写正文，这里实时显示渲染效果</p>');
    }
    $('artBody').addEventListener('input', paintPreview);
  $('artSummary').addEventListener('input', function () { sumAudit(''); });
    bindArtStats();
    ['artTitleIn', 'artSummary', 'artCover', 'artCategory', 'artDate'].forEach(function (id) {
      var el = $(id);
      if (el) el.addEventListener('input', paintPreview);
      if (el) el.addEventListener('change', paintPreview);
    });
    $('artPreviewBtn').addEventListener('click', function () {
      var grid = document.querySelector('#artDlg .art-grid');
      grid.classList.toggle('preview-off');
      this.textContent = grid.classList.contains('preview-off') ? '显示预览' : '隐藏预览';
    });
    function slugPreview() {
      var box = $('artSlugPrev');
      if (!box) return;
      var cat = ($('artCat').value || '').trim().toLowerCase();
      if (!cat) {
        var cname = ($('artCategory').value || '').trim().toLowerCase();
        cat = cname.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
        if (!cat && cname) cat = 'cat';
      }
      if (!cat) {
        box.className = 'slugprev';
        box.textContent = '链接：选好分类后自动生成（英文分类词直接用，中文分类会落成 cat）';
        return;
      }
      var seqIn = ($('artSeq').value || '').trim();
      if (seqIn && !/^[0-9]+$/.test(seqIn)) {
        box.className = 'slugprev warn';
        box.textContent = '序号只能是数字（现在填的是「' + seqIn.slice(0, 20) + '」）；留空会自动取这个分类的下一个。';
        return;
      }
      if (seqIn && parseInt(seqIn, 10) < 1) {
        box.className = 'slugprev warn';
        box.textContent = '序号要从 1 开始（现在填的是「' + seqIn.slice(0, 20) + '」）；留空会自动取这个分类的下一个。';
        return;
      }
      var seq = seqIn;
      var list = state.articles || [];
      var auto = false;
      if (!seq) {
        var max = 0;
        list.forEach(function (x) {
          if (!x || x.id === editingId) return;
          var parts = String(x.slug || '').split('/');
          if (parts.length !== 2 || parts[0] !== cat) return;
          var num = parseInt(parts[1], 10);
          if (!isNaN(num) && num > max) max = num;
        });
        seq = String(max + 1);
        auto = true;
      }
      var slug = cat + '/' + seq;
      var href = '/articles/' + slug + '.html';
      var clash = null;
      list.forEach(function (x) {
        if (x && x.id !== editingId && String(x.slug || '') === slug) clash = x;
      });
      if (clash) {
        box.className = 'slugprev warn';
        box.textContent = '保存后地址：' + href + ' —— 这个地址已被《' + String(clash.title || '') + '》占用，保存时会自动变成 ' + slug + '-2';
      } else {
        box.className = 'slugprev';
        box.textContent = '保存后地址：' + href + (auto ? '（序号留空，自动取这个分类的下一个）' : '');
      }
    }

    ['artCat', 'artSeq', 'artCategory'].forEach(function (id) {
      var el = $(id);
      if (el) el.addEventListener('input', slugPreview);
    });

    $('artSlugGen').addEventListener('click', function () {
      var cat = ($('artCat').value || '').trim().toLowerCase() ||
        (($('artCategory').value || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')) ||
        'cat';
      $('artCat').value = cat;
      $('artSeq').value = '';
      toast('链接：/articles/' + cat + '/<自动序号>.html（想固定就自己填序号）');
      slugPreview();
    });
    $('artFullBtn').addEventListener('click', function () {
      var dlg = $('artDlg');
      dlg.classList.toggle('full');
      this.textContent = dlg.classList.contains('full') ? '⤡ 还原' : '⤢ 放大';
    });
    if ($('artSearch')) imeBind($('artSearch'), function () { state.artPage = 1; renderArticles(); });
    $('artTbody').addEventListener('click', function (e) {
    var t = e.target;
    var ed = t.getAttribute && t.getAttribute('data-artedit');
    var dl = t.getAttribute && t.getAttribute('data-artdel');
    var vw = t.getAttribute && t.getAttribute('data-artview');
    var dr = t.getAttribute && t.getAttribute('data-artdraft');
    var pn = t.getAttribute && t.getAttribute('data-artpin');
    if (ed != null) {
      var a = state.articles.filter(function (x) { return String(x.id) === ed; })[0];
      if (a) openArt(a);
    } else if (vw != null) {
      var av = state.articles.filter(function (x) { return String(x.id) === vw; })[0];
      if (av) { openArt(av); var grid = document.querySelector('#artDlg .art-grid'); if (grid.classList.contains('preview-off')) grid.classList.remove('preview-off'); }
    } else if (dr != null) {
      var artD = state.articles.filter(function (x) { return String(x.id) === dr; })[0];
      if (artD) {
        var toDraft = artD.draft !== true;
        var artDT = artD.title || '这篇文章';
        api('/api/articles', { method: 'POST', body: { password: pw, action: 'bulk', op: toDraft ? 'draft' : 'publish', ids: [dr] } }).then(function (r) {
          if (!r.ok) { paintDelMsg('#pane-articles [data-save="article"]', r.error || '操作失败', false); return; }
          state.articles = r.articles;
          renderArticles();
          paintDelMsg('#pane-articles [data-save="article"]', '《' + artDT + '》' + (toDraft ? '已转为草稿（前台与 sitemap 都不再出现）' : '已发布（前台立刻可见）'));
        });
      }
    } else if (pn != null) {
      var artP = state.articles.filter(function (x) { return String(x.id) === pn; })[0];
      if (artP) {
        var toPin = artP.pinned !== true;
        api('/api/articles', { method: 'POST', body: { password: pw, action: 'bulk', op: toPin ? 'pin' : 'unpin', ids: [pn] } }).then(function (r) {
          if (!r.ok) { paintDelMsg('#pane-articles [data-save="article"]', r.error || '操作失败', false); return; }
          state.articles = r.articles;
          renderArticles();
          paintDelMsg('#pane-articles [data-save="article"]', '「' + (artP.title || '这篇') + '」' + (toPin ? '已置顶' : '已取消置顶'), true);
        });
      }
    } else if (dl != null) {
      var art = state.articles.filter(function (x) { return String(x.id) === dl; })[0];
      var artTitle = art ? art.title : '';
      askConfirm('删除文章', '会删掉《' + artTitle + '》和它的正文。删完 10 分钟内可以点「撤销」把它放回原来的位置（只保留最近一次删除）。', function () {
        var snap = state.articles.slice();
        return api('/api/articles', { method: 'POST', body: { password: pw, action: 'remove', id: dl } }).then(function (r) {
          if (r.ok) {
            state.articles = r.articles;
            // 注意：artUndoSet() 会把参数包成 {articles: 参数}，精确恢复必须直接赋 state
            state.artUndo = { restore: true, title: artTitle, at: Date.now() };
            if ($('artUndo')) $('artUndo').disabled = false;
            renderArticles();
            paintDelMsg('#pane-articles [data-save="article"]', '已删除《' + artTitle + '》· 可撤销', true);
          }
          return r;
        });
      });
    }
  });

    // 翻页位置记忆（只记内存）+ 换页后把表格带回视口
    var artPgY = {};
    function artPgKey(n) {
      var box = $('artSearch');
      return [String(box && box.value || '').trim(), state.artCat || '', state.artSort || '', n].join('|');
    }
    function artTableTop() {
      var tb = $('artTbody');
      if (!tb) return 0;
      var card = tb.closest ? tb.closest('.card') : null;
      var el = card || tb;
      var r = el.getBoundingClientRect();
      return Math.max(0, Math.round(r.top + window.scrollY) - 12);
    }
    function artScrollTo(y) {
      function put() { window.scrollTo(0, y); }
      window.requestAnimationFrame(function () { window.requestAnimationFrame(put); });
      setTimeout(put, 360);
    }
    function artGoPage(n) {
      var here = Math.round(window.scrollY);
      var top = artTableTop();
      if (here > top + 120) artPgY[artPgKey(state.artPage)] = here;
      var back = n < (state.artPage || 1);
      var want = artPgY[artPgKey(n)] || 0;
      state.artPage = n;
      renderArticles();
      if (back && want > top + 120) artScrollTo(want);
      else artScrollTo(artTableTop());
    }
    function renderArtPager(pages, total) {
      var box = $('artPager');
      if (!box) return;
      if (pages <= 1) { box.hidden = true; box.innerHTML = ''; return; }
      box.hidden = false;
      box.innerHTML = '<button type="button" class="ghost small" data-artpage="prev"' + (state.artPage <= 1 ? ' disabled' : '') + '>上一页</button>' +
        '<span class="msg">第 ' + state.artPage + ' / ' + pages + ' 页 · 共 ' + total + ' 篇</span>' +
        '<span class="ajump" title="跳到第几页（共 ' + pages + ' 页）"><input id="artJump" type="number" min="1" max="' + pages + '" value="' + state.artPage + '" inputmode="numeric" placeholder="页" aria-label="跳到第几页（共 ' + pages + ' 页）">' +
        '<button type="button" class="ghost small" data-artjump="1">去</button></span>' +
        '<button type="button" class="ghost small" data-artpage="next"' + (state.artPage >= pages ? ' disabled' : '') + '>下一页</button>';
    }
    document.addEventListener('click', function (e) {
      var j = e.target.closest && e.target.closest('[data-artjump]');
      if (j) { artJumpGo(); return; }
      var b = e.target.closest && e.target.closest('[data-artpage]');
      if (!b) return;
      var dir = b.getAttribute('data-artpage');
      artGoPage(Math.max(1, (state.artPage || 1) + (dir === 'next' ? 1 : -1)));
    });
    function artJumpGo() {
      var inp = $('artJump');
      if (!inp) return;
      var n = parseInt(inp.value, 10);
      var max = parseInt(inp.getAttribute('max'), 10) || 1;
      if (!isFinite(n)) { inp.value = state.artPage; return; }
      n = Math.min(Math.max(1, n), max);
      if (n === state.artPage) { inp.value = n; return; }
      artGoPage(n);
    }
    document.addEventListener('keydown', function (e) {
      if (e.target && e.target.id === 'artJump' && e.key === 'Enter') { e.preventDefault(); artJumpGo(); }
    });

    // ---- 文章批量操作 ----
    function artPicked() {
      return Array.from(state.artSel || []);
    }
    function artVisibleSet() {
      var keep = {};
      (state.artFiltered || []).forEach(function (id) { keep[String(id)] = 1; });
      return keep;
    }
    // 选中的文章里有多少篇不在当前筛选结果里（筛选/分页会让人误以为只处理眼前这些）
    function artHiddenCount(ids) {
      var keep = artVisibleSet();
      var n = 0;
      (ids || []).forEach(function (id) { if (!keep[String(id)]) n++; });
      return n;
    }
    function artScopeLine(ids) {
      var hidden = artHiddenCount(ids);
      return hidden ? '其中 ' + hidden + ' 篇不在当前筛选里（被搜索、分类或草稿筛选隐藏）。' : '';
    }
    function artSelNote() {
      var picked = artPicked();
      var n = picked.length;
      var hidden = artHiddenCount(picked);
      var note = $('artSelNote');
      if (note) {
        note.innerHTML = n
          ? ('已选 ' + n + ' 篇（可跨页）' + (hidden
            ? ' · 其中 ' + hidden + ' 篇不在当前筛选里 <button class="linkbtn" type="button" data-artseldrop>只保留可见的</button>'
            : ''))
          : '';
        // 空提示不要占行：:empty 对「空文本节点」不生效，直接切 hidden
        note.hidden = !n;
      }
      var all = $('artAllMatch');
      if (all) all.disabled = !(state.artFiltered || []).length;
    }
    document.addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('[data-artseldrop]') : null;
      if (!btn) return;
      var keep = artVisibleSet();
      artPicked().forEach(function (id) { if (!keep[String(id)]) state.artSel.delete(String(id)); });
      renderArticles();
    });
    if ($('artTbody')) {
    $('artTbody').addEventListener('change', function (e) {
      var t = e.target;
      var id = t && t.getAttribute && t.getAttribute('data-artcat');
      if (id != null) setArtCat(id, t.value);
    });
  }
  function artSyncBulk() {
      var n = artPicked().length;
      var d = $('artBulkDel');
      var a = $('artBulkApply');
      var bd = $('artBulkDraft'); var bp = $('artBulkPub');
      if (d) { d.disabled = !n; d.textContent = n ? '删除选中（' + n + '）' : '删除选中'; }
      if (a) a.disabled = !n;
      if (bd) bd.disabled = !n;
      if (bp) bp.disabled = !n;
      artSelNote();
    }
    if ($('artAll')) {
      $('artAll').addEventListener('change', function () {
        var on = this.checked;
        Array.prototype.forEach.call(document.querySelectorAll('[data-artpick]'), function (x) {
          var id = String(x.getAttribute('data-artpick'));
          if (on) state.artSel.add(id); else state.artSel.delete(id);
          x.checked = on;
        });
        artSyncBulk();
      });
    }
    document.addEventListener('change', function (e) {
      if (e.target && e.target.getAttribute && e.target.getAttribute('data-artpick') != null) {
        var id = String(e.target.getAttribute('data-artpick'));
        if (e.target.checked) state.artSel.add(id); else state.artSel.delete(id);
        artSyncBulk();
      }
    });
    if ($('artSort')) {
      var savedSort = '';
      try { savedSort = localStorage.getItem('ghrank-art-sort') || ''; } catch (e) {}
      if (savedSort) { state.artSort = savedSort; $('artSort').value = savedSort; }
      if ($('artDraftFilter')) $('artDraftFilter').addEventListener('change', function () {
      state.artDraft = $('artDraftFilter').value;
      state.artPage = 1;
      renderArticles();
    });
    document.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-draft-only]');
      if (!b) return;
      e.preventDefault();
      if (typeof go === 'function') go('articles');
      state.artDraft = 'draft';
      if ($('artDraftFilter')) $('artDraftFilter').value = 'draft';
      state.artPage = 1;
      renderArticles();
    });
    $('artCatFilter').addEventListener('change', function () {
        state.artCat = this.value;
        state.artPage = 1;
        renderArticles();
      });
      $('artSort').addEventListener('change', function () {
        state.artSort = this.value;
        try { localStorage.setItem('ghrank-art-sort', this.value); } catch (e) {}
        state.artPage = 1;
        renderArticles();
      });
    }
    function artUndoSet(prev) {
      // 深拷贝：state.articles 里的对象可能被后续操作改过（比如 draft 标记），浅拷贝会把改后的状态当快照
      var snap = [];
      try { snap = JSON.parse(JSON.stringify(prev || [])); } catch (e) { snap = (prev || []).slice(); }
      state.artUndo = { articles: snap, at: Date.now() };
      var b = $('artUndo');
      if (b) b.disabled = false;
    }
    if ($('artUndo')) {
      $('artUndo').addEventListener('click', function () {
        var u = state.artUndo;
        if (!u) { toast('没有可撤销的操作', true); return; }
        if (u.restore) {
          api('/api/articles', { method: 'POST', body: { password: pw, action: 'restore' } }).then(function (r) {
            if (r.ok) {
              state.articles = r.articles;
              state.artUndo = null;
              if ($('artUndo')) $('artUndo').disabled = true;
              renderArticles();
              toast('已撤销：那篇文章回到原来的位置', true);
              return;
            }
            toast(r.error || '撤销失败', true);
          });
          return;
        }
        api('/api/articles', { method: 'POST', body: { password: pw, action: 'replace', articles: u.articles } }).then(function (r) {
          if (r.ok) { state.articles = r.articles; state.artUndo = null; $('artUndo').disabled = true; renderArticles(); toast('已撤销', true); }
        });
      });
    }
    if ($('artAllMatch')) {
      $('artAllMatch').addEventListener('click', function () {
        (state.artFiltered || []).forEach(function (id) { state.artSel.add(id); });
        renderArticles();
      });
    }
    if ($('artBulkDel')) {
      $('artBulkDel').addEventListener('click', function () {
        var ids = artPicked();
        if (!ids.length) { toast('先勾选文章', true); return; }
        var prevSnapshot = state.articles.slice();
        askConfirm('批量删除', '会删掉选中的 ' + ids.length + ' 篇' + (artScopeLine(ids) ? '，' + artScopeLine(ids) : '') + '删完可以点「撤销」恢复（只保留最近一次）。', function () {
          return api('/api/articles', { method: 'POST', body: { password: pw, action: 'bulk', op: 'remove', ids: ids } }).then(function (r) {
            if (r.ok) { state.articles = r.articles; state.artSel.clear(); artUndoSet(prevSnapshot); renderArticles(); paintDelMsg('#pane-articles [data-save="article"]', '已删除 ' + r.removed + ' 篇 · 可撤销', true); }
            return r;
          });
        });
      });
    }
    if ($('artBulkApply')) {
      $('artBulkApply').addEventListener('click', function () {
        var ids = artPicked();
        var box = $('artBulkCat');
        var cat = (box && box.value || '').trim();
        if (!ids.length) { toast('先勾选文章', true); return; }
        if (!cat) { toast('先填分类名', true); return; }
        var prevSnapshot = state.articles.slice();
        // 批量改分类会同时改 slug（分类词/序号），会动到已发布的文章地址，所以先确认一次
        var catList = (typeof readCats === 'function') ? readCats() : [];
        var catHit = null;
        for (var ci = 0; ci < catList.length; ci++) { if (catList[ci].key === cat || catList[ci].name === cat) { catHit = catList[ci]; break; } }
        var catKeyText = (catHit && catHit.key) ? catHit.key : cat;
        askConfirm('批量改分类', (artScopeLine(ids) ? artScopeLine(ids) + ' ' : '') + '把选中的 ' + ids.length + ' 篇改成分类「' + cat + '」？改完这些文章的链接会变成 /articles/' + catKeyText + '/序号.html（旧地址会 301 到新地址）。', function () {
          return api('/api/articles', { method: 'POST', body: { password: pw, action: 'bulk', op: 'category', category: cat, ids: ids } }).then(function (r) {
            if (r.ok) { state.articles = r.articles; state.artSel.clear(); artUndoSet(prevSnapshot); renderArticles(); toast('已把 ' + r.changed + ' 篇改成「' + cat + '」（可撤销）', true); }
            return r;
          });
        }, '确定修改');
      });
    }
    if ($('artBulkDraft')) {
      $('artBulkDraft').addEventListener('click', function () {
        var ids = artPicked();
        if (!ids.length) { toast('先勾选文章', true); return; }
        var prevSnapshot = state.articles.slice();
        var runDraft = function () {
          api('/api/articles', { method: 'POST', body: { password: pw, action: 'bulk', op: 'draft', ids: ids } }).then(function (r) {
            if (r.ok) { state.articles = r.articles; state.artSel.clear(); artUndoSet(prevSnapshot); renderArticles(); toast('已把 ' + r.changed + ' 篇转为草稿（前台不再显示）· 可撤销', true); }
            else toast('转草稿失败：' + (r.error || '未知原因'), true);
          });
        };
        if (artHiddenCount(ids)) {
          askConfirm('转为草稿', artScopeLine(ids) + ' 会把选中的 ' + ids.length + ' 篇都转成草稿（草稿不在前台与 sitemap 里出现，可撤销）。', function () { runDraft(); return Promise.resolve({ ok: true }); }, '确定转草稿');
        } else { runDraft(); }
      });
    }
    if ($('artBulkPub')) {
      $('artBulkPub').addEventListener('click', function () {
        var ids = artPicked();
        if (!ids.length) { toast('先勾选文章', true); return; }
        // 发布做前端预检：空正文草稿挡在发出请求之前，比等服务端 400 更早说清
        var empty = state.articles.filter(function (a) { return ids.indexOf(String(a.id)) >= 0 && a.draft === true && !a.body && !(a.lock && a.lock.ct); });
        if (empty.length) { toast('有 ' + empty.length + ' 篇草稿还没有正文，先补上再发布', true); return; }
        var prevSnapshot = state.articles.slice();
        askConfirm('批量发布', (artScopeLine(ids) ? artScopeLine(ids) + ' ' : '') + '把选中的 ' + ids.length + ' 篇发布到前台（进文章列表、站点地图和数据文件）？', function () {
          return api('/api/articles', { method: 'POST', body: { password: pw, action: 'bulk', op: 'publish', ids: ids } }).then(function (r) {
            if (r.ok) { state.articles = r.articles; state.artSel.clear(); artUndoSet(prevSnapshot); renderArticles(); toast('已发布 ' + r.changed + ' 篇 · 可撤销', true); }
            return r;
          });
        });
      });
    }

    // ---- 翻译与密钥：只显示状态；实测会真的打两条翻译链路 ----
    function trErr(s) {
      var raw = String(s == null ? '' : s);
      var m = raw.match(/^([a-z-]+):\\s*([\\s\\S]*)$/);
      if (!m) return raw;
      var label = {
        network: '网络不通',
        quota: '额度用完',
        http: 'HTTP 错误',
        status: '服务端报错',
        parse: '返回格式异常',
        'not-bound': '未绑定',
        run: '模型调用失败',
        empty: '空结果',
        unknown: '未知原因'
      }[m[1]] || m[1];
      return label + '：' + m[2];
    }
    // ---- 密钥自检：一次 /api/health，把分散在三处的密钥状态收成一屏 ----
    function keysCheckPaint(h) {
      var box = $('keysCheckBox');
      if (!box) return;
      h = h || {};
      var sub = h.submit || {};
      var ai = h.ai || {};
      var age = h.dataAge || null;
      var lk = h.linksChecked || null;
      var srcText = { admin: '后台填的', env: '环境变量', auto: '自动生成', default: '默认值', none: '没配' };
      var rows = [];
      rows.push(['IndexNow Key', !!sub.indexNowKey, (sub.indexNowKey || '（没取到）') + ' · ' + (srcText[sub.indexKeySource] || sub.indexKeySource || ''), sub.indexNowKey || '']);
      rows.push(['key 文件', sub.keyFileOk === true, sub.keyFileOk === true
        ? ('可访问且内容一致 · /' + (sub.indexNowKey || '') + '.txt')
        : ('打不开或内容不对：' + (sub.keyFileNote || '未知')), sub.indexNowKey ? (location.origin + '/' + sub.indexNowKey + '.txt') : '']);
      rows.push(['百度准入密钥', !!sub.baiduToken, sub.baiduToken ? ('已配置 · ' + (srcText[sub.baiduTokenSource] || sub.baiduTokenSource)) : '没配（百度推送会跳过）', '']);
      rows.push(['定时自查令牌', !!window.__cronTokHash, window.__cronTokHash ? ('已配置 · 哈希前 8 位 ' + String(window.__cronTokHash).slice(0, 8)) : '还没配（定时自查跑不起来）', '']);
      rows.push(['Workers AI 额度', ai && ai.cap !== 0, ai ? ((ai.cap === 0 ? '不限制' : (ai.cap + ' 次/天')) + ' · 今天已用 ' + (ai.used || 0) + ' 次 · ' + (srcText[ai.capSource] || ai.capSource || '')) : '读取失败', '']);
      rows.push(['站点数据', !!age, age ? ('上次生成 ' + (age.minutes < 60 ? (age.minutes + ' 分钟前') : (Math.round(age.minutes / 60) + ' 小时前'))) : '读不到 data/repos-meta.js', (location.origin + '/sitemap.xml')]);
      rows.push(['友链检查', lk ? lk.bad === 0 : null, lk ? ('上次检查 ' + (lk.count + ' 条 · ' + (lk.bad ? (lk.bad + ' 条打不开') : '都能打开'))) : '还没检查过', '']);
      var html = rows.map(function (r) {
        var dot = r[1] === true ? 'ok' : (r[1] === false ? 'warn' : 'dot-wait');
        return '<div class="status-item kc-item"><span class="dot ' + dot + '"></span><b>' + esc(r[0]) + '</b><small>' + esc(r[2]) + '</small>' +
          (r[3] ? '<button type="button" class="ghost small" data-copy="' + esc(r[3]) + '">复制</button>' : '') + '</div>';
      }).join('');
      box.innerHTML = html;
    }
    function loadKeysCheck() {
      var box = $('keysCheckBox');
      if (box) box.innerHTML = '<p class="empty">读取中…</p>';
      api('/api/health').then(function (h) { keysCheckPaint(h); }).catch(function (e) {
        if (box) box.innerHTML = '<p class="empty">读不到：' + esc((e && e.message) || '网络问题') + '（点「重新检查」再试一次）</p>';
      });
    }
    window.__keysCheckPaint = keysCheckPaint;
    if ($('keysReload')) $('keysReload').addEventListener('click', loadKeysCheck);
    function paintTranslate(st) {
      st = st || {};
      var rows = [
        ['GitHub Token', !!st.githubToken, st.githubToken ? '已配置，前台「立即刷新」与保活可用' : '未配置：前台刷新和保活会失败'],
        ['Workers AI', !!st.ai, st.ai ? '已绑定，MyMemory 限流时自动兜底' : '未绑定：只有 MyMemory 一条链路'],
        ['MyMemory', true, st.contactEmail ? '可用（已填 ' + (st.emails || 1) + ' 个联系邮箱，额度按邮箱累加）' : '可用（免 Key；在上面填邮箱可提额）'],
        ['AI 日上限', true, (typeof st.aiCap === 'number' && st.aiCap === 0) ? '不限制（后台设置）' : (String(st.aiCap || 400) + ' 次/天' + (st.aiCapSource === 'admin' ? '（后台设置）' : '（默认或环境变量）'))]
      ];
      $('trStatus').innerHTML = rows.map(function (r) {
        return '<div class="status-item"><span class="dot ' + (r[1] ? 'ok' : 'warn') + '"></span><b>' + esc(r[0]) +
          '</b><small>' + esc(r[2]) + '</small></div>';
      }).join('');
    }
    if ($('rtAlias')) {
      $('rtAlias').addEventListener('click', function () {
        var box = $('rtEmails');
        var list = String(box.value || '').split(/[,\s]+/).filter(Boolean);
        var base = list[0] || '';
        if (!base || base.indexOf('@') < 0) { toast('先填一个真实邮箱，例如 you@gmail.com'); return; }
        var at = base.indexOf('@');
        var user = base.slice(0, at).split('+')[0];
        var domain = base.slice(at + 1);
        var out = list.slice();
        for (var i = 1; i <= 5; i++) {
          var cand = user + '+' + i + '@' + domain;
          if (out.indexOf(cand) < 0) out.push(cand);
        }
        box.value = out.join(',');
        toast('已加 5 个别名，Gmail / Outlook 都进同一个信箱');
      });
    }
    function loadTranslate() {
      api('/api/translate').then(function (r) {
        if (!r.ok) { $('trStatus').innerHTML = '<p class="empty">' + esc(r.error || '读取失败') + '</p>'; return; }
        paintTranslate(r.status);
      });
      api('/api/ai-usage').then(function (r) {
        var box = $('rtUsage');
        if (!box) return;
        if (!r.ok || !r.usage) { box.innerHTML = '<p class="empty">用量读取失败</p>'; return; }
        var u = r.usage;
        var capText = u.unlimited ? '不限制' : (u.cap + ' 次');
        var left = u.unlimited ? '—' : (u.remaining + ' 次');
        box.innerHTML =
          '<div class="status-item"><span class="dot ' + (u.bound ? 'ok' : 'warn') + '"></span><b>Workers AI</b><small>' +
          (u.bound ? '已绑定' : '未绑定（变量名必须是 AI）') + ' · 今天已用 <b>' + u.used + '</b> / ' + esc(capText) +
          ' · 还剩 <b>' + esc(left) + '</b>' + (u.capSource === 'admin' ? '（上限来自后台）' : '') + '</small></div>' +
          '<div class="status-item"><span class="dot ok"></span><b>免费额度参考</b><small>每天 10,000 Neurons 免费；m2m100 一次只消耗几十 neuron，400 次大约几百，远没到线。填 0 = 不限制。</small></div>';
      });
    }
    $('trReload').addEventListener('click', loadTranslate);
    $('trRun').addEventListener('click', function () {
      var btn = this, note = $('trNote'), out = $('trOut');
      btn.disabled = true; note.textContent = '请求中…'; out.innerHTML = '';
      api('/api/translate', { method: 'POST', body: { password: pw, text: $('trText').value } }).then(function (r) {
        btn.disabled = false;
        if (!r.ok) {
          note.textContent = '';
          out.innerHTML = '<div class="tr-box tr-bad">' + esc(r.error || '实测失败') + '</div>';
          return;
        }
        var eff = { myMemory: 'MyMemory', ai: 'Workers AI', cache: '命中译文缓存（没有产生调用）', none: '两条都没通' }[r.effective] || r.effective;
        note.textContent = '实际生效：' + eff;
        function box(name, o) {
          if (!o) return '';
          var tag = o.ok ? (o.fromCache ? '成功（缓存）' : '成功') : '失败';
          return '<div class="tr-box' + (o.ok ? '' : ' tr-bad') + '"><h4>' + esc(name) + ' · ' + tag +
            ' · ' + esc(String(o.ms)) + ' ms</h4><p>' + esc(o.ok ? o.text : trErr(o.error)) + '</p></div>';
        }
        out.innerHTML = box('MyMemory', r.myMemory) + box('Workers AI', r.ai);
        paintTranslate(r.status);
      });
    });

  // ---- 导航页（分类 + 站点） ----
  var navState = { groups: [] };
  function navEsc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function navBadge() {
    var n = 0;
    (navState.groups || []).forEach(function (g) { n += (g.items || []).length; });
    var b = $('navItemCount');
    if (b) { b.textContent = String(n); b.hidden = n === 0; }
  }
  function navFilterText() {
    var el = $('navFilter');
    return el ? String(el.value || '').trim().toLowerCase() : '';
  }
  function navStats() {
    var gs = (navState && navState.groups) || [];
    var n = 0;
    gs.forEach(function (g) { n += (g.items || []).length; });
    var el = $('navStat');
    if (el) el.textContent = gs.length + ' 个分类 · ' + n + ' 个站点';
    requestAnimationFrame(function () { navValidate(); });
  }
  function navErrPaint(n) {
    var el = $('navErrSum');
    if (el) { el.textContent = n ? n + ' 个站点有问题，先修掉再保存' : ''; el.hidden = !n; }
    var btn = document.querySelector('#pane-nav [data-save="nav"]');
    if (btn) { btn.disabled = n > 0; btn.title = n ? '先修掉标红的站点再保存' : ''; }
  }
  // 网址里的空格与引号：用 charCodeAt 判断，别在模板字面量里写正则转义
  function navHasBadChar(v) {
    for (var i = 0; i < v.length; i++) {
      var c = v.charCodeAt(i);
      if (c <= 32 || c === 34 || c === 39) return true;
    }
    return false;
  }
  function navValidate() {
    var box = $('navAdmin');
    if (!box) return 0;
    var badN = 0;
    Array.prototype.forEach.call(box.querySelectorAll('tr[data-g]'), function (tr) {
      var nm = tr.querySelector('[data-f="name"]'), ur = tr.querySelector('[data-f="url"]'), dc = tr.querySelector('[data-f="desc"]');
      if (!nm || !ur) return;
      var name = String(nm.value || '').trim(), url = String(ur.value || '').trim(), desc = String(dc ? dc.value : '').trim();
      var msg = '';
      if (!name) msg = '名称不能为空';
      else if (name.length > 40) msg = '名称最多 40 个字（现在 ' + name.length + ' 个）';
      else if (/^[0-9]+$/.test(name) || /^(test|todo|asdf|demo|placeholder|abc|foo|bar|示例|测试|占位)$/i.test(name)) msg = '这个名字看起来是占位内容，请写站点真名';
      else if (!/^https?:/.test(url)) msg = '网址必须以 http:// 或 https:// 开头';
      else if (url.length > 300) msg = '网址最多 300 个字符（现在 ' + url.length + ' 个）';
      else if (navHasBadChar(url)) msg = '网址里不能有空格或引号';
      else if (desc.length > 80) msg = '描述最多 80 个字（现在 ' + desc.length + ' 个）';
      var sp = tr.querySelector('.nav-err');
      if (msg) {
        badN++;
        tr.classList.add('bad');
        if (sp) { sp.hidden = true; }
        var er = tr.nextElementSibling;
        if (!er || !er.classList || !er.classList.contains('nav-errt')) {
          var mk = document.createElement('tr');
          mk.className = 'nav-errt';
          mk.innerHTML = '<td colspan="5"></td>';
          tr.parentNode.insertBefore(mk, tr.nextSibling);
          er = mk;
        }
        er.firstChild.textContent = msg;
      } else {
        tr.classList.remove('bad');
        if (sp) { sp.hidden = true; sp.textContent = ''; sp.title = ''; }
        var nx = tr.nextElementSibling;
        if (nx && nx.classList && nx.classList.contains('nav-errt')) nx.remove();
      }
    });
    navErrPaint(badN);
    return badN;
  }
  window.__navValidate = navValidate;
  document.addEventListener('input', function (e) {
    var t = e.target;
    if (!t || !t.getAttribute || !t.getAttribute('data-f')) return;
    if (!t.closest || !t.closest('#navAdmin')) return;
    navValidate();
  });

  function navKeywords(value) {
    return String(value == null ? '' : value)
      .split(new RegExp('[,，;；\\n]'))
      .map(function (x) { return String(x || '').trim(); })
      .filter(Boolean);
  }
  var navListFromText = navKeywords;
  function navRowHtml(gi, ii, it) {
    var icon = (it && it.icon) ? navEsc(it.icon) : '';
    function joined(v) {
      return (Array.isArray(v) ? v : navListFromText(v)).join(', ');
    }
    var prev = icon
      ? '<img class="ic-prev" src="' + icon + '" alt="" onerror="this.remove()">'
      : '<span class="ic-prev ic-none">—</span>';
    return '<tr data-g="' + gi + '" data-i="' + ii + '">' +
      '<td class="cell-name"><div class="nm">' + prev +
      '<input type="text" data-f="name" value="' + navEsc(it.name || '') + '" placeholder="名称"><span class="nav-err" hidden></span></div></td>' +
      '<td><input type="url" data-f="url" value="' + navEsc(it.url || '') + '" placeholder="https://…"></td>' +
      '<td><input type="text" data-f="desc" value="' + navEsc(it.desc || '') + '" placeholder="一句话描述">' +
      '<details class="nav-meta"><summary>搜索信息：标签 / 别名 / 用途</summary>' +
      '<label>标签<input type="text" data-f="tags" value="' + navEsc(joined(it.tags)) + '" placeholder="图片压缩, 在线工具"></label>' +
      '<label>别名<input type="text" data-f="aliases" value="' + navEsc(joined(it.aliases)) + '" placeholder="Tiny PNG, 熊猫压缩"></label>' +
      '<label>用途<input type="text" data-f="useCases" value="' + navEsc(joined(it.useCases)) + '" placeholder="图片压缩, 优化分享图"></label>' +
      '</details></td>' +
      '<td><input type="url" data-f="icon" value="' + icon + '" placeholder="图标 URL（可不填）"></td>' +
      '<td class="cell-act"><div class="row-actions">' +
      (it.url
        ? '<a class="small nav-open" href="' + navEsc(it.url) + '" target="_blank" rel="noopener" title="在新标签页打开这个站点" aria-label="打开 ' + navEsc(it.name || '站点') + '">打开</a>'
        : '<span class="nav-open off" title="还没填网址">打开</span>') +
      '<button type="button" class="ghost small" data-sup="1" title="上移"' + (ii === 0 ? ' disabled' : '') + '>↑</button>' +
      '<button type="button" class="ghost small" data-sdn="1" title="下移"' + (ii === (((navState.groups[gi] || {}).items || []).length - 1) ? ' disabled' : '') + '>↓</button>' +
      '<button type="button" class="ghost small" data-ifetch="1">自动获取</button>' +
      '<button type="button" class="ghost small danger" data-idel="1">删除</button></div></td>' +
      '</tr>';
  }
  function readNavForm() {
    var next = JSON.parse(JSON.stringify(navState || { groups: [] }));
    Array.prototype.forEach.call(document.querySelectorAll('#navAdmin .nav-g'), function (card, gi) {
      if (!next.groups[gi]) return;
      var name = card.querySelector('[data-gf="name"]');
      var desc = card.querySelector('[data-gf="desc"]');
      if (name) next.groups[gi].name = name.value;
      if (desc) next.groups[gi].desc = desc.value;
      Array.prototype.forEach.call(card.querySelectorAll('tbody tr[data-g]'), function (tr) {
        var itemIndex = parseInt(tr.getAttribute('data-i'), 10);
        var item = next.groups[gi].items[itemIndex];
        if (!item) return;
        ['name', 'url', 'desc', 'icon'].forEach(function (field) {
          var input = tr.querySelector('[data-f="' + field + '"]');
          if (input) item[field] = input.value;
        });
        ['tags', 'aliases', 'useCases'].forEach(function (field) {
          var input = tr.querySelector('[data-f="' + field + '"]');
          if (input) item[field] = navListFromText(input.value);
        });
      });
    });
    return next;
  }
  function renderNavAdmin() {
    var box = $('navAdmin');
    if (!box) return;
    navBadge();
    navStats();
    var gs = (navState && navState.groups) || [];
    var q = navFilterText();
    if (!gs.length) {
      box.innerHTML = '<div class="empty-card" role="status"><b>还没有分类</b><p>导航页的分类就是前台的标签，例如「开发工具」「设计」；建好分类再往里加站点。</p><button type="button" class="btn" data-empty-act="nav-cat-add">＋ 分类</button></div>';
      return;
    }
    var anyHit = !q || gs.some(function (g) {
      return (g.items || []).some(function (it) {
        return (String(it.name || '') + ' ' + String(it.url || '') + ' ' + String(it.desc || '')).toLowerCase().indexOf(q) >= 0;
      });
    });
    if (!anyHit) {
      var allN = gs.reduce(function (n, g) { return n + (g.items || []).length; }, 0);
      var qs = q ? String(q).replace(/[<>&"]/g, '') : '';
      var why = qs ? '（筛了 关键词「' + qs + '」）' : '';
      box.innerHTML = '<div class="empty-card" role="status"><b>没有匹配的站点' + why + '</b><p>换个关键词试试，或清空筛选看全部 ' + allN + ' 个站点。</p><button type="button" class="btn ghost" data-navfreset="1">清空筛选</button></div>';
      return;
    }
    box.innerHTML = gs.map(function (g, gi) {
      var items = g.items || [];
      var shown = q ? items.filter(function (it) {
        return (String(it.name || '') + ' ' + String(it.url || '') + ' ' + String(it.desc || '')).toLowerCase().indexOf(q) >= 0;
      }) : items;
      var idx = q ? shown.map(function (it) { return items.indexOf(it); }) : shown.map(function (x, k) { return k; });
      var rows = shown.map(function (it, k) { return navRowHtml(gi, idx[k], it); }).join('');
      return '<div class="card nav-g">' +
        '<div class="card-head"><div class="nav-g-head">' +
        '<input type="text" data-gf="name" data-g="' + gi + '" value="' + navEsc(g.name || '') + '" placeholder="分类名">' +
        '<input type="text" data-gf="desc" data-g="' + gi + '" value="' + navEsc(g.desc || '') + '" placeholder="分类说明（可空）">' +
        '</div><div class="row-actions"><span class="nav-cnt">' + items.length + ' 个</span>' +
        '<button type="button" class="ghost small" data-gup="' + gi + '" title="分类上移"' + (gi === 0 ? ' disabled' : '') + '>↑</button>' +
        '<button type="button" class="ghost small" data-gdn="' + gi + '" title="分类下移"' + (gi === gs.length - 1 ? ' disabled' : '') + '>↓</button>' +
        '<button type="button" class="ghost small" data-gadd="' + gi + '">＋ 站点</button>' +
        '<button type="button" class="ghost small danger" data-gdel="' + gi + '">删分类</button></div></div>' +
        (shown.length
          ? '<table class="nav-table"><thead><tr><th style="width:170px">名称</th><th style="width:205px">网址</th><th style="width:330px">描述与搜索信息</th><th style="width:105px">图标</th><th style="width:278px">操作</th></tr></thead><tbody>' + rows + '</tbody></table>'
          : (q
            ? '<div class="empty-card" role="status"><b>这个分类里没有匹配的站点</b><p>换个关键词，或清空筛选看这个分类的全部 ' + items.length + ' 个站点。</p><button type="button" class="btn ghost" data-navfreset="1">清空筛选</button></div>'
            : '<div class="empty-card" role="status"><b>这个分类还没有站点</b><p>加站点时至少填名称和网址；标签、别名、用途可在每行的「搜索信息」里补。</p><button type="button" class="btn" data-gadd="' + gi + '">＋ 站点</button></div>')) +
        '</div>';
    }).join('');
  }
  // 批量导入：先解析成「逐行结论」，再决定写不写（以前是边解析边 push，坏行直接扔掉，用户不知道丢了什么）
  function navParseImport(raw) {
    var CR = String.fromCharCode(13), LF = String.fromCharCode(10);
    var lines = String(raw || '').replace(new RegExp(CR, 'g'), '').split(LF);
    var existing = {};
    (navState.groups || []).forEach(function (grp) {
      (grp.items || []).forEach(function (it) {
        if (it && it.url) existing[String(it.url).trim().toLowerCase().replace(/\\/+$/, '')] = true;
      });
    });
    var seen = {}, rows = [];
    lines.forEach(function (line, i) {
      var t = line.trim();
      if (!t || t.charAt(0) === '#') return;
      var parts = t.split(/\\s*\\|\\s*|\\t+/);
      var name = (parts[0] || '').trim();
      var url = (parts[1] || '').trim();
      var row = {
        line: i + 1,
        name: name,
        url: url,
        desc: (parts[2] || '').trim(),
        icon: (parts[3] || '').trim(),
        tags: (parts[4] || '').trim(),
        aliases: (parts[5] || '').trim(),
        useCases: (parts[6] || '').trim(),
        state: 'ok',
        reason: '',
      };
      if (!url) { row.state = 'bad'; row.reason = '这一行没有网址（第二列）'; rows.push(row); return; }
      if (!/^https?:\\/\\//i.test(url)) { row.state = 'bad'; row.reason = '只收 http(s) 地址，现在是「' + url.slice(0, 24) + '」'; rows.push(row); return; }
      if (/[\\s"']/.test(url)) { row.state = 'bad'; row.reason = '网址里有空格或引号'; rows.push(row); return; }
      var low = url.toLowerCase().replace(/\\/+$/, '');
      if (existing[low]) { row.state = 'dup'; row.reason = '这个网址已经在导航里了'; rows.push(row); return; }
      if (seen[low]) { row.state = 'dup'; row.reason = '和上面某一行重复'; rows.push(row); return; }
      seen[low] = true;
      var host = low.replace(/^https?:\\/\\//, '').split('/')[0];
      if (!name) row.name = host;
      rows.push(row);
    });
    function count(k) { return rows.filter(function (r) { return r.state === k; }).length; }
    var g0 = (navState.groups || [])[0];
    return { rows: rows, ok: count('ok'), dup: count('dup'), bad: count('bad'), group: (g0 && g0.name) || '第一个分类' };
  }

  function navImpRefresh() {
    var box = $('navImpPrev'), sum = $('navImpSum'), go = $('navImpGo');
    var p = navParseImport($('navImpText') ? $('navImpText').value : '');
    if (!box || !sum) return p;
    if (!p.rows.length) {
      box.hidden = true;
      box.innerHTML = '';
      sum.textContent = '粘贴或选文件后会自动检查一遍：重复的、协议不对的、缺网址的都会先列出来，能导入几条、跳过几条写在这里。';
      if (go) go.disabled = true;
      return p;
    }
    box.hidden = false;
    box.innerHTML = '<table><thead><tr><th style="width:30px"></th><th>名称</th><th>网址</th><th>说明</th></tr></thead><tbody>' +
      p.rows.map(function (r) {
        var cls = r.state === 'ok' ? 'ip-ok' : (r.state === 'dup' ? 'ip-dup' : 'ip-bad');
        var mark = r.state === 'ok' ? '✓' : (r.state === 'dup' ? '⚠' : '✗');
        return '<tr><td class="' + cls + '">' + mark + '</td><td>' + navEsc(r.name || '—') + '</td><td>' + navEsc(r.url || '—') + '</td><td class="' + cls + '">' + navEsc(r.reason || '可以导入') + '</td></tr>';
      }).join('') + '</tbody></table>';
    sum.textContent = '可以导入 ' + p.ok + ' 条' +
      (p.dup ? ' · 跳过 ' + p.dup + ' 条重复' : '') +
      (p.bad ? ' · 跳过 ' + p.bad + ' 条格式不对' : '') +
      '（都会进「' + p.group + '」）';
    if (go) go.disabled = p.ok === 0;
    return p;
  }

  function navImportText(raw) {
    var p = navParseImport(raw);
    if (!(navState.groups || []).length) {
      navState.groups = [{ id: 'imported', name: '导入', desc: '', items: [] }];
    }
    var g = navState.groups[0];
    g.items = g.items || [];
    p.rows.forEach(function (r) {
      if (r.state === 'ok') g.items.push({
        name: r.name,
        url: r.url,
        desc: r.desc,
        icon: r.icon,
        tags: navListFromText(r.tags),
        aliases: navListFromText(r.aliases),
        useCases: navListFromText(r.useCases),
      });
    });
    renderNavAdmin();
    var skip = p.dup + p.bad;
    toast(p.ok
      ? '已导入 ' + p.ok + ' 个站点到「' + g.name + '」' + (skip ? '，跳过 ' + skip + ' 条（重复或格式不对，预览里能看到原因）' : '') + '，记得点保存'
      : '没有可导入的行：' + (p.dup ? p.dup + ' 条重复、' : '') + (p.bad ? p.bad + ' 条格式不对' : '') + '（看预览里的原因）',
      p.ok > 0);
    return p;
  }

  window.__navParseImport = navParseImport;
  window.__navImpRefresh = navImpRefresh;
  imeBind($('navFilter'), renderNavAdmin);
  document.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('[data-navfreset]') : null;
    if (!b) return;
    if ($('navFilter')) { $('navFilter').value = ''; $('navFilter').focus(); }
    renderNavAdmin();
  });
  $('navImpText') && $('navImpText').addEventListener('input', navImpRefresh);
  $('navImport').addEventListener('click', function () {
    var dlg = $('navImpDlg');
    $('navImpText').value = '';
    if ($('navImpFile')) {
      $('navImpFile').value = '';
      $('navImpFile').addEventListener('change', function () {
        var f = this.files && this.files[0];
        if (!f) return;
        f.text().then(function (txt) {
          var n = txt.split(String.fromCharCode(10)).filter(function (x) { return x.trim(); }).length;
          $('navImpText').value = txt;
          toast('已读取 ' + n + ' 行，确认后点导入');
        }).catch(function () { toast('这个文件读不出来', true); });
      });
    }
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
  });
  $('navImpCancel').addEventListener('click', function () { $('navImpDlg').close(); });
  $('navImpGo').addEventListener('click', function () {
    var p = navImportText($('navImpText').value);
    if (!p || p.ok === 0) return;
    $('navImpDlg').close();
  });
  function loadNavAdmin() {
    api('/api/nav').then(function (r) {
      if (!r.ok) {
        $('navAdmin').innerHTML = '<p class="empty">' + navEsc(r.error || '读取失败') + '</p>';
        return;
      }
      navState = r.nav || { groups: [] };
      renderNavAdmin();
    });
  }
  $('navAddGroup').addEventListener('click', function () {
    navState.groups = navState.groups || [];
    if (navState.groups.length >= 20) { toast('最多 20 个分类', false); return; }
    navState.groups.push({ id: 'g' + (navState.groups.length + 1), name: '新分类', desc: '', items: [] });
    renderNavAdmin();
  });
  // 表单渲染在 #navAdmin 内；保存按钮在面板底部，输入监听必须覆盖整个面板。
  $('pane-nav').addEventListener('input', function (e) {
    var el = e.target;
    if (!el || !el.getAttribute) return;
    var gf = el.getAttribute('data-gf');
    if (gf) {
      var gi = parseInt(el.getAttribute('data-g'), 10);
      if (navState.groups[gi]) navState.groups[gi][gf] = el.value;
      return;
    }
    var f = el.getAttribute('data-f');
    if (!f) return;
    var tr = el.closest ? el.closest('tr') : null;
    if (!tr) return;
    var g = parseInt(tr.getAttribute('data-g'), 10);
    var i = parseInt(tr.getAttribute('data-i'), 10);
    if (navState.groups[g] && navState.groups[g].items[i]) {
      navState.groups[g].items[i][f] = (f === 'tags' || f === 'aliases' || f === 'useCases')
        ? navListFromText(el.value)
        : el.value;
    }
  });
  $('navAdmin').addEventListener('click', function (e) {
    var el = e.target && e.target.closest ? e.target.closest('button') : null;
    if (!el) return;
    var gadd = el.getAttribute('data-gadd');
    if (gadd != null) {
      var gi = parseInt(gadd, 10);
      if (!navState.groups[gi]) return;
      navState.groups[gi].items = navState.groups[gi].items || [];
      if (navState.groups[gi].items.length >= 60) { toast('一个分类最多 60 个站点', false); return; }
      navState.groups[gi].items.push({ name: '', url: '', desc: '', icon: '', tags: [], aliases: [], useCases: [] });
      renderNavAdmin();
      return;
    }
    var gdel = el.getAttribute('data-gdel');
    if (gdel != null) {
      var di = parseInt(gdel, 10);
      var nm = navState.groups[di] ? navState.groups[di].name : '';
      askConfirm('删除分类「' + nm + '」？', '这个分类和它下面的站点会一起删掉，点「保存导航页」后才真正生效。', function () {
        navState.groups.splice(di, 1);
        renderNavAdmin();
        return Promise.resolve({ ok: true });
      });
      return;
    }
    var gup = el.getAttribute('data-gup');
    var gdn = el.getAttribute('data-gdn');
    if (gup != null || gdn != null) {
      var gfrom = parseInt(gup != null ? gup : gdn, 10);
      var gto = gup != null ? gfrom - 1 : gfrom + 1;
      if (gto >= 0 && gto < (navState.groups || []).length) {
        var gswap = navState.groups[gfrom];
        navState.groups[gfrom] = navState.groups[gto];
        navState.groups[gto] = gswap;
        renderNavAdmin();
      }
      return;
    }
    var tr = el.closest ? el.closest('tr') : null;
    if (!tr) return;
    var g = parseInt(tr.getAttribute('data-g'), 10);
    var i = parseInt(tr.getAttribute('data-i'), 10);
    if (!navState.groups[g] || !navState.groups[g].items[i]) return;
    if (el.hasAttribute('data-sup') || el.hasAttribute('data-sdn')) {
      var arr = navState.groups[g].items;
      var sto = el.hasAttribute('data-sup') ? i - 1 : i + 1;
      if (sto >= 0 && sto < arr.length) {
        var swap = arr[i];
        arr[i] = arr[sto];
        arr[sto] = swap;
        renderNavAdmin();
      }
      return;
    }
    if (el.hasAttribute('data-idel')) {
      var nItem = navState.groups[g].items[i];
      navState.groups[g].items.splice(i, 1);
      renderNavAdmin();
      if (nItem) {
        var gName = String((navState.groups[g] || {}).name || "这个分类");
        offerUndo("已从「" + gName + "」移除「" + String(nItem.name || nItem.url || "站点").slice(0, 16) + "」", function () {
          navState.groups[g].items.splice(i, 0, nItem);
          renderNavAdmin();
          toast("已撤销：站点回到原来的位置（仍要点「保存导航」才生效）", true);
        });
      }
      return;
    }
    if (el.hasAttribute('data-ifetch')) {
      var item = navState.groups[g].items[i];
      var u = String(item.url || '').trim();
      if (!u) { toast('先填网址再抓取', false); return; }
      el.disabled = true;
      el.textContent = '抓取中…';
      api('/api/fetch-meta?url=' + encodeURIComponent(u)).then(function (r) {
        el.disabled = false;
        el.textContent = '自动获取';
        if (!r.ok || !r.meta) { toast(r.error || '抓取失败，手动填吧', false); return; }
        if (!String(item.name || '').trim()) item.name = r.meta.name || '';
        item.desc = r.meta.desc || item.desc || '';
        item.icon = r.meta.icon || item.icon || '';
        renderNavAdmin();
        toast('已抓取：' + (r.meta.name || 'ok'), true);
      });
    }
  });

  // ---- 收录提交 ----
  document.addEventListener('click', function (e) {
    var btn = e.target.closest ? e.target.closest('[data-eye]') : null;
    if (!btn) return;
    var inp = document.getElementById(btn.getAttribute('data-eye'));
    if (!inp) return;
    var show = inp.type === 'password';
    inp.type = show ? 'text' : 'password';
    btn.textContent = show ? '隐藏' : '显示';
  });

  function todoRow(ok, text, tab, tabText) {
    var el = document.createElement('div');
    el.className = 'status-item';
    var dot = document.createElement('span');
    dot.className = 'dot' + (ok ? '' : ' bad');
    var b = document.createElement('b');
    b.textContent = text;
    el.appendChild(dot);
    el.appendChild(b);
    var a = document.createElement('span');
    a.className = 'muted';
    a.textContent = ok ? '已设置' : '还没设置';
    el.appendChild(a);
    if (!ok && tab) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ghost mini';
      btn.textContent = '去' + (tabText || '设置');
      btn.addEventListener('click', function () { go(tab); });
      el.appendChild(btn);
    }
    return el;
  }

  async function loadTodo() {
    var box = $('todoBox');
    if (!box) return;
    var out = [];
    try {
      var s = await api('/api/site');
      var site = (s && s.site) || {};
      var seo = site.seo || {};
      var ad = site.ad || {};
      var slots = ad.slots || {};
      var anyAd = false;
      Object.keys(slots).forEach(function (k) { if (slots[k] && slots[k].enabled) anyAd = true; });
      if (ad.ticker && ad.ticker.enabled) anyAd = true;
      out.push(todoRow(!!(seo.title && String(seo.title).length >= 6), 'SEO 标题', 'seo', '设置'));
      out.push(todoRow(!!(seo.description && String(seo.description).length >= 30), 'SEO 描述', 'seo', '设置'));
      out.push(todoRow(!!seo.ogImage, '分享图（微信/Twitter 卡片）', 'seo', '设置'));
      out.push(todoRow(anyAd, '广告位至少开一个', 'ad', '广告'));
    } catch (e) {}
    var todoCounts = null;
    try {
      var hh = await api('/api/health');
      var hs = (hh && hh.submit) || {};
      todoCounts = (hh && hh.counts) || null;
      out.push(todoRow(!!hs.keyFileOk, 'IndexNow key 文件可访问', 'submit', '提交'));
      out.push(todoRow(!!hs.baiduToken, '百度推送 Token', 'keys', '密钥'));
    } catch (e) {}
    out.push(todoRow(!!(todoCounts && todoCounts.navGroups >= 3), '导航页至少 3 个分组', 'nav', '导航'));
    out.push(todoRow(!!(todoCounts && todoCounts.qa >= 3), '问答至少 3 条', 'qa', '问答'));
    out.push(todoRow(!!(todoCounts && todoCounts.links >= 1), '友链至少 1 条', 'links', '友链'));
    box.innerHTML = '';
    out.forEach(function (row) { box.appendChild(row); });
  }

  function subLine(label, value, ok) {
    return '<div class="status-item"><b>' + label + '</b><span' +
      (ok === false ? ' class="tr-bad"' : '') + '>' + value + '</span></div>';
  }
  function subNext() {
    return '<div class="tr-next"><b>接下来</b>' +
      '<span>提交只是「告诉」平台；收没收，要在平台后台看。</span>' +
      '<a href="https://www.bing.com/webmasters/sitemaps" target="_blank" rel="noopener">Bing 站点地图</a>' +
      '<a href="https://ziyuan.baidu.com/linksubmit/index" target="_blank" rel="noopener">百度普通收录</a>' +
      '<a href="#geoCard">本页平台清单</a></div>';
  }
  function subHead(r) {
    var sm = r.summary || null;
    var line = '';
    if (sm) {
      var bits = [];
      if (sm.ok) bits.push(sm.ok + ' 项已收下');
      if (sm.warn) bits.push(sm.warn + ' 项被限流/跳过');
      if (sm.fail) bits.push('<b class="dg-bad">' + sm.fail + ' 项失败</b>');
      if (sm.retriable) bits.push('其中 ' + sm.retriable + ' 项可以只重试');
      line = '<div class="sub-sum">' + bits.join(' · ') + '</div>';
    }
    if (r.dry === true) {
      line = '<div class="sub-dry">演练 · 没有真的发请求（不消耗配额）；去掉「演练」再提交才会真的推</div>' + line;
    }
    return '<div class="tr-box">本次提交 <b>' + (r.urls || 0) + '</b> 个地址（首页 + 文章列表 + 每篇文章）' +
      (r.root ? '<br>站点地址：<code>' + navEsc(r.root) + '</code>（必须与百度验证、key 文件同域）' : '') + line + '</div>';
  }
  function subBox(name, o, retryKey) {
    if (o && o.diag && retryKey) o.diag.retryKey = retryKey;
    if (!o) return '';
    // 演练不是「已接收」：它压根没发请求，写成「已接收 · 0ms」会让人以为平台收到了
    var st = o.dry === true ? '演练 · 未发送' : (o.skipped ? '已跳过' : (o.ok ? '已接收' : '失败'));
    var head = '<b>' + name + '</b> · ' + st + (o.status ? '（HTTP ' + o.status + '）' : '') + (o.dry === true ? '' : (typeof o.ms === 'number' ? ' · ' + o.ms + 'ms' : '')) + (o.at ? ' · ' + new Date(o.at).toLocaleString() : '');
    var raw = o.raw ? '<details class="raw"><summary>看原始返回</summary><pre>' + navEsc(o.raw) + '</pre></details>' : '';
    var urls = '';
    if (o.urlList && o.urlList.length) {
      urls = '<details class="raw"><summary>这次推了 ' + o.urlList.length + ' 条地址' + (o.urlListNote ? '（' + navEsc(o.urlListNote) + '）' : '') + '</summary><pre>' + o.urlList.map(function (u) { return navEsc(u); }).join(String.fromCharCode(10)) + '</pre></details>';
    }
    var diag = '';
    if (o.diag) {
      var cls = o.diag.level === 'ok' ? 'dg-ok' : (o.diag.level === 'warn' ? 'dg-warn' : 'dg-fail');
      diag = '<div class="dg ' + cls + '">' +
        '<div><b>原因</b>：' + navEsc(o.diag.reason || '') + '</div>' +
        '<div><b>下一步</b>：' + navEsc(o.diag.next || '') + '</div>' +
        (o.diag.retry ? '<button class="btn ghost small" type="button" data-subretry="' + (o.diag.retryKey || '') + '">只重试这一项</button>' : '') +
        '</div>';
    }
    return '<div class="tr-box' + ((o.ok || o.skipped) ? '' : ' tr-bad') + '">' + head + '<br>' + navEsc(o.note || '') + diag + urls + raw + '</div>';
  }
  function ickSay(text, cls) {
    var out = $('ickOut');
    if (!out) return;
    out.innerHTML = '';
    var p = document.createElement('p');
    p.className = 'note ' + (cls || '');
    p.textContent = text;
    out.appendChild(p);
  }
  function ickRow(label, value, kind) {
    var row = document.createElement('div');
    row.className = 'ick-i' + (kind ? ' ' + kind : '');
    var b = document.createElement('b');
    b.textContent = label;
    var sp = document.createElement('span');
    sp.textContent = value;
    row.appendChild(b);
    row.appendChild(sp);
    return row;
  }
  // 这条地址最近推过几次、结果如何（推送记录不参与页面健康统计，但「推过没」就是它自己的历史）
function ickPushHistory(path) {
  var all = (window.__ickRows || []).filter(function (x) { return x.path === path && x.kind === "push"; });
  if (!all.length) return "还没推过";
  var parts = all.slice(0, 3).map(function (x) {
    var t = ickTime(x.at) || "";
    return t.slice(-8) + " " + (Number(x.status) >= 200 && Number(x.status) < 400 ? "✓" + x.status : "✗" + x.status);
  });
  return parts.reverse().join("、") + (all.length > 3 ? "（共 " + all.length + " 次）" : "");
}
function ickLogPaint(r) {
    var box = $('ickLogBox');
    window.__ickRows = (r && r.entries) ? r.entries : [];
    if (!box) return;
    box.innerHTML = '';
    if (!r || !r.ok) {
      var e1 = document.createElement('p');
      e1.className = 'note';
      e1.textContent = '读不到记录：' + ((r && r.error) || '网络问题');
      box.appendChild(e1);
      return;
    }
    if (!r.entries.length) {
      var e2 = document.createElement('p');
      e2.className = 'note';
      e2.textContent = '还没有查询记录。查一次地址，这里就会留下痕迹（最多 ' + r.cap + ' 条）。';
      var b0 = document.createElement('button');
      b0.type = 'button';
      b0.className = 'mini';
      b0.textContent = '先查一次首页';
      b0.setAttribute('data-ickfirst', '1');
      e2.appendChild(document.createTextNode(' '));
      e2.appendChild(b0);
      box.appendChild(e2);
      return;
    }
    var tbl = document.createElement('table');
    tbl.className = 'tbl';
    var head = document.createElement('tr');
    ['时间', '路径', '状态', 'sitemap', '和上次比', '动作'].forEach(function (t) {
      var th = document.createElement('th');
      th.textContent = t;
      head.appendChild(th);
    });
    tbl.appendChild(head);
    r.entries.slice(0, 12).forEach(function (e, ix) {
      var tr = document.createElement('tr');
      var c1 = document.createElement('td');
      c1.textContent = ickTime(e.at);
      var c2 = document.createElement('td');
      c2.textContent = e.path;
      var c3 = document.createElement('td');
      c3.textContent = (e.kind === 'push' ? '推送 · ' : '') + String(e.status) + (e.noindex ? ' · noindex' : '') + (e.canonicalSelf === false ? ' · canonical 不对' : '');
      var c4 = document.createElement('td');
      c4.textContent = e.kind === 'push' ? '—' : (e.inSitemap === null ? '读不到' : (e.inSitemap ? '在' : '不在'));
      var c5 = document.createElement('td');
      var d = [];
      if (e.deltaSitemap === 'new') d.push('新进 sitemap');
      if (e.deltaSitemap === 'lost') d.push('掉出 sitemap');
      if (e.deltaStatus === 'fixed') d.push('恢复正常');
      if (e.deltaStatus === 'broken') d.push('新出问题');
      if (!d.length) d.push(e.deltaSitemap === null ? '首次' : '没变化');
      c5.textContent = e.kind === 'push' ? '—' : d.join('、');
      var c6 = document.createElement('td');
      c6.className = 'ick-act';
      var bd = document.createElement('button');
      bd.type = "button";
      bd.className = "mini";
      bd.textContent = '详情';
      bd.setAttribute('data-ickdetail', String(ix));
      bd.setAttribute("aria-expanded", "false");
      bd.setAttribute('aria-controls', 'ickDet' + ix);
      c6.appendChild(bd);
      if (e.kind !== 'push' && e.status >= 200 && e.status < 400 && !e.noindex) {
        var b1 = document.createElement('button');
        b1.type = 'button';
        b1.className = 'mini';
        b1.textContent = '推 IndexNow';
        b1.setAttribute('data-ickpush', e.path);
        c6.appendChild(b1);
      }
      if (e.inSitemap === false) {
        var b2 = document.createElement('button');
        b2.type = 'button';
        b2.className = 'mini';
        b2.textContent = '加到批量框';
        b2.setAttribute('data-icksm', e.path);
        c6.appendChild(b2);
      }
      var b3 = document.createElement('button');
      b3.type = 'button';
      b3.className = 'mini';
      b3.textContent = '重查';
      b3.setAttribute('data-ickre', e.path);
      c6.appendChild(b3);
      [c1, c2, c3, c4, c5, c6].forEach(function (c) { tr.appendChild(c); });
      tbl.appendChild(tr);
      var dt = document.createElement("tr");
      dt.className = "ick-det";
      dt.id = "ickDet" + ix;
      dt.hidden = true;
      var dc = document.createElement("td");
      dc.colSpan = 6;
      dc.textContent = ickDetailText(e);
      var hp = document.createElement("p");
      hp.className = "ick-hist";
      hp.style.cssText = "margin:6px 0 0;padding-top:6px;border-top:1px dashed rgba(0,0,0,.12);opacity:.9";
      hp.textContent = e.kind === "push" ? "历史：推送记录不参与页面健康统计" : ickPathHistory(e.path) + " · 推送：" + ickPushHistory(e.path);
      dc.appendChild(hp);
      dt.appendChild(dc);
      tbl.appendChild(dt);
    });
    box.appendChild(tbl);
    var tip = document.createElement('p');
    tip.className = 'note';
    tip.textContent = '共 ' + r.total + ' 条（最多保留 ' + r.cap + ' 条）；只显示最近 12 条。';
    box.appendChild(tip);
    ickTrendPaint(r.summary);
  }
  function ickPathHistory(path) {
    var all = (window.__ickRows || []).filter(function (x) { return x.path === path && x.kind !== "push"; });
    if (!all.length) return "历史：还没有别的记录";
    var badCount = 0, run = 0, brokeAt = 0;
    all.forEach(function (x) {
      var bad = Number(x.status) >= 400 || x.noindex === true || x.canonicalSelf === false;
      if (bad) badCount++;
    });
    for (var i = 0; i < all.length; i++) {
      var b = Number(all[i].status) >= 400 || all[i].noindex === true || all[i].canonicalSelf === false;
      if (!b) break;
      run++;
      brokeAt = all[i].at;
    }
    var tail = all.slice(0, 3).map(function (x) { return ickTime(x.at).slice(-8) + " " + (Number(x.status) >= 400 ? ("✗" + x.status) : "✓" + x.status); }).reverse().join(" → ");
    var s = "历史：共记 " + all.length + " 次，其中出问题 " + badCount + " 次";
    if (run > 0) s += "；现在连续 " + run + " 次有问题（最近一次 " + ickTime(brokeAt) + "）";
    else s += "；最近一次是好的";
    return s + "；最近三次：" + tail;
  }
  function ickDetailText(e) {
    var u = (/^https?:/.test(e.path) ? e.path : (location.origin + e.path));
    var parts = [];
    parts.push("完整地址：" + u);
    parts.push("状态码：" + String(e.status) + (e.kind === "push" ? "（这条是推送记录）" : ""));
    parts.push("noindex：" + (e.noindex ? "是（搜索引擎会跳过，查一下 meta robots）" : "否"));
    parts.push("canonical：" + (e.canonicalSelf === false ? "不指向自己（检查 link rel=canonical）" : (e.canonicalSelf === true ? "指向自己，正常" : "没读到")));
    parts.push("sitemap：" + (e.inSitemap === null ? "读不到" : (e.inSitemap ? "在里面" : "不在里面")));
    parts.push("上次提交：" + (e.inLastSubmit === null || e.inLastSubmit === undefined ? "不知道" : (e.inLastSubmit ? "提交过" : "没提交过")));
    parts.push("记录时间：" + ickTime(e.at));
    return parts.join("；");
  }
  function ickTrendPaint(sm) {
    var bar = $('ickTrend');
    if (!bar) return;
    bar.innerHTML = '';
    window.__ickOpen = [];
    if (!sm) return;
    var mk = function (txt, cls) {
      var b = document.createElement('span');
      b.className = 'ick-tag' + (cls ? ' ' + cls : '');
      b.textContent = txt;
      return b;
    };
    bar.appendChild(mk('今天查了 ' + sm.today + ' 次'));
    bar.appendChild(mk('昨天 ' + sm.yesterday + ' 次'));
    bar.appendChild(mk('新出问题 ' + sm.newToday, sm.newToday ? 'bad' : ''));
    bar.appendChild(mk('修好 ' + sm.fixedToday, sm.fixedToday ? 'ok' : ''));
    bar.appendChild(mk('还挂着 ' + sm.openIssues.length, sm.openIssues.length ? 'bad' : ''));
    window.__ickOpen = sm.openIssues.map(function (o) { return o.path; });
    if (sm.openIssues.length) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mini';
      btn.textContent = '把挂着的填进批量框（' + sm.openIssues.length + '）';
      btn.setAttribute('data-ickfill', '1');
      bar.appendChild(btn);
    }
  }
  function loadIckLog() {
    api('/api/index-log', { method: 'POST', body: { password: pw } }).then(function (r) {
      ickLogPaint(r);
      cronNextPaint(r && r.cron);
      sitemapNeverPaint(r);
      logBadPaint(r);
    }).catch(function () {
      ickLogPaint({ ok: false, error: '网络问题' });
      sitemapNeverPaint(null);
      logBadPaint(null);
      cronNextPaint(null);
    });
  }
  window.__loadIckLog = loadIckLog;
  function sitemapNeverPaint(r) {
    var box = $('smNever');
    if (!box) return;
    fetch('/sitemap.xml', { cache: 'no-store' }).then(function (res) { return res.text(); }).then(function (xml) {
      var paths = [];
      xml.split('<loc>').slice(1).forEach(function (seg) {
        var u = seg.split('</loc>')[0].trim();
        if (!u) return;
        var p = u;
        try { p = new URL(u).pathname; } catch (e) { p = u.split('?')[0]; }
        if (p && paths.indexOf(p) < 0) paths.push(p);
      });
      var seen = {};
      ((r && r.entries) || []).forEach(function (e) { if (e && e.path) seen[e.path] = 1; });
      var never = paths.filter(function (p) { return !seen[p]; });
      window.__smNever = { total: paths.length, never: never };
      if (!paths.length) { box.hidden = true; box.innerHTML = ''; return; }
      box.hidden = false;
      box.innerHTML = 'sitemap 共 ' + paths.length + ' 条页面 · 其中 ' + (never.length
        ? '<strong>' + never.length + ' 条从没被检查过</strong> <button type="button" class="linkbtn" id="smNeverFill">把没检查过的填进批量框</button> <span class="ick-badmsg" id="smNeverMsg" aria-live="polite"></span>'
        : '全部都查过至少一次');
      var fill = $('smNeverFill');
      if (fill) fill.onclick = function () { ickFillAndOffer(never, $('smNeverMsg')); };
    }).catch(function () { box.hidden = true; });
  }
  window.__smNeverPaint = sitemapNeverPaint;
  function logBadPaint(r) {
    var box = $('logBad');
    if (!box) return;
    var rows = (r && r.entries) || [];
    var seen = {};
    var bad = [];
    rows.forEach(function (e) {
      if (!e || !e.path || seen[e.path]) return;
      seen[e.path] = 1;
      if (e.status >= 400 || e.noindex === true || e.canonicalSelf === false || e.inSitemap === false) bad.push(e.path);
    });
    window.__logBad = bad;
    if (!bad.length) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    box.innerHTML = '记录里还有 <strong>' + bad.length + ' 条地址是坏的</strong>：' + bad.slice(0, 3).join('、') + (bad.length > 3 ? ' 等' : '') +
      ' <button type="button" class="linkbtn" id="logBadFill">填进批量框</button>' +
      ' <button type="button" class="linkbtn" id="logBadCopy">复制清单</button>' +
      ' <span class="ick-badmsg" id="logBadMsg" aria-live="polite"></span>';
    var fill = $('logBadFill');
    if (fill) fill.onclick = function () { ickFillAndOffer(bad, $('logBadMsg')); };
    var cp = $('logBadCopy');
    if (cp) cp.onclick = function () {
      var txt = bad.map(function (p) { return location.origin + p; }).join(String.fromCharCode(10));
      var m = $('logBadMsg');
      if (navigator.clipboard && navigator.clipboard.writeText) {
        if (m) m.textContent = '已复制 ' + bad.length + ' 条';
        navigator.clipboard.writeText(txt).catch(function () {});
      } else if (m) m.textContent = '浏览器不支持复制，请用「填进批量框」';
    };
  }
  window.__logBadPaint = logBadPaint;
  function ickFillAndOffer(paths, msgEl) {
    var batch = $('ickBatch');
    if (!batch) return 0;
    var list = (paths || []).slice(0, 20);
    batch.value = list.map(function (p) { return location.origin + p; }).join(String.fromCharCode(10));
    batch.focus();
    if (msgEl) msgEl.innerHTML = '已填入 ' + list.length + ' 条 <button type="button" class="linkbtn" data-ickgo="1">立即查一遍</button>';
    return list.length;
  }
  window.__ickFillAndOffer = ickFillAndOffer;
  document.addEventListener('click', function (e) {
    var go = e.target && e.target.closest ? e.target.closest('[data-ickgo]') : null;
    if (!go) return;
    var run = $('ickBatchRun');
    if (run) run.click();
  });
  function ickBadUrls() {
    var rows = window.__ickRows || [];
    var seen = {};
    var out = [];
    rows.forEach(function (e) {
      var bad = e.status >= 400 || e.noindex === true || e.canonicalSelf === false || e.inSitemap === false;
      if (!bad || seen[e.path]) return;
      seen[e.path] = 1;
      out.push(location.origin + e.path);
    });
    return out;
  }
  function ickCsvText() {
    var rows = window.__ickRows || [];
    var esc = function (v) { return '"' + String(v === null || v === undefined ? '' : v).split('"').join('""') + '"'; };
    var head = ['时间', '路径', '状态', 'noindex', 'canonical 是否自指', 'sitemap', '和上次比', '状态变化'].map(esc).join(',');
    var body = rows.map(function (e) {
      return [
        ickTime(e.at), e.path, e.status, e.noindex ? 1 : 0, e.canonicalSelf === false ? '不对' : '自指',
        e.inSitemap === true ? '在' : e.inSitemap === false ? '不在' : '读不到',
        e.deltaSitemap || '', e.deltaStatus || '',
      ].map(esc).join(',');
    });
    return String.fromCharCode(65279) + [head].concat(body).join(String.fromCharCode(13) + String.fromCharCode(10));
  }
  function ickSay(txt) {
    var m = $('ickActMsg');
    if (!m) {
      var wrap = $('ickLogWrap');
      if (!wrap) return;
      m = document.createElement('p');
      m.className = 'note';
      m.id = 'ickActMsg';
      m.setAttribute('aria-live', 'polite');
      wrap.appendChild(m);
    }
    m.textContent = txt;
  }
  window.__ickBadUrls = ickBadUrls;
  window.__ickCsv = ickCsvText;
  function bindIckLog() {
    var wrap = $('ickLogWrap');
    var reload = $('ickLogReload');
    var clear = $('ickLogClear');
    if (wrap) wrap.addEventListener('toggle', function () { if (wrap.open) loadIckLog(); });
    if (reload) reload.addEventListener('click', loadIckLog);
    var copy = $('ickLogCopy');
    var csv = $('ickLogCsv');
    if (copy) copy.addEventListener('click', function () {
      var urls = ickBadUrls();
      var msg = null;
      if (!urls.length) { ickSay('现在没有挂着的地址，不用导。'); return; }
      var txt = urls.join(String.fromCharCode(10));
      var done = function () { ickSay('已复制 ' + urls.length + ' 条地址。'); };
      if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(txt).then(done, done); }
      else { done(); }
    });
    if (csv) csv.addEventListener('click', function () {
      var blob = new Blob([ickCsvText()], { type: 'text/csv;charset=utf-8' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'index-log-' + new Date().toISOString().slice(0, 10) + '.csv';
      document.body.appendChild(a); a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 800);
      var m2 = null;
      ickSay('已下载 CSV（' + (window.__ickRows || []).length + ' 条记录）。');
    });
    if (clear) clear.addEventListener('click', function () {
      if (!confirm('清空最近查询记录？（只删记录，不影响已提交的收录）')) return;
      api('/api/index-log', { method: 'POST', body: { password: pw, action: 'clear' } }).then(loadIckLog);
    });
  }
  (function bindIckAct() {
    var lbox = $('ickLogWrap') || $('ickLogBox');
    if (!lbox) return;
    lbox.addEventListener('click', function (ev) {
      var t = ev.target;
      if (!t || !t.getAttribute) return;
      var push = t.getAttribute('data-ickpush');
      var re = t.getAttribute('data-ickre');
      var sm = t.getAttribute('data-icksm');
      var fill = t.getAttribute('data-ickfill');
      var first = t.getAttribute('data-ickfirst');
      var det = t.getAttribute('data-ickdetail');
      if (!push && !re && !sm && !fill && !first && det === null) return;
      if (first) {
        api('/api/index-check', { method: 'POST', body: { password: pw, url: location.origin + '/' } })
          .then(function () { loadIckLog(); })
          .catch(function () { loadIckLog(); });
        return;
      }
      var say = function (txt) {
        var m = document.getElementById('ickActMsg');
        if (!m) {
          m = document.createElement('p');
          m.id = 'ickActMsg';
          m.className = 'note';
          lbox.appendChild(m);
        }
        m.textContent = txt;
      };
      if (det !== null) {
        var drow = $("ickDet" + det);
        if (drow) {
          drow.hidden = !drow.hidden;
          t.setAttribute("aria-expanded", drow.hidden ? "false" : "true");
          t.textContent = drow.hidden ? "详情" : "收起";
        }
        return;
      }
      if (fill) {
        var bi0 = $('ickBatch');
        var arr0 = (window.__ickOpen || []).slice(0, 20);
        if (bi0 && arr0.length) {
          bi0.value = arr0.map(function (p) { return location.origin + p; }).join(String.fromCharCode(10));
          bi0.focus();
        }
        say('已经把 ' + arr0.length + ' 条挂着的地址填进批量框（最多 20 条）：点「批量查」再核一遍，或去「立即提交」推一次。');
        return;
      }
      if (sm) {
        var bi = $('ickBatch');
        if (bi) {
          var u = location.origin + sm;
          var cur = String(bi.value || '').replace(/\s+$/, '');
          if (cur.indexOf(u) < 0) bi.value = cur ? cur + String.fromCharCode(10) + u : u;
          bi.focus();
        }
        say('已加到上面的批量框：点「批量查」可以一起看，或去「立即提交」推一次。');
        return;
      }
      if (push) {
        say('正在推 ' + push + ' …');
        api('/api/index-push', { method: 'POST', body: { password: pw, url: push } }).then(function (r) {
          say((r && r.ok ? '推成功：' : '推失败：') + ((r && r.note) || '') + (r && r.status ? '（HTTP ' + r.status + '，' + r.ms + 'ms）' : ''));
        }).catch(function () { say('推的时候网络断了，稍后再试。'); });
        return;
      }
      if (re) {
        say('正在重查 ' + re + ' …');
        api('/api/index-check', { method: 'POST', body: { password: pw, url: re } }).then(function () {
          say('已重查并写入记录（往上翻能看到新的那一条）。');
          loadIckLog();
        }).catch(function () { say('重查失败，稍后再试。'); });
      }
    });
  })();
  setTimeout(bindIckLog, 300);
  (function bindTwFade(){
    function paint(box){
      var max = box.scrollWidth - box.clientWidth;
      if (max <= 4 || box.scrollLeft >= max - 4) box.classList.add('at-end');
      else box.classList.remove('at-end');
    }
    function hook(){
      document.querySelectorAll('.ick-tw').forEach(function (box){
        if (box.__fadeHooked) return;
        box.__fadeHooked = 1;
        box.addEventListener('scroll', function(){ paint(box); }, { passive: true });
        paint(box);
      });
    }
    setInterval(hook, 1200);
    window.addEventListener('resize', hook);
  })();
  setTimeout(bindCron, 320);
  setTimeout(bindCronTok, 360);
  function cronNextPaint(cn) {
    var el = $('cronNext');
    if (!el) return;
    if (!cn) {
      el.textContent = '定时状态还没读到（等记录加载完，或点「最近查询记录」刷新一下）。';
      return;
    }
    var nx = cn.next ? new Date(cn.next) : null;
    var hh = nx ? ((nx.getUTCHours() + 8) % 24) : 0;
    var nxs = nx ? ((nx.getUTCMonth() + 1) + '/' + nx.getUTCDate() + ' ' + (hh < 10 ? '0' : '') + hh + ':00') : '—';
    var last = cn.last
      ? ('上次运行：' + agoText(cn.last.at) + ' · 查了 ' + cn.last.checked + ' 条' + (cn.last.bad ? '，' + cn.last.bad + ' 条有问题' : '，都能打开'))
      : '还没有跑过（配好 secret 后，明天 09:00 会出现第一条记录）';
    el.textContent = '下次自动运行：' + nxs + '（北京时间） · ' + last;
  }
  window.__cronNextPaint = cronNextPaint;
  function cronSnippetText() {
    var lines = [
      '# 仓库里已经有 .github/workflows/index-check.yml（每天北京 09:00 跑一次），你只需要配一个 secret：',
      '#   Settings → Secrets and variables → Actions → New repository secret',
      '#   名称 INDEX_CRON_TOKEN，值 = 后台「定时自查」里点「生成」得到的令牌',
      '# 下面这份是「想自己另写一个」时的参考（仓库里那份已经带了「没配 secret 就跳过」的保护）',
      'on:',
      '  schedule:',
      '    - cron: 0 1 * * *',
      '  workflow_dispatch:',
      'jobs:',
      '  index-check:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: 收录自查（结果写进后台记录）',
      '        run: |',
      '          curl -fsS __SITE__/api/index-cron?token=__TOKEN__',
      '# 仓库 Settings → Secrets 里加 INDEX_CRON_TOKEN，值和后台填的定时令牌一致',
    ];
    return lines.join(String.fromCharCode(10)).split('__SITE__').join(location.origin).split('__TOKEN__').join('$' + '{{ secrets.INDEX_CRON_TOKEN }}');
  }
  function cronTokAudit() {
    var el = $('seo-indexCronToken');
    var box = $('cronTokState');
    if (!el || !box) return;
    if (!el.value && window.__cronTokHash) {
      box.textContent = '已配置（哈希 ' + String(window.__cronTokHash).slice(0, 8) + '…）：Actions 里用当时保存的那串原文；忘了就重新生成一次。';
      box.className = 'note';
      return;
    }
    var v = String(el.value || '').trim();
    if (!v) {
      box.textContent = '还没配置：点「生成随机令牌」，再点「保存令牌」，然后把这串原文贴到仓库的 Actions Secret 里。';
      box.className = 'note cwarn';
      return;
    }
    if (v.length < 16) {
      box.textContent = '只有 ' + v.length + ' 位，太短了：建议用「生成随机令牌」（32 位）。';
      box.className = 'note cwarn';
      return;
    }
    if (!/^[A-Za-z0-9_-]+$/.test(v)) {
      box.textContent = '只能用字母、数字、下划线和短横线 —— 粘贴时别带空格或引号。';
      box.className = 'note cwarn';
      return;
    }
    box.textContent = '已填 ' + v.length + ' 位（结尾 ' + v.slice(-4) + '）：点「保存令牌」后，Actions 就能带着它来跑。';
    box.className = 'note';
  }
  function bindCronTok() {
    var el = $('seo-indexCronToken');
    if (el) el.addEventListener('input', cronTokAudit);
    var gen = $('cronTokGen');
    if (gen) {
      gen.addEventListener('click', function () {
        var buf = new Uint8Array(16);
        (window.crypto || window.msCrypto).getRandomValues(buf);
        var hex = "";
        for (var i = 0; i < buf.length; i++) hex += ("0" + buf[i].toString(16)).slice(-2);
        if (el) { el.value = hex; el.focus(); }
        cronTokAudit();
      });
    }
    var save = $('cronTokSave');
    if (save) save.addEventListener('click', function () { setTimeout(cronTokAudit, 600); });
    cronTokAudit();
  }
  function bindCron() {
    var snip = $('cronSnippet');
    if (snip && !snip.textContent) snip.textContent = cronSnippetText();
    loadIckLog();
    var copy = $('cronCopy');
    if (copy) {
      copy.addEventListener('click', function () {
        var txt = cronSnippetText();
        var done = function () {
          var m = $('cronMsg');
          if (m) m.textContent = '已复制。粘到 .github/workflows/ 里就能每天自动跑。';
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(txt).then(done, done);
        } else {
          done();
        }
      });
    }
    var run = $('cronRun');
    if (run) {
      run.addEventListener('click', function () {
        var m = $('cronMsg');
        if (m) m.textContent = '正在跑（最多查 10 条）…';
        api('/api/index-cron', { method: 'POST', body: { password: pw } }).then(function (r) {
          if (!r || !r.ok) {
            if (m) m.textContent = '没跑成：' + ((r && r.error) || 'network');
            return;
          }
          var bad = 0;
          (r.items || []).forEach(function (x) { if (x.error || x.status >= 400) bad++; });
          if (m) m.textContent = '跑了 ' + r.checked + ' 条，其中 ' + bad + ' 条有问题；记录已经写进去了。';
          loadIckLog();
        }).catch(function () {
          if (m) m.textContent = '没跑成：network error。';
        });
      });
    }
  }
  function ickTime(t) {
    try { return new Date(t).toLocaleString(); } catch (e) { return t || ''; }
  }
  function ickIsBad(it) {
    if (!it) return false;
    return !!it.error || it.status !== 200 || it.noindex === true || it.canonicalSelf === false || it.inSitemap === false;
  }
  function ickBadPaths(rows) {
    return (rows || []).filter(ickIsBad).map(function (it) { return it.path; });
  }
  // 只看有问题的（200 + 未被 noindex + canonical 自指 + 在 sitemap 里，四条全过才算没问题）
  function paintIckTable(rows) {
    var out = $('ickTable');
    if (!out) return;
    var cb = $('ickOnlyBad');
    var onlyBad = !!(cb && cb.checked);
    var show = onlyBad ? (rows || []).filter(ickIsBad) : (rows || []);
    var old = out.querySelector('.ick-tw');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var emptyOld = out.querySelector('.ick-empty');
    if (emptyOld && emptyOld.parentNode) emptyOld.parentNode.removeChild(emptyOld);
    var wrap = document.createElement("div");
    wrap.className = "ick-tw";
    var table = document.createElement("table");
    var thead = document.createElement("thead");
    var hr = document.createElement("tr");
    ["地址", "HTTP", "robots", "canon.", "sitemap", "提交"].forEach(function (h) {
      var th = document.createElement("th");
      th.textContent = h;
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);
    var tb = document.createElement("tbody");
    show.forEach(function (it) {
      var tr = document.createElement("tr");
      var cells = [
        [it.error ? it.url + '（' + it.error + '）' : it.path, 'path'],
        [it.error ? '—' : (it.status || '打不开'), !it.error && it.status === 200 ? 'good' : 'bad'],
        [it.error ? '—' : (it.noindex ? 'noindex' : (it.robotsMeta || '默认')), !it.error && it.noindex ? 'bad' : ''],
        [it.error ? '—' : (it.canonicalSelf === true ? '自指' : it.canonicalSelf === false ? '→别处' : '没写'), !it.error && it.canonicalSelf === false ? 'bad' : ''],
        [it.error ? '—' : (it.inSitemap === true ? '在' : it.inSitemap === false ? '不在' : '读不到'), !it.error && it.inSitemap === false ? 'bad' : (!it.error && it.inSitemap === null ? 'dim' : '')],
        [it.error ? '—' : (it.inLastSubmit ? '推过' : '没推过'), it.error ? 'dim' : (it.inLastSubmit ? 'good' : 'dim')]
      ];
      cells.forEach(function (c) {
        var td = document.createElement("td");
        td.textContent = c[0];
        if (c[1]) td.className = c[1];
        tr.appendChild(td);
      });
      tb.appendChild(tr);
    });
    table.appendChild(tb);
    wrap.appendChild(table);
    out.appendChild(wrap);
    if (!show.length) {
      var tip = document.createElement("p");
      tip.className = "note ick-empty";
      tip.textContent = onlyBad ? "这批地址里没有有问题的（HTTP、robots、canonical、sitemap 都过关）。" : "没有记录。";
      out.appendChild(tip);
    }
  }
  // 工具条：只看有问题的 + 把有问题的填进批量框
  function ickTableTools(rows) {
    var bad = ickBadPaths(rows);
    var bar = document.createElement("div");
    bar.className = "ick-actions";
    var lab = document.createElement("label");
    lab.className = "ick-only";
    var cb = document.createElement("input");
    cb.type = "checkbox";
    cb.id = "ickOnlyBad";
    cb.onchange = function () { paintIckTable(rows); };
    lab.appendChild(cb);
    lab.appendChild(document.createTextNode(" 只看有问题的（" + bad.length + "）"));
    var fill = document.createElement("button");
    fill.type = "button";
    fill.className = "btn ghost";
    fill.id = "ickFillBad";
    fill.textContent = "把 " + bad.length + " 条有问题的填进批量框";
    fill.disabled = !bad.length;
    fill.onclick = function () {
      var box = $('ickBatch');
      if (!box) return;
      box.value = bad.join(String.fromCharCode(10));
      box.focus();
      var m = document.getElementById("ickBadMsg");
      if (m) m.textContent = "已把 " + bad.length + " 条有问题的填进上面的批量框。";
    };
    bar.appendChild(lab);
    bar.appendChild(fill);
    var msg = document.createElement("span");
    msg.id = "ickBadMsg";
    msg.className = "ick-badmsg";
    msg.setAttribute("aria-live", "polite");
    bar.appendChild(msg);
    return bar;
  }
  function ickBatchRun() {
    var box = $('ickBatch');
    var btn = $('ickBatchRun');
    var out = $('ickTable');
    if (!box || !btn || !out) return;
    var urls = box.value.split(String.fromCharCode(10)).map(function (v) { return v.trim(); }).filter(Boolean);
    out.innerHTML = '';
    if (!urls.length) {
      var tip = document.createElement('p');
      tip.className = 'note';
      tip.textContent = '先贴几条地址（一行一条）。';
      out.appendChild(tip);
      return;
    }
    btn.disabled = true;
    var busy = document.createElement('p');
    busy.className = 'note';
    busy.textContent = '正在查 ' + urls.length + ' 条…';
    out.appendChild(busy);
    api('/api/index-check', { method: 'POST', body: { password: pw, urls: urls } }).then(function (r) {
      btn.disabled = false;
      out.innerHTML = '';
      if (!r.ok) {
        var e = document.createElement('p');
        e.className = 'note tr-bad';
        e.textContent = r.error || '查询失败';
        out.appendChild(e);
        return;
      }
      var sm = r.summary || {};
      var sum = document.createElement('p');
      sum.className = 'ick-sum';
      sum.textContent = '共 ' + r.total + ' 条：可访问 ' + (sm.okStatus || 0) + ' · noindex ' + (sm.noindex || 0) + ' · canonical 不自指 ' + (sm.notSelf || 0) + ' · 不在 sitemap ' + (sm.notInSitemap || 0) + ' · sitemap 读不到 ' + (sm.unknownSitemap || 0) + ' · 上次推过 ' + (sm.inLast || 0) + (sm.errors ? ' · 查不了 ' + sm.errors : '');
      out.appendChild(sum);
      out.appendChild(ickTableTools(r.items || []));
      paintIckTable(r.items || []);
    });
  }
  if ($('ickBatchRun')) $('ickBatchRun').onclick = ickBatchRun;
  async function ickFillSitemap() {
    var box = $('ickBatch');
    var out = $('ickTable');
    if (!box) return;
    try {
      var r = await api('/api/index-check', { method: 'POST', body: { password: pw } });
      if (!r.ok) { ickSay(r.error || '没取到 sitemap', 'tr-bad'); return; }
      var all = Array.isArray(r.sitemapUrls) ? r.sitemapUrls : [];
      if (!all.length) { ickSay('sitemap 里还没有地址（可能刚部署、还没生成）', 'tr-bad'); return; }
      var paths = [];
      all.forEach(function (u) {
        var p = u;
        try { var x = new URL(u); p = x.pathname + (x.search || ''); } catch (e) {}
        if (paths.indexOf(p) < 0) paths.push(p);
      });
      box.value = paths.slice(0, 20).join(String.fromCharCode(10));
      if (out) {
        out.innerHTML = '';
        var p0 = document.createElement('p');
        p0.className = 'ick-sum';
        p0.textContent = '已填入 ' + Math.min(paths.length, 20) + ' 条（sitemap 共 ' + all.length + ' 条，批量上限 20 条）：点「批量查一下」开始。';
        out.appendChild(p0);
      }
    } catch (e) { ickSay('没取到 sitemap：' + e.message, 'tr-bad'); }
  }
  if ($('ickFillSitemap')) $('ickFillSitemap').onclick = ickFillSitemap;
  function ickRun() {
    var inp = $('ickUrl');
    var btn = $('ickRun');
    var out = $('ickOut');
    if (!inp || !btn || !out) return;
    function say(t, c) {
      if (!out) return;
      out.innerHTML = '';
      var p = document.createElement('p');
      p.className = 'note ' + (c || '');
      p.textContent = t;
      out.appendChild(p);
    }
    var v = inp.value.trim();
    btn.disabled = true;
    say('正在查…');
    api('/api/index-check', { method: 'POST', body: { password: pw, url: v } }).then(function (r) {
      btn.disabled = false;
      if (!r.ok) { say(r.error || '查询失败', 'tr-bad'); return; }
      out.innerHTML = '';
      var list = document.createElement('div');
      list.className = 'ick-list';
      list.appendChild(ickRow('地址', r.url));
      list.appendChild(ickRow('HTTP 状态', r.status ? String(r.status) : '打不开（可能刚部署、还没生效）', r.status === 200 ? 'good' : 'bad'));
      list.appendChild(ickRow('robots', r.robotsMeta || (r.xRobots ? '没有 meta，但有 X-Robots-Tag' : '没写（默认允许收录）'), r.noindex ? 'bad' : ''));
      if (r.xRobots) list.appendChild(ickRow('X-Robots-Tag', r.xRobots, /noindex/i.test(r.xRobots) ? 'bad' : ''));
      list.appendChild(ickRow('canonical', r.canonical ? (r.canonicalSelf ? '指向自己（正确）' : '指向 ' + r.canonical + '（不是自己，收录会跑到那个地址）') : '没写', r.canonical ? (r.canonicalSelf ? 'good' : 'bad') : 'bad'));
      list.appendChild(ickRow('在 sitemap 里', r.inSitemap === null ? '读不到 sitemap（可能刚部署、或被缓存/拦截）—— 这一项不能当成「没被收录」' : (r.inSitemap ? '在（共 ' + r.sitemapCount + ' 条）' : '不在（共 ' + r.sitemapCount + ' 条）'), r.inSitemap === null ? '' : (r.inSitemap ? 'good' : 'bad')));
      list.appendChild(ickRow('上次提交含它', r.inLastSubmit ? '推过 · ' + ickTime(r.lastAt) : '没推过' + (r.lastAt ? '（上次提交 ' + ickTime(r.lastAt) + '）' : '（还没有提交记录）'), r.inLastSubmit ? 'good' : ''));
      list.appendChild(ickRow('这批地址', (r.batchCount || 0) + ' 条 · 指纹 ' + (r.sigNow || '—') + (r.sigLast ? '（上次 ' + r.sigLast + '）' : ''), r.sigSame === true ? 'bad' : ''));
      out.appendChild(list);
      if (r.why) {
        var wp = document.createElement('p');
        wp.className = 'note ick-why';
        wp.textContent = r.why;
        out.appendChild(wp);
      }
      var links = document.createElement('div');
      links.className = 'ick-links';
      [['Bing 收录（site: 查询）', r.bing], ['百度收录（site: 查询）', r.baidu], ['Bing 站长工具', r.bingTools], ['百度搜索资源平台', r.baiduTools]].forEach(function (pair) {
        var a = document.createElement('a');
        a.href = pair[1];
        a.target = '_blank';
        a.rel = 'noopener';
        a.textContent = pair[0];
        links.appendChild(a);
      });
      out.appendChild(links);
      var tip = document.createElement('p');
      tip.className = 'hint';
      tip.textContent = '「推过了」不等于「收录了」：平台记录 24–72 小时后才出现，Bing 还要先验证站点。';
      out.appendChild(tip);
    });
  }
  function loadSubmit() {
    var box = $('subStatus');
    if (!box) return;
    if (subTimer) { clearInterval(subTimer); subTimer = null; }
    api('/api/submit').then(function (r) {
      if (!r.ok || !r.status) {
        box.innerHTML = '<p class="empty">' + navEsc(trErr(r.error || '读取失败')) + '</p>';
        return;
      }
      var s = r.status;
      var last = s.lastRun;
      box.innerHTML =
        '<div class="sgroup"><b class="sgh">凭据</b>' +
        subLine('IndexNow key', '<code>' + navEsc(s.indexNowKey) + '</code>　key 文件：<code>' + navEsc(s.keyFile) + '</code>', true) +
        subLine('百度推送', s.baiduToken ? '已配置准入密钥（来源：' + navEsc(s.baiduTokenSource || 'env') + '），可以主动推' : '没填准入密钥，点提交时会跳过百度', !!s.baiduToken) +
        subLine('Workers AI 今日', s.aiUsage ? (s.aiUsage.used + ' / ' + (s.aiUsage.unlimited ? '不限制' : s.aiUsage.cap) + ' 次' + (s.aiUsage.capSource === 'admin' ? '（上限来自后台）' : '')) : '—', true) +
        '</div><div class="sgroup"><b class="sgh">站点</b>' +
        subLine('站点地图', '<a href="' + navEsc(s.sitemap) + '" target="_blank" rel="noopener">' + navEsc(s.sitemap) + '</a>', true) +
        subLine('大模型说明', '<a href="' + navEsc(s.llms) + '" target="_blank" rel="noopener">' + navEsc(s.llms) + '</a>（llms.txt，抓到就是最新榜单）', true) +
        subLine('key 文件自检', s.keyFileOk ? '能访问　' + navEsc(s.keyFileNote || '') : '打不开：' + navEsc(s.keyFileNote || '未知原因') + '（多半是 Worker 未部署到最新版）', !!s.keyFileOk) +
        subLine('key 文件内容', s.keyFileMatch ? '与后台填的 key 一致（IndexNow 会来读这个文件校验）' : '和后台填的 key 不一致，Bing 会拒（422）', !!s.keyFileMatch) +
        '</div><div class="sgroup"><b class="sgh">记录</b>' +
        subLine('这次会推送', (s.urlCount ? (s.urlCount + ' 条（含首页、/articles 与前 100 篇文章）') : '—') + (s.urlSample && s.urlSample.length ? '<br><span class="muted">' + s.urlSample.slice(0, 3).map(function (u) { return navEsc(u); }).join('<br>') + '</span>' : ''), !!s.urlCount) +
        subLine('冷却状态', (s.cooldown && s.cooldown.seconds > 0) ? '还要等 ' + s.cooldown.seconds + ' 秒才能再推（防 IndexNow 429）' : '可以提交', !(s.cooldown && s.cooldown.seconds > 0)) +
        subLine('最近一次提交', last ? ((last.at ? new Date(last.at).toLocaleString() : '时间未知（旧记录）') + '　' + ((last.results && last.results.indexNow && last.results.indexNow.ok) ? 'IndexNow 成功' : 'IndexNow 未成功')) : '还没提交过', !!last) +
        '</div>';
      var cool = (s.cooldown && s.cooldown.seconds) ? s.cooldown.seconds : 0;
      (function () {
        var wrap = $('subStatus');
        if (!wrap) return;
        var el = $('subCool');
        if (!el) { el = document.createElement('div'); el.id = 'subCool'; wrap.appendChild(el); }
        var left = cool;
        var tick = function () {
          el.innerHTML = left > 0
            ? '<p class="note">冷却中：还要等 <b>' + left + '</b> 秒才能再推（防 IndexNow 429）</p>'
            : '<p class="note">现在可以提交</p>';
          if (left <= 0) { if (subTimer) { clearInterval(subTimer); subTimer = null; } return; }
          left -= 1;
        };
        tick();
        if (cool > 0) subTimer = setInterval(tick, 1000);
      })();
      // 「上次提交」单独放一个可折叠块：以前它写在 #subOut 里，
      // 结果刚提交完 loadSubmit() 一刷新就把「本次结果 + 接下来 + 诊断」整块盖掉（真 bug）。
      var outBox = $('subOut');
      var lastBox = $('subLast');
      if (!lastBox && outBox && outBox.parentNode) {
        lastBox = document.createElement('div');
        lastBox.id = 'subLast';
        outBox.parentNode.insertBefore(lastBox, outBox.nextSibling);
      }
      var res = (last && last.results) ? last.results : null;
      if (lastBox && res) {
        lastBox.innerHTML = '<details class="last-sub"><summary>上次提交的结果（' + new Date(last.at || Date.now()).toLocaleString() + '）</summary>' +
          subBox('上次 IndexNow', res.indexNow) + subBox('上次百度', res.baidu) + '</details>';
      } else if (lastBox && last) {
        lastBox.innerHTML = '<p class="note">上次提交（' + new Date(last.at || Date.now()).toLocaleString() + '）是旧记录，没有保存原始返回。</p>';
      }
    });
  }
  $('subReload').addEventListener('click', function () {
    $('subStatus').innerHTML = '<p class="empty">读取中…</p>';
    loadSubmit();
  });
  var subAction = 'all';
  var subTimer = null;
  function runSubmit(action, isTest) {
    subAction = action || 'all';
    var btn = $('subRun');
    var out = $('subOut');
    btn.disabled = true;
    btn.textContent = '提交中…';
    out.innerHTML = '<p class="note">正在提交…</p>';
    var forceEl = $('subForce');
    api('/api/submit', { method: 'POST', body: { password: pw, action: subAction, test: !!isTest, force: !!(forceEl && forceEl.checked) } }).then(function (r) {
      btn.disabled = false;
      btn.textContent = '全部提交';
      if (!r.ok) {
        out.innerHTML = '<div class="tr-box tr-bad">' + navEsc(trErr(r.error || '提交失败')) +
          (r.wait ? '<br>还剩 ' + r.wait + ' 秒。' : '') + '</div>';
        return;
      }
      var res = r.results || {};
      out.innerHTML = subHead(r) + subBox('IndexNow（Bing / Yandex / Naver）', res.indexNow, 'indexnow') + subBox('百度普通收录', res.baidu, 'baidu') + subNext()
        + (r.root ? '<p class="note">站点地址：<code>' + navEsc(r.root) + '</code>（必须与百度验证、key 文件同域）</p>' : '');

      toast('提交完成', true);
      loadSubmit();
    });
  }
  // 给门禁/排查用：把一份「提交结果」直接渲染出来，不真的发请求
  window.__ickLogPaint = ickLogPaint;
window.__subRender = function (r) {
    var out = $('subOut');
    if (!out) return false;
    var res = (r && r.results) || {};
    out.innerHTML = subHead(r || {}) + subBox('IndexNow（Bing / Yandex / Naver）', res.indexNow, 'indexnow') + subBox('百度普通收录', res.baidu, 'baidu') + subNext();
    return true;
  };
  $('subRun').addEventListener('click', function () { runSubmit('all'); });
  if ($('subTest')) $('subTest').addEventListener('click', function () { runSubmit('all', true); });
  $('subRunIN').addEventListener('click', function () { runSubmit('indexnow'); });
  var subOutEl = $('subOut');
  if (subOutEl) {
    subOutEl.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-subretry]') : null;
      if (!b) return;
      var act = b.getAttribute('data-subretry') === 'baidu' ? 'baidu' : 'indexnow';
      runSubmit(act);
    });
  }
  $('subRunBD').addEventListener('click', function () { runSubmit('baidu'); });

  // ---------- 分段 tab（SEO/GEO、广告位）----------
  document.addEventListener('click', function (e) {
    var t = e.target.closest ? e.target.closest('[data-go]') : null;
    if (t) { enterTab(t.getAttribute('data-go')); return; }
    var a = e.target.closest ? e.target.closest('[data-adsec]') : null;
    if (a) {
      var pane = document.getElementById('pane-ad');
      pane.setAttribute('data-sec', a.getAttribute('data-adsec'));
      Array.prototype.forEach.call(document.querySelectorAll('[data-adsec]'), function (b) {
        b.classList.toggle('is-on', b === a);
      });
    }
  });
  function enterTab(name) {
    if (!name) return;
    go(name);
    Array.prototype.forEach.call(document.querySelectorAll('[data-group="seogeo"] [data-go]'), function (b) {
      b.classList.toggle('is-on', b.getAttribute('data-go') === name);
    });
    if (history.replaceState) history.replaceState(null, '', '#' + name);
  }
  document.addEventListener('click', function (e) {
    var c = e.target.closest ? e.target.closest('[data-copy]') : null;
    if (!c) return;
    var el = document.getElementById(c.getAttribute('data-copy'));
    if (!el) return;
    el.select();
    try {
      document.execCommand('copy');
      toast('已复制');
    } catch (err) {
      toast('复制失败，请手动选');
    }
  });
  // ---------- 问答（GEO）----------
  var qaState = { intro: '', items: [] };
  function qesc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function qaRow(it, i) {
    return '<div class="qa-row" data-i="' + i + '">' +
      '<div class="qa-top"><input class="qa-q" maxlength="200" placeholder="问题，例如：这个榜单的数据多久更新一次？" value="' + qesc(it.q) + '">' +
      '<input class="qa-tag" maxlength="20" placeholder="标签" value="' + qesc(it.tag) + '">' +
      '<button type="button" class="ghost small" data-qaup="' + i + '" title="上移"' + (i === 0 ? ' disabled' : '') + '>↑</button>' +
      '<button type="button" class="ghost small" data-qadn="' + i + '" title="下移"' + (i === qaState.items.length - 1 ? ' disabled' : '') + '>↓</button>' +
      '<button type="button" class="ghost" data-qadel="' + i + '">删除</button></div>' +
      '<textarea class="qa-a" maxlength="4000" placeholder="答案（支持 Markdown）">' + qesc(it.a) + '</textarea>' +
      '</div>';
  }
  function bindQaActions() {
    var box = $('qaList');
    if (box && !box.__qaclear) {
      box.__qaclear = true;
      box.addEventListener('click', function (ev) {
        var btn = ev.target.closest('[data-qaclear]');
        if (!btn) return;
        var f = $('qaFilter'), t = $('qaTagFilter');
        if (f) f.value = '';
        if (t) t.value = '';
        renderQa();
      });
    }
    var box = $('qaList');
    if (!box || box.dataset.bound === '1') return;
    box.dataset.bound = '1';
    box.addEventListener('input', function (ev) {
      if (ev.target && ev.target.closest && ev.target.closest('.qa-q,.qa-a,.qa-tag')) qaValidate();
    });
    box.addEventListener('click', function (e) {
      // 删除只走下面的「先确认再删」那一条路径：这里曾经也直接 splice 一次，
      // 于是「点删除 + 确认」会连删两条，且取消确认时东西已经没了。
      var up = e.target.closest('[data-qaup]'), dn = e.target.closest('[data-qadn]');
      if (up) {
        readQaForm();
        var i = +up.getAttribute('data-qaup');
        if (i > 0) { var t = qaState.items[i - 1]; qaState.items[i - 1] = qaState.items[i]; qaState.items[i] = t; renderQa(); }
      } else if (dn) {
        readQaForm();
        var j = +dn.getAttribute('data-qadn');
        if (j < qaState.items.length - 1) { var u = qaState.items[j + 1]; qaState.items[j + 1] = qaState.items[j]; qaState.items[j] = u; renderQa(); }
      }
    });
    var f = $('qaFilter');
    if (f && f.dataset.bound !== '1') { f.dataset.bound = '1'; imeBind(f, renderQa); }
    var tf = $('qaTagFilter');
    if (tf && tf.dataset.bound !== '1') { tf.dataset.bound = '1'; tf.addEventListener('change', renderQa); }
  }
  function fillQaTags() {
    var sel = $('qaTagFilter');
    if (!sel) return;
    var tags = {};
    (qaState.items || []).forEach(function (it) { var t = String((it && it.tag) || '').trim(); if (t) tags[t] = 1; });
    var arr = Object.keys(tags).sort();
    var want = ['|'].concat(arr).join('|');
    var has = ['|'].concat(Array.prototype.map.call(sel.options, function (o) { return o.value; }).filter(function (v) { return v !== ''; })).join('|');
    if (has !== want) {
      sel.innerHTML = '<option value="">全部标签</option>' + arr.map(function (t) { return '<option value="' + qesc(t) + '">' + qesc(t) + '</option>'; }).join('');
    }
    if (arr.indexOf(sel.value) < 0) sel.value = '';
  }
  function qaErrPaint(n) {
    var sum = $('qaErrSum');
    if (sum) {
      sum.textContent = n ? (n + ' 条有问题，先修掉再保存') : '';
    }
    var pane = $('pane-qa');
    var btn = pane ? pane.querySelector('[data-save="qa"]') : null;
    if (btn) {
      btn.disabled = n > 0;
      btn.title = n > 0 ? '先修掉标红的问答再保存' : '';
    }
  }
  function qaValidate() {
    var box = $('qaList');
    if (!box) return 0;
    var bad = 0;
    Array.prototype.forEach.call(box.querySelectorAll('.qa-row'), function (row) {
      var qEl = row.querySelector('.qa-q');
      var aEl = row.querySelector('.qa-a');
      var q = qEl ? qEl.value.trim() : '';
      var a = aEl ? aEl.value.trim() : '';
      var msg = '';
      if (!q) msg = '问题不能为空';
      else if (q.length < 4) msg = '问题太短（至少 4 个字）';
      else if (!a) msg = '答案不能为空';
      else if (a.length < 5) msg = '答案太短（至少 5 个字）';
      var old = row.querySelector('.qa-errt');
      if (old) old.parentNode.removeChild(old);
      row.classList.toggle('bad', !!msg);
      if (msg) {
        bad++;
        var p = document.createElement('div');
        p.className = 'qa-errt';
        p.textContent = msg;
        row.appendChild(p);
      }
    });
    qaErrPaint(bad);
    return bad;
  }
  window.__qaValidate = qaValidate;
  function renderQa() {
    bindQaActions();
    var box = $('qaList');
    if (!box) return;
    fillQaTags();
    var qInp = $('qaFilter'), tagSel = $('qaTagFilter');
    var q = String((qInp && qInp.value) || '').trim().toLowerCase();
    var tag = String((tagSel && tagSel.value) || '');
    var rows = [];
    if (!qaState.items.length) {
      box.innerHTML = '<div class="empty">还没有问答。点右上角「＋ 新问题」开始。</div>';
    } else {
      qaState.items.forEach(function (it, i) {
        if (tag && String((it && it.tag) || '').trim() !== tag) return;
        if (q) {
          var hay = (String((it && it.q) || '') + ' ' + String((it && it.a) || '') + ' ' + String((it && it.tag) || '')).toLowerCase();
          if (hay.indexOf(q) < 0) return;
        }
        rows.push(qaRow(it, i));
      });
      if (rows.length) {
        box.innerHTML = rows.join('');
      } else {
        var why = [];
        if (q) why.push('关键词「' + q.replace(/[<>&"]/g, '') + '」');
        if (tag) why.push('标签「' + String(tag).replace(/[<>&"]/g, '') + '」');
        box.innerHTML = '<div class="empty">没有匹配的问答' + (why.length ? '（筛了 ' + why.join(' · ') + '）' : '') + '。<button class="linkbtn" type="button" data-qaclear>清空筛选</button></div>';
      }
    }
    var m = $('qaMsg');
    if (m) m.textContent = (q || tag)
      ? ('显示 ' + rows.length + ' / 共 ' + qaState.items.length + ' 条')
      : ('共 ' + qaState.items.length + ' 条');
    requestAnimationFrame(qaValidate);
  }
  function readQaForm() {
    var items = [];
    Array.prototype.forEach.call(document.querySelectorAll('#qaList .qa-row'), function (row) {
      var q = row.querySelector('.qa-q').value.trim();
      var a = row.querySelector('.qa-a').value.trim();
      var tag = row.querySelector('.qa-tag').value.trim();
      if (q && a) items.push({ q: q, a: a, tag: tag });
    });
    return { intro: $('qa-intro').value, items: items };
  }
  function loadQa() {
    api('/api/qa').then(function (r) {
      if (!r.ok) { toast(r.error || '读不到问答'); return; }
      qaState = { intro: (r.qa && r.qa.intro) || '', items: (r.qa && r.qa.items) || [] };
      if ($('qa-intro')) $('qa-intro').value = qaState.intro;
      renderQa();
    });
  }
  if ($('qaNew')) {
    $('qaNew').addEventListener('click', function () {
      qaState = readQaForm();
      if (qaState.items.length >= 200) { toast('最多 200 条'); return; }
      qaState.items.push({ q: '', a: '', tag: '' });
      renderQa();
      var rows = document.querySelectorAll('#qaList .qa-row');
      var last = rows[rows.length - 1];
      if (last) last.querySelector('.qa-q').focus();
    });
  }
  var undoFn = null, undoTimer = 0, undoBar = null;
  function undoPaint() {
    if (undoBar) return undoBar;
    undoBar = document.createElement("div");
    undoBar.id = "undoBar";
    undoBar.setAttribute("role", "status");
    undoBar.setAttribute("aria-live", "polite");
    undoBar.style.cssText = "position:fixed;left:50%;transform:translateX(-50%);bottom:18px;z-index:80;display:none;gap:10px;align-items:center;background:#111827;color:#f9fafb;padding:10px 14px;border-radius:12px;box-shadow:0 8px 24px rgba(0,0,0,.25);font-size:13px;max-width:min(560px,calc(100vw - 32px))";
    var sp = document.createElement("span");
    sp.id = "undoText";
    sp.style.cssText = "flex:1 1 auto;min-width:0";
    var go = document.createElement("button");
    go.type = "button";
    go.id = "undoGo";
    go.className = "btn small";
    go.textContent = "撤销";
    go.style.cssText = "flex:0 0 auto;min-height:32px";
    var x = document.createElement("button");
    x.type = "button";
    x.id = "undoX";
    x.className = "ghost small";
    x.setAttribute("aria-label", "关闭");
    x.textContent = "×";
    x.style.cssText = "flex:0 0 auto;min-height:32px";
    undoBar.appendChild(sp);
    undoBar.appendChild(go);
    undoBar.appendChild(x);
    document.body.appendChild(undoBar);
    go.addEventListener("click", function () {
      var f = undoFn;
      undoHide();
      if (f) f();
    });
    x.addEventListener("click", undoHide);
    return undoBar;
  }
  function undoHide() {
    undoFn = null;
    clearTimeout(undoTimer);
    if (undoBar) undoBar.style.display = "none";
    if (window.__undo) window.__undo.shown = false;
  }
  function offerUndo(text, fn) {
    var bar = undoPaint();
    undoFn = fn;
    bar.querySelector("#undoText").textContent = text;
    bar.style.display = "flex";
    clearTimeout(undoTimer);
    undoTimer = setTimeout(undoHide, 8000);
    window.__undo = { shown: true, text: text, has: !!fn };
  }
  window.__undoHide = undoHide;
  if ($('qaList')) {
    $('qaList').addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-qadel]') : null;
      if (!b) return;
      var qi = Number(b.getAttribute('data-qadel'));
      var qq = (qaState.items[qi] && qaState.items[qi].q) || '';
      askConfirm('删除这条问答？', '会从列表里移除「' + qq.slice(0, 20) + '」。注意：还要点「保存问答」才真正生效，保存前可以先把文字复制走。', function () {
        qaState = readQaForm();
        var qItem = qaState.items[qi];
        qaState.items.splice(qi, 1);
        renderQa();
        paintDelMsg('#pane-qa [data-save="qa"]', '已从列表移除 1 条 · 点「保存问答」才生效', false);
        if (qItem) {
          offerUndo('已删除问答「' + String(qItem.q || "").slice(0, 18) + '」', function () {
            qaState.items.splice(qi, 0, qItem);
            renderQa();
            paintDelMsg('#pane-qa [data-save="qa"]', '已撤销删除：那条问答回到原来的位置（仍要点「保存问答」才生效）', false);
          });
        }
        return Promise.resolve({ ok: true });
      });
    });
  }
  (function bindCmdk() {
    var d = $('cmdk'), inp = $('ckInput'), list = $('ckList');
    if (!d || !inp || !list) return;
    inp.addEventListener('input', function () { ckIndex = 0; paintCmdk(this.value.trim()); });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); ckIndex = Math.min(ckIndex + 1, ckItems.length - 1); paintCmdk(this.value.trim()); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); ckIndex = Math.max(ckIndex - 1, 0); paintCmdk(this.value.trim()); }
      else if (e.key === 'Enter') { e.preventDefault(); var t = ckItems[ckIndex]; if (t) { closeCmdk(); go(t); } }
    });
    list.addEventListener('click', function (e) {
      var it = e.target.closest('[data-ck]');
      if (!it) return;
      closeCmdk();
      go(it.getAttribute('data-ck'));
    });
    d.addEventListener('click', function (e) { if (e.target === d) closeCmdk(); });
    document.addEventListener('keydown', function (e) {
      var tag = (e.target && e.target.tagName) || '';
      var typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable);
      if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); ckOpen ? closeCmdk() : openCmdk(); return; }
      if (e.key === '/' && !typing) { e.preventDefault(); openCmdk(); return; }
      if (e.key === 'Escape' && ckOpen) closeCmdk();
    });
    if ($('cmdkFab')) $('cmdkFab').addEventListener('click', openCmdk);
  /* 手机上侧栏是横向滚动条：x-start / x-end 控制两端渐隐，右侧按钮可直达末尾 */
  (function () {
    var side = document.querySelector('.side');
    if (!side) return;
    var jump = $('sideEnd');
    function paintSide() {
      var max = side.scrollWidth - side.clientWidth;
      side.classList.toggle('x-start', side.scrollLeft > 4);
      side.classList.toggle('x-end', max <= 4 || side.scrollLeft >= max - 4);
      side.classList.toggle('end-reached', max <= 4 || side.scrollLeft >= max - 4);
      if (jump) jump.setAttribute('aria-label', max <= 4 || side.scrollLeft >= max - 4 ? '当前已是导航末尾' : '滚动到导航末尾');
    }
    if (jump) jump.addEventListener('click', function () {
      side.scrollTo({ left: side.scrollWidth, behavior: 'smooth' });
      setTimeout(paintSide, 260);
    });
    side.addEventListener('scroll', paintSide, { passive: true });
    window.addEventListener('resize', paintSide);
    window.addEventListener('load', paintSide);
    setTimeout(paintSide, 80);
    window.__paintSide = paintSide;
  })();
  })();

  function openAdPrev(id) {
    var box = document.querySelector('[data-ad-slot="' + id + '"][data-ad-field="html"]');
    var dlg = $('adPrevDlg');
    var body = $('adPrevBody');
    if (!dlg || !body) return;
    var html = box ? String(box.value || '').trim() : '';
    if (!html) { toast('这段广告位还没填内容', false); return; }
    body.innerHTML = html.replace(/<script/gi, '&lt;script');
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('[data-adprev]') : null;
    if (b) { e.preventDefault(); openAdPrev(b.getAttribute('data-adprev')); }
  });
  var adPrevX = $('adPrevX');
  if (adPrevX) adPrevX.addEventListener('click', function () { var d = $('adPrevDlg'); if (d) d.close(); });
  // ---- 启动 ----
  var saved = sessionStorage.getItem(PW_KEY);
  if (saved) {
    pw = saved;
    enter();
  } else {
    $('gate').hidden = false;
  }
})();
</script>
</body>
</html>
`;


