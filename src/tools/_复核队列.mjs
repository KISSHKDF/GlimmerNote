/** 快录复核队列：事实留在 _录题 的任务记录里，不另造一份卡片台账。
 * 导入零副作用；扫描只读。领取/续租/退回/完成均短锁内重读，推理期间不持库锁。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { indexFiles, MAX_DEPTH_2 } from './_题库发现.mjs';
import { readJsonStrict, withLibWrite } from './_安全写.mjs';
import { libraryRoot } from './_库根.mjs';
import { parseArgs } from './_参数.mjs';
import { TIMEOUT } from './_子进程超时.mjs';
import { sourceBase } from './_拆卡串味.mjs';
import { taskFigures, titleOfDir } from './_图声明.mjs';

const TASK_RE = /^t-\d{8}-\d{6}-[0-9a-f]{6}$/i;
const STATUSES = ['pending', 'processing', 'retry', 'completed', 'blocked'];
const TOOL_DIR = path.dirname(fileURLToPath(import.meta.url));
const hash = x => crypto.createHash('sha256').update(x).digest('hex');
const json = f => readJsonStrict(f, { shape: j => j && typeof j === 'object' && !Array.isArray(j), label: path.basename(f) });

function inside(root, file) {
  const rel = path.relative(fs.realpathSync.native(root), fs.realpathSync.native(file));
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw new Error('复核文件越出库根');
  return file;
}

function taskRecords(root) {
  const dir = path.join(root, '_录题');
  if (!fs.existsSync(dir)) return [];
  inside(root, dir);
  return fs.readdirSync(dir).filter(n => TASK_RE.test(n.replace(/\.json$/i, '')) && /\.json$/i.test(n)).sort().map(n => {
    const file = inside(root, path.join(dir, n));
    const task = json(file);
    if (task.taskId !== n.replace(/\.json$/i, '')) throw new Error('录题任务号与文件名不匹配：' + n);
    return { file, task };
  }).filter(x => x.task.ingestMode === 'quick' && Array.isArray(x.task.landedCardIds) &&
    (x.task.landedCardIds.length || (x.task.landedZeroAt && x.task.needsPageReview === true)));
}

function cardMap(root) {
  const map = new Map();
  for (const file of indexFiles(root, [], MAX_DEPTH_2).sort()) {
    inside(root, file);
    const j = json(file);
    const multi = j.subjects && typeof j.subjects === 'object' && !Array.isArray(j.subjects);
    const groups = multi ? Object.entries(j.subjects) : [[j.subject || '', j]];
    for (const [subject, node] of groups) {
      if (!node || !Array.isArray(node.items)) throw new Error('复核读取索引失败：items 不是数组');
      for (const item of node.items) {
        if (!item || !item.id) throw new Error('复核读取索引失败：卡片缺少编号');
        const key = [j.student || '', subject, item.id].join('|');
        if (map.has(key)) throw new Error('复核发现重复卡号：' + key);
        const dir = path.resolve(path.dirname(file), ...(multi ? [subject] : []), item.dir || item.id);
        map.set(key, { item, dir });
      }
    }
  }
  return map;
}

function laneReceipts(root, task) {
  const file = path.join(root, '_盲解双路.json');
  const db = fs.existsSync(file) ? json(inside(root, file)) : { lanes: {} };
  if (!db.lanes || typeof db.lanes !== 'object' || Array.isArray(db.lanes)) throw new Error('盲解双路台账形状异常');
  return Object.fromEntries(task.landedCardIds.map(id => {
    const key = task.student + '|' + id;
    return [key, db.lanes[key] || {}];
  }));
}

const receiptHashes = receipts => Object.fromEntries(Object.entries(receipts).map(([key, r]) =>
  [key, Object.fromEntries(['lane1', 'lane2'].map(lane => [lane, r[lane] ? hash(JSON.stringify(r[lane])) : null]))]));

function fileDigest(root, file, cache) {
  if (!cache.has(file)) cache.set(file, hash(fs.readFileSync(inside(root, file))));
  return cache.get(file);
}

function revision(root, task, map, cache = new Map()) {
  // 整页的未判项也属于当前输入；仅核对卡片不能把整页欠账一并结清。
  const parts = [JSON.stringify([task.landedDigest || '', task.student, task.subject,
    task.landedCardIds, task.image, task.pageSummary, task.skipped, task.needsPageReview])];
  /* 2026-12-23：跨页/拼页快录任务可显式登记逐卡原页（cardImages）；只有存在时才进摘要，
     避免给所有历史任务加空字段而让已完成任务集体重开。 */
  if (task.cardImages && typeof task.cardImages === 'object') parts.push('cardImages:' + JSON.stringify(task.cardImages));
  let blocked = false;
  for (const id of task.landedCardIds) {
    const row = map.get([task.student || '', task.subject || '', id].join('|'));
    if (!row || row.item.status === '已归档' || !fs.existsSync(row.dir)) { blocked = true; parts.push(id + ':missing'); continue; }
    inside(root, row.dir);
    const c = row.item;
    // 不含 blindStatus / answerSource 等由复核自身更新的字段，复习流水也不使在途作业失效。
    const answer = Object.fromEntries(Object.keys(c).sort().filter(k => /^answer/.test(k) &&
      !['answerSource', 'answerSourceNote'].includes(k)).map(k => [k, c[k]]));
    parts.push(JSON.stringify([id, c.question, c.studentAnswer, answer]));
    for (const name of ['题干.html', '题干.jpg', '题图.jpg', '配图.svg', '原卷截图.jpg', '_裁图记录.json']) {
      const file = path.join(row.dir, name);
      parts.push(name + ':' + (fs.existsSync(file) ? fileDigest(root, file, cache) : '-'));
    }
  }
  return { digest: hash(parts.join('\0')), blocked };
}

