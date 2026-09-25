# BetterFlash

通用 Flash 游戏客户端：Electron 11 + 浏览器式工具栏 + 标签页，内置 Pepper Flash 插件。
不用装 Flash、不用忍受浏览器停用 Flash，输入网址就能玩那些老 SWF 游戏。

运行时钉死在 **Electron 11.2.1**：Flash 的 PPAPI 支持在 Chromium 88 / Electron 12 被移除，
这是最后一个能加载 Flash 的版本（官方 release，darwin-x64）。

## 界面

顶部两层：28px 标签栏 + 38px 工具栏，下面一整块 `BrowserView` 加载游戏或任意网页。
一个标签一个 `BrowserView`：页面里 `window.open` / `target=_blank` 弹出的窗口会变成
标签页，而不是新的 Electron 窗口。

```
[ 🔊 4399 | 游戏 ]                               ← 标签栏
←  →  ⟳  [ http://4399.com                    ]  ← 工具栏
┌──────────────────────────────────────────────┐
│                                              │
│              BrowserView                     │
│                                              │
└──────────────────────────────────────────────┘
```

标签上的 🔊 就是这一页的静音开关（浏览器那样：标签在出声、或者已经静音、或者鼠标悬停时
才显示，点它切静音，每个标签各管各的）。

## 快捷键

| 键 | 作用 |
| --- | --- |
| `⌘L` | 聚焦地址栏（选中当前地址） |
| `⌘T` / `⌘W` | 新建标签页 / 关闭当前标签页（最后一个会关窗口） |
| `⌘R` / `F5` | 刷新 |
| `⌘[` / `⌘]` | 后退 / 前进 |
| `⌘⇧R` | 清缓存并刷新 |
| `⌘⇧M` | 静音 / 取消静音当前标签页 |
| `⌘⌥I` | 开发者工具 |

## 静音

静音按钮在**标签上**（浏览器那样）：标签在出声、已经静音、或者鼠标悬停时显示 🔊/🔇，
点它切静音。也可以按 `⌘⇧M` 或走菜单「标签页 → 静音 / 取消静音当前标签页」。

状态是按标签存的（切来切去不会串），Flash 的声音也走 renderer 的音频输出，所以
`webContents.setAudioMuted()` 管得住。Electron 11 还没有 `audio-state-changed` 事件，
`tabs.js` 里就每秒问一次 `isCurrentlyAudible()`（很便宜，有变化才推给工具栏）。

## 配置

`src/config.json`：

```json
{
  "width": 1000,
  "height": 660,
  "appUrl": "http://4399.com",
  "resizable": true,
  "keyboardResizable": false
}
```

`appUrl` 就是启动时打开的站点。改完记得清一次 Electron 缓存（`bun run install:app`
会自动清），否则可能命中旧页面。userData 目录：`~/Library/Application Support/BetterFlash`。

## 目录

```
scripts/app.ts       应用身份：名字 / bundle id / Electron 版本，改名字只动这里
scripts/mole.ts      dev / build / install 一条龙
scripts/smoke-test.ts 冒烟测试（驱动真实窗口）
src/                 app 本体，打包时整个塞进 Contents/Resources/app
  main.js            主进程入口：config、Flash 插件、开窗口、启动装配
  tabs.js            标签页 / BrowserView / 工具栏 IPC（含每个标签的静音与出声检测）
  shortcuts.js       应用菜单 + 全局快捷键
  toolbar.html       标签栏 + 工具栏页面（标签上的静音图标）
  config.json        启动参数
  package.json       app 元信息（productName 决定 userData 目录）
  plugins/           PepperFlashPlayer.plugin（26MB，Flash 就靠它）
assets/icon.icns     图标，占位用，换成你自己的
tsconfig.json        工具脚本的类型检查
```

## 开发

```bash
bun run dev                                  # 跑 src/，带 devtools
bun run dev -- --remote-debugging-port=9222  # 顺便开调试端口
```

- 改 `main.js` / `tabs.js` / `shortcuts.js`：重启 `bun run dev`
- 改 `toolbar.html` / `config.json`：在 devtools 里刷新，不用重启
- dev 包在 `dist/BetterFlash-dev.app`，它的 `Contents/Resources/app` 是指向 `src/` 的软链，
  所以源码改动都是「活的」

## 构建 / 安装 / 验收

```bash
bun run build        # src/ + 官方 Electron → dist/BetterFlash.app
bun run build:dmg    # 顺手打个 dmg
bun run install:app  # 装到 /Applications 并启动
bun run test         # 冒烟测试：Flash 插件 / 导航 / 标签页，共 16 项
bun run typecheck    # 工具脚本的类型检查
```

首次构建会自动拿 Electron 11.2.1 darwin-x64（~75MB）：

1. `vendor/electron-v11.2.1-darwin-x64.zip` 在而且校验通过 → 完全离线，不碰网络；
2. 否则按 `ELECTRON_MIRROR` → GitHub → npmmirror 的顺序下载，落盘前用 `scripts/app.ts`
   里钉死的 sha256（官方 `SHASUMS256.txt`）校验，换过源的 zip 也驗得出来。

想彻底离线就把 zip 手动丢进 `vendor/`；GitHub 慢就带上镜像：

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ bun run build
```

## 几个坑

- **asar 必须关掉。** Flash 插件是 Chromium 直接读的二进制，asar 里的路径它读不了；
  `scripts/mole.ts` 给 packager 传了 `--no-asar`。
- **工具栏抢焦点。** `BrowserView` 会拿住原生键盘焦点，`webContents.focus()` 抢不回来。
  所以编辑地址栏时要先 `removeBrowserView`（见 `attachView`），编辑完再装回去。
  这是整个外壳里最反直觉的一处。
- **签名。** 构建完做 ad-hoc 重签，Gatekeeper 首次启动可能拦，右键 → 打开即可。
- **x86_64 + Rosetta。** Flash 插件是 x64 PPAPI，只有 x64 的 Electron 能配它，
  Apple Silicon 上走 Rosetta，启动慢几秒。
- **Electron 下载。** 顺序是 `vendor/` 里的 zip → `ELECTRON_MIRROR` → GitHub → npmmirror，
  三道都失败才报错；全程用钉死的 sha256 校验（`scripts/app.ts`）。
- **Flash 插件版本。** 仓库里带的是 21.0.0.204（原发行包里那份，2016 年）。
  Adobe 最后一版 32.0.0.465 带 2021 年的 EOL 停用行为，不建议换。
- **图标是占位的。** `assets/icon.icns` 直接从原包里拷的，换成你自己的。
