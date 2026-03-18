/**
 * 属性测试：进度推送器模块
 * Feature: m3u8-web-downloader
 *
 * 属性 12：进度推送消息格式完整性 (需求 5.2)
 * 属性 13：进度推送频率保证 (需求 5.1)
 */

'use strict';

const fc = require('fast-check');
const http = require('http');
const WebSocket = require('ws');
const ProgressPusher = require('../../src/websocket/ProgressPusher');

// ---------------------------------------------------------------------------
// 测试辅助函数
// ---------------------------------------------------------------------------

/**
 * 创建临时 HTTP 服务器并挂载 ProgressPusher
 */
function createTestServer() {
  const pusher = new ProgressPusher();
  const server = http.createServer();
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      pusher.attach(server);
      resolve({
        pusher,
        server,
        port,
        url: `ws://127.0.0.1:${port}/ws`,
        cleanup: () => new Promise((res) => {
          pusher.close();
          server.close(() => res());
        }),
      });
    });
  });
}

/**
 * 等待 WebSocket 连接并消费欢迎消息
 */
function waitForWelcome(ws) {
  return new Promise((resolve, reject) => {
    const onOpen = () => {
      ws.once('message', (data) => {
        try { resolve(JSON.parse(data.toString())); } catch (e) { reject(e); }
      });
    };
    if (ws.readyState === WebSocket.OPEN) return onOpen();
    ws.once('open', onOpen);
    ws.once('error', reject);
  });
}

/**
 * 等待接收一条消息，返回解析后的 JSON 对象
 */
