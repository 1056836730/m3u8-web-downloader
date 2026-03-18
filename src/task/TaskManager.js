'use strict';

const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const { getDb, deleteLogs, runInTransaction, getAllTasks, getTaskById } = require('../database/db');
const Downloader = require('./Downloader');
const ConcurrentQueue = require('./Queue');
const config = require('../config');
const { createLogger } = require('../utils/logger');

// 任务管理器日志记录器
const logger = createLogger('TaskManager');

/**
 * 任务状态枚举
 */
const TaskStatus = {
  PENDING: 'pending',         // 等待中（在队列中等待）
  DOWNLOADING: 'downloading', // 下载中
  PAUSED: 'paused',           // 已暂停
  COMPLETED: 'completed',     // 已完成
  FAILED: 'failed',           // 失败
  CANCELLED: 'cancelled',     // 已取消
  RECOVERING: 'recovering',   // 待恢复（容器重启后）
};

/**
 * TaskManager - 任务生命周期管理器（单例）
 *
 * 负责：
 * - 任务的创建、状态更新、暂停/恢复/取消/重试/删除
 * - 并发控制（activeQueue + waitingQueue）
 * - 容器启动时的任务恢复逻辑
 * - 进度推送（通过注入的 progressPusher）
 */
class TaskManager {
  constructor() {
    // 下载器实例（每个 TaskManager 共用一个 Downloader）
    this._downloader = new Downloader();
    // 可选的进度推送器（通过 setProgressPusher 注入）
    this._progressPusher = null;
    // 并发队列（委托给 ConcurrentQueue 管理活跃/等待队列）
    this._queue = new ConcurrentQueue(
      config.maxConcurrent,
      // onStart 回调：从数据库加载任务并启动下载
      async (taskId, resume) => {
        const task = await this.getTask(taskId);
        if (task) {
          await this._startDownload(task, resume);
        }
      },
      // onStatusUpdate 回调：更新任务状态
      async (taskId, status) => {
        await this.updateTaskStatus(taskId, status);
      }
    );
  }

  /**
   * 获取单例实例
   * @returns {TaskManager}
   */
  static getInstance() {
    if (!TaskManager._instance) {
      TaskManager._instance = new TaskManager();
    }
    return TaskManager._instance;
  }

  /**
   * 初始化任务管理器
   * 将数据库中状态为 'downloading' 的任务批量更新为 'recovering'（使用事务），
   * 然后将这些任务加入调度队列，以 resume 模式重新启动下载。
   */
  async initialize() {
    try {
      const db = getDb();

      // 查询所有处于 'downloading' 状态的任务（容器重启前未完成的）
      // 使用复合索引 idx_status_created_at 加速查询
      const stmt = db.prepare("SELECT * FROM tasks WHERE status = 'downloading'");
      const interruptedTasks = [];
      while (stmt.step()) {
        interruptedTasks.push(stmt.getAsObject());
      }
      stmt.free();

      if (interruptedTasks.length === 0) {
        return;
      }

      logger.info(`发现 ${interruptedTasks.length} 个中断任务，标记为 recovering`);

      // 批量将中断任务状态更新为 'recovering'（使用事务，减少磁盘 I/O 次数）
      const taskIds = interruptedTasks.map(t => t.id);
      try {
        runInTransaction((rawRun) => {
          for (const taskId of taskIds) {
            rawRun(
              "UPDATE tasks SET status = 'recovering', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
              [taskId]
            );
          }
        });
      } catch (err) {
        logger.error('批量更新中断任务状态失败:', err.message);
        throw err;
      }

      // 将任务加入调度队列（resume 模式），并广播状态变更
      for (const task of interruptedTasks) {
        try {
          // 广播 recovering 状态（不再重复写库，状态已在事务中批量更新）
          this._broadcastStatus(task.id, TaskStatus.RECOVERING);
          // 将任务加入调度，使用 resume 模式
          await this._scheduleTask(task, true);
        } catch (err) {
          logger.error(`恢复任务 ${task.id} 失败:`, err.message);
        }
      }
    } catch (err) {
      logger.error('初始化失败:', err.message);
    }
  }

