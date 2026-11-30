'use strict';
// 按 key 串行、全局限并发的任务队列。
//
// 为什么必须串行：同一个 QQ 号连发两条消息时，如果两条同时去调 AI，
// 会话上下文会互相踩。所以同一个 sessionKey 下的任务排成一队，前一个跑完再跑下一个。
// 不同 sessionKey 之间允许并行，但总并发有上限，避免把机器打爆。
class TaskQueue {
  constructor({ maxConcurrent = 2 } = {}) {
    this.maxConcurrent = Math.max(1, maxConcurrent);
    this.running = 0;
    this.lanes = new Map(); // key -> 待执行任务数组
    this.depth = new Map(); // key -> 队列长度（用于日志/限流）
  }

  get pendingCount() {
    let n = 0;
    for (const arr of this.lanes.values()) n += arr.length;
    return n;
  }

  // 返回一个 Promise，任务真正执行完才 resolve
  push(key, task) {
    return new Promise((resolve, reject) => {
      const lane = this.lanes.get(key) || [];
      lane.push({ task, resolve, reject });
      this.lanes.set(key, lane);
      this.depth.set(key, lane.length);
      this._pump();
    });
  }

  queueLength(key) {
    return this.depth.get(key) || 0;
  }

  _pump() {
    while (this.running < this.maxConcurrent) {
      // 挑一个最长的队列先跑，避免小会话被大会话饿死
      let bestKey = null;
      let bestLen = 0;
      for (const [key, lane] of this.lanes) {
        if (lane.length > bestLen) {
          bestLen = lane.length;
          bestKey = key;
        }
      }
      if (!bestKey) return;

      const lane = this.lanes.get(bestKey);
      const item = lane.shift();
      if (lane.length === 0) this.lanes.delete(bestKey);
      this.depth.set(bestKey, lane.length);

      this.running += 1;
      Promise.resolve()
        .then(() => item.task())
        .then(
          (v) => item.resolve(v),
          (e) => item.reject(e)
        )
        .finally(() => {
          this.running -= 1;
          this._pump();
        });
    }
  }

  // 等所有任务排空（关停时用）
  async drain(timeoutMs = 30000) {
    const started = Date.now();
    while (this.running > 0 || this.pendingCount > 0) {
      if (Date.now() - started > timeoutMs) return false;
      await new Promise((r) => setTimeout(r, 200));
    }
    return true;
  }
}

module.exports = { TaskQueue };
