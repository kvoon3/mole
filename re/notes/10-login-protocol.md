# 10 — 登录协议（Login.swf ↔ login.mole.61.com:1863）

登录是 **明文 TCP `flash.net.Socket`**，17 字节大端头 + body；**不走 TLS、不走 XMLSocket、不走 MEncrypt**。主机先 `GET http://login.mole.61.com/ip.txt` 得 `ip:port`，失败则 `Server.xml` 的 `DirSer`（现网 `123.206.131.236:1863`），再失败硬编码 `123.150.163.99` / `125.39.236.145:1863`。密码 = `MD5(MD5(明文))` 的 32 位小写 hex；成功回 **16 字节 session**，选服后交给 `MainEntry.init`。网页 `get_sid` 可免密进选服页，**不能**跳过 Login.swf 直接进游戏。登录包无时间戳/随机数/防重放；连接是一问一答，收完即断。

分级：【观察】静态可见；【推断】需旁证；【未知】材料不够。行号相对 `re/target/mirror-export/**/scripts/`。字节序未显式设置，Flash `ByteArray`/`Socket` 默认 **big-endian**。

---

## 1. 传输与主机

【观察】登录通道是二进制 TCP Socket，端口 **1863**，无 TLS。

| 项 | 值 | 证据 |
| --- | --- | --- |
| API | `flash.net.Socket`（不是 `XMLSocket` / `SecureSocket`） | `LoginSocket.as:161` `_socket = new Socket()`，`:168` `connect(host,port)` |
| TLS | 否 | 全程 `Socket`，无 `SecureSocket` |
| 发现 | `GET http://{MOUrl}/ip.txt` 正文 `ip:port` | `Login.as:115` `"http://" + moleUrl + "/ip.txt"`；`:162-167` `split(":")` |
| MOUrl | `login.mole.61.com` | `config/Server.xml` `<taomee MOUrl="login.mole.61.com"/>`；`MoleServerConfigInfo.as:32` |
| ip.txt 失败 | `DirSer @ip @port` | `Login.as:169`；`LoginServerConfig.as:51` `new IPInfo(serXml.DirSer[0])` |
| 现网 DirSer | `123.206.131.236:1863` | `Server.xml` `<DirSer ip="123.206.131.236" port="1863"/>`（Email/RegistSer/Visitor 同） |
| 再失败 | `123.150.163.99`、`125.39.236.145`，端口 **1863** | `LoginSocket.as:39` `IP_LIST`；`:146` `setHostPort(IP_LIST[i], 1863)` |
| 超时 | 发送后 5s 未完整回包 → close + 换 IP | `LoginSocket.as:298-305` |
| 会话模型 | 一问一答；`queueCount==0` 主动 `close()` | `LoginSocket.as:262-265, 283-287` |
| HTTP 旁路 | 注册走 `account-httpd.61.com`；错误上报 `http://login.mole.61.com/client?...` | `Login.as:239`；`RegisterControl.as:35,72-86`；`SendLoginError.as:11,27` |

【观察】`LoginSocket` **不**调 `Security.loadPolicyFile`。Flash 播放器会自己向目标机 **:843** 要 policy；自研 TCP 客户端无此约束。游戏服才在同端口拉 policy（`ClientOnLineSerSocket.as:110`），与登录无关。

【观察】`LoginHome.swf` 无网络，只派发 `enterLogin`（`LoginHome.as:54,70`）。

连接时序：

```
Login.init(serverXml)
  GET http://login.mole.61.com/ip.txt     // 明文 HTTP :80
    成功 → setHostPort(ip, port)
    失败 → DirSer 123.206.131.236:1863
  用户点登录 → LoginSocket.send(pkt)
    未连接 → new Socket(); connect(host, port)
    5s 超时 / IO / SecurityError → 换 IP_LIST[i]:1863
    收齐一包且队列空 → socket.close()
```

---

## 2. 包格式（17 字节头）

【观察】请求 `LoginReqPkt.pack`、响应 `LoginResPkt` 共用 17 字节头。`Flash` 默认大端。

