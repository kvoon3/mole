# 13 — Flash 运行时依赖面（Ruffle 替代评估）

仓库已钉 `@ruffle-rs/ruffle` **0.6.0**（`mygo/package.json`，npm 发布时间 2026-09-06）。
核心客户端是 **AS3 / AVM2**（`Client.swf` SWF v14，见 `02-loader-chain.md`），不是 AVM1。
显示/加载链路（MovieClip、Loader、HTTP、SharedObject）与 Ruffle AVM2「Language 90% / API 82%」重合度高；
真正挡住「扔掉 Electron 11 + Pepper Flash 21」的是三块：**TCP Socket、网页 `ExternalInterface` 契约、TaomeeCoreDLL 里的 Crossbridge/FlasCC `domainMemory` 加密库**。
浏览器里 Socket 必须走 `socketProxy`（Websockify）；桌面 Ruffle 可直连 TCP 但 EI 往往不可用。
FlasCC 热路径是 `li8/si8` + `F_malloc`，不走 OpenMP；但 libc 里仍有 `casi32`/`Worker`，Ruffle 若暴露残缺 Worker 类可能踩坑。
结论：**登录页/加载器有机会先用 Ruffle 跑起来；进游戏长连接 + 封包加解密必须实测 FlasCC，失败则自研协议库，不能指望 Ruffle 当完整 Pepper 替代。**

## 范围与证据

- 反编译源码根（行号以此为准）：
  - `re/target/mirror-export/Client.swf/scripts/`（13 个 `.as`）
  - `re/target/mirror-export/dll/{TaomeeCoreDLL,ClientConfigDLL,ClientCommonDLL,ClientSocketDLL,ClientAppDLL}.swf/scripts/`（1750 / 164 / 235 / 894 / 1161）
  - `re/target/mirror-export/resource/login/{Login,LoginHome}.swf/scripts/`（89 / 18）
  - `re/target/mirror-export/resource/ui/main_resource.swf/scripts/`（6）
  - 合计 **4330** 个 `.as`
- 对照运行时：`mygo/public/ruffle/`（从 npm `0.6.0` 拷出），`ruffle.js` 内 `versionNumber:"0.6.0"` / `versionChannel:"stable"`。
- 外壳契约见 `01-shell.md`（Pepper 21.0.0.204）；加载链见 `02-loader-chain.md`。

> 分级： **观察** = 静态可见；**推断** = 需旁证；**未知** = 未实跑 / 官方页不是 0.6.0 快照。

## 可复现 grep

以下命令均在仓库根 `/Users/kvoon/i/mole` 执行。

```bash
ROOTS=(
  re/target/mirror-export/Client.swf/scripts
  re/target/mirror-export/dll/TaomeeCoreDLL.swf/scripts
  re/target/mirror-export/dll/ClientConfigDLL.swf/scripts
  re/target/mirror-export/dll/ClientCommonDLL.swf/scripts
  re/target/mirror-export/dll/ClientSocketDLL.swf/scripts
  re/target/mirror-export/dll/ClientAppDLL.swf/scripts
  re/target/mirror-export/resource/login/Login.swf/scripts
  re/target/mirror-export/resource/login/LoginHome.swf/scripts
  re/target/mirror-export/resource/ui/main_resource.swf/scripts
)

# Top flash.* 全限定 import（去掉 `import flash.events;` 这类包名和 `import flash.events.*`）
rg -oN --no-filename 'import flash\.[A-Za-z0-9_.]+' "${ROOTS[@]}" \
  | sed 's/;$//' | grep -vE 'import flash\.[A-Za-z0-9_]+$' | grep -vE '\.$' \
  | sort | uniq -c | sort -nr | head -40

# 通配符 import
rg -oN --no-filename 'import flash\.[A-Za-z0-9_.]+\.\*;' "${ROOTS[@]}" \
  | sort | uniq -c | sort -nr

# mx.*
rg -oN --no-filename 'import mx\.[A-Za-z0-9_.]+' "${ROOTS[@]}" \
  | sed 's/;$//' | sort | uniq -c | sort -nr | head -40

# 高风险 API
rg -n --no-heading \
  'flash\.net\.Socket|XMLSocket|allowDomain|loadPolicyFile|SharedObject|ExternalInterface|domainMemory|Stage3D|Context3D|flash\.display3D|FileReference|LocalConnection|navigateToURL|LoaderContext|ApplicationDomain|NetConnection|NetStream|ContextMenu|setClipboard|URLStream|createWorker|WorkerDomain|avm2\.intrinsics\.memory' \
  "${ROOTS[@]}"
```

FlasCC 专项：

