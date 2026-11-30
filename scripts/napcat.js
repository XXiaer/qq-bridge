'use strict';
// 给 start-all.bat 用的小工具：判断协议端在不在、等它就绪、以及把 NapCat 的配置读出来。
//
// 为什么拆成子命令：批处理读 JSON 很别扭，但它能读程序的标准输出。
// 所以这边负责读 config.json 并打印成纯文本，那边用 for /f 接住。
//
// 子命令：
//   get dir        打印 NapCat 目录
//   get launcher   打印启动脚本名
//   get args       打印要传给启动脚本的额外参数（比如 -q 2028243458）
//   probe          探测协议端状态。退出码：0=就绪 2=没起来 3=起来了但没登录
//   wait <秒>      轮询等到就绪。退出码：0=就绪 1=超时
const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT = path.resolve(__dirname, '..');

function loadCfg() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  } catch {
    return {};
  }
}

function postJson(urlStr, body, headers = {}, timeoutMs = 4000) {
  return new Promise((resolve) => {
    const u = new URL(urlStr);
    const data = JSON.stringify(body);
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port || 80,
        path: u.pathname,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...headers },
      },
      (res) => {
        let b = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (b += c));
        res.on('end', () => resolve({ code: res.statusCode, body: b }));
      }
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    req.on('error', (e) => resolve({ code: 'ERR', body: e.message }));
    req.end(data);
  });
}

// 返回 'ready' | 'not-logged-in' | 'down'
async function probe() {
  const cfg = loadCfg();
  const httpUrl = (cfg.onebot?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
  const token = cfg.onebot?.accessToken;
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const r = await postJson(`${httpUrl}/get_login_info`, {}, headers);
  if (r.code === 'ERR') return 'down';
  if (r.code === 401 || r.code === 403) return 'down'; // 连上了但 token 不对，当没起来处理
  if (r.code !== 200) return 'down';
  try {
    const j = JSON.parse(r.body);
    if (j.status === 'ok' && j.data && j.data.user_id) return 'ready';
    return 'not-logged-in';
  } catch {
    return 'down';
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const [cmd, a1] = process.argv.slice(2);
  const cfg = loadCfg();
  const nap = cfg.napcat || {};

  if (cmd === 'get') {
    if (a1 === 'dir') {
      process.stdout.write(nap.dir || '');
    } else if (a1 === 'launcher') {
      process.stdout.write(nap.launcher || 'launcher-win10.bat');
    } else if (a1 === 'args') {
      // 快速登录：那个号在这台机器上登录过，就能免扫码直接进。
      const qq = String(nap.quickLoginQQ || '').trim();
      process.stdout.write(qq ? `-q ${qq}` : '');
    }
    process.exit(0);
  }

  if (cmd === 'probe') {
    const s = await probe();
    if (s === 'ready') {
      console.log('协议端已就绪。');
      process.exit(0);
    }
    if (s === 'not-logged-in') {
      process.exit(3);
    }
    process.exit(2);
  }

  if (cmd === 'wait') {
    const total = Number(a1 || 180) * 1000;
    const t0 = Date.now();
    let last = '';
    process.stdout.write('    等协议端就绪');
    while (Date.now() - t0 < total) {
      const s = await probe();
      if (s === 'ready') {
        process.stdout.write('\n    协议端已就绪。\n');
        process.exit(0);
      }
      if (s !== last) {
        last = s;
        process.stdout.write('\n    ' + (s === 'not-logged-in'
          ? 'NapCat 起来了，但小号还没登录 —— 请在它的窗口里扫码。\n    '
          : '还在启动中'));
      }
      process.stdout.write('.');
      await sleep(3000);
    }
    process.stdout.write('\n');
    console.log('    等了 ' + Math.round(total / 1000) + ' 秒还没就绪。');
    console.log('    桥接照样会启动，等协议端好了它会自动连上（有重连和看门狗）。');
    process.exit(1);
  }

  console.log('用法：node scripts/napcat.js get <dir|launcher|args> | probe | wait <秒>');
  process.exit(1);
}

main();
