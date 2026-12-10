/**
 * 设备配对（设计文档 3.3 / 状态机 11.3）
 *
 * 二维码携带 256 位随机密钥 K 和 Mac 公钥指纹。App 用 K 计算 HMAC 并用自己的身份私钥签名，
 * Agent 校验通过后还需要用户在 Mac 终端输入 y 确认，才写入配对记录。
 */

const crypto = require('crypto');
const { encode, b64, unb64 } = require('./wire');
const { sign, verify, sha256, publicKeyFromRaw, PUB_LEN, SIG_LEN } = require('./identity');
const { deviceIdOf } = require('./pairing-store');
const { realClock } = require('./clock');

const CODE_TTL_MS = 5 * 60 * 1000;
const CONFIRM_TTL_MS = 2 * 60 * 1000;
const MAX_FAILURES = 3;
const MAX_DEVICE_NAME = 64;

const S = Object.freeze({
  IDLE: 'IDLE',
  CODE_ISSUED: 'CODE_ISSUED',
  VERIFYING: 'VERIFYING',
  AWAITING_CONFIRM: 'AWAITING_CONFIRM',
  PAIRED: 'PAIRED',
  REJECTED: 'REJECTED',
  EXPIRED: 'EXPIRED',
  LOCKED: 'LOCKED',
});

function requestContent(pairId, macFp, appPub, deviceName) {
  return encode('mychat-pair-v2', [pairId, macFp, appPub, deviceName]);
}

function resultContent(pairId, appPub, ok, reason, macPub) {
  return encode('mychat-pair-result', [pairId, sha256(appPub), Buffer.from([ok ? 1 : 0]), reason || '', macPub]);
}

