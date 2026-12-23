/* 拾光小册 · 测试环境（唯一入口）
 *
 * 为什么要有这个文件：
 *   程序与数据分家之后（AppRoot / DataRoot），测试里那个 `const ROOT = resolve(__dirname,'..')`
 *   只对一半用途还成立 —— 它既是"仓库根"（找 src\、tests\、VERSION.json），
 *   又曾被当成"库根"（找 九年级\_索引.json、_待确认.json）。
 *   现在拆开：
 *     REPO = 仓库根（程序侧，只读）
 *     TOOLS = REPO\src\tools（业务 .mjs 都在这儿）
 *     LIB  = 测试库根（默认仓库合成夹具的临时物化产物）
 *
 * LIB 优先级：
 *   ① 环境变量 CTB_TEST_LIB（显式指定）
 *   ② 仓库自带合成库 fixtures\库-形状 / 库-最小。
 *   GLIMMERNOTE_PROD 只供部署一致性核对，不参与默认选库；测试不得自动探测用户库。
 *   物化后同步 CTB_TEST_LIB，子进程复用同一库，不再重新物化出另一份。
 *   都没有就响亮失败——**绝不**静默指向一个空目录然后让测试"全绿"。
 *   选中的是哪一个记在 LIB_SOURCE，并由门禁入口 tests\run.mjs 打印出来（落到合成库必须可见）。
 *
 * ⚠ 铁律：真库只读。任何会写盘的测试必须先 assertWritableLib()，
 *   它会在显式指定冻结区时**直接抛错**；自动回归一律使用合成数据。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');

const REPO = path.resolve(__dirname, '..');
const TOOLS = path.join(REPO, 'src', 'tools');

function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch { return false; } }

function resolveLib() {
  const env = process.env.CTB_TEST_LIB;
  if (env && String(env).trim()) {
    const p = path.resolve(String(env).trim());
    if (!isDir(p)) throw new Error('[测试环境] CTB_TEST_LIB 指向的目录不存在：' + p);
    /* ★ 2026-10-25：显式指向 fixtures 合成库时也要物化（与候选分支同一条规则）——
       否则"显式指定"反而绕开影像生成，门禁在合成库上永远缺图（实测踩过）。 */
    const rel = path.relative(path.join(REPO, 'fixtures'), p);
    if (rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel))) {
      const { materialize } = require('./_合成库.cjs');
      LIB_SOURCE = 'CTB_TEST_LIB → fixtures';
      LIB_MATERIALIZED_HERE = true;
      const m = materialize();
      process.env.CTB_TEST_LIB = m;
      return m;
    }
    LIB_SOURCE = 'CTB_TEST_LIB';
    return p;
  }
  /* 默认只选仓库合成数据，机器上是否有运行区不影响回归输入。 */
  const cands = [
    path.join(REPO, 'fixtures', '库-形状'),                 // ★ 仓库自带合成形状库（新克隆默认；影像运行时物化）
    path.join(REPO, 'fixtures', '库-最小'),                 // 合成最小库（形状库缺失时的兜底）
  ];
  const sources = [
    'fixtures 合成库（库-形状）',
    'fixtures 合成库（库-最小）',
  ];
  for (let ci = 0; ci < cands.length; ci++) {
    const c = cands[ci];
    if (!isDir(c)) continue;
    /* 像库的判据：有索引 / 有学生目录 / 有状态包，任一成立。
       ★ 2026-10-24 B-09：目录名判据不再写死某个真实学生目录名，
       改成「任意 <年级> 或 <年级>-<姓名> 目录」——合成库与新建学生目录都认。 */
    const gradeLike = fs.readdirSync(c).some(n => /^\d+年级(-.+)?$/.test(n));
    if (fs.existsSync(path.join(c, '_索引.json')) ||
      gradeLike ||
      fs.existsSync(path.join(c, '_状态.json'))) {
      /* ★ 2026-10-25：选中的是仓库 fixtures 合成库时，自动「物化」到临时目录——
       * 合成库的影像（原卷整页/题图/证据图）不进 git（.gitignore 挡全部 png，
       * 2026-10-25 刚删掉 fixtures png 反向口子），只存 _影像清单.json 契约；
       * 物化 = 复制文本 + 按清单现场生成 PNG。此后所有门禁（_原卷台账/_待确认 证据/
       * _配图门禁 的"图必须在盘上"判据）在合成库上也能真跑，而不是 SKIP。 */
      if (c.startsWith(path.join(REPO, 'fixtures'))) {
        const { materialize } = require('./_合成库.cjs');
        const m = materialize();
        process.env.CTB_TEST_LIB = m;
        LIB_SOURCE = sources[ci];
        LIB_MATERIALIZED_HERE = true;
        return m;
      }
      LIB_SOURCE = sources[ci];
      return c;
    }
  }
  throw new Error('[测试环境] 找不到合成库。请恢复仓库 fixtures，或显式设置 CTB_TEST_LIB 指向临时合成库。' +
    '\n  试过：' + cands.join(' 、 '));
}

/* 库是从哪来的（显式 CTB_TEST_LIB / fixtures 合成库）。
   门禁入口 tests\run.mjs 会把它打印出来 —— 落到合成库必须**可见**，不许静默降级。 */
let LIB_SOURCE = '未判定';
/* ★ 2026-11-02 批次0尾项：库是不是**本进程亲自物化**出来的临时库（见下方临时夹具切除表）。
   只有"亲生的"才允许在退出时删 —— 别人通过 CTB_TEST_LIB 传进来的路径绝不动。 */
let LIB_MATERIALIZED_HERE = false;

const LIB = resolveLib();

/* ★ 2026-10-24 审计修复（DEFECT-REGISTRY D-045 的根因，一次修一类）：
 * 程序与数据分家（2026-10-23）之后，所有工具都用 `_库根.mjs libraryRoot()` 定位库，
 * 而 `libraryRoot()` 认的是 **环境变量 CTB_DATA**；不传就退回"工具自己所在目录"
 * → 工具去 src\tools\ 下找 _状态.json → 恒 ENOENT。
 *
 * 症状：多个测试（neg-server-bom、neg-server-get-readonly 等）直接 execFileSync 起
 * 工具却**没传 CTB_DATA** ⇒ 断言永久 FAIL ⇒ `run.mjs quick` 永久红 ⇒ 发版检查单第 3 步
 * 永远过不去 ⇒ 没人真跑门禁。这一整类 bug 的共同根因就是这里没把 CTB_DATA 铺到子进程。
 *
 * 修法：这里统一把 CTB_DATA 写进 process.env。子进程默认继承 process.env，
 * 于是"忘记传 env"的调用也自动拿到正确库根。走临时库的测试仍可用
 * runToolSync(..., { data: tmp }) 显式覆盖。 */
if (!process.env.CTB_DATA) process.env.CTB_DATA = LIB;

/** 冻结区（真库）路径判定：任何写入都必须被挡住 */
/** 冻结区（真库）路径判定：任何写入都必须被挡住。
 *  ★ 2026-10-24 迁移：真库搬到 GlimmerNote\数据 后不再带「错题本」字样，
 *    守卫扩展为两条：旧冻结区路径（错题本*）+ 运行区数据根（GlimmerNote\数据）。 */
const FROZEN = /(^|[\\/])错题本([^\\/]*)([\\/]|$)|[\\/]GlimmerNote[\\/]数据([\\/]|$)/i;

function isFrozen(p) { return FROZEN.test(String(p || '')); }

