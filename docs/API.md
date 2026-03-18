# m3u8-web-downloader API 文档

## 概述

本文档描述 m3u8-web-downloader 后端服务的所有 API 接口。

- **基础地址**：`http://localhost:5268`
- **数据格式**：请求体和响应体均为 JSON（`Content-Type: application/json`）
- **实时通信**：WebSocket 地址 `ws://localhost:5268/ws`

### 通用响应格式

所有 API 响应均包含 `success` 字段：

成功响应：`{ "success": true, ... }`

失败响应：`{ "success": false, "error": "错误描述" }`

### 任务状态枚举

| 状态值 | 说明 |
|--------|------|
| `pending` | 等待下载（队列中） |
| `downloading` | 下载中 |
| `paused` | 已暂停 |
| `completed` | 已完成 |
| `failed` | 下载失败 |
| `cancelled` | 已取消 |
| `recovering` | 待恢复（容器重启后的中断任务） |

### 限流规则

| 端点 | 限制 |
|------|------|
| `POST /api/parse` | 每分钟最多 10 次 |
| 其他 API 端点 | 每分钟最多 100 次 |
| `GET /api/health` | 不限流 |

超出限制时返回 HTTP 429：`{ "success": false, "error": "请求过于频繁，请稍后再试" }`

---

## 1. 解析页面

### POST /api/parse

解析目标影视网站页面，提取剧集列表和 m3u8 链接。

#### 请求体

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `url` | string | 是 | 目标页面 URL，必须为合法的 http/https 地址 |

请求示例：

    POST /api/parse
    Content-Type: application/json

    {
      "url": "https://example.com/video.html"
    }

#### 响应

**成功（200 OK）**

    {
      "success": true,
      "data": {
        "title": "某某电视剧",
        "episodes": [
          { "name": "第01集", "url": "https://cdn.example.com/ep01.m3u8" },
          { "name": "第02集", "url": "https://cdn.example.com/ep02.m3u8" }
        ]
      }
    }

**成功但无剧集（200 OK）**

    {
      "success": true,
      "data": { "title": null, "episodes": [] },
      "message": "未找到任何剧集，请检查 URL 是否正确"
    }

**URL 格式无效（400 Bad Request）**

    { "success": false, "error": "无效的 URL 格式" }

**目标页面请求失败（502 Bad Gateway）**

    { "success": false, "error": "网络请求失败: ECONNREFUSED" }

#### 响应字段说明

| 字段 | 类型 | 说明 |
|------|------|------|
| `data.title` | string 或 null | 从页面提取的片名（匹配"片名：xxx"格式），未找到时为 null |
| `data.episodes` | array | 剧集列表，可能为空数组 |
| `data.episodes[].name` | string | 剧集名称 |
| `data.episodes[].url` | string | m3u8 链接（已校验为 http/https 协议，已去重） |

---

## 2. 任务管理

### POST /api/tasks

提交下载任务，每个剧集创建一个独立任务。

#### 请求体

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `title` | string | 否 | 片名，用于生成输出文件名（格式：`{片名}_{剧集名}.mp4`），缺省时仅用剧集名 |
| `episodes` | array | 是 | 剧集列表，至少包含一个元素 |
| `episodes[].name` | string | 是 | 剧集名称，不能为空 |
| `episodes[].url` | string | 是 | m3u8 链接，必须为合法的 m3u8 URL |

请求示例：

    POST /api/tasks
    Content-Type: application/json

    {
      "title": "某某电视剧",
      "episodes": [
        { "name": "第01集", "url": "https://cdn.example.com/ep01.m3u8" },
        { "name": "第02集", "url": "https://cdn.example.com/ep02.m3u8" }
      ]
    }

#### 响应

**成功（200 OK）**

    {
      "success": true,
      "taskIds": [
        "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
        "b2c3d4e5-f6a7-8901-bcde-f12345678901"
      ]
    }

**参数错误（400 Bad Request）**

    { "success": false, "error": "请至少选择一个剧集" }
    { "success": false, "error": "剧集名称不能为空" }
    { "success": false, "error": "剧集 \"第01集\" 的 URL 不是有效的 m3u8 链接" }

**服务器错误（500 Internal Server Error）**

    { "success": false, "error": "数据库写入失败" }

#### 响应字段说明

| 字段 | 类型 | 说明 |
|------|------|------|
| `taskIds` | string[] | 创建的任务 ID 列表，顺序与请求中的 `episodes` 一一对应 |

---

