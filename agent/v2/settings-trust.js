/**
 * 设置文件的首次确认（SettingsTrust，设计文档 3.10 / 状态机 11.10，决策 D12）
 *
 * 任何克隆下来的仓库都可以自带 .claude/settings.json：hooks 会直接执行命令，放行规则会绕过手机审批。
 * 所以每个设置文件首次出现或内容变化时，都要推到手机确认；确认结果按 (路径, SHA-256) 存 SQLite。
 *
 * 来源与文件：
 *   user    ~/.claude/settings.json
 *   project <cwd>/.claude/settings.json、<cwd>/.mcp.json（project 来源同时会加载其中的 MCP 服务器）
 *   local   <cwd>/.claude/settings.local.json
 * 一个来源只有在它**所有存在的文件**都已确认（哈希一致）时才加入 settingSources。
 * 同一个文件出现在多个来源（cwd 为 ~/ 时 project 就是 user）只确认一次（ST-07）。
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { realClock } = require('./clock');

const MAX_FILE_BYTES = 1024 * 1024;

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function asStrings(v) {
  return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
}

/** 从设置文件里提取需要给用户看的内容 */
function summarize(json, isMcp) {
  const out = { allow: [], ask: [], deny: [], hooks: [], mcpServers: [], plugins: [], other: [] };
  if (!json || typeof json !== 'object') return out;
  const servers = isMcp ? json.mcpServers : json.mcpServers;
  if (servers && typeof servers === 'object') {
    for (const [name, s] of Object.entries(servers)) {
      out.mcpServers.push({ name, command: s && s.command ? [s.command, ...asStrings(s.args)].join(' ') : undefined, url: s && s.url });
    }
  }
  if (isMcp) return out;
  const perms = json.permissions || {};
  out.allow = asStrings(perms.allow);
  out.ask = asStrings(perms.ask);
  out.deny = asStrings(perms.deny);
  if (perms.defaultMode) out.other.push(`permissions.defaultMode = ${perms.defaultMode}`);
  if (Array.isArray(perms.additionalDirectories)) out.other.push(`permissions.additionalDirectories = ${perms.additionalDirectories.join(', ')}`);
  if (json.hooks && typeof json.hooks === 'object') {
    for (const [event, groups] of Object.entries(json.hooks)) {
      for (const g of Array.isArray(groups) ? groups : []) {
        for (const h of Array.isArray(g.hooks) ? g.hooks : []) {
          out.hooks.push({ event, matcher: g.matcher || '', type: h.type, command: h.command ?? h.url ?? JSON.stringify(h) }); // 完整命令（ST-08）
        }
      }
    }
  }
  if (json.enabledPlugins && typeof json.enabledPlugins === 'object') {
    out.plugins = Object.entries(json.enabledPlugins).filter(([, on]) => on).map(([k]) => k);
  }
  for (const k of ['env', 'apiKeyHelper', 'statusLine', 'enableAllProjectMcpServers', 'enabledMcpjsonServers', 'model', 'outputStyle']) {
    if (json[k] !== undefined) out.other.push(`${k} = ${JSON.stringify(json[k]).slice(0, 500)}`);
  }
  return out;
}

class SettingsTrust {
  /**
   * @param {object} opts
   * @param {import('better-sqlite3').Database} opts.db
   * @param {{emit(e: object): void}} opts.channel
   * @param {string} [opts.home]
   * @param {object} [opts.clock]
   * @param {object} [opts.log]
   */
  constructor({ db, channel, home = os.homedir(), clock = realClock, log = console }) {
    this.db = db;
    this.channel = channel;
    this.home = home;
    this.clock = clock;
    this.log = log;
    /** sid → 最近一次推送的 review {reviewId, key} */
    this.reviews = new Map();
    this.waiting = new Set(); // 等待确认的 sid
    this.onResolved = () => {};
    this.q = {
      get: db.prepare('SELECT sha256, trusted FROM settings_trust WHERE path = ?'),
      put: db.prepare(`INSERT INTO settings_trust (path, sha256, trusted, decided_at) VALUES (?, ?, ?, ?)
                       ON CONFLICT(path) DO UPDATE SET sha256 = excluded.sha256, trusted = excluded.trusted, decided_at = excluded.decided_at`),
    };
  }

