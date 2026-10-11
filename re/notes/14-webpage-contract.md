# 14 — 网页侧与 Flash 的契约（ExternalInterface / 页面 JS / 代签登录）

**摘要**
- SWF 通过 `ExternalInterface.call` 使用页面约 **15 个** JS 函数（get_sid/get_uid/getUrlParams/set_sid/showHero/openInnerFrame/closeInnerFrame/getBrowserType/getBrowserVersion/getAd/eval/js_alert + SEI 小游戏层 6 个）；页面→SWF 回调注册了 6 个名字，但 **当前线上页面一条也调不通**（DOM id 对不上 + 注册链是死代码）。
- 代签核心：URL `?uid=<uid>&sid=<hex>`，`sid` = `B2S(uint32BE(userID) + session字节)` 的小写十六进制；SWF 用 `S2B` 逆出 `userID + session` 直接登录，**不需要密码**。
- 登录完成后**不刷新页面、不改 URL**；`set_sid` 只是让页面记住 hex 供 30 小时内跨游戏链接续签用（且当前构建里调用链已断）。
- 微端无 UA 检测；门槛在 SWF：`playerType==PlugIn/ActiveX` 时 `ExternalInterface.available` 必须为真，否则显示"非法客户端"。
- 无 Flash 降级：swfobject v1.5 检测失败时不替换 `#flashContent`，页面里的 `common_micro.html?game=mole` iframe 就是微端下载页（`wd_download.json`：mole → Win `dl.61.com/mole/Mole.exe` / Mac `dl.61.com/mole/Mole.dmg`）。

## 0. 材料与哈希（本次抓取）

线上首页及 JS 镜像在 `re/target/mirror/web/`（`re/target/` 不入库）：

| 文件 | sha256 | 备注 |
| --- | --- | --- |
| `web/index.html` | `1c7409a5a5bc7c3e6e802a656763d1bbadfb59ba918f2700c5f12a3ab2d72f11` | http://mole.61.com/ 原样 |
| `web/js/game-topbar_20120813.js` | `103029bfa49ef23cf35abb4fc40c953bb988a1ef71cbb9121c6c3cce8b1eb0c2` | 顶栏：`window.getHostname`、`setCookie(domain=.61.com)`、`banner_version` |
| `web/js/main_rel_20120109.js` | `330ca7fe591683b8bce10594c110947e55ad3876f007409f11f9729f89b93ea2` | 淘米通用库：`window.T`、代签函数**第二份定义**、`getAd` |
| `web/js/swfobject.js` | `f484dbb1622c648eff246c31590dc8b8002a3ea0234790695812fd82cb05a8d3` | webres 版，**SWFObject v1.5**（"有IE11兼容添加"） |
| `web/js/swfobject_main.js` | `c20e8765e74fb30adb633151ae9b00ece099e8fbc61c906d6de47b84d562a386` | game-res `common/main/js/swfobject.js`，**v2.2**（`embedSWF` API） |
| `web/js/slide_banner_global.js` | `3f009b42d1de1425e86a5a0b31122998449f6e261e8c1291579531ceaa2eb598` | banner 轮播，与契约无关 |
| `web/js/down_rate.js` | `bfbddb3596a95c4087638dfc28a87a400b6684f341d4a5ae1812deaec916a926` | 测速上报（mole.61.com/500k.jpg + speedupload.taomee.com） |
| `web/js/jquery-1.11.1.min.js` | `42fc61114f19eed5e9cfe807414ca5b182f68eb8e27878992c33dbfdd8c680f3` | index.html:402 引用 |
| `web/js/gather.js` | `2c624feb626b46d0946882468aa81a4dc16b1c507ad14e043c76a44e32bf16fe` | main_rel 动态注入（support-res.61.com），**定义 `window.ad`** |
| `web/flash/common_micro.html` | `2c0a1fbd1b63311fdf6e5abe39cc8e3cca326c06f042d8bec2aff03bfe3e51df` | 无 Flash 时的微端下载页 |
| `web/flash/wd_download.json` | `2a977e6f7aa25dd25ac27a9bff7e2dfbbe265398a16b7cdb010283b36abde60c` | JSONP：`callback_wd_download([...])` |

