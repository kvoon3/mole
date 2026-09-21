#!/usr/bin/env bun
// 微端流程一条龙：dev / build / install，替代原来的 dev.sh + build.sh + install.sh。
//
//   bun run dev [-- --remote-debugging-port=9222]
//   bun run build [-- --dmg]
//   bun run install:app
//
// 实测构建总共 ~1s（attach 0.15s + ditto 0.4s + codesign 0.3s，本地缓存命中），
// 所以这里只是把流程收敛成一个命令，没有 skeleton 缓存之类的花活。

import { $ } from "bun";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SRC = join(ROOT, "src");
const DIST = join(ROOT, "dist");
const NAME = "摩尔庄园.app";
const APP = join(DIST, NAME);
const INSTALLED = join("/Applications", NAME);
const DEV_APP = join(DIST, "dev.app");
const STAGE = join(DIST, "dev-app");
const DMG = join(ROOT, "vendor/Mole.dmg");
const DMG_URL = "https://dl.61.com/mole/Mole.dmg";
const MOUNT = join(ROOT, "vendor/.mnt"); // 固定挂载点，不再猜 /Volumes 下的卷名
const EXE = (app: string): string => join(app, "Contents/MacOS/摩尔庄园");

const sleep = (ms: number) => Bun.sleep(ms);

// 挂载原始 dmg，跑完无论成败都卸掉
async function withDmg<T>(fn: (mnt: string) => Promise<T>): Promise<T> {
  if (!existsSync(DMG)) {
    mkdirSync(dirname(DMG), { recursive: true });
    console.log("==> 下载原始 dmg → vendor/Mole.dmg（88MB，一次性）");
    await $`curl -L --fail --progress-bar -o ${DMG + ".part"} ${DMG_URL}`;
    renameSync(DMG + ".part", DMG);
  }
  await $`hdiutil detach ${MOUNT} -quiet`.quiet().nothrow(); // 上次没卸干净就补一刀
  rmSync(MOUNT, { recursive: true, force: true });
  mkdirSync(MOUNT, { recursive: true });
  await $`hdiutil attach ${DMG} -nobrowse -noverify -quiet -mountpoint ${MOUNT}`;
  try {
    return await fn(MOUNT);
  } finally {
    await $`hdiutil detach ${MOUNT} -quiet`.quiet().nothrow();
  }
}

async function build(makeDmg: boolean): Promise<void> {
  await withDmg(async (mnt) => {
    console.log(`==> 组装 ${NAME}`);
    rmSync(APP, { recursive: true, force: true });
    mkdirSync(DIST, { recursive: true });
    await $`ditto ${join(mnt, NAME)} ${APP}`;
  });

  console.log("==> 注入 src/");
  const res = join(APP, "Contents/Resources/app");
  for (const f of ["main.js", "toolbar.html", "config.json"]) cpSync(join(SRC, f), join(res, f));
  if (!existsSync(join(res, "plugins"))) console.warn(`警告：${join(res, "plugins")} 缺失，Flash 可能不可用`);

  console.log("==> ad-hoc 签名");
  await $`codesign --force --deep --sign - ${APP}`;

  if (makeDmg) {
    const pkg = JSON.parse(readFileSync(join(SRC, "package.json"), "utf8")) as { version: string };
    const out = join(DIST, `摩尔庄园-${pkg.version}.dmg`);
    rmSync(out, { force: true });
    console.log("==> 打包 dmg");
    await $`hdiutil create -volname 摩尔庄园 -srcfolder ${APP} -ov -format UDZO -quiet ${out}`;
    console.log(`==> ${out}`);
  }
  console.log(`==> 完成 → ${APP}`);
}

async function install(): Promise<void> {
  if (!existsSync(APP)) {
    console.log(`==> 还没有 ${APP}，先组装一次`);
    await build(false);
  }
  console.log("==> 退出正在运行的实例");
  await $`pkill -f ${"MacOS/摩尔庄园"}`.nothrow();
  await sleep(1000);

  console.log("==> 安装到 /Applications");
  rmSync(INSTALLED, { recursive: true, force: true });
  await $`ditto ${APP} ${INSTALLED}`;

  console.log("==> 清理 Electron 缓存（改过加载地址后必须清，否则可能命中旧页面）");
  rmSync(join(homedir(), "Library/Application Support/TaomeeMole"), { recursive: true, force: true });

  console.log("==> 启动");
  await $`open ${INSTALLED}`;
}

async function dev(extra: string[]): Promise<void> {
  if (!existsSync(APP)) {
    console.log(`==> 还没有 ${APP}，先组装一次`);
    await build(false);
  }

  // 第一次：复制一份 dev 包，Contents/Resources/app 指到源码目录（一次性，约 200MB）
  if (!existsSync(DEV_APP)) {
    console.log("==> 准备 dev 包 → dist/dev.app");
    await $`ditto ${APP} ${DEV_APP}`;
    rmSync(join(DEV_APP, "Contents/Resources/app"), { recursive: true, force: true });
    symlinkSync(STAGE, join(DEV_APP, "Contents/Resources/app"));
  }

  // 接上源码：main.js 用拷贝（改完重启），其余软链（toolbar.html 刷新即生效）；
  // package.json 拿原包的 TaomeeMole，保证 userData 跟正式版一致
  mkdirSync(STAGE, { recursive: true });
  cpSync(join(SRC, "main.js"), join(STAGE, "main.js"));
  cpSync(join(APP, "Contents/Resources/app/package.json"), join(STAGE, "package.json"));
  for (const f of ["toolbar.html", "config.json"]) {
    rmSync(join(STAGE, f), { force: true });
    symlinkSync(join(SRC, f), join(STAGE, f));
  }
  rmSync(join(STAGE, "plugins"), { force: true });
  symlinkSync(join(APP, "Contents/Resources/app/plugins"), join(STAGE, "plugins"));

  await $`pkill -f ${"MacOS/摩尔庄园"}`.nothrow();
  await sleep(1000);

  console.log(`==> dev 启动（源码 ${SRC}）`);
  const child = Bun.spawn([EXE(DEV_APP), ...extra], {
    env: { ...process.env, MOLE_DEV: "1" },
    stdio: ["inherit", "inherit", "inherit"]
  });
  process.exit(await child.exited);
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "dev") await dev(rest);
else if (cmd === "build") await build(rest.includes("--dmg"));
else if (cmd === "install") await install();
else {
  console.log("用法：mole.ts <dev|build [--dmg]|install>");
  console.log("  dev     用 dist 里的 Electron 11 跑 src/，MOLE_DEV=1 开 devtools，额外参数原样传给 app");
  console.log("  build   原始 dmg + src/ → dist/摩尔庄园.app（--dmg 再打个 dmg）");
  console.log("  install 装到 /Applications 并启动");
  process.exit(cmd ? 1 : 0);
}
