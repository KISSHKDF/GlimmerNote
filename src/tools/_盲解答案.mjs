import { createHash } from 'node:crypto';

// 独立于题干 v1/v2/v3。来源说明、复习记录和补登日期不改变采用答案。
export function blindAnswerFingerprint(item) {
  const fields = [item.answer ?? '', item.answerSlots ?? [], item.answerSlotsAt ?? [], item.answerScope || 'full'];
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}

// 旧回执没有答案摘要。随答案在同一份索引里记下变更，同步旧台账不能解除。
export function markAnswerChange(item, previousFp) {
  if (previousFp !== blindAnswerFingerprint(item)) item.blindAnswerRequired = true;
}

export function currentBlindPair(item, pair) {
  const a = pair?.lane1, b = pair?.lane2;
  if (!a || !b) return false;
  if (!item.blindAnswerRequired && !Object.hasOwn(a, 'answerFp') && !Object.hasOwn(b, 'answerFp')) return true;
  const answerFp = blindAnswerFingerprint(item);
  return [a, b].every(lane => lane.answerFp === answerFp && lane.fp === item.blindFingerprint &&
    Number(lane.fpVer) === Number(item.blindFingerprintVer));
}
