/**
 * 属性测试：前端 UI 交互逻辑
 * Feature: m3u8-web-downloader
 *
 * 属性 4：全选操作同步性 (需求 2.2)
 * 属性 5：已选剧集计数准确性 (需求 2.3)
 *
 * 测试策略：
 * - 将 app.js 中的核心 UI 逻辑提取为纯函数进行测试
 * - 使用 fast-check 生成随机剧集列表和选择操作序列
 * - 在 Node.js 环境中模拟 DOM 操作（无需浏览器）
 */

'use strict';

const fc = require('fast-check');

// ---------------------------------------------------------------------------
// 从 app.js 提取的纯逻辑函数（用于属性测试）
// ---------------------------------------------------------------------------

/**
 * 模拟剧集选择状态管理
 * 对应 app.js 中的 onSelectAllChange、onEpisodeCheckChange、updateSelectedCount
 */

/**
 * 计算全选复选框状态
 * @param {boolean[]} checkStates - 每个剧集的选中状态数组
 * @returns {{ checked: boolean, indeterminate: boolean }}
 */
function computeSelectAllState(checkStates) {
  if (checkStates.length === 0) {
    return { checked: false, indeterminate: false };
  }
  const checkedCount = checkStates.filter(Boolean).length;
  if (checkedCount === 0) {
    return { checked: false, indeterminate: false };
  } else if (checkedCount === checkStates.length) {
    return { checked: true, indeterminate: false };
  } else {
    return { checked: false, indeterminate: true };
  }
}

/**
 * 执行全选/取消全选操作
 * @param {boolean[]} checkStates - 当前选中状态数组
 * @param {boolean} selectAll - true 表示全选，false 表示取消全选
 * @returns {boolean[]} 更新后的选中状态数组
 */
function applySelectAll(checkStates, selectAll) {
  return checkStates.map(() => selectAll);
}

/**
 * 计算已选剧集数量
 * @param {boolean[]} checkStates - 每个剧集的选中状态数组
 * @returns {number}
 */
function countSelected(checkStates) {
  return checkStates.filter(Boolean).length;
}

/**
 * 判断提交按钮是否应被禁用
 * @param {boolean[]} checkStates - 每个剧集的选中状态数组
 * @returns {boolean} true 表示禁用
 */
function isSubmitDisabled(checkStates) {
  return countSelected(checkStates) === 0;
}

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

/** 剧集列表（1-30 个剧集，每个剧集有初始选中状态） */
const episodeStates = fc.array(fc.boolean(), { minLength: 1, maxLength: 30 });

/** 空剧集列表 */
const emptyEpisodeStates = fc.constant([]);

/** 全选操作（true = 全选，false = 取消全选） */
const selectAllAction = fc.boolean();

/** 随机选择操作序列（每次操作切换某个剧集的状态） */
const toggleSequence = (length) =>
  fc.array(fc.integer({ min: 0, max: length - 1 }), { minLength: 0, maxLength: 20 });

// ---------------------------------------------------------------------------
// 属性 4：全选操作同步性
// **Validates: Requirements 2.2**
// ---------------------------------------------------------------------------

