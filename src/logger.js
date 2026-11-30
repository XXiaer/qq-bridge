'use strict';
// 统一日志：同时输出到控制台和文件。文件用追加写，按天不切分（量很小）。
const fs = require('fs');
const path = require('path');

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

function createLogger(opts = {}) {
  const level = LEVELS[opts.level] ?? LEVELS.info;
  const file = opts.file;
  if (file) fs.mkdirSync(path.dirname(file), { recursive: true });

  function write(lv, tag, args) {
    if (LEVELS[lv] < level) return;
    const time = new Date().toISOString().replace('T', ' ').slice(0, 19);
    const msg = args
      .map((a) => (typeof a === 'string' ? a : safeStringify(a)))
      .join(' ');
    const line = `${time} [${lv.toUpperCase()}] [${tag}] ${msg}`;
    // 控制台：错误走 stderr，其余走 stdout，方便管道分流
    if (lv === 'error' || lv === 'warn') process.stderr.write(line + '\n');
    else process.stdout.write(line + '\n');
    if (file) {
      try {
        fs.appendFileSync(file, line + '\n', 'utf8');
      } catch {
        /* 日志写不进去也不能让主流程挂掉 */
      }
    }
  }

  return {
    debug: (...a) => write('debug', 'bridge', a),
    info: (...a) => write('info', 'bridge', a),
    warn: (...a) => write('warn', 'bridge', a),
    error: (...a) => write('error', 'bridge', a),
    child(tag) {
      return {
        debug: (...a) => write('debug', tag, a),
        info: (...a) => write('info', tag, a),
        warn: (...a) => write('warn', tag, a),
        error: (...a) => write('error', tag, a),
      };
    },
  };
}

function safeStringify(v) {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

module.exports = { createLogger };
