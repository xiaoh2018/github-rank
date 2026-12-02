/* Shared local library for repos, articles and navigation tools. */
(function () {
  'use strict';
  var KEY = 'ghrank:library:v4';
  var NAV_FAV = 'ghrank:nav-favs';
  var NAV_RECENT = 'ghrank:nav-recent';

  function parse(raw, fallback) {
    try { return JSON.parse(raw) ?? fallback; } catch (e) { return fallback; }
  }
  function read(key, fallback) {
    try { return parse(localStorage.getItem(key), fallback); } catch (e) { return fallback; }
  }
  function write(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; }
  }
  function strings(value, max) {
    return (Array.isArray(value) ? value : []).filter(function (x) {
      return typeof x === 'string' && x.trim();
    }).map(function (x) { return x.trim(); }).slice(0, max || 9999);
  }
  function defaults() {
    return { v: 4, t: Date.now(), articles: [], reading: {}, navigation: { tools: [], recent: [] } };
  }
  function readLibrary() {
    var raw = read(KEY, null);
    var data = defaults();
    if (raw && typeof raw === 'object') {
      data.t = Number(raw.t) || Date.now();
      data.articles = Array.isArray(raw.articles) ? raw.articles : [];
      data.reading = raw.reading && typeof raw.reading === 'object' ? raw.reading : {};
      data.navigation = raw.navigation && typeof raw.navigation === 'object' ? raw.navigation : {};
    }
    var legacyRecent = strings(read(NAV_RECENT, []), 12);
    data.navigation.tools = strings(data.navigation.tools, 24);
    data.navigation.recent = strings(data.navigation.recent, 12);
    var legacyTools = strings(read(NAV_FAV, []), 24);
    // 兼容键是各模块与旧页面共同写入的当前状态；资料库只作缺失时的镜像。
    // 反过来优先资料库会把刚写入的兼容键覆盖掉，表现为清空后又出现、上限不生效。
    if (legacyTools.length || !data.navigation.tools.length) data.navigation.tools = legacyTools;
    if (legacyRecent.length || !data.navigation.recent.length) data.navigation.recent = legacyRecent;
    return data;
  }
  function writeLibrary(data) {
    var next = data && typeof data === 'object' ? data : defaults();
    next.v = 4;
    next.t = Date.now();
    next.articles = Array.isArray(next.articles) ? next.articles : [];
    next.reading = next.reading && typeof next.reading === 'object' ? next.reading : {};
    next.navigation = next.navigation && typeof next.navigation === 'object' ? next.navigation : {};
    next.navigation.tools = strings(next.navigation.tools, 24);
    next.navigation.recent = strings(next.navigation.recent, 12);
    write(KEY, next);
    write(NAV_FAV, next.navigation.tools);
    write(NAV_RECENT, next.navigation.recent);
    try { window.dispatchEvent(new CustomEvent('ghrank-library-change')); } catch (e) {}
    return next;
  }
  function articleKey(a) {
    return String((a && (a.slug || a.id)) || '').replace(/^\/+/, '');
  }
  function articleState(a) {
    var key = articleKey(a);
    var data = readLibrary();
    var item = key && data.reading[key];
    var state = item && typeof item === 'object' ? Object.assign({}, item) : { progress: 0, read: false };
    state.later = data.articles.some(function (x) { return x && x.key === key; });
    return state;
  }
  function saveLater(a, later) {
    var key = articleKey(a);
    if (!key) return;
    var data = readLibrary();
    data.articles = data.articles.filter(function (x) { return x && x.key !== key; });
    if (later) {
      data.articles.unshift({
        key: key,
        id: String(a.id || ''),
        slug: String(a.slug || ''),
        title: String(a.title || '').slice(0, 200),
        savedAt: Date.now(),
        date: String(a.date || '').slice(0, 20),
        category: String(a.category || ''),
      });
    }
    writeLibrary(data);
  }
  function saveProgress(a, progress, extra) {
    var key = articleKey(a);
    if (!key) return;
    var p = Math.max(0, Math.min(1, Number(progress) || 0));
    var data = readLibrary();
    var prev = data.reading[key] || {};
    if (p >= 0.96) data.articles = data.articles.filter(function (x) { return !x || x.key !== key; });
    data.reading[key] = Object.assign({}, prev, extra || {}, {
      progress: p,
      read: p >= 0.96 ? true : !!prev.read,
      title: String((a && a.title) || prev.title || '').slice(0, 200),
      lastReadAt: Date.now(),
    });
    writeLibrary(data);
  }
  function markRead(a, readValue) {
    var key = articleKey(a);
    if (!key) return;
    var data = readLibrary();
    var prev = data.reading[key] || {};
    data.reading[key] = Object.assign({}, prev, {
      read: readValue !== false,
      progress: readValue !== false ? 1 : Number(prev.progress) || 0,
      title: String((a && a.title) || prev.title || '').slice(0, 200),
      lastReadAt: Date.now(),
    });
    writeLibrary(data);
  }
  function clearProgress() {
    var data = readLibrary();
    data.reading = {};
    writeLibrary(data);
  }
  function setLater(a, later) {
    var key = articleKey(a);
    if (!key) return;
    var data = readLibrary();
    data.articles = data.articles.filter(function (x) { return x && x.key !== key; });
    if (later) {
      data.articles.unshift({
        key: key,
        id: String(a.id || ''),
        slug: String(a.slug || ''),
        title: String(a.title || '').slice(0, 200),
        savedAt: Date.now(),
        date: String(a.date || '').slice(0, 20),
        category: String(a.category || ''),
      });
    }
    writeLibrary(data);
  }
  function finishLater(key) {
    var data = readLibrary();
    data.articles = data.articles.filter(function (x) { return x && x.key !== key; });
    writeLibrary(data);
  }
  function saveTool(url) {
    var key = String(url || '').trim();
    if (!key) return;
    var data = readLibrary();
    data.navigation.tools = [key].concat(data.navigation.tools.filter(function (x) { return x !== key; })).slice(0, 24);
    writeLibrary(data);
  }
  function removeTool(url) {
    var key = String(url || '').trim();
    if (!key) return;
    var data = readLibrary();
    data.navigation.tools = data.navigation.tools.filter(function (x) { return x !== key; });
    writeLibrary(data);
  }
  function markRecent(url) {
    var key = String(url || '').trim();
    if (!key) return;
    var data = readLibrary();
    data.navigation.recent = [key].concat(data.navigation.recent.filter(function (x) { return x !== key; })).slice(0, 12);
    writeLibrary(data);
  }
  function mostRecentArticle() {
    var data = readLibrary();
    var rows = data.articles.map(function (x) {
      return { state: 'later', at: Number(x.savedAt) || 0, key: x.key, title: x.title };
    });
    Object.keys(data.reading).forEach(function (key) {
      var item = data.reading[key] || {};
      rows.push({ state: item.read ? 'read' : 'reading', at: Number(item.lastReadAt) || 0, key: key, title: item.title || '' });
    });
    return rows.filter(function (x) { return x.key; }).sort(function (a, b) { return b.at - a.at; })[0] || null;
  }

  window.GhrankLibrary = {
    key: KEY,
    read: readLibrary,
    write: writeLibrary,
    articleKey: articleKey,
    articleState: articleState,
    saveLater: saveLater,
    setLater: setLater,
    finishLater: finishLater,
    saveProgress: saveProgress,
    markRead: markRead,
    clearProgress: clearProgress,
    saveTool: saveTool,
    removeTool: removeTool,
    markRecent: markRecent,
    mostRecentArticle: mostRecentArticle,
  };
})();
