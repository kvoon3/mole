// 摩尔庄园 微端（Electron 外壳 fork）
//
// 结构：主窗口只负责顶部工具栏（toolbar.html），网页本身跑在 BrowserView 里，
// 尺寸紧贴工具栏下沿。工具栏 → 视图的指令走 ipcMain 'toolbar'。
//
// 一个必须知道的坑：BrowserView 会拿住原生键盘焦点，webContents.focus()
// 抢不回来，所以编辑地址栏时只能先把视图从窗口上摘掉（attachView(false)）。

const electron = require('electron');
const configuration = require('./config.json');
const path = require('path');
const fs = require('fs');
const app = electron.app; //控制应用生命周期的模块。
const BrowserWindow = electron.BrowserWindow; //创建原生浏览器窗口的模块
const BrowserView = electron.BrowserView; //承载网页的视图（工具栏之外的可视区域）
const globalShortcut = electron.globalShortcut;
const session = electron.session;
const ipcMain = electron.ipcMain;

const width = configuration.width || 960;
const height = configuration.height || 560;
const appUrl = configuration.appUrl || 'http://mole.61.com/';
const keyboardResizable = configuration.keyboardResizable || false;
const resizable = configuration.resizable || false;
const TOOLBAR_HEIGHT = 38;

//保持一个对于 window 对象的全局引用，不然，当 JavaScript被 GC，
// window 会被自动地关闭
var mainWindow = null;
var view = null;

// 输入框允许省略协议
function normalize(url) {
  return /^[a-z]+:\/\//i.test(url) ? url : 'http://' + url;
}

// 视图尺寸跟随窗口
function layoutView() {
  if (!mainWindow || !view) return;
  const [w, h] = mainWindow.getContentSize();
  view.setBounds({ x: 0, y: TOOLBAR_HEIGHT, width: w, height: Math.max(0, h - TOOLBAR_HEIGHT) });
}

// BrowserView 持有原生键盘焦点，编辑地址栏时必须先把它摘下来
function attachView(on) {
  if (!mainWindow || !view) return;
  if (on) {
    mainWindow.setBrowserView(view);
    layoutView();
    view.webContents.focus();
  } else {
    mainWindow.removeBrowserView(view);
  }
}

// 工具栏 ↔ 视图：后退/前进/刷新/地址栏，并推送当前状态
function wireToolbar() {
  const wc = view.webContents;
  const push = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('state', {
      url: wc.getURL(),
      canGoBack: wc.canGoBack(),
      canGoForward: wc.canGoForward()
    });
  };
  ipcMain.on('toolbar', (event, msg) => {
    if (msg.action === 'ready') { push(); return; }
    if (!wc) return;
    if (msg.action === 'back') wc.goBack();
    else if (msg.action === 'forward') wc.goForward();
    else if (msg.action === 'reload') wc.reload();
    else if (msg.action === 'go' && msg.url) wc.loadURL(normalize(msg.url));
    // 除了状态同步，任何操作都意味着编辑结束，把视图装回去
    else if (msg.action === 'edit') { attachView(false); return; }
    attachView(true);
  });
  ['did-navigate', 'did-navigate-in-page', 'did-stop-loading', 'did-start-loading'].forEach(
    (ev) => wc.on(ev, push)
  );
  wc.on('did-navigate', (e, url) => mainWindow.setTitle(url));
}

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

function enableResize() {
  let resize = false
  globalShortcut.register('CommandOrControl+=', () => {
    if (mainWindow) {
      if (resize) return
      resize = true
      let level = .05
      let bounds = mainWindow.getBounds()
      let width = Math.floor(bounds.width * (1 + level))
      let height = Math.floor(bounds.height * (1 + level))
      mainWindow.setSize(width, height)
      mainWindow.center();
      resize = false
    }
  })
  globalShortcut.register('CommandOrControl+-', () => {
    if (mainWindow) {
      if (resize) return
      resize = true
      let level = .05
      let bounds = mainWindow.getBounds()
      let width = Math.floor(bounds.width * (1 - level))
      let height = Math.floor(bounds.height * (1 - level))
      mainWindow.setSize(width, height)
      mainWindow.center();
      resize = false
    }
  })
  globalShortcut.register('CommandOrControl+0', () => {
    if (mainWindow) {
      mainWindow.setSize(width, height)
      mainWindow.center();
    }
  })
}

// 当 Electron 完成了初始化并且准备创建浏览器窗口的时候
// 这个方法就被调用
app.on('ready', function() {
  // 创建浏览器窗口。
  mainWindow = new BrowserWindow({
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

  mainWindow.loadFile(path.join(__dirname, 'toolbar.html'));

  // 工具栏之外的区域给 BrowserView（游戏/网页）
  view = new BrowserView({
    webPreferences: {
      plugins: true,
      contextIsolation: false
    }
  });
  mainWindow.setBrowserView(view);
  layoutView();
  mainWindow.on('resize', layoutView);

  wireToolbar();
  view.webContents.loadURL(normalize(appUrl));

  globalShortcut.register('CommandOrControl+L', () => {
    // 先摘掉 BrowserView，否则键盘焦点抢不过来
    if (mainWindow) {
      attachView(false);
      mainWindow.webContents.focus();
      mainWindow.webContents.send('focus-url');
    }
  });
  globalShortcut.register('CommandOrControl+R', () => {
    if (view) view.webContents.reload()
  })
  globalShortcut.register('CommandOrControl+[', () => {
    if (view && view.webContents.canGoBack()) view.webContents.goBack()
  })
  globalShortcut.register('CommandOrControl+]', () => {
    if (view && view.webContents.canGoForward()) view.webContents.goForward()
  })
  globalShortcut.register('F5', () => {
    if (view) view.webContents.reload()
  })
  // 硬刷新 = 清缓存 + 重载。原来占着 Cmd+C，那会把页面里的复制吃掉
  globalShortcut.register('CommandOrControl+Shift+R', () => {
    session.defaultSession.clearCache();
    if (view) view.webContents.reload()
  })
  globalShortcut.register('CommandOrControl+Alt+I', () => {
    if (view) view.webContents.toggleDevTools()
  })
  if (keyboardResizable) {
    enableResize()
  }

  // 当 window 被关闭，这个事件会被发出
  mainWindow.on('closed', function() {
    mainWindow = null;
    view = null;
    app.quit();
  });
});
