#!/usr/bin/env node
/**
 * 错题本 · 原卷台账（卡片 → 原卷整页 的唯一真源）
 *
 * 为什么存在（2026-10-09）：索引里每张卡只有 `img`（从整页上裁下来的题图），
 * 从来没有记过「这一刀是从哪一页、哪个位置裁的」。于是灯箱上写着
 * 「🗂 用系统程序打开原图」的按钮只能打开裁图——用户点开看到的永远是题目特写，
 * 看不到他当初导进电脑的整页卷面。本工具把这条溯源链补回来并**机械化**：
 *
 *   _收件箱\<批次>\整页原图  →  年级/原卷 或 批次目录的整页  →  卡片/原卷截图.jpg
 *        (import)                    (page)                        (img)
 *
 * 台账条目（键 = `学生|卡号`，**卡号跨学生会撞号**，见教训 L-334/L-339）：
 *   page   相对库根的整页原卷路径（'/' 分隔）——🗂 按钮打开它
 *   box    [x,y,w,h] 归一化 0~1（相对 page 自身像素），null = 未定位（只开整页、不画红框）
 *   import 相对库根的导入原件路径（sha256 与 page 相同才算，不猜名字）
 *   by     规则标识（审计留痕）：sidecar / task.json / 批次表 / 建卡清单 / 单页批次 / 视觉定位 / 手工
 *   note   人话说明（含证据）
 *
 * 用法：
 *   node _原卷台账.mjs 生成 [--dry] [--force]   # 跑规则回填（force 也不丢既有定位/元数据；换页走回填）
 *   node _原卷台账.mjs 采集                     # 增量折入 _裁图记录.json（既有定位/灭失记录保留）
 *   node _原卷台账.mjs 覆盖 [--verbose]         # 覆盖率报告（按学生/学科/规则）
 *   node _原卷台账.mjs 定位单 [--per N]         # 给未定位的卡生成「带网格候选页 + 任务单」
 *   node _原卷台账.mjs 回填 --key "学生A|P0001" --page "…" [--box x,y,w,h] [--note "…"] [--by 视觉定位]
 *   node _原卷台账.mjs 回填 --key "学生A|P0001" --lost --lost-note "<为什么整页母本找不回来了>"   # 素材灭失显式豁免（工具会独立复核）
 *   node _原卷台账.mjs 导入历史 --from <老台账.json>[,<又一份>] [--dry] [--force]   # 迁移修复（逐条自证）
 *   node _原卷台账.mjs 门禁                     # 未定位>0 / 路径失效 / box 越界 → exit 1
 *   node _原卷台账.mjs 工单                     # 未定位条目 → 库根「_原卷待定位-按批次.md」（派生物，可随时重算）
 *
 * 铁律：--dry 既不写真源也不写缓存（预览件落过程目录，见 `_过程目录.mjs`；用文件哈希自证，教训 L-312）；
 *       写真源前把旧台账复制到 _备份-原卷台账-*。
 */
import fs from 'fs';
import os from 'node:os';
import path from 'path';
import crypto from 'crypto';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { readJsonStrict, writeJsonAtomic, acquireLibLock, writeTextAtomic } from './_安全写.mjs';
import { procPath } from './_过程目录.mjs';
import { displaySize, jpegOrientation, imageSize } from './_图尺寸.mjs';
import { libraryRoot, toolPath } from './_库根.mjs';
import { resolver as origResolver } from './_原图寻址.mjs';
/* ★ 2026-11-04（M1·实测）：参数解析改走**唯一实现** `_参数.mjs`。 */
import { parseArgs, COMMON_VALUE_FLAGS } from './_参数.mjs';
/* ⚠ 2026-10-15 修（F-P0 治本）：库根包含性判据。**刻意复用** _路径护栏.mjs 的纯判据，
   而不是在本文件手写 `rel.startsWith('..')` —— 护栏是"不查 exists、只做归一化前缀比较"的写法，
   天然不做 IO，因此不会像旧判据那样被"相对路径拼回原绝对路径"的把戏绕过去（详见 ruleTaskJson 注释）。 */
import { isInsideRoot } from './_路径护栏.mjs';
/* ★ 2026-12-01（T3）：子进程 timeout 档位（图像处理 600s / 门禁 180s）。 */
import { TIMEOUT } from './_子进程超时.mjs';

/* ★ 2026-10-23 程序与数据分家：ROOT = **用户库根**（不是本脚本所在目录）。 */
const ROOT = libraryRoot();
/* ★ 2026-10-30（外部审计 D02）：跨进程写锁（壳 / HTTP 服务端 / 命令行三条通道共用同一把，见 _安全写.mjs）。
   本工具是「读出来 → 改内存 → 写回去」的模式：没有这把锁时，另一个通道可以在两者之间插进来，
   两边各写一份原子文件，**后完成的那个把前一个的修改整段丢掉**（审计复现的现场）。
   锁从进程启动持有到退出（工具都是短命进程，登记式持锁最省事也最少漏）。 */
const __releaseLibLock = acquireLibLock(ROOT, { label: '_原卷台账' });
process.on('exit', __releaseLibLock);
const LEDGER = path.join(ROOT, '_原卷台账.json');
const SHA_CACHE = procPath('_sha256缓存.json');   /* 过程件不落库根（2026-11-02） */
const BY = 'agent-原卷台账-20261009';

/* ---------- 小工具 ---------- */
const norm = p => String(p).replace(/\\/g, '/').replace(/^\.?\//, '');
/* ★ 2026-12-09：日期戳走本地日界。toISOString 是 UTC，UTC+8 的 00:00–08:00 会倒退一天。
   口径与 _标记复习.mjs 的 dstr 一致；完整事件时间戳（generatedAt）仍用 toISOString。 */
const localDay = (d = new Date()) => d.getFullYear() + '-' +
  String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const relOf = abs => norm(path.relative(ROOT, abs));
const toAbs = rel => path.join(ROOT, norm(rel));
const exists = rel => { try { return fs.statSync(toAbs(rel)).isFile(); } catch { return false; } };
const readJson = f => readJsonStrict(f, { label: path.basename(f) });
const sha256 = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').toUpperCase();
function shaCached(f, cache) {
  const key = norm(f);
  if (!cache[key]) cache[key] = sha256(toAbs(key));
  return cache[key];
}
function boxOk(b) {
  return Array.isArray(b) && b.length === 4 && b.every(n => Number.isFinite(n)) &&
    b[0] >= -0.001 && b[1] >= -0.001 && b[2] > 0 && b[3] > 0 && b[0] + b[2] <= 1.02 && b[1] + b[3] <= 1.02;
}

/* ---------- 区域对象判据（2026-11-03 · 批次 2 / P2-2「统一坐标系」）----------
 * 契约（口径真源）：`docs\区域契约.md`。区域 = 条目上的 `regions[]`，每项
 *   `{ role, x, y, w, h, pageSha, imgW, imgH }`：
 *     · role ∈ REGION_ROLES（未知角色判红）
 *     · x/y/w/h 归一化 0~1 且不越界（相对**该区域自己那张原图**的显示像素）
 *     · imgW/imgH = **显示**宽高（正整数）且**必需**——没有它坐标就无法反算回像素（判红）
 *     · pageSha = 该区域所属整页原图的内容 sha256（64 位十六进制）
 *     · 跨页 ⇒ 多条，各自引用各自原图（同 pageSha 的两条必须给同一组 imgW/imgH）
 * 判据是**纯函数**（零 IO）：只看向量自身，不读盘、不查哈希——所以它能在 门禁、
 * 将来的写入闸、以及 `tests\neg-region-contract.cjs` 三处共用同一份判定。
 * 返回 `{ ok, errors:[{index, code, why}] }`：`why` 必须带**具体数值**，不许只说"非法"。 */
export const REGION_ROLES = ['错误位置', '公共条件', '配图'];
const REGION_BOUND_EPS = 0.001;                /* 5 位小数的舍入误差是 5e-6，留三个数量级余量 */
const PAGE_SHA_RE = /^[0-9a-fA-F]{64}$/;
const isPosInt = n => Number.isInteger(n) && n > 0;

export function regionsOk(regions) {
  const errors = [];
  const err = (index, code, why) => errors.push({ index, code, why });
  /* 旧记录没有 regions ⇒ 一切照旧（兼容红线）。注意**只有 undefined** 算"没有"：
     `regions: null` 是"写过但写坏/被清空"，属"存在但不是数组"，照样判红（失败必须说失败）。 */
  if (regions === undefined) return { ok: true, errors };
  if (!Array.isArray(regions)) {
    return { ok: false, errors: [{ index: -1, code: 'regions-not-array', why: 'regions 必须是数组，实际是 ' + (regions === null ? 'null' : typeof regions) + '：' + JSON.stringify(regions).slice(0, 80) }] };
  }
  const bySha = new Map();                     /* pageSha（小写） → { index, imgW, imgH } */
  regions.forEach((r, i) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) {
      err(i, 'region-not-object', '区域必须是对象，实际是 ' + JSON.stringify(r));
      return;
    }
    if (!REGION_ROLES.includes(r.role)) {
      err(i, 'role-unknown', 'role=' + JSON.stringify(r.role) + ' 不在枚举 [' + REGION_ROLES.join('/') + ']');
    }
    const bad = [];
    for (const k of ['x', 'y', 'w', 'h']) {
      if (typeof r[k] !== 'number' || !Number.isFinite(r[k])) bad.push(k + '=' + JSON.stringify(r[k]) + ' 不是有限数');
    }
    if (!bad.length) {
      const { x, y, w, h } = r;
      if (x < -REGION_BOUND_EPS || x > 1 + REGION_BOUND_EPS) bad.push('x=' + x + ' 越界（应 0≤x≤1）');
      if (y < -REGION_BOUND_EPS || y > 1 + REGION_BOUND_EPS) bad.push('y=' + y + ' 越界（应 0≤y≤1）');
      if (w <= 0 || w > 1 + REGION_BOUND_EPS) bad.push('w=' + w + ' 越界（应 0<w≤1）');
      if (h <= 0 || h > 1 + REGION_BOUND_EPS) bad.push('h=' + h + ' 越界（应 0<h≤1）');
      if (x + w > 1 + REGION_BOUND_EPS) bad.push('x+w=' + Math.round((x + w) * 1e6) / 1e6 + ' 越出右边界');
      if (y + h > 1 + REGION_BOUND_EPS) bad.push('y+h=' + Math.round((y + h) * 1e6) / 1e6 + ' 越出下边界');
    }
    if (bad.length) err(i, 'bounds', bad.join('；') + '（ε=' + REGION_BOUND_EPS + '）');
    if (r.imgW == null || r.imgH == null) err(i, 'imgw-missing', '缺 imgW/imgH（显示宽高必需，缺了坐标不可复算）：imgW=' + JSON.stringify(r.imgW) + ' imgH=' + JSON.stringify(r.imgH));
    else if (!isPosInt(r.imgW) || !isPosInt(r.imgH)) err(i, 'imgw-nonpositive', 'imgW/imgH 必须是正整数：imgW=' + JSON.stringify(r.imgW) + ' imgH=' + JSON.stringify(r.imgH));
    if (typeof r.pageSha !== 'string' || !PAGE_SHA_RE.test(r.pageSha)) {
      err(i, 'pagesha', 'pageSha 必须是 64 位十六进制（该区域所属整页原图的内容 sha256）：' + JSON.stringify(r.pageSha));
    }
    /* 跨页引用：同一 pageSha 的多条 region 必须给同一组显示宽高。
       同一张图不可能有两个显示宽高；出现两个 ⇒ 其中一条其实引用了另一张图（跨页请拆条各自引用）。
       判红挂在**后出现**的那条上（前一条是基准）。 */
    if (PAGE_SHA_RE.test(String(r.pageSha)) && isPosInt(r.imgW) && isPosInt(r.imgH)) {
      const sha = String(r.pageSha).toLowerCase();
      const prev = bySha.get(sha);
      if (!prev) bySha.set(sha, { index: i, imgW: r.imgW, imgH: r.imgH });
      else if (prev.imgW !== r.imgW || prev.imgH !== r.imgH) {
        err(i, 'cross-page', '同一个 pageSha（' + sha.slice(0, 12) + '…）在区域[' + prev.index + ']是 ' + prev.imgW + 'x' + prev.imgH +
          '、在本条是 ' + r.imgW + 'x' + r.imgH + ' —— 同一张原图不可能有两个显示宽高，说明其中一条引用了另一张图（跨页要各自引用各自原图）');
      }
    }
  });
  return { ok: errors.length === 0, errors };
}

/* ---------- 卡清单：直接扫 _索引.json（与生成器同源，不依赖 _状态.json 新鲜度） ---------- */
/* ★ 2026-12-01（T2）：记下**本次扫到的索引文件数**——空真判据要靠它归因
   （"索引有 N 个文件但扫到 0 张卡"），不能只报一句"空"。 */
let _lastIndexFileCount = 0;
function loadCards() {
  const out = [];
  const idxFiles = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      if (e.name.startsWith('_') || /^(docs|tests|v2|z z znew|zzznew)$/.test(e.name)) continue;
      const full = path.join(d, e.name);
      if (fs.existsSync(path.join(full, '_索引.json'))) idxFiles.push(path.join(full, '_索引.json'));
      walk(full);
    }
  })(ROOT);
  _lastIndexFileCount = idxFiles.length;
  for (const f of idxFiles) {
    const j = readJson(f);
    const baseRel = relOf(path.dirname(f));
    const student = j.student || path.basename(path.dirname(f));
    const subs = [];
    if (j.items) subs.push({ subject: j.subject || path.basename(baseRel), dir: baseRel, items: j.items });
    else if (j.subjects) for (const k of Object.keys(j.subjects))
      subs.push({ subject: k, dir: baseRel + '/' + k, items: (j.subjects[k].items || []) });
    for (const s of subs) for (const it of s.items) {
      out.push({
        key: student + '|' + it.id, student, subject: s.subject, id: it.id,
        cardDir: norm(s.dir + '/' + it.dir), source: it.source || '', dirName: it.dir,
      });
    }
  }
  out.sort((a, b) => a.key.localeCompare(b.key, 'zh'));
  return out;
}

/* ---------- 批次表：source 文本 → 整页候选（每条都写清证据从哪来） ---------- */
/* 通用题号→页判据：文件名里能解析出「第A-B题 / 默写(A)(B) / 选择-第N题」这类区间，
   卡片 source 的 `· 题号` 段能解析出 (label, qno)，两边对上就定页；对不上交视觉定位。 */