SWF 侧证据统一以 `re/target/mirror-export/**.as` 行号为准。

> **观察**：线上首页是"2012 淘米原版 + 后期改动"的混合体。后期改动痕迹：`swfobject.js?202507311216` 的 2025 缓存戳（index.html:413）、页尾注入的 iframe 预览器代码块（`loadWebsite`/`resizeFrame`，index.html:862-1046）、`new Aegis(...)` 但**没有加载 Aegis SDK 的 script 标签**（index.html:852-861，运行时 ReferenceError，被 main_rel:1 的 `window.onerror=return false` 吞掉）。原版的 `#flashTextContent`、`J_heroClose`、`herofrm/heroframe`、小写 `#flashcontent` 元素**已不存在于当前 HTML**（只有 CSS 残留，index.html:15-24），这直接影响下面几条回调链。自研外壳应以 SWF 侧调用为准，页面按第 7 节最小集合重写。

## 1. 页面提供给 SWF 的函数清单

### 1.1 SWF 会 call 的页面函数

生效版本以**最后定义者**为准（经典脚本按文档顺序执行）：`set_sid/get_sid/add_session/get_uid/set_uid/add_uid/swf_obj/getAd` 的最终生效定义在 `main_rel_20120109.js`（index.html:744 加载，晚于 487 行的内联块）；`getUrlParams` 生效定义在 index.html:593（内联第二份，覆盖 347 的第一份）。

| # | 函数（生效签名） | 返回 | 生效定义 | SWF 调用点（时机） |
| --- | --- | --- | --- | --- |
| 1 | `get_sid()` | 十六进制字符串或 `undefined` | main_rel:268（内联副本 index.html:650） | ClientTool.as:120（`Client.loadLoginHome`，进 LoginHome 前查会话）；BringTagoutLogin.as:33（ClientCommonDLL，同逻辑）；resource/login/.../BringTagoutLogin.as:32（Login.swf 副本，`Login.enterPage`/`LoginOnePage` 经 LoginUtil.as:79-93 使用） |
| 2 | `get_uid()` | uid 字符串或 `undefined` | main_rel:288（内联副本 index.html:690） | Client.as:252（loadLoginHome，**返回值被丢弃**，仅为触发/兼容）；Login.as:214（`Login.showPage` 首次调用，uid→`LoginOnePage` 预填账号，type=2） |
| 3 | `getUrlParams()` | `{参数名:值}` 对象 | index.html:593-611（解析 `location.search`，`unescape`） | Client.as:109（`getWebArg("invite_uid")`，onLoadHomeSucc：有邀请人就 `openRegView()`）；MainAppEntry.as:175（`checkInvited`：`invite_uid`、`moling_id`，进游戏后发 LAXIN_NEW_PLAYER_REGISTER / MOLE_FAIRY_INVITATION_FRIEND） |
| 4 | `set_sid(session, flag)` | 无 | main_rel:258-266（内联副本 index.html:634） | BringTagoutLogin.as:48 与 Login.swf 副本 :47（`set_URL_Session`，见 §3/§5） |
| 5 | `showHero(sid)` | 无（打开 hero.61.com iframe 层） | index.html:721-730 | BringTagoutLogin.as:61 与 Login.swf 副本 :60（`set_game_URL_Session`；**未发现调用方**，静态代码中为预留）。⚠️ 当前页面无 `J_heroClose/herofrm/heroframe` 元素，实际会抛 TypeError |
| 6 | `openInnerFrame(url,w,h,top,left)` | 无（`#innerPopIframe` 里开 iframe） | index.html:769-780 | ToolSystemMenu.as:129（在线客服 `kf.61.com/user/addGameQuestion?...&sign=MD5(...)`，580×460 @50,190）；VideoSubjectManager.as:76（`v.61.com/51canimals/?session=<hex>&uid=`，400×270 @38,290，ShowplaceMap.as:81 触发） |
| 7 | `closeInnerFrame()` | 无 | index.html:782-788 | ToolSystemMenu.as:138；VideoSubjectManager.as:84 |
| 8 | `getBrowserType()` | "chrome"/"firefox"/"msie"/"opera"/"safari"/"unknown" | SWF 自己经 `eval` 注入（SendOnlineData.as:59）+ 页面 `window.T.browser`（main_rel:175-193, 236-238） | SendOnlineData.as:35、castleNewUserView.as:96（进游戏后统计，MainAppEntry.as:104 触发 init） |
| 9 | `getBrowserVersion()` | 版本串，读 `window.T.browser.version` | 同上（SendOnlineData.as:60） | SendOnlineData.as:36、castleNewUserView.as:97 |
| 10 | `getAd()` | 推广来源 tad 串（≤64 字符）或 "none" | main_rel:515-529（读 `window.ad.get.g()`，`ad` 由 gather.js 末行 `o.ad=E` 定义） | Login.as:47（登录页构造，早于 DLL 加载，取 `LoginData.adMsg`）；SendOnlineData.as:46、castleNewUserView.as:107 |
| 11 | `eval(code)` | — | 语言自带 | SendOnlineData.as:59-61、castleNewUserView.as:281-283：注入 getBrowserType/getBrowserVersion/getAd。**观察**：注入的 `getAd` 字符串少一个右花括号（SendOnlineData.as:61）→ SyntaxError → eval 抛错，页面原有 getAd（main_rel:515）反而保留生效 |
| 12 | `js_alert(msg)` | — | **线上页面未实现** | MainAppEntry.as:162/165（`checkInvited`，**每次进游戏必调** 165 行的"没有打印出了邀请人ID"调试调用；对不存在的函数 EI 按文档返回 null，静默，实跑待验证） |
| 13 | `closeGameLayer()` | 无 | **未实现**（小游戏宿主页才有） | SEI.as:273（`closeLayer`：小游戏/开屏动画退出时，gameID 49-52 还会发离开地图 socket） |
| 14 | `shake_xy(n)` / `shake_x(n)` / `shake_y(n)` | 无 | **未实现** | SEI.as:283/291/299（`Effect_shake*`；导出代码中无 AS 调用方，预留） |
| 15 | `openGameLayer(gameID,userID,Seq,version)` | 无 | **未实现** | SEI.as:312（`openGame`；screenMovie.as:63 以 gameID=10000 调用，开屏动画场景） |
| 16 | `hideMainLayer()` | 无 | **未实现** | SEI.as:340 |
| 17 | `alertMsg(msg)` | 无 | **未实现** | SEI.as:348 |
| 18 | `"function getURL(){return window.location.href;}"`（匿名字符串调用） | 当前 URL | — | LoginGiftManager.as:123（FiveYearBook：从 URL 找 `Y5DB_uid=` 触发回流奖励） |

