// 通用 Flash 游戏客户端（Electron 外壳）
//
// 这里只管启动装配：读 config.json、装 Flash 插件、开窗口、把各部分拼起来。
// 标签 / BrowserView / 工具栏 IPC 在 tabs.js，菜单与全局快捷键在 shortcuts.js。

const electron = require('electron');
const configuration = require('./config.json');
const path = require('path');
const fs = require('fs');
const tabs = require('./tabs');
const shortcuts = require('./shortcuts');
const app = electron.app; //控制应用生命周期的模块。
const BrowserWindow = electron.BrowserWindow; //创建原生浏览器窗口的模块

const width = configuration.width || 960;
const height = configuration.height || 560;
const homeUrl = configuration.appUrl || 'http://4399.com'; // createTab 里补协议
const keyboardResizable = configuration.keyboardResizable || false;
const resizable = configuration.resizable || false;
const isDev = !!process.env.BETTER_FLASH_DEV; // scripts/mole.ts 的 dev 会带上，正式包不带

// 添加flash插件
let pluginName
let pluginVersion
switch (process.platform) {
  case 'win32':
    pluginName = 'pepflashplayer64_24_0_0_186.dll'
    pluginVersion = '24.0.0.186'
    //pluginName = 'pepflashplayer32_27_0_0_187.dll'
    //pluginVersion = '27.0.0.187'
    break
  case 'darwin':
    pluginName = 'PepperFlashPlayer.plugin'
    pluginVersion = '21.0.0.204'
    break
  //case 'linux':
    //pluginName = 'libpepflashplayer.so'
    //break
}

// 插件不在仓库里（25MB），打包时才从原始 dmg 带过来
const pluginPath = path.join(__dirname, 'plugins', pluginName)
if (fs.existsSync(pluginPath)) {
  app.commandLine.appendSwitch('ppapi-flash-path', pluginPath)
  app.commandLine.appendSwitch('ppapi-flash-version', pluginVersion)
} else {
  console.warn('缺少 Flash 插件，游戏可能无法启动：' + pluginPath)
}
app.commandLine.appendSwitch('--disable-http-cache')

// 当所有窗口被关闭了，退出。
app.on('window-all-closed', function() {
  // 在 OS X 上，通常用户在明确地按下 Cmd + Q 之前
  // 应用会保持活动状态
  if (process.platform != 'darwin') {
    app.quit();
  }
});

// 当 Electron 完成了初始化并且准备创建浏览器窗口的时候
// 这个方法就被调用
app.on('ready', function() {
  // 创建浏览器窗口。
  const mainWindow = new BrowserWindow({
    width,
    height,
    useContentSize: true,
    autoHideMenuBar: true,
    resizable: resizable,
    fullscreenable: resizable,
    menuBarVisible: false,
    webPreferences: {
      plugins: true,
      contextIsolation: false,
      nodeIntegration: true // toolbar.html 需要 ipcRenderer
    }
  });

  tabs.init(mainWindow);
  shortcuts.install(mainWindow, { homeUrl, width, height, keyboardResizable });

  mainWindow.loadFile(path.join(__dirname, 'toolbar.html'));
  mainWindow.on('resize', tabs.layoutView);

  tabs.wireToolbar();
  tabs.createTab(homeUrl); // 起始标签页

  if (isDev) {
    // dev 下开工具栏 devtools，改 toolbar.html 点刷新就生效
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }

  // 当 window 被关闭，这个事件会被发出
  mainWindow.on('closed', function() {
    tabs.init(null);
    app.quit();
  });
});