function proofRevision(root, task, map, cache = new Map()) {
  const parts = [];
  if (!cache.has('task-figures')) cache.set('task-figures', taskFigures(root));
  const figures = cache.get('task-figures');
  const bases = new Set();
  for (const id of task.landedCardIds) {
    const row = map.get([task.student || '', task.subject || '', id].join('|'));
    parts.push(JSON.stringify(row ? Object.fromEntries(Object.keys(row.item).sort().filter(k =>
      /^(answer|blind|teacher|inkAttribution|confidence|status|fig|stem)/.test(k)).map(k => [k, row.item[k]])) : null));
    if (row) {
      bases.add(sourceBase(row.item.source));
      parts.push(JSON.stringify(figures.get(titleOfDir(row.item.dir)) || null));
      const record = path.join(row.dir, '错题记录.md');
      parts.push(fs.existsSync(record) ? fileDigest(root, record, cache) : 'missing-record');
    }
  }
  // 作答串味判据依赖同来源的小问和同号卡；只绑定相关输入，新增无关题不会重排所有完成项。
  for (const [key, row] of map) if (task.landedCardIds.includes(row.item.id) ||
    (sourceBase(row.item.source) && bases.has(sourceBase(row.item.source)))) {
    const stem = path.join(row.dir, '题干.html');
    parts.push(JSON.stringify([key, row.item.source, fs.existsSync(stem) ? fileDigest(root, stem, cache) : row.item.question]));
  }
  for (const fileName of ['_原卷台账.json', '_配图台账.json', '_盲解双路.json']) {
    const file = path.join(root, fileName);
    const doc = fs.existsSync(file) ? json(inside(root, file)) : {};
    const records = fileName === '_盲解双路.json' ? doc.lanes : doc.cards;
    parts.push(JSON.stringify(task.landedCardIds.map(id => (records || {})[task.student + '|' + id] || null)));
  }
  const rel = task.image && task.image.rel;
  const source = rel && path.resolve(root, rel);
  parts.push(source && fs.existsSync(source) ? fileDigest(root, source, cache) : 'missing-source');
  const imageSha = String(task.image && task.image.sha256 || '').toLowerCase();
  const bucket = path.join(root, '_原图', imageSha.slice(0, 2));
  const objects = /^[0-9a-f]{64}$/.test(imageSha) && fs.existsSync(bucket)
    ? fs.readdirSync(inside(root, bucket)).filter(n => n.startsWith(imageSha + '.')).sort() : [];
  parts.push(objects.map(name => name + ':' + fileDigest(root, path.join(bucket, name), cache)).join('|') || 'missing-store');
  return hash(parts.join('\0'));
}