  /**
   * 创建新任务
   * @param {string} title       - 片名（可为空）
   * @param {string} episodeName - 剧集名
   * @param {string} m3u8Url     - m3u8 链接
   * @param {string} [groupId]   - 批次 ID（同一次提交的任务共享同一 groupId）
   * @returns {Promise<string>}  - 返回新任务的 taskId
   */
  async createTask(title, episodeName, m3u8Url, groupId = '') {
    const taskId = uuidv4();

    // 生成输出文件路径
    const outputPath = this._buildOutputPath(title, episodeName);

    try {
      const db = getDb();
      db.run(
        'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path, group_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [taskId, title || '', episodeName, m3u8Url, TaskStatus.PENDING, outputPath, groupId || '']
      );
    } catch (err) {
      logger.error(`创建任务失败 (${taskId}):`, err.message);
      throw err;
    }

    // 获取完整任务对象并加入调度
    const task = await this.getTask(taskId);
    await this._scheduleTask(task, false);

    return taskId;
  }

  /**
   * 暂停任务
   * @param {string} taskId
   */
  async pauseTask(taskId) {
    const task = await this.getTask(taskId);
    if (!task) {
      throw new Error(`任务不存在: ${taskId}`);
    }

    if (task.status !== TaskStatus.DOWNLOADING) {
      throw new Error(`任务当前状态为 ${task.status}，无法暂停`);
    }

    try {
      // 向 FFmpeg 进程发送 SIGSTOP 信号
      await this._downloader.pause(taskId);
      await this.updateTaskStatus(taskId, TaskStatus.PAUSED);
    } catch (err) {
      logger.error(`暂停任务 ${taskId} 失败:`, err.message);
      // 若进程已不存在，将任务标记为失败，用户可重试
      if (err.processGone) {
        await this.updateTaskStatus(taskId, TaskStatus.FAILED, err.message);
        this._queue.onTaskComplete(taskId);
      }
      throw err;
    }
  }

  /**
   * 恢复任务
   * @param {string} taskId
   */
  async resumeTask(taskId) {
    const task = await this.getTask(taskId);
    if (!task) {
      throw new Error(`任务不存在: ${taskId}`);
    }

    if (task.status !== TaskStatus.PAUSED) {
      throw new Error(`任务当前状态为 ${task.status}，无法恢复`);
    }

    try {
      // 向 FFmpeg 进程发送 SIGCONT 信号
      await this._downloader.resume(taskId);
      await this.updateTaskStatus(taskId, TaskStatus.DOWNLOADING);
    } catch (err) {
      logger.error(`恢复任务 ${taskId} 失败:`, err.message);
      // 若进程已不存在，将任务标记为失败，用户可重试
      if (err.processGone) {
        await this.updateTaskStatus(taskId, TaskStatus.FAILED, err.message);
        this._queue.onTaskComplete(taskId);
      }
      throw err;
    }
  }

  /**
   * 取消任务
   * @param {string} taskId
   */
  async cancelTask(taskId) {
    const task = await this.getTask(taskId);
    if (!task) {
      throw new Error(`任务不存在: ${taskId}`);
    }

    const cancellableStatuses = [
      TaskStatus.DOWNLOADING,
      TaskStatus.PAUSED,
      TaskStatus.PENDING,
      TaskStatus.RECOVERING,
    ];

    if (!cancellableStatuses.includes(task.status)) {
      throw new Error(`任务当前状态为 ${task.status}，无法取消`);
    }

    try {
      // 如果任务正在下载或已暂停，终止 FFmpeg 进程
      if (task.status === TaskStatus.DOWNLOADING || task.status === TaskStatus.PAUSED) {
        await this._downloader.cancel(taskId);
      }

      // 从活跃队列或等待队列中移除，并调度下一个等待任务
      await this._queue.removeAndSchedule(taskId);
      await this.updateTaskStatus(taskId, TaskStatus.CANCELLED);
    } catch (err) {
      logger.error(`取消任务 ${taskId} 失败:`, err.message);
      throw err;
    }
  }

