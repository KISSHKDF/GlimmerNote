#!/usr/bin/env node
/**
 * 阴性对照：防重复组卷（2026-10-24 用户报障；2026-10-25 加「已到期放行」）
 *
 * 用户原话：「我给学生A出了两次试卷，发现第一次试卷与第二次试卷题目是一样的。系统没有主动让我避开
 *   已经出过并做过的错题。」——实测 P20261021-01 与 P20261024-01 两批 **交集 30/30**。
 *
 * 为什么这不是"多练一遍"：同一套题隔 3 天重印，孩子是照答案默写，第 2 次的「对」不反映掌握，
 *   会直接污染 passStreak / nextDue / 已掌握判定（错题本的全部下游推断）。
 *
 * 两条防线，本文件各守一条：
 *   ① **工具侧硬门禁**（唯一入口，任何界面/命令行都逃不掉）：_标记复习.mjs 组卷 默认 --no-repeat-days 7
 *      ⇒ 近 7 天印过的题直接 exit 2；--force 才放行（且打警告）；--no-repeat-days 0 可关闭。
 *   ② **界面侧自愈**：入账成功后必须把本卷题从「选题篮」里摘掉（原来不清空 ⇒ 篮子持久化在
 *      localStorage，下次进配卷屏还是那批题，一点预览+入账就再印一遍，这是重复印卷的第二层根因）。
 *
 * ★ 2026-10-25 补「已到期放行」（用户实测：复习流判完点「落库」被拦，问「这是什么意思？」）：
 *   原判据「近 7 天印过就拦」与系统自己算的排期正面冲突——被判「错」的题建议复习日 = 1 天后，
 *   而第 2 天正落在 7 天窗口内 ⇒ **到期题一律被自己的门禁挡住**（全库实测 24/24 全拦、可练到期题 = 0）。
 *   修法：nextDue ≤ 组卷日（已到期）⇒ 放行。本文件 ⑧ 段用真跑工具 + 变异自证守这条。
 *
 * 手法：从零合成3题，真实登记双路盲解/作答契约，再真实组卷建立历史；只在独立临时库上真跑。
 * 每条判据都"改前必红"：把门禁删掉/把抓篮子的判断去掉/把到期放行去掉，对应断言立刻为假。
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TOOLS = path.join(ROOT, 'src', 'tools');
const TOOL = path.join(TOOLS, '_标记复习.mjs');
const TOOL_SRC = fs.readFileSync(TOOL, 'utf8');
const OWNED = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-paper-repeat-'));
const TEMPLATE = path.join(OWNED, 'seed');
const seed = { student: '合成学生', subject: '数学', date: '2099-01-01' };
const ids = ['M9001', 'M9002', 'M9003'];
let pass = 0, fail = 0;
const A = (label, ok, extra = '') => {
  if (ok) { pass++; console.log('  [OK]  ' + label + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  [FAIL] ' + label + (extra ? '  → ' + extra : '')); }
};

/* 工具侧默认窗口（days）；改工具默认值必须同步改这里（断言会红，正是我们要的） */
const REPEAT_WINDOW_DAYS = 7;
function eachIndexItem(j, fn) {
  if (Array.isArray(j.items)) for (const it of j.items) fn(it);
  if (j.subjects) for (const v of Object.values(j.subjects)) for (const it of (v.items || [])) fn(it);
}
const indexAt = lib => path.join(lib, seed.student, seed.subject, '_索引.json');
function runTool(lib, name, args, toolDir = TOOLS) {
  const r = spawnSync(process.execPath, [path.join(toolDir, name), ...args], {
    cwd: lib, encoding: 'utf8', timeout: 20000, maxBuffer: 16e6,
    env: { ...process.env, CTB_DATA: lib, CTB_TEST_LIB: lib },
  });
  return { code: r.status == null ? -1 : r.status, out: String(r.stdout || ''), err: String(r.stderr || r.error || '') };
}
function mustTool(lib, name, args) {
  const r = runTool(lib, name, args);
  if (r.code !== 0) throw new Error(name + ' ' + args[0] + ' exit=' + r.code + '\n' + r.out + r.err);
  return r;
}
let copies = 0;
function makeTempLib() {
  const lib = path.join(OWNED, 'lib-' + (++copies));
  fs.cpSync(TEMPLATE, lib, { recursive: true });
  return lib;
}
function mutationTools(name, source) {
  const dir = path.join(OWNED, name);
  /* 整棵工具树包含动态调用的三道门禁与相对依赖；绝不覆写源码树。 */
  fs.cpSync(TOOLS, dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '_标记复习.mjs'), source, 'utf8');
  return dir;
}
const shaOf = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
let tmp;
const run = (args) => runTool(tmp, '_标记复习.mjs', args);
const ledgerAt = () => JSON.parse(fs.readFileSync(path.join(tmp, '_组卷台账.json'), 'utf8'));

