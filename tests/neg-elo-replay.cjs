#!/usr/bin/env node
/* Elo 起点兼容、重录/更正/撤批、长历史、同步与事务恢复。只用合成临时库。 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');
const REPO = path.resolve(__dirname, '..');
process.env.CTB_TEST_LIB = path.join(REPO, 'fixtures', '库-形状');
const E = require('./_测试环境.cjs');
const TMP = E.allocTempDir('gn-tmp-'), TOOL = E.tool('_标记复习.mjs');
const STU = '估计合成甲', AID = 'M0001', BID = 'M0002';
const P1 = 'P20261206-01', P2 = 'P20261206-02', P3 = 'P20261206-03';
let total = 0, failed = 0;
function A(label, ok, detail = '') { total++; if (!ok) failed++; console.log((ok ? '[OK] ' : '[FAIL] ') + label + (detail ? ' → ' + detail : '')); }
function json(p, j) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(j, null, 2) + '\n'); }
const read = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function fixture(label, numbers = true) {
  const root = path.join(TMP, label), index = path.join(root, STU, '_索引.json'), ledger = path.join(root, '_组卷台账.json');
  const items = [AID, BID].map((id, i) => ({ id, difficulty: i ? '易' : '难', status: '在册', reviews: [], errorCount: 1,
    ...(numbers ? { elo: i ? 1480 : 1600 } : {}) }));
  json(index, { student: STU, subject: '数学', items, ...(numbers ? { ability: 1720 } : {}) });
  json(ledger, { batches: [] });
  return { root, index, ledger };
}
function batch(paperId, id, result) {
  return { paperId, date: '2026-12-06', student: STU, subject: '数学', items: [id], status: result ? '已批改' : '待批改', results: result ? { [id]: result } : {} };
}
function add(f, paperId, id, result) { const l = read(f.ledger); l.batches.push(batch(paperId, id, result)); json(f.ledger, l); }
function run(f, args, preload, entry = TOOL) {
  const env = { ...process.env, CTB_DATA: f.root, CTB_TEST_LIB: f.root,
    CTB_TXN_DIR: path.join(TMP, 'txn'), CTB_LEGACY_TXN_BASE: path.join(TMP, 'legacy'), LOCALAPPDATA: path.join(TMP, 'local'),
    CTB_PACKS: path.join(TMP, 'packs'), ELO_FAULT_INDEX: f.index };
  delete env.CTB_LOCK_TOKEN;
  const r = spawnSync(process.execPath, [...(preload ? ['--require', preload] : []), entry, ...args],
    { env, encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
  return { code: r.status, out: String(r.stdout || '') + String(r.stderr || r.error || '') };
}
function must(f, args, preload) { const r = run(f, args, preload); if (r.code !== 0) throw new Error('合成正常对照失败 exit=' + r.code + '\n' + r.out); return r; }
const gradeArgs = (p, id, result) => ['批改', '--paper', p, '--results', id + '=' + result, '--date', '2026-12-06'];
const grade = (f, p, id, result, extra = []) => must(f, [...gradeArgs(p, id, result), ...extra]);
const undo = (f, p) => must(f, ['撤批', '--paper', p]);
function estimates(f) { const j = read(f.index); return { ability: j.ability, cards: Object.fromEntries(j.items.map(c => [c.id, c.elo])) }; }
/* 独立公式参考：按显式事件序列计算，不读生产事件表或生产 helper 的输出当期望值。 */
function reference(ability, initial, events) {
  const cards = { ...initial };
  for (const [id, result] of events) {
    const expected = 1 / (1 + 10 ** ((cards[id] - ability) / 400));
    const delta = (result === '对' ? 1 : result === '半对' ? 0.5 : 0) - expected;
    cards[id] = Math.round(cards[id] - 16 * delta);
    ability = Math.round(ability + 24 * delta);
  }
  return { ability, cards };
}
const ref = events => reference(1720, { [AID]: 1600, [BID]: 1480 }, events);
function sync(f, papers, name = 'sync') { const file = path.join(f.root, name + '.json'); json(file, { papers }); return must(f, ['同步', '--file', file]); }
function bytes(f) { return [f.index, f.ledger].map(p => fs.readFileSync(p, 'utf8')); }
function sameBytes(f, before) { return [f.index, f.ledger].every((p, i) => fs.readFileSync(p, 'utf8') === before[i]); }
function replaceOnce(text, from, to) {
  if (text.split(from).length !== 2) throw new Error('旧行为变异锚点不唯一：' + from);
  return text.replace(from, to);
}
function mutant(label, mutate) {
  const dir = path.join(TMP, 'tools-' + label); E.copyToolDeps(['_标记复习.mjs'], dir);
  mutate(dir);
  return path.join(dir, '_标记复习.mjs');
}