  /**
   * 重试任务（仅限失败或已取消的任务）
   * @param {string} taskId
   */
  async retryTask(taskId) {
    const task = await this.getTask(taskId);
    if (!task) {
      throw new Error(`任务不存在: ${taskId}`);
    }

    const retryableStatuses = [TaskStatus.FAILED, TaskStatus.CANCELLED];
    if (!retryableStatuses.includes(task.status)) {
      throw new Error(`任务当前状态为 ${task.status}，无法重试`);
    }

    try {
      // 重置任务状态和进度
      const db = getDb();
      db.run(
        'UPDATE tasks SET status = ?, progress = 0, speed = \'\', eta = 0, error_message = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [TaskStatus.PENDING, taskId]
      );

      // 重新加入调度队列
      const updatedTask = await this.getTask(taskId);
      await this._scheduleTask(updatedTask, false);
    } catch (err) {
      logger.error(`重试任务 ${taskId} 失败:`, err.message);
      throw err;
    }
  }

  /**
   * 删除任务
   * 若任务状态为 'completed'，同时删除对应的 MP4 文件
   * @param {string} taskId
   */
  async deleteTask(taskId, { deleteFile = true } = {}) {
    const task = await this.getTask(taskId);
    if (!task) {
      throw new Error(`任务不存在: ${taskId}`);
    }

    // 如果任务正在进行中，先取消
    const activeStatuses = [TaskStatus.DOWNLOADING, TaskStatus.PAUSED, TaskStatus.RECOVERING];
    if (activeStatuses.includes(task.status)) {
      try {
        await this._downloader.cancel(taskId);
      } catch (err) {
        // 忽略取消失败（进程可能已不存在）
        logger.warn(`删除前取消任务 ${taskId} 失败（已忽略）:`, err.message);
      }
    }

    // 从队列中移除并调度下一个任务
    await this._queue.removeAndSchedule(taskId);

    // 如果任务已完成且调用方要求删除文件，删除对应的 MP4 文件
    if (deleteFile && task.status === TaskStatus.COMPLETED) {
      const outputPath = task.output_path;
      if (outputPath && fs.existsSync(outputPath)) {
        try {
          fs.unlinkSync(outputPath);
          logger.info(`已删除视频文件: ${outputPath}`);
        } catch (err) {
          logger.error(`删除视频文件失败 (${outputPath}):`, err.message);
        }
      }
    }

    // 从数据库删除任务记录及其日志（需求 9.4），使用事务保证原子性
    try {
      runInTransaction((rawRun) => {
        // 先删除该任务的所有日志，再删除任务本身（外键顺序）
        rawRun('DELETE FROM task_logs WHERE task_id = ?', [taskId]);
        rawRun('DELETE FROM tasks WHERE id = ?', [taskId]);
      });
    } catch (err) {
      logger.error(`从数据库删除任务 ${taskId} 失败:`, err.message);
      throw err;
    }
  }

  /**
   * 获取所有任务列表（按创建时间倒序）
   * 使用 db.getAllTasks() 预编译语句缓存，避免重复解析 SQL
   * @returns {Promise<Array>}
   */
  async getTasks() {
    try {
      return getAllTasks().map(row => this._mapTaskRow(row));
    } catch (err) {
      logger.error('获取任务列表失败:', err.message);
      return [];
    }
  }

  /**
   * 获取单个任务
   * 使用 db.getTaskById() 预编译语句缓存，避免重复解析 SQL
   * @param {string} taskId
   * @returns {Promise<object|null>}
   */
  async getTask(taskId) {
    try {
      const row = getTaskById(taskId);
      return row ? this._mapTaskRow(row) : null;
    } catch (err) {
      logger.error(`获取任务 ${taskId} 失败:`, err.message);
      return null;
    }
  }

  /**
   * 更新任务进度
   * 进度更新属于高频操作（每秒多次），使用延迟持久化降低磁盘 I/O 开销。
   * @param {string} taskId
   * @param {number} progress - 进度百分比（0-100）
   * @param {string} speed    - 下载速度字符串（如 "2.5 MB/s"）
   * @param {number} eta      - 预计剩余时间（秒）
   */
  async updateTaskProgress(taskId, progress, speed, eta) {
    try {
      const db = getDb();
      // 进度更新使用延迟持久化（{ immediate: false }），
      // 500ms 内的多次进度更新合并为一次磁盘写入
      db.run(
        'UPDATE tasks SET progress = ?, speed = ?, eta = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [progress, speed, eta, taskId],
        { immediate: false }
      );
    } catch (err) {
      logger.error(`更新任务进度 ${taskId} 失败:`, err.message);
    }
  }

