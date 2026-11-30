'use strict';
// 桥接主程序。职责：收消息 -> 判断该不该理 -> 丢进队列 -> 拿回答 -> 发回去。
//
// 启动：
//   node src/bridge.js                     用 ./config.json
//   node src/bridge.js --config x.json     指定配置
//   node src/bridge.js --backend mock      临时换后端（调试用）
const fs = require('fs');
const path = require('path');
const net = require('net');
const { createLogger } = require('./logger');
const { isOwner, addUser, removeUser, read: readAccessList } = require('./accessList');
const { OneBotClient } = require('./onebot');
const { SessionStore } = require('./sessionStore');
const { TaskQueue } = require('./taskQueue');
const { createBackend } = require('./backends');

const ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--config' || a === '-c') out.config = argv[++i];
    else if (a === '--backend' || a === '-b') out.backend = argv[++i];
  }
  return out;
}

function loadConfig(file) {
  const p = path.isAbsolute(file) ? file : path.join(ROOT, file);
  const cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
  // 相对路径统一以项目根为基准，避免从别处启动就找不到文件
  cfg.__path = p;
  cfg.onebot = cfg.onebot || {};
  cfg.ai = cfg.ai || {};
  cfg.ai = cfg.ai || {};
  cfg.ai.cli = cfg.ai.cli || {};
  if (cfg.ai.cli.workspace) {
    cfg.ai.cli.workspace = path.isAbsolute(cfg.ai.cli.workspace)
      ? cfg.ai.cli.workspace
      : path.join(ROOT, cfg.ai.cli.workspace);
  } else {
    cfg.ai.cli.workspace = path.join(ROOT, 'workspace');
  }
  fs.mkdirSync(cfg.ai.cli.workspace, { recursive: true });

  // 人格文件和环境说明文件也统一以项目根为基准解析
  if (cfg.ai.appapi) {
    for (const key of ['systemPromptFile', 'systemPromptSuffixFile']) {
      const v = cfg.ai.appapi[key];
      if (v) cfg.ai.appapi[key] = path.isAbsolute(v) ? v : path.join(ROOT, v);
    }
  }
  return cfg;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cfg = loadConfig(args.config || 'config.json');
  if (args.backend) cfg.ai.backend = args.backend;

  const logFile = path.isAbsolute(cfg.log?.file || '')
    ? cfg.log.file
    : path.join(ROOT, cfg.log?.file || 'logs/bridge.log');
  const log = createLogger({ file: logFile, level: cfg.log?.level || 'info' });

  log.info('===== qq-bridge 启动 =====');
  log.info(`配置文件：${cfg.__path}`);
  log.info(`AI 后端：${cfg.ai.backend}`);

  // ---- 单例守卫 ----
  // 桥接在正向模式下不监听端口，所以「已经有一个在跑了」这件事
  // 没有任何天然信号。后果很烦：两个桥接同时连着协议端，
  // 同一条消息被回两遍，还会抢着写 data/sessions.json 报 EPERM。
  // 办法：占一个本地端口当锁。进程一死端口自动释放，不会留下脏锁。
  const singletonPort = Number(cfg.app?.singletonPort ?? 3010);
  if (singletonPort > 0) {
    const lock = net.createServer();
    const acquired = await new Promise((resolve) => {
      lock.once('error', (e) => {
        if (e.code === 'EADDRINUSE') {
          log.error(`已经有另一个桥接在跑了（本地端口 ${singletonPort} 被占用）。`);
          log.error('两个桥接会：同一条消息回两遍，并且抢着写 data/sessions.json 报 EPERM。');
          log.error('处理办法：关掉多余的窗口，或者双击 restart.bat（它会先杀旧的再起新的）。');
          resolve(false);
        } else {
          log.warn('单例锁没起来（' + e.message + '），这次不检查重复了。');
          resolve(true); // 锁起不来也要能跑，别因为这个卡死
        }
      });
      lock.listen(singletonPort, '127.0.0.1', () => resolve(true));
    });
    if (!acquired) process.exit(1);
    lock.on('error', () => {
      /* 运行期出错不管 */
    });
  }

  // 确认自己是唯一的那个之后，才把自己的进程号写下来。
  // 【顺序很重要】写在单例检查之前的话，一个「被拒绝然后退出」的实例
  // 也会把 pid 文件覆盖成它自己的死 pid，restart.bat 就找不到真正在跑的那个了。
  try {
    const pidFile = path.join(ROOT, cfg.log?.pidFile || 'logs/bridge.pid');
    fs.mkdirSync(path.dirname(pidFile), { recursive: true });
    fs.writeFileSync(pidFile, String(process.pid), 'utf8');
  } catch {
    /* 写不了就算了，不影响运行 */
  }

  const sessions = new SessionStore({
    file: path.join(ROOT, 'data', 'sessions.json'),
    scope: cfg.session?.scope || 'user',
    log,
  });
  const queue = new TaskQueue({ maxConcurrent: cfg.queue?.maxConcurrent ?? 2 });
  const backend = createBackend(cfg.ai, log);

  const onebot = new OneBotClient(cfg.onebot, log);
  const seen = new Map(); // messageId -> 时间，用于去重
  const DEDUP_MS = 60000;

  // 白名单没配就谁都不理。这是故意的：我这双手能读文件、能跑命令，
  // 默认放开等于把家门钥匙插在锁上。
  const acc = cfg.access || {};
  const needList = acc.requireWhitelist !== false;
  const noWhitelist =
    needList && !(acc.allowUsers || []).length && !(acc.allowGroups || []).length;
  if (noWhitelist) {
    log.warn('白名单是空的，我现在一个人都不理。');
    log.warn('请编辑 config.json 的 access.allowUsers / access.allowGroups，填上你的 QQ 号和群号。');
  }

  onebot.on('ready', async () => {
    try {
      const info = await onebot.getLoginInfo();
      const self = info?.data?.user_id ?? info?.data?.user_id;
      log.info(`协议端登录账号：${self ?? '(取不到)'} ${info?.data?.nickname ?? ''}`);
    } catch (e) {
      log.warn('取登录信息失败：' + e.message);
    }
  });

  onebot.on('message', (evt) => {
    handleMessage(evt).catch((e) => log.error('处理消息出错：' + (e?.stack || e)));
  });

  async function handleMessage(evt) {
    // 去重：协议端重连时可能重推同一条
    if (evt.messageId !== undefined) {
      const now = Date.now();
      if (seen.has(evt.messageId)) return;
      seen.set(evt.messageId, now);
      if (seen.size > 500) {
        for (const [k, t] of seen) if (now - t > DEDUP_MS) seen.delete(k);
      }
    }

    // ---- 判断该不该理这条消息 ----
    // 这段逻辑抽成了纯函数 decide()，能脱离网络单测，见 test/decision.test.js。
    // 它是桥接的安全边界，最该被测。
    const d = decide(evt, cfg, { noWhitelist });
    const isGroup = evt.messageType === 'group';

    if (d.deny) {
      // 被拦下来的时候把「是谁、在哪个群」打进日志。
      // 原因很实在：第一次配置时你多半不知道自己号，日志会把号告诉你。
      // 只记号码和昵称，不记消息内容。
      if (acc.logBlocked !== false) {
        const where = isGroup ? `群 ${evt.groupId}` : '私聊';
        log.info(
          `[已拦下] ${where} · 用户 ${evt.userId}` +
            (evt.nickname ? `（${evt.nickname}）` : '') +
            ` —— ${d.deny}`
        );
        if (d.hint) log.info('          ' + d.hint);
      }
      return;
    }
    if (!d.hit) return;

    const prompt = d.prompt;
    if (!prompt) {
      await reply(evt, '你 @ 我但没说话。是想让我猜吗？');
      return;
    }
    if (!prompt) {
      await reply(evt, '你 @ 我但没说话。是想让我猜吗？');
      return;
    }

    const who = isGroup ? `群${evt.groupId}/` : '';
    log.info(`收到 ${who}${evt.userId}(${evt.nickname}): ${prompt.slice(0, 80)}`);

    // ---- 会话内命令 ----
    if (prompt === '/reset' || prompt === '重置') {
      const had = sessions.reset(evt);
      await reply(evt, had ? '上下文已经清空了。' : '之前也没聊过，没什么可清的。');
      return;
    }
    if (prompt === '/ping') {
      await reply(evt, `我在。队列里还有 ${queue.pendingCount} 条，当前在跑 ${queue.queueLength(sessions.keyOf(evt))} 条。`);
      return;
    }
    if (prompt === '/whoami') {
      await reply(evt, `你的 QQ 号是 ${evt.userId}${evt.nickname ? `（${evt.nickname}）` : ''}。`);
      return;
    }
    if (prompt === '/help') {
      await reply(
        evt,
        [
          '我能听懂的：',
          '/reset 清空我们俩的对话上下文',
          '/ping 看我还活着没',
          '/whoami 看你的 QQ 号',
          '/allow <QQ号> 把人加进白名单（仅管理员）',
          '/deny <QQ号> 把人移出白名单（仅管理员）',
          '/users 看当前白名单（仅管理员）',
        ].join('\n')
      );
      return;
    }

    // ---- 名单管理 ----
    // 【只在私聊里生效】群里说这个太危险，而且群里默认也进不来（enableGroups）。
    // 【只有 owners 能用】没配 owners 就谁都不能用（fail-closed），
    // 否则任何一个白名单里的人都能把别人加进来。
    if (prompt.startsWith('/')) {
      const [cmd, arg] = prompt.split(/\s+/);
      if (cmd === '/allow' || cmd === '/deny' || cmd === '/users') {
        if (evt.messageType !== 'private') {
          await reply(evt, '这个命令只能在私聊里用。');
          return;
        }
        if (!isOwner(cfg.__path, evt.userId)) {
          await reply(evt, '这个命令只有管理员能用。');
          return;
        }
        if (cmd === '/users') {
          const s = readAccessList(cfg.__path);
          await reply(evt, `当前白名单有 ${s.users.length} 个：\n` + (s.users.join('\n') || '(空的)'));
          return;
        }
        if (!arg) {
          await reply(evt, `用法：${cmd} <QQ号>`);
          return;
        }
        const r = cmd === '/allow' ? addUser(cfg.__path, arg) : removeUser(cfg.__path, arg);
        // 改完立刻让内存里的名单也跟着变，不用重启
        if (Array.isArray(r.users)) acc.allowUsers = r.users;
        log.info(`[名单] ${evt.userId} 执行了 ${cmd} ${arg} → ${r.ok ? '成功' : r.reason}`);
        await reply(
          evt,
          r.ok
            ? `${cmd === '/allow' ? '已加入' : '已移出'}：${arg}。现在名单里有 ${r.users.length} 个。`
            : r.reason
        );
        return;
      }
    }

    // ---- 排队 -> 问 AI -> 回话 ----
    const key = sessions.keyOf(evt);
    const waiting = queue.queueLength(key);
    if (waiting > 0 && waiting >= (cfg.queue?.maxPerSession ?? 5)) {
      await reply(evt, `你前面还堆着 ${waiting} 条，等会儿再问。`);
      return;
    }
    if (waiting > 0) await reply(evt, `收到，前面还有 ${waiting} 条，排队中。`);

    const started = Date.now();
    try {
      const answer = await queue.push(key, async () => {
        const session = sessions.acquire(evt);
        return backend.ask({ prompt, session, evt });
      });
      const cost = ((Date.now() - started) / 1000).toFixed(1);
      log.info(`回答完成，用时 ${cost}s，长度 ${answer.text.length}`);
      // 上下文自己攒：桌面端那个接口不记上下文
      sessions.pushTurn(key, 'user', prompt);
      const sent = await reply(evt, answer.text);
      // 它主动闭嘴的时候别往上下文里塞一条空回复
      if (sent) sessions.pushTurn(key, 'assistant', answer.text);
    } catch (e) {
      log.error('后端出错：' + (e?.stack || e));
      await replyError(evt, '我这边出问题了：' + String(e?.message || e).slice(0, 200));
    }
  }

  // 报错不刷屏。
  // 「后台一直出错」的表现就是一直往聊天里刷同一句报错，那比不说话还烦人。
  // 所以同一类错误 60 秒内只跟用户说一次，其余的只进日志。
  const lastErrorAt = new Map();
  async function replyError(evt, text) {
    const key = String(text).slice(0, 60);
    const now = Date.now();
    if (now - (lastErrorAt.get(key) || 0) < 60000) {
      log.warn('同类错误 60 秒内已经报过一次，这次只记日志，不发消息。');
      return;
    }
    lastErrorAt.set(key, now);
    await reply(evt, text);
  }

  // 发消息。
  //
  // 要处理三层拆分，顺序不能乱：
  //   第一层：模型主动分条。它用单独一行 ---MSG--- 隔开，我们就分多条 QQ 消息发，
  //           中间隔两三秒。这是让「像真人打字」这件事真正成立的关键。
  //   第二层：单条太长。超过 maxChars 就切，段间留短一点的间隔。
  //   第三层：模型主动闭嘴。整条只写 ---SKIP--- 就一个字都不发。
  //
  // 返回值：真的发出去了东西就 true。
  async function reply(evt, text) {
    const { skip, segments } = splitReply(text, cfg.reply || {});
    const maxChars = cfg.reply?.maxChars ?? 1500;

    if (skip) {
      log.info('它这次选择不说话（---SKIP---），本条不发。');
      return false;
    }
    if (segments.length === 0) return false;
    if (segments.length > 1) log.info(`分成 ${segments.length} 条发`);

    let sentAny = false;
    for (let si = 0; si < segments.length; si++) {
      const parts = chunk(segments[si], maxChars);
      for (let i = 0; i < parts.length; i++) {
        try {
          if (evt.messageType === 'group') await onebot.sendGroupMsg(evt.groupId, parts[i]);
          else await onebot.sendPrivateMsg(evt.userId, parts[i]);
          sentAny = true;
        } catch (e) {
          log.error('发送失败：' + e.message);
          return sentAny;
        }
        if (i < parts.length - 1) await sleep(cfg.reply?.chunkDelayMs ?? 600);
      }
      // 分条之间的间隔长一点，模拟打字
      if (si < segments.length - 1) await sleep(cfg.reply?.splitDelayMs ?? 2500);
    }
    return sentAny;
  }

  onebot.start();

  // 关停
  let stopping = false;
  async function shutdown(sig) {
    if (stopping) return;
    stopping = true;
    log.info(`收到 ${sig}，正在收尾`);
    await onebot.stop();
    await queue.drain(15000);
    log.info('已退出');
    process.exit(0);
  }
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (e) => log.error('未捕获的 Promise 失败：' + (e?.stack || e)));

  // 便于测试脚本等待就绪
  if (process.send) process.send({ type: 'ready' });
}

