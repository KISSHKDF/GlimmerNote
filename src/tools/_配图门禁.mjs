#!/usr/bin/env node
/**
 * 错题本·配图门禁工具（v2.2）—— 「题图不许漏」的唯一执行入口
 *
 * 背景（2026-10-07 用户指出）：「很多题目是有图的，你把图漏了，比如学生A的 P0001」。
 * 根因：组卷/单题打印版的题干渲染优先级是
 *       题干.html（印刷版文字）> 题干.jpg（旧式"整题自足截图"）> 索引 question（摘要）
 *       —— 物理/化学/学生A数学一大批卡这三样都没有图，于是卷面印出"如图…"却没图。
 * 本工具把「哪些题必须有图」变成**显式台账 + 机器门禁**，不再依赖任何人记得。
 *
 * 三个文件：
 *   _配图台账.json  唯一真源：{ cards: { "学生|编号": { need, kind, ref, note, by, date } } }
 *                   need: true=必须有图 / false=确认无需图
 *                   kind: 图的形态 svg（题干.html 内联矢量）| jpg（题图.jpg）| none
 *   （图资产本身仍放在各卡目录：题图.jpg（纯图）/ 题干.jpg（旧式自足）/ 题干.html 内联 svg|img|table）
 *   首页.html        看板：卡片带「缺图」徽章，组卷/答案册硬拦截
 *
 * 用法（node _配图门禁.mjs <动作>）：
 *   扫描                      只读：列出「题干提到图/表」的卡，标注已登记/未登记/有无图资产
 *   登记 --card 学生A|P0001 [--need true|false] [--kind svg|jpg|none] [--ref "..."] [--note "..."]
 *                            按卡登记判定（按卡目录定位，--card 用 学生|编号；也接受 编号 唯一时简写）
 *   批量 --file <figure-ledger.json>   从 JSON 批量登记（[{"card":"学生A|P0001","need":true,...}]）
 *   清单 [--json]             只读：逐题配图状态（首页生成器调用 --json）
 *   门禁 [--json]             在册题里 need=true 却拿不出图 → 退出码 1；有"提到图但未登记"的卡 → 退出码 1
 *                             配图路径出现 http(s):（远程图）→ 退出码 1（2026-10-29 R2：离线工具的
 *                             网络出口不许被数据打开；前端 H.asset 已拒 http(s)，这里补 fail-loud）
 *                             输出 { ok, problems:[键[原因]], archivedSkipped:[...], cards:{...} }
 *                             人类模式与 --json **同一次判定、同一退出码**（2026-10-09 修：原先 --json
 *                             在判定之前 break，机器通道永远 exit 0，调用方拿到的是假绿灯）
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { libraryRoot, toolPath } from './_库根.mjs';
import { readJsonStrict, writeJsonAtomic, acquireLibLock } from './_安全写.mjs';
/* ★ 2026-11-04（M1·实测）：参数解析改走**唯一实现** `_参数.mjs`。 */
import { parseArgs, COMMON_VALUE_FLAGS } from './_参数.mjs';
import { indexFiles } from './_题库发现.mjs';
/* ★ 2026-11-23：配图**质量**检查（共享模块，零副作用）。
   此前本工具只判「有没有图」，不判「图好不好」——实测全库 39 张 jpg 里 21 张是
   剪自孩子作业本的糊图，M0070 的图上还带红笔，而门禁全绿（exit 0）。
   质量判据集中在 `_配图质量.mjs`（唯一实现），本工具与 `_盲解复核.mjs` 共用。 */
import { checkCardFigure, checkFigureFile, MIN_WIDTH } from './_配图质量.mjs';
/* ★ 2026-11-26（用户报障「M0077 裁图与题目完全不对」引出的相邻缺陷）：
   「录题任务单声明有图、台账却记 need=false」⇒ 图没落地却没人拦（判据与理由见 `_图声明.mjs`）。 */
import { taskFigures, figureDeclaredButMissing } from './_图声明.mjs';

/* ★ 2026-10-23 程序与数据分家：ROOT 现在是**用户库根**，不再是"本脚本所在目录"。
   兄弟工具一律用 toolPath(...)，见 _库根.mjs。 */
