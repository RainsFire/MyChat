/**
 * 审批（ApprovalBroker，设计文档 3.11 / 4.4 / 状态机 11.6）
 *
 * canUseTool 被调用时：生成 reqId，保存原始 input、inputHash、suggestions，推送到手机，挂起等待。
 * - 手机的响应必须带回相同的 inputHash；允许时只使用 Agent 自己保存的 input（不用手机传回的）
 * - "总是允许"只传 suggestion 序号；destination 改写为 session，规则另存 SQLite，按 cwd 下发
 * - 30 分钟超时 → deny；signal 中断 / 会话关闭 → deny；Agent 重启 → 残留请求标记 ORPHANED
 * - 进入终态后同一 reqId 的响应都回 request_cancelled{already_resolved}
 */

const crypto = require('crypto');
const { realClock } = require('./clock');

const TIMEOUT_MS = 30 * 60 * 1000;
const MAX_INPUT_BYTES = 64 * 1024;
const QUESTION_TOOL = 'AskUserQuestion';

/** 规范化 JSON：对象键排序，用于 inputHash */
function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

function inputHashOf(input) {
  return crypto.createHash('sha256').update(canonicalJson(input)).digest('hex');
}

/** suggestion → 规则字符串，例如 Bash(npm test *)；只写工具名的条目返回工具名本身 */
/**
 * SDK 对复合命令（a; b; c）会给每个子命令一条建议。它们不是互斥的选项，而是同一个"总是允许"：
 * 合并成一条（和 Claude Code 命令行一致），点一次全部保存。
 * 只保留 addRules 类建议；setMode / addDirectories 不在审批卡片上提供（模式有专门的菜单，且需要和会话记录同步）。
 */
function mergeSuggestions(suggestions) {
  const rules = [];
  let destination;
  for (const s of Array.isArray(suggestions) ? suggestions : []) {
    if (!s || s.type !== 'addRules' || s.behavior !== 'allow' || !Array.isArray(s.rules)) continue;
    destination = destination || s.destination;
    for (const r of s.rules) {
      if (!rules.some((x) => x.toolName === r.toolName && x.ruleContent === r.ruleContent)) rules.push(r);
    }
  }
  return rules.length ? [{ type: 'addRules', rules, behavior: 'allow', destination: destination || 'session' }] : [];
}

function ruleStrings(suggestion) {
  if (!suggestion || suggestion.type !== 'addRules' || !Array.isArray(suggestion.rules)) return [];
  return suggestion.rules.map((r) => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName));
}

class ApprovalBroker {
  /**
   * @param {object} opts
   * @param {import('better-sqlite3').Database} opts.db
   * @param {{emit(e: object): void}} opts.channel
   * @param {(sid: string, pending: number) => void} [opts.onPendingChange] 单轮执行状态机用（11.5）
   * @param {object} [opts.clock]
   * @param {object} [opts.log]
   * @param {number} [opts.timeoutMs]
   */
  constructor({ db, channel, onPendingChange = () => {}, clock = realClock, log = console, timeoutMs = TIMEOUT_MS }) {
    this.db = db;
    this.channel = channel;
    this.onPendingChange = onPendingChange;
    this.clock = clock;
    this.log = log;
    this.timeoutMs = timeoutMs;
    /** reqId → {row, resolve, timer, sid} */
    this.live = new Map();
    this.q = {
      insert: db.prepare(`INSERT INTO approvals (req_id, sid, kind, tool_name, input, input_hash, suggestions, created_at, expires_at, state)
                          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')`),
      setState: db.prepare('UPDATE approvals SET state = ? WHERE req_id = ?'),
      get: db.prepare('SELECT state FROM approvals WHERE req_id = ?'),
      orphans: db.prepare("SELECT req_id FROM approvals WHERE state = 'PENDING'"),
      prune: db.prepare("DELETE FROM approvals WHERE state != 'PENDING' AND created_at < ?"),
      ruleAdd: db.prepare('INSERT OR IGNORE INTO allow_rules (cwd, rule, created_at) VALUES (?, ?, ?)'),
      rules: db.prepare('SELECT rule FROM allow_rules WHERE cwd = ? ORDER BY created_at'),
    };
  }

  /**
   * Agent 启动时调用：上次运行留下的挂起请求无法恢复（promise 已丢失）
   */
  recoverOrphans() {
    const rows = this.q.orphans.all();
    for (const r of rows) {
      this.q.setState.run('ORPHANED', r.req_id);
      this.channel.emit({ type: 'request_cancelled', reqId: r.req_id, reason: 'agent_restarted' });
    }
    this.q.prune.run(this.clock.now() - 7 * 24 * 3600 * 1000);
    return rows.length;
  }

  /** 某个 cwd 的"总是允许"规则（下发到 allowedTools） */
  rulesFor(cwd) {
    return this.q.rules.all(cwd).map((r) => r.rule);
  }

