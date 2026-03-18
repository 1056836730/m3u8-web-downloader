/**
 * 单元测试：页面解析提取器
 */

const {
  extractByRegex,
  extractBySelector,
  extractTitle,
  isValidUrl,
  validateAndDeduplicate
} = require('../../src/parser/extractors');

describe('extractByRegex', () => {
  test('应该提取标准格式的剧集（剧集名$m3u8链接）', () => {
    const html = `
      第01集$https://example.com/video1.m3u8
      第02集$http://example.com/video2.m3u8
    `;
    
    const result = extractByRegex(html);
    
    expect(result).toHaveLength(2);
    expect(result[0]).toEqual({
      name: '第01集',
      url: 'https://example.com/video1.m3u8'
    });
    expect(result[1]).toEqual({
      name: '第02集',
      url: 'http://example.com/video2.m3u8'
    });
  });

  test('应该处理包含查询参数的 m3u8 URL', () => {
    const html = '第01集$https://example.com/video.m3u8?token=abc123&expires=1234567890';
    
    const result = extractByRegex(html);
    
    expect(result).toHaveLength(1);
    expect(result[0].url).toBe('https://example.com/video.m3u8?token=abc123&expires=1234567890');
  });

  test('应该返回空数组当没有匹配时', () => {
    const html = '<div>没有任何剧集信息</div>';
    
    const result = extractByRegex(html);
    
    expect(result).toEqual([]);
  });

  test('应该忽略不包含 m3u8 的内容', () => {
    const html = '第01集$https://example.com/video.mp4';
    
    const result = extractByRegex(html);
    
    expect(result).toEqual([]);
  });
});

describe('extractBySelector', () => {
  test('应该从 input[name="copy_ffm3u8[]"] 提取剧集', () => {
    const html = `
      <div class="playlist wbox">
        <input name="copy_ffm3u8[]" value="第01集$https://example.com/video1.m3u8">
        <input name="copy_ffm3u8[]" value="第02集$https://example.com/video2.m3u8">
      </div>
    `;
    
    const result = extractBySelector(html);
    
    expect(result).toHaveLength(2);
    expect(result[0]).toEqual({
      name: '第01集',
      url: 'https://example.com/video1.m3u8'
    });
  });

  test('应该从 a[href*=".m3u8"] 提取剧集', () => {
    const html = `
      <div class="playlist">
        <a href="https://example.com/video1.m3u8">第01集</a>
        <a href="https://example.com/video2.m3u8">第02集</a>
      </div>
    `;
    
    const result = extractBySelector(html);
    
    expect(result).toHaveLength(2);
    expect(result[0]).toEqual({
      name: '第01集',
      url: 'https://example.com/video1.m3u8'
    });
  });

  test('应该处理 input value 直接是 URL 的情况', () => {
    const html = `
      <div class="playlist">
        <input name="copy_ffm3u8[]" value="https://example.com/video.m3u8">
      </div>
    `;
    
    const result = extractBySelector(html);
    
    expect(result).toHaveLength(1);
    expect(result[0].url).toBe('https://example.com/video.m3u8');
    expect(result[0].name).toMatch(/^剧集\d+$/);
  });

  test('应该处理链接文本为空的情况', () => {
    const html = `
      <div class="playlist">
        <a href="https://example.com/video.m3u8"></a>
      </div>
    `;
    
    const result = extractBySelector(html);
    
    expect(result).toHaveLength(1);
    expect(result[0].name).toMatch(/^剧集\d+$/);
  });

  test('应该返回空数组当没有 playlist 容器时', () => {
    const html = '<div>没有 playlist 容器</div>';
    
    const result = extractBySelector(html);
    
    expect(result).toEqual([]);
  });

  test('应该支持多种 playlist 类名变体', () => {
    const html = `
      <div class="playlist-container">
        <input name="copy_ffm3u8[]" value="第01集$https://example.com/video1.m3u8">
      </div>
      <div class="video-playlist">
        <input name="copy_ffm3u8[]" value="第02集$https://example.com/video2.m3u8">
      </div>
    `;
    
    const result = extractBySelector(html);
    
    expect(result).toHaveLength(2);
  });
});

describe('extractTitle', () => {
  test('应该提取中文冒号格式的片名', () => {
    const html = '<div>片名：测试电影</div>';
    
    const result = extractTitle(html);
    
    expect(result).toBe('测试电影');
  });

  test('应该提取英文冒号格式的片名', () => {
    const html = '<div>片名: 测试电影</div>';
    
    const result = extractTitle(html);
    
    expect(result).toBe('测试电影');
  });

  test('应该处理片名前后的空格', () => {
    const html = '<div>片名：  测试电影  </div>';
    
    const result = extractTitle(html);
    
    expect(result).toBe('测试电影');
  });

  test('应该返回 null 当没有片名时', () => {
    const html = '<div>没有片名信息</div>';
    
    const result = extractTitle(html);
    
    expect(result).toBeNull();
  });
});

