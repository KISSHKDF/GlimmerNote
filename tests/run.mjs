#!/usr/bin/env node
/**
 * 错题本 2.0 · 测试门禁（唯一入口）
 *
 *   node tests\run.mjs fixture —— **零依赖自检**：只跑与环境无关的子集（不需要已构建的 exe、
 *                                不需要真实题库影像）。**新克隆 / CI / 换机后先跑这个。**
 *   node tests\run.mjs quick   —— 合成数据单元+界面回归（要求已构建的壳 exe）
 *   node tests\run.mjs full    —— 重编+带口重启 → 界面回归 → 写路径闭环 → 收尾干净重启
 *
 * 三种模式的分工（2026-10-24 审计后写清，见 docs\路径规范.md 与 DEFECT-REGISTRY D-051）：
 *   fixture  源文件级、纯纯函数、无外部依赖 —— 干净克隆能跑通，exit 0
 *   quick    需要 `src\shell\build.ps1` 产出的 exe（gitignored），影像由合成夹具现场生成
 *   full     quick + 重编 + 重启 + 写路径闭环
 * 所以"克隆完直接 quick exit 0"本架构下不成立，这是设计事实，不是缺陷；
 * 新克隆请先跑 fixture，再按 README「新克隆自检」补齐 exe 与库。
 *
 * 退出码 0=全绿；非 0=有 FAIL（发版检查单第 2 步必须 full 全绿）。
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import crypto from 'crypto';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
/* ★ 2026-10-23 程序与数据分家：测试环境收进 tests\_测试环境.cjs（唯一实现）
     REPO  = 仓库根（找 tests\、src\、VERSION.json）
     TOOLS = REPO\src\tools（业务 .mjs 现在都在这儿，不再散在仓库根）
     LIB   = 测试库根（默认 fixtures 临时物化；可显式指定临时合成库） */
const E = require('./_测试环境.cjs');
const assertionBaseline = require('./_断言基线.cjs');
const ROOT = E.REPO;
const mode = process.argv[2] === 'full' ? 'full' : (process.argv[2] === 'fixture' ? 'fixture' : 'quick');
const t0 = Date.now();

console.log('测试环境：' + E.describe());
if (E.isFrozen(E.LIB)) console.log('⚠ 库指向真库（冻结区）：本次只跑只读门禁；写盘类测试会自己拒绝执行');
if (/fixtures/.test(String(E.LIB_SOURCE || ''))) {
  console.log('✔ 使用仓库合成库（来源=' + E.LIB_SOURCE + '）：影像现场生成，备份/恢复用例另建正反样本。');
}

/* ★ 2026-11-12 新增（审计 T-01）：**断言数对账**。
   改前 `run()` 是 `stdio:'inherit'` + 只取退出码 —— 全仓**没有任何一处解析 `RESULT=… 断言=N`**，
   于是「把某个用例的断言删光」「让它走 `RESULT=SKIP 断言=0`」与「真跑过」在门禁眼里完全一样
   （AGENTS.md 却写着"断言数以 run.mjs 输出为准"）。实测仓内确有 `RESULT=SKIP 断言=0` 形态。
   现在：捕获子进程输出（仍原样转发给终端）、解析每个用例的断言数，与随仓库版本化的
   `tests\断言基线.json` 对账 —— **只许涨不许跌**（跌 = 判据被删的典型形态）；
   没报 `断言=N` 的用例也计入"未申报"。退出前统一结算，不达标则 `process.exitCode = 1`。
   更新基线：`node tests\run.mjs --update-baseline`（会打印差异，便于提交时审阅）。 */
const BASELINE_FILE = path.join(ROOT, 'tests', '断言基线.json');
/* ★ 2026-12-02：基线**按档分桶**。
   起因（实测踩到）：同一份 `tests\\断言基线.json` 被 fixture 档与 quick 档**共用**，
   而两档跑的用例集合不同 ⇒ 同名用例的断言数会被**后跑的那档覆盖**：
     · `neg-v2-ingest-task-e2e.cjs` 在 quick 档是 44，在 fixture 档（无 exe/无真壳）早退只报 1
       ⇒ fixture 档跑一次 --update-baseline 就把 quick 档的 44 覆盖成 1
     · `e2e-writepath.cjs` 同理被覆盖成 0
   ⇒ 后果：**两档互相破坏基线**，CI（fixture）与本地（quick）轮流报"断言数下降/未申报"。
   修法：基线文件改成 `{ "<档>": { "<用例>": N, ... } }`；旧格式（扁平）读入时归到
     **"legacy" 桶**（保留旧值，两档都拿它当"至少不低于"的下限），下一次 --update-baseline
     写出分档格式。
   ⚠ 兼容期：读到分档格式就用该档的；读到扁平格式就用扁平的（不分档，避免旧文件直接炸）。 */
let ASSERT_BASELINE = {};
try {
  const raw = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8').replace(/^\uFEFF/, ''));
  const isBucketed = raw && typeof raw === 'object' &&
    ['fixture', 'quick', 'full', 'legacy'].some(k => Object.prototype.hasOwnProperty.call(raw, k));
  ASSERT_BASELINE = isBucketed ? raw : { legacy: raw };
} catch { ASSERT_BASELINE = { legacy: {} }; }
/** 本档该用的基线：分档桶优先；没有分档桶时退回 legacy 桶（旧文件兼容）。 */
const BASELINE_FOR_MODE = (function () {
  const b = ASSERT_BASELINE[mode];
  if (b && typeof b === 'object') return b;
  return ASSERT_BASELINE.legacy || {};
})();
const ASSERT_SEEN = {};        // script → 本轮实测断言数（取最大，容忍同文件多档）
const ASSERT_UNREPORTED = [];  // 跑了但没报 `断言=N` 的用例
const UPDATE_BASELINE = process.argv.includes('--update-baseline');

function run(script, args = []) {
  console.log('\n═══ ' + script + ' ' + args.join(' ') + ' ═══');
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tests', script), ...args],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const out = String(r.stdout || '') + String(r.stderr || '');
  process.stdout.write(out);                     // 输出仍可见（滞后到本例结束，但完整）
  const hits = out.match(/断言=(\d+)/g);
  if (hits && hits.length) {
    const n = Number(String(hits[hits.length - 1]).replace('断言=', ''));
    ASSERT_SEEN[script] = Math.max(ASSERT_SEEN[script] || 0, n);
  } else {
    ASSERT_UNREPORTED.push(script);
  }
  return r.status ?? 1;
}

/* ★ 2026-11-13：给**不是断言用例**的脚本用（目前只有 `launch-dev.cjs` —— 它只负责拉起开发壳，
   fire-and-forget，本来就没有任何断言）。`run()` 会把它记进断言对账 ⇒ 因"未申报断言数"判红
   （full 实测：`有 1 个用例没报 断言=N：launch-dev.cjs`）。
   本函数只转发输出与退出码，**不参与对账** —— 对账的对象是"跑断言的用例"，不是"帮忙起环境的脚本"。 */
function runRaw(script, args = []) {
  console.log('\n═══ ' + script + ' ' + args.join(' ') + '（环境准备，不计入断言对账）═══');
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tests', script), ...args],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  process.stdout.write(String(r.stdout || '') + String(r.stderr || ''));
  return r.status ?? 1;
}

function settleAssertionBudget() {
  const names = Object.keys(ASSERT_SEEN).sort();
  const total = names.reduce((a, k) => a + ASSERT_SEEN[k], 0);
  console.log('\n────────── 断言数对账（' + mode + '）──────────');
  console.log('  本轮跑过 ' + names.length + ' 个用例、合计断言 ' + total +
    (ASSERT_UNREPORTED.length ? '、**未申报断言数 ' + ASSERT_UNREPORTED.length + ' 个**' : ''));

  if (UPDATE_BASELINE) {
    const update = assertionBaseline.writeIfSuccessful({
      file: BASELINE_FILE, baseline: ASSERT_BASELINE, mode, seen: ASSERT_SEEN,
      unreported: ASSERT_UNREPORTED, exitCode: process.exitCode ?? 0,
    });
    if (!update.ok) {
      console.log('  ✖ 未更新断言基线：' + update.reason);
      process.exitCode = process.exitCode || 1;
      return;
    }
    console.log('  ✔ 已更新基线：' + BASELINE_FILE + '（档 ' + mode + '：' + update.modeCount + ' 个用例；全文件 ' + update.bucketCount + ' 桶）');
    return;
  }

  const dropped = [], unknown = [];
  for (const k of names) {
    const base = BASELINE_FOR_MODE[k];
    if (base === undefined) { unknown.push(k + '（' + ASSERT_SEEN[k] + '）'); continue; }
    if (ASSERT_SEEN[k] < base) dropped.push(k + '：' + base + ' → ' + ASSERT_SEEN[k]);
    else if (ASSERT_SEEN[k] > base) console.log('  ↑ ' + k + ' 断言增加 ' + base + ' → ' + ASSERT_SEEN[k] + '（跑 --update-baseline 登记）');
  }
  let bad = 0;
  if (dropped.length) {
    bad++;
    console.log('  ✖ 断言数**下降**（判据被删或被改窄的典型形态）：');
    for (const d of dropped) console.log('      ' + d);
    console.log('    请核查未执行的断言。--update-baseline 不允许降低单例基线。');
  }
  if (ASSERT_UNREPORTED.length) {
    bad++;
    console.log('  ✖ 有 ' + ASSERT_UNREPORTED.length + ' 个用例没报 `断言=N`（无法对账）：' +
      ASSERT_UNREPORTED.slice(0, 8).join('、') + (ASSERT_UNREPORTED.length > 8 ? ' …' : ''));
  }
  if (unknown.length) {
    console.log('  ○ 基线里还没有这些用例（首次入库请跑 --update-baseline）：' + unknown.slice(0, 8).join('、') +
      (unknown.length > 8 ? ' …' : ''));
  }
  if (bad) {
    console.log('  ✖ 断言数对账未过（fail-closed）');
    process.exitCode = 1;
  } else {
    console.log('  ✔ 断言数对账通过（无一例下降、无未申报）');
  }
}
process.on('exit', () => { try { settleAssertionBudget(); } catch (e) { console.log('断言数对账自身异常：' + (e && e.message)); process.exitCode = 1; } });


/* ════════ 运行区部署一致性（两种模式都跑，2026-10-25 用户定规）════════
 * 用户原话：「我需要你以后只能走正确链路：dev 改 → dev 测 → build-release.ps1 打包 →
 *   deploy.ps1 部署（自动写部署记录）。如何设置，确保以后只能走这条路？」
 * 起因：AI 直接 edit 了运行区 app\js\model.js，绕过打包与部署，运行区于是有一套
 *   「不对应任何发布包」的代码（部署记录.txt 最后一条还是旧版本）。
 * 判据：scripts\verify-deploy.mjs 逐文件 sha256 比对 <运行区>\_deploy-manifest.json。
 * ⚠ 放在 fixture 分支**之前**：新克隆/换机跑 fixture 时也应当知道"运行区有没有漂移"，
 *   否则这道检查只在开发机 quick/full 时存在（本仓 L-175「能绿但没人跑」的老坑）。
 *
 * ★ 2026-10-31 E03 整改：**不再自己写一套退出码分支**。
 *   改前这里把 verify-deploy 的所有 exit 2 当成"运行区不存在"放行，而 verify-deploy 同时又用
 *   exit 2 表示「清单解析失败 / 形状不对」⇒ **清单损坏被当成"这机器没有运行区"**，
 *   门禁 fail-open（实测：损坏清单 → run.mjs 不 exit，继续跑完全绿）。
 *   现在退出码在 verify-deploy 头部注释里定义、判据收在 `_测试环境.cjs` 的
 *   `classifyVerifyDeploy()` 一个函数里，本文件与 .githooks\pre-commit 都调它
 *   （两份 if/else 必然漂移，见 L-286）。只豁免 NO_RUNTIME。
 */
{
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-deploy.mjs'), '--quiet'], { encoding: 'utf8', cwd: ROOT });
  const code = r.status == null ? 1 : r.status;
  const v = E.classifyVerifyDeploy(code);
  if (v.action === 'pass') {
    /* --quiet 下成功时 stdout 是空的（pre-commit / CI 用），所以括号要按需省略，
       否则会打出 `✔ 运行区与部署清单一致（）` 这种看着像"细节丢了"的行。 */
    const detail = String(r.stdout || '').trim().split('\n')[0];
    console.log('\n✔ 运行区与部署清单一致' + (detail ? '（' + detail + '）' : '（verify-deploy exit 0）'));
  } else if (v.action === 'skip') {
    /* ★ 2026-11-02 R12：后半句原来写"只在有运行区的机器上生效"——那是**越界表述**：
       exit 3 的判据只能证明"解析到的那个路径不存在"，证明不了"本机没有运行区"
       （运行区可能搬到了别处、只是没解析对，见 docs\发布链路.md 的运行区解析契约）。 */
    console.log('\n○ ' + v.label + '（verify-deploy exit ' + v.code + '）——无法评估 ≠ 有漂移；判据只证明解析到的那个路径不存在');
  } else if (v.action === 'block') {
    console.log('\n' + String(r.stderr || r.stdout || '').trim());
    console.log('✖ ' + v.label + '（verify-deploy exit ' + v.code + '）——不一致/读不懂都必须先归位再发版');
    if (v.code === E.VERIFY_DEPLOY_CODES.BAD_MANIFEST) {
      console.log('  清单损坏不等于"本机没有运行区"：这是 fail-closed 情形，禁止用"删掉清单"让门禁变绿。');
    } else if (v.code === E.VERIFY_DEPLOY_CODES.NO_MANIFEST) {
      console.log('  建立基线只有一条路：走一次正规 scripts\\build-release.ps1 → scripts\\deploy.ps1。');
    } else if (v.code === E.VERIFY_DEPLOY_CODES.DRIFT) {
      console.log('  正确链路：dev 改 → dev 测 → build-release.ps1 → deploy.ps1（不要直接改运行区）。');
    }
    process.exit(1);
  } else {
    /* 判据只产出 pass/skip/block 三种；出现第四种说明判据被改坏了。
       这里必须 fail-closed —— "不认识的判定结果"绝不能被当成"通过"。 */
    console.log('\n✖ 未知的部署一致性判定结果：' + JSON.stringify(v) + '（fail-closed）');
    process.exit(1);
  }
}

/* ════════ 真库零写入断言（2026-10-29 R2 新增）════════
 * 红线 2：`数据\` 是用户的，任何脚本都不得写它。本轮审计实测：`_状态.json` 在**门禁运行中**
 *   被 `生成状态.mjs` 重写（属派生缓存，但违反红线的字面口径）。"没人报"的原因是没人验 ——
 *   所以把它变成**每次 quick 都会结账**的机器结论：
 *     ① 跑之前给真库（`_测试环境.cjs` 解析出的库根）每个文件记 size+mtime，文本类再算 sha256；
 *     ② 跑完复算，**任何变化都打印是哪个文件**；文件消失/新增同样报；
 *     ③ 派生缓存（`_状态.json`）被重写 → **显式打印告警 + 派生写入清单**，不判红。
 *        依据两条：它是可再生的派生件；且 `tests\neg-server-get-readonly.cjs` 会**故意**改它
 *        （删掉 `_pendingSrc` 再验证"变了才刷"）—— 判红会让 quick 永久红。**"允许"不等于"静默"**：
 *        清单打在屏幕上，结论也写进本轮报告。
 *     ④ 其余任何文件变化（真源/索引/台账/题干/图片…）→ 判红并列出文件。
 * ⚠ 用 `process.on('exit')` 兜底：门禁中段有多处 `process.exit(worst)`，只有挂 exit 钩子才能
 *   保证**每条退出路径**都结账；同时又在最终汇总前显式结账一次，好让违反并进退出码。 */
const SNAP_TEXT_EXT = new Set(['.json', '.md', '.txt', '.html', '.htm', '.svg', '.css', '.js', '.mjs', '.cjs']);
const DERIVED_CACHE = new Set(['_状态.json']);
/* ★ 2026-11-03（偏差核对 P1-#3，补施工方案 §6「批次 1 风险」条漏做的那半）：
   库内的**用户数据**目录登记表。它跟 `DERIVED_CACHE` 是**相反的一侧** ——
   派生件（`_状态.json` / `_备份-真源\`）允许被重写但必须显式打印；
   用户数据**一写就判红**（红线 2：`数据\` 是用户的）。
   为什么要有这张显式名单（而不是靠"不在派生白名单里"这个默认）：
     `_录题\` 是 批次 1 新增的写入路径（`_配方.mjs 组装 --task` 落任务记录）。
     默认行为虽然正确（不在派生表 ⇒ 见到就红），但那是**隐式**的 ——
     将来谁为了让某个用例过而把它塞进 `DERIVED_CACHE`，没有任何东西会拦他。
     登记在这里之后，下面的阴性自证 ⑦⑧ 会当场变红。口径与 `docs\过程文件规范.md §一`、
     `docs\录题任务契约.md §七.3` 三处一致（一处事实一个家：此处只放**机读名单**）。
   新增任何"库内合法写入"都必须先加到这张表，再加门禁 —— 顺序不能反。 */
const LIB_USER_DATA_DIRS = new Set(['_录题', '_修订']);
function libSnapshot(dir) {
  const out = new Map();
  (function walk(d, rel) {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const full = path.join(d, e.name);
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isSymbolicLink()) { out.set(r, { size: -2, mtimeMs: -2, sha: null }); continue; }   // 不跟随重解析点
      if (e.isDirectory()) { walk(full, r); continue; }
      let st; try { st = fs.statSync(full); } catch { out.set(r, { size: -1, mtimeMs: -1, sha: null }); continue; }
      let sha = null;
      if (SNAP_TEXT_EXT.has(path.extname(e.name).toLowerCase()) && st.size <= 16 * 1024 * 1024) {
        try { sha = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex'); } catch { }
      }
      out.set(r, { size: st.size, mtimeMs: st.mtimeMs, sha });
    }
  })(dir, '');
  return out;
}
/* ── 目录级判据（2026-11-03 新增）──
 * 为什么必须有：上面的 `libSnapshot` **只记文件**，于是"空目录被建/被删"对「真库零写入」断言
 *   **完全透明**。实测后果：`tests\neg-server-bom.cjs` 每轮 quick 都在真库根建一次 `_probe\`
 *   （`mkdirSync` + 只 `unlinkSync` 文件、不删目录），门禁连续多轮全绿 —— 定案与复现见
 *   `tests\_probe-writer-forensics-20261103.md` §1/§2/§3。
 * 口径：目录**只比存在性**（新增/消失判红），**不比 mtime** —— 任何子项增删都会改父目录 mtime，
 *   拿 mtime 判红会把 `_备份-真源\` 的正常轮转整片判成违规（那是已知的派生件，见 isDerivedPath）。
 *   重解析点同文件侧：`Dirent.isDirectory()` 对符号链接/junction 为 false ⇒ 天然不跟随。 */
function libDirSnapshot(dir) {
  const out = new Set();
  (function walk(d, rel) {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (!e.isDirectory()) continue;
      const r = rel ? rel + '/' + e.name : e.name;
      out.add(r);
      walk(path.join(d, e.name), r);
    }
  })(dir, '');
  return out;
}
/** 目录集合比对（与文件同口径处置）：不在白名单上的新增/消失目录 ⇒ 判红项；在白名单上 ⇒ 派生（可见不判红） */
function diffDirSnapshot(before, after) {
  const added = [], gone = [], derived = [];
  for (const r of after) { if (before.has(r)) continue; (isDerivedPath(r) ? derived : added).push(r); }
  for (const r of before) { if (after.has(r)) continue; (isDerivedPath(r) ? derived : gone).push(r); }
  return { added, gone, derived };
}
let LIB0 = null, libChecked = false, LIB0_DIRS = null;
/* 跑前的**内容副本**目录：语义等价判据需要拿跑前的原文跟跑后逐字段比。
 * 只复制门禁会重点盯的那两类文件（台账 + 各学生索引），不复制整库 —— 快且省心。
 * 放临时目录，退出时清掉（它是测试产物，不许留在用户库或仓库里）。 */
const LIB_SNAP_DIR = path.join(os.tmpdir(), 'gn-libsnap-' + process.pid);
const SEMANTIC_SNAP_FILES = ['_组卷台账.json'];
/* 快照文件名 → 原相对路径。**用显式映射，不靠字符串猜**：
 * 目录名里本来就可能有下划线（猜分隔符会把 `a__b` 还原错）。 */
const LIB_SNAP_INDEX = new Map();
function snapshotSemanticFiles(dir) {
  try { fs.rmSync(LIB_SNAP_DIR, { recursive: true, force: true }); } catch { }
  try { fs.mkdirSync(LIB_SNAP_DIR, { recursive: true }); } catch { }
  LIB_SNAP_INDEX.clear();
  let n = 0;
  for (const rel of SEMANTIC_SNAP_FILES) {
    const src = path.join(dir, rel);
    if (!fs.existsSync(src)) continue;
    const name = 'snap' + (n++) + '__' + rel.replace(/[\\/]/g, '_');
    try { fs.copyFileSync(src, path.join(LIB_SNAP_DIR, name)); } catch { continue; }
    LIB_SNAP_INDEX.set(name, rel);
  }
  /* 各学生索引：路径有层级（九年级\_索引.json、九年级\数学\_索引.json…） */
  (function walk(d, rel) {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const full = path.join(d, e.name);
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) { walk(full, r); continue; }
      if (e.name !== '_索引.json') continue;
      const name = 'snap' + (n++) + '__' + r.replace(/[\\/]/g, '_');
      try { fs.copyFileSync(full, path.join(LIB_SNAP_DIR, name)); } catch { continue; }
      LIB_SNAP_INDEX.set(name, r);
    }
  })(dir, '');
}
function snapshotSemanticFilesWithMap(dir) { snapshotSemanticFiles(dir); }
/* ★ 2026-10-31：`_备份-真源\` 按**派生件**对待（允许但可见），与 `_状态.json` 同口径 ——
   但**只在副本库上**允许（E01-d 整改）。
   为什么必须允许：`writeJsonAtomic(..., {backup:true})` 是**写入真源时的安全机制本身**——
   任何一次合法真源写入都会在 `_备份-真源\` 留一份，轮转只留最近 8 份。
   为什么必须加条件：跑在**用户真库**上时，"备份被轮转"意味着**恢复点被吃掉**
   （实测后果：真库三个目录各被删 8 份已跟踪备份，共 24 份，删掉的是最旧的 20261025/27/28 那批）。
   改前这里是**无条件**放行 ⇒ 写路径用例吃掉真库历史备份后门禁照样全绿。
   现在判据在 `_测试环境.cjs` 的 `backupRotationAllowed()`：冻结库 ⇒ 不放行 ⇒ 走进 changed/gone 判红。
   注意口径：**只有 `_备份-真源\` 下的轮转受这条影响**；真源本身（_索引.json / 台账 / 题干…）
   一个字节都不许动 —— 这条红线没有放宽（见下面 changed/gone/added 的判据）。 */