  /**
   * 更新任务状态
   * @param {string} taskId
   * @param {string} status       - 新状态
   * @param {string} [errorMessage] - 错误信息（可选）
   */
  async updateTaskStatus(taskId, status, errorMessage) {
    try {
      const db = getDb();
      if (errorMessage !== undefined) {
        db.run(
          'UPDATE tasks SET status = ?, error_message = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
          [status, errorMessage, taskId]
        );
      } else {
        db.run(
          'UPDATE tasks SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
          [status, taskId]
        );
      }

      // 广播状态变更消息
      this._broadcastStatus(taskId, status);
    } catch (err) {
      logger.error(`更新任务状态 ${taskId} 失败:`, err.message);
    }
  }

  /**
   * 注入进度推送器
   * @param {object} pusher - 实现了 broadcast(message) 方法的对象
   */
  setProgressPusher(pusher) {
    this._progressPusher = pusher;
  }

  /**
   * 动态更新最大并发数
   * 若新并发数更大，立即调度更多等待任务；
   * 若更小，不中断已有任务，等待自然完成。
   * @param {number} newMax
   */
  async updateMaxConcurrent(newMax) {
    await this._queue.updateMaxConcurrent(newMax);
  }

  /**
   * 优雅关闭任务管理器
   * 取消所有正在下载或已暂停的任务，将其状态持久化为 'recovering'，
   * 以便下次启动时自动恢复。使用事务批量更新，减少磁盘 I/O 次数。
   */
  async shutdown() {
    const db = getDb();
    // 查询所有活跃任务（下载中、已暂停、待恢复）
    // 使用复合索引 idx_status_created_at 加速 IN 查询
    const stmt = db.prepare(
      "SELECT id, status FROM tasks WHERE status IN ('downloading', 'paused', 'recovering')"
    );
    const activeTasks = [];
    while (stmt.step()) {
      activeTasks.push(stmt.getAsObject());
    }
    stmt.free();

    if (activeTasks.length === 0) return;

    logger.info(`优雅关闭：取消 ${activeTasks.length} 个活跃任务并标记为 recovering`);

    // 先终止所有 FFmpeg 进程
    for (const task of activeTasks) {
      try {
        // 终止 FFmpeg 进程（如果存在）
        await this._downloader.cancel(task.id);
      } catch (err) {
        // 进程可能已不存在，忽略错误
        logger.warn(`关闭时取消任务 ${task.id} 失败（已忽略）:`, err.message);
      }
    }

    // 批量将状态标记为 recovering（使用事务，一次磁盘写入）
    try {
      runInTransaction((rawRun) => {
        for (const task of activeTasks) {
          rawRun(
            "UPDATE tasks SET status = 'recovering', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            [task.id]
          );
        }
      });
    } catch (err) {
      logger.error('批量更新关闭状态失败:', err.message);
    }
  }

  // ─── 私有方法 ────────────────────────────────────────────────────────────────

  /**
   * 将任务加入调度队列
   * 若活跃队列未满，直接启动；否则加入等待队列。
   * @param {object}  task    - 任务对象
   * @param {boolean} resume  - 是否以断点续传模式启动
   */
  async _scheduleTask(task, resume) {
    await this._queue.enqueue(task.id, resume);
  }

  /**
   * 启动下载任务
   * @param {object}  task   - 任务对象
   * @param {boolean} resume - 是否以断点续传模式启动
   */
  async _startDownload(task, resume) {
    // 更新状态为 downloading
    await this.updateTaskStatus(task.id, TaskStatus.DOWNLOADING);

    const self = this;

    try {
      await this._downloader.download({
        taskId: task.id,
        m3u8Url: task.m3u8_url,
        outputPath: task.output_path,
        resume,

        // 进度回调
        onProgress: async (progress, speed, eta) => {
          await self.updateTaskProgress(task.id, progress, speed, eta);

          // 广播进度消息
          if (self._progressPusher) {
            try {
              self._progressPusher.broadcast({
                type: 'progress',
                taskId: task.id,
                data: { progress, speed, eta },
              });
            } catch (err) {
              logger.error(`广播进度失败 (${task.id}):`, err.message);
            }
          }
        },

        // 完成回调
        onComplete: async () => {
          // 完成时强制进度更新为 100%
          await self.updateTaskProgress(task.id, 100, '', 0);
          if (self._progressPusher) {
            self._progressPusher.broadcast({
              type: 'progress',
              taskId: task.id,
              data: { progress: 100, speed: '', eta: 0 },
            });
          }
          await self.updateTaskStatus(task.id, TaskStatus.COMPLETED);
          await self._queue.onTaskDone(task.id);
        },

        // 错误回调
        onError: async (errorMessage) => {
          await self.updateTaskStatus(task.id, TaskStatus.FAILED, errorMessage);
          await self._queue.onTaskDone(task.id);
        },
      });
    } catch (err) {
      // 启动下载本身失败（如 FFmpeg 不存在）
      logger.error(`启动下载失败 (${task.id}):`, err.message);
      await this.updateTaskStatus(task.id, TaskStatus.FAILED, err.message);
      await this._queue.onTaskDone(task.id);
    }
  }

