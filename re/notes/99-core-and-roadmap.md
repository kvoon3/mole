# 99 — 核心清单与独立维护路线

这份笔记回答一件事：**这套东西最核心的是什么，怎么在换技术栈之后还让它跑。**
底下所有结论都能在 `re/notes/` 找到证据出处；不确定的都标成"未知"。

## 0. 结论先行

1. **微端外壳（Electron 11 + Pepper Flash 21）没有业务逻辑**，等价于三条启动参数；
   它的全部价值是"给 Chromium 装上 Flash"。这部分我们已经完全掌握并重实现（BetterFlash）。
2. **游戏本体不在微端里**，而在 `mole.61.com` 的 5 个 DLL SWF（约 4 MB ABC 字节码）+ 57,833 个资源文件里。
   原厂 2026 年还在更新，站点是活的（`login.mole.61.com:1863` 与 `123.206.131.63:3200` 都通）。
3. 真正需要"提取"的核心是四件事，**目前已拿到三件半**：
   - 版本清单与资源管线（格式、哈希、URL 规则）——✅ `02-`
   - 登录协议（明文 TCP、17 字节头、命令 101/103/105/106/107）——✅ `10-`
   - 游戏长连接协议（同一套 17 字节头 + `versionEvent` 滚动 seq + 混淆）——✅ `11-`
   - 命令面：1234 条命令的 ID/中文说明/处理类总表——✅ `16-` + `re/analysis/socket-commands.json`
   - 封包混淆算法（固定密钥 XOR+折叠，已可复现）——✅ `15-` + `re/analysis/msgcrypt.py`
   - 引擎内部（Bean 容器、staticData、地图/资源路径）——✅ `12-`（地图级）
4. **换栈的卡点不是 Electron，是 Flash 运行时**：客户端是 AVM2/AS3，
   但有一块 Crossbridge(FlasCC) 编译的机器码（`sample.MEncrypt`），依赖 `domainMemory`/`casi32`。
   Ruffle 能不能顶替，取决于它；详见 `13-` 的三档结论与 PoC A/B/C 计划。
5. **独立维护的现实路线**：保留"本地资源镜像 + 可替换播放器（Flash→Ruffle）+ 自研协议库"三层，
   任何一层挂掉都能补位；不押注单一运行时。

## 1. 四层结构（哪层归谁）

```
┌─ 外壳 ──────────── Electron 11.2.1 + Pepper Flash 21.0.0.204      [已复现: BetterFlash/mygo]
│                    启动参数 3 条；窗口/URL 配置；无 preload/IPC
├─ 网页契约 ──────── mole.61.com 首页 + swfobject 降级 + 代签 sid     [已逆向: 14-]
│                    外壳必须提供 get_sid/get_uid/getUrlParams/set_sid...
├─ Flash 客户端 ──── Client.swf(加载器) → 5×DLL(引擎) → Login/LoginHome [已反编译+分析]
│                    版本管理、登录、socket、静态表、地图、UI
└─ 服务端 ────────── login.mole.61.com:1863 / 123.206.131.63:3200    [协议已还原: 10-/11-/15-]
                     账号/选服/游戏逻辑；资源站点 mole.61.com 提供全部 SWF/XML/资源
```

## 2. 证据地图

| 主题 | 笔记 | 关键产物 |
| --- | --- | --- |
| 工作区/工具链/复现步骤 | `00-` | `re/scripts/*.sh`, `extract-binaries.py` |
| 微端外壳逆向 | `01-` | Electron 11.2.1 / plugin sha256 / 启动参数 |
| 加载链 + 版本清单格式 | `02-` | sdbm 哈希、`version<ts>.swf` 格式、ext.xml/Server.xml |
| 登录协议 | `10-` | 17 字节头、命令表、MD5×2、session |
| 游戏长连接 | `11-` | 同构包头、`versionEvent` 滚动 seq、接收/分发路径 |
| 引擎启动/配置/资源路径 | `12-` | MainEntry 13 参数、Bean 容器、staticData、地图组装 |
| Flash 依赖面 + Ruffle 评估 | `13-` | Top API、socketProxy 配置、三档结论、PoC 计划 |
| 网页 ExternalInterface 契约 | `14-` | 15 个页面函数全表、TS 最小接口、代签格式 |
| 封包混淆算法 | `15-` | 密钥 + 算法 + Python 参考实现（往返通过） |
| 游戏服命令总表 | `16-` | 1234 条命令（ID/中文说明/处理类）+ JSON |

机器可复现部分（`re/scripts/`）：

```bash
re/scripts/fetch-core.sh        # 拉核心件到 re/target/mirror/（含 SHA256SUMS）
re/scripts/decompile.sh         # FFDec 全量反编译到 re/target/mirror-export/
re/scripts/extract-binaries.py  # DefineBinaryData 提取（超长符号名也能处理）
re/scripts/check-updates.sh     # 对比线上/本地哈希，发现原厂改动
```

## 3. 独立运行还需要什么（缺口清单）

按"离了原厂还能不能玩"排序：

