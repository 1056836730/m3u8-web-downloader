'use strict';

/**
 * 服务器启动集成测试
 *
 * 测试范围：
 * - 服务器能够成功启动并监听指定端口
 * - 服务器启动后能够响应 /api/health 健康检查端点
 * - 所有路由模块正确集成（API 路由、文件路由）
 * - WebSocket 服务正确集成
 * - 静态文件服务正确配置
 * - 全局错误处理中间件正常工作
 * - 服务器能够优雅关闭
 *
 * 验证需求：10.6 - 容器启动后 30 秒内完成初始化并开始接受 HTTP 请求
 */

const os = require('os');
const path = require('path');
const fs = require('fs');
const http = require('http');
const net = require('net');
const WebSocket = require('ws');

// ─── 测试辅助函数 ─────────────────────────────────────────────────────────────

/**
 * 发送 HTTP 请求并返回响应
 * @param {object} options - http.request 选项
 * @param {string|null} body - 请求体
 * @returns {Promise<{status: number, body: any, headers: object}>}
 */
function httpRequest(options, body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        try {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: JSON.parse(data),
          });
        } catch {
          resolve({ status: res.statusCode, headers: res.headers, body: data });
        }
      });
    });

    req.on('error', reject);

    if (body) {
      req.write(body);
    }
    req.end();
  });
}

/**
 * 构建隔离的测试环境，使用临时数据库和 mock 依赖
 * 注意：每次调用会重置模块缓存，应在 beforeAll 中调用一次
 * @returns {Promise<{start: Function, tmpDbPath: string}>}
 */
async function buildTestEnv() {
  jest.resetModules();

  // 使用临时数据库路径，避免测试间相互干扰
  const tmpDbPath = path.join(
    os.tmpdir(),
    `server-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`
  );

  // Mock 配置，使用端口 0（系统自动分配），避免端口冲突
  jest.doMock('../../src/config', () => ({
    port: 0,
    nodeEnv: 'test',
    databasePath: tmpDbPath,
    downloadDir: os.tmpdir(),
    tempDir: os.tmpdir(),
    ffmpegPath: '/usr/bin/ffmpeg',
    maxConcurrent: 3,
    logLevel: 'error',
    ffmpeg: { reconnectAttempts: 5, reconnectDelay: 5, httpPersistent: true },
    websocket: {
      pingInterval: 30000,
      progressInterval: 1000,
      reconnectInterval: 5000,
      maxReconnectAttempts: 10,
    },
    https: { enabled: false, port: 0, certPath: '', keyPath: '' },
    // HTTPS 配置（新结构）
    httpsPort: 0,
    sslCertPath: '',
    sslKeyPath: '',
  }));

  // Mock Downloader，不真正启动 FFmpeg
  jest.doMock('../../src/task/Downloader', () => {
    return jest.fn().mockImplementation(() => ({
      download: jest.fn().mockResolvedValue(undefined),
      pause: jest.fn().mockResolvedValue(undefined),
      resume: jest.fn().mockResolvedValue(undefined),
      cancel: jest.fn().mockResolvedValue(undefined),
    }));
  });

  // Mock Parser，不真正发起网络请求
  jest.doMock('../../src/parser', () => {
    return jest.fn().mockImplementation(() => ({
      parse: jest.fn().mockResolvedValue({
        title: '测试片名',
        episodes: [{ name: '第01集', url: 'https://example.com/ep1.m3u8' }],
      }),
    }));
  });

  // 重置 ProgressPusher 单例
  const ProgressPusherModule = require('../../src/websocket/ProgressPusher');
  ProgressPusherModule._resetInstance();

  // 初始化数据库
  const { initDatabase } = require('../../src/database/db');
  await initDatabase();

  // 重置 TaskManager 单例
  const TaskManagerModule = require('../../src/task/TaskManager');
  TaskManagerModule._instance = null;

  const { start } = require('../../src/server');

  return { start, tmpDbPath };
}

/**
 * 获取服务器监听端口
 * @param {http.Server} server
 * @returns {number}
 */
function getServerPort(server) {
  const addr = server.address();
  return addr ? addr.port : null;
}

// ─── 主测试套件（共享一个服务器实例）────────────────────────────────────────────