function waitForMessage(ws, timeoutMs = 500) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('消息等待超时')), timeoutMs);
    ws.once('message', (data) => {
      clearTimeout(timer);
      try { resolve(JSON.parse(data.toString())); } catch (e) { reject(e); }
    });
    ws.once('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

/**
 * 收集指定时间窗口内的所有消息
 */
function collectMessages(ws, durationMs) {
  return new Promise((resolve) => {
    const messages = [];
    const handler = (data) => {
      try { messages.push(JSON.parse(data.toString())); } catch (_) { /* 忽略 */ }
    };
    ws.on('message', handler);
    setTimeout(() => {
      ws.off('message', handler);
      resolve(messages);
    }, durationMs);
  });
}

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

/** 合法的任务 ID */
const validTaskId = fc.uuid();

/** 进度百分比（0-100） */
const validProgress = fc.float({ min: Math.fround(0), max: Math.fround(100), noNaN: true });

/** 下载速度字符串 */
const validSpeed = fc.oneof(
  fc.float({ min: Math.fround(0.1), max: Math.fround(999), noNaN: true }).map((v) => `${v.toFixed(2)} KB/s`),
  fc.float({ min: Math.fround(0.1), max: Math.fround(999), noNaN: true }).map((v) => `${v.toFixed(2)} MB/s`)
);

/** 预计剩余时间（秒） */
const validEta = fc.integer({ min: 0, max: 3600 });

/** 完整的进度消息 */
const validProgressMessage = fc.record({
  type: fc.constant('progress'),
  taskId: validTaskId,
  data: fc.record({
    progress: validProgress,
    speed: validSpeed,
    eta: validEta,
  }),
});

/** 状态消息 */
const validStatusMessage = fc.record({
  type: fc.constant('status'),
  taskId: validTaskId,
  data: fc.record({
    status: fc.constantFrom('completed', 'failed', 'cancelled', 'paused'),
  }),
});

// ---------------------------------------------------------------------------
// 属性 12：进度推送消息格式完整性
// **Validates: Requirements 5.2**
// ---------------------------------------------------------------------------

describe('属性 12：进度推送消息格式完整性 (需求 5.2)', () => {
  let ctx;

  beforeAll(async () => {
    ctx = await createTestServer();
  });

  afterAll(async () => {
    await ctx.cleanup();
  });

  test(
    'Feature: m3u8-web-downloader, Property 12: 对任意进度消息，广播后客户端收到的消息包含 progress、speed、eta 三个字段',
    async () => {
      const ws = new WebSocket(ctx.url);
      await waitForWelcome(ws);

      try {
        await fc.assert(
          fc.asyncProperty(
            validProgressMessage,
            async (message) => {
              const msgPromise = waitForMessage(ws);
              ctx.pusher.broadcast(message);
              const received = await msgPromise;

              // 验证三个必要字段均存在
              return (
                received.data !== undefined &&
                'progress' in received.data &&
                'speed' in received.data &&
                'eta' in received.data
              );
            }
          ),
          { numRuns: 20 }
        );
      } finally {
        ws.close();
        await new Promise((r) => setTimeout(r, 30));
      }
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 12a: 对任意进度消息，progress 字段值在 0-100 范围内',
    async () => {
      const ws = new WebSocket(ctx.url);
      await waitForWelcome(ws);

      try {
        await fc.assert(
          fc.asyncProperty(
            validProgressMessage,
            async (message) => {
              const msgPromise = waitForMessage(ws);
              ctx.pusher.broadcast(message);
              const received = await msgPromise;

              const progress = received.data.progress;
              return typeof progress === 'number' && progress >= 0 && progress <= 100;
            }
          ),
          { numRuns: 20 }
        );
      } finally {
        ws.close();
        await new Promise((r) => setTimeout(r, 30));
      }
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 12b: 对任意进度消息，eta 字段值为非负整数',
    async () => {
      const ws = new WebSocket(ctx.url);
      await waitForWelcome(ws);

      try {
        await fc.assert(
          fc.asyncProperty(
            validProgressMessage,
            async (message) => {
              const msgPromise = waitForMessage(ws);
              ctx.pusher.broadcast(message);
              const received = await msgPromise;

              const eta = received.data.eta;
              return typeof eta === 'number' && eta >= 0 && Number.isInteger(eta);
            }
          ),
          { numRuns: 20 }
        );
      } finally {
        ws.close();
        await new Promise((r) => setTimeout(r, 30));
      }
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 12c: 对任意进度消息，speed 字段值为非空字符串',
    async () => {
      const ws = new WebSocket(ctx.url);
      await waitForWelcome(ws);

      try {
        await fc.assert(
          fc.asyncProperty(
            validProgressMessage,
            async (message) => {
              const msgPromise = waitForMessage(ws);
              ctx.pusher.broadcast(message);
              const received = await msgPromise;

              const speed = received.data.speed;
              return typeof speed === 'string' && speed.length > 0;
            }
          ),
          { numRuns: 20 }
        );
      } finally {
        ws.close();
        await new Promise((r) => setTimeout(r, 30));
      }
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 12d: 对任意消息，广播后客户端收到的 taskId 与发送的一致',
    async () => {
      const ws = new WebSocket(ctx.url);
      await waitForWelcome(ws);

      try {
        await fc.assert(
          fc.asyncProperty(
            fc.oneof(validProgressMessage, validStatusMessage),
            async (message) => {
              const msgPromise = waitForMessage(ws);
              ctx.pusher.broadcast(message);
              const received = await msgPromise;
              return received.taskId === message.taskId;
            }
          ),
          { numRuns: 20 }
        );
      } finally {
        ws.close();
        await new Promise((r) => setTimeout(r, 30));
      }
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 12e: 对任意消息，广播后客户端收到的 type 与发送的一致',
    async () => {
      const ws = new WebSocket(ctx.url);
      await waitForWelcome(ws);

      try {
        await fc.assert(
          fc.asyncProperty(
            fc.oneof(validProgressMessage, validStatusMessage),
            async (message) => {
              const msgPromise = waitForMessage(ws);
              ctx.pusher.broadcast(message);
              const received = await msgPromise;
              return received.type === message.type;
            }
          ),
          { numRuns: 20 }
        );
      } finally {
        ws.close();
        await new Promise((r) => setTimeout(r, 30));
      }
    }
  );

  test(
    'Feature: m3u8-web-downloader, Property 12f: 对任意数量的已连接客户端，广播消息每个客户端都能收到',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 1, max: 3 }),
          validProgressMessage,
          async (clientCount, message) => {
            // 为每次迭代创建独立服务器，避免客户端状态污染
            const localCtx = await createTestServer();
            const clients = [];
            try {
              for (let i = 0; i < clientCount; i++) {
                const ws = new WebSocket(localCtx.url);
                await waitForWelcome(ws);
                clients.push(ws);
              }

              const promises = clients.map((ws) => waitForMessage(ws));
              localCtx.pusher.broadcast(message);
              const results = await Promise.all(promises);

              return results.every((r) => r.taskId === message.taskId);
            } finally {
              clients.forEach((ws) => ws.close());
              await new Promise((r) => setTimeout(r, 30));
              await localCtx.cleanup();
            }
          }
        ),
        { numRuns: 10 }
      );
    }
  );
});

// ---------------------------------------------------------------------------
// 属性 13：进度推送频率保证
// **Validates: Requirements 5.1**
// ---------------------------------------------------------------------------

describe('属性 13：进度推送频率保证 (需求 5.1)', () => {
  /**
   * 属性 13 通过模拟下载器定时广播来验证推送频率。
   * 真实的 Downloader 每秒解析一次 FFmpeg 进度输出并调用 pusher.broadcast()。
   * 此处直接模拟该行为：在指定时间窗口内以固定间隔广播，验证客户端收到的消息数量。
   */

  test(
    'Feature: m3u8-web-downloader, Property 13: 在 N 秒内以 ≤1s 间隔广播，客户端至少收到 N 条进度消息',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          // 测试窗口：1 秒，广播间隔：200-400ms（确保每秒至少 2 次）
          fc.constant(1),
          fc.integer({ min: 200, max: 400 }),
          validTaskId,
          async (windowSeconds, intervalMs, taskId) => {
            const localCtx = await createTestServer();
            const ws = new WebSocket(localCtx.url);
            await waitForWelcome(ws);

            // 启动定时广播，模拟下载器每 intervalMs 推送一次进度
            const broadcastCount = Math.floor((windowSeconds * 1000) / intervalMs);
            const messages = collectMessages(ws, windowSeconds * 1000 + 100);

            let sent = 0;
            const timer = setInterval(() => {
              if (sent >= broadcastCount) {
                clearInterval(timer);
                return;
              }
              localCtx.pusher.broadcast({
                type: 'progress',
                taskId,
                data: { progress: (sent / broadcastCount) * 100, speed: '1 MB/s', eta: 60 - sent },
              });
              sent++;
            }, intervalMs);

            const received = await messages;
            clearInterval(timer);
            ws.close();
            await new Promise((r) => setTimeout(r, 30));
            await localCtx.cleanup();

            // 客户端收到的消息数量应 ≥ 每秒 1 条（即 windowSeconds 条）
            const minExpected = windowSeconds;
            return received.length >= minExpected;
          }
        ),
        { numRuns: 5 }
      );
    },
    15000
  );

  test(
    'Feature: m3u8-web-downloader, Property 13a: 广播的每条进度消息时间戳间隔不超过 1000ms',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 3, max: 4 }),  // 广播条数
          fc.integer({ min: 100, max: 400 }),  // 广播间隔（ms），确保 < 1000ms
          validTaskId,
          async (count, intervalMs, taskId) => {
            const localCtx = await createTestServer();
            const ws = new WebSocket(localCtx.url);
            await waitForWelcome(ws);

            // 记录每条消息的接收时间戳
            const timestamps = [];
            const msgHandler = () => { timestamps.push(Date.now()); };
            ws.on('message', msgHandler);

            // 以 intervalMs 间隔广播 count 条消息
            for (let i = 0; i < count; i++) {
              localCtx.pusher.broadcast({
                type: 'progress',
                taskId,
                data: { progress: i * 10, speed: '1 MB/s', eta: 60 },
              });
              await new Promise((r) => setTimeout(r, intervalMs));
            }

            // 等待最后一条消息到达
            await new Promise((r) => setTimeout(r, 100));
            ws.off('message', msgHandler);
            ws.close();
            await new Promise((r) => setTimeout(r, 30));
            await localCtx.cleanup();

            if (timestamps.length < 2) return true; // 消息太少，跳过间隔检查

            // 验证相邻消息的时间间隔均不超过 1000ms
            for (let i = 1; i < timestamps.length; i++) {
              if (timestamps[i] - timestamps[i - 1] > 1000) return false;
            }
            return true;
          }
        ),
        { numRuns: 5 }
      );
    },
    15000
  );

  test(
    'Feature: m3u8-web-downloader, Property 13b: 任务完成时推送的最终状态消息 status 为 completed 或 failed',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          validTaskId,
          fc.constantFrom('completed', 'failed'),
          async (taskId, finalStatus) => {
            const localCtx = await createTestServer();
            const ws = new WebSocket(localCtx.url);
            await waitForWelcome(ws);

            try {
              const msgPromise = waitForMessage(ws);
              localCtx.pusher.broadcast({
                type: 'status',
                taskId,
                data: { status: finalStatus },
              });
              const received = await msgPromise;
              return (
                received.type === 'status' &&
                (received.data.status === 'completed' || received.data.status === 'failed')
              );
            } finally {
              ws.close();
              await new Promise((r) => setTimeout(r, 30));
              await localCtx.cleanup();
            }
          }
        ),
        { numRuns: 15 }
      );
    }
  );
});
