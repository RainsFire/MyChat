/**
 * 会话管理（SessionManager，设计文档 4.1 / 4.2 / 4.5 / 4.6，状态机 11.4 / 11.5）
 *
 * 每个会话一个常驻的 SDK query()，用一个一直保持打开的异步生成器作为流式输入。
 * 同一会话内串行：Claude 执行期间收到的消息进入持久化队列，本轮 result 之后再送入 SDK。
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { systemProxyEnv } = require('./sysproxy');
const { ProviderRegistry } = require('./providers');
const { realClock } = require('./clock');
const { ImageStore } = require('./images');

const MODES = ['default', 'acceptEdits', 'plan', 'bypassPermissions'];

/**
 * 传给 SDK 的模式。环境里有 CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1（不让 Bash 等子进程拿到 API key）时，
 * SDK 不接受 bypassPermissions，会悄悄退回 default，于是每条命令都要审批（实测 0.3.331）。
 * 所以「全部放行」在 SDK 端用 default，由 ApprovalBroker 在 canUseTool 里直接批准。
 */
/**
 * 「全部放行」的会话强制开 Bash 沙盒（操作系统层面隔离）：受保护路径禁止读写，工作目录之外禁止写。
 * 不开的话，模型（或被网页内容诱导的模型）可以用脚本读出 ~/.ssh 私钥等再发出去，disallowedTools 只拦得住直接的工具调用。
 * allowUnsandboxedCommands: false —— 否则模型可以申请 dangerouslyDisableSandbox，而全部放行会自动批准。
 * 沙盒只能在会话启动时决定，切换模式跨越这条线时要重启会话（见 setMode）。
 */
function needsSandbox(row) {
  return row.mode === 'bypassPermissions' || Boolean(row.sandbox);
}

function sdkMode(mode) {
  return mode === 'bypassPermissions' ? 'default' : mode;
}
const DEFAULT_MODEL = 'claude-opus-5-5';
/** 同时运行的会话数：默认不限（2026-12-12；~~原为 3~~）。空闲 30 分钟仍会自动关闭释放内存 */
const MAX_ACTIVE = Infinity;
const IDLE_CLOSE_MS = 30 * 60 * 1000;
const MAX_CRASHES = 3;
const TOOL_INPUT_MAX = 8 * 1024;
const TOOL_SUMMARY_MAX = 4 * 1024;
const MAX_IMAGES = 5;
const MAX_IMAGE_B64 = Math.ceil((1.5 * 1024 * 1024 * 4) / 3) + 4;
const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOLDS_QUERY = new Set(['STARTING', 'IDLE', 'RUNNING', 'CLOSING']);

const S = Object.freeze({
  CLOSED: 'CLOSED',
  SETTINGS_PENDING: 'SETTINGS_PENDING',
  STARTING: 'STARTING',
  IDLE: 'IDLE',
  RUNNING: 'RUNNING',
  CLOSING: 'CLOSING',
  CRASHED: 'CRASHED',
  FAILED: 'FAILED',
});

const T = Object.freeze({
  SUBMITTED: 'SUBMITTED',
  STREAMING: 'STREAMING',
  TOOL_RUNNING: 'TOOL_RUNNING',
  AWAITING_USER: 'AWAITING_USER',
  INTERRUPTING: 'INTERRUPTING',
});

function truncate(s, max) {
  if (typeof s !== 'string') s = JSON.stringify(s) ?? '';
  return Buffer.byteLength(s) <= max ? s : `${Buffer.from(s).subarray(0, max).toString('utf8')}…（已截断）`;
}

function truncateInput(input) {
  const s = JSON.stringify(input ?? {});
  return Buffer.byteLength(s) <= TOOL_INPUT_MAX ? input : { _truncated: truncate(s, TOOL_INPUT_MAX) };
}

function toolResultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((b) => (b.type === 'text' ? b.text : `[${b.type}]`)).join('\n');
  return JSON.stringify(content ?? '');
}

