#!/usr/bin/env node
/**
 * 拾光小册 · 配方引擎（AI 方法层的唯一读取/校验入口）
 *
 * 为什么要有这个文件（2026-10-27 建）：
 *   本仓的"数据层"已经齐全（索引/台账/门禁/渲染/打印），但**"怎么用 AI 把照片变成卡"这件事
 *   一直只存在于作者的工作习惯里**——没有随程序交付。别人换了自己的 AI，就得把同样的坑
 *   重新踩一遍。本文件把那一层变成可加载、可校验、可自检的**文本资产**。
 *
 * 分层职责（关键：内核一行不动）：
 *   · 内核（src\tools 其余工具）= 数据、门禁、渲染、打印 —— 不认识任何一道题、任何学科
 *   · 配方（src\recipes\）= 提示词 / 输出契约 / 验收清单 / 反例库 —— 纯文本，可插拔
 *   · 本文件 = 只做三件事：**拼提示词、校验输出、给自检打分** —— 绝不写用户库
 *
 * 【铁律一】本工具**从不写入用户数据根**。它只读配方、只写调用方指定的输出文件。
 *   入库仍由现有工具负责（`_作答门禁.mjs` 管 answerSlots、`_标记复习.mjs` 管准入），
 *   本工具不越过任何一道既有闸门。
 *
 * 【铁律二】schema 必须**真校验**，不能只当文本读给前端看。
 *   原型（work\github-publish\proto）的教训：schema.json 写得很漂亮，但运行时零校验，
 *   真正的闸只有 3 条手写规则 ⇒ enum、maxLength、minItems 全是摆设，"门禁"是假的。
 *   本文件实现一个**零依赖**的 JSON Schema 子集校验器（只支持本仓配方实际用到的关键字），
 *   并且把 `confidence` 与 `sourceImageSha256` 列为**必填**——原型就因为缺 confidence
 *   导致单题配方永远进不了 trusted、每条都被迫跑两遍。
 *
 * 用法：
 *   node src\tools\_配方.mjs 清单 [--packs <经验包根>]
 *   node src\tools\_配方.mjs 收件箱
 *   node src\tools\_配方.mjs 找图 --sha <内容指纹或前12位>   （照片改名后按指纹找回那一张）
 *   node src\tools\_配方.mjs 组装 --recipe ingest-single --subject 数学 --image <原图路径> [--out <任务.md>]
 *                              [--card <包id>/<卡id>@<版本>]… [--card-conflict deny|first|all] [--packs <经验包根>]
 *   node src\tools\_配方.mjs 校验 --in cards.json [--recipe <id>] [--json]
 *     （输入允许在 JSON 外裹一段说明文字：容错抽取的**唯一实现**是本文件的 extractJsonText，
 *       录题页与 `_录题任务.mjs 绑定校验` 共用它 —— 页面不再自己截花括号）
 *   node src\tools\_配方.mjs 自检 --recipe <id> --in cards.json [--json]
 *   node src\tools\_配方.mjs 指纹 [--recipe <id>]
 *
 * 退出码：0=通过  1=校验/自检未通过  2=参数或环境错误
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'node:url';
import { APP_ROOT, libraryRoot, toolPath, TOOL_DIR } from './_库根.mjs';
import { createTask, newTaskId } from './_录题任务.mjs';
import { lookupGateRequired } from './_来源.mjs';
/* ★ 2026-11-04（M1·实测）：参数解析改走**唯一实现** `_参数.mjs`。 */
import { parseArgs, COMMON_VALUE_FLAGS } from './_参数.mjs';
/* ★ 2026-11-13（批次 4）：文本相似度抽到零副作用模块 —— 入库器的"疑似重复"提示也要用它。 */
import { dice } from './_相似度.mjs';

/* ⚠ 2026-10-31：**不要**在模块顶层 import `_路径护栏.mjs`。
 *   那个模块在**导入时**就求值 `libraryRoot()` 并缓存，于是它会抢在下面
 *   `process.env.CTB_DATA = …`（--data 参数的落地点）之前把库根定死
 *   ⇒ `--data` 直接失效（实测：root 仍指向仓库 src，而不是 --data 指的库）。
 *   教训同族：**任何在导入期求值库根的模块，都不能在参数处理之前被引入**。
 *   下面的 `insideLib()` 用**本次运行的库根**自建同口径判据（纯字符串、零 IO），
 *   与 `_路径护栏.mjs` 的 `isInsideRoot` 逐条同族（归一化 + 带尾分隔符前缀比较 + 小写）。 */
function insideLib(root, abs) {
  const base = path.normalize(root);
  const prefix = (base.endsWith(path.sep) ? base : base + path.sep).toLowerCase();
  const a = path.normalize(String(abs)).toLowerCase();
  return a === prefix.slice(0, -1) || a.startsWith(prefix);
}

const argv = process.argv.slice(2);
/* ★ 2026-11-04（M1·实测）：参数解析改走**唯一实现** `_参数.mjs`。
   原先这里是"下一个参数像不像 flag 决定它是不是值"的自抄解析器 ⇒
   值以 `--` 开头时会被**解析成另一个 flag**（凭空打开一个开关）。
   现在：已知带值 flag **无条件消费下一个参数**（哪怕它长得像 flag）。
   ⚠ `--card` **可重复**（多张选卡）⇒ parseArgs 只保留最后一个 ⇒ 重复项仍走 argv 扫描
     （多值不是解析，见下面 allOf 的注释）。 */
const { action: _cmd, opt } = parseArgs(argv, {
  valueFlags: [
    ...COMMON_VALUE_FLAGS,
    // 本工具专属的带值 flag（**布尔开关不要列进来**：json/task/all 是开关）
    'recipe', 'recipe-ver', 'fingerprint', 'subject', 'textbook', 'image', 'sha',
    'in', 'out', 'cards', 'contract-digest', 'packs', 'student', 'ingest-mode',
  ],
});
/* 缺省命令 = 空（与改前 `argv[0] || ''` 同口径）。 */
const cmd = _cmd || '';
/* 取值语义与改前 `valOf` 一致：给了 flag 但没给值 ⇒ 回落默认值（不是 `true`）。 */
const valOf = (k, d) => { const v = opt[k]; return (v === undefined || v === true) ? d : v; };
const has = (k) => argv.includes(k);   /* 只用于"这个 flag 有没有出现"（不看值） */
const JSON_OUT = !!opt.json;

/* --data 走环境变量同一条路（与 `生成状态.mjs` 同一惯例）：
   桌面壳会显式把 DataRoot 传进来，避免"壳以为库在 A、工具以为库在 B"这类口径漂移
   （本仓踩过：工具搬走后 ROOT 算成了程序目录，对空库报绿）。*/
const explicitData = valOf('data', null);
if (explicitData) process.env.CTB_DATA = path.resolve(explicitData);

/* ══════════════ 经验包（批次 2「经验包试点」）：选卡进提示词 ══════════════
 * 分层：**包文件长什么样、怎么校验、怎么装载** 全归 `_经验包.mjs`（导出面见 `批次2-接口契约` §2.2）；
 *   本文件只做三件事：把 `--card` 解析成选卡串（形状/失败原因由它给）、按 `steps[]` 处置冲突、
 *   把卡正文与摘要接进任务单与任务记录。**本文件不解析 pack.json、不写任何经验包文件。**
 *
 * ★ 为什么**惰性**装载（而不是顶层 `import`）：
 *   本文件同时是 `校验/自检/指纹/收件箱/找图` 这些**与经验包无关**的子命令的入口，还被
 *   `_录题任务.mjs` import（导出 extractJsonText）。顶层静态 import 会把"经验包文件缺失/写坏"
 *   升级成"整个配方层一起失效"——那些子命令一行都不该受影响。
 *   惰性装载后：不用经验包的命令**一个字节都不碰它**（无 `--card` 的 `组装`、`指纹` 也因此
 *   与今天逐字节相同）；真要用而装载失败时**响亮退 2**并给出原因，不静默降级。
 *
 * 冲突判据（契约 §3.1）：两张被选卡声明了**同一个 `steps[]` 元素** ⇒ 冲突。
 *   deny（默认）⇒ exit 2 并点名「步骤 X 被两张卡同时覆盖：A 与 B」；first ⇒ 保留先给的，
 *   让位的卡**打印一行**（不静默）；all ⇒ 全部按顺序拼入。 */
let _packsMod = null;
async function packsEngine() {
  if (_packsMod) return _packsMod;
  const url = new URL('./_经验包.mjs', import.meta.url);
  try { _packsMod = await import(url.href); }
  catch (e) {
    throw new Error('经验包引擎装载失败：' + String((e && e.message) || e) +
      '\n  --card / 清单里的经验包段落需要它（<程序目录>\\tools\\_经验包.mjs）；其余子命令不受影响。');
  }
  return _packsMod;
}

/** `--packs <目录>` 显式经验包根（测试与命令行用；不传则由 `_经验包.mjs` 按 CTB_PACKS → 默认目录解析） */
function packsExplicit() {
  const v = valOf('packs', '');
  return v ? path.resolve(v) : undefined;
}

/** 取可重复参数（`--card` 可多次）的全部值：`--card` 后面没有值 ⇒ 参数错（不静默当成"没给"）
 *  ⚠ 为什么重复项还走 argv 扫描：**多值不是解析**。parseArgs 的 opt 只能存一个值（最后一个），
 *    而 `--card` 允许连给多次（选多张经验卡）⇒ 重复项必须自己收。其余单值 flag 一律走 parseArgs。 */
function allOf(k) {
  const vals = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] !== k) continue;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) return { ok: false, why: '参数 ' + k + ' 缺少值' };
    vals.push(v); i++;
  }
  return { ok: true, vals };
}

const cardName = (c) => c.packId + '/' + c.cardId + '@' + c.version;

/** 选卡 + 冲突处置（本文件唯一实现）。返回 { ok:true, cards, conflict, yielded } | { ok:false, code, msg } */
async function selectCards() {
  const got = allOf('--card');
  if (!got.ok) return { ok: false, code: 2, msg: got.why };
  const sels = got.vals.map((s) => String(s).trim());
  const ccIdx = argv.indexOf('--card-conflict');
  const conflict = ccIdx >= 0 ? argv[ccIdx + 1] : 'deny';
  if (ccIdx >= 0 && (conflict === undefined || conflict.startsWith('--'))) {
    return { ok: false, code: 2, msg: '--card-conflict 缺少值（应为 deny|first|all）' };
  }
  if (!['deny', 'first', 'all'].includes(conflict)) {
    return { ok: false, code: 2, msg: '--card-conflict 只接受 deny|first|all，收到「' + conflict + '」' };
  }
  if (!sels.length) return { ok: true, cards: [], conflict, yielded: [] };

  const root = packsExplicit();
  let P;
  try { P = await packsEngine(); }
  catch (e) { return { ok: false, code: 2, msg: String((e && e.message) || e) }; }

  const cards = [];
  const seenSel = new Set();
  for (const sel of sels) {
    if (!sel) return { ok: false, code: 2, msg: '--card 的值为空' };
    /* 同一张卡选两次：不是"冲突策略"能处置的事（两个 `--card` 指向同一份正文），
       当参数错拒掉，而不是给出「A 与 A 冲突」这种看不懂的报错。 */
    if (seenSel.has(sel)) return { ok: false, code: 2, msg: '同一张卡被选了两次：' + sel };
    seenSel.add(sel);
    const r = P.loadCard(sel, root);
    if (!r || !r.ok) {
      return { ok: false, code: 2, msg: (r && r.why ? r.why : '选卡失败') + '（选卡串：' + sel + '）' };
    }
    const c = r.card || {};
    const sha = String(c.bodySha256 || '');
    /* 摘要与任务记录都要写进这个值；契约 §2.2 的 loadCard 必须带 bodySha256。
       缺了就直接拒 —— 绝不把 undefined 拼进 contractDigest（那会算出一个看似合法的错摘要）。 */
    if (!/^[0-9a-f]{64}$/.test(sha)) {
      return { ok: false, code: 2, msg: '经验包引擎没给出卡正文 sha256（' + sel + '）—— 契约 §2.2 的 loadCard 必须带 bodySha256' };
    }
    cards.push({
      packId: c.packId, cardId: c.cardId, version: c.version,
      body: String(c.body || ''), sha256: sha,
      steps: Array.isArray(c.steps) ? c.steps.map(String) : [],
      title: c.title || '',
    });
  }

  /* 冲突判定：按 `--card` 出现顺序扫一遍，同一个 `steps[]` 元素被两张卡声明即冲突。 */
  const owner = new Map();
  const conflicts = [];
  for (const c of cards) {
    for (const s of c.steps) {
      if (owner.has(s)) conflicts.push({ step: s, a: owner.get(s), b: c });
      else owner.set(s, c);
    }
  }
  if (!conflicts.length) return { ok: true, cards, conflict, yielded: [] };

  if (conflict === 'deny') {
    return {
      ok: false, code: 2,
      msg: '选卡冲突：\n  ' + conflicts.map((x) => '步骤「' + x.step + '」被两张卡同时覆盖：' + cardName(x.a) + ' 与 ' + cardName(x.b)).join('\n  '),
      conflicts,
    };
  }
  if (conflict === 'all') return { ok: true, cards, conflict, yielded: [] };

  /* first：保留先给的，让位的卡**整卡**不进提示词，但必须打印一行（不许静默丢卡）。 */
  const kept = [], yielded = [], owner2 = new Map();
  for (const c of cards) {
    const dup = c.steps.filter((s) => owner2.has(s));
    if (dup.length) {
      yielded.push({ card: c, steps: [...new Set(dup)], by: [...new Set(dup.map((s) => owner2.get(s)))] });
      continue;
    }
    kept.push(c);
    for (const s of c.steps) owner2.set(s, c);
  }
  return { ok: true, cards: kept, conflict, yielded };
}

/* ══════════════ 配方根：与 _库根.mjs 的 APP_ROOT 同口径 ══════════════
 * 发布包：<AppRoot>\recipes\        （build-release.ps1 把 src\recipes 平移到 app\recipes）
 * 开发区：<仓库>\src\recipes\       （APP_ROOT 在开发区就是 <仓库>\src）
 * 老布局（工具散在库根）：没有 recipes，显式报错而不是静默返回空。 */
function recipesRoot() {
  const cand = path.join(APP_ROOT, 'recipes');
  if (fs.existsSync(cand)) return cand;
  throw new Error(
    '找不到配方目录：' + cand + '\n' +
    '  说明：配方随程序包发布（app\\recipes）。若你在开发区，应为 <仓库>\\src\\recipes；\n' +
    '  若是老布局（工具散在库根），本程序没有配方层，请用发布包里的版本。\n' +
    '  当前程序目录=' + APP_ROOT + '　库目录=' + libraryRoot()
  );
}

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const readText = (p) => fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '');
const readJson = (p) => JSON.parse(readText(p));

/* ══════════════ 容错文本抽取（**唯一实现**） ══════════════
 * 立：2026-11-03（批次 1 收尾 · P1-#1）。输入不是机器产物，而是**用户从自己的 AI 粘回来的东西**：
 * AI 常常在 JSON 外裹一段解释文字（「好的，以下是结果：{…} 希望有帮助」）⇒ 截取首个 `{`
 * 到最后一个 `}` 能救回这一大类。
 *
 * ★ 为什么必须**只有一个实现**：录题页（`src\app\js\views\ingest.js`）此前自己写了一份同样的截取，
 *   注释还自称「与工具侧同一容错口径」——而工具侧当时是**裸 JSON.parse**，注释是假的
 *   （施工方案 §2.1 点名的 P1-5 类缺陷）。两份实现必然漂移（本仓 L-286）：页面放行、CLI 拒收
 *   （或反过来），同一次粘贴的结论取决于从哪个入口进来。
 *   现在口径只住在这里；页面的职责退化成"把用户粘的原文**原样**交出去"（只 trim）。
 *
 * 行为**只变宽、不变窄**（先原样试，失败才截取）：
 *   · how='asis'            整段就是合法 JSON（= 原行为，一个字节都没变）
 *   · how='braces'          剥掉花括号外的说明文字后合法
 *   · how='none'            内容里连花括号都没有（ok=false）
 *   · how='braces' & !ok    有花括号，但括号里面也不是合法 JSON（报错指向**截取后**的文本）
 * `value` 只在 ok=true 时有意义（已解析好的值）。
 *
 * ⚠ 调用方**必须**把 how 说出口（`校验` 打印一行、`--json` 带 `extracted`）：
 *   静默放宽比不放宽更坏 —— 用户会以为程序本来就这么严，出了事找不到原因。
 */
