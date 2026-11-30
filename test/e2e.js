'use strict';
// 端到端联调：假协议端 + 桥接程序，一条命令跑完整条链路。
//
// 跑法：node test/e2e.js
// 做的事：挑两个空闲端口 -> 起假协议端 -> 起桥接程序（AI 后端换成 mock）-> 等断言做完 -> 收拾现场
//
// 为什么要挑空闲端口，而不是写死 3000/3001：
// 你真正跑起来的时候，NapCat 会占着 3000 和 3001。
// 写死端口会导致「装了 NapCat 之后自测反而跑不过」这种蠢事。
const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(ROOT, 'test', '.tmp.config.json');
const NODE = process.execPath;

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

async function main() {
  // 两个不冲突的空闲端口：一个给假协议端的 WS，一个给它的 HTTP
  const httpPort = await freePort();
  let wsPort = await freePort();
  while (wsPort === httpPort) wsPort = await freePort();

  const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  base.ai.backend = 'mock';
  base.ai.mock = { delayMs: 20 };
  base.access = {
    requireWhitelist: true,
    allowUsers: ['200001'],
    allowGroups: ['900001'],
    allowPrivate: true,
    logBlocked: true,
  };
  base.app = { singletonPort: 0 }; // 测试要跟自己并行跑，关掉单例锁
  base.log = { file: 'logs/e2e.log', level: 'debug', pidFile: 'logs/e2e.pid' };
  base.onebot = {
    mode: 'forward',
    wsUrl: `ws://127.0.0.1:${wsPort}`,
    httpUrl: `http://127.0.0.1:${httpPort}`,
    reversePort: wsPort,
    accessToken: '',
  };
  fs.writeFileSync(TMP, JSON.stringify(base, null, 2), 'utf8');

  console.log('=== 起假协议端 ===');
  console.log(`    WS   ${wsPort}`);
  console.log(`    HTTP ${httpPort}\n`);

  const mock = spawn(NODE, [path.join(ROOT, 'test', 'mock-onebot.js')], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, MOCK_WS_PORT: String(wsPort), MOCK_HTTP_PORT: String(httpPort) },
  });

  let bridge = null;
  let mockDone = false;

  mock.stdout.setEncoding('utf8');
  mock.stderr.setEncoding('utf8');
  mock.stdout.on('data', (c) => process.stdout.write(c));
  mock.stderr.on('data', (c) => process.stderr.write(c));

  // 假协议端先起来，再起桥接（桥接有重连，晚点起也没事）
  setTimeout(() => {
    console.log('=== 起桥接程序（后端=mock）===\n');
    bridge = spawn(NODE, [path.join(ROOT, 'src', 'bridge.js'), '--config', TMP], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    bridge.stdout.setEncoding('utf8');
    bridge.stderr.setEncoding('utf8');
    bridge.stdout.on('data', (c) => process.stdout.write('[bridge] ' + c));
    bridge.stderr.on('data', (c) => process.stderr.write('[bridge] ' + c));
    bridge.on('error', (e) => console.error('桥接程序起不来：', e.message));
  }, 500);

  mock.on('exit', (code) => {
    mockDone = true;
    setTimeout(() => {
      if (bridge) bridge.kill();
      console.log(`\n=== 联调结束，退出码 ${code} ===`);
      process.exit(code ?? 1);
    }, 300);
  });

  // 兜底：60 秒还没结束就别等了
  setTimeout(() => {
    if (!mockDone) {
      console.error('\n超时了：假协议端没有在 60 秒内跑完');
      if (bridge) bridge.kill();
      mock.kill();
      process.exit(1);
    }
  }, 60000);
}

main().catch((e) => {
  console.error('联调脚本自己出错了：' + (e?.stack || e));
  process.exit(2);
});
