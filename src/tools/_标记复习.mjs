#!/usr/bin/env node
/**
 * 错题本·复习台账工具（v1.7）—— 复习状态唯一写入入口
 *
 * 闭环：组卷入账 →(打印给孩子)→ 纸质重做 →(拍照回传)→ 批改回录 → 状态自动流转 → 连对2次已掌握 → 归档出池
 * 铁律（专业错题系统通行做法）：
 *   1) 错题只改状态、永不删行（主表 _索引.json + 明细 reviews[]，批次另存 _组卷台账.json）；
 *   2) 单次做对不算掌握（防蒙对）——连对 2 次才「已掌握」；
 *   3) 重做再错 → 错误次数 +1、连对清零、建议复习日回到最短档 1 天；
 *   4) nextDue 仅为「建议复习日」（1→3→7→15→30→60→90），不排期、不推送（a2 精神不变）。
 *   5) 【盲解准入·v1.8 铁律】所有错题必须先盲解一次、结果与录入 answer 一致（blindStatus
 *      已通过/已修正）才准进组卷池——录入者自证有盲区，解题视角才能抓出转录错误。
 *      工具：_盲解复核.mjs（清稿/录入/批量/状态/门禁）；本文件负责在组卷口做硬门禁。
 *
 * 用法（node _标记复习.mjs <动作> [参数]）：
 *   组卷  --student 学生B --ids M0001,M0006 [--subject 数学] [--date 2026-10-06] [--title 卷名] [--note 备注]
 *        [--interleave] [--leech-at N] [--session 稳定会话ID]
 *        （屏幕复习按最终题序传 --session，不能与 --interleave 同用；重试复用同一批次。）
 *        （v2.7：**默认只记账、不重排**——印刷顺序的唯一权威是调用方给出的 ids 顺序，
 *          台账 items 必须与印出来的卷面逐题一致：孩子按卷面做、家长按答案册批、回录按台账显示，
 *          三处顺序一旦各说各话，批改结果就会贴到别的题上（2026-10-15 P20261015-01 实测事故）。
 *          要工具代为交错排卷（Rohrer 2020，相邻两题不同族考点，d=0.83）须显式加 --interleave，
 *          仅限「ids 顺序尚未印成卷」的纯 CLI 场景；v2 桌面版从 v2.7 起界面洗牌后必须传此开关关闭。）；
 *          错误次数 ≥ --leech-at（默认 4）的题会额外提示「拆卡/补前置知识卡/标记题目问题」三选一）
 *   批改  --paper P20261006-01 --results "M0001=对,M0006=错,M0011=半对" [--date 2026-10-08] [--note 备注] [--by 家长|孩子|AI辅助]
 *   突击  --student 学生B --subject 数学 --session 稳定会话ID --results "M0001=对,M0006=错" [--date 日期] [--by 家长|孩子|AI辅助] [--note 备注] [--json] [--dry]
 *   撤突击 --paper C20261006-01 [--date 日期] [--by 家长|孩子|AI辅助] [--note 备注] [--json] [--dry]
 *   突击记录 [--student 学生B] [--subject 数学] [--paper C20261006-01] [--session 会话ID] [--json]
 *         （独立事件账；不改普通复习、掌握度或长期统计。突击动作不接受 --refresh / --force。）
 *   撤批  --paper P20261006-01
 *         （撤销整卷：批次从台账移除，卷上题目恢复**未组卷**——未批改的直接回池；
 *          已批改的把该卷判分流水一并回滚、错误次数回退、连对/建议复习日按剩余记录重算。
 *          批次号只增不复用：撤掉的号由 ledger.paperSeq 水印记住，新卷不会拿到同一个号）
 *   归档  --student 学生B --ids M0004 [--force] [--reason 归档原因] [--at 归档日期]
 *         （--reason 默认「已掌握沉淀」；对**已归档**条目再跑一次 = 就地补注日期/原因，不重判连对）
 *   撤归档 --student 学生A --ids Y0006 [--to 已掌握|未复习|...] [--note 理由] [--dry]
 *         （归档不是单向门：撤回归档按复习记录回到自然状态，留痕写 unarchiveAt/unarchiveNote，不污染 reviews/连对）
 *   迁移  （幂等：给老索引补齐 v1.7 复习字段并重排 JSON）⚠️ 会重写索引
 *   状态  [--student 学生B]                              （只读：不写任何文件）
 *   准入  [--student 学生B]                              （只读：哪张卡进不了组卷池、卡在哪道门禁）
 *   同步  --file %USERPROFILE%\Downloads\ctb-sync-20261006.json   （合并首页导出的待同步包）
 *   任意动作加 --refresh 完成后自动重建状态包（生成状态.mjs）
 */
import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
/* ★ 2026-12-01（T3）：子进程**强制超时 + 杀进程树**（原先三道门禁与 `--refresh` 的 spawnSync
   全都没有 timeout ⇒ 子进程卡住 = 永久挂死，既不报错也不放行）。
   口径与档位见 `_子进程超时.mjs`（零副作用共享模块）。 */
import { spawnSyncWithTimeout, TIMEOUT } from './_子进程超时.mjs';
import { fileURLToPath } from 'url';
import { libraryRoot, toolPath } from './_库根.mjs';
import { readJsonStrict, writeJsonAtomic, acquireLibLock, openTransaction, writeIndexGuarded } from './_安全写.mjs';
import { parseArgs, COMMON_VALUE_FLAGS } from './_参数.mjs';
import { indexFiles } from './_题库发现.mjs';
/* ★ 2026-11-12（审计 F04）：`answerSource` 取值契约的唯一真源（原先三处各一份 + 两种语义）。 */
import { isAcceptableSource, isRetiredSource } from './_来源.mjs';
import { blindAnswerFingerprint, markAnswerChange } from './_盲解答案.mjs';
/* ★ 2026-11-29：红字归一化收敛到 `_红字冲突.mjs`（唯一真源）。 */
import { normInk } from './_红字冲突.mjs';
/* ★ 2026-11-29：真冲突判据（唯一真源）——「假阳性清理」动作与它同口径。 */
import { isRealInkConflict } from './_红字冲突.mjs';
/* ★ 2026-11-13（批次 4 / 后接 Elo）：难度在线估计（零副作用纯函数）。 */
import { recordEloResult, removeEloPaper, replayElo, resolveEloCard } from './_难度.mjs';
import { reviewAdmissionBlocks } from './_复核队列.mjs';
import { loadSameQuestionContext, sameQuestionCheck, cardDirOf } from './_题图同题.mjs';
import { CRAM_VERSION, cramLogPath, loadCramLog, cramBatches, parseCramResults, planCramRecord, planCramUndo } from './_突击练习.mjs';

/* ══════════════════════════════════════════════════════════════════════════
   ★ 2026-11-14（方案批次 4-1，调研 Top10-2 Anki revlog）：**追加式复习日志**。
   为什么：`reviews[]` 是"每卡当前状态"（会被 capReviews 裁剪、被撤批回滚），
   而一切事后分析（FSRS 影子评估、统计、审计）需要的是**不可变的流水**——
   Anki 用 revlog 表承载这个角色（官方手册 Statistics·Manual Analysis）。
   落点：`<库根>\_复习日志\revlog-<YYYYMM>.jsonl`（按月分卷，只增不改；撤批**不删行**，
   而是落一行 `type=undo` 反向记录——与"错题只改状态、永不删行"同一哲学）。
   行契约（一个 JSON 一行）：
     ts            ISO 时间戳（写日志的时刻）
     cardId        卡号
     student       学生（冗余落行：跨学生统计时不必反查索引）
     paperId       批次号（manual/undo 也各有着落）
     rating        对=1 半对=2 错=3（Anki Again/Hard/Good 的本地化映射，Good/Easy 不分——判分只有三档）
     result        原值（对/半对/错；冗余，方便人读）
     intervalBefore/intervalAfter   本次判分前后的建议复习间隔（天；intervalAfter=intervalOf 的新值）
     dueBefore/dueAfter             本次判分前后的 nextDue（ISO 日期）
     errorCountBefore/After        错误次数前后
     type          normal（组卷批改）| manual（外部练习登记/手工标记）| undo（撤批反向）
     by            家长|孩子|AI辅助|''（与 reviews[].by 同口径）
   写法：fs.appendFileSync 一行即落盘（崩溃最多丢半行——行以 \n 结尾判完整性，
   半行由 revlog 读取方按"最后一行 JSON.parse 失败即忽略并提示"处理）。
   不走 _安全写 事务：append-only 文件没有"旧内容被写坏"的回滚需求，
   且事务锁与组卷/批改共用同一把（见下 openTransaction 的调用点）——不新增锁序。
   ══════════════════════════════════════════════════════════════════════════ */
const REVLOG_DIR = () => path.join(ROOT, '_复习日志');
/* ★ 2026-11-23（审计 D-07 · P1）：revlog 行**先攒后写**——在事务 commit 之后统一追加。
   修前判分循环里当场 appendFileSync：批改中途失败 ⇒ process.on('exit') 把台账/索引整体回滚，
   但 revlog 的行**不会**被撤销（append 无法回滚）⇒ 日志记下了没发生的批改（假账）。
   现在动作全程只往 PENDING_REVLOG 攒行，commitTx() 成功后才 flush；
   回滚路径（throw / exit）PENDING 直接丢弃 ⇒ 日志与真源一致。
   撤批的 undo 行同理（1072 附近的调用点已改为推入队列）。 */
let PENDING_REVLOG = [];
function revlogAppend(entry) {
  PENDING_REVLOG.push(entry);
  return null;
}
function flushRevlog() {
  const rows = PENDING_REVLOG; PENDING_REVLOG = [];
  for (const entry of rows) {
    try {
      const dir = REVLOG_DIR();
      fs.mkdirSync(dir, { recursive: true });
      const month = String(entry.ts).slice(0, 10).replace(/-/g, '').slice(0, 6);
      const file = path.join(dir, 'revlog-' + month + '.jsonl');
      fs.appendFileSync(file, JSON.stringify(entry) + '\n', 'utf8');
    } catch (e) {
      /* 日志失败不阻断主流程（批改是主账，revlog 是旁路账）——但要响亮：静默丢行=假账 */
      console.error('⚠ 复习日志（revlog）写入失败（批改本身已落库，不受影响）：' + e.message);
    }
  }
}
/** 从索引条目取 revlog 需要的 before 快照（判分前调） */
function revlogBeforeOf(it) {
  const revs = revsOf(it);
  const last = revs.length ? revs[revs.length - 1] : null;
  return {
    intervalBefore: last ? intervalOf(last.result, passStreak(revs)) : null,
    dueBefore: it.nextDue || '',
    errorCountBefore: num(it.errorCount),
  };
}

/* ★ 2026-10-23 程序与数据分家：ROOT 现在是**用户库根**，不再是"本脚本所在目录"。
   兄弟工具一律用 toolPath(...)，见 _库根.mjs。 */
const ROOT = libraryRoot();
const LEDGER = path.join(ROOT, '_组卷台账.json');
const LADDER = [1, 3, 7, 15, 30, 60, 90];
const OK_RES = ['对', '半对', '错'];

const argv = process.argv.slice(2);
/* ★ 2026-11-04（外部复核实测 F06/N2）：参数解析迁移到**唯一实现** `_参数.mjs`。
   本文件原先自抄一份"下一个参数像不像 flag 决定它是不是值"的解析器 ⇒
   `组卷 --student 学生甲 --ids C0101 --note --force` 会把 `--force` 解析成**开关**，
   盲解 / 答案来源 / 作答契约 / 防重复印卷四道门禁全被绕过 —— 而 CHANGELOG 2026.11.04.01
   声称本文件已迁移，实际 blob 零改动（MUSE 复核抓到的漏提交）。现在补上。
   带值 flag 清单 = COMMON_VALUE_FLAGS（student/ids/note/date/at/paper/results/to/title/
   subject/no-repeat-days/leech-at… 都在其中）；force/dry/json/refresh/interleave 是布尔，
   绝不能进带值表（会把下一个 flag 吃掉 —— 见 _参数.mjs 头部注释的 auto/apply 教训）。 */
/* ★ 2026-11-05（合并评审 P2-2）：本工具管组卷门禁，进严格模式 —— 拼错的 flag（如 --dryy）当场报错，
   不再静默丢弃后真写盘。布尔开关清单与 opt.* 用法、壳的 mark 映射（CTBShellV2.cs op: mark）逐一核对过。 */
const { action, opt, positional } = parseArgs(argv, {
  valueFlags: [...COMMON_VALUE_FLAGS, 'review-task', 'review-token', 'review-revision', 'session'],
  boolFlags: ['force', 'dry', 'json', 'refresh', 'interleave', 'no-interleave', 'help', 'h'],
});
const dstr = x => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;  // 本地日期，勿用 toISOString（UTC+8 会倒退一天）
const today = () => dstr(new Date());
/* ★ 2026-11-04（外部复核实测 F02/High1）：日期唯一校验（三条判据缺一不可）——
   ① 形状 `YYYY-MM-DD`；② 是真实存在的那一天（2 月 30 日会被 JS Date 静默进位成 3 月 2 日，
   连 NaN 检查都抓不住）；③ 往返一致（防任何进位）。
   修前 `addDays` 直接 `new Date(d+'T00:00:00')` 拼串：`2026-13-45 + 7 天 = NaN-NaN-NaN`，
   `2026-02-30 + 1 = 2026-03-03`，**工具不报错**。这类卡在前端 model.js 被判 baddate，
   不进到期池、不进 KPI、不进侧栏角标 ⇒ 在复习流里彻底失踪。
   非法一律 throw ⇒ 本工具的 exit 钩子把事务整体回滚，真源不留半截状态。 */
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function validDate(d, what) {
  const s = String(d === undefined || d === null ? '' : d).trim();
  if (!DATE_RE.test(s)) {
    throw new Error('日期不合法（' + (what || 'date') + '）：' + JSON.stringify(s) +
      '。要求 YYYY-MM-DD 且是真实存在的那一天（非法示例：2026-13-45、2026-02-30）。本次动作已中止，未写任何文件。');
  }
  const [y, m, dd] = s.split('-').map(Number);
  const x = new Date(y, m - 1, dd);
  if (x.getFullYear() !== y || x.getMonth() !== m - 1 || x.getDate() !== dd) {
    throw new Error('日期不存在（' + (what || 'date') + '）：' + s +
      '（JS Date 会把它静默进位，必须在这里拒绝）。本次动作已中止，未写任何文件。');
  }
  return s;
}
const addDays = (d, n) => {
  const s = validDate(d, 'addDays 输入日期');
  const [y, m, dd] = s.split('-').map(Number);
  const x = new Date(y, m - 1, dd);
  x.setDate(x.getDate() + n);
  return dstr(x);
};
const num = v => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : 0; };

/* ⚠ 2026-10-10（BUG-01/02）：这两处原先直接 fs.writeFileSync / JSON.parse。
   写：`open(path,'w')` 会先把文件截断成 0 字节，写一半被杀就留半截 JSON——
      而 _索引.json 是题库唯一真源（202 张卡的题面/答案/错因/复习流水都在里面，不可再生）。
   读：解析失败会抛（响亮，尚可），但形状"合法却不对"时上层会当我以为是空的。
   统一改走 _安全写.mjs：原子替换 + 写前备份；形状守卫一律响亮拒绝。 */
function readJson(p) { return readJsonStrict(p, { label: path.basename(p) }); }
/* ★ 2026-10-30（外部审计 D01/D02）：写盘不再是"各自 writeJsonAtomic 覆盖"。
   ① 进程一进来就取**跨进程写锁**（壳 / HTTP 服务端 / 命令行共用同一把，见 _安全写.mjs）；
      —— 取不到就等，等不到就响错退出，绝不在别人写到一半时插进去覆盖。
   ② 多文件动作（批改 / 撤批 / 组卷 / 归档）在锁内开**事务**：任一文件写失败或进程被杀，
      下次启动把这一批文件整体退回原样。单文件原子写只保证"文件不半截"，
      救不了"台账已改、索引没动"这种跨文件半截状态（审计 D01 的故障窗口就在这）。
   未加 --dry 的动作都算写（--dry 也要取锁：读的时候不能有人正在改）。 */
const ACTION_LABEL = '_标记复习 ' + (action || '');
const releaseLock = acquireLibLock(ROOT, { label: ACTION_LABEL });
let TX = null;                                   // 惰性开启：只有真要写时才建事务
function tx() { return TX || (TX = openTransaction(ROOT, { label: ACTION_LABEL })); }
function commitTx() { if (TX) { TX.commit(); TX = null; } }
/* 收尾（正常结束 / 异常 / process.exit 都走这里）：没提交的事务一律回滚，然后放锁。
   为什么挂 exit 而不是 try/catch：本文件有 7 处 `process.exit(2)`（门禁拦截）和大量
   `throw`（真源异常），把每一处都包一遍既容易漏、又会改变既有退出码语义。
   `exit` 钩子是唯一"每条退出路径都会经过"的地方。 */
process.on('exit', () => {
  if (TX) {
    const r = TX.rollback(); TX = null;
    if (r && (r.restored || r.removed)) {
      console.error('[事务] 本次动作未完成，已整体回滚（恢复 ' + r.restored + ' 个、删除 ' + r.removed + ' 个新建文件）：真源没有被改成半截状态，请重做一次');
    }
  }
  releaseLock();
});
/* 事务化写：首次写某个文件前先留档，整个动作提交时才真正"生效"。 */
function writeJson(p, o) { return tx().writeJson(p, o, { backup: true }); }
/* ★ 2026-12-01（T3）：门禁子进程统一入口 —— **强制超时 + 超时杀整棵进程树 + 响亮失败**。
   原先三处 `spawnSync` 都**没有 timeout** ⇒ 门禁子进程卡住 = 永久挂死（既不报错也不放行）。
   超时不是"静默返回空"：本函数把超时**当成取不到结果**⇒ 走下面"结果不可用 ⇒ 拦下"的既有分支
   （那道分支本来就写着"取不到就不放行"），并把原因打印出来。
   @returns {{ok:boolean, stdout:string, reason:string, status?:number|null}} */
