/**
 * v2 Agent 守护进程：把 relay 连接、对端连接、可靠送达、配对和控制套接字组装在一起
 *
 * 业务处理（会话、审批…）通过 registerHandler(type, fn) 挂到这里，见 main.js。
 */

const fs = require('fs');
const path = require('path');

const { Identity } = require('./identity');
const { PairingStore, PairingStoreTamperedError } = require('./pairing-store');
const { PairingSession, PairingState } = require('./pairing');
const { PeerLink } = require('./peer-link');
const { RelayClient } = require('./relay-client');
const { Channel } = require('./channel');
const { openDb, getMeta, setMeta } = require('./db');
const { ControlServer } = require('./control');
const { answerLegacy } = require('./legacy');
const { realClock } = require('./clock');

const TERMINAL_PAIR_STATES = new Set([PairingState.PAIRED, PairingState.REJECTED, PairingState.EXPIRED, PairingState.LOCKED]);

/**
 * 设计文档 3.13：目录 0700、文件 0600；不跟随软链接
 */
function fixPermissions(dir) {
  let st;
  try {
    st = fs.lstatSync(dir);
  } catch (e) {
    return;
  }
  if (st.isSymbolicLink()) return;
  if (st.isDirectory()) {
    if ((st.mode & 0o777) !== 0o700) fs.chmodSync(dir, 0o700);
    for (const name of fs.readdirSync(dir)) fixPermissions(path.join(dir, name));
  } else if (st.isFile() && (st.mode & 0o777) !== 0o600) {
    fs.chmodSync(dir, 0o600);
  }
}

class AgentDaemon {
  /**
   * @param {object} opts
   * @param {string} opts.dataDir 例如 ~/.mychat
   * @param {object} opts.keystore MacKeychain 或 FileKeyStore
   * @param {string} opts.relayUrl
   * @param {string} opts.username
   * @param {string} opts.password
   * @param {(url: string) => object} opts.createSocket
   * @param {string} [opts.sockPath]
   * @param {object} [opts.clock]
   * @param {object} [opts.log]
   * @param {(daemon: AgentDaemon) => Promise<void>|void} [opts.setup] 连上 relay 之前注册业务处理器
   */
  constructor(opts) {
    this.opts = opts;
    this.clock = opts.clock || realClock;
    this.log = opts.log || console;
    this.handlers = new Map();
    this.pairing = null;
    this.alert = null;
    this.unpairHooks = [];
  }

  registerHandler(type, fn) {
    this.handlers.set(type, fn);
  }

  /** 设备被解除配对时（取消挂起审批等） */
  onUnpair(fn) {
    this.unpairHooks.push(fn);
  }

  async start() {
    const { dataDir, keystore } = this.opts;
    process.umask(0o077);
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    fixPermissions(dataDir);

    // 先占住控制套接字：已有守护进程在运行时直接失败，不碰数据库和密钥
    this.control = new ControlServer(this.opts.sockPath || path.join(dataDir, 'agent.sock'), (cmd, conn) => this._onControl(cmd, conn), this.log);
    await this.control.listen();

    this.db = openDb(path.join(dataDir, 'agent-v2.db'));
    this.identity = Identity.loadOrCreate(keystore);
    this.store = new PairingStore(path.join(dataDir, 'paired.json'), keystore);
    try {
      this.store.load();
      this.trustedStore = this.store;
    } catch (e) {
      if (!(e instanceof PairingStoreTamperedError)) throw e;
      this.log.error(`[AGENT] ${e.message}：拒绝所有连接。确认无误后可运行 rotate-identity 重置`);
      this.trustedStore = null;
    }
    this.log.info(`[AGENT] Mac 指纹 ${this.identity.fingerprint.toString('hex').slice(0, 16)}，已配对设备 ${this.store.devices.length} 台`);

    this.channel = new Channel({
      db: this.db,
      clock: this.clock,
      log: this.log,
      onMessage: (msg) => this._dispatch(msg),
    });

    this.link = new PeerLink({
      identity: this.identity,
      store: this.trustedStore,
      send: (m) => this.relay.send(m),
      clock: this.clock,
      log: this.log,
      handlers: {
        onResume: (msg, link) => this._onResume(msg, link),
        onMessage: (msg) => this.channel.onIncoming(msg),
        onPeerLost: (info) => this.log.info(`[AGENT] 手机断开: ${info.reason}`),
        onPairRequest: (msg) => this._onPairRequest(msg),
        onLegacy: (msg) => answerLegacy(msg, (m) => this.relay.send(m), this.log),
      },
    });
    this.channel.attach(this.link);

    this.relay = new RelayClient({
      url: this.opts.relayUrl,
      username: this.opts.username,
      password: this.opts.password,
      createSocket: this.opts.createSocket,
      clock: this.clock,
      log: this.log,
      onUp: () => this.link.relayUp(),
      onDown: () => this.link.relayDown(),
      onMessage: (m) => this.link.handleOuter(m),
    });

    this.registerHandler('unpair', () => this._unpairFromApp());
    // 业务层（会话、审批、费用）在连上 relay 之前注册，避免早到的消息没有处理器
    if (this.opts.setup) await this.opts.setup(this);
    this.relay.start();
  }

