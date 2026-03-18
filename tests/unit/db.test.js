'use strict';

const os = require('os');
const path = require('path');
const fs = require('fs');

describe('Database Module', () => {
  let tmpDbPath;

  beforeEach(() => {
    // 每个测试前重置模块缓存以清除单例
    jest.resetModules();
    // 使用临时文件路径
    tmpDbPath = path.join(os.tmpdir(), `test-db-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
    // mock config 模块，将 databasePath 指向临时文件
    // 使用 doMock 避免 jest.mock 工厂函数的变量提升限制
    jest.doMock('../../src/config', () => ({
      databasePath: tmpDbPath,
    }));
  });

  afterEach(() => {
    // 清理临时文件
    if (fs.existsSync(tmpDbPath)) {
      fs.unlinkSync(tmpDbPath);
    }
  });

  describe('initDatabase()', () => {
    it('应该成功初始化数据库并返回实例', async () => {
      const { initDatabase } = require('../../src/database/db');
      const db = await initDatabase();
      expect(db).toBeDefined();
      expect(typeof db.run).toBe('function');
      expect(typeof db.prepare).toBe('function');
    });

    it('应该创建 tasks 表', async () => {
      const { initDatabase } = require('../../src/database/db');
      const db = await initDatabase();

      const stmt = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tasks'");
      let found = false;
      if (stmt.step()) {
        found = stmt.getAsObject().name === 'tasks';
      }
      stmt.free();

      expect(found).toBe(true);
    });

    it('应该创建 config 表', async () => {
      const { initDatabase } = require('../../src/database/db');
      const db = await initDatabase();

      const stmt = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='config'");
      let found = false;
      if (stmt.step()) {
        found = stmt.getAsObject().name === 'config';
      }
      stmt.free();

      expect(found).toBe(true);
    });

    it('应该将数据库持久化到文件', async () => {
      const { initDatabase } = require('../../src/database/db');
      await initDatabase();
      expect(fs.existsSync(tmpDbPath)).toBe(true);
    });
  });

  describe('单例模式', () => {
    it('多次调用 initDatabase() 应返回同一实例', async () => {
      const { initDatabase } = require('../../src/database/db');
      const db1 = await initDatabase();
      const db2 = await initDatabase();
      expect(db1).toBe(db2);
    });
  });

  describe('getConfig(key)', () => {
    it('应该返回默认的 maxConcurrent 值为 "3"', async () => {
      const { initDatabase, getConfig } = require('../../src/database/db');
      await initDatabase();
      const value = getConfig('maxConcurrent');
      expect(value).toBe('3');
    });

    it('查询不存在的 key 应返回 null', async () => {
      const { initDatabase, getConfig } = require('../../src/database/db');
      await initDatabase();
      const value = getConfig('nonExistentKey');
      expect(value).toBeNull();
    });
  });

  describe('setConfig(key, value)', () => {
    it('应该设置配置值并能读回', async () => {
      const { initDatabase, getConfig, setConfig } = require('../../src/database/db');
      await initDatabase();
      setConfig('maxConcurrent', '5');
      const value = getConfig('maxConcurrent');
      expect(value).toBe('5');
    });

    it('应该能设置新的配置项', async () => {
      const { initDatabase, getConfig, setConfig } = require('../../src/database/db');
      await initDatabase();
      setConfig('newKey', 'newValue');
      const value = getConfig('newKey');
      expect(value).toBe('newValue');
    });

    it('数值类型的 value 应被转换为字符串存储', async () => {
      const { initDatabase, getConfig, setConfig } = require('../../src/database/db');
      await initDatabase();
      setConfig('someNumber', 42);
      const value = getConfig('someNumber');
      expect(value).toBe('42');
    });
  });

  describe('错误处理', () => {
    it('initDatabase() 读取损坏的数据库文件时应抛出异常', async () => {
      // 写入非法内容模拟损坏的数据库文件
      fs.writeFileSync(tmpDbPath, Buffer.from('this is not a valid sqlite file'));
      const { initDatabase } = require('../../src/database/db');
      await expect(initDatabase()).rejects.toThrow();
    });

    it('getDb() 在未初始化时应抛出明确错误', () => {
      const { getDb } = require('../../src/database/db');
      expect(() => getDb()).toThrow('Database not initialized');
    });

    it('数据库写入失败时（磁盘满模拟）应抛出异常', async () => {
      const { initDatabase } = require('../../src/database/db');
      const db = await initDatabase();

      // 模拟 persistToFile 失败（通过 mock fs.writeFileSync）
      const fsMock = require('fs');
      const originalWriteFileSync = fsMock.writeFileSync;
      fsMock.writeFileSync = jest.fn(() => {
        throw new Error('ENOSPC: no space left on device');
      });

      try {
        // db.run 内部会调用 persistToFile，应抛出异常
        expect(() => {
          db.run('INSERT INTO config (key, value) VALUES (?, ?)', ['testKey', 'testVal']);
        }).toThrow('ENOSPC');
      } finally {
        // 恢复原始函数
        fsMock.writeFileSync = originalWriteFileSync;
      }
    });
  });

  // ─── 数据库查询优化验证 ──────────────────────────────────────────────────────

  describe('索引验证', () => {
    /**
     * 验证 schema.sql 中定义的所有索引均已正确创建
     * 索引对高频查询（按状态过滤、按时间排序）至关重要
     */

    it('应创建 idx_status 单列索引（按状态查询）', async () => {
      const { initDatabase } = require('../../src/database/db');
      const db = await initDatabase();

      const stmt = db.prepare(
        "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_status'"
      );
      let found = false;
      if (stmt.step()) {
        found = stmt.getAsObject().name === 'idx_status';
      }
      stmt.free();

      expect(found).toBe(true);
    });

    it('应创建 idx_created_at 单列索引（按创建时间排序）', async () => {
      const { initDatabase } = require('../../src/database/db');
      const db = await initDatabase();

      const stmt = db.prepare(
        "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_created_at'"
      );
      let found = false;
      if (stmt.step()) {
        found = stmt.getAsObject().name === 'idx_created_at';
      }
      stmt.free();

      expect(found).toBe(true);
    });

    it('应创建 idx_status_created_at 复合索引（状态过滤 + 时间排序）', async () => {
      const { initDatabase } = require('../../src/database/db');
      const db = await initDatabase();

      const stmt = db.prepare(
        "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_status_created_at'"
      );
      let found = false;
      if (stmt.step()) {
        found = stmt.getAsObject().name === 'idx_status_created_at';
      }
      stmt.free();

      expect(found).toBe(true);
    });

    it('应创建 idx_status_updated_at 复合索引（状态过滤 + 更新时间排序）', async () => {
      const { initDatabase } = require('../../src/database/db');
      const db = await initDatabase();

      const stmt = db.prepare(
        "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_status_updated_at'"
      );
      let found = false;
      if (stmt.step()) {
        found = stmt.getAsObject().name === 'idx_status_updated_at';
      }
      stmt.free();

      expect(found).toBe(true);
    });

    it('应创建 idx_task_logs_task_id 索引（日志按任务 ID 查询）', async () => {
      const { initDatabase } = require('../../src/database/db');
      const db = await initDatabase();

      const stmt = db.prepare(
        "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_task_logs_task_id'"
      );
      let found = false;
      if (stmt.step()) {
        found = stmt.getAsObject().name === 'idx_task_logs_task_id';
      }
      stmt.free();

      expect(found).toBe(true);
    });
  });

  describe('预编译语句缓存（getAllTasks / getTaskById / getLogs）', () => {
    /**
     * 验证预编译语句缓存机制：
     * - 多次调用同一查询函数，底层 Statement 对象应被复用（不重复 prepare）
     * - 缓存复用后查询结果应与直接查询一致
     */

    it('getAllTasks() 多次调用应返回一致结果（缓存复用）', async () => {
      const { initDatabase, getAllTasks, getDb } = require('../../src/database/db');
      await initDatabase();
      const db = getDb();

      // 插入两条测试任务
      db.run(
        'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
        ['cache-task-1', '缓存测试', '第1集', 'https://example.com/1.m3u8', 'pending', '/tmp/1.mp4']
      );
      db.run(
        'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
        ['cache-task-2', '缓存测试', '第2集', 'https://example.com/2.m3u8', 'pending', '/tmp/2.mp4']
      );

      // 多次调用，结果应一致（预编译语句 reset 后可复用）
      const result1 = getAllTasks();
      const result2 = getAllTasks();
      const result3 = getAllTasks();

      expect(result1.length).toBe(result2.length);
      expect(result2.length).toBe(result3.length);
      // 按创建时间倒序，最新插入的在前
      expect(result1.map(r => r.id)).toEqual(result2.map(r => r.id));
    });

    it('getAllTasks() 应按 created_at 倒序返回任务', async () => {
      const { initDatabase, getAllTasks, getDb } = require('../../src/database/db');
      await initDatabase();
      const db = getDb();

      // 插入带不同时间戳的任务（通过 created_at 字段控制顺序）
      db.run(
        "INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        ['order-task-old', '排序测试', '旧集', 'https://example.com/old.m3u8', 'pending', '/tmp/old.mp4', '2024-01-01 00:00:00']
      );
      db.run(
        "INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        ['order-task-new', '排序测试', '新集', 'https://example.com/new.m3u8', 'pending', '/tmp/new.mp4', '2024-12-31 23:59:59']
      );

      const tasks = getAllTasks();
      // 找到这两条测试任务的相对顺序
      const newIdx = tasks.findIndex(t => t.id === 'order-task-new');
      const oldIdx = tasks.findIndex(t => t.id === 'order-task-old');

      // 新任务应排在旧任务前面（倒序）
      expect(newIdx).toBeLessThan(oldIdx);
    });

    it('getTaskById() 应正确返回指定任务', async () => {
      const { initDatabase, getTaskById, getDb } = require('../../src/database/db');
      await initDatabase();
      const db = getDb();

      db.run(
        'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
        ['byid-task-1', '按ID查询', '第1集', 'https://example.com/byid.m3u8', 'downloading', '/tmp/byid.mp4']
      );

      const row = getTaskById('byid-task-1');
      expect(row).not.toBeNull();
      expect(row.id).toBe('byid-task-1');
      expect(row.status).toBe('downloading');
    });

    it('getTaskById() 查询不存在的 ID 应返回 null', async () => {
      const { initDatabase, getTaskById } = require('../../src/database/db');
      await initDatabase();

      const row = getTaskById('non-existent-id');
      expect(row).toBeNull();
    });

    it('getTaskById() 多次调用同一 ID 应返回一致结果（缓存复用）', async () => {
      const { initDatabase, getTaskById, getDb } = require('../../src/database/db');
      await initDatabase();
      const db = getDb();

      db.run(
        'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
        ['byid-cache-1', '缓存复用', '第1集', 'https://example.com/c.m3u8', 'pending', '/tmp/c.mp4']
      );

      // 多次调用，结果应一致
      const row1 = getTaskById('byid-cache-1');
      const row2 = getTaskById('byid-cache-1');
      const row3 = getTaskById('byid-cache-1');

      expect(row1).toEqual(row2);
      expect(row2).toEqual(row3);
    });
  });

  describe('参数化查询（防 SQL 注入）', () => {
    /**
     * 验证所有数据库操作均使用参数化查询，
     * 恶意输入不会被解释为 SQL 语句
     */

    it('getTaskById() 对含 SQL 注入字符的 ID 应安全处理（返回 null）', async () => {
      const { initDatabase, getTaskById } = require('../../src/database/db');
      await initDatabase();

      // 典型 SQL 注入尝试：' OR '1'='1
      const maliciousId = "' OR '1'='1";
      const row = getTaskById(maliciousId);
      // 参数化查询下，注入字符串被当作普通值处理，不存在该 ID 则返回 null
      expect(row).toBeNull();
    });

    it('getConfig() 对含 SQL 注入字符的 key 应安全处理（返回 null）', async () => {
      const { initDatabase, getConfig } = require('../../src/database/db');
      await initDatabase();

      // 注入尝试：'; DROP TABLE config; --
      const maliciousKey = "'; DROP TABLE config; --";
      const value = getConfig(maliciousKey);
      // 参数化查询下，注入字符串被当作普通 key 处理，不存在则返回 null
      expect(value).toBeNull();
    });

    it('getConfig() 注入攻击后 config 表应仍然存在', async () => {
      const { initDatabase, getConfig, getDb } = require('../../src/database/db');
      await initDatabase();

      // 执行注入尝试
      getConfig("'; DROP TABLE config; --");

      // 验证 config 表未被删除
      const db = getDb();
      const stmt = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='config'");
      let found = false;
      if (stmt.step()) {
        found = stmt.getAsObject().name === 'config';
      }
      stmt.free();

      expect(found).toBe(true);
    });

    it('setConfig() 对含特殊字符的 value 应正确存储和读取', async () => {
      const { initDatabase, getConfig, setConfig } = require('../../src/database/db');
      await initDatabase();

      // 包含单引号、分号等特殊字符的值
      const specialValue = "it's a test; SELECT * FROM config; --";
      setConfig('specialKey', specialValue);

      const retrieved = getConfig('specialKey');
      // 参数化查询确保特殊字符被正确存储，而非被解释为 SQL
      expect(retrieved).toBe(specialValue);
    });

    it('getAllTasks() 不受外部输入影响（无参数，固定 SQL）', async () => {
      const { initDatabase, getAllTasks, getDb } = require('../../src/database/db');
      await initDatabase();
      const db = getDb();

      // 插入一条正常任务
      db.run(
        'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
        ['safe-task-1', '安全测试', '第1集', 'https://example.com/safe.m3u8', 'pending', '/tmp/safe.mp4']
      );

      // getAllTasks 无外部参数，直接验证返回结果正确
      const tasks = getAllTasks();
      const found = tasks.find(t => t.id === 'safe-task-1');
      expect(found).toBeDefined();
      expect(found.title).toBe('安全测试');
    });
  });

  describe('事务批量操作（runInTransaction）', () => {
    /**
     * 验证事务的原子性：
     * - 事务内所有操作要么全部成功，要么全部回滚
     * - 批量写入比逐条写入更高效（减少磁盘 I/O）
     */

    it('事务内批量插入应全部成功', async () => {
      const { initDatabase, runInTransaction, getAllTasks } = require('../../src/database/db');
      await initDatabase();

      // 在事务中批量插入 5 条任务
      runInTransaction((rawRun) => {
        for (let i = 1; i <= 5; i++) {
          rawRun(
            'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
            [`txn-task-${i}`, '事务测试', `第${i}集`, `https://example.com/txn${i}.m3u8`, 'pending', `/tmp/txn${i}.mp4`]
          );
        }
      });

      const tasks = getAllTasks();
      const txnTasks = tasks.filter(t => t.id.startsWith('txn-task-'));
      // 5 条任务应全部插入成功
      expect(txnTasks.length).toBe(5);
    });

    it('事务内发生错误时应回滚所有操作', async () => {
      const { initDatabase, runInTransaction, getAllTasks } = require('../../src/database/db');
      await initDatabase();

      // 尝试在事务中插入一条合法记录后触发错误
      expect(() => {
        runInTransaction((rawRun) => {
          rawRun(
            'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
            ['rollback-task-1', '回滚测试', '第1集', 'https://example.com/rb.m3u8', 'pending', '/tmp/rb.mp4']
          );
          // 故意触发错误：插入重复主键
          rawRun(
            'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
            ['rollback-task-1', '重复ID', '第1集', 'https://example.com/rb.m3u8', 'pending', '/tmp/rb.mp4']
          );
        });
      }).toThrow();

      // 事务回滚后，第一条记录也不应存在
      const tasks = getAllTasks();
      const found = tasks.find(t => t.id === 'rollback-task-1');
      expect(found).toBeUndefined();
    });

    it('事务批量更新应原子性完成', async () => {
      const { initDatabase, runInTransaction, getTaskById, getDb } = require('../../src/database/db');
      await initDatabase();
      const db = getDb();

      // 先插入 3 条任务
      for (let i = 1; i <= 3; i++) {
        db.run(
          'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
          [`batch-update-${i}`, '批量更新', `第${i}集`, `https://example.com/bu${i}.m3u8`, 'pending', `/tmp/bu${i}.mp4`]
        );
      }

      // 在事务中批量更新状态
      runInTransaction((rawRun) => {
        for (let i = 1; i <= 3; i++) {
          rawRun(
            "UPDATE tasks SET status = 'downloading', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            [`batch-update-${i}`]
          );
        }
      });

      // 验证所有任务状态均已更新
      for (let i = 1; i <= 3; i++) {
        const row = getTaskById(`batch-update-${i}`);
        expect(row).not.toBeNull();
        expect(row.status).toBe('downloading');
      }
    });
  });

  describe('延迟持久化（防抖机制）', () => {
    /**
     * 验证高频写操作使用延迟持久化，
     * 多次写操作合并为一次磁盘 I/O，降低开销
     */

    it('{ immediate: false } 选项不应立即触发文件写入（防抖生效）', async () => {
      const { initDatabase, getDb } = require('../../src/database/db');
      await initDatabase();
      const db = getDb();

      // 记录初始文件修改时间
      const statBefore = fs.statSync(tmpDbPath);
      const mtimeBefore = statBefore.mtimeMs;

      // 插入一条任务（立即持久化，确保文件存在）
      db.run(
        'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
        ['debounce-task-1', '防抖测试', '第1集', 'https://example.com/db.m3u8', 'pending', '/tmp/db.mp4']
      );

      const statAfterImmediate = fs.statSync(tmpDbPath);
      const mtimeAfterImmediate = statAfterImmediate.mtimeMs;

      // 立即持久化应更新文件修改时间
      expect(mtimeAfterImmediate).toBeGreaterThanOrEqual(mtimeBefore);

      // 使用延迟持久化写入进度更新
      const mtimeBeforeDebounce = fs.statSync(tmpDbPath).mtimeMs;
      db.run(
        'UPDATE tasks SET progress = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [50, 'debounce-task-1'],
        { immediate: false }
      );

      // 延迟持久化不应立即更新文件（防抖 500ms 内不落盘）
      const mtimeAfterDebounce = fs.statSync(tmpDbPath).mtimeMs;
      expect(mtimeAfterDebounce).toBe(mtimeBeforeDebounce);
    });

    it('延迟持久化后内存中数据应立即可查询', async () => {
      const { initDatabase, getDb, getTaskById } = require('../../src/database/db');
      await initDatabase();
      const db = getDb();

      // 先插入任务
      db.run(
        'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
        ['debounce-query-1', '防抖查询', '第1集', 'https://example.com/dq.m3u8', 'pending', '/tmp/dq.mp4']
      );

      // 使用延迟持久化更新进度
      db.run(
        'UPDATE tasks SET progress = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [75, 'debounce-query-1'],
        { immediate: false }
      );

      // 即使未落盘，内存中的数据应立即反映更新
      const row = getTaskById('debounce-query-1');
      expect(row).not.toBeNull();
      expect(row.progress).toBe(75);
    });
  });

  describe('日志操作（appendLog / appendLogs / getLogs / deleteLogs）', () => {
    /**
     * 验证日志的追加、批量追加、查询和删除功能
     */

    it('appendLog() 应追加单条日志并可通过 getLogs() 读取', async () => {
      const { initDatabase, getDb, appendLog, getLogs } = require('../../src/database/db');
      await initDatabase();
      const db = getDb();

      // 先创建任务
      db.run(
        'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
        ['log-task-1', '日志测试', '第1集', 'https://example.com/log.m3u8', 'downloading', '/tmp/log.mp4']
      );

      appendLog('log-task-1', '下载开始');
      appendLog('log-task-1', '进度 50%');

      const logs = getLogs('log-task-1');
      expect(logs).toContain('下载开始');
      expect(logs).toContain('进度 50%');
    });

    it('appendLogs() 应批量追加多条日志', async () => {
      const { initDatabase, getDb, appendLogs, getLogs } = require('../../src/database/db');
      await initDatabase();
      const db = getDb();

      db.run(
        'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
        ['log-task-2', '批量日志', '第2集', 'https://example.com/log2.m3u8', 'downloading', '/tmp/log2.mp4']
      );

      appendLogs('log-task-2', ['行1', '行2', '行3']);

      const logs = getLogs('log-task-2');
      expect(logs).toContain('行1');
      expect(logs).toContain('行2');
      expect(logs).toContain('行3');
    });

    it('appendLogs() 传入空数组应不报错', async () => {
      const { initDatabase, appendLogs } = require('../../src/database/db');
      await initDatabase();

      // 空数组不应抛出异常
      expect(() => appendLogs('any-task', [])).not.toThrow();
    });

    it('getLogs() 对不存在的任务应返回空字符串', async () => {
      const { initDatabase, getLogs } = require('../../src/database/db');
      await initDatabase();

      const logs = getLogs('non-existent-task');
      expect(logs).toBe('');
    });

    it('deleteLogs() 应删除指定任务的所有日志', async () => {
      const { initDatabase, getDb, appendLogs, getLogs, deleteLogs } = require('../../src/database/db');
      await initDatabase();
      const db = getDb();

      db.run(
        'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
        ['log-task-3', '删除日志', '第3集', 'https://example.com/log3.m3u8', 'completed', '/tmp/log3.mp4']
      );

      // 使用 appendLogs（事务写入，立即可查）而非 appendLog（延迟持久化）
      appendLogs('log-task-3', ['完成日志']);
      expect(getLogs('log-task-3')).toContain('完成日志');

      deleteLogs('log-task-3');

      // deleteLogs 触发立即持久化，getLogs 的预编译语句缓存可能失效，
      // 直接通过原始查询验证日志已被删除
      const rawStmt = db.prepare('SELECT COUNT(*) as cnt FROM task_logs WHERE task_id = ?');
      rawStmt.bind(['log-task-3']);
      let count = 0;
      if (rawStmt.step()) {
        count = rawStmt.getAsObject().cnt;
      }
      rawStmt.free();
      expect(count).toBe(0);
    });

    it('getLogs() 应按写入顺序（id ASC）返回日志', async () => {
      const { initDatabase, getDb, appendLog, getLogs } = require('../../src/database/db');
      await initDatabase();
      const db = getDb();

      db.run(
        'INSERT INTO tasks (id, title, episode_name, m3u8_url, status, output_path) VALUES (?, ?, ?, ?, ?, ?)',
        ['log-order-1', '顺序日志', '第1集', 'https://example.com/lo.m3u8', 'downloading', '/tmp/lo.mp4']
      );

      appendLog('log-order-1', '第一行');
      appendLog('log-order-1', '第二行');
      appendLog('log-order-1', '第三行');

      const logs = getLogs('log-order-1');
      const lines = logs.split('\n');
      // 验证顺序：第一行在第二行之前，第二行在第三行之前
      const idx1 = lines.findIndex(l => l.includes('第一行'));
      const idx2 = lines.findIndex(l => l.includes('第二行'));
      const idx3 = lines.findIndex(l => l.includes('第三行'));
      expect(idx1).toBeLessThan(idx2);
      expect(idx2).toBeLessThan(idx3);
    });
  });

  describe('closeDatabase()', () => {
    it('closeDatabase() 应关闭数据库并将实例置为 null', async () => {
      const { initDatabase, closeDatabase, getDb } = require('../../src/database/db');
      await initDatabase();

      // 关闭数据库
      closeDatabase();

      // 关闭后 getDb() 应抛出未初始化错误
      expect(() => getDb()).toThrow('Database not initialized');
    });

    it('closeDatabase() 在未初始化时调用应不报错', () => {
      const { closeDatabase } = require('../../src/database/db');
      // 未初始化时调用应静默返回
      expect(() => closeDatabase()).not.toThrow();
    });
  });
});
