/**
 * 假 SDK 自身的测试：确认它如实模拟了 9.1 列出的真实语义。
 * 假 SDK 测的不对，上层测试就全都测错了，所以单独测。
 */

const assert = require('assert');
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

/** 一直保持打开的输入流 */
function inputStream() {
  const items = [];
  const waiters = [];
  return {
    push(text, uuid) {
      const m = { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: '', uuid };
      const w = waiters.shift();
      if (w) w({ value: m, done: false });
      else items.push(m);
    },
    [Symbol.asyncIterator]() {
      return { next: () => (items.length ? Promise.resolve({ value: items.shift(), done: false }) : new Promise((r) => waiters.push(r))) };
    },
  };
}

/** 读到下一条 result 为止 */
async function untilResult(q) {
  const msgs = [];
  for (;;) {
    const { value, done } = await q.next();
    if (done) throw new Error('stream ended');
    msgs.push(value);
    if (value.type === 'result') return msgs;
  }
}

async function run() {
  console.log('\n=== 假 SDK 语义测试 ===\n');

  await test('initializationResult 完成；accountInfo.apiKeySource 可配置', async () => {
    const sdk = createFakeSdk({ apiKeySource: 'oauth' });
    const q = sdk.query({ prompt: inputStream(), options: {} });
    await q.initializationResult();
    assert.strictEqual((await q.accountInfo()).apiKeySource, 'oauth');
    assert.strictEqual((await q.supportedModels())[0].value, 'claude-opus-5-5');
  });

  await test('system/init 只在每轮开始时出现（启动时没有）', async () => {
    const sdk = createFakeSdk();
    const input = inputStream();
    const q = sdk.query({ prompt: input, options: {} });
    await q.initializationResult();
    input.push('a');
    const m1 = await untilResult(q);
    input.push('b');
    const m2 = await untilResult(q);
    assert.strictEqual(m1[0].subtype, 'init');
    assert.strictEqual(m2[0].subtype, 'init');
    assert.strictEqual(m1.filter((m) => m.subtype === 'init').length, 1);
  });

  await test('total_cost_usd 是累计值；resume 后第一条结果包含以前的花费', async () => {
    const sdk = createFakeSdk({ scripts: { c: [{ text: 'x' }, { cost: 0.5 }] }, defaultScript: 'c' });
    const input = inputStream();
    const q = sdk.query({ prompt: input, options: {} });
    input.push('1');
    const r1 = (await untilResult(q)).pop();
    input.push('2');
    const r2 = (await untilResult(q)).pop();
    assert.strictEqual(r1.total_cost_usd, 0.5);
    assert.strictEqual(r2.total_cost_usd, 1.0);
    q.close();
    const input2 = inputStream();
    const q2 = sdk.query({ prompt: input2, options: { resume: r1.session_id } });
    input2.push('3');
    const r3 = (await untilResult(q2)).pop();
    assert.strictEqual(r3.total_cost_usd, 1.5);
    assert.strictEqual(r3.session_id, r1.session_id);
  });

  await test('stream_event 的 index 在每次 API 消息内从 0 开始（工具调用后重置）', async () => {
    const sdk = createFakeSdk({ scripts: { t: [{ text: 'a' }, { tool: 'Read', input: {} }, { text: 'b' }, { think: 'hm' }, { text: 'c' }] }, defaultScript: 't' });
    const input = inputStream();
    const q = sdk.query({ prompt: input, options: {} });
    input.push('go');
    const msgs = await untilResult(q);
    const starts = msgs.filter((m) => m.type === 'stream_event' && m.event.type === 'content_block_start').map((m) => [m.event.content_block.type, m.event.index]);
    assert.deepStrictEqual(starts, [['text', 0], ['tool_use', 1], ['text', 0], ['thinking', 1], ['text', 2]]);
    assert.ok(msgs.some((m) => m.type === 'stream_event' && m.event.delta?.type === 'thinking_delta'));
  });

  await test('interrupt：本轮以 error_during_execution 结束，会话保留，可以继续下一轮', async () => {
    const sdk = createFakeSdk({ scripts: { g: [{ text: 'a' }, { gate: 'hold' }, { text: 'never' }] }, defaultScript: 'g' });
    const input = inputStream();
    const q = sdk.query({ prompt: input, options: {} });
    input.push('1');
    const first = await q.next();
    assert.strictEqual(first.value.subtype, 'init');
    setTimeout(() => q.interrupt(), 10);
    const r = (await untilResult(q)).pop();
    assert.strictEqual(r.subtype, 'error_during_execution');
    sdk.addScript('ok', [{ text: 'fine' }]);
    input.push('/script ok');
    await untilResult(q);
    input.push('2');
    assert.strictEqual((await untilResult(q)).pop().subtype, 'success');
  });

  await test('canUseTool：需要审批的工具会调用；signal 在中断时触发', async () => {
    let seen;
    const sdk = createFakeSdk({ scripts: { b: [{ tool: 'Bash', input: { command: 'ls' } }] }, defaultScript: 'b' });
    const input = inputStream();
    const q = sdk.query({
      prompt: input,
      options: {
        canUseTool: (name, inp, { signal, suggestions }) => new Promise((resolve) => {
          seen = { name, inp, suggestions };
          signal.addEventListener('abort', () => { seen.aborted = true; resolve({ behavior: 'deny', message: 'aborted' }); });
        }),
      },
    });
    input.push('1');
    await q.next();
    setTimeout(() => q.interrupt(), 20);
    const r = (await untilResult(q)).pop();
    assert.strictEqual(seen.name, 'Bash');
    assert.strictEqual(seen.suggestions[0].destination, 'localSettings');
    assert.ok(seen.aborted);
    assert.strictEqual(r.subtype, 'error_during_execution');
  });

  await test('权限模式：bypass 不调用 canUseTool；acceptEdits 放行编辑；需要 allowDangerouslySkipPermissions', async () => {
    let calls = 0;
    const sdk = createFakeSdk({ scripts: { e: [{ tool: 'Edit', input: {} }, { tool: 'Bash', input: {} }] }, defaultScript: 'e' });
    const input = inputStream();
    const q = sdk.query({ prompt: input, options: { permissionMode: 'acceptEdits', canUseTool: async () => { calls++; return { behavior: 'allow', updatedInput: {} }; } } });
    input.push('1');
    await untilResult(q);
    assert.strictEqual(calls, 1, 'acceptEdits：只有 Bash 需要审批');
    await assert.rejects(() => q.setPermissionMode('bypassPermissions'));
    const q2 = sdk.query({ prompt: (() => { const s = inputStream(); s.push('1'); return s; })(), options: { permissionMode: 'bypassPermissions', allowDangerouslySkipPermissions: true, canUseTool: async () => { calls++; return { behavior: 'allow', updatedInput: {} }; } } });
    await untilResult(q2);
    assert.strictEqual(calls, 1);
  });

  await test('maxBudgetUsd：超出时 error_max_budget_usd', async () => {
    const sdk = createFakeSdk({ scripts: { c: [{ text: 'x' }, { cost: 0.3 }] }, defaultScript: 'c' });
    const input = inputStream();
    const q = sdk.query({ prompt: input, options: { maxBudgetUsd: 0.5 } });
    input.push('1');
    assert.strictEqual((await untilResult(q)).pop().subtype, 'success');
    input.push('2');
    assert.strictEqual((await untilResult(q)).pop().subtype, 'error_max_budget_usd');
  });

  await test('错误注入：启动失败、运行中崩溃、空闲时进程退出、全 0 结果', async () => {
    const bad = createFakeSdk({ failInit: true });
    const qb = bad.query({ prompt: inputStream(), options: {} });
    await assert.rejects(() => qb.initializationResult());

    const sdk = createFakeSdk({ scripts: { x: [{ text: 'a' }, { crash: 'boom' }], z: [{ zeroResult: true }] }, defaultScript: 'x' });
    const input = inputStream();
    const q = sdk.query({ prompt: input, options: {} });
    input.push('1');
    await assert.rejects(() => untilResult(q), /boom/);

    const input2 = inputStream();
    const q2 = sdk.query({ prompt: input2, options: { __script: 'z' } });
    input2.push('1');
    const r = (await untilResult(q2)).pop();
    assert.strictEqual(r.total_cost_usd, 0);
    const pending = q2.next();
    q2._kill();
    await assert.rejects(() => pending, /exited/);
  });

  await test('AskUserQuestion：canUseTool 收到 questions，返回 answers', async () => {
    const qs = [{ question: '用哪个？', header: 'pick', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }];
    const sdk = createFakeSdk({ scripts: { a: [{ ask: qs }] }, defaultScript: 'a' });
    const input = inputStream();
    const q = sdk.query({
      prompt: input,
      options: { permissionMode: 'bypassPermissions', allowDangerouslySkipPermissions: true, canUseTool: async (name, inp) => ({ behavior: 'allow', updatedInput: { ...inp, answers: { '用哪个？': 'B' } } }) },
    });
    input.push('1');
    const msgs = await untilResult(q);
    const tr = msgs.find((m) => m.type === 'user').message.content[0];
    assert.strictEqual(tr.content, JSON.stringify({ '用哪个？': 'B' }));
  });

  await test('result.user_message_uuids 关联到本轮的用户消息 uuid', async () => {
    const sdk = createFakeSdk();
    const input = inputStream();
    const q = sdk.query({ prompt: input, options: {} });
    input.push('hi', 'cid-123');
    const r = (await untilResult(q)).pop();
    assert.deepStrictEqual(r.user_message_uuids, ['cid-123']);
  });

  await test('listSessions / getSessionMessages / renameSession', async () => {
    const sdk = createFakeSdk();
    const input = inputStream();
    const q = sdk.query({ prompt: input, options: { cwd: '/tmp/p' } });
    input.push('hello');
    const r = (await untilResult(q)).pop();
    await sdk.renameSession(r.session_id, '标题');
    const list = await sdk.listSessions({ dir: '/tmp/p' });
    assert.strictEqual(list[0].customTitle, '标题');
    const msgs = await sdk.getSessionMessages(r.session_id, { limit: 10 });
    assert.deepStrictEqual(msgs.map((m) => m.type), ['user', 'assistant']);
  });

  await test('resume 不存在的会话：启动失败', async () => {
    const sdk = createFakeSdk();
    const q = sdk.query({ prompt: inputStream(), options: { resume: 'nope' } });
    await assert.rejects(() => q.initializationResult(), /No conversation/);
  });

  console.log(results.join('\n'));
  console.log(`\n通过: ${passed}, 失败: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

run();
