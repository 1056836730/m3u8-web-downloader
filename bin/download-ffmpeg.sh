#!/bin/sh
# 下载对应架构的 FFmpeg 静态编译版本到 /app/bin/ffmpeg
# 用于 Docker 构建时自动获取 FFmpeg 二进制文件
#
# 支持架构：
#   amd64 (x86_64) - 适用于 x86 NAS、PC 服务器
#   arm64 (aarch64) - 适用于 ARM NAS（如群晖新款、飞牛 NAS）

set -e

FFMPEG_BASE_URL="https://johnvansickle.com/ffmpeg/releases"
INSTALL_DIR="${FFMPEG_INSTALL_DIR:-/app/bin}"

# 检测当前架构
ARCH=$(uname -m)
case "$ARCH" in
  x86_64)
    FFMPEG_ARCH="amd64"
    ;;
  aarch64 | arm64)
    FFMPEG_ARCH="arm64"
    ;;
  *)
    echo "不支持的架构: $ARCH"
    echo "支持的架构: x86_64 (amd64), aarch64/arm64"
    exit 1
    ;;
esac

TARBALL="ffmpeg-release-${FFMPEG_ARCH}-static.tar.xz"
DOWNLOAD_URL="${FFMPEG_BASE_URL}/${TARBALL}"

echo "检测到架构: $ARCH -> $FFMPEG_ARCH"
echo "下载 FFmpeg 静态编译版本..."
echo "URL: $DOWNLOAD_URL"

# 创建安装目录
mkdir -p "$INSTALL_DIR"

# 下载并解压
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

echo "正在下载..."
if command -v wget > /dev/null 2>&1; then
  wget -q --show-progress -O "$TMP_DIR/$TARBALL" "$DOWNLOAD_URL"
elif command -v curl > /dev/null 2>&1; then
  curl -L --progress-bar -o "$TMP_DIR/$TARBALL" "$DOWNLOAD_URL"
else
  echo "错误：需要 wget 或 curl"
  exit 1
fi

echo "正在解压..."
tar -xJf "$TMP_DIR/$TARBALL" -C "$TMP_DIR"

# 找到解压后的 ffmpeg 二进制文件
FFMPEG_BIN=$(find "$TMP_DIR" -name "ffmpeg" -type f | head -n 1)
if [ -z "$FFMPEG_BIN" ]; then
  echo "错误：解压后未找到 ffmpeg 二进制文件"
  exit 1
fi

# 复制到目标目录
cp "$FFMPEG_BIN" "$INSTALL_DIR/ffmpeg"
chmod +x "$INSTALL_DIR/ffmpeg"

echo "FFmpeg 安装成功: $INSTALL_DIR/ffmpeg"
"$INSTALL_DIR/ffmpeg" -version | head -n 1