**未实现的行为分级**：#12-17 当前页面上都不存在。`ExternalInterface.call` 调用不存在的函数——推断：按 Adobe 文档返回 `null` 不抛错（待实跑验证）；因此这些"未实现"在现网是**静默失败**，游戏主流程不受影响；只有 #1-#7、#10-#11 是登录/主功能路径。

### 1.2 页面定义但 SWF 不使用（或已死）

| 函数 | 定义 | 状态 |
| --- | --- | --- |
| `getSessionID()` / `getSign()` | index.html:337-345 | SWF **从不调用**；页面内也无调用方。`sign` 参数只出现在 kf.61.com 客服 URL 里且由 SWF 计算 MD5（ToolSystemMenu.as:126-128） |
| `getHostname()` | index.html:367-375、game-topbar:6-12（两份同实现） | SWF 不调用；给 61.com 统计/防 iframe 用 |
| `getUrlParams()` v1（含 `window.session` 覆盖） | index.html:347-364 | **被 593 的 v2 覆盖而失效**；`window.session` 注入通道死亡 |
| `getSwfUrl()` / `getLocation()` | index.html:613-628 | 无调用方（读 `userid`/`post` 参数，其他淘米页面遗留） |
| `add_session(obj,type)` | main_rel:273-282 | 页面链接续签入口；当前 HTML 无任何 `onclick=add_session`，且其 fallback `swf_obj(flash_name).getSession()` 见 §2 死链 |
| `add_uid(obj)` / `set_uid(id)` | main_rel:296-300 / 293-295 | `set_uid` **SWF 侧无调用者**（全库 grep 无 `set_uid` 字面量）；`add_uid` 无页面调用者 |
| `CloseMessageBox/CloseBox/resize_box` | index.html:492-591 | 充值 iframe 层（pay.61.com 子页面经 `document.domain="61.com"` 回调，index.html:488）；SWF 不直接调用 |
| `callActionScriptFunc(name)` / `thisMovie(name)` | index.html:790-800 | 通用页面→SWF 桥，无 SWF 关联 |
| `loadWebsite()` / `resizeFrame(w,h)` | index.html:877/903 | 2025 注入的公告 iframe 预览器，纯页面内部 |

