'use strict';
// 测「多轮上下文」到底接上没有。
//
// 为什么需要单独测：桌面端那个 /api/v1/llm/completions 接口是一次性的，
// 服务端根本不记上下文。上下文是桥接程序自己攒进 prompt 里的。
// 这个环节最容易出问题 —— 表现是「它每一句都当新话题」，但表面上看起来正常。
//
// 跑法：node test/memory-probe.js
// 退出码 0 = 多轮通了。
const fs = require('fs');
const path = require('path');
const { createLogger } = require('../src/logger');
const { createBackend } = require('../src/backends');
const { SessionStore } = require('../src/sessionStore');
const { loadConfig } = require('../src/bridge');

const ROOT = path.resolve(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const cfg = loadConfig('config.json');
  const log = createLogger({ level: 'warn' });
  const backend = createBackend(cfg.ai, log);

  // 用一个临时映射表，别污染正式的 data/sessions.json
  const tmp = path.join(ROOT, 'test', '.tmp.sessions.json');
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, sessions: {} }), 'utf8');
  const sessions = new SessionStore({ file: tmp, scope: 'user' });

  const evt = { userId: '999001', messageType: 'private', groupId: null, nickname: '记忆测试' };

  async function round(prompt) {
    const session = sessions.acquire(evt);
    const t0 = Date.now();
    const r = await backend.ask({ prompt, session, evt });
    const cost = ((Date.now() - t0) / 1000).toFixed(1);
    sessions.pushTurn(session.key, 'user', prompt);
    sessions.pushTurn(session.key, 'assistant', r.text);
    console.log(`\n问（${cost}s）：${prompt}`);
    console.log(`答：${r.text.replace(/\n/g, ' ').slice(0, 200)}`);
    return r.text;
  }

  console.log('后端：' + backend.name);
  const secret = '青椒炒蛋';

  await round(`记住一个词：${secret}。只回「记住了」三个字。`);
  await sleep(300);
  const a2 = await round('我上一句让你记的词是什么？只回那个词。');

  const ok = a2.includes(secret);
  console.log('\n================================');
  console.log(ok ? `通过：它记得「${secret}」` : `不通过：它没记住，回答里没有「${secret}」`);
  console.log(ok ? '' : '说明多轮上下文没接上。检查 appapi 后端的 composePrompt 和 history。');
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error('测试自己出错了：' + (e?.stack || e));
  process.exit(2);
});
