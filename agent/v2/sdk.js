/**
 * 加载 Claude Agent SDK（真实或假的）
 *
 * - 真实 SDK 只提供 ESM，用动态 import 加载（第二部分）。版本锁定为 0.3.331。
 * - MYCHAT_FAKE_SDK=1 时加载 agent/test/fake-sdk.js，整条链路可以零费用联调（9.1）。
 *   此时 Agent 拒绝读取 API key（9.1 防护）。
 */

const EXPECTED_VERSION = '0.3.331';

function isFakeMode() {
  return process.env.MYCHAT_FAKE_SDK === '1';
}

/**
 * @param {object} [fakeConfig] 假 SDK 的配置（剧本等）
 * @returns {Promise<object>} { query, listSessions, getSessionMessages, renameSession, isFake? }
 */
async function loadSdk(fakeConfig) {
  if (isFakeMode()) {
    if (globalThis.__MYCHAT_REAL_SDK_LOADED__) throw new Error('真实 SDK 已加载，不能再使用假 SDK');
    const { createFakeSdk } = require('../test/fake-sdk');
    return createFakeSdk(fakeConfig);
  }
  if (globalThis.__MYCHAT_FAKE_SDK_LOADED__) throw new Error('假 SDK 已加载，不能再加载真实 SDK');
  globalThis.__MYCHAT_REAL_SDK_LOADED__ = true;
  const sdk = await import('@anthropic-ai/claude-agent-sdk');
  try {
    const pkg = require('@anthropic-ai/claude-agent-sdk/package.json');
    if (pkg.version !== EXPECTED_VERSION) {
      console.warn(`[SDK] 版本 ${pkg.version} 与设计基准 ${EXPECTED_VERSION} 不一致`);
    }
  } catch (e) {
    /* package.json 未导出时忽略 */
  }
  return sdk;
}

module.exports = { loadSdk, isFakeMode, EXPECTED_VERSION };
