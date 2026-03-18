'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const config = require('./config');
const { initDatabase, closeDatabase, getConfig } = require('./database/db');
const apiRouter = require('./routes/api');
const filesRouter = require('./routes/files');
const ProgressPusher = require('./websocket/ProgressPusher');
const TaskManager = require('./task/TaskManager');
const { createLogger } = require('./utils/logger');

const logger = createLogger('Server');

// 创建 Express 应用
const app = express();

// ─── 限流配置 ─────────────────────────────────────────────────────────────────

// 限流响应处理器：统一返回 JSON 格式的中文错误信息
const rateLimitHandler = (req, res) => {
  res.status(429).json({
    success: false,
    error: '请求过于频繁，请稍后再试',
  });
};

// 解析端点限流：每分钟最多 10 次（解析操作较重）
const parseLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  handler: rateLimitHandler,
});

// 通用 API 限流：每分钟最多 100 次
const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  handler: rateLimitHandler,
});

// ─── 中间件 ──────────────────────────────────────────────────────────────────

// HTTP 安全响应头：防止常见 Web 攻击
app.use((req, res, next) => {
  // 防止 MIME 类型嗅探攻击
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // 防止点击劫持（禁止在 iframe 中嵌入）
  res.setHeader('X-Frame-Options', 'DENY');
  // 启用浏览器内置 XSS 过滤器（旧版浏览器兼容）
  res.setHeader('X-XSS-Protection', '1; mode=block');
  // 控制 Referrer 信息，避免泄露内部路径
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  // 内容安全策略：限制资源加载来源，防止 XSS 和数据注入攻击
  // - default-src 'self'：默认只允许同源资源
  // - script-src 'self'：只允许同源脚本（禁止内联脚本和外部脚本）
  // - style-src 'self' 'unsafe-inline'：允许同源样式和内联样式（UI 需要）
  // - img-src 'self' data: blob:：允许同源图片、data URI 和 blob URL
  // - media-src 'self' blob:：允许同源媒体和 blob URL（视频播放需要）
  // - connect-src 'self' ws: wss:：允许同源 XHR/fetch 和 WebSocket 连接
  // - frame-ancestors 'none'：禁止被任何页面嵌入（与 X-Frame-Options 双重防护）
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; " +
    "script-src 'self'; " +
    "style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data: blob:; " +
    "media-src 'self' blob:; " +
    "connect-src 'self' ws: wss:; " +
    "frame-ancestors 'none'"
  );
  // 禁止浏览器缓存 API 响应（防止敏感数据被缓存）
  if (req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store');
  }
  next();
});

// CORS 配置：允许跨域请求
app.use(cors({
  origin: config.corsOrigin,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));

// 处理预检请求
app.options('*', cors());

// 解析 JSON 请求体，限制请求体大小为 1MB，防止请求体炸弹攻击（DoS）
app.use(express.json({ limit: '1mb' }));

// 静态文件服务（前端页面）
app.use(express.static(path.join(__dirname, '..', 'public')));

// ─── 路由 ────────────────────────────────────────────────────────────────────

// 对解析端点应用严格限流
app.use('/api/parse', parseLimiter);

// 对其他 API 端点应用通用限流（健康检查除外）
app.use('/api', (req, res, next) => {
  // 健康检查端点不限流，保证监控可用性
  if (req.path === '/health') return next();
  return apiLimiter(req, res, next);
});

// RESTful API 路由
app.use('/api', apiRouter);

// 文件服务路由（视频播放和下载）
app.use('/api', filesRouter);

// SPA 回退路由：所有非 API 请求返回 index.html，支持前端路由
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

// ─── 全局错误处理中间件 ──────────────────────────────────────────────────────

/**
 * 全局错误处理中间件
 * 统一处理所有路由抛出或传递的错误，按错误类型返回对应 HTTP 状态码
 * Express 要求错误处理中间件必须有 4 个参数（err, req, res, next）
 */
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  // 确定 HTTP 状态码：优先使用错误对象上的 status/statusCode，否则默认 500
  const status = err.status || err.statusCode || 500;

  // 记录错误日志（4xx 客户端错误用 warn，5xx 服务端错误用 error）
  if (status >= 500) {
    logger.error(`未处理的错误 ${req.method} ${req.path} →`, err.message, err.stack || '');
  } else {
    logger.warn(`客户端错误 ${req.method} ${req.path} → ${status}:`, err.message);
  }

  // 生产环境不暴露堆栈信息
  const isProd = config.nodeEnv === 'production';

  // 生产环境对 5xx 错误隐藏原始错误消息，防止泄露内部路径或系统信息
  const isServerError = status >= 500;
  const errorMessage = (isProd && isServerError)
    ? '服务器内部错误'
    : (err.message || '服务器内部错误');

  res.status(status).json({
    success: false,
    error: errorMessage,
    ...(isProd ? {} : { stack: err.stack }),
  });
});

// ─── 启动函数 ────────────────────────────────────────────────────────────────

/**
 * 启动 HTTP 服务器
 * 1. 初始化数据库
 * 2. 恢复中断任务
 * 3. 挂载 WebSocket 服务
 * 4. 监听端口
 */
