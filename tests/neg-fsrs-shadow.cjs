#!/usr/bin/env node
/**
 * neg-fsrs-shadow.cjs —— FSRS 影子估计（`src\tools\_fsrs.mjs`）的契约与不变量护栏
 * （2026-12-10 建，W-3）
 *
 * 守什么：新模块是**影子模式**（只算"今天还记得的概率"，**不参与任何排期**）。
 *   影子模式最容易犯的两类错，正是本用例要钉死的：
 *     ① **偷偷改了行为** —— 一旦有人把 `_fsrs.mjs` 接进 `nextDue`/`intervalOf`/组卷池，
 *        用户看见的复习日就会在无提示的情况下变掉。本用例断言 `_标记复习.mjs` 与
 *        `model.js` 的排期判据**没有**引用 `_fsrs`（静态），且 `_fsrs.mjs` 自身不写盘、不读时钟。
 *     ② **算错了还没人发现** —— 用**公式原文里的恒等式**做对拍（不是自证自）：
 *        · R(S, S) = 0.9（原文："factor = 0.9^(-1/w20) - 1 to ensure R(S,S) = 90%"）
 *        · R(0, S) = 1
 *        · 初始稳定性 S₀(G) = w[G-1]、初始难度 D₀(G) = w4 - e^(w5(G-1)) + 1
 *        · 通过档稳定性不得下降（原文："SInc is always greater than or equal to 1 if successful"）
 *        · 答错后稳定性不得高于答错前（原文："post-lapse stability can never be greater"）
 *
 * 另有：空历史 ⇒ null（不是 {S:0,R:0}）、非法日期 ⇒ 抛（不返回 NaN）、确定性（同输入同输出）。
 *
 * 零库依赖：只读本仓源码 + 动态 import 真模块（不碰真库、不需要 exe）。
 * 用法：node tests\neg-fsrs-shadow.cjs   退出码 0=PASS / 1=FAIL
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..');
let worst = 0, passed = 0;
function A(name, ok, detail) {
  if (ok) { passed++; console.log('[OK]   ' + name + (detail !== undefined ? '  → ' + String(detail).slice(0, 200) : '')); }
  else { worst++; console.log('[FAIL] ' + name + (detail !== undefined ? '  → ' + String(detail).slice(0, 200) : '')); }
}
const readSrc = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

(async () => {
  const F = await import(pathToFileURL(path.join(ROOT, 'src', 'tools', '_fsrs.mjs')).href);
  const W = F.FSRS6_W;
  A('模块可加载且导出齐全',
    typeof F.fsrsStateOf === 'function' && typeof F.retrievability === 'function' &&
    Array.isArray(W) && W.length === 21, 'export=' + Object.keys(F).length + ' w.length=' + (W || []).length);

  /* ---------- ① 权重与原文逐字一致 ---------- */
  console.log('\n══ ① FSRS-6 默认权重与公式原文逐字一致（21 个）══');
  {
    const ORIG = [0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666,
      0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542];
    A('★ 21 个权重逐个相等（改动即红）',
      ORIG.length === W.length && ORIG.every((v, i) => v === W[i]),
      ORIG.every((v, i) => v === W[i]) ? '21/21 相等' : '不一致：' + W.find((v, i) => v !== ORIG[i]));
  }

  /* ---------- ② 遗忘曲线不变量（原文恒等式对拍）---------- */
  console.log('\n══ ② 遗忘曲线：R(S,S)=0.9 / R(0,S)=1（原文恒等式对拍）══');
  {
    const Ss = [0.5, 1, 2.3065, 7, 30, 365];
    let bad = [];
    for (const S of Ss) {
      const r = F.retrievability(S, S);
      /* 浮点容差 1e-9：这是数学恒等式，不是经验值 */
      if (Math.abs(r - 0.9) > 1e-9) bad.push('S=' + S + ' → ' + r);
    }
    A('★ R(S,S) 恒等于 0.9（原文 "to ensure R(S,S) = 90%"）', bad.length === 0, bad.join(' | ') || Ss.length + '/' + Ss.length);
    A('★ R(0,S) 恒等于 1（刚复习完还记得）', Ss.every(S => F.retrievability(0, S) === 1), '');
    A('★ R 随 t 单调递减（间隔越久越可能忘）',
      [1, 2, 5, 10, 30].every((t, i, arr) => i === 0 || F.retrievability(t, 7) < F.retrievability(arr[i - 1], 7)),
      [1, 2, 5, 10, 30].map(t => t + 'd:' + F.retrievability(t, 7).toFixed(4)).join(' '));
    A('非法输入返回 null（不返回 NaN）',
      F.retrievability(NaN, 7) === null && F.retrievability(1, 0) === null && F.retrievability(1, -3) === null, '');
  }

  /* ---------- ③ 初始状态与原文公式一致 ---------- */
  console.log('\n══ ③ 初始稳定性/难度与原文公式一致 ══');
  {
    const ok = [1, 2, 3, 4].every(G => F.initStability(G) === W[G - 1]);
    A('★ S₀(G) = w[G-1]（原文 "S₀(G)=w_{G-1}"）', ok,
      [1, 2, 3, 4].map(G => G + ':' + F.initStability(G)).join(' '));
    const dOk = [1, 2, 3, 4].every(G => {
      const want = Math.max(1, Math.min(10, W[4] - Math.exp(W[5] * (G - 1)) + 1));
      return Math.abs(F.initDifficulty(G) - want) < 1e-12;
    });
    A('★ D₀(G) = w4 - e^(w5(G-1)) + 1（clamp 到 [1,10]）', dOk,
      [1, 2, 3, 4].map(G => G + ':' + F.initDifficulty(G).toFixed(4)).join(' '));
    A('难度始终落在 [1,10]',
      [0, 1, 2, 3, 4, 9].every(G => { const d = F.initDifficulty(G); return d >= 1 && d <= 10; }), '');
  }

  /* ---------- ④ 稳定性更新的两条方向性不变量 ---------- */
  console.log('\n══ ④ 稳定性更新：通过档不降 / 答错档不升（原文不变量）══');
  {
    const cases = [[2, 5, 0.9], [5, 10, 0.8], [8, 20, 0.7], [3, 2, 0.95]];
    const recallOk = cases.every(([D, S, R]) => [2, 3].every(G => {
      const ns = F.nextRecallStability(D, S, R, G);
      return ns != null && ns >= S - 1e-12;
    }));
    A('★ 通过档（Hard/Good）新稳定性 ≥ 原稳定性（原文 "SInc ≥ 1 if successful"）', recallOk, '');
    const forgetOk = cases.every(([D, S, R]) => {
      const ns = F.nextForgetStability(D, S, R);
      return ns != null && ns <= S + 1e-12;
    });
    A('★ 答错后新稳定性 ≤ 原稳定性（原文 "post-lapse stability can never be greater"）', forgetOk, '');
    A('Easy 增益 > Good 增益（w16 只对 Easy 生效）',
      F.nextRecallStability(5, 10, 0.8, 4) > F.nextRecallStability(5, 10, 0.8, 3), '');
    A('Hard 增益 < Good 增益（w15 只对 Hard 生效）',
      F.nextRecallStability(5, 10, 0.8, 2) < F.nextRecallStability(5, 10, 0.8, 3), '');
    A('同日复习：G≥2 时稳定性不降', [2, 3].every(G => F.nextShortTermStability(10, G) >= 10), '');
  }

  /* ---------- ⑤ 端到端影子状态 ---------- */
  console.log('\n══ ⑤ fsrsStateOf：空历史/单条/多条/确定性 ══');
  {
    A('★ 空数组 ⇒ null（不是 {S:0,R:0}，那会被读成"记住了 0%"）', F.fsrsStateOf([], '2026-12-10') === null, '');
    A('★ 非数组/脏数据 ⇒ null 或忽略脏元素不崩',
      F.fsrsStateOf(null, '2026-12-10') === null && F.fsrsStateOf([null, undefined], '2026-12-10') === null, '');

    const one = F.fsrsStateOf([{ date: '2026-12-10', result: '对' }], '2026-12-10');
    A('★ 单条「对」⇒ S = w2（G=3 ⇒ w[G-1]）、R = 1（当天）',
      !!one && Math.abs(one.S - W[2]) < 1e-12 && one.R === 1 && one.n === 1,
      one && JSON.stringify({ S: one.S, R: one.R, n: one.n }));

    const hist = [
      { date: '2026-11-01', result: '错' },
      { date: '2026-11-08', result: '对' },
      { date: '2026-11-20', result: '半对' },
      { date: '2026-12-01', result: '对' },
    ];
    const st = F.fsrsStateOf(hist, '2026-12-10');
    A('★ 四条历史 ⇒ 状态齐备且数值有限',
      !!st && Number.isFinite(st.S) && Number.isFinite(st.D) && Number.isFinite(st.R) &&
      st.n === 4 && st.lastDate === '2026-12-01',
      st && JSON.stringify({ S: +st.S.toFixed(4), D: +st.D.toFixed(4), R: +st.R.toFixed(4), n: st.n }));
    A('★ R 落在 (0,1] 内', !!st && st.R > 0 && st.R <= 1, st && st.R.toFixed(4));
    A('★ 距上次复习天数按日期算（2026-12-01 → 2026-12-10 = 9 天）',
      !!st && Math.abs(st.elapsedDays - 9) < 1e-12, st && st.elapsedDays);
    const st2 = F.fsrsStateOf(hist, '2026-12-10');
    A('★ 确定性：同输入两次结果全等',
      !!st && JSON.stringify(st) === JSON.stringify(st2), '');
    A('★ 乱序输入与有序输入结果相同（内部先按日期排序）',
      !!st && JSON.stringify(st) === JSON.stringify(F.fsrsStateOf(hist.slice().reverse(), '2026-12-10')), '');

    /* 越久没复习 ⇒ R 越低（同一条历史，只把基准日往后推） */
    const r10 = F.fsrsStateOf(hist, '2026-12-10').R;
    const r30 = F.fsrsStateOf(hist, '2026-12-30').R;
    A('★ 基准日越晚 R 越低（间隔效应）', r30 < r10, 'R(12-10)=' + r10.toFixed(4) + ' R(12-30)=' + r30.toFixed(4));

    /* 连续「对」⇒ S 单调增 */
    const seq = [];
    let prevS = 0, mono = true;
    for (let i = 1; i <= 5; i++) {
      seq.push({ date: '2026-11-0' + i, result: '对' });
      const s = F.fsrsStateOf(seq.slice(), '2026-11-0' + i);
      if (i > 1 && !(s.S > prevS)) mono = false;
      prevS = s.S;
    }
    A('★ 连续「对」⇒ 稳定性单调增（答对让记忆更牢）', mono, '末次 S=' + prevS.toFixed(4));
  }

  /* ---------- ⑥ 非法日期必须响亮抛错 ---------- */
  console.log('\n══ ⑥ 日期纪律：非法一律抛，不返回 NaN ══');
  {
    const throws = (fn) => { try { fn(); return false; } catch (e) { return true; } };
    A('★ 卡上日期非法（2026-13-45）⇒ 抛', throws(() => F.fsrsStateOf([{ date: '2026-13-45', result: '对' }], '2026-12-10')), '');
    A('★ 卡上日期非法（2026-02-30）⇒ 抛（JS 会静默进位，必须拒绝）', throws(() => F.fsrsStateOf([{ date: '2026-02-30', result: '对' }], '2026-12-10')), '');
    A('★ 基准日非法 ⇒ 抛', throws(() => F.fsrsStateOf([{ date: '2026-12-01', result: '对' }], '2026/12/10')), '');
    A('★ 未知判分结果按 Again（最保守，不夸大记忆）',
      F.gradeOf('对') === 3 && F.gradeOf('半对') === 2 && F.gradeOf('错') === 1 && F.gradeOf('莫名其妙') === 1, '');
  }

  /* ---------- ⑦ 影子模式：绝不参与排期（静态）---------- */
  console.log('\n══ ⑦ 影子模式：没有被接进任何排期链路（静态）══');
  {
    const MARK = readSrc('src/tools/_标记复习.mjs');
    const MODEL = readSrc('src/app/js/model.js');
    A('★ `_标记复习.mjs` 没有引用 _fsrs（否则复习日会被它悄悄改掉）',
      !/_fsrs/.test(MARK), (MARK.match(/^.*_fsrs.*$/m) || ['未引用'])[0].slice(0, 100));
    A('★ `model.js`（dueInfo/reviewPool 的派生层）没有引用 _fsrs',
      !/_fsrs|fsrsStateOf/.test(MODEL), '');
    const FSRSSRC = readSrc('src/tools/_fsrs.mjs');
    A('★ 模块自身不写盘（没有 writeFile/mkdir/writeJson 等副作用）',
      !/writeFile|writeJson|mkdirSync|appendFile|createWriteStream/.test(FSRSSRC.replace(/\/\*[\s\S]*?\*\//g, '')), '');
    A('★ 模块自身不取时钟（不读 new Date，基准日由调用方给 —— 便于对拍）',
      !/new Date\(\)/.test(FSRSSRC.replace(/\/\*[\s\S]*?\*\//g, '')), '');
    A('★ 模块不含任何网络调用', !/\bfetch\(|https?:\/\//.test(FSRSSRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/https?:\/\/\S+/g, '')), '');
  }

  console.log('\n──────────────────────────────');
  console.log('RESULT=' + (worst ? 'FAIL(' + worst + ')' : 'PASS') + ' 断言=' + (passed + worst));
  process.exit(worst ? 1 : 0);
})().catch(e => { console.error('用例自身异常：' + (e && e.stack || e)); process.exit(1); });
