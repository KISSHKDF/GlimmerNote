#!/usr/bin/env node
/**
 * 错题本 · 本机服务端（v3，2026-10-07）
 *
 * 双形态架构中的「网络通道」，同时是桌面壳的后端备胎：
 *   - 浏览器：http://127.0.0.1:7187/ 直接打开首页（运行时取数，不再是静态内嵌）
 *   - 桌面壳：WebView2 优先走 postMessage 直连；服务端不在时桌面壳自己兜底（见壳源码）
 *
 * 接口：
 *   GET  /                → 首页.html（静态）
 *   GET  /api/state       → _状态.json 原文（页面启动/刷新数据用；?section=pending 只刷 pending 分区）
 *   POST /api/state       → 触发全量重建（重跑生成器），返回新状态包
 *   POST /api/pending     → {resolves:[{id,action,answer}]} 办结落库（幂等）+ 刷 pending 分区，返回新状态包
 *   GET  /health          → 存活探针
 *   GET  /*               → 题库根目录静态文件（证据图、题干等相对 URI）
 *
 * 安全：只绑 127.0.0.1；CORS 只回显白名单来源（绝不发 `*`）；`X-Frame-Options: DENY` +
 *       CSP `frame-ancestors 'none'` 防被嵌 iframe；POST 只收 `application/json`（BUG-17 受限加固，
 *       残余风险与"为什么不直接上 token"见 docs\服务端安全边界.md §2 入口三道门 / §3 随机 token）；
 *       无独立写盘（全委托既有工具）；写操作（pending/rebuild）串行化防多会话并发互踩。
 *       `GET /api/state` **只读**：pending 分区按 `_待确认.json` 的**内容哈希**（sha1 前 16 位，
 *       与 `_状态刷新.mjs::pendingFingerprint` 同算法、同截断）判断，没变就不 spawn、不写盘（BUG-16 / R8）。
 *
 * ★ 2026-10-29 R2 安全整改（审计 H-08，两条都是审计员用**原始 socket** 独立复现的，
 *   逐字证据见 work\std-check\R2-20261029\reports\R2-C-sec.md §H-08）：
 *   ① 请求入口整体进 try/catch：改前 `new URL(req.url, …)`（连同 Origin / OPTIONS 两段）在 try
 *      **之外** ⇒ `GET //[` 这类畸形 request-target 抛 ERR_INVALID_URL，在 async handler 里就是一次
 *      **unhandled rejection** ⇒ **整个服务进程 exit=1**（审计实测 8 种 target 全部打挂；浏览器侧
 *      `new URL("http://127.0.0.1:7187//[")` 是**合法**的，pathname 正是 `//[`，所以本机网页能构造）。
 *      现在畸形 target 回 400；另加 `process.on('unhandledRejection')` 作第二道网（只记日志，不掩盖）。
 *   ② 静态文件在读盘**前**解析重解析点：改前判据是纯字符串前缀比较（`path.normalize` **不解析**
 *      NTFS junction / symlink），而 `fs.readFile` **会跟随**它 ⇒ 库内 `link → C:\Windows` 时
 *      `GET /link/win.ini` 返回 200 读出库外文件。现在对 `fs.realpathSync(abs)` 的结果**重跑**同一套判据。
 *   ③ 写操作（`POST /api/pending`、`POST /api/state`，含它们的 OPTIONS 预检）不再回显
 *      `Access-Control-Allow-Origin: null`：改前不透明源（`<iframe sandbox>` 的 Origin 就是 `null`）
 *      能穿过来源门禁 + 宽松预检 + "只收 JSON"三道，直达 doResolve 落库。读路径不变（file:// 取数仍可用）。
 *      **取舍**：file:// 页面在 server 模式下的**写**路径会被浏览器 CORS 拦下（它要 ACAO=null）；
 *      桌面壳走 postMessage 直连、`http://127.0.0.1:PORT` 同源页面都不受影响。彻底解法是给写路径加
 *      一次性 token 握手（本轮不做，属后续工作）。★ 2026-10-30 S02 已上线（见 docs\服务端安全边界.md §3）。
 *   ④ 失败必须说失败（两处原静默降级）：`doRebuild` 在"生成器成功但新状态包读不出"时不再吞异常回
 *      `ok:true`；`GET /api/state` 在读不到 `_待确认.json` 时不再静默返回过期 pending，改带
 *      `degraded` / `pendingStale` 标记。
 *
 * ★ 2026-10-30 S02/S05/S06/B01 加强（外部安全审计 4 条，每一条都先在 work\glimmer-audit-fix\_probe
 *   用独立端口 + 临时库复现过，改前行为见各行"改前实测"）：
 *   ① S02 **取消对 `Origin: null` 的信任**。`null` 不是"file:// 专用"标记，而是**所有不透明源**
 *      （攻击者页面里的 `<iframe sandbox>`）共同的字符串，HTTP 层不可区分。改前实测：
 *      `GET /api/state` 与 `GET /<库内文件>` 都 200 且回 `ACAO: null`，`POST /api/pending` 能穿过
 *      来源门禁（400 而不是 403）。现在只认"无 Origin（同源/非浏览器）"与同端口白名单，
 *      另加**每次启动的随机 token**做纵深（见 §Token 段）。取舍：file:// 直开的页面不再连服务端
 *      —— 那条路本来是桌面壳 postMessage 的活；server 模式只服务自己的同源页面。
 *   ② S05 **入口校验 Host/authority**（DNS rebinding 的服务端必要条件）。改前只看 Origin：
 *      `Host: attacker.example:PORT` 且不带 Origin 的请求一路 200（审计用原始 socket 复现）。
 *      现在只接受 127.0.0.1 / localhost（可带 `:PORT`，写了就必须等于本实例端口），其余 403 + 日志。
 *   ③ S06 **有副作用的路径统一门禁**：`POST /api/state` 改前既不校验 Content-Type 也不看来源，
 *      任何本机网页都能反复触发整库重建（分钟级、重写 1.35 MB 状态包）。现在与 `/api/pending`
 *      同口径只收 `application/json`，并且同一来源 1 秒内重复触发 → 429（已有重建在跑也 429）。
 *   ④ B01 **磁盘状态包读不出来时必须显式降级**：改前 `GET /api/state` 里刷新 `_状态.json` 的
 *      `statSync`/`readStateFile` 异常被空 `catch (e) {}` 吞掉，磁盘 JSON 写坏时继续 `200` 返回
 *      **旧内存快照**（改前实测：generatedAt 与改坏之前完全一样，响应里没有任何标记）。
 *      现在带 `degraded:'state-unreadable'` + `stateStale:true` + 原因，前端状态条能看到。
 *
 * 替换关系：本文件取代 _办结监听.mjs（计划任务 CTB-PendingSync 已改指本文件）。
 */
import http from 'http';
import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';
import os from 'os';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { libraryRoot, toolPath, TOOL_DIR, APP_ROOT, WEB_ROOT } from './_库根.mjs';
/* ★ 2026-12-01（T8）：原子写（待办包不再半截：改前是裸 writeFileSync）。 */
import { readJsonStrict, writeJsonAtomic } from './_安全写.mjs';
/* ★ 2026-11-03（批次 2 / P2-2「统一坐标系」）：pending 条目附加归一化坐标。
   换算的唯一实现在 `src\tools\_区域坐标.mjs`（契约 `docs\区域契约.md`）——**本文件不得再写第二份除法**。
   它是零副作用纯函数模块（不求值库根、不抢锁），所以服务端 import 它是安全的；
   同一段逻辑**刻意不**放在 `_待确认.mjs` 里导出：那支脚本导入期就 `libraryRoot()` + `acquireLibLock()`，
   服务端 import 它会当场抢占库锁（而服务端本来要靠 spawn 它的子命令干活）。 */
import { normEvidenceBox, evidenceAbs } from './_区域坐标.mjs';
/* ★ 2026-12-01（T5 判据收敛）：待办指纹的**唯一实现** —— `_状态刷新.mjs` 也 import 它。
   原先两边各写一份 `sha1` 前 16 位，"同算法"只靠 `docs\服务端安全边界.md:204` 的**文字**保证
   ⇒ 改一边漏另一边必然漂移（AGENTS.md 红线 8：一份事实只住一个家）。
   ⚠ 不能改成 import `_状态刷新.mjs`：那份文件导入期就 `libraryRoot()` + `acquireLibLock()`，
   服务端 import 它会当场抢占库锁（而服务端本来要靠 spawn 它的子命令干活）。
   `_待办指纹.mjs` 是**零副作用**纯模块 ⇒ 服务端 import 它安全。 */
import { pendingHash as pendingHashShared } from './_待办指纹.mjs';
/* ★ 2026-12-01（T3）：超时时**杀整棵进程树**（Windows: taskkill /T /F；其它: 进程组 kill）。
   理由：生成器会 spawn 四个门禁子进程；只杀直接子进程 ⇒ 它们变孤儿继续跑、可能继续写盘。 */
import { killProcessTree, TIMEOUT } from './_子进程超时.mjs';

/* ★ 2026-10-23 程序与数据分家：ROOT 现在是**用户库根**，不再是"本脚本所在目录"。
   兄弟工具一律用 toolPath(...)，见 _库根.mjs。 */
const ROOT = libraryRoot();
/* 端口真源（2026-10-29 R2 SC-09）：程序根 `端口.json` 的 `default` —— 与 C# 壳的
   `CTBShellV2.cs::ResolveSrvPort`（读 `AppRoot\端口.json`）**同源**；前端由壳注入
   `window.__ctbPortDefault` + hello 回执拿到同一个值。`CTB_PORT` 环境变量**优先**，
   它只为回归用例起独立实例用（`tests\_测试环境.cjs`），日常不要设。
   ⚠ "程序根"在两种布局下**不是同一个 JS 常量**，所以按候选序找：
     · 发布包：`<AppRoot>\index.html` + `<AppRoot>\tools\*.mjs` ⇒ APP_ROOT = WEB_ROOT = AppRoot；
     · 开发区：`<仓库>\src\app\index.html` + `<仓库>\src\tools\*.mjs` ⇒ WEB_ROOT = `src\app`
       （**这才等于 C# 的 AppRoot** —— 壳 exe 就在 `src\app\` 下），而 APP_ROOT = `src`。
   所以主候选是 WEB_ROOT、APP_ROOT 兜底。（照抄成 `path.join(APP_ROOT, …)` 会让开发区
   去 `src\端口.json` 找一个不存在的文件 —— 我实测过，那会让服务端起不来。）
   读不到 ⇒ **exit 2**，绝不静默回退 7187："各处各写一份默认值"正是 SC-09 这条缺陷的根因。 */
