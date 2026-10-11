# 15 — 封包混淆算法（MEncrypt / MDecrypt）—— 已完整还原

**摘要**：进游戏后的每个包体（不含 17 字节头）经 `MessageEncrypt` 处理，实现是
FlasCC/Crossbridge 把 C 函数 `MEncrypt_x86_32` 编译成 AS3（`avm2.intrinsics.memory`）。
它不是密码学，是**固定密钥 XOR + 字节折叠 + 首字节打标**：
密钥 21 字节 `"^FStx,wl6NquAVRF@f%6\0"`（20 个可见字符 + NUL），`encrypt` 输出长度 = 输入 + 1。
算法已逐指令还原，Python 参考实现见 `re/analysis/msgcrypt.py`（自检往返通过，size 1..1024）。

分级：目录结构、字符串、汇编语义为【观察】；密钥就是该字符串为【强推断】（位置和熵都吻合，
且长度 21 与内联常量一致）。**未**对真实服务器包做过比对——这条要等抓包或实跑。

## 1. 调用链

```
MoleSocket.send / outputCommand        (ClientCommonDLL/com/core/socketlogic/baseSocket/MoleSocket.as)
   └─ encryptBody → MessageEncrypt.encrypt   (:298)
   └─ outputCommand → MessageEncrypt.decrypt (:142)
MessageEncrypt.encrypt/decrypt          (同目录 MessageEncrypt.as:24/34)
   └─ com.fcc.MEncrypt / MDecrypt       (TaomeeCoreDLL/com/fcc/*.as，AOT 内联版)
       └─ 数据段取密钥 L.str5、分配 domainMemory、跑 x86 编译代码
```

- 只有 **MoleSocket/BaseSocket（游戏服）** 走它；登录（Login.swf 的 LoginSocket）**明文**，见 `10-login-protocol.md`。
- `BaseSocket.as:161` 也有一处 decrypt。

## 2. 反篡改守卫

`com/fcc/MEncrypt.as:200`（以及 MDecrypt）第一步：

```as3
var _loc7_:int = int(getDefinitionByName("com.taomee.mole.net.ConnectionServerAgent").size);
if (_loc7_ == 5477) { ...真正干活... }
```

`com/taomee/mole/net/ConnectionServerAgent.as:6,17`：`static var size:int = 1754;`
在 `initialize()` 里改成 `5477`。即：类必须被正常加载初始化（含类指纹）才启用加解密，
否则整个函数**直接返回、输出为空**（发包会变成无 body，服务端自然拒绝）。
这是原厂的防篡改/防私服措施。自研实现不需要它，直接调用算法即可。

## 3. 算法逐条还原

源码：`dll/TaomeeCoreDLL.swf/scripts/sample/MEncrypt/F__Z15MEncrypt_x86_32PKhiS0_iPi.as`
和它在 `com/fcc/MEncrypt.as` 的内联版（后者把 keyLen 固化成了字面量 21，两组逻辑一致）。

### 3.1 密钥游走（key index）

```as3
_loc12_ = 0;                                  // ki
do {
  _loc9_ = key; _loc10_ = 0;
  if (_loc12_ != 21) { _loc9_ = key + _loc12_; _loc10_ = _loc12_ + 1; }
  out[i] = in[i] ^ li8(_loc9_);               // ki == 21 时复用 key[0] 并把 ki 归零
  _loc12_ = _loc10_;
} while (...)
```

→ 密钥下标序列是 **22 步一循环**：`key[0..20]`（第 21 个是 NUL）之后**紧接着再用一次 key[0]**：

```
^ F S t x , w l 6 N q u A V R F @ f % 6 \0 ^ | ^ F S t x ...
0 1 2 3 4 5 6 7 ...                     20 | 21        22
```

【推断】原 C 可能是 `key[i % 21]` 写错成 `if (ki != keyLen) ... else ...`；
以客户端反编译结果为准，服务端必须与之相同（两边都是这份代码）。

### 3.2 折叠（fold）

加密：`out[n] = 0`（NUL 结尾），然后 **从尾往头**：

```as3
for (i = n; i >= 1; i--) {
   out[i]   = (out[i-1] >> 3) | out[i];
   out[i-1] = (out[i-1] << 5) & 0xFF;
}
out[0] |= 3;                                   // 低两位强制为 1
```

解密：先逆向展开（这是客户端 `MDecrypt` 的写法，**不是**严格逆运算，
但因为加密时每个字节的 `<<5` 腾空了低 5 位，OR 不冲突，往返可证）：

```as3
// buf 长度 n+1，输出 n 字节
for (j = 0; j < n; j++) tmp[j] = (buf[j+1] << 3) | (buf[j] >> 5);
for (j = 0; j < n; j++) out[j] = tmp[j] ^ key[cycle(j)];
```

### 3.3 关键点

| 性质 | 值 |
| --- | --- |
| 密钥 | `^FStx,wl6NquAVRF@f%6\0`（21 字节，位于 FlasCC 数据段；见 §4） |
| 密钥周期 | 22 字节（`key[0..20] + key[0]`，是原码的行为，照抄） |
| 输出长度 | `len + 1` |
| 首字节 | `|= 3`（解密侧被 `>>5` 丢弃，所以不影响往返） |
| 依赖状态 | 无：纯函数，无序列号/时间戳 |
| 与包头的关系 | 包头里的 `version`(seq) 由**明文** body 计算（见 `11-game-socket.md` 的 `versionEvent`）；`length` 用的是**加密后**长度 |

## 4. 密钥来源（怎么找到的）

`com/fcc/MEncrypt.as` 里密钥基址是 `sample.MEncrypt__…::L__2E_str5`
（FlasCC 的 `.str5` 标签）。实际字节在 DefineBinaryData 数据段里。
用 `re/scripts/extract-binaries.py` 拉出 17 个 DS 载荷后，在 `0008.bin @0x000d0`
找到一个 20 字节高熵串，紧邻 `as3sig:public function MDecrypt(...)`/`MEncrypt(...)`
元数据（FlasCC 把该模块用到的字符串都放在这一段）：

```
000000d0: 5e46 5374 782c 776c 364e 7175 4156 5246  ^FStx,wl6NquAVRF
000000e0: 4066 2536 0000 0000 0000 0000 0000 0000  @f%6............
```

它是整个 DS 集合里唯一符合“18–24 字符、无空格、熵 > 4”的独立随机串，
与内联常量 21 完美对上（20 + NUL）。

## 5. 复现

```bash
uv run re/analysis/msgcrypt.py     # 自检 + 示例向量
# in  000102030405060708090a0b0c0d0e0f
# out c3eb28ea8e2f256ecde768cfaf698b2b09
# rt  000102030405060708090a0b0c0d0e0f
```

给实现者的 TypeScript 骨架（与 Python 版逐行等价）：

```ts
const KEY = new Uint8Array([...new TextEncoder().encode("^FStx,wl6NquAVRF@f%6"), 0]);
function kx(i: number) { // 第 i 个 key 下标
  const c = i % 22; return c < 21 ? c : 0;
}
```

## 6. 未知

- 服务端是否用同一份实现（两端同码是常见做法，但没抓到包对照）。
- 加密是否只用于 body；`length` 头字段按 `11-` 笔记是加密后的长度，已由 `MoleSocket.send` 印证。
- 密钥是否会随版本更换（当前 5 个 DLL 的 hash 见 `SHA256SUMS`；将来更新时用 `re/scripts/check-updates.sh` 监控）。
