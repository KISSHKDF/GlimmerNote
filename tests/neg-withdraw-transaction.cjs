#!/usr/bin/env node
/* 撤卡的跨文件事务：真实CLI故障/强杀、下一进程恢复，目录歧义与去修复阴性对照。 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { spawnSync } = require('child_process');
const REPO = path.resolve(__dirname, '..');
process.env.CTB_TEST_LIB = path.join(REPO, 'fixtures', '库-形状');
const E = require('./_测试环境.cjs');
const tmp = E.allocTempDir('gn-tmp-');
const tools = path.join(tmp, 'tools');
E.copyToolDeps(['_撤卡.mjs'], tools);
const safe = path.join(tools, '_安全写.mjs');
const source = fs.readFileSync(safe, 'utf8');
let total = 0, failed = 0, serial = 0;
const A = (label, ok, detail = '') => { total++; if (!ok) failed++; console.log((ok ? '[OK] ' : '[FAIL] ') + label + (detail ? ' → ' + detail : '')); };
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const json = (p, j) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(j, null, 2) + '\n'); };
function tree(root) {
  const out = [];
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (ent.name === '_备份-真源') continue;
      const p = path.join(dir, ent.name), rel = path.relative(root, p);
      if (ent.isDirectory()) { out.push([rel, 'dir']); walk(p); }
      else out.push([rel, sha(fs.readFileSync(p))]);
    }
  }
  walk(root); return JSON.stringify(out);
}
function fixture(label, badRecord = false) {
  const base = path.join(tmp, String(++serial) + '-' + label), root = path.join(base, 'library');
  const card = path.join(root, '合成甲', '数学', 'M0001-合成题');
  fs.mkdirSync(card, { recursive: true });
  fs.writeFileSync(path.join(card, '错题记录.md'), '# 合成题卡\n原始内容。\n');
  fs.writeFileSync(path.join(card, '原卷截图.png'), Buffer.from([137, 80, 78, 71, 0, 255, 128, 10]));
  if (badRecord) fs.mkdirSync(path.join(card, '_本批说明.md'));
  json(path.join(root, '合成甲', '_索引.json'), { student: '合成甲', subjects: { 数学: { items: [{ id: 'M0001', dir: 'M0001-合成题', question: '合成题' }, { id: 'M0002', dir: 'M0002-合成题', question: '保留题' }] } } });
  for (const [name, key] of [['_原卷台账.json', 'cards'], ['_配图台账.json', 'cards'], ['_盲解双路.json', 'lanes']]) json(path.join(root, name), { [key]: { '合成甲|M0001': { original: true }, '合成甲|M0002': { keep: true } } });
  const key = crypto.createHash('sha1').update(root.toLowerCase()).digest('hex').slice(0, 16);
  const f = { base, root, card, journal: path.join(base, 'txn', key, 'journal.json'), proof: path.join(base, 'proof.json') };
  f.before = tree(root); return f;
}
const preload = path.join(tmp, 'fault.cjs');
fs.writeFileSync(preload, `
const fs = require('fs'), path = require('path');
const mode = process.env.GN_FAULT, from = process.env.GN_CARD, journal = process.env.GN_JOURNAL;
const rename = fs.renameSync, open = fs.openSync, sync = fs.fsyncSync, close = fs.closeSync;
const fds = new Map(); let moveSynced = false;
fs.openSync = function(p, ...args) { const fd = open.call(fs, p, ...args); fds.set(fd, String(p)); return fd; };
fs.closeSync = function(fd) { fds.delete(fd); return close.call(fs, fd); };
fs.fsyncSync = function(fd) {
  const r = sync.call(fs, fd), p = fds.get(fd);
  if (p && path.basename(p).startsWith('journal.json.tmp-')) {
    try { moveSynced = JSON.parse(fs.readFileSync(p, 'utf8')).entries.some(e => e.move); } catch { }
  }
  return r;
};
const eq = (a,b) => path.resolve(String(a)).toLowerCase() === path.resolve(String(b)).toLowerCase();
function crash() {
  let j; try { j = JSON.parse(fs.readFileSync(journal, 'utf8')); } catch { j = null; }
  fs.writeFileSync(process.env.GN_PROOF, JSON.stringify({ moveSynced, journalHasMove: !!j && j.entries.some(e => e.move), entries: j && j.entries }));
  process.kill(process.pid, 'SIGKILL');
}
fs.renameSync = function(a, b, ...args) {
  if (mode === 'kill-before-move' && eq(a, from)) crash();
  if (mode === 'fail-ledger' && path.basename(String(b)) === '_配图台账.json' && String(a).includes('.tmp-')) { const e = new Error('EIO: synthetic ledger write failure'); e.code = 'EIO'; throw e; }
  const r = rename.call(fs, a, b, ...args);
  if (mode === 'kill-after-move' && eq(a, from)) crash();
  if (mode === 'kill-after-index' && eq(b, path.join(process.env.CTB_DATA, '合成甲', '_索引.json'))) crash();
  if (mode === 'kill-after-reverse' && eq(b, from) && String(a).includes('_撤卡留档')) crash();
  return r;
};
`);
const recover = path.join(tmp, 'recover.mjs');
fs.writeFileSync(recover, `const { acquireLibLock } = await import(process.env.GN_SAFE); const release = acquireLibLock(process.env.CTB_DATA, { label: '合成恢复验证', timeoutMs: 3000 }); release(); console.log('recovered');\n`);
function run(f, mode = '', recovery = false, toolsAt = tools, extra = []) {
  const env = { ...process.env, CTB_DATA: f.root, CTB_TXN_DIR: path.join(f.base, 'txn'), CTB_LEGACY_TXN_BASE: path.join(f.base, 'legacy'), LOCALAPPDATA: path.join(f.base, 'local'), CTB_PACKS: path.join(f.base, 'packs'), GN_FAULT: mode, GN_CARD: f.card, GN_JOURNAL: f.journal, GN_PROOF: f.proof, GN_SAFE: pathToFileURL(path.join(toolsAt, '_安全写.mjs')).href };
  delete env.CTB_LOCK_TOKEN;
  const args = ['--require', preload, ...(recovery ? [recover] : [path.join(toolsAt, '_撤卡.mjs'), '撤卡', '--card', '合成甲|M0001', '--reason', '合成事务', ...extra])];
  const r = spawnSync(process.execPath, args, { env, encoding: 'utf8', timeout: 20000, windowsHide: true });
  return { code: r.status, signal: r.signal, out: String(r.stdout || ''), err: String(r.stderr || r.error || '') };
}

let f = fixture('normal'), r = run(f);
A('正常撤卡提交目录、索引和三台账', r.code === 0 && !fs.existsSync(f.card) && JSON.parse(fs.readFileSync(path.join(f.root, '合成甲', '_索引.json'), 'utf8')).subjects.数学.items.length === 1 && !fs.existsSync(f.journal), r.out.trim());
f = fixture('dry'); r = run(f, '', false, tools, ['--dry-run']);
A('dry-run不建事务、不改变业务目录或文件', r.code === 0 && tree(f.root) === f.before && !fs.existsSync(f.journal));
f = fixture('record-eisdir', true); r = run(f);
A('复原指引EISDIR失败整体回滚目录与业务真源', r.code !== 0 && tree(f.root) === f.before && !fs.existsSync(f.journal), 'exit=' + r.code);
f = fixture('ledger-eio'); r = run(f, 'fail-ledger');
A('第二份台账写失败，已改索引和首台账全部回滚', r.code !== 0 && /synthetic ledger write failure/.test(r.err) && tree(f.root) === f.before && !fs.existsSync(f.journal));

for (const mode of ['kill-before-move', 'kill-after-move', 'kill-after-index']) {
  f = fixture(mode); r = run(f, mode);
  const proof = JSON.parse(fs.readFileSync(f.proof, 'utf8'));
  A(mode + '：真实强杀且搬移前已有fsync日志', r.code !== 0 && proof.journalHasMove && proof.moveSynced && fs.existsSync(f.journal), 'exit=' + r.code + ' signal=' + r.signal);
  r = run(f, '', true);
  A(mode + '：下一进程取锁先恢复整份业务字节', r.code === 0 && tree(f.root) === f.before && !fs.existsSync(f.journal), r.err.trim());
}

f = fixture('recovery-crash'); run(f, 'kill-after-index');
r = run(f, 'kill-after-reverse', true);
A('回滚逆搬后再强杀，仍保留未完成日志', r.code !== 0 && fs.existsSync(f.card) && fs.existsSync(f.journal));
r = run(f, '', true);
A('第二次恢复幂等，不在旧留档路径重建重复卡', r.code === 0 && tree(f.root) === f.before && !fs.existsSync(f.journal));

for (const mode of ['both-present', 'both-missing', 'wrong-destination', 'wrong-source']) {
  f = fixture(mode); run(f, 'kill-after-move');
  const raw = fs.readFileSync(f.journal, 'utf8'), j = JSON.parse(raw), m = j.entries.find(e => e.move).move;
  if (mode === 'both-present') { fs.mkdirSync(f.card); fs.writeFileSync(path.join(f.card, 'replacement.txt'), 'replacement'); }
  else {
    // 明确核对待移动绝对路径：只能挪本夹具日志里的卡目录，保留原目录身份防inode复用。
    const expected = path.join(f.root, '_撤卡留档');
    if (path.dirname(m.to) !== expected) throw new Error('日志目标越出本次留档目录');
    fs.renameSync(m.to, path.join(f.base, 'quarantined-original'));
    if (mode !== 'both-missing') { const substitute = mode === 'wrong-source' ? f.card : m.to; fs.mkdirSync(substitute); fs.writeFileSync(path.join(substitute, 'replacement.txt'), 'replacement'); }
  }
  const before = tree(f.root); r = run(f, '', true);
  A(mode + '：恢复歧义拒写，journal与所有业务字节原样保留', r.code !== 0 && fs.readFileSync(f.journal, 'utf8') === raw && tree(f.root) === before && /拒绝|尚未恢复/.test(r.err), r.err.split(/\r?\n/).find(l => /拒绝|尚未恢复/.test(l)) || '');
}

const anchor = 'journal.entries.push({ move: { from: src, to: dst, identity } });\n    writeJournal(journalPath, journal);';
const mutantSource = source.replace(anchor, 'journal.entries.push({ move: { from: src, to: dst, identity } });');
A('去修复接点唯一：移除搬移前日志持久化', source.split(anchor).length - 1 === 1 && source !== mutantSource);
const mutantTools = path.join(tmp, 'mutant-tools'); E.copyToolDeps(['_撤卡.mjs'], mutantTools); fs.writeFileSync(path.join(mutantTools, '_安全写.mjs'), mutantSource);
f = fixture('mutant'); r = run(f, 'kill-after-move', false, mutantTools);
const badProof = JSON.parse(fs.readFileSync(f.proof, 'utf8'));
A('去修复负例：强杀时磁盘journal确实没有搬移记录', r.code !== 0 && !badProof.journalHasMove && !badProof.moveSynced);
r = run(f, '', true, mutantTools);
A('去修复负例：恢复不能搬回卡，业务完整性判据必红', r.code === 0 && tree(f.root) !== f.before && !fs.existsSync(f.card));

console.log('\nRESULT=' + (failed ? 'FAIL' : 'PASS') + ' 断言=' + total + ' 失败=' + failed);
process.exitCode = failed ? 1 : 0;