  stop() {
    this.relay?.stop();
    this.control?.close();
    this.pairing?.cancel();
    this.db?.close();
  }

  // ------------------------------------------------------------ 对端

  _onResume(msg, link) {
    const deviceId = link.deviceId;
    if (getMeta(this.db, 'peerDevice') !== deviceId) setMeta(this.db, 'peerDevice', deviceId);
    const alert = link.takeAlert();
    if (alert) this.alert = alert;
    this.channel.onResume(msg, link);
  }

  _dispatch(msg) {
    const fn = this.handlers.get(msg.type);
    if (!fn) {
      this.channel.emit({ type: 'error', code: 'invalid_request', message: `unsupported type: ${msg.type}`, cid: msg.cid, sid: msg.sid ?? null });
      return;
    }
    fn(msg);
  }

  /**
   * 解除配对的公共部分：删记录、断连接、清 outbox（发给这台设备的事件）、通知业务层
   */
  _forget(devices, reason) {
    for (const d of devices) {
      this.link.dropDevice(d.deviceId, reason);
      if (getMeta(this.db, 'peerDevice') === d.deviceId) {
        this.db.exec('DELETE FROM outbox; DELETE FROM seen_cids;');
        setMeta(this.db, 'peerDevice', null);
      }
      for (const fn of this.unpairHooks) fn(d);
      this.log.info(`[AGENT] 已解除配对: ${d.name} (${d.deviceId})`);
    }
  }

  _unpairFromApp() {
    const deviceId = this.link.deviceId;
    if (!deviceId) return;
    const removed = this.store.remove(deviceId);
    // 等本条消息的 received 发出后再断开并清空 outbox（App 发出 unpair 后会自行清理本地数据）
    setImmediate(() => this._forget(removed, 'unpaired_by_app'));
  }

  // ------------------------------------------------------------ 配对

  async _onPairRequest(msg) {
    if (!this.pairing) return;
    const result = await this.pairing.handleRequest(msg);
    if (result) this.relay.send(result);
  }

  // ------------------------------------------------------------ 控制套接字