  /**
   * 广播状态变更消息
   * @param {string} taskId
   * @param {string} status
   */
  _broadcastStatus(taskId, status) {
    if (this._progressPusher) {
      try {
        this._progressPusher.broadcast({
          type: 'status',
          taskId,
          data: { status },
        });
      } catch (err) {
        logger.error(`广播状态失败 (${taskId}):`, err.message);
      }
    }
  }

  /**
   * 净化文件名，移除路径遍历字符和危险特殊字符
   * 防止通过 title/episodeName 构造 ../../etc/passwd 等路径
   * @param {string} name - 原始文件名片段
   * @returns {string} 净化后的安全文件名片段
   */
  _sanitizeFilename(name) {
    if (!name || typeof name !== 'string') return 'unknown';
    return name
      // 移除路径分隔符（防止路径遍历）
      .replace(/[/\\]/g, '_')
      // 移除 null 字节（防止截断攻击）
      .replace(/\0/g, '')
      // 移除其他危险字符（冒号、星号、问号、引号、尖括号、管道符）
      .replace(/[:<>"|?*]/g, '_')
      // 移除前导点（防止隐藏文件或相对路径 ..）
      .replace(/^\.+/, '')
      .trim() || 'unknown';
  }

  /**
   * 根据片名和剧集名生成输出文件路径
   * - 若 title 非空且与 episodeName 不同：{title}_{episodeName}.mp4
   * - 否则：{episodeName}.mp4
   * 文件名经过净化，防止路径遍历攻击
   * @param {string} title
   * @param {string} episodeName
   * @returns {string}
   */
  _buildOutputPath(title, episodeName) {
    // 净化文件名片段，防止路径遍历
    const safeTitle = this._sanitizeFilename(title);
    const safeEpisode = this._sanitizeFilename(episodeName);

    // 有片名时，在下载目录下创建以片名命名的子文件夹
    const subDir = (title && title.trim())
      ? path.join(config.downloadDir, safeTitle)
      : config.downloadDir;

    const filename = `${safeEpisode}.mp4`;

    // 最终路径安全校验：确保生成的路径在下载目录内
    const outputPath = path.join(subDir, filename);
    const resolvedOutput = path.resolve(outputPath);
    const resolvedDownloadDir = path.resolve(config.downloadDir);
    if (!resolvedOutput.startsWith(resolvedDownloadDir + path.sep) &&
        resolvedOutput !== resolvedDownloadDir) {
      logger.warn(`检测到路径遍历尝试，使用安全回退路径 (title=${title}, episode=${episodeName})`);
      return path.join(config.downloadDir, 'unknown.mp4');
    }

    // 子文件夹不存在时自动创建
    if (!fs.existsSync(subDir)) {
      fs.mkdirSync(subDir, { recursive: true });
    }

    return outputPath;
  }

  /**
   * 将数据库行对象映射为标准任务对象（驼峰命名）
   * @param {object} row
   * @returns {object}
   */
  _mapTaskRow(row) {
    return {
      id: row.id,
      title: row.title,
      episodeName: row.episode_name,
      m3u8_url: row.m3u8_url,
      status: row.status,
      progress: row.progress || 0,
      speed: row.speed || '',
      eta: row.eta || 0,
      output_path: row.output_path,
      errorMessage: row.error_message || null,
      groupId: row.group_id || '',
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}

// 单例静态属性
TaskManager._instance = null;

module.exports = TaskManager;
module.exports.TaskStatus = TaskStatus;
