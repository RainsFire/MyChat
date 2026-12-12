/**
 * 应用内更新：Mac 发布 APK，App 经现有的端到端加密通道分块下载。
 *
 * 发布（publish-apk）：读取 APK 的包名 / versionCode / versionName（aapt2），复制到 <dataDir>/update/app.apk，
 *   写 manifest.json（含 sha256）。守护进程收到 update-published 控制命令后推送持久事件 update_available。
 *
 * App 消息：
 *   update_check {cid}                         → update_check_result {cid, update: Info|null}（持久，体积小）
 *   update_chunk {cid, sha256, offset, length} → update_chunk_result {cid, sha256, offset, data(base64), eof}
 *     分块是**临时消息**：不入 outbox、不带 seq，断线就丢，App 超时后用新 cid 重新请求这一块。
 *     几十 MB 的文件如果走持久 outbox，会整份写进 SQLite 并在重连时重放。
 *
 * 完整性：sha256 随 update_check_result / update_available 经加密通道送达；App 下载完核对整个文件，
 *   安装时系统还会校验签名必须与已安装版本一致。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { execFileSync } = require('child_process');

/** 单块上限 512 KB（base64 后约 700 KB 一帧） */
const MAX_CHUNK = 512 * 1024;
const SHA_RE = /^[0-9a-f]{64}$/;

/** 找 aapt2：ANDROID_HOME / 默认 SDK 路径下最新的 build-tools */
function findAapt2() {
  const roots = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, path.join(os.homedir(), 'Library/Android/sdk')].filter(Boolean);
  for (const root of roots) {
    const bt = path.join(root, 'build-tools');
    if (!fs.existsSync(bt)) continue;
    const versions = fs.readdirSync(bt).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const v of versions) {
      const p = path.join(bt, v, 'aapt2');
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

/** 从 aapt2 dump badging 的输出里取包名和版本 */
function parseBadging(out) {
  const m = /package: name='([^']+)' versionCode='(\d+)' versionName='([^']*)'/.exec(out);
  if (!m) throw new Error('无法从 APK 读取包名和版本');
  return { packageName: m[1], versionCode: Number(m[2]), versionName: m[3] };
}

function sha256File(file) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(1024 * 1024);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

class UpdateServer {
  /**
   * @param {object} opts
   * @param {string} opts.dataDir
   * @param {{emit(e: object): void, emitTransient(e: object): boolean}} opts.channel
   * @param {object} [opts.log]
   */
  constructor({ dataDir, channel, log = console }) {
    this.dir = path.join(dataDir, 'update');
    this.channel = channel;
    this.log = log;
    this._cache = null;
  }

  /**
   * 发布一个 APK（CLI 调用，不需要守护进程在运行）
   * @param {string} dataDir
   * @param {string} apkPath
   * @param {object} [opts]
   * @param {(apk: string) => {packageName: string, versionCode: number, versionName: string}} [opts.readInfo] 测试用
   * @returns {object} manifest
   */
  static publish(dataDir, apkPath, opts = {}) {
    const src = path.resolve(apkPath);
    if (!fs.statSync(src).isFile()) throw new Error(`不是文件：${src}`);
    const readInfo = opts.readInfo || ((apk) => {
      const aapt = findAapt2();
      if (!aapt) throw new Error('找不到 aapt2（Android SDK build-tools），无法读取 APK 版本');
      return parseBadging(execFileSync(aapt, ['dump', 'badging', apk], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
    });
    const info = readInfo(src);
    const dir = path.join(dataDir, 'update');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const prev = UpdateServer.readManifest(dir);
    if (prev && prev.packageName === info.packageName && prev.versionCode > info.versionCode) {
      throw new Error(`已发布的版本 ${prev.versionName}（${prev.versionCode}）比这个 APK（${info.versionCode}）新；不能回退`);
    }
    // 先写临时文件再改名：下载中的 App 要么读到旧文件、要么读到新文件，不会读到一半
    const tmp = path.join(dir, `app.apk.${process.pid}.tmp`);
    fs.copyFileSync(src, tmp);
    const manifest = {
      ...info,
      size: fs.statSync(tmp).size,
      sha256: sha256File(tmp),
      publishedAt: Date.now(),
    };
    fs.renameSync(tmp, path.join(dir, 'app.apk'));
    const mtmp = path.join(dir, `manifest.json.${process.pid}.tmp`);
    fs.writeFileSync(mtmp, JSON.stringify(manifest, null, 2), { mode: 0o600 });
    fs.renameSync(mtmp, path.join(dir, 'manifest.json'));
    return manifest;
  }

  static readManifest(dir) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
      if (!m || !SHA_RE.test(m.sha256) || !Number.isInteger(m.size) || !Number.isInteger(m.versionCode)) return null;
      return m;
    } catch (e) {
      return null;
    }
  }

  /** 当前发布的版本（manifest 改动后自动重新读取） */
  info() {
    let st;
    try {
      st = fs.statSync(path.join(this.dir, 'manifest.json'));
    } catch (e) {
      this._cache = null;
      return null;
    }
    if (!this._cache || this._cache.mtimeMs !== st.mtimeMs) this._cache = { mtimeMs: st.mtimeMs, m: UpdateServer.readManifest(this.dir) };
    return this._cache.m;
  }

  _public(m) {
    return m && { packageName: m.packageName, versionCode: m.versionCode, versionName: m.versionName, size: m.size, sha256: m.sha256, publishedAt: m.publishedAt };
  }

  handlers() {
    return {
      update_check: (msg) => this.channel.emit({ type: 'update_check_result', cid: msg.cid, update: this._public(this.info()) }),
      update_chunk: (msg) => this.chunk(msg),
    };
  }

  _err(msg, code, message) {
    this.channel.emit({ type: 'error', code, message, cid: msg.cid, sid: null });
  }

  chunk(msg) {
    const m = this.info();
    if (!m) return this._err(msg, 'update_not_found', '没有已发布的更新');
    if (msg.sha256 !== m.sha256) return this._err(msg, 'update_changed', '发布的版本已变化，请重新检查更新');
    const offset = msg.offset;
    const length = Math.min(Number.isInteger(msg.length) ? msg.length : MAX_CHUNK, MAX_CHUNK);
    if (!Number.isInteger(offset) || offset < 0 || offset >= m.size || length <= 0) return this._err(msg, 'invalid_request', 'bad offset/length');
    const n = Math.min(length, m.size - offset);
    const buf = Buffer.alloc(n);
    const fd = fs.openSync(path.join(this.dir, 'app.apk'), 'r');
    try {
      fs.readSync(fd, buf, 0, n, offset);
    } finally {
      fs.closeSync(fd);
    }
    this.channel.emitTransient({ type: 'update_chunk_result', cid: msg.cid, sha256: m.sha256, offset, data: buf.toString('base64'), eof: offset + n >= m.size });
    return undefined;
  }

  /** publish-apk 之后由控制命令触发：推送给手机（持久事件，离线时重连后送达） */
  announce() {
    const m = this.info();
    if (!m) return null;
    this.log.info?.(`[UPDATE] 已发布 ${m.packageName} ${m.versionName}（${m.versionCode}），${(m.size / 1048576).toFixed(1)} MB`);
    this.channel.emit({ type: 'update_available', update: this._public(m) });
    return m;
  }
}

module.exports = { UpdateServer, parseBadging, findAapt2, sha256File, MAX_CHUNK };