function completionInputs(root, e) {
  const map = cardMap(root);
  const cache = new Map();
  return hash(revision(root, e.task, map, cache).digest + '\0' + proofRevision(root, e.task, map, cache));
}

function entries(root, now, { taskId = '', student = '' } = {}) {
  const records = taskRecords(root).filter(e => (!taskId || e.task.taskId === taskId) && (!student || e.task.student === student));
  if (!records.length) return [];
  const map = cardMap(root);
  const cache = new Map();
  return records.map(({ file, task }) => {
    const rev = revision(root, task, map, cache);
    const r = task.review || {};
    if (r.status && !STATUSES.includes(r.status)) throw new Error('复核记录状态无效：' + task.taskId);
    let status = 'pending', reason = '初判已收录，待独立双路复核';
    const same = r.revision === rev.digest;
    const cardReviewComplete = same && !rev.blocked && r.status === 'completed' &&
      r.proofRevision === proofRevision(root, task, map, cache);
    if (!task.landedCardIds.length && task.needsPageReview) { status = 'blocked'; reason = '本页没有已确认错题，仍有题待确认，请回原图补判'; }
    else if (rev.blocked) { status = 'blocked'; reason = '卡片已撤销、归档或缺失，请核对后处理'; }
    else if (cardReviewComplete) {
      status = task.needsPageReview === true ? 'blocked' : 'completed';
      reason = task.needsPageReview === true
        ? '已收录卡片通过复核，本页仍有题待补判，请回原图处理'
        : '本批已收录卡片通过独立双路及入库门禁复核';
    }
    else if (same && r.status === 'completed') { reason = '复核证据或来源已变，需重新核验'; }
    else if (same && r.status === 'processing' && Date.parse(r.leaseUntil) > now) { status = 'processing'; reason = '复核进行中'; }
    else if (same && r.status === 'processing') { status = 'retry'; reason = '上次复核租约已到期，可继续处理'; }
    else if (same && (r.status === 'retry' || r.status === 'blocked')) { status = r.status; reason = status === 'retry' ? '上次复核未完成，等待重试' : '复核发现问题，需处理后重试'; }
    else if (r.revision && !same) { reason = '题面或答案已变，需重新复核'; }
    return { file, task, revision: rev.digest, cardReviewComplete, row: {
      taskId: task.taskId, student: task.student || '', subject: task.subject || '',
      cardIds: task.landedCardIds.slice(), status, reason, attempts: Number(r.attempts) || 0,
      needsPageReview: task.needsPageReview === true,
      leaseUntil: status === 'processing' ? r.leaseUntil : null, updatedAt: r.updatedAt || task.landedAt || null,
    } };
  });
}

/** 可放入状态包的白名单投影：不含路径、原题、模型回话、租约token和内部错误。 */
export function scanReviewQueue(root, { student = '', now = Date.now() } = {}) {
  const items = entries(root, now, { student }).map(e => e.row);
  const summary = Object.fromEntries(STATUSES.map(s => [s, items.filter(r => r.status === s).length]));
  return { items, summary };
}