  /** 候选文件：[{source, path, isMcp}] */
  _candidates(cwd) {
    return [
      { source: 'user', path: path.join(this.home, '.claude', 'settings.json') },
      { source: 'project', path: path.join(cwd, '.claude', 'settings.json') },
      { source: 'project', path: path.join(cwd, '.mcp.json'), isMcp: true },
      { source: 'local', path: path.join(cwd, '.claude', 'settings.local.json') },
    ];
  }

  /**
   * 读取 cwd 相关的所有设置文件（按规范化路径去重）
   * @returns {Array<{path: string, sources: string[], sha256: string, json: object|null, parseError?: string, isMcp: boolean}>}
   */
  scan(cwd) {
    const byReal = new Map();
    for (const c of this._candidates(cwd)) {
      let real;
      let buf;
      try {
        real = fs.realpathSync(c.path);
        const st = fs.statSync(real);
        if (!st.isFile()) continue;
        if (st.size > MAX_FILE_BYTES) {
          buf = Buffer.from(`<文件过大：${st.size} 字节>`);
        } else {
          buf = fs.readFileSync(real);
        }
      } catch (e) {
        continue; // 不存在
      }
      const existing = byReal.get(real);
      if (existing) {
        if (!existing.sources.includes(c.source)) existing.sources.push(c.source);
        continue;
      }
      let json = null;
      let parseError;
      try {
        json = JSON.parse(buf.toString('utf8'));
      } catch (e) {
        parseError = e.message;
      }
      byReal.set(real, { path: real, sources: [c.source], sha256: sha256(buf), json, parseError, isMcp: Boolean(c.isMcp) });
    }
    return [...byReal.values()];
  }

  _decision(file) {
    const row = this.q.get.get(file.path);
    if (!row || row.sha256 !== file.sha256) return 'unknown';
    return row.trusted ? 'trusted' : 'distrusted';
  }

  _claudeMd(cwd) {
    const out = [];
    const seen = new Set();
    for (const p of [path.join(cwd, 'CLAUDE.md'), path.join(cwd, '.claude', 'CLAUDE.md'), path.join(this.home, '.claude', 'CLAUDE.md')]) {
      try {
        const real = fs.realpathSync(p);
        if (seen.has(real)) continue;
        seen.add(real);
        out.push({ path: real, size: fs.statSync(real).size });
      } catch (e) { /* 不存在 */ }
    }
    return out;
  }

  /**
   * SessionManager 启动会话前调用
   * @param {{sid: string, cwd: string}} session
   * @returns {{pending: boolean, settingSources: string[], snapshot: Record<string, string>}}
   */
  check(session) {
    const files = this.scan(session.cwd);
    const snapshot = Object.fromEntries(files.map((f) => [f.path, f.sha256]));
    const unknown = files.filter((f) => this._decision(f) === 'unknown');
    if (unknown.length > 0) {
      this._pushReview(session, unknown);
      this.waiting.add(session.sid);
      return { pending: true, settingSources: [], snapshot };
    }
    this.waiting.delete(session.sid);
    const blocked = new Set();
    for (const f of files) if (this._decision(f) !== 'trusted') f.sources.forEach((s) => blocked.add(s));
    const present = new Set(files.flatMap((f) => f.sources));
    const settingSources = ['user', 'project', 'local'].filter((s) => present.has(s) && !blocked.has(s));
    return { pending: false, settingSources, snapshot };
  }

