'use strict';
// 在命令行直接跟它说一句话，看它怎么回。不走 QQ。
//
// 用途：改完人格之后想快速看效果，不用起桥接、不用掏手机。
//
// 跑法：
//   node test/chat-probe.js 蓝色大肥鱼！
//   node test/chat-probe.js 今天好累
//   node test/chat-probe.js --show-raw 你到底是人是AI？     （连 ---MSG--- 标记一起打出来）
//
// 它会把原始回复、拆成的条数、每条内容都打出来。
const path = require('path');
const { createLogger } = require('../src/logger');
const { createBackend } = require('../src/backends');
const { splitReply, loadConfig } = require('../src/bridge');

const ROOT = path.resolve(__dirname, '..');

async function main() {
  const argv = process.argv.slice(2);
  const showRaw = argv.includes('--show-raw');
  const prompt = argv.filter((a) => a !== '--show-raw').join(' ').trim();

  if (!prompt) {
    console.log('用法：node test/chat-probe.js <你要说的话>');
    console.log('例：  node test/chat-probe.js 蓝色大肥鱼！');
    console.log('      node test/chat-probe.js --show-raw 今天好累');
    process.exit(1);
  }

  const cfg = loadConfig('config.json');
  const log = createLogger({ level: 'warn' });
  const backend = createBackend(cfg.ai, log);

  const session = { sessionId: 'chat-' + Date.now(), firstTurn: true, turns: 1, history: [] };
  const evt = { userId: '0', messageType: 'private', groupId: null, nickname: '你' };

  console.log(`你：${prompt}`);
  console.log(`（后端 ${backend.name}，人格 ${backend.personaSource ? backend.personaSource() : '?'}）`);

  const t0 = Date.now();
  const r = await backend.ask({ prompt, session, evt });
  const cost = ((Date.now() - t0) / 1000).toFixed(1);

  const { skip, segments } = splitReply(r.text, cfg.reply || {});

  console.log('');
  if (showRaw) {
    console.log('---- 原始回复 ----');
    console.log(r.text);
    console.log('------------------');
    console.log('');
  }

  if (skip) {
    console.log(`它：${'(这次选择不说话，一个字都不发)'}`);
  } else {
    segments.forEach((s, i) => console.log(`它[${i + 1}/${segments.length}]：${s}`));
  }
  console.log('');
  console.log(`用时 ${cost} 秒　原始长度 ${r.text.length} 字　拆成 ${segments.length} 条`);
  if (!showRaw && r.text.includes((cfg.reply || {}).splitToken || '---MSG---')) {
    console.log('（它用了分条标记。想看原始文本加 --show-raw）');
  }
}

main().catch((e) => {
  console.error('出错了：' + (e?.message || e));
  process.exit(1);
});
