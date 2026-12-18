/* 拾光小册 · 阴性回归：两路重新盲解后清除「假设指纹」告警
 *
 * 背景（2026-12-18 第三轮全量核实）：
 *   `blindFpAssumed=true` 表示该卡的两路盲解是指纹补登记时「假设题干自改过」得来的（旧证据）。
 *   旧 `_盲解复核.mjs` 的 录入/批量 永远不清这个标记 —— 即使后来真的两路重新独立解题、
 *   重新落了当前指纹，assumedFp 告警也永远不归零。本轮补上「只有双方新指纹都对上当前题面才清」。
 *
 * 本用例用临时合成库跑真实 CLI，守四条边界：
 *   ① 只跑一路 → 假设标记仍在（不许单路洗白）
 *   ② 两路均按当前题面重解、指纹一致 → 清 blindFpAssumed，记 clearedAt，保留 assumedAt 历史
 *   ③ 两路之间改过题干（指纹不等）→ 标记仍在
 *   ④ 门禁 meta.assumedFp 实际下降（不是只改了字段没人消费）
 * 另守：原本就没有假设标记的卡不受影响；清过一次后再跑仍保持已清。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const E = require('./_测试环境.cjs');

let pass = 0; const fails = [];
const T = (name, ok, detail) => { if (ok) pass++; else fails.push(name + (detail ? ' — ' + detail : '')); };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-assumed-clear-'));
if (!path.resolve(tmp).startsWith(path.resolve(os.tmpdir()))) {
  console.error('✖ 合成库不在 os.tmpdir() 下，拒绝继续：' + tmp); process.exit(1);
}
const STU = '测试甲';
const IDX = path.join(tmp, STU, '_索引.json');
fs.mkdirSync(path.dirname(IDX), { recursive: true });

const card = (id, question, extra) => Object.assign({
  id, dir: id + '-x', question, answer: '答' + id, studentAnswer: '错' + id,
  blindStatus: '已通过', blindFingerprint: 'oldfp0000000', blindFingerprintVer: 2,
  blindSolveAt: '2026-11-14', status: '在册', answerSource: '',
  blindFpAssumed: true, blindFpAssumedAt: '2026-11-14',
}, extra || {});
const writeIdx = (items) => fs.writeFileSync(IDX, JSON.stringify({ student: STU, subject: '数学', updatedAt: '', items }, null, 2) + '\n', 'utf8');
const readIdx = () => JSON.parse(fs.readFileSync(IDX, 'utf8'));
const byId = (id) => readIdx().items.find(x => x.id === id);

writeIdx([
  card('M0001', '合成题一：1+1=?'),
  card('M0002', '合成题二：2+2=?'),
  card('M0003', '合成题三：3+3=?'),
  card('M0004', '合成题四：4+4=?', { blindFpAssumed: false, blindFpAssumedAt: undefined }),
]);
fs.writeFileSync(path.join(tmp, '_盲解双路.json'),
  JSON.stringify({ note: '测试用双路台账', lanes: {} }, null, 2) + '\n', 'utf8');

const runBlind = (args) => E.runToolSync('_盲解复核.mjs', args, { data: tmp });

/* ---------- 第 1 路：只跑一路 → 三张假设卡都不许清 ---------- */
let r = runBlind(['批量', '--student', STU, '--lane', '1', '--solver', '测试第1路', '--date', '2026-12-18',
  '--results', 'M0001=一致,M0002=一致,M0003=一致,M0004=一致']);
T('批量(第1路) 退出码 0', r.code === 0, 'code=' + r.code + ' ' + (r.err || '').slice(0, 300));
T('①【阴性对照】只跑一路 → M0001 假设标记仍在', byId('M0001').blindFpAssumed === true, String(byId('M0001').blindFpAssumed));
T('① 只跑一路 → M0002/M0003 假设标记仍在', byId('M0002').blindFpAssumed === true && byId('M0003').blindFpAssumed === true);
T('① 只跑一路 → 不写 clearedAt', byId('M0001').blindFpAssumedClearedAt === undefined);

/* ---------- 第 2 路：M0001 两路新指纹一致 → 应当清 ---------- */
r = runBlind(['批量', '--student', STU, '--lane', '2', '--solver', '测试第2路', '--date', '2026-12-18',
  '--results', 'M0001=一致']);