const PORT_FILE_CANDS = [path.join(WEB_ROOT, '端口.json'), path.join(APP_ROOT, '端口.json')]
  .filter((p, i, a) => a.indexOf(p) === i);
function resolvePort() {
  const env = String(process.env.CTB_PORT == null ? '' : process.env.CTB_PORT).trim();
  if (env) {
    if (!/^[0-9]{1,5}$/.test(env) || Number(env) < 1 || Number(env) > 65535) {
      console.error('[ctb-server] ✖ CTB_PORT 不是合法端口号：' + JSON.stringify(env) + '（期望 1~65535 的十进制整数）');
      process.exit(2);
    }
    return Number(env);
  }
  const tried = [];
  for (const p of PORT_FILE_CANDS) {
    if (!fs.existsSync(p)) { tried.push(p + ' —— 不存在'); continue; }
    let j;
    try { j = readJsonStrict(p, { label: '端口.json' }); }
    catch (e) { tried.push(p + ' —— 读不出：' + e.message); continue; }
    const n = Number(j && j.default);
    if (!Number.isInteger(n) || n < 1 || n > 65535) {
      tried.push(p + ' —— default 不是 1~65535 的整数：' + JSON.stringify(j && j.default));
      continue;
    }
    return n;
  }
  console.error('[ctb-server] ✖ 端口真源读不到，**拒绝启动**（不猜默认端口）：\n  ' + tried.join('\n  ') +
    '\n  修法：在程序根放一份 端口.json（形状见 src\\app\\端口.json），或用 CTB_PORT 显式指定。');
  process.exit(2);
}
/* 端口默认 7187 由 `端口.json` 提供（不再写死在这里）。`CTB_PORT` 只为回归用例起**独立实例**用：
   本文件不负责重启用户正在跑的服务端，断言必须能另起一个进程、另用一个端口。 */
const PORT = resolvePort();
const TOOL = toolPath('_待确认.mjs');
const REFRESH = toolPath('_状态刷新.mjs');
const GEN_MJS = toolPath('生成状态.mjs');
/* ★ 2026-10-23：程序文件在 AppRoot，用户数据在库根 —— 静态服务要两头都认。 */
/* 界面根 = 真有 index.html 的那个目录（包内 = AppRoot；开发区 = AppRoot\app） */
const APP = WEB_ROOT;
const STATE = path.join(ROOT, '_状态.json');
const PENDING = path.join(ROOT, '_待确认.json');

const MIME = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.mjs':'text/javascript; charset=utf-8',
  '.json':'application/json; charset=utf-8', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.png':'image/png', '.gif':'image/gif',
  '.webp':'image/webp', '.pdf':'application/pdf', '.md':'text/markdown; charset=utf-8', '.css':'text/css; charset=utf-8', '.svg':'image/svg+xml' };

/* BUG-15（2026-10-11）：裸 `JSON.parse(fs.readFileSync(p,'utf8'))` **不剥 BOM**——
   `_状态.json` 一旦被带 BOM 的通道改写一次，这里三处读取全部抛错，而两处 catch 是静默的
   （表现为 `{error:'no state'}`，看不出是 BOM）。统一走 `_安全写.mjs` 的 readJsonStrict（剥 BOM）。
   注：本文件对 `_状态.json` 是**只读**（写盘一律委托 `_状态刷新.mjs`/生成器）。 */
function readStateFile() { return readJsonStrict(STATE, { label: '_状态.json' }); }
function parseJsonText(text, what) {
  try { return JSON.parse(String(text).replace(/^\uFEFF/, '')); }
  catch (e) { throw new Error((what || 'JSON') + ' 解析失败：' + e.message); }
}

let state = null;
try { state = readStateFile(); } catch (e) { state = null; }

/* ---------- P2-2（2026-11-03）：pending 条目附加归一化坐标（**只加不改**） ----------
   为什么要在这里补一次：`_状态.json` 的 pending 分区可能是**旧版** `_待确认.mjs` 写下的
   （那时还没有 `boxNorm/imgW/imgH`），而页面灯箱只认这三个字段。三条纪律：
     ① 只**附加**：旧字段一个不改，缺字段/量不出图时保持今天的形状（前端不因此报错）；
     ② 量不出尺寸写 `boxNormWhy`（**具体原因**，带图路径），**绝不写 0**（教训 L-530）；
     ③ GET 是只读的（BUG-16）：绝不改内存里的 `state` 快照，逐条目新建对象。
   缓存：按 `abs|mtimeMs|size` 记住换算结果——`GET /api/state` 是页面启动/刷新的高频路由，
   每次重读所有证据图的文件头（每张最多 512 KB）是白烧 IO。图被换掉时 mtime/size 变 ⇒ 自动失效。 */
const BOX_NORM_CACHE = new Map();
const BOX_NORM_CACHE_MAX = 512;
function boxNormOfItem(it) {
  if (!it || !Array.isArray(it.box) || it.box.length !== 4) return null;
  const abs = evidenceAbs(it.evidence, ROOT);
  let key = null;
  if (abs) { try { const st = fs.statSync(abs); key = abs + '|' + st.mtimeMs + '|' + st.size; } catch { key = null; } }
  if (key && BOX_NORM_CACHE.has(key)) return BOX_NORM_CACHE.get(key);
  const r = normEvidenceBox({ boxPx: it.box, imgAbs: abs });
  const out = r.ok ? { boxNorm: r.boxNorm, imgW: r.imgW, imgH: r.imgH } : { boxNormWhy: r.why };
  if (key) {
    if (BOX_NORM_CACHE.size >= BOX_NORM_CACHE_MAX) BOX_NORM_CACHE.clear();
    BOX_NORM_CACHE.set(key, out);
  }
  return out;
}
/** pending 分区 → 附加了归一化坐标的新分区；形状不对或无需附加时**原样返回同一个对象** */
function withBoxNorm(pending) {
  if (!pending || !Array.isArray(pending.items)) return pending;
  return Object.assign({}, pending, {
    items: pending.items.map(it => {
      if (!it || typeof it !== 'object') return it;
      /* 上游（新版 `_待确认.mjs`）已经附过就不覆盖：状态包是页面取数的真源，
         两处各算一遍只会引入"同一个条目两个答案"的风险。 */
      if (it.boxNorm !== undefined || it.boxNormWhy !== undefined) return it;
      const ex = boxNormOfItem(it);
      return ex ? Object.assign({}, it, ex) : it;   // 没 box ⇒ 同一个对象，一个字段都不加
    }),
  });
}

/* ---------- 静态文件包含性判据（BUG-18） ----------
   旧写法 `abs.startsWith(ROOT)` 的 ROOT 无结尾分隔符 ⇒ `D:\…\错题本-备份` 这类**同前缀兄弟目录**
   能通过判据（实测：`/..%2f错题本-ntest%2fsecret.txt` 返回 404 而不是 403，说明判据已放行到 fs.readFile）。
   现在：`path.normalize(path.join(...))` 做归一化（与 .NET `Path.Combine` + `Path.GetFullPath` 同族），
   再按 **`ROOT + path.sep`** 前缀比较（盘符/大小写不敏感，与 Windows 文件系统一致），并允许恰好等于 ROOT。
   ⚠ 刻意不用 `path.resolve(ROOT, rel)`：Windows 上 `resolve('D:\…\错题本', '/首页.html')` = `D:\首页.html`，
   会把**正常**请求判成越界（实测），等于把整站静态文件打掉。 */
/* 一个根 = 一个判据工厂：`path.normalize` 归一化 + **带尾分隔符**的前缀比较
   （盘符/大小写不敏感，与 Windows 文件系统一致），并允许恰好等于根本身。 */
function makeInside(base) {
  const b = path.normalize(String(base)).toLowerCase();
  const bs = b.endsWith(path.sep) ? b : b + path.sep;
  return abs => { const a = path.normalize(String(abs)).toLowerCase(); return a === b || a.startsWith(bs); };
}
const insideRoot = makeInside(ROOT);
/* ★ 2026-10-23：程序目录的包含性判据（与库根**各判各的**，互不放行）。
   静态服务先查程序目录（index.html / css / js），再查库根（原卷截图 / 题干.html 等用户数据）。 */
const insideApp = makeInside(APP);
/* ★ R2 H-08-B（2026-10-29）：上面两条判据**都是纯字符串**比较，而 `path.normalize` **不解析**
   NTFS 重解析点（junction / symlink），`fs.readFile` 却**会跟随**它 ⇒ "路径字符串在库内"与
   "实际读到的文件在库外"可以同时成立（审计实测：库内 `mklink /J link C:\Windows` 后
   `GET /link/win.ini` 返回 200 并读出库外内容）。
    现在多一道：读盘前 `fs.realpathSync.native(abs)`，再对**解析后的真实路径**重跑同一套判据。
   ⚠ 两个坑必须一起处理，否则会修出更坏的 bug：
     ① realpath 对**不存在**的路径会抛 ⇒ 调用方先 try，抛了按 404 处理（与旧行为一致，
        "缺文件"与"越界"不能混为一谈）；
     ② realpath 会把**根自己**也解析掉 —— 迁移期库根很可能就是个 junction（`<AppRoot>\..\数据`
        就常是），只比 `insideRoot(real)` 会把**所有正常请求**判成越界、整站静态文件全 403。
        所以真值判据是：落在 {ROOT, APP, realpath(ROOT), realpath(APP)} **任一根**之内。
        （这一条是审计给的最小修法里没有的，本机布局必须补。） */
/* Node v26.10.0 在 Windows 上普通 realpathSync 不解析 junction；native 才走 Win32 最终路径 API。 */
const realOr = p => { try { return fs.realpathSync.native(p); } catch (e) { return p; } };
const insideRealRoot = makeInside(realOr(ROOT));
const insideRealApp = makeInside(realOr(APP));

/* ★ 2026-10-30 S02：**给哪一份 index.html 注入 token** 的唯一判据（下面 serveStatic 与注入函数共用）。
    为什么两个形态都要算：开发区 APP = `<仓库>\src\app`，如果这一级本身是 junction/软链
    （本机就有把 app 目录做成链接的布局），realpath 之后的真实路径与 APP 拼出来的字符串不同，
    只比其中一个会**漏注入** —— 漏注入的症状是"页面能打开但所有 /api/* 都是 403"，
    而日志里只看到一串 forbidden token，很难归因。所以两条都判。 */
