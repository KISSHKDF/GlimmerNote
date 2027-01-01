#!/usr/bin/env node
/* 组卷真实视图 + 内存 DOM：切档、同组号跨学生、整卷撤销中断/晚到。不启动壳，不读写用户库。 */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const { dom } = require('./neg-student-workflows.cjs');
const read = f => fs.readFileSync(path.join(__dirname, '..', 'src/app/js', f), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));
let count = 0, failed = 0;
function A(name, ok, detail) {
  count++; if (!ok) failed++;
  console.log((ok ? '[OK] ' : '[FAIL] ') + name + (ok || detail === undefined ? '' : ' → ' + JSON.stringify(detail)));
}
const kids = ['学生甲', '学生乙'];
function batch(n, student, subject, id) {
  return { paperId: 'P20261220-0' + n, date: '2026-12-20', printGroup: 'Gsame', student, subject, items: [id], status: '待批改' };
}
const a = batch(1, kids[0], '数学', 'M0001'), b = batch(2, kids[0], '物理', 'P0001');
const c = batch(3, kids[1], '数学', 'M0001'), d = batch(4, kids[1], '物理', 'P0001');
function boot(ledger = []) {
  const document = dom(), storage = new Map(), messages = [], calls = [], batches = ledger.slice();
  const $ = id => document.getElementById(id);
  const wrap = document.body.appendChild(document.createElement('div')); wrap.id = 'drawerWrap'; wrap.hidden = true;
  for (const id of ['drawer', 'drawerMask']) wrap.appendChild(document.createElement('div')).id = id;
  const H = { mode: 'shell', asset: x => x, readFile: async () => ({ text: JSON.stringify({ batches }) }),
    mark: async (op, data) => { calls.push({ op, ...data }); return { code: 0, out: '已入账 P20261221-01' }; } };
  const ctx = { console, document, CTB: { host: H, views: {} }, location: { hash: '' }, addEventListener() {},
    setTimeout: () => 0, clearTimeout() {}, getComputedStyle: () => ({ getPropertyValue: () => '' }),
    localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k) } };
  ctx.window = ctx; vm.createContext(ctx);
  for (const f of ['util.js', 'model.js', 'shell.js', 'views/paper.js']) vm.runInContext(read(f), ctx, { filename: f });
  const { model: M, shell: S, views: { paper: V } } = ctx.CTB;
  S.currentRoute = () => 'paper'; S.render = () => V.render(document.view);
  S.toast = msg => messages.push(msg); S.regenBackground = () => {};
  const data = kids.map(name => ({ name, subjects: [a, b].map(x => ({ name: x.subject, items: [
    { id: x.items[0], question: name + '合成题' + x.items[0], answer: '2', status: '在册', kpoints: [] },
  ] })) }));
  M.applyState({ data, blindFresh: {}, admit: {}, figState: {}, papers: [] });
  M.canGroup = () => true; M.student(kids[0]);
  const history = async () => { S.render(); $('pbLedger2').click(); await flush(); };
  const row = x => $('lgBox').querySelector('[data-open="' + x.paperId + '"]')?.closest('.lg-row');
  return { M, H, S, V, $, messages, batches, calls, history, row };
}

