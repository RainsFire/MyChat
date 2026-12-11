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
