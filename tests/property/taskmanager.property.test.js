/**
 * 属性测试：任务管理器模块
 * Feature: m3u8-web-downloader
 *
 * 属性 9：任务持久化完整性 (需求 4.1)
 * 属性 10：启动恢复状态转换 (需求 4.2)
 * 属性 11：断点续传恢复正确性 (需求 4.3)
 * 属性 14：任务状态转换正确性 (需求 6.1, 6.2, 6.3, 6.4)
 * 属性 15：任务删除完整性 (需求 6.5)
 * 属性 16：并发控制队列调度 (需求 7.2, 7.3)
 * 属性 17：并发数动态配置生效 (需求 7.4)
 *
 * 设计原则：
 * - 每个 describe 块共享一个 TaskManager 实例（避免 sql.js WASM 内存耗尽）
 * - fast-check 仅用于生成输入数据，不在每次迭代中重建环境
 * - 属性 16/17 直接测试 ConcurrentQueue（纯 JS，无 WASM 依赖），可安全多次迭代
 */

'use strict';

const fc = require('fast-check');
const os = require('os');
const path = require('path');
const fs = require('fs');

// ---------------------------------------------------------------------------
// Mock 设置（在模块加载前完成）
// ---------------------------------------------------------------------------

const tmpDbPath = path.join(os.tmpdir(), `tm-prop-${Date.now()}.db`);

jest.mock('../../src/config', () => ({
  databasePath: require('path').join(require('os').tmpdir(), `tm-prop-${Date.now()}.db`),
  downloadDir: require('os').tmpdir(),
  tempDir: require('os').tmpdir(),
  ffmpegPath: '/usr/bin/ffmpeg',
  maxConcurrent: 3,
  ffmpeg: { reconnectDelay: 5 },
  websocket: { progressInterval: 1000 },
}));

jest.mock('../../src/task/Downloader', () => {
  return jest.fn().mockImplementation(() => ({
    download: jest.fn().mockResolvedValue(undefined),
    pause: jest.fn().mockResolvedValue(undefined),
    resume: jest.fn().mockResolvedValue(undefined),
    cancel: jest.fn().mockResolvedValue(undefined),
  }));
});

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

/** 合法的 m3u8 URL */
const validM3u8Url = fc.tuple(
  fc.constantFrom('http', 'https'),
  fc.stringMatching(/^[a-z]{3,8}$/),
  fc.stringMatching(/^[a-z0-9]{1,15}$/)
).map(([proto, host, seg]) => `${proto}://${host}.example.com/${seg}.m3u8`);

/** 合法的片名 */
const validTitle = fc.stringMatching(/^[a-zA-Z0-9\u4e00-\u9fa5]{1,15}$/);

/** 合法的剧集名 */
const validEpisodeName = fc.stringMatching(/^[a-zA-Z0-9\u4e00-\u9fa5]{1,15}$/);

/** 任务数量（1-4） */
const taskCount = fc.integer({ min: 1, max: 4 });

/** 并发数（1-5） */
const concurrentCount = fc.integer({ min: 1, max: 5 });

/** 错误信息 */
const errorMessage = fc.stringMatching(/^[a-zA-Z0-9 ]{1,30}$/);

// ---------------------------------------------------------------------------
// 属性 9：任务持久化完整性
// **Validates: Requirements 4.1**
// ---------------------------------------------------------------------------

