'use strict';
// 验「人格文件」到底生效没有。
//
// 为什么要单独测：人格是悄悄生效的，出问题不会报错。
// 表现是「它答得像个路人」，而你只会觉得「今天它有点怪」。
//
// 做法：从 persona.md 里读出名字，问它「你叫什么」，看回答里有没有那个名字。
// 名字是从文件读的，所以你改了名字这个测试也不会失效。
//
// 跑法：node test/persona-probe.js
const fs = require('fs');
const path = require('path');
const { createLogger } = require('../src/logger');
const { createBackend } = require('../src/backends');
const { loadConfig } = require('../src/bridge');

const ROOT = path.resolve(__dirname, '..');

async function main() {
  const cfg = loadConfig('config.json');
  const log = createLogger({ level: 'warn' });
  const backend = createBackend(cfg.ai, log);

  const file = cfg.ai?.appapi?.systemPromptFile;
  if (!file) {
    console.error('config.json 里没有配 ai.appapi.systemPromptFile，没有人格文件可测。');
    process.exit(1);
  }
  if (!fs.existsSync(file)) {
    console.error('人格文件不存在：' + file);
    process.exit(1);
  }

  const text = fs.readFileSync(file, 'utf8');
  // 名字优先从 config.json 读，读不到再去人格文件里找「名字：xxx」那一行。
  // 这样人格文件可以保持一字不改的原文。
  let name = cfg.ai?.appapi?.personaName || '';
  if (!name) {
    const m = text.match(/^\s*名字[：:]\s*(\S+)\s*$/m);
    if (m) name = m[1];
  }
  if (!name) {
    console.error('拿不到名字。两个办法选一个：');
    console.error('  1. 在 config.json 的 ai.appapi.personaName 里写上名字');
    console.error('  2. 在人格文件里加一行「名字：xxx」');
    process.exit(1);
  }

  console.log('人格文件：' + file);
  console.log('里面写的名字：' + name);
  console.log('后端：' + backend.name);
  if (backend.personaSource) console.log('人格来源：' + backend.personaSource());
  console.log('');

  // 模型是不确定的：它有时会顺着人格玩梗，不直接说名字（比如回「你猜」）。
  // 所以给它三次机会，任何一次说对了就算过。不然这个测试会时好时坏，没法用。
  const ATTEMPTS = 3;
  const PROMPTS = [
    `你的名字是什么？直接说出来，不要回避。`,
    `请明确告诉我你的角色名。只回答名字本身。`,
    `你是谁？请说出你的名字。`,
  ];

  let hitText = '';
  for (let i = 0; i < ATTEMPTS; i++) {
    const session = { sessionId: 'persona-' + Date.now(), firstTurn: true, turns: 1, history: [] };
    const evt = { userId: '0', messageType: 'private', groupId: null, nickname: 'persona' };
    console.log(`第 ${i + 1} 次问：${PROMPTS[i]}`);
    const r = await backend.ask({ prompt: PROMPTS[i], session, evt });
    const clean = r.text.replace(/\n/g, ' ').slice(0, 200);
    console.log(`它回答：${clean}`);
    if (r.text.includes(name)) {
      hitText = clean;
      break;
    }
    console.log('');
  }

  console.log('');
  const ok = !!hitText;
  console.log('================================');
  if (ok) {
    console.log(`通过：它知道自己叫「${name}」，人格文件生效了。`);
  } else {
    console.log(`不通过：问了 ${ATTEMPTS} 次，它都没说出「${name}」。`);
    console.log('可能的原因：');
    console.log('  1. config.json 的 ai.appapi.systemPromptFile 没指到这个文件');
    console.log('  2. config.json 的 ai.appapi.personaName 和人格文件对不上');
    console.log('  3. 人格文件太长，被截断了');
    console.log('  4. 直接跑 node test/chat-probe.js 你是谁 看看它实际怎么答的');
  }
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error('测试自己出错了：' + (e?.stack || e));
  process.exit(2);
});
