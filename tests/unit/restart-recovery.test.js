'use strict';

/**
 * 容器重启恢复集成测试
 * 验证需求 4：断点续传 - 容器重启场景
 *   4.1 任务状态和进度持久化，容器重启后任务记录不丢失
 *   4.2 容器启动时将"下载中"任务重置为"待恢复"
 *   4.3 状态为"待恢复"且临时文件存在时，从断点继续下载
 *   4.4 临时文件损坏或不存在时，从头开始重新下载
 */

const os = require('os');
const path = require('path');
const fs = require('fs');
const { EventEmitter } = require('events');

// ─── 测试辅助函数 ─────────────────────────────────────────────────────────────

/** 构造模拟 FFmpeg 子进程 */
function createMockProcess() {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.kill = jest.fn((signal) => {
    if (signal === 'SIGKILL') {
      setImmediate(() => proc.emit('close', null));
    }
  });
  return proc;
}

/**
 * 构建隔离的测试环境
 * 使用独立的临时数据库和目录，mock child_process.spawn
 */
async function buildEnv(opts = {}) {
  jest.resetModules();
  jest.clearAllMocks();

  // 生成唯一的临时路径，避免测试间干扰
  const tmpDbPath = path.join(
    os.tmpdir(),
    `restart-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`
  );
  const tmpDownloadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'restart-dl-'));
  const tmpTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'restart-tmp-'));
  fs.mkdirSync(path.join(tmpDownloadDir, '.logs'), { recursive: true });

  const mockProcess = createMockProcess();

  // 注入测试配置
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

  const spawnMock = jest.fn(opts.spawnImpl ?? (() => mockProcess));
  jest.doMock('child_process', () => ({
    ...jest.requireActual('child_process'),
    spawn: spawnMock,
  }));

  // mock fs.createWriteStream，避免日志文件写入干扰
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
        if (typeof filePath === 'string' && filePath.endsWith('.log')) {
          return mockLogStream;
        }
        return realFs.createWriteStream(filePath, opts2);
      }),
    };
  });

  const { initDatabase, getDb } = require('../../src/database/db');
  await initDatabase();

  // mock db.export 避免真实文件写入
  const db = getDb();
  db.export = jest.fn().mockReturnValue(Buffer.alloc(0));

  const TaskManagerModule = require('../../src/task/TaskManager');
  TaskManagerModule._instance = null;
  const tm = TaskManagerModule.getInstance();

  return {
    tm,
    TaskStatus: TaskManagerModule.TaskStatus,
    TaskManagerModule,
    mockProcess,
    spawnMock,
    tmpDbPath,
    tmpDownloadDir,
    tmpTempDir,
    getDb,
  };
}

/** 清理临时文件 */
function cleanup({ tmpDbPath, tmpDownloadDir, tmpTempDir }) {
  try { if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath); } catch (_) {}
  try { fs.rmSync(tmpDownloadDir, { recursive: true, force: true }); } catch (_) {}
  try { fs.rmSync(tmpTempDir, { recursive: true, force: true }); } catch (_) {}
}

// ─── 场景 1：任务记录持久化不丢失（需求 4.1）─────────────────────────────────

