'use strict';
// HTTP 后端：把消息 POST 给任意服务，读回回答。
//
// 什么时候用：你手上已经有别的模型接口（自建服务、OpenAI 兼容端点、
// 或者是 WorkBuddy 桌面端暴露的本地接口），不想走命令行，就用这个。
//
// 请求体（固定格式，方便对端识别）：
//   { prompt, sessionId, userId, chatType, groupId, nickname }
// 约定的响应格式（三种都认）：
//   { "text": "..." }        首选
//   { "reply": "..." }       次选
//   纯文本                    也行
const http = require('http');
const https = require('https');
const { URL } = require('url');

function createHttpBackend(cfg, log) {
  const url = cfg.url;
  const timeoutMs = cfg.timeoutMs || 180000;
  const headers = cfg.headers || {};
  if (!url) throw new Error('http 后端缺少 url 配置');

  return {
    name: 'http',
    async ask({ prompt, session, evt }) {
      const u = new URL(url);
      const body = JSON.stringify({
        prompt,
        sessionId: session.sessionId,
        userId: evt.userId,
        chatType: evt.messageType,
        groupId: evt.groupId,
        nickname: evt.nickname,
      });
      const reqHeaders = {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        ...headers,
      };
      const mod = u.protocol === 'https:' ? https : http;

      const raw = await new Promise((resolve, reject) => {
        const req = mod.request(
          {
            protocol: u.protocol,
            hostname: u.hostname,
            port: u.port || (u.protocol === 'https:' ? 443 : 80),
            path: u.pathname + u.search,
            method: 'POST',
            headers: reqHeaders,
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
              resolve(data);
            });
          }
        );
        req.setTimeout(timeoutMs, () => req.destroy(new Error('HTTP 后端请求超时')));
        req.on('error', reject);
        req.end(body);
      });

      let text = raw.trim();
      try {
        const json = JSON.parse(raw);
        text = json.text ?? json.reply ?? json.data?.text ?? json.message ?? text;
      } catch {
        // 不是 JSON，就当纯文本
      }
      if (!text) throw new Error('HTTP 后端返回了空内容');
      return { text: String(text), meta: { backend: 'http' } };
    },
  };
}

module.exports = { createHttpBackend };
