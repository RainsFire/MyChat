/**
 * 把业务层（SDK、审批、费用、会话）装到守护进程上。main.js 和端到端测试共用这一份组装逻辑。
 */

const path = require('path');
const os = require('os');
const { ApprovalBroker } = require('./approvals');
const { SessionManager } = require('./sessions');
const { PathGuard } = require('./pathguard');
const { SettingsTrust } = require('./settings-trust');
const { UpdateServer } = require('./update');
const { ProviderRegistry } = require('./providers');
const { GatewayManager } = require('./gateway');

/**
 * @param {import('./daemon').AgentDaemon} daemon
 * @param {object} opts
 * @param {object} opts.sdk loadSdk() 的结果
 * @param {() => string|null} opts.getApiKey
 * @param {string} [opts.filesDir]
 * @param {string} [opts.home]
 * @param {string[]} [opts.extraDeny] 自定义拒绝项（SEC-14）
 * @param {string} [opts.baseUrl] 第三方兼容接口
 * @param {string} [opts.defaultModel]
 * @param {(keyName: string) => string|null} [opts.getKey] 按名字从钥匙串取 key（多模型接口，4.10）；假 SDK 模式返回 null
 * @param {number} [opts.gatewayPort] 本机模型网关端口
 */
function attachBusiness(daemon, opts) {
  const { db, channel, clock, log } = daemon;
  const pathGuard = new PathGuard({ home: opts.home, extraDeny: opts.extraDeny || [], log });
  let sessions;
  const broker = new ApprovalBroker({
    db, channel, clock, log,
    onPendingChange: (sid, n) => sessions && sessions.onPendingChange(sid, n),
  });
  const settings = new SettingsTrust({ db, channel, home: opts.home, clock, log });
  const dataDir = daemon.opts.dataDir;
  const registry = new ProviderRegistry({
    file: dataDir ? path.join(dataDir, 'providers.json') : null,
    fallback: { baseUrl: opts.baseUrl || null, model: opts.defaultModel || null, keyName: 'anthropic-api-key' },
    log,
  });
  const gateway = dataDir && opts.getKey ? new GatewayManager({ registry, getKey: opts.getKey, dataDir, port: opts.gatewayPort, log }) : null;
  if (gateway) {
    const stop = daemon.stop.bind(daemon);
    daemon.stop = () => { gateway.stop(); stop(); };
  }
  sessions = new SessionManager({
    registry, gateway,
    getKey: opts.getKey,
    db, channel, broker, clock, log,
    sdk: opts.sdk,
    getApiKey: opts.getApiKey,
    baseUrl: opts.baseUrl,
    defaultModel: opts.defaultModel,
    filesDir: opts.filesDir || path.join(os.homedir(), '.mychat-files'),
    mcpConfigFile: daemon.opts.dataDir ? path.join(daemon.opts.dataDir, 'mcp.json') : null,
    home: opts.home,
    pathGuard,
    settings,
  });
  settings.onResolved = (sid) => sessions.settingsResolved(sid);
  daemon.registerHandler('settings_decision', (msg) => settings.decide(msg));

  for (const [type, fn] of Object.entries(sessions.handlers())) daemon.registerHandler(type, fn);
  daemon.registerHandler('settings_info', (msg) => {
    const rows = db.prepare('SELECT cwd, rule FROM allow_rules ORDER BY cwd, created_at').all();
    channel.emit({
      type: 'settings_info_result',
      cid: msg.cid,
      effectiveAllow: rows,
      denyList: pathGuard.denyRoots(),
      alert: daemon.alert, // 连续握手失败告警（11.2），只附带一次
    });
    daemon.alert = null;
  });
  daemon.registerHandler('dir_list', (msg) => {
    try {
      const r = pathGuard.listDir(typeof msg.path === 'string' && msg.path ? msg.path : '~');
      channel.emit({ type: 'dir_list_result', cid: msg.cid, path: r.path, entries: r.entries });
    } catch (e) {
      channel.emit({ type: 'error', code: e.code || 'internal', message: e.message, cid: msg.cid, sid: null });
    }
  });
  daemon.registerHandler('dir_create', (msg) => {
    try {
      const p = pathGuard.makeDir(msg.path, msg.name);
      log.info(`[DIR] 新建文件夹 ${p}`);
      channel.emit({ type: 'dir_create_result', cid: msg.cid, path: p });
    } catch (e) {
      channel.emit({ type: 'error', code: e.code || 'internal', message: e.message, cid: msg.cid, sid: null });
    }
  });
  // 应用内更新（APK 放在 <dataDir>/update）
  const update = new UpdateServer({ dataDir: daemon.opts.dataDir, channel, log });
  for (const [type, fn] of Object.entries(update.handlers())) daemon.registerHandler(type, fn);

  // 解除配对：取消所有挂起审批（3.12）
  daemon.onUnpair(() => broker.cancel(null, 'session_closed'));

  broker.recoverOrphans();
  sessions.recover();
  daemon.business = { broker, sessions, pathGuard, settings, update };
  return daemon.business;
}

module.exports = { attachBusiness };