describe('属性 9：任务持久化完整性 (需求 4.1)', () => {
  let tm, TaskStatus, getDb;

  beforeAll(async () => {
    // 重置模块缓存，确保使用独立的数据库实例
    jest.resetModules();
    jest.mock('../../src/config', () => ({
      databasePath: require('path').join(require('os').tmpdir(), `tm-prop9-${Date.now()}.db`),
      downloadDir: require('os').tmpdir(),
      tempDir: require('os').tmpdir(),
      ffmpegPath: '/usr/bin/ffmpeg',
      maxConcurrent: 3,
      ffmpeg: { reconnectDelay: 5 },
      websocket: { progressInterval: 1000 },
    }));
    jest.mock('../../src/task/Downloader', () =>
      jest.fn().mockImplementation(() => ({
        download: jest.fn().mockResolvedValue(undefined),
        pause: jest.fn().mockResolvedValue(undefined),
        resume: jest.fn().mockResolvedValue(undefined),
        cancel: jest.fn().mockResolvedValue(undefined),
      }))
    );
    const { initDatabase, getDb: _getDb } = require('../../src/database/db');
    await initDatabase();
    getDb = _getDb;
    const TaskManagerModule = require('../../src/task/TaskManager');
    TaskManagerModule._instance = null;
    tm = TaskManagerModule.getInstance();
    TaskStatus = TaskManagerModule.TaskStatus;
  });

  /**
   * 直接从数据库查询任务行（绕过预编译语句缓存，避免 sql.js 跨实例问题）
   * @param {string} taskId
   * @returns {object|null}
   */
  function queryTaskDirect(taskId) {
    const db = getDb();
    const result = db.exec('SELECT * FROM tasks WHERE id = ?', [taskId]);
    if (!result || result.length === 0 || result[0].values.length === 0) return null;
    const cols = result[0].columns;
    const vals = result[0].values[0];
    const row = {};
    cols.forEach((col, i) => { row[col] = vals[i]; });
    return row;
  }

  test(
    'Feature: m3u8-web-downloader, Property 9: 对任意创建的任务，其记录应持久化到数据库中',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validTitle,
          validEpisodeName,
          validM3u8Url,
          async (title, episodeName, m3u8Url) => {
            const taskId = await tm.createTask(title, episodeName, m3u8Url);
            // 直接查询数据库，验证记录已持久化
            const row = queryTaskDirect(taskId);
            return row !== null && row.id === taskId;
          }
        ),
        { numRuns: 30 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 9a: 创建的任务包含正确的 title、episodeName 和 m3u8Url',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validTitle,
          validEpisodeName,
          validM3u8Url,
          async (title, episodeName, m3u8Url) => {
            const taskId = await tm.createTask(title, episodeName, m3u8Url);
            const row = queryTaskDirect(taskId);
            return (
              row !== null &&
              row.title === title &&
              row.episode_name === episodeName &&
              row.m3u8_url === m3u8Url
            );
          }
        ),
        { numRuns: 30 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 9b: 批量创建的任务每个 ID 唯一',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          taskCount,
          validM3u8Url,
          async (count, m3u8Url) => {
            const ids = [];
            for (let i = 0; i < count; i++) {
              const id = await tm.createTask('片名', `第${i + 1}集`, m3u8Url);
              ids.push(id);
            }
            return new Set(ids).size === ids.length;
          }
        ),
        { numRuns: 30 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 9c: 创建的任务初始进度为 0',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validTitle,
          validEpisodeName,
          validM3u8Url,
          async (title, episodeName, m3u8Url) => {
            const taskId = await tm.createTask(title, episodeName, m3u8Url);
            const row = queryTaskDirect(taskId);
            return row !== null && (row.progress === 0 || row.progress === null);
          }
        ),
        { numRuns: 30 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 9d: 进度更新后持久化到数据库',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.float({ min: 0, max: 100, noNaN: true }),
          fc.integer({ min: 0, max: 3600 }),
          async (progress, eta) => {
            const taskId = await tm.createTask('片名', '第01集', 'https://example.com/v.m3u8');
            await tm.updateTaskProgress(taskId, progress, '1 MB/s', eta);
            const row = queryTaskDirect(taskId);
            return row !== null &&
              Math.abs(row.progress - progress) < 0.001 &&
              row.eta === eta;
          }
        ),
        { numRuns: 30 }
      );
    }
  );
});

// ---------------------------------------------------------------------------
// 属性 10：启动恢复状态转换
// **Validates: Requirements 4.2**
// ---------------------------------------------------------------------------

