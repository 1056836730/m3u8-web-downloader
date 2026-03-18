/**
 * 页面解析提取器模块
 * 提供正则表达式和 CSS 选择器提取策略
 */

const cheerio = require('cheerio');

/**
 * 使用正则表达式提取剧集
 * 匹配格式：剧集名$m3u8链接
 * @param {string} html - HTML 源码
 * @returns {Array<{name: string, url: string}>} 剧集列表
 */
function extractByRegex(html) {
  const regex = /([^$\s]+)\$(https?:\/\/[^\s"'<>]+\.m3u8[^\s"'<>]*)/g;
  const episodes = [];
  let match;
  
  while ((match = regex.exec(html)) !== null) {
    // 清理 HTML 属性前缀，如 value="第01集 → 第01集
    // 匹配形如 attr="name 或 attr='name 的前缀
    let name = match[1].trim();
    name = name.replace(/^[a-zA-Z_][\w-]*=["']/, '');
    // 清理末尾残留的引号
    name = name.replace(/["']$/, '');
    
    episodes.push({
      name: name.trim(),
      url: match[2].trim()
    });
  }
  
  return episodes;
}

/**
 * 使用 CSS 选择器提取剧集
 * 从包含 playlist 类名的容器中提取
 * @param {string} html - HTML 源码
 * @returns {Array<{name: string, url: string}>} 剧集列表
 */
function extractBySelector(html) {
  const $ = cheerio.load(html);
  const episodes = [];
  
  // 查找包含 playlist 类名的容器
  const containers = $('[class*="playlist"]');
  
  containers.each((i, container) => {
    // 提取 input[name="copy_ffm3u8[]"] 的 value
    $(container).find('input[name="copy_ffm3u8[]"]').each((j, input) => {
      const value = $(input).val();
      if (value && value.includes('.m3u8')) {
        // value 格式可能是 "剧集名$m3u8链接"
        const parts = value.split('$');
        if (parts.length === 2) {
          episodes.push({
            name: parts[0].trim(),
            url: parts[1].trim()
          });
        } else if (value.startsWith('http://') || value.startsWith('https://')) {
          // 如果 value 直接是 URL
          episodes.push({
            name: `剧集${episodes.length + 1}`,
            url: value.trim()
          });
        }
      }
    });
    
    // 提取 a[href*=".m3u8"] 的 href
    $(container).find('a[href*=".m3u8"]').each((j, link) => {
      const href = $(link).attr('href');
      const name = $(link).text().trim() || `剧集${episodes.length + 1}`;
      if (href) {
        episodes.push({ name, url: href.trim() });
      }
    });
  });
  
  return episodes;
}

/**
 * 提取片名
 * 匹配格式：片名：xxx
 * @param {string} html - HTML 源码
 * @returns {string|null} 片名或 null
 */
function extractTitle(html) {
  const titleRegex = /片名[：:]\s*([^\n\r<>]+)/;
  const match = html.match(titleRegex);
  return match ? match[1].trim() : null;
}

/**
 * 校验 URL 合法性
 * 仅保留 http 或 https 协议的 URL
 * @param {string} url - 待校验的 URL
 * @returns {boolean} 是否合法
 */
function isValidUrl(url) {
  if (!url || typeof url !== 'string') {
    return false;
  }
  
  return url.startsWith('http://') || url.startsWith('https://');
}

/**
 * 去重和校验剧集列表
 * @param {Array<{name: string, url: string}>} episodes - 剧集列表
 * @returns {Array<{name: string, url: string}>} 去重后的有效剧集列表
 */
function validateAndDeduplicate(episodes) {
  const seen = new Set();
  const valid = [];
  
  for (const episode of episodes) {
    // 校验 URL 协议
    if (!isValidUrl(episode.url)) {
      continue;
    }
    
    // 去重
    if (seen.has(episode.url)) {
      continue;
    }
    
    seen.add(episode.url);
    valid.push(episode);
  }
  
  return valid;
}

module.exports = {
  extractByRegex,
  extractBySelector,
  extractTitle,
  isValidUrl,
  validateAndDeduplicate
};