const ROOT_INDEX = path.normalize(path.join(APP, 'index.html')).toLowerCase();
const ROOT_INDEX_REAL = path.normalize(path.join(realOr(APP), 'index.html')).toLowerCase();
const isRootIndex = abs => {
  const a = path.normalize(String(abs)).toLowerCase();
  return a === ROOT_INDEX || a === ROOT_INDEX_REAL;
};

/* ---------- 写操作串行化 ---------- */
let chain = Promise.resolve();
function serialized(fn) {
  const next = chain.then(fn, fn);
  chain = next.catch(() => {});
  return next;
}

/* ★ 2026-12-01（T3）：超时时**杀整棵进程树**，不再只 `p.kill()` 直接子进程。
   理由：生成器（`生成状态.mjs`）会 spawn 四个门禁子进程；只杀直接子进程 ⇒
   那些门禁子进程变成**孤儿**继续跑，还可能**继续写盘**（台账/状态包）⇒
   "超时了"却留下半截写入。`taskkill /T /F`（Windows）/ 进程组 kill（其它）才是对的。 */
function runTool(args, timeoutMs = TIMEOUT.IO) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, args, { cwd: ROOT, windowsHide: true });
    const outChunks = [], errChunks = [];
    let out = '', err = '', done = false;
    const text = chunks => Buffer.concat(chunks).toString('utf8');
    const t = setTimeout(() => { if (!done) { done = true; try { killProcessTree(p.pid); } catch (e) {} out = text(outChunks); err = text(errChunks); resolve({ code: 124, out, err: err + '\n[timeout ' + timeoutMs + 'ms：已杀整棵进程树]' }); } }, timeoutMs);
    p.stdout.on('data', d => { outChunks.push(Buffer.from(d)); });
    p.stderr.on('data', d => { errChunks.push(Buffer.from(d)); });
    p.on('error', e => { if (!done) { done = true; clearTimeout(t); out = text(outChunks); err = text(errChunks); resolve({ code: -1, out, err: err + (err ? '\n' : '') + String(e) }); } });
    p.on('close', code => { if (!done) { done = true; clearTimeout(t); out = text(outChunks); err = text(errChunks); resolve({ code, out, err }); } });
  });
}
function runGen(timeoutMs = TIMEOUT.GENERATOR) {
  return new Promise((resolve) => {
    /* ★ 2026-11-09 清债：PS1 生成器（_生成首页.ps1）已退役删除，原"没有 Node 版才退回 PowerShell"
       的兜底分支一并摘除——那是一条静默降级路径：兜底文件已不存在时 spawn 必败且无人看见。
       现在只有 Node 生成器一条路，失败走 runGen 的 resolve({code}) 显式可见。
       cwd 用库根，并显式传 CTB_DATA —— 生成器据此确定"读哪个库、写哪个状态包"。
     ★ 2026-12-01（T3）：超时时杀整棵进程树（生成器的门禁孙进程不许变孤儿继续写盘）。 */
    const p = spawn(process.execPath, [GEN_MJS], { cwd: ROOT, windowsHide: true, env: Object.assign({}, process.env, { CTB_DATA: ROOT }) });
    const outChunks = [], errChunks = [];
    let out = '', err = '', done = false;
    const text = chunks => Buffer.concat(chunks).toString('utf8');
    const t = setTimeout(() => { if (!done) { done = true; try { killProcessTree(p.pid); } catch (e) {} out = text(outChunks); err = text(errChunks); resolve({ code: 124, out, err: err + '\n[timeout ' + timeoutMs + 'ms：已杀整棵进程树]' }); } }, timeoutMs);
    p.stdout.on('data', d => { outChunks.push(Buffer.from(d)); });
    p.stderr.on('data', d => { errChunks.push(Buffer.from(d)); });
    p.on('error', e => { if (!done) { done = true; clearTimeout(t); out = text(outChunks); err = text(errChunks); resolve({ code: -1, out, err: err + (err ? '\n' : '') + String(e) }); } });
    p.on('close', code => { if (!done) { done = true; clearTimeout(t); out = text(outChunks); err = text(errChunks); resolve({ code, out, err }); } });
  });
}

/* ---------- BUG-16：pending 分区按需刷新 ----------
   `GET /api/state` 的语义是"读状态"，但旧代码每次都 spawn `_状态刷新.mjs pending`，
   把 1.35 MB 的 `_状态.json` **整体重写一遍**（连页面刷新都在放大 BUG-01 的中断窗口）。
   现在：先比 `_待确认.json` 的内容哈希（sha1 前 16 位）与状态包里记录的 `_pendingSrc`
   （`_状态刷新.mjs` 落的指纹，R8 起两边同算法），没变就不 spawn、不写盘；
   变了才刷（`pending-if-stale` 子支自己再复核一次，杜绝"只改了 mtime"的假刷新）。 */
/* ★ R2 H-08-D（2026-10-29）：改前 `pendingStat()` 返回 null（台账 stat 不到）时让
   `pendingNeedsRefresh()` 直接 `return false` ⇒ 响应是 **200 + 旧的 pending 分区**，
   调用方完全看不出这是降级（"失败必须说失败"被违反）。现在把三态显式化，
   `unreadable` 一路带到响应体（`GET /api/state` 的 `degraded` / `pendingStale` 标记）。

   ★ 2026-11-02 R8：**判据与 `_状态刷新.mjs` 统一到内容哈希**。改前这里只比 stat
   （`rec.mtimeMs === st.mtimeMs && rec.size === st.size`），而刷新器
   （`_状态刷新.mjs::pendingIsFresh`）是**内容哈希优先**、命中即"台账未变 ⇒ 不写盘"，
   于是 `_状态.json._pendingSrc.mtimeMs` 永远停在旧值。两者互相抵消 ⇒
   "内容没变但 mtime 变过"（touch / 以相同字节重存 / 从副本还原）这个**可达状态**下，
   退化成**每次 `GET /api/state` 都同步 spawn 一个子进程**（ws1-http 2026-11-02 实测
   81/74/79 ms vs 内容真变后的 1 ms；同一条路径还是页面启动/刷新的最高频路由）。
   现在：`rec.hash` 存在 ⇒ 与磁盘内容比哈希（相等即 fresh）；mtime+size 与记录全等时
   走**不读盘**的快速路径；`rec.hash` 缺失（老记录 / 生成器把它写成 `{}`）⇒ 一律 stale。
   ⚠ 取舍：老记录（有 mtime/size 但无 hash）会退化为"每次 GET 刷一次"（保守方向：
   宁可多起一次子进程也不漏刷新）。要与 `_状态刷新.mjs` 的 stat 退化口径**完全**对齐，
   把最后那行 stale 换成 stat 回退即可 —— 那是另一条产品取舍，本轮按"无 hash = 不可信"处理。 */
function pendingHash(raw) { return pendingHashShared(raw); }
function pendingFreshness() {
  let st;
  try { st = fs.statSync(PENDING); }
  catch (e) { return { status: 'unreadable', error: String((e && e.message) || e) }; }
  const rec = state && state._pendingSrc;
  if (!rec || !rec.hash) return { status: 'stale' };   // 无记录 / 无 hash：保守刷新
  if (rec.mtimeMs === st.mtimeMs && rec.size === st.size) return { status: 'fresh' };   // 快速路径：不读盘
  let raw;
  try { raw = fs.readFileSync(PENDING); }
  catch (e) { return { status: 'unreadable', error: String((e && e.message) || e) }; }
  if (pendingHash(raw) === rec.hash) return { status: 'fresh' };   // 内容级判据（touch 不算变）
  return { status: 'stale' };
}
function pendingNeedsRefresh() { return pendingFreshness().status === 'stale'; }

/* ★ 2026-11-02 R6：pending 刷新**不再阻塞事件循环**，并做进程内 in-flight 复用。
   改前是 `execFileSync(...)`——同步调用跑在 async handler 里，等于把整个事件循环按子进程
   的时长冻住：ws1-http 实测 6 s 子进程 ⇒ `/health` 也等 5815 ms；把子进程改成睡 125 s
   （> timeout 120 s）⇒ 事件循环冻 119.7 s，随后该请求回 500 `spawnSync … ETIMEDOUT`。
   现在换成 `spawn` + 收集 stdout（等价 maxBuffer 上限、120 s 超时后 kill 并**报失败**），
   期间 `/health`、静态文件、其它 API 照常服务。
   in-flight 复用：同一时刻只允许一个刷新子进程；并发请求共用同一个 Promise，不排队各起一个
   （`GET /api/state` 的并发来自多标签页/多会话，改前每个请求都会起一个自己的子进程）。
   ⚠ stderr 仍然**继承**（`stdio: ['ignore','pipe','inherit']`，与 `execFileSync` 的默认一致）：
     刷新器写的 `[pending] …` 行是"它到底有没有被 spawn"的现场证据，不能被吞掉。
   ⚠ 失败语义不变：超时/非零退出/输出读不懂一律**抛错** ⇒ 调用方的 catch 回 500
     （"失败必须说失败"，绝不静默返回旧状态包）。 */
let pendingRefreshInFlight = null;
function refreshPendingSection() {
  if (pendingRefreshInFlight) return pendingRefreshInFlight;
  pendingRefreshInFlight = new Promise((resolve, reject) => {
    // `pending-if-stale`：重跑门禁 --json，替换 _状态.json 的 pending 分区，stdout=新状态包（未变则原样回）
    const p = spawn(process.execPath, [REFRESH, 'pending-if-stale'], {
      cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
    });
    const MAX_OUT = 64 * 1024 * 1024;      // 等价于改前 execFileSync 的 maxBuffer
    const outChunks = [];
    let out = '', outBytes = 0, done = false, timedOut = false, overflow = false;
    /* ★ 2026-12-01（T3）：超时/超量都**杀整棵进程树**（改前只 `p.kill()` 直接子进程
       ⇒ 刷新器的门禁孙进程变孤儿继续跑、可能继续写盘）。 */
    const t = setTimeout(() => { if (!done) { timedOut = true; try { killProcessTree(p.pid); } catch (e) { } } }, TIMEOUT.IO);
    p.stdout.on('data', d => {
      if (overflow) return;
      const chunk = Buffer.from(d);
      if (outBytes + chunk.length > MAX_OUT) {
        overflow = true;
        try { killProcessTree(p.pid); } catch (e) { }
        return;
      }
      outChunks.push(chunk);
      outBytes += chunk.length;
    });
    p.on('error', e => { if (!done) { done = true; clearTimeout(t); reject(new Error('_状态刷新 拉起失败：' + String((e && e.message) || e))); } });
    p.on('close', code => {
      if (done) return;
      done = true; clearTimeout(t);
      out = Buffer.concat(outChunks).toString('utf8');
      if (timedOut) return reject(new Error('_状态刷新.mjs pending-if-stale 超时（' + TIMEOUT.IO + 'ms）已终止整棵进程树'));
      if (overflow) return reject(new Error('_状态刷新.mjs pending-if-stale 输出超过 ' + MAX_OUT + ' 字节（等价 maxBuffer 上限）'));
      if (code !== 0) return reject(new Error('_状态刷新.mjs pending-if-stale 退出码 ' + code + '（stdout 前 200 字节：' + out.slice(0, 200) + '）'));
      try { state = parseJsonText(out, '_状态刷新 输出'); }
      catch (e) { return reject(e); }
      try { state._diskM = fs.statSync(STATE).mtimeMs; } catch (e) { }
      resolve();
    });
  }).finally(() => { pendingRefreshInFlight = null; });
  return pendingRefreshInFlight;
}

