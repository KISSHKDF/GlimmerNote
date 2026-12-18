#!/usr/bin/env node
/**
 * 错题本·盲解准入工具（v1.8）—— 「所有错题必须盲解一次」的唯一执行入口
 *
 * 原则（2026-10-06 用户拍板）：
 *   每道错题在进组卷池之前，必须由一个**不带录入上下文**的解题者只看题干独立做一遍，
 *   结果与索引 answer 逐字对照：一致 → 已通过（可组卷）；不一致 → 回原卷核实，
 *   是转录错误就修题干、是录入答案错就修答案，修完必须**重新盲解**才算数。
 *
 * 为什么必须盲解：录入者自证有盲区——解题视角与转录视角不同。
 *   实证：国庆假期作业2 首轮盲解揪出清稿 Q3 选项第三项误转录（原卷印 (+5)，转录看串行），
 *         而 22 题判定本身全部一致；学生B数学三卡首轮 16 小题全一致但抓出 M0002 空线错位。
 *
 * 状态词（写进 _索引.json 的 blindStatus，勿手写别的词）：
 *   未盲解   —— 入库后还没独立重做过（默认值，禁止组卷）
 *   待双路   —— 只跑完一路（v2.5 全量双路：另一路没跑，禁止组卷）
 *   已通过   —— **两路**独立解题结果都与录入 answer 一致（可组卷）
 *   不一致   —— 任一路与录入不符，待回原卷核实（禁止组卷）
 *   已修正   —— 曾不一致，核实后改了题干/答案，并**两路都重新盲解通过**（可组卷）
 *
 * v2.5（2026-10-09 用户拍板「全量双路」）：
 *   入库题必须由**两个互不通气的独立解题者**各做一遍（图形题每路仍是"文字层＋图形层"两层），
 *   两路一致才准入。起因：v1.9 全量复核实测 8 处"不一致"里有 3 处（学生B M0001/M0004/M0006）
 *   是**解题者自己算错**——单路盲解分不清"题错"还是"人错"。
 *   明细落独立真源 `_盲解双路.json`（键 = 学生|编号，lane1/lane2 各存 verdict/at/solver/note），
 *   本文件是**唯一写入入口**；_索引.json 的 blindStatus 存**合成后**的准入态，消费方（组卷门禁、
 *   首页徽章）零改动即可正确拦截「待双路」。
 *
 *   2026-10-28 起：录入/批量 与 迁移双路/同步双路 落结论时**顺带补 answerSource**——
 *   「两路都通过、两路指纹相等」在契约里就是「独立判卷」，而准入判据要的正是这个字段；
 *   此前没人写它，导致不走配方建卡的批次永久欠账。只补字段缺失/空串的卡，
 *   **已有非空值（人工判断）一律不覆盖**，详见 fillAnswerSource 的注释。
 *
 * 用法（node _盲解复核.mjs <动作> [参数]）：
 *   清稿   [--student 学生B] [--subject 数学] [--all] [--ids M0001,M0002]
 *          → 生成无答案清稿 <库根>\_盲解\<学生>-<学科>-盲解清稿.md
 *          默认只列"两路都还没过"的题；--all 列全部；--ids 点名。
 *   录入   --student 学生B --id M0001 --verdict 一致 [--lane 1|2] [--solver "子代理(无上下文)"] [--date] [--note]
 *   批量   --student 学生B --results "M0001=一致,M0002=不一致" [--lane 1|2] [--solver] [--date] [--note]
 *   双路   [--student 学生B] [--subject 数学] → 打印每卡两路明细与合成态（人读）
 *   迁移双路 [--dry]      → 把 v1.9 的单路结论搬进双路台账的 lane1（一次性；搬完这些卡变「待双路」）
 *   状态   [--student 学生B]        → 盲解覆盖率与逐题状态
 *   门禁   [--student 学生B]        → 有未通过（含待双路）的在册题则退出码 1（可接 CI/组卷前自检）
 *                                    空集（筛选 0 条）也判失败，除非显式 --allow-empty
 *                                    `--json` 与人类模式同一次判定、同一退出码，输出
 *                                    { ok, problems:[id[原因]], cards:{"学生|编号":新鲜度} }
 *   任意动作加 --refresh 完成后自动重建状态包（生成状态.mjs）
 *
 * ⚠ 2026-10-09 修：`门禁 --json` 原先在判定之前 break，人类模式 exit 1 而机器通道 exit 0——
 *   消费方（_标记复习.mjs 的组卷口、生成状态.mjs 的准入徽章）看到的是永远绿灯。见 §门禁五律。
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { spawnSync } from 'child_process';
/* ★ 2026-12-01（T3）：子进程**强制超时 + 杀进程树**（`--refresh` 跑生成器原先没有 timeout
   ⇒ 生成器卡住 = 永久挂死）。 */
import { spawnSyncWithTimeout, TIMEOUT } from './_子进程超时.mjs';
import { fileURLToPath } from 'url';
import { libraryRoot, toolPath } from './_库根.mjs';
import { readJsonStrict, writeJsonAtomic, acquireLibLock, writeTextAtomic } from './_安全写.mjs';
/* ★ 2026-11-04（M1·实测）：参数解析改走**唯一实现** `_参数.mjs`。 */
import { parseArgs, COMMON_VALUE_FLAGS } from './_参数.mjs';
import { indexFiles } from './_题库发现.mjs';
/* ★ 2026-12-01（T5 判据收敛）：图形签名的唯一实现（与 `_作答门禁.mjs` 共用）。 */
import { figureSignatureV2 as figureSignatureV2Shared, figureSignatureV3 as figureSignatureV3Shared } from './_图形签名.mjs';
/* ★ 2026-11-12（审计 F04）：`answerSource` 取值契约与合格性判据的唯一真源。 */
import { isAcceptableSource } from './_来源.mjs';
import { blindAnswerFingerprint, currentBlindPair } from './_盲解答案.mjs';
/* ★ 2026-11-29：红字归一化收敛到 `_红字冲突.mjs`（唯一真源，避免两处各抄一份必然漂移）。 */
import { normInk } from './_红字冲突.mjs';
import { assertReviewRegistration } from './_复核队列.mjs';

/* ★ 2026-10-23 程序与数据分家：ROOT 现在是**用户库根**，不再是"本脚本所在目录"。
   兄弟工具一律用 toolPath(...)，见 _库根.mjs。 */
const ROOT = libraryRoot();
/* ★ 2026-10-30（外部审计 D02）：跨进程写锁（壳 / HTTP 服务端 / 命令行三条通道共用同一把，见 _安全写.mjs）。
   本工具是「读出来 → 改内存 → 写回去」的模式：没有这把锁时，另一个通道可以在两者之间插进来，
   两边各写一份原子文件，**后完成的那个把前一个的修改整段丢掉**（审计复现的现场）。
   锁从进程启动持有到退出（工具都是短命进程，登记式持锁最省事也最少漏）。 */
const __releaseLibLock = acquireLibLock(ROOT, { label: '_盲解复核' });
process.on('exit', __releaseLibLock);
const OUTDIR = path.join(ROOT, '_盲解');
const LANEDB = path.join(ROOT, '_盲解双路.json');
const VERDICTS = { '一致': '已通过', '通过': '已通过', '不一致': '不一致', '修正': '已修正', '已修正': '已修正', '待复核': '不一致' };
const VERIFIED = ['已通过', '已修正'];

/* ---------- v2.5 双路台账（唯一真源；本文件是唯一写入入口） ----------
   ⚠ 2026-10-10（BUG-01/02）：旧写法 `if (!j.lanes || typeof j.lanes !== 'object') j.lanes = {}`
   + `fs.writeFileSync` ⇒ 形状异常时把 205 条双路盲解结论当空台账，随后 saveLanes 直接把真源清空；
   写入还是「先截断再写」，写一半被杀就留半截 JSON。统一走 _安全写.mjs。 */
function loadLanes() {
  if (!fs.existsSync(LANEDB)) return { note: '盲解双路台账：键=学生|编号；lane1/lane2 各存 {verdict,at,solver,note,fixed}', lanes: {} };
  return readJsonStrict(LANEDB, { shape: j => !!j.lanes && typeof j.lanes === 'object' && !Array.isArray(j.lanes), what: 'lanes 对象', label: '_盲解双路.json' });
}
function saveLanes(o) { writeJsonAtomic(LANEDB, o, { backup: true }); }
/** 由两路明细合成准入态（blindStatus 的唯一来源）
 *  overruled：Lead 回原卷/复核后判定"该路结论是解题者自己错，卡本身没问题"——留痕但不算冲突。 */