/** 一直保持打开的输入流（4.1：生成器在会话存续期间不能结束） */
class InputStream {
  constructor() {
    this.items = [];
    this.waiters = [];
    this.closed = false;
  }
  push(m) {
    const w = this.waiters.shift();
    if (w) w({ value: m, done: false });
    else this.items.push(m);
  }
  close() {
    this.closed = true;
    for (const w of this.waiters.splice(0)) w({ value: undefined, done: true });
  }
  [Symbol.asyncIterator]() {
    return {
      next: () => {
        if (this.items.length) return Promise.resolve({ value: this.items.shift(), done: false });
        if (this.closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise((r) => this.waiters.push(r));
      },
      return: () => { this.close(); return Promise.resolve({ value: undefined, done: true }); },
    };
  }
}

class SessionManager {
  /**
   * @param {object} opts
   * @param {import('better-sqlite3').Database} opts.db
   * @param {{emit(e: object): void}} opts.channel
   * @param {import('./approvals').ApprovalBroker} opts.broker
   * @param {object} opts.sdk loadSdk() 的结果
   * @param {() => string|null} [opts.getApiKey] 假 SDK 模式下返回 null
   * @param {{check(session: object): {pending: boolean, settingSources: string[]}}} [opts.settings] SettingsTrust
   * @param {{disallowedTools(): string[], checkCwd?(p: string): string}} [opts.pathGuard]
   * @param {string} [opts.filesDir] ~/.mychat-files
   * @param {string} [opts.home]
   * @param {object} [opts.clock]
   * @param {object} [opts.log]
   * @param {number} [opts.maxActive]
   * @param {import('./providers').ProviderRegistry} [opts.registry] 模型接口清单（4.10）；不传时按 baseUrl / defaultModel 构造
   * @param {(keyName: string) => string|null} [opts.getKey] 按钥匙串条目名取 key；不传时用 getApiKey
   * @param {import('./gateway').GatewayManager|null} [opts.gateway] 本机模型网关
   * @param {string} [opts.baseUrl] （旧配置）兼容 Anthropic API 的第三方接口地址
   * @param {string} [opts.defaultModel] （旧配置）默认模型
   */
  constructor(opts) {
    this.registry = opts.registry || new ProviderRegistry({
      fallback: { baseUrl: opts.baseUrl || null, model: opts.defaultModel || (opts.baseUrl ? null : DEFAULT_MODEL), keyName: 'anthropic-api-key' },
    });
    this.gateway = opts.gateway || null;
    this.db = opts.db;
    this.channel = opts.channel;
    this.broker = opts.broker;
    this.sdk = opts.sdk;
    this.getApiKey = opts.getApiKey || (() => null);
    this.getKey = opts.getKey || (() => this.getApiKey());
    this.settings = opts.settings || { check: () => ({ pending: false, settingSources: [] }) };
    this.pathGuard = opts.pathGuard || { disallowedTools: () => [] };
    this.filesDir = opts.filesDir || path.join(os.homedir(), '.mychat-files');
    /** Agent 级 MCP 配置（<dataDir>/mcp.json，格式同 .mcp.json：{"mcpServers": {...}}）；每次会话启动时读取，改了不用重启 */
    this.mcpConfigFile = opts.mcpConfigFile || null;
    /** 沙盒会话的上游代理环境变量（默认读 macOS 系统代理；测试可替换） */
    this.proxyEnv = opts.proxyEnv || systemProxyEnv;
    this.home = opts.home || os.homedir();
    this.clock = opts.clock || realClock;
    this.log = opts.log || console;
    this.maxActive = opts.maxActive ?? MAX_ACTIVE;
    this.models = null;
    this.images = opts.images || new ImageStore({ filesDir: this.filesDir, log: this.log });

    /** sid → 运行时状态 */
    this.rt = new Map();
    this.q = {
      all: this.db.prepare('SELECT * FROM sessions ORDER BY created_at'),
      get: this.db.prepare('SELECT * FROM sessions WHERE sid = ?'),
      insert: this.db.prepare(`INSERT INTO sessions (sid, title, cwd, model, mode, sandbox, created_at, last_active_at)
                               VALUES (@sid, @title, @cwd, @model, @mode, @sandbox, @now, @now)`),
      set: (col) => this.db.prepare(`UPDATE sessions SET ${col} = ? WHERE sid = ?`),
      enqueue: this.db.prepare('INSERT INTO input_queue (cid, sid, text, attachments, created_at) VALUES (?, ?, ?, ?, ?)'),
      queue: this.db.prepare('SELECT * FROM input_queue WHERE sid = ? ORDER BY n'),
      queueCount: this.db.prepare('SELECT COUNT(*) AS n FROM input_queue WHERE sid = ?'),
      dequeue: this.db.prepare('DELETE FROM input_queue WHERE cid = ?'),
      queueSids: this.db.prepare('SELECT DISTINCT sid FROM input_queue'),
      del: this.db.prepare('DELETE FROM sessions WHERE sid = ?'),
    };
    this.setCol = {};
    for (const c of ['sdk_session_id', 'title', 'model', 'mode', 'last_active_at', 'crash_count', 'failed', 'running_turn']) {
      this.setCol[c] = this.q.set(c);
    }
  }

  // ------------------------------------------------------------ 启动恢复

  /**
   * Agent 启动时：补发被重启打断的那一轮（agent_restarted），恢复排队中的消息
   */
  recover() {
    for (const row of this.q.all.all()) {
      if (row.running_turn) {
        const t = JSON.parse(row.running_turn);
        this.channel.emit({ type: 'turn_complete', sid: row.sid, turnId: t.turnId, cids: t.cids, outcome: 'agent_restarted' });
        this.setCol.running_turn.run(null, row.sid);
      }
    }
    for (const { sid } of this.q.queueSids.all()) this._schedulePump(sid);
  }

  // ------------------------------------------------------------ 状态

  _rt(sid) {
    let r = this.rt.get(sid);
    if (!r) {
      const row = this.q.get.get(sid);
      r = { sid, state: row && row.failed ? S.FAILED : S.CLOSED, query: null, input: null, turn: null, idleTimer: null, closeReason: null, pumping: false };
      this.rt.set(sid, r);
    }
    return r;
  }

  _to(r, state, why) {
    if (r.state === state) return;
    this.log.info?.(`[SESSION ${r.sid.slice(0, 8)}] ${r.state} -> ${state}${why ? ` (${why})` : ''}`);
    r.state = state;
    if (state === S.IDLE) this._armIdle(r);
    else if (r.idleTimer) {
      this.clock.clearTimeout(r.idleTimer);
      r.idleTimer = null;
    }
    this._status(r);
  }

  _status(r) {
    const row = this.q.get.get(r.sid);
    if (!row) return;
    this.channel.emit({
      type: 'status',
      sid: r.sid,
      state: r.state,
      mode: row.mode,
      model: row.model,
      busy: Boolean(r.turn),
      turnState: r.turn ? r.turn.state : null,
      sandboxed: Boolean(r.query && r.sandboxed),
      queued: this.q.queueCount.get(r.sid).n,
      pendingApprovals: this.broker.pendingCount(r.sid),
    });
  }

  _armIdle(r) {
    if (r.idleTimer) this.clock.clearTimeout(r.idleTimer);
    r.idleTimer = this.clock.setTimeout(() => {
      r.idleTimer = null;
      if (r.state === S.IDLE) this._close(r, 'idle');
    }, IDLE_CLOSE_MS);
  }

  _activeCount() {
    let n = 0;
    for (const r of this.rt.values()) if (HOLDS_QUERY.has(r.state)) n++;
    return n;
  }

  // ------------------------------------------------------------ App 消息

  _err(code, message, msg) {
    this.channel.emit({ type: 'error', code, message, cid: msg.cid, sid: msg.sid ?? null });
  }

  _sessionOrErr(msg) {
    if (typeof msg.sid !== 'string' || !UUID_RE.test(msg.sid)) {
      this._err('invalid_request', 'bad sid', msg);
      return null;
    }
    const row = this.q.get.get(msg.sid);
    if (!row) {
      this._err('session_not_found', 'no such session', msg);
      return null;
    }
    return row;
  }

