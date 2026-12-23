/* 快录复核队列：合成库真实CLI登记双路；不读取用户题库，不修改磁盘源码。 */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { spawnSync, spawn } = require('child_process');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-review-queue-'));
const root = path.join(base, 'lib');
const tools = path.resolve(__dirname, '../src/tools');
const envBefore = { ...process.env };
Object.assign(process.env, { CTB_DATA: root, CTB_TXN_DIR: path.join(base, 'txn'), CTB_LEGACY_TXN_BASE: path.join(base, 'legacy'), LOCALAPPDATA: path.join(base, 'local') });
delete process.env.CTB_LOCK_TOKEN;
let n = 0;
function ok(value, message) { n++; if (!value) throw new Error(message); console.log('[OK] ' + message); }
function put(file, obj) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(obj, null, 1) + '\n'); }
function read(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function sha(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function filesHash(dir) {
  const files = [];
  function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else files.push([path.relative(dir, f), sha(f)]); } }
  walk(dir); return JSON.stringify(files.sort());
}
function run(name, args) {
  const e = { ...process.env }; delete e.CTB_LOCK_TOKEN;
  const r = spawnSync(process.execPath, [path.join(tools, name), ...args], { encoding: 'utf8', env: e, timeout: 60000 });
  if (r.status !== 0) throw new Error(name + ' ' + args.join(' ') + '\n' + r.stdout + r.stderr);
  return r.stdout;
}
function register(claim, student, lane, solver) {
  return run('_盲解复核.mjs', ['批量', '--student', student, '--results', 'M0001=一致', '--lane', String(lane), '--solver', solver,
    '--review-task', claim.taskId, '--review-token', claim.token, '--review-revision', claim.revision]);
}
function fixture(student, id, suffix) {
  const idx = path.join(root, student, '_索引.json');
  const dir = path.join(root, student, '数学', id + '-合成加法');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '题干.html'), '<div class="stem"><p>计算 1+1。</p></div>\n');
  put(idx, { student, subjects: { 数学: { items: [{ id, dir: id + '-合成加法', status: '在册', question: '计算 1+1。', answer: '2', studentAnswer: '3', answerMode: 'zone', answerSlots: [], answerSource: '独立判卷', answerSourceNote: '1+1=2，与作答3不同', blindStatus: '未盲解' }] } } });
  const image = path.join(root, student, '数学', '原卷', '2026-12-06-合成', suffix + '.png');
  fs.mkdirSync(path.dirname(image), { recursive: true });
  // 此用例不做像素裁切；原图字节只用于验证本地内容绑定。
  fs.writeFileSync(image, Buffer.from('synthetic-page-' + suffix));
  const imageSha = sha(image);
  const store = path.join(root, '_原图', imageSha.slice(0, 2), imageSha + '.png');
  fs.mkdirSync(path.dirname(store), { recursive: true }); fs.copyFileSync(image, store);
  const origFile = path.join(root, '_原卷台账.json');
  const orig = fs.existsSync(origFile) ? read(origFile) : { cards: {} };
  const pageRel = path.relative(root, image).replace(/\\/g, '/');
  orig.cards[student + '|' + id] = { page: pageRel, box: [0, 0, 1, 1] };
  put(origFile, orig);
  /* 2026-12-23 起 `_复核队列` 完成前还要求题图同题核验；合成夹具补齐同题四件（占位字节即可，
     本用例只验证门禁链，不验证图像像素语义）。 */
  fs.writeFileSync(path.join(dir, '原卷截图.jpg'), Buffer.from('synthetic-shot-' + student + '-' + suffix));
  put(path.join(dir, '_裁图记录.json'), { src: pageRel, out: '原卷截图.jpg', normBox: [0, 0, 1, 1] });
  const taskId = 't-20261206-010000-' + suffix;
  const task = path.join(root, '_录题', taskId + '.json');
  put(task, { schema: 'glimmernote.ingest-task/v1', taskId, ingestMode: 'quick', student, subject: '数学', landedAt: '2026-12-06', landedDigest: 'synthetic-' + suffix, landedCardIds: [id], image: { rel: path.relative(root, image).replace(/\\/g, '/'), sha256: sha(image) } });
  return { idx, dir, image, task, taskId };
}

