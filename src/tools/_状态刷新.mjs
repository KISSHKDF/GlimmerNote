#!/usr/bin/env node
/**
 * 错题本 · 状态包刷新器（v3，2026-10-07）
 *
 * 背景：v3 起首页改为「运行时取数」——桌面壳与网络服务不再依赖「重跑生成器重建整个 HTML」，
 *       而是读取/刷新 _状态.json（生成器的孪生产物：同一批数据，机器消费）。
 * 本工具 = _状态.json 的分区刷新器：哪个数据源变了就刷哪个分区，避免整跑 PowerShell 生成器。
 *
 * 用法：node _状态刷新.mjs [pending|pending-if-stale|all]     # 缺省 pending
 *   pending         : 重跑 _待确认.mjs 门禁 --json，替换 .pending 分区并写盘（办结/新增待办后调用，毫秒级）
 *   pending-if-stale: 同上，但先比对 `_待确认.json` 的内容哈希——没变就**不 spawn、不写盘**（BUG-16 修；
 *                     服务端 GET 走这一支，杜绝"读接口每次写 1.35MB"）
 *   all     : 重跑生成状态.mjs（全量重建状态包；数据/组卷台账变化时由服务端直接调生成器，不走这里）
 *
 * stdout = 刷新后的完整 _状态.json（严格 JSON，服务端/桌面壳直接当响应体回给页面）。
 * 单一实现原则：各分区数据仍由对应工具（门禁 --json 等）产出，这里只做拼装，不复制业务逻辑。
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { libraryRoot, toolPath } from './_库根.mjs';
import { readJsonStrict, writeJsonAtomic, acquireLibLock } from './_安全写.mjs';
/* ★ 2026-12-01（T5 判据收敛）：待办指纹的**唯一实现**（`_服务端.mjs` 也 import 它）。
   零副作用模块（不解析 argv、不读库根、不取锁）—— 服务端 import 它是安全的，
   而 import `_状态刷新.mjs` 本身**不安全**（它导入期就抢库锁）。 */
import { pendingFingerprintOf, pendingIsFresh } from './_待办指纹.mjs';
/* ★ 2026-12-01（T3）：子进程 timeout 档位（门禁 180s / 生成器 300s）。 */
import { TIMEOUT } from './_子进程超时.mjs';
import { resolver, encRel } from './_原图寻址.mjs';
/* ★ 2026-11-14（异议桥）：pending 增量刷新必须与全量生成器接**同一个**派生源——
   只接生成器不接这里的话，每次台账驱动的增量刷新都会把派生条目洗掉（异议无声消失）。 */
import { deriveConflictTodos } from './_异议桥.mjs';

/* ★ 2026-10-23 程序与数据分家：ROOT 现在是**用户库根**，不再是"本脚本所在目录"。
   兄弟工具一律用 toolPath(...)，见 _库根.mjs。 */
const ROOT = libraryRoot();
/* ★ 2026-10-30（外部审计 D02）：跨进程写锁（壳 / HTTP 服务端 / 命令行三条通道共用同一把，见 _安全写.mjs）。
   本工具是「读出来 → 改内存 → 写回去」的模式：没有这把锁时，另一个通道可以在两者之间插进来，
   两边各写一份原子文件，**后完成的那个把前一个的修改整段丢掉**（审计复现的现场）。
   锁从进程启动持有到退出（工具都是短命进程，登记式持锁最省事也最少漏）。 */
const __releaseLibLock = acquireLibLock(ROOT, { label: '_状态刷新' });
process.on('exit', __releaseLibLock);
const STATE = path.join(ROOT, '_状态.json');
const PENDING = path.join(ROOT, '_待确认.json');
const section = process.argv[2] || 'pending';

function readState() {
  /* BUG-15（2026-10-11）：这里原先用裸 `JSON.parse(fs.readFileSync(STATE,'utf8'))`——
     JSON.parse 不容忍 BOM（实测 `JSON.parse("\uFEFF{}")` 抛 "Unexpected token"）。
     `_状态.json` 一旦被带 BOM 的通道改写一次（典型：PowerShell `Set-Content -Encoding UTF8`，
     见教训 L-146），本文件就在**每一次 `GET /api/state`** 抛错 → 服务端 500 → 页面取数整体不可用。
     改用 `_安全写.mjs` 的 `readJsonStrict`（剥 BOM + 失败即抛带恢复途径的错误），与其余 5 个工具统一。 */
  return readJsonStrict(STATE, { label: '_状态.json' });
}
function writeState(s) {
  s.generatedAt = new Date().toISOString();
  /* 原子写：_状态.json 有 1.3MB，且 `GET /api/state` 每次都刷新它；
     旧写法直接覆盖，刷新途中被 taskkill 就留半截 JSON → 壳/前端白屏（BUG-01）。 */
  writeJsonAtomic(STATE, s, { backup: false });
}