  pendingCount(sid) {
    let n = 0;
    for (const e of this.live.values()) if (e.sid === sid) n++;
    return n;
  }

  /** 某个会话的挂起请求（用于切到 bypass 前列出将被批准的操作） */
  pendingFor(sid) {
    return [...this.live.values()].filter((e) => e.sid === sid).map((e) => ({ reqId: e.reqId, kind: e.kind, toolName: e.toolName }));
  }

  /**
   * 生成某个会话的 canUseTool 回调
   * @param {string} sid
   * @param {() => string} getCwd 会话当前 cwd（保存"总是允许"规则时使用）
   */
  canUseToolFor(sid, getCwd, isBypass = () => false) {
    return (toolName, input, opts = {}) => this._request(sid, getCwd, toolName, input, opts, isBypass);
  }

  _request(sid, getCwd, toolName, input, { signal, suggestions: rawSuggestions = [] }, isBypass = () => false) {
    if (signal && signal.aborted) return Promise.resolve({ behavior: 'deny', message: 'interrupted', interrupt: true });

    const kind = toolName === QUESTION_TOOL ? 'question' : 'permission';
    // 「全部放行」由 Agent 实现：开启 CLAUDE_CODE_SUBPROCESS_ENV_SCRUB 时 SDK 不接受 bypassPermissions（会退回 default），
    // 所以 SDK 端保持 default，权限请求到这里直接批准。受保护路径是 disallowedTools，SDK 在调用 canUseTool 之前就拒绝了。
    // 提问（AskUserQuestion）不自动回答。
    if (kind === 'permission' && isBypass(toolName)) {
      this.log.info?.(`[APPROVAL] 全部放行：自动批准 ${toolName}`);
      return Promise.resolve({ behavior: 'allow', updatedInput: input });
    }
    const suggestions = mergeSuggestions(rawSuggestions);
    const reqId = crypto.randomBytes(16).toString('hex');
    const inputHash = inputHashOf(input);
    const now = this.clock.now();
    const inputJson = JSON.stringify(input);
    this.q.insert.run(reqId, sid, kind, toolName, inputJson, inputHash, JSON.stringify(suggestions), now, now + this.timeoutMs);

    return new Promise((resolve) => {
      const entry = { reqId, sid, kind, toolName, input, inputHash, suggestions, getCwd, resolve, timer: null, signal, onAbort: null };
      this.live.set(reqId, entry);
      entry.timer = this.clock.setTimeout(() => {
        this._finish(entry, 'TIMED_OUT', { behavior: 'deny', message: '用户未在 30 分钟内响应' });
        this.channel.emit({ type: 'request_cancelled', reqId, reason: 'timeout', sid });
      }, this.timeoutMs);
      if (signal) {
        entry.onAbort = () => {
          if (!this.live.has(reqId)) return;
          this._finish(entry, 'CANCELLED', { behavior: 'deny', message: 'interrupted', interrupt: true });
          this.channel.emit({ type: 'request_cancelled', reqId, reason: 'interrupted', sid });
        };
        signal.addEventListener('abort', entry.onAbort, { once: true });
      }
      this.onPendingChange(sid, this.pendingCount(sid));

      const expiresInSec = Math.round(this.timeoutMs / 1000);
      if (kind === 'question') {
        this.channel.emit({ type: 'question_request', reqId, sid, questions: input.questions || [], expiresInSec });
      } else {
        const tooLarge = Buffer.byteLength(inputJson) > MAX_INPUT_BYTES;
        this.channel.emit({
          type: 'permission_request', reqId, sid, toolName, input, inputHash,
          suggestions: suggestions.map((s) => ({ rules: ruleStrings(s), behavior: s.behavior, scoped: ruleStrings(s).every((r) => r.includes('(')) })),
          expiresInSec,
          denyOnly: tooLarge, // 超过 64 KB 只允许拒绝（3.11）
        });
      }
    });
  }

  _finish(entry, state, result) {
    if (!this.live.delete(entry.reqId)) return false;
    this.clock.clearTimeout(entry.timer);
    if (entry.signal && entry.onAbort) entry.signal.removeEventListener('abort', entry.onAbort);
    this.q.setState.run(state, entry.reqId);
    entry.resolve(result);
    this.onPendingChange(entry.sid, this.pendingCount(entry.sid));
    return true;
  }

  _alreadyResolved(reqId, cid) {
    this.channel.emit({ type: 'request_cancelled', reqId, reason: 'already_resolved', cid });
  }

  _invalid(msg, message) {
    this.channel.emit({ type: 'error', code: 'invalid_request', message, cid: msg.cid, sid: null });
  }

