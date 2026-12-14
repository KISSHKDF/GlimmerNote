#!/usr/bin/env node
/**
 * 阴性用例（2026-12-01）：「到期」与「在册」在三个界面各报各的。
 *
 * 缺陷（修前）：同库三个到期数，用户无法互相印证 ⇒ 看起来像数据在丢。
 *   实测（真库 662 张卡，2026-12-01）：
 *     统计页 stats.js  = 86   （账面到期：只排除已归档）
 *     复习流 reviewPool = 34   （到期且现在就能练：再排除已掌握、准入不过）
 *     题库筛选「状态=到期」= 20 （再排除「复习中·待批改」—— 那是互斥划分）
 *   另有：在册数状态条写 662（含已归档）、首页写 655 ⇒ 同屏两个数。
 *
 * 修法：
 *   ① `M.dueBuckets` 是**唯一口径真源**（model.js），各界面报数从这里取；
 *   ② 三处**口径不同是设计**（账面到期 / 可练到期 / 互斥划分），
 *      但界面必须**说清自己报的是哪一个 + 差额去哪了**；
 *   ③ `M.inBookCount` 是「在册」的唯一口径（不含已归档），状态条与首页共用。
 *
 * 本用例覆盖：
 *   A 合成库上复算三个口径的数（差额 = 已掌握 + 准入阻塞 + 等批改），含阻塞且待批改；
 *   B 三个界面模板里的到期数**都来自 dueBuckets**，不再各数一遍（源码静态断言）；
 *   C 界面必须写出差额说明（否则用户仍会以为数据在丢）；
 *   D 在册数口径统一（状态条与首页都用 inBookCount）；
 *   E 阴性自证：把 model.js 的 dueBuckets 掏成"各算各的" ⇒ 断言必须红。
 *
 * 全部数据在内存合成；不读取用户库、不起浏览器/服务端、不写任何文件。
 * 用法：node tests\neg-due-counts-converge.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
let worst = 0, passed = 0;
const A = (n, ok, d) => { passed++; console.log(`${ok ? '[OK]  ' : '[FAIL]'} ${n}${d !== undefined ? '  → ' + String(d).slice(0, 240) : ''}`); if (!ok) worst++; };
const read = f => fs.readFileSync(path.join(ROOT, 'src', 'app', 'js', f), 'utf8');

/* ---------- 合成状态包：刻意造出三类桶 ---------- */
/* ⚠ 用**真实今天**算相对日期：`M.dueInfo` 走的是真 `U.today()`（真实系统日期），
   合成库若写死某个日期，"逾期 N 天"会随跑的那天漂移（今天 12-02 时就变成 2 天了）。
   ⇒ 合成数据按「今天往前推 N 天」造 ⇒ 逾期天数恒定。 */
/* ⚠ 必须用**本地日期**（不能用 toISOString —— 那是 UTC）：
   `U.today()` 走的是 `U.dstr(new Date())`（本地时区），本机在 UTC+8；
   凌晨跑时 UTC 日期比本地日期**慢一天** ⇒ 逾期天数凭空 +1。 */
function localDay(offsetDays) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const p2 = (x) => String(x).padStart(2, '0');
  return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
}
const dayAgo = (n) => localDay(-n);
const dayAhead = (n) => localDay(n);
function mkCard(id, over) {
  return Object.assign({
    id, status: '在册', subject: '数学', question: 'q', stemHtml: '<p>q</p>', img: null,
    reviewStatus: '未复习', reviewCount: 0, passStreak: 0, nextDue: '', masteredAt: null,
    causeConfirmed: true, kpoints: [],
    /* ⚠ blindStatus 必须给 '已通过'：合成卡若留空，`M.blindCls` 返回 {ok:null}（未知态，
       **不是通过**）⇒ `canGroup` 全拒 ⇒ `reviewPool` 的 cards/due 全为 0 ⇒ 测的就不是口径而是准入。
       这正是"未知 ≠ 通过"那条铁律在起作用，不是实现缺陷。 */
    blindStatus: '已通过',
  }, over || {});
}
function buildState() {
  const cards = [
    mkCard('D01', { nextDue: dayAgo(1) }),                                    // 到期·可练
    mkCard('D02', { nextDue: dayAgo(1) }),                                    // 到期·可练
    mkCard('D03', { nextDue: dayAgo(1) }),                                    // 到期·可练
    mkCard('M01', { nextDue: dayAgo(1), reviewStatus: '已掌握' }),            // 到期·已掌握
    mkCard('M02', { nextDue: dayAgo(1), reviewStatus: '已掌握' }),            // 到期·已掌握
    mkCard('P01', { nextDue: dayAgo(1), reviewStatus: '复习中·待批改' }),     // 到期·等批改
    mkCard('F01', { nextDue: dayAhead(4) }),                                    // 未到期
    mkCard('N01', { nextDue: '' }),                                               // 未复习
    mkCard('A01', { nextDue: dayAgo(1), status: '已归档' }),                  // 已归档
    mkCard('B01', { nextDue: dayAgo(1), blindStatus: '未盲解' }),             // 到期·盲解阻塞
    mkCard('B02', { nextDue: dayAgo(1), reviewStatus: '复习中·待批改' }),      // 到期·准入阻塞且待批改
    mkCard('B03', { nextDue: dayAhead(2) }),                                 // 非到期·准入阻塞
  ];
  const items = cards;
  /* 最新运行状态要求每张卡都显式带准入结果与盲解新鲜度；缺失不是通过。 */
  const admit = Object.fromEntries(cards.map(c => {
    const blocked = ['B01', 'B02', 'B03'].includes(c.id);
    return ['甲生|' + c.id, { ok: !blocked, why: blocked ? '合成门禁阻塞' : '' }];
  }));
  const blindFresh = Object.fromEntries(cards.map(c => [
    '甲生|' + c.id, c.blindStatus === '已通过' ? '有效' : '待双路'
  ]));
  return {
    data: [{ name: '甲生', subjects: [{ name: '数学', items }] }],
    admit, blindFresh, figState: {},
    pending: { items: [] },
  };
}

