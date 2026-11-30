'use strict';
// 一键启动。
//
// 【为什么所有东西都在这个 js 里，而不是写在 .bat 里】
// 踩过：把中文写进 .bat，cmd 会按 GBK 去读 UTF-8 文件，中文变乱码不说，
// 连引号都被吃掉，整个脚本解析崩掉（报一堆「不是内部或外部命令」）。
// 所以 .bat 只留三行空壳，所有逻辑和中文都在这里。node 写 UTF-8 是稳的。
//
// 流程：
//   1. 探测协议端在不在
//        在       → 跳过
//        没登录   → 等它登录
//        没起来   → 拉起 NapCat（新窗口，会弹 UAC）
//   2. 干净重启桥接（先把旧的杀掉）
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const NODE = process.execPath;

function loadCfg() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  } catch (e) {
    console.log('读不了 config.json：' + e.message);
    process.exit(1);
  }
}

// 跑 napcat.js 的子命令。
//
// 【为什么不用 spawnSync】
// 踩过：spawnSync 在某些环境下会直接抛 `EBUSY`，status 变成 null。
// 而 null 既不是 0 也不是 3，于是被误判成「协议端没在跑」，
// 结果又去拉了一次 NapCat —— 多起一个 QQ 实例，很糟糕。
// 换成异步 spawn 就不会有这个问题，顺便也不阻塞。
function napcat(args) {
  return new Promise((resolve) => {
    const child = spawn(NODE, [path.join(ROOT, 'scripts', 'napcat.js'), ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (err += c));
    child.on('error', (e) => resolve({ code: null, out: '', error: e }));
    child.on('close', (code) => resolve({ code, out: out.trim(), error: null }));
  });
}

// 开一个新窗口去跑 NapCat 的启动脚本。
// 必须新窗口：NapCat 要提权（UAC），而且没扫码登录过的话二维码是打在那个窗口里的，
// 藏起来你就没法扫了。
function launchNapcat(dir, launcher, extraArgs) {
  const cmdline = `start "NapCat" /D "${dir}" cmd /k ${launcher}${extraArgs ? ' ' + extraArgs : ''}`;
  const child = spawn(cmdline, { shell: true, detached: true, stdio: 'ignore', windowsHide: false });
  child.unref();
}

function sanityCheck(cfg) {
  const allowUsers = cfg.access?.allowUsers || [];
  const allowGroups = cfg.access?.allowGroups || [];
  const need = cfg.access?.requireWhitelist !== false;
  if (need && !allowUsers.length && !allowGroups.length) {
    console.log('  ⚠ 白名单是空的，它一个人都不会理。');
    console.log('    把你的 QQ 号填进 config.json 的 access.allowUsers。');
    console.log('');
  }
  if (!cfg.ai?.appapi?.accessToken) {
    console.log('  ⚠ 没配桌面端接口令牌，它答不了话。');
    console.log('    跑一次 node scripts/find-token.js 就行。');
    console.log('');
  }
}

// 顺手验一下「大脑」。
// 为什么要在这里验：桌面端接口的令牌会随桌面端重启而变，变了就 401。
// 早点在这里发现，比用户发了消息半天没反应、再来问「怎么不回我」要好。
async function checkBrain(cfg) {
  try {
    const { createBackend } = require('../src/backends');
    const { createLogger } = require('../src/logger');
    const backend = createBackend(cfg.ai, createLogger({ level: 'error' }));
    if (backend.name !== 'appapi') return;
    const h = await backend.health();
    if (!h.ok) {
      console.log('  ⚠ 大脑连不上：' + String(h.detail).replace(/\n/g, '\n    '));
      console.log('    桌面端重启后令牌会变，双击 find-token.bat 重新抓一次就好。');
      console.log('');
    } else {
      console.log('  大脑正常：' + h.detail);
      console.log('');
    }
  } catch (e) {
    console.log('  ⚠ 大脑体检没做成：' + e.message);
    console.log('');
  }
}

async function main() {
  const cfg = loadCfg();
  const nap = cfg.napcat || {};

  console.log('');
  console.log('==================================================');
  console.log('  qq-bridge  一键启动');
  console.log('==================================================');
  console.log('');
  sanityCheck(cfg);
  await checkBrain(cfg);

  // ---------- 1) 协议端 ----------
  const p = await napcat(['probe']);

  if (p.error) {
    // 探测本身失败，就绝不动手。
    // 宁可什么都不做，也不能因为「探测不出来」就去拉第二个 NapCat ——
    // 那会多起一个 QQ 实例，比不启动更糟。
    console.log('[1/2] 探测协议端失败：' + p.error.message);
    console.log('      为了不误启动第二个 NapCat，这次不去碰它。');
    console.log('      桥接照样会启动，协议端是好的它会自己连上去（有重连和看门狗）。');
  } else if (p.code === 0) {
    console.log('[1/2] 协议端已经在跑了，跳过启动。');
  } else if (p.code === 3) {
    console.log('[1/2] 协议端在跑，但那个小号还没登录。');
    console.log('      请到标题为 NapCat 的窗口里扫码，或打开 http://127.0.0.1:6099/webui');
    await napcat(['wait', '300']);
  } else if (!nap.dir) {
    console.log('[1/2] 协议端没在跑，而且 config.json 里没写 napcat.dir。');
    console.log('      请手动启动 NapCat，或者把它的目录填进 config.json 的 napcat.dir。');
    console.log('      桥接照样会启动，协议端好了它会自己连上去。');
  } else if (!fs.existsSync(nap.dir)) {
    console.log(`[1/2] 协议端没在跑，但 napcat.dir 指的目录不存在：${nap.dir}`);
    console.log('      请改 config.json，或者手动启动 NapCat。');
  } else {
    const launcher = nap.launcher || 'launcher-win10.bat';
    const args = (await napcat(['get', 'args'])).out;
    console.log('[1/2] 协议端没在跑，正在把它拉起来...');
    console.log('      会弹一个 UAC 提权窗口，请点"是"。');
    console.log('      起来之后会另开一个标题为 NapCat 的窗口，那个不要关。');
    if (args) console.log(`      免扫码快速登录：${args}`);
    console.log('');
    launchNapcat(nap.dir, launcher, args);
    await napcat(['wait', '240']);
  }

  // ---------- 2) 桥接 ----------
  console.log('');
  console.log('[2/2] 启动桥接（会先把旧的那个干净杀掉）...');
  console.log('');

  const child = spawn(NODE, [path.join(ROOT, 'scripts', 'restart.js')], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  child.on('exit', (code) => {
    console.log('');
    console.log(`桥接已经退出了（code=${code}）。`);
    console.log('想重新启动，再双击一次 start-all.bat 就行。');
    process.exit(code ?? 0);
  });
}

main();
