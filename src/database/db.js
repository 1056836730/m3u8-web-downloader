'use strict';

const path = require('path');
const fs = require('fs');
const initSqlJs = require('sql.js');
const config = require('../config');
const { createLogger } = require('../utils/logger');

// 数据库模块日志记录器
const logger = createLogger('DB');

// 必要字段定义，用于迁移检查
const REQUIRED_COLUMNS = {
  tasks: [
    { name: 'id', definition: 'TEXT PRIMARY KEY' },
    { name: 'title', definition: 'TEXT NOT NULL' },
    { name: 'episode_name', definition: 'TEXT NOT NULL' },
    { name: 'm3u8_url', definition: 'TEXT NOT NULL' },
    { name: 'status', definition: "TEXT NOT NULL DEFAULT 'pending'" },
    { name: 'progress', definition: 'REAL DEFAULT 0' },
    { name: 'speed', definition: "TEXT DEFAULT ''" },
    { name: 'eta', definition: 'INTEGER DEFAULT 0' },
    { name: 'output_path', definition: 'TEXT NOT NULL' },
    { name: 'error_message', definition: 'TEXT' },
    { name: 'group_id', definition: "TEXT DEFAULT ''" },
    { name: 'created_at', definition: 'DATETIME DEFAULT CURRENT_TIMESTAMP' },
    { name: 'updated_at', definition: 'DATETIME DEFAULT CURRENT_TIMESTAMP' },
  ],
  // task_logs 表无需迁移字段，schema 会自动创建
};

let dbInstance = null;
let sqlJs = null;

// ─── 延迟持久化（防抖）────────────────────────────────────────────────────────
// 高频写操作（如 updateTaskProgress）不需要每次都立即落盘，
// 使用防抖机制将多次写操作合并为一次磁盘 I/O，降低 CPU 和 I/O 开销。
// 关键状态变更（如 updateTaskStatus）仍可调用 persistToFile 立即落盘。
let _persistTimer = null;
const PERSIST_DEBOUNCE_MS = 500; // 500ms 内的多次写操作合并为一次持久化

/**
 * 调度一次延迟持久化（防抖）
 * 适用于高频写操作（进度更新、日志追加）
 * @param {object} db     - sql.js 数据库实例
 * @param {string} dbPath - 数据库文件路径
 */
function schedulePersist(db, dbPath) {
  if (_persistTimer) {
    clearTimeout(_persistTimer);
  }
  _persistTimer = setTimeout(() => {
    _persistTimer = null;
    try {
      persistToFile(db, dbPath);
    } catch (err) {
      // 延迟持久化失败时仅记录日志，不抛出（避免影响业务逻辑）
      logger.error('延迟持久化失败:', err.message);
    }
  }, PERSIST_DEBOUNCE_MS);
}

/**
 * 将内存数据库持久化到文件（立即执行）
 * 写入失败时记录错误日志并抛出异常（磁盘满、文件锁定等场景）
 *
 * 注意：sql.js 的 db.export() 会关闭所有预编译语句（Statement closed），
 * 因此持久化后必须清空 _stmtCache，确保下次查询时重新创建有效的 Statement。
 *
 * @param {object} db     - sql.js 数据库实例
 * @param {string} dbPath - 数据库文件路径
 */
function persistToFile(db, dbPath) {
  try {
    const data = db.export();
    // export() 会关闭所有预编译语句，清空缓存以便下次查询时重新创建
    _clearStmtCache();
    const buffer = Buffer.from(data);
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(dbPath, buffer);
  } catch (err) {
    // 记录写入失败的详细错误，便于排查磁盘满、权限等问题
    logger.error(`数据库持久化失败 (${dbPath}):`, err.message);
    throw err;
  }
}

/**
 * 执行 schema.sql 初始化建表
 * 逐条执行 SQL 语句，跳过因迁移导致的索引创建失败
 * @param {object} db - sql.js 数据库实例（原始，未包装）
 */
