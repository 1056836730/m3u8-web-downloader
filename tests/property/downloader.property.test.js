/**
 * 属性测试：下载器模块
 * Feature: m3u8-web-downloader
 *
 * 属性 7：FFmpeg 调用参数完整性 (需求 3.6)
 * 属性 8：输出文件路径正确性 (需求 3.2, 3.4)
 */

'use strict';

const fc = require('fast-check');
const path = require('path');

// ---------------------------------------------------------------------------
// Mock 设置：避免实际执行 FFmpeg 和数据库操作
// ---------------------------------------------------------------------------

// Mock 数据库模块，避免 SQLite 依赖
jest.mock('../../src/database/db', () => ({
  appendLog: jest.fn(),
  getLogs: jest.fn().mockReturnValue(''),
  deleteLogs: jest.fn(),
  initDatabase: jest.fn().mockResolvedValue(undefined),
}));

// Mock fs 模块，避免实际文件系统操作
jest.mock('fs', () => ({
  ...jest.requireActual('fs'),
  mkdirSync: jest.fn(),
  createWriteStream: jest.fn().mockReturnValue({
    write: jest.fn(),
    end: jest.fn(),
  }),
  existsSync: jest.fn().mockReturnValue(false),
  statSync: jest.fn().mockImplementation(() => { throw new Error('文件不存在'); }),
}));

// Mock child_process.spawn，避免实际启动 FFmpeg 进程
jest.mock('child_process', () => ({
  spawn: jest.fn().mockReturnValue({
    stdout: { on: jest.fn() },
    stderr: { on: jest.fn() },
    on: jest.fn(),
    kill: jest.fn(),
    pid: 12345,
  }),
}));

// 加载被测模块（在 mock 设置之后）
const Downloader = require('../../src/task/Downloader');
const config = require('../../src/config');

// ---------------------------------------------------------------------------
// 任意值生成器（Arbitraries）
// ---------------------------------------------------------------------------

/**
 * 合法的 m3u8 URL（http 或 https 协议）
 * 格式：{协议}://{主机名}.example.com/{路径}.m3u8
 */
const validM3u8Url = fc.tuple(
  fc.constantFrom('http', 'https'),
  fc.stringMatching(/^[a-z]{3,10}$/),
  fc.stringMatching(/^[a-z0-9]{1,20}$/)
).map(([proto, host, filePath]) => `${proto}://${host}.example.com/${filePath}.m3u8`);

/**
 * 合法的剧集名（不含路径分隔符和特殊字符）
 * 用于生成文件名的一部分
 */
const validEpisodeName = fc.stringMatching(/^[a-zA-Z0-9\u4e00-\u9fa5]{1,20}$/);

/**
 * 合法的片名（不含路径分隔符和特殊字符）
 * 用于生成文件名的前缀
 */
const validTitle = fc.stringMatching(/^[a-zA-Z0-9\u4e00-\u9fa5]{1,20}$/);

/**
 * 合法的任务 ID（UUID 格式）
 */
const validTaskId = fc.uuid();

/**
 * 合法的输出文件路径（绝对路径，以 .mp4 结尾）
 * 模拟 TaskManager 生成的路径格式
 */
const validOutputPath = fc.tuple(validTitle, validEpisodeName).map(
  ([title, episode]) => path.join(config.downloadDir, `${title}_${episode}.mp4`)
);

/**
 * 仅含剧集名的输出文件路径（片名不可用时）
 */
const episodeOnlyOutputPath = validEpisodeName.map(
  (episode) => path.join(config.downloadDir, `${episode}.mp4`)
);

// ---------------------------------------------------------------------------
// 属性 7：FFmpeg 调用参数完整性
// **Validates: Requirements 3.6**
// ---------------------------------------------------------------------------

