# m3u8 Web 视频下载器

基于 Docker 部署的 m3u8 视频下载 Web 应用。输入影视网站 URL，自动解析剧集列表，通过 FFmpeg 下载并合并为 MP4 文件，支持在线播放与文件下载。

## 功能特性

- **自动解析**：输入影视网站 URL，自动提取页面中的 m3u8 视频链接和剧集列表
- **批量下载**：勾选多个剧集，一键提交批量下载任务
- **实时进度**：WebSocket 实时推送下载进度（百分比、速度、剩余时间）
- **并发控制**：可配置最大并发下载数，合理利用带宽资源
- **断点续传**：容器重启后自动恢复中断的下载任务
- **任务管理**：支持暂停、恢复、取消、重试、删除操作
- **在线播放**：已完成视频支持浏览器内在线播放（支持拖拽定位）和文件下载
- **日志查看**：实时查看每个任务的 FFmpeg 下载日志
- **动态配置**：通过 Web 界面修改下载路径，无需重启容器
- **NAS 友好**：支持 PUID/PGID 权限控制，兼容飞牛NAS fnOS、群晖、威联通等主流 NAS 平台

---

## 快速开始（5 分钟部署）

### 前置条件

- Docker 20.10+
- Docker Compose 2.0+

### 第一步：克隆项目并准备 FFmpeg

```bash
git clone https://github.com/your-org/m3u8-web-downloader.git
cd m3u8-web-downloader

# 自动下载适合当前架构的 FFmpeg 静态编译版本
chmod +x bin/download-ffmpeg.sh
./bin/download-ffmpeg.sh
```

### 第二步：启动服务

```bash
docker compose up -d --build
```

### 第三步：访问 Web 界面

容器启动后约 30 秒，在浏览器中访问：

```
http://localhost:5268
```

### 常用管理命令

```bash
# 查看实时日志
docker compose logs -f

# 停止服务（保留数据）
docker compose down

# 停止并删除所有数据（慎用）
docker compose down -v
```

---

## 环境变量配置

所有配置通过环境变量传入，在 `docker-compose.yml` 的 `environment` 部分修改。

| 变量名 | 默认值 | 说明 |
|--------|--------|------|
| `PORT` | `5268` | 容器内 HTTP 服务监听端口，需与 `ports` 右侧端口一致 |
| `MAX_CONCURRENT` | `3` | 最大并发下载任务数，建议范围 1-10，NAS 性能较弱时可设为 1 或 2 |
| `DOWNLOAD_DIR` | `/downloads` | 容器内视频文件保存目录，需与 volumes 中容器路径一致 |
| `DATABASE_PATH` | `/data/tasks.db` | SQLite 数据库文件的完整路径 |
| `LOG_LEVEL` | `info` | 日志级别：`debug` / `info` / `warn` / `error` |
| `PUID` | `1000` | 宿主机用户 UID，用于让容器以 NAS 用户身份写文件，避免权限问题 |
| `PGID` | `1000` | 宿主机用户 GID，同上 |
| `HTTPS_PORT` | `5269` | HTTPS 服务监听端口（启用 HTTPS 时生效） |
| `SSL_CERT_PATH` | `/data/certs/cert.pem` | 容器内 SSL 证书文件路径（文件存在时自动启用 HTTPS） |
| `SSL_KEY_PATH` | `/data/certs/key.pem` | 容器内 SSL 私钥文件路径 |
| `TEMP_DIR` | `/downloads/.temp` | 下载过程中临时文件目录 |

### 配置示例

```yaml
environment:
  - NODE_ENV=production
  - PORT=5268
  - MAX_CONCURRENT=3        # NAS 性能较弱可改为 1 或 2
  - DOWNLOAD_DIR=/downloads
  - DATABASE_PATH=/data/tasks.db
  - LOG_LEVEL=info
  - PUID=1000               # 通过 id 命令查询实际值
  - PGID=1000
```

