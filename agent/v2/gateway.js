/**
 * 本机模型网关（设计 4.10）：Agent 托管一个 LiteLLM 进程，把 Anthropic 格式的请求翻译给 Gemini、GPT 等接口。
 *
 * - 只监听 127.0.0.1；鉴权用每次启动随机生成的主密钥（只在内存里，经环境变量交给 LiteLLM 和会话），防止本机其他程序蹭用。
 * - 上游 key（如 gemini-api-key）从钥匙串读出，只经环境变量传给 LiteLLM；配置文件里只写 os.environ/变量名，不落盘。
 * - 上游走 macOS 系统代理（Google 等需要代理）。
 * - 模型表（providers.json 里 gateway 接口的模型）变化时重启网关；进程意外退出时退避重启。
 * - 程序装在 ~/.mychat-tools/litellm（不能放数据目录，见 4.7 / DV-13），版本锁定。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn: realSpawn, execFileSync } = require('child_process');
const { systemProxyEnv } = require('./sysproxy');

const DEFAULT_BIN = path.join(os.homedir(), '.mychat-tools', 'litellm', 'bin', 'litellm');

function envName(keyName) {
  return `MYCHAT_UPSTREAM_${keyName.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
}

/** LiteLLM 配置（YAML 是 JSON 的超集，直接写 JSON） */
function liteLlmConfig(models) {
  return {
    model_list: models.map((m) => ({
      model_name: m.id,
      litellm_params: { model: m.upstream, ...(m.upstreamKey ? { api_key: `os.environ/${envName(m.upstreamKey)}` } : {}) },
    })),
    litellm_settings: { drop_params: true, telemetry: false },
    general_settings: { master_key: 'os.environ/LITELLM_MASTER_KEY' },
  };
}

class GatewayManager {
  /**
   * @param {object} opts
   * @param {import('./providers').ProviderRegistry} opts.registry
   * @param {(keyName: string) => string|null} opts.getKey
   * @param {string} opts.dataDir
   * @param {number} [opts.port]
   * @param {string} [opts.bin]
   * @param {object} opts.log
   * @param {Function} [opts.spawn] 测试替换
   * @param {(url: string, init?: object) => Promise<{ok: boolean, status: number}>} [opts.fetch]
   * @param {() => object} [opts.proxyEnv]
   */
  constructor(opts) {
    this.registry = opts.registry;
    this.getKey = opts.getKey;
    this.dir = path.join(opts.dataDir, 'gateway');
    this.port = opts.port || 4000;
    this.bin = opts.bin || DEFAULT_BIN;
    this.log = opts.log;
    this.spawn = opts.spawn || realSpawn;
    this.fetch = opts.fetch || ((u, i) => fetch(u, i));
    this.proxyEnv = opts.proxyEnv || systemProxyEnv;
    this.proc = null;
    // 主密钥在 Agent 运行期间不变：网关重启（模型表变化、崩溃）后，已在运行的会话手里的密钥仍然有效
    this.masterKey = `sk-mychat-${crypto.randomBytes(24).toString('hex')}`;
    this.signature = null; // 当前进程对应的模型表
    this.readyPromise = null;
    this.stopped = false;
    this.restartDelay = 1000;
    this.pidFile = path.join(this.dir, 'litellm.pid');
    this.killStale = opts.killStale || ((pid) => killStaleLiteLlm(pid));
  }

  get baseUrl() {
    return `http://127.0.0.1:${this.port}`;
  }

  _signature(models) {
    return JSON.stringify(models.map((m) => [m.id, m.upstream, m.upstreamKey]));
  }

  /**
   * 确保网关按当前模型表运行并就绪；没有网关模型时关掉。返回 {baseUrl, masterKey} 或 null。
   * 会话启动前调用（只有用到网关模型的会话才需要等）。
   */
  async ensure() {
    const models = this.registry.gatewayModels();
    if (!models.length) {
      this._kill('没有网关模型');
      return null;
    }
    const sig = this._signature(models);
    if (this.proc && this.signature !== sig) {
      this.log.info('[GATEWAY] 模型表变化，重启网关');
      this._kill('config_changed');
    }
    if (!this.proc) this._start(models, sig);
    await this.readyPromise;
    return { baseUrl: this.baseUrl, masterKey: this.masterKey };
  }

  /** 正在运行时返回连接信息（不等待） */
  info() {
    return this.proc ? { baseUrl: this.baseUrl, masterKey: this.masterKey } : null;
  }

