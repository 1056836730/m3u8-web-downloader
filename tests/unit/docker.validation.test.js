'use strict';

/**
 * Docker 容器构建验证测试
 * 静态验证 Docker 相关配置文件的正确性，无需实际运行 docker build
 *
 * 需求映射：需求 10 - Docker 部署
 */

const fs = require('fs');
const path = require('path');

// 项目根目录（m3u8-web-downloader/）
const ROOT = path.resolve(__dirname, '../../');

// ─── 辅助函数 ─────────────────────────────────────────────────────────────────

/**
 * 读取文件内容，若不存在返回 null
 * @param {string} relPath - 相对于项目根目录的路径
 * @returns {string|null}
 */
function readFile(relPath) {
  const fullPath = path.join(ROOT, relPath);
  if (!fs.existsSync(fullPath)) return null;
  return fs.readFileSync(fullPath, 'utf-8');
}

/**
 * 检查文件是否存在
 * @param {string} relPath
 * @returns {boolean}
 */
function fileExists(relPath) {
  return fs.existsSync(path.join(ROOT, relPath));
}

// ─── 测试套件 ─────────────────────────────────────────────────────────────────

describe('Docker 配置文件静态验证', () => {

  // ── 1. 必要文件存在性检查 ──────────────────────────────────────────────────

  describe('必要文件存在性', () => {
    test('Dockerfile 存在', () => {
      expect(fileExists('Dockerfile')).toBe(true);
    });

    test('docker-compose.yml 存在', () => {
      expect(fileExists('docker-compose.yml')).toBe(true);
    });

    test('docker-entrypoint.sh 存在', () => {
      expect(fileExists('docker-entrypoint.sh')).toBe(true);
    });

    test('package.json 存在', () => {
      expect(fileExists('package.json')).toBe(true);
    });

    test('src/server.js 存在', () => {
      expect(fileExists('src/server.js')).toBe(true);
    });

    test('src/routes/api.js 存在', () => {
      expect(fileExists('src/routes/api.js')).toBe(true);
    });

    test('bin/download-ffmpeg.sh 存在', () => {
      expect(fileExists('bin/download-ffmpeg.sh')).toBe(true);
    });

    test('src/config.js 存在', () => {
      expect(fileExists('src/config.js')).toBe(true);
    });
  });

  // ── 2. Dockerfile 内容验证 ─────────────────────────────────────────────────

  describe('Dockerfile 内容验证', () => {
    let dockerfile;

    beforeAll(() => {
      dockerfile = readFile('Dockerfile');
    });

    test('基础镜像为 node:18-alpine', () => {
      expect(dockerfile).toMatch(/FROM node:18-alpine/);
    });

    test('设置了 WORKDIR /app', () => {
      expect(dockerfile).toMatch(/WORKDIR \/app/);
    });

    test('安装了 su-exec（用于切换用户）', () => {
      expect(dockerfile).toMatch(/su-exec/);
    });

    test('安装了 wget 和 xz（用于 FFmpeg 下载）', () => {
      expect(dockerfile).toMatch(/wget/);
      expect(dockerfile).toMatch(/xz/);
    });

    test('复制了 package.json 并执行 npm ci', () => {
      expect(dockerfile).toMatch(/COPY package\*\.json/);
      expect(dockerfile).toMatch(/npm ci/);
    });

    test('复制了 src/ 目录', () => {
      expect(dockerfile).toMatch(/COPY src\//);
    });

    test('复制了 public/ 目录', () => {
      expect(dockerfile).toMatch(/COPY public\//);
    });

    test('复制了 docker-entrypoint.sh 并赋予执行权限', () => {
      expect(dockerfile).toMatch(/COPY docker-entrypoint\.sh/);
      expect(dockerfile).toMatch(/chmod \+x \/docker-entrypoint\.sh/);
    });

    test('创建了 /data 和 /downloads 目录', () => {
      expect(dockerfile).toMatch(/mkdir -p \/data \/downloads/);
    });

    test('暴露了端口 5268', () => {
      expect(dockerfile).toMatch(/EXPOSE 5268/);
    });

    test('配置了健康检查（/api/health）', () => {
      expect(dockerfile).toMatch(/HEALTHCHECK/);
      expect(dockerfile).toMatch(/\/api\/health/);
    });

    test('ENTRYPOINT 指向 docker-entrypoint.sh', () => {
      expect(dockerfile).toMatch(/ENTRYPOINT \["\/docker-entrypoint\.sh"\]/);
    });

    test('CMD 启动 node src/server.js', () => {
      expect(dockerfile).toMatch(/CMD \["node", "src\/server\.js"\]/);
    });

    test('设置了 NODE_ENV 环境变量', () => {
      expect(dockerfile).toMatch(/NODE_ENV=production/);
    });

    test('设置了 PORT 环境变量', () => {
      expect(dockerfile).toMatch(/PORT=5268/);
    });

    test('设置了 FFMPEG_PATH 环境变量', () => {
      expect(dockerfile).toMatch(/FFMPEG_PATH=\/app\/bin\/ffmpeg/);
    });

    test('FFmpeg 处理逻辑：支持预下载或自动下载', () => {
      // 验证 Dockerfile 包含 FFmpeg 的条件处理逻辑
      expect(dockerfile).toMatch(/bin\/ffmpeg/);
      expect(dockerfile).toMatch(/download-ffmpeg\.sh/);
    });

    test('支持多架构构建：包含 TARGETARCH 参数', () => {
      // 验证 Dockerfile 使用 ARG TARGETARCH 声明目标架构参数
      expect(dockerfile).toMatch(/ARG TARGETARCH/);
    });

    test('支持多架构构建：根据架构选择 FFmpeg 二进制文件', () => {
      // 验证 Dockerfile 使用 TARGETARCH 变量选择对应架构的 FFmpeg
      expect(dockerfile).toMatch(/ffmpeg-\$\{TARGETARCH\}/);
    });

    test('支持多架构构建：包含架构说明注释', () => {
      // 验证 Dockerfile 包含多架构支持的说明注释
      expect(dockerfile).toMatch(/linux\/amd64/);
      expect(dockerfile).toMatch(/linux\/arm64/);
    });
  });

  // ── 3. docker-compose.yml 内容验证 ────────────────────────────────────────

  describe('docker-compose.yml 内容验证', () => {
    let compose;

    beforeAll(() => {
      compose = readFile('docker-compose.yml');
    });

    test('使用 version 3.8', () => {
      expect(compose).toMatch(/version: ['"]3\.8['"]/);
    });

    test('定义了 m3u8-downloader 服务', () => {
      expect(compose).toMatch(/m3u8-downloader:/);
    });

    test('映射了端口 5268:5268', () => {
      expect(compose).toMatch(/5268:5268/);
    });

    test('挂载了 ./data:/data（数据库持久化）', () => {
      expect(compose).toMatch(/\.\/data:\/data/);
    });

    test('挂载了 ./downloads:/downloads（视频文件持久化）', () => {
      expect(compose).toMatch(/\.\/downloads:\/downloads/);
    });

    test('设置了 NODE_ENV=production', () => {
      expect(compose).toMatch(/NODE_ENV=production/);
    });

    test('设置了 PUID 和 PGID 环境变量', () => {
      expect(compose).toMatch(/PUID=/);
      expect(compose).toMatch(/PGID=/);
    });

    test('配置了 restart: unless-stopped', () => {
      expect(compose).toMatch(/restart: unless-stopped/);
    });

    test('配置了健康检查（/api/health）', () => {
      expect(compose).toMatch(/healthcheck:/);
      expect(compose).toMatch(/\/api\/health/);
    });

    test('包含多架构构建参数（TARGETARCH）', () => {
      // 验证 docker-compose.yml 包含 TARGETARCH 构建参数，支持多架构构建
      expect(compose).toMatch(/TARGETARCH/);
    });
  });

  // ── 4. docker-entrypoint.sh 内容验证 ──────────────────────────────────────

  describe('docker-entrypoint.sh 内容验证', () => {
    let entrypoint;

    beforeAll(() => {
      entrypoint = readFile('docker-entrypoint.sh');
    });

    test('使用 #!/bin/sh shebang', () => {
      expect(entrypoint).toMatch(/^#!\/bin\/sh/);
    });

    test('读取 PUID 环境变量（默认 1000）', () => {
      expect(entrypoint).toMatch(/PUID=\$\{PUID:-1000\}/);
    });

    test('读取 PGID 环境变量（默认 1000）', () => {
      expect(entrypoint).toMatch(/PGID=\$\{PGID:-1000\}/);
    });

    test('使用 addgroup 创建组', () => {
      expect(entrypoint).toMatch(/addgroup/);
    });

    test('使用 adduser 创建用户', () => {
      expect(entrypoint).toMatch(/adduser/);
    });

    test('修正目录权限（chown）', () => {
      expect(entrypoint).toMatch(/chown -R/);
    });

    test('使用 su-exec 切换用户执行命令', () => {
      expect(entrypoint).toMatch(/su-exec/);
    });

    test('使用 exec 传递命令参数', () => {
      expect(entrypoint).toMatch(/exec su-exec/);
    });
  });

  // ── 5. package.json 验证 ───────────────────────────────────────────────────

  describe('package.json 验证', () => {
    let pkg;

    beforeAll(() => {
      const content = readFile('package.json');
      pkg = JSON.parse(content);
    });

    test('start 脚本不包含 Windows 专用命令（chcp）', () => {
      // 容器内运行 Linux，start 脚本不能有 chcp
      expect(pkg.scripts.start).not.toMatch(/chcp/);
    });

    test('start 脚本启动 node src/server.js', () => {
      expect(pkg.scripts.start).toMatch(/node src\/server\.js/);
    });

    test('Node.js 引擎要求 >= 18', () => {
      expect(pkg.engines.node).toMatch(/>=\s*18/);
    });

    test('包含 express 依赖', () => {
      expect(pkg.dependencies).toHaveProperty('express');
    });

    test('包含 ws 依赖（WebSocket）', () => {
      expect(pkg.dependencies).toHaveProperty('ws');
    });

    test('包含 sql.js 依赖（SQLite）', () => {
      // 注意：toHaveProperty 会将 '.' 解析为路径，需用 in 操作符检查含点的键名
      expect('sql.js' in pkg.dependencies).toBe(true);
    });

    test('包含 uuid 依赖', () => {
      expect(pkg.dependencies).toHaveProperty('uuid');
    });
  });

  // ── 6. 健康检查端点验证 ────────────────────────────────────────────────────

  describe('健康检查端点验证', () => {
    test('api.js 中定义了 GET /health 路由', () => {
      const apiContent = readFile('src/routes/api.js');
      expect(apiContent).toMatch(/router\.get\(['"]\/health['"]/);
    });

    test('健康检查返回 status: ok', () => {
      const apiContent = readFile('src/routes/api.js');
      expect(apiContent).toMatch(/status.*ok/);
    });

    test('server.js 挂载了 /api 路由', () => {
      const serverContent = readFile('src/server.js');
      expect(serverContent).toMatch(/app\.use\(['"]\/api['"],\s*apiRouter\)/);
    });

    test('server.js 引入了 api 路由模块', () => {
      const serverContent = readFile('src/server.js');
      expect(serverContent).toMatch(/require\(['"]\.\/routes\/api['"]\)/);
    });
  });

  // ── 7. 环境变量一致性验证 ──────────────────────────────────────────────────

  describe('环境变量一致性验证', () => {
    test('config.js 中的默认端口与 Dockerfile 一致（5268）', () => {
      const configContent = readFile('src/config.js');
      const dockerfile = readFile('Dockerfile');
      // config.js 默认端口
      expect(configContent).toMatch(/5268/);
      // Dockerfile 中的 PORT 环境变量
      expect(dockerfile).toMatch(/PORT=5268/);
    });

    test('config.js 中的默认下载目录与 Dockerfile 一致（/downloads）', () => {
      const configContent = readFile('src/config.js');
      const dockerfile = readFile('Dockerfile');
      expect(configContent).toMatch(/\/downloads/);
      expect(dockerfile).toMatch(/DOWNLOAD_DIR=\/downloads/);
    });

    test('config.js 中的数据库路径与 Dockerfile 一致（/data/tasks.db）', () => {
      const configContent = readFile('src/config.js');
      const dockerfile = readFile('Dockerfile');
      expect(configContent).toMatch(/\/data\/tasks\.db/);
      expect(dockerfile).toMatch(/DATABASE_PATH=\/data\/tasks\.db/);
    });

    test('config.js 中的 FFmpeg 路径与 Dockerfile 一致（/app/bin/ffmpeg）', () => {
      const configContent = readFile('src/config.js');
      const dockerfile = readFile('Dockerfile');
      expect(configContent).toMatch(/\/app\/bin\/ffmpeg/);
      expect(dockerfile).toMatch(/FFMPEG_PATH=\/app\/bin\/ffmpeg/);
    });
  });

});