function makeEnv(state, source = read('model.js')) {
  const CTB = { host: { mode: 'shell', root: 'https://fixture.invalid/' } };
  const ctx = {
    CTB, console, setTimeout, clearTimeout, setInterval, clearInterval, Date, Math, JSON, Promise,
    localStorage: { getItem: () => null, setItem() { }, removeItem() { } },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
  };
  ctx.window = ctx; ctx.globalThis = ctx; ctx.window.CTB = CTB;
  ctx.document = { addEventListener() { }, removeEventListener() { }, documentElement: {}, body: {}, createElement: () => ({ style: {}, addEventListener() { }, appendChild() { } }) };
  vm.createContext(ctx);
  vm.runInContext(read('util.js'), ctx, { filename: 'util.js' });
  vm.runInContext(source, ctx, { filename: 'model.js' });
  const M = CTB.model;
  M.applyState(state);
  return { M, CTB };
}

console.log('== A · 合成库上复算三个口径 ==');
{
  const env = makeEnv(buildState());
  const M = env.M;
  const b = M.dueBuckets(M.cardsOf());
   /* 合成库预期：账面到期 = D01/D02/D03/M01/M02/P01/B01/B02 = 8（不含已归档 A01）
     复习流到期池（duePool，含等批改，因为 reviewPool 不排除它）= D01/D02/D03/P01 = 4
     现在就能练（duePractice，扣掉等批改）= D01/D02/D03 = 3
      已掌握待清 = 2；可练等批改 = 1；到期准入阻塞 = 2；已归档 = 1；在册 = 11 */
  A('A1 账面到期 = 8（含已掌握、待批改与准入阻塞）', b.dueAll === 8, 'dueAll=' + b.dueAll);
  A('★ A2 复习流到期池 = 4（含等批改，与 reviewPool 同源）', b.duePool === 4, 'duePool=' + b.duePool);
  A('★ A3 现在就能练 = 3（扣掉等批改）', b.duePractice === 3, 'duePractice=' + b.duePractice);
  A('A4 到期但已掌握 = 2', b.dueMastered === 2, 'dueMastered=' + b.dueMastered);
  A('A5 到期且等批改 = 1', b.duePending === 1, 'duePending=' + b.duePending);
  A('★ A6 账面到期 = 现在可练 + 已掌握 + 可练等批改 + 准入阻塞',
    b.dueAll === b.duePractice + b.dueMastered + b.duePending + b.dueBlocked,
    `${b.dueAll} vs ${b.duePractice}+${b.dueMastered}+${b.duePending}+${b.dueBlocked}`);
  A('★ A7 复习流口径 = 现在就能练 + 等批改', b.duePool === b.duePractice + b.duePending,
    `${b.duePool} vs ${b.duePractice}+${b.duePending}`);
  A('A8 在册 = 11（不含已归档）', b.inBook === 11, 'inBook=' + b.inBook);
  A('A9 已归档 = 1', b.archived === 1, 'archived=' + b.archived);
  A('★ A10 inBookCount 与 dueBuckets.inBook 一致（同一口径）', M.inBookCount() === b.inBook,
    M.inBookCount() + ' vs ' + b.inBook);
  /* ⚠ 逾期天数：合成库的到期日是 2026-11-30，今天 2026-12-01 ⇒ 逾期 1 天。
     `overdueMax` 取自 `pool.due`（复习流口径，含等批改那批）⇒ 也是 1 天。 */
  A('A11 最长逾期天数取自复习流到期池（到期日=昨天 ⇒ 逾期 1 天）', b.overdueMax === 1, 'overdueMax=' + b.overdueMax);
  A('A12 到期准入阻塞含被拦的待批改题，不含未来阻塞题', b.dueBlocked === 2 && b.blocked === 3, JSON.stringify(b));
  A('A13 待批改总量保留准入阻塞题，可练到期待批改另计', b.pendingReview === 2 && b.duePending === 1, JSON.stringify(b));
  const ready = M.reviewPool().due.filter(x => x.card.reviewStatus !== '复习中·待批改');
  A('A14 现在可练数与真实复习池扣掉待批改后的集合一致', b.duePractice === ready.length, 'ready=' + ready.length);
}