function runGateTool(toolName, args, timeoutMs = TIMEOUT.GATE) {
  const r = spawnSyncWithTimeout(process.execPath, [toolPath(toolName), ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }, timeoutMs);
  if (r.timedOut) {
    console.error('✖ 门禁子进程超时（' + timeoutMs + 'ms，已杀整棵进程树）：' + toolName + ' ' + args.join(' '));
    console.error('  → 这道门禁负责拦「题干被改过却没重盲解」等真实缺陷；**取不到就不放行**（静默降级正是 2026-10-10 修掉的 bug）。');
    console.error('  → 机器卡住/负载高时先重跑一次 `node ' + toolName + ' ' + args.join(' ') + '` 看真实原因。');
    return { ok: false, stdout: '', reason: r.reason };
  }
  return { ok: true, stdout: r.stdout, reason: '', status: r.status };
}
/* 全库门禁 exit 1 仍可提供逐卡结论。指纹有效也可能缺图形层或台账不符。
   仅把能定位到本次字典键的问题归到该卡，其余错误不能解释成“其他卡的事”。 */
function blindAdmission() {
  /* 新建学生但尚无题卡是合法状态：空库也必须能生成状态包。
     只有在库里没有任何卡时才显式允许盲解门禁空集；一旦有卡仍由门禁自身判空并 fail-closed，
     防止筛选/发现错误把非空题库伪装成空集。 */
  const hasCards = indexFiles(ROOT).some(file => itemsOf(readIndex(file)).length > 0);
  const args = ['门禁', '--json'];
  if (!hasCards) args.push('--allow-empty');
  const run = runGateTool('_盲解复核.mjs', args);
  let gate;
  try {
    if (run.ok) {
      /* 防御性兼容：机器输出若有诊断行，取末尾独立 JSON 对象行；不能把人读行
         与 envelope 粘在一起直接 parse，也不能解析失败后退化为空表放行。 */
      const jsonLine = String(run.stdout || '').trim().split(/\r?\n/).reverse()
        .map(line => line.trim()).find(line => line.startsWith('{') && line.endsWith('}'));
      if (jsonLine) gate = JSON.parse(jsonLine);
    }
  } catch { /* 下方统一拒绝 */ }
  const fail = () => {
    console.error('✖ 盲解指纹新鲜度不可用（_盲解复核.mjs 门禁 --json 结果缺失、矛盾或含无法定位的问题），拒绝放行。');
    process.exit(2);
  };
  if (!gate || gate.action !== '门禁' || !gate.cards || typeof gate.cards !== 'object' || Array.isArray(gate.cards) ||
      !Array.isArray(gate.problems) || gate.ok !== (gate.problems.length === 0) || run.status !== (gate.ok ? 0 : 1)) fail();
  const blocked = new Map();
  for (const problem of gate.problems) {
    const parts = typeof problem === 'string' && /^(.+\|[^|\[\]]+)\[([^\[\]]+)\]$/.exec(problem);
    if (!parts || !Object.hasOwn(gate.cards, parts[1])) fail();
    const [, key, reason] = parts;
    blocked.set(key, blocked.has(key) ? blocked.get(key) + '；' + reason : reason);
  }
  return key => {
    const fresh = gate.cards[key];
    if (fresh !== '有效') return '盲解指纹未通过：' + (fresh || '缺少新鲜度记录');
    return blocked.has(key) ? '盲解门禁未通过：' + blocked.get(key) : '';
  };
}
/* 索引有两种合法形态：学科级 j.items[] 或学生级 j.subjects{学科:{items[]}}。
   形状守卫必须挡住"合法 JSON 但两种都不是"的情况——例如被 PowerShell ConvertFrom/To-Json
   往返成 {items:{value:[…]}}：那种情况下 itemsOf() 会一条都取不到，202 张卡**还在文件里但谁都看不见**，
   而 refreshAll 还会照样重写该文件、并把这种"看不见"固化下去。 */
const IDX_SHAPE = j => Array.isArray(j.items) || (!!j.subjects && typeof j.subjects === 'object' && !Array.isArray(j.subjects));
function readIndex(p) { return readJsonStrict(p, { shape: IDX_SHAPE, what: 'items 数组或 subjects 对象', label: path.basename(p) }); }

/** 递归找 _索引.json（跳过工作/收件箱目录） */
/* 2026-11-12（审计 F05）：本函数已收敛到 `_题库发现.mjs`（零副作用共享模块）。
   原先 8 个工具各抄一份，实测 3 种实现（本文件那份与 SB 口径不同）⇒ 改一处漏一处且各自测试全绿。 */

/** 索引 → [{item, subject}]，兼容学生级(subjects)与学科级(items)两种形态 */
function itemsOf(j) {
  const out = [];
  if (Array.isArray(j.items)) for (const it of j.items) out.push({ item: it, subject: j.subject || '' });
  if (j.subjects) for (const [name, v] of Object.entries(j.subjects)) for (const it of (v.items || [])) out.push({ item: it, subject: name });
  return out;
}

function validLedgerShape(ledger) {
  if (!ledger || typeof ledger !== 'object' || Array.isArray(ledger) || !Array.isArray(ledger.batches)) return false;
  const papers = new Set(), sessions = new Set();
  if (ledger.revokedSessions !== undefined) {
    if (!Array.isArray(ledger.revokedSessions)) return false;
    for (const id of ledger.revokedSessions) {
      if (!validPaperSession(id) || sessions.has(id)) return false;
      sessions.add(id);
    }
  }
  return ledger.batches.every((b) => {
    if (!b || typeof b !== 'object' || Array.isArray(b)) return false;
    /* 台账键直接参与防重复比较；只用 trim() 验非空却保留原值，会让
       " 学生名 " / " M0001 " 通过形状检查、随后又匹配不到规范卡键。拒绝非规范空白，
       不在读取时静默改写历史真源。 */
    if (typeof b.paperId !== 'string' || !b.paperId.trim() || b.paperId !== b.paperId.trim()) return false;
    if (papers.has(b.paperId)) return false;
    papers.add(b.paperId);
    if (b.sessionId !== undefined) {
      if (!validPaperSession(b.sessionId) || sessions.has(b.sessionId)) return false;
      sessions.add(b.sessionId);
    }
    if (typeof b.student !== 'string' || !b.student.trim() || b.student !== b.student.trim()) return false;
    if (typeof b.date !== 'string') return false;
    try { if (validDate(b.date, '组卷台账批次 date') !== b.date) return false; } catch { return false; }
    return Array.isArray(b.items) && b.items.length > 0 && b.items.every((id) =>
      typeof id === 'string' && !!id.trim() && id === id.trim());
  });
}

function validPaperSession(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= 4096 && id === id.trim() && !/[\u0000-\u001f]/.test(id);
}
/* 卷面位置有意义：学生、学科、题号和顺序必须一致。跨日重试组卷时日期是提交日，不能作为幂等键。 */
function samePaper(batch, student, subject, ids) {
  return batch.student === student && (batch.subject || '') === subject &&
    batch.items.length === ids.length && batch.items.every((id, i) => id === ids[i]);
}

function loadLedger() {
  if (!fs.existsSync(LEDGER)) return { note: '组卷/复习批次台账：一批次=一次纸质重做卷；只改状态不删行。', batches: [] };
  /* 旧写法"形状不对就换成空台账"= 静默清空（BUG-02）。组卷台账记的是每次重做卷的批改结果，
     清空后所有在途批次消失 → 复习流水断链。所以形状异常必须响亮拒绝。
     重复印卷的硬门禁还依赖每批的 student/date/items；缺任何一个都会让历史悄悄退出比较窗口。 */
  return readJsonStrict(LEDGER, { shape: validLedgerShape, what: '含规范 student/date/paperId/items 的批次数组', label: '_组卷台账.json' });
}
function pendingMap(ledger) {
  const m = {};
  for (const b of ledger.batches) {
    if (b.status !== '待批改') continue;
    (m[b.student] || (m[b.student] = new Set()));
    for (const id of b.items || []) m[b.student].add(id);
  }
  return m;
}

/** ★ 2026-11-05（PR #13 复审 ③）：教师异议未裁决 ⇒ 不是合格的第二来源（组卷准入与组卷门禁同一判据，唯一实现在此）。
 *  teacherConflict 由 `_录题入库.mjs` 在"官方答案与老师红笔不一致、notes 交代了分歧"时挂上；
 *  只有 `异议裁决` 动作能把它标为已裁决（resolvedAt）。 */
const teacherConflictOpen = it => !!(it && it.teacherConflict && typeof it.teacherConflict === 'object' && !it.teacherConflict.resolvedAt);

/* ★ 2026-11-07（红字归属，用户裁定）：**卷面上的红字不一定是老师批的** ——
 *  可能是孩子自己订正的、家长订改的、同学互批的。红字**单独不能当权威答案**。
 *
 *  修前：`SRC_PREFIX_OK` 把「老师定案」和「独立判卷」「官方答案」并列，当成"非红笔第二来源" ——
 *  那正是这个误解的代码形态：老师定案**就是**红笔来源。
 *
 *  修后（口径）：
 *    · `独立判卷` / `官方答案` ⇒ 红笔之外的第二来源，合格。
 *    · `红笔订正+官方答案页核对` ⇒ 红笔 + 官方答案页双源，合格。
 *    · `老师定案` ⇒ **红字来源**，单靠自己不合格。要成立须满足其一：
 *        ① 红字确系老师所写（`inkAttribution === '老师'`）且原文落库（`teacherAnswer` 非空）；
 *        ② 这张卡的答案另有独立来源（双路盲解已验证）—— 此时答案本身站得住，
 *           「老师定案」这个标签不严谨，但不该误伤一张答案已被独立验证过的卡。
 *    · `inkAttribution` 缺失 ⇒ **旧卡**：字段是本次才引入的，老卡没有。
 *      不误伤（它们的答案绝大多数已被盲解独立验证过），但如实报告"归属未记录"。
 *
 *  唯一实现（准入与组卷共用一份，避免两处口径漂移）。 */
/* ★ 2026-11-12（审计 F04）：取值契约与"合格性"判据已收敛到 `_来源.mjs`（原先本文件与
   `_盲解复核.mjs` 各抄一份，后者注释自己就写着"两处各抄一份必然漂移"）。
   本文件只保留"独立来源怎么证"（`blindVerified`），作为 `independentProof` 注入进去。 */
const blindVerified = it => ['已通过', '已修正'].includes(String((it && it.blindStatus) || ''));
const inkAttrOf = it => String((it && it.inkAttribution) || '').trim();
const inkHasText = it => typeof (it && it).teacherAnswer === 'string' && String(it.teacherAnswer).trim() !== '';
/** 答案归一化后比较（去空白、全半角归一）——与 `_录题入库.mjs` 同口径 */
const normAns = normInk;
/** 这张卡的答案是不是"红字"本身（answer 与红字原文一致 ⇒ 答案只可能来自红字） */
const answerIsRedInk = it => inkHasText(it) && normAns(it.teacherAnswer) === normAns(it.answer);
/** 答案来源门禁（2026-11-07 **第二次收紧**后的唯一口径）
 *
 *  ⚠ 用户同日**再次强调**：不是"归属不明"的问题，是"红字本身就不行" ——
 *  **卷面红字绝大部分不是老师批的**（孩子自己批改/订正、同学互批、家长帮批），
 *  红字**只能起普通参考价值**，**根本不可以成为定案标准**。
 *  ⇒ 因此「老师定案」**即使确认是老师写的**，也不能单独确立答案：
 *    老师也可能照着错题本抄、也可能批漏、也可能只写了个提示。
 *    「老师定案」不是"答案权威等级"，只是**批改痕迹的来源**。
 *
 *  口径：
 *    · 「独立判卷」/「官方答案」 ⇒ 与红笔无关的独立来源，合格。
 *    · 「红笔订正+官方答案页核对」 ⇒ **权威性来自官方答案页**（红笔只是对照片），双源，合格。
 *    · 「老师定案」⇒ 红字来源，**单靠自己一律不合格**；
 *        只有当答案另有与红笔无关的独立来源（双路盲解已验证）时才放行 ——
 *        放行理由是"答案本身站得住"，**不是**"老师写的所以对"。
 *
 *  `inkAttribution` 的作用已从"决定红字能否作权威"**降级**为"如实记录红字是谁写的"
 *  （供人看、供追责），**不再参与答案权威性判定**。 */
function answerSourceOk(it) {
  const s = String((it && it.answerSource) || '').trim();
  if (!s) return false;
  /* 合格性判据 → `_来源.mjs`（唯一真源）；本文件只提供"独立来源怎么证"。 */
  return isAcceptableSource(s, { independentProof: blindVerified(it) });
}
/** 为什么不合格（给人看的理由；合格返回空串） */
function answerSourceWhy(it) {
  const s = String((it && it.answerSource) || '').trim();
  if (!s) return '缺第二来源：answerSource 字段为空';
  if (answerSourceOk(it)) return '';
  if (isRetiredSource(s)) {
    if (answerIsRedInk(it)) return '答案就是红字原文 —— 红字只作参考，不能作定案标准（即使确认是老师写的也不成立）';
    return '答案来源=老师定案（红字来源），但该答案没有与红笔无关的独立来源（双路盲解未通过）';
  }
  return '缺第二来源：' + s;
}
const revsOf = it => (Array.isArray(it.reviews) ? it.reviews : []).filter(Boolean).sort((a, b) => String(a.date).localeCompare(String(b.date)));
function passStreak(revs) {
  let p = 0;
  for (let i = revs.length - 1; i >= 0; i--) { if (revs[i].result === '对') p++; else break; }
  return p;
}
/* ★ 2026-11-14（方案批次 4-5，掌握判定收敛·延迟连对）：两次"对"**相隔 ≥ 7 天** ⇒ 掌握证据升级。
   依据（掌握度调研 D9-5 共存策略 + Anki 官方提醒"同一天内重复多次对长期记忆贡献有限"）：
   连对 2 次但都在同一天/隔一天，蒙对与照答案默写的成分大；真正的保持证据是**间隔后的再现**。
   判据：取最近两次 result==='对' 的日期差（≥7 天）⇒ delayedStreak=true。
   用法：最近一次仍答对时可作为额外掌握证据；最新答错/半对必须重新进入复习池。 */
function delayedPassPair(revs) {
  const passes = revs.filter(r => r && r.result === '对' && r.date).map(r => String(r.date)).sort();
  if (passes.length < 2) return false;
  const a = Date.parse(passes[passes.length - 2]), b = Date.parse(passes[passes.length - 1]);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  return (b - a) >= 7 * 24 * 3600 * 1000;
}
function derive(it, pending) {
  const revs = revsOf(it);
  const pass = passStreak(revs);
  const last = revs.length ? revs[revs.length - 1] : null;
  /* ★ 2026-11-14（批次 4-5）：掌握 = 连对 ≥2（旧语义，保持不变——存量兼容）
     **或** 连对恰好 1 且最近两次"对"（可跨失败）相隔 ≥7 天（新增的延迟证据升级）。
     语义澄清：旧判据"连对 2 次"在间隔 <7 天时保持原判定（已掌握的存量卡不降级）；
     delayedPassPair 提供的是**额外**升级通道（两次"对"中间可以夹失败——
     "7 天前对过一次、昨天错了、今天又对"同样构成间隔再现证据）。
     最新一次答错/半对会令连对归零，历史间隔证据不能覆盖本次失败。 */
  const mastery = pass >= 2 || (pass === 1 && delayedPassPair(revs));
  let rs;
  if (it.status === '已归档') rs = '已归档';
  else if (mastery) rs = '已掌握';
  else if (pending && pending.has(it.id)) rs = '复习中·待批改';
  else if (!last) rs = '未复习';
  else if (last.result === '对') rs = '已复习·通过';
  else if (last.result === '半对') rs = '已复习·半对';
  else rs = '已复习·再错';
  return { rs, count: revs.length, pass, lastDate: last ? last.date : '', lastResult: last ? last.result : '', delayed: delayedPassPair(revs) };
}
/** 把派生字段写回每个 item（幂等） */
function syncIndex(obj, pend) {
  const rows = [];
  const pending = pend[obj.student] || new Set();
  for (const { item, subject } of itemsOf(obj)) {
    if (!Array.isArray(item.reviews)) item.reviews = [];
    const d = derive(item, pending);
    item.reviewStatus = d.rs;
    item.reviewCount = d.count;
    item.passStreak = d.pass;
    item.lastReviewedAt = d.lastDate;
    if (item.nextDue === undefined) item.nextDue = '';
    if (item.errorCount === undefined) item.errorCount = 1;
    if (item.blindStatus === undefined || item.blindStatus === '') item.blindStatus = '未盲解';
    if (item.blindSolveAt === undefined) item.blindSolveAt = '';
    if (item.blindSolver === undefined) item.blindSolver = '';
    if (item.blindNote === undefined) item.blindNote = '';
    if (item.blindFingerprint === undefined) item.blindFingerprint = '';
    if (d.rs === '已掌握') { if (!item.masteredAt) item.masteredAt = today(); } else item.masteredAt = null;
    rows.push({ id: item.id, subject, status: d.rs, pass: d.pass, nextDue: item.nextDue, errors: item.errorCount });
  }
  return rows;
}
/**
 * 重算派生状态。
 * ⚠️ write=true 会**重写**每个 _索引.json（重排 JSON + 刷 updatedAt）——只有「迁移」「批改」「归档」「组卷」
 * 这类确实改状态的动作用；「状态」是只读查询，必须传 false（2026-10-06 修：原先两者共用会写库的分支，
 * 一条看似只读的 `状态` 命令会把全部索引重写一遍，多会话并行时可能覆盖别人的在途修改）。
 */