/* 默认录题按学科使用不同前缀；同号形态只用于覆盖旧索引的身份兼容与歧义拒绝。 */
function subjectFixture(label, sameId = true) {
  const f = fixture(label), j = read(f.index), englishId = sameId ? AID : 'E0001';
  json(f.index, { student: STU, ability: 1720, subjects: {
    数学: { items: [j.items[0]] }, 英语: { items: [{ ...j.items[1], id: englishId }] },
  } });
  return { ...f, englishId };
}
function mixedSubjectFixture(label) {
  const f = fixture(label), j = read(f.index);
  json(f.index, { student: STU, ability: 1720, subjects: {
    数学: { items: [j.items[0]] }, 英语: { items: [{ ...j.items[1], id: 'E0001', difficulty: '易', elo: 1480 }] },
  } });
  return f;
}
const subjectBatch = (paperId, subject, id, result) => ({ ...batch(paperId, id, result), subject });
function subjectEstimates(f) {
  const j = read(f.index), cards = {};
  for (const [subject, group] of Object.entries(j.subjects)) for (const c of group.items) cards[subject + '|' + c.id] = c.elo;
  return { ability: j.ability, cards };
}
(async () => {
  const oldLegacy = mutant('legacy-filter', dir => {
    const file = path.join(dir, '_难度.mjs');
    const from = `    for (const id of (Array.isArray(b.items) ? b.items : [])) {
      const result = b.results && b.results[id];
      if (!RESULTS.includes(result)) continue;
      const row = resolveRow(rows, b, id);
      if (!row) continue;
      const e = { subject: row.subject, id: row.item.id, paperId: b.paperId, result };
      if (eventOk(e) && !legacy.has(eventKey(e))) legacy.set(eventKey(e), e);
    }`;
    const to = `    for (const { subject, item } of rows) {
      if (b.subject && b.subject !== subject) continue;
      const e = { subject, id: item.id, paperId: b.paperId, result: b.results && b.results[item.id] };
      if (eventOk(e) && !legacy.has(eventKey(e))) legacy.set(eventKey(e), e);
    }`;
    fs.writeFileSync(file, replaceOnce(fs.readFileSync(file, 'utf8'), from, to));
  });
  const oldUndo = mutant('undo-capture', dir => {
    const file = path.join(dir, '_标记复习.mjs');
    const block = `    /* 必须先用尚未改动的 reviews 建 Elo 基线；否则唯一的旧事件证据会在撤批循环中消失。 */
    const eloWarning = removeEloPaper(json, ledger, opt.paper);
    if (eloWarning) console.error('⚠ [Elo] ' + eloWarning);
`;
    let source = replaceOnce(fs.readFileSync(file, 'utf8'), block, '');
    source = replaceOnce(source, '    replayElo(json);\n    ledger.batches = ledger.batches.filter',
      block + '    replayElo(json);\n    ledger.batches = ledger.batches.filter');
    fs.writeFileSync(file, source);
  });


  for (const action of ['批改', '撤批']) {
    const ambiguous = subjectFixture('ambiguous-' + action);
    /* subject 是卷级标签，不能单独证明卡片来自哪科。 */
    json(ambiguous.ledger, { batches: [subjectBatch(P1, '数学', AID)] });
    const before = bytes(ambiguous);
    const r = run(ambiguous, action === '批改' ? gradeArgs(P1, AID, '对') : ['撤批', '--paper', P1]);
    A('跨学科同号无流水身份依据时' + action + '拒绝猜测，主账字节不变', r.code !== 0 && /歧义/.test(r.out) && sameBytes(ambiguous, before));
  }
  const uniqueSubject = subjectFixture('unique-subject', false);
  json(uniqueSubject.ledger, { batches: [subjectBatch(P1, '', 'E0001', '对')] }); grade(uniqueSubject, P1, 'E0001', '对');
  A('缺学科旧卷卡号唯一时从索引取得学科并识别旧贡献', read(uniqueSubject.index).eloState.events.length === 0 &&
    read(uniqueSubject.index).eloState.legacy[0].subject === '英语');

  const legacySubject = subjectFixture('legacy-subject');
  let sj = read(legacySubject.index); sj.subjects.数学.items[0].reviews = [{ paper: P1, date: '2026-12-06', result: '对' }]; json(legacySubject.index, sj);
  json(legacySubject.ledger, { batches: [subjectBatch(P1, '英语', AID, '对')] });
  grade(legacySubject, P1, AID, '对'); sj = read(legacySubject.index);
  A('同号旧事件仅凭该卷实际reviews归入数学，不依卷级subject猜英语', sj.eloState.legacy.length === 1 &&
    sj.eloState.legacy[0].subject === '数学' && sj.eloState.events.length === 0 && sj.subjects.英语.items[0].reviews.length === 0);
  const ambiguousLegacy = subjectFixture('ambiguous-legacy');
  json(ambiguousLegacy.ledger, { batches: [subjectBatch(P1, '', AID, '对'), subjectBatch(P2, '', BID)] });
  const beforeAmbiguousLegacy = bytes(ambiguousLegacy);
  let subjectResult = run(ambiguousLegacy, ['撤批', '--paper', P2]);
  A('缺学科旧台账的同号结果无reviews身份依据时拒绝撤批并保全主账', subjectResult.code !== 0 && /歧义/.test(subjectResult.out) && sameBytes(ambiguousLegacy, beforeAmbiguousLegacy));

  const reviewsOnly = fixture('reviews-only-legacy'); add(reviewsOnly, P1, AID);
  sj = read(reviewsOnly.index); sj.items[0].reviews = [{ paper: P1, date: '2026-12-06', result: '对' }]; json(reviewsOnly.index, sj);
  subjectResult = undo(reviewsOnly, P1);
  A('首次撤批在删reviews前识别旧贡献并如实告警', /历史 Elo 贡献无法精确剥离/.test(subjectResult.out) &&
    read(reviewsOnly.index).eloState.legacy.length === 1 && read(reviewsOnly.index).eloState.legacy[0].withdrawn === true && eq(estimates(reviewsOnly), ref([])));
  const oldReviewsOnly = fixture('old-reviews-only-legacy'); add(oldReviewsOnly, P1, AID);
  sj = read(oldReviewsOnly.index); sj.items[0].reviews = [{ paper: P1, date: '2026-12-06', result: '对' }]; json(oldReviewsOnly.index, sj);
  subjectResult = run(oldReviewsOnly, ['撤批', '--paper', P1], undefined, oldUndo);
  A('恢复旧捕获顺序的真实CLI负例：撤批成功但唯一旧事件证据丢失且无兼容告警', subjectResult.code === 0 &&
    read(oldReviewsOnly.index).eloState.legacy.length === 0 && !/历史 Elo 贡献无法精确剥离/.test(subjectResult.out));

  const mixed = mixedSubjectFixture('mixed-legacy');
  subjectResult = run(mixed, ['组卷', '--student', STU, '--subject', '数学', '--ids', AID + ',E0001', '--date', '2026-12-06', '--force']);
  A('真实组卷CLI支持调用方指定的跨学科混合题卷', subjectResult.code === 0 && read(mixed.ledger).batches[0].subject === '数学' &&
    eq(read(mixed.ledger).batches[0].items, [AID, 'E0001']), subjectResult.out.trim());
  let mixedLedger = read(mixed.ledger); mixedLedger.batches[0].status = '已批改';
  mixedLedger.batches[0].results = { [AID]: '对', E0001: '错' }; json(mixed.ledger, mixedLedger);
  const beforeMixedEstimates = subjectEstimates(mixed);
  const mixedGrade = ['批改', '--paper', P1, '--results', AID + '=对,E0001=错', '--date', '2026-12-06'];
  must(mixed, mixedGrade);
  sj = read(mixed.index);
  A('混合卷旧台账中不同学科的唯一卡号都识别为legacy，不把另一科旧结果二次计分', sj.eloState.legacy.length === 2 &&
    sj.eloState.events.length === 0 && eq(subjectEstimates(mixed), beforeMixedEstimates));
  const oldMixed = mixedSubjectFixture('old-mixed-legacy');
  json(oldMixed.ledger, mixedLedger);
  subjectResult = run(oldMixed, mixedGrade, undefined, oldLegacy); sj = read(oldMixed.index);
  A('恢复旧学科过滤的真实CLI负例：混科卷英语旧结果被当新事件再次计分', subjectResult.code === 0 &&
    sj.eloState.legacy.length === 1 && sj.eloState.events.length === 1 && sj.eloState.events[0].subject === '英语' &&
    !eq(subjectEstimates(oldMixed), beforeMixedEstimates));

  const mixedFuture = mixedSubjectFixture('mixed-future');
  sync(mixedFuture, [{ ...subjectBatch(P1, '数学', AID), items: [AID, 'E0001'], results: { [AID]: '对', E0001: '错' } }]);
  const mixedRef = events => reference(1720, { ['数学|' + AID]: 1600, '英语|E0001': 1480 }, events);
  A('混科同步新评分使用真实学科身份，双卡与共享能力符合独立公式', eq(subjectEstimates(mixedFuture), mixedRef([['数学|' + AID, '对'], ['英语|E0001', '错']])) &&
    read(mixedFuture.index).eloState.events.map(e => e.subject).join() === '数学,英语');
  grade(mixedFuture, P1, 'E0001', '半对');
  A('混科卷更正保留首次处理顺序且按独立公式重放', eq(subjectEstimates(mixedFuture), mixedRef([['数学|' + AID, '对'], ['英语|E0001', '半对']])));
  undo(mixedFuture, P1);
  A('混科未来卷撤销回到两科各卡起点，复习流水同时移除', eq(subjectEstimates(mixedFuture), mixedRef([])) &&
    Object.values(read(mixedFuture.index).subjects).every(group => group.items[0].reviews.length === 0));

  const badSync = subjectFixture('ambiguous-sync'), beforeBadSync = bytes(badSync), badSyncFile = path.join(badSync.root, 'sync.json');
  json(badSyncFile, { papers: [subjectBatch(P1, '', AID, '错')] });
  subjectResult = run(badSync, ['同步', '--file', badSyncFile]);
  A('同步合并后身份歧义拒绝，已写台账回滚且不追加旁路日志', subjectResult.code !== 0 && /歧义/.test(subjectResult.out) &&
    sameBytes(badSync, beforeBadSync) && !fs.existsSync(path.join(badSync.root, '_复习日志')));

  const f = fixture('replay'); add(f, P1, AID);
  grade(f, P1, AID, '对');
  A('非默认旧起点首次评分与独立公式一致', eq(estimates(f), ref([[AID, '对']])));
  const once = estimates(f), stateOnce = read(f.index).eloState;
  grade(f, P1, AID, '对', ['--by', '孩子', '--note', '仅更正判分者与备注']);
  A('同结果重录不重复计分，事件与序号逐字段不变', eq(estimates(f), once) && eq(read(f.index).eloState, stateOnce));
  grade(f, P1, AID, '错');
  A('更正同卷结果等于从原起点仅做一次最终评分', eq(estimates(f), ref([[AID, '错']])) && read(f.index).eloState.events.length === 1);
  add(f, P2, BID); grade(f, P2, BID, '对');
  add(f, P3, AID); grade(f, P3, AID, '半对');
  grade(f, P1, AID, '对');
  A('更正早期事件，后续其它卡一并前向重放', eq(estimates(f), ref([[AID, '对'], [BID, '对'], [AID, '半对']])) &&
    read(f.index).eloState.events.map(e => e.seq).join() === '1,2,3');
  undo(f, P1);
  A('撤早期卷等于只保留后续事件的独立重放', eq(estimates(f), ref([[BID, '对'], [AID, '半对']])) &&
    !read(f.index).eloState.events.some(e => e.paperId === P1));
  undo(f, P3); undo(f, P2);
  A('全部未来卷撤销后准确回到原数值且序号不复用', eq(estimates(f), ref([])) && read(f.index).eloState.nextSeq === 4);

  const missing = fixture('missing-fields', false); add(missing, P1, AID);
  grade(missing, P1, AID, '对');
  A('缺字段起点沿用人工难度先验', read(missing.index).ability === reference(1500, { [AID]: 1600 }, [[AID, '对']]).ability);
  undo(missing, P1);
  const restored = read(missing.index);
  A('撤销恢复字段原本不存在的语义', !Object.hasOwn(restored, 'ability') && restored.items.every(it => !Object.hasOwn(it, 'elo')));

  const legacy = fixture('legacy'); add(legacy, P1, AID, '对');
  let j = read(legacy.index); j.ability = 1799; j.items[0].elo = 1644;
  j.items[0].reviews = [{ paper: P1, date: '2026-12-06', result: '对' }]; json(legacy.index, j);
  grade(legacy, P1, AID, '对');
  A('旧评分重发不叠加到非默认基线', read(legacy.index).ability === 1799 && read(legacy.index).items[0].elo === 1644 && read(legacy.index).eloState.events.length === 0);
  const correction = grade(legacy, P1, AID, '错');
  A('旧评分更正主账但明确提示无法精确剥离旧贡献', /历史 Elo 贡献无法精确剥离/.test(correction.out) &&
    read(legacy.index).ability === 1799 && read(legacy.index).eloState.legacy[0].edited === true && read(legacy.index).items[0].reviews[0].result === '错');
  add(legacy, P2, BID); grade(legacy, P2, BID, '对'); const afterLegacyFuture = estimates(legacy);
  const removedLegacy = undo(legacy, P1);
  A('撤旧评分保留后续可重放结果并持久记录局限', /历史 Elo 贡献无法精确剥离/.test(removedLegacy.out) &&
    eq(estimates(legacy), afterLegacyFuture) && read(legacy.index).eloState.legacy[0].withdrawn === true);
  const clippedLegacy = fixture('clipped-legacy'); add(clippedLegacy, P1, AID, '错');
  grade(clippedLegacy, P1, AID, '错');
  A('旧reviews缺行时仍凭原台账识别旧贡献', read(clippedLegacy.index).eloState.events.length === 0 && eq(estimates(clippedLegacy), ref([])));

  const synced = fixture('sync'); add(synced, P1, AID);
  sync(synced, [batch(P1, AID, '对'), batch(P2, BID, '错')]);
  A('同步合并前捕获原台账，新旧待批改卷的首次结果均是未来事件', read(synced.index).eloState.events.length === 2 &&
    read(synced.index).eloState.legacy.length === 0 && eq(estimates(synced), ref([[BID, '错'], [AID, '对']])));
  /* 同步既有顺序为 added 后 merged，所以新建 P2 的首次评分早于增量 P1。 */
  sync(synced, [batch(P2, BID, '半对')], 'sync-correction');
  A('同步更正保留原事件序号并重放后续卡', eq(estimates(synced), ref([[BID, '半对'], [AID, '对']])) &&
    read(synced.index).eloState.events.map(e => e.seq).join() === '1,2');

  const long = fixture('long');
  const longEvents = Array.from({ length: 52 }, (_, i) => [AID, i % 2 ? '对' : '错']);
  sync(long, longEvents.map(([id, result], i) => batch('P20261206-' + String(i + 1).padStart(2, '0'), id, result)));
  j = read(long.index);
  A('reviews截到50条但Elo保留52个可重放事件', j.items[0].reviews.length === 50 && j.eloState.events.length === 52 &&
    !j.items[0].reviews.some(r => r.paper === P1) && eq(estimates(long), ref(longEvents)));
  undo(long, P1);
  A('reviews已裁的未来事件仍可撤，结果等于剩余51次评分', read(long.index).eloState.events.length === 51 && eq(estimates(long), ref(longEvents.slice(1))));

  const helper = await import(pathToFileURL(E.tool('_难度.mjs')).href);
  const multi = { student: STU, subjects: { 数学: { items: [{ id: 'X1', difficulty: '难' }] }, 英语: { items: [{ id: 'X1', difficulty: '易' }] } } };
  helper.recordEloResult(multi, { batches: [] }, { subject: '数学', id: 'X1', paperId: P1, result: '对' });
  helper.recordEloResult(multi, { batches: [] }, { subject: '英语', id: 'X1', paperId: P1, result: '错' }); helper.replayElo(multi);
  A('事件身份包含学科，相同卡号与批次不互相覆盖', multi.eloState.events.length === 2 && multi.eloState.events[0].subject !== multi.eloState.events[1].subject);
  const newCard = fixture('new-card'); add(newCard, P1, AID); grade(newCard, P1, AID, '对');
  j = read(newCard.index); j.items.push({ id: 'M0003', difficulty: '难', status: '在册', reviews: [], errorCount: 1 }); json(newCard.index, j);
  add(newCard, P2, 'M0003'); grade(newCard, P2, 'M0003', '错'); undo(newCard, P2);
  A('起点建立后新增卡可评分，撤后恢复自身缺字段起点', !Object.hasOwn(read(newCard.index).items[2], 'elo') && eq(estimates(newCard),
    { ability: ref([[AID, '对']]).ability, cards: { ...ref([[AID, '对']]).cards, M0003: undefined } }));

  const malformed = fixture('malformed'); add(malformed, P1, AID); grade(malformed, P1, AID, '对'); add(malformed, P2, BID);
  const validDoc = read(malformed.index);
  const corruptions = [s => { s.algorithm = 'unknown'; }, s => { s.events = {}; }, s => { s.events.push({ ...s.events[0] }); },
    s => { s.baseline.cards = []; }];
  for (let i = 0; i < corruptions.length; i++) {
    j = JSON.parse(JSON.stringify(validDoc)); corruptions[i](j.eloState); json(malformed.index, j); const before = bytes(malformed);
    const r = run(malformed, gradeArgs(P2, BID, '错'));
    A('损坏重放状态拒绝写入且不静默重建基线 #' + (i + 1), r.code !== 0 && /估计重放状态异常/.test(r.out) && sameBytes(malformed, before));
  }

  const fault = path.join(TMP, 'fault.cjs'), crash = path.join(TMP, 'crash.cjs');
  const hook = `const fs=require('fs'),path=require('path');const rename=fs.renameSync;let fired=false;fs.renameSync=function(from,to,...args){if(!fired&&path.resolve(String(to))===path.resolve(process.env.ELO_FAULT_INDEX)&&path.basename(String(from)).includes('.tmp-')){fired=true;BODY}return rename.call(fs,from,to,...args);};\n`;
  fs.writeFileSync(fault, hook.replace('BODY', "throw Object.assign(new Error('EIO: Elo transaction test'),{code:'EIO'});"));
  fs.writeFileSync(crash, hook.replace('BODY', 'rename.call(fs,from,to,...args);process.reallyExit(94);'));
  const failedTx = fixture('failed-tx'); add(failedTx, P1, AID); grade(failedTx, P1, AID, '对'); add(failedTx, P2, BID);
  const beforeFailure = bytes(failedTx), failResult = run(failedTx, gradeArgs(P2, BID, '错'), fault);
  A('索引写失败时台账/基线/事件/估值一起回滚', failResult.code !== 0 && /Elo transaction test/.test(failResult.out) && sameBytes(failedTx, beforeFailure));
  grade(failedTx, P2, BID, '错');
  A('失败后重试仅增加一次评分事件', read(failedTx.index).eloState.events.length === 2 && eq(estimates(failedTx), ref([[AID, '对'], [BID, '错']])));
  const crashedTx = fixture('crashed-tx'); add(crashedTx, P1, AID); grade(crashedTx, P1, AID, '对'); add(crashedTx, P2, BID);
  const beforeCrash = bytes(crashedTx), crashResult = run(crashedTx, gradeArgs(P2, BID, '错'), crash);
  A('故障对照确实在索引替换后直接中断进程', crashResult.code === 94 && read(crashedTx.index).eloState.events.length === 2);
  const recovered = must(crashedTx, ['状态']);
  A('下次取锁恢复整个未提交事务，Elo状态不遗留半次评分', /已回滚/.test(recovered.out) && sameBytes(crashedTx, beforeCrash));
  grade(crashedTx, P2, BID, '错');
  A('崩溃恢复后评分与完整独立重放一致', eq(estimates(crashedTx), ref([[AID, '对'], [BID, '错']])) && read(crashedTx.index).eloState.events.length === 2);
  console.log('\nRESULT=' + (failed ? 'FAIL' : 'PASS') + ' 断言=' + total + ' 失败=' + failed);
  process.exitCode = failed ? 1 : 0;
})().catch(e => { console.error(e.stack || e); process.exitCode = 1; });
