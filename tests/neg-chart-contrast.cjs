#!/usr/bin/env node
/**
 * neg-chart-contrast.cjs —— 图表可访问性的**机检底线**（2026-12-09 建，W-1）
 *
 * 外部依据（均取原文，非二手摘要）：
 *   · WCAG 1.4.11 Non-text Contrast（Level AA）：
 *     "The visual presentation of the following have a contrast ratio of at least 3:1 against
 *      adjacent color(s): User Interface Components … Graphical Objects（理解内容所必需的图形部分）"
 *     原文另明确：**3:1 是阈值，不许四舍五入**（2.999:1 不达标）。
 *     https://www.w3.org/WAI/WCAG21/Understanding/non-text-contrast.html
 *   · WCAG 1.4.1 Use of Color：不能**只靠颜色**区分信息 —— 需配合文字/形状/图案。
 *
 * 本仓实测（2026-12-09）：图表用的 --k/--l/--s/--d-easy/--d-mid/--d-hard/--brand/
 *   --ok/--warn/--bad/--info 在浅色(--surface #fffefb)与深色(--surface #1a1f2a)两套主题下
 *   全部 ≥3:1，最低 3.313:1（浅色 --d-mid/--warn）。本用例把这个结论**变成可复算的门禁**：
 *   以后谁把色号调浅到 3:1 以下，这里当场红。
 *
 * 判据（四段）：
 *   ① 从 tokens.css 解析浅/深两套主题的 --surface 与 11 个图表色，逐色算 WCAG 对比度，必须 ≥3:1；
 *   ② 每张图必须有**非颜色通道**：根 <svg> 带 role="img" + aria-label + <title>
 *      （1.4.1：不能只靠色相区分 K/L/S 与难度）；
 *   ③ 图元级 <title> 仍在（donut 扇区 / bars 柱 / line 点 / heatmap 格）；
 *   ④ 阴性自证：把 --d-mid 调成接近背景的浅色 ⇒ ① 必须红；把 aria-label 摘掉 ⇒ ② 必须红。
 *
 * 零库依赖：只读本仓源码 + vm 里跑真 chart.js（不碰真库、不需要 exe）。
 * 用法：node tests\neg-chart-contrast.cjs   退出码 0=PASS / 1=FAIL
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
const readCss = () => fs.readFileSync(path.join(ROOT, 'src', 'app', 'css', 'tokens.css'), 'utf8');
const readChart = () => fs.readFileSync(path.join(ROOT, 'src', 'app', 'js', 'chart.js'), 'utf8');

/* ---------- WCAG 相对亮度与对比度（与规范同式，不做任何取整） ---------- */
const hexToRgb = h => {
  const s = String(h).trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(s)) return null;
  return [0, 2, 4].map(i => parseInt(s.slice(i, i + 2), 16) / 255);
};
const lin = c => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const lum = rgb => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
function contrast(aHex, bHex) {
  const a = hexToRgb(aHex), b = hexToRgb(bHex);
  if (!a || !b) return null;
  const L1 = lum(a), L2 = lum(b);
  const hi = Math.max(L1, L2), lo = Math.min(L1, L2);
  return (hi + 0.05) / (lo + 0.05);
}

/* ---------- 从 CSS 里切出两套主题块 ----------
   :root{ … }                     = 浅色
   html[data-theme="dark"]{ … }   = 深色
   ⚠ 不能用"简单正则到第一个 } 结束"：块里还有 @media 与嵌套色值，但本文件的令牌块是平铺的
     （无嵌套花括号），所以按"选择器起点 → 下一个 `\n}` 行首"切是安全的；切不到就报红，
     不许静默当空块（否则本用例会恒绿）。 */
function themeBlocks(css) {
  const light = /:root\{([\s\S]*?)\n\}/.exec(css);
  const dark = /html\[data-theme="dark"\]\{([\s\S]*?)\n\}/.exec(css);
  return { light: light ? light[1] : null, dark: dark ? dark[1] : null };
}
function varOf(block, name) {
  if (!block) return null;
  /* ⚠ 2026-12-09 修本用例自身的一处假红：`name` 形如 `--k`（**已含前缀**），
     第一版又拼了一次 `'--' + name` ⇒ 变成 `----k:`，于是 11 个色号全部"缺失"。
     现在按名字原样取；调用方传 `surface`（无前缀）时补前缀。 */
  const full = String(name).startsWith('--') ? String(name) : '--' + name;
  const m = new RegExp(full.replace(/[-]/g, '\\-') + '\\s*:\\s*(#[0-9a-fA-F]{6})').exec(block);
  return m ? m[1] : null;
}

