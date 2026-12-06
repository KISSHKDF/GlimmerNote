#!/usr/bin/env node
/* 学科级/学生级/库根索引真实撤卡；只凭持久留档恢复原卡及台账，不依赖轮转备份。 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const REPO = path.resolve(__dirname, '..');
process.env.CTB_TEST_LIB = path.join(REPO, 'fixtures', '库-形状');
const E = require('./_测试环境.cjs');
const tmp = E.allocTempDir('gn-tmp-');
const tools = path.join(tmp, 'tools');
E.copyToolDeps(['_撤卡.mjs'], tools);
const tool = path.join(tools, '_撤卡.mjs');
const source = fs.readFileSync(tool, 'utf8');
let total = 0, failed = 0;
const A = (label, ok, detail = '') => { total++; if (!ok) failed++; console.log((ok ? '[OK] ' : '[FAIL] ') + label + (detail ? ' → ' + detail : '')); };
const json = (p, j) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(j) + '\n'); };
const read = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const stable = obj => JSON.stringify(obj, (k, v) => v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map(key => [key, v[key]])) : v);
function cardBytes(dir) {
  const files = [];
  function walk(at) {
    for (const e of fs.readdirSync(at, { withFileTypes: true })) {
      const file = path.join(at, e.name);
      if (e.isDirectory()) walk(file);
      else if (!['_撤销记录.json', '_本批说明.md'].includes(e.name)) files.push([
        path.relative(dir, file), crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
      ]);
    }
  }
  walk(dir); return JSON.stringify(files.sort());
}
function withdraw(label, shape, patch = false, entry = tool) {
  const root = path.join(tmp, label), multi = shape === 'subjects';
  const index = path.join(root, ...(shape === 'root-items' ? [] : ['合成甲']), ...(shape === 'subject-items' ? ['数学'] : []), '_索引.json');
  const target = { id: 'M0001', dir: 'M0001-合成题', question: '撤掉的合成题', answer: '2',
    reviews: [{ at: '2026-12-01', pass: false }], answerSlots: ['2'], answerSlotsAt: [1],
    teacherConflict: { resolvedAt: '2026-12-01', resolvedAs: '红字参考', resolvedNote: '合成裁决' } };
  const items = [{ id: 'M0002', dir: 'M0002-合成题', question: '保留题甲' }, target,
    { id: 'M0003', dir: 'M0003-合成题', question: '保留题乙' }];
  json(index, multi ? { student: '合成甲', subjects: { 数学: { items }, 英语: { items: [{ id: 'E0001', dir: 'E0001-保留题' }] } } }
    : { student: '合成甲', subject: '数学', items });
  const originalIndex = read(index);
  const card = path.join(path.dirname(index), ...(multi ? ['数学'] : []), target.dir);
  if (!patch) {
    fs.mkdirSync(path.join(card, '证据'), { recursive: true });
    fs.writeFileSync(path.join(card, '错题记录.md'), '合成题卡原文\n');
    fs.writeFileSync(path.join(card, '证据', '原卷截图.png'), Buffer.from([137, 80, 78, 71, 0, 255, 128, 10]));
  }
  const originalBytes = patch ? '' : cardBytes(card);
  const buckets = [['_原卷台账.json', 'cards'], ['_配图台账.json', 'cards'], ['_盲解双路.json', 'lanes']];
  const originalLedgers = {};
  for (const [name, key] of buckets) {
    json(path.join(root, name), { note: '保留台账元数据', [key]: { '合成甲|M0001': { synthetic: true, source: name,
      box: [0.1, 0.2, 0.3, 0.4], lane1: { solver: '合成甲', fp: 'abc' }, lane2: { solver: '合成乙', fp: 'def' } },
    '合成甲|M0002': { keep: true } } });
    originalLedgers[name] = read(path.join(root, name));
  }
  const env = { ...process.env, CTB_DATA: root, CTB_TXN_DIR: path.join(tmp, 'txn'), CTB_LEGACY_TXN_BASE: path.join(tmp, 'legacy'), LOCALAPPDATA: path.join(tmp, 'local'), CTB_PACKS: path.join(tmp, 'packs') };
  delete env.CTB_LOCK_TOKEN;
  const r = spawnSync(process.execPath, [entry, '撤卡', '--card', '合成甲|M0001', '--reason', '合成测试', ...(patch ? ['--补做'] : [])], { env, encoding: 'utf8', timeout: 20000, windowsHide: true });
  const doc = read(index), remaining = multi ? doc.subjects.数学.items : doc.items;
  const archives = path.join(root, '_撤卡留档');
  const archive = fs.existsSync(archives) ? path.join(archives, fs.readdirSync(archives)[0]) : null;
  return { code: r.status, out: String(r.stdout || ''), err: String(r.stderr || r.error || ''), remaining, cardExists: fs.existsSync(card), archive,
    root, index, card, originalIndex, originalLedgers, originalBytes, buckets, target,
    ledgersOk: buckets.every(([name, key]) => { const b = read(path.join(root, name))[key]; return !b['合成甲|M0001'] && b['合成甲|M0002'].keep; }) };
}
function restore(r) {
  const record = read(path.join(r.archive, '_撤销记录.json'));
  const dest = path.resolve(r.root, record.cardPath), index = path.resolve(r.root, record.index.file);
  if (dest !== r.card || index !== r.index || fs.existsSync(dest)) throw new Error('恢复目标不匹配或已存在');
  // 明确校验绝对路径后，仅搬移本夹具的留档目录。
  if (path.dirname(r.archive) !== path.join(r.root, '_撤卡留档')) throw new Error('非本夹具留档');
  fs.renameSync(r.archive, dest);
  const doc = read(index), rows = record.index.shape === 'subjects' ? doc.subjects[record.index.subject].items : doc.items;
  if (rows.some(it => it.id === record.card.id)) throw new Error('恢复卡号已占用');
  rows.splice(record.index.position, 0, record.card); json(index, doc);
  for (const l of record.ledgers) {
    const file = path.join(r.root, l.file), ledger = read(file);
    if (Object.hasOwn(ledger[l.keyPath], l.key)) throw new Error('恢复台账键已占用');
    ledger[l.keyPath][l.key] = l.value; json(file, ledger);
  }
  return stable(read(index)) === stable(r.originalIndex) && cardBytes(dest) === r.originalBytes &&
    r.buckets.every(([name]) => stable(read(path.join(r.root, name))) === stable(r.originalLedgers[name]));
}
for (const shape of ['subject-items', 'subjects', 'student-items', 'root-items']) {
  const r = withdraw(shape, shape);
  const label = { 'subject-items': '学科级items', subjects: '学生级subjects', 'student-items': '学生级items', 'root-items': '库根items' }[shape];
  A(label + '真实撤卡移除目标，保留另两条', r.code === 0 && r.remaining.length === 2 && r.remaining.map(it => it.id).join(',') === 'M0002,M0003', r.out.trim() || r.err);
  A(label + '卡目录整份进入留档', !r.cardExists && r.archive && fs.readFileSync(path.join(r.archive, '错题记录.md'), 'utf8') === '合成题卡原文\n');
  A(label + '三份台账只清目标卡', r.ledgersOk);
  const record = r.archive && read(path.join(r.archive, '_撤销记录.json'));
  A(label + '留档保留原序号、全卡和三份台账原证据', record && record.index.position === 1 && stable(record.card) === stable(r.target)
    && record.ledgers.length === r.buckets.length && record.ledgers.every(l => stable(l.value) === stable(r.originalLedgers[l.file][l.keyPath][l.key])));
  A(label + '恢复指引引用实际索引与持久材料', r.archive && fs.readFileSync(path.join(r.archive, '_本批说明.md'), 'utf8').includes(record.index.file)
    && /index.position/.test(fs.readFileSync(path.join(r.archive, '_本批说明.md'), 'utf8')) && /ledgers/.test(fs.readFileSync(path.join(r.archive, '_本批说明.md'), 'utf8')));
  // 不读取 _备份-真源；恢复只消费撤卡目录内的 record 与卡资产。
  A(label + '仅凭留档真实恢复索引全对象、台账全对象与原卡字节', restore(r));
}
let r = withdraw('flat-patch', 'subject-items', true);
A('学科级items补做也会真正移除残留索引', r.code === 0 && r.remaining.length === 2 && !r.remaining.some(it => it.id === 'M0001') && r.ledgersOk && !r.archive);

const fixed = 'const bucket = j.subjects ? j.subjects[hit.subject] : j;';
const old = 'const bucket = j.subjects ? j.subjects[hit.subject] : { items: j.items };';
const mutant = path.join(tools, '_撤卡去修复.mjs');
const mutated = source.replace(fixed, old);
A('去修复接点存在且唯一', source.split(fixed).length - 1 === 1 && mutated !== source);
fs.writeFileSync(mutant, mutated);
r = withdraw('mutated-flat', 'subject-items', false, mutant);
A('去修复负例：声称完成但索引仍有三条，业务判据必红', r.code === 0 && /索引移除：数学 3 → 2/.test(r.out) && r.remaining.length === 3 && r.remaining.some(x => x.id === 'M0001'));
A('去修复负例确实搬了目录并清台账，复刻断链现场', !r.cardExists && r.ledgersOk && !!r.archive);

const findAnchor = 'const idxFiles = indexFiles(ROOT, [], MAX_DEPTH_2);';
const shallowSource = source.replace(findAnchor, "const idxFiles = fs.readdirSync(ROOT).map(s => path.join(ROOT, s, '_索引.json')).filter(p => fs.existsSync(p));");
A('发现范围去修复接点存在且唯一', source.split(findAnchor).length === 2 && shallowSource !== source);
const shallow = path.join(tools, '_撤卡浅扫描.mjs'); fs.writeFileSync(shallow, shallowSource);
r = withdraw('mutated-shallow', 'subject-items', false, shallow);
A('浅扫描负例在真实学科级索引找不到卡且不改变业务', r.code === 2 && /找不到卡/.test(r.err) && r.cardExists && !r.archive
  && stable(read(r.index)) === stable(r.originalIndex) && r.buckets.every(([name]) => stable(read(path.join(r.root, name))) === stable(r.originalLedgers[name])));

const recordAnchor = '  card: JSON.parse(JSON.stringify(hit.item)),\n';
const incompleteSource = source.replace(recordAnchor, '');
A('恢复材料去修复接点存在且唯一', source.split(recordAnchor).length === 2 && incompleteSource !== source);
const incomplete = path.join(tools, '_撤卡缺原条目.mjs'); fs.writeFileSync(incomplete, incompleteSource);
r = withdraw('mutated-record', 'subjects', false, incomplete);
let restored = true;
try { restored = restore(r); } catch { restored = false; }
A('缺原条目负例撤卡成功但无法仅凭留档恢复原库', r.code === 0 && r.ledgersOk && !restored);
console.log('\nRESULT=' + (failed ? 'FAIL' : 'PASS') + ' 断言=' + total + ' 失败=' + failed);
process.exitCode = failed ? 1 : 0;