  /** 注册到守护进程的处理器表 */
  handlers() {
    return {
      user_message: (m) => this.userMessage(m),
      cancel_message: (m) => this.cancelMessage(m),
      interrupt: (m) => this.interrupt(m),
      set_mode: (m) => this.setMode(m),
      set_model: (m) => this.setModel(m),
      model_list: (m) => this.modelList(m),
      session_list: (m) => this.sessionList(m),
      session_create: (m) => this.sessionCreate(m),
      session_open: (m) => this.sessionOpen(m),
      session_delete: (m) => this.sessionDelete(m),
      permission_response: (m) => this.broker.respondPermission(m),
      question_response: (m) => this.broker.respondQuestion(m),
    };
  }

  _rejectTurn(sid, cids, code, message, cid) {
    this.channel.emit({ type: 'turn_complete', sid, turnId: null, cids, outcome: 'rejected', reason: code });
    if (code) this.channel.emit({ type: 'error', code, message, cid, sid });
  }

  _buildContent(msg) {
    const text = typeof msg.text === 'string' ? msg.text : '';
    const attachments = Array.isArray(msg.attachments) ? msg.attachments : [];
    const images = attachments.filter((a) => a && a.kind === 'image');
    if (images.length > MAX_IMAGES) throw Object.assign(new Error(`最多 ${MAX_IMAGES} 张图片`), { code: 'invalid_request' });
    for (const a of images) {
      if (!IMAGE_MIMES.has(a.mime)) throw Object.assign(new Error(`不支持的图片格式 ${a.mime}`), { code: 'invalid_request' });
      if (typeof a.data !== 'string' || a.data.length > MAX_IMAGE_B64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(a.data)) {
        throw Object.assign(new Error('图片数据无效或超过 1.5 MB'), { code: 'file_too_large' });
      }
    }
    if (!text && images.length === 0) throw Object.assign(new Error('空消息'), { code: 'invalid_request' });
    return { text, images: images.map((a) => ({ mime: a.mime, data: a.data })) };
  }

  /**
   * user_message：通过校验后写入持久化队列（与 cid 去重在同一事务里，见 channel.js），然后异步送入 SDK
   */
  userMessage(msg) {
    const row = this._sessionOrErr(msg);
    if (!row) return;
    let content;
    try {
      content = this._buildContent(msg);
    } catch (e) {
      this._err(e.code || 'invalid_request', e.message, msg);
      return;
    }
    const r = this._rt(row.sid);
    if (r.state === S.FAILED) return this._rejectTurn(row.sid, [msg.cid], 'session_failed', '会话已失败，请新建会话', msg.cid);
    if (content.images.length > 0) {
      try {
        // 原图同步写入（与入队同一事务），缩略图异步生成（6.1）
        this.images.save(row.sid, msg.cid, content.images).catch(() => {});
      } catch (e) {
        this._err(e.code || 'internal', e.message, msg);
        return undefined;
      }
    }
    this.q.enqueue.run(msg.cid, row.sid, content.text, JSON.stringify(content.images), this.clock.now());
    this._status(r);
    this._schedulePump(row.sid);
    return undefined;
  }

  cancelMessage(msg) {
    const row = this._sessionOrErr(msg);
    if (!row) return;
    const target = this.q.queue.all(row.sid).find((q) => q.cid === msg.targetCid);
    if (!target) {
      this._err('invalid_request', 'message is not queued', msg);
      return;
    }
    this.q.dequeue.run(target.cid);
    this.channel.emit({ type: 'turn_complete', sid: row.sid, turnId: null, cids: [target.cid], outcome: 'cancelled' });
    this._status(this._rt(row.sid));
  }

  _cancelQueued(sid, outcome, reason) {
    for (const item of this.q.queue.all(sid)) {
      this.q.dequeue.run(item.cid);
      this.channel.emit({ type: 'turn_complete', sid, turnId: null, cids: [item.cid], outcome, reason });
    }
  }

  interrupt(msg) {
    const row = this._sessionOrErr(msg);
    if (!row) return;
    const r = this._rt(row.sid);
    if (msg.clearQueue === true) this._cancelQueued(row.sid, 'cancelled');
    if (r.turn && r.query && r.turn.state !== T.INTERRUPTING) {
      r.turn.state = T.INTERRUPTING;
      this.broker.cancel(row.sid, 'interrupted');
      r.query.interrupt().catch((e) => this.log.warn?.(`[SESSION] interrupt 失败: ${e.message}`));
    }
    this._status(r); // IN-03：空闲时中断无副作用
  }

  setMode(msg) {
    const row = this._sessionOrErr(msg);
    if (!row) return;
    if (!MODES.includes(msg.mode)) return this._err('invalid_request', 'bad mode', msg);
    const r = this._rt(row.sid);
    if (msg.mode === 'bypassPermissions' && msg.approvePending === true) this.broker.approvePending(row.sid);
    this.setCol.mode.run(msg.mode, row.sid);
    if (r.query && HOLDS_QUERY.has(r.state) && r.state !== S.CLOSING) {
      r.query.setPermissionMode(sdkMode(msg.mode)).catch((e) => this.log.warn?.(`[SESSION] setPermissionMode 失败: ${e.message}`));
      // 沙盒开关只能在启动时定：需要变化时空闲就重启，执行中等这一轮结束（下一条消息会以新配置恢复会话）
      if (needsSandbox(this.q.get.get(row.sid)) !== Boolean(r.sandboxed)) this._restartIfNeeded(r, 'sandbox_changed');
    }
    this._status(r);
    return undefined;
  }

  get defaultModel() {
    return this.registry.defaultModel || DEFAULT_MODEL;
  }

  /** 需要的连接参数（沙盒、模型接口）与当前 query 不一致时重启会话：空闲立即，执行中等本轮结束（不中断） */
  _restartIfNeeded(r, reason) {
    if (!r.query || !HOLDS_QUERY.has(r.state) || r.state === S.CLOSING) return;
    this.log.info?.(`[SESSION ${r.sid.slice(0, 8)}] ${reason}，重启会话`);
    if (r.state === S.IDLE) this._close(r, reason).then(() => this._schedulePump(r.sid));
    else if (!r.closeAfterTurn) r.closeAfterTurn = reason;
  }

