/**
 * 跨语言集成测试用的测试环境：真实 relay（子进程）+ v2 Agent 守护进程（假 SDK）
 *
 * App 的 Kotlin 测试（V2ConnectionIntegrationTest）启动本脚本，通过 stdin/stdout 一行一个 JSON 交互：
 *   启动后输出 {"event":"ready","url","username","password"}
 *   输入 {"cmd":"pair","answer":true}            → 输出 {"event":"qr","qr":{...}}，之后 {"event":"paired","state":"PAIRED"}
 *   输入 {"cmd":"emit","msg":{...}}              → Agent 向当前手机发一条持久事件（带 seq）
 *   输入 {"cmd":"kick"}                          → Agent 断开 relay 后重连（模拟 Mac 网络抖动）
 *   stdin 关闭 → 退出并清理临时目录
 * 不调用任何 Claude API（9.1）。
 */

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const WebSocket = require('../../agent/node_modules/ws');
const bcrypt = require('bcrypt');

const { AgentDaemon } = require('../../agent/v2/daemon');
const { FileKeyStore } = require('../../agent/v2/keystore');
const { controlRequest } = require('../../agent/v2/control');
const { attachBusiness } = require('../../agent/v2/business');
const { createFakeSdk } = require('../../agent/test/fake-sdk');

const PORT = Number(process.env.HARNESS_PORT || 19093);
const URL = `ws://127.0.0.1:${PORT}`;
const USER = 'kt';
const PASS = 'kt-pass';

const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const debug = process.env.HARNESS_DEBUG ? (...a) => process.stderr.write(`${a.join(' ')}\n`) : () => {};

async function main() {
  if (process.env.ANTHROPIC_API_KEY) {
    process.stderr.write('测试环境不允许设置 ANTHROPIC_API_KEY\n');
    process.exit(1);
  }
  const hash = await bcrypt.hash(PASS, 4);
  const relay = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, MYCHAT_PORT: String(PORT), MYCHAT_USER: USER, MYCHAT_PASS_HASH: hash },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((res, rej) => {
    let buf = '';
    relay.stdout.on('data', (d) => {
      buf += d;
      debug('[relay]', String(d).trim());
      if (buf.includes('中继服务器启动')) res();
    });
    relay.on('exit', (c) => rej(new Error(`relay exited ${c}`)));
  });

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mychat-kt-'));
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mychat-kt-home-')));
  fs.mkdirSync(path.join(home, 'proj'));
  // 带设置文件的项目：会话启动前要求确认（3.10）
  fs.mkdirSync(path.join(home, 'proj-settings', '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, 'proj-settings', '.claude', 'settings.json'), JSON.stringify({
    permissions: { allow: ['Bash(npm test *)'] },
    hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo hook' }] }] },
  }));
  const sockPath = path.join(dataDir, 'agent.sock');
  const log = { info: (...a) => debug('[agent]', ...a), warn: (...a) => debug('[agent!]', ...a), error: (...a) => debug('[agent✗]', ...a) };
  const daemon = new AgentDaemon({
    dataDir, sockPath, keystore: new FileKeyStore(path.join(dataDir, 'keys')), relayUrl: URL, username: USER, password: PASS,
    createSocket: (u) => new WebSocket(u), log,
    setup: (d) => attachBusiness(d, { sdk: createFakeSdk({
      scripts: {
        // 发 "/script perm" 切换：需要审批的工具调用
        perm: [{ text: '我先列一下目录。' }, { tool: 'Bash', input: { command: 'ls' }, result: 'README.md' }, { text: '有一个 README.md。' }, { cost: 0.02 }],
      },
    }), getApiKey: () => null, home, filesDir: path.join(home, '.mychat-files') }),
  });
  await daemon.start();
  while (daemon.relay.state !== 'RELAY_UP') await new Promise((r) => setTimeout(r, 20));

  const cleanup = () => {
    try { daemon.stop?.(); } catch (e) { /* ignore */ }
    relay.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
    process.exit(0);
  };
  out({ event: 'ready', url: URL, username: USER, password: PASS, home });

  const rl = readline.createInterface({ input: process.stdin });
  rl.on('close', cleanup);
  rl.on('line', (line) => {
    let cmd;
    try {
      cmd = JSON.parse(line);
    } catch (e) {
      return;
    }
    if (cmd.cmd === 'pair') {
      controlRequest(sockPath, { cmd: 'pair' }, (ev, reply) => {
        if (ev.event === 'code') out({ event: 'qr', qr: ev.qr });
        if (ev.event === 'confirm') reply({ answer: cmd.answer !== false });
        if (ev.event === 'done') out({ event: 'paired', state: ev.state });
      }).catch((e) => out({ event: 'error', message: e.message }));
    } else if (cmd.cmd === 'emit') {
      daemon.channel.emit(cmd.msg);
      out({ event: 'emitted', headSeq: daemon.channel.headSeq });
    } else if (cmd.cmd === 'kick') {
      daemon.relay.ws?.terminate?.();
      out({ event: 'kicked' });
    }
  });
}

main().catch((e) => {
  process.stderr.write(`${e.stack}\n`);
  process.exit(1);
});