async function doResolve(list) {
  return serialized(async () => {
    const tmp = path.join(os.tmpdir(), 'ctb-pending-' + Date.now() + '.json');
    /* ★ 2026-12-01（T8）：改前是裸 `fs.writeFileSync(tmp, …)` —— **非原子**：
       写一半被 taskkill / 断电 ⇒ 留下**半截 JSON**；而 `同步 --file` 读它时
       JSON.parse 抛错 ⇒ 办结静默失败（用户点"办结"没反应，也没报错）。
       现在走 `_安全写.mjs` 的 `writeJsonAtomic`（同目录临时文件 → fsync → rename 覆盖），
       任何一步失败都**不碰目标文件**（失败即抛，不留半截）。 */
    writeJsonAtomic(tmp, { exportedAt: new Date().toISOString(), tool: 'ctb-homepage-pending', resolves: list }, { backup: false });
    try {
      const r = await runTool([TOOL, '同步', '--file', tmp]);
      if (r.code !== 0) return { ok: false, toolOut: String(r.out || '').slice(-1200), toolErr: String(r.err || '').slice(-400) };
      await refreshPendingSection();
      const results = [];
      for (const line of String(r.out || '').split(/\r?\n/)) {
        const m = line.match(/[✔↔✖]\s*(T\d+)/);
        if (m) results.push({ id: m[1], status: line.includes('↔') ? 'skipped' : (line.includes('✖') ? 'missing' : 'ok'), line: line.trim() });
      }
      return { ok: true, results, state };
    } finally { try { fs.unlinkSync(tmp); } catch (e) {} }
  });
}

async function doRebuild() {
  return serialized(async () => {
    const r = await runGen();
    if (r.code !== 0) return { ok: false, toolOut: String(r.out || '').slice(-800), toolErr: String(r.err || '').slice(-400) };
    /* ★ R2 H-08-D（2026-10-29）：改前这里是 `try { state = readStateFile(); } catch (e) {}`
       —— 生成器**明明跑成功了**，但新的状态包读不出（半截 JSON / BOM 之外的损坏 / 权限）时
       异常被静默吞掉，然后 `return { ok:true, state }` 把**旧的内存快照**当成功结果交出去：
       前端收到 ok:true + 一份**过期**状态包，界面上看不出任何异常（"失败必须说失败"被违反）。
       现在读不出就是失败，并明确区分"磁盘已重建好"与"服务端读不出来"。 */
    let fresh;
    try { fresh = readStateFile(); }
    catch (e) {
      return {
        ok: false, degraded: 'state-unreadable',
        error: '生成器已重跑成功，但新的状态包读不出来：' + String((e && e.message) || e),
        toolOut: String(r.out || '').slice(-800), toolErr: String(r.err || '').slice(-400),
      };
    }
    state = fresh;
    /* 重建后内存快照就是磁盘那份 ⇒ 顺手记下 mtime，免得紧接着的 GET 又白读一次（BUG-16 同一口径） */
    try { state._diskM = fs.statSync(STATE).mtimeMs; } catch (e) {}
    return { ok: true, state };
  });
}

/* ---------- 响应头：安全加固 + CORS 白名单（BUG-17） ----------
   ★ 2026-11-05（外部复核实测 H05）：本段注释原先记着两条"已作废"的历史叙事
   （R13 不引入 token / S02 信任 Origin:null）—— 历史和审计过程按 AGENTS.md
   "一份事实只住一个家"住 CHANGELOG 与 docs\服务端安全边界.md，这里只留**当前判据**：
   ① 每次启动随机 token（本文件 §Token 段）；
   ② Host/Origin/静态白名单/pending 新鲜度的权威判据见 docs\服务端安全边界.md §2/§3/§5/§7；
   ③ `Origin: null`（一切不透明源共有的字符串）不信任：其余一律 403 且不回显 ACAO；
   ④ CORS 只回显白名单来源，绝不通配 `*`；POST 只收 application/json。 */
const ALLOWED_ORIGINS = new Set(['http://127.0.0.1:' + PORT, 'http://localhost:' + PORT]);
function corsOrigin(origin) {
  if (!origin) return null;                            // 同源 / 非浏览器客户端：不需要 ACAO
  if (ALLOWED_ORIGINS.has(origin)) return origin;       // 回显具体来源（不用 '*'，也就不会带上 cookie 语义）
  return null;                                          // 含 'null'（不透明源）与一切外部来源
}
/** 来源是否可信（入口门禁用；与 corsOrigin 同一份白名单，避免"发头一套、判据另一套"） */
function originTrusted(origin) { return !origin || ALLOWED_ORIGINS.has(origin); }

/* ---------- 请求身份门禁：Host / token（2026-10-30 S05 + S02 纵深） ---------- */
/* ★ S05：**入口先校验 Host/authority**。改前整个 handler 只看 Origin：`Host: attacker.example:PORT`
   且不带 Origin 的请求一路 200（审计用原始 socket 复现：`GET /api/state` 200、`GET /<库内文件>` 200
   并吐出内容）。这正是 DNS rebinding 的服务端必要条件 —— 攻击者域名解析到 127.0.0.1 之后，
   浏览器发出的就是"同源"请求，Origin 门禁形同虚设，唯一还能看出异常的就是 Host。
   现在只接受"确实绑在这个端口上的本机名"：
     · 主机名 127.0.0.1 / localhost；
     · 端口可省（HTTP/1.1 的 Host 允许省端口，本仓 neg-server-* 的原始 socket 就是 `Host: 127.0.0.1`），
       写了就必须**等于本实例实际监听的 PORT** —— 写别的端口同样不是我们。
   ⚠ 刻意不做任何模糊匹配（不认 `127.0.0.1.evil.com`、不认 `localhost.`、不认 IPv6 形态）：
   rebinding 靠的就是"域名看起来像本机"，放宽一条就等于门没关。IPv6 形态显式拒绝并记日志 ——
   本服务只绑 127.0.0.1，那种请求本来也到不了，写死"不猜"比写一套半吊子解析安全。 */
const ALLOWED_HOSTNAMES = new Set(['127.0.0.1', 'localhost']);
function hostVerdict(rawHost) {
  const h = String(rawHost == null ? '' : rawHost).trim().toLowerCase();
  if (!h) return { ok: false, why: 'Host 头缺失（HTTP/1.1 必需）' };
  const i = h.lastIndexOf(':');
  const hostname = i < 0 ? h : h.slice(0, i);
  const portStr = i < 0 ? '' : h.slice(i + 1);
  if (!ALLOWED_HOSTNAMES.has(hostname)) return { ok: false, why: 'Host 主机名不在白名单：' + hostname };
  if (portStr) {
    if (!/^\d{1,5}$/.test(portStr)) return { ok: false, why: 'Host 端口不是十进制整数：' + portStr };
    if (Number(portStr) !== PORT) return { ok: false, why: 'Host 端口不是本实例端口：' + portStr + '（实际 ' + PORT + '）' };
  }
  return { ok: true };
}

/* ★ S02 纵深：**每次启动一枚随机 token**（不是常量、不写盘、不跨进程共享）。
   白名单已经收了，为什么还要加它：`Origin` 是**浏览器替我们填的自述**，本机任何程序都能自己造
   请求行 —— 对"本机另一个进程 / 用户顺手开的调试工具 / 别的程序里内嵌的 WebView"这一类，
   Origin 门禁没有鉴别力。token 的签发只走一条路：
     服务**程序根那份 index.html** 时，把 `window.__ctbToken="…"` 注入到 `</head>` 前；
     页面里的 host.js 再把它带回 `X-CTB-Token` 请求头（唯一出口 apiFetch，见该文件）。
   强制范围**只限带 `Sec-Fetch-*` 的 `/api/*` 请求**（浏览器管理这些头，网页 JS 不能任意设置；
   本机程序可以自行伪造或省略，它们不是进程身份认证）：curl、本仓 tests\neg-server-*.cjs 的
   原始 socket/http.request 不带这些头时不强制，它们本来就不是"本机网页伪造"这条通道。
   ⚠ 残余风险（必须写在明处）：同机任意进程 `GET /index.html` 就能拿到 token。这挡不住
   "同机恶意进程"（那本来就不是 HTTP 层能解决的），它挡的是**本机网页**与 **DNS rebinding**
   这两条真实可用的通道 —— 也就是审计 S02/S05 指的那两条。 */
const TOKEN = crypto.randomBytes(24).toString('hex');
const TOKEN_HEADER = 'x-ctb-token';
/** 按浏览器请求处理的启发式判据：带任一 `Sec-Fetch-*` 头，不是本机进程身份认证。 */
function looksLikeBrowser(req) {
  for (const k of Object.keys(req.headers)) if (k.startsWith('sec-fetch-')) return true;
  return false;
}
/** token 是否匹配（定长比较 + timingSafeEqual：不给"按响应时间逐位猜"留便宜） */
function tokenVerdict(req) {
  const got = Buffer.from(String(req.headers[TOKEN_HEADER] || '').trim().toLowerCase(), 'utf8');
  const want = Buffer.from(TOKEN, 'utf8');
  if (got.length !== want.length) return false;
  try { return crypto.timingSafeEqual(got, want); } catch (e) { return false; }
}