  setModel(msg) {
    const row = this._sessionOrErr(msg);
    if (!row) return;
    if (typeof msg.model !== 'string' || !/^[a-z0-9.\-[\]/:]{1,100}$/i.test(msg.model)) return this._err('invalid_request', 'bad model', msg);
    const r = this._rt(row.sid);
    const model = this._effectiveModel(msg.model);
    this.setCol.model.run(model, row.sid);
    if (r.query && HOLDS_QUERY.has(r.state) && r.state !== S.CLOSING) {
      // 官方接口：直接切换。第三方接口（含网关）：启动时把各档位（含后台小模型）都映射成了当时的模型，
      // 跨接口还要换地址和 key，setModel() 换不掉这些 → 重启会话（resume 接着原对话）。2026-12-12 实测：只 setModel 时后台请求仍发给旧模型
      if (this.registry.official) r.query.setModel(model).catch((e) => this.log.warn?.(`[SESSION] setModel 失败: ${e.message}`));
      else if (model !== r.model) this._restartIfNeeded(r, this.registry.providerKey(model) !== r.providerKey ? 'provider_changed' : 'model_changed');
    }
    this._status(r);
    return undefined;
  }

  async _modelsAsync() {
    if (!this.registry.official) return this.registry.models().map((m) => ({ value: m.id, displayName: m.name, vision: m.vision, provider: m.provider }));
    if (this.models) return this.models;
    for (const r of this.rt.values()) {
      if (r.query && r.state === S.IDLE) {
        try {
          this.models = await r.query.supportedModels();
          return this.models;
        } catch (e) { /* 继续 */ }
      }
    }
    return [{ value: this.defaultModel, displayName: this.defaultModel === DEFAULT_MODEL ? 'Opus 5.5' : this.defaultModel }];
  }

  /** 清单里没有的模型（如旧会话里存的 claude-*）换成默认模型；官方 API 不改 */
  _effectiveModel(model) {
    return this.registry.effective(model) || this.defaultModel;
  }

  modelList(msg) {
    this._modelsAsync().then((models) => {
      this.channel.emit({ type: 'model_list_result', cid: msg.cid, models: models.map((m) => ({ value: m.value, displayName: m.displayName, ...(m.vision !== undefined ? { vision: m.vision, provider: m.provider } : {}) })), default: this.defaultModel });
    });
  }

  _public(row) {
    const r = this.rt.get(row.sid);
    return {
      sid: row.sid, title: row.title, cwd: row.cwd, model: row.model, mode: row.mode, sandbox: Boolean(row.sandbox),
      createdAt: row.created_at, lastActiveAt: row.last_active_at,
      state: r ? r.state : row.failed ? S.FAILED : S.CLOSED,
    };
  }

  sessionList(msg) {
    this.channel.emit({ type: 'session_list_result', cid: msg.cid, sessions: this.q.all.all().map((r) => this._public(r)) });
  }

  sessionCreate(msg) {
    try {
      this._create(msg, msg.cid);
    } catch (e) {
      return this._err(e.code || 'invalid_request', e.message, msg);
    }
    return undefined;
  }

  /** 校验并新建会话，推送 session_created；返回 sid。参数有误抛异常（带 code） */
  _create(msg, cid) {
    const cwd = this._checkCwd(msg.cwd);
    const mode = msg.mode === undefined ? 'default' : msg.mode; // MD-08：显式 default
    if (!MODES.includes(mode)) throw Object.assign(new Error('bad mode'), { code: 'invalid_request' });
    const model = this._effectiveModel(typeof msg.model === 'string' && msg.model ? msg.model : this.defaultModel);
    const sid = crypto.randomUUID();
    this.q.insert.run({ sid, title: typeof msg.title === 'string' ? msg.title.slice(0, 200) : null, cwd, model, mode, sandbox: msg.sandbox ? 1 : 0, now: this.clock.now() });
    this.channel.emit({ type: 'session_created', cid, sid, session: this._public(this.q.get.get(sid)) });
    this._status(this._rt(sid));
    return sid;
  }

  // ------------------------------------------------------------ 本机控制
  // Mac 上的 Claude 通过控制套接字（仅本机、仅当前用户可连）新建会话、发消息；手机上实时可见，可随时插话或停止。

  /** 新建会话；返回 sid。出错抛异常（code 同手机端错误码） */
  localCreate({ cwd, mode = 'default', title = null, model = null }) {
    return this._create({ cwd, mode, title, ...(model ? { model } : {}) }, null);
  }

  /** 本机切换会话模型（同手机的 set_model）；返回实际生效的模型 */
  localSetModel({ sid, model }) {
    if (!this.q.get.get(sid)) throw Object.assign(new Error('会话不存在'), { code: 'session_not_found' });
    this.setModel({ sid, model });
    return this.q.get.get(sid).model;
  }

  /** 以「来自 Mac」的身份发一条消息：先推送 user_echo（手机据此显示这条消息），再按手机消息同样的流程入队 */
  localSay({ sid, text }) {
    if (!this.q.get.get(sid)) throw Object.assign(new Error('会话不存在'), { code: 'session_not_found' });
    if (typeof text !== 'string' || !text.trim()) throw Object.assign(new Error('消息为空'), { code: 'invalid_request' });
    const cid = crypto.randomUUID();
    this.channel.emit({ type: 'user_echo', sid, cid, text, origin: 'mac' });
    this.userMessage({ sid, cid, text });
    return cid;
  }

  /** 会话当前状态（供本机轮询「是否做完」） */
  localStatus(sid) {
    const row = this.q.get.get(sid);
    if (!row) throw Object.assign(new Error('会话不存在'), { code: 'session_not_found' });
    const r = this.rt.get(sid);
    return {
      sid, cwd: row.cwd, mode: row.mode, model: row.model,
      state: r ? r.state : row.failed ? S.FAILED : S.CLOSED,
      busy: Boolean(r && r.turn), turnState: r && r.turn ? r.turn.state : null,
      queued: this.q.queueCount.get(sid).n, pendingApprovals: this.broker.pendingCount(sid),
      sdkSessionId: row.sdk_session_id || null,
    };
  }

