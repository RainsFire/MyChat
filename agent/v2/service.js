/**
 * 开机自启（launchd LaunchAgent）
 *
 *   node agent/v2/main.js install-service     写入 ~/Library/LaunchAgents/<label>.plist 并加载
 *   node agent/v2/main.js uninstall-service   卸载并删除
 *
 * - plist 里**不放任何密码**：relay 密码和 API key 都在钥匙串里（set-relay-password / set-api-key），
 *   守护进程启动时自己读取。plist 权限 0600。
 * - 生产环境 label 为 com.mychat.agent.v2，SIT 为 com.mychat.agent.v2.sit，与 v1 的 com.mychat.agent 区分。
 * - v1 Agent 还在运行时拒绝安装（同一账号两个桌面端会互相顶掉），除非加 --force。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const RELAY_PASSWORD = 'relay-password';
const API_KEY_NAME = 'anthropic-api-key';

/** 写进 plist 的环境变量（白名单，密码类一律不写） */
const PASS_THROUGH = ['MYCHAT_RELAY_URL', 'MYCHAT_USER', 'MYCHAT_API_BASE_URL', 'MYCHAT_MODEL', 'MYCHAT_EXTRA_DENY', 'MYCHAT_FAKE_SDK', 'MYCHAT_DATA_DIR', 'MYCHAT_KEYSTORE'];

function labelFor(env) {
  return env === 'production' ? 'com.mychat.agent.v2' : `com.mychat.agent.v2.${env}`;
}

