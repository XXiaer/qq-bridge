'use strict';
// 会话映射表：把「谁在哪儿说话」翻译成「AI 侧的会话 ID」。
//
// 一个 QQ 用户在不同群里说话，要不要共用上下文？由 config.session.scope 决定：
//   "user"  —— 同一个 QQ 号在所有地方共用一个 AI 会话（像跟一个人聊天）
//   "chat"  —— 每个群、每个私聊各自独立（像在多个房间分别聊天）
// 映射落盘，重启不丢，AI 那侧还能靠 sessionId 接着上一轮聊。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

class SessionStore {
  constructor({ file, scope = 'user', log = null }) {
    this.file = file;
    this.scope = scope;
    this.log = log;
    this.map = new Map();
    this.saveFailures = 0;
    this._load();
  }

  _load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const obj = JSON.parse(raw);
      for (const [k, v] of Object.entries(obj.sessions || {})) {
        this.map.set(k, v);
      }
    } catch {
      // 文件不存在或坏了都当空表，不阻断启动
    }
  }

  _save() {
    const out = { version: 1, savedAt: Date.now(), sessions: {} };
    for (const [k, v] of this.map) out.sessions[k] = v;
    const payload = JSON.stringify(out, null, 2);

    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      // 先写临时文件再改名，避免写一半断电把映射表写坏
      const tmp = this.file + '.tmp';
      try {
        fs.writeFileSync(tmp, payload, 'utf8');
        fs.renameSync(tmp, this.file);
      } catch {
        // 改名失败就退回直接覆盖写。
        // Windows 上万一有别的进程也在动这个文件，改名会拿到 EPERM / EBUSY。
        // 这种情况直接覆盖写就行，总比写不进去好。
        fs.writeFileSync(this.file, payload, 'utf8');
      }
      this.saveFailures = 0;
    } catch (e) {
      // 【这一段是最重要的】
      // 存不下也绝对不往外抛。
      // 之前这里抛了，异常一路冒到聊天里，结果用户每发一条消息就收到一句
      // 「我这边出问题了：EPERM...」。会话映射只是一份缓存 ——
      // 丢了顶多重启后上下文重来一遍，不该影响说话，更不该拿这个去烦用户。
      this.saveFailures += 1;
      if (this.saveFailures === 1 || this.saveFailures % 50 === 0) {
        const msg =
          `存会话映射失败（第 ${this.saveFailures} 次）：${e.code || e.message}。` +
          '会继续在内存里跑，重启后这段上下文会丢。';
        if (this.log) this.log.warn(msg);
        else console.warn('[sessionStore] ' + msg);
      }
    }
  }

  keyOf(evt) {
    if (this.scope === 'chat') {
      return evt.messageType === 'group'
        ? `group:${evt.groupId}`
        : `private:${evt.userId}`;
    }
    return `user:${evt.userId}`;
  }

  // 拿到（必要时新建）这条消息对应的 AI 会话
  acquire(evt) {
    const key = this.keyOf(evt);
    let rec = this.map.get(key);
    const firstTurn = !rec; // AI 那侧第一轮要用「新建」，之后几轮要用「续聊」
    if (!rec) {
      rec = {
        sessionId: crypto.randomUUID(),
        createdAt: Date.now(),
        turns: 0,
        history: [],
      };
      this.map.set(key, rec);
    }
    if (!Array.isArray(rec.history)) rec.history = [];
    rec.lastUsed = Date.now();
    rec.turns += 1;
    rec.nickname = evt.nickname || rec.nickname || '';
    this._save();
    return { key, firstTurn, ...rec };
  }

  // 记一轮对话。桌面端那个接口服务端不记上下文，所以上下文由我们自己攒。
  // 只留最近 MAX_HISTORY 条，多了就丢最老的 —— 不然 prompt 会越来越长，又贵又慢。
  pushTurn(key, role, text) {
    const rec = this.map.get(key);
    if (!rec) return;
    if (!Array.isArray(rec.history)) rec.history = [];
    rec.history.push({ role, text: String(text ?? '').slice(0, 4000), at: Date.now() });
    const MAX_HISTORY = 40;
    if (rec.history.length > MAX_HISTORY) {
      rec.history = rec.history.slice(-MAX_HISTORY);
    }
    this._save();
  }

  reset(evt) {
    const key = this.keyOf(evt);
    const had = this.map.delete(key);
    if (had) this._save();
    return had;
  }

  stats() {
    return { count: this.map.size, scope: this.scope };
  }
}

module.exports = { SessionStore };
