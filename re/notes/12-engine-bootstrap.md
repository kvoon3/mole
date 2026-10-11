# 12 — 游戏引擎启动与配置体系（MainEntry / Bean 容器 / staticData / 加载管线 / 地图 / SO）

引擎本体 = 登录后由 `Client.swf` 拉起的 `com.core.MainEntry`（ClientCommonDLL），
配置分两层：编译期内嵌在 `ClientConfigDLL.swf` 的 58 张表（`com.global.staticData`）+
运行时按需下载的 `resource/xml/**`；所有运行时加载统一走 `VL → TaomeeVersionManager` 加版本号。
7 个 Bean（ext.xml `<beans>`）在地图首次初始化后按序实例化，`MapControlLogic` 收尾并进入可玩状态。

**路径缩写**（本笔记 `file:line` 均相对 `re/target/mirror-export/`）：
`CL/`=Client.swf、`TC/`=dll/TaomeeCoreDLL.swf、`Cfg/`=dll/ClientConfigDLL.swf、
`CC/`=dll/ClientCommonDLL.swf、`CS/`=dll/ClientSocketDLL.swf、`CA/`=dll/ClientAppDLL.swf（后接 `/scripts/`）。

---

## 1. com.core.MainEntry：init(...) 与启动顺序

签名（观察，`CC/scripts/com/core/MainEntry.as:87`）：
`init(serXml:XML, serNameDict:Dictionary, beanXml:XML, resApp:ApplicationDomain, ip:String, port:int, userID:int, session:ByteArray, serverID:uint, serverArrs:Array, dllBytes:ByteArray, loginType:uint, adByte:ByteArray)`。
调用点：`CL/scripts/Client.as:424`（startGame 内，419-420 反射 `new com.core.MainEntry` 并 addChild；423 行先调 `setConfig(TaomeeVersionManager, debug)`）。

13 个参数的用途（观察，`MainEntry.as:88-111`）：

| # | 参数 | 用途 |
|---|------|------|
| 1 | `serXml` | `config/Server.xml` 的 XML；`initVerSion()`(102) → `ServerInfo.parseXML`（拆出 MOUrl/Email/DirSer/RegistSer/Visitor/GameSer 等 ip:port，`CC/.../com/core/info/ServerInfo.as:42`）+ `VersionInfo.parseXML`（拆 allversion/regversion/indexversion/uiversion/mapversion/moduleversion/ErrorWeb 写入 `Links`，`CC/.../com/core/info/VersionInfo.as:30-49`） |
| 2 | `serNameDict` | 区服名表 → `ServerListManager.setup(serNameDict)`（93；`CC/.../com/core/manager/ServerListManager.as`） |
| 3 | `beanXml` | ext.xml 的 `<beans>` 装配表 → `BeanManager.config(beanXml)`（94） |
| 4 | `resApp` | `main_resource.swf` 的 ApplicationDomain → `LoadingManager.setApp(resApp)`（92），加载进度条 UI 素材库（`CC/.../com/core/manager/LoadingManager.as:15-24`） |
| 5/6 | `ip`,`port` | 游戏服（在线服）长连接地址，存字段后在 `loadOverRootMC` 传给 `MainManager.init`（135）→ `LocalUserInfo(ip,port).connectSocket()`（`CC/.../com/core/MainManager.as:118-121`、`CC/.../com/core/info/LocalUserInfo.as:724-727`） |
| 7 | `userID` | 存 `_userID`（99）；`MainManager.init` 里写 `ER.ID`、`MsgHead.UserID`（`MainManager.as:90-99`） |
| 8 | `session` | 登录会话字节 → `MsgHead.Session`（`MainManager.as:97-99`），每次发包带上的鉴权头 |
| 9 | `serverID` | 存 `_serverID`（95）→ `GV.serverID`，登录包 writeShort（`CC/.../com/core/socketlogic/ClientOnLineSerSocket.as:224`） |
| 10 | `serverArrs` | 区服列表 → `GV.serverArrs`（`MainManager.as:92-93`），`ER.serverName = serverArrs[serverID]` |
| 11 | `dllBytes` | DLLLoader 的 AMF3 DLL 清单 → `GV.dllArrayByte`（101）；下游消费者**未知**（全库 grep 仅此一处赋值） |
| 12 | `loginType` | 静态 `_loginType`，暴露 `MainEntry.loginType` getter（58-61）；具体分支语义**未知** |
| 13 | `adByte` | 静态 `_adByte`，暴露 `MainEntry.adByte`（63-66）；消费者**未知** |