### 1.3 页面→SWF 回调（`ExternalInterface.addCallback` 注册表）

| 回调名 | SWF 注册点 | 是否可达 |
| --- | --- | --- |
| `revertGameMsg` / `revertGameObj` / `revertGameByte` | SEI.as:62-64（SEI 构造，MainManager.as:187 `SEI.getSEI()` 触发） | 注册成功；但当前页面无小游戏宿主去调，正常游戏不需要 |
| `openVSubject` / `closeVSubject` | VideoSubjectManager.as:25-26（构造在 MainAppEntry.as:83 `setup()`） | 注册成功（挂在该 SWF 实例上）；页面无人调用 |
| `closeOnlineService` | ToolSystemMenu.as:130（打开客服 iframe 后注册） | 页面无人调用 |
| `getSession` | BringTagoutLogin.as:24（`addEvent()`）与 Login.swf 副本 :23 | **死代码**：全库 grep 无任何 `BringTagoutLogin.addEvent()` 调用方，`requestSessionByOnline` 静态变量也从未被赋值（MapControlLogic.as:81 只定义了同名方法）→ 回调从未注册 |
| `closeHero` | **无任何 SWF 注册** | `hideHero()`（index.html:739）调用会抛 TypeError；且 `hideHero` 本身无入口 |

**页面→SWF 的取实例方式也是断的（观察）**：`swf_obj(flash_name)`，最终 `flash_name='mymovie'`（main_rel:256，覆盖内联 index.html:630 的 `'myFlash'`）。而当前页面唯一成功嵌入的 SWF 是 swfobject v1.5 写进 `#flashContent` 的 **id="Client"**（index.html:417）。`window['mymovie']/document['mymovie']/getElementById('mymovie')` 全为 null → `add_session` 的续签回调和 `closeHero` 在现网必然抛错。第二处嵌入（index.html:747-800）在 IE 分支目标是**不存在的** `#flashTextContent`（swfobject 2.x 静默 no-op），非 IE 分支 `getElementById('flashcontent')`（小写）为 null 直接 TypeError——即第二嵌入整体是死的。

## 2. SWF 侧 ExternalInterface 字面量全表

`grep -rn 'ExternalInterface.(call|addCallback)' re/target/mirror-export` 的去重结果（`call("eval",...)` 注入 JS 见 §1.1 #11）：

**call（SWF→页面）**：`get_sid`（ClientTool.as:120；BringTagoutLogin.as:33；Login.swf BringTagoutLogin.as:32）、`get_uid`（Client.as:252；Login.as:214）、`getUrlParams`（Client.as:109；MainAppEntry.as:175）、`set_sid`（BringTagoutLogin.as:48；Login.swf :47）、`showHero`（BringTagoutLogin.as:61；Login.swf :60）、`openInnerFrame`（ToolSystemMenu.as:129；VideoSubjectManager.as:76）、`closeInnerFrame`（ToolSystemMenu.as:138；VideoSubjectManager.as:84）、`getBrowserType`/`getBrowserVersion`（SendOnlineData.as:35-36；castleNewUserView.as:96-97）、`getAd`（SendOnlineData.as:46；castleNewUserView.as:107；Login.as:47）、`js_alert`（MainAppEntry.as:162/165）、`closeGameLayer`/`shake_xy`/`shake_x`/`shake_y`/`openGameLayer`/`hideMainLayer`/`alertMsg`（SEI.as:273/283/291/299/312/340/348）、`eval`（SendOnlineData.as:59-61；castleNewUserView.as:281-283）、`"function getURL(){...}"`（LoginGiftManager.as:123）。

