#!/usr/bin/env node
/**
 * MyChat v2 Agent 入口
 *
 *   node agent/v2/main.js                 启动守护进程
 *   node agent/v2/main.js pair            生成配对二维码，并在终端确认新设备
 *   node agent/v2/main.js devices         列出已配对设备
 *   node agent/v2/main.js unpair <设备>    按设备名或 deviceId 解除配对（手机丢失时用）
 *   node agent/v2/main.js rotate-identity 更换 Mac 身份密钥，所有设备需要重新配对
 *   node agent/v2/main.js status          查看连接状态
 *   node agent/v2/main.js set-api-key     从标准输入读取 Anthropic API key，存入钥匙串
 *   node agent/v2/main.js rules             列出「总是允许」的规则（手机上点"总是允许"时保存的）
 *   node agent/v2/main.js rules-remove <编号>  删除一条规则（已在运行的会话重启后生效）
 *   node agent/v2/main.js set-key <名字>  从标准输入读取其他接口的 key（如 gemini-api-key、openai-api-key），存入钥匙串（4.10）
 *   node agent/v2/main.js set-relay-password  从标准输入读取 relay 密码，存入钥匙串
 *   node agent/v2/main.js install-service [--force]  开机自启（launchd），plist 里不含密码
 *   node agent/v2/main.js uninstall-service          取消开机自启
 *
 * 环境变量：
 *   MYCHAT_RELAY_URL / MYCHAT_USER   relay 地址和账号
 *   MYCHAT_PASS         relay 密码（可选；不设置时从钥匙串读取，推荐用 set-relay-password）
 *   MYCHAT_ENV          production（默认）或 sit；sit 的数据放在 ~/.mychat/sit，钥匙串条目前缀 mychat-sit
 *   MYCHAT_DATA_DIR     覆盖数据目录（测试用）
 *   MYCHAT_KEYSTORE=file  密钥存在数据目录的文件里而不是钥匙串（仅测试用）
 *   MYCHAT_FAKE_SDK=1   使用假 SDK，不调用 API、不读取 API key（9.1）
 *   MYCHAT_API_BASE_URL   兼容 Anthropic API 的第三方接口地址（不设置就用官方 API）
 *   MYCHAT_MODEL          默认模型；用第三方接口时必须设置，且只能用这个模型
 *   MYCHAT_EXTRA_DENY   额外的拒绝路径，逗号分隔（相对主目录或绝对路径）
 */

const os = require('os');
const path = require('path');
const readline = require('readline');
const WebSocket = require('ws');

const { AgentDaemon } = require('./daemon');
const { attachBusiness } = require('./business');
const { loadSdk, isFakeMode } = require('./sdk');
const { MacKeychain, FileKeyStore } = require('./keystore');
const { controlRequest } = require('./control');
const service = require('./service');

const API_KEY_NAME = 'anthropic-api-key';

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => { data += d; });
    process.stdin.on('end', () => resolve(data.trim()));
  });
}

function config() {
  const env = process.env.MYCHAT_ENV || 'production';
  const base = path.join(os.homedir(), '.mychat');
  const dataDir = process.env.MYCHAT_DATA_DIR || (env === 'production' ? base : path.join(base, env));
  return {
    env,
    dataDir,
    sockPath: path.join(dataDir, 'agent.sock'),
    relayUrl: process.env.MYCHAT_RELAY_URL || 'ws://localhost:9090',
    username: process.env.MYCHAT_USER || 'admin',
    password: process.env.MYCHAT_PASS || '',
    apiBaseUrl: process.env.MYCHAT_API_BASE_URL || null,
    model: process.env.MYCHAT_MODEL || null,
    keystore: process.env.MYCHAT_KEYSTORE === 'file'
      ? new FileKeyStore(path.join(dataDir, 'keys'))
      : new MacKeychain(env === 'production' ? 'mychat' : `mychat-${env}`),
  };
}

function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(question, (a) => { rl.close(); resolve(a.trim()); }));
}

function printQr(text) {
  try {
    require('qrcode-terminal').generate(text, { small: true });
  } catch (e) {
    console.log('（未安装 qrcode-terminal，无法显示二维码。运行 `npm install` 后重试，或把下面的内容手动转成二维码）');
  }
  console.log(`\n配对内容：${text}\n`);
}