function refreshAll(ledger, write = true) {
  const pend = pendingMap(ledger);
  const res = [];
  for (const f of indexFiles(ROOT)) {
    const j = readIndex(f);
    const rows = syncIndex(j, pend);
    if (write) {
      j.updatedAt = today();
      /* ★ 2026-11-29：走**索引写守卫**（裁决痕迹单调性保护）。
         refreshAll 会**整体重写**每个索引 ⇒ 是"静默丢字段"的高危路径。
         守卫在这里的作用：若某个条目的裁决痕迹在这一轮里消失了 ⇒ **响亮拒绝**，
         而不是写出一份"卡面说已裁决、索引说未裁决"的索引。 */
      writeIndexGuarded(f, j, { write: writeJson, label: '_标记复习 refreshAll' });
    }
    res.push({ student: j.student, file: f, rows });
  }
  return res;
}
/* ⚠ 2026-10-25（英语卷入账实测）：学生可以按学科拆多个索引文件——
   （七年级-某学生\数学\_索引.json 与 七年级-某学生\英语\_索引.json 都写着同一个 student）。
   旧实现「取扫描到的第一个同名学生索引」永远命中字母序靠前的数学那份，于是一张英语卷
   必炸「库中不存在编号 E00xx」；前端 toast 又只留 stderr 尾部 400 字，用户看到的是一段
   没头没尾的裸堆栈（连"不存在编号"都没显示）。现在：同名学生的全部索引参与评分，
   按 ① --subject 命中（+100，兼容学生级 j.subjects[学科] 单文件形态）＋ ② 对 --ids 的覆盖数
   择优。只有一个索引或没给 prefer 时行为与旧版逐字节一致（单索引库零变化）。 */
function findIndexFile(student, prefer) {
  const all = [];
  for (const f of indexFiles(ROOT)) { const j = readIndex(f); if (j.student === student) all.push({ file: f, json: j }); }
  if (!all.length) throw new Error('找不到学生索引：' + student);
  if (all.length === 1 || !prefer) return all[0];
  const want = Array.isArray(prefer.ids) ? prefer.ids : [];
  let best = all[0], bestScore = -1;
  for (const x of all) {
    let s = 0;
    if (prefer.subject && (x.json.subject === prefer.subject ||
      (x.json.subjects && x.json.subjects[prefer.subject]))) s += 100;
    if (want.length) {
      const have = new Set(itemsOf(x.json).map(o => o.item.id));
      s += want.reduce((a, id) => a + (have.has(id) ? 1 : 0), 0);
    }
    if (s > bestScore) { bestScore = s; best = x; }
  }
  return best;
}
/* 批次是纸卷而非学科容器：同号候选必须靠全库唯一性或该卷真实 reviews 身份消歧，不能靠 batch.subject 猜。 */
function findBatchIndexFile(batch) {
  const all = [];
  for (const file of indexFiles(ROOT)) {
    const json = readIndex(file);
    if (json.student === batch.student) all.push({ file, json });
  }
  if (!all.length) throw new Error('找不到学生索引：' + batch.student);
  const selectedFiles = new Set();
  for (const id of (batch.items || [])) {
    const matches = all.flatMap(x => itemsOf(x.json).filter(row => row.item.id === id).map(row => ({ ...row, file: x.file })));
    if (matches.length > 1) {
      const byReview = matches.filter(row => Array.isArray(row.item.reviews) &&
        row.item.reviews.some(review => review && review.paper === batch.paperId));
      if (byReview.length !== 1) {
        throw new Error('批次卡片身份歧义：' + batch.paperId + ' 的卡号 ' + id + ' 在该学生多个学科/索引重复，且没有唯一 reviews 流水可确认身份；拒绝猜测');
      }
      selectedFiles.add(byReview[0].file);
    } else if (matches.length === 1) selectedFiles.add(matches[0].file);
  }
  if (selectedFiles.size > 1) throw new Error('批次 ' + batch.paperId + ' 的卡片身份分布在多个索引；当前批次无法作为一个索引事务处理：' + [...selectedFiles].join('、'));
  if (selectedFiles.size === 1) {
    const file = [...selectedFiles][0];
    return all.find(x => x.file === file);
  }
  return findIndexFile(batch.student, { subject: batch.subject, ids: batch.items });
}
function splitIds(s) { return String(s || '').split(/[,;\s]+/).map(x => x.trim().toUpperCase()).filter(Boolean); }

/* ★ 2026-12-22（用户报障「拾光小册居然不能录入对错」的根因）：
   **「卡已被撤出题库」不是「编号打错了」**，两者在批改里必须分开处置。

   现场（真库）：某学生 2026-12-20 那张 46 题的卷 `P20261220-01` 的 items 里有 `M0159`；
   该卡 2026-12-21 因「原卷第15题学生答对6，系截图误取第16题」被 `_撤卡.mjs` 撤卡留档
   （目录搬进 `_撤卡留档\`、索引条目移除）。第二天家长对着这张纸把整卷判完提交
   ⇒ actGrading 逐个 id 找卡，命中 M0159 时 `throw` ⇒ **事务整体回滚**：
   另外 45 道判好的题一道也没落库，界面只剩一段被截断的裸堆栈（`slice(-300)` 把
    `Error: 编号 M0159 不在 <学生> 库中` 那行切掉了）——用户看到的就是「不能录入对错」。

   判据（缺一不可；**宁可拒绝也不要静默吞**，因为"编号打错/索引选错"是硬错误）：
     ① 该批次**自己**记着这个 id 已撤出（`batch.withdrawn[id]`，由 `_撤卡.mjs` 撤卡时写入，
        批改首次发现时也会补写）；或
     ② `_撤卡留档\<留档目录>\_撤销记录.json` 里确有「该学生 + 该卡号」的撤销记录（历史数据兜底：
        2026-12-22 之前的撤卡没写批次标记，真库里 P20261015-01/P20261025-04/P20261107-07/
        P20261122-01/P20261122-03/P20261220-01 六个批次都是这种形态）。
   两条都拿不到证据 ⇒ 照旧响亮拒绝（`tests\neg-multi-index-grading.cjs` 与
   `tests\neg-paper-split-subject-index.cjs` 的「编号…不在库中」断言必须继续成立）。

   为什么**不能**从 `batch.items` 里删掉这张卡：items 是**印在纸上的题号**（卷面第 N 题），
   删一条会让后面所有题号整体前移，批改结果就贴到别的题上了（P20261015-01 实测事故的同一类）。 */
let WITHDRAWN_INDEX = null;
function withdrawnIndex() {
  if (WITHDRAWN_INDEX) return WITHDRAWN_INDEX;
  const m = new Map();
  const dir = path.join(ROOT, '_撤卡留档');
  let names = [];
  try { names = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name); }
  catch { names = []; }
  for (const name of names) {
    const rec = path.join(dir, name, '_撤销记录.json');
    let j;
    try { if (!fs.existsSync(rec)) continue; j = JSON.parse(fs.readFileSync(rec, 'utf8').replace(/^\uFEFF/, '')); }
    catch { continue; }   // 留档记录坏了不影响批改：拿不到证据 ⇒ 走响亮拒绝分支
    if (!j || typeof j !== 'object' || !j.cardId) continue;
    const student = String(j.student || '').trim();
    if (!student) continue;
    const key = student + '|' + String(j.cardId).trim().toUpperCase();
    if (!m.has(key)) m.set(key, { at: String(j.withdrawnAt || ''), reason: String(j.reason || ''), archive: name });
  }
  WITHDRAWN_INDEX = m;
  return m;
}
/** 这个 id 能否被证明「已撤出题库」？能 ⇒ 返回证据；不能 ⇒ null（调用方必须响亮拒绝）。 */
function withdrawnEvidence(batch, id) {
  const own = batch && batch.withdrawn && batch.withdrawn[id];
  if (own) return { at: String(own.at || ''), reason: String(own.reason || ''), source: 'batch' };
  const hit = withdrawnIndex().get(String((batch && batch.student) || '') + '|' + String(id).toUpperCase());
  if (hit) return { at: hit.at, reason: hit.reason, source: 'archive:' + hit.archive };
  return null;
}

/* ---------------- 动作 ---------------- */

/**
 * 间隔与建议复习日（**唯一实现**，供 actGrading 与 撤批 共用）。
 * 原先这段逻辑只写在 actGrading 里，于是 撤批 无从重算 → 见 BUG-20。
 */
function intervalOf(res, pass) {
  /* ⚠ 2026-10-11 修（实测抓到的方向缺陷）：旧实现是
       res === '错' ? 1 : res === '半对' ? 3 : LADDER[pass - 1]
     而 LADDER = [1,3,7,15,30,60,90] ⇒ **答对(pass=1) 只给 1 天，比"半对"的 3 天还短** ——
     答对反而更早被要求重做。方向反了。
     现在：错 1 天 ＜ 半对 3 天 ＜ 对 7 天（连对次数越多越久）。
     说明：连对 2 次即判「已掌握」退出组卷池（见 derive/passStreak），
     所以 LADDER_OK 后几档在正常流程里到不了 —— 那是**出池设计的边界**，不是死代码。
     LADDER 常量保留给文案/历史引用，判定统一走本函数。 */
  if (res === '错') return 1;
  if (res === '半对') return 3;
  const LADDER_OK = [7, 15, 30, 60, 90];
  return LADDER_OK[Math.min(Math.max(pass, 1), LADDER_OK.length) - 1];
}
/** 按"剩余复习记录"重算某卡的 nextDue（没有记录则清空）。撤批后必须调用，否则留着被撤批次的旧日期。
 *  ★ 2026-11-04（F02 侧记）：存量数据里可能躺着毒日期（历史写入过 `2026-13-45`）。
 *  修前这里直接 `addDays(last.date, …)` ⇒ 撤批会把毒日期重新毒化进 nextDue。
 *  现在对**已存的**日期先做同一条校验：非法就跳过重算并清空 nextDue（响亮提示），
 *  不让"撤一次批"变成"重新生成一遍毒日期"。 */
function recomputeNextDue(it, revs = revsOf(it)) {
  if (!revs.length) { it.nextDue = ''; return { pass: 0, interval: null }; }
  const last = revs[revs.length - 1];
  const pass = passStreak(revs);
  const interval = intervalOf(last.result, pass);
  try {
    it.nextDue = addDays(last.date, interval);
  } catch (e) {
    console.error('⚠ ' + it.id + ' 的复习记录里存着非法日期 ' + JSON.stringify(last.date) +
      '（历史遗留毒数据）：nextDue 已清空，请核对这条记录。原始报错：' + e.message);
    it.nextDue = '';
  }
  return { pass, interval: it.nextDue ? interval : null };
}

/* ★ 2026-11-04（外部复核实测 F08e）：reviews[] 上限。CHANGELOG 2026.11.04.01 声称
   "保留最近 50 条"但代码里从来没有 slice —— 文档与代码不符正是本轮的病根。
   口径：保留**最近 50 条所涉及的批次**，这些批次的记录全留 —— 所以是**软上限**，条数可能略超 50
   （2026-11-05 合并评审 P2-1 实测：55 条、某批次横跨第 50 条边界 ⇒ 输出 52 条）。
   为什么不做硬截断：撤批按 paper 匹配，只按条数裁可能把同批次的一部分裁掉，撤批时错误次数就回退不干净。
   上界：50 + 跨边界那一个批次在本卡上的条数（正常流程每卡每批次 1 条 ⇒ 恰好 50）；
   被裁掉的都是最旧的，对 passStreak / nextDue / errorCount 三条下游判定无影响。 */
const REVIEWS_KEEP = 50;
function capReviews(list) {
  const arr = (Array.isArray(list) ? list : []).filter(Boolean)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const papers = [...new Set(arr.slice(-REVIEWS_KEEP).map(r => r.paper))];
  return arr.filter(r => papers.includes(r.paper));
}
const REVIEWS_CAP_NOTE = '（reviews 超过 ' + REVIEWS_KEEP + ' 条：已裁掉最旧的批次；按批次整留，条数可能略超 ' + REVIEWS_KEEP + '）';

/* ★ 2026-11-13（批次 4 / UX-10「谁判的」）：把"这次是谁判的"记进复习流水。
   为什么：孩子模式下自评时，界面若暗示"判对就能少做"，就会诱导**挑好判的判对**（与 UX-11 同源）。
   记下"谁判的"之后，家长一眼能看出哪些记录是自评、自评的正确率是否异常偏高——
   这是**数据自证**，不是猜疑（判据摆在桌上，比"我觉得你在放水"好谈得多）。
   取值白名单：家长 / 孩子 / AI辅助 / 空串（未记）。**非法值拒收**：
   自由文本进来这一维就统计不了，与错因阶段维同一个道理。 */
const GRADERS = ['家长', '孩子', 'AI辅助', ''];
function byOf(v) {
  const s = String(v == null ? '' : v).trim();
  if (!GRADERS.includes(s)) {
    throw new Error('批改 --by 非法：' + JSON.stringify(v) + '（只能 家长 / 孩子 / AI辅助，或省略表示未记）');
  }
  return s;
}

