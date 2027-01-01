#!/usr/bin/env node
/* 真实视图与模型，内存 DOM / 假时钟 / 合成的跨学生同号卡；不读外部题库。 */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const { dom } = require('./neg-student-workflows.cjs');
let n = 0, bad = 0;
function check(name, ok) { n++; if (!ok) bad++; console.log((ok ? '[OK] ' : '[FAIL] ') + name); }
const read = file => fs.readFileSync(path.join(__dirname, '../src/app/js', file), 'utf8');
function boot(storage = new Map()) {
  const document = dom(), calls = [], params = {}, events = {};
  document.addEventListener = (name, fn) => { events[name] = fn; };
  const shell = { kidMode: () => false, maskStyle: () => 'full', routeParam: () => params, currentRoute: () => 'review',
    toast() {}, closeDrawer() {}, confirm: async () => true, regenBackground() {}, route: (route, p) => Object.assign(params, p) };
  const host = { mode: 'shell', asset: x => x, relPath: x => x, mark: async (action, data) => {
    calls.push({ action, data }); return { code: 0, out: action === '组卷' ? '已入账 P20270101-01' : '已回录' };
  } };
  const localStorage = { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) };
  const ctx = { console, document, CTB: { host, shell, views: {} }, setTimeout, clearTimeout, localStorage,
    getComputedStyle: () => ({ getPropertyValue: () => '' }) };
  ctx.window = ctx; vm.createContext(ctx);
  for (const f of ['util.js', 'model.js', 'chart.js', 'views/review.js', 'views/bank.js', 'views/stats.js']) vm.runInContext(read(f), ctx, { filename: f });
  const { model: M, util: U, views } = ctx.CTB; U.today = () => '2027-01-01';
  const state = { data: [], admit: {}, blindFresh: {}, figState: {}, pending: { items: [] } };
  const make = (id, nextDue, reviews, extra = {}) => ({ id, nextDue, reviews, reviewCount: reviews.length, status: '在册',
    sourceDate: '2026-12-01', question: '合成题' + id, answer: '2', difficulty: '易', causeConfirmed: true, causeCode: 'L1',
    blindStatus: '已通过', kpoints: ['加法'], ...extra });
  const miss = { date: '2026-12-26', result: '错' }, half = { date: '2027-01-01', result: '半对' };
  for (const name of ['甲', '乙']) {
    const items = [make('M0001', '2027-01-01', [miss], { causeConfirmed: false }), make('M0002', '2027-01-02', [half]),
      make('M0003', '2027-01-08', [{ date: '2026-12-31', result: '对' }, miss], { kpoints: ['减法'] }),
      make('M0004', '2027-01-02', [miss], { status: '已归档' }), make('M0005', '2027-01-02', [miss], { passStreak: 2 }),
      make('M0006', '2027-01-02', [miss]), make('M0007', '2027-01-09', [{ date: '2026-12-25', result: '错' }], { difficulty: '难' }),
      make('M0008', '2027-02-29', [null, { date: '2027-01-02', result: '错' }], { causeCode: 'S4' })];
    const english = [make('E0001', '2026-12-28', [], { kpoints: ['加法'] })];
    state.data.push({ name, subjects: [{ name: '数学', items }, { name: '英语', items: english }] });
    for (const c of items.concat(english)) { state.admit[name + '|' + c.id] = { ok: c.id !== 'M0006' }; state.blindFresh[name + '|' + c.id] = '有效'; }
  }
  M.applyState(state); M.student('甲');
  const $ = id => document.getElementById(id), query = q => document.view.querySelector(q);
  const render = shell.render = () => views.review.render(document.view);
  const grade = res => { $('rvReveal').click(); return query('[data-grade="' + res + '"]').click(); };
  return { document, M, views, U, calls, storage, host, shell, $, query, render, grade, params, events, ctx };
}
(async () => {
  {
    const { M, render, $, grade, storage } = boot();
    M.startSession([M.cards[0]]); render(); grade('错');
    check('判错后队尾恰好追加一次', M.session.queue.length === 2);
    $('rvUndo').click(); check('撤销原判定同时撤销它加入的重做副本', M.session.idx === 0 && M.session.queue.length === 1);
    grade('错'); check('改判再次错不堆积副本', M.session.queue.length === 2);
    const e = boot(storage); e.M.restoreSession(); e.render(); e.$('rvUndo').click();
    check('刷新恢复后仍能撤销队尾副本', e.M.session.queue.length === 1 && !e.M.sessionPendingCount());
    $('rvSkip').click(); check('重做副本跳过不把已判题又算成未判', !M.sessionSkippedCount() && M.sessionPendingCount() === 1);
  }
  {
    const { M, $, render, query, grade } = boot();
    M.startSession([M.cards[0], M.cards[1]]); render(); $('rvReveal').click();
    $('rvNote').oninput({ target: { value: '上一场笔记' } }); render(); check('同场重绘仍保留转折点', $('rvNote').value === '上一场笔记');
    await $('rvAbort').click(); M.startSession([M.cards[0], M.cards[1]]); render(); grade('对');
    check('新场同号卡不继承旧笔记或口述确认', !M.session.gradeLog[0].note && !M.session.gradeLog[0].causeConfirmedByNote);
    const old = $('rvSkip'); M.student('乙'); render(); old.click();
    check('切学生后隐藏上场并让陈旧按钮失效', !$('rvReveal') && !$('rvCommit') && !!$('rvResumeScope') && M.session.idx === 1);
    if ($('rvResumeScope')) $('rvResumeScope').click();
    check('切回原档继续而非覆盖', M.student() === '甲' && M.session.idx === 1 && !!$('rvReveal'));
    M.discardSession(); M.student('全部'); M.startSession([M.cards[0], M.cards.at(-1)]); render();
    check('全部范围可练混合卷', !!$('rvReveal') && !query('#rvResumeScope'));
  }
  {
    const e = boot(); e.M.startSession([e.M.cards[0]]); e.render(); e.grade('对');
    const btn = e.$('rvCommit'); e.M.student('乙'); e.render(); await btn.click();
    check('保存前切档不误提交原学生的判定', !e.calls.length && e.M.sessionPendingCount() === 1 && !e.$('rvCommit'));
  }
  {
    const e = boot(); e.M.startSession([e.M.cards[0]]); e.M.sessionGrade('对');
    const oldMark = e.host.mark; let lost = true; e.host.mark = async (action, data) => {
      const r = await oldMark(action, data); if (lost) { lost = false; throw new Error('模拟丢回执'); } return r;
    };
    try { await e.M.endSession(); } catch (err) { if (!/丢回执/.test(err.message)) throw err; }
    const t = boot(e.storage); t.U.today = () => '2027-01-02'; t.M.restoreSession(); await t.M.endSession();
    check('跨日重启后同一组复用会话键', !!e.calls[0].data.session && t.calls[0].data.session === e.calls[0].data.session);
  }
  {
    const e = boot(); e.params.queue = 'recent'; e.storage.set('ctb2.rvCap', '0'); e.render();
    check('过期题量选项不会造成假空池', !!e.$('rvStart'));
    const recent = e.query('#rvSrc button[data-v="recent"]');
    check('近七天按最后有效判分，含今天和六天前，不含后来已对、未来、归档、已掌握、拒练及其它学生', recent && recent.textContent.endsWith('2'));
    if (recent) {
      e.$('rvStart').click(); check('回练按最后判分由近到远、为不记账速测', e.M.session.quick && e.M.session.queue.map(x => x.card.id).join() === 'M0002,M0001');
      e.M.session = null; e.render(); e.query('#rvSj [data-v="英语"]').click();
      check('换学科后选项数量与可进场数一致', e.query('#rvSrc button[data-v="recent"]').textContent.endsWith('0') && !e.$('rvStart'));
    }
  }
  {
    const e = boot(); e.views.stats.render(e.document.view); const bar = e.$('stNextWeek');
    check('未来七天仅预告符合条件有效日期，不把今日积压混进明天', !!bar && /未来 7 天/.test(bar.textContent) && /共 2 题/.test(bar.textContent));
    if (bar) { e.$('stRecent').click(); check('从统计进入近期回练，不继承上次学科筛选', e.params.queue === 'recent' && e.params.subject === '全部'); }
    e.M.student('全部'); let drawer; e.shell.drawer = cfg => { drawer = e.document.createElement('div'); drawer.innerHTML = cfg.body + cfg.footer; cfg.onMount(drawer); };
    e.views.bank.onParam({ openKey: '甲|M0001' }); const similar = drawer.querySelector('#dvRelated');
    check('卡片能从本机找到已核验同考点题', !!similar);
    if (similar) { similar.click(); check('同考点加练排除本人原题、跨档、跨科、难度跳级及未准入题，不写正式流水', e.M.session.quick && e.M.session.queue.map(x => x.key).join() === '甲|M0002'); }
  }
  {
    const e = boot(), { M } = e;
    for (const [label, invalid] of [['空卡', null], ['无编号', {}], ['异常流水', { id: 'M0022', reviews: {} }], ['异常考点', { id: 'M0023', kpoints: '角' }]]) {
      const before = [M.state, M.cards, M.keyOf, M.heat, M.health]; let message = '';
      try { M.applyState({ data: [{ name: '乙', subjects: [{ name: '数学', items: [M.cards[0]?.card, invalid] }] }] }); }
      catch (err) { message = err.message; }
      check(label + '：拒绝损坏的重载且保留原档和所有派生表', /状态包/.test(message) && [M.state, M.cards, M.keyOf, M.heat, M.health].every((v,i) => v === before[i]));
    }
  }
  {
    const e = boot(); e.params.queue = 'constructor'; e.storage.set('ctb2.rvCap', JSON.stringify('bad')); e.render();
    check('未知题源和坏题量选项回退到可用值', !!e.$('rvStart') && e.$('rvCap').value === '15');
    e.$('rvIle').onchange({ target: { checked: false } }); e.$('rvCap').onchange({ target: { value: '5' } });
    check('调整上限不重置学科交错开关', !e.$('rvIle').checked && e.$('rvCap').value === '5');
  }
  console.log('RESULT=' + (bad ? 'FAIL' : 'PASS') + ' 断言=' + n + ' 失败=' + bad); process.exitCode = bad ? 1 : 0;
})().catch(err => { console.error(err.stack); process.exitCode = 1; });