  /**
   * permission_response {reqId, inputHash, decision: allow|allow_always|deny, suggestionIndex?, message?}
   */
  respondPermission(msg) {
    const entry = this.live.get(msg.reqId);
    if (!entry || entry.kind !== 'permission') {
      if (!entry && typeof msg.reqId === 'string' && this.q.get.get(msg.reqId)) return this._alreadyResolved(msg.reqId, msg.cid);
      return this._invalid(msg, 'unknown reqId');
    }
    if (msg.inputHash !== entry.inputHash) {
      // PM-17：可能是旧的答案套到了新请求上；忽略，请求保持挂起
      this.log.warn?.(`[APPROVAL] ${msg.reqId} inputHash 不匹配，忽略响应`);
      return this._invalid(msg, 'inputHash mismatch');
    }
    const tooLarge = Buffer.byteLength(JSON.stringify(entry.input)) > MAX_INPUT_BYTES;
    if (msg.decision === 'deny') {
      const message = typeof msg.message === 'string' && msg.message ? `用户拒绝：${msg.message.slice(0, 2000)}` : '用户拒绝了这个操作';
      this._finish(entry, 'DENIED', { behavior: 'deny', message });
      return undefined;
    }
    if (tooLarge) return this._invalid(msg, 'input too large: deny only');
    if (msg.decision === 'allow') {
      this._finish(entry, 'ALLOWED', { behavior: 'allow', updatedInput: entry.input });
      return undefined;
    }
    if (msg.decision === 'allow_always') {
      const s = entry.suggestions[msg.suggestionIndex];
      if (!Number.isInteger(msg.suggestionIndex) || !s) return this._invalid(msg, 'bad suggestionIndex');
      const rules = ruleStrings(s);
      // 只写工具名的规则会让该工具完全跳过审批：App 必须二次确认（confirmBroad）才保存（4.2 / PM-21）
      if (rules.some((r) => !r.includes('(')) && msg.confirmBroad !== true) return this._invalid(msg, 'broad rule needs confirmation');
      const now = this.clock.now();
      const cwd = entry.getCwd();
      for (const r of rules) this.q.ruleAdd.run(cwd, r, now);
      this._finish(entry, 'ALLOWED', { behavior: 'allow', updatedInput: entry.input, updatedPermissions: [{ ...s, destination: 'session' }] });
      return undefined;
    }
    return this._invalid(msg, 'bad decision');
  }

  /**
   * question_response {reqId, answers{题目: label|label[]|文字}, response?}
   */
  respondQuestion(msg) {
    const entry = this.live.get(msg.reqId);
    if (!entry || entry.kind !== 'question') {
      if (!entry && typeof msg.reqId === 'string' && this.q.get.get(msg.reqId)) return this._alreadyResolved(msg.reqId, msg.cid);
      return this._invalid(msg, 'unknown reqId');
    }
    const questions = Array.isArray(entry.input.questions) ? entry.input.questions : [];
    const updatedInput = { questions };
    if (typeof msg.response === 'string' && msg.response) {
      updatedInput.response = msg.response.slice(0, 20000);
    } else {
      const answers = msg.answers;
      if (!answers || typeof answers !== 'object') return this._invalid(msg, 'missing answers');
      const clean = {};
      for (const q of questions) {
        const a = answers[q.question];
        const ok = typeof a === 'string' || (Array.isArray(a) && a.every((x) => typeof x === 'string'));
        if (!ok) return this._invalid(msg, `missing answer: ${q.question}`); // QA-04 每题都要回答
        clean[q.question] = a;
      }
      updatedInput.answers = clean; // 只合并 answers，其余字段用 Agent 保存的（3.11）
    }
    this._finish(entry, 'ALLOWED', { behavior: 'allow', updatedInput });
    return undefined;
  }

  /**
   * 切到 bypass 且 approvePending=true：批准该会话所有挂起的权限请求（提问不批准，D14 / QA-07）
   * @returns {number} 批准的数量
   */
  approvePending(sid) {
    let n = 0;
    for (const e of [...this.live.values()]) {
      if (e.sid === sid && e.kind === 'permission') {
        this._finish(e, 'ALLOWED', { behavior: 'allow', updatedInput: e.input });
        n++;
      }
    }
    return n;
  }

  /**
   * 取消某个会话（或全部会话：sid=null）的挂起请求
   * @param {string|null} sid
   * @param {'interrupted'|'session_closed'} reason
   */
  cancel(sid, reason) {
    for (const e of [...this.live.values()]) {
      if (sid === null || e.sid === sid) {
        this._finish(e, 'CANCELLED', { behavior: 'deny', message: reason === 'session_closed' ? 'session closed' : 'interrupted', interrupt: true });
        this.channel.emit({ type: 'request_cancelled', reqId: e.reqId, reason, sid: e.sid });
      }
    }
  }
}

module.exports = { ApprovalBroker, mergeSuggestions, canonicalJson, inputHashOf, ruleStrings, TIMEOUT_MS, MAX_INPUT_BYTES };