/* 拒绝日志：前 20 条 + 之后每 100 条打一次。为什么节流：本机端口被扫描时不能把 stderr 刷成灾
   （stderr 会被 shell 的启动器/计划任务收集），但"记日志"这条要求不能因此变成不记。 */
let rejectCount = 0;
function logReject(what, req, extra) {
  rejectCount++;
  if (rejectCount <= 20 || rejectCount % 100 === 0) {
    console.error('[ctb-server] ✖ 拒绝请求（累计 ' + rejectCount + '）：' + what +
      '  method=' + req.method + ' url=' + String(req.url || '').slice(0, 120) +
      ' host=' + JSON.stringify(req.headers.host || '') +
      ' origin=' + JSON.stringify(req.headers.origin || '') +
      (extra ? '  ' + extra : ''));
  }
}

/* ★ 2026-11-02 R1：**库内文档**的 CSP（唯一实现）。
   改前是 `sandbox; frame-ancestors 'none'`，而 `sandbox` 只禁**执行**、不禁**取**：
   ws1-http 用本机计数器抓到 8 条真实出站（`<link>`、`<script src>`、`<img>`、`<object>`、
   `@import`、CSS 背景图、favicon 全都在内，8/8 无 Referer 却照样到达对端）——即
   "打开一个含远程图片的库内 HTML"就会把 IP/时间/UA 交给写它的人。
   现在补 `default-src 'none'`（B 臂实测：0 条出站、6 条 blockedReason=csp），并按需开三个口子：
     · `img-src http://127.0.0.1:PORT http://localhost:PORT data:`
       —— **显式列来源而不是用 `'self'`**：`sandbox` 让文档变成不透明源
          （实测 `window.origin === 'null'`、localStorage/cookie 抛 SecurityError），
          不透明源下 `'self'` 匹配不到 `http://127.0.0.1:PORT` ⇒ 本地题图/证据图会被一并拦掉（全库破图）。
          端口用运行时常量拼，不写死。
       —— `data:` 是必需的：真库 html/svg/css 普查（2026-11-02）确有 1 处 data URI 图。
     · `style-src 'unsafe-inline'`：库内题干/证据页用行内 style（还有 SVG 内联样式），禁掉会印坏版式。
     · `script-src` 刻意**不列**来源 ⇒ 继承 `default-src 'none'`：内联脚本不执行，
       外链 `<script src>` 连**请求**都不发（sandbox 只禁执行、不禁取，这一条才堵住取）。
   程序根 `index.html` 的 CSP 见下方 APP_CSP（2026-11-03 R8 整改①换成最小可用集）。 */
/* ★ 2026-11-03（R8 整改①「程序页纵深只有一层」）：APP_CSP 从裸 `frame-ancestors 'none'` 换成
   最小可用集。改前程序页唯一防线是 `M.stemHtmlSafe` 净化器（历史已两次被绕过：S01 出口直通、
   S04 CSS 转义），一旦再被绕过，页面里的 `window.ctbHost`（壳桥）就是任意动作调用。
   现在给程序页补第二道纵深，逐条说明为什么是这个形状：
     · `default-src 'none'` + 逐类开口：漏掉哪一类哪一类就被封 —— 这是 fail-closed 的写法。
     · `script-src 'self' file:`：程序页**没有内联脚本**（index.html 全部外链）；桌面壳注入的
       `window.ctbHost` 走 WebView2 的 AddScriptToExecuteOnDocumentCreated，实测不受页面 CSP 约束
       （neg-v2-ingest-task-e2e.cjs 用真壳断言桥通，meta CSP 在场时页面照常 boot）。
       `file:` 供桌面壳 file:// 模式装载本地 js。
     · `style-src 'unsafe-inline'`：承重墙 —— 界面大量行内 style（ingest/paper/stats 全在用）。
     · `img-src 'self' file: data:`：服务端模式全部同源；壳模式资产是 `file://<库根>\…`；
       `data:` 兜底内联小图（当前 APP 页无 data 图，留着防误杀）。
     · `connect-src 'self' file:`：服务端模式 fetch 全部同源；壳模式不 fetch（走 postMessage 桥）。
     · `object-src 'none'` + `base-uri 'none'` + `form-action 'none'`：无 object/embed、
       无 <base>、无表单提交（全仓 grep 0 命中），一律封死。
     · `frame-ancestors 'none'`：保留原判据。meta 形态下按规范被忽略（meta 只管本页自己），
       所以服务端响应头与页面 meta **两份同内容**都要 —— 壳模式（file://）没有响应头，靠 meta；
       服务端模式两份同时生效（取交集），谁被绕过都还有另一份。
   这串与 src\app\index.html 的 <meta http-equiv="Content-Security-Policy"> 逐字相同：
   改一处必须同步另一处（tests\neg-server-csp.cjs 机读对拍钉住）。 */
const APP_CSP = "default-src 'none'; script-src 'self' file:; style-src 'self' file: 'unsafe-inline'; " +
  "img-src 'self' file: data:; connect-src 'self' file:; object-src 'none'; base-uri 'none'; " +
  "form-action 'none'; frame-ancestors 'none'";
const LIB_CSP = "sandbox; default-src 'none'; img-src http://127.0.0.1:" + PORT + " http://localhost:" + PORT +
  " data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
/* SVG 只作为同源图片下发，不继承 LIB_CSP 的 img-src 口子：SVG 内的图片、字体、连接等
   全部继承 default-src 'none'。保留行内样式以显示几何配图，但样式里的外联仍被禁止。 */
const SVG_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const SVG_VARY = 'Sec-Fetch-Dest, Sec-Fetch-Mode, Sec-Fetch-Site';

function addCommonHeaders(res, origin, opts) {
  const o = opts || {};
  res.setHeader('X-Frame-Options', 'DENY');
  /* ★ 2026-10-31（codex A02，已实测复现）：**库内文件一律按"不信任文档"处理**，
     必须加 CSP `sandbox`（不带 allow-scripts / allow-same-origin）。
     根因：用户库里的 .html/.svg 是"外部 AI 的产物 + 用户自己存的网页"，不属于程序代码；
     而本服务端与程序页面**同源**（同一 127.0.0.1:端口）—— 直接打开库内 HTML 时，
     它会以应用同源身份执行脚本、fetch('/index.html') 读到注入的 `window.__ctbToken`，
     再带 token 打 /api/*（实测：无 token 403、带 token 200）。这不是净化器被绕过，是权限给错了。
     `sandbox` 让文档变成唯一不透明源：脚本不执行、读不到同源资源；图片/PDF 等非文档响应不受影响
     （CSP 只对文档生效，`<img src>` 照常显示）。
     ★ 2026-11-02 R1：光有 `sandbox` 不够 —— 子资源照样会**取**（见上面 LIB_CSP 的说明）。
     为什么不对 index.html 加：那是程序入口，host.js 必须能执行（它本身就是应用代码）。 */
  const csp = o.sandbox ? LIB_CSP : APP_CSP;
  res.setHeader('Content-Security-Policy', o.svg ? SVG_CSP : csp);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const ao = corsOrigin(origin);
  if (ao) { res.setHeader('Access-Control-Allow-Origin', ao); res.setHeader('Vary', 'Origin'); }
  if (o.svg) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Vary', ao ? 'Origin, ' + SVG_VARY : SVG_VARY);
  }
}
function send(res, code, body, type, origin, opts) {
  addCommonHeaders(res, origin, opts);
  res.writeHead(code, { 'Content-Type': type || 'application/json; charset=utf-8' });
  res.end(body);
}
function sendJson(res, code, obj, origin, opts) { send(res, code, JSON.stringify(obj), undefined, origin, opts); }

/* ★ 2026-11-02 R7：单文件静态下发上限。改前 `fs.readFile` 把整份文件读进内存，
   ws1-http 实测 256 MiB 文件让服务端工作集 **+256.3 MB** 且请求结束后不归还；
   现在超限明确回 413（不再"能读就整份读"），可下发的一律走流式。 */
const MAX_STATIC_BYTES = 64 * 1024 * 1024;

/* ★ 2026-11-02 R2：**库内静态路由白名单**（唯一实现）。四道前缀判据，任一命中即 403：
     ① 任一路径段以 `.` 开头 —— 杀 `数据\.git\` 整树（改前 `/.git/index` → 200 / 198619 B，
        `.git\config`、对象库、reflog 统统可读）与一切 dotfile；
     ② **目录段**以 `_` 开头且不在 `{_原图, _收件箱}` —— 杀 `_备份-真源/_撤卡留档/
        _盲解/_笔形/_probe/_快照/_crops/_tmp` 等整树（2026-11-06：`_影像备份\` 因 P10 退休删除，
        它本来也在这条之下 —— 判据未改动，只是那棵树不在了）；
     ③ **文件名**以 `_` 开头且不在 `{_组卷台账.json}` —— 杀全部根台账（真库 `_待确认.json`
        324907 B 改前 200）；
     ④ 文件名含 `.bak` —— 备份残留不下发。
   ★ 2026-11-03（R8 整改③）：四道判据本身正确，但**只有它们不够** —— 凡不是 `_`/`.` 开头的
     文件一律下发，真库实测 48.2% 可取走（含 506 个零消费方的 题干.html）。现在四道之后
     再叠一道**类型准入**（见下方 STATIC_IMG_EXT / STATIC_TEXT_ALLOW）。
   为什么 `_原图` / `_收件箱` **必须**放行：它们是前端静态取图的**唯一两个**库内目录 ——
     卡片 `img`/`stem`/`fig`/`evidence` 一律经 `H.asset()` 变成 `<img src>`，指向
     `_原图\<sha256>.<ext>`（内容寻址保全库）与 `_收件箱\<批次>\<批次>-*.jpg`；拦掉 = 全库破图。
     （类型准入后，这两个目录里的**非图片**也不再下发 —— R8 实测 `_原图` 里有 4 csv + 1 md。）
   为什么只有 `_组卷台账.json` 例外：依据是**真库 6183 文件普查 + 前端 `H.readFile` 调用点穷举**
     （2026-11-02）——UI 唯一静态读取的根台账就是它（`src\app\js\views\paper.js:127` 与 `:720`），
     其余根台账（`_状态.json`/`_待确认.json`/`_原卷台账.json`/`_待确认清单.md` …）零静态消费者。
   ⚠ 前缀规则检查**请求 URL 解码后的相对路径**，类型准入同时检查 realpath 的真实扩展名：
     不能靠 .png 链接把 .svg 文档当光栅下发。junction/symlink 逃逸仍由上一段包含性判据管，两层都要过。 */