init 尾部的初始化序列（观察，`MainEntry.as:102-111`）：
`initVerSion(serXml)` → `GoodsInfo.parseXML(XMLInfo.SuitXmlData)`（物品/套装主数据，见 §3）
→ `SocketXMLManager.initXML(XMLInfo.socketXmlData)`（命令号→处理类路由表）→ `postCardManager.info(XMLInfo.postListXML)`（`CC/.../com/core/manager/postCardManager.as:15`）
→ 反射 `com.module.npc::NPC.init()`（106-109，从 `XMLInfo.NPCTalkXML` 构建 NPC 信息哈希，`CA/.../com/module/npc/NPC.as:28-52`）→ `loadindex()`。

**启动后加载顺序**（观察）：
1. `loadindex()`：`MCLoader("resource/ui/index.swf", …, Loading.MAIN_LOAD, "加载摩尔庄园......")`（122；MCLoader 见 §4）。失败直接 throw（142-147）。
2. `loadOverRootMC`：index.swf 的 ApplicationDomain → `IndexManager.setIndexApp2`（131，通用 UI 素材：Alert、升级特效等，`CC/.../com/core/manager/IndexManager.as:30-50`）→ `MainManager.init(ip,port,userID,session,serverID,serverArr)`（135）。
3. `MainManager.init`：设置 GF/GV 全局 → 启动 30 分钟 GC 定时器（>100MB 清对象池，`MainManager.as:100-105,216-222`）→ `loadUserInfo`：新建 `LocalUserInfo(ip,port)` 直连游戏服拉个人资料（115-121）。
4. `onGetUserInfo`：加载 `resource/ui/ui.swf`（44,127）→ 加载 `resource/ui/topUI.swf`（125）→ `BoneInfo.Init()`（人形骨骼）→ `initMapManageView()`（122-152）。
5. `initMapManageView`：反射 `com.view.MapManageView.MapManageView` → `defaultMap(mcloader)`（进入当前地图）→ 事件 INIT 后反射 `com.mole.app.MainAppEntry.setup()`（157-168）。
6. `onMapInitComplete`：首次走 `initBean()` → `BeanManager.start("1")`（§2），完成后再 `MainAppEntry.setup1()`（171-183）。
7. `MainAppEntry.setup/setup1`：拉起 40+ 个业务 manager（任务、NPC 对话、活动、键盘、Tips、广播……`CA/.../com/mole/app/MainAppEntry.as:69-127`），`setup1` 末尾发埋点 11（128）。

> 推断：index.swf 是"游戏框架壳"（弹窗/特效/通用 UI 库），ui.swf 是控件库，topUI.swf 是常驻顶栏；
> 地图 swf 里的 MC 才是 `GV.MC_mapFrame`（§5）。

## 2. Bean 容器：ext.xml `<beans>` → BeanManager

- 装配数据：`re/target/mirror/resource/xml/ext.xml:9-19`，一个 group `<group id="1">`，7 个 `<Bean id class/>`：
  `dynamicUserLogic`(com.logic.PeopleCountLogic)、`StageActionLogic`、`JobLogic`、`JobView`(com.view)、
  `itemSystemLogic`、`toolLogic`、`MapControlLogic`。由 `DLLLoader` 从 ext.xml 原文取出（见 02-loader-chain），
  经 `MainEntry.init` 第 3 参进入 `BeanManager.config()`（观察，`TC/scripts/org/taomee/bean/BeanManager.as:32-52`：按 group 存 `id→BeanNodeInfo{id,className}` 到 `_map`）。
- 启动：`BeanManager.start("1")`（`CC/.../com/core/MainManager.as:178`；BeanManager.as:56-73）：
  顺序 shift 队列，`getDefinitionByName(className)` 反射 `new`，`instance.start()` 后 `getBeanInstance(id)` 可取（BeanManager.as:80-95, 75-77）。