/** 把副本库里指定卡的 nextDue 改成 date（模拟"建议复习日已到/未到"）。返回改到的卡数 */
function setNextDue(libDir, student, idList, date) {
  let n = 0;
  const p = indexAt(libDir);
  const j = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (j.student !== student) throw new Error('合成索引学生不匹配');
  eachIndexItem(j, it => { if (idList.includes(it.id)) { it.nextDue = date; n++; } });
  if (n) fs.writeFileSync(p, JSON.stringify(j, null, 2), 'utf8');
  return n;
}

try {
console.log('独立合成临时根 =', OWNED);
{
  const defaultWindowMatches = new RegExp("num\\(opt\\['no-repeat-days'\\]\\) \\|\\| " + REPEAT_WINDOW_DAYS).test(TOOL_SRC);
  A('默认防重复窗口仍为7天', defaultWindowMatches);
  if (!defaultWindowMatches) throw new Error('工具默认窗口变化，需同步复核判据');
  const base = path.dirname(indexAt(TEMPLATE));
  fs.mkdirSync(base, { recursive: true });
  const items = ids.map((id, i) => {
    const question = '计算 ' + (i + 1) + ' + 1。';
    const dir = path.join(base, id);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, '题干.html'), '<div class="stem"><p>' + question + '</p></div>\n', 'utf8');
    fs.writeFileSync(path.join(dir, '错题记录.md'), '**原题**：' + question + '\n\n## 正确答案\n' + (i + 2) + '\n', 'utf8');
    return { id, dir: id, question, answer: String(i + 2), status: '在册', nextDue: '2099-12-31', reviews: [], errorCount: 1 };
  });
  const json = (p, j) => fs.writeFileSync(p, JSON.stringify(j, null, 2) + '\n', 'utf8');
  json(indexAt(TEMPLATE), { student: seed.student, subject: seed.subject, grade: '九年级', items });
  json(path.join(TEMPLATE, '_组卷台账.json'), { batches: [], paperSeq: {} });
  A('从零合成至少3张未到期卡，历史初始为空', items.length >= 3 && items.every(it => it.nextDue > seed.date));
  const decl = path.join(OWNED, 'answers.json');
  json(decl, ids.map(id => ({ card: seed.student + '|' + id, mode: 'zone', slots: [] })));
  mustTool(TEMPLATE, '_作答门禁.mjs', ['批量', '--file', decl]);
  for (const lane of ['1', '2']) mustTool(TEMPLATE, '_盲解复核.mjs', ['批量', '--student', seed.student,
    '--lane', lane, '--results', ids.map(id => id + '=一致').join(','), '--solver', '防重复合成路' + lane]);
  const registered = JSON.parse(fs.readFileSync(indexAt(TEMPLATE), 'utf8')).items;
  const lanes = JSON.parse(fs.readFileSync(path.join(TEMPLATE, '_盲解双路.json'), 'utf8')).lanes;
  A('3题真实双路登记v3指纹、答案来源与作答契约', registered.length === ids.length && registered.every(it => {
    const l = lanes[seed.student + '|' + it.id];
    return it.blindStatus === '已通过' && it.blindFingerprintVer === 3 && /^独立判卷/.test(it.answerSource || '') &&
      it.answerMode === 'zone' && l.lane1.fp === it.blindFingerprint && l.lane2.fp === it.blindFingerprint;
  }));
  const initial = mustTool(TEMPLATE, '_标记复习.mjs', ['组卷', '--student', seed.student, '--subject', seed.subject,
    '--ids', ids.join(','), '--date', seed.date]);
  const history = JSON.parse(fs.readFileSync(path.join(TEMPLATE, '_组卷台账.json'), 'utf8')).batches;
  A('真实首次组卷建立包含3题的历史，未用force绕过', /已入账 P\d{8}-\d{2}/.test(initial.out) &&
    history.length === 1 && JSON.stringify(history[0].items) === JSON.stringify(ids), initial.out.split('\n')[0]);

  console.log('\n═══ ①b 畸形历史台账必须 fail-closed，不能漏过重复题 ═══');
  const corruptions = [
    ['缺少 items', b => { delete b.items; }],
    ['items 不是数组', b => { b.items = 'M9001'; }],
    ['items 含非字符串题号', b => { b.items = ['M9001', null]; }],
    ['题号有首尾空白', b => { b.items = [' M9001 ']; }],
    ['空 items 数组', b => { b.items = []; }],
    ['日期不存在', b => { b.date = '2099-02-30'; }],
    ['日期有首尾空白', b => { b.date = ' 2099-01-01 '; }],
    ['缺少 student', b => { delete b.student; }],
    ['student 有首尾空白', b => { b.student = ' 合成学生 '; }],
    ['缺少 paperId', b => { delete b.paperId; }],
    ['paperId 有首尾空白', b => { b.paperId = ' ' + b.paperId + ' '; }],
  ];
  const corruptedLibs = new Map();
  for (const [label, corrupt] of corruptions) {
    const lib = makeTempLib();
    const ledgerPath = path.join(lib, '_组卷台账.json');
    const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    corrupt(ledger.batches[0]);
    fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2) + '\n', 'utf8');
    const before = shaOf(ledgerPath);
    const refused = runTool(lib, '_标记复习.mjs', ['组卷', '--student', seed.student, '--subject', seed.subject,
      '--ids', ids.join(','), '--date', seed.date]);
    A('★ ' + label + ' 的历史批次拒绝组卷写入', refused.code !== 0 && /结构异常|安全读/.test(refused.err),
      'exit=' + refused.code + ' ' + (refused.err.split('\n')[0] || '').slice(0, 100));
    A(label + ' 被拒后原台账逐字节未变', shaOf(ledgerPath) === before);
    corruptedLibs.set(label, lib);
  }

  const oldShape = TOOL_SRC.replace(
    'shape: validLedgerShape, what: \'含规范 student/date/paperId/items 的批次数组\'',
    'shape: l => Array.isArray(l.batches), what: \'batches 数组\'');
  A('畸形台账阴性自证：旧的只验 batches 实现可构造', oldShape !== TOOL_SRC);
  if (oldShape !== TOOL_SRC) {
    const mutDir = mutationTools('mut-ledger-shape', oldShape);
    const lib = corruptedLibs.get('缺少 items');
    const ledgerPath = path.join(lib, '_组卷台账.json');
    const before = shaOf(ledgerPath);
    const bypassed = runTool(lib, '_标记复习.mjs', ['组卷', '--student', seed.student, '--subject', seed.subject,
      '--ids', ids.join(','), '--date', seed.date], mutDir);
    A('阴性自证：旧实现把 items 缺失当成无历史并错误写入重复卷', bypassed.code === 0 &&
      /已入账 P\d{8}-\d{2}/.test(bypassed.out) && shaOf(ledgerPath) !== before,
      'exit=' + bypassed.code + ' ' + (bypassed.err.split('\n')[0] || '').slice(0, 100));
    A('阴性自证仅变异临时工具树，仓库源码未变', fs.readFileSync(TOOL, 'utf8') === TOOL_SRC);
  }

  tmp = makeTempLib();
}

