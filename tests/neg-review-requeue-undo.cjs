#!/usr/bin/env node
/**
 * 阴性用例（2026-12-01 · P0）：复习流「判错的题队尾再做一遍」⇒ **第一次判定被吞**。
 *
 * 缺陷（修前）：
 *   `s.results` 按**卡号**索引（kid|subject|id ⇒ 一张卡一条），而复习流有
 *   「判错的题队尾再做一遍」（`ctb2.rq`，默认开）⇒ **同一张卡在一场里会被判两次**。
 *   修前第二次判定直接覆盖第一次（`results[k] = {...}`），
 *   而 `sessionUndo` 只知道"删掉这一条" ⇒ **一次撤销把两次判定一起抹掉**。
 *   实测（2026-12-01，用修前源码复现）：
 *     第一次判「错」→ results = {M0001: 错}
 *     第二次判「对」→ results = {M0001: 对}   ← 第一次的「错」没了
 *     撤销一次       → results = {}            ← 两次判定一起没了
 *   后果：孩子第一次做错、订正后做对，界面只记「对」⇒ 连对次数虚高、
 *         建议复习日被推后、掌握判定提前；而用户以为「撤销只撤最后一次」，
 *         按一次 U 就丢掉两题判定。
 *
 * 修法（2026-12-01）：**统一事件栈** `s.gradeLog`（判定与跳过各一条，带 idxBefore），
 *   `s.results` 改为**由 gradeLog 派生**的视图（每卡取最后一次判定）；
 *   撤销 = pop 最后一个事件 → 重建 results ⇒ 第一次的判定精确恢复。
 *
 * 本用例覆盖：
 *   A 判错→队尾重做→判对：第一次的「错」不被吞（results 里体现为"最终判定=对"，
 *     但 gradeLog 里两条都在）；撤销一次 ⇒ 精确回到「错」，且只撤最后一次；
 *   B 「谁判的」字段落进 results（UX-10 的徽章恒不显示的老坑）；
 *   C 跳过也进事件栈：跳过→撤销 ⇒ 回到那道被跳过的题（不是上一题），且跳过标记被清；
 *   D 崩溃恢复后事件栈仍在（撤销语义跨进程保持）；
 *   E 阴性自证：把 gradeLog 事件栈掏成"直接覆盖"的老写法 ⇒ 上面几条断言当场变红。
 *
 * 全部数据在内存合成；不读取用户库、不起浏览器/服务端、不写任何文件。
 * 用法：node tests\neg-review-requeue-undo.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
let worst = 0, passed = 0;
const A = (n, ok, d) => { passed++; console.log(`${ok ? '[OK]  ' : '[FAIL]'} ${n}${d !== undefined ? '  → ' + String(d).slice(0, 240) : ''}`); if (!ok) worst++; };
const read = f => fs.readFileSync(path.join(ROOT, 'src', 'app', 'js', f), 'utf8');
const SESSION_KEY = 'ctb2.session';

function makeStore() {
  const m = new Map();
  return {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: k => m.delete(k),
    _dump: () => m.get(SESSION_KEY) || null,
  };
}

function makeEnv(store, overrides) {
  const ov = overrides || {};
  const CTB = {};
  const nodes = {};
  const ctx = {
    CTB, console, setTimeout, clearTimeout, setInterval, clearInterval, Date, Math, JSON, Promise,
    localStorage: store,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
  };
  ctx.addEventListener = () => { };
  ctx.removeEventListener = () => { };
  ctx.window = ctx; ctx.globalThis = ctx; ctx.window.CTB = CTB;
  ctx.document = {
    addEventListener() { }, removeEventListener() { }, documentElement: {}, body: {},
    createElement: () => ({ style: {}, addEventListener() { }, appendChild() { } }),
  };
  vm.createContext(ctx);
  const load = (f, src) => vm.runInContext(src || ov[f] || read(f), ctx, { filename: f });
  for (const f of ['util.js', 'host.js', 'model.js']) load(f);
  return { CTB, M: CTB.model, store };
}

const stateWith = cards => ({
  data: [{ name: '测试生', subjects: [{ name: '数学', items: cards }] }],
  admit: {}, blindFresh: {}, figState: {},
});
const mkCard = id => ({
  id, status: '在册', question: '1+1', stemHtml: '<p>1+1</p>', img: null,
  reviewStatus: '未复习', reviewCount: 0, passStreak: 0, causeConfirmed: false,
});

/* 「判错的题队尾再做一遍」在 review.js 里就是这么实现的：判错时把一份带 _rq 标记的副本 push 到队尾。 */
function requeueWrong(s) {
  const x = s.queue[s.idx];
  if (!x) return;
  s.queue.push(Object.assign({}, x, { _rq: 1 }));
}

