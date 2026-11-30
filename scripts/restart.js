'use strict';
// 干净重启桥接：先把旧的那个杀掉，再起一个新的。
//
// 【为什么要专门写一个】
// 桥接在正向模式下不监听端口，所以「端口被占用」这种信号是没有的。
// 结果就是：你以为重启了，其实旧进程还在跑 —— 两个桥接同时连着协议端，
// 同一条消息被回两遍；或者旧的那条连接已经哑了，新消息全被它吃掉不回。
//
// 这个脚本靠 logs/bridge.pid 找到旧进程，先杀干净再起新的。
//
// 跑法：双击 restart.bat
//       node scripts/restart.js
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PID_FILE = path.join(ROOT, 'logs', 'bridge.pid');

function killOld() {
  let pid = 0;
  try {
    pid = Number(fs.readFileSync(PID_FILE, 'utf8').trim());
  } catch {
    /* 没有 pid 文件，说明没在跑 */
  }
  if (!pid || pid === process.pid) return false;
  try {
    // 先确认这个 pid 还活着
    process.kill(pid, 0);
  } catch {
    console.log(`记录里的进程 ${pid} 已经不在跑了，跳过。`);
    return false;
  }
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/PID', String(pid), '/F'], { stdio: 'ignore' });
    } else {
      process.kill(pid, 'SIGTERM');
    }
    console.log(`已杀掉旧桥接（pid=${pid}）。`);
    return true;
  } catch (e) {
    console.log(`杀 pid=${pid} 失败：${e.message}`);
    return false;
  }
}

// 杀掉占着单例端口的进程。
//
// 为什么不能只靠 bridge.pid：万一之前起过好几个（或者 pid 文件被覆盖了），
// 光杀一个剩下的还在跑，你又变成「两个桥接」了。
// 桥接会用「占一个本地端口」当单例锁，所以端口被谁占着，谁就是多余的桥接。
function killPortHolder(port) {
  if (!port) return false;
  let out = '';
  try {
    out = execFileSync('netstat', ['-ano'], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  } catch {
    return false;
  }
  const pids = new Set();
  for (const line of out.split(/\r?\n/)) {
    if (!line.includes(`:${port}`)) continue;
    if (!/LISTENING/i.test(line)) continue;
    const cols = line.trim().split(/\s+/);
    const pid = Number(cols[cols.length - 1]);
    if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) pids.add(pid);
  }
  let killed = false;
  for (const pid of pids) {
    try {
      if (process.platform === 'win32') {
        execFileSync('taskkill', ['/PID', String(pid), '/F'], { stdio: 'ignore' });
      } else {
        process.kill(pid, 'SIGTERM');
      }
      console.log(`已杀掉占着单例端口 ${port} 的进程（pid=${pid}）。`);
      killed = true;
    } catch (e) {
      console.log(`杀 pid=${pid} 失败：${e.message}`);
    }
  }
  return killed;
}

async function main() {
  console.log('');
  console.log('==============================================');
  console.log(' 干净重启 qq-bridge');
  console.log('==============================================');
  console.log('');

  let singletonPort = 0;
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
    singletonPort = Number(cfg.app?.singletonPort ?? 3010);
  } catch {
    /* 配置读不到就不查端口了 */
  }

  const a = killOld();
  const b = killPortHolder(singletonPort);
  if (a || b) {
    // 等一会儿，让它把 WebSocket 连接放掉。
    // 不等的话，新进程连上去时旧连接可能还在协议端那边挂着，又变成「哑连接」。
    console.log('等 3 秒，让旧连接彻底断开…');
    await new Promise((r) => setTimeout(r, 3000));
  } else {
    console.log('没有找到在跑的旧桥接，直接起新的。');
  }

  console.log('正在启动新的桥接…');
  console.log('（下面就是它的输出。要停就按 Ctrl+C）');
  console.log('');

  const child = spawn(process.execPath, [path.join(ROOT, 'src', 'bridge.js')], {
    cwd: ROOT,
    stdio: 'inherit',
  });

  child.on('exit', (code, sig) => {
    console.log('');
    console.log(`桥接已退出（code=${code}${sig ? ', signal=' + sig : ''}）。`);
    try {
      fs.unlinkSync(PID_FILE);
    } catch {
      /* 忽略 */
    }
    process.exit(code ?? 0);
  });
}

main();
