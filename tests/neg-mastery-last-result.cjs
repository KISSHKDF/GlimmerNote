#!/usr/bin/env node
/* 历史间隔答对不能掩盖最新一次错/半对；仍保留最新答对时的两条掌握通道。 */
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
const A = (label, ok, detail = '') => { total++; if (!ok) failed++; console.log((ok ? '[OK] ' : '[FAIL] ') + label + (detail ? ' → ' + detail : '')); };
const json = (p, j) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(j) + '\n'); };
const revs = rows => rows.map(([date, result], i) => ({ date, result, paper: '历史-' + i }));
function grade(label, rows, result, entry = tool) {
  const root = path.join(tmp, label), index = path.join(root, '合成甲', '_索引.json');
  json(index, { student: '合成甲', subjects: { 数学: { items: [{ id: 'M0001', status: '在册', question: '合成题', difficulty: '中', errorCount: 1, reviews: revs(rows) }] } } });
  json(path.join(root, '_组卷台账.json'), { batches: [{ paperId: 'P20261206-01', date: '2026-12-06', student: '合成甲', subject: '数学', items: ['M0001'], status: '待批改', results: {} }] });
  const env = { ...process.env, CTB_DATA: root, CTB_TXN_DIR: path.join(tmp, 'txn'), CTB_LEGACY_TXN_BASE: path.join(tmp, 'legacy'), LOCALAPPDATA: path.join(tmp, 'local'), CTB_PACKS: path.join(tmp, 'packs') };
  delete env.CTB_LOCK_TOKEN;
  const r = spawnSync(process.execPath, [entry, '批改', '--paper', 'P20261206-01', '--results', 'M0001=' + result, '--date', '2026-12-06'], { env, encoding: 'utf8', timeout: 20000, windowsHide: true });
  return { code: r.status, item: JSON.parse(fs.readFileSync(index, 'utf8')).subjects.数学.items[0], out: String(r.stdout || ''), err: String(r.stderr || r.error || '') };
}
const spaced = [['2026-11-01', '对'], ['2026-11-10', '对']];
for (const [result, expected, due] of [['错', '已复习·再错', '2026-12-07'], ['半对', '已复习·半对', '2026-12-09']]) {
  const r = grade('latest-' + result, spaced, result);
  A('最新' + result + '：真实CLI写入对应复习态，不沿用历史掌握', r.code === 0 && r.item.reviewStatus === expected, r.out.trim());
  A('最新' + result + '：连对归零，建议日及掌握日期一致', r.item.passStreak === 0 && r.item.nextDue === due && r.item.masteredAt === null);
}
let r = grade('delayed-right', [['2026-11-01', '对'], ['2026-11-09', '错']], '对');
A('最新答对且历史间隔≥7天，仍可凭间隔证据掌握', r.code === 0 && r.item.reviewStatus === '已掌握' && r.item.passStreak === 1);
r = grade('consecutive-right', [['2026-12-05', '对']], '对');
A('两次连续答对仍保持既有掌握语义', r.code === 0 && r.item.reviewStatus === '已掌握' && r.item.passStreak === 2);
r = grade('short-delay', [['2026-12-04', '对'], ['2026-12-05', '错']], '对');
A('间隔不足且只连对一次，继续在复习池', r.code === 0 && r.item.reviewStatus === '已复习·通过' && r.item.passStreak === 1);
r = grade('first-wrong', [], '错');
A('无历史间隔证据时首次答错的行为保持一致', r.code === 0 && r.item.reviewStatus === '已复习·再错' && r.item.reviewCount === 1);

const fixed = 'const mastery = pass >= 2 || (pass === 1 && delayedPassPair(revs));';
const old = 'const mastery = pass >= 2 || delayedPassPair(revs);';
const mutant = path.join(tools, '_掌握去修复.mjs');
const mutated = source.replace(fixed, old);
A('去修复接点存在且唯一', source.split(fixed).length - 1 === 1 && mutated !== source);
fs.writeFileSync(mutant, mutated);
for (const result of ['错', '半对']) {
  r = grade('mutated-' + result, spaced, result, mutant);
  A('去修复负例：最新' + result + '又变成已掌握，业务判据必红', r.code === 0 && r.item.passStreak === 0 && r.item.reviewStatus === '已掌握', r.out.trim());
}
console.log('\nRESULT=' + (failed ? 'FAIL' : 'PASS') + ' 断言=' + total + ' 失败=' + failed);
process.exitCode = failed ? 1 : 0;