const ROOT = libraryRoot();
/* ★ 2026-10-30（外部审计 D02）：跨进程写锁（壳 / HTTP 服务端 / 命令行三条通道共用同一把，见 _安全写.mjs）。
   本工具是「读出来 → 改内存 → 写回去」的模式：没有这把锁时，另一个通道可以在两者之间插进来，
   两边各写一份原子文件，**后完成的那个把前一个的修改整段丢掉**（审计复现的现场）。
   锁从进程启动持有到退出（工具都是短命进程，登记式持锁最省事也最少漏）。 */
const __releaseLibLock = acquireLibLock(ROOT, { label: '_配图门禁' });
process.on('exit', __releaseLibLock);
const LEDGER = path.join(ROOT, '_配图台账.json');
const FIG_ASSETS = ['题图.jpg', '题干.jpg'];          // 卡目录里的图资产
const STEM_HTML = '题干.html';

const argv = process.argv.slice(2);
/* ★ 2026-11-04（M1·实测）：参数解析改走**唯一实现** `_参数.mjs`。
   原先这里是"下一个参数像不像 flag 决定它是不是值"的自抄解析器 ⇒
   值以 `--` 开头时会被**解析成另一个 flag**（凭空打开一个开关）。
   现在：已知带值 flag **无条件消费下一个参数**（哪怕它长得像 flag）。 */
const { action, opt } = parseArgs(argv, {
  valueFlags: [
    ...COMMON_VALUE_FLAGS,
    // 本工具专属的带值 flag（**布尔开关不要列进来**：json 是开关）
    'card', 'need', 'kind', 'ref', 'note', 'by', 'date', 'file', 'reason',
  ],
  /* ★ 2026-11-05（PR #13 复审 ①）：写盘工具一律严格模式 —— 拼错的开关（如 --dryy）当场报错，绝不静默丢弃后真写盘。
     清单 = 本文件用到的布尔开关（机扫 opt.x / val('x') 后人工核对），新增开关必须同步加进来，否则会被拒。 */
  boolFlags: ['json', 'help', 'h', '深检', '只质量', 'list'],
});
const dstr = x => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
const today = () => dstr(new Date());
const readJson = p => readJsonStrict(p, { label: path.basename(p) });
const writeJson = (p, o) => writeJsonAtomic(p, o, { backup: true });
const fail = m => { console.error('✖ ' + m); process.exit(2); };

/* ---------- 题库发现（与 _盲解复核.mjs / _标记复习.mjs 同规则） ---------- */
/* 2026-11-12（审计 F05）：本函数已收敛到 `_题库发现.mjs`（零副作用共享模块）。
   原先 8 个工具各抄一份，实测 3 种实现（本文件那份与 SB 口径不同）⇒ 改一处漏一处且各自测试全绿。 */
function itemsOfJson(j, base) {
  const out = [];
  if (Array.isArray(j.items)) for (const it of j.items) out.push({ item: it, subject: j.subject || '', student: j.student, dirAbs: path.join(base, it.dir) });
  if (j.subjects) for (const [name, v] of Object.entries(j.subjects)) for (const it of (v.items || [])) out.push({ item: it, subject: name, student: j.student, dirAbs: path.join(base, name, it.dir) });
  return out;
}
function allCards() {
  const out = [];
  for (const f of indexFiles(ROOT)) for (const x of itemsOfJson(readJson(f), path.dirname(f))) out.push({ ...x, key: x.student + '|' + x.item.id });
  return out;
}