function v1LabelFor(env) {
  return env === 'production' ? 'com.mychat.agent' : `com.mychat.agent.${env}`;
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function xml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * @param {{label: string, node: string, script: string, workDir: string, logDir: string, env: Record<string,string>}} o
 */
function plistXml(o) {
  const envXml = Object.entries(o.env)
    .map(([k, v]) => `    <key>${xml(k)}</key>\n    <string>${xml(v)}</string>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- 由 \`node agent/v2/main.js install-service\` 生成。不含密码：relay 密码和 API key 在钥匙串里。 -->
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xml(o.label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(o.node)}</string>
    <string>${xml(o.script)}</string>
    <string>run</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${xml(o.workDir)}</string>
  <key>EnvironmentVariables</key>
  <dict>
${envXml}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${xml(path.join(o.logDir, 'agent.log'))}</string>
  <key>StandardErrorPath</key>
  <string>${xml(path.join(o.logDir, 'agent-error.log'))}</string>
</dict>
</plist>
`;
}

/**
 * node 的稳定路径：Homebrew 的 process.execPath 是 Cellar 里带版本号的目录，`brew upgrade node` 后就失效；
 * 优先用指向同一个文件的 /opt/homebrew/bin/node 或 /usr/local/bin/node。
 */
function stableNode(execPath = process.execPath) {
  let real;
  try {
    real = fs.realpathSync(execPath);
  } catch (e) {
    return execPath;
  }
  for (const c of ['/opt/homebrew/bin/node', '/usr/local/bin/node']) {
    try {
      if (fs.realpathSync(c) === real) return c;
    } catch (e) {
      // 不存在
    }
  }
  return execPath;
}

/** 生成 plist 所需的全部参数（纯函数，测试用） */
function buildSpec(cfg, { env = process.env, node = stableNode(), home = os.homedir() } = {}) {
  const label = labelFor(cfg.env);
  const vars = { MYCHAT_ENV: cfg.env, PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin' };
  for (const k of PASS_THROUGH) if (env[k]) vars[k] = env[k];
  return {
    label,
    plistPath: path.join(home, 'Library', 'LaunchAgents', `${label}.plist`),
    node,
    script: path.join(__dirname, 'main.js'),
    workDir: path.dirname(__dirname),
    logDir: path.join(cfg.dataDir, 'logs'),
    env: vars,
  };
}

/** 默认的 launchctl 调用；测试时替换 */
const launchctl = {
  uid: () => process.getuid(),
  loaded(label) {
    try {
      execFileSync('launchctl', ['print', `gui/${this.uid()}/${label}`], { stdio: 'ignore' });
      return true;
    } catch (e) {
      return false;
    }
  },
  bootstrap(plistPath) {
    execFileSync('launchctl', ['bootstrap', `gui/${this.uid()}`, plistPath], { stdio: ['ignore', 'ignore', 'pipe'] });
  },
  /** bootstrap 之后 launchd 可能把 RunAtLoad 推迟（"pended nondemand spawn"），立即启动一次 */
  kickstart(label) {
    execFileSync('launchctl', ['kickstart', `gui/${this.uid()}/${label}`], { stdio: 'ignore' });
  },
  bootout(label) {
    try {
      execFileSync('launchctl', ['bootout', `gui/${this.uid()}/${label}`], { stdio: 'ignore' });
    } catch (e) {
      // 没加载
    }
  },
};

/**
 * @param {object} cfg main.js 的 config()
 * @param {{force?: boolean, load?: boolean, lc?: typeof launchctl, env?: object, node?: string, home?: string, fake?: boolean}} [opts]
 * @returns {{label: string, plistPath: string}}
 */
function install(cfg, opts = {}) {
  const lc = opts.lc || launchctl;
  const env = opts.env || process.env;
  if (env.MYCHAT_PASS) {
    throw new Error('检测到 MYCHAT_PASS 环境变量。开机自启不使用它：请先运行 set-relay-password 把密码存进钥匙串，再取消这个变量后重试');
  }
  for (const k of ['MYCHAT_RELAY_URL', 'MYCHAT_USER']) {
    if (!env[k]) throw new Error(`没有设置 ${k}：开机自启会把它写进配置，例如 MYCHAT_RELAY_URL=ws://服务器:9090 MYCHAT_USER=账号 node agent/v2/main.js install-service`);
  }
  if (!cfg.keystore.get(RELAY_PASSWORD)) throw new Error('钥匙串里没有 relay 密码：先运行 `node agent/v2/main.js set-relay-password`');
  const fake = opts.fake ?? env.MYCHAT_FAKE_SDK === '1';
  if (!fake && !cfg.keystore.get(API_KEY_NAME)) throw new Error('钥匙串里没有 API key：先运行 `node agent/v2/main.js set-api-key`');
  if (!opts.force && lc.loaded(v1LabelFor(cfg.env))) {
    throw new Error(`v1 Agent（${v1LabelFor(cfg.env)}）正在运行。同一账号两个桌面端会互相顶掉连接。\n请先停掉 v1（见迁移说明），或加 --force 强制安装`);
  }

  const spec = buildSpec(cfg, opts);
  fs.mkdirSync(spec.logDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.dirname(spec.plistPath), { recursive: true });
  const tmp = `${spec.plistPath}.tmp`;
  fs.writeFileSync(tmp, plistXml(spec), { mode: 0o600 });
  fs.renameSync(tmp, spec.plistPath);
  if (opts.load !== false) {
    lc.bootout(spec.label); // 已加载就先卸载，让新配置生效
    // bootout 是异步的：没卸载完就 bootstrap 会报 "5: Input/output error"
    for (let i = 0; i < 50 && lc.loaded(spec.label); i++) sleepMs(200);
    try {
      lc.bootstrap(spec.plistPath);
    } catch (e) {
      sleepMs(1000);
      lc.bootstrap(spec.plistPath);
    }
    lc.kickstart(spec.label);
  }
  return { label: spec.label, plistPath: spec.plistPath, logDir: spec.logDir };
}

function uninstall(cfg, opts = {}) {
  const lc = opts.lc || launchctl;
  const spec = buildSpec(cfg, opts);
  lc.bootout(spec.label);
  const existed = fs.existsSync(spec.plistPath);
  if (existed) fs.unlinkSync(spec.plistPath);
  return { label: spec.label, plistPath: spec.plistPath, existed };
}

module.exports = { stableNode, install, uninstall, buildSpec, plistXml, labelFor, v1LabelFor, RELAY_PASSWORD, PASS_THROUGH };