### GET /api/tasks

获取所有任务列表，按创建时间倒序排列。

#### 请求参数

无

#### 响应

**成功（200 OK）**

    {
      "success": true,
      "tasks": [
        {
          "id": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
          "title": "某某电视剧",
          "episodeName": "第01集",
          "status": "downloading",
          "progress": 45.5,
          "speed": "2.50 MB/s",
          "eta": 120,
          "outputPath": "/downloads/某某电视剧_第01集.mp4",
          "errorMessage": null,
          "createdAt": "2024-01-01T00:00:00.000Z",
          "updatedAt": "2024-01-01T00:05:00.000Z"
        }
      ]
    }

#### 任务对象字段说明

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | string | 任务唯一标识（UUID） |
| `title` | string | 片名 |
| `episodeName` | string | 剧集名称 |
| `status` | string | 任务状态，见任务状态枚举 |
| `progress` | number | 下载进度（0-100） |
| `speed` | string | 当前下载速度（如 "2.50 MB/s"），未下载时为空字符串 |
| `eta` | number | 预计剩余时间（秒），未下载时为 0 |
| `outputPath` | string | 输出文件的容器内路径 |
| `errorMessage` | string 或 null | 失败原因，仅 `failed` 状态时有值 |
| `createdAt` | string | 创建时间（ISO 8601 格式） |
| `updatedAt` | string | 最后更新时间（ISO 8601 格式） |

---

### POST /api/tasks/:taskId/pause

暂停指定任务。仅 `downloading` 状态的任务可暂停。

#### 路径参数

| 参数 | 类型 | 说明 |
|------|------|------|
| `taskId` | string | 任务 ID |

#### 响应

**成功（200 OK）**：`{ "success": true }`

**任务 ID 无效（400 Bad Request）**：`{ "success": false, "error": "无效的任务 ID" }`

**任务不存在（404 Not Found）**：`{ "success": false, "error": "任务不存在: a1b2c3d4-..." }`

**状态不允许（400 Bad Request）**：`{ "success": false, "error": "任务当前状态不允许暂停" }`

---

### POST /api/tasks/:taskId/resume

恢复指定任务。仅 `paused` 状态的任务可恢复。

#### 路径参数

| 参数 | 类型 | 说明 |
|------|------|------|
| `taskId` | string | 任务 ID |

#### 响应

**成功（200 OK）**：`{ "success": true }`

**任务不存在（404 Not Found）**：`{ "success": false, "error": "任务不存在: a1b2c3d4-..." }`

**状态不允许（400 Bad Request）**：`{ "success": false, "error": "任务当前状态不允许恢复" }`

---

### POST /api/tasks/:taskId/cancel

取消指定任务。`downloading`、`paused`、`pending` 状态的任务可取消。取消后会终止 FFmpeg 进程并删除临时文件。

#### 路径参数

| 参数 | 类型 | 说明 |
|------|------|------|
| `taskId` | string | 任务 ID |

#### 响应

**成功（200 OK）**：`{ "success": true }`

**任务不存在（404 Not Found）**：`{ "success": false, "error": "任务不存在: a1b2c3d4-..." }`

---

### POST /api/tasks/:taskId/retry

重试指定任务。仅 `failed` 或 `cancelled` 状态的任务可重试。

#### 路径参数

| 参数 | 类型 | 说明 |
|------|------|------|
| `taskId` | string | 任务 ID |

#### 响应

**成功（200 OK）**：`{ "success": true }`

**任务不存在（404 Not Found）**：`{ "success": false, "error": "任务不存在: a1b2c3d4-..." }`

**状态不允许（400 Bad Request）**：`{ "success": false, "error": "任务当前状态不允许重试" }`

---

### DELETE /api/tasks/:taskId

删除指定任务。若任务状态为 `completed`，同时删除对应的 MP4 文件。

#### 路径参数

| 参数 | 类型 | 说明 |
|------|------|------|
| `taskId` | string | 任务 ID |

#### 响应

**成功（200 OK）**：`{ "success": true }`

**任务不存在（404 Not Found）**：`{ "success": false, "error": "任务不存在: a1b2c3d4-..." }`

---

### GET /api/tasks/:taskId/logs

获取指定任务的完整 FFmpeg 日志内容。

#### 路径参数

| 参数 | 类型 | 说明 |
|------|------|------|
| `taskId` | string | 任务 ID |

#### 响应

