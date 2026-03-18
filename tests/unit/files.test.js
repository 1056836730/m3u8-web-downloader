'use strict';
const os = require('os');
const path = require('path');
const fs = require('fs');
const express = require('express');
const http = require('http');
const VALID_TASK_UUID = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';
const NONEXISTENT_UUID = '00000000-0000-4000-a000-000000000001';

function buildTestApp(taskOverride) {
  if (!taskOverride) taskOverride = {};
  jest.resetModules();
  const defaultTask = Object.assign(
    { id: VALID_TASK_UUID, status: 'completed', output_path: null },
    taskOverride
  );
  jest.doMock('../../src/task/TaskManager', function() {
    return {
      getInstance: jest.fn().mockReturnValue({
        getTask: jest.fn().mockResolvedValue(defaultTask),
      }),
    };
  });
  // Mock config 使 downloadDir 指向临时目录，通过路径遍历防护检查
  jest.doMock('../../src/config', function() {
    return { downloadDir: os.tmpdir() };
  });
  const app = express();
  app.use('/api', require('../../src/routes/files'));
  return app;
}

function makeRequest(app, urlPath, headers) {
  if (!headers) headers = {};
  return new Promise(function(resolve, reject) {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', function() {
      const port = server.address().port;
      const req = http.request(
        { hostname: '127.0.0.1', port: port, path: urlPath, method: 'GET', headers: headers },
        function(res) {
          const chunks = [];
          res.on('data', function(c) { chunks.push(c); });
          res.on('end', function() {
            server.close();
            const buf = Buffer.concat(chunks);
            let json = null;
            try { json = JSON.parse(buf.toString()); } catch (e) { /* ignore */ }
            resolve({ status: res.statusCode, headers: res.headers, body: buf, json: json });
          });
        }
      );
      req.on('error', function(e) { server.close(); reject(e); });
      req.end();
    });
  });
}

function createTempFile(filename, size) {
  if (!size) size = 1024;
  const filePath = path.join(os.tmpdir(), filename);
  const content = Buffer.alloc(size, 0x42);
  fs.writeFileSync(filePath, content);
  return { filePath: filePath, content: content };
}

describe('GET /api/videos/:taskId', function() {
  var tempFilePath;
  afterEach(function() {
    if (tempFilePath && fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath);
    jest.restoreAllMocks();
  });

  test('任务不存在时返回 404', async function() {
    jest.resetModules();
    jest.doMock('../../src/task/TaskManager', function() {
      return { getInstance: jest.fn().mockReturnValue({ getTask: jest.fn().mockResolvedValue(null) }) };
    });
    const app = express();
    app.use('/api', require('../../src/routes/files'));
    const res = await makeRequest(app, '/api/videos/' + NONEXISTENT_UUID);
    expect(res.status).toBe(404);
    expect(res.json.success).toBe(false);
  });

  test('任务未完成时返回 404', async function() {
    const app = buildTestApp({ status: 'downloading', output_path: '/some/path.mp4' });
    const res = await makeRequest(app, '/api/videos/' + VALID_TASK_UUID);
    expect(res.status).toBe(404);
    expect(res.json.success).toBe(false);
  });

  test('文件不存在时返回 404', async function() {
    const app = buildTestApp({ output_path: '/nonexistent/path/video.mp4' });
    const res = await makeRequest(app, '/api/videos/' + VALID_TASK_UUID);
    expect(res.status).toBe(404);
    expect(res.json.success).toBe(false);
  });

  test('无 Range 请求时返回 200 和完整文件内容', async function() {    const tmp = createTempFile('test-video-' + Date.now() + '.mp4', 512);
    tempFilePath = tmp.filePath;
    const app = buildTestApp({ output_path: tmp.filePath });
    const res = await makeRequest(app, '/api/videos/' + VALID_TASK_UUID);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/video\/mp4/);
    expect(res.headers['accept-ranges']).toBe('bytes');
    expect(parseInt(res.headers['content-length'])).toBe(tmp.content.length);
    expect(res.body).toEqual(tmp.content);
  });

  test('有效 Range 请求返回 206 和指定范围内容', async function() {
    const tmp = createTempFile('test-range-' + Date.now() + '.mp4', 1024);
    tempFilePath = tmp.filePath;
    const app = buildTestApp({ output_path: tmp.filePath });
    const res = await makeRequest(app, '/api/videos/' + VALID_TASK_UUID, { Range: 'bytes=0-99' });
    expect(res.status).toBe(206);
    expect(res.headers['content-range']).toBe('bytes 0-99/' + tmp.content.length);
    expect(parseInt(res.headers['content-length'])).toBe(100);
    expect(res.body.length).toBe(100);
    expect(res.body).toEqual(tmp.content.slice(0, 100));
  });

  test('Range 请求尾部范围返回正确内容', async function() {
    const tmp = createTempFile('test-range-tail-' + Date.now() + '.mp4', 1024);
    tempFilePath = tmp.filePath;
    const app = buildTestApp({ output_path: tmp.filePath });
    const res = await makeRequest(app, '/api/videos/' + VALID_TASK_UUID, { Range: 'bytes=900-' });
    expect(res.status).toBe(206);
    expect(res.body.length).toBe(124);
    expect(res.body).toEqual(tmp.content.slice(900));
  });

  test('非法 Range 请求返回 416', async function() {
    const tmp = createTempFile('test-416-' + Date.now() + '.mp4', 512);
    tempFilePath = tmp.filePath;
    const app = buildTestApp({ output_path: tmp.filePath });
    const res = await makeRequest(app, '/api/videos/' + VALID_TASK_UUID, { Range: 'bytes=9999-99999' });
    expect(res.status).toBe(416);
    expect(res.headers['content-range']).toBe('bytes */512');
  });

  test('Range 格式不以 bytes= 开头时返回 416', async function() {
    const tmp = createTempFile('test-range-invalid-' + Date.now() + '.mp4', 256);
    tempFilePath = tmp.filePath;
    const app = buildTestApp({ output_path: tmp.filePath });
    const res = await makeRequest(app, '/api/videos/' + VALID_TASK_UUID, { Range: 'invalid=0-99' });
    expect(res.status).toBe(416);
  });

  test('任务 output_path 为 null 时返回 404', async function() {
    const app = buildTestApp({ status: 'completed', output_path: null });
    const res = await makeRequest(app, '/api/videos/' + VALID_TASK_UUID);
    expect(res.status).toBe(404);
    expect(res.json.success).toBe(false);
  });
});

