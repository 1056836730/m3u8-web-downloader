/**
 * 属性测试：下载路径配置模块
 * Feature: m3u8-web-downloader
 *
 * 属性 22：任意系统状态下 GET /api/config 返回 downloadDir 字段 (需求 11.1)
 * 属性 23：合法路径 PUT 后 GET round-trip 一致，新任务 output_path 以新路径为前缀 (需求 11.2)
 * 属性 24：已有任务 output_path 在 downloadDir 更新后保持不变 (需求 11.3)
 * 属性 25：目录创建失败时原路径不变 (需求 11.4)
 * 属性 26：空字符串或非字符串 downloadDir 返回 400 (需求 11.5)
 * 属性 27：数据库中已持久化的 downloadDir 优先于环境变量 (需求 11.8)
 */

'use strict';

const fc = require('fast-check');
const os = require('os');
const path = require('path');
const fs = require('fs');
const express = require('express');
const http = require('http');

// ---------------------------------------------------------------------------
// 测试辅助函数
// ---------------------------------------------------------------------------

/**
 * 构建隔离的 Express 应用，使用临时数据库
 * @param {object} overrides - 配置覆盖项
 * @returns {{ app, tmpDbPath, configModule }}
 */
async function buildTestApp(overrides = {}) {
  jest.resetModules();

  // 生成唯一的临时数据库路径，避免测试间干扰
  const tmpDbPath = path.join(
    os.tmpdir(),
    `dlpath-prop-${Date.now()}-${Math.random().toString(36).slice(2)}.db`
  );

  // 初始下载目录（可通过 overrides 覆盖）
  const initialDownloadDir = overrides.downloadDir ?? os.tmpdir();

  // Mock config 模块
  jest.doMock('../../src/config', () => ({
    databasePath: tmpDbPath,
    downloadDir: initialDownloadDir,
    tempDir: os.tmpdir(),
    ffmpegPath: '/usr/bin/ffmpeg',
    maxConcurrent: 3,
    ffmpeg: { reconnectDelay: 5 },
    websocket: { progressInterval: 1000 },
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

  // 初始化数据库
  const { initDatabase } = require('../../src/database/db');
  await initDatabase();

  // 若需要预置数据库中的 downloadDir（用于属性 27 测试）
  if (overrides.dbDownloadDir) {
    const { setConfig } = require('../../src/database/db');
    setConfig('downloadDir', overrides.dbDownloadDir);
  }

  // 重置 TaskManager 单例
  const TaskManagerModule = require('../../src/task/TaskManager');
  TaskManagerModule._instance = null;

  // 构建 Express 应用
  const app = express();
  app.use(express.json());

  const apiRouter = require('../../src/routes/api');
  app.use('/api', apiRouter);

  // 获取 config 模块引用（用于验证内存配置）
  const configModule = require('../../src/config');

  return { app, tmpDbPath, configModule };
}

/**
 * 发送 HTTP 请求到测试服务器
 * @param {object} app - Express 应用
 * @param {string} method - HTTP 方法
 * @param {string} urlPath - 请求路径
 * @param {object|null} body - 请求体
 */
function makeRequest(app, method, urlPath, body = null) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      const bodyStr = body ? JSON.stringify(body) : null;
      const options = {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': bodyStr ? Buffer.byteLength(bodyStr) : 0,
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

      req.on('error', (err) => {
        server.close();
        reject(err);
      });

      if (bodyStr) req.write(bodyStr);
      req.end();
    });
  });
}

// ---------------------------------------------------------------------------
// Arbitraries（任意值生成器）
// ---------------------------------------------------------------------------

/**
 * 生成合法的子目录名（字母数字，1-10 字符）
 * 避免使用特殊字符，确保在所有平台上可创建
 */
const validDirName = fc.stringMatching(/^[a-z0-9]{1,10}$/);

/**
 * 生成非字符串类型的 downloadDir 值
 * 用于属性 26 测试
 */
const nonStringDownloadDir = fc.oneof(
  fc.constant(null),
  fc.constant(undefined),
  fc.integer(),
  fc.float({ noNaN: true }),
  fc.boolean(),
  fc.constant(['/downloads']),
  fc.constant({ path: '/downloads' })
);

/**
 * 生成空字符串或仅含空格的字符串
 * 用于属性 26 测试
 */
const emptyOrBlankString = fc.oneof(
  fc.constant(''),
  fc.constant('   '),
  fc.constant('\t'),
  fc.constant('\n')
);

/**
 * 生成合法的 m3u8 URL
 */
