/* 拾光小册 · 录题任务记录（本地任务绑定）
 *
 * 为什么要有它（建议书 §4「任务绑定及兼容」）：
 *   现在页面把任务单交给 AI 之后**什么都不留**——AI 回传的 JSON 只做格式校验，
 *   没人知道"这份结果对应的是哪张图、哪版配方、哪次任务"。于是"把 A 的结果贴进 B"这种错配
 *   在程序看来完全合法；而它是最危险的一类静默错误：卡会挂到错的题上，且不可回溯。
 *
 * 三层校验（对应建议书 §4 的"格式通过 / 与任务及原图匹配 / 内容已人工确认"）：
 *   ① 格式：**不在这里实现**，直接调 `_配方.mjs 校验`（唯一实现，界面与 CLI 共用同一份）；
 *   ② 匹配：信封 taskId 必须等于本地记录；卡的 sourceImageSha256 / 信封 imageSha256
 *      必须等于记录里的原图 sha（跨任务、图不一致、任务不存在都给**具体原因**）；
 *      ★ 记录**没有**原图 sha（image.sha256=null）时第二层**未覆盖**：如实打印并按不匹配
 *        给 exit 3 —— 契约对该层是无条件表述，缺 sha 就永远满足不了它（D-4：旧实现跳过却打印"通过"）。
 *   ③ 人工确认：记录里的 `confirmedAt` 只由人显式 `确认` 才写。程序不替人确认。
 *
 * 数据落点：`<库根>\_录题\<taskId>.json`（**用户数据**，随库走，走 `_安全写.mjs` 原子写）。
 *   它不是过程件——删掉它就等于删掉"这批卡当时是哪张图、哪版配方产的"。
 *
 * 退出码：0 通过/成功 · 1 格式不通过 · 2 任务不存在/用法错 · 3 与任务不匹配
 *   （旧命令 `_配方.mjs` 的 0/1/2 语义不变；3 只属于本工具）
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { libraryRoot, toolPath, TOOL_DIR } from './_库根.mjs';
import { writeJsonAtomic, readJsonStrict, acquireLibLock } from './_安全写.mjs';
/* ★ 2026-11-03（批次 1 收尾 · P1-#1）：容错文本抽取的**唯一实现**在 `_配方.mjs`。
   于是这两个模块互相 import（`_配方.mjs` 也 import 本模块的 createTask/newTaskId）——
   这是 ESM 循环，但两个方向都只在**运行时**用对方的导出（不在模块体里调用），因此安全。
   ⚠ 前提是 `_配方.mjs` 有"被当脚本才执行入口"的闸（它以前没有：import 它就等于跑 main()
   并 exit —— 那样本模块的每个子命令都会当场失效）。两侧都别把 import 期副作用加回来。 */
import * as recipeEngine from './_配方.mjs';
import { lookupIssues, lookupGateRequired } from './_来源.mjs';
/* ★ 2026-11-04（M1·实测）：参数解析改走**唯一实现** `_参数.mjs`。 */
import { parseArgs, COMMON_VALUE_FLAGS } from './_参数.mjs';

const argv = process.argv.slice(2);
/* ★ 2026-11-04（M1·实测）：参数解析改走**唯一实现** `_参数.mjs`。
   原先这里是"下一个参数像不像 flag 决定它是不是值"的自抄解析器 ⇒
   值以 `--` 开头时会被**解析成另一个 flag**（凭空打开一个开关）。
   现在：已知带值 flag **无条件消费下一个参数**（哪怕它长得像 flag）。 */
const { action: _cmd, opt, positional } = parseArgs(argv, {
  valueFlags: [
    ...COMMON_VALUE_FLAGS,
    /* ★ 2026-11-05（外部复核实测 N2）：`--fingerprint` 漏声明 —— `val('fingerprint')`
       靠"未知 flag 回退"才吃到值，未被"已知带值无条件消费"保护（值以 -- 开头会被吃成开关）。
       同时修注释错误：`task` **不是**开关 —— `看 --task <taskId>`（cmdShow :195）与
       `确认 --task` 都按值消费 taskId（val('task')），列入带值表是对的；
       本工具真正的布尔开关只有 `json`。此前注释写"json/task 是开关"把两者混了。 */
    'task', 'recipe-ver', 'image-sha', 'contract-digest', 'cards', 'in', 'limit',
    'fingerprint', 'by', 'student', 'ingest-mode',
  ],
});
/* 缺省命令 = 空（与改前 `argv[0] || ''` 同口径）。 */
const cmd = _cmd || '';
/* 取值语义与改前 `val` 一致：给了 flag 但没给值 ⇒ 回落默认值（不是 `true`）。 */
const val = (k, d = '') => { const v = opt[k]; return (v === undefined || v === true) ? d : v; };
const JSON_OUT = !!opt.json;

/* ★ 2026-11-03（批次 1 收尾「页面接线」）：`--data` 与 `_配方.mjs` 同口径 —— 壳显式传库根，
   不依赖环境变量继承（桌面壳起 node 子进程时 CTB_DATA 不一定在）。必须落在任何 libraryRoot()
   调用之前；ROOT() 是惰性的（见下），这里改 env 就够。
   被当库引入时（`_配方.mjs` import 本模块）没有 --data，env 由 `_配方.mjs` 自己落。 */
