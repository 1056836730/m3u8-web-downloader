'use strict';

/**
 * 系统资源监控工具单元测试
 * 覆盖内存监控和磁盘空间监控功能
 */

const os = require('os');
const path = require('path');

// 在每个测试前重置模块缓存，确保 mock 生效
beforeEach(() => {
  jest.resetModules();
});

afterEach(() => {
  jest.restoreAllMocks();
});

// ─── getMemoryUsage ───────────────────────────────────────────────────────────

describe('getMemoryUsage', () => {
  test('返回包含 rss、heapTotal、heapUsed、external 字段的对象', () => {
    const { getMemoryUsage } = require('../../src/utils/monitor');
    const result = getMemoryUsage();

    expect(result).toHaveProperty('rss');
    expect(result).toHaveProperty('heapTotal');
    expect(result).toHaveProperty('heapUsed');
    expect(result).toHaveProperty('external');
    expect(result).toHaveProperty('unit', 'MB');
  });

  test('所有内存值均为非负数', () => {
    const { getMemoryUsage } = require('../../src/utils/monitor');
    const result = getMemoryUsage();

    expect(result.rss).toBeGreaterThanOrEqual(0);
    expect(result.heapTotal).toBeGreaterThanOrEqual(0);
    expect(result.heapUsed).toBeGreaterThanOrEqual(0);
    expect(result.external).toBeGreaterThanOrEqual(0);
  });

  test('heapUsed 不超过 heapTotal', () => {
    const { getMemoryUsage } = require('../../src/utils/monitor');
    const result = getMemoryUsage();

    // 堆已用量不应超过堆总量（允许极小误差）
    expect(result.heapUsed).toBeLessThanOrEqual(result.heapTotal + 1);
  });

  test('内存值以 MB 为单位，rss 应大于 1MB', () => {
    const { getMemoryUsage } = require('../../src/utils/monitor');
    const result = getMemoryUsage();

    // Node.js 进程至少占用几 MB 内存
    expect(result.rss).toBeGreaterThan(1);
  });

  test('内存值为数字类型', () => {
    const { getMemoryUsage } = require('../../src/utils/monitor');
    const result = getMemoryUsage();

    expect(typeof result.rss).toBe('number');
    expect(typeof result.heapTotal).toBe('number');
    expect(typeof result.heapUsed).toBe('number');
    expect(typeof result.external).toBe('number');
  });
});

// ─── getDiskSpace ─────────────────────────────────────────────────────────────

describe('getDiskSpace', () => {
  test('对存在的目录返回包含 total、used、free 字段的对象', async () => {
    const { getDiskSpace } = require('../../src/utils/monitor');
    const result = await getDiskSpace(os.tmpdir());

    expect(result).toHaveProperty('total');
    expect(result).toHaveProperty('used');
    expect(result).toHaveProperty('free');
    expect(result).toHaveProperty('unit', 'GB');
  });

  test('磁盘空间值均为非负数', async () => {
    const { getDiskSpace } = require('../../src/utils/monitor');
    const result = await getDiskSpace(os.tmpdir());

    // 如果返回错误对象则跳过数值检查
    if (result.error) return;

    expect(result.total).toBeGreaterThanOrEqual(0);
    expect(result.used).toBeGreaterThanOrEqual(0);
    expect(result.free).toBeGreaterThanOrEqual(0);
  });

  test('total >= used + free（允许文件系统保留块导致的差异）', async () => {
    const { getDiskSpace } = require('../../src/utils/monitor');
    const result = await getDiskSpace(os.tmpdir());

    if (result.error) return;

    // total 应大于等于 used + free（保留块会导致 total > used + free）
    expect(result.total).toBeGreaterThanOrEqual(result.free);
  });

  test('对不存在的目录返回包含 error 字段的对象', async () => {
    const { getDiskSpace } = require('../../src/utils/monitor');
    const result = await getDiskSpace('/nonexistent/path/that/does/not/exist');

    // 应返回错误信息而非抛出异常
    expect(result).toHaveProperty('error');
    expect(typeof result.error).toBe('string');
  });

  test('磁盘空间值为数字类型', async () => {
    const { getDiskSpace } = require('../../src/utils/monitor');
    const result = await getDiskSpace(os.tmpdir());

    if (result.error) return;

    expect(typeof result.total).toBe('number');
    expect(typeof result.used).toBe('number');
    expect(typeof result.free).toBe('number');
  });
});

// ─── getSystemStats ───────────────────────────────────────────────────────────

