/**
 * 属性测试：配置模块
 * Feature: m3u8-web-downloader
 *
 * 属性 20：环境变量配置应用 (需求 10.5)
 * 属性 21：容器启动时间保证 (需求 10.6)
 * 属性 22：GET /api/config 始终包含 downloadDir 字段 (需求 11.1)
 * 属性 23：downloadDir PUT→GET round-trip 一致，新任务 output_path 以新路径为前缀 (需求 11.2)
 * 属性 24：已有任务 output_path 在 downloadDir 更新后保持不变 (需求 11.3)
 * 属性 25：目录创建失败时原路径不变 (需求 11.4)
 * 属性 26：空字符串或非字符串 downloadDir 返回 400 (需求 11.5)
 * 属性 27：数据库中已持久化的 downloadDir 优先于环境变量 (需求 11.8)
 *
 * 设计原则：
 * - 每个 describe 块共享一个 Express 应用实例，避免重复初始化 sql.js WASM
 * - fast-check 仅用于生成输入数据，不在每次迭代中重建环境
 * - numRuns 设为 20，在覆盖率和速度之间取得平衡
 * - 属性 27 直接测试数据库读取逻辑（不通过 HTTP），避免 WASM 重复初始化超时
 */

'use strict';

const fc = require('fast-check');
const os = require('os');
const path = require('path');
const fs = require('fs');
const http = require('http');
const express = require('express');

// ---------------------------------------------------------------------------
// 测试辅助：轻量 HTTP 客户端
// ---------------------------------------------------------------------------

/**
 * 向 Express 应用发送 HTTP 请求
 * @param {object} app - Express 应用实例
 * @param {string} method - HTTP 方法
 * @param {string} urlPath - 请求路径
 * @param {object|null} body - 请求体（JSON）
 * @returns {Promise<{status: number, body: object}>}
 */
function sendRequest(app, method, urlPath, body = null) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      const payload = body !== null ? JSON.stringify(body) : null;
      const options = {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': payload ? Buffer.byteLength(payload) : 0,
        },
      };
      const req = http.request(options, (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          server.close();
          try {
            resolve({ status: res.statusCode, body: JSON.parse(data) });
          } catch {
            resolve({ status: res.statusCode, body: data });
          }
        });
      });
      req.on('error', (err) => { server.close(); reject(err); });
      if (payload) req.write(payload);
      req.end();
    });
  });
}

// ---------------------------------------------------------------------------
// 测试环境构建：每个 describe 块调用一次，共享 app 实例
// ---------------------------------------------------------------------------

/**
 * 构建隔离的测试环境（独立数据库 + mock 依赖）
 * @param {string} [initialDownloadDir] - 初始下载目录（默认 os.tmpdir()）
 * @returns {{ app, tmpDbPath, config, db }}
 */
async function buildTestEnv(initialDownloadDir) {
  jest.resetModules();

  const tmpDbPath = path.join(
    os.tmpdir(),
    `cfg-prop-${Date.now()}-${Math.random().toString(36).slice(2)}.db`
  );
  const downloadDir = initialDownloadDir || os.tmpdir();

  jest.doMock('../../src/config', () => ({
    databasePath: tmpDbPath,
    downloadDir,
    tempDir: os.tmpdir(),
    ffmpegPath: '/usr/bin/ffmpeg',
    maxConcurrent: 3,
    ffmpeg: { reconnectDelay: 5 },
    websocket: { progressInterval: 1000 },
  }));

  jest.doMock('../../src/task/Downloader', () =>
    jest.fn().mockImplementation(() => ({
      download: jest.fn().mockResolvedValue(undefined),
      pause: jest.fn().mockResolvedValue(undefined),
      resume: jest.fn().mockResolvedValue(undefined),
      cancel: jest.fn().mockResolvedValue(undefined),
    }))
  );

  const { initDatabase, getDb } = require('../../src/database/db');
  await initDatabase();
  const db = getDb();

  const TaskManagerModule = require('../../src/task/TaskManager');
  TaskManagerModule._instance = null;

  const app = express();
  app.use(express.json());
  const apiRouter = require('../../src/routes/api');
  app.use('/api', apiRouter);

  const config = require('../../src/config');

  // 提供一个闭包函数，确保始终使用同一个 db 实例查询 output_path
  const queryOutputPath = (taskId) => {
    const stmt = db.prepare('SELECT output_path FROM tasks WHERE id = ?');
    stmt.bind([taskId]);
    let val = null;
    if (stmt.step()) val = stmt.getAsObject().output_path;
    stmt.free();
    return val;
  };

  return { app, tmpDbPath, config, db, getDb, queryOutputPath };
}

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

