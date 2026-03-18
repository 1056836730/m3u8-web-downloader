/**
 * 单元测试：页面解析器
 * 验证需求 1.1 - 1.9：页面解析与剧集提取
 */

'use strict';

const axios = require('axios');
const Parser = require('../../src/parser/index');

// Mock axios
jest.mock('axios');

describe('Parser.fetchPage - HTTP 请求与 User-Agent', () => {
  let parser;

  beforeEach(() => {
    parser = new Parser();
    jest.clearAllMocks();
  });

  test('应该使用服务端 HTTP 客户端请求目标 URL（需求 1.1）', async () => {
    // 验证 axios.get 被调用，且传入的 URL 参数与用户提交的 URL 完全一致
    const targetUrl = 'https://example.com/video.html';
    axios.get.mockResolvedValue({ data: '<html></html>' });
    await parser.fetchPage(targetUrl);
    expect(axios.get).toHaveBeenCalledTimes(1);
    expect(axios.get.mock.calls[0][0]).toBe(targetUrl);
  });

  test('应该在请求时设置 User-Agent 请求头（需求 1.8）', async () => {
    axios.get.mockResolvedValue({ data: '<html></html>' });
    await parser.fetchPage('https://example.com/video.html');
    const [, config] = axios.get.mock.calls[0];
    expect(config.headers['User-Agent']).toMatch(/Mozilla/);
  });

  test('User-Agent 应该模拟浏览器（需求 1.8）', async () => {
    axios.get.mockResolvedValue({ data: '<html></html>' });
    await parser.fetchPage('https://example.com/video.html');
    const [, config] = axios.get.mock.calls[0];
    expect(/Chrome|Firefox|Safari|Edge/.test(config.headers['User-Agent'])).toBe(true);
  });

  test('应该设置合理的超时时间', async () => {
    axios.get.mockResolvedValue({ data: '<html></html>' });
    await parser.fetchPage('https://example.com/video.html');
    const [, config] = axios.get.mock.calls[0];
    expect(config.timeout).toBeGreaterThan(0);
  });

  test('应该返回响应的 HTML 文本内容', async () => {
    const html = '<html><body>content</body></html>';
    axios.get.mockResolvedValue({ data: html });
    const result = await parser.fetchPage('https://example.com/video.html');
    expect(result).toBe(html);
  });

  test('应该在 HTTP 404 错误时抛出包含状态码的错误（需求 1.6）', async () => {
    const error = new Error('Request failed');
    error.response = { status: 404 };
    axios.get.mockRejectedValue(error);
    await expect(parser.fetchPage('https://example.com/notfound.html'))
      .rejects.toThrow('网络请求失败: HTTP 404');
  });

  test('应该在 HTTP 500 错误时抛出包含状态码的错误（需求 1.6）', async () => {
    const error = new Error('Server error');
    error.response = { status: 500 };
    axios.get.mockRejectedValue(error);
    await expect(parser.fetchPage('https://example.com/error.html'))
      .rejects.toThrow('网络请求失败: HTTP 500');
  });

  test('应该在网络错误时抛出有意义的错误（需求 1.6）', async () => {
    const error = new Error('getaddrinfo ENOTFOUND example.com');
    axios.get.mockRejectedValue(error);
    await expect(parser.fetchPage('https://example.com/video.html'))
      .rejects.toThrow('网络请求失败');
  });

  test('应该在连接超时时抛出有意义的错误（需求 1.6）', async () => {
    const error = new Error('timeout of 15000ms exceeded');
    axios.get.mockRejectedValue(error);
    await expect(parser.fetchPage('https://example.com/video.html'))
      .rejects.toThrow('网络请求失败');
  });
});

