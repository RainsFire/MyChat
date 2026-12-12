/**
 * v2 路径保护测试（设计文档 3.8，9.3 的 SEC-01~10 / SEC-14，SS-15）
 * 在临时主目录里构造 .ssh 等敏感目录；macOS 的 APFS 默认不区分大小写、不区分 Unicode 规范化形式。
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PathGuard, PathError } = require('../v2/pathguard');

let passed = 0;
let failed = 0;
const results = [];

async function test(name, fn) {
  try {
    await fn();
    passed++;
    results.push(`  ✓ ${name}`);
  } catch (e) {
    failed++;
    results.push(`  ✗ ${name}: ${e.stack.split('\n').slice(0, 2).join(' | ')}`);
  }
}

function denied(fn, code = 'path_denied') {
  assert.throws(fn, (e) => e instanceof PathError && e.code === code, `expected ${code}`);
}

const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mychat-pg-')));
const HOME = path.join(ROOT, 'alex');
const SIBLING = path.join(ROOT, 'alex2');
for (const d of [HOME, SIBLING, `${HOME}/.ssh`, `${HOME}/Projects/app`, `${HOME}/.config/gh`, `${HOME}/Library/Keychains`, `${HOME}/café`]) {
  fs.mkdirSync(d, { recursive: true });
}
fs.writeFileSync(`${HOME}/.ssh/id_ed25519`, 'SECRET');
fs.writeFileSync(`${HOME}/.netrc`, 'machine x');
fs.writeFileSync(`${HOME}/Projects/app/README.md`, 'hello');
fs.writeFileSync(`${SIBLING}/x.txt`, 'x');
const caseInsensitive = fs.existsSync(`${HOME}/.SSH`);

const g = new PathGuard({ home: HOME, extraDeny: ['café', 'Projects/app/secret'], log: { warn() {} } });

async function run() {
  console.log('\n=== v2 路径保护测试 ===\n');

  await test('DIR-01 新建文件夹：主目录下可建；拒绝目录、拒绝名、非法名、已存在、主目录外都被拒', async () => {
    const p = g.makeDir('~/Projects', '新项目');
    assert.strictEqual(p, `${HOME}/Projects/新项目`);
    assert.ok(fs.statSync(p).isDirectory());
    denied(() => g.makeDir('~/Projects', '新项目'), 'already_exists');
    denied(() => g.makeDir('~', '.ssh'));
    denied(() => g.makeDir('~/.ssh', 'x'));
    denied(() => g.makeDir('~', 'café')); // 自定义拒绝列表
    for (const bad of ['', '  ', '.', '..', 'a/b', 'a\nb', 'x'.repeat(256)]) denied(() => g.makeDir('~/Projects', bad), 'invalid_request');
    denied(() => g.makeDir(SIBLING, 'x'));
    denied(() => g.makeDir('~/nope', 'x'), 'path_not_found');
    assert.ok(!fs.existsSync(`${SIBLING}/x`));
  });

  await test('SEC-01 dir_list ~/.ssh → path_denied', async () => {
    denied(() => g.listDir('~/.ssh'));
    denied(() => g.listDir(`${HOME}/.ssh`));
    denied(() => g.resolve('~/.ssh/id_ed25519'));
  });

  await test('SEC-02 ~/Projects/../.ssh：规范化后被拒绝', async () => {
    denied(() => g.listDir('~/Projects/../.ssh'));
  });

  await test('SEC-03 指向 ~/.ssh 的软链接：被拒绝；dir_list 中也不出现', async () => {
    fs.symlinkSync(`${HOME}/.ssh`, `${HOME}/Projects/keys`);
    fs.symlinkSync(`${HOME}/.ssh/id_ed25519`, `${HOME}/Projects/key-file`);
    denied(() => g.listDir('~/Projects/keys'));
    denied(() => g.resolve('~/Projects/key-file'));
    fs.symlinkSync('/etc', `${HOME}/Projects/etc-link`);
    const names = g.listDir('~/Projects').entries.map((e) => e.name);
    assert.ok(!names.includes('keys') && !names.includes('key-file') && !names.includes('etc-link'), names.join(','));
  });

  await test('SEC-04 /etc：主目录之外，被拒绝', async () => {
    denied(() => g.listDir('/etc'));
    denied(() => g.listDir('/'));
  });

  await test('SEC-05 ~/.SSH（大小写不同）：inode 比较后被拒绝', async () => {
    if (!caseInsensitive) {
      results.push('    （文件系统区分大小写，仅检查名字兜底）');
    }
    denied(() => g.listDir('~/.SSH'));
    denied(() => g.resolve('~/.Ssh/id_ed25519'));
  });

  await test('SEC-06 NFD 形式的路径：被拒绝（自定义拒绝项 café）', async () => {
    const nfd = `${HOME}/café`;
    assert.notStrictEqual(nfd, `${HOME}/café`);
    denied(() => g.listDir(nfd));
  });

  await test('SEC-07 /…/alex2（前缀相似）：带分隔符判断后被拒绝', async () => {
    denied(() => g.listDir(SIBLING));
    denied(() => g.resolve(`${SIBLING}/x.txt`));
  });

  await test('SEC-08 检查后、打开前把文件换成软链接：O_NOFOLLOW / inode 比对后被拒绝', async () => {
    const f = `${HOME}/Projects/app/swap.txt`;
    fs.writeFileSync(f, 'ok');
    denied(() => g.openForRead(f, {
      afterCheck: (real) => {
        fs.unlinkSync(real);
        fs.symlinkSync(`${HOME}/.ssh/id_ed25519`, real);
      },
    }));
    // O_NOFOLLOW 只保护最后一级：把**父目录**换成指向 ~/.ssh 的软链接，由打开后的重新解析拦住
    fs.mkdirSync(`${HOME}/Projects/d`);
    fs.writeFileSync(`${HOME}/Projects/d/id_ed25519`, 'harmless');
    denied(() => g.openForRead(`${HOME}/Projects/d/id_ed25519`, {
      afterCheck: () => {
        fs.renameSync(`${HOME}/Projects/d`, `${HOME}/Projects/d-old`);
        fs.symlinkSync(`${HOME}/.ssh`, `${HOME}/Projects/d`);
      },
    }));
  });

  await test('SEC-09 指向敏感文件的硬链接：nlink > 1，被拒绝', async () => {
    fs.linkSync(`${HOME}/.ssh/id_ed25519`, `${HOME}/Projects/app/innocent.txt`);
    denied(() => g.openForRead(`${HOME}/Projects/app/innocent.txt`));
  });

  await test('正常文件可以读取', async () => {
    const r = g.openForRead('~/Projects/app/README.md');
    assert.strictEqual(r.size, 5);
    assert.strictEqual(fs.readFileSync(r.fd, 'utf8'), 'hello');
    fs.closeSync(r.fd);
  });

  await test('SEC-10 disallowedTools：每个拒绝路径都有 Read 和 Edit 两条；文件不加 /**', async () => {
    const rules = g.disallowedTools();
    assert.ok(rules.includes(`Read(/${HOME}/.ssh/**)`));
    assert.ok(rules.includes(`Edit(/${HOME}/.ssh/**)`));
    assert.ok(rules.includes(`Read(/${HOME}/.netrc)`));
    assert.ok(rules.includes(`Edit(/${HOME}/.netrc)`));
    assert.ok(rules.includes(`Read(/${HOME}/.zsh_history)`), '不存在的文件也下发规则');
    assert.ok(rules.includes(`Read(/${HOME}/.SSH/**)`), 'V5：大小写变体');
    for (const r of rules.filter((x) => x.startsWith('Read('))) assert.ok(rules.includes(r.replace('Read(', 'Edit(')));
    assert.ok(rules.every((r) => r.includes('(//')));
  });

  await test('SEC-14 自定义拒绝列表：dir_list 与 disallowedTools 都生效（包括还不存在的路径）', async () => {
    denied(() => g.resolve('~/Projects/app/secret'));
    fs.mkdirSync(`${HOME}/Projects/app/secret`);
    denied(() => g.listDir('~/Projects/app/secret'));
    assert.ok(!g.listDir('~/Projects/app').entries.some((e) => e.name === 'secret'));
    assert.ok(g.disallowedTools().includes(`Read(/${HOME}/Projects/app/secret/**)`));
  });

  await test('SS-15 目录浏览：拒绝项不显示，目录在前，主目录本身可以浏览', async () => {
    const { path: p, entries } = g.listDir('~');
    assert.strictEqual(p, HOME);
    const names = entries.map((e) => e.name);
    for (const hidden of ['.ssh', '.config', '.netrc', 'café']) assert.ok(!names.includes(hidden), hidden);
    assert.ok(names.includes('Projects') && names.includes('Library'));
    assert.ok(!g.listDir('~/Library').entries.some((e) => e.name === 'Keychains'));
    const firstFile = entries.findIndex((e) => !e.isDir);
    assert.ok(firstFile === -1 || entries.slice(firstFile).every((e) => !e.isDir));
  });

  await test('无效输入：相对路径、NUL、不存在', async () => {
    denied(() => g.resolve('Projects'), 'invalid_request');
    denied(() => g.resolve('~/a\0b'), 'invalid_request');
    denied(() => g.resolve('~/nope'), 'path_not_found');
    denied(() => g.checkDir('~/Projects/app/README.md'), 'path_not_found');
  });

  await test('createExclusive：O_EXCL 不覆盖，重名加序号；不跟随软链接', async () => {
    const dir = `${HOME}/Projects/up`;
    fs.mkdirSync(dir);
    const a = g.createExclusive(dir, 'doc.pdf');
    fs.closeSync(a.fd);
    const b = g.createExclusive(dir, 'doc.pdf');
    fs.closeSync(b.fd);
    assert.deepStrictEqual([a.name, b.name], ['doc.pdf', 'doc (1).pdf']);
    assert.strictEqual(fs.statSync(a.path).mode & 0o777, 0o600);
    fs.symlinkSync(`${HOME}/.netrc`, `${dir}/link.txt`);
    const c = g.createExclusive(dir, 'link.txt');
    fs.closeSync(c.fd);
    assert.strictEqual(c.name, 'link (1).txt');
    assert.strictEqual(fs.readFileSync(`${HOME}/.netrc`, 'utf8'), 'machine x', '没有写穿软链接');
    denied(() => g.createExclusive(dir, '../evil'), 'invalid_request');
  });

  await test('~/.mychat 被拒绝，但 ~/.mychat-files 不受影响', async () => {
    fs.mkdirSync(`${HOME}/.mychat`);
    fs.mkdirSync(`${HOME}/.mychat-files/uploads`, { recursive: true });
    denied(() => g.listDir('~/.mychat'));
    assert.strictEqual(g.checkDir('~/.mychat-files/uploads'), `${HOME}/.mychat-files/uploads`);
  });

  console.log(results.join('\n'));
  console.log(`\n通过: ${passed}, 失败: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

run();
