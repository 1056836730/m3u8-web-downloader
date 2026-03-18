# 支持多架构：linux/amd64（x86 NAS）和 linux/arm64（ARM NAS，如群晖新款、飞牛NAS fnOS、威联通等）
# 使用 docker buildx 构建多架构镜像：
#   docker buildx build --platform linux/amd64,linux/arm64 -t your-image:latest .

# ============================================================
# 阶段 1：构建阶段（builder）
# 负责安装生产依赖，与最终运行镜像隔离，避免构建工具污染
# ============================================================
FROM node:18-alpine AS builder

# 声明目标架构参数（由 docker buildx 自动注入，值为 amd64 或 arm64）
ARG TARGETARCH=amd64

# 设置工作目录
WORKDIR /app

# 复制 package.json 和 package-lock.json（利用 Docker 层缓存）
COPY package*.json ./

# 仅安装生产依赖，减小最终镜像体积
RUN npm ci --only=production

# ============================================================
# 阶段 2：运行阶段（runner）
# 仅包含运行所需的最小文件集，不含构建工具和缓存
# ============================================================
FROM node:18-alpine AS runner

# 声明目标架构参数（多阶段构建中每个阶段需单独声明 ARG）
ARG TARGETARCH=amd64

# NAS 部署支持：通过 PUID/PGID 环境变量匹配宿主机用户权限
# 群晖默认用户 UID=1026, GID=100；可通过环境变量覆盖
ENV PUID=1000 \
    PGID=1000 \
    NODE_ENV=production \
    PORT=5268 \
    MAX_CONCURRENT=3 \
    DOWNLOAD_DIR=/downloads \
    DATABASE_PATH=/data/tasks.db \
    LOG_LEVEL=info \
    FFMPEG_PATH=/app/bin/ffmpeg \
    TEMP_DIR=/downloads/.temp

# 安装 su-exec 用于切换用户（alpine 轻量替代 gosu）
# 同时安装 wget 和 xz，供 FFmpeg 下载脚本使用
RUN apk add --no-cache su-exec wget xz

# 设置工作目录
WORKDIR /app

# 从构建阶段复制已安装的生产依赖（避免在运行镜像中重新安装）
COPY --from=builder /app/node_modules ./node_modules

# 复制 FFmpeg 二进制文件（支持多架构）
# 优先级：
#   1. bin/ffmpeg-${TARGETARCH}（架构专用文件，推荐用于多架构构建）
#   2. bin/ffmpeg（通用文件，向后兼容）
#   3. 以上均不存在时，通过下载脚本自动获取
COPY bin/ ./bin/
RUN chmod +x /app/bin/download-ffmpeg.sh && \
    if [ -f "/app/bin/ffmpeg-${TARGETARCH}" ]; then \
      echo "使用架构专用 FFmpeg 二进制文件: bin/ffmpeg-${TARGETARCH}"; \
      cp "/app/bin/ffmpeg-${TARGETARCH}" /app/bin/ffmpeg; \
      chmod +x /app/bin/ffmpeg; \
    elif [ -f /app/bin/ffmpeg ]; then \
      echo "使用通用 FFmpeg 二进制文件: bin/ffmpeg（向后兼容）"; \
      chmod +x /app/bin/ffmpeg; \
    else \
      echo "未找到预下载的 FFmpeg，通过脚本自动下载（架构: ${TARGETARCH}）..."; \
      FFMPEG_INSTALL_DIR=/app/bin /app/bin/download-ffmpeg.sh; \
    fi

# 将 FFmpeg 添加到 PATH
ENV PATH="/app/bin:${PATH}"

# 复制应用源码
COPY src/ ./src/
COPY public/ ./public/

# 复制启动脚本（负责设置权限并切换用户）
COPY docker-entrypoint.sh /docker-entrypoint.sh
RUN chmod +x /docker-entrypoint.sh

# 创建数据和下载目录
RUN mkdir -p /data /downloads /downloads/.temp

# 暴露端口
EXPOSE 5268

# 健康检查
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
  CMD node -e "require('http').get('http://localhost:5268/api/health', (r) => { process.exit(r.statusCode === 200 ? 0 : 1); })"

ENTRYPOINT ["/docker-entrypoint.sh"]
CMD ["node", "src/server.js"]
