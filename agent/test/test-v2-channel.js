/**
 * v2 可靠送达测试（设计文档 5.3，9.3 的 RL 用例，SM-16）
 *
 * 用一个模拟 App 端（按 seq 去重、增量追加、快照整块替换）检查最终文本完整且不重复。
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { openDb } = require('../v2/db');
const { Channel, CID_KEEP, SEQ_RESERVE } = require('../v2/channel');
const { FakeClock } = require('../v2/clock');

let passed = 0;
let failed = 0;
const results = [];

async function test(name, fn) {
  try {
    await fn();
    passed++;
    results.push(`  ✓ ${name}`);
  } catch (e) {
    failed++;
    results.push(`  ✗ ${name}: ${e.stack.split('\n').slice(0, 2).join(' | ')}`);
  }
}

const quiet = { info() {}, warn() {}, error() {} };
const DAY = 24 * 3600 * 1000;

/** 模拟 PeerLink：ready 由测试控制，发出的内层消息交给模拟 App */
class FakeLink {
  constructor(app) {
    this.app = app;
    this.ready = false;
    this.up = true;
    this.touches = 0;
  }
  sendInner(m) {
    if (!this.up) return false;
    this.app.receive(JSON.parse(JSON.stringify(m)));
    return true;
  }
  touchResume() { this.touches++; }
  markReady() { this.ready = true; }
}

/** 模拟 App：持久化 lastSeq/epoch，按 seq 去重，组装文本块 */
class FakeApp {
  constructor() {
    this.lastSeq = 0;
    this.epoch = null;
    this.blocks = new Map(); // `${turnId}:${blockNo}` → text
    this.events = []; // 应用过的持久事件
    this.raw = []; // 收到的全部消息
    this.gaps = [];
    this.resets = 0;
  }
  receive(m) {
    this.raw.push(m);
    if (m.type === 'resume_done') {
      if (m.reset) {
        this.resets++;
        this.lastSeq = 0;
        this.blocks.clear();
      }
      this.epoch = m.epoch;
      return;
    }
    if (m.type === 'gap') {
      this.gaps.push(m);
      return;
    }
    if (m.type === 'status' || m.type === 'pong') return;
    if (m.seq <= this.lastSeq && m.type !== 'assistant_block') return; // 去重
    const key = `${m.turnId}:${m.blockNo}`;
    if (m.type === 'assistant_delta') {
      this.blocks.set(key, (this.blocks.get(key) || '') + m.text);
    } else if (m.type === 'assistant_block') {
      this.blocks.set(key, m.text); // 整块替换
    } else {
      this.events.push(m);
    }
    this.lastSeq = Math.max(this.lastSeq, m.seq);
  }
  resumeMsg() {
    return { v: 2, type: 'resume', lastSeq: this.lastSeq, epoch: this.epoch };
  }
}

function setup({ file = ':memory:', limits, clock = new FakeClock() } = {}) {
  const db = openDb(file);
  const handled = [];
  const ch = new Channel({ db, clock, log: quiet, limits, onMessage: (m) => handled.push(m) });
  const app = new FakeApp();
  const link = new FakeLink(app);
  ch.attach(link);
  return { db, ch, app, link, clock, handled };
}

function connect(ctx) {
  ctx.link = new FakeLink(ctx.app);
  ctx.ch.onResume(ctx.app.resumeMsg(), ctx.link);
  return ctx.link;
}

function disconnect(ctx) {
  ctx.link.up = false;
  ctx.link.ready = false;
}

function stream(ctx, text, { sid = 's1', turnId = 't1', blockNo = 1 } = {}) {
  for (const ch of text) ctx.ch.emit({ type: 'assistant_delta', sid, turnId, blockNo, text: ch });
}

function tmpFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mychat-ch-')), 'agent-v2.db');
}

