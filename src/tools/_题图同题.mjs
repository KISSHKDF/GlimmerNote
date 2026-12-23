#!/usr/bin/env node
/**
 * 错题本 · 题图同题门禁（2026-12-23 建）
 *
 * 为什么必须存在（M0159 事故的机制层根因）：
 *   旧门禁只证明「截图是原页某一块」「裁图不空白」「盒子里有墨」，
 *   没有一条门禁证明「这块图是卡面这道题」。于是 11-04 那一批相邻题错位取框、
 *   以及后续改卡时只换题干不换截图，全部能通过旧门禁并进入组卷池。
 *
 * 本门禁把「同题核验」变成可机械复核的证据：
 *   - `_工具/题图核对.json` 为每张在册卡存一条核验记录（status/imgSha/qSha/loc/evidence）；
 *   - 门禁重算当前 `原卷截图.jpg` 的 sha、当前 `question` 的 sha、以及
 *     `_原卷台账.json{page,box}` 与 `_裁图记录.json.normBox` 的位置指纹 loc；
 *     三者任一变化（换图 / 改题干 / 改整页 / 改红框 / 换裁图框）⇒ 旧核验立即失效；
 *   - 任何状态不在白名单、缺核验记录、缺证据文字 ⇒ 一律拒绝（fail-closed）。
 *
 * 同题核验由人工/OCR 证据完成后用 `导入`/`登记` 写入；本工具不凭"图不空白"自动放行。
 *
 * 用法：
 *   node _题图同题.mjs 门禁 [--student 学生A] [--ids M0001,M0002] [--json] [--allow-empty]
 *   node _题图同题.mjs 状态 [--json]
 *   node _题图同题.mjs 登记 --key "学生A|M0001" --status verified --evidence "…" [--by …] [--date YYYY-MM-DD]
 *   node _题图同题.mjs 导入 --from entries.json   # [{key,status,evidence,by,date}, …]
 *
 * 退出码：0=全过；1=有卡未过/核验台账缺失或损坏；2=用法错误。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { libraryRoot } from './_库根.mjs';
import { parseArgs, COMMON_VALUE_FLAGS } from './_参数.mjs';
import { readJsonStrict, writeJsonAtomic, acquireLibLock } from './_安全写.mjs';
import { indexFiles } from './_题库发现.mjs';

const LEDGER_REL = '_工具/题图核对.json';
const ORIG_REL = '_原卷台账.json';
const OK_STATUSES = new Set([
  'verified', 'manual_verified', 'text_match', 'text_in_box', 'captured_qno', 'box_text_hit', 'layout_match',
]);

const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const shaText = s => sha256(Buffer.from(String(s), 'utf8'));
export const maskQuestion = q => String(q || '').replace(/<[^>]+>/g, '').replace(/\s+/g, '').trim();
const validBox = b => Array.isArray(b) && b.length === 4 && b.every(n => Number.isFinite(Number(n)) && Number(n) >= 0 && Number(n) <= 1);
const boxText = b => b.map(n => Number(n).toFixed(6)).join(',');
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const normRel = s => String(s || '').replace(/\\/g, '/');

/** 从 `_裁图记录.json` 找出「原卷截图」那一条的 normBox。
 *  注意：配图整改会写只含题图.jpg 的 sidecar（M0070 实例）⇒ 不得把它当裁图记录。 */
export function sidecarCropBox(rec) {
  if (!rec || typeof rec !== 'object') return null;
  const arr = Array.isArray(rec.crops) ? rec.crops.filter(Boolean) : [];
  const one = arr.find(x => /原卷截图/.test(String(x.out || ''))) || (arr.length === 1 ? arr[0] : null);
  for (const x of [one, rec]) {
    if (!x || typeof x !== 'object') continue;
    if (x.out != null && !/原卷截图/i.test(String(x.out))) continue;
    if (validBox(x.normBox)) return x.normBox.map(Number);
  }
  return null;
}

/** 位置指纹：整页路径 + 原卷台账红框 + 裁图记录框。任何一项被改，旧核验失效。 */
export function locationDigest(page, ledgerBox, cropBox) {
  if (!page || !validBox(ledgerBox) || !validBox(cropBox)) return null;
  return shaText(`${normRel(page)}|${boxText(ledgerBox)}|${boxText(cropBox)}`);
}

export function cardDirOf(indexFile, indexJson, subject, item) {
  const base = Array.isArray(indexJson.items)
    ? path.dirname(indexFile)
    : path.join(path.dirname(indexFile), subject);
  return path.join(base, String(item.dir || item.id));
}

