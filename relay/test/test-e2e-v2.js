/**
 * v2 端到端测试：真实 relay（子进程）+ v2 Agent 守护进程 + 模拟手机
 *
 * 覆盖：配对（PR-01/08/12/13/14）、握手与加密通道、resume、ping/pong、
 * 第二台手机替换（HS-15 / DV-1）、v1 App 升级提示（SEC-21）、控制套接字。
 * 不调用任何 Claude API。
 */

const assert = require('assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('../../agent/node_modules/ws');
const bcrypt = require('bcrypt');

const { AgentDaemon } = require('../../agent/v2/daemon');
const { FileKeyStore } = require('../../agent/v2/keystore');
const { controlRequest } = require('../../agent/v2/control');
const { generate } = require('../../agent/v2/identity');
const { buildRequest, verifyResult } = require('../../agent/v2/pairing');
const { HandshakeInitiator } = require('../../agent/v2/handshake');
const { FrameCipher } = require('../../agent/v2/frame-cipher');
const { CryptoHelper } = require('../../agent/crypto');
const { attachBusiness } = require('../../agent/v2/business');
const { createFakeSdk } = require('../../agent/test/fake-sdk');

const PORT = 19092;
const URL = `ws://127.0.0.1:${PORT}`;
const USER = 'e2e';
const PASS = 'e2e-pass';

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
    results.push(`  ✗ ${name}: ${e.stack.split('\n').slice(0, 3).join(' | ')}`);
  }
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(pred, what, timeout = 5000) {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > timeout) throw new Error(`等待超时: ${what}`);
    await delay(20);
  }
}

/** 模拟手机：relay 认证 + 收消息队列 */
class Phone {
  constructor(name) {
    this.name = name;
    this.id = generate();
    this.inbox = [];
    this.closeCode = null;
  }

  async connect() {
    this.ws = new WebSocket(URL);
    this.inbox = [];
    this.closeCode = null;
    this.ws.on('message', (d) => this.inbox.push(JSON.parse(d)));
    this.ws.on('close', (code) => { this.closeCode = code; });
    await new Promise((res, rej) => { this.ws.once('open', res); this.ws.once('error', rej); });
    this.send({ type: 'auth', username: USER, password: PASS, device: 'mobile' });
    await this.take('auth_ok');
  }

  send(o) {
    this.ws.send(JSON.stringify(o));
  }

  async take(type, timeout = 5000) {
    let idx = -1;
    await waitFor(() => (idx = this.inbox.findIndex((m) => m.type === type)) >= 0, `${this.name} 收到 ${type}`, timeout);
    return this.inbox.splice(idx, 1)[0];
  }

  /** 取第一条类型在 types 中的消息 */
  async takeAny(types, timeout = 5000) {
    let idx = -1;
    await waitFor(() => (idx = this.inbox.findIndex((m) => types.includes(m.type))) >= 0, `${this.name} 收到 ${types.join('/')}`, timeout);
    return this.inbox.splice(idx, 1)[0];
  }

  async takeInner(pred, what, timeout = 5000) {
    for (;;) {
      const t0 = Date.now();
      const m = await this.take('encrypted', timeout);
      const inner = this.cipher.decrypt(m.payload);
      this.seen.push(inner);
      if (typeof inner.seq === 'number') this.lastSeq = Math.max(this.lastSeq || 0, inner.seq);
      if (pred(inner)) return inner;
      timeout -= Date.now() - t0;
      if (timeout <= 0) throw new Error(`等待超时: ${what}`);
    }
  }

  async pair(qr) {
    this.qr = qr;
    this.send(buildRequest(qr, this.id, this.name));
    const res = await this.take('pair_result', 10000);
    return verifyResult(qr, this.id.publicRaw, res);
  }

