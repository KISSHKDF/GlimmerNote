#!/usr/bin/env node
'use strict';
// 独立普通卡，无快录任务。让真实 CLI 做双路登记、改卡、补登、准入和正式组卷。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-blind-answer-'));
const lib = path.join(root, 'lib'), student = '合成甲', base = path.join(lib, '七年级-' + student);
const index = path.join(base, '_索引.json'), book = path.join(lib, '_盲解双路.json'), ledger = path.join(lib, '_组卷台账.json');
const key = id => student + '|' + id;
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const put = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 1) + '\n');
const items = () => read(index).subjects.数学.items;
const env = { ...process.env, CTB_DATA: lib, CTB_TEST_LIB: lib, CTB_LOCK_TOKEN: '', CTB_TXN_DIR: path.join(root, 'txn'),
  CTB_LEGACY_TXN_BASE: path.join(root, 'legacy'), GLIMMERNOTE_PROC: path.join(root, 'proc') };
let total = 0, failed = 0;
function check(label, ok) {
  total++;
  if (!ok) failed++;
  console.log((ok ? '[OK] ' : '[FAIL] ') + label);
}
function run(tool, args, codes = [0]) {
  const r = spawnSync(process.execPath, [path.resolve(__dirname, '../src/tools', tool + '.mjs'), ...args],
    { env, encoding: 'utf8', timeout: 30000, cwd: root });
  if (r.error || !codes.includes(r.status)) throw new Error(`${tool} ${args[0]} exit=${r.status} ${r.error || r.stderr || r.stdout}`);
  return r;
}
const blind = (lane, ids) => run('_盲解复核', ['批量', '--student', student, '--lane', lane, '--solver', '独立会话' + lane,
  '--date', '2026-12-14', '--results', ids.map(id => id + '=一致').join(',')]);