describe('Parser.parse - 标准页面解析', () => {
  let parser;

  beforeEach(() => {
    parser = new Parser();
    jest.clearAllMocks();
  });

  test('应该解析包含 3 个剧集的标准页面（需求 1.2）', async () => {
    const html = `
      片名：测试电影
      第01集$https://example.com/video1.m3u8
      第02集$https://example.com/video2.m3u8
      第03集$https://example.com/video3.m3u8
    `;
    axios.get.mockResolvedValue({ data: html });
    const result = await parser.parse('https://example.com/video.html');
    expect(result.title).toBe('测试电影');
    expect(result.episodes).toHaveLength(3);
    expect(result.episodes[0]).toEqual({ name: '第01集', url: 'https://example.com/video1.m3u8' });
    expect(result.episodes[1]).toEqual({ name: '第02集', url: 'https://example.com/video2.m3u8' });
    expect(result.episodes[2]).toEqual({ name: '第03集', url: 'https://example.com/video3.m3u8' });
  });

  test('应该提取片名（需求 1.5）', async () => {
    const html = '<div>片名：我的电影</div>\n第01集$https://example.com/v1.m3u8';
    axios.get.mockResolvedValue({ data: html });
    const result = await parser.parse('https://example.com/video.html');
    expect(result.title).toBe('我的电影');
  });

  test('片名不存在时 title 应为 undefined（需求 1.5）', async () => {
    const html = '第01集$https://example.com/v1.m3u8';
    axios.get.mockResolvedValue({ data: html });
    const result = await parser.parse('https://example.com/video.html');
    expect(result.title).toBeUndefined();
  });

  test('应该返回空列表当页面无剧集时（需求 1.7）', async () => {
    const html = '<html><body>没有任何剧集信息</body></html>';
    axios.get.mockResolvedValue({ data: html });
    const result = await parser.parse('https://example.com/video.html');
    expect(result.episodes).toEqual([]);
  });

  test('应该去除重复的 m3u8 URL（需求 1.9）', async () => {
    const html = `
      第01集$https://example.com/video.m3u8
      第01集重复$https://example.com/video.m3u8
      第02集$https://example.com/video2.m3u8
    `;
    axios.get.mockResolvedValue({ data: html });
    const result = await parser.parse('https://example.com/video.html');
    expect(result.episodes).toHaveLength(2);
    const urls = result.episodes.map(e => e.url);
    expect(new Set(urls).size).toBe(urls.length);
  });

  test('应该过滤掉非 http/https 协议的 URL（需求 1.4）', async () => {
    const html = `
      第01集$https://example.com/valid.m3u8
      第02集$ftp://example.com/invalid.m3u8
      第03集$rtmp://example.com/invalid.m3u8
    `;
    axios.get.mockResolvedValue({ data: html });
    const result = await parser.parse('https://example.com/video.html');
    expect(result.episodes).toHaveLength(1);
    expect(result.episodes[0].url).toBe('https://example.com/valid.m3u8');
  });

  test('应该在请求失败时向上抛出错误（需求 1.6）', async () => {
    const error = new Error('Network error');
    error.response = { status: 503 };
    axios.get.mockRejectedValue(error);
    await expect(parser.parse('https://example.com/video.html'))
      .rejects.toThrow('网络请求失败: HTTP 503');
  });
});

