/**
 * 日志工具模块
 * 提供统一的日志输出功能，支持按模块名和日志级别过滤
 */

const config = require('../config');

// 日志级别优先级映射
const LEVELS = { debug: 0, info: 1, warn: 2, error: 3 };

// 当前配置的最低日志级别
const currentLevel = LEVELS[config.logLevel] ?? LEVELS.info;

/**
 * 创建指定模块的 logger 实例
 * @param {string} moduleName - 模块名称，用于日志前缀
 * @returns {{ debug, info, warn, error }} logger 实例
 */
function createLogger(moduleName) {
  /**
   * 输出日志
   * @param {string} level - 日志级别
   * @param {Function} output - 输出函数（process.stdout 或 process.stderr）
   * @param {...any} args - 日志内容
   */
  function log(level, output, ...args) {
    if (LEVELS[level] < currentLevel) return;
    const timestamp = new Date().toISOString();
    const prefix = `[${timestamp}] [${level.toUpperCase()}] [${moduleName}]`;
    output.write(prefix + ' ' + args.map(a => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ') + '\n');
  }

  return {
    debug: (...args) => log('debug', process.stdout, ...args),
    info:  (...args) => log('info',  process.stdout, ...args),
    warn:  (...args) => log('warn',  process.stderr, ...args),
    error: (...args) => log('error', process.stderr, ...args),
  };
}

module.exports = { createLogger };
