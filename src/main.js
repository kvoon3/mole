// 通用 Flash 游戏客户端（Electron 外壳）
//
// 结构：主窗口顶上两层壳——标签栏 28px + 工具栏 38px（都在 toolbar.html 里），
// 下面整块给网页。网页跑在 BrowserView 里：一个标签一个 view，只有当前标签挂在
// 窗口上。工具栏 → 视图的指令走 ipcMain 'toolbar'。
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
const Menu = electron.Menu;
const globalShortcut = electron.globalShortcut;
const session = electron.session;
const ipcMain = electron.ipcMain;

const width = configuration.width || 960;
const height = configuration.height || 560;
const appUrl = configuration.appUrl || 'http://4399.com';
const keyboardResizable = configuration.keyboardResizable || false;
const resizable = configuration.resizable || false;
const isDev = !!process.env.BETTER_FLASH_DEV; // scripts/mole.ts 的 dev 会带上，正式包不带
// 标签栏 + 工具栏的总高，改这里要同步改 toolbar.html 里的样式
const CHROME_HEIGHT = 28 + 38;

//保持一个对于 window 对象的全局引用，不然，当 JavaScript被 GC，
// window 会被自动地关闭
var mainWindow = null;

// 一个标签一个 BrowserView。原始 dmg 带的是 Electron 11，弹窗拦的是
// webContents 的 'new-window' 事件（新版本里才叫 setWindowOpenHandler）。
const tabs = []; // { view, title, url }
let active = -1;

const activeTab = () => tabs[active];
const activeView = () => activeTab() && activeTab().view;

// 输入框允许省略协议
function normalize(url) {
  return /^[a-z]+:\/\//i.test(url) ? url : 'http://' + url;
}

const homeUrl = normalize(appUrl);

// 当前视图尺寸跟随窗口
function layoutView() {
  const t = activeTab();
  if (!mainWindow || !t) return;
  const [w, h] = mainWindow.getContentSize();
  t.view.setBounds({ x: 0, y: CHROME_HEIGHT, width: w, height: Math.max(0, h - CHROME_HEIGHT) });
}

// BrowserView 持有原生键盘焦点，编辑地址栏时必须先把它摘下来
function attachView(on) {
  const t = activeTab();
  if (!mainWindow || !t) return;
  if (on) {
    mainWindow.setBrowserView(t.view);
    layoutView();
    t.view.webContents.focus();
  } else {
    mainWindow.removeBrowserView(t.view);
  }
}

// 工具栏 ← 当前标签的地址与前进/后退可用状态
function push() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const wc = activeView() && activeView().webContents;
  mainWindow.webContents.send('state', {
    url: wc ? wc.getURL() : '',
    canGoBack: wc ? wc.canGoBack() : false,
    canGoForward: wc ? wc.canGoForward() : false
  });
}

// 工具栏 ← 标签列表
function pushTabs() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('tabs', {
    active: active,
    list: tabs.map((t) => ({ title: t.title || t.url || '新标签页', url: t.url }))
  });
}

// 开一个标签。页面里 window.open / target=_blank 开出来的窗口都走这里，
// url 必须是完整地址（弹窗给的就是）。
function createTab(url, activate) {
  const view = new BrowserView({
    webPreferences: {
      plugins: true,
      contextIsolation: false
    }
  });
  const index = tabs.push({ view: view, title: '', url: '' }) - 1;
  const tab = tabs[index];
  const wc = view.webContents;

  // 地址 / 标题变了就同步标签栏；当前标签还要同步地址栏和窗口标题
  const sync = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    tab.url = wc.getURL();
    tab.title = wc.getTitle();
    if (activeTab() === tab && tab.url) mainWindow.setTitle(tab.url);
    pushTabs();
    if (activeTab() === tab) push();
  };
  ['did-navigate', 'did-navigate-in-page', 'did-stop-loading', 'page-title-updated'].forEach((ev) =>
    wc.on(ev, sync)
  );

  // 拦住新窗口：preventDefault 之后 Electron 就不再开 BrowserWindow 了
  wc.on('new-window', (event, target) => {
    event.preventDefault();
    createTab(target || 'about:blank', true);
  });

  wc.loadURL(url);
  if (activate !== false) switchTab(index);
  pushTabs();
  return tab;
}

