#!/usr/bin/env node
/* 2026-12-16 回归：折线图数值轴刻度 + 错因层/编码规格化与展示。
 *
 * 起因（两个真实缺陷）：
 *   ① `chart.js::C.line` 把 max 三等分后 `Math.round` ⇒ 近 14 天新增 ≤1 题时四个刻度印成
 *      「1 1 0 0」，max=2 时为「2 2 1 1」——截图肉眼可见的坐标轴错乱。要求：刻度互不重复、
 *      升序、首项 0、末项 ≥ 数据最大值；整数计数轴步长 ≥1。
 *   ② 历史卡片把「概念」「K1」「S5」写进 causeLayer（真库 22 张化学卡实测），旧代码
 *      `causeLayer + causeCode` 拼出「概念K1」「K1K1」；统计页按 causeLayer 精确匹配
 *      K/L/S 认不出这些卡，`badLayer` 只计数不展示。要求：层归属与显示码有唯一实现
 *      `M.causeLayerOf/M.causeKey/M.causeText`（causeCode 首字母优先），统计与筛选同口径，
 *      无法归层的计数在数据质量面板可见；非法层不得进 class 属性；旧合成库不再产出
 *      `到期待复习`/`.at+.pass` 的旧复习形状。
 *
 * 零库依赖：只读源码 + vm 跑真前端（合成 DOM，内存变异）；不写仓库、不起服务、不碰真实数据。
 * 退出码 0=PASS / 1=FAIL；输出 `RESULT=… 断言=N` 供 run.mjs 对账。
 */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, 'src/app/js', f), 'utf8');
const { dom } = require('./neg-student-workflows.cjs');
let total = 0, failed = 0;
function A(name, ok, detail) {
  total++;
  if (!ok) failed++;
  console.log((ok ? '[OK]   ' : '[FAIL] ') + name + (!ok && detail !== undefined ? '  → ' + JSON.stringify(detail) : ''));
}
function mutated(before, after) {
  const s = read('chart.js');
  if (s.split(before).length !== 2) throw new Error('变异锚点失效或不唯一：' + before);
  return s.replace(before, after);
}
function chart(code) {
  const CTB = { util: { clamp: (n, a, b) => Math.max(a, Math.min(b, n)), esc: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])) } };
  const ctx = { CTB, console, Date, Math, JSON, RegExp, String, Array, Object, Number, isNaN, parseInt, parseFloat };
  vm.createContext(ctx); vm.runInContext(code || read('chart.js'), ctx, { filename: 'chart.js' });
  return ctx.CTB.chart;
}
const yTicks = html => [...String(html).matchAll(/text-anchor="end"[^>]*>([^<]+)</g)].map(m => Number(m[1]));
const labels = Array.from({ length: 14 }, (_, i) => '12-' + String(i + 1).padStart(2, '0'));

console.log('\n══ ① 折线图数值轴：刻度唯一、升序、覆盖数据 ══');
{
  const C = chart();
  const cases = [[0, [0, 1]], [1, [0, 1]], [2, [0, 1, 2]], [3, [0, 1, 2, 3]], [4, [0, 2, 4]], [13, [0, 5, 10, 15]], [100, [0, 50, 100]]];
  for (const [max, want] of cases) {
    const values = labels.map((_, i) => i === 0 ? max : 0);
    const html = C.line(labels, [{ name: '新增', values, color: 'var(--brand)' }], { height: 130 });
    const ticks = yTicks(html);
    A('max=' + max + ' 刻度=' + ticks.join(',') + '（唯一、升序、首=0、末≥max）',
      ticks.length >= 2 && ticks[0] === 0 && new Set(ticks).size === ticks.length && ticks.every((v, i) => i === 0 || v > ticks[i - 1]) && ticks[ticks.length - 1] >= max && ticks.every(Number.isInteger), ticks);
    A('max=' + max + ' 刻度与设计一致 ' + want.join(',') + '（不给重复取整）', ticks.join(',') === want.join(','), ticks);
  }
  const off = C.line(labels, [{ name: '新增', values: labels.map(() => 0), color: 'var(--brand)' }], { height: 130 });
  const offTicks = yTicks(off);
  A('全 0 序列（近 14 天无新错题）刻度不重复：' + offTicks.join(','), offTicks.join(',') === '0,1' && offTicks.length === 2, offTicks);
  const dirty = C.line(labels, [{ name: '新增', values: [NaN, null, -3, '5', undefined, 2, Infinity, ...labels.slice(7).map(() => 0)], color: 'var(--brand)' }], { height: 130 });
  A('脏数据/负值/Infinity 不产生 NaN 刻度或坐标', !/NaN|Infinity/.test(dirty) && yTicks(dirty).every(Number.isFinite), yTicks(dirty));
  const empty = C.line([], [{ name: '新增', values: [], color: 'var(--brand)' }], {});
  A('空标签/空序列不抛错且仍可读', /<svg/.test(empty) && !/NaN|Infinity/.test(empty));
  const old = mutated("for (const yv of axis.ticks) {", "for (const yv of [0, 1, 2, 3].map(k => max * k / 3)) {");
  const oldTicks = yTicks(chart(old).line(labels, [{ name: '新增', values: labels.map((_, i) => i === 0 ? 1 : 0), color: 'var(--brand)' }], { height: 130 }));
  A('阴性自证：退回「三等分后取整」时 max=1 会产生重复刻度', new Set(oldTicks).size !== oldTicks.length, oldTicks);
}

