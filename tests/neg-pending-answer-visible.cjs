/* 拾光小册 · 待办「回话可见 + 欠账可执行」回归（2026-11-05）
 *
 * 用户报障（原话）：「照你这样说，你设置这个待办有什么用？问了我问题，我也认真回答了，
 * 可是根本没人看，没人懂。」
 *
 * 取证到的三个真缺陷（本测试逐条锁死，防退化）：
 *
 *   D-1 ★ 已办结条目**不在状态包 items 里** ⇒ 前端「显示已办结」勾选框读同一个数组，
 *        勾上也是空的。用户的回话落了库，界面上却像从来没发生过 —— 这就是"没人看"。
 *        修：`门禁 --json` 额外输出 `doneItems`（含 answer/verdict/disposition/closed）。
 *
 *   D-2 ★ 前端没有"你的回话 + 它有没有被执行"的展示 ⇒ 回答与执行之间没有可见的连接。
 *        修：`doneBlock()` 渲染回答原文、判定、处置；欠账时显式喊"这条还没被执行"。
 *
 *   D-3 ★ 欠账横幅与顶栏计数缺失 ⇒ 用户从界面看不出"回了但没人做"。
 *        修：`owesBanner()` + `V.sub()` 报欠账数。
 *
 * 判据是**负向对照**为主：把 doneItems 从状态包里抽掉、把 closed 字段抹掉，
 * 断言必须会红（否则判据恒真，等于没测）。
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');
const REPO = path.resolve(__dirname, '..');
const TOOLS = path.join(REPO, 'src', 'tools');
const PENDING_JS = path.join(REPO, 'src', 'app', 'js', 'views', 'pending.js');
const MODEL_JS = path.join(REPO, 'src', 'app', 'js', 'model.js');
const TOOL_MJS = path.join(TOOLS, '_待确认.mjs');
const pjs = fs.readFileSync(PENDING_JS, 'utf8');
const mjs = fs.readFileSync(MODEL_JS, 'utf8');
const ujs = fs.readFileSync(path.join(REPO, 'src', 'app', 'js', 'util.js'), 'utf8');
const tmjs = fs.readFileSync(TOOL_MJS, 'utf8');
const LIB = fs.mkdtempSync(path.join(os.tmpdir(), 'ctb-pending-' + process.pid + '-'));

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  [OK]  ' + name); }
  else { fail++; failures.push(name + (extra ? '　→ ' + extra : '')); console.log('  [FAIL] ' + name + (extra ? '　→ ' + extra : '')); }
}

function run(tool, args) {
  const r = spawnSync(process.execPath, [path.join(TOOLS, tool), ...args], {
    cwd: REPO, encoding: 'utf8', maxBuffer: 64e6, timeout: 30000,
    env: { ...process.env, CTB_DATA: LIB, CTB_TEST_LIB: LIB },
  });
  if (r.error || r.status === null) throw new Error('工具未正常结束：' + (r.error || r.signal));
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
}
function jsonOf(r) {
  try { return JSON.parse(r.out.replace(/^\uFEFF/, '')); }
  catch (e) { throw new Error('机器通道不可解析（exit=' + r.code + '）：' + r.out.slice(-300) + r.err.slice(-300)); }
}
function command(args) {
  const r = run('_待确认.mjs', args);
  if (r.code !== 0) throw new Error(args[0] + ' 失败：' + r.out + r.err);
  return r;
}
function generate() {
  const r = run('生成状态.mjs', ['--out', '-', '--quiet']);
  if (r.code !== 0) throw new Error('真实状态生成器失败：' + r.err);
  return jsonOf(r);
}
const clone = x => JSON.parse(JSON.stringify(x));
const item = (id, extra) => ({
  id, student: '学生甲', subject: '数学', cardId: '', kind: '口径确认', askWho: '孩子',
  question: '第1题写着「2+3=5」，这是你的答案吗？', qRef: '第1题',
  detail: '合成待办，仅供回归。', source: '合成页', raisedAt: '2026-10-12',
  status: '已确认', answer: '合成回答' + id + '：5 < 8 & 结果已核对。', resolvedAt: '2026-10-12',
  verdict: '', disposition: '', ...extra,
});

/* DOM 只提供 render 的挂载点与复选框事件；列表 HTML、欠账判定、学生筛选
   都由真实 util/model/pending.js 执行，不在测试里重写这些业务规则。 */