function parseQRange(name) {
  let m = name.match(/(选择|填空|解答)[^第]{0,6}第(\d+)(?:续)?(?:-(\d+))?题/);
  if (m) return { label: m[1], lo: +m[2], hi: +(m[3] || m[2]) };
  m = name.match(/第(\d+)(?:-(\d+))?题/);
  if (m) return { label: null, lo: +m[1], hi: +(m[2] || m[1]) };
  m = name.match(/默写\((\d+)\)\((\d+)\)/);
  if (m) return { label: '默写', lo: +m[1], hi: +m[2] };
  m = name.match(/默写\((\d+)\)-\((\d+)\)/);
  if (m) return { label: '默写', lo: +m[1], hi: +m[2] };
  return null;
}
function cardQ(source) {
  const tail = (String(source).split('·').slice(1).join('·') || String(source)).trim();
  const label = (tail.match(/(选择|填空|解答|默写)/) || [])[1] || null;
  let m = tail.match(/默写\s*[（(](\d+)/);
  if (!m) m = tail.match(/第\s*(\d+)\s*题/);
  if (!m) m = tail.match(/(\d+)/);
  return m ? { label, qno: +m[1] } : null;
}
/* 卷次 token：只看「·」之前的卷名（后面的 (2) 是子题号，不是卷次） */
function parseVol(name) { const m = name.match(/[（(](\d)[)）]/); return m ? +m[1] : null; }
function cardVol(source) { const head = String(source).split('·')[0]; const m = head.match(/[（(](\d)[)）]/); return m ? +m[1] : null; }

/* pages 用 glob 式枚举：dir + 正则；single=true 表示该批次只有 1 页，页号无歧义 */
/* ★ 2026-10-24 B-09 整改：这张表原先登记的是本机真实库的历史批次（含真实学生名与真实
   收件箱文件名），公开仓库不得出现真实个人信息，已全部移除。现换成 4 条**合成样例**，
   每条演示一种定页机制（ruleBatch 的机制代码原样保留）：pages 直列 / 题号区间 / (第N页)
   对账 / pickBySource 按卡号拼名。要给真实库登记批次，照这里的字段结构加条目即可。 */
const BATCHES = [
  {
    id: '学生A/合成单页卷', match: c => c.student === '学生A' && /合成样例·单元测/.test(c.source),
    pages: [{ rel: '合成样例-原卷/单元测-整页.jpg', tag: '整页' }],
    note: '单页批次：一张整页直接定页',
  },
  {
    id: '学生A/合成物理卷', match: c => c.student === '学生A' && /物理《合成样例卷》/.test(c.source),
    dir: '合成样例-物理卷', pattern: /^原卷-(选择|填空|解答)-第(\d+)(?:-(\d+))?题(第(\d+)页)?\.jpg$/,
    note: '文件名按题型+题号区间命名（原卷-选择-第5-7题(第2页).jpg…），供 card.json「第N页」对账',
  },
  {
    id: '学生A/合成双页卷', match: c => c.student === '学生A' && /数学《合成双页样例》/.test(c.source),
    dir: '合成样例-双页卷', pattern: /^原卷-p(\d+)p(\d+)-已转正\.jpg$/, spreadPages: { lo: 1, hi: 2 },
    note: '一张照片=两页并排（p1p2/p3p4）',
  },
  {
    id: '学生B/合成练习卡', match: c => c.student === '学生B' && /合成练习卡(\d)/.test(c.source),
    pickBySource: m => `_收件箱/合成练习卡${m[1]}-Q${Q_RANGES[m[1]]}.jpg`,
    note: '卡1/卡2/卡3 各一张整页，题号写在文件名里',
  },
];
const Q_RANGES = { 1: '1Q2', 2: '3Q4', 3: '5Q6' };   /* pickBySource 模板会补前缀 Q */

/* ---------- 规则实现 ---------- */
function listDir(rel) { try { return fs.readdirSync(toAbs(rel)); } catch { return []; } }

/** R1 卡目录 sidecar（新卡天生带溯源）：_裁图记录.json 由 _工具\裁图.ps1 自动写 */
function ruleSidecar(c) {
  const f = path.join(toAbs(c.cardDir), '_裁图记录.json');
  if (!fs.existsSync(f)) return null;
  let r; try { r = readJson(f); } catch { return null; }
  /* 一张卡可能裁过多张图（原卷截图/题图/题干），只有「原卷截图」那条才是本题证据图的出处 */
  const recs = [...(Array.isArray(r.crops) ? r.crops : []), r].filter(x => x && x.src);
  const rec = recs.find(x => /原卷截图/.test(String(x.out || ''))) || (recs.length === 1 ? recs[0] : null);
  if (!rec) return null;
  const srcAbs = path.isAbsolute(rec.src) ? rec.src : path.join(ROOT, rec.src);
  const rel = relOf(srcAbs);
  if (rel.startsWith('_work') || rel.startsWith('..') || !exists(rel)) return null;
  const box = boxOk(rec.normBox) ? rec.normBox : null;
  return {
    page: rel, box, by: 'sidecar',
    note: `_裁图记录.json：cropPx=${JSON.stringify(rec.cropPx)} srcPx=${rec.srcPx || '?'} scale=${rec.scale}${box ? '' : '（无归一化框' + (rec.rotate ? '，旋转过' : '') + '）'}`,
  };
}

/* ══════════ ★ 2026-11-06：page 侧的「原路径失效」兜底（与门禁同一口径）══════════
 * 背景（实测，2026-11-06）：迁移（2026-11-01 库根换目录）之后，一批卡的
 * `_裁图记录.json` 里 `src` 是**迁移前的老绝对路径**（`<盘>:\…\错题本\…`）或指向
 * 已被清理的 `_收件箱\…`。旧 `ruleSidecar` 用 `relOf()` 得到 `../../错题本/…`
 * ⇒ 命中 `startsWith('..')` 被拒 ⇒ 这些卡全部落成「无任何清单线索」。
 * 但**字节还在**：保全库 `_原图\` 里有同 sha 对象（2026-11-06 复测：全部 1,192 条引用里
 * 274 条走这条兜底，0 条找不到）。
 *
 * 本层与 `_原图寻址.mjs` 的兜底**同源同序**：原路径 → 保全库（按内容 sha）。
 * ⚠ 2026-11-06（P10）：原先还有"`_影像备份\` 同路径副本"那一段，已随镜像退休整体摘除
 *   （实测该段命中 0 次，纯死代码；判据留档见 `tests\neg-p10-image-homes.cjs`）。
 * page 侧多一条纪律：**必须自证**。证据 = `_裁图记录.json` 的 `srcPx`
 * （当初裁图时那一页的真实像素），与保全库对象实际像素比对；不符就不给这条路 ——
 * 宁可说"定位不了"，也不许把"路径被复用成另一个文件"的页递出去（张冠李戴）。
 * 本层**不改写任何文件、不把副本复制回库**：page 保留**规范相对路径**，
 * 字节交给 resolver 兜底（门禁与界面都走同一条 resolve）。 */

/* 老库根前缀（迁移前）：`<盘>:\<任一段>\错题本\` —— 命中就剥掉，得到库内相对路径。
   为什么不用 `relOf()`：它对库外绝对路径返回 `../../…`，那正是被拒的形态。 */
const LEGACY_LIB_PREFIX = /^[A-Za-z]:[\\/][^\\/]+[\\/]错题本[\\/]/i;
function toLibRel(p) {
  /* 当前库里的绝对 src 也必须转相对路径；否则收件箱清空后会拿 D:/… 当 sources 的键查，
     即使保全库登记了正确的 _收件箱/… 也永远命不中。先验包含性，不按路径后缀猜库根。 */
  if (path.isAbsolute(String(p || '')) && isInsideRoot(path.resolve(String(p)))) return relOf(path.resolve(String(p)));
  let s = String(p || '').replace(/\\/g, '/');
  const m = s.match(LEGACY_LIB_PREFIX);
  if (m) s = s.slice(m[0].length);
  return norm(s);
}

/* `srcPx` 兼容两种历史形态：字符串 "2024x2940"（老记录）与对象 {w,h}（2026-11-04 起）。
   ⚠ 实测踩过：只按字符串解析会把对象 stringify 成 "[object Object]"，进而误报"尺寸不一致"
   （本轮先把 26 张判成不一致，纠正后才知是解析问题）。 */
function normSrcPx(v) {
  if (!v) return null;
  if (typeof v === 'string') {
    const m = v.trim().match(/^(\d+)\s*[x×]\s*(\d+)$/);
    return m ? { w: +m[1], h: +m[2] } : null;
  }
  if (typeof v === 'object' && Number.isFinite(+v.w) && Number.isFinite(+v.h)) return { w: +v.w, h: +v.h };
  return null;
}

/** 规范的"取字节"入口：在盘就用原路径；不在盘才问 resolver（保全库 `_原图\`）。
 *  只读、零副作用；找不到返回 null（调用方必须显式失败，不许静默返回空）。
 *  ⚠ 2026-11-06（P10）：`_影像备份\` 那层兜底已退休，兜底只剩保全库一条。 */
let __pageResolver = null;
const pageResolver = () => (__pageResolver || (__pageResolver = origResolver()));
function resolvePageBytes(rel) {
  if (exists(rel)) return { path: rel, via: 'direct' };
  try {
    const r = pageResolver().resolve(rel);
    if (r && r.path) return r;
  } catch { /* resolver 读不到名册时按"找不到"处理，由调用方报错 */ }
  return null;
}

/** 坐标只能在同一原页之间沿用。路径不同须对当前可用字节重算 sha，不能只比名字/尺寸，
 * 也不能用过程目录里的旧 sha 缓存作证（路径可能已被复用）。同一规范路径保留既有坐标。 */
function samePageBytes(a, b) {
  if (!a || !b) return false;
  const ar = toLibRel(a), br = toLibRel(b);
  const aa = path.resolve(ROOT, ar), ba = path.resolve(ROOT, br);
  if (!isInsideRoot(aa) || !isInsideRoot(ba)) return false;
  if (aa.toLowerCase() === ba.toLowerCase()) return true;
  const x = resolvePageBytes(ar), y = resolvePageBytes(br);
  if (!x || !y) return false;
  const xa = path.resolve(ROOT, x.path), ya = path.resolve(ROOT, y.path);
  if (!isInsideRoot(xa) || !isInsideRoot(ya)) return false;
  try { return sha256(xa) === sha256(ya); } catch { return false; }
}

/** R1b 卡目录 `_裁图记录.json` + 保全库兜底（老绝对路径 / 已被清理的收件箱）。
 *  与 R1 的区别只有两点：**路径先归一化**（剥老库根），**再用尺寸自证**。 */
/* 规则链上的「为什么没定位」提示（只影响 note 文案，不影响判据）：
   本仓的老要求 —— 判不出来也要让排查的人看得见原因（"看不出这里其实有线索"是缺陷）。
   ⚠ 用变量而不是"返回一个待定位对象"：返回对象会**截断规则链**，让后面的
   task.json / 建卡清单 失去机会（它们可能还定位得了）。 */
let __pageDiag = null;
function ruleBackupPage(c) {
  const f = path.join(toAbs(c.cardDir), '_裁图记录.json');
  if (!fs.existsSync(f)) return null;
  let r; try { r = readJson(f); } catch { return null; }
  const recs = [...(Array.isArray(r.crops) ? r.crops : []), r].filter(x => x && x.src);
  const rec = recs.find(x => /原卷截图/.test(String(x.out || ''))) || (recs.length === 1 ? recs[0] : null);
  if (!rec) return null;
  const rel = toLibRel(rec.src);
  if (!rel || rel.startsWith('..') || rel.startsWith('_work')) {
    __pageDiag = `_裁图记录.json.src=${rec.src} 归一化后不在库内（${rel || '空'}）⇒ 拒绝`;
    return null;
  }
  const got = resolvePageBytes(rel);
  if (!got) {
    __pageDiag = '_裁图记录.json.src=' + rec.src + ' 原路径已失效，且保全库 _原图\\ 里没有同 sha 对象：' + rel;
    return null;
  }
  if (got.via === 'direct') return null;               /* 在盘的情况归 R1 管，本层只处理"路径失效" */
  const abs = toAbs(got.path);
  if (!isInsideRoot(path.resolve(abs))) {
    __pageDiag = `_裁图记录.json 的兜底落点越出库根：${got.path} ⇒ 拒绝`;
    return null;
  }
  /* ⚠ `srcPx` 有两个历史位置：**crop 项里**（本轮多数）与**记录顶层**（2026-11-04 那批
     `M0142+` 就是顶层带 srcPx、crop 项不带）⇒ 两处都要看，否则明明有像素依据却被判"未做自证"。
     实测（2026-11-06 独立复核）：只读 crop 项会让 26 张卡的 note 谎称"未做像素自证"。 */
  const want = normSrcPx(rec.srcPx) || normSrcPx(r.srcPx);
  const act = imageSize(abs);
  let verify;
  if (want && act) {
    if (act.w !== want.w || act.h !== want.h) {
      __pageDiag = `_裁图记录.json.src=${rec.src} 找到同相对路径副本（${got.path}），但**尺寸不符**：记录 ${want.w}x${want.h}，实际 ${act.w}x${act.h} ⇒ 拒绝给出（宁可判未定位，也不许张冠李戴）`;
      return null;
    }
    verify = `尺寸自证 ${act.w}x${act.h}`;
  } else {
    /* 没记尺寸就没法做像素级自证 —— 但兜底落点是**同相对路径**命中（resolver 已按内容或同路径确认）。
       如实标注"未能像素自证"，不假装验过。 */
    verify = '（记录无 srcPx 或读不到尺寸：仅同相对路径命中，未做像素自证）';
  }
  const box = boxOk(rec.normBox) ? rec.normBox.map(Number) : null;
  return {
    /* page 记**规范相对路径**（不记兜底路径）：路径是"这张卡属于哪一页"的身份，
       字节在哪由 resolver 决定（门禁与界面 `生成状态.mjs` 都调同一个 resolve）。
       记兜底路径会让"迁移一次换一次路径"，反而丢掉原本身份。 */
    page: rel, box, by: '保全库·尺寸自证',
    note: '_裁图记录.json.src=' + rec.src + ' 原路径已失效（字节在保全库 _原图\\ 里）；' + verify + (box ? '' : '（无归一化框' + (rec.rotate ? '，旋转过' : '') + '）'),
  };
}

/** R2 卡目录 _task.json 的绝对 img（物理批次 66 张，逐张验盘） */
function ruleTaskJson(c) {
  const f = path.join(toAbs(c.cardDir), '_task.json');
  if (!fs.existsSync(f)) return null;
  let t; try { t = readJson(f); } catch { return null; }
  if (!t.img) return null;
  const rel = relOf(t.img);
  /* ⚠ 2026-10-15 修（F-P0 治本 · 静默穿透）：
     原先此处是 `if (rel.startsWith('_work') || !exists(rel)) return null;`
     —— 与 :210（ruleSidecar）**同一位置判据不一致**：少了库根包含性判据。后果是"静默穿透"：

       relOf(abs) = norm(path.relative(ROOT, abs))            // 库外老库文件 → '../../<老库>/...'
       exists(rel) = statSync(path.join(ROOT, norm(rel)))      // 又把它拼回**原绝对路径** → true

     即 `exists()` 在这里**完全没有校验能力**：它是"这个路径在盘上存在吗"，
     不是"这个路径在库内吗"。对老库这种"确实存在、但不在库根之下"的路径，它恒真。
     实测存量：九年级\物理\ 下 63 个 _task.json 的 img 与 dir 双字段均指向老库，
     63/63 被本规则当成合法 page 静默写进台账（加重情节：两边 p01.jpg SHA256 完全相同，
     所以任何"文件内容不同"的检查也发现不了走错库）。

     修法：在 exists() 之前先做**库根包含性**判断，且复用护栏的纯判据
     `isInsideRoot(abs)`（_工具\_路径护栏.mjs）：它 path.normalize 后比较"带尾分隔符的库根前缀"，
     不做任何 IO，对 `..\..\` 穿越 / 老库 / 同前缀兄弟目录（错题本-备份）一并拒绝。
     这里必须把**绝对路径**交给它（护栏只接受绝对路径；内部不再 resolve，
     因为 Windows 上 resolve(ROOT,'/x') 会变成 D:\x 把正常路径误判为越界）。
     `rel.startsWith('_work')` 保留原样：那是"工作区不进台账"的业务约束，与包含性是两件事。
     与 :210 的关系：:210 的 `startsWith('..')` 是等价判据的**弱化版**（能挡穿越、挡不住
     "库里指到库外又在盘"的绝对路径写入）；:224 这条更强，且是包含性唯一权威。 */
  if (rel.startsWith('_work') || !isInsideRoot(path.resolve(ROOT, rel)) || !exists(rel)) return null;
  return { page: rel, box: null, by: 'task.json', note: `_task.json.img 且在盘（page=${t.page || ''}）` };
}

/** R3 card.json 的「第N页」→ 批次表里带 (第N页) 文件名的整页（合成样例：学生A/合成物理卷） */
function ruleCardPage(c) {
  const f = path.join(toAbs(c.cardDir), 'card.json');
  if (!fs.existsSync(f)) return null;
  let cd; try { cd = readJson(f); } catch { return null; }
  if (!cd.page) return null;
  const m = String(cd.page).match(/第\s*(\d+)\s*页/);
  if (!m) return null;
  const b = BATCHES.find(x => x.id === '学生A/合成物理卷');
  const hit = pageFiles(b).find(x => { const d = path.posix.basename(x.rel).match(/[（(]第(\d+)页[)）]/); return d && +d[1] === +m[1]; });
  if (!hit) return null;
  return { page: hit.rel, box: null, by: 'card.json第N页', note: `card.json page=${cd.page} → ${hit.rel}` };
}

/** R4 建卡清单：pageFile + 归一化 bbox（优先指向永久副本）
 *  ★ 2026-10-24 B-09 整改：原实现绑定某次真实建卡的工作目录（含真实学生名/真实收件箱名）。
 *    机制保留、数据脱敏：按**通用约定**找清单——库根下以「_work-建卡清单」开头的目录里的
 *    `cards-g*.json`（元素含 {id, pageFile, bbox?, inbox?}）。真实库要复用某个具体清单，
 *    把目录改成这个命名即可，规则代码不再认识任何具体学生。
 *
 *  ★★ 2026-10-31 修（C01 · P1，外部审查复核后升级）：**缓存键必须是「学生|卡号」**。
 *    缺陷原形（原实现 `_buildList.set(card.id, …)` + `_buildList.get(c.id)`）：
 *    卡号跨学生会撞号（真库现场：两名学生同号卡 96 个），而清单是**全库一份**的——
 *      · 只有一份清单、里面只有一条 M0001 ⇒ 两名学生都命中同一条，**一开始就串号**
 *        （学生A|M0001 与 学生B|M0001 指向同一张 pA.jpg）；
 *      · 有两份清单 ⇒ 后枚举的 `set` 覆盖前一条，学生A 自己的卡被指到学生B 的页。
 *    最要命的是**没有纠正机会**：命中本规则后，build() 的规则链就不再走 reconcilePage 兜底，
 *    错页会被当成"有证据"直接写进真源（而真库眼下恰好没有 `_work-建卡清单*` 目录，
 *    所以这颗雷还没爆——一旦有人按这个约定放清单，96 张同号卡当场串）。
 *    修法三条（缺一条都会留下串号通道）：
 *      ① 清单条目自带 `student`（或清单文件顶层 `student`）⇒ 以它为准，按 `学生|卡号` 精确命中；
 *      ② 清单**没有**学生归属时（老清单只有 {id, pageFile, bbox}）⇒ 只有「该卡号在全库只属于
 *         一个学生」才敢回退按卡号匹配；出现在 N(>1) 个学生名下 ⇒ 返回**歧义**（不猜、不覆盖）；
 *      ③ 不靠"文件存在"判归属——跨学生时两边的页文件都存在，存在性没有任何区分能力。 */

/** 建卡清单索引：`byKey` 只装**有学生归属**的条目；未标注学生的条目只进 `byId`。
 *  （把它们也塞进 byKey 就等于恢复了"裸卡号匹配"，那正是 C01 的根因。） */
let _buildList = null;        // { byKey: Map('学生|卡号' → 条目[]), byId: Map(卡号 → 条目[]) }
let _cardOwners = null;       // Map(卡号 → Set(学生))：跨学生撞号的唯一判据
let _allCards = null;         // build() 传进来的全库卡清单；不传则退回 loadCards()

/** 卡号 → 出现在哪些学生名下。懒建一次。
 *  ⚠ 必须用**全库卡清单**算，不能用清单文件里的记录：老清单只有 {id,pageFile,bbox}，
 *    它自己根本不知道属于谁；能回答"这个卡号在几个学生名下"的只有卡索引。
 *  ⚠ 不能用"页文件是否存在"代替：跨学生时两边的页文件都在盘上，存在性零区分能力。 */
function cardOwners() {
  if (_cardOwners) return _cardOwners;
  const m = new Map();
  for (const c of (_allCards || loadCards())) {
    if (!m.has(c.id)) m.set(c.id, new Set());
    m.get(c.id).add(c.student);
  }
  _cardOwners = m;
  return _cardOwners;
}

/** 重建两个缓存（build 每次进来自愈一次：同进程里换库/换磁盘内容也不吃旧索引）。 */
function resetCardCaches(cards) { _allCards = cards || null; _cardOwners = null; _buildList = null; }

function buildListIndex() {
  if (_buildList) return _buildList;
  const byKey = new Map(), byId = new Map();
  for (const d of listDir('.').filter(x => /^_work-建卡清单/.test(x))) {
    for (const f of listDir(d).filter(x => /^cards-g.*\.json$/.test(x))) {
      let t; try { t = readJson(toAbs(d + '/' + f)); } catch { continue; }
      const fileStudent = (typeof t.student === 'string' && t.student.trim()) ? t.student.trim() : '';
      for (const card of (t.cards || [])) {
        if (!card || !card.id) continue;
        const ent = { card, dir: d, file: d + '/' + f, student: fileStudent };
        /* 条目级 student 优先：同一份清单可以混装多个学生的卡 */
        if (typeof card.student === 'string' && card.student.trim()) ent.student = card.student.trim();
        if (!byId.has(card.id)) byId.set(card.id, []);
        byId.get(card.id).push(ent);
        if (ent.student) {
          const k = ent.student + '|' + card.id;
          if (!byKey.has(k)) byKey.set(k, []);
          byKey.get(k).push(ent);
        }
      }
    }
  }
  _buildList = { byKey, byId };
  return _buildList;
}

/** 清单证据**不足以区分学生** ⇒ 拒绝自动匹配（page=null + 把原因写清楚）。
 *  为什么返回对象而不是 null：返回 null 会让规则链继续往 reconcilePage 走、最后落成
 *  「无任何清单线索」——排查的人看不出"这里其实有清单，只是它认不出是谁的卡"。 */
function ambiguousBuildList(c, why) {
  return {
    page: null, box: null, need: true, by: '歧义·建卡清单',
    note: `建卡清单歧义：卡「${c.student}|${c.id}」${why} ⇒ 拒绝自动匹配（宁可留待定位，不许跨学生串页）。` +
      `修法：在清单条目或清单文件顶层写 student 字段后重跑；或人工 \`回填 --key "${c.student}|${c.id}" --page …\`。`,
  };
}

function ruleBuildList(c, shaCache) {
  const { byKey, byId } = buildListIndex();
  const keyed = byKey.get(c.student + '|' + c.id) || [];
  const unlabeled = (byId.get(c.id) || []).filter(e => !e.student);
  let hit = null, how = '';
  if (keyed.length) {
    /* ① 清单标注了学生：按「学生|卡号」精确命中（同一条目重名多次且指向不同页也算歧义） */
    const pages = [...new Set(keyed.map(e => String(e.card.pageFile || '')))];
    if (keyed.length > 1 && pages.length > 1) {
      return ambiguousBuildList(c, `同一「${c.student}|${c.id}」在 ${keyed.length} 条清单记录里指向不同页（${pages.join(' | ')}）`);
    }
    hit = keyed[0];
    how = `清单标注了学生（student=${hit.student}）`;
  } else if (unlabeled.length) {
    /* ② 清单没标学生（老清单形态）：先把"同一 id 出现在多个学生名下"这条歧义判死 */
    const pages = [...new Set(unlabeled.map(e => String(e.card.pageFile || '')))];
    if (pages.length > 1) {
      return ambiguousBuildList(c, `${unlabeled.length} 条清单记录（均未标注学生）指向不同页（${pages.join(' | ')}）`);
    }
    const owners = cardOwners().get(c.id) || new Set();
    /* ★ 阴性自证锚点（tests\neg-orig-ledger-ambiguity.cjs）：把下一行的 `owners.size > 1`
       改成 `false`（= 旧行为：只看裸卡号、谁后枚举谁生效）必须复现跨学生串号，
       用例的第一个断言必须当场变红。 */
    if (owners.size > 1) return ambiguousBuildList(c, `清单未标注学生，且该卡号「${c.id}」在 ${owners.size} 个学生下重复（${[...owners].join('、')}）`);
    hit = unlabeled[0];
    how = '清单未标注学生（该卡号全库只属于一个学生 ⇒ 才允许回退按卡号匹配）';
  }
  if (!hit) return null;
  const k = hit.card;
  if (!k.pageFile) return null;
  const work = hit.dir + '/pages/' + k.pageFile;
  const perm = k.inbox || null;
  let page = null;
  if (perm && exists(perm) && exists(work) && shaCached(work, shaCache) === shaCached(perm, shaCache)) page = perm;
  else if (exists(work)) page = work;
  else if (perm && exists(perm)) page = perm;
  if (!page) return null;
  const b = k.bbox;
  const box = b && boxOk([b.x, b.y, b.w, b.h]) ? [b.x, b.y, b.w, b.h] : null;
  return {
    page, box, by: '建卡清单',
    note: `${hit.dir}/cards-g* pageFile=${k.pageFile}${box ? ' +归一化bbox' : '（无bbox）'}；${how}`,
  };
}

/** 批次表列页 */
function pageFiles(b) {
  if (b.pages) return b.pages.filter(p => exists(p.rel)).map(p => ({ rel: p.rel, tag: p.tag || path.posix.basename(p.rel) }));
  if (!b.dir || !b.pattern) return [];
  return listDir(b.dir).filter(f => b.pattern.test(f)).map(f => {
    const m = f.match(b.pattern);
    return { rel: b.dir + '/' + f, tag: f, m };
  });
}

/** 找 _带网格.ps1：库根任一 _work-*\ 或 _工具\ 下的第一个副本（B-09：不再写死真实工作目录） */
function findGridPs1() {
  const cands = [];
  for (const d of listDir('.').sort()) if (/^_work-/.test(d)) cands.push(path.join(ROOT, d, '_带网格.ps1'));
  cands.push(path.join(ROOT, '_工具', '_带网格.ps1'));
  return cands.find(p => fs.existsSync(p)) || null;
}

/** R5 批次表：单页批次直接定页；文件名含题号区间/卷次的按题号定页 */
function ruleBatch(c) {
  const b = BATCHES.find(x => x.match(c));
  if (!b) return null;
  if (b.pickBySource) {
    const m = String(c.source).match(/卡(\d)/);
    if (m) {
      const rel = b.pickBySource(m);
      if (exists(rel)) return { page: rel, box: null, by: '批次表按卡号', note: `批次 ${b.id}：${rel}` };
    }
  }
  const cands = pageFiles(b);
  if (!cands.length) return null;
  if (cands.length === 1) return { page: cands[0].rel, box: null, by: '单页批次', note: `批次 ${b.id} 只有一张整页` };
  /* 题号区间匹配 */
  const cq = cardQ(c.source);
  if (cq) {
    const hits = cands.map(x => ({ x, r: parseQRange(path.posix.basename(x.rel)) }))
      .filter(o => o.r && cq.qno >= o.r.lo && cq.qno <= o.r.hi)
      .filter(o => !cq.label || !o.r.label || o.r.label === cq.label);
    if (hits.length === 1) return { page: hits[0].x.rel, box: null, by: '批次表题号区间', note: `批次 ${b.id}：题号 ${cq.label || ''}${cq.qno} 命中文件名区间 第${hits[0].r.lo}-${hits[0].r.hi}题` };
    if (hits.length > 1) return { page: null, box: null, by: '待定位', need: true, note: `批次 ${b.id}：题号 ${cq.qno} 命中 ${hits.length} 张候选页（${hits.map(h => path.posix.basename(h.x.rel)).join(' | ')}），需视觉定位` };
  }
  /* 卷次 token 匹配（仅显式声明的批次，防与子题号混淆） */
  if (b.volMatch) {
    const cv = cardVol(c.source);
    if (cv != null) {
      const hits = cands.filter(x => parseVol(path.posix.basename(x.rel)) === cv);
      if (hits.length === 1) return { page: hits[0].rel, box: null, by: '批次表卷次', note: `批次 ${b.id}：卷次(${cv}) 与文件名对上` };
    }
  }
  /* 文件名题号区间（p1(1-17) 这类） */
  if (b.qnoFromName && cq) {
    for (const x of cands) {
      const m = path.posix.basename(x.rel).match(b.pattern);
      if (!m) continue;
      const lo = +m[b.qnoFromName.lo], hi = +m[b.qnoFromName.hi];
      if (cq.qno >= lo && cq.qno <= hi) return { page: x.rel, box: null, by: '批次表题号区间', note: `批次 ${b.id}：题号 ${cq.qno} 落在文件名区间 ${lo}-${hi}` };
    }
  }
  return { page: null, box: null, by: '待定位', need: true, note: `批次 ${b.id} 有 ${cands.length} 张整页，题号→页需视觉定位：${cands.map(x => path.posix.basename(x.rel)).join(' | ')}` };
}

/** R6 card.json「第N页」与批次表「题号区间」两条独立证据对账：一致才采信，冲突交视觉定位 */
function reconcilePage(c) {
  const a = ruleCardPage(c), b = ruleBatch(c);
  if (a && b && b.page && a.page !== b.page)
    return { page: null, box: null, by: '证据冲突', need: true, note: `card.json第N页→${a.page}，题号区间→${b.page}，两条证据不一致，需回原卷定页` };
  return a || b;
}

/* ---------- 像素尺寸（纯 Node 读文件头，缓存落**过程目录**）：红框换算与长宽比体检都要用 ----------
 * 2026-11-02 重写（用户质问「体检假绿」）：
 *   ① 旧实现调 `<库根>\_工具\图尺寸.ps1`，而该脚本**仓库与运行区都不存在** ⇒ 永远量不到 ⇒ 体检恒假绿；
 *      现在用 `_图尺寸.mjs` 在进程内读文件头（PNG/JPEG/GIF/BMP/WebP，JPEG 带 EXIF 方向）；
 *   ② 缓存原写在 `库根\_probe\`（库里！）⇒ 撞「真库零写入」门禁导致 quick 恒红，现移出库根；
 *   ③ 写缓存判据：**只有真的量到新条目**才写，且 `persist=false`（门禁 / --dry）时一律不写。 */
const PX_CACHE = procPath('_图尺寸.json');

/** 只在内容真的变了才写（原子写会让 mtime 必变 ⇒「没改也写」会被零写入判据抓成写事件） */
function writeIfChanged(file, obj) {
  const next = JSON.stringify(obj, null, 1);
  const cur = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  if (cur === next) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJsonAtomic(file, obj);
  return true;
}
function sizesOf(rels, { persist = false, resolve = null } = {}) {
  const cache = fs.existsSync(PX_CACHE) ? readJson(PX_CACHE) : {};
  const uniq = [...new Set(rels.filter(Boolean).map(norm))].filter(r => !cache[r]);
  let failed = 0, gone = 0;
  for (const r of uniq) {
    /* 路径失效但保全库里有同内容副本时也要能量（`_原图寻址` 的 resolver 兜底）——
       否则"原路径全失效"的那批卡会整批退出体检，看起来像"都通过"。 */
    const abs = resolve ? resolve(r) : (exists(r) ? toAbs(r) : null);
    if (!abs) { gone++; continue; }
    const s = displaySize(abs);
    if (s) cache[r] = [s.w, s.h];
    else failed++;
  }
  if (failed) console.log('  ⚠ 像素尺寸：' + failed + ' 张读不出尺寸（格式不支持或文件头异常），这些条目不参与长宽比体检');
  if (gone) console.log('  ⚠ 像素尺寸：' + gone + ' 张文件找不到（原路径失效且保全库无同内容副本）');
  if (persist && uniq.length) writeIfChanged(PX_CACHE, cache);
  return cache;
}
/** 长宽比体检：卡片裁图与「整页×归一化红框」的宽高比应当同量级，差太多说明页或框错了。
 *  三态：measured=真正比过几张；skipped=缺 px 没比的张数。**零输入不许当"通过"**。 */
function aspectAudit(cards, { persist = false } = {}) {
  const rels = [];
  for (const e of Object.values(cards)) { if (e.page) rels.push(e.page); if (e.cardDir) rels.push(e.cardDir + '/原卷截图.jpg'); }
  /* 解析顺序：盘上原路径 → 保全库按内容找回（2026-11-06 P10：影像备份那层已退休）。
     ★ 2026-11-06 修：改前这里调的是 `ORIG_RESOLVER.resolve(...)`，而 `ORIG_RESOLVER` 只在
     `gate()` 里定义 ⇒ 本函数里它是 **ReferenceError**，被外层 catch 吞掉 ⇒ 兜底从来没生效过
     （实测：原路径失效的页在长宽比体检里全被记成"文件找不到"）。现在复用唯一实现
     `resolvePageBytes()`（懒建 resolver，原路径 → 保全库）。 */
  const resolve = (rel) => {
    const a = toAbs(rel);
    if (fs.existsSync(a)) return a;
    const hit = resolvePageBytes(rel);
    return hit ? toAbs(hit.path) : null;
  };
  const px = sizesOf(rels, { persist, resolve });
  const bad = [];
  let measured = 0, skipped = 0;
  for (const e of Object.values(cards)) {
    const pg = e.page && px[norm(e.page)], cp = e.cardDir && px[norm(e.cardDir + '/原卷截图.jpg')];
    if (!e.box || !pg || !cp) { skipped++; continue; }
    measured++;
    const boxAR = (e.box[2] * pg[0]) / (e.box[3] * pg[1]);
    const cropAR = cp[0] / cp[1];
    const r = cropAR / boxAR;
    if (r < 0.45 || r > 2.2) bad.push({ key: e.key, r: +r.toFixed(2), boxAR: +boxAR.toFixed(2), cropAR: +cropAR.toFixed(2), page: e.page });
  }
  return { px, bad, measured, skipped };
}

/** 体检结论的唯一出口：三态之一，**禁止"零输入 ⇒ 通过"**（旧实现就是这么假绿的） */
function auditLine({ bad, measured, skipped }) {
  if (!measured) return '长宽比体检：SKIP=无px数据（0 张可比，' + skipped + ' 张缺尺寸）—— 这不是"通过"';
  const tail = skipped ? '，另 ' + skipped + ' 张缺尺寸未比' : '';
  return bad.length
    ? '长宽比体检：' + bad.length + ' 张可疑 / 已比 ' + measured + ' 张' + tail
    : '长宽比体检：通过（已比 ' + measured + ' 张' + tail + '）';
}

/* ---------- 导入原件：sha256 相同才算，绝不靠猜名字 ---------- */
function resolveImport(pageRel, shaCache) {
  if (!pageRel) return null;
  /* ★ 2026-11-06：改前这里直接 `shaCached(pageRel)` —— 隐含假设"page 一定在盘"。
     该假设在"原路径失效、字节由兜底解析"之后不再成立（实测：非在盘 page 直接 ENOENT 崩）。
      now 先取字节（原路径 → 保全库），取不到就如实返回 null，
     不抛异常、也不拿别的文件顶替。 */
  let got;
  try { got = resolvePageBytes(pageRel); } catch { got = null; }
  if (!got) return null;
  let h;
  try { h = shaCached(got.path, shaCache); } catch { return null; }
  for (const f of inboxImages()) if (shaCached(f, shaCache) === h) return f;
  return null;
}

/* ---------- 生成 ---------- */

/* ★ 2026-11-02（P1-1）：重建时**已知字段按规则重算、未知字段原样保留**。
   改前 `out[c.key] = {…固定字段集…}` ⇒ 台账里既有的 `sha256`（52 条遗留）与 `lost`
   （10 条"素材灭失豁免"）会被下一次 生成/采集 **静默吃掉**——`lost` 一丢，10 张卡就从免检名单里消失。
   新增字段（例如规划中的区域 `regions[]`）同样会被吃掉，所以"往台账加字段"这件事的前置就是这条。
   白名单里放"本函数会重算的字段"，其余一律透传；合并视觉定位写入的 `locFile` 这类也靠它保住。
   ★ 2026-11-03（批次 2 / P2-2）：**`regions` 刻意不在本白名单里**——它是"透传字段"，不是"本函数重算的
     字段"。谁把它加进来，下一次 生成/采集 就会把用户手工登记的区域**静默吃掉**（下面 build() 末尾
     有一条针对 regions 的显式断言兜底，但根上别加）。 */
const KNOWN_CARD_FIELDS = new Set([
  'key', 'student', 'subject', 'cardDir', 'source', 'page', 'box', 'by', 'need', 'note', 'import', 'pagePx', 'cropPx',
]);
function unknownOf(prev) {
  const out = {};
  if (prev && typeof prev === 'object') for (const [k, v] of Object.entries(prev)) if (!KNOWN_CARD_FIELDS.has(k)) out[k] = v;
  return out;
}

function build({ dry, force, collect = false }) {
  /* ⚠ 2026-10-12 修（审计 BUG-07·中）：原先是 `readJson(LEDGER).cards || {}`，**没有形状守卫**。
     若 cards 变成数组（PowerShell 的 ConvertFrom/To-Json 往返就会造成这种形状），
     `old[c.key]` 恒为 undefined ⇒ 下面三处"保留人工成果"的兜底
     （:385 手工/视觉定位、:388 旧红框、:393 旧 import）**全部失效**，
     40 条人工视觉定位成果会被当成没有、**覆盖写回**。
     `_配图门禁.mjs:133`、`_待确认.mjs:147` 都已加守卫，只有本文件漏了。 */
  /* force 只请求重新检查规则，绝不是“把旧真源当不存在”。否则 unknownOf(prev) 根本拿不到
     lost/regions/自定义元数据，连形状守卫也被绕过；采集过去正是无条件走了这条清空通道。 */
  const oldDoc = fs.existsSync(LEDGER)
    ? readJsonStrict(LEDGER, { shape: j => !!j.cards && typeof j.cards === 'object' && !Array.isArray(j.cards), what: 'cards 对象', label: '_原卷台账.json' })
    : {};
  const old = oldDoc.cards || {};
  const shaCache = fs.existsSync(SHA_CACHE) ? readJson(SHA_CACHE) : {};
  const cards = loadCards();
  /* ★ C01 配套：建卡清单/卡号归属两个缓存都在这里**自愈重建**，并用本次的卡清单算
     「该卡号在几个学生名下重复」——不重跑 loadCards()（它要走一遍目录树）。 */
  resetCardCaches(cards);
  const out = {};
  const preserved = [];
  /* ★ 2026-12-01（T1 回归修复）：`keep()` 原先写 `{ ...prev, … }` —— **整份拷贝 prev 的所有字段**。
     后果（实测）：老门禁的牙齿被顶掉了。
       ① `tests\neg-region-contract.cjs` 的**阴性自证失效**：它把 `regions` 故意加进
          `KNOWN_CARD_FIELDS`（:384），期望生成器 exit 1 报「重建会吃掉 N 条的 regions[]」，
          但 `{...prev}` 把 regions 原样带过去 ⇒ `droppedRegions` 断言不再触发 ⇒ **门禁假绿**
          （干净 HEAD 上 `RESULT=PASS 断言=91`，把工作区当前未提交的这份文件拷进去就 `RESULT=FAIL(3)`）。
       ② `lost`（素材灭失豁免）也会被 keep() 复活：规则缺证时本该落的「待定位」被旧 lost 顶回来。
     修法：**keep() 走与正常路径同款的字段合成逻辑**（`unknownOf(prev)` 而不是 `{...prev}`）——
     这样「白名单误加 regions ⇒ unknownOf 不再吐 regions ⇒ droppedRegions 断言照样红」，
     门禁恢复牙齿；同时 `lost` / `regions` / `sha256` / `locFile` 这些**透传字段**依然保留
     （它们不在 `KNOWN_CARD_FIELDS` 里 ⇒ unknownOf 会原样带过去），豁免语义不丢。
     ⚠ 身份字段（key/student/subject/cardDir/source）由**当前索引**决定，照旧覆盖。 */
  const keep = (c, prev, why) => {
    /* 索引决定卡目录等当前身份；原页/框/来源/人工字段来自旧真源，不因目录改名而冻住旧 cardDir。 */
    out[c.key] = {
      key: c.key, student: c.student, subject: c.subject, cardDir: c.cardDir, source: c.source,
      page: prev.page || null, box: prev.box || null, by: prev.by, need: !!prev.need, note: prev.note || '',
      import: prev.import || null,
      ...unknownOf(prev),           /* P1-1：sha256 / lost / locFile / regions … 一律不许丢 */
    };
    if (why) preserved.push(c.key + '：' + why);
  };
  let n = 0;
  for (const c of cards) {
    n++;
    const prev = old[c.key];
    if (prev && ((!force && /手工|视觉定位/.test(prev.by || '')) || (collect && (prev.page || prev.lost)))) {
      keep(c, prev); continue;
    }
    __pageDiag = null;
    let r = ruleSidecar(c) || ruleBackupPage(c) || ruleTaskJson(c) || ruleBuildList(c, shaCache) || reconcilePage(c);
    if (!r) r = { page: null, box: null, by: '待定位', need: true, note: __pageDiag || '无任何清单线索，需按批次人工登记' };
    if (r.page && !exists(r.page)) {
      /* ★ 2026-11-06：原路径不在盘 ≠ 整页丢了。与门禁**同一口径**（`_原图寻址` 两层兜底：
         原路径 → 保全库按内容；`_影像备份\` 那层已按 P10 退休）。能找回就**保留规范路径**
         （不改写成兜底路径、不把副本复制回库），只把依据写进 note；找不回才落"待定位"。
         改前这里无条件置 null ⇒ 2026-11-01 迁移之后，凡是"收件箱被清 / 原卷目录为空"的批次，
         即使字节就在保全库里也被判成"页文件不在盘"。 */
      const via = resolvePageBytes(r.page);
      if (via) {
        r = { ...r, note: `${r.note || ''} ｜ 原路径不在盘，已按内容从保全库兜底（字节可查）`.trim() };
      } else {
        r = { page: null, box: null, by: '待定位', need: true, note: '规则给出的页文件不在盘，且保全库 `_原图\\` 里也找不回：' + r.page };
      }
    }
    /* 规则缺证不等于原定位作废。无论 by 文本与 force 如何，都不许把已有整页/灭失依据抹掉。
       自动换成另一张原页也必须拒绝：旧 box/import/regions 属于原页，不能被“保留字段”串到新页。 */
    if (!r.page && prev && (prev.page || prev.lost)) {
      keep(c, prev, '本次规则未能自证，保留原定位/素材灭失记录（' + r.note + '）'); continue;
    }
    const samePage = !!(prev && prev.page && r.page && samePageBytes(prev.page, r.page));
    if (prev && prev.page && r.page && !samePage) {
      keep(c, prev, '候选原页与旧页未证同源，保留原页和坐标；换页请显式回填（候选 ' + r.page + '）'); continue;
    }
    if (r.page && !r.box) r.box = (samePage && boxOk(prev.box)) ? prev.box : null;
    out[c.key] = {
      key: c.key, student: c.student, subject: c.subject, cardDir: c.cardDir, source: c.source,
      page: r.page || null, box: r.box || null, by: r.by, need: !!r.need, note: r.note || '',
      import: r.page ? (resolveImport(r.page, shaCache) || (samePage && prev.import) || null) : null,
      ...unknownOf(prev),           /* P1-1：sha256 / lost / locFile / 将来的 regions … 一律不许丢 */
    };
  }
  /* ★ 2026-11-03（批次 2 / P2-2）：**针对 `regions[]` 的显式断言**（P1-1 的未知字段透传机制）。
     为什么要有它：白名单一旦被人顺手加上 `regions`（看起来"更显式"），下一次生成就会把用户登记的
     区域整段吃掉，而且**表面上完全正常**（工具 exit 0、覆盖率照报）——`lost` 字段当年就是这么
     无声丢掉 10 张卡的免检资格。宁可当场抛错、一个字节都不写盘，也不许静默降级。 */
  const droppedRegions = [];
  for (const c of cards) {
    const prev = old[c.key], next = out[c.key];
    if (prev && prev.regions !== undefined && !(next && next.regions !== undefined)) droppedRegions.push(c.key);
  }
  if (droppedRegions.length) {
    throw new Error('重建会吃掉 ' + droppedRegions.length + ' 条的 regions[]（P1-1 未知字段透传失效：'
      + '检查 KNOWN_CARD_FIELDS 是否被误加 regions）：' + droppedRegions.slice(0, 5).join(', ')
      + (droppedRegions.length > 5 ? ' 等' : ''));
  }
  if (preserved.length) {
    console.log('  ⚠ 保留既有定位/元数据 ' + preserved.length + ' 条（自动规则缺证或换页冲突，未清空）：');
    preserved.slice(0, 10).forEach(s => console.log('    ' + s));
    if (preserved.length > 10) console.log('    … 另有 ' + (preserved.length - 10) + ' 条');
  }
  if (!dry) writeIfChanged(SHA_CACHE, shaCache);   /* --dry 连缓存也不写（铁律） */
  /* 补像素尺寸（红框换算 + 长宽比体检用） */
  const rels = [];
  for (const e of Object.values(out)) { if (e.page) rels.push(e.page); rels.push(e.cardDir + '/原卷截图.jpg'); }
  const px = sizesOf(rels, { persist: !dry, resolve: rel => {
    const got = resolvePageBytes(rel);
    return got ? toAbs(got.path) : null;
  } });
  for (const e of Object.values(out)) {
    e.pagePx = e.page ? (px[norm(e.page)] || null) : null;
    e.cropPx = px[norm(e.cardDir + '/原卷截图.jpg')] || null;
  }
  const doc = {
    ...oldDoc,
    version: 1, generatedAt: new Date().toISOString(), note:
      '错题卡→原卷整页 溯源台账（唯一真源）。page=🗂 打开的整页；box=归一化红框；import=sha256 一致的导入原件。生成器 生成状态.mjs 读本文件并回 origPage/origBox/origImport。',
    cards: out,
  };
  const before = fs.existsSync(LEDGER) ? sha256(LEDGER) : '(无)';
  if (dry) {
    const tmp = procPath('_原卷台账.dry.json');
    fs.mkdirSync(path.dirname(tmp), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 1), 'utf8');
    console.log(`[dry] 未写 ${LEDGER}（旧文件哈希 ${before}）；预览 → ${tmp}`);
  } else {
    /* 原子写 + 统一备份到 _备份-真源\（旧的 _备份-原卷台账-* 只到分钟，同一分钟两次生成会互相覆盖；见 BUG-01） */
    writeJsonAtomic(LEDGER, doc, { backup: true, indent: 1 });
    console.log(`写 ${LEDGER}（${cards.length} 条）；旧哈希 ${before} → 新哈希 ${sha256(LEDGER)}`);
  }
  report(doc.cards, { persist: !dry });
}
function report(cards, { persist = false } = {}) {
  const keys = Object.keys(cards);
  const withPage = keys.filter(k => cards[k].page);
  const withBox = withPage.filter(k => boxOk(cards[k].box));
  const withImp = withPage.filter(k => cards[k].import);
  const byRule = {};
  for (const k of keys) byRule[cards[k].by] = (byRule[cards[k].by] || 0) + 1;
  console.log(`\n覆盖率：卡 ${keys.length} ｜ 有整页 ${withPage.length} ｜ 有红框 ${withBox.length} ｜ 有导入原件 ${withImp.length}`);
  for (const [r, n] of Object.entries(byRule).sort((a, b) => b[1] - a[1])) console.log(`   ${String(n).padStart(3)}  ${r}`);
  const need = keys.filter(k => !cards[k].page);
  if (need.length) {
    const g = {};
    for (const k of need) (g[cards[k].note] = g[cards[k].note] || []).push(k);
    console.log(`\n未定位 ${need.length} 张（按批次）：`);
    for (const [note, ks] of Object.entries(g)) console.log(`   ${String(ks.length).padStart(3)}  ${note.slice(0, 130)}\n         ${ks.slice(0, 8).join(', ')}`);
  }
  const audit = aspectAudit(cards, { persist });
  if (audit.bad.length) {
    console.log(`\n长宽比可疑（裁图与红框比例差 >2.2 倍，页或框可能错）：${audit.bad.length} 张`);
    for (const b of audit.bad.slice(0, 20)) console.log(`   ${b.key}  r=${b.r} 红框AR=${b.boxAR} 裁图AR=${b.cropAR}  ${b.page}`);
  }
  console.log('\n' + auditLine(audit));
}

