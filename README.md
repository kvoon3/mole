# 摩尔庄园 微端

原版 `Mole.dmg`（淘米 2021 年发的）是个 Electron 11 外壳：开一个窗口直接加载
`config.json` 里的 `appUrl`，没有地址栏，没法跳转。这个仓库把外壳换成了带浏览器
工具栏的版本，骨架仍然复用原 dmg（Frameworks、Flash 插件都原样带过来）。

## 界面

顶部 38px 工具栏，下面一整块 `BrowserView` 加载游戏或任意网页：

```
←  →  ⟳  [ http://4399.com                    ]
┌──────────────────────────────────────────────┐
│                                              │
│              BrowserView                     │
│                                              │
└──────────────────────────────────────────────┘
```

## 快捷键

| 键 | 作用 |
| --- | --- |
| `⌘L` | 聚焦地址栏（选中当前地址） |
| `⌘R` / `F5` | 刷新 |
| `⌘[` / `⌘]` | 后退 / 前进 |
| `⌘⇧R` | 清缓存并刷新 |
| `⌘⌥I` | 开发者工具 |

> 原版把清缓存绑在 `⌘C` 上，那会把页面里的复制吃掉，这里挪到了 `⌘⇧R`。
> 原版还有 `⌘=` / `⌘-` / `⌘0` 缩放窗口，默认关闭（见 `keyboardResizable`）。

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

改完 `appUrl` 记得清一次 Electron 缓存（`scripts/install.sh` 会自动清），否则可能命中旧页面。

## 目录

```
src/            外壳代码，唯一需要改的地方
  main.js       主进程：窗口、BrowserView、工具栏 IPC、快捷键
  toolbar.html  工具栏页面（后退/前进/刷新/地址栏）
  config.json   启动参数
  package.json  应用元信息
scripts/
  build.sh      原始 dmg + src/ → dist/摩尔庄园.app
  install.sh    装到 /Applications 并启动
  smoke-test.js 驱动真实窗口跑一遍工具栏，验收用
vendor/         原始 dmg 缓存（不入库，build 会自动下载）
dist/           组装产物（不入库）
```

## 构建 / 安装

```bash
scripts/build.sh          # 组装到 dist/摩尔庄园.app，并做 ad-hoc 签名
scripts/build.sh --dmg    # 顺手打个 dmg
scripts/install.sh        # 装到 /Applications 并启动
```

首次构建会下载 88MB 的原始 dmg 到 `vendor/`。

## 验收

```bash
node scripts/smoke-test.js            # 测 /Applications 里的那份
node scripts/smoke-test.js dist/摩尔庄园.app
```

会真的把 app 拉起来，走一遍导航 / 后退 / 前进 / 刷新，然后关掉。

## 几个坑

- **Flash 插件不入库。** `Contents/Resources/app/plugins/` 有 25MB，`build.sh` 直接从
  原始 dmg 里带过来。`main.js` 找不到插件会打一条 warning 然后继续跑（网页还能用，
  只是 Flash 游戏起不来）。
- **工具栏抢焦点。** `BrowserView` 会拿住原生键盘焦点，`webContents.focus()` 抢不回来。
  所以编辑地址栏时要先 `removeBrowserView`（见 `attachView`），编辑完再装回去。
  这是整个外壳里最反直觉的一处。
- **签名。** 改了 `Contents/Resources` 就破坏原签名，`build.sh` 用 ad-hoc 重签。
  Gatekeeper 仍可能拦首次启动，右键 → 打开即可。
- **x86_64 + Rosetta。** 原 app 是 Intel 二进制，Apple Silicon 上走 Rosetta 跑，启动会慢几秒。
- **原始 dmg 未被修改。** 所有改动都在组装后的 `dist/` 里，`vendor/Mole.dmg` 保持原样。