/* ---------- 题干文本（与打印口径一致） ---------- */
function stripHtml(html) {
  if (!html) return '';
  let s = String(html);
  s = s.replace(/<svg[\s\S]*?<\/svg>/g, ' ');
  s = s.replace(/<[^>]+>/g, ' ');
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}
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
/** 打印时实际会用到的题干文字 + 它的来源（决定"图必须存在"的判断依据） */
function printStem(x) {
  const stemPath = path.join(x.dirAbs, STEM_HTML);
  if (fs.existsSync(stemPath)) {
    const raw = fs.readFileSync(stemPath, 'utf8');
    return { text: stripHtml(raw), raw, hasStemHtml: true, hasInlineFig: /<svg|<img|<table/i.test(raw) };
  }
  const rec = originalFromRecord(x.dirAbs);
  if (rec) return { text: rec, raw: '', hasStemHtml: false, hasInlineFig: false };
  return { text: String(x.item.question || ''), raw: '', hasStemHtml: false, hasInlineFig: false };
}
/** 图/表关键词：只用来"发现疑似必须有图但没登记的卡"，判定权仍归台账 */
const FIGWORDS = /如图|如下图|见图|图 ?[一二三四1234]|图象|图像|数轴|月历|统计图|示意图|曲线|表格|下表|如下表|装置|情景|矩形纸板|滑轮组|杠杆|玻璃管/;
function assets(x) {
  const present = FIG_ASSETS.filter(f => fs.existsSync(path.join(x.dirAbs, f)));
  const st = printStem(x);
  return { files: present, hasInlineFig: st.hasInlineFig, hasStemHtml: st.hasStemHtml, stem: st };
}
/** 结论：图资产是否齐 */
function figState(x, entry) {
  const a = assets(x);
  const hasAsset = a.files.length > 0 || a.hasInlineFig;
  if (!entry) return { state: '未登记', hasAsset, a, need: null };
  const need = entry.need === true;
  if (!need) return { state: '无需图', hasAsset, a, need: false };
  if (!hasAsset) return { state: '缺图', hasAsset, a, need: true };
  return { state: '有图', hasAsset, a, need: true };
}

/* ---------- 台账读写 ---------- */
function loadLedger() {
  if (!fs.existsSync(LEDGER)) return { note: '哪些题必须有图：显式登记，机器门禁据此拦截组卷。need=true 必须有图资产。', cards: {} };
  /* 形状异常必须响亮拒绝（BUG-02）：旧写法把坏的 cards 换成 {} 再写回 = 167 条配图判定一次清空 */
  return readJsonStrict(LEDGER, { shape: j => !!j.cards && typeof j.cards === 'object' && !Array.isArray(j.cards), what: 'cards 对象', label: '_配图台账.json' });
}
function saveLedger(j) { writeJson(LEDGER, j); }

function resolveCard(token) {
  const cards = allCards();
  const t = String(token).trim();
  if (t.includes('|')) {
    const hit = cards.filter(c => c.key === t);
    if (hit.length === 1) return hit[0];
    if (hit.length > 1) fail('卡片键重复：' + t);
    fail('台账里找不到卡片：' + t);
  }
  const id = t.toUpperCase();
  const hit = cards.filter(c => c.item.id === id);
  if (hit.length === 1) return hit[0];
  if (hit.length > 1) fail('编号 ' + id + ' 在多个库中出现，请用 学生|编号：' + hit.map(c => c.key).join(' '));
  fail('找不到卡片：' + t);
}

