#!/usr/bin/env node
/**
 * 拾光小册 · 状态生成器（_状态.json 的唯一生产者）
 *
 * 原先是 PowerShell 那 1880 行 `_生成首页.ps1` 的一部分；本工具只做界面真正需要的那件事：
 *   「把库里的 _索引.json + 各门禁工具的判定 + 待办台账，拼成一份 _状态.json」
 * 不做：首页 HTML 渲染、组卷、复习落库（那些各有人做）。
 *
 * 单一实现原则（本仓铁律）：门禁判定**绝不在这里重写**，一律调现有工具的 --json 机器通道：
 *   · 盲解指纹新鲜度 ← `_盲解复核.mjs 门禁 --json` 的 .cards
 *   · 组卷准入       ← `_标记复习.mjs 准入 --json` 的 .admit
 *   · 配图状态       ← `_配图门禁.mjs 清单 --json`（扁平字典）
 *   · 待办台账       ← `_待确认.mjs 门禁 --json`
 * 任何一个通道失败都**响亮失败**，绝不静默产出"看起来一切正常"的空状态包
 * （这正是 2026-10-10 那次「门禁看着在、实际永远放行」的同族事故）。
 *
 * 用法：
 *   node 生成状态.mjs                  # 写 <库根>\_状态.json
 *   node 生成状态.mjs --data <库目录>   # 指定库
 *   node 生成状态.mjs --out -          # 输出到 stdout，不写盘
 *   node 生成状态.mjs --quiet          # 只报错，不报进度
 */
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { libraryRoot, toolPath } from './_库根.mjs';
import { writeJsonAtomic, acquireLibLock } from './_安全写.mjs';
import { resolver, encRel } from './_原图寻址.mjs';
/* ★ 2026-11-04（M1·实测）：参数解析改走**唯一实现** `_参数.mjs`。 */
import { parseArgs, COMMON_VALUE_FLAGS } from './_参数.mjs';
/* ★ 2026-12-01（T6 判据收敛）：题库发现的**唯一真源**（含「作业/假期」跳过 + 深度档位）。 */
import { indexFiles as libIndexFiles, MAX_DEPTH_2 } from './_题库发现.mjs';
/* ★ 2026-12-01（T3）：子进程 timeout 档位（门禁 180s）。 */
import { TIMEOUT } from './_子进程超时.mjs';
/* ★ 2026-11-14（异议桥）：卡上未裁决的红字异议 → 待办工作台派生条目（不落盘，随状态包走）。 */
import { deriveConflictTodos } from './_异议桥.mjs';
import { scanReviewQueue } from './_复核队列.mjs';
/* ★ 2026-12-10（组卷难度按 ability 动态）：按学科能力的**只读预览**（零写盘）。
   老库（有 reviews/ability 但还没建 `eloState`）靠它现算；已建过的直接读索引里的派生字段。 */
import { abilityBySubjectPreview } from './_难度.mjs';
import { refreshFsrsShadow } from './_FSRS影子评估.mjs';

const argv = process.argv.slice(2);
/* ★ 2026-11-04（M1·实测）：参数解析改走**唯一实现** `_参数.mjs`。
   本工具**没有动作名**（argv[0] 永远是 flag），故 `start: 0`（不预留动作槽）。
   已知带值 flag **无条件消费下一个参数**（哪怕它长得像 flag）。 */
const { opt } = parseArgs(argv, {
  valueFlags: [
    ...COMMON_VALUE_FLAGS,
    // 本工具专属的带值 flag（**布尔开关不要列进来**：quiet 是开关）
  ],
  start: 0,
});
/* 取值语义与改前 `valOf` 一致：给了 flag 但没给值 ⇒ 回落默认值（不是 `true`）。 */
const valOf = (k, d) => { const v = opt[k]; return (v === undefined || v === true) ? d : v; };
const QUIET = !!opt.quiet;
const OUT = valOf('out', null);
const log = (...a) => { if (!QUIET) console.error(...a); };

/* --data 走环境变量同一条路：_库根.mjs 已经实现了优先级，不另开一套 */
const explicitData = valOf('data', null);
if (explicitData) process.env.CTB_DATA = path.resolve(explicitData);

const ROOT = libraryRoot();
const STATE_FILE = path.join(ROOT, '_状态.json');
log('[生成状态] 库根=' + ROOT);