function loadView(state, source = pjs) {
  const node = () => ({ innerHTML: '', querySelectorAll: () => [] });
  const root = node(), nodes = Object.fromEntries(['pdDone', 'pdExport', 'pdAdd', 'pdList'].map(id => [id, node()]));
  const storage = new Map();
  const ctx = {
    console, Date, setTimeout, clearTimeout,
    document: { getElementById: id => nodes[id] || null },
    localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k) },
    CTB: { views: {}, host: { mode: 'shell', asset: x => String(x || ''), relPath: x => String(x || '') }, shell: { routeParam: () => null, toast() {} } },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(ujs, ctx, { filename: 'util.js' });
  vm.runInContext(mjs, ctx, { filename: 'model.js' });
  ctx.CTB.model.applyState(clone(state));
  vm.runInContext(source, ctx, { filename: 'pending.js' });
  const M = ctx.CTB.model, V = ctx.CTB.views.pending;
  ctx.CTB.shell.render = () => V.render(root);
  return { M, V, esc: ctx.CTB.util.esc, render(student = '全部', showDone = true) {
    M.student(student);
    V.render(root);
    nodes.pdDone.onchange({ target: { checked: showDone } });
    return { head: root.innerHTML, list: nodes.pdList.innerHTML, sub: V.sub() };
  } };
}
function itemBlock(html, id) {
  const at = html.indexOf('id="pd-' + id + '"');
  if (at < 0) return '';
  const start = html.lastIndexOf('<div class="pd-item', at);
  const end = html.indexOf('<div class="pd-item', at);
  return html.slice(start, end < 0 ? html.length : end);
}

