# 02 — 加载链：网页 → Client.swf → 版本管理 → DLL → MainEntry

证据：`re/target/mirror/Client.swf` 反编译源码
`re/target/mirror-export/Client.swf/scripts/`，以及线上配置
`config/Server.xml`、`resource/xml/ext.xml`、`version/zzz_config.txt`（`re/target/mirror/`）。

## 入口

`http://mole.61.com/` 首页在 `#flashContent` 里用 swfobject 干掉降级 iframe
（`//webres.61.com/common/flash/common_micro.html?game=mole`，"没 Flash 就下载微端"页），
换成 `Client.swf`（960×560）。微端 Electron 里 Flash 可用，所以走 SWF 分支。

`Client.swf`（SWF v14 / AS3，13 个 DoABC）里的类：

| 类 | 作用 |
| --- | --- |
| `Client` | 主控：资源加载、登录、拉起引擎 |
| `ClientTool` | `ExternalInterface` 桥、登录会话解析、统计埋点 |
| `DLLLoader` | 读 `resource/xml/ext.xml`，串行加载核心 DLL |
| `TaomeeVersionManager` / `TaomeeVersionLoader` / `TaomeeVersionEvent` | 版本清单与 URL 加版本号 |
| `LoadingPanel` / `LoadingPanel` 资源 | 加载进度 UI |
| `Stats` / `org.taomee.stat.StatisticsManager` | 统计上报 |
| `mx.core.*`、`ClientTool_statistics` | Flex 依赖 + 内嵌埋点表 |

## Client 构造函数（`Client.as` 20-52 行）

```as3
Security.allowDomain("*");
stage.scaleMode = StageScaleMode.NO_SCALE;
ClientTool.inst.send(256);                      // 统计
if (Capabilities.playerType == "PlugIn" || "ActiveX") {
    if (ExternalInterface.available) init(); else showError();   // 必须是浏览器插件环境
} else init();                                   // 独立播放器（standalone）也放行
```

> 推断：`playerType` 为 `StandAlone` 时直接 init，说明**用 Ruffle 独立播放器打开 `Client.swf`
> 不会被"非法客户端"拦截**；只有在插件环境里拿不到 `ExternalInterface` 才报错。
> （Ruffle 是否支持 `Capabilities.playerType`/`ExternalInterface` 需要实测确认。）

## 版本清单协议（`TaomeeVersionManager.as` / `TaomeeVersionLoader.as`）

1. `GET version/zzz_config.txt?<random>` → 纯文本，内容是一个秒级时间戳
   （现在线上是 `1452075536`，即 2016-01-06；**这个文件已经十年没更新了**）。
2. 拼出 `version/version<ts>.swf` 并 `URLStream` 读取。它不是 SWF，是裸二进制：
   ```
   uint32 BE  version        = 20140805  (TaomeeVersionManager.VERSION，不匹配直接抛错)
   uint32 BE  lastModified   = <ts>
   bytes      zlib(body)                 // ByteArray.uncompress()
   body: uint32 BE count
         count × (uint32 BE pathHash, uint32 BE fileMtime 秒)
   ```
   2026-10 抓到的线上清单：**57833 条**，mtime 范围 2014-01-23 ~ 2016-01-06。
3. 路径 → hash：sdbm（路径用 `/` 分隔，大小写敏感），32 位无符号减法回绕后取低 31 位：
   ```js
   function pathHash(s) { let h = 0;
     for (const c of s) h = (c.codePointAt(0) + (h<<6) + (h<<16) - h) >>> 0;
     return h & 0x7FFFFFFF; }
   ```
   已验证：与线上清单里 `dll/TaomeeCoreDLL.swf`、`resource/login/Login.swf` 等条目一致。
4. 资源 URL = 相对路径 + `?<fileMtime*1000 → base36>`（有 `hasRandom` 时再追加 `&<0..999>`）。
   例：`resource/login/LoginHome.swf` → `?ij2o74r4`。
5. 清单 mtime 和真实文件时间已经脱节（服务器文件 2022–2026 还在更新），
   **这个 query 只是缓存穿透参数，服务器不校验**；我们抓资源可以完全忽略它。

**维护要点**：清单格式、VERSION 常量（20140805）、hash 算法是硬约束；
`Client.swf` 里 `VERSION` 与服务器清单不匹配就会拒绝启动。原厂若要更新加载器，必须同步这个值。