  /** 握手 + resume，返回 resume_done */
  async open(macPub, lastSeq = 0, epoch = null) {
    this.init = new HandshakeInitiator({ app: this.id, macPub });
    this.send(this.init.hello());
    const ack = await this.takeAny(['hello_ack', 'hello_reject']);
    if (ack.type === 'hello_reject') return { reject: this.init.onReject(ack) };
    const { fin, keys } = this.init.onAck(ack);
    this.send(fin);
    this.cipher = new FrameCipher(keys, 'app');
    this.seen = [];
    this.sendInner({ v: 2, type: 'resume', lastSeq, epoch });
    return this.takeInner((m) => m.type === 'resume_done', 'resume_done');
  }

  sendInner(o) {
    this.send({ type: 'encrypted', payload: this.cipher.encrypt(o) });
  }

  close() {
    try { this.ws.close(); } catch (e) { /* ignore */ }
  }
}

async function startRelay() {
  const hash = await bcrypt.hash(PASS, 4);
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, MYCHAT_PORT: String(PORT), MYCHAT_USER: USER, MYCHAT_PASS_HASH: hash },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  proc.stdout.on('data', (d) => { out += d; });
  await waitFor(() => out.includes('中继服务器启动'), 'relay 启动');
  return proc;
}

/** 通过控制套接字配对：autoAnswer 为终端里输入的 y/n */
function pairViaControl(sockPath, autoAnswer, onQr) {
  const events = [];
  const done = controlRequest(sockPath, { cmd: 'pair' }, (ev, reply) => {
    events.push(ev);
    if (ev.event === 'code') onQr(ev.qr);
    if (ev.event === 'confirm') reply({ answer: autoAnswer });
  });
  return { events, done };
}