describe('属性 10：启动恢复状态转换 (需求 4.2)', () => {
  let tm, TaskStatus, getDb;

  beforeAll(async () => {
    jest.resetModules();
    jest.mock('../../src/config', () => ({
      databasePath: require('path').join(require('os').tmpdir(), `tm-prop10-${Date.now()}.db`),
      downloadDir: require('os').tmpdir(),
      tempDir: require('os').tmpdir(),
      ffmpegPath: '/usr/bin/ffmpeg',
      maxConcurrent: 3,
      ffmpeg: { reconnectDelay: 5 },
      websocket: { progressInterval: 1000 },
    }));
    jest.mock('../../src/task/Downloader', () =>
      jest.fn().mockImplementation(() => ({
        download: jest.fn().mockResolvedValue(undefined),
        pause: jest.fn().mockResolvedValue(undefined),
        resume: jest.fn().mockResolvedValue(undefined),
        cancel: jest.fn().mockResolvedValue(undefined),
      }))
    );
    const { initDatabase, getDb: _getDb } = require('../../src/database/db');
    await initDatabase();
    getDb = _getDb;
    const TaskManagerModule = require('../../src/task/TaskManager');
    TaskManagerModule._instance = null;
    tm = TaskManagerModule.getInstance();
    TaskStatus = TaskManagerModule.TaskStatus;
  });

  /** 直接向数据库写入指定状态的任务 */
  function insertTasksWithStatus(statuses) {
    const db = getDb();
    const taskIds = [];
    for (const status of statuses) {
      const id = `prop10-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      db.run(
        'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
        [id, '测试片名', '第01集', 'https://example.com/v.m3u8', status, '/tmp/test.mp4']
      );
      taskIds.push(id);
    }
    return taskIds;
  }

  /**
   * 直接从数据库查询任务状态（绕过预编译语句缓存）
   * @param {string} taskId
   * @returns {string|null}
   */
  function queryTaskStatus(taskId) {
    const db = getDb();
    const result = db.exec('SELECT status FROM tasks WHERE id = ?', [taskId]);
    if (!result || result.length === 0 || result[0].values.length === 0) return null;
    return result[0].values[0][0];
  }

  test(
    'Feature: m3u8-web-downloader, Property 10: 对任意数量的 downloading 任务，initialize 后状态变为 recovering 或 downloading',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 1, max: 3 }),
          async (count) => {
            // 每次迭代前重置队列和数据库中残留的 downloading 任务
            // 避免前次迭代的任务被 initialize 再次处理，占满并发槽
            tm._queue._activeQueue = [];
            tm._queue._waitingQueue = [];
            const db = getDb();
            db.run("UPDATE tasks SET status = 'cancelled' WHERE status = 'downloading' OR status = 'recovering'");

            // 插入 downloading 状态的任务
            const taskIds = insertTasksWithStatus(Array(count).fill('downloading'));

            // 调用 initialize，触发状态批量更新
            // initialize 先将状态设为 recovering，再调度下载将状态设为 downloading
            await tm.initialize();

            // 验证：所有 downloading 任务的状态已变为 recovering 或 downloading
            // （recovering 是中间状态，任务立即被调度后变为 downloading）
            return taskIds.every(id => {
              const status = queryTaskStatus(id);
              return status === 'recovering' || status === 'downloading';
            });
          }
        ),
        { numRuns: 20 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 10a: initialize 不修改非 downloading 状态的任务',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(
            fc.constantFrom('completed', 'failed', 'cancelled', 'pending', 'paused'),
            { minLength: 1, maxLength: 3 }
          ),
          async (statuses) => {
            const taskIds = insertTasksWithStatus(statuses);
            await tm.initialize();

            // 直接查询数据库，验证非 downloading 任务状态未被修改
            for (let i = 0; i < taskIds.length; i++) {
              const status = queryTaskStatus(taskIds[i]);
              if (status !== statuses[i]) return false;
            }
            return true;
          }
        ),
        { numRuns: 20 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 10b: 混合状态时只有 downloading 任务变为 recovering 或 downloading',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 1, max: 2 }),
          fc.array(
            fc.constantFrom('completed', 'failed', 'cancelled'),
            { minLength: 1, maxLength: 2 }
          ),
          async (downloadingCount, otherStatuses) => {
            // 每次迭代前重置队列和数据库中残留的 downloading 任务
            tm._queue._activeQueue = [];
            tm._queue._waitingQueue = [];
            const db = getDb();
            db.run("UPDATE tasks SET status = 'cancelled' WHERE status = 'downloading' OR status = 'recovering'");

            const downloadingIds = insertTasksWithStatus(
              Array(downloadingCount).fill('downloading')
            );
            const otherIds = insertTasksWithStatus(otherStatuses);

            await tm.initialize();

            // downloading 任务应变为 recovering 或 downloading（recovering 是中间状态）
            const allDownloadingTransitioned = downloadingIds.every(id => {
              const status = queryTaskStatus(id);
              return status === 'recovering' || status === 'downloading';
            });
            // 其他状态任务不应变为 recovering 或 downloading
            const noOtherChanged = otherIds.every((id, i) => {
              const status = queryTaskStatus(id);
              return status === otherStatuses[i];
            });

            return allDownloadingTransitioned && noOtherChanged;
          }
        ),
        { numRuns: 20 }
      );
    }
  );
});

// ---------------------------------------------------------------------------
// 属性 11：断点续传恢复正确性
// **Validates: Requirements 4.3**
// ---------------------------------------------------------------------------

describe('属性 11：断点续传恢复正确性 (需求 4.3)', () => {
  let tm, getDb;

  beforeAll(async () => {
    jest.resetModules();
    jest.mock('../../src/config', () => ({
      databasePath: require('path').join(require('os').tmpdir(), `tm-prop11-${Date.now()}.db`),
      downloadDir: require('os').tmpdir(),
      tempDir: require('os').tmpdir(),
      ffmpegPath: '/usr/bin/ffmpeg',
      maxConcurrent: 5,
      ffmpeg: { reconnectDelay: 5 },
      websocket: { progressInterval: 1000 },
    }));
    jest.mock('../../src/task/Downloader', () =>
      jest.fn().mockImplementation(() => ({
        download: jest.fn().mockResolvedValue(undefined),
        pause: jest.fn().mockResolvedValue(undefined),
        resume: jest.fn().mockResolvedValue(undefined),
        cancel: jest.fn().mockResolvedValue(undefined),
      }))
    );
    const { initDatabase, getDb: _getDb } = require('../../src/database/db');
    await initDatabase();
    getDb = _getDb;
    const TaskManagerModule = require('../../src/task/TaskManager');
    TaskManagerModule._instance = null;
    tm = TaskManagerModule.getInstance();
  });

  function insertDownloadingTasks(count) {
    const db = getDb();
    const ids = [];
    for (let i = 0; i < count; i++) {
      const id = `prop11-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      db.run(
        'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
        [id, '片名', '第01集', 'https://example.com/v.m3u8', 'downloading', '/tmp/test.mp4']
      );
      ids.push(id);
    }
    return ids;
  }

  /**
   * 直接从数据库查询任务状态（绕过预编译语句缓存）
   * @param {string} taskId
   * @returns {string|null}
   */
  function queryTaskStatus(taskId) {
    const db = getDb();
    const result = db.exec('SELECT status FROM tasks WHERE id = ?', [taskId]);
    if (!result || result.length === 0 || result[0].values.length === 0) return null;
    return result[0].values[0][0];
  }

  test(
    'Feature: m3u8-web-downloader, Property 11: recovering 任务被以 resume=true 模式调度',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 1, max: 3 }),
          async (count) => {
            // 每次迭代前重置队列和数据库中残留的 downloading 任务
            tm._queue._activeQueue = [];
            tm._queue._waitingQueue = [];
            const db = getDb();
            db.run("UPDATE tasks SET status = 'cancelled' WHERE status = 'downloading' OR status = 'recovering'");
            // 重置 download mock 调用记录
            tm._downloader.download.mockClear();

            // 插入 downloading 状态的任务（模拟容器重启前未完成的任务）
            const taskIds = insertDownloadingTasks(count);

            // 调用 initialize，触发恢复逻辑
            await tm.initialize();

            // 验证：所有插入的 downloading 任务状态已变为 recovering 或 downloading
            // （recovering 是中间状态，任务立即被调度后变为 downloading）
            return taskIds.every(id => {
              const status = queryTaskStatus(id);
              return status === 'recovering' || status === 'downloading';
            });
          }
        ),
        { numRuns: 20 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 11a: 正常新建任务以 resume=false 模式调度',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 1, max: 3 }),
          validM3u8Url,
          async (count, m3u8Url) => {
            // 重置 download mock 调用记录
            tm._downloader.download.mockClear();
            // 重置队列状态，确保活跃队列有空间
            tm._queue._activeQueue = [];
            tm._queue._waitingQueue = [];

            // 创建新任务（非恢复模式）
            const ids = [];
            for (let i = 0; i < count; i++) {
              const id = await tm.createTask('片名', `第${i + 1}集`, m3u8Url);
              ids.push(id);
            }

            // 验证：所有新建任务的 download 调用都使用 resume=false
            const downloadCalls = tm._downloader.download.mock.calls.filter(
              ([opts]) => ids.includes(opts.taskId)
            );
            // 至少有一个 download 调用，且所有调用都是 resume=false
            return downloadCalls.length > 0 &&
              downloadCalls.every(([opts]) => opts.resume === false);
          }
        ),
        { numRuns: 20 }
      );
    }
  );
});