---

## 数据持久化

容器使用两个目录存储数据，**必须挂载**到宿主机，否则容器重建后数据将全部丢失。

| 容器内路径 | 说明 | 宿主机路径示例 |
|-----------|------|--------------|
| `/data` | SQLite 任务数据库 | `./data` |
| `/downloads` | 已下载的 MP4 视频文件及临时文件 | `./downloads` |

---

## NAS 部署说明

在 NAS 上部署时，需将 `PUID` / `PGID` 设置为 NAS 宿主机用户的 UID/GID，避免下载文件出现权限问题。

在 NAS 终端（SSH）执行 `id` 命令查看当前用户的 UID/GID：

```bash
id
# 输出示例：uid=1000(admin) gid=1000(users)
```

各平台默认值参考：

| NAS 平台 | 默认 PUID | 默认 PGID |
|----------|-----------|-----------|
| 飞牛NAS fnOS | 1000 | 1000 |
| 群晖 Synology | 1026 | 100 |
| 威联通 QNAP | 1000 | 1000 |

> 建议以实际 `id` 命令输出为准，不同版本或自定义用户的值可能不同。

### 飞牛NAS fnOS

```bash
# 创建目录
mkdir -p /vol1/docker/m3u8-downloader/data
mkdir -p /vol1/docker/m3u8-downloader/downloads
```

```yaml
# docker-compose.yml 关键配置
volumes:
  - /vol1/docker/m3u8-downloader/data:/data
  - /vol1/docker/m3u8-downloader/downloads:/downloads
environment:
  - PUID=1000
  - PGID=1000
```

### 群晖 Synology

```bash
# 创建目录
mkdir -p /volume1/docker/m3u8-downloader/data
mkdir -p /volume1/docker/m3u8-downloader/downloads
```

```yaml
# docker-compose.yml 关键配置
volumes:
  - /volume1/docker/m3u8-downloader/data:/data
  - /volume1/docker/m3u8-downloader/downloads:/downloads
environment:
  - PUID=1026
  - PGID=100
```

### 威联通 QNAP

```bash
# 创建目录
mkdir -p /share/Container/m3u8-downloader/data
mkdir -p /share/Container/m3u8-downloader/downloads
```

```yaml
# docker-compose.yml 关键配置
volumes:
  - /share/Container/m3u8-downloader/data:/data
  - /share/Container/m3u8-downloader/downloads:/downloads
environment:
  - PUID=1000
  - PGID=1000
```

> 各平台完整部署配置请参考 `examples/` 目录下对应的 `docker-compose.*.yml` 文件，以及 [部署指南](docs/DEPLOYMENT.md)。

---

## Web 界面使用说明

### 解析剧集

1. 在顶部输入框中粘贴影视网站 URL（如 `https://ffzy-video.com/...`）
2. 点击 **解析** 按钮，等待后端请求并解析页面
3. 解析成功后，页面下方展示剧集列表（剧集名 + m3u8 链接）

### 选择并下载

1. 勾选需要下载的剧集（支持全选/取消全选）
2. 界面实时显示已选剧集数量
3. 点击 **提交下载** 将选中剧集加入下载队列

### 查看下载进度

- 任务列表实时展示每个任务的状态、进度条、下载速度和剩余时间
- 任务状态说明：
  - `pending`（待下载）：在等待队列中，等待空闲下载槽位
  - `downloading`（下载中）：正在下载，进度实时更新
  - `completed`（已完成）：下载完成，可播放或下载
  - `failed`（失败）：下载出错，可点击重试
  - `paused`（已暂停）：已暂停，可恢复
  - `cancelled`（已取消）：已取消

### 任务操作