function composeStatus(l) {
  const one = l && l.lane1, two = l && l.lane2;
  // pass：该路通过；或该路判「不一致」但经 Lead 裁定为**解题者自误**（overruled）→ 留痕但不算冲突
  const pass = x => x && (x.verdict === '已通过' || x.verdict === '已修正' || (x.verdict === '不一致' && x.overruled));
  const bad = x => x && x.verdict === '不一致' && !x.overruled;
  if (!one && !two) return '未盲解';
  if (bad(one) || bad(two)) return '不一致';
  if (!one || !two) return '待双路';
  if (pass(one) && pass(two)) return (one.verdict === '已修正' || two.verdict === '已修正' || one.fixed || two.fixed) ? '已修正' : '已通过';
  return '待双路';
}
/** 题干指纹 v1（只含纯文本）：**保留**用于比对老卡的历史指纹，不要改它的算法。
 *  v2（含图形）实现见下方 `fingerprint()`——那才是新记录使用的。 */
const fingerprintV1Legacy = text => crypto.createHash('sha256').update(String(text).replace(/\s+/g, ' ').trim(), 'utf8').digest('hex').slice(0, 12);
const blindVerified = it => VERIFIED.includes(it.blindStatus) && !!it.blindFingerprint;

/* ---------- 答案来源顺带补录（2026-10-28） ----------
 * 为什么放在这里：盲解两路都是「不带录入上下文、独立解题，结果与索引 answer 一致」，
 * 这在取值契约 `recipes/_core/base.md` 的取值表里就是「独立判卷」。但本工具从建起只写
 * blindStatus / blindSolver / blindNote / blindFingerprint，**从不碰 answerSource**；
 * 而 `_标记复习.mjs` 的准入判据要求 answerSource 有非红笔第二来源
 * （`_标记复习.mjs:426-430` 是该判定的唯一实现）⇒ 凡不走配方建卡、事后也没人工补的批次，
 * 这笔账就永久挂着。2026-10-28 实测：一个学生库里 96 张被准入拦在组卷池外，
 * 逐张查下来**盲解全部已过**，缺的只是没人把「独立判卷」这四个字写回去。
 *
 * 边界（**宁可不写，也不猜**）——任何一条不满足即返回 null：
 *   ① 只补「字段不存在 或 值为空串」的卡。**已有非空值代表人工下过判断**
 *      （实测样本：某卡 M0029 的「仅红笔」——卷面印刷数值无法辨认，人工刻意留待定案）。
 *      它没过程序判据，不等于它错；机器无权静默推翻一个人的判断。
 *   ② 必须**两路都通过**、且**两路指纹非空且相等**。只跑一路不写：那还可能是解题者自己错
 *      （这正是本工具 v2.5 「双路才准入」那条铁律的由来）。
 *   ③ 只写与准入判据同前缀的词。红笔不是来源（base.md 第 13 条），绝不臆造
 *      「老师批改」这类会被门禁拒、又无法指着证据复核的值。
 */
/* ★ 2026-11-12（审计 F04）：`AS_PREFIX_OK` / `AS_EXACT_OK` 两个常量与下面的 `answerSourceOk`
   已收敛到 `_来源.mjs`（本文件与 `_标记复习.mjs` 原先各抄一份同一判据 —— 那段注释自己就写着
   "两处各抄一份必然漂移 —— 见 L-530 族"）。本文件只保留"独立来源怎么证"（双路盲解均通过）。 */
/* ★ 2026-11-07（红字归属，用户裁定 · 第二次收紧）：**卷面红字绝大部分不是老师批的**
 *  （孩子自己批改/订正、同学互批、家长帮批）⇒ 红字**只能作普通参考，不能作定案标准**。
 *  ⇒ 「老师定案」**即使确认是老师写的也不能单独成立**：老师也会抄错题本、也会批漏。
 *  修前：AS_PREFIX_OK 含「老师定案」——那**就是**红字来源，等于把红字当第二来源放行；
 *        后来一版改成"归属=老师且原文落库即可过" —— 仍是同一个错：**把红字当权威**。
 *  修后：「老师定案」是红字来源，**单靠自己一律不合格**；只有当这张卡的答案另有
 *        与红笔无关的独立来源（双路盲解已验证）时才成立 —— 放行理由是"答案本身站得住"，
 *        不是"老师写的所以对"。
 *  `inkAttribution` 降级为"如实记录红字是谁写的"，不再参与答案权威性判定。
 *  与 `_标记复习.mjs` 的 answerSourceOk 同口径（两处各抄一份必然漂移 —— 见 L-530 族）。 */
const normAns = normInk;
const inkAttrOf = it => String((it && it.inkAttribution) || '').trim();
const inkHasText = it => typeof (it && it).teacherAnswer === 'string' && String(it.teacherAnswer).trim() !== '';
const answerIsRedInk = it => inkHasText(it) && normAns(it.teacherAnswer) === normAns(it.answer);
function answerSourceOk(it) {
  const s = String((it && it.answerSource) || '').trim();
  if (!s) return false;
  /* 合格性判据 → `_来源.mjs`（唯一真源）；本文件只提供"独立来源怎么证"（双路盲解均通过）。 */
  return isAcceptableSource(s, { independentProof: VERIFIED.includes(String((it && it.blindStatus) || '')) });
}
function fillAnswerSource(it, rec, { dry = false } = {}) {
  if (!it || !currentBlindPair(it, rec)) return null;
  const l1 = rec.lane1, l2 = rec.lane2;
  if (!l1 || !l2) return null;                                                                    // ② 只跑了一路
  if (!VERIFIED.includes(l1.verdict) || !VERIFIED.includes(l2.verdict)) return null;
  const fp1 = String(l1.fp || ''), fp2 = String(l2.fp || '');
  if (!fp1 || !fp2 || fp1 !== fp2) return null;                                                   // ② 两路指纹
  if (answerSourceOk(it)) return null;                                                            // 已是合法值
  if (Object.prototype.hasOwnProperty.call(it, 'answerSource') && String(it.answerSource).trim() !== '') return null;   // ① 人工值
  const hasThird = /第三路/.test(String(l1.solver || '') + String(l2.solver || ''));
  const value = hasThird ? '独立判卷（双路盲解×2＋第三路独立复核一致）' : '独立判卷（双路盲解×2 一致）';
  /* 注记要能指着它复核：两路各自的日期/解题者 + 指纹。solver 自带日期时不再前缀（免重复）。 */
  const side = (l, n) => { const at = String(l.at || '?'), sv = String(l.solver || '?'); return sv.startsWith(at) ? sv : at + ' 第' + n + '路（' + sv + '）'; };
  const note = (side(l1, 1) + ' 与 ' + side(l2, 2) + ' 无上下文独立解题，均与录入答案一致，指纹 ' + fp1).slice(0, 480);
  if (!dry) { it.answerSource = value; it.answerSourceNote = note; }
  return value;
}

const argv = process.argv.slice(2);
/* ★ 2026-11-16（试运行回填坑③）：--data 支持。本工具**顶层**求值 libraryRoot()（持有库锁需要根），
   而 _库根.mjs 的 --data 惯例是"先落 CTB_DATA 再解析"——原先只在头注里写"只认 CTB_DATA"，
   AGENT 按其余工具的 --data 惯例调用就静默落错库（试运行 P0153 批次实测踩到）。
   修法与 _配方.mjs 同一条路：parseArgs 之后、libraryRoot() 之前显式落 env。
   ⚠ parseArgs 在下面才构造 ⇒ 这里用 argv 直扫（与其它 --data 惯例一致的预处理形态）。 */
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--data' && argv[i + 1] && !argv[i + 1].startsWith('--')) {
    process.env.CTB_DATA = path.resolve(argv[i + 1]);
    break;
  }
}
/* ★ 2026-11-04（M1·实测）：参数解析改走**唯一实现** `_参数.mjs`。
   原先这里是"下一个参数像不像 flag 决定它是不是值"的自抄解析器 ⇒
   值以 `--` 开头时会被**解析成另一个 flag**（凭空打开一个开关）。
   现在：已知带值 flag **无条件消费下一个参数**（哪怕它长得像 flag）。 */
