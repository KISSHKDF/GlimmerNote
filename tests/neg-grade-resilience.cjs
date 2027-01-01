#!/usr/bin/env node
/* 只在独立合成库跑真实 CLI：卷身份、部分回录、乱序评分、撤批和丢回执重试。 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-testlib-' + process.pid + '-'));
process.env.CTB_DATA = process.env.CTB_TEST_LIB = tmp;
const E = require('./_测试环境.cjs');
E.registerTempDir(tmp);
E.assertWritableLib('判分可靠性合成回归');
const A = '合成甲', B = '合成乙', firstDue = '2026-11-29';
const old = 'P20261201-01', recent = 'P20261210-01';
const ids = ['M0001', 'M0002'];
let count = 0, failed = 0;
function check(label, ok, detail = '') {
  count++; if (!ok) failed++;
  console.log((ok ? '[OK] ' : '[FAIL] ') + label + (!ok && detail ? '：' + detail : ''));
}
function json(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const paper = (extra = {}) => ({ paperId: old, date: '2026-12-01', student: A, subject: '数学',
  items: ids, status: '待批改', results: {}, ...extra });
function fixture(name, batches = [paper()]) {
  const root = path.join(tmp, name), ledger = path.join(root, '_组卷台账.json');
  const index = student => path.join(root, student, '数学', '_索引.json');
  for (const student of [A, B]) {
    json(index(student), { student, subject: '数学', items: ids.map((id, i) => ({ id, dir: id, status: '在册',
      question: '计算 ' + (i + 1) + ' + 1。', answer: String(i + 2), errorCount: 1, nextDue: firstDue, reviews: [] })) });
  }
  json(ledger, { batches, paperSeq: {} });
  const logs = () => {
    const dir = path.join(root, '_复习日志');
    return fs.existsSync(dir) ? fs.readdirSync(dir).sort().flatMap(file => fs.readFileSync(path.join(dir, file), 'utf8')
      .trim().split(/\r?\n/).filter(Boolean).map(row => JSON.parse(row))) : [];
  };
  const bytes = () => JSON.stringify([[ledger, index(A), index(B)].map(file => fs.readFileSync(file, 'utf8')), logs()]);
  function run(args, tool = '_标记复习.mjs') {
    const env = { ...process.env, CTB_DATA: root, CTB_TEST_LIB: root, LOCALAPPDATA: path.join(tmp, 'local'),
      CTB_TXN_DIR: path.join(tmp, 'txn'), CTB_LEGACY_TXN_BASE: path.join(tmp, 'legacy'), CTB_PACKS: path.join(tmp, 'packs') };
    delete env.CTB_LOCK_TOKEN;
    const r = spawnSync(process.execPath, [E.tool(tool), ...args], { encoding: 'utf8', env, timeout: 30000, windowsHide: true });
    if (r.error || r.signal) throw r.error || new Error('进程中断：' + r.signal);
    return { code: r.status, text: r.stdout + r.stderr };
  }
  function must(args, tool) {
    const r = run(args, tool);
    if (r.code !== 0) throw new Error(args[0] + ' 对照失败：' + r.text);
    return r.text;
  }
  function reject(label, args, expected) {
    const before = bytes(), r = run(args);
    check(label, r.code !== 0 && expected.test(r.text) && !/已回录|已入账|同步完成/.test(r.text) && before === bytes(), r.text.slice(-700));
  }
  function sync(papers) {
    const file = path.join(root, '_sync.json'); json(file, { papers }); return ['同步', '--file', file];
  }
  return { index, ledger: () => read(ledger), card: (student = A, i = 0) => read(index(student)).items[i],
    logs, bytes, run, must, reject, sync };
}
const grade = (results, id = old, date = '2026-12-01') => ['批改', '--paper', id, '--results', results, '--date', date];
const undo = id => ['撤批', '--paper', id];

{
  const f = fixture('grade');
  f.reject('全是卷外编号，不能报告回录成功', grade('M0099=对'), /M0099/);
  f.reject('混入卷外编号，合法那题也不落半笔', grade('M0001=错,M0099=对'), /M0099/);
  f.reject('只有分隔符不算判分', grade(' , ; '), /空|至少|无有效/);
}
{
  const f = fixture('partial');
  f.must([...grade('M0001=错', old, '2026-12-03'), '--by', '孩子', '--note', '第一题原笔记']);
  const first = JSON.stringify(f.card().reviews);
  check('合法的部分批改只更新卷内对应学生和卡', f.ledger().batches[0].status === '待批改' && f.card().errorCount === 2 &&
    f.card(B).reviews.length === 0 && f.card(A, 1).reviews.length === 0 && f.logs().length === 1);
  f.must(f.sync([paper({ results: { M0002: '对' }, gradedAt: '2026-12-04' })]));
  check('增量同步只补变化题，不改首题日期、判分人和笔记', f.ledger().batches[0].status === '已批改' &&
    JSON.stringify(f.card().reviews) === first && f.card(A, 1).reviews[0].date === '2026-12-04' && f.logs().length === 2);
  f.must(f.sync([paper({ results: { M0002: '对' } })]));
  check('相同增量重复同步没有新评分或旁路行', f.logs().length === 2 && f.card(A, 1).reviews.length === 1);
}
{
  for (const [field, changes] of Object.entries({ student: { student: B }, subject: { subject: '英语' },
    date: { date: '2026-12-02' }, items: { items: [...ids].reverse() } })) {
    const f = fixture('identity-' + field);
    f.reject('同步同号卷 ' + field + ' 不一致整包拒绝，另一张合法卷也不写', f.sync([
      paper({ paperId: recent, date: '2026-12-10', results: { M0001: '对' } }),
      paper({ ...changes, results: { M0001: '错' } }),
    ]), /身份|冲突|不一致/);
  }
  const f = fixture('unknown');
  f.reject('同步的新卷带有卷外题号也不得入账', f.sync([paper({ paperId: recent, results: { M0099: '错' } })]), /M0099/);
  f.reject('同包相同卷号不能指向两个学生', f.sync([paper({ paperId: recent }),
    paper({ paperId: recent, student: B, results: { M0001: '错' } })]), /重复|冲突|不一致/);
  const dup = fixture('duplicate', [paper(), paper({ student: B })]);
  dup.reject('旧台账同号卷拒绝猜测学生', grade('M0001=对'), /重复|结构异常|歧义/);
}
{
  const f = fixture('dates', [paper({ items: [ids[0]] }), paper({ paperId: recent, date: '2026-12-10', items: [ids[0]] })]);
  f.must(grade('M0001=对', recent, '2026-12-10'));
  f.must(grade('M0001=错'));
  check('较早记录后补，建议日仍从最新一次通过起算', f.card().lastReviewedAt === '2026-12-10' &&
    f.card().nextDue === '2026-12-17' && f.card().passStreak === 1);
  const row = f.logs().at(-1);
  check('流水记录本次结果，同时准确反映判后排期', row.result === '错' && row.dueAfter === '2026-12-17' && row.intervalAfter === 7);
  f.must(grade('M0001=对'));
  check('更正旧卷改变连对，按最新日期和新阶梯计算', f.card().nextDue === '2026-12-25' && f.card().passStreak === 2);
  f.must(undo(recent));
  check('先撤新卷只剩旧卷时，按旧卷算回建议日', f.card().nextDue === '2026-12-08' && f.card().reviews.length === 1);
  f.must(undo(old));
  check('跨卷、更正、倒序撤完仍回到首评前首次建议日', f.card().nextDue === firstDue && f.card().reviews.length === 0);
  const single = fixture('first');
  single.must(grade('M0001=半对')); single.must(grade('M0001=错')); single.must(undo(old));
  check('首评更正后撤批，两题均保留原来未复习的建议日', single.card().nextDue === firstDue &&
    single.card(A, 1).nextDue === firstDue && single.card().errorCount === 1);
}
{
  const f = fixture('receipt', []);
  for (const item of read(f.index(A)).items) {
    const dir = path.join(path.dirname(f.index(A)), item.dir); fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, '题干.html'), '<p>' + item.question + '</p>\n');
    fs.writeFileSync(path.join(dir, '错题记录.md'), '**原题**：' + item.question + '\n\n## 正确答案\n' + item.answer + '\n');
  }
  const decl = path.join(tmp, 'answers.json');
  json(decl, ids.map(id => ({ card: A + '|' + id, mode: 'zone', slots: [] })));
  f.must(['批量', '--file', decl], '_作答门禁.mjs');
  for (const lane of ['1', '2']) f.must(['批量', '--student', A, '--lane', lane, '--results',
    ids.map(id => id + '=一致').join(','), '--solver', '合成回归路' + lane], '_盲解复核.mjs');
  const session = '合成场次|' + JSON.stringify([A, '数学']);
  const make = (key, student = A, subject = '数学', cards = ids, date = '2026-12-01') => ['组卷', '--student', student,
    '--subject', subject, '--ids', cards.join(','), '--date', date, ...(key == null ? [] : ['--session', key])];
  f.must(make(session));
  const before = f.bytes(), retry = f.must(make(session, A, '数学', ids, '2026-12-02'));
  check('到期题组卷丢收据，跨日重试复用原卷且不消耗水印', before === f.bytes() && retry.includes('已入账 ' + old) &&
    f.ledger().batches.length === 1 && f.ledger().paperSeq.P20261201 === 1);
  f.reject('同键不能换学生', make(session, B), /冲突|不一致/);
  f.reject('同键不能换学科', make(session, A, '英语'), /冲突|不一致/);
  f.reject('同键不能换题或改序', make(session, A, '数学', [...ids].reverse()), /冲突|不一致/);
  f.reject('空白键不能退化为新卷', make('   '), /session/);
  f.must(grade('M0001=对,M0002=对'));
  const after = f.bytes(), gradedRetry = f.run(make(session));
  check('已判卷重试不重复建卷，也不被近期印卷门禁挡住', gradedRetry.code === 0 && gradedRetry.text.includes('已入账 ' + old) && after === f.bytes());
  f.must(undo(old));
  f.reject('已撤销会话重试不复活', make(session), /撤销|撤批|作废/);
  const next = f.run(make('新场次')), plain = f.run(make(null));
  check('不同会话和不带会话仍可按到期规则正常组卷', next.code === 0 && plain.code === 0 &&
    f.ledger().batches.length === 2 && f.ledger().paperSeq.P20261201 === 3);
}
console.log('RESULT=' + (failed ? 'FAIL' : 'PASS') + ' 断言=' + count + ' 失败=' + failed);
process.exitCode = failed ? 1 : 0;