console.log('═══ ① 前置：副本库本身能组卷（否则后面"被拦"可能只是别的门禁在拦）═══');
{
  /* 显式关掉本门禁验证其它门禁能通过；历史来自上面的真实首次组卷。 */
  const r0 = run(['组卷', '--student', seed.student, '--subject', seed.subject, '--ids', ids.join(','), '--date', seed.date, '--no-repeat-days', '0']);
  A('前置：同一批题在**本门禁关闭**时能入账（判据不是恒假）',
    r0.code === 0, 'exit=' + r0.code + ' ' + String(r0.err || '').slice(0, 160));
  A('前置：确实建出了新批次（盲解/答案来源/指纹三道老门禁都放行，说明拦我们的只有新门禁）',
    /已入账 P\d{8}-\d{2}/.test(r0.out || ''), String(r0.out || '').split('\n')[0].slice(0, 60));
}

console.log('\n═══ ② 工具侧硬门禁：近 7 天印过的题必须 exit 2 ═══');
{
  const before = ledgerAt().batches.length;
  const r = run(['组卷', '--student', seed.student, '--subject', seed.subject, '--ids', ids.join(','), '--date', seed.date]);
  A('★ 同一批题当天再组 → 被拦（exit 2）', r.code === 2, 'exit=' + r.code);
  A('★ 拦截理由说得清（「防重复组卷拦截」+ 题数/天数）',
    /防重复组卷拦截/.test(r.err || '') && /最近 7 天/.test(r.err || ''),
    String(r.err || '').split('\n')[0].slice(0, 110));
  A('★ 拦截时指名道姓列出题号与当初的批次（否则用户不知道该等哪几题）',
    ids.slice(0, 3).every(id => (r.err || '').includes(id)) && /P\d{8}-\d{2}/.test(r.err || ''));
  A('★ 被拦时**没有**写台账（不能"拦了但已经落了一半"）', ledgerAt().batches.length === before,
    before + ' → ' + ledgerAt().batches.length);
  A('拦截信息给了可执行出路（等复习日到期 / 换题 / 走「看这张卷」重印）',
    /看这张卷/.test(r.err || '') && /到期/.test(r.err || ''));
}