**addCallback（页面→SWF）**：`getSession`（BringTagoutLogin.as:24，死链）、`closeOnlineService`（ToolSystemMenu.as:130）、`openVSubject`/`closeVSubject`（VideoSubjectManager.as:25-26）、`revertGameMsg`/`revertGameObj`/`revertGameByte`（SEI.as:62-64）。Client.swf 本体（scripts/Client.swf）**不注册任何回调**；LoginHome.swf 无任何 ExternalInterface 代码。

**调用时机归纳**：`get_sid`/`get_uid`/`getUrlParams` 集中在启动链（main_resource.swf 加载完→loadLoginHome→Login 构造/enterPage）；`set_sid`/`showHero` 只在页面发起的续签路径；`openInnerFrame` 系进游戏后的功能面板；`getBrowserType`/`getBrowserVersion`/`getAd`/`js_alert` 在进游戏后（MainAppEntry）；SEI 的 7 个在小游戏/开屏动画层开关时。

## 3. 代签（sid 传递）机制

**URL 格式（观察）**
- 进游戏：`http://mole.61.com/?uid=<uid>&sid=<hex>`（`get_uid`=params['uid']，`get_sid`=params['sid']，main_rel:268-271/288-291）。
- SWF 主动跳其他产品时还有两种形态：`http://<game>.61.com?sid=<hex>`（jump_To_Product，BringTagoutLogin.as:64-68）与 `http://<game>.61.com?userid=<uid>&gameid=9&session=<hex>`（jump_To_Xiaoba，:71-75）、`pay.61.com/buy/paytype?...userid=&gameid=1&session=`（:77-81）、`bus.61.com/sign?...uid=&suid=&session=&invitecode=&game=mole`（:89-99）。`sign` query 参数对 mole 前端无消费者（见 §1.2）。

**hex 编解码（观察）**
- 编码 `B2S(ByteArray)`（BringTagoutLogin.as:101-114）：逐字节 `toString(16)`、不足两位补 0 → 小写 hex。解码 `S2B(s)`（BringTagoutLogin.as:116-131 抛异常版 / ClientTool.as:128-142 返回 null 版）：每 2 个字符 `parseInt(...,16)`。
- 载荷 = **uint32 大端 userID + session 原始字节**（ClientTool.as:96-111：`readUnsignedInt()` 后剩余字节全为 session；session 长度不固定，解码器不关心）。
- sid 的来源（游戏内侧）：在线 socket 命令 **2010**（BringTagoutLoginSocket.getSID，ClientSocketDLL `.../session/BringTagoutLoginSocket.as:15-27`），`MapControlLogic.as:85-93` 把响应体接到 `writeUnsignedInt(userID)` 之后形成载荷，再 `set_URL_Session` → 页面 `set_sid(hex, canJump)`。另有命令 **426** `get_GameSID(gameID)` 取跨小游戏 session（SessionManager.as:58/86 缓存为 `session151`，VideoSubjectManager.as:67 取 154）。

**页面侧 30 小时续签（观察，main_rel:251-282 / index.html:626-687）**
- `set_sid(session,flag)`：存 `sid`+时间戳；仅当 `flag` 真且全局 `game` 已被 `add_session` 设置过时 `window.open('http://'+game+'.61.com?sid='+session)`。
- `add_session(obj,type)`（页面导航链接用）：`online=30`（小时）。距 set_sid 不足 30h → 直接把 `obj.href` 改写成 `http://<type>.61.com?sid=<sid>` 放行；超 30h → 记下 `game=type` 并调 `swf_obj(flash_name).getSession()` 让 SWF 走 2010 拿新会话、返回 false 拦截本次跳转。⚠️ 如 §1.3，这条 SWF 回调在当前构建从未注册、flash_name 又对不上 → **整条续签闭环是死的**（推断：现网超 30h 后跨游戏跳转会抛 JS 错误且不跳转；正常玩法不经过它）。
- 登录侧消费：`Login.enterPage`（Login.as:126-158，loginSession 判定在 :143-146）`LoginUtil.loginSession` 解出 `userID>50000` 即进 `LoginOnePage`；`LoginOnePage.onLogin`（LoginOnePage.as:284-296）若页面 sid 的 userID 与输入框一致 → **免密直接 `enterGameConfrim()`**，session 塞进 `LoginData.session`（:261-266 初始化预填）。URL 带 `uid` 时 `Login.showPage`（Login.as:212-221）还会用 uid 预填账号（type=2），配合 sid 即全自动登录。