  /**
   * session_delete {sid}（11.4）：任何状态都可以删除。
   * 排队消息全部 cancelled，挂起审批以 session_closed 取消，执行中的一轮以 interrupted 结束，然后关掉 SDK 进程、删除索引。
   * 不删除 SDK 的 transcript；STARTING 中的会话在启动完成后发现已删除，自行关闭。
   */
  sessionDelete(msg) {
    const row = this._sessionOrErr(msg);
    if (!row) return;
    const r = this._rt(row.sid);
    r.deleted = true;
    this._cancelQueued(row.sid, 'cancelled');
    this.broker.cancel(row.sid, 'session_closed');
    if (r.turn) this._endTurn(r, 'interrupted');
    if (r.idleTimer) {
      this.clock.clearTimeout(r.idleTimer);
      r.idleTimer = null;
    }
    this._teardown(r);
    this.q.del.run(row.sid);
    this.rt.delete(row.sid);
    this.log.info?.(`[SESSION ${row.sid.slice(0, 8)}] 已删除（原状态 ${r.state}）`);
    this.channel.emit({ type: 'session_deleted', cid: msg.cid, sid: row.sid });
  }

  _checkCwd(p) {
    if (typeof p !== 'string' || !p) throw Object.assign(new Error('missing cwd'), { code: 'invalid_request' });
    if (this.pathGuard.checkDir) return this.pathGuard.checkDir(p);
    let real;
    try {
      real = fs.realpathSync(p.normalize('NFC'));
    } catch (e) {
      throw Object.assign(new Error('目录不存在'), { code: 'path_not_found' });
    }
    const home = fs.realpathSync(this.home);
    if (real !== home && !real.startsWith(home + path.sep)) throw Object.assign(new Error('只能选择主目录下的目录'), { code: 'path_denied' });
    if (!fs.statSync(real).isDirectory()) throw Object.assign(new Error('不是目录'), { code: 'path_not_found' });
    return real;
  }

  /**
   * session_open {sid, before?: msgUuid, limit}：从新到旧分页（图片替换为引用，原图下载在 v2.1）
   */
  sessionOpen(msg) {
    const row = this._sessionOrErr(msg);
    if (!row) return;
    const limit = Number.isInteger(msg.limit) && msg.limit > 0 && msg.limit <= 200 ? msg.limit : 50;
    // before 原样带回：App 据此区分"整页替换"和"更早的一页"
    const send = (messages, hasMore) => this.channel.emit({ type: 'session_history', cid: msg.cid, sid: row.sid, before: msg.before || null, messages, hasMore });
    if (!row.sdk_session_id) return send([], false);
    this.sdk.getSessionMessages(row.sdk_session_id, {}).then((all) => {
      const items = all.map((m) => this._historyItem(m, row.sid)).filter(Boolean);
      let end = items.length;
      if (msg.before) {
        const i = items.findIndex((x) => x.uuid === msg.before);
        if (i >= 0) end = i;
      }
      const start = Math.max(0, end - limit);
      send(items.slice(start, end), start > 0);
    }).catch((e) => this._err('internal', e.message, msg));
  }

  _historyItem(m, sid) {
    if (m.type !== 'user' && m.type !== 'assistant') return null;
    const content = typeof m.message?.content === 'string' ? [{ type: 'text', text: m.message.content }] : m.message?.content || [];
    const blocks = [];
    let n = 0;
    // SDK 自己插入的"用户"消息（后台任务通知、子代理汇报等）：origin.kind 不是 human。
    // 不是用户发的，不显示成用户气泡（2026-12-12）；工具结果照常
    const injected = m.type === 'user' && m.origin && m.origin.kind && m.origin.kind !== 'human';
    for (const b of content) {
      if (b.type === 'text') { if (!injected) blocks.push({ type: 'text', text: b.text }); }
      else if (b.type === 'image') {
        // 6.1：不返回原图 base64；缩略图很小，直接内联（DV-8），原图下载在 v2.1
        const i = n++;
        blocks.push({ type: 'image', ref: `${m.uuid}-${i}`, thumb: this.images.thumb(sid, m.uuid, i) });
      }
      else if (b.type === 'tool_use') blocks.push({ type: 'tool_use', toolUseId: b.id, name: b.name, input: truncateInput(b.input) });
      else if (b.type === 'tool_result') blocks.push({ type: 'tool_result', toolUseId: b.tool_use_id, isError: Boolean(b.is_error), summary: truncate(toolResultText(b.content), TOOL_SUMMARY_MAX) });
    }
    if (blocks.length === 0) return null;
    return { uuid: m.uuid, role: m.type, blocks };
  }

  // ------------------------------------------------------------ 送入 SDK

  _schedulePump(sid) {
    setImmediate(() => this._pump(sid).catch((e) => this.log.error?.(`[SESSION] pump 出错: ${e.stack}`)));
  }

  async _pump(sid) {
    const r = this._rt(sid);
    if (r.pumping) return;
    r.pumping = true;
    try {
      for (;;) {
        if (r.deleted) return;
        const queue = this.q.queue.all(sid);
        if (queue.length === 0) return;
        if (r.state === S.FAILED) {
          this._cancelQueued(sid, 'rejected', 'session_failed');
          return;
        }
        if (r.state === S.CLOSED || r.state === S.CRASHED) {
          const ok = await this._start(r);
          if (!ok) continue; // 状态已变为 CRASHED / FAILED / CLOSED，重新判断
        }
        if (r.state !== S.IDLE) return; // RUNNING / STARTING / SETTINGS_PENDING：等待
        if (this.settings.changedSince && this.settings.changedSince(r.settingsSnapshot || {}, this.q.get.get(sid).cwd)) {
          await this._close(r, 'settings_changed'); // ST-05：下一轮开始前检测到变化
          continue;
        }
        this._submit(r, queue[0]);
      }
    } finally {
      r.pumping = false;
    }
  }

  async _evictOne() {
    let victim = null;
    for (const o of this.rt.values()) {
      if (o.state === S.IDLE && (!victim || o.lastActive < victim.lastActive)) victim = o;
    }
    if (!victim) return false;
    await this._close(victim, 'evicted');
    return true;
  }