const isBackupPath = rel => /(^|[\\/])_备份-真源[\\/]/.test(rel);
/* 库是不是冻结区（真库）：备份轮转放行、写路径用例准入都看它，只解析一次 */
const LIB_FROZEN = E.isFrozen(E.LIB);
const isDerivedPath = rel => DERIVED_CACHE.has(rel) || (E.backupRotationAllowed(LIB_FROZEN) && isBackupPath(rel));

/* ════════ 「语义等价」判据（2026-10-31 新增 / 同日 E02 整改收窄）════════
 * 为什么需要：真库零写入断言按**字节**比对，而写路径用例跑完后必然改写两个真源：
 *     ① `_组卷台账.json` —— `paperSeq` 水印**设计上只增不复用**（批次号不复用，防撞号），
 *        撤批也不回退 ⇒ 每跑一次水印必 +1 ⇒ 字节必然变；`results` 是对象属性、键序随写入顺序变。
 *     ② 各 `_索引.json` —— 撤批后重建 `reviews[]`、刷 `updatedAt`，字节顺序/字段排列可能变。
 *   这两个文件的**业务内容**在测试后是完全复原的。判据本体在 `_测试环境.cjs` 的
 *   `semanticallyEqual()`（搬过去是为了能被 tests\neg-semantic-equivalence.cjs **直接对拍**；
 *   写在 run.mjs 里 = 判据自身零用例守 = 它能宽到什么程度都没人知道）。
 *
 * ⚠ E02 的缺陷原文与修法：改前是"挑几个字段"定义整份文件的等价性
 *   （索引只取 reviewStatus/reviewCount/nextDue/errorCount/passStreak/reviews.length 七个，
 *   台账只取 paperId/status/items(已排序!)/results），于是 **22 项扰动里 11 项真损坏被判等价**：
 *   删 answerSlots、改 reviews[].result、改批次 student/subject/date、换题目顺序全被放行。
 *   现在：**递归键规范化后全量比对**（对象键排序、数组保序），显式例外只有两处且都是
 *   "摘掉后单独做单调性检查"（`_组卷台账.json` 的 paperSeq；`_索引.json` 的 updatedAt），
 *   所以"只动例外键"能被容忍，"顺手改任何业务字段"必然判不等价。
 *   其余任何真源文件，仍然按字节判红。 */
const SEMANTIC_OK_FILES = new Set(['_组卷台账.json']);
const isIndexPath = rel => /_索引\.json$/.test(rel);
function checkLibZeroWrite() {
  if (libChecked || !LIB0) return 0;
  libChecked = true;
  const after = libSnapshot(E.LIB);
  const changed = [], derived = [], gone = [], added = [], semEq = [];
  for (const [rel, a] of LIB0) {
    const b = after.get(rel);
    if (!b) { (isDerivedPath(rel) ? derived : gone).push(rel); continue; }
    if (a.size !== b.size || a.mtimeMs !== b.mtimeMs || (a.sha && b.sha && a.sha !== b.sha)) {
      if (isDerivedPath(rel)) { derived.push(rel + '（' + a.size + 'B → ' + b.size + 'B' + (a.sha && b.sha && a.sha !== b.sha ? '，内容也变了' : '') + '）'); continue; }
      /* ★ 语义等价放行：业务内容确实没变，只是字节变了（键序/水印/时间戳）。
         只对白名单里的文件生效，且必须逐键比过才算数 —— 不放宽其余真源。 */
      const afterAbs = path.join(E.LIB, rel);
      const snapName = [...LIB_SNAP_INDEX.entries()].find(([, orig]) => orig === rel);
      const beforeAbs = snapName ? path.join(LIB_SNAP_DIR, snapName[0]) : '';
      if ((SEMANTIC_OK_FILES.has(rel) || isIndexPath(rel)) &&
          beforeAbs && fs.existsSync(beforeAbs) && E.semanticallyEqual(rel, beforeAbs, afterAbs)) {
        semEq.push(rel + '（字节变了但业务内容逐键一致：' + (rel === '_组卷台账.json' ? '批次/题目/状态/每题结果全等，仅 paperSeq 水印递增' : '整份索引逐键相等，仅 updatedAt 时间戳前进') + '）');
        continue;
      }
      changed.push(rel + '（' + a.size + 'B → ' + b.size + 'B' + (a.sha && b.sha && a.sha !== b.sha ? '，内容也变了' : '') + '）');
    }
  }
  for (const rel of after.keys()) if (!LIB0.has(rel)) (isDerivedPath(rel) ? derived : added).push(rel + '（新增）');
  /* ★ 2026-11-03：**目录级**判据（唯一实现在 diffDirSnapshot，见上方注释）。只比存在性，不比 mtime。 */
  const dirAdded = [], dirGone = [];
  if (LIB0_DIRS) {
    const dd = diffDirSnapshot(LIB0_DIRS, libDirSnapshot(E.LIB));
    for (const r of dd.added) dirAdded.push(r + '（目录新增）');
    for (const r of dd.gone) dirGone.push(r + '（目录消失）');
    for (const r of dd.derived) derived.push(r + '（派生目录）');
  }
  console.log('\n────────── 真库零写入断言（记录 ' + LIB0.size + ' 个文件 + ' + (LIB0_DIRS ? LIB0_DIRS.size : 0) + ' 个目录）──────────');
  if (derived.length) {
    console.log('⚠ 派生件被重写/轮转（**允许**，但必须可见，故不判红）' +
      (LIB_FROZEN ? '［⚠ 当前 LIB 是冻结区，本条本不该出现］' : '') + '：' + derived.join('、'));
    console.log('  依据：① `_状态.json` 是可再生的派生件，且 tests\\neg-server-get-readonly.cjs 会故意删它的');
    console.log('        _pendingSrc 指纹来验证"台账没变就不刷"；');
    console.log('        ② `_备份-真源\\` 是"写真源时的安全机制本身"留下的副本（writeJsonAtomic backup:true），');
    console.log('        轮转只留最近 8 份 ⇒ 任何合法真源写入都会让它增减。**"允许"不等于"静默"** —— 这就是清单。');
    console.log('        ③ 该放行**只在副本库上成立**（E01-d）：冻结库上备份轮转 = 恢复点被吃掉，走判红。');
  } else {
    console.log('✔ 派生件（_状态.json / _备份-真源\\）也未被改写');
  }
  if (semEq.length) {
    console.log('ℹ 字节变了但**业务内容一致**（写路径测试的设计行为，允许但必须可见）：');
    for (const x of semEq) console.log('   · ' + x);
    console.log('  依据：① `_组卷台账.json` 的 paperSeq 水印**设计上只增不复用**（批次号不重用，防撞号），');
    console.log('        撤批也不回退 ⇒ 跑一次写路径测试必然 +1；② `results` 是对象属性，键序随写入顺序变；');
    console.log('        ③ 索引的 reviews[] 重建同理。**判据不是"放过"，是逐字段比对过业务内容确实没变。**');
  }
  if (changed.length || gone.length || added.length || dirAdded.length || dirGone.length) {
    console.log('✖ 真库出现**非派生**变化（红线 2：任何脚本都不得写 数据\\）：');
    for (const x of changed) console.log('   · 内容/时间戳变了：' + x);
    for (const x of gone) console.log('   · 文件消失了：' + x);
    for (const x of added) console.log('   · 多出了文件：' + x);
    for (const x of dirAdded) console.log('   · 多出了目录（**空目录也算**，2026-11-03 起）：' + x);
    for (const x of dirGone) console.log('   · 目录消失了（2026-11-03 起）：' + x);
    console.log('   合法情形：该测试必须先把库复制到临时目录（见 tests\\_测试环境.cjs 的 assertWritableLib/makeTempLib）。');
    return changed.length + gone.length + added.length + dirAdded.length + dirGone.length;
  }
  console.log('✔ 真库零写入：除上面列出的派生缓存外，' + LIB0.size + ' 个文件 + ' + (LIB0_DIRS ? LIB0_DIRS.size : 0) + ' 个目录全部零变化');
  return 0;
}
if (mode !== 'fixture' && !E.isProcessOwnedFixture()) {
  LIB0 = libSnapshot(E.LIB);
  LIB0_DIRS = libDirSnapshot(E.LIB);
  snapshotSemanticFilesWithMap(E.LIB);
  console.log('\n真库零写入断言：已记录 ' + LIB0.size + ' 个文件的 size+mtime（文本类另算 sha256）＋ ' +
    LIB0_DIRS.size + ' 个目录（只比存在性，不比 mtime）—— ' + E.LIB);
  process.on('exit', () => { checkLibZeroWrite(); });
} else if (mode !== 'fixture') {
  /* ★ 2026-11-23（审计 T-01 · P1）：库是**本进程物化的临时夹具**（gn-synthlib-*）时跳过对账。
     修前照样记快照 + 挂 exit 钩子 —— 而 Node 的 exit 监听按注册顺序跑：
     `_测试环境.cjs` 的 cleanupTempDirs 注册在先 ⇒ **先删夹具、后对账**，
     每个文件都被报成"凭空消失"（假红）。这正是干净克隆 quick 报"文件消失"的一类假红。
     夹具是一次性的，对账它没有意义；真库（非本进程自建）仍全额对账。跳过必须可见： */
  console.log('\n[零写入断言跳过] 库是本进程物化的临时夹具（' + E.LIB_SOURCE + '），退出清理会删除它，对账无意义（真库不受影响）');
}

/* ════════ fixture 模式：零依赖自检（新克隆第一步）════════
 * 2026-10-24 审计结论：`quick` 需要两样东西 ——
 *   ① `src\shell\build.ps1` 产出的 exe（被 .gitignore 挡住，克隆里没有）
 *   ② 真实题库影像（配图门禁要验证"该有图的题真拿得出图"）
 * 因此"克隆完直接 quick exit 0"在本架构下不成立。
 * 但**"新克隆完全跑不了测试"是不可接受的**：那等于所有检查都只在一台机器上存在。
 * 所以单列这个模式：只跑**证明不依赖上述两样**的子集，其余显式 SKIP 并写明原因。
 * SKIP 必须可见 —— 这是本仓门禁纪律（同 run.mjs 里其它 SKIP 的写法）。 */
