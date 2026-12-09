/**
 * 拾光小册 · FSRS 影子估计（**零副作用**纯函数模块，2026-12-10 立，W-3）
 *
 * 为什么要有：本仓的复习排期是**固定阶梯**（`_标记复习.mjs` 的 `intervalOf`：错 1 天 < 半对 3 天
 * < 对 7 天起步，连对 2 次即「已掌握」出池），比 SM-2 还简单。外部调研把 FSRS 列为
 * 「最值得吸收的算法升级」（Anki 官方 FAQ 明说 24.06.3 起优化器**不再要求** 1000 条复习记录，
 * 且「只用 Again 与 Good 两档也工作良好」——正是我们「题量小、只有 对/半对/错 三档」的形态）。
 *
 * ⚠ **本模块只算不用（影子模式）**：它产出"按记忆模型估计，这张卡今天还记得的概率多大"，
 *   但**绝不参与**任何排期决策 —— 不改 `nextDue`、不改 `M.dueInfo`、不改 `intervalOf`、
 *   不改组卷池、不改「已掌握」判定。这是有意的第一步：先把估计值与真实复习记录对齐一段时间，
 *   确认它的输出与本仓口径不矛盾，再谈替换排期（那需要 schema 迁移 + 历史重放，必须单独一轮）。
 *
 * 公式真源（2026-12-10 逐行核对原文，**不是二手摘要**）：
 *   The Algorithm · open-spaced-repetition/awesome-fsrs wiki
 *   https://github.com/open-spaced-repetition/awesome-fsrs/wiki/The-Algorithm
 *   · 遗忘曲线（FSRS-6，可训练衰减 w20）：
 *       R(t,S) = (1 + factor · t/S)^(-w20)，其中 factor = 0.9^(-1/w20) - 1
 *       ⇒ 恒等式 R(S,S) = 0.9（原文："to ensure R(S,S) = 90%"）
 *   · 初始稳定性（FSRS v4 起沿用）：S₀(G) = w[G-1]
 *   · 初始难度（FSRS-5/6）：D₀(G) = w4 - e^(w5·(G-1)) + 1
 *   · 复习后的难度：ΔD = -w6·(G-3)；D' = D + ΔD·(10-D)/9；再向 D₀(4) 回归：D'' = w7·D₀(4) + (1-w7)·D'
 *   · 答对后的稳定性（FSRS v4/5/6 同构）：
 *       S'ᵣ = S · ( e^w8 · (11-D) · S^(-w9) · (e^(w10·(1-R)) - 1) · H(G) + 1 )
 *       其中 H(G)= w15 若 G=2（Hard），= w16 若 G=4（Easy），否则 1
 *   · 答错后的稳定性：S'𝒻 = w11 · D^(-w12) · ((S+1)^w13 - 1) · e^(w14·(1-R))
 *       并取 min(S, S'𝒻) —— 原文："post-lapse stability can never be greater than stability before the lapse"
 *   · 同日复习（FSRS-6 新增）：S' = S · e^(w17·(G-3+w18)) · S^(-w19)，且要求 G≥2 时 SInc ≥ 1
 *
 * 三档映射（原文依据）：
 *   原文 FAQ 明确 "Internally, FSRS treats Again as 'fail' and Hard/Good/Easy as 'pass'"，
 *   且 "I only use Again and Good, will FSRS work fine? — Yes"。
 *   本仓只有 对/半对/错 ⇒ 错→Again(1)、半对→Hard(2)、对→Good(3)。**没有 Easy**。
 *   ⚠ 把「半对」当 Hard 而不是 Again，是因为 Hard 在 FSRS 里语义是"想起来了但很费劲"
 *     （原文：Hard 是**通过**档，不是失败档）；「半对」= 做出来了但有瑕疵，属于通过档。
 *
 * 参数：一律用**内置默认值**（原文 FSRS-6 的 21 个权重，来自 20k 个集合的中位数），
 *   不做本地训练。这样 Anki 各版本"400 条 / 1000 条最低复习数"的差异与本模块无关 ——
 *   我们永远走默认参数这条路，行为可预测、可对拍。
 */

