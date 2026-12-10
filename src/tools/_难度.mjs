/**
 * 拾光小册 · 难度在线估计（Elo 式，**零副作用**模块，2026-11-13 立，批次 4「后接 Elo」）
 *
 * 为什么要有：卡上的 `difficulty` 是**人工三档**（易/中/难），录入时凭手感填、之后再没人动过 ——
 * 它既不知道"这道题对**这个孩子**到底难不难"，也不会随孩子进步而变。外部调研把
 * "Elo 式在线更新（每答一次就更新题难度与孩子能力）"列为**最推荐的算法改动**
 * （为冷启动/小样本设计，零依赖可实现；Klinkenberg et al. 2011）。
 *
 * 口径（写清楚，免得后人调参时把方向搞反）：
 *   · `ability`＝孩子当前能力（一个学生一个数）；
 *   · `elo`＝这道题的**难度估计**，语义是"能力到多少的孩子有 50% 把握做对"；
 *   · 期望得分 `E = 1 / (1 + 10^((elo - ability)/400))`（标准差 400 的 logistic）；
 *   · 实际得分：对 = 1、半对 = 0.5、错 = 0；
 *   · **答对** ⇒ 孩子能力**升**，同时这道题**被证明比预想的容易** ⇒ 题的 `elo` **降**。
 *     两个方向相反不是笔误：题目是"对手"，孩子赢 ⇒ 对手显得弱。
 *
 * ⚠ 与人工 `difficulty` 的关系：**不替代、不修改**它。人工档位只用来给新卡一个**先验**
 *   （见 `initialEloOf`），比一律 1500 收敛得快；之后两套并存，各说各的话。
 * ⚠ 纯函数、确定性：同样输入永远同样输出（便于测试与对拍），不读文件、不碰 argv。
 */

/** 新卡/新学生的起点分。 */
export const ELO_INIT = 1500;

/** 题目难度的学习率。比学生的**慢**：一道题只会被答几次，抖太厉害没意义（噪声当信号）。 */
export const K_CARD = 16;

/** 孩子能力的学习率。比题目的**快**：能力会变（学会了就是学会了），而且要尽快跟上。 */
export const K_STUDENT = 24;

/** 用人工三档给新卡一个**先验**难度（之后由数据自己走）。
 *  没填档位（空串/缺字段）就回落到中位。 */
export function initialEloOf(difficulty) {
  const d = String(difficulty == null ? '' : difficulty).trim();
  return { '易': 1420, '中': 1500, '难': 1600 }[d] || ELO_INIT;
}

/** 期望得分：能力 `ability` 的孩子做难度 `elo` 的题，能拿多少分（0..1）。 */
export function expectedScore(elo, ability) {
  return 1 / (1 + Math.pow(10, (Number(elo) - Number(ability)) / 400));
}

/** 判分结果 → 实际得分。未知结果按 0（调用方本来就只允许 对/半对/错）。 */
export function scoreOf(result) {
  return result === '对' ? 1 : (result === '半对' ? 0.5 : 0);
}

/** 一次判分后的新估计。返回 `{ elo, ability, expected, score, delta }`（都是整数分，便于落盘比对）。
 *  `elo` / `ability` 传 `undefined`/非有限数时，分别用"人工档位先验"与 `ELO_INIT` 兜底。 */
export function applyElo(opts) {
  const o = opts || {};
  const elo0 = Number.isFinite(o.elo) ? Number(o.elo) : initialEloOf(o.difficulty);
  const ab0 = Number.isFinite(o.ability) ? Number(o.ability) : ELO_INIT;
  const kCard = Number.isFinite(o.kCard) ? Number(o.kCard) : K_CARD;
  const kStu = Number.isFinite(o.kStudent) ? Number(o.kStudent) : K_STUDENT;
  const s = scoreOf(o.result);
  const exp = expectedScore(elo0, ab0);
  const delta = s - exp;
  return {
    elo: Math.round(elo0 - kCard * delta),      // 题目：被答对 ⇒ 变简单（方向与学生相反）
    ability: Math.round(ab0 + kStu * delta),    // 学生：答对 ⇒ 能力升
    expected: exp,
    score: s,
    delta,
  };
}

/* 可撤销估计：当前值作为不可逆旧历史的起点，之后的事件只做前向重放。
   状态与数值住在同一索引，调用方负责持锁与事务。兼容边界见 docs/Elo估计兼容说明.md。 */