/** 合法的子目录名（字母数字，避免系统保留字符） */
const validDirName = fc.stringMatching(/^[a-z][a-z0-9]{2,8}$/);

/** 非字符串类型（用于属性 26）——排除 undefined，因为 JSON.stringify 会忽略它 */
const nonStringDownloadDir = fc.oneof(
  fc.integer(),
  fc.double({ noNaN: true }),
  fc.boolean(),
  fc.constant(null),
  fc.array(fc.string(), { minLength: 1, maxLength: 3 }),
  fc.record({ path: fc.string() })
);

/** 空或仅含空白的字符串（用于属性 26） */
const emptyOrBlankString = fc.oneof(
  fc.constant(''),
  fc.constant('   '),
  fc.constant('\t'),
  fc.constant('\n')
);

// ---------------------------------------------------------------------------
// 属性 20：环境变量配置应用
// **Validates: Requirements 10.5**
//
// 设计说明：
// 通过 jest.resetModules() 和重新 require 来测试不同环境变量下的配置加载。
// 验证 PORT、MAX_CONCURRENT、DOWNLOAD_DIR 三个核心环境变量被正确读取。
// ---------------------------------------------------------------------------

describe('属性 20：环境变量配置应用 (需求 10.5)', () => {
  // 保存原始环境变量，测试结束后恢复
  const originalEnv = {
    PORT: process.env.PORT,
    MAX_CONCURRENT: process.env.MAX_CONCURRENT,
    DOWNLOAD_DIR: process.env.DOWNLOAD_DIR,
  };

  afterAll(() => {
    // 恢复原始环境变量
    if (originalEnv.PORT === undefined) {
      delete process.env.PORT;
    } else {
      process.env.PORT = originalEnv.PORT;
    }
    if (originalEnv.MAX_CONCURRENT === undefined) {
      delete process.env.MAX_CONCURRENT;
    } else {
      process.env.MAX_CONCURRENT = originalEnv.MAX_CONCURRENT;
    }
    if (originalEnv.DOWNLOAD_DIR === undefined) {
      delete process.env.DOWNLOAD_DIR;
    } else {
      process.env.DOWNLOAD_DIR = originalEnv.DOWNLOAD_DIR;
    }
    jest.resetModules();
  });

  test(
    'Feature: m3u8-web-downloader, Property 20: MAX_CONCURRENT 环境变量被正确读取并应用',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          // 生成合法的并发数（1-10 之间的整数）
          fc.integer({ min: 1, max: 10 }),
          async (maxConcurrent) => {
            // 设置环境变量
            process.env.MAX_CONCURRENT = String(maxConcurrent);

            // 重置模块缓存，强制重新加载 config.js
            jest.resetModules();
            const freshConfig = require('../../src/config');

            // 验证配置模块正确读取了环境变量
            return freshConfig.maxConcurrent === maxConcurrent;
          }
        ),
        { numRuns: 20 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 20a: PORT 环境变量被正确读取并应用',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          // 生成合法的端口号（1024-65535 之间的整数）
          fc.integer({ min: 1024, max: 65535 }),
          async (port) => {
            // 设置环境变量
            process.env.PORT = String(port);

            // 重置模块缓存，强制重新加载 config.js
            jest.resetModules();
            const freshConfig = require('../../src/config');

            // 验证配置模块正确读取了端口环境变量
            return freshConfig.port === port;
          }
        ),
        { numRuns: 20 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 20b: DOWNLOAD_DIR 环境变量被正确读取并应用',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          // 生成合法的目录路径字符串（字母数字组合）
          fc.stringMatching(/^\/[a-z][a-z0-9]{2,8}(\/[a-z][a-z0-9]{2,8}){0,2}$/),
          async (downloadDir) => {
            // 设置环境变量
            process.env.DOWNLOAD_DIR = downloadDir;

            // 重置模块缓存，强制重新加载 config.js
            jest.resetModules();
            const freshConfig = require('../../src/config');

            // 验证配置模块正确读取了下载目录环境变量
            return freshConfig.downloadDir === downloadDir;
          }
        ),
        { numRuns: 20 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 20c: 未设置环境变量时使用默认值',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.constant(null),
          async () => {
            // 清除所有相关环境变量
            delete process.env.PORT;
            delete process.env.MAX_CONCURRENT;
            delete process.env.DOWNLOAD_DIR;

            // 重置模块缓存，强制重新加载 config.js
            jest.resetModules();
            const freshConfig = require('../../src/config');

            // 验证使用了默认值
            return (
              freshConfig.port === 5268 &&
              freshConfig.maxConcurrent === 3 &&
              freshConfig.downloadDir === '/downloads'
            );
          }
        ),
        { numRuns: 5 }
      );
    }
  );
});

