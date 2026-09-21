#!/usr/bin/env bun
// BetterFlash 的流程一条龙：dev / build / install。
//
//   bun run dev [-- --remote-debugging-port=9222]
//   bun run build [-- --dmg]
//   bun run install:app
//
// 打包走 @electron/packager：Electron 从官方 release 下载（packager 自己校验
// SHASUMS256），src/ 整个目录就是 app（壳 + Pepper Flash 插件 + package.json）。
// 不依赖任何第三方发行包。

import { $ } from "bun";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  APP_NAME,
  BUNDLE_ID,
  ELECTRON_ARCH,
  ELECTRON_SHA256,
  ELECTRON_VERSION,
  ELECTRON_ZIP
} from "./app.ts";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SRC = join(ROOT, "src");
const DIST = join(ROOT, "dist");
const VENDOR = join(ROOT, "vendor");
const APP = join(DIST, `${APP_NAME}.app`);
const INSTALLED = join("/Applications", `${APP_NAME}.app`);
const DEV_APP = join(DIST, `${APP_NAME}-dev.app`);
const PACKAGER = join(ROOT, "node_modules/.bin/electron-packager");
const EXE = (app: string): string => join(app, `Contents/MacOS/${APP_NAME}`);

const appPkg = JSON.parse(readFileSync(join(SRC, "package.json"), "utf8")) as {
  name: string;
  productName?: string;
  version: string;
};
// Electron 的 app.name 优先用 productName，userData 目录跟着它走
const USER_DATA = join(homedir(), "Library/Application Support", appPkg.productName || appPkg.name);

const sleep = (ms: number) => Bun.sleep(ms);

async function sha256(file: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(file).stream()) hasher.update(chunk);
  return hasher.digest("hex");
}

// Electron 运行时：vendor/ 里有一份校验过的 zip 就完全离线；否则按 ELECTRON_MIRROR →
// GitHub → npmmirror 的顺序下载。不管从哪来，落盘前都用 app.ts 里钉死的 sha256 校验，
// 所以镜像被换过也不怕。
async function ensureElectronZip(): Promise<string> {
  const zip = join(VENDOR, ELECTRON_ZIP);
  if (existsSync(zip)) {
    if ((await sha256(zip)) === ELECTRON_SHA256) return VENDOR;
    console.warn(`==> ${ELECTRON_ZIP} 校验不过，重新下载`);
  }

  const mirror = process.env.ELECTRON_MIRROR;
  const sources = [
    mirror
      ? new URL(`v${ELECTRON_VERSION}/${ELECTRON_ZIP}`, mirror.endsWith("/") ? mirror : mirror + "/").toString()
      : null,
    `https://github.com/electron/electron/releases/download/v${ELECTRON_VERSION}/${ELECTRON_ZIP}`,
    `https://npmmirror.com/mirrors/electron/v${ELECTRON_VERSION}/${ELECTRON_ZIP}`
  ].filter((url): url is string => url !== null);

  mkdirSync(VENDOR, { recursive: true });
  const part = `${zip}.part`;
  for (const url of sources) {
    console.log(`==> 下载 ${ELECTRON_ZIP} ← ${new URL(url).host}`);
    try {
      await $`curl -L --fail --progress-bar -o ${part} ${url}`;
    } catch {
      rmSync(part, { force: true });
      console.warn("    这个源不行，换下一个");
      continue;
    }
    const got = await sha256(part);
    if (got !== ELECTRON_SHA256) {
      rmSync(part, { force: true });
      throw new Error(`${ELECTRON_ZIP} 校验失败：期望 ${ELECTRON_SHA256}，实际 ${got}`);
    }
    renameSync(part, zip);
    return VENDOR;
  }
  throw new Error(
    `下载 Electron 失败。可以手动下载 ${ELECTRON_ZIP} 放进 vendor/，或用 ELECTRON_MIRROR 指定镜像`
  );
}

