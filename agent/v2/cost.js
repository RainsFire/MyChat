/**
 * 费用控制（CostGuard，设计文档 4.6）
 *
 * - "当日"按 Mac 的时区，以 Agent 时钟为准
 * - 本轮费用按本轮结束时所在的那一天计入
 * - 当日上限默认 $5（D8），budget_override 只对当天有效
 */

const { realClock } = require('./clock');

const DEFAULT_LIMIT_USD = 5;

function dayKey(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

class CostGuard {
  /**
   * @param {object} opts
   * @param {import('better-sqlite3').Database} opts.db
   * @param {number} [opts.limitUsd]
   * @param {object} [opts.clock]
   */
  constructor({ db, limitUsd = DEFAULT_LIMIT_USD, clock = realClock }) {
    this.db = db;
    this.defaultLimit = limitUsd;
    this.clock = clock;
    this.q = {
      get: db.prepare('SELECT cost_usd, limit_override FROM cost_days WHERE day = ?'),
      add: db.prepare('INSERT INTO cost_days (day, cost_usd) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET cost_usd = cost_usd + excluded.cost_usd'),
      override: db.prepare('INSERT INTO cost_days (day, cost_usd, limit_override) VALUES (?, 0, ?) ON CONFLICT(day) DO UPDATE SET limit_override = excluded.limit_override'),
    };
  }

  today() {
    return dayKey(this.clock.now());
  }

  _row() {
    return this.q.get.get(this.today()) || { cost_usd: 0, limit_override: null };
  }

  dayCost() {
    return this._row().cost_usd;
  }

  dayLimit() {
    const r = this._row();
    return r.limit_override ?? this.defaultLimit;
  }

  remaining() {
    return Math.max(0, this.dayLimit() - this.dayCost());
  }

  exceeded() {
    return this.dayCost() >= this.dayLimit();
  }

  /** 本轮结束时调用，计入当天 */
  add(usd) {
    if (usd > 0) this.q.add.run(this.today(), usd);
  }

  /** 临时提高当天上限（App 已二次确认） */
  override(newLimitUsd) {
    if (typeof newLimitUsd !== 'number' || !Number.isFinite(newLimitUsd) || newLimitUsd <= 0 || newLimitUsd > 1000) {
      throw new Error('invalid limit');
    }
    this.q.override.run(this.today(), newLimitUsd);
  }
}

module.exports = { CostGuard, dayKey, DEFAULT_LIMIT_USD };
