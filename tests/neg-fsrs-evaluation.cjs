#!/usr/bin/env node
/** 合成库专项；变异只在 data: 模块内存中运行，不改共享源码，不读取真实用户数据。 */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { pathToFileURL } = require('url');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CORE = path.join(ROOT, 'src', 'tools', '_FSRS影子评估.mjs');
const CLI = path.join(ROOT, 'src', 'tools', '影子评估.mjs');
let passed = 0, failed = 0;
function A(name, ok, detail) {
  if (ok) { passed++; console.log('[OK]   ' + name); }
  else { failed++; console.log('[FAIL] ' + name + (detail ? ' → ' + detail : '')); }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const close = (a, b) => Math.abs(a - b) < 1e-12;
const throws = fn => { try { fn(); return false; } catch { return true; } };
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'glimmer-fsrs-eval-'));
process.env.CTB_TXN_DIR = path.join(temp, 'write-state');
const TODAY = '2026-12-11';
const review = (date, result, paper, extra = {}) => ({ date, result, paper, ...extra });
const history = () => [review('2026-11-01', '错', 'P1'), review('2026-11-08', '对', 'P2'), review('2026-11-20', '半对', 'P3'), review('2026-12-01', '错', 'P4')];
let serial = 0;
function fixture(reviews = history(), index = null) {
  const root = path.join(temp, 'library-' + ++serial);
  fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, '_索引.json');
  const json = index || { student: '合成学生', subject: '数学', items: [{ id: 'S0001', nextDue: '2026-12-31', reviews }] };
  fs.writeFileSync(file, JSON.stringify(json, null, 2) + '\n', 'utf8');
  return { root, file, json, out: path.join(root, '_复习日志', 'fsrs-shadow.json') };
}
function save(fix) { fs.writeFileSync(fix.file, JSON.stringify(fix.json, null, 2) + '\n', 'utf8'); }
function snap(root) {
  const list = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else list.push([path.relative(root, file), fs.readFileSync(file).toString('base64')]);
    }
  }
  walk(root);
  return list.sort(([a], [b]) => a.localeCompare(b));
}
async function mutated(before, after) {
  const source = fs.readFileSync(CORE, 'utf8');
  const count = source.split(before).length - 1;
  if (count !== 1) throw new Error('变异锚点必须唯一，实际=' + count);
  const candidate = source.replace(before, after).replace(/from '(\.\/[^']+)'/g,
    (_, specifier) => "from '" + pathToFileURL(path.resolve(path.dirname(CORE), specifier)).href + "'");
  return import('data:text/javascript;base64,' + Buffer.from(candidate).toString('base64'));
}