/* ══════════════ 1) 找一个学生一册 / 一学生一学科一册的索引 ══════════════ */

/* ★ 2026-12-01（T6 判据收敛）：索引发现改为 import `_题库发现.mjs` 的 `indexFiles`
   —— 原先这里是**第三份** `findIndexes` 实现（有 `SKIP_DIR` 名单但**缺「作业/假期」跳过**），
   于是状态包会把 `作业`/`假期` 目录下的卡也收进来，而其它工具扫不到 ⇒ **两边分母不同**
   （真库实测这类目录有 6 个，形如 `<学生>\原卷\<批次名含"作业">`）。
   ⚠ **深度语义必须保持「最多 2 层」**：旧 `findIndexes(base, 2)` 只认
   `库根\<学生>\_索引.json` 与 `库根\<学生>\<学科>\_索引.json`；
   而 `_题库发现.mjs` 的 `indexFiles` 原本是**无限深度** ⇒ 直接换会扩大扫描范围。
   现在 `_题库发现.mjs` 新增了 `maxDepth` 参数（口径已用实测对拍校准，见该文件注释），
   这里传 `MAX_DEPTH_2` 显式保留原语义。 */

/* ══════════════ 1.5) 取库写锁（★ 2026-10-31 codex A03，已实测复现）══════════════
 * 缺陷：生成器**从不取锁**。它与 CLI 写入并发时会出现"跨事务拼接的快照"：
 *   ① 生成器读旧 `_索引.json`（reviewCount=0）；
 *   ② CLI 拿到锁，完成批改事务（索引 reviewCount=1、台账 status=已批改）；
 *   ③ 生成器继续读台账（已是"已批改"）并写出 `_状态.json`
 *   ⇒ 同一份状态包里"试卷已批改"与"卡片还没复习"并存（实测：snapshotReview=0 + paperStatus=graded）。
 * 影响：`_状态.json` 虽是派生缓存，却是**界面唯一读的东西** —— 用户会看到自相矛盾的报表，
 *   而且下次重建前一直是错的（不是"慢一拍"，是"两份真源各取一半"）。
 * 修法：在**发现索引快照成员及第一次读真源之前**取库写锁，持有到进程退出（含异常/提前 exit 路径）。
 *   子进程（四个门禁通道）靠 `_安全写.mjs` 的 token 继承机制直接放行，不会自死锁。
 *   注意：`--out -`（只输出到 stdout）是纯读，不取锁，避免阻塞只读调用。
 *   ⚠ 释放必须挂 `exit` 钩子：本文件有多处 `process.exit()`，`finally` 对它是无效的。
 * 判据：tests\neg-state-gen-mixed-snapshot.cjs（阴性自证：把锁摘掉必红）。 */
let releaseLibLock = null;
if (OUT !== '-') {
  releaseLibLock = acquireLibLock(ROOT, { label: '生成状态' });
  process.on('exit', () => { try { if (releaseLibLock) releaseLibLock(); } catch (e) { } });
}

/* 索引发现本身也定义了这次状态快照包含哪些学生/学科。若在取锁前枚举目录，
   写事务锁内新增索引后，本生成器虽能从准入通道读到新卡，却仍按旧文件列表拼 data，
   会生成漏学生但门禁含该卡的不一致状态包。深度与排除规则沿用唯一实现。 */
/** 从某个起点递归找 `_索引.json`，最多 2 层（库根\学生、库根\学生\学科） */
const indexFiles = libIndexFiles(ROOT, [], MAX_DEPTH_2).sort();
if (!indexFiles.length) log('[生成状态] 库里没有 _索引.json');

/* ★ 2026-12-10：组卷台账**必须在取锁之后**读。
   按学科能力（`_难度.mjs::abilityBySubjectPreview`）要拿 legacy 历史评分当依据，
   而 legacy 的主要来源就是组卷台账的 `results`。此前这份预读位于 acquireLibLock
   之前，生成器等待别的写事务时会先拿到旧台账，随后在锁内拿到新索引，形成混合快照。
   第 4 节那份解析照旧保留（它还要建 `papers` 给界面）；这里只是**同一份文件的一次额外只读解析**。
   `--out -` 是明确的无锁只读模式，因此该模式仍允许在无锁条件下读取。
   ⚠ 读失败一律给 `null`（和原图台账同一个处理：交给 dataHealth 报红，不让生成器挂死）。 */
