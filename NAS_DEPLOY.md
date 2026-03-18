# NAS 部署指南

本文档面向 NAS 用户，重点介绍如何在飞牛NAS fnOS、群晖 Synology 和威联通 QNAP 上通过 Docker 部署 m3u8-web-downloader。

---

## 目录

1. [前置准备：查询 PUID / PGID](#1-前置准备查询-puid--pgid)
2. [飞牛NAS fnOS 部署（重点）](#2-飞牛nas-fnos-部署重点)
3. [群晖 Synology 部署](#3-群晖-synology-部署)
4. [威联通 QNAP 部署](#4-威联通-qnap-部署)
5. [docker-compose.yml 配置说明](#5-docker-composeyml-配置说明)
6. [Volume 挂载说明](#6-volume-挂载说明)
7. [端口映射说明](#7-端口映射说明)
8. [HTTPS 配置说明](#8-https-配置说明)
9. [常见问题排查](#9-常见问题排查)

---

## 1. 前置准备：查询 PUID / PGID

容器通过 `PUID` 和 `PGID` 环境变量以 NAS 宿主机用户身份运行，从而避免下载文件的权限问题。部署前需先确认当前用户的 UID 和 GID。

### 通用方法（所有平台）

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

### 各平台默认值参考

| NAS 平台 | 默认 PUID | 默认 PGID | 说明 |
|----------|-----------|-----------|------|
| 飞牛NAS fnOS | 1000 | 1000 | admin 用户默认值 |
| 群晖 Synology | 1026 | 100 | admin 用户默认值 |
| 威联通 QNAP | 1000 | 1000 | admin 用户默认值 |

> 建议以实际 `id` 命令输出为准，不同版本或自定义用户的值可能不同。

---

## 2. 飞牛NAS fnOS 部署（重点）

飞牛NAS fnOS 提供了图形化的 Docker 管理界面，以下为完整的 UI 操作步骤。

### 2.1 准备目录

在 fnOS 文件管理器中，于共享文件夹下创建以下目录结构（以 `/vol1/docker/m3u8-downloader` 为例）：

```
/vol1/docker/m3u8-downloader/
├── data/        # 存放任务数据库
└── downloads/   # 存放下载的视频文件
```

也可通过 SSH 终端创建：

```bash
mkdir -p /vol1/docker/m3u8-downloader/data
mkdir -p /vol1/docker/m3u8-downloader/downloads
```

### 2.2 查询当前用户 PUID / PGID

在 fnOS 终端（系统 → 终端，或 SSH 登录）中执行：

```bash
id
```

飞牛NAS fnOS 默认输出：

```
uid=1000(admin) gid=1000(users) ...
```

记录 `uid` 和 `gid` 的值，后续配置中使用。

### 2.3 通过 UI 界面部署容器

**方式一：使用 docker-compose（推荐）**

1. 打开 fnOS 控制台，进入 **Docker** → **项目（Compose）**
2. 点击 **新建项目**
3. 填写项目名称，例如 `m3u8-downloader`
4. 在编辑器中粘贴以下 `docker-compose.yml` 内容（根据实际路径修改 volumes）：

```yaml
version: '3.8'

services:
  m3u8-downloader:
    # 镜像名称，替换为实际发布的镜像地址
    image: ghcr.io/your-org/m3u8-web-downloader:latest
    # 容器名称，方便通过 docker logs / docker ps 识别
    container_name: m3u8-web-downloader
    ports:
      # 格式：宿主机端口:容器端口
      # 左边是 NAS 上对外暴露的端口，右边是容器内监听的端口
      # 浏览器访问 http://<NAS-IP>:5268 即可打开界面
      # 如果 5268 端口被占用，只需修改左边的数字，例如改为 "8080:5268"
      - "5268:5268"
    volumes:
      # 格式：宿主机路径:容器内路径
      # /data 目录：存放 SQLite 任务数据库，必须挂载，否则重启后任务记录丢失
      - /vol1/docker/m3u8-downloader/data:/data
      # /downloads 目录：存放下载完成的 MP4 视频文件，必须挂载，否则重启后视频文件丢失
      - /vol1/docker/m3u8-downloader/downloads:/downloads
    environment:
      # 运行模式，生产环境固定填 production
      - NODE_ENV=production
      # 容器内服务监听的端口，需与上方 ports 右边的端口一致，通常无需修改
      - PORT=5268
      # 最大同时下载任务数，默认 3，NAS 性能较弱可改为 1 或 2
      - MAX_CONCURRENT=3
      # 容器内的视频下载目录，需与上方 volumes 中容器路径（右边）一致
      - DOWNLOAD_DIR=/downloads
      # 数据库文件的完整路径，需与上方 volumes 中容器路径（右边）一致
      - DATABASE_PATH=/data/tasks.db
      # 日志详细程度：debug（最详细）/ info（推荐）/ warn / error（最少）
      - LOG_LEVEL=info
      # 宿主机用户 UID，用于让容器以 NAS 用户身份写文件，避免权限问题
      # 飞牛NAS fnOS 默认值为 1000，可在 fnOS 终端执行 id 命令确认
      - PUID=1000
      # 宿主机用户 GID，同上，飞牛NAS fnOS 默认值为 1000
      - PGID=1000
    # 重启策略：unless-stopped 表示容器异常退出后自动重启，手动停止则不重启
    restart: unless-stopped
```

5. 点击 **部署** 启动容器

**方式二：通过容器管理界面手动创建**

1. 进入 **Docker** → **容器** → **新建容器**
2. 镜像：填写 `ghcr.io/your-org/m3u8-web-downloader:latest`
3. 容器名称：`m3u8-web-downloader`
4. 切换到 **端口** 选项卡：
   - 本地端口：`5268`，容器端口：`5268`，协议：`TCP`
5. 切换到 **存储** 选项卡，添加两条挂载：
   - 宿主机路径 `/vol1/docker/m3u8-downloader/data` → 容器路径 `/data`
   - 宿主机路径 `/vol1/docker/m3u8-downloader/downloads` → 容器路径 `/downloads`
6. 切换到 **环境变量** 选项卡，添加以下变量：

   | 变量名 | 值 |
   |--------|----|
   | NODE_ENV | production |
   | PORT | 5268 |
   | MAX_CONCURRENT | 3 |
   | DOWNLOAD_DIR | /downloads |
   | DATABASE_PATH | /data/tasks.db |
   | PUID | 1000 |
   | PGID | 1000 |

7. 切换到 **重启策略**，选择 `unless-stopped`
8. 点击 **创建** 完成部署

### 2.4 访问 Web 界面

容器启动后（约 30 秒），在浏览器中访问：

```
http://<NAS-IP>:5268
```

将 `<NAS-IP>` 替换为飞牛NAS 的实际 IP 地址，例如 `http://192.168.1.100:5268`。

---

## 3. 群晖 Synology 部署

### 3.1 查询 PUID / PGID

通过 SSH 登录群晖，执行：

```bash
id
```

群晖默认输出（admin 用户）：

```
uid=1026(admin) gid=100(users) ...
```

群晖默认值：`PUID=1026`，`PGID=100`。

### 3.2 创建目录

在 File Station 中创建目录，或通过 SSH 执行：

```bash
mkdir -p /volume1/docker/m3u8-downloader/data
mkdir -p /volume1/docker/m3u8-downloader/downloads
```

### 3.3 通过 Container Manager 部署

1. 打开 **Container Manager**（旧版为 Docker 套件）
2. 进入 **项目** → **新建**
3. 设置项目名称，选择路径，粘贴以下 `docker-compose.yml`：

```yaml
version: '3.8'

services:
  m3u8-downloader:
    # 镜像名称，替换为实际发布的镜像地址
    image: ghcr.io/your-org/m3u8-web-downloader:latest
    # 容器名称，方便通过 docker logs / docker ps 识别
    container_name: m3u8-web-downloader
    ports:
      # 格式：宿主机端口:容器端口
      # 左边是群晖上对外暴露的端口，右边是容器内监听的端口
      # 浏览器访问 http://<NAS-IP>:5268 即可打开界面
      # 如果 5268 端口被占用，只需修改左边的数字，例如改为 "8080:5268"
      - "5268:5268"
    volumes:
      # 格式：宿主机路径:容器内路径
      # /data 目录：存放 SQLite 任务数据库，必须挂载，否则重启后任务记录丢失
      - /volume1/docker/m3u8-downloader/data:/data
      # /downloads 目录：存放下载完成的 MP4 视频文件，必须挂载，否则重启后视频文件丢失
      - /volume1/docker/m3u8-downloader/downloads:/downloads
    environment:
      # 运行模式，生产环境固定填 production
      - NODE_ENV=production
      # 容器内服务监听的端口，需与上方 ports 右边的端口一致，通常无需修改
      - PORT=5268
      # 最大同时下载任务数，默认 3，NAS 性能较弱可改为 1 或 2
      - MAX_CONCURRENT=3
      # 容器内的视频下载目录，需与上方 volumes 中容器路径（右边）一致
      - DOWNLOAD_DIR=/downloads
      # 数据库文件的完整路径，需与上方 volumes 中容器路径（右边）一致
      - DATABASE_PATH=/data/tasks.db
      # 日志详细程度：debug（最详细）/ info（推荐）/ warn / error（最少）
      - LOG_LEVEL=info
      # 宿主机用户 UID，用于让容器以 NAS 用户身份写文件，避免权限问题
      # 群晖默认值为 1026，可在群晖终端执行 id 命令确认
      - PUID=1026
      # 宿主机用户 GID，群晖默认值为 100（users 组），可执行 id 命令确认
      - PGID=100
    # 重启策略：unless-stopped 表示容器异常退出后自动重启，手动停止则不重启
    restart: unless-stopped
```

4. 点击 **下一步** → **完成** 启动容器

---

## 4. 威联通 QNAP 部署

### 4.1 查询 PUID / PGID

通过 SSH 登录威联通，执行：

```bash
id
```

威联通默认输出（admin 用户）：

```
uid=1000(admin) gid=1000(administrators) ...
```

威联通默认值：`PUID=1000`，`PGID=1000`。

### 4.2 创建目录

```bash
mkdir -p /share/Container/m3u8-downloader/data
mkdir -p /share/Container/m3u8-downloader/downloads
```

### 4.3 通过 Container Station 部署

1. 打开 **Container Station**
2. 进入 **创建** → **创建应用程序**
3. 粘贴以下 `docker-compose.yml`：

```yaml
version: '3.8'

services:
  m3u8-downloader:
    # 镜像名称，替换为实际发布的镜像地址
    image: ghcr.io/your-org/m3u8-web-downloader:latest
    # 容器名称，方便通过 docker logs / docker ps 识别
    container_name: m3u8-web-downloader
    ports:
      # 格式：宿主机端口:容器端口
      # 左边是威联通上对外暴露的端口，右边是容器内监听的端口
      # 浏览器访问 http://<NAS-IP>:5268 即可打开界面
      # 如果 5268 端口被占用，只需修改左边的数字，例如改为 "8080:5268"
      - "5268:5268"
    volumes:
      # 格式：宿主机路径:容器内路径
      # /data 目录：存放 SQLite 任务数据库，必须挂载，否则重启后任务记录丢失
      - /share/Container/m3u8-downloader/data:/data
      # /downloads 目录：存放下载完成的 MP4 视频文件，必须挂载，否则重启后视频文件丢失
      - /share/Container/m3u8-downloader/downloads:/downloads
    environment:
      # 运行模式，生产环境固定填 production
      - NODE_ENV=production
      # 容器内服务监听的端口，需与上方 ports 右边的端口一致，通常无需修改
      - PORT=5268
      # 最大同时下载任务数，默认 3，NAS 性能较弱可改为 1 或 2
      - MAX_CONCURRENT=3
      # 容器内的视频下载目录，需与上方 volumes 中容器路径（右边）一致
      - DOWNLOAD_DIR=/downloads
      # 数据库文件的完整路径，需与上方 volumes 中容器路径（右边）一致
      - DATABASE_PATH=/data/tasks.db
      # 日志详细程度：debug（最详细）/ info（推荐）/ warn / error（最少）
      - LOG_LEVEL=info
      # 宿主机用户 UID，用于让容器以 NAS 用户身份写文件，避免权限问题
      # 威联通默认值为 1000，可在威联通终端执行 id 命令确认
      - PUID=1000
      # 宿主机用户 GID，威联通默认值为 1000，可执行 id 命令确认
      - PGID=1000
    # 重启策略：unless-stopped 表示容器异常退出后自动重启，手动停止则不重启
    restart: unless-stopped
```

4. 点击 **创建** 完成部署

---

## 5. docker-compose.yml 配置说明

以下为完整的配置示例，包含所有可用环境变量的说明：

```yaml
version: '3.8'

services:
  m3u8-downloader:
    # 镜像名称，替换为实际发布的镜像地址
    image: ghcr.io/your-org/m3u8-web-downloader:latest
    # 容器名称，方便通过 docker logs / docker ps 识别
    container_name: m3u8-web-downloader
    ports:
      # 格式：宿主机端口:容器端口
      # 左边是 NAS 上对外暴露的端口，右边是容器内监听的端口
      # 浏览器访问 http://<NAS-IP>:5268 即可打开界面
      # 如果 5268 端口被占用，只需修改左边的数字，例如改为 "8080:5268"
      - "5268:5268"          # 格式：宿主机端口:容器端口
    volumes:
      # 格式：宿主机路径:容器内路径
      - ./data:/data          # 任务数据库持久化目录
      - ./downloads:/downloads # 视频文件持久化目录
    environment:
      # 运行模式，生产环境固定填 production
      - NODE_ENV=production
      # 容器内服务监听的端口，需与上方 ports 右边的端口一致，通常无需修改
      - PORT=5268
      # 最大同时下载任务数，默认 3，NAS 性能较弱可改为 1 或 2
      - MAX_CONCURRENT=3
      # 容器内的视频下载目录，需与上方 volumes 中容器路径（右边）一致
      - DOWNLOAD_DIR=/downloads
      # 数据库文件的完整路径，需与上方 volumes 中容器路径（右边）一致
      - DATABASE_PATH=/data/tasks.db
      # 日志详细程度：debug（最详细）/ info（推荐）/ warn / error（最少）
      - LOG_LEVEL=info
      # 宿主机用户 UID，用于让容器以 NAS 用户身份写文件，避免权限问题
      # 通过 id 命令查询：飞牛NAS=1000，群晖=1026，威联通=1000
      - PUID=1000
      # 宿主机用户 GID，同上
      # 通过 id 命令查询：飞牛NAS=1000，群晖=100，威联通=1000
      - PGID=1000
    # 重启策略：unless-stopped 表示容器异常退出后自动重启，手动停止则不重启
    restart: unless-stopped
    healthcheck:
      # 健康检查命令：每 30 秒请求一次 /api/health 接口，返回 200 则认为健康
      test: ["CMD", "node", "-e", "require('http').get('http://localhost:5268/api/health', (r) => { process.exit(r.statusCode === 200 ? 0 : 1); })"]
      interval: 30s      # 检查间隔
      timeout: 10s       # 单次检查超时时间
      retries: 3         # 连续失败 3 次后标记为不健康
      start_period: 30s  # 容器启动后等待 30 秒再开始检查（留出初始化时间）
```

### 环境变量速查表

| 变量名 | 默认值 | 说明 |
|--------|--------|------|
| `PUID` | 1000 | 宿主机用户 UID，用于文件权限匹配 |
| `PGID` | 1000 | 宿主机用户 GID，用于文件权限匹配 |
| `PORT` | 5268 | 服务监听端口 |
| `MAX_CONCURRENT` | 3 | 最大并发下载数 |
| `DOWNLOAD_DIR` | /downloads | 容器内下载目录 |
| `DATABASE_PATH` | /data/tasks.db | 数据库文件路径 |
| `LOG_LEVEL` | info | 日志级别 |

---

## 6. Volume 挂载说明

容器使用两个持久化目录，必须挂载到宿主机，否则容器重建后数据将丢失。

### `/data` — 数据库目录

- 用途：存放 SQLite 任务数据库（`tasks.db`）
- 重要性：**必须挂载**，否则容器重启后所有任务记录丢失
- 宿主机路径示例：

  | 平台 | 示例路径 |
  |------|----------|
  | 飞牛NAS fnOS | `/vol1/docker/m3u8-downloader/data` |
  | 群晖 | `/volume1/docker/m3u8-downloader/data` |
  | 威联通 | `/share/Container/m3u8-downloader/data` |

### `/downloads` — 下载目录

- 用途：存放已下载的 MP4 视频文件及下载过程中的临时文件（`.temp` 子目录）
- 重要性：**必须挂载**，否则容器重启后已下载文件丢失
- 建议挂载到存储空间充足的共享文件夹
- 宿主机路径示例：

  | 平台 | 示例路径 |
  |------|----------|
  | 飞牛NAS fnOS | `/vol1/docker/m3u8-downloader/downloads` |
  | 群晖 | `/volume1/docker/m3u8-downloader/downloads` |
  | 威联通 | `/share/Container/m3u8-downloader/downloads` |

> 挂载目录需确保宿主机用户（PUID/PGID 对应的用户）具有读写权限。

---

## 7. 端口映射说明

容器默认使用 **5268** 端口提供 Web 服务。

### 端口配置

```yaml
ports:
  - "5268:5268"   # 宿主机端口:容器端口
```

- 左侧（宿主机端口）：可根据需要修改，例如改为 `8080:5268`
- 右侧（容器端口）：与 `PORT` 环境变量保持一致，通常无需修改

### 修改宿主机端口示例

如果 5268 端口已被占用，可修改宿主机端口：

```yaml
ports:
  - "8080:5268"   # 改用 8080 端口访问
```

访问地址相应变为 `http://<NAS-IP>:8080`。

### 防火墙 / 路由器设置

- 确保 NAS 防火墙允许所选端口的入站连接
- 如需从外网访问，需在路由器上配置端口转发

---

## 8. HTTPS 配置说明

服务支持可选的 HTTPS 协议。当证书文件存在时，服务会**自动同时启动 HTTP 和 HTTPS**，无需额外开关配置。

### 8.1 工作原理

- 服务启动时检测 `SSL_CERT_PATH` 和 `SSL_KEY_PATH` 指向的证书文件是否存在
- 若证书文件存在：同时启动 HTTP（默认 5268）和 HTTPS（默认 5269）
- 若证书文件不存在：仅启动 HTTP（向后兼容，无需任何配置变更）

### 8.2 生成自签名证书（测试用途）

在 NAS 终端执行以下命令生成自签名证书：

```bash
# 创建证书目录
mkdir -p /vol1/docker/m3u8-downloader/certs

# 生成自签名证书（有效期 365 天）
openssl req -x509 -newkey rsa:4096 -keyout /vol1/docker/m3u8-downloader/certs/key.pem \
  -out /vol1/docker/m3u8-downloader/certs/cert.pem -days 365 -nodes \
  -subj "/CN=nas.local"
```

> 自签名证书仅适合内网测试，浏览器会显示安全警告。生产环境建议使用 Let's Encrypt 证书。

### 8.3 配置 Let's Encrypt 证书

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

### 8.4 在 docker-compose.yml 中启用 HTTPS

修改 `docker-compose.yml`，取消注释以下配置项：

```yaml
services:
  m3u8-downloader:
    ports:
      - "5268:5268"
      - "5269:5269"          # 取消注释以暴露 HTTPS 端口
    volumes:
      - ./data:/data
      - ./downloads:/downloads
      - /vol1/docker/m3u8-downloader/certs:/data/certs:ro  # 取消注释并修改宿主机路径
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

## 9. 常见问题排查

### 9.1 权限问题：下载文件无法访问或写入失败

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

5. 重新创建容器使配置生效

---

### 9.2 端口冲突：容器无法启动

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

2. 修改 `docker-compose.yml` 中的宿主机端口：

   ```yaml
   ports:
     - "5269:5268"   # 改用 5269 端口
   ```

3. 重新部署容器

---

### 9.3 容器启动后无法访问 Web 界面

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

4. 确认 NAS 防火墙未拦截该端口（飞牛NAS fnOS：系统设置 → 安全 → 防火墙）

5. 容器首次启动需约 30 秒完成初始化，请稍等后再访问

---

### 9.4 下载速度慢或任务卡住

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

---

### 9.5 容器重启后任务记录丢失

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

### 9.6 多架构支持

本镜像支持 `linux/amd64`（x86 NAS）和 `linux/arm64`（ARM NAS）两种架构，Docker 会自动拉取匹配当前 NAS 架构的镜像版本，无需手动指定。

如需强制指定架构（通常不需要）：

```yaml
services:
  m3u8-downloader:
    image: ghcr.io/your-org/m3u8-web-downloader:latest
    platform: linux/amd64   # 强制使用 x86 镜像
```
