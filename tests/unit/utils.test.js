'use strict';

/**
 * 工具模块单元测试
 * 覆盖 src/utils/validators.js 和 src/utils/logger.js
 */

const {
  isValidUrl,
  isValidM3u8Url,
  isValidTaskId,
  isValidConcurrent,
  isValidEpisodeList,
} = require('../../src/utils/validators');

// ─────────────────────────────────────────────
// validators.js 测试
// ─────────────────────────────────────────────

describe('validators - isValidUrl', () => {
  test('接受合法的 http URL', () => {
    expect(isValidUrl('http://example.com/page')).toBe(true);
  });

  test('接受合法的 https URL', () => {
    expect(isValidUrl('https://example.com/page')).toBe(true);
  });

  test('拒绝 ftp 协议', () => {
    expect(isValidUrl('ftp://example.com/file')).toBe(false);
  });

  test('拒绝无协议的字符串', () => {
    expect(isValidUrl('example.com/page')).toBe(false);
  });

  test('拒绝空字符串', () => {
    expect(isValidUrl('')).toBe(false);
  });

  test('拒绝 null', () => {
    expect(isValidUrl(null)).toBe(false);
  });

  test('拒绝 undefined', () => {
    expect(isValidUrl(undefined)).toBe(false);
  });

  test('拒绝非字符串类型', () => {
    expect(isValidUrl(12345)).toBe(false);
  });
});

describe('validators - isValidM3u8Url', () => {
  test('接受包含 .m3u8 的 https URL', () => {
    expect(isValidM3u8Url('https://cdn.example.com/video/index.m3u8')).toBe(true);
  });

  test('接受包含 .m3u8 及查询参数的 URL', () => {
    expect(isValidM3u8Url('https://cdn.example.com/video.m3u8?token=abc')).toBe(true);
  });

  test('拒绝不含 .m3u8 的合法 URL', () => {
    expect(isValidM3u8Url('https://example.com/video.mp4')).toBe(false);
  });

  test('拒绝非法 URL（即使含 .m3u8 字样）', () => {
    expect(isValidM3u8Url('not-a-url.m3u8')).toBe(false);
  });

  test('拒绝空值', () => {
    expect(isValidM3u8Url('')).toBe(false);
    expect(isValidM3u8Url(null)).toBe(false);
  });
});

describe('validators - isValidTaskId', () => {
  test('接受 UUID v4 格式', () => {
    expect(isValidTaskId('550e8400-e29b-41d4-a716-446655440000')).toBe(true);
  });

  test('接受另一个合法 UUID v4', () => {
    expect(isValidTaskId('f47ac10b-58cc-4372-a567-0e02b2c3d479')).toBe(true);
  });

  test('拒绝空字符串', () => {
    expect(isValidTaskId('')).toBe(false);
  });

  test('拒绝仅含空格的字符串', () => {
    expect(isValidTaskId('   ')).toBe(false);
  });

  test('拒绝非字符串类型', () => {
    expect(isValidTaskId(null)).toBe(false);
    expect(isValidTaskId(undefined)).toBe(false);
    expect(isValidTaskId(123)).toBe(false);
  });
});

describe('validators - isValidConcurrent', () => {
  test('接受边界值 1', () => {
    expect(isValidConcurrent(1)).toBe(true);
  });

  test('接受边界值 10', () => {
    expect(isValidConcurrent(10)).toBe(true);
  });

  test('接受中间值 5', () => {
    expect(isValidConcurrent(5)).toBe(true);
  });

  test('接受数字字符串 "3"', () => {
    expect(isValidConcurrent('3')).toBe(true);
  });

  test('拒绝 0', () => {
    expect(isValidConcurrent(0)).toBe(false);
  });

  test('拒绝负数', () => {
    expect(isValidConcurrent(-1)).toBe(false);
  });

  test('拒绝超过 10 的值', () => {
    expect(isValidConcurrent(11)).toBe(false);
  });

  test('拒绝小数', () => {
    expect(isValidConcurrent(2.5)).toBe(false);
  });

  test('拒绝非数字字符串', () => {
    expect(isValidConcurrent('abc')).toBe(false);
  });

  test('拒绝 null / undefined', () => {
    expect(isValidConcurrent(null)).toBe(false);
    expect(isValidConcurrent(undefined)).toBe(false);
  });
});

