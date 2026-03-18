'use strict';

/**
 * 文件服务路由模块
 * 提供已完成任务的视频流访问和文件下载功能
 *
 * 路由：
 *   GET /api/videos/:taskId          - 视频流（支持 Range 请求，用于在线播放）
 *   GET /api/videos/:taskId/download - 触发浏览器文件下载
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const router = express.Router();
const TaskManager = require('../task/TaskManager');
const { isValidTaskId } = require('../utils/validators');
const config = require('../config');

// ─── 工具函数 ─────────────────────────────────────────────────────────────────

/**
 * 解析 HTTP Range 请求头
 * 支持格式：bytes=start-end 或 bytes=start-
 * @param {string} rangeHeader - Range 请求头字符串
 * @param {number} fileSize    - 文件总大小（字节）
 * @returns {{ start: number, end: number } | null} 解析结果，无效时返回 null
 */
function parseRange(rangeHeader, fileSize) {
  if (!rangeHeader || !rangeHeader.startsWith('bytes=')) {
    return null;
  }

  // 提取 start 和 end 部分
  const rangeStr = rangeHeader.slice(6); // 去掉 "bytes="
  const [startStr, endStr] = rangeStr.split('-');

  const start = parseInt(startStr, 10);
  // end 未指定时默认为文件末尾
  const end = endStr ? parseInt(endStr, 10) : fileSize - 1;

  // 验证范围合法性
  if (isNaN(start) || isNaN(end) || start < 0 || end >= fileSize || start > end) {
    return null;
  }

  return { start, end };
}

/**
 * 查找并验证任务，确保任务存在且已完成，且对应文件存在
 * @param {string} taskId - 任务 ID
 * @returns {Promise<{ task: object, filePath: string, fileSize: number } | { error: string, status: number }>}
 */
async function resolveTaskFile(taskId) {
  const taskManager = TaskManager.getInstance();
  const task = await taskManager.getTask(taskId);

  // 任务不存在
  if (!task) {
    // 不在错误信息中回显 taskId，防止枚举攻击
    return { error: '任务不存在', status: 404 };
  }

  // 任务未完成
  if (task.status !== 'completed') {
    return { error: `任务尚未完成，当前状态: ${task.status}`, status: 404 };
  }

  // 输出路径未设置
  const filePath = task.output_path;
  if (!filePath) {
    return { error: '任务输出路径未设置', status: 404 };
  }

  // 文件不存在
  if (!fs.existsSync(filePath)) {
    // 不暴露完整文件路径，仅返回文件名，防止信息泄露
    return { error: `视频文件不存在: ${path.basename(filePath)}`, status: 404 };
  }

  // 路径遍历防护：确保文件路径在允许的下载目录内
  // 使用 path.resolve 规范化路径，防止 ../ 绕过
  // 注意：downloadDir 可能在运行时被用户修改（需求 11），因此同时检查：
  //   1. 当前生效的 config.downloadDir（新任务路径）
  //   2. 任务记录中 output_path 的父目录（旧任务路径，downloadDir 变更前创建）
  // 只要文件路径与 output_path 完全一致（精确匹配），即视为合法
  const resolvedFilePath = path.resolve(filePath);
  const resolvedDownloadDir = path.resolve(config.downloadDir);
  // 精确匹配：文件路径必须与任务记录的 output_path 完全一致（防止目录遍历）
  // 同时确保文件在某个下载目录下（防止 output_path 被篡改指向系统目录）
  const resolvedOutputPath = path.resolve(task.output_path);
  const isExactMatch = resolvedFilePath === resolvedOutputPath;
  const isInCurrentDownloadDir = resolvedFilePath.startsWith(resolvedDownloadDir + path.sep) ||
    resolvedFilePath === resolvedDownloadDir;
  // 文件路径必须与任务记录完全一致，且在某个合法下载目录下
  if (!isExactMatch || !isInCurrentDownloadDir) {
    // 尝试检查文件是否在任务 output_path 的父目录下（兼容 downloadDir 变更前的旧任务）
    const outputParentDir = path.resolve(path.dirname(task.output_path));
    const isInOutputParent = resolvedFilePath.startsWith(outputParentDir + path.sep) ||
      resolvedFilePath === outputParentDir;
    if (!isExactMatch || !isInOutputParent) {
      return { error: '文件路径不合法', status: 403 };
    }
  }

  // 获取文件大小
  const stat = fs.statSync(filePath);
  return { task, filePath, fileSize: stat.size };
}