const { action, opt } = parseArgs(argv, {
  valueFlags: [
    ...COMMON_VALUE_FLAGS,
    'review-task', 'review-token', 'review-revision',
    // 本工具专属的带值 flag（**布尔开关不要列进来**）：
    //   all/consistent/dry/force/refresh/upgrade/overruled/allow-empty/allowEmpty 是开关 ——
    //   列进来会把后面的 flag 吃掉。
  ],
  /* ★ 2026-11-05（PR #13 复审 ①）：写盘工具一律严格模式 —— 拼错的开关（如 --dryy）当场报错，绝不静默丢弃后真写盘。
     清单 = 本文件用到的布尔开关（机扫 opt.x / val('x') 后人工核对），新增开关必须同步加进来，否则会被拒。 */
  boolFlags: ['all', 'allow-empty', 'allowEmpty', 'consistent', 'dry', 'force', 'json', 'overruled', 'refresh', 'upgrade', 'help', 'h'],
});
const dstr = x => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
const today = () => dstr(new Date());

function readJson(p) { return readJsonStrict(p, { label: path.basename(p) }); }
function writeJson(p, o) { writeJsonAtomic(p, o, { backup: true }); }
/* 索引形状守卫：两种合法形态（学科级 items[] / 学生级 subjects{}）之外一律拒绝，
   免得"卡片还在文件里但谁都看不见"却被照样重写（同 _标记复习.mjs 的理由）。 */
const IDX_SHAPE = j => Array.isArray(j.items) || (!!j.subjects && typeof j.subjects === 'object' && !Array.isArray(j.subjects));
const readIndexFile = p => readJsonStrict(p, { shape: IDX_SHAPE, what: 'items 数组或 subjects 对象', label: path.basename(p) });

/* 2026-11-12（审计 F05）：本函数已收敛到 `_题库发现.mjs`（零副作用共享模块）。
   原先 8 个工具各抄一份，实测 3 种实现（本文件那份与 SB 口径不同）⇒ 改一处漏一处且各自测试全绿。 */
/** 索引（已解析对象）→ [{item, subject, student, dirAbs}]，兼容学科级(items)与学生级(subjects)两种形态。
 *  注意：必须传已解析对象，传入文件路径会返回副本、改动不落盘（曾因此静默丢写）。 */
function itemsOfJson(j, base) {
  const out = [];
  if (Array.isArray(j.items)) {
    for (const it of j.items) out.push({ item: it, subject: j.subject || '', student: j.student, dirAbs: path.join(base, it.dir) });
  }
  if (j.subjects) {
    for (const [name, v] of Object.entries(j.subjects)) {
      for (const it of (v.items || [])) out.push({ item: it, subject: name, student: j.student, dirAbs: path.join(base, name, it.dir) });
    }
  }
  return out;
}
function itemsOf(file) { return itemsOfJson(readJson(file), path.dirname(file)); }
function allItems() { const a = []; for (const f of indexFiles(ROOT)) { const list = itemsOf(f); for (const x of list) a.push({ ...x, file: f }); } return a; }

/* ══════════════════ 题干.html 进程内缓存（2026-12-10 · 性能） ══════════════════
   **为什么要**（CPU profile 实测，真库 687 张卡，非假设）：
     `门禁 --json` 整轮 2.9 s，其中 `readFileUtf8` 自身占 **2.06 s**，且按调用栈聚合是
     **同一张卡的同一个 `题干.html` 被读了 3 次**：
        stemOf()              937 ms
        figureSignatureV2()   891 ms   ← 由 currentFingerprint → freshState 调用
        isFigureCard()        191 ms
     而全库 `题干.html` 合计只有 **565 KB** ⇒ 这不是 I/O 带宽问题，是
     **687×3 ≈ 2061 次 open/stat/read 的固定开销**（每次约 1 ms）。
     一次读、三处共用后，理论省下约 1.4 s（实测见提交说明）。

   ⚠ **缓存安全边界（写清，否则以后会有人被旧值骗）**：
     本工具的写动作只写**索引**（blindStatus / blindFingerprint / answerSource）与
     清稿文件（`writeTextAtomic` 到 `_盲解/`），**从不改写卡的 `题干.html`**
     （全文件 grep 已核：没有任何 `writeXxx` 落在 题干.html 上）。
     所以"进程内只读一次"与"每次都读"**等价**。
     若将来新增会改 `题干.html` 的动作，**必须**先 `stemHtmlCache.clear()`（或按目录 delete）。
   ⚠ 文件不存在也缓存（`null`）：否则 `existsSync` 仍会被反复调，省不下来。 */
const stemHtmlCache = new Map();
function stemHtmlOf(dirAbs) {
  if (stemHtmlCache.has(dirAbs)) return stemHtmlCache.get(dirAbs);
  let v = null;
  try { v = fs.readFileSync(path.join(dirAbs, '题干.html'), 'utf8'); } catch { v = null; }
  stemHtmlCache.set(dirAbs, v);
  return v;
}

/** 该卡是否图形题：题干.html 含 svg/img，或存在题图.jpg —— 决定"图形层"是否必需。
 *  v2.5 起因：本轮全量双路里，图形层分片两次卡死（fig-07/09 等），而门禁只认"有没有结论"、
 *  不认"图形层有没有跑到"，于是 7 题被核成"无法判定"却无人报警，白跑一轮。 */
function isFigureCard(dirAbs) {
  const h = stemHtmlOf(dirAbs);
  if (h && (/<svg[\s\S]*?<\/svg>/i.test(h) || /<img\b/i.test(h))) return true;
  return fs.existsSync(path.join(dirAbs, '题图.jpg'));
}
function splitIds(s) { return String(s || '').split(/[,;\s]+/).map(x => x.trim().toUpperCase()).filter(Boolean); }
function findFile(student) {
  for (const f of indexFiles(ROOT)) { const j = readJson(f); if (j.student === student) return f; }
  fail('找不到学生索引：' + student);
}
/* 2026-10-23 修（多学科学生）：`findFile` 只返回**第一个**该学生的索引文件。
   一个学生拆成多份学科级索引时（旧库遗留形态，实测见过：同一 `student` 的
   `<库根>\<小名>\数学\_索引.json` 与 `<库根>\<小名>\英语\_索引.json` 各一份），
   查卡会只查第一个命中的那个（数学），于是英语的 E0001 被判「编号不在该生库中」。
   改为：把该学生的**全部**索引合并成一张 map，键仍用裸编号（同学科内唯一即可；
   跨学科编号前缀不同：M/C/P/E，天然不撞）。 */
function indexFilesOf(student) {
  const out = [];
  for (const f of indexFiles(ROOT)) { const j = readJson(f); if (j.student === student) out.push(f); }
  if (!out.length) fail('找不到学生索引：' + student);
  return out;
}
function mergedItems(student) {
  const map = {}, info = {}, docs = {}, dup = [];
  for (const f of indexFilesOf(student)) {
    const j = readJson(f);
    docs[f] = j;                       // 保留已解析对象，改动的 item 就是它的引用，回写才有意义
    for (const { item, dirAbs, subject } of itemsOfJson(j, path.dirname(f))) {
      if (map[item.id]) dup.push(item.id);
      map[item.id] = item;
      info[item.id] = { dirAbs, subject, file: f };
    }
  }
  if (dup.length) fail('学生 ' + student + ' 的多个索引里编号重复：' + [...new Set(dup)].join(','));
  return { map, info, docs };
}