function cardsFromIndexes(ROOT) {
  const out = [];
  for (const file of indexFiles(ROOT).sort()) {
    const j = readJsonStrict(file, { label: path.basename(file) });
    const rows = [];
    if (Array.isArray(j.items)) for (const item of j.items) rows.push({ item, subject: j.subject || '' });
    if (j.subjects && typeof j.subjects === 'object') {
      for (const [subject, node] of Object.entries(j.subjects)) for (const item of (node?.items || [])) rows.push({ item, subject });
    }
    for (const { item, subject } of rows) {
      if (!item || !item.id) continue;
      out.push({ key: `${j.student}|${item.id}`, student: j.student, subject, item,
        dirAbs: cardDirOf(file, j, subject, item) });
    }
  }
  return out;
}

/** 读取同题核验真源与定位台账；不抛异常给调用方，返回可判定的上下文。 */
export function loadSameQuestionContext(root) {
  const file = path.join(root, LEDGER_REL);
  const ctx = { root, present: fs.existsSync(file), error: '', entries: {}, orig: {}, file };
  try {
    const of = path.join(root, ORIG_REL);
    if (fs.existsSync(of)) {
      const od = readJsonStrict(of, { label: path.basename(of) });
      ctx.orig = (od && od.cards && typeof od.cards === 'object') ? od.cards : {};
    }
  } catch (e) { ctx.error = '原卷台账读不出：' + String(e && e.message || e); }
  if (!ctx.present) return ctx;
  try {
    const doc = readJsonStrict(file, { label: path.basename(file) });
    if (!doc || typeof doc !== 'object' || Array.isArray(doc) || !doc.entries || typeof doc.entries !== 'object' || Array.isArray(doc.entries)) {
      ctx.error = '核验台账形状异常（缺 entries 对象）';
      return ctx;
    }
    ctx.entries = doc.entries;
    ctx.doc = doc;
  } catch (e) { ctx.error = '核验台账读不出：' + String(e && e.message || e); return ctx; }
  return ctx;
}

/** 计算一张卡当前的三项指纹与缺项原因。 */
export function currentCardState(root, key, item, dirAbs, ctx) {
  const st = { key, imgSha: null, qSha: shaText(maskQuestion(item?.question)), loc: null,
    page: '', ledgerBox: null, cropBox: null, why: [] };
  if (!dirAbs) { st.why.push('找不到卡目录'); return st; }
  const img = path.join(dirAbs, '原卷截图.jpg');
  if (!fs.existsSync(img)) st.why.push('缺原卷截图.jpg');
  else {
    try { st.imgSha = sha256(fs.readFileSync(img)); }
    catch (e) { st.why.push('原卷截图读不出：' + e.message); }
  }
  const led = ctx && ctx.orig ? ctx.orig[key] : null;
  if (!led || !led.page) st.why.push('原卷台账缺 page');
  else st.page = led.page;
  if (led && validBox(led.box)) st.ledgerBox = led.box.map(Number);
  else st.why.push('原卷台账缺合法 box');
  try {
    const scf = path.join(dirAbs, '_裁图记录.json');
    if (fs.existsSync(scf)) {
      const sc = JSON.parse(fs.readFileSync(scf, 'utf8').replace(/^\uFEFF/, ''));
      st.cropBox = sidecarCropBox(sc);
    }
  } catch { /* 下面统一缺框 */ }
  if (!st.cropBox) st.why.push('裁图记录缺原卷截图 normBox');
  if (st.page && st.ledgerBox && st.cropBox) st.loc = locationDigest(st.page, st.ledgerBox, st.cropBox);
  return st;
}

/** 单卡判定：既用于本工具门禁，也供 `_标记复习` 准入/组卷共用（唯一实现）。 */
export function sameQuestionCheck(ctx, key, item, dirAbs) {
  if (!ctx || !ctx.present) return { ok: true, why: '', skipped: true };
  if (ctx.error) return { ok: false, why: '题图同题核验台账不可用：' + ctx.error };
  const st = currentCardState(ctx.root || ROOT_FOR_CHECK, key, item, dirAbs, ctx);
  const e = ctx.entries[key];
  if (!e) return { ok: false, why: '题图同题未核验（缺核对记录）' };
  if (!OK_STATUSES.has(String(e.status || ''))) return { ok: false, why: '题图同题状态=' + String(e.status || '（空）') };
  if (st.why.length) return { ok: false, why: '题图同题证据不完整：' + st.why.join('；') };
  if (e.imgSha !== st.imgSha) return { ok: false, why: '原卷截图已变，需重新题图同题核验' };
  if (e.qSha !== st.qSha) return { ok: false, why: '题干已变，需重新题图同题核验' };
  if (!e.loc) return { ok: false, why: '核对记录缺位置指纹 loc（需按新版工具重登）' };
  if (e.loc !== st.loc) return { ok: false, why: '整页/红框/裁图框已变，需重新题图同题核验' };
  if (!String(e.evidence || '').trim()) return { ok: false, why: '核对记录缺同题证据文字' };
  return { ok: true, why: '' };
}
/* 单独变量避免把 ROOT 作为导入期可变量传给纯函数；入口/导入时会被赋值为当前库根。 */
let ROOT_FOR_CHECK = '';