async function run() {
  console.log('\n=== v2 端到端测试（真实 relay + v2 Agent + 模拟手机）===\n');
  if (process.env.ANTHROPIC_API_KEY) {
    console.error('测试环境不允许设置 ANTHROPIC_API_KEY（9.1 零费用原则）');
    process.exit(1);
  }

  const relay = await startRelay();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mychat-e2e2-'));
  const sockPath = path.join(dataDir, 'agent.sock');
  const keystore = new FileKeyStore(path.join(dataDir, 'keys'));
  const quiet = process.env.E2E_DEBUG
    ? { info: (...a) => console.log('   ', ...a), warn: (...a) => console.log('  !', ...a), error: (...a) => console.log('  ✗', ...a) }
    : { info() {}, warn() {}, error() {} };
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mychat-e2e-home-')));
  fs.mkdirSync(path.join(home, 'proj'));
  const sdk = createFakeSdk({
    scripts: {
      perm: [{ text: '我先列一下目录。' }, { tool: 'Bash', input: { command: 'ls' }, result: 'README.md' }, { text: '有一个 README.md。' }, { cost: 0.02 }],
    },
  });
  const daemon = new AgentDaemon({
    dataDir, sockPath, keystore, relayUrl: URL, username: USER, password: PASS,
    createSocket: (u) => new WebSocket(u), log: quiet,
    setup: (d) => attachBusiness(d, { sdk, getApiKey: () => null, home, filesDir: path.join(home, '.mychat-files') }),
  });
  await daemon.start();
  await waitFor(() => daemon.relay.state === 'RELAY_UP', 'Agent 登录 relay');

  const A = new Phone('Pixel');
  const B = new Phone('Mate');
  let macPub;

  try {
    await test('PR-01 控制套接字 pair → 扫码 → 终端确认 y → 两端配对成功', async () => {
      await A.connect();
      let qr;
      const p = pairViaControl(sockPath, true, (q) => { qr = q; });
      await waitFor(() => qr, '二维码');
      assert.strictEqual(qr.relay, URL);
      const res = await A.pair(qr);
      assert.strictEqual(res.ok, true);
      macPub = res.macPub;
      await p.done;
      assert.strictEqual(p.events.find((e) => e.event === 'confirm').deviceName, 'Pixel');
      assert.strictEqual(p.events.find((e) => e.event === 'done').state, 'PAIRED');
      const paired = JSON.parse(fs.readFileSync(path.join(dataDir, 'paired.json'), 'utf8'));
      assert.strictEqual(paired.devices.length, 1);
      assert.strictEqual(fs.statSync(path.join(dataDir, 'paired.json')).mode & 0o777, 0o600);
    });

    await test('PR-08 终端输入 n：配对失败，不写入记录', async () => {
      await B.connect();
      let qr;
      const p = pairViaControl(sockPath, false, (q) => { qr = q; });
      await waitFor(() => qr, '二维码');
      const res = await B.pair(qr);
      assert.deepStrictEqual(res, { ok: false, reason: 'rejected' });
      await p.done;
      assert.strictEqual(daemon.store.list().length, 1);
      B.close();
    });

    await test('握手 + resume：首次连接 reset=true，ping → pong', async () => {
      await waitFor(() => A.closeCode === 4000, 'B 登录时 relay 以 4000 踢掉 A');
      await A.connect();
      const done = await A.open(macPub);
      assert.strictEqual(done.reset, true);
      A.epoch = done.epoch;
      await waitFor(() => daemon.link.state === 'PEER_READY', 'PEER_READY');
      A.sendInner({ v: 2, type: 'ping', t: 7 });
      const pong = await A.takeInner((m) => m.type === 'pong', 'pong');
      assert.strictEqual(pong.t, 7);
    });

    await test('业务消息经过 cid 去重：未实现的类型回 received + error(invalid_request)', async () => {
      A.sendInner({ v: 2, type: 'file_offer', cid: 'c-1' }); // v2.1 才实现
      const err = await A.takeInner((m) => m.type === 'error', 'error');
      assert.strictEqual(err.code, 'invalid_request');
      assert.strictEqual(err.cid, 'c-1');
      const rcv = await A.takeInner((m) => m.type === 'received', 'received');
      assert.strictEqual(rcv.cid, 'c-1');
      assert.ok(rcv.seq > err.seq);
      A.sendInner({ v: 2, type: 'ack', upTo: rcv.seq });
      await waitFor(() => daemon.channel.outboxSeqs().length === 0, 'outbox 清空');
    });

    let sid;
    await test('SS-01 端到端：创建会话 → 发消息 → 逐字回复 → turn_complete（假 SDK）', async () => {
      A.sendInner({ v: 2, type: 'session_create', cid: 'c-create', cwd: path.join(home, 'proj') });
      sid = (await A.takeInner((m) => m.type === 'session_created', 'session_created')).sid;
      A.sendInner({ v: 2, type: 'user_message', cid: '11111111-1111-4111-8111-111111111111', sid, text: '你好' });
      await A.takeInner((m) => m.type === 'turn_start', 'turn_start');
      const done = await A.takeInner((m) => m.type === 'turn_complete', 'turn_complete');
      assert.strictEqual(done.outcome, 'completed');
      const text = A.seen.filter((m) => m.type === 'assistant_delta').map((m) => m.text).join('');
      assert.strictEqual(text, '收到：你好');
      assert.ok(A.seen.some((m) => m.type === 'received' && m.cid === '11111111-1111-4111-8111-111111111111'));
      assert.ok(A.seen.some((m) => m.type === 'status' && m.state === 'RUNNING'));
    });

    await test('PM-01 端到端：Bash 审批推到手机，允许后继续执行', async () => {
      A.sendInner({ v: 2, type: 'user_message', cid: '22222222-2222-4222-8222-222222222222', sid, text: '/script perm' });
      await A.takeInner((m) => m.type === 'turn_complete', 'script switched');
      A.sendInner({ v: 2, type: 'user_message', cid: '33333333-3333-4333-8333-333333333333', sid, text: '看看目录' });
      const req = await A.takeInner((m) => m.type === 'permission_request', 'permission_request');
      assert.deepStrictEqual(req.input, { command: 'ls' });
      A.sendInner({ v: 2, type: 'permission_response', cid: 'c-perm', reqId: req.reqId, inputHash: req.inputHash, decision: 'allow' });
      const done = await A.takeInner((m) => m.type === 'turn_complete', 'turn_complete');
      assert.strictEqual(done.outcome, 'completed');
      assert.strictEqual(done.costUsd.toFixed(2), '0.02');
      assert.strictEqual(A.seen.filter((m) => m.type === 'tool_result').pop().summary, 'README.md');
      const blocks = A.seen.filter((m) => m.type === 'assistant_block' && m.turnId === done.turnId).map((m) => [m.blockNo, m.text]);
      assert.deepStrictEqual(blocks, [[1, '我先列一下目录。'], [2, '有一个 README.md。']]);
    });

    await test('SEC-01 / SS-15 端到端 dir_list：拒绝项不显示，~/.ssh 返回 path_denied', async () => {
      fs.mkdirSync(path.join(home, '.ssh'), { recursive: true });
      A.sendInner({ v: 2, type: 'dir_list', cid: 'c-dir', path: '~' });
      const r = await A.takeInner((m) => m.type === 'dir_list_result', 'dir_list_result');
      assert.strictEqual(r.path, home);
      assert.deepStrictEqual(r.entries.map((e) => e.name), ['proj']);
      A.sendInner({ v: 2, type: 'dir_list', cid: 'c-dir2', path: '~/.ssh' });
      const e = await A.takeInner((m) => m.type === 'error' && m.cid === 'c-dir2', 'error');
      assert.strictEqual(e.code, 'path_denied');
    });

    await test('settings_info：当日费用、上限', async () => {
      A.sendInner({ v: 2, type: 'settings_info', cid: 'c-info' });
      const info = await A.takeInner((m) => m.type === 'settings_info_result', 'settings_info_result');
      assert.strictEqual(info.dayLimitUsd, 5);
      assert.ok(info.denyList.includes('~/.ssh'));
      assert.ok(info.dayCostUsd > 0.019);
    });

    await test('控制套接字 status / devices', async () => {
      let st;
      await controlRequest(sockPath, { cmd: 'status' }, (ev) => { if (ev.event === 'done') st = ev; });
      assert.strictEqual(st.relay, 'RELAY_UP');
      assert.strictEqual(st.peer, 'PEER_READY');
      let dv;
      await controlRequest(sockPath, { cmd: 'devices' }, (ev) => { if (ev.event === 'done') dv = ev; });
      assert.deepStrictEqual(dv.devices.map((d) => d.name), ['Pixel']);
    });

    await test('断线重连：同一 epoch 时 reset=false，离线期间的事件被重放', async () => {
      A.close();
      await waitFor(() => A.closeCode !== null, 'A 断开');
      daemon.channel.emit({ type: 'tool_result', sid: 's1', toolUseId: 'offline' });
      await A.connect();
      const done = await A.open(macPub, A.lastSeq || 0, A.epoch);
      assert.strictEqual(done.reset, false);
      assert.ok(A.seen.some((m) => m.type === 'tool_result' && m.toolUseId === 'offline'), '离线事件被重放');
    });

    await test('HS-15 / DV-1 第二台手机连接：relay 以 4000 关闭旧手机，Agent 换用新连接，B 不会收到旧密钥的帧', async () => {
      // 先配对 B
      let qr;
      await B.connect();
      // B 认证时 relay 已经踢掉 A
      await waitFor(() => A.closeCode !== null, 'A 被 relay 关闭');
      assert.strictEqual(A.closeCode, 4000);
      const p = pairViaControl(sockPath, true, (q) => { qr = q; });
      await waitFor(() => qr, '二维码');
      assert.strictEqual((await B.pair(qr)).ok, true);
      await p.done;
      const done = await B.open(macPub);
      assert.ok(done.type === 'resume_done');
      await waitFor(() => daemon.link.state === 'PEER_READY', 'PEER_READY');
      B.sendInner({ v: 2, type: 'ping', t: 1 });
      await B.takeInner((m) => m.type === 'pong', 'pong'); // 计数器没有被旧密钥的帧打乱
    });

    await test('PR-12 控制套接字 unpair：当前连接立即断开，下次握手收到签名的 hello_reject(unpaired)', async () => {
      let removed;
      await controlRequest(sockPath, { cmd: 'unpair', device: 'Mate' }, (ev) => { if (ev.event === 'done') removed = ev.removed; });
      assert.deepStrictEqual(removed.map((d) => d.name), ['Mate']);
      assert.strictEqual(daemon.link.state, 'PEER_OFFLINE');
      const r = await B.open(macPub);
      assert.deepStrictEqual(r.reject, { authentic: true, reason: 'unpaired' });
    });

    await test('PR-13 App 端 unpair：Agent 删除记录并断开', async () => {
      await A.connect();
      await A.open(macPub, 0, A.epoch);
      await waitFor(() => daemon.link.state === 'PEER_READY', 'PEER_READY');
      A.sendInner({ v: 2, type: 'unpair', cid: 'c-unpair' });
      await waitFor(() => daemon.store.list().length === 0, '记录删除');
      await waitFor(() => daemon.link.state === 'PEER_OFFLINE', '断开');
    });

    await test('PR-14 rotate-identity：旧 Mac 公钥的握手失败（拒绝消息验签不过，只能退避）', async () => {
      // 重新配对 A，再轮换
      let qr;
      const p = pairViaControl(sockPath, true, (q) => { qr = q; });
      await waitFor(() => qr, '二维码');
      assert.strictEqual((await A.pair(qr)).ok, true);
      await p.done;
      let fp;
      await controlRequest(sockPath, { cmd: 'rotate-identity' }, (ev) => { if (ev.event === 'done') fp = ev.fingerprint; });
      assert.ok(/^[0-9a-f]{16}$/.test(fp));
      assert.strictEqual(daemon.store.list().length, 0);
      const r = await A.open(macPub);
      assert.strictEqual(r.reject.authentic, false);
    });

    await test('SEC-21 v1 App：只收到升级提示，之后的 v1 消息不会被处理', async () => {
      const v1 = new Phone('v1');
      await v1.connect();
      const helper = new CryptoHelper();
      v1.send({ type: 'key_init', publicKey: helper.initAsInitiator() });
      const resp = await v1.take('key_response');
      helper.completeHandshake(resp.publicKey);
      const m1 = helper.decrypt((await v1.take('encrypted')).payload);
      const m2 = helper.decrypt((await v1.take('encrypted')).payload);
      assert.strictEqual(m1.type, 'chat_reply');
      assert.ok(m1.content.includes('v2'));
      assert.strictEqual(m2.type, 'chat_complete');
      v1.send({ type: 'encrypted', payload: helper.encrypt({ type: 'chat_message', content: 'rm -rf ~' }) });
      await delay(300);
      assert.deepStrictEqual(v1.inbox.filter((m) => m.type !== 'device_status'), []);
      v1.close();
    });

    await test('SEC-17 数据目录 0700，文件 0600；控制套接字 0600', async () => {
      assert.strictEqual(fs.statSync(dataDir).mode & 0o777, 0o700);
      for (const f of ['agent-v2.db', 'paired.json']) {
        assert.strictEqual(fs.statSync(path.join(dataDir, f)).mode & 0o777, 0o600, f);
      }
      assert.strictEqual(fs.statSync(sockPath).mode & 0o777, 0o600);
    });

    await test('第二个守护进程不能抢占同一个控制套接字', async () => {
      const d2 = new AgentDaemon({
        dataDir, sockPath, keystore, relayUrl: URL, username: USER, password: PASS,
        createSocket: (u) => new WebSocket(u), log: quiet,
      });
      await assert.rejects(() => d2.start(), /另一个 Agent 正在运行/);
      assert.strictEqual(d2.db, undefined, '失败时没有打开数据库');
    });
  } finally {
    A.close();
    B.close();
    daemon.stop();
    relay.kill();
  }

  console.log(results.join('\n'));
  console.log(`\n通过: ${passed}, 失败: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
