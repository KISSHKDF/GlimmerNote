#!/usr/bin/env node
/**
 * neg-paper-ability-pick.cjs —— 「组卷难度按 ability 动态」的契约护栏（2026-12-10 建）
 *
 * 背景（实测）：Elo 子系统一直在算，但 `生成状态` 不往外给、前端零引用 ⇒
 *   「按孩子的水平重新组卷打印」这句产品承诺**没有落地依据**（组卷只按人工三档 difficulty 选与排）。
 *   本轮把 `elo`（卡）与 `abilities`（按学科）接进派生层，新增 `M.pickByAbility` 与 `M.paperPredict`。
 *
 * 守什么（都在真前端上跑，不是静态臆测）：
 *   ① **先验表唯一事实**：`model.js` 的 `M.ELO_PRIOR`/`M.ELO_INIT` 必须与
 *      `src\tools\_难度.mjs` 的 `initialEloOf`/`ELO_INIT` **逐值相等**（两份拷贝，机读对拍，
 *      与 `M.INTERVAL_LADDER_OK` 的既有做法同型）；
 *   ② **期望分公式同式**：`M.expectedOf(elo==ability)` 必须 = 0.5（与 `_难度.mjs` 的 `expectedScore` 对拍）；
 *   ③ 选题规则：窗口内优先 / 不足时按离中点最近补 / 学科轮转不偏科 / 去重 / 不超过 n /
 *      **卷面易→难**（预测成功率降序）/ 纯确定性（同输入两次结果全等）；
 *   ④ 能力取值顺序：按学科派生值 > 学生级 ability > ELO_INIT；
 *   ⑤ 接线：paper 有「按水平自动选题」入口且调 `M.pickByAbility`、候选来自 `M.reviewPool`（门禁单一真源）、
 *      预览给难度预估；`生成状态.mjs` 把 `elo` 与按学科能力发进状态包；
 *   ⑥ 阴性自证：把窗口关掉（lo=0,hi=1 且取"最远"）必须让③的窗口判据变红。
 *
 * 零库依赖：只读本仓源码 + vm 跑真前端 + 动态 import 工具模块。
 * 用法：node tests\neg-paper-ability-pick.cjs   退出码 0=PASS / 1=FAIL
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..');
let worst = 0, passed = 0;
function A(name, ok, detail) {
  if (ok) { passed++; console.log('[OK]   ' + name + (detail !== undefined ? '  → ' + String(detail).slice(0, 200) : '')); }
  else { worst++; console.log('[FAIL] ' + name + (detail !== undefined ? '  → ' + String(detail).slice(0, 200) : '')); }
}
const read = f => fs.readFileSync(path.join(ROOT, 'src', 'app', 'js', f), 'utf8');

function loadModel(state, modelSource) {
  const CTB = {};
  const ctx = {
    CTB, console, Date, Math, JSON, RegExp, String, Array, Object, Number, isNaN, parseInt, parseFloat,
    localStorage: { getItem: () => null, setItem() { }, removeItem() { } },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    setTimeout, clearTimeout, setInterval, clearInterval,
  };
  ctx.addEventListener = () => { }; ctx.removeEventListener = () => { };
  ctx.window = ctx; ctx.globalThis = ctx; ctx.window.CTB = CTB;
  ctx.document = { addEventListener() { }, removeEventListener() { }, documentElement: {}, body: {}, createElement: () => ({ style: {}, addEventListener() { } }) };
  ctx.navigator = { userAgent: 'node' };
  vm.createContext(ctx);
  for (const f of ['util.js', 'host.js']) vm.runInContext(read(f), ctx, { filename: f });
  vm.runInContext(modelSource || read('model.js'), ctx, { filename: 'model.js' });
  const M = CTB.model;
  if (state) M.applyState(state);
  return M;
}

/* 合成状态：一个学生，两科能力不同（数学 1700 强、英语 1400 弱），用来验"按学科取值"与"不偏科" */
const mkCard = (id, elo, extra) => Object.assign({ id, status: '在册', blindStatus: '已通过', question: 'q', stemHtml: '<p>q</p>', img: null, difficulty: '中' }, elo == null ? {} : { elo }, extra || {});
const STATE = {
  data: [{
    name: '学生A', grade: '七年级', ability: 1500,
    abilities: { 数学: 1700, 英语: 1400 },
    subjects: [
      { name: '数学', items: [
        mkCard('M0001', 1720), mkCard('M0002', 1680), mkCard('M0003', 1500),
        mkCard('M0004', 1760), mkCard('M0005', 1300),
      ] },
      { name: '英语', items: [
        mkCard('E0001', 1420), mkCard('E0002', 1380), mkCard('E0003', 1200),
      ] },
    ],
  }],
  /* ⚠ 组卷准入必须显式给 ok:true：`M.canGroup` 在 `admit` 缺该卡时会退到 `M.blindOk`
     （要求 blindStatus 在 ['已通过','已修正']），而合成卡没有盲解状态 ⇒ 池子会被门禁全部拦掉，
     用例于是"恒空"（第一版就踩了：pool=0，三条判据空转）。这是**判据自带的正向对照**。 */
  admit: {
    '学生A|M0001': { ok: true }, '学生A|M0002': { ok: true }, '学生A|M0003': { ok: true },
    '学生A|M0004': { ok: true }, '学生A|M0005': { ok: true },
    '学生A|E0001': { ok: true }, '学生A|E0002': { ok: true }, '学生A|E0003': { ok: true },
  },
  blindFresh: {
    '学生A|M0001': '有效', '学生A|M0002': '有效', '学生A|M0003': '有效',
    '学生A|M0004': '有效', '学生A|M0005': '有效',
    '学生A|E0001': '有效', '学生A|E0002': '有效', '学生A|E0003': '有效',
  }, figState: {},
};

