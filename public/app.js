/**
 * M3U8 Web 下载器 - 前端主逻辑
 * 负责：URL 解析、剧集选择、任务管理、WebSocket 实时进度、视频播放
 */

'use strict';

// ─── 状态管理 ─────────────────────────────────────────────────────────────────

/** 当前解析出的剧集列表 @type {{ name: string, url: string }[]} */
let episodes = [];

/** WebSocket 实例 @type {WebSocket|null} */
let ws = null;

/** WebSocket 重连计时器 @type {number|null} */
let wsReconnectTimer = null;

/** 当前重连次数 */
let wsReconnectCount = 0;

/** 最大重连次数 */
const WS_MAX_RECONNECT = 10;

/** 重连间隔（毫秒） */
const WS_RECONNECT_INTERVAL = 5000;

/** 活跃状态集合（显示在"下载中" Tab） */
const ACTIVE_STATUSES = new Set(['pending', 'downloading', 'paused', 'recovering']);

/** 已完成状态集合（显示在"已完成" Tab） */
const DONE_STATUSES = new Set(['completed', 'failed', 'cancelled']);

/** 任务日志轮询计时器 Map（taskId → timerId） @type {Map<string, number>} */
const logPollingTimers = new Map();

// ─── 任务分组状态 ──────────────────────────────────────────────────────────────

/** 全量任务数据源：taskId → task 对象（含最新 progress/speed/eta/status） @type {Map<string, object>} */
const taskMap = new Map();

/** 当前打开详情弹窗的片名，null 表示弹窗未打开 @type {string|null} */
let openGroupTitle = null;

// ─── 分组纯函数 ────────────────────────────────────────────────────────────────

/**
 * 将任务数组按 groupId 字段分组（同一批次提交的任务共享同一 groupId）
 * 无 groupId 的旧任务按 title 分组（向后兼容）
 * @param {object[]} tasks - 任务数组
 * @returns {Map<string, object[]>} key 为 groupId（或 title），value 为该分组的任务数组
 */
function groupTasksBy(tasks) {
  const map = new Map();
  for (const task of tasks) {
    // 优先使用 groupId 作为分组 key，无 groupId 时降级使用 title
    const key = task.groupId || task.title || '';
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(task);
  }
  return map;
}

/**
 * 从一组任务派生聚合统计数据
 * @param {object[]} tasks - 同一分组内的任务数组
 * @returns {{
 *   total: number,
 *   doneCount: number,
 *   avgProgress: number,
 *   combinedSpeed: string,
 *   isActive: boolean
 * }}
 */
function deriveGroupStats(tasks) {
  if (!tasks || tasks.length === 0) {
    return { total: 0, doneCount: 0, avgProgress: 0, combinedSpeed: '', isActive: false };
  }
  let doneCount = 0;
  let progressSum = 0;
  let isActive = false;
  const speeds = [];

  for (const t of tasks) {
    // 统计已完成数量（completed/failed/cancelled 均视为"结束"）
    if (DONE_STATUSES.has(t.status)) doneCount++;
    // 含活跃状态则整组视为活跃
    if (ACTIVE_STATUSES.has(t.status)) isActive = true;
    progressSum += (t.progress || 0);
    // 汇总所有下载中任务的速度
    if (t.status === 'downloading' && t.speed) speeds.push(t.speed);
  }

  const avgProgress = Math.min(100, Math.max(0, Math.round(progressSum / tasks.length)));
  const combinedSpeed = speeds.join(' + ');

  return { total: tasks.length, doneCount, avgProgress, combinedSpeed, isActive };
}

// ─── DOM 元素引用 ─────────────────────────────────────────────────────────────

const urlInput          = document.getElementById('url-input');
const parseBtn          = document.getElementById('parse-btn');
const parseLoading      = document.getElementById('parse-loading');
const parseStatus       = document.getElementById('parse-status');
const parseTitle        = document.getElementById('parse-title');
const selectAllCheckbox = document.getElementById('select-all');
const selectedCount     = document.getElementById('selected-count');
const episodeList       = document.getElementById('episode-list');
const submitBtn         = document.getElementById('submit-btn');
const taskListActive    = document.getElementById('task-list-active');
const taskListDone      = document.getElementById('task-list-done');
const downloadDirInput  = document.getElementById('download-dir-input');
const concurrentInput   = document.getElementById('concurrent-input');
const saveConfigBtn     = document.getElementById('save-config-btn');
const configStatus      = document.getElementById('config-status');
const videoContainer    = document.getElementById('video-player-container');
const videoPlayer       = document.getElementById('video-player');
const closePlayerBtn    = document.getElementById('close-player-btn');

// ─── 工具函数 ─────────────────────────────────────────────────────────────────

/**
 * 根据协议自动构造 API 基础 URL（支持 HTTP 和 HTTPS）
 * @returns {string}
 */
function getApiBase() {
  return `${location.protocol}//${location.host}/api`;
}

/**
 * 根据协议自动构造 WebSocket URL
 * @returns {string}
 */