let PAPER_LEDGER = null;
try {
  const lf = path.join(ROOT, '_组卷台账.json');
  if (fs.existsSync(lf)) PAPER_LEDGER = readJson(lf);
} catch { PAPER_LEDGER = null; }

/* ══════════════ 2) 索引 → data[]（一个学生一项，一个学科一项） ══════════════ */

function readJson(p) {
  let t = fs.readFileSync(p, 'utf8');
  if (t.charCodeAt(0) === 0xFEFF) t = t.slice(1);        // 剥 BOM：带 BOM 的 JSON.parse 必抛
  return JSON.parse(t);
}

/** 卡片目录相对库根的路径 → 界面用的百分号编码资产路径 */
const enc = encRel;   /* 编码口径的唯一实现已搬到 _原图寻址.encRel（2026-11-01）；
                         这里保留别名，避免动 20+ 处调用点，也避免两份实现在下次改动时漂移 */

/* ══════════════ 原卷溯源台账（_原卷台账.json）══════════════
 * ★ 2026-10-23 补：**换生成器时漏掉的一整块**。
 *   老 PowerShell 生成器（_生成首页.ps1）会把 `_原卷台账.json` 的每条记录并进对应卡的
 *   origPage / origBox / origImport / origBy 四个字段，界面的「🗂 整页原卷 / 红框对准 / 📥 原件」
 *   全靠它们。本生成器初版把这四个字段**硬写成 null** ⇒ 用 Node 生成器重建状态包后，
 *   整库 409 张「有整页原卷」的卡全部变成「未定位」（实测 e2e-ui：整页原卷定位率 0/419、灯箱全废）。
 *   冻结区当时没暴露，是因为它盘上那份 _状态.json 还是老生成器的产物（_genBy=undefined），
 *   测试读到的是旧文件而不是新生成器的输出 —— 换库重建状态包才把问题照出来。
 *   现在按台账把四个字段并回去；台账缺失/解析失败要显式记进 dataHealth，不许静默当"没有原卷"。 */
let ORIG = {};
try {
  const p = path.join(ROOT, '_原卷台账.json');
  if (fs.existsSync(p)) {
    const L = readJson(p);
    ORIG = (L && L.cards && typeof L.cards === 'object') ? L.cards : {};
  }
} catch (e) {
  ORIG = null;   // 交给 dataHealth 报红
}

/* ══════════════ 原图兜底寻址（2026-10-31）══════════════
 * 台账记的是**路径字符串**。路径会被改名、被搬、被清空（收件箱清空就是）。
 * 这里把路径解析成"当前真正能用的路径"：
 *   · 原路径还在 → 直接用（零 IO，行为与从前完全一致）
 *   · 原路径没了 → 用 `_原图台账.json` 的反查表换成 sha，再从 `_原图\`
 *     里找到**字节完全相同**的那一份（内容寻址库里它永不被改写 ⇒ 不会认错）
 *   · 都没有 → null（真的断了，如实报 lost，不静默）
 * 副作用：`pageVia`/`impVia` 记下每次解析走的是哪条路，供界面提示与门禁判红用。 */
const ORIG_RESOLVER = resolver();
let pageVia = null, impVia = null;
function resolveOrig(rel) {
  const r = ORIG_RESOLVER.resolve(rel);
  return r ? r.path : null;
}
/** 取路径 + 记录走法（一处解析，两处用：page 与 import） */
function resolveOrigWithVia(rel) {
  const r = ORIG_RESOLVER.resolve(rel);
  return { path: r ? r.path : null, via: r ? r.via : null };
}

