/**
 * 模型接口清单（设计 4.10）。
 *
 * <数据目录>/providers.json：
 * {
 *   "default": "glm-5.3",
 *   "providers": [
 *     { "id": "glm", "name": "GLM", "baseUrl": "https://…", "keyName": "anthropic-api-key",
 *       "models": [{ "id": "glm-5.3", "name": "GLM 5.3", "vision": false }] },
 *     { "id": "gateway", "name": "本机网关", "gateway": true,
 *       "models": [{ "id": "gemini-2.5-pro", "name": "Gemini 2.5 Pro", "vision": true,
 *                    "upstream": "gemini/gemini-2.5-pro", "upstreamKey": "gemini-api-key" }] }
 *   ]
 * }
 *
 * - Anthropic 兼容的接口（官方、GLM 中转）直接连：ANTHROPIC_BASE_URL + 钥匙串里 keyName 对应的 key。
 * - 不兼容的（Gemini、GPT…）走本机 LiteLLM 网关（gateway.js）：baseUrl / key 由网关提供，模型的 upstream 是 LiteLLM 的模型名。
 * - 文件每次读取（会话启动、model_list），改了不用重启 Agent；网关的模型表变化时由 Agent 重启网关。
 * - 没有文件时退回旧配置（MYCHAT_API_BASE_URL + MYCHAT_MODEL，或官方 API）。
 */
const fs = require('fs');

const ID = /^[A-Za-z0-9][A-Za-z0-9._\-/:\[\]]{0,99}$/;
const KEY_NAME = /^[a-z0-9-]+$/;

function isLocal(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
  } catch (e) {
    return false;
  }
}