/** ★ 2026-10-24 B-09：动态发现库里的索引文件（替代测试里写死的真实库路径）。
 *  口径与 _原卷台账.mjs loadCards 相同：库根下（跳过 _ / . 开头）一层与两层目录里的
 *  `_索引.json`（年级级 + 学科级索引都认）。返回相对 root 的 'dir/_索引.json' 列表（已排序）。
 *  不传 root 用 LIB；测试跑在 makeTempLib 副本上时传自己的临时库根。 */
function findIndexes(root) {
  const base = root || LIB;
  const out = [];
  (function walk(d, depth) {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (!e.isDirectory()) continue;
      if (e.name.startsWith('_') || e.name.startsWith('.')) continue;
      const full = path.join(d, e.name);
      if (fs.existsSync(path.join(full, '_索引.json')))
        out.push(path.relative(base, full).replace(/\\/g, '/') + '/_索引.json');
      if (depth > 0) walk(full, depth - 1);
    }
  })(base, 1);
  return out.sort();
}

/** 库内路径 */
function lib(...parts) { return path.join(LIB, ...parts); }
/** 工具绝对路径（兄弟工具一律走它，不要自己拼 ROOT） */
function tool(name) { return path.join(TOOLS, name); }

/* ══════════════════════════════════════════════════════════════════════
   工具依赖树复制（2026-11-03 批次 2 立，第二次踩同一个坑之后）
   为什么要有：几条服务端用例要在**隔离程序目录**里起 `_服务端.mjs`，它们把依赖写死成
   `['_服务端.mjs','_库根.mjs','_安全写.mjs']` 这类固定清单。工具之间加了新的兄弟 import 之后，
   隔离树里解析不到 ⇒ `ERR_MODULE_NOT_FOUND` ⇒ 红的是"对照实例起不来"，症状出现在别人的用例上。
   同一坑的第一次：2026-11-02 给 `_配方.mjs` 加 `import './_录题任务.mjs'`
   （`tests\neg-inbox-transposed-evidence.cjs:126` 已改为**从源码解析 import 清单**）；
   第二次：2026-11-03 给 `_服务端.mjs` 加 `import './_区域坐标.mjs'`。
   本函数把"从源码解析相对 import、递归取传递闭包"做成**唯一实现**，供所有隔离树用例复用。
   ⚠ 只解析 `from './x.mjs'` 形式的相对 import（本仓工具间一律这样写）；不执行任何代码。 */
function toolDeps(names) {
  const seen = new Set();
  const queue = [...names];
  while (queue.length) {
    const f = queue.shift();
    if (seen.has(f)) continue;
    const src = path.join(TOOLS, f);
    if (!fs.existsSync(src)) continue;                 // 名字写错 ⇒ 交给调用方的存在性断言去报，不在这里静默吞
    seen.add(f);
    const body = fs.readFileSync(src, 'utf8');
    for (const m of body.matchAll(/from\s+'\.\/([^']+\.mjs)'/g)) if (!seen.has(m[1])) queue.push(m[1]);
  }
  return [...seen];
}
/** 把 names 及其**传递依赖**复制进 destDir（平铺）。返回实际复制的文件名数组。 */
function copyToolDeps(names, destDir) {
  const files = toolDeps(names);
  fs.mkdirSync(destDir, { recursive: true });
  for (const f of files) fs.copyFileSync(path.join(TOOLS, f), path.join(destDir, f));
  return files;
}

/* ══════════════════════════════════════════════════════════════════════
   写盘准入守卫（2026-10-31 E01 整改的唯一判据）
   为什么要有唯一判据：改前 `assertWritableLib` 全仓**真实调用点 = 0**（只有定义与注释），
   于是这道"真库拒写守卫"是死代码，写路径用例照样往用户真库写（实测吃掉 24 份已跟踪备份）。
   现在三种形态全部走 `writeGuard()` 同一个判据，任何一处放宽都会让另外两处失真：
     · writeGuard(target)      —— 纯查询，返回 {ok, target, reason}，不抛错（供需要"SKIP 而不是红"的用例）
     · assertWritableLib(what) —— 抛错形态（供"进去就等于事故"的写盘点，如组卷/批改）
     · guardWriteTest(name)    —— 用例级准入，返回 {skip, reason}（供 e2e 打印 RESULT=SKIP）
   ⚠ 判据看的是**写盘目标**：默认 LIB，但显式传 CTB_DATA 时以它为准 ——
     因为桌面壳的库根是 launch-dev 在 spawn 时用 CTB_DATA 定死的，测试改不了它；
     只看 LIB 会漏掉"测试用副本、壳仍指向真库"这种半改状态（那正是最危险的一种）。
   ══════════════════════════════════════════════════════════════════════ */
function writeGuard(target) {
  const t = target ? String(target) : String(process.env.CTB_DATA || LIB);
  if (isFrozen(t)) {
    return {
      ok: false, target: t,
      reason: '写盘目标是冻结区（用户真库）：' + t,
    };
  }
  return { ok: true, target: t, reason: '' };
}
/** 会写盘的测试必须先调它：目标指向真库就**抛错**（不给"静默通过"留口子） */
function assertWritableLib(what) {
  const g = writeGuard();
  if (!g.ok) {
    throw new Error('[测试环境] 拒绝执行：本次测试会写盘（' + (what || '未说明') + '），而 ' + g.reason + '\n' +
      '  请改用 makeTempLib() 副本，或把 CTB_TEST_LIB 指向一份副本。');
  }
}
/** 用例级写盘准入：不抛错，返回 {skip, reason}，让用例自己打印 `RESULT=SKIP(理由)` 后 exit 0。
 *  为什么不用抛错：门禁里"环境不具备"必须**可见地跳过**（打印理由 + exit 0），
 *  而"门禁该红"要 exit≠0 —— 两者不能混成同一个形态，否则真红会被当成 SKIP 吞掉。 */
function guardWriteTest(name) {
  const g = writeGuard();
  if (g.ok) return { skip: false, reason: '' };
  return {
    skip: true,
    reason: name + ' 会真写盘（组卷/批改/撤批），而 ' + g.reason +
      ' —— 明确 SKIP，绝不静默通过。真跑办法：把**整个库目录（含影像）**复制到副本，' +
      '再设 CTB_TEST_LIB=<副本> 跑 full（壳的 CTB_DATA 由 launch-dev 取 E.LIB，会一并对上）。' +
      '⚠ 只复制文本（makeTempLib 默认行为）不够：组卷要过盲解/答案来源/影像门禁，选不出卡会退化成 exit 2。',
  };
}

/* ══════════════════════════════════════════════════════════════════════
   `_备份-真源\` 轮转的放行判据（2026-10-31 E01-d）
   背景：`writeJsonAtomic(..., {backup:true})` 每写一次真源就在 `_备份-真源\` 留一份、
   只留最近 8 份 ⇒ 任何一次合法真源写入都会让它增减。
   但这**只在副本库上**是"派生"；跑在用户真库上时它意味着**恢复点被吃掉**（实测删掉 24 份
   已跟踪备份），必须判红。所以放行不是无条件的：判据抽在这里，供 run.mjs 调用，
   也让 tests/neg-e2e-frozen-lib.cjs 能直接对拍"冻结库上必须不放行"。
   ══════════════════════════════════════════════════════════════════════ */
function backupRotationAllowed(frozenLib) {
  return !frozenLib;
}

