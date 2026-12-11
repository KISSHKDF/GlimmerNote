/**
 * 考前突击的独立事件账。import 不读库根、不取锁、不写盘。
 * 调用方须在库锁内 load → plan → tx.writeJson → commit；只写 cramLogPath(root)。
 * 普通复习的 reviews / nextDue / Elo / 掌握判定不消费这里的事件。
 *
 * v1：{version:1, events:[cram|undo]}；旧事件永不改写或删除。
 * cramBatches(loadCramLog(root)) 是唯一投影，status = 已记录 | 已撤销。
 * --session 对应 sessionId：相同完整输入幂等，冲突拒绝，撤销后重试不复活。
 */
import fs from 'fs';
import path from 'path';
import { readJsonStrict } from './_安全写.mjs';

export const CRAM_VERSION = 1;
export const cramLogPath = root => path.join(root, '_复习日志', 'cram.json');
const object = x => !!x && typeof x === 'object' && !Array.isArray(x);
const own = (o, key) => Object.prototype.hasOwnProperty.call(o, key);
const GRADERS = ['', '家长', '孩子', 'AI辅助'];
const RESULTS = ['对', '半对', '错'];
const ID_RE = /^[A-Z][A-Z0-9_-]{0,63}$/;
const PAPER_RE = /^C(\d{8})-([0-9]{2,})$/;
const fail = why => { throw new Error('[突击练习] ' + why + '；本次未写入突击记录'); };

function text(value, label, required = true, max = 1000) {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string') fail(label + ' 必须是' + (required ? '非空' : '') + '字符串');
  const s = value.trim();
  if ((required && !s) || s.length > max || /[\u0000-\u001f]/.test(s)) fail(label + ' 为空、过长或含控制字符');
  return s;
}
export function cramDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail('date 必须是 YYYY-MM-DD');
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(0);
  date.setUTCFullYear(y, m - 1, d);
  if (y < 1 || date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) fail('date 不是真实日期：' + value);
  return value;
}
function grader(value) {
  const s = text(value, 'by', false, 20);
  if (!GRADERS.includes(s)) fail('by 只能是 家长 / 孩子 / AI辅助，或省略');
  return s;
}
function paper(value) {
  const s = text(value, 'paper', true, 50), m = PAPER_RE.exec(s);
  if (!m || !Number.isSafeInteger(Number(m[2])) || Number(m[2]) < 1 || String(Number(m[2])).padStart(2, '0') !== m[2]) fail('paper 必须是 C日期-序号');
  cramDate(m[1].replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3'));
  return s;
}
function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) fail('事件 ts 不是有效 ISO 时间戳');
  return value;
}
function normalizedResults(value) {
  if (!object(value) || !Object.keys(value).length) fail('results 必须包含至少一道题');
  const pairs = new Map();
  for (const [key, result] of Object.entries(value)) {
    const id = text(key, '题号', true, 64).toUpperCase();
    if (!ID_RE.test(id) || pairs.has(id)) fail('题号非法或重复：' + id);
    if (!RESULTS.includes(result)) fail('非法结果：' + id + '=' + result + '（只能 对/半对/错）');
    pairs.set(id, result);
  }
  return Object.fromEntries([...pairs].sort(([a], [b]) => a.localeCompare(b)));
}
export function parseCramResults(value) {
  if (typeof value !== 'string' || !value.trim()) fail('需要非空 --results');
  const pairs = new Map();
  for (const pair of value.replace(/＝/g, '=').split(/[,;，；]/)) {
    const m = /^\s*([^=]+?)\s*=\s*([^=]+?)\s*$/.exec(pair);
    if (!m) fail('结果格式应为 编号=对|半对|错：' + pair);
    const id = m[1].trim().toUpperCase();
    if (pairs.has(id)) fail('结果串有重复编号：' + id);
    pairs.set(id, m[2].trim());
  }
  return normalizedResults(Object.fromEntries(pairs));
}
function request(input) {
  if (!object(input)) fail('突击输入不是对象');
  return {
    student: text(input.student, 'student', true, 200),
    subject: text(input.subject, 'subject', true, 200),
    sessionId: text(input.sessionId, 'session（必填幂等键）', true, 4096),
    date: cramDate(input.date),
    results: normalizedResults(input.results),
    by: grader(input.by),
    note: text(input.note, 'note', false, 4000),
  };
}
function equalInput(a, b) {
  return ['student', 'subject', 'sessionId', 'date', 'by', 'note'].every(k => a[k] === b[k]) &&
    JSON.stringify(normalizedResults(a.results)) === JSON.stringify(normalizedResults(b.results));
}

