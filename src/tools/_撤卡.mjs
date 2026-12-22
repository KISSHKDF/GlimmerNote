#!/usr/bin/env node
/**
 * 拾光小册 · **撤卡工具**（2026-11-28 立）
 *
 * 为什么要有这个工具（此前**撤卡全是手工操作** —— M0071 是一次手工搬目录 + 手改三个 JSON）：
 *   手工撤卡容易漏三件事，漏了就留下**孤儿**：
 *     ① 索引删了、台账没删 ⇒ 台账里有、索引里没有（组卷/门禁口径打架）；
 *     ② 目录搬了、索引没删 ⇒ 题库页还指着一条空目录（点进去白屏）；
 *     ③ 复原指引没写 ⇒ 撤错了没法还原（**撤卡不是删卡**，本仓铁律「错题永不删行」）。
 *
 * 本仓铁律：**只有"撤"没有"删"** ——
 *   ① 卡目录**整目录搬进** `_撤卡留档\<卡号>-<描述>-<YYYY-MM-DD>-<原因>\`（四件套全留）；
 *   ② 写 `_撤销记录.json`（完整卡条目、索引位置、三台账原登记与撤销依据）；
 *   ③ 写 `_本批说明.md`（四步复原流程）；
 *   ④ 从学生 `_索引.json` 移除该条目；
 *   ⑤ 从 `_原卷台账.json` / `_配图台账.json` / `_盲解双路.json` 清登记；
 *   ⑥ **保留**：`_录题\t-*.json`（录题历史）、`_盲解\` 清稿（盲解留痕，只增不删）。
 *   ⑦ `_状态.json` 是**派生件** —— 重跑 `生成状态.mjs` 自动重建。
 *   ⑧ ★ 2026-12-22：**在 `_组卷台账.json` 的每个相关批次上登记 `withdrawn[卡号]`** ——
 *      撤卡不是"这张卡从来没印过"：纸上那张卷仍然带着它，家长迟早要照着纸面录对错。
 *      修前撤卡不碰组卷台账 ⇒ 批次里留着一个索引已无的卡号 ⇒ 整卷「批改」必然抛错回滚
 *      （真库实测：某学生 P20261220-01 的 M0159 于 2026-12-21 撤卡，第二天整卷 46 题录不进去，
 *      其它 45 题一并回滚，用户看到的就是「不能录入对错」）。
 *      ⚠ 登记**不是**从 items 里删题号：items 是印在纸上的题序，删一条会让后面题号整体前移。
 *
 * 用法（node _撤卡.mjs <动作>）：
 *   撤卡 --card <学生>|<卡号> --reason "<原因>" [--evidence "<依据>"] [--lesson "<教训>"]
 *        [--dry-run]
 *        --reason 必填（写进撤销记录，也是留档目录名的一部分）
 *        --dry-run 只打印将要做的动作，不写盘
 *
 * ⚠ **不真删**：任何情况下都只"搬进留档"，不 rm。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { libraryRoot } from './_库根.mjs';
import { readJsonStrict, acquireLibLock, openTransaction, writeIndexGuarded } from './_安全写.mjs';
import { parseArgs, COMMON_VALUE_FLAGS } from './_参数.mjs';
import { indexFiles, MAX_DEPTH_2 } from './_题库发现.mjs';

const ROOT = libraryRoot();
const __releaseLibLock = acquireLibLock(ROOT, { label: '_撤卡' });
let TX = null;
process.on('exit', () => {
  try {
    if (TX) {
      const r = TX.rollback();
      if (r && r.failed.length) console.error('✖ 撤卡回滚未完成，事务日志与快照已保留：' + r.failed.join('；'));
    }
  } finally { __releaseLibLock(); }
});

const argv = process.argv.slice(2);
const { action, opt } = parseArgs(argv, {
  valueFlags: [...COMMON_VALUE_FLAGS, 'card', 'reason', 'evidence', 'lesson', 'conclusion'],
  boolFlags: ['json', 'help', 'h', 'dry-run', '补做', 'patch'],
});
const fail = m => { console.error('✖ ' + m); process.exit(2); };

const HELP = `用法：node _撤卡.mjs 撤卡 --card <学生>|<卡号> --reason "<原因>" [--evidence "<依据>"] [--lesson "<教训>"] [--dry-run]
  本工具**不删卡**，只把卡整目录搬进 _撤卡留档\ 并清理索引/台账登记。
`;
if (opt.help || opt.h) { console.log(HELP); process.exit(0); }
if (action !== '撤卡') { console.log(HELP); fail('未知动作：' + (action ?? 'undefined')); }
if (!opt.card) fail('必须给 --card <学生>|<卡号>');
if (!opt.reason) fail('必须给 --reason "<原因>"（它会写进撤销记录与留档目录名）');

const today = () => {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
};

/* ---------- 定位卡 ---------- */
const idxFiles = indexFiles(ROOT, [], MAX_DEPTH_2);
const hits = [];
for (const f of idxFiles) {
  const j = readJsonStrict(f, {
    shape: v => !!v && (Array.isArray(v.items) || (!!v.subjects && typeof v.subjects === 'object' && !Array.isArray(v.subjects))),
    what: 'items 数组或 subjects 对象', label: path.basename(f),
  });
  const multi = !!j.subjects && typeof j.subjects === 'object' && !Array.isArray(j.subjects);
  const groups = multi ? Object.entries(j.subjects) : [[j.subject || '', j]];
  for (const [subject, node] of groups) {
    if (!node || !Array.isArray(node.items)) fail('索引学科缺少 items 数组：' + path.relative(ROOT, f) + ' / ' + subject);
    for (const [position, it] of node.items.entries()) {
      const key = j.student + '|' + it.id;
      if (key === opt.card || it.id === opt.card) hits.push({ key, student: j.student, subject, item: it,
        idxFile: f, idx: j, multi, position });
    }
  }
}
if (hits.length > 1) fail('卡片命中多个索引，拒绝猜测：' + opt.card);
const hit = hits[0];
if (!hit) fail('找不到卡：' + opt.card);

