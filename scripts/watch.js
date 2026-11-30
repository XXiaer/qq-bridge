'use strict';
// 原始事件监听器。直接把协议端推过来的每一条报文原样打出来。
//
// 【什么时候用】
// 「我发消息它不回」的时候用这个。它回答一个问题：
//     协议端到底有没有把消息推过来？
// 推了 → 问题在桥接这边（白名单、判定逻辑）
// 没推 → 问题在 QQ / 协议端那边，桥接写得再对也没用
//
// 跑法：node scripts/watch.js            一直看，Ctrl+C 停
//       node scripts/watch.js 45         看 45 秒后自己退出
//
// 跑起来之后，用你的号发一条消息，看屏幕上有没有冒出新的一行。
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const ROOT = path.resolve(__dirname, '..');

function loadCfg() {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  return cfg.onebot || {};
}

function main() {
  const cfg = loadCfg();
  const url = cfg.wsUrl || 'ws://127.0.0.1:3001';
  const token = cfg.accessToken || '';
  const seconds = Number(process.argv[2] || 0);

  console.log('==============================================');
  console.log(' 原始事件监听器');
  console.log('==============================================');
  console.log(` 地址   ${url}`);
  console.log(` Token   ${token ? token.slice(0, 8) + '…' : '(空)'}`);
  console.log('');
  console.log(' 连上之后，用你的号发一条消息给它。');
  console.log(' 屏幕上冒出新的一行 = 协议端推过来了。');
  console.log(' 一直没动静 = 问题在 QQ / 协议端那边。');
  console.log('==============================================');
  console.log('');

  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const ws = new WebSocket(url, { headers });
  let n = 0;

  ws.on('open', () => console.log('已连上，等事件…\n'));
  ws.on('unexpected-response', (req, res) => {
    console.log(`握手被拒：HTTP ${res.statusCode}`);
    console.log('多半是 token 没对上。检查 config.json 的 onebot.accessToken。');
    process.exit(1);
  });
  ws.on('error', (e) => {
    console.log('连接出错：' + e.message);
    if (/ECONNREFUSED/i.test(e.message)) {
      console.log('连不上。NapCat 在跑吗？WebSocket 服务端开了吗？');
    }
    process.exit(1);
  });

  ws.on('message', (buf) => {
    n += 1;
    const t = new Date().toISOString().slice(11, 19);
    let pkt = null;
    try {
      pkt = JSON.parse(buf.toString('utf8'));
    } catch {
      console.log(`[${t}] #${n} 不是 JSON：${buf.toString('utf8').slice(0, 200)}`);
      return;
    }

    const kind = pkt.post_type || '(无 post_type)';

    // 心跳和生命周期事件只说一句，不然会刷屏
    if (kind === 'meta_event') {
      if (pkt.meta_event_type !== 'heartbeat' || n <= 3) {
        console.log(`[${t}] #${n} meta_event/${pkt.meta_event_type}  self_id=${pkt.self_id}`);
      }
      return;
    }

    if (kind === 'message') {
      const who = pkt.message_type === 'group' ? `群${pkt.group_id}` : `私聊`;
      let text = '';
      if (Array.isArray(pkt.message)) {
        text = pkt.message
          .map((s) => (s.type === 'text' ? s.data?.text : s.type === 'at' ? `@${s.data?.qq}` : `[${s.type}]`))
          .join('');
      } else {
        text = String(pkt.message || '');
      }
      console.log(`[${t}] #${n} ★消息 ${who} · 来自 ${pkt.user_id}（${pkt.sender?.nickname || ''}）`);
      console.log(`        ${text}`);
      console.log(`        raw_message=${pkt.raw_message || '(无)'}`);
      return;
    }

    console.log(`[${t}] #${n} ${kind} ${JSON.stringify(pkt).slice(0, 300)}`);
  });

  if (seconds > 0) {
    console.log(`（${seconds} 秒后自动退出）\n`);
    setTimeout(() => {
      console.log('');
      console.log(`==============================================`);
      console.log(`总共收到 ${n} 条报文。`);
      console.log(n > 0 ? '协议端在推东西。' : '一条都没收到。协议端没有推送，或者连接没真正建立。');
      process.exit(0);
    }, seconds * 1000);
  }
}

main();
