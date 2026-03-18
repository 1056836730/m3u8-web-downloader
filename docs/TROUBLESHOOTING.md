# m3u8-web-downloader 故障排查指南

本文档汇总了使用 m3u8-web-downloader 时可能遇到的常见问题及解决方案。

---

## 目录

1. [容器启动问题](#1-容器启动问题)
2. [页面解析问题](#2-页面解析问题)
3. [下载任务问题](#3-下载任务问题)
4. [文件权限问题](#4-文件权限问题)
5. [数据库问题](#5-数据库问题)
6. [WebSocket 连接问题](#6-websocket-连接问题)
7. [视频播放问题](#7-视频播放问题)
8. [下载路径配置问题](#8-下载路径配置问题)

---

## 1. 容器启动问题

### 1.1 容器无法启动

**症状**：执行 `docker compose up -d` 后，容器状态为 `Exited` 或 `Restarting`。

**可能原因**：
- FFmpeg 二进制文件缺失或架构不匹配
- 环境变量配置错误
- 挂载目录不存在或权限不足

**解决方案**：

1. 查看容器启动日志，定位具体错误：

```bash
docker logs m3u8-web-downloader
```

2. 确认 FFmpeg 二进制文件已正确放置：

```bash
ls -la m3u8-web-downloader/bin/ffmpeg
```

   若文件不存在，重新执行下载脚本：

```bash
chmod +x bin/download-ffmpeg.sh
./bin/download-ffmpeg.sh
```

3. 确认宿主机挂载目录已创建：

```bash
mkdir -p ./data ./downloads
```

4. 重新启动容器：

```bash
docker compose down && docker compose up -d
```

---

### 1.2 健康检查失败

**症状**：`docker ps` 显示容器状态为 `unhealthy`，或 `docker inspect` 返回 `unhealthy`。

**可能原因**：
- 服务启动缓慢，尚未完成初始化（容器首次启动约需 30 秒）
- 数据库初始化失败导致服务无法响应
- 端口被占用导致服务未能监听

**解决方案**：

1. 等待约 30 秒后再次检查状态：

```bash
docker inspect --format='{{.State.Health.Status}}' m3u8-web-downloader
```

2. 手动请求健康检查接口，查看响应：

```bash
curl http://localhost:5268/api/health
```

3. 查看详细日志排查根本原因：

```bash
docker logs --tail 50 m3u8-web-downloader
```

4. 若日志显示数据库错误，检查 `/data` 目录挂载是否正确，并确认目录具有写入权限。

---

### 1.3 端口冲突

**症状**：容器启动失败，日志出现 `port is already allocated` 或 `address already in use`。

**可能原因**：宿主机 5268 端口已被其他服务占用。

**解决方案**：

1. 查看端口占用情况：

```bash
netstat -tlnp | grep 5268
# 或
ss -tlnp | grep 5268
```

2. 修改 `docker-compose.yml` 中的宿主机端口（只改左侧数字）：

```yaml
ports:
  - "8080:5268"   # 改用 8080 端口
```

3. 重新部署后，访问地址变为 `http://<IP>:8080`。

---

## 2. 页面解析问题

### 2.1 解析返回空列表

**症状**：调用解析接口后，返回 `{ "success": true, "data": { "episodes": [] } }`，剧集列表为空。

**可能原因**：
- 目标页面结构与解析器预期不符（如使用了动态渲染）
- 目标页面未包含 m3u8 链接
- URL 指向的是列表页而非剧集详情页

**解决方案**：

1. 确认 URL 是否正确，尝试在浏览器中打开该页面，手动查找是否存在 m3u8 链接。
2. 检查目标页面是否需要登录或 Cookie 才能访问完整内容。
3. 部分网站使用 JavaScript 动态加载内容，后端静态解析无法获取，此类页面暂不支持。
4. 开启 `debug` 日志级别，查看解析器的详细输出：

```yaml
environment:
  - LOG_LEVEL=debug
```

```bash
docker logs -f m3u8-web-downloader
```

---

### 2.2 网络请求失败（4xx / 5xx）

**症状**：解析接口返回 `502 Bad Gateway`，错误信息如 `网络请求失败: ECONNREFUSED` 或 `HTTP 403`。

**可能原因**：
- 目标网站拒绝了来自服务器的请求（反爬虫机制）
- 目标网站返回 4xx/5xx 错误
- 容器网络无法访问外网

**解决方案**：

1. 在容器内测试网络连通性：

```bash
docker exec m3u8-web-downloader wget -q -O- https://www.baidu.com | head -5
```

2. 若目标网站返回 403，说明被反爬虫拦截，可尝试其他同类网站。
3. 若容器无法访问外网，检查 Docker 网络配置和宿主机防火墙规则。

---

### 2.3 连接超时

**症状**：解析请求长时间无响应，最终返回超时错误（如 `ETIMEDOUT` 或 `ECONNRESET`）。

**可能原因**：
- 目标网站响应缓慢或不可用
- 容器所在网络延迟过高
- DNS 解析失败

**解决方案**：

1. 确认目标网站在宿主机浏览器中可以正常访问。
2. 检查容器 DNS 配置：

```bash
docker exec m3u8-web-downloader cat /etc/resolv.conf
```

3. 若 DNS 解析异常，在 `docker-compose.yml` 中指定 DNS 服务器：

```yaml
services:
  m3u8-downloader:
    dns:
      - 8.8.8.8
      - 114.114.114.114
```

4. 重启容器后重试。

---

## 3. 下载任务问题

### 3.1 任务一直处于"待下载"状态

**症状**：提交任务后，任务状态长时间停留在 `pending`，不开始下载。

**可能原因**：并发下载队列已满，新任务在等待空闲槽位。

**解决方案**：

1. 查看当前正在下载的任务数量，确认是否达到 `MAX_CONCURRENT` 上限。
2. 等待当前下载任务完成，或取消部分任务以释放队列槽位。
3. 若需要同时下载更多任务，可适当提高并发数（建议不超过 5，NAS 设备建议不超过 2）：

```bash
# 通过 API 动态调整并发数（无需重启容器）
curl -X PUT http://localhost:5268/api/config \
  -H "Content-Type: application/json" \
  -d '{"maxConcurrent": 5}'
```

---

### 3.2 FFmpeg 进程异常退出

**症状**：任务状态变为 `failed`，错误信息为 `FFmpeg 进程异常退出，退出码: 1`。

**可能原因**：
- m3u8 链接已失效或过期（部分网站的 m3u8 链接有时效限制）
- m3u8 文件格式损坏或不完整
- 网络中断导致 FFmpeg 无法继续下载（系统会自动重连最多 5 次）
- 磁盘空间不足

**解决方案**：

1. 查看该任务的 FFmpeg 日志，定位具体错误：

```bash
# 通过 API 获取任务日志（替换 <taskId>）
curl http://localhost:5268/api/tasks/<taskId>/logs
```

2. 检查磁盘空间是否充足：

```bash
df -h
```

3. 若 m3u8 链接已过期，重新解析页面获取新链接，然后重新提交任务。
4. 对于网络抖动导致的失败，点击任务的"重试"按钮即可重新开始下载。

---

### 3.3 下载速度极慢或停滞

**症状**：任务处于 `downloading` 状态，但进度长时间不变，或速度显示为 `0 KB/s`。

**可能原因**：
- 视频源服务器带宽限制
- 并发任务过多导致带宽竞争
- 网络连接不稳定

**解决方案**：

1. 降低并发下载数，减少带宽竞争：

```bash
curl -X PUT http://localhost:5268/api/config \
  -H "Content-Type: application/json" \
  -d '{"maxConcurrent": 1}'
```

2. 查看容器实时日志，确认 FFmpeg 是否仍在活跃输出：

```bash
docker logs -f m3u8-web-downloader
```

3. 若任务完全停滞超过 10 分钟，可尝试暂停后恢复，或取消后重试。
4. 检查宿主机网络状态，确认带宽正常。

---

### 3.4 断点续传失败

**症状**：容器重启后，任务状态变为 `recovering` 但无法继续下载，或直接变为 `failed`。

**可能原因**：
- 临时文件（`.temp` 目录）在重启过程中损坏
- m3u8 链接已过期，无法从断点继续
- `/downloads` 目录未正确挂载，临时文件丢失

**解决方案**：

1. 确认 `/downloads` 目录已正确挂载到宿主机，临时文件应存在于 `.temp` 子目录：

```bash
ls -la /path/to/downloads/.temp/
```

2. 若任务卡在 `recovering` 状态，可手动点击"重试"强制重新开始下载。
3. 若 m3u8 链接已过期，需重新解析页面获取新链接后重新提交任务。
4. 检查容器日志中的恢复过程输出：

```bash
docker logs m3u8-web-downloader | grep -i recover
```

---

## 4. 文件权限问题

### 4.1 无法写入下载目录

**症状**：下载任务失败，容器日志出现 `EACCES: permission denied, open '/downloads/...'`。

**可能原因**：容器运行用户（由 `PUID`/`PGID` 指定）对宿主机挂载目录没有写入权限。

**解决方案**：

1. 查看宿主机挂载目录的权限：

```bash
ls -la /path/to/downloads/
```

2. 将目录所有者修改为与 `PUID`/`PGID` 一致的用户：

```bash
# 以 PUID=1000, PGID=1000 为例
chown -R 1000:1000 /path/to/downloads/
chown -R 1000:1000 /path/to/data/
```

3. 确认目录权限为可读写：

```bash
chmod -R 755 /path/to/downloads/
```

4. 重启容器使配置生效：

```bash
docker compose down && docker compose up -d
```

---

### 4.2 PUID / PGID 配置错误

**症状**：下载文件的所有者与预期不符，或 NAS 文件管理器中无法访问下载的视频文件。

**可能原因**：`PUID`/`PGID` 与 NAS 当前用户的 UID/GID 不匹配。

**解决方案**：

1. 在 NAS 终端（SSH）中执行以下命令，获取正确的 UID 和 GID：

```bash
id
# 输出示例：uid=1026(admin) gid=100(users) groups=100(users)
```

2. 将 `docker-compose.yml` 中的 `PUID` 和 `PGID` 修改为实际值：

```yaml
environment:
  - PUID=1026   # 替换为实际 uid
  - PGID=100    # 替换为实际 gid
```

3. 各 NAS 平台默认值参考：

| NAS 平台 | 默认 PUID | 默认 PGID |
|----------|-----------|-----------|
| 飞牛NAS fnOS | 1000 | 1000 |
| 群晖 Synology | 1026 | 100 |
| 威联通 QNAP | 1000 | 1000 |

4. 重新创建容器：

```bash
docker compose down && docker compose up -d
```

---

### 4.3 Volume 挂载权限问题

**症状**：容器启动后，`/data` 或 `/downloads` 目录为空，或写入时报权限错误。

**可能原因**：
- 宿主机目录不存在，Docker 自动创建时使用了 root 权限
- NAS 共享文件夹的访问权限设置不允许当前用户写入

**解决方案**：

1. 在启动容器前，手动创建挂载目录并设置正确权限：

```bash
# 以飞牛NAS fnOS 为例
mkdir -p /vol1/docker/m3u8-downloader/data
mkdir -p /vol1/docker/m3u8-downloader/downloads
chown -R 1000:1000 /vol1/docker/m3u8-downloader/
```

2. 在 NAS 控制台中，确认共享文件夹对当前用户开放了读写权限。
3. 验证容器内目录挂载是否正确：

```bash
docker exec m3u8-web-downloader ls -la /downloads /data
```

---

## 5. 数据库问题

### 5.1 数据库连接失败

**症状**：容器启动后立即退出，日志出现 `数据库连接失败` 或 `SQLITE_CANTOPEN`，应用无法启动。

**可能原因**：
- `DATABASE_PATH` 指向的目录不存在或没有写入权限
- `/data` 目录未挂载到宿主机，容器重建后目录为空

**解决方案**：

1. 确认 `/data` 目录挂载正确，且宿主机目录存在：

```bash
ls -la /path/to/data/
```

2. 确认目录权限允许写入：

```bash
chown -R 1000:1000 /path/to/data/
chmod 755 /path/to/data/
```

3. 检查 `DATABASE_PATH` 环境变量配置是否与 volume 挂载路径一致：

```yaml
volumes:
  - /path/to/data:/data
environment:
  - DATABASE_PATH=/data/tasks.db   # 容器内路径，需与 volume 右侧一致
```

4. 重启容器，数据库文件会在首次启动时自动创建。

---

### 5.2 容器重启后任务丢失

**症状**：重启容器或 NAS 后，所有下载任务记录消失，历史任务不见了。

**可能原因**：`/data` 目录未挂载到宿主机，数据库文件存储在容器内部，容器重建后丢失。

**解决方案**：

1. 确认 `docker-compose.yml` 中 `/data` 的挂载配置存在且路径正确：

```yaml
volumes:
  - /path/to/data:/data   # 必须挂载，否则重建容器后数据丢失
```

2. 确认宿主机目录中存在数据库文件：

```bash
ls -la /path/to/data/tasks.db
```

3. 若数据库文件不存在，说明之前未正确挂载，历史数据已无法恢复。请修正挂载配置后重新部署，后续数据将正常持久化。

4. 建议定期备份数据库文件：

```bash
cp /path/to/data/tasks.db /path/to/data/tasks.db.bak
```

---

### 5.3 数据库文件损坏

**症状**：容器日志出现 `SQLITE_CORRUPT` 或 `database disk image is malformed`，服务无法正常运行。

**可能原因**：
- 容器在写入数据库时被强制终止（如断电、强制 kill）
- 磁盘 I/O 错误导致文件损坏

**解决方案**：

1. 停止容器：

```bash
docker compose down
```

2. 尝试使用 SQLite 工具修复数据库：

```bash
# 安装 sqlite3（如未安装）
apt-get install sqlite3   # Debian/Ubuntu
# 或
yum install sqlite        # CentOS/RHEL

# 尝试导出并重建数据库
sqlite3 /path/to/data/tasks.db ".dump" > tasks_dump.sql
sqlite3 /path/to/data/tasks_new.db < tasks_dump.sql
mv /path/to/data/tasks.db /path/to/data/tasks.db.corrupt
mv /path/to/data/tasks_new.db /path/to/data/tasks.db
```

3. 若数据库无法修复，删除损坏的文件后重启容器（任务记录将丢失，但服务可恢复正常）：

```bash
rm /path/to/data/tasks.db
docker compose up -d
```

---

## 6. WebSocket 连接问题

### 6.1 进度不更新

**症状**：任务处于 `downloading` 状态，但页面上的进度条和速度显示不变，长时间停留在同一数值。

**可能原因**：
- WebSocket 连接已断开，前端未收到进度推送
- 浏览器与服务器之间存在反向代理，未正确转发 WebSocket 协议

**解决方案**：

1. 打开浏览器开发者工具（F12），切换到 **Network** 标签，筛选 `WS`，确认 WebSocket 连接状态为 `101 Switching Protocols`。

2. 若 WebSocket 连接失败，检查是否使用了 Nginx 等反向代理。需在代理配置中添加 WebSocket 支持：

```nginx
location /ws {
    proxy_pass http://localhost:5268;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_read_timeout 3600s;
}
```

3. 刷新页面重新建立 WebSocket 连接，前端会自动重连（最多 10 次，间隔 3 秒）。

4. 若进度确实不更新，通过 API 手动查询任务状态确认下载是否仍在进行：

```bash
curl http://localhost:5268/api/tasks
```

---

### 6.2 WebSocket 断开重连

**症状**：页面偶尔出现"连接断开，正在重连..."提示，进度短暂停止更新后恢复。

**可能原因**：
- 网络不稳定导致连接中断
- 反向代理超时时间过短，主动断开了空闲连接
- 浏览器标签页长时间处于后台，被浏览器节流

**解决方案**：

1. 前端会自动重连（最多 10 次，间隔 3 秒），短暂断开后通常可自动恢复，无需手动干预。

2. 若使用反向代理，增大 WebSocket 超时时间（参考上方 Nginx 配置中的 `proxy_read_timeout`）。

3. 若频繁断连，检查宿主机与客户端之间的网络稳定性。

4. 保持浏览器标签页处于前台，避免浏览器对后台标签页的网络活动进行节流。

---

## 7. 视频播放问题

### 7.1 在线播放无法加载

**症状**：点击"播放"按钮后，视频播放器显示加载中但无法播放，或出现错误提示。

**可能原因**：
- 任务状态不是 `completed`，视频文件尚未下载完成
- 视频文件在宿主机上存在，但容器内路径不正确
- 浏览器不支持 MP4 格式或 H.264 编码（极少见）

**解决方案**：

1. 确认任务状态为 `completed`（绿色完成标识）后再尝试播放。

2. 通过 API 确认视频文件存在：

```bash
curl -I http://localhost:5268/api/videos/<taskId>
# 返回 200 或 206 表示文件存在，返回 404 表示文件不存在
```

3. 若返回 404，检查容器内 `/downloads` 目录是否存在对应文件：

```bash
docker exec m3u8-web-downloader ls -la /downloads/
```

4. 确认 `/downloads` 目录的 volume 挂载配置正确，宿主机目录中存在视频文件。

---

### 7.2 下载按钮无响应

**症状**：点击"下载"按钮后，浏览器没有弹出文件保存对话框，也没有任何反应。

**可能原因**：
- 任务状态不是 `completed`
- 浏览器拦截了文件下载（弹窗拦截器）
- 视频文件不存在（已被手动删除）

**解决方案**：

1. 确认任务状态为 `completed`。

2. 检查浏览器地址栏右侧是否有被拦截的下载提示，点击允许下载。

3. 直接在浏览器中访问下载链接，确认接口是否正常响应：

```
http://localhost:5268/api/videos/<taskId>/download
```

4. 若返回 404，说明视频文件不存在，需重新下载该任务。

---

## 8. 下载路径配置问题

### 8.1 修改下载路径后返回错误

**症状**：通过 API 或设置界面修改 `downloadDir` 后，返回 `400 Bad Request` 或 `500 Internal Server Error`。

**可能原因**：
- 提交了空字符串作为路径（返回 400）
- 新路径在容器内无法创建，通常是权限不足（返回 500）

**解决方案**：

针对 400 错误（路径为空）：

1. 确认请求体中 `downloadDir` 字段不为空字符串：

```bash
# 正确示例
curl -X PUT http://localhost:5268/api/config \
  -H "Content-Type: application/json" \
  -d '{"downloadDir": "/downloads/movies"}'
```

针对 500 错误（目录创建失败）：

1. 确认新路径在容器内有效，且父目录存在并具有写入权限。
2. 若新路径在 volume 挂载范围之外，容器内无法访问宿主机路径，需先在 `docker-compose.yml` 中添加对应的 volume 挂载。
3. 检查容器日志中的具体错误信息：

```bash
docker logs --tail 20 m3u8-web-downloader
```

---

### 8.2 新路径无法创建

**症状**：设置新的下载路径后，下载任务失败，日志显示无法写入文件。

**可能原因**：
- 新路径对应的宿主机目录不存在，且容器用户没有权限在该位置创建目录
- 新路径超出了 volume 挂载范围，容器内无法访问

**解决方案**：

1. 在宿主机上手动创建目标目录，并设置正确权限：

```bash
mkdir -p /path/to/new/downloads
chown -R 1000:1000 /path/to/new/downloads   # 替换为实际 PUID:PGID
```

2. 在 `docker-compose.yml` 中添加新目录的 volume 挂载：

```yaml
volumes:
  - ./data:/data
  - ./downloads:/downloads
  - /path/to/new/downloads:/downloads/movies   # 新增挂载
```

3. 重启容器后，再次设置下载路径为容器内对应路径（如 `/downloads/movies`）：

```bash
docker compose down && docker compose up -d

curl -X PUT http://localhost:5268/api/config \
  -H "Content-Type: application/json" \
  -d '{"downloadDir": "/downloads/movies"}'
```

4. 注意：修改下载路径仅影响此后创建的新任务，已有任务的输出路径不受影响。

---

## 快速诊断命令汇总

```bash
# 查看容器运行状态
docker ps | grep m3u8-web-downloader

# 查看最近 50 行日志
docker logs --tail 50 m3u8-web-downloader

# 实时跟踪日志
docker logs -f m3u8-web-downloader

# 检查健康状态
docker inspect --format='{{.State.Health.Status}}' m3u8-web-downloader

# 请求健康检查接口
curl http://localhost:5268/api/health

# 查看所有任务状态
curl http://localhost:5268/api/tasks

# 查看当前配置
curl http://localhost:5268/api/config

# 进入容器内部排查
docker exec -it m3u8-web-downloader sh
```

---

如需更多帮助，请查阅 [部署指南](./DEPLOYMENT.md) 和 [API 文档](./API.md)，或提交 Issue。
