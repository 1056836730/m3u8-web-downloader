'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { appendLog } = require('../database/db');

/**
 * Downloader - FFmpeg HLS 视频下载封装
 *
 * 负责启动 FFmpeg 进程、解析进度输出、
 * 通过进程信号实现暂停/恢复/取消，以及日志记录。
 */
class Downloader {
  constructor() {
    // Map<taskId, { process, logStream, lastSize, lastSizeTime, totalDuration }>（任务进程状态映射）
    this._processes = new Map();

    // 用于实例级别进度计算的状态（供 parseProgress 公开方法使用）
    this.lastUpdateTime = Date.now();
    this.lastSize = 0;
    // 总时长（秒），需在下载开始前通过解析 m3u8 或 FFmpeg stderr 获取
    this.totalDuration = 0;
  }

  /**
   * 开始下载 m3u8 URL 到 outputPath。
   *
   * @param {object} options
   * @param {string} options.taskId
   * @param {string} options.m3u8Url
   * @param {string} options.outputPath
   * @param {function} options.onProgress  (progress: number, speed: string, eta: number) => void
   * @param {function} options.onComplete  () => void
   * @param {function} options.onError     (error: string) => void
   * @param {boolean}  [options.resume]    是否尝试从临时文件断点续传
   */
  async download(options) {
    const { taskId, m3u8Url, outputPath, onProgress, onComplete, onError, resume = false } = options;

    // 确保日志目录存在
    const logDir = path.join(config.downloadDir, '.logs');
    fs.mkdirSync(logDir, { recursive: true });

    // 确保输出目录存在
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });

    // 确保临时目录存在
    fs.mkdirSync(config.tempDir, { recursive: true });

    const logPath = path.join(logDir, `${taskId}.log`);
    const logStream = fs.createWriteStream(logPath, { flags: 'a' });

    // 在启动 FFmpeg 前检查下载目录写权限（文件权限错误处理）
    try {
      this._checkWritePermission(config.downloadDir);
    } catch (accessErr) {
      // 无写权限，记录日志并返回权限错误
      const permMsg = `无法写入下载目录 ${config.downloadDir}: 权限不足`;
      console.error(`[Downloader] ${permMsg}`);
      this.appendLog(taskId, permMsg);
      logStream.end();
      onError(permMsg);
      return;
    }

    // 判断是否从已有临时文件断点续传
    const tempFile = path.join(config.tempDir, `${taskId}.part`);
    const shouldResume = resume && await this._isValidTempFile(tempFile);

    if (resume) {
      logStream.write(
        `[${new Date().toISOString()}] Resume requested. Valid temp file: ${shouldResume} (${tempFile})\n`
      );
      // 同步写入数据库日志（需求 9.1）
      this.appendLog(taskId, `Resume requested. Valid temp file: ${shouldResume} (${tempFile})`);
    }

    // 断点续传时 FFmpeg 写入临时文件，成功后重命名为最终输出路径。
    // 全新下载时 FFmpeg 直接写入 outputPath。
    const effectiveOutput = shouldResume ? tempFile : outputPath;
    const args = this._buildArgs(m3u8Url, effectiveOutput, shouldResume);
    const ffmpegPath = config.ffmpegPath;

    // 预先探测视频总时长，用于进度计算
    const probedDuration = await this._probeDuration(m3u8Url, ffmpegPath);
    this.appendLog(taskId, `Probed duration: ${probedDuration}s`);

    // 记录 FFmpeg 启动信息到数据库日志（需求 9.1）
    // 安全说明：不记录完整命令行（含 m3u8Url），防止敏感 URL 泄露到日志
    // 仅记录 FFmpeg 路径和参数数量，便于排查启动问题
    this.appendLog(taskId, `Starting FFmpeg: ${ffmpegPath} [${args.length} args]`);

    let ffmpegProcess;
    try {
      ffmpegProcess = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      logStream.write(`[${new Date().toISOString()}] Failed to spawn FFmpeg: ${err.message}\n`);
      logStream.end();
      // 写入数据库日志（需求 9.1）
      this.appendLog(taskId, `Failed to spawn FFmpeg: ${err.message}`);
      onError(`Failed to spawn FFmpeg: ${err.message}`);
      return;
    }

    const state = {
      process: ffmpegProcess,
      logStream,
      lastSize: 0,
      lastSizeTime: Date.now(),
      totalDuration: probedDuration,   // 秒，预探测或从 stderr 解析
      paused: false,
      tempFile,           // 记录临时文件路径，用于清理
      outputPath,         // 最终输出路径（续传完成后重命名用）
      usingTempFile: shouldResume
    };
    this._processes.set(taskId, state);

    // 解析 -progress pipe:1 输出的进度信息（来自 stdout）
    // 同时将 stdout 内容实时写入数据库日志（需求 9.1）
    let stdoutBuffer = '';
    ffmpegProcess.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      // 将 stdout 内容写入数据库日志
      this.appendLog(taskId, text.trimEnd());

      stdoutBuffer += text;
      // FFmpeg -progress 每个块以 "progress=continue" 或 "progress=end" 结尾
      // 用正则按块边界分割，兼容单换行和双换行格式
      const blockRegex = /progress=(continue|end)\n?/g;
      let lastIndex = 0;
      let match;
      while ((match = blockRegex.exec(stdoutBuffer)) !== null) {
        const block = stdoutBuffer.slice(lastIndex, match.index + match[0].length);
        lastIndex = match.index + match[0].length;
        const metrics = this._parseProgressBlock(block, state);
        if (metrics) {
          onProgress(metrics.progress, metrics.speed, metrics.eta);
        }
      }
      // 保留未处理的尾部
      stdoutBuffer = stdoutBuffer.slice(lastIndex);
    });

    // 捕获 stderr 用于日志记录和总时长提取
    // 将 stderr 内容实时写入文件日志和数据库日志（需求 9.1）
    // 同时保留最后若干行用于错误报告
    const stderrLines = [];
    ffmpegProcess.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      logStream.write(text);
      // 同步写入数据库日志（需求 9.1）
      this.appendLog(taskId, text.trimEnd());

      // 收集 stderr 行，保留最后 20 行用于错误报告
      const lines = text.split('\n').filter(l => l.trim());
      stderrLines.push(...lines);
      if (stderrLines.length > 20) {
        stderrLines.splice(0, stderrLines.length - 20);
      }

      // 尝试从 FFmpeg stderr 中提取总时长（如 "Duration: 00:23:45.67"）
      if (state.totalDuration === 0) {
        const durationMatch = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
        if (durationMatch) {
          const h = parseInt(durationMatch[1]);
          const m = parseInt(durationMatch[2]);
          const s = parseFloat(durationMatch[3]);
          state.totalDuration = h * 3600 + m * 60 + s;
        }
      }
    });

    ffmpegProcess.on('error', (err) => {
      logStream.write(`[${new Date().toISOString()}] FFmpeg process error: ${err.message}\n`);
      logStream.end();
      // 写入数据库日志（需求 9.1）
      this.appendLog(taskId, `FFmpeg process error: ${err.message}`);
      this._processes.delete(taskId);
      onError(`FFmpeg process error: ${err.message}`);
    });

    ffmpegProcess.on('close', (code) => {
      // 处理 stdout 缓冲区中剩余的数据
      if (stdoutBuffer.trim()) {
        const metrics = this._parseProgressBlock(stdoutBuffer, state);
        if (metrics) {
          onProgress(metrics.progress, metrics.speed, metrics.eta);
        }
        stdoutBuffer = '';
      }

      logStream.write(`[${new Date().toISOString()}] FFmpeg exited with code ${code}\n`);
      logStream.end();
      // 写入退出信息到数据库日志（需求 9.1）
      this.appendLog(taskId, `FFmpeg exited with code ${code}`);
      this._processes.delete(taskId);

      if (code === 0) {
        // 若写入的是临时文件，将其重命名为最终输出路径
        if (state.usingTempFile) {
          try {
            fs.renameSync(state.tempFile, state.outputPath);
            // 若 rename 失败（跨设备），回退到复制后删除
          } catch (renameErr) {
            try {
              fs.copyFileSync(state.tempFile, state.outputPath);
              fs.unlinkSync(state.tempFile);
            } catch (copyErr) {
              onError(`Failed to move temp file to output: ${copyErr.message}`);
              return;
            }
          }
        }
        onComplete();
      } else if (code !== null) {
        // code === null 表示被主动终止（取消），不触发 failed 状态
        // 构建包含 stderr 摘要的错误信息，便于用户排查问题（需求 9.1）
        const stderrSummary = stderrLines.length > 0
          ? stderrLines.slice(-5).join(' | ')
          : '';

        // 检测磁盘空间不足错误（检查 stderr 中的 "No space left on device"）
        const isDiskFull = stderrLines.some(line =>
          line.includes('No space left on device') ||
          line.includes('no space left on device')
        );

        let errorMsg;
        if (isDiskFull) {
          errorMsg = '磁盘空间不足，下载失败';
        } else {
          errorMsg = stderrSummary
            ? `FFmpeg 退出码 ${code}: ${stderrSummary}`
            : `FFmpeg 退出码 ${code}`;
        }

        // 将错误摘要额外写入数据库日志，方便用户查看
        this.appendLog(taskId, `下载失败: ${errorMsg}`);
        // 失败时清理临时文件，确保下次重试从头开始
        this._cleanupTempFile(state.tempFile, logStream);
        onError(errorMsg);
      }
    });
  }

  /**
   * 暂停正在下载的任务（Unix 下发送 SIGSTOP，Windows 不支持）。
   * 若进程已不存在（kill 抛出 ESRCH），抛出带 processGone=true 标记的错误，
   * 供调用方（TaskManager）将任务标记为失败。
   * @param {string} taskId
   */
  async pause(taskId) {
    const state = this._processes.get(taskId);
    if (!state || state.paused) return;

    if (process.platform === 'win32') {
      throw new Error('Pause is not supported on Windows');
    }    try {
      state.process.kill('SIGSTOP');
    } catch (err) {
      // 进程已不存在（ESRCH: No such process）
      this._processes.delete(taskId);
      const wrappedErr = new Error(`暂停失败：FFmpeg 进程已不存在 (${err.message})`);
      wrappedErr.processGone = true;
      throw wrappedErr;
    }
    state.paused = true;
  }

  /**
   * 恢复已暂停的下载（Unix 下发送 SIGCONT）。
   * 若进程已不存在（kill 抛出 ESRCH），抛出带 processGone=true 标记的错误，
   * 供调用方（TaskManager）将任务标记为失败。
   * @param {string} taskId
   */
  async resume(taskId) {
    const state = this._processes.get(taskId);
    if (!state || !state.paused) return;

    if (process.platform === 'win32') {
      throw new Error('Resume is not supported on Windows');
    }    try {
      state.process.kill('SIGCONT');
    } catch (err) {
      // 进程已不存在（ESRCH: No such process）
      this._processes.delete(taskId);
      const wrappedErr = new Error(`恢复失败：FFmpeg 进程已不存在 (${err.message})`);
      wrappedErr.processGone = true;
      throw wrappedErr;
    }
    state.paused = false;
  }

  /**
   * 通过终止 FFmpeg 进程来取消下载。
   * @param {string} taskId
   */
  async cancel(taskId) {
    const state = this._processes.get(taskId);
    if (!state) return;

    // 终止进程；close 事件将以 code=null 触发
    state.process.kill('SIGKILL');
    this._processes.delete(taskId);
    // 清理临时文件，以便下次重试时从头开始
    this._cleanupTempFile(state.tempFile);
  }

  /**
   * 检查指定任务是否存在有效的临时/部分下载文件（非空）。
   * @param {string} taskId
   * @returns {Promise<boolean>}
   */
  async hasValidTempFile(taskId) {
    const tempFile = path.join(config.tempDir, `${taskId}.part`);
    return this._isValidTempFile(tempFile);
  }

  /**
   * 获取指定任务的临时文件路径。
   * @param {string} taskId
   * @returns {string}
   */
  getTempFilePath(taskId) {
    return path.join(config.tempDir, `${taskId}.part`);
  }

  /**
   * 检查给定路径的文件是否存在且非空。
   * @param {string} filePath  文件的绝对或相对路径。
   * @returns {Promise<boolean>}
   */
  async _isValidTempFile(filePath) {
    try {
      const stats = fs.statSync(filePath);
      return stats.size > 0;
    } catch {
      return false;
    }
  }

  /**
   * 获取指定任务的日志文件路径。
   * @param {string} taskId
   * @returns {string}
   */
  getLogPath(taskId) {
    return path.join(config.downloadDir, '.logs', `${taskId}.log`);
  }

  /**
   * 读取指定任务的日志文件内容。
   * @param {string} taskId
   * @returns {string}
   */
  readLog(taskId) {
    const logPath = this.getLogPath(taskId);
    try {
      return fs.readFileSync(logPath, 'utf8');
    } catch {
      return '';
    }
  }

  // ─── 日志记录公开方法 ────────────────────────────────────────────────────────

  /**
   * 将日志内容追加写入数据库日志存储（需求 9.1）
   * 内容会自动添加时间戳前缀后写入 task_logs 表
   *
   * @param {string} taskId   任务 ID
   * @param {string} content  日志内容（不含时间戳）
   */
  appendLog(taskId, content) {
    try {
      appendLog(taskId, content);
    } catch (err) {
      // 数据库写入失败时仅打印警告，不影响下载流程
      console.warn(`[Downloader] 日志写入失败 (taskId=${taskId}): ${err.message}`);
    }
  }

  /**
   * 从数据库获取指定任务的完整日志内容（需求 9.2）
   * 日志按写入顺序排列，各行以换行符分隔
   *
   * @param {string} taskId  任务 ID
   * @returns {string} 完整日志文本；无日志时返回空字符串
   */
  getLogs(taskId) {
    try {
      const { getLogs: getLogsFromDb } = require('../database/db');
      return getLogsFromDb(taskId);
    } catch (err) {
      // 数据库读取失败时回退到文件日志
      console.warn(`[Downloader] 日志读取失败 (taskId=${taskId}): ${err.message}`);
      return this.readLog(taskId);
    }
  }

  // ─── 进度解析公开方法 ────────────────────────────────────────────────────────

  /**
   * 解析 FFmpeg `-progress pipe:1` 输出的进度信息，返回进度百分比、速度和预计剩余时间。
   *
   * @param {string} ffmpegOutput  FFmpeg 输出的一段进度文本（key=value 格式，换行分隔）
   * @returns {{ progress: string, speed: string, eta: number }}
   *   - progress: 进度百分比字符串，保留两位小数（如 "45.67"）
   *   - speed: 格式化后的下载速度字符串（如 "2.50 MB/s"）
   *   - eta: 预计剩余时间（秒），无法计算时为 0
   */
  parseProgress(ffmpegOutput) {
    // 解析 key=value 键值对
    const lines = ffmpegOutput.split('\n');
    const data = {};

    for (const line of lines) {
      const eqIdx = line.indexOf('=');
      if (eqIdx === -1) continue;
      const key = line.slice(0, eqIdx).trim();
      const value = line.slice(eqIdx + 1).trim();
      if (key) data[key] = value;
    }

    // 计算进度百分比：out_time_us 是已处理的微秒数
    const outTimeUs = parseInt(data.out_time_us) || 0;
    const outTimeSeconds = outTimeUs / 1_000_000;

    // 使用实例的 totalDuration 计算进度
    const totalSeconds = this.getTotalDuration();
    const progressValue = totalSeconds > 0
      ? Math.min((outTimeSeconds / totalSeconds) * 100, 100)
      : 0;

    // 解析 FFmpeg 报告的播放速度倍率（如 "1.5x"）
    const speedMatch = (data.speed || '').match(/([\d.]+)x/);
    const speedMultiplier = speedMatch ? parseFloat(speedMatch[1]) : 0;

    // 计算实际下载速度（基于文件大小变化）
    const totalSize = parseInt(data.total_size) || 0;
    const bytesPerSec = this.calculateSpeed(totalSize);

    // 计算预计剩余时间
    const remainingSeconds = totalSeconds - outTimeSeconds;
    const eta = speedMultiplier > 0 && remainingSeconds > 0
      ? Math.ceil(remainingSeconds / speedMultiplier)
      : 0;

    return {
      progress: progressValue.toFixed(2),
      speed: this.formatSpeed(bytesPerSec),
      eta,
    };
  }

  /**
   * 获取当前任务的总时长（秒）。
   * 子类或外部代码可通过设置 this.totalDuration 来提供总时长。
   *
   * @returns {number} 总时长（秒），未知时返回 0
   */
  getTotalDuration() {
    return this.totalDuration || 0;
  }

  /**
   * 根据当前文件大小计算下载速度（字节/秒）。
   * 使用实例状态 lastSize 和 lastUpdateTime 计算增量速度。
   *
   * @param {number} currentSize  当前已下载的字节数
   * @returns {number} 下载速度（字节/秒）
   */
  calculateSpeed(currentSize) {
    const now = Date.now();
    // 计算距上次更新的时间间隔（秒），避免除以零
    const elapsed = Math.max((now - this.lastUpdateTime) / 1000, 0.001);
    // 计算本次增量下载字节数
    const downloaded = currentSize > this.lastSize ? currentSize - this.lastSize : 0;

    // 更新实例状态供下次调用使用
    this.lastUpdateTime = now;
    this.lastSize = currentSize;

    return downloaded / elapsed; // 字节/秒
  }

  /**
   * 将字节/秒速度格式化为人类可读字符串。
   *
   * @param {number} bytesPerSecond  下载速度（字节/秒）
   * @returns {string} 格式化后的速度字符串（如 "2.50 MB/s"、"512 KB/s"、"256 B/s"）
   */
  formatSpeed(bytesPerSecond) {
    if (bytesPerSecond <= 0) return '0 B/s';
    if (bytesPerSecond < 1024) {
      return `${bytesPerSecond.toFixed(0)} B/s`;
    } else if (bytesPerSecond < 1024 * 1024) {
      return `${(bytesPerSecond / 1024).toFixed(2)} KB/s`;
    } else {
      return `${(bytesPerSecond / 1024 / 1024).toFixed(2)} MB/s`;
    }
  }

  // ─── Private helpers ────────────────────────────────────────────────────────

  /**
   * 检查指定目录是否有写权限。
   * 提取为独立方法，便于单元测试中 mock。
   * @param {string} dirPath  要检查的目录路径
   * @throws {Error} 若无写权限则抛出错误
   */
  _checkWritePermission(dirPath) {
    fs.accessSync(dirPath, fs.constants.W_OK);
  }

  /**
   * 静默删除临时文件，可选择记录操作结果到日志。
   * @param {string} filePath
   * @param {fs.WriteStream} [logStream]
   */
  _cleanupTempFile(filePath, logStream) {
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
        if (logStream) {
          logStream.write(`[${new Date().toISOString()}] Cleaned up temp file: ${filePath}\n`);
        }
      }
    } catch (_) {
      // 尽力清理，忽略错误
    }
  }

  /**
   * 构建 FFmpeg 参数数组。
   * 参数经过优化，提升下载稳定性和兼容性。
   *
   * @param {string} m3u8Url    m3u8 视频流地址
   * @param {string} outputPath 输出文件路径
   * @param {boolean} [resume=false]  为 true 时追加写入已有文件（断点续传）
   * @returns {string[]} FFmpeg 参数数组
   */
  /**
   * 用 ffmpeg -i 探测 m3u8 流的总时长（秒）
   * 失败时返回 0，不影响下载流程
   * @param {string} url
   * @param {string} ffmpegPath
   * @returns {Promise<number>}
   */
  _probeDuration(url, ffmpegPath) {
    return new Promise((resolve) => {
      let stderr = '';
      const probe = spawn(ffmpegPath, ['-i', url], { stdio: ['ignore', 'ignore', 'pipe'] });
      probe.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
      probe.on('close', () => {
        const m = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
        if (m) {
          const secs = parseInt(m[1]) * 3600 + parseInt(m[2]) * 60 + parseFloat(m[3]);
          resolve(secs);
        } else {
          resolve(0);
        }
      });
      probe.on('error', () => resolve(0));
      // 10秒超时
      setTimeout(() => { try { probe.kill(); } catch (_) {} resolve(0); }, 10000);
    });
  }

  _buildArgs(m3u8Url, outputPath, resume = false) {
    const ffmpegCfg = config.ffmpeg;

    const userAgent = ffmpegCfg.userAgent || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

    // 构造浏览器风格的请求头，提升对反爬站点的兼容性
    const browserHeaders = [
      `User-Agent: ${userAgent}`,
      'Accept: */*',
      'Accept-Language: zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7',
      'Connection: keep-alive',
      'Sec-Fetch-Dest: empty',
      'Sec-Fetch-Mode: cors',
      'Sec-Fetch-Site: cross-site',
    ].join('\r\n') + '\r\n';

    const args = [
      // 控制日志级别为 warning，减少噪音，同时保留进度输出
      '-loglevel', ffmpegCfg.logLevel || 'warning',

      // 连接超时（微秒），作为输入选项放在 -i 之前
      '-timeout', String(ffmpegCfg.timeout || 30000000),

      // 读写超时（微秒）
      '-rw_timeout', String(ffmpegCfg.rwTimeout || 30000000),

      // 通过 headers 传递浏览器风格请求头
      '-headers', browserHeaders,

      // 输入源
      '-i', m3u8Url,

      // 流复制，不重新编码
      '-c', 'copy',

      // AAC 音频流格式转换（ADTS → ASC），修复部分 HLS 流的音频兼容性问题
      '-bsf:a', 'aac_adtstoasc',

      // 启用 HTTP 持久连接，减少连接建立开销
      '-http_persistent', '1',

      // 支持多请求复用同一连接
      '-multiple_requests', '1',

      // 网络中断时自动重连
      '-reconnect', '1',

      // 对已开始传输的流也尝试重连
      '-reconnect_streamed', '1',

      // 在 EOF 时尝试重连（适用于直播流或分段下载）
      '-reconnect_at_eof', '1',

      // 最大重连延迟（秒）
      '-reconnect_delay_max', String(ffmpegCfg.reconnectDelay || 10),

      // 将进度信息输出到 stdout，供进度解析使用（必须保留）
      '-progress', 'pipe:1',
    ];

    if (resume) {
      // 断点续传：追加写入已有的临时文件
      args.push('-append');
    } else {
      // 全新下载：覆盖已有输出文件
      args.push('-y');
    }

    args.push(outputPath);
    return args;
  }

  /**
   * 解析 FFmpeg `-progress pipe:1` 输出的进度块（换行分隔的 key=value 对），
   * 并使用提供的 state 对象计算进度指标。
   *
   * 在 download() 流程中调用时，`state` 是存储在 this._processes 中的每任务状态。
   * 在单元测试中调用时，调用方提供一个至少包含 { lastSize, lastUpdateTime } 的普通对象。
   *
   * 若块中不含有效数据则返回 null。
   * 否则返回 { progress: number, speed: string, eta: number }。
   */
  _parseProgressBlock(block, state) {
    // ── 1. 解析 key=value 键值对 ──────────────────────────────────────────
    const data = {};
    for (const line of block.split('\n')) {
      const eqIdx = line.indexOf('=');
      if (eqIdx === -1) continue;
      const key = line.slice(0, eqIdx).trim();
      const value = line.slice(eqIdx + 1).trim();
      if (key) data[key] = value;
    }
    if (!data.out_time_us && !data.total_size) return null;

    // ── 2. 提取原始值 ─────────────────────────────────────────────────────
    const outTimeUs = parseInt(data.out_time_us) || 0;
    const outTimeSec = outTimeUs / 1_000_000;
    const totalSize = parseInt(data.total_size) || 0;

    // ── 3. 进度百分比 ────────────────────────────────────────────────────
    const totalDuration = (state && state.totalDuration) || 0;
    let progress = 0;
    if (totalDuration > 0) {
      progress = Math.min((outTimeSec / totalDuration) * 100, 100);
    } else if (outTimeSec > 0) {
      // 总时长未知时，用已处理时长估算进度（上限 99%，留给完成时的 100%）
      // 用对数曲线让进度看起来自然：前期增长快，后期趋缓
      progress = Math.min(99, (1 - 1 / (1 + outTimeSec / 60)) * 99);
    }

    // ── 4. 基于文件大小增量计算下载速度（字节/秒）─────────────────────────
    // 支持内部状态对象的两种字段名：
    //   - lastSizeTime  （download() 状态使用）
    //   - lastUpdateTime（单元测试辅助对象使用）
    const now = Date.now();
    const lastTime = (state && (state.lastSizeTime || state.lastUpdateTime)) || now;
    const elapsed = Math.max((now - lastTime) / 1000, 0.001); // 避免除以零
    const lastSize = (state && state.lastSize) || 0;
    const bytesPerSec = totalSize > lastSize
      ? (totalSize - lastSize) / elapsed
      : 0;

    // 原地更新状态，确保下次调用能正确计算增量
    if (state) {
      state.lastSize = totalSize;
      if ('lastSizeTime' in state) state.lastSizeTime = now;
      if ('lastUpdateTime' in state) state.lastUpdateTime = now;
    }

    const speedStr = this._formatSpeed(bytesPerSec);

    // ── 5. 预计剩余时间（ETA）────────────────────────────────────────────
    let eta = 0;
    const speedMatch = (data.speed || '').match(/([\d.]+)x/);
    if (speedMatch && totalDuration > 0) {
      const multiplier = parseFloat(speedMatch[1]);
      if (multiplier > 0 && outTimeSec < totalDuration) {
        eta = Math.ceil((totalDuration - outTimeSec) / multiplier);
      }
    }

    return { progress: parseFloat(progress.toFixed(2)), speed: speedStr, eta };
  }

  _formatSpeed(bytesPerSec) {
    if (bytesPerSec <= 0) return '0 B/s';
    if (bytesPerSec < 1024) return `${bytesPerSec.toFixed(0)} B/s`;
    if (bytesPerSec < 1024 * 1024) return `${(bytesPerSec / 1024).toFixed(2)} KB/s`;
    return `${(bytesPerSec / 1024 / 1024).toFixed(2)} MB/s`;
  }
}

module.exports = Downloader;
