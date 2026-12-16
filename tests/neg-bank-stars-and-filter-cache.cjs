#!/usr/bin/env node
/* 真模型、题库和总览 + 合成 DOM。卡、存储、日期和变异都在内存，不物化测试库。 */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const { dom } = require('./neg-student-workflows.cjs');
const read = file => fs.readFileSync(path.join(__dirname, '../src/app/js', file), 'utf8');
const bankSource = read('views/bank.js'), dashSource = read('views/dash.js');
const STAR = 'ctb2.starred';
let total = 0, failed = 0;
function A(name, ok, detail) {
  total++; if (!ok) failed++;
  console.log((ok ? '[OK] ' : '[FAIL] ') + name + (ok || !detail ? '' : ' → ' + JSON.stringify(detail)));
}
function mutate(source, before, after) {
  if (source.split(before).length !== 2 || before === after) throw new Error('变异锚点失效或不唯一：' + before);
  return source.replace(before, after);
}
function mutatePattern(source, pattern, after) {
  if ([...source.matchAll(pattern)].length !== 1) throw new Error('正则变异锚点失效或不唯一：' + pattern);
  const out = source.replace(pattern, after);
  if (out === source) throw new Error('正则变异未产生源码差异：' + pattern);
  return out;
}

function roster(collision = false) {
  const card = (id, topic, nextDue) => ({ id, question: '合成题 ' + topic, kpoints: [topic], nextDue,
    sourceDate: '2030-01-01', status: '在册', blindStatus: '已通过', reviews: [], reviewCount: 0 });
  const math = { name: '数学', items: [card('M0001', '余数', '2030-01-01'), card('M0002', '几何', '2030-01-02')] };
  const subjects = [math];
  if (collision) subjects.push({ name: '英语', items: [card('M0001', '语法')] });
  return [{ name: '学生甲', subjects }, { name: '学生乙', subjects: [{ name: '数学', items: [card('M0001', '方程')] }] }];
}

function boot({ bank = bankSource, dash = dashSource, data = roster(), store = new Map(), filters } = {}) {
  const document = dom(), messages = [], events = {}, io = { fault: '', writes: 0 };
  if (filters) store.set('ctb2.filters', JSON.stringify(filters));
  const localStorage = {
    getItem(k) {
      if (k === STAR && (io.fault === 'read' || (io.fault === 'readback' && io.writes))) throw new Error('合成读取失败');
      return store.get(k) ?? null;
    },
    setItem(k, v) {
      if (k === STAR) {
        io.writes++;
        if (io.fault === 'write') throw new Error('合成配额不足');
        if (io.fault === 'drop') return; // setItem 没有抛错，读回的却还是旧值
      }
      store.set(k, String(v));
    },
    removeItem: k => store.delete(k),
  };
  let route = 'bank';
  const views = {}, S = {
    toast: (...args) => messages.push(args), refreshSub() {}, currentRoute: () => route,
    render: () => views[route].render(document.view),
    route(name, param) { route = name; if (param) views[name].onParam(param); S.render(); },
  };
  const ctx = { console, document, localStorage, addEventListener: (type, fn) => { events[type] = fn; },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    CTB: { views, shell: S, host: {}, chart: { heatmap: () => '' } } };
  ctx.window = ctx; vm.createContext(ctx);
  const load = (file, code) => vm.runInContext(code, ctx, { filename: file, timeout: 3000 });
  for (const f of ['util.js', 'model.js']) load(f, read(f));
  const { model: M, util: U } = ctx.CTB;
  U.today = () => '2030-01-01'; U.debounce = fn => fn;
  const keys = data.flatMap(k => k.subjects.flatMap(s => s.items.map(c => k.name + '|' + c.id)));
  M.applyState({ data, pending: { items: [] }, figState: {}, admit: Object.fromEntries(keys.map(k => [k, { ok: true }])),
    blindFresh: Object.fromEntries(keys.map(k => [k, '有效'])) });
  load('bank.js', bank); load('dash.js', dash);
  const $ = id => document.getElementById(id), find = selector => document.querySelector(selector);
  return { M, U, S, V: views.bank, store, io, messages, $, find, storage: key => events.storage({ key }),
    rows: () => document.querySelectorAll('#bkList .lrow'), delegate: target => $('bkList').onclick({ target }) };
}

