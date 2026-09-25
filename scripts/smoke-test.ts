#!/usr/bin/env bun
// 冒烟测试：驱动真实窗口，验证 Flash 插件 / 地址栏 / 后退 / 前进 / 刷新 / 标签页
//
//   bun scripts/smoke-test.ts [app路径]
//
// 用全局 WebSocket 连 CDP（bun 自带，Node 22+ 也行）。会先关掉正在运行的实例。
// 之所以用真实窗口而不是单测：遥控逻辑里最脆的一环是 BrowserView 抢键盘焦点，
// 还有菜单栏/快捷键/Flash 插件这类只有真跑起来才暴露的问题。

import { execSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import http from "node:http";
import { APP_NAME } from "./app.ts";

type Target = { url: string; webSocketDebuggerUrl: string };
type Cdp = {
  // CDP 响应是动态的，不细抠协议，只保证拿得到 value
  send: (method: string, params?: unknown) => Promise<any>;
  close: () => void;
};

const APP = process.argv[2] || devOrInstalled();

// 开发目录里优先测 dev 包（它的 Contents/Resources/app 是指向 src/ 的软链，改了什么就是什么）；
// 只有 dev 包不在（比如刚 clone）才退回 /Applications 里的安装版。
function devOrInstalled(): string {
  const dev = join(import.meta.dir, "..", "dist", `${APP_NAME}-dev.app`);
  return existsSync(dev) ? dev : `/Applications/${APP_NAME}.app`;
}
const BIN = `${APP}/Contents/MacOS/${APP_NAME}`;
const PORT = process.env.PORT || 9222;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const targets = (): Promise<Target[]> =>
  new Promise((res, rej) => {
    const req = http.get(`http://127.0.0.1:${PORT}/json`, (r) => {
      let d = "";
      r.on("data", (c) => (d += c));
      r.on("end", () => {
        try { res(JSON.parse(d) as Target[]); } catch (e) { rej(e); }
      });
    });
    req.on("error", rej);
    req.setTimeout(2000, () => req.destroy(new Error("timeout")));
  });

function connect(wsUrl: string): Promise<Cdp> {
  return new Promise((res, rej) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map<number, (msg: any) => void>();
    ws.addEventListener("open", () =>
      res({
        send: (method: string, params?: unknown) =>
          new Promise((rs) => {
            const i = ++id;
            pending.set(i, rs);
            ws.send(JSON.stringify({ id: i, method, params }));
          }),
        close: () => ws.close()
      })
    );
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data));
      if (m.id && pending.has(m.id)) { pending.get(m.id)!(m); pending.delete(m.id); }
    });
    ws.addEventListener("error", rej);
  });
}