async function run() {
  console.log('\n=== v2 可靠送达测试 ===\n');

  await test('首次连接：resume_done(epoch 不同 → reset)，之后 ready', async () => {
    const ctx = setup();
    connect(ctx);
    assert.ok(ctx.link.ready);
    const done = ctx.app.raw.find((m) => m.type === 'resume_done');
    assert.strictEqual(done.reset, true);
    assert.strictEqual(ctx.app.epoch, ctx.db.epoch);
    // 第二次连接 epoch 相同：reset=false
    disconnect(ctx);
    connect(ctx);
    assert.strictEqual(ctx.app.raw.filter((m) => m.type === 'resume_done').pop().reset, false);
  });

  await test('RL-01 500 个增量：按顺序，最终文本完全一致', async () => {
    const ctx = setup();
    connect(ctx);
    const text = 'x'.repeat(250) + 'y'.repeat(250);
    stream(ctx, text);
    assert.strictEqual(ctx.app.blocks.get('t1:1'), text);
    const seqs = ctx.app.raw.filter((m) => m.type === 'assistant_delta').map((m) => m.seq);
    assert.deepStrictEqual(seqs, [...seqs].sort((a, b) => a - b));
  });

  await test('RL-02 第 200 个增量时断开，之后重连：文本完整、不重复', async () => {
    const ctx = setup();
    connect(ctx);
    const text = Array.from({ length: 500 }, (_, i) => String.fromCharCode(97 + (i % 26))).join('');
    stream(ctx, text.slice(0, 200));
    disconnect(ctx);
    stream(ctx, text.slice(200, 300));
    connect(ctx);
    stream(ctx, text.slice(300));
    assert.strictEqual(ctx.app.blocks.get('t1:1'), text);
  });

  await test('RL-03 断开期间 3,000 个增量：收到 assistant_block 快照，文本完整', async () => {
    const ctx = setup();
    connect(ctx);
    stream(ctx, 'a'.repeat(10));
    disconnect(ctx);
    stream(ctx, 'b'.repeat(3000));
    const before = ctx.app.raw.length;
    connect(ctx);
    const replay = ctx.app.raw.slice(before);
    assert.ok(replay.some((m) => m.type === 'assistant_block' && m.final === false));
    assert.ok(!replay.some((m) => m.type === 'assistant_delta'), '重放不补发增量');
    stream(ctx, 'c');
    assert.strictEqual(ctx.app.blocks.get('t1:1'), 'a'.repeat(10) + 'b'.repeat(3000) + 'c');
  });

  await test('RL-04 turn_complete 刚发出就断开：重连后不重复', async () => {
    const ctx = setup();
    connect(ctx);
    stream(ctx, 'hi');
    ctx.ch.emit({ type: 'assistant_block', sid: 's1', turnId: 't1', blockNo: 1, text: 'hi', final: true });
    ctx.ch.emit({ type: 'turn_complete', sid: 's1', turnId: 't1', outcome: 'completed' });
    disconnect(ctx); // App 没来得及 ack
    connect(ctx);
    assert.strictEqual(ctx.app.events.filter((e) => e.type === 'turn_complete').length, 1);
    assert.strictEqual(ctx.app.blocks.get('t1:1'), 'hi');
  });

  await test('RL-06 换新连接后重放：事件通过新连接发出', async () => {
    const ctx = setup();
    connect(ctx);
    disconnect(ctx);
    ctx.ch.emit({ type: 'tool_start', sid: 's1', turnId: 't1', toolUseId: 'u1', name: 'Bash' });
    const oldLink = ctx.link;
    const newLink = connect(ctx);
    assert.notStrictEqual(oldLink, newLink);
    assert.strictEqual(ctx.app.events.filter((e) => e.type === 'tool_start').length, 1);
  });

  await test('RL-07 有未确认事件时重启 Agent：从 SQLite 恢复并重放', async () => {
    const file = tmpFile();
    const a = setup({ file });
    connect(a);
    disconnect(a);
    a.ch.emit({ type: 'permission_request', sid: 's1', reqId: 'r1' });
    a.ch.emit({ type: 'turn_complete', sid: 's1', turnId: 't1', outcome: 'completed' });
    const epoch = a.db.epoch;
    a.db.close();

    const db = openDb(file);
    assert.strictEqual(db.epoch, epoch, 'epoch 在重启后不变');
    const ch = new Channel({ db, clock: new FakeClock(), log: quiet, onMessage: () => {} });
    const link = new FakeLink(a.app);
    ch.onResume(a.app.resumeMsg(), link);
    assert.deepStrictEqual(a.app.events.map((e) => e.type).slice(-2), ['permission_request', 'turn_complete']);
    assert.strictEqual(a.app.raw.filter((m) => m.type === 'resume_done').pop().reset, false);
    // seq 继续递增，不回退
    const s = ch.emit({ type: 'tool_start', sid: 's1' });
    assert.ok(s > a.app.lastSeq - 1);
    db.close();
  });

  await test('RL-08 100 个持久事件，ack 到 60：outbox 只剩 61–100', async () => {
    const ctx = setup();
    for (let i = 0; i < 100; i++) ctx.ch.emit({ type: 'tool_result', sid: 's1', toolUseId: `u${i}` });
    ctx.ch.onIncoming({ type: 'ack', upTo: 60 });
    const seqs = ctx.ch.outboxSeqs();
    assert.strictEqual(seqs.length, 40);
    assert.strictEqual(seqs[0], 61);
    assert.strictEqual(seqs[39], 100);
  });

  await test('非法 ack（越过 headSeq、非整数）被忽略', async () => {
    const ctx = setup();
    for (let i = 0; i < 5; i++) ctx.ch.emit({ type: 'tool_result', sid: 's1' });
    ctx.ch.onIncoming({ type: 'ack', upTo: 999 });
    ctx.ch.onIncoming({ type: 'ack', upTo: '3' });
    assert.strictEqual(ctx.ch.outboxSeqs().length, 5);
  });

  await test('RL-09 10,001 条未确认事件：收到 gap（带 sids），其余正常重放', async () => {
    const ctx = setup();
    connect(ctx);
    disconnect(ctx);
    ctx.ch.emit({ type: 'tool_result', sid: 'sA' });
    for (let i = 0; i < 10000; i++) ctx.ch.emit({ type: 'tool_result', sid: 'sB' });
    assert.strictEqual(ctx.ch.outboxSeqs().length, 10000);
    const before = ctx.app.events.length;
    connect(ctx);
    assert.strictEqual(ctx.app.gaps.length, 1);
    assert.deepStrictEqual(ctx.app.gaps[0].sids, ['sA']);
    assert.strictEqual(ctx.app.events.length - before, 10000);
    // ack 越过 gap 后不再报告
    ctx.ch.onIncoming({ type: 'ack', upTo: ctx.ch.headSeq });
    disconnect(ctx);
    connect(ctx);
    assert.strictEqual(ctx.app.gaps.length, 1);
  });

  await test('RL-13 断开 8 天：超过 7 天的事件以 gap 告知，其余正常重放', async () => {
    const clock = new FakeClock();
    const ctx = setup({ clock });
    connect(ctx);
    disconnect(ctx);
    ctx.ch.emit({ type: 'tool_result', sid: 'old' });
    clock.advance(8 * DAY);
    ctx.ch.emit({ type: 'tool_result', sid: 'new' });
    const before = ctx.app.events.length;
    connect(ctx);
    assert.deepStrictEqual(ctx.app.gaps.map((g) => g.sids), [['old']]);
    assert.deepStrictEqual(ctx.app.events.slice(before).map((e) => e.sid), ['new']);
  });

  await test('RL-12 重复的 cid：只处理一次，每次都回 received', async () => {
    const ctx = setup();
    connect(ctx);
    const m = { v: 2, type: 'user_message', cid: 'c-1', sid: 's1', text: 'hi' };
    ctx.ch.onIncoming(m);
    ctx.ch.onIncoming(m);
    assert.strictEqual(ctx.handled.length, 1);
    assert.strictEqual(ctx.app.events.filter((e) => e.type === 'received' && e.cid === 'c-1').length, 2);
  });

  await test('cid 去重在 Agent 重启后仍然有效，只保留最近 1,000 个', async () => {
    const file = tmpFile();
    const a = setup({ file });
    for (let i = 0; i < CID_KEEP + 5; i++) a.ch.onIncoming({ type: 'x', cid: `c${i}` });
    a.db.close();
    const db = openDb(file);
    assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM seen_cids').get().n, CID_KEEP);
    const handled = [];
    const ch = new Channel({ db, clock: new FakeClock(), log: quiet, onMessage: (m) => handled.push(m) });
    ch.onIncoming({ type: 'x', cid: `c${CID_KEEP + 4}` });
    assert.strictEqual(handled.length, 0);
    db.close();
  });

  await test('处理器抛错：cid 不记录（可重试），回 error(internal)', async () => {
    const ctx = setup();
    let fail = true;
    ctx.ch.onMessage = () => { if (fail) throw new Error('boom'); };
    connect(ctx);
    ctx.ch.onIncoming({ type: 'x', cid: 'c-err' });
    assert.strictEqual(ctx.app.events.pop().code, 'internal');
    fail = false;
    ctx.ch.onIncoming({ type: 'x', cid: 'c-err' });
    assert.strictEqual(ctx.app.events.pop().type, 'received');
  });

  await test('缺少 cid 的业务消息：error(invalid_request)，不交给处理器', async () => {
    const ctx = setup();
    connect(ctx);
    ctx.ch.onIncoming({ type: 'user_message', text: 'x' });
    assert.strictEqual(ctx.handled.length, 0);
    assert.strictEqual(ctx.app.events.pop().code, 'invalid_request');
  });

  await test('RL-16 重放顺序：outbox 与快照按 seq 合并，resume_done 最后，之后才是实时事件', async () => {
    const ctx = setup();
    connect(ctx);
    disconnect(ctx);
    ctx.ch.emit({ type: 'turn_start', sid: 's1', turnId: 't2' });
    stream(ctx, 'abc', { turnId: 't2' });
    ctx.ch.emit({ type: 'tool_start', sid: 's1', turnId: 't2', toolUseId: 'u' });
    const before = ctx.app.raw.length;
    connect(ctx);
    ctx.ch.emit({ type: 'tool_result', sid: 's1', toolUseId: 'u' });
    const types = ctx.app.raw.slice(before).map((m) => m.type);
    assert.deepStrictEqual(types, ['turn_start', 'assistant_block', 'tool_start', 'resume_done', 'tool_result']);
    const seqs = ctx.app.raw.slice(before).filter((m) => m.seq).map((m) => m.seq);
    assert.deepStrictEqual(seqs, [...seqs].sort((a, b) => a - b));
  });

  await test('RL-17 epoch 变化：resume_done(reset=true) 先发，再补发全部 outbox（挂起审批不丢）', async () => {
    const ctx = setup();
    connect(ctx);
    disconnect(ctx);
    ctx.ch.emit({ type: 'permission_request', sid: 's1', reqId: 'r9' });
    ctx.app.epoch = 'some-other-mac';
    ctx.app.lastSeq = 999;
    const before = ctx.app.raw.length;
    connect(ctx);
    const replay = ctx.app.raw.slice(before);
    assert.strictEqual(replay[0].type, 'resume_done');
    assert.strictEqual(replay[0].reset, true);
    assert.ok(ctx.app.events.some((e) => e.reqId === 'r9'));
  });

  await test('status：不带 seq、不入 outbox；重连后每个会话补发最新的一条', async () => {
    const ctx = setup();
    connect(ctx);
    disconnect(ctx);
    ctx.ch.emit({ type: 'status', sid: 's1', state: 'RUNNING' });
    ctx.ch.emit({ type: 'status', sid: 's1', state: 'IDLE' });
    assert.strictEqual(ctx.ch.outboxSeqs().length, 0);
    const before = ctx.app.raw.length;
    connect(ctx);
    const st = ctx.app.raw.slice(before).filter((m) => m.type === 'status');
    assert.strictEqual(st.length, 1);
    assert.strictEqual(st[0].state, 'IDLE');
    assert.strictEqual(st[0].seq, undefined);
  });

  await test('SM-16 手机离线期间产生的事件全部进入 outbox，重连后重放', async () => {
    const ctx = setup();
    disconnect(ctx);
    ctx.ch.emit({ type: 'turn_start', sid: 's1', turnId: 't1' });
    stream(ctx, 'done');
    ctx.ch.emit({ type: 'assistant_block', sid: 's1', turnId: 't1', blockNo: 1, text: 'done', final: true });
    ctx.ch.emit({ type: 'turn_complete', sid: 's1', turnId: 't1', outcome: 'completed' });
    connect(ctx);
    assert.strictEqual(ctx.app.blocks.get('t1:1'), 'done');
    assert.deepStrictEqual(ctx.app.events.map((e) => e.type), ['turn_start', 'turn_complete']);
  });

  await test('RL-14 每隔一段断开一次，最终文本完整、不卡死', async () => {
    const ctx = setup();
    connect(ctx);
    let expected = '';
    for (let round = 0; round < 30; round++) {
      const chunk = `r${round};`;
      stream(ctx, chunk);
      expected += chunk;
      if (round % 2 === 0) disconnect(ctx);
      else connect(ctx);
    }
    connect(ctx);
    assert.strictEqual(ctx.app.blocks.get('t1:1'), expected);
  });

  await test('重放中途连接断开：停止重放，不 markReady', async () => {
    const ctx = setup();
    connect(ctx);
    disconnect(ctx);
    for (let i = 0; i < 5; i++) ctx.ch.emit({ type: 'tool_result', sid: 's1' });
    const link = new FakeLink(ctx.app);
    let n = 0;
    const orig = link.sendInner.bind(link);
    link.sendInner = (m) => (++n > 2 ? false : orig(m));
    ctx.ch.onResume(ctx.app.resumeMsg(), link);
    assert.strictEqual(link.ready, false);
  });

  await test('F5 增量不逐条写盘：2,500 个增量只预留 3 次；重启后 seq 不回退', async () => {
    const file = tmpFile();
    const a = setup({ file });
    connect(a);
    let writes = 0;
    const orig = a.db.prepare.bind(a.db);
    a.db.prepare = (sql) => { const st = orig(sql); if (/INSERT INTO meta/.test(sql)) writes++; return st; };
    stream(a, 'z'.repeat(2500));
    assert.strictEqual(writes, 3);
    const seenMax = a.app.lastSeq;
    a.db.close();
    const db = openDb(file);
    const ch = new Channel({ db, clock: new FakeClock(), log: quiet, onMessage: () => {} });
    const s = ch.emit({ type: 'tool_result', sid: 's1' });
    assert.ok(s > seenMax, `重启后的 seq ${s} 必须大于 App 见过的 ${seenMax}`);
    assert.ok(s <= seenMax + SEQ_RESERVE + 1);
    db.close();
  });

  await test('数据库文件权限 0600，epoch 持久', async () => {
    const file = tmpFile();
    const db = openDb(file);
    const mode = fs.statSync(file).mode & 0o777;
    assert.strictEqual(mode, 0o600);
    assert.strictEqual(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
    db.close();
  });

  console.log(results.join('\n'));
  console.log(`\n通过: ${passed}, 失败: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

run();
