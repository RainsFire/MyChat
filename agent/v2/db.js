/**
 * v2 Agent 的 SQLite 数据库（~/.mychat/agent-v2.db）
 *
 * 用 PRAGMA user_version 做顺序迁移。各模块（channel、sessions、approvals…）只通过这里拿 db。
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const MIGRATIONS = [
  // 1: 可靠送达（5.3）
  `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE outbox (
    seq  INTEGER PRIMARY KEY,
    ts   INTEGER NOT NULL,
    sid  TEXT,
    body TEXT NOT NULL
  );
  CREATE TABLE seen_cids (cid TEXT PRIMARY KEY, ts INTEGER NOT NULL);
  CREATE INDEX seen_cids_ts ON seen_cids(ts);
  `,
  // 2: 审批（4.4 / 11.6）、"总是允许"规则（4.2）、会话索引与持久化输入队列（4.5）、费用（4.6）
  `
  CREATE TABLE approvals (
    req_id      TEXT PRIMARY KEY,
    sid         TEXT NOT NULL,
    kind        TEXT NOT NULL,          -- permission | question
    tool_name   TEXT NOT NULL,
    input       TEXT NOT NULL,
    input_hash  TEXT NOT NULL,
    suggestions TEXT NOT NULL,
    created_at  INTEGER NOT NULL,
    expires_at  INTEGER NOT NULL,
    state       TEXT NOT NULL           -- PENDING | ALLOWED | DENIED | TIMED_OUT | CANCELLED | ORPHANED
  );
  CREATE INDEX approvals_state ON approvals(state);
  CREATE TABLE allow_rules (cwd TEXT NOT NULL, rule TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (cwd, rule));
  CREATE TABLE sessions (
    sid                   TEXT PRIMARY KEY,
    sdk_session_id        TEXT,
    title                 TEXT,
    cwd                   TEXT NOT NULL,
    model                 TEXT NOT NULL,
    mode                  TEXT NOT NULL,
    sandbox               INTEGER NOT NULL DEFAULT 0,
    created_at            INTEGER NOT NULL,
    last_active_at        INTEGER NOT NULL,
    cost_usd              REAL NOT NULL DEFAULT 0,
    last_query_total_usd  REAL NOT NULL DEFAULT 0,
    crash_count           INTEGER NOT NULL DEFAULT 0,
    failed                INTEGER NOT NULL DEFAULT 0,
    running_turn          TEXT              -- 进行中的一轮 {turnId, cids}，Agent 重启后据此补发 agent_restarted
  );
  CREATE TABLE input_queue (
    n           INTEGER PRIMARY KEY AUTOINCREMENT,
    cid         TEXT NOT NULL UNIQUE,
    sid         TEXT NOT NULL,
    text        TEXT NOT NULL,
    attachments TEXT NOT NULL,
    created_at  INTEGER NOT NULL
  );
  CREATE TABLE cost_days (day TEXT PRIMARY KEY, cost_usd REAL NOT NULL DEFAULT 0, limit_override REAL);
  `,
  // 3: 设置文件确认（3.10 / 11.10）
  `
  CREATE TABLE settings_trust (
    path       TEXT PRIMARY KEY,
    sha256     TEXT NOT NULL,
    trusted    INTEGER NOT NULL,
    decided_at INTEGER NOT NULL
  );
  `,
];

/**
 * @param {string} file 数据库路径；':memory:' 用于测试
 * @returns {import('better-sqlite3').Database & {epoch: string}}
 */
function openDb(file) {
  if (file !== ':memory:') {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  }
  const db = new Database(file);
  if (file !== ':memory:') {
    db.pragma('journal_mode = WAL');
    for (const f of [file, `${file}-wal`, `${file}-shm`]) {
      try { fs.chmodSync(f, 0o600); } catch (e) { /* 还没创建 */ }
    }
  }
  db.pragma('synchronous = NORMAL');

  const current = db.pragma('user_version', { simple: true });
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }

  // agentEpoch：数据库首次创建时生成（5.3），之后不变
  let row = db.prepare("SELECT value FROM meta WHERE key = 'epoch'").get();
  if (!row) {
    const epoch = crypto.randomBytes(16).toString('hex');
    db.prepare("INSERT INTO meta (key, value) VALUES ('epoch', ?)").run(epoch);
    row = { value: epoch };
  }
  db.epoch = row.value;
  return db;
}

function getMeta(db, key, fallback = null) {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
  return row ? JSON.parse(row.value) : fallback;
}

function setMeta(db, key, value) {
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
}

module.exports = { openDb, getMeta, setMeta, MIGRATIONS };
