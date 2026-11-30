'use strict';
// 自动抓取桌面端接口要用的 accessToken，并写进 config.json。
//
// 【为什么需要它】
// 桌面端在 127.0.0.1:8734 上提供了一套本地接口，调它要带请求头 x-access-token。
// 这个值和 `codebuddy --serve` 启动时打印的 Password 是同一个。
// 与其让你手抄一串 43 位的随机字符，不如让脚本自己读。
//
// 跑法：node scripts/find-token.js
//
// 它做的事：
//   1. 起一个临时的 --serve 进程，把它打印的 Password 从输出里读出来
//   2. 拿这个 token 去调桌面端接口验一下，确认真的能用
//   3. 验过了才写进 config.json
//   4. 关掉临时进程
const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CFG = path.join(ROOT, 'config.json');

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

function httpGet(urlStr, headers, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const u = new URL(urlStr);
    const req = http.request(
      { hostname: u.hostname, port: u.port || 80, path: u.pathname, method: 'GET', headers },
      (res) => {
        let d = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (d += c));
        res.on('end', () => resolve({ code: res.statusCode, body: d }));
      }
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error('超时')));
    req.on('error', (e) => resolve({ code: 'ERR', body: e.message }));
    req.end();
  });
}

async function main() {
  const cfg = JSON.parse(fs.readFileSync(CFG, 'utf8'));
  const cliPath = path.resolve(
    ROOT,
    cfg.ai?.cli?.cliPath || 'F:/ai-projects/WorkBuddy/resources/app.asar.unpacked/cli/bin/codebuddy'
  );

  // 接口端口是动态的（桌面端重启会换），所以先自动找一遍，别用配置里那个可能过期的。
  const { discover } = require('../src/appApiLocator');
  let baseUrl = await discover();
  if (!baseUrl) {
    const cfgBase = String(cfg.ai?.appapi?.baseUrl || '').trim();
    baseUrl = cfgBase && cfgBase !== 'auto' ? cfgBase.replace(/\/+$/, '') : 'http://127.0.0.1:8734';
    console.log('没能自动找到接口地址，退回用 ' + baseUrl);
  } else {
    console.log('接口地址：' + baseUrl);
  }

  const port = await freePort();

  if (!fs.existsSync(cliPath)) {
    console.error('找不到命令行入口：' + cliPath);
    process.exit(1);
  }

  console.log('正在起了个临时的服务进程，用来读它打印的密码…');

  const child = spawn(
    process.execPath,
    [cliPath, '--serve', '--host', '127.0.0.1', '--port', String(port)],
    {
      cwd: path.join(ROOT, 'workspace'),
      env: { ...process.env, SERVER__PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  let buf = '';
  let token = null;
  const PATTERNS = [/Password\s+([A-Za-z0-9_\-]{16,})/, /password=([A-Za-z0-9_\-]{16,})/];

  const found = new Promise((resolve) => {
    const scan = (chunk) => {
      buf += chunk;
      for (const re of PATTERNS) {
        const m = buf.match(re);
        if (m) {
          token = m[1];
          resolve(token);
          return;
        }
      }
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', scan);
    child.stderr.on('data', scan);
    child.on('error', () => resolve(null));
    child.on('exit', () => resolve(null));
    setTimeout(() => resolve(null), 40000);
  });

  const got = await found;
  try {
    child.kill();
  } catch {
    /* 忽略 */
  }

  if (!got) {
    console.error('没读到密码。服务进程的输出：\n' + buf.slice(0, 800));
    process.exit(1);
  }
  console.log('读到了：' + got.slice(0, 8) + '…（后面略）');

  // 验一下：拿它去调桌面端接口
  const url = `${baseUrl}/api/v1/auth/account/status`;
  const r = await httpGet(url, { 'x-access-token': got, 'x-codebuddy-request': '1' });
  if (r.code !== 200) {
    console.error(`\n拿它去调 ${url} 失败了（HTTP ${r.code}）。`);
    console.error('返回：' + String(r.body).slice(0, 300));
    console.error('\n多半是 WorkBuddy 桌面端没在跑，或者接口地址不是 ' + baseUrl + '。');
    console.error('这个 token 我没有写进配置。');
    process.exit(1);
  }

  let who = '';
  try {
    const j = JSON.parse(r.body);
    who = j?.data?.account?.userName || '';
    if (!j?.data?.authenticated) {
      console.error('接口能通，但账号未登录。请先在桌面端登录。');
      process.exit(1);
    }
  } catch {
    /* 解析不了就不显示名字 */
  }

  cfg.ai = cfg.ai || {};
  cfg.ai.appapi = cfg.ai.appapi || {};
  // 地址一律写成 auto，不要写死具体端口。
  // 桌面端重启后端口会变（实测从 8734 变成过 13400），写死的话下一次又要手工修。
  cfg.ai.appapi.baseUrl = 'auto';
  cfg.ai.appapi.accessToken = got;
  fs.writeFileSync(CFG, JSON.stringify(cfg, null, 2) + '\n', 'utf8');

  console.log('');
  console.log('验过了，能用。已写进 config.json：');
  console.log('  ai.appapi.accessToken  新的令牌');
  console.log('  ai.appapi.baseUrl      "auto"（端口交给程序自己找，不再写死）');
  if (who) console.log('当前登录的账号：' + who);
  console.log('');
  console.log('下一步：node test/ai-probe.js  看它能不能出话。');
}

main().catch((e) => {
  console.error('抓取脚本自己出错了：' + (e?.stack || e));
  process.exit(2);
});
