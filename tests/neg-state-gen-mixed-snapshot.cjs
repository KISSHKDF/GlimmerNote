#!/usr/bin/env node
/**
 * 状态生成器的锁与快照回归，只使用从零合成的临时库。
 * 普通生成的索引发现与所有同步内容读取（含台账、索引、题干及门禁子进程）必须在库锁内。
 * 持锁父进程等到生成器真实报告等锁后才更新真源、放锁，不能靠固定等待时间猜测。
 * 两条阴性自证：整句摘锁；把台账预读恢复到锁前。坏版本须正常跑完并产出业务反例，
 * 不能把 ERR_MODULE_NOT_FOUND / 没起进程冒充成“门禁会红”。--out - 保留无锁只读语义。
 * 用法：node tests\neg-state-gen-mixed-snapshot.cjs
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { pathToFileURL } = require('url');
const ROOT = path.resolve(__dirname, '..');
const TOOLS = path.join(ROOT, 'src', 'tools');
const GEN = path.join(TOOLS, '生成状态.mjs');
const src = fs.readFileSync(GEN, 'utf8');
const OWNED = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-stategen-'));
const STUDENT = '合成快照生', CARD = 'M9001', PAPER = 'P20261210-01';
const children = new Set();
let safe, worst = 0, passed = 0, finished = false;
process.on('exit', () => {
  if (!finished) { console.error('✖ 用例未跑到末尾，拒绝假绿'); process.exitCode = 3; }
});
function A(name, ok, detail = '') {
  if (ok) passed++; else worst++;
  console.log((ok ? '[OK]   ' : '[FAIL] ') + name + (detail ? '  → ' + String(detail).slice(0, 220) : ''));
}
function json(p, obj) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(obj, null, 2) + '\n', 'utf8'); }
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function replaceOnce(text, from, to) {
  if (text.split(from).length !== 2) throw new Error('变异锚点缺失或不唯一：' + from);
  return text.replace(from, to);
}
function contentAfterLock(text) {
  const lock = text.indexOf('releaseLibLock = acquireLibLock(ROOT');
  /* 内容读取与决定快照成员的目录发现都纳入，不能只检查 readJson。
     helper 定义/函数体同在锁后；实际执行顺序另由真实 fs 探针验证。 */
  const reads = [...text.matchAll(/\b(?:readJson|fs\.readFileSync|libIndexFiles)\s*\(/g)].map(m => m.index);
  return lock > 0 && reads.length > 0 && reads.every(at => at > lock);
}

/* 探针不替换数据、不改生产源码：记录真 fs 读取时的锁持有者与继承 token。
   NODE_OPTIONS 使四个门禁子进程也装载它；trace 与锁状态都在临时库之外。 */
const PROBE = path.join(OWNED, 'read-probe.cjs');
fs.writeFileSync(PROBE, String.raw`
'use strict';
const fs = require('fs'), path = require('path');
const { fileURLToPath } = require('url');
const base = path.resolve(process.env.GN_STATE_PROBE_LIB).toLowerCase();
const log = process.env.GN_STATE_PROBE_LOG, lock = process.env.GN_STATE_PROBE_LOCK;
const rawRead = fs.readFileSync, rawAppend = fs.appendFileSync, rawOpen = fs.openSync, rawClose = fs.closeSync, rawChunk = fs.readSync, rawReaddir = fs.readdirSync;
const fds = new Map(), noted = new Set();
function note(file, api) {
  if (typeof file === 'number') file = fds.get(file);
  if (!file) return;
  const full = path.resolve(file instanceof URL ? fileURLToPath(file) : String(file));
  const lower = full.toLowerCase();
  if (lower !== base && !lower.startsWith(base + path.sep)) return;
  let holder = null;
  try { holder = JSON.parse(rawRead(lock, 'utf8')); } catch { }
  rawAppend(log, JSON.stringify({ pid: process.pid, api, rel: path.relative(base, lower),
    locked: !!(holder && holder.token && holder.token === process.env.CTB_LOCK_TOKEN),
    holderPid: holder && holder.pid }) + '\n', 'utf8');
}
fs.readFileSync = function(file, ...args) { note(file, 'readFileSync'); return rawRead.call(this, file, ...args); };
fs.readdirSync = function(file, ...args) { note(file, 'readdirSync'); return rawReaddir.call(this, file, ...args); };
fs.openSync = function(file, ...args) { const fd = rawOpen.call(this, file, ...args); fds.set(fd, file); return fd; };
fs.readSync = function(fd, ...args) { if (!noted.has(fd)) { note(fd, 'readSync'); noted.add(fd); } return rawChunk.call(this, fd, ...args); };
fs.closeSync = function(fd, ...args) { fds.delete(fd); noted.delete(fd); return rawClose.call(this, fd, ...args); };
require('module').syncBuiltinESMExports();
`, 'utf8');

