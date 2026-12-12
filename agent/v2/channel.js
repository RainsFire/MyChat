/**
 * 可靠送达（设计文档 5.2 / 5.3）
 *
 * Agent → App
 *   - 持久事件：分配 seq，明文存 outbox，发送时才用当前连接的密钥加密；App ack 后删除。
 *   - assistant_delta：分配 seq，但不入 outbox，断线就丢。Agent 记住每个未写完文本块到目前为止的全文，
 *     重连时发一条 assistant_block 快照（final=false）。App 对快照整块替换，所以**重放时不再补发增量**
 *     （同时补发增量和快照会重复文本），设计中的增量环形缓冲区因此不需要（文档 10.4 DV-3）。
 *   - status：不带 seq，只发最新的一条；重连时每个会话补发一次最新状态。
 *   - outbox 上限 10,000 条或 7 天，超出时丢弃最旧的，重连时用 gap 告诉 App。
 *
 * App → Agent
 *   - 带 cid 的消息按 cid 去重（最近 1,000 个，持久化），处理后回 received。
 */

const { getMeta, setMeta } = require('./db');
const { realClock } = require('./clock');

const OUTBOX_MAX_ROWS = 10000;
const OUTBOX_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const CID_KEEP = 1000;
/** seq 按块预留：每 1,000 个才写一次数据库（避免每个增量都写盘，F5）；重启后从预留上限继续，不会复用 App 见过的 seq */
const SEQ_RESERVE = 1000;
const NO_CID_TYPES = new Set(['ack', 'resume', 'ping', 'pong']);

class Channel {
  /**
   * @param {object} opts
   * @param {import('better-sqlite3').Database & {epoch: string}} opts.db
   * @param {(msg: object) => void} opts.onMessage 去重后的 App 业务消息
   * @param {object} [opts.clock]
   * @param {object} [opts.log]
   * @param {object} [opts.limits] 测试用：{maxRows, maxAgeMs}
   */
  constructor({ db, onMessage, clock = realClock, log = console, limits = {} }) {
    this.db = db;
    this.epoch = db.epoch;
    this.onMessage = onMessage;
    this.clock = clock;
    this.log = log;
    this.maxRows = limits.maxRows ?? OUTBOX_MAX_ROWS;
    this.maxAgeMs = limits.maxAgeMs ?? OUTBOX_MAX_AGE_MS;
    this.link = null;

    // 重启后从上次预留的上限继续
    this.headSeq = getMeta(db, 'seqReserved', 0);
    this.seqReserved = this.headSeq;
    /** 被丢弃的事件区间，App 确认越过 toSeq 之前一直保留 */
    this.gap = getMeta(db, 'gap', null);
    /** 未写完的文本块：key = `${turnId}:${blockNo}` → {sid, turnId, blockNo, text, seq} */
    this.openBlocks = new Map();
    /** 每个会话最新的 status */
    this.latestStatus = new Map();

    this.q = {
      insert: db.prepare('INSERT INTO outbox (seq, ts, sid, body) VALUES (?, ?, ?, ?)'),
      after: db.prepare('SELECT seq, body FROM outbox WHERE seq > ? ORDER BY seq'),
      ack: db.prepare('DELETE FROM outbox WHERE seq <= ?'),
      count: db.prepare('SELECT COUNT(*) AS n FROM outbox'),
      oldest: db.prepare('SELECT seq, ts, sid FROM outbox ORDER BY seq LIMIT ?'),
      expired: db.prepare('SELECT seq, sid FROM outbox WHERE ts < ? ORDER BY seq'),
      delUpTo: db.prepare('DELETE FROM outbox WHERE seq <= ?'),
      cidGet: db.prepare('SELECT 1 FROM seen_cids WHERE cid = ?'),
      cidPut: db.prepare('INSERT OR IGNORE INTO seen_cids (cid, ts) VALUES (?, ?)'),
      cidTrim: db.prepare('DELETE FROM seen_cids WHERE cid NOT IN (SELECT cid FROM seen_cids ORDER BY ts DESC, rowid DESC LIMIT ?)'),
    };
  }