## DLL 加载（`DLLLoader.as`）

1. `GET resource/xml/ext.xml`（带版本参数），根节点 `<taomee debug="0">`：
   - `<ext>` 里每个 `<item name path ver>` 是一条 DLL；`path` 相对站点根。
   - `<beans><group id><Bean id class/></group></beans>` 是**对象容器的装配表**
     （`id` 全局名 → `class` 全限定类名），交给引擎的 `MainEntry`。
2. 逐条 `Loader.load(URLRequest)` 到 `ApplicationDomain.currentDomain`（**同一域，类直接合并**）。
3. `dllArrayByte = writeObject([{name,path,ver},...])`（AMF3 序列化）留给 `MainEntry` 备用。

当前线上 `ext.xml`（5 个 DLL，全部 200）：

| path | 大小 | 线上 Last-Modified |
| --- | --- | --- |
| `dll/TaomeeCoreDLL.swf` | 1,133,615 | 2022-12-26 |
| `dll/ClientConfigDLL.swf` | 799,655 | 2025-11-07 |
| `dll/ClientCommonDLL.swf` | 429,461 | 2026-08-24 |
| `dll/ClientSocketDLL.swf` | 523,182 | 2022-12-26 |
| `dll/ClientAppDLL.swf` | 1,252,419 | 2026-08-24 |

> 观察：2026 年还在改 `ClientAppDLL`/`ClientCommonDLL`/`ClientConfigDLL`，**游戏是活的**。
> 5 个 DLL 合计约 4 MB，是整个客户端引擎。

## 启动时序（`Client.as`）

```
init()
 └─ VersionManager.load("version/zzz_config.txt")          // 先拿清单
     └─ onInitVersion: 载 resource/xml/logo/loadingWord.xml  // 随机文案，"_" 分隔
         └─ 载 module/external/logo/randomMC.swf            // 加载背景 randomMC
             └─ 载 resource/ui/main_resource.swf            // 全局 UI（RES_BG / mainLoad 类）
                 └─ loadLoginHome()
                     ├─ 有会话（见下）→ enterLoginLogic()   // 已登录，直接进
                     └─ 无 → 载 resource/login/LoginHome.swf // 注册/登录首页
                             └─ enterLogin → 载 config/Server.xml
                                 └─ 载 resource/login/Login.swf
                                     └─ loginSucc → DLLLoader 载 5 个 DLL
                                         └─ new com.core.MainEntry() ← 游戏引擎
```

`MainEntry.init(...)` 的入参就是引擎要的全部环境（`Client.as` startGame）：

```as3
mainEntry.init(_serverXml,
               loginData.serNameDict,   // 区服名表
               DLLLoader.beanData,      // ext.xml 的 <beans>
               _resAppDomain,           // main_resource.swf 的域
               loginData.ip, loginData.port,
               loginData.userID, loginData.session,
               loginData.serverID, loginData.serverList,
               dllLoader.dllArrayByte,  // AMF3 的 DLL 清单
               loginData.type, loginData.adByte);
```

## 会话来源（`ClientTool.as`）

`ClientTool.loginSession` 走 `ExternalInterface.call("get_sid")`，拿到**十六进制字符串**：

```
hex → ByteArray:  uint32 BE userID + session bytes
```

`get_uid()` / `get_sid()` / `getUrlParams()` 都是**网页侧**提供的函数（见 `14-webpage-contract.md`）。

## 服务器地址（`config/Server.xml`，观察值）

```xml
<taomee MOUrl="login.mole.61.com" allversion="A=A0.30" regversion="B=B0.1" .../>
<Email ip="123.206.131.236" port="1863"/> <DirSer ...同/> <RegistSer .../> <Visitor .../>
<GameSer ip="123.206.131.63" port="3200"/>
```

- `MOUrl` 给 `Login.swf` 用（账号/登录服务，见 `10-login-protocol.md`）。
- `GameSer 123.206.131.63:3200` 是进游戏后的游戏服长连接（见 `11-game-socket.md`）。
- 端口 1863 的几个服务（Email/DirSer/RegistSer/Visitor）在 5 个 DLL 的引用待确认，
  目前只观察到 `Server.xml` 里的声明。
