/**
 * 假 Claude Agent SDK（设计文档 9.1）：接口与 @anthropic-ai/claude-agent-sdk@0.3.331 一致，不调用任何 API。
 *
 * 必须如实模拟的语义：
 *   - result.total_cost_usd 是这个 query 实例的累计值；resume 后的第一条结果包含以前的花费
 *   - system/init 只在每轮开始时发出
 *   - stream_event 的 index 在每次 API 消息内从 0 开始（工具调用之后重新从 0 开始）
 *   - interrupt() 之后本轮以 error_during_execution 结束，会话保留
 *   - 超出 maxBudgetUsd 时以 error_max_budget_usd 结束
 *   - canUseTool 的 signal 在中断时触发
 *   - accountInfo().apiKeySource 可配置
 *   - 可注入启动失败、运行中崩溃、空闲时进程退出、全 0 结果
 *
 * 剧本（script）：每轮一个步骤数组，或 (text) => 步骤数组。步骤：
 *   { text: 'abc', chunk: 3 }                     文本块，按 chunk 个字符一个增量
 *   { think: '...' }                              thinking 块（Agent 应忽略）
 *   { tool: 'Bash', input: {...}, result: 'out' } 工具调用；需要审批时调用 canUseTool
 *   { ask: [questions] }                          AskUserQuestion
 *   { gate: 'name' }                              停在这里，直到 fake.release('name')
 *   { cost: 0.01 }                                本轮费用增加
 *   { crash: 'message' }                          query 抛错（进程崩溃）
 *   { zeroResult: true }                          以全 0 的结果结束（崩溃时的 result）
 *   { error: 'error_during_execution' 等 }        以指定的错误 subtype 结束
 */

const crypto = require('crypto');

const SDK_VERSION = '0.3.331';
const READ_ONLY_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'WebSearch', 'TodoWrite']);
const EDIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit', 'MultiEdit']);

if (globalThis.__MYCHAT_REAL_SDK_LOADED__) {
  throw new Error('假 SDK 与真实 SDK 不能同时加载（9.1）');
}
globalThis.__MYCHAT_FAKE_SDK_LOADED__ = true;

function uuid() {
  return crypto.randomUUID();
}

class Deferred {
  constructor() {
    this.promise = new Promise((resolve, reject) => { this.resolve = resolve; this.reject = reject; });
  }
}

/** 简单的异步队列：push 消息，for await 取出 */
class Channel {
  constructor() {
    this.items = [];
    this.waiters = [];
    this.error = null;
    this.done = false;
  }
  push(v) {
    const w = this.waiters.shift();
    if (w) w.resolve({ value: v, done: false });
    else this.items.push(v);
  }
  fail(err) {
    this.error = err;
    for (const w of this.waiters.splice(0)) w.reject(err);
  }
  end() {
    this.done = true;
    for (const w of this.waiters.splice(0)) w.resolve({ value: undefined, done: true });
  }
  next() {
    if (this.items.length) return Promise.resolve({ value: this.items.shift(), done: false });
    if (this.error) return Promise.reject(this.error);
    if (this.done) return Promise.resolve({ value: undefined, done: true });
    const d = new Deferred();
    this.waiters.push(d);
    return d.promise;
  }
}

/**
 * @param {object} [cfg]
 * @param {Record<string, Array|Function>} [cfg.scripts] 名称 → 剧本
 * @param {string} [cfg.defaultScript]
 * @param {string} [cfg.apiKeySource] accountInfo().apiKeySource，默认 'ANTHROPIC_API_KEY'
 * @param {boolean|string} [cfg.failInit] 启动失败
 * @param {Array<{value: string, displayName: string}>} [cfg.models]
 */
