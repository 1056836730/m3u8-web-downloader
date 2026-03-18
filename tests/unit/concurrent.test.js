'use strict';

/**
 * 并发控制集成测试
 * 验证需求 7：多任务并发控制
 *   7.1 支持配置最大并发下载数量，默认值为 3
 *   7.2 活跃任务数达到最大并发数时，新任务进入等待队列
 *   7.3 活跃任务完成/取消/失败时，自动从等待队列取出下一个任务
 *   7.4 运行时动态应用新的并发限制，无需重启服务
 */

const os = require('os');
const path = require('path');
const fs = require('fs');
const { EventEmitter } = require('events');

// ── 测试辅助 ──────────────────────────────────────────────────────────────────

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
 * 每个进程调用 spawnImpl 时返回一个新的独立 mock 进程
 */
async function buildEnv(opts = {}) {
  jest.resetModules();
  jest.clearAllMocks();

  const tmpDbPath = path.join(
    os.tmpdir(),
    `concurrent-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`
  );
  const tmpDownloadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'concurrent-dl-'));
  const tmpTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'concurrent-tmp-'));
  fs.mkdirSync(path.join(tmpDownloadDir, '.logs'), { recursive: true });

  // 每次 spawn 调用返回一个新的独立 mock 进程
  const spawnedProcesses = [];
  const spawnMock = jest.fn(opts.spawnImpl ?? (() => {
    const proc = createMockProcess();
    spawnedProcesses.push(proc);
    return proc;
  }));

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
    spawnMock,
    spawnedProcesses,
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

// ── 场景 1：默认并发数为 3（需求 7.1）────────────────────────────────────────

describe('场景 1：默认并发数为 3（需求 7.1）', () => {
  let env;

  beforeEach(async () => { env = await buildEnv({ maxConcurrent: 3 }); });
  afterEach(() => { cleanup(env); jest.restoreAllMocks(); });

  test('前 3 个任务直接进入 downloading 状态', async () => {
    const { tm, TaskStatus } = env;
    const ids = await Promise.all([
      tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8'),
      tm.createTask('片名', '第02集', 'https://example.com/ep2.m3u8'),
      tm.createTask('片名', '第03集', 'https://example.com/ep3.m3u8'),
    ]);
    for (const id of ids) {
      const task = await tm.getTask(id);
      expect(task.status).toBe(TaskStatus.DOWNLOADING);
    }
  });

  test('第 4 个任务进入 pending 等待状态', async () => {
    const { tm, TaskStatus } = env;
    await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    await tm.createTask('片名', '第02集', 'https://example.com/ep2.m3u8');
    await tm.createTask('片名', '第03集', 'https://example.com/ep3.m3u8');
    const id4 = await tm.createTask('片名', '第04集', 'https://example.com/ep4.m3u8');
    const task4 = await tm.getTask(id4);
    expect(task4.status).toBe(TaskStatus.PENDING);
  });

  test('spawn 被调用 3 次（3 个并发任务各启动一次 FFmpeg）', async () => {
    const { tm, spawnMock } = env;
    await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    await tm.createTask('片名', '第02集', 'https://example.com/ep2.m3u8');
    await tm.createTask('片名', '第03集', 'https://example.com/ep3.m3u8');
    await new Promise(resolve => setImmediate(resolve));
    expect(spawnMock).toHaveBeenCalledTimes(3);
  });

  test('第 4 个任务不立即启动 FFmpeg（spawn 仍只调用 3 次）', async () => {
    const { tm, spawnMock } = env;
    await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    await tm.createTask('片名', '第02集', 'https://example.com/ep2.m3u8');
    await tm.createTask('片名', '第03集', 'https://example.com/ep3.m3u8');
    await tm.createTask('片名', '第04集', 'https://example.com/ep4.m3u8');
    await new Promise(resolve => setImmediate(resolve));
    expect(spawnMock).toHaveBeenCalledTimes(3);
  });
});

// ── 场景 2：等待队列调度（需求 7.2, 7.3）─────────────────────────────────────

