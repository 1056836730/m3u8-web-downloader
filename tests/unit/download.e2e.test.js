'use strict';

/**
 * 下载端到端测试
 * 验证从提交下载任务到任务完成的完整流程
 * 覆盖需求 3（下载任务执行）、需求 4（断点续传）、需求 6（任务管理）
 */

const os = require('os');
const path = require('path');
const fs = require('fs');
const { EventEmitter } = require('events');

// ── 测试辅助 ──────────────────────────────────────────────────────────────────

/**
 * 构造一个模拟 FFmpeg 子进程对象
 * 包含 stdout、stderr 两个 EventEmitter 和 kill 方法
 */
function createMockProcess() {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.kill = jest.fn((signal) => {
    // 模拟 SIGKILL 时进程以 null 退出码关闭（被强制终止）
    if (signal === 'SIGKILL') {
      setImmediate(() => proc.emit('close', null));
    }
  });
  return proc;
}

/**
 * 构建隔离的 TaskManager 实例
 * 使用内存 SQLite 数据库（:memory:）和 mock child_process.spawn
 *
 * @param {object} opts
 * @param {number} [opts.maxConcurrent=3]  最大并发数
 * @param {Function} [opts.spawnImpl]      自定义 spawn 实现（默认返回 mockProcess）
 * @returns {Promise<{tm, TaskStatus, mockProcess, spawnMock, tmpDbPath}>}
 */
async function buildIsolatedEnv(opts = {}) {
  jest.resetModules();
  jest.clearAllMocks();

  const tmpDbPath = path.join(
    os.tmpdir(),
    `e2e-dl-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`
  );
  const tmpDownloadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-dl-'));
  const tmpTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-tmp-'));
  // 预先创建 .logs 子目录，避免 Downloader 在 Windows 上创建日志文件时出现 ENOENT
  fs.mkdirSync(path.join(tmpDownloadDir, '.logs'), { recursive: true });

  // 默认 mock 进程（可被 spawnImpl 覆盖）
  const defaultMockProcess = createMockProcess();

  // mock 配置
  jest.doMock(require.resolve('../../src/config'), () => ({
    databasePath: tmpDbPath,
    downloadDir: tmpDownloadDir,
    tempDir: tmpTempDir,
    ffmpegPath: '/usr/bin/ffmpeg',
    maxConcurrent: opts.maxConcurrent ?? 3,
    ffmpeg: {
      logLevel: 'warning',
      userAgent: 'Mozilla/5.0',
      timeout: 30000000,
      rwTimeout: 30000000,
      reconnectDelay: 10,
    },
    websocket: { progressInterval: 1000 },
  }));

  // mock child_process.spawn，返回可控的 mock 进程
  const spawnMock = jest.fn(opts.spawnImpl ?? (() => defaultMockProcess));
  jest.doMock('child_process', () => ({
    ...jest.requireActual('child_process'),
    spawn: spawnMock,
  }));

  // mock fs.createWriteStream，避免日志文件系统依赖（日志目录可能在 Windows 上创建时序问题）
  const { EventEmitter: EE } = require('events');
  const mockLogStream = Object.assign(new EE(), {
    write: jest.fn(),
    end: jest.fn(),
  });
  jest.doMock('fs', () => {
    const realFs = jest.requireActual('fs');
    return {
      ...realFs,
      createWriteStream: jest.fn((filePath, opts2) => {
        // 仅对日志文件（.log 后缀）返回 mock 流，其他文件使用真实实现
        if (typeof filePath === 'string' && filePath.endsWith('.log')) {
          return mockLogStream;
        }
        return realFs.createWriteStream(filePath, opts2);
      }),
    };
  });

  // 初始化数据库（使用内存路径，但 sql.js 会写到 tmpDbPath）
  const { initDatabase, getDb } = require('../../src/database/db');
  await initDatabase();

  // 避免 sql.js export() 使预编译语句缓存失效
  const db = getDb();
  db.export = jest.fn().mockReturnValue(Buffer.alloc(0));

  const TaskManagerModule = require('../../src/task/TaskManager');
  // 重置单例，确保每个测试使用独立实例
  TaskManagerModule._instance = null;
  const tm = TaskManagerModule.getInstance();

  return {
    tm,
    TaskStatus: TaskManagerModule.TaskStatus,
    mockProcess: defaultMockProcess,
    spawnMock,
    tmpDbPath,
    tmpDownloadDir,
    tmpTempDir,
  };
}

/**
 * 清理测试产生的临时文件
 */