function createFakeSdk(cfg = {}) {
  const scripts = {
    echo: (text) => [{ text: `收到：${text}`, chunk: 4 }, { cost: 0.001 }],
    ...(cfg.scripts || {}),
  };
  const gates = new Map();
  const sessions = new Map(); // sessionId → {sessionId, cwd, title, messages[], totalCostUsd, createdAt, lastModified}
  const queries = [];
  const models = cfg.models || [
    { value: 'claude-opus-5-5', displayName: 'Opus 5.5', description: '' },
    { value: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5', description: '' },
    { value: 'claude-haiku-5-5', displayName: 'Haiku 5.5', description: '' },
  ];
  let defaultScript = cfg.defaultScript || 'echo';

  function gate(name) {
    if (!gates.has(name)) gates.set(name, new Deferred());
    return gates.get(name);
  }

  function needsApproval(tool, mode, allowedTools) {
    if (mode === 'bypassPermissions') return false;
    if (allowedTools.includes(tool)) return false;
    if (READ_ONLY_TOOLS.has(tool)) return false;
    if (mode === 'acceptEdits' && EDIT_TOOLS.has(tool)) return false;
    return true; // default / plan：其余都要审批
  }

  /**
   * query({prompt, options}) —— 只支持流式输入（AsyncIterable<SDKUserMessage>）
   */
  function query({ prompt, options = {} }) {
    if (typeof prompt === 'string') throw new Error('fake sdk: MyChat 只使用流式输入');
    const out = new Channel();
    const state = {
      options,
      mode: options.permissionMode ?? 'default',
      model: options.model ?? 'claude-opus-5-5',
      calls: [],
      closed: false,
      interrupted: null, // 当前轮的中断 Deferred
      abort: null,
      script: options.__script || defaultScript,
    };

    // 会话：resume 时继承之前的累计费用
    let session;
    if (options.resume) {
      session = sessions.get(options.resume);
      if (!session) {
        const err = new Error(`No conversation found with session ID: ${options.resume}`);
        const init = Promise.reject(err);
        init.catch(() => {});
        out.fail(err);
        return makeQuery(out, state, init);
      }
    } else {
      session = { sessionId: uuid(), cwd: options.cwd, title: null, messages: [], totalCostUsd: 0, createdAt: Date.now(), lastModified: Date.now() };
      sessions.set(session.sessionId, session);
    }
    state.session = session;
    let cumulative = session.totalCostUsd; // resume 后的第一条结果就包含以前的花费

    const initDeferred = new Deferred();
    const init = initDeferred.promise;
    init.catch(() => {});
    setImmediate(() => {
      if (cfg.failInit) {
        const err = new Error(typeof cfg.failInit === 'string' ? cfg.failInit : 'Claude Code process exited with code 1');
        initDeferred.reject(err);
        out.fail(err);
        return;
      }
      initDeferred.resolve({ commands: [], models, account: { apiKeySource: cfg.apiKeySource ?? 'ANTHROPIC_API_KEY' } });
    });

    const emit = (m) => out.push({ session_id: session.sessionId, uuid: uuid(), ...m });

    async function runTurn(userMsg) {
      const turnUuids = [userMsg.uuid].filter(Boolean);
      const text = typeof userMsg.message.content === 'string'
        ? userMsg.message.content
        : userMsg.message.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      session.messages.push({ type: 'user', uuid: userMsg.uuid || uuid(), session_id: session.sessionId, message: userMsg.message });

      // /script <name>：切换剧本
      const m = /^\/script\s+(\S+)/.exec(text);
      if (m) {
        state.script = m[1];
        emit({ type: 'system', subtype: 'init', cwd: options.cwd, model: state.model, permissionMode: state.mode, tools: [], apiKeySource: 'ANTHROPIC_API_KEY' });
        return finish('success', 0, `剧本切换为 ${m[1]}`, turnUuids);
      }

      emit({ type: 'system', subtype: 'init', cwd: options.cwd, model: state.model, permissionMode: state.mode, tools: [], apiKeySource: 'ANTHROPIC_API_KEY' });
      const scr = scripts[state.script];
      if (!scr) return finish('error_during_execution', 0, `unknown script ${state.script}`, turnUuids);
      const steps = typeof scr === 'function' ? scr(text, userMsg) : scr;

      state.interrupted = new Deferred();
      state.abort = new AbortController();
      const interrupted = state.interrupted.promise.then(() => 'interrupted');
      let turnCost = 0;
      let index = 0; // 单次 API 消息内的块编号
      let assistantContent = [];
      const flushAssistant = () => {
        if (assistantContent.length) {
          const msg = { type: 'assistant', parent_tool_use_id: null, message: { id: `msg_${uuid()}`, role: 'assistant', model: state.model, content: assistantContent } };
          emit(msg);
          session.messages.push({ type: 'assistant', uuid: uuid(), session_id: session.sessionId, message: msg.message });
        }
        assistantContent = [];
        index = 0; // 下一次 API 消息从 0 开始
      };
      const race = (p) => Promise.race([p, interrupted]);

      try {
        for (const step of steps) {
          if (state.abort.signal.aborted) break;
          if (step.text !== undefined || step.think !== undefined) {
            const isThink = step.think !== undefined;
            const body = isThink ? step.think : step.text;
            const chunk = step.chunk || body.length || 1;
            emit({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index, content_block: isThink ? { type: 'thinking', thinking: '' } : { type: 'text', text: '' } } });
            for (let i = 0; i < body.length; i += chunk) {
              if (state.abort.signal.aborted) break;
              const piece = body.slice(i, i + chunk);
              emit({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index, delta: isThink ? { type: 'thinking_delta', thinking: piece } : { type: 'text_delta', text: piece } } });
              await new Promise((r) => setImmediate(r));
            }
            emit({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_stop', index } });
            assistantContent.push(isThink ? { type: 'thinking', thinking: body } : { type: 'text', text: body });
            index++;
          } else if (step.tool || step.ask) {
            const name = step.ask ? 'AskUserQuestion' : step.tool;
            const input = step.ask ? { questions: step.ask } : step.input || {};
            const id = `toolu_${uuid().slice(0, 12)}`;
            emit({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index, content_block: { type: 'tool_use', id, name, input: {} } } });
            emit({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_stop', index } });
            assistantContent.push({ type: 'tool_use', id, name, input });
            flushAssistant();

            let resultText = step.result ?? 'ok';
            let isError = false;
            if (step.ask || needsApproval(name, state.mode, options.allowedTools || [])) {
              if (!options.canUseTool) {
                isError = true;
                resultText = 'permission denied (no canUseTool)';
              } else {
                const decision = await race(options.canUseTool(name, input, {
                  signal: state.abort.signal,
                  suggestions: step.suggestions || [{ type: 'addRules', rules: [{ toolName: name, ruleContent: step.rule || '' }], behavior: 'allow', destination: 'localSettings' }],
                  toolUseID: id,
                }));
                if (decision === 'interrupted') break;
                state.calls.push({ canUseTool: name, input, decision });
                if (decision.behavior === 'allow') {
                  if (step.ask) resultText = JSON.stringify(decision.updatedInput.answers ?? decision.updatedInput.response ?? null);
                } else {
                  isError = true;
                  resultText = decision.message || 'denied';
                }
              }
            }
            if (step.toolError) isError = true;
            const userTurn = { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: resultText, is_error: isError }] };
            emit({ type: 'user', parent_tool_use_id: null, message: userTurn });
            session.messages.push({ type: 'user', uuid: uuid(), session_id: session.sessionId, message: userTurn });
          } else if (step.gate) {
            const r = await race(gate(step.gate).promise);
            if (r === 'interrupted') break;
          } else if (step.cost !== undefined) {
            turnCost += step.cost;
          } else if (step.crash !== undefined) {
            throw new Error(step.crash || 'Claude Code process exited unexpectedly');
          } else if (step.foreignResult) {
            // 模拟 SDK 先处理了别的输入（如恢复时遗留的后台任务通知）：发出属于另一条消息的 result
            flushAssistant();
            emit({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: cumulative, num_turns: 0, duration_ms: 1, usage: { input_tokens: 0, output_tokens: 0 }, user_message_uuids: [step.foreignResult === true ? uuid() : step.foreignResult] });
          } else if (step.bareResult) {
            // 旧版 SDK：result 不带 user_message_uuids，提前结束了本轮，之后正文才到
            flushAssistant();
            emit({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: cumulative, num_turns: 0, duration_ms: 1, usage: { input_tokens: 0, output_tokens: 0 } });
          } else if (step.zeroResult) {
            flushAssistant();
            emit({ type: 'result', subtype: 'error_during_execution', is_error: true, total_cost_usd: 0, num_turns: 0, duration_ms: 0, usage: { input_tokens: 0, output_tokens: 0 }, user_message_uuids: turnUuids });
            return undefined;
          } else if (step.error) {
            flushAssistant();
            return finish(step.error, turnCost, null, turnUuids);
          }
        }
      } finally {
        state.interrupted = null;
      }
      flushAssistant();
      if (state.abort.signal.aborted) return finish('error_during_execution', turnCost, null, turnUuids);

      // 预算：累计费用超过 maxBudgetUsd
      if (options.maxBudgetUsd !== undefined && cumulative + turnCost > options.maxBudgetUsd) {
        return finish('error_max_budget_usd', turnCost, null, turnUuids);
      }
      return finish('success', turnCost, null, turnUuids);
    }

    function finish(subtype, turnCost, resultText, turnUuids) {
      cumulative += turnCost;
      session.totalCostUsd = cumulative;
      session.lastModified = Date.now();
      emit({
        type: 'result',
        subtype,
        is_error: subtype !== 'success',
        result: resultText ?? undefined,
        total_cost_usd: cumulative,
        num_turns: 1,
        duration_ms: 1,
        usage: { input_tokens: 10, output_tokens: 10 },
        user_message_uuids: turnUuids,
      });
    }

    // 读取流式输入，逐条执行
    (async () => {
      try {
        await init;
      } catch (e) {
        return;
      }
      try {
        for await (const userMsg of prompt) {
          if (state.closed) break;
          await runTurn(userMsg);
          if (state.closed) break;
        }
        // 输入生成器结束：设计要求生成器一直保持打开，否则出错（4.1）
        if (!state.closed) out.fail(new Error('fake sdk: prompt stream ended while query still open'));
        else out.end();
      } catch (e) {
        out.fail(e);
      }
    })();

    return makeQuery(out, state, init);
  }

  function makeQuery(out, state, init) {
    const q = {
      [Symbol.asyncIterator]() { return this; },
      next: () => out.next(),
      return: async () => { state.closed = true; out.end(); return { value: undefined, done: true }; },
      initializationResult: () => init,
      accountInfo: async () => (await init).account,
      supportedModels: async () => { await init; return models; },
      async interrupt() {
        state.calls.push({ interrupt: true });
        if (state.abort) state.abort.abort();
        if (state.interrupted) state.interrupted.resolve();
      },
      async setPermissionMode(mode) {
        if (mode === 'bypassPermissions' && !state.options.allowDangerouslySkipPermissions) {
          throw new Error('bypassPermissions requires allowDangerouslySkipPermissions');
        }
        state.calls.push({ setPermissionMode: mode });
        state.mode = mode;
      },
      async setModel(model) {
        state.calls.push({ setModel: model });
        state.model = model;
      },
      close() {
        state.closed = true;
        if (state.abort) state.abort.abort();
        if (state.interrupted) state.interrupted.resolve();
        out.end();
      },
      // ------ 仅测试用 ------
      _fake: state,
      /** 模拟底层进程退出（空闲时也会让迭代抛错） */
      _kill(msg = 'Claude Code process exited with code 143') {
        state.closed = true;
        out.fail(new Error(msg));
      },
    };
    queries.push(q);
    return q;
  }

  return {
    // ------ SDK 公共接口 ------
    query,
    async listSessions({ dir } = {}) {
      return [...sessions.values()]
        .filter((s) => !dir || s.cwd === dir)
        .map((s) => ({ sessionId: s.sessionId, summary: s.title || '', cwd: s.cwd, lastModified: s.lastModified, customTitle: s.title || undefined }));
    },
    async getSessionMessages(sessionId, { limit, offset = 0 } = {}) {
      const s = sessions.get(sessionId);
      if (!s) throw new Error(`session not found: ${sessionId}`);
      const all = s.messages;
      return limit === undefined ? all.slice(offset) : all.slice(offset, offset + limit);
    },
    async renameSession(sessionId, title) {
      const s = sessions.get(sessionId);
      if (!s) throw new Error(`session not found: ${sessionId}`);
      s.title = title;
    },
    // ------ 测试控制 ------
    version: SDK_VERSION,
    isFake: true,
    queries,
    sessions,
    /** 放行剧本中的 gate（可以在剧本走到之前调用；每个名字只用一次） */
    release(name) { gate(name).resolve(); },
    setDefaultScript(name) { defaultScript = name; },
    addScript(name, s) { scripts[name] = s; },
    config: cfg,
  };
}

module.exports = { createFakeSdk, SDK_VERSION };
