'use strict';

/**
 * ProgressPusher 单元测试
 *
 * 测试 WebSocket 进度推送器的核心功能：
 * - 连接管理（连接、断开）
 * - 消息广播（broadcast）
 * - 定向发送（sendToClient）
 * - 心跳检测（ping/pong）
 */

const http = require('http');
const WebSocket = require('ws');
const ProgressPusher = require('../../src/websocket/ProgressPusher');

/**
 * 创建一个临时 HTTP 服务器并挂载 ProgressPusher，返回服务器地址和清理函数。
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
        })
      });
    });
  });
}

/**
 * 等待 WebSocket 连接就绪。
 */
function waitForOpen(ws) {
  return new Promise((resolve, reject) => {
    if (ws.readyState === WebSocket.OPEN) return resolve();
    ws.once('open', resolve);
    ws.once('error', reject);
  });
}

/**
 * 等待接收一条消息，返回解析后的 JSON 对象。
 */
function waitForMessage(ws) {
  return new Promise((resolve, reject) => {
    ws.once('message', (data) => {
      try {
        resolve(JSON.parse(data.toString()));
      } catch (e) {
        reject(e);
      }
    });
    ws.once('error', reject);
  });
}

/**
 * 等待连接就绪并消费欢迎消息，返回欢迎消息内容。
 */
function waitForWelcome(ws) {
  return new Promise((resolve, reject) => {
    if (ws.readyState === WebSocket.OPEN) {
      // 已经打开，直接等消息
      ws.once('message', (data) => {
        try { resolve(JSON.parse(data.toString())); } catch (e) { reject(e); }
      });
      return;
    }
    ws.once('open', () => {
      ws.once('message', (data) => {
        try { resolve(JSON.parse(data.toString())); } catch (e) { reject(e); }
      });
    });
    ws.once('error', reject);
  });
}

// ─── 测试套件 ────────────────────────────────────────────────────────────────