const cardDirAbs = path.join(path.dirname(hit.idxFile), ...(hit.multi ? [hit.subject] : []), hit.item.dir || hit.item.id);
const cardDirExists = fs.existsSync(cardDirAbs);
/* ★ 2026-11-28（补做模式）：**半撤卡** —— 目录已搬进留档，但索引/台账没清干净。
   实测：2026-11-27 那次撤 M0071 时，目录搬了、盲解台账清了、配图台账清了，
   **唯独该学生 `_索引.json` 的条目没删** ⇒
     · 配图门禁一直报「该学生|M0071[提到图/表但未登记]」（真库里那道门禁**真红**）；
     · 题库页会指向一条**已不存在的目录**（点进去白屏）。
   ⇒ 撤卡是**多步原子动作**，手工做极易漏一步 ⇒ 本工具提供 `--补做`：
     目录不在（已搬走）⇒ **只补齐**索引与台账登记，不重复搬目录、不重复写留档记录。 */
const PATCH = opt['补做'] || opt.patch;
if (!cardDirExists && !PATCH) {
  fail('卡目录不存在（可能已撤过）：' + cardDirAbs +
    '\n  若确属"半撤卡"（目录已搬走、索引/台账没清），加 --补做 只补齐登记。');
}
if (cardDirExists && PATCH) {
  fail('--补做 用于"目录已不在"的半撤卡；但本次卡目录还在 ⇒ 走正常撤卡流程（不带 --补做）。');
}