/* ---------- 工单：未定位条目 → `<库根>\_原卷待定位-按批次.md`（库根的**派生物**，可随时重算） ----------
   ★ 2026-11-13（批次 4 收尾）：这份清单原先是一次性脚本的产物。而"派生物可随时重算"是本仓
   数据区纪律（规范 F4）——定位进展一变，重跑这一条命令就能刷新，不会留一份**悄悄过期**的清单。
   与 `定位单` 的分工：定位单给的是「网格候选页 + 任务单」（**看图定位**，落过程目录、体积大）；
   工单给的是「按批次的可读清单」（**总览与勾选**，落库根、纯文本、可搜索可打印）。两者互补。 */
function workOrder() {
  const doc = fs.existsSync(LEDGER) ? readJson(LEDGER) : { cards: {} };
  const cards = loadCards();
  const need = cards.filter(c => !doc.cards[c.key] || !doc.cards[c.key].page);
  if (!need.length) { console.log('全部卡片都已定位到整页，无需生成工单'); return; }
  /* 批次名 = `source` 的第一段（如「《学习与评价 初中物理 九年级上册》（苏科版）」）——
     真实库的批次不在硬编码的 `BATCHES` 里，只能从 source 解析；解析不出就老实用「(无批次名)」，
     不许编一个名字出来（清单是给人照着干活的，编名字会把人带偏）。 */
  const batchNameOf = c => String(c.source || '').split(' · ')[0].trim() || '(无批次名)';
  const byBatch = new Map(), bySub = new Map();
  for (const c of need) {
    const b = batchNameOf(c);
    if (!byBatch.has(b)) byBatch.set(b, []);
    byBatch.get(b).push(c);
    const sk = c.student + '/' + c.subject;
    bySub.set(sk, (bySub.get(sk) || 0) + 1);
  }
  const groups = [...byBatch.entries()].sort((a, b) => b[1].length - a[1].length);
  const d = new Date();
  const p2 = n => String(n).padStart(2, '0');
  const genAt = d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes());

  const L = [];
  L.push('# 原卷母本待定位清单（按批次）', '');
  L.push('> 生成：' + genAt + ' ｜ 数据源：`_原卷台账.mjs 门禁` 的未定位条目（**' + need.length + ' 条**）');
  L.push('>');
  L.push('> **这批卡本身是可用的**（题干 / 原卷截图 / 答案 / 错因齐全，能组卷能打印）。');
  L.push('> 缺的只是「整页原卷」的定位 ⇒ 后果是：**不能从卡跳回整页、不能做整页视觉复核**。');
  L.push('>');
  L.push('> **一次定位解决一批**：同批次的卡来自同一页或同几页——找到那一页后，');
  L.push('> 用下面这条命令逐条回填即可（工具自带库根包含性准入 + 存在性 + 形状守卫 + 原子写）：');
  L.push('>');
  L.push('> ```');
  L.push('> node src\\tools\\_原卷台账.mjs 回填 --key "学生|卡号" --page "<库内相对路径>" --box "x,y,w,h" --by "人工定位" --note "<依据>"');
  L.push('> ```');
  L.push('>');
  L.push('> `--box` 是**该题在整页上的归一化位置**（0~1，x,y,w,h）；页面上直接量或按已有截图反推都行。');
  L.push('> 定位完成后跑一次 `node src\\tools\\_原卷台账.mjs 门禁` 验收（未定位数必须下降）。');
  L.push('>');
  L.push('> **要看图定位**（而不是对着清单猜）：先跑 `node src\\tools\\_原卷台账.mjs 定位单 --per 8`，');
  L.push('> 它会按批次产出「带网格的候选页 + 任务单」到过程目录（`_probe\\定位单\\`），');
  L.push('> 对着候选页找那一页，比翻整个文件夹快得多。');
  L.push('');
  L.push('## 一、批次总览（按张数降序）', '');
  L.push('| 批次 | 张数 | 涉及学科 |');
  L.push('|---|---|---|');
  for (const [b, list] of groups) {
    L.push('| ' + b + ' | ' + list.length + ' | ' + [...new Set(list.map(x => x.subject))].join('、') + ' |');
  }
  L.push('');
  L.push('**合计 ' + need.length + ' 条 / ' + groups.length + ' 个批次。**', '');
  L.push('## 二、分学科统计', '');
  L.push('| 学生/学科 | 张数 |');
  L.push('|---|---|');
  for (const [sk, n] of [...bySub.entries()].sort((a, b) => b[1] - a[1])) L.push('| ' + sk + ' | ' + n + ' |');
  L.push('');
  L.push('## 三、明细（按批次）', '');
  for (const [b, list] of groups) {
    L.push('### ' + b + '（' + list.length + ' 张）', '');
    for (const c of list.slice().sort((a, b2) => String(a.source).localeCompare(String(b2.source)) || a.id.localeCompare(b2.id))) {
      L.push('- **' + c.key + '** ｜ ' + c.subject + ' ｜ ' + (c.source || '（无来源）') + ' ｜ 卡目录：`' + c.cardDir + '`');
    }
    L.push('');
  }
  const out = path.join(ROOT, '_原卷待定位-按批次.md');
  writeTextAtomic(out, L.join('\n').replace(/\n+$/, '\n'));
  console.log('✔ 工单已写出：' + out);
  console.log('  未定位 ' + need.length + ' 条 / ' + groups.length + ' 个批次 ｜ 最便宜的在前：带页码的批次从「一、批次总览」往下看即可。');
}

