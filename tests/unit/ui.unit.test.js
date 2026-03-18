/**
 * 单元测试：UI 重设计 CSS 规则与 DOM 结构验证
 * Feature: ui-redesign
 *
 * 任务 15.1–15.3：验证 style.css 中的 CSS 规则存在性与 index.html DOM 结构
 *
 * 测试策略：
 * - 直接读取 style.css 文本，通过正则检查 CSS 规则/属性存在性
 * - 直接读取 index.html 文本，通过字符串/正则检查 DOM 结构
 * - 不依赖浏览器 DOM，在 Node.js 环境中运行
 */

'use strict';

const fs   = require('fs');
const path = require('path');

// ---------------------------------------------------------------------------
// 文件加载
// ---------------------------------------------------------------------------

const CSS_PATH  = path.join(__dirname, '../../public/style.css');
const HTML_PATH = path.join(__dirname, '../../public/index.html');

const cssText  = fs.readFileSync(CSS_PATH, 'utf8');
const htmlText = fs.readFileSync(HTML_PATH, 'utf8');

// ---------------------------------------------------------------------------
// CSS 解析工具函数
// ---------------------------------------------------------------------------

/**
 * 从 CSS 文本中提取指定选择器块的内容（第一个匹配）
 * @param {string} css
 * @param {string} selector
 * @returns {string|null}
 */
function extractBlock(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(escaped + '\\s*\\{([^}]*)\\}', 's');
  const m  = css.match(re);
  return m ? m[1] : null;
}

/**
 * 检查 CSS 块中是否包含指定属性
 * @param {string} block
 * @param {string} prop
 * @returns {boolean}
 */
function hasProp(block, prop) {
  if (!block) return false;
  const escaped = prop.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(escaped + '\\s*:').test(block);
}

/**
 * 从 CSS 块中提取指定属性的值
 * @param {string} block
 * @param {string} prop
 * @returns {string|null}
 */
function getProp(block, prop) {
  if (!block) return null;
  const escaped = prop.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(escaped + '\\s*:\\s*([^;]+);');
  const m  = block.match(re);
  return m ? m[1].trim() : null;
}

/**
 * 将 px/rem 值转换为 px 数值
 * @param {string} val
 * @returns {number}
 */
function toPx(val) {
  if (!val) return 0;
  val = val.trim();
  if (val.endsWith('rem')) return parseFloat(val) * 16;
  if (val.endsWith('px'))  return parseFloat(val);
  return parseFloat(val);
}

// ---------------------------------------------------------------------------
// 任务 15.1：基础 CSS 规则与 DOM 结构测试
// ---------------------------------------------------------------------------

describe('15.1 基础 CSS 规则与 DOM 结构', () => {

  // 需求 2.1：.app-header 背景包含 linear-gradient
  test('.app-header 背景包含 linear-gradient (需求 2.1)', () => {
    const block = extractBlock(cssText, '.app-header');
    expect(block).not.toBeNull();
    const bg = getProp(block, 'background');
    expect(bg).not.toBeNull();
    expect(bg).toContain('linear-gradient');
  });

  // 需求 2.2：.app-title 文本包含 emoji
  test('.app-title 文本包含 emoji (需求 2.2)', () => {
    // Check HTML for emoji in h1.app-title
    expect(htmlText).toMatch(/class="app-title"[^>]*>[\s\S]*?📥/);
  });

  // 需求 2.4：.app-subtitle 元素存在于 DOM
  test('.app-subtitle 元素存在于 DOM (需求 2.4)', () => {
    expect(htmlText).toContain('class="app-subtitle"');
  });

  // 需求 3.1：.url-input:focus 规则包含 box-shadow
  test('.url-input:focus 规则包含 box-shadow (需求 3.1)', () => {
    const block = extractBlock(cssText, '.url-input:focus');
    expect(block).not.toBeNull();
    expect(hasProp(block, 'box-shadow')).toBe(true);
  });

  // 需求 3.4：#parse-loading 包含 .spinner 子元素
  test('#parse-loading 包含 .spinner 子元素 (需求 3.4)', () => {
    // Check HTML structure: #parse-loading contains a .spinner element
    const parseLoadingRe = /id="parse-loading"[\s\S]*?<\/p>/;
    const match = htmlText.match(parseLoadingRe);
    expect(match).not.toBeNull();
    expect(match[0]).toContain('class="spinner"');
  });

  // 需求 3.5：.section CSS 规则包含 border-left
  test('.section CSS 规则包含 border-left (需求 3.5)', () => {
    const block = extractBlock(cssText, '.section');
    expect(block).not.toBeNull();
    expect(hasProp(block, 'border-left')).toBe(true);
  });

});

