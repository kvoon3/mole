#!/usr/bin/env node
'use strict';
// 冒烟测试：驱动真实窗口，验证地址栏 / 后退 / 前进 / 刷新
//
//   node scripts/smoke-test.js [app路径]
//
// 需要 Node 22+（用内置 WebSocket 连 CDP）。会先关掉正在运行的实例。
// 之所以用真实窗口而不是单测：遥控逻辑里最脆的一环是 BrowserView 抢键盘焦点，
// 还有菜单栏/快捷键这类只有真跑起来才暴露的问题。

const http = require('http');
const { spawn, execSync } = require('child_process');

const APP = process.argv[2] || '/Applications/摩尔庄园.app';
const BIN = `${APP}/Contents/MacOS/摩尔庄园`;
const PORT = process.env.PORT || 9222;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const targets = () => new Promise((res, rej) => {
  const req = http.get(`http://127.0.0.1:${PORT}/json`, (r) => {
    let d = '';
    r.on('data', (c) => (d += c));
    r.on('end', () => { try { res(JSON.parse(d)); } catch (e) { rej(e); } });
  });
  req.on('error', rej);
  req.setTimeout(2000, () => req.destroy(new Error('timeout')));
});

function connect(wsUrl) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    ws.addEventListener('open', () => res({
      send: (method, params) => new Promise((rs) => {
        const i = ++id;
        pending.set(i, rs);
        ws.send(JSON.stringify({ id: i, method, params }));
      }),
      close: () => ws.close(),
    }));
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    });
    ws.addEventListener('error', rej);
  });
}

let failed = 0;
const check = (label, ok, detail) => {
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed++;
};

(async () => {
  let child;
  try { execSync('pkill -f "MacOS/摩尔庄园"', { stdio: 'ignore' }); } catch (e) {}
  await sleep(1500);

  child = spawn(BIN, [`--remote-debugging-port=${PORT}`], { stdio: 'ignore' });

  let list = null;
  for (let i = 0; i < 60 && !list; i++) {
    try { list = await targets(); } catch (e) { await sleep(500); }
  }
  if (!list) { console.error('连不上调试端口，app 没起来？'); process.exit(1); }

  const toolbar = list.find((t) => t.url.includes('toolbar.html'));
  if (!toolbar) { console.error('没找到工具栏页面'); process.exit(1); }
  const client = await connect(toolbar.webSocketDebuggerUrl);

  const evaluate = async (expr) => {
    const m = await client.send('Runtime.evaluate', { expression: expr, returnByValue: true });
    return m.result && m.result.result && m.result.result.value;
  };
  const pageUrl = async () => {
    const t = await targets();
    const p = t.find((x) => !x.url.includes('toolbar.html'));
    return p && p.url;
  };
  const click = async (id) => { await evaluate(`document.getElementById("${id}").click()`); await sleep(4000); };
  const type = async (text) => {
    await evaluate(`var u=document.getElementById("url"); u.value=${JSON.stringify(text)};` +
      'u.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))');
    await sleep(5000);
  };

  // 首页 http://4399.com 会 302 到 https://www.4399.com/，工具栏脚本也要等 load 后才发 ready。
  // 在落定之前读状态会读到中间态，所以先等到地址不再变化、且跟地址栏一致。
  const waitForSettle = async (timeoutMs = 30000) => {
    const deadline = Date.now() + timeoutMs;
    let prev = null;
    while (Date.now() < deadline) {
      const [p, bar] = [await pageUrl(), await evaluate('document.getElementById("url").value')];
      if (p && p === prev && p === bar) return p;
      prev = p;
      await sleep(700);
    }
    throw new Error('页面迟迟没有稳定下来');
  };

  console.log('\n启动状态');
  const start = await waitForSettle();
  check('起始页已加载且已落定', !!start, start);
  check('地址栏同步当前地址', (await evaluate('document.getElementById("url").value')) === start);
  check('落定后无历史可后退', (await evaluate('document.getElementById("back").disabled')) === true);

  console.log('\n导航');
  await type('example.com');
  const second = await waitForSettle();
  check('地址栏回车能跳转', second === 'http://example.com/', second);
  await sleep(1000); // 等 did-navigate 事件回推但状态
  check('跳转后后退可用', (await evaluate('document.getElementById("back").disabled')) === false);
  check('地址栏跟着更新', (await evaluate('document.getElementById("url").value')) === second);

  console.log('\n按钮');
  await click('back');
  const backTo = await waitForSettle();
  check('后退回到上一页', backTo === start, backTo);
  await sleep(1000);
  check('后退后前进可用', (await evaluate('document.getElementById("fwd").disabled')) === false);
  await click('fwd');
  const fwdTo = await waitForSettle();
  check('前进回到 example.com', fwdTo === 'http://example.com/', fwdTo);
  await click('reload');
  await sleep(3000);
  check('刷新后仍在原页', (await pageUrl()) === 'http://example.com/', await pageUrl());

  client.close();
  console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
})().catch((e) => {
  console.error('出错：', e.message);
  failed++;
}).finally(() => {
  try { execSync('pkill -f "MacOS/摩尔庄园"', { stdio: 'ignore' }); } catch (e) {}
  setTimeout(() => process.exit(failed ? 1 : 0), 500);
});