if (mode === 'fixture') {
  /* 白名单不是猜的：2026-10-24 在干净克隆上用 CTB_TEST_LIB=fixtures\库-最小 逐个实跑筛出来的，
     只有这几个 exit 0。加新条目必须先在干净克隆上实测。
     ★ 2026-10-25 扩：合成库升级为「形状库」（fixtures\库-形状，11 卡铺满 8 类形状）+ 影像
     运行时物化（_测试环境 选中 fixtures 即自动生成 PNG）之后，**三道数据门禁在干净克隆上
     也能真跑了**（原先因"图不在盘上"必然 SKIP）。fixture 模式把它们从 SKIP 挪进白名单：
     干净克隆的门禁覆盖从 6 项升到 10 项——原卷台账（含 lost 豁免/box 对位路径）、
     待办证据图、配图台账三条主链路从此有真实回归。 */
  const HERMETIC = [
    ['neg-assertion-baseline-update.cjs', '失败退出、无用例或未申报断言时禁止写入断言基线'],
    ['neg-test-env-isolation.cjs', '默认合成数据、父子进程库同源、物化与清理归属（临时库）'],
    ['neg-shell-drawer-owner.cjs', '确认队列替换、面板归属和快捷键隔离（合成内存 DOM）'],
    ['neg-review-event-integrity.cjs', '跳过/速测身份/跨学生恢复/历史判分与失败重试（合成卡）'],
    ['neg-cram-practice.cjs', '独立突击事件、幂等、撤销与正式真源不变（合成CLI）'],
    ['neg-cram-ui.cjs', '突击题源、保存、历史撤销和影子摘要（合成DOM）'],
    ['neg-fsrs-evaluation.cjs', 'FSRS本地影子前向比较、毒源拒绝与持久收据（合成库）'],
    ['neg-workspace-actions.cjs', '题库异步读取与跨学生关联、纸卷刷新、批量回录表单恢复'],
    ['neg-selection-flow.cjs', '选题即时反馈、搜索离页、原复习保护和纸卷并发保存'],
    ['neg-interface-polish.cjs', '导航、输入焦点与搜索面板的可访问性和主题契约'],
    ['neg-bank-stars-and-filter-cache.cjs', '重点、选题、筛选缓存与统计口径（合成 DOM）'],
    ['neg-launch-dev-process.cjs', '开发壳清理和调试端口归属（模拟进程）'],
    ['neg-pending-box-pixels.cjs', '新增/定位待办拒绝归一化小数并保留有效像素框（临时合成库）'],
    ['neg-model-resilience.cjs', '复习草稿完整校验，坏快照保留且不半恢复'],
    ['neg-review-lifecycle.cjs', '撤卷保留新题首次复习日，多索引归档与撤归档'],
    ['neg-elo-replay.cjs', '估计起点兼容、重复评分幂等、更正撤批重放与事务恢复'],
    ['neg-atomic-flush.cjs', '磁盘flush失败拒绝覆盖并保留旧文件，真实故障注入'],
    ['neg-student-workflows.cjs', '录题归属快照与待办范围隔离（合成 DOM + 内存变异）'],
    ['neg-transaction-recovery-block.cjs', '恢复失败阻断新写、提交失败保全恢复材料（隔离故障注入）'],
    ['neg-ingest-write-integrity.cjs', '零卡演练零写、锁内任务幂等与机器输出失败状态（隔离 CLI）'],
    ['neg-ingest-quick.cjs', '快录任务分阶段、旧任务兼容与门禁失败幂等恢复'],
    ['neg-ingest-quick-ui.cjs', '快录初判/复核状态、学生隔离与已入库事实（合成 DOM）'],
    ['neg-review-queue.cjs', '复核租约、五进程互斥、旧回执拒绝和真实门禁完成'],
    ['neg-blind-answer.cjs', '普通卡答案变更、旧回执兼容与逐卡组卷拦截'],
    ['neg-multi-index-grading.cjs', '分学科索引批改与撤批选对题库'],
    /* ★ 2026-12-22：撤过卡的题不能把整卷批改拖死（用户报障「不能录入对错」的根因）。
       零库依赖：自建 %TEMP% 合成库 + copyToolDeps 真跑 CLI，不碰真库、不需要 exe。 */
    ['neg-grade-withdrawn-card.cjs', '撤出题库的卡不再拖死整卷批改（跳过+报出，无证据仍拒）'],
    /* ★ 2026-12-23（M0159 事故补闸）：货真价实的“同题”证据——截图/题干/红框/裁图框任一变化即失效。 */
    ['neg-same-question-gate.cjs', '题图同题门禁：截图/题干/题框任一变更即失效，错题重裁后必须重核验'],
    ['neg-mastery-last-result.cjs', '最新错/半对不能被历史答对判为掌握'],
    ['neg-withdraw-flat.cjs', '撤卡从平铺索引实际移除而非仅修改副本'],
    ['neg-withdraw-transaction.cjs', '撤卡多文件事务、目录搬移与强杀恢复'],
    ['neg-snapshot-binary-restore.cjs', '快照按字节恢复图片并验证占用重试'],
    ['repo-hygiene.cjs', '全仓内部痕迹机检（真实化名/内部根名 tracked 0 命中，B-09）'],
    ['neg-v2-smoke.cjs', 'v2 纯函数回归（污染/净化/fig 兜底）'],
    ['neg-review-counts.cjs', '复习计数同池：合成 46/14、121 正常退出、学生隔离与内存源码变异（零库依赖）'],
    /* ★ 2026-12-01：复习流「判错的题队尾再做一遍」⇒ **第一次判定被吞**（P0）。
       `s.results` 按卡号索引，而同一张卡在一场里会被判两次 ⇒ 第二次直接覆盖第一次，
       一次撤销把两次判定一起抹掉（连对次数虚高、建议日被推后、掌握判定提前）。
       修法：统一事件栈 `s.gradeLog`（判定与跳过各一条），`s.results` 改为由它派生。
       本用例覆盖：事件栈保留两次判定 / 撤销只撤最后一次 / 「谁判的」写进 results /
       跳过也进事件栈（跳过→撤销回到那道题）/ 崩溃恢复后事件栈仍在 / 阴性自证。 */
    ['neg-review-requeue-undo.cjs', '复习流重排判定不丢：事件栈 + 撤销只撤最后一次 + 谁判的落进结果（零库依赖）'],
    /* ★ 2026-12-01：「到期」与「在册」在三个界面各报各的 ⇒ 同库三个到期数（86/34/20），
       用户无法互相印证 ⇒ 看起来像数据在丢。修法：`M.dueBuckets` 是唯一口径真源，
       `M.inBookCount` 是「在册」唯一口径；界面各自报自己的口径并写清差额去向。
       本用例覆盖：三个口径的恒等式（账面到期 = 现在就能练 + 已掌握待清 + 等批改）/
       三个界面都走 dueBuckets / 界面必须写清差额 / 在册口径统一 / 三组阴性自证。 */
    ['neg-due-counts-converge.cjs', '到期/在册口径统一：唯一真源 + 恒等式对账 + 界面写清差额（零库依赖）'],
    /* ★ 2026-12-01：工具链收敛与门禁补强（同一判据两份实现会漂移 / spawn 无 timeout 会永久挂死 /
       --refresh 静默失败报成功 / 三道门禁缺空真判据会假绿 / 题库发现三份实现分母不同 /
       keep() 整份拷贝 prev 顶掉了 regions 断言）。含行为级判据与阴性自证。 */
    ['neg-tool-convergence.cjs', '工具链收敛：判据单一真源 / 子进程超时杀树 / 空真判据 / 口径对拍（89 断言）'],
    /* ★ 2026-12-01：闭环稽核与待确认台账的保全护栏。
       · neg-health-summary：体检摘要的硬门禁/进度指标分类（进度红不阻断、硬门禁红才阻断）；
       · neg-ledger-preservation：台账保全（写操作不许丢既有定位/元数据）；
       · neg-closure-completed-add：处置「已补建卡」必须由索引里的**真实卡片**证明（T227 现场形态：
         判错后补建卡，required() 因在册状态反转成「无需处置」，但不能只信处置字段）。 */
    ['neg-health-summary.cjs', '体检摘要分类：硬门禁红才阻断、进度红只提示（零库依赖）'],
    ['neg-ledger-preservation.cjs', '台账保全：写操作不许丢既有定位/元数据（零库依赖）'],
    ['neg-closure-completed-add.cjs', '闭环稽核：「已补建卡」须由真实卡片证明（零库依赖）'],
    /* ★ 2026-12-01：桌面壳与录题页的机读断言（纯源码静态分析，不起真壳）。
       · neg-shell-datahook：壳起子进程**必定注入 CTB_DATA=DataRoot**（开发模式「重建后仍无
         _状态.json」的根因是壳不注入库根 ⇒ 工具按四级回退落到「拒绝把源码树当作库根」的硬失败）。
         含 4 组阴性自证（删注入行 / 兜底改空串 / 给 RunNode 开 node 旁路 / Rebuild 不显式传库根）。
       · neg-shell-escape-and-dispatch：Esc/EscJs 的调用点**全部只进 JSON 上下文**（不转义 < > 也安全），
         且真正进 HTML 的 Md.Esc 与前端 U.esc 确实转义 & < >；分派体顶层 try/catch 的失败响应形状
         与前端 host.js 的判据对得上。
       · neg-ingest-student-select-id：录题页第 4 步「挂到」下拉必须是**独立 id**
         （修前与第 2 步共用 igStudent ⇒ 卡挂错孩子）；含 4 组阴性自证。 */
    ['neg-shell-datahook.cjs', '壳起子进程必注入 CTB_DATA=DataRoot（开发模式找不到库的根因护栏）'],
    ['neg-shell-escape-and-dispatch.cjs', '壳的转义作用域与分派失败响应形状（与前端判据对齐）'],
    ['neg-ingest-student-select-id.cjs', '录题页「挂到」下拉必须独立 id（卡挂错孩子的护栏）'],
    /* ★ 2026-12-02：原卷台账的「素材灭失显式豁免」入口（`回填 --lost`）。
       豁免 = **降低门禁强度**，所以入口必须机械可判：
       ① 必须给 --lost-note（为什么整页母本找不回来了）；
       ② 工具**自己复核**三条判据（裁图在不在 / 保全库有没有母本字节 / 来源批次在库里有没有整页），
          三条全过才允许写；复核不过 ⇒ 拒绝并指出去哪里还能找；
       ③ 标记后不阻断门禁，但**每次门禁运行都显式报出灭失条数与清单**（欠账不藏）；
       ④ 找回原件后跑 `回填 --page` ⇒ lost 自动解除（不留僵尸豁免）。
       本用例覆盖 A–F 六组行为 + G 两组阴性自证（含"掏掉复核兜底 ⇒ 必须放行"与"掏掉 note 校验 ⇒ 必须放行"）。 */
    ['neg-lost-verify.cjs', '素材灭失显式豁免：机械复核 + 欠账可见 + 找回自动解除（24 断言）'],
    /* ★ 2026-12-02：**回收站是原件的最后一站**。
       真实事故：《周末物理作业 - 答案.pdf》2026-10-12 被删进回收站，
       2026-10-16 那轮据此判「素材灭失」（检索范围里没有回收站），
       2026-12-02 全盘搜索才发现原件一直在 ⇒ P0076–P0085 十张卡当天全部定位回填。
       ⇒ 护栏：回收站检索口径必须是**可执行的**；台账里「未定位」的卡若回收站有同名候选，
          必须能被机器检出（不许让它安静地变成「素材灭失」）。
       含合成场景自证（判据不是恒绿）+ 空回收站对照 + $I 元数据过滤。 */
    ['neg-recyclebin-recovery.cjs', '回收站找回护栏：检索口径可执行 + 未定位×候选可检出（10 断言）'],
    ['neg-shell-path.cjs', 'C# 路径包含性（源码级断言）'],
    ['neg-shell-args.mjs', 'C# 取值与参数转义（源码级断言）'],
    ['chunk-roundtrip.cjs', 'C# 分片往返逐字符相等（源码级断言）'],
    ['safe-write.test.mjs', '原子写底座自检（自带临时目录）'],
    ['neg-recipe-contract.cjs', '配方层契约（五件套/学科分派/schema 真校验/指纹/自检，纯文本资产，不需要任何库）'],
    ['neg-independent-recipe.cjs', '独立判卷口径（新配方在场/契约有牙齿/推断不静默/整页族判据按族/阴性自证，纯文本资产）'],
    /* ★ 2026-10-30 外部安全审计整改的护栏，全部零库依赖（只读本仓源码 / 自建 %TEMP% 夹具）：
       「加新条目必须先在干净克隆上实测」这条纪律本次**未做**（干净克隆需要重装环境），
       所以只挂进 quick/full 的 unitTests，不擅自扩 HERMETIC 白名单 —— 要扩请先按规矩实跑。 */
    ['neg-stem-sanitize.cjs', 'S01/S04 题干净化（尾部 fail-closed + CSS/SVG URL 型值全拦）'],
    ['neg-shell-source-and-reparse.cjs', 'S03/S07 壳的导航/消息来源/重解析点判据（源码级 + 真 junction 同构）'],
    ['neg-write-lock-and-txn.cjs', 'D01/D02 跨进程写锁与多文件事务（含崩溃恢复回滚）'],
    /* ★ 2026-10-31：影像备份的**分母口径**（全库扫描 − 显式声明的可重建集合）。
       守的不是"备份能不能跑"，而是"分母是不是工具自己挑的"——旧口径下 271 个库内影像
       静默不进分母、覆盖率恒 100.0%，其中 80 个 / 19.4 MB 全机无第二份副本。
       夹具全部自建在 %TEMP%（不碰真库、不依赖真实用户数据）。已按规矩在本地克隆上实测
       （`git clone --no-hardlinks` 到 %TEMP%，没有真库、没有 exe 的情形下 fixture 全绿）。
       ★ 同日补：`_原图\`（内容寻址保全库）**按内容全收、不看扩展名** —— 里面的
       `_来源映射.csv` / 某题 `.md` 是人工判读产物，不能从任何原图推出，旧口径（只看影像扩展名）
       让它们既不进分母也从未备份。
       ★ 2026-11-01：离机镜像功能整体移除（用户决策不做异盘镜像），原"镜像 sha1 判据/
       陈旧件只报告"各条与"未配镜像判红"随之删除（40 → 27 断言）。 */
    ['neg-image-backup-coverage.cjs', '「`_影像备份` 已退休」的机械证明：桩拒绝执行（exit 2）/不建目录/源码里没有重建实现（14 断言）'],
    /* ★ 2026-11-12：两个新用例已按仓规在**干净克隆**（`git clone --no-hardlinks` 到 %TEMP%，
       无 exe、无真库）实测通过 ⇒ 进 CI 白名单。它们守的恰好是"没有库也能判红"的那些缺陷：
       ① 数据区门禁整族的阴性对照（224 断言，此前不在任何门禁链上）；
       ② 题干门禁在索引损坏 / 空真时不许报绿（9 断言，此前 `catch { continue }` 会 ok:true）。 */
    ['neg-data-area-rules.mjs', '数据区门禁阴性对照：G 系列判据真会红 + 判据改永假必须红（224 断言）'],
    ['neg-stem-gate-broken-index.cjs', '题干门禁：索引读不出 / 空真时不许报绿（9 断言 + 阴性自证）'],
    /* ★ 2026-11-12（第二轮扩容）：F05 / F04 / R-04 / F02 四个用例，**已按仓规在干净克隆实测通过**
       （`git clone --no-hardlinks` 到 %TEMP%，无 exe、无真库；实测 13+13+16+9=51 断言、exit 0）：
         · F05 题库发现收敛（8 工具 / 共享口径 / 零副作用 / 行为正反对照）；
         · F04 `answerSource` 契约收敛（含"老师定案"只在有独立证明时放行 + 阴性自证）；
         · R-04 运行期产物白名单一份真源（含 deploy/rollback 都走同一函数）；
         · F02 壳子进程超时**真实证伪**（抽真源码 + csc 编最小宿主 + 永不退出的 node；
           改回同步读必须挂住）—— 它需要本机 csc.exe，缺失时用例自己 SKIP。 */
    ['neg-libfind-convergence.cjs', '题库发现单一真源：8 工具已收敛 / 共享模块零副作用 / 行为正反对照（13 断言）'],
    ['neg-answer-source-convergence.cjs', '`answerSource` 契约单一真源：带限定值在册 / 老师定案不在册 / 阴性自证（13 断言）'],
    ['neg-lookup-gate.cjs', '检索留痕 lookup：必填、答案来源与入库/绑定接入'],
    ['neg-review-focus.cjs', '近七天练习、同考点、切档和断点重试'],
    ['neg-ingest-resilience.cjs', '换图失选、刷新乱序与批量任务失败重试'],
    ['neg-paper-resilience.cjs', '预览归属、同组跨学生与部分撤卷续做'],
    ['neg-grade-resilience.cjs', '同步卷身份、越界判分、倒序批改和会话幂等'],
    ['neg-backup-resilience.cjs', '恢复失败回退、同名路径和备份轮转隔离'],
    ['neg-runtime-artifacts.cjs', '运行期产物白名单一份真源：verify-deploy 不再硬编码 + deploy/rollback 同函数（16 断言）'],
    ['neg-shell-subprocess-timeout.cjs', '壳子进程超时判据可达性真实证伪：永不退出的 node 必须被 124 结束（9 断言）'],
    ['neg-orig-fallback.cjs', '原图兜底寻址：路径失效后按内容从保全库找回（不判红）/内容对不上不许顶替（25 断言）'],
    /* ★ 2026-11-04（外部复核整改）：两个新用例**零库依赖**（只读本仓源码 / 自建 %TEMP% 夹具），
       已按规矩在**干净克隆**（`git clone --no-hardlinks` 到 %TEMP%，无真库、无 exe）上实测通过，
       所以可以进 HERMETIC 白名单 —— 它们守的恰好是"没有库也能判红"的那些缺陷：
       ① 壳的写闸取放配对：一次 taskConfirm 就把写闸焊死 ⇒ 界面回归一跑、写路径全堵死；
       ② 抽屉/确认框的 HTML 汇点收口：未转义的动态文本进 innerHTML。 */
    ['neg-shell-writegate.cjs', '桌面壳写闸取放必须一一配对 + 释放必须在 finally 上（18 断言，带三组阴性自证）'],
    ['neg-confirm-html-sanitize.cjs', '抽屉/确认框 HTML 汇点收口（12 载荷 + S.confirm 直测 + 富文本回归 + 阴性自证，37 断言）'],
    /* ★ 2026-11-05（合并评审整改）：两个新用例零库依赖（自建 %TEMP% 夹具 / 迷你 git 仓）。
       已在**干净克隆**（`git clone --no-hardlinks` 到临时目录，无真库、无 exe）上实测通过 —— 但实测平台是 Linux；
       Windows 干净克隆上首跑请照常核对一次（PowerShell 启动时间通道只在 Windows 上走）。 */
    ['neg-lock-migration-and-cache.cjs', '写锁旧布局迁移只在持锁后、只动本库 + 启动时间缓存随 PID 死亡作废（含阴性自证）'],
    ['neg-snapshot-text-and-force.cjs', '快照恢复：md/html 掏空不许直接恢复 + --force-restore 二次确认与审计（含阴性自证）'],
    /* ★ 2026-11-05：分流器判重护栏。零库依赖（自建 %TEMP% 夹具 + 临时库）。
       守「同一张照片重复录入必须被认出来」：台账路径命中 / 内容指纹命中 / 批次级命中，
       外加题面级跨任务去重；含正向对照（未处理过的照片不许被误藏）与阴性自证
       （摘掉批次级判据 ⇒ 同批次照片必须回到待判科清单）。 */
    ['neg-triage-dedupe.cjs', '分流器判重：路径/指纹/批次三判据 + 题面级跨任务去重（15 断言，含阴性自证）'],
    /* ★ 2026-11-13（本会话批次 3 / 批次 4 的 14 个新用例）：**已按仓规在干净克隆实测通过**
       （`git clone --no-hardlinks` 到 %TEMP%，清掉 `GLIMMERNOTE_PROD`，库自动选 `fixtures\库-形状`，
       无 exe、无真库；逐个实跑 14/14 exit 0，合计 258 断言）⇒ 进 CI 白名单。
       它们守的恰好是"**没有库、没有 exe 也能判红**"的那些东西：可访问性底线、README 结构、
       捆绑说明、孩子模式、批改键盘、答案遮罩、打印规则、来源 ID 链、答案册转运折点、
       Elo 方向、相似度归一化、家长报告（含"无外链"判据）、教辅版本字段、错因阶段维。
       ⚠ 这 14 条的**设计说明注释**仍留在 unitTests 段（各有来历）；本清单只做"哪些能在干净克隆跑"的声明。
       ⚠ 同批的 `neg-grader-by.cjs` **不在这里**：它要真跑 组卷→批改（写临时库），不属于"零依赖"。 */
    ['neg-a11y-baseline.cjs', ''],
    ['neg-readme-structure.cjs', ''],
    ['neg-bundled-notes.cjs', ''],
    ['neg-kid-mode.cjs', ''],
    ['neg-grade-keyboard.cjs', ''],
    ['neg-answer-mask.cjs', ''],
    ['neg-print-rules.cjs', ''],
    ['neg-print-source-id.cjs', ''],
    ['neg-answer-trace.cjs', ''],
    ['neg-difficulty-elo.cjs', ''],
    ['neg-similarity-dedupe.cjs', ''],
    ['neg-parent-report.cjs', ''],
    ['neg-source-edition-field.cjs', ''],
    ['neg-cause-stage.cjs', ''],
    /* ★ 2026-11-05：录题入库的三道新闸门（都是真库实测踩到后补的）。
       ① 裁图空白检测（bbox 框到页边留白 ⇒ 裁出近全白图，三道门禁全绿却混进库）；
       ② figBbox 必填（hasFigure=true 却没说清"图在哪儿" ⇒ 裁不出题图.jpg）；
       ③ 配图如实登记（不能再写假的"题干.html 内联 SVG"——buildStemHtml 只包纯文本，
          永远产不出内联 SVG ⇒ 配图门禁被架空）。
       每道闸门各有自己的阴性自证（摘掉判据 ⇒ 对应断言当场变红）。 */
    ['neg-ingest-crop-and-figure.cjs', '录题入库三闸门：裁图空白检测 / figBbox 必填 / 配图如实登记（21 断言，含三条阴性自证）'],
    /* ★ 2026-11-05：原图寻址的**影像备份兜底层**。
       起因：用户清理收件箱里的"重复"照片 —— 但那些照片是 52 张卡的溯源依据（台账 page 指向它们），
       删掉就断链；当时两条找回路径都兜不住（保全库没进过、影像备份有但**根本不去查**）。
       判据：保全库查不到 ⇒ 按**同路径**去影像备份找，并**核对内容 sha**（不只看路径/字节数）。 */
    ['neg-orig-backup-fallback.cjs', 'P10「一个字节一个家」：原图必须有两个家 / 非原图影像只能有一个家（含两条阴性对照与「镜像不会回来」证明，16 断言）'],
    /* ★ 2026-11-09：变式题 Phase 1 检索工具（_变式.mjs）。零库依赖（%TEMP% 自建迷你库），
       守：确定性（--json 两次逐字节相同）/ 七条候选门禁逐条生效 / 单门禁隔离 /
       跨学生重号硬失败（BUG-05 同源）/ 两种索引形态＋fixture 形状库（旧错因码）兼容。
       顺带抓过真 bug：首版门禁读 item 层的 student/subject（真库这两个字段在包装层），
       跨学生卡静默过闸——本用例的"跨学生候选"断言即由此而来。 */
    ['verify-variant-retrieval.cjs', '变式 Phase 1：检索确定性 + 七门禁逐条 + 重号硬失败 + 形状库兼容（23 断言）'],
  ];
  const SKIPPED = [
    ['portability.cjs', '需要已构建的 src\\app\\拾光小册.exe（gitignored）'],
    ['e2e-ui.mjs / neg-v2-ui-*.cjs', '需要桌面壳 exe + 9223 调试口'],
    /* ★ 2026-11-02 R11：它已挂进 full（见下方 full 块）——fixture 里不跑，别再让这行读成"quick/full 会跑"。 */
    ['selftest-pipeline.ps1', '需要 ≥2 个发布包（release\\ / 归档\\）；已挂进 full，fixture 里不跑'],
  ];
  let worst = 0;
  for (const [name] of HERMETIC) {
    {
      const rc = run(name);
      worst = Math.max(worst, rc);
      if (rc !== 0) { console.log('✖ 零依赖自检未过（' + name + '）'); process.exit(worst); }
    }
  }
  /* ★ 2026-10-25：三道数据门禁（干净克隆可跑版）。库来自 _测试环境 的物化合成库。
     verify-stem-shape 是普查脚本（不设退出判据），fixture 下不跑；它跑真库时也只是打印。 */
  if (!E.isFrozen(E.LIB)) {
    {
      const rc = runTool('_原卷台账.mjs', ['门禁']);
      worst = Math.max(worst, rc);
      if (rc !== 0) { console.log('✖ 原卷台账门禁未过（合成库形状与门禁口径漂移）'); process.exit(worst); }
    }
    {
      const rc = runTool('_待确认.mjs', ['证据']);
      worst = Math.max(worst, rc);
      if (rc !== 0) { console.log('✖ 待办证据图门禁未过'); process.exit(worst); }
    }
    {
      const rc = runTool('_配图门禁.mjs', ['门禁']);
      worst = Math.max(worst, rc);
      if (rc !== 0) { console.log('✖ 配图门禁未过'); process.exit(worst); }
    }
    /* ★ 2026-10-25：作答契约门禁也进这份白名单。合成库里的空位题必须带 answerSlots
       （fixtures\库-形状 的 _索引.json 已补），否则干净克隆一上手就被这条门禁判红 ——
       "新克隆能跑测试"是硬要求，夹具必须跟上门禁口径（同 F-06 那一类缺陷）。 */
    {
      const rc = runTool('_作答门禁.mjs', ['门禁']);
      worst = Math.max(worst, rc);
      if (rc !== 0) { console.log('✖ 作答契约门禁未过（合成库没带逐空答案）'); process.exit(worst); }
    }
  } else {
    console.log('\n────────── fixture 模式：数据门禁因 LIB 指向真库而跳过（quick 会以只读方式跑）──────────');
  }
  console.log('\n────────── fixture 模式：以下项因缺依赖而 SKIP（可见，不隐藏）──────────');
  for (const [what, why] of SKIPPED) console.log('  [SKIP] ' + what + '  ← ' + why);
  console.log('\n要跑全量：先在 README「新克隆自检」里补齐 exe 与真实库，再 `node tests\\run.mjs quick`。');
  console.log('✔ 零依赖自检全绿（fixture，用时 ' + ((Date.now() - t0) / 1000).toFixed(0) + 's）');
  process.exit(0);
}

const shell = require('./_开发壳登记.cjs');
shell.beginDevRun(E.LIB);
/* exit 监听在 _测试环境.cjs 的夹具清理之前执行：无论早退/抛错，都先关闭本轮登记壳，
   防止随后删掉开发壳仍在使用的合成库。仅认领登记且身份一致的测试壳，绝不按名清理。 */
process.prependListener('exit', () => {
  try {
    const cleanup = shell.claimExclusiveShell();
    if (cleanup.blocked) {
      console.error('✖ 退出兜底未能安全关闭开发壳：' + cleanup.note);
      process.exitCode = 1;
    }
  } catch (e) {
    console.error('✖ 开发壳退出兜底异常：' + String((e && e.message) || e));
    process.exitCode = 1;
  }
});
const priorShell = shell.claimExclusiveShell();
if (priorShell.blocked) throw new Error('上一次开发壳无法安全认领：' + priorShell.note);
shell.assertShellFree();
let worst = 0;
/* full 的版本资源与源码用例也依赖最新 exe，不能等单元跑完才重编。 */
if (mode === 'full') {
  const build = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
    path.join(ROOT, 'src', 'shell', 'build.ps1')], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
  process.stdout.write(String(build.stdout || '') + String(build.stderr || ''));
  if (build.error || build.status !== 0) throw new Error('全量前置重编失败，不使用旧 exe 继续测试（status=' + build.status + '）');
}
/* ════════ 目录级判据的**阴性自证**（2026-11-03 新增）════════
 * 为什么要（本仓老坑：判据自身零用例守 ⇒ 它宽到什么程度都没人知道）：
 *   补目录级判据的起因是 `tests\neg-server-bom.cjs` 每轮 quick 都在真库根建一次 `_probe\`，
 *   而旧断言只记文件 ⇒ 空目录对门禁**完全透明**（tests\_probe-writer-forensics-20261103.md §3）。
 * 做法：在 %TEMP% 上真造四种情形，要求判据分别"抓到 / 不误报"，另加两条源码级断言证明
 *   「分类函数不是死代码、判红真的会进退出码」。抓不到就判红 —— **不许只在心里认定它会红**。
 * ★ 2026-11-03 追加 ⑦⑧（偏差核对 P1-#3）：把"**往别的路径写必须仍红**"也做成机读对照 ——
 *   `_录题\` 是批次 1 新增的库内写入路径，当时只写了口径（`docs\录题任务契约.md §七.3`）没写判据；
 *   现在断言它「已登记在 `LIB_USER_DATA_DIRS`、不在派生白名单、多出一个文件会被判红」，
 *   并对照 `_状态.json` 仍按派生放行（防"顺手把放行改宽"）。
 * ⚠ 全程只碰 %TEMP%，不碰库。 */
if (mode !== 'fixture') {
  const dp = E.allocTempDir('gn-testlib-dirprobe-');
  const B = (name, ok, detail) => {
    console.log((ok ? '  ✔ ' : '  ✖ ') + name + (detail ? '  [' + detail + ']' : ''));
    return ok ? 0 : 1;
  };
  console.log('\n═══ 真库零写入 · 目录级判据阴性自证 ═══');
  fs.mkdirSync(path.join(dp, '已有', '子'), { recursive: true });
  fs.writeFileSync(path.join(dp, '已有', 'f.txt'), 'x');
  const snap0 = libDirSnapshot(dp);
  let dBad = 0;
  /* ① 凭空多一个**空**目录 ⇒ 必须抓到并指名（这正是旧判据漏掉的那一类） */
  fs.mkdirSync(path.join(dp, '_凭空多出的空目录'), { recursive: true });
  let dd = diffDirSnapshot(snap0, libDirSnapshot(dp));
  dBad += B('① 凭空多一个空目录 ⇒ 抓到并指名', dd.added.includes('_凭空多出的空目录'), JSON.stringify(dd.added));
  /* ② 已存在目录只改 mtime（子项增删）⇒ 不许误报（目录只比存在性，不比 mtime） */
  const snap1 = libDirSnapshot(dp);
  const mBefore = fs.statSync(path.join(dp, '已有')).mtimeMs;
  fs.writeFileSync(path.join(dp, '已有', '临时.txt'), 'x');
  fs.rmSync(path.join(dp, '已有', '临时.txt'));
  const mAfter = fs.statSync(path.join(dp, '已有')).mtimeMs;
  console.log('  ' + (mAfter !== mBefore ? '✔' : 'ℹ') + ' ②前置：已存在目录的 mtime ' +
    (mAfter !== mBefore ? '确实被改了' : '未变（NTFS 可能批处理，本臂退化为"存在性误报"检查）'));
  dd = diffDirSnapshot(snap1, libDirSnapshot(dp));
  dBad += B('② 已存在目录只改 mtime ⇒ 不误报', dd.added.length === 0 && dd.gone.length === 0,
    JSON.stringify([dd.added, dd.gone]));
  /* ③ 目录被删 ⇒ 必须抓到并指名 */
  fs.rmSync(path.join(dp, '已有', '子'), { recursive: true, force: true });
  dd = diffDirSnapshot(snap1, libDirSnapshot(dp));
  dBad += B('③ 目录被删 ⇒ 抓到并指名', dd.gone.includes('已有/子'), JSON.stringify(dd.gone));
  try { fs.rmSync(dp, { recursive: true, force: true }); } catch { }
  dBad += B('④ 自证夹具已清理（不落库、不落仓库）', !fs.existsSync(dp), dp);
  /* ⑤⑥ 源码级：证明分类函数**不是死代码**、判红真的会进退出码（否则补了也等于没补） */
  const self = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
  dBad += B('⑤ 判红条件包含目录级两项（分类不是死代码）',
    /if \(changed\.length \|\| gone\.length \|\| added\.length \|\| dirAdded\.length \|\| dirGone\.length\)/.test(self));
  dBad += B('⑥ 目录级判红会进退出码（return 里计入）',
    /return changed\.length \+ gone\.length \+ added\.length \+ dirAdded\.length \+ dirGone\.length;/.test(self));
  /* ⑦⑧ 文件级：**"往别的路径写必须仍红"**的机读对照（施工方案 §6 批次 1 风险条要的那一条）。
     起因：`_录题\` 是批次 1 新增的库内写入路径，当时只写了口径没写判据（偏差核对 P1-#3）。
     这里用**真分类函数** `isDerivedPath`（不是另抄一份）跑两条样本：
     用户数据 ⇒ 必须落进"非派生变化"（判红）；派生件 ⇒ 仍按派生放行（证明没把放行改宽）。 */
  const clsLib = rel => (isDerivedPath(rel) ? 'derived' : 'red');
  dBad += B('⑦ 库内用户数据目录已登记且**不在**派生白名单（`_录题`）',
    LIB_USER_DATA_DIRS.has('_录题') && !DERIVED_CACHE.has('_录题') && !isDerivedPath('_录题/t-x.json'),
    'registered=' + LIB_USER_DATA_DIRS.has('_录题') + ' inDerived=' + DERIVED_CACHE.has('_录题'));
  dBad += B('⑧ 库里多出 数据\\_录题\\<taskId>.json ⇒ 必须判红（"往别的路径写仍红"）',
    clsLib('_录题/t-20261103-120000-abcdef.json') === 'red', clsLib('_录题/t-20261103-120000-abcdef.json'));
  /* ★ 2026-11-03（批次 4）：`_修订\` 是"正式写入入口"的落点（`_待确认.mjs 采用`），
     与 `_录题\` 同族 = **库内合法写入但当轮必须判红**（用户数据不是派生件）。
     登记顺序纪律同 ⑦：先加名单、再加门禁，不许为了变绿塞进 DERIVED_CACHE。 */
  dBad += B('⑦b 库内用户数据目录已登记且**不在**派生白名单（`_修订`，批次 4）',
    LIB_USER_DATA_DIRS.has('_修订') && !DERIVED_CACHE.has('_修订') && !isDerivedPath('_修订/卡/P0012/c-0123456789ab.md'),
    'registered=' + LIB_USER_DATA_DIRS.has('_修订') + ' inDerived=' + DERIVED_CACHE.has('_修订'));
  dBad += B('⑧b 库里多出 数据\\_修订\\…\\<candId>.md ⇒ 必须判红（正式写入落点也不例外）',
    clsLib('_修订/卡/P0012/c-0123456789ab.md') === 'red' && clsLib('_修订.json') === 'red',
    clsLib('_修订/卡/P0012/c-0123456789ab.md'));
  dBad += B('⑧对照 派生件 `_状态.json` 仍按派生放行（没有把放行改宽）',
    clsLib('_状态.json') === 'derived', clsLib('_状态.json'));
  if (dBad) console.log('✖ 目录级判据的阴性自证未过 —— 判据没有牙齿，等于没补');
  worst = Math.max(worst, dBad);
}
/* 数据门禁先跑：原卷台账必须每张卡都回得到「整页原卷」（2026-10-09 起）。
   判据来源显式写全，不借脚本自带默认基准（教训 L-286）。
   ★ 2026-10-23：工具从 src\tools\ 找（不再从仓库根），并显式传 CTB_DATA=LIB，
     让工具和测试读同一个库 —— 否则工具会去猜库根，跟测试看到的不是一份数据。 */
