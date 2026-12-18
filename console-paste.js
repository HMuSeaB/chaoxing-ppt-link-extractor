// 超星课件直链提取器 · 控制台粘贴版（由 超星课件直链提取器-1.0.2.user.js 自动生成）
// 用法：在章节学习页按 F12 → Console → 粘贴本文件全部内容 → 回车
(function () {
  window.__CXP_CONSOLE_MODE = true;
  if (typeof window.GM_xmlhttpRequest !== 'function') {
    window.GM_xmlhttpRequest = function (opt) {
      var init = { method: opt.method || 'GET', credentials: opt.withCredentials ? 'include' : 'omit' };
      fetch(opt.url, init).then(function (r) {
        if (!r.ok) { if (opt.onload) opt.onload({ status: r.status, responseText: '', response: null }); return; }
        if (opt.responseType === 'blob') {
          return r.blob().then(function (b) { if (opt.onload) opt.onload({ status: r.status, response: b, responseText: '' }); });
        }
        return r.text().then(function (t) { if (opt.onload) opt.onload({ status: r.status, responseText: t, response: t }); });
      }).catch(function (e) { if (opt.onerror) opt.onerror(e); });
    };
  }
  if (typeof window.GM_setClipboard !== 'function') {
    window.GM_setClipboard = function (t) {
      try { window.__lastClip = String(t); navigator.clipboard.writeText(String(t)).catch(function () {}); } catch (e) {}
    };
  }
})();
(function () {
  'use strict';

  var REFERER = 'https://mooc1.chaoxing.com/ananas/modules/pdf/index.html';
  var OID_RE = /^[0-9a-f]{16,40}$/i;
  var DOC_RE = /^(pptx?|ppsx?|pps|dps|pdf|docx?|wps|xlsx?|et|txt)$/i;
  var SKIP_RE = /^(mp4|m4v|mov|avi|mkv|flv|wmv|webm|mp3|wav|aac|flac|ogg|m4a|jpg|jpeg|png|gif|webp|bmp|svg|zip|rar|7z|exe|apk)$/i;

  var PAGE = (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window;

  // 不依赖 window.top === window.self 判断顶层：Tampermonkey 沙盒里 window / unsafeWindow 是代理对象，
  // 代理对象之间的 === 比较并不可靠，之前在顶层也可能判成 false 导致脚本静默退出、看不到面板。
  // 这里直接按 URL 路径判断：只在「章节学习页」挂面板；cards / pdf / pan-yz / wps 等子 iframe 的路径都不同。
  var IS_STUDY_PAGE = /studentstudy/i.test(location.pathname || '');
  if (!IS_STUDY_PAGE) return;

  console.log('[超星课件直链] v1.0.2 脚本已加载:', location.href);

  /* ===================== 工具函数 ===================== */

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function isHttp(u) { return typeof u === 'string' && /^https?:\/\//i.test(u.trim()); }

  // 超星 status 接口有时返回 http://d0.cldisk.com/... ，统一升级为 https，避免混合内容被拦
  function normUrl(u) {
    if (typeof u !== 'string') return '';
    u = u.trim();
    if (!/^https?:\/\//i.test(u)) return '';
    if (/^http:\/\//i.test(u) && /^http:\/\/[^/]*(cldisk\.com|chaoxing\.com)/i.test(u)) u = 'https://' + u.slice(7);
    return u;
  }

  function extOf(name) {
    var m = String(name || '').trim().match(/\.([a-z0-9]{1,5})(?:$|[?#])/i);
    return m ? m[1].toLowerCase() : '';
  }

  function fmtSize(n) {
    n = Number(n) || 0;
    if (!n) return '';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
  }

  function copyText(text) {
    try { GM_setClipboard(String(text), 'text'); return true; } catch (e) {}
    try { if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(String(text)); return true; } } catch (e2) {}
    return false;
  }

  function gmGet(url, opts) {
    opts = opts || {};
    return new Promise(function (resolve, reject) {
      try {
        GM_xmlhttpRequest({
          method: 'GET',
          url: url,
          headers: opts.headers || {},
          responseType: opts.responseType || 'text',
          timeout: opts.timeout || 30000,
          withCredentials: !!opts.withCredentials,
          onload: function (res) {
            if (res.status >= 200 && res.status < 300) { resolve(res); return; }
            var e = new Error('HTTP ' + res.status);
            e.status = res.status;
            reject(e);
          },
          onerror: function () { var e = new Error('网络错误'); e.code = 'network'; reject(e); },
          ontimeout: function () { var e = new Error('请求超时'); e.code = 'network'; reject(e); }
        });
      } catch (e) { reject(e); }
    });
  }

  function statusBase() {
    return /^mooc1\./i.test(location.hostname || '') ? location.origin : 'https://mooc1.chaoxing.com';
  }

  /* ===================== 数据与扫描 ===================== */

  var items = new Map(); // objectid -> item
  var resolving = false;
  var rescanTimer = null;

  function parseData(raw) {
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (e) {}
    try { return JSON.parse(decodeURIComponent(raw)); } catch (e2) {}
    return null;
  }

  function addItem(oid, meta) {
    if (!oid || !OID_RE.test(String(oid))) return;
    oid = String(oid).toLowerCase();
    var it = items.get(oid);
    if (!it) {
      it = { oid: oid, name: '', ext: '', size: 0, pagenum: '', download: '', pdf: '', state: 'pending', error: '', busy: false };
      items.set(oid, it);
    }
    if (meta) {
      if (!it.name && (meta.name || meta.title)) it.name = meta.name || meta.title;
      if (!it.ext && (meta.type || meta.suffix)) it.ext = String(meta.type || meta.suffix).replace(/^\./, '').toLowerCase();
      if (!it.size && meta.size) it.size = Number(meta.size) || 0;
      if (!it.pagenum && meta.pagenum) it.pagenum = String(meta.pagenum);
    }
    if (!it.ext) it.ext = extOf(it.name);
    if (it.ext && SKIP_RE.test(it.ext)) items.delete(oid); // 视频/音频/图片等忽略
  }

  function collectDocs(root, depth, out) {
    out = out || [];
    if (!root || out.indexOf(root) !== -1) return out;
    out.push(root);
    if (depth <= 0) return out;
    var frames;
    try { frames = root.querySelectorAll('iframe'); } catch (e) { return out; }
    for (var i = 0; i < frames.length; i++) {
      var d = null;
      try { d = frames[i].contentDocument; } catch (e) { d = null; }
      if (d && d.documentElement) collectDocs(d, depth - 1, out);
    }
    return out;
  }

  function scanDoc(doc) {
    var n = 0;

    // 1) 经典附件元素： <iframe class="ans-attach-online ..." objectid="..." data='{"objectid":"...","name":"...","type":".pptx",...}'>
    var nodes;
    try { nodes = doc.querySelectorAll('iframe[objectid], iframe[data], [data-objectid], [objectid]'); } catch (e) { nodes = []; }
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var oid = el.getAttribute('objectid') || el.getAttribute('data-objectid') || '';
      var raw = el.getAttribute('data');
      var obj = (raw && raw.indexOf('objectid') !== -1) ? parseData(raw) : null;
      if (obj) {
        oid = oid || obj.objectid || obj.objectId || '';
        addItem(oid, { name: obj.name || obj.title || '', type: obj.type || obj.suffix || '', size: obj.size || obj.length, pagenum: obj.pagenum });
        n++;
      } else if (oid && OID_RE.test(oid)) {
        addItem(oid, { name: el.getAttribute('data-name') || el.getAttribute('title') || '', type: el.getAttribute('type') || '' });
        n++;
      }
    }

    // 2) 播放器页面里的全局变量（ananas/modules/pdf: window.data / curObjectId；pan-yz: window.fileinfo）
    try {
      var w = doc.defaultView;
      if (w) {
        var d = null;
        try { d = w.data; } catch (e1) {}
        if (d && typeof d === 'object' && (d.objectid || d.objectId)) {
          addItem(d.objectid || d.objectId, { name: d.name || d.title || '', type: d.type || '', size: d.size, pagenum: d.pagenum });
          n++;
        }
        var coid = '';
        try { coid = w.curObjectId || ''; } catch (e2) {}
        if (coid && OID_RE.test(coid)) { addItem(coid, {}); n++; }
        try {
          var fi = w.fileinfo;
          if (fi && typeof fi === 'object' && (fi.objectId || fi.objectid)) {
            var fid = String(fi.objectId || fi.objectid).toLowerCase();
            addItem(fid, { name: fi.name || '', type: fi.suffix || '', size: fi.filesize });
            var fit = items.get(fid);
            if (fit && !fit.download && isHttp(fi.download)) { fit.download = normUrl(fi.download); fit.state = 'ready'; }
            n++;
          }
        } catch (e3) {}
      }
    } catch (e) {}

    // 3) 兜底：本 frame 没找到时，从 HTML 源码里找 objectid
    if (!n) {
      try {
        var html = doc.documentElement ? doc.documentElement.outerHTML : '';
        if (html && html.indexOf('objectid') !== -1) {
          var re = /objectid["']?\s*[:=]\s*["']?([0-9a-f]{16,40})/gi, m;
          while ((m = re.exec(html))) { addItem(m[1], {}); n++; }
        }
      } catch (e) {}
    }
    return n;
  }

  function scanAllDocs() {
    var docs = collectDocs(document, 4, []);
    for (var i = 0; i < docs.length; i++) {
      try { scanDoc(docs[i]); } catch (e) {}
    }
  }

  function visibleItems() {
    return Array.from(items.values()).filter(function (it) {
      if (it.ext && SKIP_RE.test(it.ext)) return false;
      if (it.ext && !DOC_RE.test(it.ext) && !(it.download || it.pdf)) return false;
      return true;
    });
  }

  function displayName(it) {
    var n = it.name || '';
    if (!n) n = it.oid ? ('课件 ' + it.oid.slice(0, 8)) : '未命名课件';
    if (it.ext && !/\.[a-z0-9]{1,5}$/i.test(n)) n += '.' + it.ext;
    return n;
  }

  /* ===================== 解析 /ananas/status ===================== */

  function resolveOne(it) {
    var url = statusBase() + '/ananas/status/' + encodeURIComponent(it.oid) + '?flag=normal&_dc=' + Date.now();
    return gmGet(url, { headers: { Referer: REFERER }, timeout: 20000, withCredentials: true }).then(function (res) {
      var j = {};
      try { j = JSON.parse(res.responseText || '{}'); } catch (e) { throw new Error('状态接口返回的不是 JSON'); }
      if (j.data && typeof j.data === 'object' && (j.data.download || j.data.pdf)) j = j.data;
      if (j.filename && !it.name) it.name = j.filename;
      if (j.filename && !it.ext) it.ext = extOf(j.filename);
      if (j.suffix && !it.ext) it.ext = String(j.suffix).replace(/^\./, '').toLowerCase();
      if (j.length && !it.size) it.size = Number(j.length) || 0;
      if (j.pagenum && !it.pagenum) it.pagenum = String(j.pagenum);
      if (isHttp(j.download)) it.download = normUrl(j.download);
      if (isHttp(j.pdf)) it.pdf = normUrl(j.pdf);
      if (it.download || it.pdf) {
        it.state = 'ready';
        it.error = '';
      } else {
        it.state = 'empty';
        it.error = '接口未返回下载地址';
      }
    }).catch(function (e) {
      it.state = 'error';
      it.error = '解析失败: ' + ((e && e.message) || e);
    });
  }

  function resolvePending() {
    if (resolving) return Promise.resolve();
    resolving = true;

    function loop() {
      var queue = visibleItems().filter(function (it) { return it.state === 'pending'; });
      if (!queue.length) {
        resolving = false;
        render();
        return Promise.resolve();
      }
      var idx = 0;
      function next() {
        if (idx >= queue.length) return loop();
        var it = queue[idx++];
        it.state = 'resolving';
        render();
        return resolveOne(it).then(function () {
          return sleep(200);
        }).then(next);
      }
      return next();
    }
    return loop();
  }

  function refresh(manual) {
    scanAllDocs();
    render();
    resolvePending().then(function () {
      render();
      if (manual) toast('已重新扫描');
    });
  }

  /* ===================== 下载 ===================== */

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
    var head = '';
    try { head = new TextDecoder('utf-8').decode(u8.slice(0, 64)); } catch (e) {}
    var html = /^\s*(?:<!doctype\s+html|<html|<head|<body|<\?xml)/i.test(head.replace(/\u0000/g, ''));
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
    var n = (it.name || ('课件_' + it.oid.slice(0, 8))).trim();
    n = n.replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').replace(/\.(pptx?|ppsx?|pdf|docx?|xlsx?|wps|dps|et)$/i, '').replace(/[. ]+$/g, '');
    return n.slice(0, 120) || '课件';
  }

  // 页面上下文 fetch：cldisk 的 CDN 响应带 Access-Control-Allow-Origin: *，
  // 浏览器会自动带上 Referer(https://mooc1.chaoxing.com/)，CDN 才放行(无 Referer 会 403)。
  // 必须 credentials: 'omit'，否则 ACAO:* + 携带凭据会被浏览器 CORS 拦截(表现为“网络错误”)。
  function pageFetchBlob(url) {
    return fetch(url, { method: 'GET', credentials: 'omit', redirect: 'follow' }).then(function (r) {
      if (!r.ok) { var e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
      return r.blob();
    });
  }

  // 兜底：GM_xmlhttpRequest（不带凭据，避免 ACAO:* 与凭据冲突；先不带 Referer，再带 Referer）
  function gmFetchBlob(url, withReferer) {
    var headers = withReferer ? { Referer: REFERER } : {};
    return gmGet(url, { responseType: 'blob', timeout: 180000, headers: headers, withCredentials: false }).then(function (res) {
      return res.response;
    });
  }

  function fetchBlob(url, name) {
    return pageFetchBlob(url).catch(function () {
      return gmFetchBlob(url, false).catch(function () { return gmFetchBlob(url, true); });
    }).then(function (blob) {
      if (!(blob instanceof Blob)) {
        try { blob = new Blob([blob]); } catch (e) { throw new Error('响应不是文件'); }
      }
      if (!blob.size) throw new Error('文件为空');
      return blob.slice(0, 1024).arrayBuffer().then(function (buf) {
        var magic = detectMagic(new Uint8Array(buf));
        if (magic.html && !magic.pdf) throw new Error('服务器返回了网页(可能登录失效或直链过期)');
        var finalName = name;
        var ext = extOf(name);
        if (magic.pdf) {
          if (ext !== 'pdf') finalName = name.replace(/\.[^.]+$/, '') + '.pdf';
        } else if (ext === 'pptx' || ext === 'docx' || ext === 'xlsx') {
          if (!(magic.zip || magic.ole)) throw new Error('文件头校验失败(不是有效的 ' + ext.toUpperCase() + ')');
        } else if (ext === 'ppt' || ext === 'doc' || ext === 'xls' || ext === 'wps' || ext === 'dps' || ext === 'et') {
          if (!(magic.ole || magic.zip)) throw new Error('文件头校验失败(不是有效的 ' + ext.toUpperCase() + ')');
        }
        saveBlob(blob, finalName);
        return { name: finalName, size: blob.size };
      });
    });
  }

  function downloadItem(it, preferPdf) {
    if (!it || it.busy) return;
    var base = safeBaseName(it);
    var ext = it.ext || 'bin';
    var list = [];
    if (preferPdf) {
      if (it.pdf) list.push({ url: it.pdf, name: base + '.pdf' });
      else if (it.download) list.push({ url: it.download, name: base + '.' + (ext || 'pdf') });
    } else {
      if (it.download) list.push({ url: it.download, name: base + '.' + (ext === 'pdf' ? 'pdf' : ext) });
      if (it.pdf && it.pdf !== it.download) list.push({ url: it.pdf, name: base + '.pdf' });
    }
    if (!list.length) { toast('没有可用链接'); return; }
    it.busy = true;
    it.error = '';
    render();

    var i = 0;
    function next() {
      if (i >= list.length) { it.busy = false; render(); return; }
      var c = list[i++];
      toast('下载中: ' + c.name, 0);
      fetchBlob(c.url, c.name).then(function (out) {
        toast('已保存: ' + out.name + ' (' + fmtSize(out.size) + ')', 8000);
        it.busy = false;
        render();
      }).catch(function (e) {
        if (i < list.length) { next(); return; } // 原文件失败自动尝试 PDF
        if (window.__CXP_CONSOLE_MODE) {
          try { window.open(c.url, '_blank'); } catch (e2) {}
          toast('下载失败，已在新标签打开直链；如未自动下载可复制到下载器', 9000);
        }
        it.error = '下载失败: ' + ((e && e.message) || e);
        toast(it.error, 8000);
        it.busy = false;
        render();
      });
    }
    next();
  }

  /* ===================== UI ===================== */

  var UI = null;
  var toastTimer = null;

  var CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.wrap { position: fixed; left: 16px; bottom: 16px; z-index: 2147483600; font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif; color: #e6e9f0; }
.panel { width: 380px; max-width: calc(100vw - 32px); max-height: 70vh; display: flex; flex-direction: column; background: #171a21; border: 1px solid #2f3644; border-radius: 12px; box-shadow: 0 12px 36px rgba(0,0,0,.5); overflow: hidden; }
.head { display: flex; align-items: center; gap: 8px; padding: 9px 12px; background: #1f2633; border-bottom: 1px solid #2c3342; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: #4ade80; box-shadow: 0 0 8px #4ade80; flex: none; }
.title { font-weight: 600; font-size: 13px; }
.ver { font-size: 11px; color: #8b95a7; }
.grow { flex: 1; }
.mini { background: #2a3242; color: #dfe5ef; border: 1px solid #3a4457; border-radius: 6px; padding: 3px 9px; font-size: 12px; cursor: pointer; }
.mini:hover { background: #34405a; }
.body { padding: 10px 12px; overflow: auto; }
.status { font-size: 12px; color: #93a0b4; margin-bottom: 8px; }
.list { display: flex; flex-direction: column; gap: 8px; }
.item { background: #1c212b; border: 1px solid #2b3342; border-radius: 9px; padding: 9px 10px; }
.row { display: flex; align-items: center; gap: 7px; }
.badge { font-size: 10.5px; font-weight: 700; letter-spacing: .4px; padding: 1px 6px; border-radius: 4px; background: #3b2f63; color: #c4b5fd; flex: none; }
.badge.pdf { background: #5c2b2b; color: #fca5a5; }
.name { font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.meta { margin-top: 3px; font-size: 11.5px; color: #8592a6; word-break: break-all; }
.url { margin-top: 6px; padding: 4px 7px; background: #11151c; border: 1px solid #2a3140; border-radius: 6px; font: 11px/1.4 Consolas, Monaco, monospace; color: #7dd3fc; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; }
.url:hover { border-color: #3f5878; color: #bae6fd; }
.acts { display: flex; gap: 6px; margin-top: 7px; flex-wrap: wrap; }
.btn { background: #2a3242; color: #dfe5ef; border: 1px solid #3a4457; border-radius: 7px; padding: 4px 9px; font-size: 12px; cursor: pointer; font-family: inherit; }
.btn:hover:not(:disabled) { background: #34405a; }
.btn:disabled { opacity: .45; cursor: not-allowed; }
.btn.primary { background: #2563eb; border-color: #3b82f6; color: #fff; }
.btn.primary:hover:not(:disabled) { background: #1d4ed8; }
.err { margin-top: 5px; font-size: 11.5px; color: #fca5a5; }
.empty { font-size: 12px; color: #9aa7ba; background: #1b2029; border: 1px dashed #33405a; border-radius: 8px; padding: 8px 10px; line-height: 1.7; }
.foot { padding: 5px 12px 7px; font-size: 11.5px; color: #7dd3fc; min-height: 24px; border-top: 1px solid #232a35; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
`;

  var HTML = `
<div class="wrap">
  <div class="panel" id="panel">
    <div class="head">
      <span class="dot"></span>
      <span class="title">超星课件直链</span>
      <span class="ver">v1.0.2</span>
      <span class="grow"></span>
      <button class="mini" id="btn-refresh">重新扫描</button>
    </div>
    <div class="body">
      <div class="status" id="status">扫描中…</div>
      <div class="list" id="list"></div>
    </div>
    <div class="foot" id="foot"></div>
  </div>
</div>`;

  function toast(msg, ms) {
    if (!UI) return;
    UI.foot.textContent = msg || '';
    clearTimeout(toastTimer);
    if (ms !== 0) toastTimer = setTimeout(function () { if (UI) UI.foot.textContent = ''; }, ms || 4500);
  }

  function createUI() {
    var host = document.createElement('div');
    host.id = 'cx-ppt-link-host';
    host.style.cssText = 'all: initial;';
    (document.documentElement || document.body).appendChild(host);
    var shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<style>' + CSS + '</style>' + HTML;
    // 关键定位样式用 CSSOM 再设一遍：即使页面 CSP 禁用了内联 <style>，面板也能固定在左下角显示
    try {
      var wrap = shadow.querySelector('.wrap');
      if (wrap) {
        var ws = wrap.style;
        ws.position = 'fixed'; ws.left = '16px'; ws.bottom = '16px'; ws.zIndex = '2147483600';
        ws.fontFamily = '-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif';
        ws.fontSize = '13px'; ws.lineHeight = '1.5'; ws.color = '#e6e9f0';
      }
      var panel = shadow.querySelector('.panel');
      if (panel) {
        var ps = panel.style;
        ps.width = '380px'; ps.maxWidth = 'calc(100vw - 32px)'; ps.maxHeight = '70vh';
        ps.display = 'flex'; ps.flexDirection = 'column';
        ps.background = '#171a21'; ps.border = '1px solid #2f3644'; ps.borderRadius = '12px';
        ps.boxShadow = '0 12px 36px rgba(0,0,0,.5)'; ps.overflow = 'hidden';
      }
    } catch (e) {}
    UI = {
      host: host,
      shadow: shadow,
      status: shadow.querySelector('#status'),
      list: shadow.querySelector('#list'),
      foot: shadow.querySelector('#foot'),
      refresh: shadow.querySelector('#btn-refresh')
    };
    UI.refresh.addEventListener('click', function () { refresh(true); });
    UI.list.addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('button[data-act]') : null;
      if (!btn) return;
      var oid = btn.getAttribute('data-oid');
      var it = items.get(oid);
      if (!it) return;
      var act = btn.getAttribute('data-act');
      if (act === 'dl') downloadItem(it, false);
      else if (act === 'pdf') downloadItem(it, true);
      else if (act === 'retry') {
        it.state = 'pending';
        it.error = '';
        resolvePending();
        render();
      }
      else if (act === 'copy') {
        var link = it.download || it.pdf;
        if (link && copyText(link)) toast('已复制直链');
      }
    });
  }

  function render() {
    if (!UI) return;
    var list = visibleItems();
    var ready = list.filter(function (it) { return !!(it.download || it.pdf); });
    var pending = list.filter(function (it) { return it.state === 'pending' || it.state === 'resolving'; });
    UI.status.textContent = '发现 ' + list.length + ' 个课件' +
      (ready.length ? '，' + ready.length + ' 个已解析' : '') +
      (pending.length ? '，解析中 ' + pending.length + ' 个…' : '');

    UI.list.textContent = '';
    if (!list.length) {
      var e = document.createElement('div');
      e.className = 'empty';
      e.textContent = '还没有发现课件。请确认已进入含 PPT/课件的章节页并等课件显示出来，然后点右上角「重新扫描」。';
      UI.list.appendChild(e);
      return;
    }
    for (var i = 0; i < list.length; i++) UI.list.appendChild(renderItem(list[i]));
  }

  function renderItem(it) {
    var box = document.createElement('div');
    box.className = 'item';

    var row = document.createElement('div');
    row.className = 'row';
    var badge = document.createElement('span');
    badge.className = 'badge' + (it.ext === 'pdf' ? ' pdf' : '');
    badge.textContent = (it.ext || '文件').toUpperCase();
    var name = document.createElement('span');
    name.className = 'name';
    name.textContent = displayName(it);
    name.title = displayName(it);
    row.appendChild(badge);
    row.appendChild(name);
    box.appendChild(row);

    var bits = [];
    if (it.pagenum) bits.push(it.pagenum + ' 页');
    if (it.size) bits.push(fmtSize(it.size));
    bits.push('ID ' + it.oid.slice(0, 8) + '…');
    var meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = bits.join(' · ');
    box.appendChild(meta);

    var link = it.download || it.pdf || '';
    if (link) {
      var ub = document.createElement('div');
      ub.className = 'url';
      ub.textContent = link;
      ub.title = '点击复制直链\n' + link;
      ub.addEventListener('click', function () { if (copyText(link)) toast('已复制直链'); });
      box.appendChild(ub);
    }

    if (it.state === 'pending' || it.state === 'resolving') {
      var st = document.createElement('div');
      st.className = 'meta';
      st.textContent = '正在解析直链…';
      box.appendChild(st);
    }

    var acts = document.createElement('div');
    acts.className = 'acts';
    if (it.download || it.pdf) {
      var b1 = mkBtn((it.download ? '⬇ 下载原文件' : '⬇ 下载 PDF') + (it.busy ? ' …' : ''), 'btn primary', it.oid, 'dl');
      b1.disabled = !!it.busy;
      acts.appendChild(b1);
      if (it.pdf) {
        var b2 = mkBtn('⬇ 下载 PDF 版', 'btn', it.oid, 'pdf');
        b2.disabled = !!it.busy;
        acts.appendChild(b2);
      }
      acts.appendChild(mkBtn('复制直链', 'btn', it.oid, 'copy'));
    } else if (it.state === 'error' || it.state === 'empty') {
      var b3 = mkBtn('重试解析', 'btn', it.oid, 'retry');
      acts.appendChild(b3);
    }
    if (acts.children.length) box.appendChild(acts);

    if (it.error) {
      var err = document.createElement('div');
      err.className = 'err';
      err.textContent = it.error;
      box.appendChild(err);
    }
    return box;
  }

  function mkBtn(text, cls, oid, act) {
    var b = document.createElement('button');
    b.className = cls;
    b.textContent = text;
    b.setAttribute('data-oid', oid);
    b.setAttribute('data-act', act);
    return b;
  }

  /* ===================== 启动 ===================== */

  function start() {
    if (UI || !IS_STUDY_PAGE) return;
    try {
      createUI();
    } catch (e) {
      console.error('[超星课件直链] 创建面板失败:', e);
      return;
    }
    try { if (PAGE && PAGE !== window) PAGE.__cxPptLink = { refresh: refresh, items: visibleItems }; window.__cxPptLink = { refresh: refresh, items: visibleItems }; window.__cxPptLinkReady = true; } catch (e) {}
    console.log('[超星课件直链] 面板已创建，开始扫描课件…');
    refresh(false);
    // 播放器/iframe 加载有延迟，多补几次自动扫描
    setTimeout(function () { refresh(false); }, 1500);
    setTimeout(function () { refresh(false); }, 4000);
    setTimeout(function () { refresh(false); }, 8000);
    // 新版章节页是 SPA，重渲染可能把宿主节点移除，定时补回
    setInterval(function () {
      try {
        if (UI && UI.host && !document.documentElement.contains(UI.host)) {
          (document.documentElement || document.body).appendChild(UI.host);
        }
      } catch (e) {}
    }, 2000);
  }

  function boot() {
    try { start(); } catch (e) { console.error('[超星课件直链] 启动失败:', e); }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
