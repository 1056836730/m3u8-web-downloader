'use strict';

/**
 * API 路由集成测试
 * 覆盖所有 RESTful API 端点的请求/响应行为
 *
 * 优化：使用 beforeAll 共享 Express 应用实例，避免每个测试重复初始化 sql.js WebAssembly
 */

const os = require('os');
const path = require('path');
const fs = require('fs');
const express = require('express');
const http = require('http');

// ─── 全局共享测试环境 ──────────────────────────────────────────────────────────

let sharedApp;
let sharedTmpDbPath;
let sharedTaskManager;
/** 共享的数据库操作函数（与 sharedApp 使用同一数据库实例） */
let sharedAppendLog;
let sharedGetLogs;

/**
 * 构建共享的 Express 应用（只初始化一次 sql.js WebAssembly）
 */
async function buildSharedApp() {
  jest.resetModules();

  sharedTmpDbPath = path.join(
    os.tmpdir(),
    `api-test-shared-${Date.now()}-${Math.random().toString(36).slice(2)}.db`
  );

  // Mock config
  jest.doMock('../../src/config', () => ({
    databasePath: sharedTmpDbPath,
    downloadDir: os.tmpdir(),
    tempDir: os.tmpdir(),
    ffmpegPath: '/usr/bin/ffmpeg',
    maxConcurrent: 3,
    ffmpeg: { reconnectDelay: 5 },
    websocket: { progressInterval: 1000 },
  }));

  // Mock Downloader
  jest.doMock('../../src/task/Downloader', () => {
    return jest.fn().mockImplementation(() => ({
      download: jest.fn().mockResolvedValue(undefined),
      pause: jest.fn().mockResolvedValue(undefined),
      resume: jest.fn().mockResolvedValue(undefined),
      cancel: jest.fn().mockResolvedValue(undefined),
    }));
  });

  // Mock Parser
  jest.doMock('../../src/parser', () => {
    return jest.fn().mockImplementation(() => ({
      parse: jest.fn().mockResolvedValue({
        title: '测试片名',
        episodes: [
          { name: '第01集', url: 'https://example.com/ep1.m3u8' },
          { name: '第02集', url: 'https://example.com/ep2.m3u8' },
        ],
      }),
    }));
  });

  // 初始化数据库（只做一次）
  const { initDatabase, getDb, appendLog, getLogs } = require('../../src/database/db');
  await initDatabase();

  // mock db.export() 避免 sql.js 的 export() 使预编译语句缓存失效
  const db = getDb();
  db.export = jest.fn().mockReturnValue(Buffer.alloc(0));

  // 保存 appendLog/getLogs 引用，供后续测试使用（与 sharedApp 使用同一数据库实例）
  sharedAppendLog = appendLog;
  sharedGetLogs = getLogs;

  // 重置 TaskManager 单例
  const TaskManagerModule = require('../../src/task/TaskManager');
  TaskManagerModule._instance = null;
  sharedTaskManager = TaskManagerModule.getInstance();

  // 构建 Express 应用
  sharedApp = express();
  sharedApp.use(express.json());
  const apiRouter = require('../../src/routes/api');
  sharedApp.use('/api', apiRouter);
}

