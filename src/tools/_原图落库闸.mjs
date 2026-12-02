#!/usr/bin/env node
/**
 * 原图落库闸（2026-12-03）：**建卡时原图必须先有家**，否则拒绝入库。
 *
 * ## 为什么要有这道闸（真实事故）
 *   2026-10-12 处理某批作业时，建卡脚本只把**裁好的单题图**写进卡目录，
 *   整页原件留在工作目录（`D:\11\`）；次日（10-13 11:35）工作目录被删进回收站。
 *   ⇒ 整页母本**从未进过任何库** ⇒ 10 张卡在 10-16 被判「素材灭失」并豁免门禁，
 *   一路绿灯直到 2026-12-02 才从回收站捞回来。
 *   根子：`入库` 当时的原文是「找不到原图…**这不拦入库**（卡面内容已经齐了）」。
 *
 * ## 这道闸的判据（两条都要过）
 *   ① **工作家**：整页原件住在 `<小名>\<学科>\原卷\<批次>\` 之下（N10 唯一形态）
 *      —— 页面能显示它（静态服务只放行路径段不以 `_` 开头的位置）。
 *   ② **保全家**：同一份字节在 `_原图\<桶>\<sha>.<ext>` 里有对象（P10「恰好两个家」）
 *      —— 它是"那一份备份"，丢了就真丢了。
 *
 * ## 为什么是"拒绝"而不是"警告"
 *   原图是**唯一不可复现的数据**。卡面内容（题干/答案/解析）都能从原图重推，
 *   反过来不行 —— 没有整页母本，这张卡就只剩一张裁图，溯源链断在上游。
 *   警告式的闸（"建议补回原图"）在真实事故里**一次都没拦住过任何东西**。
 *
 * ## 用法
 *   node _原图落库闸.mjs --src <库内相对路径> --student <小名> --subject <学科>
 *       [--batch <批次目录名>] [--json]
 *   node _原图落库闸.mjs --src <库内相对路径> --student <小名> --subject <学科>
 *       --place            # 只报"应该放哪"，不判红（给人工看的建议）
 *
 *   退出码：0 = 两个家都在（或 --place）；1 = 缺家（拒绝）；2 = 用法错。
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { libraryRoot } from './_库根.mjs';
import { parseArgs } from './_参数.mjs';

const ROOT = libraryRoot();
const STORE = path.join(ROOT, '_原图');

const { opt: opt, positional: pos } = parseArgs(process.argv.slice(2), {
  valueFlags: ['src', 'student', 'subject', 'batch'],
  boolFlags: ['place', 'json'],
});
const src = opt.src ? String(opt.src).replace(/\\/g, '/') : null;
const student = opt.student ? String(opt.student) : null;
const subject = opt.subject ? String(opt.subject) : null;
const batch = opt.batch ? String(opt.batch) : null;
const PLACE_ONLY = !!opt.place;
const JSON_OUT = !!opt.json;

if (!src) {
  console.error('用法：node _原图落库闸.mjs --src <库内相对路径> --student <小名> --subject <学科> [--batch <批次目录名>] [--place] [--json]');
  process.exit(2);
}

const sha256File = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

/** 保全家：sha（写）→ 对象相对路径 */
function storeObject(sha) {
  const bucket = sha.slice(0, 2);
  const dir = path.join(STORE, bucket);
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  for (const e of ents) {
    if (!e.isFile()) continue;
    const m = e.name.match(/^([0-9a-f]{64})\./i);
    if (m && m[1].toLowerCase() === sha.toLowerCase()) return path.join(bucket, e.name);
  }
  return null;
}

const srcAbs = path.resolve(ROOT, src);
const insideRoot = srcAbs === path.resolve(ROOT) || srcAbs.startsWith(path.resolve(ROOT) + path.sep);

const result = {
  ok: false, src, student, subject, batch: batch || null,
  problems: [], hints: [],
  srcExists: false, srcAbsolute: false, sha: null,
  inWorkHome: false, workHomeRel: null,
  inStore: false, storeRel: null,
  suggestedRel: null,
};

if (!insideRoot) {
  result.problems.push('原图路径越出库根（不是库内相对路径）：' + src);
} else if (!fs.existsSync(srcAbs) || !fs.statSync(srcAbs).isFile()) {
  result.problems.push('原图不在库内：' + src + '（入库前必须先把整页原件放进库）');
} else {
  result.srcExists = true;
  result.srcAbsolute = srcAbs;
  result.sha = sha256File(srcAbs);
  const st = storeObject(result.sha);
  if (st) { result.inStore = true; result.storeRel = '_原图/' + st.replace(/\\/g, '/'); }
  else result.problems.push('保全家没有这份字节（原图必须有两个家：工作家 + 保全家）—— sha ' + result.sha.slice(0, 16) + '…');

  /* 工作家：<小名>\<学科>\原卷\<批次>\ 之下 */
  if (student && subject) {
    const b = batch || '_未分批';
    const rel = `${student}/${subject}/原卷/${b}/${path.basename(srcAbs)}`;
    result.suggestedRel = rel;
    const whAbs = path.resolve(ROOT, rel);
    if (fs.existsSync(whAbs) && sha256File(whAbs) === result.sha) {
      result.inWorkHome = true; result.workHomeRel = rel;
    } else if (PLACE_ONLY) {
      result.hints.push('建议放到工作家：' + rel);
    } else {
      result.problems.push('工作家没有这份字节（原图必须住在 <小名>\\<学科>\\原卷\\<批次>\\ 之下）—— 建议放到：' + rel);
    }
  } else if (!PLACE_ONLY) {
    result.problems.push('闸门需要 --student 与 --subject 才能判断工作家落点');
  }
}

result.ok = result.problems.length === 0;

if (JSON_OUT) {
  process.stdout.write(JSON.stringify(result, null, 1) + '\n');
} else {
  console.log('【原图落库闸】' + (PLACE_ONLY ? '（--place：只给建议，不判红）' : ''));
  if (!result.srcExists) console.log('  ✖ 原图不在库内：' + src);
  else {
    console.log('  原图 = ' + src);
    console.log('  sha  = ' + String(result.sha).slice(0, 16) + '…');
    console.log('  工作家 = ' + (result.inWorkHome ? '✔ ' + result.workHomeRel : '✖ 缺'));
    console.log('  保全家 = ' + (result.inStore ? '✔ ' + result.storeRel : '✖ 缺'));
  }
  for (const h of result.hints) console.log('  · ' + h);
  for (const p of result.problems) console.log('  ✖ ' + p);
  if (result.ok) console.log('  ✔ 两个家都在 ⇒ 允许入库');
  else if (!PLACE_ONLY) console.log('  ⇒ 拒绝：原图是唯一不可复现的数据，没有两个家就不许入库');
}
process.exit(result.ok ? 0 : (PLACE_ONLY ? 0 : 1));