/** FSRS-6 默认权重（21 个）。出处见文件头；改动必须同步更新 tests\neg-fsrs-shadow.cjs 的期望值。 */
export const FSRS6_W = [
  0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666,
  0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
];

/** 本仓判分结果 → FSRS 评分。未知结果按 Again（最保守：不夸大记忆）。 */
export const GRADES = { '错': 1, '半对': 2, '对': 3 };

/** 判分结果 → 评分（唯一实现）。 */
export function gradeOf(result) {
  return Object.prototype.hasOwnProperty.call(GRADES, String(result)) ? GRADES[String(result)] : 1;
}

const fin = v => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const DAY_MS = 864e5;

/** 严格日期解析：只认 `YYYY-MM-DD` 且必须是真实存在的那一天。
 *  与 `_标记复习.mjs::validDate` 同纪律（非法一律抛，不返回 NaN）。返回 UTC 毫秒数。 */
export function parseDayStrict(s, what) {
  const str = String(s === undefined || s === null ? '' : s).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    throw new Error('日期不合法（' + (what || 'date') + '）：' + JSON.stringify(str) + '，要求 YYYY-MM-DD');
  }
  const [y, m, d] = str.split('-').map(Number);
  const t = Date.UTC(y, m - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) {
    throw new Error('日期不存在（' + (what || 'date') + '）：' + str + '（JS Date 会静默进位，必须在这里拒绝）');
  }
  return t;
}

/** 遗忘曲线：距上次复习 t 天后，还记得的概率。
 *  恒等式（原文）：R(S, S) = 0.9；R(0, S) = 1。 */
export function retrievability(t, S, w) {
  const W = w || FSRS6_W;
  const decay = W[20];
  if (!fin(t) || !fin(S) || !fin(decay) || S <= 0 || decay <= 0) return null;
  if (t <= 0) return 1;
  const factor = Math.pow(0.9, -1 / decay) - 1;
  return Math.pow(1 + factor * (t / S), -decay);
}

/** 初始稳定性 S₀(G) = w[G-1]（第一次复习时没有"第零次"，所以它是可学参数）。 */
export function initStability(g, w) {
  const W = w || FSRS6_W;
  const G = clamp(Math.round(Number(g) || 1), 1, 4);
  return W[G - 1];
}

/** 初始难度 D₀(G) = w4 - e^(w5·(G-1)) + 1，并 clamp 到 [1,10]。 */
export function initDifficulty(g, w) {
  const W = w || FSRS6_W;
  const G = clamp(Math.round(Number(g) || 1), 1, 4);
  return clamp(W[4] - Math.exp(W[5] * (G - 1)) + 1, 1, 10);
}

/** 复习后的难度：线性阻尼 + 向 D₀(4) 均值回归（避免"ease hell"）。 */
export function nextDifficulty(D, g, w) {
  const W = w || FSRS6_W;
  const G = clamp(Math.round(Number(g) || 1), 1, 4);
  const d0 = Number(D);
  if (!fin(d0)) return initDifficulty(G, W);
  const delta = -W[6] * (G - 3);
  const damped = d0 + delta * (10 - d0) / 9;
  return clamp(W[7] * initDifficulty(4, W) + (1 - W[7]) * damped, 1, 10);
}

/** 答对（G≥2）后的新稳定性。保证 SInc ≥ 1（原文："SInc is always greater than or equal to 1
 *  if the review was successful"）。 */
export function nextRecallStability(D, S, R, g, w) {
  const W = w || FSRS6_W;
  const G = clamp(Math.round(Number(g) || 1), 1, 4);
  const s = Number(S), r = Number(R), d = Number(D);
  if (!fin(s) || s <= 0 || !fin(r) || !fin(d)) return null;
  const hard = G === 2 ? W[15] : 1;
  const easy = G === 4 ? W[16] : 1;
  const inc = Math.exp(W[8]) * (11 - d) * Math.pow(s, -W[9]) * (Math.exp(W[10] * (1 - r)) - 1) * hard * easy;
  const out = s * (inc + 1);
  return fin(out) ? Math.max(s, out) : null;     // 通过档不许让稳定性下降
}