### 2.1 请求头 `packHead`（`LoginReqPkt.as:41-51`）

```
offset  size  类型           字段        值
0       4     uint32 BE      length      17 + bodyLen（整包）
4       1     uint8          version     恒 1
5       4     uint32 BE      cmdID       LoginCmd.*
9       4     uint32 BE      userID      米米号；邮箱登录/验证码 = 0
13      4     int32  BE      seq         恒 0（无序号）
```

```as3
_loc4_.writeUnsignedInt(PacketHeadLength + param3); // length
_loc4_.writeByte(1);                                 // version
_loc4_.writeUnsignedInt(param2);                     // cmd
_loc4_.writeUnsignedInt(param1);                     // userID
_loc4_.writeInt(0);                                  // seq
```

`pack`（`LoginReqPkt.as:16-28`）：`CMD_LOGIN(103)` / `CMD_CREATE_MOLE(107)` 时先往 body **追加 64 字节 adByte**，再组 head+body。

### 2.2 响应头 `parseHead`（`LoginResPkt.as:38-45`）

```
offset  size  类型           字段
0       4     uint32 BE      length      整包
4       1     uint8          version
5       4     uint32 BE      cmdID
9       4     uint32 BE      userID      登录成功时从此取米米号
13      4     uint32 BE      errorID     0=成功；>0 见 §2.4
17      …                    body        length-17 字节
```

【观察】`_seq` 声明了但从未赋值（`LoginResPkt.as:20,78-81`）。请求的 seq 槽位在响应里当 **errorID**。

粘包（`LoginSocket.as:201-275`）：先读 4 字节 length，不够则缓冲；`new LoginResPkt(chunk)` 从当前 position 读 17+body。`errorID>0` 弹表（5005 且非 LOGIN 除外）并 `dispatchError`；否则 `new Protocol(pkt)` + `dispatchCmd`。

### 2.3 TypeScript 头编解码

```ts
const HEAD = 17;
function packHead(userId: number, cmd: number, bodyLen: number): Buffer {
  const b = Buffer.alloc(HEAD); // BE
  b.writeUInt32BE(HEAD + bodyLen, 0);
  b.writeUInt8(1, 4);
  b.writeUInt32BE(cmd, 5);
  b.writeUInt32BE(userId >>> 0, 9);
  b.writeInt32BE(0, 13);
  return b;
}
function parseHead(buf: Buffer) {
  const length = buf.readUInt32BE(0);
  return { length, version: buf.readUInt8(4), cmdID: buf.readUInt32BE(5),
           userID: buf.readUInt32BE(9), errorID: buf.readUInt32BE(13),
           body: buf.subarray(HEAD, length) };
}
```

### 2.4 头 errorID（`LoginSocket.as:116-130`）

| errorID | UI 文案 |
| --- | --- |
| 0 | （成功，走 body） |
| 5001 | 未实名 / 未成年防沉迷（account.61.com） |
| 5002 | 久未登录冻结 |
| 5003 | 帐号与密码不符 |
| 5004 | 未激活（查邮件） |
| 5005 | 帐号错误；**CMD 105 时不当错误弹，改走建角** |
| 5006 | 永久封停 |
| 5007 | 系统错误 / 封停中 |
| 5008 | 协议不对 |
| 5009 | 密码错误次数太多 |
| 5010 | 昵称不合法 |
| 5011 | 关园时间 |
| 5012 / 5013 / 5014 | 封停 7 / 14 / 30 天 |
| （缺省 0 槽） | 线路繁忙 |

body 内还有 `flag`（密码错/验证码错），与头 errorID 是两套。

---

## 3. 命令表 `LoginCmd`（`type/LoginCmd.as:6-14`）

