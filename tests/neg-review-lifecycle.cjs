#!/usr/bin/env node
/* 撤批保全首次复习日；多索引归档/撤归档定位目标学科。真 CLI + 纯内存旧行为反例。 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');
const REPO = path.resolve(__dirname, '..');
process.env.CTB_TEST_LIB = path.join(REPO, 'fixtures', '库-形状');
const E = require('./_测试环境.cjs');
const TMP = E.allocTempDir('gn-tmp-');
const TOOL = E.tool('_标记复习.mjs');
const SOURCE = fs.readFileSync(TOOL, 'utf8');
let eloRuntime = {};
const STUDENT = '合成甲', PAPER = 'P20261206-01', FIRST_DUE = '2099-01-02';
const day = new Date();
const TODAY = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
let total = 0, failed = 0;
function A(label, ok, detail = '') {
  total++;
  if (!ok) failed++;
  console.log((ok ? '[OK] ' : '[FAIL] ') + label + (detail ? ' → ' + detail : ''));
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const read = p => JSON.parse(fs.readFileSync(p, 'utf8'));
function json(p, j) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(j, null, 2) + '\n'); }
function card(id, extra = {}) {
  return { id, status: '在册', errorCount: 1, reviews: [], reviewStatus: '未复习', reviewCount: 0,
    passStreak: 0, lastReviewedAt: '', nextDue: FIRST_DUE, masteredAt: null,
    blindStatus: '未盲解', blindSolveAt: '', blindSolver: '', blindNote: '', blindFingerprint: '', ...extra };
}
function historyCard() {
  return card('M0003', { reviews: [{ date: '2026-11-30', paper: '历史卷', result: '对' }],
    reviewStatus: '已复习·通过', reviewCount: 1, passStreak: 1, lastReviewedAt: '2026-11-30', nextDue: '2026-12-07' });
}
function fixture(label, graded = false, archived = false) {
  const root = path.join(TMP, label), math = path.join(root, STUDENT, 'a数学', '_索引.json');
  const english = path.join(root, STUDENT, 'z英语', '_索引.json');
  const target = graded ? card('M0001', { errorCount: 3,
    reviews: [{ date: '2026-11-25', paper: '历史卷', result: '错' }, { date: '2026-12-06', paper: PAPER, result: '错' }],
    reviewStatus: '已复习·再错', reviewCount: 2, lastReviewedAt: '2026-12-06', nextDue: '2026-12-07' })
    : card('M0001', { reviewStatus: '复习中·待批改' });
  if (archived) Object.assign(target, { status: '已归档', reviewStatus: '已归档', archivedAt: '2026-12-06', archivedReason: '合法历史归档' });
  const outsideArchived = card('M0004', { status: '已归档', reviewStatus: '已归档', archivedAt: '2026-12-01', archivedReason: '历史归档' });
  json(math, { student: STUDENT, subject: '数学', updatedAt: TODAY, items: [target, card('M0002'), historyCard(), outsideArchived] });
  const mastered = card('E0001', { reviews: [{ date: '2026-11-20', paper: '英语历史1', result: '对' }, { date: '2026-12-01', paper: '英语历史2', result: '对' }],
    reviewStatus: '已掌握', reviewCount: 2, passStreak: 2, lastReviewedAt: '2026-12-01', nextDue: '2026-12-16', masteredAt: '2026-12-01' });
  json(english, { student: STUDENT, subject: '英语', updatedAt: TODAY, items: [mastered] });
  const ledger = path.join(root, '_组卷台账.json');
  json(ledger, { batches: [{ paperId: PAPER, date: '2026-12-06', student: STUDENT, subject: '数学', items: ['M0001'],
    status: graded ? '已批改' : '待批改', results: graded ? { M0001: '错' } : {} }] });
  return { root, math, english, ledger };
}
function run(f, args) {
  const env = { ...process.env, CTB_DATA: f.root, CTB_TEST_LIB: f.root,
    CTB_TXN_DIR: path.join(TMP, 'txn'), CTB_LEGACY_TXN_BASE: path.join(TMP, 'legacy'),
    LOCALAPPDATA: path.join(TMP, 'local'), CTB_PACKS: path.join(TMP, 'packs') };
  delete env.CTB_LOCK_TOKEN;
  const r = spawnSync(process.execPath, [TOOL, ...args], { env, encoding: 'utf8', timeout: 20000, windowsHide: true });
  return { code: r.status, error: r.error, out: String(r.stdout || '') + String(r.stderr || r.error || '') };
}
function archiveArgs(action, extra = []) { return [action, '--student', STUDENT, '--ids', 'E0001', ...extra]; }
function replaceOnce(text, from, to) {
  if (text.split(from).length !== 2) throw new Error('旧行为反例锚点不唯一：' + from);
  return text.replace(from, to);
}

/* 旧行为只在 VM 里恢复。所有写入器与锁都由内存实现替代，绝不让反例执行磁盘写入。 */
function memoryRun(code, f, args, parseArgs, COMMON_VALUE_FLAGS) {
  const files = new Map([f.math, f.english, f.ledger].map(p => [p, JSON.parse(JSON.stringify(read(p)))]));
  const get = p => {
    if (!files.has(p)) throw new Error('内存文件不存在：' + p);
    return JSON.parse(JSON.stringify(files.get(p)));
  };
  const set = (p, j) => { files.set(p, JSON.parse(JSON.stringify(j))); };
  const exits = [];
  const context = {
    ...eloRuntime,
    fs: { existsSync: p => files.has(p), mkdirSync() {}, appendFileSync() {} }, path,
    console: { log() {}, error() {} },
    process: { argv: ['node', TOOL, ...args], env: {}, on(ev, fn) { if (ev === 'exit') exits.push(fn); },
      exit(n) { throw new Error('exit=' + n); } },
    libraryRoot: () => f.root, toolPath: n => n, indexFiles: () => [f.math, f.english],
    readJsonStrict: (p, opts = {}) => { const j = get(p); if (opts.shape && !opts.shape(j)) throw new Error('形状错误'); return j; },
    writeJsonAtomic: set, acquireLibLock: () => () => {},
    openTransaction: () => ({ writeJson: set, commit() {}, rollback() {} }),
    writeIndexGuarded: (p, j, opts) => opts.write(p, j), parseArgs, COMMON_VALUE_FLAGS,
    normInk: s => s,
  };
  vm.createContext(context);
  let error = null;
  try {
    const plain = code.replace(/^#!.*\n/, '').replace(/^import\s+[^;]+;\s*$/gm, '');
    vm.runInContext(plain, context, { filename: '_标记复习.内存.cjs', timeout: 5000 });
  } catch (e) { error = e; }
  finally { exits.forEach(fn => fn()); }
  return { files, error, get };
}

(async () => {
  eloRuntime = await import(pathToFileURL(E.tool('_难度.mjs')).href);
  const pending = fixture('pending');
  const before = read(pending.math).items;
  let r = run(pending, ['撤批', '--paper', PAPER]);
  let items = read(pending.math).items;
  A('撤未批改卷成功并移除批次', r.code === 0 && read(pending.ledger).batches.length === 0, r.out.trim());
  A('未批改卷内新卡保留首次复习日并回池', items[0].nextDue === FIRST_DUE && items[0].reviewStatus === '未复习' && items[0].reviews.length === 0);
  A('卷外新卡完整保留，不丢首次复习日', eq(items[1], before[1]));
  A('卷外历史卡与归档卡逐字段不变', eq(items[2], before[2]) && eq(items[3], before[3]));
  A('未批改撤卷不伪造复习撤销流水', !fs.existsSync(path.join(pending.root, '_复习日志')));

  for (const archived of [false, true]) {
    const f = fixture('graded-' + archived, true, archived), original = read(f.math).items;
    r = run(f, ['撤批', '--paper', PAPER]); items = read(f.math).items;
    A('已批改撤卷按剩余历史重算日期和错误次数' + (archived ? '（已归档）' : ''), r.code === 0 &&
      items[0].nextDue === '2026-11-26' && items[0].errorCount === 2 && items[0].reviewCount === 1 &&
      items[0].reviews.length === 1 && items[0].reviews[0].paper === '历史卷', r.out.trim());
    A('仅回退本卷卡，卷外新卡/历史卡/归档卡完整保留', original.slice(1).every((it, i) => eq(it, items[i + 1])));
    A('撤批尊重合法归档态', archived ? items[0].status === '已归档' && items[0].reviewStatus === '已归档' &&
      items[0].archivedAt === original[0].archivedAt : items[0].reviewStatus === '已复习·再错');
  }

  const missing = fixture('missing');
  const saved = [missing.math, missing.english, missing.ledger].map(p => fs.readFileSync(p, 'utf8'));
  r = run(missing, ['撤批', '--paper', 'P20990101-99']);
  A('不存在的批次失败且索引/台账字节不变', r.code !== 0 && /找不到批次/.test(r.out) &&
    [missing.math, missing.english, missing.ledger].every((p, i) => fs.readFileSync(p, 'utf8') === saved[i]));

  const multi = fixture('multi-index');
  const mathBefore = read(multi.math).items;
  r = run(multi, archiveArgs('归档', ['--subject', '英语', '--reason', '合成回归']));
  A('数学索引在前，英语归档仍成功定位并落库', r.code === 0 && read(multi.english).items[0].status === '已归档', r.out.trim());
  A('归档保留英语复习历史与数学各卡状态', read(multi.english).items[0].reviews.length === 2 && eq(read(multi.math).items, mathBefore));
  const archivedBytes = fs.readFileSync(multi.english, 'utf8');
  r = run(multi, archiveArgs('撤归档', ['--subject', '英语', '--dry']));
  A('英语撤归档预演零写盘', r.code === 0 && fs.readFileSync(multi.english, 'utf8') === archivedBytes);
  r = run(multi, archiveArgs('撤归档', ['--subject', '英语', '--note', '合成撤归档']));
  A('英语撤归档落库并恢复自然掌握态', r.code === 0 && read(multi.english).items[0].status === '在册' &&
    read(multi.english).items[0].reviewStatus === '已掌握' && read(multi.english).items[0].reviews.length === 2, r.out.trim());
  A('撤归档没有改变数学各卡状态', eq(read(multi.math).items, mathBefore));
  r = run(multi, archiveArgs('归档'));
  A('省略学科也能按卡号覆盖定位英语索引', r.code === 0 && read(multi.english).items[0].status === '已归档');
  const syncFile = path.join(multi.root, 'sync.json');
  json(syncFile, { unarchive: [{ student: STUDENT, subject: '英语', ids: ['E0001'], note: '合成同步撤归档' }], papers: [] });
  r = run(multi, ['同步', '--file', syncFile]);
  A('同步包撤归档同样定位第二个学科索引', r.code === 0 && read(multi.english).items[0].status === '在册' &&
    read(multi.english).items[0].unarchiveNote === '合成同步撤归档', r.out.trim());
  const englishBeforeBad = fs.readFileSync(multi.english, 'utf8');
  r = run(multi, ['归档', '--student', STUDENT, '--subject', '英语', '--ids', 'E0001,E9999']);
  A('归档部分编号不存在时失败，命中卡也未半归档', r.code !== 0 && /不存在编号 E9999/.test(r.out) &&
    fs.readFileSync(multi.english, 'utf8') === englishBeforeBad);

  const { parseArgs, COMMON_VALUE_FLAGS } = await import(pathToFileURL(E.tool('_参数.mjs')).href);
  const negPending = fixture('negative-pending');
  const good = memoryRun(SOURCE, negPending, ['撤批', '--paper', PAPER], parseArgs, COMMON_VALUE_FLAGS);
  A('内存正常对照跑通完整撤批分支并保留首次复习日', !good.error && good.get(negPending.math).items[1].nextDue === FIRST_DUE);
  const noMembership = replaceOnce(SOURCE,
    'const selected = (b.items || []).map(id => resolveEloCard(json, b, id));',
    'const selected = itemsOf(json);');
  const oldUndo = replaceOnce(noMembership, '      if (!drop.length) continue;', '');
  const badUndo = memoryRun(oldUndo, negPending, ['撤批', '--paper', PAPER], parseArgs, COMMON_VALUE_FLAGS);
  A('旧撤批反例确实成功删卷但清空卷内和卷外首次复习日', !badUndo.error && badUndo.get(negPending.ledger).batches.length === 0 &&
    badUndo.get(negPending.math).items[0].nextDue === '' && badUndo.get(negPending.math).items[1].nextDue === '');
  const archiveStart = SOURCE.indexOf("case '归档': {");
  const unarchiveStart = SOURCE.indexOf("case '异议裁决': {");
  if (archiveStart < 0 || unarchiveStart <= archiveStart) throw new Error('找不到唯一归档动作范围');
  const archiveSection = SOURCE.slice(archiveStart, unarchiveStart);
  const oldArchiveSection = replaceOnce(archiveSection,
    'findIndexFile(opt.student, { subject: opt.subject, ids });', 'findIndexFile(opt.student);');
  const oldArchive = SOURCE.slice(0, archiveStart) + oldArchiveSection + SOURCE.slice(unarchiveStart);
  const negArchive = fixture('negative-archive');
  const goodArchive = memoryRun(SOURCE, negArchive, archiveArgs('归档'), parseArgs, COMMON_VALUE_FLAGS);
  const badArchive = memoryRun(oldArchive, negArchive, archiveArgs('归档'), parseArgs, COMMON_VALUE_FLAGS);
  A('正常对照归档成功，旧首索引反例报E0001不存在', !goodArchive.error && goodArchive.get(negArchive.english).items[0].status === '已归档' &&
    !!badArchive.error && /不存在编号 E0001/.test(badArchive.error.message));
  const negUnarchive = fixture('negative-unarchive');
  const en = read(negUnarchive.english); en.items[0].status = '已归档'; en.items[0].reviewStatus = '已归档'; json(negUnarchive.english, en);
  const oldUnarchive = replaceOnce(SOURCE, 'findIndexFile(student, { subject, ids });', 'findIndexFile(student);');
  const goodUnarchive = memoryRun(SOURCE, negUnarchive, archiveArgs('撤归档'), parseArgs, COMMON_VALUE_FLAGS);
  const badUnarchive = memoryRun(oldUnarchive, negUnarchive, archiveArgs('撤归档'), parseArgs, COMMON_VALUE_FLAGS);
  A('正常对照撤归档成功，旧首索引反例报E0001不存在', !goodUnarchive.error && goodUnarchive.get(negUnarchive.english).items[0].status === '在册' &&
    !!badUnarchive.error && /不存在编号 E0001/.test(badUnarchive.error.message));
  A('回归未改写生产源码', fs.readFileSync(TOOL, 'utf8') === SOURCE);
  console.log('\nRESULT=' + (failed ? 'FAIL' : 'PASS') + ' 断言=' + total + ' 失败=' + failed);
  process.exitCode = failed ? 1 : 0;
})().catch(e => { console.error(e.stack || e); process.exitCode = 1; });