```bash
find re/target/mirror-export/dll/TaomeeCoreDLL.swf/scripts/sample/MEncrypt -maxdepth 1 -name '*.as' | wc -l
# 965
find re/target/mirror-export/dll/TaomeeCoreDLL.swf/scripts/sample -name '*.as' | wc -l
# 1178（含超长名 LTO 子包 202 个类）
rg -l 'avm2\.intrinsics\.memory' re/target/mirror-export/dll/TaomeeCoreDLL.swf/scripts | wc -l
# 1015 个文件
rg -o --no-filename 'avm2\.intrinsics\.memory\.[A-Za-z0-9_]+' \
  re/target/mirror-export/dll/TaomeeCoreDLL.swf/scripts | sort | uniq -c | sort -nr
```

## Top 40 `import flash.*`（全限定，按频次）

观察值。通配符 `import flash.events.*`（89）等会额外带入同包符号，未摊进下表。

| # | 次数 | import | 角色 |
| --- | ---: | --- | --- |
| 1 | 720 | `flash.events.Event` | 事件基类 |
| 2 | 660 | `flash.display.MovieClip` | 时间轴/UI |
| 3 | 466 | `flash.events.MouseEvent` | 点击 |
| 4 | 397 | `flash.events.EventDispatcher` | 派发 |
| 5 | 383 | `flash.utils.ByteArray` | 协议/资源/FlasCC RAM |
| 6 | 328 | `flash.display.Sprite` | 容器 |
| 7 | 274 | `flash.utils.IDataInput` | 二进制读 |
| 8 | 234 | `flash.display.DisplayObject` | 显示对象 |
| 9 | 210 | `flash.display.Loader` | 加载 DLL/模块 SWF |
| 10 | 200 | `flash.display.DisplayObjectContainer` | 树 |
| 11 | 149 | `flash.geom.Point` | 几何 |
| 12 | 147 | `flash.utils.Timer` | 定时 |
| 13 | 126 | `flash.utils.setTimeout` | 延迟 |
| 14 | 101 | `flash.text.TextField` | 文本 |
| 15 | 96 | `flash.utils.Dictionary` | 弱键表 |
| 16 | 88 | `flash.display.SimpleButton` | 按钮 |
| 17 | 84 | `flash.net.URLRequest` | HTTP |
| 18 | 74 | `flash.events.TimerEvent` | 定时事件 |
| 19 | 69 | `flash.system.ApplicationDomain` | DLL 合域 |
| 20 | 62 | `flash.geom.Rectangle` | 几何 |
| 21 | 53 | `flash.events.IOErrorEvent` | IO 错 |
| 22 | 49 | `flash.geom.ColorTransform` | 染色 |
| 23 | 45 | `flash.geom.Matrix` | 变换 |
| 24 | 43 | `flash.events.IEventDispatcher` | 接口 |
| 25 | 43 | `flash.display.LoaderInfo` | 加载元数据 |
| 26 | 42 | `flash.utils.clearTimeout` | 取消延迟 |
| 27 | 40 | `flash.display.BitmapData` | 位图 |
| 28 | 38 | `flash.events.ProgressEvent` | 进度/Socket 数据 |
| 29 | 36 | `flash.utils.getDefinitionByName` | 反射（含加密反篡改） |
| 30 | 29 | `flash.net.URLLoader` | HTTP 正文 |
| 31 | 27 | `flash.text.TextFormat` | 文本样式 |
| 32 | 27 | `flash.system.Security` | 沙箱 / policy |
| 33 | 26 | `flash.media.Sound` | 音效 |
| 34 | 26 | `flash.display.Bitmap` | 位图显示 |
| 35 | 25 | `flash.net.SharedObject` | 本地存档 |
| 36 | 24 | `flash.text.TextFieldAutoSize` | 文本自适应 |
| 37 | 22 | `flash.filters.GlowFilter` | 发光 |
| 38 | 21 | `flash.events.SecurityErrorEvent` | 沙箱错 |
| 39 | 19 | `flash.filters.ColorMatrixFilter` | 色阵 |
| 40 | 19 | `flash.display.InteractiveObject` | 可交互 |

通配符补充（观察）：`flash.events.*` 89、`flash.display.*` 50、`flash.utils.*` 39、`flash.geom.*` 33、`flash.net.*` 32、`flash.text.*` 23、`flash.system.*` 7、`flash.external.*` 5、`flash.printing.*` 3。

包级合计（含通配符拆出的包前缀）：`flash.display` 1977、`flash.events` 1946、`flash.utils` 1216、`flash.geom` 369、`flash.net` 219、`flash.text` 204、`flash.system` 149、`flash.media` 69、`flash.filters` 61、`flash.ui` 35、`flash.external` 15。

