/**
 * Agent 与 relay 的 WS 连接（状态机 11.2 的 RELAY_* 部分）
 *
 *   RELAY_DISCONNECTED → RELAY_CONNECTING → RELAY_AUTHENTICATING → (auth_ok) 交给 PeerLink
 *   任何失败 → RELAY_BACKOFF（1s → 60s，±20% 抖动）→ RELAY_CONNECTING
 */

const { realClock } = require('./clock');

const AUTH_TIMEOUT_MS = 10 * 1000;
const BACKOFF_BASE_MS = 1000;
const BACKOFF_MAX_MS = 60 * 1000;
const JITTER = 0.2;

const S = Object.freeze({
  DISCONNECTED: 'RELAY_DISCONNECTED',
  CONNECTING: 'RELAY_CONNECTING',
  AUTHENTICATING: 'RELAY_AUTHENTICATING',
  UP: 'RELAY_UP',
  BACKOFF: 'RELAY_BACKOFF',
});

class RelayClient {
  /**
   * @param {object} opts
   * @param {string} opts.url
   * @param {string} opts.username
   * @param {string} opts.password
   * @param {(url: string) => import('ws')} opts.createSocket
   * @param {() => void} opts.onUp auth_ok
   * @param {() => void} opts.onDown 已认证的连接断开
   * @param {(msg: object) => void} opts.onMessage 认证后的外层消息
   * @param {object} [opts.clock]
   * @param {() => number} [opts.random]
   * @param {object} [opts.log]
   */
  constructor({ url, username, password, createSocket, onUp, onDown, onMessage, clock = realClock, random = Math.random, log = console }) {
    Object.assign(this, { url, username, password, createSocket, onUp, onDown, onMessage, clock, random, log });
    this.state = S.DISCONNECTED;
    this.ws = null;
    this.timer = null;
    this.attempt = 0;
    this.running = false;
  }

  _to(state, why) {
    if (this.state !== state) this.log.info?.(`[RELAY] ${this.state} -> ${state}${why ? ` (${why})` : ''}`);
    this.state = state;
  }

  _clear() {
    if (this.timer) this.clock.clearTimeout(this.timer);
    this.timer = null;
  }

  start() {
    this.running = true;
    this._connect();
  }

  stop() {
    this.running = false;
    this._clear();
    const ws = this.ws;
    const wasUp = this.state === S.UP;
    this.ws = null;
    this._to(S.DISCONNECTED, 'stop');
    if (ws) {
      try { ws.close(); } catch (e) { /* ignore */ }
    }
    if (wasUp) this.onDown();
  }

  /** 下一次退避时长（毫秒） */
  nextDelay() {
    const base = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** this.attempt);
    this.attempt++;
    return Math.round(base * (1 - JITTER + 2 * JITTER * this.random()));
  }

  _connect() {
    if (!this.running) return;
    this._clear();
    this._to(S.CONNECTING);
    let ws;
    try {
      ws = this.createSocket(this.url);
    } catch (e) {
      this._fail(`connect error: ${e.message}`);
      return;
    }
    this.ws = ws;
    ws.on('open', () => {
      if (ws !== this.ws) return;
      this._to(S.AUTHENTICATING);
      ws.send(JSON.stringify({ type: 'auth', username: this.username, password: this.password, device: 'desktop' }));
      this.timer = this.clock.setTimeout(() => this._fail('auth timeout'), AUTH_TIMEOUT_MS);
    });
    ws.on('message', (data) => {
      if (ws !== this.ws) return;
      let msg;
      try {
        msg = JSON.parse(data);
      } catch (e) {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;
      this._onMessage(msg);
    });
    ws.on('close', (code) => {
      if (ws !== this.ws) return;
      this._fail(`closed ${code}`);
    });
    ws.on('error', (err) => {
      this.log.warn?.(`[RELAY] ${err.message}`);
    });
  }

  _onMessage(msg) {
    if (this.state === S.AUTHENTICATING) {
      if (msg.type === 'auth_ok') {
        this._clear();
        this.attempt = 0;
        this._to(S.UP);
        this.onUp();
      } else if (msg.type === 'auth_fail') {
        this._fail(`auth_fail: ${msg.reason || ''}`);
      }
      return;
    }
    if (this.state !== S.UP) return;
    if (msg.type === 'pong' || msg.type === 'auth_ok') return; // relay 层心跳
    this.onMessage(msg);
  }

  _fail(why) {
    const wasUp = this.state === S.UP;
    this._clear();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try { ws.terminate ? ws.terminate() : ws.close(); } catch (e) { /* ignore */ }
    }
    if (wasUp) this.onDown();
    if (!this.running) {
      this._to(S.DISCONNECTED, why);
      return;
    }
    const delay = this.nextDelay();
    this._to(S.BACKOFF, `${why}; retry in ${delay}ms`);
    this.timer = this.clock.setTimeout(() => this._connect(), delay);
  }

  /**
   * 发送外层消息
   * @returns {boolean}
   */
  send(obj) {
    if (this.state !== S.UP || !this.ws) return false;
    try {
      this.ws.send(JSON.stringify(obj));
      return true;
    } catch (e) {
      return false;
    }
  }
}

module.exports = { RelayClient, RelayState: S, AUTH_TIMEOUT_MS, BACKOFF_BASE_MS, BACKOFF_MAX_MS };