function initSchema(db) {
  const schemaPath = path.join(__dirname, 'schema.sql');
  const schema = fs.readFileSync(schemaPath, 'utf8');
  // 按分号拆分，逐条执行，允许部分语句失败（如索引依赖的列已存在于迁移中）
  const statements = schema.split(';').map(s => s.trim()).filter(s => s.length > 0);
  for (const stmt of statements) {
    try {
      db.run(stmt);
    } catch (err) {
      // 忽略索引创建失败（列可能在迁移后才存在）
      if (!stmt.toUpperCase().startsWith('CREATE INDEX')) {
        throw err;
      }
      console.warn(`[DB Schema] Skipped statement: ${err.message}`);
    }
  }
}

/**
 * 检查并执行数据库迁移
 * 如果 tasks 表缺少必要字段，则执行 ALTER TABLE 添加
 * @param {object} db - sql.js 数据库实例（原始，未包装）
 */
function runMigrations(db) {
  for (const [tableName, columns] of Object.entries(REQUIRED_COLUMNS)) {
    // 获取当前表的列信息
    const stmt = db.prepare(`PRAGMA table_info(${tableName})`);
    const existingColumns = new Set();
    while (stmt.step()) {
      const row = stmt.getAsObject();
      existingColumns.add(row.name);
    }
    stmt.free();

    // 如果表不存在（existingColumns 为空），跳过迁移（schema 会创建）
    if (existingColumns.size === 0) {
      continue;
    }

    // 检查并添加缺失字段
    for (const col of columns) {
      if (!existingColumns.has(col.name)) {
        try {
          db.run(`ALTER TABLE ${tableName} ADD COLUMN ${col.name} ${col.definition}`);
          console.log(`[DB Migration] Added column ${col.name} to ${tableName}`);
        } catch (err) {
          console.error(`[DB Migration] Failed to add column ${col.name}: ${err.message}`);
        }
      }
    }
  }
}

// ─── 预编译语句缓存 ────────────────────────────────────────────────────────────
// 对高频查询预编译并缓存 Statement 对象，避免每次调用都重新解析 SQL。
// 注意：sql.js 的 Statement 对象在 db.close() 后失效，需随 db 实例一起重置。
let _stmtCache = {};

/**
 * 获取或创建预编译语句（内部使用）
 * @param {object} db  - sql.js 数据库实例
 * @param {string} key - 缓存键（通常为 SQL 字符串）
 * @param {string} sql - SQL 语句
 * @returns {object} sql.js Statement 对象
 */
function _getStmt(db, key, sql) {
  if (!_stmtCache[key]) {
    _stmtCache[key] = db.prepare(sql);
  }
  return _stmtCache[key];
}

/**
 * 清空预编译语句缓存（关闭数据库时调用）
 */
function _clearStmtCache() {
  // 释放所有缓存的 Statement 对象，防止内存泄漏
  for (const stmt of Object.values(_stmtCache)) {
    try {
      stmt.free();
    } catch (_) {
      // 忽略释放失败（Statement 可能已失效）
    }
  }
  _stmtCache = {};
}

/**
 * 初始化数据库（异步，返回 db 实例）
 * 连接失败时记录错误日志并抛出异常，由调用方（server.js）决定是否退出进程
 */
async function initDatabase() {
  if (dbInstance) {
    return dbInstance;
  }

  sqlJs = await initSqlJs();

  const dbPath = config.databasePath;
  let db;

  try {
    // 如果数据库文件已存在，从文件加载
    if (fs.existsSync(dbPath)) {
      const fileBuffer = fs.readFileSync(dbPath);
      db = new sqlJs.Database(fileBuffer);
    } else {
      db = new sqlJs.Database();
    }
  } catch (err) {
    // 数据库文件损坏或权限问题，记录详细错误后抛出
    logger.error(`数据库连接失败 (${dbPath}):`, err.message);
    throw err;
  }

  try {
    // 先执行迁移（为已有表添加缺失字段），再初始化 schema（建表和索引）
    // 顺序：迁移 → schema，确保索引创建时所有列已存在
    runMigrations(db);
    initSchema(db);
  } catch (err) {
    logger.error('数据库初始化 schema 失败:', err.message);
    throw err;
  }

  try {
    // 持久化到文件
    persistToFile(db, dbPath);
  } catch (err) {
    // persistToFile 内部已记录日志，此处直接抛出
    throw err;
  }

  // 包装 run 方法：
  // - 高频写操作（进度更新）使用延迟持久化，降低磁盘 I/O
  // - 关键状态写操作（状态变更、任务创建/删除）立即持久化，确保数据安全
  // 调用方通过第三个参数 { immediate: true } 控制是否立即落盘
  const originalRun = db.run.bind(db);
  // 保存原始 run 引用，供 runInTransaction 在事务内使用（不触发持久化）
  db._rawRun = originalRun;
  db.run = function (sql, params, options) {
    const result = originalRun(sql, params);
    // 默认立即持久化（向后兼容）；传入 { immediate: false } 时使用延迟持久化
    const immediate = !options || options.immediate !== false;
    if (immediate) {
      // 立即持久化（默认行为，保持向后兼容）
      persistToFile(db, dbPath);
    } else {
      // 延迟持久化（高频写操作使用）
      schedulePersist(db, dbPath);
    }
    return result;
  };

  dbInstance = db;
  // 每次初始化新数据库实例时，清空旧的预编译语句缓存（防止跨实例的 Statement 失效）
  _clearStmtCache();
  return db;
}