/* ══════════════════════════════════════════════════════════════════════
   「语义等价」判据（2026-10-31 E02 整改的唯一实现）
   为什么必须搬到测试环境里：原先它写在 tests\run.mjs 内部，run.mjs 是有副作用的 ESM
   入口（一 import 就跑门禁），**无法被测试直接调用** ⇒ 判据本身没有任何用例守，
   于是它宽到什么程度都没人发现（实测 22 项扰动里 11 项真损坏被判等价）。
   现在判据是纯函数、可被 neg-semantic-equivalence.cjs 逐项对拍。
   ──────────────────────────────────────────────────────────────────────
   口径（E02 整改核心）：**递归键规范化后全量比对** —— 对象键按字典序、数组保序、值逐字节。
   改前是"挑几个字段"定义整份文件的等价性（索引只取 7 个字段、台账只取 4 个），
   于是删 answerSlots、改 reviews[].result、改批次 student/subject/date、换题序全被放行。
   显式例外只有两处，都在下面 EXCEPTIONS 里写清"为什么"，且都是**单调**判据而非"忽略"：
     ① `_组卷台账.json` 的 `paperSeq`：水印设计上只增不复用（撤批也不回退）；
     ② `_索引.json` 的 `updatedAt`：派生时间戳，批改/撤批必刷成今天；只允许**变新**。
   两处都先"摘掉再全量比对"，摘掉的那些键单独做单调性检查 —— 所以"只改这些键"能被容忍，
   "顺手改了任何业务字段"必然判不等价。
   ══════════════════════════════════════════════════════════════════════ */
const SEM_EXCEPTIONS = {
  '_组卷台账.json': { dropTopKeys: ['paperSeq'], monotonic: 'paperSeq' },
  '_索引.json': { dropTopKeys: ['updatedAt'], monotonic: 'updatedAt' },
};
function readJsonLoose(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')); } catch { return undefined; }
}
/** 递归规范化：对象键排序、数组保序、其余按原值（JSON 可表达的类型） */
function canonValue(v) {
  if (Array.isArray(v)) return v.map(canonValue);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = canonValue(v[k]);
    return out;
  }
  return v;
}
function semExceptionOf(rel) {
  if (SEM_EXCEPTIONS[rel]) return SEM_EXCEPTIONS[rel];
  if (/_索引\.json$/.test(String(rel))) return SEM_EXCEPTIONS['_索引.json'];
  return null;
}
/** 摘掉例外键后的规范化文本（不含例外键 ⇒ 例外的变化不会混进"业务内容"比对里） */
function canonWithout(doc, dropTopKeys) {
  if (Array.isArray(doc)) return JSON.stringify(canonValue(doc));
  if (!doc || typeof doc !== 'object') return JSON.stringify(canonValue(doc));
  const copy = {};
  for (const k of Object.keys(doc)) if (!dropTopKeys.includes(k)) copy[k] = doc[k];
  return JSON.stringify(canonValue(copy));
}
/** 数值水印只增：旧有、新无（或变小）都算退化 */
function monoNumberOk(a, b) {
  const A = (a && typeof a === 'object') ? a : {};
  const B = (b && typeof b === 'object') ? b : {};
  for (const k of Object.keys(A)) {
    if (Number(B[k] || 0) < Number(A[k] || 0)) return false;
  }
  return true;
}
/** 时间戳只进不退（ISO 日期串可直接字典序比较；新值缺失 = 退步） */
function monoStampOk(a, b) {
  const A = String(a == null ? '' : a), B = String(b == null ? '' : b);
  if (A === B) return true;
  if (!B) return false;
  if (!A) return true;
  return B > A;
}
/** 两个文件是否"业务内容等价"（字节变了但业务内容没变）。
 *  beforeAbs = 跑前的副本；afterAbs = 跑后的当前文件。任何读不懂的情况一律判**不等价**（fail-closed）。 */
function semanticallyEqual(rel, beforeAbs, afterAbs) {
  const ex = semExceptionOf(rel);
  if (!ex) return false;                       // 没登记的扩展名：不参与语义放行
  const A = readJsonLoose(beforeAbs), B = readJsonLoose(afterAbs);
  if (A === undefined || B === undefined) return false;
  if (canonWithout(A, ex.dropTopKeys) !== canonWithout(B, ex.dropTopKeys)) return false;
  if (ex.monotonic === 'paperSeq') return monoNumberOk(A.paperSeq, B.paperSeq);
  if (ex.monotonic === 'updatedAt') return monoStampOk(A.updatedAt, B.updatedAt);
  return true;
}

/* ══════════════════════════════════════════════════════════════════════
   verify-deploy 退出码的唯一消费判据（2026-10-31 E03 整改）
   改前缺陷：verify-deploy 用同一个 exit 2 表示"本机没有运行区"与"清单解析失败/形状不对"，
   两个调用方（run.mjs / .githooks/pre-commit）又把**所有** exit 2 一律当"没有运行区"放行
   ⇒ 清单损坏 = fail-open（实测：损坏清单 → rc=2 → pre-commit 返回 0 允许提交）。
   现在退出码拆开、判据收在一处，两个调用方都调本函数，不再各自抄一份 if/else
   （两份实现必然漂移，本仓 L-286）。
     ESC 语义：只有 `skip` 是"无法评估"；`block` 一律按失败处理（fail-closed）。
     ★ 2026-11-02 R12：标签文案同步 verify-deploy 的新口径 ——「解析到的运行区路径不存在」，
     不再写「本机没有运行区」（那个判据证明不了这件事：运行区可能在别处、只是没解析对）。
   ══════════════════════════════════════════════════════════════════════ */
const VERIFY_DEPLOY_CODES = {
  OK: 0,            // 一致
  DRIFT: 1,         // 有文件被改/增/删，或版本与清单不符
  USAGE: 2,         // 用法错误（参数不认识）
  NO_RUNTIME: 3,    // 解析到的运行区路径不存在（或存在但没有 app\）—— **唯一可豁免**
  BAD_MANIFEST: 4,  // 清单损坏 / 形状不对 —— **必须阻断**（不许当成"没有运行区"）
  NO_MANIFEST: 5,   // 运行区在、但尚无清单（机制建立前的历史状态）—— 阻断，但不与"没有运行区"混为一谈
};
const VERIFY_DEPLOY_MEANING = {
  0: '运行区与部署清单一致',
  1: '运行区被绕过 deploy.ps1 改动过（或版本与清单不符）',
  2: '用法错误',
  3: '解析到的运行区路径不存在（干净克隆 / 换机 / CI 的预期状态）',
  4: '清单损坏或形状不对（读不懂的运行区基线 = 无法证明，必须阻断）',
  5: '运行区尚无部署清单（机制建立之前的历史状态）',
};
/** 把退出码翻译成 {action:'pass'|'skip'|'block', label}。
 *  ⚠ 只有 NO_RUNTIME(3) 是 skip —— "无法评估"；其它非 0 一律 block。 */
function classifyVerifyDeploy(code) {
  const n = Number(code);
  if (n === VERIFY_DEPLOY_CODES.OK) return { action: 'pass', code: n, label: VERIFY_DEPLOY_MEANING[0] };
  if (n === VERIFY_DEPLOY_CODES.NO_RUNTIME) return { action: 'skip', code: n, label: VERIFY_DEPLOY_MEANING[3] };
  return { action: 'block', code: n, label: VERIFY_DEPLOY_MEANING[n] || ('未知退出码 ' + code) };
}

