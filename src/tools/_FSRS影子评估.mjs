/**
 * FSRS-6 默认参数的本地前向评估。导入零副作用；不读取追加 revlog，也不改索引或排程。
 * refreshFsrsShadow 的调用方必须在发现索引之前持有库锁；CLI 负责自己的锁。
 * 当前索引 reviews 是撤批/改判后的真源，且可能只保留最近若干批次，不能称为终身统计。
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fsrsStateOf, FSRS6_W, GRADES, parseDayStrict } from './_fsrs.mjs';
import { indexFiles, MAX_DEPTH_2 } from './_题库发现.mjs';
import { readJsonStrict, writeJsonAtomic } from './_安全写.mjs';

export const SHADOW_FILE = '_复习日志/fsrs-shadow.json';
export const ALGORITHM_VERSION = 'FSRS-6-default-v1';
export const EVENT_VERSION = 'index-reviews-v1';
const hash = value => crypto.createHash('sha256').update(value, 'utf8').digest('hex');
const object = value => !!value && typeof value === 'object' && !Array.isArray(value);
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const fail = message => { throw new Error('[FSRS影子评估] ' + message + '；未替换影子收据'); };

function text(value, label, { optional = false } = {}) {
  if (optional && value === undefined) return '';
  if (typeof value !== 'string' || value !== value.trim() || (!optional && !value)) {
    fail(label + ' 必须是无首尾空白的' + (optional ? '字符串' : '非空字符串'));
  }
  return value;
}

function day(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(label + ' 日期不合法');
  return parseDayStrict(value, label);
}

function reviewOf(raw, reviewIndex, label, todayMs) {
  if (!object(raw)) fail(label + ' 必须是复习对象');
  const ms = day(raw.date, label + '.date');
  if (ms > todayMs) fail(label + '.date 晚于生成日');
  if (!own(GRADES, raw.result) || typeof raw.result !== 'string') fail(label + ' 未知判分结果');
  const paperId = text(raw.paper, label + '.paper', { optional: true });
  const eventId = text(raw.eventId, label + '.eventId', { optional: true });
  const type = text(raw.type, label + '.type', { optional: true });
  const mode = text(raw.mode, label + '.mode', { optional: true });
  if (type && !['normal', 'manual', 'cram'].includes(type)) fail(label + ' 未知复习类型');
  if (mode && !['normal', 'cram'].includes(mode)) fail(label + ' 未知复习模式');
  if (raw.cram !== undefined && typeof raw.cram !== 'boolean') fail(label + '.cram 必须是布尔值');
  if (raw.reschedule !== undefined && typeof raw.reschedule !== 'boolean') fail(label + '.reschedule 必须是布尔值');
  return {
    date: raw.date, result: raw.result, ms, reviewIndex, paperId, eventId,
    cram: raw.cram === true || type === 'cram' || mode === 'cram' || raw.reschedule === false,
  };
}

/** 严格读取整个快照，任何一条异常都在 mkdir/write 之前抛出。 */
function readSource(root, todayMs) {
  const cards = [], indexes = [], cardKeys = new Set();
  const files = indexFiles(root, [], MAX_DEPTH_2).sort();
  for (const file of files) {
    const sourceIndex = path.relative(root, file).split(path.sep).join('/');
    const json = readJsonStrict(file, { shape: object, what: '索引对象', label: sourceIndex });
    const student = text(json.student, sourceIndex + '.student', { optional: true });
    const hasItems = own(json, 'items'), hasSubjects = own(json, 'subjects');
    if (hasItems === hasSubjects) fail(sourceIndex + ' 必须且只能有 items 或 subjects');
    let subjects;
    if (hasItems) {
      subjects = [[text(json.subject, sourceIndex + '.subject', { optional: true }), json.items]];
    } else {
      if (!object(json.subjects)) fail(sourceIndex + '.subjects 必须是对象');
      subjects = Object.entries(json.subjects).sort(([a], [b]) => a.localeCompare(b)).map(([name, value]) => {
        text(name, sourceIndex + ' 学科名');
        if (!object(value)) fail(sourceIndex + '.' + name + ' 必须是学科对象');
        return [name, value.items];
      });
    }
    let reviewCount = 0, cardCount = 0;
    for (const [subject, items] of subjects) {
      if (!Array.isArray(items)) fail(sourceIndex + '.' + subject + '.items 必须是数组');
      for (const item of items) {
        if (!object(item)) fail(sourceIndex + ' 卡片必须是对象');
        const cardId = text(item.id, sourceIndex + ' 卡号');
        const cardKey = JSON.stringify([sourceIndex, subject, cardId]);
        if (cardKeys.has(cardKey)) fail(sourceIndex + ' 重复卡号 ' + cardId);
        cardKeys.add(cardKey);
        const raw = item.reviews === undefined ? [] : item.reviews;
        if (!Array.isArray(raw)) fail(sourceIndex + '/' + cardId + '.reviews 必须是数组');
        const identities = new Set(), dayOrdinals = new Map();
        const reviews = raw.map((entry, i) => reviewOf(entry, i, sourceIndex + '/' + cardId + '.reviews[' + i + ']', todayMs))
          .sort((a, b) => a.ms - b.ms || a.reviewIndex - b.reviewIndex);
        for (const review of reviews) {
          const ordinal = dayOrdinals.get(review.date) || 0;
          dayOrdinals.set(review.date, ordinal + 1);
          // 批次/事件身份不含判分，改判仍对应同一观测。无身份的旧手工记录以日期+同日序号定位。
          const identity = review.eventId ? ['event', review.eventId]
            : review.paperId ? ['paper', review.paperId] : ['legacy-day-ordinal', review.date, ordinal];
          const key = JSON.stringify(identity);
          if (identities.has(key)) fail(sourceIndex + '/' + cardId + ' 重复复习身份 ' + key);
          identities.add(key);
          review.observationId = 'sha256:' + hash(JSON.stringify([cardKey, identity]));
        }
        cards.push({ sourceIndex, student, subject, cardId, reviews });
        reviewCount += reviews.length;
        cardCount++;
      }
    }
    indexes.push({ file: sourceIndex, fingerprint: 'sha256:' + hash(JSON.stringify(json)), cardCount, reviewCount });
  }
  return { cards, indexes };
}