| ID | 常量 | 请求 | 响应解析类 | 语义 |
| --- | --- | --- | --- | --- |
| 101 | `CMD_GET_AUTHCODE` | 空 body，userID=0 | `GetAuthCodeProtocol` | 拉验证码图 |
| 103 | `CMD_LOGIN` | 米米号 **或** 邮箱/用户名/手机 + 密码 | `LoginProtocol` | 登录 |
| 105 | `CMD_GET_GOOD_SERVER_LIST` | session + loginType | `GetGoodServerListProtocol` | 推荐服 + 好友 + VIP |
| 106 | `CMD_GET_SERVER_LIST` | startId, endId, 好友列表 | `GetServerListProtocol` | 区间全服 |
| 107 | `CMD_CREATE_MOLE` | session + 默认昵称 | `CreateMoleProtocol` | 首次建角色 |

绑定：`LoginSocket.as:110-114`。无其它登录命令。【未知】服务端是否还有未引用 ID。

---

## 4. 各命令 body（写 TypeScript 客户端用）

字符串：`writeUTFBytes` = UTF-8，**无**长度前缀；`FillString(s,n)` 不足补 `0x00`，超出原样（`LoginUtil.as:54-74`）。固定宽字段按满宽写。

### 4.1 CMD 101 取验证码

- 请求：头 userID=0，body 空，整包 17 字节（`LoginPktParser.as:16-20`）。
- 响应 body（`GetAuthCodeProtocol.as:21-32`）：

```
uint32 BE flag
if flag == 1:
  16 bytes  codeID
  uint32 BE picLen
  picLen    图片/SWF 字节，Loader.loadBytes
```

UI flag（`LoginOneAuthCode.as:35-56`）：1 密码错太多；2 验证码错；3 帐号错；4 封号；5 系统/未实名；0 隐藏验证码。

【观察】解析器只在 `flag==1` 读图；2–5 仍 `show(codeID,picLoader)`，此时可能为 null。【推断】服务端 2–5 仍带同样结构，客户端漏读。

### 4.2 CMD 103 登录

两条路径同一 cmd，靠 **头 userID** + **body 开头** 区分（`LoginPktParser.as:23-86`）。

**米米号 `IdLogin(userID, pwd, authObj)`** — 头 userID = 米米号：

```
偏移  长度   内容
0     32     UTF-8：密码哈希 hex（见 §5）
32    4      uint32 BE loginType     本构建恒 0
36    4      uint32 BE const_1       恒 1
40    4      uint32 BE const_0       恒 0
44    22     验证码块（见下）
66    64     adByte（pack 追加）
合计  130
```

**邮箱/用户名/手机 `EmailLogin(account, pwd, authObj)`** — 头 userID = 0：

```
0     64     UTF-8 帐号 + 0x00 填充
64    32     密码哈希 hex
96    4      loginType
100   4      const_1 = 1
104   4      const_0 = 0
108   22     验证码块
130   64     adByte
合计  194
```

帐号形态（`Login.as:269-282` `getAccountState`）：

| 返回 | 正则 | 走哪条 |
| --- | --- | --- |
| 1 | `^[0-9]{5,10}$` | IdLogin |
| 2 | email / `^[a-zA-Z0-9_]{6,20}$` / `^[0-9]{11}$` | EmailLogin |
| 0 | 其它 | 不发包 |

验证码 22 字节（`LoginPktParser.as:37-49`）：无验证码 → 22 个 `0x00`。有则 `codeId`(16) + `writeUTFBytes(value)`，再 `length=22`（验证码文本最多 6 字节）。`authObj` 来自 `LoginOneAuthCode.authObj`（控件可见才非 null）。

【未知】`const_1`/`const_0` 无注释。【推断】渠道/版本占位与保留注册码，本构建写死 1 和 0。登录包 **没有** 独立「注册码」字段。

响应 `LoginProtocol.as:23-41`：

```
uint32 BE flag
if flag > 0:          // 失败，要验证码
  16 bytes codeID
  uint32 BE picLen
  picLen   图
else:                 // 成功
  16 bytes session → LoginData.session
头 userID → LoginData.userID
```

UI（`LoginOnePage.as:128-155`）：flag 0 成功（弱密则提示改密）；1「密码错误」；2「验证码错误」；>0 都展示新图。