describe('场景 2：活跃任务完成后自动调度等待队列（需求 7.2, 7.3）', () => {
  let env;

  beforeEach(async () => { env = await buildEnv({ maxConcurrent: 2 }); });
  afterEach(() => { cleanup(env); jest.restoreAllMocks(); });

  test('活跃任务完成后，等待队列中的第一个任务自动启动', async () => {
    const { tm, TaskStatus, spawnedProcesses } = env;

    // 提交 3 个任务，maxConcurrent=2，第 3 个进入等待
    const id1 = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    const id2 = await tm.createTask('片名', '第02集', 'https://example.com/ep2.m3u8');
    const id3 = await tm.createTask('片名', '第03集', 'https://example.com/ep3.m3u8');
    await new Promise(resolve => setImmediate(resolve));

    expect((await tm.getTask(id1)).status).toBe(TaskStatus.DOWNLOADING);
    expect((await tm.getTask(id2)).status).toBe(TaskStatus.DOWNLOADING);
    expect((await tm.getTask(id3)).status).toBe(TaskStatus.PENDING);

    // 任务 1 完成
    spawnedProcesses[0].emit('close', 0);
    await new Promise(resolve => setImmediate(resolve));

    // 任务 3 应被自动调度为 downloading
    expect((await tm.getTask(id3)).status).toBe(TaskStatus.DOWNLOADING);
  });

  test('活跃任务失败后，等待队列中的任务自动启动', async () => {
    const { tm, TaskStatus, spawnedProcesses } = env;

    const id1 = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    const id2 = await tm.createTask('片名', '第02集', 'https://example.com/ep2.m3u8');
    const id3 = await tm.createTask('片名', '第03集', 'https://example.com/ep3.m3u8');
    await new Promise(resolve => setImmediate(resolve));

    expect((await tm.getTask(id3)).status).toBe(TaskStatus.PENDING);

    // 任务 1 失败
    spawnedProcesses[0].emit('close', 1);
    await new Promise(resolve => setImmediate(resolve));

    expect((await tm.getTask(id1)).status).toBe(TaskStatus.FAILED);
    // 任务 3 应被自动调度
    expect((await tm.getTask(id3)).status).toBe(TaskStatus.DOWNLOADING);
  });

  test('活跃任务取消后，等待队列中的任务自动启动', async () => {
    const { tm, TaskStatus } = env;

    const id1 = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    const id2 = await tm.createTask('片名', '第02集', 'https://example.com/ep2.m3u8');
    const id3 = await tm.createTask('片名', '第03集', 'https://example.com/ep3.m3u8');
    await new Promise(resolve => setImmediate(resolve));

    expect((await tm.getTask(id3)).status).toBe(TaskStatus.PENDING);

    // 取消任务 1
    await tm.cancelTask(id1);
    await new Promise(resolve => setImmediate(resolve));

    expect((await tm.getTask(id1)).status).toBe(TaskStatus.CANCELLED);
    // 任务 3 应被自动调度
    expect((await tm.getTask(id3)).status).toBe(TaskStatus.DOWNLOADING);
  });

  test('等待队列按 FIFO 顺序调度（先进先出）', async () => {
    const { tm, TaskStatus, spawnedProcesses } = env;

    // maxConcurrent=2，提交 4 个任务，任务 3 和 4 进入等待队列
    const id1 = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    await tm.createTask('片名', '第02集', 'https://example.com/ep2.m3u8');
    const id3 = await tm.createTask('片名', '第03集', 'https://example.com/ep3.m3u8');
    const id4 = await tm.createTask('片名', '第04集', 'https://example.com/ep4.m3u8');
    await new Promise(resolve => setImmediate(resolve));

    expect((await tm.getTask(id3)).status).toBe(TaskStatus.PENDING);
    expect((await tm.getTask(id4)).status).toBe(TaskStatus.PENDING);

    // 任务 1 完成，应先调度任务 3（FIFO）
    spawnedProcesses[0].emit('close', 0);
    await new Promise(resolve => setImmediate(resolve));

    expect((await tm.getTask(id3)).status).toBe(TaskStatus.DOWNLOADING);
    expect((await tm.getTask(id4)).status).toBe(TaskStatus.PENDING);
  });

  test('多个活跃任务依次完成，等待队列依次被消费', async () => {
    const { tm, TaskStatus, spawnedProcesses } = env;

    const id1 = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    const id2 = await tm.createTask('片名', '第02集', 'https://example.com/ep2.m3u8');
    const id3 = await tm.createTask('片名', '第03集', 'https://example.com/ep3.m3u8');
    const id4 = await tm.createTask('片名', '第04集', 'https://example.com/ep4.m3u8');
    await new Promise(resolve => setImmediate(resolve));

    // 任务 1 完成 → 任务 3 启动
    spawnedProcesses[0].emit('close', 0);
    await new Promise(resolve => setImmediate(resolve));
    expect((await tm.getTask(id3)).status).toBe(TaskStatus.DOWNLOADING);

    // 任务 2 完成 → 任务 4 启动
    spawnedProcesses[1].emit('close', 0);
    await new Promise(resolve => setImmediate(resolve));
    expect((await tm.getTask(id4)).status).toBe(TaskStatus.DOWNLOADING);
  });
});