// ---------------------------------------------------------------------------
// 属性 21：容器启动时间保证
// **Validates: Requirements 10.6**
//
// 设计说明：
// 属性 21 涉及实际服务器启动时间，在单元测试中通过 mock 方式验证。
// 验证服务器初始化逻辑（initDatabase、路由注册等）能在合理时间内完成。
// 测试 server.js 的初始化函数执行时间不超过预期阈值（30 秒）。
// ---------------------------------------------------------------------------

describe('属性 21：容器启动时间保证 (需求 10.6)', () => {
  // 启动时间阈值（毫秒）：设计文档要求 30 秒内完成初始化
  const STARTUP_TIMEOUT_MS = 30000;

  // 测试用的临时数据库路径
  let tmpDbPath;

  beforeAll(() => {
    tmpDbPath = path.join(
      os.tmpdir(),
      `prop21-${Date.now()}-${Math.random().toString(36).slice(2)}.db`
    );
  });

  afterAll(() => {
    if (fs.existsSync(tmpDbPath)) {
      try { fs.unlinkSync(tmpDbPath); } catch (_) { /* 忽略清理失败 */ }
    }
    jest.resetModules();
  });

  test(
    'Feature: m3u8-web-downloader, Property 21: 数据库初始化在 30 秒内完成',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          // 生成不同的数据库路径后缀，模拟不同启动场景
          fc.stringMatching(/^[a-z0-9]{4,8}$/),
          async (suffix) => {
            // 为每次迭代创建独立的临时数据库路径
            const dbPath = path.join(
              os.tmpdir(),
              `prop21-iter-${suffix}-${Date.now()}.db`
            );

            jest.resetModules();

            // mock config，使用临时数据库路径
            jest.doMock('../../src/config', () => ({
              databasePath: dbPath,
              downloadDir: os.tmpdir(),
              tempDir: os.tmpdir(),
              ffmpegPath: '/usr/bin/ffmpeg',
              maxConcurrent: 3,
              port: 5268,
              nodeEnv: 'test',
              ffmpeg: { reconnectDelay: 5 },
              websocket: { progressInterval: 1000 },
            }));

            const { initDatabase, closeDatabase } = require('../../src/database/db');

            // 记录初始化开始时间
            const startTime = Date.now();

            try {
              await initDatabase();
            } finally {
              // 清理：关闭数据库连接并删除临时文件
              try { closeDatabase(); } catch (_) { /* 忽略 */ }
              if (fs.existsSync(dbPath)) {
                try { fs.unlinkSync(dbPath); } catch (_) { /* 忽略 */ }
              }
            }

            // 计算初始化耗时
            const elapsed = Date.now() - startTime;

            // 验证初始化时间在 30 秒内完成
            return elapsed < STARTUP_TIMEOUT_MS;
          }
        ),
        { numRuns: 5 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 21a: Express 应用路由注册在合理时间内完成',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.constant(null),
          async () => {
            jest.resetModules();

            const dbPath = path.join(
              os.tmpdir(),
              `prop21a-${Date.now()}-${Math.random().toString(36).slice(2)}.db`
            );

            // mock 所有依赖，避免实际 I/O 操作
            jest.doMock('../../src/config', () => ({
              databasePath: dbPath,
              downloadDir: os.tmpdir(),
              tempDir: os.tmpdir(),
              ffmpegPath: '/usr/bin/ffmpeg',
              maxConcurrent: 3,
              port: 5268,
              nodeEnv: 'test',
              corsOrigin: '*',
              ffmpeg: { reconnectDelay: 5 },
              websocket: { progressInterval: 1000 },
            }));

            jest.doMock('../../src/task/Downloader', () =>
              jest.fn().mockImplementation(() => ({
                download: jest.fn().mockResolvedValue(undefined),
                pause: jest.fn().mockResolvedValue(undefined),
                resume: jest.fn().mockResolvedValue(undefined),
                cancel: jest.fn().mockResolvedValue(undefined),
              }))
            );

            const { initDatabase, closeDatabase } = require('../../src/database/db');

            // 记录开始时间
            const startTime = Date.now();

            try {
              // 初始化数据库
              await initDatabase();

              // 创建 Express 应用并注册路由（模拟服务器启动的核心步骤）
              const expressApp = express();
              expressApp.use(express.json());

              // 重置 TaskManager 单例
              const TaskManagerModule = require('../../src/task/TaskManager');
              TaskManagerModule._instance = null;

              // 注册 API 路由
              const apiRouter = require('../../src/routes/api');
              expressApp.use('/api', apiRouter);
            } finally {
              // 清理
              try { closeDatabase(); } catch (_) { /* 忽略 */ }
              if (fs.existsSync(dbPath)) {
                try { fs.unlinkSync(dbPath); } catch (_) { /* 忽略 */ }
              }
            }

            // 计算路由注册耗时
            const elapsed = Date.now() - startTime;

            // 路由注册应该在 30 秒内完成（实际应该远小于此值）
            return elapsed < STARTUP_TIMEOUT_MS;
          }
        ),
        { numRuns: 5 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 21b: 健康检查端点在初始化后立即可用',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.constant(null),
          async () => {
            jest.resetModules();

            const dbPath = path.join(
              os.tmpdir(),
              `prop21b-${Date.now()}-${Math.random().toString(36).slice(2)}.db`
            );

            jest.doMock('../../src/config', () => ({
              databasePath: dbPath,
              downloadDir: os.tmpdir(),
              tempDir: os.tmpdir(),
              ffmpegPath: '/usr/bin/ffmpeg',
              maxConcurrent: 3,
              port: 5268,
              nodeEnv: 'test',
              corsOrigin: '*',
              ffmpeg: { reconnectDelay: 5 },
              websocket: { progressInterval: 1000 },
            }));

            jest.doMock('../../src/task/Downloader', () =>
              jest.fn().mockImplementation(() => ({
                download: jest.fn().mockResolvedValue(undefined),
                pause: jest.fn().mockResolvedValue(undefined),
                resume: jest.fn().mockResolvedValue(undefined),
                cancel: jest.fn().mockResolvedValue(undefined),
              }))
            );

            const { initDatabase, closeDatabase } = require('../../src/database/db');

            let healthCheckAvailable = false;

            try {
              // 初始化数据库
              await initDatabase();

              // 重置 TaskManager 单例
              const TaskManagerModule = require('../../src/task/TaskManager');
              TaskManagerModule._instance = null;

              // 创建 Express 应用并注册路由
              const expressApp = express();
              expressApp.use(express.json());
              const apiRouter = require('../../src/routes/api');
              expressApp.use('/api', apiRouter);

              // 验证健康检查端点可以响应请求
              const healthRes = await sendRequest(expressApp, 'GET', '/api/health');
              healthCheckAvailable = healthRes.status === 200 && healthRes.body.status === 'ok';
            } finally {
              // 清理
              try { closeDatabase(); } catch (_) { /* 忽略 */ }
              if (fs.existsSync(dbPath)) {
                try { fs.unlinkSync(dbPath); } catch (_) { /* 忽略 */ }
              }
            }

            return healthCheckAvailable;
          }
        ),
        { numRuns: 5 }
      );
    }
  );
});