const CHART_COLORS = [
  ['--k', '错因·知识性'],
  ['--l', '错因·逻辑性'],
  ['--s', '错因·习惯性'],
  ['--d-easy', '难度·易'],
  ['--d-mid', '难度·中'],
  ['--d-hard', '难度·难'],
  ['--brand', '品牌主色（趋势线/环）'],
  ['--ok', '通过/掌握'],
  ['--warn', '提醒'],
  ['--bad', '错误/到期'],
  ['--info', '信息'],
];

/* ════════════════════════════════════════════════════════════════════════════
   ① 双主题逐色对比度 ≥3:1（不取整）
   ════════════════════════════════════════════════════════════════════════════ */
console.log('== ① 图表色 vs 卡片面(--surface) 对比度必须 ≥3:1（WCAG 1.4.11） ==');
const CSS = readCss();
const blocks = themeBlocks(CSS);
A('① 两套主题块都切出来了（判据不是空转）', !!blocks.light && !!blocks.dark,
  'light=' + (blocks.light ? 'ok' : '缺失') + ' dark=' + (blocks.dark ? 'ok' : '缺失'));

function checkTheme(themeName, block) {
  if (!block) { A('① ' + themeName + ' 主题块可解析', false, '没切到块'); return; }
  const surface = varOf(block, 'surface');
  A('① ' + themeName + ' 主题有 --surface（对比基准）', !!surface, surface || '缺失');
  if (!surface) return;
  let minRatio = Infinity, minName = '', fails = [];
  for (const [name, label] of CHART_COLORS) {
    const hex = varOf(block, name);
    if (!hex) { fails.push(name + '（缺失）'); continue; }
    const cr = contrast(hex, surface);
    if (cr == null) { fails.push(name + '（色值不合法 ' + hex + '）'); continue; }
    if (cr < minRatio) { minRatio = cr; minName = name + ' ' + label; }
    /* 判据必须是 `>= 3`（不取整）：2.999 也算不过 */
    if (cr < 3) fails.push(name + ' ' + label + ' ' + hex + ' = ' + cr.toFixed(3) + ':1');
  }
  A('① ' + themeName + ' 主题 ' + CHART_COLORS.length + ' 个图表色全部 ≥3:1（最低 ' +
    (minRatio === Infinity ? '—' : minRatio.toFixed(3)) + ':1 @ ' + minName + '）',
    fails.length === 0, fails.join(' | ') || '全部达标');
}
checkTheme('浅色', blocks.light);
checkTheme('深色', blocks.dark);

/* ════════════════════════════════════════════════════════════════════════════
   ② ③ 图表必须带非颜色通道（1.4.1）与图元级 <title>
   ════════════════════════════════════════════════════════════════════════════ */
console.log('\n== ② 每张图根 <svg> 必须有 role/aria-label/<title>（WCAG 1.4.1） ==');
function loadChart(chartSrc) {
  const CTB = { util: {} };
  CTB.util.esc = s => (s == null ? '' : String(s))
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  CTB.util.clamp = (n, a, b) => Math.max(a, Math.min(b, n));
  CTB.util.dstr = d => { d = d instanceof Date ? d : new Date(d); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  CTB.util.today = () => CTB.util.dstr(new Date());
  const ctx = { CTB, console, Date, Math, JSON, RegExp, String, Array, Object, Number, isNaN, parseInt, parseFloat };
  vm.createContext(ctx);
  vm.runInContext(chartSrc || readChart(), ctx, { filename: 'chart.js' });
  return ctx.CTB.chart;
}

const C = loadChart();
A('② chart.js 加载成功且五个图函数齐全',
  !!C && ['ring', 'donut', 'bars', 'line', 'heatmap'].every(k => typeof C[k] === 'function'),
  Object.keys(C || {}).join(','));

/* 每个图函数用一份最小可渲染入参（空数据也要能出图 —— 空态是家长最常看到的形态） */
const CASES = [
  ['ring', () => C.ring(42, { size: 90, label: '掌握率' })],
  ['ring(0%)', () => C.ring(0, { size: 90, label: '到期占比' })],
  ['donut', () => C.donut([{ name: 'K 知识性', value: 3, color: 'var(--k)' }, { name: 'L 逻辑性', value: 1, color: 'var(--l)' }], { label: '错因分布' })],
  ['donut(0)', () => C.donut([{ name: 'K 知识性', value: 0, color: 'var(--k)' }], { label: '错因分布', emptyText: '暂无错因层记录' })],
  ['bars', () => C.bars(['数学', '英语'], [{ name: 'K', values: [2, 1], color: 'var(--k)' }], { label: '学科分布' })],
  ['bars(0)', () => C.bars(['数学'], [{ name: 'K', values: [0], color: 'var(--k)' }], { label: '学科分布', emptyText: '暂无错因层记录' })],
  ['line', () => C.line(['12-01', '12-02'], [{ name: '新增', values: [1, 2], color: 'var(--brand)' }], { label: '趋势' })],
  ['heatmap', () => C.heatmap({ '2026-12-01': 2 }, { weeks: 4, rangeLabel: '近 4 周', streak: 1 })],
];
for (const [name, make] of CASES) {
  const html = String(make());
  const hasSvg = /<svg\b/.test(html);
  const hasRole = /role="img"/.test(html);
  const hasAria = /aria-label="[^"]{2,}"/.test(html);
  const hasTitle = /<title>[^<]{2,}<\/title>/.test(html);
  A('② ' + name + ' 带 role+aria-label+<title>', hasSvg && hasRole && hasAria && hasTitle,
    JSON.stringify({ svg: hasSvg, role: hasRole, aria: hasAria, title: hasTitle }) +
    ' ｜ ' + (html.match(/aria-label="[^"]{0,60}/) || ['(无 aria-label)'])[0]);
}

