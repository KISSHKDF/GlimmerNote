#!/usr/bin/env node
/**
 * 阴性对照：撤销试卷（2026-10-24 用户要求）
 *
 * 用户原话：「应该设置一个用户任何时候、任何阶段都可以撤销某张试卷的权限，
 *   当撤销了某张试卷，该试卷上的题目应该恢复成未组卷状态」。
 *
 * 界面入口（台账「↩ 撤销试卷」→ H.mark('撤批')）的护栏在 neg-paper-count-and-ledger-filter.mjs ⑨。
 * 本文件守**工具侧**两件事（真跑 _标记复习.mjs，从零合成临时库，不读取/复制外部库）：
 *   ① 撤批＝**整卷退回**：批次行移除 + 该卷判分记录全部回滚，复习态逐字段回到组卷前
 *      ——「恢复未组卷」不是一句文案，是可验证的文件状态（未批改/已批改两种阶段都验）；
 *   ② 撤批删行后批次号**不复用**：ledger.paperSeq 水印记住"当天用到几号"（行删了号不还），
 *      被撤的号绝不能再被新卷领走。BUG-06 当年靠"取最大号+1"挡住低号被删的情形，
 *      但撤销成为正式功能后，被删的恰恰常是**当天最大号**——只有水印能保证只增不复用。
 *      ②的必要性用"掏掉水印的变异源码"自证（改前必红，见 ④）。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
/* 先钉死空临时库再加载环境底座，父进程指定的库也不参与取样。 */
const OWNED = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-testlib-' + process.pid + '-'));
process.env.CTB_TEST_LIB = OWNED;
process.env.CTB_DATA = OWNED;
const E = require('./_测试环境.cjs');
E.registerTempDir(OWNED);
E.assertWritableLib('撤销试卷合成回归');