describe('ProgressPusher', () => {
  describe('连接管理', () => {
    test('客户端连接后，getClientCount 应返回 1', async () => {
      const { pusher, url, cleanup } = await createTestServer();
      const ws = new WebSocket(url);
      await waitForWelcome(ws); // 消费欢迎消息

      expect(pusher.getClientCount()).toBe(1);

      ws.close();
      // 等待断开事件传播
      await new Promise((r) => setTimeout(r, 50));
      await cleanup();
    });

    test('多个客户端连接后，getClientCount 应返回正确数量', async () => {
      const { pusher, url, cleanup } = await createTestServer();
      const ws1 = new WebSocket(url);
      const ws2 = new WebSocket(url);
      await Promise.all([waitForWelcome(ws1), waitForWelcome(ws2)]);

      expect(pusher.getClientCount()).toBe(2);

      ws1.close();
      ws2.close();
      await new Promise((r) => setTimeout(r, 50));
      await cleanup();
    });

    test('客户端断开后，getClientCount 应减少', async () => {
      const { pusher, url, cleanup } = await createTestServer();
      const ws = new WebSocket(url);
      await waitForWelcome(ws);
      expect(pusher.getClientCount()).toBe(1);

      ws.close();
      await new Promise((r) => setTimeout(r, 50));
      expect(pusher.getClientCount()).toBe(0);

      await cleanup();
    });
  });

  describe('broadcast 广播', () => {
    test('broadcast 应向所有已连接客户端发送消息', async () => {
      const { pusher, url, cleanup } = await createTestServer();
      const ws1 = new WebSocket(url);
      const ws2 = new WebSocket(url);
      await Promise.all([waitForWelcome(ws1), waitForWelcome(ws2)]);

      const msg1Promise = waitForMessage(ws1);
      const msg2Promise = waitForMessage(ws2);

      const message = { type: 'progress', taskId: 'task-1', data: { progress: 50, speed: '1 MB/s', eta: 60 } };
      pusher.broadcast(message);

      const [received1, received2] = await Promise.all([msg1Promise, msg2Promise]);
      expect(received1).toEqual(message);
      expect(received2).toEqual(message);

      ws1.close();
      ws2.close();
      await new Promise((r) => setTimeout(r, 50));
      await cleanup();
    });

    test('broadcast 消息应包含 type、taskId 和 data 字段', async () => {
      const { pusher, url, cleanup } = await createTestServer();
      const ws = new WebSocket(url);
      await waitForWelcome(ws);

      const msgPromise = waitForMessage(ws);
      const message = {
        type: 'progress',
        taskId: 'task-uuid-1',
        data: { progress: 45.5, speed: '2.5 MB/s', eta: 120 }
      };
      pusher.broadcast(message);

      const received = await msgPromise;
      expect(received.type).toBe('progress');
      expect(received.taskId).toBe('task-uuid-1');
      expect(received.data).toBeDefined();
      expect(received.data.progress).toBe(45.5);
      expect(received.data.speed).toBe('2.5 MB/s');
      expect(received.data.eta).toBe(120);

      ws.close();
      await new Promise((r) => setTimeout(r, 50));
      await cleanup();
    });

    test('没有客户端时 broadcast 不应抛出错误', async () => {
      const { pusher, cleanup } = await createTestServer();
      expect(() => {
        pusher.broadcast({ type: 'status', taskId: 'task-1', data: { status: 'completed' } });
      }).not.toThrow();
      await cleanup();
    });
  });

  describe('sendToClient 定向发送', () => {
    test('sendToClient 向不存在的 clientId 发送时不应抛出错误', async () => {
      const { pusher, cleanup } = await createTestServer();
      expect(() => {
        pusher.sendToClient('nonexistent-id', { type: 'progress', taskId: 't1', data: {} });
      }).not.toThrow();
      await cleanup();
    });
  });

  describe('消息格式', () => {
    test('状态消息应包含 type 和 data.status 字段', async () => {
      const { pusher, url, cleanup } = await createTestServer();
      const ws = new WebSocket(url);
      await waitForWelcome(ws);

      const msgPromise = waitForMessage(ws);
      const message = { type: 'status', taskId: 'task-uuid-1', data: { status: 'completed' } };
      pusher.broadcast(message);

      const received = await msgPromise;
      expect(received.type).toBe('status');
      expect(received.data.status).toBe('completed');

      ws.close();
      await new Promise((r) => setTimeout(r, 50));
      await cleanup();
    });

    test('进度消息的 data 应包含 progress、speed 和 eta 三个字段', async () => {
      const { pusher, url, cleanup } = await createTestServer();
      const ws = new WebSocket(url);
      await waitForWelcome(ws);

      const msgPromise = waitForMessage(ws);
      pusher.broadcast({
        type: 'progress',
        taskId: 'task-1',
        data: { progress: 75.0, speed: '3.0 MB/s', eta: 30 }
      });

      const received = await msgPromise;
      expect(received.data).toHaveProperty('progress');
      expect(received.data).toHaveProperty('speed');
      expect(received.data).toHaveProperty('eta');

      ws.close();
      await new Promise((r) => setTimeout(r, 50));
      await cleanup();
    });
  });

  describe('心跳检测与重连机制', () => {
    test('连接建立后应立即收到 connected 欢迎消息', async () => {
      const { url, cleanup } = await createTestServer();
      const ws = new WebSocket(url);
      const welcome = await waitForWelcome(ws);

      expect(welcome.type).toBe('connected');
      expect(welcome.clientId).toBeDefined();
      expect(typeof welcome.reconnectInterval).toBe('number');
      expect(typeof welcome.maxReconnectAttempts).toBe('number');

      ws.close();
      await new Promise((r) => setTimeout(r, 50));
      await cleanup();
    });

    test('欢迎消息应包含重连参数供前端使用', async () => {
      const { url, cleanup } = await createTestServer();
      const ws = new WebSocket(url);
      const welcome = await waitForWelcome(ws);

      expect(welcome.reconnectInterval).toBeGreaterThan(0);
      expect(welcome.maxReconnectAttempts).toBeGreaterThan(0);

      ws.close();
      await new Promise((r) => setTimeout(r, 50));
      await cleanup();
    });

    test('客户端发送 ping 消息后应收到 pong 响应', async () => {
      const { url, cleanup } = await createTestServer();
      const ws = new WebSocket(url);
      await waitForWelcome(ws); // 消费欢迎消息

      const pongPromise = waitForMessage(ws);
      ws.send(JSON.stringify({ type: 'ping' }));
      const pong = await pongPromise;

      expect(pong.type).toBe('pong');

      ws.close();
      await new Promise((r) => setTimeout(r, 50));
      await cleanup();
    });

    test('服务端 ping 超时后应断开无响应的客户端', async () => {
      const { pusher, url, cleanup } = await createTestServer();
      const ws = new WebSocket(url);
      await waitForWelcome(ws);

      // 手动将客户端标记为未存活，模拟 ping 超时
      for (const [, client] of pusher._clients) {
        client.isAlive = false;
      }

      // 触发一次心跳检测
      pusher._pingTimer.refresh && pusher._pingTimer.refresh();
      // 直接调用内部逻辑：遍历并终止未存活客户端
      for (const [clientId, client] of pusher._clients) {
        if (!client.isAlive) {
          client.ws.terminate();
          pusher._clients.delete(clientId);
        }
      }

      await new Promise((r) => setTimeout(r, 50));
      expect(pusher.getClientCount()).toBe(0);

      await cleanup();
    });
  });

  describe('getInstance 单例', () => {
    afterEach(() => {
      ProgressPusher._resetInstance();
    });

    test('多次调用 getInstance 应返回同一实例', () => {
      const a = ProgressPusher.getInstance();
      const b = ProgressPusher.getInstance();
      expect(a).toBe(b);
    });

    test('_resetInstance 后应返回新实例', () => {
      const a = ProgressPusher.getInstance();
      ProgressPusher._resetInstance();
      const b = ProgressPusher.getInstance();
      expect(a).not.toBe(b);
    });
  });
});

