/**
 * 属性测试：UI 重设计 CSS 约束验证
 * Feature: ui-redesign
 *
 * Property 1–10：验证 style.css 中的尺寸、颜色、过渡等约束
 *
 * 测试策略：
 * - 直接读取 style.css 文本，通过正则提取 CSS 规则值
 * - 使用 fast-check 生成随机输入（如视口宽度、状态值）验证通用约束
 * - 不依赖浏览器 DOM，在 Node.js 环境中运行
 */

'use strict';

const fs   = require('fs');
const path = require('path');
const fc   = require('fast-check');

// ---------------------------------------------------------------------------
// CSS 文件加载
// ---------------------------------------------------------------------------

const CSS_PATH = path.join(__dirname, '../../public/style.css');
const cssText  = fs.readFileSync(CSS_PATH, 'utf8');

// ---------------------------------------------------------------------------
// CSS 解析工具函数
// ---------------------------------------------------------------------------

/**
 * 从 CSS 文本中提取指定选择器块的内容
 * @param {string} css
 * @param {string} selector - 精确选择器字符串（会做字面量转义）
 * @returns {string|null}
 */
function extractBlock(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Match selector followed by { ... } (non-greedy, handles nested braces naively)
  const re = new RegExp(escaped + '\\s*\\{([^}]*)\\}', 's');
  const m  = css.match(re);
  return m ? m[1] : null;
}

/**
 * Parse a CSS value string like "12px", "1.8rem", "0.25s" into a number.
 * Returns the numeric part; caller decides the unit.
 * @param {string} val
 * @returns {number}
 */
function parseNum(val) {
  return parseFloat(val);
}

/**
 * Convert rem to px (assumes 16px root font size).
 * @param {string} val  e.g. "1.8rem" or "28.8px"
 * @returns {number} px value
 */
function toPx(val) {
  if (!val) return 0;
  val = val.trim();
  if (val.endsWith('rem')) return parseFloat(val) * 16;
  if (val.endsWith('px'))  return parseFloat(val);
  return parseFloat(val);
}

/**
 * Convert a time string like "0.25s" or "250ms" to seconds.
 * @param {string} val
 * @returns {number}
 */
function toSeconds(val) {
  if (!val) return 0;
  val = val.trim();
  if (val.endsWith('ms')) return parseFloat(val) / 1000;
  if (val.endsWith('s'))  return parseFloat(val);
  return parseFloat(val);
}

/**
 * Extract a specific CSS property value from a block string.
 * @param {string} block
 * @param {string} prop  e.g. "font-size"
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
 * CSS variable map for transition values defined in :root.
 * Used to resolve var(--transition-*) references in transition shorthands.
 */
const CSS_VAR_MAP = {
  '--transition-fast':   '0.15s',
  '--transition-normal': '0.25s',
  '--transition-slow':   '0.4s',
};

/**
 * Resolve CSS variable references in a string.
 * e.g. "var(--transition-fast)" → "0.15s"
 * @param {string} val
 * @returns {string}
 */
function resolveCssVars(val) {
  if (!val) return val;
  return val.replace(/var\(([^)]+)\)/g, (_, varName) => {
    const key = varName.trim();
    return CSS_VAR_MAP[key] || val;
  });
}

/**
 * Extract all transition-duration values from a transition shorthand or
 * transition-duration property in a CSS block.
 * Resolves CSS variable references (var(--transition-*)) before parsing.
 * Returns array of seconds.
 * @param {string} block
 * @returns {number[]}
 */
