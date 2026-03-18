'use strict';

/**
 * RESTful API 路由模块
 * 整合所有 API 端点：解析、任务管理、配置、健康检查
 */

const fs = require('fs');
const path = require('path');
const express = require('express');
const router = express.Router();
const Parser = require('../parser');
const TaskManager = require('../task/TaskManager');
const config = require('../config');
const { getConfig, setConfig, getLogs } = require('../database/db');
// 导入统一的输入验证工具，避免重复定义验证逻辑
const {
  isValidUrl,
  isValidM3u8Url,
  isValidTaskId,
  isValidConcurrent,
  isValidDownloadDir,
} = require('../utils/validators');
// 导入系统资源监控工具，用于健康检查端点
const { getSystemStats } = require('../utils/monitor');

/**
 * 统一任务操作处理器
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {string} operation - TaskManager 方法名
 */
async function handleTaskOperation(req, res, operation) {
  const { taskId } = req.params;

  // 验证 taskId 格式（非空字符串）
  if (!isValidTaskId(taskId)) {
    return res.status(400).json({ success: false, error: '无效的任务 ID' });
  }

  try {
    const taskManager = TaskManager.getInstance();
    await taskManager[operation](taskId);
    res.json({ success: true });
  } catch (err) {
    // 任务不存在 → 404，其他业务错误 → 400
    const status = err.message.includes('不存在') ? 404 : 400;
    res.status(status).json({ success: false, error: err.message });
  }
}

// ─── 健康检查 ─────────────────────────────────────────────────────────────────

/**
 * GET /api/health
 * 返回服务健康状态，包含内存使用情况和磁盘空间信息
 */
router.get('/health', async (req, res) => {
  try {
    // 获取系统资源监控数据（内存 + 磁盘）
    const stats = await getSystemStats(config.downloadDir);
    res.json({
      status: 'ok',
      memory: stats.memory,
      disk: stats.disk,
    });
  } catch (err) {
    // 监控数据获取失败时仍返回健康状态，避免影响健康检查
    // 安全说明：不暴露具体错误信息（可能包含内部路径），仅返回通用提示
    res.json({ status: 'ok', monitorError: '监控数据暂时不可用' });
  }
});

// ─── 页面解析 ─────────────────────────────────────────────────────────────────

/**
 * POST /api/parse
 * 解析目标页面，提取剧集列表
 * 请求体: { "url": "https://example.com/video.html" }
 */
router.post('/parse', async (req, res) => {
  const { url } = req.body || {};

  // 输入验证：URL 必须合法
  if (!isValidUrl(url)) {
    return res.status(400).json({
      success: false,
      error: '无效的 URL 格式',
    });
  }

  try {
    const parser = new Parser();
    const result = await parser.parse(url);

    // 解析成功，即使剧集列表为空也返回 200
    const response = { success: true, data: result };
    if (result.episodes.length === 0) {
      response.message = '未找到任何剧集，请检查 URL 是否正确';
    }
    return res.json(response);
  } catch (err) {
    // 页面请求失败（网络错误、HTTP 错误等）→ 502
    return res.status(502).json({
      success: false,
      error: err.message,
    });
  }
});

// ─── 任务管理 ─────────────────────────────────────────────────────────────────

/**
 * POST /api/tasks
 * 提交下载任务
 * 请求体: { "title": "片名", "episodes": [{ "name": "第01集", "url": "..." }] }
 */
router.post('/tasks', async (req, res) => {
  const { title, episodes, groupId } = req.body || {};

  // 输入验证：episodes 必须为非空数组
  if (!Array.isArray(episodes) || episodes.length === 0) {
    return res.status(400).json({
      success: false,
      error: '请至少选择一个剧集',
    });
  }

  // 验证每个剧集的 name 和 url
  for (const ep of episodes) {
    if (!ep || typeof ep.name !== 'string' || !ep.name.trim()) {
      return res.status(400).json({
        success: false,
        error: '剧集名称不能为空',
      });
    }
    if (!isValidM3u8Url(ep.url)) {
      return res.status(400).json({
        success: false,
        error: `剧集 "${ep.name}" 的 URL 不是有效的 m3u8 链接`,
      });
    }
  }

  try {
    const taskManager = TaskManager.getInstance();
    const taskIds = [];

    for (const episode of episodes) {
      const taskId = await taskManager.createTask(
        title || '',
        episode.name,
        episode.url,
        groupId || ''
      );
      taskIds.push(taskId);
    }

    return res.json({ success: true, taskIds });
  } catch (err) {
    // 安全说明：不暴露内部错误详情，防止泄露文件路径或数据库信息
    return res.status(500).json({ success: false, error: '创建任务失败，请稍后重试' });
  }
});

/**
 * GET /api/tasks
 * 获取所有任务列表（按创建时间倒序）
 */
router.get('/tasks', async (req, res) => {
  try {
    const taskManager = TaskManager.getInstance();
    const tasks = await taskManager.getTasks();
    return res.json({ success: true, tasks });
  } catch (err) {
    // 安全说明：不暴露内部错误详情，防止泄露数据库信息
    return res.status(500).json({ success: false, error: '获取任务列表失败，请稍后重试' });
  }
});