const explicitData = val('data', '');
if (explicitData) process.env.CTB_DATA = path.resolve(explicitData);

/* ★ 库根**惰性**解析：本模块会被 `_配方.mjs` import，而 `_配方.mjs` 的 `--data` 是在
   模块体里（import 执行完之后）才写进 CTB_DATA 的 ⇒ 顶层就调 libraryRoot() 会解析成错的根。 */
let _root = null, _dir = null;
const ROOT = () => (_root || (_root = libraryRoot()));
const TASK_DIR = () => (_dir || (_dir = path.join(ROOT(), '_录题')));
const SCHEMA = 'glimmernote.ingest-task/v1';
const INGEST_MODES = ['quick', 'immediate'];

/** 老任务没有模式字段时保留原来的立即复核契约；只有新建任务默认快录。 */
export function ingestModeOf(task) {
  return task && task.ingestMode === 'quick' ? 'quick' : 'immediate';
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const nowLocal = () => {
  const d = new Date(); const p = (n, w = 2) => String(n).padStart(w, '0');
  const off = -d.getTimezoneOffset(); const sg = off >= 0 ? '+' : '-';
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' +
    p(d.getMinutes()) + ':' + p(d.getSeconds()) + sg + p(Math.floor(Math.abs(off) / 60)) + ':' + p(Math.abs(off) % 60);
};
const stamp = () => nowLocal().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

/** 新任务号：时间戳 + 6 位随机（同图同配方再生成也是**两个**任务，便于"错配必须被发现"） */
export function newTaskId() {
  return 't-' + stamp() + '-' + crypto.randomBytes(3).toString('hex');
}

const taskFile = (id) => path.join(TASK_DIR(), id + '.json');

export function loadTask(id) {
  const f = taskFile(String(id || ''));
  if (!id || !fs.existsSync(f)) return null;
  return readJsonStrict(f, { shape: j => j && j.taskId === id, what: '任务记录', label: id + '.json' });
}

/** 写一条任务记录（导出给 `_配方.mjs 组装 --task` 用） */
export function createTask(rec) {
  const taskId = rec.taskId || newTaskId();
  const text = String(rec.taskText || '');
  const ingestMode = rec.ingestMode === undefined ? 'quick' : rec.ingestMode;
  if (!INGEST_MODES.includes(ingestMode)) throw new Error('ingestMode 只接受 quick 或 immediate');
  /* ★ 2026-11-03（批次 1 收尾 · D-4）：`image.rel` 与 `image.sha256` 必须**同生同灭**。
     有 rel 没有 sha 的记录（"勾了图却没拿到 sha"）第二层永远无从核对 —— 契约 §四 对该层是
     **无条件**表述，那种记录只会产一条"永远对不上"的空壳。写入口 fail-closed。
     （`_配方.mjs 组装` 的 rel 非空必然带着算好的 sha：原图读不到时它在更早处 return 2；
       故本抛错对它是不可达路径，只挡"手工调库/新子命令"这类旁路。`新` 另有一处用法级检查，
       给的是 exit 2 + 一句话，而不是这里的一行栈。） */
  const image = rec.image || { sha256: null, rel: null };
  if (image.rel && !image.sha256) {
    throw new Error('createTask 拒绝落盘：image.rel=' + image.rel + ' 但没有 image.sha256 —— 无法对图的任务记录不许生成（D-4）');
  }
  const doc = {
    schema: SCHEMA,
    taskId,
    createdAt: nowLocal(),
    recipe: rec.recipe || null,
    cards: rec.cards || [],
    image,
    subject: rec.subject || null,
    ingestMode,
    /* ★ 2026-11-15（对外开放 v2 / A-3）：学生化名随任务落盘——页面在生成前已选学生，
       指引第 6 步入库命令与工作单都直接引用它。CLI 不传为 null（行为不变）。 */
    student: rec.student || null,
    contractDigest: rec.contractDigest || null,
    taskDigest: sha256(text),
    taskText: text,
  };
  const release = acquireLibLock(ROOT(), { label: '_录题任务 新 ' + taskId });
  try {
    fs.mkdirSync(TASK_DIR(), { recursive: true });
    /* 新建不能覆盖已有任务：已有记录可能已经附带复核租约或入库结果。 */
    if (fs.existsSync(taskFile(taskId))) throw new Error('任务已存在，拒绝覆盖：' + taskId);
    writeJsonAtomic(taskFile(taskId), doc, { indent: 1 });
  } finally { release(); }
  return doc;
}

/* ---------- 新 ---------- */
function cmdNew() {
  const mode = val('ingest-mode', 'quick');
  if (!INGEST_MODES.includes(mode) || opt['ingest-mode'] === true) { console.error('--ingest-mode 只接受 quick 或 immediate'); return 2; }
  const inFile = val('in', '');
  if (!inFile || !fs.existsSync(path.resolve(inFile))) { console.error('用法：新 --recipe <id> --in <任务单.md> …（--in 必填且须存在）'); return 2; }
  const text = fs.readFileSync(path.resolve(inFile), 'utf8');
  const cardsRaw = val('cards', '');
  /* ★ 2026-11-03（D-4 同族）：勾了图却没拿到 sha 的组合在**生成时**就拒掉。
     为什么要在这里再拦一次（`createTask` 已有同一条不变量）：它是**用法错**——应当给人
     一句话 + exit 2，而不是让库函数抛出的栈打在用户脸上。 */
  const imgRel = val('image', ''), imgSha = val('image-sha', '');
  if (imgRel && !imgSha) {
    console.error('✖ 拒绝：给了 --image（' + imgRel + '）却没给 --image-sha —— 这种任务记录的第二层永远无从核对（契约 §四 第二层是无条件的）。要么两个都给，要么两个都不给。');
    return 2;
  }
  if (imgSha && !/^[0-9a-f]{64}$/i.test(imgSha)) {
    console.error('✖ 拒绝：--image-sha 必须是原图完整 sha256（64 位十六进制），收到：' + imgSha);
    return 2;
  }
  const doc = createTask({
    recipe: { id: val('recipe'), version: val('recipe-ver'), fingerprint: val('fingerprint') },
    subject: val('subject') || null,
    ingestMode: mode,
    student: val('student') || null,
    image: { sha256: imgSha.toLowerCase() || null, rel: imgRel || null },
    cards: cardsRaw ? cardsRaw.split(',').map(s => s.trim()).filter(Boolean).map(s => {
      const [id, ver] = s.split('@'); const [packId, cardId] = id.split('/');
      return { packId: packId || null, cardId: cardId || id, version: ver || null };
    }) : [],
    contractDigest: val('contract-digest') || null,
    taskText: text,
  });
  if (JSON_OUT) { process.stdout.write(JSON.stringify({ taskId: doc.taskId, taskDigest: doc.taskDigest }) + '\n'); return 0; }
  process.stdout.write(doc.taskId + '\n');
  process.stderr.write('已记录任务 ' + doc.taskId + '（图 ' + (doc.image.sha256 ? doc.image.sha256.slice(0, 12) + '…' : '未指定') +
    '，任务单 ' + text.length + ' 字符，摘要 ' + doc.taskDigest.slice(0, 12) + '…）\n');
  return 0;
}

/* ---------- 列 / 看 ---------- */
function allTasks() {
  if (!fs.existsSync(TASK_DIR())) return [];
  const out = [];
  for (const f of fs.readdirSync(TASK_DIR())) {
    if (!/^t-.*\.json$/.test(f)) continue;
    try { const j = JSON.parse(fs.readFileSync(path.join(TASK_DIR(), f), 'utf8')); if (j && j.taskId) out.push(j); } catch { /* 坏记录跳过（列清单不该因一条坏件整体失败） */ }
  }
  out.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return out;
}

function cmdList() {
  const limit = Number(val('limit', '20')) || 20;
  const all = allTasks();
  const rows = all.slice(0, limit).map(j => ({
    taskId: j.taskId, createdAt: j.createdAt, recipe: (j.recipe && j.recipe.id) || null,
    subject: j.subject, ingestMode: ingestModeOf(j), image: (j.image && j.image.sha256) ? j.image.sha256.slice(0, 12) : null,
    student: j.student || null, confirmed: !!j.confirmedAt,
    confirmedBy: j.confirmedBy || (j.confirmedAt ? 'human' : null),
  }));
  if (JSON_OUT) { process.stdout.write(JSON.stringify({ total: all.length, tasks: rows }) + '\n'); return 0; }
  if (!rows.length) { console.log('（还没有任务记录；生成任务单时加 --task 才会留痕）'); return 0; }
  console.log('任务记录 ' + all.length + ' 条（最新 ' + rows.length + '）：');
  for (const r of rows) console.log('  ' + r.taskId + '  ' + (r.createdAt || '') + '  ' + (r.recipe || '?') +
    '  ' + (r.subject || '?') + '  图=' + (r.image || '(无)') + (r.confirmed ? '  ✔已确认' : ''));
  return 0;
}

function cmdShow() {
  const id = positional[0] || val('task', '');
  const j = loadTask(id);
  if (!j) { console.error('任务不存在：' + (id || '(未给 taskId)')); return 2; }
  if (JSON_OUT) { process.stdout.write(JSON.stringify(j) + '\n'); return 0; }
  console.log('任务 ' + j.taskId);
  console.log('  建立时间：' + j.createdAt);
  console.log('  配方：' + ((j.recipe && j.recipe.id) || '?') + ' v' + ((j.recipe && j.recipe.version) || '?') +
    '  指纹=' + ((j.recipe && j.recipe.fingerprint) || '?'));
  console.log('  学科：' + (j.subject || '?'));
  console.log('  录题模式：' + ingestModeOf(j) + (ingestModeOf(j) === 'quick' ? '（初判入库后待深入复核）' : '（入库后立即双路复核）'));
  console.log('  原图：' + ((j.image && j.image.sha256) || '(未记录)') + ((j.image && j.image.rel) ? '  ' + j.image.rel : ''));
  console.log('  卡：' + (j.cards && j.cards.length ? j.cards.map(c => (c.packId ? c.packId + '/' : '') + c.cardId + (c.version ? '@' + c.version : '')).join(', ') : '(无，仅内置配方)'));
  console.log('  学生：' + (j.student || '(未记录)'));
  console.log('  契约摘要：' + (j.contractDigest || '(无)'));
  console.log('  任务单摘要：' + j.taskDigest + '（' + String(j.taskText || '').length + ' 字符，记录里留了全文）');
  console.log('  人工确认：' + (j.confirmedAt ? j.confirmedAt + (j.confirmedBy ? '（' + j.confirmedBy + '）' : '') + (j.confirmNote ? '（' + j.confirmNote + '）' : '') : '**未确认**'));
  return 0;
}

/* ---------- 确认（第三层由人写；2026-11-15 起也可由 AGENT 代确认并如实留痕） ---------- */
/* ★ 2026-11-15（对外开放 v2 / A-2）：`--by <human|agent>`。
 *   为什么只加标记不改门禁：方案 v2 的信任模型裁定（用户 2026-11-15）——AGENT 跑在用户
 *   自己机器上、读的是用户自己孩子的照片，录题全自动是业务前提；人工否决权不取消、只后移
 *   （改卡/撤卡/修订链与四道门禁一道不少）。confirmedBy 只回答"这次确认是谁写的"，让
 *   "代理代确认"**可审计**（台账可视化、人回看不全信全疑），不是把第三层放空。 */
const CONFIRM_BY = ['human', 'agent'];
function cmdConfirm() {
  const id = positional[0] || val('task', '');
  const by = val('by', 'human');
  if (!CONFIRM_BY.includes(by)) {
    console.error('✖ --by 只接受 ' + CONFIRM_BY.join(' 或 ') + '，收到：' + by);
    return 2;
  }
  const release = acquireLibLock(ROOT(), { label: '_录题任务 确认 ' + id });
  try {
    /* 与领取/续租复核共用库锁，必须在锁内重读，不能覆盖别的进程刚写入的 review。 */
    const j = loadTask(id);
    if (!j) { console.error('任务不存在：' + (id || '(未给 taskId)')); return 2; }
    j.confirmedAt = nowLocal();
    j.confirmedBy = by;
    j.confirmNote = val('note', '') || null;
    writeJsonAtomic(taskFile(j.taskId), j, { indent: 1 });
    console.log('已确认任务 ' + j.taskId + '：' + j.confirmedAt + '（' + by + '）' + (j.confirmNote ? '（' + j.confirmNote + '）' : ''));
    return 0;
  } finally { release(); }
}

/* ---------- 绑定校验（三层） ---------- */
function cmdBind() {
  const id = positional[0] || val('task', '');
  const inFile = val('in', '');
  if (!id) { console.error('用法：绑定校验 <taskId> --in <cards.json>'); return 2; }
  if (!inFile || !fs.existsSync(path.resolve(inFile))) { console.error('输入文件不存在：' + (inFile || '(未给 --in)')); return 2; }
  const rec = loadTask(id);
  if (!rec) { console.error('✖ 任务不存在：' + id + '（跨任务贴错、或任务记录被删；先跑 `列` 看有哪些任务）'); return 2; }
  const abs = path.resolve(inFile);

  /* ★ 2026-11-03（批次 1 收尾 · P1-#1）：解析走**唯一实现**（`_配方.mjs` 的 extractJsonText）。
     改前这里是裸 `JSON.parse`，而录题页自己写了一份"首个 { 到最后一个 }"的截取并自称"同一口径"
     —— 页面放行、CLI 拒收，同一次粘贴的结论取决于从哪进（两份实现必然漂移，本仓 L-286）。
     现在页面把原文原样交过来，容错只在这里（且由同一个函数）做。 */
  const ex = recipeEngine.extractJsonText(fs.readFileSync(abs, 'utf8'));
  if (!ex.ok) {
    console.error('✖ 第一层不通过：不是合法 JSON（' + ex.error.message + '）' +
      (ex.how === 'none' ? '\n  提示：内容里连花括号都没有（AI 可能只回了一段话，没给 JSON）。'
        : ex.how === 'braces' ? '\n  已剥掉花括号外的说明文字再试，仍未通过。' : ''));
    return 1;
  }
  const obj = ex.value;
  const extracted = ex.how;

  /* 信封：`{envelope:{schema,taskId,imageSha256}, result:{…原业务对象…}}`
     —— 外层信封携带任务身份，**不动** cards 上已设的 additionalProperties:false（建议书 §4）。
     ★ 2026-11-03（批次 1 收尾 · P1-#2）：**信封形状单独判**。
     改前是 `const env = (… && obj.envelope && obj.result) ? obj.envelope : null;` ⇒
     `{envelope:{…}}`（有信封、缺 result）被**静默降级成"裸对象"路径**，于是它被当成业务对象
     送去格式层，报错是「root 缺必填字段「pageSummary」」——用户会以为自己的 cards 写错了，
     而不是漏了 result 包装（Lead 实测：`work\_audit-envelope-missing-result.cjs`）。
     现在只要 `envelope` 这个键**存在**就必须按信封处置：形状不对 ⇒ 明说哪里不对、退 1（格式层）、
     `--json` 里带 `envelope:'malformed'`。**绝不**退回裸对象路径 —— 那正是"指错方向"的来源。
     判据锚点：`tests\neg-task-binding.cjs` 的 5 段（把下面的 `envMalformed` 判据退回一行式，
     那几条必须真红；同一份输入走"修复前的降级路径"= 把它交给 `_配方.mjs 校验` 的输出，
     在该用例里也被真跑一遍作为判据自证）。 */
  const isPlainObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const envPresent = isPlainObj(obj) && ('envelope' in obj);
  let env = null, envMalformed = '';
  if (envPresent) {
    if (!isPlainObj(obj.envelope)) {
      envMalformed = '「envelope」必须是对象（信封形如 {envelope:{…}, result:{…}}），实际是 ' + (Array.isArray(obj.envelope) ? 'array' : typeof obj.envelope);
    } else if (!('result' in obj)) {
      envMalformed = '返回 JSON 的信封不完整：缺 result（信封必须形如 {envelope:{…}, result:{…}}）';
    } else if (!isPlainObj(obj.result)) {
      envMalformed = '信封的 result 必须是对象（原业务对象：pageSummary / cards / skipped），实际是 ' + (Array.isArray(obj.result) ? 'array' : typeof obj.result);
    } else {
      env = obj.envelope;
    }
  }
  const result = env ? obj.result : obj;
  const reasons = [];

  /* 信封畸形 ⇒ 在这里收口（**不**把它交给格式层，否则又会得到指错方向的 pageSummary 文案）。
     退出码 1 = 格式层（契约 §五）：这份 JSON 的**外层包装**就不对，先改 JSON。
     第二层记 `not-judged`（**不是** pass、也不是 `not-covered` —— 后者是"记录缺原图 sha"专用的语义）。 */
  if (envMalformed) {
    const reason = '信封畸形：' + envMalformed;
    const confirmed0 = !!rec.confirmedAt;
    if (JSON_OUT) {
      process.stdout.write(JSON.stringify({
        taskId: rec.taskId, format: 'fail', formatCode: 1, extracted,
        envelope: 'malformed', envelopeError: envMalformed,
        matched: false, layer2: 'not-judged', confirmed: confirmed0,
        reasons: [reason], layer3: confirmed0 ? 'confirmed' : 'pending-human',
      }) + '\n');
      return 1;
    }
    console.log('绑定校验 · 任务 ' + rec.taskId);
    if (extracted === 'braces') console.log('  输入：JSON 外裹了说明文字，已按首个 { 到最后一个 } 抽取');
    console.log('  ① 格式：**不通过**（exit 1）');
    console.log('     ✖ ' + reason);
    console.log('     这一条**不是** cards 写错了：外层用 envelope 包了结果，就必须同时给 result —— 补上再粘一次。');
    console.log('  ② 与任务及原图匹配：**未判定**（信封畸形，先把 result 补上；既不是"通过"，也不是"未覆盖"）');
    console.log('  ③ 内容已人工确认：' + (confirmed0 ? '已确认（' + rec.confirmedAt + '）' : '**未确认**（人看过之后再跑 `确认 ' + rec.taskId + '`）'));
    console.log('  ⇒ 结论：格式不通过，先改 JSON');
    return 1;
  }

  /* 直接调用配方的同一校验器。仅本机任务记录决定兼容版本，不认回传或命令行自报的版本。 */
  let fmtCode = 0, fmtOut = '';
  try {
    // 延迟到绑定时再访问导出，历史配方引擎仍能独立组装任务、计算指纹。
    const errors = recipeEngine.validateAgainst(rec.recipe && rec.recipe.id, result, rec.recipe);
    if (errors.length) { fmtCode = 1; fmtOut = errors.join('\n'); }
  } catch (e) { fmtCode = 1; fmtOut = e.message; }

  /* 第二层：与任务及原图匹配 —— 契约 §四 对它是**无条件**表述：
     信封 taskId == 记录 taskId；信封 imageSha256 == 记录图 sha；每张卡 sourceImageSha256 == 记录图 sha。 */
  const wantSha = rec.image && rec.image.sha256 ? String(rec.image.sha256).toLowerCase() : null;
  /* ★ 2026-11-03（批次 1 收尾 · D-4 修）：记录**没有原图 sha** 时第二层无从核对。
     旧判据是 `if (wantSha && …)` ⇒ 整段静默跳过，下面却仍打印「② 通过」；diff-reviewer 实测：
     记录 image.sha256=null + 信封 64×0 + 卡 64×f ⇒ **exit 0 且"② 通过"**。那是"更宽松 + 更响亮地
     说通过"，比没有防线更坏：页面侧 `ingest.js` 把 exit 0 直接渲染成
     "✔ 绑定校验通过（① 格式 + ② 与任务及原图匹配）"，于是界面也一起说谎。
     现按契约处置：记录缺 sha ⇒ 第二层**未覆盖**，如实打印（**绝不**打印"通过"）并按**不匹配**
     给 exit 3（唯一被页面映射成"不要入库"的码 ⇒ fail-closed）。 */
  const layer2Uncovered = !wantSha;
  if (env) {
    if (String(env.taskId || '') !== rec.taskId) reasons.push('信封 taskId=' + (env.taskId || '(空)') + ' ≠ 本任务 ' + rec.taskId + '（这是**另一个任务**的结果）');
  }
  if (layer2Uncovered) {
    reasons.push('本任务记录没有原图 sha256（image.sha256=null' + ((rec.image && rec.image.rel) ? '，rel=' + rec.image.rel : '') +
      '）⇒ 第二层**无从核对**' + ((env && env.imageSha256) ? '（信封声明 imageSha256=' + String(env.imageSha256).slice(0, 12) + '… 也无从比对）' : '') +
      '；这份结果**不能当作已验证**（重新生成任务单时带上照片）');
  } else {
    if (env && String(env.imageSha256 || '').toLowerCase() !== wantSha) {
      reasons.push('信封 imageSha256=' + String(env.imageSha256).slice(0, 12) + '… ≠ 本任务原图 ' + wantSha.slice(0, 12) + '…');
    }
    if (Array.isArray(result?.cards)) {
      result.cards.forEach((c, i) => {
        const got = c && c.sourceImageSha256 ? String(c.sourceImageSha256).toLowerCase() : null;
        if (got && got !== wantSha) reasons.push('cards[' + i + '].sourceImageSha256=' + got.slice(0, 12) + '… ≠ 本任务原图 ' + wantSha.slice(0, 12) + '…');
      });
    }
  }
  if (!env) {
    reasons.push('（提示）返回 JSON 没带信封 ⇒ 无法核对任务号，本次只核对原图 sha；旧格式仍按"仅格式校验"对待');
  }

  /* ★ 2026-12-26（检索留痕）：schema 只查 lookup 的形状；outcome↔answerSource 是否打架、
     检索词有没有带学生化名 —— 与入库器共用 `_来源.mjs` 的 lookupIssues，避免两处判据漂移。 */
  if (fmtCode === 0) {
    const cs = Array.isArray(result.cards) ? result.cards : [];
    cs.forEach((c, i) => {
      if (c.lookup === undefined && !lookupGateRequired(rec.recipe)) return;
      for (const m of lookupIssues(c, { student: rec.student || '' })) reasons.push('cards[' + i + '] ' + m);
    });
  }

  /* 第三层：人工确认（只读展示；确认由 `确认` 子命令写） */
  const confirmed = !!rec.confirmedAt;
  const hard = reasons.filter(r => !r.startsWith('（提示）'));
  /* layer2：pass（核对过且相符）· fail（核对过但不符）· not-covered（记录没有原图 sha，无从核对）。
     注意 not-covered 也进 hard ⇒ exit 3：**不许**把"没核对"当成"通过"。 */
  const layer2 = layer2Uncovered ? 'not-covered' : (hard.length ? 'fail' : 'pass');
  const code = fmtCode !== 0 ? 1 : (hard.length ? 3 : 0);

  if (JSON_OUT) {
    process.stdout.write(JSON.stringify({
      taskId: rec.taskId, format: fmtCode === 0 ? 'pass' : 'fail', formatCode: fmtCode, extracted,
      ...(fmtCode ? { formatErrors: fmtOut.split('\n').slice(0, 20) } : {}),
      /* envelope 三态（机器可读，P1-#2）：ok=信封齐且已识别 · absent=裸对象（旧格式）·
         malformed=有 envelope 但形状不对（走上面对分支，只可能出现在那条 early return 里）。 */
      envelope: env ? 'ok' : 'absent',
      matched: hard.length === 0, layer2, confirmed, reasons, layer3: confirmed ? 'confirmed' : 'pending-human',
    }) + '\n');
    return code;
  }
  const L2_TXT = {
    'pass': '通过',
    'fail': '**不匹配**',
    'not-covered': '**未覆盖**（本任务记录没有原图 sha256 ⇒ 第二层无从核对，**不算通过**）',
  };
  console.log('绑定校验 · 任务 ' + rec.taskId);
  if (extracted === 'braces') console.log('  输入：JSON 外裹了说明文字，已按首个 { 到最后一个 } 抽取（容错解析**只此一份**，页面与 CLI 同口径）');
  console.log('  ① 格式：' + (fmtCode === 0 ? '通过' : '**不通过**（exit ' + fmtCode + '）'));
  if (fmtCode !== 0) for (const line of String(fmtOut).trim().split('\n').slice(0, 20)) console.log('     ' + line);
  else console.log('     仅格式校验' + (env ? '（信封已识别）' : '（未与任务关联：返回 JSON 无信封）'));
  console.log('  ② 与任务及原图匹配：' + L2_TXT[layer2]);
  for (const r of hard) console.log('     ✖ ' + r);
  for (const r of reasons.filter(x => x.startsWith('（提示）'))) console.log('     ' + r);
  console.log('  ③ 内容已人工确认：' + (confirmed ? '已确认（' + rec.confirmedAt + '）' : '**未确认**（人看过之后再跑 `确认 ' + rec.taskId + '`）'));
  if (code === 0) console.log('  ⇒ 结论：格式与任务匹配都通过' + (confirmed ? '，且已人工确认' : '；**第三层未完成**'));
  else if (code === 1) console.log('  ⇒ 结论：格式不通过，先改 JSON');
  else if (layer2 === 'not-covered') console.log('  ⇒ 结论：第二层**未覆盖** —— 本任务记录没有原图可比，无法证明这份结果属于本次录题，**不要入库**（记录缺 image.sha256；重新生成任务单时带上照片）');
  else console.log('  ⇒ 结论：与任务不匹配（跨任务/图不一致），**不要入库**');
  return code;
}

/* ---------- 工作单（批次工作单落盘；2026-11-16 批次 B）----------
 * 把同批多条任务记录合成一份"批次工作单"（<库根>\_录题\工作单-<W号>.md）：
 * 出网纪律置顶 + 环境明文 + 任务清单表 + 进度留痕骨架。给本机 AGENT 读，
 * 任务单本身仍是每张照片的完整契约（方法+工序）。
 * 只写 --out 指定的文件（默认 <库根>\_录题\工作单-<W号>.md），走 _安全写原子写。
 * 任务记录必须已存在（工作单不造任务，只引用）——不存在即 exit 2。 */
function cmdWorksheet() {
  const ids = positional.filter(s => /^t-[0-9]{8}-[0-9]{6}-[0-9a-f]{6}$/.test(s));
  if (!ids.length) { console.error('用法：工作单 <taskId>… [--student <学生>] [--subject <学科>] [--out <文件>]'); return 2; }
  const recs = [];
  for (const id of ids) {
    const j = loadTask(id);
    if (!j) { console.error('任务不存在：' + id + '（工作单只引用已存在的任务记录）'); return 2; }
    recs.push(j);
  }
  const student = val('student', '') || (recs.find(r => r.student) || {}).student || null;
  const subject = val('subject', '') || (recs.find(r => r.subject) || {}).subject || null;
  const wno = 'W-' + stamp();
  const tasks = recs.map((r, i) => {
    const rel = (r.image && r.image.rel) || '';
    /* ⚠ 2026-11-19：`image.rel` 按契约是**库根相对**路径（界面传 `_收件箱/xxx.jpg`）。
       但 CLI 直接调 `_配方.mjs 组装 --image <绝对路径>` 时它会被原样记成绝对路径，
       此时 `path.join(ROOT(), 'D:\\…')` 会拼出 `<库根>\D:\…` 这种不存在的路径
       （实测已复现）。绝对路径就按原样用，别再拼一次库根。 */
    const abs = !rel ? ''
      : (path.isAbsolute(rel) ? path.normalize(rel) : path.join(ROOT(), rel.replace(/[\\/]+/g, path.sep)));
    /* ★ 2026-11-19：最后一列原写 `_录题\单-<taskId>.md` —— **那个文件从来没有任何代码写过**
       （实测真库 `_录题\` 下 `单-*.md` 计数 = 0，225 条任务记录里一条也没有）。
       工作单是派给 AGENT 的执行书，指着不存在的文件 ⇒ AGENT 只能自己找路。
       改成指向**任务记录 JSON**（它一定存在，且 `taskText` 里存着任务单全文）。 */
    return '| ' + (i + 1) + ' | ' + r.taskId + ' | ' + (abs || '（任务记录无原图）') + ' | ' +
      ((r.image && r.image.sha256) ? r.image.sha256.slice(0, 12) : '(无指纹)') + ' | ' + ingestModeOf(r) + ' | _录题\\' + r.taskId + '.json |';
  });
  /* ★ 2026-11-19（零选择 / ingest-auto）：配方合一后口径只有一条，工作单按 auto 口径写。
     老 ingest-page / ingest-independent 任务重放时仍如实标注它们的配方名与含义。 */
  const recipeIds = [...new Set(recs.map(r => (r.recipe && r.recipe.id) || '?'))];
  const recipeLine = recipeIds.map((rid) => {
    if (rid === 'ingest-auto') return '`ingest-auto`（自动口径：AI 看图自判形态与口径，收录=**独立判卷判错即收**）';
    if (rid === 'ingest-independent') return '`ingest-independent`（整页独立判卷：AI 自己解题比对，**不要求卷面有红笔**）';
    if (rid === 'ingest-page') return '`ingest-page`（红笔口径：只收**有红笔标出**的错题）';
    if (rid === 'ingest-single') return '`ingest-single`（单题：一题一张照片）';
    return '`' + rid + '`';
  }).join('、');
  const out = ['## 拾光小册 · 录题批次工作单 ' + wno,
    '',
    '- 学生：' + (student || '（未指定）') + '　学科：' + (subject || '（未指定）') + '　照片：' + recs.length + ' 张　生成于 ' + nowLocal(),
    '- 派发指令：`执行拾光小册工作单 ' + path.join(TASK_DIR(), '工作单-' + wno + '.md') + '`',
    '',
    '## 0. 出网纪律（第一红线，先读这个再动手）',
    '- 搜题只用文字：检索词只含题干纯文字；孩子真名换「某同学」；剔除学校/班级/学号/页眉页脚/文件路径',
    '- 照片不出机器：不上传、不图搜、不云 OCR、不贴在线工具',
    '- 除搜题文字外的一切外发默认禁止；拿不准 = 不发',
    '- 检索词清单写进汇总报告（用户会抽检）',
    '',
    '## 1. 环境（本机明文）',
    '- dataRoot：' + ROOT(),
    '- 工具目录：' + TOOL_DIR + '　·　所有命令带 --data ' + ROOT(),
    '- AGENT 技能：glimmer-agent-ingest-batch；工序以每条任务的 ingestMode 与 taskText 为准，旧技能的「逐张做完双路再下一张」不适用于 quick',
    '- 读某一单的完整任务单（含配方正文）：`node "' + toolPath('_录题任务.mjs') + '" 看 <taskId> --json`，取 `taskText` 字段',
    '',
    '## 1·5 本批判卷口径',
    '- 本批配方：' + recipeLine,
    '- **收录口径只有一条**（auto）：你独立解出答案 → 与孩子作答比对 → **判错即收**。',
    '  红笔只是旁证（原样进 `teacherAnswer`，不作定案标准）；卷面没红笔也一样判。',
    '- **0 卡只表示本页没有已收录错题**。只有 judgedRight===totalQuestions 且没有真实跳过项才可声明全对；未知项需保留 pageSummary/skipped，后续复判原图。',
    '  ⚠ 但**卷面有红笔而 `cards` 为空** ⇒ `skipped` 必须逐条交代红笔标的每道题为什么没收——不许静默吞掉批改信号。',
    '  （2026-11-17 真实事故：未批改的期中卷 6 页被全判 0 卡，孩子真正的错题一道没进。）',
    '',
    '## 2. 任务清单（逐张处理；一张失败不影响下一张）',
    '',
    '| # | taskId | 原图（本机绝对路径） | sha 前12 | 模式 | 任务记录 |',
    '|---|---|---|---|---|---|',
    ...tasks,
    '',
    '## 3. 作业指引',
    '- quick 先整页通读并立即报告逐题「初判对 / 初判错 / 无法判断」，只为初判错题补完整 cards；正确题不写详细解析、不逐题新开会话',
    '- quick（快录）：逐题初判、转录、脱敏搜题、校验、代确认、入库后立即报告卡号和「未深入双路复核」，再处理下一张；双路/异议留给持久复核队列',
    '- quick 脱敏搜题每题至多一次；超时/未命中如实记录，再独立判卷；详细检索与复杂异议延后，未能确认的卡不能进正式池',
    '- immediate（立即复核）：按原完整八步执行；老任务无 ingestMode 字段也按 immediate，不改历史任务单',
    '- 本批先完成所有 quick 任务的初判入库并回报，再执行 immediate；不把未判定或跳过的题说成已确认全对',
    '- 每张的完整契约=对应任务记录里的 `taskText`（任务单第六节=八步工序全文，配方正文在「二、任务指令」）',
    '- 已知坑：双路独立 / 改题干同步 blindFingerprint / 顶层工具只认 CTB_DATA / 红字只作参考 / 不许手改 JSON',
    '',
    '## 4. 进度留痕（逐张追加，勿删）',
    ...recs.map((r, i) => '- [ ] #' + (i + 1) + ' ' + r.taskId + ' →'),
    ''].join('\n');
  const outArg = val('out', '');
  const target = outArg ? path.resolve(outArg) : path.join(TASK_DIR(), '工作单-' + wno + '.md');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  writeJsonAtomicText(target, out);
  if (JSON_OUT) { process.stdout.write(JSON.stringify({ ok: true, worksheet: target, tasks: recs.length, worksheetId: wno }) + '\n'); return 0; }
  console.log('已写工作单：' + target + '（' + recs.length + ' 条任务）');
  return 0;
}

/* 工作单是 Markdown 不是 JSON，但同样走"临时文件 + rename"的原子语义（与 writeTextAtomic 同族；
 * 本模块只有这一个文本写点，不引入 _安全写 的整包锁 —— 工作单是新建文件，不覆盖用户数据）。 */
function writeJsonAtomicText(file, text) {
  const tmp = file + '.tmp-' + crypto.randomBytes(3).toString('hex');
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

/* ---------- 入口 ---------- */
function main() {
  switch (cmd) {
    case '新': return cmdNew();
    case '列': return cmdList();
    case '看': return cmdShow();
    case '确认': return cmdConfirm();
    case '绑定校验': return cmdBind();
    case '工作单': return cmdWorksheet();
    case '':
    case '--help':
    case '-h':
      console.log([
        '拾光小册 · 录题任务记录',
        '',
        '用法：',
        '  node src\\tools\\_录题任务.mjs 新 --recipe <id> --recipe-ver <v> --fingerprint <h> --subject <学科> --in <任务单.md>',
        '                                [--image <库内相对路径>] [--image-sha <64hex>] [--contract-digest <h>] [--cards <包/卡@版本,…>]',
        '                                [--student <学生化名>] [--ingest-mode quick|immediate]（新任务默认 quick）',
        '  node src\\tools\\_录题任务.mjs 列 [--limit N] [--json]',
        '  node src\\tools\\_录题任务.mjs 看 <taskId> [--json]',
        '  node src\\tools\\_录题任务.mjs 确认 <taskId> [--by human|agent] [--note <一句话>]  # 第三层：缺省 human；agent=代理代确认（可审计）',
        '  node src\\tools\\_录题任务.mjs 绑定校验 <taskId> --in <cards.json> [--json]',
        '  node src\\tools\\_录题任务.mjs 工作单 <taskId>… [--student <学生>] [--subject <学科>] [--out <文件>]  # 合成批次工作单',
        '',
        '通用参数：--data <库根>（与 _配方.mjs 同口径；不传则读 CTB_DATA 环境变量）',
        '退出码：0 通过/成功 · 1 格式不通过 · 2 任务不存在或用法错 · 3 与任务不匹配',
        '记录落点：<库根>\\_录题\\<taskId>.json（用户数据，随库走）',
      ].join('\n'));
      return 0;
    default:
      console.error('未知命令：' + cmd + '　可用：新/列/看/确认/绑定校验/工作单');
      return 2;
  }
}

/* 只有被当脚本跑时才执行入口：本模块同时被 `_配方.mjs` import（导出 createTask/newTaskId）。 */
const __isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (__isMain) process.exit(main());
