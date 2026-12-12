/**
 * v2 审批测试（设计文档 3.11 / 4.4 / 11.6，9.3 的 PM / QA 用例，SM-42）
 * 用假 SDK 驱动真实的 canUseTool 调用路径。
 */

const assert = require('assert');
const { openDb } = require('../v2/db');
const { ApprovalBroker, inputHashOf, canonicalJson, TIMEOUT_MS } = require('../v2/approvals');
const { FakeClock } = require('../v2/clock');
const { createFakeSdk } = require('./fake-sdk');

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
    results.push(`  ✗ ${name}: ${e.stack.split('\n').slice(0, 2).join(' | ')}`);
  }
}

const quiet = { info() {}, warn() {}, error() {} };
const tick = () => new Promise((r) => setImmediate(r));

function setup({ db = openDb(':memory:'), clock = new FakeClock() } = {}) {
  const events = [];
  const pending = [];
  const broker = new ApprovalBroker({
    db, clock, log: quiet,
    channel: { emit: (e) => events.push(e) },
    onPendingChange: (sid, n) => pending.push(n),
  });
  const can = broker.canUseToolFor('s1', () => '/Users/me/proj');
  const last = (type) => events.filter((e) => e.type === type).pop();
  return { db, clock, events, pending, broker, can, last };
}