console.log('\n═══ ③ --force 显式绕过：放行但必须留告警 ═══');
{
  const r = run(['组卷', '--student', seed.student, '--subject', seed.subject, '--ids', ids.join(','), '--date', seed.date, '--force']);
  A('--force 时放行（交给用户拍板，不搞一刀切）', r.code === 0, 'exit=' + r.code);
  A('★ 放行时打印「--force 绕过防重复组卷门禁」告警（不留痕就等于没有门禁）',
    /--force 绕过防重复组卷门禁/.test(r.out || ''), String(r.out || '').split('\n')[0].slice(0, 80));
}

console.log('\n═══ ④ --no-repeat-days 0：门禁可关（老用户/特殊场景的退路）═══');
{
  const r = run(['组卷', '--student', seed.student, '--subject', seed.subject, '--ids', ids.join(','), '--date', seed.date, '--no-repeat-days', '0']);
  A('关掉门禁后能入账', r.code === 0, 'exit=' + r.code);
  A('关掉时不再打绕过告警（没开就没绕）', !/绕过防重复组卷门禁/.test(r.out || ''));
}

console.log('\n═══ ⑤ 时间窗语义：不是"印过就永远不许印"，而是 N 天冷却 ═══');
{
  /* 换个**更晚的组卷日**（+30 天）再组同一批题：窗口 since = 组卷日−7 会越过所有旧批次日期 ⇒ 应放行。
     ⚠ 不能靠"把台账批次日期往前推"来构造：批次号是按日期生成的，改了日期会撞号（工具硬断言 '批次号撞号'），
       第一次写这个测试就这么栽的（exit 1）。 */
  const later = (() => { const x = new Date(seed.date + 'T00:00:00'); x.setDate(x.getDate() + 30); return x.toISOString().slice(0, 10); })();
  const r = run(['组卷', '--student', seed.student, '--subject', seed.subject, '--ids', ids.join(','), '--date', later]);
  A('★ 冷却期过了（组卷日晚于全部旧批次 ' + REPEAT_WINDOW_DAYS + ' 天以上）→ 同一批题重新可组（判据不是「永远禁止」）',
    r.code === 0, 'exit=' + r.code + ' ' + String(r.err || '').split('\n')[0].slice(0, 100));
}