**成功（200 OK）**

    {
      "success": true,
      "logs": "ffmpeg version 6.0 ...\nInput #0, hls, from 'https://...':\n..."
    }

**任务不存在（404 Not Found）**：`{ "success": false, "error": "任务不存在: a1b2c3d4-..." }`

#### 响应字段说明

| 字段 | 类型 | 说明 |
|------|------|------|
| `logs` | string | FFmpeg 标准输出和标准错误的完整内容，任务未开始时为空字符串 |

---

## 3. 视频文件访问

### GET /api/videos/:taskId

获取已完成任务的视频流，支持 HTTP Range 请求（用于浏览器在线播放和拖拽定位）。

#### 路径参数

| 参数 | 类型 | 说明 |
|------|------|------|
| `taskId` | string | 任务 ID，对应任务状态必须为 `completed` |

#### 请求头

| 请求头 | 说明 |
|--------|------|
| `Range` | 可选，指定请求的字节范围，格式：`bytes=start-end` 或 `bytes=start-` |

#### 响应

**完整文件（200 OK，无 Range 请求头）**

    HTTP/1.1 200 OK
    Content-Type: video/mp4
    Content-Length: 104857600
    Accept-Ranges: bytes

**分段内容（206 Partial Content，有 Range 请求头）**

    HTTP/1.1 206 Partial Content
    Content-Type: video/mp4
    Content-Length: 1048576
    Content-Range: bytes 0-1048575/104857600
    Accept-Ranges: bytes

**Range 不合法（416 Range Not Satisfiable）**：`{ "success": false, "error": "请求范围不合法" }`

**任务未完成或文件不存在（404 Not Found）**

    { "success": false, "error": "任务尚未完成，当前状态: downloading" }
    { "success": false, "error": "视频文件不存在: 某某电视剧_第01集.mp4" }

---

### GET /api/videos/:taskId/download

下载已完成任务的视频文件，触发浏览器文件下载对话框。

#### 路径参数

| 参数 | 类型 | 说明 |
|------|------|------|
| `taskId` | string | 任务 ID，对应任务状态必须为 `completed` |

#### 响应

**成功（200 OK）**

    HTTP/1.1 200 OK
    Content-Type: video/mp4
    Content-Length: 104857600
    Content-Disposition: attachment; filename="..."; filename*=UTF-8''...

文件名使用 RFC 5987 编码，支持中文文件名。

**任务未完成或文件不存在（404 Not Found）**：`{ "success": false, "error": "任务尚未完成，当前状态: downloading" }`

---

## 4. 配置管理

### GET /api/config

获取当前系统配置。

#### 请求参数

无

#### 响应

**成功（200 OK）**

    {
      "success": true,
      "config": {
        "maxConcurrent": 3,
        "downloadDir": "/downloads"
      }
    }

#### 响应字段说明

| 字段 | 类型 | 说明 |
|------|------|------|
| `config.maxConcurrent` | number | 当前最大并发下载数（1-10） |
| `config.downloadDir` | string | 当前下载目录路径（容器内路径）。优先级：数据库配置 > DOWNLOAD_DIR 环境变量 > 默认值 /downloads |

---

### PUT /api/config

更新系统配置。`maxConcurrent` 和 `downloadDir` 均为可选字段，可单独更新。

#### 请求体

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `maxConcurrent` | number | 否 | 最大并发下载数，必须为 1-10 之间的整数 |
| `downloadDir` | string | 否 | 下载目录路径（容器内路径），不能为空字符串 |

请求示例：

    PUT /api/config
    Content-Type: application/json

    {
      "maxConcurrent": 5,
      "downloadDir": "/downloads/movies"
    }

#### 响应

**成功（200 OK）**：`{ "success": true }`

**并发数无效（400 Bad Request）**：`{ "success": false, "error": "并发数必须在 1-10 之间" }`

**下载路径为空（400 Bad Request）**：`{ "success": false, "error": "下载路径不能为空" }`

**目录创建失败（500 Internal Server Error）**：`{ "success": false, "error": "无法创建目录 /downloads/movies: Permission denied" }`

#### downloadDir 更新逻辑

1. 验证 `downloadDir` 为非空字符串，否则返回 400
2. 若路径不存在，尝试递归创建目录（`fs.mkdirSync(path, { recursive: true })`）
3. 目录创建失败则返回 500，原 `downloadDir` 保持不变
4. 成功后写入数据库 `config` 表并更新内存配置
5. 新路径仅影响此后创建的新任务，已有任务的输出路径不受影响

---

## 5. 健康检查

