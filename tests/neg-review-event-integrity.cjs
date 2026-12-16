#!/usr/bin/env node
/* 真实模型 + 合成卡 + 内存存储：跳过、速测身份、恢复与分组批改完整性。 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(ROOT, 'src/app/js/model.js'), 'utf8');
let assertions = 0, failures = 0;
function A(name, ok) { assertions++; if (!ok) failures++; console.log((ok ? '[OK] ' : '[FAIL] ') + name); }
function boot(store = new Map(), code = source) {
  const ctx = {
    console, setTimeout, clearTimeout,
    localStorage: { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/app/js/util.js'), 'utf8'), ctx);
  ctx.CTB.host = { asset: x => x, relPath: x => x };
  let kidMode = false;
  ctx.CTB.shell = { kidMode: () => kidMode };
  vm.runInContext(code, ctx);
  const M = ctx.CTB.model;
  const state = {
    data: ['学生甲', '学生乙'].map(name => ({ name, subjects: [{ name: '数学', items: ['M0001', 'M0002', 'M0003'].map(id => ({ id, status: '在册', reviewCount: 0, question: '合成题' })) }] })),
    admit: {}, blindFresh: {}, figState: {},
  };
  M.applyState(state); M.student('全部');
  return { M, ctx, state, store, mode: on => { kidMode = on; } };
}
function replaceOnce(text, before, after) {
  if (text.split(before).length !== 2) throw new Error('阴性变异锚点不唯一：' + before);
  return text.replace(before, after);
}
const durableGuard = `    /* 恢复副本必须可读回；U.lsSet 的通用容错不能使首次写入在无恢复凭据时继续。 */
    let durable;
    try { durable = JSON.parse(localStorage.getItem(M.SESSION_KEY)); } catch (_) { }
    if (!durable || durable.cram !== true || durable.practiceId !== s.practiceId ||
      JSON.stringify(durable.cramRequests) !== JSON.stringify(s.cramRequests)) {
      throw new Error('突击保存已中止：本机草稿未能可靠保存，请检查浏览器存储空间后重试。本次未发送新的提交请求。');
    }