/** 校验并规范化；有问题抛异常（带中文说明） */
function validate(cfg) {
  if (!cfg || !Array.isArray(cfg.providers) || !cfg.providers.length) throw new Error('providers 不能为空');
  const seen = new Set();
  const providers = cfg.providers.map((p) => {
    if (!p || typeof p.id !== 'string' || !/^[a-z0-9-]+$/.test(p.id)) throw new Error(`接口 id 不合法：${p && p.id}`);
    const gateway = Boolean(p.gateway);
    if (!gateway) {
      if (p.baseUrl != null && !/^https:\/\//.test(p.baseUrl) && !isLocal(p.baseUrl)) throw new Error(`接口 ${p.id} 的 baseUrl 必须是 https://（API key 不能明文传输）`);
      if (typeof p.keyName !== 'string' || !KEY_NAME.test(p.keyName)) throw new Error(`接口 ${p.id} 缺少 keyName`);
    }
    if (!Array.isArray(p.models) || !p.models.length) throw new Error(`接口 ${p.id} 没有模型`);
    const models = p.models.map((m) => {
      if (!m || typeof m.id !== 'string' || !ID.test(m.id)) throw new Error(`接口 ${p.id} 的模型 id 不合法：${m && m.id}`);
      if (seen.has(m.id)) throw new Error(`模型 id 重复：${m.id}`);
      seen.add(m.id);
      if (gateway && (typeof m.upstream !== 'string' || !m.upstream)) throw new Error(`网关模型 ${m.id} 缺少 upstream`);
      if (gateway && m.upstreamKey != null && !KEY_NAME.test(m.upstreamKey)) throw new Error(`网关模型 ${m.id} 的 upstreamKey 不合法`);
      return { id: m.id, name: typeof m.name === 'string' && m.name ? m.name : m.id, vision: Boolean(m.vision), upstream: m.upstream || null, upstreamKey: m.upstreamKey || null };
    });
    return { id: p.id, name: typeof p.name === 'string' && p.name ? p.name : p.id, gateway, baseUrl: p.baseUrl || null, keyName: p.keyName || null, models };
  });
  const def = typeof cfg.default === 'string' && seen.has(cfg.default) ? cfg.default : providers[0].models[0].id;
  return { default: def, providers };
}

class ProviderRegistry {
  /**
   * @param {object} opts
   * @param {string|null} [opts.file] providers.json 路径
   * @param {{baseUrl?: string|null, model?: string|null, keyName: string}} opts.fallback 没有文件时的旧配置
   * @param {{warn: Function}} [opts.log]
   */
  constructor({ file = null, fallback, log = { warn() {} } }) {
    this.file = file;
    this.fallback = fallback;
    this.log = log;
    this._cache = null; // { mtimeMs, cfg }
  }

  /** 当前配置；文件有误时记日志，沿用上一次的好配置（没有就用旧配置） */
  config() {
    if (this.file) {
      let st = null;
      try {
        st = fs.statSync(this.file);
      } catch (e) { /* 没有文件 */ }
      if (st) {
        if (this._cache && this._cache.mtimeMs === st.mtimeMs) return this._cache.cfg;
        try {
          const cfg = validate(JSON.parse(fs.readFileSync(this.file, 'utf8')));
          this._cache = { mtimeMs: st.mtimeMs, cfg };
          return cfg;
        } catch (e) {
          this.log.warn(`[PROVIDERS] ${this.file} 有误，已忽略：${e.message}`);
          if (this._cache) return this._cache.cfg;
        }
      }
    }
    return this._fallbackConfig();
  }

  _fallbackConfig() {
    const f = this.fallback;
    if (f.baseUrl) {
      return { default: f.model, providers: [{ id: 'default', name: f.model, gateway: false, baseUrl: f.baseUrl, keyName: f.keyName, models: [{ id: f.model, name: f.model, vision: false }] }], legacy: true };
    }
    return { default: f.model || null, providers: [{ id: 'anthropic', name: 'Anthropic', gateway: false, baseUrl: null, keyName: f.keyName, models: [] }], official: true };
  }

  /** 官方 API（没有清单、也没有第三方接口）：模型列表来自 SDK 的 supportedModels() */
  get official() {
    return Boolean(this.config().official);
  }

  get defaultModel() {
    return this.config().default;
  }

  /** 所有模型：[{id, name, vision, provider}] */
  models() {
    const out = [];
    for (const p of this.config().providers) for (const m of p.models) out.push({ ...m, provider: p.id });
    return out;
  }

  /** 网关要提供的模型（gateway.js 据此生成 LiteLLM 配置） */
  gatewayModels() {
    return this.models().filter((m) => this.providerOf(m.id)?.gateway);
  }

  /** 模型所属的接口；不认识的模型返回 null */
  providerOf(model) {
    for (const p of this.config().providers) if (p.models.some((m) => m.id === model)) return p;
    return null;
  }

  /** 会话实际使用的模型：认识的原样返回；不认识的（如旧会话里的 claude-*）换成默认模型；官方 API 不改 */
  effective(model) {
    if (this.official) return model || this.defaultModel;
    return model && this.providerOf(model) ? model : this.defaultModel;
  }

  /** 会话连接这个模型要用的接口标识（切换模型跨接口时要重启会话） */
  providerKey(model) {
    const p = this.official ? this.config().providers[0] : this.providerOf(this.effective(model));
    return p ? p.id : null;
  }

  /**
   * 连接这个模型的环境变量（不含 key 以外的通用变量）。
   * @param {string} model 已经是 effective 的模型
   * @param {(keyName: string) => string|null} getKey 从钥匙串取 key；假 SDK 模式返回 null
   * @param {{baseUrl: string, masterKey: string}|null} gateway 网关地址和主密钥（网关没运行时为 null）
   */
  envFor(model, getKey, gateway) {
    if (this.official) {
      const key = getKey(this.config().providers[0].keyName);
      return key ? { ANTHROPIC_API_KEY: key } : {};
    }
    const p = this.providerOf(model);
    if (!p) throw new Error(`未知模型：${model}`);
    let baseUrl;
    let key;
    if (p.gateway) {
      if (!gateway) throw Object.assign(new Error('本机模型网关没有运行'), { code: 'gateway_unavailable' });
      baseUrl = gateway.baseUrl;
      key = gateway.masterKey;
    } else {
      baseUrl = p.baseUrl;
      key = getKey(p.keyName);
    }
    return {
      ...(key ? { ANTHROPIC_API_KEY: key } : {}),
      ...(baseUrl ? {
        ANTHROPIC_BASE_URL: baseUrl,
        // 所有档位（含后台的小模型调用）都用这个模型：第三方接口通常只认自己的模型名
        ANTHROPIC_SMALL_FAST_MODEL: model,
        ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
        ANTHROPIC_DEFAULT_SONNET_MODEL: model,
        ANTHROPIC_DEFAULT_OPUS_MODEL: model,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      } : {}),
      // 网关模型不加提示缓存标记：LiteLLM 会把它翻译成 Gemini 的上下文缓存，免费层额度为 0，直接 429（2026-12-12 实测）
      ...(p.gateway ? { DISABLE_PROMPT_CACHING: '1' } : {}),
    };
  }
}

module.exports = { ProviderRegistry, validate, isLocal };
