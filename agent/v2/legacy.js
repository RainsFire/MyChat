/**
 * v1 App 的升级提示（设计文档 3.7）
 *
 * 收到 v1 的 key_init：完成裸 ECDH，只回一段固定的升级提示（chat_reply + chat_complete）。
 * 这条路径不处理任何命令，不读写会话，也不影响 v2 的状态。
 */

const { CryptoHelper } = require('../crypto');

const UPGRADE_TEXT =
  '这台 Mac 上的 MyChat Agent 已升级到 v2，需要配套的新版 App。\n\n' +
  '请安装 MyChat 2.x，然后在 Mac 终端运行 `node agent/v2/main.js pair` 扫码配对。';

/**
 * @param {object} msg key_init
 * @param {(obj: object) => boolean} send 外层发送
 * @param {object} [log]
 */
function answerLegacy(msg, send, log = console) {
  if (typeof msg.publicKey !== 'string' || msg.publicKey.length > 512) return;
  const helper = new CryptoHelper();
  let pub;
  try {
    pub = helper.initAsResponder(msg.publicKey);
  } catch (e) {
    log.warn?.(`[LEGACY] 无效的 v1 key_init: ${e.message}`);
    return;
  }
  log.info?.('[LEGACY] v1 App 连接，回复升级提示');
  send({ type: 'key_response', publicKey: pub });
  send({ type: 'encrypted', payload: helper.encrypt({ type: 'chat_reply', content: UPGRADE_TEXT }) });
  send({ type: 'encrypted', payload: helper.encrypt({ type: 'chat_complete' }) });
}

module.exports = { answerLegacy, UPGRADE_TEXT };