describe('服务器启动集成测试', () => {
  /** @type {http.Server} */
  let server;
  let tmpDbPath;
  let port;

  // 整个 describe 块只启动一次服务器，避免重复初始化 WebAssembly
  beforeAll(async () => {
    const env = await buildTestEnv();
    server = await env.start();
    tmpDbPath = env.tmpDbPath;
    port = getServerPort(server);
  });

  afterAll(async () => {
    // 关闭服务器
    if (server && server.listening) {
      await new Promise((resolve) => server.close(resolve));
    }

    // 重置 ProgressPusher 单例
    try {
      const ProgressPusherModule = require('../../src/websocket/ProgressPusher');
      ProgressPusherModule._resetInstance();
    } catch (_) {
      // 忽略清理错误
    }

    // 清理临时数据库文件
    if (tmpDbPath && fs.existsSync(tmpDbPath)) {
      fs.unlinkSync(tmpDbPath);
    }
  });

  // ─── 1. 服务器启动与端口监听 ────────────────────────────────────────────────

  describe('服务器启动与端口监听', () => {
    test('start() 应返回 http.Server 实例', () => {
      expect(server).toBeDefined();
      expect(server).toBeInstanceOf(http.Server);
    });

    test('服务器应处于监听状态', () => {
      expect(server.listening).toBe(true);
    });

    test('服务器应成功绑定到有效端口', () => {
      expect(port).toBeGreaterThan(0);
      expect(port).toBeLessThanOrEqual(65535);
    });
  });

  // ─── 2. 健康检查端点 ─────────────────────────────────────────────────────────

  describe('GET /api/health - 健康检查端点', () => {
    test('应返回 200 状态码', async () => {
      const res = await httpRequest({
        hostname: '127.0.0.1',
        port,
        path: '/api/health',
        method: 'GET',
      });

      expect(res.status).toBe(200);
    });

    test('应返回包含 status: "ok" 的响应体', async () => {
      const res = await httpRequest({
        hostname: '127.0.0.1',
        port,
        path: '/api/health',
        method: 'GET',
      });

      // 健康检查现在包含监控数据，使用 toMatchObject 验证核心字段
      expect(res.body).toMatchObject({ status: 'ok' });
    });

    test('响应 Content-Type 应为 application/json', async () => {
      const res = await httpRequest({
        hostname: '127.0.0.1',
        port,
        path: '/api/health',
        method: 'GET',
      });

      expect(res.headers['content-type']).toMatch(/application\/json/);
    });
  });

  // ─── 3. API 路由集成 ──────────────────────────────────────────────────────────

  describe('API 路由集成', () => {
    test('GET /api/tasks 应返回 200 和任务数组', async () => {
      const res = await httpRequest({
        hostname: '127.0.0.1',
        port,
        path: '/api/tasks',
        method: 'GET',
      });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.tasks)).toBe(true);
    });

    test('GET /api/config 应返回 200 和配置对象', async () => {
      const res = await httpRequest({
        hostname: '127.0.0.1',
        port,
        path: '/api/config',
        method: 'GET',
      });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(typeof res.body.config.maxConcurrent).toBe('number');
    });

    test('POST /api/parse 应正确路由到解析处理器', async () => {
      const body = JSON.stringify({ url: 'https://example.com/video.html' });
      const res = await httpRequest(
        {
          hostname: '127.0.0.1',
          port,
          path: '/api/parse',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
          },
        },
        body
      );

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    test('POST /api/tasks 应正确路由到任务创建处理器', async () => {
      const body = JSON.stringify({
        title: '测试片名',
        episodes: [{ name: '第01集', url: 'https://example.com/ep1.m3u8' }],
      });
      const res = await httpRequest(
        {
          hostname: '127.0.0.1',
          port,
          path: '/api/tasks',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
          },
        },
        body
      );

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.taskIds)).toBe(true);
    });
  });

  // ─── 4. 文件路由集成 ──────────────────────────────────────────────────────────

  describe('文件路由集成', () => {
    test('GET /api/videos/:taskId 对不存在的任务应返回 404', async () => {
      const res = await httpRequest({
        hostname: '127.0.0.1',
        port,
        path: '/api/videos/00000000-0000-4000-a000-000000000001',
        method: 'GET',
      });

      expect(res.status).toBe(404);
    });

    test('GET /api/videos/:taskId/download 对不存在的任务应返回 404', async () => {
      const res = await httpRequest({
        hostname: '127.0.0.1',
        port,
        path: '/api/videos/00000000-0000-4000-a000-000000000001/download',
        method: 'GET',
      });

      expect(res.status).toBe(404);
    });
  });

  // ─── 5. WebSocket 服务集成 ────────────────────────────────────────────────────

  describe('WebSocket 服务集成', () => {
    test('应能成功建立 WebSocket 连接', (done) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);

      ws.on('open', () => {
        ws.close();
        done();
      });

      ws.on('error', (err) => {
        done(err);
      });
    });

    test('连接后应收到 connected 类型的欢迎消息', (done) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);

      ws.on('message', (data) => {
        try {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'connected') {
            expect(msg.clientId).toBeDefined();
            ws.close();
            done();
          }
        } catch (err) {
          ws.close();
          done(err);
        }
      });

      ws.on('error', (err) => {
        done(err);
      });
    });

    test('欢迎消息应包含 reconnectInterval 和 maxReconnectAttempts 字段', (done) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);

      ws.on('message', (data) => {
        try {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'connected') {
            expect(typeof msg.reconnectInterval).toBe('number');
            expect(typeof msg.maxReconnectAttempts).toBe('number');
            ws.close();
            done();
          }
        } catch (err) {
          ws.close();
          done(err);
        }
      });

      ws.on('error', (err) => {
        done(err);
      });
    });
  });

  // ─── 6. 静态文件服务 ──────────────────────────────────────────────────────────

  describe('静态文件服务', () => {
    test('访问 /api 前缀路由不应被静态文件服务拦截', async () => {
      const res = await httpRequest({
        hostname: '127.0.0.1',
        port,
        path: '/api/health',
        method: 'GET',
      });

      // API 路由应正常响应，不被静态文件服务拦截
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: 'ok' });
    });

    test('访问非 API 路径应由 SPA 回退处理（返回 200 或 404）', async () => {
      const res = await httpRequest({
        hostname: '127.0.0.1',
        port,
        path: '/nonexistent-page',
        method: 'GET',
      });

      // SPA 回退：非 API 路由返回 index.html（200）或 404（public 目录无 index.html）
      expect([200, 404]).toContain(res.status);
    });
  });

  // ─── 7. 全局错误处理中间件 ────────────────────────────────────────────────────

  describe('全局错误处理中间件', () => {
    test('发送无效 JSON 请求体时应返回 400', async () => {
      const invalidJson = '{invalid json';
      const res = await httpRequest(
        {
          hostname: '127.0.0.1',
          port,
          path: '/api/parse',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(invalidJson),
          },
        },
        invalidJson
      );

      // 无效 JSON 应返回 400
      expect(res.status).toBe(400);
    });

    test('对不存在任务执行操作应返回 404 且包含 success: false', async () => {
      const res = await httpRequest({
        hostname: '127.0.0.1',
        port,
        path: '/api/tasks/00000000-0000-4000-a000-000000000001/pause',
        method: 'POST',
        headers: { 'Content-Length': 0 },
      });

      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
    });

    test('错误响应应包含 error 字段', async () => {
      const res = await httpRequest({
        hostname: '127.0.0.1',
        port,
        path: '/api/tasks/00000000-0000-4000-a000-000000000001/cancel',
        method: 'POST',
        headers: { 'Content-Length': 0 },
      });

      expect(res.body).toHaveProperty('error');
      expect(typeof res.body.error).toBe('string');
    });
  });
});

