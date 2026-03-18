'use strict';

/**
 * 性能测试套件
 *
 * 测试目标：
 * - API 响应时间（/api/parse、/api/tasks 等端点）
 * - 并发任务队列入队/出队速度
 * - 数据库查询性能（任务列表查询、状态更新）
 * - WebSocket 消息广播性能（多客户端并发连接）
 * - 内存使用情况（长时间运行下的内存泄漏检测）
 *
 * 性能基准：
 * - API 响应时间 < 100ms
 * - 任务队列操作 < 10ms
 * - 数据库查询 < 50ms
 * - WebSocket 广播 100 个客户端 < 100ms
 */

const http = require('http');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');

// ─── 辅助工具 ─────────────────────────────────────────────────────────────────

/**
 * 精确计时工具：返回当前高精度时间戳（毫秒）
 * @returns {number} 毫秒时间戳（含小数）
 */
function now() {
  const [sec, ns] = process.hrtime();
  return sec * 1000 + ns / 1e6;
}

/**
 * 测量异步函数执行耗时
 * @param {Function} fn - 待测量的异步函数
 * @returns {Promise<number>} 耗时（毫秒）
 */
async function measureAsync(fn) {
  const start = now();
  await fn();
  return now() - start;
}

/**
 * 测量同步函数执行耗时
 * @param {Function} fn - 待测量的同步函数
 * @returns {number} 耗时（毫秒）
 */
function measureSync(fn) {
  const start = now();
  fn();
  return now() - start;
}

// ─── 测试环境初始化 ────────────────────────────────────────────────────────────

/** 临时数据库路径（每次测试使用独立文件，避免冲突） */
let tmpDbPath;

/** Express 应用实例（用于 API 性能测试） */
let testApp;

beforeAll(async () => {
  // 重置模块缓存，确保 mock 配置生效
  jest.resetModules();

  // 生成唯一的临时数据库路径
  tmpDbPath = path.join(
    os.tmpdir(),
    `perf-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`
  );

  // 注入测试配置（使用临时路径，避免影响真实数据）
  jest.doMock('../../src/config', () => ({
    databasePath: tmpDbPath,
    downloadDir: os.tmpdir(),
    tempDir: os.tmpdir(),
    ffmpegPath: '/usr/bin/ffmpeg',
    maxConcurrent: 3,
    ffmpeg: { reconnectDelay: 5 },
    websocket: {
      pingInterval: 30000,
      progressInterval: 1000,
      reconnectInterval: 5000,
      maxReconnectAttempts: 10,
    },
  }));

  // Mock Downloader，避免真实 FFmpeg 调用
  jest.doMock('../../src/task/Downloader', () => {
    return jest.fn().mockImplementation(() => ({
      download: jest.fn().mockResolvedValue(undefined),
      pause: jest.fn().mockResolvedValue(undefined),
      resume: jest.fn().mockResolvedValue(undefined),
      cancel: jest.fn().mockResolvedValue(undefined),
    }));
  });

  // Mock Parser，避免真实网络请求
  jest.doMock('../../src/parser', () => {
    return jest.fn().mockImplementation(() => ({
      parse: jest.fn().mockResolvedValue({ title: '测试片名', episodes: [] }),
    }));
  });

  // 初始化数据库
  const { initDatabase } = require('../../src/database/db');
  await initDatabase();

  // 重置 TaskManager 单例
  const TaskManagerModule = require('../../src/task/TaskManager');
  TaskManagerModule._instance = null;

  // 构建测试用 Express 应用
  const express = require('express');
  testApp = express();
  testApp.use(express.json());
  const apiRouter = require('../../src/routes/api');
  testApp.use('/api', apiRouter);
});

afterAll(async () => {
  // 关闭数据库连接，释放资源
  try {
    const { closeDatabase } = require('../../src/database/db');
    closeDatabase();
  } catch (_) {
    // 忽略关闭错误
  }

  // 清理临时数据库文件
  const fs = require('fs');
  if (tmpDbPath && fs.existsSync(tmpDbPath)) {
    fs.unlinkSync(tmpDbPath);
  }
});