describe('isValidUrl', () => {
  test('应该接受 http 协议的 URL', () => {
    expect(isValidUrl('http://example.com/video.m3u8')).toBe(true);
  });

  test('应该接受 https 协议的 URL', () => {
    expect(isValidUrl('https://example.com/video.m3u8')).toBe(true);
  });

  test('应该拒绝 ftp 协议的 URL', () => {
    expect(isValidUrl('ftp://example.com/video.m3u8')).toBe(false);
  });

  test('应该拒绝相对路径', () => {
    expect(isValidUrl('/video.m3u8')).toBe(false);
  });

  test('应该拒绝空字符串', () => {
    expect(isValidUrl('')).toBe(false);
  });

  test('应该拒绝 null 和 undefined', () => {
    expect(isValidUrl(null)).toBe(false);
    expect(isValidUrl(undefined)).toBe(false);
  });
});

describe('validateAndDeduplicate', () => {
  test('应该去除重复的 URL', () => {
    const episodes = [
      { name: '第01集', url: 'https://example.com/video.m3u8' },
      { name: '第01集（重复）', url: 'https://example.com/video.m3u8' },
      { name: '第02集', url: 'https://example.com/video2.m3u8' }
    ];
    
    const result = validateAndDeduplicate(episodes);
    
    expect(result).toHaveLength(2);
    expect(result[0].name).toBe('第01集');
    expect(result[1].name).toBe('第02集');
  });

  test('应该过滤掉非法 URL', () => {
    const episodes = [
      { name: '第01集', url: 'https://example.com/video.m3u8' },
      { name: '第02集', url: 'ftp://example.com/video.m3u8' },
      { name: '第03集', url: '/relative/path.m3u8' }
    ];
    
    const result = validateAndDeduplicate(episodes);
    
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe('第01集');
  });

  test('应该同时去重和过滤', () => {
    const episodes = [
      { name: '第01集', url: 'https://example.com/video.m3u8' },
      { name: '第01集（重复）', url: 'https://example.com/video.m3u8' },
      { name: '第02集', url: 'ftp://example.com/video.m3u8' },
      { name: '第03集', url: 'https://example.com/video3.m3u8' }
    ];
    
    const result = validateAndDeduplicate(episodes);
    
    expect(result).toHaveLength(2);
    expect(result[0].name).toBe('第01集');
    expect(result[1].name).toBe('第03集');
  });

  test('应该返回空数组当所有剧集都无效时', () => {
    const episodes = [
      { name: '第01集', url: 'ftp://example.com/video.m3u8' },
      { name: '第02集', url: '/relative/path.m3u8' }
    ];
    
    const result = validateAndDeduplicate(episodes);
    
    expect(result).toEqual([]);
  });

  test('应该保持原始顺序', () => {
    const episodes = [
      { name: '第03集', url: 'https://example.com/video3.m3u8' },
      { name: '第01集', url: 'https://example.com/video1.m3u8' },
      { name: '第02集', url: 'https://example.com/video2.m3u8' }
    ];
    
    const result = validateAndDeduplicate(episodes);
    
    expect(result).toHaveLength(3);
    expect(result[0].name).toBe('第03集');
    expect(result[1].name).toBe('第01集');
    expect(result[2].name).toBe('第02集');
  });
});

describe('extractBySelector - 补充场景', () => {
  test('input value 包含 .m3u8 但为相对路径时应被忽略', () => {
    // relative/path.m3u8 既不是 $ 分隔格式也不是 http/https URL，应被忽略
    const html = `
      <div class="playlist">
        <input name="copy_ffm3u8[]" value="relative/path.m3u8">
      </div>
    `;

    const result = extractBySelector(html);

    expect(result).toEqual([]);
  });

  test('同时包含 input 和 a 链接的容器：两者都应被提取', () => {
    // 容器中同时有 input 和 a 标签，两种来源都应被提取
    const html = `
      <div class="playlist">
        <input name="copy_ffm3u8[]" value="第01集$https://example.com/video1.m3u8">
        <a href="https://example.com/video2.m3u8">第02集</a>
      </div>
    `;

    const result = extractBySelector(html);

    expect(result).toHaveLength(2);
    expect(result[0]).toEqual({ name: '第01集', url: 'https://example.com/video1.m3u8' });
    expect(result[1]).toEqual({ name: '第02集', url: 'https://example.com/video2.m3u8' });
  });

  test('应正确识别 .playlist.wbox.ffm3u8 类名的容器', () => {
    // 类名同时包含 playlist、wbox、ffm3u8 的容器应被正确匹配
    const html = `
      <div class="playlist wbox ffm3u8">
        <input name="copy_ffm3u8[]" value="第01集$https://example.com/video1.m3u8">
        <input name="copy_ffm3u8[]" value="第02集$https://example.com/video2.m3u8">
      </div>
    `;

    const result = extractBySelector(html);

    expect(result).toHaveLength(2);
    expect(result[0].url).toBe('https://example.com/video1.m3u8');
    expect(result[1].url).toBe('https://example.com/video2.m3u8');
  });
});