const LIB_DIR_ALLOW = new Set(['_原图', '_收件箱']);
const LIB_FILE_ALLOW = new Set(['_组卷台账.json']);
/* ★ 2026-11-03（R8 整改③「静态暴露 = 中」）：四道前缀规则之上再叠**类型准入** ——
   判据从"按前缀拒"改成"图片按扩展名准 + 文本按文件名准"。
   R8 真库实测量化（recon\R8-安全三面复核.md §三）：改前 6289 文件中 3034（48.2%）可被
   无 token 的裸 GET 取走，其中 506 个 `题干.html` 是**零消费方**（题干已随 `_状态.json`
   内联下发、界面从不 fetch 文件本体）、125 个 json / 4 个 csv / 1 个 txt 同样无消费者，
   `_原图` 里还有 1 个含学生名的 .md。收紧后：
     · 图片按扩展名放行（`_原图`/`_收件箱`/卡片题图的全部消费都是 `<img src>`，img 上下文惰性）；
     · 文本只留两个**有静态消费者**的：`错题记录.md`（bank.js readFile，任意深度同名文件）
       与 `_组卷台账.json`（paper.js readFile，UI 唯一静态读的根台账）；
     · `.html`（题干/说明）、`.txt`、`.csv`、`.json`（除组卷台账）、无扩展名等一律 403。
   SVG 不进光栅图片集：它作为文档可带脚本、外联，另走下面的图片上下文准入与 SVG_CSP。
   改判据必须同步 `tests\neg-server-static-whitelist.cjs`（`题干.html` 已从正对照移入负对照）。 */
const STATIC_IMG_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'tif', 'tiff']);
const STATIC_TEXT_ALLOW = new Set(['错题记录.md', '_组卷台账.json']);
/* Sec-Fetch-* 是浏览器管理、网页 JS 不能伪造的头；严格匹配只识别同源图片上下文。
   它不是本机进程身份认证：curl/http.request 等程序可以自行伪造，缺头时不作兼容放行。 */
function svgImageRequest(req) {
  const h = req && req.headers;
  return !!h && req.method === 'GET' && h['sec-fetch-dest'] === 'image' &&
    h['sec-fetch-mode'] === 'no-cors' && h['sec-fetch-site'] === 'same-origin';
}
function staticAllowed(relPath, req, realPath) {
  const segs = String(relPath == null ? '' : relPath).split(/[\\/]+/).filter(s => s.length);
  if (!segs.length) return false;
  const file = segs[segs.length - 1];
  for (const d of segs.slice(0, -1)) {
    if (d.startsWith('.')) return false;
    if (d.startsWith('_') && !LIB_DIR_ALLOW.has(d)) return false;
  }
  if (file.startsWith('.')) return false;
  if (file.startsWith('_') && !LIB_FILE_ALLOW.has(file)) return false;
  if (file.includes('.bak')) return false;
  /* 类型准入必须看请求名与真实扩展名：SVG 两端都必须是 .svg，任一扩展名别名不符就拒绝。
     真实路径由 serveStatic 在包含性校验后传入，缺它就拒绝，避免调用方漏查。 */
  const m = /\.([A-Za-z0-9]+)$/.exec(file);
  const ext = m ? m[1].toLowerCase() : '';
  const realExt = path.extname(String(realPath == null ? '' : realPath)).slice(1).toLowerCase();
  if (ext === 'svg' || realExt === 'svg') {
    return ext === 'svg' && realExt === 'svg' && svgImageRequest(req);
  }
  if (STATIC_IMG_EXT.has(ext)) return STATIC_IMG_EXT.has(realExt);
  if (STATIC_TEXT_ALLOW.has(file)) return realExt === ext;
  return false;
}

/* ★ 2026-11-02 R7：`Range` 解析（唯一实现）。只支持**单段**（另收两个合法缩写）：
     `bytes=a-b` / `bytes=a-` / `bytes=-N`（末尾 N 字节）。
   口径（**RFC 7233 口径**，2026-11-02 按 lead 裁决从"一律 416"改成下面这套）：
     · 无 `Range` → 200 全量 + `Content-Length`；
     · 可满足的单段 → 206 + `Content-Range: bytes a-b/total` + `Accept-Ranges: bytes`；
     · 合法单段但**不可满足**（起点 ≥ 文件尾 / 后缀长度为 0 / 空文件）→ 416 + `Content-Range: bytes * /total`；
     · **非法或本轮不支持**的 `Range`（单位不是 bytes、语法坏、`bytes=a-b` 且末位<首位、
       多段 `bytes=0-1,5-6`）→ **忽略该头、回 200 全量**。
       为什么不回 416：416 的语义是"ranges-specifier 合法但一条都不可满足"；
       非法 spec 与合法多段都不是"不可满足"（RFC 明确允许服务端忽略它们），
       拿 416 去回答一个"我们没实现多段"的合法请求是错的。 */
function parseRange(header, size) {
  const NONE = { kind: 'none' };
  if (!header) return NONE;
  const h = String(header).trim();
  if (!/^bytes=/i.test(h)) return NONE;        // 单位不是 bytes（含 `items=0-1`）⇒ 忽略
  if (h.includes(',')) return NONE;            // 合法多段：本轮只做单段 ⇒ 忽略（不是不可满足）
  const m = /^bytes=(\d*)-(\d*)$/i.exec(h);
  if (!m) return NONE;                         // 语法坏（含 `bytes=abc` / `bytes=-`）⇒ 忽略
  const a = m[1], b = m[2];
  if (a === '' && b === '') return NONE;
  if (a === '') {                              // bytes=-N
    const n = Number(b);
    if (!(n > 0) || size === 0) return { kind: 'unsat' };
    return { kind: 'ok', start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(a);
  const hasEnd = b !== '';
  const end = hasEnd ? Number(b) : size - 1;
  /* ⚠ 两条判据的顺序不能反：`bytes=99999999-`（开口式、起点越界）是**合法 spec 但不可满足** ⇒ 416；
     只有"末位是显式给出的且小于首位"（`bytes=51200-100`）才是非法 spec ⇒ 忽略。
     反过来写会把 `bytes=N-`（N ≥ size）误判成非法并回 200。 */
  if (hasEnd && end < start) return NONE;      // 非法 spec（末位<首位）⇒ 忽略
  if (start >= size) return { kind: 'unsat' }; // 起点越过文件尾 ⇒ 不可满足
  return { kind: 'ok', start, end: Math.min(end, size - 1) };
}

function serveStatic(req, res, urlPath, origin) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch (e) { return sendJson(res, 400, { ok: false, error: 'bad path' }, origin); }
  /* NUL 与 `:`（NTFS 文件名里不可能出现，出现只可能是构造）一律拒掉，别把怪路径喂给 fs */
  if (rel.includes('\0') || rel.includes(':')) return sendJson(res, 400, { ok: false, error: 'bad path' }, origin);
  if (rel === '/' || rel === '') rel = '/index.html';
  /* BUG-18 修：`path.normalize(path.join(...))` + 带尾分隔符的前缀比较。
     裸 `startsWith(ROOT)` 会让 `…\错题本-备份\secret.txt` 这类同前缀兄弟目录通过判据。
     ★ 2026-10-23 程序与数据分家：先认**程序目录**（index.html / css / js 在 AppRoot），
       再认**库根**（原卷截图、题干.html 等用户数据）。两边各自做包含性校验，互不放行。 */
  const absApp = path.normalize(path.join(APP, rel));
  const absLib = path.normalize(path.join(ROOT, rel));
  let abs = null;
  if (insideApp(absApp) && fs.existsSync(absApp)) abs = absApp;
  else if (insideRoot(absLib)) abs = absLib;
  else return sendJson(res, 403, { ok: false, error: 'forbidden' }, origin);
  /* ★ R2 H-08-B：读盘**之前**解析重解析点，并对解析后的真实路径重跑包含性判据。
     顺序很关键：realpath 必须早于 readFile —— `fs.readFile` 会跟着 junction/symlink 走，
     而 `path.normalize` 不会，两者之间的落差就是漏洞本身。 */
  let real;
  try { real = fs.realpathSync.native(abs); }
  catch (e) {
    /* realpath 对不存在的路径抛 ENOENT；语义与旧代码的 readFile→404 一致（"缺文件"≠"越界"） */
    return sendJson(res, 404, { ok: false, error: 'not found: ' + rel }, origin);
  }
  if (!insideApp(real) && !insideRoot(real) && !insideRealApp(real) && !insideRealRoot(real)) {
    return sendJson(res, 403, { ok: false, error: 'forbidden (link outside root)' }, origin);
  }
  /* ★ 2026-10-31（codex A02）：**库内文件一律 sandbox**（见 addCommonHeaders 的注释）。
     判据用 realpath 之后的位置：程序目录（AppRoot）里的东西才是应用代码；库里的都是用户数据。
     index.html 例外（下面那条分支先 return 了），它需要执行 host.js。
     ★ 2026-11-02 R2：白名单判据加在**包含性/realpath 之后**（先判"能不能碰"，再判"该不该给"）。 */
  const fromApp = insideApp(real) || insideRealApp(real);
  const staticOpts = fromApp ? undefined : {
    sandbox: true,
    svg: path.extname(rel).toLowerCase() === '.svg' || path.extname(real).toLowerCase() === '.svg',
  };
  if (!fromApp && !staticAllowed(rel, req, real)) {
    return sendJson(res, 403, {
      ok: false,
      error: 'forbidden：库内该路径不在静态白名单内（隐藏目录 / 内部台账 / 备份一律不下发）',
      rel,
    }, origin, staticOpts);
  }
  /* ★ 2026-11-02 R7：先 stat 拿大小与"是不是普通文件"，再决定 413 / 流式 / 整份读。
     改前是 `fs.readFile` 一把读进内存（目录那时靠 EISDIR 变 404）。 */
  let st;
  try { st = fs.statSync(real); }
  catch (e) { return sendJson(res, 404, { ok: false, error: 'not found: ' + rel }, origin, staticOpts); }
  if (!st.isFile()) return sendJson(res, 404, { ok: false, error: 'not found: ' + rel }, origin, staticOpts);
  if (st.size > MAX_STATIC_BYTES) {
    return sendJson(res, 413, {
      ok: false,
      error: 'file too large：本服务端单文件静态下发上限 ' + MAX_STATIC_BYTES + ' 字节（64 MiB），该文件 ' + st.size +
        ' 字节；这么大的文件请用桌面壳打开或"在文件夹中定位"',
      rel, size: st.size, limit: MAX_STATIC_BYTES,
    }, origin, staticOpts);
  }
  const type = MIME[path.extname(real).toLowerCase()] || 'application/octet-stream';
  /* ★ 2026-10-30 S02：**只**给程序根那份 index.html 注入本轮 token（见 isRootIndex 的说明）。
     注入点选 `</head>` 之前：index.html 里所有 `<script src>` 都在 body 尾部，
     注入语句早于 host.js 执行 ⇒ host.js 读 token 时一定已经就位。
     没有 `</head>`（改造过的极简页面）时退化为插到文档最前面，仍然早于任何脚本。
     这是唯一需要"整份读改写"的响应（R7 的流式路径不适用于它）。
     ★ 2026-11-03（R8 整改①的连带）：注入形态从内联 `<script>window.__ctbToken=…</script>`
     改成 `<meta name="__ctbToken" content="…">`。原因：程序页 CSP 补了 `script-src 'self' file:`
     （无 'unsafe-inline'），内联注入的 token 脚本会被页面自己的 meta CSP 拦掉 ⇒ 服务端模式下
     token 拿不到、所有 /api/* 403（实测 neg-v2-ui-dash-toast-grid 首轮红："未连接数据通道"）。
     token 挪进 meta 标签后 host.js 用 DOM 读，不再需要内联脚本；安全性**不减**——
     XSS 同样读得到 meta（本来也读得到 window.__ctbToken），而 script-src 保持严格。 */
  if (isRootIndex(real)) {
    let buf;
    try { buf = fs.readFileSync(real); }
    catch (e) { return sendJson(res, 404, { ok: false, error: 'not found: ' + rel }, origin); }
    const html = buf.toString('utf8');
    const snippet = '<meta name="__ctbToken" content="' + String(TOKEN).replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '">';
    const i = html.search(/<\/head\s*>/i);
    const out = i < 0 ? snippet + html : html.slice(0, i) + snippet + html.slice(i);
    addCommonHeaders(res, origin);
    /* token 每轮启动都变：这条响应**绝不能被缓存**，否则重启后页面拿旧 token，症状是
       "页面能打开、所有 /api/* 全 403"（而且看起来像服务端坏了，极难归因）。 */
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Length', String(Buffer.byteLength(out, 'utf8')));
    res.writeHead(200, { 'Content-Type': MIME['.html'] });
    return res.end(Buffer.from(out, 'utf8'));
  }
  /* ★ 2026-11-02 R7：流式下发。**所有头（含 CSP）必须在 writeHead 之前设好** ——
     一旦 writeHead 发出，再 setHeader 只会抛 ERR_HTTP_HEADERS_SENT，客户端就拿不到 CSP。 */
  addCommonHeaders(res, origin, staticOpts);
  /* ★ 2026-11-02 R2：库内响应统一 `no-store`。改前只有程序根 index.html 有它，于是
     真库 324 KB 的 `_待确认.json`、`.git\*` 这类敏感体在浏览器/中间层被留存（ws1-http 实测无该头）。 */
  if (!fromApp) res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', type);
  const rg = parseRange(req.headers.range, st.size);
  if (rg.kind === 'unsat') {
    res.setHeader('Content-Range', 'bytes */' + st.size);
    res.writeHead(416);
    return res.end();
  }
  let start = 0, end = st.size - 1, code = 200;
  if (rg.kind === 'ok') {
    start = rg.start; end = rg.end; code = 206;
    res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + st.size);
  }
  if (st.size === 0) { res.setHeader('Content-Length', '0'); res.writeHead(code); return res.end(); }
  res.setHeader('Content-Length', String(end - start + 1));
  res.writeHead(code);
  const rs = fs.createReadStream(real, { start, end });
  /* stat 之后文件被删/被截断：响应头已经发出去了，只能断开连接
     （再回一个 404 会变成"第二个响应"，Node 会抛 ERR_HTTP_HEADERS_SENT）。 */
  rs.on('error', () => { try { res.destroy(); } catch (e) { } });
  rs.pipe(res);
}

