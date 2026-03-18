/**
 * 属性测试：文件服务模块
 * Feature: m3u8-web-downloader
 *
 * 属性 18：文件服务 HTTP 访问完整性 (需求 8.1, 8.3)
 *   18a：Range 请求解析正确性
 *   18b：无效 Range 请求返回 null（通过 HTTP 416 验证）
 *   18c：Range 响应内容正确性
 *   18d：完整文件响应正确性
 *   18e：Range 请求的 Content-Range 头格式正确性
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

// 合法的 UUID v4，用于绕过 isValidTaskId 校验
const TEST_TASK_ID = '12345678-1234-4234-8234-123456789abc';

/**
 * 构建隔离的 Express 应用，挂载文件服务路由
 * @param {string} filePath - 临时文件路径（已完成任务的输出路径）
 */
function buildTestApp(filePath) {
  jest.resetModules();

  // Mock config，将 downloadDir 设为 os.tmpdir()，确保路径安全检查通过
  jest.doMock('../../src/config', () => ({
    downloadDir: os.tmpdir(),
    tempDir: os.tmpdir(),
    ffmpegPath: '/usr/bin/ffmpeg',
    maxConcurrent: 3,
  }));

  // Mock TaskManager，返回状态为 completed 的任务（使用合法 UUID）
  jest.doMock('../../src/task/TaskManager', () => {
    return {
      getInstance: jest.fn().mockReturnValue({
        getTask: jest.fn().mockResolvedValue({
          id: TEST_TASK_ID,
          status: 'completed',
          output_path: filePath,
        }),
      }),
    };
  });

  const app = express();
  const filesRouter = require('../../src/routes/files');
  app.use('/api', filesRouter);
  return app;
}

/**
 * 发送 HTTP 请求，返回状态码、响应头和响应体（Buffer）
 * @param {object} app - Express 应用
 * @param {string} urlPath - 请求路径
 * @param {object} headers - 额外请求头
 */
function makeRequest(app, urlPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      const options = {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method: 'GET',
        headers,
      };

      const req = http.request(options, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          server.close();
          const buffer = Buffer.concat(chunks);
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: buffer,
          });
        });
      });

      req.on('error', (err) => {
        server.close();
        reject(err);
      });

      req.end();
    });
  });
}

/**
 * 创建临时测试文件，内容填充固定字节 0x42
 * @param {number} size - 文件大小（字节）
 * @returns {{ filePath: string, content: Buffer }}
 */
function createTempFile(size) {
  const filePath = path.join(os.tmpdir(), `prop-test-${Date.now()}-${Math.random().toString(36).slice(2)}.mp4`);
  const content = Buffer.alloc(size, 0x42); // 填充字节 0x42 ('B')
  fs.writeFileSync(filePath, content);
  return { filePath, content };
}

// ---------------------------------------------------------------------------
// 任意值生成器（Arbitraries）
// ---------------------------------------------------------------------------

/**
 * 合法的文件大小：100 ~ 10000 字节
 * 避免文件过大导致测试过慢
 */
const validFileSize = fc.integer({ min: 100, max: 10000 });

/**
 * 给定文件大小，生成合法的 Range 请求（start 和 end 在文件范围内）
 * @param {number} fileSize - 文件大小
 */
function validRangeRequest(fileSize) {
  return fc.integer({ min: 0, max: fileSize - 1 }).chain((start) =>
    fc.integer({ min: start, max: fileSize - 1 }).map((end) => ({
      start,
      end,
      header: `bytes=${start}-${end}`,
    }))
  );
}

/**
 * 生成无效的 Range 请求头字符串
 * 包含：超出范围、start > end、格式错误等情况
 * @param {number} fileSize - 文件大小
 */
function invalidRangeRequest(fileSize) {
  return fc.oneof(
    // start >= fileSize（超出文件末尾）
    fc.integer({ min: fileSize, max: fileSize + 10000 }).map((start) =>
      `bytes=${start}-${start + 100}`
    ),
    // end >= fileSize（end 超出文件末尾）
    fc.integer({ min: 0, max: fileSize - 1 }).chain((start) =>
      fc.integer({ min: fileSize, max: fileSize + 10000 }).map((end) =>
        `bytes=${start}-${end}`
      )
    ),
    // start > end（范围倒置）
    fc.integer({ min: 1, max: fileSize - 1 }).chain((end) =>
      fc.integer({ min: end + 1, max: fileSize + 100 }).map((start) =>
        `bytes=${start}-${end}`
      )
    ),
    // 格式错误（非 bytes= 前缀）
    fc.constantFrom(
      'invalid',
      'range=0-100',
      'bytes=abc-def',
      'bytes=-',
      ''
    )
  );
}