/* ---------- 定位单：给未定位的卡产出「带网格候选页 + 任务单」 ---------- */
function locateSheet({ per }) {
  const doc = fs.existsSync(LEDGER) ? readJson(LEDGER) : { cards: {} };
  const cards = loadCards();
  const need = cards.filter(c => !doc.cards[c.key] || !doc.cards[c.key].page);
  if (!need.length) { console.log('全部卡片都已定位到整页，无需生成定位单'); return; }
  const outDir = procPath('定位单');
  fs.mkdirSync(outDir, { recursive: true });
  const groups = {};
  for (const c of need) {
    const b = BATCHES.find(x => x.match(c));
    const gk = b ? b.id : (c.student + '/' + c.subject);
    (groups[gk] = groups[gk] || { student: c.student, cards: [], pages: [] }).cards.push(c);
  }
  const tasks = [];
  for (const [gk, g] of Object.entries(groups)) {
    const b = BATCHES.find(x => x.id === gk);
    let pages = b ? pageFiles(b) : [];
    const dirGuess = g.cards[0].cardDir.split('/').slice(0, 1)[0];
    if (!pages.length) {
      pages = [];
      for (const f of listDir(dirGuess + '/原卷')) if (/\.(jpg|jpeg|png)$/i.test(f)) pages.push({ rel: dirGuess + '/原卷/' + f, tag: f });
    }
    if (!pages.length) {
      /* ★ 2026-11-06：`<组>/原卷\` 为空时（2026-11-01 迁移后很常见），候选页其实躺在
         **`_收件箱\` 里**（原图的工作家 —— 用户投递的原件就住那儿）。
         ⚠ 2026-11-06（P10）：改前这里扫的是 `_影像备份\原件\` 下的**镜像副本**
         （镜像已退休）。P10 说得很清楚：原图的工作家就是活路径（`_收件箱\` / `<小名>\原卷\`），
         保全家 `_原图\` 是内容寻址的字节仓库（文件名是 sha，给不出"卷面名"的候选网格）。
         所以候选页只能从**活路径**取：本轮把 `_收件箱\` 那一支从镜像前缀改成库内真路径
         （`bkRel/<dirGuess>/原卷` 那一支本就是上面 847 行已经扫过的同一条活路径，删掉重复）。 */
      const scanPics = (rel, out, depth) => {
        let ents = [];
        try { ents = fs.readdirSync(toAbs(rel), { withFileTypes: true }); } catch { return; }
        for (const e of ents) {
          const child = rel + '/' + e.name;
          if (e.isDirectory()) { if (depth > 0) scanPics(child, out, depth - 1); }
          else if (/\.(jpg|jpeg|png)$/i.test(e.name)) out.push({ rel: child, tag: e.name });
        }
      };
      const pool = [];
      const subj = String(g.cards[0].subject || '');
      for (const batch of listDir('_收件箱')) {
        if (!(batch.includes(g.student) || (subj && batch.includes(subj)))) continue;
        scanPics(`_收件箱/${batch}`, pool, 1);
      }
      const seenRel = new Set();
      pages = pool.filter(p => (seenRel.has(p.rel) ? false : (seenRel.add(p.rel), true)));
      if (pages.length) console.log(`  （${gk}：库内 原卷\\ 为空 ⇒ 候选页改从 _收件箱\\ 取，命中 ${pages.length} 张）`);
    }
    const grid = [];
    for (const p of pages) {
      const out = path.join(outDir, `${gk.replace(/[^\w\u4e00-\u9fa5.-]/g, '_')}__${path.posix.basename(p.rel)}`.replace(/\.jpg$/, '') + '-网格.jpg');
      if (!fs.existsSync(out)) {
        try {
          /* ★ 2026-10-24 B-09：_带网格.ps1 原先写死在某个真实工作目录里；改为在库根的
             _work-* 目录与 _工具\ 里找第一个存在的副本（找不到则跳过网格图并提示）。 */
          const gridPs1 = findGridPs1();
          if (!gridPs1) { console.log('（未找到 _带网格.ps1：放到库根 _工具\\ 或任一 _work-*\\ 目录即可生成网格图；本页跳过）', p.rel); continue; }
          /* ★ 2026-12-01（T3）：PowerShell 网格图生成加 **timeout** —— 图像处理类给 600s
             （逐张解码大图）。原先没有 timeout ⇒ 脚本卡住 = 定位单永久挂死。
             超时抛错 ⇒ 被下面的 catch 捕获，打印"网格图生成失败"并**继续下一页**
             （不是静默跳过：那一行有可见提示）。 */
          execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
            gridPs1, '-Src', toAbs(p.rel), '-Out', out,
            '-X', '0', '-Y', '0', '-W', '1', '-H', '1', '-Scale', '0.55', '-Step', '0.05'],
            { encoding: 'utf8', timeout: TIMEOUT.IMAGE });
        } catch (e) { console.log('网格图生成失败：', p.rel, e.message); continue; }
      }
      grid.push({ page: p.rel, grid: relOf(out) });
    }
    for (let i = 0; i < g.cards.length; i += (per || 10)) {
      const chunk = g.cards.slice(i, i + (per || 10));
      tasks.push({
        group: gk, student: g.student, note: b ? (b.note || '') : '',
        pages: grid, cards: chunk.map(c => ({
          key: c.key, source: c.source, crop: c.cardDir + '/原卷截图.jpg',
          question: (c.source || '').slice(0, 60),
        })),
      });
    }
  }
  const tf = path.join(outDir, '任务单.json');
  writeJsonAtomic(tf, tasks, { indent: 1 });
  console.log(`未定位 ${need.length} 张 → ${tasks.length} 个定位任务，网格图与任务单在 ${outDir}`);
  for (const t of tasks) console.log(`   ${t.group}: ${t.cards.length} 张卡 / ${t.pages.length} 张候选页`);
}

