'use strict';

/**
 * 系统资源监控工具模块
 * 提供内存使用情况和磁盘空间监控功能
 */

const fs = require('fs');

/**
 * 将字节数转换为 MB（保留两位小数）
 * @param {number} bytes - 字节数
 * @returns {number} MB 数值
 */
function bytesToMB(bytes) {
  return Math.round((bytes / 1024 / 1024) * 100) / 100;
}

/**
 * 将字节数转换为 GB（保留两位小数）
 * @param {number} bytes - 字节数
 * @returns {number} GB 数值
 */
function bytesToGB(bytes) {
  return Math.round((bytes / 1024 / 1024 / 1024) * 100) / 100;
}

/**
 * 获取当前进程内存使用情况
 * 使用 Node.js 内置 process.memoryUsage() 获取堆内存、RSS 等指标
 * @returns {{ rss: number, heapTotal: number, heapUsed: number, external: number }} 内存使用情况（单位：MB）
 */
function getMemoryUsage() {
  const mem = process.memoryUsage();
  return {
    // 常驻内存集（进程占用的物理内存总量）
    rss: bytesToMB(mem.rss),
    // V8 堆内存总量（已分配）
    heapTotal: bytesToMB(mem.heapTotal),
    // V8 堆内存已使用量
    heapUsed: bytesToMB(mem.heapUsed),
    // 外部 C++ 对象占用的内存
    external: bytesToMB(mem.external),
    // 单位说明
    unit: 'MB',
  };
}

/**
 * 通过 fs.statfs 获取指定目录的磁盘空间信息（Node.js 19+ 支持）
 * @param {string} dirPath - 目录路径
 * @returns {Promise<{ total: number, used: number, free: number, unit: string }>} 磁盘空间信息（单位：GB）
 */
async function getDiskSpaceViaStatfs(dirPath) {
  return new Promise((resolve, reject) => {
    fs.statfs(dirPath, (err, stats) => {
      if (err) {
        reject(err);
        return;
      }
      // blocks: 文件系统总块数
      // bfree: 空闲块数（包含超级用户保留块）
      // bavail: 普通用户可用块数
      // bsize: 块大小（字节）
      const blockSize = stats.bsize;
      const total = stats.blocks * blockSize;
      const free = stats.bavail * blockSize;
      const used = total - stats.bfree * blockSize;

      resolve({
        total: bytesToGB(total),
        used: bytesToGB(used),
        free: bytesToGB(free),
        unit: 'GB',
      });
    });
  });
}

/**
 * 通过执行 df 命令获取磁盘空间信息（兼容旧版 Node.js 的备用方案）
 * 安全说明：dirPath 来自服务器内部配置（config.downloadDir），
 * 已在 PUT /api/config 的 isValidDownloadDir 中验证，不含路径遍历字符。
 * 使用 execFile（非 exec）避免 shell 注入，参数以数组形式传递。
 * @param {string} dirPath - 目录路径（必须为已验证的合法路径）
 * @returns {Promise<{ total: number, used: number, free: number, unit: string }>} 磁盘空间信息（单位：GB）
 */
async function getDiskSpaceViaDf(dirPath) {
  const { execFile } = require('child_process');
  // 安全防护：再次验证路径不含 null 字节和路径遍历，防止配置被绕过
  if (!dirPath || typeof dirPath !== 'string' || dirPath.includes('\0') || /(^|\/)\.\.(\/|$)/.test(dirPath)) {
    return Promise.reject(new Error('无效的目录路径'));
  }
  return new Promise((resolve, reject) => {
    // -k 参数以 1KB 为单位输出，-P 使用 POSIX 格式（单行输出）
    // 使用 execFile 而非 exec，参数以数组传递，不经过 shell 解析，防止命令注入
    execFile('df', ['-kP', dirPath], { timeout: 5000 }, (err, stdout) => {
      if (err) {
        reject(err);
        return;
      }
      // df -kP 输出格式：
      // Filesystem     1024-blocks      Used Available Capacity Mounted on
      // /dev/sda1         10485760   5242880   5242880      50% /
      const lines = stdout.trim().split('\n');
      if (lines.length < 2) {
        reject(new Error('df 命令输出格式异常'));
        return;
      }
      // 取第二行（数据行），按空白字符分割
      const parts = lines[1].trim().split(/\s+/);
      if (parts.length < 4) {
        reject(new Error('df 命令输出列数不足'));
        return;
      }
      // 单位为 1KB 块
      const totalKB = parseInt(parts[1], 10);
      const usedKB = parseInt(parts[2], 10);
      const freeKB = parseInt(parts[3], 10);

      resolve({
        total: bytesToGB(totalKB * 1024),
        used: bytesToGB(usedKB * 1024),
        free: bytesToGB(freeKB * 1024),
        unit: 'GB',
      });
    });
  });
}

/**
 * 获取指定目录的磁盘空间信息
 * 优先使用 fs.statfs（Node.js 19+），失败时回退到 df 命令
 * @param {string} dirPath - 要检查的目录路径（通常为下载目录）
 * @returns {Promise<{ total: number, used: number, free: number, unit: string } | { error: string }>}
 */
async function getDiskSpace(dirPath) {
  // 优先使用 fs.statfs（Node.js 19+ 内置，无需外部命令）
  if (typeof fs.statfs === 'function') {
    try {
      return await getDiskSpaceViaStatfs(dirPath);
    } catch (err) {
      // statfs 失败（如目录不存在），尝试 df 命令
    }
  }

  // 回退到 df 命令（兼容旧版 Node.js 或 statfs 不可用的情况）
  try {
    return await getDiskSpaceViaDf(dirPath);
  } catch (err) {
    // 两种方式均失败，返回错误信息
    return { error: `无法获取磁盘空间信息: ${err.message}` };
  }
}

/**
 * 获取完整的系统资源监控数据
 * 包含内存使用情况和磁盘空间信息
 * @param {string} downloadDir - 下载目录路径，用于检查磁盘空间
 * @returns {Promise<{ memory: object, disk: object }>} 监控数据
 */
async function getSystemStats(downloadDir) {
  const [memory, disk] = await Promise.all([
    // 内存监控是同步操作，包装为 Promise 以统一接口
    Promise.resolve(getMemoryUsage()),
    getDiskSpace(downloadDir),
  ]);

  return { memory, disk };
}

module.exports = {
  getMemoryUsage,
  getDiskSpace,
  getSystemStats,
};