- 链式推进：Bean 类继承 `org.taomee.bean.BaseBean`，其 `finish()` 调 `BeanManager.initClasses()` 实例化下一个（`TC/.../bean/BaseBean.as:13-16`）。7 个 Bean 全部继承 BaseBean 且 `start()` 里同步 `finish()`（观察：`JobView.as:18`、`JobLogic.as:22,142-147`、`dynamicUserLogic.as:6,18-31`、`StageActionLogic.as:20,239-256`、`itemSystemLogic.as:10,32-55`、`toolLogic.as:17,29-40`、`MapControlLogic` 的 start 57-61）。
- 完成回调：`MainManager.onBeanComplete` 取 `JobView`/`JobLogic` 单例挂 `GV.JobViews/GV.JobLogics`，并把 `SEI`（gameSimulator）根 MC 设好（`MainManager.as:183-188`）。重复 start 会抛 `"processoring"`；id 不存在抛 `"id error"`（BeanManager.as:57-59, 67-69）。
- 与 com.logic / com.view 的关系（观察）：Bean 容器是**业务单例的装配清单**——logic 侧（com.logic.*）与 view 侧（com.view.*）各一个 Job 对，其余是跨切面逻辑（人数统计、舞台动作、道具系统、工具条、地图控制）。它们不卸载，`MapControlLogic.init()` 在每次换图时被再次调用（`MainManager.as:168-175` 中 `mapControlLogic.init()`）。
- 另有 `org.taomee.bean.BeanSprite/BeanEvent`（TC/.../bean/）是显示对象版 Bean，与容器无直接关系（**未知**是否还有别的 group id 在用；线上 ext.xml 只有 "1"）。

## 3. 静态配置表：ClientConfigDLL `com.global.staticData`

**来源：全部编译期内嵌，无运行时下载**（观察）。三种形态：

1. **DefineBinaryData + ByteArrayAsset（58 张）**：`Cfg/scripts/**/*_xmlClas.as` / `XMLInfo_*.as` 带
   `[Embed(source="/_assets/<cid>_….bin")]`（如 `database/InfosocketXmlData_xmlClas.as:5-10`），内容是纯 XML 文本；
   包装类 `public static const socketXmlData:XML = XML(new xmlClas())`（`database/InfosocketXmlData.as:7-9`）。
   > 勘误：`re/target/mirror-binaries/dll/ClientConfigDLL.swf/manifest.json` 的 `symbols` 数组与 `payloads` 的
   > 按位配对是错位的（symbols[0]='\x05' 即异常）；**以 FFDec 嵌入元数据 `_assets/<cid>_<类名>` 为准**。
   > 校验例：cid18=InfosocketXmlData_xmlClas(166037B)↔0018.bin 内容 `<main><onlineServer>`✓；
   > cid11=InfoSuit_xmlClas(62102B)↔0011.bin `<Suit Name="套装动作">`✓；cid4=kfcQuestion↔0004.bin `<Questions>`✓。
2. **压缩 AMF3 二进制（1 张，最重要的物品主数据）**：`XMLInfo_itemXmlData`（cid41，308884B zlib，
   解压 1,336,936B AMF3，首字节 0x0A）。由 `GoodsInfo.parseXML` 消费：
   `tba.uncompress(); tba.readObject()`（`CC/.../com/common/data/goodsInfo/GoodsInfo.as:27-30`）→ 全物品字典 `data[itemID]`（typeObject.resourePath/name/plantName 等），支撑 `getItemPathByID`、`GetFullURLByItemId` 等图标/动画路径拼接（GoodsInfo.as:135-205）。
3. **源码内联字面量（若干大表）**：`MapsConfig.MapsInfo`（`CC/.../com/global/staticData/MapsConfig.as:6`，1557 行地图元数据：name/note/className/isHSL/isNewMap/canFly…）、`InfoWorldMapXML.WorldMapXML`（`Cfg/.../database/InfoWorldMapXML.as:6`，1394 行世界地图节点）、`InfojobListXML.jobListXML`（SMC 职业任务文案，`:5` 起）、`InfopetSkillListXML`（拉姆技能，`:5`）、`InfoVip_levelArray`、`InfoworldMapTips` 等。

入口门面：`XMLInfo`（`Cfg/.../com/global/staticData/XMLInfo.as`）把上述全部暴露为静态字段（:85-381），
`VERSION:int = 65`（:78，语义**未知**）。初始化时机分两类：编译期 const（类首次引用时构造）+ `MainEntry.init` 显式触发的三个（§1）。其余表在各自业务首次访问时惰性初始化。

