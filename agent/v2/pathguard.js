/**
 * 路径保护（PathGuard，设计文档 3.8）
 *
 * 根目录是整个 ~/，敏感路径强制拒绝。App 侧操作（dir_list、文件下载、上传落盘）的检查：
 *   1. NFC 规范化 → realpath → 带分隔符的前缀判断（/Users/alex/ 而不是 /Users/alex）
 *   2. 按 inode 比较：从目标逐级向上 stat，任何一级与拒绝根目录的 (dev, ino) 相同就拒绝
 *      —— APFS 不区分大小写、不区分 Unicode 规范化形式，~/.SSH 也是同一个 inode
 *   3. 防 TOCTOU：读取用 O_NOFOLLOW 打开后 fstat，与路径重新 realpath + stat 的结果比对；写入用 O_EXCL | O_NOFOLLOW
 *   4. 普通文件 nlink > 1 直接拒绝（硬链接可以让敏感文件出现在允许的目录里）
 *
 * Claude 的工具调用：每个拒绝路径下发 Read(//…) 和 Edit(//…) 两条 disallowedTools 规则。
 * 对 Bash 只是尽力拦截（残余风险见 3.14）。
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const { O_RDONLY, O_NOFOLLOW, O_CREAT, O_EXCL, O_WRONLY } = fs.constants;

/** 默认拒绝列表（相对主目录），3.8 */
const DEFAULT_DENY = [
  '.ssh', '.gnupg',
  '.aws', '.kube', '.docker/config.json', '.netrc', '.git-credentials', '.npmrc', '.pypirc',
  '.config',
  '.zsh_history', '.bash_history',
  '.claude.json', '.claude/.credentials.json', '.mychat',
  'Library/Keychains', 'Library/Cookies', 'Library/Messages', 'Library/Mail', 'Library/Safari',
  'Library/Application Support/Google/Chrome', 'Library/Application Support/Firefox',
  'Library/Containers/com.tencent.xinWeChat',
];

const MAX_ENTRIES = 2000;

class PathError extends Error {
  /** @param {'path_denied'|'path_not_found'|'invalid_request'} code */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function key(st) {
  return `${st.dev}:${st.ino}`;
}

class PathGuard {
  /**
   * @param {object} [opts]
   * @param {string} [opts.home]
   * @param {string[]} [opts.extraDeny] 自定义拒绝项（相对主目录或绝对路径，SEC-14）
   * @param {boolean} [opts.caseVariants] V5 未确认前，为 disallowedTools 额外下发全小写 / 全大写变体
   * @param {object} [opts.log]
   */
  constructor({ home = os.homedir(), extraDeny = [], caseVariants = true, log = console } = {}) {
    this.home = fs.realpathSync(home);
    this.homePrefix = this.home.endsWith(path.sep) ? this.home : this.home + path.sep;
    this.caseVariants = caseVariants;
    this.log = log;
    const entries = [...DEFAULT_DENY, ...extraDeny];
    /** 拒绝项：{abs, lower, stat|null} */
    this.deny = [];
    const seen = new Set();
    for (const e of entries) {
      const abs = path.normalize(path.isAbsolute(e) ? e : path.join(this.home, e)).normalize('NFC');
      if (seen.has(abs.toLowerCase())) continue;
      seen.add(abs.toLowerCase());
      this.deny.push({ abs, lower: abs.toLowerCase(), key: null });
    }
    this.refresh();
  }

  /** 记录拒绝项的 (dev, ino)。不存在的项之后可能被创建，每次检查前会补查 */
  refresh() {
    for (const d of this.deny) {
      if (d.key) continue;
      try {
        d.key = key(fs.statSync(d.abs));
      } catch (e) {
        d.key = null;
      }
    }
    this.denyKeys = new Set(this.deny.filter((d) => d.key).map((d) => d.key));
  }

  /** 拒绝列表（展示用，~ 开头） */
  denyRoots() {
    return this.deny.map((d) => (d.abs.startsWith(this.homePrefix) ? `~/${d.abs.slice(this.homePrefix.length)}` : d.abs));
  }

  _inHome(real) {
    return real === this.home || real.startsWith(this.homePrefix);
  }