function cardsOf(idx, idxDir, subjectName) {
  /* 两种索引形态：
     ① 多学科：{student, grade, subjects:{ 数学:{items:[]}, … }}   文件在  <库根>\<小名>\_索引.json
     ② 单学科：{student, grade, subject:'数学', items:[] }         文件在  <库根>\<小名>\<学科>\_索引.json
     卡目录位置两者一致：<库根>\<小名>\<学科>\<dir>\（目录名不是身份，见 docs\数据区规范.md N1） */
  const multi = idx.subjects && typeof idx.subjects === 'object' && !Array.isArray(idx.subjects);
  const subj = subjectName || idx.subject;
  const items = multi ? ((idx.subjects[subj] || {}).items || []) : (idx.items || []);
  const baseRel = multi ? path.relative(ROOT, path.join(idxDir, subj))
    : path.relative(ROOT, idxDir);
  const stu = idx.student || '';

  return items.map((c) => {
    const cardDirRel = path.join(baseRel, c.dir || c.id || '');
    /* 派生字段：老生成器算的，界面直接用。
       img = 原卷截图（照片即题面就是靠它）；stem/stemHtml/fig 是加工过的题干，本卡还没有。 */
    const imgAbs = path.join(ROOT, cardDirRel, '原卷截图.jpg');
    const mdAbs = path.join(ROOT, cardDirRel, '错题记录.md');
    const stemAbs = path.join(ROOT, cardDirRel, '题干.jpg');
    const stemHtmlAbs = path.join(ROOT, cardDirRel, '题干.html');
    /* fig 资产两个真名（2026-11-22，M0070 报障）：入库器 cropFigure 裁出的叫「题图.jpg」
       （_录题入库.mjs:1215-1227，配图门禁 FIG_ASSETS 也只认 题图.jpg/题干.jpg），
       「配图.svg」只剩 fixtures\库-形状 在用（喂 F-58 fig 兜底的 e2e）。
       原先只探测 配图.svg ⇒ 全库 0 命中，jpg 图卡的 fig 恒为 null，前端兜底永不触发。
       探测顺序：题图.jpg 优先（现行契约），配图.svg 兜底（兼容 fixture 与历史资产）。 */
    const figJpgAbs = path.join(ROOT, cardDirRel, '题图.jpg');
    const figAbs = path.join(ROOT, cardDirRel, '配图.svg');

    const o = Object.assign({}, c);
    delete o.dir;
    o.id = c.id;
    o.cardDir = enc(cardDirRel);
    o.img = fs.existsSync(imgAbs) ? enc(path.join(cardDirRel, '原卷截图.jpg')) : null;
    o.md = fs.existsSync(mdAbs) ? enc(path.join(cardDirRel, '错题记录.md')) : null;
    o.stem = fs.existsSync(stemAbs) ? enc(path.join(cardDirRel, '题干.jpg')) : null;
    o.stemHtml = fs.existsSync(stemHtmlAbs) ? fs.readFileSync(stemHtmlAbs, 'utf8').replace(/^\uFEFF/, '') : '';
    const figJpg = fs.existsSync(figJpgAbs);
    const figSvg = fs.existsSync(figAbs);
    o.fig = figJpg ? enc(path.join(cardDirRel, '题图.jpg'))
      : figSvg ? enc(path.join(cardDirRel, '配图.svg')) : null;
    /* 原卷溯源四字段：**从 _原卷台账.json 并回来**（不是 null）。
       台账键是「学生|卡号」；page=整页原卷、box=归一化红框、import=原件、by=定位方式。
       ⚠ 路径口径与老生成器一致：**百分号编码**（前端拿 decodeURIComponent 还原后再取图；
         写成原文也能显示，但会与历史状态包/断言口径不一致，实测会假红）。
       ★ 2026-10-31：加了**兜底寻址**（`_原图寻址.mjs`）。
         台账里记的是**路径字符串**，而路径会被改名/被搬/被清空（收件箱清空就是这种情况）。
         原路径还在 ⇒ 行为与从前完全一致（零 IO）；原路径没了 ⇒ 用保全库的反查表把
         路径换成 sha，再从 `_原图\` 里找到**字节完全相同**的那一份。
         ⇒ **清空收件箱不会让卡片断链**，而台账一个字节都不用改。 */
    const og = (ORIG && ORIG[stu + '|' + c.id]) || null;
    o.pdf = null;
    /* 兜底寻址：只在原路径失效时才去找（常态零成本） */
    const rp = og && og.page ? resolveOrigWithVia(og.page) : null;
    const ri = og && og.import ? resolveOrigWithVia(og.import) : null;
    /* ⚠ 这两行原本是 `rp ? rp.via : null`（同一个真值判据家族的最后一处，2026-11-03 一并对齐）。
       语义不变（rp 真值但 via 为 null 时，两种写法都给 null）；对齐的意义是：
       该函数里**再没有**"用真值判一个可能 `path:null` 的对象"的**代码**写法
       （`grep -n 'rp ?' 生成状态.mjs` 只会命中注释，不再命中代码）。
       另注：pageVia/impVia 目前**赋了值但全仓无人读**（第 129 行注释说"供界面提示与门禁判红用"，
       与事实不符）—— 属"死声明 + 注释不实"，本任务只做口径对齐，是否删/接线留给后续单独立项。 */
    pageVia = (rp && rp.via) ? rp.via : null;
    impVia = (ri && ri.via) ? ri.via : null;
    /* ⚠ 下面四行**不能**写成 `rp ? enc(String(rp.path)) : null`（2026-11-03 task-15 修）：
       `resolveOrigWithVia` 在"解析过、但拿不到路径"时返回 `{path:null, via:null}` —— 一个**真值对象**
       （歧义 fail-closed、或保全库里也没有匹配内容）。用真值判就会走到 `enc(String(null))`
       = 字符串 `"null"` 落进状态包；而消费侧 `model.js:895` 是 `c.origPage ? H.relPath(c.origPage) : null`，
       字符串 `"null"` **判真** ⇒ 这张卡被当成"**有**整页原卷"（界面去取一张不存在的图 = 破图），
       而不是"未定位"。所以一律按"**真有路径**"判。
       为什么不去改 `resolveOrigWithVia` 让它直接返回 null：那样这四行的判据就永远为真，
       `tests\neg-orig-fallback.cjs` §6 的阴性对照（把这四行改回 `rp ? …` ⇒ 必须变红）会**失效** ——
       缺陷必须仍然**构造得出来**，判据才算有牙齿。 */
    o.origPage = (rp && rp.path) ? enc(String(rp.path)) : null;
    o.origBox = og && og.box ? og.box : null;
    o.origImport = (ri && ri.path) ? enc(String(ri.path)) : null;
    o.origBy = og && og.by ? og.by : null;
    /* ★ 2026-11-03（批次 4「原图并排显示 + 区域高亮」）：把**区域**也递给界面。
       之前只有 `origBox`（那一小块红框），界面画不出"角色分层"（错误位置/公共条件/配图）。
       口径与 `docs\区域契约.md` 一致：`regions[]` 原样透传（归一化 0~1 + `pageSha` + `imgW/imgH`），
       **磁盘旧值一律不改**、这里也不做换算（换算的唯一实现是前端 `normToPx`）。
       为什么原样透传而不是挑字段：多一个字段前端不认识时它自己忽略，少一个字段界面就得猜 —— 猜必错。 */
    o.origRegions = Array.isArray(og && og.regions) ? og.regions : null;
    /* 溯源状态：'direct'=原路径还在；'store'=原路径没了、从保全库按内容找回；
       'lost'=解析过但找不回（保全库里也没有 / 歧义 fail-closed）；null=台账里根本没这个字段。
       取值集合 {direct, store, lost} 与 `docs\原图保全.md`、`_状态刷新.mjs:122` **同一个词、同一语义**
       （'lost' 不是"没解析过"，是"解析过、确实找不回"，两份写入方必须一致）。
       ⚠ 同样不能写成 `rp ? rp.via : 'lost'`：rp 真值但 `via` 为 null 时会写出 `null`，
       与 `_状态刷新.mjs` 的 `'lost'` 漂移（两份实现必然漂移，本仓 L-286 家族）。 */
    o.origResolve = (og && og.page) ? ((rp && rp.via) ? rp.via : 'lost') : null;
    o.origImportResolve = (og && og.import) ? ((ri && ri.via) ? ri.via : 'lost') : null;
    /* 复习/盲解字段给默认值：老索引里可能整体缺这些键，界面读到 undefined 会显示怪东西 */
    o.reviews = Array.isArray(c.reviews) ? c.reviews : [];
    o.reviewStatus = c.reviewStatus || '未复习';
    o.reviewCount = c.reviewCount || 0;
    o.passStreak = c.passStreak || 0;
    o.lastReviewedAt = c.lastReviewedAt || '';
    o.nextDue = c.nextDue || '';
    o.masteredAt = c.masteredAt === undefined ? null : c.masteredAt;
    o.status = c.status || '在册';
    o.blindStatus = c.blindStatus || '未盲解';
    /* ★ 2026-12-10（组卷难度按 ability 动态）：把卡上的 Elo 难度估计**发到状态包**。
       改前 `_难度.mjs` 算出的 `elo` 只写进索引、`生成状态` 不往外给、前端零引用 ⇒
       "按孩子水平组卷"实际上没有任何依据（组卷只看人工三档 `difficulty`）。
       这里只做透传，不改语义：没有 elo（从未判过分的卡）就发 `null`，
       前端据此回落到人工三档先验（与 `_难度.mjs` 的 `initialEloOf` 同表，见 neg-paper-ability-pick）。 */
    o.elo = Number.isFinite(c.elo) ? c.elo : null;
    return o;
  });
}