// ─── 服务器启动时间测试（独立套件，避免影响主套件）────────────────────────────────

describe('服务器启动时间（验证需求 10.6）', () => {
  test('服务器应在 30 秒内完成初始化并开始接受 HTTP 请求', async () => {
    const env = await buildTestEnv();

    const startMs = Date.now();
    const srv = await env.start();
    const elapsed = Date.now() - startMs;

    // 验证服务器已启动
    expect(srv.listening).toBe(true);

    // 验证启动时间在 30 秒内（需求 10.6）
    expect(elapsed).toBeLessThan(30000);

    // 验证启动后能立即响应 HTTP 请求
    const srvPort = getServerPort(srv);
    const res = await httpRequest({
      hostname: '127.0.0.1',
      port: srvPort,
      path: '/api/health',
      method: 'GET',
    });
    expect(res.status).toBe(200);

    // 清理
    await new Promise((resolve) => srv.close(resolve));
    try {
      const ProgressPusherModule = require('../../src/websocket/ProgressPusher');
      ProgressPusherModule._resetInstance();
    } catch (_) {}
    if (fs.existsSync(env.tmpDbPath)) {
      fs.unlinkSync(env.tmpDbPath);
    }
  });
});

// ─── 优雅关闭测试（独立套件，需要控制服务器生命周期）────────────────────────────────

describe('服务器优雅关闭', () => {
  let server;
  let tmpDbPath;
  let port;

  beforeAll(async () => {
    const env = await buildTestEnv();
    server = await env.start();
    tmpDbPath = env.tmpDbPath;
    port = getServerPort(server);
  });

  afterAll(async () => {
    // 如果服务器还在运行，关闭它
    if (server && server.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
    try {
      const ProgressPusherModule = require('../../src/websocket/ProgressPusher');
      ProgressPusherModule._resetInstance();
    } catch (_) {}
    if (tmpDbPath && fs.existsSync(tmpDbPath)) {
      fs.unlinkSync(tmpDbPath);
    }
  });

  test('server.close() 应能正常关闭服务器', async () => {
    expect(server.listening).toBe(true);

    await new Promise((resolve, reject) => {
      server.close((err) => {
        if (err) reject(err);
        else resolve();
      });
    });

    expect(server.listening).toBe(false);
  });

  test('服务器关闭后应拒绝新的 TCP 连接', async () => {
    // 此时服务器已关闭（上一个测试关闭了它）
    expect(server.listening).toBe(false);

    // 尝试连接已关闭的服务器，应该失败
    await expect(
      new Promise((resolve, reject) => {
        const conn = net.createConnection({ host: '127.0.0.1', port });
        conn.on('connect', () => {
          conn.destroy();
          resolve('connected');
        });
        conn.on('error', () => {
          reject(new Error('connection refused'));
        });
        setTimeout(() => {
          conn.destroy();
          reject(new Error('timeout'));
        }, 1000);
      })
    ).rejects.toThrow();
  });
});