const admit = () => JSON.parse(run('_标记复习', ['准入', '--student', student, '--json']).stdout).admit;
const gate = id => {
  const r = run('_盲解复核', ['门禁', '--student', student, '--ids', id, '--json'], [0, 1]);
  const g = JSON.parse(r.stdout);
  if (g.ok !== (r.status === 0)) throw new Error('退出码和盲解门禁 JSON 不一致');
  return g.cards[key(id)];
};
const paper = id => run('_标记复习', ['组卷', '--student', student, '--subject', '数学', '--ids', id], [0, 2]);
const question = '计算 1 + 1。', html = '<div class="stem"><p>' + question + '</p></div>';
const fix = (answer, dry = false) => {
  const file = path.join(root, 'fix.json');
  put(file, { cards: [{ subject: '数学', title: '合成题', questionText: question, stemHtml: html, answer,
    answerSource: '独立判卷', teacherAnswer: '', kpoints: ['加法'], hasFigure: false }] });
  run('_录题入库', ['改卡', 'M0001', '--student', student, '--subject', '数学', '--file', file, ...(dry ? ['--dry'] : [])]);
};
try {
  const ids = ['M0001', 'M0002', 'M0003', 'M0004'];
  const cards = ids.map(id => {
    const dir = path.join(base, '数学', id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '题干.html'), html + '\n');
    fs.writeFileSync(path.join(dir, '错题记录.md'), `**原题**：${question}\n\n## 正确答案\n**二**\n`);
    return { id, dir: id, status: '在册', question, answer: '二', studentAnswer: '3', answerSource: '独立判卷', reviews: [] };
  });
  put(index, { student, grade: '七年级', subjects: { 数学: { items: cards } } });
  put(ledger, { batches: [], paperSeq: {} });
  const decl = path.join(root, 'decl.json');
  put(decl, ids.map(id => ({ card: key(id), mode: 'zone', slots: [] })));
  run('_作答门禁', ['批量', '--file', decl]);
  for (const lane of ['1', '2']) blind(lane, ids);
  const db = read(book), j = read(index), first = j.subjects.数学.items[0];
  const beforeFp = first.blindFingerprint;
  check('新双路回执分别绑定同一答案，保留题干 v3', first.blindFingerprintVer === 3 &&
    !!db.lanes[key(first.id)].lane1.answerFp && db.lanes[key(first.id)].lane1.answerFp === db.lanes[key(first.id)].lane2.answerFp);
  // 旧格式对照，不伪造答案指纹。台账漂移对照仅改变旧结论，不动题干和答案。
  delete first.blindAnswerRequired;
  for (const lane of ['lane1', 'lane2']) delete db.lanes[key(first.id)][lane].answerFp;
  db.lanes[key('M0003')].lane2.verdict = '已修正';
  put(index, j); put(book, db);
  const initial = admit();
  check('旧双路未改动仍可用', initial[key('M0001')].ok && gate('M0001') === '有效');
  check('题面新鲜但台账漂移只拦本卡', gate('M0003') === '有效' && !initial[key('M0003')].ok &&
    /台账/.test(initial[key('M0003')].why) && initial[key('M0002')].ok);
  const empty = fs.readFileSync(ledger, 'utf8');
  check('台账漂移时正式组卷被拒且未消耗批次', paper('M0003').status === 2 && fs.readFileSync(ledger, 'utf8') === empty);
  fix('二'); fix('2', true);
  check('同答案重写和改卡演练不使旧证据失效', items()[0].answer === '二' && gate('M0001') === '有效');
  fix('2');
  check('普通改卡只改答案，题干字节和题干指纹不变', items()[0].answer === '2' && items()[0].blindFingerprint === beforeFp &&
    fs.readFileSync(path.join(base, '数学', 'M0001', '题干.html'), 'utf8') === html + '\n');
  check('旧卡改答案立即过期，不再准入', gate('M0001') === '待重盲解' && !admit()[key('M0001')].ok);
  check('旧答案的正式组卷请求被拒且台账原字节不变', paper('M0001').status === 2 && fs.readFileSync(ledger, 'utf8') === empty);
  check('同库另一张合格卡正常入账', paper('M0002').status === 0 && read(ledger).batches.at(-1).items.join() === 'M0002');
  blind('1', ['M0001']);
  run('_盲解复核', ['同步双路']);
  check('重跑一路再同步也不能与旧答案的另一路拼成通过', gate('M0001') !== '有效' && !admit()[key('M0001')].ok);
  blind('2', ['M0001']);
  check('两路按当前答案重登才恢复', gate('M0001') === '有效' && admit()[key('M0001')].ok);
  run('_作答门禁', ['补登', '--card', key('M0001'), '--answer', '二']);
  check('作答补登改变主答案也失效', items()[0].answer === '二' && gate('M0001') === '待重盲解');
  blind('2', ['M0001']);
  check('两个不同答案版本的新版回执不能合并', gate('M0001') !== '有效');
  blind('1', ['M0001']);
  check('倒序补齐双路恢复有效', gate('M0001') === '有效');
  const altered = read(index);
  altered.subjects.数学.items[0].answer = '2';
  put(index, altered);
  check('直接改变新卡答案也能从台账检出', gate('M0001') === '待重盲解');
  put(decl, [{ card: key('M0004'), slots: ['2'] }]);
  run('_作答门禁', ['批量', '--file', decl]);
  check('逐空答案改变使旧双路失效', gate('M0004') === '待重盲解');
  const missing = read(book);
  delete missing.lanes[key('M0002')]; put(book, missing);
  check('索引显示已通过但双路回执丢失不能放行', gate('M0002') !== '有效' && !admit()[key('M0002')].ok);
} catch (e) { check(e.stack, false); }
finally {
  if (path.dirname(root) === path.resolve(os.tmpdir()) && path.basename(root).startsWith('gn-blind-answer-')) fs.rmSync(root, { recursive: true, force: true });
  check('清理自有合成库', !fs.existsSync(root));
}
console.log(`RESULT=${failed ? 'FAIL' : 'PASS'} 断言=${total} 失败=${failed}`);
process.exitCode = failed ? 1 : 0;