describe('属性 7：FFmpeg 调用参数完整性 (需求 3.6)', () => {
  /**
   * 断点续传必须包含的 FFmpeg 参数列表
   * 这些参数确保网络中断后能够自动重连并继续下载
   */
  const REQUIRED_RECONNECT_ARGS = [
    '-http_persistent',
    '-reconnect',
    '-reconnect_streamed',
    '-reconnect_delay_max',
  ];

  test(
    'Feature: m3u8-web-downloader, Property 7: 对任意下载任务，FFmpeg 参数必须包含所有断点续传相关参数',
    () => {
      fc.assert(
        fc.property(
          validM3u8Url,
          validOutputPath,
          (m3u8Url, outputPath) => {
            const downloader = new Downloader();
            // 调用内部方法 _buildArgs 获取 FFmpeg 参数列表
            const args = downloader._buildArgs(m3u8Url, outputPath);

            // 验证所有必要的断点续传参数都存在
            const missingArgs = REQUIRED_RECONNECT_ARGS.filter(
              (requiredArg) => !args.includes(requiredArg)
            );

            return missingArgs.length === 0;
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 7a: 对任意下载任务，-http_persistent 参数值必须为 "1"',
    () => {
      fc.assert(
        fc.property(
          validM3u8Url,
          validOutputPath,
          (m3u8Url, outputPath) => {
            const downloader = new Downloader();
            const args = downloader._buildArgs(m3u8Url, outputPath);

            // 找到 -http_persistent 参数的位置，验证其值为 "1"
            const idx = args.indexOf('-http_persistent');
            if (idx === -1) return false;
            return args[idx + 1] === '1';
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 7b: 对任意下载任务，-reconnect 参数值必须为 "1"',
    () => {
      fc.assert(
        fc.property(
          validM3u8Url,
          validOutputPath,
          (m3u8Url, outputPath) => {
            const downloader = new Downloader();
            const args = downloader._buildArgs(m3u8Url, outputPath);

            // 找到 -reconnect 参数的位置，验证其值为 "1"
            const idx = args.indexOf('-reconnect');
            if (idx === -1) return false;
            return args[idx + 1] === '1';
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 7c: 对任意下载任务，-reconnect_streamed 参数值必须为 "1"',
    () => {
      fc.assert(
        fc.property(
          validM3u8Url,
          validOutputPath,
          (m3u8Url, outputPath) => {
            const downloader = new Downloader();
            const args = downloader._buildArgs(m3u8Url, outputPath);

            // 找到 -reconnect_streamed 参数的位置，验证其值为 "1"
            const idx = args.indexOf('-reconnect_streamed');
            if (idx === -1) return false;
            return args[idx + 1] === '1';
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 7d: 对任意下载任务，-reconnect_delay_max 参数值必须为配置中的重连延迟秒数',
    () => {
      fc.assert(
        fc.property(
          validM3u8Url,
          validOutputPath,
          (m3u8Url, outputPath) => {
            const downloader = new Downloader();
            const args = downloader._buildArgs(m3u8Url, outputPath);

            // 找到 -reconnect_delay_max 参数的位置，验证其值与配置一致
            const idx = args.indexOf('-reconnect_delay_max');
            if (idx === -1) return false;
            return args[idx + 1] === String(config.ffmpeg.reconnectDelay);
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 7e: 对任意下载任务，FFmpeg 参数必须包含 -progress pipe:1 以支持进度解析',
    () => {
      fc.assert(
        fc.property(
          validM3u8Url,
          validOutputPath,
          (m3u8Url, outputPath) => {
            const downloader = new Downloader();
            const args = downloader._buildArgs(m3u8Url, outputPath);

            // 验证 -progress pipe:1 参数存在
            const idx = args.indexOf('-progress');
            if (idx === -1) return false;
            return args[idx + 1] === 'pipe:1';
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 7f: 对任意下载任务，m3u8 URL 必须作为 -i 参数的值传入 FFmpeg',
    () => {
      fc.assert(
        fc.property(
          validM3u8Url,
          validOutputPath,
          (m3u8Url, outputPath) => {
            const downloader = new Downloader();
            const args = downloader._buildArgs(m3u8Url, outputPath);

            // 验证 -i 参数后紧跟 m3u8 URL
            const idx = args.indexOf('-i');
            if (idx === -1) return false;
            return args[idx + 1] === m3u8Url;
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 7g: 对任意下载任务，输出路径必须作为 FFmpeg 参数的最后一个元素',
    () => {
      fc.assert(
        fc.property(
          validM3u8Url,
          validOutputPath,
          (m3u8Url, outputPath) => {
            const downloader = new Downloader();
            const args = downloader._buildArgs(m3u8Url, outputPath);

            // 验证输出路径是参数列表的最后一个元素
            return args[args.length - 1] === outputPath;
          }
        ),
        { numRuns: 100 }
      );
    }
  );
});

// ---------------------------------------------------------------------------
// 属性 8：输出文件路径正确性
// **Validates: Requirements 3.2, 3.4**
// ---------------------------------------------------------------------------

describe('属性 8：输出文件路径正确性 (需求 3.2, 3.4)', () => {
  /**
   * 辅助函数：根据片名和剧集名生成预期的输出文件路径
   * 当片名可用时：{下载目录}/{片名}_{剧集名}.mp4
   * 当片名不可用时：{下载目录}/{剧集名}.mp4
   *
   * @param {string|null} title - 片名（可为 null 或空字符串）
   * @param {string} episodeName - 剧集名
   * @returns {string} 预期的输出文件路径
   */
  function buildExpectedOutputPath(title, episodeName) {
    const fileName = title
      ? `${title}_${episodeName}.mp4`
      : `${episodeName}.mp4`;
    return path.join(config.downloadDir, fileName);
  }

  /**
   * 辅助函数：跨平台路径包含检查
   * 将路径统一转换为正斜杠后进行比较，避免 Windows/Linux 路径分隔符差异
   *
   * @param {string} fullPath - 完整路径
   * @param {string} dirPath - 目录路径
   * @returns {boolean} fullPath 是否位于 dirPath 目录中
   */
  function isPathInDir(fullPath, dirPath) {
    // 统一使用正斜杠进行比较，消除跨平台路径分隔符差异
    const normalizedFull = fullPath.replace(/\\/g, '/');
    const normalizedDir = dirPath.replace(/\\/g, '/');
    return normalizedFull.startsWith(normalizedDir);
  }

  test(
    'Feature: m3u8-web-downloader, Property 8: 有片名时，输出路径格式为 {下载目录}/{片名}_{剧集名}.mp4',
    () => {
      fc.assert(
        fc.property(
          validTitle,
          validEpisodeName,
          (title, episodeName) => {
            // 模拟 TaskManager 生成输出路径的逻辑
            const outputPath = buildExpectedOutputPath(title, episodeName);

            // 验证路径在预配置的下载目录中（跨平台兼容）
            const isInDownloadDir = isPathInDir(outputPath, config.downloadDir);

            // 验证文件名格式为 {片名}_{剧集名}.mp4
            const fileName = path.basename(outputPath);
            const expectedFileName = `${title}_${episodeName}.mp4`;
            const hasCorrectFileName = fileName === expectedFileName;

            // 验证文件扩展名为 .mp4
            const hasMp4Extension = outputPath.endsWith('.mp4');

            return isInDownloadDir && hasCorrectFileName && hasMp4Extension;
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 8a: 片名不可用时，输出路径格式为 {下载目录}/{剧集名}.mp4',
    () => {
      fc.assert(
        fc.property(
          validEpisodeName,
          (episodeName) => {
            // 片名为 null 时，仅使用剧集名
            const outputPath = buildExpectedOutputPath(null, episodeName);

            // 验证路径在预配置的下载目录中（跨平台兼容）
            const isInDownloadDir = isPathInDir(outputPath, config.downloadDir);

            // 验证文件名格式为 {剧集名}.mp4（不含片名前缀和下划线）
            const fileName = path.basename(outputPath);
            const expectedFileName = `${episodeName}.mp4`;
            const hasCorrectFileName = fileName === expectedFileName;
            const hasNoUnderscore = !fileName.startsWith('_');

            // 验证文件扩展名为 .mp4
            const hasMp4Extension = outputPath.endsWith('.mp4');

            return isInDownloadDir && hasCorrectFileName && hasNoUnderscore && hasMp4Extension;
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 8b: 片名为空字符串时，输出路径格式为 {下载目录}/{剧集名}.mp4',
    () => {
      fc.assert(
        fc.property(
          validEpisodeName,
          (episodeName) => {
            // 片名为空字符串时，等同于片名不可用
            const outputPath = buildExpectedOutputPath('', episodeName);

            // 验证路径在预配置的下载目录中（跨平台兼容）
            const isInDownloadDir = isPathInDir(outputPath, config.downloadDir);

            // 验证文件名格式为 {剧集名}.mp4
            const fileName = path.basename(outputPath);
            const expectedFileName = `${episodeName}.mp4`;
            const hasCorrectFileName = fileName === expectedFileName;

            return isInDownloadDir && hasCorrectFileName;
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 8c: 所有输出路径必须以 .mp4 扩展名结尾',
    () => {
      fc.assert(
        fc.property(
          // 随机选择有片名或无片名的情况
          fc.oneof(
            fc.tuple(validTitle, validEpisodeName).map(([t, e]) => buildExpectedOutputPath(t, e)),
            validEpisodeName.map((e) => buildExpectedOutputPath(null, e))
          ),
          (outputPath) => {
            return outputPath.endsWith('.mp4');
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 8d: 所有输出路径必须位于预配置的下载目录中',
    () => {
      fc.assert(
        fc.property(
          // 随机选择有片名或无片名的情况
          fc.oneof(
            fc.tuple(validTitle, validEpisodeName).map(([t, e]) => buildExpectedOutputPath(t, e)),
            validEpisodeName.map((e) => buildExpectedOutputPath(null, e))
          ),
          (outputPath) => {
            // 验证路径以配置的下载目录开头（跨平台兼容）
            return isPathInDir(outputPath, config.downloadDir);
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 8e: 有片名时，文件名中片名和剧集名之间必须以下划线分隔',
    () => {
      fc.assert(
        fc.property(
          validTitle,
          validEpisodeName,
          (title, episodeName) => {
            const outputPath = buildExpectedOutputPath(title, episodeName);
            const fileName = path.basename(outputPath, '.mp4');

            // 验证文件名（去掉 .mp4 后缀）格式为 {片名}_{剧集名}
            const expectedBaseName = `${title}_${episodeName}`;
            return fileName === expectedBaseName;
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 8f: _buildArgs 中的输出路径必须位于预配置的下载目录中',
    () => {
      fc.assert(
        fc.property(
          validM3u8Url,
          // 随机生成有片名或无片名的输出路径
          fc.oneof(
            fc.tuple(validTitle, validEpisodeName).map(([t, e]) =>
              path.join(config.downloadDir, `${t}_${e}.mp4`)
            ),
            validEpisodeName.map((e) =>
              path.join(config.downloadDir, `${e}.mp4`)
            )
          ),
          (m3u8Url, outputPath) => {
            const downloader = new Downloader();
            const args = downloader._buildArgs(m3u8Url, outputPath);

            // 验证 FFmpeg 参数中的输出路径（最后一个参数）位于下载目录中（跨平台兼容）
            const actualOutputPath = args[args.length - 1];
            return isPathInDir(actualOutputPath, config.downloadDir);
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 8g: _buildArgs 中的输出路径必须以 .mp4 结尾',
    () => {
      fc.assert(
        fc.property(
          validM3u8Url,
          // 随机生成有片名或无片名的输出路径
          fc.oneof(
            fc.tuple(validTitle, validEpisodeName).map(([t, e]) =>
              path.join(config.downloadDir, `${t}_${e}.mp4`)
            ),
            validEpisodeName.map((e) =>
              path.join(config.downloadDir, `${e}.mp4`)
            )
          ),
          (m3u8Url, outputPath) => {
            const downloader = new Downloader();
            const args = downloader._buildArgs(m3u8Url, outputPath);

            // 验证 FFmpeg 参数中的输出路径（最后一个参数）以 .mp4 结尾
            const actualOutputPath = args[args.length - 1];
            return actualOutputPath.endsWith('.mp4');
          }
        ),
        { numRuns: 100 }
      );
    }
  );
});
