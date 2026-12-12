/**
 * 应用内更新（Agent 端）：发布、检查、分块下载、临时消息不入 outbox。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { UpdateServer, parseBadging, MAX_CHUNK } = require('../v2/update');
const { Channel } = require('../v2/channel');
const { openDb } = require('../v2/db');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed++;
    console.log(`  ✗ ${name}: ${e.stack.split('\n').slice(0, 3).join(' | ')}`);
  }
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mychat-upd-'));
function fakeApk(dir, bytes) {
  const p = path.join(dir, 'x.apk');
  fs.writeFileSync(p, crypto.randomBytes(bytes));
  return p;
}
const info = (versionCode, versionName = `2.${versionCode}`) => () => ({ packageName: 'com.mychat', versionCode, versionName });
function fakeChannel() {
  const events = [];
  return {
    events,
    emit: (e) => events.push({ ...e, persistent: true }),
    emitTransient: (e) => { events.push({ ...e, persistent: false }); return true; },
    last: (t) => events.filter((e) => e.type === t).pop(),
  };
}

(async () => {
  await test('parseBadging 读取包名与版本', () => {
    const out = "package: name='com.mychat.sit' versionCode='3' versionName='2.1.0' platformBuildVersionName='14'\nsdkVersion:'28'";
    assert.deepStrictEqual(parseBadging(out), { packageName: 'com.mychat.sit', versionCode: 3, versionName: '2.1.0' });
    assert.throws(() => parseBadging('garbage'));
  });

  await test('发布：复制 APK、写 manifest（sha256 / size），不能回退到更低版本', () => {
    const data = tmp();
    const apk = fakeApk(tmp(), 1000);
    const m = UpdateServer.publish(data, apk, { readInfo: info(3) });
    assert.strictEqual(m.size, 1000);
    assert.strictEqual(m.sha256, crypto.createHash('sha256').update(fs.readFileSync(apk)).digest('hex'));
    assert.ok(fs.readFileSync(path.join(data, 'update', 'app.apk')).equals(fs.readFileSync(apk)));
    assert.strictEqual(fs.statSync(path.join(data, 'update', 'manifest.json')).mode & 0o777, 0o600);
    assert.throws(() => UpdateServer.publish(data, apk, { readInfo: info(2) }), /不能回退/);
    UpdateServer.publish(data, apk, { readInfo: info(3) }); // 同版本重新发布可以
    assert.deepStrictEqual(fs.readdirSync(path.join(data, 'update')).sort(), ['app.apk', 'manifest.json']); // 没有残留临时文件
  });

  await test('update_check：没有发布时 update=null；发布后返回版本信息', () => {
    const data = tmp();
    const ch = fakeChannel();
    const u = new UpdateServer({ dataDir: data, channel: ch, log: { info() {} } });
    u.handlers().update_check({ cid: 'c1' });
    assert.strictEqual(ch.last('update_check_result').update, null);
    UpdateServer.publish(data, fakeApk(tmp(), 10), { readInfo: info(5, '2.5.0') });
    u.handlers().update_check({ cid: 'c2' });
    const r = ch.last('update_check_result');
    assert.strictEqual(r.cid, 'c2');
    assert.strictEqual(r.update.versionCode, 5);
    assert.strictEqual(r.update.versionName, '2.5.0');
    assert.ok(r.persistent);
  });

  await test('分块下载：按块拼回原文件；分块是临时消息；块大小有上限', () => {
    const data = tmp();
    const apk = fakeApk(tmp(), MAX_CHUNK * 2 + 123);
    const m = UpdateServer.publish(data, apk, { readInfo: info(3) });
    const ch = fakeChannel();
    const u = new UpdateServer({ dataDir: data, channel: ch, log: { info() {} } });
    const parts = [];
    let off = 0;
    let eof = false;
    while (!eof) {
      u.handlers().update_chunk({ cid: `c${off}`, sha256: m.sha256, offset: off, length: 10 * MAX_CHUNK });
      const r = ch.last('update_chunk_result');
      assert.strictEqual(r.persistent, false);
      assert.strictEqual(r.offset, off);
      const b = Buffer.from(r.data, 'base64');
      assert.ok(b.length <= MAX_CHUNK);
      parts.push(b);
      off += b.length;
      eof = r.eof;
    }
    assert.strictEqual(parts.length, 3);
    assert.ok(Buffer.concat(parts).equals(fs.readFileSync(apk)));
  });

  await test('分块请求校验：sha256 不符 → update_changed；越界 → invalid_request；未发布 → update_not_found', () => {
    const data = tmp();
    const ch = fakeChannel();
    const u = new UpdateServer({ dataDir: data, channel: ch, log: { info() {} } });
    u.chunk({ cid: 'a', sha256: 'x', offset: 0, length: 10 });
    assert.strictEqual(ch.last('error').code, 'update_not_found');
    const m = UpdateServer.publish(data, fakeApk(tmp(), 100), { readInfo: info(3) });
    u.chunk({ cid: 'b', sha256: '0'.repeat(64), offset: 0, length: 10 });
    assert.strictEqual(ch.last('error').code, 'update_changed');
    u.chunk({ cid: 'c', sha256: m.sha256, offset: 100, length: 10 });
    assert.strictEqual(ch.last('error').code, 'invalid_request');
    u.chunk({ cid: 'd', sha256: m.sha256, offset: -1, length: 10 });
    assert.strictEqual(ch.last('error').code, 'invalid_request');
    assert.strictEqual(ch.events.filter((e) => e.type === 'update_chunk_result').length, 0);
  });

  await test('announce：推送持久事件 update_available', () => {
    const data = tmp();
    const ch = fakeChannel();
    const u = new UpdateServer({ dataDir: data, channel: ch, log: { info() {} } });
    assert.strictEqual(u.announce(), null);
    UpdateServer.publish(data, fakeApk(tmp(), 10), { readInfo: info(4) });
    u.announce();
    const e = ch.last('update_available');
    assert.ok(e.persistent);
    assert.strictEqual(e.update.versionCode, 4);
  });

  await test('Channel.emitTransient：在线时发出、不分配 seq、不写 outbox；离线时丢弃', () => {
    const db = openDb(':memory:');
    const ch = new Channel({ db, onMessage() {}, log: { info() {}, warn() {} } });
    assert.strictEqual(ch.emitTransient({ type: 'update_chunk_result', cid: 'x' }), false);
    const sent = [];
    ch.attach({ ready: true, sendInner: (m) => sent.push(m) });
    assert.strictEqual(ch.emitTransient({ type: 'update_chunk_result', cid: 'y', data: 'AA==' }), true);
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].seq, undefined);
    assert.strictEqual(sent[0].cid, 'y');
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 0);
  });

  console.log(`\n通过: ${passed}, 失败: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
})();
