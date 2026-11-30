'use strict';
// 白名单读写 + 管理员判断的单测。不联网。
//
// 为什么要测：这段逻辑会**改用户的 config.json**。
// 改坏了整个桥接都起不来，比答错一句话严重得多。
//
// 跑法：node test/access-list.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { isOwner, addUser, removeUser, read } = require('../src/accessList');

const TMP = path.join(__dirname, '.tmp.access.json');

function freshConfig() {
  fs.writeFileSync(
    TMP,
    JSON.stringify(
      {
        access: {
          requireWhitelist: true,
          allowUsers: ['10001'],
          allowGroups: [],
          owners: ['10001'],
        },
      },
      null,
      2
    ),
    'utf8'
  );
}

const cases = [
  {
    name: '加一个合法 QQ 号',
    run: () => {
      freshConfig();
      return addUser(TMP, '20002');
    },
    check: (r) => {
      assert.strictEqual(r.ok, true);
      assert.deepStrictEqual(r.users, ['10001', '20002']);
    },
  },
  {
    name: '加重复的号 —— 拒绝，且名单不变',
    run: () => {
      freshConfig();
      return addUser(TMP, '10001');
    },
    check: (r) => {
      assert.strictEqual(r.ok, false);
      assert.match(r.reason, /已经在名单里/);
      assert.deepStrictEqual(r.users, ['10001']);
    },
  },
  {
    name: '加一个乱填的号 —— 拒绝',
    run: () => {
      freshConfig();
      return addUser(TMP, 'abc');
    },
    check: (r) => {
      assert.strictEqual(r.ok, false);
      assert.match(r.reason, /数字/);
    },
  },
  {
    name: '号太短 —— 拒绝',
    run: () => {
      freshConfig();
      return addUser(TMP, '123');
    },
    check: (r) => assert.strictEqual(r.ok, false),
  },
  {
    name: '移出一个存在的号',
    run: () => {
      freshConfig();
      addUser(TMP, '20002');
      return removeUser(TMP, '20002');
    },
    check: (r) => {
      assert.strictEqual(r.ok, true);
      assert.deepStrictEqual(r.users, ['10001']);
    },
  },
  {
    name: '移出一个不存在的号 —— 拒绝',
    run: () => {
      freshConfig();
      return removeUser(TMP, '99999');
    },
    check: (r) => assert.strictEqual(r.ok, false),
  },
  {
    name: '改动真的落盘了',
    run: () => {
      freshConfig();
      addUser(TMP, '30003');
      return read(TMP);
    },
    check: (r) => assert.deepStrictEqual(r.users, ['10001', '30003']),
  },
  {
    name: '数字型的号也能加（config 里写成数字不该出错）',
    run: () => {
      freshConfig();
      return addUser(TMP, 40004);
    },
    check: (r) => {
      assert.strictEqual(r.ok, true);
      assert.ok(r.users.includes('40004'));
    },
  },
  {
    name: '管理员判断：在 owners 里 -> true',
    run: () => {
      freshConfig();
      return isOwner(TMP, '10001');
    },
    check: (r) => assert.strictEqual(r, true),
  },
  {
    name: '管理员判断：不在 owners 里 -> false',
    run: () => {
      freshConfig();
      return isOwner(TMP, '20002');
    },
    check: (r) => assert.strictEqual(r, false),
  },
  {
    name: '【fail-closed】owners 没配 -> 谁都不是管理员',
    run: () => {
      fs.writeFileSync(TMP, JSON.stringify({ access: { allowUsers: ['10001'] } }, null, 2), 'utf8');
      return isOwner(TMP, '10001');
    },
    check: (r) => assert.strictEqual(r, false, 'owners 空着的时候必须谁都不能管，否则任何白名单用户都能加人'),
  },
  {
    name: '【fail-closed】配置读不出来 -> 谁都不是管理员',
    run: () => isOwner(path.join(__dirname, '不存在的文件.json'), '10001'),
    check: (r) => assert.strictEqual(r, false),
  },
];

let pass = 0;
let fail = 0;
console.log('=== 白名单读写单测 ===\n');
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
// 收拾现场：截断，不用删除（这个工作区有文件保护会拦删除）
try {
  fs.writeFileSync(TMP, '', 'utf8');
} catch {
  /* 忽略 */
}
console.log('');
console.log('================================');
console.log(`通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail === 0 ? 0 : 1);
