/**
 * 密钥存储
 *
 * - MacKeychain：生产环境，存 macOS 钥匙串。写入时通过 `security -i` 的标准输入传命令，
 *   秘密不出现在命令行参数里（ps 看不到）。
 * - FileKeyStore：测试用，存在指定目录（权限 0600）。
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ACCOUNT = 'mychat';

class MacKeychain {
  /**
   * @param {string} [prefix] 钥匙串条目的 service 前缀，SIT 和生产环境分开
   */
  constructor(prefix = 'mychat') {
    this.prefix = prefix;
  }

  _service(name) {
    if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`invalid key name: ${name}`);
    return `${this.prefix}-${name}`;
  }

  /**
   * @param {string} name
   * @returns {Buffer|null}
   */
  get(name) {
    try {
      const out = execFileSync('security', ['find-generic-password', '-a', ACCOUNT, '-s', this._service(name), '-w'], {
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      return Buffer.from(out.toString().trim(), 'hex');
    } catch (e) {
      return null;
    }
  }

  /**
   * @param {string} name
   * @param {Buffer} value
   */
  set(name, value) {
    const cmd = `add-generic-password -U -a ${ACCOUNT} -s ${this._service(name)} -w ${value.toString('hex')}\n`;
    execFileSync('security', ['-i'], { input: cmd, stdio: ['pipe', 'ignore', 'pipe'] });
    const back = this.get(name);
    if (!back || !back.equals(value)) throw new Error(`keychain write failed: ${name}`);
  }
}

class FileKeyStore {
  /**
   * @param {string} dir
   */
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  _file(name) {
    if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`invalid key name: ${name}`);
    return path.join(this.dir, `${name}.key`);
  }

  get(name) {
    try {
      return Buffer.from(fs.readFileSync(this._file(name), 'utf8').trim(), 'hex');
    } catch (e) {
      return null;
    }
  }

  set(name, value) {
    fs.writeFileSync(this._file(name), value.toString('hex'), { mode: 0o600 });
  }
}

module.exports = { MacKeychain, FileKeyStore };
