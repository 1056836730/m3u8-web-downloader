/**
 * 属性测试：日志记录和查询完整性
 * Feature: m3u8-web-downloader
 *
 * 属性 19：日志记录和查询完整性 (需求 9.1, 9.2, 9.4)
 *
 * 验证：
 * - FFmpeg 的标准输出和标准错误被实时记录到日志存储中
 * - 用户能够查询到完整的日志内容
 * - 日志在任务删除前持续保留
 */

'use strict';

const fc = require('fast-check');
const os = require('os');
const path = require('path');
const fs = require('fs');

// ---------------------------------------------------------------------------
// Mock 配置（在模块加载前完成）
// ---------------------------------------------------------------------------

// 每次测试使用独立的临时数据库，避免测试间状态污染
const tmpDbPath = path.join(os.tmpdir(), `logger-prop-${Date.now()}.db`);

jest.mock('../../src/config', () => ({
  databasePath: require('path').join(require('os').tmpdir(), `logger-prop-${Date.now()}.db`),
  downloadDir: require('os').tmpdir(),
  tempDir: require('os').tmpdir(),
  ffmpegPath: '/usr/bin/ffmpeg',
  maxConcurrent: 3,
  ffmpeg: { reconnectDelay: 5 },
  websocket: { progressInterval: 1000 },
}));

// ---------------------------------------------------------------------------
// Arbitraries（任意值生成器）
// ---------------------------------------------------------------------------

/** 合法的任务 ID（UUID 格式） */
const validTaskId = fc.uuid();

/**
 * 模拟 FFmpeg 标准输出的单行日志内容
 * 包含帧数、时间、速度等典型 FFmpeg 输出格式
 */
const ffmpegStdoutLine = fc.oneof(
  fc.tuple(
    fc.integer({ min: 0, max: 99999 }),
    fc.float({ min: 0, max: 30, noNaN: true })
  ).map(([frame, fps]) => `frame=${frame} fps=${fps.toFixed(2)}`),
  fc.tuple(
    fc.integer({ min: 0, max: 3600 }),
    fc.integer({ min: 0, max: 59 }),
    fc.integer({ min: 0, max: 59 })
  ).map(([h, m, s]) => `out_time=${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.000000`),
  fc.float({ min: Math.fround(0.1), max: Math.fround(10), noNaN: true }).map((speed) => `speed=${speed.toFixed(2)}x`),
  fc.integer({ min: 0, max: 100000000 }).map((size) => `total_size=${size}`),
  fc.constantFrom('progress=continue', 'progress=end')
);

/**
 * 模拟 FFmpeg 标准错误的单行日志内容
 * 包含编解码器信息、警告、错误等典型 FFmpeg stderr 格式
 */
const ffmpegStderrLine = fc.oneof(
  fc.stringMatching(/^[a-zA-Z0-9 ]{5,50}$/).map((msg) => `[warning] ${msg}`),
  fc.stringMatching(/^[a-zA-Z0-9 ]{5,50}$/).map((msg) => `[error] ${msg}`),
  fc.stringMatching(/^[a-zA-Z0-9 ]{5,50}$/).map((msg) => `[info] ${msg}`),
  fc.constant('Input #0, hls, from \'https://example.com/video.m3u8\''),
  fc.constant('Output #0, mp4, to \'/downloads/test.mp4\'')
);

/**
 * 任意日志内容行（stdout 或 stderr）
 */
const anyLogLine = fc.oneof(ffmpegStdoutLine, ffmpegStderrLine);

/**
 * 多行日志内容（1-20 行）
 */
const multipleLogLines = fc.array(anyLogLine, { minLength: 1, maxLength: 20 });

// ---------------------------------------------------------------------------
// 属性 19：日志记录和查询完整性
// **Validates: Requirements 9.1, 9.2, 9.4**
// ---------------------------------------------------------------------------