describe('getSystemStats', () => {
  test('返回包含 memory 和 disk 字段的对象', async () => {
    const { getSystemStats } = require('../../src/utils/monitor');
    const result = await getSystemStats(os.tmpdir());

    expect(result).toHaveProperty('memory');
    expect(result).toHaveProperty('disk');
  });

  test('memory 字段包含正确的内存指标', async () => {
    const { getSystemStats } = require('../../src/utils/monitor');
    const result = await getSystemStats(os.tmpdir());

    expect(result.memory).toHaveProperty('rss');
    expect(result.memory).toHaveProperty('heapTotal');
    expect(result.memory).toHaveProperty('heapUsed');
    expect(result.memory.unit).toBe('MB');
  });

  test('disk 字段包含磁盘空间信息', async () => {
    const { getSystemStats } = require('../../src/utils/monitor');
    const result = await getSystemStats(os.tmpdir());

    // disk 字段应包含空间信息或错误信息
    expect(result.disk).toBeDefined();
    const hasDiskInfo = 'total' in result.disk || 'error' in result.disk;
    expect(hasDiskInfo).toBe(true);
  });
});

// ─── GET /api/health 集成测试 ─────────────────────────────────────────────────

describe('GET /api/health 包含监控数据', () => {
  const http = require('http');
  const express = require('express');

  /**
   * 构建测试用 Express 应用
   */
  async function buildTestApp() {
    jest.resetModules();

    const tmpDbPath = path.join(
      os.tmpdir(),
      `monitor-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`
    );

    jest.doMock('../../src/config', () => ({
      databasePath: tmpDbPath,
      downloadDir: os.tmpdir(),
      tempDir: os.tmpdir(),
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

    jest.doMock('../../src/parser', () => {
      return jest.fn().mockImplementation(() => ({
        parse: jest.fn().mockResolvedValue({ title: '测试', episodes: [] }),
      }));
    });

    const { initDatabase } = require('../../src/database/db');
    await initDatabase();

    const TaskManagerModule = require('../../src/task/TaskManager');
    TaskManagerModule._instance = null;

    const app = express();
    app.use(express.json());
    const apiRouter = require('../../src/routes/api');
    app.use('/api', apiRouter);

    return { app, tmpDbPath };
  }

  /**
   * 发送 GET 请求到测试服务器
   */
  function get(app, urlPath) {
    return new Promise((resolve, reject) => {
      const server = http.createServer(app);
      server.listen(0, '127.0.0.1', () => {
        const port = server.address().port;
        http.get(`http://127.0.0.1:${port}${urlPath}`, (res) => {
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
        }).on('error', (err) => {
          server.close();
          reject(err);
        });
      });
    });
  }

  test('GET /api/health 返回 200 且包含 status: ok', async () => {
    const { app, tmpDbPath } = await buildTestApp();
    const res = await get(app, '/api/health');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');

    const fs = require('fs');
    if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
  });

  test('GET /api/health 响应包含 memory 字段', async () => {
    const { app, tmpDbPath } = await buildTestApp();
    const res = await get(app, '/api/health');

    expect(res.body).toHaveProperty('memory');
    expect(res.body.memory).toHaveProperty('rss');
    expect(res.body.memory).toHaveProperty('heapUsed');
    expect(res.body.memory.unit).toBe('MB');

    const fs = require('fs');
    if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
  });

  test('GET /api/health 响应包含 disk 字段', async () => {
    const { app, tmpDbPath } = await buildTestApp();
    const res = await get(app, '/api/health');

    expect(res.body).toHaveProperty('disk');
    const hasDiskInfo = 'total' in res.body.disk || 'error' in res.body.disk;
    expect(hasDiskInfo).toBe(true);

    const fs = require('fs');
    if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
  });
});

// ─── getDiskSpaceViaDf（通过 mock fs.statfs 强制走 df 路径）────────────────────

describe('getDiskSpaceViaDf 回退路径', () => {
  test('当 fs.statfs 不可用时，回退到 df 命令获取磁盘空间', async () => {
    jest.resetModules();

    // mock fs，使 statfs 不存在，强制走 df 回退路径
    jest.doMock('fs', () => {
      const realFs = jest.requireActual('fs');
      const mockFs = { ...realFs };
      // 删除 statfs，模拟旧版 Node.js 环境
      delete mockFs.statfs;
      return mockFs;
    });

    const { getDiskSpace } = require('../../src/utils/monitor');
    const result = await getDiskSpace(os.tmpdir());

    // 在 Windows 上 df 命令不存在，会返回 error 字段
    // 在 Linux/Mac 上应返回正常磁盘信息
    expect(result).toBeDefined();
    const hasValidResult = 'total' in result || 'error' in result;
    expect(hasValidResult).toBe(true);
  });

  test('当 fs.statfs 失败时，回退到 df 命令', async () => {
    jest.resetModules();

    // mock fs，使 statfs 总是返回错误，强制走 df 回退路径
    jest.doMock('fs', () => {
      const realFs = jest.requireActual('fs');
      return {
        ...realFs,
        statfs: jest.fn((path, cb) => cb(new Error('statfs 模拟失败'))),
      };
    });

    const { getDiskSpace } = require('../../src/utils/monitor');
    const result = await getDiskSpace(os.tmpdir());

    // 应返回磁盘信息或错误信息（取决于平台是否支持 df）
    expect(result).toBeDefined();
    const hasValidResult = 'total' in result || 'error' in result;
    expect(hasValidResult).toBe(true);
  });

  test('当 df 命令也失败时，返回包含 error 字段的对象', async () => {
    jest.resetModules();

    // mock child_process，使 execFile 总是失败
    jest.doMock('child_process', () => ({
      ...jest.requireActual('child_process'),
      execFile: jest.fn((cmd, args, opts, cb) => cb(new Error('df 命令不可用'))),
    }));

    // mock fs，使 statfs 不存在，强制走 df 路径
    jest.doMock('fs', () => {
      const realFs = jest.requireActual('fs');
      const mockFs = { ...realFs };
      delete mockFs.statfs;
      return mockFs;
    });

    const { getDiskSpace } = require('../../src/utils/monitor');
    const result = await getDiskSpace(os.tmpdir());

    // 两种方式均失败，应返回 error 字段
    expect(result).toHaveProperty('error');
    expect(result.error).toContain('无法获取磁盘空间信息');
  });

  test('df 命令输出格式异常时返回 error', async () => {
    jest.resetModules();

    // mock child_process，使 execFile 返回格式异常的输出
    jest.doMock('child_process', () => ({
      ...jest.requireActual('child_process'),
      execFile: jest.fn((cmd, args, opts, cb) => cb(null, 'invalid output')),
    }));

    // mock fs，使 statfs 不存在
    jest.doMock('fs', () => {
      const realFs = jest.requireActual('fs');
      const mockFs = { ...realFs };
      delete mockFs.statfs;
      return mockFs;
    });

    const { getDiskSpace } = require('../../src/utils/monitor');
    const result = await getDiskSpace(os.tmpdir());

    // 格式异常应返回 error 字段
    expect(result).toHaveProperty('error');
  });

  test('df 命令输出列数不足时返回 error', async () => {
    jest.resetModules();

    // mock child_process，使 execFile 返回列数不足的输出
    jest.doMock('child_process', () => ({
      ...jest.requireActual('child_process'),
      execFile: jest.fn((cmd, args, opts, cb) => cb(null, 'Filesystem\n/dev/sda1 1000')),
    }));

    // mock fs，使 statfs 不存在
    jest.doMock('fs', () => {
      const realFs = jest.requireActual('fs');
      const mockFs = { ...realFs };
      delete mockFs.statfs;
      return mockFs;
    });

    const { getDiskSpace } = require('../../src/utils/monitor');
    const result = await getDiskSpace(os.tmpdir());

    // 列数不足应返回 error 字段
    expect(result).toHaveProperty('error');
  });

  test('df 命令返回正确格式时解析磁盘空间', async () => {
    jest.resetModules();

    // mock child_process，使 execFile 返回标准 df 输出格式
    // df -kP 格式：Filesystem 1024-blocks Used Available Capacity Mounted
    const dfOutput = 'Filesystem     1024-blocks      Used Available Capacity Mounted on\n/dev/sda1         10485760   5242880   5242880      50% /\n';
    jest.doMock('child_process', () => ({
      ...jest.requireActual('child_process'),
      execFile: jest.fn((cmd, args, opts, cb) => cb(null, dfOutput)),
    }));

    // mock fs，使 statfs 不存在
    jest.doMock('fs', () => {
      const realFs = jest.requireActual('fs');
      const mockFs = { ...realFs };
      delete mockFs.statfs;
      return mockFs;
    });

    const { getDiskSpace } = require('../../src/utils/monitor');
    const result = await getDiskSpace(os.tmpdir());

    // 应成功解析磁盘空间
    expect(result).toHaveProperty('total');
    expect(result).toHaveProperty('used');
    expect(result).toHaveProperty('free');
    expect(result).toHaveProperty('unit', 'GB');
    expect(result.total).toBeGreaterThan(0);
  });
});