// ── 场景 3：动态调整并发数（需求 7.4）────────────────────────────────────────

describe('场景 3：运行时动态调整并发数（需求 7.4）', () => {
  let env;

  beforeEach(async () => { env = await buildEnv({ maxConcurrent: 1 }); });
  afterEach(() => { cleanup(env); jest.restoreAllMocks(); });

  test('增大并发数后，等待队列中的任务立即被调度', async () => {
    const { tm, TaskStatus } = env;

    // maxConcurrent=1，任务 2、3 进入等待
    await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    const id2 = await tm.createTask('片名', '第02集', 'https://example.com/ep2.m3u8');
    const id3 = await tm.createTask('片名', '第03集', 'https://example.com/ep3.m3u8');

    expect((await tm.getTask(id2)).status).toBe(TaskStatus.PENDING);
    expect((await tm.getTask(id3)).status).toBe(TaskStatus.PENDING);

    // 动态增大并发数到 3
    await tm.updateMaxConcurrent(3);

    // 等待队列中的任务应立即被调度
    expect((await tm.getTask(id2)).status).toBe(TaskStatus.DOWNLOADING);
    expect((await tm.getTask(id3)).status).toBe(TaskStatus.DOWNLOADING);
  });

  test('减小并发数后，已有活跃任务不被中断', async () => {
    const { tm, TaskStatus } = env;

    // maxConcurrent=1，先提交 1 个任务
    const id1 = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    expect((await tm.getTask(id1)).status).toBe(TaskStatus.DOWNLOADING);

    // 增大到 3，再提交 2 个任务
    await tm.updateMaxConcurrent(3);
    const id2 = await tm.createTask('片名', '第02集', 'https://example.com/ep2.m3u8');
    const id3 = await tm.createTask('片名', '第03集', 'https://example.com/ep3.m3u8');
    expect((await tm.getTask(id2)).status).toBe(TaskStatus.DOWNLOADING);
    expect((await tm.getTask(id3)).status).toBe(TaskStatus.DOWNLOADING);

    // 减小并发数到 1，已有 3 个活跃任务不应被中断
    await tm.updateMaxConcurrent(1);
    expect((await tm.getTask(id1)).status).toBe(TaskStatus.DOWNLOADING);
    expect((await tm.getTask(id2)).status).toBe(TaskStatus.DOWNLOADING);
    expect((await tm.getTask(id3)).status).toBe(TaskStatus.DOWNLOADING);
  });

  test('减小并发数后，新提交的任务进入等待队列', async () => {
    const { tm, TaskStatus, spawnedProcesses } = env;

    // maxConcurrent=1，提交 1 个任务
    await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');

    // 增大到 2，再提交 1 个任务（共 2 个活跃）
    await tm.updateMaxConcurrent(2);
    await tm.createTask('片名', '第02集', 'https://example.com/ep2.m3u8');

    // 减小并发数到 1（已有 2 个活跃，不中断）
    await tm.updateMaxConcurrent(1);

    // 新提交的任务应进入等待队列
    const id3 = await tm.createTask('片名', '第03集', 'https://example.com/ep3.m3u8');
    expect((await tm.getTask(id3)).status).toBe(TaskStatus.PENDING);
  });

  test('动态调整并发数后，完成的任务仍能触发等待队列调度', async () => {
    const { tm, TaskStatus, spawnedProcesses } = env;

    // maxConcurrent=1，提交 2 个任务
    const id1 = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    const id2 = await tm.createTask('片名', '第02集', 'https://example.com/ep2.m3u8');
    await new Promise(resolve => setImmediate(resolve));

    expect((await tm.getTask(id2)).status).toBe(TaskStatus.PENDING);

    // 动态调整并发数（不变，仍为 1）
    await tm.updateMaxConcurrent(1);

    // 任务 1 完成，任务 2 应被调度
    spawnedProcesses[0].emit('close', 0);
    await new Promise(resolve => setImmediate(resolve));

    expect((await tm.getTask(id2)).status).toBe(TaskStatus.DOWNLOADING);
  });
});

// ── 场景 4：并发控制边界条件 ──────────────────────────────────────────────────