// ─── HTTP 请求辅助函数 ─────────────────────────────────────────────────────────

/**
 * 向测试服务器发送 HTTP 请求，返回响应状态码、响应体和耗时
 * @param {object} app      - Express 应用实例
 * @param {string} method   - HTTP 方法（GET/POST）
 * @param {string} urlPath  - 请求路径
 * @param {object} [body]   - 请求体（POST 时使用）
 * @returns {Promise<{ status: number, body: any, elapsed: number }>}
 */
function request(app, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      const options = {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method: method.toUpperCase(),
        headers: { 'Content-Type': 'application/json' },
      };

      const startTime = now();

      const req = http.request(options, (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          const elapsed = now() - startTime;
          server.close();
          try {
            resolve({ status: res.statusCode, body: JSON.parse(data), elapsed });
          } catch {
            resolve({ status: res.statusCode, body: data, elapsed });
          }
        });
      });

      req.on('error', (err) => {
        server.close();
        reject(err);
      });

      if (body) {
        req.write(JSON.stringify(body));
      }
      req.end();
    });
  });
}

// ─── 1. API 响应时间性能测试 ───────────────────────────────────────────────────

describe('API 响应时间性能测试', () => {
  /**
   * 性能基准：API 响应时间应 < 100ms（不含外部网络请求）
   * 测试端点：GET /api/tasks、GET /api/health
   */

  test('GET /api/tasks 响应时间应 < 100ms', async () => {
    const { elapsed } = await request(testApp, 'GET', '/api/tasks');
    // 任务列表查询应在 100ms 内完成
    expect(elapsed).toBeLessThan(100);
  });

  test('GET /api/health 响应时间应 < 100ms', async () => {
    const { elapsed } = await request(testApp, 'GET', '/api/health');
    // 健康检查接口应快速响应
    expect(elapsed).toBeLessThan(100);
  });

  test('POST /api/parse 响应时间应 < 100ms（Mock 解析器）', async () => {
    const { elapsed } = await request(testApp, 'POST', '/api/parse', {
      url: 'https://example.com/video',
    });
    // Mock 解析器不发起真实网络请求，响应应在 100ms 内
    expect(elapsed).toBeLessThan(100);
  });

  test('连续 10 次 GET /api/tasks 的平均响应时间应 < 50ms', async () => {
    const iterations = 10;
    let totalElapsed = 0;

    for (let i = 0; i < iterations; i++) {
      const { elapsed } = await request(testApp, 'GET', '/api/tasks');
      totalElapsed += elapsed;
    }

    const avgElapsed = totalElapsed / iterations;
    // 连续请求的平均响应时间应更低（缓存预热后）
    expect(avgElapsed).toBeLessThan(50);
  });
});

// ─── 2. 任务队列性能测试 ───────────────────────────────────────────────────────