async function runDaemon(cfg) {
  const log = {
    info: (...a) => console.log(new Date().toISOString(), ...a),
    warn: (...a) => console.warn(new Date().toISOString(), ...a),
    error: (...a) => console.error(new Date().toISOString(), ...a),
  };
  log.info(`[AGENT] MyChat v2 Agent 启动（环境 ${cfg.env}，数据目录 ${cfg.dataDir}）`);
  if (!cfg.password) cfg.password = cfg.keystore.get(service.RELAY_PASSWORD)?.toString('utf8') || '';
  if (!cfg.password) log.warn('[AGENT] 没有 relay 密码：运行 `node agent/v2/main.js set-relay-password`');
  const fake = isFakeMode();
  const sdk = await loadSdk();
  log.info(`[AGENT] ${fake ? '假 SDK 模式（零费用）' : 'Claude Agent SDK'}`);
  if (cfg.apiBaseUrl) {
    if (!/^https:\/\//.test(cfg.apiBaseUrl)) throw new Error('MYCHAT_API_BASE_URL 必须是 https:// 地址（API key 不能明文传输）');
    if (!cfg.model) throw new Error('使用第三方接口时必须设置 MYCHAT_MODEL');
    log.info(`[AGENT] 接口 ${cfg.apiBaseUrl}，模型 ${cfg.model}`);
  }
  let apiKey = null;
  if (!fake) {
    const raw = cfg.keystore.get(API_KEY_NAME);
    apiKey = raw ? raw.toString('utf8') : process.env.ANTHROPIC_API_KEY || null;
    if (!apiKey) throw new Error('没有 API key：先运行 `node v2/main.js set-api-key`');
    log.info(`[AGENT] API key …${apiKey.slice(-4)}`); // 只记录末 4 位（3.9）
  }
  const daemon = new AgentDaemon({
    ...cfg, log, createSocket: (url) => new WebSocket(url),
    setup: (d) => {
      attachBusiness(d, {
        sdk,
        getApiKey: () => (fake ? null : apiKey), // 假 SDK 模式拒绝读取 API key（9.1）
        // 多模型接口（4.10）：按 providers.json 里的 keyName 取 key；假 SDK 模式一律不给
        getKey: (name) => {
          if (fake) return null;
          if (name === API_KEY_NAME) return apiKey;
          return cfg.keystore.get(name)?.toString('utf8') || null;
        },
        gatewayPort: Number(process.env.MYCHAT_GATEWAY_PORT) || (cfg.env === 'production' ? 4000 : 4001),
        extraDeny: (process.env.MYCHAT_EXTRA_DENY || '').split(',').map((x) => x.trim()).filter(Boolean),
        baseUrl: cfg.apiBaseUrl,
        defaultModel: cfg.model,
      });
    },
  });
  await daemon.start();
  const shutdown = () => {
    log.info('[AGENT] 退出');
    daemon.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

async function cmdPair(cfg) {
  await controlRequest(cfg.sockPath, { cmd: 'pair' }, async (ev, reply) => {
    switch (ev.event) {
      case 'code':
        console.log('用 MyChat App 扫描下面的二维码（5 分钟内有效，只能使用一次）：\n');
        printQr(JSON.stringify(ev.qr));
        // App 的"无法扫码？手动输入配对内容"要的就是这一段（2026-12-12 补上：原先只打印二维码，手动配对无从输入）
        console.log(`\n无法扫码时，在 App 里点"手动输入配对内容"，粘贴下面这一整行：\n配对内容：${JSON.stringify(ev.qr)}\n`);
        console.log('等待手机扫码…');
        break;
      case 'confirm': {
        console.log(`\n有设备请求配对：\n  设备名：${ev.deviceName}\n  指纹：  ${ev.fingerprint}`);
        console.log('请核对手机上显示的指纹是否一致。');
        const a = await ask('确认配对这台设备？(y/N) ');
        reply({ answer: a.toLowerCase() === 'y' });
        break;
      }
      case 'done':
        console.log({
          PAIRED: '配对成功。',
          REJECTED: '已拒绝（或 2 分钟内没有确认）。',
          EXPIRED: '配对码已过期或被新的配对码取代。',
          LOCKED: '校验连续失败 3 次，配对码已锁定。请重新运行 pair。',
        }[ev.state] || `结束：${ev.state}`);
        break;
      case 'error':
        console.error(`错误：${ev.message}`);
        process.exitCode = 1;
        break;
      default:
    }
  });
}

async function simple(cfg, cmd, print) {
  await controlRequest(cfg.sockPath, cmd, (ev) => {
    if (ev.event === 'error') {
      console.error(`错误：${ev.message}`);
      process.exitCode = 1;
    } else if (ev.event === 'done') {
      print(ev);
    }
  });
}

async function main() {
  const cfg = config();
  const [cmd, arg] = process.argv.slice(2);
  switch (cmd) {
    case undefined:
    case 'run':
      return runDaemon(cfg);
    case 'pair':
      return cmdPair(cfg);
    case 'devices':
      return simple(cfg, { cmd: 'devices' }, (ev) => {
        if (ev.devices.length === 0) console.log('没有已配对的设备。');
        for (const d of ev.devices) console.log(`${d.name}\t${d.deviceId}\t${new Date(d.pairedAt).toLocaleString()}`);
      });
    case 'rules':
      return simple(cfg, { cmd: 'rules' }, (ev) => {
        if (ev.rules.length === 0) console.log('没有「总是允许」的规则。');
        for (const r of ev.rules) console.log(`${String(r.id).padStart(4)}  ${r.rule}\n      目录 ${r.cwd} · ${new Date(r.createdAt).toLocaleString()}`);
      });
    case 'rules-remove':
      if (!arg) throw new Error('用法：rules-remove <编号>（编号见 rules）');
      return simple(cfg, { cmd: 'rules-remove', id: arg }, (ev) => {
        console.log(ev.removed ? `已删除：${ev.removed.rule}（${ev.removed.cwd}）。已在运行的会话重启后生效。` : '没有这个编号。');
      });
    case 'unpair':
      if (!arg) throw new Error('用法：unpair <设备名或 deviceId>');
      return simple(cfg, { cmd: 'unpair', device: arg }, (ev) => {
        console.log(ev.removed.length ? `已解除配对：${ev.removed.map((d) => d.name).join(', ')}` : '没有找到这台设备。');
      });
    case 'rotate-identity': {
      const a = await ask('更换 Mac 身份后，所有设备都需要重新配对。继续？(y/N) ');
      if (a.toLowerCase() !== 'y') return undefined;
      return simple(cfg, { cmd: 'rotate-identity' }, (ev) => console.log(`新的 Mac 指纹：${ev.fingerprint}`));
    }
    case 'set-api-key': {
      // 从标准输入读取，不出现在命令行参数里（ps 看不到）
      if (process.stdin.isTTY) console.log('粘贴 API key 后按回车，再按 Ctrl-D：');
      const key = await readStdin();
      if (!/^[A-Za-z0-9._-]{20,}$/.test(key)) throw new Error('格式不对：应为 20 位以上的字母、数字、. _ -');
      if (!key.startsWith('sk-ant-') && !process.env.MYCHAT_API_BASE_URL) console.log('提示：这不是 Anthropic 官方的 key；如果用的是第三方接口，运行 Agent 时要设置 MYCHAT_API_BASE_URL 和 MYCHAT_MODEL');
      cfg.keystore.set(API_KEY_NAME, Buffer.from(key, 'utf8'));
      console.log(`已保存（…${key.slice(-4)}）。重启 Agent 后生效。`);
      return undefined;
    }
    case 'set-key': {
      // 多模型接口的 key（4.10）：名字须以 -api-key 结尾，避免覆盖 relay 密码、Mac 身份等条目
      const name = process.argv[3] || '';
      if (!/^[a-z0-9-]+-api-key$/.test(name) || name === API_KEY_NAME) throw new Error('用法：set-key <名字>，名字以 -api-key 结尾，如 gemini-api-key（Anthropic / GLM 的 key 用 set-api-key）');
      if (process.stdin.isTTY) console.log(`粘贴 ${name} 后按回车，再按 Ctrl-D：`);
      const key = await readStdin();
      if (!/^[A-Za-z0-9._\-]{20,}$/.test(key)) throw new Error('格式不对：应为 20 位以上的字母、数字、. _ -');
      cfg.keystore.set(name, Buffer.from(key, 'utf8'));
      console.log(`已保存 ${name}（…${key.slice(-4)}）。下次会话启动时生效（网关会自动重启）。`);
      return undefined;
    }
    case 'set-relay-password': {
      if (process.stdin.isTTY) console.log('输入 relay 密码后按回车，再按 Ctrl-D：');
      const pw = await readStdin();
      if (!pw) throw new Error('密码为空');
      cfg.keystore.set(service.RELAY_PASSWORD, Buffer.from(pw, 'utf8'));
      console.log(`已保存${process.env.MYCHAT_KEYSTORE === 'file' ? '（测试用文件密钥库）' : '到钥匙串'}。重启 Agent 后生效。`);
      return undefined;
    }
    case 'install-service': {
      const r = service.install(cfg, { force: process.argv.includes('--force') });
      console.log(`已安装并启动：${r.label}\n  配置：${r.plistPath}\n  日志：${r.logDir}`);
      console.log('开机或登录后会自动运行；进程退出时 launchd 会自动重启它。');
      return undefined;
    }
    case 'uninstall-service': {
      const r = service.uninstall(cfg);
      console.log(r.existed ? `已停止并移除：${r.label}` : `没有安装 ${r.label}（已确保它没在运行）`);
      return undefined;
    }
    case 'publish-apk': {
      if (!arg) throw new Error('用法：publish-apk <APK 路径>');
      const { UpdateServer } = require('./update');
      const m = UpdateServer.publish(cfg.dataDir, arg);
      console.log(`已发布 ${m.packageName} ${m.versionName}（versionCode ${m.versionCode}），${(m.size / 1048576).toFixed(1)} MB\n  sha256 ${m.sha256}`);
      try {
        await simple(cfg, { cmd: 'update-published' }, (ev) => {
          console.log(ev.peer === 'PEER_READY' ? '已通知手机。' : '手机当前不在线，下次连上时会收到通知。');
        });
      } catch (e) {
        console.log('Agent 没有在运行；它启动后手机检查更新时会看到这个版本。');
      }
      return undefined;
    }
    // 本机指挥会话（手机上实时可见）：
    //   session-new <cwd> [mode] [title] [--model <id>]  → 打印 sid
    //   say <sid>                          → 消息正文从 stdin 读
    //   session-status <sid>               → JSON
    //   session-model <sid> <model>        → 切换模型，打印实际生效的模型
    case 'session-new': {
      const argv = process.argv.slice(1);
      const mi = argv.indexOf('--model');
      const model = mi >= 0 ? argv.splice(mi, 2)[1] : null;
      const [, , cwd, mode, ...title] = argv;
      return simple(cfg, { cmd: 'session-new', cwd: path.resolve(cwd || '.'), mode: mode || 'default', title: title.join(' ') || null, ...(model ? { model } : {}) }, (ev) => console.log(ev.sid));
    }
    case 'say': {
      const chunks = [];
      for await (const c of process.stdin) chunks.push(c);
      return simple(cfg, { cmd: 'say', sid: arg, text: Buffer.concat(chunks).toString('utf8').trim() }, (ev) => console.log(ev.cid));
    }
    case 'session-model':
      return simple(cfg, { cmd: 'session-model', sid: arg, model: process.argv[4] || '' }, (ev) => console.log(ev.model));
    case 'session-status':
      return simple(cfg, { cmd: 'session-status', sid: arg }, (ev) => { const { event, ...rest } = ev; console.log(JSON.stringify(rest)); });
    case 'status':
      return simple(cfg, { cmd: 'status' }, (ev) => {
        console.log(`relay: ${ev.relay}\n手机:  ${ev.peer}${ev.device ? `（${ev.device}）` : ''}`);
        if (ev.tampered) console.log('警告：paired.json 校验失败，所有连接都被拒绝。');
      });
    default:
      throw new Error(`未知命令：${cmd}`);
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