  _pushReview(session, unknown) {
    const key = unknown.map((f) => `${f.path}:${f.sha256}`).sort().join('|');
    const prev = this.reviews.get(session.sid);
    if (prev && prev.key === key) return; // 同样的内容已经推送过（outbox 保证送达）
    const reviewId = crypto.randomBytes(16).toString('hex');
    this.reviews.set(session.sid, { reviewId, key });
    const claudeMd = this._claudeMd(session.cwd);
    this.channel.emit({
      type: 'settings_review',
      reviewId,
      sid: session.sid,
      cwd: session.cwd,
      files: unknown.map((f) => ({
        path: f.path,
        sha256: f.sha256,
        source: f.sources.join('+'),
        parseError: f.parseError,
        ...summarize(f.json, f.isMcp),
        hasClaudeMd: claudeMd.length > 0,
      })),
      claudeMd,
    });
  }

  /**
   * settings_decision {reviewId, decisions: [{path, sha256, accept}]}
   * 只接受哈希与当前文件一致的决定（确认之后文件又被改了，就要重新确认）
   */
  decide(msg) {
    if (!Array.isArray(msg.decisions)) {
      this.channel.emit({ type: 'error', code: 'invalid_request', message: 'missing decisions', cid: msg.cid, sid: null });
      return;
    }
    const known = [...this.reviews.values()].some((r) => r.reviewId === msg.reviewId);
    if (!known) {
      this.channel.emit({ type: 'error', code: 'invalid_request', message: 'unknown reviewId', cid: msg.cid, sid: null });
      return;
    }
    const now = this.clock.now();
    for (const d of msg.decisions) {
      if (!d || typeof d.path !== 'string' || typeof d.sha256 !== 'string') continue;
      let current;
      try {
        const real = fs.realpathSync(d.path);
        if (real !== d.path) continue;
        const buf = fs.statSync(real).size > MAX_FILE_BYTES ? Buffer.from(`<文件过大：${fs.statSync(real).size} 字节>`) : fs.readFileSync(real);
        current = sha256(buf);
      } catch (e) {
        continue;
      }
      if (current !== d.sha256) {
        this.log.warn?.(`[SETTINGS] ${d.path} 在确认之后又被修改，忽略这次决定`);
        continue;
      }
      this.q.put.run(d.path, d.sha256, d.accept === true ? 1 : 0, now);
    }
    for (const [sid, r] of this.reviews) {
      if (r.reviewId === msg.reviewId) this.reviews.delete(sid);
    }
    for (const sid of [...this.waiting]) this.onResolved(sid);
  }

  /** 会话启动后，设置文件是否变化（每轮开始前检查，ST-05） */
  changedSince(snapshot, cwd) {
    const now = Object.fromEntries(this.scan(cwd).map((f) => [f.path, f.sha256]));
    const keys = new Set([...Object.keys(snapshot), ...Object.keys(now)]);
    for (const k of keys) if (snapshot[k] !== now[k]) return true;
    return false;
  }

  /**
   * 监视设置文件所在目录（ST-06：执行中修改也能立即发现）。可能有误报，调用方用 changedSince 确认
   * @returns {() => void} 取消监视
   */
  watch(cwd, onChange) {
    const names = new Map([
      [path.join(this.home, '.claude'), new Set(['settings.json'])],
      [path.join(cwd, '.claude'), new Set(['settings.json', 'settings.local.json'])],
      [cwd, new Set(['.mcp.json', '.claude'])],
    ]);
    const watchers = [];
    for (const [dir, files] of names) {
      try {
        const w = fs.watch(dir, { persistent: false }, (ev, name) => {
          if (name && !files.has(String(name))) return;
          onChange(); // 调用方负责比对哈希，过滤误报
        });
        w.on('error', () => {});
        watchers.push(w);
      } catch (e) { /* 目录不存在 */ }
    }
    return () => watchers.forEach((w) => w.close());
  }
}

module.exports = { SettingsTrust, summarize };