58 张内嵌表 → 主要消费者举例（观察）：
socketXmlData→SocketXMLManager；SuitXmlData→GoodsInfo（套装+物品）；itemXmlData→物品主数据；
postListXML→postCardManager（答题卡）；bgMusicXmlData→背景音乐表；GameConfigCls→全局数值；
NPC 对话/NPCJob/餐厅/拉姆教室/天使乐园/魔法精灵(magicSpirit)/元素骑士(elementKnight)/摩尔兽(mole_beast_*)/新年天使(newAngel*)/好汉抢山(gameKing)/KFC 等活动表 → 各活动模块。
（cid→类全表可用上文 FFDec 规则从 `Cfg/scripts` 一键重建；此处不逐条罗列。）

运行时**另行下载**的 XML 与内嵌表互补：`resource/xml/ModuleInfoList.xml`（模块清单）、`resource/xml/task/TaskSummary.xml`、`resource/xml/NPCInfoList.xml`、`resource/xml/BoardcastMessage.xml`、`resource/xml/SuitSwap.xml`、`resource/xml/socket/SocketErrorConfig.xml`、`resource/xml/NPC/NPCJoblist<mapID>.xml`、各活动 xml（证据见 §8）。

## 4. 资源加载管线

**统一版本化入口（观察）**：
- `VL`（`CC/scripts/VL.as:46-58`）：包装 `Client.swf` 传入的 `TaomeeVersionManager`（`MainEntry.setConfig`→`VL.setup`，MainEntry.as:81-84）。`VL.getURLRequest(url, nameSpace="all")` → `_o.getInstance(nameSpace).getURLRequest(url)`，`getVerURLByNameSpace` 负责按版本清单给 URL 加 mtime-base36 query（`CL/scripts/com/taomee/plugins/versionManager/TaomeeVersionManager.as:71,170-181`）；debug 时再补 `&dr=<rand>`（VL.as:60-66）。
- **所有引擎内加载器都过 VL**：BaseMCLoader.doLoad（`CC/.../com/core/newloader/BaseMCLoader.as:47-53`）、ResLoader（`CC/.../com/core/download/ResLoader.as:47`）、XMLLoader（`CC/.../com/core/newloader/XMLLoader.as:27`）、各业务直接 `VL.getURLRequest(...)`。→ **是，运行时资源全部走 TaomeeVersionManager**（未发现绕过者）。

**加载器三套（观察）**：
1. `BaseMCLoader/MCLoader`（com.core.newloader）：flash.display.Loader 包装；MCLoader 加载样式 `Loading.getLoadingStyle(style,title)`（`MCLoader.as:24-30`；样式常量 `com/core/loading/Loading.as:16-22`：MAIN_LOAD=-1 全屏/JUST_TITLE/TITLE_AND_PERCENT/NO_ALL），带进度 UI 与自动关闭。
2. `DownLoadManager`（com.core.download，静态服务池）：`add(url,type,isKey,…)` 返回 resID + `addEvent(resID,complete,…)`；`ResLoader` 按 `ResType`（`ResType.as:5-9`：STRING→URLLoader(binary)、DISPLAY_OBJECT/BITMAP→Loader+指定 ApplicationDomain）加载；10 秒超时（ResLoader.as:26-32）；`isKey` 资源失败自动重试一次（`DownLoadManager.as:133-146`）。
3. `LoaderList`（com.core.newloader，优先级队列，HIGHEST…LOWEST 五档，`LoaderList.as:12-20`）与 `AssetsManage/AssetManager`（声音/SWF 库管理，`IncludeLib`，`CC/.../com/core/manager/AssetsManage.as:48`）。

**加载的目录字面量（grep 观察，节选；完整清单见 §8）**：`resource/ui|map|xml|cloth|goods|farm|home|pet|petSkill|petcloth|body|allJob|bgSounds|soundLib|worldMap|movie|task|newTask|NPC|lucas…`、`module/external|game|pig|gameUI|field|PK…`。规则性路径：物品图标 `resource/{分类}/icon/<itemID>.swf`（GoodsInfo.as:151-205 按 ID 段分流：123xxxx 种子→farm、127xxxx→farm、130xxxx→car、162-164xxxx→siren、else→typeObject.resourePath+"icon/"）；服装动画 `resource/cloth/swf/<id>.swf`、身体部件 `resource/body/<Act>/<action>/<bone>.swf`（`CA/.../com/view/PeopleView/BoneInfo.as:74`）。