## Top `import mx.*`

观察：`mx.core.mx_internal` 86、`mx.core.ByteArrayAsset` 74、`mx.core.SpriteAsset` 14、`mx.core.IFlexModuleFactory` 13、`mx.utils.NameUtil` 10，其余 `mx.managers` / `mx.events` / `mx.effects` 个位数。

`mx.*` **不是** Flash Player 内建 API。`TaomeeCoreDLL` 自带一整份 Flex SDK 子集（`scripts/mx/core/ByteArrayAsset.as` 等）。`ClientConfigDLL` 的 `XMLInfo_*` 和 `ClientTool_statistics` 只是 `[Embed]` → `ByteArrayAsset`。哈希名 `_…_flash_display_Sprite.as`（约 34 个）是 Flex RSL 壳，里面的 `Security.allowDomainInRSL` 是模板，不是业务。

**推断**：Ruffle 不需要实现 `mx.*`；只要 `flash.*` 够用，SWF 自带的 Flex 类就能跑。真正的 Flex UI 框架（`UIComponent` 布局/样式）在业务 SWF 里几乎没被当应用壳来用。

## 高风险 API 清单

| API | 出现 | 观察使用点 | 对替代栈的含义 |
| --- | --- | --- | --- |
| `flash.net.Socket` | **有**（`new Socket()` 4 处核心） | `Login.swf` `LoginSocket.as:174`；`ClientGameSerSocket.as:87`；`ClientRegistUDPSocket.as:43`（名字带 UDP，实际仍是 TCP `Socket`）；`SendGameSocreRegistSocket.as:49`。封装：`org.taomee.net.SocketImpl`、`BaseSocket`/`ProxySocket`/`MoleSocket`。 | 登录 + 游戏长连接硬依赖。Web 不能直连 TCP。 |
| `XMLSocket` | **无** | — | — |
| `Security.allowDomain` / `allowInsecureDomain` | **有** | `Client.as:74` `Security.allowDomain("*")`；大量 Flex RSL 壳 `allowDomainInRSL`。 | 跨域加载 DLL。Ruffle 沙箱模型更松，通常不挡。 |
| `Security.loadPolicyFile` | **有**（6 处） | `ClientGameSerSocket.as:95` `xmlsocket://ip:port`；`gameSocket.as:83` 同；`ClientOnLineSerSocket.as:114` 同；HTTP policy：`SendGameSocreRegistSocket.as:52`、`upLoadCutMap.as:41`、`selfTalk.as:1359`。 | Pepper 要 843/业务端口策略文件。Ruffle 桌面多半忽略；Web 走 `socketProxy` 等于绕开。 |
| `SharedObject` | **有**（40 文件 / 153 命中） | `LoginShared.as:198` `getLocal("mole/login","/")`；`MoleSharedObject.as:36` `"mole/"+uid`；`LoginHomePage.as:74` `"summerFlv"`；`Client.as:51` `myCookie`。 | Ruffle 桌面有 `.sol` 目录；Web 用 IndexedDB。路径/配额差异需测。 |
| `ExternalInterface` | **有**（12 文件 / 94 命中） | 见下一节。 | 网页契约。Web 要 `allowScriptAccess: true`；桌面常报 #2067。 |
| `ApplicationDomain.domainMemory` | **有** | `TaomeeCoreDLL` `script_6.as:27` `domainClass.currentDomain.domainMemory = ram_init`。 | FlasCC 必备。opcode 已实现（PR #4035）；`domainMemory` setter 曾缺，后续补了（PR #12308）。**0.6.0 是否完整：未知，必须实测。** |
| `avm2.intrinsics.memory.*` | **有**（1015 文件） | 频次：`li32` 650、`si32` 510、`lf64` 155、`li8` 124、`sf64` 122、`lf32` 87、`si8` 72、`sf32` 69、`li16` 42、`si16` 29、`sxi8` 26、`sxi16` 17。业务热路径 `com.fcc.MEncrypt` 用 `li8/si8/si32`。 | 见 FlasCC 节。`casi32` **不在** 上述 import 统计里，但运行时函数 `F_avm2_cmpSwapUns.as:27` 会调用。 |
| `Stage3D` / `Context3D` / `flash.display3D` | **无** | — | 2D 显示列表即可。 |
| `Camera` / `Microphone` | **无** | — | — |
| `FileReference` | **有** | 下载：`SaveCutMap.as:252` `FileReference_download`（拍照/涂鸦/截图 jpg）；`DownMp3ToLocal.as:59`。注册页 `LoginRegister.as:58` 有字段。 | `download()` 有 PR #23930；`upload()` 仍 stub。**0.6.0 是否含 download：未知。** 非进游关键路径。 |
| `LocalConnection` | **有** | `Stats.as:91` 统计；`SEI.as:69` 小游戏模拟器；Greensock `DisplayObjectLoader.as:82` `connect("FORCE_GC")` 逼 GC。 | 跨 SWF 通道。Ruffle AVM1 tracking #259 仍缺 `allowDomain`。小游戏层可能坏；FORCE_GC 失败只是多占内存。 |
| `navigateToURL` | **有**（17 文件 / 62 命中） | `Client.as:134` `"_self"`；登录页跳 `account.61.com` / `mf.61.com` / `kf.61.com`（`LoginTool.as:61+`）。 | 配 `openUrlMode: "allow"`。 |
| `Loader` / `LoaderContext` / `ApplicationDomain` | **有**（83 文件 / 287 命中） | `Client.as:225` `new LoaderContext(false, appDomain)`；`DLLLoader` 合进 `currentDomain`（`02-`）；`SWFLoader.as:45`。 | 加载链核心。Ruffle AVM2 Loader 可用，但并发加载有移动端 mutex 问题（#23778，非本仓库目标平台）。 |
| `NetConnection` / `NetStream` | **有** | `LoginHomePage.as:85-89` 播 `resource/ui/summerFlv.flv`（`connect` 空连接 + `play` HTTP FLV）。Greensock `VideoLoader.as` 是库代码。 | 视频 tracking #723：H.263/VP6/H.264 已勾，Screen Video V2 未做。登录首页 FLV **推断**能播，未测。 |
| `IME` | **无** | — | 中文输入走浏览器/OS，不经 `flash.system.IME`。 |
| `ContextMenu` | **有** | `Client.as:144-146` 右键显示 Flash / 客户端版本。Flex `CursorManagerImpl` 监听 `MENU_SELECT`。 | Ruffle 有自己的右键菜单（`contextMenu: "on"`）。原厂版本字符串会丢，无功能影响。 |
| `System.setClipboard` | **有**（1） | `selfTalk.as:1124` 复制截图 BBCode。 | 非关键。Ruffle 剪贴板权限因浏览器而异。 |
| `URLStream` | **有** | `TaomeeVersionLoader.as:54` 拉版本清单（zlib + 自定义二进制，`02-`）；`ByteLoader.as:16` 继承 `URLStream`；Greensock audit。 | HTTP 流。Ruffle 有 URLLoader/fetch 后端，**推断**可用。 |
| `Worker` / `WorkerDomain` | **有（仅 FlasCC 运行时）** | `createflasccWorker.as:9`、`createRawWorker.as:7`；`AlcWorkerSprite.as`；`newThread.as` → `ram_init.shareable = true`。无 `import flash.system.Worker`，用 `workerDomainClass["current"]` 反射。 | 加密热路径不 `start()` Worker。若 Ruffle 提供半成品 `Worker`，`casi32` 分支会被点亮（#13137）。 |
| `flash.printing` | 仅 import | `main_resource.swf` 三个时间轴脚本 `import flash.printing.*`，未见 `PrintJob` 业务调用。 | 可忽略。 |
| `DatagramSocket` | **无** | `ClientRegistUDPSocket` 名含 UDP，实现是 `new Socket()`。 | 仍走 TCP。 |

