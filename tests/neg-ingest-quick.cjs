#!/usr/bin/env node
'use strict';
/* 快录分阶段：真实 CLI + 临时合成库。逐题判卷契约不变，入库不能冒充双路复核。
 * 阴性：非法模式、跨任务信封、确认并发、门禁损坏后的幂等重试均必须拒绝假绿。 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..');
const TOOLS = path.join(ROOT, 'src', 'tools');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-ingest-quick-'));
const LIB = path.join(TMP, 'library');
let total = 0, failed = 0;
const A = (name, ok, detail = '') => { total++; if (!ok) failed++; console.log((ok ? '[OK] ' : '[FAIL] ') + name + (detail ? ' → ' + detail : '')); };
const put = (p, value) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value), 'utf8'); return p; };
const read = p => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const env = { ...process.env, CTB_DATA: LIB, CTB_TXN_DIR: path.join(TMP, 'txn'), GLIMMERNOTE_PROC: path.join(TMP, 'proc') };
const run = (tool, args, extra = {}) => {
  const r = spawnSync(process.execPath, [path.join(TOOLS, tool), ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64e6, timeout: 120000, env: { ...env, ...extra } });
  return { code: r.status == null ? -1 : r.status, out: String(r.stdout || ''), err: String(r.stderr || ''), text: String(r.stdout || '') + String(r.stderr || '') };
};
const taskPath = id => path.join(LIB, '_录题', id + '.json');
const JPG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0a' +
  'HBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCABkAGQBAREA/8QAHwAAAQUBAQEBAQ' +
  'AAAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1Fh' +
  'ByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZ' +
  'WmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXG' +
  'x8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/APn+iiigD//Z', 'base64');
const rel = '_收件箱/2026-12-06-学生甲-数学-合成/p001.jpg';
const sha = crypto.createHash('sha256').update(JPG).digest('hex');
put(path.join(LIB, rel), JPG);
const idxPath = put(path.join(LIB, '学生甲', '数学', '_索引.json'), { student: '学生甲', grade: '七年级', subject: '数学', items: [] });

function compose(mode) {
  const args = ['组装', '--recipe', 'ingest-auto', '--subject', '数学', '--student', '学生甲', '--image', rel, '--task', '--data', LIB];
  if (mode !== undefined) args.push('--ingest-mode', mode);
  const r = run('_配方.mjs', args);
  const m = r.err.match(/任务记录：(t-[0-9]{8}-[0-9]{6}-[0-9a-f]{6})/);
  return { ...r, id: m && m[1] };
}

try {
  const q = compose();
  A('新任务默认 quick 且留任务记录', q.code === 0 && !!q.id && read(taskPath(q.id)).ingestMode === 'quick', q.err.slice(-180));
  if (!q.id) throw new Error('默认快录任务没有生成，停止后续写盘测试');
  A('快录前台在第6步报告并继续下一张', /完成第 1～6 步后立即报告/.test(q.out) && /本轮不启动双路盲解/.test(q.out) && !/包括第 7 步盲解/.test(q.out));
  A('快录保留逐题、检索、来源与能力边界', /逐题判卷/.test(q.out) && /脱敏搜题/.test(q.out) && /不许伪造检索/.test(q.out) && /不带模型或视觉推理能力/.test(q.out));
  A('快录明确先给逐题初判进度、每页立即报告和检索上限', /初判对 \/ 初判错 \/ 无法判断/.test(q.out) && /正确题不写详细解析/.test(q.out) && /每题至多一次/.test(q.out) && /不等全部照片/.test(q.out));
  const im = compose('immediate');
  A('显式 immediate 保留立即完成双路', im.code === 0 && read(taskPath(im.id)).ingestMode === 'immediate' && /包括第 7 步盲解/.test(im.out));
  const countBefore = fs.readdirSync(path.join(LIB, '_录题')).filter(n => n.endsWith('.json')).length;
  const invalid = compose('turbo');
  A('非法模式拒绝且不创建新任务', invalid.code === 2 && /quick 或 immediate/.test(invalid.text) && fs.readdirSync(path.join(LIB, '_录题')).filter(n => n.endsWith('.json')).length === countBefore);
  const missing = run('_配方.mjs', ['组装', '--subject', '数学', '--task', '--ingest-mode']);
  A('模式缺值拒绝，不静默回默认', missing.code === 2 && /ingest-mode/.test(missing.text));
  const oldId = 't-20261206-000000-aaaaaa';
  const old = { ...read(taskPath(im.id)), taskId: oldId }; delete old.ingestMode;
  put(taskPath(oldId), old);
  const list = run('_录题任务.mjs', ['列', '--json']);
  A('老任务无模式字段按 immediate', list.code === 0 && (JSON.parse(list.out).tasks.find(t => t.taskId === oldId) || {}).ingestMode === 'immediate');
  const wsFile = path.join(TMP, 'worksheet.md');
  const ws = run('_录题任务.mjs', ['工作单', q.id, oldId, '--out', wsFile]);
  const wsText = fs.existsSync(wsFile) ? fs.readFileSync(wsFile, 'utf8') : '';
  A('工作单逐张列模式且覆盖旧技能串行指引', ws.code === 0 && /\| quick \|/.test(wsText) && /\| immediate \|/.test(wsText) && /先完成所有 quick/.test(wsText) && /不适用于 quick/.test(wsText));

  /* 在库锁被另一进程持有时启动确认：确认必须等拿锁后再读最新 review。 */
  const holder = path.join(TMP, 'hold-and-confirm.mjs');
  put(holder, [
    "import fs from 'node:fs'; import { spawn } from 'node:child_process';",
    'import { acquireLibLock, writeJsonAtomic } from ' + JSON.stringify(pathToFileURL(path.join(TOOLS, '_安全写.mjs')).href) + ';',
    'const root=process.argv[2], file=process.argv[3], tool=process.argv[4], id=process.argv[5];',
    'const release=acquireLibLock(root); const childEnv={...process.env}; delete childEnv.CTB_LOCK_TOKEN;',
    "const child=spawn(process.execPath,[tool,'确认',id,'--by','agent'],{env:childEnv,stdio:'ignore'});",
    'await new Promise(resolve=>setTimeout(resolve,500));',
    "const running=child.exitCode===null; const task=JSON.parse(fs.readFileSync(file,'utf8')); task.review={status:'processing',leaseToken:'fixture-token',owner:'fixture-worker'}; writeJsonAtomic(file,task); release();",
    "const code=child.exitCode===null?await new Promise(resolve=>child.on('exit',resolve)):child.exitCode; console.log(JSON.stringify({running,code}));",
  ].join('\n'));
  const race = spawnSync(process.execPath, [holder, LIB, taskPath(q.id), path.join(TOOLS, '_录题任务.mjs'), q.id], { encoding: 'utf8', timeout: 15000, env });
  let raced = {}; try { raced = JSON.parse(String(race.stdout || '').trim()); } catch { }
  const confirmed = read(taskPath(q.id));
  A('确认等待库锁且保留并发 review 租约', race.status === 0 && raced.running === true && raced.code === 0 && confirmed.confirmedBy === 'agent' && confirmed.review.leaseToken === 'fixture-token', String(race.stderr || ''));

  const card = { subject: '数学', title: '合成加法', source: '合成题第1题', questionText: '计算 1+1 的值。', studentAnswer: '3', answer: '2',
    answerSource: '独立判卷', answerSourceNote: '合成用例：1+1=2，孩子写3；未联网检索', teacherAnswer: '', causeCode: 'S1', causeNote: '把1+1算成3',
    kpoints: ['加法'], difficulty: '易', hasFigure: false, confidence: 'high', sourceImageSha256: sha, notes: '', answerMode: 'zone', answerSlots: [],
    lookup: { queries: ['计算 1+1 的值'], outcome: '无命中' } };
  const payload = { envelope: { schema: 'glimmernote.ingest-result/v1', taskId: q.id, imageSha256: sha },
    result: { pageSummary: { totalQuestions: 1, judgedWrong: 1 }, cards: [card], skipped: [{ what: '全页', reason: '全部清晰可判，无跳过项' }] } };
  const file = put(path.join(TMP, 'cards.json'), payload);
  const check = run('_录题任务.mjs', ['绑定校验', q.id, '--in', file]);
  A('quick 使用同一完整 schema 与绑定检查', check.code === 0, check.text.slice(-200));
  const wrongFile = put(path.join(TMP, 'wrong-task.json'), { ...payload, envelope: { ...payload.envelope, taskId: oldId } });
  const wrong = run('_录题入库.mjs', ['入库', q.id, '--file', wrongFile, '--student', '学生甲']);
  A('quick 不放宽错配门禁', wrong.code === 3 && read(idxPath).items.length === 0, wrong.text.slice(-180));
  const landArgs = ['入库', q.id, '--file', file, '--student', '学生甲', '--subject', '数学'];
  const landed = run('_录题入库.mjs', landArgs);
  const task = read(taskPath(q.id)), idx = read(idxPath);
  A('快录真实入库并明确待深入复核', landed.code === 0 && idx.items.length === 1 && /未深入双路复核/.test(landed.text), landed.text.slice(-450));
  A('新卡盲解状态仍未盲解，任务留复核来源', idx.items[0].blindStatus === '未盲解' && task.landedCardIds[0] === idx.items[0].id && !!task.landedDigest && task.landingChecks.ok === true);
  A('入库保留日期并记录真实ISO时间供阶段计时', /^\d{4}-\d{2}-\d{2}$/.test(task.landedAt) && /^\d{4}-\d{2}-\d{2}T/.test(task.landedAtIso) && Number.isFinite(Date.parse(task.landedAtIso)));
  A('任务事务回写工作家路径且保留 review', task.image.rel.startsWith('学生甲/数学/原卷/') && fs.existsSync(path.join(LIB, task.image.rel)) && task.review.leaseToken === 'fixture-token');
  const admit = run('_标记复习.mjs', ['准入', '--json']);
  let admission = {}; try { admission = JSON.parse(admit.out).admit || {}; } catch { }
  A('快录卡在题库可读但准入明确禁止组卷', admit.code === 0 && admission['学生甲|' + idx.items[0].id] && admission['学生甲|' + idx.items[0].id].ok === false && /盲解未过/.test(admission['学生甲|' + idx.items[0].id].why));

  const figPath = path.join(LIB, '_配图台账.json');
  const figs = read(figPath); delete figs.cards['学生甲|' + idx.items[0].id]; put(figPath, figs);
  const damaged = read(idxPath); delete damaged.items[0].answerMode; delete damaged.items[0].answerSlots; put(idxPath, damaged);
  const retry = run('_录题入库.mjs', landArgs);
  A('幂等重试恢复缺失门禁登记，不重复建卡', retry.code === 0 && /幂等重试门禁/.test(retry.text) && read(idxPath).items.length === 1 && read(idxPath).items[0].answerMode === 'zone' && !!read(figPath).cards['学生甲|' + idx.items[0].id], retry.text.slice(-400));
  const broken = read(idxPath); broken.items[0].answerMode = 'blank'; broken.items[0].answerSlots = ['2']; put(idxPath, broken);
  const retryBad = run('_录题入库.mjs', landArgs);
  A('幂等重试不能把已有损坏契约报绿或覆成人工旧值', retryBad.code === 1 && read(idxPath).items.length === 1 && read(idxPath).items[0].answerMode === 'blank' && read(taskPath(q.id)).landingChecks.ok === false, retryBad.text.slice(-350));
  const repairDecl = put(path.join(TMP, 'repair-answer.json'), [{ card: '学生甲|' + idx.items[0].id, mode: 'zone', slots: [] }]);
  const repaired = run('_作答门禁.mjs', ['批量', '--file', repairDecl]);
  const retryFixed = run('_录题入库.mjs', landArgs);
  A('走作答工具修复后同任务重试成功', repaired.code === 0 && retryFixed.code === 0 && read(idxPath).items.length === 1 && read(taskPath(q.id)).landingChecks.ok === true, retryFixed.text.slice(-250));

  const mixed = JSON.parse(JSON.stringify(payload));
  mixed.result.pageSummary = { totalQuestions: 2, judgedWrong: 1, judgedRight: 0 };
  mixed.result.skipped = [{ what: '第2题', reason: '作答不清，待补判' }];
  put(file, mixed);
  const indexBeforePage = fs.readFileSync(idxPath), taskBeforePage = read(taskPath(q.id));
  const pageAdded = run('_录题入库.mjs', landArgs);
  A('同卡幂等重试可新增整页未判欠账且不重建卡', pageAdded.code === 0 && read(taskPath(q.id)).needsPageReview === true && fs.readFileSync(idxPath).equals(indexBeforePage) && read(taskPath(q.id)).landedDigest === taskBeforePage.landedDigest);
  const unresolvedTask = fs.readFileSync(taskPath(q.id));
  const resolved = JSON.parse(JSON.stringify(payload));
  resolved.result.pageSummary = { totalQuestions: 2, judgedWrong: 1, judgedRight: 1 };
  put(file, resolved);
  const pageDry = run('_录题入库.mjs', [...landArgs, '--dry']);
  A('整页补判dry不修改任务或索引', pageDry.code === 0 && fs.readFileSync(taskPath(q.id)).equals(unresolvedTask) && fs.readFileSync(idxPath).equals(indexBeforePage));
  const beforeResolution = read(taskPath(q.id));
  const pageResolved = run('_录题入库.mjs', landArgs);
  const afterResolution = read(taskPath(q.id));
  A('混合页同卡补判可清欠账并保存新摘要', pageResolved.code === 0 && afterResolution.needsPageReview === false && afterResolution.pageSummary.judgedRight === 1 && afterResolution.skipped[0].what === '全页');
  A('页级补判保留卡片摘要、原入库时间及完整复核记录', afterResolution.landedDigest === beforeResolution.landedDigest && afterResolution.landedAtIso === beforeResolution.landedAtIso && JSON.stringify(afterResolution.review) === JSON.stringify(beforeResolution.review) && fs.readFileSync(idxPath).equals(indexBeforePage));
  put(file, payload);

  const zero = compose();
  run('_录题任务.mjs', ['确认', zero.id, '--by', 'agent']);
  const unresolved = { envelope: { schema: 'glimmernote.ingest-result/v1', taskId: zero.id, imageSha256: sha },
    result: { pageSummary: { totalQuestions: 1, judgedWrong: 0, judgedRight: 0 }, cards: [], skipped: [{ what: '第1题', reason: '手写作答看不清，尚未判定' }] } };
  const zeroFile = put(path.join(TMP, 'zero-unresolved.json'), unresolved);
  const zeroResult = run('_录题入库.mjs', ['入库', zero.id, '--file', zeroFile, '--student', '学生甲', '--json']);
  let zeroReply = {}; try { zeroReply = JSON.parse(zeroResult.out.trim()); } catch { }
  A('零卡未知项真实持久化且不宣称全对', zeroResult.code === 0 && zeroReply.needsPageReview === true && read(taskPath(zero.id)).needsPageReview === true && read(taskPath(zero.id)).skipped[0].reason === unresolved.result.skipped[0].reason);
  const right = { ...unresolved, result: { pageSummary: { totalQuestions: 1, judgedWrong: 0, judgedRight: 1 }, cards: [], skipped: [{ what: '全页', reason: '全部清晰可判，无跳过项' }] } };
  const rightFile = put(path.join(TMP, 'zero-right.json'), right);
  const rightResult = run('_录题入库.mjs', ['入库', zero.id, '--file', rightFile, '--student', '学生甲', '--json']);
  A('明确全对的计数与哨兵可以核销未知页', rightResult.code === 0 && read(taskPath(zero.id)).needsPageReview === false);
  const wouldOrphan = put(path.join(TMP, 'zero-orphan.json'), { ...unresolved, envelope: { ...unresolved.envelope, taskId: q.id } });
  const beforeTask = fs.readFileSync(taskPath(q.id));
  const deniedZero = run('_录题入库.mjs', ['入库', q.id, '--file', wouldOrphan, '--student', '学生甲']);
  A('已有卡任务拒绝被零卡回传覆盖成孤儿', deniedZero.code !== 0 && /不能用 0 卡回传覆盖/.test(deniedZero.text) && fs.readFileSync(taskPath(q.id)).equals(beforeTask));

  const workImage = path.join(LIB, task.image.rel), workBytes = fs.readFileSync(workImage);
  const otherBytes = Buffer.concat([JPG, Buffer.from('different-page-bytes')]);
  put(path.join(LIB, rel), otherBytes);
  const collision = compose(), collisionSha = crypto.createHash('sha256').update(otherBytes).digest('hex');
  run('_录题任务.mjs', ['确认', collision.id, '--by', 'agent']);
  const collisionFile = put(path.join(TMP, 'collision.json'), { envelope: { schema: 'glimmernote.ingest-result/v1', taskId: collision.id, imageSha256: collisionSha },
    result: { ...payload.result, cards: [{ ...card, title: '另一道合成题', sourceImageSha256: collisionSha }] } });
  const collided = run('_录题入库.mjs', ['入库', collision.id, '--file', collisionFile, '--student', '学生甲']);
  A('同名不同字节原图拒绝且不覆盖工作家', collided.code !== 0 && /同名原图但内容不同/.test(collided.text) && fs.readFileSync(workImage).equals(workBytes));
  A('同名冲突后回滚索引和新卡，不制造第二张卡', read(idxPath).items.length === 1 && !read(taskPath(collision.id)).landedCardIds);

  const meta = read(path.join(ROOT, 'src', 'recipes', 'ingest-auto', 'meta.json'));
  const prompt = fs.readFileSync(path.join(ROOT, 'src', 'recipes', 'ingest-auto', 'prompt.md'), 'utf8');
  const autoVer = String(meta.version || '').split('.').map(Number);
  const autoVerOk = autoVer.length === 3 && (autoVer[0] > 1 || (autoVer[0] === 1 && (autoVer[1] > 1 || (autoVer[1] === 1 && autoVer[2] >= 0))));
  A('auto 配方≥1.1.0消除红笔归属即跳过矛盾', autoVerOk && /红笔是谁写的不决定收不收/.test(prompt) && !/若红笔与孩子笔迹[\s\S]{0,60}放 `skipped`/.test(prompt));
} catch (e) {
  A('执行异常', false, String(e && e.stack || e));
} finally {
  /* TMP 是本用例唯一创建的绝对临时目录；确认父目录与前缀后才清理。 */
  if (path.dirname(TMP) === path.resolve(os.tmpdir()) && path.basename(TMP).startsWith('gn-ingest-quick-')) fs.rmSync(TMP, { recursive: true, force: true });
}
console.log('RESULT=' + (failed ? 'FAIL' : 'PASS') + ' 断言=' + total + ' 失败=' + failed);
process.exit(failed ? 1 : 0);