## 5. 地图/场景系统

**类组织（观察）**：
- 引擎侧壳：`com.view.MapManageView.MapManageView`（CA/...，换图状态机+加载）与 Bean `com.logic.MapControlLogic.MapControlLogic`（每图业务重启）。
- 新架构：`com.mole.app.map.*`（CA/.../com/mole/app/map/）：`MapManager`（enterMap 入口+协议派发）、`MapControl`（XML 配置装配）、`MapBase/MapMaterialBase/MapLevel`、`object/MapNPCObject|MapTriggerObject`。
- 地图元数据：`MapsConfig.MapsInfo[mapID]`（MapsConfig.as:6）→ `com.core.info.MapInfo` 实例（`MapInfo.as:71-78` 逐字段拷贝：className、isHSL、hideMount…）。
- 每图视图类：`com.view.mapView.<className>`（className 来自 MapsConfig；`MapControl.as:43-58` 反射实例化并 `setLibrary(地图域)`）。特殊世界：`com.view.LamuWorld`、`com.view.FightWorld`、家园/牧场/餐厅/教室各有 View（`MapManageView.as:393-433` 的 onLoadXXXComplete 系列）。

**一张地图由这些文件组装（观察+推断）**：
1. 服务端下发进图响应（`switchMapLogic` → `EnterMapOrRoomReq`，`CA/.../com/logic/switchMapLogic/switchMapLogic.as:9-28`；`MapManager.enterMap` 只是参数整形+校验，`MapManager.as:37-118`）。
2. 地图美术 swf：`resource/map/<mapID>.swf`（常规，mapID<1000）、`resource/map/activity/<mapID>.swf`（`maps.type` 活动）、`resource/map/Map_<mapID+10000>.swf`（isNewMap 新版，入口从 `map_mc` 取）、`resource/map/100.swf`（mapID≥1000 家园/小屋的底图）（URL 选择：`MapManageView.as:352-368`）。文档类须实现 `MapMaterialBase`（`MapManageView.as:371-376`）。
3. 地图对象配置：`resource/map/Map_<10000+mapID>.xml`（`MapControl.as:26,71-73`，DownLoadManager STRING）→ `<NpcList>`、`<Triggers>`、`<Talks>` 三段（`MapControl.as:86-118`）。
4. （可选）地图 NPC 职业任务：`resource/xml/NPC/NPCJoblist<mapID>.xml`（`MapControlLogic.as:121`）；背景音乐：`resource/bgSounds/<mapID>/…`（`CC/.../com/core/music/MapSound.as:20` + TopicMusicManager）。
5. 进入后 `NPC.addNPCInMap()` 按任务状态布 NPC（`MapControlLogic.as:134`）。

加载进度 UI 全屏样式 MAIN_LOAD；换图时 `removeAllCon()` 清 alert/app/game/dialog/mapMovie/top 各层（`MapManageView.as:122-138`）。

## 6. 核心 manager/全局类清单（一段话一个）

