# 11 — 游戏长连接协议（GameSer）

**摘要**：进游戏后是**裸 TCP**，连 `loginData.ip:port`（现网 `config/Server.xml` 的
`<GameSer ip="123.206.131.63" port="3200"/>`，2026-10 实测端口可连）。
包格式与登录**共用 17 字节头**（大端），但多了两处游戏服特有的东西：
① 头里的 1 字节 `version` 是**滚动序号**，由明文 body 的 CRC/长度/命令号递推（`versionEvent`）；
② body 用 `MEncrypt` 混淆（密钥见 `15-`）。命令路由由 `ClientConfigDLL` 内嵌的
1234 条命令表驱动（见 `16-`）。单包上限 8 MiB（`PACKAGE_MAX`）。

分级：【观察】= 本地反编译源码；【推断】= 需旁证；【未知】= 未实跑/未抓包。

## 1. 连接拓扑与生命周期

```
MainEntry.init(ip,port,...)                       (ClientCommonDLL .../com/core/MainEntry.as:87)
  → MainManager.init(...)                          → LocalUserInfo(ip,port)
      → LocalUserInfo.connectSocket()              (CC/.../com/core/info/LocalUserInfo.as:724)
          → new ClientOnLineSerSocket(ip,port)     (CC/.../com/core/socketlogic/ClientOnLineSerSocket.as:103)
              → Security.loadPolicyFile("xmlsocket://ip:port")   (:114)
              → ProxySocket.connect(ip,port)       (:122)
                  → MoleSocket.connectServer(host,port)          (MoleSocket.as:62)
```

| 项 | 值 | 证据 |
| --- | --- | --- |
| 传输 | `flash.net.Socket`（裸 TCP，非 TLS/非 XMLSocket） | `MoleSocket extends org.taomee.net.SocketImpl extends Socket` |
| 地址 | 由登录结果 `loginData.ip/port` 传入；`Server.xml.GameSer` 是现网值 | `10-` §7、`Server.xml` |
| 策略文件 | 同一 `ip:port` 上跑 Flash policy（`xmlsocket://`） | `ClientOnLineSerSocket.as:114` |
| 封包上限 | 8 MiB | `TaomeeCoreDLL/.../org/taomee/net/SocketImpl.as:18` |
| 封包解密 | `MoleSocket.outputCommand` 里 `MessageEncrypt.decrypt` | `MoleSocket.as:123-166`（142 行） |
| 封包加密 | `MoleSocket.send` → `encryptBody` | `MoleSocket.as:99-120`、`:292` |
| 断线 | `Event.CLOSE/IO_ERROR/SECURITY_ERROR` → 派发 `socket_shutdown/error/security` | `MoleSocket.as:76-91` |
| 心跳 | 游戏服有 **6020「服务器每分钟同步一次时间」**（命令表） | `16-`；客户端定时器在 `com.module.gameTimer` 一类 |

【观察】`BaseSocket.as`（同目录、`extends Socket`）没有实例化点，属遗留实现；
真正跑的是 `MoleSocket`。`MoleGameSocket` 是单例包装（`sendCmd` 直写不加密、固定 version），
是简化/旧路径，主链路仍走 `MoleSocket.send`。

## 2. 包格式（17 字节头，与登录同构）

```
offset  size  type        字段       说明
0       4     uint32 BE   length     整包长度 = 17 + 加密后 body 长度
4       1     uint8       version    滚动序号（见 §4），登录是写死 1
5       4     uint32 BE   cmdID      命令号（见 16-）
9       4     uint32 BE   userID     当前米米号
13      4     uint32 BE   result     请求=0；响应=错误码（0 成功）
17      …     bytes       body       加密载荷（长度 = length-17）
```

- 解析：`SocketImpl.onData` 先读 4 字节 `packageLen`，再用 `MoleHeadInfo`（读 13 字节）：
  `byte version + uint32 cmd + uint32 userID + uint32 result`（`MoleHeadInfo.as:24-36`）。
- 分帧：`_isGetHead`/`_dataLen` 缓存半包，`packageLen > 8 MiB` 直接派发 ERROR
  （`com/mole/net/SocketImpl.as:158-207`）。