  /** 字符串层面的兜底比较（拒绝项还不存在时；大小写不敏感，与 APFS 一致） */
  _denyByName(p) {
    const lower = p.normalize('NFC').toLowerCase();
    return this.deny.some((d) => lower === d.lower || lower.startsWith(d.lower + path.sep));
  }

  /** 从 real 逐级向上到主目录，任何一级是拒绝根目录就返回 true */
  _denyByInode(real) {
    this.refresh();
    let cur = real;
    for (;;) {
      try {
        if (this.denyKeys.has(key(fs.statSync(cur)))) return true;
      } catch (e) {
        /* 不存在的级别跳过 */
      }
      if (cur === this.home || cur === path.dirname(cur)) return false;
      cur = path.dirname(cur);
    }
  }

  /**
   * 解析 App 给的路径（绝对路径或 ~ 开头），返回检查通过的真实路径
   * @throws {PathError}
   */
  resolve(p) {
    if (typeof p !== 'string' || p.length === 0 || p.length > 4096 || p.includes('\0')) throw new PathError('invalid_request', 'bad path');
    let s = p.normalize('NFC');
    if (s === '~') s = this.home;
    else if (s.startsWith('~/')) s = path.join(this.home, s.slice(2));
    if (!path.isAbsolute(s)) throw new PathError('invalid_request', 'path must be absolute');
    s = path.normalize(s);
    // 先按名字挡一次（不存在的拒绝项、或者 realpath 失败前）
    if (this._denyByName(s)) throw new PathError('path_denied', 'path is in the deny list');
    let real;
    try {
      real = fs.realpathSync(s).normalize('NFC');
    } catch (e) {
      throw new PathError('path_not_found', 'path does not exist');
    }
    if (!this._inHome(real)) throw new PathError('path_denied', 'outside home directory');
    if (this._denyByName(real) || this._denyByInode(real)) throw new PathError('path_denied', 'path is in the deny list');
    return real;
  }

  /** 会话 cwd：必须是主目录下的目录 */
  checkDir(p) {
    const real = this.resolve(p);
    if (!fs.statSync(real).isDirectory()) throw new PathError('path_not_found', 'not a directory');
    return real;
  }

  /**
   * 新建文件夹（dir_create，2026-12-12）：父目录走完整检查；名字只允许单层、不能是 . / ..、不含 / 和控制字符；
   * 新路径按名字再查一次拒绝列表（例如在 ~ 下新建 .ssh）。不递归、已存在报 already_exists。
   * @returns {string} 新目录的真实路径
   */
  makeDir(parent, name) {
    const dir = this.checkDir(parent);
    if (typeof name !== 'string') throw new PathError('invalid_request', 'bad name');
    const n = name.normalize('NFC').trim();
    // eslint-disable-next-line no-control-regex
    if (!n || n === '.' || n === '..' || n.includes('/') || /[\u0000-\u001f\u007f]/.test(n) || Buffer.byteLength(n) > 255) {
      throw new PathError('invalid_request', 'bad folder name');
    }
    const target = path.join(dir, n);
    if (this._denyByName(target)) throw new PathError('path_denied', 'path is in the deny list');
    try {
      fs.mkdirSync(target, { mode: 0o755 });
    } catch (e) {
      if (e.code === 'EEXIST') throw new PathError('already_exists', 'already exists');
      throw new PathError('internal', e.message);
    }
    return this.checkDir(target);
  }

  /**
   * dir_list：拒绝列表中的条目不返回（SS-15）
   * @returns {{path: string, entries: Array<{name: string, isDir: boolean}>}}
   */
  listDir(p) {
    const real = this.checkDir(p);
    this.refresh();
    const entries = [];
    for (const ent of fs.readdirSync(real, { withFileTypes: true })) {
      if (entries.length >= MAX_ENTRIES) break;
      const full = path.join(real, ent.name);
      let target;
      try {
        // 每个条目都走完整检查：软链接指向拒绝目录**内部**的文件、或指向主目录之外，同样不显示
        target = this.resolve(full);
      } catch (e) {
        continue;
      }
      entries.push({ name: ent.name.normalize('NFC'), isDir: fs.statSync(target).isDirectory() });
    }
    entries.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
    return { path: real, entries };
  }

