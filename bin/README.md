# bin/ 目录说明

此目录用于存放 FFmpeg 二进制文件，供 Docker 容器使用。

## 为什么 FFmpeg 不在仓库中？

FFmpeg 静态编译二进制文件体积较大（约 70-100 MB），不适合提交到 Git 仓库。
需要在构建 Docker 镜像前手动下载或通过脚本自动获取。

## 获取 FFmpeg 二进制文件

### 方式一：使用自动下载脚本（推荐）

```bash
chmod +x bin/download-ffmpeg.sh
./bin/download-ffmpeg.sh
```

脚本会自动检测当前系统架构并下载对应版本：
- `x86_64` → amd64 静态版
- `aarch64 / arm64` → arm64 静态版

下载完成后，`ffmpeg` 二进制文件会被放置到 `bin/ffmpeg`。

### 方式二：手动下载

从 [https://johnvansickle.com/ffmpeg/](https://johnvansickle.com/ffmpeg/) 下载对应架构的静态编译版本：

| 架构 | 适用场景 | 下载链接 |
|------|----------|----------|
| amd64 | x86 NAS、PC 服务器 | `ffmpeg-release-amd64-static.tar.xz` |
| arm64 | ARM NAS（群晖新款、飞牛 NAS 等） | `ffmpeg-release-arm64-static.tar.xz` |

下载后解压，将 `ffmpeg` 二进制文件复制到此目录：

```bash
tar -xJf ffmpeg-release-amd64-static.tar.xz
cp ffmpeg-*-amd64-static/ffmpeg bin/ffmpeg
chmod +x bin/ffmpeg
```

## 构建 Docker 镜像

准备好 `bin/ffmpeg` 后，执行：

```bash
docker compose build
docker compose up -d
```

## 注意事项

- `bin/ffmpeg` 已在 `.gitignore` 中排除，不会被提交到仓库
- `bin/.gitkeep` 用于保持目录结构在 Git 中可见
- 确保下载的 FFmpeg 架构与目标部署环境匹配
