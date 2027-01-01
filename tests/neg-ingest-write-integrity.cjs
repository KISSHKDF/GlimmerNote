#!/usr/bin/env node
/**
 * 录题写完整性：0 卡预演/原图绑定、锁内任务幂等、JSON/文本失败语义。
 * 改卡覆盖同号消歧、锁内重验、配图台账保全和回滚失败。全部 CLI 在 TEMP 合成库运行，故障只注入隔离子进程。
 * 不引入 _测试环境.cjs，避免它的启动清扫及库根回退接触本项之外的数据。
 * 阴性自证：把隔离引擎的 0 卡分支还原为旧的直接写任务，--dry 必须破坏同一零写断言。
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '..');
const TOOLS = path.join(REPO, 'src', 'tools');
const ENTRY = '_录题入库.mjs';
const STUDENT = '学生甲', SUBJECT = '数学';
const TID = 't-20261205-200000-aaaaaa';
const IMAGE_REL = STUDENT + '/' + SUBJECT + '/原卷/2026-12-05-学生甲-数学/page.png';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jq1sAAAAASUVORK5CYII=', 'base64');
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
const IMAGE_SHA = hash(PNG);
const sources = new Map(fs.readdirSync(TOOLS).filter(n => n.endsWith('.mjs'))
  .map(n => [n, fs.readFileSync(path.join(TOOLS, n), 'utf8')]));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-ingest-integrity-' + process.pid + '-'));
let total = 0, failures = 0;
function A(name, ok, detail = '') {
  total++;
  if (!ok) failures++;
  console.log((ok ? '[OK]   ' : '[FAIL] ') + name + (detail ? ' → ' + String(detail).slice(-600) : ''));
}
function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return file;
}
const writeJson = (file, obj) => write(file, JSON.stringify(obj, null, 1) + '\n');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
function replaceOnce(text, needle, replacement) {
  const at = text.indexOf(needle);
  if (at < 0 || text.indexOf(needle, at + needle.length) >= 0) throw new Error('隔离变异锚点缺失或不唯一：' + needle);
  return text.slice(0, at) + replacement + text.slice(at + needle.length);
}
function engine(tag, mutate = s => s) {
  const dir = path.join(scratch, tag, 'tools');
  for (const [name, body] of sources) write(path.join(dir, name), name === ENTRY ? mutate(body) : body);
  const entry = path.join(dir, ENTRY);
  const checked = spawnSync(process.execPath, ['--check', entry], { encoding: 'utf8', timeout: 10000 });
  A(tag + ' 隔离引擎语法有效', checked.status === 0 && !checked.error, checked.stderr || checked.error);
  if (checked.status !== 0 || checked.error) throw new Error('隔离引擎语法错误');
  return entry;
}
function fixture(tag, options = {}) {
  const base = path.join(scratch, tag), lib = path.join(base, 'fixtures', '库-形状');
  const taskId = options.taskId || TID;
  const index = path.join(lib, STUDENT, '_索引.json');
  writeJson(index, { schema: 'glimmernote.index/v1', student: STUDENT, grade: '七年级',
    subjects: { [SUBJECT]: { items: [] } }, updatedAt: '2026-12-01' });
  write(path.join(lib, IMAGE_REL), PNG);
  write(path.join(lib, '_原图', IMAGE_SHA.slice(0, 2), IMAGE_SHA + '.png'), PNG);
  const task = {
    schema: 'glimmernote.ingest-task/v1', taskId, createdAt: '2026-12-05T20:00:00+08:00',
    recipe: { id: 'ingest-auto', version: '1.0.0', fingerprint: 'fixture' }, cards: [],
    image: { sha256: IMAGE_SHA, rel: IMAGE_REL }, student: STUDENT, subject: SUBJECT,
    taskText: '合成回归任务，不含用户资料', confirmedAt: '2026-12-05T20:01:00+08:00', confirmedBy: 'agent',
  };
  if (options.missingImage) task.image.rel = IMAGE_REL.replace('page.png', 'missing.png');
  if (options.badSha) task.image.sha256 = '0'.repeat(64);
  if (options.noSha) task.image.sha256 = null;
  const taskFile = writeJson(path.join(lib, '_录题', taskId + '.json'), task);
  // 故意使用旧 mtime：即使文件系统时钟精度较粗，也能看出一次真实重写。
  fs.utimesSync(taskFile, new Date('2001-01-01T00:00:00Z'), new Date('2001-01-01T00:00:00Z'));
  const card = {
    subject: SUBJECT, title: '合成加法题', source: '合成卷第1题', sourceDate: '2026-12-05',
    questionText: '计算 1 + 1。', studentAnswer: '3', answer: '2',
    answerSource: '独立判卷', answerSourceNote: '按加法定义验算', teacherAnswer: '',
    causeCode: 'L1', causeNote: '合成计算错误', kpoints: ['加法'], difficulty: '中',
    hasFigure: false, confidence: 'high', sourceImageSha256: IMAGE_SHA, notes: '',
  };
  const payload = { envelope: { schema: 'glimmernote.ingest-result/v1', taskId, imageSha256: task.image.sha256 },
    result: { pageSummary: { totalQuestions: 1, markedWrong: options.nonempty ? 1 : 0, unmarked: options.nonempty ? 0 : 1 },
      cards: options.nonempty ? [card] : [], skipped: options.nonempty ? [] : [{ what: '第1题', reason: '独立验算全对，无红笔' }] } };
  const input = writeJson(path.join(base, 'result.json'), payload);
  for (const dir of ['temp', 'local', 'appdata', 'state', 'legacy', 'proc']) fs.mkdirSync(path.join(base, dir), { recursive: true });
  return { base, lib, index, taskFile, taskId, input, payload };
}
function run(entry, f, options = {}) {
  const args = options.fix ? [entry, '改卡', 'M0001', '--file', f.input, '--data', f.lib, ...options.fix]
    : [entry, '入库', f.taskId, '--file', f.input, '--student', options.student || STUDENT,
      '--subject', options.subject || SUBJECT, '--data', f.lib];
  if (options.preload) args.unshift('--require', options.preload);
  if (options.dry) args.push('--dry');
  if (options.json !== false) args.push('--json');
  const env = { ...process.env, NODE_OPTIONS: '', CTB_DATA: f.lib, CTB_TEST_LIB: f.lib,
    CTB_TXN_DIR: path.join(f.base, 'state'), CTB_LEGACY_TXN_BASE: path.join(f.base, 'legacy'), CTB_LOCK_TOKEN: '',
    LOCALAPPDATA: path.join(f.base, 'local'), APPDATA: path.join(f.base, 'appdata'),
    GLIMMERNOTE_PROC: path.join(f.base, 'proc'), GLIMMERNOTE_PROD: '',
    TEMP: path.join(f.base, 'temp'), TMP: path.join(f.base, 'temp'), TMPDIR: path.join(f.base, 'temp'),
    CTB_TEST_PRELOCK_HOOK: options.hook || '',
    PATH: path.dirname(process.execPath) + path.delimiter + (process.env.PATH || ''),
  };
  const r = spawnSync(process.execPath, args, { cwd: f.base, env, encoding: 'utf8', maxBuffer: 16e6, timeout: 45000 });
  const out = String(r.stdout || ''), err = String(r.stderr || '');
  const records = out.split(/\r?\n/).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
  return { code: r.status, error: r.error, out, err, text: out + err,
    json: records.findLast(j => j && j.taskId === f.taskId) };
}
function tree(root) {
  const out = [];
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = path.join(dir, ent.name), rel = path.relative(root, abs);
      if (ent.isDirectory()) { out.push({ dir: rel }); walk(abs); }
      else { const st = fs.statSync(abs); out.push({ file: rel, sha: hash(fs.readFileSync(abs)), bytes: st.size, mtime: st.mtimeMs }); }
    }
  }
  walk(root);
  return JSON.stringify(out);
}
const stamp = file => JSON.stringify({ sha: hash(fs.readFileSync(file)), mtime: fs.statSync(file).mtimeMs });
const items = f => readJson(f.index).subjects[SUBJECT].items;
const noDependencyFailure = r => !/ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|Cannot find (?:module|package)/.test(r.text);

const exact = ['--student', STUDENT, '--subject', SUBJECT];
function fixFixture(tag, { single = false, secondStudent = false, secondSubject = false } = {}) {
  const f = fixture('fix-' + tag);
  const item = { id: 'M0001', dir: 'M0001-合成', question: '旧题', answer: '1', reviewCount: 3 };
  const cardDir = (student, subject) => path.join(f.lib, student, subject, item.dir);
  const seedCard = (student, subject) => {
    const dir = cardDir(student, subject);
    write(path.join(dir, '题干.html'), '旧题\n');
    write(path.join(dir, '错题记录.md'), '旧记录\n');
  };
  const idx = readJson(f.index);
  idx.subjects[SUBJECT].items.push(item);
  seedCard(STUDENT, SUBJECT);
  if (secondSubject) {
    idx.subjects = { 英语: { items: [item] }, ...idx.subjects };
    seedCard(STUDENT, '英语');
  }
  if (secondStudent) {
    writeJson(path.join(f.lib, '学生乙', '_索引.json'), { ...idx, student: '学生乙' });
    seedCard('学生乙', SUBJECT);
  }
  if (single) {
    // 原学生索引留空，卡只存在于学科级索引，目录直接位于该索引旁。
    f.index = path.join(f.lib, STUDENT, SUBJECT, '_索引.json');
    writeJson(f.index, { student: STUDENT, subject: SUBJECT, items: [item] });
  } else writeJson(f.index, idx);
  writeJson(f.input, { cards: [{ questionText: '改后题', answer: '2', hasFigure: false }] });
  return { ...f, stem: path.join(cardDir(STUDENT, SUBJECT), '题干.html'), fig: path.join(f.lib, '_配图台账.json') };
}

try {
  const normal = engine('normal');
  console.log('合成数据与进程状态均隔离在：' + scratch);

  const bom = fixFixture('bom', { secondStudent: true });
  const other = { need: true, kind: 'svg', note: '保留异生同号' };
  write(bom.fig, '\uFEFF' + JSON.stringify({ note: '合成台账', cards: { '学生乙|M0001': other } }));
  const otherBefore = tree(path.join(bom.lib, '学生乙'));
  const fixed = run(normal, bom, { fix: exact }), doc = readJson(bom.fig);
  A('显式学生与学科只改目标卡，保留同号学生、复习状态和带 BOM 台账的其它条目', fixed.code === 0 && items(bom)[0].answer === '2'
    && items(bom)[0].reviewCount === 3 && tree(path.join(bom.lib, '学生乙')) === otherBefore && doc.note === '合成台账'
    && JSON.stringify(doc.cards['学生乙|M0001']) === JSON.stringify(other) && doc.cards['学生甲|M0001']?.kind === 'none', fixed.text);
  const single = fixFixture('single', { single: true });
  const singleResult = run(normal, single, { fix: exact });
  A('单学科索引按真实目录改卡，缺台账时正常新建', singleResult.code === 0 && readJson(single.index).items[0].answer === '2'
    && fs.readFileSync(single.stem, 'utf8').includes('改后题') && !!readJson(single.fig).cards['学生甲|M0001'], singleResult.text);

  const concurrent = fixFixture('concurrent');
  const ledgerHook = write(path.join(concurrent.base, 'ledger.cjs'), [
    "const fs = require('node:fs');",
    'fs.writeFileSync(' + JSON.stringify(concurrent.fig) + ', JSON.stringify({ cards: { "学生甲|M0002": { note: "锁前登记" } } }));',
  ].join('\n'));
  const unique = run(normal, concurrent, { fix: [], hook: ledgerHook });
  const saved = readJson(concurrent.fig);
  A('无筛选时全库唯一的卡可改，锁前并发登记的另一卡原样保留', unique.code === 0 && items(concurrent)[0].answer === '2'
    && saved.cards['学生甲|M0002']?.note === '锁前登记' && saved.cards['学生甲|M0001']?.kind === 'none', unique.text);

  for (const [tag, raw] of [['json', '{'], ['missing', '{"note":"保留"}'], ['array', '{"cards":[]}'], ['null', '{"cards":null}'], ['root-null', 'null']]) {
    const f = fixFixture('bad-' + tag);
    write(f.fig, raw);
    const before = tree(f.lib), r = run(normal, f, { fix: exact });
    A('配图台账异常 ' + tag + ' 在写卡前拒绝，整个库字节与 mtime 不变', r.code === 1 && /_配图台账\.json/.test(r.err)
      && /安全读/.test(r.err) && tree(f.lib) === before, r.text);
  }
  for (const [tag, options, fix, claim] of [
    ['跨学生同号', { secondStudent: true }, ['--subject', SUBJECT]],
    ['跨科同号', { secondSubject: true }, ['--student', STUDENT]],
    ['跨科同号共用配图键', { secondSubject: true }, exact],
    ['多科索引学科不符', {}, ['--student', STUDENT, '--subject', '英语']],
    ['单科索引学科不符', { single: true }, ['--student', STUDENT, '--subject', '英语']],
    ['回传学科冲突', {}, exact, { subject: '英语' }],
    ['回传学生冲突', {}, exact, { student: '学生乙' }],
    ['回传卡号冲突', {}, exact, { id: 'M0088' }],
  ]) {
    const f = fixFixture(tag, options);
    if (claim) writeJson(f.input, { cards: [{ questionText: '改后题', answer: '2', ...claim }] });
    const before = tree(f.lib), r = run(normal, f, { fix });
    A(tag + ' 拒写且不创建台账或备份', r.code === 2 && /歧义|重复|找不到卡|不匹配/.test(r.err) && tree(f.lib) === before, r.text);
  }
  for (const [tag, mutation] of [
    ['学生变更', 'j.student = "学生乙";'],
    ['学科变更', 'j.subjects = { 英语: j.subjects.数学 };'],
    ['目录变更', 'j.subjects.数学.items[0].dir = "M0001-变更";'],
    ['新增同号', 'j.subjects.数学.items.push({ ...j.subjects.数学.items[0] });'],
    ['新增索引', 'const p = path.join(process.env.CTB_DATA, "学生乙"); fs.mkdirSync(p); fs.writeFileSync(path.join(p, "_索引.json"), JSON.stringify({ ...j, student: "学生乙" }));'],
  ]) {
    const f = fixFixture(tag), before = stamp(f.stem);
    const hook = write(path.join(f.base, 'race.cjs'), [
      "const fs = require('node:fs'), path = require('node:path');",
      'const file = ' + JSON.stringify(f.index) + '; const j = JSON.parse(fs.readFileSync(file, "utf8"));',
      mutation, 'j.witness = true; fs.writeFileSync(file, JSON.stringify(j));',
    ].join('\n'));
    const r = run(normal, f, { fix: [], hook });
    A('锁前' + tag + '，重查身份和唯一性后拒写', r.code === 1 && /取锁后/.test(r.err) && readJson(f.index).witness
      && stamp(f.stem) === before && !fs.existsSync(f.fig), r.text);
  }
  for (const dry of [true, false]) {
    const f = fixFixture(dry ? 'dry-failure' : 'commit-failure');
    // 仅令该合成进程恢复题干时失败，实际执行事务的部分回滚并留下待恢复日志。
    const preload = write(path.join(f.base, 'fault.cjs'), [
      "const fs = require('node:fs'), path = require('node:path');",
      'const copy = fs.copyFileSync, unlink = fs.unlinkSync;',
      'fs.copyFileSync = (from, to, ...args) => { if (path.basename(to).startsWith("题干.html.restore-")) throw new Error("FIX_RESTORE_FAILED"); return copy(from, to, ...args); };',
      dry ? '' : 'fs.unlinkSync = file => { if (path.basename(file) === "journal.json") throw new Error("FIX_COMMIT_FAILED"); return unlink(file); };',
    ].join('\n'));
    const r = run(normal, f, { fix: exact, dry, preload });
    const journal = fs.readdirSync(path.join(f.base, 'state'), { recursive: true }).some(p => path.basename(p) === 'journal.json');
    A((dry ? '--dry 演练' : '提交失败') + '部分回滚返回失败，不报已整体回滚且保留日志', r.code === 1 && journal && /FIX_RESTORE_FAILED/.test(r.err)
      && /回滚未完成/.test(r.err) && !/已整体回滚|改卡完成/.test(r.text) && items(f)[0].answer === '1' && fs.readFileSync(f.stem, 'utf8').includes('改后题'), r.text);
  }

  for (const [tag, bad] of [['漏卡字段', undefined], ['错误卡类型', {}], ['空卡对象', [null]]]) {
    const f = fixture(tag); f.payload.result.cards = bad; writeJson(f.input, f.payload);
    const before = tree(f.lib), r = run(normal, f);
    A(tag + ' 不得误记为整页全对或崩溃', r.code === 1 && /cards/.test(r.err) && tree(f.lib) === before, r.text);
  }
  for (const [tag, patch] of [['显式清空检索', { lookup: null }], ['仅改来源', { answerSource: '官方答案' }],
    ['检索词含归属', { lookup: { outcome: '无命中', queries: [STUDENT + '求和问题'] } }]]) {
    const f = fixFixture(tag); const idx = readJson(f.index);
    Object.assign(idx.subjects[SUBJECT].items[0], { answerSource: '独立判卷', lookup: { queries: [], outcome: '未联网' } });
    writeJson(f.index, idx); writeJson(f.input, { cards: [{ questionText: '改后题', answer: '2', ...patch }] });
    const before = tree(f.lib), r = run(normal, f, { fix: [] });
    A(tag + ' 改卡按实际学生和合并后来源校验，不破坏旧记录', r.code === 1 && /lookup/.test(r.err) && tree(f.lib) === before, r.text);
  }
  const dry = fixture('zero-dry'), dryBefore = tree(dry.lib), taskBefore = stamp(dry.taskFile);
  const dryResult = run(normal, dry, { dry: true });
  A('0 卡 --dry 成功且明确返回 dry', dryResult.code === 0 && dryResult.json?.dry === true, dryResult.text);
  A('0 卡 --dry 任务 sha/mtime 原样', stamp(dry.taskFile) === taskBefore);
  A('0 卡 --dry 整个合成库零新增、零改写', tree(dry.lib) === dryBefore);
  A('0 卡 --dry 没有写入已处理标记', !readJson(dry.taskFile).landedZeroAt && !readJson(dry.taskFile).landedDigest);

  for (const [tag, options] of [['missing-image', { missingImage: true }], ['wrong-sha', { badSha: true }], ['missing-sha', { noSha: true }]]) {
    const f = fixture(tag, options), before = tree(f.lib);
    const r = run(normal, f);
    A(tag + ' 明确拒绝原图绑定且 exit 3', r.code === 3 && /原图不存在或 sha/.test(r.text) && noDependencyFailure(r), r.text);
    A(tag + ' 拒绝后 task 及整个库字节/mtime 不变', tree(f.lib) === before);
  }
  for (const [tag, options, reason] of [['wrong-student', { student: '学生乙' }, '学生与任务不匹配'],
    ['wrong-subject', { subject: '英语' }, '学科与任务不匹配']]) {
    const f = fixture(tag), before = tree(f.lib), r = run(normal, f, options);
    A(tag + ' 拒绝跨学生/学科登记且不改 task', r.code === 3 && r.text.includes(reason) && tree(f.lib) === before, r.text);
  }

  const zero = fixture('zero-normal'), z1 = run(normal, zero), registered = readJson(zero.taskFile);
  A('普通 0 卡成功登记', z1.code === 0 && z1.json?.zeroPage === true && !!registered.landedZeroAt && /^[0-9a-f]{64}$/.test(registered.landedDigest), z1.text);
  const zeroBefore = tree(zero.lib), z2 = run(normal, zero);
  A('普通 0 卡重试幂等，不重写 task 的 sha/mtime', z2.code === 0 && z2.json?.idempotent === true && tree(zero.lib) === zeroBefore, z2.text);

  const revoked = fixture('zero-revoked');
  const revokeHook = write(path.join(revoked.base, 'revoke.cjs'), [
    "const fs = require('node:fs'), path = require('node:path');",
    'const f = path.join(process.env.CTB_DATA, "_录题", ' + JSON.stringify(revoked.taskId + '.json') + ');',
    'const task = JSON.parse(fs.readFileSync(f, "utf8")); delete task.confirmedAt;',
    'fs.writeFileSync(f, JSON.stringify(task));',
  ].join('\n'));
  const revokedResult = run(normal, revoked, { hook: revokeHook });
  A('0 卡锁内重读确认状态，锁前撤销确认后拒绝登记', revokedResult.code === 1 && /确认已失效/.test(revokedResult.text)
    && !readJson(revoked.taskFile).confirmedAt && !readJson(revoked.taskFile).landedZeroAt, revokedResult.text);

  // 正常 N 卡首先真跑成功，证明工具依赖和原图双家已就位，不能用缺依赖冒充门禁失败。
  const seed = fixture('nonempty-control', { nonempty: true }), seedResult = run(normal, seed);
  const seedTask = readJson(seed.taskFile);
  A('非空正常对照 CLI 成功且全部实际门禁通过', seedResult.code === 0 && seedResult.json?.ok === true
    && seedResult.json.landed === true && seedResult.json.gates.length > 0 && seedResult.json.gates.every(g => g.ok)
    && noDependencyFailure(seedResult), seedResult.text);
  A('正常对照写出一张真实卡与任务摘要', items(seed).length === 1 && /^[0-9a-f]{64}$/.test(seedTask.landedDigest)
    && seedTask.landedCardIds?.length === 1 && fs.existsSync(path.join(seed.lib, STUDENT, SUBJECT, items(seed)[0]?.dir || '', '错题记录.md')));
  if (!seedTask.landedDigest || !seedTask.landedCardIds?.length) throw new Error('正常对照未完成，不能继续制造并发/故障场景');

  const race = fixture('same-task-race', { nonempty: true, taskId: 't-20261205-200001-bbbbbb' });
  fs.copyFileSync(seed.index, race.index);
  const seededDir = items(seed)[0].dir;
  fs.cpSync(path.join(seed.lib, STUDENT, SUBJECT, seededDir), path.join(race.lib, STUDENT, SUBJECT, seededDir), { recursive: true });
  const raceIndexBefore = stamp(race.index);
  const raceHook = write(path.join(race.base, 'complete-task.cjs'), [
    "const fs = require('node:fs'), path = require('node:path');",
    'const f = path.join(process.env.CTB_DATA, "_录题", ' + JSON.stringify(race.taskId + '.json') + ');',
    'const task = JSON.parse(fs.readFileSync(f, "utf8"));',
    'Object.assign(task, ' + JSON.stringify({ landedAt: '2026-12-05', landedDigest: seedTask.landedDigest,
      landedCardIds: seedTask.landedCardIds, concurrentWitness: 'completed-before-lock' }) + ');',
    'fs.writeFileSync(f, JSON.stringify(task));',
  ].join('\n'));
  const raced = run(normal, race, { hook: raceHook });
  A('另一调用在锁前完成同任务，锁内重读后幂等返回', raced.code === 0 && raced.json?.idempotent === true
    && JSON.stringify(raced.json.cards) === JSON.stringify(seedTask.landedCardIds), raced.text);
  A('锁前完成信息被保留且索引未重写、没有追加第二张卡', readJson(race.taskFile).concurrentWitness === 'completed-before-lock'
    && stamp(race.index) === raceIndexBefore && items(race).length === 1
    && fs.readdirSync(path.join(race.lib, STUDENT, SUBJECT)).filter(n => /^M\d{4}-/.test(n)).length === 1);

  const faultMarker = 'INGEST_INTEGRITY_GATE_FAILURE';
  const failing = engine('gate-failure', src => {
    const anchor = '  const runGate = (label, script, args) => {\n';
    return replaceOnce(src, anchor, anchor +
      "    if (script === '_配图门禁.mjs') { const injected = {label, ok:false, code:23, out:'" + faultMarker + "'}; gates.push(injected); return injected; }\n");
  });
  const jf = fixture('gate-json', { nonempty: true }), tf = fixture('gate-text', { nonempty: true });
  const jr = run(failing, jf), tr = run(failing, tf, { json: false });
  A('同一配图门禁故障：JSON/文本均 exit 1', jr.code === 1 && tr.code === 1 && noDependencyFailure(jr) && noDependencyFailure(tr), 'json=' + jr.code + ' text=' + tr.code + '\n' + tr.text);
  A('JSON 返回 ok:false、landed:true 及精确门禁退出码', jr.json?.ok === false && jr.json.landed === true
    && jr.json.gates.some(g => g.label === '配图门禁' && g.ok === false && g.code === 23), jr.out);
  A('文本故障来自指定注入点，明确说明卡已入库', tr.text.includes(faultMarker) && /卡已入库/.test(tr.text) && /退出码 23/.test(tr.text), tr.text);
  A('两种失败回执均对应真实已落盘的一张卡', items(jf).length === 1 && items(tf).length === 1
    && !!readJson(jf.taskFile).landedDigest && !!readJson(tf.taskFile).landedDigest);

  const oldDry = engine('old-zero-dry', src => {
    const digest = src.indexOf('    const digest0 = sha256(');
    const start = src.indexOf('    const root = ROOT();', digest);
    const end = src.indexOf("    if (JSON_OUT) { process.stdout.write(JSON.stringify({ ...zeroResult, hint:", start);
    if (digest < 0 || start < digest || end < start) throw new Error('0 卡旧行为变异锚点缺失');
    return src.slice(0, start) + [
      '    if (task.landedDigest === digest0) return 0;',
      '    task.landedZeroAt = today(); task.landedDigest = digest0;',
      '    writeJsonAtomic(taskFile(taskId), task, { indent: 1 });',
      '',
    ].join('\n') + src.slice(end);
  });
  const old = fixture('zero-dry-mutant'), oldBefore = tree(old.lib), oldTaskBefore = stamp(old.taskFile);
  const oldResult = run(oldDry, old, { dry: true });
  A('阴性自证：旧行为在同一 --dry 场景真执行成功，非依赖失败', oldResult.code === 0 && noDependencyFailure(oldResult), oldResult.text);
  A('阴性自证：同一零写判据检出旧行为污染 task', tree(old.lib) !== oldBefore && stamp(old.taskFile) !== oldTaskBefore
    && !!readJson(old.taskFile).landedZeroAt && !!readJson(old.taskFile).landedDigest);
} catch (e) {
  A('用例装置可执行', false, e.stack || e);
} finally {
  // 仅删除本进程刚创建且绝对路径经校验的目录，不触及并行测试的夹具。
  const target = path.resolve(scratch), temp = path.resolve(os.tmpdir());
  if (path.dirname(target) !== temp || !path.basename(target).startsWith('gn-ingest-integrity-' + process.pid + '-')) {
    A('临时夹具清理范围校验', false, target);
  } else {
    try { fs.rmSync(target, { recursive: true, force: true }); }
    catch (e) { A('清理本次临时夹具', false, e.message); }
  }
}
console.log('RESULT=' + (failures ? 'FAIL' : 'PASS') + ' 断言=' + total + (failures ? ' 失败=' + failures : ''));
process.exitCode = failures ? 1 : 0;