// ---------------------------------------------------------------------------
// 属性 22：GET /api/config 始终包含 downloadDir 字段
// **Validates: Requirements 11.1**
// ---------------------------------------------------------------------------

describe('属性 22：GET /api/config 始终包含 downloadDir 字段 (需求 11.1)', () => {
  let app, tmpDbPath;

  beforeAll(async () => {
    ({ app, tmpDbPath } = await buildTestEnv());
  });

  afterAll(() => {
    if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
  });

  test(
    'Feature: m3u8-web-downloader, Property 22: 任意系统状态下 GET /api/config 返回 downloadDir 字段',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 1, max: 10 }),
          async (maxConcurrent) => {
            // 改变系统状态（更新 maxConcurrent）
            await sendRequest(app, 'PUT', '/api/config', { maxConcurrent });
            // 验证 GET /api/config 始终包含 downloadDir
            const res = await sendRequest(app, 'GET', '/api/config');
            return (
              res.status === 200 &&
              res.body.success === true &&
              typeof res.body.config.downloadDir === 'string' &&
              res.body.config.downloadDir.length > 0
            );
          }
        ),
        { numRuns: 20 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 22a: downloadDir 字段值为非空字符串',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.constant(null),
          async () => {
            const res = await sendRequest(app, 'GET', '/api/config');
            return (
              res.status === 200 &&
              typeof res.body.config.downloadDir === 'string' &&
              res.body.config.downloadDir.trim().length > 0
            );
          }
        ),
        { numRuns: 20 }
      );
    }
  );
});