// ---------------------------------------------------------------------------
// 属性 18a：Range 请求解析正确性
// **Validates: Requirements 8.1, 8.3**
// ---------------------------------------------------------------------------

describe('属性 18a：Range 请求解析正确性 (需求 8.1, 8.3)', () => {
  // 每次测试后清理临时文件
  const tempFiles = [];
  afterEach(() => {
    while (tempFiles.length > 0) {
      const f = tempFiles.pop();
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
  });

  test(
    'Feature: m3u8-web-downloader, Property 18a: 对任意合法 Range 请求，响应 start/end 满足约束条件',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validFileSize.chain((fileSize) =>
            validRangeRequest(fileSize).map((range) => ({ fileSize, range }))
          ),
          async ({ fileSize, range }) => {
            const { filePath } = createTempFile(fileSize);
            tempFiles.push(filePath);

            const app = buildTestApp(filePath);
            const res = await makeRequest(app, `/api/videos/${TEST_TASK_ID}`, {
              Range: range.header,
            });

            // 合法 Range 应返回 206
            if (res.status !== 206) return false;

            // 解析 Content-Range 头：bytes start-end/fileSize
            const contentRange = res.headers['content-range'];
            if (!contentRange) return false;

            const match = contentRange.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
            if (!match) return false;

            const respStart = parseInt(match[1], 10);
            const respEnd = parseInt(match[2], 10);
            const respTotal = parseInt(match[3], 10);

            // 验证约束条件
            const startValid = respStart >= 0;
            const endValid = respEnd < fileSize;
            const orderValid = respStart <= respEnd;
            const totalValid = respTotal === fileSize;
            const matchesRequest = respStart === range.start && respEnd === range.end;

            return startValid && endValid && orderValid && totalValid && matchesRequest;
          }
        ),
        { numRuns: 10 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 18a-2: 对任意合法 Range 请求，Content-Length 等于请求的字节数',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validFileSize.chain((fileSize) =>
            validRangeRequest(fileSize).map((range) => ({ fileSize, range }))
          ),
          async ({ fileSize, range }) => {
            const { filePath } = createTempFile(fileSize);
            tempFiles.push(filePath);

            const app = buildTestApp(filePath);
            const res = await makeRequest(app, `/api/videos/${TEST_TASK_ID}`, {
              Range: range.header,
            });

            if (res.status !== 206) return false;

            const contentLength = parseInt(res.headers['content-length'], 10);
            const expectedLength = range.end - range.start + 1;

            return contentLength === expectedLength;
          }
        ),
        { numRuns: 10 }
      );
    }
  );
});

// ---------------------------------------------------------------------------
// 属性 18b：无效 Range 请求返回 416
// **Validates: Requirements 8.3**
// ---------------------------------------------------------------------------

describe('属性 18b：无效 Range 请求返回 416 (需求 8.3)', () => {
  const tempFiles = [];
  afterEach(() => {
    while (tempFiles.length > 0) {
      const f = tempFiles.pop();
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
  });

  test(
    'Feature: m3u8-web-downloader, Property 18b: 对任意无效 Range 请求，HTTP 响应状态码为 416',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validFileSize.chain((fileSize) =>
            invalidRangeRequest(fileSize).map((header) => ({ fileSize, header }))
          ),
          async ({ fileSize, header }) => {
            // 跳过空字符串（无 Range 头时返回 200，不是 416）
            if (header === '') return true;

            const { filePath } = createTempFile(fileSize);
            tempFiles.push(filePath);

            const app = buildTestApp(filePath);
            const res = await makeRequest(app, `/api/videos/${TEST_TASK_ID}`, {
              Range: header,
            });

            // 无效 Range 应返回 416
            return res.status === 416;
          }
        ),
        { numRuns: 10 }
      );
    }
  );
});