// 同学科同号、同学生同号、同学生同学科分别只差一维，不能用模型的「学生|编号」代替重点键。
const marks = e => e.M.cards.map(x => Number(e.V.isStarred(x))).join('');
function starOne(bank) {
  const e = boot({ bank, data: roster(true) });
  e.S.render(); e.delegate(e.find('[data-star]'));
  return e;
}
function testStars() {
  const e = starOne(bankSource);
  A('重点隔离学生、学科及卡号，行按钮即时更新', marks(e) === '1000' && e.find('[data-star]').getAttribute('aria-pressed') === 'true');
  const again = boot({ store: e.store, data: roster(true) });
  A('换 VM 后从同一份本机存储恢复，卡对象重建仍能认出', marks(again) === '1000');
  A('取消重点后重新装载不再出现', again.V.toggleStar(again.M.cards[0]) === false && marks(boot({ store: e.store, data: roster(true) })) === '0000');
  for (const [omit, tuple, leak] of [['学生', 'x.subject, x.card.id', '1001'], ['学科', 'x.kid, x.card.id', '1010'], ['卡号', 'x.kid, x.subject', '1100']]) {
    const bad = mutate(bankSource, '[x.kid, x.subject, x.card.id]', '[' + tuple + ']');
    A('阴性：重点键漏掉' + omit + '会串卡', marks(starOne(bad)) === leak);
  }
}

function attempt(bank, fault, raw) {
  const store = new Map(); if (raw !== undefined) store.set(STAR, raw);
  const e = boot({ bank, store }); e.S.render(); e.io.fault = fault;
  e.delegate(e.find('[data-star]'));
  const button = e.find('[data-star]');
  return { marked: e.V.isStarred(e.M.cards[0]), pressed: button.getAttribute('aria-pressed'), glyph: button.textContent,
    warned: e.messages.some(([msg, level]) => level === 'bad' && /重点(?:未能保存|状态未能确认)/.test(msg)), writes: e.io.writes, raw: store.get(STAR) };
}
const rejected = r => r.warned && !r.marked && r.pressed === 'false' && r.glyph === '☆';
function testStorage() {
  for (const [fault, label] of [['read', '写前读取失败'], ['write', '写入抛错'], ['drop', '写入被吞'], ['readback', '写后读回抛错']]) {
    const r = attempt(bankSource, fault);
    // 读回抛错时底层可能已写入，只能断言界面和内存都没有报告成功。
    A(label + '均报错且不点亮重点', rejected(r) && r.writes === (fault === 'read' ? 0 : 1), r);
  }
  for (const raw of ['', '{', 'null', '{}', '"M0001"', '["保留",7]']) {
    const r = attempt(bankSource, '', raw);
    A('损坏重点不写回，逐字保留 ' + JSON.stringify(raw), rejected(r) && r.writes === 0 && r.raw === raw, r);
  }
  const early = mutate(bankSource, 'localStorage.setItem(STAR_KEY, encoded);', 'stars = next; localStorage.setItem(STAR_KEY, encoded);');
  const noRecovery = mutate(early, 'const readable = readStars();', 'const readable = true;');
  A('阴性：先更新内存且跳过失败后重读，会留下未持久化的假重点', attempt(noRecovery, 'write').marked);
  const unchecked = mutate(bankSource, 'if (persisted !== encoded)', 'if (false)');
  const lost = attempt(unchecked, 'drop');
  A('阴性：不校验读回时，空存储也显示保存成功', lost.marked && lost.pressed === 'true' && !lost.warned && lost.raw === undefined);
  const stale = mutate(bankSource, 'const next = decodeStars(localStorage.getItem(STAR_KEY));', 'const next = new Set(stars);');
  const overwritten = attempt(stale, '', '{}');
  A('阴性：只用缓存会覆盖已损坏的存储', overwritten.writes === 1 && overwritten.raw !== '{}' && overwritten.marked);
}

