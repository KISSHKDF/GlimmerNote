/* 拾光小册 · 录题入库（把校验通过的 cards.json 落成真错题卡）
 *
 * 为什么要有它（2026-11-04 实测）：
 *   录题页（`src\app\js\views\ingest.js`）三段式走完只能到「校验通过 + 人工确认」，
 *   页面自己写着「本页不落库」——**因为仓内没有任何东西能把 JSON 变成卡**。
 *   实测后果：2026-11-04 19:36 那次录题，任务记录 `t-20261104-193617-a063bc.json`
 *   的 `cards` 是**空数组**（校验用的 JSON 只在页面上过了一遍，从没存进记录），
 *   库里**零张新卡**。用户点完「确认本任务」什么也没发生。
 *
 *   历史真相：所有入库都是**仓外一次性脚本**做的（如 `work\kk-math-20261101\land.mjs`），
 *   而且那脚本连三道门禁都只是**打印命令让人手跑** ⇒ 落库瞬间 `blindStatus='未盲解'`、
 *   `answerMode/answerSlots` 缺失，是事后手工补的。本工具把这条链**收进仓内**。
 *
 * 它做什么（**只做这五件事**，其余一律不碰）：
 *   ① 校验入库前置条件（任务已确认 / 信封匹配 / 学生·学科落点存在 / 契约字段齐）
 *   ② 写卡目录四件套：`题干.html` / `错题记录.md` / `原卷截图.jpg` / `_裁图记录.json`
 *   ③ 往学科 `_索引.json` 的 `items[]` 追加条目（**answerMode/answerSlots 不在这里写** —— 红线）
 *   ④ **当场**跑四道门禁（作答契约 / 配图 / 原卷溯源 / 盲解清稿），不留"事后手跑"的欠账
 *   ⑤ 把 AI 回传的 cards 写回任务记录的 `cards[]`（让"确认"确认的是真东西，不是空盒子）
 *
 * 退出码（与 `docs\录题任务契约.md` §五同口径）：
 *   0 成功 · 1 入库前置不通过（格式/契约/门禁） · 2 用法错/任务不存在 · 3 与任务不匹配
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { libraryRoot, toolPath } from './_库根.mjs';
import { readJsonStrict, writeJsonAtomic, acquireLibLock, openTransaction, writeIndexGuarded } from './_安全写.mjs';
import { procPath } from './_过程目录.mjs';
import { parseArgs, COMMON_VALUE_FLAGS } from './_参数.mjs';
import { extractJsonText } from './_配方.mjs';
import { slotCount } from './_空位.mjs';
import { displaySize } from './_图尺寸.mjs';
import { resolveByPath } from './_原图寻址.mjs';
import { judgeOpenSubjective } from './_主观题.mjs';
import { isRealInkConflict, normInk } from './_红字冲突.mjs';
/* ★ 2026-11-12（审计 F03）：判据⑦「该画线却没画线」的语境判定**唯一真源是 `_划线.mjs`**
   （零副作用模块）。此前这里是**逐字抄的第二份**（3 个正则 + `mentionsUnderlineSense`），
   而测试只覆盖门禁侧 ⇒ 两处一旦分叉：要么把好题拒收（入库侧），要么放过废题（门禁侧），**且测试全绿**。
   ⚠ 不能改成 `import './_题干门禁.mjs'`：它是 CLI，顶层解析 `process.argv`，
   被本文件 import 时会拿**调用方的**命令行去解析并报「未知参数」退出（实测踩到）。 */
import { mentionsUnderlineSense, hasUnderlineMark, hasUnderlineMarkEntity } from './_划线.mjs';
import { flatComplexFractions, flatComplexFractionMsg } from './_分数.mjs';
/* ★ 2026-11-12（审计 F04）：`answerSource` 取值契约的**唯一真源**（原先 3 处代码 + 2 份配方 schema
   各写一份，且精确集/前缀集两种语义并存 ⇒ `_盲解复核` 自己写的带限定值会被本文件判非法）。 */
import { isInContract, isRetiredSource, isOfficialSource, lookupIssues, lookupGateRequired } from './_来源.mjs';
import { blindAnswerFingerprint, markAnswerChange } from './_盲解答案.mjs';
/* ★ 2026-11-13（批次 4 / 相似度判重）：录入时提示"库里可能已经有这道题了"（只提示，不拦）。 */
import { findSimilar } from './_相似度.mjs';
import { indexFiles } from './_题库发现.mjs';
import { spawnSyncWithTimeout, TIMEOUT } from './_子进程超时.mjs';

/* ───────────────── 参数 ───────────────── */
const { action: _cmd, opt, positional } = parseArgs(process.argv.slice(2), {
  valueFlags: [...COMMON_VALUE_FLAGS, 'task', 'file', 'in', 'student', 'grade', 'slots', 'note', 'date', 'reason'],   // 'in' = --file 的老别名（二次复审：严格模式下漏列会误杀）
  /* ★ 2026-11-05（PR #13 复审 ①）：写盘工具一律严格模式 —— 拼错的开关（如 --dryy）当场报错，绝不静默丢弃后真写盘。
     清单 = 本文件用到的布尔开关（机扫 opt.x / val('x') 后人工核对），新增开关必须同步加进来，否则会被拒。 */
  boolFlags: ['dry', 'json', 'help', 'h'],
});
const cmd = _cmd || '';
const val = (k, d = '') => { const v = opt[k]; return (v === undefined || v === true) ? d : v; };
const JSON_OUT = !!opt.json;
const DRY = !!opt.dry;

/* ───────────────── 库根 ─────────────────
 * `--data` 必须在任何 libraryRoot() 之前落 env（壳显式传库根，不靠环境变量继承）。 */
const explicitData = val('data', '');
if (explicitData) process.env.CTB_DATA = path.resolve(explicitData);
let _root = null;
const ROOT = () => (_root || (_root = libraryRoot()));

const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');

/* ★ 2026-11-23（审计 D-01/D-02 回归用）：**测试缝** —— 只在设了 CTB_TEST_PRELOCK_HOOK 时，
   在"锁外读完索引、即将取锁"这一刻同步跑一段脚本，模拟别的工具恰好此时写了索引。
   neg-ingest-lock-reread.cjs 靠它证明锁内会重读（不覆盖并发写、不撞卡号）。
   正常运行没有这个环境变量 ⇒ 空操作。 */
function testPrelockHook() {
  const h = String(process.env.CTB_TEST_PRELOCK_HOOK || '').trim();
  if (!h) return;
  execFileSync(process.execPath, [h], { stdio: 'inherit', env: process.env });
}
/** 文件是否存在且是普通文件（改卡动作找原图时用） */
const isFile = p => { try { return fs.statSync(p).isFile(); } catch { return false; } };
/** 红色批注与采用答案是否冲突（**唯一判据在 `_红字冲突.mjs`**，此处只做转发）
 *  ★ 2026-11-29（真实假阳性风暴，用户报障）：原判据是 `normAns(红字) !== normAns(答案)` 纯字面不等，
 *    而 `teacherAnswer` 的契约是「**红色批注的原文**」—— 红笔在卷面上本来就可以写
 *    「划了一道线」（没有答案主张）或「y<−2」（答案的一个片段）⇒ 字面不等 ⇒ 每张都挂假异议。
 *    实测真库 10 条待办里 10 条全是这类假阳性 ⇒ 工作台变成"10 条要人裁决的噪音"。
 *    修法：真冲突只有一个形态 —— **红字提出了一个与采用答案不同的答案主张**。 */
const teacherConflictOf = c => isRealInkConflict(c);

/* ★ 2026-11-07（红字归属，用户裁定）：**卷面上的红字不一定是老师批的** ——
 * 可能是孩子自己订正的、家长订改的、同学互批的。红字**单独不能当权威答案**。
 * 修前：契约把"红字"与"老师的"焊成一个概念（schema 写"老师用红笔写出的正确答案"、
 *   卡面落盘写死 "> 老师红笔："），全库**没有任何字段记录红字是谁写的** ——
 *   归属在入库那一刻就被丢弃，机器再无据可查。
 * 修后（第二次收紧）：`inkAttribution` 必填（有红色批注时），作用是**如实记录红字是谁写的**
 *   （供人核对、供追责），**不参与答案权威性判定** ——
 *   即使确认是老师写的，红字也不作定案标准。`老师定案` 这个 answerSource 取值**已废除**。 */
const INK_ATTRIBUTIONS = ['老师', '孩子', '家长', '同学', '未确认'];
/** 有红色批注吗（teacherAnswer 非空） */
const hasRedInk = c => typeof c.teacherAnswer === 'string' && c.teacherAnswer.trim() !== '';
/** 归属「未确认」⇒ 连"红字是谁写的"都不可查 */
const inkUnclear = c => String((c && c.inkAttribution) || '').trim() === '未确认';

const dstr = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => dstr();
/** 只排除配方规定的精确哨兵，其余 skipped 都是需要回看的真实条目。 */
const hasPageUnknowns = skipped => !Array.isArray(skipped) || skipped.some(s => !s || s.what !== '全页' || s.reason !== '全部清晰可判，无跳过项');
function pageReviewNeeded(task, result) {
  if (!task || task.ingestMode !== 'quick') return false;
  const s = result && result.pageSummary;
  const fullRight = !!s && Number.isInteger(s.totalQuestions) && s.totalQuestions > 0 &&
    Number.isInteger(s.judgedRight) && s.judgedRight === s.totalQuestions;
  const hasCards = !!(result && Array.isArray(result.cards) && result.cards.length);
  return hasPageUnknowns(result && result.skipped) || (!hasCards && !fullRight);
}

function fail(msg, code = 1) {
  console.error('✖ ' + msg);
  return code;
}

/* ───────────────── 任务记录 ───────────────── */
function taskDir() { return path.join(ROOT(), '_录题'); }
function taskFile(id) { return path.join(taskDir(), id + '.json'); }

function loadTask(id) {
  if (!id || !/^t-[0-9]{8}-[0-9]{6}-[0-9a-f]{6}$/.test(id)) return { why: '任务号形状不对（应为 t-YYYYMMDD-HHmmss-6位hex）' };
  const f = taskFile(id);
  if (!fs.existsSync(f)) return { why: '任务不存在：' + id + '（任务记录被删？先跑 `_录题任务.mjs 列` 看有哪些任务）' };
  try {
    const j = readJsonStrict(f, { shape: x => x && x.taskId === id, what: '任务记录', label: id + '.json' });
    return { task: j };
  } catch (e) {
    return { why: '任务记录读不动：' + String(e && e.message || e) };
  }
}

/* ───────────────── 学生·学科落点 ─────────────────
 * 索引有两种形态（`生成状态.mjs:156-158` 是既有判据；形态②是旧库遗留，工具链仍要读得动）：
 *   ① 单学科：{student, grade, subject:'数学', items:[]}      文件在 <库根>\<小名>\<学科>\_索引.json
 *   ② 多学科：{student, grade, subjects:{ 数学:{items:[]} }}  文件在 <库根>\<小名>\_索引.json
 * 落点查找：先按「学生+学科」精确找索引文件，再决定卡目录挂在哪。 */
/* 2026-11-12（审计 F05）：本函数已收敛到 `_题库发现.mjs`（零副作用共享模块）。
   原先 8 个工具各抄一份，实测 3 种实现（本文件那份与 SB 口径不同）⇒ 改一处漏一处且各自测试全绿。 */

function readIdx(p) {
  return readJsonStrict(p, {
    shape: j => Array.isArray(j.items) || (!!j.subjects && typeof j.subjects === 'object' && !Array.isArray(j.subjects)),
    what: 'items 数组或 subjects 对象', label: path.basename(p),
  });
}

/** 全库卡片的题干文本（供"疑似重复"提示用）：[{kid, subject, id, text}]
 *  ⚠ 只读**索引**（不读卡片文件）—— 几百张卡也就是几百 KB 的 JSON，入库前跑一遍是毫秒级。
 *  ⚠ 只用于相似度**提示**；"同一道题"的硬判据仍是归一化题干的 sha256（见 `_分流器.mjs`）。 */
function allCardTexts() {
  const out = [];
  for (const f of indexFiles(ROOT())) {
    let j; try { j = readIdx(f); } catch { continue; }
    const rows = (j.subjects && typeof j.subjects === 'object' && !Array.isArray(j.subjects))
      ? Object.entries(j.subjects).flatMap(([sn, v]) => ((v && v.items) || []).map(it => [sn, it]))
      : ((j.items || []).map(it => [String(j.subject || ''), it]));
    for (const [sub, it] of rows) {
      if (!it || !it.id) continue;
      const t = String(it.question || '');
      if (t) out.push({ kid: String(j.student || ''), subject: sub, id: String(it.id), text: t });
    }
  }
  return out;
}

/** 找「学生+学科」的落点：返回 {idxFile, idx, subject, dirAbs, itemsOwner} */
function findTarget(student, subject) {
  const root = ROOT();
  const files = indexFiles(root);
  const multi = [];
  const single = [];
  for (const f of files) {
    let j;
    try { j = readIdx(f); } catch { continue; }
    if (String(j.student || '') !== student) continue;
    if (j.subjects && typeof j.subjects === 'object' && !Array.isArray(j.subjects)) multi.push({ f, j });
    else if (String(j.subject || '') === subject) single.push({ f, j });
  }
  if (single.length === 1) {
    const { f, j } = single[0];
    return { idxFile: f, idx: j, subject, dirAbs: path.dirname(f), owner: 'single' };
  }
  if (single.length > 1) return { why: '学生 ' + student + ' 的「' + subject + '」有多个索引文件（' + single.map(x => path.basename(path.dirname(x.f))).join('、') + '）——请先合并成一个' };
  if (multi.length === 1) {
    const { f, j } = multi[0];
    let v = j.subjects[subject];
    /* ★ 2026-11-16（真机复现 P0）：**新学生的学科节必须在这里长出来**。
       事故：`_建学生.mjs` 建出的索引是 `subjects: {}`（它自陈"录哪门课的题，那门课就自动出现"），
       但全仓**没有任何代码**创建这个节点 —— 于是任何一个新用户建完学生、录第一张卡，
       入库器都在这里返回"索引里没有学科「数学」这一节（现有：）"⇒ exit 2、零写盘。
       这条路径**不可能被老用户碰到**（老库的学科节是历史一次性脚本建的），
       测试也没覆盖（neg-ingest-land 的夹具是手写的学科级索引）⇒ 缺陷活到今天。
       修法：学科节点与学科目录**按需创建**（与 `_建学生.mjs` 的承诺、与 N4"学科目录⇔subjects 键一一对应"一致）。
       写盘仍在下面的锁+事务里：目录由 `tx.mkdir` 登记，索引由 `tx.writeJson` 原子写，
       中途失败会连新目录一起回滚（不会留下"有册无卡"的空壳键）。 */
    if (!v) v = j.subjects[subject] = { items: [] };
    return { idxFile: f, idx: j, subject, dirAbs: path.join(path.dirname(f), subject), owner: 'multi', subjNode: v };
  }
  if (multi.length > 1) return { why: '学生 ' + student + ' 有多个索引文件（' + multi.map(x => path.basename(x.f)).join('、') + '）——请先合并成一个' };
  const names = [];
  for (const f of files) { try { const j = readIdx(f); if (j.student) names.push(j.student); } catch { } }
  return { why: '库里没有学生「' + student + '」的索引（现有学生：' + [...new Set(names)].join('、') + '）——先用「新建学生」建好，或用 --student 指定正确的化名' };
}

/** 该学科下一张卡的编号：M0142…（前缀按学科首字母，与既有库一致） */
const PREFIX_OF = { 数学: 'M', 语文: 'Y', 英语: 'E', 物理: 'P', 化学: 'C', 生物: 'B', 历史: 'H', 地理: 'G', 政治: 'Z' };
function nextId(subject, items) {
  const p = PREFIX_OF[subject] || 'M';
  let max = 0;
  for (const it of items) {
    const m = new RegExp('^' + p + '(\\d+)$').exec(String(it.id || ''));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return p + String(max + 1).padStart(4, '0');
}

/** 卡目录名：<编号>-<标题>（标题里的路径非法字符换成 '-'，长度截断） */
function dirNameOf(id, title) {
  const safe = String(title || '').replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 24);
  return safe ? id + '-' + safe : id;
}

/* ───────────────── 原图 ───────────────── */
/** 任务记录里的原图在库内的绝对路径（rel 是库内相对路径） */
function imageAbs(task) {
  const rel = task && task.image && task.image.rel;
  if (!rel) return null;
  const abs = path.resolve(ROOT(), rel);
  const rootAbs = path.resolve(ROOT());
  if (!abs.startsWith(rootAbs + path.sep) && abs !== rootAbs) return null;   // 越出库根 ⇒ 不认
  try {
    const relReal = path.relative(fs.realpathSync.native(rootAbs), fs.realpathSync.native(abs));
    if (relReal === '..' || relReal.startsWith('..' + path.sep) || path.isAbsolute(relReal)) return null;
    return fs.statSync(abs).isFile() ? abs : null;
  } catch { return null; }
}

/* ───────────────── 题干 HTML ─────────────────
 * 题干.html 必须是 `<div class="stem">…</div>`（既有卡的形态，见 `生成状态.mjs:173` 与
 * `_作答门禁.mjs` 的 stem 解析）。AI 给的是纯文本 `questionText`，这里做**最小**包装：
 * 段落按换行切，空位用 `<span class="blank">` 标出（横线题需要它才能算空位数）。
 *
 * ★ 2026-11-07（E0017 事故）：**转义层套了两次**。
 *   AI 回传的 `questionText` 里已含真标签（`<u>a</u>` 表示"画线部分"），
 *   这里再 `escapeHtml()` 转一遍 ⇒ 落盘成 `&lt;u&gt;a&lt;/u&gt;` ⇒
 *   浏览器解码后**印出字面的 "<u>a</u>" 垃圾文本**（E0017 全库唯一一张，实体 8 处）。
 *   证据：同一张卡的**索引 `question` 字段里是真标签**、题干.html 里是实体化标签
 *   —— 同一处标记两种编码 ⇒ 不是录入笔误，是转义层被套了两次。
 *
 *   修法（**白名单式**，不是"全转义"也不是"全放行"）：
 *   ① 只放行**受控的内联标记**（画线 `<u>`、着重号 `<span class="rd">`、
 *      上下标、分数、公式），其余一律转义；
 *   ② **实体化标签残留**（`&lt;u&gt;` 这种）⇒ 判定为"上游已经转义过一次了"，
 *      直接**报错拒收**，绝不静默落盘（静默落盘 = 印出来才发现，是本次事故的形态）。
 *   ③ 契约要求 `questionText` 是**纯文本**；要标画线就按 ① 的白名单写标签，
 *      不要自己先转义一遍（契约见 recipes 目录下的 ingest-single / ingest-page 提示词）。
 */