### GET /api/health

检查服务健康状态，包含内存和磁盘使用情况。此端点不受限流限制。

#### 请求参数

无

#### 响应

**正常（200 OK）**

    {
      "status": "ok",
      "memory": {
        "rss": 52428800,
        "heapTotal": 20971520,
        "heapUsed": 15728640,
        "external": 1048576
      },
      "disk": {
        "total": 107374182400,
        "free": 53687091200,
        "used": 53687091200,
        "usedPercent": 50
      }
    }

**监控数据获取失败时仍返回正常（200 OK）**

    {
      "status": "ok",
      "monitorError": "获取磁盘信息失败: ENOENT"
    }

#### 响应字段说明

| 字段 | 类型 | 说明 |
|------|------|------|
| `status` | string | 服务状态，始终为 "ok" |
| `memory.rss` | number | 常驻内存集大小（字节） |
| `memory.heapTotal` | number | V8 堆总大小（字节） |
| `memory.heapUsed` | number | V8 堆已用大小（字节） |
| `memory.external` | number | V8 管理的 C++ 对象占用内存（字节） |
| `disk.total` | number | 下载目录所在磁盘总容量（字节） |
| `disk.free` | number | 可用空间（字节） |
| `disk.used` | number | 已用空间（字节） |
| `disk.usedPercent` | number | 使用率（0-100） |
| `monitorError` | string | 监控数据获取失败时的错误信息（可选字段） |

---

## 6. WebSocket 接口

### 连接

    WebSocket: ws://host:5268/ws

客户端建立连接后，服务端立即推送欢迎消息：

    {
      "type": "connected",
      "clientId": "1",
      "reconnectInterval": 3000,
      "maxReconnectAttempts": 10
    }

### 心跳保活

客户端可发送 ping 消息保持连接：

    { "type": "ping" }

服务端响应：

    { "type": "pong" }

服务端也会定期（默认 30 秒）向客户端发送 WebSocket 协议层的 ping 帧，若客户端未响应则断开连接。

### 服务端推送消息

#### 进度消息（type: "progress"）

下载中的任务每秒至少推送一次进度更新：

    {
      "type": "progress",
      "taskId": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
      "data": {
        "progress": 45.5,
        "speed": "2.50 MB/s",
        "eta": 120
      }
    }

| 字段 | 类型 | 说明 |
|------|------|------|
| `taskId` | string | 任务 ID |
| `data.progress` | number | 下载进度（0-100） |
| `data.speed` | string | 当前下载速度（如 "2.50 MB/s" 或 "512.00 KB/s"） |
| `data.eta` | number | 预计剩余时间（秒） |

#### 状态消息（type: "status"）

任务状态发生变化时推送（包括完成、失败、暂停、取消等）：

    {
      "type": "status",
      "taskId": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
      "data": {
        "status": "completed"
      }
    }

失败时附带错误信息：

    {
      "type": "status",
      "taskId": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
      "data": {
        "status": "failed",
        "errorMessage": "FFmpeg 进程异常退出，退出码: 1"
      }
    }

| 字段 | 类型 | 说明 |
|------|------|------|
| `taskId` | string | 任务 ID |
| `data.status` | string | 新状态，见任务状态枚举 |
| `data.errorMessage` | string | 失败原因（仅 `failed` 状态时存在） |

### 前端示例代码

    const ws = new WebSocket('ws://localhost:5268/ws');

    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.type === 'progress') {
        updateProgress(msg.taskId, msg.data.progress, msg.data.speed, msg.data.eta);
      } else if (msg.type === 'status') {
        updateTaskStatus(msg.taskId, msg.data.status, msg.data.errorMessage);
      }
    };

    // 发送心跳保活
    setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'ping' }));
      }
    }, 15000);

---

## 7. HTTP 状态码汇总

| 状态码 | 说明 | 场景 |
|--------|------|------|
| 200 | 成功 | 请求正常处理 |
| 206 | 部分内容 | Range 请求成功 |
| 400 | 请求参数错误 | URL 格式无效、剧集为空、路径为空、并发数超范围等 |
| 404 | 资源不存在 | 任务不存在、视频文件不存在 |
| 416 | Range 不合法 | Range 请求头格式错误或超出文件范围 |
| 429 | 请求过于频繁 | 触发限流 |
| 500 | 服务器内部错误 | 数据库错误、目录创建失败等 |
| 502 | 上游请求失败 | 解析目标页面时网络错误或 HTTP 错误 |
