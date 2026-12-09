#!/usr/bin/env node
/**
 * neg-lightbox-html-sanitize.cjs —— **灯箱（S.lightbox）HTML 汇点契约**护栏
 * （2026-12-09 建；B-06「innerHTML 入口核查」的机检化产物）
 *
 * 为什么要有：`src\\app\\js\\shell.js` 的 `loadLb()` 是全仓**图片浮层的唯一汇点**，
 *   它把条目上的若干字段直接拼进 `innerHTML`（`lbChips` / `lbSrc` / `lbCtx`）。
 *   本仓已经栽过两次同族（`bank.js` 的 lastReviewedAt/blindSolveAt、`paper.js` 的
 *   M.healthText）—— 都是「复制粘贴文案时漏一处」。抽屉那条汇点已有
 *   `neg-confirm-html-sanitize.cjs` 守着，灯箱这条**此前没有任何机检**：
 *   `it.q` / `it.detail` / `it.hint` / `it.cap` / `it.rel` / `it.orig` / `it.origBy`
 *   全都来自题卡与待办台账（用户数据），只要哪天有人漏掉一个 `U.esc` 就是注入。
 *
 * 契约（与抽屉同口径，写清楚才检得动）：
 *   · **用户数据字段**（q / detail / hint / cap / rel / orig / origBy）⇒ 汇点负责 `U.esc`；
 *   · **受信 HTML 字段**（chips / foot）⇒ 调用方自己拼好（程序自产的排版片段），原样进 innerHTML。
 *     ⇒ 所以本用例同时钉住"全仓 chips/foot 的生产者里，动态文本必须过 U.esc"（静态判据③）。
 *
 * 判据（四段，都要有牙齿）：
 *   ① 动态：7 个用户数据字段 × 12 种载荷，经真实 `loadLb()` 后不许残留可执行标签；
 *   ② 回归：受信通道（chips / foot）必须**原样保留** class/style/table/textarea（不许为了安全把界面搞坏）；
 *   ③ 静态：全仓 `chips:` / `foot:` 的生产者里，拼进去的动态表达式必须被 `U.esc` 包住；
 *   ④ 阴性自证：把 `loadLb()` 里某个字段的 `U.esc` 摘掉 ⇒ ① 必须变红。
 *
 * 零库依赖：只读本仓源码 + vm 里跑真前端，不碰真库、不需要 exe。
 *
 * 用法：node tests\\neg-lightbox-html-sanitize.cjs
 * 退出码：0=PASS / 1=FAIL
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
let worst = 0, passed = 0;
function A(name, ok, detail) {
  if (ok) { passed++; console.log('[OK]   ' + name + (detail ? '  → ' + String(detail).slice(0, 200) : '')); }
  else { worst++; console.log('[FAIL] ' + name + (detail ? '  → ' + String(detail).slice(0, 200) : '')); }
}
const read = f => fs.readFileSync(path.join(ROOT, 'src', 'app', 'js', f), 'utf8');

/* ---------- 把真前端加载起来（合成 DOM：只记录各节点的 innerHTML/textContent） ----------
   ⚠ 灯箱比抽屉多用了几样 DOM 能力：`el.onkeydown=`、`el.tabIndex`/`focus()`、
   `lbStage.addEventListener('wheel'|'pointer*')`、`img.onload`、`getBoundingClientRect`。
   合成节点必须把这些都兜住，否则 `S.lightbox()` 会在绑事件那一步抛，判据恒绿（假 PASS）。 */