  /**
   * CLOSED / CRASHED → (SETTINGS_PENDING) → STARTING → IDLE
   * @returns {Promise<boolean>} 是否进入 IDLE
   */
  /** 读取 Agent 级 MCP 配置；文件不存在返回 undefined，内容有误记日志并忽略（不影响会话启动） */
  _mcpServers() {
    if (!this.mcpConfigFile) return undefined;
    let txt;
    try {
      txt = fs.readFileSync(this.mcpConfigFile, 'utf8');
    } catch (e) {
      if (e.code !== 'ENOENT') this.log.warn(`[SESSION] 读取 MCP 配置失败：${e.message}`);
      return undefined;
    }
    try {
      const servers = JSON.parse(txt).mcpServers;
      if (servers && typeof servers === 'object' && !Array.isArray(servers) && Object.keys(servers).length) return servers;
    } catch (e) {
      this.log.warn(`[SESSION] MCP 配置不是合法 JSON，已忽略：${e.message}`);
    }
    return undefined;
  }

  async _start(r) {
    const row = this.q.get.get(r.sid);
    if (this._activeCount() >= this.maxActive && !(await this._evictOne())) {
      this._cancelQueued(r.sid, 'rejected', 'too_many_active');
      this.channel.emit({ type: 'error', code: 'too_many_active', message: '同时活跃的会话已达上限', sid: r.sid });
      return false;
    }
    const gate = this.settings.check(row);
    if (gate.pending) {
      this._to(r, S.SETTINGS_PENDING);
      return false;
    }

    this._to(r, S.STARTING);
    const model = this._effectiveModel(row.model);
    let connEnv;
    try {
      // 网关模型：确保本机网关在运行（首次启动要等几秒）
      const gw = this.registry.providerOf(model)?.gateway ? await this.gateway?.ensure() : null;
      connEnv = this.registry.envFor(model, (k) => this.getKey(k), gw || null);
    } catch (e) {
      this.log.warn?.(`[SESSION ${r.sid.slice(0, 8)}] 连接模型 ${model} 失败：${e.message}`);
      this._cancelQueued(r.sid, 'rejected', e.code || 'internal');
      this.channel.emit({ type: 'error', code: e.code || 'internal', message: e.message, sid: r.sid });
      this._to(r, S.CLOSED);
      return false;
    }
    r.providerKey = this.registry.providerKey(model);
    r.model = model; // 本次启动用的模型（切换模型时比较）
    const mcpServers = this._mcpServers();
    r.sandboxed = needsSandbox(row);
    const deny = r.sandboxed && this.pathGuard.sandboxDenyPaths ? this.pathGuard.sandboxDenyPaths() : [];
    // 沙盒会接管网络并按环境变量转发：launchd 启动的 Agent 没有代理变量，用 macOS 系统代理补上（已有的不覆盖）
    const proxyEnv = r.sandboxed && !process.env.https_proxy && !process.env.HTTPS_PROXY ? this.proxyEnv() : {};
    const options = {
      ...(mcpServers ? { mcpServers } : {}),
      cwd: row.cwd,
      model,
      permissionMode: sdkMode(row.mode), // 必须显式传入（4.2）；「全部放行」由 Agent 实现，见 sdkMode
      settingSources: gate.settingSources,
      settings: { useAutoModeDuringPlan: false },
      allowedTools: this.broker.rulesFor(row.cwd),
      disallowedTools: this.pathGuard.disallowedTools(),
      additionalDirectories: [path.join(this.filesDir, 'uploads', r.sid)],
      env: {
        ...process.env,
        // 模型接口：key、ANTHROPIC_BASE_URL、各档位模型映射（4.10）
        ...connEnv,
        ...proxyEnv,
        CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1',
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      },
      // 全部放行自动批准；但本次启动没开沙盒时（刚从别的模式切过来、还没重启）Bash 仍要手机确认
      canUseTool: this.broker.canUseToolFor(r.sid, () => row.cwd, (tool) => this.q.get.get(r.sid)?.mode === 'bypassPermissions' && (tool !== 'Bash' || r.sandboxed)),
      includePartialMessages: true,
      ...(row.sdk_session_id ? { resume: row.sdk_session_id } : {}),
      ...(r.sandboxed ? {
        sandbox: {
          enabled: true,
          failIfUnavailable: true, // 沙盒起不来就报错，不能悄悄以无沙盒方式跑
          allowUnsandboxedCommands: false,
          filesystem: { denyRead: deny, denyWrite: deny },
        },
      } : {}),
    };
    if (!connEnv.ANTHROPIC_API_KEY) delete options.env.ANTHROPIC_API_KEY; // 假 SDK 模式：不带任何 key
    if (!connEnv.ANTHROPIC_BASE_URL) delete options.env.ANTHROPIC_BASE_URL; // 官方接口：不继承外部环境里的地址

    const input = new InputStream();
    let query;
    try {
      query = this.sdk.query({ prompt: input, options });
      r.query = query;
      r.input = input;
      r.options = options;
      await query.initializationResult();
      const account = await query.accountInfo();
      if (account.apiKeySource !== 'ANTHROPIC_API_KEY') {
        // SEC-16：认证来源不是 API key 时拒绝启动
        this.log.error?.(`[SESSION] 认证来源是 ${account.apiKeySource}，不是 ANTHROPIC_API_KEY；拒绝启动会话`);
        this._teardown(r);
        this.setCol.failed.run(1, r.sid);
        this._to(r, S.FAILED, 'auth source');
        return false;
      }
    } catch (e) {
      this.log.warn?.(`[SESSION] 启动失败: ${e.message}`);
      this._teardown(r);
      this._crashed(r, 'start failed');
      return false;
    }
    if (r.deleted) {
      this._teardown(r); // 启动期间会话被删除
      return false;
    }
    r.lastActive = this.clock.now();
    r.settingsSnapshot = gate.snapshot || {};
    r.closeAfterTurn = null;
    if (this.settings.watch) r.unwatch = this.settings.watch(row.cwd, () => this._onSettingsChanged(r));
    this._readLoop(r, query);
    this._to(r, S.IDLE);
    return true;
  }

