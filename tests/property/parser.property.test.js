/**
 * 属性测试：页面解析器
 * Feature: m3u8-web-downloader
 *
 * 属性 1：HTML 解析提取完整性 (需求 1.2, 1.3, 1.4, 1.9)
 * 属性 2：HTTP 请求头正确性 (需求 1.8)
 * 属性 3：片名提取正确性 (需求 1.5)
 */

'use strict';

const fc = require('fast-check');
const {
  extractByRegex,
  extractBySelector,
  extractTitle,
  validateAndDeduplicate
} = require('../../src/parser/extractors');
const axios = require('axios');
const Parser = require('../../src/parser/index');

jest.mock('axios');

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

/** 合法的 m3u8 URL（http 或 https） */
const validM3u8Url = fc.tuple(
  fc.constantFrom('http', 'https'),
  fc.stringMatching(/^[a-z]{3,10}$/),
  fc.stringMatching(/^[a-z0-9]{1,20}$/)
).map(([proto, host, path]) => `${proto}://${host}.example.com/${path}.m3u8`);

/** 非法 URL（非 http/https 协议，或相对路径） */
const invalidUrl = fc.constantFrom(
  'ftp://example.com/video.m3u8',
  'rtmp://example.com/video.m3u8',
  '/relative/path.m3u8',
  'file:///local/video.m3u8',
  ''
);

/** 剧集名（不含 $ 和空白字符） */
const episodeName = fc.stringMatching(/^[^\s$]{1,20}$/);

/** 合法的目标 URL（用于测试 HTTP 请求头） */
const targetUrl = fc.tuple(
  fc.constantFrom('http', 'https'),
  fc.stringMatching(/^[a-z]{3,10}$/)
).map(([proto, host]) => `${proto}://${host}.example.com/video.html`);

// ---------------------------------------------------------------------------
// 属性 1：HTML 解析提取完整性
// ---------------------------------------------------------------------------