const byStudent = new Map();
for (const f of indexFiles) {
  const idx = readJson(f);
  const idxDir = path.dirname(f);
  const student = idx.student || path.basename(idxDir);
  const multi = idx.subjects && typeof idx.subjects === 'object' && !Array.isArray(idx.subjects);
  const subjNames = multi ? Object.keys(idx.subjects) : [idx.subject || path.basename(idxDir)];

  if (!byStudent.has(student)) {
    byStudent.set(student, { name: student, grade: idx.grade || '', subjects: [] });
  }
  const bucket = byStudent.get(student);
  if (!bucket.grade && idx.grade) bucket.grade = idx.grade;
  /* ★ 2026-12-10：按学科的能力估计（`_难度.mjs` 的派生字段，纯读，丢了可重算）。
     口径与 `ability` 并列而不是替换它 —— 老消费方一个都不用改。 */
  /* ① 索引里已有派生字段就用它（工具判分时 `replayElo` 写下的）；
     ② 没有（老库 / 还没跑过判分）就用**只读预览**现算 —— 这正是真库当前形态：
        有 reviews、有 ability，但 `eloState` 还没建 ⇒ 不现算的话这一维等于没做。 */
  const abilities = (idx && idx.abilityBySubject && typeof idx.abilityBySubject === 'object' && !Array.isArray(idx.abilityBySubject))
    ? idx.abilityBySubject
    /* 台账在第 4 节才解析（且那时才建 papers），这里用 `PAPER_LEDGER`（第 2 节之前先读出来的那份）：
       legacy 历史评分要靠它识别 —— 不传的话老库只能凭 reviews 认，会少认一批旧评分。 */
    : abilityBySubjectPreview(idx, PAPER_LEDGER);
  if (abilities) bucket.abilities = Object.assign(bucket.abilities || {}, abilities);
  if (Number.isFinite(idx && idx.ability)) bucket.ability = idx.ability;

  for (const sn of subjNames) {
    const items = cardsOf(idx, idxDir, multi ? sn : null);
    if (!items.length) continue;
    /* 同名学科若已被另一个索引文件填过（多册分开存），追加而不是覆盖 */
    const exist = bucket.subjects.find((s) => s.name === sn);
    const dirRel = multi ? path.relative(ROOT, idxDir) : path.relative(ROOT, idxDir);
    if (exist) exist.items = exist.items.concat(items);
    else bucket.subjects.push({ name: sn, dir: dirRel, items: items });
  }
}