describe('场景 4：并发控制边界条件', () => {
  let env;

  afterEach(() => { cleanup(env); jest.restoreAllMocks(); });

  test('maxConcurrent=1 时，同一时刻只有 1 个任务处于 downloading 状态', async () => {
    env = await buildEnv({ maxConcurrent: 1 });
    const { tm, TaskStatus } = env;

    const ids = await Promise.all([
      tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8'),
      tm.createTask('片名', '第02集', 'https://example.com/ep2.m3u8'),
      tm.createTask('片名', '第03集', 'https://example.com/ep3.m3u8'),
    ]);

    const tasks = await Promise.all(ids.map(id => tm.getTask(id)));
    const downloadingCount = tasks.filter(t => t.status === TaskStatus.DOWNLOADING).length;
    const pendingCount = tasks.filter(t => t.status === TaskStatus.PENDING).length;

    expect(downloadingCount).toBe(1);
    expect(pendingCount).toBe(2);
  });

  test('maxConcurrent=5 时，5 个任务全部直接进入 downloading 状态', async () => {
    env = await buildEnv({ maxConcurrent: 5 });
    const { tm, TaskStatus } = env;

    const ids = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        tm.createTask('片名', `第0${i + 1}集`, `https://example.com/ep${i + 1}.m3u8`)
      )
    );

    for (const id of ids) {
      const task = await tm.getTask(id);
      expect(task.status).toBe(TaskStatus.DOWNLOADING);
    }
  });

  test('取消等待中的任务后，该任务不会被调度启动', async () => {
    env = await buildEnv({ maxConcurrent: 1 });
    const { tm, TaskStatus, spawnMock } = env;

    await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    const id2 = await tm.createTask('片名', '第02集', 'https://example.com/ep2.m3u8');
    await new Promise(resolve => setImmediate(resolve));

    expect((await tm.getTask(id2)).status).toBe(TaskStatus.PENDING);

    // 取消等待中的任务
    await tm.cancelTask(id2);
    expect((await tm.getTask(id2)).status).toBe(TaskStatus.CANCELLED);

    // spawn 只被调用 1 次（任务 2 从未启动）
    expect(spawnMock).toHaveBeenCalledTimes(1);
  });

  test('删除等待中的任务后，该任务从队列中移除', async () => {
    env = await buildEnv({ maxConcurrent: 1 });
    const { tm, TaskStatus } = env;

    await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    const id2 = await tm.createTask('片名', '第02集', 'https://example.com/ep2.m3u8');

    expect((await tm.getTask(id2)).status).toBe(TaskStatus.PENDING);

    // 删除等待中的任务
    await tm.deleteTask(id2);
    expect(await tm.getTask(id2)).toBeNull();
  });

  // Windows 不支持 SIGSTOP/SIGCONT，跳过此测试
  const pauseTest = process.platform === 'win32' ? test.skip : test;
  pauseTest('并发槽满时，暂停活跃任务不释放并发槽（等待任务不被调度）', async () => {
    env = await buildEnv({ maxConcurrent: 1 });
    const { tm, TaskStatus } = env;

    const id1 = await tm.createTask('片名', '第01集', 'https://example.com/ep1.m3u8');
    const id2 = await tm.createTask('片名', '第02集', 'https://example.com/ep2.m3u8');
    await new Promise(resolve => setImmediate(resolve));

    expect((await tm.getTask(id2)).status).toBe(TaskStatus.PENDING);

    // 暂停任务 1（不释放并发槽）
    await tm.pauseTask(id1);

    // 任务 2 仍应在等待队列中（暂停不触发调度）
    expect((await tm.getTask(id2)).status).toBe(TaskStatus.PENDING);
  });
});

// ── 场景 5：ConcurrentQueue 单元测试 ─────────────────────────────────────────

