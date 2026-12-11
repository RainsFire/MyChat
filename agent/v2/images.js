/**
 * 聊天图片（设计文档 6.1）
 *
 * 原图保存到 ~/.mychat-files/images/<sid>/<msgUuid>-<n>.<ext>，用 macOS 自带的 sips 生成 256px 缩略图
 * <msgUuid>-<n>.thumb.jpg。msgUuid 就是 user_message 的 cid（同时写进 SDKUserMessage.uuid），
 * 所以加载历史时可以按 (消息 uuid, 序号) 找到对应文件。
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const THUMB_PX = 256;
const { O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW } = fs.constants;

class ImageStore {
  /**
   * @param {object} opts
   * @param {string} opts.filesDir ~/.mychat-files
   * @param {object} [opts.log]
   * @param {typeof execFile} [opts.exec] 测试可替换
   */
  constructor({ filesDir, log = console, exec = execFile }) {
    this.root = path.join(filesDir, 'images');
    this.log = log;
    this.exec = exec;
  }

  _dir(sid) {
    if (!UUID_RE.test(sid)) throw Object.assign(new Error('bad sid'), { code: 'invalid_request' }); // SEC-18
    return path.join(this.root, sid);
  }

  _check(sid, msgUuid) {
    const dir = this._dir(sid);
    if (!UUID_RE.test(msgUuid)) throw Object.assign(new Error('带图片的消息 cid 必须是 UUID'), { code: 'invalid_request' });
    return dir;
  }

  /**
   * 同步写入原图（调用方在 cid 去重的事务里），缩略图异步生成
   * @param {string} sid
   * @param {string} msgUuid
   * @param {Array<{mime: string, data: string}>} images
   * @returns {Promise<void>} 缩略图全部生成（或失败）后完成
   */
  save(sid, msgUuid, images) {
    const dir = this._check(sid, msgUuid);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const written = [];
    images.forEach((im, n) => {
      const file = path.join(dir, `${msgUuid}-${n}.${EXT[im.mime] || 'bin'}`);
      let fd;
      try {
        fd = fs.openSync(file, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
      } catch (e) {
        if (e.code === 'EEXIST') return; // 同一条消息重复处理
        throw e;
      }
      try {
        fs.writeSync(fd, Buffer.from(im.data, 'base64'));
      } finally {
        fs.closeSync(fd);
      }
      written.push({ file, thumb: path.join(dir, `${msgUuid}-${n}.thumb.jpg`) });
    });
    return Promise.all(written.map((w) => this._thumbnail(w.file, w.thumb)));
  }

  _thumbnail(src, dst) {
    return new Promise((resolve) => {
      this.exec('sips', ['-Z', String(THUMB_PX), '-s', 'format', 'jpeg', '-s', 'formatOptions', '70', src, '--out', dst], { timeout: 15000 }, (err) => {
        if (err) {
          this.log.warn?.(`[IMAGES] 缩略图生成失败 ${path.basename(src)}: ${err.message}`);
        } else {
          try { fs.chmodSync(dst, 0o600); } catch (e) { /* ignore */ }
        }
        resolve();
      });
    });
  }

  /** 缩略图的 base64；没有时返回 null */
  thumb(sid, msgUuid, n) {
    try {
      return fs.readFileSync(path.join(this._check(sid, msgUuid), `${msgUuid}-${n}.thumb.jpg`)).toString('base64');
    } catch (e) {
      return null;
    }
  }
}

module.exports = { ImageStore, UUID_RE };
