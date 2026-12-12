/**
 * v2 会话与单轮执行测试（设计文档 4.1~4.6，状态机 11.4 / 11.5）
 * 全部使用假 SDK（零费用）。
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { openDb } = require('../v2/db');
const { ApprovalBroker } = require('../v2/approvals');
const { SessionManager, SessionState, IDLE_CLOSE_MS } = require('../v2/sessions');
const { FakeClock } = require('../v2/clock');
const { createFakeSdk } = require('./fake-sdk');

if (process.env.ANTHROPIC_API_KEY) {
  console.error('测试环境不允许设置 ANTHROPIC_API_KEY（9.1 / SEC-13）');
  process.exit(1);
}

let passed = 0;
let failed = 0;
const results = [];

async function test(name, fn) {
  try {
    await fn();
    passed++;
    results.push(`  ✓ ${name}`);
  } catch (e) {
    failed++;
    results.push(`  ✗ ${name}: ${e.stack.split('\n').slice(0, 3).join(' | ')}`);
  }
}

const quiet = { info() {}, warn() {}, error() {} };
const HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mychat-home-')));
const PROJ = path.join(HOME, 'proj');
fs.mkdirSync(PROJ);

function setup({ sdkCfg = {}, db = openDb(':memory:'), clock = new FakeClock(), sdk, pathGuard, settings, maxActive, baseUrl, defaultModel, mcpConfigFile, proxyEnv = () => ({}), registry, gateway, getKey } = {}) {
  const events = [];
  const logs = [];
  const log = { info() {}, warn: (m) => logs.push(m), error: (m) => logs.push(m) };
  const channel = { emit: (e) => events.push({ ...e }) };
  let mgr;
  const broker = new ApprovalBroker({ db, channel, clock, log: quiet, onPendingChange: (sid, n) => mgr && mgr.onPendingChange(sid, n) });
  sdk = sdk || createFakeSdk(sdkCfg);
  mgr = new SessionManager({ db, channel, broker, sdk, clock, log, home: HOME, filesDir: path.join(HOME, '.mychat-files'), pathGuard, settings, maxActive, baseUrl, defaultModel, mcpConfigFile, proxyEnv, registry, gateway, getKey });
  const h = mgr.handlers();
  let n = 0;
  const ctx = {
    db, clock, events, logs, broker, sdk, mgr, h,
    cid: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    of: (type) => events.filter((e) => e.type === type),
    last: (type) => events.filter((e) => e.type === type).pop(),
    async until(pred, what = 'condition', ms = 3000) {
      const t0 = Date.now();
      while (!pred()) {
        if (Date.now() - t0 > ms) throw new Error(`等待超时: ${what}`);
        await new Promise((r) => setImmediate(r));
      }
    },
    async create(extra = {}) {
      const cid = ctx.cid();
      h.session_create({ cid, cwd: PROJ, ...extra });
      const created = events.find((e) => e.type === 'session_created' && e.cid === cid);
      if (!created) throw new Error(JSON.stringify(ctx.last('error')));
      return created.sid;
    },
    send(sid, text, extra = {}) {
      const cid = ctx.cid();
      h.user_message({ cid, sid, text, ...extra });
      return cid;
    },
    async turn(sid, text, extra) {
      const cid = ctx.send(sid, text, extra);
      await ctx.until(() => events.some((e) => e.type === 'turn_complete' && e.cids.includes(cid)), `turn_complete(${text})`);
      return events.find((e) => e.type === 'turn_complete' && e.cids.includes(cid));
    },
    lastQuery: () => sdk.queries[sdk.queries.length - 1],
  };
  return ctx;
}

const tick = () => new Promise((r) => setImmediate(r));

/** 生成 w×h 的 RGB PNG */
function makePng(w, h) {
  const zlib = require('zlib');
  const row = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) row.set([200, x % 256, 50], 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let r = 0xffffffff; for (const x of b) r = table[(r ^ x) & 255] ^ (r >>> 8); return (r ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

async function run() {
  console.log('\n=== v2 会话与单轮执行测试（假 SDK）===\n');

  await test('SM-26 / SS-01 / SS-02 CLOSED → STARTING → IDLE → RUNNING → IDLE，每次变化都推送 status；选项正确', async () => {
    const t = setup();
    const sid = await t.create({ model: 'claude-sonnet-5-5' });
    const done = await t.turn(sid, '你好');
    assert.strictEqual(done.outcome, 'completed');
    const states = t.of('status').filter((s) => s.sid === sid).map((s) => s.state).filter((s, i, a) => s !== a[i - 1]);
    assert.deepStrictEqual(states, ['CLOSED', 'STARTING', 'IDLE', 'RUNNING', 'IDLE']);
    const opt = t.lastQuery()._fake.options;
    assert.strictEqual(opt.cwd, PROJ);
    assert.strictEqual(opt.model, 'claude-sonnet-5-5');
    assert.strictEqual(opt.permissionMode, 'default'); // MD-08
    assert.deepStrictEqual(opt.settings, { useAutoModeDuringPlan: false }); // MD-09
    assert.strictEqual(opt.allowDangerouslySkipPermissions, undefined, 'SDK 端从不使用 bypassPermissions（由 Agent 实现）');
    assert.strictEqual(opt.includePartialMessages, true);
    assert.deepStrictEqual(opt.settingSources, [], '未实现 SettingsTrust 前不加载任何设置文件');
    assert.deepStrictEqual(opt.additionalDirectories, [path.join(HOME, '.mychat-files', 'uploads', sid)]);
    assert.strictEqual(opt.resume, undefined);
    // 文本：turn_start → delta… → block(final) → turn_complete
    const ts = t.last('turn_start');
    assert.deepStrictEqual(ts.cids, done.cids);
    const text = t.of('assistant_delta').map((d) => d.text).join('');
    assert.strictEqual(text, '收到：你好');
    assert.strictEqual(t.last('assistant_block').text, '收到：你好');
  });

  await test('SEC-15 env：保留其余环境变量，加上清洗与关闭自动记忆；假 SDK 模式不注入 API key', async () => {
    const t = setup();
    const sid = await t.create();
    await t.turn(sid, 'x');
    const env = t.lastQuery()._fake.options.env;
    assert.strictEqual(env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB, '1');
    assert.strictEqual(env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, '1');
    assert.strictEqual(env.PATH, process.env.PATH);
    assert.ok(!('ANTHROPIC_API_KEY' in env));
  });

  await test('第三方兼容接口：所有请求走 baseUrl、只用配置的模型；旧会话的 claude-* 模型被替换', async () => {
    const t = setup({ baseUrl: 'https://api.example.com', defaultModel: 'glm-5.3' });
    const sid = await t.create({ model: 'claude-opus-5-5' });
    await t.turn(sid, 'x');
    const o = t.lastQuery()._fake.options;
    assert.strictEqual(o.model, 'glm-5.3');
    assert.strictEqual(o.env.ANTHROPIC_BASE_URL, 'https://api.example.com');
    for (const k of ['ANTHROPIC_SMALL_FAST_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL']) assert.strictEqual(o.env[k], 'glm-5.3', k);
    t.h.model_list({ cid: 'ml' });
    await t.until(() => t.last('model_list_result'), 'model_list_result');
    assert.deepStrictEqual(t.last('model_list_result').models, [{ value: 'glm-5.3', displayName: 'glm-5.3', vision: false, provider: 'default' }]);
    assert.strictEqual(t.last('model_list_result').default, 'glm-5.3');
    t.h.set_model({ sid, model: 'claude-sonnet-4-5' });
    assert.strictEqual(t.db.prepare('SELECT model FROM sessions WHERE sid = ?').get(sid).model, 'glm-5.3');
    // 不配置时：不注入 ANTHROPIC_BASE_URL
    const t2 = setup();
    const sid2 = await t2.create();
    await t2.turn(sid2, 'x');
    assert.ok(!('ANTHROPIC_BASE_URL' in t2.lastQuery()._fake.options.env) || t2.lastQuery()._fake.options.env.ANTHROPIC_BASE_URL === process.env.ANTHROPIC_BASE_URL);
    assert.strictEqual(t2.lastQuery()._fake.options.model, 'claude-opus-5-5');
  });

  await test('SEC-16 accountInfo().apiKeySource 不是 API key：拒绝启动，FAILED，写日志', async () => {
    const t = setup({ sdkCfg: { apiKeySource: 'claude.ai' } });
    const sid = await t.create();
    const done = await t.turn(sid, 'x');
    assert.strictEqual(done.outcome, 'rejected');
    assert.strictEqual(t.mgr.stateOf(sid), SessionState.FAILED);
    assert.ok(t.logs.some((l) => l.includes('claude.ai')));
  });

  await test('SEC-10 / SEC-19 / PM-04 disallowedTools 来自 PathGuard，sandbox 按会话开启，allowedTools 来自已保存的规则', async () => {
    const t = setup({ pathGuard: { disallowedTools: () => ['Read(//Users/x/.ssh/**)', 'Edit(//Users/x/.ssh/**)'] } });
    t.db.prepare('INSERT INTO allow_rules (cwd, rule, created_at) VALUES (?, ?, 0)').run(PROJ, 'Bash(npm test *)');
    const sid = await t.create({ sandbox: true });
    await t.turn(sid, 'x');
    const opt = t.lastQuery()._fake.options;
    assert.deepStrictEqual(opt.disallowedTools, ['Read(//Users/x/.ssh/**)', 'Edit(//Users/x/.ssh/**)']);
    assert.deepStrictEqual(opt.sandbox, { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, filesystem: { denyRead: [], denyWrite: [] } });
    assert.deepStrictEqual(opt.allowedTools, ['Bash(npm test *)']);
  });

  await test('RL-15 / SM-41 一轮包含多次工具调用：blockNo 整轮递增；只有工具没有文字也能完成', async () => {
    const t = setup({
      sdkCfg: {
        scripts: {
          multi: [{ text: '先看看' }, { tool: 'Read', input: { file_path: '/a' } }, { text: '再看' }, { tool: 'Read', input: {} }, { think: '嗯' }, { text: '好了' }],
          tools: [{ tool: 'Read', input: {} }],
        },
        defaultScript: 'multi',
      },
    });
    const sid = await t.create();
    await t.turn(sid, 'go');
    const blocks = t.of('assistant_block').map((b) => [b.blockNo, b.text]);
    assert.deepStrictEqual(blocks, [[1, '先看看'], [2, '再看'], [3, '好了']]);
    assert.strictEqual(t.of('tool_start').length, 2);
    assert.strictEqual(t.of('tool_result').length, 2);
    t.sdk.setDefaultScript('tools');
    t.mgr.rt.get(sid).query._fake.script = 'tools';
    const done = await t.turn(sid, 'only tools');
    assert.strictEqual(done.outcome, 'completed');
  });

  await test('IN-01 / IN-02 回复中中断：outcome=interrupted；之后在同一会话继续', async () => {
    const t = setup({ sdkCfg: { scripts: { g: [{ text: 'a' }, { gate: 'g1' }, { text: 'b' }] }, defaultScript: 'g' } });
    const sid = await t.create();
    const cid = t.send(sid, '1');
    await t.until(() => t.of('assistant_delta').length > 0, 'delta');
    t.h.interrupt({ cid: t.cid(), sid });
    await t.until(() => t.of('turn_complete').some((e) => e.cids.includes(cid)), 'turn_complete');
    assert.strictEqual(t.last('turn_complete').outcome, 'interrupted');
    assert.ok(t.lastQuery()._fake.calls.some((c) => c.interrupt));
    t.sdk.release('g1');
    const sdkSid = t.db.prepare('SELECT sdk_session_id FROM sessions').get().sdk_session_id;
    const done = await t.turn(sid, '2');
    assert.strictEqual(done.outcome, 'completed');
    assert.strictEqual(t.db.prepare('SELECT sdk_session_id FROM sessions').get().sdk_session_id, sdkSid);
    assert.strictEqual(t.sdk.queries.length, 1, '没有重启 query');
  });

  await test('IN-03 空闲时中断：无副作用', async () => {
    const t = setup();
    const sid = await t.create();
    await t.turn(sid, 'x');
    t.h.interrupt({ cid: t.cid(), sid });
    await tick();
    assert.ok(!t.lastQuery()._fake.calls.some((c) => c.interrupt));
    assert.strictEqual(t.mgr.stateOf(sid), 'IDLE');
  });

  await test('IN-04 回复中再发一条：排队，本轮结束后才送入 SDK，各自对应一轮', async () => {
    const t = setup({ sdkCfg: { scripts: { g: (text) => (text === '1' ? [{ text: 'a' }, { gate: 'g2' }] : [{ text: `r${text}` }]) }, defaultScript: 'g' } });
    const sid = await t.create();
    const c1 = t.send(sid, '1');
    await t.until(() => t.of('assistant_delta').length > 0, 'delta');
    const c2 = t.send(sid, '2');
    await tick();
    assert.strictEqual(t.of('turn_start').length, 1);
    assert.strictEqual(t.last('status').queued, 1);
    t.sdk.release('g2');
    await t.until(() => t.of('turn_complete').length === 2, '两轮完成');
    const [a, b] = t.of('turn_complete');
    assert.deepStrictEqual([a.cids, b.cids], [[c1], [c2]]);
    assert.ok(t.of('turn_start')[1].seqAfter === undefined);
  });

  await test('IN-07 / IN-08 撤回排队消息：cancelled 且没有 turn_start；interrupt(clearQueue) 全部撤回', async () => {
    const t = setup({ sdkCfg: { scripts: { g: [{ text: 'a' }, { gate: 'g3' }] }, defaultScript: 'g' } });
    const sid = await t.create();
    t.send(sid, '1');
    await t.until(() => t.of('assistant_delta').length > 0, 'delta');
    const c2 = t.send(sid, '2');
    const c3 = t.send(sid, '3');
    const c4 = t.send(sid, '4');
    t.h.cancel_message({ cid: t.cid(), sid, targetCid: c2 });
    const tc = t.last('turn_complete');
    assert.deepStrictEqual([tc.outcome, tc.cids, tc.turnId], ['cancelled', [c2], null]);
    t.h.interrupt({ cid: t.cid(), sid, clearQueue: true });
    await t.until(() => t.of('turn_complete').filter((e) => e.outcome === 'interrupted').length === 1, 'interrupted');
    const cancelled = t.of('turn_complete').filter((e) => e.outcome === 'cancelled').flatMap((e) => e.cids);
    assert.deepStrictEqual(cancelled.sort(), [c2, c3, c4].sort());
    assert.strictEqual(t.of('turn_start').length, 1);
    // 不在队列里的消息不能撤回
    t.h.cancel_message({ cid: t.cid(), sid, targetCid: c2 });
    assert.strictEqual(t.last('error').code, 'invalid_request');
  });

  await test('IN-05 / IN-09 刚送入、还没有输出就中断，再发送：interrupted 之后新消息正常执行', async () => {
    const t = setup({ sdkCfg: { scripts: { g: (text) => (text === '1' ? [{ gate: 'never' }] : [{ text: 'ok' }]) }, defaultScript: 'g' } });
    const sid = await t.create();
    const c1 = t.send(sid, '1');
    await t.until(() => t.of('turn_start').length === 1, 'turn_start');
    t.h.interrupt({ cid: t.cid(), sid });
    const c2 = t.send(sid, '2');
    await t.until(() => t.of('turn_complete').length === 2, 'two turns');
    const out = Object.fromEntries(t.of('turn_complete').map((e) => [e.cids[0], e.outcome]));
    assert.deepStrictEqual(out, { [c1]: 'interrupted', [c2]: 'completed' });
  });

  await test('PM-10 / SM-37 等待审批时：status 显示 AWAITING_USER；中断后审批取消、outcome=interrupted', async () => {
    const t = setup({ sdkCfg: { scripts: { b: [{ tool: 'Bash', input: { command: 'ls' } }, { text: 'done' }] }, defaultScript: 'b' } });
    const sid = await t.create();
    const cid = t.send(sid, 'go');
    await t.until(() => t.of('permission_request').length === 1, 'permission_request');
    const st = t.last('status');
    assert.strictEqual(st.turnState, 'AWAITING_USER');
    assert.strictEqual(st.pendingApprovals, 1);
    t.h.interrupt({ cid: t.cid(), sid });
    await t.until(() => t.of('turn_complete').some((e) => e.cids.includes(cid)), 'turn_complete');
    assert.strictEqual(t.last('turn_complete').outcome, 'interrupted');
    assert.strictEqual(t.last('request_cancelled').reason, 'interrupted');
  });

  await test('审批允许后继续执行：tool_result 正常，轮次完成', async () => {
    const t = setup({ sdkCfg: { scripts: { b: [{ tool: 'Bash', input: { command: 'ls' }, result: 'a.txt' }, { text: 'done' }] }, defaultScript: 'b' } });
    const sid = await t.create();
    const cid = t.send(sid, 'go');
    await t.until(() => t.of('permission_request').length === 1, 'permission_request');
    const req = t.last('permission_request');
    t.h.permission_response({ cid: t.cid(), reqId: req.reqId, inputHash: req.inputHash, decision: 'allow' });
    await t.until(() => t.of('turn_complete').some((e) => e.cids.includes(cid)), 'turn_complete');
    assert.strictEqual(t.last('tool_result').summary, 'a.txt');
    assert.strictEqual(t.last('turn_complete').outcome, 'completed');
  });

  await test('MD-01 / MD-03 / MD-04 / MD-10 模式与模型：执行中立即生效；CLOSED 时写入索引下次生效', async () => {
    const t = setup({ sdkCfg: { scripts: { g: [{ text: 'a' }, { gate: 'g4' }] }, defaultScript: 'g' } });
    const sid = await t.create();
    t.h.set_mode({ cid: t.cid(), sid, mode: 'plan' }); // CLOSED
    t.h.set_model({ cid: t.cid(), sid, model: 'claude-haiku-5-5' });
    t.send(sid, '1');
    await t.until(() => t.of('assistant_delta').length > 0, 'delta');
    const opt = t.lastQuery()._fake.options;
    assert.strictEqual(opt.permissionMode, 'plan');
    assert.strictEqual(opt.model, 'claude-haiku-5-5');
    for (const mode of ['acceptEdits', 'default', 'bypassPermissions']) t.h.set_mode({ cid: t.cid(), sid, mode });
    t.h.set_model({ cid: t.cid(), sid, model: 'claude-opus-5-5' });
    await tick();
    const calls = t.lastQuery()._fake.calls;
    assert.deepStrictEqual(calls.filter((c) => c.setPermissionMode).map((c) => c.setPermissionMode), ['acceptEdits', 'default', 'default'], 'bypass 在 SDK 端是 default');
    assert.deepStrictEqual(calls.filter((c) => c.setModel).map((c) => c.setModel), ['claude-opus-5-5']);
    assert.strictEqual(t.mgr.stateOf(sid), 'RUNNING', '当前回复不中断');
    t.h.set_mode({ cid: t.cid(), sid, mode: 'yolo' });
    assert.strictEqual(t.last('error').code, 'invalid_request');
    t.sdk.release('g4');
  });

  await test('MD-07 有 2 个挂起审批时切到 bypass（approvePending）：都用原始 input 批准，然后切换模式', async () => {
    const t = setup({ sdkCfg: { scripts: { b: [{ tool: 'Bash', input: { command: 'one' } }, { tool: 'Write', input: { file_path: '/x' } }] }, defaultScript: 'b' } });
    const sid = await t.create();
    const cid = t.send(sid, 'go');
    await t.until(() => t.of('permission_request').length === 1, 'req1');
    t.h.set_mode({ cid: t.cid(), sid, mode: 'bypassPermissions', approvePending: true });
    await t.until(() => t.of('turn_complete').some((e) => e.cids.includes(cid)), 'done');
    const calls = t.lastQuery()._fake.calls;
    const approved = calls.find((c) => c.canUseTool === 'Bash');
    assert.strictEqual(approved.decision.behavior, 'allow');
    assert.strictEqual(approved.decision.updatedInput.command, 'one');
    assert.ok(calls.some((c) => c.setPermissionMode === 'default'));
    assert.strictEqual(t.db.prepare("SELECT state FROM approvals").get().state, 'ALLOWED');
    assert.strictEqual(t.of('permission_request').length, 1, '切换后第二个工具不再需要审批');
  });

  await test('MD-05 模型列表来自 supportedModels()，默认 claude-opus-5-5', async () => {
    const t = setup();
    const sid = await t.create();
    await t.turn(sid, 'x');
    t.h.model_list({ cid: 'm1' });
    await t.until(() => t.last('model_list_result'), 'model_list_result');
    const r = t.last('model_list_result');
    assert.strictEqual(r.default, 'claude-opus-5-5');
    assert.deepStrictEqual(r.models.map((m) => m.value), ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']);
  });

  await test('SM-27 启动失败：CRASHED、崩溃计数 +1；连续失败到 3 次进入 FAILED（SS-04）', async () => {
    const t = setup({ sdkCfg: { failInit: true } });
    const sid = await t.create();
    const done = await t.turn(sid, 'x');
    assert.strictEqual(done.outcome, 'rejected');
    assert.strictEqual(done.reason, 'session_failed');
    assert.strictEqual(t.db.prepare('SELECT crash_count FROM sessions').get().crash_count, 3);
    assert.strictEqual(t.mgr.stateOf(sid), 'FAILED');
    assert.ok(t.of('status').some((s) => s.state === 'CRASHED'));
    const again = await t.turn(sid, 'y');
    assert.deepStrictEqual([again.outcome, t.last('error').code], ['rejected', 'session_failed']);
  });

  await test('SM-28 / SS-03 IDLE 时进程退出：CRASHED；下一条消息自动 resume', async () => {
    const t = setup();
    const sid = await t.create();
    await t.turn(sid, '1');
    const sdkSid = t.db.prepare('SELECT sdk_session_id FROM sessions').get().sdk_session_id;
    t.lastQuery()._kill();
    await t.until(() => t.mgr.stateOf(sid) === 'CRASHED', 'CRASHED');
    const done = await t.turn(sid, '2');
    assert.strictEqual(done.outcome, 'completed');
    assert.strictEqual(t.lastQuery()._fake.options.resume, sdkSid);
  });

  await test('SM-38 / SS-03 执行中崩溃：本轮 session_crashed，挂起审批取消', async () => {
    const t = setup({ sdkCfg: { scripts: { c: (x) => (x === 'crash' ? [{ text: 'a' }, { crash: 'boom' }] : [{ text: 'ok' }]) }, defaultScript: 'c' } });
    const sid = await t.create();
    const done = await t.turn(sid, 'crash');
    assert.strictEqual(done.outcome, 'session_crashed');
    assert.strictEqual(t.mgr.stateOf(sid), 'CRASHED');
    assert.strictEqual(t.last('assistant_block').final, true, '未写完的块补发最终版本');
    assert.strictEqual((await t.turn(sid, 'again')).outcome, 'completed');
  });

  await test('SM-29 崩溃 2 次后成功一轮，计数清零；之后再崩溃 3 次才 FAILED', async () => {
    const t = setup({ sdkCfg: { scripts: { c: (x) => (x.startsWith('crash') ? [{ crash: 'x' }] : [{ text: 'ok' }]) }, defaultScript: 'c' } });
    const sid = await t.create();
    const count = () => t.db.prepare('SELECT crash_count FROM sessions').get().crash_count;
    await t.turn(sid, 'crash1');
    await t.turn(sid, 'crash2');
    assert.strictEqual(count(), 2);
    await t.turn(sid, 'ok');
    assert.strictEqual(count(), 0);
    await t.turn(sid, 'crash3');
    await t.turn(sid, 'crash4');
    assert.strictEqual(t.mgr.stateOf(sid), 'CRASHED');
    await t.turn(sid, 'crash5');
    assert.strictEqual(t.mgr.stateOf(sid), 'FAILED');
  });

  await test('SM-39 / SS-05 Agent 重启：进行中的一轮补发 agent_restarted；排队消息从 SQLite 恢复并送入', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mychat-s-')), 'a.db');
    const sdk = createFakeSdk({ scripts: { g: (x) => (x === '1' ? [{ text: 'a' }, { gate: 'never2' }] : [{ text: `r${x}` }]) }, defaultScript: 'g' });
    const t1 = setup({ db: openDb(file), sdk });
    const sid = await t1.create();
    const c1 = t1.send(sid, '1');
    await t1.until(() => t1.of('assistant_delta').length > 0, 'delta');
    const c2 = t1.send(sid, '2');
    for (const r of t1.mgr.rt.values()) r.query = null; // "进程退出"：旧管理器不再处理任何 SDK 输出
    t1.db.close();

    const t2 = setup({ db: openDb(file), sdk });
    t2.mgr.recover();
    const restarted = t2.last('turn_complete');
    assert.deepStrictEqual([restarted.outcome, restarted.cids], ['agent_restarted', [c1]]);
    await t2.until(() => t2.of('turn_complete').some((e) => e.cids.includes(c2)), 'queued message runs');
    assert.strictEqual(t2.of('turn_complete').find((e) => e.cids.includes(c2)).outcome, 'completed');
  });

  await test('SM-32 没有进行中的一轮时收到 result：写警告，状态不变', async () => {
    const t = setup();
    const sid = await t.create();
    await t.turn(sid, 'x');
    t.mgr._onSdkMessage(t.mgr.rt.get(sid), { type: 'result', subtype: 'success', total_cost_usd: 9 });
    assert.ok(t.logs.some((l) => l.includes('忽略')));
    assert.strictEqual(t.mgr.stateOf(sid), 'IDLE');
  });

  await test('IM-01 / IM-02 图片：text 块 + 按顺序的 image 块；超过 5 张、错误格式被拒绝', async () => {
    const t = setup();
    const sid = await t.create();
    const img = (n) => ({ kind: 'image', mime: n % 2 ? 'image/png' : 'image/jpeg', data: Buffer.from(`img${n}`).toString('base64') });
    await t.turn(sid, '看图', { attachments: [1, 2, 3, 4, 5].map(img) });
    const sent = t.sdk.sessions.values().next().value.messages[0].message.content;
    assert.strictEqual(sent[0].type, 'text');
    assert.deepStrictEqual(sent.slice(1).map((b) => [b.source.media_type, Buffer.from(b.source.data, 'base64').toString()]),
      [1, 2, 3, 4, 5].map((n) => [n % 2 ? 'image/png' : 'image/jpeg', `img${n}`]));
    t.send(sid, 'x', { attachments: [1, 2, 3, 4, 5, 6].map(img) });
    assert.strictEqual(t.last('error').code, 'invalid_request');
    t.send(sid, 'x', { attachments: [{ kind: 'image', mime: 'image/gif', data: 'AA==' }] });
    assert.strictEqual(t.last('error').code, 'invalid_request');
  });

  await test('SS-12 / IM-07 session_open：从新到旧分页 50 条；图片只返回引用', async () => {
    const t = setup();
    const sid = await t.create();
    await t.turn(sid, '带图', { attachments: [{ kind: 'image', mime: 'image/png', data: 'AAAA' }] });
    for (let i = 0; i < 30; i++) await t.turn(sid, `m${i}`);
    t.h.session_open({ cid: 'o1', sid, limit: 50 });
    await t.until(() => t.last('session_history'), 'history');
    const h1 = t.last('session_history');
    assert.strictEqual(h1.messages.length, 50);
    assert.strictEqual(h1.hasMore, true);
    assert.strictEqual(h1.messages[49].blocks[0].text, '收到：m29');
    t.h.session_open({ cid: 'o2', sid, limit: 50, before: h1.messages[0].uuid });
    await t.until(() => t.of('session_history').length === 2, 'page 2');
    const h2 = t.last('session_history');
    assert.strictEqual(h2.hasMore, false);
    assert.strictEqual(h2.messages.length, 12);
    const imgBlock = h2.messages[0].blocks.find((b) => b.type === 'image');
    assert.ok(imgBlock.ref && !('data' in imgBlock));
  });

  await test('IM-07 / 6.1 原图保存（0600）、sips 生成 256px 缩略图；历史里内联缩略图；带图消息的 cid 必须是 UUID', async () => {
    const t = setup();
    const sid = await t.create();
    const png = makePng(800, 600).toString('base64');
    const cid = t.send(sid, '看图', { attachments: [{ kind: 'image', mime: 'image/png', data: png }] });
    await t.until(() => t.of('turn_complete').some((e) => e.cids.includes(cid)), 'turn');
    const dir = path.join(HOME, '.mychat-files', 'images', sid);
    await t.until(() => fs.existsSync(path.join(dir, `${cid}-0.thumb.jpg`)), 'thumbnail', 10000);
    assert.strictEqual(fs.readFileSync(path.join(dir, `${cid}-0.png`)).toString('base64'), png);
    assert.strictEqual(fs.statSync(path.join(dir, `${cid}-0.png`)).mode & 0o777, 0o600);
    assert.strictEqual(fs.statSync(dir).mode & 0o777, 0o700);
    t.h.session_open({ cid: 'h', sid, limit: 50 });
    await t.until(() => t.last('session_history'), 'history');
    const img = t.last('session_history').messages[0].blocks.find((b) => b.type === 'image');
    assert.strictEqual(img.ref, `${cid}-0`);
    const thumb = Buffer.from(img.thumb, 'base64');
    assert.ok(thumb.length > 100 && thumb.length < 40000, `thumb ${thumb.length} bytes`);
    assert.deepStrictEqual([...thumb.subarray(0, 2)], [0xff, 0xd8], 'JPEG');
    t.h.user_message({ cid: 'not-a-uuid/../x', sid, text: 'x', attachments: [{ kind: 'image', mime: 'image/png', data: png }] });
    assert.strictEqual(t.last('error').code, 'invalid_request');
  });

  await test('SM-61 不属于本轮的 result（user_message_uuids 不含本轮 cid）被忽略，本轮的回复照常送达（2026-12-12）', async () => {
    const t = setup({ sdkCfg: { scripts: { g: [{ foreignResult: true }, { text: '真正的回复' }] }, defaultScript: 'g' } });
    const sid = await t.create();
    const done = await t.turn(sid, '挑问题');
    assert.strictEqual(done.outcome, 'completed');
    assert.strictEqual(t.of('turn_complete').length, 1);
    const blocks = t.of('assistant_block').filter((e) => e.final);
    assert.ok(blocks.some((b) => b.turnId === done.turnId && b.text === '真正的回复'), '回复属于本轮');
    assert.strictEqual(t.mgr.stateOf(sid), 'IDLE');
  });

  await test('SM-62 result 不带消息 ID、提前结束本轮后才到的正文：开一个没有 cid 的一轮推送，不丢（2026-12-12）', async () => {
    const t = setup({ sdkCfg: { scripts: { g: [{ bareResult: true }, { text: '迟到的回复' }] }, defaultScript: 'g' } });
    const sid = await t.create();
    await t.turn(sid, '挑问题');
    await t.until(() => t.of('turn_complete').length === 2, 'orphan turn completes');
    const starts = t.of('turn_start');
    assert.strictEqual(starts.length, 2);
    assert.deepStrictEqual(starts[1].cids, []);
    assert.ok(t.of('assistant_block').some((b) => b.final && b.turnId === starts[1].turnId && b.text === '迟到的回复'));
    assert.strictEqual(t.mgr.stateOf(sid), 'IDLE');
    // 之后的消息照常
    const next = await t.turn(sid, '再来');
    assert.strictEqual(next.outcome, 'completed');
  });

  await test('HI-01 历史里不显示 SDK 插入的"用户"消息（后台任务通知等，origin.kind ≠ human）；工具结果照常（2026-12-12）', async () => {
    const t = setup();
    const sid = await t.create();
    const h = (m) => t.mgr._historyItem(m, sid);
    const notice = '<task-notification>\n<task-id>x</task-id>\n<status>stopped</status>\n</task-notification>';
    assert.strictEqual(h({ type: 'user', uuid: 'a', origin: { kind: 'task-notification' }, message: { content: notice } }), null);
    assert.strictEqual(h({ type: 'user', uuid: 'b', origin: { kind: 'peer' }, message: { content: [{ type: 'text', text: 'report' }] } }), null);
    assert.deepStrictEqual(h({ type: 'user', uuid: 'c', origin: { kind: 'human' }, message: { content: '你好' } }).blocks, [{ type: 'text', text: '你好' }]);
    assert.deepStrictEqual(h({ type: 'user', uuid: 'd', message: { content: '你好' } }).blocks, [{ type: 'text', text: '你好' }]);
    const tr = h({ type: 'user', uuid: 'e', origin: { kind: 'task-notification' }, message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } });
    assert.strictEqual(tr.blocks[0].type, 'tool_result');
  });

  await test('session_create 校验 cwd：不存在 → path_not_found；主目录之外 → path_denied；无效 sid → invalid_request', async () => {
    const t = setup();
    t.h.session_create({ cid: 'a', cwd: path.join(HOME, 'nope') });
    assert.strictEqual(t.last('error').code, 'path_not_found');
    t.h.session_create({ cid: 'b', cwd: '/etc' });
    assert.strictEqual(t.last('error').code, 'path_denied');
    t.h.user_message({ cid: 'c', sid: '../../etc', text: 'x' });
    assert.strictEqual(t.last('error').code, 'invalid_request');
    t.h.user_message({ cid: 'd', sid: '00000000-0000-4000-8000-000000000000', text: 'x' });
    assert.strictEqual(t.last('error').code, 'session_not_found');
    t.h.session_list({ cid: 'l' });
    assert.deepStrictEqual(t.last('session_list_result').sessions, []);
  });

  await test('SS-08 / SS-09 并发上限：有 IDLE 会话时关闭最久未活跃的；都在执行时 rejected(too_many_active)', async () => {
    const t = setup({ maxActive: 2, sdkCfg: { scripts: { g: (x) => (x.startsWith('hold') ? [{ text: 'a' }, { gate: x }] : [{ text: 'ok' }]) }, defaultScript: 'g' } });
    const s1 = await t.create();
    const s2 = await t.create();
    const s3 = await t.create();
    await t.turn(s1, 'a');
    await t.turn(s2, 'b');
    await t.turn(s3, 'c'); // s1 最久未活跃，被关闭
    assert.strictEqual(t.mgr.stateOf(s1), 'CLOSED');
    t.send(s2, 'hold2');
    t.send(s3, 'hold3');
    await t.until(() => t.of('turn_start').length === 5, 'both running');
    const done = await t.turn(s1, 'd');
    assert.deepStrictEqual([done.outcome, done.reason], ['rejected', 'too_many_active']);
    t.sdk.release('hold2');
    t.sdk.release('hold3');
  });

  await test('SS-08b 默认不限制同时运行的会话数（2026-12-12）：5 个会话同时执行', async () => {
    const t = setup({ sdkCfg: { scripts: { g: (x) => (x.startsWith('hold') ? [{ text: 'a' }, { gate: x }] : [{ text: 'ok' }]) }, defaultScript: 'g' } });
    const sids = [];
    for (let i = 0; i < 5; i++) sids.push(await t.create());
    sids.forEach((s, i) => t.send(s, `hold${i}`));
    await t.until(() => t.of('turn_start').length === 5, 'all 5 running');
    assert.ok(!t.of('error').some((e) => e.code === 'too_many_active'));
    sids.forEach((_, i) => t.sdk.release(`hold${i}`));
  });

  await test('SM-30 设置文件未确认：SETTINGS_PENDING，不启动；确认后进入 STARTING 并执行', async () => {
    let pending = true;
    const t = setup({ settings: { check: () => ({ pending, settingSources: ['project'] }) } });
    const sid = await t.create();
    const cid = t.send(sid, 'x');
    await t.until(() => t.mgr.stateOf(sid) === 'SETTINGS_PENDING', 'SETTINGS_PENDING');
    assert.strictEqual(t.sdk.queries.length, 0);
    pending = false;
    t.mgr.settingsResolved(sid);
    await t.until(() => t.of('turn_complete').some((e) => e.cids.includes(cid)), 'runs');
    assert.deepStrictEqual(t.lastQuery()._fake.options.settingSources, ['project']);
  });

  await test('SS-14 删除：空闲 / 未启动直接删；执行中（等审批、有排队）时审批取消、本轮 interrupted、排队 cancelled、进程关闭', async () => {
    const t = setup({ sdkCfg: { scripts: { b: [{ tool: 'Bash', input: { command: 'ls' } }, { text: 'done' }] }, defaultScript: 'b' } });
    // 未启动（CLOSED）
    const a = await t.create();
    const c1 = t.cid();
    t.h.session_delete({ cid: c1, sid: a });
    assert.deepStrictEqual(t.last('session_deleted'), { type: 'session_deleted', cid: c1, sid: a });
    assert.strictEqual(t.db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
    // 执行中：等待审批 + 一条排队
    const b = await t.create();
    const running = t.send(b, 'go');
    await t.until(() => t.of('permission_request').length === 1, 'permission_request');
    const queued = t.send(b, 'later');
    t.h.session_delete({ cid: t.cid(), sid: b });
    const done = (cid) => t.of('turn_complete').find((e) => e.cids.includes(cid));
    assert.strictEqual(done(running).outcome, 'interrupted');
    assert.strictEqual(done(queued).outcome, 'cancelled');
    assert.strictEqual(t.last('request_cancelled').reason, 'session_closed');
    assert.strictEqual(t.lastQuery()._fake.closed, true, "SDK query 已关闭");
    assert.strictEqual(t.db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
    assert.strictEqual(t.db.prepare('SELECT COUNT(*) AS n FROM input_queue').get().n, 0);
    assert.strictEqual(t.mgr._activeCount(), 0);
    // 再操作已删除的会话 → session_not_found
    t.send(b, 'x');
    assert.strictEqual(t.last('error').code, 'session_not_found');
    t.h.session_list({ cid: t.cid() });
    assert.deepStrictEqual(t.last('session_list_result').sessions, []);
  });

  await test('SS-14 启动中删除：启动完成后自行关闭，不进入 IDLE', async () => {
    const t = setup();
    const sid = await t.create();
    t.send(sid, 'x');
    await t.until(() => t.mgr.rt.get(sid)?.state === 'STARTING', 'STARTING');
    t.h.session_delete({ cid: t.cid(), sid });
    await tick(); await tick(); await tick();
    assert.strictEqual(t.mgr._activeCount(), 0);
    assert.ok(!t.mgr.rt.has(sid));
    assert.strictEqual(t.of('turn_start').length, 0);
  });

  await test('全部放行由 Agent 实现：SDK 以 default 启动，权限请求自动批准、不推送到手机；提问仍推送；受保护路径仍由 disallowedTools 拒绝', async () => {
    const t = setup({
      sdkCfg: { scripts: { b: [{ tool: 'Bash', input: { command: 'curl -sS https://example.com' } }, { ask: [{ question: '继续？', header: 'Q', options: [{ label: '是' }, { label: '否' }], multiSelect: false }] }, { text: 'done' }] }, defaultScript: 'b' },
      pathGuard: { disallowedTools: () => ['Read(//secret/**)'] },
    });
    const sid = await t.create({ mode: 'bypassPermissions' });
    const cid = t.send(sid, 'go');
    await t.until(() => t.of('question_request').length === 1, 'question_request');
    const opt = t.lastQuery()._fake.options;
    assert.strictEqual(opt.permissionMode, 'default');
    assert.deepStrictEqual(opt.disallowedTools, ['Read(//secret/**)']);
    assert.strictEqual(t.of('permission_request').length, 0, 'Bash 没有推送审批');
    assert.ok(t.lastQuery()._fake.calls.some((c) => c.canUseTool === 'Bash' && c.decision.behavior === 'allow'));
    t.h.question_response({ cid: t.cid(), reqId: t.last('question_request').reqId, answers: { '继续？': '是' } });
    await t.until(() => t.of('turn_complete').some((e) => e.cids.includes(cid)), 'turn_complete');
    assert.strictEqual(t.last('turn_complete').outcome, 'completed');
  });

  await test('执行中切到全部放行：之后的权限请求立即自动批准；切回逐个审批后恢复推送', async () => {
    const t = setup({ sdkCfg: { scripts: { b: [{ tool: 'Bash', input: { command: 'ls' } }, { text: 'done' }] }, defaultScript: 'b' } });
    const sid = await t.create();
    await t.until(() => true);
    t.h.set_mode({ cid: t.cid(), sid, mode: 'bypassPermissions' });
    const done = await t.turn(sid, '1');
    assert.strictEqual(done.outcome, 'completed');
    assert.strictEqual(t.of('permission_request').length, 0);
    t.h.set_mode({ cid: t.cid(), sid, mode: 'default' });
    t.send(sid, '2');
    await t.until(() => t.of('permission_request').length === 1, 'permission_request 恢复');
  });

  await test('单轮状态变化推送 status：SUBMITTED → TOOL_RUNNING → STREAMING（App 顶栏显示思考中 / 执行工具 / 正在回复）', async () => {
    const t = setup({ sdkCfg: { scripts: { b: [{ tool: 'Read', input: { file_path: '/x' }, result: 'ok' }, { text: '完成' }] }, defaultScript: 'b' } });
    const sid = await t.create({ mode: 'bypassPermissions' });
    await t.turn(sid, 'go');
    const seq = t.of('status').filter((e) => e.sid === sid && e.busy).map((e) => e.turnState).filter((s, i, a) => s !== a[i - 1]);
    assert.deepStrictEqual(seq.filter((s) => ['SUBMITTED', 'TOOL_RUNNING', 'STREAMING'].includes(s)), ['SUBMITTED', 'TOOL_RUNNING', 'STREAMING']);
  });

  await test('MCP：读取 <dataDir>/mcp.json 传给 SDK；改了下次启动生效；缺失 / 内容有误不影响启动', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-'));
    const f = path.join(dir, 'mcp.json');
    const t = setup({ mcpConfigFile: f });
    const sid = await t.create({});
    await t.turn(sid, 'a');
    assert.strictEqual(t.lastQuery()._fake.options.mcpServers, undefined, '没有文件时不传');
    const cfg = { mcpServers: { browser: { type: 'stdio', command: '/bin/echo', args: ['x'] } } };
    fs.writeFileSync(f, JSON.stringify(cfg));
    const sid2 = await t.create({});
    await t.turn(sid2, 'b');
    assert.deepStrictEqual(t.lastQuery()._fake.options.mcpServers, cfg.mcpServers);
    fs.writeFileSync(f, '{坏的');
    const sid3 = await t.create({});
    await t.turn(sid3, 'c');
    assert.strictEqual(t.lastQuery()._fake.options.mcpServers, undefined);
    assert.ok(t.logs.some((m) => m.includes('MCP 配置不是合法 JSON')));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await test('本机控制：localCreate 推送带会话信息的 session_created；localSay 先推 user_echo 再按正常流程执行；localStatus 反映忙闲', async () => {
    const t = setup({ sdkCfg: { scripts: { a: [{ text: '好的' }] }, defaultScript: 'a' } });
    const sid = t.mgr.localCreate({ cwd: HOME, mode: 'bypassPermissions', title: '[Claude] 评测' });
    const created = t.of('session_created').find((e) => e.sid === sid);
    assert.strictEqual(created.session.title, '[Claude] 评测');
    assert.strictEqual(created.session.mode, 'bypassPermissions');
    assert.throws(() => t.mgr.localCreate({ cwd: '/definitely/not/here' }), (e) => Boolean(e.code));
    assert.throws(() => t.mgr.localSay({ sid: 'nope', text: 'x' }), (e) => e.code === 'session_not_found');
    assert.throws(() => t.mgr.localSay({ sid, text: '  ' }), (e) => e.code === 'invalid_request');
    const cid = t.mgr.localSay({ sid, text: '[Claude] 你好' });
    const echo = t.of('user_echo').find((e) => e.cid === cid);
    assert.deepStrictEqual([echo.sid, echo.text, echo.origin], [sid, '[Claude] 你好', 'mac']);
    await t.until(() => t.events.some((e) => e.type === 'turn_complete' && e.cids.includes(cid)), 'turn_complete');
    const done = t.of('turn_complete').find((e) => e.cids && e.cids.includes(cid));
    assert.strictEqual(done.outcome, 'completed');
    const st = t.mgr.localStatus(sid);
    assert.strictEqual(st.busy, false);
    assert.strictEqual(st.mode, 'bypassPermissions');
  });

  await test('全部放行强制开 Bash 沙盒：受保护路径禁止读写、不允许申请跳过沙盒；其他模式不开', async () => {
    const pathGuard = { disallowedTools: () => [], sandboxDenyPaths: () => ['/Users/x/.ssh', '/Users/x/.mychat'] };
    const t = setup({ pathGuard, sdkCfg: { scripts: { a: [{ text: 'ok' }] }, defaultScript: 'a' } });
    const sid = await t.create({ mode: 'bypassPermissions' });
    await t.turn(sid, '1');
    assert.deepStrictEqual(t.lastQuery()._fake.options.sandbox, {
      enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false,
      filesystem: { denyRead: ['/Users/x/.ssh', '/Users/x/.mychat'], denyWrite: ['/Users/x/.ssh', '/Users/x/.mychat'] },
    });
    assert.strictEqual(t.last('status').sandboxed, true);
    const sid2 = await t.create({ mode: 'acceptEdits' });
    await t.turn(sid2, '2');
    assert.strictEqual(t.lastQuery()._fake.options.sandbox, undefined);
  });

  await test('切换模式跨越沙盒线：空闲时立即重启；执行中切到全部放行，本轮 Bash 仍要手机确认，本轮结束后重启并开沙盒', async () => {
    const t = setup({
      pathGuard: { disallowedTools: () => [], sandboxDenyPaths: () => ['/p'] },
      sdkCfg: { scripts: { s: (text) => (text === 'go' ? [{ tool: 'Write', input: { file_path: '/a', content: 'x' } }, { tool: 'Bash', input: { command: 'ls' } }, { text: 'done' }] : [{ text: 'ok' }]) }, defaultScript: 's' },
    });
    const sid = await t.create();
    const cid = t.send(sid, 'go');
    await t.until(() => t.of('permission_request').length === 1, 'Write 审批');
    assert.strictEqual(t.lastQuery()._fake.options.sandbox, undefined);
    const q1 = t.lastQuery();
    t.h.set_mode({ cid: t.cid(), sid, mode: 'bypassPermissions' });
    let req = t.last('permission_request');
    t.h.permission_response({ cid: t.cid(), reqId: req.reqId, inputHash: req.inputHash, decision: 'allow' });
    await t.until(() => t.of('permission_request').length === 2, '没有沙盒的 Bash 仍推送审批');
    assert.strictEqual(t.last('permission_request').toolName, 'Bash');
    req = t.last('permission_request');
    t.h.permission_response({ cid: t.cid(), reqId: req.reqId, inputHash: req.inputHash, decision: 'allow' });
    await t.until(() => t.of('turn_complete').some((e) => e.cids.includes(cid)), 'turn_complete');
    await t.turn(sid, 'again');
    const q2 = t.lastQuery();
    assert.notStrictEqual(q1, q2, '本轮结束后重启了会话');
    assert.strictEqual(q2._fake.options.sandbox.enabled, true);
    // 空闲时切回逐个审批：立即重启，下一轮不再带沙盒
    t.h.set_mode({ cid: t.cid(), sid, mode: 'default' });
    await t.until(() => t.last('status').state === 'CLOSED' || t.lastQuery() !== q2, '空闲时重启');
    await t.turn(sid, 'third');
    assert.strictEqual(t.lastQuery()._fake.options.sandbox, undefined);
  });

  await test('沙盒会话带上系统代理（launchd 下没有代理变量）；非沙盒会话不加；已有代理变量时不覆盖', async () => {
    const { parseScutil } = require('../v2/sysproxy');
    const sample = '<dictionary> {\n  ExceptionsList : <array> {\n    0 : localhost\n    1 : *.local\n  }\n  HTTPEnable : 1\n  HTTPPort : 10808\n  HTTPProxy : 127.0.0.1\n  HTTPSEnable : 1\n  HTTPSPort : 10808\n  HTTPSProxy : 127.0.0.1\n}';
    assert.deepStrictEqual(parseScutil(sample), { http: 'http://127.0.0.1:10808', https: 'http://127.0.0.1:10808', noProxy: 'localhost,127.0.0.1,::1,*.local' });
    assert.strictEqual(parseScutil('<dictionary> {\n  HTTPEnable : 0\n}'), null);
    const saved = { a: process.env.https_proxy, b: process.env.HTTPS_PROXY };
    delete process.env.https_proxy; delete process.env.HTTPS_PROXY;
    try {
      const t = setup({ proxyEnv: () => ({ https_proxy: 'http://p:1' }), pathGuard: { disallowedTools: () => [], sandboxDenyPaths: () => [] } });
      const sid = await t.create({ mode: 'bypassPermissions' });
      await t.turn(sid, '1');
      assert.strictEqual(t.lastQuery()._fake.options.env.https_proxy, 'http://p:1');
      const sid2 = await t.create({});
      await t.turn(sid2, '2');
      assert.strictEqual(t.lastQuery()._fake.options.env.https_proxy, undefined);
      process.env.https_proxy = 'http://mine:2';
      const sid3 = await t.create({ mode: 'bypassPermissions' });
      await t.turn(sid3, '3');
      assert.strictEqual(t.lastQuery()._fake.options.env.https_proxy, 'http://mine:2');
    } finally {
      if (saved.a === undefined) delete process.env.https_proxy; else process.env.https_proxy = saved.a;
      if (saved.b !== undefined) process.env.HTTPS_PROXY = saved.b;
    }
  });

  await test('多模型接口（4.10）：清单列出所有模型；直连接口用各自的 key；网关模型走本机网关；第三方接口换模型都重启会话（各档位映射跟着换）', async () => {
    const { ProviderRegistry } = require('../v2/providers');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prov-'));
    const f = path.join(dir, 'providers.json');
    fs.writeFileSync(f, JSON.stringify({
      default: 'glm-5.3',
      providers: [
        { id: 'glm', name: 'GLM', baseUrl: 'https://glm.example.com', keyName: 'anthropic-api-key', models: [{ id: 'glm-5.3', name: 'GLM 5.3' }, { id: 'glm-5.3-air' }] },
        { id: 'gateway', gateway: true, models: [{ id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', vision: true, upstream: 'gemini/gemini-2.5-pro', upstreamKey: 'gemini-api-key' }] },
      ],
    }));
    const regLogs = [];
    const registry = new ProviderRegistry({ file: f, fallback: { keyName: 'anthropic-api-key' }, log: { warn: (m) => regLogs.push(m) } });
    let ensured = 0;
    const gateway = { ensure: async () => { ensured++; return { baseUrl: 'http://127.0.0.1:4000', masterKey: 'sk-master' }; } };
    const t = setup({ registry, gateway, getKey: (k) => `key-of-${k}` });
    t.h.model_list({ cid: 'ml' });
    await t.until(() => t.last('model_list_result'), 'model_list_result');
    assert.deepStrictEqual(t.last('model_list_result').models.map((m) => [m.value, m.displayName, m.vision, m.provider]), [
      ['glm-5.3', 'GLM 5.3', false, 'glm'], ['glm-5.3-air', 'glm-5.3-air', false, 'glm'], ['gemini-2.5-pro', 'Gemini 2.5 Pro', true, 'gateway'],
    ]);
    assert.strictEqual(t.last('model_list_result').default, 'glm-5.3');

    const sid = await t.create({});
    await t.turn(sid, '1');
    let o = t.lastQuery()._fake.options;
    assert.strictEqual(o.model, 'glm-5.3');
    assert.strictEqual(o.env.ANTHROPIC_BASE_URL, 'https://glm.example.com');
    assert.strictEqual(o.env.ANTHROPIC_API_KEY, 'key-of-anthropic-api-key');
    assert.strictEqual(ensured, 0, '不用网关时不启动网关');
    assert.strictEqual(o.env.DISABLE_PROMPT_CACHING, undefined, '直连接口保留提示缓存');
    const queries = t.sdk.queries.length;

    // 同接口内切换：也重启（后台小模型等档位映射在启动时定死）
    t.h.set_model({ sid, model: 'glm-5.3-air' });
    await t.turn(sid, '2');
    assert.strictEqual(t.sdk.queries.length, queries + 1);
    assert.strictEqual(t.lastQuery()._fake.options.env.ANTHROPIC_SMALL_FAST_MODEL, 'glm-5.3-air');
    // 选同一个模型：不重启
    t.h.set_model({ sid, model: 'glm-5.3-air' });
    await t.turn(sid, '2b');
    assert.strictEqual(t.sdk.queries.length, queries + 1);

    // 跨接口切到 Gemini：重启，走网关
    t.h.set_model({ sid, model: 'gemini-2.5-pro' });
    await t.turn(sid, '3');
    assert.strictEqual(t.sdk.queries.length, queries + 2);
    o = t.lastQuery()._fake.options;
    assert.strictEqual(o.model, 'gemini-2.5-pro');
    assert.strictEqual(o.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:4000');
    assert.strictEqual(o.env.ANTHROPIC_API_KEY, 'sk-master');
    assert.strictEqual(o.env.ANTHROPIC_SMALL_FAST_MODEL, 'gemini-2.5-pro');
    assert.strictEqual(o.env.DISABLE_PROMPT_CACHING, '1', '网关模型关闭提示缓存');
    assert.ok(o.resume, '重启后接着原来的对话');
    assert.strictEqual(ensured, 1);

    // 清单里没有的模型：换成默认
    t.h.set_model({ sid, model: 'gpt-9' });
    assert.strictEqual(t.db.prepare('SELECT model FROM sessions WHERE sid = ?').get(sid).model, 'glm-5.3');

    // 清单写坏：沿用上一次的好配置
    fs.writeFileSync(f, '{坏');
    const later = Date.now() / 1000 + 5;
    fs.utimesSync(f, later, later);
    assert.strictEqual(registry.providerOf('gemini-2.5-pro').id, 'gateway');
    assert.ok(regLogs.some((m) => m.includes('有误')));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await test('SM-60 网关模型但网关不可用：本条消息被拒并告知原因，会话不崩溃', async () => {
    const { ProviderRegistry } = require('../v2/providers');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prov-'));
    const f = path.join(dir, 'providers.json');
    fs.writeFileSync(f, JSON.stringify({ providers: [{ id: 'gateway', gateway: true, models: [{ id: 'gpt-5', upstream: 'openai/gpt-5', upstreamKey: 'openai-api-key' }] }] }));
    const registry = new ProviderRegistry({ file: f, fallback: { keyName: 'anthropic-api-key' } });
    const gateway = { ensure: async () => { throw Object.assign(new Error('没有安装模型网关'), { code: 'gateway_unavailable' }); } };
    const t = setup({ registry, gateway, getKey: () => 'k' });
    const sid = await t.create({});
    const done = await t.turn(sid, 'x');
    assert.strictEqual(done.outcome, 'rejected');
    assert.ok(t.events.some((e) => e.type === 'error' && e.code === 'gateway_unavailable' && e.sid === sid));
    assert.notStrictEqual(t.mgr.stateOf(sid), SessionState.FAILED);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await test('providers.json 校验：直连接口必须 https（本机 http 例外）、网关模型必须有 upstream、模型 id 不能重复', async () => {
    const { validate } = require('../v2/providers');
    const ok = (c) => validate(c);
    const bad = (c, re) => assert.throws(() => validate(c), re);
    bad({ providers: [{ id: 'a', baseUrl: 'http://x.com', keyName: 'k', models: [{ id: 'm' }] }], }, /https/);
    ok({ providers: [{ id: 'a', baseUrl: 'http://127.0.0.1:8080', keyName: 'k', models: [{ id: 'm' }] }] });
    bad({ providers: [{ id: 'a', gateway: true, models: [{ id: 'm' }] }] }, /upstream/);
    bad({ providers: [{ id: 'a', keyName: 'k', models: [{ id: 'm' }] }, { id: 'b', keyName: 'k', models: [{ id: 'm' }] }] }, /重复/);
    bad({ providers: [{ id: 'a', keyName: 'K Y', models: [{ id: 'm' }] }] }, /keyName/);
    assert.strictEqual(ok({ default: 'nope', providers: [{ id: 'a', keyName: 'k', models: [{ id: 'm1' }, { id: 'm2' }] }] }).default, 'm1');
  });

  await test('网关：LiteLLM 配置不含 key 明文；按模型表启动；模型表变化重启；没有网关模型时停止；上游 key 只经环境变量', async () => {
    const { GatewayManager, liteLlmConfig } = require('../v2/gateway');
    const cfg = liteLlmConfig([{ id: 'gemini-2.5-pro', upstream: 'gemini/gemini-2.5-pro', upstreamKey: 'gemini-api-key' }]);
    assert.deepStrictEqual(cfg.model_list[0], { model_name: 'gemini-2.5-pro', litellm_params: { model: 'gemini/gemini-2.5-pro', api_key: 'os.environ/MYCHAT_UPSTREAM_GEMINI_API_KEY' } });
    assert.strictEqual(cfg.general_settings.master_key, 'os.environ/LITELLM_MASTER_KEY');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-'));
    const bin = path.join(dir, 'litellm');
    fs.writeFileSync(bin, '');
    let models = [{ id: 'g', upstream: 'gemini/g', upstreamKey: 'gemini-api-key' }];
    const registry = { gatewayModels: () => models };
    const spawned = [];
    const { EventEmitter } = require('events');
    const spawn = (b, args, opts) => { const p = new EventEmitter(); p.kill = () => { p.killed = true; }; spawned.push({ b, args, env: opts.env, p }); return p; };
    const gm = new GatewayManager({ registry, getKey: (k) => (k === 'gemini-api-key' ? 'SECRET' : null), dataDir: dir, bin, log: { info() {}, warn() {} }, spawn, fetch: async () => ({ ok: true }), proxyEnv: () => ({ https_proxy: 'http://p:1' }), killStale: () => {} });
    const info = await gm.ensure();
    assert.strictEqual(info.baseUrl, 'http://127.0.0.1:4000');
    assert.match(info.masterKey, /^sk-mychat-[0-9a-f]{48}$/);
    assert.strictEqual(spawned.length, 1);
    assert.strictEqual(spawned[0].env.MYCHAT_UPSTREAM_GEMINI_API_KEY, 'SECRET');
    assert.strictEqual(spawned[0].env.LITELLM_MASTER_KEY, info.masterKey);
    assert.strictEqual(spawned[0].env.https_proxy, 'http://p:1');
    assert.ok(!spawned[0].args.join(' ').includes('SECRET'), 'key 不在命令行');
    assert.ok(spawned[0].args.includes('127.0.0.1'));
    const yaml = fs.readFileSync(path.join(dir, 'gateway', 'litellm.yaml'), 'utf8');
    assert.ok(!yaml.includes('SECRET') && !yaml.includes(info.masterKey), '配置文件里没有 key');
    assert.strictEqual(fs.statSync(path.join(dir, 'gateway', 'litellm.yaml')).mode & 0o777, 0o600);
    await gm.ensure();
    assert.strictEqual(spawned.length, 1, '模型表没变不重启');
    models = [...models, { id: 'gpt', upstream: 'openai/gpt' }];
    const info2 = await gm.ensure();
    assert.strictEqual(spawned.length, 2);
    assert.ok(spawned[0].p.killed);
    assert.strictEqual(info2.masterKey, info.masterKey, '网关重启后主密钥不变，已在运行的会话不受影响');
    models = [];
    assert.strictEqual(await gm.ensure(), null);
    assert.ok(spawned[1].p.killed);
    // 没有安装
    const gm2 = new GatewayManager({ registry: { gatewayModels: () => [{ id: 'x', upstream: 'y' }] }, getKey: () => null, dataDir: dir, bin: path.join(dir, 'nope'), log: { info() {}, warn() {} }, spawn, fetch: async () => ({ ok: true }) });
    await assert.rejects(gm2.ensure(), (e) => e.code === 'gateway_unavailable');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  console.log(results.join('\n'));
  console.log(`\n通过: ${passed}, 失败: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

run();