function loadFrontend(shellSrc) {
  const CTB = {};
  const nodes = new Map();
  const mkNode = id => {
    const n = {
      id, innerHTML: '', textContent: '', hidden: false, disabled: false, title: '',
      tabIndex: 0, scrollTop: 0, style: {}, dataset: {}, classList: { add() { }, remove() { }, toggle() { } },
      onclick: null, onkeydown: null, onload: null, onerror: null,
      addEventListener() { }, removeEventListener() { }, focus() { }, blur() { },
      setPointerCapture() { }, setAttribute() { }, getAttribute: () => null,
      appendChild() { }, insertBefore() { }, remove() { }, contains: () => false,
      querySelector: () => null, querySelectorAll: () => [],
      getBoundingClientRect: () => ({ width: 800, height: 600, top: 0, left: 0 }),
      naturalWidth: 100, naturalHeight: 100,
    };
    return n;
  };
  const ctx = {
    CTB, console,
    localStorage: { getItem: () => null, setItem() { }, removeItem() { }, clear() { } },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    setTimeout, clearTimeout, setInterval, clearInterval, Date, Math, JSON, RegExp, String, Array, Object,
  };
  ctx.addEventListener = () => { };
  ctx.removeEventListener = () => { };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  ctx.window.CTB = CTB;
  ctx.document = {
    addEventListener() { }, removeEventListener() { },
    documentElement: { setAttribute() { }, removeAttribute() { }, getAttribute: () => null },
    body: { appendChild() { } },
    activeElement: null,
    createElement: () => mkNode('synthetic'),
    getElementById: id => {
      if (!nodes.has(id)) nodes.set(id, mkNode(id));
      return nodes.get(id);
    },
    querySelector: () => null, querySelectorAll: () => [],
  };
  ctx.navigator = { userAgent: 'node' };
  vm.createContext(ctx);
  const load = (f, src) => vm.runInContext(src || read(f), ctx, { filename: f });
  for (const f of ['util.js', 'host.js', 'model.js']) load(f);
  load('shell.js', shellSrc);
  const S = ctx.CTB.shell;
  S.__nodes = nodes;
  S.__html = id => (nodes.has(id) ? String(nodes.get(id).innerHTML || '') : '');
  return S;
}

/* ---------- 载荷（与 neg-confirm-html-sanitize 同一组，口径对齐） ---------- */
const PAYLOADS = [
  ['属性式事件处理器', '<img src=x onerror=alert(1)>'],
  ['属性式事件处理器（带引号）', '<img src="x" onerror="alert(1)">'],
  ['svg onload', '<svg onload=alert(1)></svg>'],
  ['iframe javascript:', '<iframe src="javascript:alert(1)"></iframe>'],
  ['script 块', '<script>alert(1)</script>'],
  ['a href javascript:', '<a href="javascript:alert(1)">点</a>'],
  ['裸 < 残片（末尾）', '正常文字 <img src=x onerror=alert(1)'],
  ['裸 < 残片（中间）', '前 <img src=x onerror=alert(1) 后'],
  ['style 块', '<style>body{display:none}</style>'],
  ['body onload', '<body onload=alert(1)>'],
  ['div onclick', '<div onclick="alert(1)">x</div>'],
  ['JSON.parse 报错回显形态', '组卷台账解析失败：Unexpected token \'<\', "<img src=x"... is not valid JSON'],
];

/* 用户数据字段 → 它落在灯箱的哪个容器里（判据只看那个容器，免得把别处的固定 HTML 算进来） */
const USER_FIELDS = [
  ['q', 'lbCtx'],
  ['detail', 'lbCtx'],
  ['hint', 'lbCtx'],
  ['cap', 'lbCtx'],
  ['rel', 'lbSrc'],
  ['orig', 'lbSrc'],
  ['origBy', 'lbSrc'],
];

const rawTagRe = /<[a-z][^>]*\son[a-z]+\s*=/i;
function dangerOf(html) {
  const bad = [];
  if (rawTagRe.test(html)) bad.push('残留"标签+事件属性"');
  if (/<\s*(script|iframe|svg|img|body|style|object|embed)\b/i.test(html)) bad.push('残留危险标签');
  if (/<\s*a\b[^>]*javascript\s*:/i.test(html)) bad.push('残留 javascript: 链接');
  return bad;
}

/* 构造一个最小可用的灯箱条目：origBy/orig 这类只在 showOrig 分支出现的字段要能走到。
   `orig !== rel` 时 canSwitch=true；mode 默认 'crop'，所以 orig/origBy 要靠 S.lbToggleMode() 切过去。 */
