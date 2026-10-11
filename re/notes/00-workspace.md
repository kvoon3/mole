# 00 — RE 工作区

《摩尔庄园》微端（`摩尔庄园.app` 0.0.4，Taomee）的逆向工程工作区。
目标：把这套客户端**最核心的东西**固化成可验证的规格 + 可复现的工具链，
之后可以在不依赖原厂（也不依赖 Flash/Electron 旧栈）的前提下独立维护。

## 目录

```
re/
  notes/          发现记录（可提交，带证据引用）
  scripts/        可复现工具：抓取、反编译、提取、更新监测
  analysis/       可运行的参考实现与派生数据（msgcrypt.py、socket-commands.json）
  target/         (gitignore) 下载的原始件与反编译产物
    Mole-0.0.4.app/        从 vendor/Mole.dmg 拷出的原始微端
    mirror/                mole.61.com 核心文件镜像 + SHA256SUMS
    mirror-export/         FFDec 反编译产物（scripts/ + binaryData/）
    mirror-binaries/       自研 DefineBinaryData 提取器产物（含超长符号名的情况）
    mirror/web/            网页契约笔记抓下来的首页与 JS
  tools/          (gitignore) FFDec 等第三方工具
  evidence/       REA 证据（完整版 gitignore，`*.summary.json` 入库）
```

## 笔记索引

| 编号 | 主题 |
| --- | --- |
| 00 | 本文件：工作区与复现 |
| 01 | 微端外壳（Electron 11 + Pepper Flash 21） |
| 02 | 加载链（Client.swf → 版本清单 → DLL → MainEntry） |
| 10 | 登录协议（login.mole.61.com:1863） |
| 11 | 游戏长连接协议（GameSer） |
| 12 | 引擎启动与配置体系 |
| 13 | Flash 依赖面 + Ruffle 替代评估 |
| 14 | 网页 ExternalInterface / 代签契约 |
| 15 | 封包混淆算法（MEncrypt）与参考实现 |
| 16 | 游戏服命令总表（1234 条） |
| 99 | 核心清单与独立维护路线 |

## 环境

| 工具 | 版本 | 用途 |
| --- | --- | --- |
| OpenJDK | brew `openjdk` 27 | 跑 FFDec |
| JPEXS FFDec | 26.3.0 (`re/tools/ffdec/`) | AS1/2/3 反编译、资源导出 |
| REA | npx `rea-agents@6.4.0` | Electron/JS 静态分析、工件清单（MCP 注册在 pi：`~/.pi/agent/mcp.json`） |
| uv | 系统 | 一次性 Python 脚本（SWF 解析、清单解码） |

FFDec 获取（GitHub 直连会限流，用已登录的 `gh`）：

```bash
gh release download version26.3.0 -R jindrapetrik/jpexs-decompiler \
  -p 'ffdec_26.3.0_macosx.zip' --clobber -D re/tools
unzip -q re/tools/ffdec_26.3.0_macosx.zip -d re/tools/ffdec
```

## 复现全流程

```bash
# 1. 原始微端（vendor/Mole.dmg 是官方分发件，等同 dl.61.com/mole/Mole.dmg）
hdiutil attach vendor/Mole.dmg -nobrowse -readonly
cp -R "/Volumes/摩尔庄园 0.0.4/摩尔庄园.app" re/target/Mole-0.0.4.app

# 2. 拉取核心游戏文件（Client.swf、5 个 DLL、登录资源、配置）
re/scripts/fetch-core.sh

# 3. 反编译全部 SWF（输出 re/target/mirror-export/）
re/scripts/decompile.sh

# 4. 提取 DefineBinaryData（FFDec 对超长符号名会失败，这个脚本兜底）
for swf in $(find re/target/mirror -name '*.swf'); do
  uv run re/scripts/extract-binaries.py "$swf" "re/target/mirror-binaries/${swf#re/target/mirror/}"
done

# 5. 监控原厂改动（退出码 1 = 有变化）
re/scripts/check-updates.sh

# 6. 跑封包混淆参考实现的自检
uv run re/analysis/msgcrypt.py
```

## 约定

- 所有结论注明**证据**：原始文件 + 类/方法（或 `file:line`）。反编译代码是重构前的参考，
  不是原厂源码；行号以 `re/target/mirror-export/.../scripts/**.as` 为准。
- 区分**观察**（静态可见）、**推断**（需要旁证）、**未知**。
- 运行时行为以抓包/实跑为准，静态分析不能替代。
- `re/target/` 全部可重建，不入库；`notes/` 与 `scripts/` 入库。