function hmac(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function safeEqual(a, b) {
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * 解析 pair_request。格式不合法返回 null（不计入失败次数）。
 */
function parseRequest(msg) {
  try {
    if (!msg || msg.type !== 'pair_request') return null;
    const deviceName = msg.deviceName;
    if (typeof deviceName !== 'string' || deviceName.length === 0 || deviceName.length > MAX_DEVICE_NAME) return null;
    if (/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/.test(deviceName)) return null;
    const req = {
      pairId: unb64(msg.pairId, 16),
      appPub: unb64(msg.appPub, PUB_LEN),
      mac: unb64(msg.mac, 32),
      sig: unb64(msg.sig, SIG_LEN),
      deviceName,
    };
    publicKeyFromRaw(req.appPub);
    return req;
  } catch (e) {
    return null;
  }
}

/**
 * Agent 端的一次配对会话（一个配对码）
 */
class PairingSession {
  /**
   * @param {object} opts
   * @param {import('./identity').Identity} opts.identity Mac 身份
   * @param {import('./pairing-store').PairingStore} opts.store
   * @param {(info: {deviceName: string, fingerprint: string}) => Promise<boolean>} opts.confirm 终端确认
   * @param {string} opts.relay relay 地址，写进二维码
   * @param {object} [opts.clock]
   * @param {(state: string) => void} [opts.onState]
   */
  constructor({ identity, store, confirm, relay, clock = realClock, onState = () => {} }) {
    this.identity = identity;
    this.store = store;
    this.confirm = confirm;
    this.relay = relay;
    this.clock = clock;
    this.onState = onState;
    this.state = S.IDLE;
    this.failures = 0;
    this.timer = null;
  }

  _to(state) {
    this.state = state;
    this.onState(state);
    if ([S.PAIRED, S.REJECTED, S.EXPIRED, S.LOCKED].includes(state)) {
      this.clock.clearTimeout(this.timer);
      this.key = null;
    }
  }

  /**
   * 生成配对码
   * @returns {object} 二维码内容
   */
  issue() {
    if (this.state !== S.IDLE) throw new Error(`cannot issue in state ${this.state}`);
    this.pairId = crypto.randomBytes(16);
    this.key = crypto.randomBytes(32);
    this.timer = this.clock.setTimeout(() => {
      if (this.state === S.CODE_ISSUED || this.state === S.VERIFYING) this._to(S.EXPIRED);
    }, CODE_TTL_MS);
    this._to(S.CODE_ISSUED);
    return { v: 2, pairId: b64(this.pairId), k: b64(this.key), macFp: b64(this.identity.fingerprint), relay: this.relay };
  }

  /**
   * 作废配对码（重新运行 pair 时）
   */
  cancel() {
    if (this.state === S.CODE_ISSUED || this.state === S.VERIFYING) this._to(S.EXPIRED);
  }

  _result(req, ok, reason) {
    const content = resultContent(req.pairId, req.appPub, ok, reason, this.identity.publicRaw);
    return {
      type: 'pair_result',
      pairId: b64(req.pairId),
      ok,
      reason: reason || '',
      macPub: b64(this.identity.publicRaw),
      sig: b64(this.identity.sign(content)),
      mac: b64(hmac(this.key, content)),
    };
  }

  /**
   * 处理 pair_request
   * @returns {Promise<object|null>} 要发回的 pair_result；被丢弃时返回 null
   */
  async handleRequest(msg) {
    if (this.state !== S.CODE_ISSUED) return null;
    const req = parseRequest(msg);
    if (!req || !req.pairId.equals(this.pairId)) return null;

    this._to(S.VERIFYING);
    const content = requestContent(req.pairId, this.identity.fingerprint, req.appPub, req.deviceName);
    const macOk = safeEqual(req.mac, hmac(this.key, content));
    const sigOk = macOk && verify(req.appPub, content, req.sig);
    if (!sigOk) {
      this.failures++;
      const result = this._result(req, false, 'bad_mac');
      this._to(this.failures >= MAX_FAILURES ? S.LOCKED : S.CODE_ISSUED);
      return result;
    }

    this._to(S.AWAITING_CONFIRM);
    const fingerprint = sha256(req.appPub).toString('hex').slice(0, 16);
    let confirmTimer;
    const timeout = new Promise((resolve) => {
      confirmTimer = this.clock.setTimeout(() => resolve(false), CONFIRM_TTL_MS);
    });
    const accepted = await Promise.race([this.confirm({ deviceName: req.deviceName, fingerprint }), timeout]);
    this.clock.clearTimeout(confirmTimer);
    if (this.state !== S.AWAITING_CONFIRM) return null;

    if (!accepted) {
      const result = this._result(req, false, 'rejected');
      this._to(S.REJECTED);
      return result;
    }
    this.store.add(req.appPub, req.deviceName, this.clock.now());
    const result = this._result(req, true, '');
    this._to(S.PAIRED);
    return result;
  }
}

/**
 * 手机端：构造 pair_request（App 用 Kotlin 实现同样逻辑；这里供测试和模拟客户端使用）
 * @param {object} qr 二维码内容
 * @param {{privateKey: import('crypto').KeyObject, publicRaw: Buffer}} app App 身份
 * @param {string} deviceName
 */
function buildRequest(qr, app, deviceName) {
  const pairId = unb64(qr.pairId, 16);
  const key = unb64(qr.k, 32);
  const macFp = unb64(qr.macFp, 32);
  const content = requestContent(pairId, macFp, app.publicRaw, deviceName);
  return {
    type: 'pair_request',
    pairId: qr.pairId,
    appPub: b64(app.publicRaw),
    deviceName,
    mac: b64(hmac(key, content)),
    sig: b64(sign(app.privateKey, content)),
  };
}

/**
 * 手机端：校验 pair_result
 * @returns {{ok: boolean, reason: string, macPub?: Buffer}} 校验失败时 ok=false, reason='invalid'
 */
function verifyResult(qr, appPub, msg) {
  try {
    const pairId = unb64(qr.pairId, 16);
    const key = unb64(qr.k, 32);
    const macFp = unb64(qr.macFp, 32);
    if (msg.type !== 'pair_result' || !unb64(msg.pairId, 16).equals(pairId)) return { ok: false, reason: 'invalid' };
    const macPub = unb64(msg.macPub, PUB_LEN);
    if (!sha256(macPub).equals(macFp)) return { ok: false, reason: 'invalid' };
    const ok = msg.ok === true;
    const reason = typeof msg.reason === 'string' ? msg.reason : '';
    const content = resultContent(pairId, appPub, ok, reason, macPub);
    if (!safeEqual(unb64(msg.mac, 32), hmac(key, content))) return { ok: false, reason: 'invalid' };
    if (!verify(macPub, content, unb64(msg.sig, SIG_LEN))) return { ok: false, reason: 'invalid' };
    return ok ? { ok: true, reason: '', macPub } : { ok: false, reason };
  } catch (e) {
    return { ok: false, reason: 'invalid' };
  }
}

module.exports = {
  PairingSession,
  PairingState: S,
  buildRequest,
  verifyResult,
  deviceIdOf,
  CODE_TTL_MS,
  CONFIRM_TTL_MS,
  MAX_FAILURES,
};