/* ★ R2 H-08-E（2026-10-29）：改前 `readBody` 超限一律 `req.destroy()` ⇒ 客户端看到的是
   **ECONNRESET**（审计逐字：`3MB body -> ERR read ECONNRESET`），而不是一个能读的 413；
   而且没有 `Content-Length` 预检 —— 必须先把 body 缓冲到 200 万才发现，而那个 200 万是
   字符串 `.length`（**UTF-16 码元数**），中文下与真实字节数不等（2 万汉字 ≈ 6 万字节却只算 2 万）。
   现在：① 先看 `Content-Length`，明知超限**立刻**回 413（不吃 body）；
        ② 边收边按 **Buffer.length（字节）** 计；
        ③ 超限时不再 destroy —— 把错误交给调用方，由它回 413（响应先落盘，客户端就不会只看到断连）。 */
const MAX_BODY = 2 * 1024 * 1024;   // 2 MiB，按**字节**
function tooLargeError(limit, got) {
  const e = new Error('payload too large（上限 ' + limit + ' 字节' + (got == null ? '' : '，实际 ' + got + ' 字节') + '）');
  e.code = 'ETOOLARGE'; e.limit = limit; e.got = got;
  return e;
}
function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const cl = Number(req.headers['content-length']);
    if (Number.isFinite(cl) && cl > limit) { reject(tooLargeError(limit, cl)); return; }
    const chunks = [];
    let n = 0;
    req.on('data', d => {
      n += d.length;                                   // Buffer.length = 字节
      if (n > limit) { try { req.pause(); } catch (e) {} reject(tooLargeError(limit, n)); return; }
      chunks.push(d);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/* ★ R2 H-08-A（2026-10-29）：畸形 request-target 的**第二道网**。
   第一道网是下面 handler 里把整段入口放进 try（畸形 target 回 400，进程不受影响）；
   这一道只保证"将来某个未知的 rejection 不会把用户正在用的服务整体打挂"，并**大声记日志**。
   为什么必须有它：审计实测改前 `GET //[`（原始 socket）让进程 `exited=1` —— 一个坏请求 = 整站下线。 */
process.on('unhandledRejection', (e) => {
  console.error('[ctb-server] ⚠ unhandledRejection（第二道网接住，服务继续；但这条必须查）:',
    (e && (e.stack || e.message)) || e);
});

/* ★ R2 H-08-C：写路径集合。这些路径上的**非 GET** 操作（含 OPTIONS 预检）不再回显
   `Access-Control-Allow-Origin: null` —— 否则不透明源（`<iframe sandbox>` 的 Origin 就是 null）
   能在预检阶段拿到放行，然后带着 `application/json` 穿过来源门禁直达 doResolve 落库。
   ★ 2026-10-30 S02：**这张表与配套的 wOrigin 补丁已删除** —— 不透明源现在在入口就被 403，
   根本走不到这里；留着"按路径不发 ACAO"的补丁只会让人误以为 null 源还有别的门。 */
/* ★ 2026-10-30 S06：重建限流。改前 `POST /api/state` 既不看 Content-Type 也不看来源（null 源直接
   进 doRebuild），任何本机网页都能让服务端反复 spawn 生成器 —— 生成器重跑一次是**分钟级、整库重写**，
   连点几次就把磁盘与 CPU 同时打满，而界面上只是"点了没反应"。
   现在两道：① 同一来源（Origin；无 Origin 归到 'same-origin'）1 秒内重复触发 → 429；
            ② 已有重建在跑时直接 429（不再往 serialized 队列里堆 —— 队列堆积的观感就是"卡死"）。 */
const REBUILD_MIN_MS = 1000;
const rebuildAt = new Map();
let rebuildBusy = false;

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin || '';
  /* ★ R2 H-08-A：**整段入口**都在 try 里。改前 `new URL(req.url, …)`（连同上面这两段）在 try
     之外，而 async handler 里抛出的异常 = unhandled rejection = Node 默认**终止进程**。 */
  try {
    /* ★ 2026-10-30 S05：Host/authority 先于一切（连 OPTIONS 与静态文件都要过）。
       不通过时**不带上 origin** 回 ACAO —— 被拒的来源没有任何理由再拿到放行头。 */
    const hv = hostVerdict(req.headers.host);
    if (!hv.ok) {
      logReject('host', req, hv.why);
      return sendJson(res, 403, { ok: false, error: 'forbidden host（本服务只接受 127.0.0.1/localhost:' + PORT + '）', why: hv.why }, '');
    }
    /* ★ 2026-10-30 S02：来源门禁（`Origin: null` 与其他一切外部来源都在这里被挡住，读与写一视同仁） */
    if (!originTrusted(origin)) {
      logReject('origin', req);
      return sendJson(res, 403, { ok: false, error: 'forbidden origin（本服务只接受同源与本机白名单来源）' }, '');
    }
    /* ★ R2 H-08-A：URL 解析就是被畸形 request-target 打爆的那一步
       （`new URL('//[','http://127.0.0.1')` 抛 ERR_INVALID_URL；而浏览器侧
        `new URL('http://127.0.0.1:7187//[')` 是**合法**的、pathname 正是 `//[`，所以本机网页构造得出来）。 */
    let u;
    try { u = new URL(String(req.url == null ? '' : req.url), 'http://127.0.0.1'); }
    catch (e) {
      return sendJson(res, 400, { ok: false, error: 'bad request target', target: String(req.url || '').slice(0, 120) }, origin);
    }
    /* ★ 2026-10-30 S02 纵深：token 门禁只落在 `/api/*` 上，且**只对浏览器发起的请求**强制
       （判据 = 带 `Sec-Fetch-*`）。静态资源不强制：它们本来就在本机，且 `GET /index.html`
       正是 token 的签发口。非浏览器客户端（curl / 原始 socket）不强制，见 TOKEN 段说明。 */
    const isApi = u.pathname === '/api' || u.pathname.startsWith('/api/');
    if (isApi && looksLikeBrowser(req) && !tokenVerdict(req)) {
      logReject('token', req, '浏览器访问 ' + u.pathname + ' 未带有效 X-CTB-Token');
      return sendJson(res, 403, {
        ok: false,
        error: 'forbidden：浏览器访问 /api/* 必须带 X-CTB-Token（token 由服务端注入程序根 index.html）',
      }, origin);
    }
    if (req.method === 'OPTIONS') {
      addCommonHeaders(res, origin);
      res.writeHead(204, {
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        /* X-CTB-Token 必须列进允许头：跨源（真机上不会发生，但白名单来源仍可能带它）预检要过 */
        'Access-Control-Allow-Headers': 'Content-Type, X-CTB-Token',
        'Access-Control-Max-Age': '86400',
      });
      return res.end();
    }
    if (req.method === 'GET' && u.pathname === '/health') return sendJson(res, 200, { ok: true, port: PORT, version: 3, hasState: !!state, generatedAt: state && state.generatedAt }, origin);
    if (req.method === 'GET' && u.pathname === '/api/state') {
      /* BUG-16 修：GET **只读**。
         ① 磁盘 `_状态.json` 比内存快照新（别的会话重跑了生成器）→ 纯读换内存，不写盘；
         ② pending 分区：只有 `_待确认.json` 的 mtime/size 变过才 spawn `_状态刷新.mjs pending-if-stale`
            （子支再用内容哈希复核），没变则连 node 进程都不起、更不重写 1.35 MB 状态包。
         `?section=pending` 的调用方语义不变：台账变过就一定刷，拿到的是最新 pending。
         ★ 2026-10-30 B01：改前这里的 `try {…} catch (e) {}` 是**空 catch** —— 磁盘 `_状态.json`
         被写坏（半截 JSON）、被删、被权限挡住时，异常被吞，紧接着仍 `200` 返回**旧的**内存快照，
         响应里没有任何标记（实测：generatedAt 与改坏之前一模一样）。"失败必须说失败"在这一次
         被彻底违反，而且症状最恶劣：用户看到的是"一切正常"，看到的数据可能早于磁盘上的最新改动。
         现在把失败**显式**带进响应体（`degraded` / `stateStale` / `stateUnreadable` / `degradedDetail`），
         并且**不更新** `_diskM` —— 下一次 GET 会重试，不会因为一次读失败就永久降级。 */
      let stateFail = null;
      try {
        const diskM = fs.statSync(STATE).mtimeMs;
        if (diskM > (state?._diskM || 0)) {
          try { state = readStateFile(); state._diskM = diskM; }
          catch (e) {
            stateFail = {
              code: 'state-unreadable',
              detail: '磁盘 _状态.json 比内存快照新（mtime=' + diskM + '），但读不出来：' +
                String((e && e.message) || e) + ' —— 本次返回的是**上一份**内存快照，可能已过期',
            };
          }
        }
      } catch (e) {
        /* stat 就失败：文件没了 / 权限变了。内存里还有快照时同样必须说"这是旧的"。 */
        if (state) {
          stateFail = {
            code: 'state-unreadable',
            detail: '读不到磁盘 _状态.json（' + STATE + '）：' + String((e && e.message) || e) +
              ' —— 本次返回的是**上一份**内存快照，可能已过期',
          };
        }
      }
      /* ★ R2 H-08-D：刷新决策与"降级标记"**一起**算 —— 台账 stat 不到时不再静默返回旧 pending。 */
      const fr = pendingFreshness();
      if (fr.status === 'stale') {
        /* ★ 2026-11-02 R6：`await`（刷新已是异步、不阻塞事件循环）；队列内的第二次判据用
           `pendingNeedsRefresh()` 复查 —— 前一个请求刚把状态刷新过就不必再起子进程。
           ★ 2026-11-04（真机发现）：**状态包整个不存在**时（首次打开一个还没有 `_状态.json` 的库，
           浏览器/服务端模式），`_状态刷新.mjs` 会"读不到 _状态.json"直接非 0 退出 ⇒ 这里 await 抛错
           ⇒ 整个 GET 变 500、页面白屏。而启动横幅本来就写着 `MISSING(will rebuild on first /api/state)`
           —— 承诺了要重建，就别把 500 甩给页面。所以：刷新失败且内存里没有状态 ⇒ 按承诺 `doRebuild()`
           （跑生成器、分钟级但正确，与桌面壳首开同一行为）；重建也失败 ⇒ 落成**显式降级标记**，仍不 500
           （页面能看到"为什么没有数据"，而不是白屏）。 */
        try {
          await serialized(async () => { if (pendingNeedsRefresh()) await refreshPendingSection(); });
        } catch (e) {
          if (!state) {
            const rb = await doRebuild();
            if (!rb || !rb.ok) {
              stateFail = {
                code: 'state-missing-rebuild-failed',
                detail: '库里还没有 _状态.json，且首次重建失败：' +
                  String((rb && (rb.error || rb.toolErr)) || (e && e.message) || e),
              };
            }
          } else {
            stateFail = {
              code: 'pending-refresh-failed',
              detail: 'pending 分区刷新失败（内存快照仍可用）：' + String((e && e.message) || e),
            };
          }
        }
      } else if (!state) {
        /* 台账 stat 不到（例如 `_待确认.json` 也没有）时 el 上面的分支不会进 —— 但状态包同样缺失，
           同样按启动横幅的承诺重建一次，别让页面拿到 `{error:'no state'}` 却不知道为什么。 */
        const rb = await doRebuild();
        if (!rb || !rb.ok) {
          stateFail = {
            code: 'state-missing-rebuild-failed',
            detail: '库里还没有 _状态.json，且首次重建失败：' +
              String((rb && (rb.error || rb.toolErr)) || '（生成器没有返回原因）'),
          };
        }
      }
      const body = Object.assign({}, state || { error: 'no state' });
      /* ★ 2026-11-03（P2-2）：pending 条目**附加** boxNorm/imgW/imgH（唯一实现 `_区域坐标.mjs`）。
         只加不改、量不出不给 0、内存快照不动（详见上面 withBoxNorm 的注释）。 */
      {
        const wp = withBoxNorm(body.pending);
        if (wp !== body.pending) body.pending = wp;
      }
      if (stateFail) {
        body.degraded = stateFail.code;
        body.stateStale = true;
        body.stateUnreadable = true;
        body.degradedDetail = stateFail.detail;
        console.error('[ctb-server] ⚠ ' + stateFail.detail);
      }
      if (fr.status === 'unreadable') {
        /* 两条降级可能同时发生（状态包坏 + 台账也没了）：**都要说**。`degraded` 只有一个位置，
           所以状态包优先占它（更严重），台账的原因接在 detail 后面，并单列 pendingStale。 */
        const pd = '读不到台账 ' + PENDING + '：' + fr.error + '（本次返回的 pending 分区可能已过期）';
        body.pendingStale = true;
        if (!body.degraded) { body.degraded = 'pending-ledger-unreadable'; body.degradedDetail = pd; }
        else body.degradedDetail = body.degradedDetail + '；' + pd;
        console.error('[ctb-server] ⚠ ' + pd);
      }
      return sendJson(res, 200, body, origin);
    }
    if (req.method === 'POST' && u.pathname === '/api/state') {
      /* ★ 2026-10-30 S06：与 `/api/pending` 同口径只收 JSON 体（改前是**直接** doRebuild）。
         `fetch` 默认的 text/plain、表单、`<img>` 这类"简单请求"跨源伪造没有预检，这一条把它们挡在门外。 */
      const ctype = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (ctype !== 'application/json') {
        return sendJson(res, 415, { ok: false, error: 'unsupported media type（POST /api/state 只收 application/json）' }, origin);
      }
      const key = origin || 'same-origin';
      const now = Date.now();
      const last = rebuildAt.get(key) || 0;
      if (now - last < REBUILD_MIN_MS) {
        return sendJson(res, 429, {
          ok: false, error: '重建过于频繁：同一来源 ' + REBUILD_MIN_MS + 'ms 内只能触发一次',
          retryAfterMs: REBUILD_MIN_MS - (now - last),
        }, origin);
      }
      if (rebuildBusy) {
        return sendJson(res, 429, { ok: false, error: '已有一次全量重建在进行中，等它结束再点' }, origin);
      }
      rebuildAt.set(key, now);
      rebuildBusy = true;
      try {
        const r = await doRebuild();
        return sendJson(res, r.ok ? 200 : 500, r.ok ? r.state : r, origin);
      } finally { rebuildBusy = false; }
    }
    if (req.method === 'POST' && u.pathname === '/api/pending') {
      /* 最小可行鉴别（BUG-17）：只收 JSON 体。表单/`<img>` 之类的"简单请求"跨源伪造没有预检，
         这条能挡住；`fetch` 默认的 text/plain 也挡住。现有客户端两个都带 application/json，不受影响。 */
      const ctype = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (ctype !== 'application/json') {
        return sendJson(res, 415, { ok: false, error: 'unsupported media type（POST /api/pending 只收 application/json）' }, origin);
      }
      let body;
      try { body = parseJsonText(await readBody(req), '请求体'); }
      catch (e) {
        /* ★ R2 H-08-E：超限单独给 413（改前客户端只看到 ECONNRESET，读不到任何原因） */
        if (e && e.code === 'ETOOLARGE') {
          return sendJson(res, 413, { ok: false, error: String(e.message), limit: e.limit, got: e.got == null ? null : e.got }, origin);
        }
        return sendJson(res, 400, { ok: false, error: 'bad json' }, origin);
      }
      const list = (Array.isArray(body && body.resolves) ? body.resolves : []).filter(r => r && r.id && (r.action === '答' || r.action === '作废'));
      if (!list.length) return sendJson(res, 400, { ok: false, error: 'resolves empty or malformed' }, origin);
      const r = await doResolve(list);
      return sendJson(res, r.ok ? 200 : 500, r, origin);
    }
    if (req.method === 'GET') return serveStatic(req, res, u.pathname, origin);
    return sendJson(res, 404, { ok: false, error: 'not found' }, origin);
  } catch (e) {
    return sendJson(res, 500, { ok: false, error: String(e && e.message || e) }, origin);
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('[ctb-server] http://127.0.0.1:' + PORT + '  root=' + ROOT + '  state=' + (state ? state.generatedAt : 'MISSING(will rebuild on first /api/state)'));
  /* token 全文不打印（会被启动器/计划任务收集进日志）：只报前 6 位以便按"同一轮"对账。
     页面拿 token 的正规路径是服务端注入的 index.html，不是读这行日志。 */
  console.log('[ctb-server] 门禁：Host 只认 127.0.0.1/localhost:' + PORT + '；Origin 只认同源与本机白名单；' +
    '浏览器访问 /api/* 需 X-CTB-Token（token 前 6 位 ' + TOKEN.slice(0, 6) + '…，每轮启动随机）');
});
