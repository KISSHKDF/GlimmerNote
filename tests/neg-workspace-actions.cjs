#!/usr/bin/env node
/* 真实外壳与视图 + 合成 DOM：异步归属、学生隔离、组卷刷新和回录表单恢复。 */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const { dom } = require('./neg-student-workflows.cjs');
const ROOT = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, 'src/app/js', f), 'utf8');
const bankSource = read('views/bank.js'), paperSource = read('views/paper.js');
let count = 0, failed = 0;
const A = (name, ok) => { count++; if (!ok) failed++; console.log((ok ? '[OK] ' : '[FAIL] ') + name); };
const flush = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };
function boot(bank = bankSource, paper = paperSource) {
  const document = dom(), storage = new Map(), handlers = new Map();
  const wrap = document.createElement('div'); wrap.id = 'drawerWrap'; wrap.hidden = true; document.body.appendChild(wrap);
  for (const id of ['drawer', 'drawerMask']) { const n = document.createElement('div'); n.id = id; wrap.appendChild(n); }
  for (const id of ['lightbox', 'paletteWrap']) { const n = document.createElement('div'); n.id = id; n.hidden = true; document.body.appendChild(n); }
  document.addEventListener = (key, fn) => { if (!handlers.has(key)) handlers.set(key, new Set()); handlers.get(key).add(fn); };
  document.removeEventListener = (key, fn) => handlers.get(key)?.delete(fn);
  const H = { mode: 'shell', asset: x => x, relPath: x => x, readFile: async () => ({ text: '{"batches":[]}' }) };
  const ctx = { console, document, CTB: { host: H, views: {} }, location: { hash: '', href: 'file:///fixture/app/index.html' }, history: { replaceState() {} }, setTimeout: () => 0, clearTimeout() {}, addEventListener() {}, getComputedStyle: () => ({ getPropertyValue: () => '' }), localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k) } };
  ctx.window = ctx; vm.createContext(ctx);
  for (const file of ['util.js', 'model.js', 'shell.js']) vm.runInContext(read(file), ctx, { filename: file });
  const { model: M, shell: S, util: U } = ctx.CTB;
  S.toast = () => {}; S.regenBackground = () => {}; S.currentRoute = () => 'paper';
  ctx.CTB.md = text => U.esc(text);
  M.applyState({ data: ['学生甲', '学生乙'].map(name => ({ name, subjects: [{ name: '数学', items: ['M0001', 'M0002', 'M0003'].map(id => ({ id, md: id + '.md', question: '合成题 ' + id, status: '在册', sourceDate: '2026-12-01', nextDue: '2026-12-01', kpoints: [] })) }] })), pending: { items: ['学生甲', '学生乙'].map((student, i) => ({ id: 'T00' + (i + 1), student, cardId: 'M0001', question: '合成待办', kind: '其他', askWho: '孩子', status: '未确认' })) }, figState: {}, blindFresh: {}, admit: {}, papers: [] });
  M.student('全部'); M.canGroup = () => true;
  vm.runInContext(bank.replace(/\}\)\(\);\s*$/, 'V.__open = openCard;})();'), ctx, { filename: 'bank.js' });
  vm.runInContext(paper.replace(/\}\)\(\);\s*$/, 'V.__grade = gradeDialog;})();'), ctx, { filename: 'paper.js' });
  S.render = () => ctx.CTB.views.paper.render(document.view);
  return { document, M, S, H, V: ctx.CTB.views, $: id => document.getElementById(id), keyCount: () => handlers.get('keydown')?.size || 0 };
}
function mutate(text, before, after) { if (text.split(before).length !== 2) throw new Error('阴性锚点不唯一：' + before); return text.replace(before, after); }
async function lateRead(source, closeOnly) {
  const e = boot(source); let resolve;
  e.H.readFile = () => new Promise(done => { resolve = done; });
  e.V.bank.__open(e.M.cards[0]); e.$('dvMd').click();
  if (closeOnly) e.S.closeDrawer(); else e.S.help();
  resolve({ text: '晚到记录' }); await flush();
  return { hidden: e.$('drawerWrap').hidden, html: e.$('drawer').innerHTML };
}
async function gradeRound(paper, answer) {
  const e = boot(bankSource, paper);
  const baseListeners = e.keyCount();
  const b = { paperId: 'P20261205-01', student: '学生甲', subject: '数学', items: ['M0001', 'M0002', 'M0003'], results: { M0001: '错' } };
  e.V.paper.__grade(b.paperId, b);
  e.$('drawer').querySelector('.seg[data-res="M0002"]').querySelectorAll('button')[1].click();
  e.$('lgNote').value = '保留这条备注';
  const promise = e.$('lgAllYes').click(); await flush();
  const confirmOne = /还没判的 1 题/.test(e.$('drawerTitle').textContent);
  e.$(answer ? 'cfOk' : 'cfCancel').click(); await promise; await flush();
  const submit = e.$('lgSubmit'), note = e.$('lgNote')?.value;
  const values = ['M0001', 'M0002', 'M0003'].map(id => e.$('drawer').querySelector('.seg[data-res="' + id + '"]')?.querySelector('button.on')?.dataset.v || '');
  const result = { e, confirmOne, submit, note, values, listenerCount: e.keyCount() - baseListeners, done: e.$('lgDone')?.textContent };
  return result;
}
(async () => {
  {
    const e = boot(); e.V.bank.__open(e.M.cards[0]);
    A('同号卡详情只关联当前学生的待办', e.$('drawer').querySelectorAll('[data-pend]').map(x => x.dataset.pend).join() === 'T001');
    e.S.closeDrawer();
    const wrong = boot(mutate(bankSource, 'p.cardId === c.id && p.student === x.kid', 'p.cardId === c.id'));
    wrong.V.bank.__open(wrong.M.cards[0]);
    A('阴性：只按卡号关联会串入另一学生', wrong.$('drawer').querySelectorAll('[data-pend]').length === 2);
  }
  const late = await lateRead(bankSource, false), closed = await lateRead(bankSource, true);
  A('晚到错题记录不覆盖新开的帮助面板', /帮助/.test(late.html) && !/晚到记录/.test(late.html));
  A('关闭后晚到读取不重新打开面板', closed.hidden);
  const badBank = mutate(bankSource, '      if (request !== mdRequest || !S.drawerIsCurrent(owner)) return;', '');
  A('阴性：取消归属守卫会重现旧记录覆盖', /晚到记录/.test((await lateRead(badBank, false)).html));
  {
    const e = boot(); e.M.student('学生甲'); e.M.basketSet(['学生甲|M0001']); e.S.render();
    e.$('ppTitle').value = '合成专练'; e.$('ppAns').checked = false;
    e.$('ppClear').click();
    A('清空后已选题数和预览按钮同步变为空', e.M.basketCount() === 0 && /已选题（0）/.test(e.document.view.innerHTML) && e.$('ppPrev').disabled);
    A('清空仍保留编辑中的卷名和选项', e.$('ppTitle').value === '合成专练' && !e.$('ppAns').checked);
    e.document.view.querySelector('[data-auto="due"]').click();
    A('快速选题后重新显示实际题数并启用预览', e.M.basketCount() === 3 && /已选题（3）/.test(e.document.view.innerHTML) && !e.$('ppPrev').disabled);
    A('快捷圈题仍保留卷名', e.$('ppTitle').value === '合成专练');
  }
  const yes = await gradeRound(paperSource, true);
  A('批量确认只针对还没录也没点选的题', yes.confirmOne);
  A('确认后恢复回录表单和原备注', !!yes.submit && yes.note === '保留这条备注');
  A('保留已录与手选值，只填剩余题', yes.values.join() === '错,半对,对' && yes.done === '2');
  A('确认往返不堆积键盘监听', yes.listenerCount === 1);
  const cancel = await gradeRound(paperSource, false);
  A('取消批量确认也返回原表单，已选内容不丢', !!cancel.submit && cancel.values.join() === '错,半对,' && cancel.note === '保留这条备注');
  {
    const calls = []; let finish;
    yes.e.H.mark = (act, data) => { calls.push({ act, data }); return new Promise(done => { finish = done; }); };
    const handler = yes.submit.onclick;
    const pending = handler(); handler(); await flush();
    A('重复提交只发起一次批改', calls.length === 1 && calls[0].data.results === 'M0002=半对,M0003=对');
    yes.e.S.help(); finish({ code: 0, out: 'ok' }); await pending;
    A('旧提交返回后不关闭新的帮助面板', !yes.e.$('drawerWrap').hidden && /帮助/.test(yes.e.$('drawer').innerHTML));
  }
  /* 分批批改：首批成功、第二批失败后，「剩余全判对」只能补未判的题；
     已成功批次的判定已被记入 results/saved，不能稍后被批量入口重选成「对」并再次提交。 */
  {
    const e = boot();
    const b1 = { paperId: 'P20261205-11', student: '学生甲', subject: '数学', items: ['M0001'], results: {} };
    const b2 = { paperId: 'P20261205-12', student: '学生甲', subject: '物理', items: ['M0002'], results: {} };
    const b3 = { paperId: 'P20261205-13', student: '学生甲', subject: '化学', items: ['M0003'], results: {} };
    e.V.paper.__grade([b1.paperId, b2.paperId, b3.paperId], [b1, b2, b3]);
    const pick = (id, idx) => e.$('drawer').querySelector('.seg[data-res="' + id + '"]').querySelectorAll('button')[idx].click();
    pick('M0001', 2); // 错
    pick('M0002', 1); // 半对
    let calls = [], failSecond = true;
    e.H.mark = async (act, data) => {
      calls.push({ act, paper: data.paper, results: data.results });
      if (data.paper === b2.paperId && failSecond) { failSecond = false; return { code: 1, err: '合成第二批失败' }; }
      return { code: 0, out: '已回录 ' + data.paper };
    };
    await e.$('lgSubmit').click(); await flush();
    calls = [];
    const bulk = e.$('lgAllYes').click(); await flush();
    const confirmTitle = e.$('drawerTitle').textContent;
    e.$('cfOk').click(); await bulk; await flush();
    const valueOf = id => (e.$('drawer').querySelector('.seg[data-res="' + id + '"]')?.querySelector('button.on')?.dataset.v) || '';
    const vals = ['M0001', 'M0002', 'M0003'].map(valueOf).join(',');
    await e.$('lgSubmit').click(); await flush();
    A('分批批改部分成功后「剩余全判对」只处理尚未点选/入账的题', /还没判的 1 题/.test(confirmTitle), confirmTitle);
    A('已成功批次的判定保留，不被「全判对」改写', vals === '错,半对,对', vals);
    A('重试只提交尚未成功的批次，不重复提交已成功批次',
      calls.length === 2 && calls.every(c => c.paper !== b1.paperId) &&
      calls.some(c => c.paper === b2.paperId && c.results === 'M0002=半对') &&
      calls.some(c => c.paper === b3.paperId && c.results === 'M0003=对'), JSON.stringify(calls));
  }
  const oldPaper = mutate(paperSource, '          gradeDialog(paperId, b, Object.assign({}, resume, { saved: Object.assign({}, saved) }));', '          /* 旧版未恢复表单 */');
  const old = await gradeRound(oldPaper, true);
  A('阴性：旧确认流程丢失提交表单', !old.submit);
  A('测试未改写视图源码', read('views/bank.js') === bankSource && read('views/paper.js') === paperSource);
  console.log('RESULT=' + (failed ? 'FAIL' : 'PASS') + ' 断言=' + count + ' 失败=' + failed);
  process.exitCode = failed ? 1 : 0;
})().catch(err => { console.error(err.stack || err); process.exitCode = 1; });