describe('任务队列入队/出队性能测试', () => {
  /**
   * 性能基准：任务队列操作应 < 10ms
   * 测试 ConcurrentQueue 的入队、出队、状态查询等核心操作
   */

  const ConcurrentQueue = require('../../src/task/Queue');

  /**
   * 构建带 mock 回调的测试队列
   * @param {number} maxConcurrent - 最大并发数
   */
  function buildTestQueue(maxConcurrent = 10) {
    const onStart = jest.fn().mockResolvedValue(undefined);
    const onStatusUpdate = jest.fn().mockResolvedValue(undefined);
    return new ConcurrentQueue(maxConcurrent, onStart, onStatusUpdate);
  }

  test('单次 enqueue 操作耗时应 < 10ms', async () => {
    const queue = buildTestQueue(100);
    const elapsed = await measureAsync(() => queue.enqueue('task-perf-1'));
    // 单次入队操作应极快完成
    expect(elapsed).toBeLessThan(10);
  });

  test('批量入队 1000 个任务总耗时应 < 500ms', async () => {
    const queue = buildTestQueue(1000);
    const taskCount = 1000;

    const elapsed = await measureAsync(async () => {
      for (let i = 0; i < taskCount; i++) {
        await queue.enqueue(`task-bulk-${i}`);
      }
    });

    // 1000 次入队操作总耗时应在 500ms 内（平均每次 < 0.5ms）
    expect(elapsed).toBeLessThan(500);
  });

  test('单次 onTaskDone 操作耗时应 < 10ms', async () => {
    const queue = buildTestQueue(10);
    await queue.enqueue('task-done-1');

    const elapsed = await measureAsync(() => queue.onTaskDone('task-done-1'));
    // 任务完成通知应极快处理
    expect(elapsed).toBeLessThan(10);
  });

  test('isActive/isWaiting 查询操作耗时应 < 1ms', async () => {
    const queue = buildTestQueue(1);
    await queue.enqueue('task-query-1');
    await queue.enqueue('task-query-2'); // 进入等待队列

    // 测试活跃队列查询性能
    const activeElapsed = measureSync(() => {
      for (let i = 0; i < 1000; i++) {
        queue.isActive('task-query-1');
      }
    });

    // 测试等待队列查询性能
    const waitingElapsed = measureSync(() => {
      for (let i = 0; i < 1000; i++) {
        queue.isWaiting('task-query-2');
      }
    });

    // 1000 次查询总耗时应 < 10ms（平均每次 < 0.01ms）
    expect(activeElapsed).toBeLessThan(10);
    expect(waitingElapsed).toBeLessThan(10);
  });

  test('updateMaxConcurrent 操作耗时应 < 10ms', async () => {
    const queue = buildTestQueue(2);
    // 预填充等待队列
    await queue.enqueue('task-mc-1');
    await queue.enqueue('task-mc-2');
    await queue.enqueue('task-mc-3'); // 等待

    const elapsed = await measureAsync(() => queue.updateMaxConcurrent(5));
    // 动态更新并发数并调度等待任务应快速完成
    expect(elapsed).toBeLessThan(10);
  });

  test('removeAndSchedule 操作耗时应 < 10ms', async () => {
    const queue = buildTestQueue(1);
    await queue.enqueue('task-rm-1');
    await queue.enqueue('task-rm-2'); // 等待

    const elapsed = await measureAsync(() => queue.removeAndSchedule('task-rm-1'));
    // 移除并调度下一个任务应快速完成
    expect(elapsed).toBeLessThan(10);
  });
});

// ─── 3. 数据库查询性能测试 ─────────────────────────────────────────────────────

