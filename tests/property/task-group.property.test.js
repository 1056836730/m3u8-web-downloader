/**
 * 属性测试：任务分组（task-group）
 * Feature: task-group
 *
 * Property 8: WS 消息更新传播到卡片和弹窗
 * 对任意到达的 WS progress 或 status 消息，若对应 taskId 存在于 taskMap 中，
 * 则更新后该任务所在分组的 deriveGroupStats 结果应反映最新的任务数据。
 *
 * 测试策略：
 * - 直接测试 groupTasksBy 和 deriveGroupStats 纯函数
 * - 模拟 WS 消息更新 taskMap，验证 deriveGroupStats 结果正确反映最新数据
 * - 使用 fast-check 生成随机任务数据和随机 WS 消息
 */

'use strict';

const fc = require('fast-check');

// ---------------------------------------------------------------------------
// 从 app.js 提取的纯函数（直接内联，避免 DOM 依赖）
// ---------------------------------------------------------------------------

/** 活跃状态集合 */
const ACTIVE_STATUSES = new Set(['pending', 'downloading', 'paused', 'recovering']);
/** 已完成状态集合 */
const DONE_STATUSES = new Set(['completed', 'failed', 'cancelled']);

/**
 * 将任务数组按 title 字段分组（镜像 app.js groupTasksBy）
 * @param {object[]} tasks
 * @returns {Map<string, object[]>}
 */
function groupTasksBy(tasks) {
  const map = new Map();
  for (const task of tasks) {
    const key = task.title || '';
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(task);
  }
  return map;
}

/**
 * 从一组任务派生聚合统计数据（镜像 app.js deriveGroupStats）
 * @param {object[]} tasks
 * @returns {{ total, doneCount, avgProgress, combinedSpeed, isActive }}
 */
function deriveGroupStats(tasks) {
  if (!tasks || tasks.length === 0) {
    return { total: 0, doneCount: 0, avgProgress: 0, combinedSpeed: '', isActive: false };
  }
  let doneCount = 0;
  let progressSum = 0;
  let isActive = false;
  const speeds = [];

  for (const t of tasks) {
    if (DONE_STATUSES.has(t.status)) doneCount++;
    if (ACTIVE_STATUSES.has(t.status)) isActive = true;
    progressSum += (t.progress || 0);
    if (t.status === 'downloading' && t.speed) speeds.push(t.speed);
  }

  const avgProgress = Math.min(100, Math.max(0, Math.round(progressSum / tasks.length)));
  const combinedSpeed = speeds.join(' + ');
  return { total: tasks.length, doneCount, avgProgress, combinedSpeed, isActive };
}

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

/** 所有合法状态 */
const ALL_STATUSES = ['pending', 'downloading', 'paused', 'recovering', 'completed', 'failed', 'cancelled'];

/** 生成单个任务对象 */
const taskArb = fc.record({
  id:       fc.string({ minLength: 1, maxLength: 16 }).map(s => 'id-' + s),
  title:    fc.oneof(fc.constant(''), fc.string({ minLength: 1, maxLength: 10 })),
  status:   fc.constantFrom(...ALL_STATUSES),
  progress: fc.integer({ min: 0, max: 100 }),
  speed:    fc.oneof(fc.constant(''), fc.constant('1 MB/s'), fc.constant('2.5 MB/s')),
  eta:      fc.integer({ min: 0, max: 3600 }),
});

/** 生成非空任务数组（1-8 个） */
const taskListArb = fc.array(taskArb, { minLength: 1, maxLength: 8 });

/** 生成 progress 类型 WS 消息数据 */
const progressMsgDataArb = fc.record({
  progress: fc.integer({ min: 0, max: 100 }),
  speed:    fc.oneof(fc.constant(''), fc.constant('1 MB/s'), fc.constant('3 MB/s')),
  eta:      fc.integer({ min: 0, max: 3600 }),
});

/** 生成 status 类型 WS 消息数据 */
const statusMsgDataArb = fc.record({
  status: fc.constantFrom(...ALL_STATUSES),
});

// ---------------------------------------------------------------------------
// 辅助：模拟 handleWsMessage 中对 taskMap 的更新逻辑
// ---------------------------------------------------------------------------

/**
 * 模拟 WS progress 消息更新 taskMap 中的任务
 * @param {Map} taskMap
 * @param {string} taskId
 * @param {object} data
 */
function applyProgressMsg(taskMap, taskId, data) {
  const task = taskMap.get(taskId);
  if (!task) return false; // taskId 不存在，忽略
  if (data.progress !== undefined) task.progress = parseFloat(data.progress) || 0;
  if (data.speed    !== undefined) task.speed    = data.speed;
  if (data.eta      !== undefined) task.eta      = data.eta;
  return true;
}

/**
 * 模拟 WS status 消息更新 taskMap 中的任务
 * @param {Map} taskMap
 * @param {string} taskId
 * @param {object} data
 */
function applyStatusMsg(taskMap, taskId, data) {
  const task = taskMap.get(taskId);
  if (!task) return false; // taskId 不存在，忽略
  task.status = data.status;
  if (data.status === 'completed') task.progress = 100;
  return true;
}

// ---------------------------------------------------------------------------
// Property 8: WS 消息更新传播到卡片和弹窗
// **Validates: Requirements 4.1, 4.2, 2.10**
// ---------------------------------------------------------------------------

