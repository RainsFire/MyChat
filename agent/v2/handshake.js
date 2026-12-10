/**
 * SIGMA-I 三步握手（设计文档 3.4）
 *
 *   App → Mac  hello      { versions, deviceId, eA, nA }
 *   Mac → App  hello_ack  { v, eM, nM, box: Enc(k_hs_m2a, sigM(TH2)) }
 *   App → Mac  hello_fin  { box: Enc(k_hs_a2m, sigA(TH3)) }
 *
 * 转录哈希用长度前缀拼接的字段计算，不依赖 JSON 字节，Node 与 Kotlin 结果一致：
 *   TH2 = SHA-256("mychat-hs-v2" ‖ LP(versions) ‖ LP(deviceId) ‖ LP(eA) ‖ LP(nA) ‖ LP(v) ‖ LP(eM) ‖ LP(nM))
 *   TH3 = SHA-256(TH2 ‖ box2)
 */

const crypto = require('crypto');
const { encode, b64, unb64 } = require('./wire');
const { generate, ecdh, sign, verify, sha256, publicKeyFromRaw, PUB_LEN, SIG_LEN } = require('./identity');
const { deviceIdOf } = require('./pairing-store');

const SUPPORTED_VERSIONS = [2];
const NONCE_LEN = 32;
const BOX_LEN = SIG_LEN + 16;
const ZERO_IV = Buffer.alloc(12);

class HandshakeError extends Error {
  /**
   * @param {string} reason unpaired | bad_sig | version | malformed | state
   */
  constructor(reason, message) {
    super(message || reason);
    this.reason = reason;
  }
}

function transcript2(versions, deviceId, eA, nA, v, eM, nM) {
  return sha256(encode('mychat-hs-v2', [Buffer.from(versions), deviceId, eA, nA, Buffer.from([v]), eM, nM]));
}

function hkdf64(ss, salt, label, th) {
  const out = Buffer.from(crypto.hkdfSync('sha256', ss, salt, Buffer.concat([Buffer.from(label), th]), 64));
  return { a2m: out.subarray(0, 32), m2a: out.subarray(32) };
}

/**
 * 握手阶段的一次性密钥，IV 固定为全零（每个密钥只加密一次）
 */
function seal(key, aad, plaintext) {
  const cipher = crypto.createCipheriv('aes-256-gcm', key, ZERO_IV);
  cipher.setAAD(aad);
  return Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
}

function open(key, aad, box) {
  if (box.length !== BOX_LEN) throw new HandshakeError('malformed', 'bad box length');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, ZERO_IV);
  decipher.setAAD(aad);
  decipher.setAuthTag(box.subarray(box.length - 16));
  try {
    return Buffer.concat([decipher.update(box.subarray(0, box.length - 16)), decipher.final()]);
  } catch (e) {
    throw new HandshakeError('bad_sig', 'box authentication failed');
  }
}

function rejectContent(reason, nA) {
  return encode('mychat-reject', [reason, nA]);
}

function parseVersions(versions) {
  if (!Array.isArray(versions) || versions.length === 0 || versions.length > 16) return null;
  if (!versions.every((v) => Number.isInteger(v) && v >= 0 && v <= 255)) return null;
  return versions;
}

/**
 * 握手完成后的会话参数
 * @typedef {{a2m: Buffer, m2a: Buffer, connId: Buffer, deviceId: Buffer, th3: Buffer}} SessionKeys
 */

/**
 * Mac 端（响应方）。每个握手尝试一个实例。
 */
class HandshakeResponder {
  /**
   * @param {object} opts
   * @param {import('./identity').Identity} opts.identity
   * @param {import('./pairing-store').PairingStore} opts.store
   * @param {number[]} [opts.versions]
   * @param {{privateKey: crypto.KeyObject, publicRaw: Buffer}} [opts.ephemeral] 仅测试向量使用
   * @param {Buffer} [opts.nonce] 仅测试向量使用
   */
  constructor({ identity, store, versions = SUPPORTED_VERSIONS, ephemeral, nonce }) {
    this.identity = identity;
    this.store = store;
    this.versions = versions;
    this.eph = ephemeral || generate();
    this.nM = nonce || crypto.randomBytes(NONCE_LEN);
    this.state = 'AWAIT_HELLO';
  }

  _reject(reason, nA) {
    return {
      type: 'hello_reject',
      reason,
      supported: this.versions,
      nA: b64(nA),
      sig: b64(this.identity.sign(rejectContent(reason, nA))),
    };
  }

  /**
   * @returns {{reply: object, accepted: boolean}} accepted=false 时 reply 为 hello_reject 或 null（格式错误直接丢弃）
   */
  onHello(msg) {
    if (this.state !== 'AWAIT_HELLO') return { reply: null, accepted: false };
    let versions, deviceId, eA, nA;
    try {
      versions = parseVersions(msg.versions);
      deviceId = unb64(msg.deviceId, 16);
      eA = unb64(msg.eA, PUB_LEN);
      nA = unb64(msg.nA, NONCE_LEN);
      if (!versions) throw new Error('versions');
      publicKeyFromRaw(eA);
    } catch (e) {
      this.state = 'FAILED';
      return { reply: null, accepted: false };
    }

    const device = this.store.get(deviceId);
    if (!device) {
      this.state = 'FAILED';
      return { reply: this._reject('unpaired', nA), accepted: false };
    }
    const common = this.versions.filter((v) => versions.includes(v));
    if (common.length === 0) {
      this.state = 'FAILED';
      return { reply: this._reject('version', nA), accepted: false };
    }
    const v = Math.max(...common);

    this.device = device;
    this.devicePub = Buffer.from(device.pub, 'base64');
    if (!deviceIdOf(this.devicePub).equals(deviceId)) {
      this.state = 'FAILED';
      return { reply: this._reject('unpaired', nA), accepted: false };
    }
    this.deviceId = deviceId;
    this.nA = nA;
    this.v = v;

    const ss = ecdh(this.eph.privateKey, eA);
    this.th2 = transcript2(versions, deviceId, eA, nA, v, this.eph.publicRaw, this.nM);
    this.salt = Buffer.concat([nA, this.nM]);
    this.ss = ss;
    this.hs = hkdf64(ss, this.salt, 'mychat hs', this.th2);
    const box2 = seal(this.hs.m2a, this.th2, this.identity.sign(this.th2));
    this.th3 = sha256(Buffer.concat([this.th2, box2]));
    this.state = 'AWAIT_FIN';
    return {
      reply: { type: 'hello_ack', v, eM: b64(this.eph.publicRaw), nM: b64(this.nM), box: b64(box2) },
      accepted: true,
    };
  }

