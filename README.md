# 超星课件直链提取器 (PPT / PPTX / PDF)

在超星 / 学习通**章节学习页**（`mooc1.chaoxing.com/mycourse/studentstudy?...`）提取课件附件的官方直链：

- **原文件直链**（教师上传的 `.pptx` / `.ppt` / `.pdf` 原始文件，走 `d0.cldisk.com` 签名下载）
- **PDF 版直链**（超星转换的 PDF，走 `s3.cldisk.com`，NotebookLM 可直接上传）

左下角出现一个深色小面板，一键下载或复制直链。不包含作业提取、不劫持页面请求，脚本只有 600 多行。

> 适配新版「章节详情」页（WPS WebOffice / 超星 pan-yz 播放器都能用），因为 `objectid` 一直在 `knowledge/cards` 的附件 iframe 上：
> `<iframe class="ans-attach-online insertdoc-online-ppt" objectid="5cb86d3a..." data='{"objectid":"...","name":"动力法测转动惯量3-修改(1).pptx","type":".pptx","size":1441372,"pagenum":"10"}'>`

## 合并版：超星作业与课件提取器 2.1.0（按需模式）

本仓库的 `extras/chaoxing-homework-courseware.user.js` 是「超星作业与课件提取器 (适配 NotebookLM)」2.1.0：

- 除了本目录的 1.0.2（只扫附件 iframe、点按钮才解析），它多了：作业题目提取（`.questionLi` → Markdown 复制到剪贴板，适配 NotebookLM）、网络嗅探、跨 frame 消息；
- **2.1.0 起默认按需**：打开章节页只做零请求的 DOM 发现（只读附件 iframe 的 `data`，不扫 React 数据树、不自动请求 `/ananas/status`），面板里每个课件显示「🔗 解析直链」，点了才解析那一个；同一个 objectid 10 分钟内不重复请求；
- 图片区是兜底：默认只显示一行折叠条「▸ 🖼 兜底图片 N 张」，点了才展开缩略图 / 下载 / 复制链接；
- 下载课件与 1.0.2 一致：先页面 `fetch(url, { credentials: 'omit' })` 拿 blob，失败再回退 `GM_xmlhttpRequest`。

## 功能

- 递归扫描同源 iframe，从 `iframe[objectid]` / `iframe[data]` 附件里拿 `objectid`
- 调用官方接口 `https://mooc1.chaoxing.com/ananas/status/{objectid}?flag=normal` 拿到 `download`（原文件）与 `pdf`（PDF 版）
- 面板显示：文件名、页数、大小、ID、直链（点一下复制），按钮：`⬇ 下载原文件` / `⬇ 下载 PDF 版` / `复制直链`，右上角 `重新扫描`
- 下载逻辑：
  - 优先在页面上下文 `fetch(url, { credentials: 'omit' })`：浏览器会自动带上 `Referer: https://mooc1.chaoxing.com/`，CDN 防盗链放行；CDN 返回 `Access-Control-Allow-Origin: *`，所以能读到 blob
  - 失败回退 `GM_xmlhttpRequest`（不带凭据，先无 Referer 再带 Referer）
  - 保存前做文件头校验（`PK` / OLE / `%PDF-`），原链接实际返回 PDF 时自动按 `.pdf` 保存
- 直链里的 `http://d0.cldisk.com` 会自动升级为 `https://`

## 安装

### 方式一：篡改猴 / Violentmonkey / ScriptCat

