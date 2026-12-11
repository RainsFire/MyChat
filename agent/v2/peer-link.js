/**
 * Agent 对端连接（设计文档 3.4 / 3.5 / 状态机 11.2 的 PEER_* 部分）
 *
 * 负责：握手 → 加密帧收发 → 等待 resume → 就绪；心跳超时；并行握手替换旧连接。
 * 不关心 relay 的 WS 细节（见 relay-client.js），也不关心业务（见 channel.js）。
 *
 * relay 对每个用户只保留一条手机连接：新手机认证时旧手机被 relay 以 4000 关闭。
 * 因此替换旧连接时**不发送** peer_replaced 帧——它会被转发给新手机，
 * 用旧密钥加密，新手机计数器校验失败后会断开刚建立的连接。旧手机通过 relay 的 4000 关闭码得知被替换。
 */

const { HandshakeResponder } = require('./handshake');
const { FrameCipher, FrameError } = require('./frame-cipher');
const { realClock } = require('./clock');

const HANDSHAKE_TIMEOUT_MS = 15 * 1000;
const RESUME_TIMEOUT_MS = 15 * 1000;
const IDLE_TIMEOUT_MS = 60 * 1000;
const FAILURE_ALERT_THRESHOLD = 5;

const S = Object.freeze({
  RELAY_DOWN: 'RELAY_DOWN', // relay 未就绪（RELAY_* 状态由 relay-client 管理）
  PEER_OFFLINE: 'PEER_OFFLINE',
  PEER_HANDSHAKING: 'PEER_HANDSHAKING',
  PEER_RESUMING: 'PEER_RESUMING',
  PEER_READY: 'PEER_READY',
});

class PeerLink {
  /**
   * @param {object} opts
   * @param {import('./identity').Identity} opts.identity
   * @param {import('./pairing-store').PairingStore|null} opts.store null 表示 paired.json 校验失败：拒绝所有连接
   * @param {(obj: object) => boolean} opts.send 发给 relay 的外层消息
   * @param {object} [opts.handlers]
   * @param {(msg: object, link: PeerLink) => void} [opts.handlers.onResume] 收到 resume（PEER_RESUMING）；处理完后调用 link.markReady()
   * @param {(msg: object, link: PeerLink) => void} [opts.handlers.onMessage] PEER_READY 时的内层业务消息
   * @param {(info: {reason: string, deviceId: string}) => void} [opts.handlers.onPeerLost]
   * @param {(msg: object) => void} [opts.handlers.onPairRequest]
   * @param {(msg: object) => void} [opts.handlers.onLegacy] v1 的 key_init 等
   * @param {object} [opts.clock]
   * @param {object} [opts.log]
   * @param {number[]} [opts.versions]
   */
  constructor({ identity, store, send, handlers = {}, clock = realClock, log = console, versions }) {
    this.identity = identity;
    this.store = store;
    this.sendOuter = send;
    this.h = handlers;
    this.clock = clock;
    this.log = log;
    this.versions = versions;

    this.state = S.RELAY_DOWN;
    this.conn = null; // { cipher, deviceId, device, connId }
    this.pending = null; // 进行中的握手 { responder, timer }
    this.resumeTimer = null;
    this.idleTimer = null;
    this.consecutiveFailures = 0;
    this.alert = null; // 连续握手失败告警，成功后交给 App 一次
  }

  // ------------------------------------------------------------ 状态

  _to(state, why) {
    if (this.state !== state) this.log.info?.(`[PEER] ${this.state} -> ${state}${why ? ` (${why})` : ''}`);
    this.state = state;
  }

  _clearTimer(name) {
    if (this[name]) {
      this.clock.clearTimeout(this[name]);
      this[name] = null;
    }
  }

  /** 心跳超时只在 PEER_READY 生效；RESUMING 期间由 resume 计时器负责（App 进入 CONNECTED 后才开始心跳） */
  _resetIdle() {
    this._clearTimer('idleTimer');
    if (this.state !== S.PEER_READY) return;
    this.idleTimer = this.clock.setTimeout(() => this._dropConn('heartbeat_timeout'), IDLE_TIMEOUT_MS);
  }