function runTool(script, args) {
  console.log('\n═══ ' + script + ' ' + args.join(' ') + ' ═══');
  const r = spawnSync(process.execPath, [E.tool(script), ...args], {
    cwd: ROOT, stdio: 'inherit', encoding: 'utf8',
    env: Object.assign({}, process.env, { CTB_DATA: E.LIB }),
  });
  return r.status ?? 1;
}
  /* ★ 2026-11-13（批次 4 收尾）：原卷台账门禁**收集但不阻断**（整条链上唯一一条例外）。
     为什么单它例外：它不过的后果是「不能从卡跳回整页、不能做整页视觉复核」——那是**功能缺失**，
     不会让界面印出坏东西；而下面几道（证据图 / 配图 / 作答契约）不过时界面**真的会显示坏的**
     （破图、"如图"却没图、白留答题区），所以它们保持 fail-fast。
     改前这里是 `process.exit(worst)`：404 条未定位**一条**就把它后面 4 道门禁 + 整段**界面回归**全挡住
     —— 而"一条数据欠账让整条链停摆"比欠账本身更贵（本会话 29 个版本里 e2e 从没跑过，就是这么来的）。
     ★ 2026-11-14（P0-5 棘轮对账，决策点 3）：未定位欠账在本层按**同一个基线文件**
     （tests\原卷定位欠账基线.json，与 e2e-ui 同源）对账：
       · 未定位 ≤ 基线 **且无任何其他错误类别**（totalErrs == 未定位数）⇒ 黄灯放行（不进 worst），
         黄灯行常驻打印欠账数与基线 —— 欠账可见，只是不再卡死整条发布链；
       · 未定位 > 基线（新增欠账）**或出现其他类别错误**（越出库根/box 非法/区域非法/断链）
         ⇒ 照旧判红进 worst。
     与 e2e-ui 的分工：e2e 在 ≤5%·N 时自动恢复 ≥95% 硬断言；本侧棘轮一直护到未定位=0
     （门禁自然 exit 0），届时删除基线文件即回到原硬判红。 */
  {
    console.log('\n═══ _原卷台账.mjs 门禁（棘轮对账） ═══');
    const r = spawnSync(process.execPath, [E.tool('_原卷台账.mjs'), '门禁'], {
      cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
      env: Object.assign({}, process.env, { CTB_DATA: E.LIB }),
    });
    const gateOut = String(r.stdout || '') + String(r.stderr || '');
    process.stdout.write(gateOut);
    const rc = r.status ?? 1;
    const sum = /门禁：卡 (\d+) ｜ 未定位 (\d+)/.exec(gateOut);
    const nUnloc = sum ? Number(sum[2]) : NaN;
    const cardN = sum ? Number(sum[1]) : NaN;
    const totalM = /当前共 (\d+) 条错误/.exec(gateOut);
    const totalErrs = totalM ? Number(totalM[1]) : (gateOut.match(/^  ✗ /gm) || []).length;
    const otherErrs = (Number.isFinite(nUnloc) ? totalErrs - nUnloc : Infinity);
    let ratchet = null;
    try { ratchet = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', '原卷定位欠账基线.json'), 'utf8').replace(/^\uFEFF/, '')); } catch { }
    const ratchetOk = !!(ratchet && Number.isFinite(ratchet.unresolvedBaseline)
      && Number.isFinite(nUnloc) && otherErrs === 0
      && nUnloc <= ratchet.unresolvedBaseline && nUnloc > 0
      && nUnloc > Math.ceil(cardN * 0.05));   // ≤5% 时 e2e 已恢复硬断言，本侧仅在清账进行中护行
    if (rc !== 0 && ratchetOk) {
      console.log('⚠ 原卷台账门禁：未定位 ' + nUnloc + '/' + cardN + '（欠账棘轮生效中：≤基线 ' +
        ratchet.unresolvedBaseline + '、其余错误 0 条）——**不判红不阻断**（只许降不许升；清账完成后恢复硬判红）');
    } else {
      if (rc !== 0) worst = Math.max(worst, rc);
      /* ★ 2026-12-01（措辞修正）：原文案把「未定位 ≤ 基线」也说成「超过欠账基线 N」，
         可实测未定位 10、基线 404 时打的是「超过欠账基线 404」——**与事实相反**，
         排查的人会被直接带偏（本轮审计里就因此被误判成"条件写反了"）。
         现在：分情形各说各的话，说清为什么不判红。 */
      const unlocText = Number.isFinite(nUnloc) ? ('未定位 ' + nUnloc + '/' + cardN) : '输出不可解析';
      const ratchetText = ratchet
        ? (nUnloc > ratchet.unresolvedBaseline
          ? '（**新增欠账**，已超基线 ' + ratchet.unresolvedBaseline + '）'
          : '（未定位 ' + nUnloc + ' ≤ 基线 ' + ratchet.unresolvedBaseline + '，欠账在收敛；' +
            '但未定位已降到 ≤5%（阈值 ' + Math.ceil(cardN * 0.05) + '）⇒ 按 e2e 分工**本应恢复硬判红**）')
        : '（无欠账基线文件）';
      console.log(rc !== 0
        ? '⚠ 原卷台账门禁未过（' + unlocText +
          (otherErrs > 0 ? '，另有其他类别错误 ' + otherErrs + ' 条' : '') + ratchetText +
          '）——**不阻断**后续门禁与界面回归，但最终仍判红'
        : '✔ 原卷台账门禁通过');
    }
  }
  /* v2.5（2026-10-10）：待办证据图门禁也挂进来。
   起因：T086 的证据图路径是通配符，界面上就是一张破图（用户：「没有图形链接」），
   而这条门禁此前只在有人手动跑时才生效 ⇒ 坏数据一路漏到界面。 */
{
  const rc = runTool('_待确认.mjs', ['证据']);
  worst = Math.max(worst, rc);
  if (rc !== 0) { console.log('✖ 待办证据图门禁未过（缺图/通配符/文件不在），待办会显示破图，先修再跑界面回归'); process.exit(worst); }
}
/* 配图门禁（v2.2）：题干提到图却没图 → 卷面印出"如图"却空着（用户 2026-10-07 的原始投诉）。
   此前只在有人手动跑时才生效，2026-10-10 挂进门禁。 */
{
  const rc = runTool('_配图门禁.mjs', ['门禁']);
  worst = Math.max(worst, rc);
  if (rc !== 0) { console.log('✖ 配图门禁未过（该有图的题拿不出图），组卷会印出"如图…"却没图，先修再跑界面回归'); process.exit(worst); }
}
/* 作答契约门禁（2026-10-25 建）：用户同一天三条报障——答案不全 / 图上作答的题白留答题区 /
   下横线写不下答案。判据＝题干空位数（客观可数）× 卡片逐空答案登记。
   为什么必须是硬门禁：这三类缺陷**印出来才被发现**（孩子卷面/家长答案册），
   以前没有任何机器检查，只能靠用户一题一题点出来。 */
{
  const rc = runTool('_作答门禁.mjs', ['门禁']);
  worst = Math.max(worst, rc);
  if (rc !== 0) { console.log('✖ 作答契约门禁未过（答案不全 / 图上作答未登记 / 横线写不下），组卷会印出残缺答案册，先修再跑界面回归'); process.exit(worst); }
}
/* 着重号门禁（2026-10-25 晚建）：用户指着印出来的 Y0001 说「打点能力很差，全库都是这样」。
   根因是 `.rd` 标记在 app.css 里**从来没有样式**（新旧两版都没有）⇒ 加点字被当普通字印出来。
   判据：题面要加点必须有标记 / 一字一个标记 / 标记不许写进 svg / `.rd` 必须有可见样式
   （样式被删就被这条判据当场抓住——这是这次事故唯一能自动复现的形态）。 */
{
  const rc = runTool('_着重号门禁.mjs', ['门禁']);
  worst = Math.max(worst, rc);
  if (rc !== 0) { console.log('✖ 着重号门禁未过（加点字印不出来 / 一个字点两处 / 样式被删），卷面会缺"加点"这个条件，先修再跑界面回归'); process.exit(worst); }
}
/* 题干门禁（2026-11-07 建）：用户指着 E0017 的单题预览说「你转换出来的题干莫名其妙，谁能看得懂？
   这样的题干也能通过双盲解答？也能进库？」
   事故根因两件叠加：① **转义层套了两次**（AI 回传的 questionText 已含真标签 `<u>`，
   入库器再转义一遍 ⇒ 落盘成 `&lt;u&gt;` ⇒ 印出来是字面的 "<u>a</u>" 垃圾）；
   ② **大题指令没带进来**（只抄小题 ⇒ 题号成孤儿号，读者不知道要做什么）。
   门禁盲区：作答契约门禁查空位/答案、着重号门禁查 `.rd` 样式、配图门禁查图资产
   —— **没有任何一道门禁看"题面本身能不能读懂"**；盲解的指纹还恰恰算在乱码题面上，
   乱码反而成了"已通过"的凭据。 */
{
  const rc = runTool('_题干门禁.mjs', ['门禁']);
  worst = Math.max(worst, rc);
  if (rc !== 0) { console.log('✖ 题干门禁未过（题干里有实体化标签 / 字面标签 / 标记不配对 / 孤儿题号却没带大题指令 / 语篇残篇 / 该画线却没画线），卷面会印出读不懂的题，先修再跑界面回归'); process.exit(worst); }
}
/* 机器通道契约（2026-10-10 建）：各工具 --json 的**外部形状**。
   起因：`_盲解复核.mjs 门禁 --json` 的信封里卡片字典在 .cards，而两个消费方都按"顶层就是字典"取值
   ⇒ 指纹新鲜度门禁在工具组卷口与 v1 首页**双双静默失效**（门禁看着在、实际永远放行）。
   形状漂移没有测试兜底 = 同一类 bug 必然复发，所以把它变成断言；--selftest 顺带自证这条断言真会红。 */
{
  const rc = run('gates-contract.mjs', ['--selftest']);
  worst = Math.max(worst, rc);
  if (rc !== 0) { console.log('✖ 门禁契约漂移（有消费方会静默失效），先修再跑界面回归'); process.exit(worst); }
}
/* 安全写底座自检（2026-10-10 建）：原子写 + 拒绝"形状不对当空库" + 写前备份。
   起因：全库 JSON 真源都是 writeFileSync 就地截断覆盖（写一半被杀留半截），
   且 load() 用"形状不对就重置为空"兜底后又写回 ⇒ 真源可能被一次正常操作静默清空（BUG-01/02）。 */
{
  const rc = run('safe-write.test.mjs');
  worst = Math.max(worst, rc);
  if (rc !== 0) { console.log('✖ 安全写底座自检未过（真源的原子写/形状防护有问题）'); process.exit(worst); }
}
/* ============ 静态/单元级断言（2026-10-11 新增） ============
   起因：本轮新增了 6 条断言脚本，但**没挂进门禁 = 能绿但没人看**（同 L-175「可选工具 ≠ 机械化」）。
   这些都是纯 node、不起壳的：跑得动、够快，就全部前置为硬门禁。
   顺序：通道形状 → 原子写 → 分片往返 → 路径包含 → 服务端 4 条 → v1 注入消费 → 题干形状/指纹。 */
const unitTests = [
  /* ★ 2026-12-01/02：审计整改批次的新用例（零库依赖/纯内存，挂在 quick+full 档）。
     ⚠ 同时也挂在 fixture 档的 HERMETIC 里 —— 两档都跑，所以**断言基线必须按档分桶**
       （见 ASSERT_BASELINE 的注释：同一份基线被两档共用会互相覆盖）。
     · 复习流重排判定不丢（事件栈 + 撤销只撤最后一次 + 谁判的落进结果）
     · 到期/在册口径统一（唯一真源 + 恒等式对账 + 界面写清差额）
     · 工具链收敛（判据单一真源 / 子进程超时杀树 / 空真判据 / 口径对拍）
     · 素材灭失显式豁免（机械复核 + 欠账可见 + 找回自动解除）
     · 回收站找回护栏（母本被删进回收站是原件的最后一站）
     · 闭环稽核「已补建卡」须由真实卡片证明
     · 台账保全 / 体检摘要分类 / 录题页「挂到」独立 id / 壳的 CTB_DATA 注入与转义作用域 */
  ['neg-review-requeue-undo.cjs'],   // 复习流重排判定不丢（事件栈 + 撤销只撤最后一次）
  ['neg-test-env-isolation.cjs'],
  ['neg-shell-drawer-owner.cjs'],
  ['neg-review-event-integrity.cjs'],
  ['neg-workspace-actions.cjs'],
  ['neg-selection-flow.cjs'],
  ['neg-interface-polish.cjs'],
  ['neg-bank-stars-and-filter-cache.cjs'],
  ['neg-launch-dev-process.cjs'],
  ['neg-model-resilience.cjs'],
  ['neg-review-lifecycle.cjs'],
  ['neg-elo-replay.cjs'],
  ['neg-atomic-flush.cjs'],
  ['neg-student-workflows.cjs'],
  ['neg-pending-box-pixels.cjs'],
  ['neg-transaction-recovery-block.cjs'],
  ['neg-ingest-write-integrity.cjs'],
  ['neg-ingest-quick.cjs'],
  ['neg-ingest-quick-ui.cjs', ['--browser']],
  ['neg-review-queue.cjs'],
  ['neg-blind-answer.cjs'],
  ['neg-assertion-baseline-update.cjs'],
  ['neg-multi-index-grading.cjs'],
  /* ★ 2026-12-22（用户报障「居然不能录入对错」）：**撤过卡的题**不能把整卷批改拖死。
     真库现场：某学生 P20261220-01 的 46 题里 M0159 于 12-21 撤卡留档，第二天整卷提交
     被它 throw ⇒ 事务整体回滚、另外 45 题一道没落库 ⇒ 用户看到的就是"录入对错坏了"。
     修法两侧都改：`_撤卡.mjs` 撤卡时在批次登记 `withdrawn[卡号]`（不动 items 题序）；
     `_标记复习.mjs` 批改时凭该标记或 `_撤卡留档` 撤销记录**跳过并报出**，
     两条证据都没有则照旧响亮拒绝（"编号打错/索引选错"必须继续是硬错误）。32 断言含阴性自证。 */
  ['neg-grade-withdrawn-card.cjs'],
  ['neg-same-question-gate.cjs'],
  ['neg-mastery-last-result.cjs'],
  ['neg-withdraw-flat.cjs'],
  ['neg-withdraw-transaction.cjs'],
  ['neg-snapshot-binary-restore.cjs'],
  ['neg-workspace-layout.cjs'],     // 独立合成库服务 + Edge，双主题、三个视口、全部视图
  ['neg-selection-browser.cjs'],    // 四个视口双主题，真实选择/保存层级/焦点/IME与派生缓存对账
  ['neg-due-counts-converge.cjs'],   // 到期/在册口径统一（唯一真源 + 恒等式 + 差额说明）
  ['neg-tool-convergence.cjs'],      // 工具链收敛（判据单一真源 / 超时杀树 / 空真判据）
  ['neg-lost-verify.cjs'],          // 素材灭失显式豁免（机械复核 + 找回自动解除）
  ['neg-recyclebin-recovery.cjs'],   // 回收站找回护栏（母本被删进回收站是最后一站）
  ['neg-closure-completed-add.cjs'], // 闭环稽核「已补建卡」须由真实卡片证明
  ['neg-ledger-preservation.cjs'],   // 台账保全（写操作不许丢既有定位/元数据）
  ['neg-health-summary.cjs'],        // 体检摘要分类（硬门禁红才阻断，进度红只提示）
  ['neg-ingest-student-select-id.cjs'], // 录题页「挂到」下拉必须独立 id（卡挂错孩子的护栏）
  ['neg-shell-datahook.cjs'],       // 壳起子进程必注入 CTB_DATA（开发模式找不到库的根因）
  ['neg-shell-escape-and-dispatch.cjs'], // 壳的转义作用域 + 分派失败响应形状
  ['repo-hygiene.cjs'],                // ★ 全仓内部痕迹机检（B-09：真实化名/内部根名 tracked 0 命中；fixture 模式也跑）
  ['fixtures-smoke.cjs'],            // ★ fixtures 合成库真能用（F-05：此前 fixtures\ 是空目录）
  ['portability.cjs'],                 // ★ 可搬移性（2026-10-12）：运行时代码零硬编码路径 + exe 不嵌绝对路径 + 版本资源 + 崩溃兜底 + 日志轮转
  ['restore-drill.cjs'],               // ★ 恢复能力（2026-10-12）：真实"破坏→恢复→逐字节相等"演练 + 形状守卫自动退回 + 未知参数 exit 2
  ['chunk-roundtrip.cjs'],            // C# 分片往返逐字符相等（并自证旧算法会丢字符）
  ['neg-shell-path.cjs'],             // C# 路径包含性（并自证裸 StartsWith 会放行同前缀兄弟目录）
  ['neg-server-bom.cjs'],             // BOM 剥离一致（改前裸 JSON.parse 必抛，已自证）
  ['neg-server-get-readonly.cjs'],    // GET /api/state 不得写盘
  ['neg-server-origin.cjs'],          // Origin 加固 + POST 只收 json
  ['neg-server-static-path.cjs'],     // 静态服务路径包含（同前缀兄弟目录必须 403）
  /* ★ 2026-10-29 R2（审计 H-08，两条都是原始 socket 独立复现的）：
     ① 畸形 request-target 打挂进程（8 种 target 全部 exit=1）—— 用**原始 socket** 复现，
        并含"掏掉修复必须复现崩溃"的阴性自证；
     ② 库内 junction/symlink 读到库外文件（GET /link/win.ini → 200）—— 含"掏掉 realpath
        判据必须读到库外原文"的阴性自证，外加"库根本身是 junction 时不许误伤"的回归
        （审计给的最小修法漏了这条，会把整站静态文件全判 403）。
     两个文件还各自守住同批次的服务端加固：413（按字节计）、写路径不回显 ACAO:null、
     降级必须带 degraded 标记、端口真源 端口.json（读不到 exit 2，不回退 7187）。 */
  ['neg-server-bad-target.cjs'],      // ★ H-08-A/C/D/E + SC-09：服务端入口加固（73 断言）
  ['neg-server-junction.cjs'],        // ★ H-08-B：重解析点包含性（29 断言）
  ['neg-v2-smoke.cjs'],                // ★ v2 纯函数回归（2026-10-12 补 process.exit，此前"红了也不红"）
  ['neg-pending-answer-visible.cjs'],  // ★ 2026-11-05：待办「回话可见 + 欠账可执行」（用户报障"没人看、没人懂"；29 断言 + 负向对照）
  /* ★ 2026-11-14（异议桥）：卡上未裁决的红字异议推进待办工作台（派生视图，裁决后自动消失）。
     用户报障「教师异议待裁决，那应该推给我啊，可是待办工作台是干净的」的直接整改。
     守五段：派生契约 / 两个状态包写入方同源（只接一个 ⇒ 另一路径把它洗掉）/ 裁决→自动消失 /
     阴性自证 / KINDS 两侧含新 kind。零库依赖（自建 %TEMP% 夹具）。 */
  ['neg-conflict-bridge.cjs'],
  /* ★ 2026-11-29（红字冲突假阳性风暴）：用户报障「是需要我作为用户来裁决吗？可是我连选择或者填入意见的地方都没有啊」
     ⇒ 待办工作台冒出 10 条「红字异议」，逐条查证**全是假阳性**（红笔只划了一道线 / 写了个答案片段），
     而派生条目在台账里没有行 ⇒ 界面上**连裁决入口都没有**。
     本用例守三件：① 假阳性必须消掉（描述性红字 / 答案片段红字）；② **真冲突必须仍被抓住**
     （漏判比误报严重得多 —— 那会让错卡悄悄进组卷池）；③ 改卡不许抹掉已裁决的记录
     （修前 `改卡` 无条件重置 teacherConflict ⇒ 卡面写着「✔ 已裁决」、索引却显示未裁决 ⇒ 待办复活）。
     回归从零合成冲突/已裁决/假阳性与卡面索引分叉。 */
  ['neg-ink-conflict-false-positive.cjs'],
  /* ★ 2026-11-06（收口）：待办「回话分情况」判据 —— 用户每条回话归到哪一类、推出什么判定/处置。
     正例/负例（不该被认成这类的不许被认出来）/枚举合法性/不越权（撤卡·建卡必须留给人）
     + 真台账覆盖度（≥85%）。被判的判据脚本在**仓外**（agent 侧 dsh-ops\，不进本仓、不随包发布），
     缺它时本用例可见 SKIP 并给出 CTB_OPS_DIR 用法 —— 只挂 quick/full，不进 fixture/CI 白名单。 */
  ['neg-pending-reply-cases.cjs'],
  /* ★ 2026-11-06：原卷台账「迁移丢掉的溯源」两个新入口的护栏（都是零依赖：自建 %TEMP% 夹具）。
     ① page 侧影像备份兜底 + **尺寸自证**（尺寸不符必须拒绝，不许张冠李戴）；
     ② `导入历史 --from`（逐条自证 / 全键命中 / 框以裁图记录为准 / --dry 不写 / 幂等 / 坏输入 fail-closed）。
     ⚠ 暂挂 unitTests（quick/full）：HERMETIC 白名单的规矩是"必须先在干净克隆上实测"，
     本机这两条已在 %TEMP% 夹具上实测通过，干净克隆复核后再提升（见 commit 说明）。 */
  ['neg-orig-ledger-backup-page.cjs'],
  ['neg-orig-ledger-hist-import.cjs'],
  ['neg-v1-admit-consumption.cjs'],   // ★ v1 JS 必须真的引用 ADMIT/HEALTH（注入了没人读 = 等于没注入）
   ['verify-stem-13.cjs'],             // 合成文本矩阵：md→HTML等价、条件/title污染与真实盲解门禁
   ['verify-stem-shape.cjs'],          // 合成图形矩阵：真实模型净化、v2图形指纹与mtime边界
  ['neg-v2-ui-dash-toast-grid.cjs'],  // ★ v2 界面回归：提示不得堆叠遮挡正文 + 右栏不得挤成一字一行（含阴性自证）
  ['neg-v2-ui-review-bank.cjs'],      // ★ v2 复习流/题库：重复入账、陈旧事件、空态两态分离、判分预告口径（51 断言 + 变异自证）
  ['neg-review-counts.cjs'],          // 真实前端 VM：到期计数同池、正常退出/真实拦截分开说明（零库依赖 + 内存变异）
  /* ★ 2026-10-12 新增四组（审计 BUG-01~06/13/17 的护栏）：
     身份模型（kid|id 而非裸 id：组卷篮串题 / 剔除跨孩子误删 / 跳过-撤销同步 / 判分丢失死路）、
     待办门禁两通道同码、v1 题干净化、壳的 JSON 取值与参数转义。 */
  ['neg-v2-identity-and-session.mjs'], // ★ 组卷篮串题 / 判定丢失 / 跳过撤销不同步 / 剔除误删（28 断言）
  ['neg-pending-gate-parity.mjs'],     // ★ 门禁 --json 与人类模式必须同码同判（临时副本构造场景，跑完还原）
  /* ★ 2026-11-09（用户选 B：先钉根因再修数据）：应做动作映射**只能有一份**，且
     「处置」写盘前必须挡住与判定不符的取值。守的是当晚 25 条 RED 的确切形状：
     04:00 夜间链第一次吃到「不适用」条目，把 16 条登记成「无需处置」——
     根因是稽核算「不适用⇒已核销」、而 _待确认.mjs 注释另写一份「固定为无需处置」，
     两边从首次公开导入起就相反（触发点：11-08 08:57 夜间派发 MAX 20→50）。
     30 断言：映射语义 + 单一真源源码级断言 + 准入闸正/负例（含"台账没被写脏"）。 */
  ['neg-disposition-mapping.cjs'],
  ['neg-shell-args.mjs'],              // ★ 壳的取值 + 参数转义：带引号的备注必须逐字送达 node（真 node.exe 验证）
  ['neg-stem-img-fit.cjs'],            // ★ 题图不得撑破卷面/抽屉：卡片行内 max-width 必须被 !important 压住（P0035 溢出 39mm）
  /* ★ 2026-10-27（用户实测 P20261027-01：「刚组的卷打印有问题，应该是受了 M0111 的影响」）：
     三类卷面元素比纸宽——① 表内空位被按答案撑宽 ×6 列（M0111 表格 1351px/纸面 635px，右侧两列被裁）；
     ② 无空位宽表（M0066 乘方 8 列）；③ 内联 <svg> 带像素 width（物理/化学 45 张卡，10-12 只修了 img）。
     本用例守：渲染链真实性（空位真的带行内 min-width）/ CSS 封顶规则在场（删规则即红）/
     headless Edge 真排版 0 溢出 / 阴性自证（掏掉规则必须复现溢出）。 */
  ['neg-stem-table-fit.cjs'],
  /* ★ 2026-11-04（用户报障：「M0066 表格最左下角，负5分之一的3次方，打印版换行了，
     这一换行会造成很多误解，能不能不换行？」——附打印件截图：(− / 1⁄5 / )³ 三行）：
     根因不是分数自己的两行（.fr 是竖排分数，本就该两行），而是**边距被扣了两遍**：
     @page 已给 16mm 页边距，.sheet 自己又有 padding:16mm ⇒ 题干内容区只剩 542px；
     M0066 那格表达式要 46px 而只有 42px ⇒ 缺 4px ⇒ 被拆成三段。
     本用例守：渲染链真实性 / CSS 三条规则在场 / headless Edge **打印媒体**真排版
     （含分数的格 0 折行、0 溢出纸面、0 横向溢出）/ 阴性自证（撤掉修复必须复现折行与溢出）。 */
  ['neg-stem-math-nowrap.cjs'],
  /* ★ 2026-10-25（用户同一天三条报障，原话级）：「M0066 答案好像不全」「M0011 在图上写出答案，
     所以组卷时这类题目不需要再留答题区」「M0084 给出的下横线长度根本不够写答案」。
     用户明确要求"不许只改这三张卡，要变成制度"。本用例守四条：两份空位实现逐卡对拍 /
     有空的题必须逐空登记答案且条数对齐 / figure 卡不留答题区 / 横线按答案撑宽，
     并用临时库做**阴性自证**（少一条答案、图上作答未登记时必须红）。 */
  ['neg-answer-slot-contract.cjs'],
  /* ★ 2026-11-26（用户报障，点卡到编号）：「某学生 m0063，问了两个问题，但是给家长用的答案只是回答了第二问，
     为什么不把第一问的答案也加上？」
      根因在**录题口径**不在渲染器：配方只规定「**收哪一问**」（只收错的那一问），没规定「**答案要答哪一问**」
      ⇒ 主答案只登记了错的那一问；而印刷题干是整题、卷面让孩子做两问 ⇒ 家长拿答案册判不了另一问。
      本用例守四段：判据边界（被引用/不连续/选择题/合卡/有空位五类豁免与命中）/
      **用户点名的 M0063 必须被命中** / 阴性自证（只答第二问 ⇒ 缺口非空；补齐 ⇒ 通过）/
      接线（门禁真的调了判据且当阻断级 + 四个配方都写了这条规则 + 经验包收录）/
      纸面（用真渲染代码跑 ansHtml，断言答案册印出逐问标注）。 */
  ['neg-multipart-answer.cjs'],
  /* ★ 2026-11-26（用户报障「M0077 裁图与题目完全不对」）：
     顺着这条报障查出**三个**互相关联的真缺陷 ——
     ① 证据裁图切错位置（M0077 裁到的是同页第1题选项，第12题实际在 y≈0.845；M0078 同病）；
     ② **跨页插图裁不出来**（M0077 的 p/kPa 图被排到 p2 顶部 ⇒ 图永远裁不出 ⇒ 台账 need=false
        ⇒ 一张写着"如图"却没有图的题安安稳稳躺在库里）；
     ③ 插图的空白阈值用错了量级（文字块标定的 5% 会把 4.63% 的稀疏线条图判成空白）。
     本用例守新判据「**图声明未落地**」（任务单 hasFigure=true ∧ 台账 need=false ⇒ 报），
     并守 M0077/M0069/M0046 修完之后不再被报（防"修完还红"）。 */
  ['neg-fig-declared-but-missing.cjs'],
  /* ★ 2026-11-27（用户报障「M0067 题干明写只收第1小问，却把第2小问也出给孩子了」）：
     与 2026-11-26 的 M0063 报障**同族、方向相反** ——
       M0063：题干两问、答案只一问 ⇒ 家长判不了；
       M0067：同一道大题已拆成两张卡（M0067=① / M0068=②），
               可 M0067 的题干还留着②的**横线空位** ⇒ 印出来②也变成"要做"的题。
     本用例守新判据「**拆卡串味**」（`_拆卡串味.mjs` 唯一实现）：
       只认**答题空位**（别问的纯文字是"大题条件"，要带上；表格里的编号引用不算），
       并守 M0067 整改后全库 0 张串味 + 阴性自证（改回原样必须报出来）。 */
  ['neg-split-contamination.cjs'],
  /* ★ 2026-11-27（用户报障「某学生 M0161：为什么 22 不是另一个正确答案？」复核时挖出）：
     ① **改卡裁图找不到原图** —— 台账里 `page` 的原路径可能已失效（收件箱被清空 / 原件被改名），
        字节在**内容寻址的保全库** `_原图\` 里（实测真库 657 张卡里 **97 张**的 page 路径已死）
        ⇒ 改卡的原图查找只看"路径在盘"⇒ 这类卡**永远裁不好**（M0161 的证据图就一直停在第 7~8 题）。
        修法：接上 `_原图寻址.mjs` 的**唯一实现**（按内容找回，只认字节完全相同）。
     ② **改卡静默抹掉卡面上"人工增补"的段落** —— 本仓卡面有两套形态：工具生成的
        （`buildRecord` 的段落）与**人手写进去**的（实测 **449/657** 张有「记忆口诀」、
        **490/657** 张有「举一反三」，**索引里没有对应字段** ⇒ 工具既不生成也不认识）
        ⇒ 改卡原先整份重写卡面 ⇒ 一次改卡就把这些抹了。
        修法：改卡把**工具不管**的段落原样接回去并**可见**地说明保留了什么；
        `buildRecord` 另加 `mnemonic` / `variantsNote` 两个入参。 */
  ['neg-record-extra-sections.cjs'],
  /* ★ 2026-11-27（用户报障「某学生 Y0021：这一类的题目…孩子是无法做的…建议不要收录进题库了」）：
     **不可判定主观题**（启示 / 谈看法 / 开放表达）——没有唯一标准答案，孩子无法判定自己对错。
     盲解对这类题**天然失效**（它验"能否写出像样答案"，不验"孩子的答案错在哪"）
     ⇒ 这类题会通过题干门禁/作答门禁/配图门禁/盲解复核的**全部**检查。
     本用例守：判据三条件同时成立才阻断 / 缺一条都放行 / 「采分点」三字不算依据 /
     入库器真的拒收 / Y0021 已撤且留档完整 / 其余开放题候选未被误伤。 */
  ['neg-open-subjective-gate.cjs'],
  /* ★ 2026-10-25 晚（用户指着印出来的 Y0001：「从印刷体来看，你的打点能力很差，全库都是这样」）：
     实测根因不是标错字，是 `.rd`（加点标记）在 app.css 里从来没有样式 ⇒ 加点字印成普通字。
     本用例守四段：样式画得出点 / 净化链路不吞 class / 清稿保留加点语义 / 真库无漏标，
     外加 6 条**阴性自证**（删样式、藏样式、漏标、一字点两处、标记写进 svg 都必须红）。 */
  ['neg-emphasis-mark.cjs'],
  /* ★ 2026-11-22（M0070 报障）：jpg 图卡整条链修复的阴性对照。
     ① 生成状态 fig 探测（题图.jpg 优先/配图.svg 兜底，变异自证）；② 清稿对无内联图的图形卡
     必须声明"本题配有图形"；③ 门禁图形层检查复活（原 if(action==='双路') 恒假死代码）——
     新批次硬拦、历史批次 meta 计数不拦。23 断言，全部跑自构造临时库。 */
  ['neg-fig-chain.cjs'],
  /* ★ 2026-11-23（用户裁定「配图三级来源：先上网找图 → 再清洗裁图 → 最后动手画」）：
     此前 `_配图门禁.mjs` 只判「有没有图」，**不判图好不好** —— 实测真库 39 张 jpg 里
     21 张是剪自孩子作业本的糊图（最窄 218 像素）、M0070 的图上还带红笔批改、
     台账 need=false 却挂着在用的图有 7 张，而门禁当时 exit 0 全绿。
     本用例守五段，各带阴性自证：① 尺寸不足（阈值降到 1 ⇒ 必须不再报，证明判定是阈值驱动）；
     ② 台账矛盾 vs 遗留冗余（题干已内联 svg ⇒ 只提示不阻断）；③ 来源未登记（kind=jpg 没写
     清洗痕迹/网上出处 ⇒ 报红）；④ 红笔残留（深检，连通域判形不判单像素）；
     ⑤ 换图即失效（题图.jpg 内容变 ⇒ 盲解指纹变；原实现只算题干.html ⇒ 换图指纹不变）。
     9 断言，全部跑自构造临时库。 */
  ['neg-fig-quality-gate.cjs'],
  /* ★ 2026-11-07（用户指着 E0017 的单题预览：「你转换出来的题干莫名其妙，谁能看得懂？
     这样的题干也能通过双盲解答？也能进库？」）：
     事故根因两件叠加 —— ① **转义层套了两次**（questionText 已含真标签 `<u>`，
     入库器再 escapeHtml 一遍 ⇒ 落盘成 `&lt;u&gt;` ⇒ 印出来是字面 "<u>a</u>" 垃圾）；
     ② **大题指令没带进来**（只抄小题 ⇒ 题号成孤儿号，读者不知道要做什么）。
     本用例守五段：判据能力（**含已知事故样本**）/ 判据**不误报**（数学不等号、合法内联标记、
     卡片外壳都判绿 —— 第一版写宽了会全库 590 张误报）/ 题号抽取必须命中 `( ) 3.` 形态
     （不剥行首括号就命中不了事故样本 ⇒ 自证失败）/ 入库器拒收 + 保真 / 阴性自证。 */
  ['neg-stem-readability.cjs'],
  /* ★ 2026-11-22（用户定案「原题是上下结构的分数，转换出来也一定是上下结构」）：
     判据⑨分数保真：A 级拦复合分式压扁（(2x+m)/(x-4)、a/(12b)——括号=消歧=原卷竖式的证据），
     B 级列简单比值清单（k/x、1/3）；单位（m/s、r/min）、复合单位（g/(cm³)）、页码（p25/p25）、
     英语词组豁免。守四段：判据能力 / 不误报 / 入库器拒收（IS_ENTRY 守卫后可 import）/ 阴性自证。 */
  ['neg-fraction-stack.mjs'],
  ['neg-paper-count-and-ledger-filter.mjs'], // ★ 组卷角标/配卷屏同口径 + 台账按学生过滤 + 行可读性 + 未入账打印警告 + 回录题号 + 台账复原卷 + 操作条吸顶（75+ 断言）
  /* ★ 2026-11-21（用户要求「孩子试卷与家长答案，都有页数编号」）：页码只能走壳侧打印页眉页脚
     （Chromium 打印管线不支持 CSS @page 计数器）——本用例守四段：壳启用页眉页脚 + 页眉=前端
     透传卷名 + 页脚本地路径被清（隐私）/ H.pdf 透传 title / 试卷·答案册·家长报告三个消费点
     各带名头 / 阴性自证（壳退回 null、掏开关、掉 title 都必须红）。 */
  ['neg-pdf-page-number.cjs'],
  ['neg-pdf-overwrite.cjs'],
  /* ★ 2026-11-21（合并录入）：同一次打印拆成的多批（跨学科组卷）在台账合成一个「录入对错」，
     题号按打印的整张纸连排、提交按批次拆开落库——后台批次模型零改动。守四段：
     组号只拆 ≥2 批时签发 / 分组判据三条 / lead 行合并键 + covered 行摘键 / 抽屉题号连排
     + 分节不重置 + 逐批提交（含三条阴性自证）。 */
  ['neg-print-group-merge.cjs'],
  /* ★ 2026-10-24（用户报障「我给学生A出了两次试卷，发现第一次与第二次题目是一样的」）：
     实测两批交集 30/30。两层根因各一条断言：① 工具侧没有"这题最近印过"的概念 → 新增防重复组卷门禁（默认 7 天）；
     ② 入账后不清空选题篮（localStorage 持久化）→ 下次直接再印一遍。
     真跑工具（副本库，不碰真库）+ 变异自证（把 REPEAT_DAYS 掏成 0，拦截必须消失）。 */
  ['neg-paper-no-repeat.cjs'],
  /* ★ 2026-11-05（MUSE 复核整改）：_标记复习.mjs 八项守卫（F02/F03/F05/F06/F08a/F08b/F08c/F08e）。
     起因：CHANGELOG 2026.11.04.01 声称修了这 8 项，但该文件在 PR #9 的 diff 里零改动
     （blob 6adf193d… 前后相同）—— "文档说修了、代码里不存在"。本用例每项都真跑工具
     （副本库）+ 变异自证（掏掉守卫必须复现缺陷），防"只改 CHANGELOG"复发。 */
  ['neg-mark-review-gates.cjs'],
  /* ★ 2026-10-25（用户实测：第一张英语卷「组卷入账」报裸堆栈）：同一学生按学科拆多份索引
     （七年级-某学生\数学 与 英语 都指向同一个 student），findIndexFile 旧实现"取扫描序第一个"永远命中
     字母序靠前的数学，英语卷必在编号检查处 throw；前端又只留 stderr 尾部 400 字，原因行被切掉。
     修复后 subject+ids 覆盖率参与选索引；报错带索引文件定位。真跑工具（副本库 + 注入排序在前的
     同名异学科小索引）+ 变异自证（掏掉 prefer 退回旧行为必须复现事故签名）。 */
  ['neg-paper-split-subject-index.cjs'],
  /* ★ 2026-10-24（用户要求「任何时候、任何阶段都可以撤销某张试卷；撤销后题目恢复未组卷」）：
     工具侧真跑（副本库）：撤批=整卷退回（已判流水/错误次数回滚，复习态逐字段回组卷前）+
     ledger.paperSeq 水印防批次号复用（撤掉当天最大号，新卷拿更大的号；掏掉水印的变异源码复现重号）。 */
  ['neg-paper-revoke-restore.cjs'],
  ['neg-card-shape-reviews.cjs'],     // ★ 复习字段形状：reviews 元素全为对象 + 字段不得整体缺失（2026-10-16 启动崩溃 37 卡事故门禁，含阴性自证）
  /* ★ 2026-10-27：配方层（AI 方法层）是**唯一没有硬门禁兜底**的一层——它退化时的表现不是报错，
     而是"AI 输出变得略微变差"，肉眼看不出来。本用例守：五件套齐全 / 学科真分派（物理不许带英语规则）/
     schema 真校验（12 个阴性样本逐条必须被拒）/ skipped 不许空数组（装懂）/ 指纹随内容变 / 自检真能判 FAIL。
     起因：原型（work\github-publish\proto）的 schema.json 写得漂亮但运行时零校验、0 条断言，谁也没发现。 */
  ['neg-recipe-contract.cjs'],
  /* ★ 2026-10-21 新增（用户报障「办完之后还会弹出来，不能消失」）：三个缺陷叠加的护栏——
     拆条复用旧编号（重号）→ find 取到已作废那条 → results 为空被当成功。
     三条缺一条都不会复现，所以必须一起守：重号门禁 / 落库打对条目 / 编号扫描认 T1xx。 */
  ['neg-pending-dupid-resolve.mjs'],
  /* ★ 2026-10-21：反射直接调**已编译 exe** 里的 ParseResults，证明 T1xx 能被解析。
     壳是编译产物——"源码改了但 exe 还是旧的"是这类事故的常态，只读源码证明不了修复生效。 */
  ['verify-shell-parser.mjs'],
  /* ★ 2026-10-24（用户实测 BUG#1）：空库里没有任何地方能建"孩子"，新用户进门就堵死。
     本用例守三层：工具能建出合法索引 / 界面空库有「＋ 新建学生」/ 前端→壳→工具这条链接上了。
     它同时守"空库可用性"这条产品底线 —— 没有它，删掉那个按钮不会有任何门禁变红。 */
  ['neg-create-student.cjs'],
  /* ★ 2026-10-24 审计整改（D-049/D-050）：把 3 个**有效但游离**的测试挂进门禁。
     游离 = 能绿但没人跑。实测这批游离测试里有 1 个已经红了半年没人知道
     （neg-stem-backfill 把动态基线写死），所以"游离"本身就该当缺陷处理。 */
  ['neg-stem-backfill.cjs'],            // ★ 补题干后 13 张卡盲解仍有效（原游离且已红，基线改关系式）
  ['smoke-shell.mjs'],                  // ★ 壳冒烟：能起、页面能载、关得掉（5.8s）
  ['neg-v2-pagesmoke.cjs'],             // ★ v2 页面冒烟：内联题图加载 + 真实卡 C0003 补图（14.3s）
  /* ★ 2026-11-03（批次 1 收尾 + R8 整改①实机证据）：真 exe + 真 CDP 驱动录题页全流程 ——
     勾图 → 生成任务单（--task 透传，任务号上屏，记录落临时库）→ 桥级三层校验（0/2/3）→
     UI 粘回三层显示 → 人工确认写 confirmedAt → 跨任务贴错红显"不要入库"。
     同时实证 meta CSP 下 AddScriptToExecuteOnDocumentCreated 注入的桥还活着（壳模式 file://）。
     ★ 2026-11-03 补齐（B-1 回归后，34 断言）：本用例**兼守「页面在新 CSP 下还能用」** ——
     CDP `Log.enable` 收 `Log.entryAdded`，断言 security 违规 = 0（规范类提示白名单化，
     白名单就写在断言旁边），并实测「⟳ 重载界面」按钮真能 reload、证据图坏图红块真会出现。
     为什么必须由它守：CSP 违规走 `Log`（security）而**不是** `Runtime.exceptionThrown`，
     只收未捕获异常的用例对这类回归是全盲的 —— 实测漏掉过 `shell.js`/`pending.js` 两处
     内联 `onclick`/`onerror` 被自家新 CSP 打死（B-1）。
     前置：`src\app\拾光小册.exe` 已编译；缺 exe ⇒ 显式打印 `RESULT=SKIP(<原因>)`
     （SKIP ≠ FAIL，但**不许静默 exit 0**；干净克隆因此只是"跳过"，真覆盖在有 exe 的发布前那一轮）。
     只杀自己启动的那个 pid（不再按镜像名 taskkill /IM —— 那会打掉用户正开着的壳与并发用例）。 */
  ['neg-v2-ingest-task-e2e.cjs'],
  /* ★ 2026-10-28（用户截图报障「拾光小册正式版，这是什么错误？」）：某学生库 97 张卡被准入当
     「数据欠账」拦下，而它们**盲解全部已过** —— 缺的只是没人把「独立判卷」写进 answerSource。
     根因是结构性的：全仓没有任何工具写这个字段。修法：盲解工具落结论时顺带补。
     本用例守三条边界（只跑一路不写 / 两路指纹不等不写 / **已有非空值一律不覆盖**），
     在自建合成库上真跑工具，并已做变异自证（掏掉"不覆盖"规则 → 用例当场红）。 */
  ['neg-answer-source-autofill.cjs'],
  ['neg-lookup-gate.cjs'],
  ['neg-review-focus.cjs'],
  ['neg-ingest-resilience.cjs'],
  ['neg-paper-resilience.cjs'],
  ['neg-grade-resilience.cjs'],
  ['neg-backup-resilience.cjs'],
  /* ★ 2026-10-30 外部安全审计（Codex 那轮 11 项）的整改护栏。每条都自带"掏掉修复必红"的阴性自证，
     所以它们是**真的会红**的门禁，不是"装个样子能绿"。 */
  /* S03+S07：桌面壳导航白名单 / 消息桥来源 / 重解析点。
     改前 NavigationStarting 用字符串前缀 `u.StartsWith("http://127.0.0.1:"+port)` ⇒
     `http://127.0.0.1:7187@attacker.example/` 直接通过（userinfo 伪装另一端主机）；
     OnWebMessage 处理 readFile/mark/openFile 前不核 e.Source；TryResolveInsideRoot 只做字符串包含性
     ⇒ 库内一条 `mklink /J link C:\Windows` 就能读库外（HTTP 侧早已补 realpath，C# 桥一直漏着）。 */
  ['neg-shell-source-and-reparse.cjs'],
  /* ★ 2026-11-04（外部复核实测 P0·Critical）：桌面壳**写闸取放配对**。
     壳的 `WriteGate`（SemaphoreSlim(1,1)）是所有写操作的互斥闸；改前 8 个取闸的写操作里
     **3 个取闸不放**（TaskConfirm / ReviewCandidate / ReviewAdopt）⇒ 一次调用就把写闸焊死，
     此后组卷/批改/归档/办结全部排队等 20 分钟后超时（用户看到"点了没反应"）。
     它同时解释了 `run.mjs full` 恒 exit 3：e2e-ui 每次都调 taskConfirm ⇒ 把写闸焊死
     ⇒ 紧随其后的 e2e-writepath 拿不到桥响应。用例自带"摘掉放闸必红 / 挪到正常路径必红"的阴性自证。 */
  ['neg-shell-writegate.cjs'],
  /* ★ 2026-11-04（外部复核实测 M2）：抽屉/确认框 body 的 **HTML 汇点收口**。
     实测漏洞：`views\paper.js:276` 的 `body: M.healthText() + …` **没有** `U.esc`
     （同一段文案在 `views\review.js:422` 转了）⇒ 而 `M.healthText()` 的值来自
     `dataHealth.papers`，那里拼着 **Node 的 JSON.parse 报错**（它会把输入前 30 字符原样回显）
     ⇒ 数据里天然带 HTML ⇒ 未转义时进 drawer.innerHTML ⇒ 注入链闭合。
     修法：**在汇点收口**（body 走标签白名单净化 `S.safeConfirmHtml`），
     不是逐个调用点补 —— 本仓同族已栽两次，都是"复制粘贴文案时漏一处"。
     用例含 12 种载荷 + 合法富文本回归 + 摘掉净化必红的阴性自证。 */
  ['neg-confirm-html-sanitize.cjs'],
  /* ★ 2026-12-09（B-06「innerHTML 入口核查」）：**灯箱**（`S.lightbox` / `loadLb`）是另一个
     HTML 汇点，此前**没有任何机检**。它的 `q/detail/hint/cap/rel/orig/origBy` 全部来自题卡与
     待办台账（用户数据），`chips/foot` 则是调用方自拼的受信 HTML。
     用例钉四条：7 字段 × 12 载荷必须转义 / 受信通道原样保留 / 全仓 chips-foot 生产者的
     动态插值必须过 U.esc（静态）/ 摘掉 it.q 的 U.esc 必须变红（阴性自证）。
     ⚠ 本用例是**零库依赖**（只读源码 + vm 跑真前端），但按仓规「进 HERMETIC 必须先在干净克隆实测」，
       本轮未做干净克隆，故只挂 unitTests（quick/full）。 */
  ['neg-lightbox-html-sanitize.cjs'],
  /* ★ 2026-12-09（W-1 图表可访问性，依据 WCAG 1.4.11 / 1.4.1 原文）：
     ① 从 tokens.css 解析浅/深两套主题的 --surface 与 11 个图表色，逐色算 WCAG 对比度并断言 ≥3:1
       （**不取整**：2.999 不达标）。实测最低 3.313:1（浅色 --d-mid）、深色最低 5.182:1。
     ② 五张图（ring/donut/bars/line/heatmap）的根 <svg> 必须带 role+aria-label+<title> ——
       改前 ring 连标题都没有，四张图的 <svg> 根没有 aria-label（读屏软件只拿到一串图形）。
     ③ 图元级 <title> 不得被新写法吃掉（数值不只靠柱高/扇区颜色传递）。
     ④ 阴性自证：把浅色 --d-mid 调到 1.033:1 ⇒ ① 必红；摘掉 aria-label ⇒ ② 必红。 */
  ['neg-chart-contrast.cjs'],
  /* ★ 2026-12-16：折线图数值轴刻度 + 错因层/编码规格化（两处真实缺陷，见用例头注释）。
     零库依赖（只读源码 + vm 合成 DOM/内存变异），本轮按仓规先挂 unitTests；fixture 白名单
     需在干净克隆实测后再扩。 */
  ['neg-cause-and-axis-20261216.cjs'],
  /* ★ 2026-12-16：库根元数据 `_索引.json`（students/grades/subjectDirs）不是学生册；
     旧 indexFiles 把它交给严格读取导致生成状态失败、演示库生成器跑不完。零库依赖
     （只读源码 + 临时目录自建夹具 + 真生成器实跑）。 */
  ['neg-root-meta-index-20261216.cjs'],
  /* ★ 2026-12-17：打印态页脚残留 skip-link「跳到主要内容」+ 多出一页。
     根因是 .skip-link 在 #app 之外、旧打印隐藏规则 #app>* 管不到；补 @media print 隐藏。
     零库依赖（只读源码 + 正则，含阴性自证）。 */
  ['neg-print-chrome-20261217.cjs'],
  /* ★ 2026-12-18（第三轮全量核实）：两路重新盲解并落当前指纹后，清除历史
     `blindFpAssumed` 告警（只跑一路 / 两路指纹不等时不许清）。临时合成库真跑 CLI。 */
  ['neg-blind-assumed-clear.cjs'],
  /* ★ 2026-12-10（W-3 FSRS 影子估计）：新模块 `src\tools\_fsrs.mjs` 按 FSRS-6 公式原文实现
     "今天还记得的概率 R"，**只算不用**（不参与任何排期）。公式真源逐行核对过：
     open-spaced-repetition/awesome-fsrs wiki「The Algorithm」。
     用例用**原文恒等式**对拍（不是自证自）：R(S,S)=0.9、R(0,S)=1、S₀(G)=w[G-1]、
     D₀(G)=w4-e^(w5(G-1))+1、通过档 SInc≥1、答错后 S 不升；另守"影子模式"本身：
     `_标记复习.mjs` / `model.js` 不得引用 _fsrs（否则复习日会被偷偷改掉）。 */
  ['neg-fsrs-shadow.cjs'],
  ['neg-fsrs-evaluation.cjs'],
  ['neg-cram-practice.cjs'],
  ['neg-cram-ui.cjs'],
  /* ★ 2026-12-10（W-4 考前冲刺，依据 RemNote 官方「Preparing for an Exam」原文）：
     复习流新增 `exam` 题源 —— 考前 3 天内该科**全部**可练题进队列（对标 Final Review Period），
     3–7 天先清到期与未掌握（Catch Up），更早按常规只出到期题（Prioritization）。
     用例在真前端上验五阶段边界（0/3/4/7/8 天与已过期）、final 期确实拉进未到期题、
     **不绕过组卷门禁**（已掌握/准入不过/已归档都不进池）、只含计划那一科、
     失效计划不出题（不静默跑成全量），含"摘掉 final 分支必红"的阴性自证。 */
  ['neg-exam-sprint.cjs'],
  /* ★ 2026-12-10（组卷难度按 ability 动态）：Elo 一直在算但**只写不读** —— `生成状态` 不往外给、
     前端零引用，组卷只按人工三档难度选与排 ⇒「按孩子水平组卷」没有依据。
     本轮接上：卡 `elo` + 按学科能力进状态包，前端新增 `M.pickByAbility`（窗口 0.55–0.90 优先、
     学科轮转、去重、卷面易→难、纯确定性）与 `M.paperPredict`，组卷页给「按水平自动选题」与难度预估。
     用例守：先验表与 `_难度.mjs` 的 initialEloOf **逐值对拍**（前端拷贝不许漂移）、期望分同式、
     能力取值顺序（按学科 > 学生级 > ELO_INIT）、选题五条规则、接线、以及窗口判据的阴性自证。 */
  ['neg-paper-ability-pick.cjs'],
  /* S01+S04：题干净化。改前标签白名单循环结束后 `out += s.slice(last)` 把**未匹配原文**直通，
     末尾不闭合的 `<img src=x onerror=…` 整段原样输出，再被模板补的 `</div>` 补上闭合 ⇒ 事件脚本执行
     （审计在真 Edge 里复现过）；CSS 转义 `u\72l(...)` 与 SVG fill/stroke 的 url() 也一路放行。 */
  ['neg-stem-sanitize.cjs'],
  /* S02+S05+S06+B01：本机服务端。改前 `Origin: null` 被当可信来源（沙箱 iframe 的源就是 null）、
     不校验 Host（DNS rebinding 的服务端必要条件）、POST /api/state 不收 JSON 也不拒不受信来源、
     状态包读失败被空 catch 吞掉继续回旧数据。 */
  ['neg-server-host-and-token.cjs'],
  /* D01+D02：写入一致性。改前壳有 Global mutex、HTTP 只有进程内队列、CLI 连进程内锁都没有
     ⇒ 两条通道"读同一份旧数据 → 各自改 → 各自原子覆盖"，后完成的把前一个的修改整段丢掉
     （本用例用 6 个真进程跑，一次就抓到锁自身的抢锁竞态）；批改先写台账再写索引，
     第二次写失败就留下"台账说批改了、索引没动"的半截状态。 */
  ['neg-write-lock-and-txn.cjs'],
  ['neg-concurrent-write-lock.cjs'],
  /* ★ 2026-10-31（Lead 本轮新写，原为游离文件）：写锁僵尸回收的 TOCTOU + 事务回滚保留恢复材料。
     「游离 = 能绿但没人跑」，本仓已把它当缺陷处理（见上面 D-049/D-050 那段），故一并登记。 */
  ['neg-lock-reclaim-race.cjs'],
  ['neg-lock-migration-and-cache.cjs'],   // ★ 2026-11-05 合并评审 P0-1/P0-2/P1-2/P1-3/P2-5：旧布局迁移只在持锁后、只动本库；启动时间缓存随 PID 死亡作废
  /* P01：发行包夹带开发机日志。实测 release\GlimmerNote-2026.10.30.03 的 app\shell.log 有 480 字节，
     内容是本机绝对路径；根因是打包脚本整目录复制界面目录。本用例从 build-release.ps1 里**读出真实
     黑名单**在临时目录上实跑，并用"规则掏空"做阴性自证。 */
  ['neg-release-package-hygiene.cjs'],
  /* ★ 2026-10-31：影像备份的分母口径（同一份用例，fixture 模式也跑）。
     它是本仓"唯一真正会永久丢数据"的那个口子的机器化判据：覆盖率的分母必须是
     "全库扫描 − 显式可重建"，不是工具按文件名挑出来的那一撮。
     ★ 2026-11-01：镜像判据随离机镜像功能移除（用户决策）而删除。 */
  ['neg-image-backup-coverage.cjs'],
  /* ★ 2026-10-31：原图兜底寻址（`_原图寻址.mjs`）。
     这条链解决的是"**清空收件箱不会让任何一张卡断链**"：
     台账记的是路径字符串，路径没了（收件箱被清空 / 原件被改名）时，
     按内容（sha256）从保全库找回**字节完全相同**的那一份。
     判据必须能红：①路径与保全库都没了 ⇒ 必须判红，不许兜底成"没事"；
     ②同路径换成**内容不同**的另一份 ⇒ 不许顶替（必须按内容核对，不是按路径猜）。 */
  ['neg-orig-fallback.cjs'],
  /* ★ 2026-11-03（偏差核对 P3-#7 / 施工方案 §3 P1-2）：`_原图寻址.mjs` 的两条硬判据 ——
     ①原路径在盘但**大小与台账不符**时不许再判 `direct`（旧代码那段是个空 if + 注释，字节不符也照用）；
     ②一路径登记两个 sha 不许**静默取第一**（旧代码 `if (!rev.has(sha))` 保留先到的那个 ⇒ 悄悄给错人）。
     含三级"零 IO 常态"自证（同尺寸异内容仍必须 `direct`、`hashed===0`、且有 `hashed>=1` 的反向自证防恒真），
     以及"掏掉①/掏掉②必须分别变红"的变异自证（隔离副本里真变异，真文件零改动）。
     回归基线：真库 `_原卷台账.mjs 门禁` 的"已从保全库按内容兜底 460 条"改前改后**输出逐字节相同**。 */
  ['neg-orig-address-verify.cjs'],
  /* ═════════ 2026-10-31 外部复核 E 区四条整改的护栏（同一次改动里补，见 CONTRIBUTING §七）═════════
     E01：`full` 门禁真写用户真库、吃掉历史备份。根因链：`_测试环境.cjs` 的 LIB 在开发机上就是
     真库（isFrozen=true）→ launch-dev 把 CTB_DATA 传给壳 → e2e-writepath 通过 CDP 真跑组卷/批改/撤批
     → `_安全写` 的 backupJson 只留 8 份 ⇒ 真库三个目录各被删 8 份已跟踪备份。
     而 `assertWritableLib` 全仓**真实调用点=0**（死代码），`_备份-真源\` 的轮转还是**无条件**按派生放行。
     本用例守三件事：冻结库上 e2e 必须打印 RESULT=SKIP（不是静默通过、更不是真写）、
     `assertWritableLib` 必须真有调用点、备份轮转放行必须是**有条件**的（冻结库上必须不放行）。 */
  ['neg-e2e-frozen-lib.cjs'],
  /* E02：`run.mjs` 的"语义等价"判据太宽（索引只比 7 个字段、台账只比 4 个），实测 22 项扰动里
     11 项真损坏被判等价。本用例逐项构造"只改一个业务字段"的变体，要求每种都判不等价，
     并把旧判据原样搬进来做**对照**（旧判据必须放行 ⇒ 证明这条用例有牙齿）。 */
  ['neg-semantic-equivalence.cjs'],
  /* E03：verify-deploy 的 exit 2 同时表示"没有运行区"与"清单损坏"，两个调用方一律当"没有运行区"
     放行 ⇒ 清单损坏 = fail-open（实测损坏清单能让 pre-commit 允许提交）。
     本用例造临时运行区真跑 verify-deploy，断言损坏清单返回阻断码、且 run.mjs/pre-commit 的豁免
     分支**不会**吞掉它（判据收在 `_测试环境.cjs` 的 classifyVerifyDeploy，调用方与它做对拍）。 */
  ['neg-verify-deploy-manifest.cjs'],
  /* E04：一键回滚不重写 `_deploy-manifest.json` ⇒ 正常回滚后 verify-deploy 必然误红（实测
     deploy 0.0.1→0.0.2 都 exit 0，rollback 后 exit 1）。本用例在沙箱里真跑 rollback.ps1，
     断言"回滚后清单版本 == 落地版本"且 verify-deploy exit 0，并用"只恢复 app\、不重写清单"的
     旧行为做阴性自证（旧行为下 verify 必须红）。 */
  ['neg-rollback-manifest.cjs'],
  /* ═════════ 2026-10-31 外部复核 A/B/C/D 区整改的护栏（同一次改动里补，见 CONTRIBUTING §七）═════════
     A03：状态生成器从不取库写锁 ⇒ 与 CLI 批改并发时产出"跨事务拼接"的 `_状态.json`
     （同一份包里"试卷已批改"+"卡片还没复习"并存）。本用例起真生成器进程，从外部读锁文件
     断言运行期确实被它持锁；阴性自证：摘掉取锁后它整个运行期都不持锁。 */
  ['neg-state-gen-mixed-snapshot.cjs'],
  /* B03：`_快照 --restore` 不取锁 ⇒ 能把台账恢复成旧版、插进另一笔未提交事务内部
     （台账旧、索引新，两边都报成功）。本用例用一个真持锁者占库，断言 restore 在锁释放前
     不写目标文件、且释放后才完成；阴性自证：摘掉取锁后它当场插队改写。 */
  ['neg-snapshot-restore-lock.cjs'],
  /* ★ 2026-11-12：把「数据区门禁」整族的阴性对照接进链。此前 `neg-data-area-rules.mjs`
     （223 断言、61 KB 门禁的守卫）**不在 run.mjs、不在三个钩子、也不在 CI** ——
     而 CONTRIBUTING 与 `docs\数据区规范.md` 都把它写成必跑步骤 ⇒ 整族数据区规则事实上无人执行。
     它零库依赖（自建 %TEMP% 合成库 + `allocTempDir` 登记清扫），可直接进 unitTests。 */
  ['neg-data-area-rules.mjs'],
  /* ★ 2026-11-12：F05 / F04 / R-04 / F02 四个新用例**已按仓规在干净克隆实测通过**
     （`git clone --no-hardlinks` 到 %TEMP%，无 exe、无真库；实测 13+13+16+9=51 断言、exit 0）
     ⇒ 已搬进上面的 HERMETIC 白名单，此处不再重复挂（unitTests 循环不去重，挂了会跑两遍）。 */
  ['neg-snapshot-text-and-force.cjs'],    // ★ 2026-11-05 合并评审 P1-5/P0-4：md/html 掏空不许直接恢复；--force-restore 二次确认 + 审计
  /* ★ 2026-11-23（审计 D-04 · P1）：防掏空校验的字段表/计数器**按真源实测纠正**——
     _盲解双路 顶层是 lanes（修前写成 cards）、_配图台账 是 cards（修前 figures）、
     _页码映射 是 rules（修前 mappings）；且 _原卷台账.cards/_原图台账.objects/_盲解双路.lanes/
     _配图台账.cards 是**键值表**（值是裸对象），修前 countOf 恒计 0 ⇒ 四份台账被掏空也"恢复通过"。
     本用例对 4 份台账真跑 `_快照 --restore 掏空版`：必须拦下并退回；变异自证（旧字段表+旧计数器
     必须放行）。迷你 git 仓，零真库依赖。 */
  ['neg-snapshot-emptied-ledgers.cjs'],
  /* ★ 2026-11-12（批次 3 / 可访问性）：字号 px→rem（视觉逐值不变）+ prefers-reduced-motion
     + 动态状态 aria-live。改前实测：58 处 px 字号、reduced-motion 0 处、aria-live 0 处。 */
  /* ★ 2026-11-12（批次 3 / README 用户视角重构）：守一级标题唯一 / 内部锚点都能落地 /
     用户区在开发者区之前 / 被 run.mjs 引用的章节名还在。零库依赖。 */
  /* ★ 2026-11-12（批次 3 / UX-02 + 包内说明书）：任务单不再指路到包里没有的 `docs\`；
     `怎么试用.txt` 讲清"程序自己不带 AI"并补全日志三级落点（与壳源码对拍）。零库依赖。 */
  /* ★ 2026-11-12（批次 3 / UX-11 孩子模式）：家长向元素一律带 `adm`，隐藏只由 CSS 一处收口
     （防"新增元素忘了加判断"）；开关要能记住（S.mount 恢复）；做题屏那几处家长向信号逐条点名。 */
  /* ★ 2026-11-12（批次 3 / UX-14）：批改回录 30 题原要点 30 次。现在键盘一条龙（↑↓ / 1-2-3 / Ctrl+Enter）
     + 「剩余全判对」（带二次确认）+「清空本次」。守：点选与键盘**共用同一个 pick 入口** / 输入框守卫 /
     当前行可见（CSS） / 批量必过确认。 */
  /* ★ 2026-11-12（批次 4 / 答案遮罩）：长答案（>400 字）折叠 / 模糊风格（点一下才清晰，用 filter
     不替换文字）/ 「重新遮住」退回题面；守：换卡与判分时必须重置两个开关 / 新控件绑定判空。 */
  /* ★ 2026-11-12（批次 4 / 打印硬规则）：①选项按内容宽度自动 4/2/1 列（本次实现，把 optsGrid
     抽出来**真跑**做行为验证）；②括号排到行末——本仓单栏直排**不适用**，明知不适用不照抄；
     ③按题型留白——本仓**已有**且更细（按 answerMode 契约）。 */
  /* ★ 2026-11-13（批次 4 / 教辅版本字段）：`srcBook`/`srcEdition`（答案冲突的根因字段）。
     本用例**用真校验器**跑三连（不含新字段通过 / 含合法字段通过 / 类型错被点名拒绝），
     另守：不在 required / 入库器三条路径（新卡·改卡·**幂等摘要**）都写 / 配方版本与 changelog 一致。 */
  /* ★ 2026-11-13（批次 4 / 相似度判重）：`_配方.mjs` 里那份 bigram Dice 抽成零副作用 `_相似度.mjs`；
     入库器用它提示"库里可能已经有这道题了"（**只提示、不拦、不自动合并**，也不按审计建议去动 errorCount
     —— 那是"复习里重做错了几次"的语义）。本用例真跑相似度函数（含 NFKC 归一化）。 */
  /* ★ 2026-11-13（批次 4 / 来源 ID）：审计建议的"打印件标注来源 ID"本仓四个环节都已在位
     （卷面印号 / 答案册印号 / 题库搜索匹配 id / 卷头信息齐）⇒ 本用例把这条**跨三个文件**的链钉住：
     谁把搜索改成"只搜题干"，界面上看不出来，但纸上的号就回不到原题了。 */
  /* ★ 2026-11-13（批次 4 / 答案册「错在哪一步」）：复习流水的"转折点"（reviews[].note）改前只在
     复习屏悬停可见，**家长手里那份答案册一个字都没有**。本用例**真跑** traceLines()：
     无 note 不产生空块 / 带日期 / **只显示最近 2 次**并写明总次数 / HTML 转义 / 超长截断 /
     打印不许拆页 / **卷面不带**（那是答案册内容，印到卷面等于泄答案）。 */
  /* ★ 2026-11-13（批次 4 / 后接 Elo）：难度与能力的在线估计。守**方向**（答对 ⇒ 能力升、
     题目难度估计降 —— 最容易写反的地方）、数学性质（期望 0.5 / 确定性 / 收敛）、
     人工档位只做先验且算法不碰它、契约仍是三档、阴性自证。 */
  /* ★ 2026-11-13（批次 4 / 错因阶段维）：`causeStage`（审题/转化/求解/书写，与 K/L/S **正交**）。
     动机：真库 K1 一码占 39% ⇒ 一个维度没有分辨率；而"错在哪一步"此前只能写在 causeNote 自由文本里。
     本用例**用真校验器**跑四连（合法通过 / 非法被拒点名 / 空串通过 / 缺字段通过）+ 前端筛选已兑现。 */
  /* ★ 2026-11-13（批次 4 / 家长只读报告）：薄弱点+趋势+待复习清单排成可打印单页；
     走既有通道（`S.printHtml` 已收敛到 shell.js、`H.pdf` 出单文件 PDF，**不依赖打印机**）；
     守 **无外链/无脚本/无 img**（"不上云"的机械判据）+ 空库不崩 + 数字与转义。 */
  /* ★ 2026-11-13（UX-10 独立项）：「谁判的」记进复习流水（`reviews[].by`）。
     动机：孩子模式自评时会诱导"挑好判的判对"；记下来是**数据自证**（自评正确率是否异常偏高）。
     真跑工具端到端（临时库 组卷→批改）：--by 落库 / 重复回录按最后一次修正且不双计 /
     **非法值拒收且不写坏已有记录** / 省略⇒空串。 */
  ['neg-grader-by.cjs'],
  /* ★ 2026-11-13（批次 4 收尾 / 派生物可重算）：库根的 `_原卷待定位-按批次.md` 改前是一次性脚本的
     产物（定位进展一变就悄悄过期，而"派生物可随时重算"是数据区纪律）。现在由
     `_原卷台账.mjs 工单` 生成，走原子写 + 库锁。本用例真跑：三大区块 / 明细条数==自报条数 /
     **幂等（除生成时间外逐字节相同）** / 未定位为 0 时不造空文件 / 阴性自证。
     ⚠ 它要临时库 + 写盘 ⇒ 只能住 unitTests（不进 HERMETIC）。 */
  ['neg-workorder-regen.cjs'],
  /* ★ 2026-11-12：`_快照.mjs` 自 2026-11-08 起**完全不可用** —— 纳管清单里的 glob 允许"当前零匹配"
     （`_收件箱/**\/_来源映射.csv`：收件箱清空后该文件就不在了），而 `git add -A -- <pattern>` 对
     不匹配的 pathspec 会 fatal（exit 128），`git add` 又**没有** `--ignore-unmatch`（实测 2.54.0）。
     代价：数据区连续 4 天没有快照回滚点，期间一次提交只能"定向手工提交"。
     本用例四条判据：零匹配模式不许报错 / --dry 不留暂存 / 未跟踪新真源仍要被纳入 / 换回旧写法必须复现 128。
     零库依赖（自建 %TEMP% 迷你 git 仓 + 只读本仓源码）。 */
  ['neg-snapshot-pathspec.cjs'],
  /* ★ 2026-11-12：`_题干门禁` 的 `allCards()` 原先 `catch { continue; }` ⇒ 索引读不出时
     收集到 0 张卡、`judgeLibrary` 直接 ok:true，体检还会报「✔ 扫描 0 张，阻断 0」——
     一份全绿但什么都没查的报告（兄弟门禁 `_作答门禁` 用的是会抛错的 readJsonStrict）。
     本用例守四条：好库不误伤 / 坏索引判红并点名 / 空真判红 / 空库不误伤，并带阴性自证。
     零库依赖（自建 %TEMP% 合成库 + 工具副本动态 import）。 */
  ['neg-stem-gate-broken-index.cjs'],
  /* ★ 2026-11-07 规范 W6「改盘别改格式」进程序：`writeJsonAtomic` 的缩进过去写死默认 2，
     而台账缩进是**每份文件自己定的**（`_原卷台账.json`/`_录题任务.json` 用 1）⇒ 一次纯路径改写
     把 `_原卷台账.json` 从 410,280 B 重排到 451,899 B（+41.6 KB）。修法：不传 indent/newline 时
     沿用盘上原格式。阴性自证：显式传 indent:2 必须仍然重排（判据不是恒真）+ 旧行为确实会改格式。 */
  ['neg-write-format-preserve.cjs'],
  /* ★ 2026-11-07 规范 §七.1「路径改写判据」进程序：`src\tools\_路径改写.mjs`。
     过去它只活在文档 + 一次性脚本里（实测 src\/tests\ 零命中）⇒ 每次搬迁都得重写一遍。
     三条判据：① 相对前缀（带分隔符，禁"整串相等"——那会改坏 `_索引.json` 的 `grade`）、
     ② 绝对路径只换中段、③ 非路径标识须**声明字段作用域**（`--id` 必配 `--id-field`）。
     载体扫全：JSON 值 + 对象键 + `*.md` 路径 token；死链对拍（现在解析不到 + 改名后能解析 = 本次制造的死链，必须 0）。 */
  ['neg-path-rewrite.cjs'],
  /* D01：题卡元数据回显不走净化器，`lastReviewedAt`/`blindSolveAt` 未转义 ⇒ 索引里放
     `<img src=x onerror=…>` 打开卡片详情即执行。静态（源级判据防新字段漏）+ 动态（真跑前端渲染）
     双判据；阴性自证：摘掉 U.esc 后同一 payload 原样进 HTML。 */
  ['neg-meta-escape.cjs'],
  /* D02+D04：结算屏「再来一场」无确认清空未落库判分（同屏「丢弃不写」却有确认）；
     没有 `原卷截图.jpg` 的合法卡（生成器本来就给 img:null）在 `U.$id('rvImg').onclick` 崩掉整屏，
     且崩在退出/判分按钮绑定之前 ⇒ 整场复习锁死、重进仍崩。两条都带阴性自证。 */
  ['neg-review-leave-and-noidx.cjs'],
  /* ★ 2026-11-23（审计 F-01 · P1）：复习会话**崩溃/关窗不丢判分**。
     修前 M.session 只在内存，刷新/崩溃/关窗丢整场判分。现在判分/撤销/摘组即时落
     localStorage['ctb2.session']；boot 时 M.restoreSession() 接回（卡已撤的剔除并计数、
     孤儿判定一并清）；endSession 全组落库 / discardSession 才删键。
     本用例纯内存 DOM 桩：判分/撤销同步落盘、跨环境恢复、撤卡剔除、清键时机、
     阴性自证（掏掉 sessionSave ⇒ 不落盘）。 */
  ['neg-session-crash-persist.cjs'],
  /* D03：门禁剔除被拒题只改提交列表、不改卷面题源 `sheet.refs` ⇒ 纸面仍印着被拒题、
     题号错位（纸上第 2 题成了台账第 1 题）、清篮还把没入账的题一起摘掉。
     附带守"剔除重试不得对已成功组重复组卷"（external 复核抓到的第二个缺陷）。 */
  ['neg-paper-reject-sync.cjs'],
  /* C01：建卡清单缓存键是裸卡号 ⇒ 跨学生同号卡串号（实测**单份**清单就会错；
     真库两学生同号卡 96 个，只是当前恰好没有清单目录）。判据：老清单无学生归属 + 跨学生重号
     ⇒ 必须返回歧义，不许"后枚举覆盖前者"。 */
  ['neg-orig-ledger-ambiguity.cjs'],
  /* C02：收件箱"转置件"判据只有尺寸+体积 ⇒ 内容无关但恰好互为转置、体积同量级的照片被贴上
     "已处理"标签（从待处理清单消失）。判据改为"必须有内容证据"；阴性自证摘掉证据闸门，
     正向对照用"同一份字节的副本"（防"改成一律不隐藏"）。 */
  ['neg-inbox-transposed-evidence.cjs'],
  /* ★ 2026-11-19（用户报障：干净机器上说"没有红笔"所以一张错题都没录）：
     收件箱「已处理」判据只看 `_原卷台账.json`（卡片 ↔ 原图），而 **0 卡页天生没有卡**
     ⇒ 登记了 `landedZeroAt` 的页永远挂在待处理清单上（实测真库：26 条 0 卡任务里 24 张仍在）。
     判据补一条真源：`_录题\t-*.json` 的 `landedZeroAt` + `image.sha256`。
     12 断言，含**阴性自证**（抹掉 landedZeroAt ⇒ 该页立刻回到待处理）。
     零真库依赖（夹具自建 %TEMP%），干净克隆可跑。 */
  ['neg-inbox-zero-card.cjs'],
  /* 2026-11-05：分流器（`_分流器.mjs`）—— 一坨混科照片的判科/判重/分组。
     已挂进 HERMETIC 白名单（零库依赖，fixture 模式也跑）—— 那里才是它真正会被跑到的位置。 */
  /* ═════════ 2026-11-02 外部审查（Codex 首轮）核对结论的整改护栏 ═════════
     来源：work\audit-codex-20261102\拾光小册-首轮审查报告-核对结论-20261102.md（逐条实测复核过，
     不是照抄指控）+ 整改清单 2026.11.02.01。每条都带"掏掉修复必须复现缺陷"的阴性自证。

     A1 库内文档 CSP：真服务端返回的 CSP 只有 `sandbox` 时，库内 HTML 里的远程
     `img/link/@import/script src` 会**照发请求**（实到达本机计数器 8 条）；加 `default-src 'none'`
     后 0 条。本用例用 headless Edge + 计数器做**真浏览器**判据，并要求"本地图片必须真的加载出来"
     作正对照 —— 只断言"脚本没跑"会漏掉"取"这一半。 */
  ['neg-server-lib-csp.cjs'],
  /* SVG 只准双扩展名一致的同源图片 GET：真浏览器 fig 显示与请求头、恶意 SVG 无执行/外联、
     计数器正控、旧 403 / 绕过上下文门禁阴性，以及预热后完整文件字节守恒。需要 Edge，只进 quick/full。 */
  ['neg-server-svg.cjs'],
  /* ★ 2026-11-03（R8 整改①）：程序页 CSP 后备 —— 响应头（服务端）与 index.html meta（含壳的
     file:// 模式）两份同内容，最小可用集（default-src 'none' + 逐类开口）。本用例做机读对拍
     （头与 meta 逐字相等）+ 行为断言 + 阴性自证（掏回旧值必须红）。 */
  ['neg-server-csp.cjs'],
  /* A5 静态路由白名单：库根通配放行让 `数据\.git\` 整树（含 index/logs/objects）与全部根台账
     无 token 可读（真库实测 /_待确认.json 200/324907B、/.git/index 200/198619B）。现在四道判据：
     dot 段 / `_` 段目录(除 _原图、_收件箱) / `_` 开头文件名(除 _组卷台账.json) / .bak，外加 no-store。
     ★ 2026-11-03（R8 整改③）四道之上再叠类型准入：图片按扩展名准 + 文本只留两个有消费者的
     （错题记录.md / _组卷台账.json）；`题干.html`（零消费方，R8 实测 506 个）从正对照移入负对照。 */
  ['neg-server-static-whitelist.cjs'],
  /* 架1 refreshPendingSection 曾用 execFileSync：慢桩 6s 时 /health 被拖 5815ms（125s 桩实测 119727ms）。
     改异步 + in-flight 复用后，慢桩进行中 /health 必须 < 500ms，且并发请求只 spawn 一个子进程。 */
  ['neg-server-refresh-nonblocking.cjs'],
  /* 架2 静态响应曾 fs.readFile 全量入内存（256MiB 文件 → 工作集 +256.3MB 且不归还、无 Range）。
     现在流式 + 64MiB 上限 413 + 单段 Range 206/416，用例连 RSS 增幅一起断言。 */
  ['neg-server-static-stream.cjs'],
  /* 新发现：`_服务端.mjs:242` 只看 mtime+size，而 `_状态刷新.mjs:70` hash 优先且命中时不写盘
     ⇒ "内容没变但 mtime 变过"（touch / 同字节重存 / 还原复制）时两者永久互相抵消，
     **每次 GET /api/state 都同步 spawn 子进程**（实测 81/74/79ms vs 改内容后 1ms）。判据统一为 hash 优先。 */
  ['neg-server-pending-fresh.cjs'],
  /* A2/A3 壳：openFile 只做目录包含性检查、无类型准入（库内 .bat 实测真被执行）；且 Dispatch/
     OpenWithSystem 吞异常 → 文件不存在、系统程序打不开都回 `{"ok":true}`。现在系统关联只放行
     图片+pdf、其余改走"定位文件"并回 ok:false，三条链路（openFile / 导航 file: / 新窗口 file:）共用一张表。
     用例按大括号配对抽真源码编成最小 C# 程序真跑，复刻体里没有任何 Process.Start/窗口。 */
  ['neg-shell-openfile-policy.cjs'],
  /* A1 桌面侧：库内 html/svg 经系统关联打开时拿不到服务端 CSP（file:// 直接执行脚本）⇒ 一并纳入
     类型准入；另加 WebView2 资源请求白名单（NavGuard.IsAllowedResource），堵住壳内出网面。 */
  ['neg-shell-resource-whitelist.cjs'],
  /* A4 依赖可信性：改前哈希是"下载后自算自记"，715 字节的伪造 nupkg 也能 `✔ 依赖就位`。
     现在 `src\shell\webview2-deps.lock.json` 是受控预期哈希（两次独立官方下载一致），
     解包前校验 nupkg、解包后校验每个 DLL，缺锁文件 fail-closed。 */
  ['neg-deps-lock.cjs'],
  /* ★ 2026-11-02（用户当天两条质问，都是真缺陷）：
     ① `_原卷台账.mjs` 的"只读"承诺不成立——`sizesOf()` 失败分支（量尺寸脚本缺失 ⇒ catch ⇒ break）
        后没有 return，控制流穿透到 `writeJsonAtomic(_probe\_图尺寸.json)`，即**只读报告往真库写文件**，
        于是收尾的真库零写入断言判红 ⇒ `quick` 在干净 HEAD 上恒 red；
     ② 长宽比体检**假绿**：它要的 `<库根>\_工具\图尺寸.ps1` 仓库与运行区都不存在 ⇒ 永远零输入，
        却每次都打印"长宽比体检：全部通过"。现已改为纯 Node 读文件头（`_图尺寸.mjs`）+ 零输入打印 SKIP。
     本用例用合成库守这两条，并含"库根多出 `_probe\` 必须被抓到"的阴性自证。 */
  ['neg-ledger-nowrite.cjs'],
  /* ★ 2026-11-02：`neg-orig-store.cjs` 此前是**游离文件**（写了但没挂进任何档 ⇒ 能绿但没人跑，
     同 L-175「可选工具 ≠ 机械化」）。本轮登记进 quick。 */
  ['neg-orig-store.cjs'],
  /* ★ 2026-12-03（原图落库闸）：**原图必须先有两个家，才许建卡** ——
     真实事故（2026-10-12 → 12-02，两个月）：建卡只把**裁好的单题图**写进卡目录，整页原件留在
     工作目录；次日工作目录被删进回收站 ⇒ 整页母本**从未进过任何库** ⇒ 10 张卡被判「素材灭失」
     并豁免门禁，一路绿灯到 12-02 才捞回来。
     本用例守三件事：① `_原图落库闸.mjs` 判据有牙齿（缺工作家/缺保全家都红，变异改永假也红）；
     ② **行为级**：原图不在库内 ⇒ 入库真 exit≠0 且**零写盘**（不建卡）；
     ③ 原图在收件箱时，入库当场把它落进工作家 + 保全家（两个家齐了才建卡），产物过数据区门禁。 */
  ['neg-orig-ingest-gate.cjs'],
  /* ★ 2026-12-03（原卷重裁）：台账的 (page, box) 改了 ⇒ 证据图 `原卷截图.jpg` 必须跟着重裁，
     否则"框对了"只是台账上的对、灯箱里点开仍是错的框。三条纪律：
     ① 重裁后图**真的变了** + sidecar 与台账一致（溯源链只认 `_裁图记录.json`）；
     ② 框错（裁出几乎全白）⇒ **拒绝写盘并还原旧图**（空白检测闸，与入库器同判据）；
     ③ **不留垃圾**：卡目录里不得出现 `*.bak-*`（2026-12-03 实测：一次重裁 171 张留 255 个 .bak- ⇒ G7 判红）。
     夹具图**运行时用 .NET 画**（本仓 .gitignore 明令影像不进 fixtures ⇒ 新克隆不缺素材）。 */
  ['neg-recrop.cjs'],
  /* ★ 2026-12-04（撤销错指）：`回填 --retract-page` —— 撤销一个**指错了的整页指向**。
     为什么要它：错指比缺更坏 —— 缺整页会进「未定位」被门禁报红；指错则**门禁全绿**、
     灯箱里点开是**别的题**。而原有入口只支持"指对"（`--page` 改指向、`--lost` 拒绝"已有 page"）。
     三条纪律：
     ① 撤销是**降低信息量** ⇒ 必须给 `--retract-note` 依据，且**机械复核**（形状/墨量对不上才准撤）；
     ② 形状对得上 ⇒ **不许**撤销（不许把对的框拆了）；
     ③ `--dry` **不许写盘**（`回填` 以前无视 `--dry`，真写了盘 —— 本轮实测踩到）。 */
  ['neg-retract-page.cjs'],
  /* ★ 2026-11-03（偏差核对 P3-#6）：补施工方案 §6「批次 0」交付物 9 那条**当时没做**的欠账 ——
     `_原图.mjs 核对 --from <备份根>`（只读三方逐字节对账）+ 隔离恢复演练。
     演练：四情形（同图两次 / 同名异图 / 带 EXIF 方向 / 跨页题）→ 入库 → 拷一份**库外** `_原图\` 副本
     → **换全新库目录恢复** → `核对 --from` 校验；含 5 条阴性对照（长度不变的 1 字节损坏、备份侧损坏、
     库内/备份各删一个、只改台账 bytes、备份多出一个台账不认的对象），每条都真红且还原后回绿。
     与既有 `restore-drill.cjs` 的分工：那份管 **JSON 真源**走 git 的恢复，这份管**原图字节**走独立备份的恢复。 */
  ['neg-orig-restore-drill.cjs'],
  /* ★ 2026-11-02（批次 1「任务绑定」）：把 A 的结果贴进 B 必须被拒——错配是最危险的静默错误。
     三层：① 格式交给 `_配方.mjs 校验`（唯一实现，界面与 CLI 共用）② 信封 taskId / 原图 sha /
     卡内 sourceImageSha256 三重匹配 ③ 人工确认只能由 `确认` 子命令写。含 11 条反例。 */
  ['neg-task-binding.cjs'],
  /* ★ 2026-11-03（批次 1 收尾「页面接线」）：页面 → 壳 → 工具整条链的源码级+CLI 级钉。
     壳两个新 op（taskCheck/taskConfirm）、taskId 形状门禁、写读分界（确认进写闸）；
     前端四条纪律（勾图才发 --task / stderr 解析任务号 / 三层 vs 仅格式 / 确认由人点）；
     --data 真跑（壳传库根的通路）+ A/B 错配 CLI 侧证据。
     端到端（真 exe + CDP 驱动页面）在 neg-v2-ingest-task-e2e.cjs —— 两层各管一段。 */
  ['neg-task-page-wiring.cjs'],
  /* ★ 2026-11-04：录题「建卡入库」整条链 —— 从校验通过的 JSON 到库里真的一张卡。
     为什么必须有它（**实测出来的缺陷**）：录题页走完「生成任务单 → 校验 → 人工确认」就**结束**了，
     页面写着「本页不落库」——因为仓内**没有任何东西能把 JSON 变成卡**。实测 2026-11-04 19:36 那次录题：
     任务记录 `cards` 是**空数组**、全库**零张新卡**，用户点完「确认本任务」什么也没发生，
     而且界面**没有任何提示说"没落库"**。历史上所有入库都是**仓外一次性脚本**做的
     （`work\kk-math-20261101\land.mjs`），那脚本连三道门禁都只是**打印命令让人手跑**。
     本用例六段：A 壳侧（op/形状门禁/写闸在 finally 放/固定映射/真实退出码）
     B 前端（host 通道 + `onLand` **真被驱动**，断言实际送出的参数）
     C 引擎（真跑入库 ⇒ 卡目录四件套 + 索引条目 + 任务记录回写 + **幂等**不造重复卡）
     D 三层前置（没确认 / 信封 taskId 不符 / 卡片 sha 不符 / 学生不存在 / 契约缺项 / bbox 越界
       ⇒ **零写盘**）E 门禁当场跑（作答契约/配图/原卷溯源/盲解清稿）
     F **变异自证**（摘掉任一前置检查 ⇒ 变异体确实放行 ⇒ 判据有牙齿）。
     51 断言。 */
  ['neg-ingest-land.cjs'],
  /* ★ 2026-11-23（审计 D-01/D-02 · P0）：**取锁后重读索引**。
     入库（⑥）与改卡（②）都曾在锁外把索引读进内存、锁内整份写回 ⇒
     读与取锁之间别的工具（批改/门禁/另一批入库）写进同一份索引的内容被覆盖；
     两批并发入库还撞同一个卡号。本用例用 `CTB_TEST_PRELOCK_HOOK` 测试缝在
     "锁外读完、即将取锁"那一刻模拟并发写：
     A 入库 ⇒ 新卡顺延（M1000）、并发卡保留；B 改卡 ⇒ 批改回写（reviewCount=3）不被覆盖；
     A6/B5 变异自证（摘掉锁内重读 ⇒ M0999 丢/撞号 M0001、reviewCount 回 0）。
     零真库依赖（夹具自建 %TEMP%），干净克隆可跑。 */
  ['neg-ingest-lock-reread.cjs'],
  /* ★ 2026-11-23（审计 R-03 · P1）：**新卡入库即排首次复习（次日）**。
     修前 nextDue='' ⇒ 卡永不进到期池，只有组过卷才可能被复习 —— 运行区实测 75% 卡从未复习。
     现在 nextDue=明天、reviewStatus 仍「未复习」（不伪造复习记录）；
     --dry 零写盘；变异自证（nextDue 改回 '' ⇒ 主判据红）。 */
  ['neg-ingest-first-review.cjs'],
  /* ★ 2026-11-16：**全新库第一张卡**（别人拿这个程序来用，到底能不能录进第一道错题）。
     真机复现的两个缺陷：① 新学生 `subjects: {}` 而全仓没有代码创建学科节 ⇒ 第一张卡 exit 2 零写盘；
     ② 盲解清稿写出 `-第1路-重盲解-<摘要>`，与 N13 对不上 ⇒ 入库当场制造库级违规。
     守 A 建学生 / B 第一张卡真入库 / C 产物过数据区门禁 / D 第 2 路组合后缀 / E 阴性自证（变异体必须复现 exit 2）。
     零真库依赖（夹具自建 %TEMP%），干净克隆可跑。 */
  ['neg-fresh-library-ingest.cjs'],
  /* ★ 2026-11-02（批次 0 尾项「过程件卫生」）：① `_作答门禁` 的作答工单默认落 `procPath()`（不再写库根）
     ② 测试夹具临时目录集中登记 + 进程退出统一删 + 启动清扫 ③ `neg-v2-pagesmoke` 的 profile 清理挪进 finally。
     为什么值得单挂一档：实测曾一次压出 10.2 GB 残留（%TEMP% 8.3 GB / 仓库 `_probe` 1.29 GB）。 */
  ['neg-proc-hygiene.cjs'],
  /* ════════ ★ 2026-11-03 批次 2「经验包试点（可插拔）」五条新用例 ════════
     为什么必须挂进门禁：经验包是**用户自己往目录里放东西**的一条新入口，坏包、越界、停用、
     同版异内容这些形态全靠这几条判据守着；而"能绿但没人跑"是本仓记过账的缺陷形态（L-175）。 */
  /* ① 经验包引擎（`_经验包.mjs` 只读）：形状门禁 / 四道包含性判据（含 realpath 重解析点逃逸）/
     限值 / 重复卡 ID / 未知 formatVersion / 缺文件 / `.停用` / 同版异内容 / 坏包只影响自身。
     80 断言，含"掏掉实现必须变红"的变异自证（W1 实跑过 3 组）。 */
  ['neg-pack-contract.cjs'],
  /* ② 选卡接进任务单（`_配方.mjs --card/--card-conflict`）：卡正文进提示词、卡摘要进 contractDigest、
     冲突三策略、坏包各自 exit 2。兼容红线用**真引擎对拍**（基线取自不可变提交 83dbe5c，
     只归一化 tools 目录与随机 taskId 两处）证明"不选卡时逐字节不变"。64 断言。 */
  ['neg-card-select.cjs'],
  /* ③ 区域契约 + 统一坐标系：`regions[]` 六类违规判红 / 重建保留 / 像素 box 读取时归一化
     （boxNorm×imgW 与原像素一致）/ `/api/state` 只附加不改旧行为 / `_区域坐标.mjs` 无导入期副作用。 */
  ['neg-region-contract.cjs'],
  /* ④ 前端接线（选卡区 / 经验包页 / 侧栏入口 / 灯箱两条坐标路等价 + pending 透传）。
     纯源码级 + 真跑 `_经验包.mjs 清单`，不需要 exe。 */
  ['neg-pack-ui-wiring.cjs'],
  /* ⑤ **已编译壳**的选卡透传：反射加载 exe 调 `Recipe()`，用替身工具把真实收到的 argv 打回来
     ——判据是 argv 逐字相等（"源码改了但 exe 旧"是本仓常态事故）。缺 exe 时打印 RESULT=SKIP。 */
  ['neg-shell-card-passthrough.mjs'],
  /* 未做（如实记）：这五条**没有**先进 HERMETIC 白名单 —— 规矩是"要进必须先干净克隆实测"，
     本轮没做那一步（同 2026-10-30 那次的口径）。它们全部只依赖本仓源码 + %TEMP% 夹具，够格进的
     概率很高，但"没实测就不写进白名单"。 */
  /* ════════ ★ 2026-11-03 批次 3「贡献试点」三条新用例 ════════ */
  /* ⑥ 经验草稿导出：**字段白名单从零组装**（源里塞满额外字段/私有标记，一个都不许进草稿）、
     六类私有标记各自的阴性对照、判红时不写盘（fail-closed）、local/cloud 两形态差异
     （cloud 版零哈希是字面事实）、以及**跨模块对拍**（公开仓 Issue 表单七个必填 id ↔ 白名单字段）。
     103 断言；9 组变异自证（含"豁免被改窄"这一族）全部被抓、还原后 sha256 一致。 */
  ['neg-experience-draft.cjs'],
  /* ⑦ 家长纠正「记录原因」入口：`纠因` append-only 写 `corrections[]`（同 why 幂等且不写盘）、
     缺条目/空 why/非法 scope ⇒ exit 2、既有 28 步子命令**逐字节对拍**（真旧实现取自不可变提交）、
     以及 `_待确认.mjs` 与 `src\app\js\model.js` **两份 KINDS 逐字一致**（阴性对照：只改一份必红）。
     100 断言。 */
  ['neg-reason-entry.cjs'],
  /* ⑧ 公开仓贡献通道：Issue 表单七字段与草稿白名单**同口径**、PR 模板可选段且既有标题未丢、
     labels 四档结论与 CONTRIBUTING 正文**互相锁定**（只写一边必红）、四档结论的**前提**也被断言
     （谁删标签或抬上限 ⇒ 当场红）。自写最小 YAML 解析、零依赖、fail-closed。63 断言。 */
  ['neg-contrib-templates.cjs'],
  /* ════════ ★ 2026-11-03 批次 4「审核与正式入库」两条新用例 ════════ */
  /* ⑨ 候选修订与**正式写入入口**：`候选/修订/采用/作废候选` 四子命令、`candidates[]`/`revisions[]`
     只增不改、`_修订\<kind>\<目标>\<candId>.md` 落点、锁+事务+整体回滚、串行幂等；
     既有子命令与真旧实现（不可变提交）**逐字节对拍**。224 断言（含 6 个真跑变异体）。 */
  ['neg-revision-chain.cjs'],
  /* ⑩ **恢复演练后半段**：自建 4 种形状（同图两次/同名异图/带 EXIF 方向/跨页题）→ 真跑入库 → 备份 →
     删掉库内 `_原图\` → `恢复 --from` → 逐对象 sha256 零差异 → **用旧题引用复原"整页+红框+人工判断"**
     （跨页指向另一张页、EXIF 显示宽高交换）；含"内容不同不许覆盖""复核不过不留半截""缺页/越界各给具体原因"
     "派生件不改写原件"等阴性对照。25 断言。 */
  ['neg-orig-restore-writeback.cjs'],
  /* ⑪ 界面接线：`生成状态.mjs` 必须把 `_原卷台账.json` 的 `regions[]` 递给界面（真跑；没有 it 画不出角色分层），
     `shell.js` 的坐标换算唯一实现 + `pending.js` 不许有第二份（反重复判据）、并排/候选/写入按钮接线齐；
     含 **`--data` 必须压过继承的 CTB_DATA** 这条回归锁（本轮修掉"_原图寻址 导入期解析库根 ⇒ --data 静默失效"）。 */
  ['neg-v2-review-sidebyside.cjs'],
  /* ⑫ **并发对抗钻孔**（Lead 亲自做的那条，已固化成常驻）：4 进程同时登记同一候选 ⇒ 同一 candId、只 1 条；
     6 进程同时采用 ⇒ 恰好 1 个真写入 + 5 个幂等、修订对象 1 份、`revisions[]` 1 条；双击重试字节不变；
     落点被 ENOTDIR 占住 ⇒ 整体回滚（台账逐字节一致）+ 排除障碍后重试成功。 */
  ['neg-revision-concurrency.cjs'],
  /* ⑬ 批次 5「扩展」：`pack.json` 的 `extensions[]`（学科/接口扩展声明）机检 ——
     §6 原文「每条扩展必须有：适用条件、能发现误伤的反例、维护者」+ §9.1「逐条扩展各自附反例」。
     判据：不声明 ⇒ 老包一字不改照过（向后兼容）；声明了四项缺一/空值/占位词 ⇒ 红；
     **反例必须可跑**（指到真实案例 + 该案例 controls[] 里真有那条对照）⇒ 反例失去支撑时当场红。
     正向用真扩展包（化学 family-b/periodic-symbols）跑；装机路径（装/停）在临时包根抽查。 */
  ['neg-pack-extensions.cjs'],
  /* ════════ ★ 2026-11-04 真机体检后补的两条（都是"以第三者身份打开程序"才发现的） ════════ */
  /* ⑭ **真实浏览器 DOM** 级判据：批次 4 的 `neg-v2-review-sidebyside.cjs` 只证了"卡上有 origRegions"
     与"源码里有 S.roleClass 字样"，**没证**待办那条路真能拿到区域 —— 真机一看：待办只有旧红框，
     界面静默退化成"红框对准（无角色记录）"。这条真起服务端 + 真开无头浏览器（Edge/Chrome），
     数区域框（必须 2 个、角色 r-err/r-cond）、数角色标签、看来源标注；阴性对照=卡上无区域时
     必须老实退化成 1 个 r-other。没装浏览器则 RESULT=SKIP。 */
  ['neg-v2-review-pair-dom.cjs'],
  /* ⑮ 服务端模式**冷库首开**：库里还没有 `_状态.json` 时 `GET /api/state` 曾 500（页面白屏），
     而启动横幅本来就承诺 "will rebuild on first /api/state"。判据：冷库 ⇒ 200 + 真状态包 + 自建成功；
     阴性对照=重建也失败时仍 200，但必须挂 `degraded=state-missing-rebuild-failed` 并给原因。 */
  ['neg-server-cold-library.cjs'],
  /* ⑯（T-19，2026-11-14 方案批次 1-4）：`_体检.mjs` 与 `_web-launcher.mjs` 此前在 tests 里
     **零引用零断言**——两个"平时没人跑"的工具坏了不会有任何门禁红。本用例钉住两者的
     源码级契约（体检硬/进度双清单 + --json 信封形状 + 启动器端口读序/双向边界文案/
     失败响亮/有界探活），全部 %TEMP% 夹具，不起壳不占端口不写真库。
     已按仓规在干净克隆口径自检（夹具自建、零真库依赖）。 */
  ['neg-healthcheck-weblauncher.cjs'],
  /* ⑰（2-1 阴性自证，2026-11-14 方案批次 2）：保全库 mtime 单向不变式三臂对照——
     对齐放行 / 登记后碰新必红并点名 / 先有文件后登记（迁移历史）放行。
     守的是"不变式的方向不许被改反"：双向判据会在真库上误报 1116/1141（10-31 统一登记的
     合法历史），单向漏掉"早于"臂则不变式变成恒绿橡皮章。%TEMP% 夹具，零真库依赖。 */
  ['neg-original-mtime-invariant.cjs'],
  /* ⑱（4-1 revlog，2026-11-14 方案批次 4）：追加式复习日志（Anki revlog 本地化）行为链——
     真跑 组卷→批改→撤批（临时库）：14 字段行契约 / rating 映射 / 间隔阶梯 / 只增不改 /
     撤批落 undo 不删正向行 / 净判分对账 / 双进程并发 append 零交错零丢失 / 崩溃半行不冒充好数据。 */
  ['neg-revlog-appendonly.cjs'],
  /* ★ 2026-11-23（审计 D-07 · P1）：批改**失败回滚**后 revlog 不得留下"没发生的批改"。
     修前判分循环当场 append，事务回滚不覆盖 append ⇒ 失败也留行（假账，对账对不平）。
     现在 revlog 攒行、commitTx 之后统一落盘。本用例：真跑批改半途失败（第二题非法结果）
     ⇒ 台账/索引回滚 + revlog 零新增；变异自证（revlogAppend 退回当场落盘 ⇒ 必留脏行）。 */
  ['neg-revlog-no-ghost-rows.cjs'],
];
/* ★ 2026-11-13（P0-C③，方案批次0-4）：单元级用例 **fail-soft**——逐用例跑完、末尾汇总点名。
   改前这里一条红就 process.exit：R1 实测白名单只跑到 10/40，被遮的 5 条（fixtures-smoke /
   answer-source-convergence / data-area-rules / image-backup-coverage / shell-writegate）
   复测全部 PASS —— fail-fast 付出的是**可见性**代价（一条新红就遮住后面 ~30 条），不是止损。
   上面那几道数据侧工具门禁保持 fail-fast：它们不过时界面**真的印坏东西**，且是界面回归的前置；
   单元级用例各自自带 %TEMP% 夹具、互不依赖，跑完再汇总没有副作用。 */
const unitFailures = [];
for (const [name, args = []] of unitTests) {
  {
    if (name === 'smoke-shell.mjs' || name === 'neg-v2-ingest-task-e2e.cjs') {
      const between = shell.claimExclusiveShell();
      if (between.blocked) throw new Error(name + ' 前无法安全关闭上一壳：' + between.note);
      shell.assertShellFree();
    }
    const rc = run(name, args);
    worst = Math.max(worst, rc);
    if (rc !== 0) unitFailures.push(name);
  }
}
if (unitFailures.length) {
  console.log('\n══ ✖ 单元级汇总：' + unitFailures.length + ' / ' + unitTests.length + ' 个用例未过（全部用例已跑完）══');
  for (const n of unitFailures) console.log('   ✖ ' + n);
  console.log('   （上面每条红都要修；下面的界面回归仍会跑完，最终退出码以 worst 为准）');
}
if (mode === 'full') {
  /* 会临时写真源（测毕撤批/还原）的对照，放在 full 里跑 */
  for (const name of ['neg-interval-and-axis.cjs', 'interleave-check.cjs', 'neg-paper-order-blank.cjs']) {
    {
      const rc = run(name);
      worst = Math.max(worst, rc);
      if (rc !== 0) { console.log('✖ 对照未过（' + name + '）'); process.exit(worst); }
    }
  }
  /* ★ 2026-10-12 把 neg-datahealth 从"游离"升为门禁项。
     它此前一直游离 ⇒ "能绿却常被跳过"（同 L-175），而它守的正是 BUG-03 那个真缺陷：
     **数据源读不到时会不会静默变成"一切正常"**。
     实测只跑 5 秒（它自己带备份+还原，实测前后真源 sha 不变），完全够格进链。
     挂链前先修了它自己的判据缺陷（红条容器是常驻空容器，原判据恒红 ⇒ 它一直 FAIL）。 */
  {
    const rc = run('neg-datahealth.cjs');
    worst = Math.max(worst, rc);
    if (rc !== 0) { console.log('✖ 数据源降级红条对照未过（降级又被静默了？）'); process.exit(worst); }
  }
  /* ★ 2026-10-12 把 neg-figure-fingerprint 也升为门禁项（只跑 0.6 秒）。
     它守 BUG-08：「只改图形、不改文字」是否会让盲解结论失效。
     挂链前修了它两处问题：① 它一律按 v2 指纹判读，而存量 201/202 张卡还是 v1 指纹
     ⇒ 必然报红（把"存量现状"误报成"机制坏了"）；现按卡的真实指纹版本分别判读，
     v1 卡显式 SKIP 并打印存量缺口。② 补 skipped 计数，符合"跳过必须可见"的门禁纪律。 */
  {
    const rc = run('neg-figure-fingerprint.cjs');
    worst = Math.max(worst, rc);
    if (rc !== 0) { console.log('✖ 图形指纹对照未过（有 v2 卡改了图形却没失效？）'); process.exit(worst); }
  }
  /* ★ 2026-11-02 R11：把游离的发布链路演练挂进门禁。
     改前 `selftest-pipeline.ps1` 在 run.mjs 里**只有 fixture 的 SKIP 展示行、0 个调用点**
     ——任何模式都不跑它（"能绿但没人跑"，L-175 同族）。
     实测（2026-11-02，隔离整树副本 + %TEMP% 沙箱）：14/14 断言、exit 0、12.75 s；
     真运行区 app\ 与 数据\ 前后指纹一致（PROD-UNCHANGED=YES），真源 docs\回退演练记录.md 未被写。
     ⚠ 两条前置：① release\ 与 归档\ 里至少**两个**版本的包（脚本 :36 直接 throw）；
              ② 脚本成功时会往 docs\回退演练记录.md **追加一行**（设计如此）⇒ 这里先备份、跑完还原，
                 否则每跑一次 full 工作树就脏一行，会把真正的未提交改动淹掉。
     包不够时**显式跳过**（不是静默通过）。 */
  {
    const zipNames = [path.join(ROOT, 'release'), path.join(ROOT, '归档')]
      .filter(d => fs.existsSync(d))
      .flatMap(d => fs.readdirSync(d).filter(n => /^GlimmerNote-.+\.zip$/i.test(n)));
    if (zipNames.length < 2) {
      console.log('\n○ 发布链路自检（selftest-pipeline.ps1）跳过：release\\ 与 归档\\ 里只有 ' + zipNames.length +
        ' 个包，它需要至少两个版本（先跑两次 build-release.ps1 打两个包）。这是**可见跳过**，不是通过。');
    } else {
      const rec = path.join(ROOT, 'docs', '回退演练记录.md');
      const recBak = fs.existsSync(rec) ? fs.readFileSync(rec) : null;
      const sp = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
        path.join(ROOT, 'scripts', 'selftest-pipeline.ps1')], { cwd: ROOT, stdio: 'inherit' });
      if (recBak) fs.writeFileSync(rec, recBak); else if (fs.existsSync(rec)) fs.unlinkSync(rec);
      /* ★ 判**这道**自检自己的码（不是累计的 worst）——否则前面任何一条红过，
         这条自检即使通过也会被印成"未过"，把人引去修错的东西。 */
      const rcPipe = sp.status == null ? 1 : sp.status;
      worst = Math.max(worst, rcPipe);
      if (rcPipe !== 0) { console.log('✖ 发布链路自检未过（升级/回滚动了数据，或耗时超上限）'); process.exit(worst); }
    }
  }
}
// 单元测试结束后才补齐桌面用的记录、裁图和整页；缺文件形状对照仍使用原夹具。
if (path.dirname(E.LIB) === path.resolve(os.tmpdir()) && path.basename(E.LIB).startsWith('gn-synthlib-')) {
  const desktop = require('./_合成库.cjs').prepareDesktopLibrary(E.LIB);
  console.log('\n桌面合成前置：' + JSON.stringify(desktop));
}
/* 只连接本轮合成库的桌面壳。启动失败、进程被替换或端口归属不明立即终止。 */
function runDesktop(name) {
  shell.assertOwnedDevPort(E.LIB);
  return run(name);
}
try {
  const beforeDesktop = shell.claimExclusiveShell();
  if (beforeDesktop.blocked) throw new Error('桌面回归前无法安全认领旧壳：' + beforeDesktop.note);
  shell.assertShellFree();
  if (runRaw('launch-dev.cjs') !== 0) throw new Error('开发壳启动失败');
  shell.assertOwnedDevPort(E.LIB);
  worst = Math.max(worst, runDesktop('e2e-ui.mjs'));
/* ★ 2026-11-29（用户报障「是需要我作为用户来裁决吗？可是我连选择或者填入意见的地方都没有啊」）：
   界面上**红字异议（派生条目）必须有裁决入口** —— 两个方向按钮 + 依据输入框。
   ⚠ 放在**壳起来之后**这一段（同 e2e-ui）：它要 CDP 连真壳。
   ⚠ 用例**只读**：不点写盘按钮（裁决会写用户库），只断言控件存在与属性正确。 */
worst = Math.max(worst, runDesktop('e2e-pending-conflict-ruling.mjs'));
/* ★ 2026-11-27（用户报障「点击『关闭』时，反应特别慢」）：
   实测根因不是"关闭慢"，而是**那一下点击根本没送到页面** ——
   壳的浏览器式打印预览（edge://print）是盖在主窗口内容区里的**整屏原生层**
   （OS 截图证实；可见窗口枚举只有主窗 ⇒ 不是独立窗口），它开着时页面收不到任何鼠标事件。
   ⇒ 用户点「关闭」时抽屉纹丝不动。本用例守：
     ① 打印遮罩**不再拦点击**（背景 pointer-events:none）⇒ 不变成"点了没反应"的第二道墙；
     ② 页面侧「输入回来了吗」探针（一次性捕获 click）⇒ 收到即撤遮罩；
     ③ focus 兜底仍在且延迟已缩；
     ④ **阴性自证**：把 pointer-events 改回 auto ⇒ ① 必须变红。
   ⚠ 放在**壳起来之后**这一段（而不是用例清单里）：清单跑的时候壳还没起
     ⇒ 用例自己起壳会 taskkill 掉跑门禁的那个 ⇒ 收尾的 e2e-ui 假红。 */
worst = Math.max(worst, runDesktop('neg-print-preview-close-latency.cjs'));
if (mode === 'full') {
  /* ⚠ 2026-10-11 新增：**页面内 CTA 按钮**的路由回归。
     起因（用户实测）：「今日总览」点「🔁 进入复习流」→「视图渲染出错 Cannot read properties of undefined (reading '1')」——
     该按钮走 `S.route('review',{queue:'pick'})` 而 pools 无 pick 键。而此前验收**只点侧栏**，完全没覆盖页面内按钮
     ⇒ 用户一用就崩。本项逐个点击六个视图里的所有 `[data-a]|[data-go]|[data-anchor]|[data-pend]` 按钮并断言不报错。
     同时它已抓出第二个真 bug：`shell.js` 里 `U.$id('sideFoot').innerHTML=` 未判空，抛在 render 尾部会连带
     renderHealth/statusbar/顶栏副标题全不执行。 */
  worst = Math.max(worst, runDesktop('verify-v2-route-cta.cjs'));
  worst = Math.max(worst, runDesktop('verify-shell-visual.cjs'));
  /* ⚠ 2026-10-11 新增：**交互元素穷举扫描**（508 个元素 / 468 次点击 / 22 个范围）。
     起因：route-cta 只覆盖 4 类路由按钮（17 个），而用户会点的其它按钮（筛选 chip、排序、抽屉、灯箱、
     命令面板、主题、学生分段、组卷生成/打印…）从未被点过 —— "没被点过的按钮"就是"没被走过的崩溃路径"
     （上一个真 bug 正是这么漏掉的）。它已抓到 2 处真缺陷：`paper.js` 台账异步写 DOM 的竞态（unhandled
     rejection，界面看着正常、S.render 的 try/catch 接不住）、`chart.js` 单学科标签被压成 width=0
     （不抛错不 console，只能量几何）。本脚本自打桩写通道、跑前跑后校验真源 SHA 不变、localStorage 前后隔离。 */
  worst = Math.max(worst, runDesktop('verify-v2-interactive-sweep.cjs'));
  /* ★ 2026-10-31 E01：写路径闭环用例的**库准入**在这里先声明一次。
     为什么还要在这一层再说一遍（用例自己也会判）：
       ① 让"这次 full 到底有没有验写路径"在**汇总输出**里就看得见 —— 不能只在某个子进程的
          输出中间有一行 SKIP，那样等于静默（本仓的老坑：SKIP 不可见 = 假绿）；
       ② 用例自身的准入闸仍有独立判据（它才是最靠近写盘点的那道），两层不冲突。
     默认合成夹具会现场物化影像并完整跑写路径；也可显式指定自建临时合成库。 */
  const wpGate = E.guardWriteTest('e2e-writepath.cjs');
  if (wpGate.skip) {
    console.log('\n[SKIP] e2e-writepath.cjs —— ' + wpGate.reason);
    console.log('       本轮 full **没有**验证写路径闭环（这不是通过，是没跑）。');
  }
  worst = Math.max(worst, runDesktop('e2e-writepath.cjs'));
  /* ★ 2026-11-29：**红字异议的裁决入口**在真实界面上的实机验证。
     为什么单独一个用例（而不是并进 e2e-ui）：真库当前 0 条未裁决红字异议
     （2026-11-29 清理了 10 条假阳性）⇒ e2e-ui 那侧只能 SKIP。
     本用例在**副本库**上造一条**真冲突**卡（红字给出与采用答案不同的主张）
     ⇒ 它被异议桥自动推进成派生待办 ⇒ 再起一个带调试口的壳，断言界面上确有裁决控件。
     ⚠ 它**自己起壳**（用副本库当库根）⇒ 只能放在收尾重启**之前**；
       且只写副本库，真库零写入断言不受影响。 */
  worst = Math.max(worst, runDesktop('verify-pending-conflict-ruling-live.cjs'));
}
} finally {
  const cleanup = shell.claimExclusiveShell();
  console.log('本轮桌面壳清理：' + cleanup.note);
  if (cleanup.blocked) {
    console.error('✖ 桌面壳未能安全关闭，本轮拒绝报绿');
    worst = Math.max(worst, 1);
  }
}
/* 真库零写入断言结账：放在最终汇总**之前**，好让违反并进退出码（早退路径由 exit 钩子兜底） */
worst = Math.max(worst, checkLibZeroWrite() ? 1 : 0);
console.log('\n──────────────────────────────');
console.log(worst === 0 ? `✔ 门禁全绿（${mode}，用时 ${((Date.now() - t0) / 1000).toFixed(0)}s）` : `✖ 门禁未过（exit ${worst}）`);
process.exitCode = worst === 0 ? 0 : 1;