| 需要的东西 | 现状 | 缺口 |
| --- | --- | --- |
| 静态资源 | 只镜像了核心 14 个文件 | **57,833 条资源**没有全量镜像；清单只有哈希没有路径，需要"路径生成器"（从代码字面量 + 地图 XML 提取候选路径，逐条 hash 对照清单验证） |
| 登录服务 | 账号体系在原厂 | 自己的账号/会话无所谓"协议"——但要玩就得用原厂账号；自建服务端是另一个量级 |
| 游戏服 | `123.206.131.63:3200` 活着 | 无自建；协议已还原到可写客户端，服务端逻辑未知 |
| 播放器 | Electron+Pepper 可用；Ruffle 未验证 | `13-` 的 PoC A/B/C：先跑加载器，再跑登录，最后撞 FlasCC |
| 网页外壳 | 原站可用；自研外壳需实现 `14-` 的 TS 接口 | P0 四个函数（get_sid/get_uid/getUrlParams/set_sid）即可进登录 |
| 更新监控 | `check-updates.sh` 可用 | 建议挂 cron/CI，变更时自动重跑 fetch+decompile 并 diff |

**"核心能运转"的最小判据**（建议当作验收）：
> 用本地镜像 + 任意播放器打开 `Client.swf` → 出登录界面 → 用账号密码登进选服 → 进游戏看到自己的摩尔。

## 4. 换技术栈的决策门（不要跳步）

```
门 0  外壳可替换     ✅ 已证明：BetterFlash（Electron 11）/ mygo（Go+WKWebView+Ruffle）
门 1  加载器可跑     ⏳ Ruffle PoC A：本地镜像 + base 指向镜像，跑出 LoginHome/Login UI
门 2  登录可跑       ⏳ Ruffle PoC B：socketProxy → login.mole.61.com:1863；或先用自研 TS 客户端验证协议
门 3  引擎加载       ⏳ 5 个 DLL 能不能被 Ruffle 实例化（Loader/ApplicationDomain 合域）
门 4  进游戏         ⛔ 否决点：FlasCC domainMemory + casi32 能否跑通（`13-`）
       通过 → 现代壳 + Ruffle WASM + websockify 就是完整替代
       不过 → 播放器只当"资源/登录皮"，游戏走自研协议库（Flash 之外的客户端）
```

判断依据：`15-` 已证明"加密"不构成障碍（纯函数混淆，TS 20 行可重写）；
Ruffle 侧的真正风险只有 FlasCC/domainMemory 和 Socket/ExternalInterface 两项。
Socket 在 Web 端必须走 `socketProxy`（浏览器不给裸 TCP），这是 Ruffle 官方给的方案，不是缺陷。

## 5. 维护手册（原厂改版时怎么做）

1. **发现变更**：`re/scripts/check-updates.sh`（退出码 1 = 有变化）。
   重点看 `Client.swf`、5 个 DLL、`Server.xml`、`ext.xml`。
2. **重新取证**：`fetch-core.sh` → `decompile.sh` → `extract-binaries.py`。
3. **对比**：
   - 协议：diff 反编译产物里的命令常量/包结构/`versionEvent`/密钥串（`15-` §4 的 DS 位置）。
   - 加密：`grep -a` DS 载荷里的 21 字节串是否变了；变了就更新 `msgcrypt.py` 的 KEY 并重跑自检。
   - 服务端：`config/Server.xml` 的 IP/端口会变，客户端登录会读它；我们的镜像/代理要跟着改。
4. **回归**：按第 3 节的"最小判据"手动过一遍。
5. 把新发现追加到对应编号笔记的"变更"小节，不要另起炉灶。

## 6. 工程建议（后续）

- **协议库**：把 `10-`/`11-`/`15-` 落成一个独立 TS 包（`login.ts` / `socket.ts` / `msgcrypt.ts`），
  纯 Node/浏览器可用，不依赖 Flash。它就是"技术栈无限升级"的锚点。
- **路径生成器**：从反编译代码的字符串字面量 + `resource/map/Map_*.xml` 里挖资源路径，
  对清单哈希验证后生成全量下载列表，实现真正的离线镜像。
- **不引入的依赖**：不要为了"现代化"把 5 个 DLL 反编译成 AS 源码再重编译——
  那是几万行、且原厂还在改；保持"黑盒 DLL + 可替换运行时"即可。
- **许可证/合规**：素材与代码版权归淘米；本工作区用于存档与个人研究，公开分发要谨慎。

## 7. 已知未知（诚实清单）

- 服务端是否与客户端同用一份 MEncrypt（未抓包对照）。
- 游戏服协议的命令总数（`11-` 给了 grep 模式与代表性命令，未穷举）。
- Ruffle 对 FlasCC `domainMemory`/`casi32`/`ExternalInterface` 的实际表现（PoC 待做）。
- `login.mole.61.com/ip.txt` 现返回 502（客户端会退回 DirSer，目前不影响）。
- 57,833 条资源的完整路径集合（清单只有哈希）。
- 微端 electron 端是否还有未观察到的行为（静态已穷尽 `main.js`；运行时未动态验证）。