function leaseSecondsOf(value) {
  const seconds = Number(value === undefined ? 7200 : value);
  if (!Number.isSafeInteger(seconds) || seconds < 60 || seconds > 28800) throw new Error('租约秒数须为 60~28800 的整数');
  return seconds;
}

export function claimReviewTask(root, { taskId = '', student = '', owner, leaseSeconds, retryBlocked = false, now = Date.now() } = {}) {
  if (!String(owner || '').trim() || String(owner).length > 160) throw new Error('领取复核须填写本机执行者标识');
  if (taskId && !TASK_RE.test(taskId)) throw new Error('任务号格式错误');
  const seconds = leaseSecondsOf(leaseSeconds);
  const clockStart = Date.now();
  return withLibWrite(root, '复核队列·领取', tx => {
    const currentNow = now + (Date.now() - clockStart);
    const e = entries(root, currentNow, { taskId, student }).find(x =>
      (['pending', 'retry'].includes(x.row.status) || (retryBlocked && taskId && x.row.status === 'blocked' && x.task.review && x.task.review.status === 'blocked')));
    if (!e) return { claimed: false, reason: '暂无可领取的复核任务' };
    const token = crypto.randomUUID();
    const at = new Date(currentNow).toISOString();
    const baselineLanes = e.task.review && e.task.review.revision === e.revision && e.task.review.status !== 'completed'
      ? e.task.review.baselineLanes : null;
    e.task.review = { status: 'processing', revision: e.revision, owner: String(owner), token,
      attempts: e.row.attempts + 1, updatedAt: at, startedAt: at, leaseUntil: new Date(currentNow + seconds * 1000).toISOString(),
      baselineLanes: baselineLanes || receiptHashes(laneReceipts(root, e.task)) };
    tx.writeJson(e.file, e.task, { indent: 1 });
    return { claimed: true, ...e.row, status: 'processing', token, revision: e.revision, leaseUntil: e.task.review.leaseUntil };
  });
}

function liveLease(root, taskId, token, now) {
  if (!TASK_RE.test(String(taskId || ''))) throw new Error('任务号格式错误');
  const e = entries(root, now, { taskId })[0];
  const r = e && e.task.review;
  if (!e || !r || !token || r.token !== token || r.status !== 'processing' || !Number.isFinite(Date.parse(r.leaseUntil)) || Date.parse(r.leaseUntil) <= now) throw new Error('复核租约无效或已到期，请重新领取');
  if (r.revision !== e.revision || e.row.status === 'blocked') throw new Error('题面或答案在复核期间已变，旧回执不生效，请重新领取');
  return e;
}

/** 由盲解唯一写入口在同一库锁内调用，避免旧解题结果被重新贴上当前题面指纹。 */
export function assertReviewRegistration(root, { taskId, token, revision: expected, student, cardIds, now = Date.now() } = {}) {
  const ids = Array.isArray(cardIds) ? cardIds : [];
  const related = taskRecords(root).filter(e => e.task.student === student && ids.some(id => e.task.landedCardIds.includes(id)));
  if (!related.length && !taskId && !token && !expected) return null;
  if (!taskId || !token || !expected) throw new Error('快录卡双路登记须带 --review-task、--review-token 和 --review-revision');
  const e = liveLease(root, taskId, token, now);
  if (expected !== e.revision || student !== e.task.student || !ids.length ||
    ids.some(id => !e.task.landedCardIds.includes(id))) throw new Error('复核回执的任务、输入版本或卡片范围不匹配');
  return { reviewTaskId: taskId, reviewRevision: expected };
}

/** 正式准入同样检查队列证据，防止只改答案而题干指纹不变时借旧盲解组卷。
 * 完成前的来源检查仅允许当前有效租约检查本任务，不能绕过实际组卷入口。
 */
