# 01 — 微端外壳（Electron）逆向

原始件：`vendor/Mole.dmg`
`sha256 566a25b23d6f3b0d445ef1bd882ed2f887d77f13be6c7bf1b106864cbdc65c92`（92 MB，官方 `dl.61.com/mole/Mole.dmg`）
挂载后为「摩尔庄园.app 0.0.4」，`Contents/Resources/app` **没有 asar**，只有 4 个源码文件。

REA 静态分析证据：`ev_005ae2cd17eb7d3b0d7850d142c83f0f49ea6c90b3bb98fdaf65a36b50a66d57`
（`analyze_javascript_application`，root sha256 `06f6ce6e777fe413…`，1 个 BrowserWindow、2 条 webPreferences、0 IPC、0 preload）。

## 构成

| 层 | 内容 |
| --- | --- |
| 运行时 | Electron **11.2.1**（`com.github.Electron.framework`，官方 release，x64） |
| 应用 | `Contents/Resources/app/`：`main.js`、`config.json`、`package.json`、`plugins/PepperFlashPlayer.plugin` |
| Flash | Pepper Flash **21.0.0.204**（2016-04 构建，x86_64 bundle，26 MB） |
| 标识 | `CFBundleIdentifier = E9EBS2L88U.com.taomee.webmole`，`NSPrincipalClass = AtomApplication` |
| 模板痕迹 | `package-lock.json` 里还写着 `TaomeeHua 1.0.4`；作者 `violet@taomee.com` —— 和赛尔号等淘米微端共用同一套模板（`main.js` 里 seer 的兜底 URL 就是证据） |

## main.js 行为（证据：`Contents/Resources/app/main.js`）

1. 读 `config.json`：`width=1000, height=660, appUrl=http://mole.61.com/, resizable=true`。
2. 平台分支选 Flash 插件：
   - macOS：`plugins/PepperFlashPlayer.plugin`，版本 **21.0.0.204**（现行唯一路径）；
   - win32（死代码，文件未随包）：`pepflashplayer64_24_0_0_186.dll`，注释里还有 32 位 `27.0.0.187`。
3. 启动参数（核心）：
   ```js
   app.commandLine.appendSwitch('ppapi-flash-path', <plugin>)
   app.commandLine.appendSwitch('ppapi-flash-version', '21.0.0.204')
   app.commandLine.appendSwitch('--disable-http-cache')   // 注意：双横线，不是标准 switch 写法
   ```
4. 窗口：`useContentSize`、`autoHideMenuBar`、`menuBarVisible:false`、`resizable`(config)、`fullscreenable`。
   `webPreferences` 写了两层同名键（`{plugins:true, webPreferences:{plugins:true, contextIsolation:false}}`），
   **内层被忽略** —— 实际生效的是 `{plugins:true}`，Electron 11 默认 `contextIsolation:true`。
   没有 preload、没有 `nodeIntegration`，页面拿不到 Node。
5. 快捷键（`globalShortcut`，全局生效、会抢系统/页面按键）：
   - `F5` → reload
   - `Cmd/Ctrl+C` → `session.defaultSession.clearCache()` + reload ⚠️ **覆盖了复制**
   - `Cmd/Ctrl+ +/-/0` → 缩放窗口（仅当 `keyboardResizable` 为真；本配置没有该项，所以不注册）
6. `window-all-closed` 非 macOS 才退出；`mainWindow.on('closed')` 里 `app.quit()`。

## 结论（维护要点）

- 外壳本身没有业务逻辑，**唯一实质功能是"给 Chromium 挂上 Flash 插件"**。
  等效参数只有三条：`ppapi-flash-path`、`ppapi-flash-version`、`webPreferences.plugins=true`。
- macOS 上 Flash 是 x64 PPAPI，所以 Electron 必须 x64 + Rosetta；Chromium 88/Electron 12 起移除 PPAPI。
  现仓库 `scripts/mole.ts` 钉死 Electron 11.2.1 darwin-x64 是对的。
- 插件版本的选择有讲究：21.0.0.204（2016）没有 2021 EOL 的"停止播放"逻辑，
  换成 Adobe 最后一版 32.0.0.465 反而会被 EOL 停用行为打断。
- `config.json` 只影响窗口和起始 URL，改站点不需要动代码。
- 页面契约（`ExternalInterface`）与登录/游戏协议见 `02-`、`10-`、`11-` 号笔记。
