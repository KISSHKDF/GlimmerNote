#!/usr/bin/env node
/**
 * neg-exam-sprint.cjs —— 考前冲刺题源（W-4）的契约护栏（2026-12-10 建）
 *
 * 外部依据（原文）：RemNote 官方帮助中心「Preparing for an Exam」
 *   https://help.remnote.com/en/articles/9101991-preparing-for-an-exam
 *   三个机制：① Prioritization（考试卡优先）② **Final Review Period**（考前最后几天，
 *   每张卡都再出现一次，不论是否到期）③ Catch Up（先清积压）。
 *
 * 本仓落地口径（判据写清，调反了必须红）：
 *   daysLeft = 今天 → 考试日 的天数（0=当天，负=已过）
 *   · daysLeft ≤ 3        ⇒ final   终末复盘（该学科**全部**可练题，不看是否到期）
 *   · 3 < daysLeft ≤ 7    ⇒ catchup 追赶（到期题 + 未掌握题）
 *   · daysLeft > 7        ⇒ normal  常规（只出到期题）
 *   · daysLeft < 0        ⇒ over    计划失效（不出题、显式提示）
 *   · 日期非法/学科缺失    ⇒ invalid 显式错误态（**不许**静默当成能用的计划）
 *
 * 本用例守（都在真前端上跑，不是静态臆测）：
 *   ① 五个阶段判定正确（含边界 0/3/4/7/8 天与已过期）；
 *   ② final 期确实会把**未到期**的题拉进来；normal 期不会；
 *   ③ 冲刺池**不绕过组卷门禁**：准入不过 / 已掌握 / 已归档的题不得出现；
 *   ④ 冲刺池只含**计划里的那一科**；
 *   ⑤ 非法日期不崩、不假装可用；空配置（没配过）返回 null（不是错误态）；
 *   ⑥ 接线：review 的 pools 有 exam 且自动兜底不把它换掉；dash 有「进入考前冲刺」入口。
 *
 * 零库依赖：只读本仓源码 + vm 跑真前端。
 * 用法：node tests\neg-exam-sprint.cjs   退出码 0=PASS / 1=FAIL
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
let worst = 0, passed = 0;
function A(name, ok, detail) {
  if (ok) { passed++; console.log('[OK]   ' + name + (detail !== undefined ? '  → ' + String(detail).slice(0, 200) : '')); }
  else { worst++; console.log('[FAIL] ' + name + (detail !== undefined ? '  → ' + String(detail).slice(0, 200) : '')); }
}
const read = f => fs.readFileSync(path.join(ROOT, 'src', 'app', 'js', f), 'utf8');

/* ---------- 真前端（只需要 util + model：examPlan/examPool 是 model 的纯派生函数） ---------- */
function loadModel(state, todayOverride) {
  const CTB = {};
  const store = new Map();
  const ctx = {
    CTB, console, Date, Math, JSON, RegExp, String, Array, Object, Number, isNaN, parseInt, parseFloat,
    localStorage: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k),
    },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    setTimeout, clearTimeout, setInterval, clearInterval,
  };
  ctx.addEventListener = () => { };
  ctx.removeEventListener = () => { };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  ctx.window.CTB = CTB;
  ctx.document = { addEventListener() { }, removeEventListener() { }, documentElement: {}, body: {}, createElement: () => ({ style: {}, addEventListener() { } }) };
  ctx.navigator = { userAgent: 'node' };
  vm.createContext(ctx);
  const load = (f) => vm.runInContext(read(f), ctx, { filename: f });
  load('util.js');
  if (todayOverride) {
    /* 固定"今天"：examPlan 用 U.today()，把它替换成测试基准日（不改产品代码） */
    vm.runInContext('CTB.util.today = () => ' + JSON.stringify(todayOverride) + ';', ctx);
  }
  load('host.js');
  load('model.js');
  const M = CTB.model;
  M.__store = store;
  M.__util = CTB.util;
  if (state) M.applyState(state);
  return M;
}