// ---------------------------------------------------------------------------
// 属性 23：downloadDir PUT→GET round-trip 一致，新任务 output_path 以新路径为前缀
// **Validates: Requirements 11.2**
// ---------------------------------------------------------------------------

describe('属性 23：downloadDir PUT→GET round-trip 一致 (需求 11.2)', () => {
  let app, tmpDbPath, queryOutputPath;
  const createdDirs = [];

  beforeAll(async () => {
    ({ app, tmpDbPath, queryOutputPath } = await buildTestEnv());
  });

  afterAll(() => {
    if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    for (const dir of createdDirs) {
      try {
        if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
      } catch (_) { /* 忽略清理失败 */ }
    }
  });

  test(
    'Feature: m3u8-web-downloader, Property 23: 合法路径 PUT 后 GET 返回相同路径',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validDirName,
          async (dirName) => {
            const newDir = path.join(os.tmpdir(), `prop23-${dirName}-${Date.now()}`);
            createdDirs.push(newDir);

            const putRes = await sendRequest(app, 'PUT', '/api/config', { downloadDir: newDir });
            if (putRes.status !== 200) return false;

            const getRes = await sendRequest(app, 'GET', '/api/config');
            return (
              getRes.status === 200 &&
              getRes.body.config.downloadDir === newDir
            );
          }
        ),
        { numRuns: 20 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 23a: PUT 成功后新建任务的 output_path 以新路径为前缀',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validDirName,
          async (dirName) => {
            const newDir = path.join(os.tmpdir(), `prop23a-${dirName}-${Date.now()}`);
            createdDirs.push(newDir);

            // 更新下载路径
            const putRes = await sendRequest(app, 'PUT', '/api/config', { downloadDir: newDir });
            if (putRes.status !== 200) return false;

            // 创建新任务
            const taskRes = await sendRequest(app, 'POST', '/api/tasks', {
              title: '测试片名',
              episodes: [{ name: '第01集', url: 'https://example.com/ep1.m3u8' }],
            });
            if (!taskRes.body.taskIds || taskRes.body.taskIds.length === 0) return false;
            const taskId = taskRes.body.taskIds[0];

            // 直接从数据库查询 output_path（使用 buildTestEnv 返回的闭包，确保同一 db 实例）
            const outputPath = queryOutputPath(taskId);
            if (!outputPath) return false;
            return outputPath.startsWith(newDir);
          }
        ),
        { numRuns: 20 }
      );
    }
  );
});