T('批量(第2路) 退出码 0', r.code === 0, 'code=' + r.code + ' ' + (r.err || '').slice(0, 300));
T('② 两路都重解 → M0001 blindFpAssumed=false', byId('M0001').blindFpAssumed === false, String(byId('M0001').blindFpAssumed));
T('② M0001 clearedAt=2026-12-18', byId('M0001').blindFpAssumedClearedAt === '2026-12-18', String(byId('M0001').blindFpAssumedClearedAt));
T('② 历史 blindFpAssumedAt 仍保留', byId('M0001').blindFpAssumedAt === '2026-11-14', String(byId('M0001').blindFpAssumedAt));
T('② M0001 blindStatus=已通过', byId('M0001').blindStatus === '已通过', byId('M0001').blindStatus);
T('② 未跑第2路的 M0002/M0003 标记仍在', byId('M0002').blindFpAssumed === true && byId('M0003').blindFpAssumed === true);
T('② 原本没有假设标记的 M0004 不受影响', !Object.prototype.hasOwnProperty.call(byId('M0004'), 'blindFpAssumedClearedAt'));

/* ---------- 第 2 路：M0002 正常；M0003 两路之间改过题干 → 不许清 ---------- */
const idx = readIdx();
idx.items.find(x => x.id === 'M0003').question = '合成题三（改过题干）：3+3=?';
fs.writeFileSync(IDX, JSON.stringify(idx, null, 2) + '\n', 'utf8');
r = runBlind(['批量', '--student', STU, '--lane', '2', '--solver', '测试第2路', '--date', '2026-12-18',
  '--results', 'M0002=一致,M0003=一致']);
T('批量(M0002/M0003 第2路) 退出码 0', r.code === 0, 'code=' + r.code + ' ' + (r.err || '').slice(0, 300));
T('② M0002 两路一致 → 标记清除', byId('M0002').blindFpAssumed === false, String(byId('M0002').blindFpAssumed));
T('③【阴性对照】M0003 两路指纹不等 → 标记仍在', byId('M0003').blindFpAssumed === true, String(byId('M0003').blindFpAssumed));
T('③ M0003 不写 clearedAt', byId('M0003').blindFpAssumedClearedAt === undefined);

/* ---------- 门禁 meta 实际下降 ---------- */
const g = runBlind(['门禁', '--json']);
let gate = null; try { gate = JSON.parse(g.out); } catch (e) { }
T('门禁 --json 可解析', !!gate, (g.out || '').slice(0, 120) + (g.err || '').slice(0, 120));
if (gate) {
  T('④ meta.assumedFp 只剩 M0003（1）', gate.meta && gate.meta.assumedFp === 1, JSON.stringify(gate.meta && gate.meta.assumedFp));
  T('④ cards 里 M0003 仍被判待重盲解', gate.cards && gate.cards[STU + '|M0003'] === '待重盲解', String(gate.cards && gate.cards[STU + '|M0003']));
  T('④ cards 里 M0001/M0002 恢复有效', gate.cards && gate.cards[STU + '|M0001'] === '有效' && gate.cards[STU + '|M0002'] === '有效', JSON.stringify([gate.cards && gate.cards[STU + '|M0001'], gate.cards && gate.cards[STU + '|M0002']]));
}

/* ---------- 幂等：已清的卡再跑一路仍保持已清，clearedAt 不变 ---------- */
r = runBlind(['批量', '--student', STU, '--lane', '2', '--solver', '测试第2路', '--date', '2026-12-19',
  '--results', 'M0001=一致']);
T('已清卡再次登记仍保持 blindFpAssumed=false', byId('M0001').blindFpAssumed === false && byId('M0001').blindFpAssumedClearedAt === '2026-12-18', JSON.stringify([byId('M0001').blindFpAssumed, byId('M0001').blindFpAssumedClearedAt]));

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { }
console.log(`RESULT=${fails.length ? 'FAIL' : 'PASS'} 断言=${pass + fails.length} 通过=${pass} 失败=${fails.length}`);
if (fails.length) { console.log('失败项：'); for (const f of fails) console.log('  ✖ ' + f); process.exit(1); }