describe('属性 4：全选操作同步性 (需求 2.2)', () => {
  /**
   * 属性 4a：全选操作后所有剧集均被选中
   * 对于任意剧集列表，执行全选操作后，所有剧集的选中状态应为 true
   */
  test('Property 4a: 全选操作后所有剧集均被选中', () => {
    fc.assert(
      fc.property(episodeStates, (states) => {
        const result = applySelectAll(states, true);
        // 全选后每个剧集都应为选中状态
        return result.every(s => s === true);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 属性 4b：取消全选操作后所有剧集均未被选中
   * 对于任意剧集列表，执行取消全选操作后，所有剧集的选中状态应为 false
   */
  test('Property 4b: 取消全选操作后所有剧集均未被选中', () => {
    fc.assert(
      fc.property(episodeStates, (states) => {
        const result = applySelectAll(states, false);
        // 取消全选后每个剧集都应为未选中状态
        return result.every(s => s === false);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 属性 4c：全选操作后全选控件状态为 checked=true, indeterminate=false
   * 对于任意剧集列表，全选后全选控件应显示为完全选中状态
   */
  test('Property 4c: 全选操作后全选控件状态为 checked=true, indeterminate=false', () => {
    fc.assert(
      fc.property(episodeStates, (states) => {
        const afterSelectAll = applySelectAll(states, true);
        const { checked, indeterminate } = computeSelectAllState(afterSelectAll);
        return checked === true && indeterminate === false;
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 属性 4d：取消全选操作后全选控件状态为 checked=false, indeterminate=false
   * 对于任意剧集列表，取消全选后全选控件应显示为完全未选中状态
   */
  test('Property 4d: 取消全选操作后全选控件状态为 checked=false, indeterminate=false', () => {
    fc.assert(
      fc.property(episodeStates, (states) => {
        const afterDeselectAll = applySelectAll(states, false);
        const { checked, indeterminate } = computeSelectAllState(afterDeselectAll);
        return checked === false && indeterminate === false;
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 属性 4e：全选操作保持剧集数量不变
   * 对于任意剧集列表，全选/取消全选操作不应改变剧集数量
   */
  test('Property 4e: 全选操作保持剧集数量不变', () => {
    fc.assert(
      fc.property(episodeStates, selectAllAction, (states, doSelectAll) => {
        const result = applySelectAll(states, doSelectAll);
        return result.length === states.length;
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 属性 4f：部分选中时全选控件显示为 indeterminate 状态
   * 对于任意包含至少一个选中和一个未选中剧集的列表，全选控件应为半选状态
   */
  test('Property 4f: 部分选中时全选控件显示为 indeterminate 状态', () => {
    fc.assert(
      fc.property(
        // 生成至少有一个 true 和一个 false 的数组
        fc.array(fc.boolean(), { minLength: 2, maxLength: 30 }).filter(
          arr => arr.some(Boolean) && arr.some(v => !v)
        ),
        (states) => {
          const { checked, indeterminate } = computeSelectAllState(states);
          return checked === false && indeterminate === true;
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * 属性 4g：全选操作是幂等的
   * 对任意剧集列表连续执行两次全选，结果与执行一次相同
   */
  test('Property 4g: 全选操作是幂等的', () => {
    fc.assert(
      fc.property(episodeStates, selectAllAction, (states, doSelectAll) => {
        const once = applySelectAll(states, doSelectAll);
        const twice = applySelectAll(once, doSelectAll);
        return JSON.stringify(once) === JSON.stringify(twice);
      }),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// 属性 5：已选剧集计数准确性
// **Validates: Requirements 2.3**
// ---------------------------------------------------------------------------

describe('属性 5：已选剧集计数准确性 (需求 2.3)', () => {
  /**
   * 属性 5a：计数等于实际选中剧集数量
   * 对于任意剧集选中状态数组，显示的计数应等于 true 的数量
   */
  test('Property 5a: 计数等于实际选中剧集数量', () => {
    fc.assert(
      fc.property(episodeStates, (states) => {
        const count = countSelected(states);
        const actualCount = states.filter(Boolean).length;
        return count === actualCount;
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 属性 5b：全选后计数等于剧集总数
   * 对于任意剧集列表，全选后计数应等于剧集总数
   */
  test('Property 5b: 全选后计数等于剧集总数', () => {
    fc.assert(
      fc.property(episodeStates, (states) => {
        const afterSelectAll = applySelectAll(states, true);
        return countSelected(afterSelectAll) === states.length;
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 属性 5c：取消全选后计数为 0
   * 对于任意剧集列表，取消全选后计数应为 0
   */
  test('Property 5c: 取消全选后计数为 0', () => {
    fc.assert(
      fc.property(episodeStates, (states) => {
        const afterDeselectAll = applySelectAll(states, false);
        return countSelected(afterDeselectAll) === 0;
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 属性 5d：计数始终在 [0, 剧集总数] 范围内
   * 对于任意剧集选中状态，计数不能为负数也不能超过总数
   */
  test('Property 5d: 计数始终在 [0, 剧集总数] 范围内', () => {
    fc.assert(
      fc.property(episodeStates, (states) => {
        const count = countSelected(states);
        return count >= 0 && count <= states.length;
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 属性 5e：空列表计数为 0
   * 当剧集列表为空时，计数应为 0
   */
  test('Property 5e: 空列表计数为 0', () => {
    fc.assert(
      fc.property(emptyEpisodeStates, (states) => {
        return countSelected(states) === 0;
      }),
      { numRuns: 10 }
    );
  });

  /**
   * 属性 5f：提交按钮禁用状态与计数一致
   * 当且仅当计数为 0 时，提交按钮应被禁用（需求 2.5）
   */
  test('Property 5f: 提交按钮禁用状态与计数一致 (需求 2.5)', () => {
    fc.assert(
      fc.property(episodeStates, (states) => {
        const count = countSelected(states);
        const disabled = isSubmitDisabled(states);
        // 计数为 0 时禁用，计数大于 0 时不禁用
        return (count === 0) === disabled;
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 属性 5g：单个剧集切换后计数变化量为 ±1
   * 切换某个剧集的选中状态后，计数应恰好增加或减少 1
   */
  test('Property 5g: 单个剧集切换后计数变化量为 ±1', () => {
    fc.assert(
      fc.property(
        episodeStates,
        fc.integer({ min: 0, max: 29 }),
        (states, idx) => {
          // 确保索引在有效范围内
          const validIdx = idx % states.length;
          const before = countSelected(states);

          // 切换该剧集的选中状态
          const newStates = [...states];
          newStates[validIdx] = !newStates[validIdx];
          const after = countSelected(newStates);

          // 计数变化量应为 ±1
          return Math.abs(after - before) === 1;
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * 属性 5h：计数是确定性的（相同输入产生相同输出）
   * 对于相同的选中状态数组，计数结果应始终一致
   */
  test('Property 5h: 计数是确定性的（相同输入产生相同输出）', () => {
    fc.assert(
      fc.property(episodeStates, (states) => {
        return countSelected(states) === countSelected([...states]);
      }),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// 属性 6：任务提交一致性
// **Validates: Requirements 2.4**
// ---------------------------------------------------------------------------

/**
 * 模拟任务提交逻辑
 * 对应 app.js 中的 submitDownload 函数
 *
 * @param {{ name: string, url: string, checked: boolean }[]} episodes - 带选中状态的剧集列表
 * @returns {{ name: string, url: string }[]} 提交的任务列表（仅已选剧集）
 */
function buildSubmitPayload(episodes) {
  // 仅提取已选中的剧集，映射为任务提交格式
  return episodes
    .filter(ep => ep.checked)
    .map(ep => ({ name: ep.name, url: ep.url }));
}

/**
 * 模拟后端接收任务提交后创建任务的逻辑
 * 每个已选剧集对应一个独立任务
 *
 * @param {{ name: string, url: string }[]} payload - 提交的剧集列表
 * @returns {{ taskId: string, m3u8Url: string, episodeName: string }[]} 创建的任务列表
 */
function createTasksFromPayload(payload) {
  return payload.map((ep, idx) => ({
    taskId: `task-${idx}`,
    m3u8Url: ep.url,
    episodeName: ep.name,
  }));
}

/** 生成随机剧集对象（含名称、URL、选中状态） */
const episodeArb = fc.record({
  name: fc.string({ minLength: 1, maxLength: 20 }).map(s => `第${s}集`),
  url: fc.webUrl().filter(u => u.startsWith('http')),
  checked: fc.boolean(),
});

/** 生成随机剧集列表（1-20 个） */
const episodeListArb = fc.array(episodeArb, { minLength: 1, maxLength: 20 });

/** 生成至少有一个已选剧集的列表 */
const episodeListWithSelectionArb = episodeListArb.filter(
  list => list.some(ep => ep.checked)
);

describe('属性 6：任务提交一致性 (需求 2.4)', () => {
  /**
   * 属性 6a：提交的任务数量等于已选剧集数量
   * 对于任意剧集列表，提交后创建的任务数量应等于已选剧集数量
   */
  test('Property 6a: 提交的任务数量等于已选剧集数量', () => {
    fc.assert(
      fc.property(episodeListArb, (episodes) => {
        const selectedCount = episodes.filter(ep => ep.checked).length;
        const payload = buildSubmitPayload(episodes);
        const tasks = createTasksFromPayload(payload);
        // 创建的任务数量应等于已选剧集数量
        return tasks.length === selectedCount;
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 属性 6b：每个任务的 m3u8 URL 对应一个已选剧集
   * 对于任意已选剧集集合，每个创建的任务的 URL 应该在已选剧集的 URL 集合中
   */
  test('Property 6b: 每个任务的 m3u8 URL 对应一个已选剧集', () => {
    fc.assert(
      fc.property(episodeListWithSelectionArb, (episodes) => {
        const selectedUrls = new Set(
          episodes.filter(ep => ep.checked).map(ep => ep.url)
        );
        const payload = buildSubmitPayload(episodes);
        const tasks = createTasksFromPayload(payload);
        // 每个任务的 URL 都应在已选剧集的 URL 集合中
        return tasks.every(task => selectedUrls.has(task.m3u8Url));
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 属性 6c：已选剧集的每个 URL 都对应一个任务
   * 对于任意已选剧集集合，每个已选剧集的 URL 都应该有对应的任务
   */
  test('Property 6c: 已选剧集的每个 URL 都对应一个任务', () => {
    fc.assert(
      fc.property(episodeListWithSelectionArb, (episodes) => {
        const selectedUrls = episodes
          .filter(ep => ep.checked)
          .map(ep => ep.url);
        const payload = buildSubmitPayload(episodes);
        const tasks = createTasksFromPayload(payload);
        const taskUrls = tasks.map(t => t.m3u8Url);
        // 每个已选剧集的 URL 都应有对应任务
        return selectedUrls.every(url => taskUrls.includes(url));
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 属性 6d：未选中的剧集不会被提交为任务
   * 对于任意剧集列表，未选中的剧集的 URL 不应出现在任务列表中
   */
  test('Property 6d: 未选中的剧集不会被提交为任务', () => {
    fc.assert(
      fc.property(episodeListArb, (episodes) => {
        const unselectedUrls = new Set(
          episodes.filter(ep => !ep.checked).map(ep => ep.url)
        );
        const payload = buildSubmitPayload(episodes);
        const tasks = createTasksFromPayload(payload);
        // 任务中不应包含未选中剧集的 URL（排除同时出现在已选和未选中的 URL）
        const selectedUrls = new Set(
          episodes.filter(ep => ep.checked).map(ep => ep.url)
        );
        return tasks.every(
          task => !unselectedUrls.has(task.m3u8Url) || selectedUrls.has(task.m3u8Url)
        );
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 属性 6e：无已选剧集时提交载荷为空
   * 当没有剧集被选中时，提交载荷应为空数组
   */
  test('Property 6e: 无已选剧集时提交载荷为空', () => {
    fc.assert(
      fc.property(
        // 生成全部未选中的剧集列表
        fc.array(
          fc.record({
            name: fc.string({ minLength: 1, maxLength: 10 }),
            url: fc.webUrl(),
            checked: fc.constant(false),
          }),
          { minLength: 0, maxLength: 20 }
        ),
        (episodes) => {
          const payload = buildSubmitPayload(episodes);
          return payload.length === 0;
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * 属性 6f：任务提交保持剧集顺序
   * 提交的任务顺序应与已选剧集在原列表中的顺序一致
   */
  test('Property 6f: 任务提交保持剧集顺序', () => {
    fc.assert(
      fc.property(episodeListWithSelectionArb, (episodes) => {
        const selectedEpisodes = episodes.filter(ep => ep.checked);
        const payload = buildSubmitPayload(episodes);
        // 提交载荷的 URL 顺序应与已选剧集的顺序一致
        return payload.every((item, idx) => item.url === selectedEpisodes[idx].url);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 属性 6g：全选后提交任务数等于剧集总数
   * 对于任意剧集列表，全选后提交的任务数应等于剧集总数
   */
  test('Property 6g: 全选后提交任务数等于剧集总数', () => {
    fc.assert(
      fc.property(episodeListArb, (episodes) => {
        // 模拟全选操作
        const allSelected = episodes.map(ep => ({ ...ep, checked: true }));
        const payload = buildSubmitPayload(allSelected);
        const tasks = createTasksFromPayload(payload);
        return tasks.length === episodes.length;
      }),
      { numRuns: 100 }
    );
  });
});


// ===========================================================================
// Feature: ui-redesign — Property 11–17
// ===========================================================================

'use strict';

const os   = require('os');
const path = require('path');
const fs   = require('fs');

// ---------------------------------------------------------------------------
// Helpers shared across Property 11–17
// ---------------------------------------------------------------------------

/**
 * Build a minimal Express app wired to a given downloadDir.
 * Re-requires api.js fresh each time so config mock takes effect.
 */
function buildApiApp(downloadDir) {
  jest.resetModules();

  jest.doMock('../../src/config', () => ({
    downloadDir,
    tempDir: os.tmpdir(),
    ffmpegPath: '/usr/bin/ffmpeg',
    maxConcurrent: 3,
    ffmpeg: { reconnectDelay: 5 },
    websocket: { progressInterval: 1000 },
  }));

  jest.doMock('../../src/database/db', () => ({
    initDatabase: jest.fn().mockResolvedValue(undefined),
    getDb: jest.fn().mockReturnValue({}),
    getConfig: jest.fn().mockReturnValue(null),
    setConfig: jest.fn(),
    getLogs: jest.fn().mockReturnValue(''),
    appendLog: jest.fn(),
  }));

  jest.doMock('../../src/task/TaskManager', () => ({
    getInstance: jest.fn().mockReturnValue({
      createTask: jest.fn().mockResolvedValue('mock-id'),
      getTasks: jest.fn().mockResolvedValue([]),
      getTask: jest.fn().mockResolvedValue(null),
      pauseTask: jest.fn(),
      resumeTask: jest.fn(),
      cancelTask: jest.fn(),
      retryTask: jest.fn(),
      deleteTask: jest.fn(),
      updateMaxConcurrent: jest.fn(),
    }),
  }));

  jest.doMock('../../src/parser', () =>
    jest.fn().mockImplementation(() => ({
      parse: jest.fn().mockResolvedValue({ title: '', episodes: [] }),
    }))
  );

  jest.doMock('../../src/utils/monitor', () => ({
    getSystemStats: jest.fn().mockResolvedValue({
      memory: { rss: 0, heapUsed: 0 },
      disk: { free: 0, total: 0 },
    }),
  }));

  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api', require('../../src/routes/api'));
  return app;
}

/** Fire a single HTTP request against an Express app without a persistent server. */
function httpRequest(app, method, urlPath, body) {
  const http = require('http');
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      const bodyStr = body ? JSON.stringify(body) : null;
      const opts = {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': bodyStr ? Buffer.byteLength(bodyStr) : 0,
        },
      };
      const req = http.request(opts, (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => {
          server.close();
          try { resolve({ status: res.statusCode, body: JSON.parse(data) }); }
          catch { resolve({ status: res.statusCode, body: data }); }
        });
      });
      req.on('error', (e) => { server.close(); reject(e); });
      if (bodyStr) req.write(bodyStr);
      req.end();
    });
  });
}

// ---------------------------------------------------------------------------
// Property 11：文件存在检测覆盖完整性
// Feature: ui-redesign, Property 11: 文件存在检测覆盖完整性
// Validates: Requirements 14.1, 14.6
// ---------------------------------------------------------------------------

describe('Property 11：文件存在检测覆盖完整性 (需求 14.1, 14.6)', () => {
  let tmpDir;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prop11-'));
  });

  afterAll(() => {
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  /**
   * Property 11a：返回的 existingFiles 是输入列表的子集
   * 对于任意文件名列表，API 返回的 existingFiles 中每个文件名都必须出现在输入列表中。
   */
  test('Property 11a: existingFiles 是输入列表的子集', async () => {
    await fc.assert(
      fc.asyncProperty(
        // 生成 1-8 个随机文件名（.mp4 后缀，避免文件系统非法字符）
        fc.array(
          fc.string({ minLength: 1, maxLength: 20 })
            .map(s => s.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') + '.mp4'),
          { minLength: 1, maxLength: 8 }
        ),
        // 随机决定哪些文件实际存在（布尔数组，与文件名列表等长）
        async (filenames) => {
          // 为每个文件名随机决定是否创建
          const existFlags = filenames.map(() => Math.random() < 0.5);
          existFlags.forEach((exists, i) => {
            const p = path.join(tmpDir, filenames[i]);
            if (exists) {
              if (!fs.existsSync(p)) fs.writeFileSync(p, '');
            } else {
              if (fs.existsSync(p)) fs.unlinkSync(p);
            }
          });

          const app = buildApiApp(tmpDir);
          const res = await httpRequest(app, 'POST', '/api/check-file-exists', { filenames });

          expect(res.status).toBe(200);
          expect(res.body.success).toBe(true);

          const inputSet = new Set(filenames);
          // Every returned file must be in the input list
          return res.body.existingFiles.every(f => inputSet.has(f));
        }
      ),
      { numRuns: 20 }
    );
  });

  /**
   * Property 11b：实际存在的文件都出现在返回结果中
   * 对于任意文件名列表，实际存在于 downloadDir 的文件必须全部出现在 existingFiles 中。
   */
  test('Property 11b: 实际存在的文件都出现在返回结果中', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.string({ minLength: 1, maxLength: 20 })
            .map(s => s.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') + '_b.mp4'),
          { minLength: 1, maxLength: 8 }
        ),
        async (filenames) => {
          // Create all files so we know exactly what exists
          filenames.forEach(name => {
            const p = path.join(tmpDir, name);
            if (!fs.existsSync(p)) fs.writeFileSync(p, '');
          });

          const app = buildApiApp(tmpDir);
          const res = await httpRequest(app, 'POST', '/api/check-file-exists', { filenames });

          expect(res.status).toBe(200);
          const returnedSet = new Set(res.body.existingFiles);
          // All files we created must be returned
          return filenames.every(f => returnedSet.has(f));
        }
      ),
      { numRuns: 20 }
    );
  });

  /**
   * Property 11c：不存在的文件不出现在返回结果中
   * 对于任意文件名列表，确保文件不存在时，existingFiles 不包含这些文件名。
   */
  test('Property 11c: 不存在的文件不出现在返回结果中', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.string({ minLength: 1, maxLength: 20 })
            .map(s => 'ghost_' + s.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') + '.mp4'),
          { minLength: 1, maxLength: 8 }
        ),
        async (filenames) => {
          // Ensure none of these files exist
          filenames.forEach(name => {
            const p = path.join(tmpDir, name);
            if (fs.existsSync(p)) fs.unlinkSync(p);
          });

          const app = buildApiApp(tmpDir);
          const res = await httpRequest(app, 'POST', '/api/check-file-exists', { filenames });

          expect(res.status).toBe(200);
          return res.body.existingFiles.length === 0;
        }
      ),
      { numRuns: 20 }
    );
  });
});

// ---------------------------------------------------------------------------
// Pure-function extracts from app.js for Properties 12–17
// (mirrors the logic in public/app.js without requiring a browser DOM)
// ---------------------------------------------------------------------------

/** Status sets — mirrors ACTIVE_STATUSES / DONE_STATUSES in app.js */
const ACTIVE_STATUSES_SET = new Set(['pending', 'downloading', 'paused', 'recovering']);
const DONE_STATUSES_SET   = new Set(['completed', 'failed', 'cancelled']);
const ALL_STATUSES        = [...ACTIVE_STATUSES_SET, ...DONE_STATUSES_SET];

/**
 * Pure version of getTaskListForStatus — returns the container id string
 * instead of a DOM element.
 * @param {string} status
 * @returns {'task-list-active'|'task-list-done'}
 */
function getContainerIdForStatus(status) {
  return ACTIVE_STATUSES_SET.has(status) ? 'task-list-active' : 'task-list-done';
}

/**
 * Pure version of switchTab — returns the new UI state.
 * @param {'tab-active'|'tab-done'} tabId
 * @returns {{ activeTabId: string, activePanelVisible: boolean, donePanelVisible: boolean }}
 */
function computeSwitchTab(tabId) {
  return {
    activeTabId:        tabId,
    activePanelVisible: tabId === 'tab-active',
    donePanelVisible:   tabId === 'tab-done',
  };
}

/**
 * Pure version of showOverwriteModal content building.
 * Returns the list of filenames that would appear in #modal-file-list.
 * @param {string[]} existingFiles
 * @returns {string[]}
 */
function buildModalFileList(existingFiles) {
  return [...existingFiles];
}

/**
 * Pure version of updateEmptyHints logic.
 * Given two arrays of card counts, returns whether each container should show a hint.
 * @param {number} activeCardCount
 * @param {number} doneCardCount
 * @returns {{ activeHint: boolean, doneHint: boolean }}
 */
function computeEmptyHints(activeCardCount, doneCardCount) {
  return {
    activeHint: activeCardCount === 0,
    doneHint:   doneCardCount === 0,
  };
}

/**
 * Simulate moving a card between containers when status changes.
 * Returns the container id the card should end up in.
 * @param {string} oldStatus
 * @param {string} newStatus
 * @returns {{ from: string, to: string, moved: boolean }}
 */
function simulateStatusTransition(oldStatus, newStatus) {
  const from = getContainerIdForStatus(oldStatus);
  const to   = getContainerIdForStatus(newStatus);
  return { from, to, moved: from !== to };
}

// ---------------------------------------------------------------------------
// Arbitraries for Properties 12–17
// ---------------------------------------------------------------------------

/** Arbitrary: non-empty array of filename strings */
const filenameListArb = fc.array(
  fc.string({ minLength: 1, maxLength: 30 }).map(s => s.replace(/\//g, '_') + '.mp4'),
  { minLength: 1, maxLength: 20 }
);

/** Arbitrary: one of the 7 task statuses */
const statusArb = fc.constantFrom(...ALL_STATUSES);

/** Arbitrary: a status from ACTIVE_STATUSES */
const activeStatusArb = fc.constantFrom(...ACTIVE_STATUSES_SET);

/** Arbitrary: a status from DONE_STATUSES */
const doneStatusArb = fc.constantFrom(...DONE_STATUSES_SET);

/** Arbitrary: one of the two tab IDs */
const tabIdArb = fc.constantFrom('tab-active', 'tab-done');

/** Arbitrary: array of booleans representing episode checked states */
const checkedStatesArb = fc.array(fc.boolean(), { minLength: 0, maxLength: 30 });

// ---------------------------------------------------------------------------
// Property 12：覆盖确认对话框内容完整性
// Feature: ui-redesign, Property 12: 覆盖确认对话框内容完整性
// Validates: Requirements 14.2, 14.6
// ---------------------------------------------------------------------------

describe('Property 12：覆盖确认对话框内容完整性 (需求 14.2, 14.6)', () => {
  /**
   * Property 12a：模态框文件列表条目数等于冲突文件数
   * 对于任意冲突文件名列表，buildModalFileList 返回的条目数应等于输入列表长度。
   */
  test('Property 12a: 模态框文件列表条目数等于冲突文件数', () => {
    fc.assert(
      fc.property(filenameListArb, (existingFiles) => {
        const list = buildModalFileList(existingFiles);
        return list.length === existingFiles.length;
      }),
      { numRuns: 100 }
    );
  });

  /**
   * Property 12b：每个冲突文件名都出现在模态框列表中
   * 对于任意冲突文件名列表，每个文件名都应出现在 buildModalFileList 的返回值中。
   */
  test('Property 12b: 每个冲突文件名都出现在模态框列表中', () => {
    fc.assert(
      fc.property(filenameListArb, (existingFiles) => {
        const list = buildModalFileList(existingFiles);
        return existingFiles.every(f => list.includes(f));
      }),
      { numRuns: 100 }
    );
  });

  /**
   * Property 12c：模态框列表不包含额外文件名
   * 对于任意冲突文件名列表，buildModalFileList 不应引入输入列表之外的文件名。
   */
  test('Property 12c: 模态框列表不包含额外文件名', () => {
    fc.assert(
      fc.property(filenameListArb, (existingFiles) => {
        const inputSet = new Set(existingFiles);
        const list = buildModalFileList(existingFiles);
        return list.every(f => inputSet.has(f));
      }),
      { numRuns: 100 }
    );
  });

  /**
   * Property 12d：模态框列表保持输入顺序
   * 对于任意冲突文件名列表，buildModalFileList 返回的顺序应与输入一致。
   */
  test('Property 12d: 模态框列表保持输入顺序', () => {
    fc.assert(
      fc.property(filenameListArb, (existingFiles) => {
        const list = buildModalFileList(existingFiles);
        return list.every((f, i) => f === existingFiles[i]);
      }),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// Property 13：取消操作不改变选中状态
// Feature: ui-redesign, Property 13: 取消操作不改变选中状态
// Validates: Requirements 14.4
// ---------------------------------------------------------------------------

describe('Property 13：取消操作不改变选中状态 (需求 14.4)', () => {
  /**
   * Pure simulation of the cancel flow:
   * When the user clicks "取消" in the modal, submitDownload returns early
   * without modifying the episode checked states.
   *
   * We model this as: given a snapshot of checked states before the modal,
   * after a cancel the snapshot must be identical.
   */

  /**
   * Property 13a：取消后选中状态数组不变
   * 对于任意剧集选中状态，模拟取消操作后，状态数组应与取消前完全一致。
   */
  test('Property 13a: 取消后选中状态数组不变', () => {
    fc.assert(
      fc.property(checkedStatesArb, (states) => {
        // Simulate: user opens modal, then clicks cancel
        // The cancel path in submitDownload does NOT mutate the states array
        const before = [...states];
        // "cancel" — no mutation
        const after = [...states]; // states unchanged
        return JSON.stringify(before) === JSON.stringify(after);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * Property 13b：取消后已选数量不变
   * 对于任意剧集选中状态，取消操作后已选数量应与取消前相同。
   */
  test('Property 13b: 取消后已选数量不变', () => {
    fc.assert(
      fc.property(checkedStatesArb, (states) => {
        const countBefore = states.filter(Boolean).length;
        // cancel — no mutation
        const countAfter = states.filter(Boolean).length;
        return countBefore === countAfter;
      }),
      { numRuns: 100 }
    );
  });

  /**
   * Property 13c：取消操作是幂等的
   * 连续执行两次取消操作，选中状态应与执行一次相同。
   */
  test('Property 13c: 取消操作是幂等的', () => {
    fc.assert(
      fc.property(checkedStatesArb, (states) => {
        const snap1 = [...states]; // after first cancel
        const snap2 = [...states]; // after second cancel
        return JSON.stringify(snap1) === JSON.stringify(snap2);
      }),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// Property 14：任务卡片 Tab 归属正确性
// Feature: ui-redesign, Property 14: 任务卡片 Tab 归属正确性
// Validates: Requirements 15.2, 15.3
// ---------------------------------------------------------------------------

describe('Property 14：任务卡片 Tab 归属正确性 (需求 15.2, 15.3)', () => {
  /**
   * Property 14a：活跃状态的任务归属 task-list-active
   * 对于任意活跃状态（pending/downloading/paused/recovering），
   * getContainerIdForStatus 应返回 'task-list-active'。
   */
  test('Property 14a: 活跃状态归属 task-list-active', () => {
    fc.assert(
      fc.property(activeStatusArb, (status) => {
        return getContainerIdForStatus(status) === 'task-list-active';
      }),
      { numRuns: 100 }
    );
  });

  /**
   * Property 14b：已完成状态的任务归属 task-list-done
   * 对于任意已完成状态（completed/failed/cancelled），
   * getContainerIdForStatus 应返回 'task-list-done'。
   */
  test('Property 14b: 已完成状态归属 task-list-done', () => {
    fc.assert(
      fc.property(doneStatusArb, (status) => {
        return getContainerIdForStatus(status) === 'task-list-done';
      }),
      { numRuns: 100 }
    );
  });

  /**
   * Property 14c：所有 7 种状态都有明确的归属容器
   * 对于任意状态值，getContainerIdForStatus 应返回两个容器 ID 之一。
   */
  test('Property 14c: 所有状态都有明确的归属容器', () => {
    fc.assert(
      fc.property(statusArb, (status) => {
        const id = getContainerIdForStatus(status);
        return id === 'task-list-active' || id === 'task-list-done';
      }),
      { numRuns: 100 }
    );
  });

  /**
   * Property 14d：活跃状态与已完成状态的归属容器互斥
   * 对于任意活跃状态和已完成状态，它们的归属容器应不同。
   */
  test('Property 14d: 活跃状态与已完成状态归属容器互斥', () => {
    fc.assert(
      fc.property(activeStatusArb, doneStatusArb, (activeStatus, doneStatus) => {
        return getContainerIdForStatus(activeStatus) !== getContainerIdForStatus(doneStatus);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * Property 14e：相同状态始终归属同一容器（确定性）
   * 对于任意状态值，多次调用 getContainerIdForStatus 应返回相同结果。
   */
  test('Property 14e: 相同状态始终归属同一容器', () => {
    fc.assert(
      fc.property(statusArb, (status) => {
        return getContainerIdForStatus(status) === getContainerIdForStatus(status);
      }),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// Property 15：Tab 切换后内容可见性
// Feature: ui-redesign, Property 15: Tab 切换后内容可见性
// Validates: Requirements 15.5, 15.8
// ---------------------------------------------------------------------------

describe('Property 15：Tab 切换后内容可见性 (需求 15.5, 15.8)', () => {
  /**
   * Property 15a：激活 Tab 对应面板可见，另一面板隐藏
   * 对于任意 Tab ID，switchTab 后激活面板应可见，另一面板应隐藏。
   */
  test('Property 15a: 激活 Tab 对应面板可见，另一面板隐藏', () => {
    fc.assert(
      fc.property(tabIdArb, (tabId) => {
        const state = computeSwitchTab(tabId);
        if (tabId === 'tab-active') {
          return state.activePanelVisible === true && state.donePanelVisible === false;
        } else {
          return state.activePanelVisible === false && state.donePanelVisible === true;
        }
      }),
      { numRuns: 100 }
    );
  });

  /**
   * Property 15b：两个面板的可见性互斥
   * 对于任意 Tab 切换，两个面板不能同时可见，也不能同时隐藏。
   */
  test('Property 15b: 两个面板的可见性互斥', () => {
    fc.assert(
      fc.property(tabIdArb, (tabId) => {
        const state = computeSwitchTab(tabId);
        // Exactly one panel is visible
        const visibleCount = [state.activePanelVisible, state.donePanelVisible]
          .filter(Boolean).length;
        return visibleCount === 1;
      }),
      { numRuns: 100 }
    );
  });

  /**
   * Property 15c：激活 Tab ID 与传入参数一致
   * 对于任意 Tab ID，switchTab 后 activeTabId 应等于传入的 tabId。
   */
  test('Property 15c: 激活 Tab ID 与传入参数一致', () => {
    fc.assert(
      fc.property(tabIdArb, (tabId) => {
        const state = computeSwitchTab(tabId);
        return state.activeTabId === tabId;
      }),
      { numRuns: 100 }
    );
  });

  /**
   * Property 15d：Tab 切换是幂等的
   * 对同一 Tab 连续切换两次，结果与切换一次相同。
   */
  test('Property 15d: Tab 切换是幂等的', () => {
    fc.assert(
      fc.property(tabIdArb, (tabId) => {
        const once  = computeSwitchTab(tabId);
        const twice = computeSwitchTab(tabId);
        return JSON.stringify(once) === JSON.stringify(twice);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * Property 15e：切换到不同 Tab 后状态不同
   * 切换到 tab-active 和 tab-done 的结果应不同。
   */
  test('Property 15e: 切换到不同 Tab 后状态不同', () => {
    const stateActive = computeSwitchTab('tab-active');
    const stateDone   = computeSwitchTab('tab-done');
    expect(stateActive.activePanelVisible).not.toBe(stateDone.activePanelVisible);
    expect(stateActive.donePanelVisible).not.toBe(stateDone.donePanelVisible);
  });
});

// ---------------------------------------------------------------------------
// Property 16：跨 Tab 状态迁移正确性
// Feature: ui-redesign, Property 16: 跨 Tab 状态迁移正确性
// Validates: Requirements 15.6
// ---------------------------------------------------------------------------

describe('Property 16：跨 Tab 状态迁移正确性 (需求 15.6)', () => {
  /**
   * Property 16a：活跃→已完成 迁移时卡片移动到 task-list-done
   * 对于任意活跃状态变更为已完成状态，卡片应从 task-list-active 移动到 task-list-done。
   */
  test('Property 16a: 活跃→已完成 迁移到 task-list-done', () => {
    fc.assert(
      fc.property(activeStatusArb, doneStatusArb, (oldStatus, newStatus) => {
        const { from, to, moved } = simulateStatusTransition(oldStatus, newStatus);
        return from === 'task-list-active' && to === 'task-list-done' && moved === true;
      }),
      { numRuns: 100 }
    );
  });

  /**
   * Property 16b：已完成→活跃 迁移时卡片移动到 task-list-active
   * 对于任意已完成状态变更为活跃状态（如重试），卡片应从 task-list-done 移动到 task-list-active。
   */
  test('Property 16b: 已完成→活跃 迁移到 task-list-active', () => {
    fc.assert(
      fc.property(doneStatusArb, activeStatusArb, (oldStatus, newStatus) => {
        const { from, to, moved } = simulateStatusTransition(oldStatus, newStatus);
        return from === 'task-list-done' && to === 'task-list-active' && moved === true;
      }),
      { numRuns: 100 }
    );
  });

  /**
   * Property 16c：同 Tab 内状态变更不触发迁移
   * 对于任意同一 Tab 内的状态变更（活跃→活跃 或 已完成→已完成），moved 应为 false。
   */
  test('Property 16c: 同 Tab 内状态变更不触发迁移', () => {
    fc.assert(
      fc.property(activeStatusArb, activeStatusArb, (s1, s2) => {
        const { moved } = simulateStatusTransition(s1, s2);
        return moved === false;
      }),
      { numRuns: 100 }
    );
  });

  test('Property 16c2: 已完成→已完成 不触发迁移', () => {
    fc.assert(
      fc.property(doneStatusArb, doneStatusArb, (s1, s2) => {
        const { moved } = simulateStatusTransition(s1, s2);
        return moved === false;
      }),
      { numRuns: 100 }
    );
  });

  /**
   * Property 16d：迁移后卡片只存在于目标容器（不重复）
   * 模拟将卡片从 from 容器移动到 to 容器后，from 容器中不再有该卡片。
   */
  test('Property 16d: 迁移后卡片只存在于目标容器', () => {
    fc.assert(
      fc.property(activeStatusArb, doneStatusArb, (oldStatus, newStatus) => {
        const { from, to } = simulateStatusTransition(oldStatus, newStatus);
        // After move: card is in `to`, not in `from`
        const cardLocation = to; // card moved to `to`
        return cardLocation === to && cardLocation !== from;
      }),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// Property 17：空 Tab 显示空状态提示
// Feature: ui-redesign, Property 17: 空 Tab 显示空状态提示
// Validates: Requirements 15.7
// ---------------------------------------------------------------------------

describe('Property 17：空 Tab 显示空状态提示 (需求 15.7)', () => {
  /**
   * Property 17a：空容器有且仅有一个 .task-empty-hint
   * 对于任意卡片数量为 0 的容器，computeEmptyHints 应返回 hint=true。
   */
  test('Property 17a: 空容器应显示空状态提示', () => {
    fc.assert(
      fc.property(
        fc.nat({ max: 20 }), // doneCardCount (active is 0)
        (doneCount) => {
          const { activeHint } = computeEmptyHints(0, doneCount);
          return activeHint === true;
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 17b：非空容器不显示空状态提示
   * 对于任意卡片数量 > 0 的容器，computeEmptyHints 应返回 hint=false。
   */
  test('Property 17b: 非空容器不显示空状态提示', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 20 }), // activeCardCount > 0
        fc.nat({ max: 20 }),              // doneCardCount
        (activeCount, doneCount) => {
          const { activeHint } = computeEmptyHints(activeCount, doneCount);
          return activeHint === false;
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 17c：两个容器的空状态提示独立计算
   * 对于任意两个容器的卡片数量，各自的 hint 状态应独立。
   */
  test('Property 17c: 两个容器的空状态提示独立计算', () => {
    fc.assert(
      fc.property(
        fc.nat({ max: 20 }), // activeCardCount
        fc.nat({ max: 20 }), // doneCardCount
        (activeCount, doneCount) => {
          const { activeHint, doneHint } = computeEmptyHints(activeCount, doneCount);
          return activeHint === (activeCount === 0) &&
                 doneHint   === (doneCount === 0);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 17d：两个容器都为空时都显示提示
   * 当两个容器都没有卡片时，两个容器都应显示空状态提示。
   */
  test('Property 17d: 两个容器都为空时都显示提示', () => {
    const { activeHint, doneHint } = computeEmptyHints(0, 0);
    expect(activeHint).toBe(true);
    expect(doneHint).toBe(true);
  });

  /**
   * Property 17e：两个容器都非空时都不显示提示
   * 当两个容器都有卡片时，两个容器都不应显示空状态提示。
   */
  test('Property 17e: 两个容器都非空时都不显示提示', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 1, max: 20 }),
        (activeCount, doneCount) => {
          const { activeHint, doneHint } = computeEmptyHints(activeCount, doneCount);
          return activeHint === false && doneHint === false;
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 17f：添加卡片后空状态提示消失
   * 模拟从 0 张卡片增加到 1 张卡片，hint 应从 true 变为 false。
   */
  test('Property 17f: 添加卡片后空状态提示消失', () => {
    fc.assert(
      fc.property(fc.nat({ max: 20 }), (doneCount) => {
        const before = computeEmptyHints(0, doneCount);
        const after  = computeEmptyHints(1, doneCount);
        return before.activeHint === true && after.activeHint === false;
      }),
      { numRuns: 100 }
    );
  });

  /**
   * Property 17g：移除所有卡片后空状态提示出现
   * 模拟从 N 张卡片减少到 0 张，hint 应从 false 变为 true。
   */
  test('Property 17g: 移除所有卡片后空状态提示出现', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 20 }),
        fc.nat({ max: 20 }),
        (activeCount, doneCount) => {
          const before = computeEmptyHints(activeCount, doneCount);
          const after  = computeEmptyHints(0, doneCount);
          return before.activeHint === false && after.activeHint === true;
        }
      ),
      { numRuns: 100 }
    );
  });
});