describe('属性 19：日志记录和查询完整性 (需求 9.1, 9.2, 9.4)', () => {
  let appendLog, getLogs, deleteLogs, initDatabase;

  beforeAll(async () => {
    // 初始化数据库，确保 task_logs 表已创建
    const db = require('../../src/database/db');
    await db.initDatabase();
    appendLog = db.appendLog;
    getLogs = db.getLogs;
    deleteLogs = db.deleteLogs;
  });

  afterAll(() => {
    // 清理临时数据库文件
    if (fs.existsSync(tmpDbPath)) {
      try { fs.unlinkSync(tmpDbPath); } catch (_) { /* 忽略清理失败 */ }
    }
  });

  // ─── 属性 19.1：日志追加后可查询到 ────────────────────────────────────────

  test(
    'Feature: m3u8-web-downloader, Property 19: 对任意任务 ID 和日志内容，appendLog 后 getLogs 返回包含该内容的字符串',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validTaskId,
          anyLogLine,
          async (taskId, logLine) => {
            // 写入日志（需求 9.1）
            appendLog(taskId, logLine);

            // 查询日志（需求 9.2）
            const result = getLogs(taskId);

            // 验证查询结果包含写入的内容
            return typeof result === 'string' && result.includes(logLine);
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  // ─── 属性 19.2：多行日志顺序保持 ──────────────────────────────────────────

  test(
    'Feature: m3u8-web-downloader, Property 19a: 对任意多行日志，getLogs 返回的内容按写入顺序排列',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validTaskId,
          multipleLogLines,
          async (taskId, lines) => {
            // 按顺序写入多行日志（需求 9.1）
            for (const line of lines) {
              appendLog(taskId, line);
            }

            // 查询完整日志（需求 9.2）
            const result = getLogs(taskId);

            // 验证每行内容都出现在结果中，且顺序正确
            let lastIndex = -1;
            for (const line of lines) {
              const idx = result.indexOf(line, lastIndex + 1);
              if (idx === -1) return false;
              lastIndex = idx;
            }
            return true;
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  // ─── 属性 19.3：日志内容完整性（不丢失任何行） ────────────────────────────

  test(
    'Feature: m3u8-web-downloader, Property 19b: 对任意多行日志，getLogs 返回的内容包含所有写入的行',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validTaskId,
          multipleLogLines,
          async (taskId, lines) => {
            // 写入所有日志行（需求 9.1）
            for (const line of lines) {
              appendLog(taskId, line);
            }

            // 查询完整日志（需求 9.2）
            const result = getLogs(taskId);

            // 验证每行内容都出现在结果中（完整性）
            return lines.every((line) => result.includes(line));
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  // ─── 属性 19.4：无日志时返回空字符串 ─────────────────────────────────────

  test(
    'Feature: m3u8-web-downloader, Property 19c: 对任意未写入日志的任务 ID，getLogs 返回空字符串',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          // 使用带特殊前缀的 UUID，确保不与其他测试的任务 ID 冲突
          fc.uuid().map((id) => `empty-${id}`),
          async (taskId) => {
            // 不写入任何日志，直接查询
            const result = getLogs(taskId);

            // 验证返回空字符串（需求 9.2）
            return result === '';
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  // ─── 属性 19.5：日志包含时间戳前缀 ───────────────────────────────────────

  test(
    'Feature: m3u8-web-downloader, Property 19d: 对任意日志内容，getLogs 返回的每行包含 ISO 时间戳前缀',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validTaskId,
          anyLogLine,
          async (taskId, logLine) => {
            // 写入日志（需求 9.1）
            appendLog(taskId, logLine);

            // 查询日志（需求 9.2）
            const result = getLogs(taskId);

            // 验证日志行包含 ISO 时间戳格式 [YYYY-MM-DDTHH:mm:ss...]
            const isoTimestampPattern = /\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;
            return isoTimestampPattern.test(result);
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  // ─── 属性 19.6：deleteLogs 后日志被清除（需求 9.4） ──────────────────────

  test(
    'Feature: m3u8-web-downloader, Property 19e: 对任意任务，deleteLogs 后 getLogs 返回空字符串（需求 9.4）',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validTaskId,
          multipleLogLines,
          async (taskId, lines) => {
            // 写入日志
            for (const line of lines) {
              appendLog(taskId, line);
            }

            // 确认日志已写入
            const beforeDelete = getLogs(taskId);
            if (beforeDelete === '') return false; // 写入失败，跳过

            // 删除日志（模拟任务删除，需求 9.4）
            deleteLogs(taskId);

            // 验证删除后日志为空
            const afterDelete = getLogs(taskId);
            return afterDelete === '';
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  // ─── 属性 19.7：不同任务的日志相互隔离 ───────────────────────────────────

  test(
    'Feature: m3u8-web-downloader, Property 19f: 对任意两个不同任务 ID，各自的日志相互隔离不混淆',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validTaskId,
          validTaskId,
          anyLogLine,
          anyLogLine,
          async (taskId1, taskId2, line1, line2) => {
            // 确保两个任务 ID 不同
            if (taskId1 === taskId2) return true; // 跳过相同 ID 的情况

            // 分别写入不同内容的日志
            appendLog(taskId1, `TASK1_UNIQUE_${line1}`);
            appendLog(taskId2, `TASK2_UNIQUE_${line2}`);

            // 查询各自的日志
            const logs1 = getLogs(taskId1);
            const logs2 = getLogs(taskId2);

            // 验证任务 1 的日志不包含任务 2 的唯一标记，反之亦然
            const task1HasOnlyTask1 = logs1.includes(`TASK1_UNIQUE_${line1}`);
            const task2HasOnlyTask2 = logs2.includes(`TASK2_UNIQUE_${line2}`);
            const task1NotContainTask2Marker = !logs1.includes(`TASK2_UNIQUE_${line2}`);
            const task2NotContainTask1Marker = !logs2.includes(`TASK1_UNIQUE_${line1}`);

            return task1HasOnlyTask1 && task2HasOnlyTask2 &&
                   task1NotContainTask2Marker && task2NotContainTask1Marker;
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  // ─── 属性 19.8：getLogs 返回值始终为字符串类型 ────────────────────────────

  test(
    'Feature: m3u8-web-downloader, Property 19g: 对任意任务 ID，getLogs 始终返回字符串类型',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validTaskId,
          fc.boolean(), // 随机决定是否写入日志
          anyLogLine,
          async (taskId, shouldWrite, logLine) => {
            if (shouldWrite) {
              appendLog(taskId, logLine);
            }

            const result = getLogs(taskId);

            // 验证返回值始终为字符串（需求 9.2）
            return typeof result === 'string';
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  // ─── 属性 19.9：Downloader.appendLog 和 getLogs 的集成验证 ───────────────

  test(
    'Feature: m3u8-web-downloader, Property 19h: Downloader.appendLog 写入的内容可通过 Downloader.getLogs 查询到',
    async () => {
      // Mock child_process 和 fs，避免实际文件系统操作
      jest.mock('child_process', () => ({
        spawn: jest.fn().mockReturnValue({
          stdout: { on: jest.fn() },
          stderr: { on: jest.fn() },
          on: jest.fn(),
          kill: jest.fn(),
          pid: 12345,
        }),
      }));
      jest.mock('fs', () => ({
        ...jest.requireActual('fs'),
        mkdirSync: jest.fn(),
        createWriteStream: jest.fn().mockReturnValue({
          write: jest.fn(),
          end: jest.fn(),
        }),
        existsSync: jest.fn().mockReturnValue(false),
      }));

      const Downloader = require('../../src/task/Downloader');
      const downloader = new Downloader();

      await fc.assert(
        fc.asyncProperty(
          validTaskId,
          anyLogLine,
          async (taskId, logLine) => {
            // 通过 Downloader 的公开方法写入日志（需求 9.1）
            downloader.appendLog(taskId, logLine);

            // 通过 Downloader 的公开方法查询日志（需求 9.2）
            const result = downloader.getLogs(taskId);

            // 验证写入的内容可被查询到
            return typeof result === 'string' && result.includes(logLine);
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  // ─── 属性 19.10：已完成任务的日志在删除前持续保留 ─────────────────────────

  test(
    'Feature: m3u8-web-downloader, Property 19i: 对任意已完成或失败任务，日志在 deleteLogs 调用前持续保留（需求 9.4）',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validTaskId,
          multipleLogLines,
          fc.integer({ min: 1, max: 5 }), // 查询次数
          async (taskId, lines, queryCount) => {
            // 写入日志
            for (const line of lines) {
              appendLog(taskId, line);
            }

            // 多次查询，验证日志持续存在（需求 9.4）
            for (let i = 0; i < queryCount; i++) {
              const result = getLogs(taskId);
              // 每次查询都应包含所有写入的内容
              const allPresent = lines.every((line) => result.includes(line));
              if (!allPresent) return false;
            }

            return true;
          }
        ),
        { numRuns: 100 }
      );
    }
  );
});