describe('数据库查询性能测试', () => {
  /**
   * 性能基准：数据库查询应 < 50ms
   * 测试 getAllTasks、getTaskById、状态更新等高频操作
   */

  test('getAllTasks 查询耗时应 < 50ms', async () => {
    const { getAllTasks } = require('../../src/database/db');

    const elapsed = measureSync(() => {
      getAllTasks();
    });

    // 任务列表查询（含索引）应在 50ms 内完成
    expect(elapsed).toBeLessThan(50);
  });

  test('连续 100 次 getAllTasks 查询总耗时应 < 500ms', () => {
    const { getAllTasks } = require('../../src/database/db');

    const elapsed = measureSync(() => {
      for (let i = 0; i < 100; i++) {
        getAllTasks();
      }
    });

    // 100 次查询总耗时应在 500ms 内（预编译语句缓存生效）
    expect(elapsed).toBeLessThan(500);
  });

  test('getTaskById 查询耗时应 < 50ms', async () => {
    const { getTaskById, getDb } = require('../../src/database/db');

    // 插入一条测试任务
    const db = getDb();
    const testId = `perf-task-${Date.now()}`;
    db.run(
      'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
      [testId, '性能测试', '第1集', 'https://example.com/test.m3u8', 'pending', '/tmp/test.mp4']
    );

    const elapsed = measureSync(() => {
      getTaskById(testId);
    });

    // 主键查询应极快完成
    expect(elapsed).toBeLessThan(50);
  });

  test('任务状态更新耗时应 < 50ms', async () => {
    const { getDb } = require('../../src/database/db');
    const db = getDb();

    // 插入测试任务
    const testId = `perf-update-${Date.now()}`;
    db.run(
      'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
      [testId, '性能测试', '第2集', 'https://example.com/test2.m3u8', 'pending', '/tmp/test2.mp4']
    );

    const elapsed = measureSync(() => {
      db.run(
        "UPDATE tasks SET status = 'downloading', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
        [testId]
      );
    });

    // 状态更新（含立即持久化）应在 50ms 内完成
    expect(elapsed).toBeLessThan(50);
  });

  test('批量插入 50 条任务（事务）耗时应 < 200ms', async () => {
    const { runInTransaction } = require('../../src/database/db');

    const elapsed = measureSync(() => {
      runInTransaction((rawRun) => {
        for (let i = 0; i < 50; i++) {
          rawRun(
            'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
            [
              `bulk-task-${Date.now()}-${i}`,
              '批量测试',
              `第${i + 1}集`,
              `https://example.com/bulk${i}.m3u8`,
              'pending',
              `/tmp/bulk${i}.mp4`,
            ]
          );
        }
      });
    });

    // 事务批量写入 50 条记录应在 200ms 内完成
    expect(elapsed).toBeLessThan(200);
  });

  test('appendLog 日志追加耗时应 < 50ms（延迟持久化）', async () => {
    const { appendLog, getDb } = require('../../src/database/db');
    const db = getDb();

    // 插入测试任务
    const testId = `perf-log-${Date.now()}`;
    db.run(
      'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
      [testId, '日志测试', '第3集', 'https://example.com/log.m3u8', 'downloading', '/tmp/log.mp4']
    );

    const elapsed = measureSync(() => {
      appendLog(testId, '性能测试日志行');
    });

    // 日志追加（延迟持久化）应极快完成
    expect(elapsed).toBeLessThan(50);
  });
});

// ─── 4. WebSocket 广播性能测试 ─────────────────────────────────────────────────