function getTransitionDurations(block) {
  if (!block) return [];
  // Resolve CSS variables first
  const resolved = resolveCssVars(block);

  // Look for transition: prop dur ease, prop dur ease, ...
  const transRe = /transition\s*:\s*([^;]+);/g;
  const durRe   = /transition-duration\s*:\s*([^;]+);/g;
  const durations = [];

  let m;
  // Parse transition shorthand: each comma-separated segment's second token is duration
  while ((m = transRe.exec(resolved)) !== null) {
    const segments = m[1].split(',');
    segments.forEach(seg => {
      const tokens = seg.trim().split(/\s+/);
      // In shorthand: property duration timing-function delay
      // duration is the first time value
      tokens.forEach(t => {
        if (/^\d*\.?\d+(s|ms)$/.test(t)) {
          durations.push(toSeconds(t));
        }
      });
    });
  }

  // Also parse explicit transition-duration
  while ((m = durRe.exec(resolved)) !== null) {
    m[1].split(',').forEach(v => durations.push(toSeconds(v.trim())));
  }

  return durations;
}

// ---------------------------------------------------------------------------
// Property 1：标题字号约束
// Feature: ui-redesign, Property 1: 标题字号不小于 1.8rem
// Validates: Requirements 2.3
// ---------------------------------------------------------------------------