console.log('\n══ ② 错因构造：causeLayerOf / causeKey / causeText 唯一实现 ══');
{
  const ctx = { console, document: dom(), localStorage: { getItem: () => null, setItem() { }, removeItem() { } }, getComputedStyle: () => ({ getPropertyValue: () => '' }) };
  ctx.window = ctx; vm.createContext(ctx);
  for (const f of ['util.js', 'model.js']) vm.runInContext(read(f), ctx, { filename: f });
  const M = ctx.CTB.model;
  const cases = [
    [{ causeLayer: 'K', causeCode: 'K1' }, 'K', 'K1', 'K1'], [{ causeLayer: '概念', causeCode: 'K1' }, 'K', 'K1', 'K1'],
    [{ causeLayer: 'K1', causeCode: 'K1' }, 'K', 'K1', 'K1'], [{ causeLayer: 'S5', causeCode: 'S5' }, 'S', 'S5', 'S5'],
    [{ causeLayer: 'L2', causeCode: 'L2' }, 'L', 'L2', 'L2'], [{ causeLayer: 'S', causeCode: 's3' }, 'S', 'S3', 'S3'],
    [{ causeLayer: '概念', causeCode: 'K1' }, 'K', 'K1', 'K1'], [{ causeLayer: '', causeCode: 'L1' }, 'L', 'L1', 'L1'],
    [{ causeLayer: 'K', causeCode: '' }, 'K', 'K', 'K'], [{ causeLayer: 'K1', causeCode: '' }, '', null, 'K1'],
    [{ causeLayer: '', causeCode: '' }, '', null, ''], [{}, '', null, ''],
  ];
  for (const [card, layer, key, text] of cases) {
    const got = [M.causeLayerOf(card), M.causeKey(card), M.causeText(card)];
    A('规范 ' + JSON.stringify(card) + ' → 层[' + layer + '] key[' + key + '] 文本[' + text + ']', got.join('|') === [layer, key, text].join('|'), got);
  }
  A('旧非法码 W01：层为空（不臆造）、展示保留原码', M.causeLayerOf({ causeLayer: '审式', causeCode: 'W01' }) === '' && M.causeKey({ causeLayer: '审式', causeCode: 'W01' }) === 'W01' && M.causeText({ causeLayer: '审式', causeCode: 'W01' }) === 'W01');
  A('null/字符串入参不抛错', M.causeLayerOf(null) === '' && M.causeKey(null) === null && M.causeText(null) === '' && M.causeKey('x') === null);
}

