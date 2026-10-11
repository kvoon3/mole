# 16 — 游戏服命令总表（1234 条，含中文说明）

**摘要**：`ClientConfigDLL.swf` 内嵌了一份 166 KB 的 XML（`InfosocketXmlData_xmlClas`），
列出游戏服**全部 1234 个命令号**的：ID、中文说明、处理类/动作、若干标志位。
`MainEntry.init` 里 `SocketXMLManager.initXML(XMLInfo.socketXmlData)` 用它做 命令号→处理类 的路由。
我们把它导成了机器可读的 `re/analysis/socket-commands.json`。**这是协议面最完整的一手资料**——
不用逐个读 894 个协议类就能知道每个命令是干什么的。

分级：观察（XML 原文）。字段语义中 `class/action` 为【观察】，`static/db` 等标志为【推断】。

## 1. 位置与再生成

```bash
# 原始 XML（FFDec 导出，文件名带符号名）
re/target/mirror-export/dll/ClientConfigDLL.swf/binaryData/18_com.global.staticData.database.InfosocketXmlData_xmlClas_*.bin
# 等价来源（自研提取器，按 tag 序号）
re/target/mirror-binaries/dll/ClientConfigDLL.swf/0018.bin

# 命令表（已生成）
re/analysis/socket-commands.json     # [{id, note, class, action}, ...] 按 id 排序
```

XML 结构：

```xml
<main>
  <onlineServer>
    <!-- 没有对应外部类的命令号 -->
    <socket ID="202" note="未知" class="" action="" static="1" db="1"/>
    <!-- 对应外部类命令号 -->
    <socket ID="301" note="看报纸" class="action.ActionRes" action="stageAction" static="1"/>
    ...
  </onlineServer>
</main>
```

`class`/`action` 指向 `ClientSocketDLL.swf` 里 `com.logic.socket.<class>` 的处理类与静态方法/属性
（路由与分发细节见 `11-game-socket.md`）。

## 2. 结构统计

| 项 | 值 |
| --- | --- |
| 命令数 | **1234** |
| 有中文说明 | 1234（100%） |
| 有处理类 | 1229 |
| ID 范围 | 201 – 60020 |
| 顶层业务命名空间（按处理类统计） | pig 58、AngelFight 42、petSocket 41、farm 36、home 35、oneBigStreetSocket 33、lahmClassRoomSocket 32、siren 32、classSystem 28、angelPark 24 … |

## 3. 命令分段（观察，按 ID 区间）

| 区间 | 观察到的内容 |
| --- | --- |
| 201–299 | 登录与基础：201 `登录Online Server`、204 场景人物、207 基本属性、208 改名、210 开关门、211+ 宠物 |
| 3xx | 地图交互：301 看报纸、305 动作、307 选择题、318 捡道具、316 叨叨墙 |
| 1xxx–2xxx | 背包/道具/坐骑/小屋等（如 1242 坐骑重复提示，见 `MoleSocket.as:159`） |
| 3xxx–9xxx | 各玩法（天使、拉姆课堂、农场、猪、赛跑…） |
| 1xxxx–6xxxx | 后期活动/系统，最大 60020（`6020` 是每分钟时间同步） |

> 完整清单直接看 `re/analysis/socket-commands.json`，或用一条命令查：
> `python3 -c "import json;d=json.load(open('re/analysis/socket-commands.json'));print([x for x in d if x['id']==201])"`

## 4. 与包头的关系

命令号就是 17 字节头 `offset 5` 的 `uint32 cmdID`（同登录协议布局，见 `10-` §2）。
`MoleSocket.versionEvent` 对 **201 和 999** 有特判（见 `11-`）。

## 5. 维护用法

- **对版本差异**：原厂更新后重新导出这份 XML，和 `socket-commands.json` 做 diff，
  就知道加了/改了哪些协议——这是监控原厂改动的第一信号。
- **找实现**：拿到命令号 → JSON 里的 `class` → 去
  `re/target/mirror-export/dll/ClientSocketDLL.swf/scripts/com/logic/socket/<class>.as` 读包体结构。
- **空缺**：少数命令 `class=""`（没有外部处理类，可能由引擎内部处理），JSON 里保留空值。

## 6. 未知

- `static`/`db` 等标志位的准确语义（疑似"是否记录到动作历史/数据库"），需在 `SocketXMLManager` 里求证。
- 命令号在服务端是否还有此表之外的隐藏项。