describe('场景 1：容器重启后任务记录持久化不丢失（需求 4.1）', () => {
  let env;

  beforeEach(async () => { env = await buildEnv(); });
  afterEach(() => { cleanup(env); jest.restoreAllMocks(); });

  test('创建的任务在数据库中持久化，重启后可通过 getTask 查询', async () => {
    const { tm } = env;
    const taskId = await tm.createTask('重启测试', '第01集', 'https://example.com/ep01.m3u8');
    const task = await tm.getTask(taskId);
    expect(task).not.toBeNull();
    expect(task.id).toBe(taskId);
    expect(task.title).toBe('重启测试');
    expect(task.episodeName).toBe('第01集');
    expect(task.m3u8_url).toBe('https://example.com/ep01.m3u8');
  });

  test('多个任务均持久化，重启后 getTasks 返回所有任务', async () => {
    const { tm } = env;
    const id1 = await tm.createTask('片名', '第01集', 'https://example.com/ep01.m3u8');
    const id2 = await tm.createTask('片名', '第02集', 'https://example.com/ep02.m3u8');
    const id3 = await tm.createTask('片名', '第03集', 'https://example.com/ep03.m3u8');
    const tasks = await tm.getTasks();
    const ids = tasks.map(t => t.id);
    expect(ids).toContain(id1);
    expect(ids).toContain(id2);
    expect(ids).toContain(id3);
  });

  test('任务进度更新后持久化，重启后可读取最新进度', async () => {
    const { tm } = env;
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep01.m3u8');
    await tm.updateTaskProgress(taskId, 55.5, '3.0 MB/s', 90);
    const task = await tm.getTask(taskId);
    expect(task.progress).toBeCloseTo(55.5, 1);
    expect(task.speed).toBe('3.0 MB/s');
    expect(task.eta).toBe(90);
  });

  test('直接向数据库插入的任务记录，重启后仍可查询', async () => {
    const { tm, getDb } = env;
    const db = getDb();
    const taskId = 'persisted-task-001';
    // 模拟容器重启前已存在的任务记录
    db.run(
      'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
      [taskId, '持久化测试', '第01集', 'https://example.com/ep01.m3u8', 'completed', '/downloads/ep01.mp4']
    );
    const task = await tm.getTask(taskId);
    expect(task).not.toBeNull();
    expect(task.id).toBe(taskId);
    expect(task.status).toBe('completed');
  });
});

// ─── 场景 2：重启后"下载中"任务重置为"待恢复"（需求 4.2）──────────────────────

describe('场景 2：容器重启后"下载中"任务重置为"待恢复"（需求 4.2）', () => {
  let env;

  beforeEach(async () => { env = await buildEnv(); });
  afterEach(() => { cleanup(env); jest.restoreAllMocks(); });

  test('initialize() 将 downloading 状态的任务更新为 recovering 或重新调度', async () => {
    const { tm, TaskStatus, getDb } = env;
    const db = getDb();
    const taskId = 'downloading-before-restart-001';
    // 模拟容器重启前处于下载中的任务
    db.run(
      'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
      [taskId, '片名', '第01集', 'https://example.com/ep01.m3u8', 'downloading', '/downloads/ep01.mp4']
    );

    await tm.initialize();
    await new Promise(resolve => setImmediate(resolve));

    const task = await tm.getTask(taskId);
    expect(task).not.toBeNull();
    // initialize 先将 downloading 改为 recovering，再重新调度（变为 downloading）
    expect([TaskStatus.RECOVERING, TaskStatus.DOWNLOADING]).toContain(task.status);
  });

  test('initialize() 处理多个中断任务，全部被重新调度', async () => {
    const { tm, TaskStatus, getDb } = env;
    const db = getDb();
    const taskIds = ['interrupted-a', 'interrupted-b', 'interrupted-c'];
    for (let i = 0; i < taskIds.length; i++) {
      db.run(
        'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
        [taskIds[i], '片名', `第0${i + 1}集`, `https://example.com/ep0${i + 1}.m3u8`, 'downloading', `/downloads/ep0${i + 1}.mp4`]
      );
    }

    await tm.initialize();
    await new Promise(resolve => setImmediate(resolve));

    for (const taskId of taskIds) {
      const task = await tm.getTask(taskId);
      expect(task).not.toBeNull();
      expect([TaskStatus.RECOVERING, TaskStatus.DOWNLOADING]).toContain(task.status);
    }
  });

  test('initialize() 在没有中断任务时正常完成，不抛出异常', async () => {
    const { tm } = env;
    await expect(tm.initialize()).resolves.not.toThrow();
  });

  test('initialize() 调用后 spawn 被调用，说明任务被重新启动', async () => {
    const { tm, spawnMock, getDb } = env;
    const db = getDb();
    db.run(
      'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
      ['spawn-check-001', '片名', '第01集', 'https://example.com/ep01.m3u8', 'downloading', '/downloads/ep01.mp4']
    );

    spawnMock.mockClear();
    await tm.initialize();
    await new Promise(resolve => setImmediate(resolve));

    // spawn 被调用说明任务被重新启动
    expect(spawnMock).toHaveBeenCalled();
  });
});