describe('Property 8: WS 消息更新传播到卡片和弹窗 (需求 4.1, 4.2, 2.10)', () => {
  /**
   * Property 8a: progress 消息更新后，deriveGroupStats 反映最新 progress
   * 对任意任务列表和 progress WS 消息，更新 taskMap 后，
   * 该任务所在分组的 avgProgress 应基于最新 progress 值计算。
   */
  test(
    'Feature: task-group, Property 8a: progress 消息更新后 deriveGroupStats 反映最新进度',
    () => {
      fc.assert(
        fc.property(
          taskListArb,
          progressMsgDataArb,
          (tasks, msgData) => {
            // 构建 taskMap（深拷贝，避免测试间干扰）
            const taskMap = new Map();
            for (const t of tasks) {
              taskMap.set(t.id, { ...t });
            }

            // 选取第一个任务作为 WS 消息目标
            const targetTask = tasks[0];
            const taskId = targetTask.id;

            // 应用 progress 消息
            const applied = applyProgressMsg(taskMap, taskId, msgData);
            expect(applied).toBe(true);

            // 获取该分组最新任务数据
            const title = targetTask.title || '';
            const groupTasks = Array.from(taskMap.values()).filter(t => (t.title || '') === title);

            // 计算 deriveGroupStats
            const stats = deriveGroupStats(groupTasks);

            // 验证：stats.total 等于分组内任务数
            expect(stats.total).toBe(groupTasks.length);

            // 验证：avgProgress 在 [0, 100] 范围内
            expect(stats.avgProgress).toBeGreaterThanOrEqual(0);
            expect(stats.avgProgress).toBeLessThanOrEqual(100);

            // 验证：更新后的任务 progress 已反映在 taskMap 中
            const updatedTask = taskMap.get(taskId);
            expect(updatedTask.progress).toBe(parseFloat(msgData.progress) || 0);

            return true;
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  /**
   * Property 8b: status 消息更新后，deriveGroupStats 反映最新 status
   * 对任意任务列表和 status WS 消息，更新 taskMap 后，
   * 该任务所在分组的 isActive/doneCount 应基于最新 status 值计算。
   */
  test(
    'Feature: task-group, Property 8b: status 消息更新后 deriveGroupStats 反映最新状态',
    () => {
      fc.assert(
        fc.property(
          taskListArb,
          statusMsgDataArb,
          (tasks, msgData) => {
            const taskMap = new Map();
            for (const t of tasks) {
              taskMap.set(t.id, { ...t });
            }

            const targetTask = tasks[0];
            const taskId = targetTask.id;

            // 应用 status 消息
            const applied = applyStatusMsg(taskMap, taskId, msgData);
            expect(applied).toBe(true);

            const title = targetTask.title || '';
            const groupTasks = Array.from(taskMap.values()).filter(t => (t.title || '') === title);
            const stats = deriveGroupStats(groupTasks);

            // 验证：isActive 与分组内实际活跃任务一致
            const expectedIsActive = groupTasks.some(t => ACTIVE_STATUSES.has(t.status));
            expect(stats.isActive).toBe(expectedIsActive);

            // 验证：doneCount 与分组内实际完成任务数一致
            const expectedDoneCount = groupTasks.filter(t => DONE_STATUSES.has(t.status)).length;
            expect(stats.doneCount).toBe(expectedDoneCount);

            // 验证：更新后的任务 status 已反映在 taskMap 中
            const updatedTask = taskMap.get(taskId);
            expect(updatedTask.status).toBe(msgData.status);

            return true;
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  /**
   * Property 8c: taskId 不在 taskMap 中时，消息被忽略，taskMap 不变
   * 对任意任务列表，若 WS 消息的 taskId 不存在于 taskMap，
   * 则 taskMap 内容不应发生任何变化。
   */
  test(
    'Feature: task-group, Property 8c: 不存在的 taskId 消息被忽略，taskMap 不变',
    () => {
      fc.assert(
        fc.property(
          taskListArb,
          fc.constantFrom('progress', 'status'),
          (tasks, msgType) => {
            const taskMap = new Map();
            for (const t of tasks) {
              taskMap.set(t.id, { ...t });
            }

            // 使用一个肯定不存在的 taskId
            const nonExistentId = 'non-existent-id-xyz-999';
            const snapshotBefore = JSON.stringify(Array.from(taskMap.entries()));

            if (msgType === 'progress') {
              applyProgressMsg(taskMap, nonExistentId, { progress: 50, speed: '1 MB/s', eta: 60 });
            } else {
              applyStatusMsg(taskMap, nonExistentId, { status: 'completed' });
            }

            const snapshotAfter = JSON.stringify(Array.from(taskMap.entries()));
            return snapshotBefore === snapshotAfter;
          }
        ),
        { numRuns: 100 }
      );
    }
  );

  /**
   * Property 8d: progress 消息更新后，avgProgress 等于分组内所有任务 progress 的平均值（取整）
   * 验证 deriveGroupStats 的 avgProgress 计算与最新 taskMap 数据一致。
   */
  test(
    'Feature: task-group, Property 8d: progress 更新后 avgProgress 等于分组内任务进度均值',
    () => {
      fc.assert(
        fc.property(
          taskListArb,
          fc.integer({ min: 0, max: 100 }),
          (tasks, newProgress) => {
            const taskMap = new Map();
            for (const t of tasks) {
              taskMap.set(t.id, { ...t });
            }

            const targetTask = tasks[0];
            applyProgressMsg(taskMap, targetTask.id, { progress: newProgress });

            const title = targetTask.title || '';
            const groupTasks = Array.from(taskMap.values()).filter(t => (t.title || '') === title);
            const stats = deriveGroupStats(groupTasks);

            // 手动计算期望的 avgProgress
            const sum = groupTasks.reduce((acc, t) => acc + (t.progress || 0), 0);
            const expected = Math.min(100, Math.max(0, Math.round(sum / groupTasks.length)));

            return stats.avgProgress === expected;
          }
        ),
        { numRuns: 100 }
      );
    }
  );
});
