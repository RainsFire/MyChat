/**
 * 生成 v2 密码学测试向量：test/vectors/handshake-v2.json
 *
 * Node 和 Kotlin 两端都读这个文件，验证配对、握手、密钥派生、加密帧的实现完全一致（HS-10）。
 * 私钥、临时密钥、随机数都是固定值；ECDSA 签名本身带随机性，所以向量里记录生成的签名，
 * 另一端负责"验证签名 + 复算其余所有确定性的值"。
 *
 * 用法：node test/gen-vectors.js
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Identity, fromScalar } = require('../v2/identity');
const { buildRequest, PairingSession } = require('../v2/pairing');
const { HandshakeResponder, HandshakeInitiator } = require('../v2/handshake');
const { FrameCipher } = require('../v2/frame-cipher');
const { b64 } = require('../v2/wire');

function keyFromScalar(hex) {
  return { ...fromScalar(hex), scalar: hex };
}

/**
 * 内存版 keystore / store，避免写磁盘
 */
function memStore(appPub) {
  return {
    get: (id) => (id.equals(crypto.createHash('sha256').update(appPub).digest().subarray(0, 16))
      ? { deviceId: id.toString('hex'), name: 'vector-device', pub: appPub.toString('base64'), pairedAt: 0 }
      : null),
  };
}

const mac = keyFromScalar('11'.repeat(32));
const app = keyFromScalar('22'.repeat(32));
const ephA = keyFromScalar('33'.repeat(32));
const ephM = keyFromScalar('44'.repeat(32));
const nA = Buffer.alloc(32, 0xa1);
const nM = Buffer.alloc(32, 0xb2);

const identity = new Identity(mac.privateKey);

// 配对
const qr = { v: 2, pairId: b64(Buffer.alloc(16, 0x55)), k: b64(Buffer.alloc(32, 0x66)), macFp: b64(identity.fingerprint), relay: 'ws://relay.test:9091' };
const pairRequest = buildRequest(qr, app, 'vector-device');
// pair_result：Mac 用同一个配对码回复（成功、被拒绝各一条）
const ps = new PairingSession({ identity, store: null, confirm: null, relay: qr.relay });
ps.pairId = Buffer.from(qr.pairId, 'base64');
ps.key = Buffer.from(qr.k, 'base64');
const parsedReq = { pairId: ps.pairId, appPub: app.publicRaw };
const pairResultOk = ps._result(parsedReq, true, '');
const pairResultRejected = ps._result(parsedReq, false, 'rejected');

// 握手
const init = new HandshakeInitiator({ app, macPub: mac.publicRaw, ephemeral: ephA, nonce: nA });
const resp = new HandshakeResponder({ identity, store: memStore(app.publicRaw), ephemeral: ephM, nonce: nM });
const hello = init.hello();
const { reply: helloAck } = resp.onHello(hello);
const { fin: helloFin, keys } = init.onAck(helloAck);
resp.onFin(helloFin);
// hello_reject：未配对的设备（同一个 hello 发给空的 store）
const helloReject = new HandshakeResponder({ identity, store: { get: () => null } }).onHello(hello).reply;

// 加密帧：App → Mac 两帧，Mac → App 一帧
const appCipher = new FrameCipher(keys, 'app');
const macCipher = new FrameCipher(keys, 'mac');
const frames = [
  { dir: 'A2M', counter: 0, plaintext: { v: 2, type: 'resume', lastSeq: 0, epoch: 'AAAAAAAAAAAAAAAAAAAAAA==' } },
  { dir: 'A2M', counter: 1, plaintext: { v: 2, type: 'ping', t: 1 } },
  { dir: 'M2A', counter: 0, plaintext: { v: 2, type: 'pong', t: 1, seq: 1, ts: 1765400000000, s: '中文' } },
].map((f) => ({ ...f, payload: (f.dir === 'A2M' ? appCipher : macCipher).encrypt(f.plaintext) }));

const vectors = {
  description: 'MyChat v2 密码学测试向量。签名带随机性：验证签名，复算其余字段。plaintext 按 JSON.stringify 的字节加密。',
  keys: {
    macIdentity: { scalar: mac.scalar, publicRaw: b64(mac.publicRaw), fingerprint: b64(identity.fingerprint) },
    appIdentity: { scalar: app.scalar, publicRaw: b64(app.publicRaw), deviceId: hello.deviceId },
    macEphemeral: { scalar: ephM.scalar, publicRaw: b64(ephM.publicRaw) },
    appEphemeral: { scalar: ephA.scalar, publicRaw: b64(ephA.publicRaw) },
  },
  pairing: { qr, request: pairRequest, resultOk: pairResultOk, resultRejected: pairResultRejected },
  handshake: {
    hello,
    helloAck,
    helloFin,
    helloReject,
    th3: b64(keys.th3),
    connId: b64(keys.connId),
    trafficA2M: b64(keys.a2m),
    trafficM2A: b64(keys.m2a),
  },
  frames,
};

const out = path.join(__dirname, '..', '..', 'test', 'vectors', 'handshake-v2.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(vectors, null, 2) + '\n');
console.log(`写入 ${out}`);