  attach(link) {
    this.link = link;
  }

  get live() {
    return Boolean(this.link && this.link.ready);
  }

  _nextSeq() {
    this.headSeq++;
    if (this.headSeq > this.seqReserved) {
      this.seqReserved = this.headSeq + SEQ_RESERVE - 1;
      setMeta(this.db, 'seqReserved', this.seqReserved);
    }
    return this.headSeq;
  }

  // ------------------------------------------------------------ Agent → App

  /**
   * 发出事件。type 决定持久 / 临时。
   * @param {object} event 至少有 type；sid 可选
   * @returns {number|null} 分配的 seq（status 返回 null）
   */
  emit(event) {
    const base = { v: 2, sid: event.sid ?? null, ...event };

    if (base.type === 'status') {
      if (base.sid) this.latestStatus.set(base.sid, base);
      if (this.live) this.link.sendInner({ ...base, ts: this.clock.now() });
      return null;
    }

    if (base.type === 'assistant_delta') {
      const seq = this._nextSeq();
      const key = `${base.turnId}:${base.blockNo}`;
      const blk = this.openBlocks.get(key) || { sid: base.sid, turnId: base.turnId, blockNo: base.blockNo, text: '' };
      blk.text += base.text;
      blk.seq = seq;
      this.openBlocks.set(key, blk);
      if (this.live) this.link.sendInner({ ...base, seq, ts: this.clock.now() });
      return seq;
    }

    if (base.type === 'assistant_block' && base.final) {
      this.openBlocks.delete(`${base.turnId}:${base.blockNo}`);
    }
    if (base.type === 'turn_complete') {
      // 本轮结束：没有收到 final 的块也不再是"未写完"
      for (const [k, b] of this.openBlocks) if (b.turnId === base.turnId) this.openBlocks.delete(k);
    }

    const now = this.clock.now();
    const msg = this.db.transaction(() => {
      const seq = this._nextSeq();
      const m = { ...base, seq, ts: now };
      this.q.insert.run(seq, now, m.sid, JSON.stringify(m));
      this._prune(now);
      return m;
    })();
    if (this.live) this.link.sendInner(msg);
    return msg.seq;
  }

  /**
   * 临时消息：不分配 seq、不入 outbox，只在当前连接可用时发送（例如更新包分块）。
   * @returns {boolean} 是否已发出
   */
  emitTransient(event) {
    if (!this.live) return false;
    this.link.sendInner({ v: 2, sid: null, ...event, ts: this.clock.now() });
    return true;
  }

  _recordGap(rows) {
    if (rows.length === 0) return;
    const from = rows[0].seq;
    const to = rows[rows.length - 1].seq;
    const sids = new Set(this.gap ? this.gap.sids : []);
    for (const r of rows) if (r.sid) sids.add(r.sid);
    this.gap = { fromSeq: this.gap ? Math.min(this.gap.fromSeq, from) : from, toSeq: Math.max(this.gap ? this.gap.toSeq : 0, to), sids: [...sids] };
    setMeta(this.db, 'gap', this.gap);
    this.log.warn?.(`[CHAN] outbox 超限，丢弃 seq ${from}..${to}`);
  }

  _prune(now) {
    const expired = this.q.expired.all(now - this.maxAgeMs);
    if (expired.length) {
      this._recordGap(expired);
      this.q.delUpTo.run(expired[expired.length - 1].seq);
    }
    const over = this.q.count.get().n - this.maxRows;
    if (over > 0) {
      const rows = this.q.oldest.all(over);
      this._recordGap(rows);
      this.q.delUpTo.run(rows[rows.length - 1].seq);
    }
  }

  /** 当前 outbox 中的 seq 列表（测试用） */
  outboxSeqs() {
    return this.db.prepare('SELECT seq FROM outbox ORDER BY seq').all().map((r) => r.seq);
  }

  // ------------------------------------------------------------ 重连