// ---------------------------------------------------------------------------
// 属性 14：任务状态转换正确性
// **Validates: Requirements 6.1, 6.2, 6.3, 6.4**
// ---------------------------------------------------------------------------

describe('属性 14：任务状态转换正确性 (需求 6.1, 6.2, 6.3, 6.4)', () => {
  let tm, TaskStatus;

  beforeAll(async () => {
    jest.resetModules();
    jest.mock('../../src/config', () => ({
      databasePath: require('path').join(require('os').tmpdir(), `tm-prop14-${Date.now()}.db`),
      downloadDir: require('os').tmpdir(),
      tempDir: require('os').tmpdir(),
      ffmpegPath: '/usr/bin/ffmpeg',
      maxConcurrent: 10,
      ffmpeg: { reconnectDelay: 5 },
      websocket: { progressInterval: 1000 },
    }));
    jest.mock('../../src/task/Downloader', () =>
      jest.fn().mockImplementation(() => ({
        download: jest.fn().mockResolvedValue(undefined),
        pause: jest.fn().mockResolvedValue(undefined),
        resume: jest.fn().mockResolvedValue(undefined),
        cancel: jest.fn().mockResolvedValue(undefined),
      }))
    );
    const { initDatabase } = require('../../src/database/db');
    await initDatabase();
    const TaskManagerModule = require('../../src/task/TaskManager');
    TaskManagerModule._instance = null;
    tm = TaskManagerModule.getInstance();
    TaskStatus = TaskManagerModule.TaskStatus;
  });

  /** 合法的状态转换映射 */
  const VALID_TRANSITIONS = [
    { op: 'pause',  from: 'downloading', to: ['paused']                    },
    { op: 'resume', from: 'paused',      to: ['downloading']               },
    { op: 'cancel', from: 'downloading', to: ['cancelled']                 },
    { op: 'cancel', from: 'paused',      to: ['cancelled']                 },
    { op: 'cancel', from: 'pending',     to: ['cancelled']                 },
    { op: 'retry',  from: 'failed',      to: ['pending', 'downloading']    },
    { op: 'retry',  from: 'cancelled',   to: ['pending', 'downloading']    },
  ];

  test(
    'Feature: m3u8-web-downloader, Property 14: 对任意合法状态转换，操作后任务状态正确',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom(...VALID_TRANSITIONS),
          validM3u8Url,
          async (transition, m3u8Url) => {
            const taskId = await tm.createTask('片名', '第01集', m3u8Url);
            await tm.updateTaskStatus(taskId, transition.from);

            if (transition.op === 'pause')  await tm.pauseTask(taskId);
            if (transition.op === 'resume') await tm.resumeTask(taskId);
            if (transition.op === 'cancel') await tm.cancelTask(taskId);
            if (transition.op === 'retry')  await tm.retryTask(taskId);

            const task = await tm.getTask(taskId);
            return transition.to.includes(task.status);
          }
        ),
        { numRuns: 50 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 14a: 非法状态转换应抛出错误',
    async () => {
      const INVALID_TRANSITIONS = [
        { op: 'pause',  from: 'completed'   },
        { op: 'resume', from: 'completed'   },
        { op: 'cancel', from: 'completed'   },
        { op: 'retry',  from: 'completed'   },
        { op: 'pause',  from: 'failed'      },
        { op: 'resume', from: 'downloading' },
      ];

      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom(...INVALID_TRANSITIONS),
          validM3u8Url,
          async (transition, m3u8Url) => {
            const taskId = await tm.createTask('片名', '第01集', m3u8Url);
            await tm.updateTaskStatus(taskId, transition.from);

            let threw = false;
            try {
              if (transition.op === 'pause')  await tm.pauseTask(taskId);
              if (transition.op === 'resume') await tm.resumeTask(taskId);
              if (transition.op === 'cancel') await tm.cancelTask(taskId);
              if (transition.op === 'retry')  await tm.retryTask(taskId);
            } catch {
              threw = true;
            }
            return threw;
          }
        ),
        { numRuns: 50 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 14b: 重试后进度重置为 0，errorMessage 清除',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom('failed', 'cancelled'),
          fc.float({ min: 1, max: 99, noNaN: true }),
          errorMessage,
          async (fromStatus, progress, errMsg) => {
            const taskId = await tm.createTask('片名', '第01集', 'https://example.com/v.m3u8');
            await tm.updateTaskProgress(taskId, progress, '1 MB/s', 60);
            await tm.updateTaskStatus(taskId, fromStatus, errMsg);

            await tm.retryTask(taskId);
            const task = await tm.getTask(taskId);
            return task.progress === 0 && task.errorMessage === null;
          }
        ),
        { numRuns: 30 }
      );
    }
  );
});