// ─── 路由定义 ─────────────────────────────────────────────────────────────────

/**
 * GET /api/videos/:taskId
 * 视频流端点，支持 HTTP Range 请求（用于浏览器在线播放和拖拽定位）
 *
 * - 无 Range 请求头：返回完整文件（200 OK）
 * - 有 Range 请求头：返回指定范围（206 Partial Content）
 * - Range 不合法：返回 416 Range Not Satisfiable
 */
router.get('/videos/:taskId', async (req, res) => {
  const { taskId } = req.params;

  // 验证 taskId 格式（必须为 UUID），防止路径遍历攻击
  if (!isValidTaskId(taskId)) {
    return res.status(400).json({ success: false, error: '无效的任务 ID' });
  }

  // 解析并验证任务文件
  const result = await resolveTaskFile(taskId);
  if (result.error) {
    return res.status(result.status).json({ success: false, error: result.error });
  }

  const { filePath, fileSize } = result;
  const rangeHeader = req.headers['range'];

  // 设置通用响应头
  res.setHeader('Content-Type', 'video/mp4');
  res.setHeader('Accept-Ranges', 'bytes');

  if (rangeHeader) {
    // 处理 Range 请求（分段传输）
    const range = parseRange(rangeHeader, fileSize);

    if (!range) {
      // Range 不合法，返回 416
      res.setHeader('Content-Range', `bytes */${fileSize}`);
      return res.status(416).json({ success: false, error: '请求范围不合法' });
    }

    const { start, end } = range;
    const chunkSize = end - start + 1;

    // 设置分段响应头
    res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
    res.setHeader('Content-Length', chunkSize);
    res.status(206);

    // 创建指定范围的文件读取流
    const stream = fs.createReadStream(filePath, { start, end });
    stream.on('error', (err) => {
      console.error(`[FileService] 视频流读取失败 (${taskId}):`, err.message);
      // 流已开始，无法再设置状态码，直接销毁连接
      res.destroy();
    });
    stream.pipe(res);
  } else {
    // 无 Range 请求，返回完整文件
    res.setHeader('Content-Length', fileSize);
    res.status(200);

    const stream = fs.createReadStream(filePath);
    stream.on('error', (err) => {
      console.error(`[FileService] 视频流读取失败 (${taskId}):`, err.message);
      res.destroy();
    });
    stream.pipe(res);
  }
});

/**
 * GET /api/videos/:taskId/download
 * 文件下载端点，设置 Content-Disposition: attachment 触发浏览器下载
 */
router.get('/videos/:taskId/download', async (req, res) => {
  const { taskId } = req.params;

  // 验证 taskId 格式（必须为 UUID），防止路径遍历攻击
  if (!isValidTaskId(taskId)) {
    return res.status(400).json({ success: false, error: '无效的任务 ID' });
  }

  // 解析并验证任务文件
  const result = await resolveTaskFile(taskId);
  if (result.error) {
    return res.status(result.status).json({ success: false, error: result.error });
  }

  const { filePath, fileSize } = result;
  const filename = path.basename(filePath);

  // 对文件名进行 RFC 5987 编码，支持中文文件名
  const encodedFilename = encodeURIComponent(filename);

  // 设置下载响应头
  res.setHeader('Content-Type', 'video/mp4');
  res.setHeader('Content-Length', fileSize);
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${encodedFilename}"; filename*=UTF-8''${encodedFilename}`
  );

  // 创建文件读取流并传输
  const stream = fs.createReadStream(filePath);
  stream.on('error', (err) => {
    console.error(`[FileService] 文件下载读取失败 (${taskId}):`, err.message);
    res.destroy();
  });
  stream.pipe(res);
});

module.exports = router;
