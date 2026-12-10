/**
 * 加密帧（设计文档 3.5）
 *
 *   payload = base64(nonce ‖ ciphertext ‖ tag)
 *   nonce   = 方向标记(4 字节) ‖ 计数器(8 字节，大端，从 0 开始)
 *   AAD     = 方向标记 ‖ connId
 *
 * 接收方要求计数器严格逐个递增，同一连接内的重放、重排、丢帧都会让连接断开。
 */

const crypto = require('crypto');

const DIR_A2M = Buffer.from('A2M\0', 'latin1');
const DIR_M2A = Buffer.from('M2A\0', 'latin1');
const COUNTER_LIMIT = 2 ** 32;

class FrameError extends Error {
  /**
   * @param {string} reason format | direction | counter | auth | rekey
   */
  constructor(reason) {
    super(`frame error: ${reason}`);
    this.reason = reason;
  }
}

class FrameCipher {
  /**
   * @param {object} keys 握手结果
   * @param {Buffer} keys.a2m
   * @param {Buffer} keys.m2a
   * @param {Buffer} keys.connId
   * @param {'mac'|'app'} role 本端角色
   */
  constructor({ a2m, m2a, connId }, role) {
    const isMac = role === 'mac';
    this.sendKey = isMac ? m2a : a2m;
    this.recvKey = isMac ? a2m : m2a;
    this.sendDir = isMac ? DIR_M2A : DIR_A2M;
    this.recvDir = isMac ? DIR_A2M : DIR_M2A;
    this.connId = connId;
    this.sendCounter = 0;
    this.recvCounter = 0;
  }

  /**
   * @param {object} obj 内层消息
   * @returns {string} payload
   */
  encrypt(obj) {
    if (this.sendCounter >= COUNTER_LIMIT) throw new FrameError('rekey');
    const nonce = Buffer.alloc(12);
    this.sendDir.copy(nonce, 0);
    nonce.writeBigUInt64BE(BigInt(this.sendCounter), 4);
    this.sendCounter++;
    const cipher = crypto.createCipheriv('aes-256-gcm', this.sendKey, nonce);
    cipher.setAAD(Buffer.concat([this.sendDir, this.connId]));
    const ct = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(obj), 'utf8')), cipher.final()]);
    return Buffer.concat([nonce, ct, cipher.getAuthTag()]).toString('base64');
  }

  /**
   * @param {string} payload
   * @returns {object}
   * @throws {FrameError} 调用方收到异常后必须断开连接
   */
  decrypt(payload) {
    if (typeof payload !== 'string') throw new FrameError('format');
    const buf = Buffer.from(payload, 'base64');
    if (buf.length < 12 + 16) throw new FrameError('format');
    const nonce = buf.subarray(0, 12);
    if (!nonce.subarray(0, 4).equals(this.recvDir)) throw new FrameError('direction');
    if (nonce.readBigUInt64BE(4) !== BigInt(this.recvCounter)) throw new FrameError('counter');
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.recvKey, nonce);
    decipher.setAAD(Buffer.concat([this.recvDir, this.connId]));
    decipher.setAuthTag(buf.subarray(buf.length - 16));
    let pt;
    try {
      pt = Buffer.concat([decipher.update(buf.subarray(12, buf.length - 16)), decipher.final()]);
    } catch (e) {
      throw new FrameError('auth');
    }
    this.recvCounter++;
    try {
      return JSON.parse(pt.toString('utf8'));
    } catch (e) {
      throw new FrameError('format');
    }
  }
}

module.exports = { FrameCipher, FrameError, DIR_A2M, DIR_M2A };