const data = Array.from(byStudent.values());
const totalCards = data.reduce((n, s) => n + s.subjects.reduce((m, x) => m + x.items.length, 0), 0);
log('[生成状态] 学生 ' + data.length + ' 个，学科 ' + data.reduce((n, s) => n + s.subjects.length, 0) + ' 个，卡 ' + totalCards + ' 张');

/* ══════════════ 3) 四个门禁通道（失败就响亮失败） ══════════════ */

function runChannel(tool, args, label) {
  const abs = toolPath(tool);
  if (!fs.existsSync(abs)) throw new Error('缺少工具 ' + tool + '（' + label + ' 取不到判据）');
  let stdout = '';
  try {
    /* ★ 2026-12-01（T3）：加 **timeout** —— 门禁子进程卡住 = 生成器永久挂死
       （而生成器是服务端 `POST /api/state` 与 `--refresh` 的必经之路）。
       超时抛 ETIMEDOUT ⇒ 下面 catch 走"stdout 为空 ⇒ 抛出去"的分支 ⇒ **响亮失败**。 */
    stdout = execFileSync(process.execPath, [abs, ...args],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: TIMEOUT.GATE, env: Object.assign({}, process.env, { CTB_DATA: ROOT }) });
  } catch (e) {
    /* 门禁语义：退出码 1 = 有未通过项，但 stdout 仍是完好 JSON —— 必须当成功解析 */
    stdout = String(e.stdout || '');
    if (!stdout.trim()) {
      if (e && (e.code === 'ETIMEDOUT' || /timed out/i.test(String(e.message || '')))) {
        throw new Error(label + ' 通道超时（' + TIMEOUT.GATE + 'ms）：' + tool + ' ' + args.join(' ') + ' —— 状态包未刷新，界面可能仍是旧数据');
      }
      throw new Error(label + ' 通道失败（' + tool + ' ' + args.join(' ') + '）：' + String(e.message || e).slice(0, 300));
    }
  }
  const a = stdout.indexOf('{'), b = stdout.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error(label + ' 通道输出不含 JSON：' + stdout.slice(0, 200));
  return JSON.parse(stdout.slice(a, b + 1));
}