/* ---------- 题干 → 纯文本（清稿用；不泄漏答案） ---------- */
export function stemToText(html) {
  if (!html) return '';
  let s = String(html);
  s = s.replace(/<svg[\s\S]*?<\/svg>/g, '\n【此处为图形区域，本清稿不含图；若题设文字不足以定解，请明确指出缺什么信息】\n');
  s = s.replace(/<span class="fr">\s*<span class="nu">([\s\S]*?)<\/span>\s*<span class="de">([\s\S]*?)<\/span>\s*<\/span>/g, '($1)/($2)');
  s = s.replace(/<sup>([\s\S]*?)<\/sup>/g, '^($1)');
  s = s.replace(/<span class="blank"[^>]*>\s*<\/span>/g, '________');
  /* 加点/着重号 → 字后跟组合点 U+0307（清稿里"这个字被点出来了"要能看出来）。
     ⚠ 2026-10-25 晚：正则从写死 `class="rd"` 放宽成 `class="rd[^"]*"`——
     因为新增了 `rd-above`（数学循环节，点在字上）这类组合写法。放宽对老数据**逐字等价**
     （老数据只有 class="rd"，两种正则产出同一个字符串），所以盲解指纹不变；但若不放宽，
     以后任何人给标记加一个修饰类，纯净文本就会变 ⇒ 全库指纹失效（L-579 同族）。 */
  s = s.replace(/<span class="rd[^"]*">([\s\S]*?)<\/span>/g, '$1\u0307');
  s = s.replace(/<\/(p|div|tr|table|h[1-6]|article|section)>/g, '\n');
  s = s.replace(/<br\s*\/?>/g, '\n');
  s = s.replace(/<\/t[dh]>/g, ' | ');
  s = s.replace(/<t[dh][^>]*>/g, '');
  s = s.replace(/<[^>]+>/g, '');
  s = s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"');
  s = s.replace(/[ \t]+/g, ' ');
  s = s.split('\n').map(x => x.trim()).filter((x, i, a) => !(x === '' && a[i - 1] === '')).join('\n').trim();
  return s;
}
function stemOf(x) {
  const html = stemHtmlOf(x.dirAbs);
  if (html) {
    const txt = stemToText(html);
    if (txt) return { text: txt, src: '题干.html' };
  }
  // 无题干.html 时退回「错题记录.md 的 **原题**：」段（逐字转录，比索引 question 摘要完整）
  const rec = originalFromRecord(x.dirAbs);
  if (rec) return { text: rec, src: '错题记录.md 原题' };
  return { text: String(x.item.question || '').trim(), src: '索引 question' };
}
/** 从错题记录.md 抽「**原题**：」段（只取题干，不含解答/正解） */
function originalFromRecord(dirAbs) {
  const p = path.join(dirAbs, '错题记录.md');
  if (!fs.existsSync(p)) return '';
  const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);
  const i = lines.findIndex(l => /^\*\*原题\*\*/.test(l.trim()));
  if (i < 0) return '';
  const out = [lines[i].trim().replace(/^\*\*原题\*\*[：:]\s*/, '')];
  for (let k = i + 1; k < lines.length; k++) {
    const l = lines[k].trim();
    if (l === '' || /^#/.test(l) || /^\*\*/.test(l)) break;
    out.push(l);
  }
  return out.join(' ').trim();
}

/** 台账（真源）→ 索引「盲解派生字段」（blindStatus 缓存 + answerSource 补录）；返回 {changed, drift, srcFilled} */
function syncIndexFromLanes(lanes, { dry = false } = {}) {
  let changed = 0, drift = 0, srcFilled = 0;
  for (const f of indexFiles(ROOT)) {
    const j = readJson(f);
    let touched = false;
    for (const { item } of itemsOfJson(j, path.dirname(f))) {
      const key = j.student + '|' + item.id;
      const l = lanes.lanes[key];
      if (!l) continue;
      const want = composeStatus(l);
      if (item.blindStatus !== want) {
        if (VERIFIED.includes(item.blindStatus) || VERIFIED.includes(want)) drift++;
        if (!dry) { item.blindStatus = want; touched = true; }
        changed++;
      }
      if (fillAnswerSource(item, l, { dry })) { srcFilled++; if (!dry) touched = true; }
    }
    if (touched) { j.updatedAt = today(); writeJson(f, j); }
  }
  return { changed, drift, srcFilled };
}

/* ---------- 动作 ---------- */
const fail = msg => { console.error('✖ ' + msg); process.exit(2); };
const targets = () => allItems().filter(x =>
  (!opt.student || x.student === opt.student) &&
  (!opt.subject || x.subject === opt.subject) &&
  (!opt.ids || splitIds(opt.ids).includes(x.item.id)));
/** 题干指纹（**v2：含图形**）。
 *  ⚠ BUG-08（2026-10-11 修）：v1 指纹只对 `stemToText()` 的**纯文本**取哈希，而 `stemToText` 把
 *  `<svg>…</svg>` / `<img>` 整段剥掉了 ⇒ **只改图形、不改文字**的题干改动**不会**让盲解结论失效。
 *  物理/化学/数学大量卡是"文字 + 内联 SVG 配图"，图形本身往往就是条件（力臂画在哪、图线走向…），
 *  这是盲解准入铁律的真实漏洞。
 *  v2 把「图形签名」并入指纹：抽取题干 HTML 里的所有 `<svg>`/`<img>` 片段，规范化空白后哈希。
 *  **向后兼容**：老卡只有 v1 指纹（没有 `blindFingerprintVer`），仍按 v1 算法比对，不会被集体判失效；
 *  新落的盲解结论写 `blindFingerprintVer=2`，从此享受图形级保护。
 *  `--upgrade-fp` 可把老卡的指纹显式升级到 v2（**记录升级时刻**，并标记"基线时刻不可考"）。 */
/**
 * 图形签名（v3）：内联 svg / img **加上外链图资产的内容哈希**。
 *
 * ⚠ **为什么要 v3 而不是直接改 v2**（2026-11-23 实测踩到）：
 *   v2 的签名只含题干.html 里的内联 svg/img ⇒ 换掉 `题图.jpg`（本仓最常见的配图形态）
 *   指纹纹丝不动 ⇒ **"换图即失效"这条铁律破了**。而配图整改（清洗裁图 / 网上找图 /
 *   矢量重画）恰恰要换这个文件 ⇒ 必须让指纹变。
 *
 *   但**不能直接把 v2 的算法改掉**：那会让全库 73 张图形卡的旧结论**一次性全部失效**
 *   （实测：跑盲解门禁 exit 1，73 张变"待重盲解"），而其中绝大多数的图根本没换过 ——
 *   这是"用真问题掩盖真问题"，且把发版链路锁死。
 *   正确做法 = **版本化**：v2 的算法原样保留（老卡按其记录的版本比对），
 *   v3 才含图资产哈希；**新落的结论一律写 v3**，从此享受"换图即失效"。
 *
 *   v2 与 v3 的差别只有一条：v3 多了 `[asset:题图.jpg:#<hash16>]` 这几行。
 *
 * ★ 2026-12-01（T5 判据收敛）：**算法本体已搬到 `src\tools\_图形签名.mjs`**（零副作用共享模块）。
 *   本文件原先与 `_作答门禁.mjs` 各抄了一份图形签名（一份剥 width/height/style，一份不剥），
 *   两份各写各的 ⇒ 同一判据两份实现必然漂移（AGENTS.md 红线 8）。
 *   收敛后**抽取/拼接/空白规范化只有一份实现**，而两个**历史口径一字不变**：
 *     · v2 = 不剥样式（剥了会让 73 张老卡集体失效）
 *     · v3 = v2 + 外链图资产哈希
 *   剥样式那一份（作答契约用）在同模块的 `figureSignatureOf` 里，两边共用同一套底层函数。
 */
function figureSignature(x) {
  const stemHtml = stemHtmlOf(x.dirAbs) || '';
  /* v3 才并入外链图资产的内容哈希（v2 不含 ⇒ 老卡指纹不受影响） */
  const assets = [];
  for (const f of ['题图.jpg', '题干.jpg']) {
    const fp = path.join(x.dirAbs, f);
    if (!fs.existsSync(fp)) continue;
    try { assets.push({ name: f, bytes: fs.readFileSync(fp) }); }
    catch { /* 读不动 ⇒ 不并入（不误杀） */ }
  }
  return figureSignatureV3Shared(stemHtml, assets);
}
/** v2 的签名（不含外链图资产哈希）——老卡按 v2 比对时用它，保证老指纹不失效 */
function figureSignatureV2(x) {
  const html = stemHtmlOf(x.dirAbs);
  if (!html) return '';
  return figureSignatureV2Shared(html);
}
const fingerprintV1 = fingerprintV1Legacy;   // 兼容别名：老卡比对用
const fingerprint = (text, fig = '') => fingerprintV1(String(text) + '\u0000' + String(fig));
/** 该卡当前应有的指纹（按其记录的指纹版本算，保证同版本可比）
 *  ★ 2026-11-23：新增 **v3**（含外链图资产哈希 ⇒ 换图即失效）。
 *    v1 = 只算文字；v2 = 文字 + 内联 svg/img；v3 = v2 + 外链图资产内容哈希。
 *    ⚠ 老卡按其**记录的版本**比对 ⇒ v2 卡不会因为这次升级而集体失效。 */
function currentFingerprint(x) {
  const st = stemOf(x);
  const ver = Number(x.item.blindFingerprintVer || 1);
  if (ver >= 3) return fingerprint(st.text, figureSignature(x));
  if (ver >= 2) return fingerprint(st.text, figureSignatureV2(x));
  return fingerprintV1(st.text);
}
/** 题干文件是否在盲解之后被改过（按 mtime 的**日期**比，粗但独立于指纹）。
 *  为什么要它：v1 指纹只覆盖纯文本（见 BUG-08），对老卡而言"只改图形"不会被指纹发现；
 *  而 mtime 是**另一条独立证据**——题干文件在盲解之后被动过，就值得人看一眼。
 *  注意：mtime 变化也可能是"内容没变的重写"（格式化、还原备份），所以这里**只告警不阻断**。 */
