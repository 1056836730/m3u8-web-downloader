CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  episode_name TEXT NOT NULL,
  m3u8_url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  progress REAL DEFAULT 0,
  speed TEXT DEFAULT '',
  eta INTEGER DEFAULT 0,
  output_path TEXT NOT NULL,
  error_message TEXT,
  group_id TEXT DEFAULT '',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 单列索引：按状态查询（如查询所有 downloading 任务）
CREATE INDEX IF NOT EXISTS idx_status ON tasks(status);

-- 单列索引：按创建时间倒序排列（getTasks 主查询）
CREATE INDEX IF NOT EXISTS idx_created_at ON tasks(created_at DESC);

-- 复合索引：同时按状态过滤 + 创建时间排序（覆盖 initialize/shutdown 中的 WHERE status IN (...) ORDER BY created_at 场景）
CREATE INDEX IF NOT EXISTS idx_status_created_at ON tasks(status, created_at DESC);

-- 复合索引：按状态 + updated_at 排序，加速进度轮询场景
CREATE INDEX IF NOT EXISTS idx_status_updated_at ON tasks(status, updated_at DESC);

CREATE TABLE IF NOT EXISTS config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- 预置默认最大并发数为 3
INSERT OR IGNORE INTO config (key, value) VALUES ('maxConcurrent', '3');
-- downloadDir 初始值不预置，启动时从环境变量读取；用户通过 PUT /api/config 修改后写入此表
-- 读取优先级：数据库 config 表 > DOWNLOAD_DIR 环境变量 > 默认值 '/downloads'

-- 任务日志表：存储每个任务的 FFmpeg 输出日志
-- 日志在任务删除前一直保留（需求 9.4）
CREATE TABLE IF NOT EXISTS task_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 按 task_id 建立索引，加速日志查询
CREATE INDEX IF NOT EXISTS idx_task_logs_task_id ON task_logs(task_id);