/** 同时验证结构与事件引用，坏账不能被当成空历史或在追加时固化。 */
export function assertCramLog(log) {
  if (!object(log) || log.version !== CRAM_VERSION || !Array.isArray(log.events)) fail('cram.json 结构异常或版本不支持');
  const papers = new Map(), sessions = new Set(), undone = new Set();
  for (const event of log.events) {
    if (!object(event) || event.version !== CRAM_VERSION || !['cram', 'undo'].includes(event.type)) fail('事件结构异常或版本不支持');
    const id = paper(event.paperId);
    if (id !== event.paperId) fail('事件 paperId 含非规范空白');
    timestamp(event.ts);
    if (event.type === 'cram') {
      const canonical = request(event);
      if (!equalInput(event, canonical) || Object.entries(event.results).some(([key]) => !ID_RE.test(key))) fail('记录字段不是规范值');
      if (!Array.isArray(event.items) || !event.items.length || new Set(event.items).size !== event.items.length ||
          event.items.length !== Object.keys(canonical.results).length || !event.items.every(key => own(canonical.results, key))) fail('items 与 results 不一致');
      if (!id.startsWith('C' + event.date.replace(/-/g, '') + '-')) fail('批次号与练习日期不一致');
      if (papers.has(id) || sessions.has(event.sessionId)) fail('历史有重复 paperId 或 sessionId');
      papers.set(id, event); sessions.add(event.sessionId);
    } else {
      if (!papers.has(id) || undone.has(id)) fail('撤销事件引用未知或已撤销批次：' + id);
      cramDate(event.date);
      if (grader(event.by) !== event.by || text(event.note, '撤销 note', false, 4000) !== event.note) fail('撤销字段不是规范值');
      undone.add(id);
    }
  }
  return log;
}
export function loadCramLog(root) {
  const file = cramLogPath(root);
  if (!fs.existsSync(file)) return { version: CRAM_VERSION, events: [] };
  return assertCramLog(readJsonStrict(file, { label: '_复习日志/cram.json' }));
}
/** 返回副本，调用方显示/筛选投影时不能污染不可变事件。 */
export function cramBatches(log) {
  assertCramLog(log);
  const batches = new Map();
  for (const event of log.events) {
    if (event.type === 'cram') {
      batches.set(event.paperId, { ...event, items: event.items.slice(), results: { ...event.results }, status: '已记录' });
    } else {
      Object.assign(batches.get(event.paperId), {
        status: '已撤销', undoneAt: event.ts, undoDate: event.date, undoBy: event.by, undoNote: event.note,
      });
    }
  }
  return [...batches.values()];
}

/** 纯规划：相同 session 的重试只返回历史；不同输入拒绝覆盖。 */
export function planCramRecord(log, input, now = new Date().toISOString()) {
  const batches = cramBatches(log), data = request(input);
  const existing = batches.find(b => b.sessionId === data.sessionId);
  if (existing) {
    if (!equalInput(existing, data)) fail('session 已存在但输入冲突：' + data.sessionId);
    return { log, batch: existing, paperId: existing.paperId, changed: false, idempotent: true };
  }
  const prefix = 'C' + data.date.replace(/-/g, '') + '-';
  let seq = 0;
  for (const b of batches) if (b.paperId.startsWith(prefix)) seq = Math.max(seq, Number(b.paperId.slice(prefix.length)));
  if (!Number.isSafeInteger(seq + 1)) fail('当日批次序号超出范围');
  const paperId = prefix + String(seq + 1).padStart(2, '0');
  const event = { version: CRAM_VERSION, type: 'cram', paperId, ...data, items: Object.keys(data.results), ts: timestamp(now) };
  const next = { ...log, events: log.events.concat(event) };
  return { log: next, batch: { ...event, status: '已记录' }, paperId, changed: true, idempotent: false };
}
export function planCramUndo(log, input, now = new Date().toISOString()) {
  const batches = cramBatches(log), id = paper(input.paperId);
  const date = cramDate(input.date), by = grader(input.by), note = text(input.note, 'note', false, 4000);
  const existing = batches.find(b => b.paperId === id);
  if (!existing) fail('找不到突击批次：' + id);
  if (existing.status === '已撤销') return { log, batch: existing, paperId: id, changed: false, idempotent: true };
  const event = { version: CRAM_VERSION, type: 'undo', paperId: id, date, by, note, ts: timestamp(now) };
  const next = { ...log, events: log.events.concat(event) };
  return { log: next, batch: cramBatches(next).find(b => b.paperId === id), paperId: id, changed: true, idempotent: false };
}