/* 复制库到临时目录（只复制数据文件，不复制 1.4GB 影像；需要图的任务另行指定） */
const COPY_FILES = [
  '_索引.json', '_状态.json', '_待确认.json', '_组卷台账.json', '_配图台账.json',
  '_原卷台账.json', '_盲解双路.json', '_笔形台账.json', '_页码映射.json',
  '_词表.md', '_复习队列.md', '_待确认清单.md',
];

/* ══════════════════════════════════════════════════════════════════════
   临时夹具的登记 / 清扫（2026-11-02 批次0尾项：「过程件做完就该处理掉」）
   为什么要有（实测代价）：夹具目录此前**只建不删** —— makeTempLib 的 `gn-testlib-*`、
   _合成库 的 `gn-synthlib-*`、run.mjs 的 `gn-libsnap-*`、neg-v2-ui-* 的 WebView2 profile
   （`ctb-neg-v2-ui-*` / `ctb-neg-rb-*`）、neg-v2-pagesmoke 的 `v2fix-profile-*`。
   跑多了在 %TEMP% 累积 **418 个目录 / 7.43 GB**，仓库 `_probe\` 另积 16 394 文件 / 1.29 GB。
   ──────────────────────────────────────────────────────────────────────
   两条互补的机制（缺任一条都会漏）：
     ① **本次进程自建**的夹具 ⇒ registerTempDir()/allocTempDir() 登记，
        `process.on('exit')` 统一删 —— 正常退出、抛错、`process.exit(n)` 都覆盖；
     ② **上次崩溃/被杀**留下的（SIGKILL、任务管理器结束、断电）⇒ exit 钩子根本不会跑，
        只能靠**启动清扫**：require 本文件时扫 %TEMP% 里登记过的前缀，按"主进程是否还活着
        + 是否够陈旧"删 —— 与 `src\_tools\_原图.mjs` 的 sweepTmp() 同一思路。
   ⚠ 清扫判据必须是**双向**的：既要清得掉真残留，又绝不能删**并发在跑的另一轮**的夹具
     （同机并行跑两个门禁是常态）。所以：
       · 名字里带 pid（`…-<pid>` 或 `…-<pid>-<随机>`）且那个 pid 还活着 ⇒ 留着；
       · 主已死（崩溃残留）⇒ 立刻删；无主且够陈旧（>24h）⇒ 删；无主又很新 ⇒ 留着（保守）。
   ⚠ 只认**已知前缀**、只在 os.tmpdir() 下、只删目录 —— 不做通配清理，不跟随重解析点。
   ══════════════════════════════════════════════════════════════════════ */
const TMP_PREFIXES = [
  'gn-assumed-clear-', // tests\neg-blind-assumed-clear.cjs 的合成库
  'gn-testlib-',      // makeTempLib()（本文件）
  'gn-synthlib-',     // tests\_合成库.cjs materialize()
  'gn-libsnap-',      // tests\run.mjs 语义等价快照
  'v2fix-profile-',   // tests\neg-v2-pagesmoke.cjs 的 Edge profile
  'ctb-neg-v2-ui-',   // tests\neg-v2-ui-*.cjs 的 WebView2 profile
  'ctb-neg-rb-',      // tests\neg-v2-ui-review-bank.cjs 的 WebView2 profile
  'gn-fixlib-',       // tests\fixtures-smoke.cjs 的合成库副本（它自己在末尾删，但被杀就漏）
  /* ★ 2026-11-03（批次 2「经验包试点」）：五条新用例各自的夹具前缀。登记的理由不是"好看"：
     本表的判据是"被杀之后下一轮能认领并清掉"，没登记的前缀会永久留在 %TEMP% 里
     （2026-11-02 实测过一次 8.3 GB 残留）。新用例**必须**在这里登记自己的前缀。
     ★ 2026-11-14（T-05 全量清账，方案批次 1-4）：上表纪律自 11-03 后实际漂移——
     全仓扫出 71 个 mkdtemp 前缀，其中 62 个没登记（11-02 那次 8.3GB 残留正是这么漏的）。
     本轮全部补齐 + neg-proc-hygiene.cjs 加机械断言（源码里的 mkdtemp 前缀必须已登记），
     把"必须登记"从纪律变成门禁。`gn-not-registered-` 是 neg-proc-hygiene ②h 的
     阴性对照专用前缀（证明"没登记就不碰"），**故意**不登记。 */
  'gn-tmp-',          // allocTempDir() 缺省前缀（本文件）
  'gn-fig-declared-', // 合成图声明门禁
  'gn-figure-proof-', // 图形指纹真实CLI对照
  'gn-open-subjective-', // 合成主观题门禁
  'gn-extra-sections-', // 合成卡面保全
  'gn-split-matrix-', // 双布局拆卡回归
  'gn-env-isolation-', // 父子库同源回归
  'gn-synth-state-', // 合成库真实工具准备的事务状态
  'gn-stem-backfill-', // 补题干真实CLI回归
  'gn-ingest-integrity-', // 录题完整性故障注入
  'gn-ingest-quick-', // 快录分阶段合成库
  'gn-review-queue-', // 租约与当前版本准入合成库
  'gn-sameq-gate-', // 题图同题门禁合成库（_题图同题.mjs 回归）
  'gn-quick-ui-', // 快录浏览器几何与主题验收
  'ctb-txn-recovery-', // 事务恢复阻断故障注入
  'gn-layout-profile-', // 双主题浏览器布局验收
  'gn-paper-repeat-', // 独立防重复组卷合成库
  'gn-cram-practice-', // 独立突击练习真实CLI合成库
  'glimmer-fsrs-eval-', // 本地影子评估合成历史与故障注入
  'gn-assertion-baseline-', // tests\neg-assertion-baseline-update.cjs 的基线写入隔离夹具
  'gn-blind-answer-', // tests\neg-blind-answer.cjs 的普通卡答案版本隔离库
  'ctb-dupid-',       // neg-dupid*.cjs 判重夹具
  'ctb-neg-openfile-',
  'ctb-neg-reswl-',
  'ctb-pending-',
  'ctb-restore-drill-',
  'ctb-safewrite-',
  'gn-asfill-',       // _配方.mjs 自动填充夹具
  'gn-badsnap-',
  'gn-conc-',
  'gn-csp-lib-',
  'gn-csp-mut-',
  'gn-fmt-',
  'gn-h08a-gen-',
  'gn-h08a-genlib-',
  'gn-h08a-lib-',
  'gn-h08a-mut-',
  'gn-h08a-port-',
  'gn-h08b-',
  'gn-h08b-mut-',
  'gn-h08b-out-',
  'gn-holder-',
  'gn-ledger-',
  'gn-neg-zerocard-',   // neg-inbox-zero-card.cjs 的临时库（0 卡页归档判据）
  'gn-libcsp-',
  'gn-locate-',
  'gn-lock-',
  'gn-lockdir-',
  'gn-mig-',
  'gn-neg-buildlist-',
  'gn-neg-cropfig-',
  'gn-neg-deps-',
  'gn-neg-frozen-',
  'gn-neg-p10homes-',
  'gn-neg-rb-',
  'gn-neg-sem-',
  'gn-neg-transposed-',
  'gn-neg-triage-',
  'gn-neg-vd-',
  'gn-indep-neg-',    // neg-independent-recipe.cjs（独立判卷口径）的夹具根
  'gn-newstu-',
  'gn-nolock-',
  'gn-pfresh-',
  'gn-pkg-',
  'gn-proc-',
  'gn-proc2-',
  'gn-recipe-neg-',
  'gn-refresh-',
  'gn-s05-',
  'gn-s05-mut-',
  'gn-s07-',
  'gn-s07-out-',
  'gn-snap-pathspec-',
  'gn-snap-text-',
  'gn-snaplock-',
  'gn-stategen-',
  'gn-stategen-broken-',
  'gn-stream-lib-',
  'gn-stream-mut-',
  'gn-tablefit-',
  'gn-task-',
  'gn-variant-',
  'gn-whitelist-lib-',
  'gn-whitelist-mut-',
  /* ↑ 2026-11-14（T-05 全量清账）补登记的 62 个前缀。原有 21 个： */
  'gn-packneg-',      // tests\neg-pack-contract.cjs 的临时包根 + 临时库
  'gn-card-neg-',     // tests\neg-card-select.cjs 的临时包根 + 临时库
  'gn-rg-',           // tests\neg-region-contract.cjs 的临时库 / 合成图
  'gn-w3-packs-',     // tests\neg-pack-ui-wiring.cjs 的临时包根
  'gn-shell-card-',   // tests\neg-shell-card-passthrough.mjs 的反射脚本 + 替身工具目录
  'gn-ingest-e2e-packs-', // tests\neg-v2-ingest-task-e2e.cjs 的临时**经验包根**（批次 2）
  'gn-draft-',        // tests\neg-experience-draft.cjs 的临时库 + 临时经验包根（批次 3）
  'gn-w3-review-',    // tests\neg-v2-review-sidebyside.cjs 的临时库（批次 4）
  'gn-revconc-',      // tests\neg-revision-concurrency.cjs 的并发钻孔夹具（批次 4）
  'gn-ext-',          // tests\neg-pack-extensions.cjs 的包副本夹具（批次 5；也覆盖 gn-ext-root- 那个空包根）
  'gn-ext-packs-',    // 同上：装机路径抽查用的临时经验包根
  'gn-pairdom-',      // tests\neg-v2-review-pair-dom.cjs 的临时库（含 Edge profile，批次 4 真机体检）
  'gn-cold-',         // tests\neg-server-cold-library.cjs 的冷库夹具（批次 4 真机体检）
  'gn-mathnowrap-',   // tests\neg-stem-math-nowrap.cjs 的临时页 + Edge profile（2026-11-04 打印折行护栏）
  /* ↑ 2026-12-02（审计整改批次）新增用例的夹具前缀。登记的理由不是"好看"：
     本表的判据是"被杀之后下一轮能认领并清掉"，没登记的前缀会永久留在 %TEMP% 里
     （2026-11-02 实测过一次 8.3 GB 残留）。新用例**必须**在这里登记自己的前缀。 */
  'gn-closure-add-',    // tests\neg-closure-completed-add.cjs 的合成库
  'gn-hc-summary-',    // tests\neg-health-summary.cjs 的合成库
  'gn-ledger-preserve-', // tests\neg-ledger-preservation.cjs 的合成库
  'gn-lost-verify-',   // tests\neg-lost-verify.cjs 的合成库
  'gn-empty-rb-',      // tests\neg-recyclebin-recovery.cjs 的空回收站对照目录
  'gn-conv-',          // tests\neg-tool-convergence.cjs 的合成库（覆盖 gn-conv-to-/gn-conv-lib- 两个子前缀）
  'gn-conv-to-',       // 同上：超时用例的临时工具目录
  'gn-conv-lib-',      // 同上：共享模块对拍夹具
  'gn-atomic-flush-',  // 原子写故障回归根及其内部用例目录
  'gn-selection-profile-', // 选题真实浏览器的独立 profile
  'gn-svg-',           // SVG 图片上下文回归的合成库、替身和独立 profile 根
];
const TMP_STALE_MS = 24 * 60 * 60 * 1000;
const _ownedTmp = new Set();