/* ---------- BUG-16：pending 分区的新鲜度指纹（按需刷新，不再"每次 GET 都写盘"） ----------
   判据 = 内容哈希（sha1 前 16 位）+ mtimeMs + size，写进 `_状态.json._pendingSrc`。
   为什么用哈希而不是只比 mtime：mtime 可被"同一毫秒内的重写""touch 改时间不改内容"骗过
   （本仓已有教训 L-332 同族：只比时间戳的判据会在原地重写时失效）；哈希是内容级判据。
   `_pendingSrc` 是**附加字段**，前端不消费（v2/v1 只读 data/papers/pending/blindFresh/figState/
   dataHealth/admit）；生成器重写 `_状态.json` 时会把它丢掉 → 下次判定视为"无记录 = 过期"，
   多刷新一次（不是每次），宁可多刷一次也不漏。
   ★ 2026-12-01（T5 判据收敛）：判据的**算法本体**已搬到 `src\tools\_待办指纹.mjs`
   （零副作用共享模块）—— 原先这里一份、`_服务端.mjs` 一份，两份各写各的，
   "同算法"只靠 `docs\服务端安全边界.md` 的**文字**保证 ⇒ 改一边漏另一边必然漂移。
   口径一字不变（sha1 前 16 位）。 */
function pendingFingerprint() {
  return pendingFingerprintOf(PENDING);
}
function refreshPending() {
  /* 门禁语义：有未确认项 → 退出码 1（但 stdout 仍是完好 JSON）。0/1 都要当成功解析。 */
  let stdout = '';
  try {
    /* ★ 2026-12-01（T3）：加 **timeout** —— 门禁子进程卡住 = 刷新器永久挂死
       （服务端 spawn 它 ⇒ 整个 `/api/state` 请求永远不返回）。
       `execFileSync` 超时会抛 ETIMEDOUT ⇒ 下面 catch 走"stdout 为空 ⇒ 抛出去"的分支
       ⇒ 调用方看见失败（绝不静默返回旧状态包）。 */
    stdout = execFileSync(process.execPath, [toolPath('_待确认.mjs'), '门禁', '--json'],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: TIMEOUT.GATE });
  } catch (e) {
    stdout = String((e.stdout || '') );
    if (!stdout.trim()) {
      if (e && (e.code === 'ETIMEDOUT' || /timed out/i.test(String(e.message || '')))) {
        throw new Error('_待确认.mjs 门禁 --json 超时（' + TIMEOUT.GATE + 'ms）：状态包未刷新，界面可能仍是旧数据');
      }
      throw e;
    }
  }
  /* ★ 2026-11-14（异议桥）：与生成状态.mjs 同一份派生源——增量刷新后的 pending 也带
     卡上未裁决异议的派生条目；裁决落库后下一次刷新自然消失（自动办结）。 */
  const j = extractJson(stdout);
  const extra = deriveConflictTodos(ROOT);
  if (extra.length) {
    const items = (Array.isArray(j.items) ? j.items : []);
    j.items = items.concat(extra);
    j.open = (Number.isFinite(j.open) ? j.open : items.length) + extra.length;
    j.byAsk = Object.assign({}, j.byAsk || {});
    for (const t of extra) j.byAsk[t.askWho] = (j.byAsk[t.askWho] || 0) + 1;
  }
  return j;
}
/* 门禁 --json 的 stdout 应为纯 JSON；容错：截取首个 { 到最后一个 } */
function extractJson(text) {
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('输出不含 JSON：' + text.slice(0, 200));
  return JSON.parse(text.slice(a, b + 1));
}

/* ---------- 原图路径自愈（2026-11-01 缺陷修复，真库实测锚点） ----------
   本工具是"读旧包 → 改一处分区 → 写回"，它**不重解析** `origPage`/`origImport`；
   而带兜底寻址的 `生成状态.mjs` 只在**显式重建**时跑（`_服务端.mjs` 的 `doRebuild()`）。
   后果（2026-11-01 真库实测）：只要上一次全量生成发生在兜底寻址那版之前，包里的死路径
   就会被"刷新"着一直活下去 —— `generatedAt` 天天是新的，字段却是旧的（452 张卡全无
   `origResolve`；抽样 3 张整页原卷 2 张破图，而字节其实都在保全库 `_原图\` 里）。
   修法：写回前扫一遍卡片的这两个字段，路径不在盘上就按内容从保全库找回：
   找回 → 换成可达路径 + 写 `via`；找不回 → 写 `'lost'`（可见，绝不静默）。
   路径还在的卡零 IO（`resolver()` 内部直接 stat 返回 `direct`）。 */