function buildStemHtml(text, hasBlank) {
  const raw = String(text || '');
  checkEntityTags(raw);
  /* ★ 2026-11-08（用户报障「单词画线的字母…没有体现出哪个字母画线了」）：
     提到"画线"却一个 `<u>` 都没有 ⇒ 当场拒收（与实体化标签同一处、同一风格）。
     这类题不标画线就没法作答，落盘等于造一道印不出来的废题。 */
  checkUnderlineMarked(raw);
  /* ★ 2026-11-22（用户定案「原题是上下结构的分数，转换出来也一定是上下结构」）：
     复合分式被压扁成 `(...)/(...)` ⇒ 当场拒收（与画线同风格）。
     简单比值（k/x、1/3）不在这里拦——原卷可能是行文式，门禁⑨出清单人工核对。 */
  checkFractionsStacked(raw);
  const paras = raw.split(/\n+/).map(s => s.trim()).filter(Boolean);
  const body = paras.length ? paras.map(p => '<p class="stem-lead">' + escapeHtmlAllowMarkup(p) + '</p>').join('\n  ')
    : '<p class="stem-lead">（题干为空）</p>';
  const inner = hasBlank ? body.replace(/_{3,}|＿{2,}/g, '<span class="blank" style="min-width:7em"></span>') : body;
  return '<div class="stem">\n  ' + inner + '\n</div>\n';
}
/** 题干里**允许**原样保留的内联标记（受控白名单）。
 *  这些是题型语义的一部分（画线/着重号/上下标/公式），丢了题就做不了；
 *  不在白名单里的一切（含 <script>）照旧转义。 */
function escapeHtmlAllowMarkup(s) {
  /* 逐段切分：标签与文本交替。标签过白名单才原样留，其余（含属性里带 < 的）一律转义。
     ⚠ 用**占位符**实现（摘出→转义→放回）："先转义、再按名字还原"会把 <script> 一起还原出来。 */
  const INLINE_TAGS_OK = new Set(['u', 'b', 'i', 'strong', 'em', 's', 'sub', 'sup', 'span', 'fr', 'nu', 'de']);
  const INLINE_CLASSES_OK = new Set(['rd', 'rd-above', 'fr', 'nu', 'de']);
  const slots = [];
  const masked = String(s).replace(/<[^<>]*>/g, m => {
    const inner = m.replace(/^</, '').replace(/>$/, '').replace(/^\//, '');
    const name = ((inner.match(/^([a-zA-Z][a-zA-Z0-9]*)/) || ['', ''])[1] || '').toLowerCase();
    if (!INLINE_TAGS_OK.has(name)) return m;
    const cls = (inner.match(/class\s*=\s*"([^"]*)"/i) || ['', ''])[1];
    if (cls && !cls.split(/\s+/).filter(Boolean).every(c => INLINE_CLASSES_OK.has(c))) return m;
    /* 除 class 外不许有别的属性（on* / style / src 一律拒）——属性串 = 去掉标签名与 class 后的残渣 */
    const attrs = inner.replace(/^[a-zA-Z][a-zA-Z0-9]*/, '').replace(/class\s*=\s*"[^"]*"/gi, '').trim();
    if (attrs) return m;
    slots.push(m);
    return '\u0000' + (slots.length - 1) + '\u0000';
  });
  let out = escapeHtml(masked);
  out = out.replace(/\u0000(\d+)\u0000/g, (m, i) => slots[Number(i)] || '');
  return out;
}
function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
/** 实体化标签 ⇒ 拒收（E0017 事故的判据，独立成函数以便入库前置检查直接调用）。
 *  判据只认「**实体化的标签**」：`&lt;u&gt;` / 闭合的 u / `&lt;span …&gt;`。
 *  数学不等号 `&lt;` / `&gt;`（后面跟数字/中文/空格）**不**算 —— 全库 52 处都是合法不等号。
 *  ⚠ 注释里**不可**直接写闭合标签的实体（其中的斜杠会提前结束本注释）。 */
export function assertNoEntityTags(text) {
  const s = String(text || '');
  /* 判据只认「**实体化的标签**」：`&lt;u&gt;` / `&lt;/u&gt;` / `&lt;span …&gt;`。
     数学不等号 `&lt;` / `&gt;`（后面跟数字/中文/空格）**不**算 —— 全库 52 处都是合法不等号。
     ⚠ **双重转义**（`&amp;lt;u&amp;gt;`）也要拦：那是"转义了两次"，落盘后浏览器解码一层仍是实体、
       再解码一层才是标签 ⇒ 印出来还是垃圾。 */
  const hit = s.match(/&(?:amp;)*lt;\/?[a-zA-Z][a-zA-Z0-9]*(\s[^&]*?)?\/?&(?:amp;)*gt;/g) || [];
  if (!hit.length) return null;
  const kinds = [...new Set(hit.map(x => x.replace(/&(?:amp;)*lt;\/?/, '').replace(/&(?:amp;)*gt;/, '').trim()))].slice(0, 6);
  return '题干里出现**实体化的标签**（' + kinds.join(' / ') + '）——这是转义层被套了两次：' +
    '浏览器解码后会把 "<u>a</u>" 当**字面文本**印在题面上（E0017 事故）。' +
    '`questionText` 请写**纯文本 + 受控标记**：画线部分用真标签 <u>字</u>（不要自己先转义成 &lt;u&gt;），' +
    '数学符号 < 与 > 直接写。';
}
/** 实体化标签 ⇒ **抛错拒收**（入库前置检查与 buildStemHtml 都走它）。
 *  返回 null 表示通过；返回字符串表示有问题（给前置检查用，不抛）。 */
export function checkEntityTags(text) {
  const msg = assertNoEntityTags(text);
  if (msg) throw new Error(msg);
  return null;
}
/** 判据⑦真正要抓的语境：**画线/划线的对象是字母、单词或短语**（英文题的"画线部分"）。
 *  物理作图题的「用笔画线代替导线」不是这一类 —— 那里要画的是一根导线，不是给字母加下划线。
 *
 *  ★ 2026-11-10 新增（Lead 实测卷二第16题踩到）：原判据是裸 `/画线|划线/`，
 *    把物理作图题的固定说法「请用**画线**代替导线」「用**笔画线**代替绳」一起命中 ⇒
 *    那 3 张**好卡**被入库器当场拒收（`buildStemHtml` 也抛错）。
 *    收窄口径与 `_题干门禁.mjs` 判据⑦**同一条规则**（那边扫描存量、这边入库当场拦）：
 *    只有「画线/划线」紧跟「部分|单词|字母|短语|词组|音标|读音」才算 underline 语境；
 *    「用笔画线代替导线/绳/线」这种作图指令**不算**。
 *    ⚠ 2026-11-12（审计 F03）：判据已**收敛到单一真源** `_划线.mjs`（本文件改为导入 + re-export），
 *      "两处同步改"这条纪律不再靠人记 —— 分叉时是**同一函数引用**，不可能漂。 */
/* 对外契约保持不变（re-export）；不要再在这里抄第二份正则。 */
export { UNDERLINE_WORD, UNDERLINE_OBJECT, DRAW_WIRE_PHRASE, mentionsUnderlineSense, hasUnderlineMark, hasUnderlineMarkEntity } from './_划线.mjs';
/* ★ 2026-11-22（用户定案「原题是上下结构，转换出来也一定是上下结构」）：
   复合分式被压扁成 `(...)/(...)` ⇒ 拒收。判据单一真源在 `_分数.mjs`（与 _划线.mjs 同纪律）：
   本文件与 _题干门禁.mjs 判据⑨是同一函数引用，不可能漂。
   ⚠ import 必须放在**文件顶部 import 区**（不能挨着 assertFractionsStacked 的定义）——
     neg-stem-readability.cjs 会从本文件抽 `buildStemHtml…` 源码段进临时模块，
     段内出现 `from './_分数.mjs'` 会在 %TEMP% 下解析失败（实测：quick 4 用例未申报）。 */

/** **复合分式压扁成斜杠** ⇒ 拒收（2026-11-22，用户定案）。
 *  判据：题干文本里出现 `(多项式)/(多项式)` 形态（两侧含数理字符、不含中文）。
 *  为什么是拒收而不是警告：这类分式在卷面上是**上下结构**（分子在上、分母在下），
 *  压扁后读者看到的不是卷面的写法——与"画线不标"同级：信息被转录层擅自改写了。
 *  已竖排的 `<span class="fr">` 与 svg 内部不算（挖掉后再判）。 */
export function assertFractionsStacked(text) {
  const hits = flatComplexFractions(String(text || ''));
  if (!hits.length) return null;
  return flatComplexFractionMsg(hits);
}
/** 复合分式压扁 ⇒ **抛错拒收**（入库前置检查与 buildStemHtml 都走它）。
 *  返回 null 表示通过；返回字符串表示有问题（给前置检查用，不抛）。 */
export function checkFractionsStacked(text) {
  const msg = assertFractionsStacked(text);
  if (msg) throw new Error(msg);
  return null;
}

/** **该画线却没画线标记** ⇒ 拒收（2026-11-08，用户报障「单词画线的字母，你在印刷版中
 *  没有体现出哪个字母画线了，这样的错误还不少」）。
 *  判据：`questionText` 里出现「画线 / 划线」，却**一个 `<u>` 都没有**。
 *  为什么是拒收而不是警告：这类题（判断读音异同 / 按画线部分归类 / 对画线部分提问 /
 *  替换或翻译画线部分）**不标出画线就没法作答** —— 落盘等于造一道印不出来的废题。
 *  ⚠ 判据与 `_题干门禁.mjs` 判据⑦同口径（那边是扫描存量、这里是入库当场拦），
 *    两处**同一条规则**，改一处要同时改另一处。
 *  ⚠ 只认**真标签** `<u>`：实体化形态（`&lt;u&gt;`）属"实体化标签"那条（assertNoEntityTags），
 *    不在这里重复计（否则同一处问题报两条，修法还不同）。`<u>` 出现在**任意位置**即算已标
 *    （不必与"画线"二字同段）——宁可漏判也不误报。 */
export function assertUnderlineMarked(text) {
  const s = String(text || '');
  if (!mentionsUnderlineSense(s)) return null;      // ← 单一真源（_划线.mjs）
  if (hasUnderlineMark(s)) return null;             // ← 同上（`<u>` / `<u class="…">`）
  /* 实体化 / 双重转义形态（`&lt;u&gt;` / `&amp;lt;u&amp;gt;`）算"已标"——它归 assertNoEntityTags 管 */
  if (hasUnderlineMarkEntity(s)) return null;
  return '题干提到**画线**（"画线 / 划线"）却一个 `<u>` 标记都没有——读者看不出哪个字母/哪个短语被画了线，' +
    '这类题（判断读音异同 / 按画线部分归类 / 对画线部分提问 / 替换或翻译画线部分）**不标画线就没法作答**。' +
    '请把被画线的字母或短语**原样**用 `<u>` 括起来：' +
    '`classm<u>a</u>te`、`6. y<u>e</u>s  h<u>e</u>lp`、`The woman is <u>80 years old</u>.`' +
    '（画线的就是哪个字母/哪个短语，不要整词一起括）。';
}
/** 该画线却没画线标记 ⇒ **抛错拒收**（入库前置检查与 buildStemHtml 都走它）。
 *  返回 null 表示通过；返回字符串表示有问题（给前置检查用，不抛）。 */
export function checkUnderlineMarked(text) {
  const msg = assertUnderlineMarked(text);
  if (msg) throw new Error(msg);
  return null;
}

/* ───────────────── 错题记录.md ───────────────── */
function buildRecord(id, c, meta) {
  const L = [];
  L.push('# ' + id + ' · ' + c.title + '（' + c.causeCode + '）');
  L.push('');
  L.push('**来源**：' + (c.source || '（未填）') + ' ｜ **难度**：' + (c.difficulty || '中') + ' ｜ **错因**：' + c.causeCode + ' ' + (c.causeNote || ''));
  L.push('');
  L.push('## 原题');
  L.push('');
  L.push(String(c.questionText || '').replace(/\n/g, '　'));
  L.push('');
  L.push('## 孩子的错解（黑笔，原样保留在原卷截图.jpg）');
  L.push('');
  L.push(String(c.studentAnswer || '').replace(/\n/g, '　'));
  L.push('');
  L.push('## 错在哪一步');
  L.push('');
  L.push(String(c.causeNote || '（未填）'));
  L.push('');
  L.push('## 正确答案');
  L.push('');
  L.push('**' + String(c.answer || '（未能确认）') + '**');
  L.push('');
  if (c.answerSourceNote) {
    L.push('> 答案来源：' + c.answerSource + ' —— ' + c.answerSourceNote);
    L.push('');
  }
  /* ★ 2026-11-05（PR #13 复审 ③）：红色批注内容随卡落盘（修前只在入库那一刻比对，之后就丢了）。
     ★ 2026-11-07（红字归属·第二次收紧）：**红字只作普通参考，不能作定案标准** ——
     卡面不再断言"老师红笔"，改成中性表述「红字（谁写的）」，并**明写"仅作参考"**。
     修前这行写死 "> 老师红笔：" = 机器替AI背书"这是老师批的、这就是正确答案"。 */
  if (typeof c.teacherAnswer === 'string') {
    const ink = String(c.inkAttribution || '').trim();
    const inkTxt = ink === '老师' ? '红字（老师写的）' : ink === '未确认' ? '红字（**归属未确认**）' : ink ? ('红字（' + ink + '写的）') : '红字';
    L.push('> ' + inkTxt + '：' + (c.teacherAnswer ? c.teacherAnswer : '（没有红色批注）') +
      '　※ **仅作参考，不作定案标准**（卷面红字绝大部分不是老师批的）' +
      (meta.teacherConflict ? ' ⚠ 与采用答案不一致，组卷前须裁决（`_标记复习.mjs 异议裁决`）' : ''));
    L.push('');
  }
  if (c.notes) {
    L.push('## 转录注');
    L.push('');
    L.push(c.notes);
    L.push('');
  }
  /* ★ 2026-11-27：卡面也承载**人工增补段**（记忆口诀 / 举一反三）——
     实测 657 张卡里 449 张有口诀、490 张有举一反三（人手写进卡面文件的，索引里没有字段）。
     ⇒ 它们**必须能被工具重新写回去**，否则一次改卡就把这些内容抹了（本次实测真发生了）。
     卡里给了这两个字段就写进卡面；没给时**保留旧卡面里的**（见 extraSectionsOf）。 */
  if (c.mnemonic) {
    L.push('## 给孩子的记忆口诀');
    L.push('');
    L.push(String(c.mnemonic));
    L.push('');
  }
  if (c.variantsNote) {
    L.push('## 举一反三（变式题，组卷时抽取）');
    L.push('');
    L.push(String(c.variantsNote));
    L.push('');
  }
  L.push('> 判定来源：录题入库（配方 ' + (meta.recipe || '?') + ' v' + (meta.recipeVer || '?') + ' · 指纹 ' + (meta.fingerprint || '?') + '）');
  L.push('> 原图：' + (meta.imageRel || '（未指定）') + '（sha256 ' + ((meta.imageSha || '').slice(0, 12) || '—') + '…）');
  L.push('> 任务号：' + (meta.taskId || '—') + ' ｜ 入库日期：' + (meta.date || today()));
  L.push('');
  return L.join('\n');
}

/* ★ 2026-11-27：切出卡面里**工具不生成**的"人工增补段落"（改卡时要保留）。
 *
 * 背景：本仓的卡面有**两套形态** ——
 *   · 工具生成形态：`buildRecord()` 产出的段落（原题 / 孩子的错解 / 错在哪一步 / 正确答案 / 转录注 / 判定来源…）；
 *   · **人工增补形态**：另有「## 给孩子的记忆口诀」「## 举一反三（变式题…）」等段落。
 *     实测：657 张卡里 **449 张有口诀、490 张有举一反三** —— 那是**人手写进卡面文件**的，
 *     **索引里没有对应字段** ⇒ 工具既不生成、也不认识 ⇒ 改卡整份重写就会静默抹掉它们。
 *
 * 本函数：从旧卡面里挑出**工具不管的**那几段，原样返回（供改卡接回去）。
 *   · **保留**「记忆口诀 / 举一反三 / 变式题」这类人工增补段（工具不管 ⇒ 得留着）；
 *   · **不保留**工具自己管的那些（原题 / 孩子的错解 / 错在哪一步 / 正确答案 / 正确完整过程 / 转录注）
 *     —— 那些必须按本次改卡的字段**重写**，否则改卡就等于"改不动"；
 *   · 顺序按出现先后保留。
 */
const TOOL_OWNED_SECTIONS = [
  '原题', '孩子的错解', '孩子的解答', '错在哪一步', '正确答案', '正确完整过程', '转录注',
];
const EXTRA_SECTIONS = [
  '给孩子的记忆口诀', '记忆口诀', '举一反三', '变式题',
];
function extraSectionsOf(recordPath) {
  let txt = '';
  try { txt = fs.readFileSync(recordPath, 'utf8'); } catch { return []; }
  /* 按二级标题切段 */
  const parts = txt.split(/\n(?=## )/);
  const out = [];
  for (const seg of parts) {
    const m = /^##\s+(.+?)\s*$/.exec(seg.split('\n')[0] || '');
    if (!m) continue;
    const title = m[1].trim();
    /* 工具自己管的段落 ⇒ 不保留（按本次改卡重写） */
    if (TOOL_OWNED_SECTIONS.some(t2 => title.startsWith(t2))) continue;
    /* 人工增补段落（口诀/举一反三…）⇒ 保留 */
    if (!EXTRA_SECTIONS.some(t2 => title.startsWith(t2))) continue;
    const seg2 = seg.trim();
    if (seg2) out.push(seg2);
  }
  return out;
}

/* 从既有 `错题记录.md` 里读回"判定来源"那一行（配方 id / 版本 / 指纹）。
 * ★ 2026-11-18（独立判卷口径）：改卡路径原先把配方**写死成 `ingest-page`** ——
 *   在只有两个配方的年代就已经会把 `ingest-single` 卡的来源记错，加进第三个整页配方后
 *   错标面更大（独立判卷卡被标成红笔口径卡，"这批卡按哪版契约收的"直接失真）。
 *   改法：**沿用卡上原有的来源行**，读不到才留空（不猜、不顶替）。
 *   为什么不从索引读：索引里没有配方字段，卡面才是唯一真源（见 `docs\录题任务契约.md`）。 */
function recipeOfRecord(absDir) {
  const p = path.join(absDir, '错题记录.md');
  let txt = '';
  try { txt = fs.readFileSync(p, 'utf8'); } catch { return { recipe: '', recipeVer: '', fingerprint: '' }; }
  const m = /^> 判定来源：[^（]*（配方 (.+?) v(.+?) · 指纹 (.+?)）/m.exec(txt);
  if (!m) return { recipe: '', recipeVer: '', fingerprint: '' };
  return { recipe: m[1], recipeVer: m[2], fingerprint: m[3] };
}

/* ───────────────── 裁图 ─────────────────
 * 裁图用 **Windows 自带的 System.Drawing**（PowerShell 一行脚本，零外部依赖）。
 * 坐标一律**归一化 0~1**（`docs\区域契约.md` §三：坐标只以归一化落库），
 * 由原图的**显示尺寸**换算成像素（JPEG 的 EXIF 方向已由 `_图尺寸.mjs::displaySize` 处理）。
 *
 * ⚠ 脚本落**临时文件**再执行，不用 `-Command` 内联拼字符串 ——
 *   内联拼接时路径里的引号/反斜杠要手工转义，是"看起来对、偶发失败"的那类坑。
 *   临时脚本按 §四 ④ 临时件处理：finally 里删。 */
const CROP_PS = [
  'param([string]$Src,[string]$Out,[double]$X,[double]$Y,[double]$W,[double]$H,[int]$MaxW)',
  'Add-Type -AssemblyName System.Drawing',
  '$img=[System.Drawing.Image]::FromFile($Src)',
  '$sw=$img.Width; $sh=$img.Height',
  '$rx=[int]([math]::Round($X*$sw)); $ry=[int]([math]::Round($Y*$sh))',
  '$rw=[int]([math]::Round($W*$sw)); $rh=[int]([math]::Round($H*$sh))',
  'if($rx -lt 0){$rx=0}; if($ry -lt 0){$ry=0}',
  'if($rx+$rw -gt $sw){$rw=$sw-$rx}; if($ry+$rh -gt $sh){$rh=$sh-$ry}',
  'if($rw -lt 1){$rw=1}; if($rh -lt 1){$rh=1}',
  '$ow=$rw; $oh=$rh',
  'if($MaxW -gt 0 -and $ow -gt $MaxW){ $k=$MaxW/$ow; $ow=$MaxW; $oh=[int]([math]::Round($oh*$k)) }',
  'if($ow -lt 1){$ow=1}; if($oh -lt 1){$oh=1}',
  '$bmp=New-Object System.Drawing.Bitmap($ow,$oh)',
  '$g=[System.Drawing.Graphics]::FromImage($bmp)',
  '$g.InterpolationMode=[System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic',
  '$g.DrawImage($img,(New-Object System.Drawing.Rectangle(0,0,$ow,$oh)),(New-Object System.Drawing.Rectangle($rx,$ry,$rw,$rh)),[System.Drawing.GraphicsUnit]::Pixel)',
  '$g.Dispose()',
  '$bmp.Save($Out,[System.Drawing.Imaging.ImageFormat]::Jpeg)',
  '$bmp.Dispose(); $img.Dispose()',
].join("\r\n");

function cropWithDotnet(src, out, nx, ny, nw, nh, maxW) {
  const tmp = path.join(os.tmpdir(), 'gn-crop-' + process.pid + '-' + Date.now() + '.ps1');
  try {
    /* ⚠ PS 5.1 读无 BOM 的 UTF-8 会按 GBK 解码 ⇒ 脚本必须带 BOM（AGENTS.md 红线7）。 */
    fs.writeFileSync(tmp, '﻿' + CROP_PS, 'utf8');
    execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tmp,
      '-Src', src, '-Out', out,
      '-X', String(nx), '-Y', String(ny), '-W', String(nw), '-H', String(nh),
      '-MaxW', String(maxW)], { stdio: 'pipe' });
  } finally {
    try { fs.unlinkSync(tmp); } catch { }
  }
}

/**
 * 裁图**空白检测**（2026-11-05 实测踩到的坑，加这道闸的直接原因）：
 *
 *   实测：AI 给第1题的 bbox 偏上了 0.05（框到「评价检测」标签而不是题干），
 *   入库器**照单全收**裁出 1400×70 的图（5967 字节，几乎全是白），
 *   门禁全绿、卡照样进库 —— 直到人点开「原卷截图」才发现框里没有题。
 *
 *   为什么现有门禁抓不到：作答契约查的是**题干文本**（在题干.html 里，没错），
 *   配图门禁查的是**有没有配图**（hasFigure=false 就放行），
 *   原卷溯源查的是**裁图记录有没有写**（写了就算过）——
 *   没有任何一道门禁看**裁出来的图里到底有没有东西**。
 *
 *   判据：裁图里「非白像素」占比。题目那一块必有印刷体（黑字）+ 可能的红笔，
 *   而框错时框到的往往是标签页眉或页边留白。
 *
 *   ⚠ 阈值是**实测标定**的，不是拍的（2026-11-05 在真库上量了 40 张已有卡的裁图）：
 *     · 框错的那张（偏上 0.05，框到「评价检测」标签）：**2.59%**
 *     · 正常的题目块：库里 40 张样本最低 **14.07%**、中位 23.54%
 *   取 **5%**：比框错的低 1.9 倍、比真实最低的高 2.8 倍 —— 两边都有余量。
 *   取 0.8%（最初拍的值）会**抓不到**框错的那张（2.59% > 0.8%）—— 已按实测改正。
 *
 *   ⚠ 只**报警并跳过这张卡的裁图**，不阻断整批入库：
 *   框错了可以重裁，卡的内容本身可能是对的。
 */
function cropInkRatio(file) {
  /* 用 .NET 读像素（Node 无内置图像解码，装依赖又违反本仓"零依赖"纪律）。
     取样策略：缩到最多 400×400 再数 —— 题目块里的笔画足够密，
     缩到这个尺寸后非白像素占比不会变（都是"有字"的地方变黑）。 */
  const ps = [
    'param([string]$F)',
    'Add-Type -AssemblyName System.Drawing',
    '$img=[System.Drawing.Image]::FromFile($F)',
    '$w=$img.Width; $h=$img.Height',
    '$max=400',
    'if($w -gt $max -or $h -gt $max){ $k=[math]::Min($max/$w,$max/$h); $w=[int]($w*$k); $h=[int]($h*$k) }',
    'if($w -lt 1){$w=1}; if($h -lt 1){$h=1}',
    '$bmp=New-Object System.Drawing.Bitmap($w,$h)',
    '$g=[System.Drawing.Graphics]::FromImage($bmp)',
    '$g.DrawImage($img,0,0,$w,$h)',
    '$g.Dispose()',
    '$ink=0; $total=$w*$h',
    'for($y=0;$y -lt $h;$y+=1){ for($x=0;$x -lt $w;$x+=1){ $c=$bmp.GetPixel($x,$y); if(($c.R+$c.G+$c.B) -lt 690){$ink++} } }',
    '$bmp.Dispose(); $img.Dispose()',
    'Write-Output ("{0:F6}" -f ($ink/$total))',
  ].join("\r\n");
  const tmp = path.join(os.tmpdir(), 'gn-ink-' + process.pid + '-' + Date.now() + '.ps1');
  try {
    fs.writeFileSync(tmp, '﻿' + ps, 'utf8');
    const out = execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tmp, '-F', file], { encoding: 'utf8', stdio: 'pipe' });
    const v = parseFloat(String(out || '').trim());
    return Number.isFinite(v) ? v : null;
  } catch {
    return null;   /* 读不动 ⇒ 不知道，不下结论（宁可不下结论也不误杀） */
  } finally {
    try { fs.unlinkSync(tmp); } catch { }
  }
}
const CROP_MIN_INK = 0.05;   /* 5% —— 实测标定：框错的 2.59%，真实卡最低 14.07% */
/* ★ 2026-11-26（M0077 报障引出的真缺陷）：**插图与题干的空白阈值不是一个口径**。
 *   上面那个 5% 是拿**题干文字块**标定的（满页文字 ⇒ 笔画密 ⇒ 14%+）。
 *   而**插图**（坐标系、曲线、几何图形）是稀疏线条画：非白像素天然很低 ——
 *   实测 M0077 那张 p/kPa 反比例图象只有 **4.63%**，**低于 5%** ⇒
 *   `cropFigure` 把它判成「几乎全是空白」⇒ **图根本没裁出来**（图与题分处两页时更致命）。
 *   ⇒ 插图另用一条阈值：稀疏线条图在 400×400 抽样下 ≥1.5% 就算有内容
 *     （真空白页的抽样值 <0.6%；实测框错的整页空白 2.59% 是**文字**框错的量级，
 *      插图框错时框到的通常是纯白纸面 ⇒ 更低）。
 *   ⚠ 两条阈值分开记，别用文字的量级去卡图 —— 这正是本次报障的成因。 */