/** 从目录名里取 pid：`gn-testlib-4242-Ab3x` / `ctb-neg-v2-ui-4242` 都认；取不到返回 0 */
function tmpPidOf(name) {
  const m = String(name).match(/-(\d+)(?:-[^-]*)?$/);
  return m ? Number(m[1]) : 0;
}
/** pid 还活着吗（EPERM = 活着但不属于我；ESRCH = 已死） */
function tmpPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isFinite(n) || n <= 0) return false;
  if (n === process.pid) return true;
  try { process.kill(n, 0); return true; } catch (e) { return !!e && e.code === 'EPERM'; }
}
/** 登记一个**本次进程拥有**的临时目录：退出时统一切除。返回原路径（便于链式使用）。 */
function registerTempDir(dir) {
  if (!dir) return dir;
  const full = path.resolve(String(dir));
  const root = path.resolve(os.tmpdir());
  const rel = path.relative(root.toLowerCase(), full.toLowerCase());
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    throw new Error('[测试环境] 只允许登记系统临时目录下的夹具：' + full);
  }
  _ownedTmp.add(full);
  return dir;
}
/** mkdtemp + 登记，一步到位。前缀里嵌 pid ⇒ 被 SIGKILL 后下一轮清扫能认出"主已死"。 */
function allocTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), String(prefix || 'gn-tmp-') + process.pid + '-'));
  registerTempDir(dir);
  return dir;
}
/** 退出钩子：删掉本次进程登记过的全部夹具（删不掉也不抛 —— 退出路径必须干净收尾） */
function cleanupTempDirs() {
  for (const d of [..._ownedTmp]) {
    if (devShellUsesDir(d) !== false) continue;
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { }
  }
  _ownedTmp.clear();
}
/** 这个目录正被一个**活着的开发壳**当库根用吗？（清扫时必须跳过它）
    *  依据 = 开发壳登记表（tests\\_开发壳登记.cjs）：记着「壳 pid + 它正在用的库目录」。
    *  壳 pid 死了 ⇒ 它的库就是残留，可以删（登记在 claimExclusiveShell 里清掉）。 */
function devShellUsesDir(full, adapters = {}) {
  try {
    const manager = adapters.manager || require('./_开发壳登记.cjs');
    const registryPath = adapters.registryPath || manager.devShellRegistryPath();
    const hasRegistry = adapters.registryExists ? adapters.registryExists(registryPath) : fs.existsSync(registryPath);
    if (!hasRegistry) return false;
    const readRegistry = adapters.readDevShell || manager.readDevShell;
    const reg = readRegistry();
    if (!reg || !reg.pid || !reg.lib) return null;
    const canon = p => {
      try { return fs.realpathSync.native(String(p)).toLowerCase(); }
      catch { return path.resolve(String(p)).toLowerCase(); }
    };
    if (canon(reg.lib) !== canon(full)) return false;
    const alive = (adapters.pidAlive || manager.pidAlive)(reg.pid);
    if (alive === true) return true;
    if (alive !== false) return null;
    /* 只有登记器已确认 PID 死亡、且端口状态也可核实时，才回收陈旧登记。 */
    const stale = (adapters.claimExclusiveShell || manager.claimExclusiveShell)();
    if (stale.blocked) return null;
    const after = readRegistry();
    return after && canon(after.lib || '') === canon(full) ? null : false;
  } catch { return null; }
}