function testCommittedWriteReadbackFailure() {
  const e = boot(); e.S.render();
  e.io.fault = 'readback';
  e.delegate(e.find('[data-star]'));
  const button = e.find('[data-star]');
  const unconfirmed = e.messages.some(([msg, level]) => level === 'bad' && /重点状态未能确认（写入可能已经生效）/.test(msg));
  A('写入已提交但读回失败时，内存和按钮不保留未确认重点',
    !!e.store.get(STAR) && !e.V.isStarred(e.M.cards[0]) && button.getAttribute('aria-pressed') === 'false' && button.textContent === '☆' && unconfirmed,
    { raw: e.store.get(STAR), marked: e.V.isStarred(e.M.cards[0]), pressed: button.getAttribute('aria-pressed'), glyph: button.textContent, unconfirmed });
  e.io.fault = '';
  e.storage(STAR);
  const recovered = e.find('[data-star]');
  A('存储恢复可读后 storage 事件按持久态重建重点并重绘',
    e.V.isStarred(e.M.cards[0]) && recovered.getAttribute('aria-pressed') === 'true' && recovered.textContent === '★');
}

function toggleAfterExternalWrite(bank, initial, external) {
  const key = JSON.stringify(['学生甲', '数学', 'M0001']);
  const e = boot({ bank, store: new Map([[STAR, JSON.stringify(initial ? [key] : [])]]) });
  e.store.set(STAR, JSON.stringify(external)); // 模拟跨标签页持久化已更新，但 storage 事件仍在队列中
  const result = e.V.toggleStar(e.M.cards[0]);
  return { result, marked: e.V.isStarred(e.M.cards[0]), persisted: JSON.parse(e.store.get(STAR)) };
}
function testCrossTabFreshness() {
  const diskStarred = toggleAfterExternalWrite(bankSource, false, [JSON.stringify(['学生甲', '数学', 'M0001'])]);
  A('跨标签新增尚未送达 storage 事件时，点击按持久态取消重点', diskStarred.result === false && !diskStarred.marked && diskStarred.persisted.length === 0, diskStarred);
  const diskUnstarred = toggleAfterExternalWrite(bankSource, true, []);
  A('跨标签取消尚未送达 storage 事件时，点击按持久态新增重点', diskUnstarred.result === true && diskUnstarred.marked && diskUnstarred.persisted.length === 1, diskUnstarred);
  const stale = mutate(bankSource, 'turnOn = !next.has(key);', 'turnOn = !stars.has(key);');
  const staleAdd = toggleAfterExternalWrite(stale, true, []);
  A('阴性：恢复旧内存 turnOn 判定会漏掉持久化中刚取消的重点', staleAdd.result !== true || !staleAdd.marked || staleAdd.persisted.length !== 1, staleAdd);
}

function testCorruptStorageAfterLoad() {
  const key = JSON.stringify(['学生甲', '数学', 'M0001']);
  const e = boot({ store: new Map([[STAR, JSON.stringify([key])]]) });
  e.S.render(); const button = e.find('[data-star]');
  const hadMark = e.V.isStarred(e.M.cards[0]) && button.getAttribute('aria-pressed') === 'true';
  e.store.set(STAR, '{}'); e.storage(STAR);
  const refreshed = e.find('[data-star]');
  const closed = !e.V.isStarred(e.M.cards[0]) && refreshed.getAttribute('aria-pressed') === 'false' && refreshed.textContent === '☆';
  const warned = e.messages.some(([msg, level]) => level === 'bad' && /重点/.test(msg));
  A('重点读回损坏后清除旧内存星标并重绘为未标', hadMark && closed,
    { hadMark, memory: e.V.isStarred(e.M.cards[0]), pressed: refreshed.getAttribute('aria-pressed'), glyph: refreshed.textContent });
  A('损坏 storage event 给出可见警告但不覆写原值', warned && e.store.get(STAR) === '{}', { warned, raw: e.store.get(STAR) });
  const leakySource = mutatePattern(bankSource, /catch \(_\) \{[^}]*\}/g, 'catch (_) { return false; } /* 模拟旧行为：读失败不失效 */');
  const leaky = boot({ bank: leakySource, store: new Map([[STAR, JSON.stringify([key])]]) });
  leaky.S.render();
  leaky.store.set(STAR, '{}'); leaky.storage(STAR);
  const staleButton = leaky.find('[data-star]');
  A('阴性：读损坏值后保留旧 Set 会继续认定为重点', leaky.V.isStarred(leaky.M.cards[0]) && staleButton.getAttribute('aria-pressed') === 'true');
}

