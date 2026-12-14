#!/usr/bin/env node
/**
 * 复习计数同池回归：总览/侧栏曾报到期 46，复习流只有 14。
 * VM 加载真实前端源码，只替换 DOM、localStorage、热力图和宿主通道。
 * 所有卡片均在内存合成；不加载测试环境、不读取用户库、不起浏览器/服务端。
 * 阴性对照只修改 VM 的源码字符串，磁盘源码零变异。
 * 用法：node tests/neg-review-counts.cjs
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const FILES = ['util.js', 'model.js', 'shell.js', 'views/dash.js', 'views/review.js'];
const SOURCE = Object.fromEntries(FILES.map(f => [f, fs.readFileSync(path.join(ROOT, 'src', 'app', 'js', f), 'utf8')]));
const TODAY = '2026-11-30';
let asserts = 0, fails = 0;
function A(name, ok, detail) {
  asserts++;
  if (!ok) fails++;
  console.log((ok ? '[OK]   ' : '[FAIL] ') + name + (detail === undefined ? '' : ' → ' + detail));
}
const plain = html => String(html).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const keys = list => Array.from(list, x => x.key);

/* 仅提供渲染/绑定需要的 DOM 接口；计数只从真实模板 HTML 读取，不从桩里伪造。 */
function makeEnv(overrides = {}) {
  const nodes = {}, storage = new Map(), errors = [];
  function element(attrs = '', html = '') {
    const attrsOf = {};
    for (const m of attrs.matchAll(/([\w-]+)="([^"]*)"/g)) attrsOf[m[1]] = m[2];
    const el = {
      dataset: {}, style: {}, hidden: false, checked: /\bchecked\b/.test(attrs), value: attrsOf.value || '',
      classList: { toggle() {}, add() {}, remove() {} }, _html: html, _queries: new Map(),
      addEventListener() {}, removeEventListener() {}, appendChild() {}, insertBefore() {},
      setAttribute(k, v) { this[k] = v; }, removeAttribute(k) { delete this[k]; },
      querySelector() { return null; },
      querySelectorAll(selector) {
        if (this._queries.has(selector)) return this._queries.get(selector);
        if (selector.startsWith('#')) {
          const m = /^#([\w-]+)\s+(.+)$/.exec(selector);
          return m && nodes[m[1]] ? nodes[m[1]].querySelectorAll(m[2]) : [];
        }
        const out = [];
        for (const m of this._html.matchAll(/<([\w-]+)\b([^>]*)>/g)) {
          const a = m[2];
          const match = selector === 'button' ? m[1] === 'button'
            : selector === '[data-a]' ? /\bdata-a="/.test(a)
            : selector === '[data-anchor]' ? /\bdata-anchor="/.test(a)
            : selector === '.kpi' ? /class="[^"]*\bkpi\b/.test(a)
            : selector === '.chip' ? /class="[^"]*\bchip\b/.test(a)
            : selector === '.nav-item[data-r]' ? /\bdata-r="/.test(a) : false;
          if (!match) continue;
          const id = /\bid="([^"]+)"/.exec(a);
          out.push(id && nodes[id[1]] ? nodes[id[1]] : element(a));
        }
        this._queries.set(selector, out);
        return out;
      },
    };
    for (const [k, v] of Object.entries(attrsOf)) {
      if (k.startsWith('data-')) el.dataset[k.slice(5)] = v;
      else el[k] = v;
    }
    Object.defineProperty(el, 'innerHTML', {
      get() { return this._html; },
      set(value) {
        this._html = String(value);
        this._queries.clear();
        for (const m of this._html.matchAll(/<([\w-]+)\b([^>]*\bid="([^"]+)"[^>]*)>/g)) {
          const start = m.index + m[0].length;
          const end = this._html.indexOf('</' + m[1] + '>', start);
          nodes[m[3]] = element(m[2], end < 0 ? '' : this._html.slice(start, end));
        }
      },
    });
    return el;
  }
  for (const id of ['sidebar', 'topbar', 'view', 'statusbar', 'dataHealthBanner']) nodes[id] = element('id="' + id + '"');
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : [TODAY + 'T12:00:00'])); }
    static now() { return new FixedDate().getTime(); }
  }
  const ctx = {
    CTB: { host: { mode: 'shell', root: 'https://fixture.invalid/' }, chart: { heatmap: () => '' } },
    Date: FixedDate, URL,
    console: { log() {}, warn() {}, error(e) { errors.push(String(e && e.stack || e)); } },
    localStorage: {
      getItem: key => storage.has(key) ? storage.get(key) : null,
      setItem: (key, val) => storage.set(key, String(val)), removeItem: key => storage.delete(key),
    },
    document: {
      documentElement: element(), body: element(),
      getElementById: id => nodes[id] || null,
      querySelector: () => null,
      querySelectorAll: sel => sel === '.nav-item[data-r]' ? nodes.sidebar.querySelectorAll(sel) : [],
      createElement: () => element(), addEventListener() {}, removeEventListener() {},
    },
    location: { hash: '#dash', href: 'https://fixture.invalid/' },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout,
  };
  ctx.history = { replaceState: (_a, _b, hash) => { ctx.location.hash = hash; } };
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const file of FILES) vm.runInContext(overrides[file] || SOURCE[file], ctx, { filename: file, timeout: 2000 });
  return { ...ctx.CTB, nodes, errors, storage };
}

