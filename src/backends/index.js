'use strict';
// AI 后端：把「一句话」变成「一段回答」。
//
// 这里做成可插拔，是因为接 QQ 这一步和「用哪个大脑」是两件事。
// 四个后端：
//   appapi —— 调桌面端自己的本地接口（**默认，推荐**，2 秒出话，不用登录）
//   cli    —— 起一个 WorkBuddy 命令行进程（慢，而且要先登录，备选）
//   http   —— 把消息 POST 给任意一个 HTTP 接口，读回 text（万能兜底）
//   mock   —— 不回真答案，只回一句固定的话，专门用来测桥接通不通
const { createAppApiBackend } = require('./appapi');
const { createCliBackend } = require('./cli');
const { createHttpBackend } = require('./http');
const { createMockBackend } = require('./mock');

function createBackend(aiCfg, log) {
  const name = (aiCfg.backend || 'appapi').toLowerCase();
  if (name === 'appapi') return createAppApiBackend(aiCfg.appapi || {}, log);
  if (name === 'cli') return createCliBackend(aiCfg.cli || {}, log);
  if (name === 'http') return createHttpBackend(aiCfg.http || {}, log);
  if (name === 'mock') return createMockBackend(aiCfg.mock || {}, log);
  throw new Error(`不认识的 AI 后端：${name}（可选 appapi / cli / http / mock）`);
}

module.exports = { createBackend };
