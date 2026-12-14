#!/usr/bin/env node
/* 真视图+合成DOM：突击开场/记录/撤销与影子面板，变异只在内存。 */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const { dom } = require('./neg-student-workflows.cjs');
const ROOT = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, 'src/app/js', f), 'utf8');
const reviewSource = read('views/review.js');
let total = 0, failed = 0;
function A(name, ok) { total++; if (!ok) failed++; console.log((ok ? '[OK] ' : '[FAIL] ') + name); }
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
function boot(source = reviewSource) {
  const document = dom(), store = new Map(), messages = [], calls = [];
  let confirm = true;
  const H = { mode: 'shell', asset: x => x, relPath: x => x };
  const S = { kidMode: () => false, maskStyle: () => 'full', routeParam: () => ({}), currentRoute: () => 'review',
    toast: (...a) => messages.push(a), confirm: async () => confirm, route() {}, regenBackground() {} };
  const ctx = { console, document, CTB: { host: H, shell: S, views: {} }, setTimeout, clearTimeout,
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    getComputedStyle: () => ({ getPropertyValue: () => '' }) };
  ctx.window = ctx; vm.createContext(ctx);
  for (const f of ['util.js', 'model.js']) vm.runInContext(read(f), ctx, { filename: f });
  const { model: M, util: U } = ctx.CTB;
  U.today = () => '2026-12-11';
  const roster = ['学生甲', '学生乙'].map(name => ({ name, subjects: [{ name: '数学', items: ['M0001', 'M0002'].map(id => ({
    id, question: '合成题', answer: '2', status: '在册', blindStatus: '已通过', nextDue: '2026-12-01', sourceDate: '2026-11-01', reviews: [], reviewCount: 0,
  })) }] }));
  const cardKeys = roster.flatMap(kid => kid.subjects.flatMap(subject => subject.items.map(card => kid.name + '|' + card.id)));
  M.applyState({ data: roster, admit: Object.fromEntries(cardKeys.map(key => [key, { ok: true, why: '' }])),
    blindFresh: Object.fromEntries(cardKeys.map(key => [key, '有效'])), figState: {}, pending: { items: [] } });
  M.student('学生甲');
  store.set(M.EXAM_KEY, JSON.stringify({ subject: '数学', date: '2026-12-12' }));
  store.set('ctb2.rvSrc', JSON.stringify('exam'));
  H.mark = async (action, args) => { calls.push({ action, args }); return { code: 0, out: 'C20261211-01' }; };
  vm.runInContext(source, ctx, { filename: 'review.js' });
  vm.runInContext(read('views/stats.js'), ctx, { filename: 'stats.js' });
  S.render = () => ctx.CTB.views.review.render(document.view);
  return { ctx, document, M, S, H, calls, messages, store, confirm: value => { confirm = value; }, $: id => document.getElementById(id) };
}
async function start(source) { const e = boot(source); e.S.render(); e.$('rvStart').click(); return e; }
(async () => {
  const fresh = boot(); fresh.store.delete(fresh.M.EXAM_KEY); fresh.S.render();
  fresh.$('rvExamSj').value = '数学'; fresh.$('rvExamSj').onchange();
  A('空计划可先填学科，重画后保留未完成输入', fresh.$('rvExamSj').value === '数学' && fresh.M.examPlan().phase === 'invalid');
  fresh.$('rvExamDate').value = '2026-12-12'; fresh.$('rvExamDate').onchange();
  A('补日期后立即重算题源与阶段，不沿用旧计划闭包', !!fresh.document.view.querySelector('#rvSrc button[data-v="exam"]') && fresh.$('rvExamDate').value === '2026-12-12');
  fresh.$('rvStart').click();
  A('首次填写计划后直接开场即为独立突击', !!fresh.M.session && fresh.M.session.cram);
  const e = await start();
  A('考前题源点击开始建立独立cram会话', !!e.M.session && e.M.session.cram && !e.M.session.quick);
  e.M.sessionGrade('对'); e.M.sessionGrade('错'); e.S.render();
  A('突击结算显示独立保存与长期状态说明', /保存本次突击/.test(e.document.view.textContent) && /不改建议复习日/.test(e.document.view.textContent));
  await e.$('rvCommit').click();
  A('突击结算仅发突击动作，不调用正式组卷批改', e.calls.length === 1 && e.calls[0].action === '突击' && !!e.calls[0].args.session);
  A('成功回执说明长期状态未改且草稿清理', e.messages.some(a => /突击（长期复习状态未改）/.test(a[0])) && !e.M.session);

  const pending = await start(); pending.M.sessionGrade('对'); pending.M.sessionGrade('错'); pending.S.render();
  let releaseWrite;
  pending.H.mark = () => new Promise(resolve => { releaseWrite = resolve; });
  const activeSession = pending.M.session, writing = pending.$('rvCommit').click(); await flush();
  await pending.$('rvDrop').click(); await pending.$('rvMore').click();
  A('突击保存途中丢弃或再开场均不能清掉在途会话', pending.M.session === activeSession && pending.store.has('ctb2.session'));
  releaseWrite({ code: 0, out: 'C20261211-09' }); await writing;
  A('在途保存完成才清理对应会话', pending.M.session === null);

  const oldSource = reviewSource.replace("cram: src === 'exam'", 'cram: false');
  A('阴性：真实摘掉题源模式接线后旧场退化为正式复习', oldSource !== reviewSource && !(await start(oldSource)).M.session.cram);

  const h = boot(); let undone = false;
  const batches = () => ['学生甲', '学生乙'].map((student, i) => ({ paperId: 'C20261211-0' + (i + 1), student, subject: '数学', date: '2026-12-11', items: ['M0001'], results: { M0001: '对' }, status: i === 0 && undone ? '已撤销' : '已记录' }));
  h.H.mark = async (action, args) => {
    h.calls.push({ action, args });
    if (action === '撤突击') undone = true;
    return { code: 0, out: JSON.stringify({ ok: true, batches: batches(), events: [] }) };
  };
  h.S.render(); h.$('rvCramHistory').click(); await flush();
  A('突击历史只展示当前学生且能正常解析JSON', /C20261211-01/.test(h.document.view.textContent) && !/C20261211-02/.test(h.document.view.textContent) && !/读取失败/.test(h.document.view.textContent));
  h.confirm(false); await h.document.view.querySelector('[data-cram-undo]').click();
  A('取消撤销不发写操作', !h.calls.some(c => c.action === '撤突击'));
  h.confirm(true); await h.document.view.querySelector('[data-cram-undo]').click(); await flush();
  A('确认撤销传C批次并刷新显示已撤销', h.calls.some(c => c.action === '撤突击' && c.args.paper === 'C20261211-01') && /已撤销/.test(h.document.view.textContent) && !h.document.view.querySelector('[data-cram-undo]'));
  h.H.mark = async () => ({ code: 1, err: '合成坏账' }); h.$('cramRefresh').click(); await flush();
  A('历史读坏显式报错，不继续提供基于旧列表的撤销', /读取失败/.test(h.document.view.textContent) && !h.document.view.querySelector('[data-cram-undo]'));

  const V = h.ctx.CTB.views.stats;
  const panel = V.shadowPanel({ ok: true, algorithmVersion: 'FSRS-6-default-v1', generatedOn: '2026-12-11', summary: { evaluatedCount: 0, sameDayExcludedCount: 1 }, metrics: { fsrs: { n: 0, brier: null, logLoss: null }, priorLaplacePassRate: { n: 0, brier: null, logLoss: null } } });
  A('影子面板零样本显示横杠并声明本机/范围/正式排程不变', panel.includes('—') && /独立样本 0/.test(panel) && /全库正式复习/.test(panel) && /不改变建议复习日/.test(panel));
  A('影子失败信息转义，且不显示旧数字冒充新结果', V.shadowPanel({ ok: false, error: '<img onerror=x>' }).includes('&lt;img') && !V.shadowPanel({ ok: false, error: '<img onerror=x>' }).includes('<img'));
  A('本测试未改写共享视图', read('views/review.js') === reviewSource);
  console.log('RESULT=' + (failed ? 'FAIL' : 'PASS') + ' 断言=' + total + ' 失败=' + failed);
  process.exitCode = failed ? 1 : 0;
})().catch(error => { console.error(error.stack || error); console.log('RESULT=FAIL 断言=' + total); process.exitCode = 1; });
