'use strict';
// 假后端：不调任何模型，只把收到的东西回显出来。
// 用途：验证「QQ 那一段」通不通，跟模型没关系的时候用它，省时省钱。
function createMockBackend(cfg, log) {
  let n = 0;
  return {
    name: 'mock',
    async ask({ prompt, session, evt }) {
      n += 1;
      await new Promise((r) => setTimeout(r, cfg.delayMs ?? 50));
      const who = evt.messageType === 'group' ? `群 ${evt.groupId}` : '私聊';
      const text =
        `[假回答 #${n}] 收到你在${who}说的话：「${prompt}」` +
        `（会话 ${session.sessionId.slice(0, 8)}，第 ${session.turns} 次）`;
      return { text, meta: { backend: 'mock' } };
    },
  };
}

module.exports = { createMockBackend };