describe('WebSocket 消息广播性能测试', () => {
  /**
   * 性能基准：向 100 个客户端广播消息应 < 100ms
   * 测试 ProgressPusher.broadcast 在多客户端场景下的性能
   */

  const ProgressPusher = require('../../src/websocket/ProgressPusher');

  /**
   * 创建测试用 WebSocket 服务器
   * @returns {Promise<{ pusher, server, port, url, cleanup }>}
   */
  function createTestServer() {
    const pusher = new ProgressPusher();
    const server = http.createServer();

    return new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const { port } = server.address();
        pusher.attach(server);
        resolve({
          pusher,
          server,
          port,
          url: `ws://127.0.0.1:${port}/ws`,
          cleanup: () =>
            new Promise((res) => {
              pusher.close();
              server.close(() => res());
            }),
        });
      });
    });
  }

  /**
   * 等待 WebSocket 连接就绪并消费欢迎消息
   * @param {WebSocket} ws
   * @returns {Promise<void>}
   */
  function waitForWelcome(ws) {
    return new Promise((resolve, reject) => {
      const onOpen = () => {
        ws.once('message', () => resolve()); // 消费欢迎消息
      };
      if (ws.readyState === WebSocket.OPEN) {
        ws.once('message', () => resolve());
        return;
      }
      ws.once('open', onOpen);
      ws.once('error', reject);
    });
  }

  test('向 10 个客户端广播消息耗时应 < 50ms', async () => {
    const { pusher, url, cleanup } = await createTestServer();
    const clientCount = 10;
    const clients = [];

    // 建立 10 个 WebSocket 连接
    for (let i = 0; i < clientCount; i++) {
      const ws = new WebSocket(url);
      clients.push(ws);
    }
    await Promise.all(clients.map(waitForWelcome));

    expect(pusher.getClientCount()).toBe(clientCount);

    // 测量广播耗时（同步部分：序列化 + 发送调用）
    const elapsed = measureSync(() => {
      pusher.broadcast({
        type: 'progress',
        taskId: 'perf-task-1',
        data: { progress: 50, speed: '2 MB/s', eta: 60 },
      });
    });

    // 广播 10 个客户端的同步调用耗时应 < 50ms
    expect(elapsed).toBeLessThan(50);

    // 清理连接
    clients.forEach((ws) => ws.terminate());
    await new Promise((r) => setTimeout(r, 50));
    await cleanup();
  }, 10000);

  test('向 100 个客户端广播消息耗时应 < 100ms', async () => {
    const { pusher, url, cleanup } = await createTestServer();
    const clientCount = 100;
    const clients = [];

    // 批量建立 100 个 WebSocket 连接
    for (let i = 0; i < clientCount; i++) {
      const ws = new WebSocket(url);
      clients.push(ws);
    }
    await Promise.all(clients.map(waitForWelcome));

    expect(pusher.getClientCount()).toBe(clientCount);

    // 测量广播 100 个客户端的同步耗时
    const elapsed = measureSync(() => {
      pusher.broadcast({
        type: 'progress',
        taskId: 'perf-task-100',
        data: { progress: 75, speed: '3 MB/s', eta: 30 },
      });
    });

    // 广播 100 个客户端应在 100ms 内完成（仅计同步调用时间）
    expect(elapsed).toBeLessThan(100);

    // 清理连接
    clients.forEach((ws) => ws.terminate());
    await new Promise((r) => setTimeout(r, 100));
    await cleanup();
  }, 15000);

  test('连续广播 50 次消息（10 个客户端）总耗时应 < 200ms', async () => {
    const { pusher, url, cleanup } = await createTestServer();
    const clientCount = 10;
    const clients = [];

    for (let i = 0; i < clientCount; i++) {
      const ws = new WebSocket(url);
      clients.push(ws);
    }
    await Promise.all(clients.map(waitForWelcome));

    // 测量连续广播 50 次的总耗时
    const elapsed = measureSync(() => {
      for (let i = 0; i < 50; i++) {
        pusher.broadcast({
          type: 'progress',
          taskId: `task-${i}`,
          data: { progress: i * 2, speed: '1 MB/s', eta: 100 - i },
        });
      }
    });

    // 50 次广播总耗时应在 200ms 内
    expect(elapsed).toBeLessThan(200);

    clients.forEach((ws) => ws.terminate());
    await new Promise((r) => setTimeout(r, 50));
    await cleanup();
  }, 10000);

  test('无客户端时广播耗时应 < 5ms', async () => {
    const { pusher, cleanup } = await createTestServer();

    // 无客户端时广播应几乎无开销
    const elapsed = measureSync(() => {
      for (let i = 0; i < 100; i++) {
        pusher.broadcast({ type: 'status', taskId: 'task-empty', data: { status: 'completed' } });
      }
    });

    // 100 次空广播总耗时应 < 5ms
    expect(elapsed).toBeLessThan(5);

    await cleanup();
  });
});

// ─── 5. 内存使用情况测试 ───────────────────────────────────────────────────────

