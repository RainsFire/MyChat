/**
 * v2 连接层测试：RelayClient（RELAY_*）与 PeerLink（PEER_*）
 * 对应设计文档 9.3 的 HS-04/05/15/16、PR-11/12 和 11.11 的 SM-09/15/17~21
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const { Identity, generate } = require('../v2/identity');
const { FileKeyStore } = require('../v2/keystore');
const { PairingStore, deviceIdOf } = require('../v2/pairing-store');
const { HandshakeInitiator } = require('../v2/handshake');
const { FrameCipher } = require('../v2/frame-cipher');
const { FakeClock } = require('../v2/clock');
const { PeerLink, PeerState, IDLE_TIMEOUT_MS, RESUME_TIMEOUT_MS, HANDSHAKE_TIMEOUT_MS } = require('../v2/peer-link');
const { RelayClient, RelayState, AUTH_TIMEOUT_MS } = require('../v2/relay-client');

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

// ====== PeerLink 测试环境 ======

function setup({ storeOk = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mychat-link-'));
  const keystore = new FileKeyStore(path.join(dir, 'keys'));
  const identity = Identity.loadOrCreate(keystore);
  const store = new PairingStore(path.join(dir, 'paired.json'), keystore).load();
  const phoneA = generate();
  const phoneB = generate();
  store.add(phoneA.publicRaw, 'Pixel', 1);
  store.add(phoneB.publicRaw, 'Mate', 2);
  const clock = new FakeClock();
  const out = [];
  const events = { resumes: [], messages: [], lost: [], pair: [], legacy: [] };
  const link = new PeerLink({
    identity,
    store: storeOk ? store : null,
    send: (m) => { out.push(m); return true; },
    clock,
    log: quiet,
    handlers: {
      onResume: (m, l) => events.resumes.push(m),
      onMessage: (m) => events.messages.push(m),
      onPeerLost: (i) => events.lost.push(i),
      onPairRequest: (m) => events.pair.push(m),
      onLegacy: (m) => events.legacy.push(m),
    },
  });
  link.relayUp();
  return { dir, identity, store, phoneA, phoneB, clock, out, events, link };
}

/** 手机端：走完握手，返回 App 侧的 FrameCipher */
function connect(ctx, phone, { resume = true } = {}) {
  const init = new HandshakeInitiator({ app: phone, macPub: ctx.identity.publicRaw });
  ctx.link.handleOuter(init.hello());
  const ack = ctx.out.pop();
  assert.strictEqual(ack.type, 'hello_ack');
  const { fin, keys } = init.onAck(ack);
  ctx.link.handleOuter(fin);
  const app = new FrameCipher(keys, 'app');
  const phoneCtx = { app, init, fin, hello: init.hello };
  if (resume) {
    sendApp(ctx, app, { v: 2, type: 'resume', lastSeq: 0, epoch: null });
    ctx.link.markReady();
  }
  return phoneCtx;
}

function sendApp(ctx, app, inner) {
  ctx.link.handleOuter({ type: 'encrypted', payload: app.encrypt(inner) });
}

function lastInner(ctx, app) {
  const m = ctx.out.pop();
  assert.strictEqual(m.type, 'encrypted');
  return app.decrypt(m.payload);
}

// ====== 假 WebSocket ======

class FakeSocket extends EventEmitter {
  constructor() {
    super();
    this.sent = [];
    this.closed = false;
  }
  send(s) { this.sent.push(JSON.parse(s)); }
  close() { this.closed = true; }
  terminate() { this.closed = true; }
  // 测试驱动
  open() { this.emit('open'); }
  recv(obj) { this.emit('message', JSON.stringify(obj)); }
  drop(code = 1006) { this.emit('close', code); }
}