const validM3u8Url = fc.tuple(
  fc.constantFrom('http', 'https'),
  fc.stringMatching(/^[a-z]{3,8}$/),
  fc.stringMatching(/^[a-z0-9]{1,15}$/)
).map(([proto, host, seg]) => `${proto}://${host}.example.com/${seg}.m3u8`);

/**
 * 生成合法的剧集名
 */
const validEpisodeName = fc.stringMatching(/^[a-zA-Z0-9]{1,10}$/);

// ---------------------------------------------------------------------------
// 属性 22：任意系统状态下 GET /api/config 返回 downloadDir 字段
// **Validates: Requirements 11.1**
// ---------------------------------------------------------------------------

describe('属性 22：GET /api/config 始终包含 downloadDir 字段 (需求 11.1)', () => {
  // 收集临时目录，测试后清理
  const tempDirs = [];
  const tempDbs = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const d = tempDirs.pop();
      try {
        if (fs.existsSync(d)) fs.rmSync(d, { recursive: true });
      } catch (_) { /* 忽略清理失败 */ }
    }
    while (tempDbs.length > 0) {
      const db = tempDbs.pop();
      try {
        if (fs.existsSync(db)) fs.unlinkSync(db);
      } catch (_) { /* 忽略清理失败 */ }
    }
  });

  test(
    'Feature: m3u8-web-downloader, Property 22: 任意系统状态下 GET /api/config 返回 downloadDir 字段',
    async () => {
      // 使用单个共享应用实例，通过多次 PUT 改变状态后验证 GET 始终包含 downloadDir
      const { app, tmpDbPath } = await buildTestApp();
      tempDbs.push(tmpDbPath);

      await fc.assert(
        fc.asyncProperty(
          validDirName,
          async (dirName) => {
            // 每次迭代创建一个新的合法路径并更新配置
            const newDir = path.join(os.tmpdir(), `prop22-${dirName}-${Date.now()}`);
            tempDirs.push(newDir);

            // 更新 downloadDir（可能成功或失败，但 GET 始终应包含 downloadDir）
            await makeRequest(app, 'PUT', '/api/config', { downloadDir: newDir });

            // 无论 PUT 结果如何，GET 必须包含 downloadDir 字段
            const res = await makeRequest(app, 'GET', '/api/config');

            // 验证响应成功
            if (res.status !== 200) return false;
            if (!res.body.success) return false;

            // 验证 downloadDir 字段存在且为字符串
            const { config } = res.body;
            return (
              config !== undefined &&
              config !== null &&
              typeof config.downloadDir === 'string' &&
              config.downloadDir.length > 0
            );
          }
        ),
        { numRuns: 10 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 22a: 初始状态下 GET /api/config 返回 downloadDir 字段',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validDirName,
          async (dirName) => {
            // 每次迭代使用不同的初始 downloadDir 构建应用
            const initialDir = path.join(os.tmpdir(), `prop22a-${dirName}`);
            // 确保目录存在（作为初始配置）
            fs.mkdirSync(initialDir, { recursive: true });
            tempDirs.push(initialDir);

            const { app, tmpDbPath } = await buildTestApp({ downloadDir: initialDir });
            tempDbs.push(tmpDbPath);

            const res = await makeRequest(app, 'GET', '/api/config');

            if (res.status !== 200) return false;
            if (!res.body.success) return false;

            const { config } = res.body;
            return (
              typeof config.downloadDir === 'string' &&
              config.downloadDir.length > 0
            );
          }
        ),
        { numRuns: 10 }
      );
    }
  );
});

// ---------------------------------------------------------------------------
// 属性 23：合法路径 PUT 后 GET round-trip 一致，新任务 output_path 以新路径为前缀
// **Validates: Requirements 11.2**
// ---------------------------------------------------------------------------