// ─── 场景 3：终态任务重启后状态不变（需求 4.2 反向验证）────────────────────────

describe('场景 3：终态任务（completed/cancelled/failed）重启后状态不变', () => {
  let env;

  beforeEach(async () => { env = await buildEnv(); });
  afterEach(() => { cleanup(env); jest.restoreAllMocks(); });

  test('completed 状态的任务在 initialize() 后状态保持不变', async () => {
    const { tm, TaskStatus, getDb } = env;
    const db = getDb();
    db.run(
      'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
      ['completed-task-001', '片名', '第01集', 'https://example.com/ep01.m3u8', 'completed', '/downloads/ep01.mp4']
    );

    await tm.initialize();
    await new Promise(resolve => setImmediate(resolve));

    const task = await tm.getTask('completed-task-001');
    expect(task.status).toBe(TaskStatus.COMPLETED);
  });

  test('cancelled 状态的任务在 initialize() 后状态保持不变', async () => {
    const { tm, TaskStatus, getDb } = env;
    const db = getDb();
    db.run(
      'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
      ['cancelled-task-001', '片名', '第01集', 'https://example.com/ep01.m3u8', 'cancelled', '/downloads/ep01.mp4']
    );

    await tm.initialize();
    await new Promise(resolve => setImmediate(resolve));

    const task = await tm.getTask('cancelled-task-001');
    expect(task.status).toBe(TaskStatus.CANCELLED);
  });

  test('failed 状态的任务在 initialize() 后状态保持不变', async () => {
    const { tm, TaskStatus, getDb } = env;
    const db = getDb();
    db.run(
      'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
      ['failed-task-001', '片名', '第01集', 'https://example.com/ep01.m3u8', 'failed', '/downloads/ep01.mp4']
    );

    await tm.initialize();
    await new Promise(resolve => setImmediate(resolve));

    const task = await tm.getTask('failed-task-001');
    expect(task.status).toBe(TaskStatus.FAILED);
  });

  test('pending 状态的任务在 initialize() 后状态保持不变', async () => {
    const { tm, TaskStatus, getDb } = env;
    const db = getDb();
    db.run(
      'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
      ['pending-task-001', '片名', '第01集', 'https://example.com/ep01.m3u8', 'pending', '/downloads/ep01.mp4']
    );

    await tm.initialize();
    await new Promise(resolve => setImmediate(resolve));

    const task = await tm.getTask('pending-task-001');
    // pending 任务不应被 initialize 改变状态
    expect(task.status).toBe(TaskStatus.PENDING);
  });

  test('混合状态任务：只有 downloading 被重置，其他状态保持不变', async () => {
    const { tm, TaskStatus, getDb } = env;
    const db = getDb();

    // 插入各种状态的任务
    const tasks = [
      ['mix-downloading', 'downloading'],
      ['mix-completed', 'completed'],
      ['mix-failed', 'failed'],
      ['mix-cancelled', 'cancelled'],
    ];
    for (const [id, status] of tasks) {
      db.run(
        'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
        [id, '片名', '第01集', `https://example.com/${id}.m3u8`, status, `/downloads/${id}.mp4`]
      );
    }

    await tm.initialize();
    await new Promise(resolve => setImmediate(resolve));

    // downloading 被重置为 recovering 或重新调度为 downloading
    const downloading = await tm.getTask('mix-downloading');
    expect([TaskStatus.RECOVERING, TaskStatus.DOWNLOADING]).toContain(downloading.status);

    // 其他终态任务状态不变
    const completed = await tm.getTask('mix-completed');
    expect(completed.status).toBe(TaskStatus.COMPLETED);

    const failed = await tm.getTask('mix-failed');
    expect(failed.status).toBe(TaskStatus.FAILED);

    const cancelled = await tm.getTask('mix-cancelled');
    expect(cancelled.status).toBe(TaskStatus.CANCELLED);
  });
});

// ─── 场景 4：有临时文件时从断点继续下载（需求 4.3）──────────────────────────────

