module.exports = {
  // 服务器配置
  port: parseInt(process.env.PORT) || 5268,
  nodeEnv: process.env.NODE_ENV || 'development',

  // 任务配置
  maxConcurrent: parseInt(process.env.MAX_CONCURRENT) || 3,

  // 解析器配置（可通过 PUT /api/config 动态修改）
  parserMaxRetries: parseInt(process.env.PARSER_MAX_RETRIES) || 3,
  parserRetryDelay: parseInt(process.env.PARSER_RETRY_DELAY) || 1000,
  parserTimeout: parseInt(process.env.PARSER_TIMEOUT) || 20000,

  // 路径配置
  downloadDir: process.env.DOWNLOAD_DIR || '/downloads',
  tempDir: process.env.TEMP_DIR || '/downloads/.temp',
  databasePath: process.env.DATABASE_PATH || '/data/tasks.db',
  ffmpegPath: process.env.FFMPEG_PATH || '/app/bin/ffmpeg',

  // 日志配置
  logLevel: process.env.LOG_LEVEL || 'info',

  // FFmpeg 配置
  ffmpeg: {
    // 重连相关
    reconnectAttempts: 5,
    reconnectDelay: 10,          // 最大重连延迟（秒），适当增大提升稳定性
    httpPersistent: true,

    // 超时配置（单位：微秒）
    timeout: 30000000,           // 连接超时：30 秒
    rwTimeout: 30000000,         // 读写超时：30 秒

    // 日志级别：error 减少噪音，info 级别可输出 Duration 供进度计算使用
    logLevel: 'info',

    // 模拟浏览器 User-Agent，避免被目标服务器拒绝
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  },

  // WebSocket 配置
  websocket: {
    pingInterval: 30000,      // 30 秒发送一次 ping
    progressInterval: 1000,   // 1 秒推送一次进度
    reconnectInterval: 5000,  // 前端重连间隔（毫秒），随欢迎消息下发给客户端
    maxReconnectAttempts: 10  // 前端最大重连次数
  },

  // CORS 配置
  // 安全说明：默认值 '*' 允许所有来源跨域访问，适用于本地/内网部署场景。
  // 生产环境建议通过 CORS_ORIGIN 环境变量设置为具体域名（如 'https://your-domain.com'），
  // 避免跨站请求伪造（CSRF）风险。
  corsOrigin: process.env.CORS_ORIGIN || '*',

  // HTTPS 配置（可选）
  // 若证书文件存在则自动启用 HTTPS，无需额外开关
  httpsPort: parseInt(process.env.HTTPS_PORT) || 5269,
  sslCertPath: process.env.SSL_CERT_PATH || '/data/certs/cert.pem',   // SSL 证书路径
  sslKeyPath: process.env.SSL_KEY_PATH || '/data/certs/key.pem',      // SSL 私钥路径
};
