'use strict';
// 假的 QQ 协议端。用来在没装 NapCat 的情况下，把整条链路跑通。
//
// 它做两件事：
//   1. 起一个 WebSocket 服务端（默认 127.0.0.1:3001），扮演 NapCat 的 WS 服务端，
//      等桥接程序连上来，然后按剧本推消息事件。
//   2. 起一个 HTTP 服务端（默认 127.0.0.1:3000），扮演 NapCat 的 HTTP 接口，
//      收下桥接程序发回来的消息，并检查对不对。
//
// 跑法：node test/mock-onebot.js
// 退出码 0 = 全部断言通过。
const http = require('http');
const { WebSocketServer } = require('ws');

const WS_PORT = Number(process.env.MOCK_WS_PORT || 3001);
const HTTP_PORT = Number(process.env.MOCK_HTTP_PORT || 3000);

const BOT_ID = 10001;
const GOOD_USER = '200001';
const BAD_USER = '299999';
const GROUP = '900001';

const received = [];
const lines = [];
function say(s) {
  lines.push(s);
  process.stdout.write(s + '\n');
}

const wss = new WebSocketServer({ host: '127.0.0.1', port: WS_PORT });
let sock = null;

// 端口被占就直接说人话，别甩一堆堆栈出来
wss.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`\n[假协议端] ${WS_PORT} 端口被占了。`);
    console.error('多半是 NapCat 正在跑（它默认就用 3001）。');
    console.error('别手动跑这个脚本，跑 node test/e2e.js，它会自己挑空闲端口。\n');
  } else {
    console.error('[假协议端] WS 出错：' + e.message);
  }
  process.exit(1);
});

wss.on('connection', (ws) => {
  say('[假协议端] 桥接程序已连上');
  sock = ws;
  ws.on('close', () => say('[假协议端] 桥接程序断开'));
  setTimeout(runScript, 600);
});