const ELO_SCHEMA = 'glimmernote.elo/v1';
const ELO_ALGORITHM = 'elo-v1-k16-24-round';
const RESULTS = ['对', '半对', '错'];
const object = v => !!v && typeof v === 'object' && !Array.isArray(v);
const owns = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const cardKey = (subject, id) => JSON.stringify([subject, id]);
const eventKey = e => JSON.stringify([e.subject, e.id, e.paperId]);
const identityOk = e => object(e) && typeof e.subject === 'string' && typeof e.id === 'string' && !!e.id;
const eventOk = e => identityOk(e) && typeof e.paperId === 'string' && !!e.paperId && RESULTS.includes(e.result);
function invalid(why) { throw new Error('[Elo] 估计重放状态异常，已拒绝写入（不重建基线）：' + why); }
function snapshot(o, key) {
  const out = { present: owns(o, key) };
  if (out.present) out.value = o[key];
  if (!snapshotOk(out)) invalid(key + ' 不是可保存的数值或标量');
  return out;
}
function snapshotOk(s) {
  return object(s) && typeof s.present === 'boolean' && (s.present
    ? owns(s, 'value') && (s.value === null || ['string', 'boolean'].includes(typeof s.value) || Number.isFinite(s.value))
    : !owns(s, 'value'));
}
function restore(o, key, s) { if (s.present) o[key] = s.value; else delete o[key]; }
function rowsOf(index) {
  const rows = [];
  if (!object(index)) invalid('索引不是对象');
  if (Array.isArray(index.items)) for (const item of index.items) rows.push({ subject: index.subject || '', item });
  if (object(index.subjects)) for (const [subject, group] of Object.entries(index.subjects)) {
    if (!object(group) || !Array.isArray(group.items)) invalid('学科缺少 items 数组：' + subject);
    for (const item of group.items) rows.push({ subject, item });
  }
  const seen = new Set();
  for (const row of rows) {
    if (!identityOk({ subject: row.subject, id: row.item && row.item.id })) invalid('卡片缺少学科或卡号');
    const k = cardKey(row.subject, row.item.id);
    if (seen.has(k)) invalid('重复卡片身份：' + k);
    seen.add(k);
  }
  return rows;
}
function resolveRow(rows, batch, id) {
  const candidates = rows.filter(row => row.item.id === id);
  if (candidates.length <= 1) return candidates[0] || null;
  const paperId = batch && batch.paperId;
  const byReview = candidates.filter(row => Array.isArray(row.item.reviews) &&
    row.item.reviews.some(review => review && review.paper === paperId));
  if (byReview.length === 1) return byReview[0];
  invalid('批次卡片身份歧义：' + (paperId || '(缺批次号)') + ' 的卡号 ' + id +
    ' 在多个学科重复，且没有唯一 reviews 流水可确认身份；卷级 subject 不能证明卡片学科');
}
/** 按实际索引与该卷流水确定身份；卷级 subject 不作为卡片归属证据。 */
export function resolveEloCard(index, batch, id) {
  return resolveRow(rowsOf(index), batch, id);
}
function validate(state) {
  if (!object(state) || state.schema !== ELO_SCHEMA || state.algorithm !== ELO_ALGORITHM) invalid('不支持的 schema/algorithm');
  if (!object(state.baseline) || !snapshotOk(state.baseline.ability) || !Array.isArray(state.baseline.cards) ||
      !Array.isArray(state.legacy) || !Array.isArray(state.events) || !Number.isSafeInteger(state.nextSeq) || state.nextSeq < 1) invalid('基线/事件信封不完整');
  const cards = new Set(), keys = new Set();
  for (const c of state.baseline.cards) {
    if (!identityOk(c) || !snapshotOk(c.rating) || !Number.isFinite(c.prior)) invalid('卡片基线异常');
    const k = cardKey(c.subject, c.id);
    if (cards.has(k)) invalid('卡片基线重复：' + k);
    cards.add(k);
  }
  for (const e of state.legacy) {
    if (!eventOk(e) || !cards.has(cardKey(e.subject, e.id)) ||
        (owns(e, 'edited') && typeof e.edited !== 'boolean') || (owns(e, 'withdrawn') && typeof e.withdrawn !== 'boolean')) invalid('旧评分身份异常');
    if (keys.has(eventKey(e))) invalid('旧评分身份重复');
    keys.add(eventKey(e));
  }
  let lastSeq = 0;
  for (const e of state.events) {
    if (!eventOk(e) || !cards.has(cardKey(e.subject, e.id)) || !Number.isSafeInteger(e.seq) ||
        e.seq <= lastSeq || e.seq >= state.nextSeq || keys.has(eventKey(e))) invalid('未来事件重复、无基线或序号异常');
    keys.add(eventKey(e)); lastSeq = e.seq;
  }
  return state;
}