const blind = runChannel('_盲解复核.mjs', ['门禁', '--json'], '盲解指纹');
let pend = runChannel('_待确认.mjs', ['门禁', '--json'], '待办台账');
const fig = runChannel('_配图门禁.mjs', ['清单', '--json'], '配图状态');
const admit = runChannel('_标记复习.mjs', ['准入', '--json'], '组卷准入');

/* ★ 2026-11-14（异议桥）：把卡上未裁决的红字异议合成**派生**待办条目，与台账真条目合并。
   为什么在这里而不是 `_待确认.mjs`：异议事实住在卡上（`_索引.json`），台账工具不该越界读它；
   为什么派生而不是写台账：裁决后条目随状态包重建自动消失 = 自动办结，没有第二份事实要对账。
   条目带 `derived:true`，前端据此不渲染"确认办结/作废"（那会写 T 台账、必失败）。 */
const conflictTodos = deriveConflictTodos(ROOT);
if (conflictTodos.length) {
  const pendItems = (pend && Array.isArray(pend.items)) ? pend.items : [];
  pend = Object.assign({}, pend, {
    items: pendItems.concat(conflictTodos),
    open: (pend && Number.isFinite(pend.open) ? pend.open : pendItems.length) + conflictTodos.length,
    byAsk: Object.assign({}, (pend && pend.byAsk) || {}, (() => {
      const g = {};
      for (const t of conflictTodos) g[t.askWho] = (g[t.askWho] || 0) + 1;
      for (const k of Object.keys(g)) g[k] = (g[k] || 0) + (((pend && pend.byAsk) || {})[k] || 0);
      return g;
    })()),
  });
  log('[生成状态] 红字异议派生待办 ' + conflictTodos.length + ' 条（裁决后自动消失）');
}

/* 三个分区必须是"扁平字典"，不能把信封原样灌进去
   （2026-10-10 修过一次的同族 bug：灌信封 ⇒ 前端查不到任何卡 ⇒ 门禁整体放行） */
const blindFresh = (blind && blind.cards && typeof blind.cards === 'object') ? blind.cards : {};
const figState = (fig && typeof fig === 'object' && !('ok' in fig && 'checked' in fig)) ? fig : {};
const admitMap = (admit && admit.admit && typeof admit.admit === 'object') ? admit.admit : {};

/* 解包失败要显式报红，不能按空表静默跑（v2 的 dataHealth 就是为这个存在的） */
const dataHealth = {
  blindFresh: (blind && typeof blind.cards === 'object') ? 'ok' : '盲解门禁输出缺 .cards',
  figState: 'ok',
  admit: (admit && typeof admit.admit === 'object') ? 'ok' : '准入输出缺 .admit',
  pending: (pend && Array.isArray(pend.items)) ? 'ok' : '待办门禁输出缺 .items',
};
/* 原卷溯源台账：读不到就显式降级（否则界面会显示"全部未定位"，看着像数据丢了）
 *
 * ⚠ 2026-10-27 修（用户拿发布包在干净电脑上首次启动，第一眼就是一条红条）：
 *   判据原先是"台账没内容就报降级"，于是**全新空库必然报红** —— 刚解压、还没录过一道题，
 *   当然没有 _原卷台账.json。用户看到的是「数据源读取降级 / 门禁处于放行态」，
 *   以为是数据坏了，实际是**还没开始用**。
 *   降级的定义是「本该有、却读不到」，所以门槛必须挂在**有没有卡**上：
 *     · 库里有卡 + 台账缺失 ⇒ 真降级（溯源链断了，界面会显示全部未定位）
 *     · 库里有卡 + 台账解析失败 ⇒ 真降级（文件坏了）
 *     · 库里没卡 ⇒ 正常（new install），不报
 *   解析失败这一条不看卡数：文件存在却解析不了，任何时候都是问题。 */