/* 本文件既被 `_标记复习.mjs` import（纯函数），也是 CLI；只有作为入口时才解析 argv。
   ⚠ 不守这道门，import 时会拿调用方的 argv 当自己的动作名 ⇒ `_标记复习.mjs 准入` 会报"未知动作：准入"。 */
const IS_MAIN = (() => {
  try { return path.resolve(process.argv[1] || '') === path.resolve(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (IS_MAIN) {
const { action, opt, positional } = parseArgs(process.argv.slice(2), {
  valueFlags: [...COMMON_VALUE_FLAGS, 'key', 'status', 'from'],
  boolFlags: ['json', 'allow-empty', 'replace', 'help', 'h'],
});
if (opt.help || opt.h || !action) {
  console.log('用法：node _题图同题.mjs 门禁 [--json] [--student 学生A] [--ids M0001,M0002] [--allow-empty]');
  console.log('      node _题图同题.mjs 状态 [--json]');
  console.log('      node _题图同题.mjs 登记 --key "学生A|M0001" --status verified --evidence "…" [--by …] [--date YYYY-MM-DD]');
  console.log('      node _题图同题.mjs 导入 --from entries.json');
  process.exit(opt.help || opt.h ? 0 : 2);
}
if (opt.data) process.env.CTB_DATA = path.resolve(String(opt.data));
let ROOT = '';
try { ROOT = libraryRoot(); ROOT_FOR_CHECK = ROOT; }
catch (e) { console.error('✖ ' + e.message); process.exit(2); }
const LEDGER = path.join(ROOT, LEDGER_REL);

function selectCards(all) {
  const student = opt.student ? String(opt.student).trim() : '';
  const wantIds = opt.ids ? new Set(String(opt.ids).split(',').map(s => s.trim().toUpperCase()).filter(Boolean)) : null;
  return all.filter(x => x.item.status === '在册' &&
    (!student || x.student === student) &&
    (!wantIds || wantIds.has(String(x.item.id).toUpperCase())));
}

if (action === '门禁') {
  const cards = selectCards(cardsFromIndexes(ROOT));
  const allowEmpty = !!opt['allow-empty'];
  const ctx = loadSameQuestionContext(ROOT);
  const problems = [];
  if (!ctx.present) problems.push('_工具/题图核对.json 缺失（尚未核验）');
  else if (ctx.error) problems.push(ctx.error);
  let passed = 0;
  if (!ctx.error) {
    for (const c of cards) {
      const r = sameQuestionCheck(ctx, c.key, c.item, c.dirAbs);
      if (r.ok) passed++;
      else problems.push(`${c.key}[${r.why}]`);
    }
  }
  if (!allowEmpty && cards.length === 0 && problems.length === 0) problems.push('筛选命中 0 张（空集不算通过；确实空库加 --allow-empty）');
  const ok = problems.length === 0;
  const out = { ok, action: '门禁', checked: cards.length, passed, failed: cards.length - passed,
    problems, byStatus: Object.fromEntries([...OK_STATUSES].map(s => [s, Object.values(ctx.entries || {}).filter(e => e?.status === s).length])) };
  if (opt.json) console.log(JSON.stringify(out));
  else {
    console.log(`题图同题门禁：通过 ${passed} / ${cards.length}，未通过 ${problems.length}`);
    for (const p of problems.slice(0, 20)) console.log('  FAIL ' + p);
    if (problems.length > 20) console.log(`  … 还有 ${problems.length - 20} 条`);
    if (ok) console.log(`PASS ${passed}/${cards.length}：全部在册卡均有同题核验且截图/题干/题目框/裁图框未漂移`);
  }
  process.exit(ok ? 0 : 1);
}

if (action === '状态') {
  const cards = cardsFromIndexes(ROOT).filter(x => x.item.status === '在册');
  const ctx = loadSameQuestionContext(ROOT);
  const rows = cards.map(c => ({ key: c.key, status: ctx.entries?.[c.key]?.status || (ctx.error ? 'ledger-error' : 'missing'), ...sameQuestionCheck(ctx, c.key, c.item, c.dirAbs) }));
  const by = {};
  for (const r of rows) by[r.status] = (by[r.status] || 0) + 1;
  const out = { ok: rows.every(r => r.ok), total: rows.length, passed: rows.filter(r => r.ok).length, by, problems: rows.filter(r => !r.ok).slice(0, 30) };
  if (opt.json) console.log(JSON.stringify(out));
  else console.log(`题图同题状态：通过 ${out.passed}/${out.total}｜` + Object.entries(by).map(([k, v]) => `${k}=${v}`).join(' / '));
  process.exit(out.ok ? 0 : 1);
}

if (action === '登记' || action === '导入') {
  const ctx = loadSameQuestionContext(ROOT);
  if (ctx.present && ctx.error) { console.error('✖ ' + ctx.error); process.exit(1); }
  let inputs = [];
  if (action === '导入') {
    if (!opt.from) { console.error('导入需要 --from <json>'); process.exit(2); }
    let raw;
    try { raw = JSON.parse(fs.readFileSync(String(opt.from), 'utf8').replace(/^\uFEFF/, '')); }
    catch (e) { console.error('✖ 读不出导入文件：' + e.message); process.exit(2); }
    if (Array.isArray(raw)) inputs = raw;
    else if (raw && typeof raw === 'object') inputs = Object.entries(raw).map(([key, v]) => ({ key, ...v }));
    else { console.error('✖ 导入文件须为数组或 {key: {…}}'); process.exit(2); }
  } else {
    const keys = String(opt.key || '').split(',').map(s => s.trim()).filter(Boolean);
    if (!keys.length) { console.error('登记需要 --key "学生|编号"'); process.exit(2); }
    inputs = keys.map(key => ({ key, status: opt.status || 'verified', evidence: opt.evidence || '', by: opt.by || '人工核验', date: opt.date || today() }));
  }
  const cards = cardsFromIndexes(ROOT);
  const map = new Map(cards.map(c => [c.key, c]));
  const oldEntries = ctx.entries || {};
  const next = { version: 2, generatedAt: today(), note: '题图同题核验台账：status=同题证据类型；imgSha/qSha/loc 任一变化即失效；由 _题图同题.mjs 维护（写入走安全写+库锁）', entries: opt.replace ? {} : { ...oldEntries } };
  let n = 0;
  const bad = [];
  const prepared = [];
  for (const input of inputs) {
    const key = String(input.key || '').trim();
    const c = map.get(key);
    if (!c) { bad.push(`${key || '(空key)'}: 在册题库中无此卡`); continue; }
    if (!OK_STATUSES.has(String(input.status || ''))) { bad.push(`${key}: 非法 status=${input.status}`); continue; }
    if (!String(input.evidence || '').trim()) { bad.push(`${key}: 缺 evidence`); continue; }
    const st = currentCardState(ROOT, key, c.item, c.dirAbs, { orig: ctx.orig });
    if (!st.imgSha || !st.loc) { bad.push(`${key}: 截图或定位不完整（${st.why.join('；')}）`); continue; }
    prepared.push({ key, rec: {
      key, status: String(input.status), imgSha: st.imgSha, qSha: st.qSha, loc: st.loc,
      evidence: String(input.evidence).trim(), method: String(input.method || input.status), by: String(input.by || '人工核验'),
      verifiedAt: String(input.date || input.verifiedAt || today()), n: oldEntries[key]?.n,
    } });
  }
  if (bad.length) {
    console.error('✖ 拒绝写入，以下输入不合法：');
    for (const b of bad) console.error('  - ' + b);
    process.exit(1);
  }
  const release = acquireLibLock(ROOT, { label: '_题图同题·' + action });
  process.on('exit', release);
  try {
    for (const { key, rec } of prepared) {
      const prev = oldEntries[key] || {};
      next.entries[key] = { ...rec, n: prev.n ?? Object.keys(next.entries).length };
      n++;
    }
    writeJsonAtomic(LEDGER, next, { backup: true, indent: 1, newline: true });
    console.log(`已${action === '导入' ? '导入' : '登记'} ${n} 条题图同题核验 → ${LEDGER_REL}`);
  } finally { release(); }
  process.exit(0);
}

console.error('未知动作：' + action + '\n可用：门禁 / 状态 / 登记 / 导入');
process.exit(2);
}
