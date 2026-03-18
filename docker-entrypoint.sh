#!/bin/sh
# 根据 PUID/PGID 动态创建用户，解决 NAS Volume 权限问题

PUID=${PUID:-1000}
PGID=${PGID:-1000}

echo "启动 m3u8-web-downloader，UID=${PUID}，GID=${PGID}"

# 创建对应 GID 的组（如果不存在）
if ! getent group appgroup > /dev/null 2>&1; then
  addgroup -g "$PGID" appgroup
fi

# 创建对应 UID 的用户（如果不存在）
if ! getent passwd appuser > /dev/null 2>&1; then
  adduser -D -u "$PUID" -G appgroup appuser
fi

# 修正目录权限
chown -R appuser:appgroup /app /data /downloads

# 以指定用户身份运行应用
exec su-exec appuser "$@"