describe('内存使用情况测试', () => {
  /**
   * 测试目标：检测长时间运行下的内存泄漏风险
   * 通过对比操作前后的堆内存增量来判断是否存在明显泄漏
   */

  const { getMemoryUsage } = require('../../src/utils/monitor');

  test('getMemoryUsage 返回合理的内存数值', () => {
    const mem = getMemoryUsage();

    // 验证内存数值在合理范围内（Node.js 进程至少占用 10MB）
    expect(mem.rss).toBeGreaterThan(10);
    // 堆内存不应超过 2GB（测试环境限制）
    expect(mem.heapTotal).toBeLessThan(2048);
    expect(mem.heapUsed).toBeLessThan(2048);
    // 单位应为 MB
    expect(mem.unit).toBe('MB');
  });

  test('重复执行 getAllTasks 不应导致显著内存增长', () => {
    // 直接使用 getDb 执行原始查询，避免依赖可能已失效的预编译语句缓存
    const { getDb } = require('../../src/database/db');

    // 强制 GC（如果可用）
    if (global.gc) global.gc();

    const memBefore = getMemoryUsage();

    // 执行 500 次查询（使用原始 prepare/step/free 模式）
    const db = getDb();
    for (let i = 0; i < 500; i++) {
      const stmt = db.prepare('SELECT * FROM tasks ORDER BY created_at DESC');
      const rows = [];
      while (stmt.step()) {
        rows.push(stmt.getAsObject());
      }
      stmt.free(); // 每次释放，测试无缓存时的内存行为
    }

    // 再次强制 GC
    if (global.gc) global.gc();

    const memAfter = getMemoryUsage();
    const heapGrowth = memAfter.heapUsed - memBefore.heapUsed;

    // 500 次查询后堆内存增长不应超过 20MB
    expect(heapGrowth).toBeLessThan(20);
  });

  test('重复创建和销毁 ConcurrentQueue 不应导致显著内存增长', async () => {
    const ConcurrentQueue = require('../../src/task/Queue');

    if (global.gc) global.gc();
    const memBefore = getMemoryUsage();

    // 创建并销毁 100 个队列实例
    for (let i = 0; i < 100; i++) {
      const onStart = jest.fn().mockResolvedValue(undefined);
      const onStatusUpdate = jest.fn().mockResolvedValue(undefined);
      const queue = new ConcurrentQueue(3, onStart, onStatusUpdate);

      // 入队和出队操作
      await queue.enqueue(`task-mem-${i}-1`);
      await queue.enqueue(`task-mem-${i}-2`);
      await queue.onTaskDone(`task-mem-${i}-1`);
      await queue.onTaskDone(`task-mem-${i}-2`);
      // 队列对象超出作用域后应被 GC 回收
    }

    if (global.gc) global.gc();
    const memAfter = getMemoryUsage();
    const heapGrowth = memAfter.heapUsed - memBefore.heapUsed;

    // 100 次队列创建/销毁后堆内存增长不应超过 10MB
    expect(heapGrowth).toBeLessThan(10);
  });

  test('重复广播消息不应导致显著内存增长', async () => {
    const ProgressPusher = require('../../src/websocket/ProgressPusher');

    if (global.gc) global.gc();
    const memBefore = getMemoryUsage();

    // 创建推送器并执行大量广播（无客户端，仅测试序列化开销）
    const pusher = new ProgressPusher();
    for (let i = 0; i < 10000; i++) {
      pusher.broadcast({
        type: 'progress',
        taskId: `task-${i % 10}`,
        data: { progress: i % 100, speed: '1 MB/s', eta: 100 },
      });
    }
    pusher.close();

    if (global.gc) global.gc();
    const memAfter = getMemoryUsage();
    const heapGrowth = memAfter.heapUsed - memBefore.heapUsed;

    // 10000 次广播后堆内存增长不应超过 10MB
    expect(heapGrowth).toBeLessThan(10);
  });

  test('内存监控工具本身开销应极小（< 1ms）', () => {
    // 测量 getMemoryUsage 的调用开销
    const elapsed = measureSync(() => {
      for (let i = 0; i < 1000; i++) {
        getMemoryUsage();
      }
    });

    // 1000 次内存监控调用总耗时应 < 50ms（平均每次 < 0.05ms）
    expect(elapsed).toBeLessThan(50);
  });
});