console.log('\n== B · 三个界面都从 dueBuckets 取数（不再各数一遍）==');
{
  const dash = read('views/dash.js');
  const stats = read('views/stats.js');
  const bank = read('views/bank.js');
  const model = read('model.js');

  A('★ B1 model.js 提供唯一口径真源 M.dueBuckets', /M\.dueBuckets\s*=\s*function/.test(model), '');
  A('★ B2 model.js 提供唯一「在册」口径 M.inBookCount', /M\.inBookCount\s*=\s*function/.test(model), '');
  A('★ B3 首页到期数走 dueBuckets', /dueB\s*=\s*M\.dueBuckets\(/.test(dash), '');
  A('★ B4 统计页走 dueBuckets', /dueB\s*=\s*M\.dueBuckets\(/.test(stats), '');
  A('★ B5 题库页走 dueBuckets', /M\.dueBuckets\(M\.cardsOf\(\)\)/.test(bank), '');

  /* 负向：各界面不得自己再数一遍「到期」 */
  const selfCount = [];
  if (/const\s+due\s*=\s*(?!pool\.due\.length|M\.dueBuckets)/.test(dash) && !/dueB/.test(dash)) selfCount.push('dash.js');
  if (/for\s*\(const x of inBook\)\s*\{[\s\S]{0,200}?if\s*\(d\.code === 'due'\)\s*due\+\+/.test(stats) && !/dueB/.test(stats)) selfCount.push('stats.js');
  A('★ B6 三个界面都不再自己数到期（否则又会分叉）', selfCount.length === 0, selfCount.join(','));

  /* 状态条与首页的「在册」 */
  const shelljs = read('shell.js');
  A('★ B7 状态条在册数走 inBookCount', /M\.inBookCount\(\)/.test(shelljs), '');
  A('★ B8 状态条不再直接用 M.cards.length 当在册数',
    !/在册 <b class="num">'\s*\+\s*M\.cards\.length/.test(shelljs), '');
}

console.log('\n== C · 界面必须说清差额去向 ==');
{
  const dash = read('views/dash.js');
  const stats = read('views/stats.js');
  const bank = read('views/bank.js');
  A('★ C1 首页写明「已掌握待清 / 等批改」的差额', /dueMastered/.test(dash) && /duePending/.test(dash), '');
  A('★ C2 统计页写明可练到期与差额', /duePractice/.test(stats) && /dueMastered/.test(stats), '');
  A('★ C3 题库页解释「状态筛选是互斥划分」', /互斥划分/.test(bank), '');
  A('C4 题库页把差额写进筛选台（stateGapNote 被调用）', /stateGapNote\(\)/.test(bank), '');
}

console.log('\n== D · 阴性自证：判据必须真的会红 ==');
{
  const model = read('model.js');
  /* 变异：让「已掌握待清」那桶**不计数**（dueMastered 恒 0）
     ⇒ 账面到期 6 就没法拆成「现在就能练 + 已掌握待清 + 等批改」⇒ A6 恒等式破。
     ⚠ 锚点是 `b.dueMastered++;` —— 把「已掌握」那一桶的计数去掉（继续往下走，让它落进 duePractice）。
        这正是"各算各的"最典型的形态：到期数被算进了可练桶。 */
  const broken = model.replace(
    /b\.dueMastered\+\+; continue;/,
    'continue;');
  A('D1 掏得动（锚点匹配）', broken !== model, broken === model ? '锚点没匹配——用例与实现脱钩' : '已构造坏版本');
  if (broken !== model) {
    const CTB = { host: { mode: 'shell' } };
    const ctx = {
      CTB, console, setTimeout, clearTimeout, Date, Math, JSON, Promise,
      localStorage: { getItem: () => null, setItem() { }, removeItem() { } },
      getComputedStyle: () => ({ getPropertyValue: () => '' }),
    };
    ctx.window = ctx; ctx.globalThis = ctx; ctx.window.CTB = CTB;
    ctx.document = { addEventListener() { }, removeEventListener() { }, documentElement: {}, body: {}, createElement: () => ({ style: {}, addEventListener() { }, appendChild() { } }) };
    vm.createContext(ctx);
    vm.runInContext(read('util.js'), ctx, { filename: 'util.js' });
    vm.runInContext(broken, ctx, { filename: 'model.js' });
    const M2 = CTB.model;
    M2.applyState(buildState());
    const b2 = M2.dueBuckets(M2.cardsOf());
    const converged = b2.dueAll === b2.duePractice + b2.dueMastered + b2.duePending + b2.dueBlocked;
    A('★★ D2 坏版本下三个数不再互相印证（= A6 判据会红）', !converged,
      `${b2.dueAll} vs ${b2.duePractice}+${b2.dueMastered}+${b2.duePending}+${b2.dueBlocked}`);
  }
  /* 变异2：把「等批改」那一桶去掉（duePending 恒 0）⇒ 「复习流口径 = 现在就能练 + 等批改」这条恒等式破。 */
  {
    const model2 = read('model.js');
    const broken2 = model2.replace(
      /if \(c\.reviewStatus === '复习中·待批改'\) \{ b\.duePending\+\+; continue; \}/,
      "if (c.reviewStatus === '复习中·待批改') { continue; }");
    A('D3 掏得动（锚点匹配）', broken2 !== model2, broken2 === model2 ? '锚点没匹配——用例与实现脱钩' : '已构造坏版本');
    if (broken2 !== model2) {
      const CTB = { host: { mode: 'shell' } };
      const ctx = {
        CTB, console, setTimeout, clearTimeout, Date, Math, JSON, Promise,
        localStorage: { getItem: () => null, setItem() { }, removeItem() { } },
        getComputedStyle: () => ({ getPropertyValue: () => '' }),
      };
      ctx.window = ctx; ctx.globalThis = ctx; ctx.window.CTB = CTB;
      ctx.document = { addEventListener() { }, removeEventListener() { }, documentElement: {}, body: {}, createElement: () => ({ style: {}, addEventListener() { }, appendChild() { } }) };
      vm.createContext(ctx);
      vm.runInContext(read('util.js'), ctx, { filename: 'util.js' });
      vm.runInContext(broken2, ctx, { filename: 'model.js' });
      const M3 = CTB.model;
      M3.applyState(buildState());
      const b3 = M3.dueBuckets(M3.cardsOf());
      A('★★ D4 坏版本下「复习流口径 ≠ 现在就能练 + 等批改」（= A7 判据会红）',
        b3.duePool !== b3.duePractice + b3.duePending,
        `${b3.duePool} vs ${b3.duePractice}+${b3.duePending}`);
    }
  }
  const oldBlocked = model.replace('      if (!M.canGroup(c)) { b.dueBlocked++; continue; }', '');
  A('D8 准入阻塞旧行为锚点可唯一移除', oldBlocked !== model && model.split('      if (!M.canGroup(c)) { b.dueBlocked++; continue; }').length === 2);
  if (oldBlocked !== model) {
    const old = makeEnv(buildState(), oldBlocked).M;
    const counts = old.dueBuckets();
    const ready = old.reviewPool().due.filter(x => x.card.reviewStatus !== '复习中·待批改').length;
    A('D9 旧行为虚报现在可练且把准入阻塞待批改混入可练等批改', counts.duePractice > ready && counts.duePending === 2, JSON.stringify(counts));
    A('D10 旧行为破坏复习池口径恒等式', counts.duePool !== counts.duePractice + counts.duePending, JSON.stringify(counts));
  }
  /* 变异3：把状态条的 inBookCount 换回 M.cards.length */
  const shelljs = read('shell.js');
  const brokenShell = shelljs.replace(/const inBookN = M\.inBookCount\(\);/, 'const inBookN = M.cards.length;');
  A('D5 掏得动状态条锚点', brokenShell !== shelljs, brokenShell === shelljs ? '锚点没匹配' : '已构造坏版本');
  if (brokenShell !== shelljs) {
    /* B7 的判据是「状态条用 inBookCount」⇒ 变异后应当**不满足** ⇒ 判据会红。
       这里直接验证"变异体确实让 B7 判据不成立"（= 自证有效），而不是复述它。 */
    const b7Holds = /const inBookN = M\.inBookCount\(\);/.test(brokenShell);
    A('★★ D6 坏版本下 B7 判据确实不成立（= B7 会红）', !b7Holds,
      'inBookCount 仍在坏版本里 = ' + b7Holds);
    A('★ D7 坏版本确实改成了 M.cards.length（含已归档的老口径）',
      /const inBookN = M\.cards\.length;/.test(brokenShell), '');
  }
}

console.log('\n──────────────────────────────');
console.log(worst === 0 ? 'RESULT=PASS 断言=' + passed : 'RESULT=FAIL 断言=' + passed + ' 失败=' + worst);
process.exit(worst === 0 ? 0 : 1);