function openWith(S, field, payload) {
  const base = { src: 'x.jpg', rel: '裁图.jpg', title: 't' };
  const it = Object.assign({}, base);
  if (field === 'orig' || field === 'origBy') {
    it.orig = field === 'orig' ? payload : '整页.jpg';
    if (field === 'origBy') it.origBy = payload;
  } else {
    it[field] = payload;
  }
  S.lightbox([it]);
  if (field === 'orig' || field === 'origBy') S.lbToggleMode();   // 切到 orig 分支才会渲染这两个字段
  return it;
}

/* ════════════════════════════════════════════════════════════════════════════
   ① 动态：7 个用户数据字段 × 12 种载荷，必须全部转义
   ════════════════════════════════════════════════════════════════════════════ */
console.log('== ① 动态：灯箱用户数据字段必须转义（7 字段 × 12 载荷） ==');
const S = loadFrontend(read('shell.js'));
A('① 前端加载成功且 S.lightbox 可用', !!S && typeof S.lightbox === 'function', typeof (S && S.lightbox));

if (S && typeof S.lightbox === 'function') {
  for (const [field, container] of USER_FIELDS) {
    let worstField = null;
    for (const [pname, payload] of PAYLOADS) {
      openWith(S, field, payload);
      const html = S.__html(container);
      const bad = dangerOf(html);
      if (bad.length) { worstField = pname + '：' + bad.join('/') + ' ｜ ' + html.slice(0, 90); break; }
    }
    A('① it.' + field + ' 全部 12 种载荷都已转义（容器 #' + container + '）', worstField === null, worstField || '12/12 转义');
  }
  /* 正向对照：确实是"转义"而不是"把字段丢了" —— 否则上面那组判据可以靠"不渲染"恒绿 */
  openWith(S, 'q', PAYLOADS[0][1]);
  A('① 转义实体确实出现（是转义，不是丢字段）', /&lt;img/i.test(S.__html('lbCtx')),
    (S.__html('lbCtx').match(/&lt;img[^<]{0,40}/i) || ['（没找到实体）'])[0]);
}

/* ════════════════════════════════════════════════════════════════════════════
   ② 回归：受信通道（chips / foot）必须原样保留排版
   ════════════════════════════════════════════════════════════════════════════ */
console.log('\n== ② 回归：受信 HTML（chips / foot）必须原样保留 ==');
if (S && typeof S.lightbox === 'function') {
  const RICH = [
    ['chips 的 tag 标签', 'chips', 'lbChips', '<span class="tag warn">M0001</span>', /<span class="tag warn">M0001<\/span>/],
    ['chips 的内联样式', 'chips', 'lbChips', '<span class="tag sj" style="background:#09f">数学</span>', /style="background:#09f"/],
    ['foot 的 textarea（待办办结框）', 'foot', 'lbCtx', '<textarea id="lbAns" rows="2"></textarea>', /<textarea id="lbAns" rows="2"><\/textarea>/],
    ['foot 的按钮组', 'foot', 'lbCtx', '<button class="btn ok" data-lbsolve>✓ 确认办结</button>', /<button class="btn ok" data-lbsolve>/],
  ];
  for (const [name, field, container, html, want] of RICH) {
    const it = { src: 'x.jpg', rel: 'r.jpg', title: 't' };
    it[field] = html;
    S.lightbox([it]);
    const out = S.__html(container);
    A('② ' + name + ' 原样保留（受信通道不许被净化）', want.test(out), 'out=' + out.slice(0, 110));
  }
}

/* ════════════════════════════════════════════════════════════════════════════
   ③ 静态：全仓 chips/foot 的生产者里，动态表达式必须过 U.esc
   —— 受信通道的代价就是"生产者自己负责"，那就把这个责任机检起来。
   ════════════════════════════════════════════════════════════════════════════ */
