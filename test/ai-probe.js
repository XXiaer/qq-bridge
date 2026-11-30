'use strict';
// 单独测 AI 后端能不能出话，不牵扯 QQ。
//
// 跑法：node test/ai-probe.js            用 config.json 里的 ai 配置
//       node test/ai-probe.js --backend cli
//
// 【这是登录之后的第一个要跑的脚本】。
// 如果这里能出答案，说明大脑通了，剩下的只是 QQ 那段。
const path = require('path');
const { createLogger } = require('../src/logger');
const { createBackend } = require('../src/backends');
const { loadConfig } = require('../src/bridge');

const ROOT = path.resolve(__dirname, '..');

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : def;
}

async function main() {
  const cfg = loadConfig(arg('--config', 'config.json'));
  const backend = arg('--backend', cfg.ai.backend);
  cfg.ai.backend = backend;

  const log = createLogger({ level: 'debug' });
  const be = createBackend(cfg.ai, log);
  console.log(`后端：${be.name}`);

  if (be.health) {
    const h = await be.health().catch((e) => ({ ok: false, detail: e.message }));
    console.log(`自检：${h.ok ? '通过' : '不通过'}  ${h.detail || ''}`);
  }

  const session = { sessionId: 'probe-' + Date.now(), firstTurn: true, turns: 1 };
  const evt = { userId: '0', messageType: 'private', groupId: null, nickname: 'probe' };
  const t0 = Date.now();
  try {
    const r = await be.ask({ prompt: '用一句话回答：你是什么？', session, evt });
    console.log(`用时 ${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
    console.log('---- 回答 ----');
    console.log(r.text);
    console.log('--------------');
    process.exit(0);
  } catch (e) {
    console.error(`失败（用时 ${((Date.now() - t0) / 1000).toFixed(1)} 秒）：${e.message}`);
    if (/登录/.test(e.message) || /Authentication/i.test(e.message)) {
      console.error('\n下一步：在终端里直接跑一次 codebuddy，然后执行 /login 登录。');
      console.error('或者给 config.json 的 ai.cli.env 里填上 CODEBUDDY_API_KEY。');
    }
    if (/端口|EADDRINUSE|没回应/.test(e.message)) {
      console.error('\n提示：命令行必须拿到一个空闲的 SERVER__PORT，桥接程序会自动挑。');
      console.error('如果还是卡死，检查有没有别的程序占着 127.0.0.1:8734。');
    }
    process.exit(1);
  }
}

main();