// ─── 任务操作端点 ─────────────────────────────────────────────────────────────

/**
 * POST /api/tasks/:taskId/pause
 * 暂停指定任务（仅限 downloading 状态）
 */
router.post('/tasks/:taskId/pause', (req, res) =>
  handleTaskOperation(req, res, 'pauseTask')
);

/**
 * POST /api/tasks/:taskId/resume
 * 恢复指定任务（仅限 paused 状态）
 */
router.post('/tasks/:taskId/resume', (req, res) =>
  handleTaskOperation(req, res, 'resumeTask')
);

/**
 * POST /api/tasks/:taskId/cancel
 * 取消指定任务（downloading/paused/pending 状态可取消）
 */
router.post('/tasks/:taskId/cancel', (req, res) =>
  handleTaskOperation(req, res, 'cancelTask')
);

/**
 * POST /api/tasks/:taskId/retry
 * 重试指定任务（仅限 failed/cancelled 状态）
 */
router.post('/tasks/:taskId/retry', (req, res) =>
  handleTaskOperation(req, res, 'retryTask')
);

/**
 * DELETE /api/tasks/:taskId
 * 删除指定任务。
 * Query: deleteFile=true（默认）同时删除 MP4 文件；deleteFile=false 仅删除任务记录。
 */
router.delete('/tasks/:taskId', async (req, res) => {
  const { taskId } = req.params;
  if (!isValidTaskId(taskId)) {
    return res.status(400).json({ success: false, error: '无效的任务 ID' });
  }
  // deleteFile 默认 true，前端传 'false' 时保留文件
  const deleteFile = req.query.deleteFile !== 'false';
  try {
    const taskManager = TaskManager.getInstance();
    await taskManager.deleteTask(taskId, { deleteFile });
    res.json({ success: true });
  } catch (err) {
    const status = err.message.includes('不存在') ? 404 : 400;
    res.status(status).json({ success: false, error: err.message });
  }
});

// ─── 任务日志 ─────────────────────────────────────────────────────────────────

/**
 * GET /api/tasks/:taskId/logs
 * 获取指定任务的完整日志内容
 */
