'use strict';
// CLI 后端：靠调本机的 WorkBuddy 命令行来拿回答。
//
// 【这个文件里有两处血泪，别乱改】
//
// 1. SERVER__PORT 必须设成空闲端口。
//    WorkBuddy 桌面端自己占着 127.0.0.1:8734。命令行单开一个进程时也会去抢这个端口，
//    抢不到就静默卡死 —— 不报错、不输出、一直挂着。
//    实测：不设 SERVER__PORT，跑 75 秒零输出；设了之后立刻正常返回。
//
// 2. 首次跑需要登录。
//    没登录时它会打印 "Authentication required. Please use /login command to sign in"。
//    注意这句话走的是 stdout，退出码是 0 —— 所以不能只看退出码。
//    登录方式二选一：终端里跑一次 `codebuddy` 然后 /login；或配好 CODEBUDDY_API_KEY。
const { spawn } = require('child_process');
const net = require('net');

const DEFAULT_CLI = 'F:\\ai-projects\\WorkBuddy\\resources\\app.asar.unpacked\\cli\\bin\\codebuddy';

function createCliBackend(cfg, log) {
  const cliPath = cfg.cliPath || DEFAULT_CLI;
  const nodePath = cfg.nodePath || process.execPath;
  const cwd = cfg.workspace || process.cwd();
  const timeoutMs = cfg.timeoutMs || 180000;
  const permissionMode = cfg.permissionMode || 'dontAsk';
  const extraArgs = cfg.extraArgs || [];
  const model = cfg.model || '';
  const passEnv = cfg.passEnv || [
    'CODEBUDDY_API_KEY',
    'CODEBUDDY_BASE_URL',
    'CODEBUDDY_AUTH_TOKEN',
    'CODEBUDDY_CUSTOM_HEADERS',
  ];

  return {
    name: 'cli',
    async ask({ prompt, session, evt }) {
      if (!prompt) throw new Error('空消息');

      const port = await pickFreePort();
      const args = [
        cliPath,
        '-p',
        prompt,
        '--output-format',
        'text',
        '--permission-mode',
        permissionMode,
      ];

      // 多轮：第一轮把会话 ID 建起来，后面几轮接着它聊。
      if (session.firstTurn) args.push('--session-id', session.sessionId);
      else args.push('--resume', session.sessionId);

      if (model) args.push('--model', model);
      if (cfg.addDirs && cfg.addDirs.length) args.push('--add-dir', ...cfg.addDirs);
      args.push(...extraArgs);

      const env = { ...process.env, SERVER__PORT: String(port) };
      for (const k of passEnv) {
        if (cfg.env && cfg.env[k]) env[k] = cfg.env[k];
      }

      log.debug(`调用命令行：port=${port} sid=${session.sessionId} first=${!!session.firstTurn}`);

      const res = await runProcess(nodePath, args, { cwd, env, timeoutMs, log });

      // 未登录的提示有时走 stdout、有时走 stderr，两处都得查。
      // 而且它退出码可能是 0，所以不能只看退出码。
      const raw = `${res.stdout}\n${res.stderr}`;
      if (/Authentication required/i.test(raw)) {
        throw new Error(
          '命令行还没登录。请在终端里跑一次 `codebuddy` 并执行 /login，' +
            '或给 AI 后端配上 CODEBUDDY_API_KEY。'
        );
      }

      if (res.code !== 0 && !res.stdout.trim()) {
        throw new Error(`命令行退出码 ${res.code}：${(res.stderr || '').slice(0, 400)}`);
      }
      const text = res.stdout.trim();
      if (!text) {
        throw new Error(`命令行没有输出。stderr=${(res.stderr || '').slice(0, 300)}`);
      }
      return { text, meta: { backend: 'cli', port, code: res.code } };
    },

    async health() {
      const port = await pickFreePort();
      const res = await runProcess(
        nodePath,
        [cliPath, '--version'],
        { cwd, env: { ...process.env, SERVER__PORT: String(port) }, timeoutMs: 30000, log }
      );
      return res.stdout.trim() ? { ok: true, detail: res.stdout.trim() } : { ok: false, detail: 'no output' };
    },
  };
}

function runProcess(cmd, args, { cwd, env, timeoutMs, log }) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env, windowsHide: true });
    let stdout = '';
    let stderr = '';
    let done = false;
    let timer = null;

    const finish = (fn, val) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      fn(val);
    };

    timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* 忽略 */
      }
      finish(reject, new Error(`命令行超过 ${Math.round(timeoutMs / 1000)} 秒没回应，已掐掉`));
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    child.on('error', (e) => finish(reject, e));
    child.on('close', (code) => finish(resolve, { code, stdout, stderr }));
  });
}

// 找一个真能用的空闲端口。
// 为什么要随手试一个随机端口：因为并发时多个进程不能撞同一个端口。
function pickFreePort() {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', () => resolve(0)); // 出错就让系统随便给
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

module.exports = { createCliBackend, pickFreePort, DEFAULT_CLI };