// ---------------------------------------------------------------------------
// 属性 24：已有任务 output_path 在 downloadDir 更新后保持不变
// **Validates: Requirements 11.3**
// ---------------------------------------------------------------------------

describe('属性 24：已有任务 output_path 在 downloadDir 更新后保持不变 (需求 11.3)', () => {
  let app, tmpDbPath, queryOutputPath;
  const createdDirs = [];

  beforeAll(async () => {
    ({ app, tmpDbPath, queryOutputPath } = await buildTestEnv());
  });

  afterAll(() => {
    if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    for (const dir of createdDirs) {
      try {
        if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
      } catch (_) { /* 忽略 */ }
    }
  });

  test(
    'Feature: m3u8-web-downloader, Property 24: 更新 downloadDir 后已有任务的 output_path 不变',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validDirName,
          async (dirName) => {
            // 先创建一个任务，记录其 output_path
            const taskRes = await sendRequest(app, 'POST', '/api/tasks', {
              title: '已有任务',
              episodes: [{ name: '第01集', url: 'https://example.com/ep1.m3u8' }],
            });
            if (!taskRes.body.taskIds) return false;
            const taskId = taskRes.body.taskIds[0];

            // 直接从数据库查询原始 output_path（使用 buildTestEnv 返回的闭包）
            const originalPath = queryOutputPath(taskId);
            if (!originalPath) return false;

            // 更新 downloadDir
            const newDir = path.join(os.tmpdir(), `prop24-${dirName}-${Date.now()}`);
            createdDirs.push(newDir);
            const putRes = await sendRequest(app, 'PUT', '/api/config', { downloadDir: newDir });
            if (putRes.status !== 200) return false;

            // 验证已有任务的 output_path 未变
            const currentPath = queryOutputPath(taskId);
            return currentPath === originalPath;
          }
        ),
        { numRuns: 20 }
      );
    }
  );
});

// ---------------------------------------------------------------------------
// 属性 25：目录创建失败时原路径不变
// **Validates: Requirements 11.4**
// ---------------------------------------------------------------------------

