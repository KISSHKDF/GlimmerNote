#!/usr/bin/env node
/** 本地 FSRS 影子评估：默认只输出摘要；--write 持久化。只读与写入都在库锁内取一致快照。 */
import path from 'path';
import { parseArgs } from './_参数.mjs';
import { libraryRoot } from './_库根.mjs';
import { acquireLibLock } from './_安全写.mjs';
import { refreshFsrsShadow, SHADOW_FILE } from './_FSRS影子评估.mjs';

function main() {
  const { opt, positional } = parseArgs(process.argv.slice(2), {
    start: 0, valueFlags: ['data', 'today'], boolFlags: ['write', 'json', 'help', 'h'],
  });
  if (opt.help || opt.h) {
    console.log('用法：node 影子评估.mjs [--data 库目录] [--today YYYY-MM-DD] [--write] [--json]\n' +
      '默认只读摘要；--write 原子替换 ' + SHADOW_FILE + '。仅当前保留的索引复习记录，本机离线处理。');
    return;
  }
  if (positional.length) throw new Error('不接受位置参数：' + positional.join(' '));
  for (const key of ['data', 'today']) {
    if (opt[key] !== undefined && (typeof opt[key] !== 'string' || !opt[key].trim())) throw new Error('--' + key + ' 缺少有效值');
  }
  for (const key of ['write', 'json']) {
    if (opt[key] !== undefined && typeof opt[key] !== 'boolean') throw new Error('--' + key + ' 是布尔开关');
  }
  if (opt.data !== undefined) process.env.CTB_DATA = path.resolve(opt.data);
  const root = libraryRoot();
  const now = new Date();
  const today = opt.today === undefined ?
    `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}` : opt.today;
  const release = acquireLibLock(root, { label: '影子评估' });
  try {
    const document = refreshFsrsShadow(root, { today, write: opt.write === true });
    const output = {
      schemaVersion: document.schemaVersion, algorithmVersion: document.algorithmVersion,
      eventVersion: document.eventVersion, generatedOn: document.generatedOn,
      sourceFingerprint: document.sourceFingerprint, sourceScope: document.source.scope,
      summary: document.summary, metrics: document.metrics,
      baseline: document.policy.baseline, written: opt.write === true,
    };
    if (opt.json) console.log(JSON.stringify(output, null, 2));
    else {
      console.log('FSRS-6 默认参数影子评估（' + (output.written ? '收据已写入' : '只读') + '，' + today + '）');
      console.log('当前保留记录=' + output.summary.reviewCount + '，独立评估=' + output.summary.evaluatedCount +
        '，同日排除=' + output.summary.sameDayExcludedCount + '，突击排除=' + output.summary.cramExcludedCount);
      console.log('Brier / logLoss：FSRS=' + JSON.stringify(output.metrics.fsrs) + '；此前独立日 Laplace 通过率=' + JSON.stringify(output.metrics.priorLaplacePassRate));
      console.log('比较基线是历史通过频率；生产阶梯排程没有概率模型。范围仅为当前索引保留记录。');
    }
  } finally { release(); }
}

try { main(); }
catch (error) { console.error(error && error.message || String(error)); process.exitCode = 1; }