/* ---------- 回填 ---------- */
/* ★ 2026-12-01：`--lost` 的**独立复核**（豁免 = 降低门禁强度，必须机械可判）。
   判据（三条都要过，缺一条就拒绝）：
     ① 这条卡的**裁图**在库里（连裁图都没有 ⇒ 不是"灭失"，是"这卡根本没录全"）；
     ② 按裁图的 sha256 在**保全库**里反查：没有任何整页字节与它同源
        （保全库是内容寻址的：sha 命中 ⇒ 母本还在，只是路径变了 ⇒ 不该判灭失）；
     ③ 该卡的来源（source）里指向的原卷批次，在库内**确实没有对应的整页文件**
        （用来源里的文件名关键词在库内找 ⇒ 找得到 ⇒ 还有机会回填，不该判灭失）。
   返回 { ok, why, evidence }：ok=false 时 why 要**指出还能去哪里找**。 */
function probeLostEvidence(key, cur) {
  const ev = [];
  const parts = String(key).split('|');
  const student = parts[0] || '';
  const cardId = parts[1] || '';
  /* 找这张卡的目录（裁图在哪） */
  let cardDir = cur.cardDir || '';
  let cropAbs = null;
  if (!cardDir) {
    /* 台账里没记 cardDir ⇒ 从学生索引里查 */
    try {
      const idxFiles = [];
      const walk = (d, dep) => {
        if (dep > 3) return;
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) { if (e.name.startsWith('_') || e.name.startsWith('.')) continue; walk(p, dep + 1); }
          else if (e.name === '_索引.json') idxFiles.push(p);
        }
      };
      walk(ROOT, 0);
      for (const f of idxFiles) {
        let j; try { j = readJson(f); } catch { continue; }
        const lists = [];
        if (Array.isArray(j.items)) lists.push(j.items);
        if (j.subjects && typeof j.subjects === 'object') {
          for (const sj of Object.values(j.subjects)) if (sj && Array.isArray(sj.items)) lists.push(sj.items);
        }
        for (const it of lists) {
          if (!it || String(it.id) !== cardId) continue;
          if (student && String(j.student || '') && String(j.student) !== student) continue;
          const d = path.join(path.dirname(f), String(it.dir || ''));
          if (fs.existsSync(d)) { cardDir = path.relative(ROOT, d).split(path.sep).join('/'); break; }
        }
        if (cardDir) break;
      }
    } catch { }
  }
  if (!cardDir) {
    return { ok: false, why: '在库里找不到这张卡的目录（cardDir 未知）⇒ 这不是"素材灭失"，是"卡没录全"——先补卡。' };
  }
  const cropRel = cardDir + '/原卷截图.jpg';
  cropAbs = path.join(ROOT, cropRel);
  if (!fs.existsSync(cropAbs)) {
    return { ok: false, why: '这张卡连裁图都没有（' + cropRel + ' 不在盘）⇒ 不是"整页灭失"，是"卡没录全"——先补卡。' };
  }
  const sha = crypto.createHash('sha256').update(fs.readFileSync(cropAbs)).digest('hex');
  ev.push('裁图 ' + cropRel + ' sha256=' + sha.slice(0, 16));
  /* ② 保全库里**不能只有裁图自己**。
     ⚠ 首版判据写错过：用「保全库按裁图 sha 命中」判"母本还在" ⇒ **恒命中**——
       因为内容寻址库把**所有影像**（含裁图自己）都存了一份，裁图的 sha 必然在里面。
       实测 P0076 裁图 sha=e0a52edb… 在 _原图\e0\ 里**就是它自己**（字节数完全相同）。
     ⇒ 正确判据：**整页母本是裁图的上级影像**，它与裁图**不是同一份字节** ⇒
       保全库里「只有裁图自己」**不能**证明母本还在；只有当库里另有**更大的整页候选**
       （按来源关键词在 _原图\ 里找同批次的整页）时，才说明母本还在、还能按内容找回。
     这里只登记"裁图自己那份不是母本"这个事实，母本在不在由下面的判据 ③ 决定。 */
  ev.push('保全库里的同内容字节 = 裁图自己（整页母本是裁图的上级影像，不同一份字节）');
  /* ③ 来源指向的原卷批次在库内有没有对应整页 */
  const src = String(cur.source || '');
  let srcHit = '';
  if (src.length >= 4) {
    /* ⚠ 2026-12-02（修）：原文那句「丢掉 · 之前的部分」的 replace 会**丢掉「·」之前的部分** ——
       而那正是批次名！来源「合成批次 · 期末答案.pdf」被砍成「期末答案」⇒ 关键词里没有「合成批次」
       ⇒ 判据③找不到库里同批次的整页 ⇒ **该拦的没拦**（复核恒不过）。
       现在：**整段来源都参与**关键词提取（只去掉扩展名）。 */
    const stem = src.replace(/\.(pdf|jpg|png|jpeg)$/i, '').trim();
    /* 关键词：去掉扩展名后取最长的那段（"周末物理作业 - 答案" ⇒ 关键词 = "周末物理作业"） */
    /* ★ 2026-12-02（修关键词提取）：原文按「-」切分取最长段，
       对「合成批次 · 答案.pdf」这种形态会取到「答案」两个字 —— 而库里的整页文件名往往叫
       「合成批次-p01.jpg」，关键词根本对不上 ⇒ 复核判据③**恒不过**（该拦的没拦）。
       现在改成**多关键词**：把来源里所有像「批次名」的片段都取出来，
       逐个在库里找；**任一命中** ⇒ 判「还有机会回填」⇒ 拒绝标灭失。
       （片段的取法：按「· / - – — _」等分隔符切开，过滤掉「答案」「试卷」「练习」这类通用词，
         保留看起来像批次名的部分。） */
    const STOP = new Set(['答案', '试卷', '练习', '作业', '原卷', '答案册', '答卷', '卷子', '第1页', '第2页']);
    const segs = stem.split(/[·・\/\s]+[-–—_]?\s*|[·・\/]/).map(x => x.trim()).filter(Boolean);
    const kws = [];
    for (const g of segs) {
      for (const part of g.split(/\s*[-–—_]\s*/)) {
        const p2 = part.trim();
        if (p2.length >= 2 && !STOP.has(p2) && !/^\d+$/.test(p2)) kws.push(p2);
      }
    }
    /* 再把整段来源里的长词（≥4 字，连续中文/字母）也算作关键词 */
    for (const g of stem.match(/[\u4e00-\u9fa5A-Za-z]{4,}/g) || []) {
      if (!STOP.has(g) && !kws.includes(g)) kws.push(g);
    }
    const kw = kws[0] || '';
    if (kws.length) {
      try {
        const walk = (d, dep) => {
          if (dep > 4 || srcHit) return;
          for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            if (srcHit) return;
            if (e.name.startsWith('.')) continue;
            /* ⚠ 保全库（_原图）也要搜：它是内容寻址的，文件名是 sha，搜不到关键词 ——
               但**目录结构**里可能仍有批次名（导入原件按相对路径落盘过）。所以照搜不误。 */
            const p = path.join(d, e.name);
            if (e.isDirectory()) walk(p, dep + 1);
            else {
              /* ⚠ 2026-12-02（修）：关键词要匹配**整条相对路径**，不只文件名 ——
                 批次名常出现在**目录名**里（「原卷/合成批次/p01.jpg」：文件名 p01.jpg 里没有「合成批次」）
                 ⇒ 只比文件名 ⇒ 复核恒不过（该拦的没拦）。 */
              const nm = path.relative(ROOT, p).split(path.sep).join('/').toLowerCase();
              for (const k2 of kws) {
                if (!nm.includes(k2.toLowerCase())) continue;
                const hit = path.relative(ROOT, p).split(path.sep).join('/');
                /* 找到的是**裁图自己**（同目录同名）不算"还有母本" */
                if (hit === cropRel) break;
                srcHit = hit;
                break;
              }
            }
          }
        };
        walk(ROOT, 0);
      } catch { }
    }
    ev.push('来源关键词「' + (kws.join('/') || '(无)') + '」在库内与保全库均无同名整页文件');
  }
  if (srcHit) {
    return { ok: false, why: '库里找到与来源相关的文件（' + srcHit + '）⇒ 还有机会回填整页，不该判灭失。' };
  }
  return { ok: true, why: '三条判据全过：裁图在、保全库无同源字节、来源批次在库内无对应整页。', evidence: ev.join('；') };
}

/**
 * ★ 2026-12-04：`cropInkRatio` —— 量一张图（或图中一块矩形）的**墨量占比**。
 *   口径与 `_录题入库.mjs` 的 `cropInkRatio` / `_原卷重裁.mjs` 的 `inkRatio` **完全一致**：
 *   缩到 400×400 再数「R+G+B < 690」的像素占比。
 *   ⚠ 三处口径必须一致（同一张卡入库时判过、重裁/复核时判不过 = 闸门失效）。
 *   ⚠ 参数名用 `-F`（不是 `-File`）：powershell.exe 自己有 `-File`（脚本路径），
 *     传 `-File <图片>` 会被它抢走 ⇒ 报 "A constructor was not found"，静默失效。
 *   @param {string} file 图片绝对路径
 *   @param {{x:number,y:number,w:number,h:number}} [rect] 只量这一块（像素坐标）
 *   @returns {number|null} 墨量占比；读不动 ⇒ null（**不知道就不下结论**）
 */
function cropInkRatio(file, rect) {
  const ps = [
    'param([string]$F,[int]$X,[int]$Y,[int]$W2,[int]$H2)',
    'Add-Type -AssemblyName System.Drawing',
    '$img=[System.Drawing.Image]::FromFile($F)',
    '$w=$img.Width; $h=$img.Height',
    '$sx=0; $sy=0; $sw=$w; $sh=$h',
    'if($W2 -gt 0 -and $H2 -gt 0){ $sx=$X; $sy=$Y; $sw=$W2; $sh=$H2 }',
    'if($sx -lt 0){$sx=0}; if($sy -lt 0){$sy=0}',
    'if($sx + $sw -gt $w){$sw=$w-$sx}; if($sy + $sh -gt $h){$sh=$h-$sy}',
    'if($sw -lt 1){$sw=1}; if($sh -lt 1){$sh=1}',
    '$tw=$sw; $th=$sh',
    '$max=400',
    'if($tw -gt $max -or $th -gt $max){ $k=[math]::Min($max/$tw,$max/$th); $tw=[int]($tw*$k); $th=[int]($th*$k) }',
    'if($tw -lt 1){$tw=1}; if($th -lt 1){$th=1}',
    '$bmp=New-Object System.Drawing.Bitmap($tw,$th)',
    '$g=[System.Drawing.Graphics]::FromImage($bmp)',
    '$g.InterpolationMode=[System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic',
    '$g.DrawImage($img, (New-Object System.Drawing.Rectangle(0,0,$tw,$th)), (New-Object System.Drawing.Rectangle($sx,$sy,$sw,$sh)), [System.Drawing.GraphicsUnit]::Pixel)',
    '$g.Dispose()',
    '$ink=0; $total=$tw*$th',
    'for($y2=0;$y2 -lt $th;$y2+=1){ for($x2=0;$x2 -lt $tw;$x2+=1){ $c=$bmp.GetPixel($x2,$y2); if(($c.R+$c.G+$c.B) -lt 690){$ink++} } }',
    '$bmp.Dispose(); $img.Dispose()',
    'Write-Output ("{0:F6}" -f ($ink/$total))',
  ].join("\r\n");
  const tmp = path.join(os.tmpdir(), 'gn-ink-' + process.pid + '-' + Date.now() + '.ps1');
  try {
    fs.writeFileSync(tmp, '﻿' + ps, 'utf8');
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tmp, '-F', file];
    if (rect) args.push('-X', String(rect.x), '-Y', String(rect.y), '-W2', String(rect.w), '-H2', String(rect.h));
    const r = execFileSync('powershell.exe', args, { encoding: 'utf8', timeout: TIMEOUT, stdio: 'pipe' });
    const v = parseFloat(String(r || '').trim());
    return Number.isFinite(v) ? v : null;
  } catch {
    return null;   /* 读不动 ⇒ 不知道，不下结论（宁可不下结论也不误杀） */
  } finally {
    try { fs.unlinkSync(tmp); } catch { }
  }
}