function healOrigPaths(s) {
  const cards = [];
  for (const k of s.data || []) for (const sub of k.subjects || []) for (const c of sub.items || []) cards.push(c);
  if (!cards.length) return 0;
  let R = null, n = 0;
  for (const c of cards) {
    for (const pair of [['origPage', 'origResolve'], ['origImport', 'origImportResolve']]) {
      const f = pair[0], rf = pair[1];
      if (!c[f]) continue;
      let rel = c[f];
      try { rel = decodeURIComponent(rel); } catch (e) { /* 不是合法百分号编码就按原样试 */ }
      if (!R) R = resolver();                    // 反查表只建一次（452 张卡共用）
      const r = R.resolve(rel);
      if (r) {
        const want = encRel(r.path);
        /* ★ 只在**路径真的变了**时才写 via：本工具读到的是"状态包里的路径"（可能已经是
           保全库路径），而生成器读到的是"台账里的路径"（收件箱老路径）。若这里对同一个路径
           重算 via，同一个文件会被两个写入方交替标成 direct/store（churn，且语义打架）。
           口径统一为：路径变了才换并记 via；路径没变只在缺 via 时补一个。 */
        if (c[f] !== want) { c[f] = want; c[rf] = r.via; n++; }
        else if (!c[rf]) { c[rf] = r.via; n++; }
      } else {
        /* ★ 2026-11-03（task-15）：找不回 ⇒ 写 `'lost'` **并把路径清成 null**。
           只标 `'lost'` 不清路径时，状态包里留着一个打不开的死路径（旧包还可能是生成器写的
           字符串 `"null"`），而消费侧 `model.js:895` 只看 `c.origPage` 的真假
           ⇒ 界面照样去取那张不存在的图（破图），`'lost'` 这个标记**没有任何消费方看得见**
           —— 注释里那句"可见，绝不静默"原本是落空的。
           清成 null 后消费侧落到"未定位"，与 `生成状态.mjs`（同样写 null + `'lost'`）口径一致，
           取值集合与 `docs\原图保全.md` 的 {direct, store, lost} 对齐。
           台账 `_原卷台账.json` 里那条原始路径**不动**：真源在那儿，随时可查。 */
        let ch = false;
        if (c[rf] !== 'lost') { c[rf] = 'lost'; ch = true; }
        if (c[f]) { c[f] = null; ch = true; }
        if (ch) n++;
      }
    }
  }
  return n;
}

let state = readState();
if (section === 'pending' || section === 'pending-if-stale') {
  const fp = pendingFingerprint();
  /* 共享函数 `pendingIsFresh(stateOrRec, fp)` 收**整个状态包**并自己取 `._pendingSrc`
     （参数形状做成"只可能对"：调用方不可能把"整个 state"误当成"记录"传进来 ——
      2026-12-01 真踩过那个坑：传错 ⇒ 永远判不 fresh ⇒ 每次都刷新+写盘）。 */
  const fresh = section === 'pending-if-stale' && pendingIsFresh(state, fp);
  const healed = healOrigPaths(state);
  if (fresh && healed === 0) {
    /* 台账没变**且**原图路径无需自愈 → 不 spawn `_待确认.mjs`、不写盘，直接把现状回给调用方。
       调用方（`_服务端.mjs` GET）因此拿到的是**最新的** pending：既然台账没动，
       `_状态.json` 里的 pending 就是最新（`_pendingSrc` 记录的那一版）。 */
    process.stderr.write('[pending] 台账未变（hash=' + fp.hash + '），且原图路径无需自愈，跳过刷新与写盘\n');
  } else {
    if (!fresh) {
      state.pending = refreshPending();
      state._pendingSrc = fp;
    }
    writeState(state);
    if (healed) process.stderr.write('[pending] 原图路径自愈 ' + healed + ' 处（按内容从保全库找回，台账未改）\n');
  }
} else if (section === 'all') {
  /* ★ 2026-11-09 清债：PS1 生成器已退役删除，`--all` 改跑 Node 生成器——参数镜像 _服务端.mjs runGen
     （cwd=库根 + 显式 CTB_DATA=库根），不新造口径。旧写法无条件 spawn 已不存在的 _生成首页.ps1，一碰即崩。 */
  const r = execFileSync(process.execPath, [toolPath('生成状态.mjs')],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: TIMEOUT.GENERATOR, cwd: ROOT, env: Object.assign({}, process.env, { CTB_DATA: ROOT }) });
  state = readState();           // 生成器已重写 _状态.json，重读即可
  process.stderr.write(String(r).slice(-400));
} else {
  process.stderr.write('未知分区：' + section + '（可用 pending|pending-if-stale|all）\n');
  process.exit(2);
}
process.stdout.write(JSON.stringify(state));