  _abortPending() {
    if (!this.pending) return;
    this.clock.clearTimeout(this.pending.timer);
    this.pending = null;
  }

  /**
   * 断开当前连接，回到 PEER_OFFLINE（进行中的新握手不受影响）
   */
  _dropConn(reason) {
    const conn = this.conn;
    this.conn = null;
    this._clearTimer('resumeTimer');
    this._clearTimer('idleTimer');
    if (this.state === S.RELAY_DOWN) return;
    this._to(this.pending ? S.PEER_HANDSHAKING : S.PEER_OFFLINE, reason);
    if (conn) this.h.onPeerLost?.({ reason, deviceId: conn.deviceId });
  }

  _handshakeFailed(reason) {
    this.consecutiveFailures++;
    this.log.warn?.(`[PEER] 握手失败: ${reason}（连续 ${this.consecutiveFailures} 次）`);
    if (this.consecutiveFailures === FAILURE_ALERT_THRESHOLD) {
      this.alert = { kind: 'handshake_failures', count: this.consecutiveFailures, since: this.clock.now() };
      this.log.error?.(`[PEER] 告警：连续 ${FAILURE_ALERT_THRESHOLD} 次握手失败，可能有人在尝试连接你的 Mac`);
    } else if (this.alert) {
      this.alert.count = this.consecutiveFailures;
    }
    this._abortPending();
    if (this.state === S.PEER_HANDSHAKING) this._to(S.PEER_OFFLINE, reason);
  }

  // ------------------------------------------------------------ relay 事件

  /** relay 认证成功 */
  relayUp() {
    this._to(S.PEER_OFFLINE, 'relay auth_ok');
  }

  /** relay 断开：所有连接和握手作废 */
  relayDown() {
    this._abortPending();
    const conn = this.conn;
    this.conn = null;
    this._clearTimer('resumeTimer');
    this._clearTimer('idleTimer');
    this._to(S.RELAY_DOWN, 'relay closed');
    if (conn) this.h.onPeerLost?.({ reason: 'relay_closed', deviceId: conn.deviceId });
  }

  /**
   * relay 转来的外层消息（auth 相关由 relay-client 处理，不会到这里）
   */
  handleOuter(msg) {
    if (this.state === S.RELAY_DOWN) return;
    switch (msg.type) {
      case 'hello':
        return this._onHello(msg);
      case 'hello_fin':
        return this._onFin(msg);
      case 'encrypted':
        return this._onEncrypted(msg);
      case 'pair_request':
        return this.h.onPairRequest?.(msg);
      case 'key_init':
        return this.h.onLegacy?.(msg);
      case 'device_status':
        // 只作提示，不作安全判断（5.1）；手机离线时也不主动断开，交给心跳超时
        return;
      default:
        this.log.warn?.(`[PEER] 忽略外层消息: ${msg.type}`);
    }
  }

  _onHello(msg) {
    if (!this.store) {
      this.log.error?.('[PEER] paired.json 校验失败，拒绝所有连接');
      return;
    }
    // 新 hello 作废进行中的握手（同一手机重试），但不影响已建立的连接
    this._abortPending();
    const responder = new HandshakeResponder({ identity: this.identity, store: this.store, versions: this.versions });
    const { reply, accepted } = responder.onHello(msg);
    if (reply) this.sendOuter(reply);
    if (!accepted) {
      this._handshakeFailed(reply ? reply.reason : 'malformed');
      return;
    }
    const timer = this.clock.setTimeout(() => {
      if (this.pending && this.pending.responder === responder) this._handshakeFailed('timeout');
    }, HANDSHAKE_TIMEOUT_MS);
    this.pending = { responder, timer };
    if (!this.conn) this._to(S.PEER_HANDSHAKING);
  }