  /**
   * @returns {SessionKeys & {device: object, version: number}}
   * @throws {HandshakeError}
   */
  onFin(msg) {
    if (this.state !== 'AWAIT_FIN') throw new HandshakeError('state', `unexpected hello_fin in ${this.state}`);
    this.state = 'FAILED';
    let box3;
    try {
      box3 = unb64(msg.box, BOX_LEN);
    } catch (e) {
      throw new HandshakeError('malformed', 'bad hello_fin');
    }
    const sigA = open(this.hs.a2m, this.th3, box3);
    if (!verify(this.devicePub, this.th3, sigA)) throw new HandshakeError('bad_sig', 'device signature invalid');
    const traffic = hkdf64(this.ss, this.salt, 'mychat traffic', this.th3);
    this.state = 'DONE';
    this.ss = null;
    return {
      a2m: traffic.a2m,
      m2a: traffic.m2a,
      connId: this.th3.subarray(0, 16),
      th3: this.th3,
      deviceId: this.deviceId,
      device: this.device,
      version: this.v,
    };
  }
}

/**
 * 手机端（发起方）。App 用 Kotlin 实现同样逻辑；这里供测试、测试向量和模拟客户端使用。
 */
class HandshakeInitiator {
  /**
   * @param {object} opts
   * @param {{privateKey: crypto.KeyObject, publicRaw: Buffer}} opts.app App 身份
   * @param {Buffer} opts.macPub 配对时保存的 Mac 公钥
   * @param {number[]} [opts.versions]
   * @param {{privateKey: crypto.KeyObject, publicRaw: Buffer}} [opts.ephemeral]
   * @param {Buffer} [opts.nonce]
   */
  constructor({ app, macPub, versions = SUPPORTED_VERSIONS, ephemeral, nonce }) {
    this.app = app;
    this.macPub = macPub;
    this.versions = versions;
    this.eph = ephemeral || generate();
    this.nA = nonce || crypto.randomBytes(NONCE_LEN);
    this.deviceId = deviceIdOf(app.publicRaw);
    this.state = 'INIT';
  }

  hello() {
    this.state = 'AWAIT_ACK';
    return { type: 'hello', versions: this.versions, deviceId: b64(this.deviceId), eA: b64(this.eph.publicRaw), nA: b64(this.nA) };
  }

  /**
   * @returns {{fin: object, keys: SessionKeys & {version: number}}}
   * @throws {HandshakeError}
   */
  onAck(msg) {
    if (this.state !== 'AWAIT_ACK') throw new HandshakeError('state', `unexpected hello_ack in ${this.state}`);
    this.state = 'FAILED';
    let eM, nM, box2;
    const v = msg.v;
    try {
      eM = unb64(msg.eM, PUB_LEN);
      nM = unb64(msg.nM, NONCE_LEN);
      box2 = unb64(msg.box, BOX_LEN);
      publicKeyFromRaw(eM);
    } catch (e) {
      throw new HandshakeError('malformed', 'bad hello_ack');
    }
    if (!this.versions.includes(v)) throw new HandshakeError('version', `unsupported version ${v}`);

    const ss = ecdh(this.eph.privateKey, eM);
    const th2 = transcript2(this.versions, this.deviceId, this.eph.publicRaw, this.nA, v, eM, nM);
    const salt = Buffer.concat([this.nA, nM]);
    const hs = hkdf64(ss, salt, 'mychat hs', th2);
    const sigM = open(hs.m2a, th2, box2);
    if (!verify(this.macPub, th2, sigM)) throw new HandshakeError('bad_sig', 'mac signature invalid');

    const th3 = sha256(Buffer.concat([th2, box2]));
    const box3 = seal(hs.a2m, th3, sign(this.app.privateKey, th3));
    const traffic = hkdf64(ss, salt, 'mychat traffic', th3);
    this.state = 'DONE';
    return {
      fin: { type: 'hello_fin', box: b64(box3) },
      keys: { a2m: traffic.a2m, m2a: traffic.m2a, connId: th3.subarray(0, 16), th3, deviceId: this.deviceId, version: v },
    };
  }

  /**
   * 校验 hello_reject。只有签名有效时才可以相信其中的原因。
   * @returns {{authentic: boolean, reason: string}}
   */
  onReject(msg) {
    try {
      const nA = unb64(msg.nA, NONCE_LEN);
      const reason = String(msg.reason);
      const ok = nA.equals(this.nA) && verify(this.macPub, rejectContent(reason, nA), unb64(msg.sig, SIG_LEN));
      return { authentic: ok, reason: ok ? reason : 'unauthenticated' };
    } catch (e) {
      return { authentic: false, reason: 'unauthenticated' };
    }
  }
}

module.exports = { HandshakeResponder, HandshakeInitiator, HandshakeError, SUPPORTED_VERSIONS };