## ExternalInterface 网页契约（观察）

`Client.as:82-90`：`Capabilities.playerType` 为 `"PlugIn"` 或 `"ActiveX"` 时，**没有** `ExternalInterface.available` 就 `showError()`；`StandAlone` 直接 `init()`。这与 `02-` 的推断一致：桌面独立播放器不会被「非法客户端」挡住，但也就拿不到网页侧会话。

SWF → JS `call`：

| 函数 | 位置 | 用途 |
| --- | --- | --- |
| `get_sid` | `ClientTool.as:120`、`BringTagoutLogin.as:32` | 登录 session hex |
| `get_uid` | `Client.as:252`、`Login.as:214` | uid |
| `getUrlParams` | `Client.as:109`、`MainAppEntry.as:175` | 查询串 |
| `getAd` | `Login.as:47` | 广告标记 |
| `set_sid` | `BringTagoutLogin.as:47` | 回写 cookie/session |
| `showHero` | `BringTagoutLogin.as:60` | 展示角色 |
| `openInnerFrame` / `closeInnerFrame` | `VideoSubjectManager.as:76`、`ToolSystemMenu.as:129` | 内嵌 iframe（客服/视频） |
| `openVSubject` / `closeVSubject` | addCallback | 视频专题 |
| `js_alert` | `MainAppEntry.as:162` | debug |
| `openGameLayer` / `closeGameLayer` / `hideMainLayer` / `alertMsg` / `shake_*` | `SEI.as` | 小游戏层 |
| `eval` | `castleNewUserView.as:281`、`SendOnlineData.as:59` | 向页面注入 `getBrowserType/Version/getAd` |
| `getBrowserType` / `getBrowserVersion` | 同上 | 统计 |
| `getSession` | addCallback | 页面反过来问 SWF |