describe('场景 5：ConcurrentQueue 单元测试', () => {
  let Queue;

  beforeEach(() => {
    jest.resetModules();
    Queue = require('../../src/task/Queue');
  });

  test('初始状态：activeCount=0，waitingCount=0', () => {
    const q = new Queue(3, jest.fn(), jest.fn());
    expect(q.activeCount).toBe(0);
    expect(q.waitingCount).toBe(0);
    expect(q.maxConcurrent).toBe(3);
  });

  test('enqueue 在活跃槽空闲时调用 onStart 并加入活跃队列', async () => {
    const onStart = jest.fn().mockResolvedValue(undefined);
    const q = new Queue(2, onStart, jest.fn());

    await q.enqueue('task-1', false);
    expect(q.activeCount).toBe(1);
    expect(q.waitingCount).toBe(0);
    expect(onStart).toHaveBeenCalledWith('task-1', false);
  });

  test('enqueue 在活跃槽满时调用 onStatusUpdate 并加入等待队列', async () => {
    const onStatusUpdate = jest.fn().mockResolvedValue(undefined);
    const q = new Queue(1, jest.fn().mockResolvedValue(undefined), onStatusUpdate);

    await q.enqueue('task-1', false);
    await q.enqueue('task-2', false);

    expect(q.activeCount).toBe(1);
    expect(q.waitingCount).toBe(1);
    expect(onStatusUpdate).toHaveBeenCalledWith('task-2', 'pending');
  });

  test('onTaskDone 从活跃队列移除任务并调度下一个等待任务', async () => {
    const onStart = jest.fn().mockResolvedValue(undefined);
    const q = new Queue(1, onStart, jest.fn().mockResolvedValue(undefined));

    await q.enqueue('task-1', false);
    await q.enqueue('task-2', false);

    expect(q.activeCount).toBe(1);
    expect(q.waitingCount).toBe(1);

    await q.onTaskDone('task-1');

    expect(q.activeCount).toBe(1);
    expect(q.waitingCount).toBe(0);
    expect(onStart).toHaveBeenCalledWith('task-2', false);
  });

  test('removeAndSchedule 从活跃队列移除并调度等待任务', async () => {
    const onStart = jest.fn().mockResolvedValue(undefined);
    const q = new Queue(1, onStart, jest.fn().mockResolvedValue(undefined));

    await q.enqueue('task-1', false);
    await q.enqueue('task-2', false);

    await q.removeAndSchedule('task-1');

    expect(q.activeCount).toBe(1);
    expect(q.waitingCount).toBe(0);
    expect(onStart).toHaveBeenCalledWith('task-2', false);
  });

  test('removeAndSchedule 从等待队列移除任务', async () => {
    const q = new Queue(1, jest.fn().mockResolvedValue(undefined), jest.fn().mockResolvedValue(undefined));

    await q.enqueue('task-1', false);
    await q.enqueue('task-2', false);

    expect(q.waitingCount).toBe(1);

    await q.removeAndSchedule('task-2');

    expect(q.waitingCount).toBe(0);
  });

  test('isActive 和 isWaiting 正确反映任务位置', async () => {
    const q = new Queue(1, jest.fn().mockResolvedValue(undefined), jest.fn().mockResolvedValue(undefined));

    await q.enqueue('task-1', false);
    await q.enqueue('task-2', false);

    expect(q.isActive('task-1')).toBe(true);
    expect(q.isWaiting('task-1')).toBe(false);
    expect(q.isActive('task-2')).toBe(false);
    expect(q.isWaiting('task-2')).toBe(true);
  });

  test('updateMaxConcurrent 增大时立即调度等待任务', async () => {
    const onStart = jest.fn().mockResolvedValue(undefined);
    const q = new Queue(1, onStart, jest.fn().mockResolvedValue(undefined));

    await q.enqueue('task-1', false);
    await q.enqueue('task-2', false);
    await q.enqueue('task-3', false);

    expect(q.activeCount).toBe(1);
    expect(q.waitingCount).toBe(2);

    await q.updateMaxConcurrent(3);

    expect(q.activeCount).toBe(3);
    expect(q.waitingCount).toBe(0);
  });

  test('updateMaxConcurrent 减小时不中断已有活跃任务', async () => {
    const q = new Queue(3, jest.fn().mockResolvedValue(undefined), jest.fn().mockResolvedValue(undefined));

    await q.enqueue('task-1', false);
    await q.enqueue('task-2', false);
    await q.enqueue('task-3', false);

    expect(q.activeCount).toBe(3);

    await q.updateMaxConcurrent(1);

    // 已有 3 个活跃任务，不被中断
    expect(q.activeCount).toBe(3);
    expect(q.maxConcurrent).toBe(1);
  });

  test('resume 模式的任务以 resume=true 调用 onStart', async () => {
    const onStart = jest.fn().mockResolvedValue(undefined);
    const q = new Queue(2, onStart, jest.fn().mockResolvedValue(undefined));

    await q.enqueue('task-1', true);

    expect(onStart).toHaveBeenCalledWith('task-1', true);
  });

  test('等待队列中的 resume 模式任务被调度时保留 resume 标志', async () => {
    const onStart = jest.fn().mockResolvedValue(undefined);
    const q = new Queue(1, onStart, jest.fn().mockResolvedValue(undefined));

    await q.enqueue('task-1', false);
    await q.enqueue('task-2', true); // resume 模式

    await q.onTaskDone('task-1');

    // task-2 应以 resume=true 被调度
    expect(onStart).toHaveBeenCalledWith('task-2', true);
  });
});