  /**
   * 安全地打开文件读取（文件下载，SEC-08 / SEC-09）
   * @param {string} p
   * @param {{afterCheck?: (real: string) => void}} [hooks] 测试用：在检查和打开之间插入操作
   * @returns {{fd: number, size: number, path: string}} 调用方负责 closeSync(fd)
   */
  openForRead(p, hooks = {}) {
    const real = this.resolve(p);
    hooks.afterCheck?.(real);
    let fd;
    try {
      fd = fs.openSync(real, O_RDONLY | O_NOFOLLOW);
    } catch (e) {
      throw new PathError(e.code === 'ELOOP' ? 'path_denied' : 'path_not_found', `open failed: ${e.code}`);
    }
    try {
      const fst = fs.fstatSync(fd);
      if (!fst.isFile()) throw new PathError('path_denied', 'not a regular file');
      if (fst.nlink > 1) throw new PathError('path_denied', 'hard-linked file'); // SEC-09
      // 打开后再解析一次路径并比对 inode，防止检查与打开之间被替换（SEC-08）
      const again = this.resolve(p);
      if (key(fs.statSync(again)) !== key(fst)) throw new PathError('path_denied', 'file changed during open');
      return { fd, size: fst.size, path: again };
    } catch (e) {
      fs.closeSync(fd);
      throw e;
    }
  }

  /**
   * 在已检查的目录里独占创建文件（上传落盘）：O_CREAT | O_EXCL | O_NOFOLLOW，重名时加序号重试
   * @returns {{fd: number, path: string, name: string}}
   */
  createExclusive(dir, name) {
    const realDir = this.checkDir(dir);
    if (!name || name.includes('/') || name === '.' || name === '..') throw new PathError('invalid_request', 'bad file name');
    const ext = path.extname(name);
    const base = name.slice(0, name.length - ext.length);
    for (let i = 0; i < 1000; i++) {
      const candidate = i === 0 ? name : `${base} (${i})${ext}`;
      const full = path.join(realDir, candidate);
      try {
        const fd = fs.openSync(full, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
        return { fd, path: full, name: candidate };
      } catch (e) {
        if (e.code !== 'EEXIST') throw new PathError('path_denied', `create failed: ${e.code}`);
      }
    }
    throw new PathError('invalid_request', 'too many files with the same name');
  }

  /**
   * 下发给 SDK 的 disallowedTools：每个拒绝路径 Read + Edit 两条（Read 拦不住 NotebookEdit，所以保留 Edit）
   * 绝对路径的规则写法是 //绝对路径
   */
  /** 拒绝路径的绝对路径（含 realpath），供 Bash 沙盒的 denyRead / denyWrite 使用：操作系统层面拦截，脚本、符号链接、大小写变体都绕不过 */
  sandboxDenyPaths() {
    const out = new Set();
    for (const d of this.deny) {
      out.add(d.abs);
      try {
        out.add(fs.realpathSync(d.abs));
      } catch (e) { /* 不存在 */ }
    }
    return [...out];
  }

  disallowedTools() {
    const rules = new Set();
    const add = (abs, isDir) => {
      const spec = `/${abs}${isDir ? '/**' : ''}`;
      rules.add(`Read(${spec})`);
      rules.add(`Edit(${spec})`);
    };
    for (const d of this.deny) {
      let isDir = true;
      let real = d.abs;
      try {
        const st = fs.statSync(d.abs);
        isDir = st.isDirectory();
        real = fs.realpathSync(d.abs);
      } catch (e) {
        isDir = !path.extname(d.abs) && !/history$|\.netrc$|credentials$/.test(d.abs);
      }
      const variants = new Set([d.abs, real]);
      if (this.caseVariants) {
        // V5 未确认规则匹配是否区分大小写：额外下发主目录以下部分全小写 / 全大写的变体
        for (const v of [...variants]) {
          if (v.startsWith(this.homePrefix)) {
            const rest = v.slice(this.homePrefix.length);
            variants.add(this.homePrefix + rest.toLowerCase());
            variants.add(this.homePrefix + rest.toUpperCase());
          }
        }
      }
      for (const v of variants) add(v, isDir);
    }
    return [...rules];
  }
}

module.exports = { PathGuard, PathError, DEFAULT_DENY };