function card(id, extra = {}) {
  return { id, status: '在册', reviewStatus: '未复习', reviewCount: 0, passStreak: 0,
    nextDue: '', sourceDate: '2026-11-01', blindStatus: '已通过', reviews: [], ...extra };
}
function state(groups) {
  const admit = {};
  const blindFresh = {};
  for (const [kid, items] of Object.entries(groups)) for (const c of items) {
    admit[kid + '|' + c.id] = { ok: !c.reject, why: c.reject ? '合成准入拒绝' : '' };
    blindFresh[kid + '|' + c.id] = c.reject ? '待双路' : '有效';
  }
  return { data: Object.entries(groups).map(([name, items]) => ({ name, subjects: [{ name: '数学', items }] })),
    admit, blindFresh, figState: {}, pending: { items: [] } };
}
function multiSubjectState() {
  const subjects = [
    { name: '数学', items: [
      card('MD1', { nextDue: TODAY, reviewCount: 1 }),
      card('MM1', { passStreak: 2 }), card('MM2', { reviewStatus: '已掌握' }),
      card('MA1', { status: '已归档' }), card('MB1', { reject: true }),
    ] },
    { name: '英语', items: [
      card('EM1', { passStreak: 2 }), card('EM2', { passStreak: 2 }), card('EM3', { passStreak: 2 }),
      card('EM4', { passStreak: 2 }), card('EM5', { passStreak: 2 }), card('EM6', { passStreak: 2 }), card('EM7', { passStreak: 2 }),
      card('EA1', { status: '已归档' }), card('EA2', { status: '已归档' }), card('EA3', { status: '已归档' }), card('EA4', { status: '已归档' }),
      card('EB1', { reject: true }), card('EB2', { reject: true }), card('EB3', { reject: true }),
    ] },
  ];
  const admit = {};
  const blindFresh = {};
  for (const subject of subjects) for (const c of subject.items) {
    admit['多学科学生|' + c.id] = { ok: !c.reject, why: c.reject ? '合成准入拒绝' : '' };
    blindFresh['多学科学生|' + c.id] = c.reject ? '待双路' : '有效';
  }
  return { data: [{ name: '多学科学生', subjects }], admit, blindFresh, figState: {}, pending: { items: [] } };
}
function mixedState() {
  return state({
    测试甲: [
      card('D1', { nextDue: TODAY, reviewCount: 1 }),
      card('D2', { nextDue: '2026-11-28' }),
      card('F1', { nextDue: '2026-12-01', reviewCount: 1 }),
      card('N1'), card('N2', { reviewCount: 2 }),
      card('F2', { nextDue: '2026-12-01' }),
      card('I1', { nextDue: '2026-13-01' }),
      card('M1', { passStreak: 2, reviewCount: 2, nextDue: '2026-01-01' }),
      card('M2', { reviewStatus: '已掌握', nextDue: TODAY }),
      card('A1', { status: '已归档', reviewStatus: '已掌握', passStreak: 3, reject: true, nextDue: TODAY }),
      card('A2', { reviewStatus: '已归档', nextDue: TODAY }),
      card('G1', { reject: true, nextDue: TODAY }), card('G2', { reject: true }),
      card('O1', { status: '待核', nextDue: TODAY }),
    ],
    测试乙: [card('D1', { reject: true, nextDue: TODAY }), card('D3', { nextDue: '2026-11-29', reviewCount: 1 }),
      card('N1'), card('A3', { status: '已归档', passStreak: 2 })],
    空学生: [],
  });
}
const PREFIX = (kid, ids) => ids.map(id => kid + '|' + id);
const EXPECT_A = {
  cards: PREFIX('测试甲', ['D1', 'D2', 'F1', 'N1', 'N2', 'F2', 'I1']),
  due: PREFIX('测试甲', ['D1', 'D2']), unrev: PREFIX('测试甲', ['N1', 'F2', 'I1']),
  mastered: PREFIX('测试甲', ['M1', 'M2']), archived: PREFIX('测试甲', ['A1', 'A2']),
  blocked: PREFIX('测试甲', ['G1', 'G2', 'O1']),
};
const EXPECT_B = {
  cards: PREFIX('测试乙', ['D3', 'N1']), due: PREFIX('测试乙', ['D3']), unrev: PREFIX('测试乙', ['N1']),
  mastered: [], archived: PREFIX('测试乙', ['A3']), blocked: PREFIX('测试乙', ['D1']),
};
const EXPECT_ALL = Object.fromEntries(Object.keys(EXPECT_A).map(k => [k, EXPECT_A[k].concat(EXPECT_B[k])]));
function poolProblems(M, expected) {
  const pool = M.reviewPool(), all = M.cardsOf(), problems = [];
  for (const [key, value] of Object.entries(expected)) {
    if (!Array.isArray(pool[key]) || !same(keys(pool[key]), value)) problems.push(key + '=' + JSON.stringify(keys(pool[key] || [])));
  }
  const partition = [...pool.cards, ...pool.mastered, ...pool.archived, ...pool.blocked];
  if (partition.length !== all.length || new Set(partition).size !== all.length || !partition.every(x => all.includes(x))) problems.push('分类不互斥/不保留原包装对象');
  if (!pool.due.concat(pool.unrev).every(x => pool.cards.includes(x)) || pool.due.some(x => pool.unrev.includes(x))) problems.push('到期与未复习池不互斥或不在可练池');
  return problems;
}
function checkPool(env, name, expected) {
  const before = JSON.stringify(env.model.state), order = env.model.cards.slice(), pool = env.model.reviewPool();
  for (const [key, value] of Object.entries(expected)) A(name + ' · ' + key + ' 精确键集', same(keys(pool[key]), value), keys(pool[key]).join(','));
  A(name + ' · 分类互斥、子池同源、保留原包装对象', poolProblems(env.model, expected).length === 0);
  A(name + ' · 不改状态或输入次序', before === JSON.stringify(env.model.state) && order.every((x, i) => x === env.model.cards[i]));
}
function dashDue(html) {
  const hit = /class="kpi-n num">(\d+)<\/span><span class="kpi-l">到期待复习/.exec(html);
  return hit ? +hit[1] : null;
}
function sideDue(html) {
  const button = /<button\b[^>]*data-r="review"[^>]*>([\s\S]*?)<\/button>/.exec(html);
  if (!button) return null;
  const badge = /class="nav-badge[^"]*">(\d+)/.exec(button[1]);
  return badge ? +badge[1] : 0;
}
function optionCount(html, src) {
  const hit = new RegExp('<button[^>]*data-v="' + src + '"[^>]*>[\\s\\S]*?<span class="cnt">(\\d+)</span></button>').exec(html);
  return hit ? +hit[1] : null;
}
function warningCount(html) {
  const hit = /class="small rv-warn">([\s\S]*?)<\/div>/.exec(html);
  if (!hit) return 0;
  const n = /class="num">(\d+)<\/b>/.exec(hit[1]);
  return n ? +n[1] : null;
}
function renderReview(env, queue = 'due') {
  env.model.session = null;
  env.shell.route('review', { queue });
  return env.nodes.view.innerHTML;
}
function checkViews(env, name, expected) {
  const { model: M, shell: S, nodes } = env;
  const due = expected.due.length;
  S.route('dash');
  A(name + ' · 首页 KPI = 同池到期数', dashDue(nodes.view.innerHTML) === due, dashDue(nodes.view.innerHTML));
  A(name + ' · 侧栏角标 = 同池到期数', sideDue(nodes.sidebar.innerHTML) === due, sideDue(nodes.sidebar.innerHTML));
  const cta = /data-a="revDue"[^>]*>[^<]*到期 (\d+)/.exec(nodes.view.innerHTML);
  A(name + ' · 首页复习按钮数或零到期入口正确', due ? !!cta && +cta[1] === due : !cta && /data-a="revPick"/.test(nodes.view.innerHTML));
  const html = renderReview(env);
  for (const [source, n] of [['due', due], ['all', expected.unrev.length], ['random', expected.cards.length]]) {
    A(name + ' · 复习题源 ' + source + ' = 同池', optionCount(html, source) === n, optionCount(html, source));
  }
  A(name + ' · 只有真实拒绝进入警示', warningCount(html) === expected.blocked.length, warningCount(html));
  A(name + ' · 不把正常退出写成门禁全拦', !/题全部被门禁挡|题被门禁挡在复习流外|data-a="bankBlind"/.test(html));
  A(name + ' · 真实前端渲染无异常', env.errors.length === 0 && !/视图渲染出错|界面外壳渲染出错/.test(nodes.view.innerHTML), env.errors.join(';'));
  if (due) {
    S.route('dash');
    const button = nodes.view.querySelectorAll('[data-a]').find(x => x.dataset.a === 'revDue');
    button.onclick({ preventDefault() {} });
    const entry = /class="num">(\d+)<\/b> 题进场/.exec(nodes.view.innerHTML);
    A(name + ' · 点击真实首页 CTA 进入同一到期池', S.currentRoute() === 'review' && !!entry && +entry[1] === Math.min(due, 15));
    nodes.rvIle.checked = false;
    nodes.rvStart.onclick();
    A(name + ' · 开始按钮建立的队列来自到期池', same(keys(M.session.queue).sort(), expected.due.slice().sort()) && env.errors.length === 0 && !/视图渲染出错/.test(nodes.view.innerHTML));
    M.session = null;
  }
  return html;
}
function regressionState() {
  const items = Array.from({ length: 14 }, (_, i) => card('D' + i, { nextDue: TODAY, reviewCount: 1 }));
  for (let i = 0; i < 115; i++) items.push(card('M' + i, { passStreak: 2, reviewCount: 2, nextDue: i < 32 ? TODAY : '' }));
  for (let i = 0; i < 6; i++) items.push(card('A' + i, i % 2 ? { reviewStatus: '已归档' } : { status: '已归档' }));
  return state({ 回归学生: items });
}
function replaceOne(file, old, next) {
  const source = SOURCE[file];
  if (source.split(old).length !== 2) throw new Error('变异锚点不是唯一命中：' + file + ' / ' + old);
  return source.replace(old, next);
}