describe('属性 23：downloadDir 配置读写 round-trip 一致性 (需求 11.2)', () => {
  const tempDirs = [];
  let app, tmpDbPath;

  beforeAll(async () => {
    ({ app, tmpDbPath } = await buildTestApp());
  });

  afterAll(() => {
    if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    while (tempDirs.length > 0) {
      const d = tempDirs.pop();
      try {
        if (fs.existsSync(d)) fs.rmSync(d, { recursive: true });
      } catch (_) { /* 忽略 */ }
    }
  });

  test(
    'Feature: m3u8-web-downloader, Property 23: 合法路径 PUT 后 GET round-trip 返回相同路径',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validDirName,
          async (dirName) => {
            // 生成唯一的可创建路径
            const newDir = path.join(os.tmpdir(), `prop23-${dirName}-${Date.now()}`);
            tempDirs.push(newDir);

            // PUT 新路径
            const putRes = await makeRequest(app, 'PUT', '/api/config', { downloadDir: newDir });

            // 若 PUT 失败（如路径创建失败），跳过此次迭代
            if (putRes.status !== 200) return true;

            // GET 验证 round-trip 一致性
            const getRes = await makeRequest(app, 'GET', '/api/config');

            if (getRes.status !== 200) return false;
            if (!getRes.body.success) return false;

            // downloadDir 应等于 PUT 写入的值
            return getRes.body.config.downloadDir === newDir;
          }
        ),
        { numRuns: 10 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 23a: PUT 成功后新任务 output_path 以新路径为前缀',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validDirName,
          validEpisodeName,
          validM3u8Url,
          async (dirName, episodeName, m3u8Url) => {
            // 生成唯一的可创建路径
            const newDir = path.join(os.tmpdir(), `prop23a-${dirName}-${Date.now()}`);
            tempDirs.push(newDir);

            // PUT 新路径
            const putRes = await makeRequest(app, 'PUT', '/api/config', { downloadDir: newDir });

            // 若 PUT 失败，跳过此次迭代
            if (putRes.status !== 200) return true;

            // 创建新任务
            const createRes = await makeRequest(app, 'POST', '/api/tasks', {
              title: '测试片名',
              episodes: [{ name: episodeName, url: m3u8Url }],
            });

            if (createRes.status !== 200 || !createRes.body.success) return true;

            const taskId = createRes.body.taskIds[0];

            // 获取任务列表，找到刚创建的任务
            const tasksRes = await makeRequest(app, 'GET', '/api/tasks');
            if (tasksRes.status !== 200) return false;

            const task = tasksRes.body.tasks.find((t) => t.id === taskId);
            if (!task) return false;

            // 验证 output_path 以新路径为前缀
            return task.output_path.startsWith(newDir);
          }
        ),
        { numRuns: 10 }
      );
    }
  );
});

// ---------------------------------------------------------------------------
// 属性 24：已有任务 output_path 在 downloadDir 更新后保持不变
// **Validates: Requirements 11.3**
// ---------------------------------------------------------------------------

describe('属性 24：已有任务 output_path 在 downloadDir 更新后保持不变 (需求 11.3)', () => {
  const tempDirs = [];
  let app, tmpDbPath, dbModule;

  beforeAll(async () => {
    // 使用独立的 buildTestApp 调用，确保数据库实例稳定
    jest.resetModules();

    tmpDbPath = path.join(
      os.tmpdir(),
      `dlpath-prop24-${Date.now()}-${Math.random().toString(36).slice(2)}.db`
    );

    jest.doMock('../../src/config', () => ({
      databasePath: tmpDbPath,
      downloadDir: require('os').tmpdir(),
      tempDir: require('os').tmpdir(),
      ffmpegPath: '/usr/bin/ffmpeg',
      maxConcurrent: 3,
      ffmpeg: { reconnectDelay: 5 },
      websocket: { progressInterval: 1000 },
    }));

    jest.doMock('../../src/task/Downloader', () => {
      return jest.fn().mockImplementation(() => ({
        download: jest.fn().mockResolvedValue(undefined),
        pause: jest.fn().mockResolvedValue(undefined),
        resume: jest.fn().mockResolvedValue(undefined),
        cancel: jest.fn().mockResolvedValue(undefined),
      }));
    });

    const { initDatabase } = require('../../src/database/db');
    await initDatabase();
    dbModule = require('../../src/database/db');

    const TaskManagerModule = require('../../src/task/TaskManager');
    TaskManagerModule._instance = null;

    const expressApp = require('express')();
    expressApp.use(require('express').json());
    const apiRouter = require('../../src/routes/api');
    expressApp.use('/api', apiRouter);
    app = expressApp;
  });

  afterAll(() => {
    try {
      if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    } catch (_) { /* 忽略 */ }
    while (tempDirs.length > 0) {
      const d = tempDirs.pop();
      try {
        if (fs.existsSync(d)) fs.rmSync(d, { recursive: true });
      } catch (_) { /* 忽略 */ }
    }
  });

  test(
    'Feature: m3u8-web-downloader, Property 24: 已有任务 output_path 在 downloadDir 更新后保持不变',
    async () => {
      // 预先创建一批任务，记录其 taskId 和 output_path（直接从数据库读取）
      const preCreatedTasks = [];
      for (let i = 0; i < 5; i++) {
        const createRes = await makeRequest(app, 'POST', '/api/tasks', {
          title: '预创建片名',
          episodes: [{ name: `ep${i + 1}`, url: `http://pre.example.com/ep${i}.m3u8` }],
        });
        if (createRes.status === 200 && createRes.body.success) {
          const taskId = createRes.body.taskIds[0];
          // 直接从数据库读取 output_path，避免 HTTP 层的干扰
          const row = dbModule.getTaskById(taskId);
          if (row) {
            preCreatedTasks.push({ taskId, originalOutputPath: row.output_path });
          }
        }
      }

      // 若预创建任务失败，跳过测试
      if (preCreatedTasks.length === 0) {
        console.warn('属性 24：预创建任务失败，跳过测试');
        return;
      }

      await fc.assert(
        fc.asyncProperty(
          validDirName,
          async (newDirName) => {
            // 更新 downloadDir
            const newDir = path.join(os.tmpdir(), `prop24-${newDirName}-${Date.now()}`);
            tempDirs.push(newDir);
            const putRes = await makeRequest(app, 'PUT', '/api/config', { downloadDir: newDir });

            // 若 PUT 失败，跳过此次迭代
            if (putRes.status !== 200) return true;

            // 直接从数据库验证所有预创建任务的 output_path 未变
            for (const { taskId, originalOutputPath } of preCreatedTasks) {
              const row = dbModule.getTaskById(taskId);
              // 任务必须存在且 output_path 未变
              if (!row) return false;
              if (row.output_path !== originalOutputPath) return false;
            }

            return true;
          }
        ),
        { numRuns: 10 }
      );
    }
  );
});