function relaySetup({ random = () => 0.5 } = {}) {
  const clock = new FakeClock();
  const sockets = [];
  const ev = { up: 0, down: 0, msgs: [] };
  const rc = new RelayClient({
    url: 'ws://relay.test',
    username: 'u',
    password: 'p',
    createSocket: () => { const s = new FakeSocket(); sockets.push(s); return s; },
    onUp: () => ev.up++,
    onDown: () => ev.down++,
    onMessage: (m) => ev.msgs.push(m),
    clock,
    random,
    log: quiet,
  });
  return { rc, clock, sockets, ev, last: () => sockets[sockets.length - 1] };
}

// ====== 测试 ======

async function run() {
  console.log('\n=== v2 连接层测试 ===\n');

  // ---------- PeerLink ----------

  await test('握手 → RESUMING → resume → READY，业务消息送达', async () => {
    const ctx = setup();
    const p = connect(ctx, ctx.phoneA, { resume: false });
    assert.strictEqual(ctx.link.state, PeerState.PEER_RESUMING);
    sendApp(ctx, p.app, { v: 2, type: 'user_message', cid: 'x' });
    assert.strictEqual(ctx.events.messages.length, 0, 'RESUMING 时不处理业务消息');
    sendApp(ctx, p.app, { v: 2, type: 'resume', lastSeq: 0 });
    assert.strictEqual(ctx.events.resumes.length, 1);
    ctx.link.markReady();
    assert.strictEqual(ctx.link.state, PeerState.PEER_READY);
    sendApp(ctx, p.app, { v: 2, type: 'user_message', cid: 'y' });
    assert.deepStrictEqual(ctx.events.messages.map((m) => m.cid), ['y']);
    assert.ok(ctx.link.sendInner({ v: 2, type: 'received', cid: 'y' }));
    assert.strictEqual(lastInner(ctx, p.app).cid, 'y');
  });

  await test('ping → 加密 pong（不带 seq）', async () => {
    const ctx = setup();
    const p = connect(ctx, ctx.phoneA);
    sendApp(ctx, p.app, { v: 2, type: 'ping', t: 42 });
    const pong = lastInner(ctx, p.app);
    assert.strictEqual(pong.type, 'pong');
    assert.strictEqual(pong.t, 42);
    assert.strictEqual(pong.seq, undefined);
  });

  await test('HS-16 心跳 60 秒超时 → PEER_OFFLINE；收到帧会重置计时', async () => {
    const ctx = setup();
    const p = connect(ctx, ctx.phoneA);
    ctx.clock.advance(IDLE_TIMEOUT_MS - 1000);
    sendApp(ctx, p.app, { v: 2, type: 'ping', t: 1 });
    ctx.clock.advance(IDLE_TIMEOUT_MS - 1000);
    assert.strictEqual(ctx.link.state, PeerState.PEER_READY);
    ctx.clock.advance(2000);
    assert.strictEqual(ctx.link.state, PeerState.PEER_OFFLINE);
    assert.strictEqual(ctx.events.lost[0].reason, 'heartbeat_timeout');
    assert.strictEqual(ctx.link.sendInner({ type: 'x' }), false);
  });

  await test('SM-19 握手后 15 秒内没有 resume → PEER_OFFLINE', async () => {
    const ctx = setup();
    connect(ctx, ctx.phoneA, { resume: false });
    ctx.clock.advance(RESUME_TIMEOUT_MS + 1);
    assert.strictEqual(ctx.link.state, PeerState.PEER_OFFLINE);
    assert.strictEqual(ctx.events.lost[0].reason, 'resume_timeout');
  });

  await test('RL-18 重放进展（touchResume）会重置 RESUMING 计时器', async () => {
    const ctx = setup();
    const p = connect(ctx, ctx.phoneA, { resume: false });
    sendApp(ctx, p.app, { v: 2, type: 'resume', lastSeq: 0 });
    for (let i = 0; i < 5; i++) {
      ctx.clock.advance(RESUME_TIMEOUT_MS - 1000);
      ctx.link.touchResume();
    }
    assert.strictEqual(ctx.link.state, PeerState.PEER_RESUMING);
    ctx.link.markReady();
    assert.strictEqual(ctx.link.state, PeerState.PEER_READY);
  });

  await test('SM-20 PEER_RESUMING 时收到第二条 resume：以新的为准', async () => {
    const ctx = setup();
    const p = connect(ctx, ctx.phoneA, { resume: false });
    sendApp(ctx, p.app, { v: 2, type: 'resume', lastSeq: 3 });
    sendApp(ctx, p.app, { v: 2, type: 'resume', lastSeq: 7 });
    assert.deepStrictEqual(ctx.events.resumes.map((r) => r.lastSeq), [3, 7]);
    assert.strictEqual(ctx.link.state, PeerState.PEER_RESUMING);
  });

  await test('SM-09（Agent 侧）篡改的帧 → 断开 PEER_OFFLINE', async () => {
    const ctx = setup();
    const p = connect(ctx, ctx.phoneA);
    const payload = Buffer.from(p.app.encrypt({ v: 2, type: 'ping' }), 'base64');
    payload[payload.length - 1] ^= 1;
    ctx.link.handleOuter({ type: 'encrypted', payload: payload.toString('base64') });
    assert.strictEqual(ctx.link.state, PeerState.PEER_OFFLINE);
    assert.strictEqual(ctx.events.lost[0].reason, 'frame_error');
  });

  await test('SM-15 / HS-15 READY 时新手机握手成功：替换旧连接，不发 peer_replaced 帧', async () => {
    const ctx = setup();
    const a = connect(ctx, ctx.phoneA);
    const sentBefore = ctx.out.length;
    const b = connect(ctx, ctx.phoneB, { resume: false });
    assert.strictEqual(ctx.link.state, PeerState.PEER_RESUMING);
    assert.strictEqual(ctx.events.lost.length, 1);
    assert.strictEqual(ctx.events.lost[0].reason, 'replaced');
    assert.strictEqual(ctx.events.lost[0].deviceId, deviceIdOf(ctx.phoneA.publicRaw).toString('hex'));
    assert.strictEqual(ctx.out.length, sentBefore, '没有额外发出任何帧');
    assert.strictEqual(ctx.link.deviceId, deviceIdOf(ctx.phoneB.publicRaw).toString('hex'));
    // 新连接可用
    sendApp(ctx, b.app, { v: 2, type: 'resume', lastSeq: 0 });
    ctx.link.markReady();
    ctx.link.sendInner({ v: 2, type: 'x' });
    assert.strictEqual(lastInner(ctx, b.app).type, 'x');
    // 旧手机的帧在新连接上解不开 → 断开（relay 只保留一条手机连接，实际不会发生）
    void a;
  });

  await test('SM-15 / HS-04 READY 时新握手 hello_fin 签名错误：旧连接不受影响', async () => {
    const ctx = setup();
    const a = connect(ctx, ctx.phoneA);
    const init = new HandshakeInitiator({ app: ctx.phoneB, macPub: ctx.identity.publicRaw });
    ctx.link.handleOuter(init.hello());
    const { fin } = init.onAck(ctx.out.pop());
    const box = Buffer.from(fin.box, 'base64');
    box[0] ^= 1;
    ctx.link.handleOuter({ type: 'hello_fin', box: box.toString('base64') });
    assert.strictEqual(ctx.link.state, PeerState.PEER_READY);
    assert.strictEqual(ctx.events.lost.length, 0);
    sendApp(ctx, a.app, { v: 2, type: 'user_message', cid: 'still' });
    assert.strictEqual(ctx.events.messages[0].cid, 'still');
  });

  await test('HS-05 重放旧的 hello：握手无法完成，15 秒后作废，现有连接不受影响', async () => {
    const ctx = setup();
    const a = connect(ctx, ctx.phoneA);
    ctx.link.handleOuter(a.init.hello()); // 同一 hello 再来一次
    assert.strictEqual(ctx.out.pop().type, 'hello_ack');
    // 旧 hello_fin 绑定的是旧 TH3，重放无效
    ctx.link.handleOuter(a.fin);
    assert.strictEqual(ctx.link.state, PeerState.PEER_READY);
    assert.strictEqual(ctx.events.lost.length, 0);
    ctx.clock.advance(HANDSHAKE_TIMEOUT_MS + 1);
    sendApp(ctx, a.app, { v: 2, type: 'ping', t: 1 });
    assert.strictEqual(ctx.link.state, PeerState.PEER_READY);
  });

  await test('握手 15 秒没有 hello_fin → PEER_OFFLINE', async () => {
    const ctx = setup();
    const init = new HandshakeInitiator({ app: ctx.phoneA, macPub: ctx.identity.publicRaw });
    ctx.link.handleOuter(init.hello());
    assert.strictEqual(ctx.link.state, PeerState.PEER_HANDSHAKING);
    ctx.clock.advance(HANDSHAKE_TIMEOUT_MS + 1);
    assert.strictEqual(ctx.link.state, PeerState.PEER_OFFLINE);
  });

  await test('未配对设备：签名的 hello_reject，状态保持 PEER_OFFLINE', async () => {
    const ctx = setup();
    const stranger = generate();
    const init = new HandshakeInitiator({ app: stranger, macPub: ctx.identity.publicRaw });
    ctx.link.handleOuter(init.hello());
    const rej = ctx.out.pop();
    assert.strictEqual(rej.type, 'hello_reject');
    assert.deepStrictEqual(init.onReject(rej), { authentic: true, reason: 'unpaired' });
    assert.strictEqual(ctx.link.state, PeerState.PEER_OFFLINE);
  });

  await test('SM-21 连续 5 次握手失败：告警；下次成功后可取出一次', async () => {
    const ctx = setup();
    const stranger = generate();
    for (let i = 0; i < 5; i++) {
      ctx.link.handleOuter(new HandshakeInitiator({ app: stranger, macPub: ctx.identity.publicRaw }).hello());
    }
    assert.ok(ctx.link.alert);
    assert.strictEqual(ctx.link.alert.count, 5);
    connect(ctx, ctx.phoneA);
    assert.strictEqual(ctx.link.consecutiveFailures, 0);
    const a = ctx.link.takeAlert();
    assert.strictEqual(a.kind, 'handshake_failures');
    assert.strictEqual(ctx.link.takeAlert(), null);
  });

  await test('PR-11 paired.json 校验失败（store=null）：拒绝所有连接，不回任何消息', async () => {
    const ctx = setup({ storeOk: false });
    const init = new HandshakeInitiator({ app: ctx.phoneA, macPub: ctx.identity.publicRaw });
    ctx.link.handleOuter(init.hello());
    assert.strictEqual(ctx.out.length, 0);
    assert.strictEqual(ctx.link.state, PeerState.PEER_OFFLINE);
  });

  await test('PR-12（连接部分）unpair 当前设备：立即断开', async () => {
    const ctx = setup();
    connect(ctx, ctx.phoneA);
    ctx.link.dropDevice(deviceIdOf(ctx.phoneA.publicRaw).toString('hex'));
    assert.strictEqual(ctx.link.state, PeerState.PEER_OFFLINE);
    assert.strictEqual(ctx.events.lost[0].reason, 'unpaired');
  });

  await test('relay 断开：连接和握手作废，回到 RELAY_DOWN；外层消息被忽略', async () => {
    const ctx = setup();
    connect(ctx, ctx.phoneA);
    ctx.link.relayDown();
    assert.strictEqual(ctx.link.state, PeerState.RELAY_DOWN);
    assert.strictEqual(ctx.events.lost[0].reason, 'relay_closed');
    ctx.link.handleOuter(new HandshakeInitiator({ app: ctx.phoneA, macPub: ctx.identity.publicRaw }).hello());
    assert.strictEqual(ctx.out.length, 0);
  });

  await test('外层 pair_request / key_init 交给对应处理器', async () => {
    const ctx = setup();
    ctx.link.handleOuter({ type: 'pair_request', x: 1 });
    ctx.link.handleOuter({ type: 'key_init', publicKey: 'x' });
    assert.strictEqual(ctx.events.pair.length, 1);
    assert.strictEqual(ctx.events.legacy.length, 1);
  });

  // ---------- RelayClient ----------

  await test('RelayClient 正常路径：CONNECTING → AUTHENTICATING → UP', async () => {
    const r = relaySetup();
    r.rc.start();
    assert.strictEqual(r.rc.state, RelayState.CONNECTING);
    r.last().open();
    assert.strictEqual(r.rc.state, RelayState.AUTHENTICATING);
    assert.deepStrictEqual(r.last().sent[0], { type: 'auth', username: 'u', password: 'p', device: 'desktop' });
    r.last().recv({ type: 'auth_ok' });
    assert.strictEqual(r.rc.state, RelayState.UP);
    assert.strictEqual(r.ev.up, 1);
    r.last().recv({ type: 'hello', x: 1 });
    r.last().recv({ type: 'pong' });
    assert.deepStrictEqual(r.ev.msgs.map((m) => m.type), ['hello']);
    assert.ok(r.rc.send({ type: 'hello_ack' }));
  });

  await test('SM-18 relay 密码错误 → RELAY_BACKOFF，之后自动重试', async () => {
    const r = relaySetup();
    r.rc.start();
    r.last().open();
    r.last().recv({ type: 'auth_fail', reason: 'bad' });
    assert.strictEqual(r.rc.state, RelayState.BACKOFF);
    assert.strictEqual(r.ev.up, 0);
    r.clock.advance(1000);
    assert.strictEqual(r.rc.state, RelayState.CONNECTING);
    assert.strictEqual(r.sockets.length, 2);
  });

  await test('relay 认证 10 秒超时 → RELAY_BACKOFF', async () => {
    const r = relaySetup();
    r.rc.start();
    r.last().open();
    r.clock.advance(AUTH_TIMEOUT_MS + 1);
    assert.strictEqual(r.rc.state, RelayState.BACKOFF);
    assert.ok(r.sockets[0].closed);
  });

  await test('SM-17 relay 断开 → BACKOFF，退避 1→2→4→…→60 秒封顶；认证成功后清零', async () => {
    const r = relaySetup({ random: () => 0.5 });
    r.rc.start();
    r.last().open();
    r.last().recv({ type: 'auth_ok' });
    r.last().drop();
    assert.strictEqual(r.ev.down, 1);
    assert.strictEqual(r.rc.state, RelayState.BACKOFF);
    const delays = [];
    for (let i = 0; i < 8; i++) {
      const before = r.clock.now();
      while (r.rc.state === RelayState.BACKOFF) r.clock.advance(100);
      delays.push(r.clock.now() - before);
      r.last().drop(); // 连接失败
    }
    assert.deepStrictEqual(delays, [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000]);
    while (r.rc.state === RelayState.BACKOFF) r.clock.advance(100);
    r.last().open();
    r.last().recv({ type: 'auth_ok' });
    r.last().drop();
    const before = r.clock.now();
    while (r.rc.state === RelayState.BACKOFF) r.clock.advance(100);
    assert.strictEqual(r.clock.now() - before, 1000);
  });

  await test('退避抖动在 ±20% 范围内', async () => {
    const lo = relaySetup({ random: () => 0 }).rc;
    const hi = relaySetup({ random: () => 0.999999 }).rc;
    lo.attempt = hi.attempt = 10;
    assert.strictEqual(lo.nextDelay(), 48000);
    assert.strictEqual(hi.nextDelay(), 72000);
  });

  await test('未认证时不转发消息，send 返回 false；stop 后不再重连', async () => {
    const r = relaySetup();
    r.rc.start();
    r.last().open();
    r.last().recv({ type: 'hello' });
    assert.strictEqual(r.ev.msgs.length, 0);
    assert.strictEqual(r.rc.send({ type: 'x' }), false);
    r.rc.stop();
    r.clock.advance(120000);
    assert.strictEqual(r.sockets.length, 1);
    assert.strictEqual(r.rc.state, RelayState.DISCONNECTED);
  });

  console.log(results.join('\n'));
  console.log(`\n通过: ${passed}, 失败: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

run();