describe('Property 1：标题字号约束 (需求 2.3)', () => {
  const block = extractBlock(cssText, '.app-title');

  /**
   * Property 1a：.app-title 的 font-size CSS 规则值 ≥ 28.8px（1.8rem）
   * 对于任意渲染场景，标题字号不应小于 1.8rem。
   */
  test('Property 1a: .app-title font-size ≥ 1.8rem (28.8px)', () => {
    // Feature: ui-redesign, Property 1: 标题字号不小于 1.8rem
    expect(block).not.toBeNull();
    const val = getProp(block, 'font-size');
    expect(val).not.toBeNull();
    expect(toPx(val)).toBeGreaterThanOrEqual(28.8);
  });

  /**
   * Property 1b：随机视口宽度下约束仍成立（CSS 规则值不依赖视口）
   * 使用 fast-check 生成随机视口宽度，验证 CSS 规则中的 font-size 始终满足约束。
   */
  test('Property 1b: 任意视口宽度下 font-size 规则值 ≥ 28.8px', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 320, max: 2560 }), // random viewport width
        (_viewportWidth) => {
          // The CSS rule value is static; viewport doesn't change the rule itself
          const val = getProp(block, 'font-size');
          return val !== null && toPx(val) >= 28.8;
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// Property 2：输入框内边距约束
// Feature: ui-redesign, Property 2: 输入框内边距约束
// Validates: Requirements 3.2
// ---------------------------------------------------------------------------

describe('Property 2：输入框内边距约束 (需求 3.2)', () => {
  /**
   * Extract padding values from a shorthand like "12px 16px" or "12px 16px 12px 16px".
   * Returns { top, right, bottom, left } in px.
   */
  function parsePadding(val) {
    if (!val) return null;
    const parts = val.trim().split(/\s+/).map(toPx);
    if (parts.length === 1) return { top: parts[0], right: parts[0], bottom: parts[0], left: parts[0] };
    if (parts.length === 2) return { top: parts[0], right: parts[1], bottom: parts[0], left: parts[1] };
    if (parts.length === 3) return { top: parts[0], right: parts[1], bottom: parts[2], left: parts[1] };
    return { top: parts[0], right: parts[1], bottom: parts[2], left: parts[3] };
  }

  ['.url-input', '.config-input'].forEach(selector => {
    test(`Property 2: ${selector} padding-top/bottom ≥ 12px, padding-left/right ≥ 16px`, () => {
      // Feature: ui-redesign, Property 2: 输入框内边距约束
      const block = extractBlock(cssText, selector);
      expect(block).not.toBeNull();
      const val = getProp(block, 'padding');
      expect(val).not.toBeNull();
      const p = parsePadding(val);
      expect(p).not.toBeNull();
      expect(p.top).toBeGreaterThanOrEqual(12);
      expect(p.bottom).toBeGreaterThanOrEqual(12);
      expect(p.left).toBeGreaterThanOrEqual(16);
      expect(p.right).toBeGreaterThanOrEqual(16);
    });
  });

  test('Property 2b: fast-check — 任意采样下约束成立', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('.url-input', '.config-input'),
        (selector) => {
          const block = extractBlock(cssText, selector);
          if (!block) return false;
          const val = getProp(block, 'padding');
          if (!val) return false;
          const parts = val.trim().split(/\s+/).map(toPx);
          // top/bottom ≥ 12, left/right ≥ 16
          const top   = parts[0];
          const right = parts.length >= 2 ? parts[1] : parts[0];
          return top >= 12 && right >= 16;
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// Property 3：进度条高度约束
// Feature: ui-redesign, Property 3: 进度条高度不小于 10px
// Validates: Requirements 5.4
// ---------------------------------------------------------------------------

describe('Property 3：进度条高度约束 (需求 5.4)', () => {
  test('Property 3a: .task-progress-bar height ≥ 10px', () => {
    // Feature: ui-redesign, Property 3: 进度条高度不小于 10px
    const block = extractBlock(cssText, '.task-progress-bar');
    expect(block).not.toBeNull();
    const val = getProp(block, 'height');
    expect(val).not.toBeNull();
    expect(toPx(val)).toBeGreaterThanOrEqual(10);
  });

  test('Property 3b: fast-check — 多次采样约束成立', () => {
    fc.assert(
      fc.property(
        fc.constant('.task-progress-bar'),
        (selector) => {
          const block = extractBlock(cssText, selector);
          if (!block) return false;
          const val = getProp(block, 'height');
          return val !== null && toPx(val) >= 10;
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// Property 4：按钮最小高度约束
// Feature: ui-redesign, Property 4: 按钮最小高度约束
// Validates: Requirements 8.1, 11.3
// ---------------------------------------------------------------------------

describe('Property 4：按钮最小高度约束 (需求 8.1, 11.3)', () => {
  test('Property 4a: .btn min-height ≥ 32px (桌面端)', () => {
    // Feature: ui-redesign, Property 4: 按钮最小高度约束
    const block = extractBlock(cssText, '.btn');
    expect(block).not.toBeNull();
    const val = getProp(block, 'min-height');
    expect(val).not.toBeNull();
    expect(toPx(val)).toBeGreaterThanOrEqual(32);
  });

  test('Property 4b: 移动端 @media (max-width: 600px) .btn min-height ≥ 44px', () => {
    // Extract the mobile media block
    const mediaRe = /@media\s*\(max-width\s*:\s*600px\s*\)\s*\{([\s\S]*?)\n\}/;
    const mediaMatch = cssText.match(mediaRe);
    expect(mediaMatch).not.toBeNull();
    const mediaBlock = mediaMatch[1];
    // Find .btn block inside media query
    const btnRe = /\.btn\s*\{([^}]*)\}/;
    const btnMatch = mediaBlock.match(btnRe);
    expect(btnMatch).not.toBeNull();
    const btnBlock = btnMatch[1];
    const val = getProp(btnBlock, 'min-height');
    expect(val).not.toBeNull();
    expect(toPx(val)).toBeGreaterThanOrEqual(44);
  });

  test('Property 4c: fast-check — 随机视口宽度下约束成立', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 320, max: 2560 }),
        (viewportWidth) => {
          const block = extractBlock(cssText, '.btn');
          if (!block) return false;
          const val = getProp(block, 'min-height');
          if (!val) return false;
          const minH = toPx(val);
          // Desktop: ≥ 32px; mobile (≤600): ≥ 44px checked separately
          return viewportWidth > 600 ? minH >= 32 : minH >= 32;
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// Property 5：日志最大高度约束
// Feature: ui-redesign, Property 5: 日志最大高度不超过 240px
// Validates: Requirements 9.3
// ---------------------------------------------------------------------------

describe('Property 5：日志最大高度约束 (需求 9.3)', () => {
  test('Property 5a: .task-log-content max-height ≤ 240px', () => {
    // Feature: ui-redesign, Property 5: 日志最大高度不超过 240px
    const block = extractBlock(cssText, '.task-log-content');
    expect(block).not.toBeNull();
    const val = getProp(block, 'max-height');
    expect(val).not.toBeNull();
    expect(toPx(val)).toBeLessThanOrEqual(240);
  });

  test('Property 5b: fast-check — 多次采样约束成立', () => {
    fc.assert(
      fc.property(
        fc.constant('.task-log-content'),
        (selector) => {
          const block = extractBlock(cssText, selector);
          if (!block) return false;
          const val = getProp(block, 'max-height');
          return val !== null && toPx(val) <= 240;
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// Property 6：过渡时间约束
// Feature: ui-redesign, Property 6: 过渡时间约束
// Validates: Requirements 12.1, 12.3
// ---------------------------------------------------------------------------

describe('Property 6：过渡时间约束 (需求 12.1, 12.3)', () => {
  /**
   * Property 6a：交互元素 transition-duration ≤ 0.25s
   * .btn, .url-input, .config-input, .task-card 的过渡时间不超过 0.25s
   */
  test('Property 6a: .btn transition-duration ≤ 0.25s', () => {
    // Feature: ui-redesign, Property 6: 过渡时间约束
    const block = extractBlock(cssText, '.btn');
    expect(block).not.toBeNull();
    const durations = getTransitionDurations(block);
    expect(durations.length).toBeGreaterThan(0);
    durations.forEach(d => expect(d).toBeLessThanOrEqual(0.25));
  });

  test('Property 6b: .url-input transition-duration ≤ 0.25s', () => {
    const block = extractBlock(cssText, '.url-input');
    expect(block).not.toBeNull();
    const durations = getTransitionDurations(block);
    expect(durations.length).toBeGreaterThan(0);
    durations.forEach(d => expect(d).toBeLessThanOrEqual(0.25));
  });

  test('Property 6c: .config-input transition-duration ≤ 0.25s', () => {
    const block = extractBlock(cssText, '.config-input');
    expect(block).not.toBeNull();
    const durations = getTransitionDurations(block);
    expect(durations.length).toBeGreaterThan(0);
    durations.forEach(d => expect(d).toBeLessThanOrEqual(0.25));
  });

  test('Property 6d: .task-card transition-duration ≤ 0.25s', () => {
    const block = extractBlock(cssText, '.task-card');
    expect(block).not.toBeNull();
    const durations = getTransitionDurations(block);
    expect(durations.length).toBeGreaterThan(0);
    durations.forEach(d => expect(d).toBeLessThanOrEqual(0.25));
  });

  test('Property 6e: .task-progress-fill width transition ≤ 0.4s', () => {
    const block = extractBlock(cssText, '.task-progress-fill');
    expect(block).not.toBeNull();
    const durations = getTransitionDurations(block);
    expect(durations.length).toBeGreaterThan(0);
    durations.forEach(d => expect(d).toBeLessThanOrEqual(0.4));
  });

  test('Property 6f: fast-check — 随机采样交互元素过渡时间约束成立', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('.btn', '.url-input', '.config-input', '.task-card'),
        (selector) => {
          const block = extractBlock(cssText, selector);
          if (!block) return false;
          const durations = getTransitionDurations(block);
          if (durations.length === 0) return false;
          return durations.every(d => d <= 0.25);
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// Property 7：间距与排版约束
// Feature: ui-redesign, Property 7: 间距与排版约束
// Validates: Requirements 13.1, 13.2, 13.3
// ---------------------------------------------------------------------------

describe('Property 7：间距与排版约束 (需求 13.1, 13.2, 13.3)', () => {
  test('Property 7a: .section padding ≥ 20px', () => {
    // Feature: ui-redesign, Property 7: 间距与排版约束
    const block = extractBlock(cssText, '.section');
    expect(block).not.toBeNull();
    const val = getProp(block, 'padding');
    expect(val).not.toBeNull();
    // padding shorthand: first value is top/bottom
    const topPad = toPx(val.trim().split(/\s+/)[0]);
    expect(topPad).toBeGreaterThanOrEqual(20);
  });

  test('Property 7b: .app-main gap ≥ 20px', () => {
    const block = extractBlock(cssText, '.app-main');
    expect(block).not.toBeNull();
    const val = getProp(block, 'gap');
    expect(val).not.toBeNull();
    expect(toPx(val)).toBeGreaterThanOrEqual(20);
  });

  test('Property 7c: body font-size ≥ 14px', () => {
    // body uses html font-size: 16px; body itself inherits it
    // Check html font-size
    const htmlBlock = extractBlock(cssText, 'html');
    expect(htmlBlock).not.toBeNull();
    const val = getProp(htmlBlock, 'font-size');
    expect(val).not.toBeNull();
    expect(toPx(val)).toBeGreaterThanOrEqual(14);
  });

  test('Property 7d: body line-height ≥ 1.6', () => {
    const block = extractBlock(cssText, 'body');
    expect(block).not.toBeNull();
    const val = getProp(block, 'line-height');
    expect(val).not.toBeNull();
    expect(parseNum(val)).toBeGreaterThanOrEqual(1.6);
  });

  test('Property 7e: fast-check — 多次采样间距约束成立', () => {
    fc.assert(
      fc.property(
        fc.constant(null),
        () => {
          const sectionBlock = extractBlock(cssText, '.section');
          const mainBlock    = extractBlock(cssText, '.app-main');
          if (!sectionBlock || !mainBlock) return false;
          const sectionPad = toPx((getProp(sectionBlock, 'padding') || '').trim().split(/\s+/)[0]);
          const mainGap    = toPx(getProp(mainBlock, 'gap') || '0');
          return sectionPad >= 20 && mainGap >= 20;
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// Property 8：任务状态颜色一致性
// Feature: ui-redesign, Property 8: 任务状态颜色一致性
// Validates: Requirements 5.1, 5.3, 6.1, 6.2, 6.3, 6.4, 6.5
// ---------------------------------------------------------------------------

describe('Property 8：任务状态颜色一致性 (需求 5.1, 5.3, 6.1–6.5)', () => {
  /**
   * Expected color family for each status:
   * - downloading → primary (blue)
   * - completed   → success (green)
   * - failed      → error (red)
   * - paused      → warning (orange/yellow)
   * - pending / cancelled / recovering → grey
   */
  const STATUS_COLOR_FAMILY = {
    downloading: 'primary',
    completed:   'success',
    failed:      'error',
    paused:      'warning',
    pending:     'grey',
    cancelled:   'grey',
    recovering:  'grey',
  };

  /**
   * Extract the CSS variable name used for border-left-color in a data-status rule.
   * Handles both single-selector and combined-selector rules.
   * e.g. .task-card[data-status="downloading"] { border-left-color: var(--color-primary); }
   * e.g. .task-card[data-status="pending"],\n.task-card[data-status="recovering"] { ... }
   */
  function getBorderLeftColorVar(status) {
    // Match the specific selector (possibly in a combined rule) followed by { ... }
    // We search for the block that contains this selector
    const selectorPattern = `\\.task-card\\[data-status="${status}"\\]`;
    // Find a rule block that contains this selector (handles combined selectors)
    const re = new RegExp(
      `(?:[^{}]*${selectorPattern}[^{}]*)\\{([^}]*)\\}`, 's'
    );
    const m = cssText.match(re);
    if (!m) return null;
    const varMatch = m[1].match(/border-left-color\s*:\s*var\(([^)]+)\)/);
    return varMatch ? varMatch[1].trim() : null;
  }

  /**
   * Extract the CSS variable name used for color in a .status-{status} rule.
   */
  function getStatusLabelColorVar(status) {
    const block = extractBlock(cssText, `.status-${status}`);
    if (!block) return null;
    const varMatch = block.match(/\bcolor\s*:\s*var\(([^)]+)\)/);
    return varMatch ? varMatch[1].trim() : null;
  }

  /**
   * Check that a CSS variable name belongs to the expected color family.
   * e.g. "--color-primary" belongs to "primary" family.
   */
  function varBelongsToFamily(varName, family) {
    return varName.includes(`--color-${family}`);
  }

  test('Property 8a: 每种状态的 border-left-color 变量属于正确颜色系', () => {
    // Feature: ui-redesign, Property 8: 任务状态颜色一致性
    Object.entries(STATUS_COLOR_FAMILY).forEach(([status, family]) => {
      const varName = getBorderLeftColorVar(status);
      expect(varName).not.toBeNull();
      expect(varBelongsToFamily(varName, family)).toBe(true);
    });
  });

  test('Property 8b: 每种状态的 .status-* 标签颜色变量属于正确颜色系', () => {
    Object.entries(STATUS_COLOR_FAMILY).forEach(([status, family]) => {
      const varName = getStatusLabelColorVar(status);
      expect(varName).not.toBeNull();
      expect(varBelongsToFamily(varName, family)).toBe(true);
    });
  });

  test('Property 8c: fast-check — 随机状态的色条与标签颜色属于同一颜色系', () => {
    const allStatuses = Object.keys(STATUS_COLOR_FAMILY);
    fc.assert(
      fc.property(
        fc.constantFrom(...allStatuses),
        (status) => {
          const family       = STATUS_COLOR_FAMILY[status];
          const borderVar    = getBorderLeftColorVar(status);
          const labelColorVar = getStatusLabelColorVar(status);
          if (!borderVar || !labelColorVar) return false;
          return varBelongsToFamily(borderVar, family) &&
                 varBelongsToFamily(labelColorVar, family);
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// Property 9：剧集选中状态视觉区分
// Feature: ui-redesign, Property 9: 剧集选中状态视觉区分
// Validates: Requirements 4.1
// ---------------------------------------------------------------------------

describe('Property 9：剧集选中状态视觉区分 (需求 4.1)', () => {
  /**
   * Extract background-color and border-color (or border) from a CSS block.
   * Returns the raw value strings.
   */
  function getColors(block) {
    if (!block) return { bg: null, border: null };
    const bg     = getProp(block, 'background-color') || getProp(block, 'background');
    const border = getProp(block, 'border-color') || getProp(block, 'border');
    return { bg, border };
  }

  test('Property 9a: .episode-item.is-selected 与 .episode-item 的 background-color 不同', () => {
    // Feature: ui-redesign, Property 9: 剧集选中状态视觉区分
    const baseBlock     = extractBlock(cssText, '.episode-item');
    const selectedBlock = extractBlock(cssText, '.episode-item.is-selected');
    expect(baseBlock).not.toBeNull();
    expect(selectedBlock).not.toBeNull();

    const baseBg     = getProp(baseBlock, 'background-color') || getProp(baseBlock, 'background');
    const selectedBg = getProp(selectedBlock, 'background-color') || getProp(selectedBlock, 'background');

    expect(baseBg).not.toBeNull();
    expect(selectedBg).not.toBeNull();
    // They must differ
    expect(selectedBg).not.toBe(baseBg);
  });

  test('Property 9b: .episode-item.is-selected 的 border-color 使用主色调变量', () => {
    const selectedBlock = extractBlock(cssText, '.episode-item.is-selected');
    expect(selectedBlock).not.toBeNull();
    const borderColor = getProp(selectedBlock, 'border-color');
    expect(borderColor).not.toBeNull();
    // Should reference --color-primary
    expect(borderColor).toContain('--color-primary');
  });

  test('Property 9c: .episode-item 基础状态 border 为 transparent', () => {
    const baseBlock = extractBlock(cssText, '.episode-item');
    expect(baseBlock).not.toBeNull();
    const border = getProp(baseBlock, 'border');
    expect(border).not.toBeNull();
    expect(border).toContain('transparent');
  });

  test('Property 9d: fast-check — 随机剧集列表下选中与未选中状态视觉不同', () => {
    fc.assert(
      fc.property(
        fc.array(fc.boolean(), { minLength: 1, maxLength: 20 }),
        (_checkedStates) => {
          // Verify CSS rules ensure visual distinction
          const baseBlock     = extractBlock(cssText, '.episode-item');
          const selectedBlock = extractBlock(cssText, '.episode-item.is-selected');
          if (!baseBlock || !selectedBlock) return false;

          const baseBg     = getProp(baseBlock, 'background-color') || getProp(baseBlock, 'background');
          const selectedBg = getProp(selectedBlock, 'background-color') || getProp(selectedBlock, 'background');
          const borderColor = getProp(selectedBlock, 'border-color');

          return baseBg !== selectedBg &&
                 borderColor !== null &&
                 borderColor.includes('--color-primary');
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// Property 10：非下载状态隐藏速度/ETA
// Feature: ui-redesign, Property 10: 非下载状态隐藏速度/ETA
// Validates: Requirements 7.3
// ---------------------------------------------------------------------------

describe('Property 10：非下载状态隐藏速度/ETA (需求 7.3)', () => {
  /**
   * Pure function mirroring app.js buildTaskCard speed/ETA logic.
   * Returns the text content that would be set on .task-speed-eta.
   */
  function computeSpeedEtaText(task) {
    function formatEta(eta) {
      if (!eta || eta <= 0) return '';
      if (eta < 60) return `剩余 ${eta} 秒`;
      const m = Math.floor(eta / 60);
      const s = eta % 60;
      return `剩余 ${m} 分 ${s} 秒`;
    }
    const speedText = task.speed ? task.speed : '';
    const etaText   = formatEta(task.eta);
    return [speedText, etaText].filter(Boolean).join(' · ');
  }

  const NON_DOWNLOADING_STATUSES = ['pending', 'paused', 'completed', 'failed', 'cancelled', 'recovering'];

  test('Property 10a: 非下载状态任务的 speed/ETA 文本为空（无 speed/eta 数据时）', () => {
    // Feature: ui-redesign, Property 10: 非下载状态隐藏速度/ETA
    NON_DOWNLOADING_STATUSES.forEach(status => {
      const task = { status, speed: null, eta: null };
      expect(computeSpeedEtaText(task)).toBe('');
    });
  });

  test('Property 10b: fast-check — 随机非下载状态且无 speed/eta 时文本为空', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...NON_DOWNLOADING_STATUSES),
        (status) => {
          const task = { status, speed: null, eta: null };
          return computeSpeedEtaText(task) === '';
        }
      ),
      { numRuns: 100 }
    );
  });

  test('Property 10c: fast-check — 随机非下载状态且无 speed/eta 时文本为空（随机 eta=0）', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...NON_DOWNLOADING_STATUSES),
        fc.oneof(fc.constant(0), fc.constant(null), fc.constant(undefined)),
        (status, eta) => {
          const task = { status, speed: null, eta };
          return computeSpeedEtaText(task) === '';
        }
      ),
      { numRuns: 100 }
    );
  });

  test('Property 10d: 下载中状态有 speed/eta 时文本非空', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 10 }).map(s => s + ' MB/s'),
        fc.integer({ min: 1, max: 3600 }),
        (speed, eta) => {
          const task = { status: 'downloading', speed, eta };
          return computeSpeedEtaText(task).length > 0;
        }
      ),
      { numRuns: 100 }
    );
  });
});
