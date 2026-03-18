'use strict';

/**
 * POST /api/check-file-exists 单元测试
 * 需求 14.1：检查文件名列表中哪些文件已存在于下载目录
 */

const os = require('os');
const path = require('path');
const fs = require('fs');
const express = require('express');
const http = require('http');

let tmpDir;

function buildTestApp(downloadDir) {
  jest.resetModules();

  jest.doMock('../../src/config', function () {
    return {
      downloadDir: downloadDir,
      tempDir: os.tmpdir(),
      ffmpegPath: '/usr/bin/ffmpeg',
      maxConcurrent: 3,
      ffmpeg: { reconnectDelay: 5 },
      websocket: { progressInterval: 1000 },
    };
  });

  jest.doMock('../../src/database/db', function () {
    return {
      initDatabase: jest.fn().mockResolvedValue(undefined),
      getDb: jest.fn().mockReturnValue({}),
      getConfig: jest.fn().mockReturnValue(null),
      setConfig: jest.fn(),
      getLogs: jest.fn().mockReturnValue(''),
      appendLog: jest.fn(),
    };
  });

  jest.doMock('../../src/task/TaskManager', function () {
    return {
      getInstance: jest.fn().mockReturnValue({
        createTask: jest.fn().mockResolvedValue('mock-id'),
        getTasks: jest.fn().mockResolvedValue([]),
        getTask: jest.fn().mockResolvedValue(null),
        pauseTask: jest.fn(),
        resumeTask: jest.fn(),
        cancelTask: jest.fn(),
        retryTask: jest.fn(),
        deleteTask: jest.fn(),
        updateMaxConcurrent: jest.fn(),
      }),
      _instance: null,
    };
  });

  jest.doMock('../../src/parser', function () {
    return jest.fn().mockImplementation(function () {
      return { parse: jest.fn().mockResolvedValue({ title: '', episodes: [] }) };
    });
  });

  jest.doMock('../../src/utils/monitor', function () {
    return {
      getSystemStats: jest.fn().mockResolvedValue({
        memory: { rss: 0, heapUsed: 0 },
        disk: { free: 0, total: 0 },
      }),
    };
  });

  const app = express();
  app.use(express.json());
  app.use('/api', require('../../src/routes/api'));
  return app;
}

function makeRequest(app, method, urlPath, body) {
  return new Promise(function (resolve, reject) {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', function () {
      const port = server.address().port;
      const bodyStr = body ? JSON.stringify(body) : null;
      const options = {
        hostname: '127.0.0.1',
        port: port,
        path: urlPath,
        method: method,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': bodyStr ? Buffer.byteLength(bodyStr) : 0,
        },
      };
      const req = http.request(options, function (res) {
        let data = '';
        res.on('data', function (chunk) { data += chunk; });
        res.on('end', function () {
          server.close();
          try {
            resolve({ status: res.statusCode, body: JSON.parse(data) });
          } catch (e) {
            resolve({ status: res.statusCode, body: data });
          }
        });
      });
      req.on('error', function (err) { server.close(); reject(err); });
      if (bodyStr) req.write(bodyStr);
      req.end();
    });
  });
}

beforeAll(function () {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-exists-test-'));
});

afterAll(function () {
  if (tmpDir && fs.existsSync(tmpDir)) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  jest.restoreAllMocks();
});

// ─── POST /api/check-file-exists ─────────────────────────────────────────────

describe('POST /api/check-file-exists', function () {
  test('文件存在时返回正确的 existingFiles 列表', async function () {
    const existingFile = 'video1.mp4';
    fs.writeFileSync(path.join(tmpDir, existingFile), '');

    const app = buildTestApp(tmpDir);
    const res = await makeRequest(app, 'POST', '/api/check-file-exists', {
      filenames: [existingFile, 'nonexistent.mp4'],
    });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.existingFiles).toEqual([existingFile]);
  });

  test('文件不存在时返回空数组', async function () {
    const app = buildTestApp(tmpDir);
    const res = await makeRequest(app, 'POST', '/api/check-file-exists', {
      filenames: ['ghost1.mp4', 'ghost2.mp4'],
    });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.existingFiles).toEqual([]);
  });

  test('参数为空数组时返回 400', async function () {
    const app = buildTestApp(tmpDir);
    const res = await makeRequest(app, 'POST', '/api/check-file-exists', {
      filenames: [],
    });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });
});
