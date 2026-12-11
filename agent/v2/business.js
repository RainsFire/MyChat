/**
 * 把业务层（SDK、审批、费用、会话）装到守护进程上。main.js 和端到端测试共用这一份组装逻辑。
 */

const path = require('path');
const os = require('os');
const { ApprovalBroker } = require('./approvals');
const { CostGuard } = require('./cost');
const { SessionManager } = require('./sessions');

/**
 * @param {import('./daemon').AgentDaemon} daemon
 * @param {object} opts
 * @param {object} opts.sdk loadSdk() 的结果
 * @param {() => string|null} opts.getApiKey
 * @param {number} [opts.dayLimitUsd]
 * @param {string} [opts.filesDir]
 * @param {string} [opts.home]
 * @param {object} [opts.pathGuard]
 * @param {object} [opts.settings]
 */
function attachBusiness(daemon, opts) {
  const { db, channel, clock, log } = daemon;
  let sessions;
  const broker = new ApprovalBroker({
    db, channel, clock, log,
    onPendingChange: (sid, n) => sessions && sessions.onPendingChange(sid, n),
  });
  const cost = new CostGuard({ db, clock, limitUsd: opts.dayLimitUsd });
  sessions = new SessionManager({
    db, channel, broker, cost, clock, log,
    sdk: opts.sdk,
    getApiKey: opts.getApiKey,
    filesDir: opts.filesDir || path.join(os.homedir(), '.mychat-files'),
    home: opts.home,
    pathGuard: opts.pathGuard,
    settings: opts.settings,
  });

  for (const [type, fn] of Object.entries(sessions.handlers())) daemon.registerHandler(type, fn);
  daemon.registerHandler('settings_info', (msg) => {
    const rows = db.prepare('SELECT cwd, rule FROM allow_rules ORDER BY cwd, created_at').all();
    channel.emit({
      type: 'settings_info_result',
      cid: msg.cid,
      effectiveAllow: rows,
      denyList: opts.pathGuard && opts.pathGuard.denyRoots ? opts.pathGuard.denyRoots() : [],
      dayCostUsd: cost.dayCost(),
      dayLimitUsd: cost.dayLimit(),
      alert: daemon.alert, // 连续握手失败告警（11.2），只附带一次
    });
    daemon.alert = null;
  });
  // 解除配对：取消所有挂起审批（3.12）
  daemon.onUnpair(() => broker.cancel(null, 'session_closed'));

  broker.recoverOrphans();
  sessions.recover();
  daemon.business = { broker, cost, sessions };
  return daemon.business;
}

module.exports = { attachBusiness };
