'use strict';
// 打开 WorkBuddy 的网页控制台，在里面登录。
//
// 【为什么是这个方式，不是敲 codebuddy】
// 这个 WorkBuddy 版本**没有命令行交互界面**。源码里 TuiModeService 的实现是：
//     isTuiMode() { return !!process.stdout.isTTY && !1 }
// 后面那个 !1 就是 false，写死了。所以裸敲 codebuddy 什么都不出来 —— 不是坏了，是压根没有。
//
// 它真正的入口是 --serve：起一个本地 HTTP 服务，带一个网页控制台。
// 启动时会把「网址 + 密码」打印在屏幕上，密码直接带在网址里，浏览器打开就能用。
//
// 【为什么必须自己挑端口】
// 桌面端 WorkBuddy 占着 127.0.0.1:8734。这个进程也想去抢，抢不到就静默卡死。
// 所以先挑一个空闲端口，用 --port 明确指定。
const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.unref();
    s.on('error', () => resolve(0));
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

async function main() {
  let cliPath = '';
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
    cliPath = cfg.ai?.cli?.cliPath || '';
  } catch {
    /* 读不到就用默认路径 */
  }
  cliPath = path.resolve(
    ROOT,
    cliPath || 'F:/ai-projects/WorkBuddy/resources/app.asar.unpacked/cli/bin/codebuddy'
  );

  if (!fs.existsSync(cliPath)) {
    console.error('找不到命令行入口：' + cliPath);
    console.error('请改 config.json 里的 ai.cli.cliPath。');
    process.exit(1);
  }

  const port = Number(arg('--port', 0)) || (await freePort());
  const open = !process.argv.includes('--no-open');

  console.log('');
  console.log('================================================');
  console.log(' 打开 WorkBuddy 网页控制台（登录用）');
  console.log('================================================');
  console.log('');
  console.log(' 接下来会发生什么：');
  console.log('');
  console.log('   1. 屏幕上会出现一段绿色字样，里面有这么两行：');
  console.log('');
  console.log('        Endpoint    http://127.0.0.1:' + port);
  console.log('        Web UI      http://127.0.0.1:' + port + '/?password=xxxxx');
  console.log('');
  console.log('   2. 浏览器会自动打开那个 Web UI 网页。');
  console.log('      没自动开的话，把 Web UI 那一整行复制到浏览器地址栏。');
  console.log('      **密码就在网址里**，别把 password= 后面那段删掉。');
  console.log('');
  console.log('   3. 在那个网页里登录你的 WorkBuddy 账号。');
  console.log('');
  console.log(' -------------------------------------------------');
  console.log(' 登录完之后千万别急着关这个窗口：');
  console.log('');
  console.log('   另开一个命令行，进到项目目录，跑：node scripts/check.js');
  console.log('   看到第 5 项变成 OK，才算真的成了。');
  console.log('   确认之后再回来按 Ctrl+C 关掉本窗口。');
  console.log(' -------------------------------------------------');
  console.log('');

  const child = spawn(
    process.execPath,
    [cliPath, '--serve', '--host', '127.0.0.1', '--port', String(port), ...(open ? ['--open'] : [])],
    {
      cwd: path.join(ROOT, 'workspace'),
      env: { ...process.env, SERVER__PORT: String(port) },
      stdio: 'inherit',
    }
  );

  child.on('exit', (code, sig) => {
    console.log('');
    console.log(`网页控制台已退出（code=${code}${sig ? ', signal=' + sig : ''}）。`);
    console.log('跑一下体检确认登录成功：node scripts/check.js');
    process.exit(code ?? 0);
  });
}

main();