const FIG_MIN_INK = 0.015;

/**
 * 裁「题图.jpg」：**只含插图**，不含孩子的作答与红笔。
 *
 * 为什么要有它（2026-11-05 实测踩到的坑）：
 *   配图门禁只认两个资产名：`题图.jpg`（纯图）/ `题干.jpg`（旧式整题自足截图）。
 *   原卷截图（含作答与红笔）**不算**图资产 —— 这是对的：契约明说
 *   「题图自带笔迹 ⇒ 重做卷等于泄答案」，所以图必须单独裁一份干净的。
 *   而契约原先只让 AI 给 `bbox`（整道题的位置），**没让 AI 说清"图在哪儿"**
 *   ⇒ 程序无从裁出题图 ⇒ 「题干提到图、图却没落地」的卡混进库（实测 P0116/P0117）。
 *   现在契约加 `figBbox`（插图自己的框），本函数据此裁图。
 *
 * @returns {{ok:boolean, file?:string, why?:string}}
 */
function cropFigure(srcImg, outFile, fb) {
  if (!srcImg) return { ok: false, why: '找不到原图' };
  if (!Array.isArray(fb) || fb.length !== 4) return { ok: false, why: '没给 figBbox' };
  const [nx, ny, nw, nh] = fb;
  if ([nx, ny, nw, nh].some(v => typeof v !== 'number' || !isFinite(v) || v < 0 || v > 1)) return { ok: false, why: 'figBbox 不是 4 个 0~1 的数字' };
  if (nw <= 0.001 || nh <= 0.001) return { ok: false, why: 'figBbox 的宽或高为 0' };
  try {
    cropWithDotnet(srcImg, outFile, nx, ny, nw, nh, 1200);
  } catch (e) {
    return { ok: false, why: '裁图失败：' + String(e && e.message || e).slice(0, 120) };
  }
  /* 题图也过一遍空白检测：框到留白 ⇒ 同样是没落地。
     ⚠ 用**插图自己的阈值**（FIG_MIN_INK），不用题干文字块的 CROP_MIN_INK ——
        稀疏线条图（坐标系/曲线/几何）天然低于文字密度，用文字量级会把真图判成空白。 */
  const ink = cropInkRatio(outFile);
  if (ink !== null && ink < FIG_MIN_INK) {
    try { fs.unlinkSync(outFile); } catch { }
    return { ok: false, why: 'figBbox 框出来的题图几乎全是空白（非白像素 ' + (ink * 100).toFixed(2) + '% < ' + (FIG_MIN_INK * 100).toFixed(1) + '%）' };
  }
  return { ok: true, file: outFile };
}

/* ───────────────── 主流程：改卡（2026-11-05 新增） ───────────────── */

/* 配图台账的键只有「学生|卡号」。同一学生跨科重号时，即便给了 --subject，
   更新这条登记也会误伤另一科。锁前、锁内都按配图门禁的发现范围重新查唯一性。 */
function findFixTarget(root, cardId, student, subject) {
  const hits = [];
  for (const idxFile of indexFiles(root)) {
    const j = readIdx(idxFile);
    if (student && j.student !== student) continue;
    const base = path.dirname(idxFile);
    const collect = (sn, items, dirBase) => {
      if (!Array.isArray(items)) throw new Error('索引结构异常，无法核对卡号唯一性：' + idxFile);
      for (const item of items) {
        if (item && item.id === cardId) hits.push({ idxFile, j, item, student: j.student, subject: sn, dirBase });
      }
    };
    if (Array.isArray(j.items)) collect(j.subject, j.items, base);
    for (const [sn, group] of Object.entries(j.subjects || {})) collect(sn, group?.items, path.join(base, sn));
  }
  if (!hits.length) throw new Error('找不到卡 ' + cardId + '，请核对卡号与 --student');
  if (new Set(hits.map(h => h.student)).size > 1) throw new Error('卡号 ' + cardId + ' 在多个学生下重复，请显式指定 --student');
  const hit = hits[0];
  if (hits.length > 1) throw new Error('配图台账键 ' + hit.student + '|' + cardId + ' 对应多张卡，存在歧义，请先消除同一学生下的重复卡号');
  if (typeof hit.student !== 'string' || !hit.student.trim() || typeof hit.subject !== 'string' || !hit.subject.trim()) {
    throw new Error('卡 ' + cardId + ' 的索引未标明学生或学科，拒绝改卡');
  }
  if (subject && hit.subject !== subject) throw new Error('卡 ' + cardId + ' 的学科「' + hit.subject + '」与 --subject 不匹配，拒绝改卡');
  return hit;
}

/**
 * 改一张**已在库**的卡：重写题干/裁图/错题记录，**保留复习状态**。
 *
 * 为什么需要它（2026-11-05 实测踩到的坑）：
 *   卡入库后发现 bbox 框错了（框到页边留白而不是题目），
 *   而 `入库` 只新建、不覆盖 ⇒ 没有修正路径 ⇒ 要么手工改库（危险），
 *   要么把错卡留着（更坏：卡面挂一张空图，印出来是空白）。
 *   本动作补上这条路径：**按卡号**重写，索引里那条**原地更新**（不删行、不换号），
 *   复习状态（reviews/reviewStatus/errorCount/nextDue…）**原样保留**。
 *
 * 边界（刻意保守）：
 *   · 只改**内容**字段（question/answer/studentAnswer/causeCode/kpoints/source 等）与裁图；
 *   · **不改** id、不改 status、不改任何复习/掌握字段；
 *   · 改完照旧跑四道门禁（作答契约/配图/原卷溯源/盲解清稿）；
 *   · `--dry` 真预演（写完整体回滚）。
 *
 * 用法：改卡 <卡号> --file <cards.json> [--student <学生>] [--subject <学科>]
 *   cards.json 里放**这一张**卡（用它的 title/questionText 等字段）。
 */