### 4.3 CMD 105 推荐服

请求（`LoginPktParser.as:100-107`）：头 userID = 已登录米米号。

```
16 bytes session
uint32 BE loginType
```

响应（`GetGoodServerListProtocol.as:25-65`）：

```
uint32 BE count
count × ServerInfo
uint32 BE maxServerId
uint32 BE isVip          非 0 → true
uint32 BE friendCount
friendCount × { uint32 friendId, uint32 time }
```

`ServerInfo.initData`（`ServerInfo.as:27-36`）**30 字节**：

```
uint32 BE id
uint32 BE userCount     0–5 档，UI frame=userCount+1；5=满（非 VIP 不可进，LoginServerPage.as:386）
16 bytes  ip            UTF-8 + 0 填充，readUTFBytes(16)
uint16 BE port
uint32 BE friends       该服好友数
```

区名 **不在包里**，本地 `LoginServerConfig_ServerName` XML：`getServerName(id)`。`serNameDict` 键 `"ID_"+id`（`LoginServerConfig.as:80-90`）。列表第一条 `flag=1`（推荐）。

头 errorID=5005：未建角色 → 自动 CMD 107（`LoginServerPage.as:189-196`）。

### 4.4 CMD 106 区间服

请求（`LoginPktParser.as:110-132`）：

```
uint32 BE startId
uint32 BE endId          UI：1–100 或单 ID
uint32 BE friendCount
friendCount × uint32 BE friendId
```

【观察】写入 `.frend`，105 解析的是 `.friend`（`GetGoodServerListProtocol.as:61` vs `LoginPktParser.as:128`）——客户端拼写 bug，好友 ID 实际常发 0。MAX_SER=600（`LoginServerPage.as:18`）。

响应：`uint32 count` + `count × ServerInfo`，覆盖 `LoginData.serverList`。

### 4.5 CMD 107 建角色

请求（`LoginPktParser.as:88-97`）：

```
16 bytes session
16 bytes 昵称 UTF-8 填充    写死 "小摩尔"（UTF-8 9 字节 + 7×0x00）
uint32 BE 0                 【未知】颜色/形象
uint32 BE loginType
64 bytes  adByte            pack 追加
```

响应 body 不读，构造函数立刻再发 105（`CreateMoleProtocol.as:13-16`）。此时 socket 已因 queue=0 关闭，`send` 会重连。

---

## 5. 凭据

### 5.1 密码哈希 【观察】

`com.adobe.crypto.MD5.hash`：RFC 1321，`IntUtil.toHex` 小写 `0123456789abcdef`（`IntUtil.as:6,24-48`）。

```
wirePwd = (pwd.length == 32) ? pwd : MD5.hash(MD5.hash(pwd))
```

32 字符视为已是双重 MD5 hex，不再哈希（`LoginPktParser.as:26-33,60-66`）。本地记住密码会打乱 8 字节块，发送前还原：

```
upsetPwd:     MD5² 后  [8:16]+[0:8]+[24:32]+[16:24]     // 存 SharedObject
还原:         changeRemenberedPwdPos 逆置换              // LoginOnePage.as:320-322
```

（`LoginUtil.as:13-51`）

明文规则：非空且 ≥6（`LoginOnePage.as:304`）。弱密表 `RegCipher` 只在成功后弹窗，不改协议。

### 5.2 验证码 / authcode

1. 预取：选号页 `init` 有 userID 时发 101（`LoginOnePage.as:227`）。
2. 登录 flag>0 或 101 flag≠0 → 展示图，`authObj={codeId:ByteArray(16), value:输入}`。
3. 下次 103 带 22 字节块；刷新按钮再发 101。

图是 `Loader.loadBytes` 能吃的 JPEG/SWF 等。【未知】服务端具体格式。

### 5.3 注册码

登录 TCP **无注册码字段**。注册是另一条 HTTP（`Login.as:237-241`，`RegisterControl.as:66-86`）：