const ENV_KEYS = ['CTB_TXN_DIR', 'CTB_LEGACY_TXN_BASE', 'LOCALAPPDATA', 'CTB_LOCK_TOKEN'];
const savedEnv = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
process.env.CTB_TXN_DIR = path.join(OWNED, 'txn');
process.env.CTB_LEGACY_TXN_BASE = path.join(OWNED, 'legacy');
process.env.LOCALAPPDATA = path.join(OWNED, 'local');
delete process.env.CTB_LOCK_TOKEN;

function version(f, after) {
  /* 老评分以台账为准，reviews 已裁剪；无 eloState/abilityBySubject，确保真正走预览分支。 */
  const card = { id: CARD, dir: CARD, question: after ? '提交后合成题' : '提交前合成题', answer: '2',
    status: '在册', difficulty: '中', elo: 1500, reviews: [], reviewCount: after ? 1 : 0, errorCount: after ? 2 : 1 };
  json(f.index, { student: STUDENT, subject: '数学', ability: after ? 1600 : 1500, items: [card] });
  json(f.ledger, { batches: [{ paperId: PAPER, date: '2026-12-10', student: STUDENT, subject: '数学',
    items: [CARD], status: '已批改', results: { [CARD]: after ? '错' : '对' }, title: after ? '提交后' : '提交前' }] });
  const dir = path.join(path.dirname(f.index), CARD);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '题干.html'), '<p>' + card.question + '</p>\n', 'utf8');
  fs.writeFileSync(path.join(dir, '错题记录.md'), '合成题：计算 1 + 1。\n', 'utf8');
}
function fixture(label) {
  const root = path.join(OWNED, label);
  const f = { root, index: path.join(root, STUDENT, '数学', '_索引.json'), ledger: path.join(root, '_组卷台账.json'), state: path.join(root, '_状态.json') };
  version(f, false);
  json(path.join(root, '_待确认.json'), { items: [], seq: 0 });
  json(path.join(root, '_原卷台账.json'), { cards: { [STUDENT + '|' + CARD]: {} } });
  json(path.join(root, '_原图台账.json'), { objects: {} });
  return f;
}
function startGen(entry, f, label, args = []) {
  const trace = path.join(OWNED, label + '.jsonl');
  const lock = safe.lockPathOf(f.root);
  const env = { ...process.env, CTB_DATA: f.root, CTB_TEST_LIB: f.root, CTB_PACKS: path.join(OWNED, 'packs'),
    GN_STATE_PROBE_LIB: f.root, GN_STATE_PROBE_LOG: trace, GN_STATE_PROBE_LOCK: lock,
    NODE_OPTIONS: '--require "' + PROBE.replace(/\\/g, '/') + '"' };
  delete env.CTB_LOCK_TOKEN; // 等锁用例必须是独立进程，不能继承父进程的持锁权限。
  const p = spawn(process.execPath, [entry, '--quiet', ...args], { cwd: ROOT, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const r = { p, trace, lock, out: '', err: '', code: null, ended: false };
  children.add(r);
  r.closed = new Promise(resolve => {
    p.on('error', e => { r.err += String(e.stack || e); });
    p.on('close', code => { r.code = code; r.ended = true; children.delete(r); resolve(r); });
  });
  p.stdout.on('data', d => { r.out += d; });
  p.stderr.on('data', d => { r.err += d; });
  return r;
}
function stop(r) {
  if (r.ended) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(r.p.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
  else r.p.kill('SIGKILL');
}
async function finish(r) {
  let timer;
  try {
    return await Promise.race([r.closed, new Promise((_, reject) => {
      timer = setTimeout(() => { stop(r); reject(new Error('生成器未在 45 秒内退出：' + r.err)); }, 45000);
    })]);
  } finally { clearTimeout(timer); }
}
async function waitForWait(r) {
  const deadline = Date.now() + 20000;
  while (!r.err.includes('[写锁] 等待另一个进程释放')) {
    if (r.ended || Date.now() > deadline) throw new Error('没有进入真实等锁路径：exit=' + r.code + '\n' + r.err);
    await pause(10);
  }
}
function traceOf(r) { return fs.existsSync(r.trace) ? fs.readFileSync(r.trace, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []; }
function mutation(label, text) {
  const dir = path.join(OWNED, label);
  /* 复制完整工具依赖，旧用例只复制生成器导致模块加载失败，也会误报“没有锁”。 */
  fs.cpSync(TOOLS, dir, { recursive: true });
  const entry = path.join(dir, '生成状态.mjs');
  fs.writeFileSync(entry, text, 'utf8');
  return entry;
}
async function race(entry, label) {
  const f = fixture(label);
  const release = safe.acquireLibLock(f.root, { label: '合成快照·持锁写方' });
  let r;
  try {
    r = startGen(entry, f, label);
    await waitForWait(r); // 明确握手：写方仍持锁，生成器已走到等待分支。
    const before = traceOf(r);
    const owner = readJson(r.lock);
    version(f, true); // 真源只在持锁范围内成组改变。
    release();
    await finish(r);
    return { r, f, before, owner, reads: traceOf(r), state: r.code === 0 ? readJson(f.state) : null };
  } finally {
    release();
    if (r && !r.ended) { stop(r); await r.closed; }
  }
}
const EXTRA_STUDENT = '新增快照生', EXTRA_CARD = 'M9002';
function addIndexWhileLocked(f) {
  const dir = path.join(f.root, EXTRA_STUDENT, '数学');
  const cardDir = path.join(dir, EXTRA_CARD);
  fs.mkdirSync(cardDir, { recursive: true });
  fs.writeFileSync(path.join(cardDir, '题干.html'), '<p>锁内新增学生合成题</p>\n', 'utf8');
  fs.writeFileSync(path.join(cardDir, '错题记录.md'), '合成题：计算 1 + 1。\n', 'utf8');
  json(path.join(dir, '_索引.json'), { student: EXTRA_STUDENT, grade: '九年级', subject: '数学', items: [
    { id: EXTRA_CARD, dir: EXTRA_CARD, question: '锁内新增学生合成题', answer: '2', status: '在册' },
  ] });
}
async function raceNewIndex(entry, label) {
  const f = fixture(label);
  const release = safe.acquireLibLock(f.root, { label: '合成快照·持锁新增索引' });
  let r;
  try {
    r = startGen(entry, f, label);
    await waitForWait(r);
    const before = traceOf(r);
    const owner = readJson(r.lock);
    addIndexWhileLocked(f);
    release();
    await finish(r);
    return { r, f, before, owner, reads: traceOf(r), state: r.code === 0 ? readJson(f.state) : null };
  } finally {
    release();
    if (r && !r.ended) { stop(r); await r.closed; }
  }
}
function snapshotOf(s) {
  const student = s && s.data.find(x => x.name === STUDENT);
  const card = student && student.subjects.find(x => x.name === '数学').items[0];
  const paper = s && s.papers.find(x => x.paperId === PAPER);
  return { ability: student && student.abilities && student.abilities['数学'], question: card && card.question, result: paper && paper.results[CARD] };
}
/* 独立的一步 Elo 公式，不拿生产 helper 自己的结果当期望值。 */
const newExpected = Math.round(1600 + 24 * (0 - 1 / (1 + 10 ** ((1500 - 1600) / 400))));
const mixedExpected = Math.round(1600 + 24 * (1 - 1 / (1 + 10 ** ((1500 - 1600) / 400))));
const sameSnapshot = s => s.ability === newExpected && s.question === '提交后合成题' && s.result === '错';

(async () => {
  try {
    safe = await import(pathToFileURL(path.join(TOOLS, '_安全写.mjs')).href);
    console.log('== ① 静态：覆盖索引发现、台账预读与全部内容读取点 ==');
    A('生成器导入库写锁', /import\s*\{[^}]*acquireLibLock[^}]*\}\s*from\s*'\.\/_安全写\.mjs'/.test(src));
    A('取锁语句存在且唯一', src.split('releaseLibLock = acquireLibLock(ROOT').length === 2);
    A('索引发现与全部 readJson/readFileSync 位置都在取锁语句之后', contentAfterLock(src));
    A('索引发现明确位于锁之后', src.indexOf('libIndexFiles(ROOT, [], MAX_DEPTH_2)') > src.indexOf('releaseLibLock = acquireLibLock(ROOT'));
    A('台账预读明确位于锁之后', src.indexOf('readJson(lf)') > src.indexOf('releaseLibLock = acquireLibLock(ROOT'));
    A('释放仍挂在 exit 钩子上', /process\.on\('exit'/.test(src));
    A('保留 --out - 无锁条件', /OUT !== '-'/.test(src));

    console.log('\n== ② 正常生成：真实内容读时锁仍属于生成器 ==');
    const normal = fixture('normal'), good = await finish(startGen(GEN, normal, 'normal'));
    const goodReads = traceOf(good), ownReads = goodReads.filter(x => x.pid === good.p.pid);
    A('生成器正常退出并产出状态包', good.code === 0 && fs.existsSync(normal.state), good.err);
    A('探针真的覆盖目录枚举、台账、索引与题干内容', ownReads.some(x => x.api === 'readdirSync') &&
      ['_组卷台账.json', '_索引.json', '题干.html'].every(name => ownReads.some(x => x.rel.endsWith(name))));
    A('主进程全部内容读取发生于自己持锁期间', ownReads.length > 0 && ownReads.every(x => x.locked && x.holderPid === good.p.pid));
    A('四个门禁子进程也确实装载读探针', new Set(goodReads.filter(x => x.pid !== good.p.pid).map(x => x.pid)).size >= 4);
    A('含门禁的所有库内容读取都在同一把锁内', goodReads.length > 0 && goodReads.every(x => x.locked && x.holderPid === good.p.pid));
    A('正常结束不留僵尸锁', !fs.existsSync(good.lock));

    console.log('\n== ③ --out - 无锁只读边界 ==');
    const bytesBefore = fs.readFileSync(normal.state);
    const stdout = await finish(startGen(GEN, normal, 'stdout', ['--out', '-']));
    const stdoutReads = traceOf(stdout).filter(x => x.pid === stdout.p.pid);
    A('--out - 正常输出完整状态 JSON', stdout.code === 0 && Array.isArray(JSON.parse(stdout.out).data), stdout.err);
    A('--out - 主进程读取不取锁', stdoutReads.length > 0 && stdoutReads.every(x => !x.locked));
    A('--out - 不改已有状态文件字节', fs.readFileSync(normal.state).equals(bytesBefore));
    A('--out - 收尾无锁残留', !fs.existsSync(stdout.lock));

    console.log('\n== ④ 持锁竞态：放锁前零内容读，放锁后用同一版真源 ==');
    const current = await race(GEN, 'race-current');
    A('生成器真实等待父进程持有的库锁', current.owner.pid === process.pid);
    A('父进程仍持锁时，生成器及子进程没有读任何库内容', current.before.length === 0, JSON.stringify(current.before));
    A('放锁后生成器正常完成', current.r.code === 0, current.r.err);
    A('竞态场景所有内容读取均在生成器持锁之后', current.reads.length > 0 && current.reads.every(x => x.locked && x.holderPid === current.r.p.pid));
    const currentView = snapshotOf(current.state);
    A('能力估计、索引题干与 papers 共同使用提交后数据', sameSnapshot(currentView), JSON.stringify(currentView));
    A('持锁竞态结束无锁残留', !fs.existsSync(current.r.lock));

    console.log('\n== ⑤ 新增索引竞态：目录发现也必须锁内 ==');
    const added = await raceNewIndex(GEN, 'race-new-index');
    const addedNames = (added.state && added.state.data || []).map(x => x.name);
    const addedHasCard = (added.state && added.state.admit || {}).hasOwnProperty(EXTRA_STUDENT + '|' + EXTRA_CARD);
    A('生成器真实等待父锁并在锁内新增学生索引', added.owner.pid === process.pid && fs.existsSync(path.join(added.f.root, EXTRA_STUDENT, '数学', '_索引.json')));
    A('正确实现放锁后重新发现新增学生/学科及其卡', added.r.code === 0 && addedNames.includes(EXTRA_STUDENT) && addedHasCard,
      JSON.stringify({ exit: added.r.code, students: addedNames, admit: addedHasCard }));
    A('新增索引竞态下目录枚举与内容读取都发生在生成器持锁后', added.reads.length > 0 && added.reads.every(x => x.locked && x.holderPid === added.r.p.pid));

    const finder = 'const indexFiles = libIndexFiles(ROOT, [], MAX_DEPTH_2).sort();';
    const withoutFinder = replaceOnce(src, finder, '');
    const oldFinder = replaceOnce(withoutFinder, 'let releaseLibLock = null;', finder + '\nlet releaseLibLock = null;');
    A('锁前索引发现旧行为可变异构造且静态判据会红', oldFinder !== src && !contentAfterLock(oldFinder));
    const staleIndexes = await raceNewIndex(mutation('old-index-discovery', oldFinder), 'race-old-index');
    const staleNames = (staleIndexes.state && staleIndexes.state.data || []).map(x => x.name);
    const staleHasAdmit = (staleIndexes.state && staleIndexes.state.admit || {}).hasOwnProperty(EXTRA_STUDENT + '|' + EXTRA_CARD);
    A('锁前发现阴性版本仍真实等待父锁并正常完成', staleIndexes.owner.pid === process.pid && staleIndexes.r.code === 0 && !!staleIndexes.state);
    A('阴性自证：锁前目录枚举探针看到无锁读取', staleIndexes.before.some(x => x.api === 'readdirSync' && !x.locked), JSON.stringify(staleIndexes.before));
    A('阴性自证：旧文件列表漏新学生，但锁后准入已看见新卡', !staleNames.includes(EXTRA_STUDENT) && staleHasAdmit,
      JSON.stringify({ students: staleNames, admit: staleHasAdmit }));
    A('旧索引发现阴性版本也全程清理锁', !fs.existsSync(staleIndexes.r.lock));

    console.log('\n== ⑥ 阴性自证：恢复锁前台账预读 ==');
    const ledgerBlock = /let PAPER_LEDGER = null;\ntry \{[\s\S]*?\} catch \{ PAPER_LEDGER = null; \}/.exec(src);
    if (!ledgerBlock) throw new Error('找不到台账预读变异块');
    const without = replaceOnce(src, ledgerBlock[0], '');
    const old = replaceOnce(without, 'let releaseLibLock = null;', ledgerBlock[0] + '\n\nlet releaseLibLock = null;');
    A('旧行为确实恢复且新静态判据会红', old !== src && !contentAfterLock(old));
    const stale = await race(mutation('old-pre-read', old), 'race-old');
    A('旧实现正常跑完而非依赖/进程错误', stale.r.code === 0 && !!stale.state, stale.r.err);
    A('旧实现真实走到等待父锁', stale.owner.pid === process.pid);
    A('阴性自证：仍持父锁时已读取组卷台账', stale.before.some(x => x.pid === stale.r.p.pid && x.rel === '_组卷台账.json' && !x.locked));
    const staleView = snapshotOf(stale.state);
    A('阴性自证：旧台账评分与新索引/新 papers 混合', staleView.ability === mixedExpected && staleView.question === '提交后合成题' && staleView.result === '错', JSON.stringify(staleView));
    A('阴性自证：新的一致快照业务判据确实拒绝旧实现', !sameSnapshot(staleView));
    A('旧预读反例收尾也释放了锁', !fs.existsSync(stale.r.lock));

    console.log('\n== ⑦ 阴性自证：摘掉取锁 ==');
    const noLock = replaceOnce(src, "  releaseLibLock = acquireLibLock(ROOT, { label: '生成状态' });", '  /* 阴性自证：故意不取锁 */');
    A('摘锁变异确实能构造且静态判据会红', noLock !== src && !contentAfterLock(noLock));
    const noLockLib = fixture('no-lock');
    const broken = await finish(startGen(mutation('no-lock-tools', noLock), noLockLib, 'no-lock'));
    const brokenReads = traceOf(broken).filter(x => x.pid === broken.p.pid);
    A('摘锁坏版本也正常产出状态包', broken.code === 0 && fs.existsSync(noLockLib.state), broken.err);
    A('阴性自证：真实库内容读发生在无锁状态，持锁判据会红', brokenReads.length > 0 && brokenReads.every(x => !x.locked));
    A('摘锁反例收尾无锁残留', !fs.existsSync(broken.lock));
    A('所有变异只在临时工具树，仓库生成器字节未变', fs.readFileSync(GEN, 'utf8') === src);
  } catch (e) {
    A('专项完整执行', false, e.stack || String(e));
  } finally {
    for (const child of children) stop(child);
    await Promise.all([...children].map(child => child.closed));
    for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
    /* 只删除本次 mkdtemp 的已验证绝对根，不使用外部传入路径。 */
    if (path.dirname(OWNED) !== path.resolve(os.tmpdir()) || !path.basename(OWNED).startsWith('gn-stategen-')) throw new Error('临时根越界：' + OWNED);
    fs.rmSync(OWNED, { recursive: true, force: true });
    A('finally 清理全部临时合成库、锁状态与变异工具树', !fs.existsSync(OWNED));
    finished = true;
    console.log('\nRESULT=' + (worst ? 'FAIL(' + worst + ')' : 'PASS') + ' 断言=' + (passed + worst));
    process.exitCode = worst ? 1 : 0;
  }
})();