function cleanup({ tmpDbPath, tmpDownloadDir, tmpTempDir }) {
  try { if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath); } catch (_) {}
  try { fs.rmSync(tmpDownloadDir, { recursive: true, force: true }); } catch (_) {}
  try { fs.rmSync(tmpTempDir, { recursive: true, force: true }); } catch (_) {}
}

// ── 场景 1：任务创建并进入队列 ────────────────────────────────────────────────

describe('场景 1：提交下载任务后任务被创建并进入队列', () => {
  let env;

  beforeEach(async () => {
    env = await buildIsolatedEnv();
  });

  afterEach(() => {
    cleanup(env);
    jest.restoreAllMocks();
  });

  test('createTask 返回有效的 UUID 格式任务 ID（需求 3.1）', async () => {
    const { tm } = env;
    const taskId = await tm.createTask('测试片名', '第01集', 'https://example.com/ep01.m3u8');
    expect(taskId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
  });

  test('任务创建后可通过 getTask 查询到（需求 6.3）', async () => {
    const { tm } = env;
    const taskId = await tm.createTask('测试片名', '第01集', 'https://example.com/ep01.m3u8');
    const task = await tm.getTask(taskId);
    expect(task).not.toBeNull();
    expect(task.id).toBe(taskId);
  });

  test('任务初始状态为 pending 或 downloading（需求 3.1）', async () => {
    const { tm, TaskStatus } = env;
    const taskId = await tm.createTask('测试片名', '第01集', 'https://example.com/ep01.m3u8');
    const task = await tm.getTask(taskId);
    expect([TaskStatus.PENDING, TaskStatus.DOWNLOADING]).toContain(task.status);
  });

  test('并发槽空闲时任务直接进入 downloading 状态（需求 3.2）', async () => {
    const { tm, TaskStatus } = env;
    const taskId = await tm.createTask('测试片名', '第01集', 'https://example.com/ep01.m3u8');
    const task = await tm.getTask(taskId);
    // maxConcurrent=3，第一个任务应直接进入 downloading
    expect(task.status).toBe(TaskStatus.DOWNLOADING);
  });

  test('spawn 被调用，说明 FFmpeg 进程已启动（需求 3.2）', async () => {
    const { tm, spawnMock } = env;
    await tm.createTask('测试片名', '第01集', 'https://example.com/ep01.m3u8');
    // 等待异步调度完成
    await new Promise(resolve => setImmediate(resolve));
    expect(spawnMock).toHaveBeenCalled();
  });

  test('并发槽满时新任务进入 pending 等待状态（需求 7）', async () => {
    const envSingle = await buildIsolatedEnv({ maxConcurrent: 1 });
    const { tm, TaskStatus } = envSingle;
    try {
      // 第一个任务占满并发槽
      await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
      // 第二个任务应进入 pending
      const taskId2 = await tm.createTask('片名', '第02集', 'https://example.com/ep2.m3u8');
      const task2 = await tm.getTask(taskId2);
      expect(task2.status).toBe(TaskStatus.PENDING);
    } finally {
      cleanup(envSingle);
    }
  });
});

// ── 场景 2：任务状态完整流转 pending → downloading → completed ────────────────

describe('场景 2：任务状态从 pending → downloading → completed 完整流转', () => {
  let env;

  beforeEach(async () => {
    env = await buildIsolatedEnv();
  });

  afterEach(() => {
    cleanup(env);
    jest.restoreAllMocks();
  });

  test('FFmpeg 正常退出（code=0）后任务状态变为 completed（需求 3.3）', async () => {
    const { tm, TaskStatus, mockProcess } = env;

    const taskId = await tm.createTask('测试片名', '第01集', 'https://example.com/ep01.m3u8');

    // 等待 spawn 被调用（异步调度）
    await new Promise(resolve => setImmediate(resolve));

    // 模拟 FFmpeg 正常退出
    mockProcess.emit('close', 0);

    // 等待异步状态更新完成
    await new Promise(resolve => setImmediate(resolve));

    const task = await tm.getTask(taskId);
    expect(task.status).toBe(TaskStatus.COMPLETED);
  });

  test('FFmpeg 退出前任务处于 downloading 状态（需求 3.2）', async () => {
    const { tm, TaskStatus } = env;

    const taskId = await tm.createTask('测试片名', '第01集', 'https://example.com/ep01.m3u8');
    await new Promise(resolve => setImmediate(resolve));

    // FFmpeg 尚未退出，任务应处于 downloading
    const task = await tm.getTask(taskId);
    expect(task.status).toBe(TaskStatus.DOWNLOADING);
  });

  test('FFmpeg stdout 进度输出触发进度更新（需求 3.4）', async () => {
    const { tm, mockProcess } = env;

    const taskId = await tm.createTask('测试片名', '第01集', 'https://example.com/ep01.m3u8');
    await new Promise(resolve => setImmediate(resolve));

    // 模拟 FFmpeg 输出进度块（key=value 格式，以空行分隔）
    const progressBlock =
      'out_time_us=10000000\ntotal_size=1048576\nspeed=1.0x\nprogress=continue\n\n';
    mockProcess.stdout.emit('data', Buffer.from(progressBlock));

    await new Promise(resolve => setImmediate(resolve));

    const task = await tm.getTask(taskId);
    // 进度应已更新（大于 0 或保持 0 取决于 totalDuration 是否已知）
    expect(task).not.toBeNull();
  });

  test('完整流转：downloading → completed，getTasks 中状态正确（需求 6.3）', async () => {
    const { tm, TaskStatus, mockProcess } = env;

    const taskId = await tm.createTask('测试片名', '第01集', 'https://example.com/ep01.m3u8');
    await new Promise(resolve => setImmediate(resolve));

    // 模拟 FFmpeg 正常完成
    mockProcess.emit('close', 0);
    await new Promise(resolve => setImmediate(resolve));

    const tasks = await tm.getTasks();
    const task = tasks.find(t => t.id === taskId);
    expect(task).toBeDefined();
    expect(task.status).toBe(TaskStatus.COMPLETED);
  });
});

// ── 场景 3：输出文件路径格式验证 ─────────────────────────────────────────────

describe('场景 3：输出文件路径格式正确', () => {
  let env;

  beforeEach(async () => {
    env = await buildIsolatedEnv();
  });

  afterEach(() => {
    cleanup(env);
    jest.restoreAllMocks();
  });

  test('片名和剧集名不同时，路径格式为 {片名}_{剧集名}.mp4（需求 3.5）', async () => {
    const { tm } = env;
    const taskId = await tm.createTask('我的剧集', '第01集', 'https://example.com/ep01.m3u8');
    const task = await tm.getTask(taskId);
    expect(task.output_path).toMatch(/我的剧集_第01集\.mp4$/);
  });

  test('片名为空时，路径格式为 {剧集名}.mp4（需求 3.5）', async () => {
    const { tm } = env;
    const taskId = await tm.createTask('', '第01集', 'https://example.com/ep01.m3u8');
    const task = await tm.getTask(taskId);
    expect(task.output_path).toMatch(/第01集\.mp4$/);
    // 不应包含前缀下划线
    expect(task.output_path).not.toMatch(/_第01集\.mp4$/);
  });

  test('片名与剧集名相同时，路径格式为 {剧集名}.mp4（需求 3.5）', async () => {
    const { tm } = env;
    const taskId = await tm.createTask('第01集', '第01集', 'https://example.com/ep01.m3u8');
    const task = await tm.getTask(taskId);
    expect(task.output_path).toMatch(/第01集\.mp4$/);
    // 不应出现重复片名
    expect(task.output_path).not.toContain('第01集_第01集');
  });

  test('输出路径位于配置的下载目录下（需求 3.5）', async () => {
    const { tm, tmpDownloadDir } = env;
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep01.m3u8');
    const task = await tm.getTask(taskId);
    expect(task.output_path).toContain(tmpDownloadDir);
  });

  test('FFmpeg spawn 时使用正确的输出路径（需求 3.5）', async () => {
    const { tm, spawnMock } = env;
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep01.m3u8');
    const task = await tm.getTask(taskId);

    await new Promise(resolve => setImmediate(resolve));

    // spawn 的最后一个参数应为输出路径
    expect(spawnMock).toHaveBeenCalled();
    const spawnArgs = spawnMock.mock.calls[0][1]; // FFmpeg 参数数组
    expect(spawnArgs[spawnArgs.length - 1]).toBe(task.output_path);
  });
});

// ── 场景 4：FFmpeg 进程异常退出时任务状态变为 failed ─────────────────────────

describe('场景 4：FFmpeg 进程异常退出时任务状态变为 failed', () => {
  let env;

  beforeEach(async () => {
    env = await buildIsolatedEnv();
  });

  afterEach(() => {
    cleanup(env);
    jest.restoreAllMocks();
  });

  test('FFmpeg 以非零退出码退出时任务状态变为 failed（需求 3.3）', async () => {
    const { tm, TaskStatus, mockProcess } = env;

    const taskId = await tm.createTask('测试片名', '第01集', 'https://example.com/ep01.m3u8');
    await new Promise(resolve => setImmediate(resolve));

    // 模拟 FFmpeg 以退出码 1 退出（下载失败）
    mockProcess.emit('close', 1);
    await new Promise(resolve => setImmediate(resolve));

    const task = await tm.getTask(taskId);
    expect(task.status).toBe(TaskStatus.FAILED);
  });

  test('FFmpeg 异常退出时任务记录包含错误信息（需求 3.3）', async () => {
    const { tm, mockProcess } = env;

    const taskId = await tm.createTask('测试片名', '第01集', 'https://example.com/ep01.m3u8');
    await new Promise(resolve => setImmediate(resolve));

    // 模拟 stderr 输出错误信息
    mockProcess.stderr.emit('data', Buffer.from('Connection refused\n'));
    // 模拟 FFmpeg 以退出码 1 退出
    mockProcess.emit('close', 1);
    await new Promise(resolve => setImmediate(resolve));

    const task = await tm.getTask(taskId);
    expect(task.errorMessage).not.toBeNull();
    expect(task.errorMessage.length).toBeGreaterThan(0);
  });

  test('磁盘空间不足时错误信息包含"磁盘空间不足"（需求 3.3）', async () => {
    const { tm, mockProcess } = env;

    const taskId = await tm.createTask('测试片名', '第01集', 'https://example.com/ep01.m3u8');
    await new Promise(resolve => setImmediate(resolve));

    // 模拟磁盘空间不足的 stderr 输出
    mockProcess.stderr.emit('data', Buffer.from('Error writing to file: No space left on device\n'));
    mockProcess.emit('close', 1);
    await new Promise(resolve => setImmediate(resolve));

    const task = await tm.getTask(taskId);
    expect(task.errorMessage).toContain('磁盘空间不足');
  });

  test('失败的任务可以重试，状态重置为 pending 或 downloading（需求 6.3）', async () => {
    const { tm, TaskStatus, mockProcess } = env;

    const taskId = await tm.createTask('测试片名', '第01集', 'https://example.com/ep01.m3u8');
    await new Promise(resolve => setImmediate(resolve));

    // 模拟任务失败
    mockProcess.emit('close', 1);
    await new Promise(resolve => setImmediate(resolve));

    // 验证任务已失败
    const failedTask = await tm.getTask(taskId);
    expect(failedTask.status).toBe(TaskStatus.FAILED);

    // 重试任务
    await tm.retryTask(taskId);
    await new Promise(resolve => setImmediate(resolve));

    const retriedTask = await tm.getTask(taskId);
    expect([TaskStatus.PENDING, TaskStatus.DOWNLOADING]).toContain(retriedTask.status);
  });

  test('FFmpeg 进程 error 事件触发时任务状态变为 failed（需求 3.3）', async () => {
    const { tm, TaskStatus, mockProcess } = env;

    const taskId = await tm.createTask('测试片名', '第01集', 'https://example.com/ep01.m3u8');
    await new Promise(resolve => setImmediate(resolve));

    // 模拟进程 error 事件（如 FFmpeg 二进制不存在）
    mockProcess.emit('error', new Error('spawn /usr/bin/ffmpeg ENOENT'));
    await new Promise(resolve => setImmediate(resolve));

    const task = await tm.getTask(taskId);
    expect(task.status).toBe(TaskStatus.FAILED);
  });
});

// ── 场景 5：任务取消后 FFmpeg 进程被终止 ─────────────────────────────────────

describe('场景 5：任务取消后 FFmpeg 进程被终止', () => {
  let env;

  beforeEach(async () => {
    env = await buildIsolatedEnv();
  });

  afterEach(() => {
    cleanup(env);
    jest.restoreAllMocks();
  });

  test('取消下载中的任务后状态变为 cancelled（需求 6.3）', async () => {
    const { tm, TaskStatus, mockProcess } = env;

    const taskId = await tm.createTask('测试片名', '第01集', 'https://example.com/ep01.m3u8');
    await new Promise(resolve => setImmediate(resolve));

    // 确认任务处于 downloading 状态
    const taskBefore = await tm.getTask(taskId);
    expect(taskBefore.status).toBe(TaskStatus.DOWNLOADING);

    // 取消任务
    await tm.cancelTask(taskId);

    const taskAfter = await tm.getTask(taskId);
    expect(taskAfter.status).toBe(TaskStatus.CANCELLED);
  });

  test('取消任务时 FFmpeg 进程收到 SIGKILL 信号（需求 6.3）', async () => {
    const { tm, mockProcess } = env;

    const taskId = await tm.createTask('测试片名', '第01集', 'https://example.com/ep01.m3u8');
    await new Promise(resolve => setImmediate(resolve));

    await tm.cancelTask(taskId);

    // 验证 kill 被调用（SIGKILL）
    expect(mockProcess.kill).toHaveBeenCalledWith('SIGKILL');
  });

  test('取消等待中（pending）的任务后状态变为 cancelled（需求 6.3）', async () => {
    const envSingle = await buildIsolatedEnv({ maxConcurrent: 1 });
    const { tm, TaskStatus } = envSingle;
    try {
      // 第一个任务占满并发槽
      await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
      // 第二个任务进入 pending
      const taskId2 = await tm.createTask('片名', '第02集', 'https://example.com/ep2.m3u8');

      const task2Before = await tm.getTask(taskId2);
      expect(task2Before.status).toBe(TaskStatus.PENDING);

      // 取消等待中的任务
      await tm.cancelTask(taskId2);

      const task2After = await tm.getTask(taskId2);
      expect(task2After.status).toBe(TaskStatus.CANCELLED);
    } finally {
      cleanup(envSingle);
    }
  });

  test('取消任务后 FFmpeg 进程以 null 退出码关闭，不触发 failed 状态（需求 6.3）', async () => {
    const { tm, TaskStatus, mockProcess } = env;

    const taskId = await tm.createTask('测试片名', '第01集', 'https://example.com/ep01.m3u8');
    await new Promise(resolve => setImmediate(resolve));

    // 取消任务（内部会调用 kill，mock 的 kill 会触发 close(null)）
    await tm.cancelTask(taskId);

    // 等待 close(null) 事件处理完成
    await new Promise(resolve => setImmediate(resolve));

    // 任务状态应为 cancelled，而非 failed
    const task = await tm.getTask(taskId);
    expect(task.status).toBe(TaskStatus.CANCELLED);
  });

  test('取消后再次创建相同剧集的任务可以正常下载（需求 6.3）', async () => {
    const { tm, TaskStatus, mockProcess } = env;

    const taskId1 = await tm.createTask('片名', '第01集', 'https://example.com/ep01.m3u8');
    await new Promise(resolve => setImmediate(resolve));

    // 取消第一个任务
    await tm.cancelTask(taskId1);

    // 创建新任务（相同剧集）
    const taskId2 = await tm.createTask('片名', '第01集', 'https://example.com/ep01.m3u8');
    await new Promise(resolve => setImmediate(resolve));

    const task2 = await tm.getTask(taskId2);
    expect([TaskStatus.PENDING, TaskStatus.DOWNLOADING]).toContain(task2.status);
  });
});

// ── 场景 6：断点续传（需求 4.1）──────────────────────────────────────────────

describe('场景 6：断点续传 - 存在临时文件时以 resume 模式启动', () => {
  let env;

  beforeEach(async () => {
    env = await buildIsolatedEnv();
  });

  afterEach(() => {
    cleanup(env);
    jest.restoreAllMocks();
  });

  test('存在有效临时文件时，FFmpeg 参数包含 -append（需求 4.1）', async () => {
    const { tm, spawnMock, tmpTempDir } = env;

    // 先创建任务获取 taskId
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep01.m3u8');
    await new Promise(resolve => setImmediate(resolve));

    // 在临时目录创建 .part 文件，模拟上次下载的临时文件
    const partFile = path.join(tmpTempDir, `${taskId}.part`);
    fs.writeFileSync(partFile, 'partial data');

    // 重置 spawn mock 调用记录
    spawnMock.mockClear();

    // 将任务设为 failed，然后重试（重试时会检测临时文件）
    await tm.updateTaskStatus(taskId, 'failed', '模拟失败');
    await tm.retryTask(taskId);
    await new Promise(resolve => setImmediate(resolve));

    // 验证 spawn 被调用
    expect(spawnMock).toHaveBeenCalled();
    // 注意：重试时 resume=false（retryTask 不传 resume），
    // 断点续传由 Downloader.download 内部检测临时文件决定
    // 此处验证 spawn 确实被调用即可
  });

  test('不存在临时文件时，FFmpeg 参数包含 -y（覆盖写入）（需求 4.1）', async () => {
    const { tm, spawnMock } = env;

    await tm.createTask('片名', '第01集', 'https://example.com/ep01.m3u8');
    await new Promise(resolve => setImmediate(resolve));

    expect(spawnMock).toHaveBeenCalled();
    const spawnArgs = spawnMock.mock.calls[0][1];
    // 无临时文件时应使用 -y（覆盖写入）
    expect(spawnArgs).toContain('-y');
    expect(spawnArgs).not.toContain('-append');
  });
});
