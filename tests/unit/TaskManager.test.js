'use strict';

/**
 * TaskManager 单元测试
 * 覆盖任务创建、状态操作、并发控制、容器恢复、进度更新、错误处理
 *
 * 属性验证：属性 9（任务持久化完整性）、属性 14（任务状态转换正确性）
 *
 * 注意：sql.js 的 db.export() 会使所有已缓存的预编译语句（_stmtCache）失效。
 * 为避免此问题，测试中通过 mock db.export 返回空 Buffer，
 * 使 persistToFile 不触发语句失效，同时保持内存数据库的完整性。
 */

const os = require('os');
const path = require('path');
const fs = require('fs');

// ── 测试辅助 ──────────────────────────────────────────────────────────────────

/**
 * 构建一个隔离的 TaskManager 实例，使用临时数据库和 mock 依赖。
 * 每个测试用例调用此函数以获得干净的环境。
 *
 * 关键：mock db.export() 避免 sql.js 的 export() 使预编译语句缓存失效。
 */
async function buildIsolatedTaskManager(overrides = {}) {
  jest.resetModules();
  jest.clearAllMocks();

  const tmpDbPath = path.join(
    os.tmpdir(),
    `tm-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`
  );
  const tmpDownloadDir = os.tmpdir();

  // mock config
  jest.doMock(require.resolve('../../src/config'), () => ({
    databasePath: tmpDbPath,
    downloadDir: tmpDownloadDir,
    tempDir: os.tmpdir(),
    ffmpegPath: '/usr/bin/ffmpeg',
    maxConcurrent: overrides.maxConcurrent ?? 3,
    ffmpeg: { reconnectDelay: 5 },
    websocket: { progressInterval: 1000 },
  }));

  // mock Downloader — 不真正启动 FFmpeg
  const mockDownloaderInstance = {
    download: jest.fn().mockResolvedValue(undefined),
    pause: jest.fn().mockResolvedValue(undefined),
    resume: jest.fn().mockResolvedValue(undefined),
    cancel: jest.fn().mockResolvedValue(undefined),
  };
  jest.doMock(require.resolve('../../src/task/Downloader'), () => {
    return jest.fn().mockImplementation(() => mockDownloaderInstance);
  });

  const { initDatabase, getDb } = require('../../src/database/db');
  await initDatabase();

  // 关键修复：mock db.export() 返回空 Buffer，避免 sql.js 的 export()
  // 使所有预编译语句（_stmtCache）失效。
  // persistToFile 仍会调用 fs.writeFileSync，但不会破坏 Statement 缓存。
  const db = getDb();
  const emptyBuffer = Buffer.alloc(0);
  db.export = jest.fn().mockReturnValue(emptyBuffer);

  const config = require('../../src/config');
  const TaskManagerModule = require('../../src/task/TaskManager');
  // 重置单例，确保每个测试使用独立实例
  TaskManagerModule._instance = null;
  const tm = TaskManagerModule.getInstance();

  return {
    tm,
    tmpDbPath,
    TaskStatus: TaskManagerModule.TaskStatus,
    getDb,
    config,
    mockDownloaderInstance,
  };
}

// ── createTask ────────────────────────────────────────────────────────────────