try {
  /* 所有前提直接合成；既不读 E.LIB，也不复制共享 fixture/用户库。 */
  const items = [
    item('T001', { verdict: '对', disposition: '无需处置', verdictNote: '合成复核依据', dispositionNote: '合成执行说明' }),
    item('T002'),
    item('T003', { verdict: '对' }),
    item('T004', { disposition: '无需处置' }),
    item('T005', { status: '已作废' }),
    item('T006', { status: '未确认', answer: '', resolvedAt: '' }),
    item('T007', { student: '学生乙' }),
  ];
  fs.writeFileSync(path.join(LIB, '_待确认.json'), JSON.stringify({ seq: 7, items }), 'utf8');
  for (const student of ['学生甲', '学生乙']) {
    const dir = path.join(LIB, student);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, '_索引.json'), JSON.stringify({ student, grade: '九年级', subject: '数学', items: [] }), 'utf8');
  }
  fs.writeFileSync(path.join(LIB, '_配图台账.json'), JSON.stringify({ cards: {} }), 'utf8');
  fs.writeFileSync(path.join(LIB, '_组卷台账.json'), JSON.stringify({ batches: [], paperSeq: {} }), 'utf8');

  /* ---------- 0. 真实 CLI → 真实状态生成器 → 真实模型/视图 ---------- */
  const gate = run('_待确认.mjs', ['门禁', '--json']);
  const gj = jsonOf(gate);
  ok('门禁 --json 可解析', !!gj);
  ok('合成库确有待确认和欠账，真实门禁 exit 1', gate.code === 1 && gj.open === 1 && gj.ok === false);
  const state = generate();
  ok('真实生成器保留完整待办机器通道', state._genBy === '生成状态.mjs' && state.dataHealth.pending === 'ok' && JSON.stringify(state.pending) === JSON.stringify(gj));
  ok('真实生成器识别两个合成学生', state.data.map(s => s.name).sort().join(',') === '学生乙,学生甲');
  const view = loadView(state), all = view.render();
  const done = Array.isArray(gj.doneItems) ? gj.doneItems : [];
  const sample = done.find(p => p.id === 'T001');
  const closedBlock = itemBlock(all.list, 'T001'), owesBlock = itemBlock(all.list, 'T002');

  console.log('\n── D-1 已办结条目可见（doneItems）──');
  ok('状态包含 doneItems 字段', Array.isArray(gj.doneItems));
  ok('doneItems 非空且恰好为合成的五条已确认回答', done.map(p => p.id).join(',') === 'T001,T002,T003,T004,T007');
  ok('doneItems 数量 = 已办结条目数（doneTotal）', done.length === gj.doneTotal && gj.doneTotal === 5);
  ok('已办结条目带 status', sample && sample.status === '已确认');
  ok('已办结条目带 answer（你的原话）', sample && sample.answer === items[0].answer);
  ok('已办结条目带 closed 布尔（有没有被执行）', done.length > 0 && done.every(p => typeof p.closed === 'boolean'));
  ok('已办结条目带 verdict/disposition 字段', done.length > 0 && done.every(p => 'verdict' in p && 'disposition' in p));
  ok('合成的已作废条目不进 doneItems 或欠账名单', items.some(p => p.id === 'T005' && p.status === '已作废') && !done.some(p => p.id === 'T005') && !gj.noVerdict.includes('T005') && !gj.noDisposition.includes('T005'));

  const withoutDone = clone(state);
  delete withoutDone.pending.doneItems;
  const missingView = loadView(withoutDone), missing = missingView.render();
  ok('【负向】抽掉 doneItems 后真实模型与视图均拿不到已办结条目', missingView.M.pendingDone().length === 0 && !missing.list.includes('id="pd-T001"') && !!closedBlock);

  console.log('\n── D-2 前端展示回话与执行状态 ──');
  ok('前端读 doneItems（经 M.pendingDone）', view.M.pendingDone().length === 5 && !!closedBlock);
  ok('前端渲染「你的回答」及原文，并正确转义', closedBlock.includes('你的回答：') && closedBlock.includes(view.esc(sample.answer)) && !closedBlock.includes(sample.answer));
  ok('前端渲染判定与处置', closedBlock.includes('已按你的口径执行：') && closedBlock.includes('判定 <b>对</b>') && closedBlock.includes('处置 <b>无需处置</b>'));
  ok('欠账时显式喊「还没被执行」', owesBlock.includes('这条还没被执行') && !owesBlock.includes('已按你的口径执行'));
  ok('已办结条目走回答与执行块而不是旧的「结论：」', closedBlock.includes('你的回答：') && !closedBlock.includes('结论：'));
  const stripped = loadView(state, pjs.replace(/你的回答/g, 'XX')).render();
  ok('【负向】抽掉回答标签后实际渲染判据会红', !stripped.list.includes('你的回答：') && all.list.includes('你的回答：'));

  console.log('\n── D-3 欠账可见（横幅 + 顶栏）──');
  ok('真实视图显示欠账横幅 owesBanner', all.head.includes('owes-banner') && all.head.includes('有 4 条待办'));
  ok('横幅文案点明「结论落了库 ≠ 回话生效」', all.head.includes('结论落了库 ≠ 回话生效'));
  ok('顶栏 sub 报真实欠账数', all.sub.includes('欠账 4 条待执行'));
  ok('欠账横幅有对应样式 owes-banner', /owes-banner/.test(fs.readFileSync(path.join(REPO, 'src', 'app', 'css', 'app.css'), 'utf8')));
  const studentA = view.render('学生甲'), studentB = view.render('学生乙');
  ok('学生甲的回答与三条欠账隔离学生乙', studentA.sub.includes('欠账 3 条') && !!itemBlock(studentA.list, 'T001') && !itemBlock(studentA.list, 'T007'));
  ok('学生乙只显示自己的一条欠账', studentB.sub.includes('欠账 1 条') && !!itemBlock(studentB.list, 'T007') && !itemBlock(studentB.list, 'T001'));
  const hidden = view.render('全部', false);
  ok('隐藏已办结时仍显示欠账横幅，列表保留未确认项', hidden.head.includes('有 4 条待办') && !!itemBlock(hidden.list, 'T006') && !itemBlock(hidden.list, 'T001'));

  console.log('\n── 模型层接口 ──');
  ok('M.pendingDone 返回真实状态包的 doneItems', typeof view.M.pendingDone === 'function' && view.M.pendingDone().map(p => p.id).join(',') === done.map(p => p.id).join(','));
  ok('M.pendingAll 合并未确认与已办结项', typeof view.M.pendingAll === 'function' && view.M.pendingAll().length === 6 && view.M.pendingAll().some(p => p.id === 'T006'));
  ok('pendingDone 读取回答与执行状态不丢字段', view.M.pendingDone().find(p => p.id === 'T001').answer === sample.answer && view.M.pendingDone().find(p => p.id === 'T002').closed === false);

  console.log('\n── 工具层单一实现 ──');
  ok('pendingItemOut 是唯一的条目序列化实现', /function pendingItemOut\(/.test(tmjs));
  const defCount = (tmjs.match(/function pendingItemOut\(/g) || []).length;
  ok('pendingItemOut 只定义一次（防两份实现漂移）', defCount === 1, '定义次数=' + defCount);
  ok('items 走 pendingItemOut', /items:\s*pend\.map\(it => pendingItemOut\(it\)\)/.test(tmjs));
  ok('doneItems 走 pendingItemOut', /doneItems:\s*doneAll\.map\(it =>/.test(tmjs) && /pendingItemOut\(it\)/.test(tmjs));
  ok('两类实际输出具备相同的公共序列化字段', ['id', 'student', 'question', 'status', 'qRef', 'evidence', 'evidenceOk', 'origPage'].every(k => k in gj.items[0] && k in sample));

  console.log('\n── 欠账判据一致性 ──');
  const noVerdictSet = new Set(gj.noVerdict), noDispSet = new Set(gj.noDisposition);
  ok('合成输入分别命中缺判定、缺处置和两步全缺', gj.noVerdict.join(',') === 'T002,T004,T007' && gj.noDisposition.join(',') === 'T002,T003,T007');
  const badClosed = done.filter(p => p.closed === true && (noVerdictSet.has(p.id) || noDispSet.has(p.id)));
  ok('closed=true 的条目不在门禁的未判定/未处置名单里', sample.closed === true && badClosed.length === 0);
  const badOpen = done.filter(p => p.status === '已确认' && p.closed === false && !(noVerdictSet.has(p.id) || noDispSet.has(p.id)));
  ok('closed=false 的已确认条目必然被门禁点名', done.filter(p => p.closed === false).length === 4 && badOpen.length === 0);
  const withoutClosed = clone(state);
  delete withoutClosed.pending.doneItems.find(p => p.id === 'T001').closed;
  const missingClosed = loadView(withoutClosed).render();
  ok('【负向】抹去 closed 后会把已执行项误计成欠账，原计数判据会红', missingClosed.sub.includes('欠账 5 条') && !missingClosed.sub.includes('欠账 4 条'));

  console.log('\n── 真实 CLI 回答 → 判定 → 处置 → 状态与界面 ──');
  const answer = '合成新回话：第6题应为8。';
  command(['答', '--id', 'T006', '--answer', answer]);
  const answered = jsonOf(run('_待确认.mjs', ['门禁', '--json']));
  ok('真实「答」将原文移到 doneItems，但保留两步欠账', answered.open === 0 && answered.doneItems.find(p => p.id === 'T006').answer === answer && answered.noVerdict.includes('T006') && answered.noDisposition.includes('T006'));
  command(['判定', '--id', 'T006', '--verdict', '对', '--note', '合成复核：2+6=8。']);
  const judged = jsonOf(run('_待确认.mjs', ['门禁', '--json']));
  ok('真实「判定」仅清判定欠账，未处置时 closed=false', !judged.noVerdict.includes('T006') && judged.noDisposition.includes('T006') && judged.doneItems.find(p => p.id === 'T006').closed === false);
  command(['处置', '--id', 'T006', '--as', '无需处置', '--note', '合成确认无需建卡。']);
  const disposed = jsonOf(run('_待确认.mjs', ['门禁', '--json']));
  ok('真实「处置」后回答原文保留且 closed=true', disposed.doneItems.find(p => p.id === 'T006').closed === true && disposed.doneItems.find(p => p.id === 'T006').answer === answer);
  for (const id of ['T002', 'T003', 'T004', 'T007']) {
    command(['判定', '--id', id, '--verdict', '对', '--note', '合成场景已核对。']);
    command(['处置', '--id', id, '--as', '无需处置', '--note', '合成场景执行完毕。']);
  }
  const finalGate = run('_待确认.mjs', ['门禁', '--json']), finalJson = jsonOf(finalGate);
  ok('所有合成欠账经真实 CLI 清完后门禁 exit 0', finalGate.code === 0 && finalJson.ok === true && finalJson.noVerdict.length === 0 && finalJson.noDisposition.length === 0);
  const finalView = loadView(generate()), finalRender = finalView.render();
  ok('重新生成状态后真实模型与界面仍展示新回话及执行结果', finalView.M.pendingDone().length === 6 && itemBlock(finalRender.list, 'T006').includes(answer) && itemBlock(finalRender.list, 'T006').includes('已按你的口径执行'));
  ok('全部执行完后真实视图同时清掉横幅与顶栏欠账', !finalRender.head.includes('owes-banner') && !finalRender.sub.includes('欠账') && finalJson.doneItems.every(p => p.closed === true));
} catch (e) {
  ok('测试场景执行无异常', false, e.stack || String(e));
} finally {
  if (path.dirname(LIB) !== path.resolve(os.tmpdir()) || !path.basename(LIB).startsWith('ctb-pending-' + process.pid + '-')) throw new Error('拒绝清理非本测试临时目录：' + LIB);
  fs.rmSync(LIB, { recursive: true, force: true });
}
ok('finally 已清除临时库、清单和备份', !fs.existsSync(LIB));

/* ---------- 汇总 ---------- */
console.log('\n失败项：');
if (!failures.length) console.log('  （无）');
else failures.forEach(f => console.log('  ✗ ' + f));
console.log('\nRESULT=' + (fail ? 'FAIL' : 'PASS') + ' 断言=' + (pass + fail) + ' 通过=' + pass + ' 失败=' + fail);
process.exit(fail ? 1 : 0);