/** 突击不走普通组卷写路径；只复用其准入裁判，不提供强制绕过。 */
function assertCramAdmission(batch) {
  const matches = new Map(batch.items.map(id => [id, []]));
  for (const f of indexFiles(ROOT)) {
    const j = readIndex(f);
    if (j.student !== batch.student) continue;
    for (const row of itemsOf(j)) if (matches.has(row.item.id)) matches.get(row.item.id).push(row);
  }
  const blocked = reviewAdmissionBlocks(ROOT, { student: batch.student });
  for (const id of batch.items) {
    const rows = matches.get(id);
    /* 三道已有门禁以 student|id 为键；同号跨科会覆盖结果，须在运行裁判前拒绝歧义。 */
    if (rows.length > 1) throw new Error('突击卡片身份歧义：' + batch.student + '|' + id + ' 在多个学科/索引重复；拒绝猜测');
    const row = rows.find(x => x.subject === batch.subject);
    if (!row) throw new Error('突击编号 ' + id + ' 不在 ' + batch.student + ' 的 ' + batch.subject + ' 库中');
    const it = row.item;
    /* 与前端 M.inBook / M.canGroup 同口径：只有明确「在册」才允许突击。
       已掌握、缺失、未知状态都不是可练池；不能把“不是已归档”误当成在册。 */
    if (it.status !== '在册') throw new Error('突击出库门禁：' + id + '[' + (it.status || '状态缺失') + ']，只有在册卡可突击');
    if (blocked.has(batch.student + '|' + id)) throw new Error('突击严谨复核门禁：' + id + '：' + blocked.get(batch.student + '|' + id));
    if (!blindVerified(it)) throw new Error('突击盲解门禁：' + id + '[' + (it.blindStatus || '未盲解') + ']');
    if (!answerSourceOk(it) || teacherConflictOpen(it)) throw new Error('突击答案来源门禁：' + id + '[' + (teacherConflictOpen(it) ? '教师异议待裁决' : answerSourceWhy(it)) + ']');
  }
  const gates = [['_盲解复核.mjs', '盲解指纹新鲜度'], ['_作答门禁.mjs', '作答契约'], ['_题干门禁.mjs', '题干']];
  for (const [tool, label] of gates) {
    const args = ['门禁', '--json'];
    if (tool === '_盲解复核.mjs') args.push('--student', batch.student, '--subject', batch.subject, '--ids', batch.items.join(','));
    const run = runGateTool(tool, args);
    let gate = null;
    try { if (run.ok) gate = JSON.parse(run.stdout.trim()); } catch { /* 下方失败即拒绝 */ }
    if (!gate || !gate.cards || typeof gate.cards !== 'object' || Array.isArray(gate.cards)) throw new Error('突击' + label + '门禁结果不可用，拒绝写入');
    for (const id of batch.items) {
      const key = batch.student + '|' + id, result = gate.cards[key];
      if (!Object.prototype.hasOwnProperty.call(gate.cards, key) || (tool === '_盲解复核.mjs' ? result !== '有效' : !result || result.ok !== true)) {
        throw new Error('突击' + label + '门禁拦截：' + key + '（结论无效或未检查到该卡）');
      }
    }
    /* 盲解还有双路/图形层等同卡 problems，不能只看新鲜度字符串。 */
    if (tool === '_盲解复核.mjs' && gate.ok !== true) throw new Error('突击盲解门禁拦截：' + JSON.stringify(gate.problems || []));
  }
}
function cramOptions(allowed) {
  if (positional.length) throw new Error(action + ' 不接受位置参数：' + positional.join(' ') + '；未写入突击记录');
  for (const key of Object.keys(opt)) if (!allowed.includes(key)) throw new Error(action + ' 不接受 --' + key + '；未写入突击记录');
}
function saveCramPlan(result) {
  if (!result.changed || opt.dry) return;
  tx().trackDir(path.dirname(cramLogPath(ROOT)));
  writeJson(cramLogPath(ROOT), result.log);
}
function printCramPlan(result) {
  const output = { ok: true, version: CRAM_VERSION, paperId: result.paperId, batch: result.batch,
    changed: result.changed && !opt.dry, idempotent: result.idempotent, dry: !!opt.dry };
  if (opt.json) console.log(JSON.stringify(output));
  else console.log((opt.dry ? '预览 ' : '') + (result.batch.status === '已撤销' ? '已撤销突击 ' : '已记录突击 ') + result.paperId +
    '（' + result.batch.student + ' · ' + result.batch.subject + ' · ' + result.batch.items.length + ' 题' + (result.idempotent ? ' · 幂等重试' : '') + '）');
}
function actGrading(paperId, resultsStr, date, note, by, ledgerBeforeSync = null) {
  /* ★ 2026-11-04（F02 纵深防御）：actGrading 还有别的调用方（同步路径 b.gradedAt || b.date），
     四个入口各自校验之外，这里再校验一次 —— 它拿到的 date 必须已合法。 */
  const day = validDate(date, '批改日期');
  const ledger = loadLedger();
  const b = ledger.batches.find(x => x.paperId === paperId);
  if (!b) throw new Error('台账中找不到批次 ' + paperId);
  const { file, json } = findBatchIndexFile(b);
  const known = {};
  for (const id of (b.items || [])) known[id] = resolveEloCard(json, b, id);
  const parsed = {};
  for (const pair of String(resultsStr).replace(/＝/g, '=').split(/[,;]/)) {
    if (!pair.trim()) continue;
    const i = pair.indexOf('=');
    if (i < 0) throw new Error('结果格式应为 编号=对|半对|错，收到：' + pair);
    const key = pair.slice(0, i).trim().toUpperCase();
    /* ★ 2026-11-04（外部复核实测 F08c）：重复键后来居上。修前 `parsed[key]=value`
       静默覆盖 —— `M0001=对,M0001=错` 按"错"落库，第一次的判分无声消失。
       判分是复习流的全部下游推断（连对/错误次数/建议日）的输入，静默改判 = 数据被悄悄污染。
       现在响亮拒绝：说明是哪两个值打架，让人重发一条干净的。 */
    if (key in parsed) {
      throw new Error('批改串里有重复编号：' + key + ' 同时给了「' + parsed[key] + '」和「' +
        pair.slice(i + 1).trim() + '」。一条批改串里每个编号只能出现一次（后来居上会静默覆盖判分，已拒绝）。');
    }
    parsed[key] = pair.slice(i + 1).trim();
  }
  /* 允许分次批改，但不能把卷外的判分静默丢掉后返回成功。撤卡仍保留在原卷 items 中。 */
  const gradedIds = Object.keys(parsed);
  if (!gradedIds.length) throw new Error('批改结果为空：请至少提交一个编号及结果');
  const outside = gradedIds.filter(id => !b.items.includes(id));
  if (outside.length) throw new Error('批改编号 ' + outside.join(',') + ' 不在批次 ' + paperId + ' 中，未回录');
  const log = [];
  /* ★ 2026-12-22：本批次里「已被撤出题库」的卡——判分跳过它们（见 withdrawnEvidence 的长注释）。
     跳过必须**响亮可见**（逐条打印原因 + 次数），不许静默当成"这题不存在"：
     用户要能对上纸面，知道第 N 题为什么没进复习流水。 */
  const skippedWithdrawn = [];
  for (const id of b.items) {
    if (!(id in parsed)) continue;
    const res = parsed[id];
    if (!OK_RES.includes(res)) throw new Error('非法结果：' + id + '=' + res + '（只能 对/半对/错）');
    const card = known[id];
    if (!card) {
      const wd = withdrawnEvidence(b, id);
      if (!wd) throw new Error('编号 ' + id + ' 不在 ' + b.student + ' 库中');
      /* 撤卡留档是**只增不删**的旁证：把结论写回批次，下次批改不必再扫留档目录。
         写的是"这题当时撤了"，不是"这题没印过"——items 保持原样（卷面题号不能动）。 */
      b.withdrawn = b.withdrawn || {};
      if (!b.withdrawn[id]) b.withdrawn[id] = { at: wd.at, reason: wd.reason, by: byOf(by) };
      skippedWithdrawn.push({ id, res, at: wd.at, reason: wd.reason });
      continue;
    }
    const it = card.item;
    /* 在改 reviews/results 之前冻结旧贡献；同步入口传合并前台账，不能把新评分误当历史。 */
    const eloWarning = recordEloResult(json, ledgerBeforeSync || ledger,
      { subject: card.subject, id, paperId, result: res });
    if (eloWarning) console.error('⚠ [Elo] ' + id + '：' + eloWarning);
    const prevList = revsOf(it);
    const prev = prevList.find(r => r.paper === paperId);           // 同一批次重复回录时按最后一次结果修正，不双计
    const before = prev ? prev.result : null;
    /* revlog：判分前抓 before 快照（重复回录同一批次也照记——流水允许同卡同批多行，undo 配对靠 paperId） */
    const rlBefore = revlogBeforeOf(it);
    /* 首次判分前保存入库时的建议日。它并非原卷日期；更正、补录不覆盖，旧数据没有起点就不猜。 */
    if (!prevList.length && it.nextDue) {
      try { it.reviewInitialDue = validDate(it.nextDue, '首次建议日'); }
      catch { delete it.reviewInitialDue; }
    }
    const merged = prevList.filter(r => r.paper !== paperId).concat([{ date: day, paper: paperId, result: res, note: note || '', by: byOf(by) }]);
    const capped = capReviews(merged);
    if (capped.length < merged.length) {
      console.log('   ' + id + REVIEWS_CAP_NOTE);
      delete it.reviewInitialDue;   // 已裁掉早期历史，撤完可见记录不再等于从未复习
    }
    it.reviews = capped;
    if (res === '错' && before !== '错') it.errorCount = num(it.errorCount) + 1;
    if (res !== '错' && before === '错') it.errorCount = Math.max(1, num(it.errorCount) - 1);
    /* capReviews 已按日期排序。补录旧卷可以改变连对，但不能把排程基准退回旧卷的日期和结果。 */
    const { pass, interval } = recomputeNextDue(it, capped);
    /* revlog：本次判分的正向记录（intervalAfter/dueAfter 用落库后的新值） */
    revlogAppend({
      ts: new Date().toISOString(),
      cardId: id,
      student: b.student,
      paperId,
      rating: res === '对' ? 1 : res === '半对' ? 2 : 3,
      result: res,
      intervalBefore: rlBefore.intervalBefore,
      intervalAfter: interval,
      dueBefore: rlBefore.dueBefore,
      dueAfter: it.nextDue,
      errorCountBefore: rlBefore.errorCountBefore,
      errorCountAfter: num(it.errorCount),
      type: 'normal',
      by: byOf(by),
    });
    b.results = b.results || {};
    b.results[id] = res;
    log.push({ id, res, pass, nextDue: it.nextDue, status: '' });
  }
  /* 估计范围沿用每索引 json.ability（学生级多学科索引也共享）；更正后其它卡也须重放。 */
  if (log.length) replayElo(json);
  b.results = b.results || {};
  /* ★ 2026-12-22：「已撤出」的卡**没有可写的判分**（卡都不在册了，写进复习流水就是假账），
     但它也不该让整批永远停在「待批改」——那样这张卷在台账上永远显示「等你批改」，
     用户下次还得再来一次。所以它算「已处置」，只是处置方式是"撤出"而不是"判分"。 */
  const withdrawnOf = b.withdrawn || {};
  const filled = b.items.filter(id => b.results[id] || withdrawnOf[id]);
  if (b.items.length && filled.length >= b.items.length) { b.status = '已批改'; b.gradedAt = day; }
  if (String(b.source || '').startsWith('首页')) b.source = '首页(已入库)';
  if (note) b.note = note;
  writeJson(LEDGER, ledger);
  const rows = syncIndex(json, pendingMap(ledger));
  json.updatedAt = today();
  writeJson(file, json);
  const st = {}; rows.forEach(r => st[r.id] = r.status);
  log.forEach(l => l.status = st[l.id]);
  return { batch: b, log, skippedWithdrawn, indexFile: file, indexJson: json };
}

/**
 * 撤归档后的自然状态：按复习记录推导，不看 status 字段本身。
 * 复用 derive（唯一实现）——临时摘掉 status 再问它，避免把 derive 的分支再抄一遍（L-259）。
 */
function naturalStatus(it) {
  const saved = it.status;
  it.status = '';
  try { return derive(it, new Set()).rs; } finally { it.status = saved; }
}

/**
 * 撤归档（v2.2）：把「已归档」退回正常状态。归档原本是个单向门——
 * 2026-10-08 用户问「为什么有一条已归档、也没有取消归档的按钮」，
 * 网页按设计只读，CLI 又只有 归档 没有反向动作，等于一旦归档只能手改索引（禁止绕过工具写盘）。
 * 默认回到全库通用值「在册」（status 只有 '已归档' 被 derive/首页/门禁特判，其余一律视为在册）；
 * --to 可显式指定别的值，--dry 只预览**绝不写盘**。
 * 留痕走独立字段（unarchiveAt/unarchiveNote），**不写 reviews**：reviews 会喂 passStreak/errorCount，
 * 记一条假复习等于污染孩子的连对计数。
 * @param {boolean} [write=false] false = 不落盘（--dry / 预览）
 * @returns {{rows: string[], skipped: string[]}}
 */
function actUnarchive(student, ids, to, note, write = false, subject = '') {
  const { file, json } = findIndexFile(student, { subject, ids });
  const ALLOW_TO = ['在册', '已掌握', '未复习', '复习中·待批改', '已复习·通过', '已复习·半对', '已复习·再错'];
  if (to && !ALLOW_TO.includes(to)) throw new Error('--to 只能是：' + ALLOW_TO.join(' / '));
  const rows = [], skipped = [];
  let touched = 0;
  for (const { item, subject } of itemsOf(json)) {
    if (!ids.includes(item.id)) continue;
    if (item.status !== '已归档') { skipped.push(item.id + ' 当前是「' + (item.status || '（未归档）') + '」，本来没归档，未动'); continue; }
    const back = to || '在册';
    if (write) {
      item.status = back;
      item.archivedAt = '';
      item.archivedReason = '';
      item.unarchiveAt = today();
      item.unarchiveNote = note || '';
    }
    /* ★ 2026-11-05（合并评审 P1-1）：撤归档 = 这张卡重新进复习流转，存量毒日期必须在这里处理掉。
       修前只清归档字段，历史毒 nextDue（如 2026-13-45）原样带回在册 ⇒ 排期/首页/组卷按它算。
       现在：nextDue 不合法 ⇒ 按剩余复习记录重算（recomputeNextDue 遇到毒 reviews[].date 会清空并响亮提示）；
       reviews[] 里的毒日期**不改写**（那是历史记录，改了就无从核对），但逐条报出来，让人去核。 */
    const okDate = d => { try { validDate(d); return true; } catch { return false; } };
    const warn = [];
    if (item.nextDue && !okDate(item.nextDue)) {
      const was = item.nextDue;
      if (write) recomputeNextDue(item);
      warn.push('nextDue 非法 ' + JSON.stringify(was) + (write ? ' → 已重算为 ' + JSON.stringify(item.nextDue || '（空）') : '（写盘时会重算）'));
    }
    const badRevs = revsOf(item).filter(r => !okDate(r.date));
    if (badRevs.length) warn.push('复习记录里有 ' + badRevs.length + ' 条非法日期（' + badRevs.map(r => JSON.stringify(r.date)).join('、') + '，批次 ' + [...new Set(badRevs.map(r => r.paper || '?'))].join('、') + '）—— 未改写历史，请人工核对');
    rows.push(item.id + ' [' + subject + '] 已归档 → ' + back + '（复习记录推导显示为「' + naturalStatus(item) + '」）' + (warn.length ? ' ⚠ ' + warn.join('；') : ''));
    touched++;
  }
  const notFound = ids.filter(id => !rows.some(r => r.startsWith(id + ' ')) && !skipped.some(r => r.startsWith(id + ' ')));
  if (notFound.length) throw new Error(json.student + ' 库中不存在编号 ' + notFound.join(','));
  if (touched && write) { json.updatedAt = today(); writeJson(file, json); }
  return { rows, skipped, touched };
}