const totalCardsNow = data.reduce((n, s) => n + s.subjects.reduce((m, x) => m + x.items.length, 0), 0);
if (ORIG === null) dataHealth.origPage = '_原卷台账.json 解析失败';
else if (!Object.keys(ORIG).length && totalCardsNow > 0) dataHealth.origPage = '缺 _原卷台账.json（原卷溯源不可用）';

/* ══════════════ 4) 组卷台账 → papers[] ══════════════ */

let papers = [];
const ledgerFile = path.join(ROOT, '_组卷台账.json');
if (fs.existsSync(ledgerFile)) {
  try {
    const L = readJson(ledgerFile);
    const arr = Array.isArray(L) ? L : (L.papers || L.batches || []);
    papers = arr.map((b) => ({
      paperId: b.paperId || b.id, date: b.date, student: b.student, subject: b.subject,
      title: b.title, items: b.items || [], status: b.status, results: b.results || [],
      gradedAt: b.gradedAt || null, source: b.source || null, note: b.note || null,
    }));
  } catch (e) {
    dataHealth.papers = '组卷台账解析失败：' + String(e.message).slice(0, 120);
  }
}

/* ══════════════ 5) 组装并写盘 ══════════════ */

let reviewQueue = { items: [], summary: {} };
try { reviewQueue = scanReviewQueue(ROOT); }
catch (e) {
  reviewQueue = { ok: false, items: [], summary: {} };
  dataHealth.reviewQueue = '快录复核队列读取失败，请重试或检查任务记录';
}

/* 影子结果是独立派生缓存，正式源不变；普通重建已持库锁，stdout模式只算不写。
   失败显式展示错误，不回退到旧文件冒充本次评估，也不影响复习准入。 */
let fsrsShadow;
try {
  const now = new Date();
  const day = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
  const report = refreshFsrsShadow(ROOT, { today: day, write: OUT !== '-' });
  fsrsShadow = { ok: true, schemaVersion: report.schemaVersion, algorithmVersion: report.algorithmVersion,
    eventVersion: report.eventVersion, generatedOn: report.generatedOn, sourceFingerprint: report.sourceFingerprint,
    source: report.source, summary: report.summary, metrics: report.metrics };
} catch (e) {
  fsrsShadow = { ok: false, error: String(e.message || e) };
  log('[生成状态] FSRS影子评估失败（正式排程未改）：' + fsrsShadow.error);
}

const state = {
  version: 3,
  generatedAt: new Date().toISOString(),
  data: data,
  papers: papers,
  blindFresh: blindFresh,
  pending: pend,
  figState: figState,
  dataHealth: dataHealth,
  admit: admitMap,
  reviewQueue,
  fsrsShadow,
  _pendingSrc: {},
  _genBy: '生成状态.mjs',
};

const json = JSON.stringify(state);

if (OUT === '-') {
  process.stdout.write(json);
  process.exit(0);
}

writeJsonAtomic(STATE_FILE, state, { backup: false });
const kb = (Buffer.byteLength(json, 'utf8') / 1024).toFixed(1);
log('[生成状态] 已写 ' + STATE_FILE + '（' + kb + ' KB）');
log('[生成状态] 卡 ' + totalCards + ' 张；准入可组卷 ' + (admit.can || 0) + '/' + (admit.total || 0) +
  '；待办未确认 ' + (pend.open || 0));
if (Object.values(dataHealth).some((v) => v !== 'ok')) {
  process.stderr.write('[生成状态] ⚠ 数据源降级：' + JSON.stringify(dataHealth) + '\n');
}