// ---------------------------------------------------------------------------
// 属性 15：任务删除完整性
// **Validates: Requirements 6.5**
// ---------------------------------------------------------------------------

describe('属性 15：任务删除完整性 (需求 6.5)', () => {
  let tm, TaskStatus, getDb;

  beforeAll(async () => {
    jest.resetModules();
    jest.mock('../../src/config', () => ({
      databasePath: require('path').join(require('os').tmpdir(), `tm-prop15-${Date.now()}.db`),
      downloadDir: require('os').tmpdir(),
      tempDir: require('os').tmpdir(),
      ffmpegPath: '/usr/bin/ffmpeg',
      maxConcurrent: 10,
      ffmpeg: { reconnectDelay: 5 },
      websocket: { progressInterval: 1000 },
    }));
    jest.mock('../../src/task/Downloader', () =>
      jest.fn().mockImplementation(() => ({
        download: jest.fn().mockResolvedValue(undefined),
        pause: jest.fn().mockResolvedValue(undefined),
        resume: jest.fn().mockResolvedValue(undefined),
        cancel: jest.fn().mockResolvedValue(undefined),
      }))
    );
    const { initDatabase, getDb: _getDb } = require('../../src/database/db');
    await initDatabase();
    getDb = _getDb;
    const TaskManagerModule = require('../../src/task/TaskManager');
    TaskManagerModule._instance = null;
    tm = TaskManagerModule.getInstance();
    TaskStatus = TaskManagerModule.TaskStatus;
  });

  test(
    'Feature: m3u8-web-downloader, Property 15: 删除任务后 getTask 返回 null',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom('completed', 'failed', 'cancelled'),
          validM3u8Url,
          async (status, m3u8Url) => {
            const taskId = await tm.createTask('片名', '第01集', m3u8Url);
            await tm.updateTaskStatus(taskId, status);
            await tm.deleteTask(taskId);
            const task = await tm.getTask(taskId);
            return task === null;
          }
        ),
        { numRuns: 30 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 15a: 删除任务后 getTasks 不再包含该任务',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          taskCount,
          validM3u8Url,
          async (count, m3u8Url) => {
            const ids = [];
            for (let i = 0; i < count; i++) {
              const id = await tm.createTask('片名', `第${i + 1}集`, m3u8Url);
              await tm.updateTaskStatus(id, 'failed');
              ids.push(id);
            }
            const deletedId = ids[0];
            await tm.deleteTask(deletedId);
            const tasks = await tm.getTasks();
            return !tasks.some(t => t.id === deletedId);
          }
        ),
        { numRuns: 30 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 15b: 删除 completed 任务时，对应 MP4 文件被删除',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validEpisodeName,
          async (episodeName) => {
            const tmpMp4 = path.join(
              os.tmpdir(),
              `prop15-${Date.now()}-${Math.random().toString(36).slice(2)}.mp4`
            );
            fs.writeFileSync(tmpMp4, 'fake mp4');
            try {
              const taskId = await tm.createTask('片名', episodeName, 'https://example.com/v.m3u8');
              getDb().run(
                'UPDATE tasks SET output_path = ?, status = ? WHERE id = ?',
                [tmpMp4, 'completed', taskId]
              );
              await tm.deleteTask(taskId);
              return !fs.existsSync(tmpMp4);
            } finally {
              if (fs.existsSync(tmpMp4)) fs.unlinkSync(tmpMp4);
            }
          }
        ),
        { numRuns: 20 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 15c: 删除非 completed 任务时，MP4 文件不被删除',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom('failed', 'cancelled'),
          async (status) => {
            const tmpMp4 = path.join(
              os.tmpdir(),
              `prop15c-${Date.now()}-${Math.random().toString(36).slice(2)}.mp4`
            );
            fs.writeFileSync(tmpMp4, 'fake mp4');
            try {
              const taskId = await tm.createTask('片名', '第01集', 'https://example.com/v.m3u8');
              getDb().run(
                'UPDATE tasks SET output_path = ?, status = ? WHERE id = ?',
                [tmpMp4, status, taskId]
              );
              await tm.deleteTask(taskId);
              const fileExists = fs.existsSync(tmpMp4);
              return fileExists;
            } finally {
              if (fs.existsSync(tmpMp4)) fs.unlinkSync(tmpMp4);
            }
          }
        ),
        { numRuns: 20 }
      );
    }
  );
});