## 4. 微端 vs 普通浏览器

- **页面不做微端/UA 检测（观察）**。唯一的 UA 用途在 `common_micro.html`：`/macintosh|mac os x/i`、`/windows|win32/i` 决定下载按钮给 Win 还是 Mac 地址（common_micro.html:84-86, 129-139）。首页 `down_rate.js` 只做 CDN 测速上报，无分支。
- **门槛全部在 SWF（观察）**：`Client` 构造函数（Client.as:83-97）——`playerType == "PlugIn" || "ActiveX"` 时必须 `ExternalInterface.available`，否则 `showError()` 显示"你正在使用的是非法客户端…请直接访问 http://mole.61.com"并整页点击跳转（Client.as:124-137）；`StandAlone` 等其他 playerType 直接放行。微端 Electron 11 + PPAPI Flash 21 报告 `playerType="PlugIn"`、页面是真实 DOM 环境 → EI available → 通过（与 01/02 号笔记一致）。
- **推断**：Ruffle 等独立播放器 `playerType` 若非 PlugIn/ActiveX 则绕过检测；若以 PlugIn 自报但 EI 不可用会触发"非法客户端"文案。实跑待验证。
- 页面给 SWF 的必要参数只有 `allowScriptAccess="always"`（index.html:421 等）+ `Security.allowDomain("*")`（Client.as:36）。微端等价物：宿主窗口必须允许 NPAPI/PPAPI 风格的 EI 往返，且页面脚本可被 SWF 同步调用。

## 5. 登录完成后页面/URL 的更新

- **观察**：登录全程在 SWF 内完成（Login.swf → `dispatchEvent("loginSucc")` → Client.startGame，Client.as:378/412），**不触发页面刷新，不改 `location`**；页面 URL 上的 `?sid=` 原样保留。
- `set_sid` 的唯一调用方是 `MapControlLogic.requestSessionByOnline`（ClientAppDLL `MapControlLogic.as:91`），而它只能被页面的 `getSession` 回调触发——该回调从未注册（§1.3）。`set_uid` 无 SWF 调用方。→ **推断**：当前线上构建里，登录成功后页面侧 sid/uid 全局变量**永远不会被 SWF 更新**；页面 URL 的更新只发生在用户点击 61.com 跳转链接（`add_session`/`add_uid` 改 href，当前无绑定）或 SWF 的 `jump_To_*`（`navigateToURL _blank`，新开标签、不影响本页）。
- 因此自研外壳可以安全地简化：登录态完全由 SWF 自持（SharedObject `LoginShared` + 每次进游戏用 `get_sid` 重新校验），页面侧 `set_sid` 仅需兼容性实现（存变量即可）。

## 6. swfobject 降级与微端下载逻辑

- `#flashContent` 初始内容是 `<iframe src="//webres.61.com/common/flash/common_micro.html?game=mole">`（index.html:408）。随后用 **SWFObject v1.5** `new SWFObject("Client.swf?<ts>", "Client", "960", "560", "8", "#FFFFFF")` + `so.write("flashContent")`（index.html:414-425）。v1.5 `write()`（webres swfobject.js:150-166）：已装 Flash ≥ 8 → 替换容器 innerHTML（成功路径，微端必走）；检测失败且无 redirectUrl → **返回 false 且不动容器** → 微端下载 iframe 继续显示。这就是"没 Flash 就下微端"的降级机制（观察）。
- v1.5 还会 `window[id] = ...`（IE 情况）并把检测交给 `getPlayerVersion()`（navigator.plugins / ActiveXObject，含 IE11 兼容补丁）。
- 第二套嵌入代码（index.html:747-800，swfobject **v2.2** `embedSWF`，746 行才加载）目标元素缺失，**现网为死代码**（§1.3）；但 game-res 的 `common/main/js/swfobject.js`（v2.2）会把全局 `swfobject` 从 v1.5 覆盖为 v2.2 对象——自研页面不要复刻这个双重加载。
- 微端下载（common_micro.html:107-157）：JSONP 加载 `//webres.61.com/common/flash/wd_download.json?r=<rand>`（回调 `callback_wd_download`），按 `game == "mole"` 匹配；`type=="0"` 且 `system == (isWindows || isMac)`（'Win'/'Mac'）时把按钮 href 设为对应 url（去 `http:` 前缀，`target=_blank`）。**mole 条目（观察，wd_download.json）**：Win → `//dl.61.com/mole/Mole.exe`，Mac → `//dl.61.com/mole/Mole.dmg`（与 01 号笔记的 vendor/Mole.dmg 同源）。`instructions` 为空，无使用说明链接。

