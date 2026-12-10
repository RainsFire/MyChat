/**
 * P-256 身份密钥、签名与临时 ECDH
 *
 * - 公钥统一用 65 字节未压缩点（0x04 ‖ X ‖ Y）传输
 * - 签名统一用 r‖s 各 32 字节（IEEE P1363），不用 DER
 * - 收到的公钥一律校验格式并由 OpenSSL 校验点在曲线上
 */

const crypto = require('crypto');

const CURVE = 'prime256v1';
const PUB_LEN = 65;
const SIG_LEN = 64;

function b64url(buf) {
  return Buffer.from(buf).toString('base64url');
}

/**
 * 65 字节未压缩点 → KeyObject（同时完成曲线校验）
 * @param {Buffer} raw
 * @returns {crypto.KeyObject}
 */
function publicKeyFromRaw(raw) {
  if (!Buffer.isBuffer(raw) || raw.length !== PUB_LEN || raw[0] !== 0x04) {
    throw new Error('invalid public key encoding');
  }
  const jwk = { kty: 'EC', crv: 'P-256', x: b64url(raw.subarray(1, 33)), y: b64url(raw.subarray(33)) };
  try {
    return crypto.createPublicKey({ key: jwk, format: 'jwk' });
  } catch (e) {
    throw new Error('public key not on curve');
  }
}

/**
 * KeyObject → 65 字节未压缩点
 * @param {crypto.KeyObject} key 公钥或私钥
 * @returns {Buffer}
 */
function rawFromKey(key) {
  const pub = key.type === 'private' ? crypto.createPublicKey(key) : key;
  const jwk = pub.export({ format: 'jwk' });
  return Buffer.concat([Buffer.from([0x04]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
}

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest();
}

/**
 * @param {crypto.KeyObject} privateKey
 * @param {Buffer} data
 * @returns {Buffer} 64 字节 r‖s
 */
function sign(privateKey, data) {
  return crypto.sign('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' });
}

/**
 * @param {Buffer} publicRaw 65 字节公钥
 * @param {Buffer} data
 * @param {Buffer} sig 64 字节 r‖s
 * @returns {boolean}
 */
function verify(publicRaw, data, sig) {
  if (!Buffer.isBuffer(sig) || sig.length !== SIG_LEN) return false;
  try {
    return crypto.verify('sha256', data, { key: publicKeyFromRaw(publicRaw), dsaEncoding: 'ieee-p1363' }, sig);
  } catch (e) {
    return false;
  }
}

/**
 * 生成 P-256 密钥对（身份或临时）
 * @returns {{privateKey: crypto.KeyObject, publicRaw: Buffer}}
 */
function generate() {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: CURVE });
  return { privateKey, publicRaw: rawFromKey(privateKey) };
}

/**
 * 从 PKCS#8 DER 恢复私钥
 * @param {Buffer} der
 */
function privateKeyFromDer(der) {
  return crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
}

/**
 * 由 32 字节标量构造私钥（只用于测试向量）
 * @param {string} hex
 * @returns {{privateKey: crypto.KeyObject, publicRaw: Buffer}}
 */
function fromScalar(hex) {
  const ecdhKey = crypto.createECDH(CURVE);
  ecdhKey.setPrivateKey(Buffer.from(hex, 'hex'));
  const pub = ecdhKey.getPublicKey();
  const jwk = {
    kty: 'EC', crv: 'P-256',
    d: Buffer.from(hex, 'hex').toString('base64url'),
    x: b64url(pub.subarray(1, 33)),
    y: b64url(pub.subarray(33)),
  };
  const privateKey = crypto.createPrivateKey({ key: jwk, format: 'jwk' });
  return { privateKey, publicRaw: rawFromKey(privateKey) };
}

function privateKeyToDer(privateKey) {
  return privateKey.export({ format: 'der', type: 'pkcs8' });
}

/**
 * ECDH 共享秘密（32 字节 X 坐标）
 * @param {crypto.KeyObject} privateKey
 * @param {Buffer} peerRaw 对方 65 字节公钥（会做曲线校验）
 */
function ecdh(privateKey, peerRaw) {
  return crypto.diffieHellman({ privateKey, publicKey: publicKeyFromRaw(peerRaw) });
}

/**
 * Mac 长期身份：首次运行时生成，私钥存进 keystore
 */
class Identity {
  /**
   * @param {crypto.KeyObject} privateKey
   */
  constructor(privateKey) {
    this.privateKey = privateKey;
    this.publicRaw = rawFromKey(privateKey);
    this.fingerprint = sha256(this.publicRaw);
  }

  sign(data) {
    return sign(this.privateKey, data);
  }

  /**
   * @param {{get(name: string): Buffer|null, set(name: string, value: Buffer): void}} keystore
   * @param {string} [name]
   * @returns {Identity}
   */
  static loadOrCreate(keystore, name = 'identity') {
    const der = keystore.get(name);
    if (der) return new Identity(privateKeyFromDer(der));
    const { privateKey } = generate();
    keystore.set(name, privateKeyToDer(privateKey));
    return new Identity(privateKey);
  }

  /**
   * 生成新身份并覆盖旧的（rotate-identity）
   */
  static rotate(keystore, name = 'identity') {
    const { privateKey } = generate();
    keystore.set(name, privateKeyToDer(privateKey));
    return new Identity(privateKey);
  }
}

module.exports = {
  PUB_LEN,
  SIG_LEN,
  Identity,
  generate,
  sign,
  verify,
  ecdh,
  sha256,
  publicKeyFromRaw,
  rawFromKey,
  privateKeyFromDer,
  privateKeyToDer,
  fromScalar,
};
