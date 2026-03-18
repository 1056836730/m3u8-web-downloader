# m3u8-web-downloader 开发者指南

本文档面向希望参与开发、调试或扩展本项目的开发者。

---

## 目录

1. [开发环境搭建](#1-开发环境搭建)
2. [项目结构](#2-项目结构)
3. [核心模块说明](#3-核心模块说明)
4. [本地开发运行](#4-本地开发运行)
5. [测试](#5-测试)
6. [代码规范](#6-代码规范)
7. [扩展开发指南](#7-扩展开发指南)
8. [多架构镜像构建](#8-多架构镜像构建)
9. [常见开发问题](#9-常见开发问题)

---

## 1. 开发环境搭建

### 1.1 前置依赖

| 工具 | 最低版本 | 说明 |
|------|----------|------|
| Node.js | 18.x | 运行时环境 |
| npm | 8.x | 包管理器（随 Node.js 附带） |
| FFmpeg | 6.x | 视频处理（本地开发需手动准备） |
| Docker | 20.10 | 容器化运行（可选，用于集成测试） |
| Docker Compose | 2.0 | 容器编排（可选） |

### 1.2 克隆并安装依赖

```bash
git clone https://github.com/your-org/m3u8-web-downloader.git
cd m3u8-web-downloader/m3u8-web-downloader
npm install
```

### 1.3 准备 FFmpeg 二进制

本地开发时需要将 FFmpeg 静态编译版本放置到 `bin/` 目录：

```bash
# Linux/macOS（amd64）
mkdir -p bin
curl -L https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz \
  | tar -xJ --strip-components=1 -C bin/ --wildcards '*/ffmpeg'
chmod +x bin/ffmpeg

# macOS（通过 Homebrew）
brew install ffmpeg
# 然后将 ffmpeg 可执行文件复制到 bin/ 目录，或修改 FFMPEG_PATH 环境变量指向系统 ffmpeg
```

> Windows 开发者可从 [gyan.dev](https://www.gyan.dev/ffmpeg/builds/) 下载静态编译版本，解压后将 `ffmpeg.exe` 放入 `bin/` 目录。

### 1.4 配置本地环境变量

在 `m3u8-web-downloader/` 目录下创建 `.env` 文件（不会被提交到 Git）：

```bash
# .env（本地开发配置）
NODE_ENV=development
PORT=5268
MAX_CONCURRENT=3
DOWNLOAD_DIR=./downloads
DATABASE_PATH=./data/tasks.db
FFMPEG_PATH=./bin/ffmpeg
LOG_LEVEL=debug
TEMP_DIR=./downloads/.temp
```

创建本地数据目录：

```bash
mkdir -p downloads/.temp data
```

---

## 2. 项目结构

```
m3u8-web-downloader/
├── bin/
│   └── ffmpeg                    # FFmpeg 预编译二进制（不提交到 Git）
├── src/
│   ├── server.js                 # Express 应用入口，HTTP/HTTPS 服务器启动
│   ├── config.js                 # 配置管理（读取环境变量，提供默认值）
│   ├── parser/
│   │   ├── index.js              # 页面解析器主模块（parse 方法入口）
│   │   └── extractors.js         # 提取策略（正则提取、CSS 选择器提取）
│   ├── task/
│   │   ├── TaskManager.js        # 任务管理器（单例，生命周期管理）
│   │   ├── Downloader.js         # 下载器（FFmpeg 进程封装）
│   │   └── Queue.js              # 并发队列（activeQueue / waitingQueue）
│   ├── database/
│   │   ├── db.js                 # SQLite 连接、初始化、CRUD 操作
│   │   └── schema.sql            # 数据库表结构定义
│   ├── websocket/
│   │   └── ProgressPusher.js     # WebSocket 进度推送（单例，广播进度消息）
│   ├── routes/
│   │   ├── api.js                # RESTful API 路由（解析、任务、配置）
│   │   └── files.js              # 文件服务路由（视频流、下载）
│   └── utils/
│       ├── logger.js             # 日志工具（分模块日志，支持日志级别）
│       ├── validators.js         # 输入验证（URL、任务参数）
│       └── monitor.js            # 系统监控（内存、磁盘使用情况）
├── public/
│   ├── index.html                # 前端主页面
│   ├── style.css                 # 样式文件
│   └── app.js                    # 前端 JavaScript（WebSocket、API 调用）
├── tests/
│   ├── unit/                     # 单元测试（Jest）
│   └── property/                 # 属性测试（Jest + fast-check）
├── docs/
│   ├── API.md                    # API 接口文档
│   ├── DEPLOYMENT.md             # 部署指南
│   ├── DEVELOPER.md              # 本文档
│   └── TROUBLESHOOTING.md        # 故障排查指南
├── Dockerfile                    # 多阶段构建，支持 amd64/arm64
├── docker-compose.yml            # 本地/NAS 部署配置
├── docker-entrypoint.sh          # 容器启动脚本（PUID/PGID 权限处理）
├── jest.setup.js                 # Jest 全局初始化（Windows UTF-8 编码修复）
├── jest.fc.setup.js              # fast-check 全局配置（numRuns=100）
└── package.json
```

---

## 3. 核心模块说明

### 3.1 配置模块（`src/config.js`）

所有配置通过环境变量注入，`config.js` 提供默认值。

**重要**：`config.downloadDir` 在运行时可能被数据库中的值覆盖（需求 11.8）。服务器启动时（`server.js` 的 `start()` 函数中），`initDatabase()` 完成后会查询 `config` 表中的 `downloadDir`，若存在则覆盖 `config.downloadDir`。

因此，读取当前生效的下载目录时，应直接读取 `config.downloadDir`，而不是 `process.env.DOWNLOAD_DIR`。

### 3.2 数据库模块（`src/database/db.js`）

使用 `sql.js`（SQLite 的 WebAssembly 版本）实现持久化，无需系统级 SQLite 依赖。

主要导出函数：

| 函数 | 说明 |
|------|------|
| `initDatabase()` | 初始化数据库，执行 schema.sql 建表 |
| `closeDatabase()` | 持久化并关闭数据库（优雅关闭时调用） |
| `getConfig(key)` | 读取 config 表中的配置值 |
| `setConfig(key, value)` | 写入 config 表中的配置值 |
| `createTask(task)` | 创建任务记录 |
| `updateTask(id, fields)` | 更新任务字段 |
| `getTask(id)` | 按 ID 查询任务 |
| `getAllTasks()` | 查询所有任务（按创建时间倒序） |
| `deleteTask(id)` | 删除任务记录 |

数据库文件路径由 `config.databasePath` 决定，默认为 `/data/tasks.db`。

### 3.3 页面解析器（`src/parser/`）

解析流程（`src/parser/index.js`）：

1. 使用 `axios` 请求目标 URL，设置浏览器 User-Agent
2. 优先使用正则表达式提取 `剧集名$m3u8链接` 格式
3. 正则无结果时，使用 `cheerio` 解析 HTML，查找 `.playlist` 容器中的 `input[name="copy_ffm3u8[]"]` 和 `a[href*=".m3u8"]`
4. 校验 URL 协议（仅保留 http/https）并去重
5. 提取片名（匹配 `片名：xxx` 格式）

提取策略实现在 `src/parser/extractors.js`，与主流程解耦，便于单独测试。

### 3.4 任务管理器（`src/task/TaskManager.js`）

单例模式，通过 `TaskManager.getInstance()` 获取实例。

**生命周期**：

```
创建 → pending（等待队列）→ downloading（下载中）→ completed / failed / cancelled
                                    ↓
                               paused（已暂停）→ downloading（恢复）
```

容器重启时，`downloading` 状态的任务会被重置为 `recovering`，下次调度时自动恢复。

**并发控制**（`src/task/Queue.js`）：

- `activeQueue`：当前正在下载的任务（上限为 `maxConcurrent`）
- `waitingQueue`：等待下载的任务（FIFO）
- 任务完成/取消/失败时，自动从 `waitingQueue` 取出下一个任务启动

### 3.5 下载器（`src/task/Downloader.js`）

封装 FFmpeg 子进程，通过 `-progress pipe:1` 解析进度输出。

FFmpeg 调用参数（关键参数）：

```bash
ffmpeg \
  -user_agent "Mozilla/5.0 ..." \
  -i "https://example.com/video.m3u8" \
  -c copy \
  -bsf:a aac_adtstoasc \
  -http_persistent 1 \
  -reconnect 1 \
  -reconnect_streamed 1 \
  -reconnect_delay_max 10 \
  -timeout 30000000 \
  -rw_timeout 30000000 \
  -loglevel warning \
  -progress pipe:1 \
  "/downloads/片名_第01集.mp4"
```

进度解析：从 FFmpeg 的 `progress` 输出中提取 `out_time_us`（已处理时长）和 `total_size`（已下载字节数），计算进度百分比和下载速度。

### 3.6 进度推送器（`src/websocket/ProgressPusher.js`）

单例模式，通过 `ProgressPusher.getInstance()` 获取实例。

- `pusher.attach(server)`：将 WebSocket 服务挂载到 HTTP/HTTPS 服务器
- `pusher.broadcast(message)`：向所有已连接客户端广播消息
- 每秒推送一次进度（`config.websocket.progressInterval = 1000ms`）
- 每 30 秒发送一次 WebSocket ping 帧保活（`config.websocket.pingInterval = 30000ms`）

---

## 4. 本地开发运行

### 4.1 启动开发服务器

```bash
cd m3u8-web-downloader

# 加载 .env 文件并启动（需要 dotenv-cli，或手动 export 环境变量）
node -r dotenv/config src/server.js

# 或直接 export 环境变量后启动
export NODE_ENV=development DATABASE_PATH=./data/tasks.db DOWNLOAD_DIR=./downloads FFMPEG_PATH=./bin/ffmpeg
node src/server.js
```

服务启动后访问 `http://localhost:5268`。

### 4.2 Windows 开发

Windows 环境下中文日志可能出现乱码，使用以下命令启动：

```bash
# 切换代码页为 UTF-8 后启动
chcp 65001 && node src/server.js

# 或使用 package.json 中预置的脚本
npm run start:win
```

### 4.3 调试模式

设置 `LOG_LEVEL=debug` 可输出详细日志，包括 FFmpeg 命令参数、数据库操作等：

```bash
LOG_LEVEL=debug node src/server.js
```

---

## 5. 测试

### 5.1 测试框架

| 工具 | 用途 |
|------|------|
| Jest | 测试运行器，单元测试和属性测试均使用 |
| fast-check | 属性测试（基于属性的随机测试） |

### 5.2 运行测试

```bash
# 运行所有测试
npm test

# 仅运行单元测试
npm run test:unit

# 仅运行属性测试
npm run test:property

# 运行测试并生成覆盖率报告
npm run test:coverage

# Windows 环境（解决中文乱码）
npm run test:win
```

> 注意：测试使用 `--runInBand` 串行执行，避免并发测试之间的状态干扰。

### 5.3 测试目录结构

```
tests/
├── unit/                         # 单元测试
│   ├── parser.test.js            # 解析器单元测试
│   ├── Downloader.test.js        # 下载器单元测试
│   ├── TaskManager.test.js       # 任务管理器单元测试
│   ├── Queue.test.js             # 并发队列单元测试
│   ├── api.test.js               # API 路由集成测试
│   ├── files.test.js             # 文件服务单元测试
│   ├── db.test.js                # 数据库模块单元测试
│   ├── ProgressPusher.test.js    # WebSocket 推送单元测试
│   ├── utils.test.js             # 工具模块单元测试
│   ├── monitor.test.js           # 监控模块单元测试
│   ├── server.test.js            # 服务器启动集成测试
│   ├── resume.test.js            # 断点续传测试
│   ├── restart-recovery.test.js  # 容器重启恢复测试
│   ├── concurrent.test.js        # 并发控制测试
│   ├── download.e2e.test.js      # 下载端到端测试
│   ├── parser.e2e.test.js        # 解析端到端测试
│   ├── performance.test.js       # 性能测试
│   └── docker.validation.test.js # Docker 配置验证测试
└── property/                     # 属性测试（fast-check）
    ├── parser.property.test.js   # 属性 1-3：解析器属性
    ├── ui.property.test.js       # 属性 4-6：UI 交互属性
    ├── downloader.property.test.js # 属性 7-8：下载器属性
    ├── taskmanager.property.test.js # 属性 9-11, 14-17：任务管理属性
    ├── progresspusher.property.test.js # 属性 12-13：进度推送属性
    ├── fileservice.property.test.js # 属性 18：文件服务属性
    ├── logger.property.test.js   # 属性 19：日志属性
    ├── config.property.test.js   # 属性 20-27：配置属性
    └── downloadpath.property.test.js # 属性 22-27：下载路径配置属性
```

### 5.4 测试夹具（Fixtures）

测试用的 HTML 页面和 m3u8 文件位于 `tests/fixtures/`：

| 文件 | 用途 |
|------|------|
| `standard.html` | 标准格式页面（`剧集名$m3u8链接`） |
| `css-selector.html` | CSS 选择器格式页面（`.playlist` 容器） |
| `mixed.html` | 混合格式页面 |
| `invalid-urls.html` | 包含非法 URL 的页面（用于校验测试） |
| `empty.html` | 空页面（用于空结果测试） |
| `test.m3u8` | 测试用 m3u8 文件 |
| `broken.m3u8` | 损坏的 m3u8 文件（用于错误处理测试） |
| `index.js` | 夹具工具函数（读取夹具文件的辅助方法） |

### 5.5 属性测试说明

属性测试使用 `fast-check` 生成随机输入，验证系统在任意输入下的正确性。

全局配置（`jest.fc.setup.js`）：

- `numRuns: 100`：每个属性最少运行 100 次迭代
- `endOnFailure: true`：发现反例后立即停止

每个属性测试文件的标签格式：

```javascript
fc.assert(
  fc.property(/* 生成器 */, (input) => {
    // 验证逻辑
  }),
  { seed: 42 } // 可选：固定种子用于复现失败
);
```

复现失败的属性测试：

```bash
# fast-check 失败时会输出 seed 和 path，使用相同参数可复现
# 例如：seed: -1234567890, path: "0:1:2"
```

### 5.6 覆盖率报告

```bash
npm run test:coverage
```

覆盖率报告生成在 `coverage/lcov-report/index.html`，用浏览器打开查看详细报告。

覆盖率目标：全局行覆盖率 ≥ 80%（在 `package.json` 的 `coverageThreshold` 中配置）。

---

## 6. 代码规范

### 6.1 注释语言

**所有代码注释必须使用中文编写**，包括：

- 函数/方法的 JSDoc 注释
- 行内注释
- 模块顶部说明注释

示例：

```javascript
/**
 * 解析目标页面，提取剧集列表
 * @param {string} url - 目标页面 URL
 * @returns {Promise<{title: string|null, episodes: Array}>} 解析结果
 */
async function parse(url) {
  // 步骤 1：请求页面 HTML
  const html = await fetchPage(url);
  // ...
}
```

### 6.2 模块风格

- 使用 CommonJS（`require` / `module.exports`），不使用 ES Modules
- 文件顶部添加 `'use strict';`
- 单例模式使用静态 `getInstance()` 方法

### 6.3 错误处理

- 所有异步函数使用 `async/await` + `try/catch`
- 路由层捕获错误后通过 `next(err)` 传递给全局错误处理中间件
- 错误信息使用中文，便于用户理解

### 6.4 日志规范

使用 `src/utils/logger.js` 提供的 `createLogger(moduleName)` 创建模块级日志器：

```javascript
const { createLogger } = require('../utils/logger');
const logger = createLogger('MyModule');

logger.debug('调试信息');
logger.info('普通信息');
logger.warn('警告信息');
logger.error('错误信息', err.message);
```

日志级别由 `LOG_LEVEL` 环境变量控制，开发时建议设为 `debug`。

---

## 7. 扩展开发指南

### 7.1 添加新的 API 端点

在 `src/routes/api.js` 中添加新路由：

```javascript
// 示例：添加 GET /api/stats 端点
router.get('/stats', async (req, res, next) => {
  try {
    const stats = await getStats();
    res.json({ success: true, data: stats });
  } catch (err) {
    next(err); // 传递给全局错误处理中间件
  }
});
```

### 7.2 添加新的解析策略

在 `src/parser/extractors.js` 中添加新的提取函数，然后在 `src/parser/index.js` 的 `parse()` 方法中调用：

```javascript
// src/parser/extractors.js
/**
 * 使用新策略提取剧集列表
 * @param {string} html - 页面 HTML
 * @returns {Array<{name: string, url: string}>} 剧集列表
 */
function extractByNewStrategy(html) {
  // 实现新的提取逻辑
}

module.exports = { extractByRegex, extractBySelector, extractByNewStrategy };
```

### 7.3 修改数据库 Schema

1. 修改 `src/database/schema.sql`，添加新表或字段
2. 在 `src/database/db.js` 的 `initDatabase()` 中添加迁移逻辑（使用 `IF NOT EXISTS` 或 `ALTER TABLE`）
3. 添加对应的 CRUD 函数
4. 更新 `tests/unit/db.test.js` 中的测试

### 7.4 添加新的属性测试

在 `tests/property/` 目录下创建新的测试文件，遵循以下模板：

```javascript
'use strict';

const fc = require('fast-check');

/**
 * 属性 N：属性描述
 * 验证需求：需求编号
 */
describe('模块名称属性测试', () => {
  test('属性 N：属性描述', () => {
    fc.assert(
      fc.property(
        fc.string(), // 生成器
        (input) => {
          // 验证逻辑，返回 true 表示属性成立
          return someCondition(input);
        }
      ),
      {
        // 可选：固定种子便于复现
        // seed: 42
      }
    );
  });
});
```

---

## 8. 多架构镜像构建

本项目支持 `linux/amd64` 和 `linux/arm64` 两种架构。

### 8.1 前置准备

```bash
# 启用 Docker Buildx（Docker 20.10+ 已内置）
docker buildx create --name multiarch --use
docker buildx inspect --bootstrap
```

### 8.2 构建并推送多架构镜像

```bash
# 替换 your-registry/m3u8-web-downloader 为实际镜像地址
docker buildx build \
  --platform linux/amd64,linux/arm64 \
  --tag your-registry/m3u8-web-downloader:latest \
  --push \
  .
```

> 注意：多架构构建需要为每种架构准备对应的 FFmpeg 静态编译版本。
> 构建前确认 `bin/` 目录中的 FFmpeg 与目标架构匹配，或在 Dockerfile 中通过 `ARG TARGETARCH` 动态下载。

### 8.3 本地测试特定架构

```bash
# 仅构建 amd64 镜像（不推送，用于本地测试）
docker buildx build \
  --platform linux/amd64 \
  --tag m3u8-web-downloader:test \
  --load \
  .

# 运行测试
docker run --rm m3u8-web-downloader:test node src/server.js
```

---

## 9. 常见开发问题

### 9.1 测试时数据库路径错误

**症状**：测试报错 `SQLITE_CANTOPEN` 或 `no such file or directory`

**原因**：测试环境未设置 `DATABASE_PATH` 环境变量，默认路径 `/data/tasks.db` 在本地不存在

**解决**：在 `jest.setup.js` 或测试文件中设置环境变量：

```javascript
process.env.DATABASE_PATH = ':memory:'; // 使用内存数据库
// 或
process.env.DATABASE_PATH = './data/test.db';
```

### 9.2 Windows 下中文日志乱码

**症状**：控制台输出中文显示为乱码（如 `???`）

**解决**：

```bash
# 方式一：切换代码页
chcp 65001

# 方式二：使用预置脚本
npm run start:win
npm run test:win
```

### 9.3 FFmpeg 进程无法启动

**症状**：下载任务立即失败，日志显示 `spawn ENOENT` 或 `permission denied`

**解决**：

```bash
# 确认 FFmpeg 路径正确
ls -la bin/ffmpeg

# 确认执行权限
chmod +x bin/ffmpeg

# 确认 FFMPEG_PATH 环境变量指向正确路径
echo $FFMPEG_PATH
```

### 9.4 属性测试失败后如何复现

fast-check 失败时会输出类似以下信息：

```
Property failed after 42 tests
{ seed: -1234567890, path: "0:1:2", endOnFailure: true }
Counterexample: ["invalid-input"]
```

使用相同的 `seed` 和 `path` 复现：

```javascript
fc.assert(
  fc.property(fc.string(), (s) => { /* ... */ }),
  { seed: -1234567890, path: '0:1:2' }
);
```

### 9.5 端口被占用

**症状**：启动时报错 `EADDRINUSE: address already in use :::5268`

**解决**：

```bash
# 查找占用端口的进程
lsof -i :5268
# 或
netstat -tlnp | grep 5268

# 终止进程
kill -9 <PID>

# 或修改 PORT 环境变量使用其他端口
PORT=8080 node src/server.js
```

---

如有问题，请查阅 [故障排查指南](./TROUBLESHOOTING.md) 或提交 Issue。