引擎层（CC/com/core）：
- `MainEntry`：引擎入口 Sprite，持有登录参数与静态 loginType/adByte（§1）。
- `MainManager`：引擎中控（静态）：按层级取 stage/root、加载 ui/topUI、驱动 Bean 与 MainAppEntry、30 分钟 GC（§1）。
- `LevelManager`：显示层管理：960×560 固定舞台，建 map/game/app/tool/top/alert/tip/debug/dialog/mapMovie/loading 分层（`LevelManager.as:12-45`）。
- `IndexManager`/`UIManager`/`LoadingManager`：三个 ApplicationDomain→UILibrary 适配器（index.swf 库 / ui.swf 库 / main_resource.swf 进度条库），按名取 MovieClip/SimpleButton。
- `ServerListManager`：区服名表缓存（init 参数 2）。`SocketXMLManager`+`SocketDataManager`：内嵌 socketXmlData → 命令号→(class,action,static,db) 路由表；`ClientOnLineSerSocket` 构造时取 `onlineServer` 段挂在 ProxySocket.note 上（`ClientOnLineSerSocket.as:106-116`）。
- `EventManager`/`postCardManager`/`AssetManager`/`AssetsManage`：事件中心复用、答题卡数据、SWF/位图资产加载、声音库加载器（IncludeLib）。
- `LocalUserInfo`（com.core.info）：全体静态 getter/setter 的玩家档案（昵称/经验/四维/VIP/地图/背包…938 行）+ 首个游戏服连接（724-734）。`ServerInfo`/`VersionInfo`/`MapInfo`/`ServerUpTime`：Server.xml 解析、版本号落地、地图元数据包装、服务器时间。
- `GF`/`GV`/`ER`（CC 顶层）：全局函数（sendSocket 拼包头 `GF.as:600-625`、换图、SO 高分 `825-857`）、全局变量（onlineSocket、MC_mapFrame、Lib、soundAssets…`GV.as:42-72`）、错误码常量。
- `ClientOnLineSerSocket`（com.core.socketlogic）：游戏服长连接：`Security.loadPolicyFile("xmlsocket://ip:port")`（114）、连上即 `onlineSerLogin()`（loginOnlineSre 包，217-235）、6 秒连不上转备用地址（126-131）。协议细节归 11-game-socket.md。

App 层（CA/com/mole/app/manager 等，节选核心）：
- `ModuleManager`：读 `resource/xml/ModuleInfoList.xml`，按地图事件开关外部模块 swf（`module/external|game`，`ModuleManager.as:33-51`），换图 closeAll。
- `TaskManager`（com.mole.app.task）：`TaskSummary.xml` 总表+`resource/xml/task/` 分表，任务状态机/进图触发（`TaskManager.as:48-61,247-261`）。
- `NPC`（com.module.npc）+`NPCInfoManager`/`NPCDialogManager`：NPC 静态库（内嵌 NPCTalkXML）+运行时 NPCInfoList.xml+对话树。
- `PeopleManager`（app/manager）与 `com.view.PeopleView.PeopleManageView/BoneInfo`：同屏玩家容器与纸娃娃装配（身体 Bone swf 拼装）。
- `PetManager`：拉姆随身/出战校验；宠物详情在 `com.module.pet.*`（面板/喂养/技能）。
- `itemSystemLogic`（Bean）：地图采集物/职业物品系统，走 TaskGetListProtocol 拉取（§2）。
- `JobLogic`/`JobView`（Bean 对）：SMC 职业逻辑+视图。`toolLogic`（Bean）：工具条。
- `MapManager`/`MapControlLogic`/`switchMapLogic`：§5。
- 其余活动/运营类 manager（OnlineManager、SessionManager、BroadcastMessageManager、KFC*、IceBaby、LoginGift、VipMonthPay、StatisticsManager/NewStatisticsManager 埋点等）：各管一个活动或系统，模式同为"setup() 订阅 socket 命令号 + 加载自家 xml/swf"。
- 技能/战斗：静态表在 Cfg（petSkillListXML、elementKnight*、magicSpirit*、angelFight 走运行时 `resource/xml/angelFight/af_skills.xml`，`CA/.../com/module/angelFight/AngelFightMain.as:184`）；战斗入口 `com.module.fight.FightEntry`；技能表现 swf 在 `resource/petSkill/icon/`、`resource/petcloth/swf2/pet<level>/skill_<type>.swf`（`CA/.../com/module/npc/npcInstance/LamuNPC.as:177-187`）。

## 7. 本地存储（SharedObject）

- **主存储 `MoleSharedObject`**（CC/.../com/mole/net/MoleSharedObject.as）：`SharedObject.getLocal("mole/"+userID, "/")`（:75）**按用户分档**，5 秒合并 flush（:37-50）。存（grep 观察）：画质档 `imageLevelIndex`/`imageFightLevelIndex`（:25-27）、活动标记（`taleJack` TaskTaleJack.as:54-58、`lastLogin` MainAppEntry.as:193-206）、小游戏高分 `data.HighScoreObj["game"+id]`（GF.as:825-845）、通用 KV `data.sovalue["mole"+att]`（GF.as:807-823）、好友删除/分组标记（DeleteFriendView/FView，经 `MainManager.getGlobalObject()`）、创意涂色等（throwHitTest、checkCloth…）。
- **账号簿 `LoginShared`**：`SharedObject.getLocal("mole/login","/")`（CC/.../com/core/login/LoginShared.as:223）多账号列表（nick/userCode/clothArray，:51,195），登录时回填 LocalUserInfo。
- **杂项独立 SO**：`hulupuGroupList`（葫芦分组，`CA/.../com/module/friendList/friendView/GView.as:114`）、`customProbability`（概率型活动通用计数，spaceName 自定义，`CC/.../com/common/util/customProbability.as:27`）、digTreasure/creatShareObject 封装（职业活动进度）。
- 失败兜底：SO 被禁用时 trace 后吞掉（MoleSharedObject.as:30-36），游戏不崩。
- 微端 Electron 的 Flash 插件会把 SO 落在插件用户目录（**未知**具体路径，需实跑确认）。