// 允许名单为空 = 不限制；非空 = 必须在里面
function inList(list, value) {
  if (!Array.isArray(list) || list.length === 0) return true;
  return list.map(String).includes(String(value));
}

// 把模型的一次回复拆成「要发几条」。
//
// 两种特殊写法：
//   ---SKIP---  整条只写这个 = 它主动选择不说话，一个字都不发
//   ---MSG---   单独一行 = 分条发，中间隔两三秒，像真人打字
//
// 抽成纯函数是为了能单测，见 test/reply-shape.test.js。
// 这段逻辑错了的表现很隐蔽：要么该分条的粘成一条，要么把标记本身发出去。
function splitReply(raw, replyCfg = {}) {
  const splitToken = replyCfg.splitToken || '---MSG---';
  const skipToken = replyCfg.skipToken || '---SKIP---';
  const maxSegments = replyCfg.maxSegments ?? 4;

  const text = String(raw ?? '');
  if (text.trim() === skipToken) return { skip: true, segments: [] };

  const segments = text
    .split(splitToken)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, maxSegments);

  return { skip: false, segments };
}

function chunk(text, max) {
  const s = String(text ?? '');
  if (s.length <= max) return [s];
  const parts = [];
  let cur = '';
  for (const line of s.split('\n')) {
    if ((cur + '\n' + line).length > max) {
      if (cur) parts.push(cur);
      // 单行本身就超长，硬切
      let rest = line;
      while (rest.length > max) {
        parts.push(rest.slice(0, max));
        rest = rest.slice(max);
      }
      cur = rest;
    } else {
      cur = cur ? cur + '\n' + line : line;
    }
  }
  if (cur) parts.push(cur);
  return parts;
}

