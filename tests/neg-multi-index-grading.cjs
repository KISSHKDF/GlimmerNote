#!/usr/bin/env node
/* 同一学生的多学科索引：批改、撤批必须修改批次所在学科。全部真跑 CLI，夹具纯合成。 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const REPO = path.resolve(__dirname, '..');
process.env.CTB_TEST_LIB = path.join(REPO, 'fixtures', '库-形状');
const E = require('./_测试环境.cjs');
const tmp = E.allocTempDir('gn-tmp-');
const tools = path.join(tmp, 'tools');
E.copyToolDeps(['_标记复习.mjs'], tools);
const tool = path.join(tools, '_标记复习.mjs');
const source = fs.readFileSync(tool, 'utf8');
let total = 0, failed = 0;
const A = (label, ok, detail = '') => {
  total++; if (!ok) failed++;
  console.log((ok ? '[OK] ' : '[FAIL] ') + label + (detail ? ' → ' + detail : ''));
};
const json = (p, j) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(j, null, 2) + '\n'); };
const read = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const day = '2026-12-06', paperId = 'P20261206-01';
function fixture(label, graded = false) {
  const root = path.join(tmp, label);
  const math = path.join(root, '合成甲', 'a数学', '_索引.json');
  const english = path.join(root, '合成甲', 'z英语', '_索引.json');
  const card = id => ({ id, question: '合成题', status: '在册', difficulty: '中', errorCount: 1, reviews: [] });
  json(math, { student: '合成甲', subject: '数学', items: [card('M0001')] });
  const e = card('E0001');
  if (graded) { e.reviews = [{ paper: paperId, date: day, result: '错' }]; e.errorCount = 2; e.nextDue = '2026-12-07'; }
  json(english, { student: '合成甲', subject: '英语', items: [e] });
  json(path.join(root, '_组卷台账.json'), { batches: [{ paperId, date: day, student: '合成甲', subject: '英语', items: ['E0001'], status: graded ? '已批改' : '待批改', results: graded ? { E0001: '错' } : {} }] });
  return { root, math, english, mathBefore: fs.readFileSync(math, 'utf8') };
}
function run(f, entry, args) {
  const env = { ...process.env, CTB_DATA: f.root, CTB_TXN_DIR: path.join(tmp, 'txn'), CTB_LEGACY_TXN_BASE: path.join(tmp, 'legacy'), LOCALAPPDATA: path.join(tmp, 'local'), CTB_PACKS: path.join(tmp, 'packs') };
  delete env.CTB_LOCK_TOKEN;
  const r = spawnSync(process.execPath, [entry, ...args], { env, encoding: 'utf8', timeout: 20000, windowsHide: true });
  return { code: r.status, out: String(r.stdout || ''), err: String(r.stderr || r.error || '') };
}
const gradeArgs = ['批改', '--paper', paperId, '--results', 'E0001=错', '--date', day];
const undoArgs = ['撤批', '--paper', paperId];
const undone = f => read(path.join(f.root, '_组卷台账.json')).batches.length === 0 && read(f.english).items[0].reviews.length === 0 && read(f.english).items[0].errorCount === 1 && read(f.english).items[0].nextDue === '';

const f = fixture('roundtrip');
let r = run(f, tool, gradeArgs);
A('扫描序较后的英语索引能真实批改', r.code === 0, 'exit=' + r.code + ' ' + r.out.trim());
let item = read(f.english).items[0];
A('英语流水、错误次数、建议日真正写入', item.reviews.length === 1 && item.reviews[0].paper === paperId && item.reviews[0].result === '错' && item.errorCount === 2 && item.nextDue === '2026-12-07');
A('批改没有重写另一学科的索引', fs.readFileSync(f.math, 'utf8') === f.mathBefore);
A('对应批次已批改', read(path.join(f.root, '_组卷台账.json')).batches[0].status === '已批改');
r = run(f, tool, undoArgs);
A('英语撤批真实回退流水及派生字段', r.code === 0 && undone(f), 'exit=' + r.code);
A('撤批没有重写另一学科的索引', fs.readFileSync(f.math, 'utf8') === f.mathBefore);

const call = 'findIndexFile(b.student, { subject: b.subject, ids: b.items })';
A('批改与撤批两个修复接点均存在', source.split(call).length - 1 === 2);
const gradeMutant = path.join(tools, '_批改去修复.mjs');
const oldGrade = source.replace(call, 'findIndexFile(b.student)');
fs.writeFileSync(gradeMutant, oldGrade);
A('批改变异实际移除了索引选择参数', oldGrade !== source);
const fg = fixture('mut-grade');
r = run(fg, gradeMutant, gradeArgs);
A('去修复负例：英语批改被旧的首索引行为拦下', r.code !== 0 && /编号 E0001 不在/.test(r.err), 'exit=' + r.code);
A('去修复负例没有伪造批改成功', read(fg.english).items[0].reviews.length === 0 && read(path.join(fg.root, '_组卷台账.json')).batches[0].status === '待批改');

const undoMutant = path.join(tools, '_撤批去修复.mjs');
const boundary = source.indexOf("case '撤批': {");
const oldUndo = source.slice(0, boundary) + source.slice(boundary).replace(call, 'findIndexFile(b.student)');
fs.writeFileSync(undoMutant, oldUndo);
A('撤批变异实际移除了索引选择参数', boundary >= 0 && oldUndo !== source);
const fu = fixture('mut-undo', true);
r = run(fu, undoMutant, undoArgs);
A('去修复负例：exit0删批但遗留英语流水，业务判据必红', r.code === 0 && !undone(fu) && read(path.join(fu.root, '_组卷台账.json')).batches.length === 0 && read(fu.english).items[0].reviews.length === 1);

console.log('\nRESULT=' + (failed ? 'FAIL' : 'PASS') + ' 断言=' + total + ' 失败=' + failed);
process.exitCode = failed ? 1 : 0;