/** 在第一次评分前保存原值；ledger 必须是同步合并之前的那份。 */
export function ensureEloState(index, ledger) {
  if (owns(index, 'eloState')) return validate(index.eloState);
  const rows = rowsOf(index);
  const state = { schema: ELO_SCHEMA, algorithm: ELO_ALGORITHM,
    baseline: { ability: snapshot(index, 'ability'), cards: rows.map(({ subject, item }) => ({
      subject, id: item.id, rating: snapshot(item, 'elo'), prior: initialEloOf(item.difficulty),
    })) }, legacy: [], events: [], nextSeq: 1 };
  const legacy = new Map();
  for (const { subject, item } of rows) for (const r of (Array.isArray(item.reviews) ? item.reviews : [])) {
    const e = { subject, id: item.id, paperId: r && r.paper, result: r && r.result };
    if (eventOk(e)) legacy.set(eventKey(e), e);
  }
  for (const b of (ledger && Array.isArray(ledger.batches) ? ledger.batches : [])) {
    if (!b || b.student !== index.student) continue;
    for (const id of (Array.isArray(b.items) ? b.items : [])) {
      const result = b.results && b.results[id];
      if (!RESULTS.includes(result)) continue;
      const row = resolveRow(rows, b, id);
      if (!row) continue;
      const e = { subject: row.subject, id: row.item.id, paperId: b.paperId, result };
      if (eventOk(e) && !legacy.has(eventKey(e))) legacy.set(eventKey(e), e);
    }
  }
  state.legacy = [...legacy.values()];
  index.eloState = validate(state);
  return state;
}

/** 同卡同卷是一个学习事件；更正保留首次提交序号，备注/日期不重复计分。 */
export function recordEloResult(index, ledger, event) {
  if (!eventOk(event)) invalid('评分事件不合法');
  const state = ensureEloState(index, ledger), key = eventKey(event);
  const legacy = state.legacy.find(e => eventKey(e) === key);
  if (legacy) {
    if (legacy.result !== event.result) legacy.edited = true;
    return legacy.result !== event.result ? '旧评分已包含在估计基线中，历史 Elo 贡献无法精确剥离；仅更新复习主账，保留旧估计贡献' : '';
  }
  const k = cardKey(event.subject, event.id);
  if (!state.baseline.cards.some(c => cardKey(c.subject, c.id) === k)) {
    const row = rowsOf(index).find(r => cardKey(r.subject, r.item.id) === k);
    if (!row) invalid('评分卡片不在当前索引');
    state.baseline.cards.push({ subject: row.subject, id: row.item.id, rating: snapshot(row.item, 'elo'), prior: initialEloOf(row.item.difficulty) });
  }
  const prior = state.events.find(e => eventKey(e) === key);
  if (prior) prior.result = event.result;
  else {
    if (state.nextSeq >= Number.MAX_SAFE_INTEGER) invalid('事件序号已耗尽');
    state.events.push({ seq: state.nextSeq++, subject: event.subject, id: event.id, paperId: event.paperId, result: event.result });
  }
  return '';
}

/** 不读 reviews：即使其旧行已裁剪，未来事件仍能独立撤销。 */
export function removeEloPaper(index, ledger, paperId) {
  const state = ensureEloState(index, ledger);
  state.events = state.events.filter(e => e.paperId !== paperId);
  const legacy = state.legacy.filter(e => e.paperId === paperId);
  for (const e of legacy) e.withdrawn = true;
  return legacy.length ? '撤销卷中有旧评分已包含在估计基线中，历史 Elo 贡献无法精确剥离；复习流水已撤，保留旧估计贡献' : '';
}

/** 按学科重放能力（**纯推导**，不改事件、不碰 `item.elo` 的全局语义）。
 *  输入是 `validate()` 过的 state；返回 Map<学科, ability>。
 *  ⚠ 顺序：先 **legacy（历史评分，未撤回的）** 再 **events（eloState 建立后的评分）** ——
 *    legacy 没有序号（它代表"建基线之前的既有历史"），按时间先后排在 future events 之前；
 *    不含 legacy 的话，老库（有 reviews、还没 eloState）会得到"各科都是同一个基线"，
 *    按学科这一维等于没做。 */