function cmdFix() {
  const cardId = positional[0] || val('card', '');
  const file = val('file', '') || val('in', '');
  const student = val('student', '');
  const subject = val('subject', '');
  if (!cardId) return fail('用法：改卡 <卡号> --file <cards.json> [--student <学生>] [--subject <学科>]', 2);
  if (!file || !fs.existsSync(path.resolve(file))) return fail('用法：改卡 <卡号> --file <cards.json>（--file 必填且须存在）', 2);

  /* ① 读回传内容（只取第一张卡） */
  const raw = fs.readFileSync(path.resolve(file), 'utf8');
  const ex = extractJsonText(raw);
  if (!ex || !ex.ok) return fail('回传内容不是合法 JSON：' + String((ex && ex.error && ex.error.message) || '抽取不到 JSON 对象'), 1);
  const obj = ex.value;
  const payload = (obj && obj.result && obj.result.cards) ? obj.result.cards : (obj && obj.cards) ? obj.cards : null;
  if (!Array.isArray(payload) || !payload.length) return fail('回传内容里没有 cards（没有要改的卡）', 1);
  if (payload.length > 1) return fail('改卡一次只改一张（收到 ' + payload.length + ' 张）——一次改一张，改错了当场看得见', 2);
  const c = payload[0];
  if (!c || typeof c !== 'object' || Array.isArray(c)) return fail('改卡内容必须是一张卡的 JSON 对象', 1);

  /* ② 找卡：按学生+学科+卡号定位索引条目 */
  const root = ROOT();
  let hit;
  try { hit = findFixTarget(root, cardId, student, subject); }
  catch (e) { return fail('改卡中止：' + e.message, 2); }
  if (c.student !== undefined && c.student !== hit.student) return fail('回传卡的 student 与目标学生不匹配，拒绝改卡', 2);
  if (c.id !== undefined && c.id !== cardId) return fail('回传卡的 id 与目标卡号不匹配，拒绝改卡', 2);
  if (c.subject !== undefined && c.subject !== hit.subject) return fail('回传卡的 subject 与目标学科不匹配，拒绝改卡', 2);

  const oldDir = hit.item.dir || cardId;
  const abs = path.join(hit.dirBase, oldDir);
  if (!fs.existsSync(abs)) return fail('卡的目录不见了：' + abs + '（索引与磁盘不同步——先查 `_体检.mjs`）', 2);

  console.log('改卡 ' + cardId + '（' + hit.subject + '）：' + path.basename(abs));
  console.log('  原 question：' + String(hit.item.question || '').slice(0, 60));
  console.log('  新 question：' + String(c.questionText || '').slice(0, 60));

  /* ★ 2026-11-07（E0017 事故）：改卡入口同样要拒**实体化的标签** —— 写盘前拦，
     不让"转义层套两次"的题干再落一次盘。 */
  const entityProblem = assertNoEntityTags(c.questionText);
  if (entityProblem) return fail('改卡中止：' + entityProblem, 1);
  /* ★ 2026-11-08（用户报障「单词画线的字母…没有体现出哪个字母画线了」）：改卡入口同样要拒
     **提到"画线"却一个 `<u>` 都没有**的题干 —— 写盘前拦，别把废题改进来。 */
  const underlineProblem = assertUnderlineMarked(c.questionText);
  if (underlineProblem) return fail('改卡中止：' + underlineProblem, 1);
  /* ★ 2026-11-22（用户定案「原题是上下结构的分数，转换出来也一定是上下结构」）：
     改卡入口同样拒**复合分式压扁**——写盘前拦，别把压扁的题干改进来（与画线同风格）。 */
  const fractionProblem = assertFractionsStacked(c.questionText);
  if (fractionProblem) return fail('改卡中止：' + fractionProblem, 1);
  // 未指定学生时以索引实际归属为准；只改来源也必须与原有检索记录相容。
  function checkLookup(target) {
    if (c.lookup === undefined && (c.answerSource === undefined || !target.item.lookup)) return [];
    return lookupIssues({ ...target.item, ...c }, { student: target.student });
  }
  const lkIssues = checkLookup(hit);
  if (lkIssues.length) return fail('改卡中止：' + lkIssues.join('；'), 1);

  /* ③ 找到原图：优先用回传的 sourceImageSha256 去台账/收件箱找；找不到就只改文本不动裁图 */
  let srcImg = null;
  const sha = String(c.sourceImageSha256 || '').toLowerCase();
  if (sha) {
    const led = path.join(root, '_原卷台账.json');
    if (isFile(led)) {
      try {
        const doc = JSON.parse(fs.readFileSync(led, 'utf8'));
        for (const k of Object.keys((doc && doc.cards) || {})) {
          const cc = doc.cards[k];
          for (const f of ['page', 'import']) {
            if (typeof cc[f] !== 'string' || !cc[f].trim()) continue;
            const p = path.resolve(root, cc[f]);
            if (!isFile(p)) continue;
            try { if (sha256(fs.readFileSync(p)) === sha) { srcImg = p; break; } } catch { }
          }
          if (srcImg) break;
        }
      } catch { }
    }
    if (!srcImg) {
      /* 回退：按内容指纹在收件箱里找（台账没登记原图时） */
      const inbox = path.join(root, '_收件箱');
      const found = [];
      const scan = (d, dep) => {
        if (dep > 3) return;
        let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
        for (const e of ents) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) { scan(p, dep + 1); continue; }
          if (!/\.(jpe?g|png|webp|bmp)$/i.test(e.name)) continue;
          found.push(p);
        }
      };
      scan(inbox, 0);
      for (const p of found) {
        try { if (sha256(fs.readFileSync(p)) === sha) { srcImg = p; break; } } catch { }
      }
    }
    if (!srcImg) {
      /* ★ 2026-11-27（用户报障「某学生 M0161」引出）：**保全库兜底** ——
         台账里 `page` 指向的**原路径可能已失效**（收件箱被清空 / 原件被改名），
         而字节其实在**内容寻址的保全库** `_原图\<桶>\<sha>.<ext>` 里
         （实测：真库 657 张卡里有 **97 张**的 page 路径已死，全靠保全库兜底 ——
          `_原图寻址.mjs` 的 `resolveByPath` 就是干这件事的，它是**唯一实现**）。
         ⇒ 改卡要重裁图时，找不到原图就只能"只改文本不动裁图" ⇒ **这类卡永远裁不好**。
         ⇒ 这里接上同一套判据：按 sha 在保全库里找同字节的对象。
         ⚠ 只认**字节完全相同**的（不按尺寸猜、不按名字猜）⇒ 不会张冠李戴。 */
      try {
        /* 把台账里该卡的 page 交给唯一实现去解析（含保全库兜底） */
        const led2 = path.join(root, '_原卷台账.json');
        if (isFile(led2)) {
          const doc2 = readJsonStrict(led2, { shape: j => !!j.cards && typeof j.cards === 'object' && !Array.isArray(j.cards), what: 'cards 对象', label: '_原卷台账.json' });
          const key = hit.student + '|' + cardId;
          const ent = (doc2.cards || {})[key];
          const rel = ent && (ent.page || ent.import);
          if (rel) {
            const got = resolveByPath(rel);
            if (got && got.path) {
              const abs = path.resolve(root, got.path);
              if (isFile(abs)) {
                try {
                  if (sha256(fs.readFileSync(abs)) === sha) {
                    srcImg = abs;
                    console.log('  · 原图按内容从保全库找回（' + got.via + '）：' + got.path);
                  }
                } catch { }
              }
            }
          }
        }
      } catch (e) {
        console.log('  · 保全库兜底查找未成功：' + String((e && e.message) || e).slice(0, 120));
      }
    }
  }
  if (!srcImg) console.log('  ⚠ 找不到原图（按 sha256 没找到）——只改文本与索引，**不重裁图**');

  /* ★ 2026-11-26（用户报障「M0077 裁图与题目完全不对」引出的真缺陷）：
   *   **题图（插图）可能印在另一页上**。
   *   实测：M0077（第12题·气球气压）的题干与作答在 p1，但「其图象如图所示」的那张
   *   p/kPa 反比例图象被排到了 **p2 顶部**（试卷把第12题的图单独排到下一页）。
   *   而 `改卡` 的裁图**只认一个源页**（`sourceImageSha256`）⇒
   *   图与题分处两页时，**图永远裁不出来**（要么框错页、要么干脆没有图）。
   *
   *   修法：允许卡里另给一个**插图自己的源页**（`figSrcPage`，库内相对路径）。
   *   给了就用它裁 `figBbox`；没给就沿用 `sourceImageSha256` 对应的那页（既有行为不变）。
   *   ⚠ 路径必须**在库内**（防越界读任意文件）；读不到就**响亮报错**，不许静默跳过图。
   */
  let figSrcImg = null;
  if (c.figSrcPage) {
    const relFig = String(c.figSrcPage).replace(/\\/g, '/').replace(/^\/+/, '');
    const absFig = path.resolve(root, relFig);
    /* 越界检查：必须在库根之内 */
    const rootAbs = path.resolve(root);
    if (!(absFig === rootAbs || absFig.startsWith(rootAbs + path.sep))) {
      return fail('改卡中止：figSrcPage 越出库根（' + relFig + '）——插图源页只能是库内相对路径');
    }
    if (!isFile(absFig)) return fail('改卡中止：figSrcPage 指向的插图源页不存在（' + relFig + '）');
    figSrcImg = absFig;
  }

  /* ④ 写盘（锁 + 事务） */
  testPrelockHook();
  const release = acquireLibLock(root, { label: '_录题入库 改卡 ' + cardId });
  let tx = null;
  try {
    /* 只有台账确实不存在时才新建。锁内严格读，坏 JSON 或坏 cards 在第一笔写入前拒绝。 */
    const figFile = path.join(root, '_配图台账.json');
    const led = fs.lstatSync(figFile, { throwIfNoEntry: false })
      ? readJsonStrict(figFile, { shape: j => !!j?.cards && typeof j.cards === 'object' && !Array.isArray(j.cards), what: 'cards 对象' })
      : { cards: {} };
    tx = openTransaction(root, { label: '_录题入库 改卡 ' + cardId });

    /* ★ 2026-11-23（审计 D-02 · P0）：**取锁后重读索引**。
       修前索引在锁外（②）读进内存，锁内直接把那份旧对象写回 ⇒ 读与取锁之间别的工具
       （批改、作答门禁、红字回填）写进同一份索引的内容会被整段覆盖。
       现在锁内重读、重新定位条目，后面只改这份新鲜对象。 */
    {
      let fresh;
      try { fresh = findFixTarget(root, cardId, student, subject); }
      catch (e) { throw new Error('取锁后重读索引：' + e.message); }
      if (fresh.idxFile !== hit.idxFile || fresh.student !== hit.student || fresh.subject !== hit.subject) {
        throw new Error('取锁后重读索引，卡 ' + cardId + ' 的索引、学生或学科已变——中止，请重跑');
      }
      if (fresh.dirBase !== hit.dirBase || (fresh.item.dir || cardId) !== oldDir || !fs.existsSync(abs)) {
        throw new Error('取锁后重读索引，卡 ' + cardId + ' 的目录已变——中止，请重跑');
      }
      hit = fresh;
      const latestIssues = checkLookup(hit);
      if (latestIssues.length) throw new Error(latestIssues.join('；'));
    }

    /* ④a 题干.html
     * ★ 2026-11-26（用户报障「M0077 裁图与题目完全不对」引出的相邻缺陷）：
     *   `buildStemHtml()` **只包纯文本**，所以**内联 SVG 永远写不进去** ——
     *   而本仓配图三级来源的第 3 级「矢量重画」正是靠内联 SVG 落的图
     *   （实测 M0048 就是这么整改的：旧 题图.jpg 上是孩子用黑笔写的角度演算 ⇒ 泄答案，
     *     印刷体正文也是黑的 ⇒ 去黑笔会连图一起毁掉 ⇒ 只能矢量重画）。
     *   以前补这类图只能**手工改 题干.html**（绕过唯一写入口）⇒ 与"一切写盘走工具"的纪律冲突。
     *   现在：卡里给 `stemHtml`（整段 HTML，含内联 SVG）⇒ 原样落盘（**只认它自己是完整 HTML**，
     *   即以 `<div class="stem">` 开头；否则仍走 buildStemHtml 纯文本路径，既有行为不变）。
     *   ⚠ stemHtml 必须是**可信来源**产出的（人工/工具写的印刷版），程序不做语义校验 ——
     *     它会绕过 escapeHtml（那正是内联 SVG 需要的）。
     */
    const hasBlank = /_{3,}|＿{2,}/.test(String(c.questionText || '')) || (Array.isArray(c.answerSlots) && c.answerSlots.length > 0);
    const stemHtmlIn = typeof c.stemHtml === 'string' ? c.stemHtml.trim() : '';
    if (stemHtmlIn && /^\s*<div\s+class="stem"/i.test(stemHtmlIn)) {
      tx.writeText(path.join(abs, '题干.html'), stemHtmlIn + '\n');
      console.log('  · 题干.html 用给定的 stemHtml 落盘（含内联图）');
    } else {
      tx.writeText(path.join(abs, '题干.html'), buildStemHtml(c.questionText, hasBlank));
    }

    /* ④b 裁图（有了原图且给了 bbox 才重裁；空白 ⇒ 撤掉旧图） */
    let cropped = null;
    let cropBlank = false;
    if (srcImg && Array.isArray(c.bbox)) {
      try {
        const ds = displaySize(srcImg);
        if (ds && ds.w && ds.h) {
          const [nx, ny, nw, nh] = c.bbox;
          tx.snapshot(path.join(abs, '原卷截图.jpg'));
          cropWithDotnet(srcImg, path.join(abs, '原卷截图.jpg'), nx, ny, nw, nh, 1400);
          const ink = cropInkRatio(path.join(abs, '原卷截图.jpg'));
          if (ink !== null && ink < CROP_MIN_INK) {
            cropBlank = true;
            console.error('⚠ ' + cardId + ' 的 bbox 框出来的原卷截图几乎全是空白（非白像素占比 ' + (ink * 100).toFixed(2) + '% < ' + (CROP_MIN_INK * 100).toFixed(1) + '%）');
            console.error('  ⇒ 多半是 bbox 偏了。已**撤掉这张裁图**（卡面不再挂空图），旧图也没了——请核对 bbox 后再改一次。');
          }
          const px = [Math.round(nx * ds.w), Math.round(ny * ds.h), Math.max(1, Math.round(nw * ds.w)), Math.max(1, Math.round(nh * ds.h))];
          cropped = { out: '原卷截图.jpg', box: [nx, ny, nw, nh], px, srcPx: { w: ds.w, h: ds.h } };
        }
      } catch (e) {
        console.error('⚠ ' + cardId + ' 裁图失败（不影响改卡）：' + String(e && e.message || e).slice(0, 160));
      }
    }
    if (cropBlank) {
      try { fs.unlinkSync(path.join(abs, '原卷截图.jpg')); } catch { }
      cropped = null;
    }
    if (cropped) {
      tx.writeJson(path.join(abs, '_裁图记录.json'), {
        src: path.relative(root, srcImg).split(path.sep).join('/'), out: cropped.out,
        normBox: cropped.box, cropPx: cropped.px, srcPx: cropped.srcPx, scale: 1,
        by: '录题改卡:' + cardId, date: today(), note: c.source || '',
      }, { newline: true });
    }

    /* ④c 错题记录.md
       ★ 2026-11-18：判定来源沿用卡上原有的（不许写死配方名、不许清空）——
       改一张卡不该把它"当初按哪版配方收的"抹掉。
       ★ 2026-11-27（用户报障「某学生 M0161」复核时实测到的真缺陷）：
       本仓有**两套卡面形态**：
         · 工具生成形态（`buildRecord` 的段落：原题/孩子的错解/错在哪一步/正确答案/转录注…）；
         · **人工增补形态**：另有「## 给孩子的记忆口诀」「## 举一反三（变式题…）」等段落
           （实测 **449/657** 张有口诀、**490/657** 张有举一反三）——
           那些是**人手写进卡面文件**的，**索引里没有对应字段** ⇒ 工具不生成、也不认识。
       ⇒ 改卡原先**整份重写**卡面 ⇒ 改一张卡就把这些人工内容**静默抹掉**。
       ⇒ 修法：**保留人工增补段落**（从旧卡面里切出来，改卡后原样接回去），
         并在输出里**可见**地说明保留了什么（不许静默）。
       ⚠ 只保留"工具不生成"的那几段（口诀/举一反三/记忆口诀…）——
         工具自己管的段落（答案/错解/错在哪一步…）仍旧由本次改卡的字段重写。 */
    const prev = recipeOfRecord(abs);
    const extras = extraSectionsOf(path.join(abs, '错题记录.md'));
    const rec = buildRecord(cardId, c, {
      recipe: prev.recipe, recipeVer: prev.recipeVer, fingerprint: prev.fingerprint,
      imageRel: srcImg ? path.relative(root, srcImg).split(path.sep).join('/') : '',
      imageSha: sha, taskId: '', date: today(), teacherConflict: teacherConflictOf(c),
    });
    tx.writeText(path.join(abs, '错题记录.md'), extras.length ? (rec.replace(/\n*$/, '\n\n') + extras.join('\n\n') + '\n') : rec);
    if (extras.length) {
      console.log('  · 保留卡面上的人手增补段落 ' + extras.length + ' 段：' + extras.map(s => s.replace(/^##\s*/, '')).join('、'));
    }

    /* ④d 索引条目：**只改内容字段，复习/状态字段原样保留** */
    const it = hit.item;
    if (c.source !== undefined) it.source = c.source || '';
    if (c.sourceDate !== undefined) it.sourceDate = c.sourceDate || '';
    /* ★ 2026-11-13（批次 4 / 教辅版本字段）：**答案冲突的根因字段**。
       同名教辅的「地区专版 / 印次」不同，同一道题的答案可能就不一样（2025 秋"3×8 vs 8×3"
       那类争议就是这么来的）；答案对不上时，先要看的就是"我们说的是不是同一本书"。
       **可选**：老卡没有这两个字段照样合法（不进 required，否则整库一夜变红）。
       写入归属同 `source` —— 由本工具写，不由门禁写。 */
    if (c.srcBook !== undefined) it.srcBook = String(c.srcBook || '').slice(0, 120);
    if (c.srcEdition !== undefined) it.srcEdition = String(c.srcEdition || '').slice(0, 120);
    if (c.questionText !== undefined) it.question = String(c.questionText || '').replace(/\s+/g, ' ').trim();
    if (c.answer !== undefined) {
      const previous = blindAnswerFingerprint(it);
      it.answer = c.answer || '';
      markAnswerChange(it, previous);
    }
    if (c.studentAnswer !== undefined) it.studentAnswer = c.studentAnswer || '';
    if (Array.isArray(c.kpoints)) it.kpoints = c.kpoints;
    if (c.causeCode !== undefined) { it.causeCode = c.causeCode || ''; it.causeLayer = String(c.causeCode || '')[0] || ''; }
    /* ★ 2026-11-13（批次 4 / 错因阶段维）：`causeStage` 与 K/L/S **正交** ——
       K/L/S 说"什么性质的错"，阶段说"错在解题的哪一步"（审题/转化/求解/书写）。**可选**。 */
    if (c.causeStage !== undefined) it.causeStage = String(c.causeStage || '').slice(0, 8);
    if (c.causeNote !== undefined) it.causeDesc = c.causeNote || '';
    if (c.difficulty !== undefined) it.difficulty = c.difficulty || '中';
    if (c.answerSource !== undefined) it.answerSource = c.answerSource || '未能确认';
    if (c.answerSourceNote !== undefined) it.answerSourceNote = c.answerSourceNote || '';
    if (c.lookup !== undefined) it.lookup = c.lookup;
    /* 必须在覆盖旧红字之前比较；省略或仅归一化写法不同不使既有裁决失效。 */
    const inkChanged = typeof c.teacherAnswer === 'string' && normInk(c.teacherAnswer) !== normInk(it.teacherAnswer);
    it.teacherAnswer = typeof c.teacherAnswer === 'string' ? c.teacherAnswer : (it.teacherAnswer || '');
    /* ★ 2026-11-07（红字归属）：改卡时归属一并更新；没给归属但有红字 ⇒ 回落「未确认」，
       不许默默沿用旧归属（红字内容变了，归属可能也变了）。 */
    it.inkAttribution = typeof c.inkAttribution === 'string' ? c.inkAttribution
      : (typeof c.teacherAnswer === 'string' && c.teacherAnswer.trim() !== '' ? '未确认' : (it.inkAttribution || ''));
    /* ★ 2026-11-29（真实分叉，用户报障）：**改卡不许抹掉已裁决的记录**。
       修前（无条件重置）：`it.teacherConflict = teacherConflictOf(c) ? {...} : null`
       ⇒ 只要本次改卡的 cards.json 里**没带**红字（或带了但字面不等），整条 teacherConflict
       就被置成 null —— 包括**已经裁决过的**那一份（`resolvedAt`/`resolvedAs`/`resolvedNote` 全丢）。
       而卡面 md 是**另一个文件**、不受影响 ⇒ 于是出现「卡面写着 ✔ 已裁决，索引却显示未裁决」
       ⇒ 异议桥把它重新派生成待办 ⇒ 用户看到一条"早就裁过却又冒出来"的待办（实测 6 条）。
       修法（分三种情形，逐条说清）：
         ① 本次改卡**产生了新冲突**（红字与新答案真冲突）⇒ 挂**新的**冲突对象，
            但若**旧冲突已裁决**，把裁决痕迹（resolvedAt/resolvedAs/resolvedNote）**继承**过去
            —— 因为裁决针对的是"红字 vs 当时那个答案"，而改卡若没动红字内容，裁决依然成立。
         ② 本次改卡**没产生冲突**（红字没变、或红字只是描述/答案片段）⇒ **保留原冲突对象**
            （含裁决痕迹），不再置 null。
         ③ 改卡**明确换掉了红字**（本次给了不同的 teacherAnswer）⇒ 旧裁决针对的是旧红字，
             **裁决失效**，重置为新冲突（未裁决）——这是唯一允许清掉裁决痕迹的情形。 */
    const prevConflict = (it.teacherConflict && typeof it.teacherConflict === 'object') ? it.teacherConflict : null;
    if (teacherConflictOf(c)) {
      const nc = { teacher: c.teacherAnswer, adopted: c.answer || '', source: c.answerSource, note: String(c.notes || '').slice(0, 300), at: today() };
      if (prevConflict && prevConflict.resolvedAt && !inkChanged) {
        /* ① 红字没变 ⇒ 原裁决继续有效（继承留痕） */
        nc.resolvedAt = prevConflict.resolvedAt;
        nc.resolvedAs = prevConflict.resolvedAs;
        nc.resolvedNote = prevConflict.resolvedNote;
      }
      it.teacherConflict = nc;
    } else if (inkChanged) {
      /* ③ 红字换了 ⇒ 旧裁决针对旧红字，失效 */
      it.teacherConflict = null;
    } else {
      /* ② 没换红字且当前不冲突 ⇒ 原样保留（含裁决痕迹），绝不置 null */
      it.teacherConflict = prevConflict;
    }
    if (cropped) it.hasImage = true;
    else if (cropBlank) it.hasImage = false;
    hit.j.updatedAt = today();
    /* ★ 2026-11-29：走**索引写守卫**（裁决痕迹单调性保护）。
       这条路径正是 2026-11-28 抹掉 E0080~E0085 裁决痕迹的元凶（改卡无条件重置 teacherConflict）。
       只有显式变更红字可让旧裁决失效，其余丢痕迹仍由守卫**响亮拒绝写入**。 */
    writeIndexGuarded(hit.idxFile, hit.j, {
      write: (f, o) => tx.writeJson(f, o, { backup: !DRY, newline: true }),
      allowDropAdjudication: inkChanged,
      label: '_录题入库 改卡 ' + cardId + (inkChanged ? '（红字内容已显式变更，旧裁决失效）' : ''),
    });

    /* ④e 配图登记（如实登记，见入库器里同一段注释的说明）：
     *   修卡时配图状态可能变了（重裁了图 / 撤了空图 / 补裁了题图），登记必须跟着改，
     *   否则配图门禁会拿旧登记判 —— 门禁就成了摆设。 */
    {
      /* 题图：hasFigure=true 且给了 figBbox ⇒ 重新裁「题图.jpg」（纯图，无笔迹）。
         ★ 2026-11-26：插图源页可与题干源页**不同**（figSrcPage）——跨页插图
           （M0077 的 p/kPa 反比例图被排到 p2 顶部）。没给 figSrcPage 时沿用题干那页。 */
      let figCropped = false;
      const figSrc = figSrcImg || srcImg;
      if (c.hasFigure === true && figSrc && Array.isArray(c.figBbox)) {
        tx.snapshot(path.join(abs, '题图.jpg'));   // ★ 2026-11-23（审计 D-03）：题图进事务，--dry/失败回滚能复原
        const r = cropFigure(figSrc, path.join(abs, '题图.jpg'), c.figBbox);
        if (r.ok) { figCropped = true; console.log('  · 题图已裁出（题图.jpg）' + (figSrcImg ? '，源页=figSrcPage' : '')); }
        else console.error('⚠ ' + cardId + ' 没裁出题图：' + r.why);
      }
      const stemHtmlNow = (() => { try { return fs.readFileSync(path.join(abs, '题干.html'), 'utf8'); } catch { return ''; } })();
      const stemHasSvg = /<svg[\s>]/i.test(stemHtmlNow);
      const hasFigFile = figCropped || fs.existsSync(path.join(abs, '题图.jpg'));
      const figNeed = !!c.hasFigure;
      const figKind = stemHasSvg ? 'svg' : (hasFigFile ? 'jpg' : 'none');
      const figRef = stemHasSvg ? '题干.html 内联 SVG' : (hasFigFile ? '题图.jpg' : '');
      led.cards[hit.student + '|' + cardId] = {
        need: figNeed && (stemHasSvg || hasFigFile), kind: figKind, ref: figRef,
        note: c.notes || (stemHasSvg ? '题干含图，随题干.html 内联印刷'
          : hasFigFile ? '题图单独裁出（题图.jpg，只含图、不含孩子的作答与红笔）'
            : '题干提到图，但**既没内联也没裁到题图** —— 需人工补图'),
        by: '录题改卡:' + cardId, date: today(),
      };
      tx.writeJson(figFile, led, { backup: !DRY, newline: true });
    }

    if (DRY) {
      const r = tx.rollback();
      tx = null;
      if (r.failed.length) return fail('--dry 改卡预演后回滚未完成（事务日志已保留，下次取锁会重试）：' + r.failed.join('；'));
      console.log('--dry：已预演改卡 ' + cardId + '，已整体回滚');
      return 0;
    }
    tx.commit();
    tx = null;
    console.log('✔ 改卡完成：' + cardId + '（内容已更新；复习状态与卡号原样保留）');
    return 0;
  } catch (e) {
    console.error('✖ 改卡失败：' + String(e && e.message || e));
    if (tx) {
      try {
        const r = tx.rollback();
        if (r?.failed.length) console.error('[事务] 改卡失败后回滚未完成：' + r.failed.join('；'));
        else if (r && (r.restored || r.removed)) console.error('[事务] 已整体回滚（恢复 ' + r.restored + '、删除 ' + r.removed + '）');
      } catch (err) { console.error('[事务] 回滚异常：' + err.message); }
    }
    return 1;
  } finally {
    release();
  }
}

/** 只重试入库后的登记/检查，不重建卡。调用方已持有库锁，子工具沿用同一 token。 */
function finishLanding(task, digest, student, subject, made, figs, answers, { retry = false } = {}) {
  const root = ROOT(), taskId = task.taskId, ids = made.map(m => m.id);
  const gates = [];
  const runGate = (label, script, args) => {
    const r = spawnSyncWithTimeout(process.execPath, [toolPath(script), ...args], {
      encoding: 'utf8', maxBuffer: 64e6, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CTB_DATA: root },
    }, TIMEOUT.GATE);
    const gate = { label, ok: r.status === 0 && !r.error && !r.timedOut, code: r.status == null ? 1 : r.status,
      out: (String(r.stdout || '') + String(r.stderr || '') + (r.reason || '')).trim() };
    gates.push(gate);
    return gate;
  };
  if (answers.length) {
    const f = procPath('录题入库-作答-' + taskId + '.json');
    writeJsonAtomic(f, answers, { newline: true });
    runGate('作答契约门禁', '_作答门禁.mjs', ['批量', '--file', f]);
  }
  if (figs.length) {
    const f = procPath('录题入库-配图-' + taskId + '.json');
    writeJsonAtomic(f, figs, { newline: true });
    runGate('配图门禁', '_配图门禁.mjs', ['批量', '--file', f]);
  }
  /* 快录与幂等恢复都核验当前卡，不能把「批量登记 exit 0」误当成契约已经通过。
     清单是全库只读结果，判定只取本任务卡；别的批次欠账不妨碍本批恢复。 */
  if (retry || task.ingestMode === 'quick') {
    for (const [label, tool] of [['作答契约核验', '_作答门禁.mjs'], ['配图核验', '_配图门禁.mjs']]) {
      const g = runGate(label, tool, ['清单', '--json']);
      if (!g.ok) continue;
      try {
        const map = JSON.parse(g.out);
        const bad = ids.filter(id => !map[student + '|' + id] || map[student + '|' + id].ok !== true);
        if (bad.length) { g.ok = false; g.code = 1; g.out = bad.map(id => id + '：' + JSON.stringify(map[student + '|' + id] || '未命中')).join('；'); }
      } catch (e) { g.ok = false; g.code = 1; g.out = '门禁清单解析失败：' + String(e && e.message || e); }
    }
  }
  if (made.some(m => m.cropped)) runGate('原卷溯源台账', '_原卷台账.mjs', ['生成']);
  const clean = runGate('盲解清稿', '_盲解复核.mjs', ['清稿', '--student', student, '--ids', ids.join(',')]);
  const blindNote = clean.ok ? '已生成盲解清稿（_盲解\\…）；尚未执行双路盲解' : '盲解清稿生成失败：' + clean.out;
  const bad = gates.filter(g => !g.ok);
  /* 门禁结果与复核租约是不同事实；锁内重读只改 landingChecks，保留 review 的所有字段。 */
  const latest = loadTask(taskId);
  if (latest.why) throw new Error(latest.why);
  if (latest.task.landedDigest !== digest) throw new Error('门禁期间任务入库摘要变化，拒绝写检查收据');
  latest.task.landingChecks = { digest, checkedAt: new Date().toISOString(), ok: bad.length === 0,
    gates: gates.map(g => ({ label: g.label, ok: g.ok, code: g.code, note: g.ok ? '' : g.out.slice(0, 1000) })) };
  writeJsonAtomic(taskFile(taskId), latest.task, { indent: 1 });
  const quick = task.ingestMode === 'quick';
  const out = { ok: bad.length === 0, landed: true, taskId, student, subject, cards: ids,
    dirs: made.map(m => m.dir), cropped: made.filter(m => m.cropped).map(m => m.id), idempotent: retry,
    gates: latest.task.landingChecks.gates, blind: blindNote, ingestMode: quick ? 'quick' : 'immediate',
    reviewPending: quick, reviewNote: quick ? '初判已收录，未深入双路复核；未通过准入前禁止组卷' : '' };
  if (JSON_OUT) { process.stdout.write(JSON.stringify(out) + '\n'); return bad.length ? 1 : 0; }
  console.log('✔ ' + (retry ? '已入库过（幂等重试门禁）' : '已入库 ' + made.length + ' 张卡') + '（' + student + ' · ' + subject + '）：' + ids.join('、'));
  for (const g of gates) console.log('  ' + (g.ok ? '✔' : '✖') + ' ' + g.label + (g.ok ? '' : '（退出码 ' + g.code + '）'));
  console.log('  · ' + blindNote);
  if (quick) console.log('  · ' + out.reviewNote + '；持久复核队列按任务记录恢复。');
  if (bad.length) {
    console.error('⚠ 有 ' + bad.length + ' 道门禁没过（卡已入库，内容在；同一份回传重跑只重试门禁，不重复建卡）：');
    for (const g of bad) console.error(g.label + '：' + g.out.slice(0, 800));
  }
  return bad.length ? 1 : 0;
}

function retryLanding(task, digest, student, subject, target) {
  const owner = target.owner === 'multi' ? target.subjNode.items : target.idx.items;
  const ids = task.landedCardIds;
  const figs = [], answers = [], made = [];
  let ledger = { cards: {} };
  const figLedger = path.join(ROOT(), '_配图台账.json');
  if (fs.existsSync(figLedger)) ledger = readJsonStrict(figLedger, { shape: j => j && j.cards && typeof j.cards === 'object', what: 'cards 对象' });
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i], it = owner.find(x => x && x.id === id), c = (task.cards || [])[i] || {};
    if (!it) throw new Error('已入库卡不在索引中，拒绝重复建卡：' + id + '（请核对撤卡/迁移记录）');
    const abs = path.join(target.dirAbs, it.dir || id);
    if (!isFile(path.join(abs, '题干.html'))) throw new Error('已入库卡缺题干，拒绝按回传覆盖人工修改：' + id);
    made.push({ id, dir: it.dir || id, cropped: isFile(path.join(abs, '_裁图记录.json')) });
    /* 只补缺失登记，绝不拿旧回传覆盖人后来修订的答案契约或配图声明。 */
    if ((!it.answerMode || !Array.isArray(it.answerSlots)) && c.answerMode) {
      answers.push({ card: student + '|' + id, mode: c.answerMode, slots: Array.isArray(c.answerSlots) ? c.answerSlots : [], scope: c.answerScope || 'full' });
    }
    if (!ledger.cards[student + '|' + id]) {
      const html = fs.readFileSync(path.join(abs, '题干.html'), 'utf8');
      const svg = /<svg[\s>]/i.test(html), jpg = isFile(path.join(abs, '题图.jpg'));
      figs.push({ card: student + '|' + id, need: !!c.hasFigure && (svg || jpg), kind: svg ? 'svg' : jpg ? 'jpg' : 'none',
        ref: svg ? '题干.html 内联 SVG' : jpg ? '题图.jpg' : '', note: c.hasFigure && !svg && !jpg ? '题干声明有图但资产未落地，需补图' : '', by: '录题入库恢复:' + task.taskId, date: today() });
    }
  }
  if (DRY) { console.log('--dry：已入库过（幂等）；仅报告待复查卡号，不写门禁或任务记录：' + ids.join('、')); return 0; }
  return finishLanding(task, digest, student, subject, made, figs, answers, { retry: true });
}