describe('属性 1：HTML 解析提取完整性 (需求 1.2, 1.3, 1.4, 1.9)', () => {
  test('Property 1a: 正则提取后去重结果不含重复 URL', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(episodeName, validM3u8Url), { minLength: 1, maxLength: 20 }),
        (pairs) => {
          const html = pairs.map(([n, u]) => `${n}$${u}`).join('\n');
          const raw = extractByRegex(html);
          const deduped = validateAndDeduplicate(raw);
          const urls = deduped.map(e => e.url);
          return new Set(urls).size === urls.length;
        }
      ),
      { numRuns: 100 }
    );
  });

  test('Property 1b: 正则提取后经校验的结果只含合法 URL', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(episodeName, validM3u8Url), { minLength: 1, maxLength: 20 }),
        (pairs) => {
          const html = pairs.map(([n, u]) => `${n}$${u}`).join('\n');
          const raw = extractByRegex(html);
          const deduped = validateAndDeduplicate(raw);
          return deduped.every(e =>
            e.url.startsWith('http://') || e.url.startsWith('https://')
          );
        }
      ),
      { numRuns: 100 }
    );
  });

  test('Property 1c: 非法 URL 经校验后被完全过滤', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(episodeName, invalidUrl), { minLength: 1, maxLength: 10 }),
        (pairs) => {
          const episodes = pairs.map(([name, url]) => ({ name, url }));
          const result = validateAndDeduplicate(episodes);
          return result.length === 0;
        }
      ),
      { numRuns: 100 }
    );
  });

  test('Property 1d: 混合输入结果只含合法且不重复的 URL', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(episodeName, validM3u8Url), { minLength: 1, maxLength: 10 }),
        fc.array(fc.tuple(episodeName, invalidUrl), { minLength: 0, maxLength: 5 }),
        (validPairs, invalidPairs) => {
          const all = [
            ...validPairs.map(([n, u]) => ({ name: n, url: u })),
            ...invalidPairs.map(([n, u]) => ({ name: n, url: u }))
          ];
          const result = validateAndDeduplicate(all);
          const urls = result.map(e => e.url);
          const allValid = result.every(e =>
            e.url.startsWith('http://') || e.url.startsWith('https://')
          );
          const noDuplicates = new Set(urls).size === urls.length;
          return allValid && noDuplicates;
        }
      ),
      { numRuns: 100 }
    );
  });

  test('Property 1e: validateAndDeduplicate 是幂等的', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.tuple(episodeName, fc.oneof(validM3u8Url, invalidUrl)),
          { minLength: 0, maxLength: 15 }
        ),
        (pairs) => {
          const episodes = pairs.map(([name, url]) => ({ name, url }));
          const once = validateAndDeduplicate(episodes);
          const twice = validateAndDeduplicate(once);
          return JSON.stringify(once) === JSON.stringify(twice);
        }
      ),
      { numRuns: 100 }
    );
  });

  test('Property 1f: validateAndDeduplicate 保持首次出现顺序', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(episodeName, validM3u8Url), { minLength: 2, maxLength: 15 }),
        (pairs) => {
          // 仅保留 URL 首次出现的条目
          const uniquePairs = pairs.filter(
            ([, url], idx) => pairs.findIndex(([, u]) => u === url) === idx
          );
          if (uniquePairs.length < 2) return true;

          const episodes = uniquePairs.map(([name, url]) => ({ name, url }));
          const result = validateAndDeduplicate(episodes);
          const resultUrls = result.map(e => e.url);
          const inputUrls = uniquePairs.map(([, u]) => u);
          return JSON.stringify(resultUrls) === JSON.stringify(inputUrls);
        }
      ),
      { numRuns: 100 }
    );
  });

  test('Property 1g: CSS 选择器提取后去重结果不含重复 URL', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(episodeName, validM3u8Url), { minLength: 1, maxLength: 10 }),
        (pairs) => {
          const inputs = pairs
            .map(([n, u]) => `<input name="copy_ffm3u8[]" value="${n}$${u}">`)
            .join('\n');
          const html = `<div class="playlist wbox">\n${inputs}\n</div>`;
          const raw = extractBySelector(html);
          const deduped = validateAndDeduplicate(raw);
          const urls = deduped.map(e => e.url);
          return new Set(urls).size === urls.length;
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// 属性 2：HTTP 请求头正确性
// ---------------------------------------------------------------------------

describe('属性 2：HTTP 请求头正确性 (需求 1.8)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('Property 2a: 对任意目标 URL 发起请求时必须携带非空 User-Agent 头', () => {
    fc.assert(
      fc.property(targetUrl, (url) => {
        axios.get.mockResolvedValue({ data: '<html></html>' });
        const parser = new Parser();
        // 同步检查 axios.get 调用参数（mock 是同步注册的）
        parser.fetchPage(url);
        const calls = axios.get.mock.calls;
        if (calls.length === 0) return false;
        const [, config] = calls[0];
        jest.clearAllMocks();
        return (
          config &&
          config.headers &&
          typeof config.headers['User-Agent'] === 'string' &&
          config.headers['User-Agent'].length > 0
        );
      }),
      { numRuns: 100 }
    );
  });

  test('Property 2b: User-Agent 应模拟浏览器标识（含 Mozilla 或常见浏览器名）', () => {
    fc.assert(
      fc.property(targetUrl, (url) => {
        axios.get.mockResolvedValue({ data: '<html></html>' });
        const parser = new Parser();
        parser.fetchPage(url);
        const calls = axios.get.mock.calls;
        if (calls.length === 0) return false;
        const [, config] = calls[0];
        jest.clearAllMocks();
        const ua = (config && config.headers && config.headers['User-Agent']) || '';
        return /Mozilla|Chrome|Firefox|Safari|Edge/i.test(ua);
      }),
      { numRuns: 100 }
    );
  });

  test('Property 2c: 每次请求使用相同的 User-Agent（不随 URL 变化）', () => {
    fc.assert(
      fc.property(
        fc.tuple(targetUrl, targetUrl),
        ([url1, url2]) => {
          axios.get.mockResolvedValue({ data: '<html></html>' });
          const parser = new Parser();
          parser.fetchPage(url1);
          const ua1 = axios.get.mock.calls[0]?.[1]?.headers?.['User-Agent'];
          jest.clearAllMocks();

          parser.fetchPage(url2);
          const ua2 = axios.get.mock.calls[0]?.[1]?.headers?.['User-Agent'];
          jest.clearAllMocks();

          return ua1 === ua2;
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// 属性 3：片名提取正确性
// ---------------------------------------------------------------------------

describe('属性 3：片名提取正确性 (需求 1.5)', () => {
  /** 合法片名：不含换行、< > 字符，且 trim 后非空 */
  const titleText = fc.stringMatching(/^[^\n\r<>]{1,30}$/).filter(
    s => s.trim().length > 0
  );

  test('Property 3a: 包含"片名：xxx"（中文冒号）时应提取出正确片名', () => {
    fc.assert(
      fc.property(titleText, (title) => {
        const html = `<div>片名：${title}</div>`;
        const result = extractTitle(html);
        return result === title.trim();
      }),
      { numRuns: 100 }
    );
  });

  test('Property 3b: 包含"片名: xxx"（英文冒号）时应提取出正确片名', () => {
    fc.assert(
      fc.property(titleText, (title) => {
        const html = `<div>片名: ${title}</div>`;
        const result = extractTitle(html);
        return result === title.trim();
      }),
      { numRuns: 100 }
    );
  });

  test('Property 3c: 不含片名格式的 HTML 应返回 null', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 0, maxLength: 100 }).filter(
          s => !s.includes('片名')
        ),
        (html) => {
          return extractTitle(html) === null;
        }
      ),
      { numRuns: 100 }
    );
  });

  test('Property 3d: 提取的片名不含前后空白字符', () => {
    fc.assert(
      fc.property(titleText, (title) => {
        const html = `片名：${title}`;
        const result = extractTitle(html);
        if (result === null) return true;
        return result === result.trim();
      }),
      { numRuns: 100 }
    );
  });

  test('Property 3e: 片名提取是确定性的（相同输入产生相同输出）', () => {
    fc.assert(
      fc.property(titleText, (title) => {
        const html = `片名：${title}`;
        return extractTitle(html) === extractTitle(html);
      }),
      { numRuns: 100 }
    );
  });
});
