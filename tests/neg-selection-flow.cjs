#!/usr/bin/env node
/* 真实视图 + 内存 DOM：选题反馈、搜索晚到、复习保护与纸卷并发保存。无用户库、无磁盘变异。 */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const { dom } = require('./neg-student-workflows.cjs');
const ROOT = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, 'src/app/js', f), 'utf8');
const bankSource = read('views/bank.js'), paperSource = read('views/paper.js');
let total = 0, failed = 0;
function A(name, ok) { total++; if (!ok) failed++; console.log((ok ? '[OK] ' : '[FAIL] ') + name); }
const flush = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };
function mutate(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('变异锚点不唯一：' + before);
  return source.replace(before, after);
}
function boot({ bank = bankSource, paper = paperSource, filters = null } = {}) {
  const document = dom(), store = new Map(), timers = new Map(), messages = [];
  for (const id of ['drawerWrap', 'drawer', 'drawerMask', 'lightbox', 'paletteWrap', 'toasts']) {
    const n = document.createElement('div'); n.id = id; document.body.appendChild(n);
  }
  document.getElementById('drawerWrap').hidden = true;
  if (filters !== null) store.set('ctb2.filters', JSON.stringify(filters));
  let timer = 0, route = 'bank', summaries = 0;
  const H = { mode: 'shell', asset: x => x, relPath: x => x, readFile: async () => ({ text: '{"batches":[]}' }) };
  const ctx = { console, document, CTB: { host: H, views: {} }, location: { hash: '', href: 'file:///fixture/app/index.html' }, history: { replaceState() {} },
    addEventListener() {}, removeEventListener() {}, getComputedStyle: () => ({ getPropertyValue: () => '' }),
    setTimeout(fn) { const id = ++timer; timers.set(id, fn); return id; }, clearTimeout(id) { timers.delete(id); },
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) } };
  ctx.window = ctx; vm.createContext(ctx);
  for (const f of ['util.js', 'model.js', 'shell.js']) vm.runInContext(read(f), ctx, { filename: f });
  const { model: M, shell: S, util: U } = ctx.CTB;
  ctx.CTB.md = text => U.esc(text);
  S.toast = (...args) => messages.push(args); S.closeDrawer = () => { document.getElementById('drawerWrap').hidden = true; };
  S.currentRoute = () => route;
  S.refreshNavSummary = () => { summaries++; };
  S.render = () => { const v = ctx.CTB.views[route]; if (v) v.render(document.view); else document.view.innerHTML = '<div>另一页面</div>'; };
  S.route = (name, param) => { route = name; const v = ctx.CTB.views[name]; if (v && v.onParam && param) v.onParam(param); S.render(); };
  const roster = ['学生甲', '学生乙'].map(name => ({ name, subjects: [{ name: '数学', items: ['M0001', 'M0002'].map((id, i) => ({
    id, question: '合成加法 ' + i, answer: '2', status: '在册', blindStatus: '已通过', sourceDate: U.today(), nextDue: U.today(), kpoints: [], reviewCount: 0,
  })) }] }));
  const cardKeys = roster.flatMap(kid => kid.subjects.flatMap(subject => subject.items.map(card => kid.name + '|' + card.id)));
  M.applyState({ data: roster, admit: Object.fromEntries(cardKeys.map(key => [key, { ok: true, why: '' }])),
    blindFresh: Object.fromEntries(cardKeys.map(key => [key, '有效'])), figState: {}, pending: { items: [] }, papers: [] });
  M.student('学生甲');
  vm.runInContext(bank.replace(/\}\)\(\);\s*$/, 'V.__open = openCard;})();'), ctx, { filename: 'bank.js' });
  vm.runInContext(paper.replace(/\}\)\(\);\s*$/, 'V.__commit = commitPaper; V.__setSheet = x => {sheet=x;}; V.__getSheet=()=>sheet;})();'), ctx, { filename: 'paper.js' });
  return { document, store, timers, messages, M, S, H, V: ctx.CTB.views, $: id => document.getElementById(id), summaries: () => summaries,
    flushTimers() { const jobs = [...timers.values()]; timers.clear(); jobs.forEach(fn => fn()); },
    search(value) { const input = document.getElementById('bkQ'); input.value = value; input.oninput({ target: input }); },
    delegate(node) { document.getElementById('bkList').onclick({ target: node }); } };
}
function emptyReset(source) {
  const e = boot({ bank: source }); e.S.render(); e.search('不会命中'); e.flushTimers();
  const reset = e.document.view.querySelector('[data-a="reset"]');
  const hadEmpty = !!reset; if (reset) e.delegate(reset);
  return { hadEmpty, restored: e.document.view.querySelectorAll('#bkList .lrow').length === 2 };
}
function preserveSession(source, single, quick, committed) {
  const e = boot({ bank: source }); e.M.startSession(e.M.cardsOf(), { quick }); e.M.sessionGrade('错');
  if (committed) e.M.session.committed['学生甲|数学'] = { paperId: 'P20990101-01', list: [Object.values(e.M.session.results)[0]] };
  const session = e.M.session, saved = e.store.get('ctb2.session'); e.S.render();
  if (single) { e.V.bank.__open(e.M.cardsOf()[0]); e.$('dvReview').click(); } else e.$('bkReviewSel').click();
  return e.M.session === session && e.M.sessionPendingCount() > 0 && e.store.get('ctb2.session') === saved;
}
async function duplicate(source, changeScope = false, failure = false) {
  const e = boot({ paper: source });
  const target = { title: '合成试卷', refs: e.M.cardsOf().slice(0, 1), ans: true, form: 'stem' };
  e.M.basketSet(['学生甲|M0001']); e.V.paper.__setSheet(target); e.S.render = () => {};
  let releaseRead, releaseMark, reads = 0;
  const calls = [];
  e.H.readFile = () => { reads++; return new Promise(resolve => { releaseRead = resolve; }); };
  e.H.mark = (action, args) => { calls.push({ action, args }); return new Promise(resolve => { releaseMark = resolve; }); };
  const first = e.V.paper.__commit(), second = e.V.paper.__commit(); await flush();
  const busyReads = reads;
  releaseRead({ text: '{"batches":[]}' }); await flush();
  /* 去掉busy的阴性体会发出第二次读取，让每次读取都能完成，避免制造假挂起。 */
  if (busyReads > 1) return { calls: 2, busyReads };
  const markCount = calls.length;
  let other;
  if (changeScope) { e.M.student('学生乙'); e.M.basketSet(['学生乙|M0002']); other = { title: '新试卷', refs: e.M.cardsOf().slice(1) }; e.V.paper.__setSheet(other); }
  releaseMark(failure ? { code: 1, err: '注入保存失败' } : { code: 0, out: '已入账 P20990101-01' });
  await Promise.all([first, second]);
  const result = { busyReads, calls: markCount, originCleared: e.M.basket('学生甲').length === 0,
    otherPreserved: !changeScope || (e.M.basket('学生乙').join() === '学生乙|M0002' && !other.committed && !!target.committed['学生甲|数学']) };
  if (failure) {
    e.H.readFile = async () => ({ text: '{"batches":[]}' });
    e.H.mark = async () => { calls.push({}); return { code: 0, out: 'P20990101-02' }; };
    await e.V.paper.__commit(); result.retry = calls.length === 2;
  }
  return result;
}
(async () => {
  {
    const e = boot(); e.S.render();
    const button = e.document.view.querySelector('[data-basket]'); e.delegate(button);
    A('单题选入立即更新文案、pressed与汇总', e.M.basketCount() === 1 && /已选入/.test(e.document.view.querySelector('[data-basket]').textContent) && e.document.view.querySelector('[data-basket]').getAttribute('aria-pressed') === 'true' && /已选 1 题/.test(e.$('bkSelected').textContent));
    e.$('bkAddBasket').click();
    A('批量选择立即刷新每行状态和实际去重题数', e.M.basketCount() === 2 && e.document.view.querySelectorAll('[data-basket]').every(x => x.getAttribute('aria-pressed') === 'true') && /已选 2 题/.test(e.$('bkSelected').textContent));
    A('页内选择刷新导航摘要而不重建搜索输入', e.summaries() >= 3 && !!e.$('bkQ'));
    e.M.student('学生乙'); e.S.render();
    A('切学生选择隔离且同号不会串入', e.M.basketCount() === 0 && /已选 0 题/.test(e.$('bkSelected').textContent));
    e.M.student('学生甲'); e.S.render();
    A('返回原学生恢复自己的选择', e.M.basketCount() === 2);
    A('筛选使用原生button并声明选中状态', e.document.view.querySelectorAll('.chip[data-k]').every(x => x.tagName === 'BUTTON' && x.getAttribute('aria-pressed') !== null));
    A('用户操作区域不再出现入篮与组卷篮', !/入篮|在篮|组卷篮|选题篮/.test(e.document.view.textContent));
  }
  const reset = emptyReset(bankSource);
  A('搜索后动态空态的重置动作真正恢复题行', reset.hadEmpty && reset.restored);
  const brokenEmpty = mutate(bankSource, 'if (action) {', 'if (false && action) {');
  A('阴性：移除空态委托后同一恢复判据失败', !emptyReset(brokenEmpty).restored);
  {
    const e = boot(); e.S.render(); e.search('旧搜索'); e.S.route('review');
    let error; try { e.flushTimers(); } catch (err) { error = err; }
    A('输入后立即离页，延迟回调不报错也不覆盖新页面', !error && /另一页面/.test(e.document.view.textContent));
    e.S.route('bank'); e.search('合成'); e.flushTimers();
    A('返回后采用新输入，搜索框、存储与题行一致', e.$('bkQ').value === '合成' && JSON.parse(e.store.get('ctb2.filters')).q === '合成' && e.document.view.querySelectorAll('#bkList .lrow').length === 2);
  }
  {
    const e = boot({ filters: { q: 42, sort: {}, subject: null, hasImg: 'true' } }); let error;
    try { e.S.render(); } catch (err) { error = err; }
    A('畸形但可解析的筛选偏好回落默认，不打坏题库', !error && e.document.view.querySelectorAll('#bkList .lrow').length === 2);
  }
  for (const [single, quick, held] of [[false, false, false], [true, false, false], [false, true, false], [true, false, true]])
    A('题库入口保留原复习与持久草稿 ' + JSON.stringify({ single, quick, held }), preserveSession(bankSource, single, quick, held));
  const overwrite = mutate(bankSource, '    if (M.session) {', '    if (false && M.session) {');
  A('阴性：移除复习保护会覆盖原判分', !preserveSession(overwrite, false, false, false));
  const normal = await duplicate(paperSource);
  A('连续保存只读取一次台账并提交一份试卷', normal.busyReads === 1 && normal.calls === 1 && normal.originCleared);
  const switched = await duplicate(paperSource, true);
  A('保存途中切学生和换预览，仍只更新点击时的卷与选择槽', switched.calls === 1 && switched.originCleared && switched.otherPreserved);
  A('保存失败释放busy，允许正常重试', (await duplicate(paperSource, false, true)).retry);
  const noBusy = mutate(paperSource, '    if (commitBusy || !sheet || !sheet.refs || !sheet.refs.length) return;', '    if (!sheet || !sheet.refs || !sheet.refs.length) return;');
  A('阴性：取消busy守卫会产生两个并发保存流程', (await duplicate(noBusy)).busyReads === 2);
  A('本测试未改写生产源码', read('views/bank.js') === bankSource && read('views/paper.js') === paperSource);
  console.log('RESULT=' + (failed ? 'FAIL' : 'PASS') + ' 断言=' + total + ' 失败=' + failed);
  process.exitCode = failed ? 1 : 0;
})().catch(error => { console.error(error.stack || error); console.log('RESULT=FAIL 断言=' + total); process.exitCode = 1; });