/* ───────────────── 主流程：入库 ───────────────── */
function cmdLand() {
  const taskId = positional[0] || val('task', '');
  const file = val('file', '') || val('in', '');
  const student = val('student', '');
  const subject = val('subject', '') || val('grade', '');
  const note = val('note', '');

  /* ① 用法检查 */
  if (!taskId) return fail('用法：入库 <taskId> --file <cards.json> --student <学生> [--subject <学科>] [--dry]', 2);
  if (!file || !fs.existsSync(path.resolve(file))) return fail('用法：入库 <taskId> --file <cards.json>（--file 必填且须存在）', 2);
  if (!student) return fail('入库必须指定 --student <学生化名>（卡要挂在谁名下——程序不猜）', 2);

  const lt = loadTask(taskId);
  if (lt.why) return fail(lt.why, 2);
  let task = lt.task;

  /* ② 第三层：人工确认。**没确认不许入库** —— 这是契约 §四 第③层。 */
  if (!task.confirmedAt) {
    return fail('任务 ' + taskId + ' 还没经人工确认（第三层未完成）——先在录题页点「✍ 确认本任务」，或跑 `_录题任务.mjs 确认 ' + taskId + '`，再入库', 1);
  }

  /* ③ 抽 JSON（容错抽取的唯一实现；`extractJsonText` 返回 {ok,value,how,text}） */
  const raw = fs.readFileSync(path.resolve(file), 'utf8');
  const ex = extractJsonText(raw);
  if (!ex || !ex.ok) {
    return fail('回传内容不是合法 JSON：' + String((ex && ex.error && ex.error.message) || '抽取不到 JSON 对象'), 1);
  }
  const obj = ex.value;
  if (ex.how === 'braces') console.log('输入：JSON 外裹了说明文字（已按首个 { 到最后一个 } 抽取）');

  /* ④ 信封：跨任务贴错必须在这里被拦下（exit 3） */
  let result = obj;
  if (obj && typeof obj === 'object' && 'envelope' in obj) {
    const env = obj.envelope;
    if (!env || typeof env !== 'object') return fail('信封畸形：envelope 必须是对象', 1);
    if (!obj.result || typeof obj.result !== 'object') return fail('信封畸形：返回 JSON 的信封不完整：缺 result（信封必须形如 {envelope:{…}, result:{…}}）', 1);
    if (String(env.taskId || '') !== taskId) {
      return fail('与任务不匹配：信封里的 taskId=' + (env.taskId || '(空)') + '，与本次入库的任务 ' + taskId + ' 不符——不要入库（跨任务贴错）', 3);
    }
    const imgSha = task.image && task.image.sha256;
    if (imgSha && String(env.imageSha256 || '').toLowerCase() !== String(imgSha).toLowerCase()) {
      return fail('与任务不匹配：信封里的 imageSha256=' + (env.imageSha256 || '(空)') + '，与任务记录的原图 sha 不符——不要入库', 3);
    }
    result = obj.result;
  }

  if (!result || !Array.isArray(result.cards) || result.cards.some(c => !c || typeof c !== 'object' || Array.isArray(c))) {
    return fail('回传 cards 必须是卡片对象数组；确实没有错题请显式提交 cards: []，未登记本页', 1);
  }
  const cards = result.cards;
  /* ★ 2026-11-16（试运行回填待办①）：**0 卡页是合法结果，不是失败**。
     试运行 P0153 批次实测：整页作答全对（红笔认可、独立验算无误）⇒ 转录+校验+确认全过，
     入库器却把 cards=[] 拒成 exit 1——"整页没有错题"这条**事实**无处落账，AGENT 只能
     把它记在报告里，库里无凭据，收件箱也永远对不上账。改为：合法空回传（信封匹配、
     skipped 有内容或 pageSummary 在场）⇒ 幂等登记 `landedZeroAt`（ landedDigest 照记）
     并 exit 0——闭环语义与"入库 N 张"对等；契约外字段仍被上游 schema 拒（不受影响）。 */
  if (!cards.length) {
    const hasEvidence = (result && (result.pageSummary || (Array.isArray(result.skipped) && result.skipped.length)));
    if (!hasEvidence) return fail('回传内容里没有 cards，也没有 pageSummary/skipped——既不是"整页无错题"也无法判空（拒绝登记）', 1);
    const needsPageReview = pageReviewNeeded(task, result);
    const summary = result.pageSummary || null, skipped = Array.isArray(result.skipped) ? result.skipped : [];
    const zeroLabel = needsPageReview ? '本页未收录错题（0 卡），仍有题待确认/待补判' : '整页无错题（0 卡）';
    const zeroResult = { ok: true, taskId, landed: 0, zeroPage: true, needsPageReview, pageSummary: summary, skipped };
    const zeroHint = (task.recipe && task.recipe.id) === 'ingest-page'
      ? '  ⚠ 本页按「红笔口径」判为无错题。若这张卷子**本来就没有红笔批改**，' +
        '请改用「自动口径」重新生成任务单——新版本只有 ingest-auto 一个配方，AI 独立判错、判错即收。'
      : (needsPageReview ? '  ℹ 本页没有已确认收录的错题，不能据此宣称全对；待补判内容已保存在任务记录。' : '  ℹ 本页按自动口径（ingest-auto）判为全对。') + '若卷面上有红笔批改，请核对回传的 skipped：' +
        'AI 必须把「红笔标的每道题为什么没收」逐条写清——没写就是漏判，请让它重判这一页。';
    const digest0 = sha256(JSON.stringify({ pageSummary: result.pageSummary || null, skipped: result.skipped || [] }) + '\0' + taskId);
    const root = ROOT();
    testPrelockHook();
    const release = acquireLibLock(root, { label: '_录题入库 0卡 ' + taskId });
    let tx = null;
    try {
      const latest = loadTask(taskId);
      if (latest.why) return fail(latest.why, 2);
      const fresh = latest.task;
      if (Array.isArray(fresh.landedCardIds) && fresh.landedCardIds.length) {
        return fail('任务已入库卡 ' + fresh.landedCardIds.join('、') + '，不能用 0 卡回传覆盖；请通过改卡/撤卡处理或另建任务', 1);
      }
      if (!fresh.confirmedAt) return fail('取锁后任务确认已失效，拒绝登记', 1);
      if (fresh.student && fresh.student !== student) return fail('学生与任务不匹配，拒绝登记', 3);
      const subj = subject || fresh.subject;
      if (!subj || (fresh.subject && fresh.subject !== subj)) return fail('学科与任务不匹配，拒绝登记', 3);
      const target = findTarget(student, subj);
      if (target.why) return fail(target.why, 2);
      const src = imageAbs(fresh), sha = fresh.image && fresh.image.sha256;
      if (!src || !sha || sha256(fs.readFileSync(src)).toLowerCase() !== String(sha).toLowerCase()) return fail('原图不存在或 sha 指纹不匹配，拒绝登记 0 卡闭环', 3);
      if (String(sha).toLowerCase() !== String(task.image && task.image.sha256 || '').toLowerCase()) return fail('取锁期间任务原图已变，拒绝登记', 3);
      if (DRY) {
        if (JSON_OUT) process.stdout.write(JSON.stringify({ ...zeroResult, dry: true }) + '\n');
        else console.log('--dry：' + zeroLabel + '；未写任务记录，也未标记已处理');
        return 0;
      }
      if (fresh.landedDigest === digest0 && fresh.needsPageReview === needsPageReview && fresh.pageSummary !== undefined && Array.isArray(fresh.skipped)) {
        if (JSON_OUT) process.stdout.write(JSON.stringify({ ...zeroResult, idempotent: true }) + '\n');
        else { console.log('已登记过（幂等）：' + zeroLabel + '——' + taskId); if (zeroHint) console.log(zeroHint); }
        return 0;
      }
      tx = openTransaction(root, { label: '_录题入库 0卡 ' + taskId });
      fresh.landedZeroAt = today(); fresh.landedAtIso = new Date().toISOString(); fresh.landedDigest = digest0;
      fresh.student = student; fresh.subject = subj;
      fresh.cards = []; fresh.landedCardIds = [];
      fresh.pageSummary = summary; fresh.skipped = skipped; fresh.needsPageReview = needsPageReview;
      tx.writeJson(taskFile(taskId), fresh, { indent: 1 });
      tx.commit(); tx = null;
    } catch (e) {
      if (tx) tx.rollback();
      throw e;
    } finally { release(); }
    if (JSON_OUT) { process.stdout.write(JSON.stringify({ ...zeroResult, hint: zeroHint || null }) + '\n'); return 0; }
    console.log('✔ 已登记：' + zeroLabel + '——' + taskId);
    /* ★ 2026-11-19：这句话以前是**假的** —— 收件箱的"已处理"判据只看 `_原卷台账.json`，
       而 0 卡页天生没有卡、永远进不了台账 ⇒ 实测 26 条 0 卡任务里 24 张至今挂在待处理清单。
       现在 `_配方.mjs` 的 `inboxZeroCardSet()` 会读 `_录题\t-*.json` 的 `landedZeroAt`，
       这句话才成立（回归见 `tests\neg-inbox-zero-card.cjs`）。 */
    console.log(needsPageReview ? '  （初判结果已保存，待补判；不能对不存在的卡登记双路通过）' : '  （校验与人工/代理确认都已过；收件箱按任务记录判"已处理"）');
    if (zeroHint) console.log(zeroHint);
    return 0;
  }

  /* ⑤ 每张卡的 sourceImageSha256 必须等于任务记录的原图 sha */
  const imgSha = task.image && task.image.sha256;
  if (!imgSha) return fail('任务记录没有原图 sha（image.sha256 为空）——第二层无从核对，不许入库（契约 §四 第②层）', 3);
  for (const c of cards) {
    if (String(c.sourceImageSha256 || '').toLowerCase() !== String(imgSha).toLowerCase()) {
      return fail('与任务不匹配：卡「' + (c.title || '?') + '」的 sourceImageSha256=' + String(c.sourceImageSha256 || '(空)').slice(0, 12) + '… 与任务记录的原图 sha 不符——不要入库', 3);
    }
  }

  /* ⑥ 找落点 */
  const subj = subject || task.subject || (cards[0] && cards[0].subject) || '';
  if (!subj) return fail('不知道学科：请给 --subject（或在任务单里留了学科）', 2);
  let tgt = findTarget(student, subj);
  if (tgt.why) return fail(tgt.why, 2);

  let itemsOwner = tgt.owner === 'multi' ? tgt.subjNode.items : tgt.idx.items;
  if (!Array.isArray(itemsOwner)) return fail('索引 ' + path.basename(tgt.idxFile) + ' 的 items 不是数组（形状异常，拒绝写入）', 2);

  /* ⑦ 规划卡号（先规划再写，避免半批写坏）
     ⚠ **幂等**（2026-11-04）：同一个任务重复跑入库**不许**造出第二张同样的卡。
        否则用户点两次「建卡入库」⇒ 库里两张一样的错题 ⇒ 复习池里同一个错误被算两次
        （这正是配方反例 B-07「同一道题拆成两条」要防的后果，只是换了个入口）。
        判据：任务记录里的 `landedCardIds` + `landedDigest`。
          · `landedDigest` = 本次入库内容的 sha256（不含卡号）；
          · 记录里已有同一个 digest ⇒ **幂等跳过**，回 exit 0 并点名"已入库过"；
          · digest 不同（内容改了）⇒ 那是**新内容**，正常入库。
        卡号规划本身也从"库里最大号+1"起，所以即使 digest 变了也不会撞号。 */
  /* ★ 2026-11-23（审计 D-01 · P0）：规划抽成函数 —— 锁外先规划一次（给前置检查点名用），
     **取锁后按重读的索引再规划一次**，写盘只用锁内那份（见 ⑨）。 */
  const planIds = (owner) => {
    const p = [];
    const used = new Set(owner.map(i => String(i.id)));
    let cur = nextId(subj, owner);
    for (const c of cards) {
      let id = cur;
      let n = Number((/(\d+)$/.exec(id) || [0, 0])[1]);
      while (used.has(id)) { n += 1; id = PREFIX_OF[subj] + String(n).padStart(4, '0'); }
      used.add(id);
      cur = PREFIX_OF[subj] + String(n + 1).padStart(4, '0');
      p.push({ id, c });
    }
    return { plan: p, usedIds: used };
  };
  let { plan, usedIds } = planIds(itemsOwner);

  /* ⑧ 契约字段检查（缺一项就点名，不静默补） */
  const need = ['subject', 'title', 'questionText', 'studentAnswer', 'answerSource', 'causeCode', 'confidence', 'sourceImageSha256'];
  const problems = [];
  for (const { id, c } of plan) {
    for (const k of need) {
      if (c[k] === undefined || c[k] === null || c[k] === '') problems.push(id + ' 缺必填字段「' + k + '」');
    }
    /* ★ 2026-11-07（E0017 事故）：题干里出现**实体化的标签** ⇒ 当场拒收，不写盘。
       起因：AI 回传的 questionText 已含真标签 `<u>a</u>`，入库器再转义一遍 ⇒
       落盘成 `&lt;u&gt;a&lt;/u&gt;` ⇒ 印出来是字面的 "<u>a</u>" 垃圾（E0017 全库唯一一张）。
       前置检查拦 ⇒ 错在入库那一刻就看得见，而不是印出来才发现。 */
    const entityProblem = assertNoEntityTags(c.questionText);
    if (entityProblem) problems.push(id + ' 的 ' + entityProblem);
    /* ★ 2026-11-08（用户报障「单词画线的字母，你在印刷版中没有体现出哪个字母画线了，
       这样的错误还不少」）：`questionText` 提到"画线"却一个 `<u>` 都没有 ⇒ 当场拒收。
       与上一条（实体化标签）同一处、同一风格：错在入库那一刻就看得见。 */
    const underlineProblem = assertUnderlineMarked(c.questionText);
    if (underlineProblem) problems.push(id + ' 的 ' + underlineProblem);
    /* ★ 2026-11-07（红字归属·第二次收紧，用户裁定）：**卷面红字绝大部分不是老师批的**
       （孩子自己批改/订正、同学互批、家长帮批）⇒ 红字**只能作普通参考，不能作定案标准**。
       ⇒ 「老师定案」这个 answerSource 取值**被废除**：它等于"把红字当定案标准"。
          即使确认是老师写的也不行 —— 老师也可能照着错题本抄、也可能批漏、也可能只写了个提示。
       ⇒ 红字只能进 `teacherAnswer`（中性记录原文 + 归属），**永不单独确立答案**。
          有红字且与采用答案不一致 ⇒ 挂 teacherConflict，组卷前人工裁决；
          裁决只有两个方向：`--as 官方答案`（保留采用答案）/ `--as 红字参考`（只记参考，不改答案）。
       ⇒ 契约取值表相应收缩为：独立判卷 / 官方答案 / 红笔订正+官方答案页核对 / 未能确认。 */
    /* ★ 2026-11-12（审计 F04）：判据收敛到 `_来源.mjs`，并由**精确集改为前缀式**（按基础值比对）。
       改前这里是精确集，而 `_盲解复核.mjs` 自己写入的值是 `独立判卷（双路盲解×2 一致）`（带括号限定）
       ⇒ 前缀门禁放行、本处判「取值不在契约内」—— 于是 `改卡` 对这类卡直接失败（真缺陷）。
       带限定的后缀是合法且更信息丰富的（说明"哪一路判的"），不该被拒。 */
    if (c.answerSource && !isInContract(c.answerSource)) {
      const isRetired = isRetiredSource(c.answerSource);
      problems.push(id + ' 的 answerSource 取值不在契约内：' + c.answerSource +
        (isRetired
          ? ' —— 「老师定案」已废除：**红字只作参考，不能作定案标准**（卷面红字绝大部分不是老师批的；' +
            '即使是老师写的，也可能照抄错题本或批漏）。改用：独立判卷 / 官方答案 / 未能确认；' +
            '红字与答案不一致时写进 notes，入库后走「异议裁决」'
          : ''));
    }
    /* ★ 2026-11-27（用户报障「某学生 Y0021：这一类的题目…孩子是无法做的…建议不要收录进题库了」引出）：
       **不可客观判定的主观题**（启示题 / 谈看法 / 开放表达）当场拒收。
       为什么在入库器拦（而不是事后靠门禁扫描）：
         · 这类题**会通过现有全部门禁** —— 盲解子代理独立写出一段"像样"的答案，
           与录入答案语义相近 ⇒ 判"一致" ⇒ 卡入库。盲解验的是"能否写出答案"，
           **不验"孩子的答案错在哪"**（用户原话：「你是怎么通过盲解的？」）。
         · 事后靠人工挑出来，成本高且必然漏 ⇒ 与其在库外挑，不如在入库那一刻就不让它进来。
       判据（唯一真源 `_主观题.mjs`，与 `_主观题门禁.mjs` 共用同一份）：
         ① 题干命中开放性题型标记词；
         ② 卡面**没有**客观判定依据（具体分数 / 可枚举采分点清单）；
         ③ 「错在哪一步」是**笼统主观**表述。
       三条同时成立才拒 ⇒ 宁可漏放，不可误伤（Y0016 作文有老师给分 40 ⇒ 放行）。 */
    const openSubj = judgeOpenSubjective({
      question: c.questionText || '',
      answer: c.answer || '',
      studentAnswer: c.studentAnswer || '',
      causeNote: c.causeNote || '',
      teacherAnswer: c.teacherAnswer || '',
      notes: c.notes || '',
      recordText: '',
    });
    if (openSubj.blocked) {
      problems.push(id + ' 是**不可客观判定的主观题**，不得收录进错题库 —— ' + openSubj.msg +
        '（证据：' + openSubj.evidence.join('；') + '）');
    }
    /* ★ 2026-11-07（先搜公开题库，用户裁定）：录题第一步应先上网与成熟错题库比对
       （菁优网等），实在找不到再自己一点一点录 —— 这条规则**以前只写在提示词与人工 checklist 里**，
       程序一处不查 ⇒ "假装查过"（没检索却写官方答案）没有任何拦截，是来源造假里最常见的一种。
       现在补上机械判据：answerSource 是「官方答案」或「红笔订正+官方答案页核对」时，
       answerSourceNote **必须**指出具体出处（站点名 / 答案页页码 / 文件名）。
       判据刻意宽松：认出的是"有没有指向一个可复核的地方"，不是"格式对不对"。 */
    const isOfficial = isOfficialSource(c.answerSource);
    if (isOfficial) {
      const note = String(c.answerSourceNote || '');
      const hasSource = /菁优|jyeoo|21世纪|21cnjy|教习网|51jiaoxi|作业帮|zuoyebang|青果|精英家教|题库|网站|站点|答案\s*\.?\s*pdf|答案页|答案\s*PDF|第\s*\d+\s*页|真题|同题页|讲义|同步|教辅|练习册|卷/i.test(note);
      if (!hasSource) {
        problems.push(id + ' 的 answerSource=' + c.answerSource + '，但 answerSourceNote 里没有出处（站点名 / 答案页页码 / 文件名）—— ' +
          '"官方答案"必须能指着某个地方复核。查了却没命中就写「未能确认」，没查就如实写"未联网检索，来源：独立判卷"，**不许假装查过**');
      }
    }
    /* ★ 2026-12-26（检索留痕硬门禁）：先查公开题库不再是只写在 prompt 里的建议 ——
       每张新配方卡都要带 lookup { queries, outcome, site/url, note }，且 outcome 与 answerSource 不能打架。
       判据唯一真源 = `_来源.mjs` 的 lookupIssues（与 _录题任务/自检共用）。老配方任务 grandfather。 */
    for (const msg of lookupIssues(c, { student, require: lookupGateRequired(task && task.recipe) })) {
      problems.push(id + ' ' + msg);
    }
    /* ★ 2026-11-07（红字归属）：红字不一定是老师写的，必须说清是谁写的。
       ① inkAttribution 取值非法 ⇒ 拒（写错枚举值等于没说清）。
       ② 有红色批注（teacherAnswer 非空）却没声明归属 ⇒ 拒：省略 = 归属不明 = 连"是谁写的"都不可查。
       ③ 红字与采用答案不一致 ⇒ notes 必须交代分歧，否则拒（不许悄悄覆盖）。 */
    if (c.inkAttribution !== undefined && !INK_ATTRIBUTIONS.includes(String(c.inkAttribution))) {
      problems.push(id + ' 的 inkAttribution 取值不在契约内：' + JSON.stringify(c.inkAttribution) + '（只能是 ' + INK_ATTRIBUTIONS.join(' / ') + '）');
    }
    if (hasRedInk(c) && c.inkAttribution === undefined) {
      problems.push(id + ' 照片上有红色批注却没声明 inkAttribution（红字是谁写的？）—— 红字可能是孩子自己订正的、家长订改的、同学互批的。补 inkAttribution（老师/孩子/家长/同学/未确认）；红字只作参考，永不单独确立答案');
    }
    /* ★ 2026-11-07（红字归属·第二次收紧）：**红色批注不得被悄悄覆盖，也不得单独确立答案**。
       ① **每张卡**都必须声明 teacherAnswer（照片上红色批注的原文，没有就填空串）——
          省略等于让"红字被覆盖"这条检查失明。
       ② 已填且与采用答案不一致：
          · notes 没交代分歧 ⇒ 拒（不许悄悄覆盖）。
          · 交代了 ⇒ 入库但挂 teacherConflict，组卷准入挡在池外，
            直到 `_标记复习.mjs 异议裁决` 人工裁决（裁决只有 --as 官方答案 / --as 红字参考
            两个方向；「老师定案」口径已废除）。 */
    if (typeof c.teacherAnswer !== 'string') {
      problems.push(id + ' 没有声明 teacherAnswer —— 照片上红色批注的内容就原样填，没写就填空串 ""（每张卡必填：省略等于让"红字被覆盖"这条检查失明）');
    } else if (teacherConflictOf(c)) {
      if (!/红笔不一致|红字不一致|与红.*不一致|与老师.*不一致/.test(String(c.notes || '') + String(c.answerSourceNote || ''))) {
        problems.push(id + ' 的 answerSource=' + c.answerSource + '，但答案（' + c.answer + '）与红色批注（' + c.teacherAnswer + '）不一致且未交代分歧 —— ' +
          '红字批注不能被悄悄覆盖：在 notes 写明"与红字批注不一致：…"（入库后仍须 异议裁决 才能组卷）。' +
          '注意：**红字只作参考，不能作定案标准** —— 即使确认是老师写的也一样');
      }
    }
    if (c.causeCode && !/^[KLS][1-7]$/.test(String(c.causeCode))) problems.push(id + ' 的 causeCode 非法：' + c.causeCode);
    /* ★ 2026-11-13（批次 4 / 错因阶段维）：枚举外的值**一律拒**。
       这一维的全部意义就是"可筛可统计"——放一个自由文本值进来等于没加，而且会**静默污染趋势**。
       空串是合法的（"拿不准"是被允许的答案，总比猜一个强）。 */
    if (c.causeStage !== undefined && !['审题', '转化', '求解', '书写', ''].includes(String(c.causeStage))) {
      problems.push(id + ' 的 causeStage 非法：' + JSON.stringify(c.causeStage) +
        '（只能 审题/转化/求解/书写，或空串表示拿不准）');
    }
    if (c.confidence && !['high', 'medium', 'low'].includes(c.confidence)) problems.push(id + ' 的 confidence 非法：' + c.confidence);
    if (c.subject && c.subject !== subj) problems.push(id + ' 的 subject（' + c.subject + '）与本次入库的学科（' + subj + '）不符');
    if (c.bbox !== undefined) {
      const b = c.bbox;
      if (!Array.isArray(b) || b.length !== 4 || b.some(v => typeof v !== 'number' || !isFinite(v) || v < 0 || v > 1)) {
        problems.push(id + ' 的 bbox 必须是 4 个 0~1 的数字（归一化 [x,y,w,h]），收到：' + JSON.stringify(b));
      } else if (b[0] + b[2] > 1.001 || b[1] + b[3] > 1.001) {
        problems.push(id + ' 的 bbox 越界：x+w=' + (b[0] + b[2]).toFixed(4) + '，y+h=' + (b[1] + b[3]).toFixed(4) + '（都应 ≤ 1）');
      }
    }
    /* ★ 2026-11-05（补契约缺口）：hasFigure=true 时必须给 **figBbox**（插图自己的框）。
       起因：P0116/P0117（走马灯图、扫地车图）入库后配图门禁判「缺图」——
       因为契约只让 AI 给 `bbox`（整道题的位置），**没有让 AI 说清"图在哪儿"**，
       程序无从裁出「题图.jpg」，于是"题干提到图、图却没落地"。
       以前的入库器还会**假登记**（hasFigure=true 一律写成"题干.html 内联 SVG"，
       而 buildStemHtml 只包纯文本、永远产不出内联 SVG）⇒ 配图门禁被架空。已一并改掉。 */
    if (c.hasFigure === true && c.figBbox === undefined) {
      problems.push(id + ' 标了 hasFigure=true 却没给 figBbox —— 程序不知道"图在哪儿"，裁不出题图.jpg（配图门禁会判缺图）。请给出插图自己的框（归一化 [x,y,w,h]）');
    }
    if (c.figBbox !== undefined) {
      const f = c.figBbox;
      if (!Array.isArray(f) || f.length !== 4 || f.some(v => typeof v !== 'number' || !isFinite(v) || v < 0 || v > 1)) {
        problems.push(id + ' 的 figBbox 必须是 4 个 0~1 的数字（归一化 [x,y,w,h]），收到：' + JSON.stringify(f));
      } else if (f[0] + f[2] > 1.001 || f[1] + f[3] > 1.001) {
        problems.push(id + ' 的 figBbox 越界：x+w=' + (f[0] + f[2]).toFixed(4) + '，y+h=' + (f[1] + f[3]).toFixed(4) + '（都应 ≤ 1）');
      }
    }
  }
  if (problems.length) {
    for (const p of problems) console.error('  - ' + p);
    return fail('入库前置检查不通过（' + problems.length + ' 条）——未写任何文件', 1);
  }

  /* ★ 2026-11-13（批次 4 / 相似度判重）：**只提示，不拦、不自动合并**。
     为什么只提示：本仓"同一道题"的硬判据是**归一化题干的 sha256**（`_分流器.mjs` 的题面级判重，
     完全一致才算命中）；相似度是模糊量 —— 用它自动合并会把"同题型的另一道题"误并掉，
     那比漏判重复坏得多（孩子的两道错题被悄悄合成一道）。
     为什么不按审计建议"自动累加 errorCount"：本仓 `errorCount` 的语义是
     **"这张卡在复习里重做错了几次"**（复习流/批改累加，统计与组卷都读它），
     拿它记"录入时见过几次"会搅乱语义 ⇒ 提示人自己决定（同一题走「改卡」，不是就忽略）。 */
  if (!DRY) {
    const pool = allCardTexts();
    for (const c of cards) {
      for (const h of findSimilar(c.questionText, pool, { limit: 2 })) {
        console.log('  💡 疑似重复：本题与 ' + h.item.kid + '|' + h.item.id + ' 的题干相似度 ' +
          (h.score * 100).toFixed(0) + '%（' + String(h.item.text).slice(0, 36) + '…）');
        console.log('     若确是同一道题，**别新建**：走「改卡」更新它，或让它在复习里累加；' +
          '不是同一题就忽略这行。');
      }
    }
  }

  /* ⑨ 幂等判定（内容摘要不含卡号 ⇒ 同一份内容重跑必得同一个摘要） */
  const digest = sha256(JSON.stringify(cards.map(c => ({
    subject: c.subject, title: c.title, source: c.source, sourceDate: c.sourceDate,
    /* ★ 2026-11-13（批次 4）：新字段必须进摘要 —— 否则"只改了教辅版本再重提"会被幂等跳过。
       ⚠ 老内容没有这两个字段时 `JSON.stringify` 会**省略 undefined 属性** ⇒ 摘要与旧算法逐字相同，
       存量任务的 `landedDigest` 依然匹配（幂等不会被这次改动打破）。 */
    srcBook: c.srcBook, srcEdition: c.srcEdition,
    questionText: c.questionText, studentAnswer: c.studentAnswer, answer: c.answer,
    answerSource: c.answerSource, answerSourceNote: c.answerSourceNote,
    lookup: c.lookup,   // ★ 2026-12-26（检索留痕）：改了检索记录重提也是新内容；老内容无此字段时 JSON.stringify 会省略 ⇒ 旧摘要不变
    causeCode: c.causeCode, causeNote: c.causeNote, kpoints: c.kpoints,
    causeStage: c.causeStage,   // ★ 2026-11-13（批次 4）：改了阶段也算新内容，不许被幂等跳过
    difficulty: c.difficulty, hasFigure: c.hasFigure, confidence: c.confidence,
    sourceImageSha256: c.sourceImageSha256, notes: c.notes, bbox: c.bbox,
    answerMode: c.answerMode, answerSlots: c.answerSlots,
    teacherAnswer: c.teacherAnswer,   // ★ 2026-11-05（PR #13 复审 ③）：改了老师红笔重提，必须被当成新内容，不许幂等跳过
    inkAttribution: c.inkAttribution,   // ★ 2026-11-07（红字归属）：改了归属重提，同样是新内容
  }))));
  let srcImg = imageAbs(task);
  /* ★★ 2026-12-03（原图落库闸 · 真实事故倒推）：**找不到原图 ⇒ 拒绝入库**，不再是"警告后照入"。
     事故原形（2026-10-12 某批作业）：建卡只把**裁好的单题图**写进卡目录，整页原件留在
     工作目录；次日（10-13 11:35）工作目录被删进回收站 ⇒ 整页母本**从未进过任何库** ⇒
     10 张卡在 10-16 被判「素材灭失」并豁免门禁，一路绿灯到 2026-12-02 才捞回来。
     原文是「找不到原图…**这不拦入库**（卡面内容已经齐了）」—— 警告式的闸一次都没拦住过任何东西。
     原图是**唯一不可复现的数据**：卡面内容都能从原图重推，反过来不行。
     ⇒ 这里直接拒绝（exit 1），由调用方先把整页原件放进库（见 _原图落库闸.mjs 的建议落点）。 */
  if (!srcImg) {
    console.error('✖ 找不到原图（' + (task.image && task.image.rel) + '）—— **拒绝入库**。');
    console.error('  原图是唯一不可复现的数据：卡面内容（题干/答案/解析）都能从原图重推，反过来不行。');
    console.error('  没有整页母本，这张卡就只剩一张裁图 ⇒ 溯源链断在上游（2026-10-12 真实事故：整页母本从未入库，10 张卡被判「素材灭失」）。');
    console.error('  怎么办：① 先把整页原件放进库（收件箱投递即可）；② 跑 `node src\tools\_原图落库闸.mjs --place --src <原图路径> --student <小名> --subject <学科>` 看它该住哪；');
    console.error('     ③ 原图在收件箱里时，它必须**先被搬进工作家并进保全家**（两个家），才能建卡。');
    process.exit(1);
  }

  /* ⑨ 写盘（锁 + 事务）
     ★ 2026-11-05（复核 P0-3）：修前这里注释写"锁 + 事务"，代码只拿了锁（withLibWrite 被 import 却没用）。
       建卡目录 → 题干.html → 裁图 → _裁图记录.json → 错题记录.md → 索引 → 任务记录 是**跨文件**写，
       中途任何一步抛错（磁盘满 / 占用 / 索引写失败）都会留下半张卡，而幂等锚 landedDigest 最后才写，
       重跑会撞上残留目录。现在整段进 openTransaction：失败整体回滚（含新建的空卡目录）。
       --dry 也改成**真预演**：全部写完后整体回滚，库里不留任何东西（修前 --dry 照样写盘）。
       门禁子进程放在 commit **之后**跑：子工具继承锁、会开自己的事务，同一个 journal 不能有两个主人。 */
  const root = ROOT();
  testPrelockHook();
  const release = acquireLibLock(root, { label: '_录题入库' });
  let tx = null;
  try {
    /* 索引与任务都要在锁内重读；另一个进程可能已完成同一任务。 */
    const freshTask = loadTask(taskId);
    if (freshTask.why) throw new Error(freshTask.why);
    if (!freshTask.task.confirmedAt) throw new Error('取锁后任务确认已失效，拒绝入库');
    if (freshTask.task.recipe?.id !== task.recipe?.id || freshTask.task.recipe?.version !== task.recipe?.version) {
      throw new Error('取锁期间录题配方已变，请重新核对任务并校验回传');
    }
    if (String((freshTask.task.image || {}).sha256 || '').toLowerCase() !== String(imgSha).toLowerCase()) throw new Error('取锁期间任务原图已变，拒绝入库');
    task = freshTask.task;
    if (task.student && task.student !== student) throw new Error('学生与任务不匹配，拒绝入库');
    if (task.subject && task.subject !== subj) throw new Error('学科与任务不匹配，拒绝入库');
    if (task.landedDigest === digest && Array.isArray(task.landedCardIds) && task.landedCardIds.length) {
      const latestTarget = findTarget(student, subj);
      if (latestTarget.why) throw new Error(latestTarget.why);
      // 卡片幂等与整页补判是两份事实；只更新页级输入，不新建卡，也不覆盖人工改卡或复核回执。
      // 队列的输入版本包含这些字段，因此在途旧租约不能用补判前的结果提交。
      const page = { pageSummary: result.pageSummary || null,
        skipped: Array.isArray(result.skipped) ? result.skipped : [], needsPageReview: pageReviewNeeded(task, result) };
      if (!DRY && Object.keys(page).some(key => JSON.stringify(task[key]) !== JSON.stringify(page[key]))) {
        srcImg = imageAbs(task);
        if (!srcImg || sha256(fs.readFileSync(srcImg)).toLowerCase() !== String(imgSha).toLowerCase()) throw new Error('原图不存在或 sha 指纹不匹配，拒绝补判');
        Object.assign(task, page);
        writeJsonAtomic(taskFile(taskId), task, { indent: 1 });
      }
      return retryLanding(task, digest, student, subj, latestTarget);
    }
    srcImg = imageAbs(task);
    if (!srcImg || sha256(fs.readFileSync(srcImg)).toLowerCase() !== String(imgSha).toLowerCase()) throw new Error('原图不存在或 sha 指纹不匹配，拒绝入库');
    tx = openTransaction(root, { label: '_录题入库 ' + taskId });
    /* ★ 2026-11-23（审计 D-01 · P0）：**取锁后重读索引 + 重新规划卡号**。
       修前 ⑥ 在锁外读的索引对象一路带到这里、整份写回 ⇒ 读与取锁之间别的工具写进同一份索引
       的内容（批改、红字、另一批入库新增的卡）会被覆盖；两批并发入库还会规划出同一个卡号。
       现在：锁内重新 findTarget（同一索引文件），按新鲜 items 重排卡号，后面只动这份对象。 */
    {
      const t2 = findTarget(student, subj);
      if (t2.why) throw new Error('取锁后重读索引失败：' + t2.why);
      if (path.resolve(t2.idxFile) !== path.resolve(tgt.idxFile)) throw new Error('取锁后索引文件变了（' + path.basename(tgt.idxFile) + ' → ' + path.basename(t2.idxFile) + '）——中止，请重跑');
      const o2 = t2.owner === 'multi' ? t2.subjNode.items : t2.idx.items;
      if (!Array.isArray(o2)) throw new Error('取锁后重读索引，items 不是数组（形状异常，拒绝写入）');
      const before = plan.map(p => p.id).join(',');
      tgt = t2; itemsOwner = o2;
      ({ plan, usedIds } = planIds(itemsOwner));
      const after = plan.map(p => p.id).join(',');
      if (before !== after) console.log('  · 取锁期间索引有新卡进来，卡号已顺延：' + before + ' → ' + after);
    }
    /* 学科目录按需创建（新学生的第一张卡）：必须先登记，
       否则回滚时只删卡目录、留下一个空学科目录 ⇒ N4「有册无卡/有卡无册」两头都可能违规。 */
    tx.mkdir(tgt.dirAbs);
    /* ★★ 2026-12-03（原图落库闸 · N10 收口配套）：**原图落家 + 落库闸** ——
       录题时原图常在 `_收件箱\`（投递入口）。但工作家（`<小名>\<学科>\原卷\<批次>\`）与
       保全家（`_原图\`）才是它的两个家 ⇒ 这里把原件**复制进工作家 + 复制进保全家**，
       并让裁图与 sidecar 都指向工作家那份；两个家不齐 ⇒ **拒绝入库**。
       为什么必须在这里做：2026-10-12 事故的根子就是"原件留在工作目录、没进库"，
       工作目录一被删 ⇒ 整页母本永久消失（10 张卡被判「素材灭失」，直到 12-02 才捞回来）。
       ⚠ 用**复制**不是移动：收件箱那份由投递流程自己清（规范 §3.5 第 2 行：收件箱只做投递入口）。
       ⚠ 位置：必须在 `tx.mkdir(tgt.dirAbs)` **之后** —— neg-ingest-lock-reread.cjs 的变异体
         正好切掉「取锁后重读索引 → tx.mkdir(tgt.dirAbs)」那一段；本块若夹在中间会被一起切掉，
         变异体就会先栽在闸门上，测不到它本来要测的东西。 */
    {
      const rel0 = (task.image && task.image.rel) ? String(task.image.rel).replace(/\\/g, "/") : null;
      if (rel0 && !path.isAbsolute(rel0) && rel0.split("/")[0] === "_收件箱") {
        const fileName = path.basename(rel0);
        /* 收件箱批次目录名按 N13 解析：<YYYY-MM-DD>-<小名>-<学科>[-<描述>]。
           日期本身带横杠 ⇒ 不能简单按 split("-")[2] 取学科，要先跳过开头的数字段。 */
        const segs0 = rel0.split("/");
        const inboxBatch = segs0.length >= 3 ? segs0[1] : null;
        let batchDir;
        if (inboxBatch) {
          const s = inboxBatch.split("-");
          let k = 0; while (k < s.length && /^\d+$/.test(s[k])) k++;      // 跳过 YYYY / MM / DD
          const bStu = s[k], bSubj = s[k + 1];
          batchDir = (bStu === student && bSubj === subj)
            ? inboxBatch                                              // 已是 N13 形态，沿用
            : (inboxBatch + "-" + student + "-" + subj);                // 老式命名 ⇒ 补齐学科段
        } else {
          batchDir = fileName.replace(/\.[^.]+$/, "") + "-" + student + "-" + subj;
        }
        const whRel = student + "/" + subj + "/原卷/" + batchDir + "/" + fileName;
        const whAbs = path.join(root, whRel);
        if (!fs.existsSync(whAbs)) {
          tx.mkdir(path.dirname(whAbs));
          tx.writeBytes(whAbs, fs.readFileSync(srcImg));
          console.log("  · 原图已落工作家：" + whRel);
        } else {
          if (!isFile(whAbs) || sha256(fs.readFileSync(whAbs)).toLowerCase() !== String(imgSha).toLowerCase()) {
            throw new Error('工作家已有同名原图但内容不同，拒绝覆盖或引用：' + whRel + '；请保留两份原件并重新命名后新建任务');
          }
          console.log("  · 原图在工作家已就位（不重复落）：" + whRel);
        }
        /* 保全家：同一份字节进 `_原图\`（内容寻址）。走官方工具，
           它的三条不变量（只增不改 / 不删源 / 落盘后逐字节复核）才成立。 */
        if (!DRY) {
          try {
            execFileSync("node", [toolPath('_原图.mjs'), "入库", whAbs, "--batch", batchDir], { encoding: "utf8", stdio: "pipe", env: { ...process.env, CTB_DATA: root } });
            console.log("  · 原图已进保全家（两个家齐了）");
          } catch (e) {
            const msg = String((e && e.stdout) || "") + String((e && e.stderr) || "");
            throw new Error("原图进保全家失败 ⇒ 拒绝入库（没有两个家的原图不许建卡）：" + msg.trim().slice(0, 300));
          }
        } else {
          console.log("  · --dry：跳过进保全家（预演不写盘）；实际入库时会进");
        }
        /* 裁图与 sidecar 都改指工作家那份（它才是"两个家"里的活路径）。 */
        srcImg = whAbs;
        task.image = { ...(task.image || {}), rel: whRel };
      }
      /* ★ 2026-12-03：原图**本来就在库里**（不在收件箱）时也必须过闸 ——
         「在库里」不等于「有两个家」。判据用闸门工具**唯一实现**（P1：一份事实只住一个家）。 */
      if (!DRY) {
        const rel1 = (task.image && task.image.rel) ? String(task.image.rel).replace(/\\/g, "/") : null;
        if (rel1 && !path.isAbsolute(rel1) && rel1.split("/")[0] !== "_收件箱") {
          const b2 = rel1.split("/")[3] || "_未分批";
          try {
            execFileSync("node", [toolPath('_原图落库闸.mjs'), "--src", rel1, "--student", student, "--subject", subj, "--batch", b2], { encoding: "utf8", stdio: "pipe", env: { ...process.env, CTB_DATA: root } });
          } catch (e) {
            const msg = String((e && e.stdout) || "") + String((e && e.stderr) || "");
            throw new Error("原图落库闸未过 ⇒ 拒绝入库（没有两个家的原图不许建卡）：" + msg.trim().slice(0, 400));
          }
        }
      }
    }
    const made = [];
    const figs = [];
    const answers = [];
    for (const { id, c } of plan) {
      const dn = dirNameOf(id, c.title);
      const abs = path.join(tgt.dirAbs, dn);
      tx.mkdir(abs);

      /* 题干.html */
      const hasBlank = /_{3,}|＿{2,}/.test(String(c.questionText || '')) || (Array.isArray(c.answerSlots) && c.answerSlots.length > 0);
      const html = buildStemHtml(c.questionText, hasBlank);
      tx.writeText(path.join(abs, '题干.html'), html);

      /* 原卷截图（AI 给了 bbox 才裁；没给就不裁，明确报出来） */
      let cropped = null;
      let cropBlank = false;
      if (srcImg && Array.isArray(c.bbox)) {
        try {
          const ds = displaySize(srcImg);
          if (!ds || !ds.w || !ds.h) throw new Error('读不出原图尺寸（格式不支持或文件损坏）');
          const [nx, ny, nw, nh] = c.bbox;
          tx.snapshot(path.join(abs, '原卷截图.jpg'));   // 先登记：回滚时新图删掉、旧图恢复
          cropWithDotnet(srcImg, path.join(abs, '原卷截图.jpg'), nx, ny, nw, nh, 1400);
          /* ★ 2026-11-05：裁图**空白检测**（bbox 框错的最常见表现）。
             框到页边留白/标签 ⇒ 裁出来的图几乎全白 ⇒ 卡印出来是空白。
             实测踩到过：AI 给的 bbox 偏上 0.05，裁出 1400×70 的近白图，
             三道门禁全绿、卡照样进库，直到人点开原卷截图才发现里面没有题。
             这里只**报警 + 撤掉这张裁图**，不阻断整批（框错了可重裁，卡内容本身可能对）。 */
          const ink = cropInkRatio(path.join(abs, '原卷截图.jpg'));
          if (ink !== null && ink < CROP_MIN_INK) {
            cropBlank = true;
            console.error('⚠ ' + id + ' 的 bbox 框出来的原卷截图几乎全是空白（非白像素占比 ' + (ink * 100).toFixed(2) + '% < ' + (CROP_MIN_INK * 100).toFixed(1) + '%）');
            console.error('  ⇒ 多半是 bbox 偏了（框到页边留白/标签而不是题目）。已**撤掉这张裁图**，卡面内容仍入库。');
            console.error('  修法：回原图核对该题的题号与位置，改 bbox 后重新入库（bbox 在 cards.json 里）。');
          }
          const px = [Math.round(nx * ds.w), Math.round(ny * ds.h), Math.max(1, Math.round(nw * ds.w)), Math.max(1, Math.round(nh * ds.h))];
          cropped = { out: '原卷截图.jpg', box: [nx, ny, nw, nh], px, srcPx: { w: ds.w, h: ds.h } };
        } catch (e) {
          console.error('⚠ ' + id + ' 裁图失败（不影响入库）：' + String(e && e.message || e).slice(0, 160));
        }
      }
      /* 空白裁图不算裁图：撤掉文件、不写裁图记录 ⇒ 卡面不会挂一张空图。
         ⚠ 直接 unlink（事务对象没有 remove 方法）：这个文件是**本次新建**的，
         回滚时整个卡目录会被删掉，不会留下"删不回去"的窟窿。 */
      if (cropBlank) {
        try { fs.unlinkSync(path.join(abs, '原卷截图.jpg')); } catch { /* 撤不掉就留着，下面的记录不写 */ }
        cropped = null;
      }

      /* _裁图记录.json（原卷溯源的唯一 sidecar，`_原卷台账.mjs` 只认它） */
      if (cropped) {
        tx.writeJson(path.join(abs, '_裁图记录.json'), {
          src: task.image.rel, out: cropped.out, normBox: cropped.box, cropPx: cropped.px,
          srcPx: cropped.srcPx, scale: 1, by: '录题入库:' + taskId, date: today(),
          note: c.source || '',
        }, { newline: true });
      }

      /* 「题图.jpg」：**只含插图**，不含孩子的作答与红笔（见 cropFigure 的说明）。
         hasFigure=true 时按 figBbox 裁；没有 figBbox ⇒ 契约检查已拦（见 ⑧），
         这里只兜底：没裁到就如实记 need=false，不假装有图。 */
      let figCropped = false;
      if (c.hasFigure === true && srcImg) {
        tx.snapshot(path.join(abs, '题图.jpg'));   // ★ 2026-11-23（审计 D-03）：题图进事务，--dry/失败回滚能删掉
        const r = cropFigure(srcImg, path.join(abs, '题图.jpg'), c.figBbox);
        if (r.ok) {
          figCropped = true;
          console.log('  · ' + id + ' 题图已裁出（题图.jpg）');
        } else {
          console.error('⚠ ' + id + ' 没裁出题图：' + r.why + ' —— 该卡按"无图"登记（配图门禁会点名）');
        }
      }

      /* 错题记录.md */
      tx.writeText(path.join(abs, '错题记录.md'), buildRecord(id, c, {
        recipe: task.recipe && task.recipe.id, recipeVer: task.recipe && task.recipe.version,
        fingerprint: task.recipe && task.recipe.fingerprint,
        imageRel: task.image && task.image.rel, imageSha: task.image && task.image.sha256,
        taskId, date: today(), teacherConflict: teacherConflictOf(c),
      }));

      /* 索引条目（**不含** answerMode/answerSlots —— 红线：只能由 `_作答门禁.mjs` 写） */
      if (!usedIds.has(id) || !itemsOwner.some(i => String(i.id) === id)) {
        /* ★ 2026-11-23（审计 R-03 · P1）：**新卡入库即排首次复习（次日）**。
           修前 nextDue='' ⇒ 卡永远不进到期池，只有"被组过一次卷、批改回录"之后才开始复习 ——
           运行区实测 645 张卡里 482 张（75%）从未复习，其中一名学生的物理 146 张里 141 张没碰过。
           现在新卡第二天就到期（给孩子至少一夜的间隔，也符合分散练习的证据）；
           reviewStatus 仍是「未复习」（没有复习记录），到期池按 nextDue 判，两条互不冲突。
           批改时 `_标记复习` 会按判分重算 nextDue，这里的初值只管"第一次"。 */
        const _d = new Date(); _d.setDate(_d.getDate() + 1);
        const _firstDue = `${_d.getFullYear()}-${String(_d.getMonth() + 1).padStart(2, '0')}-${String(_d.getDate()).padStart(2, '0')}`;
        const it = {
          id, dir: dn,
          source: c.source || '', sourceDate: c.sourceDate || '',
          /* ★ 2026-11-13（批次 4）：教辅版本字段（可选）。见上方"答案冲突的根因字段"注释。 */
          srcBook: String(c.srcBook || '').slice(0, 120), srcEdition: String(c.srcEdition || '').slice(0, 120),
          type: c.type || '（未填）',
          question: String(c.questionText || '').replace(/\s+/g, ' ').trim(),
          answer: c.answer || '',
          studentAnswer: c.studentAnswer || '',
          kpoints: Array.isArray(c.kpoints) ? c.kpoints : [],
          causeLayer: String(c.causeCode || '')[0] || '',
          causeCode: c.causeCode || '',
          causeStage: String(c.causeStage || ''),   // ★ 2026-11-13（批次 4）：错因阶段维（审题/转化/求解/书写）
          causeDesc: c.causeNote || '',
          causeConfirmed: false,
          difficulty: c.difficulty || '中',
          errorCount: 1, status: '在册',
          hasImage: !!cropped, hasVariants: false,
          reviews: [], reviewStatus: '未复习', reviewCount: 0, passStreak: 0,
          lastReviewedAt: '', nextDue: _firstDue, masteredAt: null,
          blindStatus: '未盲解', blindSolveAt: '', blindSolver: '', blindNote: '', blindFingerprint: '',
          answerSource: c.answerSource || '未能确认',
          answerSourceNote: c.answerSourceNote || '',
          /* ★ 2026-12-26（检索留痕）：先查公开题库的凭据随卡入库（查不到也留「无命中」）。 */
          lookup: (c.lookup && typeof c.lookup === 'object' && !Array.isArray(c.lookup)) ? c.lookup : undefined,
          /* ★ 2026-11-05（PR #13 复审 ③）：老师红笔进索引；冲突挂 teacherConflict，组卷准入据此拦（见 _标记复习 准入） */
          teacherAnswer: typeof c.teacherAnswer === 'string' ? c.teacherAnswer : '',
          /* ★ 2026-11-07（红字归属）：红字是谁写的 —— 修前**全库无此字段**，归属在入库那刻丢失。
             组卷准入据此拦「归属未确认」的卡（见 _标记复习 准入）。 */
          inkAttribution: typeof c.inkAttribution === 'string' ? c.inkAttribution : (c.teacherAnswer && String(c.teacherAnswer).trim() !== '' ? '未确认' : ''),
          teacherConflict: teacherConflictOf(c) ? { teacher: c.teacherAnswer, adopted: c.answer || '', source: c.answerSource, note: String(c.notes || '').slice(0, 300), at: today() } : null,
          answerNote: c.answerNote || '',
        };
        itemsOwner.push(it);
      }

      /* 配图登记（2026-11-05 修一个**假登记**）：
       *   修前：hasFigure=true ⇒ 一律写 kind='svg'、ref='题干.html 内联 SVG'。
       *   但 buildStemHtml() **只包纯文本**，永远不会产出内联 SVG ——
       *   于是"题干提到图、但图没登记"的卡被登记成"已内联"，配图门禁因此失明：
       *   实测 P0116/P0117（题干含「如图」，图在原卷上、没重画）就是这么混过去的。
       *   现在**如实登记**：题干.html 里真的有 <svg> 才算内联；
       *   否则看有没有**题图.jpg**（按 figBbox 单独裁的纯图）；
       *   连它也没有 ⇒ need=false 并写明"需人工补图"。
       *   ⚠ kind 必须落在配图门禁认识的取值里（svg | jpg | none）——
       *   写门禁不认识的 kind，门禁就查不出资产 ⇒ 又一次失明。
       *   登记与实际资产一致 ⇒ 配图门禁才有牙齿。 */
      const stemHasSvg = /<svg[\s>]/i.test(String(c.stemHtml || '')) || /<svg[\s>]/i.test(fs.readFileSync(path.join(abs, '题干.html'), 'utf8'));
      const hasFigFile = figCropped || fs.existsSync(path.join(abs, '题图.jpg'));
      const figNeed = !!c.hasFigure;
      const figKind = stemHasSvg ? 'svg' : (hasFigFile ? 'jpg' : 'none');
      const figRef = stemHasSvg ? '题干.html 内联 SVG' : (hasFigFile ? '题图.jpg' : '');
      figs.push({
        card: student + '|' + id, need: figNeed && (stemHasSvg || hasFigFile), kind: figKind,
        ref: figRef,
        note: c.notes || (stemHasSvg ? '题干含图，随题干.html 内联印刷'
          : hasFigFile ? '题图单独裁出（题图.jpg，只含图、不含孩子的作答与红笔）'
            : '题干提到图，但**既没内联也没裁到题图** —— 需人工补图'),
        by: '录题入库:' + taskId, date: today(),
      });
      if (c.answerMode) {
        answers.push({ card: student + '|' + id, mode: c.answerMode, slots: Array.isArray(c.answerSlots) ? c.answerSlots : [], scope: c.answerScope || 'full' });
      }
      made.push({ id, dir: dn, cropped: !!cropped });
    }

    /* 写索引（原子写） */
    tgt.idx.updatedAt = today();
    tx.writeJson(tgt.idxFile, tgt.idx, { backup: !DRY, newline: true });   // --dry 不留备份件（真预演 = 库里零新增）

    /* 把回传的 cards 写回任务记录（让"确认"确认的是真东西） */
    const tj = JSON.parse(fs.readFileSync(taskFile(taskId), 'utf8'));
    tj.image = { ...task.image };          // 原图已落工作家，任务路径随同事务持久化
    tj.student = student;
    tj.subject = subj;
    tj.cards = cards;
    tj.pageSummary = result.pageSummary || null;
    tj.skipped = Array.isArray(result.skipped) ? result.skipped : [];
    tj.needsPageReview = pageReviewNeeded(task, result);
    delete tj.landedZeroAt;
    tj.landedAt = today();
    tj.landedAtIso = new Date().toISOString();
    tj.landedCardIds = made.map(m => m.id);
    tj.landedDigest = digest;              /* 幂等锚：同一份内容重跑 ⇒ 同一个摘要 ⇒ 跳过 */
    tx.writeJson(taskFile(taskId), tj, { indent: 1 });

    if (DRY) {
      const r = tx.rollback();
      tx = null;
      if (r && r.failed && r.failed.length) {
        console.error('✖ --dry 预演后回滚未完成（事务日志已保留，下次取锁会重试）：' + r.failed.join('；'));
        return 1;
      }
      console.log('--dry：已预演 ' + made.length + ' 张卡（' + made.map(m => m.id).join('、') + '），已整体回滚，库未改动');
      return 0;
    }
    tx.commit();
    tx = null;

    return finishLanding(tj, digest, student, subj, made, figs, answers);
  } catch (e) {
    if (tx) {
      const r = tx.rollback();
      if (r && (r.restored || r.removed)) console.error('[事务] 入库失败，已整体回滚（恢复 ' + r.restored + '、删除 ' + r.removed + '）');
    }
    throw e;
  } finally {
    release();
  }
}

