// ==UserScript==
// @name         超星作业与课件提取器 (适配 NotebookLM)
// @namespace    http://tampermonkey.net/
// @version      2.1.0
// @description  超星/学习通：提取作业题目为 Markdown；抓取课件(PPT/PPTX/PDF)的 objectid 并通过 /ananas/status 解析原文件直链与 PDF 版，支持一键下载，适配 NotebookLM
// @author       You
// @match        *://*.chaoxing.com/*
// @match        *://chaoxing.com/*
// @match        *://*.chaoxing.cn/*
// @match        *://*.xueyinonline.com/*
// @match        *://*.cldisk.com/*
// @match        *://*.edu.cn/*
// @grant        GM_setClipboard
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      chaoxing.com
// @connect      *.chaoxing.com
// @connect      *.ananas.chaoxing.com
// @connect      *.cldisk.com
// @connect      *.chaoxing.cn
// @connect      *.xueyinonline.com
// @connect      *.edu.cn
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';

  /* ======================================================================
   * 0. 常量、运行环境
   * ==================================================================== */

  var APP = 'CX_EXTRACTOR_V2';
  var VERSION = '2.1.0';
  // 按需模式：页面打开时只做零请求的被动发现（读 DOM / 已截获的响应），不主动请求 /ananas/status；
  // 只有点「解析」「下载」时才去解析直链、下载文件，避免一打开章节页就自动爬取。
  var AUTO_RESOLVE = false;
  // 同一 objectid 的 status 结果缓存时长（含失败的，避免反复请求）
  var STATUS_TTL = 10 * 60 * 1000;
  var FRAME_ID = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  var OID_RE = /^[0-9a-f]{16,40}$/i;
  var OID_SRC = '[0-9a-f]{16,40}';
  var STATUS_URL_RE = /\/ananas\/status\/([0-9a-f]{16,40})/i;
  var FILE_EXT_RE = /\.(pptx?|ppsx?|pdf|docx?|xlsx?|txt|wps|dps|et|zip|rar|7z)(?:$|[?#])/i;
  var DOC_EXTS = /^(pptx?|ppsx?|pps|dps|pdf|docx?|wps|xlsx?|et|txt|md|rtf|odt|odp|csv)$/;
  var NON_DOC_EXTS = /^(mp4|m4v|mov|avi|mkv|flv|wmv|webm|mp3|wav|aac|flac|ogg|m4a|jpg|jpeg|png|gif|webp|bmp|svg|ico|zip|rar|7z|tar|gz|exe|apk|ipa)$/;
  var REFERER_BASE = 'https://mooc1.chaoxing.com/ananas/modules/pdf/index.html';

  var PAGE = (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window;
  // Tampermonkey 沙盒里 window / unsafeWindow 都是代理对象，代理之间的 === 比较并不可靠，
  // 可能导致顶层页面也判成「非顶层」而静默退出（看不到面板）。这里只做正向判断，最后按页面特征兜底。
  var IS_TOP = (function () {
    try { var dv = document.defaultView; if (dv && dv.top && dv.top === dv) return true; } catch (e) {}
    try { if (PAGE && PAGE.top && PAGE.top === PAGE) return true; } catch (e) {}
    try { if (window.top === window || window.top === window.self) return true; } catch (e) {}
    // 兜底：章节学习页 / 含 #iframe 的页面一定是顶层学习页（子 iframe 的 cards/pdf/pan-yz 路径都不是这样）
    try {
      if (/studentstudy/i.test(location.pathname || '')) return true;
      if (document.querySelector && document.querySelector('iframe#iframe')) return true;
    } catch (e) {}
    return false;
  })();

  /* ======================================================================
   * 1. 通用工具
   * ==================================================================== */

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function absUrl(u, base) {
    try { return new URL(String(u), base || location.href).href; } catch (e) { return ''; }
  }

  function urlNorm(v) {
    if (typeof v !== 'string') return '';
    v = v.trim();
    if (!v) return '';
    if (v.indexOf('//') === 0) v = 'https:' + v;
    if (!/^https?:\/\//i.test(v)) return '';
    // 超星 status 接口有时返回 http://d0.cldisk.com/... ，统一升级 https 避免混合内容被拦
    if (/^http:\/\//i.test(v) && /^http:\/\/[^/]*(cldisk\.com|chaoxing\.com)/i.test(v)) v = 'https://' + v.slice(7);
    return v;
  }

  function isHttp(u) {
    return typeof u === 'string' && /^https?:\/\//i.test(u.trim());
  }

  function num(v) {
    var n = Number(v);
    return isFinite(n) && n > 0 ? n : 0;
  }

  function firstStr(obj, keys) {
    for (var i = 0; i < keys.length; i++) {
      var v = obj[keys[i]];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return '';
  }

  function extOfName(name) {
    var m = String(name || '').trim().match(/\.([a-z0-9]{1,5})(?:$|[?#])/i);
    return m ? m[1].toLowerCase() : '';
  }

  function cleanExt(s) {
    s = String(s || '').trim().replace(/^\./, '').toLowerCase();
    if (!s) return '';
    if (/^[a-z0-9]{1,5}$/.test(s)) return s;
    var m = s.match(/\.([a-z0-9]{1,5})$/);
    return m ? m[1] : '';
  }

  function fmtSize(n) {
    n = Number(n) || 0;
    if (!n) return '';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
  }

  function guessNameFromUrl(url) {
    try {
      var u = new URL(url, location.href);
      var fn = u.searchParams.get('filename') || u.searchParams.get('fileName') || u.searchParams.get('name') || u.searchParams.get('attname') || u.searchParams.get('fn');
      if (fn) { try { return decodeURIComponent(fn); } catch (e) { return fn; } }
      var parts = u.pathname.split('/').filter(Boolean);
      var last = parts[parts.length - 1] || '';
      if (last && /\.[a-z0-9]{1,5}$/i.test(last)) {
        try { return decodeURIComponent(last); } catch (e) { return last; }
      }
    } catch (e) {}
    return '';
  }

  function copyText(text) {
    try { GM_setClipboard(String(text), 'text'); return true; } catch (e) {}
    try { if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(String(text)); return true; } } catch (e2) {}
    return false;
  }

  function isChaoxingHost(host) {
    return /(^|\.)(chaoxing\.com|chaoxing\.cn|cldisk\.com|xueyinonline\.com)$/i.test(host || '');
  }

  /* ======================================================================
   * 2. 当前框架的本地发现数据(local)
   *    每个 frame(含 top 与所有子 iframe) 各自维护一份，互相不共享
   * ==================================================================== */

  var local = {
    objectids: new Map(), // objectid -> { objectid, name, type, size, pagenum, via }
    statuses: new Map(),  // objectid -> status 信息
    links: new Map(),     // url(去 hash) -> { url, name, via }
    images: new Map(),    // url -> { url, w, h, via }
    canvases: 0
  };

  var notifyTimer = null;
  var renderTimer = null;
  var resolveTimer = null;
  var toastTimer = null;
  var hwPending = Object.create(null);
  var canvasSink = null;

  function addObjectId(oid, meta) {
    if (!oid || !OID_RE.test(String(oid))) return;
    oid = String(oid).toLowerCase();
    var cur = local.objectids.get(oid) || { objectid: oid, name: '', type: '', size: 0, pagenum: '', via: '' };
    if (meta) {
      if (!cur.name && meta.name) cur.name = String(meta.name);
      if (!cur.type && meta.type) cur.type = String(meta.type);
      if (!cur.size && meta.size) cur.size = num(meta.size);
      if (!cur.pagenum && meta.pagenum) cur.pagenum = String(meta.pagenum);
      if (!cur.via && meta.via) cur.via = String(meta.via);
    }
    local.objectids.set(oid, cur);
    scheduleNotify();
  }

  function addStatus(oid, json, via) {
    if (!oid || !json || typeof json !== 'object') return;
    oid = String(oid).toLowerCase();
    if (!OID_RE.test(oid)) return;
    var info = {
      objectid: oid,
      filename: json.filename || json.name || '',
      download: urlNorm(json.download),
      pdf: urlNorm(json.pdf),
      http: urlNorm(json.http),
      suffix: json.suffix || '',
      type: json.type || '',
      length: num(json.length || json.size),
      pagenum: json.pagenum || '',
      status: json.status || '',
      via: via || 'status'
    };
    local.statuses.set(oid, info);
    addObjectId(oid, {
      name: info.filename,
      type: info.suffix || info.type,
      size: info.length,
      pagenum: info.pagenum,
      via: 'status接口'
    });
    scheduleNotify();
  }

  // 从已截获的 JSON 里取 status 时，先确认「像课件」：有文件名/后缀，且类型不在跳过名单里。
  // 否则章节里视频/音频的 status 对象也会被当成课件冒出来，白解析一轮。
  function looksLikeDocStatus(obj) {
    if (!obj || typeof obj !== 'object') return false;
    var ext = cleanExt(obj.suffix) || cleanExt(obj.type) || extOfName(obj.filename || obj.name || '');
    if (ext && NON_DOC_EXTS.test(ext)) return false;
    return !!(obj.filename || obj.name || ext);
  }

  function addFileLink(url, name, strong) {
    url = urlNorm(url);
    if (!url) return;
    var host = '';
    try { host = new URL(url).hostname.toLowerCase(); } catch (e) { return; }
    var chaox = isChaoxingHost(host) || /\.edu\.cn$/i.test(host);
    var looksFile = FILE_EXT_RE.test(url) || /\/download\//i.test(url) || /[?&]filename=/i.test(url);
    if (!looksFile) return;
    if (!chaox && !strong) return;
    var base = url.split('#')[0];
    if (local.links.has(base)) return;
    local.links.set(base, { url: url, name: name || guessNameFromUrl(url), via: '网络响应' });
    scheduleNotify();
  }

  function addImage(url, extra) {
    if (!url || typeof url !== 'string') return;
    if (/^data:/i.test(url)) return;
    // 快速排除明显不是超星的绝对地址
    if (/^https?:\/\//i.test(url) && !/(chaoxing\.(com|cn)|cldisk\.com|xueyinonline\.com)/i.test(url)) return;
    var u;
    try { u = new URL(url, location.href); } catch (e) { return; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
    var host = u.hostname.toLowerCase();
    if (!isChaoxingHost(host)) return;
    // 只收「课件兜底图」：s3.cldisk.com 的课件预览图（/api/.../preview/.../1.png、/thumb/、/doc/.../*.png），
    // 或图片文件名本身就带 page/slide/star 的。站点 logo/图标/表情/头像等一律不要，
    // 否则面板下方会被几十张无关图片占满，把课件列表挤得看不见。
    var full = (u.pathname + u.search).toLowerCase();
    var last = u.pathname.split('/').pop() || '';
    var isSlideHost = /(^|\.)s3\.cldisk\.com$/.test(host) || /\/api\/.*(preview|thumb|doc)/i.test(full);
    var isSlideName = /(page|slide|ppt|preview|thumb|screenshot|star\d)/i.test(last) && /\.(png|jpe?g|webp|gif|bmp)$/i.test(last);
    if (!isSlideHost && !isSlideName) return;
    if (/\/(logo|icon|icons|avatar|avatars|emoji|sprite|loading|empty|default|noimage|placeholder|btn)[\/._-]/i.test(u.pathname)) return;
    if (local.images.size > 300) return;
    var href = u.href;
    var cur = local.images.get(href) || { url: href, w: 0, h: 0, via: '' };
    if (extra) {
      if (extra.w) cur.w = Math.max(cur.w || 0, Number(extra.w) || 0);
      if (extra.h) cur.h = Math.max(cur.h || 0, Number(extra.h) || 0);
      if (extra.via && !cur.via) cur.via = extra.via;
    }
    local.images.set(href, cur);
    scheduleNotify();
  }

  /* ======================================================================
   * 3. 文本 / JSON / HTML 深度嗅探
   * ==================================================================== */

  function extractOidsFromText(text, via) {
    if (!text || typeof text !== 'string') return;
    if (text.length > 8000000) text = text.slice(0, 8000000);
    if (text.indexOf('objectid') === -1 && text.indexOf('objectId') === -1 && text.indexOf('ananas/status') === -1) return;
    var m;
    var re1 = /"objectid"\s*:\s*"([0-9a-f]{16,40})"/gi;
    while ((m = re1.exec(text))) addObjectId(m[1], { via: via });
    var re2 = /"objectId"\s*:\s*"([0-9a-f]{16,40})"/g;
    while ((m = re2.exec(text))) addObjectId(m[1], { via: via });
    var re3 = /'objectid'\s*:\s*'([0-9a-f]{16,40})'/gi;
    while ((m = re3.exec(text))) addObjectId(m[1], { via: via });
    var re4 = /objectid=([0-9a-f]{16,40})/gi;
    while ((m = re4.exec(text))) addObjectId(m[1], { via: via });
    var re5 = /\/ananas\/status\/([0-9a-f]{16,40})/gi;
    while ((m = re5.exec(text))) addObjectId(m[1], { via: via });
  }

  // 页面里的附件 iframe 形如
  //   <iframe class="ans-attach-online ..." objectid="5cb86d3a..." data='{"objectid":"...","name":"xx.pptx","type":".pptx","size":1441372,"pagenum":"10"}'>
  // 顺手把 data 里的文件名/类型/大小/页数也读出来，面板里不用解析直链就能显示「xx.pptx · 10 页 · 1.4 MB」。
  // 注意：只看 iframe 自己 data 属性里的 objectid，不扫全局源码，避免把章节里别的（含视频）objectid 误当课件。
  function oidFromAttrString(s) {
    if (!s || typeof s !== 'string' || s.indexOf('objectid') === -1 && s.indexOf('objectId') === -1) return '';
    var m = s.match(/objectid["']?\s*[:=]\s*["']?([0-9a-f]{16,40})/i) || s.match(/objectId["']?\s*[:=]\s*["']?([0-9a-f]{16,40})/);
    return m ? m[1] : '';
  }

  function addIframeData(raw) {
    if (!raw || typeof raw !== 'string' || raw.length > 20000) return;
    var obj = null;
    try { obj = JSON.parse(raw); } catch (e) { try { obj = JSON.parse(decodeURIComponent(raw)); } catch (e2) { obj = null; } }
    if (obj && typeof obj === 'object') {
      var oid = obj.objectid || obj.objectId || obj.objectID || '';
      if (typeof oid === 'string' && OID_RE.test(oid)) {
        addObjectId(oid, {
          via: '附件元素',
          name: obj.name || obj.filename || obj.title || '',
          type: obj.suffix || obj.type || '',
          size: obj.size || obj.length || 0,
          pagenum: obj.pagenum || ''
        });
      }
      return;
    }
    // 不是 JSON（单引号 / 转义过），退回到文本提取
    extractOidsFromText(raw, '附件元素');
  }

  function inspectStringValue(s, via, strong, nameHint) {
    if (!s) return;
    if (/^data:/i.test(s)) return;
    if (/^https?:\/\//i.test(s) || s.indexOf('//') === 0) {
      var u = absUrl(s);
      if (!u) return;
      var sm = u.match(STATUS_URL_RE);
      if (sm) addObjectId(sm[1], { via: via });
      addFileLink(u, nameHint || '', strong);
      addImage(u, { via: via });
      return;
    }
    if (s.length <= 4096 && (s.indexOf('objectid') !== -1 || s.indexOf('objectId') !== -1 || s.indexOf('ananas/status') !== -1)) {
      extractOidsFromText(s, via);
    }
  }

  function deepInspect(root, via, depth, budget, strong, seen) {
    if (root === null || root === undefined) return;
    if (budget.count > budget.max || depth > 9) return;
    var t = typeof root;
    if (t === 'string') {
      if (root.length <= 4096) inspectStringValue(root, via, strong, '');
      return;
    }
    if (t !== 'object') return;
    try {
      if (root.nodeType || root === root.window || typeof root.getAttribute === 'function') return;
    } catch (e) { return; }
    if (seen.has(root)) return;
    seen.add(root);
    budget.count++;

    if (Array.isArray(root)) {
      var n = Math.min(root.length, 500);
      for (var i = 0; i < n; i++) deepInspect(root[i], via, depth + 1, budget, strong, seen);
      return;
    }

    var nameHint = '';
    try { nameHint = firstStr(root, ['filename', 'fileName', 'name', 'title', 'originalName', 'fname']); } catch (e) {}

    // 1) objectid 类字段
    var oidKeys = ['objectid', 'objectId', 'objectID', 'fileid', 'fileId', 'oid'];
    for (var k = 0; k < oidKeys.length; k++) {
      var ov = root[oidKeys[k]];
      if (typeof ov === 'string' && OID_RE.test(ov)) {
        addObjectId(ov, {
          via: via,
          name: nameHint,
          type: root.suffix || root.type || '',
          size: root.length || root.size || root.fileSize || root.totalSize || 0,
          pagenum: root.pagenum || root.pageNum || ''
        });
      }
    }

    // 2) status 形态对象(必须真的带下载/PDF 地址，且看起来是课件，避免把视频等误当课件)
    var oid = root.objectid || root.objectId;
    if (typeof oid === 'string' && OID_RE.test(oid) && (isHttp(root.download) || isHttp(root.pdf)) && looksLikeDocStatus(root)) {
      addStatus(oid, {
        objectid: oid,
        filename: root.filename || root.name || '',
        download: root.download,
        pdf: root.pdf,
        http: root.http,
        suffix: root.suffix,
        type: root.type,
        length: root.length || root.size,
        pagenum: root.pagenum,
        status: root.status || ''
      }, via);
    }

    // 3) 遍历所有键
    var keys;
    try { keys = Object.keys(root); } catch (e) { return; }
    if (keys.length > 300) keys = keys.slice(0, 300);
    for (var j = 0; j < keys.length; j++) {
      var key = keys[j];
      if (key === '__proto__' || key === 'raw' || key === 'stateNode' || key === 'return' || key === 'child' || key === 'sibling') continue;
      var v;
      try { v = root[key]; } catch (e) { continue; }
      if (typeof v === 'string') {
        if (v.length <= 4096) inspectStringValue(v, via, strong || /download|file|pdf|ppt|url|src|img|path|href/i.test(key), nameHint);
      } else if (v && typeof v === 'object') {
        deepInspect(v, via, depth + 1, budget, strong, seen);
      }
    }
  }

  function scanDocForAttachments(doc, via) {
    var nodes;
    try { nodes = doc.querySelectorAll('iframe[data], iframe[objectid], [data-objectid], [objectid], [data*="objectid"]'); } catch (e) { return; }
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var oa = el.getAttribute('objectid') || el.getAttribute('data-objectid');
      if (oa && OID_RE.test(oa)) {
        addObjectId(oa, {
          via: '附件元素',
          name: el.getAttribute('data-name') || el.getAttribute('title') || '',
          type: el.getAttribute('type') || ''
        });
      }
      var raw = el.getAttribute('data');
      if (raw && raw.indexOf('objectid') !== -1) {
        addIframeData(raw);
      }
    }
  }

  function inspectText(url, text, via) {
    if (!text || typeof text !== 'string') return;
    url = String(url || '');
    var trimmed = text.trim();
    if (!trimmed) return;
    if (trimmed.length > 8000000) trimmed = trimmed.slice(0, 8000000);

    // URL 中自带的 objectid
    var um = url.match(new RegExp('(?:objectid|objectId|fileid|fileId)=(' + OID_SRC + ')', 'i'));
    if (um) addObjectId(um[1], { via: via + ' URL' });
    var sm = url.match(STATUS_URL_RE);
    if (sm) addObjectId(sm[1], { via: via + ' URL' });

    // /ananas/status/ 响应
    if (sm) {
      try {
        var sj = JSON.parse(trimmed);
        if (sj && typeof sj === 'object') {
          var oid = sj.objectid || sj.objectId || sm[1];
          if ((isHttp(sj.download) || isHttp(sj.pdf) || isHttp(sj.http) || sj.filename) && looksLikeDocStatus(sj)) addStatus(oid, sj, 'status接口');
          return;
        }
      } catch (e) {}
    }

    // JSON
    var c0 = trimmed.charAt(0);
    if (c0 === '{' || c0 === '[') {
      try {
        deepInspect(JSON.parse(trimmed), via, 0, { count: 0, max: 4000 }, false, new WeakSet());
        return;
      } catch (e) { /* 不是 JSON，继续按文本处理 */ }
    }

    // HTML / 文本
    if (trimmed.indexOf('objectid') !== -1 || trimmed.indexOf('objectId') !== -1 || trimmed.indexOf('ananas/status') !== -1) {
      extractOidsFromText(trimmed, via);
      if (/<iframe|<div|<script|<html/i.test(trimmed.slice(0, 3000))) {
        try {
          var doc = new DOMParser().parseFromString(trimmed, 'text/html');
          scanDocForAttachments(doc, via);
          var scr = doc.querySelectorAll('script');
          for (var i = 0; i < scr.length && i < 300; i++) extractOidsFromText(scr[i].textContent || '', via);
        } catch (e) {}
      }
    }
  }

  /* ======================================================================
   * 4. 页面 DOM / 全局变量 / React 数据扫描
   * ==================================================================== */

  var GLOBAL_KEYS = [
    'fileinfo', 'fileInfo', '__INITIAL_STATE__', '__PRELOADED_STATE__', '__INITIAL_DATA__',
    '__DATA__', '__NUXT__', '__APP_STATE__', 'pageData', 'courseData', 'chapterData', 'pptData', 'knowledgeData'
  ];

  function scanPageGlobals() {
    for (var i = 0; i < GLOBAL_KEYS.length; i++) {
      var k = GLOBAL_KEYS[i];
      var v;
      try { v = PAGE[k]; } catch (e) { continue; }
      if (!v || typeof v !== 'object') continue;
      try { deepInspect(v, '全局变量 ' + k, 0, { count: 0, max: 3000 }, true, new WeakSet()); } catch (e) {}
    }
  }

  // React 数据树不再扫描：整棵 Fiber 深挖会把章节列表里所有（含视频）objectid 都翻出来，
  // 每次渲染/扫描都触发一轮 /ananas/status 请求，这就是 2.0「一打开页面就一直在爬」的根源。
  // 现在只保留零请求的 DOM 扫描，objectid 只从附件 iframe 里取。

  function scanDom(via) {
    via = via || 'DOM扫描';
    try { extractOidsFromText(location.href, 'URL参数'); } catch (e) {}

    // 1) 附件元素 iframe[data] / [data-objectid] / [objectid] —— 唯一可信的课件来源，零网络请求
    try { scanDocForAttachments(document, via); } catch (e) {}

    // 2) 只挑「可能带 objectid 的元素」，不再遍历 document.querySelectorAll('*') 的所有属性
    //    （2.0 版本每次扫描都要枚举整页几千个元素的全部属性，页面卡顿、还容易误抓无关 objectid）
    try {
      var els = document.querySelectorAll('[objectid], [data-objectid], [data*="objectid"], [data*="objectId"], [src*="objectid"], [href*="objectid"]');
      var lim = Math.min(els.length, 2000);
      for (var i = 0; i < lim; i++) {
        var el = els[i];
        var oa = el.getAttribute('objectid') || el.getAttribute('data-objectid');
        if (oa && OID_RE.test(oa)) {
          addObjectId(oa, {
            via: 'DOM属性',
            name: el.getAttribute('data-name') || el.getAttribute('title') || '',
            type: el.getAttribute('type') || ''
          });
          continue;
        }
        var raw = el.getAttribute('data');
        if (raw && raw.indexOf('objectid') !== -1) { addIframeData(raw); continue; }
        var src = el.getAttribute('src') || el.getAttribute('href') || '';
        if (src.indexOf('objectid') !== -1 || src.indexOf('objectId') !== -1) {
          var m = src.match(STATUS_URL_RE);
          if (m) addObjectId(m[1], { via: 'DOM属性' });
          var m2 = oidFromAttrString(src);
          if (m2) addObjectId(m2, { via: 'DOM属性' });
        }
      }
    } catch (e) {}

    // 3) 内联脚本 —— 只认明确的 objectid 字面量，不做模糊匹配
    try {
      var scripts = document.querySelectorAll('script:not([src])');
      var total = 0;
      for (var s = 0; s < scripts.length; s++) {
        var t = scripts[s].textContent || '';
        total += t.length;
        if (total > 6000000) break;
        if (t.indexOf('objectid') !== -1 || t.indexOf('objectId') !== -1) extractOidsFromText(t, '页面脚本');
      }
    } catch (e) {}

    // 4) 全局变量：只读已知的课件/文件信息对象，不再深挖整棵 React Fiber（那会让页面一打开就不断触发解析）
    scanPageGlobals();

    // 5) 图片、背景图（只读 DOM，不发请求）
    try {
      var imgs = document.querySelectorAll('img');
      for (var ii = 0; ii < imgs.length; ii++) {
        var img = imgs[ii];
        var w = img.naturalWidth || img.width || 0;
        var h = img.naturalHeight || img.height || 0;
        var srcs = [img.currentSrc || img.src || '', img.getAttribute('data-src') || '', img.getAttribute('data-original') || ''];
        for (var si = 0; si < srcs.length; si++) {
          if (srcs[si]) addImage(srcs[si], { w: w, h: h, via: '图片元素' });
        }
        var ss = img.getAttribute('srcset');
        if (ss) {
          var parts = ss.split(',');
          for (var pi = 0; pi < parts.length; pi++) {
            var uu = parts[pi].trim().split(/\s+/)[0];
            if (uu) addImage(uu, { w: w, h: h, via: '图片元素' });
          }
        }
      }
      var bgs = document.querySelectorAll('[style*="background"]');
      var blim = Math.min(bgs.length, 1500);
      for (var bi = 0; bi < blim; bi++) {
        var bel = bgs[bi];
        var bg = (bel.style && bel.style.backgroundImage) || '';
        var bm = bg.match(/url\(["']?([^"')]+)["']?\)/);
        if (bm) addImage(bm[1], { w: bel.offsetWidth || 0, h: bel.offsetHeight || 0, via: '背景图' });
      }
    } catch (e) {}

    // 6) canvas 计数
    try {
      var cnt = 0;
      var cvs = document.querySelectorAll('canvas');
      for (var ci = 0; ci < cvs.length; ci++) {
        if ((cvs[ci].width || 0) >= 200 && (cvs[ci].height || 0) >= 100) cnt++;
      }
      local.canvases = cnt;
    } catch (e) {}

    // 7) Performance 资源记录：只在首次扫描时读一遍，之后不再重复遍历
    if (!scanDom.__perfDone) {
      scanDom.__perfDone = true;
      try {
        var entries = performance.getEntriesByType('resource') || [];
        for (var ei = 0; ei < entries.length; ei++) {
          var en = entries[ei].name || '';
          if (/(\.png|\.jpe?g|\.webp|\.gif)(\?|$)/i.test(en)) addImage(en, { via: '资源记录' });
        }
      } catch (e) {}
    }

    scheduleNotify();
  }

  function localSnapshot() {
    return {
      frameId: FRAME_ID,
      href: location.href,
      title: document.title || '',
      objectids: Array.from(local.objectids.values()),
      statuses: Array.from(local.statuses.values()).map(function (s) {
        return {
          objectid: s.objectid, filename: s.filename, download: s.download, pdf: s.pdf, http: s.http,
          suffix: s.suffix, type: s.type, length: s.length, pagenum: s.pagenum, status: s.status, via: s.via
        };
      }),
      links: Array.from(local.links.values()).slice(0, 60),
      images: Array.from(local.images.values()).slice(0, 300),
      canvases: local.canvases
    };
  }

  /* ======================================================================
   * 5. 网络嗅探(在每个 frame 的页面上下文中 hook fetch / XHR)
   * ==================================================================== */

  function shouldInspectUrl(url) {
    if (!url) return false;
    if (STATUS_URL_RE.test(url)) return true;
    var host = '';
    try { host = new URL(url).hostname.toLowerCase(); } catch (e) { return false; }
    if (isChaoxingHost(host) || /\.edu\.cn$/i.test(host)) return true;
    return /\/ananas\/|\/knowledge\/|\/mooc/i.test(url);
  }

  function hookNetwork() {
    var W = PAGE;
    try {
      if (W.__cxExtractorHooked) return;
      Object.defineProperty(W, '__cxExtractorHooked', { value: true, configurable: true });
    } catch (e) { return; }

    // fetch
    try {
      var origFetch = W.fetch;
      if (typeof origFetch === 'function') {
        W.fetch = function (input, init) {
          var url = '';
          try { url = typeof input === 'string' ? input : (input && input.url) || ''; url = absUrl(url); } catch (e) {}
          var p = origFetch.apply(this, arguments);
          try {
            p.then(function (resp) {
              try {
                if (!resp || !resp.headers || !shouldInspectUrl(url)) return;
                var cl = Number(resp.headers.get('content-length') || 0);
                if (cl > 8 * 1024 * 1024) return;
                resp.clone().text().then(function (t) { inspectText(url, t, 'fetch响应'); }).catch(function () {});
              } catch (e) {}
            }).catch(function () {});
          } catch (e) {}
          return p;
        };
      }
    } catch (e) {}

    // XMLHttpRequest
    try {
      var XHR = W.XMLHttpRequest;
      if (XHR && XHR.prototype && !XHR.prototype.__cxHooked) {
        var origOpen = XHR.prototype.open;
        var origSend = XHR.prototype.send;
        XHR.prototype.open = function (method, url) {
          try { this.__cxUrl = absUrl(String(url)); } catch (e) {}
          return origOpen.apply(this, arguments);
        };
        XHR.prototype.send = function () {
          try {
            var xhr = this;
            xhr.addEventListener('load', function () {
              try {
                var url = xhr.__cxUrl || '';
                if (!shouldInspectUrl(url)) return;
                var rt = xhr.responseType;
                if (rt && rt !== 'text') {
                  if (rt === 'json' && xhr.response) inspectText(url, JSON.stringify(xhr.response), 'xhr响应');
                  return;
                }
                var text = xhr.responseText;
                if (text && text.length < 8 * 1024 * 1024) inspectText(url, text, 'xhr响应');
              } catch (e) {}
            });
          } catch (e) {}
          return origSend.apply(this, arguments);
        };
        try { Object.defineProperty(XHR.prototype, '__cxHooked', { value: true, configurable: true }); } catch (e2) {}
      }
    } catch (e) {}
  }

  /* ======================================================================
   * 6. 跨 frame 消息(所有 frame 都注册)
   * ==================================================================== */

  function postTop(msg) {
    try { window.top.postMessage(msg, '*'); } catch (e) {}
  }

  function forwardToChildren(msg) {
    var n = 0;
    try { n = window.frames.length; } catch (e) { return; }
    for (var i = 0; i < n; i++) {
      try { window.frames[i].postMessage(msg, '*'); } catch (e) {}
    }
  }

  function broadcastToFrames(msg) {
    forwardToChildren(msg);
  }

  function scheduleNotify() {
    if (notifyTimer) return;
    notifyTimer = setTimeout(function () {
      notifyTimer = null;
      if (IS_TOP) {
        try {
          mergeSnapshot(localSnapshot());
          scheduleResolve();
          scheduleRender();
        } catch (e) {}
      } else {
        postTop({ __app: APP, kind: 'frame-update', data: localSnapshot() });
      }
    }, 400);
  }

  window.addEventListener('message', function (ev) {
    var d = ev.data;
    if (!d || typeof d !== 'object' || d.__app !== APP) return;

    if (d.kind === 'scan') {
      try { scanDom('扫描'); } catch (e) {}
      forwardToChildren(d);
      postTop({ __app: APP, kind: 'scan-result', data: localSnapshot() });
      return;
    }
    if (d.kind === 'canvas-export') {
      forwardToChildren(d);
      exportCanvases(d.reqId);
      return;
    }
    if (d.kind === 'hw-extract') {
      forwardToChildren(d);
      var r = extractQuestionsLocal();
      postTop({ __app: APP, kind: 'hw-result', reqId: d.reqId, frameId: FRAME_ID, items: r.items });
      return;
    }

    if (!IS_TOP) return;

    if (d.kind === 'scan-result' || d.kind === 'frame-update') {
      if (d.data && d.data.frameId) {
        mergeSnapshot(d.data);
        scheduleResolve();
        scheduleRender();
      }
    } else if (d.kind === 'canvas-result') {
      if (canvasSink && d.reqId === canvasSink.reqId) {
        var arr = d.images || [];
        for (var i = 0; i < arr.length; i++) canvasSink.items.push(arr[i]);
      }
    } else if (d.kind === 'hw-result') {
      var pend = hwPending[d.reqId];
      if (pend) pend.add(d.items);
    }
  });

  function exportCanvases(reqId) {
    var out = [];
    try {
      var cvs = document.querySelectorAll('canvas');
      for (var i = 0; i < cvs.length; i++) {
        var c = cvs[i];
        if ((c.width || 0) < 200 || (c.height || 0) < 100) continue;
        try {
          var d = c.toDataURL('image/png');
          if (d && d !== 'data:,') out.push({ dataUrl: d, w: c.width, h: c.height });
        } catch (e) {}
      }
    } catch (e) {}
    if (out.length) postTop({ __app: APP, kind: 'canvas-result', reqId: reqId, images: out });
  }

  /* ======================================================================
   * 7. 顶层(Top)状态：合并、解析、下载
   * ==================================================================== */

  var store = {
    items: new Map(),    // key(objectid 或 'url:'+url) -> item
    images: new Map(),   // url -> { url, w, h, via }
    frameSnaps: new Map(),
    statusCache: new Map(), // oid -> { norm, t }  status 结果缓存，按需解析时避免重复请求
    canvasCount: 0,
    resolving: false,
    resolveAgain: false
  };

  function ensureItem(key, isOid) {
    key = String(key).toLowerCase();
    var it = store.items.get(key);
    if (!it) {
      it = {
        key: key, oid: isOid ? key : '', name: '', filename: '', ext: '', typeHint: '',
        size: 0, pagenum: '', download: '', pdf: '', http: '', suffix: '', type: '',
        source: '', state: 'pending', error: '', busy: false, loose: !isOid
      };
      store.items.set(key, it);
    }
    return it;
  }

  function mergeSnapshot(snap) {
    if (!snap || !snap.frameId) return;
    store.frameSnaps.set(snap.frameId, snap);

    var oids = snap.objectids || [];
    for (var i = 0; i < oids.length; i++) {
      var o = oids[i];
      if (!o || !o.objectid || !OID_RE.test(o.objectid)) continue;
      var it = ensureItem(o.objectid, true);
      if (o.name && !it.name) it.name = o.name;
      if (o.type && !it.typeHint) it.typeHint = o.type;
      if (o.size && !it.size) it.size = num(o.size);
      if (o.pagenum && !it.pagenum) it.pagenum = o.pagenum;
      if (o.via && !it.source) it.source = o.via;
    }

    var sts = snap.statuses || [];
    for (var s = 0; s < sts.length; s++) {
      if (sts[s] && sts[s].objectid) applyStatus(sts[s].objectid, sts[s]);
    }

    var links = snap.links || [];
    for (var l = 0; l < links.length; l++) addLooseItem(links[l]);

    var imgs = snap.images || [];
    for (var g = 0; g < imgs.length; g++) mergeImage(imgs[g]);

    if (snap.canvases) store.canvasCount = Math.max(store.canvasCount, snap.canvases);
  }

  function applyStatus(oid, s) {
    oid = String(oid).toLowerCase();
    if (!OID_RE.test(oid) || !s) return;
    var it = ensureItem(oid, true);
    if (s.filename && !it.filename) it.filename = s.filename;
    if (s.download && !it.download) it.download = urlNorm(s.download);
    if (s.pdf && !it.pdf) it.pdf = urlNorm(s.pdf);
    if (s.http && !it.http) it.http = urlNorm(s.http);
    if (s.suffix && !it.suffix) it.suffix = s.suffix;
    if (s.type && !it.type) it.type = s.type;
    if (s.length && !it.size) it.size = num(s.length);
    if (s.pagenum && !it.pagenum) it.pagenum = s.pagenum;
    if (s.filename && !it.name) it.name = s.filename;

    if (it.download || it.pdf) {
      it.state = 'ready';
      it.error = '';
    } else if (it.state !== 'resolving') {
      it.state = 'empty';
      if (!it.error) it.error = '状态接口未返回下载地址(该资源可能未开放下载或未转换完成)';
    }

    // 合并指向同一地址的散落直链
    var entries = Array.from(store.items.entries());
    for (var i = 0; i < entries.length; i++) {
      var k = entries[i][0], other = entries[i][1];
      if (!other.loose) continue;
      var u = other.key.replace(/^url:/, '');
      var pk = urlPathKey(u);
      var same = (it.download && (u === it.download || u === it.download.split('#')[0])) ||
                 (it.pdf && (u === it.pdf || u === it.pdf.split('#')[0])) ||
                 (pk && (pk === urlPathKey(it.download) || pk === urlPathKey(it.pdf)));
      if (same) {
        if (!it.name && other.name) it.name = other.name;
        store.items.delete(k);
      }
    }
  }

  function urlPathKey(u) {
    if (!u) return '';
    try { var x = new URL(u); return (x.hostname + x.pathname).toLowerCase(); } catch (e) { return String(u).split('?')[0].toLowerCase(); }
  }

  function addLooseItem(link) {
    if (!link || !isHttp(link.url)) return;
    var url = link.url.trim();
    var base = url.split('#')[0];
    var pk = urlPathKey(url);
    var existing = Array.from(store.items.values());
    for (var i = 0; i < existing.length; i++) {
      var it = existing[i];
      if (it.download === url || it.pdf === url || it.download === base || it.pdf === base) return;
      if (pk && (urlPathKey(it.download) === pk || urlPathKey(it.pdf) === pk)) return;
    }
    var key = 'url:' + base;
    if (store.items.has(key)) return;
    var name = link.name || guessNameFromUrl(url);
    var ext = extOfName(name) || extOfName(url) || 'file';
    store.items.set(key, {
      key: key, oid: '', name: name, filename: name, ext: ext, typeHint: '',
      size: 0, pagenum: '', download: url, pdf: '', http: '', suffix: '', type: '',
      source: link.via || '网络直链', state: 'ready', error: '', busy: false, loose: true
    });
  }

  function mergeImage(im) {
    if (!im || !im.url) return;
    if (store.images.size > 300) return;
    var cur = store.images.get(im.url) || { url: im.url, w: 0, h: 0, via: '' };
    if (im.w) cur.w = Math.max(cur.w || 0, Number(im.w) || 0);
    if (im.h) cur.h = Math.max(cur.h || 0, Number(im.h) || 0);
    if (im.via && !cur.via) cur.via = im.via;
    store.images.set(im.url, cur);
  }

  function itemExt(it) {
    return extOfName(it.filename || it.name) || cleanExt(it.suffix) || cleanExt(it.type) || cleanExt(it.typeHint) || extOfName(it.download) || extOfName(it.pdf) || it.ext || '';
  }

  function itemVisible(it) {
    var ext = itemExt(it);
    if (NON_DOC_EXTS.test(ext)) return false;
    if (ext && !DOC_EXTS.test(ext)) return !!(it.download || it.pdf);
    return true;
  }

  function displayName(it) {
    var n = it.filename || it.name || '';
    if (!n) n = it.oid ? ('课件 ' + it.oid.slice(0, 8)) : (guessNameFromUrl(it.download || '') || '未命名课件');
    var ext = itemExt(it);
    if (ext && !/\.[a-z0-9]{1,5}$/i.test(n)) n = n + '.' + ext;
    return n;
  }

  function visibleItems() {
    return Array.from(store.items.values()).filter(itemVisible);
  }

  function sortedImages() {
    return Array.from(store.images.values()).sort(function (a, b) {
      return (b.w * b.h) - (a.w * a.h);
    });
  }

  /* ---------------------- 网络请求与 status 解析 ---------------------- */

  function gmGet(url, opts) {
    opts = opts || {};
    if (typeof GM_xmlhttpRequest === 'function') {
      return new Promise(function (resolve, reject) {
        try {
          GM_xmlhttpRequest({
            method: 'GET',
            url: url,
            headers: opts.headers || {},
            responseType: opts.responseType || 'text',
            timeout: opts.timeout || 30000,
            withCredentials: true,
            onload: function (res) {
              if (res.status >= 200 && res.status < 300) { resolve(res); return; }
              var e = new Error('HTTP ' + res.status);
              e.status = res.status;
              reject(e);
            },
            onerror: function () {
              var e = new Error('网络错误');
              e.code = 'network';
              reject(e);
            },
            ontimeout: function () {
              var e = new Error('请求超时');
              e.code = 'network';
              reject(e);
            }
          });
        } catch (e) { reject(e); }
      });
    }
    return fetch(url, { credentials: 'include' }).then(function (r) {
      if (!r.ok) { var e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
      if (opts.responseType === 'blob') return r.blob().then(function (b) { return { status: r.status, response: b }; });
      return r.text().then(function (t) { return { status: r.status, responseText: t }; });
    });
  }

  function statusBase() {
    var h = location.hostname || '';
    if (/^mooc1\./i.test(h)) return location.origin;
    return 'https://mooc1.chaoxing.com';
  }

  function normalizeStatus(json) {
    if (!json || typeof json !== 'object') return null;
    var j = json;
    if (json.data && typeof json.data === 'object' && (json.data.download || json.data.pdf || json.data.filename)) {
      j = Object.assign({}, json.data, { objectid: json.data.objectid || json.objectid });
    }
    return {
      objectid: j.objectid || j.objectId || '',
      filename: j.filename || j.name || '',
      download: urlNorm(j.download),
      pdf: urlNorm(j.pdf),
      http: urlNorm(j.http),
      suffix: j.suffix || '',
      type: j.type || '',
      length: num(j.length || j.size),
      pagenum: j.pagenum || ''
    };
  }

  function fetchStatusJson(oid) {
    // 缓存：同一 objectid 在 STATUS_TTL 内只请求一次（成功的存到 store.statusCache，失败也记一笔防止反复重试）
    var c = store.statusCache.get(oid);
    if (c && Date.now() - c.t < STATUS_TTL) return Promise.resolve(c.norm);
    var url = statusBase() + '/ananas/status/' + encodeURIComponent(oid) + '?flag=normal&_dc=' + Date.now();
    return gmGet(url, { headers: { Referer: REFERER_BASE }, timeout: 20000 }).then(function (res) {
      var text = res.responseText || '';
      var json;
      try { json = JSON.parse(text); } catch (e) { throw new Error('状态接口返回的不是 JSON'); }
      var norm = normalizeStatus(json);
      store.statusCache.set(oid, { norm: norm, t: Date.now() });
      return norm;
    });
  }

  function scheduleResolve() {
    if (!IS_TOP) return;
    // 按需模式：定时/扫描/渲染触发的解析请求一律不自动发，等用户点「解析」「下载」再发
    if (!AUTO_RESOLVE) return;
    clearTimeout(resolveTimer);
    resolveTimer = setTimeout(function () { resolvePending(); }, 500);
  }

  // 用户点「解析直链 / 下载」时，只解析这一个课件；返回 Promise
  function resolveOneForUser(it) {
    if (!it || !it.oid) return Promise.resolve();
    if (it.download || it.pdf) { it.state = 'ready'; return Promise.resolve(); }
    if (it.state === 'resolving' && it._resolving) return it._resolving;
    it.state = 'resolving';
    it.error = '';
    scheduleRender();
    it._resolving = fetchStatusJson(it.oid).then(function (norm) {
      it._resolving = null;
      if (norm) applyStatus(it.oid, norm);
      else { it.state = 'empty'; it.error = '状态接口没有返回有效数据'; }
    }).catch(function (err) {
      it._resolving = null;
      it.state = 'error';
      it.error = '解析失败: ' + ((err && err.message) || err);
    }).then(function () {
      scheduleRender();
    });
    return it._resolving;
  }

  function resolvePending() {
    if (!IS_TOP) return;
    if (store.resolving) { store.resolveAgain = true; return; }
    store.resolving = true;

    function next() {
      var todo = Array.from(store.items.values()).filter(function (it) {
        return it.oid && !it.download && !it.pdf && it.state !== 'resolving' &&
          it.state !== 'error' && it.state !== 'empty' && itemVisible(it);
      }).slice(0, 12);
      if (!todo.length) {
        store.resolving = false;
        scheduleRender();
        if (store.resolveAgain) { store.resolveAgain = false; scheduleResolve(); }
        return;
      }
      var it = todo[0];
      it.state = 'resolving';
      scheduleRender();
      fetchStatusJson(it.oid).then(function (norm) {
        if (norm) applyStatus(it.oid, norm);
        else { it.state = 'empty'; it.error = '状态接口没有返回有效数据'; }
      }).catch(function (err) {
        it.state = 'error';
        it.error = '解析失败: ' + ((err && err.message) || err);
      }).then(function () {
        setTimeout(next, 220);
      });
    }
    next();
  }

  /* ---------------------- 下载 ---------------------- */

  function detectMagic(u8) {
    function at(sig) {
      for (var i = 0; i < sig.length; i++) if (u8[i] !== sig[i]) return false;
      return true;
    }
    var zip = at([0x50, 0x4b, 0x03, 0x04]) || at([0x50, 0x4b, 0x05, 0x06]) || at([0x50, 0x4b, 0x07, 0x08]);
    var ole = at([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    var pdf = false;
    var n = Math.min(u8.length, 1024);
    for (var i = 0; i + 4 < n; i++) {
      if (u8[i] === 0x25 && u8[i + 1] === 0x50 && u8[i + 2] === 0x44 && u8[i + 3] === 0x46 && u8[i + 4] === 0x2d) { pdf = true; break; }
    }
    var headText = '';
    try { headText = new TextDecoder('utf-8').decode(u8.slice(0, 64)); } catch (e) {}
    var html = /^\s*(?:<!doctype\s+html|<html|<head|<body|<\?xml)/i.test(headText.replace(/\u0000/g, ''));
    return { zip: zip, ole: ole, pdf: pdf, html: html };
  }

  function saveBlob(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    (document.body || document.documentElement).appendChild(a);
    a.click();
    setTimeout(function () {
      try { a.remove(); } catch (e) {}
      try { URL.revokeObjectURL(url); } catch (e) {}
    }, 60000);
  }

  function safeBaseName(it) {
    var n = (it.filename || it.name || ('课件_' + (it.oid || '').slice(0, 8))).trim();
    n = n.replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').replace(/\.(pptx?|ppsx?|pdf|docx?|xlsx?|wps|dps|et)$/i, '').replace(/[. ]+$/g, '');
    return n.slice(0, 120) || '课件';
  }

  // 页面上下文 fetch：cldisk 的 CDN 响应带 Access-Control-Allow-Origin: *，
  // 浏览器会自动带上 Referer(https://mooc1.chaoxing.com/)，CDN 才放行(无 Referer 会 403)。
  // 必须 credentials: 'omit'，否则 ACAO:* + 携带凭据会被浏览器 CORS 拦截(表现为「网络错误」)。
  // —— 直接搬 超星课件直链提取器 1.0.2 里验证过能直接下载课件的做法。
  function pageFetchBlob(url) {
    return fetch(url, { method: 'GET', credentials: 'omit', redirect: 'follow' }).then(function (r) {
      if (!r.ok) { var e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
      return r.blob();
    });
  }

  function downloadBlobOnce(url, name, mode, referer) {
    var headers = referer ? { Referer: referer } : {};
    // 先走页面 fetch(omit)：课件原件 d0.cldisk.com 和图片 s3.cldisk.com 都能直接拿到 blob，
    // 不会像 GM_xhr 那样带凭据 + 自定义 Referer 被 CORS 拦成「网络错误」。
    // 失败（非 CORS/403 等）再回退 GM_xmlhttpRequest。
    var pre = pageFetchBlob(url).catch(function (e) {
      // 拿到明确 HTTP 状态码（如 403/404）时保留，便于上层 canFallback 判断
      if (e && e.status) throw e;
      return gmGet(url, { responseType: 'blob', timeout: 180000, headers: headers }).then(function (res) { return res.response; });
    });
    return pre.then(function (blob) {
      if (!(blob instanceof Blob)) {
        try { blob = new Blob([blob]); } catch (e) { throw new Error('响应不是文件'); }
      }
      if (!blob.size) { var er0 = new Error('文件为空'); er0.code = 'empty'; throw er0; }
      return blob.slice(0, 1024).arrayBuffer().then(function (buf) {
        var magic = detectMagic(new Uint8Array(buf));
        if (magic.html && !magic.pdf) {
          var er1 = new Error('服务器返回了网页(可能登录失效或直链已过期)');
          er1.code = 'html';
          throw er1;
        }
        var finalName = name, finalMode = mode;
        var ext = extOfName(name);
        if (magic.pdf) {
          if (ext !== 'pdf') finalName = name.replace(/\.[^.]+$/, '') + '.pdf';
          finalMode = 'pdf';
        } else if (ext === 'pptx' || ext === 'docx' || ext === 'xlsx') {
          if (!(magic.zip || magic.ole)) {
            var er2 = new Error('文件头校验失败(不是有效的 ' + ext.toUpperCase() + ')');
            er2.code = 'invalid';
            throw er2;
          }
        } else if (ext === 'ppt' || ext === 'doc' || ext === 'xls' || ext === 'wps' || ext === 'dps' || ext === 'et') {
          if (!(magic.ole || magic.zip)) {
            var er3 = new Error('文件头校验失败(不是有效的 ' + ext.toUpperCase() + ')');
            er3.code = 'invalid';
            throw er3;
          }
        }
        saveBlob(blob, finalName);
        return { name: finalName, mode: finalMode, size: blob.size };
      });
    });
  }

  // 注意：失败（网络错误 / 403）时的重试顺序，跟 超星课件直链提取器 1.0.2 一致——
  // 页面 fetch(omit) 已经自动带了 mooc1 Referer；GM 兜底时先不带 Referer，再带 Referer，
  // 不再用自定义 Referer 反复打页面 fetch（那只会再次 403）。
  function downloadBlobWithRetry(url, name, mode) {
    var idx = 0;

    function attempt() {
      var ref = idx === 1 ? REFERER_BASE : '';
      return downloadBlobOnce(url, name, mode, ref).catch(function (e) {
        var retriable = e && (e.status === 401 || e.status === 403 || e.code === 'network');
        idx++;
        if (retriable && idx < 3) return attempt();
        throw e;
      });
    }
    return attempt();
  }

  function canFallback(e) {
    if (!e) return false;
    if (e.code === 'html' || e.code === 'invalid' || e.code === 'empty' || e.code === 'network') return true;
    return !!(e.status && [401, 403, 404, 410].indexOf(e.status) !== -1);
  }

  function downloadItem(it, preferPdf) {
    if (!it || it.busy) return Promise.resolve();
    // 按需解析：还没解析过就先解析，解析完成后再走下面的下载流程
    if (!it.download && !it.pdf && it.oid) {
      it.state = 'pending';
      it.error = '';
      scheduleRender();
      return resolveOneForUser(it).then(function () {
        if (!it.download && !it.pdf) { scheduleRender(); return; }
        return downloadItem(it, preferPdf);
      });
    }
    var ext = itemExt(it);
    var base = safeBaseName(it);
    var list = [];

    if (preferPdf) {
      if (it.pdf) list.push({ url: it.pdf, name: base + '.pdf', mode: 'pdf' });
      else if (it.download) list.push({ url: it.download, name: base + '.' + (ext || 'pdf'), mode: ext === 'pdf' ? 'pdf' : 'original' });
    } else {
      if (it.download) list.push({ url: it.download, name: base + '.' + (ext || 'bin'), mode: ext === 'pdf' ? 'pdf' : 'original' });
      if (it.pdf && it.pdf !== it.download) list.push({ url: it.pdf, name: base + '.pdf', mode: 'pdf', fallback: true });
    }
    if (!list.length) { showToast('没有可用链接'); return Promise.resolve(); }

    it.busy = true;
    it.error = '';
    scheduleRender();

    function step(i, lastErr) {
      if (i >= list.length) {
        if (lastErr) {
          it.error = '下载失败: ' + ((lastErr && lastErr.message) || lastErr);
          showToast(it.error);
        }
        it.busy = false;
        scheduleRender();
        return Promise.resolve();
      }
      var c = list[i];
      return downloadBlobWithRetry(c.url, c.name, c.mode).then(function (out) {
        var msg = '已保存: ' + out.name;
        if (out.mode === 'pdf' && c.mode === 'original') msg += ' (原链接返回的是 PDF，已按 .pdf 保存)';
        showToast(msg, 7000);
        it.busy = false;
        scheduleRender();
      }).catch(function (e) {
        var next = list[i + 1];
        if (next && next.fallback && canFallback(e)) return step(i + 1, e);
        return step(list.length, e);
      });
    }
    return step(0, null);
  }

  function downloadAllOriginals() {
    if (!IS_TOP) return;
    var list = visibleItems().filter(function (it) { return it.download || it.pdf; });
    if (!list.length) { showToast('没有可下载的课件'); return; }
    var ok = 0, fail = 0, i = 0;

    function next() {
      if (i >= list.length) {
        showToast('批量下载完成: 成功 ' + ok + ' 个' + (fail ? '，失败 ' + fail + ' 个' : ''), 8000);
        scheduleRender();
        return;
      }
      var it = list[i];
      showToast('批量下载 ' + (i + 1) + '/' + list.length + ': ' + displayName(it), 0);
      downloadItem(it, false).then(function () {
        if (it.error) fail++; else ok++;
        i++;
        setTimeout(next, 350);
      });
    }
    next();
  }

  function allLinksText() {
    return visibleItems().filter(function (it) { return it.download || it.pdf; }).map(function (it) {
      return displayName(it) + '\n' + (it.download || it.pdf);
    }).join('\n\n');
  }

  function imgExtOf(url) {
    var e = extOfName(url) || '';
    if (e === 'jpg') e = 'jpeg';
    if (e && /^(png|jpeg|webp|gif|bmp|svg)$/.test(e)) return '.' + e;
    return '.png';
  }

  function downloadAllImages() {
    if (!IS_TOP) return;
    var imgs = sortedImages();
    if (!imgs.length) { showToast('没有检测到图片'); return; }
    var ok = 0, fail = 0, i = 0;

    function next() {
      if (i >= imgs.length) {
        showToast('图片下载完成: 成功 ' + ok + ' 张' + (fail ? '，失败 ' + fail + ' 张' : ''), 8000);
        return;
      }
      var im = imgs[i];
      showToast('下载图片 ' + (i + 1) + '/' + imgs.length, 0);
      var name = '幻灯片图片-' + String(i + 1).padStart(2, '0') + imgExtOf(im.url);
      downloadBlobWithRetry(im.url, name, 'image').then(function () { ok++; }).catch(function () { fail++; }).then(function () {
        i++;
        setTimeout(next, 120);
      });
    }
    next();
  }

  function dataUrlToBlob(dataUrl) {
    try {
      var parts = dataUrl.split(',');
      if (parts.length < 2) return null;
      var mime = (parts[0].match(/data:([^;]+)/) || [])[1] || 'image/png';
      var bin = atob(parts[1]);
      var len = bin.length;
      var u8 = new Uint8Array(len);
      for (var i = 0; i < len; i++) u8[i] = bin.charCodeAt(i);
      return new Blob([u8], { type: mime });
    } catch (e) { return null; }
  }

  function exportCanvasNow() {
    if (!IS_TOP) return;
    var reqId = 'cv-' + Date.now();
    canvasSink = {
      reqId: reqId,
      items: [],
      timer: setTimeout(function () {
        var sink = canvasSink;
        canvasSink = null;
        if (!sink || !sink.items.length) { showToast('没有拿到 canvas 画面(可能跨域污染或未渲染)'); return; }
        var saved = 0;
        for (var i = 0; i < sink.items.length; i++) {
          var blob = dataUrlToBlob(sink.items[i].dataUrl);
          if (blob) { saveBlob(blob, '渲染画面-' + String(i + 1).padStart(2, '0') + '.png'); saved++; }
        }
        showToast('已保存 ' + saved + ' 张渲染画面');
      }, 1200)
    };
    broadcastToFrames({ __app: APP, kind: 'canvas-export', reqId: reqId });
  }

  /* ---------------------- 作业题目提取 ---------------------- */

  function cleanText(element) {
    if (!element) return '';
    var clone = element.cloneNode(true);
    clone.querySelectorAll('sub').forEach(function (el) { el.textContent = '_' + el.textContent; });
    clone.querySelectorAll('sup').forEach(function (el) { el.textContent = '^' + el.textContent; });
    var text = clone.innerText != null ? clone.innerText : (clone.textContent || '');
    return String(text).replace(/\r/g, '').replace(/[ \t\u00a0]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  }

  function extractFromDoc(doc) {
    var items = [];
    var qs;
    try { qs = doc.querySelectorAll('.questionLi'); } catch (e) { return items; }
    for (var i = 0; i < qs.length; i++) {
      var q = qs[i];
      var titleEl = q.querySelector('.mark_name') || q;
      var content = cleanText(titleEl);
      if (!content) continue;
      var qId = q.getAttribute('data') || q.getAttribute('data-id') || '';
      items.push({ qId: qId, content: content });
    }
    return items;
  }

  function extractQuestionsLocal() {
    return { items: extractFromDoc(document) };
  }

  function collectSameOriginDocs(rootDoc, depth, out) {
    out = out || [];
    if (!rootDoc || out.indexOf(rootDoc) !== -1) return out;
    out.push(rootDoc);
    if (depth <= 0) return out;
    var frames = [];
    try { frames = rootDoc.querySelectorAll('iframe'); } catch (e) { return out; }
    for (var i = 0; i < frames.length; i++) {
      var d = null;
      try { d = frames[i].contentDocument; } catch (e) { d = null; }
      if (d && d.documentElement) collectSameOriginDocs(d, depth - 1, out);
    }
    return out;
  }

  function doHomeworkExtract() {
    if (!IS_TOP) return;
    var reqId = 'hw-' + Date.now();
    var collected = [];
    var seen = Object.create(null);

    function add(items) {
      if (!items) return;
      for (var i = 0; i < items.length; i++) {
        var x = items[i];
        if (!x || !x.content) continue;
        var k = (x.qId || '') + '|' + x.content;
        if (seen[k]) continue;
        seen[k] = 1;
        collected.push(x);
      }
    }

    add(extractQuestionsLocal().items);
    var docs = collectSameOriginDocs(document, 3, []);
    for (var d = 0; d < docs.length; d++) {
      if (docs[d] !== document) add(extractFromDoc(docs[d]));
    }
    hwPending[reqId] = { add: add };
    broadcastToFrames({ __app: APP, kind: 'hw-extract', reqId: reqId });

    setTimeout(function () {
      delete hwPending[reqId];
      if (!collected.length) {
        setHwStatus('未找到题目(.questionLi)。请确认已打开作业/测验页面，并等待题目加载完成。', true);
        showToast('未找到题目');
        return;
      }
      var out = '# 作业题目提取 (' + new Date().toLocaleDateString() + ')\n\n';
      for (var i = 0; i < collected.length; i++) {
        var q = collected[i];
        out += '## 题目 ' + (i + 1) + ' (ID: ' + (q.qId || (i + 1)) + ')\n' + q.content + '\n\n-------------------\n\n';
      }
      if (copyText(out)) {
        setHwStatus('已提取 ' + collected.length + ' 道题目并复制到剪贴板，直接粘贴到 NotebookLM 即可。', false);
        showToast('已复制 ' + collected.length + ' 道题目');
      } else {
        setHwStatus('已提取 ' + collected.length + ' 道题目，但写入剪贴板失败(请检查浏览器权限)。', true);
      }
    }, 800);
  }

  function setHwStatus(msg, isErr) {
    if (!UI) return;
    UI.refs.hwStatus.textContent = msg;
    UI.refs.hwStatus.style.color = isErr ? '#fca5a5' : '#93c5fd';
  }

  /* ======================================================================
   * 8. 顶层 UI (Shadow DOM 面板)
   * ==================================================================== */

  var UI = null;

  var PANEL_CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.wrap { position: fixed; left: 16px; bottom: 16px; z-index: 2147483600; font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif; color: #e6e9f0; }
.panel { width: 392px; max-width: calc(100vw - 32px); max-height: min(74vh, 660px); display: flex; flex-direction: column; background: #171a21; border: 1px solid #2f3644; border-radius: 12px; box-shadow: 0 12px 36px rgba(0,0,0,.5); overflow: hidden; }
.hidden { display: none !important; }
.head { display: flex; align-items: center; gap: 8px; padding: 9px 12px; background: linear-gradient(90deg,#1f2633,#232a38); border-bottom: 1px solid #2c3342; user-select: none; }
.logo { width: 8px; height: 8px; border-radius: 50%; background: #4ade80; box-shadow: 0 0 8px #4ade80; flex: none; }
.title { font-weight: 600; font-size: 13px; letter-spacing: .2px; }
.ver { font-size: 11px; color: #8b95a7; }
.grow { flex: 1; }
.iconbtn { background: transparent; border: 1px solid #3a4354; color: #b9c2d0; border-radius: 6px; padding: 2px 8px; cursor: pointer; font-size: 12px; }
.iconbtn:hover { background: #2a3242; color: #fff; }
.tabs { display: flex; gap: 6px; padding: 8px 12px 0; background: #171a21; }
.tab { flex: 1; background: #1e232d; color: #9aa4b5; border: 1px solid #2c3342; border-bottom: none; padding: 6px 0; border-radius: 8px 8px 0 0; cursor: pointer; font-size: 12.5px; }
.tab.active { background: #232b3a; color: #fff; box-shadow: inset 0 2px 0 #4f8cff; }
.pane { padding: 10px 12px 6px; overflow: auto; flex: 1; }
.toolbar { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 8px; }
.btn { background: #2a3242; color: #dfe5ef; border: 1px solid #3a4457; border-radius: 7px; padding: 5px 10px; font-size: 12px; cursor: pointer; transition: .12s; font-family: inherit; }
.btn:hover:not(:disabled) { background: #34405a; border-color: #4a5a78; }
.btn:disabled { opacity: .45; cursor: not-allowed; }
.btn.primary { background: #2563eb; border-color: #3b82f6; color: #fff; }
.btn.primary:hover:not(:disabled) { background: #1d4ed8; }
.btn.green { background: #15803d; border-color: #22c55e; color: #fff; }
.btn.green:hover:not(:disabled) { background: #166534; }
.status { font-size: 12px; color: #93a0b4; margin-bottom: 8px; }
.list { display: flex; flex-direction: column; gap: 8px; }
.item { background: #1c212b; border: 1px solid #2b3342; border-radius: 9px; padding: 9px 10px; }
.item .row1 { display: flex; align-items: center; gap: 7px; }
.badge { font-size: 10.5px; font-weight: 700; letter-spacing: .4px; padding: 1px 6px; border-radius: 4px; background: #3b2f63; color: #c4b5fd; flex: none; }
.badge.pdf { background: #5c2b2b; color: #fca5a5; }
.badge.other { background: #2f3b52; color: #93c5fd; }
.name { font-size: 13px; font-weight: 600; color: #f1f4f9; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.meta { margin-top: 3px; font-size: 11.5px; color: #8592a6; word-break: break-all; }
.urlbox { margin-top: 6px; padding: 4px 7px; background: #11151c; border: 1px solid #2a3140; border-radius: 6px; font: 11px/1.4 Consolas, Monaco, monospace; color: #7dd3fc; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; }
.urlbox:hover { border-color: #3f5878; color: #bae6fd; }
.actions { display: flex; gap: 6px; margin-top: 7px; flex-wrap: wrap; }
.actions .btn { padding: 4px 9px; }
.err { margin-top: 5px; font-size: 11.5px; color: #fca5a5; }
.hint { font-size: 12px; color: #9aa7ba; background: #1b2029; border: 1px dashed #33405a; border-radius: 8px; padding: 8px 10px; line-height: 1.7; }
.imgbox { margin-top: 10px; border-top: 1px dashed #2c3342; padding-top: 8px; }
.imghead { font-size: 12px; color: #94a3b8; margin-bottom: 6px; }
.thumbs { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 7px; }
.thumbs img { width: 74px; height: 54px; object-fit: cover; border-radius: 5px; border: 1px solid #2f3a4c; background: #0d1015; }
.thumbmeta { font-size: 11px; color: #7f8da3; background: #141a24; border: 1px solid #263040; border-radius: 5px; padding: 2px 6px; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.foot { padding: 5px 12px 7px; font-size: 11.5px; color: #7dd3fc; min-height: 24px; border-top: 1px solid #232a35; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fab { position: fixed; left: 16px; bottom: 16px; z-index: 2147483600; display: flex; align-items: center; gap: 7px; padding: 9px 14px; border-radius: 999px; border: 1px solid #3b4c6b; background: linear-gradient(135deg,#1f2a3d,#243b5e); color: #e6edf7; font: 600 13px -apple-system,"Microsoft YaHei",sans-serif; cursor: pointer; box-shadow: 0 6px 20px rgba(0,0,0,.45); }
.fab:hover { border-color: #5b83c4; }
.hwdesc { font-size: 12px; color: #94a3b8; margin-bottom: 10px; line-height: 1.7; }
`;

  var PANEL_HTML = `
<div class="wrap">
  <div class="panel" id="panel">
    <div class="head">
      <span class="logo"></span>
      <span class="title">超星提取器</span><span class="ver">v${VERSION}</span>
      <span class="grow"></span>
      <button class="iconbtn" id="btn-min" title="收起到悬浮球">收起</button>
    </div>
    <div class="tabs">
      <button class="tab active" data-tab="ppt">课件 / PPT</button>
      <button class="tab" data-tab="hw">作业题目</button>
    </div>
    <div class="pane" id="pane-ppt">
      <div class="toolbar">
        <button class="btn primary" id="btn-scan">重新扫描</button>
        <button class="btn green" id="btn-dl-all">下载全部原件</button>
        <button class="btn" id="btn-copy-all">复制全部直链</button>
      </div>
      <div class="status" id="status">等待扫描…</div>
      <div class="list" id="list"></div>
      <div class="imgbox" id="imgbox" style="display:none"></div>
    </div>
    <div class="pane hidden" id="pane-hw">
      <div class="hwdesc">提取当前页面中的题目(.questionLi)，自动清洗上下标并格式化为 Markdown，复制后可直接粘贴到 NotebookLM。</div>
      <button class="btn primary" id="btn-hw">📤 提取题目到剪贴板</button>
      <div class="status" id="hw-status" style="margin-top:10px"></div>
    </div>
    <div class="foot" id="foot">就绪</div>
  </div>
  <button class="fab hidden" id="fab">📚 超星提取器</button>
</div>`;

  function showToast(msg, ms) {
    if (!UI) return;
    UI.refs.foot.textContent = msg || '';
    clearTimeout(toastTimer);
    if (ms !== 0) {
      toastTimer = setTimeout(function () { if (UI) UI.refs.foot.textContent = ''; }, ms || 4500);
    }
  }

  function mkBtn(text, cls, onclick) {
    var b = document.createElement('button');
    b.className = cls;
    b.textContent = text;
    b.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      try { onclick(ev); } catch (e) { console.warn('[超星提取器]', e); }
    });
    return b;
  }

  function shouldShowUI() {
    var host = (location.hostname || '').toLowerCase();
    if (/(^|\.)(chaoxing\.com|chaoxing\.cn|xueyinonline\.com)$/.test(host)) return true;
    var href = location.href || '';
    if (/\/mycourse\/|\/mooc|knowledge\/cards|studentstudy|nodedetail|\/exam\/|\/work\//i.test(href)) return true;
    try {
      if (document.querySelector('.questionLi, iframe#iframe, #iframe')) return true;
      if (/超星|学习通|章节/.test(document.title || '')) return true;
    } catch (e) {}
    return false;
  }

  function createUI() {
    var host = document.createElement('div');
    host.id = 'cx-extractor-v2-host';
    host.style.cssText = 'all: initial;';
    document.documentElement.appendChild(host);
    var shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<style>' + PANEL_CSS + '</style>' + PANEL_HTML;

    function $(sel) { return shadow.querySelector(sel); }

    UI = {
      host: host,
      shadow: shadow,
      refs: {
        panel: $('#panel'),
        fab: $('#fab'),
        btnMin: $('#btn-min'),
        btnScan: $('#btn-scan'),
        btnDlAll: $('#btn-dl-all'),
        btnCopyAll: $('#btn-copy-all'),
        btnHw: $('#btn-hw'),
        status: $('#status'),
        list: $('#list'),
        imgbox: $('#imgbox'),
        hwStatus: $('#hw-status'),
        foot: $('#foot'),
        panePpt: $('#pane-ppt'),
        paneHw: $('#pane-hw')
      }
    };

    // 收起 / 展开
    UI.refs.btnMin.addEventListener('click', function () {
      UI.refs.panel.classList.add('hidden');
      UI.refs.fab.classList.remove('hidden');
    });
    UI.refs.fab.addEventListener('click', function () {
      UI.refs.fab.classList.add('hidden');
      UI.refs.panel.classList.remove('hidden');
      scanAll();
    });

    // Tab 切换
    var tabs = shadow.querySelectorAll('.tab');
    for (var i = 0; i < tabs.length; i++) {
      (function (tab) {
        tab.addEventListener('click', function () {
          var name = tab.getAttribute('data-tab');
          for (var j = 0; j < tabs.length; j++) tabs[j].classList.toggle('active', tabs[j] === tab);
          UI.refs.panePpt.classList.toggle('hidden', name !== 'ppt');
          UI.refs.paneHw.classList.toggle('hidden', name !== 'hw');
        });
      })(tabs[i]);
    }

    // 工具栏
    UI.refs.btnScan.addEventListener('click', function () { scanAll(); });
    UI.refs.btnDlAll.addEventListener('click', function () { downloadAllOriginals(); });
    UI.refs.btnCopyAll.addEventListener('click', function () {
      var text = allLinksText();
      if (!text) { showToast('还没有可复制的直链'); return; }
      if (copyText(text)) showToast('已复制全部直链(' + visibleItems().filter(function (it) { return it.download || it.pdf; }).length + ' 条)');
    });

    // 作业
    UI.refs.btnHw.addEventListener('click', function () { doHomeworkExtract(); });
  }

  function render() {
    if (!IS_TOP || !UI) return;
    var refs = UI.refs;
    var items = visibleItems();
    var readyCount = items.filter(function (it) { return !!(it.download || it.pdf); }).length;
    var pendingCount = items.filter(function (it) { return it.state === 'resolving'; }).length;

    // 状态行
    refs.status.textContent = '';
    function appendStatus(text, bold) {
      var sp = document.createElement('span');
      if (bold) sp.style.cssText = 'color:#e6e9f0;font-weight:600';
      sp.textContent = text;
      refs.status.appendChild(sp);
    }
    appendStatus('发现 ');
    appendStatus(String(items.length), true);
    appendStatus(' 个课件');
    if (readyCount) { appendStatus('，已解析 '); appendStatus(String(readyCount), true); appendStatus(' 个可下载'); }
    var unresolved = items.length - readyCount;
    if (unresolved > 0 && !AUTO_RESOLVE) appendStatus('，' + unresolved + ' 个待解析(点「解析直链」才请求)');
    if (pendingCount) appendStatus('，正在解析 ' + pendingCount + ' 个…');
    if (store.images.size) appendStatus('，图片 ' + store.images.size + ' 张');

    // 工具栏按钮状态
    refs.btnDlAll.disabled = readyCount === 0;
    refs.btnCopyAll.disabled = readyCount === 0;

    // 列表
    refs.list.textContent = '';
    if (!items.length) {
      var hint = document.createElement('div');
      hint.className = 'hint';
      hint.innerHTML = '还没有发现可下载的课件。<br>① 确认已打开含 PPT/课件的章节，并让课件在页面中显示出来；<br>② 点「重新扫描」；<br>③ 若播放器只渲染画面、拿不到原件 objectid，可查看下方捕获到的图片兜底。<br>提示：本版本为按需模式，扫描阶段不会自动请求直链。';
      refs.list.appendChild(hint);
    } else {
      for (var i = 0; i < items.length; i++) refs.list.appendChild(renderItem(items[i]));
    }

    // 图片兜底区
    renderImages(refs.imgbox);
  }

  function renderItem(it) {
    var box = document.createElement('div');
    box.className = 'item';

    var row1 = document.createElement('div');
    row1.className = 'row1';
    var ext = itemExt(it);
    var badge = document.createElement('span');
    badge.className = 'badge' + (ext === 'pdf' ? ' pdf' : (ext ? '' : ' other'));
    badge.textContent = (ext || '文件').toUpperCase();
    var name = document.createElement('span');
    name.className = 'name';
    name.textContent = displayName(it);
    name.title = displayName(it);
    row1.appendChild(badge);
    row1.appendChild(name);
    box.appendChild(row1);

    var bits = [];
    if (it.pagenum) bits.push(it.pagenum + ' 页');
    if (it.size) bits.push(fmtSize(it.size));
    if (it.oid) bits.push('ID ' + it.oid.slice(0, 8) + '…');
    if (it.source) bits.push(it.source);
    if (bits.length) {
      var meta = document.createElement('div');
      meta.className = 'meta';
      meta.textContent = bits.join(' · ');
      box.appendChild(meta);
    }

    var link = it.download || it.pdf || '';
    if (link) {
      var ub = document.createElement('div');
      ub.className = 'urlbox';
      ub.textContent = link;
      ub.title = '点击复制直链\n' + link;
      ub.addEventListener('click', function () {
        if (copyText(link)) showToast('已复制直链');
      });
      box.appendChild(ub);
    }

    if (it.state === 'resolving') {
      var st = document.createElement('div');
      st.className = 'meta';
      st.textContent = '正在通过 /ananas/status 接口解析直链…';
      box.appendChild(st);
    }

    var actions = document.createElement('div');
    actions.className = 'actions';
    if (it.download || it.pdf) {
      var b1 = mkBtn(it.download ? '⬇ 下载原文件' : '⬇ 下载 PDF', 'btn primary', function () { downloadItem(it, false); });
      b1.disabled = !!it.busy;
      actions.appendChild(b1);

      if (it.pdf) {
        var b2 = mkBtn('⬇ PDF 版 (适配 NotebookLM)', 'btn', function () { downloadItem(it, true); });
        b2.disabled = !!it.busy;
        actions.appendChild(b2);
      }
      actions.appendChild(mkBtn('复制直链', 'btn', function () {
        if (copyText(it.download || it.pdf)) showToast('已复制直链');
      }));
    } else if (it.state === 'resolving') {
      var br = mkBtn('正在解析直链…', 'btn', function () {});
      br.disabled = true;
      actions.appendChild(br);
    } else if (it.state === 'error' || it.state === 'empty') {
      actions.appendChild(mkBtn('重试解析', 'btn', function () {
        it.error = '';
        resolveOneForUser(it);
      }));
    } else {
      // 按需模式：默认不自动解析，只有用户点了才请求 /ananas/status
      var bp = mkBtn('🔗 解析直链', 'btn primary', function () { resolveOneForUser(it); });
      bp.disabled = !!it.busy;
      actions.appendChild(bp);
    }
    if (actions.children.length) box.appendChild(actions);

    if (it.error && !(it.download || it.pdf)) {
      var err = document.createElement('div');
      err.className = 'err';
      err.textContent = it.error;
      box.appendChild(err);
    }
    return box;
  }

  function shortUrl(u) {
    try { var x = new URL(u); return x.hostname + x.pathname.slice(-28); } catch (e) { return String(u).slice(-36); }
  }

  function renderImages(imgbox) {
    imgbox.textContent = '';
    var imgs = sortedImages();
    if (!imgs.length && !store.canvasCount) {
      imgbox.style.display = 'none';
      return;
    }
    // 图片是兜底：默认只留一行折叠条，不占画面；点了才展开缩略图（展开时才真正加载 <img>，不发额外请求）
    var open = !!imgbox.getAttribute('data-open');
    var summary = '🖼 兜底图片 ' + imgs.length + ' 张' + (store.canvasCount ? ' · canvas × ' + store.canvasCount : '');
    var head = document.createElement('div');
    head.className = 'imghead fold';
    head.style.cssText = 'display:flex;align-items:center;gap:6px;cursor:pointer;user-select:none;';
    head.innerHTML = '<span class="tri">' + (open ? '▾' : '▸') + '</span><span>' + summary + '</span>' +
      '<span style="margin-left:auto;font-size:11px;color:#64748b">' + (open ? '收起' : '点击展开') + '</span>';
    head.title = '图片是兜底手段：点击展开后才显示缩略图 / 下载 / 复制链接';
    head.addEventListener('click', function () {
      if (open) imgbox.removeAttribute('data-open');
      else imgbox.setAttribute('data-open', '1');
      renderImages(imgbox);
    });
    imgbox.appendChild(head);
    imgbox.style.display = '';
    if (!open) return;

    if (imgs.length) {
      var wrap = document.createElement('div');
      wrap.className = 'thumbs';
      for (var i = 0; i < imgs.length && i < 6; i++) {
        var im = imgs[i];
        var el = document.createElement('img');
        el.src = im.url;
        el.loading = 'lazy';
        el.alt = '';
        el.title = (im.w && im.h ? im.w + '×' + im.h + '  ' : '') + im.url;
        wrap.appendChild(el);
      }
      imgbox.appendChild(wrap);

      var acts = document.createElement('div');
      acts.className = 'actions';
      acts.appendChild(mkBtn('下载全部图片', 'btn', function () { downloadAllImages(); }));
      acts.appendChild(mkBtn('复制图片链接', 'btn', function () {
        var t = sortedImages().map(function (x) { return x.url; }).join('\n');
        if (copyText(t)) showToast('已复制 ' + sortedImages().length + ' 条图片链接');
      }));
      imgbox.appendChild(acts);
    }

    if (store.canvasCount) {
      var acts2 = document.createElement('div');
      acts2.className = 'actions';
      acts2.appendChild(mkBtn('保存当前渲染画面 (canvas × ' + store.canvasCount + ')', 'btn', function () { exportCanvasNow(); }));
      imgbox.appendChild(acts2);
    }
  }

  function scheduleRender() {
    if (!IS_TOP) return;
    if (renderTimer) return;
    renderTimer = setTimeout(function () {
      renderTimer = null;
      try { render(); } catch (e) { console.warn('[超星提取器] 渲染失败', e); }
    }, 80);
  }

  /* ---------------------- 扫描与生命周期 ---------------------- */

  function scanAll() {
    if (!IS_TOP || !UI) return;
    try { scanDom('页面扫描'); } catch (e) {}
    try { mergeSnapshot(localSnapshot()); } catch (e) {}
    broadcastToFrames({ __app: APP, kind: 'scan' });
    scheduleResolve();
    scheduleRender();
    showToast('已扫描页面与子框架' + (AUTO_RESOLVE ? '，正在解析课件直链…' : '（按需模式：点课件上的「解析直链」或「下载」才会请求直链）'), 2500);
  }

  function resetStore() {
    store.items.clear();
    store.images.clear();
    store.frameSnaps.clear();
    store.canvasCount = 0;
    local.objectids.clear();
    local.statuses.clear();
    local.links.clear();
    local.images.clear();
    local.canvases = 0;
    scheduleRender();
  }

  function initTop() {
    if (!IS_TOP || UI) return;
    if (!shouldShowUI()) return;
    createUI();
    try {
      var debugApi = {
        version: VERSION, scan: scanAll, items: visibleItems, store: store,
        // 按需解析：控制台可 __cxExtractor.resolve('5cb86d3a...') 手动解析某个课件
        resolve: function (oid) { var it = store.items.get(String(oid).toLowerCase()); return it ? resolveOneForUser(it) : Promise.resolve(); },
        resolveAll: function () { AUTO_RESOLVE = true; scheduleResolve(); }
      };
      window.__cxExtractor = debugApi;
      if (PAGE && PAGE !== window) PAGE.__cxExtractor = debugApi;
    } catch (e) {}
    scanAll();
    setTimeout(scanAll, 1800);
    setTimeout(scanAll, 4200);
    console.log('[超星提取器] v' + VERSION + ' 已加载，控制台可用 __cxExtractor.scan() 手动扫描');
  }

  /* ======================================================================
   * 9. 启动
   * ==================================================================== */

  try { hookNetwork(); } catch (e) {}

  if (IS_TOP) {
    var boot = function () {
      setTimeout(function () {
        try { initTop(); } catch (e) { console.warn('[超星提取器] 初始化失败', e); }
      }, 300);
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', boot, { once: true });
    } else {
      boot();
    }

    // SPA 路由变化监听
    var lastHref = location.href;
    setInterval(function () {
      if (location.href === lastHref) return;
      lastHref = location.href;
      if (!UI) {
        try { initTop(); } catch (e) {}
      } else {
        resetStore();
        setTimeout(scanAll, 600);
        setTimeout(scanAll, 2600);
      }
    }, 1000);
  }
})();