// ---------------------------------------------------------------------------
// 任务 15.2：进阶 CSS 规则与 DOM 结构测试
// ---------------------------------------------------------------------------

describe('15.2 进阶 CSS 规则与 DOM 结构', () => {

  // 需求 4.4：剧集列表为空时渲染 .episode-empty 元素（CSS 规则存在）
  test('.episode-empty CSS 规则存在 (需求 4.4)', () => {
    const block = extractBlock(cssText, '.episode-empty');
    expect(block).not.toBeNull();
  });

  // 需求 5.5：.task-progress-fill.is-downloading::after CSS 规则包含 animation
  test('.task-progress-fill.is-downloading::after 包含 animation (需求 5.5)', () => {
    const block = extractBlock(cssText, '.task-progress-fill.is-downloading::after');
    expect(block).not.toBeNull();
    expect(hasProp(block, 'animation')).toBe(true);
  });

  // 需求 6.6：.task-status CSS 规则包含 transition 属性
  test('.task-status CSS 规则包含 transition (需求 6.6)', () => {
    const block = extractBlock(cssText, '.task-status');
    expect(block).not.toBeNull();
    expect(hasProp(block, 'transition')).toBe(true);
  });

  // 需求 8.2：.btn-delete 和 .btn-cancel 使用红色系颜色
  test('.btn-delete 使用红色系颜色 (需求 8.2)', () => {
    const block = extractBlock(cssText, '.btn-delete');
    expect(block).not.toBeNull();
    const bg = getProp(block, 'background-color');
    expect(bg).not.toBeNull();
    // Should reference --color-error (red family)
    expect(bg).toContain('--color-error');
  });

  test('.btn-cancel 使用红色系颜色 (需求 8.2)', () => {
    const block = extractBlock(cssText, '.btn-cancel');
    expect(block).not.toBeNull();
    const bg = getProp(block, 'background-color');
    expect(bg).not.toBeNull();
    expect(bg).toContain('--color-error');
  });

  // 需求 8.4：.btn:disabled 包含 opacity 和 cursor: not-allowed
  test('.btn:disabled 包含 opacity 和 cursor: not-allowed (需求 8.4)', () => {
    const block = extractBlock(cssText, '.btn:disabled');
    expect(block).not.toBeNull();
    expect(hasProp(block, 'opacity')).toBe(true);
    const cursor = getProp(block, 'cursor');
    expect(cursor).toBe('not-allowed');
  });

  // 需求 8.5：.btn:active 包含 transform: scale()
  test('.btn:active 包含 transform: scale() (需求 8.5)', () => {
    // Use a direct regex search since the selector contains parentheses
    const re = /\.btn:active:not\(:disabled\)\s*\{([^}]*)\}/s;
    const m  = cssText.match(re);
    expect(m).not.toBeNull();
    const block = m[1];
    const transform = getProp(block, 'transform');
    expect(transform).not.toBeNull();
    expect(transform).toContain('scale');
  });

});

// ---------------------------------------------------------------------------
// 任务 15.3：响应式、动画与无障碍 CSS 规则测试
// ---------------------------------------------------------------------------