/* ───────────────── 入口 ─────────────────
 * ★ 2026-11-22：入口加 IS_ENTRY 守卫（与 _题干门禁.mjs 同款）——判据⑨分数保真收敛后，
 *   回归用例需要 import 本文件拿 checkFractionsStacked 等导出；原先顶层直接跑 CLI，
 *   被 import 时会拿调用方的 argv 打印用法并 process.exit（实测：测试一 import 就被退出码打断）。 */
import { fileURLToPath } from 'node:url';
const IS_ENTRY = (() => {
  try {
    const self = fileURLToPath(import.meta.url);
    const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
    return !!entry && path.resolve(self) === entry;
  } catch { return false; }
})();
const HELP = [
  '拾光小册 · 录题入库',
  '',
  '用法：',
  '  node src\\tools\\_录题入库.mjs 入库 <taskId> --file <cards.json> --student <学生化名> [--subject <学科>] [--note <备注>]',
  '  node src\\tools\\_录题入库.mjs 改卡 <卡号> --file <cards.json> [--student <学生化名>] [--subject <学科>]',
  '',
  '入库前置条件（缺一不可，程序不替你做）：',
  '  · 任务记录存在且**已人工确认**（第三层，契约 §四）',
  '  · 回传 JSON 的信封 taskId / imageSha256 与任务记录一致（第二层）',
  '  · 每张卡的 sourceImageSha256 等于任务记录的原图 sha',
  '  · 学生存在（学科不用先建：新学生录第一张卡时，该学科的节点与目录会自动长出来）',
  '',
  '改卡（2026-11-05 新增）：重写**已在库**那一张的题干/裁图/记录，',
  '  索引条目**原地更新**（不删行、不换号），**复习状态原样保留**。',
  '  一次只改一张；--dry 预览。',
  '',
  '通用参数：--data <库根>（与其它工具同口径）｜--json 输出机器可读｜--dry 预览',
  '退出码：0 成功 · 1 前置不通过/门禁未过 · 2 用法错/任务不存在 · 3 与任务不匹配',
];

let code = 0;
if (IS_ENTRY) switch (cmd) {
  case '入库': code = cmdLand(); break;
  case '改卡': code = cmdFix(); break;
  case '':
  case '--help':
  case '-h':
  case 'help':
    console.log(HELP.join('\n'));
    code = 0;
    break;
  default:
    console.error('未知动作：' + cmd);
    console.error(HELP.join('\n'));
    code = 2;
}
if (IS_ENTRY) process.exit(code);
