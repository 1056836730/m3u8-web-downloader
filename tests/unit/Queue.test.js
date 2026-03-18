'use strict';

/**
 * ConcurrentQueue 单元测试
 * 覆盖并发队列的核心功能：入队、任务完成调度、动态并发数配置
 *
 * 属性验证：属性 16（并发控制队列调度）、属性 17（并发数动态配置生效）
 */

const ConcurrentQueue = require('../../src/task/Queue');

// ── 辅助函数 ──────────────────────────────────────────────────────────────────

/**
 * 构建一个带 mock 回调的 ConcurrentQueue 实例
 * @param {number} maxConcurrent - 最大并发数
 * @returns {{ queue, onStart, onStatusUpdate }}
 */
function buildQueue(maxConcurrent = 3) {
  const onStart = jest.fn().mockResolvedValue(undefined);
  const onStatusUpdate = jest.fn().mockResolvedValue(undefined);
  const queue = new ConcurrentQueue(maxConcurrent, onStart, onStatusUpdate);
  return { queue, onStart, onStatusUpdate };
}

// ── 基础属性 ──────────────────────────────────────────────────────────────────

describe('ConcurrentQueue 基础属性', () => {
  test('初始状态：activeCount 和 waitingCount 均为 0', () => {
    const { queue } = buildQueue(3);
    expect(queue.activeCount).toBe(0);
    expect(queue.waitingCount).toBe(0);
  });

  test('maxConcurrent 返回构造时传入的值', () => {
    const { queue } = buildQueue(5);
    expect(queue.maxConcurrent).toBe(5);
  });
});

// ── enqueue ───────────────────────────────────────────────────────────────────

describe('ConcurrentQueue.enqueue', () => {
  test('活跃队列未满时，任务直接启动（调用 onStart）', async () => {
    const { queue, onStart } = buildQueue(3);

    await queue.enqueue('task-1');

    expect(onStart).toHaveBeenCalledWith('task-1', false);
    expect(queue.activeCount).toBe(1);
    expect(queue.waitingCount).toBe(0);
  });

  test('活跃队列未满时，resume 参数正确传递', async () => {
    const { queue, onStart } = buildQueue(3);

    await queue.enqueue('task-1', true);

    expect(onStart).toHaveBeenCalledWith('task-1', true);
  });

  test('活跃队列已满时，任务进入等待队列（调用 onStatusUpdate）', async () => {
    const { queue, onStatusUpdate } = buildQueue(2);

    await queue.enqueue('task-1');
    await queue.enqueue('task-2');
    // 此时活跃队列已满
    await queue.enqueue('task-3');

    expect(queue.activeCount).toBe(2);
    expect(queue.waitingCount).toBe(1);
    expect(onStatusUpdate).toHaveBeenCalledWith('task-3', 'pending');
  });

  test('多个任务超出并发数时，均进入等待队列', async () => {
    const { queue } = buildQueue(1);

    await queue.enqueue('task-1');
    await queue.enqueue('task-2');
    await queue.enqueue('task-3');

    expect(queue.activeCount).toBe(1);
    expect(queue.waitingCount).toBe(2);
  });
});

// ── onTaskDone ────────────────────────────────────────────────────────────────

describe('ConcurrentQueue.onTaskDone', () => {
  test('任务完成后从活跃队列移除', async () => {
    const { queue } = buildQueue(3);

    await queue.enqueue('task-1');
    expect(queue.activeCount).toBe(1);

    await queue.onTaskDone('task-1');
    expect(queue.activeCount).toBe(0);
  });

  test('任务完成后自动调度等待队列中的下一个任务（属性 16）', async () => {
    const { queue, onStart } = buildQueue(1);

    await queue.enqueue('task-1');
    await queue.enqueue('task-2'); // 进入等待队列

    expect(queue.activeCount).toBe(1);
    expect(queue.waitingCount).toBe(1);

    await queue.onTaskDone('task-1');

    // task-2 应该被调度启动
    expect(onStart).toHaveBeenCalledWith('task-2', false);
    expect(queue.activeCount).toBe(1);
    expect(queue.waitingCount).toBe(0);
  });

  test('等待队列为空时，onTaskDone 不调度新任务', async () => {
    const { queue, onStart } = buildQueue(3);

    await queue.enqueue('task-1');
    onStart.mockClear();

    await queue.onTaskDone('task-1');

    expect(onStart).not.toHaveBeenCalled();
    expect(queue.activeCount).toBe(0);
  });

  test('FIFO 顺序：等待队列按入队顺序调度', async () => {
    const { queue, onStart } = buildQueue(1);

    await queue.enqueue('task-1');
    await queue.enqueue('task-2');
    await queue.enqueue('task-3');

    // 完成 task-1，应调度 task-2
    await queue.onTaskDone('task-1');
    expect(onStart).toHaveBeenLastCalledWith('task-2', false);

    // 完成 task-2，应调度 task-3
    await queue.onTaskDone('task-2');
    expect(onStart).toHaveBeenLastCalledWith('task-3', false);
  });
});