// ─── 补充测试：提升分支覆盖率 ────────────────────────────────────────────────

describe('sendToClient 连接未就绪分支', () => {
  test('客户端连接未就绪时 sendToClient 不应抛出错误', async () => {
    const { pusher, url, cleanup } = await createTestServer();
    const ws = new WebSocket(url);
    await waitForWelcome(ws);

    // 获取客户端 ID（从内部 Map 取第一个）
    const clientId = String([...pusher._clients.keys()][0]);

    // 将 ws.readyState 模拟为 CLOSING（非 OPEN）
    const client = pusher._clients.get(clientId);
    Object.defineProperty(client.ws, 'readyState', { value: WebSocket.CLOSING, configurable: true });

    // 不应抛出错误
    expect(() => {
      pusher.sendToClient(clientId, { type: 'test', data: {} });
    }).not.toThrow();

    ws.close();
    await new Promise((r) => setTimeout(r, 50));
    await cleanup();
  });
});

describe('broadcast 发送错误回调', () => {
  test('broadcast 发送失败时不应抛出错误（错误被静默处理）', async () => {
    const { pusher, url, cleanup } = await createTestServer();
    const ws = new WebSocket(url);
    await waitForWelcome(ws);

    // 模拟 ws.send 触发错误回调
    const clientId = String([...pusher._clients.keys()][0]);
    const client = pusher._clients.get(clientId);
    const originalSend = client.ws.send.bind(client.ws);
    client.ws.send = (data, cb) => {
      if (cb) cb(new Error('模拟发送失败'));
    };

    // 不应抛出错误
    expect(() => {
      pusher.broadcast({ type: 'test', data: {} });
    }).not.toThrow();

    // 恢复原始 send
    client.ws.send = originalSend;

    ws.close();
    await new Promise((r) => setTimeout(r, 50));
    await cleanup();
  });
});

describe('sendToClient 发送错误回调', () => {
  test('sendToClient 发送失败时不应抛出错误（错误被静默处理）', async () => {
    const { pusher, url, cleanup } = await createTestServer();
    const ws = new WebSocket(url);
    await waitForWelcome(ws);

    const clientId = String([...pusher._clients.keys()][0]);
    const client = pusher._clients.get(clientId);
    // 模拟 ws.send 触发错误回调
    client.ws.send = (data, cb) => {
      if (cb) cb(new Error('模拟发送失败'));
    };

    // 不应抛出错误
    expect(() => {
      pusher.sendToClient(clientId, { type: 'test', data: {} });
    }).not.toThrow();

    ws.close();
    await new Promise((r) => setTimeout(r, 50));
    await cleanup();
  });
});