switch (action) {

  case '扫描': {
    const led = loadLedger();
    const cards = allCards();
    let suspicious = 0, unreg = 0, hasKw = 0;
    for (const x of cards) {
      const e = led.cards[x.key];
      const st = printStem(x);
      const kw = FIGWORDS.test(st.text);
      const fs_ = figState(x, e);
      if (kw) hasKw++;
      /* ⚠ 2026-10-12 修（审计 BUG-03）：原实现是
           if (!kw && !e) continue;      ← 先跳过"没关键词且没台账条目"的卡
           if (!e) unreg++;              ← 于是永远数不到（走到这行时 e 必存在）
         实测脚本报"未登记 0 张"，而真实是 35 张（台账 167 / 索引 202）——
         近 17% 的卡从未进台账、从未受门禁保护，而汇总数字说一切正常。
         现在：先把"未登记"数清楚，再决定要不要打印明细。 */
      if (!e) unreg++;
      if (!kw && !e) continue;          // 无关键词且未登记：不必逐条刷屏，但仍计入 unreg
      if (kw && !e) suspicious++;
      const flag = e ? (e.need ? (fs_.state === '有图' ? '✓' : '⛔') : '·无需图') : (kw ? '⚠未登记(题干提到图/表)' : '·未登记');
      console.log(`${x.key.padEnd(10)} ${String(x.item.id).padEnd(6)} ${(x.subject || '').padEnd(3)} ${flag.padEnd(22)} 资产=[${fs_.a.files.join(',') || '-'}]${fs_.a.hasInlineFig ? '+题干内联图' : ''}${fs_.a.hasStemHtml ? '' : ' ⚠无题干.html(组卷退回摘要)'}`);
      if (e && e.note) console.log(`             ↳ ${e.note}`);
    }
    /* 孤儿检查（补 `_原卷台账.mjs:601-602` 已有的那一条）：台账里有、索引里没有 */
    const idxKeys = new Set(cards.map(x => x.key));
    const orphan = Object.keys(led.cards).filter(k => !idxKeys.has(k));
    console.log(`\n合计 ${cards.length} 张卡：台账已登记 ${cards.length - unreg} 张，未登记 ${unreg} 张` +
      `（其中题干提到图/表但未登记 ${suspicious} 张；全库题干提到图/表共 ${hasKw} 张）`);
    if (unreg) console.log(`  ⚠ ${unreg} 张卡从未登记配图台账 ⇒ 不受配图门禁保护。补：node _配图门禁.mjs 登记 --card 学生|编号 --need true|false` +
      `${unreg <= 12 ? '\n     ' + cards.filter(x => !led.cards[x.key]).map(x => x.key).join('  ') : ''}`);
    if (orphan.length) console.log(`  ⚠ 台账里有索引已无的孤儿条目 ${orphan.length} 条（撤卡后未清理）：${orphan.slice(0, 12).join(' ')}${orphan.length > 12 ? ' …' : ''}`);
    break;
  }

  case '登记': {
    if (!opt.card) fail('登记需要 --card 学生|编号');
    const x = resolveCard(opt.card);
    const led = loadLedger();
    const prev = led.cards[x.key] || {};
    /* --need 只认 true/false 字面量：写 1/yes/TRUE 旧代码会静默落成 false（=「确认无需图」），
       把一张必须有图的卡悄悄移出门禁保护范围（2026-10-09 补）。 */
    let need;
    if (opt.need === undefined) need = prev.need === undefined ? true : prev.need;
    else {
      const raw = String(opt.need).toLowerCase();
      if (raw !== 'true' && raw !== 'false') fail(`--need 只接受 true/false，收到 ${JSON.stringify(opt.need)}`);
      need = raw === 'true';
    }
    const entry = {
      need,
      kind: opt.kind || prev.kind || (need ? (assets(x).hasInlineFig ? 'svg' : (fs.existsSync(path.join(x.dirAbs, '题图.jpg')) ? 'jpg' : 'none')) : 'none'),
      ref: opt.ref || prev.ref || '',
      note: opt.note || prev.note || '',
      by: opt.by || 'agent',
      date: opt.date || today()
    };
    /* ★ 2026-11-23 修（实测踩到）：`登记` 原先**整条重建** entry ⇒ 把 `fix`/`fixAt`/`fixBy`
       三个「欠账登记」字段**静默抹掉** ⇒ 那张卡立刻从"已登记为待整改（降级为警告）"
       变成"未登记（一律阻断）"，一条待整改的登记凭空消失、门禁从警告翻成阻断。
       根因：欠账字段是后来加的，而登记动作按旧 schema 整体覆盖，没有保留既有字段。
       修法：保留 prev 上**未被本次显式覆盖**的字段（欠账登记与其它扩展字段）。
       ⚠ 只保留 fix* 三个字段 + 其它未在 entry 里出现的键，不动 need/kind/ref/note 的语义。 */
    for (const [k, v] of Object.entries(prev)) {
      if (!(k in entry)) entry[k] = v;
    }
    led.cards[x.key] = entry;
    saveLedger(led);
    const fs_ = figState(x, entry);
    console.log(`${x.key} 已登记：need=${entry.need} kind=${entry.kind} 当前状态=${fs_.state}`);
    if (entry.need && fs_.state === '缺图') console.log('   ⛔ 该卡必须有图但目录里还没有图资产（题图.jpg / 题干.jpg / 题干.html 内联图）——组卷会被拦截。');
    break;
  }

  case '批量': {
    if (!opt.file) fail('批量需要 --file <json>');
    if (!fs.existsSync(opt.file)) fail('文件不存在：' + opt.file);
    const list = readJson(opt.file);
    if (!Array.isArray(list)) fail('文件内容应为数组：[{card,need,kind,ref,note}]');
    const led = loadLedger();
    let n = 0;
    for (const row of list) {
      const x = resolveCard(row.card);
      /* 写入端同一条 schema 校验：need 必须是布尔。字符串 "true"/1 旧代码静默写成 false，
         等于把「必须配图」悄悄改成「无需图」——门禁从此不管这张卡（2026-10-09 补）。 */
      if (typeof row.need !== 'boolean') fail(`批量登记 ${row.card}：need 必须是布尔 true/false，收到 ${JSON.stringify(row.need)}`);
      /* ★ 2026-11-23：与「登记」动作同一个坑（整条重建 ⇒ 抹掉 fix/fixAt/fixBy）。
         批量更要小心：一次登记 20 张 ⇒ 20 张的欠账登记一起消失 ⇒ 门禁从警告整片翻成阻断。
         修法同上：保留既有条目里未被本次显式覆盖的字段。 */
      const prev = led.cards[x.key] || {};
      const entry = {
        need: row.need, kind: row.kind || (row.need ? 'jpg' : 'none'),
        ref: row.ref || '', note: row.note || '', by: row.by || 'agent', date: row.date || today()
      };
      for (const [k, v] of Object.entries(prev)) {
        if (!(k in entry)) entry[k] = v;
      }
      led.cards[x.key] = entry;
      n++;
    }
    saveLedger(led);
    console.log(`已批量登记 ${n} 张卡 → ${LEDGER}`);
    break;
  }

  case '清单':
  case '门禁': {
    const led = loadLedger();
    const cards = allCards();
    /* ★ 2026-11-26：录题任务单里「声明有图」的卡清单（判据见 `_图声明.mjs`）。 */
    const taskFigs = taskFigures(ROOT);
    const map = {}, problems = [], archived = [], warnings = [];
    for (const x of cards) {
      const e = led.cards[x.key];
      const r = figState(x, e);
      map[x.key] = { state: r.state, ok: r.state !== '缺图', hasAsset: r.hasAsset, hasStemHtml: r.a.hasStemHtml, inline: r.a.hasInlineFig, files: r.a.files, need: r.need };
      /* ★ 2026-10-29（R2 I-02/I-03 代码半边）：**远程图即报红**。
         前端 `host.js` 的 H.asset 现在对 http(s) 一律返回 '' —— 那是渲染层 fail-safe
         （离线工具的网络出口不该被数据打开），但"只返回空串"本身又是一种静默失败：
         一张本该有图的卡会静默变成没图。所以这里补 **fail-loud**：配图路径出现 http(s):
         就判红，逼数据层改回库内相对路径。三处源头一起查：
           ① 索引卡字段 img / stem / fig（都经 H.asset 进 <img src>）
           ② 题干.html 里的内联 `<img ... src="http…">`（题干是**直接渲染进页面**的，会真发请求）
           ③ 配图台账的 ref 字段
         ⚠ 正则只看 `<img … src=`，不看 `xmlns="http://www.w3.org/2000/svg"` —— svg 命名空间
         不是资源请求，合成库里每张 svg 都带它（fixtures\库-形状 实测），误伤会让门禁天天假红。 */
      const rem = [];
      for (const f of ['img', 'stem', 'fig']) {
        const v = String(x.item[f] || '').trim();
        if (/^https?:/i.test(v)) rem.push(f + '=' + v.slice(0, 50));
      }
      if (r.a.stem && r.a.stem.raw && /<img\b[^>]*\bsrc\s*=\s*["']?\s*https?:/i.test(r.a.stem.raw)) rem.push('题干.html 内联远程 <img src>');
      if (e && /^https?:/i.test(String(e.ref || '').trim())) rem.push('台账 ref=' + String(e.ref).slice(0, 50));
      if (rem.length) problems.push(`${x.key}[远程图 ${rem.join(' / ')}]`);
      /* 台账字段类型校验（2026-10-09）：need 必须是布尔。写成 "true"/1 时旧代码 `entry.need === true`
         判定为 false —— 静默降级成「无需图」，门禁就再也不管这张卡了。 */
      if (e && typeof e.need !== 'boolean') problems.push(`${x.key}[need 字段非法：${JSON.stringify(e.need)}，应为 true/false]`);
      if (x.item.status === '已归档') {           // 归档卡不阻断组卷，但必须**可见**，不许静默跳过
        if (r.state === '缺图' || (!e && FIGWORDS.test(r.a.stem.text))) archived.push(`${x.key}[${r.state === '缺图' ? '缺图' : '提到图/表但未登记'}]`);
        continue;
      }
      if (r.state === '缺图') problems.push(`${x.key}[缺图]`);
      else if (!e && FIGWORDS.test(r.a.stem.text)) problems.push(`${x.key}[提到图/表但未登记]`);

      /* ★ 2026-11-26：录题任务单说「有图」、台账却说「无需图」⇒ **图没落地**。
         为什么单列一条：上面那两条判据都管不到它 ——
           · 台账登记过 ⇒ "提到图/表但未登记"不触发；
           · need=false ⇒ 判成「无需图」⇒ "缺图"不触发；
         而题干写着"如图"却没有图 ⇒ 这道题印出来就是**做不了的题**。
         判据与理由见 `_图声明.mjs`。 */
      {
        const decl = figureDeclaredButMissing(x.item, e, taskFigs);
        if (decl && !decl.ok) {
          problems.push(`${x.key}[图声明未落地：${decl.msg}]`);
        }
      }

      /* ★ 2026-11-23：配图**质量**闸门（新增第四类判定）。
         判据在 `_配图质量.mjs`（共享模块）：Q1 尺寸不足 / Q2 红笔残留 / Q3 来源未登记 / Q4 台账矛盾。
         ⚠ **默认只判 Q1/Q3/Q4（零成本，纯文件头 + 台账字段）；Q2 红笔要解码像素 ⇒ 必须 --深检**。
         为什么默认不深检：全库 60 张 jpg，逐张 spawn PowerShell 解码要 1–2 分钟，
         而门禁是每次提交都要跑的。深检留给「整改存量」与「入库前抽检」两个场合。 */
      if (!opt['只质量']) {
        const q = checkCardFigure(x, e, { deep: !!opt['深检'] });
        for (const p of q.problems) {
          /* 质量问题与「缺图」分级：缺图=硬错误（阻断），质量问题=也阻断但分开报，
             让人一眼看出是「图没有」还是「图不好」。 */
          problems.push(`${x.key}[配图质量 ${p}]`);
        }
        for (const w of (q.warnings || [])) warnings.push(`${x.key}[${w}]`);
      }
    }
    // L1+L2 单一判定、同码同判：judge 只算一次；人类模式与 --json 用同一份 problems、同一个退出码
    /* ★ 2026-12-01（T2 空真判据）：原来 `ok: problems.length === 0` —— **扫到 0 张卡时 problems 也是 0**
       ⇒ `ok:true` 假绿（"没发现违反"有两种原因：真检查了没问题，与**根本没有被检查的对象**）。
       口径同 `_题干门禁.mjs` 的 `emptyButHasIndex` 与 `_数据区门禁.mjs` 的 `vacuous`：
       **有索引文件却 0 张卡 ⇒ 判红**，并写清归因（索引有 N 个文件但扫到 0 张卡），不许只打一行 exit 1。
       ⚠ 只在"有索引文件"时判红：压根没有索引 = 还没建库，不是门禁失败。
       ⚠ 只作用于**门禁**动作：`清单 --json` 的形状契约是**纯 map**（首页生成器靠属性个数报"N 张卡已扫描"），
         那里塞信封就是破契约 —— 所以清单保持空 map 不变。 */
    const indexFileCount = indexFiles(ROOT).length;
    const emptyButHasIndex = action === '门禁' && indexFileCount > 0 && Object.keys(map).length === 0;
    if (emptyButHasIndex) {
      const why = `空真：索引有 ${indexFileCount} 个文件，但扫到 0 张卡 ⇒ 没有任何被检查的对象（这不是"通过"，是"没查成"）`;
      console.error('⛔ ' + why);
      console.error('  → 索引读不出 / 学科目录改名 / 索引被搬走，都会长这样；先跑 `node _配图门禁.mjs 清单` 看它认出几张卡。');
      process.exitCode = 1;
      break;
    }
    if (opt.json) {
      /* ⚠ 形状分两种，别混（2026-10-09 实测踩过）：`清单 --json` 是**纯 map**，首页生成器靠它的
         属性个数报「N 张卡已扫描」；`门禁 --json` 才带判定信封。把两者合一 = 页面把 ok/problems
         当成两张卡数。 */
      console.log(JSON.stringify(action === '清单' ? map : {
        ok: problems.length === 0, action, problems, warnings, archivedSkipped: archived, cards: map,
        stats: { total: Object.keys(map).length, indexFiles: indexFileCount },
      }));
      if (action === '门禁' && problems.length) process.exitCode = 1;
      break;
    }
    const g = {};
    for (const k of Object.keys(map)) g[map[k].state] = (g[map[k].state] || 0) + 1;
    console.log('配图状态：' + Object.entries(g).map(([k, v]) => `${k} ${v}`).join(' ｜ '));
    const needN = Object.values(map).filter(v => v.need === true).length;
    const haveN = Object.values(map).filter(v => v.need === true && v.ok).length;
    console.log(`必须配图的卡：${haveN}/${needN} 已就位`);
    if (warnings.length) console.log(`配图提示（不阻断，${warnings.length} 条）：\n   ` + warnings.slice(0, 12).join('\n   ') + (warnings.length > 12 ? `\n   … 另有 ${warnings.length - 12} 条` : ''));
    if (archived.length) console.log(`（已归档卡另有 ${archived.length} 张问题，只记录不阻断：${archived.join(' ')}）`);
    if (action === '门禁') {
      if (problems.length) { console.log('⛔ 配图门禁未通过：\n   ' + problems.join('\n   ')); process.exitCode = 1; }
      else console.log('配图门禁通过：已登记必须有图的题全部有图，且没有"提到图却没登记"的漏网卡。');
    } else {
      Object.keys(map).sort().forEach(k => {
        const v = map[k];
        console.log(`${k.padEnd(10)} ${v.state.padEnd(5)} 资产=[${(v.files || []).join(',') || '-'}]${v.inline ? '+内联图' : ''}${v.hasStemHtml ? '' : ' ⚠无题干.html'}`);
      });
    }
    break;
  }

  case '质量': {
    /* 配图质量专项：只列质量问题的卡（不进「缺图」那一套），供整改存量用。
       --深检 会逐张解码像素查红笔（慢，但结论确定）。 */
    const led = loadLedger();
    const cards = allCards();
    const rows = [];
    const warns = [];
    for (const x of cards) {
      const e = led.cards[x.key];
      const q = checkCardFigure(x, e, { deep: !!opt['深检'] });
      for (const w of (q.warnings || [])) warns.push({ key: x.key, text: w });
      if (!q.problems.length) continue;
      const kind = e ? e.kind : 'none';
      rows.push({ key: x.key, kind, problems: q.problems, assets: q.assets });
    }
    if (opt.json) {
      console.log(JSON.stringify({ ok: rows.length === 0, count: rows.length, rows, warnings: warns }));
      if (rows.length) process.exitCode = 1;
      break;
    }
    console.log(`配图质量：${rows.length} 张卡有问题${opt['深检'] ? '（已深检，含红笔）' : '（浅检：尺寸/来源/台账矛盾）'}`);
    if (warns.length) {
      console.log(`\n【提示级·不阻断】${warns.length} 条`);
      for (const w of warns.slice(0, 15)) console.log('  ' + w.key + '  ' + w.text);
      if (warns.length > 15) console.log(`  … 另有 ${warns.length - 15} 条`);
    }
    if (!rows.length) { console.log('\n✓ 全部通过（阻断级）。'); break; }
    /* 按问题类型分组，让人一眼看出欠账的规模 */
    const byKind = {};
    for (const r of rows) {
      for (const p of r.problems) {
        const t = /尺寸不足/.test(p) ? '尺寸不足'
          : /红笔/.test(p) ? '红笔残留'
            : /来源未登记/.test(p) ? '来源未登记'
              : /台账矛盾/.test(p) ? '台账矛盾' : '其他';
        (byKind[t] = byKind[t] || []).push(r.key + '  ' + p);
      }
    }
    for (const [t, list] of Object.entries(byKind)) {
      console.log(`\n【${t}】${list.length} 条`);
      for (const s of list.slice(0, 40)) console.log('  ' + s);
      if (list.length > 40) console.log(`  … 另有 ${list.length - 40} 条`);
    }
    process.exitCode = 1;
    break;
  }

  case '整改完成': {
    /* ★ 2026-11-23：把「待整改」标记清掉（该卡已经整改完，不再欠账）。
       必须走工具而不是手改 JSON —— 手改会绕过写锁与备份轮转，
       被 tests\run.mjs 的「真库零写入断言」当场抓到（本轮真踩过）。
       用法：node _配图门禁.mjs 整改完成 --card 学生|编号 [--note "整改说明"] */
    if (!opt.card) fail('整改完成 需要 --card 学生|编号');
    const x = resolveCard(opt.card);
    const led = loadLedger();
    const prev = led.cards[x.key];
    if (!prev) fail('台账里没有这张卡：' + x.key);
    if (!/待整改|已知欠账|待重配/.test(`${prev.fix || ''}`)) {
      console.log(`${x.key} 本来就没有待整改标记，无需处理。`);
      break;
    }
    const doneNote = opt.note || '已整改';
    led.cards[x.key] = {
      ...prev,
      fix: `已整改：${doneNote}`,
      fixAt: today(),
      fixBy: opt.by || 'agent',
      note: (prev.note ? prev.note + ' ｜ ' : '') + `整改完成：${doneNote}`,
    };
    saveLedger(led);
    console.log(`${x.key} 已标记整改完成：${doneNote}`);
    break;
  }

  case '待整改': {
    /* ★ 2026-11-23：把一批卡登记为「待整改」，让配图质量闸门**降级为警告**。
       用途：存量欠账一次改不完 ⇒ 若一律阻断，发版链路被欠账锁死；
       但完全放行又等于闸门虚设。折中：**显式登记 ⇒ 降级；未登记 ⇒ 阻断**。
       用法：
         node _配图门禁.mjs 待整改 --file <json>          # [{card, reason}]
         node _配图门禁.mjs 待整改 --card 学生|编号 --reason "为什么欠账"
         node _配图门禁.mjs 待整改 --list                # 只读：看当前登记的欠账
       登记会写进台账条目的 fix 字段（留痕：谁、何时、为什么）。 */
    const led = loadLedger();
    if (opt.list) {
      const list = Object.entries(led.cards).filter(([, v]) => /待整改|已知欠账|待重配/.test(`${v.fix || ''} ${v.note || ''} ${v.ref || ''}`));
      console.log(`已登记为待整改的卡：${list.length} 张`);
      for (const [k, v] of list) console.log(`  ${k.padEnd(12)} fix=${v.fix || '(无)'}`);
      break;
    }
    if (opt.file) {
      if (!fs.existsSync(opt.file)) fail('文件不存在：' + opt.file);
      const list = readJson(opt.file);
      if (!Array.isArray(list)) fail('文件内容应为数组：[{card,reason}]');
      for (const row of list) {
        if (!row || !row.card) fail('每项都要有 card');
        const x = resolveCard(row.card);
        const prev = led.cards[x.key] || {};
        led.cards[x.key] = {
          ...prev,
          need: prev.need === undefined ? true : prev.need,
          kind: prev.kind || 'jpg',
          ref: prev.ref || '',
          note: prev.note || '',
          fix: `待整改：${row.reason || '（未写原因）'}`,
          fixAt: today(),
          fixBy: opt.by || 'agent',
          by: prev.by || 'agent',
          date: prev.date || today(),
        };
      }
      saveLedger(led);
      console.log(`已登记 ${list.length} 张卡为待整改 → ${LEDGER}`);
      break;
    }
    if (!opt.card) fail('用法：待整改 --card 学生|编号 --reason "..."｜--file <json>｜--list');
    const x = resolveCard(opt.card);
    const prev = led.cards[x.key] || {};
    led.cards[x.key] = {
      ...prev,
      need: prev.need === undefined ? true : prev.need,
      kind: prev.kind || 'jpg',
      ref: prev.ref || '',
      note: prev.note || '',
      fix: `待整改：${opt.reason || '（未写原因）'}`,
      fixAt: today(),
      fixBy: opt.by || 'agent',
      by: prev.by || 'agent',
      date: prev.date || today(),
    };
    saveLedger(led);
    console.log(`${x.key} 已登记为待整改：${led.cards[x.key].fix}`);
    break;
  }

  default:
    console.log('未知动作：' + action + '\n可用：扫描 / 登记 / 批量 / 清单 / 门禁 / 质量 / 待整改');
    process.exitCode = 2;
}
