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
const { spawnSync } = require('child_process');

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
    /* A requested safety backup is a precondition; verify both the primitive
       writer and the pending CLI retain old bytes and emit no false ✔ receipt. */
    {
      const dir = path.join(root, 'gn-backup-required');
      fs.mkdirSync(dir);
      const file = path.join(dir, 'db.json');
      const old = Buffer.from('{"items":["OLD"]}\n');
      fs.writeFileSync(file, old);
      const originalCopy = fs.copyFileSync;
      let error = null;
      fs.copyFileSync = function (from, to, ...args) {
        if (String(to).includes('_备份-真源')) throw Object.assign(new Error('EIO: injected backup failure'), { code: 'EIO' });
        return originalCopy.call(this, from, to, ...args);
      };
      try { api.writeJsonAtomic(file, { items: ['NEW'] }, { backup: true }); }
      catch (e) { error = e; }
      finally { fs.copyFileSync = originalCopy; }
      A('backup=true 备份失败会抛错', !!error && /备份/.test(error.message));
      A('backup=true 备份失败不替换目标', fs.readFileSync(file).equals(old));
      A('backup=true 备份失败不留临时文件', fs.readdirSync(dir).filter(n => n.includes('.tmp-')).length === 0);

      const lib = path.join(root, 'pending-lib');
      fs.mkdirSync(lib);
      const ledger = { note: '合成测试', seq: 1, items: [{ id: 'T001', student: '合成样本', subject: '语文', cardId: 'M0001',
        source: '', qRef: '', box: null, kind: '系统维护', askWho: '系统', question: '合成写入故障测试', detail: '', raisedAt: '2026-01-01',
        status: '未确认', answer: '', resolvedAt: '', evidence: '' }] };
      const ledgerPath = path.join(lib, '_待确认.json');
      const originalLedger = Buffer.from(JSON.stringify(ledger, null, 1) + '\n');
      fs.writeFileSync(ledgerPath, originalLedger);
      // _备份-真源 is deliberately a file, so the production backup mkdir fails before replace.
      fs.writeFileSync(path.join(lib, '_备份-真源'), 'synthetic obstruction');
      const pkg = path.join(root, 'resolve.json');
      fs.writeFileSync(pkg, JSON.stringify({ resolves: [{ id: 'T001', action: '答', answer: '合成答案' }] }));
      const tool = path.join(path.dirname(SOURCE), '_待确认.mjs');
      const cli = spawnSync(process.execPath, [tool, '同步', '--file', pkg], {
        encoding: 'utf8', env: Object.assign({}, process.env, { CTB_DATA: lib }), timeout: 30000,
      });
      A('待办 CLI 备份失败退出非零', cli.status !== 0, 'code=' + cli.status);
      A('待办 CLI 持久化失败前没有打印 ✔ 成功回执', !/✔\s*T001/.test(cli.stdout || ''), (cli.stdout || '').slice(0, 220));
      A('待办 CLI 持久化失败时原台账逐字节未变', fs.readFileSync(ledgerPath).equals(originalLedger));

      const goodLib = path.join(root, 'pending-lib-good');
      fs.mkdirSync(goodLib);
      const goodLedgerPath = path.join(goodLib, '_待确认.json');
      fs.writeFileSync(goodLedgerPath, originalLedger);
      const goodPkg = path.join(root, 'resolve-good.json');
      fs.writeFileSync(goodPkg, JSON.stringify({ resolves: [{ id: 'T001', action: '答', answer: '合成成功答案' }] }));
      const good = spawnSync(process.execPath, [tool, '同步', '--file', goodPkg], {
        encoding: 'utf8', env: Object.assign({}, process.env, { CTB_DATA: goodLib }), timeout: 30000,
      });
      const goodAfter = JSON.parse(fs.readFileSync(goodLedgerPath, 'utf8'));
      A('正常待办同步仍成功退出', good.status === 0, 'code=' + good.status);
      A('正常待办同步在落盘后输出逐条成功回执', /✔\s*T001/.test(good.stdout || ''));
      A('正常待办同步确实写入合成结论', goodAfter.items[0].status === '已确认' && goodAfter.items[0].answer === '合成成功答案');

      const idLib = path.join(root, 'pending-id-lib');
      fs.mkdirSync(idLib);
      fs.writeFileSync(path.join(idLib, '_待确认.json'), JSON.stringify({ note: '合成编号水位线', seq: 999, items: [] }));
      const add = spawnSync(process.execPath, [tool, '加', '--student', '合成样本', '--q', '合成编号测试？', '--force'], {
        encoding: 'utf8', env: Object.assign({}, process.env, { CTB_DATA: idLib }), timeout: 30000,
      });
      A('编号到四位时 CLI 正常落库', add.status === 0, 'code=' + add.status + ' err=' + String(add.stderr || '').slice(0, 160));
      A('编号到四位时 CLI 回执包含完整 T1000', /已加\s+T1000\b/.test(add.stdout || ''), (add.stdout || '').split(/\r?\n/)[0] || '');
    }
    {
      const dir = path.join(root, 'gn-backup-collision');
      fs.mkdirSync(dir);
      const file = path.join(dir, 'db.json'), sourceBytes = Buffer.from('{"items":["SOURCE"]}\n');
      fs.writeFileSync(file, sourceBytes);
      const originalDate = global.Date, originalCopy = fs.copyFileSync;
      const stamp = '20261215-212345678', kept = [];
      for (let i = 0; i < 100; i++) {
        const suffix = i ? '-' + i : '';
        const dst = path.join(dir, 'db-' + stamp + suffix + '.json');
        const bytes = Buffer.from('EXISTING-' + i + '\n'); fs.writeFileSync(dst, bytes); kept.push([dst, bytes]);
      }
      global.Date = class extends originalDate {
        constructor(...args) { super(...(args.length ? args : [new originalDate('2026-12-15T21:23:45.678Z').getTime()])); }
        static now() { return new originalDate('2026-12-15T21:23:45.678Z').getTime(); }
      };
      let attempts = 0, error = null;
      fs.copyFileSync = function (from, to, ...args) {
        if (path.resolve(from) === path.resolve(file) && path.dirname(to) === dir) {
          attempts++;
          throw Object.assign(new Error('EEXIST: occupied backup name'), { code: 'EEXIST' });
        }
        return originalCopy.call(this, from, to, ...args);
      };
      try { api.backupJson(file, { dir }); } catch (e) { error = e; }
      finally { fs.copyFileSync = originalCopy; global.Date = originalDate; }
      A('备份重名达到100次后 fail-closed', !!error && /EEXIST/.test(error.message) && attempts === 100, 'attempts=' + attempts);
      A('100个既有同名备份均逐字节保留', kept.every(([p, bytes]) => fs.existsSync(p) && fs.readFileSync(p).equals(bytes)));
      A('备份重名失败不改动源目标', fs.readFileSync(file).equals(sourceBytes));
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