function replayAbilityBySubject(state) {
  const start = Number.isFinite(state.baseline.ability.value) ? state.baseline.ability.value : ELO_INIT;
  const ratings = new Map(state.baseline.cards.map(c => [cardKey(c.subject, c.id), { ...c.rating, prior: c.prior }]));
  const out = new Map();
  const feed = (e) => {
    const r = ratings.get(cardKey(e.subject, e.id));
    if (!r) return;
    const eloIn = Number.isFinite(r.value) ? r.value : r.prior;
    const cur = out.has(e.subject) ? out.get(e.subject) : start;
    const upd = applyElo({ elo: eloIn, ability: cur, result: e.result, kCard: 16, kStudent: 24 });
    r.present = true; r.value = upd.elo;
    out.set(e.subject, upd.ability);
  };
  for (const e of state.legacy) if (!e.withdrawn) feed(e);
  for (const e of state.events) feed(e);
  return out;
}

/** **只读预览**：在不写盘的前提下给出"按学科能力"（供 `生成状态.mjs` 发进状态包）。
 *  ⚠ 副作用边界：`ensureEloState` 会在**传入的那个内存对象**上补 `eloState` 字段 ——
 *    调用方（生成器）从不回写索引，所以这只是内存里的临时视图；
 *    任何**会写盘**的调用方必须先自己决定是否持久化（本函数不做这件事）。
 *  ⚠ 失败即 `null`（不抛）：门的用途只是"给组卷一个更好的依据"，
 *    不该因为某份索引的 Elo 状态有点脏就让整个状态包生成失败（界面打不开）。 */
export function abilityBySubjectPreview(index, ledger) {
  try {
    const st = ensureEloState(index, ledger);
    const m = replayAbilityBySubject(st);
    if (!m.size) return null;
    const out = {};
    for (const [sj, v] of m) out[sj] = Math.round(v);
    return out;
  } catch { return null; }
}

/** 从同一冻结起点前向重放；撤早期事件也会重算后续其它卡，绝不反向近似。 */
export function replayElo(index) {
  const state = validate(index.eloState);
  const ratings = new Map(state.baseline.cards.map(c => [cardKey(c.subject, c.id), { ...c.rating, prior: c.prior }]));
  let ability = { ...state.baseline.ability };
  /* ★ 2026-12-10（组卷难度按 ability 动态 · 前置件）：**按学科**再累计一份能力估计。
     为什么要有：`ability` 的语义是"一个学生一个数"（本文件头写明），而一个学生的索引里
     装着数学/英语/语文/物理/化学 —— **英语答对会抬高数学题的期望得分**，于是"按孩子水平选题"
     在各科之间串味（真库实测：某个学生的 ability 是数学与英语共同推上去的，两科差 54 分）。
     ⚠ **不动 `ability`**：它仍是唯一真源，全局那条重放**逐字保持原实现**（老消费方与
       `tests\neg-elo-replay.cjs` 的逐值断言全部不改）。
       `abilityBySubject` 是**纯派生**字段：只由 events 重算得出，丢了可以随时重建，
       不参与任何门禁判据 —— 这样"加一维"不会给已稳定的重放语义带来风险。
     ⚠ 每个学科的起点**与全局同一个基线**（`baseline.ability`）：不凭空造先验，
       冷启动时各科都从同一个数开始，数据多了才分开。 */
  /* 学科维走**同一个**重放实现（含 legacy），不在本函数里再写一遍 */
  const bySubject = replayAbilityBySubject(state);
  for (const e of state.events) {
    const r = ratings.get(cardKey(e.subject, e.id));
    const eloIn = Number.isFinite(r.value) ? r.value : r.prior;
    /* 全局维：**原样保留**（不许因为上面那段而改变逐值结果） */
    const upd = applyElo({ elo: eloIn,
      ability: Number.isFinite(ability.value) ? ability.value : 1500, result: e.result, kCard: 16, kStudent: 24 });
    r.present = true; r.value = upd.elo;
    ability = { present: true, value: upd.ability };
  }
  restore(index, 'ability', ability);
  /* 派生字段：只在真有事件时写（没有事件就没有"按学科的能力"，写空对象反而让人以为各科都是 0） */
  if (bySubject.size) {
    index.abilityBySubject = {};
    for (const [sj, v] of bySubject) index.abilityBySubject[sj] = Math.round(v);
  } else {
    delete index.abilityBySubject;
  }
  for (const { subject, item } of rowsOf(index)) {
    const r = ratings.get(cardKey(subject, item.id));
    if (r) restore(item, 'elo', r);
  }
  return index;
}
