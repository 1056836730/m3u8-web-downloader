'use strict';

const { WebSocketServer, WebSocket } = require('ws');
const config = require('../config');

/**
 * ProgressPusher - 通过 WebSocket 向前端推送实时进度
 *
 * 功能：
 * - 管理所有 WebSocket 客户端连接
 * - 向所有客户端广播消息（broadcast）
 * - 向指定客户端发送消息（sendToClient）
 * - 心跳检测（ping/pong），自动清理断开的连接
 * - 单例模式，方便其他模块调用
 */
class ProgressPusher {
  constructor() {
    /**
     * 已挂载的 WebSocket 服务器列表（支持同时挂载 HTTP 和 HTTPS 服务器）
     * @type {WebSocketServer[]}
     */
    this._wssList = [];

    /**
     * 已连接的客户端映射表
     * key: clientId (string)
     * value: { ws: WebSocket, isAlive: boolean }
     */
    this._clients = new Map();

    /** 心跳检测定时器 */
    this._pingTimer = null;

    /** 客户端 ID 自增计数器 */
    this._clientIdCounter = 0;
  }

  /**
   * 将 ProgressPusher 挂载到已有的 HTTP/HTTPS 服务器上，启动 WebSocket 服务。
   * 可多次调用，分别挂载到 HTTP 和 HTTPS 服务器，共享同一套客户端管理逻辑。
   *
   * @param {import('http').Server} httpServer  HTTP 或 HTTPS 服务器实例
   */
  attach(httpServer) {
    // 创建 WebSocket 服务器，挂载到 /ws 路径
    const wss = new WebSocketServer({ server: httpServer, path: '/ws' });

    wss.on('connection', (ws) => {
      this._handleConnection(ws);
    });

    this._wssList.push(wss);

    // 仅在第一次挂载时启动心跳检测定时器（避免重复启动）
    if (this._wssList.length === 1) {
      this._startPingInterval();
    }

    console.log('[ProgressPusher] WebSocket 服务已启动，路径: /ws');
  }

  /**
   * 向所有已连接的客户端广播消息。
   *
   * @param {object} message  要广播的消息对象，将被序列化为 JSON 字符串
   */
  broadcast(message) {
    const payload = JSON.stringify(message);

    for (const [clientId, client] of this._clients) {
      if (client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(payload, (err) => {
          if (err) {
            console.warn(`[ProgressPusher] 广播消息失败 (clientId=${clientId}): ${err.message}`);
          }
        });
      }
    }
  }

  /**
   * 向指定客户端发送消息。
   *
   * @param {string} clientId  目标客户端 ID
   * @param {object} message   要发送的消息对象，将被序列化为 JSON 字符串
   */
  sendToClient(clientId, message) {
    const client = this._clients.get(clientId);

    if (!client) {
      console.warn(`[ProgressPusher] 客户端不存在 (clientId=${clientId})`);
      return;
    }

    if (client.ws.readyState !== WebSocket.OPEN) {
      console.warn(`[ProgressPusher] 客户端连接未就绪 (clientId=${clientId}, state=${client.ws.readyState})`);
      return;
    }

    const payload = JSON.stringify(message);
    client.ws.send(payload, (err) => {
      if (err) {
        console.warn(`[ProgressPusher] 发送消息失败 (clientId=${clientId}): ${err.message}`);
      }
    });
  }

  /**
   * 获取当前已连接的客户端数量。
   *
   * @returns {number} 客户端数量
   */
  getClientCount() {
    return this._clients.size;
  }

  /**
   * 关闭 WebSocket 服务器，清理所有资源。
   */
  close() {
    // 停止心跳检测
    if (this._pingTimer) {
      clearInterval(this._pingTimer);
      this._pingTimer = null;
    }

    // 关闭所有客户端连接
    for (const [, client] of this._clients) {
      client.ws.terminate();
    }
    this._clients.clear();

    // 关闭所有 WebSocket 服务器实例
    for (const wss of this._wssList) {
      wss.close();
    }
    this._wssList = [];

    console.log('[ProgressPusher] WebSocket 服务已关闭');
  }