(async () => {
  /* ══ A · 判错 → 队尾重做 → 判对 → 撤销一次 ══ */
  console.log('== A · 同一张卡判两次：撤销只撤最后一次 ==');
  {
    const store = makeStore();
    const env = makeEnv(store);
    env.M.applyState(stateWith([mkCard('M0001')]));
    env.M.startSession(env.M.cardsOf().slice(0, 1));
    const s = env.M.session;

    requeueWrong(s);
    env.M.sessionGrade('错');
    A('A1 第一次判「错」已记录', s.results['测试生|数学|M0001'] && s.results['测试生|数学|M0001'].res === '错', JSON.stringify(s.results));

    s.idx = 1;                       // 走到队尾那份重排副本
    env.M.sessionGrade('对');
    A('A2 第二次判「对」后 results 显示最终判定=对', s.results['测试生|数学|M0001'].res === '对', JSON.stringify(s.results));

    const log = s.gradeLog || [];
    A('★ A3 事件栈里两次判定都在（第一次没被吞）', log.length === 2 && log[0].res === '错' && log[1].res === '对', 'gradeLog=' + JSON.stringify(log.map(x => x.res)));

    env.M.sessionUndo();
    A('★ A4 撤销一次 ⇒ 精确回到第一次的「错」', s.results['测试生|数学|M0001'] && s.results['测试生|数学|M0001'].res === '错', JSON.stringify(s.results));
    A('★ A5 撤销只撤了最后一次（事件栈剩 1 条）', (s.gradeLog || []).length === 1 && s.gradeLog[0].res === '错', 'gradeLog=' + JSON.stringify((s.gradeLog || []).map(x => x.res)));
    A('A6 撤销后 idx 回到重排副本的位置（1）', s.idx === 1, 'idx=' + s.idx);

    env.M.sessionUndo();
    A('A7 再撤一次 ⇒ 全部清空', Object.keys(s.results).length === 0 && (s.gradeLog || []).length === 0, JSON.stringify(s.results));
  }

  /* ══ B · 「谁判的」字段落进 results（UX-10 的徽章恒不显示的老坑） ══ */
  console.log('\n== B · 「谁判的」写进 results ==');
  {
    const store = makeStore();
    const env = makeEnv(store);
    env.M.applyState(stateWith([mkCard('M0001')]));
    env.M.startSession(env.M.cardsOf().slice(0, 1));
    env.M.sessionGrade('对');
    const r = env.M.session.results['测试生|数学|M0001'];
    A('★ B1 results 里有 by 字段（结算屏的「👦判/👩‍家长判」徽章靠它）', !!(r && r.by), JSON.stringify(r));
    A('B2 by 取值是「家长」或「孩子」', r && (r.by === '家长' || r.by === '孩子'), 'by=' + (r && r.by));
  }

  /* ══ C · 跳过也进事件栈 ══ */
  console.log('\n== C · 跳过 → 撤销 ⇒ 回到那道被跳过的题 ==');
  {
    const store = makeStore();
    const env = makeEnv(store);
    env.M.applyState(stateWith([mkCard('M0001'), mkCard('M0002')]));
    env.M.startSession(env.M.cardsOf().slice(0, 2));
    const s = env.M.session;

    env.M.sessionGrade('对');       // 第 1 题判了
    env.M.sessionSkip();            // 第 2 题跳过
    A('C1 跳过计数 = 1', env.M.sessionSkippedCount() === 1, 'skipped=' + env.M.sessionSkippedCount());
    A('C2 idx 前进到队尾', s.idx === 2, 'idx=' + s.idx);

    env.M.sessionUndo();
    A('★ C3 撤销「跳过」⇒ 回到那道被跳过的题（idx=1，不是 0）', s.idx === 1, 'idx=' + s.idx);
    A('★ C4 那道题的跳过标记被清（不再是「已跳过」）', env.M.sessionSkippedCount() === 0, 'skipped=' + env.M.sessionSkippedCount());
    A('C5 第 1 题的判定还在（撤销跳过不该动它）', Object.keys(s.results).length === 1, JSON.stringify(s.results));
  }

  /* ══ D · 崩溃恢复后事件栈仍在 ══ */
  console.log('\n== D · 崩溃恢复 ⇒ 事件栈与撤销语义保持 ==');
  {
    const store = makeStore();
    const env1 = makeEnv(store);
    env1.M.applyState(stateWith([mkCard('M0001')]));
    env1.M.startSession(env1.M.cardsOf().slice(0, 1));
    requeueWrong(env1.M.session);
    env1.M.sessionGrade('错');
    env1.M.session.idx = 1;
    env1.M.sessionGrade('对');

    const env2 = makeEnv(store);     // 同一 store = 模拟崩溃后重开
    env2.M.applyState(stateWith([mkCard('M0001')]));
    const rs = env2.M.restoreSession();
    A('D1 恢复成功', rs && rs.restored === true, JSON.stringify(rs));
    A('★ D2 事件栈恢复（两条判定都在）', env2.M.session.gradeLog && env2.M.session.gradeLog.length === 2, 'gradeLog=' + JSON.stringify((env2.M.session.gradeLog || []).map(x => x.res)));
    env2.M.sessionUndo();
    A('★ D3 恢复后撤销 ⇒ 精确回到「错」', env2.M.session.results['测试生|数学|M0001'] && env2.M.session.results['测试生|数学|M0001'].res === '错', JSON.stringify(env2.M.session.results));
  }

  /* ══ E · 阴性自证：掏掉事件栈 ⇒ 回到"直接覆盖"的老写法 ⇒ 上面几条当场变红 ══ */
  console.log('\n== E · 阴性自证：判据必须真的会红 ==');
  {
    const src = read('model.js');
    /* 老写法：results[k] = {...} 直接覆盖，没有事件栈 */
    const broken = src.replace(
      /const rebuildResults = \(s\) => \{[\s\S]*?\n  \};/,
      'const rebuildResults = (s) => { const r = {}; for (const ev of (s.gradeLog || [])) { r[ev.key] = { id: ev.id, kid: ev.kid, subject: ev.subject, res: ev.res, date: ev.date }; } return r; };')
      .replace(/s\.gradeLog\.push\(\{[\s\S]*?\n    \}\);/,
        's.results[k] = { id: ref.card.id, kid: ref.kid, subject: ref.subject, res: res, date: U.today() };');
    A('E1 掏得动（锚点匹配）', broken !== src, broken === src ? '锚点没匹配——用例与实现脱钩' : '已构造坏版本');
    if (broken !== src) {
      const store = makeStore();
      const env = makeEnv(store, { 'model.js': broken });
      env.M.applyState(stateWith([mkCard('M0001')]));
      env.M.startSession(env.M.cardsOf().slice(0, 1));
      const s = env.M.session;
      requeueWrong(s);
      env.M.sessionGrade('错');
      s.idx = 1;
      env.M.sessionGrade('对');
      const hasBoth = (s.gradeLog || []).length === 2;
      A('★★ E2 坏版本下事件栈不再保留两次判定（= 主判据会红）', !hasBoth, 'gradeLog=' + JSON.stringify((s.gradeLog || []).map(x => x.res)));
      env.M.sessionUndo();
      const backToWrong = s.results['测试生|数学|M0001'] && s.results['测试生|数学|M0001'].res === '错';
      A('★★ E3 坏版本下撤销后回不到「错」（= 主判据会红）', !backToWrong, JSON.stringify(s.results));
    }
  }

  console.log('\n──────────────────────────────');
  console.log(worst === 0 ? 'RESULT=PASS 断言=' + passed : 'RESULT=FAIL 断言=' + passed + ' 失败=' + worst);
  process.exit(worst === 0 ? 0 : 1);
})().catch(e => { console.error('✖ 用例自身异常：' + (e && e.stack || e)); process.exit(1); });