`;
async function storageProbe(kind, code = source) {
  const e = boot(new Map(), code), calls = [];
  e.M.student('学生甲'); e.M.startSession(e.M.cardsOf().slice(0, 1), { cram: true }); e.M.sessionGrade('对');
  const old = e.store.get(e.M.SESSION_KEY), storage = e.ctx.localStorage;
  const get = storage.getItem, set = storage.setItem;
  if (kind === 'set-throw') storage.setItem = () => { throw new Error('QuotaExceededError'); };
  if (kind === 'set-noop') storage.setItem = () => {};
  if (kind === 'get-throw') storage.getItem = () => { throw new Error('SecurityError'); };
  e.ctx.CTB.host.mark = async (action, payload) => { calls.push({ action, payload }); return { code: 0, out: 'C20261211-03' }; };
  let error = ''; try { await e.M.endSession(); } catch (err) { error = err.message; }
  storage.getItem = get; storage.setItem = set;
  return { e, calls, old, error };
}
async function skipProbe(code) {
  const e = boot(new Map(), code), calls = [];
  e.M.student('学生甲'); e.M.startSession(e.M.cardsOf().slice(0, 2));
  e.M.sessionSkip(); e.M.sessionGrade('对');
  const count = e.M.sessionPendingCount(), groups = Object.keys(e.M.sessionGroups());
  e.ctx.CTB.host.mark = async (act, data) => { calls.push({ act, data }); return { code: 0, out: act === '组卷' ? 'P20261205-01' : 'ok' }; };
  await e.M.endSession();
  return { count, groups, calls };
}
(async () => {
  const p = await skipProbe(source);
  A('跳过后判分只产生一条有效结果', p.count === 1 && p.groups.join() === '学生甲|数学');
  A('跳过题不进入组卷或批改', p.calls.length === 2 && p.calls[0].data.ids === 'M0002' && p.calls[1].data.results === 'M0002=对');
  {
    const e = boot(); e.M.student('学生甲'); e.M.startSession(e.M.cardsOf(), { quick: true });
    A('速测开场首次存储即有身份', JSON.parse(e.store.get('ctb2.session')).quick === true);
    e.M.sessionGrade('对');
    const restored = boot(e.store); restored.M.student('学生乙');
    const r = restored.M.restoreSession();
    A('切学生后恢复不丢其他学生的会话与速测身份', r.restored && r.dropped === 0 && restored.M.session.quick && restored.M.session.queue.length === 3 && restored.M.sessionPendingCount() === 1);
    let writes = 0, rejected = false;
    restored.ctx.CTB.host.mark = async () => { writes++; return { code: 0, out: 'P20261205-01' }; };
    try { await restored.M.endSession(); } catch (err) { rejected = /速测/.test(err.message); }
    A('模型入口也拒绝速测落库，零工具调用', rejected && writes === 0);
  }
  {
    const e = boot(); e.M.student('学生甲'); e.M.startSession(e.M.cardsOf().slice(0, 2));
    e.M.sessionGrade('错'); e.M.sessionGrade('对'); e.M.sessionDrop(['学生甲|M0001']); e.M.sessionUndo();
    A('剔除后撤销不会复活被剔判定', !Object.values(e.M.session.results).some(r => r.id === 'M0001') && !e.M.session.gradeLog.some(r => r.id === 'M0001'));
  }
  {
    const e = boot(); e.M.student('学生甲'); e.M.startSession(e.M.cardsOf());
    e.M.sessionGrade('对'); e.M.sessionGrade('错');
    const restored = boot(e.store);
    restored.state.data[0].subjects[0].items.shift(); restored.M.applyState(restored.state);
    const r = restored.M.restoreSession();
    A('恢复时移除已消失的前题后重算进度', r.dropped === 1 && restored.M.session.idx === 1 && restored.M.session.queue[1].card.id === 'M0003');
    restored.M.sessionUndo();
    A('删卡后撤销只回到仍在库的那道题', restored.M.session.idx === 0 && Object.keys(restored.M.session.results).length === 0);
  }
  {
    const e = boot(); e.M.student('学生甲'); const cards = e.M.cardsOf().slice(0, 1);
    e.M.startSession([cards[0], Object.assign({}, cards[0], { _rq: 1 })]);
    e.M.sessionGrade('错');
    const restored = boot(e.store); restored.M.restoreSession();
    A('重开保留队尾重做标记，防止无限重排', restored.M.session.queue[1]._rq === 1 && restored.M.session.queue[0] !== restored.M.session.queue[1]);
  }
  {
    const e = boot(), calls = []; e.M.student('学生甲'); e.M.startSession(e.M.cardsOf().slice(0, 2));
    e.ctx.CTB.util.today = () => '2026-12-03'; e.mode(true); e.M.sessionGrade('对');
    e.ctx.CTB.util.today = () => '2026-12-04'; e.mode(false); e.M.sessionGrade('错');
    e.ctx.CTB.util.today = () => '2026-12-05';
    let failSecond = true;
    e.ctx.CTB.host.mark = async (act, data) => {
      calls.push({ act, data });
      if (act === '批改' && data.results === 'M0002=错' && failSecond) { failSecond = false; return { code: 1, err: '合成失败' }; }
      return { code: 0, out: act === '组卷' ? 'P20261205-02' : 'ok' };
    };
    let failed = false; try { await e.M.endSession(); } catch { failed = true; }
    const grades = calls.filter(x => x.act === '批改');
    A('落库沿用每条判分当时的日期和判分者', grades[0].data.date === '2026-12-03' && grades[0].data.by === '孩子' && grades[1].data.date === '2026-12-04' && grades[1].data.by === '家长');
    A('部分批改失败后只保留未完成判分', failed && e.M.sessionPendingCount() === 1 && e.M.session.committed['学生甲|数学'].list[0].id === 'M0002');
    await e.M.endSession();
    A('重试不重复组卷或重复已成功的判分', calls.filter(x => x.act === '组卷').length === 1 && calls.filter(x => x.act === '批改' && x.data.results === 'M0001=对').length === 1 && e.M.session === null);
  }
  {
    /* 防重复拦截的题号在错误输出第二行，后面还有多行说明；模型层摘要不能截尾丢题号，
       否则 review.js 的确认/剔除分支拿不到 ids。 */
    const e = boot(); e.M.student('学生甲'); e.M.startSession(e.M.cardsOf().slice(0, 2));
    e.M.sessionGrade('对'); e.M.sessionGrade('对');
    e.ctx.CTB.host.mark = async act => {
      if (act === '组卷') {
        return { code: 2, err: '✖ 防重复组卷拦截：2/2 题在最近 7 天内已经印过卷（自 2026-12-09 起）\n' +
          '   M0001[P20261215-01 2026-12-15 待批改] M0002[P20261215-01 2026-12-15 待批改]\n' +
          '   为什么拦：同一套题短期内重印会污染掌握判定。\n' + '   说明'.repeat(160) };
      }
      return { code: 0, out: 'ok' };
    };
    let message = '';
    try { await e.M.endSession(); } catch (err) { message = err.message; }
    A('组卷错误摘要保留次行题号，不被尾部截断丢失',
      /防重复组卷拦截/.test(message) && /M0001/.test(message) && /M0002/.test(message), message.slice(0, 140));
  }
  {
    const e = boot(), calls = []; e.M.student('学生甲');
    e.M.startSession(e.M.cardsOf().slice(0, 2), { cram: true });
    const originalId = e.M.session.practiceId;
    e.M.sessionGrade('错'); e.M.sessionGrade('对');
    const restored = boot(e.store); restored.M.student('学生乙'); restored.M.restoreSession();
    A('突击草稿恢复保留身份、会话ID与跨学生判定', restored.M.session.cram === true && restored.M.session.practiceId === originalId && restored.M.sessionPendingCount() === 2);
    let failure = true;
    restored.ctx.CTB.host.mark = async (act, data) => {
      calls.push({ act, data });
      if (failure) { failure = false; return { code: 1, err: '合成写入失败' }; }
      return { code: 0, out: '已记录 C20261211-01' };
    };
    let rejected = false; try { await restored.M.endSession(); } catch { rejected = true; }
    A('突击写入失败保留两条判定与草稿', rejected && restored.M.sessionPendingCount() === 2 && restored.store.has('ctb2.session'));
    const out = await restored.M.endSession();
    A('突击重试仅发突击动作且会话键稳定，不发正式组卷或批改', calls.length === 2 && calls.every(c => c.act === '突击') && calls[0].data.session === calls[1].data.session);
    A('突击沿用原题所属学生并在成功后清理草稿', calls[1].data.student === '学生甲' && out[0].startsWith('C20261211-01') && restored.M.session === null && !restored.store.has('ctb2.session'));
    const noCramSave = replaceOnce(source, '      cram: s.cram === true,', '');
    const n = boot(new Map(), noCramSave); n.M.startSession(n.M.cardsOf().slice(0, 1), { cram: true });
    const r = boot(n.store, noCramSave); r.M.restoreSession();
    A('阴性：漏存突击身份会退化为正式复习，恢复判据能检出', r.M.session.cram !== true);
  }
  {
    const e = boot(), calls = []; e.M.student('全部');
    e.M.startSession([e.M.cards[0], e.M.cards[3]], { cram: true });
    e.M.sessionGrade('对'); e.M.sessionGrade('错');
    let second = true;
    e.ctx.CTB.host.mark = async (act, data) => {
      calls.push({ act, data });
      if (data.student === '学生乙' && second) { second = false; return { code: 1, err: '第二组失败' }; }
      return { code: 0, out: 'C20261211-02' };
    };
    try { await e.M.endSession(); } catch { }
    A('突击部分成功只留下失败学生的判定', e.M.sessionPendingCount() === 1 && Object.values(e.M.session.results)[0].kid === '学生乙');
    await e.M.endSession();
    A('突击第二组重试不重发已成功学生', calls.filter(x => x.data.student === '学生甲').length === 1 && calls.filter(x => x.data.student === '学生乙').length === 2);
  }
  {
    const { pathToFileURL } = require('url');
    const C = await import(pathToFileURL(path.join(ROOT, 'src/tools/_突击练习.mjs')).href);
    const e = boot(); e.M.student('学生甲'); e.M.startSession(e.M.cardsOf().slice(0, 2), { cram: true });
    e.M.sessionGrade('对'); e.M.sessionGrade('错');
    let log = { version: 1, events: [] }, lost = true; const calls = [];
    const host = async (action, p) => {
      calls.push(JSON.stringify(p));
      const planned = C.planCramRecord(log, { student: p.student, subject: p.subject, sessionId: p.session,
        date: p.date, results: C.parseCramResults(p.results), by: p.by, note: p.note }, '2026-12-11T01:02:03.000Z');
      log = planned.log;
      if (lost) { lost = false; return { code: 0, out: '' }; }
      return { code: 0, out: planned.paperId };
    };
    e.ctx.CTB.host.mark = host;
    let uncertain = false; try { await e.M.endSession(); } catch { uncertain = true; }
    const snapshot = e.store.get('ctb2.session');
    A('已提交丢回执仍保留首次发送的完整请求', uncertain && log.events.length === 1 && Object.keys(JSON.parse(snapshot).cramRequests).length === 1);
    for (const removeAll of [false, true]) {
      e.store.set('ctb2.session', snapshot);
      const recovered = boot(e.store);
      recovered.state.data[0].subjects[0].items = removeAll ? [] : recovered.state.data[0].subjects[0].items.filter(c => c.id !== 'M0001');
      recovered.M.applyState(recovered.state); const r = recovered.M.restoreSession();
      recovered.ctx.CTB.util.today = () => '2026-12-12'; recovered.ctx.CTB.host.mark = host;
      const written = await recovered.M.endSession();
      A('丢回执后' + (removeAll ? '所有已发送卡消失' : '一张已发送卡消失') + '仍按原输入结清唯一记录', r.restored && r.dropped === (removeAll ? 2 : 1) && written.length === 1 && log.events.length === 1 && recovered.M.session === null && calls[calls.length - 1] === calls[0]);
    }
    const noFreezeSave = replaceOnce(replaceOnce(source, durableGuard, ''), '      cramRequests: s.cramRequests || {},', '');
    const saved = JSON.parse(snapshot); delete saved.cramRequests; e.store.set('ctb2.session', JSON.stringify(saved));
    const old = boot(e.store, noFreezeSave); old.state.data[0].subjects[0].items.shift(); old.M.applyState(old.state); old.M.restoreSession(); old.ctx.CTB.host.mark = host;
    let conflict = false; try { await old.M.endSession(); } catch (error) { conflict = /输入冲突/.test(error.message); }
    A('阴性：漏存首次请求后删卡恢复再次触发同会话输入冲突', conflict && log.events.length === 1);
  }
  {
    const noDurableGuard = replaceOnce(source, durableGuard, '');
    for (const kind of ['set-throw', 'set-noop', 'get-throw']) {
      const p = await storageProbe(kind);
      A('突击草稿' + kind + '在首次host提交前响亮拒绝', /草稿未能可靠保存/.test(p.error) && p.calls.length === 0);
      const saved = JSON.parse(p.e.store.get(p.e.M.SESSION_KEY));
      A('存储异常' + kind + '保留内存判定及有效草稿', p.e.M.sessionPendingCount() === 1 && (kind === 'get-throw' ? Object.keys(saved.cramRequests).length === 1 : p.e.store.get(p.e.M.SESSION_KEY) === p.old));
      const frozen = JSON.stringify(Object.values(p.e.M.session.cramRequests)[0].payload);
      await p.e.M.endSession();
      A('存储恢复' + kind + '沿用冻结输入完成一次提交', p.calls.length === 1 && JSON.stringify(p.calls[0].payload) === frozen && p.e.M.session === null && !p.e.store.has(p.e.M.SESSION_KEY));
      const n = await storageProbe(kind, noDurableGuard);
      A('阴性：删掉读回保护后' + kind + '仍会直接提交', n.calls.length === 1 && !n.error);
    }
    const normal = await storageProbe('normal');
    A('正常可读回草稿只提交一次并清理会话', normal.calls.length === 1 && !normal.error && normal.e.M.session === null && !normal.e.store.has(normal.e.M.SESSION_KEY));
  }
  {
    const noSkipGuard = replaceOnce(source, "      if (ev.kind === 'skip' || !ev.id || !ev.kid || !ev.subject || !['对', '半对', '错'].includes(ev.res)) continue;", '');
    const p = await skipProbe(noSkipGuard);
    A('阴性：旧跳过行为产生幽灵判分和无效组', p.count === 2 && p.groups.includes('undefined|undefined'));
    const noQuickSave = replaceOnce(source, '      quick: s.quick === true,', '');
    const e = boot(new Map(), noQuickSave); e.M.startSession(e.M.cardsOf().slice(0, 1), { quick: true });
    const r = boot(e.store, noQuickSave); r.M.restoreSession();
    A('阴性：漏存速测身份可被恢复断言抓住', r.M.session.quick !== true);
    const filteredRestore = replaceOnce(source, 'const x = M.cards.find(', 'const x = M.cardsOf().find(');
    const b = boot(new Map(), filteredRestore); b.M.student('学生甲'); b.M.startSession(b.M.cardsOf()); b.M.student('学生乙');
    A('阴性：按当前学生恢复会误丢仍在库的会话', !b.M.restoreSession().restored);
  }
  A('测试未改写磁盘源码', fs.readFileSync(path.join(ROOT, 'src/app/js/model.js'), 'utf8') === source);
  console.log('RESULT=' + (failures ? 'FAIL' : 'PASS') + ' 断言=' + assertions + ' 失败=' + failures);
  process.exitCode = failures ? 1 : 0;
})().catch(err => { console.error(err.stack || err); process.exitCode = 1; });