## 7. 自研外壳必须实现的页面 API 最小集合（TS）

```ts
/** SWF 通过 ExternalInterface.call 调用的页面函数（按必要性分级）。
 *  sid/sessionHex 约定：小写 hex，载荷 = uint32BE(userID) + session 原始字节（B2S/S2B，见 §3）。 */
interface GamePageAPI {
  // ---- P0：不实现无法进游戏 ----
  get_sid(): string | null;                    // URL ?sid= 的 hex；无则返回 null/undefined → SWF 走手动登录
  get_uid(): string | null;                    // URL ?uid=；Client.as:252 会丢弃返回值，Login.as:214 用于预填
  getUrlParams(): Record<string, string>;      // location.search 解析（unescape 即可，顺序无关）
  set_sid(sessionHex: string, canJump: boolean): void;  // 记录 sid+时间戳；canJump&&pendingGame 时 window.open
  // ---- P1：进游戏后的功能面板（缺失仅功能受损，EI 对缺失函数返回 null 不炸流程）----
  openInnerFrame(url: string, w: number, h: number, top: number, left: number): void; // 在 SWF 上叠 iframe
  closeInnerFrame(): void;
  getAd(): string;                             // 无推广体系则恒 "none"
  js_alert(msg: string): void;                 // 调试文案，console.log 即可（每次进游戏都会被调用）
  getBrowserType(): string;                    // SWF 会先 eval 注入；页面预置 "unknown" 兜底（依赖 window.T 可不做）
  getBrowserVersion(): string;                 // 同上，"0" 兜底
  showHero(sidHex: string): void;              // hero.61.com 嵌入层；自研可实现为 window.open
  // ---- P2：仅当要承载 SEI 小游戏/开屏动画层（gameID 49-52、10000）才需要 ----
  openGameLayer(gameID: number, userID: number, seq: number, version: string): void;
  closeGameLayer(): void;
  shake_xy(n: number): void; shake_x(n: number): void; shake_y(n: number): void;
  hideMainLayer(): void; alertMsg(msg: string): void;
}
```

宿主侧还需保证：页面以 http(s) 提供（EI 不在 file: 下工作，待实测）、`allowScriptAccess=always`、`window.eval` 可被 SWF 调用（无 CSP）、`document.domain` 无关紧要（微端不开 iframe 跨域）。**不需要**实现：`getSession`（SWF 从不注册成功）、`closeHero`、`closeOnlineService`、`openVSubject/closeVSubject`、`revertGame*`（除非复刻小游戏宿主）、`getSessionID/getSign/getLocation/getSwfUrl/add_session/add_uid/set_uid/loadWebsite/resizeFrame`。

## 8. 未解问题（未知）

- `ExternalInterface.call` 对不存在的 JS 函数在 PPAPI 21.0.0.204 的确切行为（文档说返回 null；未实跑验证）——影响 §1.1 #12-17 的"静默失败"判断。
- `get_uid` 在 Client.as:252 被调用但返回值丢弃：是给页面统计留的钩子还是残留代码，无法静态判定。
- `showHero`/`set_game_URL_Session` 与 SEI 的 `Effect_shake*` 在导出脚本中均无调用方，是否由未导出的 timeline 代码（DoABC 之外）触发未知。
- 线上首页被二次改动的主体（2025 年的预览器/Aegis 块）是官方运维还是第三方托管所致，静态无法判定；对契约无影响，但**镜像不应被视为原厂权威页面**。