export function reviewAdmissionBlocks(root, { student = '', taskId, token, revision: expected, now = Date.now() } = {}) {
  let checking = null;
  if (taskId || token || expected) {
    checking = liveLease(root, taskId, token, now);
    if (checking.revision !== expected || checking.task.student !== student) throw new Error('复核准入检查的租约或版本不匹配');
  }
  const blocked = new Map();
  for (const e of entries(root, now, { student })) {
    if (e.cardReviewComplete || (checking && e.task.taskId === checking.task.taskId)) continue;
    for (const id of e.row.cardIds) blocked.set(e.row.student + '|' + id, '快录严谨复核未完成或证据已变化');
  }
  return blocked;
}

function gateJson(root, tool, args) {
  let out;
  try { out = execFileSync(process.execPath, [path.join(TOOL_DIR, tool), ...args, '--json'], { encoding: 'utf8', timeout: TIMEOUT.GATE, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, CTB_DATA: root } }); }
  catch (e) {
    if (e.status !== 1 || !String(e.stdout || '').trim()) throw new Error('复核门禁不可用：' + tool);
    out = e.stdout;
  }
  // 先接受纯JSON（含缩进格式）；带进度的工具只取一个完整末行对象。
  try { return JSON.parse(String(out).trim()); } catch { /* 兼容进度行 */ }
  const line = String(out).trim().split(/\r?\n/).reverse().find(s => s.trim().startsWith('{'));
  try { return JSON.parse(line); } catch { throw new Error('复核门禁未返回合法JSON：' + tool); }
}