## 8. "要跑起来至少需要哪些运行时资源路径"（从代码字面量提取）

引擎启动硬依赖（缺一不可，观察）：
```
version/zzz_config.txt                     # 版本清单时间戳（02-loader-chain）
version/version<ts>.swf                    # 二进制版本清单（57833 条）
resource/xml/ext.xml                       # DLL 装配表
dll/TaomeeCoreDLL.swf  dll/ClientConfigDLL.swf  dll/ClientCommonDLL.swf
dll/ClientSocketDLL.swf  dll/ClientAppDLL.swf
config/Server.xml                          # 服务器地址/版本号
resource/xml/logo/loadingWord.xml          # 登录期文案
module/external/logo/randomMC.swf          # 加载背景
resource/ui/main_resource.swf              # 进度条素材库
resource/login/LoginHome.swf  resource/login/Login.swf   # 登录/注册
resource/ui/index.swf  resource/ui/ui.swf  resource/ui/topUI.swf  # 游戏框架三件套
```
进游戏后按需（目录级，数量大）：
```
resource/map/<mapID>.swf                   # 每张地图（含 100.swf 家园底图）
resource/map/activity/<mapID>.swf  resource/map/Map_<10000+mapID>.swf
resource/map/Map_<10000+mapID>.xml         # NPC/触发器/对话
resource/xml/NPC/NPCJoblist<mapID>.xml
resource/xml/task/TaskSummary.xml + resource/xml/task/*.xml
resource/xml/ModuleInfoList.xml  resource/xml/NPCInfoList.xml
resource/xml/BoardcastMessage.xml  resource/xml/SuitSwap.xml  resource/xml/swap/*.xml
resource/xml/socket/SocketErrorConfig.xml
resource/xml/messages.xml  resource/xml/petfood.xml  resource/xml/petTalk.xml
resource/xml/ListPetClass.xml  resource/xml/JDGoodsXmlData.xml  resource/xml/Riddle.xml …
resource/bgSounds/<mapID>/*.mp3  resource/soundLib/lib1.swf
resource/goods/icon/*.swf  resource/cloth/{icon,swf,slicon}/*.swf  resource/body/**/*.swf
resource/allJob/{icon,AlertPic,mainJobIcon}/**.swf  resource/worldMap/*.swf
resource/farm/**  resource/home/item/swf/**  resource/pet*/**  resource/movie/*.swf
resource/newTask/activity/*.swf  resource/lucas/**  resource/task/longPackageMC.swf …
module/external/*.swf  module/game/*.swf  module/pig/*.swf  module/field/*.swf …
```
> 维护提示：query 版本参数可忽略（02-loader-chain 结论）；但**路径本身与大小写敏感**（sdbm hash 按
> `/` 分隔原路径计算），自建镜像需逐字保留目录名。抓包复核归后续笔记。

## 未知/待验证清单

- `GV.dllArrayByte`、`MainEntry.loginType/adByte` 的实际消费者（grep 无果，可能只喂给个别活动模块）。
- `XMLInfo.VERSION=65` 与 Server.xml `allversion`（A=A0.30）在服务器侧是否被校验。
- Bean 是否支持除 "1" 外的 group；`BeanSprite` 是否有运行时使用。
- index.swf/ui.swf/topUI.swf 内部符号清单（需 FFDec 导出这三个 swf 的 scripts，材料已在 mirror/）。
- SharedObject 在微端 Electron 下的落盘路径；Ruffle 对 `xmlsocket://` policy 的兼容性。