| 操作 | 适用状态 | 说明 |
|------|---------|------|
| 暂停 | 下载中 | 暂停 FFmpeg 进程 |
| 恢复 | 已暂停 | 继续下载 |
| 取消 | 下载中 / 待下载 | 终止下载并清理临时文件 |
| 重试 | 失败 / 已取消 | 重新开始下载 |
| 播放 | 已完成 | 在浏览器内嵌播放器中播放 |
| 下载 | 已完成 | 触发浏览器文件下载 |
| 删除 | 任意状态 | 删除任务记录（已完成任务同时删除视频文件） |

### 配置下载路径

1. 点击页面右上角的 **设置** 图标（或配置区域）
2. 在下载路径输入框中填写新的容器内路径（如 `/downloads/movies`）
3. 点击 **保存** 即时生效，无需重启容器
4. 修改仅影响此后创建的新任务，已有任务不受影响

> 注意：新路径必须在容器内可访问，通常需要在 `docker-compose.yml` 中添加对应的 volume 挂载。

---

## 多架构镜像构建

本项目支持 `linux/amd64`（x86 NAS）和 `linux/arm64`（ARM NAS）两种架构。

### 准备多架构 FFmpeg

```bash
# 下载 amd64 版本
wget -O /tmp/ffmpeg-amd64.tar.xz \
  https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz
tar -xJf /tmp/ffmpeg-amd64.tar.xz -C /tmp
cp /tmp/ffmpeg-*-amd64-static/ffmpeg bin/ffmpeg-amd64
chmod +x bin/ffmpeg-amd64

# 下载 arm64 版本
wget -O /tmp/ffmpeg-arm64.tar.xz \
  https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-arm64-static.tar.xz
tar -xJf /tmp/ffmpeg-arm64.tar.xz -C /tmp
cp /tmp/ffmpeg-*-arm64-static/ffmpeg bin/ffmpeg-arm64
chmod +x bin/ffmpeg-arm64
```

### 构建并推送多架构镜像

```bash
# 创建多架构构建器（首次使用）
docker buildx create --name multiarch-builder --use
docker buildx inspect --bootstrap

# 构建并推送（同时包含 amd64 和 arm64）
docker buildx build \
  --platform linux/amd64,linux/arm64 \
  -t your-registry/m3u8-web-downloader:latest \
  --push \
  .
```

### 本地单架构构建

```bash
# 构建 amd64 镜像并加载到本地
docker buildx build --platform linux/amd64 \
  -t m3u8-web-downloader:amd64 --load .

# 构建 arm64 镜像并加载到本地
docker buildx build --platform linux/arm64 \
  -t m3u8-web-downloader:arm64 --load .
```

---

## 常见问题

遇到问题时，可先查看容器日志：

```bash
docker logs --tail 50 m3u8-web-downloader
```

常见问题快速索引：

- **容器无法启动**：检查 FFmpeg 文件是否存在、挂载目录是否有写入权限
- **解析返回空列表**：目标页面可能使用 JavaScript 动态加载，暂不支持
- **下载任务失败**：m3u8 链接可能已过期，重新解析页面后重试
- **文件权限错误**：检查 `PUID`/`PGID` 是否与宿主机用户一致
- **进度不更新**：检查 WebSocket 连接，若使用反向代理需配置 WebSocket 转发
- **端口冲突**：修改 `docker-compose.yml` 中左侧端口号

详细故障排查请参考 [故障排查指南](docs/TROUBLESHOOTING.md)。

---

## 开发者指南

如需参与开发、调试或扩展本项目，请参考 [开发者指南](docs/DEVELOPER.md)，内容包括：

- 开发环境搭建（Node.js、FFmpeg、本地运行）
- 项目结构说明
- 核心模块介绍（解析器、下载器、任务管理器等）
- 测试运行（单元测试、属性测试、覆盖率报告）
- 代码规范（注释语言、模块风格、错误处理）
- 扩展开发指南（添加 API、解析策略、数据库 Schema）

API 接口文档请参考 [API 文档](docs/API.md)。

---

## 更新日志

请参考 [CHANGELOG.md](CHANGELOG.md)。
