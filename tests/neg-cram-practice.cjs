#!/usr/bin/env node
/**
 * 独立突击账的真实 CLI 契约：从零合成库并用正式工具登记准入。
 * 只写自己创建的临时库，锁/事务/旧锁迁移目录一并隔离，不变异共享源码。
 * node tests/neg-cram-practice.cjs
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..');
const TOOLS = path.join(ROOT, 'src', 'tools');
const OWNED = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-cram-practice-'));
const TEMPLATE = path.join(OWNED, 'seed');
const STUDENT = '合成突击学生', SUBJECT = '数学', DATE = '2099-01-02';
const IDS = ['M9001', 'M9002'];
let passed = 0, failed = 0, copies = 0;
function A(label, ok, detail = '') {
  if (ok) passed++; else failed++;
  console.log((ok ? '[OK]   ' : '[FAIL] ') + label + (detail ? ' → ' + String(detail).slice(0, 220) : ''));
}
const json = (p, obj) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(obj, null, 2) + '\n', 'utf8'); };
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const cramAt = lib => path.join(lib, '_复习日志', 'cram.json');
const indexAt = (lib, subject = SUBJECT) => path.join(lib, STUDENT, subject, '_索引.json');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const sha = p => hash(fs.readFileSync(p));
function envOf(lib) {
  const env = { ...process.env, CTB_DATA: lib, CTB_TEST_LIB: lib, NODE_ENV: 'test',
    CTB_TXN_DIR: path.join(OWNED, 'txn'), CTB_LEGACY_TXN_BASE: path.join(OWNED, 'legacy'), LOCALAPPDATA: path.join(OWNED, 'local') };
  delete env.CTB_LOCK_TOKEN;
  return env;
}
function runTool(lib, name, args) {
  const r = spawnSync(process.execPath, [path.join(TOOLS, name), ...args], {
    cwd: lib, env: envOf(lib), encoding: 'utf8', timeout: 30000, maxBuffer: 8e6,
  });
  return { code: r.status === null ? -1 : r.status, out: String(r.stdout || ''), err: String(r.stderr || '') + String(r.error || '') };
}
function must(lib, name, args) {
  const r = runTool(lib, name, args);
  if (r.code !== 0) throw new Error(name + ' ' + args[0] + ': ' + r.code + '\n' + r.out + r.err);
  return r;
}
const mark = (lib, args) => runTool(lib, '_标记复习.mjs', args);
const mustMark = (lib, args) => must(lib, '_标记复习.mjs', args);
const argsOf = (session, results = 'M9001=对,M9002=错') => ['突击', '--student', STUDENT, '--subject', SUBJECT,
  '--session', session, '--results', results, '--date', DATE, '--by', '家长', '--note', '合成突击'];
function clone() {
  const lib = path.join(OWNED, 'lib-' + (++copies));
  fs.cpSync(TEMPLATE, lib, { recursive: true });
  return lib;
}
function snapshot(lib, includeCram = false) {
  const out = {};
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name), rel = path.relative(lib, full).replace(/\\/g, '/');
      if (ent.isDirectory()) walk(full);
      else if (includeCram || !rel.startsWith('_复习日志/_备份-真源/') && rel !== '_复习日志/cram.json') out[rel] = sha(full);
    }
  }
  walk(lib);
  return JSON.stringify(out);
}
function editSynthetic(lib, fn) {
  const p = indexAt(lib), j = readJson(p);
  fn(j); json(p, j);
}
function refused(lib, label, args, expected) {
  const before = snapshot(lib, true), r = mark(lib, args);
  A(label + ' 拒绝', r.code !== 0 && expected.test(r.err), 'exit=' + r.code + ' ' + r.err.split('\n').slice(0, 2).join(' '));
  A(label + ' 拒绝后库内所有文件字节不变', snapshot(lib, true) === before);
}
function concurrent(lib, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(TOOLS, '_标记复习.mjs'), ...args], {
      cwd: lib, env: envOf(lib), stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '', err = '';
    child.stdout.on('data', b => { out += b; }); child.stderr.on('data', b => { err += b; });
    child.on('error', reject); child.on('close', code => resolve({ code, out, err }));
  });
}

(async () => {
  try {
    console.log('合成根 = ' + OWNED);
    const sourceFiles = ['_标记复习.mjs', '_突击练习.mjs'].map(n => path.join(TOOLS, n));
    const sourceHashes = sourceFiles.map(sha);
    const C = await import(pathToFileURL(path.join(TOOLS, '_突击练习.mjs')).href);
    A('helper import 不创建库文件', !fs.existsSync(TEMPLATE));
    const empty = { version: 1, events: [] };
    const pure = C.planCramRecord(empty, { student: STUDENT, subject: SUBJECT, sessionId: 'pure', date: DATE,
      results: { M9001: '半对' } }, '2099-01-02T01:02:03.000Z');
    A('纯规划不改传入对象且给出版本化事件', empty.events.length === 0 && pure.log.events[0].version === 1 && pure.log.events[0].type === 'cram');
    const projected = C.cramBatches(pure.log);
    projected[0].items.push('FAKE'); projected[0].results.M9001 = '错';
    A('投影的 items/results 与原事件分离', pure.log.events[0].items.length === 1 && pure.log.events[0].results.M9001 === '半对');

    for (const [subject, ids] of [[SUBJECT, IDS], ['英语', ['E9001']]]) {
      const base = path.dirname(indexAt(TEMPLATE, subject));
      const items = ids.map((id, i) => {
        const question = '计算 ' + (i + 1) + ' + 1。';
        fs.mkdirSync(path.join(base, id), { recursive: true });
        fs.writeFileSync(path.join(base, id, '题干.html'), '<div class="stem"><p>' + question + '</p></div>\n', 'utf8');
        fs.writeFileSync(path.join(base, id, '错题记录.md'), '**原题**：' + question + '\n\n## 正确答案\n' + (i + 2) + '\n', 'utf8');
        return { id, dir: id, question, answer: String(i + 2), status: '在册', errorCount: 3, reviews: [
          { paper: 'P20980101-01', date: '2098-01-01', result: '对', by: '家长' },
        ], nextDue: '2099-12-31', reviewStatus: '已复习·通过', passStreak: 1, elo: 1620 + i, masteredAt: null };
      });
      json(indexAt(TEMPLATE, subject), { student: STUDENT, subject, ability: 1520, abilityBySubject: { [subject]: 1540 }, items });
      const decl = path.join(OWNED, 'answers-' + subject + '.json');
      json(decl, ids.map(id => ({ card: STUDENT + '|' + id, mode: 'zone', slots: [] })));
      must(TEMPLATE, '_作答门禁.mjs', ['批量', '--file', decl]);
      for (const lane of ['1', '2']) must(TEMPLATE, '_盲解复核.mjs', ['批量', '--student', STUDENT, '--subject', subject,
        '--lane', lane, '--results', ids.map(id => id + '=一致').join(','), '--solver', '突击合成路' + lane]);
    }
    json(path.join(TEMPLATE, '_组卷台账.json'), { batches: [{ paperId: 'P20980101-01', student: STUDENT,
      subject: SUBJECT, date: '2098-01-01', items: IDS, status: '已批改', results: { M9001: '对', M9002: '错' } }], paperSeq: { P20980101: 1 } });
    fs.mkdirSync(path.join(TEMPLATE, '_复习日志'), { recursive: true });
    fs.writeFileSync(path.join(TEMPLATE, '_复习日志', 'revlog-209801.jsonl'), '{"type":"normal","cardId":"M9001"}\n', 'utf8');
    const registered = readJson(indexAt(TEMPLATE)).items;
    A('合成题通过真实双路登记与作答登记，无force', registered.every(it => it.blindStatus === '已通过' && it.blindFingerprintVer === 3 && it.answerMode === 'zone'));

    console.log('\n== 真实记录 / 幂等 / 撤销 / 独立真源 ==');
    const lib = clone(), business = snapshot(lib);
    const emptyQuery = JSON.parse(mustMark(lib, ['突击记录', '--json']).out);
    A('空日志查询给空投影且不创建 cram.json', emptyQuery.ok === true && emptyQuery.batches.length === 0 && !fs.existsSync(cramAt(lib)));
    const dry = JSON.parse(mustMark(lib, [...argsOf('dry'), '--dry', '--json']).out);
    A('dry经过真实准入但不落日志', dry.dry === true && dry.changed === false && !fs.existsSync(cramAt(lib)));
    const first = JSON.parse(mustMark(lib, [...argsOf('s1'), '--json']).out);
    A('合法在册题记录返回 C日期-序号与已记录投影', first.ok === true && first.paperId === 'C20990102-01' && first.batch.status === '已记录' && first.changed === true);
    const rawFirst = fs.readFileSync(cramAt(lib)), event = readJson(cramAt(lib)).events[0];
    A('日志只有版本与events，首事件身份/判分/操作者完整', event.version === 1 && event.type === 'cram' && event.sessionId === 's1' && event.student === STUDENT && event.subject === SUBJECT && event.results.M9002 === '错' && event.by === '家长');
    const again = JSON.parse(mustMark(lib, [...argsOf('s1', 'm9002＝错；m9001＝对'), '--json']).out);
    A('同session顺序或全角格式不同仍幂等返回同批次', again.paperId === first.paperId && again.idempotent && !again.changed);
    A('幂等重试连日志原字节也不改', fs.readFileSync(cramAt(lib)).equals(rawFirst));
    refused(lib, '同session不同判分', [...argsOf('s1', 'M9001=错,M9002=错'), '--json'], /session 已存在但输入冲突/);
    const noteConflict = argsOf('s1'); noteConflict[noteConflict.indexOf('--note') + 1] = '另一备注';
    refused(lib, '同session不同备注', noteConflict, /输入冲突/);
    const nonJson = mustMark(lib, argsOf('s2', 'M9001=半对'));
    A('非JSON成功stdout含可解析批次号', /C20990102-02/.test(nonJson.out));
    const queryBytes = fs.readFileSync(cramAt(lib));
    const query = JSON.parse(mustMark(lib, ['突击记录', '--student', STUDENT, '--subject', SUBJECT, '--session', 's1', '--json']).out);
    A('JSON按身份/session筛选并保留关联事件', query.batches.length === 1 && query.batches[0].paperId === first.paperId && query.events.length === 1);
    A('只读查询不写日志', fs.readFileSync(cramAt(lib)).equals(queryBytes));
    const beforeUndoEvent = JSON.stringify(readJson(cramAt(lib)).events[0]);
    const undo = JSON.parse(mustMark(lib, ['撤突击', '--paper', first.paperId, '--date', DATE, '--by', '家长', '--note', '合成撤销', '--json']).out);
    const undoneLog = readJson(cramAt(lib));
    A('撤销追加undo且保留原cram事件', undoneLog.events.length === 3 && undoneLog.events[2].type === 'undo' && JSON.stringify(undoneLog.events[0]) === beforeUndoEvent);
    A('撤销投影状态和理由完整', undo.batch.status === '已撤销' && undo.batch.undoDate === DATE && undo.batch.undoNote === '合成撤销');
    const undoBytes = fs.readFileSync(cramAt(lib));
    const undoAgain = JSON.parse(mustMark(lib, ['撤突击', '--paper', first.paperId, '--json']).out);
    const replay = JSON.parse(mustMark(lib, [...argsOf('s1'), '--json']).out);
    A('重复撤销与撤销后重试均幂等，不复活批次', undoAgain.idempotent && replay.idempotent && replay.batch.status === '已撤销');
    A('重复撤销/已撤销session重试不重写日志', fs.readFileSync(cramAt(lib)).equals(undoBytes));
    const third = JSON.parse(mustMark(lib, [...argsOf('s3', 'M9001=对'), '--json']).out);
    A('撤销后序号不复用', third.paperId === 'C20990102-03');
    A('记录/重复/查询/撤销全过程主台账、索引、reviews、Elo、revlog及其他源字节不变', snapshot(lib) === business);

    console.log('\n== 非法CLI输入必须零写入 ==');
    const bad = [
      ['缺少session', argsOf('s').filter((x, i, arr) => x !== '--session' && arr[i - 1] !== '--session'), /session/],
      ['空session', argsOf(' '), /session/],
      ['空结果', argsOf('empty', ','), /结果格式|results/],
      ['重复题号', argsOf('dup', 'M9001=对,m9001=错'), /重复编号/],
      ['非法判分', argsOf('rating', 'M9001=不错'), /非法结果/],
      ['多余等号', argsOf('equals', 'M9001=对=错'), /结果格式/],
      ['非法题号', argsOf('id', '../M9001=对'), /题号非法/],
      ['空结果尾段', argsOf('tail', 'M9001=对,'), /结果格式/],
      ['force不得绕过', [...argsOf('force'), '--force'], /不接受 --force/],
      ['refresh不得写其他产物', [...argsOf('refresh'), '--refresh'], /不接受 --refresh/],
    ];
    for (const [label, args, expected] of bad) refused(lib, label, args, expected);
    for (const [flag, value, expected] of [['date', '2099-02-30', /真实日期/], ['by', '某人', /by 只能/],
      ['student', '不存在学生', /不在.*库中/], ['subject', '英语', /不在.*英语.*库中/]]) {
      const args = argsOf('bad-' + flag); args[args.indexOf('--' + flag) + 1] = value;
      refused(lib, '非法' + flag, args, expected);
    }
    refused(lib, '未知卡', argsOf('unknown', 'M9999=对'), /不在.*库中/);
    refused(lib, '未知撤销批次', ['撤突击', '--paper', 'C20990102-99'], /找不到突击批次/);
    refused(lib, '普通批次不得作为突击撤销', ['撤突击', '--paper', 'P20990102-01'], /paper 必须/);
    refused(lib, '空查询flag不得当成未筛选', ['突击记录', '--student'], /需要非空值/);

    console.log('\n== 真实准入反例：状态 / 身份 / 盲解 / 来源 / 作答 / 题干 ==');
    const cases = [
      ['已归档', j => { j.items[0].status = '已归档'; }, /出库门禁/],
      ['已掌握', j => { j.items[0].status = '已掌握'; }, /出库门禁/],
      ['状态缺失', j => { delete j.items[0].status; }, /出库门禁/],
      ['未盲解', j => { j.items[0].blindStatus = '未盲解'; }, /突击盲解门禁/],
      ['没有独立来源', j => { j.items[0].answerSource = '仅红笔'; }, /答案来源门禁/],
      ['教师异议未裁决', j => { j.items[0].teacherConflict = { teacher: '3', adopted: '2' }; }, /教师异议待裁决/],
      ['作答契约失效', j => { j.items[0].answerMode = 'bogus'; }, /作答契约门禁/],
    ];
    for (const [label, change, expected] of cases) {
      const local = clone(); editSynthetic(local, change);
      refused(local, label, argsOf('admission-' + label, 'M9001=对'), expected);
    }
    refused(clone(), '位置参数', [...argsOf('positional', 'M9001=对'), 'unexpected'], /不接受位置参数/);
    const stale = clone();
    fs.appendFileSync(path.join(path.dirname(indexAt(stale)), 'M9001', '题干.html'), '<p>新增条件。</p>\n', 'utf8');
    refused(stale, '题干改后盲解指纹失效', argsOf('stale', 'M9001=对'), /结论无效|盲解指纹/);
    const scopedStale = clone();
    fs.appendFileSync(path.join(path.dirname(indexAt(scopedStale)), 'M9001', '题干.html'), '<p>只让本卡过期。</p>\n', 'utf8');
    const beforeBlockedGroup = snapshot(scopedStale, true);
    const blockedGroup = mark(scopedStale, ['组卷', '--student', STUDENT, '--ids', 'M9001', '--no-repeat-days', '0']);
    A('全库门禁定位到失效卡时拒绝该卡组卷', blockedGroup.code !== 0 && /M9001.*盲解指纹未通过/.test(blockedGroup.err));
    A('失效卡组卷拒绝后库内文件字节不变', snapshot(scopedStale, true) === beforeBlockedGroup);
    const healthyGroup = mark(scopedStale, ['组卷', '--student', STUDENT, '--ids', 'M9002', '--no-repeat-days', '0']);
    const healthyLedger = readJson(path.join(scopedStale, '_组卷台账.json'));
    A('同一学生另一张指纹有效卡仍可正常组卷', healthyGroup.code === 0 && healthyLedger.batches.some(b => b.student === STUDENT && b.items.includes('M9002')),
      'exit=' + healthyGroup.code + ' ' + String(healthyGroup.err || '').slice(0, 100));
    const scopedLedgerProblem = clone();
    editSynthetic(scopedLedgerProblem, j => { j.items[0].blindStatus = '已修正'; });
    const mismatchGroup = mark(scopedLedgerProblem, ['组卷', '--student', STUDENT, '--ids', 'M9001', '--no-repeat-days', '0']);
    A('可定位的盲解台账不一致只拒绝对应卡', mismatchGroup.code !== 0 && /M9001.*台账/.test(mismatchGroup.err));
    const healthyBesideMismatch = mark(scopedLedgerProblem, ['组卷', '--student', STUDENT, '--ids', 'M9002', '--no-repeat-days', '0']);
    A('台账问题卡旁的另一张健康卡仍可组卷', healthyBesideMismatch.code === 0,
      'exit=' + healthyBesideMismatch.code + ' ' + String(healthyBesideMismatch.err || '').slice(0, 100));
    const noFingerprint = clone();
    editSynthetic(noFingerprint, j => { delete j.items[0].blindFingerprint; });
    refused(noFingerprint, '盲解结论缺指纹', argsOf('no-fingerprint', 'M9001=对'), /结论无效|盲解指纹/);
    const ambiguous = clone();
    const eng = readJson(indexAt(ambiguous, '英语')); eng.items.push({ ...eng.items[0], id: 'M9001' }); json(indexAt(ambiguous, '英语'), eng);
    refused(ambiguous, '同学生跨科重号不得猜身份', argsOf('ambiguous', 'M9001=对'), /身份歧义/);
    const duplicated = clone(); editSynthetic(duplicated, j => { j.items.push({ ...j.items[0] }); });
    refused(duplicated, '同科重复行不得双记', argsOf('duplicate-row', 'M9001=对'), /身份歧义/);
    const english = clone(), englishArgs = argsOf('english', 'E9001=半对'); englishArgs[englishArgs.indexOf('--subject') + 1] = '英语';
    const englishResult = JSON.parse(mustMark(english, [...englishArgs, '--json']).out);
    A('多索引库指定英语命中真实英语卡', englishResult.batch.subject === '英语' && englishResult.batch.items[0] === 'E9001');

    console.log('\n== 坏日志不降级为空历史 ==');
    const corruptions = [
      ['版本', j => { j.version = 2; }], ['events形状', j => { j.events = {}; }],
      ['事件版本', j => { j.events[0].version = 99; }], ['重复事件', j => { j.events.push(j.events[0]); }],
      ['非法日期', j => { j.events[0].date = '2099-02-30'; }],
      ['引用未知批次的撤销', j => { j.events.push({ version: 1, type: 'undo', paperId: 'C20990102-99', date: DATE, by: '', note: '', ts: '2099-01-02T00:00:00.000Z' }); }],
      ['items与结果不一致', j => { j.events[0].items = ['M9999']; }],
    ];
    for (const [label, corrupt] of corruptions) {
      const local = clone(), log = JSON.parse(rawFirst); corrupt(log); json(cramAt(local), log);
      refused(local, '坏账' + label, ['突击记录', '--json'], /突击练习/);
      refused(local, '坏账' + label + '不得追加', argsOf('new'), /突击练习/);
    }
    const invalidJson = clone(); fs.writeFileSync(cramAt(invalidJson), '{bad', 'utf8');
    refused(invalidJson, '无效JSON日志', ['突击记录', '--json'], /不是合法 JSON/);

    console.log('\n== 真并发：既不能重复落账，也不能丢失另一场记录 ==');
    const race = clone(), raceBusiness = snapshot(race);
    const same = await Promise.all([concurrent(race, [...argsOf('race-same'), '--json']), concurrent(race, [...argsOf('race-same'), '--json'])]);
    A('并发相同session两个进程均成功，恰好一次changed与一次idempotent', same.every(r => r.code === 0) &&
      same.filter(r => JSON.parse(r.out).changed).length === 1 && same.filter(r => JSON.parse(r.out).idempotent).length === 1, same.map(r => r.err).join(' '));
    const different = await Promise.all([concurrent(race, [...argsOf('race-a'), '--json']), concurrent(race, [...argsOf('race-b'), '--json'])]);
    const raceLog = readJson(cramAt(race));
    A('并发不同session都落账且批次各异，所有事件保留', different.every(r => r.code === 0) && raceLog.events.length === 3 &&
      new Set(raceLog.events.map(e => e.paperId)).size === 3, different.map(r => r.err).join(' '));
    A('并发写入仍不改变普通复习真源', snapshot(race) === raceBusiness);

    console.log('\n== 事务失败 / 回滚 ==');
    const safe = await import(pathToFileURL(path.join(TOOLS, '_安全写.mjs')).href);
    const savedEnv = Object.fromEntries(['CTB_TXN_DIR', 'CTB_LEGACY_TXN_BASE', 'LOCALAPPDATA', 'CTB_LOCK_TOKEN'].map(k => [k, process.env[k]]));
    const atomic = clone();
    Object.assign(process.env, envOf(atomic));
    const release = safe.acquireLibLock(atomic, { label: '突击合成回滚' });
    try {
      const before = snapshot(atomic, true), tx = safe.openTransaction(atomic, { label: '突击写后故障' });
      const p = C.planCramRecord(C.loadCramLog(atomic), { student: STUDENT, subject: SUBJECT, date: DATE, sessionId: 'rolled-back', results: { M9001: '错' } });
      tx.writeJson(C.cramLogPath(atomic), p.log);
      const rollback = tx.rollback();
      A('首次写入在未提交时回滚，新增日志被删除且全库源字节复原', rollback.failed.length === 0 && snapshot(atomic, true) === before);
      const retryPlan = C.planCramRecord(C.loadCramLog(atomic), { student: STUDENT, subject: SUBJECT, date: DATE, sessionId: 'committed', results: { M9001: '对' } });
      const committed = safe.openTransaction(atomic, { label: '突击合成提交' }); committed.writeJson(C.cramLogPath(atomic), retryPlan.log); committed.commit();
      const bytes = fs.readFileSync(cramAt(atomic)), revise = safe.openTransaction(atomic, { label: '撤销未提交' });
      revise.writeJson(C.cramLogPath(atomic), C.planCramUndo(C.loadCramLog(atomic), { paperId: retryPlan.paperId, date: DATE }).log);
      revise.rollback();
      A('已存在日志的撤销未提交时恢复原字节', fs.readFileSync(cramAt(atomic)).equals(bytes));
    } finally {
      release();
      for (const [k, value] of Object.entries(savedEnv)) { if (value === undefined) delete process.env[k]; else process.env[k] = value; }
    }
    A('专项全过程没有变异或改写共享后端源码', sourceFiles.every((p, i) => sha(p) === sourceHashes[i]));
  } catch (e) {
    A('专项未发生执行异常', false, e && e.stack || e);
  } finally {
    /* 仅删除本测试亲自 mkdtemp 创建且已解析确认的根。 */
    const exact = path.resolve(OWNED);
    if (path.dirname(exact) !== path.resolve(os.tmpdir()) || !path.basename(exact).startsWith('gn-cram-practice-')) throw new Error('拒绝清理非本测试拥有的根');
    fs.rmSync(exact, { recursive: true, force: true });
  }
  console.log('RESULT=' + (failed ? 'FAIL(' + failed + ')' : 'PASS') + ' 断言=' + (passed + failed));
  process.exitCode = failed ? 1 : 0;
})();