```
POST http://account-httpd.61.com/index.php
application/x-www-form-urlencoded
cmd=1102&pwd=&cfmpwd=&seccode=&gid=1&tad=
```

验证码图：`GET .../index.php?cmd=1101&type=4&rnd=`。成功 JSON `{result:0, userid:<米米号>}`，然后 `showPage(2,{type:1,userID,pwd,autoLogin:true})` 自动 103。`tad` 即广告位（§5.4）。

### 5.4 adByte 【观察】

`LoginData.getAdByte(64)`（`LoginData.as:44-57`）：64 字节缓冲，写入 `adMsg` 的 UTF-8，其余 0；无 `adMsg` 则 `"0"`。`adMsg` = `ExternalInterface.call("getAd")`（`Login.as:45-47`），网页 tad，截断 64。只追加到 103/107。进游戏后原样给 `MainEntry.adByte`，游戏登录 201 再写一次（`ClientOnLineSerSocket.as:243`）。

### 5.5 loginType 【观察】

`LoginData.loginType` 默认 0；构造里 EI 有无都赋 0（`Login.as:45-51`）。写入 103/105/107，再进 `MainEntry.loginType` → 游戏 201。日志称「登陆区道」（`LoginPktParser.as:107`）。本构建无其它取值。【未知】服务端是否认非 0。

---

## 6. 加密（登录不用；游戏服用）

### 6.1 登录 【观察】

`Login.swf` 不引用 `com.fcc` / `MessageEncrypt`，`LoginSocket.writeBytes` 原文。登录 **整包明文**。

### 6.2 MEncrypt 用在哪 【观察】

FlasCC 产物 `TaomeeCoreDLL` `com.fcc.MEncrypt` / `MDecrypt`。唯一调用：`MessageEncrypt.as:24,34` → `MoleSocket.encryptBody` / `outputCommand`（`MoleSocket.as:128,155`）。进游戏后的 17 字节头游戏包 **只加密 body**。门卫：

```as3
if (getDefinitionByName("com.taomee.mole.net.ConnectionServerAgent").size == 5477)
```

`ConnectionServerAgent.as:7,16-18`：静态 `size` 先 1754，`initialize()` 改成 **5477**（不是 ABC `Class.size`）。对不上则加解密空操作。

API 契约（无独立 `init`；密钥编译进 rodata）：

```
MEncrypt(in:ByteArray, inLen:int, out:ByteArray):void   // 写出 inLen+1
MDecrypt(in:ByteArray, inLen:int, out:ByteArray):void   // 写出 inLen-1
```

### 6.3 算法 【观察】自研，**不是** TEA/XXTEA/AES

`MEncrypt.as:32-110`：

1. `malloc(n)` 拷入；`malloc(n+1)` 输出。
2. `out[i] = in[i] XOR key[i % 21]`，`key` 为 `L__2E_str5` 起 21 字节循环（下标 21 回 0）。
3. `out[n]=0`；从尾到头 n 次：`out[i] |= out[i-1]>>>3`；`out[i-1] = (out[i-1]<<5) & 0xFF`。
4. `out[0] |= 3`；写出 **n+1** 字节。

`MDecrypt.as:29-105` 逆混合再 XOR，写出 **n-1** 字节。无密钥交换。

【未知】`L__2E_str5` 的 21 字节：FFDec 没导出该 getter。候选 `.rodata.str1.1`（`0005.bin` 43 字节）开头恰好 21 字节 `alchemist\x000123456789\x00`，**未证明**等于 str5。游戏服客户端必须从 `domainMemory` 或抓包标定。

---

## 7. 登录成功之后

### 7.1 `Login.loginData`（`Login.as:250-267`）

| 字段 | 来源 | 用途 |
| --- | --- | --- |
| `serNameDict` | `LoginServerConfig.nameDict` | `"ID_"+id` → 区名 |
| `ip` / `port` | 所选 `ServerInfo` | 游戏服 TCP |
| `userID` | 103 响应头 | 米米号 |
| `session` | 103 body 16 字节 | 凭证 |
| `serverID` | 所选服 id | 区号 |
| `serverList` | `ServerInfo[]` | 列表 |
| `type` | `loginType`（0） | 渠道 |
| `adByte` | `getAdByte()` 64 字节 | 广告 tad |