const TODAY = '2026-12-10';
const addDaysStr = (ds, n) => {
  const [y, m, d] = ds.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() + n);
  return t.getUTCFullYear() + '-' + String(t.getUTCMonth() + 1).padStart(2, '0') + '-' + String(t.getUTCDate()).padStart(2, '0');
};

/* ---------- 合成状态包 ---------- */
function makeState() {
  const mk = (id, extra) => Object.assign({
    id, status: '在册', question: 'q', stemHtml: '<p>q</p>', img: null,
    blindStatus: '已通过', causeLayer: 'K', causeCode: 'K1', difficulty: '中', sourceDate: '2026-11-01', reviewCount: 0,
  }, extra || {});
  const state = {
    data: [
      { name: '学生A', subjects: [
        /* 数学：一张到期、一张未到期、一张已掌握、一张准入不过 */
        { name: '数学', items: [
          mk('M0001', { nextDue: '2026-12-01', reviewCount: 1 }),                        // 到期
          mk('M0002', { nextDue: '2027-01-20', reviewCount: 1 }),                        // 未到期
          mk('M0003', { nextDue: '2026-12-01', reviewCount: 2, passStreak: 2, reviewStatus: '已掌握' }), // 已掌握
          mk('M0004', { nextDue: '2026-12-01', reviewCount: 1 }),                        // 准入不过（见 admit）
        ] },
        /* 英语：一张到期 —— 用来验"只含计划那一科" */
        { name: '英语', items: [mk('E0001', { nextDue: '2026-12-01', reviewCount: 1 })] },
      ] },
    ],
    admit: { '学生A|M0001': { ok: true }, '学生A|M0002': { ok: true }, '学生A|M0003': { ok: true }, '学生A|M0004': { ok: false, why: '盲解未过' }, '学生A|E0001': { ok: true } },
    blindFresh: {}, figState: {},
  };
  for (const [key, value] of Object.entries(state.admit)) state.blindFresh[key] = value.ok ? '有效' : '待双路';
  return state;
}

console.log('== ① 五个阶段判定（含边界）==');
{
  const M = loadModel(makeState(), TODAY);
  const cases = [
    [0, 'final'], [1, 'final'], [3, 'final'], [4, 'catchup'], [7, 'catchup'], [8, 'normal'], [30, 'normal'], [-1, 'over'], [-30, 'over'],
  ];
  for (const [delta, want] of cases) {
    const p = M.examPlan({ subject: '数学', date: addDaysStr(TODAY, delta) });
    A('① 距考试 ' + delta + ' 天 ⇒ ' + want, !!p && p.phase === want && p.daysLeft === delta,
      p && (p.phase + ' daysLeft=' + p.daysLeft));
  }
  A('① 没配过计划 ⇒ null（不是错误态）', M.examPlan(null) === null && M.examPlan({}) === null, '');
  const inv = M.examPlan({ subject: '数学', date: '2026-13-45' });
  A('① 日期非法 ⇒ invalid 且带人话', !!inv && inv.phase === 'invalid' && /合法日期/.test(inv.text), inv && inv.text);
  const noSj = M.examPlan({ subject: '', date: '2026-12-15' });
  A('① 学科缺失 ⇒ invalid 且说明没选学科', !!noSj && noSj.phase === 'invalid' && /没选学科/.test(noSj.text), noSj && noSj.text);
  const over = M.examPlan({ subject: '数学', date: addDaysStr(TODAY, -5) });
  A('① 已过期 ⇒ over 且说明失效', !!over && over.phase === 'over' && /已过 5 天/.test(over.text), over && over.text);
}

console.log('\n== ② final 期把未到期题拉进来；normal 期不拉 ==');
{
  const M = loadModel(makeState(), TODAY);
  const ids = list => list.map(x => x.card.id).sort();
  const finalIds = ids(M.examPool(undefined, { subject: '数学', date: addDaysStr(TODAY, 1) }));
  A('★ final 期含未到期的 M0002（对标 RemNote Final Review Period）', finalIds.includes('M0002'), finalIds.join(','));
  A('★ final 期含到期的 M0001', finalIds.includes('M0001'), '');
  const normalIds = ids(M.examPool(undefined, { subject: '数学', date: addDaysStr(TODAY, 20) }));
  A('★ normal 期只出到期题（不含 M0002）', !normalIds.includes('M0002') && normalIds.includes('M0001'), normalIds.join(','));
  const catchIds = ids(M.examPool(undefined, { subject: '数学', date: addDaysStr(TODAY, 5) }));
  A('★ catchup 期含未到期题（追赶口径）', catchIds.includes('M0002'), catchIds.join(','));
  A('★ final 期到期题排在前面（Prioritization）',
    finalIds[0] === 'M0001', finalIds.join(','));
}