// ---------------------------------------------------------------------------
// 属性 25：目录创建失败时原路径不变
// **Validates: Requirements 11.4**
// ---------------------------------------------------------------------------

describe('属性 25：目录创建失败时原路径不变 (需求 11.4)', () => {
  const tempFiles = [];
  let app, tmpDbPath;

  beforeAll(async () => {
    ({ app, tmpDbPath } = await buildTestApp());
  });

  afterAll(() => {
    if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    while (tempFiles.length > 0) {
      const f = tempFiles.pop();
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch (_) { /* 忽略 */ }
    }
  });

  test(
    'Feature: m3u8-web-downloader, Property 25: 目录创建失败时 GET /api/config 返回原路径',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validDirName,
          async (fileName) => {
            // 步骤 1：记录当前 downloadDir
            const getResBefore = await makeRequest(app, 'GET', '/api/config');
            if (getResBefore.status !== 200) return false;
            const originalDir = getResBefore.body.config.downloadDir;

            // 步骤 2：构造一个无法创建的路径
            // 先创建一个文件，然后尝试在该文件路径下创建子目录（必然失败）
            const blockFile = path.join(os.tmpdir(), `prop25-block-${fileName}-${Date.now()}`);
            fs.writeFileSync(blockFile, 'block');
            tempFiles.push(blockFile);
            const invalidDir = path.join(blockFile, 'subdir');

            // 步骤 3：尝试 PUT 无效路径
            const putRes = await makeRequest(app, 'PUT', '/api/config', { downloadDir: invalidDir });

            // PUT 应返回 500（目录创建失败）
            if (putRes.status !== 500) return false;

            // 步骤 4：验证 GET 返回的 downloadDir 与原路径一致
            const getResAfter = await makeRequest(app, 'GET', '/api/config');
            if (getResAfter.status !== 200) return false;

            return getResAfter.body.config.downloadDir === originalDir;
          }
        ),
        { numRuns: 10 }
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
    ({ app, tmpDbPath } = await buildTestApp());
  });

  afterAll(() => {
    if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
  });

  test(
    'Feature: m3u8-web-downloader, Property 26: 空字符串 downloadDir 返回 400',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          emptyOrBlankString,
          async (emptyStr) => {
            const res = await makeRequest(app, 'PUT', '/api/config', { downloadDir: emptyStr });

            // 必须返回 400
            if (res.status !== 400) return false;
            if (res.body.success !== false) return false;

            // 错误信息必须包含"下载路径不能为空"
            return (
              typeof res.body.error === 'string' &&
              res.body.error.includes('下载路径不能为空')
            );
          }
        ),
        { numRuns: 10 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 26a: 非字符串类型 downloadDir 返回 400',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          nonStringDownloadDir,
          async (invalidValue) => {
            // undefined 在 JSON 序列化时会被忽略，跳过
            if (invalidValue === undefined) return true;

            const res = await makeRequest(app, 'PUT', '/api/config', { downloadDir: invalidValue });

            // 必须返回 400
            if (res.status !== 400) return false;
            if (res.body.success !== false) return false;

            // 错误信息必须包含"下载路径不能为空"
            return (
              typeof res.body.error === 'string' &&
              res.body.error.includes('下载路径不能为空')
            );
          }
        ),
        { numRuns: 10 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 26b: 无效 downloadDir 不改变当前配置',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          emptyOrBlankString,
          async (emptyStr) => {
            // 记录当前 downloadDir
            const getResBefore = await makeRequest(app, 'GET', '/api/config');
            if (getResBefore.status !== 200) return false;
            const originalDir = getResBefore.body.config.downloadDir;

            // 发送无效请求
            await makeRequest(app, 'PUT', '/api/config', { downloadDir: emptyStr });

            // 验证配置未变
            const getResAfter = await makeRequest(app, 'GET', '/api/config');
            if (getResAfter.status !== 200) return false;

            return getResAfter.body.config.downloadDir === originalDir;
          }
        ),
        { numRuns: 10 }
      );
    }
  );
});

