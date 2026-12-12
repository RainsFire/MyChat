/**
 * v2 开机自启（launchd）测试：plist 内容、不含密码、各种拒绝安装的情况、卸载。
 * 不真的调用 launchctl（用假实现）；plist 用系统自带的 plutil 校验格式。
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const service = require('../v2/service');
const { FileKeyStore } = require('../v2/keystore');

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

function setup({ password = 'p@ss<&>"word', apiKey = true } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mychat-svc-'));
  const dataDir = path.join(home, '.mychat', 'sit');
  const keystore = new FileKeyStore(path.join(dataDir, 'keys'));
  if (password) keystore.set(service.RELAY_PASSWORD, Buffer.from(password));
  if (apiKey) keystore.set('anthropic-api-key', Buffer.from('sk-ant-test'));
  const calls = [];
  const lc = {
    v1: false,
    loaded(label) { calls.push(['loaded', label]); return label.startsWith('com.mychat.agent.') && !label.includes('v2') ? this.v1 : false; },
    bootstrap(p) { calls.push(['bootstrap', p]); },
    kickstart(l) { calls.push(['kickstart', l]); },
    bootout(l) { calls.push(['bootout', l]); },
  };
  const cfg = { env: 'sit', dataDir, keystore };
  const env = { MYCHAT_RELAY_URL: 'ws://relay.example:9090', MYCHAT_USER: 'u1', MYCHAT_DAY_LIMIT_USD: '3', SECRET_THING: 'x' };
  return { home, cfg, lc, calls, env, opts: { lc, env, home, node: '/opt/homebrew/bin/node' } };
}

async function main() {
  await test('label：生产与 SIT 分开，且不同于 v1', () => {
    assert.strictEqual(service.labelFor('production'), 'com.mychat.agent.v2');
    assert.strictEqual(service.labelFor('sit'), 'com.mychat.agent.v2.sit');
    assert.strictEqual(service.v1LabelFor('production'), 'com.mychat.agent');
    assert.strictEqual(service.v1LabelFor('sit'), 'com.mychat.agent.sit');
  });

  await test('安装：写入 plist（0600）并加载；不含密码，只带白名单环境变量', () => {
    const t = setup();
    const r = service.install(t.cfg, t.opts);
    assert.strictEqual(r.plistPath, path.join(t.home, 'Library/LaunchAgents/com.mychat.agent.v2.sit.plist'));
    const x = fs.readFileSync(r.plistPath, 'utf8');
    assert.strictEqual(fs.statSync(r.plistPath).mode & 0o777, 0o600);
    assert(!x.includes('p@ss'), 'plist 里不能有密码');
    assert(!x.includes('sk-ant'), 'plist 里不能有 API key');
    assert(!x.includes('MYCHAT_PASS'));
    assert(!x.includes('SECRET_THING'), '只写白名单里的环境变量');
    assert(x.includes('<string>ws://relay.example:9090</string>'));
    assert(x.includes('<key>MYCHAT_ENV</key>\n    <string>sit</string>'));
    assert(x.includes('<string>/opt/homebrew/bin/node</string>'));
    assert(x.includes(path.join(__dirname, '..', 'v2', 'main.js')));
    assert(x.includes(`<string>${path.join(t.cfg.dataDir, 'logs', 'agent.log')}</string>`));
    assert(fs.existsSync(path.join(t.cfg.dataDir, 'logs')));
    assert.deepStrictEqual(t.calls.filter((c) => c[0] !== 'loaded'), [['bootout', 'com.mychat.agent.v2.sit'], ['bootstrap', r.plistPath], ['kickstart', 'com.mychat.agent.v2.sit']]);
    if (process.platform === 'darwin') execFileSync('plutil', ['-lint', r.plistPath], { stdio: 'pipe' });
  });

  await test('node 路径：Homebrew 的 Cellar 路径换成稳定的软链接', () => {
    const n = service.stableNode();
    assert(!n.includes('/Cellar/'), n);
    assert.strictEqual(fs.realpathSync(n), fs.realpathSync(process.execPath));
  });

  await test('XML 转义：路径里有特殊字符也是合法 plist', () => {
    const t = setup();
    t.env.MYCHAT_EXTRA_DENY = 'a&b,<c>';
    const r = service.install(t.cfg, t.opts);
    const x = fs.readFileSync(r.plistPath, 'utf8');
    assert(x.includes('a&amp;b,&lt;c&gt;'));
    if (process.platform === 'darwin') execFileSync('plutil', ['-lint', r.plistPath], { stdio: 'pipe' });
  });

  await test('拒绝：没有设置 relay 地址或账号', () => {
    const t = setup();
    delete t.env.MYCHAT_RELAY_URL;
    assert.throws(() => service.install(t.cfg, t.opts), /MYCHAT_RELAY_URL/);
    t.env.MYCHAT_RELAY_URL = 'ws://x';
    delete t.env.MYCHAT_USER;
    assert.throws(() => service.install(t.cfg, t.opts), /MYCHAT_USER/);
  });

  await test('拒绝：钥匙串里没有 relay 密码', () => {
    const t = setup({ password: null });
    assert.throws(() => service.install(t.cfg, t.opts), /set-relay-password/);
    assert(!fs.existsSync(path.join(t.home, 'Library')));
  });

  await test('拒绝：设置了 MYCHAT_PASS（避免以为密码会被带进去）', () => {
    const t = setup();
    t.env.MYCHAT_PASS = 'x';
    assert.throws(() => service.install(t.cfg, t.opts), /MYCHAT_PASS/);
  });

  await test('拒绝：没有 API key（假 SDK 模式除外）', () => {
    const t = setup({ apiKey: false });
    assert.throws(() => service.install(t.cfg, t.opts), /set-api-key/);
    t.env.MYCHAT_FAKE_SDK = '1';
    const r = service.install(t.cfg, t.opts);
    assert(fs.readFileSync(r.plistPath, 'utf8').includes('<key>MYCHAT_FAKE_SDK</key>'));
  });

  await test('拒绝：v1 Agent 正在运行；--force 可以强制安装', () => {
    const t = setup();
    t.lc.v1 = true;
    assert.throws(() => service.install(t.cfg, t.opts), /v1 Agent（com\.mychat\.agent\.sit）正在运行/);
    service.install(t.cfg, { ...t.opts, force: true });
  });

  await test('重装：等旧服务卸载完再加载；bootstrap 失败重试一次', () => {
    const t = setup();
    let loadedChecks = 0;
    let fails = 1;
    t.lc.loaded = (label) => (label.includes('v2') ? ++loadedChecks < 3 : false); // 前两次还在
    t.lc.bootstrap = (p) => { t.calls.push(['bootstrap', p]); if (fails-- > 0) throw new Error('5: Input/output error'); };
    service.install(t.cfg, t.opts);
    assert.strictEqual(loadedChecks, 3);
    assert.strictEqual(t.calls.filter((c) => c[0] === 'bootstrap').length, 2);
    assert(t.calls.some((c) => c[0] === 'kickstart'));
  });

  await test('只写文件不加载（load: false）', () => {
    const t = setup();
    service.install(t.cfg, { ...t.opts, load: false });
    assert(!t.calls.some((c) => c[0] === 'bootstrap'));
  });

  await test('卸载：停掉并删除 plist；再卸载一次也不报错', () => {
    const t = setup();
    const r = service.install(t.cfg, t.opts);
    const u = service.uninstall(t.cfg, t.opts);
    assert(u.existed);
    assert(!fs.existsSync(r.plistPath));
    assert(t.calls.some((c) => c[0] === 'bootout' && c[1] === 'com.mychat.agent.v2.sit'));
    assert.strictEqual(service.uninstall(t.cfg, t.opts).existed, false);
  });

  console.log(results.join('\n'));
  console.log(`\nservice: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main();