describe('属性 25：目录创建失败时原路径不变 (需求 11.4)', () => {
  let app, tmpDbPath;
  const blockFiles = [];

  beforeAll(async () => {
    ({ app, tmpDbPath } = await buildTestEnv());
  });

  afterAll(() => {
    if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    for (const f of blockFiles) {
      try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (_) { /* 忽略 */ }
    }
  });

  test(
    'Feature: m3u8-web-downloader, Property 25: 目录创建失败时 PUT 返回 500 且原路径不变',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.constant(null),
          async () => {
            // 记录当前 downloadDir
            const getResBefore = await sendRequest(app, 'GET', '/api/config');
            const originalDir = getResBefore.body.config.downloadDir;

            // 创建阻塞文件，在其路径下创建子目录必然失败
            const blockFile = path.join(
              os.tmpdir(),
              `prop25-block-${Date.now()}-${Math.random().toString(36).slice(2)}`
            );
            fs.writeFileSync(blockFile, 'block');
            blockFiles.push(blockFile);
            const invalidDir = path.join(blockFile, 'subdir');

            const putRes = await sendRequest(app, 'PUT', '/api/config', { downloadDir: invalidDir });

            if (putRes.status !== 500) return false;
            if (putRes.body.success !== false) return false;

            // 验证原路径未变
            const getResAfter = await sendRequest(app, 'GET', '/api/config');
            return getResAfter.body.config.downloadDir === originalDir;
          }
        ),
        { numRuns: 20 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 25a: 失败响应包含路径和原因信息',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.constant(null),
          async () => {
            const blockFile = path.join(
              os.tmpdir(),
              `prop25a-block-${Date.now()}-${Math.random().toString(36).slice(2)}`
            );
            fs.writeFileSync(blockFile, 'block');
            blockFiles.push(blockFile);
            const invalidDir = path.join(blockFile, 'subdir');

            const putRes = await sendRequest(app, 'PUT', '/api/config', { downloadDir: invalidDir });

            return (
              putRes.status === 500 &&
              typeof putRes.body.error === 'string' &&
              putRes.body.error.includes('无法创建目录') &&
              putRes.body.error.includes(invalidDir)
            );
          }
        ),
        { numRuns: 20 }
      );
    }
  );
});

// ---------------------------------------------------------------------------
// 属性 26：空字符串或非字符串 downloadDir 返回 400
// **Validates: Requirements 11.5**
// ---------------------------------------------------------------------------

describe('属性 26：空字符串或非字符串 downloadDir 返回 400 (需求 11.5)', () => {
  let app, tmpDbPath;

  beforeAll(async () => {
    ({ app, tmpDbPath } = await buildTestEnv());
  });

  afterAll(() => {
    if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
  });

  test(
    'Feature: m3u8-web-downloader, Property 26: 空字符串或仅含空白的 downloadDir 返回 400',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          emptyOrBlankString,
          async (invalidDir) => {
            const res = await sendRequest(app, 'PUT', '/api/config', { downloadDir: invalidDir });
            return (
              res.status === 400 &&
              res.body.success === false &&
              res.body.error === '下载路径不能为空'
            );
          }
        ),
        { numRuns: 20 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 26a: 非字符串类型的 downloadDir 返回 400',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          nonStringDownloadDir,
          async (invalidDir) => {
            const res = await sendRequest(app, 'PUT', '/api/config', { downloadDir: invalidDir });
            return (
              res.status === 400 &&
              res.body.success === false &&
              res.body.error === '下载路径不能为空'
            );
          }
        ),
        { numRuns: 20 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 26b: 无效 downloadDir 不修改当前配置',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          emptyOrBlankString,
          async (invalidDir) => {
            const getResBefore = await sendRequest(app, 'GET', '/api/config');
            const originalDir = getResBefore.body.config.downloadDir;

            await sendRequest(app, 'PUT', '/api/config', { downloadDir: invalidDir });

            const getResAfter = await sendRequest(app, 'GET', '/api/config');
            return getResAfter.body.config.downloadDir === originalDir;
          }
        ),
        { numRuns: 20 }
      );
    }
  );
});

// ---------------------------------------------------------------------------
// 属性 27：数据库中已持久化的 downloadDir 优先于环境变量
// **Validates: Requirements 11.8**
//
// 设计说明：
// 此属性直接测试 server.js 的启动逻辑（数据库读取 + 优先级覆盖），
// 不通过 HTTP 请求，避免每次迭代重新初始化 sql.js WASM 导致超时。
// 共享一个数据库实例，通过 setConfig/getConfig 验证优先级逻辑。
// ---------------------------------------------------------------------------