(async () => {
  {
    const { M, S, V, $, calls } = boot();
    for (const kid of kids) M.basketSet([kid + '|M0001'], kid);
    S.render(); $('ppPrev').click(); S.render();
    A('同档重绘保留预览和卷面', !!$('pvCommit') && V.printUnit('paper').includes('学生甲合成题'));
    M.student(kids[1]); S.render();
    A('切学生自动回到新学生的选题，不能再打印或保存旧卷', !!$('ppPrev') && !$('pvCommit') && !V.printUnit('paper') && !V.printUnit('ans'));
    $('ppPrev')?.click(); await $('pvCommit')?.click();
    A('两档有同号卡时，只提交新学生，清对应篮子', calls.length === 1 && calls[0].student === kids[1] &&
      !M.basket(kids[1]).length && M.basket(kids[0]).join() === '学生甲|M0001', calls);
  }
  {
    const { M, S, H, V, $ } = boot();
    let finish;
    H.mark = () => new Promise(done => { finish = done; });
    for (const kid of kids) M.basketSet([kid + '|M0001'], kid);
    S.render(); $('ppPrev').click();
    const pending = $('pvCommit').click(); await flush();
    M.student(kids[1]); S.render(); $('ppPrev')?.click();
    finish({ code: 0, out: '已入账 P20261221-01' }); await pending;
    A('保存期间切档，晚到成功只清原学生的已选题，不给新卷打上已保存', !M.basket(kids[0]).length &&
      M.basket(kids[1]).join() === '学生乙|M0001' && V.printUnit('paper').includes('学生乙合成题') && !!$('pvCommit') && !$('pvCommit').disabled);
  }
  for (const phase of ['读台账', '保存']) {
    const { M, S, H, $, calls } = boot();
    for (const kid of kids) M.basketSet([kid + '|M0001'], kid);
    S.render(); $('ppPrev').click(); await flush();
    let finish; const readFile = H.readFile;
    const waiting = () => new Promise(done => { finish = done; });
    if (phase === '读台账') H.readFile = waiting; else H.mark = waiting;
    const pending = $('pvCommit').click(); await flush(); H.readFile = readFile;
    M.student(kids[1]); S.render(); $('ppPrev')?.click(); S.drawer({ title: '新档操作' });
    finish(phase === '读台账' ? { text: '台账暂时不可用' } : { code: 1, err: 'Error: 作答契约门禁 M0001：没有逐空答案' });
    await flush();
    A('原卷' + phase + '晚到失败，不在新档替换抽屉或清选题', $('drawerTitle')?.textContent === '新档操作' &&
      kids.every(kid => M.basket(kid).join() === kid + '|M0001') && !calls.length, $('drawerTitle')?.textContent);
    $('cfCancel')?.click(); await pending;
  }
  {
    const { M, S, V, $, history, row } = boot([a, c]);
    await history();
    A('历史按保存日期展示，提示仅打印不会留下记录', $('view').textContent.includes('仅打印不会保存记录') && row(a).textContent.includes('保存的 1 道题'));
    row(a).querySelector('[data-open]').click();
    A('历史预览显示原卷且没有保存入口', V.printUnit('paper').includes('学生甲合成题') && !$('pvCommit'));
    M.student(kids[1]); S.render(); await flush();
    A('历史预览切档后返回新档历史，不显示原学生的卷', !!$('lgBox') && !!row(c) && !row(a) && !V.printUnit('paper'));
  }
  {
    const { M, S, V, $, history, row, calls } = boot([a, c, b, d]);
    M.student('全部'); await history();
    A('同组号两名学生各两学科，历史各一行', $('lgBox').querySelectorAll('.lg-row').length === 2 &&
      $('lgBox').querySelectorAll('[data-gradegroup]').length === 2, $('lgBox').textContent);
    for (const [first, second] of [[a, b], [c, d]]) {
      row(first).querySelector('[data-open]').click();
      const html = V.printUnit('paper');
      A(first.student + '恢复自己的两学科且顺序不反', html.includes(first.student + '合成题M0001') &&
        html.indexOf(first.student + '合成题P0001') > html.indexOf(first.student + '合成题M0001') && !html.includes(kids.find(k => k !== first.student) + '合成题'));
      $('pvBack').click(); await flush();
      row(first).querySelector('[data-gradegroup]')?.click();
      const lines = $('drawer').querySelectorAll('.lg-gline');
      A(first.student + '的合并录入只含本人，题号连排', lines.map(x => x.dataset.no).join() === '1,2' && lines.every(x => x.textContent.includes(first.student)));
      calls.length = 0;
      for (const line of lines) line.querySelector('[data-v="错"]').click();
      await $('lgSubmit')?.click(); await flush();
      A(first.student + '同号题按卷面顺序归到自己的批次', calls.map(x => x.paper + ':' + x.results).join() ===
        first.paperId + ':M0001=错,' + second.paperId + ':P0001=错', calls);
      row(first).querySelector('[data-revoke]').click();
      A(first.student + '撤销确认仅展开自己的两批', $('drawerTitle').textContent.includes(first.paperId + '+' + second.paperId) &&
        $('drawer').querySelectorAll('.lg-gline').every(x => x.textContent.includes(first.student)));
      S.closeDrawer();
    }
  }
  {
    const { S, H, $, history, row, batches, messages, calls } = boot([a, b]);
    let fail = true;
    H.mark = async (op, { paper }) => {
      calls.push(paper);
      const i = batches.findIndex(x => x.paperId === paper);
      if (i < 0) return { code: 1, err: '台账中找不到批次 ' + paper };
      if (paper === b.paperId && fail) { fail = false; return { code: 1, err: '合成暂时失败' }; }
      batches.splice(i, 1); return { code: 0 };
    };
    await history(); row(a).querySelector('[data-revoke]').click();
    await $('rgSubmit').click(); await flush();
    A('第二批失败时提示已撤和未撤，按钮允许重试', calls.join() === [a.paperId, b.paperId].join() && !!$('rgSubmit') && !$('rgSubmit').disabled &&
      messages.some(m => m.includes(a.paperId) && m.includes(b.paperId) && m.includes('合成暂时失败')), messages);
    A('中断时历史已同步，关闭抽屉也能找到未撤批次', !row(a) && !!row(b));
    await $('rgSubmit')?.click(); await flush();
    A('重试仅提交未撤批次，整卷撤完再关抽屉', calls.join() === [a.paperId, b.paperId, b.paperId].join() && !batches.length && $('drawerWrap').hidden, calls);
    A('重试成功后历史无旧卷', !$('lgBox').querySelector('[data-revoke]'));
    A('空态说明没有保存记录，不推断打印状态', $('lgBox').textContent.includes('还没有保存过试卷'));
    S.closeDrawer();
  }
  for (const success of [true, false]) {
    const { H, $, history, row } = boot([a, { ...b, printGroup: 'Gother' }]);
    const finish = {};
    H.mark = (op, { paper }) => new Promise(done => { finish[paper] = done; });
    await history(); row(a).querySelector('[data-revoke]').click();
    const pending = $('rgSubmit').click();
    $('drawerClose').click(); row(b).querySelector('[data-revoke]').click();
    const next = $('rgSubmit').click();
    finish[a.paperId](success ? { code: 0 } : { code: 1, err: '合成失败' }); await pending; await flush();
    A('撤销' + (success ? '成功' : '失败') + '晚到不关闭或重置另一张卷的撤销面板', !$('drawerWrap').hidden &&
      $('rgSubmit')?.disabled && $('drawerTitle').textContent.includes(b.paperId));
    finish[b.paperId]({ code: 0 }); await next; await flush();
    A('只有当前撤销完成才关闭自己的面板', $('drawerWrap').hidden);
  }
  console.log('RESULT=' + (failed ? 'FAIL' : 'PASS') + ' 断言=' + count + ' 失败=' + failed);
  process.exitCode = failed ? 1 : 0;
})().catch(e => { console.error(e.stack || e); console.log('RESULT=FAIL 断言=' + count); process.exitCode = 1; });
