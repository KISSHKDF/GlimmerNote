#!/usr/bin/env node
/**
 * 原子写 fsync 回归：真实临时目录，只有 fsync 注入 EIO / ENOSPC。
 * rename 仅透传计数；故障必须在完整临时文件写好后发生，旧目标逐字节保留。
 * 旧吞错行为只在内存模块中恢复，同一组判据必须能拒绝它，不改生产源码。
 * 用法：node tests/neg-atomic-flush.cjs；0=PASS，1=FAIL。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const SOURCE = path.join(__dirname, '..', 'src', 'tools', '_安全写.mjs');
let total = 0, failed = 0;
function A(name, ok, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`${ok ? '[OK]  ' : '[FAIL]'} ${name}${detail ? ' → ' + detail : ''}`);
}

const WRITERS = [
  {
    name: 'writeJsonAtomic', file: 'db.json',
    old: Buffer.from('{"items":["OLD"],"note":"旧值"}\n'),
    next: Buffer.from('{"items":["NEW"],"note":"新值"}\n'),
    write: (api, file) => api.writeJsonAtomic(file, { items: ['NEW'], note: '新值' }),
  },
  {
    name: 'writeTextAtomic', file: 'page.txt',
    old: Buffer.from('OLD\r\n旧值\0'), next: Buffer.from('NEW\n新值\0'),
    write: (api, file) => api.writeTextAtomic(file, 'NEW\n新值\0'),
  },
  {
    name: 'writeBytesAtomic', file: 'image.bin',
    old: Buffer.from([0, 255, 128, 13, 10, 65]), next: Buffer.from([255, 0, 129, 10, 66]),
    write: (api, file) => api.writeBytesAtomic(file, Buffer.from([255, 0, 129, 10, 66])),
  },
];

function exercise(api, writer, code, root) {
  const dir = fs.mkdtempSync(path.join(root, 'gn-atomic-flush-'));
  const file = path.join(dir, writer.file);
  fs.writeFileSync(file, writer.old);
  const originals = { fsync: fs.fsyncSync, rename: fs.renameSync };
  const seen = { fsync: 0, rename: 0, staged: false, fd: null };
  const injectedMessage = `${code}: injected fsync failure`;
  let result, error;
  fs.fsyncSync = function (fd) {
    seen.fsync++;
    seen.fd = fd;
    const temps = fs.readdirSync(dir).filter(n => n.startsWith(writer.file + '.tmp-'));
    seen.staged = temps.length === 1 &&
      fs.readFileSync(path.join(dir, temps[0])).equals(writer.next) &&
      fs.readFileSync(file).equals(writer.old);
    if (code) throw Object.assign(new Error(injectedMessage), { code, syscall: 'fsync' });
    return originals.fsync(fd);
  };
  fs.renameSync = function (from, to) {
    seen.rename++;
    return originals.rename(from, to);
  };
  try { result = writer.write(api, file); }
  catch (e) { error = e; }
  finally {
    fs.fsyncSync = originals.fsync;
    fs.renameSync = originals.rename;
  }
  let closed = false;
  if (seen.fd !== null) {
    try { fs.fstatSync(seen.fd); }
    catch (e) { closed = e.code === 'EBADF'; }
  }
  const bytes = fs.readFileSync(file);
  const checks = [
    ['fsync 确实执行一次', seen.fsync === 1],
    ['fsync 前完整临时文件与旧目标均在', seen.staged],
    code
      ? ['抛出原始 I/O 信息', !!error && error.message.includes('[安全写]') && error.message.includes(injectedMessage)]
      : ['正常返回目标路径', !error && result === file],
    code ? ['旧目标字节未变', bytes.equals(writer.old)] : ['新目标字节完整', bytes.equals(writer.next)],
    code ? ['未调用 rename', seen.rename === 0] : ['正常 rename 一次', seen.rename === 1],
    ['无 .tmp 残留', fs.readdirSync(dir).filter(n => n.includes('.tmp')).length === 0],
    ['临时文件句柄已关闭', closed],
  ];
  return { checks, success: !error && result === file && bytes.equals(writer.next) };
}

function restoreLegacyInMemory(source) {
  for (const name of ['writeJsonAtomic', 'writeTextAtomic']) {
    const start = source.indexOf(`export function ${name}(`);
    const end = source.indexOf('\n}\n', start);
    if (start < 0 || end < 0) throw new Error(`找不到 ${name} 的源码边界`);
    const body = source.slice(start, end);
    const flush = /^[ \t]*(?:try \{ )?fs\.fsyncSync\(fd\);(?: \} catch \{ \})?[^\n]*$/gm;
    if ([...body.matchAll(flush)].length !== 1) throw new Error(`${name} 的 fsync 锚点不唯一`);
    source = source.slice(0, start) + body.replace(flush, '    try { fs.fsyncSync(fd); } catch { }') + source.slice(end);
  }
  return source;
}

(async () => {
  const sourceBefore = fs.readFileSync(SOURCE);
  const api = await import(pathToFileURL(SOURCE).href);
  const legacySource = restoreLegacyInMemory(sourceBefore.toString('utf8'));
  const legacy = await import('data:text/javascript;base64,' + Buffer.from(legacySource).toString('base64'));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-atomic-flush-' + process.pid + '-'));
  try {
    for (const writer of WRITERS) {
      for (const code of [null, 'EIO', 'ENOSPC']) {
        const out = exercise(api, writer, code, root);
        for (const [name, ok] of out.checks) A(`${writer.name} ${code || '正常'}：${name}`, ok);
      }
    }
    for (const writer of WRITERS.slice(0, 2)) {
      const normal = exercise(legacy, writer, null, root);
      A(`阴性 ${writer.name}：内存旧实现正常对照可运行`, normal.checks.every(([, ok]) => ok));
      for (const code of ['EIO', 'ENOSPC']) {
        const out = exercise(legacy, writer, code, root);
        const rejected = out.checks.filter(([, ok]) => !ok).map(([name]) => name);
        A(`阴性 ${writer.name} ${code}：故障确实在完整临时文件上注入`, out.checks.slice(0, 2).every(([, ok]) => ok));
        A(`阴性 ${writer.name} ${code}：同一判据捕获吞错、覆盖旧目标和 rename`,
          out.success && rejected.length === 3 &&
          ['抛出原始 I/O 信息', '旧目标字节未变', '未调用 rename'].every(name => rejected.includes(name)),
          rejected.join(' / '));
      }
    }
    A('阴性对照未修改生产源码字节', fs.readFileSync(SOURCE).equals(sourceBefore));
  } finally {
    // 仅删除本次 mkdtemp 创建、具有固定前缀且位于系统临时目录的合成夹具。
    if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith('gn-atomic-flush-')) {
      throw new Error('拒绝清理非本测试临时目录');
    }
    fs.rmSync(root, { recursive: true, force: true });
    A('合成临时目录已清理', !fs.existsSync(root));
  }
})().catch(e => {
  A('定向回归完整执行', false, e.stack || String(e));
}).finally(() => {
  console.log(`\nRESULT=${failed ? 'FAIL' : 'PASS'} 断言=${total} 失败=${failed}`);
  process.exitCode = failed ? 1 : 0;
});