describe('15.3 响应式、动画与无障碍 CSS 规则', () => {

  // 需求 9.1：.task-log summary::before CSS 规则存在
  test('.task-log summary::before CSS 规则存在 (需求 9.1)', () => {
    const block = extractBlock(cssText, '.task-log summary::before');
    expect(block).not.toBeNull();
    // Should have content property (custom arrow)
    expect(hasProp(block, 'content')).toBe(true);
  });

  // 需求 10.1：.video-player 包含 border-radius 和 box-shadow
  test('.video-player 包含 border-radius 和 box-shadow (需求 10.1)', () => {
    const block = extractBlock(cssText, '.video-player');
    expect(block).not.toBeNull();
    expect(hasProp(block, 'border-radius')).toBe(true);
    expect(hasProp(block, 'box-shadow')).toBe(true);
  });

  // 需求 10.3：.video-section CSS 规则包含 animation 属性
  test('.video-section CSS 规则包含 animation (需求 10.3)', () => {
    const block = extractBlock(cssText, '.video-section');
    expect(block).not.toBeNull();
    expect(hasProp(block, 'animation')).toBe(true);
  });

  // 需求 11.1：@media (max-width: 600px) 中 .task-actions 有 flex-wrap: wrap
  test('@media (max-width: 600px) .task-actions 有 flex-wrap: wrap (需求 11.1)', () => {
    // Extract the mobile media block
    const mediaRe = /@media\s*\(max-width\s*:\s*600px\s*\)\s*\{([\s\S]*?)\n\}/;
    const mediaMatch = cssText.match(mediaRe);
    expect(mediaMatch).not.toBeNull();
    const mediaBlock = mediaMatch[1];

    // Find .task-actions block inside media query
    const taskActionsRe = /\.task-actions\s*\{([^}]*)\}/;
    const taskActionsMatch = mediaBlock.match(taskActionsRe);
    expect(taskActionsMatch).not.toBeNull();
    const taskActionsBlock = taskActionsMatch[1];

    const flexWrap = getProp(taskActionsBlock, 'flex-wrap');
    expect(flexWrap).toBe('wrap');
  });

  // 需求 11.2：@media (max-width: 600px) 中 .section padding 小于默认值
  test('@media (max-width: 600px) .section padding 小于默认值 (需求 11.2)', () => {
    // Get default .section padding
    const defaultBlock = extractBlock(cssText, '.section');
    expect(defaultBlock).not.toBeNull();
    const defaultPadding = getProp(defaultBlock, 'padding');
    expect(defaultPadding).not.toBeNull();
    const defaultPx = toPx(defaultPadding.trim().split(/\s+/)[0]);

    // Extract the mobile media block
    const mediaRe = /@media\s*\(max-width\s*:\s*600px\s*\)\s*\{([\s\S]*?)\n\}/;
    const mediaMatch = cssText.match(mediaRe);
    expect(mediaMatch).not.toBeNull();
    const mediaBlock = mediaMatch[1];

    // Find .section block inside media query
    const sectionRe = /\.section\s*\{([^}]*)\}/;
    const sectionMatch = mediaBlock.match(sectionRe);
    expect(sectionMatch).not.toBeNull();
    const mobilePadding = getProp(sectionMatch[1], 'padding');
    expect(mobilePadding).not.toBeNull();
    const mobilePx = toPx(mobilePadding.trim().split(/\s+/)[0]);

    expect(mobilePx).toBeLessThan(defaultPx);
  });

  // 需求 12.2：.task-card CSS 规则包含 animation: fadeIn
  test('.task-card CSS 规则包含 animation: fadeIn (需求 12.2)', () => {
    const block = extractBlock(cssText, '.task-card');
    expect(block).not.toBeNull();
    const animation = getProp(block, 'animation');
    expect(animation).not.toBeNull();
    expect(animation).toContain('fadeIn');
  });

  // 需求 12.4：@media (prefers-reduced-motion: reduce) 规则存在且禁用动画
  test('@media (prefers-reduced-motion: reduce) 规则存在且禁用动画 (需求 12.4)', () => {
    // Check the media query exists
    expect(cssText).toContain('prefers-reduced-motion');
    expect(cssText).toContain('prefers-reduced-motion: reduce');

    // Extract the reduced-motion media block
    const reducedMotionRe = /@media\s*\(prefers-reduced-motion\s*:\s*reduce\s*\)\s*\{([\s\S]*?)\}/;
    const reducedMotionMatch = cssText.match(reducedMotionRe);
    expect(reducedMotionMatch).not.toBeNull();
    const reducedMotionBlock = reducedMotionMatch[1];

    // Should disable animation-duration (set to near-zero)
    expect(reducedMotionBlock).toContain('animation-duration');
    // Should disable transition-duration
    expect(reducedMotionBlock).toContain('transition-duration');
    // Should set animation-iteration-count to 1
    expect(reducedMotionBlock).toContain('animation-iteration-count');
  });

});

// ---------------------------------------------------------------------------
// 任务 21.1：需求 14 相关单元测试（文件覆盖确认模态框）
// ---------------------------------------------------------------------------

