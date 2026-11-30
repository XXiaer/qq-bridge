'use strict';
// 白名单/触发逻辑的单测。不联网、不起进程，跑完立刻出结果。
//
// 为什么要专门测这段：它是桥接的安全边界。
// 判错的后果不是「答非所问」，而是「不该理的人把它使唤了」。
//
// 跑法：node test/decision.test.js
const assert = require('assert');
const { decide } = require('../src/bridge');

function cfgWith(access, trigger) {
  return {
    access: { requireWhitelist: true, ...access },
    trigger: { groupRequireAt: true, prefixes: ['/ask', '/ai'], privateAlwaysOn: true, ...trigger },
  };
}

function groupEvt({ at = true, text = '你好', groupId = '900001', userId = '200001' } = {}) {
  return {
    messageType: 'group',
    messageId: 1,
    groupId,
    userId,
    nickname: '小明',
    text,
    atSelf: at,
  };
}

function privateEvt({ text = '你好', userId = '200001' } = {}) {
  return { messageType: 'private', messageId: 2, groupId: null, userId, nickname: '小明', text, atSelf: false };
}

const cases = [
  {
    name: '白名单空着 -> 谁都不理',
    run: () => decide(privateEvt(), cfgWith({ allowUsers: [], allowGroups: [] }), { noWhitelist: true }),
    check: (d) => {
      assert.strictEqual(d.hit, false);
      assert.ok(d.deny, '应该给出拦截原因');
    },
  },
  {
    name: '只想私聊：群聊关掉 -> 群里 @ 也不理',
    run: () =>
      decide(
        groupEvt({ at: true }),
        cfgWith({ allowUsers: ['200001'], allowGroups: ['900001'], enableGroups: false }),
        { noWhitelist: false }
      ),
    check: (d) => {
      assert.strictEqual(d.hit, false);
      assert.match(d.deny, /群聊已经关掉/);
    },
  },
  {
    name: '只想私聊：私聊正常理',
    run: () =>
      decide(
        privateEvt({ text: '在吗' }),
        cfgWith({ allowUsers: ['200001'], allowGroups: [], enableGroups: false }),
        { noWhitelist: false }
      ),
    check: (d) => {
      assert.strictEqual(d.hit, true);
      assert.strictEqual(d.prompt, '在吗');
      assert.strictEqual(d.deny, null);
    },
  },
  {
    name: '私聊：不在白名单 -> 拦下',
    run: () =>
      decide(
        privateEvt({ userId: '999999' }),
        cfgWith({ allowUsers: ['200001'], allowGroups: [] }),
        { noWhitelist: false }
      ),
    check: (d) => {
      assert.strictEqual(d.hit, false);
      assert.match(d.deny, /allowUsers/);
    },
  },
  {
    name: '私聊整个关掉 -> 静默（不给拦截日志）',
    run: () =>
      decide(
        privateEvt(),
        cfgWith({ allowUsers: ['200001'], allowGroups: [], allowPrivate: false }),
        { noWhitelist: false }
      ),
    check: (d) => {
      assert.strictEqual(d.hit, false);
      assert.strictEqual(d.deny, null, '静默模式不应该产生拦截日志');
    },
  },
  {
    name: '群里 @ 我 + 群在白名单 -> 理，且剥掉 @ 后的文字',
    run: () =>
      decide(
        groupEvt({ at: true, text: '  帮我看下这个' }),
        cfgWith({ allowUsers: ['200001'], allowGroups: ['900001'] }),
        { noWhitelist: false }
      ),
    check: (d) => {
      assert.strictEqual(d.hit, true);
      assert.strictEqual(d.prompt, '帮我看下这个');
    },
  },
  {
    name: '群里 @ 我但群不在白名单 -> 拦下',
    run: () =>
      decide(
        groupEvt({ at: true, groupId: '888888' }),
        cfgWith({ allowUsers: ['200001'], allowGroups: ['900001'] }),
        { noWhitelist: false }
      ),
    check: (d) => {
      assert.strictEqual(d.hit, false);
      assert.match(d.deny, /allowGroups/);
    },
  },
  {
    name: '群里没 @ 我 -> 不理，但不算拦截',
    run: () =>
      decide(
        groupEvt({ at: false, text: '今天天气不错' }),
        cfgWith({ allowUsers: ['200001'], allowGroups: ['900001'] }),
        { noWhitelist: false }
      ),
    check: (d) => {
      assert.strictEqual(d.hit, false);
      assert.strictEqual(d.deny, null, '这种情况不该刷拦截日志');
    },
  },
  {
    name: '群聊前缀 /ask 也能触发，且前缀被剥掉',
    run: () =>
      decide(
        groupEvt({ at: false, text: '/ask 今天几号' }),
        cfgWith({ allowUsers: ['200001'], allowGroups: ['900001'] }),
        { noWhitelist: false }
      ),
    check: (d) => {
      assert.strictEqual(d.hit, true);
      assert.strictEqual(d.prompt, '今天几号');
    },
  },
  {
    name: '群聊白名单用户列表非空时，别人在群里 @ 也不算数',
    run: () =>
      decide(
        groupEvt({ at: true, userId: '999999' }),
        cfgWith({ allowUsers: ['200001'], allowGroups: ['900001'] }),
        { noWhitelist: false }
      ),
    check: (d) => {
      assert.strictEqual(d.hit, false);
      assert.match(d.deny, /allowUsers/);
    },
  },
  {
    name: 'groupAlwaysReply 打开时，群里不 @ 也理',
    run: () =>
      decide(
        groupEvt({ at: false, text: '随便聊聊' }),
        cfgWith({ allowUsers: ['200001'], allowGroups: ['900001'] }, { groupAlwaysReply: true }),
        { noWhitelist: false }
      ),
    check: (d) => assert.strictEqual(d.hit, true),
  },
];

let pass = 0;
let fail = 0;
console.log('=== 判定逻辑单测 ===\n');
for (const c of cases) {
  try {
    c.check(c.run());
    console.log('  通过  ' + c.name);
    pass += 1;
  } catch (e) {
    console.log('  不通过 ' + c.name);
    console.log('        ' + e.message);
    fail += 1;
  }
}
console.log('');
console.log('================================');
console.log(`通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail === 0 ? 0 : 1);