/* ---------- 留档目录名 ---------- */
/* 口径：`<卡号>-<描述>-<YYYY-MM-DD>-<原因>`（`_数据区门禁.mjs` 会校验这个形状）。 */
const safe = s => String(s).replace(/[\\/:*?"<>|\s]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const desc = safe(String(hit.item.dir || hit.item.id).replace(/^[A-Z]\d+-/, ''));
const reasonSlug = safe(opt.reason).slice(0, 40);
const archiveName = hit.item.id + '-' + desc + '-' + today() + '-' + reasonSlug;
const archiveAbs = path.join(ROOT, '_撤卡留档', archiveName);

/* ---------- 台账登记 ---------- */
const LEDGERS = [
  { file: '_原卷台账.json', keyPath: 'cards' },
  { file: '_配图台账.json', keyPath: 'cards' },
  { file: '_盲解双路.json', keyPath: 'lanes' },
];
const ledgerHits = [];
for (const L of LEDGERS) {
  const p = path.join(ROOT, L.file);
  if (!fs.existsSync(p)) continue;
  const j = readJsonStrict(p, {
    shape: v => !!v && !!v[L.keyPath] && typeof v[L.keyPath] === 'object' && !Array.isArray(v[L.keyPath]),
    what: L.keyPath + ' 对象', label: L.file,
  });
  const bucket = j[L.keyPath];
  if (Object.prototype.hasOwnProperty.call(bucket, hit.key)) {
    ledgerHits.push({ file: L.file, keyPath: L.keyPath, key: hit.key, value: bucket[hit.key] });
  }
}

/* ---------- 组卷台账：把"这张卡已撤出"写进每一个印过它的批次 ----------
   ★ 2026-12-22（用户报障「不能录入对错」的根因，见文件头 ⑧）：
   撤卡前不碰组卷台账 ⇒ 批次 items 里留着一个索引已无的卡号 ⇒ 整卷批改必然抛错回滚。
   现在：凡是 items 含这个卡号的批次，都登记 `withdrawn[卡号] = {at, reason}`。
   批改侧凭这个标记跳过它（`_标记复习.mjs::withdrawnEvidence`），其余题照常落库。
   ⚠ 这里**只加字段**：不动 items（卷面题号）、不动 results（已判的题）、不动 status
     ——已批改的批次不会因为撤了一张卡就退回待批改。 */
const PAPER_LEDGER = path.join(ROOT, '_组卷台账.json');
const paperHit = [];
if (fs.existsSync(PAPER_LEDGER)) {
  const led = readJsonStrict(PAPER_LEDGER, {
    shape: v => !!v && Array.isArray(v.batches),
    what: '含 batches 数组的组卷台账', label: '_组卷台账.json',
  });
  for (const b of led.batches) {
    if (!b || b.student !== hit.student) continue;
    if (!Array.isArray(b.items) || !b.items.includes(hit.item.id)) continue;
    paperHit.push({ paperId: b.paperId, status: b.status, graded: Object.keys(b.results || {}).length });
  }
}

const plan = [
  ...(PATCH ? [] : [
    '卡目录搬进留档：' + path.relative(ROOT, cardDirAbs) + '  ⇒  ' + path.relative(ROOT, archiveAbs),
    '写撤销记录：' + path.relative(ROOT, path.join(archiveAbs, '_撤销记录.json')),
    '写复原指引：' + path.relative(ROOT, path.join(archiveAbs, '_本批说明.md')),
  ]),
  '从索引移除：' + path.relative(ROOT, hit.idxFile) + ' 的 ' + (hit.subject || '?') + ' 条目（' + hit.item.id + '）',
  ...ledgerHits.map(l => '台账清登记：' + l.file + ' 里的 ' + l.key),
  ...paperHit.map(p => '组卷台账登记「已撤出」：' + p.paperId + '（' + (p.status || '?') +
    (p.graded ? '，已判 ' + p.graded + ' 题' : '') + '）—— 题号保留，批改时跳过该题'),
  '保留（只增不删）：_录题\\t-*.json（录题历史）、_盲解\\ 清稿（盲解留痕）',
  '重跑 生成状态.mjs 重建 _状态.json（派生件）',
  ...(PATCH ? ['（补做模式：目录已在留档，不重复搬、不重写留档记录）'] : []),
];

if (opt['dry-run']) {
  console.log('\n═══ 撤卡预案（--dry-run，未写盘）═══');
  console.log('卡：' + hit.key + '（' + (hit.subject || '?') + '）');
  for (const p of plan) console.log('  · ' + p);
  process.exit(0);
}

/* ---------- 执行 ---------- */
if (!PATCH && fs.existsSync(archiveAbs)) fail('留档目录已存在（可能已撤过）：' + archiveAbs);
TX = openTransaction(ROOT, { label: '_撤卡 ' + hit.key });
if (!PATCH) {
  /* ① 搬目录（先建留档根） */
  TX.mkdir(path.join(ROOT, '_撤卡留档'));
  TX.move(cardDirAbs, archiveAbs);
}

/* ② 撤销记录 + 复原指引 */
const record = {
  cardId: hit.item.id,
  cardDir: hit.item.dir,
  cardPath: path.relative(ROOT, cardDirAbs).split(path.sep).join('/'),
  card: JSON.parse(JSON.stringify(hit.item)),
  index: { file: path.relative(ROOT, hit.idxFile).split(path.sep).join('/'),
    shape: hit.multi ? 'subjects' : 'items', subject: hit.subject, position: hit.position },
  ledgers: ledgerHits,
  student: hit.student,
  subject: hit.subject || '',
  withdrawnAt: today(),
  reason: String(opt.reason),
  correctionEvidence: String(opt.evidence || opt.reason),
  conclusion: String(opt.conclusion || '按用户指令从题库移除并撤卡留档；留档目录内保留卡面四件套与撤销记录，可随时复原。'),
  lesson: String(opt.lesson || ''),
};
if (!PATCH) TX.writeJson(path.join(archiveAbs, '_撤销记录.json'), record);

const restoreMd = `# 撤卡留档 · ${archiveName}

- 卡号：${hit.item.id}（${hit.student}/${hit.subject || '?'}）
- 原卡目录：${record.cardPath}
- 撤卡日期：${today()}
- 原因：${String(opt.reason)}

## 怎么复原

1. 确认 \`_撤销记录.json\` 的 \`cardPath\` 尚不存在，把**本留档目录整份**搬回库根下的该相对路径（\`${record.cardPath}\`）；
2. 按记录的 \`index.file\` 打开索引（\`${record.index.file}\`），在 ${hit.multi ? '`subjects[' + JSON.stringify(hit.subject) + '].items`' : '`items`'} 的原序号 \`index.position\` 插回 \`card\` 原条目；先确认卡号未被占用，不覆盖其它条目。本记录已保留全部原条目，不依赖会轮转的历史备份；
3. 按记录的 \`ledgers\` 逐条恢复：打开每条的 \`file\`，把 \`value\` 原样补回 \`keyPath\` 对象的 \`key\` 键（${ledgerHits.length ? ledgerHits.map(l => '`' + l.file + '`').join(' / ') : '本卡没有台账登记'}）；键已存在时先核对，不能覆盖后来写入的证据；
4. 跑 \`node src\\tools\\生成状态.mjs\` 重建状态包。

⚠ 复原前先确认卡号没被别的卡占用（同一学科内卡号唯一）。
`;
if (!PATCH) TX.writeText(path.join(archiveAbs, '_本批说明.md'), restoreMd);

/* ③ 从索引移除 */
{
  const j = hit.idx;
  const bucket = j.subjects ? j.subjects[hit.subject] : j;
  const before = bucket.items.length;
  bucket.items = bucket.items.filter(x => x.id !== hit.item.id);
  /* ★ 2026-11-29：走**索引写守卫**。
     ⚠ 撤卡是**整条移除**（不是"同卡丢字段"）⇒ 守卫不会误报（条目不在新对象里了）。
     ⇒ 保留守卫是为了**统一入口**：将来若有别的写索引路径忘了带守卫，这里仍是一道网。 */
  writeIndexGuarded(hit.idxFile, j, {
    write: (f, o) => TX.writeJson(f, o, { backup: true }),
    label: '_撤卡 ' + hit.item.id,
  });
  console.log('  · 索引移除：' + hit.subject + ' ' + before + ' → ' + bucket.items.length + ' 条');
}

/* ④ 台账清登记 */
for (const l of ledgerHits) {
  const p = path.join(ROOT, l.file);
  const j = readJsonStrict(p, { label: l.file });
  delete j[l.keyPath][l.key];
  TX.writeJson(p, j, { backup: true });
  console.log('  · 台账清登记：' + l.file + ' 删掉 ' + l.key);
}

/* ⑤ 组卷台账登记「已撤出」（★ 2026-12-22，见文件头 ⑧）——
   与上面"清登记"方向相反：那三个台账是**证据索引**（卡不在了就该清），
   而组卷台账记的是**印过的纸卷**（纸还在孩子手上，不能假装没印过）。
   所以这里**加标记不删行**：items 原样、results 原样、status 原样。 */
if (paperHit.length) {
  const led = readJsonStrict(PAPER_LEDGER, {
    shape: v => !!v && Array.isArray(v.batches),
    what: '含 batches 数组的组卷台账', label: '_组卷台账.json',
  });
  let touched = 0;
  for (const b of led.batches) {
    if (!b || b.student !== hit.student) continue;
    if (!Array.isArray(b.items) || !b.items.includes(hit.item.id)) continue;
    b.withdrawn = b.withdrawn || {};
    /* 幂等：已有标记只补空字段，不覆盖首次撤卡日期/原因（撤了又复原再撤是另一件事，
       但历史标记是"这张纸上的这一题曾经撤出过"的事实，不该被后来的覆盖）。 */
    const prev = b.withdrawn[hit.item.id] || {};
    b.withdrawn[hit.item.id] = {
      at: prev.at || today(),
      reason: prev.reason || String(opt.reason),
      by: prev.by || '_撤卡',
      /* 补做模式下本次没新建留档目录（那是上次做的）⇒ 只继承已有 archive，不写本次算出的名字。 */
      ...(prev.archive ? { archive: prev.archive } : (PATCH ? {} : { archive: archiveName })),
    };
    touched++;
  }
  if (touched) {
    TX.writeJson(PAPER_LEDGER, led, { backup: true });
    console.log('  · 组卷台账：' + touched + ' 个批次的 ' + hit.item.id + ' 登记为「已撤出」（题号保留，批改时跳过）');
  }
}

TX.commit(); TX = null;
console.log('\n✔ 撤卡完成：' + hit.key + '  ⇒  ' + path.relative(ROOT, archiveAbs));
console.log('  下一步：跑 `node src\\tools\\生成状态.mjs` 重建 _状态.json（派生件）。');
