'use strict';
// 找 WorkBuddy 桌面端的本地接口在哪个端口。
//
// 【为什么必须有这个】
// 踩过：桌面端第一次跑在 127.0.0.1:8734，我们把地址写死在配置里。
// 它重启之后端口变成了 13400，桥接就一直报「连不上桌面端接口」，
// 而配置里那串地址看起来完全正常。端口是动态分配的，写死必然出事。
//
// 【怎么找】
// 不是瞎扫端口。做法是：
//   1. 从 tasklist 拿到所有 WorkBuddy.exe 的进程号
//   2. 从 netstat 拿到这些进程在听哪些端口
//   3. 挨个请求 /api/v1/auth/status，谁返回 WorkBuddy 那套 JSON，谁就是
// 这样目标很明确，一般两三个端口就命中。
//
// 【顺便一个坑】
// 本机的 http_proxy 指向 127.0.0.1:13434，代理会把连不上的本地请求
// 变成 502 Bad Gateway。所以看到 502 别以为是服务在，其实是代理编的。
// 探测的时候要绕开代理。
const { spawn } = require('child_process');
const http = require('http');

function run(cmd, args) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (c) => (out += c));
    child.on('error', () => resolve(''));
    child.on('close', () => resolve(out));
  });
}

// 直接走 http，不碰代理
function get(port, path, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path, method: 'GET', headers: { 'x-codebuddy-request': '1' } },
      (res) => {
        let b = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (b += c));
        res.on('end', () => resolve({ code: res.statusCode, body: b }));
      }
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    req.on('error', () => resolve({ code: 'ERR', body: '' }));
    req.end();
  });
}

// 返回 [{ pid, ports: [..] }]
async function workbuddyProcesses() {
  const [tasks, nets] = await Promise.all([run('tasklist', ['/FO', 'CSV', '/NH']), run('netstat', ['-ano'])]);
  const pids = new Set();
  for (const line of tasks.split(/\r?\n/)) {
    const cols = line.split('","').map((x) => x.replace(/^"|"$/g, ''));
    if (cols.length > 1 && /workbuddy|codebuddy/i.test(cols[0])) pids.add(cols[1]);
  }
  const ports = new Set();
  for (const line of nets.split(/\r?\n/)) {
    if (!/LISTENING/i.test(line)) continue;
    const cols = line.trim().split(/\s+/);
    const pid = cols[cols.length - 1];
    if (!pids.has(pid)) continue;
    const addr = cols[1] || '';
    const m = addr.match(/:(\d+)$/);
    if (m) ports.add(Number(m[1]));
  }
  return { pids: [...pids], ports: [...ports] };
}

// 这个端口是不是 WorkBuddy 的接口。
// 认两个特征：/api/v1/auth/status 返回带 authEnabled 的 JSON，
// 或者任何 /api/v1/ 路径返回 AUTH_REQUIRED（说明是它的接口，只是没带令牌）。
async function isAppApi(port) {
  const r = await get(port, '/api/v1/auth/status');
  if (r.code === 200 && r.body.includes('authEnabled')) return true;
  if ((r.code === 401 || r.code === 403) && r.body.includes('AUTH_REQUIRED')) return true;
  return false;
}

// 找接口。返回 'http://127.0.0.1:<port>'，找不到返回 null。
async function discover({ extra = [], log = null } = {}) {
  const info = await workbuddyProcesses();
  // 已知端口排前面，减少探测次数
  const candidates = [...new Set([...extra, ...info.ports])].filter((p) => p >= 1024 && p < 65536);
  if (log) log.debug(`候选端口：${candidates.join(', ')}（WorkBuddy 进程 ${info.pids.join(', ') || '无'}）`);
  for (const port of candidates) {
    // eslint-disable-next-line no-await-in-loop
    if (await isAppApi(port)) {
      // 用 debug 级别：这个方法每分钟都会被调一次（缓存过期），
      // 用 info 会把日志刷满。地址真的变了由调用方在 info 级别说。
      if (log) log.debug(`探测到桌面端接口：127.0.0.1:${port}`);
      return `http://127.0.0.1:${port}`;
    }
  }
  if (log) log.warn('没找到桌面端接口。WorkBuddy 桌面端在跑吗？');
  return null;
}

module.exports = { discover, isAppApi, workbuddyProcesses, get };

// 直接跑的话就把找到的地址打出来，方便排查：
//   node src/appApiLocator.js
if (require.main === module) {
  discover().then((url) => {
    if (url) {
      console.log(url);
      process.exit(0);
    }
    console.log('没找到。确认 WorkBuddy 桌面端在运行。');
    process.exit(1);
  });
}