describe('GET /api/videos/:taskId/download', function() {
  var tempFilePath;
  afterEach(function() {
    if (tempFilePath && fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath);
    jest.restoreAllMocks();
  });

  test('任务不存在时返回 404', async function() {
    jest.resetModules();
    jest.doMock('../../src/task/TaskManager', function() {
      return { getInstance: jest.fn().mockReturnValue({ getTask: jest.fn().mockResolvedValue(null) }) };
    });
    const app = express();
    app.use('/api', require('../../src/routes/files'));
    const res = await makeRequest(app, '/api/videos/' + NONEXISTENT_UUID + '/download');
    expect(res.status).toBe(404);
    expect(res.json.success).toBe(false);
  });

  test('任务未完成时返回 404', async function() {
    const app = buildTestApp({ status: 'failed', output_path: '/some/path.mp4' });
    const res = await makeRequest(app, '/api/videos/' + VALID_TASK_UUID + '/download');
    expect(res.status).toBe(404);
    expect(res.json.success).toBe(false);
  });

  test('文件不存在时返回 404', async function() {
    const app = buildTestApp({ output_path: '/nonexistent/video.mp4' });
    const res = await makeRequest(app, '/api/videos/' + VALID_TASK_UUID + '/download');
    expect(res.status).toBe(404);
    expect(res.json.success).toBe(false);
  });

  test('成功下载时返回 200 和完整文件内容', async function() {
    const tmp = createTempFile('test-dl-' + Date.now() + '.mp4', 256);
    tempFilePath = tmp.filePath;
    const app = buildTestApp({ output_path: tmp.filePath });
    const res = await makeRequest(app, '/api/videos/' + VALID_TASK_UUID + '/download');
    expect(res.status).toBe(200);
    expect(res.body).toEqual(tmp.content);
  });

  test('响应头包含正确的 Content-Type', async function() {
    const tmp = createTempFile('test-ct-' + Date.now() + '.mp4', 128);
    tempFilePath = tmp.filePath;
    const app = buildTestApp({ output_path: tmp.filePath });
    const res = await makeRequest(app, '/api/videos/' + VALID_TASK_UUID + '/download');
    expect(res.headers['content-type']).toMatch(/video\/mp4/);
  });

  test('响应头包含 Content-Disposition: attachment', async function() {
    const filename = 'test-disposition-' + Date.now() + '.mp4';
    const tmp = createTempFile(filename, 128);
    tempFilePath = tmp.filePath;
    const app = buildTestApp({ output_path: tmp.filePath });
    const res = await makeRequest(app, '/api/videos/' + VALID_TASK_UUID + '/download');
    expect(res.headers['content-disposition']).toMatch(/attachment/);
  });

  test('Content-Disposition 包含正确的文件名', async function() {
    const filename = 'my-video-' + Date.now() + '.mp4';
    const tmp = createTempFile(filename, 128);
    tempFilePath = tmp.filePath;
    const app = buildTestApp({ output_path: tmp.filePath });
    const res = await makeRequest(app, '/api/videos/' + VALID_TASK_UUID + '/download');
    const disposition = res.headers['content-disposition'];
    expect(disposition).toContain(encodeURIComponent(filename));
  });

  test('Content-Length 与文件大小一致', async function() {
    const tmp = createTempFile('test-cl-' + Date.now() + '.mp4', 512);
    tempFilePath = tmp.filePath;
    const app = buildTestApp({ output_path: tmp.filePath });
    const res = await makeRequest(app, '/api/videos/' + VALID_TASK_UUID + '/download');
    expect(parseInt(res.headers['content-length'])).toBe(tmp.content.length);
  });
});