// V.render 会主动清缓存。只经 V.sub 连续查询，用真实 cardsOf 的调用次数区分命中与重算。
function probe(bank, filters, change) {
  const e = boot({ bank, filters }), cardsOf = e.M.cardsOf;
  let scans = 0;
  e.M.cardsOf = () => { scans++; return cardsOf(); };
  const first = e.V.sub(), repeat = e.V.sub(), warm = scans;
  change(e);
  const after = e.V.sub();
  return { first, repeat, warm, after, scans };
}
function testCache() {
  const cases = [
    ['state', {}, e => { e.M.state = { ...e.M.state }; }, 2, 2, 'filterCache.state === M.state && ', ''],
    ['cards', {}, e => { e.M.cards = e.M.cards.slice(1); }, 2, 1, 'filterCache.cards === M.cards && ', ''],
    ['学生', {}, e => e.M.student('学生乙'), 2, 1, '[M.student(), U.today(),', '[null, U.today(),'],
    ['筛选条件', {}, e => e.V.onParam({ kp: '几何' }), 2, 1, 'U.today(), f, starRevision', 'U.today(), null, starRevision'],
    ['日期', { state: '到期' }, e => { e.U.today = () => '2030-01-02'; }, 1, 2, 'M.student(), U.today(),', 'M.student(), null,'],
    ['重点版本', { starOnly: true }, e => e.V.toggleStar(e.M.cards[0]), 0, 1, 'f, starRevision]', 'f, 0]'],
  ];
  const sub = n => '筛选出 ' + n + ' 题';
  for (const [name, filters, change, from, to, before, after] of cases) {
    const r = probe(bankSource, filters, change);
    A(name + '变化前命中缓存，变化后重新取数', r.first === sub(from) && r.repeat === r.first && r.warm === 1 && r.after === sub(to) && r.scans === 2, r);
    const old = probe(mutate(bankSource, before, after), filters, change);
    A('阴性：缓存键漏掉' + name + '会继续复用旧列表', old.first === sub(from) && old.after === old.first && old.scans === 1, old);
  }
  const noCache = mutate(bankSource, 'if (filterCache &&', 'if (false && filterCache &&');
  A('阴性：关闭缓存后重复查询会重复扫描', probe(noCache, {}, () => {}).warm === 2);
}