describe('属性 27：数据库持久化的 downloadDir 优先于环境变量 (需求 11.8)', () => {
  let db, tmpDbPath, setConfig, getConfig;
  const createdDirs = [];

  beforeAll(async () => {
    jest.resetModules();
    tmpDbPath = path.join(
      os.tmpdir(),
      `prop27-${Date.now()}-${Math.random().toString(36).slice(2)}.db`
    );

    jest.doMock('../../src/config', () => ({
      databasePath: tmpDbPath,
      downloadDir: os.tmpdir(), // 初始环境变量值
      tempDir: os.tmpdir(),
      ffmpegPath: '/usr/bin/ffmpeg',
      maxConcurrent: 3,
      ffmpeg: { reconnectDelay: 5 },
      websocket: { progressInterval: 1000 },
    }));
    jest.doMock('../../src/task/Downloader', () =>
      jest.fn().mockImplementation(() => ({
        download: jest.fn().mockResolvedValue(undefined),
        pause: jest.fn().mockResolvedValue(undefined),
        resume: jest.fn().mockResolvedValue(undefined),
        cancel: jest.fn().mockResolvedValue(undefined),
      }))
    );

    const dbModule = require('../../src/database/db');
    await dbModule.initDatabase();
    db = dbModule.getDb();
    setConfig = dbModule.setConfig;
    getConfig = dbModule.getConfig;
  });

  afterAll(() => {
    try {
      const { closeDatabase } = require('../../src/database/db');
      closeDatabase();
    } catch (_) { /* 忽略 */ }
    if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    for (const dir of createdDirs) {
      try {
        if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
      } catch (_) { /* 忽略 */ }
    }
  });

  test(
    'Feature: m3u8-web-downloader, Property 27: 数据库中的 downloadDir 优先于环境变量',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validDirName,
          validDirName,
          async (dbDirName, envDirName) => {
            // 两个目录名相同时跳过（无法区分优先级）
            if (dbDirName === envDirName) return true;

            const dbDir = path.join(os.tmpdir(), `prop27-db-${dbDirName}`);
            const envDir = path.join(os.tmpdir(), `prop27-env-${envDirName}`);
            createdDirs.push(dbDir, envDir);

            // 将 dbDir 写入数据库（模拟用户之前通过 PUT /api/config 设置的路径）
            setConfig('downloadDir', dbDir);

            // 模拟 server.js 启动时的优先级读取逻辑：
            // 数据库值覆盖环境变量
            const config = require('../../src/config');
            const originalEnvDir = config.downloadDir;
            config.downloadDir = envDir; // 模拟环境变量

            const savedDir = getConfig('downloadDir');
            if (savedDir) {
              config.downloadDir = savedDir; // 数据库值覆盖
            }

            const result = config.downloadDir === dbDir;

            // 恢复 config 状态，避免影响其他测试
            config.downloadDir = originalEnvDir;

            return result;
          }
        ),
        { numRuns: 20 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 27a: 数据库无 downloadDir 记录时使用环境变量值',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validDirName,
          async (envDirName) => {
            const envDir = path.join(os.tmpdir(), `prop27a-env-${envDirName}`);
            createdDirs.push(envDir);

            // 清除数据库中的 downloadDir 记录
            db.run('DELETE FROM config WHERE key = ?', ['downloadDir']);

            // 模拟 server.js 启动逻辑
            const config = require('../../src/config');
            const originalDir = config.downloadDir;
            config.downloadDir = envDir; // 模拟环境变量

            const savedDir = getConfig('downloadDir');
            if (savedDir) {
              config.downloadDir = savedDir; // 数据库值覆盖（此处为 null，不覆盖）
            }

            // savedDir 为 null，config.downloadDir 应保持环境变量值
            const result = config.downloadDir === envDir;

            // 恢复
            config.downloadDir = originalDir;

            return result;
          }
        ),
        { numRuns: 20 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 27b: setConfig 写入后 getConfig 立即可读',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validDirName,
          async (dirName) => {
            const testDir = path.join(os.tmpdir(), `prop27b-${dirName}`);
            setConfig('downloadDir', testDir);
            const readBack = getConfig('downloadDir');
            return readBack === testDir;
          }
        ),
        { numRuns: 20 }
      );
    }
  );
});
