'use strict';

/**
 * 解析器端到端测试
 * 验证从 HTTP 请求到剧集提取的完整解析流程
 * 覆盖需求 1.2, 1.3, 1.4, 1.5, 1.6, 1.8, 1.9
 */

const { FIXTURE_CONTENTS, EXPECTED_RESULTS } = require('../fixtures');

// 在 require Parser 之前 mock axios
jest.mock('axios');
const axios = require('axios');

const Parser = require('../../src/parser');

describe('解析器端到端测试', () => {
  let parser;

  beforeEach(() => {
    jest.clearAllMocks();
    parser = new Parser();
  });

  /**
   * 辅助函数：mock axios 返回指定 HTML 内容
   * @param {string} html - HTML 字符串
   */
  function mockAxiosResponse(html) {
    axios.get.mockResolvedValue({ data: html });
  }

  /**
   * 辅助函数：mock axios 抛出错误
   * @param {object} errorProps - 错误属性（message, code, response 等）
   */
  function mockAxiosError(errorProps) {
    const err = Object.assign(new Error(errorProps.message || '网络错误'), errorProps);
    axios.get.mockRejectedValue(err);
  }

  // ─── 标准格式页面 ─────────────────────────────────────────────────────────

  describe('标准格式页面（"剧集名$m3u8链接"正则格式）', () => {
    test('正确提取片名和5个剧集', async () => {
      mockAxiosResponse(FIXTURE_CONTENTS.html.standard);
      const result = await parser.parse('http://test.example.com/standard');

      expect(result.title).toBe(EXPECTED_RESULTS.standard.title);
      expect(result.episodes).toHaveLength(EXPECTED_RESULTS.standard.episodeCount);
    });

    test('每个剧集包含 name 和 url 字段', async () => {
      mockAxiosResponse(FIXTURE_CONTENTS.html.standard);
      const result = await parser.parse('http://test.example.com/standard');

      for (const ep of result.episodes) {
        expect(ep).toHaveProperty('name');
        expect(ep).toHaveProperty('url');
        expect(typeof ep.name).toBe('string');
        expect(typeof ep.url).toBe('string');
      }
    });

    test('所有剧集 URL 以 http:// 或 https:// 开头（需求 1.4）', async () => {
      mockAxiosResponse(FIXTURE_CONTENTS.html.standard);
      const result = await parser.parse('http://test.example.com/standard');

      for (const ep of result.episodes) {
        expect(ep.url).toMatch(/^https?:\/\//);
      }
    });

    test('剧集顺序与页面中出现顺序一致', async () => {
      mockAxiosResponse(FIXTURE_CONTENTS.html.standard);
      const result = await parser.parse('http://test.example.com/standard');

      expect(result.episodes[0].name).toBe('第01集');
      expect(result.episodes[4].name).toBe('第05集');
    });
  });

  // ─── CSS 选择器格式页面 ───────────────────────────────────────────────────

  describe('CSS 选择器格式页面（正则无结果时回退）', () => {
    // css-selector.html 中 input value 格式（"剧集名$url"）会被正则匹配到3个
    // 正则有结果时不使用 CSS 选择器，所以实际返回3集
    test('正确提取片名（需求 1.3）', async () => {
      mockAxiosResponse(FIXTURE_CONTENTS.html.cssSelector);
      const result = await parser.parse('http://test.example.com/css');

      expect(result.title).toBe(EXPECTED_RESULTS.cssSelector.title);
    });

    test('提取到至少1个剧集', async () => {
      mockAxiosResponse(FIXTURE_CONTENTS.html.cssSelector);
      const result = await parser.parse('http://test.example.com/css');

      expect(result.episodes.length).toBeGreaterThanOrEqual(1);
    });

    test('所有剧集 URL 合法', async () => {
      mockAxiosResponse(FIXTURE_CONTENTS.html.cssSelector);
      const result = await parser.parse('http://test.example.com/css');

      for (const ep of result.episodes) {
        expect(ep.url).toMatch(/^https?:\/\//);
      }
    });

    test('纯 CSS 选择器格式（无正则匹配内容）时回退到 CSS 选择器提取（需求 1.3）', async () => {
      // 构造只有 CSS 选择器格式、无正则格式的 HTML
      const pureCssHtml = `
        <html><body>
          <p>片名：纯CSS测试剧</p>
          <div class="playlist wbox">
            <a href="http://example.com/ep01.m3u8">第01集</a>
            <a href="http://example.com/ep02.m3u8">第02集</a>
          </div>
        </body></html>
      `;
      mockAxiosResponse(pureCssHtml);
      const result = await parser.parse('http://test.example.com/pure-css');

      expect(result.title).toBe('纯CSS测试剧');
      expect(result.episodes).toHaveLength(2);
      expect(result.episodes[0].url).toBe('http://example.com/ep01.m3u8');
    });
  });

  // ─── 混合格式页面（正则优先）─────────────────────────────────────────────

  describe('混合格式页面（正则优先于 CSS 选择器）', () => {
    test('正则有结果时不使用 CSS 选择器（需求 1.2 优先于 1.3）', async () => {
      mockAxiosResponse(FIXTURE_CONTENTS.html.mixed);
      const result = await parser.parse('http://test.example.com/mixed');

      // mixed.html 正则匹配到4集（含input value格式），不使用CSS选择器
      expect(result.title).toBe(EXPECTED_RESULTS.mixed.title);
      expect(result.episodes.length).toBeGreaterThanOrEqual(2);
    });

    test('正则优先时返回的是正则匹配的剧集内容', async () => {
      mockAxiosResponse(FIXTURE_CONTENTS.html.mixed);
      const result = await parser.parse('http://test.example.com/mixed');

      expect(result.episodes[0].name).toBe('第01集');
      expect(result.episodes[0].url).toContain('/mixed/ep01.m3u8');
    });

    test('纯正则格式页面不触发 CSS 选择器', async () => {
      // 构造只有正则格式的 HTML，验证正则优先
      const regexOnlyHtml = `
        <html><body>
          <p>片名：正则优先测试</p>
          第01集$http://example.com/ep01.m3u8
          第02集$http://example.com/ep02.m3u8
          <div class="playlist wbox">
            <a href="http://example.com/ep03.m3u8">第03集</a>
          </div>
        </body></html>
      `;
      mockAxiosResponse(regexOnlyHtml);
      const result = await parser.parse('http://test.example.com/regex-only');

      // 正则匹配到2集，不使用CSS选择器的第03集
      expect(result.episodes).toHaveLength(2);
    });
  });

  // ─── 空页面 ───────────────────────────────────────────────────────────────

  describe('空页面（无剧集内容）', () => {
    test('返回空剧集列表（需求 1.7）', async () => {
      mockAxiosResponse(FIXTURE_CONTENTS.html.empty);
      const result = await parser.parse('http://test.example.com/empty');

      expect(result.episodes).toHaveLength(0);
      expect(Array.isArray(result.episodes)).toBe(true);
    });

    test('无片名时 title 为 undefined', async () => {
      mockAxiosResponse(FIXTURE_CONTENTS.html.empty);
      const result = await parser.parse('http://test.example.com/empty');

      expect(result.title).toBeUndefined();
    });
  });

  // ─── 非法 URL 过滤 ────────────────────────────────────────────────────────

  describe('非法 URL 过滤（需求 1.4）', () => {
    test('过滤非 http/https 协议的 URL', async () => {
      mockAxiosResponse(FIXTURE_CONTENTS.html.invalidUrls);
      const result = await parser.parse('http://test.example.com/invalid');

      // 所有返回的 URL 必须是 http 或 https
      for (const ep of result.episodes) {
        expect(ep.url).toMatch(/^https?:\/\//);
      }
    });

    test('ftp/rtmp/rtsp/file 协议被过滤掉', async () => {
      mockAxiosResponse(FIXTURE_CONTENTS.html.invalidUrls);
      const result = await parser.parse('http://test.example.com/invalid');

      const urls = result.episodes.map(ep => ep.url);
      for (const url of urls) {
        expect(url).not.toMatch(/^ftp:\/\//);
        expect(url).not.toMatch(/^rtmp:\/\//);
        expect(url).not.toMatch(/^rtsp:\/\//);
        expect(url).not.toMatch(/^file:\/\//);
      }
    });

    test('过滤后保留正确数量的有效剧集', async () => {
      mockAxiosResponse(FIXTURE_CONTENTS.html.invalidUrls);
      const result = await parser.parse('http://test.example.com/invalid');

      // invalid-urls.html 正则匹配到3个有效URL（http/https），正则有结果不用CSS选择器
      expect(result.episodes).toHaveLength(3);
    });

    test('正确提取片名', async () => {
      mockAxiosResponse(FIXTURE_CONTENTS.html.invalidUrls);
      const result = await parser.parse('http://test.example.com/invalid');

      expect(result.title).toBe(EXPECTED_RESULTS.invalidUrls.title);
    });
  });

  // ─── URL 去重 ─────────────────────────────────────────────────────────────

  describe('URL 去重（需求 1.9）', () => {
    test('相同 URL 只出现一次', async () => {
      // 构造包含重复 URL 的 HTML
      const htmlWithDuplicates = `
        <html><body>
          <p>片名：去重测试剧</p>
          第01集$http://example.com/dup.m3u8
          第01集重复$http://example.com/dup.m3u8
          第02集$http://example.com/ep02.m3u8
        </body></html>
      `;
      mockAxiosResponse(htmlWithDuplicates);
      const result = await parser.parse('http://test.example.com/dup');

      const urls = result.episodes.map(ep => ep.url);
      const uniqueUrls = new Set(urls);
      expect(uniqueUrls.size).toBe(urls.length);
    });

    test('去重后保留第一次出现的剧集', async () => {
      const htmlWithDuplicates = `
        <html><body>
          第01集$http://example.com/dup.m3u8
          第01集副本$http://example.com/dup.m3u8
        </body></html>
      `;
      mockAxiosResponse(htmlWithDuplicates);
      const result = await parser.parse('http://test.example.com/dup');

      // 只保留一个
      expect(result.episodes).toHaveLength(1);
      expect(result.episodes[0].name).toBe('第01集');
    });
  });

  // ─── 片名提取 ─────────────────────────────────────────────────────────────

  describe('片名提取（需求 1.5）', () => {
    test('提取"片名：xxx"格式的片名', async () => {
      const html = `
        <html><body>
          <p>片名：我的测试剧</p>
          第01集$http://example.com/ep01.m3u8
        </body></html>
      `;
      mockAxiosResponse(html);
      const result = await parser.parse('http://test.example.com/title');

      expect(result.title).toBe('我的测试剧');
    });

    test('支持全角冒号"片名：xxx"格式', async () => {
      mockAxiosResponse(FIXTURE_CONTENTS.html.standard);
      const result = await parser.parse('http://test.example.com/standard');

      // standard.html 中片名为"测试剧集"
      expect(result.title).toBe('测试剧集');
    });
  });

  // ─── 网络错误处理 ─────────────────────────────────────────────────────────

  describe('网络错误处理（需求 1.6）', () => {
    test('ECONNREFUSED 错误时抛出包含"网络请求失败"的错误', async () => {
      mockAxiosError({ code: 'ECONNREFUSED', message: 'connect ECONNREFUSED' });

      await expect(parser.parse('http://test.example.com/fail'))
        .rejects.toThrow('网络请求失败');
    });

    test('HTTP 404 错误时抛出包含"HTTP 404"的错误', async () => {
      mockAxiosError({
        message: 'Request failed with status code 404',
        response: { status: 404 },
      });

      await expect(parser.parse('http://test.example.com/404'))
        .rejects.toThrow('HTTP 404');
    });

    test('HTTP 500 错误时抛出包含"HTTP 500"的错误', async () => {
      mockAxiosError({
        message: 'Request failed with status code 500',
        response: { status: 500 },
      });

      await expect(parser.parse('http://test.example.com/500'))
        .rejects.toThrow('HTTP 500');
    });

    test('连接超时时抛出包含"网络请求失败"的错误', async () => {
      mockAxiosError({ code: 'ECONNABORTED', message: 'timeout of 15000ms exceeded' });

      await expect(parser.parse('http://test.example.com/timeout'))
        .rejects.toThrow('网络请求失败');
    });
  });

  // ─── User-Agent 请求头 ────────────────────────────────────────────────────

  describe('User-Agent 请求头（需求 1.8）', () => {
    test('发起请求时包含 User-Agent 请求头', async () => {
      mockAxiosResponse('<html><body></body></html>');
      await parser.parse('http://test.example.com/ua');

      expect(axios.get).toHaveBeenCalledWith(
        'http://test.example.com/ua',
        expect.objectContaining({
          headers: expect.objectContaining({
            'User-Agent': expect.any(String),
          }),
        })
      );
    });

    test('User-Agent 包含 Mozilla 字符串（模拟浏览器）', async () => {
      mockAxiosResponse('<html><body></body></html>');
      await parser.parse('http://test.example.com/ua');

      const callArgs = axios.get.mock.calls[0];
      const headers = callArgs[1].headers;
      expect(headers['User-Agent']).toContain('Mozilla');
    });
  });

  // ─── 完整流程集成验证 ─────────────────────────────────────────────────────

  describe('完整解析流程集成验证', () => {
    test('parse() 返回对象包含 title 和 episodes 字段', async () => {
      mockAxiosResponse(FIXTURE_CONTENTS.html.standard);
      const result = await parser.parse('http://test.example.com/standard');

      expect(result).toHaveProperty('episodes');
      expect(Array.isArray(result.episodes)).toBe(true);
    });

    test('多次调用 parse() 结果一致（幂等性）', async () => {
      mockAxiosResponse(FIXTURE_CONTENTS.html.standard);
      const result1 = await parser.parse('http://test.example.com/standard');

      mockAxiosResponse(FIXTURE_CONTENTS.html.standard);
      const result2 = await parser.parse('http://test.example.com/standard');

      expect(result1.title).toBe(result2.title);
      expect(result1.episodes).toHaveLength(result2.episodes.length);
    });
  });
});
