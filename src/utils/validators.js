'use strict';

/**
 * 输入验证工具模块
 * 提供统一的输入校验函数，供路由层和业务层复用
 */

// 私有内网 IP 段正则（用于 SSRF 防护）
// 覆盖：127.x.x.x、10.x.x.x、172.16-31.x.x、192.168.x.x、::1、localhost
// 以及 CGNAT（100.64-127.x.x.x）、IPv6 映射 IPv4、云元数据服务地址等
const PRIVATE_IP_PATTERNS = [
  /^localhost$/i,
  /^127\.\d+\.\d+\.\d+$/,
  /^10\.\d+\.\d+\.\d+$/,
  /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/,
  /^192\.168\.\d+\.\d+$/,
  /^::1$/,
  /^::$/,                                   // IPv6 未指定地址
  /^0\.0\.0\.0$/,
  /^169\.254\.\d+\.\d+$/,                   // 链路本地地址（APIPA）
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/, // CGNAT（RFC 6598）
  /^fc[0-9a-f]{2}:/i,                       // IPv6 唯一本地地址（fc00::/7）
  /^fd[0-9a-f]{2}:/i,                       // IPv6 唯一本地地址（fd00::/8）
  /^fe80:/i,                                // IPv6 链路本地地址
  /^::ffff:(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i, // IPv6 映射 IPv4 私有地址
  /^metadata\.google\.internal$/i,          // GCP 元数据服务
  /^169\.254\.169\.254$/,                   // AWS/Azure/GCP 元数据服务 IP
];

/**
 * 检测主机名是否为私有/内网地址（SSRF 防护）
 * @param {string} hostname
 * @returns {boolean} 是内网地址返回 true
 */
function isPrivateHost(hostname) {
  return PRIVATE_IP_PATTERNS.some(pattern => pattern.test(hostname));
}

/**
 * 校验 URL 格式是否合法（必须为 http 或 https 协议）
 * 同时阻止指向内网地址的 URL，防止 SSRF 攻击
 * @param {string} url
 * @returns {boolean}
 */
function isValidUrl(url) {
  if (!url || typeof url !== 'string') return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    // SSRF 防护：拒绝内网/本地地址
    if (isPrivateHost(parsed.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * 校验是否为合法的 m3u8 链接（URL 合法且路径以 .m3u8 结尾或包含 .m3u8 查询参数）
 * 使用 URL 对象解析后检查 pathname，防止通过查询参数伪造 .m3u8 后缀绕过校验
 * @param {string} url
 * @returns {boolean}
 */
function isValidM3u8Url(url) {
  if (!isValidUrl(url)) return false;
  try {
    const parsed = new URL(url);
    // 检查路径名（pathname）是否以 .m3u8 结尾，防止 ?url=.m3u8 绕过
    return parsed.pathname.toLowerCase().includes('.m3u8');
  } catch {
    return false;
  }
}

/**
 * 校验 taskId 格式是否合法（必须为标准 UUID v4 格式）
 * 严格限制为 UUID 格式，防止路径遍历和注入攻击
 * @param {string} taskId
 * @returns {boolean}
 */
function isValidTaskId(taskId) {
  if (typeof taskId !== 'string') return false;
  // UUID v4 格式：xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(taskId);
}

/**
 * 校验并发数是否合法（整数，范围 1-10）
 * @param {any} value
 * @returns {boolean}
 */
function isValidConcurrent(value) {
  const num = parseInt(value, 10);
  // 拒绝小数：确保原始值与解析后的整数相等
  if (String(num) !== String(value) && Number(value) !== num) return false;
  return Number.isInteger(num) && num >= 1 && num <= 10;
}

/**
 * 校验剧集列表是否合法
 * 每个剧集必须包含非空的 name 字符串和合法的 m3u8 URL
 * @param {any} episodes
 * @returns {boolean}
 */
function isValidEpisodeList(episodes) {
  if (!Array.isArray(episodes) || episodes.length === 0) return false;
  return episodes.every(ep =>
    ep &&
    typeof ep.name === 'string' && ep.name.trim().length > 0 &&
    isValidM3u8Url(ep.url)
  );
}

// 系统关键目录黑名单（防止将下载目录设置到系统敏感路径）
// 覆盖 Linux/macOS 系统目录和应用源码目录
const FORBIDDEN_DIR_PREFIXES = [
  '/etc',
  '/bin',
  '/sbin',
  '/usr/bin',
  '/usr/sbin',
  '/usr/lib',
  '/lib',
  '/lib64',
  '/boot',
  '/sys',
  '/proc',
  '/dev',
  '/run',
  '/var/run',
  '/app/src',    // 应用源码目录
  '/app/node_modules',
  'C:\\Windows',
  'C:\\Program Files',
  'C:\\Program Files (x86)',
  'C:\\System32',
];

/**
 * 校验下载目录路径是否安全
 * 防止路径遍历攻击（如 ../../etc/passwd）和写入系统关键目录
 * 规则：
 *   1. 必须为非空字符串
 *   2. 不能包含 null 字节
 *   3. 规范化后不能包含 .. 路径段
 *   4. 不能指向系统关键目录（/etc、/bin、/app/src 等）
 * @param {string} dirPath
 * @returns {boolean}
 */
function isValidDownloadDir(dirPath) {
  if (typeof dirPath !== 'string' || dirPath.trim().length === 0) return false;
  // 拒绝 null 字节（防止截断攻击）
  if (dirPath.includes('\0')) return false;
  // 规范化路径后检查是否包含路径遍历
  const normalized = dirPath.replace(/\\/g, '/');
  // 拒绝包含 ../ 或 /.. 的路径段
  if (/(^|\/)\.\.(\/|$)/.test(normalized)) return false;
  // 检查是否指向系统关键目录（防止覆盖系统文件）
  const path = require('path');
  const resolvedPath = path.resolve(dirPath);
  for (const forbidden of FORBIDDEN_DIR_PREFIXES) {
    const resolvedForbidden = path.resolve(forbidden);
    // 精确匹配或子目录匹配（防止 /etc2 被误判）
    if (resolvedPath === resolvedForbidden ||
        resolvedPath.startsWith(resolvedForbidden + path.sep)) {
      return false;
    }
  }
  return true;
}

module.exports = {
  isValidUrl,
  isValidM3u8Url,
  isValidTaskId,
  isValidConcurrent,
  isValidEpisodeList,
  isValidDownloadDir,
  isPrivateHost,
};