(async () => {
  const M = loadModel(STATE);
  const SIM = await import(pathToFileURL(path.join(ROOT, 'src', 'tools', '_难度.mjs')).href);

  console.log('== ① 先验表：前端拷贝必须与 _难度.mjs 逐值相等 ==');
  {
    A('① ELO_INIT 相等', M.ELO_INIT === SIM.ELO_INIT, M.ELO_INIT + ' vs ' + SIM.ELO_INIT);
    const diffs = ['易', '中', '难', ''].filter(d => M.ELO_PRIOR[d] !== SIM.initialEloOf(d) && !(d === '' && SIM.initialEloOf('') === M.ELO_INIT));
    A('★ 易/中/难三档先验与 initialEloOf 逐值相等（漂移即红）', diffs.length === 0, diffs.join(',') || '3/3 相等');
    A('① 空档位回落 ELO_INIT（与工具同口径）', M.ELO_PRIOR[''] === undefined && M.eloOf({ difficulty: '' }) === SIM.ELO_INIT, '');
  }

  console.log('\n== ② 期望分公式与 _难度.mjs 同式 ==');
  {
    const cases = [[1500, 1500], [1700, 1500], [1300, 1500], [1750, 1650]];
    let bad = [];
    for (const [elo, ab] of cases) {
      const mine = 1 / (1 + Math.pow(10, (elo - ab) / 400));
      const tool = SIM.expectedScore(elo, ab);
      if (Math.abs(mine - tool) > 1e-12) bad.push(elo + '/' + ab);
    }
    A('★ 同一公式（逐值对拍 expectedScore）', bad.length === 0, bad.join(',') || '4/4 相等');
    /* 学生级 ability 就是 1500 ⇒ elo=1500 的卡应当 0.5 */
    const M2 = loadModel(Object.assign({}, STATE, { data: [{ name: '学生A', subjects: [{ name: '数学', items: [mkCard('X1', 1500)] }] }] }));
    A('② elo == ability ⇒ 预测 0.5', Math.abs(M2.expectedOf({ card: { id: 'X1', elo: 1500 }, subject: '数学' }) - 0.5) < 1e-12,
      M2.expectedOf({ card: { id: 'X1', elo: 1500 }, subject: '数学' }).toFixed(6));
  }

  console.log('\n== ③ 能力取值顺序：按学科 > 学生级 > ELO_INIT ==');
  {
    A('★ 数学用按学科值 1700（不是学生级 1500）', M.abilityOf('数学') === 1700, M.abilityOf('数学'));
    A('★ 英语用按学科值 1400', M.abilityOf('英语') === 1400, M.abilityOf('英语'));
    A('★ 没有该科数据时回落学生级 ability', M.abilityOf('语文') === 1500, M.abilityOf('语文'));
    const nodata = loadModel({ data: [{ name: '学生B', subjects: [{ name: '数学', items: [mkCard('Y1', 1500)] }] }], admit: {}, blindFresh: {}, figState: {} });
    A('★ 两者都没有 ⇒ ELO_INIT（不返回 NaN/undefined）', nodata.abilityOf('数学') === 1500, nodata.abilityOf('数学'));
  }

  console.log('\n== ③b 全部学生范围：缺目标学科者不能串入其他学科能力 ==');
  {
    const mixed = {
      data: [
        { name: '学生A', ability: 1600, abilities: { 数学: 1800 }, subjects: [{ name: '数学', items: [mkCard('M1001', 1800)] }] },
        { name: '学生B', ability: 1000, abilities: { 英语: 1000 }, subjects: [{ name: '英语', items: [mkCard('E1001', 1000)] }] },
      ],
      admit: { '学生A|M1001': { ok: true }, '学生B|E1001': { ok: true } },
      blindFresh: {}, figState: {},
    };
    const all = loadModel(mixed);
    all.student('全部');
    A('★ 全部范围数学均值排除没有数学数据的学生', all.abilityOf('数学') === 1800, all.abilityOf('数学'));
    const predicted = all.expectedOf({ kid: '学生A', subject: '数学', card: { id: 'M1001', elo: 1800 } });
    A('★ 按该科能力预测不受仅有英语记录的学生影响', Math.abs(predicted - 0.5) < 1e-12, predicted.toFixed(6));

    const fallback = {
      data: [
        { name: '学生A', ability: 1600, abilities: { 数学: 1800 }, subjects: [{ name: '数学', items: [mkCard('M1001', 1800)] }] },
        { name: '学生B', ability: 1000, subjects: [{ name: '数学', items: [mkCard('M1002', 1000)] }] },
      ],
      admit: { '学生A|M1001': { ok: true }, '学生B|M1002': { ok: true } },
      blindFresh: {}, figState: {},
    };
    const allWithFallback = loadModel(fallback);
    allWithFallback.student('全部');
    A('该科存在但缺按科学科估计时仍回退到学生级 ability', allWithFallback.abilityOf('数学') === 1400, allWithFallback.abilityOf('数学'));

    const source = read('model.js');
    const old = source.replace(
      /    const all = !studentName && M\.isAll\(\);\n    \/\* 全部范围不能[\s\S]*?\n    \}\);/,
      '    const pick = kids.filter(k => M.isAll() || k.name === M.student());');
    A('阴性自证：旧版未筛目标学科的实现能被构造出来', old !== source);
    if (old !== source) {
      const bad = loadModel(mixed, old);
      bad.student('全部');
      A('阴性自证：旧实现把只有英语记录者混进数学均值（1800 → 1400）', bad.abilityOf('数学') === 1400, bad.abilityOf('数学'));
      const wrongPrediction = bad.abilityOf('数学');
      A('阴性自证：污染后的范围均值低于有数学数据者的1800', wrongPrediction < 1800, wrongPrediction);
    }

    const two = loadModel(fallback); two.student('全部');
    const strong = { kid: '学生A', subject: '数学', card: mkCard('M1001', 1600) };
    const weak = { kid: '学生B', subject: '数学', card: mkCard('M1002', 1600) };
    const pStrong = two.expectedOf(strong), pWeak = two.expectedOf(weak);
    A('全部范围同一道难度按各自学科能力预测，不用混合均值', pStrong > 0.75 && pWeak < 0.04);
    const mixedPaper = two.paperPredict([strong, weak]);
    A('混合学生卷是逐题概率之和', Math.abs(mixedPaper.expected - pStrong - pWeak) < 1e-12);
    two.student('学生B');
    A('切顶栏学生不改变已有题所属学生的预测', Math.abs(two.expectedOf(strong) - pStrong) < 1e-12);
    A('显式未知学生不借当前学生能力，回退中性先验', two.abilityOf('数学', '不存在') === 1500);
    two.student('全部');
    A('全部范围缺归属回退中性1500，不猜混合均值', Math.abs(two.expectedOf({ subject: '数学', card: mkCard('X', 1500) }) - 0.5) < 1e-12);
    const oldMean = source.replace(
      "const ab = kid ? M.abilityOf(subject, kid) : (M.isAll() ? M.ELO_INIT : M.abilityOf(subject));",
      'const ab = M.abilityOf(subject);');
    A('阴性：均值旧逻辑可构造', oldMean !== source);
    const oldPredict = loadModel(fallback, oldMean); oldPredict.student('全部');
    A('阴性：均值旧逻辑抹掉不同学生的差异', Math.abs(oldPredict.expectedOf(strong) - oldPredict.expectedOf(weak)) < 1e-12);
  }

  console.log('\n== ④ 按水平选题的规则 ==');
  const pool = M.reviewPool(M.cardsOf()).cards;
  A('④ 候选池非空（判据不是空转）', pool.length === 8, 'pool=' + pool.length);
  {
    const picked = M.pickByAbility(pool, 4);
    A('★ 不超过 n', picked.length <= 4, picked.length + ' 题：' + picked.map(x => x.card.id).join(','));
    const dedup = new Set(picked.map(x => x.kid + '|' + x.card.id)).size === picked.length;
    A('★ 同一 (学生,卡号) 不重复', dedup, '');
    /* 卷面：预测成功率降序（易 → 难） */
    const scores = picked.map(x => M.expectedOf(x));
    const desc = scores.every((v, i) => i === 0 || v <= scores[i - 1] + 1e-12);
    A('★ 卷面按"易 → 难"排（预测成功率降序）', desc, scores.map(v => v.toFixed(3)).join(' '));
    /* 学科轮转：4 题里两科都应有 */
    const sjs = new Set(picked.map(x => x.subject));
    A('★ 学科轮转不偏科（数学+英语都入选）', sjs.size === 2, [...sjs].join(','));
    /* 窗口内优先：**池里所有落在窗口内的题都必须先被选中**（这才是"优先"的定义）。
       ⚠ 第一版断言写成"挑进来的多数落在窗口内（≥3/4）"，实测红 —— 但那不是实现错，
         而是**判据比规则更严**：合成池里只有 2 张题真落在 0.55–0.90（其余 elo 与能力差太远，
         预测要么 >0.90 要么 <0.55）。判据要跟着规则走，不能要求实现凭空造出窗口内的题。 */
    const allInWin = pool.filter(x => { const p = M.expectedOf(x); return p >= M.ABLE_LO && p <= M.ABLE_HI; });
    const pickedInWin = picked.filter(x => { const p = M.expectedOf(x); return p >= M.ABLE_LO && p <= M.ABLE_HI; });
    A('★ 池里所有窗口内的题都被优先选中（' + pickedInWin.length + '/' + allInWin.length + '）',
      allInWin.length > 0 && pickedInWin.length === Math.min(allInWin.length, picked.length),
      '池内窗口题 ' + allInWin.map(x => x.card.id).join(',') + ' ｜ 选中 ' + pickedInWin.map(x => x.card.id).join(','));
  }
  {
    /* 独立科目分布反例：数学有 3 道窗口内题，英语只有一道窗口外题。
       窗口内仍有名额时不能为了轮转把英语远难题挤进来。 */
    const state = {
      data: [{ name: '学生A', ability: 1500, abilities: { 数学: 1500, 英语: 1500 }, subjects: [
        { name: '数学', items: [mkCard('M1', 1400), mkCard('M2', 1420), mkCard('M3', 1440)] },
        { name: '英语', items: [mkCard('E1', 2100)] },
      ] }], admit: {}, blindFresh: {}, figState: {},
    };
    const candidates = [
      { kid: '学生A', subject: '数学', card: mkCard('M1', 1400) },
      { kid: '学生A', subject: '数学', card: mkCard('M2', 1420) },
      { kid: '学生A', subject: '数学', card: mkCard('M3', 1440) },
      { kid: '学生A', subject: '英语', card: mkCard('E1', 2100) },
    ];
    const local = loadModel(state);
    const chosen = local.pickByAbility(candidates, 2);
    A('★ 数学窗口题多于配额时，学科轮转不得让窗口外英语题挤占名额',
      chosen.length === 2 && chosen.every(x => x.subject === '数学') && chosen.every(x => {
        const p = local.expectedOf(x); return p >= local.ABLE_LO && p <= local.ABLE_HI;
      }), chosen.map(x => x.card.id).join(','));

    const modelSrc = read('model.js');
    const oldLayering = '    takeBalanced(rows.filter(r => r.inWin), want, out);\n    if (out.length < want) takeBalanced(rows.filter(r => !r.inWin), want, out);';
    const mutant = modelSrc.replace(oldLayering, '    takeBalanced(rows, want, out);');
    A('窗口优先阴性自证：真实移除分层选择实现可以构造', mutant !== modelSrc);
    if (mutant !== modelSrc) {
      const bad = loadModel(state, mutant);
      const badChosen = bad.pickByAbility(candidates, 2);
      A('阴性自证：窗口内外混层后英语窗口外题再次挤占配额',
        badChosen.some(x => x.subject === '英语') && badChosen.length === 2, badChosen.map(x => x.card.id).join(','));
    }
  }
  {
    const a = M.pickByAbility(pool, 5), b = M.pickByAbility(pool, 5);
    A('★ 确定性：同输入两次结果全等', JSON.stringify(a.map(x => x.card.id)) === JSON.stringify(b.map(x => x.card.id)), '');
    A('④ n 超过候选数 ⇒ 返回全部（不重复）', M.pickByAbility(pool, 99).length === pool.length, '');
    A('④ n=0 / 负数 ⇒ 空数组', M.pickByAbility(pool, 0).length === 0 && M.pickByAbility(pool, -3).length === 0, '');
    A('④ 小数配额向下取整，不超过n', M.pickByAbility(pool, 1.1).length === 1, '');
    A('④ 空候选 ⇒ 空数组（不抛）', M.pickByAbility([], 5).length === 0 && M.pickByAbility(null, 5).length === 0, '');
  }
  {
    /* 只给"全都不在窗口"的候选：仍要能补足（宁可偏差也不空手） */
    const far = [{ kid: '学生A', subject: '数学', card: { id: 'F1', elo: 2400 } }, { kid: '学生A', subject: '数学', card: { id: 'F2', elo: 2450 } }];
    const got = M.pickByAbility(far, 2);
    A('★ 窗口内不足时按"离中点最近"补足（不空手）', got.length === 2 && got[0].card.id === 'F1', got.map(x => x.card.id).join(','));
  }
  {
    const pr = M.paperPredict(pool.slice(0, 4));
    A('④ paperPredict 给出题数/期望/pct 且在合理范围', pr.n === 4 && pr.expected > 0 && pr.expected <= 4 && pr.pct >= 0 && pr.pct <= 100,
      JSON.stringify({ n: pr.n, e: +pr.expected.toFixed(2), pct: pr.pct }));
    A('④ 空卷预测不返回 NaN', M.paperPredict([]).pct === 0 && M.paperPredict(null).n === 0, '');
  }

  console.log('\n== ⑤ 接线 ==');
  {
    const PAPER = read('views/paper.js');
    const GEN = fs.readFileSync(path.join(ROOT, 'src', 'tools', '生成状态.mjs'), 'utf8');
    A('★ paper 有「按水平自动选题」入口且调 M.pickByAbility', /id="ppAble"/.test(PAPER) && /M\.pickByAbility\(/.test(PAPER), '');
    A('★ 候选取自 M.reviewPool（门禁单一真源，不在视图里自己过滤）',
      /M\.reviewPool\(M\.cardsOf\(\)\)\.cards/.test(PAPER), '');
    A('★ 视图里不自己算难度（不出现 10\^ 或 400 的期望分实现）',
      !/Math\.pow\(10,\s*\(/.test(PAPER), '');
    A('★ 预览给出难度预估（读 M.paperPredict）', /M\.paperPredict\(refs\)/.test(PAPER) && /难度预估/.test(PAPER), '');
    A('★ 复原卷（fromBatch）不做预测（已做完的卷再预测无意义）', /fromBatch \? '' : \(function \(\)/.test(PAPER), '');
    A('★ 生成状态把卡 elo 发进状态包', /o\.elo = Number\.isFinite\(c\.elo\)/.test(GEN), '');
    A('★ 生成状态把按学科能力发进状态包', /bucket\.abilities = Object\.assign/.test(GEN), '');
    A('★ 工具侧真的产出 abilityBySubject（派生字段）', /index\.abilityBySubject\[sj\]/.test(fs.readFileSync(path.join(ROOT, 'src', 'tools', '_难度.mjs'), 'utf8')), '');
  }

  console.log('\n== ⑥ 阴性自证：掏空窗口优先必须让④的窗口判据变红 ==');
  {
    /* 上一版只把 lo/hi 改成异常值，测试的是参数，不是生产窗口优先分支。
       上面的真实变异直接掏掉窗口内/外分层并证明跨学科负例恢复。 */
    const current = read('model.js');
    A('⑥ 判据锚点仍直接检查生产源码窗口分层',
      /rows\.filter\(r => r\.inWin\)/.test(current) && /rows\.filter\(r => !r\.inWin\)/.test(current));
  }

  console.log('\n──────────────────────────────');
  console.log('RESULT=' + (worst ? 'FAIL(' + worst + ')' : 'PASS') + ' 断言=' + (passed + worst));
  process.exit(worst ? 1 : 0);
})().catch(e => { console.error('用例自身异常：' + (e && e.stack || e)); process.exit(1); });