/**
 * 获取 db 单例（同步，需先调用 initDatabase()）
 */
function getDb() {
  if (!dbInstance) {
    throw new Error('Database not initialized. Call initDatabase() first.');
  }
  return dbInstance;
}

/**
 * 在事务中执行一组写操作（批量操作优化）
 * 将多条 SQL 语句包裹在 BEGIN/COMMIT 中，减少磁盘 I/O 次数，
 * 同时保证原子性（任一失败则 ROLLBACK）。
 * @param {Function} fn - 接收原始 run 函数的同步回调，在事务内执行写操作
 *                        签名：fn(rawRun) => void，其中 rawRun(sql, params) 不触发持久化
 * @param {boolean} [immediate=true] - 事务提交后是否立即持久化
 */
function runInTransaction(fn, immediate = true) {
  const db = getDb();
  // 提取底层原始 run（不触发持久化），用于事务控制和事务内写操作
  // db.run 已被包装，需通过 sql.js Database 原型获取原始方法
  // 注意：sql.js 的 Database.prototype.run 是原始方法
  const rawRun = db._rawRun || db.run.bind(db);
  try {
    rawRun('BEGIN');
    // 将原始 run 传给回调，避免事务内每条语句触发持久化
    fn(rawRun);
    rawRun('COMMIT');
  } catch (err) {
    try {
      rawRun('ROLLBACK');
    } catch (rollbackErr) {
      logger.error('事务回滚失败:', rollbackErr.message);
    }
    throw err;
  }
  // 事务提交后统一持久化一次
  if (immediate) {
    persistToFile(db, config.databasePath);
  } else {
    schedulePersist(db, config.databasePath);
  }
}

/**
 * 获取配置值
 * @param {string} key
 * @returns {string|null}
 */
function getConfig(key) {
  const db = getDb();
  const stmt = db.prepare('SELECT value FROM config WHERE key = :key');
  stmt.bind({ ':key': key });
  let value = null;
  if (stmt.step()) {
    value = stmt.getAsObject().value;
  }
  stmt.free();
  return value;
}

/**
 * 设置配置值
 * @param {string} key
 * @param {string} value
 */
function setConfig(key, value) {
  const db = getDb();
  db.run('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)', [key, String(value)]);
}

/**
 * 追加日志内容到指定任务的日志存储（需求 9.1）
 * 每条日志记录包含时间戳前缀，使用延迟持久化降低高频写入的 I/O 开销。
 * @param {string} taskId  任务 ID
 * @param {string} content 日志内容（不含时间戳，方法内部自动添加）
 */
function appendLog(taskId, content) {
  const db = getDb();
  // 添加时间戳前缀，格式：[ISO时间] 内容
  const timestamp = new Date().toISOString();
  const line = `[${timestamp}] ${content}`;
  // 日志追加使用延迟持久化：FFmpeg 输出频繁，避免每行日志都触发磁盘写入
  db.run(
    'INSERT INTO task_logs (task_id, content) VALUES (?, ?)',
    [taskId, line],
    { immediate: false }
  );
}

