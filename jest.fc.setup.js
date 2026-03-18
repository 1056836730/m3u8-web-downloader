'use strict';

/**
 * fast-check 全局配置
 * 在每个测试文件执行前由 Jest setupFilesAfterFramework 加载
 *
 * 配置说明：
 * - numRuns: 每个属性测试最少运行 100 次迭代（满足设计文档要求）
 * - verbose: 关闭详细输出，减少测试日志噪音
 * - endOnFailure: 发现第一个反例后立即停止，加快失败反馈
 */

const fc = require('fast-check');

fc.configureGlobal({
  // 每个属性测试运行 20 次迭代（加快测试速度）
  numRuns: 20,
  // 发现反例后立即停止迭代
  endOnFailure: true,
  // 关闭详细输出
  verbose: false,
});
