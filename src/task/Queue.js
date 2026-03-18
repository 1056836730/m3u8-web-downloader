'use strict';

/**
 * ConcurrentQueue - 并发队列管理
 *
 * 维护两个队列：
 * - activeQueue: 当前正在执行的任务（最多 maxConcurrent 个）
 * - waitingQueue: 等待执行的任务（FIFO）
 *
 * 属性验证：属性 16（并发控制队列调度）、属性 17（并发数动态配置生效）
 */
class ConcurrentQueue {
  /**
   * @param {number} maxConcurrent - 最大并发数（默认 3）
   * @param {Function} onStart     - 任务启动回调 async (taskId, resume) => void
   * @param {Function} onStatusUpdate - 状态更新回调 async (taskId, status) => void
   */
  constructor(maxConcurrent = 3, onStart, onStatusUpdate) {
    this._maxConcurrent = maxConcurrent;
    this._activeQueue = [];   // 正在执行的任务 ID 数组
    this._waitingQueue = [];  // 等待执行的 { taskId, resume } 对象数组
    this._onStart = onStart || (() => Promise.resolve());
    this._onStatusUpdate = onStatusUpdate || (() => Promise.resolve());
  }

  /**
   * 当前活跃任务数
   * @returns {number}
   */
  get activeCount() {
    return this._activeQueue.length;
  }

  /**
   * 当前等待任务数
   * @returns {number}
   */
  get waitingCount() {
    return this._waitingQueue.length;
  }

  /**
   * 最大并发数
   * @returns {number}
   */
  get maxConcurrent() {
    return this._maxConcurrent;
  }

  /**
   * 将任务加入队列
   * 若活跃队列未满，直接启动；否则加入等待队列并更新状态为 pending。
   * @param {string}  taskId - 任务 ID
   * @param {boolean} resume - 是否以断点续传模式启动
   */
  async enqueue(taskId, resume = false) {
    if (this._activeQueue.length < this._maxConcurrent) {
      this._activeQueue.push(taskId);
      await this._onStart(taskId, resume);
    } else {
      this._waitingQueue.push({ taskId, resume });
      await this._onStatusUpdate(taskId, 'pending');
    }
  }

  /**
   * 任务完成/取消/失败时调用，从活跃队列移除并调度下一个等待任务
   * @param {string} taskId
   */
  async onTaskDone(taskId) {
    this._removeFromActive(taskId);
    await this._scheduleNext();
  }

  /**
   * 从活跃队列和等待队列中移除任务（取消/删除时使用）
   * 移除后自动调度等待队列中的下一个任务。
   * @param {string} taskId
   */
  async removeAndSchedule(taskId) {
    this._removeFromActive(taskId);
    const idx = this._waitingQueue.findIndex(item => item.taskId === taskId);
    if (idx !== -1) {
      this._waitingQueue.splice(idx, 1);
    }
    // 移除后尝试调度下一个等待任务
    await this._scheduleNext();
  }

  /**
   * 从活跃队列和等待队列中移除任务（取消/删除时使用）
   * @param {string} taskId
   */
  remove(taskId) {
    this._removeFromActive(taskId);
    const idx = this._waitingQueue.findIndex(item => item.taskId === taskId);
    if (idx !== -1) {
      this._waitingQueue.splice(idx, 1);
    }
  }

  /**
   * 检查任务是否在活跃队列中
   * @param {string} taskId
   * @returns {boolean}
   */
  isActive(taskId) {
    return this._activeQueue.includes(taskId);
  }

  /**
   * 检查任务是否在等待队列中
   * @param {string} taskId
   * @returns {boolean}
   */
  isWaiting(taskId) {
    return this._waitingQueue.some(item => item.taskId === taskId);
  }

  /**
   * 动态更新最大并发数
   * 若新并发数更大，立即调度更多等待任务；
   * 若更小，不中断已有任务，等待自然完成。
   * @param {number} newMax
   */
  async updateMaxConcurrent(newMax) {
    this._maxConcurrent = newMax;
    // 若新并发数更大，立即调度更多等待任务
    while (
      this._waitingQueue.length > 0 &&
      this._activeQueue.length < this._maxConcurrent
    ) {
      await this._scheduleNext();
    }
  }

  // ─── 私有方法 ──────────────────────────────────────────────────────────────

  /**
   * 调度等待队列中的下一个任务
   */
  async _scheduleNext() {
    if (
      this._waitingQueue.length > 0 &&
      this._activeQueue.length < this._maxConcurrent
    ) {
      const { taskId, resume } = this._waitingQueue.shift();
      this._activeQueue.push(taskId);
      await this._onStart(taskId, resume);
    }
  }

  /**
   * 从活跃队列中移除任务
   * @param {string} taskId
   */
  _removeFromActive(taskId) {
    const idx = this._activeQueue.indexOf(taskId);
    if (idx !== -1) {
      this._activeQueue.splice(idx, 1);
    }
  }
}

module.exports = ConcurrentQueue;
