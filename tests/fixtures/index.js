'use strict';

/**
 * 集成测试数据索引模块
 * 导出所有测试数据的路径和内容，方便集成测试文件引用
 */

const path = require('path');
const fs = require('fs');

// 测试数据目录路径
const FIXTURES_DIR = __dirname;

/**
 * 测试文件路径映射
 */
const FIXTURE_PATHS = {
  // HTML 测试页面路径
  html: {
    /** 标准格式：包含"片名：xxx"和"剧集名$m3u8链接"格式 */
    standard: path.join(FIXTURES_DIR, 'standard.html'),
    /** CSS 选择器格式：包含 .playlist.wbox.ffm3u8 结构 */
    cssSelector: path.join(FIXTURES_DIR, 'css-selector.html'),
    /** 混合格式：同时包含正则格式和 CSS 选择器格式 */
    mixed: path.join(FIXTURES_DIR, 'mixed.html'),
    /** 空页面：不包含任何剧集内容 */
    empty: path.join(FIXTURES_DIR, 'empty.html'),
    /** 非法 URL 页面：混合有效 URL 和非法协议 URL */
    invalidUrls: path.join(FIXTURES_DIR, 'invalid-urls.html'),
  },
  // m3u8 测试文件路径
  m3u8: {
    /** 有效的小型 m3u8 播放列表（4 个 .ts 分片） */
    test: path.join(FIXTURES_DIR, 'test.m3u8'),
    /** 损坏的 m3u8 文件（格式错误，用于错误处理测试） */
    broken: path.join(FIXTURES_DIR, 'broken.m3u8'),
  },
};

/**
 * 读取测试文件内容（同步）
 * @param {string} filePath - 文件路径
 * @returns {string} 文件内容
 */
function readFixture(filePath) {
  return fs.readFileSync(filePath, 'utf-8');
}

/**
 * 测试文件内容映射（懒加载）
 * 使用 getter 避免模块加载时读取所有文件
 */
const FIXTURE_CONTENTS = {
  html: {
    get standard() { return readFixture(FIXTURE_PATHS.html.standard); },
    get cssSelector() { return readFixture(FIXTURE_PATHS.html.cssSelector); },
    get mixed() { return readFixture(FIXTURE_PATHS.html.mixed); },
    get empty() { return readFixture(FIXTURE_PATHS.html.empty); },
    get invalidUrls() { return readFixture(FIXTURE_PATHS.html.invalidUrls); },
  },
  m3u8: {
    get test() { return readFixture(FIXTURE_PATHS.m3u8.test); },
    get broken() { return readFixture(FIXTURE_PATHS.m3u8.broken); },
  },
};

/**
 * 标准格式页面的预期解析结果
 * 用于验证解析器输出是否正确
 */
const EXPECTED_RESULTS = {
  standard: {
    title: '测试剧集',
    episodeCount: 5,
    episodes: [
      { name: '第01集', url: 'http://localhost:8080/videos/ep01.m3u8' },
      { name: '第02集', url: 'http://localhost:8080/videos/ep02.m3u8' },
      { name: '第03集', url: 'http://localhost:8080/videos/ep03.m3u8' },
      { name: '第04集', url: 'http://localhost:8080/videos/ep04.m3u8' },
      { name: '第05集', url: 'http://localhost:8080/videos/ep05.m3u8' },
    ],
  },
  cssSelector: {
    title: 'CSS选择器测试剧',
    // input 格式 3 个 + a 标签格式 2 个
    episodeCount: 5,
    episodes: [
      { name: '第01集', url: 'http://localhost:8080/css/ep01.m3u8' },
      { name: '第02集', url: 'http://localhost:8080/css/ep02.m3u8' },
      { name: '第03集', url: 'http://localhost:8080/css/ep03.m3u8' },
      { name: '第04集', url: 'http://localhost:8080/css/ep04.m3u8' },
      { name: '第05集', url: 'http://localhost:8080/css/ep05.m3u8' },
    ],
  },
  mixed: {
    title: '混合格式测试剧',
    // 正则优先，只返回正则匹配的 2 个结果
    episodeCount: 2,
    episodes: [
      { name: '第01集', url: 'http://localhost:8080/mixed/ep01.m3u8' },
      { name: '第02集', url: 'http://localhost:8080/mixed/ep02.m3u8' },
    ],
  },
  empty: {
    title: null,
    episodeCount: 0,
    episodes: [],
  },
  invalidUrls: {
    title: '非法URL测试剧',
    // 只保留 http/https 协议的有效 URL（3 个正则匹配 + 1 个 CSS 选择器）
    validEpisodeCount: 4,
    invalidProtocols: ['ftp', 'rtmp', 'rtsp', 'file'],
  },
};

/**
 * 有效 m3u8 文件的预期属性
 */
const M3U8_PROPERTIES = {
  test: {
    /** 是否包含 #EXTM3U 头部 */
    hasHeader: true,
    /** 分片数量 */
    segmentCount: 4,
    /** 总时长（秒） */
    totalDuration: 38.5,
    /** 是否包含结束标记 */
    hasEndList: true,
  },
  broken: {
    /** 损坏文件不包含有效的 m3u8 头部 */
    hasHeader: false,
    /** 无有效分片 */
    segmentCount: 0,
  },
};

module.exports = {
  /** 测试文件路径 */
  FIXTURE_PATHS,
  /** 测试文件内容（懒加载） */
  FIXTURE_CONTENTS,
  /** 预期解析结果 */
  EXPECTED_RESULTS,
  /** m3u8 文件属性 */
  M3U8_PROPERTIES,
  /** 测试数据目录路径 */
  FIXTURES_DIR,
};