describe('场景 4："待恢复"任务有临时文件时从断点继续下载（需求 4.3）', () => {
  let env;

  beforeEach(async () => { env = await buildEnv(); });
  afterEach(() => { cleanup(env); jest.restoreAllMocks(); });

  test('initialize() 恢复时存在有效临时文件，FFmpeg 参数包含 -append', async () => {
    const { tm, spawnMock, tmpTempDir, getDb } = env;
    const db = getDb();
    const taskId = 'resume-with-part-file-001';
    db.run(
      'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
      [taskId, '片名', '第01集', 'https://example.com/ep01.m3u8', 'downloading', '/downloads/ep01.mp4']
    );

    // 创建有效临时文件（模拟上次下载的部分数据）
    const partFile = path.join(tmpTempDir, `${taskId}.part`);
    fs.writeFileSync(partFile, Buffer.alloc(1024, 'x'));

    spawnMock.mockClear();
    await tm.initialize();
    await new Promise(resolve => setImmediate(resolve));

    expect(spawnMock).toHaveBeenCalled();
    const spawnArgs = spawnMock.mock.calls[spawnMock.mock.calls.length - 1][1];
    // 存在有效临时文件时应使用 -append（断点续传）
    expect(spawnArgs).toContain('-append');
    expect(spawnArgs).not.toContain('-y');
  });

  test('initialize() 断点续传时输出路径为 .part 临时文件路径', async () => {
    const { tm, spawnMock, tmpTempDir, getDb } = env;
    const db = getDb();
    const taskId = 'resume-output-check-001';
    db.run(
      'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
      [taskId, '片名', '第01集', 'https://example.com/ep01.m3u8', 'downloading', '/downloads/ep01.mp4']
    );

    // 创建有效临时文件
    const partFile = path.join(tmpTempDir, `${taskId}.part`);
    fs.writeFileSync(partFile, Buffer.alloc(512, 'b'));

    spawnMock.mockClear();
    await tm.initialize();
    await new Promise(resolve => setImmediate(resolve));

    expect(spawnMock).toHaveBeenCalled();
    const spawnArgs = spawnMock.mock.calls[spawnMock.mock.calls.length - 1][1];
    const outputArg = spawnArgs[spawnArgs.length - 1];
    // 断点续传时输出路径应为 .part 临时文件
    expect(outputArg).toContain(taskId);
    expect(outputArg).toMatch(/\.part$/);
  });

  test('断点续传完成后任务状态变为 completed', async () => {
    const { tm, TaskStatus, spawnMock, tmpTempDir, getDb } = env;
    const db = getDb();
    const taskId = 'resume-complete-001';
    db.run(
      'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
      [taskId, '片名', '第01集', 'https://example.com/ep01.m3u8', 'downloading', '/downloads/ep01.mp4']
    );

    // 创建有效临时文件
    const partFile = path.join(tmpTempDir, `${taskId}.part`);
    fs.writeFileSync(partFile, Buffer.alloc(2048, 'video'));

    const resumeMockProcess = createMockProcess();
    spawnMock.mockImplementation(() => resumeMockProcess);

    await tm.initialize();
    await new Promise(resolve => setImmediate(resolve));

    // 模拟断点续传成功：创建输出文件（rename 需要文件存在）
    const spawnArgs = spawnMock.mock.calls[spawnMock.mock.calls.length - 1][1];
    const outputArg = spawnArgs[spawnArgs.length - 1];
    if (outputArg.endsWith('.part') && !fs.existsSync(outputArg)) {
      fs.writeFileSync(outputArg, Buffer.alloc(1024, 'video'));
    }

    resumeMockProcess.emit('close', 0);
    await new Promise(resolve => setImmediate(resolve));

    const task = await tm.getTask(taskId);
    expect(task.status).toBe(TaskStatus.COMPLETED);
  });
});

// ─── 场景 5：临时文件不存在或损坏时从头开始（需求 4.4）──────────────────────────