router.get('/tasks/:taskId/logs', async (req, res) => {
  const { taskId } = req.params;

  // 验证 taskId 格式（必须为 UUID），防止路径遍历和注入攻击
  if (!isValidTaskId(taskId)) {
    return res.status(400).json({ success: false, error: '无效的任务 ID' });
  }

  try {
    const taskManager = TaskManager.getInstance();
    // 先确认任务存在
    const task = await taskManager.getTask(taskId);
    if (!task) {
      return res.status(404).json({ success: false, error: '任务不存在' });
    }

    // 使用顶部已导入的 getLogs，避免动态 require 导致测试环境中模块实例不一致
    const logs = getLogs(taskId);
    return res.json({ success: true, logs });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ─── 配置管理 ─────────────────────────────────────────────────────────────────

/**
 * GET /api/config
 * 获取当前配置
 */
router.get('/config', (req, res) => {
  try {
    let maxConcurrent, downloadDir, parserMaxRetries, parserRetryDelay, parserTimeout;
    try {
      const dbMax = getConfig('maxConcurrent');
      maxConcurrent = dbMax !== null ? parseInt(dbMax) : config.maxConcurrent;
      const dbDir = getConfig('downloadDir');
      downloadDir = dbDir !== null ? dbDir : config.downloadDir;
      const dbRetries = getConfig('parserMaxRetries');
      parserMaxRetries = dbRetries !== null ? parseInt(dbRetries) : config.parserMaxRetries;
      const dbDelay = getConfig('parserRetryDelay');
      parserRetryDelay = dbDelay !== null ? parseInt(dbDelay) : config.parserRetryDelay;
      const dbTimeout = getConfig('parserTimeout');
      parserTimeout = dbTimeout !== null ? parseInt(dbTimeout) : config.parserTimeout;
    } catch {
      maxConcurrent = config.maxConcurrent;
      downloadDir = config.downloadDir;
      parserMaxRetries = config.parserMaxRetries;
      parserRetryDelay = config.parserRetryDelay;
      parserTimeout = config.parserTimeout;
    }

    return res.json({
      success: true,
      config: { maxConcurrent, downloadDir, parserMaxRetries, parserRetryDelay, parserTimeout },
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * PUT /api/config
 * 更新配置
 * 请求体: { "maxConcurrent": 5, "downloadDir": "/downloads" }
 * 验证：并发数必须在 1-10 之间；下载路径不能为空字符串或非字符串类型
 */
router.put('/config', async (req, res) => {
  const { maxConcurrent, downloadDir, parserMaxRetries, parserRetryDelay, parserTimeout } = req.body || {};

  // 验证并发数：必须为 1-10 之间的整数
  if (maxConcurrent !== undefined) {
    if (!isValidConcurrent(maxConcurrent)) {
      return res.status(400).json({
        success: false,
        error: '并发数必须在 1-10 之间',
      });
    }

    try {
      const val = parseInt(maxConcurrent, 10);
      // 持久化到数据库
      setConfig('maxConcurrent', String(val));
      // 动态应用到任务管理器
      const taskManager = TaskManager.getInstance();
      await taskManager.updateMaxConcurrent(val);
    } catch (err) {
      // 安全说明：不暴露内部错误详情，防止泄露数据库或系统信息
      return res.status(500).json({ success: false, error: '更新并发数失败，请稍后重试' });
    }
  }

  // 验证下载路径：必须为非空字符串且不含路径遍历（需求 11.5）
  if (downloadDir !== undefined) {
    if (!isValidDownloadDir(downloadDir)) {
      return res.status(400).json({
        success: false,
        error: '下载路径不能为空',
      });
    }

    // 若路径不存在，尝试创建目录（需求 11.4）
    try {
      fs.mkdirSync(downloadDir, { recursive: true });
    } catch (mkdirErr) {
      // 目录创建失败，返回 500，保持原 downloadDir 不变
      // 仅暴露错误码（如 EACCES、ENOTDIR），不暴露系统堆栈信息
      const reason = mkdirErr.code || '权限不足';
      return res.status(500).json({
        success: false,
        error: `无法创建目录 ${downloadDir}: ${reason}`,
      });
    }

    // 目录创建成功，持久化到数据库并更新内存配置
    try {
      setConfig('downloadDir', downloadDir);
      config.downloadDir = downloadDir;
    } catch (err) {
      // 安全说明：不暴露内部错误详情，防止泄露数据库路径等系统信息
      return res.status(500).json({ success: false, error: '保存配置失败，请稍后重试' });
    }
  }

  // 解析器重试次数（1-10）
  if (parserMaxRetries !== undefined) {
    const val = parseInt(parserMaxRetries, 10);
    if (!isNaN(val) && val >= 1 && val <= 10) {
      setConfig('parserMaxRetries', String(val));
      config.parserMaxRetries = val;
    }
  }

  // 解析器重试间隔（500-30000 毫秒）
  if (parserRetryDelay !== undefined) {
    const val = parseInt(parserRetryDelay, 10);
    if (!isNaN(val) && val >= 500 && val <= 30000) {
      setConfig('parserRetryDelay', String(val));
      config.parserRetryDelay = val;
    }
  }

  // 解析器超时（3000-120000 毫秒）
  if (parserTimeout !== undefined) {
    const val = parseInt(parserTimeout, 10);
    if (!isNaN(val) && val >= 3000 && val <= 120000) {
      setConfig('parserTimeout', String(val));
      config.parserTimeout = val;
    }
  }

  return res.json({ success: true });
});

// ─── 文件存在检查 ─────────────────────────────────────────────────────────────

/**
 * POST /api/check-file-exists
 * 检查文件名列表中哪些文件已存在于下载目录（根目录及一级子目录）
 * 请求体: { "filenames": ["file1.mp4", "file2.mp4"] }
 */
router.post('/check-file-exists', (req, res) => {
  const { filenames } = req.body;
  if (!Array.isArray(filenames) || filenames.length === 0) {
    return res.status(400).json({ success: false, error: '文件名列表不能为空' });
  }

  try {
    const existing = filenames.filter(name => {
      // 检查 downloadDir 根目录
      if (fs.existsSync(path.join(config.downloadDir, name))) return true;
      // 检查一级子目录（title 子文件夹）
      try {
        const subdirs = fs.readdirSync(config.downloadDir, { withFileTypes: true })
          .filter(d => d.isDirectory())
          .map(d => d.name);
        return subdirs.some(sub =>
          fs.existsSync(path.join(config.downloadDir, sub, name))
        );
      } catch { return false; }
    });
    res.json({ success: true, existingFiles: existing });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── 全局错误处理中间件 ───────────────────────────────────────────────────────

/**
 * 捕获路由中未处理的错误，统一返回格式
 * 区分 400（客户端错误）、404（资源不存在）和 500（服务器错误）
 * 生产环境不暴露内部错误详情，防止信息泄露
 * @param {Error} err
 * @param {import('express').Request} _req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} _next
 */
// eslint-disable-next-line no-unused-vars
router.use((err, _req, res, _next) => {
  // 根据错误类型确定 HTTP 状态码
  let status = 500;
  if (err.status) {
    status = err.status;
  } else if (err.message && err.message.includes('不存在')) {
    status = 404;
  } else if (err.type === 'entity.parse.failed' || err.status === 400) {
    status = 400;
  }

  // 生产环境对 5xx 错误隐藏内部错误详情，防止泄露堆栈和系统信息
  const isProd = config.nodeEnv === 'production';
  const isServerError = status >= 500;
  const errorMessage = (isProd && isServerError)
    ? '服务器内部错误'
    : (err.message || '服务器内部错误');

  res.status(status).json({
    success: false,
    error: errorMessage,
  });
});

module.exports = router;