describe('Parser.parse - CSS 选择器回退', () => {
  let parser;

  beforeEach(() => {
    parser = new Parser();
    jest.clearAllMocks();
  });

  test('正则无结果时应回退到 CSS 选择器提取（需求 1.3）', async () => {
    const html = `
      <div class="playlist wbox">
        <input name="copy_ffm3u8[]" value="第01集$https://example.com/video1.m3u8">
        <input name="copy_ffm3u8[]" value="第02集$https://example.com/video2.m3u8">
      </div>
    `;
    axios.get.mockResolvedValue({ data: html });
    const result = await parser.parse('https://example.com/video.html');
    expect(result.episodes).toHaveLength(2);
    expect(result.episodes[0].url).toBe('https://example.com/video1.m3u8');
  });

  test('CSS 选择器应提取 a[href*=".m3u8"] 链接（需求 1.3）', async () => {
    const html = `
      <div class="playlist">
        <a href="https://example.com/ep1.m3u8">第01集</a>
        <a href="https://example.com/ep2.m3u8">第02集</a>
      </div>
    `;
    axios.get.mockResolvedValue({ data: html });
    const result = await parser.parse('https://example.com/video.html');
    expect(result.episodes).toHaveLength(2);
    expect(result.episodes[0]).toEqual({ name: '第01集', url: 'https://example.com/ep1.m3u8' });
  });

  test('正则有结果时不应使用 CSS 选择器', async () => {
    // 页面同时包含正则可匹配内容和 CSS 选择器内容
    const html = `
      第01集$https://example.com/regex.m3u8
      <div class="playlist">
        <a href="https://example.com/css.m3u8">CSS集</a>
      </div>
    `;
    axios.get.mockResolvedValue({ data: html });
    const result = await parser.parse('https://example.com/video.html');
    // 正则优先，只返回正则匹配的结果
    expect(result.episodes).toHaveLength(1);
    expect(result.episodes[0].url).toBe('https://example.com/regex.m3u8');
  });
});

describe('Parser.fetchPage - 各种网络错误码', () => {
  let parser;

  beforeEach(() => {
    parser = new Parser();
    jest.clearAllMocks();
  });

  test('ECONNREFUSED：应抛出包含 "ECONNREFUSED" 的错误', async () => {
    // 模拟连接被拒绝的网络错误
    const error = new Error('connect ECONNREFUSED 127.0.0.1:80');
    error.code = 'ECONNREFUSED';
    axios.get.mockRejectedValue(error);
    await expect(parser.fetchPage('https://example.com/video.html'))
      .rejects.toThrow('ECONNREFUSED');
  });

  test('ENOTFOUND：应抛出包含 "ENOTFOUND" 的错误', async () => {
    // 模拟 DNS 解析失败的网络错误
    const error = new Error('getaddrinfo ENOTFOUND example.com');
    error.code = 'ENOTFOUND';
    axios.get.mockRejectedValue(error);
    await expect(parser.fetchPage('https://example.com/video.html'))
      .rejects.toThrow('ENOTFOUND');
  });

  test('ETIMEDOUT：应抛出包含 "ETIMEDOUT" 的错误', async () => {
    // 模拟连接超时的网络错误
    const error = new Error('connect ETIMEDOUT 1.2.3.4:443');
    error.code = 'ETIMEDOUT';
    axios.get.mockRejectedValue(error);
    await expect(parser.fetchPage('https://example.com/video.html'))
      .rejects.toThrow('ETIMEDOUT');
  });

  test('ECONNRESET：应抛出包含 "ECONNRESET" 的错误', async () => {
    // 模拟连接被重置的网络错误
    const error = new Error('read ECONNRESET');
    error.code = 'ECONNRESET';
    axios.get.mockRejectedValue(error);
    await expect(parser.fetchPage('https://example.com/video.html'))
      .rejects.toThrow('ECONNRESET');
  });

  test('ECONNABORTED（axios 超时）：应抛出包含 "超时" 的错误', async () => {
    // 模拟 axios 超时错误（code 为 ECONNABORTED）
    const error = new Error('timeout of 15000ms exceeded');
    error.code = 'ECONNABORTED';
    axios.get.mockRejectedValue(error);
    await expect(parser.fetchPage('https://example.com/video.html'))
      .rejects.toThrow('超时');
  });

  test('error.message 为空时：应抛出包含 "未知网络错误" 的错误', async () => {
    // 模拟没有 message 的未知错误
    const error = new Error('');
    error.message = '';
    axios.get.mockRejectedValue(error);
    await expect(parser.fetchPage('https://example.com/video.html'))
      .rejects.toThrow('未知网络错误');
  });
});
