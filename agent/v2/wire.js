/**
 * v2 协议的二进制编码工具
 *
 * 所有需要签名或计算 MAC 的内容都用"长度前缀拼接"编码，
 * 不依赖 JSON 序列化细节，保证 Node 与 Kotlin 两端计算结果一致。
 */

/**
 * 4 字节大端长度 + 数据
 * @param {Buffer|string} data 字符串按 UTF-8 编码
 * @returns {Buffer}
 */
function lp(data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(buf.length);
  return Buffer.concat([len, buf]);
}

/**
 * 域分隔串 + 若干字段的长度前缀拼接
 * @param {string} label 域分隔串（不带长度前缀，放在最前面）
 * @param {Array<Buffer|string>} fields
 * @returns {Buffer}
 */
function encode(label, fields) {
  return Buffer.concat([Buffer.from(label, 'utf8'), ...fields.map(lp)]);
}

function b64(buf) {
  return Buffer.from(buf).toString('base64');
}

/**
 * 严格的 base64 解码：格式错误或长度不符时抛错
 * @param {string} str
 * @param {number} [expectedLen] 期望的字节数
 * @returns {Buffer}
 */
function unb64(str, expectedLen) {
  if (typeof str !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(str)) {
    throw new Error('invalid base64');
  }
  const buf = Buffer.from(str, 'base64');
  if (expectedLen !== undefined && buf.length !== expectedLen) {
    throw new Error(`invalid length: expected ${expectedLen}, got ${buf.length}`);
  }
  return buf;
}

module.exports = { lp, encode, b64, unb64 };