switch (action) {

  case '突击': {
    cramOptions(['student', 'subject', 'session', 'results', 'date', 'by', 'note', 'json', 'dry']);
    const result = planCramRecord(loadCramLog(ROOT), { student: opt.student, subject: opt.subject, sessionId: opt.session,
      results: parseCramResults(opt.results), date: opt.date === undefined ? today() : opt.date, by: opt.by, note: opt.note });
    if (result.changed) assertCramAdmission(result.batch);
    saveCramPlan(result);
    /* 成功信息须在提交后打印，避免 commit 失败时 stdout 留下假成功批次号。 */
    commitTx();
    printCramPlan(result);
    break;
  }

  case '撤突击': {
    cramOptions(['paper', 'date', 'by', 'note', 'json', 'dry']);
    const result = planCramUndo(loadCramLog(ROOT), { paperId: opt.paper,
      date: opt.date === undefined ? today() : opt.date, by: opt.by, note: opt.note });
    saveCramPlan(result);
    commitTx();
    printCramPlan(result);
    break;
  }

  case '突击记录': {
    cramOptions(['student', 'subject', 'paper', 'session', 'json']);
    for (const key of ['student', 'subject', 'paper', 'session']) if (opt[key] !== undefined && (typeof opt[key] !== 'string' || !opt[key].trim())) throw new Error('突击记录 --' + key + ' 需要非空值');
    const log = loadCramLog(ROOT);
    const batches = cramBatches(log).filter(b => (!opt.student || b.student === opt.student.trim()) &&
      (!opt.subject || b.subject === opt.subject.trim()) && (!opt.paper || b.paperId === opt.paper.trim()) && (!opt.session || b.sessionId === opt.session.trim()));
    const papers = new Set(batches.map(b => b.paperId));
    if (opt.json) console.log(JSON.stringify({ ok: true, version: CRAM_VERSION, batches, events: log.events.filter(e => papers.has(e.paperId)) }));
    else for (const b of batches) console.log(b.paperId + ' · ' + b.student + ' · ' + b.subject + ' · ' + b.date + ' · ' + b.items.length + ' 题 · ' + b.status);
    break;
  }

  case '准入': {
    /* 只读：把「哪张卡进不了组卷池、卡在哪一道门禁」一次列清楚。
       为什么需要：组卷失败时只报被点名的题，用户看不到全局（实测学生B 80 张里 50 张被答案来源门禁拦，
       而拦的原因一半是"字段没写"，不是"真没做复核"）。
       三态：可组卷 / 缺第二来源 / 盲解未过。
       `--json` 输出 { "学生|编号": {ok,why} } —— **本文件是准入判定的唯一实现**，
       `生成状态.mjs` 把它注入 _状态.json.admit，v2 界面据此决定"这张卡能不能进篮子"，
       从而杜绝"界面上选得动、工具一提交就拒"的口径漂移（2026-10-10 实测踩到）。 */
    const admit = {};
    const blindReason = blindAdmission();
    const sqCtx = loadSameQuestionContext(ROOT);
    const reviewBlocked = reviewAdmissionBlocks(ROOT, { student: opt.student || '', taskId: opt['review-task'],
      token: opt['review-token'], revision: opt['review-revision'] });
    let totalAll = 0, canAll = 0;
    for (const f of indexFiles(ROOT)) {
      const j = readJson(f);
      if (opt.student && j.student !== opt.student) continue;
      let can = 0; const noSrc = [], noBlind = [];
      for (const { item, subject } of itemsOf(j)) {
        const b = blindVerified(item);
        const tc = teacherConflictOpen(item);
        const a = answerSourceOk(item) && !tc;
        const key = j.student + '|' + item.id;
        const reason = blindReason(key);
        const sq = sameQuestionCheck(sqCtx, key, item, cardDirOf(f, j, subject, item));
        const ok = b && a && !reviewBlocked.has(key) && !reason && sq.ok;
        const why = !b ? '盲解未过：' + (item.blindStatus || '未盲解')
          : tc ? '教师异议待裁决：红字 ' + item.teacherConflict.teacher + ' ≠ 采用 ' + item.teacherConflict.adopted
          : reviewBlocked.get(key) || reason || (!sq.ok ? '题图同题未过：' + sq.why : '') || (a ? '' : answerSourceWhy(item));
        admit[key] = { ok, why };
        if (ok) can++;
        else if (!a) noSrc.push(item.id + '[' + (tc ? '教师异议待裁决' : (item.answerSource || '（缺字段）')) + ']');
        else noBlind.push(item.id + '[' + why + ']');
      }
      const total = can + noSrc.length + noBlind.length;
      totalAll += total; canAll += can;
      if (opt.json) continue;
      console.log(`── ${j.student}：可组卷 ${can}/${total}` + (total ? ` = ${Math.round(100 * can / total)}%` : ''));
      if (noBlind.length) console.log(`   ✖ 盲解未过（${noBlind.length}）：${noBlind.slice(0, 12).join(' ')}${noBlind.length > 12 ? ' …' : ''}`);
      if (noSrc.length) console.log(`   ✖ 缺第二来源（${noSrc.length}）：${noSrc.slice(0, 12).join(' ')}${noSrc.length > 12 ? ' …' : ''}`);
    }
    if (opt.json) { console.log(JSON.stringify({ ok: true, can: canAll, total: totalAll, admit })); break; }
    console.log('\n口径：可组卷须通过当前盲解门禁和快录复核，且答案有**红笔之外**的可靠第二来源（独立判卷 / 官方答案 / 官方答案页核对）；');
    console.log('      「老师定案」是**红字来源**，**单靠自己一律不合格** —— 卷面红字绝大部分不是老师批的');
    console.log('      （孩子自批/订正、同学互批、家长帮批），红字只作参考不作定案标准；即使确认是老师写的也一样。');
    console.log('      它要成立，必须另有与红笔无关的独立来源（双路盲解已验证）。');
    console.log('      「（缺字段）」是数据欠账——按铁律不放行，补法见《方案》四之九。');
    break;
  }

  case '迁移':
  case '状态': {
    const res = refreshAll(loadLedger(), action === '迁移');   // 状态=只读查询，不写索引
    for (const r of res) {
      if (opt.student && r.student !== opt.student) continue;
      console.log('── ' + r.student + '（' + r.rows.length + ' 题）');
      const g = {};
      r.rows.forEach(x => (g[x.status] = (g[x.status] || 0) + 1));
      if (action === '迁移') {
        Object.keys(g).forEach(k => console.log('   ' + k.padEnd(14) + ' ' + g[k] + ' 题'));
      } else {
        r.rows.forEach(x => console.log('   ' + x.id + ' [' + x.subject + '] ' + x.status + (x.nextDue ? ' · 建议复习 ' + x.nextDue : '')));
      }
    }
    console.log(action === '迁移' ? '迁移完成：reviewStatus / reviewCount / passStreak / lastReviewedAt / nextDue / masteredAt 已补齐' : '');
    break;
  }

  case '组卷': {
    if (!opt.student || !opt.ids) throw new Error('组卷需要 --student 与 --ids');
    /* ★ 2026-11-04（外部复核实测 F03/High2）：**解析后**判空。`--ids ','` 是 truthy，
       能过 420 行的原始字符串检查；splitIds 过滤后是空数组 ⇒ 各门禁对空集空转通过，
       写出 `items: []` 的"幽灵批次"并**消耗一个批次号**（水印只增不复用，号收不回来），
       而批改完成条件要求 items.length 非空 ⇒ 该批次永远停在「待批改」。
       现在解析后立即拒绝：空集不进任何门禁、不碰 paperSeq、不写盘。 */
    const ids = splitIds(opt.ids);
    if (!ids.length) {
      throw new Error('组卷 --ids 解析后是空的（收到：' + JSON.stringify(String(opt.ids)) +
        '）。只含分隔符的串不会产出任何题，拒绝入账 —— 批次号也不允许被这种卷消耗。');
    }
    /* ★ 2026-11-04（外部复核实测 F08a）：同一批次内重复编号响亮拒绝。
       修前 `ordered = ids.slice()` 原样入账 ⇒ `--ids C0107,C0107,C0107` 把同一张卡
       印三遍、答案册对不上号。这里选**拒绝**而不是静默去重：重复更可能是调用方
       （界面选卡 / 手打）出了错，静默去重会把"卷面 3 题、台账 1 题"的错位埋下去；
       真想只印一张，请发一条不含重复编号的串。 */
    const dupIds = ids.filter((id, i) => ids.indexOf(id) !== i);
    if (dupIds.length) {
      throw new Error('组卷 --ids 里有重复编号：' + [...new Set(dupIds)].join(',') +
        '。同一张卡在一个批次里只许出现一次（重复印题会让孩子对着答案册抄，判分失真）。');
    }
    const sessionId = typeof opt.session === 'string' ? opt.session.trim() : opt.session;
    if (sessionId !== undefined && !validPaperSession(sessionId)) {
      throw new Error('组卷 --session 须为 1 至 4096 字符的非空会话键，不能含控制字符');
    }
    if (sessionId && opt.interleave && !opt['no-interleave']) throw new Error('组卷 --session 请按最终题序传入，不支持 --interleave');
    const date = opt.date ? validDate(opt.date, '组卷 --date') : today();
    const ledger = loadLedger();
    if (sessionId && (ledger.revokedSessions || []).includes(sessionId)) throw new Error('该复习会话的试卷已撤销，请重新开始复习');
    /* 与建卷共用库锁，收据丢失后复用已提交批次；不重新跑新卷准入，也不改原始日期和水印。 */
    const previous = sessionId && ledger.batches.find(b => b.sessionId === sessionId);
    if (previous && (previous.status === '已作废' || previous.status === '已撤销')) throw new Error('该复习会话的试卷已作废或撤销');
    const { file, json } = findIndexFile(opt.student, { subject: opt.subject, ids });
    const known = {}, byId = {}, dirOf = {};
    for (const { item, subject } of itemsOf(json)) {
      known[item.id] = subject; byId[item.id] = item;
      dirOf[item.id] = cardDirOf(file, json, subject, item);
    }
    const subject = opt.subject || known[ids[0]];
    if (previous) {
      if (!samePaper(previous, opt.student, subject, ids)) throw new Error('组卷 session 身份冲突：学生、学科或题目顺序不一致');
      console.log('已入账 ' + previous.paperId + '（幂等重试 · ' + previous.status + '）');
      break;
    }
    /* 报错带上最终选中的索引文件：多索引库里一眼看出"它到底在哪个库里找编号" */
    ids.forEach(id => { if (!(id in known)) throw new Error(json.student + ' 库中不存在编号 ' + id + '（在索引 ' + file + ' 里找不到）'); });
    const reviewBlocked = reviewAdmissionBlocks(ROOT, { student: opt.student });
    const pendingReview = ids.filter(id => reviewBlocked.has(opt.student + '|' + id));
    if (pendingReview.length) throw new Error('快录严谨复核门禁拦截：' + pendingReview.join(',') + '；须通过当前版本复核后再组卷');
    // ── 出库门禁（2026-11-21）：已归档的卡不在题库池里，不得组卷 ──
    //    用户裁定（2026-11-21）：英语微写作/书面表达题"从题库中全部去除"——归档就是本仓的出库语义
    //    （只改状态不删行，撤归档可恢复）。界面 canGroup→inBook 一直拦得住；但 CLI 组卷此前**不查 status**，
    //    实测（本次验收：组卷 --ids E0015 真建出批次 P20261121-01，已撤）归档卡照样入账 ——
    //    与"工具是唯一入口、任何入口都逃不掉"的纪律正面冲突。补上：非在册（已归档）响亮拒绝。
    //    已掌握是"升级出池"不是"出库"，不在本门禁内（界面同口径：mastered 单独判）。
    const outOfPool = ids.filter(id => String(byId[id].status || '') === '已归档');
    if (outOfPool.length) {
      console.error('✖ 出库门禁拦截（已归档的卡不在题库池）：' + outOfPool.map(id => id + '[已归档' + (byId[id].archivedAt ? ' ' + byId[id].archivedAt : '') + ']').join(' '));
      console.error('   归档原因：' + outOfPool.map(id => byId[id].archivedReason || '（未记原因）').join('；'));
      console.error('   → 要恢复组卷资格：node _标记复习.mjs 撤归档 --student ' + json.student + ' --ids ' + outOfPool.join(','));
      process.exit(2);
    }
    // ── 题图同题门禁（2026-12-23）：M0159 事故根因——图框错了也能过旧门禁；图不是这道题就不得组卷。
    //    没有核验台账的旧夹具/极简库跳过（`_体检` 会把缺台账判硬红）；一旦有台账就必须全过，且不提供 --force。
    const sqCtx = loadSameQuestionContext(ROOT);
    if (sqCtx.present) {
      const sqBad = [];
      for (const id of ids) {
        const sq = sameQuestionCheck(sqCtx, json.student + '|' + id, byId[id], dirOf[id]);
        if (!sq.ok) sqBad.push(id + '[' + sq.why + ']');
      }
      if (sqBad.length) {
        console.error('✖ 题图同题门禁拦截（截图/题干/题目框未通过同题核验）：' + sqBad.join(' '));
        console.error('   → 回原卷核对截图是否本题；重裁后用 `node _题图同题.mjs 登记 --key "学生|编号" --status verified --evidence "…"` 登记，再重跑本命令。');
        process.exit(2);
      }
    }
    // ── 盲解准入门禁（v1.8 铁律）：未盲解/不一致的题不得进组卷池，除非 --force ──
    const BLIND_OK = ['已通过', '已修正'];
    const blocked = ids.filter(id => !BLIND_OK.includes(byId[id].blindStatus || '未盲解'));
    if (blocked.length && !opt.force) {
      console.error('✖ 盲解门禁拦截：' + blocked.map(id => id + '[' + (byId[id].blindStatus || '未盲解') + ']').join(' '));
      console.error('   → 先跑 `node _盲解复核.mjs 清稿` 派无上下文解题者盲解，再用 `录入/批量` 落结论；确需绕过加 --force（不推荐）。');
      process.exit(2);
    }
    if (blocked.length) console.log('⚠ --force 绕过盲解门禁：' + blocked.join(','));
    // ── 答案双源准入（v2.1）：answerSource=仅红笔 的题不得进组卷池 —— 红笔可能是孩子自批/同学互批，
    //    未经过「独立判卷复核」的判定没有第二来源。独立判卷结论见错题本系统方案.md 四之九。
    /* ⚠ 2026-10-10 修（实测抓到）：旧判据是**精确字符串白名单** `['独立判卷+红笔一致','独立判卷修正']`，
       但 answerSource 是自由文本，库里真实取值有十几种合法写法
       （「独立判卷（⚠️卷面无红笔记号，漏判）」「独立判卷（半对）」「独立判卷」「老师定案（待办台账 T084 回话）」
         「红笔订正+官方答案页核对」「官方答案比对（…）+ 整页照片逐图复核」…），
       于是**明明做过独立判卷的卡也被拦**：普查实测 202 张里只有 87 张能过两道门禁，
       多出来的拦截不是因为"没有第二来源"，而是因为**措辞没对上白名单**。
       这比漏拦更坏：它把"改字符串"变成过门禁的捷径（正是门禁最该防的）。
       新判据按**语义**判：必须有非红笔的第二来源。
         · 前缀命中「独立判卷 / 官方答案」→ 过（后缀写清依据、留痕更细，不扣分）
         · 精确「红笔订正+官方答案页核对」→ 过（红笔 + 官方答案页双源）
         · 「老师定案」是**红字来源** ⇒ 见上方 answerSourceOk 的口径（2026-11-07 红字归属）
         · 其余（含「仅红笔」与空值）→ 拦
       空值仍拦：字段缺失＝没人记录第二来源＝按铁律不放行（这是**数据欠账**，不是措辞问题）。 */
    /* ★ 2026-11-07（红字归属）：判据与 `准入` 共用**同一份实现**（上方 answerSourceOk）——
       修前两处各抄一份白名单，改一处忘一处就是口径漂移（"界面选得动、工具一提交就拒"的老坑）。 */
    /* ★ 2026-11-05（PR #13 复审 ③）：教师异议未裁决的卡，官方答案不算合格第二来源（与 准入 同判据） */
    const noSrc = ids.filter(id => !answerSourceOk(byId[id]) || teacherConflictOpen(byId[id]));
    if (noSrc.length && !opt.force) {
      console.error('✖ 答案来源门禁拦截（答案没有红笔之外的可靠第二来源，或红字异议待裁决）：' +
        noSrc.map(id => `${id}[${teacherConflictOpen(byId[id]) ? '教师异议待裁决' : (answerSourceWhy(byId[id]) || (byId[id].answerSource || '（缺字段）'))}]`).join(' '));
      if (noSrc.some(id => teacherConflictOpen(byId[id]))) console.error('   → 红字异议裁决：node _标记复习.mjs 异议裁决 --student ' + json.student + ' --ids <编号> --as 官方答案|红字参考 --note "<依据>"');
      console.error('   → 「老师定案」是**红字来源**，**单靠自己一律不合格**：卷面红字绝大部分不是老师批的');
      console.error('     （孩子自批/订正、同学互批、家长帮批），红字只作参考不作定案标准 —— 即使确认是老师写的也一样。');
      console.error('     它要成立，必须另有与红笔无关的独立来源（双路盲解已验证）。');
      console.error('   → 按《错题本系统方案》四之九做「全卷独立判卷复核」：转录无记号判卷清稿 → 无上下文子代理独立判卷 → 与红笔对照落 answerSource。');
      console.error('     查看全局：node _标记复习.mjs 准入 --student ' + json.student);
      process.exit(2);
    }
    if (noSrc.length) console.log('⚠ --force 绕过答案来源门禁：' + noSrc.join(','));
    // ── 盲解指纹新鲜度（v1.8+）：题干在盲解之后被改过 → 结论失效，须重新盲解 ──
    // 新鲜度统一由 _盲解复核.mjs 计算（单一实现，避免两处逻辑漂移）。
    if (!opt.force) {
      const blindReason = blindAdmission();
      const rejected = ids.map(id => [id, blindReason(json.student + '|' + id)]).filter(([, why]) => why);
      if (rejected.length) {
        console.error('✖ 盲解门禁拦截：' + rejected.map(([id, why]) => id + '[' + why + ']').join(' '));
        console.error('   → 核对双路台账、题面与采用答案，按当前题干与配图重新独立盲解。');
        process.exit(2);
      }
    }
    /* ── 作答契约门禁（2026-10-25 建）：答案不全 / 图上作答未登记 的题不得进组卷池 ──
       用户同一天三条报障：「M0066 答案好像不全」「M0011 在图上写出答案，所以组卷时这类题目
       不需要再留答题区」「M0084 给出的下横线长度根本不够写答案」。这三类缺陷的共同特征是
       **印出来才被发现**（孩子卷面、家长答案册），此前没有任何机器拦截点。
       判据同 `_作答门禁.mjs`（唯一裁判），这里只做组卷口硬拦截，不重复实现规则。 */
    if (!opt.force) {
      let gate = null;
      try {
        const g = runGateTool('_作答门禁.mjs', ['门禁', '--json']);
        if (g.ok && g.stdout) gate = JSON.parse(String(g.stdout).trim());
      } catch { gate = null; }
      if (!gate || typeof gate.cards !== 'object') {
        console.error('✖ 作答契约门禁结果不可用（_作答门禁.mjs 门禁 --json 没给出 cards 字典）。');
        console.error('  这道门禁负责拦"答案册会印出残缺答案"的题；取不到就不放行（静默降级正是 2026-10-10 修过的坑）。');
        process.exit(2);
      }
      const bad = ids.filter(id => { const v = gate.cards[json.student + '|' + id]; return v && v.ok === false; });
      if (bad.length) {
        console.error('✖ 作答契约门禁拦截：' + bad.map(id => id + '[空' + (gate.cards[json.student + '|' + id].slots) + '/登' + (gate.cards[json.student + '|' + id].answers) + ']').join(' '));
        console.error('   → 逐空补答案：node _作答门禁.mjs 补登 --card ' + json.student + '|' + bad[0] + ' --slots "答案1；答案2"');
        console.error('     或整库看：node _作答门禁.mjs 门禁；确需绕过加 --force（不推荐，答案册会缺答案）。');
        process.exit(2);
      }
    } else {
      console.log('⚠ --force 同时绕过作答契约门禁（答案册可能缺答案）');
    }
    /* ── 题干门禁（2026-11-07 建）：题面**读不懂**的题不得进组卷池 ──
       用户原话（指着 E0017 的单题预览）：「你转换出来的题干莫名其妙，谁能看得懂？
       这样的题干也能通过双盲解答？也能进库？」
       根因两件叠加：① 转义层套了两次 ⇒ 印出来是字面的 "<u>a</u>" 垃圾；
       ② 大题指令没带进来 ⇒ 题号成孤儿号（3、5），读者不知道要做什么。
       盲解**拦不住**这件事：它的指纹恰恰算在乱码题面上（实测 fp=c397862e942c），
       两路"一致"反而把乱码固化成"已通过"的凭据。
       判据同 `_题干门禁.mjs`（唯一裁判），这里只做组卷口硬拦截。 */
    if (!opt.force) {
      let gate = null;
      try {
        const g = runGateTool('_题干门禁.mjs', ['门禁', '--json']);
        if (g.ok && g.stdout) gate = JSON.parse(String(g.stdout).trim());
      } catch { gate = null; }
      if (!gate || typeof gate.cards !== 'object') {
        console.error('✖ 题干门禁结果不可用（_题干门禁.mjs 门禁 --json 没给出 cards 字典）。');
        console.error('  这道门禁负责拦"题面读不懂"的题；取不到就不放行（静默降级正是 2026-10-10 修过的坑）。');
        process.exit(2);
      }
      const bad = ids.filter(id => { const v = gate.cards[json.student + '|' + id]; return v && v.ok === false; });
      if (bad.length) {
        console.error('✖ 题干门禁拦截：' + bad.map(id => json.student + '|' + id).join(' '));
        console.error('   → 这些题的题面读不懂（实体化标签 / 字面标签 / 标记不配对 / 孤儿题号却没带大题指令 / 语篇残篇 / 该画线却没画线）。');
        console.error('     看详情：node _题干门禁.mjs 扫描；修完题干再组卷。确需绕过加 --force（不推荐，卷面会印出读不懂的题）。');
        process.exit(2);
      }
    } else {
      console.log('⚠ --force 同时绕过题干门禁（卷面可能印出读不懂的题）');
    }
    /* ── 交错组卷（v2.6 引入，v2.7 改为**显式选择**，2026-10-15）：相邻两题不同「同族考点」──
        依据：Rohrer et al. 2020 预注册整群 RCT（54 个七年级班，1 个月后无预告测验）
        交错组 61% vs 分块组 38%，d=0.83，WWC 最高证据等级（ERIC EJ1237752）。
        v2.6 时它默认开启，与 v2 界面「学科内按难度打乱」各排各的 ⇒
        卷面、答案册、台账三种顺序并存（P20261015-01 实测事故：家长批改对不上题）。
        现在：印刷顺序的唯一权威 = 调用方 ids 顺序；只有显式 --interleave（且顺序尚未印成卷）才重排。
        实现：贪心重排 —— 每次从剩余里挑第一个与上一题 primaryCode 不同的；挑不到就取原序第一个。 */
    /* ⚠ 2026-10-11 修（轴用错了）：旧实现按 **causeCode（错因码）** 交错，而本段注释与所引实证
       （Rohrer 2020：相邻两题不应要求同一**策略/考点**）说的都是**考点**。
       实测（复刻旧算法跑全库）：交错后相邻两题 **kpoints 仍有交集**的比例——
       学生A数学 17/30、学生A物理 24/70、学生B数学 39/79 ⇒ "相邻不同考点"这条性质根本没被保证
       （且 K1 一个错因码占全库 79/202，按错因码交错本来也分不开）。
       现在优先级：① 找第一个**与上一题考点无交集**的；② 退而求其次找错因码不同的；
       ③ 都不行（剩余全同族）才取原序第一个。 */
    const kpOf = id => { const it = byId[id] || {}; return Array.isArray(it.kpoints) ? it.kpoints : []; };
    const sharesKp = (a, b) => { const A = kpOf(a), B = kpOf(b); return A.length > 0 && B.length > 0 && A.some(x => B.includes(x)); };
    const primaryCodeOf = id => { const it = byId[id] || {}; return it.causeCode || it.causeLayer || ''; };
    /* ★ 2026-11-14（方案批次 4-3，交错三件套之一）：**学科白名单收窄**。
       依据（两轮调研 + 审计三次提出，掌握度调研 L0-3）：交错的实证（Rohrer 2020 d=0.83）全部来自
       数学/物理这类"按策略分类的题"；**英语词汇类（再认/回忆成对联想）交错无效甚至有害**——
       单词回忆的干扰来源是语义近似而非解题策略，混排只会增加检索难度（Rohrer & Taylor 2007 的
       "混合迫使重新识别方法"机制不适用于词汇）。白名单：数学/物理/化学交错；其它学科显式
       --interleave 时不重排、打印一行"为什么没交错"（可见降级，不是静默）。
       ⚠ 白名单判的是**卷的学科**（batch.subject），不是单卡——一张英语卷里混进数学卡的场景
       由调用方控制素材，本工具不猜。 */
    const INTERLEAVE_SUBJECTS = ['数学', '物理', '化学'];
    const subjectBlocked = !INTERLEAVE_SUBJECTS.includes(subject);
    let ordered = ids.slice();
    if (opt.interleave && !opt['no-interleave'] && ordered.length > 2 && subjectBlocked) {
      console.log(`交错组卷跳过：${subject} 不在交错白名单（${INTERLEAVE_SUBJECTS.join('/')}）——词汇类/语言类混排无证据支持（Rohrer 2020 的实证全部来自数学策略题）；按调用方顺序记账`);
    } else if (opt.interleave && !opt['no-interleave'] && ordered.length > 2) {
      const rest = ordered.slice();
      const out = [rest.shift()];
      while (rest.length) {
        const prev = out[out.length - 1];
        let i = rest.findIndex(id => !sharesKp(prev, id));                               // ① 考点不相交
        if (i < 0) i = rest.findIndex(id => primaryCodeOf(id) !== primaryCodeOf(prev));  // ② 错因码不同
        if (i < 0) i = 0;                                                                // ③ 只能同族
        out.push(rest.splice(i, 1)[0]);
      }
      const changed = out.filter((id, i) => id !== ordered[i]).length;
      ordered = out;
      /* ★ 2026-11-14（交错三件套之二）：**显式短卷**。全同族时旧实现静默取原序第一个——
         "要交错却没交错"没有任何信号（断言 A05 验收：挑不到不同族 ⇒ short=true 提示）。
         现在：重排后若仍存在相邻同族对，打印 explicit short 提示（不改行为——顺序照样落台账，
         但家长/审计一眼能看出"这张卷是同族短卷"）。 */
      const sameAdj = out.slice(1).map((id, i) => sharesKp(out[i], id)).filter(Boolean).length;
      if (changed) console.log(`交错组卷：为避开「相邻同族考点」重排 ${changed} 题（--interleave 显式开启；不加则按调用方顺序记账）`);
      if (sameAdj) console.log(`交错组卷·显式短卷：仍有 ${sameAdj} 处相邻同族（剩余素材全同族，禁用静默退回——本卷按同族短卷处理）`);
    }
    /* ── 防重复组卷门禁（2026-10-24 用户报障）──
       用户原话：「我给学生A出了两次试卷，发现第一次试卷与第二次试卷题目是一样的。系统没有主动让我避开已经出过并做过的错题。」
       实测：P20261021-01 与 P20261024-01 两批 **交集 30/30**（同一套题按不同顺序印了两遍）。
       根因有两层：① 界面「选题篮」是 localStorage 持久化的，入账后从不清空 ⇒ 再进组卷工作台还是那 30 题，
       一点预览+入账就又印一遍；② 本工具的组卷口只有「盲解/答案来源/指纹」三道门禁，
       **完全没有"这题最近印过没有"的概念**。两个原因叠加，重复印卷必然发生。
       为什么这是缺陷而不是"多练一遍"：同一套题隔 3 天再印，孩子是照答案默写，
       第 2 次的「对」不反映掌握程度 —— 会直接污染 passStreak / nextDue / 已掌握判定（错题本的全部下游推断）。
       判据：同一学生、同一题，在最近 N 天（默认 7）内已出现在任何非作废批次里 ⇒ 拦。
       丢纸重印**不走这条路**（走台账「👁 看这张卷」直接重印当初那张），所以不需要绕过；
       确需重排同题（如换了题组策略）再显式 --force，并留下审计痕迹。
       ⚠ 2026-10-25 修（用户实测：复习流判完点「落库」被拦，问「这是什么意思？」）——
       原判据「近 7 天印过就拦」与本工具自己算的排期**正面冲突**：
       M0027/M0052 于 10-24 被判「错」⇒ 建议复习日 = 1 天后 = **10-25 到期**，
       而 10-25 恰在「自 10-18 起 7 天窗口」内 ⇒ **到期题被自己的门禁挡住，练不了也落不了库**。
       全库实测（10-25）：当天到期 24 张，24/24 全被拦，可练的到期题 = 0
       （「到期优先」这个入口在界面上是死的）；另一名学生当天到期的那 22 张同理（当天刚印的 P20261025-04/05）。
       两者其实不矛盾：这道门禁要拦的是**无意的重复印卷**（篮子没清空 ⇒ 同一套题隔天又印一遍），
       而「建议复习日已到」是系统自己算出的**该练了**。所以补一条放行：
       **nextDue ≤ 组卷日（已到期）的题不拦**。
       原始报障那 30 题全是「对」（建议日 10-31，未到期）⇒ 照旧被拦，两个目标都不牺牲。 */
    const REPEAT_DAYS = (String(opt['no-repeat-days']) === '0') ? 0 : (num(opt['no-repeat-days']) || 7);
    if (REPEAT_DAYS > 0) {
      const since = addDays(date, -REPEAT_DAYS);
      const recent = {};        // id → 最近一次印它的批次（同题多批取日期最新那条）
      for (const b of ledger.batches) {
        if (b.student !== json.student) continue;
        if (b.status === '已作废') continue;
        if (!b.date || String(b.date) < since) continue;
        for (const id of (b.items || [])) {
          if (!recent[id] || String(b.date) >= String(recent[id].date)) {
            recent[id] = { paperId: b.paperId, date: b.date, status: b.status };
          }
        }
      }
      /* 到期放行的唯一判据（与界面 paper.js 的 isDueCard 同口径）：
         nextDue 有值且 ≤ 组卷日 ⇒ 系统已经判「该复习了」⇒ 不拦。 */
      const dueOn = id => { const it = byId[id] || {}; return !!it.nextDue && String(it.nextDue) <= String(date); };
      const hit = ids.filter(id => recent[id]);
      const rep = hit.filter(id => !dueOn(id));          // ← 真正要拦的：近期印过 且 还没到期
      const freed = hit.filter(id => dueOn(id));         // 到期放行的（留痕，便于事后核对）
      if (freed.length) {
        console.log('⚠ 到期放行：' + freed.length + ' 题虽在近 ' + REPEAT_DAYS + ' 天内印过，但建议复习日已到（≤' + date + '），按排期该练 ⇒ 不拦：' +
          freed.slice(0, 20).map(id => id + '[' + byId[id].nextDue + ']').join(' '));
      }
      if (rep.length && !opt.force) {
        console.error('✖ 防重复组卷拦截：' + rep.length + '/' + ids.length + ' 题在最近 ' + REPEAT_DAYS + ' 天内已经印过卷（自 ' + since + ' 起）');
        console.error('   ' + rep.map(id => id + '[' + recent[id].paperId + ' ' + recent[id].date + ' ' + recent[id].status + ']').join(' '));
        console.error('   为什么拦：同一套题短期内重印 = 孩子照答案默写，第 2 次的「对」不反映掌握，会污染连对/建议复习日/已掌握判定。');
        console.error('   怎么办：① 等这些题的「建议复习日」到期——到期后本门禁**自动放行**（台账/首页有日期）；② 换印过的以外的题；');
        console.error('            ③ 纸卷丢了要原样重印 → 去台账点「👁 看这张卷」，那里直接重印当初那张，不新建批次。');
        console.error('   确需把同一批题再印一遍（如换题组策略）加 --force；想关掉本门禁加 --no-repeat-days 0。');
        process.exit(2);
      }
      if (rep.length) console.log('⚠ --force 绕过防重复组卷门禁（' + rep.length + ' 题近 ' + REPEAT_DAYS + ' 天印过）：' + rep.slice(0, 20).join(','));
    }
    /* ⚠ BUG-06（2026-10-11 修）：批次号原先按「当天已有批次**条数** + 1」生成。
       一旦某天有 2 个批次、其中**低号那个被撤批删掉**，条数回到 1 ⇒ 新批次又拿到 P…-02，
       与**已存在**的 P…-02 **撞号**。而 `批改` 用 `find(x => x.paperId === paperId)` 取第一个命中
       ⇒ 批改结果落到旧批次/旧卡上，复习记录错位，可能出现"没做却连对 2 次 → 伪已掌握"。
       改为取"当天已用过的最大序号 + 1"（只增不复用），并对撞号做硬断言。
       ⚠ 2026-10-24 再补一层水印（撤销试卷成为正式界面功能）：撤销允许**任何阶段**撤，
       「被撤批删掉」从此是日常操作，而撤批恰恰最常删**当天最大号**（撤的是最新那张卷）⇒
       行数/最大号双双回落，下一个批次又拿到与被撤销批次相同的号——纸卷上虽没印批次号，
       但回录、审计线索（_待确认 引用台账 id）、备份对账全都对不上。
       现在"当天已用过的最大序号"另记一份进台账级水印 ledger.paperSeq['P<日期>']，
       撤批删行**不回退**水印 ⇒ 批次号只增不复用（老台账没有 paperSeq 也能无缝起步）。 */
    const seqKey = 'P' + date.replace(/-/g, '');
    ledger.paperSeq = ledger.paperSeq || {};
    const used = ledger.batches
      .filter(b => b.date === date)
      .map(b => { const m = /-(\d+)$/.exec(b.paperId || ''); return m ? Number(m[1]) : 0; });
    const nextNo = Math.max(used.length ? Math.max(...used) : 0, num(ledger.paperSeq[seqKey])) + 1;
    const paperId = 'P' + date.replace(/-/g, '') + '-' + String(nextNo).padStart(2, '0');
    if (ledger.batches.some(b => b.paperId === paperId)) throw new Error('批次号撞号（内部错误，拒绝写入）：' + paperId);
    ledger.paperSeq[seqKey] = Math.max(num(ledger.paperSeq[seqKey]), nextNo);   // 撤批不回退：只增不复用
    const pend = pendingMap(ledger);
    const dup = ids.filter(id => pend[json.student] && pend[json.student].has(id));
    const batch = {
      paperId, date, student: json.student, subject,
      sessionId,
      title: opt.title || (date + '-' + json.student + '-' + subject + '-错题重做卷'),
      /* ★ 2026-11-21（合并录入）：同一次界面组卷拆出的多个学科批次共用一个组号。
         台账页凭它把这几行合并成一个「录入对错」（卷面题号连排，与打印出的那张纸一致）。
         可选字段：CLI 直呼 组卷 不带它，老批次也没有它——两处都退回逐批录入的旧行为。 */
      printGroup: String(opt['print-group'] || '').trim() || undefined,
      items: ordered, status: '待批改', results: {}, gradedAt: null,
      source: opt.source || 'agent', note: opt.note || ''
    };
    ledger.batches.push(batch);
    writeJson(LEDGER, ledger);
    const rows = syncIndex(json, pendingMap(ledger));
    json.updatedAt = today();
    writeJson(file, json);
    console.log('已入账 ' + paperId + '（' + json.student + ' · ' + subject + ' · ' + ordered.length + ' 题 · 待批改）');
    rows.filter(r => ids.includes(r.id)).forEach(r => console.log('   ' + r.id + ' → ' + r.status));
    if (dup.length) console.log('   提示：' + dup.join(',') + ' 已在其它待批改批次中（可正常叠加）');
    /* ── leech 提醒（v2.6，2026-10-10；★ 2026-11-14 升级为按 causeStage 路由，方案批次 4-4）──
       依据：Anki 官方 Leeches 文档 —— 同一张卡错到阈值时，"最有效的处置是改变信息的呈现方式"。
       ★ 升级（调研比对 Top10-4/6 + IRIS 错误分析）：旧版三条建议并列，让孩子/家长自己挑——
       而 `causeStage`（错在审题/转化/求解/书写哪一步，2026.11.13.10 已采集）正是"该选哪条"的判据：
         stage=审题/转化 ⇒ 先「补前置知识卡」（概念/方法缺失，重刷与拆卡都无效）；
         stage=求解     ⇒ 先「拆卡」（过程卡壳，按步骤拆小最有实证）；
         stage=书写/空  ⇒ 先「标记题目问题」（抄写/誊写型错误多半是题面或作答区的问题）。
       无 stage 数据的卡回退为三条并列（旧行为，可见"未分类"）。只提醒不阻断（同旧行为）。 */
    const LEECH_AT = num(opt['leech-at']) || 4;
    const leeches = ordered.filter(id => num(byId[id].errorCount) >= LEECH_AT);
    if (leeches.length) {
      const stageOf = id => String((byId[id] || {}).causeStage || '').trim();
      const routeOf = stage => {
        if (stage === '审题' || stage === '转化') return '② 补前置知识卡：查 _索引.json 的 kpoints，把缺的上游知识点单独建卡（错在读不懂题/不会转化——重刷与拆卡都无效，先补概念/方法）；';
        if (stage === '求解') return '① 拆卡：把这一题拆成 2~3 个小卡片（按步骤/子问题），已实证有效路径（错在过程卡壳——拆小最有效）；';
        if (stage === '书写') return '③ 标记题目表述问题：题干有歧义/缺条件/作答区不够 → 记进 _待确认.mjs 台账并回原卷核对（错在誊写/书写——多半不是不会）；';
        return '';
      };
      console.log('');
      console.log(`⚠ 「反复错」提醒（错误次数 ≥ ${LEECH_AT}）：` + leeches.map(id => `${id}(${num(byId[id].errorCount)}次)`).join('、'));
      const routed = leeches.filter(id => routeOf(stageOf(id)));
      const unrouted = leeches.filter(id => !routeOf(stageOf(id)));
      for (const id of routed) console.log(`   ${id}[错在${stageOf(id)}] → ` + routeOf(stageOf(id)));
      if (unrouted.length) {
        console.log('   以下卡没有 causeStage 数据（错因阶段未采集），按通用清单给三条（重刷第 N 遍通常无效——Anki Leeches：最有效的处置是改变信息呈现方式）：');
        console.log('     ① 拆卡：把这一题拆成 2~3 个小卡片（按步骤/子问题），已实证有效路径；');
        console.log('     ② 补前置知识卡：查 _索引.json 的 kpoints，把缺的上游知识点单独建卡；');
        console.log('     ③ 标记题目表述问题：题干有歧义/缺条件 → 记进 _待确认.mjs 台账并回原卷核对。');
        console.log('     （' + unrouted.slice(0, 12).join(',') + ' —— 下次批改建议同时记错因阶段，路由会更准）');
      }
    }
    break;
  }

  case '批改': {
    if (!opt.paper || !opt.results) throw new Error('批改需要 --paper 与 --results="M0001=对,M0002=错"');
    /* ★ 2026-11-04（F02）：批改 --date 四入口之一（actGrading 内还会再校验一次作纵深防御）。 */
    const r = actGrading(opt.paper, opt.results, opt.date ? validDate(opt.date, '批改 --date') : today(), opt.note, opt.by);
    console.log('已回录 ' + r.batch.paperId + '（批次状态：' + r.batch.status + '）');
    r.log.forEach(l => console.log('   ' + l.id + ' 结果=' + l.res + ' → ' + l.status + ' · 连对 ' + l.pass + ' 次 · 建议复习 ' + l.nextDue));
    /* ★ 2026-12-22：撤出题库的卡**明确报出来**，不静默吞（用户要能对上纸面第 N 题）。
       修前这里会整批 throw + 事务回滚 ⇒ 同一张卷上其它判好的题全部丢失（"不能录入对错"的根因）。 */
    if (r.skippedWithdrawn && r.skippedWithdrawn.length) {
      console.log('   ↷ 已撤出题库、未写复习流水（' + r.skippedWithdrawn.length + ' 题）：' +
        r.skippedWithdrawn.map(x => x.id + '（' + (x.at || '撤卡日期未记') + ' 撤卡' +
          (x.reason ? '：' + x.reason : '') + '）').join('；'));
      console.log('     说明：这些卡已不在册，判分无处可写；卷面题号保留不动（删掉会让后面题号整体前移）。');
    }
    if (r.batch.status === '已掌握' || r.log.some(l => l.status === '已掌握')) console.log('   ★ 有题连对 2 次 → 已掌握，默认退出组卷池；可说“归档 Mxxxx”永久沉淀');
    /* ★ 2026-11-14（口述确认闭环 · 用户报障「224 题错因未经孩子口述确认」永远弹）：
       --cause-confirmed="M0001,M0002" = 复习流判分时孩子**填了转折点笔记**的编号清单——
       填转折点就是「口述了当时怎么想」，这正是「错因口述确认」的定义（此前全仓没有一处
       会把 causeConfirmed 置回 true，计数只增不减，提示每次启动都弹）。
       边界：① 只认本批次的卡（不在批次里的编号忽略并提示，防跨批误确认）；
            ② 只把 false → true，true 的不动；causeDesc 不代写（转折点原文已在批次 note 里）；
            ③ 撤批不回滚这个标记（口述这件事发生过就是发生过，与判分正误无关）。 */
    if (opt['cause-confirmed']) {
      const claimed = String(opt['cause-confirmed']).split(/[,，]/).map(s => s.trim().toUpperCase()).filter(Boolean);
      const inBatch = new Set(r.batch.items || []);
      const done = [], skipped = [];
      for (const id of claimed) {
        if (!inBatch.has(id)) { skipped.push(id); continue; }
        const it = (itemsOf(r.indexJson).find(o => o.item.id === id) || {}).item;
        if (!it) { skipped.push(id); continue; }
        if (it.causeConfirmed !== true) { it.causeConfirmed = true; done.push(id); }
      }
      if (done.length) { r.indexJson.updatedAt = today(); writeJson(r.indexFile, r.indexJson); }
      if (done.length) console.log('   口述确认闭环：' + done.join(',') + ' 的错因已置为已确认（孩子判分时填了转折点）');
      if (skipped.length) console.log('   口述确认跳过（不在本批次）：' + skipped.join(','));
    }
    break;
  }

  case '撤批': {
    if (!opt.paper) throw new Error('撤批需要 --paper');
    const ledger = loadLedger();
    const b = ledger.batches.find(x => x.paperId === opt.paper);
    if (!b) throw new Error('台账中找不到批次 ' + opt.paper);
    const gradedN = Object.keys(b.results || {}).length;          // 已录过结果的题数（未批改=0）
    const { file, json } = findBatchIndexFile(b);
    const selected = (b.items || []).map(id => resolveEloCard(json, b, id));
    /* 必须先用尚未改动的 reviews 建 Elo 基线；否则唯一的旧事件证据会在撤批循环中消失。 */
    const eloWarning = removeEloPaper(json, ledger, opt.paper);
    if (eloWarning) console.error('⚠ [Elo] ' + eloWarning);
    for (const card of selected) {
      if (!card || !Array.isArray(card.item.reviews)) continue;
      const item = card.item;
      const drop = revsOf(item).filter(r => r.paper === opt.paper);
      /* 未批改的卡没有流水可撤；nextDue 可能是入库时排好的首次复习日，必须保留。 */
      if (!drop.length) continue;
      /* revlog：撤批不删正向行，落 type=undo 反向记录（流水账只增不改的另一半：撤销也是历史） */
      revlogAppend({
        ts: new Date().toISOString(),
        cardId: item.id,
        student: b.student,
        paperId: opt.paper,
        rating: null,
        result: null,
        undidResults: drop.map(r => r.result),
        dueBefore: item.nextDue || '',
        errorCountBefore: num(item.errorCount),
        type: 'undo',
        by: '',
      });
      item.reviews = revsOf(item).filter(r => r.paper !== opt.paper);
      const lostErr = drop.filter(r => r.result === '错').length;
      if (lostErr && num(item.errorCount) >= 1) item.errorCount = Math.max(1, num(item.errorCount) - lostErr);
      /* BUG-20（2026-10-11 修）：原先只在"复习记录被清空"时才清 nextDue，
         若该题还有**别的**批次的复习记录，nextDue 会留着被撤批次当时算出的日期
         ⇒ 「建议复习日」与真实复习历史脱节，首页「只看到期」筛选会偏。
         现在只对本卷确实删去流水的卡按剩余记录重算（唯一实现 recomputeNextDue）。 */
      recomputeNextDue(item);
      if (!item.reviews.length && item.reviewInitialDue !== undefined) {
        item.nextDue = validDate(item.reviewInitialDue, '撤批恢复首次建议日');
        delete item.reviewInitialDue;
      }
    }
    replayElo(json);
    ledger.batches = ledger.batches.filter(x => x.paperId !== opt.paper);
    /* 撤批删行，保留会话键即可拦住仍在途的旧重试，不影响新场次重练。 */
    if (b.sessionId) (ledger.revokedSessions ||= []).push(b.sessionId);
    writeJson(LEDGER, ledger);
    const rows = syncIndex(json, pendingMap(ledger));
    json.updatedAt = today();
    writeJson(file, json);
    /* 2026-10-24（用户要求「任何时候、任何阶段都可以撤销；撤销后题目恢复成未组卷状态」）：
       撤批语义升级为「整卷退回」。批次号水印只增不复用（见 组卷 案头 paperSeq 注释），
       所以这里删行是安全的——同一个号不会再被领走。 */
    console.log('已撤销批次 ' + opt.paper + '（' + (b.student || '') + ' · ' + (b.subject || '') + ' · ' + (b.items || []).length + ' 题）');
    console.log(gradedN
      ? '   已判 ' + gradedN + ' 题的结果一并撤销：判分流水、错误次数、连对、建议复习日已按剩余记录重算'
      : '   该卷尚未批改，无判分流水需要回滚');
    console.log('   卷上题目已恢复为**未组卷**：立即可重新组卷，防重复门禁也不再把它算作「最近印过」');
    console.log('   错题卡本体未动（题干/答案/错因/原卷图原样保留）');
    rows.filter(r => (b.items || []).includes(r.id)).forEach(r => console.log('   ' + r.id + ' → ' + r.status));
    break;
  }

  case '归档': {
    if (!opt.student || !opt.ids) throw new Error('归档需要 --student 与 --ids');
    const ids = splitIds(opt.ids);
    const { file, json } = findIndexFile(opt.student, { subject: opt.subject, ids });
    /* ★ 2026-11-04（外部复核实测 F05/High4）：归档对不存在的编号**静默成功** ——
       循环内未命中直接 continue、循环后无 notFound 检查、随后无条件写盘 + 全量刷新。
       全打错编号也"显示成功"（还白刷一遍 updatedAt）；部分命中时未命中的静默丢弃。
       而撤归档（actUnarchive）在同一份代码里早就有 notFound 检查 —— 口径不一致原封未动。
       现在与撤归档同口径：notFound 必须抛错并列出未命中项；**零命中不写盘**。
       归档日期四入口之一：--at 也过同一条日期校验（补注已归档条目的分支同样要过）。 */
    const at = opt.at ? validDate(opt.at, '归档 --at') : '';
    const rows = [];
    for (const { item, subject } of itemsOf(json)) {
      if (!ids.includes(item.id)) continue;
      // 已归档的条目允许「就地补注」：只更新归档日期/原因，不再判连对（否则给历史归档补原因会被门禁挡）。
      if (item.status === '已归档') {
        const chg = [];
        if (opt.reason) { item.archivedReason = opt.reason; chg.push('原因=' + opt.reason); }
        if (at) { item.archivedAt = at; chg.push('日期=' + at); }
        rows.push('   ' + item.id + ' [' + subject + '] 已是已归档' + (chg.length ? ' → 补注 ' + chg.join('，') : '（无变化）'));
        continue;
      }
      if (derive(item, new Set()).pass < 2 && !opt.force) throw new Error(item.id + ' 尚未连对 2 次（已掌握），归档需加 --force（或 --reason 说明为何提前沉淀）');
      item.status = '已归档';
      item.archivedAt = at || today();
      item.archivedReason = opt.reason || '已掌握沉淀';
      // 重新归档 = 撤归档标记作废，否则卡上会同时挂着「已归档」和一条过期的 unarchiveAt 留痕
      item.unarchiveAt = '';
      item.unarchiveNote = '';
      rows.push('   ' + item.id + ' [' + subject + '] → 已归档（' + item.archivedAt + '·' + item.archivedReason + '）');
    }
    const notFound = ids.filter(id => !rows.some(r => r.includes('   ' + id + ' [')));
    if (notFound.length) {
      if (!rows.length) {
        throw new Error(json.student + ' 库中不存在编号 ' + notFound.join(',') +
          '（一个都没命中，不写盘 —— 与撤归档同口径；核对编号后再来）。');
      }
      throw new Error(json.student + ' 库中不存在编号 ' + notFound.join(',') +
        '（部分命中：命中的已在上面列出但**本次未写盘**；把编号改对后整批重来，避免一半归档一半丢）。');
    }
    if (!rows.length) {
      throw new Error('归档没有命中任何条目（--ids：' + ids.join(',') + '），未写盘。');
    }
    console.log(rows.join('\n'));
    writeJson(file, json);
    refreshAll(loadLedger());
    break;
  }

  case '异议裁决': {
    /* ★ 2026-11-05（PR #13 复审 ③）：裁决"老师红笔 vs 官方答案"的唯一入口。
       --as 老师定案 ⇒ answer 改成老师红笔、answerSource=老师定案；--as 官方答案 ⇒ 保留采用答案。
       两种都要 --note 写依据（独立解法的关键步骤），裁决结果留在 teacherConflict 里（resolvedAt/resolvedAs/resolvedNote），不删历史。 */
    if (!opt.student || !opt.ids) throw new Error('异议裁决需要 --student 与 --ids');
    /* ★ 2026-11-07（第二次收紧）：**「老师定案」这个裁决口径被废除**。
       理由：它等于"把红字当定案标准"——而用户裁定「卷面红字绝大部分不是老师批的，
       只能作普通参考，根本不可以成为定案标准」。老师写的红字也不例外：
       老师也可能照着错题本抄、也可能批漏、也可能只写了个提示。
       新的裁决只有两个方向：
         · `--as 官方答案` ⇒ 保留采用答案（权威性来自官方答案页，与红笔无关）。
         · `--as 红字参考` ⇒ **只把红字记为参考**，不改答案（答案仍须另有独立来源，
           否则这张卡就是「未能确认」，挡在组卷池外）。
       旧口径 `--as 老师定案` 响亮拒绝并说明原因 —— 留着它就是留着一个后门。 */
    const AS_ALLOWED = ['官方答案', '红字参考'];
    if (opt.as === '老师定案') {
      console.error('✖ 异议裁决不再接受 --as 老师定案。');
      console.error('   原因：红字只能作普通参考，不能作定案标准（卷面红字绝大部分不是老师批的 ——');
      console.error('   孩子自己批改/订正、同学互批、家长帮批；即使是老师写的，也可能照抄错题本或批漏）。');
      console.error('   改用：--as 官方答案（保留采用答案） 或 --as 红字参考（只记红字为参考，不改答案）。');
      console.error('   若这道题除红字外没有别的来源，答案应是「未能确认」，由独立判卷或官方答案页补。');
      process.exit(2);
    }
    if (!AS_ALLOWED.includes(opt.as)) throw new Error('异议裁决需要 --as 官方答案 或 --as 红字参考');
    if (!opt.note || opt.note === true) throw new Error('异议裁决需要 --note 写明裁决依据（独立解法的关键步骤）');
    const ids = splitIds(opt.ids);
    const { file, json } = findIndexFile(opt.student, { ids });
    const done = [], skipped = [];
    const ruledKeys = new Set();
    /* ★ 2026-11-29：卡面同步的**留痕**（卡面改不动时记这里，**不阻塞裁决**）。 */
    const faceNote = [];
    for (const { item, subject } of itemsOf(json)) {
      if (!ids.includes(item.id)) continue;
      if (!teacherConflictOpen(item)) { skipped.push(item.id + ' 没有待裁决的教师异议'); continue; }
      const tc = item.teacherConflict;
      if (!opt.dry) {
        if (opt.as === '红字参考') {
          /* 只记参考，**不改答案** —— 红字不是定案标准。
             若这张卡的答案只有红字这一个来源（answer == 红字原文）⇒ 答案降级为「未能确认」，
             等独立来源补上（双路盲解/官方答案页）。 */
          const adoptedIsRedInk = inkHasText(item) && normAns(item.teacherAnswer) === normAns(item.answer);
          item.answerSourceNote = (item.answerSourceNote ? item.answerSourceNote + '；' : '') +
            '红字参考（不作为定案标准）：红字「' + String(tc.teacher || '') + '」｜裁决依据：' + opt.note;
          if (adoptedIsRedInk) {
            item.answerSource = '未能确认';
            const previous = blindAnswerFingerprint(item);
            item.answer = '';
            markAnswerChange(item, previous);
          }
        } else if (opt.as === '官方答案') {
          /* 采纳官方答案 ⇒ 权威性来自官方答案页；红字归属**仍然不明**（不等于"红字是老师写的"），
             不许顺手写成「老师」。 */
          item.inkAttribution = inkAttrOf(item) || '未确认';
        }
        tc.resolvedAt = today(); tc.resolvedAs = opt.as; tc.resolvedNote = String(opt.note);
        if (opt.as === '官方答案') {
          item.answerSourceNote = (item.answerSourceNote ? item.answerSourceNote + '；' : '') + '异议裁决(' + opt.as + ')：' + opt.note;
        }
        /* ★ 2026-11-05（PR #13 二次复审 ②）：卡面 错题记录.md 同步 —— 修前只改索引，卡面仍是原采用答案、
           还挂着"须裁决"的过期提示，索引与卡面对不上。改两处：答案行、红字行的状态。
        /* ★ 2026-11-05（PR #13 三次复审）：来源行也要同步 —— 修前只改答案行与红字行，
           `> 答案来源：官方答案 —— 站点答案` 原样留着，索引与卡面在"答案出自哪里"上分叉。 */
        /* ★ 2026-11-29（**实机验收暴露的真缺陷·第三个**）：**卡面形态不止一种**，原先的硬假设
           「卡面必有『## 正确答案』小节 + 必有『> 老师红笔：/ > 红字』行」在**绝大多数卡上是错的**：
             实测全库 649 张有卡面的卡 —— 缺「## 正确答案」小节的 **336 张**（52%，它们的答案段叫
             「## 正确完整过程」「## 错在哪一步」…），缺红字行的 **531 张**（82%）。
           ⇒ 后果：在这个库上点「裁决」**几乎必然失败**（实测 M0001：报"找不到「## 正确答案」答案行或
             「老师红笔」行，裁决未写盘"）⇒ 界面上刚补的裁决入口等于还是死的。
           ⇒ 修法（两条纪律同时立）：
             ① **答案段**：不再只认「## 正确答案」——按「## 正确答案 / ## 正确完整过程 / ## 正确解答 /
               ## 答案」这一组**等价标题**找，取该标题后的第一个 `**…**` 行；都找不到 ⇒
               **不改答案行**（不猜哪一行是答案）。
             ② **红字行**：认「> 老师红笔：/ > 红字…」；找不到 ⇒ **不新增**（红字本来就没落卡面，
               编一行出来是伪造）。
             ③ ★ **卡面改不动 ⇒ 不阻塞裁决**：索引才是事实的真源，卡面只是给人看的副本。
               改不动就**跳过卡面**并留痕（`faceNote`），**不**再 throw。
               ⇒ 宁可「索引已裁、卡面没同步」（界面会显示差异，可事后补），
                 也不能「因为卡面形态不同就裁不进去」（那等于裁决这条路是死的）。 */
        const stuRoot = path.dirname(file);
        const cands = [
          subject ? path.join(stuRoot, subject, String(item.dir || ''), '错题记录.md') : null,
          path.join(stuRoot, String(item.dir || ''), '错题记录.md'),
        ].filter(Boolean);
        const md = cands.find(p => fs.existsSync(p));
        if (!item.dir || !md) {
          /* 卡面文件都没有 ⇒ 同样**不阻塞**（索引已改；卡面无此卡可同步）。 */
          faceNote.push(item.id + '：卡面 错题记录.md 不存在（试过 ' + cands.join(' / ') + '）');
        } else {
          const lines = fs.readFileSync(md, 'utf8').split(/\r?\n/);
          /* ① 答案行：在**等价标题组**下找第一个 `**…**` 行。
             ⚠ 标题常带**后缀**（实测：「## 正确完整过程（红笔订正思路，已独立复算验证）」）⇒ 用**前缀**匹配，
               不是全等匹配（2026-11-29 实机验收踩到：全等匹配 ⇒ 336 张卡全判"找不到答案段"）。 */
          const ANS_H = ['## 正确答案', '## 正确完整过程', '## 正确解答', '## 答案'];
          let ai = -1, ansHead = -1, ansHeadTitle = '';
          for (const h of ANS_H) {
            const hi = lines.findIndex(l => l.trim().startsWith(h));
            if (hi < 0) continue;
            ansHead = hi; ansHeadTitle = h;
            const j = lines.findIndex((l, i) => i > hi && /^\*\*.*\*\*\s*$/.test(l.trim()));
            if (j >= 0) { ai = j; break; }
          }
          /* ② 红字行：认新旧两种前缀。 */
          let ti = lines.findIndex(l => l.startsWith('> 老师红笔：') || l.startsWith('> 红字'));
          const srcLine = '> 答案来源：' + item.answerSource + ' —— ' + item.answerSourceNote;
          const si = lines.findIndex(l => l.startsWith('> 答案来源：'));
          if (ai >= 0) lines[ai] = '**' + String(item.answer || '（未能确认）') + '**';
          else if (ansHead >= 0) {
            /* 标题在，但没有 `**…**` 独占行 ⇒ 这张卡的答案是**散文段落**（实测 M0001：
               「## 正确完整过程（红笔订正思路…）」下面是整段文字，行内加粗，没有独占的 ** 行）。
               ⇒ **不改答案行**（把散文整段替换成一行 **答案** 会毁掉人写的推导），
               只留痕说明。 */
            faceNote.push(item.id + '：卡面答案段是**散文形态**（有「' + ansHeadTitle + '」标题但无 `**…**` 独占行）⇒ 未改答案行（不毁掉人写的推导）');
          } else {
            faceNote.push(item.id + '：卡面里找不到答案段标题（已知标题组：' + ANS_H.join(' / ') + '）⇒ 未改答案行');
          }
          /* ③ 来源行：入库时 answerSourceNote 为空不会写来源行 ⇒ 此时在红字行前补一行。
             ⚠ 顺序很重要（2026-11-29 实测踩到）：`splice` 插入会**把后面的行号全部往后挤一位**
               ⇒ 先改 `lines[ti]` 再 splice ⇒ 刚写好的红字行被**挤到别处**，
               结果「答案行改了、红字行和来源行没改」（实测 neg-mark-review-gates 红了 3 条）。
               ⇒ 现在：**先**算好要写的内容、**后**做插入，插入后再按新索引写红字行。 */
          const newInkLine = (ti >= 0)
            ? '> ' + (item.inkAttribution === '老师' ? '红字（老师写的）'
              : item.inkAttribution === '未确认' ? '红字（**归属未确认**）'
                : item.inkAttribution ? ('红字（' + item.inkAttribution + '写的）') : '红字')
              + '：' + tc.teacher + ' ✔ 已裁决（' + opt.as + '，' + tc.resolvedAt + '）：' + String(opt.note).replace(/\s+/g, ' ')
              + (opt.as === '红字参考' ? ' ｜ **仅作参考，不作定案标准**' : '')
            : '';
          if (si >= 0) lines[si] = srcLine;              // 来源行在 ⇒ 原地改（不动行号）
          else if (ti >= 0) { lines.splice(ti, 0, srcLine, ''); ti += 2; }  // 插两行 ⇒ 后面行号 +2
          if (ti >= 0) {
            lines[ti] = newInkLine;
          } else {
            faceNote.push(item.id + '：卡面里没有红字行 ⇒ 未改红字行（红字本来就没落卡面，不编）');
          }
          tx().writeText(md, lines.join('\n'));
        }
      }
      ruledKeys.add(json.student + '|' + item.id);
      done.push(item.id + ' → ' + opt.as + '（红字 ' + tc.teacher + ' / 原采用 ' + tc.adopted + '）');
    }
    const notFound = ids.filter(id => !done.some(r => r.startsWith(id + ' ')) && !skipped.some(r => r.startsWith(id + ' ')));
    if (notFound.length) throw new Error(json.student + ' 库中不存在编号 ' + notFound.join(',') + '（未写盘）');
    if (done.length && !opt.dry) {
      /* 先在同一事务内撤销旧快照许可。全量生成失败时，重读磁盘、重启或仅刷新待办
         都不能恢复已失效的准入。只移除被裁决卡的缓存，重新放行仍由生成器负责。 */
      const stateFile = path.join(ROOT, '_状态.json');
      if (fs.existsSync(stateFile)) {
        const cached = readJson(stateFile);
        let changed = false;
        for (const key of ruledKeys) {
          for (const map of [cached.admit, cached.blindFresh]) {
            if (map && Object.hasOwn(map, key)) { delete map[key]; changed = true; }
          }
        }
        if (changed) tx().writeJson(stateFile, cached, { backup: false });
      }
      json.updatedAt = today();
      writeJson(file, json);
    }
    console.log('异议裁决 ' + done.length + ' 题' + (opt.dry ? '（--dry 未写盘）' : ''));
    done.forEach(x => console.log('   ' + x));
    skipped.forEach(x => console.log('   ↔ ' + x));
    /* ★ 2026-11-29：卡面同步的留痕 —— **可见但不阻断**（卡面是副本，索引才是真源）。 */
    if (faceNote.length) {
      console.log('   ⚠ 卡面未同步（**不影响裁决结果**，索引已写；可事后补）：');
      faceNote.forEach(x => console.log('     · ' + x));
    }
    if (done.length && !opt.dry) refreshAll(loadLedger());
    break;
  }

  case '假阳性清理': {
    /* ★ 2026-11-29（真实假阳性风暴，用户报障）：把**经当前判据确认不是真冲突**的
       teacherConflict 标为已澄清并留痕（**不改答案、不改来源**）。
       为什么不用「异议裁决 --as 红字参考」：那个动作会把一长串裁决说明追加进
       `answerSourceNote`，而这 10 条的**答案本来就是对的**（红笔只是划了一道线 /
       打了个叉 / 只写了答案的一个片段）⇒ 追加说明反而污染了来源注。
       ⇒ 这里走另一条路：只给 teacherConflict 打上"非冲突"的结论 + 日期 + 依据，
       **答案与来源一个字都不动**。
       ⚠ 只清**经判据确认的**假阳性：判据说它是真冲突 ⇒ 跳过（必须走人工裁决）。
       ⚠ 卡面同步：红字行的「⚠ 须裁决」提示要改成「✔ 已复核：非冲突」——
         否则卡面与索引又分叉（同一个坑的老形态）。 */
    const student = opt.student;
    if (!student) throw new Error('假阳性清理需要 --student');
    const { file, json } = findIndexFile(student);
    const ids = opt.ids ? splitIds(opt.ids) : null;
    const cleared = [], kept = [], faceFixed = [];
    for (const { item, subject } of itemsOf(json)) {
      if (ids && !ids.includes(item.id)) continue;
      const tc = item.teacherConflict;
      if (!tc || typeof tc !== 'object') continue;
      /* ① 已经标过"非冲突"的 ⇒ **只补修卡面**（第一轮写索引成功、卡面提示语没被剥掉时会留下
              "⚠ 须裁决"⇒ 卡面与索引分叉）；**不改索引**（幂等）。
         ② 未裁决的 ⇒ 走完整清理（判据复核 + 打标 + 同步卡面）。 */
      const alreadyMarked = tc.resolvedAs === '非冲突';
      if (!alreadyMarked && !teacherConflictOpen(item)) continue;
      if (!alreadyMarked && isRealInkConflict(item)) { kept.push(item.id + '（经判据仍是真冲突 ⇒ 必须人工裁决）'); continue; }
      if (!alreadyMarked) {
        if (!opt.dry) {
          tc.resolvedAt = today();
          tc.resolvedAs = '非冲突';
          tc.resolvedNote = String(opt.note || '红字未提出与采用答案不同的答案主张（红笔只标记错处或只写答案片段）');
          tc.resolvedBy = '判据复核(2026-11-29)';
        }
        cleared.push(item.id + '（红字「' + String(tc.teacher || '').slice(0, 40) + '」）');
      }
      /* 卡面同步（不留分叉）：红字行末尾那句"须裁决"要改成"已复核非冲突"。
         ⚠ **保守且幂等**（2026-11-29 实测踩到的坑）：
           ① 有些卡的红字行**已经有**一条旧的裁决留痕（"✔ 已裁决（官方答案，2026-11-14）：…"）——
              那说明这条早就被人裁决过（只是索引的 resolvedAt 后来被抹掉了）。
              ⇒ **保留它**（它写清了裁决依据，剥掉就是丢信息），
                只确保"须裁决"提示被去掉 ⇒ **绝不追加第二句**（那看起来像裁了两次）。
           ② 有些卡的"须裁决"提示措辞与入库器写的**不完全一致**
              （入库器写 " ⚠ 与采用答案不一致，组卷前须裁决（`_标记复习.mjs 异议裁决`）"，
              有的卡只有后半截）⇒ 用**宽松正则**逐条剥，别指望一次 replace 命中。
           ③ 没有旧留痕的卡 ⇒ 追加当前这一句（说明它此前确实没被裁决过）。
         ⚠ ④ **来源行也要对齐**（取证代理指出的缺口，2026-11-29）：
              索引里 `answerSourceNote` **没有**「；异议裁决(官方答案)：…」后缀（那是被覆盖掉的），
              而卡面来源行**还留着**它 ⇒ **两份事实不一致**（以后任何"索引 vs 卡面"对账门禁都会红）。
              ⇒ 卡面来源行里的「；异议裁决(…)：…」后缀必须**与索引一致地**处理：
                 索引没有 ⇒ 卡面也剥掉；索引有 ⇒ 保留。
              （本题的答案与来源本身**一个字不动**，只对齐这个"裁决后缀"。） */
      if (!opt.dry) {
        const stuRoot = path.dirname(file);
        const cands = [
          subject ? path.join(stuRoot, subject, String(item.dir || ''), '错题记录.md') : null,
          path.join(stuRoot, String(item.dir || ''), '错题记录.md'),
        ].filter(Boolean);
        const md = cands.find(p => fs.existsSync(p));
        if (md) {
          const lines = fs.readFileSync(md, 'utf8').split(/\r?\n/);
          const ti = lines.findIndex(l => l.startsWith('> 老师红笔：') || l.startsWith('> 红字'));
          if (ti >= 0) {
            let ln = lines[ti];
            const hadRuling = /✔\s*已裁决/.test(ln);
            /* 剥掉"须裁决"提示（宽松正则，逐条剥）。 */
            ln = ln.replace(/\s*⚠\s*与采用答案不一致[^\n]*$/, '');
            ln = ln.replace(/\s*⚠\s*组卷前须裁决[^\n]*$/, '');
            /* 已有旧留痕 ⇒ 保留（它已写清依据）；没有 ⇒ 补当前这一句。 */
            if (!hadRuling) {
              ln += ' ✔ 已复核：非冲突（' + tc.resolvedAt + '，红字未提出与采用答案不同的答案主张）';
            }
            lines[ti] = ln;
          }
          /* ④ 来源行对齐：索引没有「；异议裁决(…)」后缀 ⇒ 卡面也剥掉。 */
          const si = lines.findIndex(l => l.startsWith('> 答案来源：'));
          if (si >= 0 && !/异议裁决\(/.test(String(item.answerSourceNote || ''))) {
            const before = lines[si];
            lines[si] = before.replace(/；异议裁决\([^）]*\)[^\n]*$/, '');
            if (lines[si] !== before) { faceFixed.push(item.id + '（来源行裁决后缀）'); }
          }
          tx().writeText(md, lines.join('\n'));
        }
      }
    }
    if (cleared.length && !opt.dry) { json.updatedAt = today(); writeJson(file, json); }
    console.log('假阳性清理 ' + cleared.length + ' 题' + (opt.dry ? '（--dry 未写盘）' : '') +
      (faceFixed.length ? '；卡面提示语同步 ' + faceFixed.length + ' 张' : ''));
    cleared.forEach(x => console.log('   ✔ ' + x));
    kept.forEach(x => console.log('   ↔ ' + x));
    if ((cleared.length || faceFixed.length) && !opt.dry) refreshAll(loadLedger());
    break;
  }

  case '撤归档': {
    if (!opt.student || !opt.ids) throw new Error('撤归档需要 --student 与 --ids');
    const r = actUnarchive(opt.student, splitIds(opt.ids), opt.to, opt.note, !opt.dry, opt.subject);
    console.log(`已撤归档 ${r.rows.length} 题（${opt.student}）${opt.dry ? '（--dry 未写盘）' : ''}`);
    r.rows.forEach(x => console.log('   ' + x));
    r.skipped.forEach(x => console.log('   ↔ ' + x));
    if (!opt.dry) refreshAll(loadLedger());
    break;
  }

  case '同步': {
    if (!opt.file) throw new Error('同步需要 --file 指向首页导出的 ctb-sync-*.json');
    if (!fs.existsSync(opt.file)) throw new Error('文件不存在：' + opt.file);
    const pkg = readJson(opt.file);
    const ledger = loadLedger();
    const ledgerBeforeSync = JSON.parse(JSON.stringify(ledger));
    const byId = new Map(ledger.batches.map(b => [b.paperId, b]));
    const added = [], merged = [], changes = new Map();
    /* 批次号只在一座库内唯一。逐卷核对不可变身份，整包通过后才写盘。 */
    if (pkg.papers !== undefined && !Array.isArray(pkg.papers)) throw new Error('同步包 papers 必须是数组');
    for (const nb of (pkg.papers || [])) {
      if (!validLedgerShape({ batches: [nb] })) throw new Error('同步包批次身份无效：须含规范 paperId、student、date 与非空 items');
      const { paperId, student, date } = nb;
      if (changes.has(paperId)) throw new Error('同步包批次号重复：' + paperId);
      const subject = nb.subject || '', items = nb.items.map(id => id.toUpperCase());
      if (typeof subject !== 'string' || new Set(items).size !== items.length) throw new Error('同步包学科无效或题号重复：' + paperId);
      const ex = byId.get(paperId);
      if (ex && (ex.date !== date || !samePaper(ex, student, subject, items))) {
        throw new Error('同步包批次身份冲突：' + paperId + ' 的学生、学科、日期或题目顺序与台账不一致');
      }
      if (nb.results != null && (typeof nb.results !== 'object' || Array.isArray(nb.results))) {
        throw new Error('同步包批次 ' + paperId + ' 的 results 须为按题号记录的对象');
      }
      /* 只交给 actGrading 发生变化的题，避免把旧题的日期、笔记、判分人改成此次同步值。 */
      const pairs = [], seen = new Set();
      for (const [key, result] of Object.entries(nb.results || {})) {
        const id = key.toUpperCase();
        if (!items.includes(id)) throw new Error('同步包编号 ' + id + ' 不在批次 ' + paperId + ' 中');
        if (seen.has(id)) throw new Error('同步包批次 ' + paperId + ' 有重复编号：' + id);
        seen.add(id);
        if (result == null || result === '') continue;
        if (!OK_RES.includes(result)) throw new Error('同步包非法结果：' + id + '=' + result);
        if (ex?.results?.[id] !== result) pairs.push(id + '=' + result);
      }
      const gradedAt = nb.gradedAt ? validDate(nb.gradedAt, '同步包 gradedAt') : null;
      changes.set(paperId, { pairs: pairs.join(','), day: gradedAt || ex?.gradedAt || date });
      if (ex) {
        if (pairs.length) merged.push(paperId);
      } else {
        ledger.batches.push({ paperId, date, student, subject, items, title: nb.title || '', status: nb.status || '待批改',
          results: {}, gradedAt, source: '首页(待同步)', note: nb.note || '' });
        added.push(paperId);
      }
    }
    // v2.2：首页可以标记「撤归档」，动作随同步包回来落库（网页只标记、写盘走本工具）。
    for (const ua of (Array.isArray(pkg.unarchive) ? pkg.unarchive : [])) {
      if (!ua || !ua.student || !Array.isArray(ua.ids) || !ua.ids.length) continue;
      const r = actUnarchive(ua.student, splitIds(ua.ids.join(',')), ua.to, ua.note || '首页撤归档（同步包落库）', true, ua.subject);
      console.log(`撤归档（${ua.student}）：${r.rows.join(' ; ') || '无变化'}`);
      r.skipped.forEach(x => console.log('   ↔ ' + x));
    }
    if (added.length) writeJson(LEDGER, ledger);
    /* 保持历史 Elo 事件顺序：先处理新卷，再处理既有卷的增量。 */
    for (const pid of [...added, ...merged]) {
      const { pairs, day } = changes.get(pid);
      if (!pairs) continue;
      const r = actGrading(pid, pairs, day, '同步包回录', undefined, ledgerBeforeSync);
      console.log('批次 ' + pid + ' 已回录（' + r.batch.status + '）');
      r.log.forEach(l => console.log('   ' + l.id + ' ' + l.res + ' → ' + l.status + ' · 建议复习 ' + l.nextDue));
    }
    const res = refreshAll(loadLedger());
    console.log('同步完成：新建批次 ' + (added.length ? added.join(', ') : '无') + (merged.length ? '；增量回录 ' + merged.join(', ') : ''));
    res.forEach(r => { const g = {}; r.rows.forEach(x => g[x.status] = (g[x.status] || 0) + 1); console.log('   ' + r.student + '：' + JSON.stringify(g)); });
    break;
  }

  default:
    console.log('未知动作：' + action + '\n可用：组卷 / 批改 / 撤批 / 突击 / 撤突击 / 突击记录 / 归档 / 撤归档 / 迁移 / 同步 / 状态');
    process.exitCode = 2;
}

/* ★ 2026-10-30（审计 D01）：动作全部跑完才提交事务。
   走到这里 = 本动作成功；中途 `throw` / `process.exit(2)` 都不会经过这一行
   ⇒ `process.on('exit')` 钩子把这一批文件整体退回原样（这就是"要么全成、要么全退"）。 */
commitTx();
/* ★ 2026-11-23（审计 D-07）：revlog 在事务提交**之后**落盘 —— 回滚路径不会再留下
   "没发生的批改"的日志行（修前 append 不可回滚，失败也留行 ⇒ 假账）。 */
flushRevlog();

if (opt.refresh) {
  /* ★ 2026-11-09 清债：PS1 生成器已退役删除，改跑 Node 生成器（镜像 _服务端.mjs runGen 参数）。
   * ★ 2026-12-01（T4）：改前
   *     const r = spawnSync(..., { stdio: 'ignore', ... });
   *     console.log(r.status === 0 ? '状态包已刷新' : '状态包刷新失败，请手动重跑：…');
   *   有三个错叠在一起：
   *     ① `r.status === null`（spawn 根本没起来）与「非零退出」被合并成同一句话 ⇒ 看不出真因；
   *     ② `stdio:'ignore'` 把 stderr 吞了 ⇒ 门禁的真实报错一个字都看不到；
   *     ③ **不改变主动作的退出码** ⇒ 盲解录入/批改报"成功"而状态包没刷新
   *        ⇒ 界面显示旧数据，用户以为没生效而**重复录入**。
   *   现在：区分「spawn 失败」与「非零退出」、把 stderr 摘出来、**失败时主动作也判红**
   *   （退出码置 1），并明确告知"状态包未刷新，界面可能仍是旧数据"。 */
  const r = spawnSyncWithTimeout(process.execPath, [toolPath('生成状态.mjs')],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], cwd: ROOT, env: Object.assign({}, process.env, { CTB_DATA: ROOT }) },
    TIMEOUT.GENERATOR);
  if (r.timedOut) {
    console.error('✖ 状态包刷新失败：子进程超时（' + TIMEOUT.GENERATOR + 'ms，已杀整棵进程树）——' + r.reason);
    console.error('  ⚠ 状态包**未刷新**，界面可能仍是旧数据（别以为刚才的录入没生效而重复录入）。');
    console.error('  → 手动重跑：node 生成状态.mjs');
    process.exitCode = 1;
  } else if (r.status === null) {
    console.error('✖ 状态包刷新失败：**spawn 没能启动**生成器（不是"生成器跑失败"）——' + (r.error ? String(r.error.message || r.error) : '未知原因'));
    console.error('  ⚠ 状态包**未刷新**，界面可能仍是旧数据（别以为刚才的录入没生效而重复录入）。');
    console.error('  → 手动重跑：node 生成状态.mjs');
    process.exitCode = 1;
  } else if (r.status !== 0) {
    const tail = String(r.stderr || r.stdout || '').trim().split(/\r?\n/).filter(Boolean).slice(-8).join('\n   ');
    console.error('✖ 状态包刷新失败：生成器退出码 ' + r.status + (tail ? '：\n   ' + tail : ''));
    console.error('  ⚠ 状态包**未刷新**，界面可能仍是旧数据（别以为刚才的录入没生效而重复录入）。');
    console.error('  → 手动重跑：node 生成状态.mjs');
    process.exitCode = 1;
  } else {
    console.log('状态包已刷新');
  }
}