/** 启动清扫：清 %TEMP% 里**已知前缀**的崩溃残留。返回 {removed, kept}（供测试直接对拍）。 */
function sweepStaleTempDirs() {
  const base = os.tmpdir();
  const removed = [], kept = [];
  let ents; try { ents = fs.readdirSync(base, { withFileTypes: true }); } catch { return { removed, kept }; }
  const now = Date.now();
  for (const e of ents) {
    if (!e.isDirectory()) continue;    // withFileTypes 的 isDirectory 对符号链接/重解析点为 false ⇒ 天然不跟随
    if (!TMP_PREFIXES.some(p => e.name.startsWith(p))) continue;
    const full = path.join(base, e.name);
    if (_ownedTmp.has(path.resolve(full))) continue;          // 本轮自己的，绝不动
    let st; try { st = fs.lstatSync(full); } catch { continue; }
    const pid = tmpPidOf(e.name);
    const live = pid ? tmpPidAlive(pid) : false;
    const stale = now - st.mtimeMs > TMP_STALE_MS;
    /* 留着：主还活着且不算陈旧（可能在并发跑）；或名字里没 pid 又很新（可能是别人的老式夹具） */
    if ((live && !stale) || (!pid && !stale)) { kept.push(e.name); continue; }
    /* ★ 2026-12-02（修「开发壳 boot 不完成 · 空状态包」）：
       这个目录**正被一个活着的开发壳当库根用** ⇒ 不许删。
       起因：开发壳的副本库目录名带的是 **launch-dev 自己的 pid**（起完壳就退出 ⇒ 立刻变死），
       上面那条「名字里的 pid 活着吗」判据据此把它当「崩溃残留」删掉 ⇒ 壳的库没了
       ⇒ regen 出空状态包（`op=state bytes=129`）⇒ 页面 boot 不完成
       ⇒ `verify-shell-visual.cjs` 红在「25s 内 boot 未完成」。
       判据：开发壳登记表（`_开发壳登记.cjs`）里记着「壳 pid + 它正在用的库目录」，
       那个 pid 还活着且目录对得上 ⇒ 有人在用它，不许删。
       ⚠ 删的是**开发壳自己的库**（测试夹具），不是用户数据 ⇒ 不涉及用户数据安全。 */
     if (devShellUsesDir(full) !== false) { kept.push(e.name); continue; }
    try { fs.rmSync(full, { recursive: true, force: true }); removed.push(e.name); } catch { kept.push(e.name); }
  }
  return { removed, kept };
}
process.on('exit', cleanupTempDirs);
sweepStaleTempDirs();

/* fixtures 物化出来的临时库（`gn-synthlib-*`，含现场生成的 PNG，是体积最大的一类夹具）
   也是本进程的夹具 ⇒ 登记进切除表。**只登记本进程亲自物化那份**：
   别人用 CTB_TEST_LIB 传进来的路径不是我们建的，删它会把并发/父进程正在用的库挖掉。 */
if (LIB_MATERIALIZED_HERE && path.resolve(LIB).startsWith(path.join(os.tmpdir(), 'gn-synthlib-'))) {
  registerTempDir(LIB);
}