/** 答错后的新稳定性：取 min(S, S_fail) —— 原文明确它不得高于答错前的稳定性。 */
export function nextForgetStability(D, S, R, w) {
  const W = w || FSRS6_W;
  const s = Number(S), r = Number(R), d = Number(D);
  if (!fin(s) || s <= 0 || !fin(r) || !fin(d)) return null;
  const sf = W[11] * Math.pow(d, -W[12]) * (Math.pow(s + 1, W[13]) - 1) * Math.exp(W[14] * (1 - r));
  if (!fin(sf)) return null;
  return Math.min(s, sf);
}

/** 同日复习（t=0）的新稳定性（FSRS-6 新增公式），并保证 G≥2 时不低于原值。 */
export function nextShortTermStability(S, g, w) {
  const W = w || FSRS6_W;
  const G = clamp(Math.round(Number(g) || 1), 1, 4);
  const s = Number(S);
  if (!fin(s) || s <= 0) return null;
  const out = s * Math.exp(W[17] * (G - 3 + W[18])) * Math.pow(s, -W[19]);
  if (!fin(out)) return null;
  return G >= 2 ? Math.max(s, out) : out;
}

/**
 * 影子估计：按 `reviews[]` 前向重放到 `today`，返回当前记忆状态。
 *
 * @param {Array} reviews  卡上的复习流水 `[{date:'YYYY-MM-DD', result:'对'|'半对'|'错'}, …]`
 * @param {string} today   基准日 `YYYY-MM-DD`（本地日界，由调用方给，本模块不自取时钟）
 * @param {object} [opts]  `{ w }` 覆盖权重（测试用）
 * @returns {{S:number, D:number, R:number, n:number, elapsedDays:number, lastDate:string}|null}
 *          无有效复习记录 ⇒ **null**（不返回 {S:0,R:0}，那会被误读成"记住了 0%）"
 */
export function fsrsStateOf(reviews, today, opts) {
  const W = (opts && opts.w) || FSRS6_W;
  const todayMs = parseDayStrict(today, 'today');
  const list = (Array.isArray(reviews) ? reviews : [])
    .filter(r => r && typeof r === 'object' && r.date)      // 脏数据可能混入 null 元素
    .map(r => ({ ms: parseDayStrict(r.date, 'reviews[].date'), g: gradeOf(r.result), result: r.result, date: r.date }))
    .sort((a, b) => a.ms - b.ms);                            // 时序重放：顺序错会让 R 全错
  if (!list.length) return null;

  let S = initStability(list[0].g, W);
  let D = initDifficulty(list[0].g, W);
  for (let i = 1; i < list.length; i++) {
    const elapsed = (list[i].ms - list[i - 1].ms) / DAY_MS;
    const R = retrievability(elapsed, S, W);
    if (R == null) return null;
    if (elapsed <= 0) {                                     // 同日多次复习走短周期公式
      S = nextShortTermStability(S, list[i].g, W);
      D = nextDifficulty(D, list[i].g, W);
    } else if (list[i].g === 1) {                            // Again ⇒ lapse
      S = nextForgetStability(D, S, R, W);
      D = nextDifficulty(D, list[i].g, W);
    } else {                                                 // Hard / Good / Easy ⇒ recall
      S = nextRecallStability(D, S, R, list[i].g, W);
      D = nextDifficulty(D, list[i].g, W);
    }
    if (!fin(S) || !fin(D)) return null;
  }

  const last = list[list.length - 1];
  const elapsedDays = (todayMs - last.ms) / DAY_MS;
  const R = retrievability(elapsedDays, S, W);
  if (R == null) return null;
  return { S: S, D: D, R: R, n: list.length, elapsedDays: elapsedDays, lastDate: last.date };
}
