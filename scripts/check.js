'use strict';
// 环境体检。把「为什么不通」这件事变成一张清单，省得靠猜。
//
// 跑法：
//   node scripts/check.js            全部检查（含真问一句，约几秒）
//   node scripts/check.js --fast      跳过「真问一句」
//
// 退出码 0 = 该通的都通了。
const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const FAST = process.argv.includes('--fast');

const results = [];
function mark(no, label, state, detail) {
  results.push({ no, label, state, detail });
  const tag = state === 'ok' ? ' OK ' : state === 'warn' ? '注意' : '待办';
  console.log(`[${no}] ${tag}  ${label}`);
  if (detail) for (const line of String(detail).split('\n')) console.log(`          ${line}`);
  console.log('');
}

function loadCfg() {
  const p = path.join(ROOT, 'config.json');
  const cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
  cfg.__cliPath = path.resolve(
    ROOT,
    cfg.ai?.cli?.cliPath || 'F:/ai-projects/WorkBuddy/resources/app.asar.unpacked/cli/bin/codebuddy'
  );
  return cfg;
}

function wsHandshake(url, token, timeoutMs = 6000) {
  let WebSocket;
  try {
    WebSocket = require('ws');
  } catch {
    return Promise.resolve({ ok: false, reason: 'no-ws-module' });
  }
  return new Promise((resolve) => {
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    let ws;
    try {
      ws = new WebSocket(url, { headers });
    } catch (e) {
      resolve({ ok: false, reason: e.message });
      return;
    }
    let done = false;
    const fin = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        ws.terminate();
      } catch {
        /* 忽略 */
      }
      resolve(v);
    };
    const timer = setTimeout(() => fin({ ok: false, reason: 'timeout' }), timeoutMs);
    ws.on('open', () => fin({ ok: true }));
    ws.on('unexpected-response', (req, res) => fin({ ok: false, reason: `HTTP ${res.statusCode}` }));
    ws.on('error', (e) => fin({ ok: false, reason: e.message }));
  });
}

function postJson(urlStr, body, headers = {}, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const data = JSON.stringify(body);
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port || 80,
        path: u.pathname + u.search,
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
    req.setTimeout(timeoutMs, () => req.destroy(new Error('超时')));
    req.on('error', reject);
    req.end(data);
  });
}

