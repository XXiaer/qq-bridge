'use strict';
// 「一次回复拆成几条」的单测。不联网、不起进程。
//
// 为什么要单独测：这段逻辑错了表现很隐蔽。
// 要么该分条的粘成一条（人设崩了），要么把 ---MSG--- 这个标记本身发出去（直接出戏）。
//
// 跑法：node test/reply-shape.test.js
const assert = require('assert');
const { splitReply } = require('../src/bridge');

const CFG = { splitToken: '---MSG---', skipToken: '---SKIP---', maxSegments: 4 };

const cases = [
  {
    name: '普通一句 —— 就一条',
    run: () => splitReply('好饿', CFG),
    check: (r) => {
      assert.strictEqual(r.skip, false);
      assert.deepStrictEqual(r.segments, ['好饿']);
    },
  },
  {
    name: '用 ---MSG--- 分条 —— 拆成两条',
    run: () => splitReply('好饿\n---MSG---\n大白饭呢', CFG),
    check: (r) => {
      assert.strictEqual(r.skip, false);
      assert.deepStrictEqual(r.segments, ['好饿', '大白饭呢']);
    },
  },
  {
    name: '分条用空格假装 —— 拆不开，还是一条',
    run: () => splitReply('好饿 大白饭呢', CFG),
    check: (r) => assert.deepStrictEqual(r.segments, ['好饿 大白饭呢']),
  },
  {
    name: '整条就是 ---SKIP--- —— 一个字都不发',
    run: () => splitReply('---SKIP---', CFG),
    check: (r) => {
      assert.strictEqual(r.skip, true);
      assert.deepStrictEqual(r.segments, []);
    },
  },
  {
    name: 'SKIP 前后有空白 —— 也算 skip',
    run: () => splitReply('  \n---SKIP---\n  ', CFG),
    check: (r) => assert.strictEqual(r.skip, true),
  },
  {
    name: 'SKIP 混在正文里 —— 不算 skip，要原样发',
    run: () => splitReply('我才不说 ---SKIP--- 呢', CFG),
    check: (r) => {
      assert.strictEqual(r.skip, false);
      assert.ok(r.segments[0].includes('我才不说'));
    },
  },
  {
    name: '分条超过上限 —— 截到 4 条',
    run: () => splitReply('a\n---MSG---\nb\n---MSG---\nc\n---MSG---\nd\n---MSG---\ne', CFG),
    check: (r) => assert.strictEqual(r.segments.length, 4),
  },
  {
    name: '连着两个分隔符 —— 空的那些丢掉',
    run: () => splitReply('a\n---MSG---\n\n---MSG---\nb', CFG),
    check: (r) => assert.deepStrictEqual(r.segments, ['a', 'b']),
  },
  {
    name: '全是空白 —— 什么都不发',
    run: () => splitReply('   \n  ', CFG),
    check: (r) => assert.deepStrictEqual(r.segments, []),
  },
  {
    name: '分成 3 条都保留',
    run: () => splitReply('？\n---MSG---\n你再说一遍试试\n---MSG---\n才不是大肥鱼', CFG),
    check: (r) => assert.strictEqual(r.segments.length, 3),
  },
];

let pass = 0;
let fail = 0;
console.log('=== 回复拆分单测 ===\n');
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