let failed = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "  ok  " : " FAIL "} ${label}${detail ? " — " + detail : ""}`);
  if (!ok) failed++;
};

(async () => {
  try { execSync(`pkill -f "MacOS/${APP_NAME}"`, { stdio: "ignore" }); } catch {}
  await sleep(1500);

  spawn(BIN, [`--remote-debugging-port=${PORT}`], { stdio: "ignore" });

  let list: Target[] | null = null;
  for (let i = 0; i < 60 && !list; i++) {
    try { list = await targets(); } catch { await sleep(500); }
  }
  if (!list) { console.error("连不上调试端口，app 没起来？"); process.exit(1); }

  const toolbar = list.find((t) => t.url.includes("toolbar.html"));
  if (!toolbar) { console.error("没找到工具栏页面"); process.exit(1); }
  const client = await connect(toolbar.webSocketDebuggerUrl);

  const evaluate = async (expr: string): Promise<any> => {
    const m = await client.send("Runtime.evaluate", { expression: expr, returnByValue: true });
    return m.result?.result?.value;
  };
  const pageUrl = async (): Promise<string | undefined> => {
    const t = await targets();
    return t.find((x) => !x.url.includes("toolbar.html"))?.url;
  };
  const click = async (id: string) => {
    await evaluate(`document.getElementById("${id}").click()`);
    await sleep(4000);
  };
  const type = async (text: string) => {
    await evaluate(
      `var u=document.getElementById("url"); u.value=${JSON.stringify(text)};` +
        'u.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))'
    );
    await sleep(5000);
  };

  // 首页 http://4399.com 会 302 到 https://www.4399.com/，工具栏脚本也要等 load 后才发 ready。
  // 在落定之前读状态会读到中间态，所以先等到地址不再变化、且跟地址栏一致。
  const waitForSettle = async (timeoutMs = 30000): Promise<string> => {
    const deadline = Date.now() + timeoutMs;
    let prev: string | undefined;
    while (Date.now() < deadline) {
      const p = await pageUrl();
      const bar = await evaluate('document.getElementById("url").value');
      if (p && p === prev && p === bar) return p;
      prev = p;
      await sleep(700);
    }
    throw new Error("页面迟迟没有稳定下来");
  };

  console.log("\n启动状态");
  const start = await waitForSettle();
  check("起始页已加载且已落定", !!start, start);
  check("地址栏同步当前地址", (await evaluate('document.getElementById("url").value')) === start);
  check("落定后无历史可后退", (await evaluate('document.getElementById("back").disabled')) === true);

  console.log("\nFlash");
  const page0 = (await targets()).find((t) => !t.url.includes("toolbar.html"));
  if (!page0) throw new Error("没找到页面 target");
  const probe = await connect(page0.webSocketDebuggerUrl);
  const pluginNames = await probe.send("Runtime.evaluate", {
    expression: 'Array.from(navigator.plugins).map((p) => p.name).join(",")',
    returnByValue: true
  });
  probe.close();
  const plugins = String(pluginNames.result?.result?.value);
  check("Pepper Flash 插件已加载", plugins.includes("Shockwave Flash"), plugins);

  console.log("\n导航");
  await type("example.com");
  const second = await waitForSettle();
  check("地址栏回车能跳转", second === "http://example.com/", second);
  await sleep(1000); // 等 did-navigate 事件回推状态
  check("跳转后后退可用", (await evaluate('document.getElementById("back").disabled')) === false);
  check("地址栏跟着更新", (await evaluate('document.getElementById("url").value')) === second);

  console.log("\n按钮");
  await click("back");
  const backTo = await waitForSettle();
  check("后退回到上一页", backTo === start, backTo);
  await sleep(1000);
  check("后退后前进可用", (await evaluate('document.getElementById("fwd").disabled')) === false);
  await click("fwd");
  const fwdTo = await waitForSettle();
  check("前进回到 example.com", fwdTo === "http://example.com/", fwdTo);
  await click("reload");
  await sleep(3000);
  check("刷新后仍在原页", (await pageUrl()) === "http://example.com/", await pageUrl());

  console.log("\n标签页");
  const tabCount = () => evaluate('document.querySelectorAll(".tab").length');
  const activeTab = () =>
    evaluate('document.querySelector(".tab.active") && document.querySelector(".tab.active").title');
  const bar = () => evaluate('document.getElementById("url").value');

  // 从页面里 window.open，应该变成第二个标签而不是新的 Electron 窗口
  const page = (await targets()).find((t) => !t.url.includes("toolbar.html"));
  if (!page) throw new Error("没找到页面 target");
  const pageClient = await connect(page.webSocketDebuggerUrl);
  await pageClient.send("Runtime.evaluate", {
    expression: 'window.open("http://example.com/?tab=1", "_blank")',
    userGesture: true
  });
  await sleep(5000);

  const windows = (await targets()).filter((t) => t.url.includes("toolbar.html")).length;
  check("弹窗没有另开窗口", windows === 1, `${windows} 个窗口`);
  check(
    "弹窗变成第二个标签并激活",
    (await tabCount()) === 2 && (await activeTab()) === "http://example.com/?tab=1",
    `${await tabCount()} 个标签 / ${await activeTab()}`
  );
  check("地址栏跟着切到新标签", (await bar()) === "http://example.com/?tab=1", await bar());

  await evaluate('document.querySelectorAll(".tab")[0].click()');
  await sleep(1500);
  check("点标签切回旧页", (await bar()) === "http://example.com/", await bar());

  await evaluate('document.querySelector(".tab.active .x").click()');
  await sleep(1500);
  check(
    "关掉当前标签后自动切到活着的那个",
    (await tabCount()) === 1 && (await bar()) === "http://example.com/?tab=1",
    `${await tabCount()} 个标签 / ${await bar()}`
  );
  pageClient.close();

  console.log("\n静音");
  // 静音：喇叭挂在每个标签上（浏览器那样），且各管各的、互不串
  const icon = async () => String(await evaluate('document.querySelector(".tab.active .sound").textContent'));
  const mutedAt = async (i: number) =>
    (await evaluate(`document.querySelectorAll(".tab")[${i}].classList.contains("muted")`)) === true;
  const soundAt = (i: number) => `document.querySelectorAll(".tab")[${i}].querySelector(".sound")`;

  const before = await icon();
  await evaluate(`${soundAt(0)}.click()`);
  await sleep(900);
  check("标签上的喇叭能静音", (await icon()) !== before, `${before} → ${await icon()}`);
  check("静音后标签带 muted 类，图标是可见的", (await mutedAt(0)) &&
    (await evaluate('getComputedStyle(document.querySelector(".tab.active .sound")).visibility')) === "visible");

  const page2 = (await targets()).find((t) => !t.url.includes("toolbar.html"));
  if (!page2) throw new Error("没找到页面 target");
  const page2Client = await connect(page2.webSocketDebuggerUrl);
  await page2Client.send("Runtime.evaluate", {
    expression: 'window.open("http://example.com/?tab=2", "_blank")',
    userGesture: true
  });
  await sleep(4000);
  page2Client.close();
  check("新标签页默认不静音", (await icon()) === before, await icon());

  // 点“别的标签”的喇叭：该静音的静音，但不能顺手把标签切过去
  await evaluate(`${soundAt(0)}.click()`);
  await sleep(900);
  check("点别的标签的喇叭不会切标签", (await evaluate('document.querySelectorAll(".tab")[1].classList.contains("active")')) === true);
  check("第一个标签已取消静音", (await mutedAt(0)) === false);

  check("再静音一次依然按标签生效", (await mutedAt(1)) === false);
  await evaluate(`${soundAt(1)}.click()`);
  await sleep(900);
  check("当前标签静音后互不影响", (await mutedAt(1)) && !(await mutedAt(0)));
  await evaluate(`${soundAt(1)}.click()`);
  await sleep(900);
  check("取消静音后图标恢复", (await icon()) === before && !(await mutedAt(1)));

  client.close();
  console.log(failed ? `\n${failed} 项失败` : "\n全部通过");
})().catch((e: unknown) => {
  console.error("出错：", e instanceof Error ? e.message : String(e));
  failed++;
}).finally(() => {
  try { execSync(`pkill -f "MacOS/${APP_NAME}"`, { stdio: "ignore" }); } catch {}
  setTimeout(() => process.exit(failed ? 1 : 0), 500);
});