async function start() {
  // 初始化数据库（失败时记录错误并退出进程）
  try {
    await initDatabase();
    logger.info('数据库初始化完成');
  } catch (err) {
    logger.error('数据库连接失败，应用无法启动:', err.message);
    logger.error('请检查数据库文件权限或磁盘空间，必要时删除损坏的数据库文件重新初始化');
    process.exit(1);
  }

  // 生产环境 CORS 安全检查：若 corsOrigin 为 '*'，记录安全警告
  if (config.nodeEnv === 'production' && config.corsOrigin === '*') {
    logger.warn(
      '安全警告：CORS_ORIGIN 当前设置为 "*"（允许所有来源），' +
      '生产环境建议通过 CORS_ORIGIN 环境变量设置为具体域名（如 https://your-domain.com）'
    );
  }

  // 从 config 表读取用户设置的下载目录，优先级高于环境变量（需求 11.8）
  // 优先级：数据库 config 表 > DOWNLOAD_DIR 环境变量 > 默认值 '/downloads'
  try {
    const savedDownloadDir = getConfig('downloadDir');
    if (savedDownloadDir) {
      config.downloadDir = savedDownloadDir;
      logger.info(`已从数据库加载下载目录: ${savedDownloadDir}`);
    } else {
      logger.info(`使用默认下载目录: ${config.downloadDir}`);
    }
  } catch (err) {
    // 读取配置失败时保留环境变量值，不影响启动流程
    logger.warn('读取数据库下载目录配置失败，使用环境变量值:', err.message);
  }

  // 初始化任务管理器（恢复中断任务）
  const taskManager = TaskManager.getInstance();
  await taskManager.initialize();
  logger.info('任务管理器初始化完成');

  // 创建 HTTP 服务器
  const server = http.createServer(app);

  // 挂载 WebSocket 进度推送服务
  const pusher = ProgressPusher.getInstance();
  pusher.attach(server);

  // 将进度推送器注入任务管理器
  taskManager.setProgressPusher(pusher);

  // 监听端口
  const port = config.port;
  server.listen(port, () => {
    logger.info(`服务已启动，监听端口 ${port}`);
    logger.info(`访问地址: http://localhost:${port}`);
  });

  // ─── 可选 HTTPS 服务器 ──────────────────────────────────────────────────────
  // 若证书文件存在则自动启动 HTTPS，否则仅运行 HTTP（向后兼容）

  /** @type {import('https').Server|null} HTTPS 服务器实例（可选） */
  let httpsServer = null;

  const certPath = config.sslCertPath;
  const keyPath = config.sslKeyPath;
  const httpsPort = config.httpsPort;

  if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
    try {
      // 读取证书文件
      const sslOptions = {
        cert: fs.readFileSync(certPath),
        key: fs.readFileSync(keyPath),
      };

      // 创建 HTTPS 服务器，复用同一个 Express app
      httpsServer = https.createServer(sslOptions, app);

      // 将 WebSocket 同时挂载到 HTTPS 服务器
      pusher.attach(httpsServer);

      httpsServer.listen(httpsPort, () => {
        logger.info(`HTTPS 服务已启动，监听端口 ${httpsPort}`);
        logger.info(`访问地址: https://localhost:${httpsPort}`);
      });
    } catch (err) {
      logger.warn(`读取 SSL 证书失败，跳过 HTTPS 启动: ${err.message}`);
    }
  } else {
    logger.info(`未检测到证书文件（${certPath}），仅启动 HTTP 服务`);
  }

  // ─── 优雅关闭 ──────────────────────────────────────────────────────────────

  /**
   * 处理进程退出信号，确保资源正确释放
   * 关闭顺序：
   *   1. 停止接受新 HTTP/HTTPS 连接
   *   2. 关闭 WebSocket 服务
   *   3. 取消活跃下载任务并标记为 recovering（下次启动自动恢复）
   *   4. 持久化并关闭数据库
   *   5. 退出进程
   * @param {string} signal - 信号名称
   */
  function gracefulShutdown(signal) {
    logger.info(`收到 ${signal} 信号，开始优雅关闭...`);

    // 超时强制退出（10 秒），防止关闭流程卡死
    const forceExitTimer = setTimeout(() => {
      logger.error('优雅关闭超时，强制退出');
      process.exit(1);
    }, 10000);
    forceExitTimer.unref();

    // 停止接受新 HTTP 连接
    server.close((httpErr) => {
      if (httpErr) {
        logger.error('关闭 HTTP 服务器时出错:', httpErr.message);
      } else {
        logger.info('HTTP 服务器已关闭');
      }
    });

    // 停止接受新 HTTPS 连接（如果已启动）
    if (httpsServer) {
      httpsServer.close((httpsErr) => {
        if (httpsErr) {
          logger.error('关闭 HTTPS 服务器时出错:', httpsErr.message);
        } else {
          logger.info('HTTPS 服务器已关闭');
        }
      });
    }

    // 关闭 WebSocket 服务
    pusher.close();

    // 异步完成剩余关闭步骤
    (async () => {
      try {
        // 取消活跃任务并标记为 recovering，下次启动时自动恢复
        await taskManager.shutdown();
        logger.info('任务管理器已关闭');
      } catch (err) {
        logger.error('关闭任务管理器时出错:', err.message);
      }

      try {
        // 持久化并关闭数据库
        closeDatabase();
      } catch (err) {
        logger.error('关闭数据库时出错:', err.message);
      }

      clearTimeout(forceExitTimer);
      logger.info('优雅关闭完成');
      process.exit(0);
    })();
  }

  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));

  return server;
}

// 直接运行时启动服务器
if (require.main === module) {
  start().catch((err) => {
    logger.error('启动失败:', err.message, err.stack);
    process.exit(1);
  });
}

module.exports = { app, start };