**推断**：用 Ruffle **Web** 替代 Pepper 时，必须 `allowScriptAccess: true`，并在宿主页提供与 `mole.61.com` 相同的 JS（至少 `get_sid`/`get_uid`/`getUrlParams`/`set_sid`）。用 Ruffle **桌面** 打开 `Client.swf` 会走 `StandAlone` 分支，登录只能靠 SWF 自己的账号 UI + Socket，不能复用网页已登录态（#21280 同类 #2067）。

## TaomeeCoreDLL：Crossbridge / FlasCC

观察：

- 包名 `sample.MEncrypt`（965 个类）+ 超长 LTO 子包  
  `sample.MEncrypt__3A__5C_Development_5C_Crossbridge_5C_cygwin_5C_tmp_5C_cc4krDaY_2E_lto_2E_bc_3A_d3346e37-…`  
  （URL 解码即 `:\\Development\\Crossbridge\\cygwin\\tmp\\cc4krDaY.lto.bc:<uuid>`）202 个类。这是 Adobe **Crossbridge/FlasCC**（C/C++ → ABC）的标准产物布局：`CModule`、`AlcWorkerSprite`、`ram_init`、`sbrk`、`F_malloc`（jemalloc 风格）、pthread 桩。
- 脚本入口 `script_6.as` 把 `ram_init`（`ByteArray`，小端）挂到 `ApplicationDomain.currentDomain.domainMemory`，长度至少 `MIN_DOMAIN_MEMORY_LENGTH`。
- 业务封装只有两个函数：`com.fcc.MEncrypt` / `com.fcc.MDecrypt`。唯一调用方 `ClientCommonDLL` `MessageEncrypt.as:24,34`，再被 `MoleSocket` / `BaseSocket` 收发包使用。
- 算法（观察 `MEncrypt.as`）：先 `getDefinitionByName("com.taomee.mole.net.ConnectionServerAgent").size == 5477` 才加密（`ConnectionServerAgent.as` 静态字段，`initialize()` 写成 5477，**不是** ABC `Class.size`）；然后 `F_malloc` + `CModule.writeBytes`，对每个字节 `li8` XOR 21 字节循环密钥 `L__2E_str5`，再做 `>>>3` / `<<5` 的邻位混合。这是协议加解密，不是通用 libc 程序。
- `LoginSocket` **不**走 `MessageEncrypt`（登录服明文或另一套，见后续 `10-`）。
- `F_avm2_cmpSwapUns.as:16-35`：`workerClass` 为真才 `casi32`，否则普通 `li32/si32`。`F_malloc_init` 在 `___isthreaded != 0` 时才加自旋锁。

需要的 Flash 特性（观察 + 推断）：