  // ─── 私有方法 ────────────────────────────────────────────────────────────────

  /**
   * 处理新的 WebSocket 连接。
   *
   * @param {WebSocket} ws  新连接的 WebSocket 实例
   */
  _handleConnection(ws) {
    // 为新客户端分配唯一 ID
    const clientId = String(++this._clientIdCounter);

    // 注册客户端，初始标记为存活
    this._clients.set(clientId, { ws, isAlive: true });

    console.log(`[ProgressPusher] 客户端已连接 (clientId=${clientId})，当前连接数: ${this._clients.size}`);

    // 发送欢迎消息，携带重连参数供前端使用
    const welcomeMsg = JSON.stringify({
      type: 'connected',
      clientId,
      reconnectInterval: config.websocket.reconnectInterval,
      maxReconnectAttempts: config.websocket.maxReconnectAttempts
    });
    ws.send(welcomeMsg, (err) => {
      if (err) {
        console.warn(`[ProgressPusher] 发送欢迎消息失败 (clientId=${clientId}): ${err.message}`);
      }
    });

    // 监听 pong 响应，标记客户端为存活
    ws.on('pong', () => {
      const client = this._clients.get(clientId);
      if (client) {
        client.isAlive = true;
      }
    });

    // 监听客户端发来的消息（支持前端发送 ping 保活）
    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'ping') {
          // 响应前端心跳 ping
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'pong' }));
          }
          // 同时标记服务端侧也存活
          const client = this._clients.get(clientId);
          if (client) {
            client.isAlive = true;
          }
        }
      } catch (_) {
        // 忽略非 JSON 消息
      }
    });

    // 监听客户端主动断开
    ws.on('close', () => {
      this._clients.delete(clientId);
      console.log(`[ProgressPusher] 客户端已断开 (clientId=${clientId})，当前连接数: ${this._clients.size}`);
    });

    // 监听连接错误
    ws.on('error', (err) => {
      console.warn(`[ProgressPusher] 客户端连接错误 (clientId=${clientId}): ${err.message}`);
      this._clients.delete(clientId);
    });
  }

  /**
   * 启动心跳检测定时器。
   * 每隔 pingInterval 毫秒向所有客户端发送 ping，
   * 若客户端未在下一个周期前响应 pong，则断开连接。
   */
  _startPingInterval() {
    const interval = config.websocket.pingInterval;

    this._pingTimer = setInterval(() => {
      for (const [clientId, client] of this._clients) {
        if (!client.isAlive) {
          // 上一个周期未收到 pong，强制断开
          console.warn(`[ProgressPusher] 客户端心跳超时，强制断开 (clientId=${clientId})`);
          client.ws.terminate();
          this._clients.delete(clientId);
          continue;
        }

        // 标记为未存活，等待 pong 响应
        client.isAlive = false;
        client.ws.ping();
      }
    }, interval);

    // 防止定时器阻止进程退出
    if (this._pingTimer.unref) {
      this._pingTimer.unref();
    }
  }
}

// ─── 单例模式 ────────────────────────────────────────────────────────────────

/** @type {ProgressPusher|null} 单例实例 */
let _instance = null;

/**
 * 获取 ProgressPusher 单例实例。
 *
 * @returns {ProgressPusher}
 */
function getInstance() {
  if (!_instance) {
    _instance = new ProgressPusher();
  }
  return _instance;
}

/**
 * 重置单例实例（仅用于测试）。
 */
function _resetInstance() {
  if (_instance) {
    _instance.close();
    _instance = null;
  }
}

module.exports = ProgressPusher;
module.exports.getInstance = getInstance;
module.exports._resetInstance = _resetInstance;