function scores(observations, field) {
  const selected = observations.filter(row => row.evaluated);
  if (!selected.length) return { n: 0, brier: null, logLoss: null };
  let brier = 0, logLoss = 0;
  for (const row of selected) {
    const p = row[field], y = row.outcome;
    if (!Number.isFinite(p) || p < 0 || p > 1) fail('模型未产生有限概率');
    brier += (p - y) ** 2;
    const clipped = Math.max(1e-15, Math.min(1 - 1e-15, p));
    logLoss -= y ? Math.log(clipped) : Math.log1p(-clipped);
  }
  return { n: selected.length, brier: brier / selected.length, logLoss: logLoss / selected.length };
}

/**
 * 返回完整收据；write=false 不创建目录或文件。调用方须持有库锁，避免跨索引混合快照。
 * 每次从当前 reviews 全量重算，旧收据不参与训练；同日重复不形成独立指标或基线样本。
 */
export function refreshFsrsShadow(root, { today, write = false } = {}) {
  const todayMs = day(today, 'today');
  if (typeof write !== 'boolean') fail('write 必须是布尔值');
  const resolvedRoot = path.resolve(root);
  if (!fs.statSync(resolvedRoot).isDirectory()) fail('库根必须是目录');
  const { cards, indexes } = readSource(resolvedRoot, todayMs);
  const observations = [];
  const summary = {
    indexCount: indexes.length, cardCount: cards.length, reviewCount: 0, evaluatedCount: 0,
    firstReviewExcludedCount: 0, sameDayExcludedCount: 0, cramExcludedCount: 0,
  };
  for (const card of cards) {
    const history = [];
    let independentDays = 0, priorPasses = 0;
    for (const review of card.reviews) {
      summary.reviewCount++;
      const grade = GRADES[review.result];
      const outcome = grade >= 2 ? 1 : 0; // Hard 明确是 pass，不是生产系统的「完全做对」。
      const sameDay = history.length > 0 && history[history.length - 1].date === review.date;
      const first = history.length === 0;
      const excludedReason = review.cram ? 'cram' : first ? 'first-review' : sameDay ? 'same-day' : null;
      // 必须先预测，再加入当次结果；不可用 card.reviews 或包含当前记录的数组预测。
      const prior = review.cram || first ? null : fsrsStateOf(history, review.date);
      if (!review.cram && !first && (!prior || !Number.isFinite(prior.R))) fail('FSRS 状态不可用');
      const evaluated = excludedReason === null;
      observations.push({
        observationId: review.observationId, sourceIndex: card.sourceIndex,
        student: card.student, subject: card.subject, cardId: card.cardId,
        reviewIndex: review.reviewIndex, eventId: review.eventId, paperId: review.paperId,
        date: review.date, result: review.result, grade, outcome, evaluated, excludedReason,
        priorReviewCount: history.length, priorIndependentDayCount: independentDays,
        elapsedDays: prior ? prior.elapsedDays : null,
        fsrsProbability: prior ? prior.R : null,
        priorLaplacePassProbability: review.cram || first ? null : (priorPasses + 1) / (independentDays + 2),
      });
      if (review.cram) { summary.cramExcludedCount++; continue; }
      if (first) summary.firstReviewExcludedCount++;
      else if (sameDay) summary.sameDayExcludedCount++;
      else summary.evaluatedCount++;
      if (!sameDay) { independentDays++; priorPasses += outcome; }
      history.push({ date: review.date, result: review.result });
    }
  }
  const document = {
    schemaVersion: 1, algorithmVersion: ALGORITHM_VERSION, eventVersion: EVENT_VERSION,
    generatedOn: today, sourceFingerprint: 'sha256:' + hash(JSON.stringify(indexes)),
    gradeMapping: Object.fromEntries(Object.entries(GRADES).map(([result, grade]) => [result, { grade, pass: grade >= 2 }])),
    parameters: FSRS6_W.slice(),
    source: { kind: 'index-reviews', scope: 'current-retained-index-reviews', maxDepth: MAX_DEPTH_2, indexes },
    policy: {
      prediction: 'prior-reviews-only-before-current-result',
      sameDay: 'at-most-first-normal-record-per-card-day-evaluated;initial-record-initializes-only;later-records-update-fsrs-only',
      cram: 'excluded-from-fsrs-training-and-evaluation',
      baseline: 'per-card-prior-independent-day-Laplace(1,1)-pass-rate;not-production-ladder-probability',
      logLossClip: 1e-15,
    },
    summary,
    metrics: { fsrs: scores(observations, 'fsrsProbability'), priorLaplacePassRate: scores(observations, 'priorLaplacePassProbability') },
    observations,
  };
  if (write) writeJsonAtomic(path.join(resolvedRoot, SHADOW_FILE), document, { backup: false });
  return document;
}
