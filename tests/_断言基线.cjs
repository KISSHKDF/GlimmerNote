'use strict';

const fs = require('fs');

function writeIfSuccessful({ file, baseline, mode, seen, unreported, exitCode }) {
  const names = Object.keys(seen || {});
  if (exitCode !== 0) return { ok: false, reason: '本轮退出码为 ' + exitCode };
  if (!names.length) return { ok: false, reason: '本轮没有可登记的测试用例' };
  if (unreported && unreported.length) {
    return { ok: false, reason: '有 ' + unreported.length + ' 个用例未申报断言数' };
  }
  const floor = baseline[mode] || baseline.legacy || {};
  for (const name of names) {
    if (!Number.isSafeInteger(seen[name]) || seen[name] < 0) return { ok: false, reason: name + ' 断言数无效' };
    if (seen[name] < floor[name]) return { ok: false, reason: name + ' 断言数下降 ' + floor[name] + ' → ' + seen[name] };
  }

  /* 分档写：每档一个桶，互不覆盖。 */
  const next = Object.assign({}, baseline || {});
  next[mode] = Object.assign({}, next[mode] || {}, seen);
  if (next.legacy && Object.keys(next.legacy).length) {
    /* legacy 桶的内容已经被分档取代 ⇒ 保留它但标清是历史（不参与对账）。 */
    next._legacyNote = '旧扁平格式的基线（2026-12-02 之前）；分档后不再参与对账';
  }
  fs.writeFileSync(file, JSON.stringify(next, null, 1) + '\n', 'utf8');
  return { ok: true, modeCount: Object.keys(next[mode]).length, bucketCount: Object.keys(next).length };
}

module.exports = { writeIfSuccessful };
