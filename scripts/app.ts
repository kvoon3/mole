// 应用身份 + 运行时版本，只在这里改；mole.ts / smoke-test.ts 都从这取
export const APP_NAME = "BetterFlash"; // .app / 可执行文件 / userData 目录
export const BUNDLE_ID = "com.kvoon.better-flash";

// 最后一个还能加载 PPAPI Flash 的 Electron。x64 是硬要求：Flash 插件是 x64 PPAPI，
// 运行时架构必须跟它一致（Apple Silicon 上走 Rosetta）。
export const ELECTRON_VERSION = "11.2.1";
export const ELECTRON_ARCH = "x64";
export const ELECTRON_ZIP = `electron-v${ELECTRON_VERSION}-darwin-${ELECTRON_ARCH}.zip`;
// 官方 v11.2.1/SHASUMS256.txt 里 electron-v11.2.1-darwin-x64.zip 那一行；换版本时一起改
export const ELECTRON_SHA256 = "39d95668a3ea04bdc652ff9e2889c7a88f638534420e8e256679cbf4b7658a65";