  /**
   * PeerLink 在 PEER_RESUMING 收到 resume 时调用
   */
  onResume(msg, link) {
    this.link = link;
    const now = this.clock.now();
    this.db.transaction(() => this._prune(now))();

    const sameEpoch = msg.epoch === this.epoch;
    let lastSeq = Number.isInteger(msg.lastSeq) && msg.lastSeq >= 0 && msg.lastSeq <= this.headSeq ? msg.lastSeq : 0;
    if (!sameEpoch) {
      // 数据库重置或换了 Mac：先告诉 App 清零，再把 outbox 全部作为新事件发出（保证挂起审批等不丢，DV-4）
      link.sendInner({ v: 2, type: 'resume_done', sid: null, headSeq: this.headSeq, epoch: this.epoch, reset: true, ts: now });
      lastSeq = 0;
    }

    const out = [];
    if (this.gap && this.gap.toSeq > lastSeq) {
      out.push({ seq: this.gap.fromSeq - 0.5, msg: { v: 2, type: 'gap', sid: null, fromSeq: Math.max(this.gap.fromSeq, lastSeq + 1), toSeq: this.gap.toSeq, sids: this.gap.sids } });
    }
    for (const r of this.q.after.all(lastSeq)) out.push({ seq: r.seq, msg: JSON.parse(r.body) });
    // 未写完的块：一律发快照（App 整块替换，幂等），排在该块最后一个增量的位置
    for (const b of this.openBlocks.values()) {
      out.push({ seq: b.seq, msg: { v: 2, type: 'assistant_block', sid: b.sid, turnId: b.turnId, blockNo: b.blockNo, text: b.text, final: false, seq: b.seq, ts: now } });
    }
    out.sort((a, b) => a.seq - b.seq);

    for (const { msg: m } of out) {
      if (!link.sendInner(m)) return; // 连接在重放中断开
      link.touchResume();
    }
    if (sameEpoch) {
      link.sendInner({ v: 2, type: 'resume_done', sid: null, headSeq: this.headSeq, epoch: this.epoch, reset: false, ts: now });
    }
    link.markReady();
    for (const st of this.latestStatus.values()) link.sendInner({ ...st, ts: now });
  }

  // ------------------------------------------------------------ App → Agent

  /**
   * PeerLink 在 PEER_READY 收到内层消息时调用
   */
  onIncoming(msg) {
    if (msg.type === 'ack') {
      if (Number.isInteger(msg.upTo) && msg.upTo >= 0 && msg.upTo <= this.headSeq) {
        this.q.ack.run(msg.upTo);
        if (this.gap && msg.upTo >= this.gap.toSeq) {
          this.gap = null;
          setMeta(this.db, 'gap', null);
        }
      }
      return;
    }
    if (NO_CID_TYPES.has(msg.type)) return;

    const cid = msg.cid;
    if (typeof cid !== 'string' || cid.length === 0 || cid.length > 64) {
      this.emit({ type: 'error', code: 'invalid_request', message: 'missing cid', sid: null });
      return;
    }
    if (this.q.cidGet.get(cid)) {
      // 重复（RL-12）：只再确认一次
      this.emit({ type: 'received', cid });
      return;
    }
    // 记录 cid 和处理器的同步持久化（例如写入输入队列）放在同一事务里：
    // 崩溃时要么都没发生（App 重发后正常处理），要么都已落盘（App 重发后只回 received）
    try {
      this.db.transaction(() => {
        this.q.cidPut.run(cid, this.clock.now());
        this.q.cidTrim.run(CID_KEEP);
        this.onMessage(msg);
      })();
    } catch (e) {
      this.log.error?.(`[CHAN] 处理 ${msg.type} 出错: ${e.stack}`);
      this.emit({ type: 'error', code: 'internal', message: e.message, cid, sid: msg.sid ?? null });
      return;
    }
    this.emit({ type: 'received', cid });
  }
}

module.exports = { Channel, OUTBOX_MAX_ROWS, OUTBOX_MAX_AGE_MS, CID_KEEP, SEQ_RESERVE };