describe('21.1 需求 14：文件覆盖确认模态框', () => {

  // 需求 14.2：#overwrite-modal 元素存在于 DOM
  test('#overwrite-modal 元素存在于 DOM (需求 14.2)', () => {
    expect(htmlText).toContain('id="overwrite-modal"');
  });

  // 需求 14.2：#modal-confirm-btn 包含 .btn-danger 类
  test('#modal-confirm-btn 包含 .btn-danger 类 (需求 14.2)', () => {
    const re = /id="modal-confirm-btn"[^>]*class="[^"]*btn-danger[^"]*"|class="[^"]*btn-danger[^"]*"[^>]*id="modal-confirm-btn"/;
    expect(htmlText).toMatch(re);
  });

  // 需求 14.4：#modal-cancel-btn 存在
  test('#modal-cancel-btn 存在 (需求 14.4)', () => {
    expect(htmlText).toContain('id="modal-cancel-btn"');
  });

  // 需求 14.2：.modal-overlay[hidden] CSS 规则包含 display: none
  test('.modal-overlay[hidden] CSS 规则包含 display: none (需求 14.2)', () => {
    const re = /\.modal-overlay\[hidden\]\s*\{([^}]*)\}/s;
    const m = cssText.match(re);
    expect(m).not.toBeNull();
    const block = m[1];
    const display = getProp(block, 'display');
    expect(display).toBe('none');
  });

  // 需求 14.2：.btn-danger CSS 规则使用红色系颜色
  test('.btn-danger CSS 规则使用红色系颜色 (需求 14.2)', () => {
    const block = extractBlock(cssText, '.btn-danger');
    expect(block).not.toBeNull();
    const bg = getProp(block, 'background-color');
    expect(bg).not.toBeNull();
    // Should reference --color-error (red family)
    expect(bg).toContain('--color-error');
  });

});

// ---------------------------------------------------------------------------
// 任务 21.2：需求 15 相关单元测试（任务列表 Tab 分页）
// ---------------------------------------------------------------------------

describe('21.2 需求 15：任务列表 Tab 分页', () => {

  // 需求 15.1：#tab-active 和 #tab-done 元素存在于 DOM
  test('#tab-active 元素存在于 DOM (需求 15.1)', () => {
    expect(htmlText).toContain('id="tab-active"');
  });

  test('#tab-done 元素存在于 DOM (需求 15.1)', () => {
    expect(htmlText).toContain('id="tab-done"');
  });

  // 需求 15.4：初始状态下 #tab-active 有 .is-active 类，#tab-done 无
  test('初始状态下 #tab-active 有 .is-active 类 (需求 15.4)', () => {
    const re = /id="tab-active"[^>]*class="[^"]*is-active[^"]*"|class="[^"]*is-active[^"]*"[^>]*id="tab-active"/;
    expect(htmlText).toMatch(re);
  });

  test('初始状态下 #tab-done 无 .is-active 类 (需求 15.4)', () => {
    // Extract the tab-done element tag
    const re = /<button[^>]*id="tab-done"[^>]*>/;
    const m = htmlText.match(re);
    expect(m).not.toBeNull();
    expect(m[0]).not.toContain('is-active');
  });

  // 需求 15.4：初始状态下 #tab-panel-done 有 .task-tab-panel--hidden 类
  test('初始状态下 #tab-panel-done 有 .task-tab-panel--hidden 类 (需求 15.4)', () => {
    const re = /id="tab-panel-done"[^>]*class="[^"]*task-tab-panel--hidden[^"]*"|class="[^"]*task-tab-panel--hidden[^"]*"[^>]*id="tab-panel-done"/;
    expect(htmlText).toMatch(re);
  });

  // 需求 15.8：.task-tab.is-active CSS 规则包含 border-bottom-color
  test('.task-tab.is-active CSS 规则包含 border-bottom-color (需求 15.8)', () => {
    const re = /\.task-tab\.is-active\s*\{([^}]*)\}/s;
    const m = cssText.match(re);
    expect(m).not.toBeNull();
    const block = m[1];
    expect(hasProp(block, 'border-bottom-color')).toBe(true);
  });

  // 需求 15.5：.task-tab-panel--hidden CSS 规则包含 display: none
  test('.task-tab-panel--hidden CSS 规则包含 display: none (需求 15.5)', () => {
    const re = /\.task-tab-panel--hidden\s*\{([^}]*)\}/s;
    const m = cssText.match(re);
    expect(m).not.toBeNull();
    const block = m[1];
    const display = getProp(block, 'display');
    expect(display).toBe('none');
  });

});