async function build(makeDmg: boolean): Promise<void> {
  if (!existsSync(PACKAGER)) {
    console.log("==> 缺打包依赖，先 bun install");
    await $`bun install`.cwd(ROOT);
  }
  const zipDir = await ensureElectronZip();

  console.log(`==> 打包 ${APP_NAME}（Electron ${ELECTRON_VERSION} darwin-${ELECTRON_ARCH}）`);
  rmSync(DIST, { recursive: true, force: true });
  mkdirSync(DIST, { recursive: true });
  const args = [
    SRC,
    APP_NAME,
    "--platform=darwin",
    "--arch=x64",
    `--electron-version=${ELECTRON_VERSION}`,
    `--electron-zip-dir=${zipDir}`, // 拿到本地 zip 后 packager 完全不联网
    `--app-bundle-id=${BUNDLE_ID}`,
    `--icon=${join(ROOT, "assets/icon.icns")}`,
    `--out=${DIST}`,
    "--no-asar", // asar 里的插件路径 Chromium 读不了，Flash 必须是真的文件
    "--overwrite"
  ];
  await $`${PACKAGER} ${args}`.cwd(ROOT);

  // packager 的产物是 dist/<name>-darwin-x64/<name>.app，搬到 dist/ 下直接用
  const outDir = join(DIST, `${APP_NAME}-darwin-x64`);
  await $`mv ${join(outDir, `${APP_NAME}.app`)} ${APP}`;
  rmSync(outDir, { recursive: true, force: true });

  // packager 把图标塞成 electron.icns，改个名，别让人以为是原版 Electron
  const iconName = `${appPkg.name}.icns`;
  await $`mv ${join(APP, "Contents/Resources/electron.icns")} ${join(APP, "Contents/Resources", iconName)}`;
  await $`plutil -replace CFBundleIconFile -string ${iconName} ${join(APP, "Contents/Info.plist")}`;

  console.log("==> ad-hoc 签名");
  await $`codesign --force --deep --sign - ${APP}`;

  if (makeDmg) {
    const out = join(DIST, `${appPkg.name}-${appPkg.version}.dmg`);
    console.log("==> 打包 dmg");
    await $`hdiutil create -volname ${APP_NAME} -srcfolder ${APP} -ov -format UDZO -quiet ${out}`;
    console.log(`==> ${out}`);
  }
  console.log(`==> 完成 → ${APP}`);
}

async function dev(extra: string[]): Promise<void> {
  if (!existsSync(APP)) {
    console.log(`==> 还没有 ${APP}，先打包一次`);
    await build(false);
  }

  // 一次性：复制一份 dev 包，把 Contents/Resources/app 换成指向 src/ 的软链，
  // 于是 toolbar.html / config.json 改完刷新就生效，main.js 改完重启
  if (!existsSync(DEV_APP)) {
    console.log(`==> 准备 dev 包 → ${DEV_APP}`);
    await $`ditto ${APP} ${DEV_APP}`;
    rmSync(join(DEV_APP, "Contents/Resources/app"), { recursive: true, force: true });
    symlinkSync(SRC, join(DEV_APP, "Contents/Resources/app"));
  }

  await $`pkill -f ${"MacOS/" + APP_NAME}`.nothrow();
  await sleep(1000);

  console.log(`==> dev 启动（源码 ${SRC}）`);
  const child = Bun.spawn([EXE(DEV_APP), ...extra], {
    env: { ...process.env, BETTER_FLASH_DEV: "1" },
    stdio: ["inherit", "inherit", "inherit"]
  });
  process.exit(await child.exited);
}

async function install(): Promise<void> {
  if (!existsSync(APP)) {
    console.log(`==> 还没有 ${APP}，先打包一次`);
    await build(false);
  }
  console.log("==> 退出正在运行的实例");
  await $`pkill -f ${"MacOS/" + APP_NAME}`.nothrow();
  await sleep(1000);

  console.log("==> 安装到 /Applications");
  rmSync(INSTALLED, { recursive: true, force: true });
  await $`ditto ${APP} ${INSTALLED}`;

  console.log("==> 清理 Electron 缓存（换过加载地址后必须清，否则可能命中旧页面）");
  rmSync(USER_DATA, { recursive: true, force: true });

  console.log("==> 启动");
  await $`open ${INSTALLED}`;
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "dev") await dev(rest);
else if (cmd === "build") await build(rest.includes("--dmg"));
else if (cmd === "install") await install();
else {
  console.log("用法：mole.ts <dev|build [--dmg]|install>");
  console.log("  dev     用 dist 里的 Electron 跑 src/，BETTER_FLASH_DEV=1 开 devtools，额外参数原样传给 app");
  console.log("  build   src/ + 官方 Electron → dist/BetterFlash.app（--dmg 再打个 dmg）");
  console.log("  install 装到 /Applications 并启动");
  process.exit(cmd ? 1 : 0);
}
