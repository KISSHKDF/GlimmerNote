#!/usr/bin/env node
/**
 * 事务恢复失败必须阻断后续写入（真实 TEMP 文件 + 定点故障注入）。
 * 仅 import 安全写模块；库、事务区、旧布局和 LOCALAPPDATA 全部隔离。
 * 阴性对照只修改内存 data: 模块副本，不覆盖生产源码。
 * 用法：node tests/neg-transaction-recovery-block.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = path.join(ROOT, 'src', 'tools', '_安全写.mjs');
const TEMP_BASE = path.resolve(os.tmpdir());
const TEMP = fs.mkdtempSync(path.join(TEMP_BASE, 'ctb-txn-recovery-'));
const ENV_KEYS = ['CTB_TXN_DIR', 'CTB_LEGACY_TXN_BASE', 'LOCALAPPDATA', 'CTB_LOCK_TOKEN', 'CTB_TEST_LIB'];
const savedEnv = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
let count = 0, fails = 0, serial = 0;
function A(name, ok, detail) {
  count++;
  if (!ok) fails++;
  console.log((ok ? '[OK] ' : '[FAIL] ') + name + (detail ? ' → ' + detail : ''));
}
function restoreEnv(values) {
  for (const k of ENV_KEYS) {
    if (values[k] === undefined) delete process.env[k];
    else process.env[k] = values[k];
  }
}
function insideTemp(p) {
  const abs = path.resolve(p), rel = path.relative(TEMP, abs);
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw new Error('测试路径越出隔离区：' + abs);
  return abs;
}
function withCase(label, body) {
  const beforeEnv = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
  const dir = insideTemp(path.join(TEMP, String(++serial) + '-' + label));
  const root = insideTemp(path.join(dir, 'library'));
  fs.mkdirSync(root, { recursive: true });
  process.env.CTB_TXN_DIR = insideTemp(path.join(dir, 'transactions'));
  process.env.CTB_LEGACY_TXN_BASE = insideTemp(path.join(dir, 'legacy'));
  process.env.LOCALAPPDATA = insideTemp(path.join(dir, 'local-app-data'));
  process.env.CTB_TEST_LIB = path.join(ROOT, 'fixtures', '库-形状');
  delete process.env.CTB_LOCK_TOKEN;
  try { return body(root); } finally { restoreEnv(beforeEnv); }
}
function treeBytes(dir) {
  insideTemp(dir);
  if (!fs.existsSync(dir)) return null;
  const rows = [];
  function walk(p) {
    for (const ent of fs.readdirSync(p, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const f = insideTemp(path.join(p, ent.name));
      if (ent.isDirectory()) { rows.push([path.relative(dir, f), 'dir']); walk(f); }
      else rows.push([path.relative(dir, f), crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')]);
    }
  }
  walk(dir);
  return JSON.stringify(rows);
}
function capture(mod, root) {
  const journal = insideTemp(mod.journalPathOf(root));
  const raw = fs.existsSync(journal) ? fs.readFileSync(journal, 'utf8') : null;
  let snapDir = null;
  if (raw) { try { snapDir = JSON.parse(raw).dir; } catch { } }
  return { journal, raw, snapDir, snapshots: snapDir ? treeBytes(snapDir) : null };
}
function sameCapture(a, b) { return a.raw === b.raw && a.snapDir === b.snapDir && a.snapshots === b.snapshots; }
function faultUnlink(target, body) {
  const exact = insideTemp(target), original = fs.unlinkSync;
  fs.unlinkSync = function (p, ...args) {
    if (path.resolve(String(p)) === exact) {
      const err = new Error('EACCES: injected unlink refusal');
      err.code = 'EACCES';
      throw err;
    }
    return original.call(fs, p, ...args);
  };
  try { return body(); } finally { fs.unlinkSync = original; }
}
function asAbandoned(journal) {
  const j = JSON.parse(fs.readFileSync(journal, 'utf8'));
  j.pid = 0; // 合成已退出的持有者；同进程 journal 会被 recoverTransactions 有意跳过。
  fs.writeFileSync(journal, JSON.stringify(j), 'utf8');
}
function blocked(r) { return !!r.error && !r.called && r.preserved && r.lockReleased && r.tokenReleased; }

function recoveryFailure(mod) {
  return withCase('failed-recovery', root => {
    const existing = path.join(root, 'existing.txt'), added = path.join(root, 'new.txt');
    fs.writeFileSync(existing, 'before', 'utf8');
    const tx = mod.openTransaction(root, { label: 'abandoned transaction' });
    tx.writeText(existing, 'after');
    tx.writeText(added, 'new file');
    let rollbackFailed = false, called = false, error = null;
    return faultUnlink(added, () => {
      const rollback = tx.rollback();
      rollbackFailed = rollback.failed.length === 1;
      asAbandoned(mod.journalPathOf(root));
      const before = capture(mod, root);
      try {
        mod.withLibWrite(root, 'must not run', next => {
          called = true;
          next.writeText(path.join(root, 'callback.txt'), 'unexpected');
        }, { timeoutMs: 1000 });
      } catch (e) { error = e; }
      const after = capture(mod, root);
      return {
        rollbackFailed, called, error,
        preserved: sameCapture(before, after),
        snapshotPresent: before.snapshots !== null && before.snapshots !== '[]',
        lockReleased: !fs.existsSync(mod.lockPathOf(root)),
        tokenReleased: process.env.CTB_LOCK_TOKEN === undefined,
        markerAbsent: !fs.existsSync(path.join(root, 'callback.txt')),
      };
    });
  });
}

function rejectOverwrite(mod) {
  return withCase('existing-journal', root => {
    const f = path.join(root, 'value.txt');
    fs.writeFileSync(f, 'before', 'utf8');
    const first = mod.openTransaction(root, { label: 'first unresolved transaction' });
    first.writeText(f, 'after');
    const before = capture(mod, root);
    let error = null;
    try { mod.openTransaction(root, { label: 'second must not overwrite' }); } catch (e) { error = e; }
    return { error, preserved: sameCapture(before, capture(mod, root)), value: fs.readFileSync(f, 'utf8') };
  });
}

function commitFailure(mod) {
  return withCase('commit-failure', root => {
    const f = path.join(root, 'value.txt');
    fs.writeFileSync(f, 'before', 'utf8');
    const tx = mod.openTransaction(root, { label: 'commit EACCES' });
    tx.writeText(f, 'after');
    const before = capture(mod, root);
    let error = null;
    faultUnlink(before.journal, () => { try { tx.commit(); } catch (e) { error = e; } });
    const preserved = sameCapture(before, capture(mod, root));
    const result = tx.rollback(); // 故障已解除；失败的 commit 不能把 done 提前置 true。
    return {
      error, preserved,
      restored: !!result && result.failed.length === 0 && fs.readFileSync(f, 'utf8') === 'before',
      cleaned: !fs.existsSync(before.journal) && !fs.existsSync(before.snapDir),
    };
  });
}

function malformedJournal(mod, malformed) {
  return withCase('malformed-journal', root => {
    const journal = insideTemp(mod.journalPathOf(root));
    const snapDir = insideTemp(path.join(path.dirname(journal), 'txn-malformed-fixture'));
    fs.mkdirSync(snapDir);
    fs.writeFileSync(path.join(snapDir, 'original.txt'), 'recovery evidence', 'utf8');
    const raw = malformed === true ? '{"entries":' : JSON.stringify({ pid: 0, dir: snapDir, entries: malformed === false ? {} : [malformed] });
    fs.writeFileSync(journal, raw, 'utf8');
    const snapshots = treeBytes(snapDir);
    let error = null, called = false;
    try { mod.withLibWrite(root, 'must not erase malformed journal', () => { called = true; }, { timeoutMs: 1000 }); }
    catch (e) { error = e; }
    return {
      error, called,
      preserved: fs.existsSync(journal) && fs.readFileSync(journal, 'utf8') === raw && treeBytes(snapDir) === snapshots,
      lockReleased: !fs.existsSync(mod.lockPathOf(root)),
      tokenReleased: process.env.CTB_LOCK_TOKEN === undefined,
    };
  });
}

function legacyFailure(mod) {
  return withCase('legacy-failed-recovery', root => {
    const key = crypto.createHash('sha1').update(root.toLowerCase()).digest('hex').slice(0, 16);
    const dir = path.join(process.env.CTB_LEGACY_TXN_BASE, 'glimmernote-write-state', key);
    const snapDir = path.join(dir, 'txn-legacy'), added = path.join(root, 'legacy-new.txt');
    fs.mkdirSync(snapDir, { recursive: true });
    fs.writeFileSync(path.join(snapDir, 'evidence.txt'), 'legacy recovery evidence');
    fs.writeFileSync(added, 'incomplete legacy write');
    const journal = path.join(dir, 'journal.json');
    const raw = JSON.stringify({ pid: 0, dir: snapDir, entries: [{ file: added, snap: null }] });
    fs.writeFileSync(journal, raw);
    const snapshots = treeBytes(snapDir);
    let error = null, called = false;
    faultUnlink(added, () => {
      try { mod.withLibWrite(root, 'must not bypass old layout', () => { called = true; }, { timeoutMs: 1000 }); }
      catch (e) { error = e; }
    });
    const preserved = fs.existsSync(journal) && fs.readFileSync(journal, 'utf8') === raw && treeBytes(snapDir) === snapshots;
    const lockReleased = !fs.existsSync(mod.lockPathOf(root)), tokenReleased = process.env.CTB_LOCK_TOKEN === undefined;
    let resumed = false;
    mod.withLibWrite(root, 'retry after releasing fault', () => { resumed = !fs.existsSync(added); });
    return { error, called, preserved, lockReleased, tokenReleased, resumed, cleaned: !fs.existsSync(journal) };
  });
}

function normalTransactions(mod) {
  return withCase('normal', root => {
    const f = path.join(root, 'value.txt'), added = path.join(root, 'new.txt');
    fs.writeFileSync(f, 'before', 'utf8');
    const returned = mod.withLibWrite(root, 'normal commit', tx => { tx.writeText(f, 'committed'); return 42; });
    const committed = fs.readFileSync(f, 'utf8') === 'committed' && !fs.existsSync(mod.journalPathOf(root));
    let failure = null;
    try {
      mod.withLibWrite(root, 'normal rollback', tx => {
        tx.writeText(f, 'must roll back'); tx.writeText(added, 'must disappear');
        throw new Error('fixture callback error');
      });
    } catch (e) { failure = e; }
    const rolledBack = fs.readFileSync(f, 'utf8') === 'committed' && !fs.existsSync(added);
    const tx = mod.openTransaction(root, { label: 'recoverable interrupted transaction' });
    tx.writeText(f, 'interrupted');
    asAbandoned(mod.journalPathOf(root));
    let observed = null;
    mod.withLibWrite(root, 'recovery then legitimate write', next => {
      observed = fs.readFileSync(f, 'utf8'); next.writeText(f, 'after recovery');
    });
    return {
      returned, committed, failure, rolledBack, observed,
      finalValue: fs.readFileSync(f, 'utf8'),
      cleaned: !fs.existsSync(mod.journalPathOf(root)) && !fs.existsSync(mod.lockPathOf(root)) && process.env.CTB_LOCK_TOKEN === undefined,
    };
  });
}

function replaceOnce(src, pattern, replacement, label) {
  const hits = src.match(new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g')) || [];
  A('变异锚点唯一：' + label, hits.length === 1, String(hits.length));
  if (hits.length !== 1) throw new Error('变异锚点已漂移：' + label);
  return src.replace(pattern, replacement);
}
function memoryModule(src, label) {
  return import('data:text/javascript;base64,' + Buffer.from(src).toString('base64') + '#' + label);
}

(async () => {
  try {
    const mod = await import(pathToFileURL(SOURCE).href);
    const a = recoveryFailure(mod);
    A('A1 真实 rollback 故障留下未解决事务', a.rollbackFailed && a.snapshotPresent);
    A('A2 withLibWrite 拒绝执行新 callback', !!a.error && !a.called, a.error && a.error.message);
    A('A3 journal 与全部快照字节不变', a.preserved);
    A('A4 拒绝后锁文件和 token 均释放', a.lockReleased && a.tokenReleased);
    A('A5 callback 没有产生新文件', a.markerAbsent);

    const b = rejectOverwrite(mod);
    A('B1 openTransaction 拒绝未解决 journal', !!b.error, b.error && b.error.message);
    A('B2 拒绝后 journal/快照/当前文件不变', b.preserved && b.value === 'after');

    const c = commitFailure(mod);
    A('C1 commit 删除 journal 遇 EACCES 必须抛错', !!c.error && c.error.code === 'EACCES');
    A('C2 提交失败保留 journal 和快照字节', c.preserved);
    A('C3 解除故障后同一事务仍可 rollback', c.restored);
    A('C4 回滚完成才清理 journal 和快照', c.cleaned);

    for (const malformed of [true, false]) {
      const d = malformedJournal(mod, malformed);
      const label = malformed ? '非法 JSON' : '错误 entries 形状';
      A('D ' + label + '：保留恢复证据并拒新写', blocked(d));
    }
    for (const entry of [{}, null, { file: '', snap: null }, { file: path.join(TEMP, 'x'), snap: 42 }, { dir: '' }, { dir: path.join(TEMP, 'x'), file: path.join(TEMP, 'y') }]) {
      A('D 畸形日志元素保全并拒写：' + JSON.stringify(entry), blocked(malformedJournal(mod, entry)));
    }
    const legacy = legacyFailure(mod);
    A('F1 旧布局回滚失败时callback不执行', !!legacy.error && !legacy.called);
    A('F2 旧布局日志/快照保留，拒绝后释放锁和token', blocked(legacy));
    A('F3 解除故障后先恢复旧事务再允许callback', legacy.resumed && legacy.cleaned);

    const normal = normalTransactions(mod);
    A('E1 正常事务提交且透传 callback 返回值', normal.committed && normal.returned === 42);
    A('E2 callback 抛错仍整体回滚', !!normal.failure && normal.failure.message === 'fixture callback error' && normal.rolledBack);
    A('E3 可恢复遗留事务在 callback 前完成回滚', normal.observed === 'committed' && normal.finalValue === 'after recovery');
    A('E4 正常与异常路径均清理日志、锁与 token', normal.cleaned);

    const source = fs.readFileSync(SOURCE, 'utf8');
    const legacyGuard = /^    if \(fs\.existsSync\(path\.join\(legacyDir, JOURNAL_FILE\)\)\) throw new Error\('[^\n]+\);\n/m;
    const oldLegacy = await memoryModule(replaceOnce(source, legacyGuard, '', '旧布局拒写'), 'legacy-bypass');
    const legacyBad = legacyFailure(oldLegacy);
    A('阴性 F：移除旧布局闸后同场景确实执行新callback', !legacyBad.error && legacyBad.called && legacyBad.preserved);
    const oldEntries = await memoryModule(source.replace(' || !j.entries.every(validJournalEntry)', ''), 'bad-journal-entry');
    const erased = malformedJournal(oldEntries, {});
    A('阴性 D：旧顶层闸会放行空元素并丢恢复材料', !erased.error && erased.called && !erased.preserved);
    const openGuard = /^  if \(fs\.existsSync\(journalPath\)\) throw new Error\('[^\n]+\);\n/m;
    const acquireGuard = /^      if \(fs\.existsSync\(path\.join\(dir, JOURNAL_FILE\)\)\) throw new Error\('[^\n]+\);\n/m;
    const noOpenGuard = replaceOnce(source, openGuard, '', '拒绝覆盖');
    const noRecoveryGuards = replaceOnce(noOpenGuard, acquireGuard, '', '恢复失败拒写');
    const oldRecovery = await memoryModule(noRecoveryGuards, 'old-recovery');
    const badA = recoveryFailure(oldRecovery);
    A('阴性 A：移除新闸后原断言捕获 callback 执行及旧 journal 被覆盖', !blocked(badA) && badA.called && !badA.preserved);
    const oldOpen = await memoryModule(noOpenGuard, 'old-open');
    const badB = rejectOverwrite(oldOpen);
    A('阴性 B：移除开事务闸后原断言捕获覆盖', !badB.error && !badB.preserved);
    const badD = malformedJournal(oldRecovery, true);
    A('阴性 D：移除新闸后原断言捕获 malformed journal 被覆盖', !blocked(badD) && badD.called && !badD.preserved);

    const oldCommitSource = replaceOnce(source,
      /^      fs\.unlinkSync\(journalPath\);\n      done = true;\n      try \{ fs\.rmSync\(snapDir, \{ recursive: true, force: true \}\); \} catch \{ \}\n/m,
      '      done = true;\n      try { fs.unlinkSync(journalPath); } catch { }\n      try { fs.rmSync(snapDir, { recursive: true, force: true }); } catch { }\n', '提交吞错');
    const oldCommit = await memoryModule(oldCommitSource, 'old-commit');
    const badC = commitFailure(oldCommit);
    A('阴性 C：旧提交吞错被 C1/C2/C3 同组判据捕获', !badC.error && !badC.preserved && !badC.restored);
  } catch (e) {
    A('测试执行无意外异常', false, e && e.stack || String(e));
  } finally {
    restoreEnv(savedEnv);
    // 删除前核对绝对路径：只能清除本脚本用 mkdtemp 创建的那一棵。
    if (path.dirname(TEMP) !== TEMP_BASE || !path.basename(TEMP).startsWith('ctb-txn-recovery-')) throw new Error('拒绝清理非本次 TEMP：' + TEMP);
    fs.rmSync(TEMP, { recursive: true, force: true });
  }
  console.log('RESULT=' + (fails ? 'FAIL' : 'PASS') + ' 断言=' + count + ' 失败=' + fails);
  process.exitCode = fails ? 1 : 0;
})().catch(e => { console.error(e && e.stack || e); process.exitCode = 1; });