function testList() {
  const e = boot(), [a, b] = e.M.cards;
  e.S.render(); const input = e.$('bkQ'); input.value = '几何'; input.oninput({ target: input });
  A('搜索后题行、计数和顶栏一致', e.rows().length === 1 && e.rows()[0].dataset.k === b.key && e.find('#bkCount b').textContent === '1' && e.V.sub() === '筛选出 1 题');
  e.store.set(STAR, JSON.stringify([e.V.starKey(a)])); // 另一窗口已写入，通知尚未送达
  e.delegate(e.find('[data-star]'));
  A('切换重点前重读，保留另一窗口刚加的重点', e.V.isStarred(a) && e.V.isStarred(b) && JSON.parse(e.store.get(STAR)).length === 2);
  e.S.route('dash'); e.find('[data-a="starred"]').click();
  A('总览重点入口清除旧搜索，只展示当前学生的重点', e.S.currentRoute() === 'bank' && e.$('bkQ').value === '' && e.rows().length === 2 && e.find('[data-k="starOnly"]').getAttribute('aria-pressed') === 'true');
  e.delegate(e.find('[data-star]'));
  A('只看重点时取消一题即移出列表并同步计数', e.rows().length === 1 && e.rows()[0].dataset.k === b.key && e.find('#bkCount b').textContent === '1');
  e.$('bkAddBasket').click();
  A('批量选题只取仍在重点筛选中的卡', e.M.basketCount() === 1 && e.M.basketCards()[0].key === b.key && e.find('[data-basket]').getAttribute('aria-pressed') === 'true');
  e.store.set(STAR, JSON.stringify([e.V.starKey(a)])); e.storage(STAR);
  A('外部重点等量换卡时列表也换卡', e.rows().length === 1 && e.rows()[0].dataset.k === a.key && e.V.isStarred(a) && !e.V.isStarred(b));
  e.store.delete(STAR); e.storage(null);
  A('外部清空存储后显示重点空态并停用批量操作', !e.rows().length && /只看重点/.test(e.$('bkList').textContent) && e.$('bkAddBasket').disabled && e.$('bkReviewSel').disabled);
}

function dashboard(dash, mixed = false) {
  const data = roster(), [a, b] = data[0].subjects[0].items;
  a.status = '已归档'; if (!mixed) b.reviewStatus = '已归档';
  const e = boot({ data, dash }); e.S.route('dash');
  const cta = e.find('.today-insights [data-a="bank"]');
  const result = { text: e.find('.today-insights').textContent, inBook: e.find('.kpi[data-k="0"] .kpi-n').textContent,
    ratio: e.find('.kbar .kv2')?.textContent, button: !!cta };
  if (cta) cta.click();
  result.opened = e.S.currentRoute() === 'bank' && e.rows().length === 2;
  return result;
}
function testDashboard() {
  const arch = dashboard(dashSource);
  A('全归档在册数为零，显示归档说明和查看题库按钮', arch.inBook === '0' && !arch.ratio && arch.button && /都已归档/.test(arch.text) && !/还没有题/.test(arch.text), arch);
  A('点击全归档入口确实进入题库并看到归档卡', arch.opened, arch);
  const empty = boot({ data: [] }); empty.S.route('dash');
  A('真正的空库显示无题提示，不误报已归档', /还没有题/.test(empty.find('.today-insights').textContent) && !empty.find('.today-insights [data-a="bank"]'));
  const mixed = dashboard(dashSource, true);
  A('混合卡只按在册卡绘制学科图表', mixed.inBook === '1' && mixed.ratio === '0/1' && !mixed.button, mixed);
  const oldEmpty = mutate(dashSource, 'const hadCards = cards.length > 0;', 'const hadCards = false;');
  A('阴性：失去原始卡数后把全归档报成空库', /还没有题/.test(dashboard(oldEmpty).text));
  const unwired = dashboard(mutate(dashSource, "bank: () => S.route('bank')", 'bank: () => {}'));
  A('阴性：移除分发动作后按钮仍可见但点不进题库', unwired.button && !unwired.opened);
  const withArchived = mutate(dashSource, "if (x.card.status === '已归档' || x.card.reviewStatus === '已归档') continue;", '');
  A('阴性：未排除归档题会放大学科图表分母', dashboard(withArchived, true).ratio === '0/2');
}

try {
  testStars(); testStorage(); testCommittedWriteReadbackFailure(); testCrossTabFreshness(); testCorruptStorageAfterLoad(); testCache(); testList(); testDashboard();
  A('内存变异未更改题库和总览源码', read('views/bank.js') === bankSource && read('views/dash.js') === dashSource);
} catch (err) {
  failed++; console.error(err.stack || err);
}
console.log('RESULT=' + (failed ? 'FAIL' : 'PASS') + ' 断言=' + total + ' 失败=' + failed);
process.exitCode = failed ? 1 : 0;