function verifyCompletion(root, e) {
  const ids = e.row.cardIds;
  if (!ids.length) throw new Error('本页仍有题待补判，没有卡片可登记双路完成');
  const keys = ids.map(id => e.row.student + '|' + id);
  /* ★ 2026-12-23（M0159 事故补闸）：盲解只验"答案对不对"，不验"原卷截图是不是这道题"。
     同题核验没通过时，双路盲解再漂亮也不得完成快录复核、更不得进池。 */
  const sq = gateJson(root, '_题图同题.mjs', ['门禁', '--student', e.row.student, '--ids', ids.join(',')]);
  if (sq.ok !== true || sq.checked !== ids.length || sq.passed !== ids.length) {
    const why = Array.isArray(sq.problems) && sq.problems.length ? sq.problems.slice(0, 3).join('；') : '核验未过或结果不完整';
    throw new Error('题图同题核验尚未完成或截图/题干/题目框已变化：' + why);
  }
  const blind = gateJson(root, '_盲解复核.mjs', ['门禁', '--student', e.row.student, '--ids', ids.join(',')]);
  if (blind.ok !== true || !blind.cards || keys.some(k => blind.cards[k] !== '有效')) throw new Error('双路盲解尚未完成或指纹已失效');
  const receipts = laneReceipts(root, e.task);
  const baseline = e.task.review.baselineLanes || {};
  const map = cardMap(root);
  for (const key of keys) {
    const lanes = receipts[key];
    const one = lanes.lane1, two = lanes.lane2;
    const current = map.get([e.row.student, e.row.subject, key.slice(e.row.student.length + 1)].join('|'));
    if (!one || !two || !one.solver || !two.solver || one.solver === two.solver) throw new Error('双路复核须由两个独立解题会话登记');
    for (const [lane, rec] of [['lane1', one], ['lane2', two]]) {
      if (!current || rec.fp !== current.item.blindFingerprint || Number(rec.fpVer) < 3 ||
        rec.reviewTaskId !== e.task.taskId || rec.reviewRevision !== e.revision ||
        (baseline[key] && baseline[key][lane] === hash(JSON.stringify(rec)))) throw new Error('双路须按本次版本重新登记，不能复用修改前的旧回执');
    }
  }
  const admit = gateJson(root, '_标记复习.mjs', ['准入', '--student', e.row.student,
    '--review-task', e.task.taskId, '--review-token', e.task.review.token, '--review-revision', e.revision]);
  if (!admit.admit || keys.some(k => !admit.admit[k] || admit.admit[k].ok !== true)) throw new Error('答案来源或异议准入尚未通过');
  for (const [tool, label] of [['_作答门禁.mjs', '作答契约'], ['_配图门禁.mjs', '配图'], ['_题干门禁.mjs', '题干']]) {
    const g = gateJson(root, tool, ['门禁']);
    if (!g.cards || keys.some(k => !Object.hasOwn(g.cards, k)) || !Array.isArray(g.problems)) throw new Error(label + '门禁缺少逐卡结果');
    if (g.problems.some(p => !/^[^\[\]\r\n]+\|[^\[\]\s]+[\[ ]/.test(String(p)) || keys.some(k => String(p).startsWith(k + '[') || String(p).startsWith(k + ' ')))) throw new Error(label + '门禁尚未通过');
    if (keys.some(k => g.cards[k] && g.cards[k].ok === false)) throw new Error(label + '门禁尚未通过');
  }
  const rel = e.task.image && e.task.image.rel;
  const source = rel && path.resolve(root, rel);
  if (!source || !fs.existsSync(source) || hash(fs.readFileSync(inside(root, source))) !== (e.task.image.sha256 || '').toLowerCase()) throw new Error('整页原图不存在或内容指纹不符');
  const srcRel = path.relative(root, source).split(path.sep).join('/');
  const homes = gateJson(root, '_原图落库闸.mjs', ['--src', srcRel, '--student', e.row.student, '--subject', e.row.subject, '--batch', srcRel.split('/')[3] || '_未分批']);
  const expectedSha = e.task.image.sha256.toLowerCase();
  if (homes.ok !== true || !homes.storeRel) throw new Error('原图工作家和保全家尚未齐备');
  const store = path.resolve(root, homes.storeRel);
  if (!fs.existsSync(store) || hash(fs.readFileSync(inside(root, store))) !== expectedSha) throw new Error('保全家原图字节与任务不符');
  const ledgerFile = path.join(root, '_原卷台账.json');
  const orig = fs.existsSync(ledgerFile) ? json(inside(root, ledgerFile)) : {};
  for (const id of ids) {
    const key = e.row.student + '|' + id;
    /* 跨页任务：卡面原页可以与 task.image 不同，但必须在 task.cardImages 显式声明；
       没有声明就仍只认 task.image，不能拿“同批另一页”绕过。 */
    const ci = e.task.cardImages && e.task.cardImages[key];
    if (ci && (!ci.rel || !/^[0-9a-f]{64}$/i.test(String(ci.sha256 || '')))) throw new Error('逐卡原页声明非法：' + id);
    if (ci) {
      const cp = path.resolve(root, ci.rel);
      if (!fs.existsSync(cp) || hash(fs.readFileSync(inside(root, cp))) !== String(ci.sha256).toLowerCase()) throw new Error('逐卡原页声明的文件与 sha 不符：' + id);
    }
    const expectedSha = String((ci && ci.sha256) || e.task.image.sha256 || '').toLowerCase();
    const entry = (orig.cards || {})[key];
    if (!entry || !entry.page || !Array.isArray(entry.box) || entry.box.length !== 4 ||
      !entry.box.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1) ||
      entry.box[2] <= 0 || entry.box[3] <= 0 || entry.box[0] + entry.box[2] > 1.000001 || entry.box[1] + entry.box[3] > 1.000001) throw new Error('原卷定位或题框尚未补齐：' + id);
    const page = path.resolve(root, entry.page);
    if (!fs.existsSync(page) || hash(fs.readFileSync(inside(root, page))) !== expectedSha) throw new Error('原卷台账指向的页面与任务不符：' + id);
    const row = map.get([e.row.student, e.row.subject, id].join('|'));
    const sidecarFile = path.join(row.dir, '_裁图记录.json');
    if (fs.existsSync(sidecarFile)) {
      const sidecar = json(inside(root, sidecarFile));
      const src = sidecar.src && path.resolve(root, sidecar.src);
      if (!src || !fs.existsSync(src) || hash(fs.readFileSync(inside(root, src))) !== expectedSha) throw new Error('裁图来源与任务原图不符：' + id);
    }
  }
}

