/**
 * v2 密码学核心测试：配对、SIGMA-I 握手、加密帧
 * 对应设计文档 9.3 的 PR / HS 用例和 11.11 的 SM-22 ~ SM-25
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { Identity, generate, rawFromKey } = require('../v2/identity');
const { FileKeyStore } = require('../v2/keystore');
const { PairingStore, PairingStoreTamperedError, deviceIdOf } = require('../v2/pairing-store');
const { PairingSession, PairingState, buildRequest, verifyResult, CODE_TTL_MS, CONFIRM_TTL_MS } = require('../v2/pairing');
const { HandshakeResponder, HandshakeInitiator, HandshakeError } = require('../v2/handshake');
const { FrameCipher, FrameError } = require('../v2/frame-cipher');
const { FakeClock } = require('../v2/clock');
const { b64, unb64 } = require('../v2/wire');

// ====== Test helpers ======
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
    results.push(`  ✗ ${name}: ${e.message}`);
  }
}

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mychat-v2-'));
}

function setup({ confirmAnswer = true, clock = new FakeClock() } = {}) {
  const dir = tmpDir();
  const keystore = new FileKeyStore(path.join(dir, 'keys'));
  const identity = Identity.loadOrCreate(keystore);
  const store = new PairingStore(path.join(dir, 'paired.json'), keystore).load();
  const states = [];
  let confirm = async () => confirmAnswer;
  const session = new PairingSession({
    identity,
    store,
    relay: 'ws://relay.test:9091',
    clock,
    confirm: (info) => confirm(info),
    onState: (s) => states.push(s),
  });
  const app = generate();
  return {
    dir, keystore, identity, store, session, app, clock, states,
    setConfirm: (fn) => { confirm = fn; },
  };
}

async function pairedSetup() {
  const ctx = setup();
  const qr = ctx.session.issue();
  const result = await ctx.session.handleRequest(buildRequest(qr, ctx.app, 'Pixel'));
  assert.strictEqual(result.ok, true);
  return ctx;
}

function handshake(ctx, opts = {}) {
  const init = new HandshakeInitiator({ app: ctx.app, macPub: ctx.identity.publicRaw, ...opts.init });
  const resp = new HandshakeResponder({ identity: ctx.identity, store: ctx.store, ...opts.resp });
  const hello = init.hello();
  const { reply, accepted } = resp.onHello(opts.mutateHello ? opts.mutateHello(hello) : hello);
  return { init, resp, hello, reply, accepted };
}

function fullHandshake(ctx) {
  const { init, resp, reply } = handshake(ctx);
  const { fin, keys: appKeys } = init.onAck(reply);
  const macKeys = resp.onFin(fin);
  return { appKeys, macKeys };
}

function flipByte(b64str, index = 0) {
  const buf = Buffer.from(b64str, 'base64');
  buf[index] ^= 0x01;
  return buf.toString('base64');
}

async function run() {
  // ====== 身份与存储 ======
  await test('身份：首次生成，再次加载得到同一把密钥', async () => {
    const ks = new FileKeyStore(path.join(tmpDir(), 'keys'));
    const a = Identity.loadOrCreate(ks);
    const b = Identity.loadOrCreate(ks);
    assert.ok(a.publicRaw.equals(b.publicRaw));
    assert.strictEqual(a.publicRaw.length, 65);
    assert.strictEqual(a.fingerprint.length, 32);
  });

  await test('身份：密钥文件权限为 0600', async () => {
    const dir = path.join(tmpDir(), 'keys');
    Identity.loadOrCreate(new FileKeyStore(dir));
    assert.strictEqual(fs.statSync(path.join(dir, 'identity.key')).mode & 0o777, 0o600);
  });

  // ====== 配对（PR） ======
  await test('PR-01 正常配对：两端成功，paired.json 记录有效', async () => {
    const ctx = setup();
    const qr = ctx.session.issue();
    assert.strictEqual(unb64(qr.k).length, 32);
    const result = await ctx.session.handleRequest(buildRequest(qr, ctx.app, 'Pixel 8'));
    assert.strictEqual(result.ok, true);
    const v = verifyResult(qr, ctx.app.publicRaw, result);
    assert.strictEqual(v.ok, true);
    assert.ok(v.macPub.equals(ctx.identity.publicRaw));
    assert.strictEqual(ctx.session.state, PairingState.PAIRED);
    const reloaded = new PairingStore(ctx.store.file, ctx.keystore).load();
    assert.ok(reloaded.get(deviceIdOf(ctx.app.publicRaw)));
    assert.strictEqual(fs.statSync(ctx.store.file).mode & 0o777, 0o600);
  });

  await test('PR-01 确认回调收到设备名和 16 位指纹', async () => {
    const ctx = setup();
    let seen;
    ctx.setConfirm(async (info) => { seen = info; return true; });
    const qr = ctx.session.issue();
    await ctx.session.handleRequest(buildRequest(qr, ctx.app, 'Pixel 8'));
    assert.strictEqual(seen.deviceName, 'Pixel 8');
    assert.match(seen.fingerprint, /^[0-9a-f]{16}$/);
  });

  await test('PR-02 MAC 错误：失败计数 +1，回到 CODE_ISSUED', async () => {
    const ctx = setup();
    const qr = ctx.session.issue();
    const req = buildRequest(qr, ctx.app, 'Pixel');
    req.mac = flipByte(req.mac);
    const result = await ctx.session.handleRequest(req);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'bad_mac');
    assert.strictEqual(ctx.session.failures, 1);
    assert.strictEqual(ctx.session.state, PairingState.CODE_ISSUED);
  });

  await test('PR-03 配对码 5 分钟过期', async () => {
    const ctx = setup();
    const qr = ctx.session.issue();
    ctx.clock.advance(CODE_TTL_MS);
    assert.strictEqual(ctx.session.state, PairingState.EXPIRED);
    assert.strictEqual(await ctx.session.handleRequest(buildRequest(qr, ctx.app, 'Pixel')), null);
  });

  await test('PR-04 同一配对码使用两次：第二次被丢弃', async () => {
    const ctx = setup();
    const qr = ctx.session.issue();
    await ctx.session.handleRequest(buildRequest(qr, ctx.app, 'Pixel'));
    assert.strictEqual(await ctx.session.handleRequest(buildRequest(qr, generate(), 'Other')), null);
  });

  await test('PR-05 格式非法的请求：丢弃且不计入失败次数', async () => {
    const ctx = setup();
    const qr = ctx.session.issue();
    const good = buildRequest(qr, ctx.app, 'Pixel');
    const bad = [
      { ...good, appPub: b64(Buffer.alloc(10)) },
      { ...good, mac: 'not base64!' },
      { ...good, deviceName: '' },
      { ...good, deviceName: 'x'.repeat(65) },
      { ...good, deviceName: 'evil‮name' },
      { ...good, appPub: b64(Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)])) },
      { ...good, type: 'other' },
    ];
    for (const req of bad) assert.strictEqual(await ctx.session.handleRequest(req), null);
    assert.strictEqual(ctx.session.failures, 0);
    assert.strictEqual(ctx.session.state, PairingState.CODE_ISSUED);
  });

  await test('PR-06 中间人替换 appPub 并重新计算 MAC（不知道 K）', async () => {
    const ctx = setup();
    const qr = ctx.session.issue();
    const attacker = generate();
    const req = buildRequest({ ...qr, k: b64(crypto.randomBytes(32)) }, attacker, 'Pixel');
    const result = await ctx.session.handleRequest(req);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(ctx.store.list().length, 0);
  });

  await test('PR-07 知道 K 但签名不是对应私钥签的', async () => {
    const ctx = setup();
    const qr = ctx.session.issue();
    const req = buildRequest(qr, ctx.app, 'Pixel');
    const other = buildRequest(qr, { privateKey: generate().privateKey, publicRaw: ctx.app.publicRaw }, 'Pixel');
    req.sig = other.sig;
    const result = await ctx.session.handleRequest(req);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(ctx.store.list().length, 0);
  });

  await test('PR-08 Mac 终端输入 n：配对失败，不写记录', async () => {
    const ctx = setup({ confirmAnswer: false });
    const qr = ctx.session.issue();
    const result = await ctx.session.handleRequest(buildRequest(qr, ctx.app, 'Pixel'));
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'rejected');
    assert.strictEqual(verifyResult(qr, ctx.app.publicRaw, result).reason, 'rejected');
    assert.strictEqual(ctx.session.state, PairingState.REJECTED);
    assert.strictEqual(ctx.store.list().length, 0);
  });

  await test('PR-09 pair_result 被篡改：App 拒绝', async () => {
    const ctx = setup();
    const qr = ctx.session.issue();
    const result = await ctx.session.handleRequest(buildRequest(qr, ctx.app, 'Pixel'));
    const fake = generate();
    assert.strictEqual(verifyResult(qr, ctx.app.publicRaw, { ...result, macPub: b64(fake.publicRaw) }).ok, false);
    assert.strictEqual(verifyResult(qr, ctx.app.publicRaw, { ...result, ok: false }).ok, false);
    assert.strictEqual(verifyResult(qr, ctx.app.publicRaw, { ...result, sig: flipByte(result.sig, 5) }).ok, false);
    assert.strictEqual(verifyResult(qr, ctx.app.publicRaw, { ...result, mac: flipByte(result.mac) }).ok, false);
  });

  await test('PR-11 paired.json 被修改：加载时报篡改', async () => {
    const ctx = await pairedSetup();
    const doc = JSON.parse(fs.readFileSync(ctx.store.file, 'utf8'));
    doc.devices.push({ deviceId: 'ff'.repeat(16), name: 'evil', pub: b64(generate().publicRaw), pairedAt: 0 });
    fs.writeFileSync(ctx.store.file, JSON.stringify(doc));
    assert.throws(() => new PairingStore(ctx.store.file, ctx.keystore).load(), PairingStoreTamperedError);
    fs.writeFileSync(ctx.store.file, '{not json');
    assert.throws(() => new PairingStore(ctx.store.file, ctx.keystore).load(), PairingStoreTamperedError);
  });

  await test('PR-12（存储部分）按设备名删除后，握手被拒绝', async () => {
    const ctx = await pairedSetup();
    assert.strictEqual(ctx.store.remove('Pixel').length, 1);
    const { reply, accepted } = handshake(ctx);
    assert.strictEqual(accepted, false);
    assert.strictEqual(reply.reason, 'unpaired');
  });

  await test('PR-14 rotate-identity 后旧配对设备握手失败', async () => {
    const ctx = await pairedSetup();
    const rotated = Identity.rotate(ctx.keystore);
    ctx.store.clear();
    const init = new HandshakeInitiator({ app: ctx.app, macPub: ctx.identity.publicRaw });
    const resp = new HandshakeResponder({ identity: rotated, store: ctx.store });
    const { reply } = resp.onHello(init.hello());
    assert.strictEqual(reply.type, 'hello_reject');
    assert.strictEqual(init.onReject(reply).authentic, false, '新身份签的拒绝不能被旧公钥验证通过');
  });

  // ====== 配对状态机（SM） ======
  await test('SM-22 连续 3 次 MAC 错误：LOCKED，正确的码也不再接受', async () => {
    const ctx = setup();
    const qr = ctx.session.issue();
    for (let i = 0; i < 3; i++) {
      const req = buildRequest(qr, ctx.app, 'Pixel');
      req.mac = flipByte(req.mac);
      await ctx.session.handleRequest(req);
    }
    assert.strictEqual(ctx.session.state, PairingState.LOCKED);
    assert.strictEqual(await ctx.session.handleRequest(buildRequest(qr, ctx.app, 'Pixel')), null);
  });

  await test('SM-23 错 1 次后用正确的码：AWAITING_CONFIRM → PAIRED', async () => {
    const ctx = setup();
    const qr = ctx.session.issue();
    const bad = buildRequest(qr, ctx.app, 'Pixel');
    bad.mac = flipByte(bad.mac);
    await ctx.session.handleRequest(bad);
    const result = await ctx.session.handleRequest(buildRequest(qr, ctx.app, 'Pixel'));
    assert.strictEqual(result.ok, true);
    assert.deepStrictEqual(ctx.states, [
      'CODE_ISSUED', 'VERIFYING', 'CODE_ISSUED', 'VERIFYING', 'AWAITING_CONFIRM', 'PAIRED',
    ]);
  });

  await test('SM-24 AWAITING_CONFIRM 2 分钟没有输入：REJECTED', async () => {
    const ctx = setup();
    ctx.setConfirm(() => new Promise(() => {}));
    const qr = ctx.session.issue();
    const pending = ctx.session.handleRequest(buildRequest(qr, ctx.app, 'Pixel'));
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(ctx.session.state, PairingState.AWAITING_CONFIRM);
    ctx.clock.advance(CONFIRM_TTL_MS);
    const result = await pending;
    assert.strictEqual(result.ok, false);
    assert.strictEqual(ctx.session.state, PairingState.REJECTED);
  });

  await test('SM-25 重新运行 pair：旧配对码作废', async () => {
    const ctx = setup();
    const qr = ctx.session.issue();
    ctx.session.cancel();
    assert.strictEqual(ctx.session.state, PairingState.EXPIRED);
    assert.strictEqual(await ctx.session.handleRequest(buildRequest(qr, ctx.app, 'Pixel')), null);
  });

  // ====== 握手（HS） ======
  await test('HS-01 正常三步握手：两端得到相同的传输密钥', async () => {
    const ctx = await pairedSetup();
    const { appKeys, macKeys } = fullHandshake(ctx);
    assert.ok(appKeys.a2m.equals(macKeys.a2m));
    assert.ok(appKeys.m2a.equals(macKeys.m2a));
    assert.ok(appKeys.connId.equals(macKeys.connId));
    assert.ok(!appKeys.a2m.equals(appKeys.m2a), '两个方向的密钥不同');
    assert.strictEqual(macKeys.device.name, 'Pixel');
    assert.strictEqual(macKeys.version, 2);
  });

  await test('HS-02 中间人替换 hello 中的 eA：App 验签失败', async () => {
    const ctx = await pairedSetup();
    const attacker = generate();
    const { init, reply } = handshake(ctx, { mutateHello: (h) => ({ ...h, eA: b64(attacker.publicRaw) }) });
    assert.throws(() => init.onAck(reply), (e) => e instanceof HandshakeError && e.reason === 'bad_sig');
  });

  await test('HS-03 中间人替换 hello_ack 中的 eM：App 验签失败', async () => {
    const ctx = await pairedSetup();
    const { init, reply } = handshake(ctx);
    assert.throws(() => init.onAck({ ...reply, eM: b64(generate().publicRaw) }), HandshakeError);
  });

  await test('HS-04 hello_fin 签名错误：Agent 拒绝', async () => {
    const ctx = await pairedSetup();
    const { init, resp, reply } = handshake(ctx);
    const { fin } = init.onAck(reply);
    assert.throws(() => resp.onFin({ ...fin, box: flipByte(fin.box, 3) }), HandshakeError);
    const impostor = new HandshakeInitiator({ app: { privateKey: generate().privateKey, publicRaw: ctx.app.publicRaw }, macPub: ctx.identity.publicRaw });
    const resp2 = new HandshakeResponder({ identity: ctx.identity, store: ctx.store });
    const { reply: reply2 } = resp2.onHello(impostor.hello());
    const { fin: fin2 } = impostor.onAck(reply2);
    assert.throws(() => resp2.onFin(fin2), (e) => e.reason === 'bad_sig');
  });

  await test('HS-05 重放旧的 hello：无法完成握手', async () => {
    const ctx = await pairedSetup();
    const { hello, init, reply } = handshake(ctx);
    init.onAck(reply);
    const resp2 = new HandshakeResponder({ identity: ctx.identity, store: ctx.store });
    const { reply: reply2, accepted } = resp2.onHello(hello);
    assert.strictEqual(accepted, true);
    assert.notStrictEqual(reply2.nM, reply.nM, '新的握手使用新的随机数');
    assert.throws(() => resp2.onFin({ type: 'hello_fin', box: b64(crypto.randomBytes(80)) }), HandshakeError);
  });

  await test('HS-06 篡改 versions 列表（降级）：签名校验失败', async () => {
    const ctx = await pairedSetup();
    const init = new HandshakeInitiator({ app: ctx.app, macPub: ctx.identity.publicRaw, versions: [2, 3] });
    const resp = new HandshakeResponder({ identity: ctx.identity, store: ctx.store, versions: [2, 3] });
    const hello = init.hello();
    const { reply } = resp.onHello({ ...hello, versions: [2] });
    assert.throws(() => init.onAck(reply), (e) => e.reason === 'bad_sig');
  });

  await test('HS-07 未配对设备：签名的 hello_reject(unpaired)', async () => {
    const ctx = setup();
    const { init, reply, accepted } = handshake(ctx);
    assert.strictEqual(accepted, false);
    assert.deepStrictEqual(init.onReject(reply), { authentic: true, reason: 'unpaired' });
  });

  await test('HS-08 relay 伪造的 hello_reject：不被采信', async () => {
    const ctx = await pairedSetup();
    const init = new HandshakeInitiator({ app: ctx.app, macPub: ctx.identity.publicRaw });
    const hello = init.hello();
    const forged = { type: 'hello_reject', reason: 'unpaired', supported: [2], nA: hello.nA, sig: b64(crypto.randomBytes(64)) };
    assert.strictEqual(init.onReject(forged).authentic, false);
    const replayed = handshake(setup()).reply;
    assert.strictEqual(init.onReject(replayed).authentic, false, '别的握手的拒绝消息不能复用');
  });

  await test('HS-07b 版本没有交集：签名的 hello_reject(version)', async () => {
    const ctx = await pairedSetup();
    const { init, reply } = handshake(ctx, { init: { versions: [3] } });
    assert.deepStrictEqual(init.onReject(reply), { authentic: true, reason: 'version' });
  });

  await test('HS-09 无效曲线点：拒绝', async () => {
    const ctx = await pairedSetup();
    const badPoint = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]);
    const r1 = handshake(ctx, { mutateHello: (h) => ({ ...h, eA: b64(badPoint) }) });
    assert.strictEqual(r1.reply, null);
    const r2 = handshake(ctx);
    assert.throws(() => r2.init.onAck({ ...r2.reply, eM: b64(badPoint) }), (e) => e.reason === 'malformed');
  });

  // ====== 加密帧（HS-11 ~ HS-14） ======
  await test('加密帧：双向收发正常', async () => {
    const ctx = await pairedSetup();
    const { appKeys, macKeys } = fullHandshake(ctx);
    const app = new FrameCipher(appKeys, 'app');
    const mac = new FrameCipher(macKeys, 'mac');
    for (let i = 0; i < 5; i++) {
      assert.deepStrictEqual(mac.decrypt(app.encrypt({ type: 'ping', t: i })), { type: 'ping', t: i });
      assert.deepStrictEqual(app.decrypt(mac.encrypt({ type: 'pong', t: i, s: '中文' })), { type: 'pong', t: i, s: '中文' });
    }
  });

  await test('HS-11 计数器跳号（丢 1 帧）：断开', async () => {
    const ctx = await pairedSetup();
    const { appKeys, macKeys } = fullHandshake(ctx);
    const app = new FrameCipher(appKeys, 'app');
    const mac = new FrameCipher(macKeys, 'mac');
    app.encrypt({ n: 0 });
    assert.throws(() => mac.decrypt(app.encrypt({ n: 1 })), (e) => e instanceof FrameError && e.reason === 'counter');
  });

  await test('HS-12 同一连接内重放：断开', async () => {
    const ctx = await pairedSetup();
    const { appKeys, macKeys } = fullHandshake(ctx);
    const app = new FrameCipher(appKeys, 'app');
    const mac = new FrameCipher(macKeys, 'mac');
    const frame = app.encrypt({ n: 0 });
    mac.decrypt(frame);
    assert.throws(() => mac.decrypt(frame), (e) => e.reason === 'counter');
  });

  await test('HS-13 把一个连接的帧放到另一个连接：解密失败', async () => {
    const ctx = await pairedSetup();
    const c1 = fullHandshake(ctx);
    const c2 = fullHandshake(ctx);
    const frame = new FrameCipher(c1.appKeys, 'app').encrypt({ n: 0 });
    assert.throws(() => new FrameCipher(c2.macKeys, 'mac').decrypt(frame), (e) => e.reason === 'auth');
  });

  await test('HS-14 反射帧（A2M 帧发回给 App）：方向不匹配', async () => {
    const ctx = await pairedSetup();
    const { appKeys } = fullHandshake(ctx);
    const app = new FrameCipher(appKeys, 'app');
    assert.throws(() => app.decrypt(app.encrypt({ n: 0 })), (e) => e.reason === 'direction');
  });

  await test('加密帧：篡改密文或格式错误', async () => {
    const ctx = await pairedSetup();
    const { appKeys, macKeys } = fullHandshake(ctx);
    const app = new FrameCipher(appKeys, 'app');
    const mac = new FrameCipher(macKeys, 'mac');
    assert.throws(() => mac.decrypt(flipByte(app.encrypt({ n: 0 }), 20)), (e) => e.reason === 'auth');
    assert.throws(() => mac.decrypt('AAAA'), (e) => e.reason === 'format');
    assert.throws(() => mac.decrypt(42), (e) => e.reason === 'format');
  });

  // ====== 测试向量（HS-10，Node 端） ======
  await test('HS-10 测试向量：复算握手与密钥派生，结果与向量文件一致', async () => {
    const { fromScalar, verify } = require('../v2/identity');
    const vectorFile = path.join(__dirname, '..', '..', 'test', 'vectors', 'handshake-v2.json');
    const v = JSON.parse(fs.readFileSync(vectorFile, 'utf8'));
    const mac = fromScalar(v.keys.macIdentity.scalar);
    const app = fromScalar(v.keys.appIdentity.scalar);
    assert.strictEqual(b64(mac.publicRaw), v.keys.macIdentity.publicRaw);
    assert.strictEqual(b64(app.publicRaw), v.keys.appIdentity.publicRaw);

    // 配对请求：MAC 确定，签名可验证
    const req = buildRequest(v.pairing.qr, app, v.pairing.request.deviceName);
    assert.strictEqual(req.mac, v.pairing.request.mac);

    // 用固定的临时密钥和随机数复算 hello，并用向量里的 hello_ack 完成握手
    const init = new HandshakeInitiator({
      app, macPub: mac.publicRaw,
      ephemeral: fromScalar(v.keys.appEphemeral.scalar),
      nonce: unb64(v.handshake.hello.nA),
    });
    assert.deepStrictEqual(init.hello(), v.handshake.hello);
    const { keys } = init.onAck(v.handshake.helloAck);
    assert.strictEqual(b64(keys.th3), v.handshake.th3);
    assert.strictEqual(b64(keys.a2m), v.handshake.trafficA2M);
    assert.strictEqual(b64(keys.m2a), v.handshake.trafficM2A);
    assert.strictEqual(b64(keys.connId), v.handshake.connId);

    // 加密帧：按顺序解密，并且用相同计数器重新加密得到相同字节
    const appRx = new FrameCipher(keys, 'app');
    const macRx = new FrameCipher(keys, 'mac');
    const appTx = new FrameCipher(keys, 'app');
    const macTx = new FrameCipher(keys, 'mac');
    for (const f of v.frames) {
      const rx = f.dir === 'A2M' ? macRx : appRx;
      const tx = f.dir === 'A2M' ? appTx : macTx;
      assert.deepStrictEqual(rx.decrypt(f.payload), f.plaintext);
      assert.strictEqual(tx.encrypt(f.plaintext), f.payload);
    }
    assert.ok(verify(app.publicRaw, Buffer.alloc(0), Buffer.alloc(64)) === false);
  });

  // ====== 输出 ======
  console.log('\nv2 密码学核心测试\n');
  results.forEach((r) => console.log(r));
  console.log(`\n通过: ${passed}, 失败: ${failed}\n`);
  process.exit(failed > 0 ? 1 : 0);
}

run();