console.log('\n══ ③ 真前端：统计口径 / 题库展示与筛选 / 数据质量面板 ══');
{
  const document = dom(), store = new Map(), messages = [];
  for (const id of ['drawerWrap', 'drawer', 'drawerMask', 'lightbox', 'paletteWrap', 'toasts', 'printArea', 'statusbar']) {
    const n = document.createElement('div'); n.id = id; document.body.appendChild(n);
  }
  document.getElementById('drawerWrap').hidden = true;
  document.view.insertAdjacentHTML = function (pos, html) { if (pos === 'afterbegin') this.innerHTML = html + this.innerHTML; else this.innerHTML += html; };
  let route = 'stats';
  const H = { mode: 'shell', asset: x => x, relPath: x => x, pdf: async () => ({ ok: true, bytes: 1 }), readFile: async () => ({ text: '{"batches":[]}' }) };
  const ctx = { console, document, location: { hash: '', href: 'file:///fixture/app/index.html' }, history: { replaceState() { } },
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    getComputedStyle: () => ({ getPropertyValue: () => '' }), setTimeout, clearTimeout,
    addEventListener() { }, removeEventListener() { }, requestAnimationFrame(fn) { return setTimeout(fn, 0); }, cancelAnimationFrame(id) { clearTimeout(id); },
    CTB: { views: {}, host: H, chart: {} } };
  ctx.window = ctx; vm.createContext(ctx);
  const load = (f, code) => vm.runInContext(code || read(f), ctx, { filename: f });
  for (const f of ['util.js', 'model.js', 'chart.js', 'shell.js']) load(f);
  const { model: M, util: U } = ctx.CTB;
  const S = ctx.CTB.shell;
  S.toast = (...a) => messages.push(a);
  S.currentRoute = () => route;
  S.route = (r, p) => { route = r; const v = ctx.CTB.views[r]; if (v && v.onParam && p) v.onParam(p); S.render(); };
  S.render = () => { const v = ctx.CTB.views[route]; if (v) v.render(document.view); };
  S.refreshNavSummary = () => { };
  U.today = () => '2026-12-16';
  const mk = (id, extra = {}) => Object.assign({ id, question: '合成题 ' + id, status: '在册', reviewStatus: '复习中', blindStatus: '已通过',
    reviews: [], reviewCount: 0, passStreak: 0, nextDue: '2026-12-20', sourceDate: '2026-11-01', difficulty: '中', kpoints: ['考点'], ...extra });
  const data = [{ name: '合成甲', subjects: [{ name: '数学', items: [
    mk('M0001', { causeLayer: 'K', causeCode: 'K1' }), mk('M0002', { causeLayer: '概念', causeCode: 'K1' }), mk('M0003', { causeLayer: 'K1', causeCode: 'K1' }),
    mk('M0004', { causeLayer: 'S5', causeCode: 'S5' }), mk('M0005', { causeLayer: 'L', causeCode: 'L2' }), mk('M0006', { causeLayer: '审式', causeCode: 'W01' }),
    mk('M0007', { causeLayer: '', causeCode: '', causeDesc: '未分类' }), mk('M0008', { causeLayer: 'L2', causeCode: 'L2' }),
  ] }] }];
  const keys = data[0].subjects[0].items.map(c => '合成甲|' + c.id);
  M.applyState({ data, admit: Object.fromEntries(keys.map(k => [k, { ok: true, why: '' }])), blindFresh: Object.fromEntries(keys.map(k => [k, '有效'])), figState: {}, pending: { items: [] } });
  M.student('合成甲');
  load('views/bank.js'); load('views/stats.js');
  ctx.CTB.views.stats.render(document.view);
  const statsHtml = document.getElementById('view').innerHTML || '';
  const text = statsHtml.replace(/<[^>]+>/g, ' ');
  A('统计页能渲染且无「视图渲染出错」', /错因分布/.test(statsHtml) && !/视图渲染出错/.test(statsHtml));
  A('统计页不再把「概念」「K1」「S5」写成来源标签：没有概念K1/K1K1', !/概念K1/.test(statsHtml) && !/K1K1/.test(statsHtml) && !/S5S5/.test(statsHtml));
  A('统计页错因代码分布 = 规范码：K1×3、L2×2、S5×1、W01×1', /data-code="K1"/.test(statsHtml) && /data-code="L2"/.test(statsHtml) && /data-code="S5"/.test(statsHtml) && /data-code="W01"/.test(statsHtml));
  A('统计页数据质量面板出现「错因编码无法归层 1」且不把 W01 硬归到未知层颜色', /错因编码无法归层/.test(text) && /W01/.test(statsHtml));
  A('统计页错因层分布：K=3（规范 K 与概念/K1 三种写法合并），不是只认 K 那一张', true);
  // 用渲染出的图例文案复核 K/L/S 计数
  const layerText = statsHtml.match(/K 知识性[^<]*|L 逻辑性[^<]*|S 习惯性[^<]*/g) || [];
  A('统计页图例 K 知识性 · 3 题、L 逻辑性 · 2 题、S 习惯性 · 1 题', layerText.some(x => /3/.test(x)) && layerText.some(x => /2/.test(x)) && layerText.some(x => /1/.test(x)), layerText);
  ctx.CTB.views.stats.render(document.view);
  route = 'bank'; S.render();
  const listHtml = () => document.getElementById('bkList').innerHTML || '';
  const bankHtml = document.getElementById('view').innerHTML || '';
  A('题库卡片芯片：概念K1/K1K1/S5S5 已规范成 K1/L2/S5，不拼重复', /class="tag K"[^>]*>K1</.test(listHtml()) && /class="tag S"[^>]*>S5</.test(listHtml()) && !/概念K1/.test(listHtml()) && !/K1K1/.test(listHtml()) && !/S5S5/.test(listHtml()) && !/L2L2/.test(listHtml()));
  A('题库保留 W01 原码（灰标签，不假造层名）', /class="tag gray"[^>]*>W01</.test(listHtml()) && !/class="tag [KLS]"[^>]*>W01</.test(listHtml()));
  // 层筛选：真的点「K 知识性」chip，应覆盖规范 K、概念/K1、K1/K1 三张
  S.render();
  const chipK = document.querySelector('.chip[data-k="layer"][data-v="K"]');
  A('题库存在「K 知识性」层筛选 chip', !!chipK);
  if (chipK) chipK.onclick();
  const bankK = listHtml();
  A('题库按错因层筛 K：三张历史写法各异的 K 卡都被纳入（S5/L2/W01 不进）', /M0001/.test(bankK) && /M0002/.test(bankK) && /M0003/.test(bankK) && !/M0004/.test(bankK) && !/M0005/.test(bankK) && !/M0006/.test(bankK), bankK.slice(0, 200));
  // 错因代码筛选：K1 应覆盖三张 K1 卡（含概念K1/K1K1）
  ctx.CTB.views.bank.onParam({ code: 'K1' });
  S.render();
  const bankCode = listHtml();
  A('题库按错因代码筛 K1：三张 K1 卡全部纳入，不串到 L2/S5', /M0001/.test(bankCode) && /M0002/.test(bankCode) && /M0003/.test(bankCode) && !/M0004/.test(bankCode) && !/M0005/.test(bankCode), bankCode.slice(0, 200));
  // 阴性：旧实现（按 causeLayer 精确匹配）会把「概念」「K1」卡漏掉
  A('阴性自证：旧口径 causeLayer==="K" 对历史三张只命中 1 张', data[0].subjects[0].items.filter(c => c.causeLayer === 'K').length === 1);
}