/** 完成不是接受agent的一句“已完成”：必须现场调用真实门禁。失败保留租约，便于补齐或显式退回。 */
export function settleReviewTask(root, { taskId, token, action = '完成', note = '', leaseSeconds, now = Date.now() } = {}) {
  if (!['完成', '退回', '阻塞', '续租'].includes(action)) throw new Error('未知复核处置动作');
  // 门禁会扫描题库，不在它们工作时占用前台写锁；提交前重读全部证据，拒绝在途变更。
  let verifiedInputs = null;
  const clockStart = Date.now();
  const clockNow = () => now + (Date.now() - clockStart);
  if (action === '完成') {
    const before = liveLease(root, taskId, token, clockNow());
    verifiedInputs = completionInputs(root, before);
    verifyCompletion(root, before);
    if (completionInputs(root, before) !== verifiedInputs) throw new Error('复核证据在检查期间已变，请重试');
  }
  return withLibWrite(root, '复核队列·' + action, tx => {
    const at = clockNow();
    const e = liveLease(root, taskId, token, at);
    const r = e.task.review;
    if (action === '完成' && completionInputs(root, e) !== verifiedInputs) throw new Error('复核证据在提交前已变，旧回执不生效');
    r.updatedAt = new Date(at).toISOString();
    if (action === '续租') r.leaseUntil = new Date(at + leaseSecondsOf(leaseSeconds) * 1000).toISOString();
    else {
      r.status = action === '完成' ? 'completed' : action === '阻塞' ? 'blocked' : 'retry';
      r.note = String(note).slice(0, 1000);
      if (action === '完成') {
        r.completedAt = r.updatedAt;
        r.proofRevision = proofRevision(root, e.task, cardMap(root));
      }
      delete r.token; delete r.leaseUntil;
    }
    tx.writeJson(e.file, e.task, { indent: 1 });
    const pagePending = action === '完成' && e.task.needsPageReview === true;
    return { ok: true, taskId, status: pagePending ? 'blocked' : r.status,
      ...(pagePending ? { cardReviewStatus: 'completed', needsPageReview: true,
        reason: '已收录卡片通过复核，本页仍有题待补判' } : {}), leaseUntil: r.leaseUntil || null };
  });
}

async function main() {
  const { action, opt, positional } = parseArgs(process.argv.slice(2), {
    valueFlags: ['data', 'task', 'student', 'owner', 'token', 'note', 'lease-seconds'], boolFlags: ['json', 'retry-blocked'],
  });
  if (opt.data) process.env.CTB_DATA = path.resolve(opt.data);
  const root = libraryRoot();
  const taskId = opt.task || positional[0] || '';
  let result;
  if (!action || action === '清单') result = scanReviewQueue(root, { student: opt.student || '' });
  else if (action === '领取') result = claimReviewTask(root, { taskId, student: opt.student, owner: opt.owner, leaseSeconds: opt['lease-seconds'], retryBlocked: !!opt['retry-blocked'] });
  else result = settleReviewTask(root, { taskId, token: opt.token, action, note: opt.note, leaseSeconds: opt['lease-seconds'] });
  if (opt.json) console.log(JSON.stringify(result));
  else if (result.items) {
    console.log('快录复核：' + Object.entries(result.summary).map(([k, v]) => k + '=' + v).join(' / '));
    for (const row of result.items) console.log(row.taskId + ' ' + row.student + '/' + row.subject + ' ' + row.cardIds.join(',') + ' ' + row.reason);
  } else console.log(JSON.stringify(result));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(e => { console.error('✖ ' + e.message); process.exitCode = 1; });
}