/**
 * 发送 HTTP 请求到测试服务器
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

// 便捷方法
const req = {
  get: (urlPath) => makeRequest(sharedApp, 'GET', urlPath),
  post: (urlPath, body) => makeRequest(sharedApp, 'POST', urlPath, body),
  put: (urlPath, body) => makeRequest(sharedApp, 'PUT', urlPath, body),
  delete: (urlPath) => makeRequest(sharedApp, 'DELETE', urlPath),
};

// ─── 全局 beforeAll / afterAll ────────────────────────────────────────────────

beforeAll(async () => {
  await buildSharedApp();
}, 30000);

afterAll(() => {
  if (sharedTmpDbPath && fs.existsSync(sharedTmpDbPath)) {
    fs.unlinkSync(sharedTmpDbPath);
  }
  jest.restoreAllMocks();
});

// ─── GET /api/health ──────────────────────────────────────────────────────────

describe('GET /api/health', () => {
  test('返回 200 和 { status: "ok" }，并包含内存和磁盘监控数据', async () => {
    const res = await req.get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok' });
    expect(res.body).toHaveProperty('memory');
    expect(res.body.memory).toHaveProperty('rss');
    expect(res.body.memory).toHaveProperty('heapUsed');
    expect(res.body).toHaveProperty('disk');
  });
});

// ─── POST /api/parse ──────────────────────────────────────────────────────────

describe('POST /api/parse', () => {
  test('成功解析时返回 200 和剧集列表', async () => {
    const res = await req.post('/api/parse', { url: 'https://example.com/video.html' });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.title).toBe('测试片名');
    expect(res.body.data.episodes).toHaveLength(2);
  });

  test('URL 为空时返回 400', async () => {
    const res = await req.post('/api/parse', {});
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toContain('无效的 URL 格式');
  });

  test('URL 格式无效时返回 400', async () => {
    const res = await req.post('/api/parse', { url: 'not-a-url' });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  test('URL 为非 http/https 协议时返回 400', async () => {
    const res = await req.post('/api/parse', { url: 'ftp://example.com/file' });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  test('解析器抛出错误时返回 502', async () => {
    // 临时替换 parser mock 为抛出错误的版本
    jest.resetModules();
    const tmpDbPath2 = path.join(os.tmpdir(), `api-test-err-${Date.now()}.db`);
    jest.doMock('../../src/config', () => ({
      databasePath: tmpDbPath2,
      downloadDir: os.tmpdir(),
      tempDir: os.tmpdir(),
      ffmpegPath: '/usr/bin/ffmpeg',
      maxConcurrent: 3,
      ffmpeg: { reconnectDelay: 5 },
      websocket: { progressInterval: 1000 },
    }));
    jest.doMock('../../src/task/Downloader', () => jest.fn().mockImplementation(() => ({
      download: jest.fn().mockResolvedValue(undefined),
      pause: jest.fn().mockResolvedValue(undefined),
      resume: jest.fn().mockResolvedValue(undefined),
      cancel: jest.fn().mockResolvedValue(undefined),
    })));
    jest.doMock('../../src/parser', () => jest.fn().mockImplementation(() => ({
      parse: jest.fn().mockRejectedValue(new Error('页面请求失败: ECONNREFUSED')),
    })));
    const { initDatabase, getDb } = require('../../src/database/db');
    await initDatabase();
    const db2 = getDb();
    db2.export = jest.fn().mockReturnValue(Buffer.alloc(0));
    const TaskManagerModule2 = require('../../src/task/TaskManager');
    TaskManagerModule2._instance = null;
    const errApp = express();
    errApp.use(express.json());
    errApp.use('/api', require('../../src/routes/api'));

    const res = await makeRequest(errApp, 'POST', '/api/parse', { url: 'https://example.com/video.html' });
    expect(res.status).toBe(502);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toContain('页面请求失败');
    if (fs.existsSync(tmpDbPath2)) fs.unlinkSync(tmpDbPath2);
  });

  test('解析结果为空剧集时返回 200 并附带提示信息', async () => {
    jest.resetModules();
    const tmpDbPath3 = path.join(os.tmpdir(), `api-test-empty-${Date.now()}.db`);
    jest.doMock('../../src/config', () => ({
      databasePath: tmpDbPath3,
      downloadDir: os.tmpdir(),
      tempDir: os.tmpdir(),
      ffmpegPath: '/usr/bin/ffmpeg',
      maxConcurrent: 3,
      ffmpeg: { reconnectDelay: 5 },
      websocket: { progressInterval: 1000 },
    }));
    jest.doMock('../../src/task/Downloader', () => jest.fn().mockImplementation(() => ({
      download: jest.fn().mockResolvedValue(undefined),
      pause: jest.fn().mockResolvedValue(undefined),
      resume: jest.fn().mockResolvedValue(undefined),
      cancel: jest.fn().mockResolvedValue(undefined),
    })));
    jest.doMock('../../src/parser', () => jest.fn().mockImplementation(() => ({
      parse: jest.fn().mockResolvedValue({ title: undefined, episodes: [] }),
    })));
    const { initDatabase, getDb } = require('../../src/database/db');
    await initDatabase();
    const db3 = getDb();
    db3.export = jest.fn().mockReturnValue(Buffer.alloc(0));
    const TaskManagerModule3 = require('../../src/task/TaskManager');
    TaskManagerModule3._instance = null;
    const emptyApp = express();
    emptyApp.use(express.json());
    emptyApp.use('/api', require('../../src/routes/api'));

    const res = await makeRequest(emptyApp, 'POST', '/api/parse', { url: 'https://example.com/video.html' });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.episodes).toHaveLength(0);
    expect(res.body.message).toContain('未找到任何剧集');
    if (fs.existsSync(tmpDbPath3)) fs.unlinkSync(tmpDbPath3);
  });
});

// ─── POST /api/tasks ──────────────────────────────────────────────────────────

describe('POST /api/tasks', () => {
  test('提交有效剧集列表时返回 taskIds 数组', async () => {
    const res = await req.post('/api/tasks', {
      title: '测试片名',
      episodes: [
        { name: '第01集', url: 'https://example.com/ep1.m3u8' },
        { name: '第02集', url: 'https://example.com/ep2.m3u8' },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Array.isArray(res.body.taskIds)).toBe(true);
    expect(res.body.taskIds).toHaveLength(2);
  });

  test('taskIds 中每个 ID 为 UUID 格式', async () => {
    const res = await req.post('/api/tasks', {
      title: '片名',
      episodes: [{ name: '第01集', url: 'https://example.com/ep1.m3u8' }],
    });
    expect(res.body.taskIds[0]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
  });

  test('episodes 为空数组时返回 400', async () => {
    const res = await req.post('/api/tasks', { title: '片名', episodes: [] });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  test('episodes 缺失时返回 400', async () => {
    const res = await req.post('/api/tasks', { title: '片名' });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  test('剧集 URL 格式无效时返回 400', async () => {
    const res = await req.post('/api/tasks', {
      title: '片名',
      episodes: [{ name: '第01集', url: 'invalid-url' }],
    });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  test('剧集名称为空时返回 400', async () => {
    const res = await req.post('/api/tasks', {
      title: '片名',
      episodes: [{ name: '', url: 'https://example.com/ep1.m3u8' }],
    });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  test('不传 title 时也能成功创建任务', async () => {
    const res = await req.post('/api/tasks', {
      episodes: [{ name: '第01集', url: 'https://example.com/ep1.m3u8' }],
    });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.taskIds).toHaveLength(1);
  });
});

// ─── GET /api/tasks ───────────────────────────────────────────────────────────

describe('GET /api/tasks', () => {
  test('返回 200 和任务数组', async () => {
    const res = await req.get('/api/tasks');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Array.isArray(res.body.tasks)).toBe(true);
  });

  test('提交任务后，任务列表包含该任务', async () => {
    await req.post('/api/tasks', {
      title: '片名',
      episodes: [{ name: '第01集', url: 'https://example.com/ep1.m3u8' }],
    });
    const res = await req.get('/api/tasks');
    expect(res.body.tasks.length).toBeGreaterThanOrEqual(1);
  });
});

// ─── 任务操作端点 ─────────────────────────────────────────────────────────────

describe('任务操作端点（pause/resume/cancel/retry/delete）', () => {
  /**
   * 创建一个任务并返回 taskId
   */
  async function createTask() {
    const res = await req.post('/api/tasks', {
      title: '片名',
      episodes: [{ name: '第01集', url: 'https://example.com/ep1.m3u8' }],
    });
    return res.body.taskIds[0];
  }

  test('对不存在的任务执行 pause 返回 404', async () => {
    const res = await req.post('/api/tasks/00000000-0000-4000-a000-000000000001/pause', {});
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
  });

  test('对不存在的任务执行 resume 返回 404', async () => {
    const res = await req.post('/api/tasks/00000000-0000-4000-a000-000000000001/resume', {});
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
  });

  test('对不存在的任务执行 cancel 返回 404', async () => {
    const res = await req.post('/api/tasks/00000000-0000-4000-a000-000000000001/cancel', {});
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
  });

  test('对不存在的任务执行 retry 返回 404', async () => {
    const res = await req.post('/api/tasks/00000000-0000-4000-a000-000000000001/retry', {});
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
  });

  test('对不存在的任务执行 delete 返回 404', async () => {
    const res = await req.delete('/api/tasks/00000000-0000-4000-a000-000000000001');
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
  });

  test('对 pending 任务执行 cancel 返回 200', async () => {
    const taskId = await createTask();
    await sharedTaskManager.updateTaskStatus(taskId, 'pending');
    const res = await req.post(`/api/tasks/${taskId}/cancel`, {});
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  test('对 failed 任务执行 retry 返回 200', async () => {
    const taskId = await createTask();
    await sharedTaskManager.updateTaskStatus(taskId, 'failed', '测试失败');
    const res = await req.post(`/api/tasks/${taskId}/retry`, {});
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  test('对 completed 任务执行 delete 返回 200', async () => {
    const taskId = await createTask();
    await sharedTaskManager.updateTaskStatus(taskId, 'completed');
    const res = await req.delete(`/api/tasks/${taskId}`);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  test('对 downloading 任务执行 pause 返回 200', async () => {
    const taskId = await createTask();
    await sharedTaskManager.updateTaskStatus(taskId, 'downloading');
    const res = await req.post(`/api/tasks/${taskId}/pause`, {});
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  test('对 paused 任务执行 resume 返回 200', async () => {
    const taskId = await createTask();
    await sharedTaskManager.updateTaskStatus(taskId, 'paused');
    const res = await req.post(`/api/tasks/${taskId}/resume`, {});
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  test('对 completed 任务执行 pause 返回 400（状态不允许）', async () => {
    const taskId = await createTask();
    await sharedTaskManager.updateTaskStatus(taskId, 'completed');
    const res = await req.post(`/api/tasks/${taskId}/pause`, {});
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });
});

// ─── GET /api/tasks/:taskId/logs ──────────────────────────────────────────────

describe('GET /api/tasks/:taskId/logs', () => {
  test('获取存在任务的日志返回 200 和 logs 字段', async () => {
    const createRes = await req.post('/api/tasks', {
      title: '片名',
      episodes: [{ name: '第01集', url: 'https://example.com/ep1.m3u8' }],
    });
    const taskId = createRes.body.taskIds[0];
    const res = await req.get(`/api/tasks/${taskId}/logs`);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(typeof res.body.logs).toBe('string');
  });

  test('获取不存在任务的日志返回 404', async () => {
    const res = await req.get('/api/tasks/00000000-0000-4000-a000-000000000001/logs');
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
  });

  test('任务无日志时返回空字符串', async () => {
    const createRes = await req.post('/api/tasks', {
      title: '片名',
      episodes: [{ name: '第01集', url: 'https://example.com/ep1.m3u8' }],
    });
    const taskId = createRes.body.taskIds[0];
    const res = await req.get(`/api/tasks/${taskId}/logs`);
    expect(res.body.logs).toBe('');
  });

  test('写入日志后查询返回完整内容（需求 9.1, 9.2）', async () => {
    const createRes = await req.post('/api/tasks', {
      title: '片名',
      episodes: [{ name: '第01集', url: 'https://example.com/ep1.m3u8' }],
    });
    const taskId = createRes.body.taskIds[0];

    // 使用 sharedAppendLog 确保与 sharedApp 使用同一数据库实例
    sharedAppendLog(taskId, 'FFmpeg started');
    sharedAppendLog(taskId, 'frame=100 fps=25');

    const res = await req.get(`/api/tasks/${taskId}/logs`);
    expect(res.status).toBe(200);
    expect(res.body.logs).toContain('FFmpeg started');
    expect(res.body.logs).toContain('frame=100 fps=25');
  });

  test('删除任务后日志被清理（需求 9.4）', async () => {
    const createRes = await req.post('/api/tasks', {
      title: '片名',
      episodes: [{ name: '第01集', url: 'https://example.com/ep1.m3u8' }],
    });
    const taskId = createRes.body.taskIds[0];

    // 使用 sharedAppendLog/sharedGetLogs 确保与 sharedApp 使用同一数据库实例
    // 避免直接 require db.js（jest.resetModules() 可能导致模块实例不一致）
    sharedAppendLog(taskId, '测试日志行');
    const logsBefore = sharedGetLogs(taskId);
    expect(logsBefore).toContain('测试日志行');

    await sharedTaskManager.updateTaskStatus(taskId, 'completed');
    await req.delete(`/api/tasks/${taskId}`);

    const logsAfter = sharedGetLogs(taskId);
    expect(logsAfter).toBe('');
  });
});

// ─── GET /api/config ──────────────────────────────────────────────────────────

describe('GET /api/config', () => {
  test('返回 200 和包含 maxConcurrent 的配置对象', async () => {
    const res = await req.get('/api/config');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(typeof res.body.config.maxConcurrent).toBe('number');
  });

  test('默认 maxConcurrent 为 3', async () => {
    const res = await req.get('/api/config');
    expect(res.body.config.maxConcurrent).toBe(3);
  });

  test('响应中包含 downloadDir 字段', async () => {
    const res = await req.get('/api/config');
    expect(res.status).toBe(200);
    expect(typeof res.body.config.downloadDir).toBe('string');
  });

  test('downloadDir 值与当前配置一致', async () => {
    const res = await req.get('/api/config');
    expect(res.body.config.downloadDir).toBe(os.tmpdir());
  });
});

// ─── PUT /api/config ──────────────────────────────────────────────────────────

describe('PUT /api/config', () => {
  test('更新 maxConcurrent 为有效值时返回 200', async () => {
    const res = await req.put('/api/config', { maxConcurrent: 5 });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  test('更新后 GET /api/config 返回新值', async () => {
    await req.put('/api/config', { maxConcurrent: 5 });
    const res = await req.get('/api/config');
    expect(res.body.config.maxConcurrent).toBe(5);
  });

  test('maxConcurrent 为 0 时返回 400', async () => {
    const res = await req.put('/api/config', { maxConcurrent: 0 });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toContain('1-10');
  });

  test('maxConcurrent 为 11 时返回 400', async () => {
    const res = await req.put('/api/config', { maxConcurrent: 11 });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  test('maxConcurrent 为负数时返回 400', async () => {
    const res = await req.put('/api/config', { maxConcurrent: -1 });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  test('maxConcurrent 为小数时返回 400', async () => {
    const res = await req.put('/api/config', { maxConcurrent: 2.5 });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  test('maxConcurrent 为非数字字符串时返回 400', async () => {
    const res = await req.put('/api/config', { maxConcurrent: 'abc' });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  test('maxConcurrent 为边界值 1 时成功', async () => {
    const res = await req.put('/api/config', { maxConcurrent: 1 });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  test('maxConcurrent 为边界值 10 时成功', async () => {
    const res = await req.put('/api/config', { maxConcurrent: 10 });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  test('downloadDir 为空字符串时返回 400，错误信息含"下载路径"', async () => {
    const res = await req.put('/api/config', { downloadDir: '' });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toContain('下载路径');
  });

  test('downloadDir 为仅含空格的字符串时返回 400', async () => {
    const res = await req.put('/api/config', { downloadDir: '   ' });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toContain('下载路径');
  });

  test('downloadDir 为非字符串类型（数字）时返回 400', async () => {
    const res = await req.put('/api/config', { downloadDir: 123 });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toContain('下载路径');
  });

  test('downloadDir 路径无法创建时返回 500', async () => {
    const tmpFile = path.join(os.tmpdir(), `api-test-file-${Date.now()}`);
    fs.writeFileSync(tmpFile, 'block');
    const invalidDir = path.join(tmpFile, 'subdir');
    try {
      const res = await req.put('/api/config', { downloadDir: invalidDir });
      expect(res.status).toBe(500);
      expect(res.body.success).toBe(false);
      expect(res.body.error).toContain('无法创建目录');
    } finally {
      fs.unlinkSync(tmpFile);
    }
  });

  test('downloadDir 为已存在目录时写入数据库并更新内存配置，返回 200', async () => {
    const existingDir = os.tmpdir();
    const res = await req.put('/api/config', { downloadDir: existingDir });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    const getRes = await req.get('/api/config');
    expect(getRes.body.config.downloadDir).toBe(existingDir);
  });

  test('downloadDir 为不存在但可创建的目录时返回 200', async () => {
    const newDir = path.join(os.tmpdir(), `api-test-newdir-${Date.now()}`);
    if (fs.existsSync(newDir)) fs.rmdirSync(newDir, { recursive: true });
    try {
      const res = await req.put('/api/config', { downloadDir: newDir });
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(fs.existsSync(newDir)).toBe(true);
    } finally {
      if (fs.existsSync(newDir)) fs.rmdirSync(newDir, { recursive: true });
    }
  });

  test('downloadDir 路径创建失败时原路径保持不变', async () => {
    const getResBefore = await req.get('/api/config');
    const originalDir = getResBefore.body.config.downloadDir;
    const tmpFile = path.join(os.tmpdir(), `api-test-block-${Date.now()}`);
    fs.writeFileSync(tmpFile, 'block');
    const invalidDir = path.join(tmpFile, 'subdir');
    try {
      await req.put('/api/config', { downloadDir: invalidDir });
      const getResAfter = await req.get('/api/config');
      expect(getResAfter.body.config.downloadDir).toBe(originalDir);
    } finally {
      fs.unlinkSync(tmpFile);
    }
  });
});
