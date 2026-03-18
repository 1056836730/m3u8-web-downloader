'use strict';

/**
 * Jest 全局初始化：强制 stdout/stderr 使用 UTF-8 编码
 * 解决 Windows GBK (代码页 936) 环境下中文日志乱码问题
 */
module.exports = async function globalSetup() {
  if (process.platform === 'win32') {
    // 重新设置 stdout/stderr 的编码为 utf8
    if (process.stdout.isTTY) {
      process.stdout.setEncoding('utf8');
    }
    if (process.stderr.isTTY) {
      process.stderr.setEncoding('utf8');
    }
  }
};