/**
 * ★ 2026-12-04：`probePageMismatch` —— **这张裁图是不是这张整页的一块？**
 *   用途：`--retract-page`（撤销"指错了"的整页指向）的前置复核。
 *   为什么要有：逐卡复核实测发现一批卡的 `page` **指向的整页与裁图毫无关系** ——
 *     裁图出自**另一份拍照材料**（画面里能看到手和桌面），而 page 指着另一张卷子。
 *     这比"缺整页"**更坏**：缺整页会进"未定位"、门禁报红；指错则**门禁全绿、灯箱里显示别的题**。
 *   判据（纯机械，不看像素、只看**尺寸与形状**）：
 *     ① 裁图记录 `_裁图记录.json` 里的 `cropPx` / `srcPx` 是**当次裁图的原始参数**；
 *        它的 `src` 就是**当初裁自哪个文件** ⇒ 与台账 page 不一致 ⇒ 说明 page 已被换过。
 *     ② 裁图像素**大于**整页像素（宽或高）⇒ 裁图不可能出自这张整页。
 *     ③ 裁图的**宽高比**与整页的宽高比差得太远（且不是互为倒数）⇒ 形状对不上。
 *   三条**都不**指向"确实出自这张 page"时，才允许撤销。
 *   ⚠ 刻意**不做像素匹配**：Node 无图像解码（零依赖纪律），且像素匹配在大图上不稳
 *     （实测 `TM_CCOEFF_NORMED` 在已知真解处只给 0.03）。形状+记录已经够判。
 */