function makeTempLib(extraDirs, opts) {
  const o = opts || {};
  const dir = allocTempDir('gn-testlib-');
  /* ★ 2026-11-26：`opts.keep` ⇒ **本进程退出时不删这份副本**。
   *   用途：开发壳（launch-dev 起的后台进程）要用它当库根，而 launch-dev 自己
   *   是 fire-and-forget（起完壳就退出）⇒ 默认的「退出时切除」会把壳的库根删掉，
   *   壳随后报「重建后仍无 _状态.json」（实测 e2e-ui 直接红在"启动完成·数据到位"）。
   *   ⇒ 给壳用的副本必须**活过**启动进程；它由 `tests\sweepStaleTempDirs()` 按
   *   「进程已死 + 超过陈旧期」在**下一轮**清扫（见 TMP_STALE_MS）。
   */
  if (o.keep) { _ownedTmp.delete(path.resolve(dir)); }
  for (const f of COPY_FILES) {
    const s = path.join(LIB, f);
    if (fs.existsSync(s)) fs.copyFileSync(s, path.join(dir, f));
  }
  /* 复制时**保留 mtime**：盲解指纹门禁除了比指纹，还比「题干.html 的 mtime 日期是否晚于盲解日」
     （_盲解复核.mjs 的 stemEditedAfterBlind）。copyFileSync 会把 mtime 刷成现在，
     于是整库卡都会被判「盲解后改过题干」⇒ 组卷被门禁拦下。这不是真缺陷，是复制方式丢了证据。 */
  const copyKeepTime = (src, dst) => {
    fs.copyFileSync(src, dst);
    try { const st = fs.statSync(src); fs.utimesSync(dst, st.atime, st.mtime); } catch { }
  };
  /* 卡片级文件：指纹/渲染/配图判据要用，但影像（1.4GB+）不复制。
     opts.copyCardFiles=true 时才复制 —— 组卷/批改类测试需要它（否则指纹判失效、题干渲染为空）。
     ⚠ 2026-11-12 修（真实踩到）：原先这里是一张**写死的全名清单** `['题干.html','错题记录.md','配图.svg']`，
     漏了 **`题图.jpg`** ⇒ 副本里"图上作答"的卡被判 `answerMode=figure 但题干里没有图`，
     而**同一份真库直跑门禁是 656/656 全过**（本次实测：4 张卡的图都叫 `题图.jpg`）。
     影响面比一个用例大得多：**凡基于 makeTempLib 且涉及"卡有没有图/有没有证据图"的判据**，
     都会出现同族假红/假绿。故改为**按名字正则匹配**，未来新增命名只需改这一处正则。
     * ⚠ 仍**刻意不复制**整页扫描与大批影像（那才是 copyCardFiles 要省的东西）。
     *   但 `原卷截图.jpg` **要复制**（2026-11-26 实测）：它是**卡片的证据图**，
     *   「红字异议」派生待办（`_异议桥.mjs` 的 cardImageRel）把它当 evidence 指向
     *   ⇒ 副本里缺它 ⇒ 灯箱开不出图 ⇒ e2e-ui 的「灯箱带问题正文」红在 `no-img`。
     *   它是**单题一小块**（几十 KB），不是整页扫描 ⇒ 与「省影像」不冲突。 */
  const CARD_FILE_RE = /^(?:题干\.html|错题记录\.md|_裁图记录\.json|配图\.(?:svg|png|jpe?g)|题图\.(?:svg|png|jpe?g)|原卷截图\.(?:svg|png|jpe?g))$/i;
  const copySidecars = (idxAbs, relDir) => {
    if (!o.copyCardFiles) return;
    let j;
    try { j = JSON.parse(fs.readFileSync(idxAbs, 'utf8').replace(/^\uFEFF/, '')); } catch { return; }
    const multi = j.subjects && typeof j.subjects === 'object' && !Array.isArray(j.subjects);
    const rows = [];
    if (multi) for (const [sn, v] of Object.entries(j.subjects)) for (const it of (v.items || [])) rows.push([it, path.join(relDir, sn)]);
    else for (const it of (j.items || [])) rows.push([it, relDir]);
    for (const [it, rel] of rows) {
      const sub = it.dir || it.id || '';
      if (!sub) continue;
      const srcDir = path.join(LIB, rel, sub);
      const dstDir = path.join(dir, rel, sub);
      let ents = [];
      try { ents = fs.readdirSync(srcDir); } catch { continue; }
      for (const f of ents) {
        if (!CARD_FILE_RE.test(f)) continue;
        const s = path.join(srcDir, f);
        if (!fs.existsSync(s)) continue;
        try { fs.mkdirSync(dstDir, { recursive: true }); copyKeepTime(s, path.join(dstDir, f)); } catch { }
      }
    }
  };
  /* 整页原卷（2026-11-26 新增，`opts.copyOrigPages` 时才复制）：
     * 卡片的 `origPage` 指向**整页扫描**（真库 173 张 / 210 MB）——
     * e2e-ui 的「整页原卷 file:// 真能加载」与「整页红框 = 归一化框×整页像素」两条断言
     * 都要真的加载整页图 ⇒ 副本里必须有它，否则这两条恒红（ERR/direct）。
     * ⚠ 210 MB 拷贝不便宜 ⇒ **按需开**：只给需要整页的用例开（opts.copyOrigPages）。
     * ⚠ 路径是 **URL 编码**的（状态包里就是 `%E4%B9%90…`）⇒ 必须先 decodeURIComponent。
     */
  const copyOrigPages = () => {
    if (!o.copyOrigPages) return;
    /* 整页路径的来源是 **_状态.json**（不是索引）—— `origPage` 是状态包里的派生字段，
       索引条目上没有它（实测：657 张卡的索引里带 origPage 的 = 0）。
       ⚠ 状态包里的 `origPage` 是 **URL 编码**的 ⇒ 必须先 decodeURIComponent。 */
    const stPath = path.join(LIB, '_状态.json');
    let st; try { st = JSON.parse(fs.readFileSync(stPath, 'utf8').replace(/^\uFEFF/, '')); } catch { return; }
    const seen = new Set();
    for (const d of (st.data || [])) {
      for (const s of (d.subjects || [])) {
        for (const it of (s.items || [])) {
          const op = it.origPage;
          if (!op) continue;
          let rel; try { rel = decodeURIComponent(String(op)); } catch { rel = String(op); }
          rel = rel.split('/').join(path.sep);
          if (seen.has(rel)) continue; seen.add(rel);
          const src = path.join(LIB, rel);
          if (!fs.existsSync(src)) continue;
          const dst = path.join(dir, rel);
          try { fs.mkdirSync(path.dirname(dst), { recursive: true }); copyKeepTime(src, dst); } catch { }
        }
      }
    }
  };
  /* 学生目录：只复制结构（含 _索引.json 的层级），不复制图片，除非调用方点名要 */
  const walk = (base, rel, depth) => {
    let ents; try { ents = fs.readdirSync(base, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (!e.isDirectory()) continue;
      if (e.name.startsWith('_') || e.name.startsWith('.')) continue;
      const abs = path.join(base, e.name), r = path.join(rel, e.name);
      const idx = path.join(abs, '_索引.json');
      if (fs.existsSync(idx)) {
        fs.mkdirSync(path.join(dir, r), { recursive: true });
        copyKeepTime(idx, path.join(dir, r, '_索引.json'));
        copySidecars(idx, r);
      }
      if (depth > 1) walk(abs, r, depth - 1);
    }
  };
  walk(LIB, '', 2);
  /* 整页原卷（按需：opts.copyOrigPages）—— 见上面 copyOrigPages 的注释 */
  copyOrigPages();
  /* extraDirs：额外整目录复制的相对路径（如 '九年级' 需要图片时） */
  for (const d of (extraDirs || [])) {
    const s = path.join(LIB, d);
    if (isDir(s)) fs.cpSync(s, path.join(dir, d), { recursive: true });
  }
  return dir;
}

/* ══════════════════════════════════════════════════════════════════════
   前端页面 URL 判据（唯一实现）
   为什么要有：前端从「<库根>\v2\index.html」搬到「<程序目录>\index.html」之后，
   四个界面测试各自写着 `/v2\/index/` 去认页面 —— 搬到 src\app 后这条正则永远不匹配：
     · e2e-writepath   → NO TARGET（整条写路径闭环根本没跑，却只报一行 NO TARGET）
     · interactive-sweep / shell-visual → 报 SKIP 或 FAIL
   ⚠ 匹配前必须**先剥查询串和路由哈希**：前端用 hash 记路由，实测 URL 是 index.html#dash，
     只剥 '?' 会让 /index\.html$/ 判假（2026-10-23 实测踩到）。
   三种布局都认：发布包 <AppRoot>\index.html、开发区 <仓库>\src\app\index.html、老布局 <库根>\v2\index.html
   ══════════════════════════════════════════════════════════════════════ */
function isAppUrl(u) {
  const s = String(u || '').split(/[?#]/)[0];
  return /\/index\.html$/i.test(s);
}
/** 同上，且必须是 file:// 通道（= 真桌面壳，而不是本机服务端） */
function isFileAppUrl(u) {
  return /^file:/i.test(String(u || '')) && isAppUrl(u);
}

/* ══════════════════════════════════════════════════════════════════════
   「等真正的 app page target 出现」（唯一实现）—— 2026-11-13 新增

   为什么要有：WebView2 壳刚起来时 `/json/list` 里**先**是一个 `about:blank` 的 page target，
   页面导航完成之后它才变成 `file:///…/index.html`。四个界面用例各自这样挑页面：

     verify-shell-visual.cjs:61   find(/v2\/index\.html/) || find(t.type==='page')
     verify-v2-route-cta.cjs:50   find(isAppUrl) || find(t.type==='page')
     smoke-shell.mjs:119          find(t.type==='page')
     neg-v2-ingest-task-e2e:201   find(t.type==='page')

   `|| find(t.type==='page')` 这个兜底就是**给竞态开了后门**：拿到 about:blank 之后，
   用例连上去量的是空白页 ⇒ 断言红在一句完全无关的话上。

   实证（2026-11-13）：`launch-dev.cjs` 拉起壳后**不睡**直接跑 verify-shell-visual，
   得到 `[FAIL] 真实壳是 file:// 通道 → about:blank` + `RESULT=FAIL(1) 断言=13 失败=1`
   —— 与本会话第 38 轮 full 里那行 `RESULT=FAIL(1) 断言=13 失败=1` 的形状**完全一致**
   （那条被记为"未定位"，这里定案）。

   顺带修掉另一半：`verify-shell-visual.cjs` 的第一选择器写的是 `/v2\/index\.html/`，
   而该文件头部注释早写着"老布局 /v2/index.html 已搬到 src\app\index.html" ⇒
   第一选择器**永远不匹配**，实际一直靠兜底在工作。现在统一走 isAppUrl。

   口径：**只认 app 页面**，等不到就返回 null 让调用方显式判红（不静默退化成空白页）。
   ══════════════════════════════════════════════════════════════════════ */
async function waitAppPageTarget(base, opts) {
  const o = opts || {};
  const timeoutMs = o.timeoutMs == null ? 20000 : o.timeoutMs;
  const gapMs = o.gapMs == null ? 300 : o.gapMs;
  const t0 = Date.now();
  let last = [];
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(base + '/json/list', { signal: AbortSignal.timeout(2000) });
      if (r.ok) {
        last = await r.json();
        const p = (Array.isArray(last) ? last : []).find(t => t.type === 'page' && isAppUrl(t.url));
        if (p) return { page: p, targets: last, waitedMs: Date.now() - t0 };
      }
    } catch { /* 还没起来，继续等 */ }
    await new Promise(res => setTimeout(res, gapMs));
  }
  return { page: null, targets: last, waitedMs: Date.now() - t0 };
}

/** 统一的"跑工具"入口：永远带 CTB_DATA=LIB，永远用 TOOLS 里的路径 */function runToolSync(name, args, opts) {
  const { execFileSync } = require('child_process');
  const o = opts || {};
  const env = Object.assign({}, process.env, { CTB_DATA: o.data || LIB });
  try {
    const out = execFileSync(process.execPath, [tool(name), ...(args || [])], {
      encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env, cwd: REPO,
    });
    return { code: 0, out: String(out || ''), err: '' };
  } catch (e) {
    /* 门禁语义：退出码 1 = 有未通过项，stdout 仍是完好 JSON，必须当成功返回 */
    return { code: e.status == null ? -1 : e.status, out: String(e.stdout || ''), err: String(e.stderr || '') };
  }
}

/* ══════════════════════════════════════════════════════════════════════
   测试自带服务端（2026-10-23）
   为什么：界面类测试原先要求"本机 7187 有个服务端在跑"。但那台服务端
   可能是**用户正在用的冻结区老程序**（实测 7187 上就是冻结区旧库自己的 _服务端.mjs，
   提供的是老前端）——测试连上去必然对不上，还会把"用户的服务在不在"变成测试前提。
   现在：测试自己起一个实例、自己挑空闲端口、跑完自己关掉。
   若显式给了 CTB_SRV，就尊重它（CI / 手工指定场景）。
   ══════════════════════════════════════════════════════════════════════ */
let _srv = null;

function freePort() {
  const net = require('net');
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

/** 起一个测试专用服务端；返回 { base, port, stop() } */
async function startServer(opts) {
  if (_srv) return _srv;
  const { spawn } = require('child_process');
  const o = opts || {};
  const port = o.port || await freePort();
  const proc = spawn(process.execPath, [tool('_服务端.mjs')], {
    cwd: REPO,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: Object.assign({}, process.env, { CTB_PORT: String(port), CTB_DATA: o.data || LIB }),
  });
  let out = '', err = '';
  proc.stdout.on('data', (d) => { out += d; });
  proc.stderr.on('data', (d) => { err += d; });

  const base = 'http://127.0.0.1:' + port;
  const t0 = Date.now();
  let up = false;
  while (Date.now() - t0 < 30000) {
    try {
      const r = await fetch(base + '/health', { signal: AbortSignal.timeout(2000) });
      if (r.ok) { up = true; break; }
    } catch { }
    await new Promise((r) => setTimeout(r, 300));
  }
  const stop = () => new Promise((resolve) => {
    try { proc.kill(); } catch { }
    setTimeout(resolve, 200);
  });
  if (!up) {
    await stop();
    throw new Error('[测试环境] 测试服务端 30s 内没起来（port=' + port + '）\n' + out.slice(-400) + err.slice(-400));
  }
  _srv = { base, port, stop, proc, getOut: () => out, getErr: () => err };
  return _srv;
}

/** 有 CTB_SRV 就返回它，否则起一个（惰性） */
async function serverBase() {
  if (process.env.CTB_SRV) return process.env.CTB_SRV;
  const s = await startServer();
  return s.base;
}

/* ---------- 库遍历（2026-11-07 新增） ----------
 * 起因：库结构从「<学生>/<学科>/<卡目录>」迁移过来之后，一批测试仍按老结构（或硬编码
 * 旧学生名）取卡，直接 ENOENT / 取到空集 ⇒ 整段断言连锁红。
 * 这里给出**唯一一份**遍历实现：认两种索引形状（扁平 items / subjects 分组），
 * 返回 {student, subject, item, dirAbs, key}，调用方不再自己拼路径。 */
function eachCard(libDir, fn) {
  const base = libDir || LIB;
  for (const rel of findIndexes(base)) {
    const abs = path.join(base, rel);
    let j; try { j = JSON.parse(fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, '')); } catch { continue; }
    const student = j.student || (path.basename(path.dirname(abs)) || '?');
    const dirBase = path.dirname(abs);
    if (Array.isArray(j.items)) {
      for (const it of j.items) fn({ student, subject: j.subject || '', item: it, dirAbs: path.join(dirBase, it.dir || it.id || ''), key: student + '|' + it.id });
    }
    if (j.subjects && typeof j.subjects === 'object') {
      for (const [sub, v] of Object.entries(j.subjects)) {
        for (const it of (v.items || [])) fn({ student, subject: sub, item: it, dirAbs: path.join(dirBase, sub, it.dir || it.id || ''), key: student + '|' + it.id });
      }
    }
  }
}
/** 库里第一个有卡的学生（不写死名字——学生名会变） */
function firstStudentWithCards(libDir) {
  const seen = new Map();
  eachCard(libDir, c => { seen.set(c.student, (seen.get(c.student) || 0) + 1); });
  for (const [s, n] of seen) if (n > 0) return s;
  return null;
}
/** 按前缀取某学生的卡（prefix 形如 'M'） */
function cardsOfStudent(libDir, student, prefix) {
  const out = [];
  eachCard(libDir, c => {
    if (c.student !== student) return;
    if (prefix && !String(c.item.id || '').startsWith(prefix)) return;
    out.push(c);
  });
  return out;
}

module.exports = {
  REPO, TOOLS, LIB, LIB_SOURCE, isFrozen, findIndexes,
  /* ★ 2026-11-23（审计 T-01 · P1）：把"这份库是不是本进程自建的临时夹具"暴露给门禁入口。
     背景：Node 的 exit 监听按**注册顺序**跑 —— 本文件第 546 行的 cleanupTempDirs
     注册在先、run.mjs 的 checkLibZeroWrite 注册在后 ⇒ 退出时**先删库、后对账**，
     物化夹具（gn-synthlib-*）被删光后零写入断言把每个文件都报成"凭空消失"（假红）。
     消费方（run.mjs）据此跳过对临时夹具的零写入对账 —— 夹具本来就是一次性的，
     真库（非本进程自建）仍全额对账。 */
   isProcessOwnedFixture: () => !!(LIB_MATERIALIZED_HERE && path.resolve(LIB).toLowerCase().startsWith(path.resolve(path.join(os.tmpdir(), 'gn-synthlib-')).toLowerCase())),
  eachCard, firstStudentWithCards, cardsOfStudent,
  lib, tool, makeTempLib, runToolSync,
  /* ★ 2026-11-03（批次 2）：隔离树复制 —— 把工具**及其相对 import 的传递闭包**一起搬走，
     免得"新增一个兄弟模块"就让别人的对照实例 ERR_MODULE_NOT_FOUND（已踩两次）。 */
  toolDeps, copyToolDeps,
  /* 临时夹具的登记 / 清扫（2026-11-02 批次0尾项）：TMP_PREFIXES 供测试对拍前缀表 */
   registerTempDir, allocTempDir, cleanupTempDirs, sweepStaleTempDirs, devShellUsesDir, TMP_PREFIXES, TMP_STALE_MS,
  /* 写盘准入（E01）：三种形态共用 writeGuard 一个判据 */
  writeGuard, assertWritableLib, guardWriteTest, backupRotationAllowed,
  /* 语义等价（E02）：纯函数，可被 neg-semantic-equivalence.cjs 直接对拍 */
  semanticallyEqual, canonValue, SEM_EXCEPTIONS,
  /* verify-deploy 退出码（E03）：两个调用方的唯一判据 */
  VERIFY_DEPLOY_CODES, VERIFY_DEPLOY_MEANING, classifyVerifyDeploy,
  startServer, serverBase, freePort,
  isAppUrl, isFileAppUrl, waitAppPageTarget,
  describe: () => '仓库=' + REPO + '　库=' + LIB + '（来源=' + LIB_SOURCE + '）',
};