/**
 * 批量追加多条日志（在单个事务中写入，减少 I/O 次数）
 * 适用于一次性写入多行 FFmpeg 输出的场景
 * @param {string}   taskId - 任务 ID
 * @param {string[]} lines  - 日志行数组（不含时间戳）
 */
function appendLogs(taskId, lines) {
  if (!lines || lines.length === 0) return;
  const timestamp = new Date().toISOString();
  runInTransaction((rawRun) => {
    for (const content of lines) {
      const line = `[${timestamp}] ${content}`;
      rawRun('INSERT INTO task_logs (task_id, content) VALUES (?, ?)', [taskId, line]);
    }
  }, false); // 批量日志使用延迟持久化
}

/**
 * 获取所有任务列表（按创建时间倒序）
 * 使用预编译语句缓存，避免重复解析 SQL（高频调用场景）
 * @returns {Array<object>} 任务行数组（原始数据库字段）
 */
function getAllTasks() {
  const db = getDb();
  // 缓存 getTasks 预编译语句，利用 idx_created_at 索引加速排序
  const stmt = _getStmt(
    db,
    'getAllTasks',
    'SELECT * FROM tasks ORDER BY created_at DESC'
  );
  const tasks = [];
  while (stmt.step()) {
    tasks.push(stmt.getAsObject());
  }
  stmt.reset(); // 重置以便复用（不释放）
  return tasks;
}

/**
 * 按 ID 查询单个任务
 * 使用预编译语句缓存，避免重复解析 SQL（高频调用场景）
 * @param {string} taskId
 * @returns {object|null} 任务行对象，不存在时返回 null
 */
function getTaskById(taskId) {
  const db = getDb();
  // 主键查询，利用 PRIMARY KEY 索引，O(log n) 复杂度
  const stmt = _getStmt(
    db,
    'getTaskById',
    'SELECT * FROM tasks WHERE id = ?'
  );
  stmt.bind([taskId]);
  let row = null;
  if (stmt.step()) {
    row = stmt.getAsObject();
  }
  stmt.reset(); // 重置以便复用（不释放）
  return row;
}

/**
 * 获取指定任务的完整日志内容（需求 9.2）
 * 按写入顺序返回所有日志行，拼接为单个字符串
 * @param {string} taskId  任务 ID
 * @returns {string} 完整日志文本，各行以换行符分隔；无日志时返回空字符串
 */
function getLogs(taskId) {
  const db = getDb();
  // 使用预编译语句缓存，避免重复解析 SQL
  const stmt = _getStmt(
    db,
    'getLogs',
    'SELECT content FROM task_logs WHERE task_id = ? ORDER BY id ASC'
  );
  stmt.bind([taskId]);
  const lines = [];
  while (stmt.step()) {
    lines.push(stmt.getAsObject().content);
  }
  stmt.reset(); // 重置预编译语句以便复用（不释放）
  return lines.join('\n');
}

/**
 * 删除指定任务的所有日志（任务删除时调用，需求 9.4）
 * @param {string} taskId  任务 ID
 */
function deleteLogs(taskId) {
  const db = getDb();
  db.run('DELETE FROM task_logs WHERE task_id = ?', [taskId]);
}

/**
 * 关闭数据库连接并将内存数据持久化到文件
 * 应在进程退出前调用，确保最终状态写入磁盘
 */
function closeDatabase() {
  if (!dbInstance) return;
  // 取消待执行的延迟持久化定时器，改为立即持久化
  if (_persistTimer) {
    clearTimeout(_persistTimer);
    _persistTimer = null;
  }
  try {
    persistToFile(dbInstance, config.databasePath);
    // 释放预编译语句缓存，防止内存泄漏
    _clearStmtCache();
    dbInstance.close();
    dbInstance = null;
    logger.info('数据库已关闭并持久化');
  } catch (err) {
    logger.error('关闭数据库时出错:', err.message);
  }
}

module.exports = {
  initDatabase,
  getDb,
  closeDatabase,
  getConfig,
  setConfig,
  appendLog,
  appendLogs,
  getLogs,
  deleteLogs,
  runInTransaction,
  getAllTasks,
  getTaskById,
};