  _teardown(r) {
    r.unwatch?.();
    r.unwatch = null;
    try { r.query?.close(); } catch (e) { /* ignore */ }
    r.input?.close();
    r.query = null;
    r.input = null;
  }

  _crashed(r, why) {
    const row = this.q.get.get(r.sid);
    if (!row) return; // 已删除
    const n = row.crash_count + 1;
    this.setCol.crash_count.run(n, r.sid);
    if (n >= MAX_CRASHES) {
      this.setCol.failed.run(1, r.sid);
      this._to(r, S.FAILED, why);
      this._cancelQueued(r.sid, 'rejected', 'session_failed');
    } else {
      this._to(r, S.CRASHED, why);
      this._schedulePump(r.sid); // 队列里还有消息时自动 resume
    }
  }

  _submit(r, item) {
    const turnId = crypto.randomUUID();
    const images = JSON.parse(item.attachments);
    const content = [];
    if (item.text) content.push({ type: 'text', text: item.text });
    for (const im of images) content.push({ type: 'image', source: { type: 'base64', media_type: im.mime, data: im.data } });
    r.turn = { turnId, cids: [item.cid], state: T.SUBMITTED, blockNo: 0, blockMap: new Map(), blockText: new Map(), open: new Set() };
    this.db.transaction(() => {
      this.q.dequeue.run(item.cid);
      this.setCol.running_turn.run(JSON.stringify({ turnId, cids: [item.cid] }), r.sid);
      this.setCol.last_active_at.run(this.clock.now(), r.sid);
    })();
    r.lastActive = this.clock.now();
    this.channel.emit({ type: 'turn_start', sid: r.sid, turnId, cids: [item.cid] });
    this._to(r, S.RUNNING);
    r.input.push({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, session_id: '', uuid: item.cid });
  }

  /** 单轮执行的审批计数变化（11.5：pending 0→1 进入 AWAITING_USER） */
  onPendingChange(sid, pending) {
    const r = this.rt.get(sid);
    if (!r || !r.turn || r.turn.state === T.INTERRUPTING) {
      if (r) this._status(r);
      return;
    }
    if (pending > 0) {
      if (r.turn.state !== T.AWAITING_USER) r.turn.resumeTo = r.turn.state;
      r.turn.state = T.AWAITING_USER;
    } else if (r.turn.state === T.AWAITING_USER) {
      r.turn.state = r.turn.resumeTo || T.STREAMING; // 允许后回到 TOOL_RUNNING；工具结果到达后进入 STREAMING
    }
    this._status(r);
  }

  // ------------------------------------------------------------ SDK 输出

  async _readLoop(r, query) {
    try {
      for await (const m of query) {
        if (r.query !== query) return;
        this._onSdkMessage(r, m);
      }
      if (r.query === query) this._onQueryEnded(r, null);
    } catch (e) {
      if (r.query === query) this._onQueryEnded(r, e);
    }
  }

  _onQueryEnded(r, err) {
    if (r.state === S.CLOSING) return; // _close 负责后续
    this.log.warn?.(`[SESSION ${r.sid.slice(0, 8)}] query 结束: ${err ? err.message : 'stream ended'}`);
    this.broker.cancel(r.sid, 'interrupted');
    if (r.turn) this._endTurn(r, 'session_crashed', 0);
    this._teardown(r);
    this._crashed(r, err ? err.message : 'ended');
  }

  /** 单轮状态变化（思考 → 回复 / 执行工具）时推送 status，App 顶栏据此显示「正在回复」「正在执行工具」 */
  _turnState(r, t, state) {
    if (t.state === state) return;
    t.state = state;
    this._status(r);
  }

  _onSdkMessage(r, m) {
    if (m.session_id) {
      const row = this.q.get.get(r.sid);
      if (row.sdk_session_id !== m.session_id) this.setCol.sdk_session_id.run(m.session_id, r.sid);
    }
    let t = r.turn;
    if (!t) {
      // 兜底（2026-12-12）：空闲时 SDK 又开始输出（例如恢复会话时它先处理了上次遗留的后台任务通知，
      // 提前发出 result 把我们这一轮结束了，真正的回复随后才到）。开一个没有 cid 的一轮，照常推送，不丢内容
      if (r.state === S.IDLE && (m.type === 'stream_event' || m.type === 'assistant')) {
        t = this._orphanTurn(r);
      } else {
        if (m.type === 'result') this.log.warn?.('[SESSION] 没有进行中的一轮时收到 result，忽略'); // SM-32
        return;
      }
    }
    switch (m.type) {
      case 'stream_event':
        return this._onStreamEvent(r, t, m.event || {});
      case 'assistant':
        for (const b of m.message?.content || []) {
          if (b.type === 'tool_use') {
            if (t.state !== T.INTERRUPTING && t.state !== T.AWAITING_USER) this._turnState(r, t, T.TOOL_RUNNING);
            this.channel.emit({ type: 'tool_start', sid: r.sid, turnId: t.turnId, toolUseId: b.id, name: b.name, input: truncateInput(b.input) });
          }
        }
        return undefined;
      case 'user':
        for (const b of Array.isArray(m.message?.content) ? m.message.content : []) {
          if (b.type === 'tool_result') {
            this.channel.emit({ type: 'tool_result', sid: r.sid, turnId: t.turnId, toolUseId: b.tool_use_id, isError: Boolean(b.is_error), summary: truncate(toolResultText(b.content), TOOL_SUMMARY_MAX) });
            if (t.state === T.TOOL_RUNNING) this._turnState(r, t, T.STREAMING);
          }
        }
        return undefined;
      case 'result':
        return this._onResult(r, t, m);
      default:
        return undefined;
    }
  }