export function extractJsonText(raw) {
  const src = String(raw == null ? '' : raw).replace(/^\uFEFF/, '');
  const attempt = (t) => { try { return { ok: true, value: JSON.parse(t) }; } catch (e) { return { ok: false, err: e }; } };
  const whole = attempt(src);
  if (whole.ok) return { text: src, how: 'asis', ok: true, value: whole.value, error: null };
  const a = src.indexOf('{'), b = src.lastIndexOf('}');
  if (a >= 0 && b > a) {
    const cut = src.slice(a, b + 1);
    const inner = attempt(cut);
    return { text: cut, how: 'braces', ok: inner.ok, value: inner.ok ? inner.value : null, error: inner.ok ? null : inner.err };
  }
  return { text: src, how: 'none', ok: false, value: null, error: whole.err };
}

/** 把目录里的 *.json 读成对象；任何解析失败都抛（绝不"当空的"） */
function listRecipeDirs() {
  const root = recipesRoot();
  const out = [];
  for (const name of fs.readdirSync(root)) {
    if (name.startsWith('_') || name.startsWith('.')) continue;
    const dir = path.join(root, name);
    if (!isDir(dir)) continue;
    const meta = path.join(dir, 'meta.json');
    if (!isFile(meta)) continue;
    out.push({ id: name, dir });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

function loadMeta(id) {
  const root = recipesRoot();
  const dir = path.join(root, id);
  const metaFile = path.join(dir, 'meta.json');
  if (!isFile(metaFile)) throw new Error('配方不存在或缺 meta.json：' + id);
  const meta = readJson(metaFile);
  if (meta.id !== id) {
    throw new Error('配方 id 与目录名不一致：目录=' + id + '　meta.id=' + meta.id +
      '（改名必须两处同改，否则指纹与引用会漂）');
  }
  return { meta, dir };
}

/* ══════════════ 层拼装：${subject} / ${textbook} 占位符 ══════════════
 * 原型缺陷：两个配方的 layers 同时列了数学+物理+英语三个文件，拼装时无条件全拼，
 * ⇒ 物理题也带着英语规则。现在改成**占位符 + 按需替换**：
 *   · 出现 ${subject} 的层，按 --subject 换成具体学科文件；找不到该学科 → 回落 通用.md 并**响亮警告**
 *   · 出现 ${textbook} 的层，只有显式给 --textbook 才挂载（默认不挂）
 *   · 层文件缺失 → **抛错**，不再静默跳过（原型 server.mjs 是静默跳过的，等于配方悄悄残废） */
function resolveLayers(meta, opts, warn) {
  const root = recipesRoot();
  const layers = Array.isArray(meta.layers) ? meta.layers : [];
  if (!layers.length) throw new Error('配方 ' + meta.id + ' 的 meta.layers 为空');
  const files = [];
  for (const rel of layers) {
    if (rel.includes('${subject}')) {
      const subj = String(opts.subject || '').trim();
      if (!subj) throw new Error('配方 ' + meta.id + ' 需要 --subject（学科），例如 --subject 数学');
      const hit = rel.replace('${subject}', subj);
      if (isFile(path.join(root, hit))) { files.push(hit); continue; }
      const fallback = rel.replace('${subject}', '通用');
      if (!isFile(path.join(root, fallback))) {
        throw new Error('学科文件与兜底文件都不存在：' + hit + ' / ' + fallback);
      }
      warn.push('配方 ' + meta.id + ' 没有「' + subj + '」的学科文件，已回落 _subject/通用.md' +
        '（该学科的判错规则不会生效，建议补一份 src\\recipes\\_subject\\' + subj + '.md）');
      files.push(fallback);
      continue;
    }
    if (rel.includes('${textbook}')) {
      const tb = String(opts.textbook || '').trim();
      if (!tb) continue;                       // 默认不挂载，空占位不产生开销
      const hit = rel.replace('${textbook}', tb);
      if (!isFile(path.join(root, hit))) throw new Error('教材层不存在：' + hit);
      files.push(hit);
      continue;
    }
    if (!isFile(path.join(root, rel))) throw new Error('配方层文件缺失：' + rel + '（在 ' + root + '）');
    files.push(rel);
  }
  return files;
}

/** 组装最终提示词。返回 {text, layers, hash, warnings} */
function compose(id, opts) {
  const { meta, dir } = loadMeta(id);
  const warn = [];
  const layerFiles = resolveLayers(meta, opts, warn);
  const root = recipesRoot();

  const parts = [];
  for (const rel of layerFiles) parts.push({ rel, text: readText(path.join(root, rel)).trim() });

  const ownPrompt = path.join(dir, 'prompt.md');
  if (!isFile(ownPrompt)) throw new Error('配方缺 prompt.md：' + id);
  parts.push({ rel: id + '/prompt.md', text: readText(ownPrompt).trim() });

  const ap = path.join(dir, 'anti-patterns.md');
  let antiText = '';
  if (isFile(ap)) {
    antiText = readText(ap).trim();
    parts.push({ rel: id + '/anti-patterns.md', text: antiText });
  } else {
    warn.push('配方 ' + id + ' 没有 anti-patterns.md —— 反例库是质量基础设施，缺它等于没有踩坑经验');
  }

  const text = parts.map((p) => p.text).join('\n\n---\n\n');

  /* 内容指纹：把**实际拼进去的每一层**算进来。
     用途：① 任务单上写出"这份提示词是哪一版"，事后可复现；② 改任何一个字，指纹必变，
     从而能回答"换了反例之后质量变好还是变差"。原型完全没有这个能力。 */
  const h = crypto.createHash('sha256');
  for (const p of parts) { h.update(p.rel); h.update('\u0000'); h.update(p.text); h.update('\u0000'); }
  const hash = h.digest('hex').slice(0, 12);

  return { meta, dir, text, parts, layerFiles, hash, warnings: warn };
}

/* ══════════════ 零依赖 JSON Schema 子集校验器 ══════════════
 * 支持的关键字（够用即止，不追求完整实现）：
 *   type / required / properties / additionalProperties / enum / const
 *   pattern / minLength / maxLength / minItems / maxItems / minimum / maximum / items
 * 遇到不支持的关键字 → **报错**，而不是静默放过（静默放过 = 假门禁，本仓吃过这个亏）。 */
const SUPPORTED = new Set(['$schema', 'title', 'description', 'type', 'required', 'properties',
  'additionalProperties', 'enum', 'const', 'pattern', 'minLength', 'maxLength',
  'minItems', 'maxItems', 'minimum', 'maximum', 'items']);

/* ★ 2026-11-18（独立判卷口径）：**整页多条**配方族。
   这些配方的输出都是"一页 → 多条 cards + pageSummary + skipped"，因此共用同一条
   `skipped` 非空铁律与同一条"0 卡是合法结果"的语义。新增整页配方时把 id 加进来，
   别在判据里再写死单个配方名（写死 = 下个配方漏改 = 静默退化）。 */
const PAGE_RECIPES = new Set(['ingest-page', 'ingest-independent', 'ingest-auto']);

function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v;
}

function validateNode(node, schema, at, errs) {
  for (const k of Object.keys(schema)) {
    if (!SUPPORTED.has(k)) errs.push(at + ' schema 用了不支持的校验关键字「' + k + '」（拒绝静默放过）');
  }
  if (schema.type) {
    const want = [].concat(schema.type);
    const got = typeOf(node);
    const ok = want.some((w) => w === got || (w === 'number' && got === 'integer'));
    if (!ok) { errs.push(at + ' 类型应为 ' + want.join('|') + '，实际 ' + got); return; }
  }
  if ('const' in schema && node !== schema.const) errs.push(at + ' 必须等于 ' + JSON.stringify(schema.const));
  if (schema.enum && !schema.enum.includes(node)) {
    errs.push(at + ' 取值不在允许集合内：' + JSON.stringify(node) + '　允许=' + JSON.stringify(schema.enum));
  }
  if (typeof node === 'string') {
    if (schema.minLength != null && node.length < schema.minLength) errs.push(at + ' 长度 ' + node.length + ' < 最小 ' + schema.minLength);
    if (schema.maxLength != null && node.length > schema.maxLength) errs.push(at + ' 长度 ' + node.length + ' > 最大 ' + schema.maxLength);
    if (schema.pattern && !new RegExp(schema.pattern).test(node)) errs.push(at + ' 不符合格式 ' + schema.pattern);
  }
  if (typeof node === 'number') {
    if (schema.minimum != null && node < schema.minimum) errs.push(at + ' 小于最小值 ' + schema.minimum);
    if (schema.maximum != null && node > schema.maximum) errs.push(at + ' 大于最大值 ' + schema.maximum);
  }
  if (Array.isArray(node)) {
    if (schema.minItems != null && node.length < schema.minItems) errs.push(at + ' 元素数 ' + node.length + ' < 最少 ' + schema.minItems);
    if (schema.maxItems != null && node.length > schema.maxItems) errs.push(at + ' 元素数 ' + node.length + ' > 最多 ' + schema.maxItems);
    if (schema.items) node.forEach((el, i) => validateNode(el, schema.items, at + '[' + i + ']', errs));
  }
  if (typeOf(node) === 'object') {
    const props = schema.properties || {};
    for (const r of (schema.required || [])) {
      if (!(r in node)) errs.push(at + ' 缺必填字段「' + r + '」');
    }
    if (schema.additionalProperties === false) {
      for (const k of Object.keys(node)) {
        if (!(k in props)) errs.push(at + ' 出现契约外字段「' + k + '」（多写字段会被下游忽略，等于白写）');
      }
    }
    for (const k of Object.keys(props)) {
      if (k in node) validateNode(node[k], props[k], at + '.' + k, errs);
    }
  }
}

export function validateAgainst(recipeId, obj, taskRecipe = null) {
  const { dir } = loadMeta(recipeId);
  const schemaFile = path.join(dir, 'schema.json');
  if (!isFile(schemaFile)) throw new Error('配方 ' + recipeId + ' 缺 schema.json —— 没有输出契约就无法校验');
  const schema = readJson(schemaFile);
  // 每次读取独立 schema。旧任务只豁免新增的必填项，提供时仍查类型及所有子字段。
  if (taskRecipe && taskRecipe.id === recipeId && !lookupGateRequired(taskRecipe)) {
    const item = schema.properties?.cards?.items;
    if (item?.required) item.required = item.required.filter(k => k !== 'lookup');
  }
  const errs = [];
  validateNode(obj, schema, 'root', errs);
  return errs;
}

/* ══════════════ 自检：与 examples 的期望比对（给"别人的 AI"打分） ══════════════
 * 这不是回归测试，是**评分卡**：用户拿自己的 AI 跑同一配方，用这里告诉他"你的 AI 在
 * 这套配方上能打多少分"。原型只比 5 项且忽略 pageSummary —— 这里补上结构差异。
 * ★ 2026-11-13（批次 4）：文本相似度（原地的 `norm` + `dice`）已抽到零副作用模块 `_相似度.mjs`
 *   —— 入库器的"疑似重复"提示也要用它，而本文件是 **CLI**（被 import 会继承 argv 解析，见 L-874）。 */

function selfTest(recipeId, actual) {
  const { dir, meta } = loadMeta(recipeId);
  const exDir = path.join(dir, 'examples');
  if (!isDir(exDir)) throw new Error('配方 ' + recipeId + ' 没有 examples/ —— 无法自检（先备好黄金样本）');

  const cases = fs.readdirSync(exDir).filter((n) => isDir(path.join(exDir, n))).sort();
  if (!cases.length) throw new Error('配方 ' + recipeId + ' 的 examples/ 下没有样本');

  const results = [];
  for (const caseId of cases) {
    const f = path.join(exDir, caseId, 'expected.json');
    if (!isFile(f)) { results.push({ caseId, verdict: 'SKIP', detail: '缺 expected.json' }); continue; }
    const exp = readJson(f).expect || {};
    const checks = [];
    const A = (name, ok, detail) => checks.push({ name, ok, detail });

    /* ① 结构先过 schema —— 结构不合格，后面全免谈 */
    const structErrs = validateAgainst(recipeId, actual);
    A('结构符合 schema', structErrs.length === 0, structErrs.slice(0, 5).join('；') || 'ok');

    /* ② pageSummary（整页配方才有） */
    if (exp.pageSummary) {
      const got = actual && actual.pageSummary;
      if (!got) A('pageSummary 存在', false, '实际输出没有 pageSummary');
      else {
        for (const k of Object.keys(exp.pageSummary)) {
          A('pageSummary.' + k, Number(got[k]) === Number(exp.pageSummary[k]), '期望 ' + exp.pageSummary[k] + ' 实际 ' + got[k]);
        }
      }
    }

    /* ③ 条数 */
    if (Array.isArray(exp.cards)) {
      const got = (actual && Array.isArray(actual.cards)) ? actual.cards : [];
      A('cards 条数', got.length === exp.cards.length, '期望 ' + exp.cards.length + ' 实际 ' + got.length);
      for (let i = 0; i < Math.min(got.length, exp.cards.length); i++) {
        for (const k of Object.keys(exp.cards[i])) {
          const e = exp.cards[i][k], g = got[i] ? got[i][k] : undefined;
          if (typeof e === 'string' && ['questionText', 'studentAnswer', 'answer'].includes(k)) {
            const s = dice(e, g);
            A('cards[' + i + '].' + k + ' 相似度', s >= 0.6, 'dice=' + s.toFixed(2));
          } else {
            A('cards[' + i + '].' + k, g === e, '期望 ' + JSON.stringify(e) + ' 实际 ' + JSON.stringify(g));
          }
        }
      }
    }

    /* ④ 整页配方族的铁律：skipped 不许为空数组。
       ★ 2026-11-18（独立判卷口径）：`ingest-independent` 与 `ingest-page` 同为"整页多条"族，
       同样要求 `skipped` 非空——0 卡页的 `skipped` 写明"全部清晰可判"，
       绝不许留空数组装懂。判据按**族**判，不按单个配方写死，避免再加整页配方时漏改。 */
    if (PAGE_RECIPES.has(recipeId)) {
      const sk = actual && actual.skipped;
      A('skipped 非空（不许装懂）', Array.isArray(sk) && sk.length > 0, Array.isArray(sk) ? sk.length + ' 条' : '缺失');
    }

    const pass = checks.filter((c) => c.ok).length;
    const verdict = pass === checks.length ? 'PASS' : (pass >= checks.length * 0.6 ? 'MOSTLY' : 'FAIL');
    results.push({ caseId, verdict, pass, total: checks.length, checks });
  }
  return { recipe: recipeId, version: meta.version, results };
}

/* ══════════════ 收件箱：界面「录题」页的数据来源 ══════════════
 * 为什么由引擎提供而不是壳做：壳不该会"扫目录"（多一套文件系统语义就多一套越界风险）。
 * 引擎本来就知道库根在哪、也会算 sha256，让它顺带列出待处理照片最省事。
 *
 * 铁律：**只读**。不移动、不改名、不删除收件箱里的任何文件。
 * 用户把照片丢进 数据\_收件箱\<批次>\ 就行 —— 这就是"入口"，不需要文件选择对话框。 */
const IMG_RE = /\.(jpe?g|png|webp|bmp|tiff?)$/i;
const INBOX_SKIP = new Set(['_任务单', '_已处理', '_probe']);

/* ══════════════ 「已处理」判定：收件箱里哪些照片**不该再占待处理清单** ══════════════
 * 用户原话（2026-10-30）：「这个收件箱，把所有的照片都显示出来，又长又多，显示还慢，这个设置明显不合理。
 *   应该把已处理过的照片全部归档，不要在这个窗口显示了」。
 * 实测现场：256 张里 184 张早就变成过错题卡，列表却一张不落地全列，还对每张都算 sha256。
 *
 * 判据（两条，都可查证）：**这张照片已经被 `_原卷台账.json` 引用过**。
 *   那本台账是"卡 ↔ 原图"的唯一真源（`_原卷台账.mjs` 头部就这么写），
 *   所以"被它引用过"= 这张照片已经用掉、不再是待处理件。不猜、不看文件名、不看日期。
 *
 * ⚠ 2026-10-31 修（用户复报「这些照片我们都处理过了呀」还是显示着）：
 *   上一版（2026-10-30）**只认路径字符串**，于是漏判了一大片。实测现场：
 *   台账里同一张照片的 `page`/`import` 有时被记成**收件箱原路径**，
 *   有时被记成**原卷库里重命名后的路径**（例：收件箱 `.../p08-src61.jpg`
 *   ↔ 台账 `九年级/英语/原卷/课课练9上-p08-src61.jpg`）——**内容同一张，路径两套**。
 *   纯路径判据 ⇒ 这类件永远判不出来。真库实测：256 张里 **176 张路径命中**
 *   （page 命中 56 + 只被 import 命中 120），**内容判据额外命中 4 张**。
 *
 *   ⇒ 判据升级为**两条并行**：
 *     ① 路径命中（快，零 IO）：台账 page/import 的路径集合；
 *     ② 内容命中（慢，要读文件）：收件箱该件的 sha256 ∈ 候选文件的 sha256 集合。
 *       候选源两处：台账 page/import 点名的文件 **+ 各卡片目录里的 `原卷截图.jpg`**。
 *       加后者是因为有一批卡（错题卷图3~图7 → M0021~M0025）的 `page` 指向**另一张整页**，
 *       "这张照片本身"被裁成了卡片题图，而那张裁图不在台账引用集合里 ⇒ 只用台账会漏判这 5 张。
 *   ② 只在 ① 不命中时才算指纹 ⇒ **路径命中的 176 张仍然一次字节都不读**，
 *     2026-10-30 那次性能优化（256→80 张、502→214ms）**不被这次修复推翻**。
 *     （内容命中的那几张要读自己的字节才能算指纹，这是物理上躲不掉的，不是退化。）
 *
 *   为什么 ② 不会把没做过的照片藏起来：候选源里的文件要么就是**这张照片本身**
 *   （整页母本或导入原件），要么是**从它裁出来的题图**（裁图与母图字节必然不同，
 *   指纹相同仍等价于"同一张母图被用过"），判定方向一致。
 *
 *   退化方向（宁可多显示，绝不藏掉没做的）：台账缺失/损坏/cards 不是对象
 *     ⇒ 一律退回"全部待处理"并把原因说出来。
 *   为什么不把文件真的搬进 `_收件箱\_已处理\`：台账里现有 176 个不同路径指向 `_收件箱\…`，
 *   挪文件会让 `_原卷台账.mjs 门禁` 当场整片报红（"整页不在盘"）。归档要动真源，得连台账一起改，
 *   那是另一件事（要单独批准、可回滚）。本函数**只读**：不动任何文件、不写任何东西。 */
const LEDGER_NAME = '_原卷台账.json';

/* ══════════════ 「0 卡页」也是处理过的页（2026-11-19）══════════════
 * 用户报障现场：一份未批改的期中卷 6 页，AGENT 全流程跑完、6 张都登记成
 * 「整页无错题（0 卡）」闭环，`landedZeroAt` 都写进任务记录了 —— 而收件箱里那 6 张
 * **一张都没消失**，永远挂在待处理清单上。用户看到的结论是"这程序什么也没做"。
 *
 * 根因：`inboxArchivedSet()` 的"已处理"判据**只看 `_原卷台账.json`**（卡片 ↔ 原图），
 * 而 0 卡页天生**没有卡** ⇒ 永远不会出现在台账里 ⇒ 永远判不出"已处理"。
 * 更糟的是 `_录题入库.mjs` 的 0 卡分支当场打印「收件箱按台账判"已处理"」——
 * 那句是**假的**（实测：26 条 0 卡任务里 24 张至今挂在待处理清单）。
 *
 * 判据（与卡片判据同源、只是多一个真源）：任务记录 `_录题\t-*.json` 里
 * `landedZeroAt` 非空 ⇒ 这张原图已经走过"校验 → 确认 → 入库登记"全链，
 * 它就是处理过的。取证走任务记录自带的 `image.sha256` / `image.rel`。
 *
 * 性能：225 个任务记录、每个约 100 KB（含任务单全文）。不解析全部 ——
 * 先做**子串筛**（`"landedZeroAt"` 出现才 JSON.parse），实测 225 个文件读一遍 95 ms，
 * 真正解析的只有 26 个。收件箱列表的既有优化（路径命中零 IO）不受影响。
 *
 * 退化方向与其余判据一致：**宁可多显示，不可误藏**。任务记录读不动 / 形状不对 ⇒ 跳过，
 * 该件继续留在待处理清单。
 */
function inboxZeroCardSet(root) {
  const relSet = new Set();
  const shaSet = new Set();
  const dir = path.join(root, '_录题');
  if (!isDir(dir)) return { relSet, shaSet };
  let names;
  try { names = fs.readdirSync(dir); } catch { return { relSet, shaSet }; }
  for (const name of names) {
    if (!/^t-.*\.json$/i.test(name)) continue;
    const abs = path.join(dir, name);
    let txt;
    try { txt = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    /* 子串筛：绝大多数任务记录是 N 卡（没有 landedZeroAt），不必付 JSON.parse 的钱 */
    if (txt.indexOf('"landedZeroAt"') < 0) continue;
    let j; try { j = JSON.parse(txt.replace(/^\uFEFF/, '')); } catch { continue; }
    if (!j || !j.landedZeroAt) continue;
    const im = j.image;
    if (!im || typeof im !== 'object') continue;
    if (typeof im.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(im.sha256)) shaSet.add(im.sha256.toLowerCase());
    if (typeof im.rel === 'string' && im.rel.trim()) relSet.add(inboxRelKey(im.rel));
  }
  return { relSet, shaSet };
}

function inboxArchivedSet(root) {
  const set = new Set();
  /* ★ 2026-11-19：0 卡页（`landedZeroAt` 已登记）也算处理过 —— 见上方 inboxZeroCardSet 的事故说明。
     两条来源**并集**：台账（卡片 ↔ 原图）与任务记录（0 卡页）。任一条命中即归档。 */
  const zero = inboxZeroCardSet(root);
  for (const k of zero.relSet) set.add(k);
  const zeroSeen = (sha) => zero.shaSet.has(String(sha).toLowerCase());
  const p = path.join(root, LEDGER_NAME);
  if (!isFile(p)) return { set, seen: (sha) => zeroSeen(sha), doneBatches: null, doneStems: null, doneFamilies: null, transposed: null, note: '' };   // 新库/空库：正常的"还没有台账"，不是异常
  let doc;
  try { doc = readJson(p); }
  catch (e) {
    /* 台账坏了 ⇒ **宁可多显示**：退回"全部待处理"，并把原因说出来（不许静默把待处理件藏掉）。
       ⚠ 2026-11-19：`seen` 仍保留 0 卡判据 —— 台账坏不该让"确定处理过的 0 卡页"重新冒出来。 */
    return { set, seen: (sha) => zeroSeen(sha), doneBatches: null, doneStems: null, doneFamilies: null, transposed: null, note: '原卷台账读不动（' + String((e && e.message) || e).split('\n')[0] + '），已按"全部待处理"显示' };
  }
  const cards = (doc && doc.cards && typeof doc.cards === 'object' && !Array.isArray(doc.cards)) ? doc.cards : {};
  /* ① 路径集合 + 台账指纹集合（内容判据与转置判据都要用） */
  const refs = [];                       // 台账点名的绝对路径（去重后）
  const refSeen = new Set();
  const ledSha = new Set();              // 台账引用文件的 sha256（惰性算，见下）
  for (const key of Object.keys(cards)) {
    const c = cards[key] || {};
    for (const field of ['page', 'import']) {
      const v = c[field];
      if (typeof v !== 'string' || !v.trim()) continue;
      set.add(inboxRelKey(v));
      const abs = path.resolve(root, inboxRelKey(v));
      if (refSeen.has(abs)) continue;
      refSeen.add(abs);
      refs.push(abs);
    }
  }
  /* ①d **转置**判据（2026-10-31，同日按外部审查 C02 收紧）。
   *    有一批照片是**横着拍的**（手机把纸转过来），库里存了两份：
   *      收件箱 `_收件箱/2026-10-15-…物理10月阶段练习-p1p2.jpg`  （横置，2646×1860）
   *      库内   `九年级/物理/原卷/_横置备份-20261016/…-p1p2.jpg`（转正前，1860×2646）
   *    台账引用的是**转正后**那份 ⇒ 路径/指纹/批次/族四条判据全都认不出收件箱那张。
   *
   *    ⚠ 收紧原因（外部审查实测）：只比"尺寸互为转置 + 体积同量级"**不足以**下"已处理"结论——
   *      台账引用 1200×1600 的 A，收件箱放一张内容无关、恰好 1600×1200、体积比 1.000 的 B，
   *      B 就从待处理清单消失了。尺寸/体积只能当**候选筛选**，结论必须另有**内容证据**
   *      （sha256 相等），见 inboxTransposedSet() 的条件④与那里的取舍说明。
   *    代价：真正的"转正"件（重新编码过）从此留在待处理清单 —— 宁可多列，不可误藏。 */
  const transposed = inboxTransposedSet(root, cards);

  /* ①b **批次级**判据（2026-10-31，用户裁定「只要处理过，那当然不应该放在收件箱里了呀」）。
   *    为什么需要：同一份作业是**一次处理**的（同一次扫描、同一次挑错），
   *    不是逐页处理。台账里给一张卡记的 `page` 常常是**合卷扫描件**或**另一张整页**，
   *    而不是"这张照片所在的那一页"，于是纯路径/纯指纹判据认不出同批次的其它页。
   *    实测现场：错题卷批次的 7 张卡（M0019~M0025）的 `page` 全指向
   *    `九年级/原卷/九上第一周数学练习-扫描.jpg` 这类合卷件 ⇒ 收件箱里那 7 张原图一张都不认。
   *
   *    判据（**两条独立证据，任一成立**即该批次已建过卡 ⇒ 整批归档）：
   *      A. 台账的 `page`/`import` 里出现了**该批次目录下**的任一路径
   *         （例：`_收件箱/2026-10-08-某学生A-数学-学习与评价29页/p01.jpg` 被 M0027 引用
   *           ⇒ 该批次已建卡 ⇒ 同批次的 p06/p07/p20/p24 也算处理过）。
   *         这条最可靠：路径是机器写的，不会有措辞差异。
   *      B. 台账的 `source`/`note` 里出现了该批次的**日期**
   *         （例：批次目录 `2026-10-06-某学生A-数学-错题卷` ↔ source `2026-10-06 数学错题卷`）。
   *         这条补 A 的盲区：卡的 `page` 指向合卷件时，目录名对不上，但日期两边都有。
   *
   *    收紧（防误藏）：
   *      · 只认**收件箱里真实存在的批次目录**（不猜、不模糊匹配）；
   *      · A 要路径**真的在该批次目录下**（不是全库任意路径）；
   *      · B 要日期在 source 里**原样出现**；
   *      · 从未建过卡的批次 ⇒ 整批留在待处理清单（不多藏）。
   *    ⚠ 代价（诚实记录）：这会把"该批次里孩子做对了、因此没建卡的页"也归档。
   *      这是用户明确要的语义（整份作业处理过就算处理过），原图仍在收件箱里，随时可再挑错。 */
  const doneBatches = new Set();
  const batchDates = inboxBatchDates(root);       // 批次目录名 → 该批次的日期串
  for (const key of Object.keys(cards)) {
    const c = cards[key] || {};
    /* 证据 A：page/import 落在某个批次目录下。
       ⚠ 这里**不能**用 inboxRelKey（它会转小写）：批次目录名里可能有大写
       （实测 `2026-10-22-某学生A-英语-七上Unit1起-51页` 里的 `Unit1`），
       转小写后与真实目录名对不上 ⇒ 批次认不出来。
       所以这里只做**分隔符归一**，大小写保持原样。 */
    for (const field of ['page', 'import']) {
      const v = c[field];
      if (typeof v !== 'string' || !v.trim()) continue;
      const norm = String(v).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
      const m = norm.match(/^_收件箱\/([^/]+)\//);
      if (m) { doneBatches.add(m[1]); break; }
    }
    /* 证据 B：source/note 里含该批次的日期 */
    const blob = [c.source, c.note].map(x => String(x || '')).join('\n');
    if (blob.trim()) {
      for (const [b, dates] of batchDates) {
        if (dates.some(x => blob.includes(x))) { doneBatches.add(b); break; }
      }
    }
  }
  /* ①c **顶层同族**判据（2026-10-31）。
   *    收件箱**顶层**（没有批次目录）的照片，常常是同一份材料的**一组页**或**一组变体**：
   *      `2026-10-15-某学生B-物理10月阶段练习-p1p2.jpg` … `-p7p8.jpg`、`-答题纸1.jpg`、`-答题纸2.jpg`
   *      `2026-10-07-…默写-原卷.jpg` / `-原卷-增强.png` / `-标准答案.jpg`
   *      `2026-10-05-…数学-作业.jpg` / `-作业-转正.jpg`
   *    它们没有批次目录 ⇒ 判据①②认不出，批次级判据（①b）也覆盖不到。
   *    判据：**同一个"族"里，只要有一个件已被台账引用 ⇒ 整族都算处理过**。
   *
   *    "族"的定义（两条同时成立才算一族，刻意保守）：
   *      · **共享前缀**：去掉页码/加工后缀后剩下的部分相同
   *        （`2026-10-15-某学生B-物理10月阶段练习-p1p2` 与 `…-答题纸2` 同族；
   *          `…数学-作业` 与 `…数学-作业-转正` 同族）；
   *      · 前缀**够长**（≥ 8 个字符）—— 否则「数学作业」会把「数学作业2」也拖进来。
   *
   *    收紧：只认**顶层**文件；只认台账**确实引用过**的族；
   *          没被引用过的族 ⇒ 一张都不归档（不多藏）。 */
  const doneStems = new Set();
  const doneFamilies = new Set();
  for (const key of Object.keys(cards)) {
    const c = cards[key] || {};
    for (const field of ['page', 'import']) {
      const v = c[field];
      if (typeof v !== 'string' || !v.trim()) continue;
      const norm = String(v).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
      if (!norm.startsWith('_收件箱/')) continue;
      const parts = norm.split('/');
      const fileName = parts[parts.length - 1];
      /* 顶层文件（parts.length===2）：登记"主体"与"族" */
      if (parts.length === 2) {
        doneStems.add(inboxVariantStem(fileName));
        const fam = inboxFamily(fileName);
        if (fam) doneFamilies.add(fam);
      } else {
        /* 批次目录下的文件：它的**文件名**同样能提供族证据
           （例：台账引用 `_收件箱/2026-10-06-…国庆假期作业2-原卷p2(18-22).jpg`
             ⇒ 族 `2026-10-06-…国庆假期作业2` 已处理 ⇒ 顶层的
             `_横置备份-20261016-原卷p2(18-22).jpg` 同族，也算处理过）。 */
        const fam = inboxFamily(fileName);
        if (fam) doneFamilies.add(fam);
        const stem = inboxVariantStem(fileName);
        if (stem) doneStems.add(stem);
      }
    }
  }
  /* 收件箱顶层文件的"主体" → 主体集合（用于"同主体的另一个件已处理"） */
  const topStems = new Map();                    // stem → [顶层文件名]
  for (const name of inboxTopFiles(root)) {
    const st = inboxVariantStem(name);
    if (!topStems.has(st)) topStems.set(st, []);
    topStems.get(st).push(name);
  }
  /* ② 内容判据：**惰性**指纹索引。
   *    实测性能坑（2026-10-31）：台账引用 788 条、涉及 351 个不同文件、约 1GB。
   *    一上来就把这些文件全读一遍算 sha256 ⇒ 单次列收件箱要 1.8 秒（2026-10-30 那版只要 0.2 秒），
   *    等于把用户抱怨过的"慢"又请回来了。
   *    ⇒ 改成两段：
   *      · 先按**文件大小**把引用文件分桶（stat 一次，不读内容）；
   *      · 收件箱那张件算完自己的 sha256 后，只有**大小相同**的引用文件才可能是同一张
   *        （sha 相同 ⇒ 大小必然相同 ⇒ 大小不同的候选直接排除）；
   *      · 且这些候选的 sha256 **用到才算**，同一进程内算一次就缓存。
   *    实测：真库上列收件箱回到 0.2 秒量级。 */
  const bySize = new Map();              // size → [绝对路径]
  const addCand = (abs) => {
    if (!insideLib(root, abs)) return;    // 库外一律不读（见下方注释）
    let st; try { st = fs.statSync(abs); } catch { return; }
    if (!st.isFile()) return;
    if (!bySize.has(st.size)) bySize.set(st.size, []);
    const arr = bySize.get(st.size);
    if (!arr.includes(abs)) arr.push(abs);
  };
  for (const abs of refs) {
    /* ⚠ 库外路径一律不读（2026-10-31 加固）。
       台账里的 page/import 若写成 `../..\老库\…` 或绝对路径，`path.resolve` 会把它解析到
       **库根之外** ⇒ 内容判据会去读库外的文件（既可能被老库数据误判成"已处理"，
       也等于让一个只读工具碰了库外文件）。用 `insideLib()` 判（零 IO 纯字符串判据，
       与 `_路径护栏.mjs` 的 `isInsideRoot` 逐条同族：归一化 + 带尾分隔符前缀比较 + 小写）。
       库外引用 ⇒ 不参与内容判据（退回"多显示"方向，与整体退化策略一致）。 */
    addCand(abs);
  }
  /* ②b 卡片目录里的 **原卷截图.jpg** 也纳入候选源（2026-10-31 复核补上）。
   *    为什么必须加：有一批卡（例：错题卷图3~图7 → M0021~M0025），
   *    它的 `page` 指向**另一张整页**，而"这张照片本身"是被裁成卡片题图的（`原卷截图.jpg`）。
   *    那张裁图**不在台账的 page/import 引用集合里** ⇒ 只用台账做候选源会漏判这 5 张，
   *    用户仍会看到"已经建过卡的照片"挂在待办清单上。
   *    实测：加入卡片裁图候选源后，这 5 张从待处理清单消失（76 → 71）。
   *    代价：候选源从 351 涨到约 800 个文件；仍靠 size 分桶把实际读盘压到很小。 */
  for (const cd of inboxCardDirs(root)) {
    addCand(path.join(cd, '原卷截图.jpg'));
  }
  const shaCache = new Map();            // 绝对路径 → sha256（惰性填充）
  function seen(sha, size) {
    /* ★ 2026-11-19：0 卡页判据排在最前 —— 它由任务记录直接给出指纹，零 IO、零误判风险 */
    if (zeroSeen(sha)) return true;
    const cand = bySize.get(size);
    if (!cand) return false;             // 大小都对不上 ⇒ 不可能是同一张
    for (const abs of cand) {
      if (!shaCache.has(abs)) {
        let h; try { h = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex'); }
        catch { shaCache.set(abs, ''); continue; }
        shaCache.set(abs, h);
      }
      const h = shaCache.get(abs);
      if (h && h === sha) return true;
    }
    return false;
  }
  return { set, seen, doneBatches, doneStems, doneFamilies, transposed, note: '' };
}
/** 图片的像素尺寸（**只读文件头**，不解码整图 —— 性能关键：
 *  台账引用 351 个文件，若每个都 readFileSync 整图（约 1GB）要 1.5 秒；
 *  只读前 64KB 文件头就够拿尺寸 ⇒ 几毫秒）。读不出返回 null。 */
function inboxImgDims(abs) {
  let fd;
  try { fd = fs.openSync(abs, 'r'); } catch { return null; }
  try {
    const head = Buffer.alloc(65536);
    const n = fs.readSync(fd, head, 0, 65536, 0);
    const b = head.subarray(0, n);
    if (b[0] === 0xFF && b[1] === 0xD8) {
      let o = 2;
      while (o < n - 4) {
        if (b[o] !== 0xFF) { o++; continue; }
        const m = b[o + 1];
        if (m === 0xD8 || m === 0x01 || (m >= 0xD0 && m <= 0xD7)) { o += 2; continue; }
        if (m === 0xDA) break;
        const len = (b[o + 2] << 8) | b[o + 3];
        if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) {
          return { w: (b[o + 7] << 8) | b[o + 8], h: (b[o + 5] << 8) | b[o + 6] };
        }
        o += 2 + len;
      }
      return null;
    }
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) {
      return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
    }
    return null;
  } catch { return null; }
  finally { try { fs.closeSync(fd); } catch { } }
}
/** 转置候选的**内容证据**：必须拿到"这两个文件是同一张照片"的客观凭据。
 *  本仓台账里**没有**"转置副本"这类字段（`_原卷台账.json` 的条目字段只有
 *  page/box/import/by/note/pagePx/cropPx/lost/locFile/need/key/student/subject/cardDir/source），
 *  所以这里只认一条：两个文件的 **sha256 相等**（同一份字节的两次拷贝）。
 *  拿不到 ⇒ 返回 false，调用方据此把该件**留在待处理清单**（宁可多列，不可误藏）。
 *  ★ 阴性自证锚点（tests\neg-inbox-transposed-evidence.cjs）：把调用点那一行摘掉
 *    （= 旧行为：尺寸互为转置 + 体积同量级就判已处理）必须复现"无关照片被贴上已处理标签"。 */
function transposedContentEvidence(shaA, absB, shaOf) {
  const hb = shaOf(absB);
  return !!shaA && !!hb && shaA === hb;
}

/** 收件箱顶层（及批次目录下）那些"与已处理件互为转置"的图片 → 它们的库根相对路径集合。
 *  用途：横拍的照片在库里存了"转正前"与"转正后"两份，路径/指纹都认不出对应关系。
 *
 *  ⚠ 2026-10-31 修（C02 · P2，外部审查复核）：**尺寸/体积只能当候选筛选，不许单独下
 *    "已处理"结论**。缺陷原形（只比条件②③）：台账引用过 1200×1600 的 A，收件箱里放一张
 *    **内容无关**、恰好 1600×1200、体积比 1.000 的 B ⇒ B 从待处理清单消失；
 *    尺寸改成 1600×1201 或体积比 0.002 就不消失 —— 说明判据当时确实只看了尺寸与体积。
 *    性质是"贴错标签"而不是"文件被吞"（界面有「显示已归档的 N 张」可展开、文件没搬没删），
 *    但方向错了：本仓纪律是"宁可多列，不可误藏"。
 *  修法：①②③ 三条原样保留为**候选筛选**（零内容 IO，先把范围压到极少数），
 *    通过筛选后**必须再拿到内容证据（条件④）**才进归档集合；拿不到就留在待处理清单。
 *
 *  取舍（诚实记录，别当注释噪音删掉）：
 *    · 真正的"转正"是重新编码，字节必变 ⇒ sha256 必然不同 ⇒ 这类件**从此不再自动归档**，
 *      会留在待处理清单里。这是刻意的：误藏一张没做过的照片（用户以为丢件）比多列一张
 *      已经做过的照片（用户划过去即可）代价大得多。
 *    · 推论：同一份字节 ⇒ 尺寸必然相同 ⇒ 与"尺寸互为转置"在物理上互斥，**本判据的实际效果
 *      是"转置件一律留在待处理"**。保留这条链是为了：① 判据结构完整（将来台账若记录
 *      "转置副本"关系，直接接在条件④上即可）；② 阴性自证需要一个"能摘掉的门"——
 *      tests\neg-inbox-transposed-evidence.cjs 摘掉条件④必须复现误藏。
 *    · 性能：条件④的 sha256 **只对已经通过①②③筛选的极少数候选**算（不是扫全库）；
 *      原先"零 IO"的口径因此失效，但代价被候选筛选限制住了，收件箱列表仍是"只读文件头"。 */
function inboxTransposedSet(root, cards) {
  const out = new Set();
  const inbox = path.join(root, '_收件箱');
  /* 台账引用过的文件（条件①的"已处理"判定）—— 这就是候选源，不用扫全库 */
  const usedFiles = [];
  for (const c of Object.values(cards || {})) {
    for (const f of ['page', 'import']) {
      const v = c && c[f];
      if (typeof v !== 'string' || !v.trim()) continue;
      const abs = path.resolve(root, v);
      if (!insideLib(root, abs)) continue;
      let st; try { st = fs.statSync(abs); } catch { continue; }
      /* ⚠ 阈值取 1 字节而不是 1000：合成测试素材（PNG 几百字节）也要能被认出来，
         而"图片小于 1 字节"本身就不存在，不构成误判。 */
      if (!st.isFile() || st.size < 1) continue;
      usedFiles.push(abs);
    }
  }
  /* 条件④ 的指纹：同一进程内同一文件只算一次（候选很少，但别重复读同一份大图） */
  const shaCache = new Map();
  function shaOf(abs) {
    const key = String(abs).toLowerCase();
    if (shaCache.has(key)) return shaCache.get(key);
    let h = '';
    try { h = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex'); } catch { h = ''; }
    shaCache.set(key, h);
    return h;
  }
  /* 台账引用件按尺寸分桶（转置后的尺寸 → 候选） */
  const byDims = new Map();
  for (const abs of usedFiles) {
    const dm = inboxImgDims(abs);
    if (!dm || dm.w === dm.h) continue;
    let st; try { st = fs.statSync(abs); } catch { continue; }
    const k = dm.h + 'x' + dm.w;
    if (!byDims.has(k)) byDims.set(k, []);
    byDims.get(k).push({ abs, size: st.size });
  }
  /* 收件箱侧逐张找转置伙伴（条件②③是候选筛选，④才是结论） */
  (function walk(d) {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const abs = path.join(d, e.name);
      if (e.isDirectory()) { walk(abs); continue; }
      if (!e.isFile() || !/\.(jpe?g|png|webp|bmp|tiff?)$/i.test(e.name)) continue;
      const dm = inboxImgDims(abs);
      if (!dm || dm.w === dm.h) continue;
      const cand = byDims.get(dm.w + 'x' + dm.h);
      if (!cand) continue;
      let st; try { st = fs.statSync(abs); } catch { continue; }
      for (const c of cand) {
        const ratio = c.size / st.size;
        if (ratio < 0.5 || ratio > 2.0) continue;         // 条件③：同量级（候选筛选）
        /* ★ 阴性自证锚点（tests\neg-inbox-transposed-evidence.cjs）：把下面这行改成
           `if (false) continue;` = 回到"尺寸+体积即判已处理"的旧行为，用例第一个断言必须变红。 */
        if (!transposedContentEvidence(shaOf(abs), c.abs, shaOf)) continue;   // 条件④：内容证据（必须有）
        out.add(path.relative(root, abs).split(path.sep).join('/').toLowerCase());
        break;
      }
    }
  })(inbox);
  return out;
}
/** 收件箱里真实的**批次目录名**（顶层子目录，排除 `_`/`.` 开头与物理归档位）。
 *  批次级判据的锚点：只认盘上真实存在的目录名，不猜、不模糊匹配。 */
function inboxBatchNames(root) {
  const inbox = path.join(root, '_收件箱');
  const out = [];
  let ents; try { ents = fs.readdirSync(inbox); } catch { return out; }
  for (const name of ents) {
    if (name.startsWith('.') || INBOX_SKIP.has(name)) continue;
    try { if (fs.statSync(path.join(inbox, name)).isDirectory()) out.push(name); } catch { }
  }
  return out;
}
/** 收件箱**顶层**的图片文件名（不在批次目录里的那些）。 */
function inboxTopFiles(root) {
  const inbox = path.join(root, '_收件箱');
  const out = [];
  let ents; try { ents = fs.readdirSync(inbox); } catch { return out; }
  for (const name of ents) {
    if (name.startsWith('.')) continue;
    const abs = path.join(inbox, name);
    let st; try { st = fs.statSync(abs); } catch { continue; }
    if (st.isFile() && /\.(jpe?g|png|webp|bmp|tiff?)$/i.test(name)) out.push(name);
  }
  return out;
}
/** 顶层文件名的**主体**：去掉已知加工后缀（转正/增强/标准答案/原卷/备份…）。
 *  只去**已知**词，不做模糊匹配 —— 否则「数学作业」与「数学作业2」会被当成同一张。
 *  ⚠ 「横置备份/备份」是**前缀**型（`_横置备份-20261016-原卷p2(18-22)`），
 *    不能用后缀规则整段吃掉（会把整名吃空）⇒ 单独处理，见 inboxFamily()。 */
const VARIANT_SUFFIX = /[-_]?(?:已转正|转正|增强|标准答案|原卷)$/;
function inboxVariantStem(name) {
  const b = String(name).replace(/\.[^.]+$/, '');
  return b.replace(VARIANT_SUFFIX, '').toLowerCase();
}
/** 顶层文件的**族**：去掉扩展名、加工后缀、页码/页区间尾巴，剩下的公共部分。
 *  例（→ 同族）：
 *    `2026-10-15-某学生B-物理10月阶段练习-p1p2.jpg` ┐
 *    `2026-10-15-某学生B-物理10月阶段练习-答题纸1.jpg`┘ ⇒ `2026-10-15-某学生B-物理10月阶段练习`
 *    `2026-10-05-某学生A-数学-作业.jpg` / `…-作业-转正.jpg` ⇒ `2026-10-05-某学生A-数学-作业`
 *    `_横置备份-20261016-原卷p2(18-22).jpg` 与 `2026-10-06-…国庆假期作业2-原卷p2(18-22).jpg`
 *      —— 前者是转正那天留的备份（带自己的日期前缀），把该前缀也剥掉才算同族。
 *  长度不足 8 字符 ⇒ 返回空串（不参与分族，避免「数学作业」拖进「数学作业2」）。 */
function inboxFamily(name) {
  let s = String(name).replace(/\.[^.]+$/, '').toLowerCase();
  /* 剥掉「备份型前缀」：`_横置备份-20261016-原卷p2(18-22)` → `原卷p2(18-22)`
     （前缀里含它自己的日期，去掉后才能与本体同族）。 */
  s = s.replace(/^_横置备份[^/]*?-/, '').replace(/^_备份[^/]*?-/, '');
  /* 再去加工后缀与页码尾巴 */
  s = s.replace(VARIANT_SUFFIX, '');
  s = s.replace(/[-_]?(p\d+(?:\s*-\s*p?\d+)?|p\d+p\d+|第?\d+页|答题纸\d*|原卷p?\d*(?:p?\d+)?|原卷p\d+\(\d+-\d+\))$/i, '');
  s = s.replace(/[-_]+\d+$/, '');
  return s.length >= 8 ? s : '';
}
/** 批次目录名 → 该批次的**日期串**列表。
 *  为什么用日期：收件箱目录名与台账 source 的写法不同
 *   （目录 `2026-10-06-某学生A-数学-错题卷` vs source `2026-10-06 数学错题卷`），
 *   只有日期两边都原样有、且足够唯一。
 *  提取规则：目录名里出现的 `YYYY-MM-DD`；另外 `某学生B-物理-20261007` 这种
 *   把日期写成 `20261007` 的，**不**折算成 `2026-10-07`（避免造出 source 里没有的串）。 */
function inboxBatchDates(root) {
  const out = new Map();
  for (const b of inboxBatchNames(root)) {
    const ds = b.match(/\d{4}-\d{2}-\d{2}/g);
    out.set(b, ds ? ds : []);
  }
  return out;
}
/* 找出库里所有"卡片目录"（含 `错题记录.md` 的目录）的绝对路径。
 * 判据与卡片目录的既有定义一致（`错题记录.md` 存在即算一张卡），
 * 只取**两层深**（学生/学科/卡号），与 `_原卷台账.mjs` 的 loadCards 口径同族。
 * 排除 `_` / `.` 开头的目录（`_收件箱`、`_probe`、`_备份-*` 等都不是卡）。 */
function inboxCardDirs(root) {
  const out = [];
  const walk = (dir, depth) => {
    if (depth > 2) return;
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (!e.isDirectory()) continue;
      if (e.name.startsWith('_') || e.name.startsWith('.')) continue;
      const abs = path.join(dir, e.name);
      let kids; try { kids = fs.readdirSync(abs); } catch { continue; }
      if (kids.some(k => k.endsWith('错题记录.md'))) out.push(abs);
      else walk(abs, depth + 1);
    }
  };
  walk(root, 0);
  return out;
}
/* 台账里的路径是库根相对的 posix 形态，但老数据里也可能出现反斜杠 / ./ 前缀 / 大小写差异。
   收件箱侧同样用这个口径归一，两边必须走**同一个函数**，否则"明明登记过却还显示"这种假阴性查不出来。 */
function inboxRelKey(rel) {
  return String(rel).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').toLowerCase();
}

function cmdInbox() {
  const root = libraryRoot();
  const inbox = path.join(root, '_收件箱');
  /* ★ 2026-10-27：缺了就建。起因——发布包里只有 数据\先看这里.txt，**没有 _收件箱**，
     而录题页告诉用户"把照片放进 _收件箱\<批次>\"，用户照着去找发现根本没有这个文件夹。
     这个目录本来就归本工具管（只有它读它），由它负责建最合适。
     只建一层空目录，不写任何数据文件，因此不违反"工具不写用户库"那条（没有任何真源被改动）。 */
  /* ★ 2026-10-29（R2 审计 D-04）：建目录失败不许被讲成"空收件箱"。
     改前 `ensured=false` **一个值同时表示**"本来就有、不用建"与"建失败了"，
     于是权限/只读故障（库目录只读挂载、ACL 拒绝、盘符不可用）被讲成"你还没丢照片"，
     用户会一直往一个根本没建出来的目录里丢东西。现在三态，且建失败**响亮退 2**：
       'none'  本来就有，不用建
       'made'  这次刚建好
       'fail'  建不出来 ⇒ 报 JSON/人读错误 + 退出码 2（参数/环境错误档，与"校验拒收=1"分开） */
  let ensured = 'none';
  if (!isDir(inbox)) {
    try { fs.mkdirSync(inbox, { recursive: true }); ensured = 'made'; }
    catch (e) {
      ensured = 'fail';
      const msg = '收件箱目录建不出来：' + inbox + '（' + e.message + '）';
      if (JSON_OUT) process.stdout.write(JSON.stringify({ ok: false, root, inboxRel: '_收件箱', batches: [], total: 0, created: ensured, error: msg }) + '\n');
      process.stderr.write('✖ ' + msg + '\n' +
        '  常见原因：库目录只读 / 当前账户对该目录无写权限 / 盘符不可用。\n' +
        '  这不是"收件箱空着"——请先把 _收件箱 目录建出来（或修权限）再重试。\n');
      return 2;
    }
  }
  const arch = inboxArchivedSet(root);
  const batches = [];
  const archived = [];
  let nUnreadable = 0;                  // 读不动而跳过的文件数（跨批次累计）
  let nOutside = 0;                     // 越出库根而跳过的文件数（跨批次累计）
  if (isDir(inbox)) {
    for (const name of fs.readdirSync(inbox).sort()) {
      if (name.startsWith('.') || INBOX_SKIP.has(name)) continue;
      const dir = path.join(inbox, name);
      const isB = isDir(dir);
      /* 支持两种投递：_收件箱\<批次>\*.jpg 或 _收件箱\*.jpg（不建批次也能用） */
      const scanDir = isB ? dir : inbox;
      if (!isB && !IMG_RE.test(name)) continue;
      const files = [];
      const archHere = [];
      /* 判据③（批次级，零 IO）：该批次已建过卡 ⇒ 整批都是"处理过的"，一张一张判是多余的。
         用户原话（2026-10-31）：「只要处理过，那当然不应该放在收件箱里了呀」——
         整份作业是**一次处理**的（同一次扫描、同一次挑错）。 */
      const batchDone = isB && arch.doneBatches && arch.doneBatches.has(name);
      const pushFile = (abs) => {
        let st; try { st = fs.statSync(abs); } catch { return; }
        if (!st.isFile() || !IMG_RE.test(path.basename(abs))) return;
        /* ⚠ 库外文件一律不读（2026-10-31 复核补上，与台账侧同一个判据）。
           若 `_收件箱\<批次>` 是指向库外的 junction / 符号链接，
           下面的文件会被当成本库的照片读进来算指纹 —— 违反"只碰用户库"的边界。 */
        if (!insideLib(root, abs)) { nOutside++; return; }
        const rel = path.relative(root, abs).split(path.sep).join('/');
        const base = { name: path.basename(abs), rel, bytes: st.size };
        /* 判据③：该批次已建过卡 ⇒ 整批归档（零 IO，连 stat 都不用）。
           放在路径判据**之前**：批次级是更粗但更准的粒度，先判它最省事。 */
        if (batchDone) { archHere.push(base); return; }
        /* 判据①：路径命中（零 IO）⇒ 已处理 ⇒ 只报名字/大小，**不算哈希**。
           这一条就是"显示还慢"的正面修法：慢的那部分 IO 只花在真正待办的照片上。 */
        if (arch.set.has(inboxRelKey(rel))) { archHere.push(base); return; }
        /* 判据①c（顶层同族，零 IO）：同一"族"里已有件被台账引用 ⇒ 这张也处理过。
           例：`…物理10月阶段练习-p1p2.jpg` 与 `…物理10月阶段练习-答题纸2.jpg`（台账引用的是后者）
           —— 同一份作业的不同页，路径与指纹都认不出，只有"族"认得出。 */
        if (!isB && arch.doneStems) {
          const st = inboxVariantStem(base.name);
          const fam = inboxFamily(base.name);
          if (arch.doneStems.has(st) || (fam && arch.doneFamilies && arch.doneFamilies.has(fam))) {
            archHere.push(base); return;
          }
        }
        /* 判据①d（转置）：与某个已处理件**互为转置**且**内容证据成立**（sha256 相等）。
           ⚠ 不是"零 IO"了：sha256 只在通过尺寸/体积候选筛选的少数件上算（见 inboxTransposedSet）。
           只满足尺寸/体积的件**刻意不进这里** —— 宁可留在待处理清单，不可误藏。 */
        if (arch.transposed && arch.transposed.has(inboxRelKey(rel))) { archHere.push(base); return; }
        /* 待处理件本来就要算 sha256（前端要显示指纹、勾选时按指纹找回同内容那张），
           所以这里**顺手**用它比一次内容指纹 —— 判据②零额外 IO。
           ⚠ 2026-10-31：路径对不上但内容同一张的件（台账记的是重命名后的原卷路径）
              以前就是这么漏判的。 */
        let h;
        try { h = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex'); }
        catch (e) {
          /* ⚠ 单个文件读不动（权限/占用/损坏）**不许拖垮整个列表**（2026-10-31 复核补上）。
             旧实现这里没有 try ⇒ 一张坏照片就让整个收件箱读不出来（EPERM 直接退出 2），
             用户连别的照片都看不到。改成：跳过这一张、记个数、继续。 */
          nUnreadable++;
          return;
        }
        if (arch.seen && arch.seen(h, st.size)) { archHere.push(base); return; }
        files.push({ ...base, sha256: h });
      };
      if (isB) {
        for (const f of fs.readdirSync(dir).sort()) {
          if (f.startsWith('.')) continue;
          const a = path.join(dir, f);
          if (isDir(a)) continue;
          pushFile(a);
        }
      } else {
        pushFile(dir);
      }
      if (files.length) {
        const bucketName = isB ? name : '（未分批）';
        let bucket = batches.find((b) => b.name === bucketName);
        if (!bucket) { bucket = { name: bucketName, files: [] }; batches.push(bucket); }
        bucket.files.push(...files);
      }
      archived.push(...archHere);
    }
  }
  const total = batches.reduce((n, b) => n + b.files.length, 0);
  const archivedCount = archived.length;
  /* 跳过项要说出口：读不动 / 越出库根的文件**没有**出现在任何清单里，
     用户看不到就以为照片丢了。宁可显式报出来，也不静默少列。 */
  const skipNote = (nUnreadable ? nUnreadable + ' 张读不动（权限或文件占用）' : '') +
    (nOutside ? (nUnreadable ? '；' : '') + nOutside + ' 张越出库根（已跳过，不读）' : '');

  if (JSON_OUT) {
    process.stdout.write(JSON.stringify({
      ok: true, root, inboxRel: '_收件箱', batches, total,
      archivedCount, archived, archivedNote: arch.note, created: ensured,
      skipped: { unreadable: nUnreadable, outside: nOutside },
      skipNote,
    }) + '\n');
    return 0;
  }
  console.log('收件箱：' + inbox + (ensured === 'made' ? '（刚为你建好）' : ''));
  if (arch.note) console.log('  ⚠ ' + arch.note);
  if (skipNote) console.log('  ⚠ 已跳过：' + skipNote);
  if (!total && !archivedCount) {
    console.log('（空）把错题照片按批次放进 _收件箱\\<批次名>\\，再回到程序里选它。');
    return 0;
  }
  if (!total) {
    console.log('收件箱里的 ' + archivedCount + ' 张照片都已处理完（已归档，不再列出；文件一张没动）。');
    return 0;
  }
  console.log('共 ' + batches.length + ' 批 / ' + total + ' 张待处理' +
    (archivedCount ? '（另有 ' + archivedCount + ' 张已处理，已归档不再显示）' : '') + '：');
  for (const b of batches) {
    console.log('  ▸ ' + b.name + '（' + b.files.length + ' 张）');
    for (const f of b.files) console.log('      ' + f.name + '  ' + (f.bytes / 1024).toFixed(0) + ' KB  ' + f.sha256.slice(0, 12));
  }
  /* CLI 自查用：--all 才把已归档的名字也打出来（页面通道没有这个 flag，壳的白名单不含它） */
  if (archivedCount && has('--all')) {
    console.log('\n  已归档（已处理，不再列出；仍在 _收件箱 里）：' + archivedCount + ' 张');
    for (const f of archived) console.log('      ' + f.rel);
  }
  return 0;
}

/* ══════════════ 按内容指纹找图（2026-10-27 加，界面「📂 定位这张图」的兜底）══════════════
 * 起因（第二次"任务单交不出去"）：任务单只写**文件名**，而收件箱里的照片会被导入流程按页码
 *   改名（微信图片_20261025170128_242_134.jpg → p042.jpg，**sha256 不变**）。用户拿着早先生成
 *   的单子照名字翻文件夹 ⇒ 找不到文件 ⇒ 附件发不出去 ⇒ 对端 AI 按止损指令回「我没有看到图片」。
 * 唯一不随改名失效的标识就是 sha256，而它本来就在任务单里（溯源锚）。这个动作把它变成"能定位"：
 *   只读，不改名、不移动、不删除、不写任何文件（与「收件箱」同一条铁律）。 */
function cmdLocate() {
  const raw = String(valOf('sha', '')).trim().toLowerCase();
  if (!/^[0-9a-f]{12,64}$/.test(raw)) {
    console.error('用法：找图 --sha <内容指纹（64 位，或前 12 位起）>');
    console.error('  值从任务单「sourceImageSha256」那行抄，或从录题页每张图后面的指纹前缀抄。');
    return 2;
  }
  const root = libraryRoot();
  const inbox = path.join(root, '_收件箱');
  if (!isDir(inbox)) { console.error('收件箱不存在：' + inbox); return 2; }
  const matches = [];
  const walk = (dir, depth) => {
    for (const name of fs.readdirSync(dir)) {
      if (name.startsWith('.')) continue;
      const abs = path.join(dir, name);
      let st; try { st = fs.statSync(abs); } catch { continue; }
      if (st.isDirectory()) {
        if (INBOX_SKIP.has(name) || depth >= 3) continue;
        walk(abs, depth + 1);
        continue;
      }
      if (!st.isFile() || !IMG_RE.test(name)) continue;
      let sha = '';
      try { sha = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex'); } catch { continue; }
      if (sha.startsWith(raw)) {
        matches.push({
          name, bytes: st.size, sha256: sha,
          rel: path.relative(root, abs).split(path.sep).join('/'),
          /* ★ 2026-11-01 加：任务单「分支 A」让本机代理自己取图，代理要的是能直接读的
             绝对路径（rel 只有库根知道的程序才解析得了）。只读动作，不泄露到任务单文本里。 */
          abs,
        });
      }
    }
  };
  walk(inbox, 0);
  if (JSON_OUT) {
    process.stdout.write(JSON.stringify({ ok: true, want: raw, total: matches.length, matches }) + '\n');
    return matches.length ? 0 : 1;
  }
  if (!matches.length) { console.log('收件箱里没有内容指纹以 ' + raw + ' 开头的图片（可能被移出库了）。'); return 1; }
  for (const m of matches) console.log(m.abs + '　（' + m.rel + '）　' + (m.bytes / 1024).toFixed(0) + ' KB　' + m.sha256.slice(0, 12));
  return 0;
}

/* ══════════════ 命令实现 ══════════════ */

/* ★ 批次 2（2026-11-03）：`清单` 追加**经验包段落**（人读 + `--json.packs`）。
   经验包是"方法与案例"的可插拔资产，与配方并列；用户要能一眼看出装了哪些、哪版、启用没有。
   纪律：**经验包段落失败不影响配方清单**（它是报告不是门禁）——读不出来就打印原因 + `packsError`，
   配方那一段照常输出。 */
async function packsListing() {
  try {
    const P = await packsEngine();
    const root = P.packsRoot(packsExplicit());
    return { root, packs: P.listPacks(packsExplicit()), error: '' };
  } catch (e) {
    return { root: '', packs: null, error: String((e && e.message) || e).replace(/\n[\s\S]*$/, '') };
  }
}

async function cmdList() {
  const root = recipesRoot();
  const list = listRecipeDirs();
  const pk = await packsListing();
  if (JSON_OUT) {
    process.stdout.write(JSON.stringify({
      root,
      recipes: list.map(({ id }) => {
        const { meta } = loadMeta(id);
        return { id, version: meta.version, title: meta.title, kind: meta.kind, layers: meta.layers };
      }),
      packs: pk.packs,
      packsRoot: pk.root || null,
      packsError: pk.error || null,
    }) + '\n');
    return 0;
  }
  console.log('配方根：' + root);
  console.log('共 ' + list.length + ' 个配方：\n');
  for (const { id } of list) {
    const { meta, dir } = loadMeta(id);
    const ex = isDir(path.join(dir, 'examples')) ? fs.readdirSync(path.join(dir, 'examples')).filter((n) => isDir(path.join(dir, 'examples', n))).length : 0;
    console.log('  ' + id + '  v' + meta.version);
    console.log('     ' + (meta.title || ''));
    console.log('     层：' + (meta.layers || []).join(' + '));
    console.log('     样本：' + ex + ' 个　反例：' + (isFile(path.join(dir, 'anti-patterns.md')) ? '有' : '**缺**'));
    console.log('');
  }
  if (pk.error) {
    console.log('经验包：读不出来 —— ' + pk.error);
    console.log('  （配方清单不受影响；`组装 --card` 在经验包可用之前也会拒。）');
    return 0;
  }
  console.log('经验包根：' + pk.root);
  if (!pk.packs.length) {
    console.log('（没有安装任何经验包）把包目录整个复制到上面这个根下即可；停用 = 在包目录里放一个 `.停用` 文件。');
    return 0;
  }
  console.log('共 ' + pk.packs.length + ' 个经验包（选它：组装 --card <包id>/<卡id>@<版本>）：\n');
  for (const p of pk.packs) {
    const v = p.verdict || {};
    console.log('  ' + p.id + '  v' + p.version + (p.title ? '　' + p.title : ''));
    console.log('     状态：' + (p.enabled ? '启用' : '**已停用**（包目录里有 .停用）') +
      '　校验：' + (v.ok ? '✔ 通过' : '✖ ' + ((v.errors || []).length) + ' 处问题'));
    if (!v.ok) for (const e of (v.errors || []).slice(0, 5)) console.log('       - ' + (e && e.why ? e.why : String(e)));
    console.log('');
  }
  return 0;
}

async function cmdCompose() {
  const id = valOf('recipe', '') || 'ingest-auto';
  const ingestMode = valOf('ingest-mode', 'quick');
  if (!['quick', 'immediate'].includes(ingestMode) || opt['ingest-mode'] === true) {
    console.error('--ingest-mode 只接受 quick 或 immediate'); return 2;
  }
  if (!id) { console.error('用法：组装 [--recipe <id>] --subject <学科> [--image <路径>] [--out <文件>] [--card <包id>/<卡id>@<版本>]… [--card-conflict deny|first|all] [--packs <经验包根>]（缺 --recipe 时默认 ingest-auto：用户只放照片，AI 看图自判形态与口径）'); return 2; }
  const img = valOf('image', '');
  const out = valOf('out', '');

  /* ★ 批次 2：先把选卡与冲突处置完，再拼任务单 —— 选卡失败不该产出半份产物。 */
  const pick = await selectCards();
  if (!pick.ok) {
    console.error('✖ ' + pick.msg);
    if (pick.conflicts) {
      console.error('  处置：--card-conflict=first（保留先给的，让位的卡**整卡**不进提示词并打印一行）');
      console.error('        或 --card-conflict=all（全部按 --card 顺序拼入）');
    }
    return pick.code;
  }
  for (const y of pick.yielded) {
    console.error('⚠ 选卡冲突（--card-conflict=first）：步骤「' + y.steps.join('」「') + '」已由 ' +
      y.by.map(cardName).join('、') + ' 覆盖 ⇒ 让位（整卡不进提示词）：' + cardName(y.card));
  }
  const cards = pick.cards;

  let imgAbs = '', imgSha = '';
  if (img) {
    /* ⚠ 2026-10-27 修（用户实测「生成不了任务单」，界面显示"已生成（0 字符 / 1 行）"）：
       原写法 `path.resolve(img)` 是**相对进程 cwd** 解析的。而界面传进来的是**库内相对路径**
       （`_收件箱/xxx.jpg`），壳 spawn node 时 cwd 是程序目录 ⇒ 解析成 `app\_收件箱\xxx.jpg`
       ⇒ 文件不存在 ⇒ 本函数返回 2 ⇒ 界面拿到空 stdout，还当成生成成功。
       正确语义：相对路径一律按**库根**解析（库根就是由 --data / CTB_DATA 定下来的那个）。
       绝对路径仍然按原样（允许诊断时直接指定盘上任何位置）。
       ⚠ 2026-11-04（H4 整改·独立跑实测）：原先 libraryRoot() **无条件**调 —— 绝对路径也调。
         它在开发区四级回退找不到库时**硬失败**（_库根.mjs 的"拒绝把源码树当库根"），
         于是"传一张盘上绝对路径的图"这个完全合法的用法，只在没设 CTB_DATA 的进程里就 exit 2
         （测试独立跑就是这么红的）。修法：库根只在**真的要解析相对路径**时才解析。 */
    const root0 = path.isAbsolute(img) ? '' : libraryRoot();
    imgAbs = path.isAbsolute(img)
      ? path.normalize(img)
      : path.resolve(root0, img.replace(/[\\/]+/g, path.sep));
    if (!isFile(imgAbs)) {
      console.error('原图不存在：' + imgAbs);
      console.error('  说明：相对路径按库根解析（库根=' + (root0 || '（绝对路径，不涉库根）') + '）；若文件确实在别处，请传绝对路径。');
      return 2;
    }
    imgSha = crypto.createHash('sha256').update(fs.readFileSync(imgAbs)).digest('hex');
  }

  const c = compose(id, { subject: valOf('subject', ''), textbook: valOf('textbook', '') });
  for (const w of c.warnings) console.error('⚠ ' + w);

  /* ══════════ 任务单结构（2026-10-27 重写）══════════
   * 起因（用户拿第一版去问 WorkBuddy，对方直接拒绝做）：
   *   ① **sha256 在「给 AI 的段落」之外** —— 用户被告知只复制「三、任务指令」，
   *      而溯源锚写在「一、本次任务」表里 ⇒ AI 拿不到这个值，只能编或拒（对方拒了，拒得对）；
   *   ② 交付要求里让 AI 跑 `node src\tools\_配方.mjs 校验` —— 对方在**另一个程序**里，
   *      没有这个仓库、也没有这个命令，看到只会追问"你的仓库在哪"，整场跑偏；
   *   ③ 「连同规定的原图」只是引用块里半句话，用户漏发附件，整单空转。
   *
   * 现在的结构原则：**「给 AI 的」与「给本机看的」彻底分开，且 AI 那段自带全部所需信息**。
   *   一、你要做的两件事   ── 给人：先发图，再粘下面那段
   *   二、任务指令         ── 给 AI：本次任务表（含 sha256）+ 止损指令 + 配方正文
   *   三、回来之后         ── 给人：本机怎么校验、怎么入库
   *   四、本机留痕         ── 只供排查，明确标注"不用发给 AI"
   *
   * 另外两条硬规矩（2026-11-01 随「双分支取图」修订）：
   *   · **数据目录（库根/收件箱）的任何路径都不进任务单**（目录结构会带出孩子化名/年级/学科）；
   *     程序自身安装路径不含个人信息，允许出现在分支 A 的找图命令里；
   *   · 除分支 A 那条**只读找图命令**外，不许要求对端执行任何命令（校验/入库永远只在本机做）。 */
  const subject = valOf('subject', '');
  const fileName = imgSha ? path.basename(imgAbs) : '';

  /* ★ 2026-11-01 改（第三次"任务单交不出去"事故）：10:20 生成时未选照片 + 10:25 文字发出去了、
     照片附件始终没进对端会话 ⇒ 对端按止损停手，整单空转。旧版把"原图怎么到 AI 手里"全押在
     用户手动发附件上；而现在的接收方常常是**本机代理**（ZCode / Claude Code，有 shell 与文件
     权限），它完全可以自己取图。所以任务单改为**双分支**：
       分支 A（本机代理）：跑下面这条只读的「找图」命令，按内容指纹定位原图并读取、自校验指纹；
       分支 B（网页版 AI）：才需要用户把原图作为附件发一次。
     命令只含程序自身安装路径（process.execPath + 本工具绝对路径），库根由找图动作按标准布局
     自动解析 —— 数据目录的路径一个字符都不出现在任务单里（隐私红线不破）。 */
  const nodeExe = process.execPath;
  const scriptAbs = toolPath('_配方.mjs');
  const fetchCmd = imgSha
    ? '"' + nodeExe + '" "' + scriptAbs + '" 找图 --sha ' + imgSha.slice(0, 12) + ' --json'
    : '';
  /* ★ 2026-11-15（对外开放 v2 / A-3）：学生化名随单交付（页面生成前已选）。 */
  const student = valOf('student', '') || '';

  const head = [];
  head.push('# 录题任务单');
  head.push('');
  head.push('> 由拾光小册程序生成 · 配方 `' + id + '` v' + c.meta.version + ' · 指纹 `' + c.hash + '`');
  head.push('');
  head.push('## 一、你要做的事（一般只剩一步）');
  head.push('');
  head.push('1. **把下面「二、任务指令」整段复制**，发给你的 AI。');
  head.push('   - 你的 AI 是**本机代理**（能运行命令、能读文件的，如 ZCode / Claude Code）→ **不用发照片**：');
  head.push('     它会按任务指令「第 0 步 · 分支 A」自己取图并校验指纹，整单只有文字。');
  head.push('     ⚠ **前提是它得能"读图"**：任务单第 0 步第 4 条会让它先做一次**视觉自检**（复述图上标题）。');
  head.push('     自检不过就换一个能读图的 AI 重跑，别在同一个会话里反复试。');
  head.push('   - 你的 AI 是**网页版**（碰不到本机文件）→ 才需要把照片作为附件发出去，接着看第 2 步。');
  if (fileName) {
    /* ★ 2026-10-27 改（第二次交不出去事故）：原先这句是「点打开收件箱文件夹就能找到它」，
       等于把"发哪张图"锚在**文件名**上。而收件箱里的照片会被导入流程按页码改名
       （微信图片_20261025170128_242_134.jpg → p042.jpg，sha256 不变），
       用户拿着一张早先生成的单子去翻文件夹，**照着名字找不到文件** ⇒ 附件发不出去
       ⇒ 对端 AI 按止损指令回「我没有看到图片」（它拒得对）。
       2026-11-01 再改（第三次事故）：附件流程整体降级为「网页版 AI 才走」的分支 B；
       本机代理走任务指令里的分支 A 自取，不再劳用户发附件。 */
    head.push('2. （仅网页版 AI）点程序「📥 录题」页的 **「📂 定位这张图」**，资源管理器会**直接选中这一张**，');
    head.push('   把它作为附件发出去。这张图的内容指纹前 12 位：`' + imgSha.slice(0, 12) + '`（发图前后对一下，就知道发的是不是它）。');
    head.push('   **要发原图**，不要发微信/相册里的缩略图（缩略图分辨率不够，AI 看不清笔下笔划）。');
    head.push('   任务单里**故意不写它在哪个文件夹**：目录名带着孩子化名和学科，不该进任何 AI 会话。');
    head.push('3. ⚠ **这张单子别囤着用**：照片导入后会按页码改名，旧单子里的文件名会失效。');
    head.push('   手上这张如果不是刚生成的，回程序重新勾一次那张图、重新生成一份。');
  } else {
    head.push('2. ⚠ 本次生成时没选照片：没有 `sourceImageSha256`，AI 无法判题、回传会被程序拒收，请不要往下发。');
  }
  head.push('');
  head.push('> ⚠ 网页版 AI 只发文字不发照片，它看不到题目只能拒绝——**它拒绝是对的**：');
  head.push('> 没有原图就编 `pageSummary`、编 sha256，等于给不可查证的数据盖章。');
  head.push('> 本机代理则整单只有文字，它会自己取图；若它回报「没有拿到与指纹一致的原图」，');
  head.push('> 说明照片被移走或改坏了，回程序点「⟳ 刷新」重新读收件箱，再重新生成任务单。');
  head.push('');
  head.push('## 二、任务指令（整段复制给你的 AI，含下面这张表）');
  head.push('');
  head.push('### 本次任务');
  head.push('');
  head.push('| 项 | 值 |');
  head.push('|---|---|');
  head.push('| 学科 | ' + (subject || '（未指定）') + ' |');
  if (imgSha) {
    head.push('| 原图文件名 | `' + fileName + '` |');
    head.push('| **sourceImageSha256** | `' + imgSha + '` |');
    head.push('');
    head.push('> 上面这个 `sourceImageSha256` 是**本次这张原图的内容指纹**。你产出的**每一条**记录都必须');
    head.push('> 原样回填它（一个字符都不许改）。这是"这条记录来自哪张图"的唯一凭据。');
  } else {
    head.push('| **sourceImageSha256** | ⚠ 缺（本次未选照片）—— 没有它，回传会被程序拒收 |');
  }
  head.push('');
  head.push('### 第 0 步：先拿到那张原图（拿不到就停 —— 先看这条，再看下面的规则）');
  head.push('');
  head.push('本次要录的原图是一张照片。你处在哪种运行环境，就走哪个分支：');
  head.push('');
  if (imgSha) {
    head.push('**分支 A —— 你在本机、能运行命令/能读文件**（编码代理类 AI 走这里）：');
    head.push('');
    head.push('1. 运行下面这条命令（**只读**：不改名、不移动、不删除、不写任何文件）：');
    head.push('');
    head.push('   ```');
    head.push('   ' + fetchCmd);
    head.push('   ```');
    head.push('');
    head.push('2. 命令按**内容指纹**在收件箱里定位那张照片（照片可能被改过名——名字不可信、指纹可信）。');
    head.push('   返回 JSON 里 `matches[0].abs` 是照片的绝对路径，**直接读取那个文件**，当作本次要录的原图。');
    head.push('3. 读到后**自算该文件的 SHA256**，确认以前 12 位 `' + imgSha.slice(0, 12) + '` 开头。');
    head.push('4. **视觉自检（先做这一步，再谈录题）**：确认你**真的看见了画面**——用一句话复述图上的');
    head.push('   印刷体标题，或第一道题的开头。复述不出来就是**看不见画面**，按下面第 5 条回报并停手。');
    head.push('   看不见时**不许**去转码、复制、缩放、生成"测试图"，**不许写任何文件（含临时目录）**：');
    head.push('   那既解决不了"看不见"，又白白把别人的照片多复制出去一份。');
    head.push('5. 出现下面**任意一种**，都不许往下录题；回一句话说明是哪一种，然后停下：');
    head.push('   - 命令返回 0 张或多张 → 「没有拿到与指纹一致的原图：命令返回 N 张」；');
    head.push('   - 文件读不到 → 「没有拿到与指纹一致的原图：文件读不到」；');
    head.push('   - 指纹对不上 → 「没有拿到与指纹一致的原图：指纹对不上」；');
    head.push('   - **图取到了、指纹也一致，但你看不见画面**（图像没进上下文，或你的模型不支持图像输入）');
    head.push('     → 「原图已取到、指纹一致，但本会话看不到图像画面」，并补一句「请换一个能读图的 AI 重跑」。');
    head.push('     这一种**不要**反复重试、换格式、换分辨率——问题不在图，换图救不回来。');
    head.push('');
    head.push('**分支 B —— 你是网页版、碰不到本机文件**：');
    head.push('请用户把原图作为附件发进本次对话。**如果你没有在本次对话里收到那张图片，');
    head.push('就直接回答「我没有看到图片」，然后停下。** 不要根据文件名猜内容，不要用别的图顶替，不要编 `pageSummary`。');
  } else {
    head.push('⚠ 本次任务单生成时**没有选照片**，也没有取图命令可用。');
    head.push('');
    head.push('**你只能收到附件**：请用户把原图作为附件发进本次对话。**如果你没有在本次对话里收到那张图片，');
    head.push('就直接回答「我没有看到图片」，然后停下。** 不要根据文件名猜内容，不要用别的图顶替，不要编 `pageSummary`。');
  }
  head.push('');
  head.push('两个分支都拿不到与指纹一致的原图，就一律停手——没有原图就录题，等于给不可查证的数据盖章。');
  head.push('');
  head.push('除分支 A 里那一条只读的找图命令外，你**不需要运行任何其他命令**、不需要访问任何其他本地路径、');
  head.push('不需要保存文件（**包括把原图复制 / 转码 / 压缩到临时目录**——那是别人家的照片）。');
  head.push('');
  head.push('---');
  head.push('');
  head.push(c.text);
  /* ★ 批次 2（契约 §3.2）：经验包选卡的正文插在「二、任务指令」段内、配方正文**之后**，
     标题固定为 `### 本次追加的方法（经验包）`，每卡 `#### <包id>/<卡id>@<版本>` + 正文 +
     来源与 sha256 前 12 位一行。
     ⚠ **无 `--card` 时这里一行的字节都不加**（兼容红线：任务单逐字节不变）。
     来源里**不写包目录的绝对路径**：默认根在 `%LOCALAPPDATA%\<应用名>\…`，绝对路径会带上
     本机用户名；溯源靠 `包id/卡id@版本` + 正文 sha256 就够。 */
  if (cards.length) {
    head.push('');
    head.push('### 本次追加的方法（经验包）');
    for (const card of cards) {
      head.push('');
      head.push('#### ' + cardName(card));
      head.push('');
      head.push(card.body.trim());
      head.push('');
      head.push('来源：经验包 `' + card.packId + '` v' + card.version +
        (card.title ? '（' + card.title + '）' : '') +
        '　正文 sha256 前 12 位 `' + card.sha256.slice(0, 12) + '`' +
        (card.steps.length ? '　覆盖步骤：' + card.steps.join('、') : ''));
    }
  }
  head.push('');
  head.push('---');
  head.push('');
  head.push('## 三、回来之后（这一步在本机做，**不用发给 AI**）');
  head.push('');
  /* ★ 2026-11-12（批次 3 / UX-02）：这两行原先让用户"按 `docs\作答契约.md` 建卡入库"——
     但**发行包里没有 `docs\`**（`build-release.ps1` 的 stage 只拷 `app\` + `tools\*.mjs` + `recipes\`），
     所以那是把用户指到一个不存在的文件；而且界面第 4 步**早就有一个「📥 建卡入库」按钮**。
     改成本页可达的按钮指引。判据见 `tests\neg-recipe-contract.cjs`（任务单里不许出现 `docs\` 路径）。 */
  head.push('1. 把 AI 回的 JSON **原样**粘回程序「📥 录题」页第 3 步的输入框');
  head.push('2. 点「校验」→ 程序按契约逐条检查（结构、枚举、必填、溯源锚）');
  head.push('3. 按提示补全并**人工确认**，再点 **「📥 建卡入库」**（第 4 步的按钮）—— 程序不自动入库，要过三道门禁');
  head.push('');
  head.push('## 四、本机留痕（仅供排查，**不用发给 AI**）');
  head.push('');
  head.push('| 项 | 值 |');
  head.push('|---|---|');
  head.push('| 配方 | `' + id + '` v' + c.meta.version + ' |');
  head.push('| 配方指纹 | `' + c.hash + '`（提示词任何一字改动都会变） |');
  head.push('| 装载层 | ' + c.layerFiles.join(' → ') + ' → `' + id + '/prompt.md` → `' + id + '/anti-patterns.md` |');
  head.push('| 原图 | ' + (fileName ? '`' + fileName + '`（本机完整路径不写入任务单，避免目录结构进 AI 会话）' : '（未指定）'));
  head.push('');
  head.push('');
  head.push(c.text);
  head.push('');

  /* ★ 2026-11-02（批次 1）：--task ⇒ 留一条本地任务记录，并把任务号写进任务单 + 要求信封回传。
   * ★ 2026-11-15（对外开放 v2 / A-1+A-3，用户裁定"网页版 AI 不考虑"）：--task 路径升级为
   *   **v3 单读者作业书**——读者只剩一种：跑在用户自己机器上、能读文件/跑命令/看图的本机 AGENT。
   *   为网页版设计的仪式在 --task 路径全部退场：
   *     · 「三、回来之后」（粘回页面点按钮的人读段）整段替换为一句"已由 AGENT 指引接管"；
   *     · 新增「六、AGENT 全流程作业指引」（八步完整命令，绝对路径实算，复制即可跑）；
   *     · 新增「七、出网红线」（搜题只发脱敏题干、照片不出机——这是真实的出网闸口）；
   *     · 任务表带原图绝对路径 + 学生（--student）。
   *   ⚠ 无 --task 的纯配方预览**逐字节不变**（旧四段制原样保留）——兼容红线由
   *   `tests\neg-card-select.cjs` 的基线对拍与本文第九节的断言钉住。 */
  const wantTask = argv.includes('--task');
  let taskId = null;
  if (wantTask) {
    /* 把「三、回来之后」的人读段（到「四、本机留痕」之前）替换为接管声明 */
    const iBack = head.indexOf('## 三、回来之后（这一步在本机做，**不用发给 AI**）');
    const iTrace = head.indexOf('## 四、本机留痕（仅供排查，**不用发给 AI**）');
    if (iBack >= 0 && iTrace > iBack) {
      head.splice(iBack, iTrace - iBack,
        '## 三、人工兜底（本单已按 AGENT 全流程作业指引执行；页面「校验 / 确认 / 建卡入库」按钮保留）',
        '',
        '> 作为人工兜底通道：对 AGENT 的产物不满意时，用页面按钮走校验→确认→入库，或改卡/撤卡/修订链。');
    }

    taskId = newTaskId();
    head.push('## 五、任务号（回传时必须原样带回来）');
    head.push('');
    head.push('| 项 | 值 |');
    head.push('|---|---|');
    head.push('| 任务号 | `' + taskId + '` |');
    head.push('');
    head.push('回传时请用**外层信封**携带任务号与本次原图 sha256，`result` 里仍按上面配方正文的输出契约填：');
    head.push('');
    head.push('```json');
    head.push('{ "envelope": { "schema": "glimmernote.ingest-result/v1", "taskId": "' + taskId + '", "imageSha256": "' + (imgSha || '') + '" }, "result": { /* cards / pageSummary / skipped，按配方正文的 schema */ } }');
    head.push('```');
    head.push('');
    head.push('**不要**把 taskId 塞进 `cards`（cards 的字段是冻结契约，程序按 `additionalProperties:false` 拒收）。');
    head.push('');

    /* ── v3 作业书 · 任务表补充（学生行）与指引/红线 ── */
    head.push('## 六、AGENT 全流程作业指引（本单的读者是你：跑在用户机器上的本机 AGENT）');
    head.push('');
    head.push('### 本单参数（本机明文；只在用户机器内使用，不进任何出网文本）');
    head.push('');
    head.push('| 项 | 值 |');
    head.push('|---|---|');
    if (imgSha) {
      head.push('| 原图（直接读这个文件） | `' + imgAbs + '` |');
    } else {
      head.push('| 原图 | ⚠ 本次生成时未选照片——先回程序选照片重新生成 |');
    }
    head.push('| 学生化名 | ' + (student || '（未指定——第 6 步入库前必须向用户要一次）') + ' |');
    head.push('| 学科 | ' + (subject || '（未指定）') + ' |');
    head.push('| 录题模式 | ' + ingestMode + (ingestMode === 'quick' ? '（快录：先初判入库，深入复核后移）' : '（立即完成双路复核）') + ' |');
    head.push('');
    head.push('');
    if (ingestMode === 'quick') {
      head.push('> 本单是 **quick 快录**：完成第 1～6 步后立即报告「初判已收录，未深入双路复核」，继续下一张照片。');
      head.push('> 第 7、8 步由持久复核队列后续执行，**本轮不启动双路盲解或无限追查异议**。不把初判说成最终正确答案；题库可见但未通过准入前不能组卷。');
      head.push('> 程序不带模型或视觉推理能力。快录仅调整工序顺序，不保证任何照片十几秒完成；本机没有能看图的 AGENT 时如实报告能力不足。');
    } else {
      head.push('> 用户已经收工。把本单**从头做完**（包括第 7 步盲解），产出一份简短汇总报告，不要中途把活交回给人。');
    }
    head.push('> 每一步都有现成工具；**不许手改任何 JSON**（索引/台账/待确认/任务记录全部走工具通道，否则门禁对不上账）。');
    head.push('');
    head.push('### 0. 环境');
    head.push('');
    head.push('本程序包自带全部工具与配方（工具目录：`' + TOOL_DIR + '`）。');
    head.push('库根按标准布局自动解析（程序目录旁的 `数据\\`）；若工具报找不到库，设环境变量');
    head.push('`CTB_DATA=<程序目录旁的数据目录>` 后重跑（个别工具只认这个环境变量，`--data` 参数对它们无效）。');
    head.push('');
    head.push('### 1. 取图（完整性自校验）');
    head.push('');
    head.push('1. 读取上面任务表「原图」格给出的文件；读到后**自算该文件的 SHA256**，确认以前 12 位 `' + (imgSha ? imgSha.slice(0, 12) : '(无指纹)') + '` 开头。');
    head.push('2. 路径读不到、或多张、或指纹不符 ⇒ 跑下面这条**只读**命令按内容指纹找回（照片可能被改名——名字不可信、指纹可信）：');
    head.push('');
    head.push('   ```');
    head.push('   ' + fetchCmd);
    head.push('   ```');
    head.push('');
    head.push('   返回 JSON 里 `matches[0].abs` 是照片的绝对路径，**直接读取那个文件**当作原图。');
    head.push('3. **视觉自检（先做这一步，再谈录题）**：用一句话复述图上的印刷体标题或第一道题的开头。');
    head.push('   复述不出来就是看不见画面：回一句「原图已取到、指纹一致，但本会话看不到图像画面，请换一个能读图的 AGENT」，');
    head.push('   然后停下。看不见时**不许**转码、复制、缩放、造"测试图"——问题不在图，换图救不回来。');
    head.push('');
    head.push('### 2. 转录 + 判卷');
    head.push('');
    head.push('按本单「二、任务指令」里的配方正文转录与判卷（逐字照抄/看不清就标/先上网比对题库再独立判卷）。');
    if (ingestMode === 'quick') {
      head.push('先整页一次通读，立即给本页逐题「初判对 / 初判错 / 无法判断」的简短进度，再只为初判错的题补齐完整 cards 和关键判据；正确题不写详细解析，不逐题新开会话。');
      head.push('快录仍须逐题判卷并保留判据；脱敏搜题每题至多一次，未命中就按独立解法处理，工具不可用/超时/未查到须如实记录，不许伪造检索或把没查写成官方答案。');
      head.push('详细检索、复杂异议留给后续复核；来不及裁定时保留 notes / 未能确认或 skipped，不能为了快录把红笔抄成答案，也不能把判不准写成判对。');
    }
    head.push('判不准、看不清的题放进 `skipped` 并写明原因——宁可少录，不可造错。');
    /* ★ 2026-11-18（独立判卷口径 / 0 卡短路）：本页没有题进 `cards` 是**合法结果，不是失败**
       （独立判卷口径下全判对、红笔口径下红笔没标出错题，都会这样）。以前没有明说，AGENT 只能
       把"无卡"当异常，要么空转整条链、要么去伪造盲解结果。现在把短路写死：
       直接回传 → 入库登记 0 卡闭环，盲解/异议两步标注"不适用"，**不许伪造**。
       ★ 2026-11-19（用户报障：干净机器上"没有红笔所以没录入错题"）：上面这条 0 卡短路
       **不能对所有配方一视同仁** —— 红笔口径下"整页没有红笔批改"不是"本页全对"，
       而是**这个口径对本卷不适用**。旧文案把两种情形混成一句"都是这一种"，
       等于授权 AGENT 把一份未批改的卷子 6 页全部登记成 0 卡闭环（真实事故：
       2026-11-17 干净机器，6 张照片 → 0 张卡，孩子真正的错题一道没进）。
       现在按配方分叉：独立判卷口径 0 卡 = 真·全对；红笔口径 0 卡必须先回答
       "卷面上到底有没有红色批改"，没有就**停手回报**、不许登记 0 卡。 */
    head.push('');
    /* ★ 2026-11-19（零选择 / ingest-auto）：配方合一后不再有"红笔口径"分支。
       ingest-auto 的收录口径只有一条：独立判卷判错即收。
       0 卡=真·全对（合法闭环），但**有红笔的 0 卡**必须在 skipped 里逐条交代红笔标的题
       为什么没收——把矛盾摆在台面上，不许静默吞掉批改信号（防 2026-11-17 那 6 页 0 卡的漏判）。 */
    head.push('**★ 若本页 `cards` 为空**：');
    head.push('这是**合法结果，不是失败**。不必逐题转录，直接进第 3 步回传（`cards: []` + **有内容的 `skipped`** + 在场的 `pageSummary`）；');
    head.push('0 卡只表示没有已收录错题，不代表全对。只有 `judgedRight === totalQuestions` 且没有真实跳过项才可声明全对；');
    head.push('有未知项或缺少全对计数时，第 6 步登记「本页未收录错题，仍有题待确认/待补判」，保留 pageSummary/skipped 并交后续复判原图。');
    head.push('**第 7 步盲解与第 8 步卡片异议不适用**：没有卡就不能登记双路通过；待补判页也不能声称已复核全页。');
    head.push('在报告里如实写「不适用（0 卡）」即可——**不许伪造任何 lane1/lane2 盲解结果或异议记录**。');
    head.push('');
    head.push('⚠ **但若这一页上有红色批改而 `cards` 为空**：`skipped` 必须逐条交代红笔标的每道题为什么没收');
    head.push('（例：`{ "what": "第3题", "reason": "红笔标了红叉，但独立解出 x=2 与孩子作答一致，判定为批改有误" }`）。');
    head.push('红笔与你的结论冲突时按「答案打架」流程独立裁决——**不许静默吞掉批改信号**（漏判 = 孩子的错题永远丢了）。');
    head.push('');
    head.push('### 3. 回传落盘');
    head.push('');
    head.push('把结果按「五、任务号」的信封格式写成一个 .json 文件（路径自定，如本次任务目录下 `cards-<taskId>.json`）。');
    head.push('');
    head.push('### 4. 绑定校验（①格式 + ②与任务及原图匹配）');
    head.push('');
    head.push('   ```');
    head.push('   "' + nodeExe + '" "' + toolPath('_录题任务.mjs') + '" 绑定校验 ' + taskId + ' --in <回传.json>');
    head.push('   ```');
    head.push('');
    head.push('退出码 0=通过；1=格式不通过、3=与任务不匹配——按打印的**具体原因**修你自己的回传内容后重跑，');
    head.push('**不许**改程序、不许改任务记录。');
    head.push('');
    head.push('### 5. 代确认（第三层）');
    head.push('');
    head.push('   ```');
    head.push('   "' + nodeExe + '" "' + toolPath('_录题任务.mjs') + '" 确认 ' + taskId + ' --by agent --note "AGENT自动闭环"');
    head.push('   ```');
    head.push('');
    head.push('任务记录会如实标记这次确认是代理代写的（可审计）；程序的门禁一道不少，用户保留完整否决权');
    head.push('（改卡/撤卡/修订链照旧）。你按配方正文判卷即可，不需要等人点头。');
    head.push('');
    head.push('### 6. 建卡入库（幂等 + 当场四道门禁）');
    head.push('');
    head.push('   ```');
    head.push('   "' + nodeExe + '" "' + toolPath('_录题入库.mjs') + '" 入库 ' + taskId + ' --file <回传.json> --student ' + (student || '<学生化名>'));
    head.push('   ```');
    head.push('');
    head.push('重复跑同一份内容会幂等跳过（exit 0"已入库过"）；失败按具体原因修回传内容后重跑。');
    head.push('入库当场跑作答契约/配图/原卷溯源/盲解清稿四道门禁，并自动备好盲解清稿。');
    if (ingestMode === 'quick') {
      head.push('入库成功后，任务的 landedCardIds/landedDigest 是持久复核队列的来源；无需手改 JSON 或另记一份待办。');
      head.push('每页入库后立即回报卡号、结构门禁结果和「未深入双路复核，禁止组卷」，不等全部照片，再继续下一张；门禁未过也要明确「卡已收录但待修复」，不以重建卡的方式重试。');
      head.push('下面第 7、8 步只供**后续领取复核任务的独立作业**执行，不是本轮前台工序。');
    }
    head.push('');
    head.push(ingestMode === 'quick' ? '### 7. 双路盲解（延后复核工序；本轮快录到第 6 步结束）' : '### 7. 双路盲解（入库后必做；能开独立子会话才做得了这一步）');
    head.push('');
    head.push('每道新卡派**两个互不通气的独立解题会话**各做一遍（图形题每路仍是文字层+图形层两层），');
    head.push('**绝不按题号分半**——分半只会各登记一路，合成恒"待双路"。逐题回填：');
    head.push('');
    head.push('   ```');
    head.push('   "' + nodeExe + '" "' + toolPath('_盲解复核.mjs') + '" 批量 --student <学生化名> --results "M00xx=一致,M00yy=一致" --lane 1 --solver "<你的名字>-lane1"');
    head.push('   "' + nodeExe + '" "' + toolPath('_盲解复核.mjs') + '" 批量 --student <学生化名> --results "M00xx=不一致,M00yy=一致" --lane 2 --solver "<你的名字>-lane2" --refresh');
    head.push('   ```');
    head.push('');
    head.push('两路一致 ⇒ 已通过（进组卷池）；任一路不一致 ⇒ 回原图核实：转录错就改题干（**必须同步更新 blindFingerprint**，');
    head.push('否则盲解指纹失效）、录入答案错就改答案，改完**两路重新盲解**。开不了两个独立子会话 ⇒ 只录 lane1 并如实');
    head.push('说明（状态=待双路，程序会拦组卷）——**不许**假装跑了两路。');
    head.push('');
    head.push(ingestMode === 'quick' ? '### 8. 异议处置与收尾（后续复核；前台只保留疑点并报告）' : '### 8. 异议处置与收尾');
    head.push('');
    head.push('- 红字异议（红字与采用答案不一致）：有官方答案背书 ⇒ `"_标记复习.mjs" 异议裁决 --as 官方答案`；');
    head.push('  红字只作参考 ⇒ `--as 红字参考`；裁决不了 ⇒ 如实留待办，**不许静默放过**。');
    head.push('- 入库时打印的"疑似重复"提示逐条表态：真重复就不入这张卡、走改卡合并；不是重复就说明理由继续。');
    head.push('- 收件箱该照片处理完后会被"已处理"判据归档；若已入库但收件箱仍列它，回填原卷台账或如实留待办。');
    head.push('- 产出汇总报告：N 张照片 / 成功 M 张 / 失败 K 张（每张一句原因）/ 新卡号清单 / 盲解覆盖情况 / 本次实际发出的检索词清单。');
    head.push('');
    head.push('## 七、出网红线（对任何 AGENT 生效；违反即停手）');
    head.push('');
    head.push('- **搜题只用文字**：检索词只含题干纯文字（可含学科/学段词）。孩子真名一律替换「某同学」；');
    head.push('  卷头页眉的学校、班级、学号、姓名、座位号一律剔除；教辅印刷常用人名（小明/小红）不算隐私。');
    head.push('- **照片不出机器**：不上传检索引擎、不图搜、不云 OCR、不贴任何在线工具。');
    head.push('- **其余外发默认禁止**：除搜题文字外，任何数据不进网页 AI、云盘、邮箱、在线工具；拿不准 = 不发。');
    head.push('- 检索词清单要写进你的汇总报告（用户会抽检）。');
    head.push('');
    head.push('> 说明：你的模型通道（你本身）是完成本任务的工作媒介，照片/题干经你处理不算外发；');
    head.push('> 红线管的是"把数据发到工作媒介**之外**"的动作。');
    head.push('');
  }
  const text = head.join('\n');
  if (out && out !== '-') {
    const abs = path.resolve(out);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text, 'utf8');
    console.log('已写任务单：' + abs);
    console.log('配方=' + id + ' v' + c.meta.version + '  指纹=' + c.hash + '  层数=' + c.layerFiles.length +
      '  提示词=' + text.length + ' 字符' + (imgSha ? '  原图sha256=' + imgSha.slice(0, 16) + '…' : ''));
  } else {
    /* 产物走 stdout、摘要走 stderr（2026-10-27 定）：
       界面要把整份任务单当"干净产物"取走，摘要混进 stdout 会被一起显示出来。
       这也与本仓其余工具的约定一致：stdout 只放机器/人会消费的东西，进度信息一律 stderr。 */
    process.stdout.write(text);
    process.stderr.write('配方=' + id + ' v' + c.meta.version + '  指纹=' + c.hash + '  层数=' + c.layerFiles.length +
      '  提示词=' + text.length + ' 字符' + (imgSha ? '  原图sha256=' + imgSha.slice(0, 16) + '…' : '') + '\n');
  }
  if (wantTask) {
    /* contractDigest 覆盖：实际拼入的正文（layers+prompt+反例）+ **schema 摘要**
       —— 现有"指纹"不含 schema.json，故另立一个摘要，专供"这批卡是按哪版契约收的"追溯。
       ★ 批次 2（契约 §3.3）：每张被选卡按**选择顺序**再追加 `卡id@版本 + '\0' + sha256(卡正文) + '\0'`。
       ⚠ 无卡时一行都不追加：同一串 `c.text + '\0' + schemaText` 走同一个 update ⇒ 摘要与今天
         逐字节相同（兼容红线；`tests\neg-card-select.cjs` 拿改造前 HEAD 的产物对拍）。 */
    const { dir } = loadMeta(id);
    const schemaFile = path.join(dir, 'schema.json');
    const schemaText = isFile(schemaFile) ? fs.readFileSync(schemaFile, 'utf8') : '';
    const dh = crypto.createHash('sha256');
    dh.update(c.text + '\0' + schemaText);
    for (const card of cards) dh.update(card.cardId + '@' + card.version + '\0' + card.sha256 + '\0');
    const rec = createTask({
      taskId,
      recipe: { id, version: c.meta.version, fingerprint: c.hash },
      subject,
      ingestMode,
      student: student || null,
      image: { sha256: imgSha || null, rel: valOf('image', '') || null },
      cards: cards.map((card) => ({ packId: card.packId, cardId: card.cardId, version: card.version, sha256: card.sha256 })),
      contractDigest: dh.digest('hex'),
      taskText: text,
    });
    process.stderr.write('任务记录：' + rec.taskId + '（<库根>\\_录题\\' + rec.taskId + '.json）\n');
  }
  return 0;
}

function cmdValidate() {
  const inFile = valOf('in', '');
  if (!inFile) { console.error('用法：校验 --in <cards.json> [--recipe <id>]'); return 2; }
  const abs = path.resolve(inFile);
  if (!isFile(abs)) { console.error('输入文件不存在：' + abs); return 2; }

  /* ★ 2026-11-03（批次 1 收尾 · P1-#1）：解析走**唯一实现** extractJsonText（本文件顶部）。
     改前这里是 `readJson`（裸 JSON.parse），而录题页自己写了一份"首个 { 到最后一个 }"的截取、
     注释还自称"与工具侧同一容错口径"——注释不实：页面放行、CLI 拒收（施工方案 §2.1 P1-5）。
     现在口径只住在这里，页面把原文原样交过来（只 trim）。
     **行为只变宽**（先原样试，失败才截取），且"变宽"这件事**说出口**（how='braces' 打印一行、
     `--json` 带 extracted 字段）——静默放宽比不放宽更坏。 */
  const ex = extractJsonText(readText(abs));
  if (!ex.ok) {
    console.error('✖ 不是合法 JSON：' + ex.error.message +
      (ex.how === 'braces' ? '\n  已剥掉花括号外的说明文字再试，仍未通过（花括号里也不是合法 JSON）。'
        : ex.how === 'none' ? '\n  提示：内容里连花括号都没有（AI 可能只回了一段话，没给 JSON）。'
          : '\n  提示：AI 常常在 JSON 外裹一段解释文字；花括号不配对则救不回来。'));
    return 1;
  }
  let obj = ex.value;
  const extracted = ex.how;

  /* 外层信封 `{envelope:{schema,taskId,imageSha256}, result:{…}}`
     —— 剥壳后按原契约校验 `result`；没信封的老 JSON 走原路（= "仅格式校验"）。
     ⚠ 本命令**不判**"信封畸形"：信封的语义与三层校验归 `_录题任务.mjs 绑定校验`（契约 §三），
     本命令只回答"这份东西能不能按某份 schema 验"。`{envelope:{…}}`（缺 result）在这里会被 schema
     按契约外字段拒收（exit 1，绝不静默放行）——`tests\neg-task-binding.cjs` 正是拿这条路径做
     "判据自证"的缺陷复现（修复前的 `绑定校验` 就是把外层对象原样喂到这里的）。 */
  let env = null;
  if (obj && typeof obj === 'object' && obj.envelope && obj.result) { env = obj.envelope; obj = obj.result; }

  /* 默认按配方推断：有 pageSummary 走整页配方，否则走单题配方。
     ⚠ 推断必须**说出口**（不静默）：整页输出若漏了 pageSummary，会被误判成单题配方，
     而单题 schema 不要求 pageSummary ⇒ 一份残缺的整页结果可能"悄悄通过"。
     所以这里把推断依据打印出来，调用方一眼能看出"它拿哪套契约验的"。
     ★ 2026-11-18（独立判卷口径）：整页族配方光看"有没有 pageSummary"
     已经分不开了。各 pageSummary 的必填键不同（`markedWrong` vs `judgedWrong`），
     按**在场的那个键**分派——判据就是 schema 的 required，不是另立一套口径。
     ★ 2026-11-19（零选择）：`ingest-auto` 成为唯一入口配方，它的 pageSummary 必填键
     与 ingest-independent 相同（`judgedWrong`）。推断改为：
     judgedWrong（或双键混用）⇒ ingest-auto（新入口优先），markedWrong ⇒ ingest-page（老任务重放）。 */
  let id = valOf('recipe', '');
  let inferred = false;
  let why = '';
  if (!id) {
    if (!obj?.pageSummary || typeof obj.pageSummary !== 'object') { id = 'ingest-auto'; why = '无有效 pageSummary（按 auto 契约验，cards 逐条对 schema）'; }
    else if ('markedWrong' in obj.pageSummary && !('judgedWrong' in obj.pageSummary)) { id = 'ingest-page'; why = 'pageSummary.markedWrong'; }
    else { id = 'ingest-auto'; why = 'pageSummary.judgedWrong' + (('markedWrong' in obj.pageSummary) ? '（与 markedWrong 混用，按 auto 拒收契约外字段）' : ''); }
    inferred = true;
  }

  const errs = validateAgainst(id, obj);
  const cards = Array.isArray(obj && obj.cards) ? obj.cards : [];
  const skipped = Array.isArray(obj && obj.skipped) ? obj.skipped : [];

  if (JSON_OUT) {
    process.stdout.write(JSON.stringify({ ok: errs.length === 0, recipe: id, inferred, inferredFrom: inferred ? why : null, extracted, cards: cards.length, skipped: skipped.length, errors: errs, envelope: env ? { taskId: env.taskId || null, imageSha256: env.imageSha256 || null } : null }) + '\n');
    return errs.length ? 1 : 0;
  }

  if (extracted === 'braces') console.log('输入：JSON 外裹了说明文字，已按首个 { 到最后一个 } 抽取（容错解析**只此一份**，页面与 CLI 同口径）');
  if (env) console.log('信封：taskId=' + (env.taskId || '(空)') + (env.imageSha256 ? '　imageSha256=' + String(env.imageSha256).slice(0, 12) + '…' : '') + '（与任务的匹配由 _录题任务.mjs 绑定校验 判定）');
  console.log('配方：' + id + (inferred ? '（未指定 --recipe，按输入形态推断：' + why + '）' : ''));
  console.log('记录：' + cards.length + ' 条　跳过：' + skipped.length + ' 条');
  if (!errs.length) {
    console.log('✔ 校验通过');
    /* 通过之后再给两条"程序能算、但不该阻断"的提示 */
    const low = cards.filter((c) => c && c.confidence === 'low').length;
    if (low) console.log('  提示：' + low + ' 条 confidence=low，按清单要求人工看一眼 notes 写没写清疑点');
    const nosrc = cards.filter((c) => c && c.answerSource === '未能确认').length;
    if (nosrc) console.log('  提示：' + nosrc + ' 条 answerSource=未能确认 —— 这些进不了组卷池，属正常（缺第二来源）');
    return 0;
  }
  console.log('✖ 校验未通过：' + errs.length + ' 处');
  for (const e of errs) console.log('   - ' + e);
  return 1;
}

function cmdSelfTest() {
  const id = valOf('recipe', '');
  const inFile = valOf('in', '');
  if (!id || !inFile) { console.error('用法：自检 --recipe <id> --in <cards.json>'); return 2; }
  const abs = path.resolve(inFile);
  if (!isFile(abs)) { console.error('输入文件不存在：' + abs); return 2; }
  const obj = readJson(abs);
  const r = selfTest(id, obj);

  if (JSON_OUT) { process.stdout.write(JSON.stringify(r) + '\n'); return r.results.some((x) => x.verdict === 'FAIL') ? 1 : 0; }

  console.log('配方自检：' + id + ' v' + r.version);
  for (const c of r.results) {
    console.log('  [' + c.verdict + '] ' + c.caseId + '　' + (c.pass || 0) + '/' + (c.total || 0));
    for (const k of (c.checks || [])) {
      if (!k.ok) console.log('      ✗ ' + k.name + '　' + (k.detail || ''));
    }
  }
  const fail = r.results.filter((x) => x.verdict === 'FAIL').length;
  if (fail) console.log('✖ ' + fail + ' 个样本 FAIL —— 你的 AI 在这套配方上还没达标，先看上面的失败项');
  else console.log('✔ 无 FAIL');
  return fail ? 1 : 0;
}

function cmdFingerprint() {
  const id = valOf('recipe', '');
  /* 不给 --subject 时用「通用」：`_subject/通用.md` 是真实存在的兜底文件，
     所以不会触发回落警告，指纹含义明确 =「核心层 + 通用学科 + 该配方自身」。
     给 --subject 则算的是该学科的完整提示词指纹（不同学科必然不同）。 */
  const subj = valOf('subject', '') || '通用';
  if (id) {
    const c = compose(id, { subject: subj });
    if (JSON_OUT) { process.stdout.write(JSON.stringify({ recipe: id, version: c.meta.version, fingerprint: c.hash, subject: subj, layers: c.layerFiles }) + '\n'); return 0; }
    console.log(id + '  v' + c.meta.version + '  指纹=' + c.hash + '　学科=' + subj);
    console.log('  层：' + c.layerFiles.join(' → '));
    return 0;
  }
  const list = listRecipeDirs();
  const out = [];
  for (const { id: rid } of list) {
    try {
      const c = compose(rid, { subject: subj });
      out.push({ recipe: rid, version: c.meta.version, fingerprint: c.hash, subject: subj });
    } catch (e) {
      out.push({ recipe: rid, error: String(e.message).split('\n')[0] });
    }
  }
  if (JSON_OUT) { process.stdout.write(JSON.stringify({ recipes: out }) + '\n'); return 0; }
  for (const o of out) console.log('  ' + o.recipe.padEnd(16) + (o.error ? '✖ ' + o.error : 'v' + o.version + '  ' + o.fingerprint));
  return 0;
}

/* ══════════════ 入口 ══════════════ */
function main() {
  try {
    /* ★ 批次 2：选卡参数只对「组装」生效（`--packs` 另给「清单」——它也要列经验包）。
       别的命令带着它们 ⇒ 直接退 2：**收下不用**等于静默忽略，用户会以为"传了就该有用"
       （壳侧同一条纪律：非组装动作带 cards/cardConflict 一律丢弃、不进 argv）。 */
    if (cmd && !['组装', '清单', '--help', '-h'].includes(cmd)) {
      const off = ['--card', '--card-conflict', '--packs'].filter((f) => has(f));
      if (off.length) {
        console.error('✖ ' + off.join(' / ') + ' 只对「组装」生效（`--packs` 另可用于「清单」），当前命令：' + cmd +
          ' —— 收下不用等于静默忽略，因此直接拒。');
        return 2;
      }
    }
    switch (cmd) {
      /* ⚠ 分派这里必须保持 `case 'X': return cmdX();` 的字面形状：
         `tests\neg-shell-args.mjs` 用它机读引擎的真子命令集合，再与壳的 RECIPE_ACTIONS 对差集
         （L-441：声明与消费者之间必须有一条机读的差集检查）。
         `清单`/`组装` 现在是 async ⇒ main() 返回 Promise，**由文件末尾的入口统一 await**，
         不在这里写 `await`（那会改掉这个被解析的字面形状）。 */
      case '清单': return cmdList();
      case '收件箱': return cmdInbox();
      case '找图': return cmdLocate();
      case '组装': return cmdCompose();
      case '校验': return cmdValidate();
      case '自检': return cmdSelfTest();
      case '指纹': return cmdFingerprint();
      case '':
      case '--help':
      case '-h':
        console.log([
          '拾光小册 · 配方引擎',
          '',
          '用法：',
          '  node src\\tools\\_配方.mjs 清单 [--packs <经验包根>]',
          '  node src\\tools\\_配方.mjs 收件箱 [--json]',
          '  node src\\tools\\_配方.mjs 找图 --sha <内容指纹或前12位> [--json]   （照片改名后按指纹找回那一张）',
          '  node src\\tools\\_配方.mjs 组装 --recipe <id> --subject <学科> --image <原图路径> [--out <任务.md>] [--textbook <版本>] [--task] [--ingest-mode quick|immediate]',
          '                              [--card <包id>/<卡id>@<版本>]… [--card-conflict deny|first|all] [--packs <经验包根>]',
          '  node src\\tools\\_配方.mjs 校验 --in <cards.json> [--recipe <id>] [--json]',
          '  node src\\tools\\_配方.mjs 自检 --recipe <id> --in <cards.json> [--json]',
          '  node src\\tools\\_配方.mjs 指纹 [--recipe <id>] [--json]',
          '',
          '--card 可多次（`<包id>/<卡id>@<版本>`，例 family-a/shared-stem/shared-stem@1.0.0）：',
          '  两张卡声明同一个步骤时算冲突，--card-conflict 定处置：deny（默认，退 2）/ first（先到先得）/ all。',
          '--packs 指定经验包根（默认 %LOCALAPPDATA%\\拾光小册\\经验包\\，或环境变量 CTB_PACKS）。',
          '',
          '本工具只读配方与经验包、只写你指定的 --out 文件，从不写入用户库、也从不写经验包目录。',
        ].join('\n'));
        return 0;
      default:
        console.error('未知命令：' + cmd + '　可用：清单/收件箱/找图/组装/校验/自检/指纹');
        return 2;
    }
  } catch (e) {
    console.error('✖ ' + String(e && e.message || e));
    return 2;
  }
}

/* ★ 2026-11-03（批次 1 收尾 · P1-#1）：只有被当脚本跑时才执行入口。
   本模块现在同时被 `_录题任务.mjs` import（导出 extractJsonText，见顶部注释"唯一实现"）。
   ⚠ 没有这道闸时，`node _录题任务.mjs 绑定校验 …` 会在 **import 期**执行下面的 `main()`，
   而那时 argv[0] 是「绑定校验」⇒ 命中 default 分支，打一行「未知命令」并把整个进程 exit 2
   —— `_录题任务.mjs` 的每一个子命令都会当场失效（本仓"导入期副作用"同族坑的又一例）。 */
const __isMain = !!process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
/* ★ 批次 2：`清单`/`组装` 是 async（经验包引擎**惰性**装载，见上面 packsEngine()），
   其余子命令仍是同步。这里统一收口 —— main() 返回数字就直接退出，返回 Promise 才等它。
   （promise 的 rejection 也要落成 exit 2，不能变成 unhandled rejection 的默认退出码。） */
if (__isMain) {
  const r = main();
  if (r && typeof r.then === 'function') {
    r.then((code) => process.exit(code), (e) => {
      console.error('✖ ' + String((e && e.message) || e));
      process.exit(2);
    });
  } else process.exit(r);
}