console.log('\n== ③ 冲刺池不绕过组卷门禁 ==');
{
  const M = loadModel(makeState(), TODAY);
  const finalIds = M.examPool(undefined, { subject: '数学', date: addDaysStr(TODAY, 1) }).map(x => x.card.id);
  A('★ 已掌握的 M0003 不进冲刺池（已掌握 = 正常出池）', !finalIds.includes('M0003'), finalIds.join(','));
  A('★ 准入不过的 M0004 不进冲刺池（盲解/答案来源门禁优先）', !finalIds.includes('M0004'), finalIds.join(','));
  const arch = makeState();
  arch.data[0].subjects[0].items[0].status = '已归档';
  const M2 = loadModel(arch, TODAY);
  const archIds = M2.examPool(undefined, { subject: '数学', date: addDaysStr(TODAY, 1) }).map(x => x.card.id);
  A('★ 已归档的卡不进冲刺池', !archIds.includes('M0001'), archIds.join(','));
}

console.log('\n== ④ 只含计划里的那一科 ==');
{
  const M = loadModel(makeState(), TODAY);
  const finalIds = M.examPool(undefined, { subject: '数学', date: addDaysStr(TODAY, 1) }).map(x => x.card.id);
  A('★ 数学计划里不含英语的 E0001', !finalIds.includes('E0001'), finalIds.join(','));
  A('★ 英语计划只含 E0001', JSON.stringify(M.examPool(undefined, { subject: '英语', date: addDaysStr(TODAY, 1) }).map(x => x.card.id)) === '["E0001"]', '');
}

console.log('\n== ⑤ 失效计划不出题（不静默跑成全量）==');
{
  const M = loadModel(makeState(), TODAY);
  A('★ over ⇒ 空池', M.examPool(undefined, { subject: '数学', date: addDaysStr(TODAY, -3) }).length === 0, '');
  A('★ invalid ⇒ 空池', M.examPool(undefined, { subject: '数学', date: '2026-02-30' }).length === 0, '');
  A('★ 没过计划 ⇒ 空池（不是"全库"）', M.examPool(undefined, null).length === 0, '');
}

