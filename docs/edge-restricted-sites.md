# Edge「禁止站点使用扩展」排查与解除指南

> 现象：某个网站上**所有**油猴脚本 / 扩展全部失效；篡改猴工具栏图标变成红色 ×，点开弹窗只有一行
> 「**篡改猴没有访问此页面的权限**」，没有脚本列表；控制台里也没有任何脚本日志。其他网站一切正常。

## 原因

Edge（Chromium）有一个**按站点生效的全局开关**：「允许 / 不允许在 xxx 上使用扩展」。
一旦某站点被设为"不允许"，**所有扩展**（不只是篡改猴）在该站点都无法注入脚本。

它保存在浏览器配置里（JSON）：

```
%LOCALAPPDATA%\Microsoft\Edge\User Data\Default\Preferences
  → extensions.user_permissions.restricted_sites = [ "https://mooc1.chaoxing.com" ]
```

Chrome 同款（`%LOCALAPPDATA%\Google\Chrome\User Data\Default\Preferences`，键名相同）。

## 选项在哪（三个入口，按好找程度排序）

### 入口 1：工具栏「扩展」菜单（最快）

1. 打开出问题的那个网站；
2. 点工具栏上的 **扩展按钮（拼图图标）**；
3. 如果站点被禁，菜单里会显示「**此站点上不允许使用扩展**」；点「**选择以打开菜单**」展开扩展列表；
4. 菜单顶部（或站点提示处）有开关「**允许在 xxx 上使用扩展 / 不允许在 xxx 上使用扩展**」，打开它即可；
5. 刷新页面。

### 入口 2：设置 → 站点权限 → 所有站点（最容易漏的地方）

1. 打开 `edge://settings/content/all`（设置 → Cookie 和站点权限 → 所有站点）；
2. 搜索站点（如 `chaoxing`），点开 `https://mooc1.chaoxing.com`；
3. 右侧「**权限**」列表**很长，要往下滚**——在「JavaScript / 图像 / 弹出窗口和重定向 / 侵入性广告 …」下面找到名为「**扩展**」的一项；
4. 把它从「不允许使用扩展」改为「**允许所有扩展**」，或点「编辑站点权限」把站点从限制列表删掉；
5. 刷新页面。

也可以在 Edge 设置顶部搜索框搜「扩展」，进入「**站点权限 → 扩展**」页面，这里直接列出被限制/允许的站点，可以增删。

### 入口 3：扩展详情页（只影响单个扩展，不是全局黑名单）

`edge://extensions` → 篡改猴 →「详细信息」→「**站点访问权限**」：

- 这里的「始终在所有网站上 / 在特定网站上 / 单击时」只控制**这一个扩展**的访问级别；
- 对话框底部有「**查看其他站点的扩展权限**」链接，可看到该扩展在哪些站点被单独设置过；
- 如果这里显示「在所有站点上」但弹窗仍提示没有权限，那就是**入口 1/2 的全局站点限制**，不在这里改。

> 注：地址栏左侧的 🔒 / 站点信息弹窗里**不一定**有「扩展」项（取决于 Edge 版本与是否被限制），所以经常找不到。找不到就走入口 1 或 2。

## 命令行确认 / 解除

### 查看当前被禁站点（Edge 开着也能看）

```powershell
(Get-Content "$env:LOCALAPPDATA\Microsoft\Edge\User Data\Default\Preferences" -Raw -Encoding UTF8 | ConvertFrom-Json).extensions.user_permissions.restricted_sites
```

输出 `["https://mooc1.chaoxing.com"]` 就说明是这个问题。

### 一键解除（需先完全退出 Edge）

仓库自带脚本 [tools/fix_edge_restricted_sites.py](../tools/fix_edge_restricted_sites.py)（Python 3）：

```powershell
# 1. 完全关闭 Edge（所有窗口，任务栏确认无残留）
# 2. 运行（默认移除 https://mooc1.chaoxing.com，可用 --site 指定别的站点）
python tools/fix_edge_restricted_sites.py
# 3. 重新打开 Edge
```

手动改也行：退出 Edge 后编辑上面的 `Preferences` 文件，把 `extensions.user_permissions.restricted_sites` 里的对应站点删掉（或改成 `[]`），保存再开 Edge。
**Edge 运行时改会被内存里的旧配置覆盖，必须先退出。**

## 其他容易混淆的「脚本不生效」原因

| 现象 | 原因 | 处理 |
|---|---|---|
| 弹窗显示「篡改猴没有访问此页面的权限」、图标红叉 | 站点被加入「不允许使用扩展」全局名单（本文） | 入口 1/2 解除 |
| 弹窗能列出脚本，但页面无反应 | 脚本内容被改坏 / 粘贴时丢了字符（例如首行变成 `/ ==UserScript==`） | 打开篡改猴编辑器核对首行 `// ==UserScript==` 与 `@match`，从磁盘文件复制重贴 |
| 所有网站都不跑脚本 | 扩展详情页「允许用户脚本」没开 / 开发者模式没开 / InPrivate 窗口 | `edge://extensions` → 篡改猴 → 详细信息：打开「允许用户脚本」「允许访问文件 URL」，InPrivate 需另开 |
| 脚本跑了但下载报「网络错误」 | 旧版超星脚本 `GM_xmlhttpRequest` 带凭据 + CDN `ACAO:*` 冲突 | 升级到 1.0.2（页面 fetch `credentials:'omit'`） |
| 打开课件直链 403 Forbidden | cldisk 防盗链，必须带 `Referer: https://mooc1.chaoxing.com/` | 用面板下载按钮，或下载器里手动加 Referer |
