'use strict';
// OneBot 11 协议客户端。
//
// NapCat / Lagrange 都按 OneBot 11 说话，两种接法：
//   forward（默认）：我们主动连它。NapCat 里开「WebSocket 服务端」，地址 ws://127.0.0.1:3001
//   reverse：它主动连我们。NapCat 里开「WebSocket 客户端」，反连到 ws://127.0.0.1:3001
// 发消息统一走 HTTP 接口（NapCat 的 HTTP 服务端，默认 http://127.0.0.1:3000）。
//
// 这里只做协议翻译，不含任何业务判断。业务都在 bridge.js。
const EventEmitter = require('events');
const http = require('http');
const https = require('https');
const { URL } = require('url');
const WebSocket = require('ws');

const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 30000;

class OneBotClient extends EventEmitter {
  constructor(cfg, log) {
    super();
    this.cfg = cfg;
    this.log = log;
    this.ws = null;
    this.server = null;
    this.closing = false;
    this.retry = 0;
    this.selfId = null;
  }

  start() {
    this.lastActivityAt = Date.now();
    this.lastHeartbeatAt = 0; // 只在收到心跳时更新，看门狗盯的就是它
    this.gotHeartbeat = false;
    if (this.cfg.mode === 'reverse') this._startReverse();
    else this._startForward();
    this._startKeepalive();
    this._startWatchdog();
  }

  // 主动给连接做保活。
  //
  // 为什么要发：桥接是「只收不发」的，WebSocket 上一句话都不说，
  // 所有出站消息都走 HTTP。这种哑巴客户端容易被对端按空闲连接清掉。
  // 定期发一个 WS 层的 ping，成本几乎为零，但能让连接一直算「活着的」。
  _startKeepalive() {
    const ms = Number(this.cfg.pingIntervalMs || 20000);
    if (this.cfg.keepalive === false || ms <= 0) return;
    this.keepalive = setInterval(() => {
      const ws = this.ws;
      if (!ws || ws.readyState !== 1) return;
      try {
        ws.ping();
      } catch {
        /* 忽略，下一次看门狗会处理 */
      }
    }, ms);
    if (this.keepalive.unref) this.keepalive.unref();
  }

  // 看门狗。
  //
  // 【为什么必须有这个】
  // 踩过两次真实的坑：TCP 连接还 ESTABLISHED，握手也成功了，
  // 但 NapCat 已经不往这条连接推任何东西了 —— 而 ws 的 'close' 事件一直不触发。
  // 结果是桥接「看起来连着」，实际上一条消息都收不到，用户发消息永远没反应。
  //
  // 【判据为什么用「心跳」而不是「有没有收到数据」】
  // 第一版我判的是「90 秒内没收到任何报文」。这个判据被现实打了脸：
  // 只要有别的报文（比如 API 回包）飘过，计时就被刷新，看门狗永远不触发，
  // 而心跳其实早就停了。所以现在只认心跳 —— 协议端每 30 秒必发一次，
  // 它是唯一可靠的「服务端还活着并且在推东西」的证据。
  _startWatchdog() {
    if (this.cfg.watchdog === false) return;
    const staleMs = Number(this.cfg.staleTimeoutMs || 75000); // 容错两个半心跳
    this.watchdog = setInterval(() => {
      if (this.closing) return;
      const ws = this.ws;
      if (!ws || ws.readyState !== 1) return; // 没连上，交给重连逻辑管
      const since = Date.now() - (this.lastHeartbeatAt || this.lastActivityAt);
      if (since > staleMs) {
        this.log.warn(
          `协议端已经 ${Math.round(since / 1000)} 秒没发心跳了（正常应该每 30 秒一次），` +
            '判断这条连接是哑的，主动掐掉重连。'
        );
        try {
          ws.terminate();
        } catch {
          /* 忽略 */
        }
        this.ws = null;
        this.emit('down');
        this._scheduleReconnect();
      }
    }, 20000);
    if (this.watchdog.unref) this.watchdog.unref();
  }