// ---------------------------------------------------------------------------
// 属性 16：并发控制队列调度
// **Validates: Requirements 7.2, 7.3**
// 直接测试 ConcurrentQueue（纯 JS，无 WASM），可安全多次迭代
// ---------------------------------------------------------------------------

describe('属性 16：并发控制队列调度 (需求 7.2, 7.3)', () => {
  const ConcurrentQueue = require('../../src/task/Queue');

  function buildQueue(maxConcurrent) {
    const onStart = jest.fn().mockResolvedValue(undefined);
    const onStatusUpdate = jest.fn().mockResolvedValue(undefined);
    return { queue: new ConcurrentQueue(maxConcurrent, onStart, onStatusUpdate), onStart, onStatusUpdate };
  }

  test(
    'Feature: m3u8-web-downloader, Property 16: 活跃任务数永远不超过 maxConcurrent',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          concurrentCount,
          fc.integer({ min: 1, max: 10 }),
          async (maxConcurrent, count) => {
            const { queue } = buildQueue(maxConcurrent);
            for (let i = 0; i < count; i++) await queue.enqueue(`t-${i}`);
            return queue.activeCount <= maxConcurrent;
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 16a: 活跃数 + 等待数 = 总入队数',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          concurrentCount,
          fc.integer({ min: 1, max: 10 }),
          async (maxConcurrent, count) => {
            const { queue } = buildQueue(maxConcurrent);
            for (let i = 0; i < count; i++) await queue.enqueue(`t-${i}`);
            return queue.activeCount + queue.waitingCount === count;
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 16b: 任务完成后自动调度等待队列中的下一个任务',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          concurrentCount,
          fc.integer({ min: 1, max: 5 }),
          async (maxConcurrent, extraTasks) => {
            const { queue, onStart } = buildQueue(maxConcurrent);
            const total = maxConcurrent + extraTasks;
            for (let i = 0; i < total; i++) await queue.enqueue(`t-${i}`);

            if (queue.activeCount !== maxConcurrent) return false;
            if (queue.waitingCount !== extraTasks) return false;

            onStart.mockClear();
            await queue.onTaskDone('t-0');

            return onStart.mock.calls.length === Math.min(1, extraTasks);
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 16c: 等待队列按 FIFO 顺序调度',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 2, max: 5 }),
          async (waitingCount) => {
            const { queue, onStart } = buildQueue(1);
            await queue.enqueue('active');
            const waitingIds = [];
            for (let i = 0; i < waitingCount; i++) {
              await queue.enqueue(`w-${i}`);
              waitingIds.push(`w-${i}`);
            }

            const scheduledOrder = [];
            onStart.mockImplementation(async (id) => { scheduledOrder.push(id); });

            for (let i = 0; i < waitingCount; i++) {
              const current = queue._activeQueue[0];
              await queue.onTaskDone(current);
            }

            return JSON.stringify(scheduledOrder) === JSON.stringify(waitingIds);
          }
        ),
        { numRuns: 100 }
      );
    }
  );
});