async function main() {
  console.log('================ qq-bridge 环境体检 ================\n');
  const cfg = loadCfg();
  const todo = [];

  // [1] Node 版本
  const major = Number(process.versions.node.split('.')[0]);
  mark(
    1,
    `运行环境 Node ${process.version}`,
    major >= 18 ? 'ok' : 'bad',
    major >= 18 ? null : '需要 Node 18 以上。'
  );

  // [2] 依赖
  let wsOk = true;
  try {
    require.resolve('ws', { paths: [ROOT] });
  } catch {
    wsOk = false;
  }
  mark(2, '依赖 ws', wsOk ? 'ok' : 'bad', wsOk ? null : '在项目目录里跑一次 npm install。');
  if (!wsOk) todo.push('跑 `npm install` 装依赖');

  // [3] 白名单
  const allowUsers = cfg.access?.allowUsers || [];
  const allowGroups = cfg.access?.allowGroups || [];
  const needList = cfg.access?.requireWhitelist !== false;
  const listOk = allowUsers.length > 0 || allowGroups.length > 0 || !needList;
  mark(
    3,
    '配置：白名单',
    listOk ? 'ok' : 'bad',
    listOk
      ? `允许的用户 ${allowUsers.length} 个，允许的群 ${allowGroups.length} 个`
      : '白名单是空的，现在它一个人都不理。\n' +
        '不知道自己的 QQ 号？先启动起来，在群里说一句话，日志会把号打出来。\n' +
        '然后把号填进 config.json 的 access.allowUsers。'
  );
  if (!listOk) todo.push('在 config.json 里填 access.allowUsers（你自己的 QQ 号）');

  // [4] AI 后端
  const backendName = (cfg.ai?.backend || 'appapi').toLowerCase();
  let backend = null;
  try {
    const { createBackend } = require('../src/backends');
    const { createLogger } = require('../src/logger');
    backend = createBackend(cfg.ai, createLogger({ level: 'error' }));
  } catch (e) {
    mark(4, `AI 后端：${backendName}`, 'bad', '创建失败：' + e.message);
    todo.push('检查 config.json 的 ai 段配置');
  }

  if (backend) {
    if (backendName === 'appapi') {
      const token = cfg.ai?.appapi?.accessToken || '';
      if (!token) {
        mark(
          4,
          'AI 后端：appapi（桌面端本地接口）',
          'bad',
          '还没配 accessToken。\n做这个：node scripts/find-token.js —— 它会自动抓取并写进配置。'
        );
        todo.push('跑 node scripts/find-token.js 抓取接口令牌');
      } else {
        const h = await backend.health().catch((e) => ({ ok: false, detail: e.message }));
        mark(
          4,
          `AI 后端：appapi（${cfg.ai.appapi.baseUrl}）`,
          h.ok ? 'ok' : 'bad',
          h.ok
            ? h.detail
            : h.detail +
              '\n它要连桌面端的本地接口。确认 WorkBuddy 桌面端在跑；\n' +
              'token 过期了就重跑 node scripts/find-token.js。'
        );
        if (!h.ok) todo.push('桌面端接口连不上或 token 失效（看第 4 项）');
      }
    } else if (backendName === 'cli') {
      const cliExists = fs.existsSync(cfg.__cliPath);
      let ver = '';
      if (cliExists) {
        const r = await spawnCapture(process.execPath, [cfg.__cliPath, '--version'], 30000);
        ver = (r.out || '').trim().split('\n').pop();
      }
      mark(
        4,
        'AI 后端：cli（命令行）',
        cliExists && ver ? 'warn' : 'bad',
        cliExists
          ? `入口版本 ${ver}。\n注意：命令行后端慢，而且要单独登录。\n推荐改用 appapi 后端：config.json 里 ai.backend 改成 "appapi"。`
          : `找不到命令行入口：${cfg.__cliPath}`
      );
    } else if (backendName === 'http') {
      const url = cfg.ai?.http?.url;
      mark(4, 'AI 后端：http', url ? 'ok' : 'bad', url ? `指向 ${url}` : 'config.json 的 ai.http.url 是空的。');
      if (!url) todo.push('填 config.json 的 ai.http.url');
    } else {
      mark(4, 'AI 后端：mock', 'warn', '假后端，只回固定的话。正式使用要换成 appapi。');
    }
  }

  // [5] 真问一句
  if (!FAST && backend) {
    if (backendName === 'mock') {
      mark(5, 'AI 大脑实测', 'warn', 'mock 后端，跳过。');
    } else {
      console.log('    正在真的问它一句，确认能出话…\n');
      const session = { sessionId: 'check-' + Date.now(), firstTurn: true, turns: 1, history: [] };
      const evt = { userId: '0', messageType: 'private', groupId: null, nickname: 'check' };
      const t0 = Date.now();
      try {
        const r = await backend.ask({ prompt: '只回答两个字：收到', session, evt });
        const cost = ((Date.now() - t0) / 1000).toFixed(1);
        mark(5, 'AI 大脑实测', 'ok', `${cost} 秒，它回答：${r.text.replace(/\n/g, ' ').slice(0, 80)}`);
      } catch (e) {
        mark(5, 'AI 大脑实测', 'bad', `失败：${e.message}\n用时 ${((Date.now() - t0) / 1000).toFixed(1)} 秒。`);
        todo.push('大脑出不来话（看第 5 项）');
      }
    }
  } else {
    mark(5, 'AI 大脑实测', 'warn', FAST ? '本次用 --fast 跳过了。' : '后端不可用，跳过。');
  }

  // [6] 协议端 WebSocket
  const wsUrl = cfg.onebot?.wsUrl || 'ws://127.0.0.1:3001';
  if (cfg.onebot?.mode === 'reverse') {
    mark(
      6,
      `QQ 协议端（反向模式，本机监听 ${cfg.onebot?.reversePort || 3001}）`,
      'warn',
      '这一项不检查端口占用，启动桥接时自然会报。'
    );
  } else {
    const hs = await wsHandshake(wsUrl, cfg.onebot?.accessToken);
    let detail6;
    if (hs.ok) {
      detail6 = '握手成功，NapCat 的 WebSocket 服务端在跑，token 也对得上。';
    } else if (/403|401/.test(hs.reason)) {
      detail6 = `端口通了但被拒绝（${hs.reason}）—— token 没对上。\n把 NapCat 里那个 Token 原样填到 config.json 的 onebot.accessToken。`;
    } else if (/refused|ECONNREFUSED/i.test(hs.reason)) {
      detail6 = `连不上（${hs.reason}）。去 NapCat 的 WebUI「网络配置」新建 WebSocket 服务端，host 选 127.0.0.1，端口 3001，并确认「启用」是开的。`;
    } else {
      detail6 = `握手失败（${hs.reason}）。检查 NapCat 的配置和 config.json 里的地址。`;
    }
    mark(6, `QQ 协议端 WebSocket 服务端（${wsUrl}）`, hs.ok ? 'ok' : 'bad', detail6);
    if (!hs.ok) todo.push('WebSocket 服务端连不上，或 token 没对上（看第 6 项）');
  }

  // [7] 协议端 HTTP
  const httpUrl = cfg.onebot?.httpUrl || 'http://127.0.0.1:3000';
  const t = cfg.onebot?.accessToken;
  const hdr = t ? { Authorization: `Bearer ${t}` } : {};
  let httpOk = false;
  let httpDetail = '';
  try {
    const r = await postJson(`${httpUrl.replace(/\/+$/, '')}/get_login_info`, {}, hdr);
    if (r.code === 401 || r.code === 403) {
      httpDetail =
        `被拒绝了（HTTP ${r.code}）—— token 没对上。\n` +
        `把 NapCat 里那个 Token 原样填到 config.json 的 onebot.accessToken。` +
        (t ? `\n（当前填的是：${t}）` : '\n（现在是空的）');
    } else {
      const j = JSON.parse(r.body || '{}');
      if (j.status === 'ok') {
        httpOk = true;
        httpDetail = `协议端已登录 QQ：${j.data?.user_id} ${j.data?.nickname ?? ''}`;
      } else {
        httpDetail = `返回 status=${j.status}：${j.message || j.wording || ''}`;
      }
    }
  } catch (e) {
    httpDetail = `调不通（${e.message}）。去 NapCat 里开 HTTP 服务端，端口 3000。`;
  }
  mark(7, `QQ 协议端 HTTP 接口（${httpUrl}）`, httpOk ? 'ok' : 'bad', httpDetail);
  if (!httpOk) todo.push('HTTP 接口调不通，或 token 没对上（看第 7 项）');

  // 收尾
  console.log('================ 体检结论 ================');
  if (todo.length === 0) {
    console.log('全部通过。可以跑了：npm start');
    process.exit(0);
  }
  console.log(`还有 ${todo.length} 件要做：`);
  todo.forEach((s, i) => console.log(`  ${i + 1}. ${s}`));
  console.log('\n详细的每一步都在 操作手册.md 里。');
  process.exit(1);
}

function spawnCapture(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { windowsHide: true });
    let out = '';
    let err = '';
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        try {
          child.kill();
        } catch {
          /* 忽略 */
        }
        done = true;
        resolve({ out, err });
      }
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (err += c));
    child.on('error', () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ out, err });
    });
    child.on('close', () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ out, err });
    });
  });
}

main().catch((e) => {
  console.error('体检脚本自己出错了：' + (e?.stack || e));
  process.exit(2);
});