console.log('\n== ③ 图元级 <title> 仍在（数值不只靠柱高/扇区颜色传递） ==');
{
  const donut = C.donut([{ name: 'K 知识性', value: 3, color: 'var(--k)' }], {});
  A('③ donut 每个扇区带"名称+数值+占比"的 <title>', /<title>[^<]*K 知识性：3（100%）<\/title>/.test(donut),
    (donut.match(/<title>[^<]*<\/title>/) || ['(无)'])[0]);
  const bars = C.bars(['数学'], [{ name: 'K', values: [2], color: 'var(--k)' }], {});
  A('③ bars 每根柱带 <title>（标签·系列：值）', /<title>[^<]*数学 · K：2<\/title>/.test(bars),
    (bars.match(/<title>[^<]*<\/title>/) || ['(无)'])[0]);
  const line = C.line(['12-01'], [{ name: '新增', values: [5], color: 'var(--brand)' }], {});
  A('③ line 每个数据点带 <title>', /<title>[^<]*12-01：5<\/title>/.test(line),
    (line.match(/<title>[^<]*<\/title>/) || ['(无)'])[0]);
  const hm = C.heatmap({ '2026-12-01': 2 }, { weeks: 4 });
  A('③ heatmap 每格带"日期：题数"的 <title>', /<title>\d{4}-\d{2}-\d{2}：\d+ 题<\/title>/.test(hm),
    (hm.match(/<title>[^<]*题<\/title>/) || ['(无)'])[0]);
}

/* ════════════════════════════════════════════════════════════════════════════
   ④ 阴性自证：改低对比度色 / 摘掉 aria-label，都必须变红
   ════════════════════════════════════════════════════════════════════════════ */
console.log('\n== ④ 阴性自证 ==');
{
  /* ④-1 把浅色主题的 --d-mid 换成接近白的 #fdfaf4（对 #fffefb 几乎无对比）⇒ ① 必须红 */
  const mutatedCss = CSS.replace(/(:root\{[\s\S]*?)(--d-mid\s*:\s*)#[0-9a-fA-F]{6}/, '$1$2#fdfaf4');
  A('④-1 变异锚点命中（浅色 --d-mid 被改浅）', mutatedCss !== CSS,
    mutatedCss === CSS ? '锚点没命中 —— 用例与实现脱钩' : '已构造坏版本');
  if (mutatedCss !== CSS) {
    const mb = themeBlocks(mutatedCss);
    const surface = varOf(mb.light, 'surface');
    const bad = varOf(mb.light, '--d-mid');
    const cr = contrast(bad, surface);
    A('④-1 变异后 --d-mid 对比度确实掉到 3:1 以下（判据有牙齿）',
      cr != null && cr < 3, bad + ' vs ' + surface + ' = ' + (cr == null ? '—' : cr.toFixed(3)) + ':1');
  }
  /* ④-2 摘掉 chart.js 的 aria-label ⇒ ② 必须红 */
  const src = readChart();
  const mutatedChart = src.replace(/ role="img" aria-label="' \+ esc\(label\) \+ '"'/, "'");
  A('④-2 变异锚点命中（aria-label 被摘掉）', mutatedChart !== src,
    mutatedChart === src ? '锚点没命中' : '已构造坏版本');
  if (mutatedChart !== src) {
    const Cmut = loadChart(mutatedChart);
    const html = String(Cmut.ring(42, { size: 90, label: '掌握率' }));
    A('④-2 变异体里 ring 不再有 aria-label（判据有牙齿）', !/aria-label=/.test(html),
      (html.match(/<svg[^>]{0,80}/) || ['(无 svg)'])[0]);
  }
}

console.log('\n──────────────────────────────');
console.log('RESULT=' + (worst ? 'FAIL(' + worst + ')' : 'PASS') + ' 断言=' + (passed + worst));
process.exit(worst ? 1 : 0);