1. 安装 [篡改猴 (Tampermonkey)](https://microsoftedge.microsoft.com/addons/detail/iikmkjmpaadaobahmlepeloendndfphd) 或其他用户脚本管理器；
2. 打开下面任一地址，脚本管理器会弹出安装页，点「安装」：
   - `https://raw.githubusercontent.com/HMuSeaB/chaoxing-ppt-link-extractor/main/chaoxing-ppt-link-extractor.user.js`
   - 或下载本仓库的 `chaoxing-ppt-link-extractor.user.js`，拖进浏览器窗口 / 在篡改猴管理面板里新建脚本粘贴；
3. 打开超星章节学习页并刷新，左下角出现「超星课件直链 v1.0.2」面板。

### 方式二：控制台粘贴版（不依赖脚本管理器）

打开章节学习页 → `F12` → Console → 粘贴 `console-paste.js` 全文 → 回车（Chrome/Edge 首次粘贴会要求先输入 `allow pasting`）。面板同样出现，刷新页面后失效。

## 使用

1. 进入课程 → 章节 → 点开含 PPT 的章节（如「3.4.2 动力法课件」），等课件显示出来；
2. 左下角面板显示 `发现 1 个课件，1 个已解析`；
3. 点「⬇ 下载原文件」保存 PPTX，或「⬇ 下载 PDF 版」保存 PDF；「复制直链」可复制原文件直链。

### 注意

- **直链有防盗链**：必须带 `Referer: https://mooc1.chaoxing.com/`（任意路径即可）。直接把直链贴到地址栏 / 新标签打开会 **403 Forbidden**，这是正常现象——用面板里的下载按钮，或在 IDM / 迅雷里手动加上该 Referer。
- 直链带时效签名（`at_` / `ak_` / `ad_`），每次「重新扫描」都会拿新的，拿到后尽快下载。
- PDF 版链接（`s3.cldisk.com`）是公开的，无需 Referer，可直接下载 / 分享。
- 仅用于个人学习备份，请遵守课程与平台的相关规定。

## 工作原理

1. `knowledge/cards` iframe 里的附件元素带有 `objectid` 与 `data` JSON（见上）；
2. 请求 `https://mooc1.chaoxing.com/ananas/status/{objectid}?flag=normal&_dc=...`，返回示例：

```json
{
  "download": "http://d0.cldisk.com/download/5cb86d3aed630b907a5d621ebf3859ea?at_=...&ak_=...&ad_=...",
  "pdf": "https://s3.cldisk.com/sv-w9/doc/0c/c2/42/5cb86d3aed630b907a5d621ebf3859ea/pdf/5cb86d3aed630b907a5d621ebf3859ea.pdf",
  "filename": "动力法测转动惯量3-修改.pptx",
  "length": 1441372,
  "pagenum": 10,
  "objectid": "5cb86d3aed630b907a5d621ebf3859ea",
  "status": "success"
}
```

3. `download` 链接行为实测：
   - 不带 Referer → `403 Forbidden`；带 `Referer: https://mooc1.chaoxing.com/` → `200`，`Content-Disposition: attachment`，`Access-Control-Allow-Origin: *`；
   - 因此不能带 Cookie 去 fetch（`credentials: 'include'` 会和 `ACAO: *` 冲突被浏览器拦截，表现为「网络错误」），用 `credentials: 'omit'` 即可。

## 常见问题

### 篡改猴在超星页面上完全没反应 / 图标是红色 × / 弹窗提示「篡改猴没有访问此页面的权限」

不是超星屏蔽油猴，而是 **Edge / Chrome 把该站点加入了「不允许使用扩展」名单**（全局名单，所有扩展在该站点都被禁）。排查与恢复方法见 [docs/edge-restricted-sites.md](docs/edge-restricted-sites.md)。

### 面板出现了，但点下载提示「网络错误」/ 403

- 1.0.1 及以前：`GM_xmlhttpRequest` 带了 `withCredentials: true`，与 CDN 的 `Access-Control-Allow-Origin: *` 冲突 → 升级到 1.0.2（改用页面 fetch）；
- 把直链贴到新标签打开 → 403 是防盗链，用面板按钮下。

### 面板显示「还没有发现课件」

确认已经进入含 PPT 的章节页并让课件在页面里显示出来（`knowledge/cards` iframe 已加载），再点「重新扫描」。本脚本只扫描同源 iframe 里的附件元素，不适用于纯视频/作业/考试章节。

## 更新日志

- **2.1.0**（合并版，`extras/chaoxing-homework-courseware.user.js`）按需模式：不再自动批量请求 `/ananas/status`（`AUTO_RESOLVE = false`，`scheduleResolve()` 直接返回），只有点「🔗 解析直链」/「下载」才解析单个课件；`statusCache` 10 分钟缓存；删掉 React Fiber 深挖与全属性遍历；附件 `data` 直接读文件名/页数/大小；视频/音频 status 过滤；图片兜底折叠条 + 默认不加载缩略图；课件下载改为页面 `fetch(credentials:'omit')`（与 1.0.2 一致）
- **1.0.2** 下载改为页面上下文 `fetch(credentials:'omit')`（修复 CDN `ACAO:*` + 凭据导致的「网络错误」）；回退 `GM_xmlhttpRequest`；`http://d0.cldisk.com` 自动升级 https
- **1.0.1** 去掉 `window.top === window.self` 判断（Tampermonkey 沙盒代理下不可靠），改为按 URL 路径 `/studentstudy` 挂面板；CSSOM 兜底定位样式；SPA 自愈；控制台日志
- **1.0.0** 初版

## License

MIT