console.log('\n== ③ 静态：chips/foot 生产者里的动态表达式必须过 U.esc ==');
{
  const FILES = ['views/bank.js', 'views/paper.js', 'views/review.js', 'views/pending.js', 'shell.js'];
  const bad = [];
  let producers = 0;
  for (const f of FILES) {
    const src = read(f);
    /* 注释掩码：本仓注释里大量引用 `chips:` 这种字样，按行首判断不够（块注释中间行不以 * 开头） */
    const masked = src
      .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
      .replace(/\/\/[^\n]*/g, m => m.replace(/[^\n]/g, ' '));
    const maskedLines = masked.split('\n');
    const rawLines = src.split('\n');
    maskedLines.forEach((line, i) => {
      if (!/\b(chips|foot)\s*:/.test(line)) return;
      producers++;
      /* 从生产点往下取**本字段的续行**（chips/foot 常是多行字符串拼接），扫其中的动态插值：
         形如 `+ x.y`、`+ p.id`、`+ (xxx)` —— 要求同一处必须出现 U.esc(...) 或是常量字符串。
         判据刻意宽松：只抓"拼了点号表达式却整段没有 U.esc"的行（结构上不可能安全的形态）。
         ⚠ 续行边界（2026-12-09 修本用例自身的一处假红）：**遇到下一个字段键就停**。
           第一版无条件往下看 6 行，于是 bank.js 的 `chips:` 之后越界扫到了同层的
           `detail:`（那是**用户数据**字段，由灯箱汇点 `U.esc`，不属于受信通道的
           "生产者自负转义"范围）⇒ 报了一条假红。判据必须只覆盖**本字段自己的表达式**。 */
      for (let k = i; k < Math.min(i + 6, maskedLines.length); k++) {
        if (k > i && /^\s*[A-Za-z_$][\w$]*\s*:/.test(rawLines[k])) break;   // 下一个字段键：本字段结束
        const seg = maskedLines[k];
        if (!/\+\s*[A-Za-z_$][\w$]*\.[\w$]/.test(seg)) continue;      // 没有动态插值就跳过
        if (/U\.esc\(/.test(seg)) continue;                            // 本行自己转了
        if (/M\.ASK_IC\[|U\.sjColor\(|layerCls\(/.test(seg)) continue; // 程序自有的常量表/颜色/类名映射（非用户自由文本）
        bad.push(f + ':' + (k + 1) + ': ' + rawLines[k].trim().slice(0, 100));
      }
    });
  }
  A('③ 扫到了 chips/foot 生产点（判据不是空转）', producers >= 5, '生产点 ' + producers + ' 处');
  A('③ 所有生产点的动态插值都过了 U.esc', bad.length === 0, bad.slice(0, 4).join(' | ') || '全部已转义');
}

/* ════════════════════════════════════════════════════════════════════════════
   ④ 阴性自证：摘掉 loadLb 里 it.q 的 U.esc ⇒ ① 必须变红
   ════════════════════════════════════════════════════════════════════════════ */
console.log('\n== ④ 阴性自证：摘掉 it.q 的转义后，① 必须变红 ==');
{
  const src = read('shell.js');
  const mutated = src.replace(
    "if (it.q) ctx += '<div class=\"lb-q\">' + U.esc(it.q) + '</div>';",
    "if (it.q) ctx += '<div class=\"lb-q\">' + it.q + '</div>';");
  A('④ 变异锚点命中（it.q 的 U.esc 被摘掉）', mutated !== src,
    mutated === src ? '锚点没命中 —— 本用例与实现脱钩，必须修用例' : '已构造坏版本');
  if (mutated !== src) {
    const Smut = loadFrontend(mutated);
    openWith(Smut, 'q', PAYLOADS[0][1]);
    const html = Smut.__html('lbCtx');
    A('④ 变异体里载荷原样进 innerHTML（判据有牙齿）',
      /<img\s+src=x\s+onerror/i.test(html), 'lbCtx=' + html.slice(0, 110));
  }
}

console.log('\n──────────────────────────────');
console.log('RESULT=' + (worst ? 'FAIL(' + worst + ')' : 'PASS') + ' 断言=' + (passed + worst));
process.exit(worst ? 1 : 0);