(async () => {
  try {
    fs.mkdirSync(root, { recursive: true });
    const Q = await import(pathToFileURL(path.join(tools, '_复核队列.mjs')).href);
    const emptyHash = filesHash(root);
    ok(Q.scanReviewQueue(root).items.length === 0 && filesHash(root) === emptyHash, '空队列查询零写盘');
    const a = fixture('合成甲', 'M0001', 'aaaaaa');
    const b = fixture('合成乙', 'M0001', 'bbbbbb');
    fs.mkdirSync(path.join(root, '_工具'), { recursive: true });
    const sqIn = path.join(base, 'sameq-import.json');
    put(sqIn, [
      { key: '合成甲|M0001', status: 'verified', evidence: '合成夹具题图同题核验占位（测试用）' },
      { key: '合成乙|M0001', status: 'verified', evidence: '合成夹具题图同题核验占位（测试用）' },
    ]);
    run('_题图同题.mjs', ['导入', '--from', sqIn]);
    const old = { ...read(a.task), taskId: 't-20261206-010000-cccccc' }; delete old.ingestMode;
    put(path.join(root, '_录题', old.taskId + '.json'), old);
    const before = filesHash(root);
    const q = Q.scanReviewQueue(root);
    ok(q.items.length === 2 && q.summary.pending === 2, '仅新快录非空任务入队，历史任务不被静默改口径');
    ok(filesHash(root) === before, '非空队列查询也零写盘');
    ok(Q.scanReviewQueue(root, { student: '合成甲' }).items.length === 1, '同号跨学生任务严格隔离');
    const first = Q.claimReviewTask(root, { taskId: a.taskId, owner: 'worker-A', leaseSeconds: 60 });
    ok(first.claimed && first.token && read(a.task).review.status === 'processing', '领取持久化租约和执行者');
    ok(!Q.claimReviewTask(root, { taskId: a.taskId, owner: 'worker-B' }).claimed, '有效租约阻断重复领取');
    ok(!JSON.stringify(Q.scanReviewQueue(root)).includes(first.token), '状态投影不泄露租约token');
    ok(!JSON.stringify(Q.scanReviewQueue(root)).includes(root.replace(/\\/g, '\\\\')), '状态投影不含绝对路径');
    const attempts = read(a.task).review.attempts;
    Q.settleReviewTask(root, { taskId: a.taskId, token: first.token, action: '续租', leaseSeconds: 120 });
    ok(read(a.task).review.attempts === attempts, '续租不制造第二次领取记录');
    let rejected = false;
    try { Q.settleReviewTask(root, { taskId: a.taskId, token: 'wrong-token', action: '完成' }); } catch { rejected = true; }
    ok(rejected && read(a.task).review.status === 'processing', '他人的完成回执拒绝且不改记录');
    rejected = false;
    try { Q.settleReviewTask(root, { taskId: a.taskId, token: first.token, action: '完成' }); } catch (e) { rejected = /双路/.test(e.message); }
    ok(rejected && read(a.task).review.status === 'processing', '未做盲解不能凭一句已完成关闭队列');
    // 已知合成题2，两路测试回执验证机制，不代表真实用户题已被独立解答。
    const registerBefore = filesHash(root);
    rejected = false;
    try { run('_盲解复核.mjs', ['批量', '--student', '合成甲', '--results', 'M0001=一致', '--solver', 'bare-worker']); } catch { rejected = true; }
    ok(rejected && filesHash(root) === registerBefore, '快录卡裸登记拒绝且业务字节不变');
    for (const field of ['answerSlotsAt', 'answerSlotsFp']) {
      const original = read(a.idx), changed = JSON.parse(JSON.stringify(original));
      changed.subjects.数学.items[0][field] = field === 'answerSlotsAt' ? [2] : 'changed-mapping'; put(a.idx, changed);
      rejected = false;
      try { register(first, '合成甲', 1, 'stale-mapping-worker'); } catch { rejected = true; }
      ok(rejected && !fs.existsSync(path.join(root, '_盲解双路.json')), '在途改变 ' + field + ' 拒绝旧解题登记');
      put(a.idx, original);
    }
    register(first, '合成甲', 1, 'synthetic-lane1');
    rejected = false;
    try { Q.settleReviewTask(root, { taskId: a.taskId, token: first.token, action: '完成' }); } catch (e) { rejected = /双路/.test(e.message); }
    ok(rejected, '只有一路真实登记时仍拒绝完成');
    register(first, '合成甲', 2, 'synthetic-lane2');
    const beforeSettleAdmit = JSON.parse(run('_标记复习.mjs', ['准入', '--student', '合成甲', '--json']));
    ok(beforeSettleAdmit.admit['合成甲|M0001'].ok === false, '双路已登记但严谨复核未关单仍不正式准入');
    const store = path.join(root, '_原图', sha(a.image).slice(0, 2), sha(a.image) + '.png');
    const bytes = fs.readFileSync(store); fs.writeFileSync(store, 'corrupt-store');
    rejected = false;
    try { Q.settleReviewTask(root, { taskId: a.taskId, token: first.token, action: '完成' }); } catch (e) { rejected = /保全家/.test(e.message); }
    ok(rejected, '保全库对象名相同但字节损坏仍拒绝完成');
    fs.writeFileSync(store, bytes);
    const done = Q.settleReviewTask(root, { taskId: a.taskId, token: first.token, action: '完成' });
    ok(done.status === 'completed' && Q.scanReviewQueue(root, { student: '合成甲' }).summary.completed === 1, '真实CLI双路与门禁通过后才完成');
    const completedAdmit = JSON.parse(run('_标记复习.mjs', ['准入', '--student', '合成甲', '--json']));
    ok(completedAdmit.admit['合成甲|M0001'].ok === true, '完成真实检查后正式准入恢复可用');
    ok(!read(a.task).review.token && !Q.claimReviewTask(root, { taskId: a.taskId, owner: 'worker-C' }).claimed, '完成释放租约且不重复执行');
    const completedTask = read(a.task), completedIndex = read(a.idx);
    const laneFile = path.join(root, '_盲解双路.json'), completedLanes = read(laneFile);
    const mixed = { ...completedTask, pageSummary: { totalQuestions: 2, judgedWrong: 1, judgedRight: 0 },
      skipped: [{ what: '第2题', reason: '手写作答看不清，尚未判定' }], needsPageReview: true };
    put(a.task, mixed);
    ok(Q.scanReviewQueue(root, { student: '合成甲' }).summary.pending === 1, '整页判卷元数据变化使旧完成证据失效');
    const mixedClaim = Q.claimReviewTask(root, { taskId: a.taskId, owner: 'mixed-page-worker' });
    const inFlight = read(a.task);
    put(a.task, { ...inFlight, skipped: [...inFlight.skipped, { what: '第3题', reason: '新发现未判题' }] });
    rejected = false;
    try { Q.settleReviewTask(root, { taskId: a.taskId, token: mixedClaim.token, action: '续租' }); } catch (e) { rejected = /已变/.test(e.message); }
    ok(rejected, '在途未判项变化拒绝旧版本续租与提交');
    put(a.task, inFlight);
    register(mixedClaim, '合成甲', 1, 'mixed-page-lane1');
    register(mixedClaim, '合成甲', 2, 'mixed-page-lane2');
    const mixedDone = Q.settleReviewTask(root, { taskId: a.taskId, token: mixedClaim.token, action: '完成' });
    const mixedRow = Q.scanReviewQueue(root, { student: '合成甲' }).items[0];
    ok(mixedDone.status === 'blocked' && mixedDone.cardReviewStatus === 'completed' && mixedDone.needsPageReview === true,
      '混合页已录卡通过双路不冒充整页完成');
    ok(mixedRow.status === 'blocked' && mixedRow.needsPageReview === true && /仍有题待补判/.test(mixedRow.reason),
      '混合页未判欠账进入需处理投影且保留解释');
    ok(!Q.claimReviewTask(root, { taskId: a.taskId, owner: 'mixed-repeat', retryBlocked: true }).claimed,
      '卡已完成而页面待补判不重复消耗相同双路任务');
    // 只还原本用例先前经真实门禁完成的合成字节，继续独立检验其余失效路径。
    put(a.task, completedTask); put(a.idx, completedIndex); put(laneFile, completedLanes);
    for (const field of ['answerSlotsAt', 'answerSlotsFp']) {
      const intact = read(a.idx), changed = JSON.parse(JSON.stringify(intact));
      changed.subjects.数学.items[0][field] = field === 'answerSlotsAt' ? [99] : 'bad-fingerprint';
      put(a.idx, changed);
      ok(Q.scanReviewQueue(root, { student: '合成甲' }).summary.pending === 1, '完成后改变真实契约字段 ' + field + ' 重新待复核');
      put(a.idx, intact);
    }
    fs.writeFileSync(store, 'changed-after-completion');
    ok(Q.scanReviewQueue(root, { student: '合成甲' }).summary.pending === 1, '完成后保全对象字节损坏会重新待复核');
    fs.writeFileSync(store, bytes);
    const originalLedger = read(path.join(root, '_原卷台账.json'));
    const revokedLedger = JSON.parse(JSON.stringify(originalLedger)); delete revokedLedger.cards['合成甲|M0001'];
    put(path.join(root, '_原卷台账.json'), revokedLedger);
    ok(Q.scanReviewQueue(root, { student: '合成甲' }).summary.pending === 1, '完成后撤销原卷来源会重新待复核');
    put(path.join(root, '_原卷台账.json'), originalLedger);
    fs.appendFileSync(path.join(a.dir, '题干.html'), '<p>新增条件</p>\n');
    ok(Q.scanReviewQueue(root, { student: '合成甲' }).summary.pending === 1, '完成后题面改动自动重新待复核');
    const afterEdit = Q.claimReviewTask(root, { taskId: a.taskId, owner: 'worker-D' });
    let idx = read(a.idx); idx.subjects.数学.items[0].answer = '4'; put(a.idx, idx);
    const changedAdmit = JSON.parse(run('_标记复习.mjs', ['准入', '--student', '合成甲', '--json']));
    ok(changedAdmit.admit['合成甲|M0001'].ok === false && /快录/.test(changedAdmit.admit['合成甲|M0001'].why),
      '只改答案且题干指纹未变也拒绝旧盲解正式准入');
    const beforeGroup = filesHash(root);
    rejected = false;
    try { run('_标记复习.mjs', ['组卷', '--student', '合成甲', '--ids', 'M0001', '--force']); } catch (e) { rejected = /快录严谨复核门禁/.test(e.message); }
    ok(rejected && filesHash(root) === beforeGroup, '实际CLI组卷不能用force绕过已变化的快录复核，且零业务写盘');
    rejected = false;
    try { Q.settleReviewTask(root, { taskId: a.taskId, token: afterEdit.token, action: '完成' }); } catch (e) { rejected = /已变/.test(e.message); }
    ok(rejected, '在途改答案使旧复核回执失效');
    const redo = Q.claimReviewTask(root, { taskId: a.taskId, owner: 'worker-E' });
    ok(redo.claimed && redo.token !== afterEdit.token, '内容变更后可领取新版本，不永久卡死');
    rejected = false;
    try { Q.settleReviewTask(root, { taskId: a.taskId, token: redo.token, action: '完成' }); } catch { rejected = true; }
    ok(rejected, '新答案版本不能借旧双路回执关单');
    Q.settleReviewTask(root, { taskId: a.taskId, token: redo.token, action: '退回', note: 'internal-sensitive-note' });
    ok(Q.scanReviewQueue(root, { student: '合成甲' }).summary.retry === 1, '失败显式退回为可重试');
    ok(!JSON.stringify(Q.scanReviewQueue(root)).includes('internal-sensitive-note'), '内部失败详情不进入界面状态');
    const t = Date.now();
    const abandoned = Q.claimReviewTask(root, { taskId: b.taskId, owner: 'crashed-worker', leaseSeconds: 60, now: t });
    ok(Q.scanReviewQueue(root, { student: '合成乙', now: t + 61000 }).summary.retry === 1, '崩溃留下的租约到期可恢复');
    const reclaimed = Q.claimReviewTask(root, { taskId: b.taskId, owner: 'recovery-worker', now: t + 61000 });
    ok(reclaimed.claimed && reclaimed.token !== abandoned.token, '到期重领生成新token，保留尝试次数');
    const beforeStaleRegistration = filesHash(root);
    rejected = false;
    try { register(abandoned, '合成乙', 1, 'expired-worker'); } catch { rejected = true; }
    ok(rejected && filesHash(root) === beforeStaleRegistration, '失效旧执行者不能借盲解CLI写入新指纹回执');
    rejected = false;
    try { Q.settleReviewTask(root, { taskId: b.taskId, token: abandoned.token, action: '退回', now: t + 62000 }); } catch { rejected = true; }
    ok(rejected, '失效旧执行者不能回写新租约');
    Q.settleReviewTask(root, { taskId: b.taskId, token: reclaimed.token, action: '阻塞', now: t + 62000 });
    ok(Q.scanReviewQueue(root, { student: '合成乙' }).summary.blocked === 1, '无法自动处理的分歧显式列需处理');
    ok(!Q.claimReviewTask(root, { taskId: b.taskId, owner: 'retry-worker' }).claimed, '阻塞任务不被普通夜间轮询反复消耗');
    const explicitRetry = Q.claimReviewTask(root, { taskId: b.taskId, owner: 'retry-worker', retryBlocked: true });
    ok(explicitRetry.claimed, '处理问题后可明确指定阻塞任务重试');
    Q.settleReviewTask(root, { taskId: b.taskId, token: explicitRetry.token, action: '退回' });
    const concurrentSource = `import { claimReviewTask } from ${JSON.stringify(pathToFileURL(path.join(tools, '_复核队列.mjs')).href)}; console.log(JSON.stringify(claimReviewTask(process.argv[1],{taskId:process.argv[2],owner:process.argv[3]})));`;
    const claims = await Promise.all(Array.from({ length: 5 }, (_, i) => new Promise((resolve, reject) => {
      const env = { ...process.env }; delete env.CTB_LOCK_TOKEN;
      const p = spawn(process.execPath, ['--input-type=module', '-e', concurrentSource, root, b.taskId, 'concurrent-' + i], { env });
      let out = '', err = ''; p.stdout.on('data', s => out += s); p.stderr.on('data', s => err += s);
      p.on('error', reject); p.on('close', code => code === 0 ? resolve(JSON.parse(out.trim().split(/\r?\n/).pop())) : reject(new Error(err)));
    })));
    ok(claims.filter(x => x.claimed).length === 1, '五个真实并发进程仅一个取得同任务租约');
    const zero = { ...read(a.task), taskId: 't-20261206-010000-eeeeee', landedCardIds: [], landedZeroAt: '2026-12-06', needsPageReview: true };
    delete zero.review; put(path.join(root, '_录题', zero.taskId + '.json'), zero);
    ok(Q.scanReviewQueue(root).items.find(x => x.taskId === zero.taskId).status === 'blocked', '零卡但未知题具名保留，不伪报全对或全部完成');
    rejected = false;
    try { Q.claimReviewTask(root, { taskId: '../escape', owner: 'worker' }); } catch { rejected = true; }
    ok(rejected, '路径穿越任务号在任何写操作前拒绝');
    rejected = false;
    try { Q.claimReviewTask(root, { owner: 'worker', leaseSeconds: NaN }); } catch { rejected = true; }
    ok(rejected, '非法租约参数拒绝');
    const corrupt = path.join(root, '_录题', 't-20261206-010000-dddddd.json');
    fs.writeFileSync(corrupt, '{broken');
    rejected = false;
    try { Q.scanReviewQueue(root); } catch { rejected = true; }
    ok(rejected, '损坏任务响亮失败，不能伪报队列为空');
    console.log('RESULT=PASS 断言=' + n + ' 失败=0');
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in envBefore)) delete process.env[k];
    Object.assign(process.env, envBefore);
    // 唯一由本用例新建的临时树；绝不清理外部传入的库。
    if (path.dirname(base) === os.tmpdir() && path.basename(base).startsWith('gn-review-queue-')) fs.rmSync(base, { recursive: true, force: true });
  }
})().catch(e => { console.error(e.stack); console.log('RESULT=FAIL 断言=' + n); process.exitCode = 1; });