点服（`LoginServerPage.as:382-401`）写入 ip/port/serverID 后 `Login.enterGame()` → `loginSucc`。`createdMole` 声明了从未赋值。

### 7.2 session 【观察】

- 长度 **16 字节**，103 成功体；网页 sid 剩余字节也应是 16。
- 登录服：105/107 原文带上。
- `MainEntry.init` 原样保存 → `MainManager.init` → `MsgHead.Session` / `SessionLen`（`MainEntry.as:87-100,135`；`MainManager.as:63-80`）。
- 游戏服命令 **201** `loginOnlineSre`（`ClientOnLineSerSocket.as:218-244`）再带 session，并从中抽两个 uint 算校验串（**这是游戏握手，不是登录服**）：

```
session 布局（游戏侧读法，BE）：
  [0] u8 跳过  [1..2] u16 跳过  [3..6] u32 start1
  [7] u8 跳过  [8..9] u16 跳过  [10..13] u32 start2  [14..15] 未读
token = MD5( String(start2) + "hAo crAzy B" + String(start1) ).substr(6, 16)
// "hAo crAzy B" = "fREd hAo crAzy BAby in Our ProgRAm?".substr(5,11)
发包：17 头 + serverID(u16) + token(16 UTF-8) + sessionLen(i32) + session + loginType + adByte
```

【推断】16 字节是登录服发的不透明票据，内含可被游戏服复算的字段；登录 TCP 本身不当结构化数据用。

### 7.3 交给 `MainEntry` 【观察】

`Client.as:412-430` `startGame`：

```as3
mainEntry.init(_serverXml, loginData.serNameDict, DLLLoader.beanData, _resAppDomain,
  loginData.ip, loginData.port, loginData.userID, loginData.session,
  loginData.serverID, loginData.serverList, dllLoader.dllArrayByte,
  loginData.type, loginData.adByte);
```

之后 `LocalUserInfo.connectSocket()` → `ClientOnLineSerSocket(ip,port)` → 连上发 201。登录 socket 此时已销毁（`Login.destroy` → `LoginSocket.destroy`）。

---

## 8. ExternalInterface：`get_sid` / `get_uid`

网页契约细节见 `14-webpage-contract.md`。与登录相关：

**sid 编解码**（`ClientTool.as:90-142`，`BringTagoutLogin.as:32-47,101-131`）：

```
get_sid() → 偶长度小写 hex
S2B: 每 2 字符 parseInt(_,16)
载荷 = uint32 BE userID + session 剩余字节
```

**Client.loadLoginHome**（`Client.as:247-264`）：

```as3
var webUID:uint = 0;
var loginSession:Object = ClientTool.loginSession; // get_sid
if (ExternalInterface.available) ExternalInterface.call("get_uid"); // 返回值丢弃
if ((loginSession && loginSession.userID > 50000) || webUID) {
    enterLoginLogic();          // 跳过 LoginHome.swf
} else {
    load LoginHome.swf;
}
```

【观察】`webUID` 恒 0，`|| webUID` 死。`userID>50000` 只跳过 **LoginHome**（注册/开始页），**仍加载 Login.swf**。

**Login.enterPage**（`Login.as:143-146`）：同样 `userID>50000` → `showPage(2)` 帐号页，不是选服、不是进游戏。

**预填 / 免密**（`LoginOnePage.as:240-266, 284-296`）：

- 无 `_initData` 但有 sid：填 userID，密码框 `"********"`，`LoginData.session = sid.session`。
- 点登录：若输入框 userID == sid.userID → **不发 103**，直接 `showPage(3)` 选服。
- `get_uid`（`Login.as:212-221`）：首次 `showPage` 若 uid 有值，`{type:2, uisID}` 预填帐号，**仍要密码**（不走 sid 免密）。