  // ---------- 正向：连对方的 WS 服务端 ----------
  _startForward() {
    const url = this.cfg.wsUrl;
    const headers = this.cfg.accessToken
      ? { Authorization: `Bearer ${this.cfg.accessToken}` }
      : {};
    this.log.info(`正在连接协议端 ${url}`);
    const ws = new WebSocket(url, { headers });
    this.ws = ws;

    ws.on('open', () => {
      this.retry = 0;
      this.log.info('协议端已连上');
      this.emit('ready');
    });
    ws.on('message', (buf) => this._onRaw(buf.toString('utf8')));
    ws.on('close', (code) => {
      if (this.closing) return;
      this.log.warn(`协议端断开（code=${code}），准备重连`);
      this.emit('down');
      this._scheduleReconnect();
    });
    ws.on('error', (err) => {
      this.log.warn('协议端连接出错：' + err.message);
    });
  }

  // ---------- 反向：起 WS 服务端等对方连 ----------
  _startReverse() {
    const port = Number(this.cfg.reversePort || 3001);
    this.server = new WebSocket.Server({ host: '127.0.0.1', port });
    this.server.on('listening', () => {
      this.log.info(`已监听 127.0.0.1:${port}，等协议端反连`);
    });
    this.server.on('connection', (ws, req) => {
      const token = this.cfg.accessToken;
      if (token) {
        const got = (req.headers['authorization'] || '').replace(/^Bearer\s+/i, '');
        if (got !== token) {
          this.log.warn('反向连接鉴权失败，已拒绝');
          ws.close();
          return;
        }
      }
      this.log.info('协议端已反连上来');
      this.ws = ws;
      this.emit('ready');
      ws.on('message', (buf) => this._onRaw(buf.toString('utf8')));
      ws.on('close', () => {
        this.ws = null;
        this.log.warn('反向连接断开');
        this.emit('down');
      });
    });
    this.server.on('error', (err) => {
      this.log.error('反向监听失败：' + err.message);
      process.exitCode = 1;
    });
  }

  _scheduleReconnect() {
    if (this.closing) return;
    if (this.reconnectTimer) return; // 已经在排队了，别排两个
    const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** this.retry);
    this.retry += 1;
    this.log.warn(`${delay}ms 后重连（第 ${this.retry} 次）`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.closing) this._startForward();
    }, delay);
  }

  _onRaw(text) {
    this.lastActivityAt = Date.now();
    let pkt;
    try {
      pkt = JSON.parse(text);
    } catch {
      this.log.warn('收到无法解析的报文，已忽略');
      return;
    }
    // 把每一条报文都记下来（debug 级别）。
    // 排查「连接是不是哑了」的时候，把 log.level 设成 debug 就能看到全部来往。
    this.log.debug(
      `收到报文 ${pkt.post_type || (pkt.echo !== undefined ? 'api-response' : '未知')}` +
        `${pkt.meta_event_type ? '/' + pkt.meta_event_type : ''}` +
        `${pkt.message_type ? '/' + pkt.message_type : ''} ${text.slice(0, 160)}`
    );
    if (pkt.echo !== undefined && pkt.status !== undefined) return; // API 回包，忽略
    if (pkt.post_type === 'meta_event') {
      if (pkt.meta_event_type === 'lifecycle' && pkt.self_id) this.selfId = pkt.self_id;
      if (pkt.meta_event_type === 'heartbeat') {
        this.lastHeartbeatAt = Date.now();
        // 第一次收到心跳时明确记一笔。
        // 「协议端已连上」只说明握手成功，不代表真的能收到东西 ——
        // 这两件事分清楚，排查的时候能省很多时间。
        if (!this.gotHeartbeat) {
          this.gotHeartbeat = true;
          this.log.info('协议端心跳正常，这条连接是活的');
        }
      }
      return;
    }
    if (pkt.post_type === 'message') {
      const evt = normalizeMessage(pkt);
      if (evt) this.emit('message', evt);
      return;
    }
    // 其他事件（notice / request）暂时不处理
  }

  // ---------- HTTP 调用 ----------
  callApi(action, params = {}, timeoutMs = 15000) {
    const base = this.cfg.httpUrl.replace(/\/+$/, '');
    const url = new URL(`${base}/${action}`);
    const body = JSON.stringify(params);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
    };
    if (this.cfg.accessToken) headers.Authorization = `Bearer ${this.cfg.accessToken}`;

    const mod = url.protocol === 'https:' ? https : http;
    return new Promise((resolve, reject) => {
      const req = mod.request(
        {
          protocol: url.protocol,
          hostname: url.hostname,
          port: url.port,
          path: url.pathname + url.search,
          method: 'POST',
          headers,
        },
        (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (c) => (data += c));
          res.on('end', () => {
            if (res.statusCode >= 400) {
              reject(new Error(`HTTP ${res.statusCode}: ${data.slice(0, 300)}`));
              return;
            }
            try {
              const json = JSON.parse(data || '{}');
              if (json.status === 'failed') {
                reject(new Error(json.message || json.wording || '协议端返回失败'));
                return;
              }
              resolve(json);
            } catch (e) {
              reject(new Error('协议端返回的不是 JSON：' + data.slice(0, 200)));
            }
          });
        }
      );
      req.setTimeout(timeoutMs, () => req.destroy(new Error('协议端请求超时')));
      req.on('error', reject);
      req.end(body);
    });
  }

  sendGroupMsg(groupId, message) {
    return this.callApi('send_group_msg', { group_id: groupId, message, auto_escape: true });
  }

  sendPrivateMsg(userId, message) {
    return this.callApi('send_private_msg', { user_id: userId, message, auto_escape: true });
  }

  getLoginInfo() {
    return this.callApi('get_login_info', {}, 8000);
  }

  async stop() {
    this.closing = true;
    if (this.watchdog) clearInterval(this.watchdog);
    if (this.keepalive) clearInterval(this.keepalive);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        /* 忽略 */
      }
    }
    if (this.server) {
      await new Promise((r) => this.server.close(() => r()));
    }
  }
}

