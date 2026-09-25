// 标签管理：一个标签一个 BrowserView，只有当前标签挂在窗口上；工具栏 → 视图的
// 指令走 ipcMain 'toolbar'，也在这里。
//
// 一个必须知道的坑：BrowserView 会拿住原生键盘焦点，webContents.focus() 抢不回来，
// 所以编辑地址栏时只能先把视图从窗口上摘掉（attachView(false)）。

const electron = require('electron');
const BrowserView = electron.BrowserView; //承载网页的视图（工具栏之外的可视区域）
const ipcMain = electron.ipcMain;

// 标签栏 + 工具栏的总高，改这里要同步改 toolbar.html 里的样式
const CHROME_HEIGHT = 28 + 38;

let win = null; // 主窗口，init() 装进来，关窗后置回 null
const tabs = []; // { view, title, url, muted, audible }
let active = -1;

function init(window) {
  win = window;
}

const activeTab = () => tabs[active];
const activeView = () => activeTab() && activeTab().view;
const activeIndex = () => active;

// 输入框允许省略协议
function normalize(url) {
  return /^[a-z]+:\/\//i.test(url) ? url : 'http://' + url;
}

// 当前视图尺寸跟随窗口
function layoutView() {
  const t = activeTab();
  if (!win || !t) return;
  const [w, h] = win.getContentSize();
  t.view.setBounds({ x: 0, y: CHROME_HEIGHT, width: w, height: Math.max(0, h - CHROME_HEIGHT) });
}

// BrowserView 持有原生键盘焦点，编辑地址栏时必须先把它摘下来
function attachView(on) {
  const t = activeTab();
  if (!win || !t) return;
  if (on) {
    win.setBrowserView(t.view);
    layoutView();
    t.view.webContents.focus();
  } else {
    win.removeBrowserView(t.view);
  }
}

// 工具栏 ← 当前标签的地址与前进/后退可用状态
function push() {
  if (!win || win.isDestroyed()) return;
  const wc = activeView() && activeView().webContents;
  win.webContents.send('state', {
    url: wc ? wc.getURL() : '',
    canGoBack: wc ? wc.canGoBack() : false,
    canGoForward: wc ? wc.canGoForward() : false
  });
}

// 工具栏 ← 标签列表
function pushTabs() {
  if (!win || win.isDestroyed()) return;
  win.webContents.send('tabs', {
    active: active,
    list: tabs.map((t) => ({ title: t.title || t.url || '新标签页', url: t.url, muted: t.muted, audible: t.audible }))
  });
}

// Electron 11 还没有 audio-state-changed 事件，所以每秒问一次（很便宜，有变化才推）
setInterval(() => {
  let changed = false;
  tabs.forEach((t) => {
    const wc = t.view.webContents;
    if (wc.isDestroyed()) return;
    const audible = wc.isCurrentlyAudible();
    if (audible !== t.audible) { t.audible = audible; changed = true; }
  });
  if (changed) pushTabs();
}, 1000);

// 静音是每个标签各管各的：状态挂在标签上，切来切去不会串。
// Flash 的声音也走 renderer 的音频输出，setAudioMuted 管得住。
function setMuted(i, on) {
  const t = tabs[i];
  if (!t) return;
  t.muted = !!on;
  t.view.webContents.setAudioMuted(t.muted);
  pushTabs();
}

function toggleMute(i) {
  const t = i >= 0 && i < tabs.length ? tabs[i] : activeTab();
  if (t) setMuted(tabs.indexOf(t), !t.muted);
}

// 开一个标签。页面里 window.open / target=_blank 开出来的窗口都走这里，
// url 可以是完整地址，也可以省略协议。
function createTab(url, activate) {
  const view = new BrowserView({
    webPreferences: {
      plugins: true,
      contextIsolation: false
    }
  });
  const index = tabs.push({ view: view, title: '', url: '', muted: false, audible: false }) - 1;
  const tab = tabs[index];
  const wc = view.webContents;

  // 地址 / 标题变了就同步标签栏；当前标签还要同步地址栏和窗口标题
  const sync = () => {
    if (!win || win.isDestroyed()) return;
    tab.url = wc.getURL();
    tab.title = wc.getTitle();
    if (activeTab() === tab && tab.url) win.setTitle(tab.url);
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

  wc.loadURL(normalize(url));
  if (activate !== false) switchTab(index);
  pushTabs();
  return tab;
}

function switchTab(i) {
  if (i === active || i < 0 || i >= tabs.length) return;
  const prev = activeTab();
  if (prev) win.removeBrowserView(prev.view);
  active = i;
  attachView(true);
  pushTabs();
  push();
}

function closeTab(i) {
  const t = tabs[i];
  if (!t) return;
  const wasActive = i === active;
  if (wasActive) win.removeBrowserView(t.view);
  tabs.splice(i, 1);
  if (i < active) active--;
  else if (wasActive) active = Math.min(i, tabs.length - 1);
  // Electron 11 有 webContents.destroy()，只是没写进文档
  t.view.webContents.destroy();
  if (!tabs.length) { win.close(); return; } // 最后一个标签关掉 = 关窗口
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
    if (msg.action === 'mute') { toggleMute(msg.index); return; }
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

module.exports = {
  init,
  createTab,
  switchTab,
  closeTab,
  toggleMute,
  setMuted,
  activeIndex,
  activeView,
  attachView,
  layoutView,
  wireToolbar
};
