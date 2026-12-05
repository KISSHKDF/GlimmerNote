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