let pass = 0, fail = 0;
const A = (label, ok, extra = '') => {
  if (ok) { pass++; console.log('  [OK]  ' + label + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  [FAIL] ' + label + (extra ? '  → ' + extra : '')); }
};
const num = v => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : 0; };
const paperIdOf = s => { const m = /P\d{8}-\d{2}/.exec(String(s || '')); return m ? m[0] : ''; };
const noOf = pid => { const m = /-(\d{2})$/.exec(String(pid || '')); return m ? Number(m[1]) : 0; };

const TOOL = path.join(__dirname, '..', 'src', 'tools', '_标记复习.mjs');
const TOOL_SRC = fs.readFileSync(TOOL, 'utf8');

/* 六张同学生同学科合成卡，供两组互不重叠的三题卷使用。 */
const seed = { student: '合成学生', subject: '数学', items: Array.from({ length: 6 }, (_, i) => 'M' + (9001 + i)) };

/* 实验日期与合成历史记录隔开：当天从 01 起算，仍走真实防重复门禁。 */
const F = '2099-01-01';
const SEQ = 'P' + F.replace(/-/g, '');
const wmOf = t => { const led = ledgerAt(t); return num((led.paperSeq || {})[SEQ]); };

/* ---------- 合成库工具 ---------- */
const tmps = [];
const run = (t, args) => E.runToolSync('_标记复习.mjs', args, { data: t });
function mustTool(t, tool, args) {
  const r = E.runToolSync(tool, args, { data: t });
  if (r.code !== 0) throw new Error(tool + ' ' + args[0] + ' exit=' + r.code + '\n' + r.out + r.err);
  return r;
}
function mkTmp() {
  const t = path.join(OWNED, 'lib-' + (tmps.length + 1));
  tmps.push(t);
  const base = path.join(t, '九年级-' + seed.student, seed.subject);
  fs.mkdirSync(base, { recursive: true });
  const json = (p, o) => fs.writeFileSync(p, JSON.stringify(o, null, 2) + '\n', 'utf8');
  const items = seed.items.map((id, i) => {
    const question = '计算 ' + (i + 1) + ' + 1。';
    const dir = path.join(base, id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '题干.html'), '<div class="stem"><p>' + question + '</p></div>\n', 'utf8');
    return { id, dir: id, question, answer: String(i + 2), status: '在册', errorCount: 1, reviews: [], blindStatus: '未盲解' };
  });
  const idxPath = path.join(base, '_索引.json');
  json(idxPath, { student: seed.student, grade: '九年级', subject: seed.subject, items });
  json(path.join(t, '_组卷台账.json'), { batches: [], paperSeq: {} });
  json(path.join(t, '_待确认.json'), { items: [] });
  json(path.join(t, '_配图台账.json'), { cards: Object.fromEntries(seed.items.map(id => [seed.student + '|' + id, { need: false, kind: 'none' }])) });
  /* 测试登记合成算式的一致结论；指纹、双路合成态、答案来源均由真实工具写入。 */
  for (const lane of ['1', '2']) mustTool(t, '_盲解复核.mjs', ['批量', '--student', seed.student,
    '--lane', lane, '--results', seed.items.map(id => id + '=一致').join(','), '--solver', '合成回归路' + lane]);
  const blind = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
  const lanes = JSON.parse(fs.readFileSync(path.join(t, '_盲解双路.json'), 'utf8')).lanes;
  A('合成库 ' + tmps.length + '：6 卡双路真指纹与答案来源均由工具生成', blind.items.length === 6 && blind.items.every(it => {
    const rec = lanes[seed.student + '|' + it.id];
    return it.blindStatus === '已通过' && !!it.blindFingerprint && /^独立判卷/.test(it.answerSource || '') &&
      rec.lane1.fp === it.blindFingerprint && rec.lane2.fp === it.blindFingerprint;
  }));
  /* 先真实组卷、批改一次，让撤批必须保全非空历史，逐条等式不能靠空数组过关。 */
  const before = mustTool(t, '_标记复习.mjs', ['组卷', '--student', seed.student, '--subject', seed.subject,
    '--ids', seed.items.join(','), '--date', '2098-12-01']);
  const historyId = paperIdOf(before.out);
  mustTool(t, '_标记复习.mjs', ['批改', '--paper', historyId, '--date', '2098-12-01',
    '--results', seed.items.map((id, i) => id + '=' + ['错', '对', '半对'][i % 3]).join(',')]);
  const prior = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
  A('合成库 ' + tmps.length + '：6 卡均有真实批改的非空历史，且未掌握', prior.items.every(it =>
    it.reviews.length === 1 && it.reviews[0].paper === historyId && it.reviewStatus !== '已掌握'));
  return t;
}
const ledgerAt = t => JSON.parse(fs.readFileSync(path.join(t, '_组卷台账.json'), 'utf8'));
function idxAbsOf(t, student) {
  for (const rel of E.findIndexes(t)) {
    const p = path.join(t, rel);
    try { if (JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')).student === student) return p; } catch { }
  }
  return null;
}
function itemsOf(j) {
  const out = [];
  if (Array.isArray(j.items)) for (const it of j.items) out.push(it);
  if (j.subjects) for (const v of Object.values(j.subjects)) for (const it of (v.items || [])) out.push(it);
  return out;
}
const idxAt = t => JSON.parse(fs.readFileSync(idxAbsOf(t, CUR.student), 'utf8').replace(/^\uFEFF/, ''));
const cardAt = (idx, id) => itemsOf(idx).find(x => x.id === id) || null;

/* 组卷前后必须逐字段相等的复习态（=new reviews/errorCount + 三个由 reviews 派生的字段 + nextDue） */
const DERIVED = ['reviews', 'errorCount', 'nextDue', 'reviewStatus', 'passStreak', 'lastReviewedAt', 'masteredAt'];
const snapCard = (idx, id) => { const it = cardAt(idx, id); if (!it) return null; const o = {}; for (const f of DERIVED) o[f] = it[f] === undefined ? null : it[f]; return o; };
const snapEq = (a, b) => !!a && !!b && DERIVED.every(f => JSON.stringify(a[f]) === JSON.stringify(b[f]));
const snapDiff = (a, b) => DERIVED.filter(f => JSON.stringify((a || {})[f]) !== JSON.stringify((b || {})[f])).join(',');
const eqj = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/* 运行时仍核对可用卡数与派生状态：两组三题需 ≥6 张，不能用在途或已掌握的卡。 */
let CUR = null;
/** 某个学生里"当前挂在待批改批次上"的卡号集合（按台账，不是按索引的派生字段）。 */
function pendingIdsOf(root, student) {
  const ledPath = path.join(root, '_组卷台账.json');
  const out = new Set();
  try {
    const led = JSON.parse(fs.readFileSync(ledPath, 'utf8').replace(/^\uFEFF/, ''));
    for (const b of (led.batches || [])) {
      if (b.status !== '待批改') continue;
      for (const id of (b.items || [])) out.add(student + '|' + id);
    }
  } catch { }
  return out;
}
/** 这张卡能不能当"撤批后逐字段回退"的实验对象？ */
function usableAsProbe(it, student, pending) {
  if (!it || !it.id) return false;
  if (pending.has(student + '|' + it.id)) return false;              /* 真挂在待批改批次里 */
  if (it.reviewStatus === '复习中·待批改') return false;              /* 索引里是陈旧/在途的派生值 */
  if (it.reviewStatus === '已掌握') return false;
  if (num(it.errorCount) < 1) return false;
  return true;
}
function pickStudent(root) {
  const counts = {};
  for (const rel of E.findIndexes(root)) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8').replace(/^\uFEFF/, ''));
      const pending = pendingIdsOf(root, j.student);
      for (const it of itemsOf(j)) {
        if (!(seed.items || []).includes(it.id)) continue;
        if (!usableAsProbe(it, j.student, pending)) continue;
        counts[j.student] = (counts[j.student] || 0) + 1;
      }
    } catch { }
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return best ? { student: best[0], n: best[1] } : null;
}
const idsOfStudent = (t, student, n) => {
  const j = JSON.parse(fs.readFileSync(idxAbsOf(t, student), 'utf8').replace(/^\uFEFF/, ''));
  const pending = pendingIdsOf(t, student);
  return itemsOf(j).filter(it => (seed.items || []).includes(it.id) &&
    usableAsProbe(it, student, pending)).slice(0, n).map(it => it.id);
};

let IDS = null, ID_PRE = null, tmp1 = null;

console.log('═══ ① 前置：素材与环境 ═══');
{
  tmp1 = mkTmp();
  CUR = pickStudent(tmp1);
  A('前置：合成学生有 ≥6 张可试验卡（非已掌握、errorCount≥1，可分成两组三题）',
    !!CUR && CUR.n >= 6, CUR ? CUR.student + '：' + CUR.n + ' 张候选' : '无候选');
  if (!CUR || CUR.n < 6) { console.log('✖ 合成素材不足，后续断言无意义'); process.exit(1); }
  IDS = idsOfStudent(tmp1, CUR.student, 3);
  A('前置：实验卡运行时选定（不写死卡号）', IDS.length === 3, IDS.join(','));
}

console.log('\n═══ ② 撤批 = 整卷退回（已批改的卷撤销 → 判分流水/错误次数回滚，逐字段回组卷前）═══');
let P1 = '';
{
  ID_PRE = {}; { const idx = idxAt(tmp1); for (const id of IDS) ID_PRE[id] = snapCard(idx, id); }

  const r1 = run(tmp1, ['组卷', '--student', CUR.student, '--subject', seed.subject, '--ids', IDS.join(','), '--date', F]);
  P1 = paperIdOf(r1.out);
  A('远期空日期组卷成功，当天首批拿 -01', r1.code === 0 && P1 === SEQ + '-01',
    'exit=' + r1.code + ' ' + P1 + ' ' + String(r1.err || '').split('\n')[0].slice(0, 90));
  A('台账新批次的 items 与传入 ids 逐题同序（印刷顺序不变量）',
    eqj((ledgerAt(tmp1).batches.find(b => b.paperId === P1) || {}).items, IDS));
  A('组卷生效（前置锚点）：3 题进入「复习中·待批改」',
    (() => { const idx = idxAt(tmp1); return IDS.every(id => (snapCard(idx, id) || {}).reviewStatus === '复习中·待批改'); })());

  const r2 = run(tmp1, ['批改', '--paper', P1, '--results', IDS[0] + '=错,' + IDS[1] + '=对,' + IDS[2] + '=半对', '--date', F]);
  const mid2 = idxAt(tmp1);
  A('批改生效（前置锚点）：3 题都有 paper=' + P1 + ' 的流水、错题 errorCount+1',
    r2.code === 0 &&
    IDS.every(id => ((snapCard(mid2, id) || {}).reviews || []).some(rv => rv.paper === P1)) &&
    num((snapCard(mid2, IDS[0]) || {}).errorCount) === num((ID_PRE[IDS[0]] || {}).errorCount) + 1,
    'exit=' + r2.code + ' ' + String((r2.out || '') + (r2.err || '')).split('\n')[0].slice(0, 80));

  const r3 = run(tmp1, ['撤批', '--paper', P1]);
  const post = idxAt(tmp1), led = ledgerAt(tmp1);
  A('撤批成功且输出说清「恢复为未组卷」', r3.code === 0 && /恢复为\*{0,2}未组卷/.test(r3.out || ''),
    'exit=' + r3.code + ' ' + String((r3.out || '') + (r3.err || '')).split('\n')[0].slice(0, 90));
  A('★ 批次行已从台账移除', !led.batches.some(b => b.paperId === P1),
    '该日期剩 ' + led.batches.filter(b => b.date === F).length + ' 个批次');
  A('★ 3 题逐字段回到组卷前（reviews/errorCount/nextDue/reviewStatus/passStreak/lastReviewedAt/masteredAt）',
    IDS.every(id => snapEq(ID_PRE[id], snapCard(post, id))),
    IDS.map(id => id + (snapEq(ID_PRE[id], snapCard(post, id)) ? '✓' : '（Δ:' + snapDiff(ID_PRE[id], snapCard(post, id)) + '）')).join(' '));
  A('流水里不含被撤批次的任何记录',
    IDS.every(id => !((((snapCard(post, id) || {}).reviews) || []).some(rv => rv.paper === P1))));
  A('★ 完整流水逐条等于组卷前（不是"差不多"，是逐条相等）',
    IDS.every(id => eqj((snapCard(post, id) || {}).reviews, (ID_PRE[id] || {}).reviews)));
  A('★ 水印记住号：行删了、paperSeq.' + SEQ + ' 仍为 1（号不还给后来者）', wmOf(tmp1) === 1,
    'paperSeq=' + JSON.stringify(led.paperSeq || {}));
}

console.log('\n═══ ③ 未批改的卷撤销 → 直接回池；被撤的号不被复用 ═══');
{
  const r4 = run(tmp1, ['组卷', '--student', CUR.student, '--subject', seed.subject, '--ids', IDS.join(','), '--date', F]);
  const P2 = paperIdOf(r4.out);
  A('★ 撤掉的 -01 不被复用：新卷直接拿 -02（旧行数逻辑会再拿 -01）', r4.code === 0 && noOf(P2) === 2,
    'exit=' + r4.code + ' 新批次=' + P2);
  A('未批改卷组卷后 3 题 → 复习中·待批改',
    (() => { const idx = idxAt(tmp1); return IDS.every(id => (snapCard(idx, id) || {}).reviewStatus === '复习中·待批改'); })());

  const r5 = run(tmp1, ['撤批', '--paper', P2]);
  const post = idxAt(tmp1), led = ledgerAt(tmp1);
  A('★ 未批改卷撤批：3 题回到组卷前（回池，无残留流水）',
    r5.code === 0 && IDS.every(id => snapEq(ID_PRE[id], snapCard(post, id))),
    IDS.map(id => id + (snapEq(ID_PRE[id], snapCard(post, id)) ? '✓' : '（Δ:' + snapDiff(ID_PRE[id], snapCard(post, id)) + '）')).join(' '));
  A('撤批不回退水印：paperSeq.' + SEQ + ' 仍为 2', wmOf(tmp1) === 2, 'paperSeq=' + JSON.stringify(led.paperSeq || {}));
}

console.log('\n═══ ④ 撤掉「当天最大号」再组新卷 → 拿更大的号（水印正路） ═══');
{
  const t2 = mkTmp();
  const idsA = idsOfStudent(t2, CUR.student, 3);
  /* ★ 2026-11-07（修 BUG：素材来自别的学生 ⇒ 组卷必然报「库中不存在编号」）：
     idsB 原先取 `seed.items`（真实台账里那个批次的题号，**可能属于另一个学生**），
     却拿去给 CUR.student 组卷 —— 那个库里根本没有别家学生的题号，
     组卷直接抛错（实测「库中不存在编号 M0080」），③④⑤ 三段连锁红。
     修法：idsB 也从**同一个学生**的库里取（多取几张，排除已用的 idsA）。
     （学生化名不写进仓库——隐私门禁 repo-hygiene 会判红。） */
  const idsAll = idsOfStudent(t2, CUR.student, 12);
  const idsB = idsAll.filter(id => !idsA.includes(id)).slice(0, 3);
  const rA = run(t2, ['组卷', '--student', CUR.student, '--subject', seed.subject, '--ids', idsA.join(','), '--date', F]);
  const rB = run(t2, ['组卷', '--student', CUR.student, '--subject', seed.subject, '--ids', idsB.join(','), '--date', F]);
  const P_A = paperIdOf(rA.out), P_B = paperIdOf(rB.out);
  const rC = run(t2, ['撤批', '--paper', P_B]);                        // 撤的正是当天最大号
  const rD = run(t2, ['组卷', '--student', CUR.student, '--subject', seed.subject, '--ids', idsB.join(','), '--date', F]);
  const P_D = paperIdOf(rD.out);
  A('前置：同日两批 -01/-02', noOf(P_A) === 1 && noOf(P_B) === 2, P_A + ' ' + P_B);
  A('★ 撤掉最大号 -02 后，新卷拿 -03 而不是复用 -02',
    rC.code === 0 && rD.code === 0 && noOf(P_D) === 3, '新批次=' + P_D);
}

console.log('\n═══ ⑤ 变异自证：掏掉水印后，被撤的号会被复用（证明 ③④ 确由水印拦住） ═══');
{
  /* 变异：把"取号"改回 BUG-06 时代的做法（只看现存行），并把"记水印"那行删掉。
     两个变异必须一起上：只删记水印不换取号公式的话，读旧水印仍会挡住复用（自证不红）。 */
  const MUT_READ = "const nextNo = Math.max(used.length ? Math.max(...used) : 0, num(ledger.paperSeq[seqKey])) + 1;";
  const MUT_WRITE = "    ledger.paperSeq[seqKey] = Math.max(num(ledger.paperSeq[seqKey]), nextNo);   // 撤批不回退：只增不复用\n";
  const mutSrc = TOOL_SRC.replace(MUT_READ, "const nextNo = (used.length ? Math.max(...used) : 0) + 1;").replace(MUT_WRITE, '');
  A('前置：两处变异点都命中', mutSrc !== TOOL_SRC &&
    !mutSrc.includes('num(ledger.paperSeq[seqKey])'), '源码 ' + TOOL_SRC.length + ' → ' + mutSrc.length + ' 字节');

  const t3 = mkTmp();
  const idsA = idsOfStudent(t3, CUR.student, 3);
  const idsAll = idsOfStudent(t3, CUR.student, 12);
  const idsB = idsAll.filter(id => !idsA.includes(id)).slice(0, 3);   // 同 ④：同一个学生的库
  /* 动态调用的门禁也复制进隔离树；变异绝不覆盖仓库工具，避免污染并行回归。 */
  const mutDir = path.join(OWNED, 'mut-tools');
  E.copyToolDeps(['_标记复习.mjs', '_盲解复核.mjs', '_作答门禁.mjs', '_题干门禁.mjs'], mutDir);
  const mutTool = path.join(mutDir, '_标记复习.mjs');
  fs.writeFileSync(mutTool, mutSrc, 'utf8');
  const runMut = args => {
    const r = spawnSync(process.execPath, [mutTool, ...args], {
      cwd: mutDir, encoding: 'utf8', timeout: 60000, maxBuffer: 16 * 1024 * 1024,
      env: Object.assign({}, process.env, { CTB_DATA: t3, CTB_TEST_LIB: t3 }),
    });
    return { code: r.status == null ? -1 : r.status, out: String(r.stdout || ''), err: String(r.stderr || r.error || '') };
  };
  const rA = runMut(['组卷', '--student', CUR.student, '--subject', seed.subject, '--ids', idsA.join(','), '--date', F]);   // -01
  const rB = runMut(['组卷', '--student', CUR.student, '--subject', seed.subject, '--ids', idsB.join(','), '--date', F]);  // -02
  const P_Bm = paperIdOf(rB.out);
  const rC = runMut(['撤批', '--paper', P_Bm]);                         // 撤掉当天最大号（同上 ④ 的操作序列）
  const rD = runMut(['组卷', '--student', CUR.student, '--subject', seed.subject, '--ids', idsB.join(','), '--date', F]);
  const P_Dm = paperIdOf(rD.out);
  A('★ 自证 · 掏掉水印后：撤掉 -02 再组卷**复用 -02**（正是 BUG-06 式重号的水路复现）',
    [rA, rB, rC, rD].every(r => r.code === 0) && noOf(P_Bm) === 2 && noOf(P_Dm) === 2,
    '撤前=' + P_Bm + ' 撤后新卷=' + P_Dm + ' exits=' + [rA, rB, rC, rD].map(r => r.code).join('/'));
  A('变异仅写隔离树，仓库工具源码逐字节未变', fs.readFileSync(TOOL, 'utf8') === TOOL_SRC);
}

/* ---------- 收尾：临时副本全删 ---------- */
for (const t of tmps) { try { fs.rmSync(t, { recursive: true, force: true }); } catch { } }
console.log('\nRESULT=' + (fail === 0 ? 'PASS' : 'FAIL') + '  断言=' + (pass + fail) + ' 通过=' + pass + ' 失败=' + fail);
process.exit(fail === 0 ? 0 : 1);