// ── updateMaxConcurrent ───────────────────────────────────────────────────────

describe('ConcurrentQueue.updateMaxConcurrent（属性 17：并发数动态配置生效）', () => {
  test('更新后 maxConcurrent 属性反映新值', async () => {
    const { queue } = buildQueue(3);

    await queue.updateMaxConcurrent(5);

    expect(queue.maxConcurrent).toBe(5);
  });

  test('增大并发数时，立即从等待队列启动更多任务', async () => {
    const { queue, onStart } = buildQueue(2);

    // 填满活跃队列，并放入 3 个等待任务
    await queue.enqueue('task-1');
    await queue.enqueue('task-2');
    await queue.enqueue('task-3'); // 等待
    await queue.enqueue('task-4'); // 等待
    await queue.enqueue('task-5'); // 等待

    expect(queue.activeCount).toBe(2);
    expect(queue.waitingCount).toBe(3);

    onStart.mockClear();

    // 将并发数从 2 增大到 4，应立即启动 2 个等待任务
    await queue.updateMaxConcurrent(4);

    expect(queue.activeCount).toBe(4);
    expect(queue.waitingCount).toBe(1);
    expect(onStart).toHaveBeenCalledTimes(2);
    expect(onStart).toHaveBeenCalledWith('task-3', false);
    expect(onStart).toHaveBeenCalledWith('task-4', false);
  });

  test('减小并发数时，不中断已有活跃任务', async () => {
    const { queue, onStart } = buildQueue(3);

    await queue.enqueue('task-1');
    await queue.enqueue('task-2');
    await queue.enqueue('task-3');

    expect(queue.activeCount).toBe(3);
    onStart.mockClear();

    // 将并发数从 3 减小到 1，不应中断已有任务
    await queue.updateMaxConcurrent(1);

    expect(queue.activeCount).toBe(3); // 已有任务不受影响
    expect(onStart).not.toHaveBeenCalled();
  });

  test('减小并发数后，新任务进入等待队列', async () => {
    const { queue } = buildQueue(3);

    await queue.enqueue('task-1');
    await queue.updateMaxConcurrent(1);

    // 此时活跃队列有 1 个任务，maxConcurrent=1，新任务应进入等待队列
    await queue.enqueue('task-2');

    expect(queue.activeCount).toBe(1);
    expect(queue.waitingCount).toBe(1);
  });

  test('增大并发数到足以容纳所有等待任务时，等待队列清空', async () => {
    const { queue } = buildQueue(1);

    await queue.enqueue('task-1');
    await queue.enqueue('task-2');
    await queue.enqueue('task-3');

    expect(queue.waitingCount).toBe(2);

    // 将并发数增大到 10，所有等待任务应立即启动
    await queue.updateMaxConcurrent(10);

    expect(queue.activeCount).toBe(3);
    expect(queue.waitingCount).toBe(0);
  });

  test('并发数不变时，不触发额外调度', async () => {
    const { queue, onStart } = buildQueue(2);

    await queue.enqueue('task-1');
    await queue.enqueue('task-2');
    await queue.enqueue('task-3'); // 等待

    onStart.mockClear();

    // 设置相同的并发数
    await queue.updateMaxConcurrent(2);

    // 不应触发额外调度
    expect(onStart).not.toHaveBeenCalled();
  });
});

// ── isActive / isWaiting ──────────────────────────────────────────────────────

describe('ConcurrentQueue.isActive / isWaiting', () => {
  test('活跃任务 isActive 返回 true', async () => {
    const { queue } = buildQueue(3);
    await queue.enqueue('task-1');
    expect(queue.isActive('task-1')).toBe(true);
  });

  test('等待任务 isWaiting 返回 true', async () => {
    const { queue } = buildQueue(1);
    await queue.enqueue('task-1');
    await queue.enqueue('task-2');
    expect(queue.isWaiting('task-2')).toBe(true);
  });

  test('不存在的任务 isActive 和 isWaiting 均返回 false', () => {
    const { queue } = buildQueue(3);
    expect(queue.isActive('nonexistent')).toBe(false);
    expect(queue.isWaiting('nonexistent')).toBe(false);
  });
});

// ── removeAndSchedule ─────────────────────────────────────────────────────────

describe('ConcurrentQueue.removeAndSchedule', () => {
  test('从活跃队列移除任务后，自动调度等待任务', async () => {
    const { queue, onStart } = buildQueue(1);

    await queue.enqueue('task-1');
    await queue.enqueue('task-2'); // 等待

    onStart.mockClear();
    await queue.removeAndSchedule('task-1');

    expect(queue.isActive('task-1')).toBe(false);
    expect(onStart).toHaveBeenCalledWith('task-2', false);
  });

  test('从等待队列移除任务', async () => {
    const { queue } = buildQueue(1);

    await queue.enqueue('task-1');
    await queue.enqueue('task-2'); // 等待

    await queue.removeAndSchedule('task-2');

    expect(queue.isWaiting('task-2')).toBe(false);
    expect(queue.waitingCount).toBe(0);
  });
});