// 判断一条消息该不该理、要拿什么去问。
//
// 抽成纯函数是为了能脱离网络单测 —— 这段逻辑是桥接的安全边界，最该被测。
// 返回值：
//   hit    true = 该理
//   prompt 拿去问 AI 的文本（已经剥掉 @ 和前缀）
//   deny   非空 = 被拦下了，值是原因（会打进日志）
//   hint   被拦下时给用户看的解决提示
function decide(evt, cfg, ctx = {}) {
  const isGroup = evt.messageType === 'group';
  const acc = cfg.access || {};
  const trig = cfg.trigger || {};
  const out = { hit: false, prompt: String(evt.text || '').trim(), deny: null, hint: null };

  // 白名单没配 -> 谁都不理。这是故意的，fail-closed。
  if (ctx.noWhitelist) {
    out.deny = '白名单还是空的';
    out.hint = '想放进来，就把上面的号填进 config.json 的 access.allowUsers。';
    return out;
  }

  // 只想自己私聊用的时候，把群整个关掉
  if (isGroup && acc.enableGroups === false) {
    out.deny = '群聊已经关掉了（config.json 的 access.enableGroups 是 false）';
    out.hint = '想让它进群干活，就把 access.enableGroups 设成 true。';
    return out;
  }

  // 私聊被整个关掉：静默，不刷日志
  if (!isGroup && acc.allowPrivate === false) return out;

  if (!inList(acc.allowUsers, evt.userId)) {
    out.deny = '这个用户不在 allowUsers 里';
    out.hint = '想放进来，就把上面的号填进 config.json 的 access.allowUsers。';
    return out;
  }
  if (isGroup && !inList(acc.allowGroups, evt.groupId)) {
    out.deny = '这个群不在 allowGroups 里';
    out.hint = '想放进来，就把群号填进 config.json 的 access.allowGroups。';
    return out;
  }

  // ---- 什么时候才理 ----
  let prompt = out.prompt;
  if (isGroup) {
    if (trig.groupRequireAt !== false && evt.atSelf) out.hit = true;
    for (const pre of trig.prefixes || []) {
      if (prompt.startsWith(pre)) {
        out.hit = true;
        prompt = prompt.slice(pre.length);
        break;
      }
    }
    if (trig.groupAlwaysReply === true) out.hit = true;
  } else {
    out.hit = trig.privateAlwaysOn !== false;
  }
  out.prompt = prompt.trim();
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (require.main === module) {
  main().catch((e) => {
    process.stderr.write('启动失败：' + (e?.stack || e) + '\n');
    process.exit(1);
  });
}

module.exports = { chunk, inList, decide, splitReply, loadConfig };