// 把 OneBot 的原始事件整成扁平、好用的结构。
// 返回 null 表示这条不是我们需要处理的（比如自己发的消息）。
function normalizeMessage(pkt) {
  const selfId = pkt.self_id;
  const userId = pkt.user_id;
  if (selfId !== undefined && String(userId) === String(selfId)) return null; // 自己的消息不响应

  const segs = Array.isArray(pkt.message)
    ? pkt.message
    : typeof pkt.message === 'string'
      ? cqToSegments(pkt.message)
      : [];

  let text = '';
  let atSelf = false;
  const atList = [];
  const images = [];

  for (const s of segs) {
    if (!s || typeof s !== 'object') continue;
    const type = s.type;
    const data = s.data || {};
    if (type === 'text') {
      text += data.text || '';
    } else if (type === 'at') {
      const qq = String(data.qq ?? '');
      atList.push(qq);
      if (selfId !== undefined && qq === String(selfId)) atSelf = true;
    } else if (type === 'image') {
      images.push(data.url || data.file || '');
    } else if (type === 'face') {
      // 表情不参与文本
    } else if (type === 'reply') {
      // 引用的消息，忽略
    }
  }

  return {
    messageId: pkt.message_id,
    messageType: pkt.message_type, // group | private
    groupId: pkt.group_id !== undefined ? String(pkt.group_id) : null,
    userId: String(userId),
    selfId: selfId !== undefined ? String(selfId) : null,
    text: text.trim(),
    atSelf,
    atList,
    images,
    nickname: (pkt.sender && (pkt.sender.card || pkt.sender.nickname)) || '',
    raw: pkt,
  };
}

// 极简 CQ 码解析（只有 raw_message 没有 message 数组时的兜底）
function cqToSegments(raw) {
  const out = [];
  const re = /\[CQ:([a-zA-Z]+)((?:,[^\]]*)?)\]/g;
  let last = 0;
  let m;
  while ((m = re.exec(raw))) {
    if (m.index > last) out.push({ type: 'text', data: { text: raw.slice(last, m.index) } });
    const data = {};
    for (const kv of (m[2] || '').split(',')) {
      if (!kv) continue;
      const i = kv.indexOf('=');
      if (i < 0) continue;
      data[kv.slice(0, i)] = kv.slice(i + 1);
    }
    out.push({ type: m[1], data });
    last = m.index + m[0].length;
  }
  if (last < raw.length) out.push({ type: 'text', data: { text: raw.slice(last) } });
  return out;
}

module.exports = { OneBotClient, normalizeMessage, cqToSegments };
