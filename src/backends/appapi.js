'use strict';
// 桌面端接口后端 —— 推荐用这个，不是 cli。
//
// 【为什么它比 cli 后端好】
// 桌面端 WorkBuddy 一直在跑，它自己提供了一套 HTTP 接口，账号是「已经登录」的状态。
// 直接调它就不用：每来一条消息起一个命令行进程、折腾 SERVER__PORT、单独登录命令行。
//
// 实测：POST /api/v1/llm/completions 带 {"userPrompt":"..."} ，
// 2 秒返回 {"text":"收到","success":true}。
//
// 【地址不要写死】
// 踩过：第一次它跑在 127.0.0.1:8734，我们把地址写进配置。桌面端重启后端口变成 13400，
// 桥接就一直报「连不上桌面端接口」，而配置里那串地址看起来完全正常 —— 这种错最难查。
// 所以 baseUrl 支持写 "auto"：让它自己去 WorkBuddy 的进程里找接口在哪个端口，
// 连不上还会重新找一次。见 src/appApiLocator.js。
//
// 【鉴权】
// 要带请求头 x-access-token，值和 `codebuddy --serve` 启动时打印的 Password 相同。
// 注意：**桌面端重启后这个令牌也会变**，变了会返 401。
// 用 find-token.bat 重新抓一次即可。
//
// 【多轮对话】
// 这个接口是「一次性」的，服务端不记上下文。所以上下文由桥接程序自己攒，
// 每次把最近几轮拼进 prompt 里传过去。见 src/sessionStore.js 的 pushTurn。
const http = require('http');
const https = require('https');
const fs = require('fs');
const { URL } = require('url');
const { discover } = require('../appApiLocator');

const DEFAULT_SYSTEM =
  '你是通过 QQ 跟人对话的助手。' +
  '用简体中文回答，语气自然、直接，别客套。' +
  '回答尽量短，控制在 300 字以内。' +
  '除非对方明确要求，不要输出 Markdown 代码块。';

// 读人格文件。按修改时间做缓存，所以你改完存盘、下一条消息就生效，不用重启。
const personaCache = new Map();
function readPersona(file, log, label = '人格文件') {
  try {
    const st = fs.statSync(file);
    const hit = personaCache.get(file);
    if (hit && hit.mtime === st.mtimeMs) return hit.text;
    const text = fs.readFileSync(file, 'utf8').trim();
    personaCache.set(file, { mtime: st.mtimeMs, text });
    log.debug(`${label}已加载：${file}（${text.length} 字）`);
    return text;
  } catch (e) {
    if (e.code !== 'ENOENT') log.warn(`读${label}失败：${e.message}`);
    else log.warn(`${label}不存在：${file}（会跳过这一层）`);
    return '';
  }
}