describe('validators - isValidEpisodeList', () => {
  const validEpisode = { name: '第01集', url: 'https://cdn.example.com/ep1.m3u8' };

  test('接受包含单个合法剧集的列表', () => {
    expect(isValidEpisodeList([validEpisode])).toBe(true);
  });

  test('接受包含多个合法剧集的列表', () => {
    const ep2 = { name: '第02集', url: 'https://cdn.example.com/ep2.m3u8' };
    expect(isValidEpisodeList([validEpisode, ep2])).toBe(true);
  });

  test('拒绝空数组', () => {
    expect(isValidEpisodeList([])).toBe(false);
  });

  test('拒绝非数组', () => {
    expect(isValidEpisodeList(null)).toBe(false);
    expect(isValidEpisodeList('string')).toBe(false);
    expect(isValidEpisodeList({})).toBe(false);
  });

  test('拒绝剧集名为空字符串', () => {
    expect(isValidEpisodeList([{ name: '', url: 'https://cdn.example.com/ep1.m3u8' }])).toBe(false);
  });

  test('拒绝剧集名仅含空格', () => {
    expect(isValidEpisodeList([{ name: '  ', url: 'https://cdn.example.com/ep1.m3u8' }])).toBe(false);
  });

  test('拒绝 URL 不含 .m3u8', () => {
    expect(isValidEpisodeList([{ name: '第01集', url: 'https://cdn.example.com/ep1.mp4' }])).toBe(false);
  });

  test('拒绝 URL 为非法格式', () => {
    expect(isValidEpisodeList([{ name: '第01集', url: 'not-a-url.m3u8' }])).toBe(false);
  });

  test('列表中有一个非法剧集时整体返回 false', () => {
    const badEp = { name: '第02集', url: 'not-a-url.m3u8' };
    expect(isValidEpisodeList([validEpisode, badEp])).toBe(false);
  });

  test('拒绝剧集对象缺少 name 字段', () => {
    expect(isValidEpisodeList([{ url: 'https://cdn.example.com/ep1.m3u8' }])).toBe(false);
  });

  test('拒绝剧集对象缺少 url 字段', () => {
    expect(isValidEpisodeList([{ name: '第01集' }])).toBe(false);
  });
});

// ─────────────────────────────────────────────
// logger.js 测试
// ─────────────────────────────────────────────

describe('logger - createLogger', () => {
  let stdoutSpy;
  let stderrSpy;

  beforeEach(() => {
    // 拦截 process.stdout.write 和 process.stderr.write
    stdoutSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    stderrSpy = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    // 重置模块缓存，避免 logLevel 状态污染
    jest.resetModules();
  });

  function getLogger(moduleName = 'TestModule') {
    // 每次重新 require，确保使用当前环境变量
    const { createLogger } = require('../../src/utils/logger');
    return createLogger(moduleName);
  }

  test('info 日志写入 stdout，包含模块名和 INFO 标签', () => {
    const logger = getLogger('MyModule');
    logger.info('测试消息');
    expect(stdoutSpy).toHaveBeenCalledTimes(1);
    const output = stdoutSpy.mock.calls[0][0];
    expect(output).toContain('[INFO]');
    expect(output).toContain('[MyModule]');
    expect(output).toContain('测试消息');
  });

  test('warn 日志写入 stderr', () => {
    const logger = getLogger('WarnModule');
    logger.warn('警告消息');
    expect(stderrSpy).toHaveBeenCalledTimes(1);
    const output = stderrSpy.mock.calls[0][0];
    expect(output).toContain('[WARN]');
    expect(output).toContain('警告消息');
  });

  test('error 日志写入 stderr', () => {
    const logger = getLogger('ErrModule');
    logger.error('错误消息');
    expect(stderrSpy).toHaveBeenCalledTimes(1);
    const output = stderrSpy.mock.calls[0][0];
    expect(output).toContain('[ERROR]');
    expect(output).toContain('错误消息');
  });

  test('日志输出包含 ISO 时间戳', () => {
    const logger = getLogger('TimeModule');
    logger.info('时间戳测试');
    const output = stdoutSpy.mock.calls[0][0];
    // ISO 8601 格式：2024-01-01T00:00:00.000Z
    expect(output).toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  });

  test('对象参数被序列化为 JSON', () => {
    const logger = getLogger('ObjModule');
    logger.info({ key: 'value' });
    const output = stdoutSpy.mock.calls[0][0];
    expect(output).toContain('{"key":"value"}');
  });

  test('多个参数被空格拼接', () => {
    const logger = getLogger('MultiArgModule');
    logger.info('part1', 'part2', 'part3');
    const output = stdoutSpy.mock.calls[0][0];
    expect(output).toContain('part1 part2 part3');
  });

  test('debug 日志在默认 info 级别下被过滤（不输出）', () => {
    // 默认 LOG_LEVEL=info，debug 应被过滤
    process.env.LOG_LEVEL = 'info';
    const logger = getLogger('DebugModule');
    logger.debug('调试消息');
    expect(stdoutSpy).not.toHaveBeenCalled();
  });

  test('debug 日志在 LOG_LEVEL=debug 时输出', () => {
    process.env.LOG_LEVEL = 'debug';
    jest.resetModules();
    const { createLogger } = require('../../src/utils/logger');
    const logger = createLogger('DebugModule');
    logger.debug('调试消息');
    expect(stdoutSpy).toHaveBeenCalledTimes(1);
    const output = stdoutSpy.mock.calls[0][0];
    expect(output).toContain('[DEBUG]');
    // 恢复
    delete process.env.LOG_LEVEL;
  });

  test('error 级别下 info 和 warn 被过滤', () => {
    process.env.LOG_LEVEL = 'error';
    jest.resetModules();
    const { createLogger } = require('../../src/utils/logger');
    const logger = createLogger('FilterModule');
    logger.info('不应输出');
    logger.warn('不应输出');
    expect(stdoutSpy).not.toHaveBeenCalled();
    expect(stderrSpy).not.toHaveBeenCalled();
    // 恢复
    delete process.env.LOG_LEVEL;
  });
});