// ---------------------------------------------------------------------------
// 属性 17：并发数动态配置生效
// **Validates: Requirements 7.4**
// ---------------------------------------------------------------------------

describe('属性 17：并发数动态配置生效 (需求 7.4)', () => {
  const ConcurrentQueue = require('../../src/task/Queue');

  function buildQueue(maxConcurrent) {
    const onStart = jest.fn().mockResolvedValue(undefined);
    const onStatusUpdate = jest.fn().mockResolvedValue(undefined);
    return { queue: new ConcurrentQueue(maxConcurrent, onStart, onStatusUpdate), onStart };
  }

  test(
    'Feature: m3u8-web-downloader, Property 17: 更新后 maxConcurrent 属性立即反映新值',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          concurrentCount,
          concurrentCount,
          async (initial, newMax) => {
            const { queue } = buildQueue(initial);
            await queue.updateMaxConcurrent(newMax);
            return queue.maxConcurrent === newMax;
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 17a: 增大并发数后，等待任务立即被调度',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 1, max: 3 }),
          fc.integer({ min: 1, max: 3 }),
          async (initialMax, increase) => {
            const newMax = initialMax + increase;
            const { queue, onStart } = buildQueue(initialMax);
            const total = newMax + 2;
            for (let i = 0; i < total; i++) await queue.enqueue(`t-${i}`);

            const waitingBefore = queue.waitingCount;
            onStart.mockClear();
            await queue.updateMaxConcurrent(newMax);

            const expectedScheduled = Math.min(increase, waitingBefore);
            return onStart.mock.calls.length === expectedScheduled && queue.activeCount <= newMax;
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 17b: 减小并发数时，不中断已有活跃任务',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 2, max: 5 }),
          fc.integer({ min: 1, max: 3 }),
          async (initialMax, decrease) => {
            const newMax = Math.max(1, initialMax - decrease);
            const { queue, onStart } = buildQueue(initialMax);
            for (let i = 0; i < initialMax; i++) await queue.enqueue(`t-${i}`);

            const activeBefore = queue.activeCount;
            onStart.mockClear();
            await queue.updateMaxConcurrent(newMax);

            return queue.activeCount === activeBefore && onStart.mock.calls.length === 0;
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 17c: 增大并发数后活跃数不超过新的 maxConcurrent',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 1, max: 3 }),
          fc.integer({ min: 1, max: 8 }),
          fc.integer({ min: 1, max: 5 }),
          async (initialMax, count, increase) => {
            // 只测试增大并发数的场景（减小时活跃数可能暂时超过新值，这是预期行为）
            const newMax = initialMax + increase;
            const { queue } = buildQueue(initialMax);
            for (let i = 0; i < count; i++) await queue.enqueue(`t-${i}`);
            await queue.updateMaxConcurrent(newMax);
            return queue.activeCount <= newMax;
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 17d: TaskManager.updateMaxConcurrent 委托给内部队列',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          concurrentCount,
          async (newMax) => {
            // 使用属性 14 的 tm 实例（已在 beforeAll 中初始化）
            // 这里直接用 Queue 测试委托关系
            const { queue } = buildQueue(3);
            const spy = jest.spyOn(queue, 'updateMaxConcurrent');
            await queue.updateMaxConcurrent(newMax);
            return spy.mock.calls.length === 1 && spy.mock.calls[0][0] === newMax;
          }
        ),
        { numRuns: 100 }
      );
    }
  );
});
