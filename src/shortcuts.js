// 菜单与全局快捷键。
//
// 标签页快捷键走应用菜单而不是 globalShortcut：菜单快捷键只在本应用有焦点时
// 生效，不会把 ⌘T / ⌘W 从别的程序手里抢走。

const electron = require('electron');
const Menu = electron.Menu;
const globalShortcut = electron.globalShortcut;
const session = electron.session;
const tabs = require('./tabs');

function buildMenu(homeUrl) {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { role: 'appMenu' },
      { role: 'editMenu' },
      {
        label: '标签页',
        submenu: [
          { label: '新建标签页', accelerator: 'CmdOrCtrl+T', click: () => tabs.createTab(homeUrl) },
          { label: '关闭标签页', accelerator: 'CmdOrCtrl+W', click: () => tabs.closeTab(tabs.activeIndex()) },
          { type: 'separator' },
          {
            label: '静音 / 取消静音当前标签页',
            accelerator: 'CmdOrCtrl+Shift+M',
            click: () => tabs.toggleMute(tabs.activeIndex())
          }
        ]
      },
      { role: 'windowMenu' }
    ])
  );
}

// ⌘+ / ⌘- / ⌘0 缩放窗口，config.keyboardResizable 打开才生效
function enableResize(win, width, height) {
  const zoom = (level) => {
    if (win.isDestroyed()) return;
    const bounds = win.getBounds();
    win.setSize(Math.floor(bounds.width * (1 + level)), Math.floor(bounds.height * (1 + level)));
    win.center();
  };
  globalShortcut.register('CommandOrControl+=', () => zoom(0.05));
  globalShortcut.register('CommandOrControl+-', () => zoom(-0.05));
  globalShortcut.register('CommandOrControl+0', () => {
    if (win.isDestroyed()) return;
    win.setSize(width, height);
    win.center();
  });
}

// 地址栏 / 刷新 / 前进后退 / devtools。都挂 win 上，关窗后 app.quit() 会把它们一起带走。
function registerShortcuts(win) {
  const view = () => tabs.activeView();

  globalShortcut.register('CommandOrControl+L', () => {
    // 先摘掉 BrowserView，否则键盘焦点抢不过来
    tabs.attachView(false);
    win.webContents.focus();
    win.webContents.send('focus-url');
  });
  globalShortcut.register('CommandOrControl+R', () => {
    const v = view(); if (v) v.webContents.reload()
  })
  globalShortcut.register('CommandOrControl+[', () => {
    const v = view(); if (v && v.webContents.canGoBack()) v.webContents.goBack()
  })
  globalShortcut.register('CommandOrControl+]', () => {
    const v = view(); if (v && v.webContents.canGoForward()) v.webContents.goForward()
  })
  globalShortcut.register('F5', () => {
    const v = view(); if (v) v.webContents.reload()
  })
  // 硬刷新 = 清缓存 + 重载。原来占着 Cmd+C，那会把页面里的复制吃掉
  globalShortcut.register('CommandOrControl+Shift+R', () => {
    session.defaultSession.clearCache();
    const v = view(); if (v) v.webContents.reload()
  })
  globalShortcut.register('CommandOrControl+Alt+I', () => {
    const v = view(); if (v) v.webContents.toggleDevTools()
  })
}

function install(win, opts) {
  buildMenu(opts.homeUrl);
  registerShortcuts(win);
  if (opts.keyboardResizable) enableResize(win, opts.width, opts.height);
}

module.exports = { install };