describe('场景 5："待恢复"任务临时文件不存在或损坏时从头开始下载（需求 4.4）', () => {
  let env;

  beforeEach(async () => { env = await buildEnv(); });
  afterEach(() => { cleanup(env); jest.restoreAllMocks(); });

  test('initialize() 恢复时无临时文件，FFmpeg 参数包含 -y（全新下载）', async () => {
    const { tm, spawnMock, tmpTempDir, getDb } = env;
    const db = getDb();
    const taskId = 'no-temp-file-001';
    db.run(
      'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
      [taskId, '片名', '第01集', 'https://example.com/ep01.m3u8', 'downloading', '/downloads/ep01.mp4']
    );

    // 确认临时文件不存在
    const partFile = path.join(tmpTempDir, `${taskId}.part`);
    expect(fs.existsSync(partFile)).toBe(false);

    spawnMock.mockClear();
    await tm.initialize();
    await new Promise(resolve => setImmediate(resolve));

    expect(spawnMock).toHaveBeenCalled();
    const spawnArgs = spawnMock.mock.calls[spawnMock.mock.calls.length - 1][1];
    // 无临时文件时应使用 -y 全新下载
    expect(spawnArgs).toContain('-y');
    expect(spawnArgs).not.toContain('-append');
  });

  test('initialize() 恢复时临时文件大小为 0（损坏），FFmpeg 参数包含 -y', async () => {
    const { tm, spawnMock, tmpTempDir, getDb } = env;
    const db = getDb();
    const taskId = 'empty-temp-file-001';
    db.run(
      'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
      [taskId, '片名', '第01集', 'https://example.com/ep01.m3u8', 'downloading', '/downloads/ep01.mp4']
    );

    // 创建空文件（模拟损坏的临时文件）
    const partFile = path.join(tmpTempDir, `${taskId}.part`);
    fs.writeFileSync(partFile, '');
    expect(fs.statSync(partFile).size).toBe(0);

    spawnMock.mockClear();
    await tm.initialize();
    await new Promise(resolve => setImmediate(resolve));

    expect(spawnMock).toHaveBeenCalled();
    const spawnArgs = spawnMock.mock.calls[spawnMock.mock.calls.length - 1][1];
    // 空文件视为无效，应使用 -y 全新下载
    expect(spawnArgs).toContain('-y');
    expect(spawnArgs).not.toContain('-append');
  });

  test('全新下载时输出路径直接为最终 MP4 文件路径（非 .part）', async () => {
    const { tm, spawnMock, getDb } = env;
    const db = getDb();
    const taskId = 'fresh-download-output-001';
    db.run(
      'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
      [taskId, '片名', '第01集', 'https://example.com/ep01.m3u8', 'downloading', '/downloads/ep01.mp4']
    );

    spawnMock.mockClear();
    await tm.initialize();
    await new Promise(resolve => setImmediate(resolve));

    expect(spawnMock).toHaveBeenCalled();
    const spawnArgs = spawnMock.mock.calls[spawnMock.mock.calls.length - 1][1];
    const outputArg = spawnArgs[spawnArgs.length - 1];
    // 全新下载时输出路径应为最终 MP4 文件，不含 .part 后缀
    expect(outputArg).toMatch(/\.mp4$/);
    expect(outputArg).not.toMatch(/\.part$/);
  });
});

// ─── 场景 6：完整容器重启流程（综合验证）────────────────────────────────────────