const SUGGESTION = { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test *' }], behavior: 'allow', destination: 'localSettings' };

async function run() {
  console.log('\n=== v2 审批测试 ===\n');

  await test('inputHash 用规范化 JSON（键顺序无关）', async () => {
    assert.strictEqual(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] }), '{"a":[{"c":3,"d":2}],"b":1}');
    assert.strictEqual(inputHashOf({ a: 1, b: 2 }), inputHashOf({ b: 2, a: 1 }));
  });

  await test('PM-01 允许：updatedInput 是 Agent 保存的原始 input；推送内容完整', async () => {
    const t = setup();
    const input = { command: 'ls -la', description: '列目录' };
    const p = t.can('Bash', input, { suggestions: [SUGGESTION] });
    const req = t.last('permission_request');
    assert.deepStrictEqual(req.input, input);
    assert.strictEqual(req.inputHash, inputHashOf(input));
    assert.strictEqual(req.expiresInSec, 1800);
    assert.deepStrictEqual(req.suggestions[0].rules, ['Bash(npm test *)']);
    t.broker.respondPermission({ cid: 'c', reqId: req.reqId, inputHash: req.inputHash, decision: 'allow' });
    assert.deepStrictEqual(await p, { behavior: 'allow', updatedInput: input });
    assert.deepStrictEqual(t.pending, [1, 0]);
  });

  await test('PM-02 / PM-03 拒绝（附说明）：deny.message 包含说明', async () => {
    const t = setup();
    const p = t.can('Bash', { command: 'rm x' }, {});
    const req = t.last('permission_request');
    t.broker.respondPermission({ reqId: req.reqId, inputHash: req.inputHash, decision: 'deny', message: '别删' });
    const r = await p;
    assert.strictEqual(r.behavior, 'deny');
    assert.ok(r.message.includes('别删'));
  });

  await test('PM-04 总是允许：destination 改写为 session；规则存入 SQLite 并按 cwd 下发', async () => {
    const t = setup();
    const p = t.can('Bash', { command: 'npm test a' }, { suggestions: [SUGGESTION] });
    const req = t.last('permission_request');
    t.broker.respondPermission({ reqId: req.reqId, inputHash: req.inputHash, decision: 'allow_always', suggestionIndex: 0 });
    const r = await p;
    assert.strictEqual(r.updatedPermissions[0].destination, 'session');
    assert.deepStrictEqual(t.broker.rulesFor('/Users/me/proj'), ['Bash(npm test *)']);
    assert.deepStrictEqual(t.broker.rulesFor('/other'), []);
  });

  await test('PM-21 只写工具名的"总是允许"：没有二次确认就拒收；确认后保存', async () => {
    const t = setup();
    const broad = { type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'localSettings' };
    const p = t.can('Bash', { command: 'x' }, { suggestions: [broad] });
    const req = t.last('permission_request');
    assert.strictEqual(req.suggestions[0].scoped, false);
    t.broker.respondPermission({ reqId: req.reqId, inputHash: req.inputHash, decision: 'allow_always', suggestionIndex: 0 });
    assert.strictEqual(t.last('error').message, 'broad rule needs confirmation');
    assert.strictEqual(t.broker.pendingCount('s1'), 1);
    t.broker.respondPermission({ reqId: req.reqId, inputHash: req.inputHash, decision: 'allow_always', suggestionIndex: 0, confirmBroad: true });
    assert.strictEqual((await p).behavior, 'allow');
    assert.deepStrictEqual(t.broker.rulesFor('/Users/me/proj'), ['Bash']);
  });

  await test('PM-06 30 分钟不响应：deny + request_cancelled{timeout}', async () => {
    const t = setup();
    const p = t.can('Bash', { command: 'x' }, {});
    t.clock.advance(TIMEOUT_MS);
    const r = await p;
    assert.strictEqual(r.behavior, 'deny');
    assert.ok(r.message.includes('30 分钟'));
    assert.strictEqual(t.last('request_cancelled').reason, 'timeout');
  });

  await test('PM-07 / PM-08 / SM-42 终态之后再响应：already_resolved', async () => {
    const t = setup();
    // 允许后再响应
    t.can('Bash', { command: 'a' }, {});
    let req = t.last('permission_request');
    t.broker.respondPermission({ reqId: req.reqId, inputHash: req.inputHash, decision: 'allow' });
    t.broker.respondPermission({ reqId: req.reqId, inputHash: req.inputHash, decision: 'deny', cid: 'c2' });
    assert.deepStrictEqual(t.last('request_cancelled'), { type: 'request_cancelled', reqId: req.reqId, reason: 'already_resolved', cid: 'c2' });
    // 超时后再响应
    t.can('Bash', { command: 'b' }, {});
    req = t.last('permission_request');
    t.clock.advance(TIMEOUT_MS);
    t.broker.respondPermission({ reqId: req.reqId, inputHash: req.inputHash, decision: 'allow' });
    assert.strictEqual(t.last('request_cancelled').reason, 'already_resolved');
    // 中断后再响应
    const ac = new AbortController();
    t.can('Bash', { command: 'c' }, { signal: ac.signal });
    req = t.last('permission_request');
    ac.abort();
    t.broker.respondPermission({ reqId: req.reqId, inputHash: req.inputHash, decision: 'allow' });
    assert.strictEqual(t.last('request_cancelled').reason, 'already_resolved');
  });

  await test('PM-10 中断（signal）：审批取消，request_cancelled{interrupted}', async () => {
    const t = setup();
    const ac = new AbortController();
    const p = t.can('Bash', { command: 'x' }, { signal: ac.signal });
    ac.abort();
    const r = await p;
    assert.strictEqual(r.behavior, 'deny');
    assert.strictEqual(t.last('request_cancelled').reason, 'interrupted');
    assert.strictEqual(t.broker.pendingCount('s1'), 0);
  });

  await test('PM-11 重启 Agent：残留请求 ORPHANED，推送 request_cancelled{agent_restarted}', async () => {
    const db = openDb(':memory:');
    const t1 = setup({ db });
    t1.can('Bash', { command: 'x' }, {});
    const reqId = t1.last('permission_request').reqId;
    const t2 = setup({ db }); // 新进程
    assert.strictEqual(t2.broker.recoverOrphans(), 1);
    assert.deepStrictEqual(t2.last('request_cancelled'), { type: 'request_cancelled', reqId, reason: 'agent_restarted' });
    t2.broker.respondPermission({ reqId, inputHash: 'x', decision: 'allow' });
    assert.strictEqual(t2.last('request_cancelled').reason, 'already_resolved');
  });

  await test('PM-12 / SM-37 同时 2 个审批：分别作答，结果对应正确，pending 1→2→1→0', async () => {
    const t = setup();
    const p1 = t.can('Bash', { command: 'one' }, {});
    const r1 = t.last('permission_request');
    const p2 = t.can('Write', { file_path: '/a', content: 'two' }, {});
    const r2 = t.last('permission_request');
    t.broker.respondPermission({ reqId: r2.reqId, inputHash: r2.inputHash, decision: 'deny' });
    t.broker.respondPermission({ reqId: r1.reqId, inputHash: r1.inputHash, decision: 'allow' });
    assert.strictEqual((await p1).updatedInput.command, 'one');
    assert.strictEqual((await p2).behavior, 'deny');
    assert.deepStrictEqual(t.pending, [1, 2, 1, 0]);
  });

  await test('PM-17 inputHash 不匹配：拒收，请求保持挂起', async () => {
    const t = setup();
    t.can('Bash', { command: 'x' }, {});
    const req = t.last('permission_request');
    t.broker.respondPermission({ reqId: req.reqId, inputHash: inputHashOf({ command: 'y' }), decision: 'allow' });
    assert.strictEqual(t.last('error').message, 'inputHash mismatch');
    assert.strictEqual(t.broker.pendingCount('s1'), 1);
  });

  await test('PM-18 App 传回被修改的 input：忽略，仍然使用原始 input', async () => {
    const t = setup();
    const p = t.can('Bash', { command: 'echo safe' }, {});
    const req = t.last('permission_request');
    t.broker.respondPermission({ reqId: req.reqId, inputHash: req.inputHash, decision: 'allow', input: { command: 'rm -rf ~' }, updatedInput: { command: 'rm -rf ~' } });
    assert.strictEqual((await p).updatedInput.command, 'echo safe');
  });

  await test('PM-20 input 超过 64 KB：只允许拒绝', async () => {
    const t = setup();
    const p = t.can('Write', { file_path: '/a', content: 'x'.repeat(70 * 1024) }, {});
    const req = t.last('permission_request');
    assert.strictEqual(req.denyOnly, true);
    t.broker.respondPermission({ reqId: req.reqId, inputHash: req.inputHash, decision: 'allow' });
    assert.strictEqual(t.last('error').message, 'input too large: deny only');
    t.broker.respondPermission({ reqId: req.reqId, inputHash: req.inputHash, decision: 'deny' });
    assert.strictEqual((await p).behavior, 'deny');
  });

  const QS = [
    { question: '选哪个框架？', header: 'fw', options: [{ label: 'React' }, { label: 'Vue' }], multiSelect: false },
    { question: '要哪些功能？', header: 'feat', options: [{ label: '登录' }, { label: '支付' }], multiSelect: true },
    { question: '项目名？', header: 'name', options: [{ label: 'a' }], multiSelect: false },
  ];

  await test('QA-01~04 提问：单选 / 多选 / 其他文字；3 题都回答才能提交；questions 原样保留', async () => {
    const t = setup();
    const p = t.can('AskUserQuestion', { questions: QS }, {});
    const req = t.last('question_request');
    assert.deepStrictEqual(req.questions, QS);
    t.broker.respondQuestion({ reqId: req.reqId, answers: { '选哪个框架？': 'Vue' } });
    assert.ok(t.last('error').message.startsWith('missing answer'));
    t.broker.respondQuestion({ reqId: req.reqId, answers: { '选哪个框架？': 'Vue', '要哪些功能？': ['登录', '支付'], '项目名？': '我自己起的名字', extra: 'x' } });
    const r = await p;
    assert.deepStrictEqual(r.updatedInput.questions, QS);
    assert.deepStrictEqual(r.updatedInput.answers, { '选哪个框架？': 'Vue', '要哪些功能？': ['登录', '支付'], '项目名？': '我自己起的名字' });
  });

  await test('QA-05 关闭卡片直接输入一句话：使用 response 字段', async () => {
    const t = setup();
    const p = t.can('AskUserQuestion', { questions: QS }, {});
    const req = t.last('question_request');
    t.broker.respondQuestion({ reqId: req.reqId, response: '都不要，先解释一下' });
    const r = await p;
    assert.strictEqual(r.updatedInput.response, '都不要，先解释一下');
    assert.strictEqual(r.updatedInput.answers, undefined);
  });

  await test('MD-07 / QA-07 切到 bypass 自动批准：批准全部权限请求（原始 input），提问仍挂起', async () => {
    const t = setup();
    const p1 = t.can('Bash', { command: 'a' }, {});
    const p2 = t.can('Edit', { file_path: '/x' }, {});
    t.can('AskUserQuestion', { questions: QS }, {});
    assert.deepStrictEqual(t.broker.pendingFor('s1').map((e) => e.kind), ['permission', 'permission', 'question']);
    assert.strictEqual(t.broker.approvePending('s1'), 2);
    assert.strictEqual((await p1).updatedInput.command, 'a');
    assert.strictEqual((await p2).updatedInput.file_path, '/x');
    assert.strictEqual(t.broker.pendingCount('s1'), 1);
  });

  await test('会话关闭：取消该会话全部挂起请求（session_closed），其他会话不受影响', async () => {
    const t = setup();
    const other = t.broker.canUseToolFor('s2', () => '/');
    t.can('Bash', { command: 'a' }, {});
    other('Bash', { command: 'b' }, {});
    t.broker.cancel('s1', 'session_closed');
    assert.strictEqual(t.last('request_cancelled').reason, 'session_closed');
    assert.strictEqual(t.broker.pendingCount('s1'), 0);
    assert.strictEqual(t.broker.pendingCount('s2'), 1);
  });

  await test('与假 SDK 联动：Bash 审批允许后，tool_result 正常；拒绝后 is_error', async () => {
    const t = setup();
    const sdk = createFakeSdk({ scripts: { b: [{ tool: 'Bash', input: { command: 'ls' }, result: 'a.txt' }, { tool: 'Bash', input: { command: 'rm a.txt' } }] }, defaultScript: 'b' });
    const items = [];
    const waiters = [];
    const prompt = { [Symbol.asyncIterator]: () => ({ next: () => (items.length ? Promise.resolve({ value: items.shift(), done: false }) : new Promise((r) => waiters.push(r))) }) };
    const q = sdk.query({ prompt, options: { canUseTool: t.can } });
    const msg = { type: 'user', message: { role: 'user', content: 'go' } };
    (waiters.shift() || ((v) => items.push(v.value)))({ value: msg, done: false });
    const out = [];
    const reader = (async () => { for await (const m of q) { out.push(m); if (m.type === 'result') break; } })();
    for (const decision of ['allow', 'deny']) {
      while (!t.events.some((e) => e.type === 'permission_request' && !e._seen)) await tick();
      const req = t.events.find((e) => e.type === 'permission_request' && !e._seen);
      req._seen = true;
      t.broker.respondPermission({ reqId: req.reqId, inputHash: req.inputHash, decision });
    }
    await reader;
    const results2 = out.filter((m) => m.type === 'user').map((m) => m.message.content[0]);
    assert.strictEqual(results2[0].content, 'a.txt');
    assert.strictEqual(results2[0].is_error, false);
    assert.strictEqual(results2[1].is_error, true);
  });

  await test('未知 reqId / 错误类型：invalid_request', async () => {
    const t = setup();
    t.broker.respondPermission({ reqId: 'nope', inputHash: 'x', decision: 'allow', cid: 'c' });
    assert.strictEqual(t.last('error').code, 'invalid_request');
    t.can('AskUserQuestion', { questions: QS }, {});
    const q = t.last('question_request');
    t.broker.respondPermission({ reqId: q.reqId, inputHash: 'x', decision: 'allow' });
    assert.strictEqual(t.last('error').message, 'unknown reqId');
  });

  await test('复合命令的多条建议合并成一个「总是允许」：点一次全部保存；setMode / addDirectories 不提供；重复规则去重', async () => {
    const t = setup();
    const sugs = [
      { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'nslookup www.swift.org' }], behavior: 'allow', destination: 'localSettings' },
      { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'curl -sS a' }, { toolName: 'Bash', ruleContent: 'env' }], behavior: 'allow', destination: 'localSettings' },
      { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'env' }], behavior: 'allow', destination: 'localSettings' },
      { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
      { type: 'addDirectories', directories: ['/tmp'], destination: 'session' },
    ];
    const p = t.can('Bash', { command: 'nslookup www.swift.org; curl -sS a; env' }, { suggestions: sugs });
    const req = t.last('permission_request');
    assert.strictEqual(req.suggestions.length, 1);
    assert.deepStrictEqual(req.suggestions[0].rules, ['Bash(nslookup www.swift.org)', 'Bash(curl -sS a)', 'Bash(env)']);
    t.broker.respondPermission({ reqId: req.reqId, inputHash: req.inputHash, decision: 'allow_always', suggestionIndex: 0 });
    const r = await p;
    assert.strictEqual(r.behavior, 'allow');
    assert.strictEqual(r.updatedPermissions[0].rules.length, 3);
    assert.deepStrictEqual(t.broker.rulesFor('/Users/me/proj').sort(), ['Bash(curl -sS a)', 'Bash(env)', 'Bash(nslookup www.swift.org)']);
    // 只有 setMode 时不提供「总是允许」
    t.can('Edit', { file_path: '/x' }, { suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] });
    assert.deepStrictEqual(t.last('permission_request').suggestions, []);
  });

  await test('全部放行（isBypass）：权限请求直接批准、不推送；提问照常推送', async () => {
    const t = setup();
    let bypass = true;
    const can = t.broker.canUseToolFor('s1', () => '/p', () => bypass);
    const r = await can('Bash', { command: 'curl x' }, {});
    assert.deepStrictEqual(r, { behavior: 'allow', updatedInput: { command: 'curl x' } });
    assert.strictEqual(t.events.filter((e) => e.type === 'permission_request').length, 0);
    can('AskUserQuestion', { questions: [{ question: 'Q', options: [] }] }, {});
    assert.strictEqual(t.events.filter((e) => e.type === 'question_request').length, 1);
    bypass = false;
    can('Bash', { command: 'curl y' }, {});
    assert.strictEqual(t.events.filter((e) => e.type === 'permission_request').length, 1);
  });

  console.log(results.join('\n'));
  console.log(`\n通过: ${passed}, 失败: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

run();