try {
  console.log('== 合成卡分类与学生隔离（固定今天 ' + TODAY + '）==');
  const env = makeEnv();
  env.model.applyState(mixedState());
  A('固定日期使用真实日期工具', env.util.today() === TODAY);
  for (const [kid, expected] of [['测试甲', EXPECT_A], ['测试乙', EXPECT_B], ['全部', EXPECT_ALL]]) {
    env.model.student(kid);
    checkPool(env, kid, expected);
    checkViews(env, kid, expected);
  }
  env.model.student('测试甲');
  const byId = id => env.model.cardsOf().find(x => x.card.id === id);
  A('今日到期/逾期/未来/无日期/非法日期沿用真实 dueInfo', same(['D1', 'D2', 'F1', 'N1', 'I1'].map(id => env.model.dueInfo(byId(id)).code), ['due', 'due', 'future', 'new', 'baddate']));
  A('到期的零复习记录不重复进入未复习池', !env.model.reviewPool().unrev.includes(byId('D2')));
  A('历史在册 + reviewStatus已归档优先退出，即使canGroup自身放行', env.model.canGroup(byId('A2')) && env.model.reviewPool().archived.includes(byId('A2')) && !env.model.reviewPool().cards.includes(byId('A2')));
  A('归档优先于已掌握与准入拒绝，不能重复报错', env.model.reviewPool().archived.includes(byId('A1')) && !env.model.reviewPool().mastered.includes(byId('A1')) && !env.model.reviewPool().blocked.includes(byId('A1')));
  const subset = Object.freeze([byId('A2'), byId('D2'), byId('M1'), byId('G1'), byId('N1')]);
  const scoped = env.model.reviewPool(subset);
  A('显式子集不扩回全库且保留传入次序', same(keys(scoped.cards), PREFIX('测试甲', ['D2', 'N1'])) && scoped.archived[0] === subset[0] && scoped.mastered[0] === subset[2] && scoped.blocked[0] === subset[3]);
  A('显式空数组产生全空池', Object.values(env.model.reviewPool([])).every(list => list.length === 0));
  env.model.student('空学生');
  const zero = Object.fromEntries(Object.keys(EXPECT_A).map(k => [k, []]));
  checkPool(env, '空学生', zero);
  const emptyHtml = checkViews(env, '空学生', zero);
  A('空学生保留真实空库文案', /这个范围还没有题/.test(emptyHtml) && !/正常状态|rv-warn/.test(emptyHtml));

  console.log('\n== 多学科筛选下的正常退出/暂不可练说明范围 ==');
  const multi = makeEnv();
  multi.model.applyState(multiSubjectState());
  multi.model.student('多学科学生');
  renderReview(multi);
  const englishChip = multi.nodes.rvSj.querySelectorAll('.chip').find(x => x.dataset.v === '英语');
  A('多学科合成样本已能选择英语', !!englishChip && typeof englishChip.onclick === 'function');
  englishChip.onclick();
  const englishHtml = multi.nodes.view.innerHTML;
  A('筛选英语后说明只统计英语的 7 已掌握、4 已归档、3 暂不可练',
    /已掌握\s*7\s*题、已归档\s*4\s*题/.test(plain(englishHtml)) && warningCount(englishHtml) === 3 && !/已掌握\s*2\s*题/.test(plain(englishHtml)), plain(englishHtml).match(/已掌握[^。]*/) && plain(englishHtml).match(/暂不可练[^。]*/));
  const mathChip = multi.nodes.rvSj.querySelectorAll('.chip').find(x => x.dataset.v === '数学');
  mathChip.onclick();
  const mathHtml = multi.nodes.view.innerHTML;
  A('切回数学后说明只统计数学的 2 已掌握、1 已归档、1 暂不可练',
    /已掌握\s*2\s*题、已归档\s*1\s*题/.test(plain(mathHtml)) && warningCount(mathHtml) === 1 && !/已掌握\s*7\s*题/.test(plain(mathHtml)), plain(mathHtml).match(/已掌握[^。]*/) && plain(mathHtml).match(/暂不可练[^。]*/));

  console.log('\n== 46/14 与 121 正常退出的合成复现 ==');
  const regression = makeEnv();
  regression.model.applyState(regressionState());
  const rp = regression.model.reviewPool();
  const regressionExpected = {
    cards: PREFIX('回归学生', Array.from({ length: 14 }, (_, i) => 'D' + i)),
    due: PREFIX('回归学生', Array.from({ length: 14 }, (_, i) => 'D' + i)), unrev: [],
    mastered: PREFIX('回归学生', Array.from({ length: 115 }, (_, i) => 'M' + i)),
    archived: PREFIX('回归学生', Array.from({ length: 6 }, (_, i) => 'A' + i)), blocked: [],
  };
  A('合成事故原始到期 46，准入复习池 14', regression.model.cardsOf().filter(x => regression.model.dueInfo(x.card).code === 'due').length === 46 && rp.due.length === 14);
  A('121 = 115 已掌握 + 6 已归档，真实拒绝 0', rp.mastered.length === 115 && rp.archived.length === 6 && rp.blocked.length === 0);
  const html121 = checkViews(regression, '46/14 复现', regressionExpected);
  A('真实渲染准确说明 115/6 正常退出', /已掌握 115 题、已归档 6 题，不进入常规复习（正常状态）/.test(plain(html121)), plain(html121).match(/已掌握[^。]+/)?.[0]);
  A('121 不产生错误警示或错误门禁筛选入口', warningCount(html121) === 0 && !/被门禁挡|bankBlind|rv-warn/.test(html121));

  for (const [label, items, expectedLabel] of [
    ['全已掌握', [card('M1', { passStreak: 2, nextDue: TODAY }), card('M2', { reviewStatus: '已掌握', reject: true })], '已掌握 2 题'],
    ['全已归档', [card('A1', { status: '已归档', passStreak: 2 }), card('A2', { reviewStatus: '已归档', nextDue: TODAY })], '已归档 2 题'],
    ['全准入拒绝', [card('G1', { reject: true, nextDue: TODAY })], '暂不可练'],
  ]) {
    const e = makeEnv();
    e.model.applyState(state({ 边界学生: items }));
    const p = e.model.reviewPool(), html = renderReview(e);
    A(label + ' · 无可练/到期题且空态不报故障', !p.cards.length && !p.due.length && /这个范围暂时没有可练的题/.test(html) && !/全部被门禁挡/.test(html));
    A(label + ' · 分类说明与真实警示数正确', plain(html).includes(expectedLabel) && warningCount(html) === p.blocked.length && (label === '全准入拒绝' || !/rv-warn/.test(html)));
    A(label + ' · 页面不提供开始按钮', !/id="rvStart"/.test(html) && e.errors.length === 0);
  }

  console.log('\n== 内存源码变异：必须抓住旧行为（不修改磁盘）==');
  for (const file of ['views/dash.js', 'shell.js']) {
    const mutated = file === 'shell.js'
      ? replaceOne(file, 'return M.reviewPool().due.length;', "return M.cardsOf().filter(x => M.dueInfo(x.card).code === 'due').length;")
      : replaceOne(file, 'const due = pool.due.length;', "const due = cards.filter(x => M.dueInfo(x.card).code === 'due').length;");
    const e = makeEnv({ [file]: mutated });
    e.model.applyState(regressionState());
    e.shell.route('dash');
    const count = file === 'shell.js' ? sideDue(e.nodes.sidebar.innerHTML) : dashDue(e.nodes.view.innerHTML);
    A('阴性 · ' + file + ' 旧计数被同池断言抓住', count === 46 && count !== e.model.reviewPool().due.length && e.errors.length === 0, '旧计数=' + count + '，期望=14');
  }
  const modelMutations = [
    ['漏分类已掌握', 'if (M.mastered(c)) { pool.mastered.push(x); continue; }', ''],
    ['漏排 reviewStatus-only 归档', "if (c.status === '已归档' || c.reviewStatus === '已归档') { pool.archived.push(x); continue; }", "if (c.status === '已归档') { pool.archived.push(x); continue; }"],
    ['跳过准入拒绝', 'if (!M.canGroup(c)) { pool.blocked.push(x); continue; }', ''],
    ['到期与未复习重复入池', 'else if (!c.reviewCount) pool.unrev.push(x);', 'if (!c.reviewCount) pool.unrev.push(x);'],
    ['裸卡代替包装对象', 'pool.cards.push(x);', 'pool.cards.push(c);'],
  ];
  for (const [name, old, next] of modelMutations) {
    const e = makeEnv({ 'model.js': replaceOne('model.js', old, next) });
    e.model.applyState(mixedState());
    e.model.student('全部');
    const problems = poolProblems(e.model, EXPECT_ALL);
    A('阴性 · ' + name + ' 被同一池契约抓住', problems.length > 0 && e.errors.length === 0, problems.join(';'));
  }
  const reopenedMastered = replaceOne('model.js', 'if (M.mastered(c)) { pool.mastered.push(x); continue; }', '')
    .replace('if (M.mastered(c)) return false;', '');
  const reopenedEnv = makeEnv({ 'model.js': reopenedMastered });
  reopenedEnv.model.applyState(regressionState());
  const reopenedPool = reopenedEnv.model.reviewPool();
  A('阴性 · 已掌握重新入池导致 46 被到期与分类契约抓住', reopenedPool.due.length === 46 && poolProblems(reopenedEnv.model, regressionExpected).length > 0);
  const warningMutant = SOURCE['views/review.js'].replaceAll('scope.blocked.length', '(all.length - cards.length)');
  A('正常退出误当拦截变异锚点确实命中', warningMutant !== SOURCE['views/review.js']);
  const warningEnv = makeEnv({ 'views/review.js': warningMutant });
  warningEnv.model.applyState(regressionState());
  const warningHtml = renderReview(warningEnv);
  A('阴性 · 把 121 正常退出当拦截被同一警示断言抓住', warningCount(warningHtml) === 121 && warningCount(warningHtml) !== warningEnv.model.reviewPool().blocked.length && warningEnv.errors.length === 0);
  A('所有源码变异只存内存、磁盘源码逐字未变', FILES.every(f => SOURCE[f] === fs.readFileSync(path.join(ROOT, 'src', 'app', 'js', f), 'utf8')));
} catch (e) {
  A('用例必须完成全部场景（异常不能算阴性对照成功）', false, e && e.stack || String(e));
}
console.log('\nRESULT=' + (fails ? 'FAIL' : 'PASS') + ' 断言=' + asserts + ' 失败=' + fails);
process.exitCode = fails ? 1 : 0;