describe('TaskManager.createTask', () => {
  let tm, tmpDbPath, TaskStatus, config;

  beforeEach(async () => {
    ({ tm, tmpDbPath, TaskStatus, config } = await buildIsolatedTaskManager());
  });

  afterEach(() => {
    if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    jest.restoreAllMocks();
  });

  test('返回一个非空的任务 ID（UUID 格式）', async () => {
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/video.m3u8');
    expect(typeof taskId).toBe('string');
    expect(taskId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
  });

  test('任务创建后可通过 getTask 查询到（属性 9：持久化完整性）', async () => {
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/video.m3u8');
    const task = await tm.getTask(taskId);
    expect(task).not.toBeNull();
    expect(task.id).toBe(taskId);
  });

  test('任务记录包含正确的 title 和 episodeName', async () => {
    const taskId = await tm.createTask('测试片名', '第02集', 'https://example.com/ep2.m3u8');
    const task = await tm.getTask(taskId);
    expect(task.title).toBe('测试片名');
    expect(task.episodeName).toBe('第02集');
  });

  test('任务记录包含正确的 m3u8_url', async () => {
    const url = 'https://example.com/ep3.m3u8';
    const taskId = await tm.createTask('片名', '第03集', url);
    const task = await tm.getTask(taskId);
    expect(task.m3u8_url).toBe(url);
  });

  test('初始状态为 pending 或 downloading（取决于并发槽是否空闲）', async () => {
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/video.m3u8');
    const task = await tm.getTask(taskId);
    expect([TaskStatus.PENDING, TaskStatus.DOWNLOADING]).toContain(task.status);
  });

  test('初始进度为 0', async () => {
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/video.m3u8');
    const task = await tm.getTask(taskId);
    expect(task.progress).toBe(0);
  });

  test('片名和剧集名不同时，输出路径格式为 {片名}_{剧集名}.mp4', async () => {
    const taskId = await tm.createTask('我的片名', '第01集', 'https://example.com/video.m3u8');
    const task = await tm.getTask(taskId);
    expect(task.output_path).toContain('我的片名_第01集.mp4');
  });

  test('片名为空时，输出路径格式为 {剧集名}.mp4', async () => {
    const taskId = await tm.createTask('', '第01集', 'https://example.com/video.m3u8');
    const task = await tm.getTask(taskId);
    expect(task.output_path).toContain('第01集.mp4');
    expect(task.output_path).not.toContain('_.mp4');
  });

  test('片名与剧集名相同时，输出路径格式为 {剧集名}.mp4', async () => {
    const taskId = await tm.createTask('第01集', '第01集', 'https://example.com/video.m3u8');
    const task = await tm.getTask(taskId);
    expect(task.output_path).toContain('第01集.mp4');
    expect(task.output_path).not.toContain('第01集_第01集.mp4');
  });

  test('多次创建任务，每个任务 ID 唯一', async () => {
    const ids = await Promise.all([
      tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8'),
      tm.createTask('片名', '第02集', 'https://example.com/ep2.m3u8'),
      tm.createTask('片名', '第03集', 'https://example.com/ep3.m3u8'),
    ]);
    const uniqueIds = new Set(ids);
    expect(uniqueIds.size).toBe(3);
  });

  test('getTasks 返回所有已创建的任务', async () => {
    await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    await tm.createTask('片名', '第02集', 'https://example.com/ep2.m3u8');
    const tasks = await tm.getTasks();
    expect(tasks.length).toBeGreaterThanOrEqual(2);
  });

  // 需求 11.2：PUT /api/config 更新 downloadDir 后，新建任务应使用新路径
  test('需求 11.2：config.downloadDir 更新后，新建任务的 output_path 使用新路径', async () => {
    const newDir = path.join(os.tmpdir(), `new-dir-${Date.now()}`);
    config.downloadDir = newDir;
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/video.m3u8');
    const task = await tm.getTask(taskId);
    expect(task.output_path).toContain(newDir);
  });

  // 需求 11.3：已有任务的 output_path 不受 downloadDir 变更影响
  test('需求 11.3：config.downloadDir 更新后，已有任务的 output_path 保持不变', async () => {
    const originalDir = config.downloadDir;
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/video.m3u8');
    const taskBefore = await tm.getTask(taskId);
    const originalOutputPath = taskBefore.output_path;

    const newDir = path.join(os.tmpdir(), `changed-dir-${Date.now()}`);
    config.downloadDir = newDir;

    const taskAfter = await tm.getTask(taskId);
    expect(taskAfter.output_path).toBe(originalOutputPath);
    expect(taskAfter.output_path).toContain(originalDir);
    expect(taskAfter.output_path).not.toContain(newDir);
  });
});

// ── 并发控制 ──────────────────────────────────────────────────────────────────

describe('TaskManager 并发控制', () => {
  let tm, tmpDbPath, TaskStatus;

  afterEach(() => {
    if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    jest.restoreAllMocks();
  });

  test('活跃任务数 < maxConcurrent 时，任务直接进入 downloading 状态', async () => {
    ({ tm, tmpDbPath, TaskStatus } = await buildIsolatedTaskManager({ maxConcurrent: 3 }));
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    const task = await tm.getTask(taskId);
    // 并发槽空闲，任务应直接进入 downloading
    expect(task.status).toBe(TaskStatus.DOWNLOADING);
  });

  test('活跃任务数 >= maxConcurrent 时，新任务进入 pending 等待状态', async () => {
    // maxConcurrent=1，第一个任务占满并发槽
    ({ tm, tmpDbPath, TaskStatus } = await buildIsolatedTaskManager({ maxConcurrent: 1 }));
    await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    // 第二个任务应进入 pending
    const taskId2 = await tm.createTask('片名', '第02集', 'https://example.com/ep2.m3u8');
    const task2 = await tm.getTask(taskId2);
    expect(task2.status).toBe(TaskStatus.PENDING);
  });

  test('活跃任务完成后，自动启动等待队列中的下一个任务', async () => {
    ({ tm, tmpDbPath, TaskStatus } = await buildIsolatedTaskManager({ maxConcurrent: 1 }));
    const taskId1 = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    const taskId2 = await tm.createTask('片名', '第02集', 'https://example.com/ep2.m3u8');

    // 任务2 应在等待队列中
    const task2Before = await tm.getTask(taskId2);
    expect(task2Before.status).toBe(TaskStatus.PENDING);

    // 模拟任务1 完成（调用 onTaskDone）
    await tm._queue.onTaskDone(taskId1);
    await tm.updateTaskStatus(taskId1, TaskStatus.COMPLETED);

    // 任务2 应被调度为 downloading
    const task2After = await tm.getTask(taskId2);
    expect(task2After.status).toBe(TaskStatus.DOWNLOADING);
  });

  test('动态增大 maxConcurrent 后，等待队列中的任务立即被调度', async () => {
    ({ tm, tmpDbPath, TaskStatus } = await buildIsolatedTaskManager({ maxConcurrent: 1 }));
    await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    const taskId2 = await tm.createTask('片名', '第02集', 'https://example.com/ep2.m3u8');
    const taskId3 = await tm.createTask('片名', '第03集', 'https://example.com/ep3.m3u8');

    // 任务2、3 应在等待队列
    expect((await tm.getTask(taskId2)).status).toBe(TaskStatus.PENDING);
    expect((await tm.getTask(taskId3)).status).toBe(TaskStatus.PENDING);

    // 动态增大并发数到 3
    await tm.updateMaxConcurrent(3);

    // 等待队列中的任务应被调度为 downloading
    expect((await tm.getTask(taskId2)).status).toBe(TaskStatus.DOWNLOADING);
    expect((await tm.getTask(taskId3)).status).toBe(TaskStatus.DOWNLOADING);
  });
});

// ── pauseTask ─────────────────────────────────────────────────────────────────

describe('TaskManager.pauseTask', () => {
  let tm, tmpDbPath, TaskStatus, mockDownloaderInstance;

  beforeEach(async () => {
    ({ tm, tmpDbPath, TaskStatus, mockDownloaderInstance } =
      await buildIsolatedTaskManager({ maxConcurrent: 3 }));
  });

  afterEach(() => {
    if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    jest.restoreAllMocks();
  });

  test('下载中的任务可以被暂停，状态变为 paused', async () => {
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    // 确保任务处于 downloading 状态
    await tm.updateTaskStatus(taskId, TaskStatus.DOWNLOADING);

    await tm.pauseTask(taskId);

    const task = await tm.getTask(taskId);
    expect(task.status).toBe(TaskStatus.PAUSED);
  });

  test('pauseTask 调用 Downloader.pause', async () => {
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    await tm.updateTaskStatus(taskId, TaskStatus.DOWNLOADING);

    await tm.pauseTask(taskId);

    expect(mockDownloaderInstance.pause).toHaveBeenCalledWith(taskId);
  });

  test('对不存在的 taskId 调用 pauseTask 应抛出错误', async () => {
    await expect(tm.pauseTask('non-existent-id')).rejects.toThrow();
  });

  test('对非下载中的任务调用 pauseTask 应抛出错误', async () => {
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    // 将任务设为 pending 状态
    await tm.updateTaskStatus(taskId, TaskStatus.PENDING);

    await expect(tm.pauseTask(taskId)).rejects.toThrow();
  });
});

// ── resumeTask ────────────────────────────────────────────────────────────────

describe('TaskManager.resumeTask', () => {
  let tm, tmpDbPath, TaskStatus, mockDownloaderInstance;

  beforeEach(async () => {
    ({ tm, tmpDbPath, TaskStatus, mockDownloaderInstance } =
      await buildIsolatedTaskManager({ maxConcurrent: 3 }));
  });

  afterEach(() => {
    if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    jest.restoreAllMocks();
  });

  test('已暂停的任务可以被恢复，状态变为 downloading', async () => {
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    await tm.updateTaskStatus(taskId, TaskStatus.PAUSED);

    await tm.resumeTask(taskId);

    const task = await tm.getTask(taskId);
    expect(task.status).toBe(TaskStatus.DOWNLOADING);
  });

  test('resumeTask 调用 Downloader.resume', async () => {
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    await tm.updateTaskStatus(taskId, TaskStatus.PAUSED);

    await tm.resumeTask(taskId);

    expect(mockDownloaderInstance.resume).toHaveBeenCalledWith(taskId);
  });

  test('对不存在的 taskId 调用 resumeTask 应抛出错误', async () => {
    await expect(tm.resumeTask('non-existent-id')).rejects.toThrow();
  });

  test('对非暂停状态的任务调用 resumeTask 应抛出错误', async () => {
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    // 任务处于 downloading 状态，不能 resume
    await tm.updateTaskStatus(taskId, TaskStatus.DOWNLOADING);

    await expect(tm.resumeTask(taskId)).rejects.toThrow();
  });
});

// ── cancelTask ────────────────────────────────────────────────────────────────

describe('TaskManager.cancelTask', () => {
  let tm, tmpDbPath, TaskStatus, mockDownloaderInstance;

  beforeEach(async () => {
    ({ tm, tmpDbPath, TaskStatus, mockDownloaderInstance } =
      await buildIsolatedTaskManager({ maxConcurrent: 3 }));
  });

  afterEach(() => {
    if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    jest.restoreAllMocks();
  });

  test('下载中的任务可以被取消，状态变为 cancelled', async () => {
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    await tm.updateTaskStatus(taskId, TaskStatus.DOWNLOADING);

    await tm.cancelTask(taskId);

    const task = await tm.getTask(taskId);
    expect(task.status).toBe(TaskStatus.CANCELLED);
  });

  test('cancelTask 对下载中任务调用 Downloader.cancel', async () => {
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    await tm.updateTaskStatus(taskId, TaskStatus.DOWNLOADING);

    await tm.cancelTask(taskId);

    expect(mockDownloaderInstance.cancel).toHaveBeenCalledWith(taskId);
  });

  test('等待中（pending）的任务可以被取消', async () => {
    // maxConcurrent=1，第二个任务进入 pending
    const { tm: tm1, tmpDbPath: db1, TaskStatus: TS } =
      await buildIsolatedTaskManager({ maxConcurrent: 1 });
    await tm1.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    const taskId2 = await tm1.createTask('片名', '第02集', 'https://example.com/ep2.m3u8');

    await tm1.cancelTask(taskId2);

    const task2 = await tm1.getTask(taskId2);
    expect(task2.status).toBe(TS.CANCELLED);
    if (fs.existsSync(db1)) fs.unlinkSync(db1);
  });

  test('对不存在的 taskId 调用 cancelTask 应抛出错误', async () => {
    await expect(tm.cancelTask('non-existent-id')).rejects.toThrow();
  });

  test('对已完成的任务调用 cancelTask 应抛出错误', async () => {
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    await tm.updateTaskStatus(taskId, TaskStatus.COMPLETED);

    await expect(tm.cancelTask(taskId)).rejects.toThrow();
  });
});

// ── retryTask ─────────────────────────────────────────────────────────────────

describe('TaskManager.retryTask', () => {
  let tm, tmpDbPath, TaskStatus;

  beforeEach(async () => {
    ({ tm, tmpDbPath, TaskStatus } = await buildIsolatedTaskManager({ maxConcurrent: 3 }));
  });

  afterEach(() => {
    if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    jest.restoreAllMocks();
  });

  test('失败的任务可以重试，状态重置为 pending 或 downloading', async () => {
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    await tm.updateTaskStatus(taskId, TaskStatus.FAILED, '下载失败');

    await tm.retryTask(taskId);

    const task = await tm.getTask(taskId);
    expect([TaskStatus.PENDING, TaskStatus.DOWNLOADING]).toContain(task.status);
  });

  test('已取消的任务可以重试', async () => {
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    await tm.updateTaskStatus(taskId, TaskStatus.CANCELLED);

    await tm.retryTask(taskId);

    const task = await tm.getTask(taskId);
    expect([TaskStatus.PENDING, TaskStatus.DOWNLOADING]).toContain(task.status);
  });

  test('重试后进度重置为 0', async () => {
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    await tm.updateTaskProgress(taskId, 50, '1MB/s', 30);
    await tm.updateTaskStatus(taskId, TaskStatus.FAILED, '网络错误');

    await tm.retryTask(taskId);

    const task = await tm.getTask(taskId);
    expect(task.progress).toBe(0);
  });

  test('重试后 errorMessage 被清除', async () => {
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    await tm.updateTaskStatus(taskId, TaskStatus.FAILED, '严重错误');

    await tm.retryTask(taskId);

    const task = await tm.getTask(taskId);
    expect(task.errorMessage).toBeNull();
  });

  test('对不存在的 taskId 调用 retryTask 应抛出错误', async () => {
    await expect(tm.retryTask('non-existent-id')).rejects.toThrow();
  });

  test('对下载中的任务调用 retryTask 应抛出错误', async () => {
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    await tm.updateTaskStatus(taskId, TaskStatus.DOWNLOADING);

    await expect(tm.retryTask(taskId)).rejects.toThrow();
  });
});

// ── deleteTask ────────────────────────────────────────────────────────────────

describe('TaskManager.deleteTask', () => {
  let tm, tmpDbPath, TaskStatus, getDb;

  beforeEach(async () => {
    ({ tm, tmpDbPath, TaskStatus, getDb } = await buildIsolatedTaskManager({ maxConcurrent: 3 }));
  });

  afterEach(() => {
    if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    jest.restoreAllMocks();
  });

  test('删除任务后，getTask 返回 null', async () => {
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    await tm.updateTaskStatus(taskId, TaskStatus.COMPLETED);

    await tm.deleteTask(taskId);

    const task = await tm.getTask(taskId);
    expect(task).toBeNull();
  });

  test('删除任务后，getTasks 不再包含该任务', async () => {
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    await tm.updateTaskStatus(taskId, TaskStatus.COMPLETED);

    await tm.deleteTask(taskId);

    const tasks = await tm.getTasks();
    expect(tasks.find(t => t.id === taskId)).toBeUndefined();
  });

  test('删除已完成任务时，若 MP4 文件存在则删除文件', async () => {
    // 创建一个临时 MP4 文件
    const tmpMp4 = path.join(os.tmpdir(), `test-${Date.now()}.mp4`);
    fs.writeFileSync(tmpMp4, 'fake mp4 content');

    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    // 手动设置 output_path 为临时文件，并设置状态为 completed
    getDb().run('UPDATE tasks SET output_path = ?, status = ? WHERE id = ?', [
      tmpMp4,
      TaskStatus.COMPLETED,
      taskId,
    ]);

    await tm.deleteTask(taskId);

    expect(fs.existsSync(tmpMp4)).toBe(false);
  });

  test('删除失败状态的任务不尝试删除文件', async () => {
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    await tm.updateTaskStatus(taskId, TaskStatus.FAILED, '下载失败');

    // 不应抛出错误
    await expect(tm.deleteTask(taskId)).resolves.not.toThrow();
    const task = await tm.getTask(taskId);
    expect(task).toBeNull();
  });

  test('对不存在的 taskId 调用 deleteTask 应抛出错误', async () => {
    await expect(tm.deleteTask('non-existent-id')).rejects.toThrow();
  });
});

// ── updateTaskProgress / updateTaskStatus ─────────────────────────────────────

describe('TaskManager.updateTaskProgress', () => {
  let tm, tmpDbPath, TaskStatus;

  beforeEach(async () => {
    ({ tm, tmpDbPath, TaskStatus } = await buildIsolatedTaskManager());
  });

  afterEach(() => {
    if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    jest.restoreAllMocks();
  });

  test('正确更新 progress、speed、eta 字段', async () => {
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');

    await tm.updateTaskProgress(taskId, 75, '2.5 MB/s', 120);

    const task = await tm.getTask(taskId);
    expect(task.progress).toBe(75);
    expect(task.speed).toBe('2.5 MB/s');
    expect(task.eta).toBe(120);
  });
});

describe('TaskManager.updateTaskStatus', () => {
  let tm, tmpDbPath, TaskStatus;

  beforeEach(async () => {
    ({ tm, tmpDbPath, TaskStatus } = await buildIsolatedTaskManager());
  });

  afterEach(() => {
    if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    jest.restoreAllMocks();
  });

  test('正确更新 status 字段', async () => {
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');

    await tm.updateTaskStatus(taskId, TaskStatus.PAUSED);

    const task = await tm.getTask(taskId);
    expect(task.status).toBe(TaskStatus.PAUSED);
  });

  test('带 errorMessage 时正确更新 errorMessage 字段', async () => {
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');

    await tm.updateTaskStatus(taskId, TaskStatus.FAILED, '连接超时');

    const task = await tm.getTask(taskId);
    expect(task.status).toBe(TaskStatus.FAILED);
    expect(task.errorMessage).toBe('连接超时');
  });

  test('不传 errorMessage 时，已有 errorMessage 字段不被覆盖', async () => {
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    await tm.updateTaskStatus(taskId, TaskStatus.FAILED, '原始错误');

    // 不传 errorMessage，只更新状态
    await tm.updateTaskStatus(taskId, TaskStatus.DOWNLOADING);

    const task = await tm.getTask(taskId);
    expect(task.status).toBe(TaskStatus.DOWNLOADING);
    // errorMessage 应保持原值（未被清除）
    expect(task.errorMessage).toBe('原始错误');
  });
});

// ── initialize（容器重启恢复）────────────────────────────────────────────────

describe('TaskManager.initialize', () => {
  let tmpDbPath;

  afterEach(() => {
    if (tmpDbPath && fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    jest.restoreAllMocks();
  });

  test('启动时将所有 downloading 状态的任务重置为 recovering', async () => {
    // 在同一个隔离环境中测试 initialize：
    // 直接操作数据库将任务设为 downloading，然后调用 initialize，验证状态变为 recovering。
    // 注意：initialize 会将任务调度为 resume 模式，_startDownload 会将状态改回 downloading。
    // 因此验证点是：initialize 执行后，任务经历了 recovering 中间状态（通过 broadcastStatus 可观察），
    // 最终状态为 downloading（因为 _startDownload 立即启动）。
    // 这里通过 mock progressPusher 捕获 recovering 广播来验证。
    const { tm, tmpDbPath: db1, TaskStatus: TS, getDb } =
      await buildIsolatedTaskManager({ maxConcurrent: 3 });
    tmpDbPath = db1;

    const taskId1 = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    const taskId2 = await tm.createTask('片名', '第02集', 'https://example.com/ep2.m3u8');

    // 手动将两个任务设为 downloading（模拟容器重启前的状态）
    getDb().run("UPDATE tasks SET status = 'downloading' WHERE id = ?", [taskId1]);
    getDb().run("UPDATE tasks SET status = 'downloading' WHERE id = ?", [taskId2]);

    // 注入 progressPusher 捕获广播消息
    const broadcasts = [];
    tm.setProgressPusher({ broadcast: (msg) => broadcasts.push(msg) });

    // 调用 initialize 模拟容器重启恢复
    await tm.initialize();

    // 验证：initialize 广播了 recovering 状态（说明任务经历了 recovering 中间状态）
    const recoveringBroadcasts = broadcasts.filter(
      (msg) => msg.type === 'status' && msg.data.status === TS.RECOVERING
    );
    expect(recoveringBroadcasts.length).toBeGreaterThanOrEqual(2);
    const recoveredTaskIds = recoveringBroadcasts.map((msg) => msg.taskId);
    expect(recoveredTaskIds).toContain(taskId1);
    expect(recoveredTaskIds).toContain(taskId2);
  });

  test('启动时 completed 状态的任务不受 initialize 影响', async () => {
    const { tm, tmpDbPath: db1, TaskStatus: TS, getDb } =
      await buildIsolatedTaskManager({ maxConcurrent: 3 });
    tmpDbPath = db1;

    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    // 手动设置为 completed 状态
    getDb().run("UPDATE tasks SET status = 'completed' WHERE id = ?", [taskId]);

    // 调用 initialize，completed 任务不应被修改
    await tm.initialize();

    const task = await tm.getTask(taskId);
    // completed 任务不应被改为 recovering
    expect(task.status).toBe(TS.COMPLETED);
  });
});

// ── 进度推送（ProgressPusher）────────────────────────────────────────────────

describe('TaskManager setProgressPusher', () => {
  let tm, tmpDbPath, TaskStatus;

  beforeEach(async () => {
    ({ tm, tmpDbPath, TaskStatus } = await buildIsolatedTaskManager());
  });

  afterEach(() => {
    if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    jest.restoreAllMocks();
  });

  test('updateTaskStatus 触发 progressPusher.broadcast 广播状态变更', async () => {
    const mockBroadcast = jest.fn();
    tm.setProgressPusher({ broadcast: mockBroadcast });

    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    await tm.updateTaskStatus(taskId, TaskStatus.PAUSED);

    // 应至少有一次 status 类型的广播
    const statusCalls = mockBroadcast.mock.calls.filter(
      ([msg]) => msg.type === 'status' && msg.taskId === taskId
    );
    expect(statusCalls.length).toBeGreaterThan(0);
  });
});