  async _onControl(cmd, conn) {
    switch (cmd.cmd) {
      case 'pair':
        return this._controlPair(conn);
      case 'unpair': {
        const removed = this.store.remove(String(cmd.device || ''));
        this._forget(removed, 'unpaired');
        conn.send({ event: 'done', removed: removed.map((d) => ({ name: d.name, deviceId: d.deviceId })) });
        return;
      }
      case 'rotate-identity': {
        const old = this.store.list();
        this.identity = Identity.rotate(this.opts.keystore);
        this.store.clear();
        this.trustedStore = this.store;
        this.link.identity = this.identity;
        this.link.store = this.store;
        this._forget(old, 'identity_rotated');
        conn.send({ event: 'done', fingerprint: this.identity.fingerprint.toString('hex').slice(0, 16) });
        return;
      }
      case 'devices':
        conn.send({ event: 'done', devices: this.store.list().map(({ name, deviceId, pairedAt }) => ({ name, deviceId, pairedAt })) });
        return;
      // 「总是允许」规则（2026-12-12）：手机设置页不再显示，在 Mac 上查看和删除
      case 'rules':
        conn.send({ event: 'done', rules: this.db.prepare('SELECT rowid AS id, cwd, rule, created_at AS createdAt FROM allow_rules ORDER BY cwd, created_at').all() });
        return;
      case 'rules-remove': {
        const id = Number(cmd.id);
        const row = Number.isInteger(id) ? this.db.prepare('SELECT rowid AS id, cwd, rule FROM allow_rules WHERE rowid = ?').get(id) : null;
        if (row) this.db.prepare('DELETE FROM allow_rules WHERE rowid = ?').run(id);
        if (row) this.log.info(`[CONTROL] 删除总是允许规则 ${row.rule}（${row.cwd}）`);
        conn.send({ event: 'done', removed: row || null });
        return;
      }
      case 'update-published': {
        const m = this.business?.update?.announce();
        conn.send({ event: 'done', announced: Boolean(m), peer: this.link.state });
        return;
      }
      case 'session-new':
      case 'session-model':
      case 'say':
      case 'session-status': {
        const s = this.business?.sessions;
        if (!s) return conn.send({ event: 'error', message: '业务层未启动' });
        try {
          if (cmd.cmd === 'session-new') conn.send({ event: 'done', sid: s.localCreate({ cwd: cmd.cwd, mode: cmd.mode, title: cmd.title, model: cmd.model }) });
          else if (cmd.cmd === 'session-model') conn.send({ event: 'done', model: s.localSetModel({ sid: String(cmd.sid || ''), model: String(cmd.model || '') }) });
          else if (cmd.cmd === 'say') {
            const cid = s.localSay({ sid: String(cmd.sid || ''), text: cmd.text });
            this.log.info(`[CONTROL] 本机发消息到会话 ${String(cmd.sid).slice(0, 8)}（${cmd.text.length} 字）`);
            conn.send({ event: 'done', cid });
          } else conn.send({ event: 'done', ...s.localStatus(String(cmd.sid || '')) });
        } catch (e) {
          conn.send({ event: 'error', message: `${e.code || 'error'}: ${e.message}` });
        }
        return;
      }
      case 'status':
        conn.send({ event: 'done', relay: this.relay.state, peer: this.link.state, device: this.link.deviceId, tampered: !this.trustedStore });
        return;
      default:
        conn.send({ event: 'error', message: `unknown command: ${cmd.cmd}` });
    }
  }

  async _controlPair(conn) {
    if (!this.trustedStore) throw new Error('paired.json 校验失败，先运行 rotate-identity');
    this.pairing?.cancel(); // 旧码作废（SM-25）
    let finish;
    const finished = new Promise((resolve) => { finish = resolve; });
    const session = new PairingSession({
      identity: this.identity,
      store: this.store,
      relay: this.opts.relayUrl,
      clock: this.clock,
      confirm: async (info) => {
        conn.send({ event: 'confirm', ...info });
        const reply = await conn.next();
        return Boolean(reply && reply.answer === true);
      },
      onState: (state) => {
        conn.send({ event: 'state', state });
        if (TERMINAL_PAIR_STATES.has(state)) finish(state);
      },
    });
    this.pairing = session;
    conn.send({ event: 'code', qr: session.issue() });
    // 客户端断开 = 放弃这次配对
    conn.onClose(() => session.cancel());
    const state = await finished;
    if (this.pairing === session) this.pairing = null;
    conn.send({ event: 'done', state });
  }
}

module.exports = { AgentDaemon, fixPermissions };
