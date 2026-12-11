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
 *
 * 环境变量：
 *   MYCHAT_RELAY_URL / MYCHAT_USER / MYCHAT_PASS   relay 地址和账号
 *   MYCHAT_ENV          production（默认）或 sit；sit 的数据放在 ~/.mychat/sit，钥匙串条目前缀 mychat-sit
 *   MYCHAT_DATA_DIR     覆盖数据目录（测试用）
 *   MYCHAT_KEYSTORE=file  密钥存在数据目录的文件里而不是钥匙串（仅测试用）
 */

const os = require('os');
const path = require('path');
const readline = require('readline');
const WebSocket = require('ws');

const { AgentDaemon } = require('./daemon');
const { MacKeychain, FileKeyStore } = require('./keystore');
const { controlRequest } = require('./control');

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
  if (!cfg.password) log.warn('[AGENT] 没有设置 MYCHAT_PASS');
  const daemon = new AgentDaemon({ ...cfg, log, createSocket: (url) => new WebSocket(url) });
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