- 【观察】`result != 0` 的包体可能为空（错误码包），`outputCommand` 会区别对待
  （`MoleSocket.as:126-143`）。

## 3. 发送路径（`MoleSocket.send` :99-120）

```as3
data  = createBody(args, endian);              // 见 §5 参数编码
pkLen = HEAD_LEN + data.length;                // 注意：加密前的长度只用于算 seq
_seq  = versionEvent(cmdID, pkLen, _seq, data);// 用明文 body 递推序号
data  = encryptBody(data, endian);             // MEncrypt，长度 +1（15-）
pkLen = HEAD_LEN + data.length;                // 最终写头的长度
writeUnsignedInt(pkLen);
MsgHead.Version = _seq; writeByte(_seq);
writeUnsignedInt(MsgHead.Command /*cmdID*/);
writeUnsignedInt(MsgHead.UserID);
writeUnsignedInt(MsgHead.Result /*0*/);
writeBytes(data);
flush();
```

【观察】`put/get` 全程 Flash Socket 的隐式缓冲；一次 `send` 一个包，无批量粘包优化。

## 4. 滚动序号 `versionEvent`（关键差异点，:217-228）

```as3
if (cmdID == 201) return seq;                                  // 登录包不滚动
if (cmdID == 999) return 0;                                    // 特殊命令强制 0
return (seq - int(seq/7) + 147 + len%21 + cmdID%13 + crc(data)) % 256;

crc(buffer) = XOR of every byte of the *plaintext* body         // :230-238
```

- `seq` 初值 = `XMLInfo.VERSION`（现网 65；`MoleSocket` 构造里 `this._seq = XMLInfo.VERSION`）。
- 【推断】这是原厂的轻量防篡改/时序标记；**服务端必然用同一公式校验**，
  否则回包对不上。自研客户端照抄即可（`15-` 的封包函数与它是独立的两件事）。
- 响应包头里的 `version` 被客户端记下（`MsgHead.Version` / `MoleGameSocket.version`），
  但主路径不参与校验（回包不重算 crc）；【未知】服务端是否校验客户端序号。

## 5. body 参数编码（`createBody` :266-289）

按 `args` 顺序拼接，没有长度前缀/字段名：

| AS3 类型 | 编码 |
| --- | --- |
| `String` | `writeUTFBytes`（UTF-8，无 NUL） |
| `ByteArray` | 原样 `writeBytes` |
| `uint` | `writeUnsignedInt`（4 字节 BE） |
| 其它数字 | `writeInt`（4 字节 BE） |
| `int` 负数/`short`/`byte` | **没有专门分支**——需要窄字段时调用方自己先塞进 `ByteArray`（业务协议类普遍这么干） |

`endian` 参数可切 `ByteArray.endian`；`MessageEncrypt.decrypt` 出来的 `ByteArray`
默认大端，所以读取时用 `readUnsignedInt/readShort` 即可。

## 6. 接收路径与命令路由

```
Socket 收到 SOCKET_DATA
 └─ SocketImpl.onData        分帧 → (MoleHeadInfo, bodyBytes)
     └─ dispatchData          (com/mole/net/SocketImpl.as:206+)
         └─ MoleSocket.outputCommand  (MoleSocket.as:123)
             ├─ result != 0        → SocketEvent.ERROR
             ├─ data = MDecrypt(body)
             ├─ cls = TMF.getClass(cmdID)            // 兜底 TmfByteArray
             └─ dispatchCommand(cmdID, headInfo, new cls(data))
```

命令 → 处理类的映射来自 **`SocketDataManager`**（`com/core/manager/SocketDataManager.as`）：

- `SocketXMLManager.initXML(XMLInfo.socketXmlData)`（`MainEntry.as:105`）解析 1234 条 XML；
- `path = "com.logic.socket." + xml.class`，`getDefinitionByName` 反射成类（:108-131）；
- `static="1"` → 调类的静态方法 `cls[action]()`；否则 `new cls()[action]()`（:73-90）；
- 反向发送：`SocketDataManager.send(cmdID, action, params)`。