function getWsUrl() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/ws`;
}

/**
 * 发起 fetch 请求，统一处理 JSON 解析
 * @param {string} url
 * @param {RequestInit} [options]
 * @returns {Promise<any>}
 */
async function apiFetch(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...options.headers },
    ...options,
  });
  return res.json();
}

/**
 * 任务状态映射为中文标签
 * @param {string} status
 * @returns {string}
 */
function statusLabel(status) {
  const map = {
    pending:     '等待中',
    downloading: '下载中',
    paused:      '已暂停',
    completed:   '已完成',
    failed:      '失败',
    cancelled:   '已取消',
    recovering:  '恢复中',
  };
  return map[status] || status;
}

/**
 * 格式化剩余时间（秒 → 可读字符串）
 * @param {number} eta
 * @returns {string}
 */
function formatEta(eta) {
  if (!eta || eta <= 0) return '';
  if (eta < 60) return `剩余 ${eta} 秒`;
  const m = Math.floor(eta / 60);
  const s = eta % 60;
  return `剩余 ${m} 分 ${s} 秒`;
}

// ─── 任务集合详情弹窗 ─────────────────────────────────────────────────────────

/**
 * 构建单个任务条目（Task_Item）DOM 元素
 * @param {object} task - 任务对象
 * @returns {HTMLElement}
 */
function buildTaskItem(task) {
  const li = document.createElement('li');
  li.className = 'task-item';
  li.dataset.taskId = task.id;

  // 复选框
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.className = 'task-item-checkbox';

  // 内容区
  const body = document.createElement('div');
  body.className = 'task-item-body';

  // 剧集名称
  const nameEl = document.createElement('span');
  nameEl.className = 'task-item-name';
  nameEl.textContent = task.episodeName || task.episode_name || '';

  // 状态标签
  const statusEl = document.createElement('span');
  statusEl.className = `task-status status-${task.status}`;
  statusEl.textContent = statusLabel(task.status);

  // 进度条
  const progressWrapper = document.createElement('div');
  progressWrapper.className = 'task-progress-wrapper';

  const bar = document.createElement('div');
  bar.className = 'task-progress-bar';
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-valuenow', task.progress || 0);
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', '100');

  const fill = document.createElement('div');
  fill.className = 'task-progress-fill' + (task.status === 'downloading' ? ' is-downloading' : '');
  fill.style.width = `${task.progress || 0}%`;
  bar.appendChild(fill);

  const pct = document.createElement('span');
  pct.className = 'task-progress-pct';
  pct.textContent = `${Math.round(task.progress || 0)}%`;

  progressWrapper.appendChild(bar);
  progressWrapper.appendChild(pct);

  // 速度/ETA（仅下载中时显示）
  const speedEta = document.createElement('p');
  speedEta.className = 'task-speed-eta';
  if (task.status === 'downloading') {
    const speedText = task.speed || '';
    const etaText   = formatEta(task.eta);
    speedEta.textContent = [speedText, etaText].filter(Boolean).join(' · ');
  }

  // 错误信息（仅失败时显示）
  const errorEl = document.createElement('p');
  errorEl.className = 'task-item-error';
  if (task.status === 'failed' && (task.errorMessage || task.error_message)) {
    errorEl.textContent = task.errorMessage || task.error_message;
  }

  body.appendChild(nameEl);
  body.appendChild(statusEl);
  body.appendChild(progressWrapper);
  body.appendChild(speedEta);
  body.appendChild(errorEl);

  li.appendChild(cb);
  li.appendChild(body);

  return li;
}

/**
 * 更新弹窗工具栏状态：已选数量、全选复选框、批量删除按钮
 */
function updateModalToolbar() {
  const list = document.getElementById('task-group-modal-list');
  const selectAllCb = document.getElementById('modal-group-select-all');
  const countEl = document.getElementById('modal-group-selected-count');
  const deleteBtn = document.getElementById('modal-group-batch-delete');
  if (!list || !selectAllCb || !countEl || !deleteBtn) return;

  const allCbs = list.querySelectorAll('.task-item-checkbox');
  const checkedCbs = list.querySelectorAll('.task-item-checkbox:checked');
  const total = allCbs.length;
  const checked = checkedCbs.length;

  // 更新已选数量文字
  countEl.textContent = `已选 ${checked} 项`;

  // 更新全选复选框状态
  if (checked === 0) {
    selectAllCb.checked = false;
    selectAllCb.indeterminate = false;
  } else if (checked === total) {
    selectAllCb.checked = true;
    selectAllCb.indeterminate = false;
  } else {
    selectAllCb.checked = false;
    selectAllCb.indeterminate = true;
  }

  // 批量删除按钮：有选中时启用
  deleteBtn.disabled = checked === 0;
}

/**
 * 打开任务集合详情弹窗
 * @param {string} title - 片名（空字符串表示无片名）
 */
function openGroupModal(title) {
  const modal = document.getElementById('task-group-modal');
  const titleEl = document.getElementById('task-group-modal-title');
  const list = document.getElementById('task-group-modal-list');
  if (!modal || !titleEl || !list) return;

  openGroupTitle = title;

  // 设置弹窗标题（取该分组第一个任务的 title 显示）
  const groupTasks = Array.from(taskMap.values()).filter(t => (t.groupId || t.title || '') === title);
  const displayTitle = (groupTasks[0] && groupTasks[0].title) ? groupTasks[0].title : (title || '未命名');
  titleEl.textContent = displayTitle || '未命名';

  // 渲染任务条目列表
  list.innerHTML = '';
  const tasks = groupTasks
    .sort((a, b) => (a.episodeName || '').localeCompare(b.episodeName || '', 'zh'));

  for (const task of tasks) {
    list.appendChild(buildTaskItem(task));
  }

  // 重置工具栏
  updateModalToolbar();

  // 锁定页面滚动，防止背景滚动
  document.body.style.overflow = 'hidden';

  // 显示弹窗
  modal.removeAttribute('hidden');
}

/**
 * 关闭任务集合详情弹窗
 */
function closeGroupModal() {
  const modal = document.getElementById('task-group-modal');
  const list = document.getElementById('task-group-modal-list');
  if (modal) modal.setAttribute('hidden', '');
  if (list) list.innerHTML = '';
  openGroupTitle = null;
  // 恢复页面滚动
  document.body.style.overflow = '';
}

/**
 * 弹窗打开时局部更新单个任务条目的进度和状态
 * @param {string} taskId
 * @param {object} data - 更新数据（progress/speed/eta/status 等）
 */
function updateModalTaskItem(taskId, data) {
  const list = document.getElementById('task-group-modal-list');
  if (!list) return;
  const li = list.querySelector(`.task-item[data-task-id="${taskId}"]`);
  if (!li) return;

  // 更新进度条
  if (data.progress !== undefined) {
    const fill = li.querySelector('.task-progress-fill');
    const bar  = li.querySelector('.task-progress-bar');
    const pct  = li.querySelector('.task-progress-pct');
    if (fill) fill.style.width = `${data.progress}%`;
    if (bar)  bar.setAttribute('aria-valuenow', Math.round(data.progress));
    if (pct)  pct.textContent = `${Math.round(data.progress)}%`;
  }

  // 更新速度/ETA
  if (data.speed !== undefined || data.eta !== undefined) {
    const speedEta = li.querySelector('.task-speed-eta');
    if (speedEta) {
      const task = taskMap.get(taskId);
      const spd = data.speed !== undefined ? data.speed : (task && task.speed || '');
      const eta = data.eta !== undefined ? data.eta : (task && task.eta || 0);
      speedEta.textContent = [spd, formatEta(eta)].filter(Boolean).join(' · ');
    }
  }

  // 更新状态标签
  if (data.status) {
    const statusEl = li.querySelector('.task-status');
    if (statusEl) {
      statusEl.className = `task-status status-${data.status}`;
      statusEl.textContent = statusLabel(data.status);
    }
    // 更新进度条颜色
    const fill = li.querySelector('.task-progress-fill');
    if (fill) {
      fill.classList.remove('progress-completed', 'progress-failed', 'progress-paused', 'is-downloading');
      if (data.status === 'completed') { fill.classList.add('progress-completed'); fill.style.width = '100%'; }
      else if (data.status === 'failed')  fill.classList.add('progress-failed');
      else if (data.status === 'paused')  fill.classList.add('progress-paused');
      else if (data.status === 'downloading') fill.classList.add('is-downloading');
    }
    // 非下载中时清空速度/ETA
    if (data.status !== 'downloading') {
      const speedEta = li.querySelector('.task-speed-eta');
      if (speedEta) speedEta.textContent = '';
    }
    // 失败时同步错误信息到 Task_Item
    const errorEl = li.querySelector('.task-item-error');
    if (errorEl) {
      const task = taskMap.get(taskId);
      const errMsg = (data.error_message) || (task && (task.error_message || task.errorMessage)) || '';
      errorEl.textContent = data.status === 'failed' ? errMsg : '';
    }
  }
}

/**
 * 弹窗内批量删除：弹出确认框，用户确认后逐个删除选中任务
 * @param {string[]} taskIds - 待删除的任务 ID 数组
 */
function _confirmGroupBatchDelete(taskIds) {
  // 复用现有的删除确认弹窗
  const modal = document.getElementById('delete-confirm-modal');
  if (!modal) return;

  // 显示确认弹窗
  modal.removeAttribute('hidden');

  // 仅删除记录（不删文件）
  const keepFileBtn = document.getElementById('delete-keep-file-btn');
  // 同时删除文件
  const withFileBtn = document.getElementById('delete-with-file-btn');
  // 取消
  const cancelBtn = document.getElementById('delete-cancel-btn');

  // 清除旧监听器（克隆替换）
  const newKeep = keepFileBtn.cloneNode(true);
  const newWith = withFileBtn.cloneNode(true);
  const newCancel = cancelBtn.cloneNode(true);
  keepFileBtn.replaceWith(newKeep);
  withFileBtn.replaceWith(newWith);
  cancelBtn.replaceWith(newCancel);

  // 取消
  newCancel.addEventListener('click', () => {
    modal.setAttribute('hidden', '');
  });

  // 仅删除记录
  newKeep.addEventListener('click', async () => {
    modal.setAttribute('hidden', '');
    await _executeGroupBatchDelete(taskIds, false);
  });

  // 同时删除文件
  newWith.addEventListener('click', async () => {
    modal.setAttribute('hidden', '');
    await _executeGroupBatchDelete(taskIds, true);
  });
}

/**
 * 执行批量删除操作
 * @param {string[]} taskIds - 待删除的任务 ID 数组
 * @param {boolean} deleteFile - 是否同时删除视频文件
 */
async function _executeGroupBatchDelete(taskIds, deleteFile) {
  // 逐个删除，单个失败不中断
  for (const taskId of taskIds) {
    try {
      await apiFetch(`${getApiBase()}/tasks/${taskId}?deleteFile=${deleteFile}`, { method: 'DELETE' });
      // 从 taskMap 移除
      taskMap.delete(taskId);
    } catch {
      // 删除失败静默处理，该任务保留在列表中
    }
  }

  // 刷新卡片列表
  renderGroupCards();

  // 若弹窗仍打开，检查当前分组是否还有任务
  if (openGroupTitle !== null) {
    const remaining = Array.from(taskMap.values()).filter(t => (t.groupId || t.title || '') === openGroupTitle);
    if (remaining.length === 0) {
      // 分组已空，关闭弹窗
      closeGroupModal();
    } else {
      // 重新渲染弹窗列表
      openGroupModal(openGroupTitle);
    }
  }
}

// ─── 配置区域 ─────────────────────────────────────────────────────────────────

/**
 * 页面加载时从后端读取当前配置，填充设置弹窗输入框
 */
async function loadConfig() {
  try {
    const data = await apiFetch(`${getApiBase()}/config`);
    if (data.success && data.config) {
      const c = data.config;
      if (c.downloadDir) downloadDirInput.value = c.downloadDir;
      if (c.maxConcurrent) concurrentInput.value = c.maxConcurrent;
      const retriesEl = document.getElementById('parser-retries-input');
      const delayEl   = document.getElementById('parser-retry-delay-input');
      const timeoutEl = document.getElementById('parser-timeout-input');
      if (retriesEl && c.parserMaxRetries) retriesEl.value = c.parserMaxRetries;
      if (delayEl   && c.parserRetryDelay) delayEl.value   = c.parserRetryDelay;
      if (timeoutEl && c.parserTimeout)    timeoutEl.value  = Math.round(c.parserTimeout / 1000);
    }
  } catch {
    // 配置加载失败不阻断主流程
  }
}

/**
 * 保存配置到后端
 */
async function saveConfig() {
  const downloadDir    = downloadDirInput.value.trim();
  const maxConcurrent  = parseInt(concurrentInput.value, 10);
  const retriesEl      = document.getElementById('parser-retries-input');
  const delayEl        = document.getElementById('parser-retry-delay-input');
  const timeoutEl      = document.getElementById('parser-timeout-input');
  const parserMaxRetries  = retriesEl  ? parseInt(retriesEl.value, 10)  : undefined;
  const parserRetryDelay  = delayEl    ? parseInt(delayEl.value, 10)    : undefined;
  const parserTimeoutSec  = timeoutEl  ? parseInt(timeoutEl.value, 10)  : undefined;

  if (!downloadDir) {
    showConfigStatus('下载路径不能为空', 'error');
    return;
  }
  if (!maxConcurrent || maxConcurrent < 1 || maxConcurrent > 10) {
    showConfigStatus('同时下载数量须在 1–10 之间', 'error');
    return;
  }

  saveConfigBtn.disabled = true;
  showConfigStatus('', '');

  try {
    const body = { downloadDir, maxConcurrent };
    if (!isNaN(parserMaxRetries))  body.parserMaxRetries  = parserMaxRetries;
    if (!isNaN(parserRetryDelay))  body.parserRetryDelay  = parserRetryDelay;
    if (!isNaN(parserTimeoutSec))  body.parserTimeout     = parserTimeoutSec * 1000;

    const data = await apiFetch(`${getApiBase()}/config`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });

    if (data.success) {
      showConfigStatus('配置已保存', 'success');
    } else {
      showConfigStatus(data.error || '保存失败', 'error');
    }
  } catch {
    showConfigStatus('网络错误，保存失败', 'error');
  } finally {
    saveConfigBtn.disabled = false;
  }
}

/** 配置提示自动消失计时器 @type {number|null} */
let configStatusTimer = null;

/**
 * 显示配置操作结果提示，成功提示 3 秒后自动消失，错误提示 5 秒后自动消失
 * @param {string} msg
 * @param {'success'|'error'|''} type
 */
function showConfigStatus(msg, type) {
  // 清除上一次的自动消失计时器
  if (configStatusTimer) {
    clearTimeout(configStatusTimer);
    configStatusTimer = null;
  }

  configStatus.textContent = msg;
  configStatus.className = `config-status${type ? ' ' + type : ''}`;

  // 有内容时设置自动消失：成功 3 秒，错误 5 秒
  if (msg && type) {
    const delay = type === 'success' ? 3000 : 5000;
    configStatusTimer = setTimeout(() => {
      configStatus.textContent = '';
      configStatus.className = 'config-status';
      configStatusTimer = null;
    }, delay);
  }
}

// ─── URL 解析区域 ─────────────────────────────────────────────────────────────

/**
 * 触发页面解析：请求后端 /api/parse，渲染剧集列表
 */
async function parsePage() {
  const url = urlInput.value.trim();
  if (!url) {
    showParseStatus('请输入目标 URL', 'error');
    return;
  }

  // 显示加载状态
  parseBtn.disabled = true;
  parseLoading.hidden = false;
  showParseStatus('', '');
  clearEpisodeList();

  try {
    const data = await apiFetch(`${getApiBase()}/parse`, {
      method: 'POST',
      body: JSON.stringify({ url }),
    });

    if (data.success) {
      episodes = data.data.episodes || [];
      const title = data.data.title || '';

      // 显示片名
      if (title) {
        parseTitle.textContent = title;
        parseTitle.hidden = false;
      } else {
        parseTitle.hidden = true;
      }

      if (episodes.length === 0) {
        showParseStatus(data.message || '未找到任何剧集，请检查 URL 是否正确', 'error');
      } else {
        showParseStatus(`解析成功，共找到 ${episodes.length} 集`, 'success');
        renderEpisodeList(episodes);
      }
    } else {
      showParseStatus(data.error || '解析失败', 'error');
    }
  } catch {
    showParseStatus('网络错误，解析失败', 'error');
  } finally {
    parseBtn.disabled = false;
    parseLoading.hidden = true;
  }
}

/**
 * 显示解析状态提示
 * @param {string} msg
 * @param {'success'|'error'|''} type
 */
function showParseStatus(msg, type) {
  parseStatus.textContent = msg;
  parseStatus.className = `parse-status${type ? ' ' + type : ''}`;
}

// ─── 剧集列表渲染与选择 ───────────────────────────────────────────────────────

/**
 * 渲染剧集列表到 DOM
 * @param {{ name: string, url: string }[]} list
 */
function renderEpisodeList(list) {
  episodeList.innerHTML = '';
  list.forEach((ep) => {
    const li = document.createElement('li');
    li.className = 'episode-item';

    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'episode-checkbox';
    checkbox.dataset.url = ep.url;
    checkbox.dataset.name = ep.name;
    // 监听单个复选框变化，更新计数和全选状态
    checkbox.addEventListener('change', () => {
      li.classList.toggle('is-selected', checkbox.checked);
      onEpisodeCheckChange();
    });

    label.appendChild(checkbox);
    label.appendChild(document.createTextNode(ep.name));
    li.appendChild(label);
    episodeList.appendChild(li);
  });

  updateSelectedCount();
}

/**
 * 清空剧集列表
 */
function clearEpisodeList() {
  episodes = [];
  episodeList.innerHTML = '<li class="episode-empty"><span class="episode-empty-icon">📭</span><span>暂无剧集，请先解析 URL</span></li>';
  parseTitle.hidden = true;
  selectAllCheckbox.checked = false;
  selectAllCheckbox.indeterminate = false;
  updateSelectedCount();
}

/**
 * 单个剧集复选框变化时更新全选状态和计数
 */
function onEpisodeCheckChange() {
  const all = getEpisodeCheckboxes();
  const checked = all.filter((cb) => cb.checked);

  if (checked.length === 0) {
    selectAllCheckbox.checked = false;
    selectAllCheckbox.indeterminate = false;
  } else if (checked.length === all.length) {
    selectAllCheckbox.checked = true;
    selectAllCheckbox.indeterminate = false;
  } else {
    selectAllCheckbox.checked = false;
    selectAllCheckbox.indeterminate = true;
  }

  updateSelectedCount();
}

/**
 * 全选/取消全选
 */
function onSelectAllChange() {
  const checked = selectAllCheckbox.checked;
  getEpisodeCheckboxes().forEach((cb) => {
    cb.checked = checked;
    cb.closest('li')?.classList.toggle('is-selected', checked);
  });
  selectAllCheckbox.indeterminate = false;
  updateSelectedCount();
}

/**
 * 更新已选剧集数量显示，并控制提交按钮状态
 */
function updateSelectedCount() {
  const count = getEpisodeCheckboxes().filter((cb) => cb.checked).length;
  selectedCount.textContent = `已选 ${count} 集`;
  submitBtn.disabled = count === 0;
}

/**
 * 获取所有剧集复选框元素
 * @returns {HTMLInputElement[]}
 */
function getEpisodeCheckboxes() {
  return Array.from(episodeList.querySelectorAll('.episode-checkbox'));
}

// ─── 提交下载任务 ─────────────────────────────────────────────────────────────

/**
 * 根据片名和剧集名生成文件名，与后端 _buildOutputPath 逻辑对齐
 * @param {string} title - 片名（可为空）
 * @param {string} episodeName - 剧集名
 * @returns {string}
 */
function buildFilename(title, episodeName) {
  if (title) {
    return `${title}_${episodeName}.mp4`;
  }
  return `${episodeName}.mp4`;
}

/**
 * 显示文件覆盖确认模态框
 * @param {string[]} existingFiles - 已存在的文件名列表
 * @returns {Promise<boolean>} resolve(true) = 覆盖并继续，resolve(false) = 取消
 */
function showOverwriteModal(existingFiles) {
  const modal = document.getElementById('overwrite-modal');
  const fileList = document.getElementById('modal-file-list');
  const confirmBtn = document.getElementById('modal-confirm-btn');
  const cancelBtn = document.getElementById('modal-cancel-btn');

  // 清空并填充文件列表
  fileList.innerHTML = '';
  existingFiles.forEach((filename) => {
    const li = document.createElement('li');
    li.textContent = filename;
    fileList.appendChild(li);
  });

  // 显示模态框
  modal.removeAttribute('hidden');

  return new Promise((resolve) => {
    function onConfirm() {
      cleanup();
      resolve(true);
    }
    function onCancel() {
      cleanup();
      resolve(false);
    }
    function cleanup() {
      confirmBtn.removeEventListener('click', onConfirm);
      cancelBtn.removeEventListener('click', onCancel);
    }

    confirmBtn.addEventListener('click', onConfirm);
    cancelBtn.addEventListener('click', onCancel);
  });
}

/**
 * 隐藏文件覆盖确认模态框
 */
function hideOverwriteModal() {
  const modal = document.getElementById('overwrite-modal');
  modal.setAttribute('hidden', '');
}

/**
 * 将已选剧集提交为下载任务
 */
async function submitDownload() {
  const selected = getEpisodeCheckboxes()
    .filter((cb) => cb.checked)
    .map((cb) => ({ name: cb.dataset.name, url: cb.dataset.url }));

  if (selected.length === 0) return;

  // 获取片名（从解析结果标题）
  const title = parseTitle.hidden ? '' : parseTitle.textContent;

  // 生成本次提交的批次 ID，同一批次的任务共享同一 groupId
  const groupId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  submitBtn.disabled = true;

  // ── 文件存在检测 ──────────────────────────────────────────────────────────
  try {
    const filenames = selected.map((ep) => buildFilename(title, ep.name));
    const checkData = await apiFetch(`${getApiBase()}/check-file-exists`, {
      method: 'POST',
      body: JSON.stringify({ filenames }),
    });

    if (checkData.success && checkData.existingFiles && checkData.existingFiles.length > 0) {
      const confirmed = await showOverwriteModal(checkData.existingFiles);
      hideOverwriteModal();
      if (!confirmed) {
        // 用户取消，恢复按钮状态
        submitBtn.disabled = false;
        return;
      }
      // 用户确认覆盖，继续提交
    }
    // existingFiles.length === 0 时直接继续提交
  } catch {
    // 请求失败时降级处理：显示警告并继续提交
    console.warn('文件存在检测失败，将直接提交下载任务');
    showParseStatus('文件检测失败，将直接提交', 'error');
    // 短暂显示后清除，不阻断提交
    setTimeout(() => showParseStatus('', ''), 3000);
  }
  // ── 实际提交 ──────────────────────────────────────────────────────────────

  try {
    const data = await apiFetch(`${getApiBase()}/tasks`, {
      method: 'POST',
      body: JSON.stringify({ title, episodes: selected, groupId }),
    });

    if (data.success) {
      showParseStatus(`已提交 ${selected.length} 个下载任务`, 'success');
      // 提交后刷新任务列表
      await loadTasks();
    } else {
      showParseStatus(data.error || '提交失败', 'error');
      submitBtn.disabled = false;
    }
  } catch {
    showParseStatus('网络错误，提交失败', 'error');
    submitBtn.disabled = false;
  }
}

// ─── 任务列表 ─────────────────────────────────────────────────────────────────

/**
 * 切换 Tab 激活状态
 * @param {'tab-active'|'tab-done'} tabId
 */
function switchTab(tabId) {
  document.querySelectorAll('.task-tab').forEach((btn) => {
    const isActive = btn.id === tabId;
    btn.classList.toggle('is-active', isActive);
    btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
  });
  document.getElementById('tab-panel-active').classList.toggle('task-tab-panel--hidden', tabId !== 'tab-active');
  document.getElementById('tab-panel-done').classList.toggle('task-tab-panel--hidden', tabId !== 'tab-done');
}

/**
 * 根据任务状态返回对应的任务列表容器
 * @param {string} status
 * @returns {HTMLElement}
 */
function getTaskListForStatus(status) {
  return ACTIVE_STATUSES.has(status) ? taskListActive : taskListDone;
}

/**
 * 维护两个 Tab 容器的空状态提示
 */
function updateEmptyHints() {
  [
    { list: taskListActive, msg: '暂无进行中的任务' },
    { list: taskListDone,   msg: '暂无已完成的任务' },
  ].forEach(({ list, msg }) => {
    const hasCards = list.querySelector('.group-card');
    let hint = list.querySelector('.task-empty-hint');
    if (!hasCards && !hint) {
      hint = document.createElement('p');
      hint.className = 'task-empty-hint';
      hint.textContent = msg;
      list.appendChild(hint);
    } else if (hasCards && hint) {
      hint.remove();
    }
  });
}

// ─── 多选 / 批量删除 ──────────────────────────────────────────────────────────

/**
 * 获取指定 Tab 的相关 DOM 引用
 * @param {'active'|'done'} tab
 */
function getTabRefs(tab) {
  return {
    list:        document.getElementById(`task-list-${tab}`),
    selectAll:   document.getElementById(`select-all-${tab}`),
    countEl:     document.getElementById(`selected-count-${tab}`),
    batchBtn:    document.getElementById(`batch-delete-${tab}`),
  };
}

/**
 * 更新工具栏：全选复选框状态 + 已选数量 + 批量删除按钮启用状态
 * @param {'active'|'done'} tab
 */
function updateTaskToolbar(tab) {
  const { list, selectAll, countEl, batchBtn } = getTabRefs(tab);
  const cards    = Array.from(list.querySelectorAll('.group-card'));
  const checked  = cards.filter(c => c.querySelector('.group-card-checkbox')?.checked);

  countEl.textContent = checked.length > 0 ? `已选 ${checked.length} 项` : '已选 0 项';
  batchBtn.disabled   = checked.length === 0;

  if (cards.length === 0) {
    selectAll.checked       = false;
    selectAll.indeterminate = false;
  } else if (checked.length === 0) {
    selectAll.checked       = false;
    selectAll.indeterminate = false;
  } else if (checked.length === cards.length) {
    selectAll.checked       = true;
    selectAll.indeterminate = false;
  } else {
    selectAll.checked       = false;
    selectAll.indeterminate = true;
  }
}

/**
 * 全选 / 取消全选指定 Tab 的所有任务卡片
 * @param {'active'|'done'} tab
 * @param {boolean} checked
 */
function selectAllTasks(tab, checked) {
  const { list } = getTabRefs(tab);
  list.querySelectorAll('.group-card').forEach(card => {
    const cb = card.querySelector('.group-card-checkbox');
    if (cb) {
      cb.checked = checked;
      card.classList.toggle('is-checked', checked);
    }
  });
  updateTaskToolbar(tab);
}

/**
 * 批量删除选中任务
 * @param {'active'|'done'} tab
 */
async function batchDeleteTasks(tab) {
  const { list } = getTabRefs(tab);
  const selectedCards = Array.from(list.querySelectorAll('.group-card'))
    .filter(c => c.querySelector('.group-card-checkbox')?.checked);

  if (selectedCards.length === 0) return;

  // 收集所有选中分组下的任务 ID
  const taskIds = selectedCards.flatMap(c => {
    const groupKey = c.dataset.groupTitle;
    return Array.from(taskMap.values())
      .filter(t => (t.groupId || t.title || '') === groupKey)
      .map(t => String(t.id));
  });
  const hasDone = tab === 'done';

  // 显示确认模态框
  const result = await showBatchDeleteModal(selectedCards.length, hasDone);
  if (result === null) return; // 用户取消

  // 逐个删除（串行，避免并发冲突）
  for (const taskId of taskIds) {
    const url = (hasDone && result.deleteFile)
      ? `${getApiBase()}/tasks/${taskId}`
      : `${getApiBase()}/tasks/${taskId}?deleteFile=false`;
    try {
      await apiFetch(url, { method: 'DELETE' });
    } catch {
      // 单个失败不中断，继续删除其他
    }
  }

  await loadTasks();
}

/**
 * 显示批量删除确认模态框
 * @param {number} count - 选中任务数量
 * @param {boolean} hasDone - 是否包含已完成任务（需要询问是否删除文件）
 * @returns {Promise<{deleteFile: boolean}|null>} null 表示取消
 */
function showBatchDeleteModal(count, hasDone) {
  const modal      = document.getElementById('batch-delete-modal');
  const descEl     = document.getElementById('batch-delete-modal-desc');
  const fileOption = document.getElementById('batch-delete-modal-file-option');
  const fileCheck  = document.getElementById('batch-delete-with-file');
  const confirmBtn = document.getElementById('batch-delete-confirm-btn');
  const cancelBtn  = document.getElementById('batch-delete-cancel-btn');

  descEl.textContent = `确定要删除选中的 ${count} 个任务吗？`;
  fileOption.hidden  = !hasDone;
  if (hasDone) fileCheck.checked = true;

  modal.removeAttribute('hidden');

  return new Promise((resolve) => {
    function cleanup() {
      confirmBtn.removeEventListener('click', onConfirm);
      cancelBtn.removeEventListener('click', onCancel);
      modal.setAttribute('hidden', '');
    }
    function onConfirm() {
      cleanup();
      resolve({ deleteFile: hasDone ? fileCheck.checked : false });
    }
    function onCancel() {
      cleanup();
      resolve(null);
    }
    confirmBtn.addEventListener('click', onConfirm);
    cancelBtn.addEventListener('click', onCancel);
  });
}

/**
 * 构建单个任务集合卡片 DOM 元素
 * @param {string} groupKey - 分组 key（groupId 或 title）
 * @param {object[]} tasks - 该分组内的任务数组
 * @returns {HTMLElement}
 */
function buildGroupCard(groupKey, tasks) {
  const stats = deriveGroupStats(tasks);
  // 显示标题取第一个任务的 title，无则显示"未命名"
  const displayTitle = (tasks[0] && tasks[0].title) ? tasks[0].title : (groupKey || '未命名');

  const card = document.createElement('article');
  card.className = 'group-card';
  // 用 data-group-title 存储分组 key（groupId），供 WS 更新时定位
  card.dataset.groupTitle = groupKey;

  // 标题行：片名 + 集数元信息
  const header = document.createElement('div');
  header.className = 'group-card-header';

  const titleEl = document.createElement('h3');
  titleEl.className = 'group-card-title';
  titleEl.textContent = displayTitle;

  const meta = document.createElement('span');
  meta.className = 'group-card-meta';
  meta.textContent = `共 ${stats.total} 集 · 已完成 ${stats.doneCount} 集`;

  header.appendChild(titleEl);
  header.appendChild(meta);

  // 进度条行
  const progressWrapper = document.createElement('div');
  progressWrapper.className = 'group-card-progress-wrapper';

  const bar = document.createElement('div');
  bar.className = 'group-card-progress-bar';
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-valuenow', stats.avgProgress);
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', '100');

  const fill = document.createElement('div');
  fill.className = 'group-card-progress-fill';
  fill.style.width = `${stats.avgProgress}%`;
  bar.appendChild(fill);

  const pct = document.createElement('span');
  pct.className = 'group-card-progress-pct';
  pct.textContent = `${stats.avgProgress}%`;

  progressWrapper.appendChild(bar);
  progressWrapper.appendChild(pct);

  // 速度行（仅下载中时显示）
  const speedEl = document.createElement('p');
  speedEl.className = 'group-card-speed';
  speedEl.textContent = stats.combinedSpeed || '';

  // 复选框（阻止冒泡，避免触发卡片点击）
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.className = 'group-card-checkbox';
  cb.setAttribute('aria-label', `选择 ${displayTitle}`);
  cb.addEventListener('click', e => e.stopPropagation());
  cb.addEventListener('change', () => {
    card.classList.toggle('is-checked', cb.checked);
    const tab = taskListActive.contains(card) ? 'active' : 'done';
    updateTaskToolbar(tab);
  });

  card.appendChild(cb);
  card.appendChild(header);
  card.appendChild(progressWrapper);
  card.appendChild(speedEl);

  // 点击卡片打开详情弹窗（传入分组 key）
  card.addEventListener('click', () => openGroupModal(groupKey));

  return card;
}

/**
 * 将 taskMap 中的所有任务按片名分组，渲染到对应 Tab 容器
 * 活跃分组（含 pending/downloading/paused/recovering）→ task-list-active
 * 已完成分组（全部为 completed/failed/cancelled）→ task-list-done
 */
function renderGroupCards() {
  const allTasks = Array.from(taskMap.values());
  const groupMap = groupTasksBy(allTasks);

  // 收集本次渲染的所有分组 key，用于移除已不存在的卡片
  const newKeys = new Set(groupMap.keys());

  // 移除已不存在的分组卡片
  [taskListActive, taskListDone].forEach(container => {
    container.querySelectorAll('.group-card').forEach(card => {
      if (!newKeys.has(card.dataset.groupTitle)) card.remove();
    });
  });

  // 渲染或更新每个分组卡片
  for (const [groupKey, tasks] of groupMap) {
    const stats = deriveGroupStats(tasks);
    const targetContainer = stats.isActive ? taskListActive : taskListDone;
    const otherContainer  = stats.isActive ? taskListDone : taskListActive;

    // 在两个容器中查找已有卡片
    let card =
      taskListActive.querySelector(`.group-card[data-group-title="${CSS.escape(groupKey)}"]`) ||
      taskListDone.querySelector(`.group-card[data-group-title="${CSS.escape(groupKey)}"]`);

    if (!card) {
      // 新卡片：构建并追加到目标容器
      targetContainer.appendChild(buildGroupCard(groupKey, tasks));
    } else {
      // 已有卡片：若需要迁移 Tab 则移动
      if (otherContainer.contains(card)) {
        targetContainer.appendChild(card);
      }
      // 局部更新卡片内容
      _updateGroupCardDOM(card, tasks);
    }
  }

  // 更新空状态提示
  updateEmptyHints();
}

/**
 * 局部更新单个任务集合卡片的 DOM 内容（进度、速度、元信息）
 * @param {string} groupKey - 分组 key（groupId 或 title）
 */
function updateGroupCard(groupKey) {
  const card =
    taskListActive.querySelector(`.group-card[data-group-title="${CSS.escape(groupKey)}"]`) ||
    taskListDone.querySelector(`.group-card[data-group-title="${CSS.escape(groupKey)}"]`);

  if (!card) return;

  // 获取该分组最新任务数据（按 groupId 或 title 匹配）
  const tasks = Array.from(taskMap.values()).filter(t => (t.groupId || t.title || '') === groupKey);
  if (tasks.length === 0) {
    // 分组已无任务，移除卡片
    card.remove();
    updateEmptyHints();
    return;
  }

  const stats = deriveGroupStats(tasks);
  const targetContainer = stats.isActive ? taskListActive : taskListDone;

  // 若 isActive 状态变化，迁移到正确 Tab
  if (!targetContainer.contains(card)) {
    targetContainer.appendChild(card);
    updateEmptyHints();
  }

  _updateGroupCardDOM(card, tasks);
}

/**
 * 内部辅助：直接更新卡片 DOM 中的动态内容
 * @param {HTMLElement} card
 * @param {object[]} tasks
 */
function _updateGroupCardDOM(card, tasks) {
  const stats = deriveGroupStats(tasks);

  const meta = card.querySelector('.group-card-meta');
  if (meta) meta.textContent = `共 ${stats.total} 集 · 已完成 ${stats.doneCount} 集`;

  const fill = card.querySelector('.group-card-progress-fill');
  if (fill) fill.style.width = `${stats.avgProgress}%`;

  const bar = card.querySelector('.group-card-progress-bar');
  if (bar) bar.setAttribute('aria-valuenow', stats.avgProgress);

  const pct = card.querySelector('.group-card-progress-pct');
  if (pct) pct.textContent = `${stats.avgProgress}%`;

  const speedEl = card.querySelector('.group-card-speed');
  if (speedEl) speedEl.textContent = stats.combinedSpeed || '';
}

/**
 * 从后端加载任务列表并渲染
 */
async function loadTasks() {
  try {
    const data = await apiFetch(`${getApiBase()}/tasks`);
    if (data.success) {
      // 将任务列表写入 taskMap（全量刷新）
      taskMap.clear();
      for (const t of (data.tasks || [])) {
        taskMap.set(String(t.id), t);
      }
      renderGroupCards();
    }
  } catch {
    // 任务列表加载失败静默处理，保留上次渲染结果
  }
}

/**
 * 渲染任务列表到 DOM（按状态路由到对应 Tab 容器）
 * @param {object[]} tasks
 */
function renderTaskList(tasks) {
  // Collect all existing card IDs across both containers
  const allCards = [
    ...taskListActive.querySelectorAll('.task-card'),
    ...taskListDone.querySelectorAll('.task-card'),
  ];
  const newIds = new Set(tasks.map((t) => String(t.id)));

  // Remove cards that no longer exist
  allCards.forEach((card) => {
    if (!newIds.has(card.dataset.taskId)) {
      card.remove();
    }
  });

  tasks.forEach((task) => {
    const taskId = String(task.id);
    const targetList = getTaskListForStatus(task.status);

    // Search for existing card in both containers
    let card =
      taskListActive.querySelector(`.task-card[data-task-id="${taskId}"]`) ||
      taskListDone.querySelector(`.task-card[data-task-id="${taskId}"]`);

    if (!card) {
      // New card: build and append to correct container
      targetList.appendChild(buildTaskCard(task, false));
    } else {
      // Existing card: check if it needs to move to a different container
      if (!targetList.contains(card)) {
        targetList.appendChild(card);
      }

      // Update status label
      const statusEl = card.querySelector('.task-status');
      if (statusEl) {
        statusEl.className = `task-status status-${task.status}`;
        statusEl.textContent = statusLabel(task.status);
      }

      // Update progress bar
      const fill = card.querySelector('.task-progress-fill');
      const pct  = card.querySelector('.task-progress-pct');
      if (fill) {
        fill.style.width = `${task.progress || 0}%`;
        fill.classList.remove('progress-completed', 'progress-failed', 'progress-paused', 'is-downloading');
        if (task.status === 'completed') fill.classList.add('progress-completed');
        else if (task.status === 'failed') fill.classList.add('progress-failed');
        else if (task.status === 'paused') fill.classList.add('progress-paused');
        else if (task.status === 'downloading') fill.classList.add('is-downloading');
      }
      if (pct) pct.textContent = `${Math.round(task.progress || 0)}%`;

      // Update speed/ETA
      const speedEta = card.querySelector('.task-speed-eta');
      if (speedEta) {
        const speedText = task.speed || '';
        const etaText   = formatEta(task.eta);
        speedEta.textContent = [speedText, etaText].filter(Boolean).join(' · ');
      }

      // Update action buttons if status changed
      const oldActions = card.querySelector('.task-actions');
      if (oldActions) {
        const currentStatus = oldActions.dataset.status;
        if (currentStatus !== task.status) {
          card.dataset.status = task.status;
          const newActions = buildTaskActions(task);
          newActions.dataset.status = task.status;
          oldActions.replaceWith(newActions);
        }
      }
    }
  });

  updateEmptyHints();
  updateTaskToolbar('active');
  updateTaskToolbar('done');
}

/**
 * 构建单个任务卡片 DOM 元素
 * @param {object} task
 * @param {boolean} logOpen - 日志面板是否展开
 * @returns {HTMLElement}
 */
function buildTaskCard(task, logOpen) {
  const card = document.createElement('article');
  card.className = 'task-card';
  card.dataset.taskId = task.id;
  card.dataset.status = task.status;

  // 多选复选框
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.className = 'task-card-checkbox';
  checkbox.setAttribute('aria-label', '选择此任务');
  checkbox.addEventListener('change', () => {
    card.classList.toggle('is-checked', checkbox.checked);
    // 动态判断卡片当前所在 Tab
    const tab = taskListActive.contains(card) ? 'active' : 'done';
    updateTaskToolbar(tab);
  });

  // 任务名称
  const name = document.createElement('h3');
  name.className = 'task-name';
  name.textContent = task.title
    ? `${task.title}_${task.episodeName}`
    : task.episodeName;

  // 状态标签
  const statusEl = document.createElement('span');
  statusEl.className = `task-status status-${task.status}`;
  statusEl.textContent = statusLabel(task.status);

  // 进度条容器（进度条 + 百分比数字横向排列）
  const progressWrapper = document.createElement('div');
  progressWrapper.className = 'task-progress-wrapper';

  const progressBar = document.createElement('div');
  progressBar.className = 'task-progress-bar';
  progressBar.setAttribute('role', 'progressbar');
  progressBar.setAttribute('aria-valuenow', Math.round(task.progress || 0));
  progressBar.setAttribute('aria-valuemin', '0');
  progressBar.setAttribute('aria-valuemax', '100');

  const progressFill = document.createElement('div');
  progressFill.className = 'task-progress-fill';
  // 根据任务状态设置进度条颜色
  if (task.status === 'completed') {
    progressFill.classList.add('progress-completed');
  } else if (task.status === 'failed') {
    progressFill.classList.add('progress-failed');
  } else if (task.status === 'paused') {
    progressFill.classList.add('progress-paused');
  } else if (task.status === 'downloading') {
    progressFill.classList.add('is-downloading');
  }
  progressFill.style.width = `${task.progress || 0}%`;
  progressBar.appendChild(progressFill);
  const progressPct = document.createElement('span');
  progressPct.className = 'task-progress-pct';
  progressPct.textContent = `${Math.round(task.progress || 0)}%`;

  progressWrapper.appendChild(progressBar);
  progressWrapper.appendChild(progressPct);

  // 速度与剩余时间
  const speedEta = document.createElement('p');
  speedEta.className = 'task-speed-eta';
  const speedText = task.speed ? task.speed : '';
  const etaText = formatEta(task.eta);
  speedEta.textContent = [speedText, etaText].filter(Boolean).join(' · ');

  // 操作按钮区域
  const actions = buildTaskActions(task);
  actions.dataset.status = task.status;

  // 日志区域
  const logDetails = document.createElement('details');
  logDetails.className = 'task-log';
  if (logOpen) logDetails.open = true;

  const logSummary = document.createElement('summary');
  logSummary.textContent = '查看日志';

  const logContent = document.createElement('pre');
  logContent.className = 'task-log-content';
  logContent.id = `log-${task.id}`;

  logDetails.appendChild(logSummary);
  logDetails.appendChild(logContent);

  // 展开日志时加载内容
  logDetails.addEventListener('toggle', () => {
    if (logDetails.open) {
      loadTaskLog(task.id, logContent);
      // 下载中时启动轮询
      if (task.status === 'downloading') {
        startLogPolling(task.id, logContent);
      }
    } else {
      stopLogPolling(task.id);
    }
  });

  card.appendChild(checkbox);
  card.appendChild(name);
  card.appendChild(statusEl);
  card.appendChild(progressWrapper);
  card.appendChild(speedEta);
  card.appendChild(actions);
  card.appendChild(logDetails);

  return card;
}

/**
 * 构建任务操作按钮区域
 * @param {object} task
 * @returns {HTMLElement}
 */
function buildTaskActions(task) {
  const actions = document.createElement('div');
  actions.className = 'task-actions';

  const { status, id } = task;

  // 暂停按钮（下载中）
  if (status === 'downloading') {
    actions.appendChild(makeActionBtn('暂停', 'btn-pause', () => taskAction(id, 'pause')));
  }

  // 恢复按钮（已暂停）
  if (status === 'paused') {
    actions.appendChild(makeActionBtn('恢复', 'btn-resume', () => taskAction(id, 'resume')));
  }

  // 取消按钮（下载中/已暂停/等待中/恢复中）
  if (['downloading', 'paused', 'pending', 'recovering'].includes(status)) {
    actions.appendChild(makeActionBtn('取消', 'btn-cancel', () => taskAction(id, 'cancel')));
  }

  // 重试按钮（失败/已取消）
  if (['failed', 'cancelled'].includes(status)) {
    actions.appendChild(makeActionBtn('重试', 'btn-retry', () => taskAction(id, 'retry')));
  }

  // 在线播放按钮（已完成）
  if (status === 'completed') {
    actions.appendChild(makeActionBtn('在线播放', 'btn-play', () => playVideo(id)));
  }

  // 删除按钮（所有状态）
  // 已完成任务：弹出确认框询问是否同时删除源文件
  if (status === 'completed') {
    actions.appendChild(makeActionBtn('删除', 'btn-delete', () => taskDeleteCompleted(id)));
  } else {
    actions.appendChild(makeActionBtn('删除', 'btn-delete', () => taskAction(id, 'delete')));
  }

  return actions;
}

/**
 * 创建操作按钮
 * @param {string} label
 * @param {string} cls
 * @param {() => void} onClick
 * @returns {HTMLButtonElement}
 */
function makeActionBtn(label, cls, onClick) {
  const btn = document.createElement('button');
  btn.className = `btn btn-sm ${cls}`;
  btn.textContent = label;
  btn.addEventListener('click', onClick);
  return btn;
}

// ─── 任务操作 ─────────────────────────────────────────────────────────────────

/**
 * 已完成任务的删除流程：弹出确认框询问是否同时删除源文件
 * @param {string} taskId
 */
async function taskDeleteCompleted(taskId) {
  const choice = await showDeleteConfirmModal();
  if (choice === null) return; // 用户取消

  const url = choice
    ? `${getApiBase()}/tasks/${taskId}`                    // deleteFile=true（默认）
    : `${getApiBase()}/tasks/${taskId}?deleteFile=false`;  // 仅删除记录

  try {
    const data = await apiFetch(url, { method: 'DELETE' });
    if (data.success) {
      await loadTasks();
    } else {
      alert(`删除失败：${data.error || '未知错误'}`);
    }
  } catch {
    alert('网络错误，删除失败');
  }
}

/**
 * 显示删除确认模态框（已完成任务专用）
 * @returns {Promise<boolean|null>} true=同时删除文件，false=仅删除记录，null=取消
 */
function showDeleteConfirmModal() {
  const modal    = document.getElementById('delete-confirm-modal');
  const btnFile  = document.getElementById('delete-with-file-btn');
  const btnKeep  = document.getElementById('delete-keep-file-btn');
  const btnCancel = document.getElementById('delete-cancel-btn');

  modal.removeAttribute('hidden');

  return new Promise((resolve) => {
    function cleanup() {
      btnFile.removeEventListener('click', onDeleteFile);
      btnKeep.removeEventListener('click', onKeepFile);
      btnCancel.removeEventListener('click', onCancel);
      modal.setAttribute('hidden', '');
    }
    function onDeleteFile() { cleanup(); resolve(true); }
    function onKeepFile()   { cleanup(); resolve(false); }
    function onCancel()     { cleanup(); resolve(null); }

    btnFile.addEventListener('click', onDeleteFile);
    btnKeep.addEventListener('click', onKeepFile);
    btnCancel.addEventListener('click', onCancel);
  });
}

/**
 * 执行任务操作（暂停/恢复/取消/重试/删除）
 * @param {string} taskId
 * @param {'pause'|'resume'|'cancel'|'retry'|'delete'} action
 */
async function taskAction(taskId, action) {
  try {
    let data;
    if (action === 'delete') {
      data = await apiFetch(`${getApiBase()}/tasks/${taskId}`, { method: 'DELETE' });
    } else {
      data = await apiFetch(`${getApiBase()}/tasks/${taskId}/${action}`, { method: 'POST' });
    }

    if (data.success) {
      await loadTasks();
    } else {
      alert(`操作失败：${data.error || '未知错误'}`);
    }
  } catch {
    alert('网络错误，操作失败');
  }
}

// ─── 日志加载与轮询 ───────────────────────────────────────────────────────────

/**
 * 加载任务日志内容到 pre 元素
 * @param {string} taskId
 * @param {HTMLPreElement} el
 */
async function loadTaskLog(taskId, el) {
  try {
    const data = await apiFetch(`${getApiBase()}/tasks/${taskId}/logs`);
    if (data.success) {
      el.textContent = data.logs || '（暂无日志）';
      // 自动滚动到底部
      el.scrollTop = el.scrollHeight;
    }
  } catch {
    el.textContent = '日志加载失败';
  }
}

/**
 * 启动日志轮询（下载中任务）
 * @param {string} taskId
 * @param {HTMLPreElement} el
 */
function startLogPolling(taskId, el) {
  if (logPollingTimers.has(taskId)) return;
  const timer = setInterval(() => loadTaskLog(taskId, el), 2000);
  logPollingTimers.set(taskId, timer);
}

/**
 * 停止日志轮询
 * @param {string} taskId
 */
function stopLogPolling(taskId) {
  const timer = logPollingTimers.get(taskId);
  if (timer) {
    clearInterval(timer);
    logPollingTimers.delete(taskId);
  }
}

// ─── 视频播放与下载 ───────────────────────────────────────────────────────────

/**
 * 在内嵌播放器中播放已完成任务的视频
 * @param {string} taskId
 */
function playVideo(taskId) {
  const src = `${getApiBase()}/videos/${taskId}`;
  // 视频加载失败时给出友好提示并关闭播放器
  videoPlayer.onerror = () => {
    alert('视频加载失败，请检查文件是否存在');
    closePlayer();
  };
  videoPlayer.src = src;
  videoContainer.hidden = false;
  videoContainer.scrollIntoView({ behavior: 'smooth', block: 'start' });
  videoPlayer.play().catch(() => {});
}

/**
 * 触发浏览器下载已完成任务的视频文件
 * @param {string} taskId
 */
function downloadVideo(taskId) {
  const a = document.createElement('a');
  a.href = `${getApiBase()}/videos/${taskId}/download`;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

/**
 * 关闭视频播放器
 */
function closePlayer() {
  videoPlayer.onerror = null;
  videoPlayer.pause();
  videoPlayer.src = '';
  videoContainer.hidden = true;
}

// ─── WebSocket 实时进度 ───────────────────────────────────────────────────────

/**
 * 建立 WebSocket 连接，处理进度推送消息
 */
function connectWebSocket() {
  if (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN)) {
    return;
  }

  ws = new WebSocket(getWsUrl());

  ws.addEventListener('open', () => {
    wsReconnectCount = 0;
    if (wsReconnectTimer) {
      clearTimeout(wsReconnectTimer);
      wsReconnectTimer = null;
    }
  });

  ws.addEventListener('message', (event) => {
    try {
      const msg = JSON.parse(event.data);
      handleWsMessage(msg);
    } catch {
      // 忽略非 JSON 消息
    }
  });

  ws.addEventListener('close', () => {
    scheduleWsReconnect();
  });

  ws.addEventListener('error', () => {
    ws.close();
  });
}

/**
 * 处理 WebSocket 消息，更新 taskMap 并触发 UI 局部更新
 * @param {{ type: string, taskId: string, data: object }} msg
 */
function handleWsMessage(msg) {
  if (!msg || !msg.type || !msg.taskId) return;

  // 从 taskMap 中查找对应任务，若不存在则忽略该消息（需求 4.1, 4.2）
  const taskId = String(msg.taskId);
  const task = taskMap.get(taskId);
  if (!task) return;

  if (msg.type === 'progress') {
    // ── progress 分支：更新进度、速度、ETA（需求 4.1, 2.10） ──────────────
    if (msg.data.progress !== undefined) task.progress = parseFloat(msg.data.progress) || 0;
    if (msg.data.speed    !== undefined) task.speed    = msg.data.speed;
    if (msg.data.eta      !== undefined) task.eta      = msg.data.eta;

    // 局部更新该分组的卡片 DOM（需求 4.1）
    updateGroupCard(task.groupId || task.title || '');

    // 若弹窗打开且显示的是该任务所在分组，更新对应 Task_Item 行（需求 2.10）
    const taskGroupKey = task.groupId || task.title || '';
    if (openGroupTitle !== null && openGroupTitle === taskGroupKey) {
      updateModalTaskItem(taskId, msg.data);
    }

  } else if (msg.type === 'status') {
    // ── status 分支：更新状态（需求 4.2, 4.3, 4.4） ──────────────────
    const newStatus = msg.data.status;
    if (!newStatus) return;

    // 更新 taskMap 中对应任务的 status
    task.status = newStatus;
    // 完成时同步进度到 100%
    if (newStatus === 'completed') task.progress = 100;
    // 失败时同步错误信息字段
    if (msg.data.error_message !== undefined) task.error_message = msg.data.error_message;

    // 局部更新该分组的卡片 DOM（含 Tab 迁移逻辑，需求 4.2/4.3/4.4）
    updateGroupCard(task.groupId || task.title || '');

    // 若弹窗打开且显示的是该任务所在分组，更新对应 Task_Item 的状态标签和条件字段（需求 2.10）
    const taskGroupKey2 = task.groupId || task.title || '';
    if (openGroupTitle !== null && openGroupTitle === taskGroupKey2) {
      updateModalTaskItem(taskId, {
        status: newStatus,
        progress: task.progress,
        error_message: task.error_message,
      });
    }
  }
}
function scheduleWsReconnect() {
  if (wsReconnectCount >= WS_MAX_RECONNECT) return;
  wsReconnectCount++;
  wsReconnectTimer = setTimeout(() => {
    connectWebSocket();
  }, WS_RECONNECT_INTERVAL);
}

// ─── 事件绑定 ─────────────────────────────────────────────────────────────────

// 解析按钮点击
parseBtn.addEventListener('click', parsePage);

// URL 输入框回车触发解析
urlInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') parsePage();
});

// 全选复选框
selectAllCheckbox.addEventListener('change', onSelectAllChange);

// 提交下载按钮
submitBtn.addEventListener('click', submitDownload);

// 保存配置按钮
saveConfigBtn.addEventListener('click', saveConfig);

// 关闭播放器按钮
closePlayerBtn.addEventListener('click', closePlayer);

// ─── 任务集合弹窗事件绑定 ──────────────────────────────────────────────────────

// 关闭按钮
document.getElementById('task-group-modal-close').addEventListener('click', closeGroupModal);

// 点击遮罩背景关闭弹窗（点击 .modal-overlay 本身，不含内部 .modal-box）
document.getElementById('task-group-modal').addEventListener('click', (e) => {
  if (e.target === e.currentTarget) closeGroupModal();
});

// 全选复选框
document.getElementById('modal-group-select-all').addEventListener('change', (e) => {
  const list = document.getElementById('task-group-modal-list');
  if (!list) return;
  list.querySelectorAll('.task-item-checkbox').forEach(cb => { cb.checked = e.target.checked; });
  updateModalToolbar();
});

// 任务条目复选框（事件委托）
document.getElementById('task-group-modal-list').addEventListener('change', (e) => {
  if (e.target.classList.contains('task-item-checkbox')) {
    updateModalToolbar();
  }
});

// 批量删除按钮
document.getElementById('modal-group-batch-delete').addEventListener('click', () => {
  const list = document.getElementById('task-group-modal-list');
  if (!list) return;
  const selectedIds = Array.from(list.querySelectorAll('.task-item-checkbox:checked'))
    .map(cb => cb.closest('.task-item').dataset.taskId);
  if (selectedIds.length === 0) return;
  _confirmGroupBatchDelete(selectedIds);
});

// Tab 切换
document.getElementById('tab-active').addEventListener('click', () => switchTab('tab-active'));
document.getElementById('tab-done').addEventListener('click', () => switchTab('tab-done'));

// 任务多选工具栏
document.getElementById('select-all-active').addEventListener('change', (e) => {
  selectAllTasks('active', e.target.checked);
});
document.getElementById('select-all-done').addEventListener('change', (e) => {
  selectAllTasks('done', e.target.checked);
});
document.getElementById('batch-delete-active').addEventListener('click', () => {
  batchDeleteTasks('active');
});
document.getElementById('batch-delete-done').addEventListener('click', () => {
  batchDeleteTasks('done');
});

// 设置弹窗开关
document.getElementById('settings-btn').addEventListener('click', () => {
  const modal = document.getElementById('settings-modal');
  modal.removeAttribute('hidden');
  document.body.style.overflow = 'hidden';
});
document.getElementById('settings-modal-close').addEventListener('click', () => {
  document.getElementById('settings-modal').setAttribute('hidden', '');
  document.body.style.overflow = '';
});
// 点击遮罩关闭
document.getElementById('settings-modal').addEventListener('click', (e) => {
  if (e.target === e.currentTarget) {
    e.currentTarget.setAttribute('hidden', '');
    document.body.style.overflow = '';
  }
});

// ─── 初始化 ───────────────────────────────────────────────────────────────────

/**
 * 页面加载完成后执行初始化
 */
async function init() {
  await loadConfig();   // 加载当前下载路径配置
  await loadTasks();    // 加载已有任务列表
  connectWebSocket();   // 建立 WebSocket 连接

  // 定期轮询任务列表（每 5 秒），仅在页面可见时刷新，避免后台标签页浪费资源
  // 作为 WebSocket 断开时的兜底机制，确保任务状态始终保持最新
  setInterval(() => {
    if (!document.hidden) {
      loadTasks();
    }
  }, 5000);
}

init();