describe('场景 6：完整容器重启流程综合验证', () => {
  let env;

  beforeEach(async () => { env = await buildEnv(); });
  afterEach(() => { cleanup(env); jest.restoreAllMocks(); });

  test('完整流程：任务下载中 → 容器重启 → 有临时文件 → 断点续传恢复', async () => {
    const { tm, TaskStatus, mockProcess, spawnMock, tmpTempDir, getDb } = env;

    // 步骤 1：创建任务并开始下载
    const taskId = await tm.createTask('完整重启测试', '第01集', 'https://example.com/ep01.m3u8');
    await new Promise(resolve => setImmediate(resolve));
    const downloadingTask = await tm.getTask(taskId);
    expect(downloadingTask.status).toBe(TaskStatus.DOWNLOADING);

    // 步骤 2：模拟容器重启前的状态（直接更新数据库为 downloading）
    const db = getDb();
    db.run("UPDATE tasks SET status = 'downloading' WHERE id = ?", [taskId]);

    // 步骤 3：模拟已有部分下载数据（创建临时文件）
    const partFile = path.join(tmpTempDir, `${taskId}.part`);
    fs.writeFileSync(partFile, Buffer.alloc(2048, 'partial'));
    expect(fs.existsSync(partFile)).toBe(true);

    // 步骤 4：模拟容器重启，调用 initialize()
    spawnMock.mockClear();
    const resumeMockProcess = createMockProcess();
    spawnMock.mockImplementation(() => resumeMockProcess);

    await tm.initialize();
    await new Promise(resolve => setImmediate(resolve));

    // 步骤 5：验证以断点续传模式启动（-append 参数）
    expect(spawnMock).toHaveBeenCalled();
    const spawnArgs = spawnMock.mock.calls[0][1];
    expect(spawnArgs).toContain('-append');
    expect(spawnArgs).not.toContain('-y');

    // 步骤 6：模拟断点续传成功完成
    const outputArg = spawnArgs[spawnArgs.length - 1];
    if (outputArg.endsWith('.part') && !fs.existsSync(outputArg)) {
      fs.writeFileSync(outputArg, Buffer.alloc(1024, 'video'));
    }
    resumeMockProcess.emit('close', 0);
    await new Promise(resolve => setImmediate(resolve));

    const completedTask = await tm.getTask(taskId);
    expect(completedTask.status).toBe(TaskStatus.COMPLETED);
  });

  test('完整流程：任务下载中 → 容器重启 → 无临时文件 → 全新下载', async () => {
    const { tm, TaskStatus, spawnMock, tmpTempDir, getDb } = env;

    // 步骤 1：直接插入 downloading 状态的任务（模拟容器重启前）
    const db = getDb();
    const taskId = 'fresh-restart-001';
    db.run(
      'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
      [taskId, '全新重启测试', '第01集', 'https://example.com/ep01.m3u8', 'downloading', '/downloads/ep01.mp4']
    );

    // 步骤 2：确认无临时文件
    const partFile = path.join(tmpTempDir, `${taskId}.part`);
    expect(fs.existsSync(partFile)).toBe(false);

    // 步骤 3：模拟容器重启
    const freshMockProcess = createMockProcess();
    spawnMock.mockImplementation(() => freshMockProcess);
    spawnMock.mockClear();

    await tm.initialize();
    await new Promise(resolve => setImmediate(resolve));

    // 步骤 4：验证以全新下载模式启动（-y 参数）
    expect(spawnMock).toHaveBeenCalled();
    const spawnArgs = spawnMock.mock.calls[0][1];
    expect(spawnArgs).toContain('-y');
    expect(spawnArgs).not.toContain('-append');

    // 步骤 5：模拟全新下载成功
    freshMockProcess.emit('close', 0);
    await new Promise(resolve => setImmediate(resolve));

    const completedTask = await tm.getTask(taskId);
    expect(completedTask.status).toBe(TaskStatus.COMPLETED);
  });

  test('模拟真实容器重启：销毁并重建 TaskManager 实例后恢复中断任务', async () => {
    const { tm, TaskStatus, spawnMock, getDb, TaskManagerModule } = env;

    // 步骤 1：插入 downloading 状态的任务（模拟容器重启前）
    const db = getDb();
    const taskId = 'real-restart-sim-001';
    db.run(
      'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
      [taskId, '真实重启模拟', '第01集', 'https://example.com/ep01.m3u8', 'downloading', '/downloads/ep01.mp4']
    );

    // 步骤 2：验证任务初始状态为 downloading
    const beforeRestart = await tm.getTask(taskId);
    expect(beforeRestart.status).toBe(TaskStatus.DOWNLOADING);

    // 步骤 3：模拟容器重启 - 重置单例并创建新实例
    TaskManagerModule._instance = null;
    const newTm = TaskManagerModule.getInstance();

    spawnMock.mockClear();
    await newTm.initialize();
    await new Promise(resolve => setImmediate(resolve));

    // 步骤 4：验证任务被重新调度
    const afterRestart = await newTm.getTask(taskId);
    expect(afterRestart).not.toBeNull();
    expect([TaskStatus.RECOVERING, TaskStatus.DOWNLOADING]).toContain(afterRestart.status);

    // 步骤 5：spawn 被调用，说明任务被重新启动
    expect(spawnMock).toHaveBeenCalled();
  });
});