  _start(models, sig) {
    if (!fs.existsSync(this.bin)) throw Object.assign(new Error(`没有安装模型网关（${this.bin}）：运行 agent/scripts/setup-gateway.sh`), { code: 'gateway_unavailable' });
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    // Agent 被强杀时留下的旧网关会占着端口：按 pid 文件清理（只杀确认是 litellm 的进程）
    try {
      const old = Number(fs.readFileSync(this.pidFile, 'utf8'));
      if (old > 1) this.killStale(old);
    } catch (e) { /* 没有 pid 文件 */ }
    const configFile = path.join(this.dir, 'litellm.yaml');
    fs.writeFileSync(configFile, JSON.stringify(liteLlmConfig(models), null, 2), { mode: 0o600 });
    const env = {
      PATH: process.env.PATH || '/usr/bin:/bin',
      HOME: os.homedir(),
      LANG: process.env.LANG || 'en_US.UTF-8',
      ...this.proxyEnv(),
      LITELLM_MASTER_KEY: this.masterKey,
      LITELLM_LOG: 'ERROR',
    };
    const missing = [];
    for (const k of new Set(models.map((m) => m.upstreamKey).filter(Boolean))) {
      const v = this.getKey(k);
      if (v) env[envName(k)] = v;
      else missing.push(k);
    }
    if (missing.length) this.log.warn(`[GATEWAY] 钥匙串里没有 ${missing.join('、')}，对应模型会调用失败`);
    const logFile = fs.openSync(path.join(this.dir, 'litellm.log'), 'a', 0o600);
    const proc = this.spawn(this.bin, ['--config', configFile, '--host', '127.0.0.1', '--port', String(this.port)], {
      env, stdio: ['ignore', logFile, logFile], detached: false,
    });
    fs.closeSync(logFile);
    if (proc.pid) fs.writeFileSync(this.pidFile, String(proc.pid), { mode: 0o600 });
    this.proc = proc;
    this.signature = sig;
    this.stopped = false;
    this.log.info(`[GATEWAY] 启动 LiteLLM（${models.length} 个模型，端口 ${this.port}）`);
    proc.on('exit', (code, signal) => {
      if (this.proc !== proc) return; // 已被替换
      this.proc = null;
      if (this.stopped) return;
      this.log.warn(`[GATEWAY] LiteLLM 退出（${code ?? signal}），${this.restartDelay / 1000} 秒后重启`);
      const delay = this.restartDelay;
      this.restartDelay = Math.min(this.restartDelay * 2, 60000);
      setTimeout(() => {
        if (!this.proc && !this.stopped) this.ensure().catch((e) => this.log.warn(`[GATEWAY] 重启失败：${e.message}`));
      }, delay).unref?.();
    });
    this.readyPromise = this._waitReady(proc);
    this.readyPromise.catch(() => {});
  }

  async _waitReady(proc, timeoutMs = 90000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      if (this.proc !== proc) throw Object.assign(new Error('模型网关启动失败（见 gateway/litellm.log）'), { code: 'gateway_unavailable' });
      try {
        // 用本次的主密钥访问：端口上若是别的（旧）进程，鉴权不过，不会误判就绪
        const r = await this.fetch(`${this.baseUrl}/v1/models`, { headers: { Authorization: `Bearer ${this.masterKey}` } });
        if (r.ok) {
          this.restartDelay = 1000;
          this.log.info(`[GATEWAY] 就绪（${((Date.now() - t0) / 1000).toFixed(1)} 秒）`);
          return;
        }
      } catch (e) { /* 还没起来 */ }
      await new Promise((r) => setTimeout(r, 500));
    }
    this._kill('启动超时');
    throw Object.assign(new Error('模型网关启动超时'), { code: 'gateway_unavailable' });
  }

  _kill(reason) {
    if (!this.proc) return;
    const p = this.proc;
    this.proc = null;
    this.signature = null;
    this.log.info(`[GATEWAY] 停止 LiteLLM（${reason}）`);
    try { p.kill('SIGTERM'); } catch (e) { /* 已退出 */ }
    try { fs.unlinkSync(this.pidFile); } catch (e) { /* 无 */ }
  }

  stop() {
    this.stopped = true;
    this._kill('shutdown');
  }
}

function killStaleLiteLlm(pid) {
  try {
    const cmd = execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
    if (/litellm/.test(cmd)) process.kill(pid, 'SIGTERM');
  } catch (e) { /* 进程不存在 */ }
}

module.exports = { GatewayManager, liteLlmConfig, envName };
