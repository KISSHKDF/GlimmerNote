/* 阴性对照：2026-10-12 修的四个前端缺陷（BUG-11/12/06/05 + BUG-15）
 * 载入真实 util.js/model.js（内存沙箱），自行合成双学生同号卡与会话状态，不读取用户库。
 * 每条都带"改前必红"的自证，判据不是恒假。
 */
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rd = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const modelSource = rd('src/app/js/model.js');
let pass = 0, fail = 0;
const A = (label, ok, extra = '') => {
  if (ok) { pass++; console.log('  [OK]  ' + label + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  [FAIL] ' + label + (extra ? '  → ' + extra : '')); }
};

/* 同号与足量队列是本测试的输入，不能要求当前用户库碰巧具备它们。
   形状与生成状态.mjs 的输出相同；所有操作仍由真实 model.js 执行。 */
const state = {
  data: ['学生甲', '学生乙'].map(name => ({ name, subjects: [{ name: '数学', items:
    ['M0001', 'M0002', 'M0003', 'M0004'].map(id => ({ id, status: '在册', reviews: [] })) }] })),
  papers: [], pending: { items: [], doneItems: [] }, blindFresh: {}, figState: {}, admit: {},
};

/* ---- 内存沙箱：加载真实 util.js + model.js，注入桩 host ---- */
function loadModel(student, opts = {}) {
  const calls = { mark: [] };
  let gradeFailures = opts.gradeFailures || 0;
  const CTB = {
    host: {
      mode: 'shell', root: '', asset: r => String(r || ''),
      relPath: r => String(r || ''),
      mark: async (a, f) => {
        calls.mark.push({ a, f });
        if (a === '批改' && gradeFailures > 0) { gradeFailures--; return { code: 1, err: '合成批改失败' }; }
        return { code: 0, out: '已入账 P20261012-01' };
      },
      pendingResolve: async () => ({ ok: true, results: [], state: null }),
      pendingAdd: async () => ({ ok: true }),
    },
    util: {}, model: {}, shell: { toast() { }, currentRoute: () => 'review' },
    views: { pending: { localSet() { } } },
  };
  const storage = opts.storage || memLS();
  const sandbox = { CTB, console, setTimeout, clearTimeout, Date, Math, JSON, localStorage: storage, window: { addEventListener() { } } };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(rd('src/app/js/util.js'), sandbox, { filename: 'util.js' });
  vm.runInContext(opts.source || modelSource, sandbox, { filename: 'model.js' });
  CTB.util = sandbox.CTB.util;
  const M = sandbox.CTB.model;
  M.applyState(JSON.parse(JSON.stringify(state)));
  if (student) M.student(student);
  return { M, calls, CTB, storage };
}
function memLS() {
  const m = {};
  return { getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: k => { delete m[k]; }, };
}

/* ════════ BUG-11：组卷篮必须用 kid|id，不能跨孩子串题 ════════ */
console.log('═══ BUG-11 组卷篮串题 ═══');
{
  const dupIds = {};
  for (const kid of state.data) for (const sj of kid.subjects) for (const c of (sj.items || [])) (dupIds[c.id] = dupIds[c.id] || []).push(kid.name);
  const collides = Object.entries(dupIds).filter(([, v]) => new Set(v).size > 1);
  A('前置：合成状态确有跨孩子重号卡号', collides.length === 4, collides.length + ' 个（如 ' + collides.slice(0, 3).map(([k]) => k).join(',') + '）');

  const { M } = loadModel('全部');
  /* 从合成状态取真实模型里的 cardRef，身份与队列键都由 applyState 生成。 */
  const kidA = [...new Set(collides[0][1])][0], kidB = [...new Set(collides[0][1])][1];
  const id = collides[0][0];
  const cA = M.cards.find(c => c.card.id === id && c.kid === kidA);
  const cB = M.cards.find(c => c.card.id === id && c.kid === kidB);
  M.basketClear();
  M.basketToggle(cA);                                   // 只把「kidA·重号卡」入篮
  const got = M.basketCards();
  A('只入篮一张 ' + kidA + ' 的卡 → 捞出 1 张', got.length === 1, '实际 ' + got.length + ' 张：' + got.map(x => x.key).join(','));
  A('捞出的正是那一张（不是另一个孩子的）', got.length === 1 && got[0].kid === kidA && got[0].card.id === id);

  // 旧格式裸 id 的迁移：单孩子档可迁移，「全部」档必须拒绝猜
  const { M: M2 } = loadModel('全部');
  M2.basketClear();
  M2.basketSet([id]);                                   // 模拟旧格式
  M2.basketMigrate();
  const after = M2.basket();
  A('「全部」档的旧裸 id 不猜归属（宁少不错）', after.length === 0, '迁移后 ' + JSON.stringify(after));

  const { M: M3 } = loadModel(kidA);
  M3.basketSet([id]);
  M3.basketMigrate();
  A('单孩子档的旧裸 id 正确迁移成 kid|id', M3.basket().length === 1 && M3.basket()[0] === kidA + '|' + id, JSON.stringify(M3.basket()));
}

/* ════════ BUG-12：组卷成功、批改失败后判定不能丢 ════════ */
console.log('\n═══ BUG-12 判定丢失死路 ═══');
{
  const { M, calls, storage } = loadModel('学生甲', { gradeFailures: 1 });
  const s = M.startSession(M.cardsOf().slice(0, 2));
  M.sessionGrade('对'); M.sessionGrade('错');
  A('判完两题 results=2', Object.keys(s.results).length === 2);
  let error = null;
  try { await M.endSession(); } catch (e) { error = e; }
  A('真实 endSession 走到组卷成功、批改失败', /合成批改失败/.test(String(error && error.message)) && calls.mark.map(c => c.a).join(',') === '组卷,批改');
  A('批改失败后 results=0（改前的坑）', Object.keys(s.results).length === 0);
  A('但 sessionPendingCount 仍数得到 2 条待落库', M.sessionPendingCount() === 2, '实测 ' + M.sessionPendingCount());
  A('结算屏的 rows 判据改用 pendingN 后按钮会出现', M.sessionPendingCount() > 0);
  A('sessionOutstanding 能列出欠账的组', M.sessionOutstanding().some(g => g.kid === '学生甲' && g.n === 2), JSON.stringify(M.sessionOutstanding()));
  // committed 里那些题必须仍能被 endSession 取回补批改
  A('committed 里 2 条判定仍在', s.committed['学生甲|数学'].list.length === 2);
  const resumed = loadModel('学生甲', { storage });
  const restored = resumed.M.restoreSession();
  A('新模型从持久化状态恢复两条欠账', restored.restored && restored.dropped === 0 && resumed.M.sessionPendingCount() === 2);
  const written = await resumed.M.endSession();
  A('失败重试只补批改、不重复组卷', resumed.calls.mark.length === 1 && resumed.calls.mark[0].a === '批改' && written.length === 1);
  A('重试保留两题判定与既有批次号', resumed.calls.mark[0].f.paper === 'P20261012-01' && resumed.calls.mark[0].f.results === 'M0001=对,M0002=错');
  A('全部落库后会话与持久化副本一起清除', resumed.M.session === null && storage.getItem(M.SESSION_KEY) === null);
}

/* ════════ BUG-06：跳过 → 撤销，跳过标记必须清 ════════ */
console.log('\n═══ BUG-06 跳过/撤销不同步 ═══');
{
  /* 四张合成卡全部经 applyState 生成 cardRef，使用模型的真实队列键。 */
  const kid6 = state.data[0].name;
  const { M } = loadModel(kid6);
  /* ⚠ 队列项就是 `M.cardsOf()` 的条目，其 key 由 applyState 设为 `kid|id`
     （不是 kid|subject|id —— 那是 results 的键）。必须用真实 key，否则测的是假场景。 */
  const mk = (kid, id) => { const c = M.cards.find(x => x.kid === kid && x.card.id === id); if (!c) throw new Error('库内没有 ' + kid + '|' + id); return c; };
  const id6 = M.cards.filter(x => x.kid === kid6).slice(0, 4).map(x => x.card.id);
  const s = M.startSession([mk(kid6, id6[0]), mk(kid6, id6[1]), mk(kid6, id6[2])]);
  M.sessionSkip();
  A('跳过后 idx=1、skipped=1', s.idx === 1 && M.sessionSkippedCount() === 1);
  M.sessionUndo();
  A('撤销后回到第 1 题', s.idx === 0 && s.queue[s.idx].card.id === id6[0]);
  A('撤销后跳过标记已清（改前恒为 1）', M.sessionSkippedCount() === 0, '实测 ' + M.sessionSkippedCount());
  A('当前题不再被算作跳过', !s.skipped[s.queue[s.idx].key]);
  // 真实模型路径：跳过→撤销→再判分，结算屏不应再说"跳过"
  const s3 = M.startSession([mk(kid6, id6[0]), mk(kid6, id6[1])]);
  M.sessionSkip();
  M.sessionUndo();
  M.sessionGrade('对');
  M.sessionGrade('对');
  A('跳过→撤销→判分后 skipped 归零', M.sessionSkippedCount() === 0, '实测 ' + M.sessionSkippedCount());
  A('两题判定都在', M.sessionPendingCount() === 2, '实测 ' + M.sessionPendingCount());
  // 尾部撤销也要清
  const s2 = M.startSession([mk(kid6, id6[3])]);
  s2.skipped = {}; s2.skipped[s2.queue[0].key] = 1; s2.idx = 1;
  M.sessionUndo();
  A('尾部撤销同样清标记', Object.keys(s2.skipped || {}).length === 0);
}

/* ════════ BUG-05（同源）：剔除必须用完整键，不能跨孩子误删 ════════ */
console.log('\n═══ BUG-05 剔除跨孩子误删 ════════');
{
  /* 重号对来自本测试合成状态，仍由真实模型按完整身份键剔除。 */
  const dupMap5 = {};
  for (const kid of state.data) for (const sj of kid.subjects) for (const c of (sj.items || [])) (dupMap5[c.id] = dupMap5[c.id] || []).push(kid.name);
  const collides5 = Object.entries(dupMap5).filter(([, v]) => new Set(v).size > 1);
  const dup5 = collides5[0][0], dup5b = (collides5[1] || collides5[0])[0];
  const kA = [...new Set(collides5[0][1])][0], kB = [...new Set(collides5[0][1])][1];
  const { M } = loadModel('全部');
  const mk = (kid, id) => { const c = M.cards.find(x => x.kid === kid && x.card.id === id); if (!c) throw new Error('库内没有 ' + kid + '|' + id); return c; };
  const s = M.startSession([mk(kA, dup5), mk(kB, dup5)]);
  M.sessionGrade('对'); M.sessionGrade('错');
  A('两人同号卡各判 1 题', Object.keys(s.results).length === 2);
  A('歧义检测：同号两张时 ambiguous=2', M.sessionAmbiguous(dup5) === 2, '实测 ' + M.sessionAmbiguous(dup5));
  M.sessionDrop([kB + '|' + dup5]);
  const left = Object.keys(s.results).map(k => s.results[k].kid);
  A('只剔 ' + kB + ' 那题后，' + kA + ' 的判定仍在', left.length === 1 && left[0] === kA, JSON.stringify(left));
  A('裸 id 一律拒绝剔除（防误删）', M.sessionDrop([dup5]) === 0);
  A('剔除后再判一题，ambiguous 归 1', M.sessionAmbiguous(dup5) === 1, '实测 ' + M.sessionAmbiguous(dup5));
  // committed 侧同样只剪对应孩子
  const s2 = M.startSession([mk(kA, dup5b), mk(kB, dup5b)]);
  s2.committed[kA + '|数学'] = { paperId: 'P-1', list: [{ id: dup5b, kid: kA, subject: '数学', res: '对', date: '2026-10-12' }] };
  s2.committed[kB + '|数学'] = { paperId: 'P-2', list: [{ id: dup5b, kid: kB, subject: '数学', res: '错', date: '2026-10-12' }] };
  M.sessionDrop([kB + '|' + dup5b]);
  A('committed 侧只剪 ' + kB + ' 那一组', s2.committed[kA + '|数学'].list.length === 1 && s2.committed[kB + '|数学'].list.length === 0,
    kA + '=' + s2.committed[kA + '|数学'].list.length + ' ' + kB + '=' + s2.committed[kB + '|数学'].list.length);
}

/* ════════ 自证：把判据喂"改前语义"必须变红（证明断言有牙齿）══════ */
console.log('\n═══ 阴性自证（改前语义必须判红）═══');
{
  /* 只变异内存里的真实模型，锚点必须唯一，避免换行/重构让自证静默失效。 */
  function mutate(before, after) {
    if (modelSource.split(before).length !== 2) throw new Error('模型变异锚点必须唯一：' + before);
    return modelSource.replace(before, after);
  }
  const basketProbe = source => {
    const { M } = loadModel('全部', { source });
    M.basketToggle(M.cards.find(c => c.kid === '学生甲' && c.card.id === 'M0001'));
    return M.basketCards();
  };
  const oldGot = basketProbe(mutate("set.has(x.kid + '|' + x.card.id)", "b.some(k => String(k).split('|').pop() === x.card.id)"));
  A('自证 · 真实模型退回裸 id 后会捞出 2 张（串题）', oldGot.length === 2 && oldGot.some(x => x.kid === '学生乙'));
  const fixedGot = basketProbe(modelSource);
  A('自证 · 改后同一操作只捞出学生甲的 1 张', fixedGot.length === 1 && fixedGot[0].kid === '学生甲');
  const undoProbe = source => {
    const { M } = loadModel('学生甲', { source });
    M.startSession(M.cardsOf().slice(0, 2));
    M.sessionSkip(); M.sessionUndo();
    return M.sessionSkippedCount();
  };
  const oldUndo = mutate("if (ev.kind === 'skip' && s.skipped) delete s.skipped[ev.key];", '/* 旧行为：撤销不清跳过标记 */');
  A('自证 · 真实模型撤销不清标记时 skipped 仍为 1', undoProbe(oldUndo) === 1);
  A('自证 · 改后同场景 skipped 为 0', undoProbe(modelSource) === 0);
  const oldDrop = loadModel('全部', { source: mutate("const match = r => full.has(r.kid + '|' + r.id);", "const match = r => ids.some(id => String(id).split('|').pop() === r.id);") }).M;
  oldDrop.startSession(oldDrop.cards.filter(c => c.card.id === 'M0001'));
  oldDrop.sessionGrade('对'); oldDrop.sessionGrade('错');
  oldDrop.sessionDrop(['学生乙|M0001']);
  A('自证 · 剔除退回裸 id 时会连带删掉另一个孩子', Object.keys(oldDrop.session.results).length === 0);
  const oldDebt = loadModel('学生甲', { gradeFailures: 1, source: mutate('for (const k in (s.committed || {})) n += ((s.committed[k] && s.committed[k].list) || []).length;', '/* 旧行为：只数 results */') }).M;
  oldDebt.startSession(oldDebt.cardsOf().slice(0, 2)); oldDebt.sessionGrade('对'); oldDebt.sessionGrade('错');
  let debtError = null;
  try { await oldDebt.endSession(); } catch (e) { debtError = e; }
  A('自证 · 只数 results 会把真实批改失败的两条欠账漏成 0', /合成批改失败/.test(String(debtError && debtError.message)) && oldDebt.sessionPendingCount() === 0 && oldDebt.session.committed['学生甲|数学'].list.length === 2);
}

console.log('\nRESULT=' + (fail ? 'FAIL' : 'PASS') + ' 断言=' + (pass + fail) + ' 通过=' + pass + ' 失败=' + fail);
process.exit(fail ? 1 : 0);