【观察】任何路径都不能「跳过登录 UI 直接进游戏」。最多：有 sid 且 userID>50000 → 跳过 LoginHome，Login.swf 免密进 **选服**。进游戏必须选服拿到 ip/port。

---

## 9. 时间戳 / 心跳 / 防重放

【观察】登录请求无时间戳、随机数、nonce。头 seq **恒 0**。无心跳；5s 超时只为换 IP。收完即断，不是长连接。

【观察】与时间有关但不进包：记住密码的 `time = new Date().time`（本地 SharedObject）；选服广告 288s timer；游戏服 201 用 session 内整数 + 固定盐 MD5，那是进游戏后。

---

## 10. TypeScript 客户端最小流程

```
1. GET http://login.mole.61.com/ip.txt     → "a.b.c.d:1863"
   失败 → 123.206.131.236:1863
2. TCP 连接该地址（自研客户端不必 policy）
3. 可选：发 cmd=101，userID=0，空 body
4. 发 cmd=103：
     5–10 位数字 → IdLogin 头 userID=米米号，body=32+4+4+4+22+64
     否则         → EmailLogin 头 userID=0，body=64+32+4+4+4+22+64
     密码 = md5(md5(utf8(pwd))) 小写 hex，32 字节 ASCII
     loginType=0, const_1=1, const_0=0
     无验证码：22 个 0；ad 默认 0x30 + 63 个 0
5. 读 length 帧；errorID≠0 按 §2.4；flag>0 带 codeID+图重试
6. flag=0 → 保存头 userID + 16 字节 session，断开
7. 重连发 cmd=105：session + loginType=0
   errorID=5005 → cmd=107 建角（昵称「小摩尔」）再 105
8. 解析 ServerInfo[]，选一个 userCount<5（或 VIP）
9. 产出 loginData { ip, port, userID, session, serverID, serverList, type:0, adByte }
10. 游戏服另连 ip:port，命令 201（明文头 + MEncrypt(body)）——不在本笔记
```

密码向量：`MD5("123456")` = `e10adc3949ba59abbe56e057f20f883e`；双重 = `md5("e10adc3949ba59abbe56e057f20f883e")`。记住密码存的是双重后再 BADC 块置换。

---

## 11. 关键源码

请求头（`LoginReqPkt.as:41-51`）：

```as3
_loc4_.writeUnsignedInt(PacketHeadLength + param3);
_loc4_.writeByte(1);
_loc4_.writeUnsignedInt(param2);
_loc4_.writeUnsignedInt(param1);
_loc4_.writeInt(0);
```

双重 MD5（`LoginPktParser.as:26-33`）：

```as3
if(param2.length == 32) {
   _loc4_.writeUTFBytes(param2);
} else {
   _loc4_.writeUTFBytes(MD5.hash(MD5.hash(param2)));
}
_loc4_.writeUnsignedInt(LoginData.loginType);
_loc4_.writeUnsignedInt(1);
_loc4_.writeUnsignedInt(0);
```

命令 ID（`LoginCmd.as:6-14`）：

```as3
CMD_GET_AUTHCODE = 101;
CMD_LOGIN = 103;
CMD_GET_GOOD_SERVER_LIST = 105;
CMD_GET_SERVER_LIST = 106;
CMD_CREATE_MOLE = 107;
```

sid 跳过 LoginHome（`Client.as:247-256`）：

```as3
var webUID:uint = 0;
var loginSession:Object = ClientTool.loginSession;
if(ExternalInterface.available) { ExternalInterface.call("get_uid"); }
if(Boolean(loginSession) && Boolean(loginSession.userID > 50000) || Boolean(webUID)) {
   this.enterLoginLogic();
}
```

`MainEntry.init` 入参（`Client.as:429` 与 `MainEntry.as:87`）：`serXml, serNameDict, beans, resApp, ip, port, userID, session, serverID, serverList, dllBytes, loginType, adByte`。