(async () => {
  const F = await import(pathToFileURL(CORE).href);
  const evaluate = (fix, extra = {}) => F.refreshFsrsShadow(fix.root, { today: TODAY, ...extra });
  {
    const fix = fixture(), before = snap(fix.root);
    const doc = evaluate(fix);
    A('默认只读不创建目录或改任何库字节', same(before, snap(fix.root)));
    A('返回FSRS-6版本、默认参数与生成日', doc.algorithmVersion === 'FSRS-6-default-v1' && doc.eventVersion === 'index-reviews-v1' && doc.parameters.length === 21 && doc.generatedOn === TODAY);
    A('半对明确映射Hard=pass', same(doc.gradeMapping['半对'], { grade: 2, pass: true }) && doc.observations[2].outcome === 1);
    A('首条初始化，其后独立日都参与成对比较', doc.summary.reviewCount === 4 && doc.summary.firstReviewExcludedCount === 1 && doc.summary.evaluatedCount === 3 && doc.metrics.fsrs.n === doc.metrics.priorLaplacePassRate.n && doc.metrics.fsrs.n === 3);
    A('频率基线只用本卡此前独立日：1/3、1/2、3/5', close(doc.observations[1].priorLaplacePassProbability, 1 / 3) && close(doc.observations[2].priorLaplacePassProbability, 1 / 2) && close(doc.observations[3].priorLaplacePassProbability, 3 / 5));
    A('来源指纹/相对来源与范围声明齐全', /^sha256:[a-f0-9]{64}$/.test(doc.sourceFingerprint) && doc.observations.every(x => x.sourceIndex === '_索引.json') && doc.source.scope === 'current-retained-index-reviews' && /not-production-ladder-probability/.test(doc.policy.baseline));
    A('同输入文档完全确定', same(doc, evaluate(fix)));
    const selected = doc.observations.filter(x => x.evaluated);
    const expectedBrier = selected.reduce((sum, row) => sum + (row.fsrsProbability - row.outcome) ** 2, 0) / selected.length;
    const expectedLog = selected.reduce((sum, row) => sum - Math.log(row.outcome ? row.fsrsProbability : 1 - row.fsrsProbability), 0) / selected.length;
    A('Brier与二元logLoss可由观测独立复算', close(doc.metrics.fsrs.brier, expectedBrier) && close(doc.metrics.fsrs.logLoss, expectedLog));
    const oldIndex = fs.readFileSync(fix.file);
    const written = evaluate(fix, { write: true });
    A('--write收据可读且内容等于返回document', same(JSON.parse(fs.readFileSync(fix.out, 'utf8')), written));
    A('持久评估从不改索引或nextDue', oldIndex.equals(fs.readFileSync(fix.file)) && fix.json.items[0].nextDue === '2026-12-31');
    A('可再生影子收据不留备份或临时文件', fs.readdirSync(path.dirname(fix.out)).join(',') === 'fsrs-shadow.json');
  }
  {
    const a = fixture(), b = fixture();
    b.json.items[0].reviews[2].result = '错'; save(b);
    const da = evaluate(a), db = evaluate(b);
    // 首次答错后的稳定性为默认w0=0.212；第二次相隔7天。独立写出遗忘曲线作为oracle，
    // 只比较「改标签前后是否相等」不够：含当次/未来结果的错误实现会把两边R都变成1。
    const expectedSecond = (1 + (0.9 ** (-1 / 0.1542) - 1) * 7 / 0.212) ** -0.1542;
    A('第二条预测符合只用首条状态的独立遗忘曲线', close(da.observations[1].fsrsProbability, expectedSecond));
    A('改当次结果不会改变当次前向预测（防标签泄漏）', close(da.observations[2].fsrsProbability, db.observations[2].fsrsProbability) && close(da.observations[2].priorLaplacePassProbability, db.observations[2].priorLaplacePassProbability));
    A('当次结果会影响之后的预测（训练正常发生）', !close(da.observations[3].fsrsProbability, db.observations[3].fsrsProbability));
    b.json.items[0].reviews.push(review('2026-12-05', '对', 'P5')); save(b);
    const dc = evaluate(b);
    A('追加未来记录不改变更早预测', dc.observations.slice(0, 3).every((row, i) => close(row.fsrsProbability || 0, db.observations[i].fsrsProbability || 0)));
    const leakyCurrent = await mutated('fsrsStateOf(history, review.date)', 'fsrsStateOf(history.concat([review]), review.date)');
    const ma = leakyCurrent.refreshFsrsShadow(a.root, { today: TODAY });
    A('阴性自证：先更新再预测的内存变异违反独立遗忘曲线', !close(ma.observations[1].fsrsProbability, expectedSecond));
    const leakyFuture = await mutated('fsrsStateOf(history, review.date)', 'fsrsStateOf(card.reviews, review.date)');
    const fa = leakyFuture.refreshFsrsShadow(a.root, { today: TODAY });
    A('阴性自证：整段未来历史泄漏违反独立遗忘曲线', !close(fa.observations[1].fsrsProbability, expectedSecond));
    const shuffled = evaluate(fixture(history().reverse()));
    A('乱序真源按日期重放，批次身份与预测保持一致', shuffled.observations.every((row, i) => row.observationId === da.observations[i].observationId && close(row.fsrsProbability || 0, da.observations[i].fsrsProbability || 0)));
  }
  {
    const fix = fixture([review('2026-11-01', '错', 'P1'), review('2026-11-01', '对', 'P2'), review('2026-11-08', '半对', 'P3')]);
    const doc = evaluate(fix);
    A('同日重复保留观察但不形成独立样本', doc.observations.length === 3 && doc.summary.sameDayExcludedCount === 1 && doc.summary.evaluatedCount === 1 && doc.observations[1].excludedReason === 'same-day');
    A('同日结果不抬高独立日频率基线', close(doc.observations[2].priorLaplacePassProbability, 1 / 3) && doc.observations[2].priorIndependentDayCount === 1);
    const noRepeat = fixture([review('2026-11-01', '错', 'P1'), review('2026-11-08', '半对', 'P3')]);
    A('同日记录仍更新FSRS短期状态', !close(doc.observations[2].fsrsProbability, evaluate(noRepeat).observations[1].fsrsProbability));
    const counted = await mutated("sameDay ? 'same-day' : null", "sameDay ? null : null");
    A('阴性自证：把同日记录纳入指标会破坏独立样本数', counted.refreshFsrsShadow(fix.root, { today: TODAY }).metrics.fsrs.n !== 1);
  }
  {
    const normal = fixture([review('2026-11-01', '错', 'P1'), review('2026-11-08', '对', 'P2')]);
    const cram = fixture([review('2026-11-01', '错', 'P1'), review('2026-11-04', '对', 'C1', { type: 'cram' }), review('2026-11-05', '半对', 'C2', { cram: true }), review('2026-11-06', '对', 'C3', { mode: 'cram' }), review('2026-11-07', '错', 'C4', { reschedule: false }), review('2026-11-08', '对', 'P2')]);
    const dn = evaluate(normal), dc = evaluate(cram);
    A('四种显式突击/不重排标记都不纳入长期评估', dc.summary.cramExcludedCount === 4 && dc.summary.evaluatedCount === 1);
    A('突击既不训练FSRS，也不训练频率基线', close(dn.observations[1].fsrsProbability, dc.observations[5].fsrsProbability) && close(dn.observations[1].priorLaplacePassProbability, dc.observations[5].priorLaplacePassProbability));
    A('所有突击仍留有排除身份', dc.observations.filter(x => x.excludedReason === 'cram').every(x => x.observationId && x.fsrsProbability === null));
  }
  {
    const fix = fixture();
    const before = evaluate(fix, { write: true });
    const unchangedId = before.observations[2].observationId;
    fix.json.items[0].reviews[2].result = '错'; save(fix);
    const changed = evaluate(fix, { write: true });
    A('改判保持观测身份但重算标签、指标与源指纹', changed.observations[2].observationId === unchangedId && changed.observations[2].outcome === 0 && changed.sourceFingerprint !== before.sourceFingerprint && !same(changed.metrics, before.metrics));
    fix.json.items[0].reviews.splice(1, 1); save(fix);
    const undone = evaluate(fix, { write: true });
    A('撤批从当前真源去除旧观测且保留其余批次身份', !undone.observations.some(x => x.paperId === 'P2') && undone.observations[1].observationId === unchangedId && undone.summary.reviewCount === 3);
    const clean = fixture(fix.json.items[0].reviews);
    A('旧收据完全不参与重算：撤批后等于干净重放', same(undone, evaluate(clean)));
  }
  {
    const poisons = [
      ['未知判分', rows => { rows[1].result = '可能对'; }],
      ['不存在日期', rows => { rows[1].date = '2026-02-30'; }],
      ['格式毒日期', rows => { rows[1].date = ' 2026-11-08'; }],
      ['未来日期', rows => { rows[1].date = '2027-01-01'; }],
      ['缺日期', rows => { delete rows[1].date; }],
      ['null记录', rows => { rows[1] = null; }],
      ['重复批次', rows => { rows[1].paper = 'P1'; }],
      ['未知事件类型', rows => { rows[1].type = 'undo'; }],
      ['伪布尔cram', rows => { rows[1].cram = 'true'; }],
    ];
    for (const [name, poison] of poisons) {
      const fix = fixture(); evaluate(fix, { write: true });
      const old = fs.readFileSync(fix.out);
      poison(fix.json.items[0].reviews); save(fix);
      const indexBytes = fs.readFileSync(fix.file);
      A(name + '拒绝且保留旧收据及索引字节', throws(() => evaluate(fix, { write: true })) && old.equals(fs.readFileSync(fix.out)) && indexBytes.equals(fs.readFileSync(fix.file)));
    }
    const malformed = fixture(); evaluate(malformed, { write: true });
    const old = fs.readFileSync(malformed.out);
    malformed.json.items[0].reviews = { value: history() }; save(malformed);
    A('reviews包装对象不能伪装空历史并覆盖收据', throws(() => evaluate(malformed, { write: true })) && old.equals(fs.readFileSync(malformed.out)));
    const badFirst = fixture([review('2026-02-30', '对', 'P1')]);
    A('首次遇坏源连日志目录也不创建', throws(() => evaluate(badFirst, { write: true })) && !fs.existsSync(path.dirname(badFirst.out)));
    const valid = fixture(); evaluate(valid, { write: true });
    const previous = fs.readFileSync(valid.out);
    A('生成日非法不替换旧字节', throws(() => evaluate(valid, { today: '2026-13-11', write: true })) && previous.equals(fs.readFileSync(valid.out)));
    const rename = fs.renameSync;
    let denied = false;
    fs.renameSync = (from, to) => {
      if (path.resolve(to) === path.resolve(valid.out)) {
        const error = new Error('synthetic atomic rename failure'); error.code = 'EIO'; throw error;
      }
      return rename(from, to);
    };
    try { denied = throws(() => evaluate(valid, { write: true })); }
    finally { fs.renameSync = rename; }
    A('原子替换故障保持旧收据并清理临时文件', denied && previous.equals(fs.readFileSync(valid.out)) && fs.readdirSync(path.dirname(valid.out)).join(',') === 'fsrs-shadow.json');
  }
  {
    const blank = fixture([], { items: [] });
    const doc = evaluate(blank);
    A('无观测时指标是null而非零分', doc.metrics.fsrs.n === 0 && doc.metrics.fsrs.brier === null && doc.metrics.fsrs.logLoss === null && doc.summary.cardCount === 0);
    const multi = fixture([], { student: '合成学生', subjects: { 数学: { items: [{ id: 'S0001', reviews: history() }] }, 英语: { items: [{ id: 'S0001', reviews: history() }] } } });
    const dm = evaluate(multi);
    A('多学科同卡号独立重放，不跨卡泄漏基线', dm.summary.cardCount === 2 && dm.summary.evaluatedCount === 6 && close(dm.observations[1].priorLaplacePassProbability, dm.observations[5].priorLaplacePassProbability));
    A('跨学科观测身份不冲突', new Set(dm.observations.map(x => x.observationId)).size === 8);
    const depthRoot = path.join(blank.root, '一级', '二级', '三级'); fs.mkdirSync(depthRoot, { recursive: true });
    fs.writeFileSync(path.join(depthRoot, '_索引.json'), '{bad-json', 'utf8');
    const skipRoot = path.join(blank.root, '假期试卷'); fs.mkdirSync(skipRoot); fs.writeFileSync(path.join(skipRoot, '_索引.json'), '{bad-json', 'utf8');
    A('发现深度与生成器一致且跳过原卷目录', evaluate(blank).summary.indexCount === 1);
    const duplicate = fixture([], { items: [{ id: 'S0001' }, { id: 'S0001' }] });
    A('重复卡身份响亮拒绝', throws(() => evaluate(duplicate)));
  }
  {
    const fix = fixture(), before = snap(fix.root);
    const run = args => spawnSync(process.execPath, [CLI, '--data', fix.root, '--today', TODAY, '--json', ...args], { encoding: 'utf8', timeout: 20000, env: { ...process.env, CTB_TXN_DIR: path.join(temp, 'cli-write-state') } });
    const readOnly = run([]);
    let output = null; try { output = JSON.parse(readOnly.stdout); } catch { }
    A('真实CLI默认摘要只读、没有卡级隐私observations', readOnly.status === 0 && output && output.written === false && !ownProp(output, 'observations') && same(before, snap(fix.root)), readOnly.stderr);
    const write = run(['--write']);
    A('真实CLI --write 持久收据并报告成功', write.status === 0 && fs.existsSync(fix.out) && JSON.parse(write.stdout).written === true, write.stderr);
    const previous = fs.readFileSync(fix.out);
    const typo = run(['--wirte']);
    A('CLI拼错参数失败且不改旧收据', typo.status !== 0 && /未知参数/.test(typo.stderr) && previous.equals(fs.readFileSync(fix.out)));
    const missing = spawnSync(process.execPath, [CLI, '--data', '--write'], { encoding: 'utf8', timeout: 20000 });
    A('CLI缺值不会吞掉--write后继续执行', missing.status !== 0 && /缺值/.test(missing.stderr));
    const source = fs.readFileSync(CORE, 'utf8');
    A('导入core不读argv、不解析库根、不取时钟或锁', !/process\.argv|libraryRoot\(|new Date\(\)|acquireLibLock\(/.test(source));
    A('core和CLI不带网络调用', !/\bfetch\s*\(|from ['"](?:https?|net|tls)['"]/.test(source + fs.readFileSync(CLI, 'utf8')));
  }
  console.log('\nRESULT=' + (failed ? 'FAIL(' + failed + ')' : 'PASS') + ' 断言=' + (passed + failed));
  process.exitCode = failed ? 1 : 0;
})().catch(error => { console.error(error && error.stack || error); process.exitCode = 1; }).finally(() => {
  // 临时目录由本测试创建；先核对其绝对路径与约定前缀，再递归清理。
  const resolved = path.resolve(temp);
  if (path.dirname(resolved) === path.resolve(os.tmpdir()) && path.basename(resolved).startsWith('glimmer-fsrs-eval-')) fs.rmSync(resolved, { recursive: true, force: true });
});
function ownProp(value, key) { return Object.prototype.hasOwnProperty.call(value, key); }