| 特性 | 热路径？ | Ruffle |
| --- | --- | --- |
| `domainMemory` setter + `ByteArray` 作 RAM | 是（脚本加载即设） | opcode：PR [#4035](https://github.com/ruffle-rs/ruffle/pull/4035)（2022，13 个 `{S,L}i{8,16,32}` / `{S,L}f{32,64}` / `Sxi*`）。setter：PR [#12308](https://github.com/ruffle-rs/ruffle/pull/12308)。**0.6.0 默认域内存行为：未知，要测。** |
| `li8/si8/li32/si32` | 是（XOR 循环） | 同上，应有。 |
| `F_malloc` / `sbrk` / `ByteArray.length` 扩展 | 是 | 依赖 `domainMemory` 与 `atomicCompareAndSwapLength`（`sbrk.as:24`，仅线程路径）。单线程走 `ram_init.length = newLen`。 |
| `casi32` / `mfence` | 否（除非 Worker 类存在且 `___isthreaded`） | **缺**。[#13137](https://github.com/ruffle-rs/ruffle/issues/13137) Crossbridge OpenMP sample 就是 `casi32` 找不到。 |
| `flash.system.Worker` + shareable ByteArray | 否（加密不 `newThread`） | PR [#24066](https://github.com/ruffle-rs/ruffle/pull/24066) 只做状态机、不真开线程（相对 0.6.0 很新）。 |
| ABC / AVM2 类、包名超长 | 是 | Ruffle 解析 ABC 没问题；超长名是 FFDec 的痛，不是播放器的痛。 |

**推断**：单线程 XOR 加密在「Worker 类不存在或为假」时，Ruffle 有机会跑通。风险是 Ruffle 0.6.0 **已经暴露** `Worker` 但没实现 `casi32`，FlasCC 会走原子分支然后 `ReferenceError #1069`。这是进游戏后的 **一票否决项**，必须用真实 `Client.swf`+DLL 打一包再看控制台。

替代方案（FlasCC 失败时）：把 `MEncrypt`/`MDecrypt` 重写成 JS/Rust（21 字节密钥在 `L__2E_str5`，算法已在 AS 里摊开），宿主侧编解码，SWF 只负责显示——或完全抛弃 Socket，自研协议库对接 `GameSer`。

Crossbridge 其它已知缺口（非本客户端热路径，作对照）：[#13161](https://github.com/ruffle-rs/ruffle/issues/13161) HelloWorld 空函数指针（已关）；[#23488](https://github.com/ruffle-rs/ruffle/issues/23488) Lua SWC `u64` 乘法不同步；[#13135](https://github.com/ruffle-rs/ruffle/issues/13135) Sample 05 输出不对。说明 **「FlasCC 能 load ≠ 语义与官方 Flash 一致」**。

## Ruffle 支持状况（网络核对）

官方页（抓取 当下 master 站点，**不是** 0.6.0 冻结数据）：

- 兼容性：<https://ruffle.rs/compatibility> — AVM2 Language **90%** / API **82%**（AVM1 99% / 82%）。摩尔客户端全是 AVM2。
- 项目说明：<https://github.com/ruffle-rs/ruffle/blob/master/README.md>
- 使用与配置：<https://github.com/ruffle-rs/ruffle/wiki/Using-Ruffle>
- FAQ Socket：<https://github.com/ruffle-rs/ruffle/wiki/Frequently-Asked-Questions-For-Users#how-can-i-connect-to-a-tcpsocket-or-xmlsocket-from-the-web>
- npm 当前 latest 已是 **0.7.1**（2026-10-07）；本仓库钉 0.6.0。评估时不要把 nightly 新修当 0.6.0 已有。

配置项（wiki，与 `mygo/public/ruffle/ruffle.js` 字符串一致）里和本客户端相关的：

| 配置 | 默认 | 本客户端 |
| --- | --- | --- |
| `allowScriptAccess` | JS API `false`；polyfill 同域为真 | Web 必须 `true`，否则 `get_sid` 全空 |
| `socketProxy` | `[]` | Web 必填，见下 |
| `allowNetworking` | `"all"` | 保持 `"all"`（`"internal"`/`"none"` 会禁 `navigateToURL` 和 `ExternalInterface.call`） |
| `openUrlMode` | `"allow"` | 登录页外链 |
| `playerVersion` | `32` | 原厂 Pepper 是 **21.0.0.204**（`01-`）。**未知** 是否有代码读 `Capabilities.version` 做分支；右键菜单会显示。可试 `"playerVersion": 21` |
| `playerRuntime` | `"flashPlayer"` | 不要开 `"air"` |
| `upgradeToHttps` | 页面是 https 则为真 | 官方站点是 `http://mole.61.com/`。若宿主 https、资源 http，会被升级或混合内容拦截。镜像同源部署可避开 |
| `credentialAllowList` | `[]` | 跨域带 cookie 才需要 |
| `backgroundExecutionMode` | `"none"` | 切后台会停帧、掉线。要保活用 `"mainThread"` |
| `maxExecutionDuration` | `15` | FlasCC `F_malloc_init` 很重，**推断** 第一次加密可能超时，宜加大 |
| `base` | `null` | 指向 `http://mole.61.com/` 或本地镜像根，否则相对路径 DLL 404 |
| `contextMenu` | `"on"` | 可关，避免和原厂右键抢 |

Socket 实现（观察 Ruffle 源码 <https://raw.githubusercontent.com/ruffle-rs/ruffle/master/core/src/avm2/globals/flash/net/Socket.as>）：类完整，`connect/read/write/flush/endian/objectEncoding` 均 `native`；`bytesPending` 仍 stub。桌面 = 真 TCP；Web = 只走 `socketProxy` 列表里的 `ws://`。[#24374](https://github.com/ruffle-rs/ruffle/issues/24374) 指出大块 AMF3 `Socket.readObject()` 仍可能坏——摩尔协议以自定义二进制 + `MessageEncrypt` 为主，**推断** 少用 AMF 读 Socket。

`FileReference.download`：PR [#23930](https://github.com/ruffle-rs/ruffle/pull/23930)。`LocalConnection` tracking [#259](https://github.com/ruffle-rs/ruffle/issues/259)。`ExternalInterface` AVM1 tracking [#291](https://github.com/ruffle-rs/ruffle/issues/291)（Web 侧 AS3 EI 已能用，桌面 #2067 仍在 [#21280](https://github.com/ruffle-rs/ruffle/issues/21280)）。视频 [#723](https://github.com/ruffle-rs/ruffle/issues/723)。

## 结论三档

### (a) 现在就能用 Ruffle 跑的部分

观察 + 推断（未用 0.6.0 实打 `Client.swf`，故不能升格为观察）：

- **显示列表**：MovieClip / Sprite / Button / Bitmap / TextField / 滤镜（Glow / ColorMatrix）/ 几何，占 import 面绝大部分。这是 Ruffle AVM2 最熟的区域。
- **HTTP 资源加载**：`URLRequest`/`URLLoader`/`URLStream` + `Loader` 进 `ApplicationDomain`。版本清单 zlib（`TaomeeVersionLoader.as:77` `uncompress()`）、`ext.xml`、`LoginHome.swf`/`Login.swf`/`main_resource.swf`、5 个 DLL 的 **下载与实例化** 不依赖 Socket。
- **独立播放器门槛**：`playerType != PlugIn/ActiveX` → 不要求 EI（`Client.as:82-90`）。用 Ruffle 桌面或 `playerType` 非插件的嵌入，加载器不会在 EI 上自杀。
- **无** Stage3D / Camera / Microphone / XMLSocket / IME / `DatagramSocket`。
- **Flex 自带进 SWF**，不靠播放器提供 `mx.*`。
- **SharedObject 读自己的登录缓存**、音效 `Sound`、`navigateToURL` 外链、右键菜单（功能可降级）。
- **登录首页 FLV**：VP6/H.264 在 Ruffle 视频矩阵里已实现；仍需实测 `summerFlv.flv` 编码。

这些足够做「能看到加载动画和登录 UI」的 PoC，**不足以进游戏**。

### (b) 需要特定版本 / 配置

Web（现代 Chromium / 本仓库 mygo 宿主）最小配置：

```javascript
window.RufflePlayer = window.RufflePlayer || {};
window.RufflePlayer.config = {
  publicPath: "/ruffle/",
  polyfills: false,
  allowScriptAccess: true,          // ExternalInterface
  allowNetworking: "all",
  openUrlMode: "allow",
  playerRuntime: "flashPlayer",
  playerVersion: 21,                // 对齐 Pepper 21；先 A/B 32
  upgradeToHttps: false,            // 官方全是 http
  maxExecutionDuration: 60,         // FlasCC malloc_init
  backgroundExecutionMode: "mainThread",
  socketProxy: [
    // 登录（Server.xml MOUrl / 1863 诸服务，以实抓为准）
    { host: "login.mole.61.com", port: 1863, proxyUrl: "ws://127.0.0.1:18163" },
    // 游戏（02- 观察值）
    { host: "123.206.131.63", port: 3200, proxyUrl: "ws://127.0.0.1:13200" },
    { host: "123.206.131.236", port: 1863, proxyUrl: "ws://127.0.0.1:11863" },
  ],
};
```

配套：

1. **Websockify**（或自写 WS↔TCP）按 FAQ 把上面每个 `proxyUrl` 转到真实 IP:port。<https://github.com/novnc/websockify>
2. 宿主页实现 `get_sid` / `get_uid` / `getUrlParams` / `set_sid` / `showHero` / `openInnerFrame`…（与 `02-`、日后 `14-webpage-contract.md` 对齐）。`eval` 注入的浏览器探测可给空实现。
3. **CORS**：SWF/DLL 若跨域，资源服务器 `Access-Control-Allow-Origin`。wiki「Configure CORS Header」。
4. **CSP**：`script-src` 含 `'wasm-unsafe-eval'`。
5. `base` 指到站点根，相对路径 `dll/*.swf` 才能解析。
6. 不要设 `--disable-socket`（那是桌面 CLI 禁 Socket 的方向；本客户端 **必须开 Socket**）。wiki 桌面 `ruffle --help` 才有等价开关；Web 没有「禁 Socket」flag，只是不配 `socketProxy` 就会连失败。
7. policy 文件：Web + `socketProxy` **不走** Flash 843 策略；桌面直连时，Ruffle 对 `Security.loadPolicyFile("xmlsocket://…")` 的实现完整度 **未知**。若桌面连不上，先在本机用 `curl` 确认 `GameSer:3200` 通，再查 Ruffle 是否仍要策略文件。
8. 考虑升到 **0.7.x / nightly**：`FileReference.download`、Worker 状态机、domainMemory 边角都比 0.6.0 新。0.6.0 只适合当「仓库已有二进制」的基线，不适合当最终播放器。

桌面 Ruffle：TCP Socket **不用** proxy；改为补 EI（目前官方基本没有）或放弃网页会话、走 SWF 内登录。`SharedObject` 落在 `~/Library/Application Support/ruffle/SharedObjects/`。

### (c) 明确不行 / 高风险 + 替代

| 缺口 | 为什么 | 替代 |
| --- | --- | --- |
| 浏览器里裸 TCP | 规范禁止。Ruffle 也不会开例外。 | `socketProxy` + Websockify；或游戏服改听 WebSocket；或 **自研协议库**（JS/Rust）完全不经过 Flash Socket。 |
| FlasCC `casi32` / 真 Worker | [#13137](https://github.com/ruffle-rs/ruffle/issues/13137) 仍开。加密热路径默认避开，但 Worker 类一出现就会踩。 | 实测；失败则把 `com.fcc.MEncrypt/MDecrypt` 重写到宿主（算法已摊开），或自研协议栈。 |
| FlasCC 与官方 Flash 的数值/内存语义 | [#23488](https://github.com/ruffle-rs/ruffle/issues/23488) 等。XOR 循环短，风险低于完整 libc，但 `F_malloc_init` 会跑 sysctl/getenv 桩。 | 同上；用已知明文包对比加解密输出。 |
| Ruffle 桌面 `ExternalInterface` | [#21280](https://github.com/ruffle-rs/ruffle/issues/21280) #2067。 | 只用 Web 宿主；或桌面走 SWF 登录 UI，不用网页 sid。 |
| `LocalConnection` 小游戏（`SEI`） | tracking [#259](https://github.com/ruffle-rs/ruffle/issues/259) 不全；还夹 EI `openGameLayer`。 | 小游戏模块降级/重写；主世界不依赖它。 |
| `FileReference.upload` | 仍 stub。 | 截图下载可等 0.7+；上传改宿主 `<input type=file>`。 |
| 843/`xmlsocket://` 策略服务器 | Ruffle 实现完整度未知；Web proxy 绕过。 | Web 不依赖；桌面不通再补。 |
| Pepper 专属 / `Capabilities.playerType=="PlugIn"` 行为 | Ruffle 不是 PPAPI。 | 保持非 PlugIn，或宿主谎报。 |
| 完整「可维护、无原厂」目标（`00-`） | 即便 Ruffle 能进游戏，仍绑 4 MB 闭源 ABC + FlasCC。 | 长期：协议/资源规格化 + 自研客户端；Ruffle 只是过渡期显示层。 |

**不要做的**：指望 Ruffle 当 Pepper 的 drop-in；在浏览器里不开 proxy 去连 `GameSer:3200`；把 `allowNetworking` 设成 `none`；用 `playerRuntime: "air"`。

## 建议路径（推断）

1. **PoC A（低成本）**：Ruffle 0.6.0/0.7.x + 本地镜像 + `base` 指向镜像，只跑到 `LoginHome`/`Login` UI。验证 Loader 合域、版本清单、EI 开关。
2. **PoC B**：给登录 Socket 配 `socketProxy`，看 `LoginSocket.connect` 是否 `CONNECT`。登录协议本身不走 FlasCC。
3. **PoC C（否决点）**：加载 5 个 DLL 后发一包加密消息。若 `domainMemory`/`F_malloc`/`casi32` 炸，停止扩 Ruffle，转自研 `MessageEncrypt`。
4. 只有 C 通过，才值得把 Electron 11 换成「现代壳 + Ruffle WASM」。否则 Ruffle 只覆盖 **资源查看器 / 登录皮**，游戏协议必须离开 Flash。

## 未知（实跑清单）

- Ruffle 0.6.0 的 `Capabilities.playerType` 实际字符串。
- `ApplicationDomain.domainMemory` setter 在 0.6.0 是否完整。
- `F_malloc_init` 是否触发 `casi32`（取决于 `workerClass` / `___isthreaded`）。
- `Security.loadPolicyFile("xmlsocket://…")` 在桌面 Ruffle 是否仍被强制。
- `summerFlv.flv` 编码。
- `Socket.readObject` AMF3 是否出现在登录/游戏热路径（静态看主路径是自定义二进制）。
- `playerVersion` 21 vs 32 有无业务分支。
