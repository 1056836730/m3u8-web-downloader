'use strict';

/**
 * 断点续传集成测试
 * 验证需求 4：断点续传
 *   4.1 任务状态和进度持久化，容器重启后不丢失
 *   4.2 容器启动时将"下载中"任务重置为"待恢复"
 *   4.3 状态为"待恢复"且临时文件存在时，从断点继续下载
 *   4.4 临时文件损坏或不存在时，从头开始重新下载
 */

const os = require('os');
const path = require('path');
const fs = require('fs');
const { EventEmitter } = require('events');

//  测试辅助 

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

  const tmpDbPath = path.join(
    os.tmpdir(),
    `resume-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`
  );
  const tmpDownloadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-dl-'));
  const tmpTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-tmp-'));
  fs.mkdirSync(path.join(tmpDownloadDir, '.logs'), { recursive: true });

  const mockProcess = createMockProcess();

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

  const db = getDb();
  db.export = jest.fn().mockReturnValue(Buffer.alloc(0));

  const TaskManagerModule = require('../../src/task/TaskManager');
  TaskManagerModule._instance = null;
  const tm = TaskManagerModule.getInstance();

  return {
    tm,
    TaskStatus: TaskManagerModule.TaskStatus,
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

//  场景 1：任务状态持久化（需求 4.1）

describe('场景 1：任务状态和进度持久化（需求 4.1）', () => {
  let env;

  beforeEach(async () => { env = await buildEnv(); });
  afterEach(() => { cleanup(env); jest.restoreAllMocks(); });

  test('创建的任务记录持久化到数据库，可通过 getTask 查询', async () => {
    const { tm } = env;
    const taskId = await tm.createTask('测试片名', '第01集', 'https://example.com/ep01.m3u8');
    const task = await tm.getTask(taskId);
    expect(task).not.toBeNull();
    expect(task.id).toBe(taskId);
    expect(task.m3u8_url).toBe('https://example.com/ep01.m3u8');
  });

  test('任务进度更新后可从数据库读取到最新进度', async () => {
    const { tm } = env;
    const taskId = await tm.createTask('测试片名', '第01集', 'https://example.com/ep01.m3u8');
    await tm.updateTaskProgress(taskId, 45.5, '2.5 MB/s', 120);
    const task = await tm.getTask(taskId);
    expect(task.progress).toBeCloseTo(45.5, 1);
    expect(task.speed).toBe('2.5 MB/s');
    expect(task.eta).toBe(120);
  });

  test('FFmpeg 正常退出后任务状态持久化为 completed', async () => {
    const { tm, TaskStatus, mockProcess } = env;
    const taskId = await tm.createTask('测试片名', '第01集', 'https://example.com/ep01.m3u8');
    await new Promise(resolve => setImmediate(resolve));
    mockProcess.emit('close', 0);
    await new Promise(resolve => setImmediate(resolve));
    const task = await tm.getTask(taskId);
    expect(task.status).toBe(TaskStatus.COMPLETED);
  });

  test('多个任务均持久化，getTasks 返回所有任务', async () => {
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

  test('任务失败时错误信息持久化到数据库', async () => {
    const { tm, TaskStatus, mockProcess } = env;
    const taskId = await tm.createTask('测试片名', '第01集', 'https://example.com/ep01.m3u8');
    await new Promise(resolve => setImmediate(resolve));
    mockProcess.stderr.emit('data', Buffer.from('Connection refused\n'));
    mockProcess.emit('close', 1);
    await new Promise(resolve => setImmediate(resolve));
    const task = await tm.getTask(taskId);
    expect(task.status).toBe(TaskStatus.FAILED);
    expect(task.errorMessage).not.toBeNull();
    expect(task.errorMessage.length).toBeGreaterThan(0);
  });
});

//  场景 2：容器重启时将"下载中"任务重置为"待恢复"（需求 4.2）

describe('场景 2：容器重启时将"下载中"任务重置为"待恢复"（需求 4.2）', () => {
  let env;

  beforeEach(async () => { env = await buildEnv(); });
  afterEach(() => { cleanup(env); jest.restoreAllMocks(); });

  test('initialize() 将数据库中 downloading 状态的任务更新为 recovering', async () => {
    const { tm, TaskStatus, getDb } = env;
    const db = getDb();
    const taskId = 'test-interrupted-task-001';
    db.run(
      'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
      [taskId, '片名', '第01集', 'https://example.com/ep01.m3u8', 'downloading', '/downloads/片名_第01集.mp4']
    );
    await tm.initialize();
    await new Promise(resolve => setImmediate(resolve));
    const task = await tm.getTask(taskId);
    expect(task).not.toBeNull();
    // initialize 将 downloading 改为 recovering，然后重新调度（变为 downloading）
    expect([TaskStatus.RECOVERING, TaskStatus.DOWNLOADING]).toContain(task.status);
  });

  test('initialize() 不影响非 downloading 状态的任务', async () => {
    const { tm, TaskStatus, getDb } = env;
    const db = getDb();
    db.run(
      'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
      ['completed-001', '片名', '第01集', 'https://example.com/ep01.m3u8', 'completed', '/downloads/ep01.mp4']
    );
    db.run(
      'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
      ['failed-001', '片名', '第02集', 'https://example.com/ep02.m3u8', 'failed', '/downloads/ep02.mp4']
    );
    await tm.initialize();
    await new Promise(resolve => setImmediate(resolve));
    const completed = await tm.getTask('completed-001');
    const failed = await tm.getTask('failed-001');
    expect(completed.status).toBe(TaskStatus.COMPLETED);
    expect(failed.status).toBe(TaskStatus.FAILED);
  });

  test('initialize() 处理多个中断任务，全部重新调度', async () => {
    const { tm, TaskStatus, getDb } = env;
    const db = getDb();
    const taskIds = ['interrupted-001', 'interrupted-002', 'interrupted-003'];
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

  test('initialize() 在没有中断任务时不报错', async () => {
    const { tm } = env;
    await expect(tm.initialize()).resolves.not.toThrow();
  });
});

//  场景 3：临时文件存在时从断点继续下载（需求 4.3）
// 断点续传通过 initialize() 触发（resume=true），而非 retryTask（resume=false）

describe('场景 3：临时文件存在时从断点继续下载（需求 4.3）', () => {
  let env;

  beforeEach(async () => { env = await buildEnv(); });
  afterEach(() => { cleanup(env); jest.restoreAllMocks(); });

  test('initialize() 恢复时存在有效临时文件，FFmpeg 参数包含 -append', async () => {
    const { tm, TaskStatus, spawnMock, tmpTempDir, getDb } = env;

    // 直接插入 downloading 状态的任务（模拟容器重启前）
    const db = getDb();
    const taskId = 'resume-with-temp-file-001';
    db.run(
      'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
      [taskId, '片名', '第01集', 'https://example.com/ep01.m3u8', 'downloading', '/downloads/片名_第01集.mp4']
    );

    // 创建有效临时文件（模拟上次下载的部分数据）
    const partFile = path.join(tmpTempDir, `${taskId}.part`);
    fs.writeFileSync(partFile, Buffer.alloc(1024, 'x'));
    expect(fs.existsSync(partFile)).toBe(true);

    spawnMock.mockClear();
    // 调用 initialize() 触发断点续传恢复
    await tm.initialize();
    await new Promise(resolve => setImmediate(resolve));

    expect(spawnMock).toHaveBeenCalled();
    const spawnArgs = spawnMock.mock.calls[spawnMock.mock.calls.length - 1][1];
    // 存在临时文件时应使用 -append（断点续传）
    expect(spawnArgs).toContain('-append');
    expect(spawnArgs).not.toContain('-y');
  });

  test('Downloader.hasValidTempFile 在临时文件存在时返回 true，不存在或为空时返回 false', async () => {
    const { tmpTempDir } = env;
    jest.resetModules();
    jest.doMock(require.resolve('../../src/config'), () => ({
      databasePath: ':memory:',
      downloadDir: os.tmpdir(),
      tempDir: tmpTempDir,
      ffmpegPath: '/usr/bin/ffmpeg',
      maxConcurrent: 3,
      ffmpeg: { logLevel: 'warning', userAgent: 'Mozilla/5.0', timeout: 30000000, rwTimeout: 30000000, reconnectDelay: 10 },
      websocket: { progressInterval: 1000 },
    }));

    const Downloader = require('../../src/task/Downloader');
    const downloader = new Downloader();
    const taskId = 'test-has-temp-file';
    const partFile = path.join(tmpTempDir, `${taskId}.part`);

    // 不存在时返回 false
    expect(await downloader.hasValidTempFile(taskId)).toBe(false);

    // 空文件时返回 false
    fs.writeFileSync(partFile, '');
    expect(await downloader.hasValidTempFile(taskId)).toBe(false);

    // 有内容时返回 true
    fs.writeFileSync(partFile, Buffer.alloc(512, 'a'));
    expect(await downloader.hasValidTempFile(taskId)).toBe(true);

    fs.unlinkSync(partFile);
  });

  test('initialize() 恢复时断点续传输出路径为 .part 临时文件路径', async () => {
    const { tm, spawnMock, tmpTempDir, getDb } = env;

    const db = getDb();
    const taskId = 'resume-output-path-001';
    db.run(
      'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
      [taskId, '片名', '第01集', 'https://example.com/ep01.m3u8', 'downloading', '/downloads/片名_第01集.mp4']
    );

    // 创建临时文件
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
});

//  场景 4：临时文件不存在或损坏时从头开始（需求 4.4）

describe('场景 4：临时文件不存在或损坏时从头开始下载（需求 4.4）', () => {
  let env;

  beforeEach(async () => { env = await buildEnv(); });
  afterEach(() => { cleanup(env); jest.restoreAllMocks(); });

  test('不存在临时文件时，FFmpeg 参数包含 -y（全新下载）', async () => {
    const { tm, spawnMock, tmpTempDir } = env;
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep01.m3u8');
    await new Promise(resolve => setImmediate(resolve));

    // 确认临时文件不存在
    const partFile = path.join(tmpTempDir, `${taskId}.part`);
    expect(fs.existsSync(partFile)).toBe(false);

    expect(spawnMock).toHaveBeenCalled();
    const spawnArgs = spawnMock.mock.calls[0][1];
    expect(spawnArgs).toContain('-y');
    expect(spawnArgs).not.toContain('-append');
  });

  test('initialize() 恢复时临时文件大小为 0（损坏），FFmpeg 参数包含 -y（全新下载）', async () => {
    const { tm, spawnMock, tmpTempDir, getDb } = env;

    const db = getDb();
    const taskId = 'resume-empty-temp-001';
    db.run(
      'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
      [taskId, '片名', '第01集', 'https://example.com/ep01.m3u8', 'downloading', '/downloads/片名_第01集.mp4']
    );

    // 创建空文件（模拟损坏）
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

  test('全新下载时输出路径直接为最终 MP4 文件路径', async () => {
    const { tm, spawnMock } = env;
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep01.m3u8');
    const task = await tm.getTask(taskId);
    await new Promise(resolve => setImmediate(resolve));

    expect(spawnMock).toHaveBeenCalled();
    const spawnArgs = spawnMock.mock.calls[0][1];
    const outputArg = spawnArgs[spawnArgs.length - 1];
    // 全新下载时输出路径应为最终 MP4 文件
    expect(outputArg).toBe(task.output_path);
    expect(outputArg).toMatch(/\.mp4$/);
    expect(outputArg).not.toMatch(/\.part$/);
  });

  test('失败后重试（无临时文件），任务最终完成', async () => {
    const { tm, TaskStatus, mockProcess, spawnMock, tmpTempDir } = env;
    const taskId = await tm.createTask('片名', '第01集', 'https://example.com/ep01.m3u8');
    await new Promise(resolve => setImmediate(resolve));

    // 模拟第一次下载失败
    mockProcess.emit('close', 1);
    await new Promise(resolve => setImmediate(resolve));

    const failedTask = await tm.getTask(taskId);
    expect(failedTask.status).toBe(TaskStatus.FAILED);

    // 确认没有临时文件（失败时会清理）
    const partFile = path.join(tmpTempDir, `${taskId}.part`);
    expect(fs.existsSync(partFile)).toBe(false);

    // 重试
    spawnMock.mockClear();
    const newMockProcess = createMockProcess();
    spawnMock.mockImplementation(() => newMockProcess);

    await tm.retryTask(taskId);
    await new Promise(resolve => setImmediate(resolve));

    // 验证重试时使用 -y（全新下载，因为 retryTask 不传 resume）
    expect(spawnMock).toHaveBeenCalled();
    const spawnArgs = spawnMock.mock.calls[0][1];
    expect(spawnArgs).toContain('-y');

    // 模拟重试成功
    newMockProcess.emit('close', 0);
    await new Promise(resolve => setImmediate(resolve));

    const retriedTask = await tm.getTask(taskId);
    expect(retriedTask.status).toBe(TaskStatus.COMPLETED);
  });
});

//  场景 5：完整断点续传流程（综合验证）

describe('场景 5：完整断点续传流程（综合验证）', () => {
  let env;

  beforeEach(async () => { env = await buildEnv(); });
  afterEach(() => { cleanup(env); jest.restoreAllMocks(); });

  test('完整流程：任务下载中  容器重启  临时文件存在  initialize 以断点续传模式恢复', async () => {
    const { tm, TaskStatus, mockProcess, spawnMock, tmpTempDir, getDb } = env;

    // 步骤 1：创建任务并开始下载
    const taskId = await tm.createTask('完整测试片名', '第01集', 'https://example.com/ep01.m3u8');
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

  test('模拟容器重启：initialize() 恢复中断任务并重新调度', async () => {
    const { tm, TaskStatus, spawnMock, getDb } = env;

    // 直接向数据库插入 downloading 状态的任务（模拟容器重启前）
    const db = getDb();
    const taskId = 'restart-recovery-task-001';
    db.run(
      'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
      [taskId, '重启测试', '第01集', 'https://example.com/ep01.m3u8', 'downloading', '/downloads/重启测试_第01集.mp4']
    );

    const beforeInit = await tm.getTask(taskId);
    expect(beforeInit.status).toBe(TaskStatus.DOWNLOADING);

    spawnMock.mockClear();
    await tm.initialize();
    await new Promise(resolve => setImmediate(resolve));

    // 任务被重新调度（recovering 或 downloading）
    const afterInit = await tm.getTask(taskId);
    expect([TaskStatus.RECOVERING, TaskStatus.DOWNLOADING]).toContain(afterInit.status);

    // spawn 被调用，说明任务被重新启动
    expect(spawnMock).toHaveBeenCalled();
  });
});
