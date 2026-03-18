# m3u8-web-downloader 部署指南

本文档介绍如何通过 Docker 部署 m3u8-web-downloader，包括快速开始、环境配置、NAS 专项部署、HTTPS 配置及常见问题排查。

---

## 目录

1. [快速开始](#1-快速开始)
2. [环境要求](#2-环境要求)
3. [配置说明](#3-配置说明)
4. [Volume 挂载说明](#4-volume-挂载说明)
5. [NAS 部署指南](#5-nas-部署指南)
6. [HTTPS 配置](#6-https-配置)
7. [多架构支持](#7-多架构支持)
8. [健康检查](#8-健康检查)
9. [升级指南](#9-升级指南)
10. [常见问题](#10-常见问题)

---

## 1. 快速开始

### 1.1 克隆项目并准备 FFmpeg

```bash
# 克隆项目
git clone https://github.com/your-org/m3u8-web-downloader.git
cd m3u8-web-downloader

# 下载 FFmpeg 静态编译版本（自动检测当前架构）
chmod +x bin/download-ffmpeg.sh
./bin/download-ffmpeg.sh
```

### 1.2 一键启动

```bash
# 构建镜像并在后台启动服务
docker compose up -d --build
```

### 1.3 访问 Web 界面

服务启动后（约 30 秒），在浏览器中访问：

```
http://localhost:5268
```

### 1.4 常用管理命令

```bash
# 查看实时日志
docker compose logs -f

# 停止服务（保留数据）
docker compose down

# 停止并删除所有数据（慎用）
docker compose down -v
```

---

## 2. 环境要求

### 2.1 支持的操作系统

| 操作系统 | 支持情况 |
|----------|----------|
| Linux（Ubuntu、Debian、CentOS 等） | 完全支持 |
| macOS | 支持（开发/测试用途） |
| Windows（WSL2） | 支持 |
| 飞牛NAS fnOS | 完全支持 |
| 群晖 DSM 7.x | 完全支持 |
| 威联通 QTS 5.x | 完全支持 |

### 2.2 Docker 版本要求

| 组件 | 最低版本 | 推荐版本 |
|------|----------|----------|
| Docker Engine | 20.10 | 24.x 或更高 |
| Docker Compose | 2.0（Compose V2） | 2.20 或更高 |

> 检查版本：`docker --version` 和 `docker compose version`

### 2.3 硬件要求

| 资源 | 最低配置 | 推荐配置 |
|------|----------|----------|
| CPU | 1 核 | 2 核或更多 |
| 内存 | 256 MB | 512 MB 或更多 |
| 磁盘空间 | 视频文件大小而定 | 充足的存储空间 |

---

## 3. 配置说明

所有配置通过环境变量传入，可在 `docker-compose.yml` 的 `environment` 部分修改。

### 3.1 环境变量完整说明

| 变量名 | 默认值 | 必填 | 说明 |
|--------|--------|------|------|
| `PORT` | `5268` | 否 | 容器内 HTTP 服务监听端口，需与 `ports` 右侧端口一致 |
| `MAX_CONCURRENT` | `3` | 否 | 最大并发下载任务数，建议范围 1-10，NAS 性能较弱时可设为 1 或 2 |
| `DOWNLOAD_DIR` | `/downloads` | 否 | 容器内视频文件保存目录，需与 volumes 中容器路径一致 |
| `DATABASE_PATH` | `/data/tasks.db` | 否 | SQLite 数据库文件的完整路径，需与 volumes 中容器路径一致 |
| `LOG_LEVEL` | `info` | 否 | 日志详细程度：`debug`（最详细）/ `info`（推荐）/ `warn` / `error`（最少） |
| `PUID` | `1000` | 否 | 宿主机用户 UID，用于让容器以 NAS 用户身份写文件，避免权限问题 |
| `PGID` | `1000` | 否 | 宿主机用户 GID，同上 |
| `HTTPS_PORT` | `5269` | 否 | HTTPS 服务监听端口（启用 HTTPS 时生效） |
| `SSL_CERT_PATH` | `/data/certs/cert.pem` | 否 | 容器内 SSL 证书文件路径（文件存在时自动启用 HTTPS） |
| `SSL_KEY_PATH` | `/data/certs/key.pem` | 否 | 容器内 SSL 私钥文件路径 |
| `NODE_ENV` | `production` | 否 | 运行模式，生产环境固定填 `production` |
| `FFMPEG_PATH` | `/app/bin/ffmpeg` | 否 | 容器内 FFmpeg 二进制路径，通常无需修改 |
| `TEMP_DIR` | `/downloads/.temp` | 否 | 下载过程中临时文件目录 |

### 3.2 配置示例

```yaml
environment:
  # 运行模式，生产环境固定填 production
  - NODE_ENV=production
  # 服务监听端口，需与 ports 右侧端口一致
  - PORT=5268
  # 最大并发下载数，NAS 性能较弱可改为 1 或 2
  - MAX_CONCURRENT=3
  # 容器内视频下载目录
  - DOWNLOAD_DIR=/downloads
  # 数据库文件路径
  - DATABASE_PATH=/data/tasks.db
  # 日志级别：debug / info / warn / error
  - LOG_LEVEL=info
  # NAS 用户 UID/GID（通过 id 命令查询）
  - PUID=1000
  - PGID=1000
```

---

## 4. Volume 挂载说明

容器使用两个持久化目录，**必须挂载**到宿主机，否则容器重建后数据将全部丢失。

### 4.1 `/data` — 数据库目录

- **用途**：存放 SQLite 任务数据库（`tasks.db`）
- **重要性**：必须挂载，否则容器重启后所有任务记录丢失
- **挂载配置**：

```yaml
volumes:
  - ./data:/data    # 相对路径（本地开发）
  # 或使用绝对路径（NAS 部署）
  # - /vol1/docker/m3u8-downloader/data:/data
```

### 4.2 `/downloads` — 下载目录

- **用途**：存放已下载的 MP4 视频文件及临时文件（`.temp` 子目录）
- **重要性**：必须挂载，否则容器重启后已下载文件丢失
- **建议**：挂载到存储空间充足的目录
- **挂载配置**：

```yaml
volumes:
  - ./downloads:/downloads    # 相对路径（本地开发）
  # 或使用绝对路径（NAS 部署）
  # - /vol1/docker/m3u8-downloader/downloads:/downloads
```

### 4.3 各平台路径参考

| 平台 | data 目录示例 | downloads 目录示例 |
|------|--------------|-------------------|
| 本地 Linux/macOS | `./data` | `./downloads` |
| 飞牛NAS fnOS | `/vol1/docker/m3u8-downloader/data` | `/vol1/docker/m3u8-downloader/downloads` |
| 群晖 Synology | `/volume1/docker/m3u8-downloader/data` | `/volume1/docker/m3u8-downloader/downloads` |
| 威联通 QNAP | `/share/Container/m3u8-downloader/data` | `/share/Container/m3u8-downloader/downloads` |

> 挂载目录需确保宿主机用户（PUID/PGID 对应的用户）具有读写权限。

---

## 5. NAS 部署指南

### 5.1 前置准备：查询 PUID / PGID

容器通过 `PUID` 和 `PGID` 环境变量以 NAS 宿主机用户身份运行，从而避免下载文件的权限问题。部署前需先确认当前用户的 UID 和 GID。

在 NAS 终端（SSH 或内置终端）中执行：

```bash
id
```

输出示例：

```
uid=1000(admin) gid=1000(users) groups=1000(users),100(everyone)
```

- `uid=1000` → 对应 `PUID=1000`
- `gid=1000` → 对应 `PGID=1000`

各平台默认值参考：

| NAS 平台 | 默认 PUID | 默认 PGID | 说明 |
|----------|-----------|-----------|------|
| 飞牛NAS fnOS | 1000 | 1000 | admin 用户默认值 |
| 群晖 Synology | 1026 | 100 | admin 用户默认值 |
| 威联通 QNAP | 1000 | 1000 | admin 用户默认值 |

> 建议以实际 `id` 命令输出为准，不同版本或自定义用户的值可能不同。

---

### 5.2 飞牛NAS fnOS 部署

#### 准备目录

在 fnOS 文件管理器中创建目录，或通过 SSH 终端执行：

```bash
mkdir -p /vol1/docker/m3u8-downloader/data
mkdir -p /vol1/docker/m3u8-downloader/downloads
```

#### 通过 Docker Compose 部署（推荐）

1. 打开 fnOS 控制台，进入 **Docker** → **项目（Compose）**
2. 点击 **新建项目**，填写项目名称（如 `m3u8-downloader`）
3. 在编辑器中粘贴以下配置：

```yaml
version: '3.8'

services:
  m3u8-downloader:
    # 替换为实际发布的镜像地址
    image: ghcr.io/your-org/m3u8-web-downloader:latest
    container_name: m3u8-web-downloader
    ports:
      # 宿主机端口:容器端口，左侧可按需修改
      - "5268:5268"
    volumes:
      # 数据库持久化目录
      - /vol1/docker/m3u8-downloader/data:/data
      # 视频文件持久化目录
      - /vol1/docker/m3u8-downloader/downloads:/downloads
    environment:
      - NODE_ENV=production
      - PORT=5268
      # NAS 性能较弱可改为 1 或 2
      - MAX_CONCURRENT=3
      - DOWNLOAD_DIR=/downloads
      - DATABASE_PATH=/data/tasks.db
      - LOG_LEVEL=info
      # 飞牛NAS fnOS 默认值，可通过 id 命令确认
      - PUID=1000
      - PGID=1000
    restart: unless-stopped
```

4. 点击 **部署** 启动容器

#### 访问 Web 界面

容器启动后（约 30 秒），在浏览器中访问：

```
http://<NAS-IP>:5268
```

---

### 5.3 群晖 Synology 部署

#### 准备目录

通过 SSH 登录群晖，执行：

```bash
# 查询当前用户 UID/GID
id
# 群晖默认输出：uid=1026(admin) gid=100(users)

# 创建目录
mkdir -p /volume1/docker/m3u8-downloader/data
mkdir -p /volume1/docker/m3u8-downloader/downloads
```

#### 通过 Container Manager 部署

1. 打开 **Container Manager**（旧版为 Docker 套件）
2. 进入 **项目** → **新建**，设置项目名称
3. 粘贴以下配置：

```yaml
version: '3.8'

services:
  m3u8-downloader:
    # 替换为实际发布的镜像地址
    image: ghcr.io/your-org/m3u8-web-downloader:latest
    container_name: m3u8-web-downloader
    ports:
      # 宿主机端口:容器端口，左侧可按需修改
      - "5268:5268"
    volumes:
      # 数据库持久化目录
      - /volume1/docker/m3u8-downloader/data:/data
      # 视频文件持久化目录
      - /volume1/docker/m3u8-downloader/downloads:/downloads
    environment:
      - NODE_ENV=production
      - PORT=5268
      - MAX_CONCURRENT=3
      - DOWNLOAD_DIR=/downloads
      - DATABASE_PATH=/data/tasks.db
      - LOG_LEVEL=info
      # 群晖默认值，可通过 id 命令确认
      - PUID=1026
      - PGID=100
    restart: unless-stopped
```

4. 点击 **下一步** → **完成** 启动容器

---

### 5.4 威联通 QNAP 部署

#### 准备目录

通过 SSH 登录威联通，执行：

```bash
# 查询当前用户 UID/GID
id
# 威联通默认输出：uid=1000(admin) gid=1000(administrators)

# 创建目录
mkdir -p /share/Container/m3u8-downloader/data
mkdir -p /share/Container/m3u8-downloader/downloads
```

#### 通过 Container Station 部署

1. 打开 **Container Station**
2. 进入 **创建** → **创建应用程序**
3. 粘贴以下配置：

```yaml
version: '3.8'

services:
  m3u8-downloader:
    # 替换为实际发布的镜像地址
    image: ghcr.io/your-org/m3u8-web-downloader:latest
    container_name: m3u8-web-downloader
    ports:
      # 宿主机端口:容器端口，左侧可按需修改
      - "5268:5268"
    volumes:
      # 数据库持久化目录
      - /share/Container/m3u8-downloader/data:/data
      # 视频文件持久化目录
      - /share/Container/m3u8-downloader/downloads:/downloads
    environment:
      - NODE_ENV=production
      - PORT=5268
      - MAX_CONCURRENT=3
      - DOWNLOAD_DIR=/downloads
      - DATABASE_PATH=/data/tasks.db
      - LOG_LEVEL=info
      # 威联通默认值，可通过 id 命令确认
      - PUID=1000
      - PGID=1000
    restart: unless-stopped
```

4. 点击 **创建** 完成部署

---

## 6. HTTPS 配置

服务支持可选的 HTTPS 协议。当证书文件存在时，服务会**自动同时启动 HTTP 和 HTTPS**，无需额外开关配置。

### 6.1 工作原理

- 服务启动时检测 `SSL_CERT_PATH` 和 `SSL_KEY_PATH` 指向的证书文件是否存在
- 若证书文件存在：同时启动 HTTP（默认 5268）和 HTTPS（默认 5269）
- 若证书文件不存在：仅启动 HTTP（向后兼容，无需任何配置变更）

### 6.2 生成自签名证书（测试用途）

```bash
# 创建证书目录
mkdir -p /vol1/docker/m3u8-downloader/certs

# 生成自签名证书（有效期 365 天）
openssl req -x509 -newkey rsa:4096 \
  -keyout /vol1/docker/m3u8-downloader/certs/key.pem \
  -out /vol1/docker/m3u8-downloader/certs/cert.pem \
  -days 365 -nodes \
  -subj "/CN=nas.local"
```

> 自签名证书仅适合内网测试，浏览器会显示安全警告。生产环境建议使用 Let's Encrypt 证书。

### 6.3 配置 Let's Encrypt 证书

如果 NAS 有公网域名，可使用 [acme.sh](https://github.com/acmesh-official/acme.sh) 申请免费证书：

```bash
# 安装 acme.sh
curl https://get.acme.sh | sh

# 申请证书（替换为实际域名）
~/.acme.sh/acme.sh --issue -d your-nas.example.com --standalone

# 安装证书到指定目录
~/.acme.sh/acme.sh --install-cert -d your-nas.example.com \
  --cert-file /vol1/docker/m3u8-downloader/certs/cert.pem \
  --key-file /vol1/docker/m3u8-downloader/certs/key.pem \
  --reloadcmd "docker restart m3u8-web-downloader"
```

### 6.4 在 docker-compose.yml 中启用 HTTPS

修改 `docker-compose.yml`，取消注释以下配置项：

```yaml
services:
  m3u8-downloader:
    ports:
      - "5268:5268"
      # 取消注释以暴露 HTTPS 端口
      - "5269:5269"
    volumes:
      - ./data:/data
      - ./downloads:/downloads
      # 取消注释并修改宿主机证书目录路径（:ro 表示只读挂载）
      - /vol1/docker/m3u8-downloader/certs:/data/certs:ro
    environment:
      - NODE_ENV=production
      - PORT=5268
      # 取消注释以下三行启用 HTTPS
      - SSL_CERT_PATH=/data/certs/cert.pem
      - SSL_KEY_PATH=/data/certs/key.pem
      - HTTPS_PORT=5269
```

配置完成后重启容器：

```bash
docker compose down && docker compose up -d
```

启动后可通过以下地址访问：

- HTTP：`http://<NAS-IP>:5268`
- HTTPS：`https://<NAS-IP>:5269`

---

## 7. 多架构支持

本镜像支持以下两种 CPU 架构，Docker 会自动拉取匹配当前设备架构的镜像版本：

| 架构 | 适用设备 |
|------|----------|
| `linux/amd64` | x86 NAS（飞牛NAS fnOS x86、群晖 x86、威联通 x86、普通 PC 服务器） |
| `linux/arm64` | ARM NAS（飞牛NAS fnOS ARM、群晖新款、威联通 ARM、树莓派等） |

### 7.1 自动架构检测

使用预构建的多架构镜像时，Docker 会自动选择正确的架构，无需手动指定：

```yaml
services:
  m3u8-downloader:
    image: ghcr.io/your-org/m3u8-web-downloader:latest
    # Docker 自动选择匹配当前 NAS 架构的镜像
```

### 7.2 手动指定架构（可选）

如需强制指定架构（通常不需要）：

```yaml
services:
  m3u8-downloader:
    image: ghcr.io/your-org/m3u8-web-downloader:latest
    platform: linux/amd64   # 强制使用 x86 镜像
    # platform: linux/arm64  # 强制使用 ARM 镜像
```

### 7.3 构建多架构镜像

如需自行构建多架构镜像，请参考 [README.md](../README.md) 中的多架构镜像构建章节。

---

## 8. 健康检查

### 8.1 内置健康检查

容器内置健康检查，每 30 秒自动检测服务状态：

```bash
# 查看容器健康状态
docker inspect --format='{{.State.Health.Status}}' m3u8-web-downloader
# 输出：healthy / unhealthy / starting
```

### 8.2 手动验证服务状态

```bash
# 方式一：通过 curl 请求健康检查接口
curl http://localhost:5268/api/health

# 正常响应示例：
# {"status":"ok","memory":{...},"disk":{...}}
```

```bash
# 方式二：通过 docker ps 查看容器状态
docker ps | grep m3u8-web-downloader
# STATUS 列显示 Up X minutes (healthy) 表示服务正常
```

```bash
# 方式三：查看容器日志确认启动成功
docker logs m3u8-web-downloader
# 正常启动日志包含：Server listening on port 5268
```

### 8.3 健康检查接口说明

`GET /api/health` 返回服务状态、内存使用和磁盘使用情况：

```json
{
  "status": "ok",
  "memory": {
    "rss": 52428800,
    "heapTotal": 20971520,
    "heapUsed": 15728640
  },
  "disk": {
    "total": 107374182400,
    "free": 53687091200,
    "usedPercent": 50
  }
}
```

---

## 9. 升级指南

### 9.1 使用预构建镜像升级

```bash
# 拉取最新镜像
docker compose pull

# 重启容器（数据不会丢失，volumes 已持久化）
docker compose up -d
```

### 9.2 从源码构建升级

```bash
# 拉取最新代码
git pull origin main

# 重新构建镜像并重启
docker compose up -d --build
```

### 9.3 升级注意事项

- 升级前建议备份数据库文件：

```bash
# 备份数据库（以飞牛NAS fnOS 为例）
cp /vol1/docker/m3u8-downloader/data/tasks.db \
   /vol1/docker/m3u8-downloader/data/tasks.db.bak
```

- 升级过程中正在进行的下载任务会中断，容器重启后会自动恢复（`recovering` 状态）
- 升级后如遇异常，可通过 `docker logs m3u8-web-downloader` 查看错误信息

---

## 10. 常见问题

### 10.1 权限问题：下载文件无法访问或写入失败

**症状**：容器日志出现 `EACCES: permission denied` 或下载目录为空

**原因**：`PUID` / `PGID` 与宿主机目录所有者不匹配

**解决方法**：

1. 在 NAS 终端执行 `id` 命令，确认当前用户的 UID 和 GID
2. 将 `docker-compose.yml` 中的 `PUID` 和 `PGID` 修改为实际值
3. 检查宿主机挂载目录的权限：

```bash
ls -la /vol1/docker/m3u8-downloader/
```

4. 如权限不正确，手动修复：

```bash
# 将目录所有者改为对应用户（以 UID=1000 为例）
chown -R 1000:1000 /vol1/docker/m3u8-downloader/
```

5. 重新创建容器使配置生效：

```bash
docker compose down && docker compose up -d
```

---

### 10.2 端口冲突：容器无法启动

**症状**：容器启动失败，日志出现 `port is already allocated` 或 `address already in use`

**原因**：宿主机 5268 端口已被其他服务占用

**解决方法**：

1. 查看端口占用情况：

```bash
# 查看 5268 端口占用
netstat -tlnp | grep 5268
# 或
ss -tlnp | grep 5268
```

2. 修改 `docker-compose.yml` 中的宿主机端口（只改左侧数字）：

```yaml
ports:
  - "8080:5268"   # 改用 8080 端口访问
```

3. 重新部署容器，访问地址相应变为 `http://<NAS-IP>:8080`

---

### 10.3 磁盘空间不足

**症状**：下载任务失败，日志出现 `ENOSPC: no space left on device`

**解决方法**：

1. 检查磁盘使用情况：

```bash
df -h /vol1/docker/m3u8-downloader/downloads
```

2. 清理已完成任务的视频文件（通过 Web 界面删除任务）
3. 清理临时文件：

```bash
# 清理下载临时目录（确保没有正在进行的下载任务）
rm -rf /vol1/docker/m3u8-downloader/downloads/.temp/*
```

4. 将 downloads 目录迁移到更大的存储卷，并更新 `docker-compose.yml` 中的挂载路径

---

### 10.4 容器启动后无法访问 Web 界面

**症状**：浏览器访问 `http://<NAS-IP>:5268` 无响应或连接被拒绝

**排查步骤**：

1. 确认容器正在运行：

```bash
docker ps | grep m3u8-web-downloader
```

2. 查看容器日志：

```bash
docker logs m3u8-web-downloader
```

3. 检查健康状态：

```bash
docker inspect --format='{{.State.Health.Status}}' m3u8-web-downloader
```

4. 确认 NAS 防火墙未拦截该端口
5. 容器首次启动需约 30 秒完成初始化，请稍等后再访问

---

### 10.5 容器重启后任务记录丢失

**症状**：重启 NAS 或重建容器后，之前的下载任务全部消失

**原因**：`/data` 目录未正确挂载到宿主机

**解决方法**：

确认 `docker-compose.yml` 中 `/data` 的挂载配置正确，且宿主机目录存在：

```bash
# 确认目录存在
ls -la /vol1/docker/m3u8-downloader/data/

# 确认数据库文件存在
ls -la /vol1/docker/m3u8-downloader/data/tasks.db
```

---

### 10.6 下载速度慢或任务卡住

**症状**：任务长时间停留在某个进度，或速度极慢

**解决方法**：

1. 检查 NAS 网络连接是否正常
2. 适当降低并发数，减少带宽竞争：

```yaml
environment:
  - MAX_CONCURRENT=1   # 降低并发数
```

3. 查看容器日志中的 FFmpeg 输出，确认是否有网络错误：

```bash
docker logs -f m3u8-web-downloader
```

4. 重启容器后，中断的任务会自动恢复下载

---

如需更多帮助，请查阅 [API 文档](./API.md) 或提交 Issue。