  _onFin(msg) {
    if (!this.pending) {
      this.log.warn?.('[PEER] 没有进行中的握手，忽略 hello_fin');
      return;
    }
    const { responder } = this.pending;
    let keys;
    try {
      keys = responder.onFin(msg);
    } catch (e) {
      this._handshakeFailed(e.reason || 'bad_fin');
      return;
    }
    this._abortPending();
    this.consecutiveFailures = 0;

    const old = this.conn;
    if (old) {
      // 不发 peer_replaced，见文件头说明
      this.log.info?.(`[PEER] 新握手完成，替换旧连接 ${old.deviceId}`);
      this._clearTimer('resumeTimer');
      this._clearTimer('idleTimer');
      this.h.onPeerLost?.({ reason: 'replaced', deviceId: old.deviceId });
    }
    this.conn = {
      cipher: new FrameCipher(keys, 'mac'),
      deviceId: keys.deviceId.toString('hex'),
      device: keys.device,
      connId: keys.connId.toString('hex'),
    };
    this._clearTimer('idleTimer');
    this._to(S.PEER_RESUMING, `device ${keys.device.name}`);
    this._armResumeTimer();
  }

  _armResumeTimer() {
    this._clearTimer('resumeTimer');
    this.resumeTimer = this.clock.setTimeout(() => this._dropConn('resume_timeout'), RESUME_TIMEOUT_MS);
  }

  _onEncrypted(msg) {
    const conn = this.conn;
    if (!conn) return;
    let inner;
    try {
      inner = conn.cipher.decrypt(msg.payload);
    } catch (e) {
      this.log.warn?.(`[PEER] 帧错误: ${e instanceof FrameError ? e.reason : e.message}`);
      this._dropConn('frame_error');
      return;
    }
    this._resetIdle();
    if (!inner || typeof inner.type !== 'string') return;

    if (inner.type === 'ping') {
      this.sendInner({ v: 2, type: 'pong', t: inner.t });
      return;
    }
    if (inner.type === 'resume') {
      if (this.state === S.PEER_RESUMING || this.state === S.PEER_READY) {
        // PEER_RESUMING 时重复 resume：以最新的为准（11.2）；PEER_READY 时也允许 App 重新同步
        this._to(S.PEER_RESUMING, 'resume');
        this._clearTimer('idleTimer');
        this._armResumeTimer();
        this.h.onResume?.(inner, this);
      }
      return;
    }
    if (this.state !== S.PEER_READY) {
      this.log.warn?.(`[PEER] ${this.state} 时收到 ${inner.type}，忽略`);
      return;
    }
    this.h.onMessage?.(inner, this);
  }

  // ------------------------------------------------------------ 供上层调用

  /** 重放中每发出一个事件调用一次，避免慢网络下陷入超时循环（RL-18） */
  touchResume() {
    if (this.state === S.PEER_RESUMING) this._armResumeTimer();
  }

  /** 重放完成并已发出 resume_done */
  markReady() {
    if (this.state !== S.PEER_RESUMING) return;
    this._clearTimer('resumeTimer');
    this._to(S.PEER_READY);
    this._resetIdle();
  }

  /**
   * 加密发送内层消息（RESUMING 和 READY 状态都可以发；其他状态返回 false）
   */
  sendInner(obj) {
    if (!this.conn) return false;
    let payload;
    try {
      payload = this.conn.cipher.encrypt(obj);
    } catch (e) {
      // 计数器达到上限：断开，让 App 重新握手
      this._dropConn('rekey');
      return false;
    }
    return this.sendOuter({ type: 'encrypted', payload });
  }

  get ready() {
    return this.state === S.PEER_READY;
  }

  get deviceId() {
    return this.conn ? this.conn.deviceId : null;
  }

  /** unpair：如果当前连接属于这台设备，立即断开 */
  dropDevice(deviceIdHex, reason = 'unpaired') {
    if (this.conn && this.conn.deviceId === deviceIdHex) this._dropConn(reason);
    if (this.pending && this.pending.responder.deviceId?.toString('hex') === deviceIdHex) this._abortPending();
  }

  /** 取出连续失败告警（只给一次） */
  takeAlert() {
    const a = this.alert;
    this.alert = null;
    return a;
  }

  stop() {
    this.relayDown();
  }
}

module.exports = { PeerLink, PeerState: S, HANDSHAKE_TIMEOUT_MS, RESUME_TIMEOUT_MS, IDLE_TIMEOUT_MS, FAILURE_ALERT_THRESHOLD };