function switchTab(i) {
  if (i === active || i < 0 || i >= tabs.length) return;
  const prev = activeTab();
  if (prev) mainWindow.removeBrowserView(prev.view);
  active = i;
  attachView(true);
  pushTabs();
  push();
}

function closeTab(i) {
  const t = tabs[i];
  if (!t) return;
  const wasActive = i === active;
  if (wasActive) mainWindow.removeBrowserView(t.view);
  tabs.splice(i, 1);
  if (i < active) active--;
  else if (wasActive) active = Math.min(i, tabs.length - 1);
  // Electron 11 有 webContents.destroy()，只是没写进文档
  t.view.webContents.destroy();
  if (!tabs.length) { mainWindow.close(); return; } // 最后一个标签关掉 = 关窗口
  if (wasActive) attachView(true);
  pushTabs();
  push();
}

// 工具栏 ↔ 视图：切/关标签、后退/前进/刷新/地址栏
function wireToolbar() {
  ipcMain.on('toolbar', (event, msg) => {
    if (msg.action === 'ready') { pushTabs(); push(); return; }
    if (msg.action === 'switch') { switchTab(msg.index); return; }
    if (msg.action === 'close') { closeTab(msg.index); return; }
    const t = activeTab();
    if (!t) return;
    const wc = t.view.webContents;
    if (msg.action === 'back') wc.goBack();
    else if (msg.action === 'forward') wc.goForward();
    else if (msg.action === 'reload') wc.reload();
    else if (msg.action === 'go' && msg.url) wc.loadURL(normalize(msg.url));
    // 除了状态同步，任何操作都意味着编辑结束，把视图装回去
    else if (msg.action === 'edit') { attachView(false); return; }
    attachView(true);
  });
}

// 标签页快捷键走应用菜单而不是 globalShortcut：菜单快捷键只在本应用有焦点时
// 生效，不会把 ⌘T / ⌘W 从别的程序手里抢走。
function buildMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { role: 'appMenu' },
      { role: 'editMenu' },
      {
        label: '标签页',
        submenu: [
          { label: '新建标签页', accelerator: 'CmdOrCtrl+T', click: () => createTab(homeUrl) },
          { label: '关闭标签页', accelerator: 'CmdOrCtrl+W', click: () => closeTab(active) }
        ]
      },
      { role: 'windowMenu' }
    ])
  );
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
  buildMenu();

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
  mainWindow.on('resize', layoutView);

  wireToolbar();
  createTab(homeUrl); // 起始标签页

  if (isDev) {
    // dev 下开工具栏 devtools，改 toolbar.html 点刷新就生效
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }

  globalShortcut.register('CommandOrControl+L', () => {
    // 先摘掉 BrowserView，否则键盘焦点抢不过来
    if (mainWindow) {
      attachView(false);
      mainWindow.webContents.focus();
      mainWindow.webContents.send('focus-url');
    }
  });
  globalShortcut.register('CommandOrControl+R', () => {
    const v = activeView(); if (v) v.webContents.reload()
  })
  globalShortcut.register('CommandOrControl+[', () => {
    const v = activeView(); if (v && v.webContents.canGoBack()) v.webContents.goBack()
  })
  globalShortcut.register('CommandOrControl+]', () => {
    const v = activeView(); if (v && v.webContents.canGoForward()) v.webContents.goForward()
  })
  globalShortcut.register('F5', () => {
    const v = activeView(); if (v) v.webContents.reload()
  })
  // 硬刷新 = 清缓存 + 重载。原来占着 Cmd+C，那会把页面里的复制吃掉
  globalShortcut.register('CommandOrControl+Shift+R', () => {
    session.defaultSession.clearCache();
    const v = activeView(); if (v) v.webContents.reload()
  })
  globalShortcut.register('CommandOrControl+Alt+I', () => {
    const v = activeView(); if (v) v.webContents.toggleDevTools()
  })
  if (keyboardResizable) {
    enableResize()
  }

  // 当 window 被关闭，这个事件会被发出
  mainWindow.on('closed', function() {
    mainWindow = null;
    app.quit();
  });
});