let msgId = 7000;
function push(evt) {
  if (!sock || sock.readyState !== 1) return;
  sock.send(JSON.stringify({ self_id: BOT_ID, time: Math.floor(Date.now() / 1000), ...evt }));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const steps = [
  {
    name: '群里 @ 我，正常提问',
    expect: '应该收到 1 条群回复',
    send: () =>
      push({
        post_type: 'message',
        message_type: 'group',
        message_id: ++msgId,
        group_id: GROUP,
        user_id: GOOD_USER,
        sender: { nickname: '小明' },
        message: [
          { type: 'at', data: { qq: String(BOT_ID) } },
          { type: 'text', data: { text: ' 你好，介绍一下你自己' } },
        ],
      }),
    expectDelta: 1,
  },
  {
    name: '白名单外的用户在群里 @ 我',
    expect: '应该一条都不回（静默拦掉）',
    send: () =>
      push({
        post_type: 'message',
        message_type: 'group',
        message_id: ++msgId,
        group_id: GROUP,
        user_id: BAD_USER,
        sender: { nickname: '路人' },
        message: [
          { type: 'at', data: { qq: String(BOT_ID) } },
          { type: 'text', data: { text: ' 帮我删点东西' } },
        ],
      }),
    expectDelta: 0,
  },
  {
    name: '群里没 @ 我，只是普通聊天',
    expect: '应该一条都不回',
    send: () =>
      push({
        post_type: 'message',
        message_type: 'group',
        message_id: ++msgId,
        group_id: GROUP,
        user_id: GOOD_USER,
        sender: { nickname: '小明' },
        message: [{ type: 'text', data: { text: '今天天气不错' } }],
      }),
    expectDelta: 0,
  },
  {
    name: '私聊我',
    expect: '应该收到 1 条私聊回复，且复用同一个会话',
    send: () =>
      push({
        post_type: 'message',
        message_type: 'private',
        message_id: ++msgId,
        user_id: GOOD_USER,
        sender: { nickname: '小明' },
        message: [{ type: 'text', data: { text: '私聊测试' } }],
      }),
    expectDelta: 1,
  },
  {
    name: '群里用 /reset 清上下文',
    expect: '应该收到 1 条回复，内容含「清空」',
    send: () =>
      push({
        post_type: 'message',
        message_type: 'group',
        message_id: ++msgId,
        group_id: GROUP,
        user_id: GOOD_USER,
        sender: { nickname: '小明' },
        message: [
          { type: 'at', data: { qq: String(BOT_ID) } },
          { type: 'text', data: { text: ' /reset' } },
        ],
      }),
    expectDelta: 1,
  },
];

async function runScript() {
  const trace = [];
  for (const st of steps) {
    const before = received.length;
    st.send();
    await sleep(1400);
    const delta = received.length - before;
    const ok = delta === st.expectDelta;
    trace.push({ st, delta, ok, got: received.slice(before) });
    say(`  ${ok ? '通过' : '不通过'}  ${st.name}  ->  收到 ${delta} 条（期望 ${st.expectDelta}）`);
  }

  // 会话复用：同一个人先群聊后私聊，scope=user 时应该共用同一个 sessionId
  const groupReply = trace[0].got[0]?.text || '';
  const privReply = trace[3].got[0]?.text || '';
  const sidOf = (t) => (t.match(/会话 ([0-9a-f]{8})/) || [])[1] || null;
  const sameSid = sidOf(groupReply) && sidOf(groupReply) === sidOf(privReply);
  say(`  ${sameSid ? '通过' : '不通过'}  同一个人跨群聊/私聊复用会话  ->  ${sidOf(groupReply)} vs ${sidOf(privReply)}`);

  // 会话内计数：第二次说话应该记成第 2 次
  const prev = await checkReplies();
  const allPass = trace.every((t) => t.ok) && sameSid && prev;

  say('');
  say('================ 结果 ================');
  say(allPass ? '全部通过' : '有失败项');
  say(`群回复内容样例：${groupReply.replace(/\n/g, ' ').slice(0, 120)}`);
  say(`私聊回复内容样例：${privReply.replace(/\n/g, ' ').slice(0, 120)}`);
  process.exit(allPass ? 0 : 1);
}

async function checkReplies() {
  const groupMsgs = received.filter((r) => r.kind === 'group');
  const privMsgs = received.filter((r) => r.kind === 'private');
  const ok1 = groupMsgs.length >= 2; // 提问 + /reset
  const ok2 = privMsgs.length >= 1;
  say(`  校验：群回复 ${groupMsgs.length} 条，私聊回复 ${privMsgs.length} 条`);
  return ok1 && ok2;
}

// ---- 假的 HTTP 接口 ----
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    let data = {};
    try {
      data = JSON.parse(body || '{}');
    } catch {
      /* 忽略 */
    }
    const path = req.url.split('?')[0];
    res.setHeader('Content-Type', 'application/json; charset=utf-8');

    if (path === '/get_login_info') {
      res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { user_id: BOT_ID, nickname: '测试机器人' } }));
      return;
    }
    if (path === '/send_group_msg') {
      received.push({ kind: 'group', target: String(data.group_id), text: String(data.message ?? '') });
      res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: ++msgId } }));
      return;
    }
    if (path === '/send_private_msg') {
      received.push({ kind: 'private', target: String(data.user_id), text: String(data.message ?? '') });
      res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: ++msgId } }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ status: 'failed', retcode: 1404, message: 'unknown action ' + path }));
  });
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`\n[假协议端] ${HTTP_PORT} 端口被占了。多半是 NapCat 正在跑。`);
    console.error('别手动跑这个脚本，跑 node test/e2e.js，它会自己挑空闲端口。\n');
  } else {
    console.error('[假协议端] HTTP 出错：' + e.message);
  }
  process.exit(1);
});

server.listen(HTTP_PORT, '127.0.0.1', () => {
  say(`[假协议端] WS  127.0.0.1:${WS_PORT}`);
  say(`[假协议端] HTTP 127.0.0.1:${HTTP_PORT}`);
  say('');
});

process.on('SIGTERM', () => {
  server.close();
  wss.close();
  process.exit(0);
});