`TMF`（`org/taomee/net/tmf/TMF.as`）是给 `outputCommand` 用的 id→Class 注册表，
查不到时回退 `TmfByteArray`（原始字节）。

> 命令全表（ID/说明/类/动作）见 `16-command-table.md` 与 `re/analysis/socket-commands.json`。
> 注意还有第二份命名常量表 `com/global/staticData/CommandID.as`（1092 个常量，
> 少量 ID 与 XML 表存在别名/重复，如 301 同时是 `actions2`/`nullPro`）——
> **路由以 XML 为准，常量名只作可读性参考**。

## 7. 一次典型往返（观察）

以移动为例（`ClientOnLineSerSocket.as:311`）：

```as3
GF.sendSocket(CommandID.walking /*303*/, x, y, UseItem, Grid);
```

1. 明文 body = `uint32 x | uint32 y | uint32 UseItem | uint32 Grid`（16 字节）。
2. `pkLen = 17 + 16 = 33`；`seq = versionEvent(303, 33, seq, body)`。
3. body 经 MEncrypt → 17 字节；头 length = 17+17 = 34。
4. 服务端回包：头 `cmdID=303`，body 加密；`outputCommand` 解密 →
   `TMF.getClass(303)`（XML 表 303 暂无外部类时回退原始字节）→ `dispatchCommand`。

聊天 302（`chating`）、动作 305（`actions`，XML 里 `action.ActionRes.action`）同理。
`16-` 的 JSON 可直接查到任意命令的 `class`，再去
`re/target/mirror-export/dll/ClientSocketDLL.swf/scripts/com/logic/socket/<class>.as`
读它的 `send/parse` 字段。

## 8. 与登录协议的异同

| 项 | 登录（Login.swf） | 游戏服（MoleSocket） |
| --- | --- | --- |
| 传输 | 裸 TCP :1863，一问一答，收完即断 | 裸 TCP :3200，长连接 |
| 包头 | 17 字节，`version` 恒 1，第 13 字节槽位 = `seq=0` | 17 字节，`version` 滚动序号 |
| 响应同槽位 | `errorID` | `result` |
| body | 明文 | MEncrypt 混淆（`15-`） |
| 策略文件 | 无（客户端不主动要） | `xmlsocket://ip:port`（同端口） |
| 命令 | 101/103/105/106/107 | 201…60020，见 `16-` |

## 9. 自研客户端实现要点（TS 骨架）

```ts
// 1) 连接：先按 Flash policy 约定发 "<policy-file-request/>\0"（若要模拟 Flash），
//    自研客户端直接连 TCP 即可，不需要 policy。
// 2) 发送
const bodyPlain = Buffer.concat(args.map(encode));           // §5
const seq = nextSeq(cmd, 17 + bodyPlain.length, prevSeq, bodyPlain);
const bodyEnc = msgcrypt.encrypt(bodyPlain);                 // 15-
const head = Buffer.alloc(17);
head.writeUInt32BE(17 + bodyEnc.length, 0);
head.writeUInt8(seq, 4);
head.writeUInt32BE(cmd, 5);
head.writeUInt32BE(userId, 9);
head.writeUInt32BE(0, 13);
sock.write(Buffer.concat([head, bodyEnc]));

// 3) 接收：循环读 4 字节长度 → 读 13 字节头 → 读 body → decrypt → 查命令表分发
```

`nextSeq` 即 `15-` 之外的 `versionEvent` 公式（照抄 §4），
`crc` 是 body 明文逐字节 XOR。

## 10. 未知 / 待实测

- 服务端是否真用同一 `versionEvent` 校验（未抓包；【推断】是）。
- 回包 body 的解密路径是否与 `MEncrypt` 完全对称（`15-` 已互逆验证，但未对真实包）。
- `TMF.getClass` 的注册时机（谁往 `TMF._map` 里塞类）——静态看是运行期行为，
  主链路其实走 `SocketDataManager`，`TMF` 只作回退。
- 心跳/超时/重连策略（命令 6020 是时间同步；自动重连逻辑在 `ClientOnLineSerSocket` 事件链里，
  未逐行跟）。
- 8 MiB 上限是否被任何真实包触碰（地图/背包大批量包）。