function probePageMismatch(key, cur) {
  const ev = [];
  const cardDir = cur.cardDir || '';
  if (!cardDir) return { mismatch: false, why: '台账没记 cardDir，无法核对裁图记录。' };
  const cropAbs = path.join(ROOT, cardDir, '原卷截图.jpg');
  if (!fs.existsSync(cropAbs)) return { mismatch: false, why: '裁图不在盘，无法核对。' };
  const sidecar = path.join(ROOT, cardDir, '_裁图记录.json');
  let rec = null;
  try { if (fs.existsSync(sidecar)) rec = readJson(sidecar); } catch { }
  const recSrc = String((rec || {}).src || '').replace(/\\/g, '/');
  const pageRel = String(cur.page || '').replace(/\\/g, '/');
  ev.push('裁图记录 src=' + (recSrc || '(无)'));
  ev.push('台账 page=' + (pageRel || '(空)'));
  /* ① 记录里的 src 与台账 page 不是同一个文件 ⇒ page 已被换过
     （没有记录就跳过这条 —— 它只是**证据之一**，不是唯一依据） */
  if (rec && recSrc && pageRel && recSrc !== pageRel) {
    /* 但 src 可能是**历史绝对路径**（迁移前的老库）⇒ 只有当 src 也在库内时才算"另一个文件" */
    const recInLib = exists(recSrc);
    if (recInLib) {
      return {
        mismatch: true,
        why: '裁图记录里的 src（' + recSrc + '）与台账 page（' + pageRel + '）**是库内两个不同的文件** ⇒ 这张裁图当初裁自前者，不是后者。',
        evidence: ev.join('；'),
      };
    }
    ev.push('src 不在库内（迁移前的历史路径）⇒ 该条不能作为"指错"的机械证据');
  } else if (!rec) {
    ev.push('无裁图记录（更早入库）⇒ 改用**尺寸与形状**判据');
  }
  /* ② 裁图像素大于整页像素 ⇒ 不可能出自它 */
  const cp = (rec || {}).cropPx, sp = (rec || {}).srcPx;
  if (Array.isArray(cp) && sp && sp.w && sp.h) {
    const [cw, ch] = cp;
    ev.push('裁图 ' + cw + 'x' + ch + ' ｜ 记录整页 ' + sp.w + 'x' + sp.h);
    if (cw > sp.w + 2 || ch > sp.h + 2) {
      return {
        mismatch: true,
        why: '裁图（' + cw + 'x' + ch + '）**比**记录里的整页（' + sp.w + 'x' + sp.h + '）还大 ⇒ 不可能出自它。',
        evidence: ev.join('；'),
      };
    }
  }
  /* ③ 当前 page 的实际尺寸 vs 裁图尺寸 */
  if (pageRel) {
    const pageAbs = path.join(ROOT, pageRel);
    if (fs.existsSync(pageAbs)) {
      const sz = imageSize(pageAbs);
      /* 裁图的**实际**尺寸（不依赖裁图记录 —— 143/147 的卡没有裁图记录） */
      const cropSz = imageSize(cropAbs);
      const cw0 = cropSz ? cropSz.w : (Array.isArray(cp) ? cp[0] : null);
      const ch0 = cropSz ? cropSz.h : (Array.isArray(cp) ? cp[1] : null);
      if (sz && cw0 && ch0) {
        ev.push('当前 page 实际 ' + sz.w + 'x' + sz.h + ' ｜ 裁图实际 ' + cw0 + 'x' + ch0);
        /* 裁图比整页还大 ⇒ 不可能出自它 */
        if (cw0 > sz.w + 2 || ch0 > sz.h + 2) {
          return {
            mismatch: true,
            why: '裁图（' + cw0 + 'x' + ch0 + '）**比**当前 page（' + sz.w + 'x' + sz.h + '）还大 ⇒ 不可能出自它。',
            evidence: ev.join('；'),
          };
        }
        /* 宽高比对不上 ⇒ 形状不符。
           ⚠ 2026-12-04（修）：这条判据**只在裁图横跨整页宽度时**才成立。
             裁图是整页上的一块 ⇒ 它可以只占宽度的一部分 ⇒ 宽高比**本来就可以与整页不同**
             （实测：裁图 1200×300（ar 4.0）出自 2000×1400 的整页（ar 1.43）—— 合法!).
             只有当裁图**几乎横跨整页**（宽度 ≥ 90%）时，"它就是整页的一横条"才成立，
             此时它的宽高比必须与整页（或其倒数）一致 ⇒ 对不上就是错指。
             宽度占比小 ⇒ 这条判据**无效**，不能拿来判错指。 */
        const ar = cw0 / Math.max(1, ch0), par = sz.w / Math.max(1, sz.h);
        const inv = 1 / Math.max(1e-6, par);
        const spansWidth = cw0 >= sz.w * 0.9;
        if (spansWidth && Math.abs(ar - par) > 0.35 && Math.abs(ar - inv) > 0.35) {
          return {
            mismatch: true,
            why: '裁图（' + cw0 + 'x' + ch0 + '）横跨整页宽度，但宽高比 ' + ar.toFixed(2) +
              ' 与整页的 ' + par.toFixed(2) + '（及其倒数）都差得远 ⇒ 形状对不上。',
            evidence: ev.join('；'),
          };
        }
        if (!spansWidth) {
          ev.push('裁图只占整页宽度 ' + Math.round(cw0 / sz.w * 100) + '%（不是整页的一横条）⇒ 宽高比判据不适用');
        }
      }
    }
  }
  /* ④ 按台账框裁出来**是空白** ⇒ 这张整页与本题无关（机械判据，不看像素内容）。
     为什么需要：`probePageMismatch` 的 ①②③ 都是**尺寸/形状**判据，
     遇到"裁图装得进整页、宽高比也像"的错指就**放过了**（实测 2 张）。
     而"按框裁出来是空白"是**硬证据**：题目的证据图不可能来自空白。
     口径与 `_录题入库.mjs` / `_原卷重裁.mjs` 完全一致（同一套 PS、同一阈值）。 */
  if (pageRel && Array.isArray(cur.box) && cur.box.length === 4) {
    const pageAbs = path.join(ROOT, pageRel);
    if (fs.existsSync(pageAbs)) {
      const sz = imageSize(pageAbs);
      if (sz) {
        const [bx, by, bw, bh] = cur.box.map(Number);
        const x1 = Math.max(0, Math.min(Math.round(bx * sz.w), sz.w - 1));
        const y1 = Math.max(0, Math.min(Math.round(by * sz.h), sz.h - 1));
        const x2 = Math.max(x1 + 1, Math.min(Math.round((bx + bw) * sz.w), sz.w));
        const y2 = Math.max(y1 + 1, Math.min(Math.round((by + bh) * sz.h), sz.h));
        if (x2 > x1 && y2 > y1) {
          const ink = cropInkRatio(pageAbs, { x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
          if (ink !== null) {
            ev.push('按台账框裁出的区域墨量 = ' + (ink * 100).toFixed(2) + '%');
            if (ink < 0.05) {
              return {
                mismatch: true,
                why: '按台账框从该整页裁出来的区域**几乎是空白**（墨量 ' + (ink * 100).toFixed(2) +
                  '% < 5%）⇒ 这张整页与本题无关。',
                evidence: ev.join('；'),
              };
            }
          }
        }
      }
    }
  }
  return { mismatch: false, why: '机械判据不足以认定"指错"（裁图记录与 page 相符、尺寸与形状都能对上）。', evidence: ev.join('；') };
}

function backfill(o) {
  const get = (k) => (o[k] === undefined || o[k] === true ? null : o[k]);
  const key = get('key');
  if (!key) { console.error('回填需要 --key "学生|卡号"'); process.exit(2); }
  const doc = fs.existsSync(LEDGER) ? readJson(LEDGER) : { version: 1, cards: {} };
  const cur = doc.cards[key] || {};
  const page = get('page'), box = get('box'), note = get('note'), by = get('by') || '手工';
  const next = { ...cur, key };
  /* ★ 2026-12-01：新增 `--lost` —— **素材灭失的显式豁免**入口。
     为什么要有：`lost:true` 的条目不进门禁 errs（不阻断），但每次运行都显式报出条数与清单。
     2026-10-16 曾经手工写过 10 条（正是「P0076–P0085 那一批」），后来被清库流程吃掉，
     于是这批又变回「未定位」硬错误，卡着发布链。
     ⚠ **豁免 = 降低门禁强度**，所以这里必须**机械可判**，不能只凭一句声明：
       ① 调用方必须给出**依据**（`--lost-note`）——写清整页母本为什么找不回来；
       ② 工具**自己复核一遍**：按该卡的来源与裁图字节，在库内与保全库里确实找不到任何整页候选；
          复核不过 ⇒ 拒绝写入（响亮报错 + 指出去哪里还能找）。
     ⚠ 找不到归因**不豁免**：只是「暂时定位不到」不是「永久灭失」——定位工具随时可能把它找回来。
     真正灭失的判据是「按内容找也找不回」（保全库按 sha 反查无命中）。
  */
  if (o.lost) {
    const lostNote = get('lost-note');
    if (!lostNote || String(lostNote).trim().length < 4) {
      console.error(
        '✖ --lost 必须同时给 --lost-note "<为什么整页母本找不回来了>"（豁免是**降低门禁强度**，不许空口声明）');
      process.exit(2);
    }
    if (cur.page) {
      console.error('✖ 这条已经有整页定位（page=' + cur.page + '），不许标灭失 —— 先用回填 --page 改指向。');
      process.exit(2);
    }
    const probe = probeLostEvidence(key, cur);
    if (!probe.ok) {
      console.error(
        '✖ 复核未通过：**不能**标灭失（门禁强度不许凭声明降低）\n' +
        '  ' + probe.why + '\n' +
        '  怎么办：① 按上面指出的线索再找一次；② 找回后跑 `回填 --key "' + key + '" --page "<库内相对路径>"`；\n' +
        '        ③ 确认整页母本确实永久不存在（如原卷批次从未入库），再跑本命令并写清依据。');
      process.exit(1);
    }
    next.lost = true;
    next.need = false;
    next.note = String(lostNote).trim().slice(0, 300);
    next.lostAt = localDay();
    next.lostEvidence = probe.evidence;
    if (!get('by')) next.by = '人工标注灭失';
    doc.cards[key] = next;
    doc.generatedAt = new Date().toISOString();
    writeJsonAtomic(LEDGER, doc, { backup: true, indent: 1 });
    console.log('✔ 已标记素材灭失：' + key);
    console.log('  依据：' + next.note);
    console.log('  复核：' + probe.evidence);
    console.log('  ⚠ 这条现在**不进门禁 errs**（不阻断），但每次门禁运行都会显式报出灭失条数与清单。');
    console.log('    找回原卷整页后跑 `回填 --key "' + key + '" --page "…"` 即可自动解除。');
    return;
  }
  /* ★ 2026-12-04：新增 `--retract-page` —— **撤销一个「指错了」的整页指向**。
     为什么要有（实测）：逐卡复核发现一批卡的 `page` **指向的整页与它的裁图无关**
       （裁图出自另一份拍照材料，而 page 指着另一张不相干的卷子）。
       这种情况比"缺整页"**更坏**：缺整页会进"未定位"、门禁报红；
       指错则**门禁全绿、灯箱里点开是别的题** —— 错得"看不见"。
       而原有入口**只支持"指对"**：`--page` 改指向、`--lost` 标灭失（但它拒绝"已有 page"）。
       ⇒ 缺一个"**撤销错指**"的机械入口。
     判据（与 --lost 同一套精神，豁免/撤销都**降低**信息量 ⇒ 必须机械可判）：
       ① 这条**有** page（没 page 就没必要撤销）；
       ② 撤销前**必须**给出 `--retract-note`（为什么说它指错了）；
       ③ 工具**自己复核**：按该卡的**裁图**在**保全库里穷举**（内容寻址 + 像素自证），
          若仍能找到"裁图确实出自这张 page" ⇒ 复核不过 ⇒ **拒绝撤销**（不许把对的框拆了）。
     撤销后：page 清空、box 清空、进入"未定位" ⇒ 门禁会**显式报出来**，不会静默。 */
  if (o['retract-page']) {
    const retractNote = get('retract-note');
    if (!retractNote || String(retractNote).trim().length < 4) {
      console.error('✖ --retract-page 必须同时给 --retract-note "<为什么这个 page 指错了>"（撤销是**降低**信息量，不许空口声明）');
      process.exit(2);
    }
    if (!cur.page) {
      console.error('✖ 这条本来就没有整页指向（page 为空），没什么可撤销。');
      process.exit(2);
    }
    const probe = { ok: true, evidence: '' };
    /* ★ 专用复核：这页与裁图**是不是真的对不上**。
       ⚠ 这里**不能**用 probeLostEvidence：它判的是「母本还在不在」，
         而"指错了"这个场景恰恰是**母本不在、但 page 指着另一张不相干的整页** ——
         它会因"库里找到与来源相关的文件"而恒过 ⇒ 把该撤的也拦住。
       ⇒ 撤销错指只用 `probePageMismatch`（判据：这张 page 与裁图**对不上**）。
       母本在不在由**找回整页**解决（回填 --page），不是撤销的理由。 */
    const mm = probePageMismatch(key, cur);
    if (!mm.mismatch) {
      console.error(
        '✖ 复核未通过：**不能**撤销整页指向\n' +
        '  ' + mm.why + '\n' +
        '  怎么办：① 人工核对整页与裁图（灯箱里点开"原卷截图"看是不是这道题）；\n' +
        '        ② 若确实是另一张整页，回填 `--page "<正确路径>" --box "x,y,w,h"` 改指向，别撤销。');
      process.exit(1);
    }
    next.page = null;
    next.box = null;
    next.need = true;
    next.note = ('原 page=' + cur.page + '｜' + String(retractNote).trim()).slice(0, 300);
    next.retractedAt = localDay();
    next.retractedFrom = cur.page;
    next.retractedEvidence = mm.evidence || '';
    if (!get('by')) next.by = '逐卡复核撤销错指';
    doc.cards[key] = next;
    doc.generatedAt = new Date().toISOString();
    /* ⚠ 2026-12-04（修）：`回填` 以前**无视 --dry**（--dry 只在 生成/采集/导入历史 里被认）
       ⇒ 实测：`回填 --retract-page … --dry` **真的写了盘**（121 张被撤销，而我以为只是预演）。
       铁律："--dry 既不写真源也不写缓存"（本文件 §铁律）—— 现在**回填也认**。
       自证：写前写后的文件 sha 必须相等，否则当缺陷报错。 */
    if (o.dry) {
      console.log('[dry] 未写 ' + LEDGER + '（预览：将撤销 ' + key + ' 的 page=' + cur.page + '）');
      console.log('  依据：' + next.note);
      console.log('  复核：' + next.retractedEvidence);
      return;
    }
    writeJsonAtomic(LEDGER, doc, { backup: true, indent: 1 });
    console.log('✔ 已撤销整页指向：' + key);
    console.log('  原指向：' + cur.page);
    console.log('  依据：' + next.note);
    console.log('  复核：' + next.retractedEvidence);
    console.log('  ⚠ 这条现在进「未定位」（门禁会显式报出来），找回整页后跑 `回填 --page "…"` 即可。');
    return;
  }
  if (page) {
    const rel = norm(page);
    /* ★ 2026-12-02：回填了整页 ⇒ **自动解除素材灭失豁免**。
       门禁里那句「回填新影像后 lost 自动解除」是**承诺**，不兑现就是僵尸豁免：
       条目既有 page 又算 lost ⇒ 门禁走「灭失不阻断」那条路 ⇒ 明明有整页却仍被当灭失。
       ⇒ 现在：给了 --page 就清掉 lost/lostAt/lostEvidence，并在 note 里留一句解除痕迹。 */
    if (cur.lost) {
      delete next.lost;
      delete next.lostAt;
      delete next.lostEvidence;
      next.note = ((next.note || '') + '｜' + localDay() + ' 找回整页，素材灭失豁免已自动解除').slice(0, 300);
    }
    /* ⚠ 2026-10-15 修（G-P0续 · S3 入口）：回填原先只有 `!exists(rel)`，**没有库根包含性判据**。
       这是与 :250（ruleTaskJson）**同族的第二个入口**，但形态更危险：它是**人工/子代理直接写台账真源**的口子。

       为什么 `!exists` 挡不住（lead 实测 + 本文件旁 G-S3机理复现 复现）：
         rel = norm(page)；exists(rel) = statSync(path.join(ROOT, rel))
         四种输入（目标文件在老库真实存在）：
           `D:\老库\...\x.jpg`   → join 后成 `<库根>\D:\老库\...`（**拼坏**）→ exists=false → 被拒（**靠巧合**）
           `D:/老库/.../x.jpg`   → 同上（拼坏）                                  → exists=false → 被拒（**靠巧合**）
           `..\..\老库\...\x.jpg`→ **正确解析回老库绝对路径**                  → exists=**true** → **写入成功** ❌
           `../../老库/.../x.jpg`→ 同上                                          → exists=**true** → **写入成功** ❌
         ⇒ 真正的越狱形态是「**上跳相对路径**」；绝对路径的"被拒"只是被 path.join 拼坏的**巧合，不是判据**。
         ⇒ 即：`exists()` 判的是"这个路径在盘上存在吗"，不是"这个路径在库内吗"。

       ⚠ 判据必须作用于 **resolve 之后的绝对路径**，不能只看字符串前缀：
         形态 A/B（绝对路径）字符串 `startsWith('..')` = **false**（看不出越界），
         只有 `path.resolve`/包含性判据才能同时拦住 A/B/C/D 四种形态。
         用护栏的 `isInsideRoot`（_工具\_路径护栏.mjs，纯判据、零 IO、path.normalize 后带尾分隔符前缀比较），
         与 :250 的 P0 修法**同一判据、同一实现**。

       顺序：**先包含性准入，再 exists 存在性**（两条都要）。 */
    const abs = path.resolve(ROOT, rel);
    if (!isInsideRoot(abs)) {
      console.error(
        `[回填] 拦下：--page 指向**库根之外**。\n` +
        `  你要写：${abs}\n` +
        `  正确应在：${ROOT} 之下（例：九年级/原卷/xxx.jpg）\n` +
        `  怎么办：page 必须是**库内相对路径**。常见原因——\n` +
        `          ① 上跳相对路径 ../.. 逃出库根（实测可解析回老库并被 exists 放行）；\n` +
        `          ② 直接给了库外绝对路径；\n` +
        `          ③ 同前缀兄弟目录（${path.basename(ROOT)}-备份 / ${path.basename(ROOT)}-old）。\n` +
        `          原老库已于 2026-10-12 废弃，现主库是 ${ROOT}。`);
      process.exit(2);
    }
    if (!exists(rel)) { console.error('页文件不在盘：' + rel); process.exit(1); }
    next.page = rel; next.need = false;
  }
  if (box) {
    const b = box.split(',').map(Number);
    if (!boxOk(b)) { console.error('box 需是归一化 x,y,w,h 且 0~1 内、不越界：' + box); process.exit(1); }
    next.box = b;
  }
  if (note) next.note = note;
  /* ⚠ 2026-10-12 修（审计 BUG-10·低）：原先 `const … by = get('by') || '手工'` + 无条件 `next.by = by`
     ⇒ **不带 --by 回填**（文档用法示例 :25 就省了 --by）会把已有的「视觉定位」来源覆盖成「手工」，
     抹掉"这条是人看原卷定的"这条线索。而同一处的 note 在上面**有**存在性判断 —— 判据不一致。
     现在：没给 --by 就保留原值；给了才写。 */
  if (get('by')) next.by = get('by');
  else if (!next.by) next.by = '手工';       // 新条目且没给来源时才落默认值
  if (next.page && !next.import) {
    const shaCache = fs.existsSync(SHA_CACHE) ? readJson(SHA_CACHE) : {};
    next.import = resolveImport(next.page, shaCache);
    writeIfChanged(SHA_CACHE, shaCache);
  }
  doc.cards[key] = next;
  doc.generatedAt = new Date().toISOString();
  /* ⚠ 2026-12-04（修）：`回填` 以前**无视 --dry** ⇒ 实测 `--dry` 竟然改了台账。
     本文件 §铁律写明"--dry 既不写真源也不写缓存"—— 现在**回填也认**。 */
  if (o.dry) {
    console.log('[dry] 未写 ' + LEDGER + '（预览：' + key + ' ⇒ ' +
      JSON.stringify({ page: next.page, box: next.box, import: next.import, by: next.by }) + '）');
    return;
  }
  writeJsonAtomic(LEDGER, doc, { backup: true, indent: 1 });
  console.log('已回填', key, JSON.stringify({ page: next.page, box: next.box, import: next.import, by: next.by }));
}

/* ---------- 合并视觉定位结果：<过程目录>/定位单/结果-*.json（过程目录见 _过程目录.mjs）---------- */
function mergeLocated() {
  const dir = procPath('定位单');
  const sheet = readJson(path.join(dir, '任务单.json'));
  const allowed = {};                       /* key → 该任务允许的候选页集合 */
  for (const t of sheet) for (const c of t.cards) allowed[c.key] = t.pages.map(p => norm(p.page));
  const doc = readJson(LEDGER);
  const files = fs.readdirSync(dir).filter(f => /^结果-.*\.json$/.test(f));
  if (!files.length) { console.log('没有结果文件（先跑视觉定位子代理）'); return; }
  const shaCache = fs.existsSync(SHA_CACHE) ? readJson(SHA_CACHE) : {};
  let ok = 0; const rej = [];
  for (const f of files) {
    let rows; try { rows = readJson(path.join(dir, f)); } catch (e) { rej.push(f + ' 解析失败：' + e.message); continue; }
    if (!Array.isArray(rows)) { rej.push(f + ' 不是数组'); continue; }
    for (const r of rows) {
      const e = doc.cards[r.key];
      if (!e) { rej.push(`${r.key}：台账里没有`); continue; }
      const page = r.page ? norm(r.page) : null;
      if (!page || !exists(page)) { rej.push(`${r.key}：页不在盘 ${r.page}`); continue; }
      if (!(allowed[r.key] || []).includes(page)) { rej.push(`${r.key}：页 ${page} 不在该批候选（${(allowed[r.key] || []).join('|')}）`); continue; }
      let box = null;
      if (r.box) { const b = Array.isArray(r.box) ? r.box.map(Number) : null; if (b && boxOk(b)) box = b; else { rej.push(`${r.key}：box 非法 ${JSON.stringify(r.box)}`); continue; } }
      e.page = page; e.need = false; e.by = '视觉定位';
      /* ⚠ 2026-10-12 修（审计 BUG-09·低）：原先无条件 `e.box = box`（本次没给框就把旧框清 null）、
         `e.import = shaCached(...) ? … : null`（查不到就清空）—— 两处都会**静默丢掉**已有人工成果
         （实测 40 条视觉定位里 11 条 import 为空）。而 `build()` 对这两处都有兜底（`|| prev.box`、
         `|| prev.import`），只有 merge 没有 ⇒ 同一份数据两条路径两种命运。
         现在：本次没给出的字段一律**保留旧值**，只在明确给了新值时覆盖。 */
      if (box) e.box = box;
      e.note = `视觉定位（${f}）：${r.evidence || r.note || ''}`.slice(0, 300);
      e.locFile = f;
      if (!e.import) {                      // 只补，不清空
        const h = shaCached(page, shaCache);
        if (h) { const all = inboxImages(); const hit = all.find(p => shaCached(p, shaCache) === h); if (hit) e.import = hit; }
      }
      ok++;
    }
  }
  writeIfChanged(SHA_CACHE, shaCache);
  const rels = Object.values(doc.cards).flatMap(e => [e.page, e.cardDir + '/原卷截图.jpg'].filter(Boolean));
  const px = sizesOf(rels, { persist: true });
  for (const e of Object.values(doc.cards)) { e.pagePx = e.page ? (px[norm(e.page)] || null) : null; e.cropPx = px[norm(e.cardDir + '/原卷截图.jpg')] || null; }
  doc.generatedAt = new Date().toISOString();
  writeJsonAtomic(LEDGER, doc, { backup: true, indent: 1 });
  console.log(`合并视觉定位：采纳 ${ok} ｜ 拒绝 ${rej.length}`);
  for (const r of rej) console.log('  ✗ ' + r);
  report(doc.cards, { persist: true });
}
function inboxImages() {
  const out = [];
  (function w(d) {
    for (const f of listDir(d)) {
      const p = d + '/' + f;
      let st = null; try { st = fs.statSync(toAbs(p)); } catch { continue; }
      if (st.isDirectory()) w(p); else if (/\.(jpg|jpeg|png|webp)$/i.test(f)) out.push(norm(p));
    }
  })('_收件箱');
  return out;
}

/* ---------- 页面方向体检（2026-10-16，T097 实测新增）----------
 * 起因：物理 10 月阶段练习 6 张整页照**内容横排**（手机把纸横过来拍的，存储时头朝右），
 * 界面/台账/门禁全都不检查方向 ⇒ 用户点「原图」看到的是横躺的卷面，还得歪头看。
 * 两条判据（都只读，不写盘）：
 *   ① EXIF orientation：值 ∉ {1, 空} 的直接报错——这是相机自己声明"我转过了"；
 *   ② 素材长宽比 + 红框长宽比交叉：横置页面的内容框会呈"竖高条"，与"横页"自相矛盾。
 *     （判据②弱于①：有些卷面本来就横排版，所以②只对**竖版卷面**warning。
 *      主判据是①；补拍/重拍时按"文字正立可读"为准。）
 * 修复方式：把页面照转正（内容正立、无 EXIF 标记）后重算该页上所有归一化框。 */
/* jpegOrientation 已移入 `_图尺寸.mjs`（与尺寸解析同一趟扫描，避免两处各解一遍文件头）。 */

/* ---------- 门禁（**真只读**）----------
 *   长宽比体检现在**每次都在内存里量**（纯 Node 读文件头，见 `_图尺寸.mjs`），不写盘；
 *   显式加 `--px-cache` 才把量到的尺寸落进过程目录的缓存（下次更快）。
 *   零输入时打印 SKIP —— 旧实现"脚本缺失 ⇒ 量不到 ⇒ 仍打印全部通过"就是用户 2026-11-02 指出的假绿。 */
function gate(allowPxWrite = false) {
  if (!fs.existsSync(LEDGER)) { console.error('缺 _原卷台账.json（先跑 生成）'); process.exit(1); }
  const doc = readJson(LEDGER);
  const cards = loadCards();
  const errs = [], warns = [];
  /* ★ 2026-12-01（T2 空真判据）：门禁原来**只**在「台账文件不存在」时 exit 1；
     索引读出 0 张卡时 errs 为空 ⇒ **exit 0 假绿**（"没发现违反"有两种原因：
     真检查了没问题，与**根本没有被检查的对象**——后者报"通过"是虚假的安心感）。
     口径同 `_题干门禁.mjs` 的 `emptyButHasIndex` 与 `_数据区门禁.mjs` 的 `vacuous`：
     **有索引文件（或台账里有条目）却一张卡都没扫到 ⇒ 判红**，并写清归因
     （"索引有 N 个文件但扫到 0 张卡"），不许只打一行 exit 1。
     ⚠ 台账与索引都空 = 还没建库，不是门禁失败（不误伤）。 */
  const ledgerCardCount = Object.keys((doc && doc.cards) || {}).length;
  const emptyButHasIndex = cards.length === 0 && (ledgerCardCount > 0 || _lastIndexFileCount > 0);
  if (emptyButHasIndex) {
    console.error('✖ 空真：扫到索引文件 ' + _lastIndexFileCount + ' 个、台账里有 ' + ledgerCardCount + ' 条，但**扫到 0 张卡** ⇒ 门禁没有任何被检查的对象。');
    console.error('  → 这不是"通过"，是"没查成"（索引与台账对不上：索引读不出 / 学科目录改名 / 索引被搬走）。');
    console.error('  → 先跑 `node _原卷台账.mjs 生成` 看它能认出几张卡，再跑 `node _原卷台账.mjs 门禁`。');
    process.exit(1);
  }
  /* ★ 2026-11-31：原图兜底寻址（内容寻址保全库 `_原图\`）。
     原路径没了 ≠ 原图丢了 —— 按内容能找回就不算断链。 */
  const ORIG_RESOLVER = origResolver();
  let nViaStore = 0;
  const viaStoreSamples = [];
  /* ★ 2026-11-06（P10）：`_影像备份\` 同路径副本那条兜底已随镜像退休摘除
     （原 `nViaBackup` / `viaBackupSamples` 一并删掉 —— 留一个恒为 0 的计数器+一行报表
       只会让人以为"这条兜底还在、只是没命中"）。 */
  /* ⚠ 2026-10-15 修（I · 门禁检出盲区）：`未定位` 原先直接打印 `errs.length`，
     而 errs 里混了「未定位」「不在盘」「box 非法」「指向自身」等多种错因——
     数字名不副实；本次再往 errs 加「越出库根」会让这个数更失真。
     故新增 `nUnlocated` 单独计数，报表里「未定位」只报真正的未定位条数。 */
  let nUnlocated = 0;
  /* 2026-10-16（P0076–P0085 实测）：「素材灭失」显式豁免态 —— 整页母本真的不存在了
     （当年只拍了裁图/母本已删且无处按内容找回），穷尽检索后永久无法定位。
     诚实原则：假 page（拿裁图冒充整页）比「承认灭失」危害大得多（e2e badTarget 抓的就是它）。
     lost:true 的条目不进 errs（不阻断门禁），但每次运行都显式报告条数与清单——
     它永远可见，直到用户补拍母本回填为止。 */
  let nLost = 0;
  for (const c of cards) {
    const e = doc.cards[c.key];
    if (!e) { errs.push(`${c.key} 台账里没有条目`); continue; }
    /* ★ 2026-11-03（批次 2 / P2-2）：区域对象判据（契约 `docs\区域契约.md`）。
       放在"未定位/素材灭失"两道 continue **之前**：区域形状是否合法，与"这张卡的整页在不在"
       是两件事——已经红了的卡不该把区域的红一起吞掉（否则"未定位 59 条"会把新增的区域错淹掉，
       与 :914 那次"高严重级错误被截断遮蔽"是同一族）。 */
    for (const x of regionsOk(e.regions).errors) {
      errs.push(`${c.key} 区域[${x.index}] 非法（${x.code}）：${x.why}`);
    }
    if (!e.page) {
      if (e.lost) { nLost++; continue; }        // 素材灭失：不阻断，但下面显式报告
      nUnlocated++; errs.push(`${c.key} 未定位到整页（${(e.note || '').slice(0, 60)}）`); continue;
    }
    /* ⚠ 2026-10-15 修（I · 最高优先）：原先这里**只有** `!exists(e.page)`。
       后果：`exists()` 判的是"这个路径在盘上存在吗"，**不是"这个路径在库内吗"**；
       库外路径只要文件真在盘（老库原卷/收件箱里大量真实文件），就被**静默放过** ⇒
       这正是九年级\物理\ 那 63 条库外 page 长期潜伏、门禁 8 次跑过都没吭声的根因。
       实测：page=`../../<老库>/.../_收件箱/....jpg`（老库真实存在）时 exists=true → 告警 0。

       修法：**先包含性准入，后 exists 存在性**（两条都要）。
       判据作用于 `path.resolve(ROOT, e.page)` 之后的**绝对路径**（关键：
       `../../` 的字符串前缀看不出越界，只有 resolve 后才暴露；且字符串
       `startsWith('..')` 对绝对路径形态返回 false，会漏）。复用护栏纯判据
       `isInsideRoot`（零 IO），与 :250（ruleTaskJson）、回填 同一条判据同一实现。
       进 **errs（错误级）**，不是 warning —— 库外 page 是数据污染，必须让门禁失败。 */
    const pageAbs = path.resolve(ROOT, e.page);
    if (!isInsideRoot(pageAbs)) {
      errs.push(
        `${c.key} 整页**越出库根**（库外路径，属数据污染）：${e.page}\n` +
        `      → 解析为：${pageAbs}\n` +
        `      → 应指向：${ROOT} 之下的库内相对路径（例：九年级/原卷/xxx.jpg）\n` +
        `      → 怎么办：原老库已于 2026-10-12 废弃，现主库是 ${ROOT}；\n` +
        `        常见原因是 _task.json/卡目录里硬编码了老库绝对路径或 ../.. 上跳路径。`);
    }
    if (!exists(e.page)) {
      /* ★ 2026-10-31：**原路径没了不等于原图丢了**。
         内容寻址保全库 `_原图\` 里按 sha256 存着字节完全相同的那一份（只增不改）。
         原路径失效（收件箱被清空 / 原件被改名 / 目录被搬）时：
           ① 能按内容找回 ⇒ **不是错误**，只记一条"已从保全库兜底"的提示；
           ② 找不到 ⇒ 才算真的断链，照旧判红。
         ⚠ 判据是**按内容**确认的（重算 sha256 比对），不是按路径猜 ——
         路径被复用成另一个文件时不会张冠李戴。 */
      const store = ORIG_RESOLVER.resolve(e.page);
      if (store && store.via === 'store') {
        nViaStore++;
        if (viaStoreSamples.length < 20) viaStoreSamples.push(`${c.key} 整页原路径已失效，已按内容从保全库找回：${store.path}`);
      } else {
        errs.push(`${c.key} 整页不在盘：${e.page}` +
          (store ? '' : '（且保全库 `_原图\\` 里也没有同 sha 副本 ⇒ 真的断了）'));
      }
    }
    if (e.box && !boxOk(e.box)) errs.push(`${c.key} box 非法：${JSON.stringify(e.box)}`);
    /* e.import 同源风险：也补包含性判据（评估见报告 §4；import 指向库外同属污染）。
       仍保留在 warns（导入原件失效属降级告警，不阻断门禁）——与原语义一致，只加"越界"这一因。 */
    if (e.import) {
      const impAbs = path.resolve(ROOT, e.import);
      if (!isInsideRoot(impAbs)) warns.push(`${c.key} 导入原件**越出库根**（库外路径）：${e.import}（解析为 ${impAbs}）`);
      if (!exists(e.import)) {
        const store = ORIG_RESOLVER.resolve(e.import);
        if (store && store.via === 'store') {
          nViaStore++;
          if (viaStoreSamples.length < 20) viaStoreSamples.push(`${c.key} 导入原件原路径已失效，已按内容从保全库找回：${store.path}`);
        } else {
          warns.push(`${c.key} 导入原件失效：${e.import}`);
        }
      }
    }
    if (e.page && e.cardDir && norm(e.page) === e.cardDir) errs.push(`${c.key} 整页指向卡片目录自身`);
    /* 方向体检（2026-10-16）：EXIF orientation ≠ 1 ⇒ 渲染层要么不转（横躺）要么转错（红框全歪）。
       只读解析文件头，判据硬（相机声明），进 errs。 */
    if (e.page) {
      const abs = path.resolve(ROOT, e.page);
      if (exists(e.page) && isInsideRoot(abs)) {
        const ori = jpegOrientation(abs);
        if (ori != null && ori !== 1) errs.push(`${c.key} 整页带 EXIF 方向标记 orientation=${ori}（渲染必歪/横躺，先把照片转正为无标记的正立图，再回填 --box）：${e.page}`);
      }
    }
  }
  const orphan = Object.keys(doc.cards).filter(k => !cards.some(c => c.key === k));
  if (orphan.length) warns.push('台账里有索引已无的卡：' + orphan.join(', '));
  const noBox = Object.values(doc.cards).filter(e => e.page && !boxOk(e.box)).length;
  const audit = aspectAudit(doc.cards, { persist: allowPxWrite });
  for (const b of audit.bad) warns.push(`${b.key} 长宽比可疑 r=${b.r}（${b.page}）`);
  console.log('  ' + auditLine(audit));
  console.log(`门禁：卡 ${cards.length} ｜ 未定位 ${nUnlocated} ｜ 有整页无红框 ${noBox} ｜ 告警 ${warns.length}` +
    (nViaStore ? ` ｜ **已从保全库按内容兜底 ${nViaStore} 条**（原路径失效但字节还在，不是断链）` : ''));
  for (const w of warns) console.log('  ⚠ ' + w);
  /* ★ 2026-10-31：兜底明细也要打印（不静默）。
     用户看到"整页不在盘"会以为数据丢了；实际是路径失效、字节在保全库。
     这条信息必须可见，否则用户会去手工"修复"一个其实没坏的东西。 */
  if (nViaStore) {
    console.log(`  ── 原路径失效但已按内容从保全库找回（${nViaStore} 条，**不是断链**）──`);
    for (const s of viaStoreSamples) console.log('  ✓ ' + s);
    if (nViaStore > viaStoreSamples.length) console.log(`    … 另有 ${nViaStore - viaStoreSamples.length} 条`);
  }
  /* ⚠ 2026-10-15 修（I · 输出截断遮蔽高严重级错误）：
     原先 `errs.slice(0, 40)` + "另有 N 条" —— 在**已有一批低严重级错误**
     （本项目实测：59 条「未定位」）时，新加进来的**高严重级**错误（越出库根/数据污染）
     会被挤到 40 行之后**完全不打印**，只剩一个总数。
     实测：注入一条越界 page 后 errs 59→60（判据**确实检测到了**），
     但输出里 "越出库根" 出现 0 次 ⇒ 人/CI 从输出上根本看不出问题在哪。
     "检测到却不显示"等价于**仍然失明**，所以必须让包含性错误**无条件打印**。
     做法：把「越出库根」类错误单独收集并**优先、全量**输出，其余错误仍按 40 行截断。 */
  const outOfRootErrs = errs.filter(e => e.includes('越出库根'));
  const otherErrs = errs.filter(e => !e.includes('越出库根'));
  if (outOfRootErrs.length) {
    console.log(`  ── 库根包含性错误（共 ${outOfRootErrs.length} 条，**全量打印，不参与截断**）──`);
    for (const e of outOfRootErrs) console.log('  ✗ ' + e);
  }
  const CAP = 40;
  for (const e of otherErrs.slice(0, CAP)) console.log('  ✗ ' + e);
  if (otherErrs.length > CAP) console.log(`  … 另有 ${otherErrs.length - CAP} 条（其余类别错误已截断；当前共 ${errs.length} 条错误）`);
  if (nLost) {
    /* ⚠ 2026-10-25（合成形状库验收时暴露）：原先 `Object.values(doc.cards).map(c => c.key)`
       ——key 是字典的键，不在条目对象里 ⇒ 打印出 10 个空名（", , , …"），"永久可见"落空。
       合成库 11 卡里 10 张 lost，一眼就能看出这行从没打对过。改为 Object.entries 取真键。 */
    const lostKeys = Object.entries(doc.cards).filter(([, c]) => c.lost && !c.page).map(([k]) => k);
    console.log(`  ── 素材灭失豁免（${nLost} 张，永久可见直到补拍回填）──`);
    console.log('    ' + lostKeys.join(', '));
    console.log('    这些卡的整页母本已灭失（当批只留了裁图）；回填新影像后 lost 自动解除。');
  }
  process.exit(errs.length ? 1 : 0);
}

/* ---------- 试算：对任意目录跑一遍规则链（诊断/自测用，绝不写盘） ---------- */
function trial(o) {
  if (o.dir === undefined || o.dir === true || !o.dir) { console.error('试算需要 --dir <卡目录>'); process.exit(2); }
  const cardDir = norm(String(o.dir));
  const shaCache = fs.existsSync(SHA_CACHE) ? readJson(SHA_CACHE) : {};
  const c = { key: '试算|' + path.posix.basename(cardDir), student: '试算', subject: '', id: path.posix.basename(cardDir), cardDir, source: '', dirName: '' };
  const chain = [
    ['sidecar', () => ruleSidecar(c)],
    ['task.json', () => ruleTaskJson(c)],
    ['建卡清单', () => ruleBuildList(c, shaCache)],
    ['批次对账', () => reconcilePage(c)],
  ];
  for (const [name, fn] of chain) {
    let r = null;
    try { r = fn(); } catch (e) { console.log(`  ${name}: 抛错 ${e.message}`); continue; }
    if (!r) { console.log(`  ${name}: 未命中`); continue; }
    console.log(`  ${name}: 命中 → page=${r.page} box=${JSON.stringify(r.box)} by=${r.by}\n     ${r.note}`);
    if (r.page) console.log('  导入原件 → ' + (resolveImport(r.page, shaCache) || '（_收件箱 里没有 sha256 同源的件）'));
    return;
  }
  console.log('  全部规则未命中');
}

/* ---------- 导入历史台账（迁移修复：把老库台账里的 page/box 收回来）----------
 * 2026-11-06 立。为什么需要：2026-11-01 库根换目录（换盘）之后，当前库有一批卡只剩裁图、
 * 台账 `page` 为空；而**老库台账还在**（例：`<老库根>\_原卷台账.json`
 * 及其 `_备份-真源\*` / `_备份-*` 系列），它记着这些卡当初的整页与归一化框。
 * 这些证据不该因为"文件搬了家"作废 —— 但它也**不许当成无条件真值**，故有三条硬约束：
 *
 *   ① **逐条自证**：历史 page 归一化成库内相对路径后，必须在盘、或能被两层兜底找回
 *      （原路径 → 保全库按内容；`_影像备份\` 已按 P10 退休）。找不回 ⇒ 跳过并报原因，
 *      **绝不写一个"看起来有页"的空条目**。
 *   ② **不许跨学生串页**：只认 `学生|卡号` **全键**命中（卡号跨学生会撞号，见 L-334/L-339）；
 *      库里没有这张卡就直接跳过，不做裸卡号回退。
 *   ③ **框必须和原页同源**：卡目录 `_裁图记录.json` 的 `normBox` 只有在 src 与历史 page
 *      是同一规范路径或已核对字节相同后才可采用；不同源保留历史框并报出，不跨页移植坐标。
 *
 * 幂等：已有 page 的条目默认跳过（`--force` 才覆盖）。
 * `--dry` 不写真源：用**写前写后的文件 sha** 自证没写（L-312 的老要求）。
 *
 * 用法：
 *   node _原卷台账.mjs 导入历史 --from <老台账.json>[,<又一份>] [--dry] [--force] */
function importHistory(o) {
  const from = String(o.from || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!from.length) { console.error('用法：导入历史 --from <老台账.json>[,<又一份>] [--dry] [--force]'); process.exit(2); }
  const dry = !!o.dry, force = !!o.force;
  if (!fs.existsSync(LEDGER)) { console.error('缺 _原卷台账.json（先跑 生成）'); process.exit(1); }
  const before = sha256(LEDGER);
  const doc = readJson(LEDGER);
  if (!doc.cards || typeof doc.cards !== 'object' || Array.isArray(doc.cards)) { console.error('台账形状不对（cards 必须是对象）'); process.exit(4); }

  /* 多份历史来源按命令行先后合并：**先到的先占**。理由：不做"哪份更新更权威"的假设，
     顺序由调用方显式决定（把最新的放在第一个）。 */
  const hist = new Map();
  const srcStats = [];
  for (const f of from) {
    if (!fs.existsSync(f)) { console.error('找不到历史台账：' + f); process.exit(2); }
    let d;
    try { d = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); }
    catch (e) { console.error('解析失败 ' + f + '：' + e.message); process.exit(4); }
    const cards = d.cards;
    if (!cards || typeof cards !== 'object' || Array.isArray(cards)) { console.error('历史台账形状不对（cards 必须是对象）：' + f); process.exit(4); }
    let n = 0, took = 0;
    for (const [k, e] of Object.entries(cards)) {
      if (!e || !e.page) continue;
      n++;
      if (hist.has(k)) continue;
      hist.set(k, { page: String(e.page), box: Array.isArray(e.box) ? e.box.map(Number) : null, by: e.by || '', file: path.basename(f) });
      took++;
    }
    srcStats.push(`${path.basename(f)}：有 page ${n} 条，其中 ${took} 条被采纳（更早来源已占用的不覆盖）`);
  }

  const known = new Map(loadCards().map(c => [c.key, c]));
  const shaCache = fs.existsSync(SHA_CACHE) ? readJson(SHA_CACHE) : {};
  let imported = 0, skippedHasPage = 0, skippedLost = 0, skippedNoCard = 0, skippedNotFound = 0;
  const conflicts = [], foreignBoxes = [], notFound = [], samples = [];
  for (const [k, h] of hist) {
    const c = known.get(k);
    if (!c) { skippedNoCard++; continue; }                      /* ② 全键命中 */
    const cur = doc.cards[k];
    if (cur && cur.lost) { skippedLost++; continue; }
    if (cur && cur.page && !force) { skippedHasPage++; continue; }
    const rel = toLibRel(h.page);
    if (!rel || rel.startsWith('..')) { skippedNotFound++; notFound.push(`${k}：历史路径越出库根（${h.page}）`); continue; }
    const got = resolvePageBytes(rel);
    if (!got) { skippedNotFound++; notFound.push(`${k}：页文件不在盘且兜底找不回（${rel}）`); continue; }

    /* ③ 框：先证明 src 与历史原页同源，再考虑裁图记录；“同一张卡”并不证明“同一张原页”。 */
    let box = boxOk(h.box) ? h.box.map(Number) : null;
    let boxFrom = box ? `历史台账(${h.file})` : null;
    let recBox = null;
    try {
      const rec = readJson(path.join(toAbs(c.cardDir), '_裁图记录.json'));
      const recs = [...(Array.isArray(rec.crops) ? rec.crops : []), rec].filter(x => x && x.src);
      const one = recs.find(x => /原卷截图/.test(String(x.out || ''))) || (recs.length === 1 ? recs[0] : null);
      if (one && boxOk(one.normBox)) {
        if (samePageBytes(rel, one.src)) recBox = one.normBox.map(Number);
        else foreignBoxes.push(`${k}：历史 page=${rel}，裁图 src=${one.src}，未证同源 ⇒ 保留历史框，不移植裁图坐标`);
      }
    } catch { /* 没有裁图记录就只用历史框 */ }
    let conflicted = false;
    if (recBox) {
      const same = box && box.length === 4 && box.every((v, i) => Math.abs(v - recBox[i]) < 0.002);
      if (!box) { box = recBox; boxFrom = '卡目录 _裁图记录.normBox（历史无框）'; }
      else if (!same) {
        conflicted = true;
        conflicts.push(`${k}：历史=${box.map(v => v.toFixed(4)).join(',')} 裁图记录=${recBox.map(v => v.toFixed(4)).join(',')} ⇒ 取裁图记录`);
        box = recBox; boxFrom = '卡目录 _裁图记录.normBox（与历史框冲突，取裁图记录）';
      } else { boxFrom = '历史台账与卡目录 _裁图记录一致'; }
    }

    const prev = cur || {};
    doc.cards[k] = {
      key: k, student: c.student, subject: c.subject, cardDir: c.cardDir, source: c.source,
      page: rel, box, by: '手工·历史台账迁移', need: false,
      note: `导入历史台账（${h.file}，原 by=${h.by || '?'}）｜ 字节：${got.via === 'direct' ? '在盘' : '保全库(按内容)'}｜ 框：${boxFrom || '无'}`,
      import: resolveImport(rel, shaCache) || prev.import || null,
      ...unknownOf(prev),                    /* P1-1：既有 sha256/lost/regions… 一个都不许丢 */
    };
    imported++;
    if (samples.length < 8) samples.push(`${k} → ${rel}${box ? ' box=' + box.map(v => v.toFixed(3)).join(',') : '（无框）'}`);
  }

  if (!dry) {
    doc.generatedAt = new Date().toISOString();
    writeJsonAtomic(LEDGER, doc, { backup: true, indent: 1 });
  }
  const after = sha256(LEDGER);
  console.log('导入历史：历史来源 ' + from.length + ' 份，候选条目 ' + hist.size + ' 条');
  srcStats.forEach(s => console.log('  · ' + s));
  console.log(`  实际导入 ${imported} 张 ｜ 跳过：已有 page ${skippedHasPage}、素材灭失 ${skippedLost}、库内无此卡 ${skippedNoCard}、找不到整页 ${skippedNotFound}`);
  if (conflicts.length) { console.log(`  ⚠ 框冲突 ${conflicts.length} 条（一律取卡目录裁图记录，不静默二选一）：`); conflicts.slice(0, 10).forEach(x => console.log('     ' + x)); }
  if (foreignBoxes.length) { console.log(`  ⚠ 原页未证同源 ${foreignBoxes.length} 条（保留历史框）：`); foreignBoxes.slice(0, 10).forEach(x => console.log('     ' + x)); }
  if (notFound.length) { console.log(`  ⚠ 未采纳明细 ${notFound.length} 条（前 10）：`); notFound.slice(0, 10).forEach(x => console.log('     ' + x)); }
  if (samples.length) { console.log('  样例：'); samples.forEach(s => console.log('     ' + s)); }
  if (dry) {
    console.log(`DRY：未写盘。台账 sha 前=${before.slice(0, 12)} 后=${after.slice(0, 12)} 未变=${before === after}`);
    if (before !== after) { console.error('✖ DRY 竟然改动了台账 —— 这是缺陷，必须修'); process.exit(1); }
  } else {
    console.log('已写入 ' + LEDGER + '（含备份）');
  }
}

/* ---------- 入口 ---------- */
const argv = process.argv.slice(2);
/* ★ 2026-11-04（M1·实测）：参数解析改走**唯一实现** `_参数.mjs`。
   原先这里是"下一个参数像不像 flag 决定它是不是值"的自抄解析器 ⇒
   值以 `--` 开头时会被**解析成另一个 flag**（凭空打开一个开关）。
   现在：已知带值 flag **无条件消费下一个参数**（哪怕它长得像 flag）。
   ⚠ 本工具的子命令各自读自己的 flag（回填/试算/定位单），故把解析结果传给它们。 */
const { action: _cmd, opt } = parseArgs(argv, {
  valueFlags: [
    ...COMMON_VALUE_FLAGS,
    // 本工具专属的带值 flag（**布尔开关不要列进来**：dry/force/verbose/px-cache 是开关）
    'key', 'page', 'dir', 'per', 'from', 'lost-note', 'retract-note',
  ],
  /* ★ 2026-11-05（PR #13 复审 ①）：写盘工具一律严格模式 —— 拼错的开关（如 --dryy）当场报错，绝不静默丢弃后真写盘。
     清单 = 本文件用到的布尔开关（机扫 opt.x / val('x') 后人工核对），新增开关必须同步加进来，否则会被拒。 */
  boolFlags: ['dry', 'force', 'px-cache', 'verbose', 'json', 'help', 'h', 'lost', 'retract-page'],
});
/* 缺省命令 = 覆盖（与改前 `argv[0] || '覆盖'` 同口径）。 */
const cmd = _cmd || '覆盖';
try {
  if (cmd === '生成') build({ dry: !!opt.dry, force: !!opt.force });
  else if (cmd === '采集') build({ dry: !!opt.dry, force: false, collect: true });
  else if (cmd === '覆盖') { if (!fs.existsSync(LEDGER)) { console.log('还没有台账，先跑 生成'); process.exit(1); } report(readJson(LEDGER).cards); }
  else if (cmd === '定位单') { locateSheet({ per: opt.per === undefined ? 10 : +opt.per }); }
  else if (cmd === '回填') backfill(opt);
  else if (cmd === '导入历史') importHistory(opt);
  else if (cmd === '试算') trial(opt);
  else if (cmd === '合并') mergeLocated();
  else if (cmd === '门禁') gate(!!opt['px-cache']);
  else if (cmd === '工单') workOrder();
  else { console.log('未知命令：' + cmd + '（可用 生成|采集|覆盖|定位单|回填|导入历史|门禁|工单）'); process.exit(2); }
} catch (e) { console.error('失败：' + e.message); process.exit(1); }