function createAppApiBackend(cfg, log) {
  const configuredBase = String(cfg.baseUrl || '').trim();
  const autoMode = !configuredBase || configuredBase === 'auto';
  let baseUrl = autoMode ? '' : configuredBase.replace(/\/+$/, '');
  let baseResolvedAt = 0;

  const token = cfg.accessToken || '';
  const apiPath = cfg.path || '/api/v1/llm/completions';
  const timeoutMs = cfg.timeoutMs || 120000;
  const maxTurns = cfg.maxTurns ?? 1;
  const model = cfg.model || '';
  const systemPrompt = cfg.systemPrompt || '';
  const personaFile = cfg.systemPromptFile || '';
  const suffixFile = cfg.systemPromptSuffixFile || '';
  const suffixInline = cfg.systemPromptSuffix || '';
  const historyTurns = cfg.historyTurns ?? 6;

  if (!token) {
    log.warn('桌面端接口后端没有配 accessToken，请求会被拒（401）。');
    log.warn('跑一下 find-token.bat 可以自动抓取并写入配置。');
  }

  // 拿到接口地址。自动模式下会去扫 WorkBuddy 的进程端口。
  // 缓存 60 秒，免得每条消息都去扫一遍。
  async function ensureBaseUrl() {
    if (!autoMode) return baseUrl;
    if (baseUrl && Date.now() - baseResolvedAt < 60000) return baseUrl;
    const previous = baseUrl;
    const found = await discover({ extra: cfg.portHints || [], log });
    if (!found) {
      const e = new Error('没找到桌面端接口。WorkBuddy 桌面端在跑吗？');
      e.retryable = true;
      throw e;
    }
    baseUrl = found;
    baseResolvedAt = Date.now();
    // 只在地址真的变了的时候用 info 说一句，免得日志被每分钟一次的探测刷满
    if (found !== previous) log.info(`桌面端接口：${found}`);
    return baseUrl;
  }

  // 系统提示词分两段拼：
  //   第一段 = 人格（你是谁）      persona.md
  //   第二段 = 环境说明（怎么说话） persona-机制.md
  // 分开是为了改人格的时候不用碰机制描述，反过来也一样。
  function resolveSystemPrompt() {
    let base = '';
    if (personaFile) base = readPersona(personaFile, log, '人格文件');
    if (!base) base = systemPrompt || DEFAULT_SYSTEM;

    let suffix = '';
    if (suffixFile) suffix = readPersona(suffixFile, log, '环境说明文件');
    else if (suffixInline) suffix = suffixInline;

    return suffix ? `${base}\n\n${suffix}` : base;
  }

  // 真正发一次请求
  async function send(body) {
    const base = await ensureBaseUrl();
    const u = new URL(base + apiPath);
    const payload = JSON.stringify(body);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload),
      'x-access-token': token,
      'x-codebuddy-request': '1',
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
          headers,
        },
        (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (c) => (data += c));
          res.on('end', () => {
            if (res.statusCode === 401 || res.statusCode === 403) {
              // 令牌变了。这不是「找不到接口」，重试没用，要说清楚怎么办。
              reject(
                new Error(
                  `桌面端接口不认这个令牌（HTTP ${res.statusCode}）。` +
                    '桌面端重启后令牌会变，双击 find-token.bat 重新抓一次就好。'
                )
              );
              return;
            }
            if (res.statusCode >= 400) {
              reject(new Error(`桌面端接口返回 HTTP ${res.statusCode}：${data.slice(0, 300)}`));
              return;
            }
            resolve(data);
          });
        }
      );
      req.setTimeout(timeoutMs, () => req.destroy(new Error('桌面端接口超时')));
      req.on('error', (e) => {
        if (e.code === 'ECONNREFUSED') {
          // 端口不对了 —— 标记成可重试，让上层重新找一次
          const err = new Error('连不上桌面端接口。可能是桌面端重启后换了端口。');
          err.retryable = true;
          reject(err);
        } else {
          reject(e);
        }
      });
      req.end(payload);
    });

    let json;
    try {
      json = JSON.parse(raw);
    } catch {
      throw new Error('桌面端接口返回的不是 JSON：' + raw.slice(0, 200));
    }

    // 注意：这个接口的返回是裸的 {text, success}，不像别的接口包一层 data
    if (json.success === false) {
      const err = String(json.error || '');
      // 模型想调工具、但步数用完时会报这个。表现为整条回复是空的，
      // 不翻译一下，用户会看到一串英文报错。
      if (/Max turns \(\d+\) exceeded/i.test(err)) {
        throw new Error(
          `它要做的事超过了步数上限（maxTurns=${maxTurns}）。` +
            '把 config.json 的 ai.appapi.maxTurns 调大（比如 8）。'
        );
      }
      throw new Error('桌面端接口报错：' + (json.error || '未知错误'));
    }
    const text = String(json.text ?? '').trim();
    if (!text) throw new Error('桌面端接口返回了空内容。');
    return { text, meta: { backend: 'appapi', maxTurns, baseUrl: base } };
  }

  return {
    name: 'appapi',

    personaSource: () => {
      const parts = [];
      parts.push(personaFile || (systemPrompt ? '(config.systemPrompt)' : '(内置默认)'));
      if (suffixFile) parts.push(suffixFile);
      else if (suffixInline) parts.push('(config.systemPromptSuffix)');
      return parts.join('  +  ');
    },

    async ask({ prompt, session }) {
      const userPrompt = composePrompt(prompt, session.history || [], historyTurns, cfg);
      const body = { userPrompt, maxTurns };
      const sp = resolveSystemPrompt();
      if (sp) body.systemPrompt = sp;
      if (model) body.model = model;

      try {
        return await send(body);
      } catch (e) {
        // 连不上就重新找一次端口再试。
        // 桌面端重启会换端口，这是很常见的事，不该让用户去改配置。
        if (e && e.retryable && autoMode) {
          log.warn('桌面端接口没连上，重新找一次端口再试…');
          baseUrl = '';
          baseResolvedAt = 0;
          return await send(body);
        }
        throw e;
      }
    },

    // 自检：看看接口在不在、账号是不是登录状态
    async health() {
      try {
        baseUrl = await ensureBaseUrl();
      } catch (e) {
        return { ok: false, detail: e.message };
      }
      const where = baseUrl;
      const u = new URL(baseUrl + '/api/v1/auth/account/status');
      const mod = u.protocol === 'https:' ? https : http;

      let raw;
      try {
        raw = await new Promise((resolve, reject) => {
          const req = mod.request(
            {
              hostname: u.hostname,
              port: u.port || 80,
              path: u.pathname,
              method: 'GET',
              headers: { 'x-access-token': token, 'x-codebuddy-request': '1' },
            },
            (res) => {
              let d = '';
              res.setEncoding('utf8');
              res.on('data', (c) => (d += c));
              res.on('end', () => resolve({ code: res.statusCode, body: d }));
            }
          );
          req.setTimeout(8000, () => req.destroy(new Error('超时')));
          req.on('error', reject);
          req.end();
        });
      } catch (e) {
        return { ok: false, detail: `连不上 ${where}：${e.message}` };
      }

      if (raw.code === 401 || raw.code === 403) {
        return {
          ok: false,
          detail: `接口地址 ${where}，但令牌不认了（HTTP ${raw.code}）。\n双击 find-token.bat 重新抓一次令牌。`,
        };
      }
      if (raw.code !== 200) {
        return { ok: false, detail: `接口地址 ${where}，返回 HTTP ${raw.code}：${raw.body.slice(0, 160)}` };
      }
      try {
        const j = JSON.parse(raw.body);
        const acct = j?.data?.account;
        return {
          ok: !!j?.data?.authenticated,
          detail:
            (acct ? `已登录：${acct.userName}（${acct.userId}）` : '接口通了，但账号未登录') +
            `　接口地址 ${where}`,
        };
      } catch {
        return { ok: false, detail: `接口地址 ${where}，返回值看不懂：${raw.body.slice(0, 160)}` };
      }
    },
  };
}

// 把最近几轮历史拼进 prompt。
// 服务端不记上下文，所以只能这么办。这也是为什么要把轮数卡住，
// 不然 prompt 会越来越长，又贵又慢。
function composePrompt(prompt, history, historyTurns, cfg) {
  const head = cfg.promptHeader || '';
  const parts = [];
  if (head) parts.push(head);

  const recent = history.slice(-historyTurns * 2);
  if (recent.length) {
    const lines = [];
    for (const h of recent) {
      lines.push(`${h.role === 'user' ? '用户' : '你'}：${h.text}`);
    }
    parts.push('【之前的对话】\n' + lines.join('\n'));
  }

  parts.push(`【现在用户说】\n${prompt}`);
  if (recent.length) parts.push('请接着上面的对话回答最后一句。');
  return parts.join('\n\n');
}

module.exports = { createAppApiBackend, DEFAULT_SYSTEM };