  _onStreamEvent(r, t, ev) {
    if (ev.type === 'content_block_start') {
      if (ev.content_block?.type === 'text') {
        t.blockNo++; // 整轮内递增（5.3）；SDK 的 index 每次 API 消息都会重置
        t.blockMap.set(ev.index, t.blockNo);
        t.blockText.set(t.blockNo, '');
        t.open.add(t.blockNo);
        if (t.state === T.SUBMITTED || t.state === T.TOOL_RUNNING) this._turnState(r, t, T.STREAMING);
      } else {
        t.blockMap.delete(ev.index);
      }
    } else if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
      const no = t.blockMap.get(ev.index);
      if (no === undefined) return;
      t.blockText.set(no, t.blockText.get(no) + ev.delta.text);
      this.channel.emit({ type: 'assistant_delta', sid: r.sid, turnId: t.turnId, blockNo: no, text: ev.delta.text });
    } else if (ev.type === 'content_block_stop') {
      const no = t.blockMap.get(ev.index);
      if (no === undefined || !t.open.has(no)) return;
      t.open.delete(no);
      this.channel.emit({ type: 'assistant_block', sid: r.sid, turnId: t.turnId, blockNo: no, text: t.blockText.get(no), final: true });
    }
  }

  /** 没有对应用户消息的一轮（见 _onSdkMessage 的兜底） */
  _orphanTurn(r) {
    const turnId = crypto.randomUUID();
    r.turn = { turnId, cids: [], orphan: true, state: T.SUBMITTED, blockNo: 0, blockMap: new Map(), blockText: new Map(), open: new Set() };
    this.setCol.running_turn.run(JSON.stringify({ turnId, cids: [] }), r.sid);
    this.log.warn?.(`[SESSION ${r.sid.slice(0, 8)}] 空闲时收到 SDK 输出，按新的一轮推送`);
    this.channel.emit({ type: 'turn_start', sid: r.sid, turnId, cids: [] });
    this._to(r, S.RUNNING);
    return r.turn;
  }

  _onResult(r, t, m) {
    // 不是本轮消息的 result（2026-12-12）：SDK 先处理了别的输入（如恢复时遗留的后台任务通知）。
    // result 带 user_message_uuids（我们送入的 uuid 就是 cid）且不含本轮任何 cid → 忽略，不结束本轮
    const ids = Array.isArray(m.user_message_uuids) ? m.user_message_uuids : (typeof m.user_message_uuid === 'string' ? [m.user_message_uuid] : null);
    if (!t.orphan && ids && ids.length > 0 && !ids.some((id) => t.cids.includes(id))) {
      this.log.warn?.(`[SESSION ${r.sid.slice(0, 8)}] 收到不属于本轮的 result（${ids.join(',').slice(0, 80)}），忽略`);
      return;
    }
    let outcome;
    if (m.subtype === 'success') outcome = 'completed';
    else if (m.subtype === 'error_during_execution' && t.state === T.INTERRUPTING) outcome = 'interrupted';
    else outcome = 'errored';
    this._endTurn(r, outcome);
    if (outcome === 'completed') this.setCol.crash_count.run(0, r.sid); // 成功一轮后清零
    this._to(r, S.IDLE);
    if (r.closeAfterTurn) {
      const reason = r.closeAfterTurn;
      r.closeAfterTurn = null;
      this._close(r, reason).then(() => this._schedulePump(r.sid));
      return;
    }
    this._schedulePump(r.sid);
  }

  _endTurn(r, outcome) {
    const t = r.turn;
    // 没收到 stop 的块也补发最终版本
    for (const no of t.open) {
      this.channel.emit({ type: 'assistant_block', sid: r.sid, turnId: t.turnId, blockNo: no, text: t.blockText.get(no), final: true });
    }
    this.db.transaction(() => {
      this.setCol.running_turn.run(null, r.sid);
      this.setCol.last_active_at.run(this.clock.now(), r.sid);
    })();
    r.turn = null;
    this.channel.emit({ type: 'turn_complete', sid: r.sid, turnId: t.turnId, cids: t.cids, outcome });
  }

  // ------------------------------------------------------------ 关闭

  async _close(r, reason) {
    if (!r.query) return;
    this._to(r, S.CLOSING, reason);
    this.broker.cancel(r.sid, 'session_closed');
    this._teardown(r);
    if (reason === 'settings_changed') {
      // 推送新的 settings_review；如果文件又改回了已确认的内容，直接回到 CLOSED
      const gate = this.settings.check(this.q.get.get(r.sid));
      this._to(r, gate.pending ? S.SETTINGS_PENDING : S.CLOSED);
    } else {
      this._to(r, S.CLOSED);
    }
  }

  /** 设置文件变化（fs.watch）：空闲时关闭；执行中先中断，本轮结束后关闭（ST-06 / 11.4） */
  _onSettingsChanged(r) {
    // fs.watch（FSEvents）会有误报，例如监视开始后才送达的旧事件：先比对哈希，内容没变就忽略，不能因此打断正在执行的一轮
    const row = this.q.get.get(r.sid);
    if (!row || !this.settings.changedSince(r.settingsSnapshot || {}, row.cwd)) return;
    if (r.closeAfterTurn) return;
    this.log.info?.(`[SESSION ${r.sid.slice(0, 8)}] 设置文件变化`);
    if (r.state === S.IDLE) {
      this._close(r, 'settings_changed').then(() => this._schedulePump(r.sid));
    } else if (r.state === S.RUNNING && r.turn) {
      r.closeAfterTurn = 'settings_changed';
      if (r.turn.state !== T.INTERRUPTING) {
        r.turn.state = T.INTERRUPTING;
        this.broker.cancel(r.sid, 'interrupted');
        r.query.interrupt().catch(() => {});
      }
    }
    // STARTING：启动完成后 _pump 的 changedSince 检查会发现
  }

  /** 设置文件确认完成后，从 SETTINGS_PENDING 继续（SettingsTrust 调用） */
  settingsResolved(sid) {
    const r = this._rt(sid);
    if (r.state === S.SETTINGS_PENDING) {
      this._to(r, S.CLOSED, 'settings resolved');
      this._schedulePump(sid);
    }
  }

  /** 测试：某个会话的运行时状态 */
  stateOf(sid) {
    return this._rt(sid).state;
  }

  async shutdown() {
    for (const r of this.rt.values()) if (r.query) await this._close(r, 'shutdown');
  }
}

module.exports = { SessionManager, SessionState: S, TurnState: T, IDLE_CLOSE_MS, MAX_CRASHES, DEFAULT_MODEL, InputStream };