// ---------------------------------------------------------------------------
// 属性 18c：Range 响应内容正确性
// **Validates: Requirements 8.1, 8.3**
// ---------------------------------------------------------------------------

describe('属性 18c：Range 响应内容正确性 (需求 8.1, 8.3)', () => {
  const tempFiles = [];
  afterEach(() => {
    while (tempFiles.length > 0) {
      const f = tempFiles.pop();
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
  });

  test(
    'Feature: m3u8-web-downloader, Property 18c: 对任意合法 Range 请求，响应体内容与文件对应范围完全一致',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validFileSize.chain((fileSize) =>
            validRangeRequest(fileSize).map((range) => ({ fileSize, range }))
          ),
          async ({ fileSize, range }) => {
            const { filePath, content } = createTempFile(fileSize);
            tempFiles.push(filePath);

            const app = buildTestApp(filePath);
            const res = await makeRequest(app, `/api/videos/${TEST_TASK_ID}`, {
              Range: range.header,
            });

            if (res.status !== 206) return false;

            // 验证响应体与文件对应范围完全一致
            const expectedSlice = content.subarray(range.start, range.end + 1);
            return res.body.equals(expectedSlice);
          }
        ),
        { numRuns: 10 }
      );
    }
  );
});

// ---------------------------------------------------------------------------
// 属性 18d：完整文件响应正确性
// **Validates: Requirements 8.1**
// ---------------------------------------------------------------------------

describe('属性 18d：完整文件响应正确性 (需求 8.1)', () => {
  const tempFiles = [];
  afterEach(() => {
    while (tempFiles.length > 0) {
      const f = tempFiles.pop();
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
  });

  test(
    'Feature: m3u8-web-downloader, Property 18d: 对任意大小的文件（无 Range 请求），响应状态码为 200，响应头和内容正确',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validFileSize,
          async (fileSize) => {
            const { filePath, content } = createTempFile(fileSize);
            tempFiles.push(filePath);

            const app = buildTestApp(filePath);
            const res = await makeRequest(app, `/api/videos/${TEST_TASK_ID}`);

            // 验证状态码为 200
            if (res.status !== 200) return false;

            // 验证 Content-Type 为 video/mp4
            if (!res.headers['content-type'] || !res.headers['content-type'].includes('video/mp4')) return false;

            // 验证 Accept-Ranges 为 bytes
            if (res.headers['accept-ranges'] !== 'bytes') return false;

            // 验证 Content-Length 等于文件大小
            const contentLength = parseInt(res.headers['content-length'], 10);
            if (contentLength !== fileSize) return false;

            // 验证响应体与文件内容完全一致
            return res.body.equals(content);
          }
        ),
        { numRuns: 10 }
      );
    }
  );
});

// ---------------------------------------------------------------------------
// 属性 18e：Range 请求的 Content-Range 头格式正确性
// **Validates: Requirements 8.3**
// ---------------------------------------------------------------------------

describe('属性 18e：Content-Range 头格式正确性 (需求 8.3)', () => {
  const tempFiles = [];
  afterEach(() => {
    while (tempFiles.length > 0) {
      const f = tempFiles.pop();
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
  });

  test(
    'Feature: m3u8-web-downloader, Property 18e: 对任意合法 Range 请求，Content-Range 头格式为 bytes {start}-{end}/{fileSize}',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validFileSize.chain((fileSize) =>
            validRangeRequest(fileSize).map((range) => ({ fileSize, range }))
          ),
          async ({ fileSize, range }) => {
            const { filePath } = createTempFile(fileSize);
            tempFiles.push(filePath);

            const app = buildTestApp(filePath);
            const res = await makeRequest(app, `/api/videos/${TEST_TASK_ID}`, {
              Range: range.header,
            });

            if (res.status !== 206) return false;

            const contentRange = res.headers['content-range'];
            if (!contentRange) return false;

            // 验证格式：bytes {start}-{end}/{fileSize}
            const expectedContentRange = `bytes ${range.start}-${range.end}/${fileSize}`;
            return contentRange === expectedContentRange;
          }
        ),
        { numRuns: 10 }
      );
    }
  );
});
