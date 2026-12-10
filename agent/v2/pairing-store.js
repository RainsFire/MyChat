/**
 * 已配对设备列表（paired.json）
 *
 * 文件内容用钥匙串里的 HMAC 密钥签名，启动时校验。
 * 校验失败说明文件被篡改（例如被 Claude 用 Bash 植入攻击者公钥），Agent 必须拒绝所有连接。
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { sha256 } = require('./identity');

const MAC_KEY_NAME = 'store-mac';

class PairingStoreTamperedError extends Error {}

/**
 * deviceId = SHA-256(appPub) 的前 16 字节
 * @param {Buffer} appPub
 * @returns {Buffer}
 */
function deviceIdOf(appPub) {
  return sha256(appPub).subarray(0, 16);
}

class PairingStore {
  /**
   * @param {string} file paired.json 路径
   * @param {{get(name: string): Buffer|null, set(name: string, value: Buffer): void}} keystore
   */
  constructor(file, keystore) {
    this.file = file;
    this.keystore = keystore;
    this.devices = [];
  }

  _macKey() {
    let key = this.keystore.get(MAC_KEY_NAME);
    if (!key) {
      key = crypto.randomBytes(32);
      this.keystore.set(MAC_KEY_NAME, key);
    }
    return key;
  }

  _mac(devices) {
    return crypto.createHmac('sha256', this._macKey()).update(JSON.stringify(devices)).digest('hex');
  }

  /**
   * 读取并校验。文件不存在视为空列表。
   * @throws {PairingStoreTamperedError}
   */
  load() {
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (e) {
      if (e.code === 'ENOENT') {
        this.devices = [];
        return this;
      }
      throw new PairingStoreTamperedError(`paired.json unreadable: ${e.message}`);
    }
    if (!doc || !Array.isArray(doc.devices) || typeof doc.mac !== 'string') {
      throw new PairingStoreTamperedError('paired.json malformed');
    }
    const expected = Buffer.from(this._mac(doc.devices), 'hex');
    const actual = Buffer.from(doc.mac, 'hex');
    if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
      throw new PairingStoreTamperedError('paired.json signature mismatch');
    }
    this.devices = doc.devices;
    return this;
  }

  _save() {
    const tmp = `${this.file}.tmp`;
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, JSON.stringify({ devices: this.devices, mac: this._mac(this.devices) }, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  /**
   * @param {Buffer} deviceId 16 字节
   * @returns {{deviceId: string, name: string, pub: string, pairedAt: number}|null}
   */
  get(deviceId) {
    const hex = deviceId.toString('hex');
    return this.devices.find((d) => d.deviceId === hex) || null;
  }

  /**
   * 添加或覆盖（同一公钥重新配对时更新名称和时间）
   * @param {Buffer} appPub
   * @param {string} name
   * @param {number} now
   */
  add(appPub, name, now) {
    const deviceId = deviceIdOf(appPub).toString('hex');
    this.devices = this.devices.filter((d) => d.deviceId !== deviceId);
    this.devices.push({ deviceId, name, pub: appPub.toString('base64'), pairedAt: now });
    this._save();
    return deviceId;
  }

  /**
   * 按 deviceId（hex）或设备名删除
   * @returns {Array<object>} 被删除的设备
   */
  remove(idOrName) {
    const removed = this.devices.filter((d) => d.deviceId === idOrName || d.name === idOrName);
    this.devices = this.devices.filter((d) => !removed.includes(d));
    this._save();
    return removed;
  }

  clear() {
    this.devices = [];
    this._save();
  }

  list() {
    return this.devices.slice();
  }
}

module.exports = { PairingStore, PairingStoreTamperedError, deviceIdOf };