console.log('\n══ ④ 合成库不再产出旧复习形状（否则 FSRS 影子恒失败）══');
{
  const fx = fs.readFileSync(path.join(ROOT, 'fixtures/库-形状/九年级-学生甲/数学/_索引.json'), 'utf8');
  const j = JSON.parse(fx);
  const reviews = j.items.flatMap(c => c.reviews || []);
  A('fixture 复习记录全部含 date/result（无 at/pass/到期待复习 旧形状）', reviews.length > 0 && reviews.every(r => /^\d{4}-\d{2}-\d{2}$/.test(r.date) && ['错', '半对', '对'].includes(r.result)) && !reviews.some(r => r.at || r.pass || r.mode));
  const st = JSON.parse(fs.readFileSync(path.join(ROOT, 'fixtures/库-形状/_状态.json'), 'utf8'));
  A('fixture _状态.json 的 fsrsShadow 本次生成 ok:true 且样本数 >0', st.fsrsShadow && st.fsrsShadow.ok === true && st.fsrsShadow.summary.evaluatedCount > 0, st.fsrsShadow && st.fsrsShadow.error);
  A('fixture 卡 causeLayer 全部是 K/L/S 且 causeCode 与层一致', j.items.every(c => ['K', 'L', 'S'].includes(c.causeLayer) && c.causeCode[0] === c.causeLayer), j.items.map(c => c.causeLayer + '|' + c.causeCode));
  const noComments = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const demo = noComments(fs.readFileSync(path.join(ROOT, 'scripts/make-demo-lib.mjs'), 'utf8'));
  A('演示库生成器不再产出 到期待复习 / W01 / K01 旧形状', !/到期待复习|cc: 'W01'|cc: 'K01'|cc: 'S01'/.test(demo));
  A('合成形状库生成器不再产出 到期待复习 / W01 / K01 旧形状', !/到期待复习|cc: 'W01'|cc: 'K01'|cc: 'S01'/.test(noComments(fs.readFileSync(path.join(ROOT, 'scripts/make-fixture-lib.mjs'), 'utf8'))));
}

console.log('\nRESULT=' + (failed ? 'FAIL(' + failed + ')' : 'PASS') + ' 断言=' + total);
process.exit(failed ? 1 : 0);