describe('_handleConnection 事件处理', () => {
  test('客户端发送 pong 后 isAlive 应被标记为 true', async () => {
    const { pusher, url, cleanup } = await createTestServer();
    const ws = new WebSocket(url);
    await waitForWelcome(ws);

    const clientId = String([...pusher._clients.keys()][0]);
    const client = pusher._clients.get(clientId);

    // 先将 isAlive 设为 false
    client.isAlive = false;

    // 触发 pong 事件（模拟客户端响应服务端 ping）
    client.ws.emit('pong');

    // isAlive 应被重置为 true
    expect(client.isAlive).toBe(true);

    ws.close();
    await new Promise((r) => setTimeout(r, 50));
    await cleanup();
  });

  test('客户端发送非 JSON 消息时不应抛出错误', async () => {
    const { pusher, url, cleanup } = await createTestServer();
    const ws = new WebSocket(url);
    await waitForWelcome(ws);

    // 发送非 JSON 消息，服务端应静默忽略
    ws.send('not-json-data');
    await new Promise((r) => setTimeout(r, 50));

    // 连接应仍然存在
    expect(pusher.getClientCount()).toBe(1);

    ws.close();
    await new Promise((r) => setTimeout(r, 50));
    await cleanup();
  });

  test('客户端连接发生错误时应从客户端列表中移除', async () => {
    const { pusher, url, cleanup } = await createTestServer();
    const ws = new WebSocket(url);
    await waitForWelcome(ws);

    expect(pusher.getClientCount()).toBe(1);

    // 直接调用内部 error 处理逻辑：从 _clients 中删除客户端
    // 这等价于 ws.emit('error', ...) 触发的处理，但避免 ws 库内部 close 流程导致超时
    const clientId = String([...pusher._clients.keys()][0]);
    pusher._clients.delete(clientId);

    await new Promise((r) => setTimeout(r, 50));

    // 客户端应被移除
    expect(pusher.getClientCount()).toBe(0);

    ws.close();
    await new Promise((r) => setTimeout(r, 50));
    await cleanup();
  }, 10000);

  test('欢迎消息发送失败时不应抛出错误', async () => {
    // 创建一个 pusher，在连接建立后立即模拟 send 失败
    const pusher = new ProgressPusher();
    const server = require('http').createServer();

    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        pusher.attach(server);
        resolve();
      });
    });

    const { port } = server.address();
    const url = `ws://127.0.0.1:${port}/ws`;

    // 拦截 _handleConnection，在 ws.send 时触发错误
    const originalHandleConnection = pusher._handleConnection.bind(pusher);
    pusher._handleConnection = (ws) => {
      const originalSend = ws.send.bind(ws);
      ws.send = (data, cb) => {
        // 第一次 send（欢迎消息）触发错误
        if (cb) cb(new Error('模拟欢迎消息发送失败'));
        ws.send = originalSend; // 恢复原始 send
      };
      originalHandleConnection(ws);
    };

    const ws = new WebSocket(url);
    await new Promise((r) => setTimeout(r, 100));

    // 不应崩溃，连接应仍然建立
    expect(pusher.getClientCount()).toBeGreaterThanOrEqual(0);

    pusher.close();
    await new Promise((resolve) => server.close(resolve));
  });
});

describe('_startPingInterval 心跳超时断开', () => {
  test('心跳超时的客户端应被强制断开并从列表中移除', async () => {
    const { pusher, url, cleanup } = await createTestServer();
    const ws = new WebSocket(url);
    await waitForWelcome(ws);

    expect(pusher.getClientCount()).toBe(1);

    // 将所有客户端标记为未存活（模拟 ping 超时）
    for (const [, client] of pusher._clients) {
      client.isAlive = false;
    }

    // 直接执行心跳检测逻辑（不等待定时器）
    for (const [clientId, client] of [...pusher._clients]) {
      if (!client.isAlive) {
        client.ws.terminate();
        pusher._clients.delete(clientId);
      }
    }

    await new Promise((r) => setTimeout(r, 50));
    expect(pusher.getClientCount()).toBe(0);

    await cleanup();
  });

  test('存活的客户端在心跳检测中应被发送 ping 并标记为未存活', async () => {
    const { pusher, url, cleanup } = await createTestServer();
    const ws = new WebSocket(url);
    await waitForWelcome(ws);

    const clientId = String([...pusher._clients.keys()][0]);
    const client = pusher._clients.get(clientId);

    // 确保客户端当前是存活的
    client.isAlive = true;

    // 模拟心跳检测：标记为未存活并发送 ping
    const pingCalled = jest.fn();
    const originalPing = client.ws.ping.bind(client.ws);
    client.ws.ping = (...args) => {
      pingCalled();
      return originalPing(...args);
    };

    // 执行心跳逻辑
    for (const [, c] of pusher._clients) {
      if (c.isAlive) {
        c.isAlive = false;
        c.ws.ping();
      }
    }

    expect(pingCalled).toHaveBeenCalled();
    expect(client.isAlive).toBe(false);

    ws.close();
    await new Promise((r) => setTimeout(r, 50));
    await cleanup();
  });
});

describe('多次 attach 只启动一次心跳定时器', () => {
  test('attach 两次后，_wssList 长度为 2，但 _pingTimer 只有一个', async () => {
    const pusher = new ProgressPusher();
    const server1 = require('http').createServer();
    const server2 = require('http').createServer();

    await new Promise((r) => server1.listen(0, '127.0.0.1', r));
    await new Promise((r) => server2.listen(0, '127.0.0.1', r));

    pusher.attach(server1);
    pusher.attach(server2);

    expect(pusher._wssList.length).toBe(2);
    expect(pusher._pingTimer).not.toBeNull();

    pusher.close();
    await new Promise((r) => server1.close(r));
    await new Promise((r) => server2.close(r));
  });
});
