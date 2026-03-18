/**
 * 页面解析器主模块
 * 负责请求目标网页并提取剧集信息
 */

'use strict';

const axios = require('axios');
const https = require('https');
const {
  extractByRegex,
  extractBySelector,
  extractTitle,
  validateAndDeduplicate
} = require('./extractors');
const { isValidUrl } = require('../utils/validators');
const config = require('../config');

// 多个 UA 轮换，降低被识别为爬虫的概率
const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:125.0) Gecko/20100101 Firefox/125.0',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4.1 Safari/605.1.15',
];

/** 随机取一个 UA */
function randomUA() {
  return USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
}

/** 随机延迟（毫秒） */
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// 忽略 SSL 证书错误的 agent（应对自签名证书或 TLS 不兼容问题）
const httpsAgentIgnoreSsl = new https.Agent({ rejectUnauthorized: false });

/**
 * 构造请求头，每次随机化 UA 和部分字段，模拟真实浏览器行为
 * @param {string} url - 目标 URL（用于生成 Referer/Origin）
 */
function buildHeaders(url) {
  const ua = randomUA();
  const origin = (() => {
    try { return new URL(url).origin; } catch { return ''; }
  })();

  return {
    'User-Agent': ua,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7',
    'Accept-Encoding': 'gzip, deflate, br',
    'Connection': 'keep-alive',
    'Upgrade-Insecure-Requests': '1',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': origin ? 'same-origin' : 'none',
    'Sec-Fetch-User': '?1',
    'Cache-Control': 'no-cache',
    'Pragma': 'no-cache',
    ...(origin ? { 'Referer': origin + '/', 'Origin': origin } : {}),
    'sec-ch-ua': '"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"',
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"Windows"',
  };
}

// 最大重试次数（从 config 读取，支持动态修改）
const MAX_RETRIES = () => config.parserMaxRetries || 3;
// 重试间隔基数（毫秒），指数退避
const RETRY_BASE_DELAY = () => config.parserRetryDelay || 1000;

class Parser {
  /**
   * 解析目标 URL，提取剧集列表和片名
   * @param {string} url - 目标网页 URL
   * @returns {Promise<{title?: string, episodes: Array<{name: string, url: string}>}>}
   */
  async parse(url) {
    const html = await this.fetchPage(url);

    const title = extractTitle(html);

    let episodes = extractByRegex(html);

    if (episodes.length === 0) {
      episodes = extractBySelector(html);
    }

    episodes = validateAndDeduplicate(episodes);

    return { title: title || undefined, episodes };
  }

  /**
   * 请求目标页面 HTML，支持自动重试和反爬绕过
   * - 随机 UA + 动态请求头，模拟真实浏览器
   * - ECONNRESET/ETIMEDOUT 等网络错误自动重试（指数退避）
   * - SSL 证书错误时自动降级为忽略证书验证
   * @param {string} url
   * @returns {Promise<string>}
   */
  async fetchPage(url) {
    // SSRF 防护：在发起请求前再次校验 URL，阻止内网地址访问
    if (!isValidUrl(url)) {
      throw new Error('无效的 URL 或目标地址为内网地址，请求被拒绝');
    }

    // 可重试的网络错误码
    const RETRYABLE_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'ECONNABORTED', 'EPIPE', 'ENOTFOUND']);

    let lastError;
    for (let attempt = 1; attempt <= MAX_RETRIES(); attempt++) {
      try {
        // 每次重试随机化请求头，避免被识别为同一爬虫
        const headers = buildHeaders(url);

        // 首次尝试正常 SSL，第二次起忽略证书错误
        const httpsAgent = attempt > 1 ? httpsAgentIgnoreSsl : undefined;

        // 重试前随机延迟（指数退避 + 随机抖动），避免被限速
        if (attempt > 1) {
          const delay = RETRY_BASE_DELAY() * Math.pow(2, attempt - 2) + Math.random() * 500;
          await sleep(delay);
        }

        const response = await axios.get(url, {
          headers,
          timeout: config.parserTimeout || 20000,
          responseType: 'text',
          maxRedirects: 5,
          ...(httpsAgent ? { httpsAgent } : {}),
          // 接受所有 HTTP 状态码，避免 axios 对 4xx/5xx 直接抛错
          validateStatus: status => status < 600,
        });

        // 403/429 说明被反爬拦截，继续重试
        if (response.status === 403 || response.status === 429) {
          lastError = new Error(`HTTP ${response.status}`);
          continue;
        }

        // 其他非 2xx 视为失败，不重试
        if (response.status >= 400) {
          throw new Error(`HTTP ${response.status}`);
        }

        return response.data;
      } catch (error) {
        lastError = error;
        // 仅对可重试错误继续循环，其他错误直接抛出
        const isRetryable = error.code && RETRYABLE_CODES.has(error.code);
        const isTimeout = error.code === 'ECONNABORTED' || (error.message && error.message.includes('timeout'));
        if (!isRetryable && !isTimeout) {
          break;
        }
      }
    }

    throw new Error(`网络请求失败: ${this._classifyError(lastError)}`);
  }

  /**
   * 将 axios 错误分类为可读的错误原因
   * @param {Error} error - axios 抛出的错误对象
   * @returns {string} 具体错误原因描述
   */
  _classifyError(error) {
    // HTTP 4xx/5xx 错误：服务器返回了响应
    if (error.response) {
      return `HTTP ${error.response.status}`;
    }

    // 超时错误
    if (error.code === 'ECONNABORTED' || (error.message && error.message.includes('timeout'))) {
      return '连接超时';
    }

    // 网络层错误：按错误码分类
    const networkErrors = {
      ECONNREFUSED: '连接被拒绝 (ECONNREFUSED)',
      ENOTFOUND: 'DNS 解析失败 (ENOTFOUND)',
      ETIMEDOUT: '连接超时 (ETIMEDOUT)',
      ECONNRESET: '连接被重置 (ECONNRESET)',
      EHOSTUNREACH: '主机不可达 (EHOSTUNREACH)',
      ENETUNREACH: '网络不可达 (ENETUNREACH)',
    };

    if (error.code && networkErrors[error.code]) {
      return networkErrors[error.code];
    }

    // 其他错误：返回原始错误消息
    return error.message || '未知网络错误';
  }
}

module.exports = Parser;