console.log('\n═══ ⑥ 界面侧自愈：入账后必须把题从选题篮摘掉（重复印卷的第二层根因）═══');
{
  const src = fs.readFileSync(path.join(ROOT, 'src', 'app', 'js', 'views', 'paper.js'), 'utf8');
  A('★ 保存成功分支里有「从当前学生的已选题摘掉本卷题」的实现',
    /doneKeys/.test(src) && /M\.basket\(basketScope\)\.filter\(k => !doneKeys\.has\(k\)\)/.test(src) && /M\.basketSet\(left, basketScope\)/.test(src));
  A('★ 摘除用的是 kid|id 复合键（不是裸 id——跨孩子会串题，教训 L-339/BUG-11）',
    /x\.kid \+ '\|' \+ x\.card\.id/.test(src));
  A('配卷屏有"近 7 天印过"的可视提示 + 一键剔除', /paintRepeat/.test(src) && /ppDropRep/.test(src));
  A('界面判据与工具侧同口径（都是 7 天、都跳过已作废批次）',
    /const REPEAT_DAYS = 7/.test(src) && /b\.status === '已作废'/.test(src));
  A('保存前把近期已有练习的题摆到眼前（明确确认，不是静默放行）',
    /title: '⚠ 有 ' \+ repNow\.length \+ ' 题近 ' \+ REPEAT_DAYS \+ ' 天已保存过试卷/.test(src) && /ok: '继续保存'/.test(src));
  /* 阴性自证：把"摘篮子"的实现删掉，判据必须为假（证明这条断言真能抓住"没清篮子"）。
     ⚠ 必须把**三行一起**删（doneKeys / left / basketSet）：只删第一行会留下 doneKeys.has 的引用，
       判据里 `/doneKeys/` 仍命中 ⇒ 自证恒真，就测不出东西（第一次写这个测试就栽在这儿）。 */
  const mut = src
    .replace(/const doneKeys = committedKeys;\s*/, '')
    .replace(/const left = M\.basket\(basketScope\)\.filter\(k => !doneKeys\.has\(k\)\);\s*/, '')
    .replace(/if \(left\.length !== M\.basket\(basketScope\)\.length\) M\.basketSet\(left, basketScope\);\s*/, '');
  const predSelfHeal = s => /const doneKeys = committedKeys;/.test(s) && /M\.basketSet\(left, basketScope\)/.test(s);
  A('前置（样本）：现版源码满足判据（判据不是恒假）', predSelfHeal(src));
  A('自证 · 删掉"摘篮子"三行后判据立刻为假', mut !== src && !predSelfHeal(mut),
    '残留=' + (mut.match(/doneKeys|basketSet\(left, basketScope\)/g) || []).length);
}

console.log('\n═══ ⑦ 变异自证：门禁逻辑本身被掏空时，②的判据必须变红 ═══');
{
  /* 只对临时工具树做变异：把 REPEAT_DAYS 改成 0（等于常关门禁），再用同一批题跑一次副本，
     断言"应当不再被拦" —— 这证明 ② 的拦截确实来自这道门禁，而不是别的门禁顺手拦下的。 */
  const toolPath = path.join(ROOT, 'src', 'tools', '_标记复习.mjs');
  const orig = fs.readFileSync(toolPath, 'utf8');
  const mutSrc = orig.replace(
    "const REPEAT_DAYS = (String(opt['no-repeat-days']) === '0') ? 0 : (num(opt['no-repeat-days']) || 7);",
    "const REPEAT_DAYS = 0;");
  A('前置：变异点存在且唯一（改得到才谈得上自证）', mutSrc !== orig && !/num\(opt\['no-repeat-days'\]\) \|\| 7/.test(mutSrc));

  const tmp2 = makeTempLib();
  const mutDir = mutationTools('mut-repeat', mutSrc);
  {
    const r = runTool(tmp2, '_标记复习.mjs',
      ['组卷', '--student', seed.student, '--subject', seed.subject, '--ids', ids.join(','), '--date', seed.date], mutDir);
    A('★ 自证 · 门禁被掏空（REPEAT_DAYS=0）后同一批题**不再被拦** ⇒ ②的拦截确由本门禁产生',
      r.code === 0 && /已入账 P\d{8}-\d{2}/.test(r.out || '') && !/防重复组卷拦截/.test(r.err || ''),
      'exit=' + r.code + ' ' + String(r.err || '').split('\n')[0].slice(0, 80));
  }
  A('变异只写临时树，仓库工具源码未变', fs.readFileSync(toolPath, 'utf8') === orig);
}

/* ════════════════════════════════════════════════════════════════════
   ⑧ 已到期放行（2026-10-25 修）：这是本次报障的正题
   现象：复习流判完 2 题点「落库」→ 弹窗说拦下 2 题 → 用户问「这是什么意思？」。
   真相：那 2 题 10-24 被判「错」⇒ 建议复习日 = 10-25 到期；而 10-25 落在"自 10-18 起 7 天窗口"内
        ⇒ 系统自己排的"该练了"被自己的"别重印"门禁挡住。全库实测 24/24 张到期题全被拦。
   判据：nextDue ≤ 组卷日 ⇒ 放行（且 stdout 留「到期放行」痕迹）；未到期的照旧拦。
   ════════════════════════════════════════════════════════════════════ */
console.log('\n═══ ⑧ 已到期放行：到期题不再被「防重复印卷」挡住 ═══');
{
  const tmp3 = makeTempLib();
  const run3 = (args) => runTool(tmp3, '_标记复习.mjs', args);
  const sub = ids.slice(0, Math.min(6, ids.length));
  const argsOf = (idList) => ['组卷', '--student', seed.student, '--subject', seed.subject, '--ids', idList.join(','), '--date', seed.date];

  /* 前置对照：同一副本、同一批题、未到期 ⇒ 必须被拦（下面放行才有意义） */
  const rA = run3(argsOf(sub));
  A('⑧前置：未到期时仍被拦（放行不是"门禁失效"）', rA.code === 2 && /防重复组卷拦截/.test(rA.err || ''),
    'exit=' + rA.code);

  /* 把这几题的建议复习日改成「组卷日当天」= 已到期 */
  const touched = setNextDue(tmp3, seed.student, sub, seed.date);
  A('⑧前置：确实改到了卡片的 nextDue（' + sub.length + ' 题）', touched === sub.length, touched + '/' + sub.length);

  const rB = run3(argsOf(sub));
  A('★ 已到期的题不再被防重复门禁拦（exit 0）', rB.code === 0,
    'exit=' + rB.code + ' ' + String(rB.err || '').split('\n')[0].slice(0, 110));
  A('★ 放行时打印「到期放行」留痕（不留痕等于静默放水）', /到期放行/.test(rB.out || ''),
    String(rB.out || '').split('\n').find(l => /到期放行/.test(l)) || '(无)');
  A('★ 放行后确实建了批次（不是"没拦也没做"）', /已入账 P\d{8}-\d{2}/.test(rB.out || ''));

  /* 混合：只让第一题到期，其余仍未到期 ⇒ 仍要拦，且只拦没到期的那部分 */
  const tmp4 = makeTempLib();
  const run4 = (args) => runTool(tmp4, '_标记复习.mjs', args);
  setNextDue(tmp4, seed.student, [sub[0]], seed.date);
  const rC = run4(argsOf(sub));
  A('★ 混批（1 张到期 + 其余未到期）→ 仍拦，判据不是"有一张到期就全放"',
    rC.code === 2 && /防重复组卷拦截/.test(rC.err || ''), 'exit=' + rC.code);
  A('★ 混批里到期那张被单独放行并留痕（到期放行：1 题）', /到期放行：1 题/.test(rC.out || ''),
    String(rC.out || '').split('\n').find(l => /到期放行/.test(l)) || '(无)');

  /* 变异自证：把"到期放行"这一条掏空（rep = hit 不过滤）⇒ ⑧ 的放行必须变红 */
  const toolPath = path.join(ROOT, 'src', 'tools', '_标记复习.mjs');
  const orig = fs.readFileSync(toolPath, 'utf8');
  const MUT_OLD = 'const rep = hit.filter(id => !dueOn(id));';
  const mutSrc = orig.replace(MUT_OLD, 'const rep = hit;');
  A('⑧前置：变异点存在且唯一（改得到才谈得上自证）', mutSrc !== orig && mutSrc.indexOf(MUT_OLD) < 0);

  const tmp5 = makeTempLib();
  setNextDue(tmp5, seed.student, sub, seed.date);
  const mutDir = mutationTools('mut-due', mutSrc);
  {
    const r = runTool(tmp5, '_标记复习.mjs', argsOf(sub), mutDir);
    A('★ 自证 · 掏空"到期放行"后已到期的题**又被拦** ⇒ 放行确由新判据产生',
      r.code === 2 && /防重复组卷拦截/.test(r.err || ''),
      'exit=' + r.code + ' ' + String(r.err || '').split('\n')[0].slice(0, 80));
  }
  A('到期变异只写临时树，仓库工具源码未变', fs.readFileSync(toolPath, 'utf8') === orig);
}

/* ════════════════════════════════════════════════════════════════════
   ⑨ 界面同一件事（2026-10-25）：弹窗理由说对、整场剔除保护、空结果不谎报
   用户原话「这是什么意思？」的直接起因之一，就是弹窗把防重复拦的说成了「盲解/答案来源未归档」。
   ════════════════════════════════════════════════════════════════════ */
console.log('\n═══ ⑨ 复习流落库弹窗：理由分类 / 整场保护 / 空结果不谎报 ═══');
{
  const rv = fs.readFileSync(path.join(ROOT, 'src', 'app', 'js', 'views', 'review.js'), 'utf8');
  A('★ 弹窗理由按工具原文分类，不再写死「（盲解/答案来源未归档）」',
    /function gateReason\(msg\)/.test(rv) && rv.indexOf('（盲解/答案来源未归档）') < 0,
    rv.indexOf('（盲解/答案来源未归档）') >= 0 ? '仍写死' : '已分类');
  A('★ 弹窗把"原因"渲染出来（用户能读到到底是哪道门禁）', /（原因：' \+ U\.esc\(reason\)/.test(rv));
  A('★ 防重复拦截单独一条路：给「仍要落库」(--force)，而不是把判定删掉',
    /防重复组卷拦截[\s\S]{0,400}?仍要落库/.test(rv));
  A('★ 整场判定全被拦时不给「剔除」（剔掉等于本场白练）',
    /still\.length === mineRows\.length/.test(rv) && /剔掉等于本场白练/.test(rv));
  A('★ 落库结果为空不再报「已落库」', /if \(!papers\.length\)/.test(rv) && /本场没有写入任何内容/.test(rv));

  const md = fs.readFileSync(path.join(ROOT, 'src', 'app', 'js', 'model.js'), 'utf8');
  A('★ endSession 支持 force 透传（--force 只在用户明确同意后用）',
    /opts && opts\.force/.test(md) && /payload\.force = '1'/.test(md));

  const pp = fs.readFileSync(path.join(ROOT, 'src', 'app', 'js', 'views', 'paper.js'), 'utf8');
  A('★ 配卷屏与工具同口径：已到期的题不算「近 7 天印过」',
    /function isDueCard\(x\)/.test(pp) && /!isDueCard\(x\)/.test(pp),
    /isDueCard/.test(pp) ? '有' : '缺');
  /* 阴性自证：把 isDueCard 过滤去掉，判据必须为假 */
  const mutPP = pp.replace('&& !isDueCard(x)', '');
  A('自证 · 去掉"到期不算重复"的过滤后判据立刻为假',
    mutPP !== pp && mutPP.indexOf('!isDueCard(x)') < 0);
}
} catch (e) {
  A('完整执行防重复组卷回归', false, e.stack || String(e));
} finally {
  /* 只删本次mkdtemp返回的绝对根，所有副本/变异工具均在此根下。 */
  if (path.dirname(OWNED) !== path.resolve(os.tmpdir()) || !path.basename(OWNED).startsWith('gn-paper-repeat-')) {
    throw new Error('临时根不符合清理边界：' + OWNED);
  }
  fs.rmSync(OWNED, { recursive: true, force: true });
  A('finally清理全部临时合成库与变异工具树', !fs.existsSync(OWNED));
  A('全部回归结束后仓库工具源码逐字节未变', fs.readFileSync(TOOL, 'utf8') === TOOL_SRC);
}

console.log('\nRESULT=' + (fail === 0 ? 'PASS' : 'FAIL') + '  断言=' + (pass + fail) + ' 通过=' + pass + ' 失败=' + fail);
process.exitCode = fail === 0 ? 0 : 1;