function stemMtimeAfterBlind(x) {
  const p = path.join(x.dirAbs, '题干.html');
  if (!fs.existsSync(p)) return false;
  const at = String(x.item.blindSolveAt || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(at)) return false;
  const d = new Date(fs.statSync(p).mtime);
  const mday = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return mday > at;
}

// 只读动作在同一把库锁下复用台账。清稿、状态、现指纹和门禁共用判据。
let readOnlyLanes;
function pairOf(x) {
  readOnlyLanes ??= loadLanes().lanes;
  return readOnlyLanes[x.student + '|' + x.item.id];
}
/** 历史结论和当前有效性分开，改卡不抹除旧回执。 */
function freshState(x) {
  const it = x.item;
  if (!VERIFIED.includes(it.blindStatus)) return it.blindStatus || '未盲解';
  if (!it.blindFingerprint) return '待重盲解';                 // 旧记录无指纹（v1.8 补跑前）
  const pair = pairOf(x);
  if (!currentBlindPair(it, pair) || !VERIFIED.includes(composeStatus(pair))) return '待重盲解';
  return it.blindFingerprint === currentFingerprint(x) ? '有效' : '待重盲解';
}

switch (action) {

  case '清稿': {
    const groups = new Map();
    for (const x of targets()) {
      if (!opt.all && !opt.ids && freshState(x) === '有效') continue;   // 默认跳过"两路都过且题干未变"的；--ids 是点名重盲解，不跳
      const k = x.student + '|' + x.subject;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(x);
    }
    if (!groups.size) { console.log('没有需要盲解的题（两路都已通过）'); break; }
    fs.mkdirSync(OUTDIR, { recursive: true });
    const laneTag = String(opt.lane || '1') === '2' ? '第2路' : '第1路';
    for (const [k, list] of groups) {
      const [student, subject] = k.split('|');
      list.sort((a, b) => String(a.item.id).localeCompare(String(b.item.id)));
      const lines = [];
      lines.push(`# ${student} · ${subject} · 盲解清稿（${laneTag}·独立重做用）`);
      lines.push('');
      lines.push('> 本清稿**只含题干，不含任何答案、孩子答案与错因**。请独立完成全部题目。');
      lines.push('> 输出要求：逐题给出你的最终答案（选择题给选项字母），并标出任何"印刷不清/数字矛盾/条件不足/图形缺失"的疑点。');
      lines.push(`> 生成时间：${today()} ｜ 题数：${list.length}`);
      lines.push('');
      lines.push('---');
      for (const x of list) {
        const st = stemOf(x);
        lines.push('');
        lines.push(`## ${x.item.id}　（来源：${x.item.source || '—'}）`);
        lines.push('');
        lines.push(st.text || '（题干为空）');
        /* ★ 2026-11-22（M0070 报障）：图形资产躺在卡目录（题图.jpg）而题干没有内联 <svg> ⇒
           清稿里连"这题有图"都不知道，解题方按纯文字题解——M0070 两路都因此没跑图形层，
           碰巧文字自足才解对；图依赖题（图象法解集、力臂图）这样就会产出错误盲解结论。
           注意判据只认**内联 <svg>**：<img> 在 stemToText 里被剥成空，清稿同样什么都看不见；
           内联 <svg> 已被 stemToText 换成图形区域占位，不重复提示。
           占位只进清稿文件，不进盲解指纹（指纹仍按 stemOf+figureSignature 算）。 */
        const stemHtml = stemHtmlOf(x.dirAbs);
        const announced = !!stemHtml && /<svg[\s\S]*?<\/svg>/i.test(stemHtml);
        if (isFigureCard(x.dirAbs) && !announced) {
          lines.push('');
          lines.push('【本题配有图形（题图.jpg），未包含在本清稿中；若题设文字不足以定解，请在疑点中明确标注"图形缺失"】');
        }
        lines.push('');
        lines.push(`【作答】`);
        lines.push('');
      }
      // --ids 是"定点重盲解"，写到单独文件，避免把整册清稿覆盖成子集；--lane 2 也单独落文件
      // ★ 2026-11-16（试运行回填坑⑤）：lane 后缀**优先**于 -重盲解，且带 --ids 时再加 ids 摘要——
      //    原写法 `--ids` 一旦出现就把 -第2路 覆盖掉，两路清稿落成同一个文件互相覆盖（实测踩到）。
      // ★ 2026-11-16 二次修（同一个提交引入的新缺陷）：**第 1 路不许带后缀**。
      //    N13（`docs\数据区规范.md` §三 表、`_数据区门禁.mjs` checkBlindName）允许的名字只有
      //      `<小名>-<学科>-盲解清稿.md` / `…-第2路.md` / `…-重盲解.md`；
      //    上一版给 lane 1 补了 `-第1路`，再叠 `-重盲解` ⇒ 入库器每落一张卡就写出
      //    `…-盲解清稿-第1路-重盲解-<hash>.md`，而数据区门禁 G11 当场判红（真机复现：G11 3 处违规）。
      //    现在恢复"第 1 路无 lane 后缀"，只保留 -重盲解 与 ids 摘要；lane 2 仍是 `-第2路…`。
      //    规范侧同步放开"可选 ids 摘要"（4 种合法形态见规范 §三）。
      const idsHash = opt.ids ? '-' + crypto.createHash('sha256').update(String(opt.ids)).digest('hex').slice(0, 8) : '';
      const suffix = (String(opt.lane || '1') === '2' ? '-第2路' : '') + (opt.ids ? '-重盲解' + idsHash : '');
      const out = path.join(OUTDIR, `${student}-${subject}-盲解清稿${suffix}.md`);
      /* ★ 2026-11-12（审计 D-01）：库内真源改原子写（盲解清稿是"回传答案的唯一凭据"，
         半截文件会让复核者按残缺题面判卷） */
      writeTextAtomic(out, lines.join('\n') + '\n');
      console.log(`已生成清稿（${list.length} 题 · ${laneTag}）：${out}`);
    }
    break;
  }

  case '录入':
  case '批量': {
    if (!opt.student) fail('录入需要 --student');
    const pairs = action === '录入'
      ? [[String(opt.id || '').toUpperCase(), opt.verdict || (opt.consistent ? '一致' : '不一致')]]
      : String(opt.results || '').replace(/＝/g, '=').split(/[,;]/).filter(s => s.trim()).map(p => {
        const i = p.indexOf('='); if (i < 0) fail('格式应为 编号=一致|不一致|修正，收到：' + p);
        return [p.slice(0, i).trim().toUpperCase(), p.slice(i + 1).trim()];
      });
    const reviewReceipt = assertReviewRegistration(ROOT, { taskId: opt['review-task'], token: opt['review-token'],
      revision: opt['review-revision'], student: opt.student, cardIds: pairs.map(([id]) => id) });
    /* 2026-10-23：改用 mergedItems —— 一个学生可能有多个学科级索引（学生B=数学+英语），
       原实现只读第一个命中的索引，导致英语卡被判「不在库中」。 */
    const { map, info, docs } = mergedItems(opt.student);
    const date = opt.date || today();
    const solver = opt.solver || '子代理(无上下文)';
    const lane = String(opt.lane || '1') === '2' ? 'lane2' : 'lane1';
    const lanes = loadLanes();
    const log = [];
    const assumedCleared = [];
    for (const [id, v] of pairs) {
      const it = map[id];
      if (!it) fail('编号 ' + id + ' 不在 ' + opt.student + ' 库中');
      const st = VERDICTS[v];
      if (!st) fail('非法盲解结论：' + id + '=' + v + '（只能 一致/不一致/修正）');
      const key = opt.student + '|' + id;
      /* v3 指纹（含图形 + 外链图资产哈希）：新落的结论一律记 fpVer=3，
         从此"换图"也会让结论失效（v2 只认内联 svg/img，换掉 `题图.jpg` 指纹不动）。 */
      const fp = fingerprint(stemOf({ dirAbs: info[id].dirAbs, item: it }).text, figureSignature({ dirAbs: info[id].dirAbs }));
      const rec = lanes.lanes[key] || (lanes.lanes[key] = {});
      rec[lane] = { verdict: st, at: date, solver, note: opt.note || '', fp, fpVer: 3, answerFp: blindAnswerFingerprint(it),
        ...(reviewReceipt || {}), fixed: st === '已修正' || (rec[lane] && rec[lane].fixed) || false };
      if (opt.layer) rec[lane].layer = String(opt.layer);            // text | fig —— 图形题必须登记图形层
      if (opt.overruled) { rec[lane].overruled = true; rec[lane].overruledNote = String(opt.note || ''); }
      const composed = composeStatus(rec);
      it.blindStatus = composed;
      it.blindSolveAt = date;
      it.blindSolver = solver;
      it.blindNote = `[${lane === 'lane1' ? '第1路' : '第2路'}] ` + (opt.note || (st === '已通过' ? '独立解题与录入答案一致' : st === '不一致' ? '与录入不符，待回原卷核实' : '曾不一致，核实后重盲解通过'))
        + (composed === '待双路' ? ' ｜ 另一路未跑，禁止组卷' : '');
      it.blindFingerprint = fp;
      it.blindFingerprintVer = 3;
      it.blindAnswerRequired = true;
      /* ★ 2026-12-18（第三轮全量核实）：`blindFpAssumed` 是"指纹是补登记的、假设题干没改过"的
         历史警示。现在两路都按当前题面重新独立解题并落下 v3 指纹时，这个假定已经被新证据取代：
         清掉 boolean（保留 blindFpAssumedAt 作为历史，另记 clearedAt），门禁的 assumedFp 告警
         才会真实归零。**只跑一路 / 指纹不等 / 非通过时不销** —— 否则就是洗白。 */
      if (it.blindFpAssumed && VERIFIED.includes(composed) && rec.lane1 && rec.lane2 &&
          Number(rec.lane1.fpVer || 1) >= 3 && Number(rec.lane2.fpVer || 1) >= 3 &&
          rec.lane1.fp === fp && rec.lane2.fp === fp) {
        it.blindFpAssumed = false;
        it.blindFpAssumedClearedAt = date;
        assumedCleared.push(id);
      }
      /* 顺带补 answerSource（见 fillAnswerSource 注释）：只补字段缺失/空串的卡，已有值一律不动 */
      const asVal = fillAnswerSource(it, rec);
      log.push(`   ${id} ${lane} → ${st} ｜ 合成=${composed}  fp=${fp}` +
        (asVal ? ` ｜ 顺带补 answerSource=${asVal}` : ''));
    }
    /* 2026-10-23：多索引下"哪些文件要回写"不再唯一 —— 只回写本次实际改到的卡所属文件，
       且必须写回**已解析的那个对象**（docs[f]），否则改动落在副本上、静默丢写。 */
    const touchedFiles = new Set();
    for (const [id] of pairs) if (info[id]) touchedFiles.add(info[id].file);
    for (const f of touchedFiles) {
      const jj = docs[f];
      if (!jj) continue;
      jj.updatedAt = today();
      writeJson(f, jj);
    }
    saveLanes(lanes);
    console.log(`已录入盲解结论 ${pairs.length} 条（${opt.student} · ${lane} · ${date}）`);
    console.log(log.join('\n'));
    if (assumedCleared.length) console.log(`已清除假设指纹标记 ${assumedCleared.length} 条（两路新指纹一致）：${assumedCleared.join(',')}`);
    break;
  }

  case '双路': {
    const lanes = loadLanes();
    const rows = targets();
    let both = 0, one = 0, none = 0;
    const figMissing = [];
    for (const x of rows) {
      const key = x.student + '|' + x.item.id;
      const l = lanes.lanes[key] || {};
      const composed = composeStatus(l);
      const tag = l.lane1 && l.lane2 ? '双路' : (l.lane1 || l.lane2) ? '单路' : '无路';
      if (tag === '双路') both++; else if (tag === '单路') one++; else none++;
      // 图形题必须登记"图形层"记录（layer='fig'）——v2.5 口径；门禁 2026-11-22 起对新批次硬拦（历史批次 ⚠ 可见）
      const figCard = isFigureCard(x.dirAbs);
      const hasFigLayer = ['lane1', 'lane2'].some(ln => l[ln] && l[ln].layer === 'fig');
      if (figCard && !hasFigLayer) figMissing.push(key);
      if (opt.json) continue;
      console.log(`${x.item.id}  [${tag}] 合成=${composed}${figCard ? (hasFigLayer ? ' · 图形层✓' : ' · ⚠图形层未登记') : ''}`);
      for (const ln of ['lane1', 'lane2']) if (l[ln]) console.log(`     ${ln === 'lane1' ? '第1路' : '第2路'}: ${l[ln].verdict} · ${l[ln].at} · ${l[ln].solver}${l[ln].layer ? ' · ' + l[ln].layer : ''}${l[ln].note ? ' · ' + String(l[ln].note).slice(0, 90) : ''}`);
    }
    if (opt.json) console.log(JSON.stringify({ ok: one === 0 && none === 0, checked: rows.length, both, one, none, figMissing, lanes: lanes.lanes }, null, 1));
    else {
      console.log(`\n合计 ${rows.length} 题：双路 ${both} ｜ 单路 ${one} ｜ 无路 ${none}`);
      if (figMissing.length) console.log(`⚠ 图形题未登记"图形层"记录：${figMissing.length} 张（门禁 2026-11-22 起对新批次硬拦；历史批次补跑走清稿重盲解并 --layer fig）`);
    }
    break;
  }

  case '迁移双路': {
    /* 一次性：把 v1.9 的单路结论（blindStatus/blindSolveAt/blindSolver/blindNote）搬进台账 lane1。
       搬完这些卡的合成态会变「待双路」——这是设计意图：新规则下它们确实只跑了一路。 */
    const lanes = loadLanes();
    let n = 0, skipped = 0;
    for (const f of indexFiles(ROOT)) {
      const j = readJson(f);
      for (const { item } of itemsOfJson(j, path.dirname(f))) {
        if (!VERIFIED.includes(item.blindStatus)) continue;
        const key = j.student + '|' + item.id;
        if (lanes.lanes[key] && lanes.lanes[key].lane1) { skipped++; continue; }
        lanes.lanes[key] = {
          lane1: { verdict: item.blindStatus, at: item.blindSolveAt || '', solver: item.blindSolver || '（v1.9 单路，来源未记）', note: item.blindNote || '', fp: item.blindFingerprint || '', fixed: item.blindStatus === '已修正' },
        };
        n++;
      }
    }
    if (opt.dry) { console.log(`[dry] 将迁移 ${n} 条（已存在 ${skipped} 条）`); break; }
    saveLanes(lanes);
    const sync = syncIndexFromLanes(lanes);
    console.log(`已迁移 ${n} 条单路结论进 lane1（跳过 ${skipped} 条已存在）→ 索引态同步 ${sync.changed} 条，现为「待双路」` +
      (sync.srcFilled ? `；顺带补 answerSource ${sync.srcFilled} 条` : ''));
    console.log('下一步：跑第 2 路（清稿 --lane 2 → 独立解题 → 批量 --lane 2），两路一致才恢复「已通过」');
    break;
  }

  case '同步双路': {
    const lanes = loadLanes();
    const r = syncIndexFromLanes(lanes, { dry: !!opt.dry });
    console.log(`${opt.dry ? '[dry] ' : ''}台账→索引同步：${r.changed} 条需要改（其中涉及"已通过↔其它"的漂移 ${r.drift} 条）` +
      (r.srcFilled ? `；顺带补 answerSource ${r.srcFilled} 条（只补字段缺失/空串的卡，已有值不动）` : ''));
    break;
  }

  case '指纹': {
    /* 给"已通过/已修正但没有指纹"的老记录补指纹（v1.8 补跑期录入的条目）。
       ⚠ BUG-09（2026-10-11）：本动作的语义是"**以当前题干为准**登记指纹"——如果题干其实在盲解之后
       被改过，这一步会把"已失效的旧结论"洗成"有效"，**而且不留任何痕迹**。它无法自证，只能：
         ① 默认**拒绝执行**（要 `--force` 显式承认"我确认这些卡自盲解后没改过题干"）；
         ② 落库时写 `blindFpAssumed=true` + `blindFpAssumedAt`，让"这条有效性是假设来的"永久可见；
         ③ `门禁 --json` 与 `_体检.mjs` 把"假设指纹"单独计数并提示。
       宁可多一个 `--force`，也不要把"无法证实的有效"混进"已验证"。 */
    const all = [];
    for (const f of indexFiles(ROOT)) {
      const j = readJson(f);
      for (const { item, dirAbs } of itemsOfJson(j, path.dirname(f))) all.push({ item, dirAbs });
    }
    /* --upgrade：把 v1（只含文字）指纹升级到 v2（含图形）。语义同"补指纹"——图形在盲解当时
       有没有变过同样无法自证，所以一并要 --force 且打 blindFpAssumed 标记。 */
    const need = opt.upgrade
      ? all.filter(x => VERIFIED.includes(x.item.blindStatus) && x.item.blindFingerprint && Number(x.item.blindFingerprintVer || 1) < 3)
      : all.filter(x => VERIFIED.includes(x.item.blindStatus) && !x.item.blindFingerprint);
    if (!need.length) { console.log(opt.upgrade ? '没有需要升级到 v2 的指纹' : '没有需要补指纹的条目'); break; }
    console.log(`待补指纹 ${need.length} 条：` + need.map(x => x.item.id).join(' '));
    if (!opt.force) {
      console.error('✖ 补指纹会**以当前题干为准**登记——若题干自盲解后被改过，这一步等于把失效结论洗成有效。');
      console.error('  本动作无法自证"题干没改过"。两条正确路径：');
      console.error('   ① 重新盲解（推荐）：node _盲解复核.mjs 清稿 --ids ' + need.slice(0, 4).map(x => x.item.id).join(',') + ' → 录入');
      console.error('   ② 确认这些卡自盲解后没动过题干，再跑：node _盲解复核.mjs 指纹 --force（会打上"假设"标记，门禁单独计数）');
      process.exit(2);
    }
    let n = 0;
    for (const f of indexFiles(ROOT)) {
      const j = readJson(f);
      const base = path.dirname(f);
      let touched = false;
      for (const { item, dirAbs } of itemsOfJson(j, base)) {
        if (!VERIFIED.includes(item.blindStatus)) continue;
        /* 升级口径：v1→v2→v3 都算"升级"（都可显式执行，都带假设标记）。
           ⚠ v3 比 v2 多含外链图资产哈希 ⇒ 升级到 v3 之后，**换图也会让结论失效**。 */
        const isUpgrade = !!item.blindFingerprint && Number(item.blindFingerprintVer || 1) < 3;
        if (opt.upgrade ? !isUpgrade : !!item.blindFingerprint) continue;
        const fp = fingerprint(stemOf({ dirAbs, item }).text, figureSignature({ dirAbs }));
        const oldVer = Number(item.blindFingerprintVer || 1);
        item.blindFingerprint = fp;
        item.blindFingerprintVer = 3;
        item.blindFpAssumed = true;                 // ← 关键留痕：这条有效性是"假设题干/图形未改"得来的
        item.blindFpAssumedAt = today();
        n++; touched = true;
        console.log(`   ${item.id} fp=${fp}（v${oldVer}→v3 升级，假设标记已写入）`);
      }
      if (touched) { j.updatedAt = today(); writeJson(f, j); }
    }
    console.log(n ? `已补 ${n} 条盲解指纹（全部带 blindFpAssumed=true；_体检.mjs 会单独列计数）` : '没有需要补指纹的条目');
    break;
  }

  case '状态':
  case '门禁': {
    /* 门禁五律（2026-10-09 定版）—— 起因：`门禁 --json` 曾在判定之前 break，
       于是人类模式 exit 1、机器通道 exit 0，唯一被其它工具消费的通道永远绿灯。 */
    const rows = targets();
    const problems = [];
    const cards = {};
    /* 台账（真源）与索引缓存的一致性：不一致就是"有人绕开工具手改了索引"，必须点名 */
    for (const x of rows) {
      const l = pairOf(x);
      if (!l) continue;
      const want = composeStatus(l);
      if ((x.item.blindStatus || '未盲解') !== want) problems.push(`${x.student}|${x.item.id}[台账=${want} 索引=${x.item.blindStatus || '未盲解'}]`);
    }
    for (const x of rows) cards[x.student + '|' + x.item.id] = freshState(x);
    /* ⚠ 计数**不能塞进 `cards`**：那本字典的契约是「键=学生|编号、值=新鲜度字符串」，
       且它会被 `生成状态.mjs` 直接注入 `BLINDFRESH` 给前端按卡查表。
       塞进去会让键集合多出 `__fpV1` 之类（**契约门禁当场抓到，2026-10-11**），也污染下发给前端的字典。
       故统一放信封的独立字段 `meta`。 */
    const meta = {};
    /* 「假设指纹」单独计数（BUG-09）：这些卡的有效性建立在"我确认题干没改过"之上，不是可验证的事实。
       不能和"已验证"混在一起报平安，否则补指纹就成了洗白通道。 */
    const assumed = rows.filter(x => x.item.blindFpAssumed);
    if (assumed.length) {
      meta.assumedFp = assumed.length;
      if (!opt.json) console.log(`   ⚠ 其中 ${assumed.length} 张是"假设指纹"（blindFpAssumed，题干/图形是否改过未经验证）：` + assumed.slice(0, 10).map(x => x.item.id).join(' ') + (assumed.length > 10 ? ' …' : ''));
    }
    /* 指纹版本（BUG-08 可见性）：v1 指纹**不覆盖图形** ⇒ 这些卡"只改图形"不会被发现。
       不阻断（否则全库老卡立刻不能组卷），但必须让人知道"哪一批卡的保护是弱一档的"。 */
    const v1fp = rows.filter(x => VERIFIED.includes(x.item.blindStatus) && Number(x.item.blindFingerprintVer || 1) < 2);    if (v1fp.length) {
      meta.fpV1 = v1fp.length;
      meta.fpV1Ids = v1fp.slice(0, 20).map(x => x.item.id);
      if (!opt.json) console.log(`   ⚠ 其中 ${v1fp.length} 张仍是 v1 指纹（只覆盖文字，**不覆盖图形**）：` + v1fp.slice(0, 8).map(x => x.item.id).join(' ') + (v1fp.length > 8 ? ' …' : '') + `  ← 升级：node _盲解复核.mjs 指纹 --upgrade --force（打"假设"标记），或重盲解`);
    }
    /* 独立证据：题干文件在盲解之后被动过（mtime），但指纹说"有效" ⇒ 两者矛盾，值得人看一眼。
       对 v1 指纹的卡这条尤其重要——它正是"只改图形"唯一能留下的痕迹。 */
    const mtimeSuspect = rows.filter(x => VERIFIED.includes(x.item.blindStatus) && freshState(x) === '有效' && stemMtimeAfterBlind(x));
    if (mtimeSuspect.length) {
      meta.mtimeSuspect = mtimeSuspect.length;
      meta.mtimeSuspectIds = mtimeSuspect.slice(0, 20).map(x => x.item.id);
      if (!opt.json) console.log(`   ⚠ ${mtimeSuspect.length} 张题干文件在盲解**之后**被改动过（mtime 证据），而指纹仍判"有效"：` + mtimeSuspect.slice(0, 8).map(x => x.item.id).join(' ') + '  ← 若改的是图形（v1 指纹看不见）应重盲解');
    }

    /* 图形题必须有"图形层"记录（v2.5）：
       ⚠ 2026-11-22 修（M0070 报障）：这段原写作 `if (action === '双路')`，但它位于
       `状态/门禁` case 里，action 只可能是 '状态' 或 '门禁' ⇒ 恒为假，**整段死代码**，
       图形层缺失从未进过 problems。这正是 M0070（jpg 图卡，两路都没有 layer='fig'）
       门禁照样绿灯的根因之一。
       口径：**新批次硬拦，历史批次可见不放行**。切换日 2026-11-22（本修复发版日）之后
       落库的盲解结论（按 lane.at 记录日期），图形题两路必须至少一路带 layer='fig'，
       否则进 problems；切换日之前的历史批次保持 ⚠ 提示 + meta 计数，不拦组卷
       （存量补跑走清稿重盲解，属整改台账欠账，不在门禁一刀切）。 */
    if (action === '门禁') {
      const FIG_LAYER_CUTOVER = '2026-11-22';
      const missFigNew = [], missFigOld = [], oneLaneOnly = [];
      for (const x of rows) {
        if (x.item.status === '已归档' || !isFigureCard(x.dirAbs)) continue;
        const lanesOf = ['lane1', 'lane2'].map(ln => {
          const r = pairOf(x);
          return r && r[ln] ? r[ln] : null;
        });
        const figLanes = lanesOf.filter(r => r && r.layer === 'fig').length;
        const key = `${x.student}|${x.item.id}`;
        if (figLanes >= 2) continue;
        const bothAt = lanesOf.map(r => String((r && r.at) || ''));
        const isNew = bothAt.every(at => /^\d{4}-\d{2}-\d{2}$/.test(at) && at >= FIG_LAYER_CUTOVER);
        if (figLanes === 1 && isNew) {
          /* ★ 2026-11-23（用户裁定「最后都要通过双路盲解」）：图形题**两路都要跑图形层**。
             原口径是「至少一路带 layer=fig」——那是"有一路看过图"，
             但用户要的是**双路都看过图**：只有两路都在图上独立解题，才能互为对照
             （一路看图解出 A、另一路只读文字解出 B ⇒ 结论打架时无法判断是图的问题还是读图的问题）。
             口径升级：图形题（isFigureCard）两路都必须有 layer='fig'。 */
          oneLaneOnly.push(key);
          continue;
        }
        (isNew ? missFigNew : missFigOld).push(key);
      }
      if (oneLaneOnly.length) {
        oneLaneOnly.forEach(k => problems.push(`${k}[图形题只有一路跑了图形层]`));
        if (!opt.json) console.log(`\n⛔ 图形题只有**一路**跑了图形层（${oneLaneOnly.length} 张）——图形题必须**两路都**用 --layer fig（用户 2026-11-23 裁定：最后都要通过双路盲解）`);
      }
      if (missFigNew.length) {
        missFigNew.forEach(k => problems.push(`${k}[图形题缺图形层记录]`));
        if (!opt.json) console.log(`\n⛔ 图形题缺"图形层"记录（${FIG_LAYER_CUTOVER} 起硬拦）：${missFigNew.length} 张——图形题两路必须至少一路用 --layer fig 登记`);
      }
      if (missFigOld.length) {
        meta.figLayerMissing = missFigOld.length;
        if (!opt.json) console.log(`   ⚠ ${missFigOld.length} 张图形题无"图形层"记录（历史批次不拦；补跑走清稿重盲解并 --layer fig）`);
      }
    }

    // L3 空集即失败：筛选命中 0 条 ≠「全部通过」（学生/学科写错曾经等于免检）
    const allowEmpty = opt['allow-empty'] || opt.allowEmpty;
    if (!rows.length) {
      if (action === '门禁' && !allowEmpty) problems.push('筛选命中 0 条：--student/--subject/--ids 是否写错？（空集不算通过；确实要放行加 --allow-empty）');
      else if (!opt.json) console.log('（无匹配题目）');
    }

    const byGroup = new Map();
    for (const x of rows) {
      const k = `${x.student} · ${x.subject}`;
      if (!byGroup.has(k)) byGroup.set(k, []);
      byGroup.get(k).push(x);
    }
    let bad = 0, liveAll = 0;
    for (const [k, list] of byGroup) {
      const cnt = { '已通过': 0, '已修正': 0, '不一致': 0, '未盲解': 0, '待双路': 0 };
      list.forEach(x => { const s = x.item.blindStatus || '未盲解'; cnt[s] = (cnt[s] || 0) + 1; });
      const live = list.filter(x => x.item.status !== '已归档');
      const stale = live.filter(x => freshState(x) === '待重盲解');
      const ok = live.filter(x => freshState(x) === '有效').length;
      bad += live.length - ok; liveAll += live.length;
      if (!opt.json) {
        console.log(`── ${k}（在册 ${live.length} 题 · 盲解有效 ${ok}/${live.length}${live.length ? ' = ' + Math.round(100 * ok / live.length) + '%' : ''}）`);
        console.log(`   已通过 ${cnt['已通过']} ｜ 已修正 ${cnt['已修正']} ｜ 待双路 ${cnt['待双路']} ｜ 不一致 ${cnt['不一致']} ｜ 未盲解 ${cnt['未盲解']}${stale.length ? ' ｜ ⚠ 待重盲解(题面、答案或双路证据失效) ' + stale.length : ''}`);
      }
      if (action === '门禁') {
        const miss = live.filter(x => freshState(x) !== '有效');
        if (miss.length) {
          // 逐题写进 problems：机器通道要能指名道姓，人类模式同一份数据换成人话
          miss.forEach(x => problems.push(`${x.student}|${x.item.id}[${freshState(x)}]`));
          if (!opt.json) console.log('   ⛔ 未通过盲解：' + miss.map(x => `${x.item.id}[${freshState(x)}]`).join(' '));
        }
      } else if (!opt.json) {
        list.sort((a, b) => String(a.item.id).localeCompare(String(b.item.id)));
        list.forEach(x => console.log(`   ${x.item.id} ${(x.item.blindStatus || '未盲解').padEnd(4)} ${freshState(x).padEnd(5)} ${x.item.blindSolveAt || ''} ${x.item.blindNote || ''}`));
      }
    }
    // L1+L2 单一判定、同码同判：judge 只算一次，人类模式与 --json 用同一份 problems、同一个退出码
    if (opt.json) {
      console.log(JSON.stringify({
        ok: problems.length === 0, action, checked: rows.length,
        meta,
        liveCount: liveAll, okCount: liveAll - bad, problems, cards,
      }));
    } else if (action === '门禁') {
      if (problems.length) console.log(`\n门禁未通过：${bad > 0 ? bad + ' 题尚未通过盲解' : problems.length + ' 项问题'}，不得进组卷池。`);
      else console.log('\n门禁通过：在册错题全部通过盲解。');
    }
    if (problems.length) process.exitCode = 1;
    break;
  }

  case '现指纹': {
    /* ★ 2026-11-23（配图三级来源 + 换图即失效）：打印**每张卡的当前指纹**与记录指纹。
       为什么要有这个出口：排查"这张卡为什么说待重盲解"时，之前只能靠猜 ——
       `指纹` 子命令是"补指纹"（写操作，要 --force），不是查询；`状态` 只给新鲜度字符串，
       不给指纹本身 ⇒ 没法机械比对"当前指纹 vs 记录指纹"。
       本动作**只读**：算出当前指纹并与索引里记录的并列打印，便于定位是哪一环变了。 */
    const all = [];
    for (const f of indexFiles(ROOT)) {
      const j = readJson(f);
      for (const { item, dirAbs } of itemsOfJson(j, path.dirname(f))) all.push({ item, dirAbs, student: j.student });
    }
    const sel = opt.ids ? new Set(splitIds(opt.ids)) : null;
    const rows = all.filter(x => !sel || sel.has(String(x.item.id).toUpperCase()));
    const out = [];
    for (const x of rows) {
      const cur = currentFingerprint({ item: x.item, dirAbs: x.dirAbs });
      out.push({
        key: x.student + '|' + x.item.id,
        id: x.item.id,
        current: cur,
        recorded: x.item.blindFingerprint || '',
        ver: Number(x.item.blindFingerprintVer || 1),
        match: cur === (x.item.blindFingerprint || ''),
        fresh: freshState(x),
      });
    }
    if (opt.json) console.log(JSON.stringify({ ok: true, count: out.length, rows: out }));
    else {
      for (const r of out) {
        console.log(`${r.key.padEnd(10)} ${r.match ? '✓一致' : '✗不一致'}  当前=${r.current}  记录=${r.recorded || '(无)'}  v${r.ver}  ${r.fresh}`);
      }
      console.log(`共 ${out.length} 张；不一致 ${out.filter(r => !r.match).length} 张`);
    }
    break;
  }

  default:
    console.log('未知动作：' + action + '\n可用：清稿 / 录入 / 批量 / 双路 / 迁移双路 / 状态 / 门禁 / 指纹 / 现指纹');
    process.exitCode = 2;
}

if (opt.refresh) {
  /* ★ 2026-11-09 清债：PS1 生成器已退役删除，改跑 Node 生成器（镜像 _服务端.mjs runGen 参数）。
   * ★ 2026-12-01（T3 + T4）：改前
   *     const r = spawnSync(..., { stdio: 'ignore', ... });
   *     console.log(r.status === 0 ? '状态包已刷新' : '状态包刷新失败，请手动重跑：…');
   *   三个错叠在一起：① 没有 timeout ⇒ 卡住 = 永久挂死；② `status===null`（spawn 没起来）
   *   与「非零退出」合并成同一句，看不出真因；③ `stdio:'ignore'` 吞掉 stderr；
   *   ④ **不改变主动作的退出码** ⇒ 盲解录入报"成功"而状态包没刷新 ⇒ 界面显示旧数据。
   *   现在：强制超时（超时报红）、区分三类失败、摘出 stderr、**失败时主动作也判红**。 */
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