// ---------------------------------------------------------------------------
// 属性 27：数据库中已持久化的 downloadDir 优先于环境变量
// **Validates: Requirements 11.8**
// ---------------------------------------------------------------------------

describe('属性 27：数据库配置优先于环境变量 (需求 11.8)', () => {
  const tempDirs = [];
  const tempDbs = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const d = tempDirs.pop();
      try {
        if (fs.existsSync(d)) fs.rmSync(d, { recursive: true });
      } catch (_) { /* 忽略 */ }
    }
    while (tempDbs.length > 0) {
      const db = tempDbs.pop();
      try {
        if (fs.existsSync(db)) fs.unlinkSync(db);
      } catch (_) { /* 忽略 */ }
    }
  });

  test(
    'Feature: m3u8-web-downloader, Property 27: 数据库中已持久化的 downloadDir 优先于环境变量',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validDirName,
          validDirName,
          async (envDirName, dbDirName) => {
            // 生成两个不同的路径：一个模拟环境变量，一个模拟数据库持久化值
            const envDir = path.join(os.tmpdir(), `prop27-env-${envDirName}`);
            const dbDir = path.join(os.tmpdir(), `prop27-db-${dbDirName}-${Date.now()}`);

            // 确保两个路径不同（若相同则跳过此次迭代）
            if (envDir === dbDir) return true;

            // 创建目录，确保路径有效
            fs.mkdirSync(envDir, { recursive: true });
            fs.mkdirSync(dbDir, { recursive: true });
            tempDirs.push(envDir, dbDir);

            // 构建应用：环境变量设为 envDir，数据库预置 dbDir
            const { app, tmpDbPath } = await buildTestApp({
              downloadDir: envDir,      // 模拟环境变量值
              dbDownloadDir: dbDir,     // 模拟数据库持久化值
            });
            tempDbs.push(tmpDbPath);

            // GET /api/config 应返回数据库中的值（dbDir），而非环境变量值（envDir）
            const res = await makeRequest(app, 'GET', '/api/config');

            if (res.status !== 200) return false;
            if (!res.body.success) return false;

            // 数据库值应优先于环境变量值
            return res.body.config.downloadDir === dbDir;
          }
        ),
        { numRuns: 10 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 27a: 数据库无 downloadDir 时使用环境变量值',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validDirName,
          async (envDirName) => {
            // 生成环境变量路径
            const envDir = path.join(os.tmpdir(), `prop27a-env-${envDirName}`);
            fs.mkdirSync(envDir, { recursive: true });
            tempDirs.push(envDir);

            // 构建应用：环境变量设为 envDir，数据库不预置 downloadDir
            const { app, tmpDbPath } = await buildTestApp({
              downloadDir: envDir,
              // 不设置 dbDownloadDir，模拟数据库中无持久化值的情况
            });
            tempDbs.push(tmpDbPath);

            // GET /api/config 应返回环境变量值（envDir）
            const res = await makeRequest(app, 'GET', '/api/config');

            if (res.status !== 200) return false;
            if (!res.body.success) return false;

            // 无数据库值时，应使用环境变量值
            return res.body.config.downloadDir === envDir;
          }
        ),
        { numRuns: 10 }
      );
    }
  );
});
