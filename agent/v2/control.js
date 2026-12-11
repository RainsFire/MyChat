/**
 * 本地控制套接字（设计文档 3.12）：~/.mychat/agent.sock，权限 0600
 *
 * 协议：每行一个 JSON。客户端发 {cmd, ...}，服务端回若干 {event, ...}，最后一条 event 为 'end'。
 *
 *   pair             → code{qr} → confirm{deviceName, fingerprint} ← {answer: bool} → done{state}
 *   unpair {device}  → done{removed[]}
 *   rotate-identity  → done{fingerprint}
 *   devices          → done{devices[]}
 *   status           → done{relay, peer, device}
 */

const fs = require('fs');
const net = require('net');
const readline = require('readline');

class ControlServer {
  /**
   * @param {string} sockPath
   * @param {(cmd: object, conn: ControlConn) => Promise<void>} handler
   * @param {object} [log]
   */
  constructor(sockPath, handler, log = console) {
    this.sockPath = sockPath;
    this.handler = handler;
    this.log = log;
    this.server = null;
  }

  async listen() {
    // 残留的套接字文件：确认没有守护进程在用再删除
    if (fs.existsSync(this.sockPath)) {
      const alive = await new Promise((resolve) => {
        const c = net.connect(this.sockPath);
        c.once('connect', () => { c.destroy(); resolve(true); });
        c.once('error', () => resolve(false));
      });
      if (alive) throw new Error(`另一个 Agent 正在运行（${this.sockPath}）`);
      fs.unlinkSync(this.sockPath);
    }
    const oldMask = process.umask(0o177);
    try {
      this.server = net.createServer((sock) => this._onConn(sock));
      await new Promise((resolve, reject) => {
        this.server.once('error', reject);
        this.server.listen(this.sockPath, resolve);
      });
    } finally {
      process.umask(oldMask);
    }
    fs.chmodSync(this.sockPath, 0o600);
  }

  _onConn(sock) {
    const conn = new ControlConn(sock);
    const rl = readline.createInterface({ input: sock });
    let started = false;
    rl.on('line', (line) => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch (e) {
        conn.send({ event: 'error', message: 'invalid json' });
        return;
      }
      if (!started && msg.cmd) {
        started = true;
        this.handler(msg, conn)
          .catch((e) => conn.send({ event: 'error', message: e.message }))
          .finally(() => conn.end());
      } else {
        conn._deliver(msg);
      }
    });
    sock.on('error', () => {});
  }

  close() {
    if (this.server) this.server.close();
    try { fs.unlinkSync(this.sockPath); } catch (e) { /* ignore */ }
  }
}

class ControlConn {
  constructor(sock) {
    this.sock = sock;
    this.waiters = [];
    this.closed = false;
    this.closeHooks = [];
    sock.on('close', () => {
      this.closed = true;
      for (const w of this.waiters.splice(0)) w(null);
      for (const fn of this.closeHooks) fn();
    });
  }

  /** 客户端断开时调用 */
  onClose(fn) {
    if (this.closed) fn();
    else this.closeHooks.push(fn);
  }

  send(obj) {
    if (!this.closed) this.sock.write(`${JSON.stringify(obj)}\n`);
  }

  /** 等待客户端的下一条消息；客户端断开时得到 null */
  next() {
    if (this.closed) return Promise.resolve(null);
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  _deliver(msg) {
    const w = this.waiters.shift();
    if (w) w(msg);
  }

  end() {
    this.send({ event: 'end' });
    this.sock.end();
  }
}

/**
 * 客户端：发出命令，逐条处理服务端事件
 * @param {string} sockPath
 * @param {object} cmd
 * @param {(event: object, reply: (obj: object) => void) => Promise<void>|void} onEvent
 */
function controlRequest(sockPath, cmd, onEvent) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(sockPath);
    sock.once('error', (e) => reject(e.code === 'ENOENT' || e.code === 'ECONNREFUSED' ? new Error('Agent 没有在运行') : e));
    sock.once('connect', () => {
      sock.write(`${JSON.stringify(cmd)}\n`);
      const rl = readline.createInterface({ input: sock });
      const reply = (obj) => sock.write(`${JSON.stringify(obj)}\n`);
      rl.on('line', async (line) => {
        const ev = JSON.parse(line);
        if (ev.event === 'end') {
          sock.end();
          resolve();
          return;
        }
        await onEvent(ev, reply);
      });
      sock.once('close', resolve);
    });
  });
}

module.exports = { ControlServer, controlRequest };