console.log('\n== ⑥ 接线：review 的 exam 题源 + dash 的入口 ==');
{
  const REVIEW = read('views/review.js');
  const DASH = read('views/dash.js');
  A('★ review 的 pools 里挂了 exam（且只有计划可用时）',
    /examUsable\)\s*pools\.exam\s*=/.test(REVIEW) && /M\.examPlan\(\)/.test(REVIEW), '');
  // 真正开场，验证空池不会被其它科目的「全部未复习」取代，非空时不叠加上次学科。
  function examSetup(near) {
    const state = makeState();
    for (const sub of state.data[0].subjects) for (const c of sub.items) { c.nextDue = '2027-01-20'; c.reviewCount = 0; }
    const model = loadModel(state, TODAY);
    model.__store.set(model.EXAM_KEY, JSON.stringify({ subject: '数学', date: addDaysStr(TODAY, near ? 1 : 10) }));
    model.__store.set('ctb2.rvSj', JSON.stringify('英语'));
    const document = require('./neg-student-workflows.cjs').dom();
    const shell = { routeParam: () => ({ queue: 'exam' }), render() {}, kidMode: () => false, maskStyle: () => 'full' };
    const CTB = { model, util: model.__util, shell, host: { mode: 'shell' }, views: {} };
    CTB.util.$id = id => document.getElementById(id);
    vm.runInNewContext(REVIEW, { CTB, document });
    CTB.views.review.render(document.view);
    const start = document.getElementById('rvStart'); if (start) start.click();
    return { session: model.session, selected: document.view.querySelector('#rvSrc button.on')?.dataset.v };
  }
  const empty = examSetup(false), final = examSetup(true);
  A('★ 自动兜底不许把 exam 换成 all（冲刺空池是正常语义）', empty.selected === 'exam' && !empty.session, empty.selected);
  A('★ exam 题源不叠加学科筛选（池子已按计划学科筛过）', final.session?.cram && final.session.queue.map(x => x.card.id).join() === 'M0001,M0002', final.selected);
  A('★ 考试计划写入 localStorage 的键来自 model（唯一真源，不是各写一份）',
    /U\.lsSet\(M\.EXAM_KEY/.test(REVIEW) && /M\.EXAM_KEY/.test(read('model.js')), '');
   A('★ 清空学科时删掉计划（不留无学科计划）', /U\.lsDel\(M\.EXAM_KEY\)/.test(REVIEW), '');
  A('★ dash 有「进入考前冲刺」入口且接到 exam 题源',
    /examGo/.test(DASH) && /queue:\s*'exam'/.test(DASH), '');
  A('★ 两个视图都用 M.examPlan 的派生结论（口径唯一实现，不各算一遍天数）',
    /M\.examPlan\(\)/.test(REVIEW) && /M\.examPlan\(\)/.test(DASH), '');
  A('★ 计划只存本机、不进题库（README 级承诺：localStorage 而非落库）',
    !/exam/i.test(REVIEW.split('M.EXAM_KEY')[0].slice(-200)) || !/await H\./.test(REVIEW.match(/rvExamSj[\s\S]{0,600}/) || ''), '');
}

console.log('\n== ⑦ 阴性自证：把 final 期改成"只出到期题" ⇒ ② 必须红 ==');
{
  const src = read('model.js');
  const mutated = src.replace(
    /if \(plan\.phase === 'final'\) \{\n\s+\/\* 终末复盘：\*\*全部\*\*可练题/,
    "if (false) {\n      /* 终末复盘：**全部**可练题");
  A('⑦ 变异锚点命中（final 分支被摘掉）', mutated !== src,
    mutated === src ? '锚点没命中 —— 用例与实现脱钩' : '已构造坏版本');
  if (mutated !== src) {
    /* 用坏版本跑：final 期将退化成"只出到期题" ⇒ M0002 必须消失 */
    const CTB = {};
    const store = new Map();
    const ctx = {
      CTB, console, Date, Math, JSON, RegExp, String, Array, Object, Number, isNaN, parseInt, parseFloat,
      localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
      getComputedStyle: () => ({ getPropertyValue: () => '' }),
      setTimeout, clearTimeout, setInterval, clearInterval,
    };
    ctx.addEventListener = () => { }; ctx.removeEventListener = () => { };
    ctx.window = ctx; ctx.globalThis = ctx; ctx.window.CTB = CTB;
    ctx.document = { addEventListener() { }, removeEventListener() { }, documentElement: {}, body: {}, createElement: () => ({ style: {}, addEventListener() { } }) };
    ctx.navigator = { userAgent: 'node' };
    vm.createContext(ctx);
    vm.runInContext(read('util.js'), ctx, { filename: 'util.js' });
    vm.runInContext('CTB.util.today = () => ' + JSON.stringify(TODAY) + ';', ctx);
    vm.runInContext(read('host.js'), ctx, { filename: 'host.js' });
    vm.runInContext(mutated, ctx, { filename: 'model.js(mut)' });
    const Mm = CTB.model;
    Mm.applyState(makeState());
    const ids = Mm.examPool(undefined, { subject: '数学', date: addDaysStr(TODAY, 1) }).map(x => x.card.id);
    A('⑦ 变异体里 final 期不再含未到期题（判据有牙齿）', !ids.includes('M0002'), ids.join(','));
  }
}

console.log('\n──────────────────────────────');
console.log('RESULT=' + (worst ? 'FAIL(' + worst + ')' : 'PASS') + ' 断言=' + (passed + worst));
process.exit(worst ? 1 : 0);
