#!/usr/bin/env node
/**
 * neg-grade-withdrawn-card.cjs —— 「撤过卡的题」不能把整卷批改拖死（2026-12-22 立）
 *
 * 事故形态（真库实测，用户报障原话：「拾光小册，居然不能录入对错，请立即完整的修复」）：
 *   某学生 2026-12-20 印的那张 46 题卷 `P20261220-01` 的 items 里有 `M0159`；
 *   该卡 2026-12-21 因「原卷第15题学生答对6，系截图误取第16题」被 `_撤卡.mjs` 撤卡留档
 *   （卡目录搬进 `_撤卡留档\`、索引条目移除、三个证据台账清登记）。
 *   第二天家长对着这张纸把整卷判完提交 ⇒ `actGrading` 逐个 id 找卡，命中 M0159 时
 *   `throw『编号 M0159 不在 <学生> 库中』` ⇒ **事务整体回滚**：
 *     · 另外 45 道判好的题**一道也没落库**（用户重判一遍还是同样结果）；
 *     · 批次永远停在「待批改」；
 *     · 前端 `slice(-300)` 把「Error: 编号…」那行切掉，只剩一段没头没尾的裸堆栈。
 *   ⇒ 用户的观感就是「录入对错这个功能坏了」。
 *
 * 修法（两侧都改，缺一条就还会复发）：
 *   ① `_撤卡.mjs`：撤卡时把 `withdrawn[卡号] = {at, reason}` 写进**每一个印过它的批次**
 *      （只加字段，不动 items/results/status —— items 是纸上印死的题序，删一条会让后面
 *      所有题号整体前移，批改结果就贴到别的题上）；
 *   ② `_标记复习.mjs::actGrading`：卡不在册时先问"它是不是被撤了"——
 *      `batch.withdrawn[id]` 或 `_撤卡留档\<留档目录>\_撤销记录.json` 有证据 ⇒ **跳过这一题**
 *      并响亮报出（不写复习流水，因为卡都不在册了，写进去就是假账）；**两条证据都没有**
 *      ⇒ 照旧响亮拒绝（"编号打错/索引选错"必须继续是硬错误）。
 *
 * 本用例守六件事（真跑 CLI，夹具纯合成）：
 *   A. 撤卡侧：撤卡后批次里出现 withdrawn 标记，items/results/status 一个字节不动；
 *   B. 批改侧：带撤出卡的整卷能提交成功，其余题全部真落库；
 *   C. 撤出卡**不进复习流水**（不伪造判分、不伪造连对）；
 *   D. 撤出题**不算失败**：批次按 items 全员"已处置"判为「已批改」；
 *   E. 无撤卡证据的缺卡 ⇒ 仍然非零退出 + 整体回滚（不许把"索引选错"静默放过）；
 *   F. 历史数据兜底：批次没有 withdrawn 标记、只有 `_撤卡留档` 撤销记录时同样放行。
 * 阴性自证：把 `withdrawnEvidence` 掏成恒 null ⇒ B 必须变红（判据有牙齿）。
 *
 * 退出码 0=PASS / 1=FAIL。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const E = require('./_测试环境.cjs');

let worst = 0, passed = 0;
function A(name, ok, detail) {
  if (ok) { passed++; console.log('[OK]   ' + name + (detail ? '  → ' + detail : '')); }
  else { worst++; console.log('[FAIL] ' + name + (detail ? '  → ' + detail : '')); }
}

const REPO = E.REPO;
const TOOLS = path.join(REPO, 'src', 'tools');
const tmp = E.allocTempDir('gn-withdrawn-grade-');

/* 工具要的兄弟模块（与 neg-multi-index-grading 同手法：拷到临时目录再真跑） */
const toolsDir = path.join(tmp, 'tools');
E.copyToolDeps(['_标记复习.mjs', '_撤卡.mjs'], toolsDir);
const markTool = path.join(toolsDir, '_标记复习.mjs');
const withdrawTool = path.join(toolsDir, '_撤卡.mjs');

const json = (p, j) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(j, null, 2) + '\n'); };
const read = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const DAY = '2026-12-20', PAPER = 'P20261220-01';

/**
 * 合成一个"印过 3 题、其中 M0002 之后要被撤卡"的库。
 * @param {object} o
 * @param {boolean} o.withdrawnFlag  批次里是否预置 withdrawn 标记（false = 复刻历史数据形态）
 * @param {boolean} o.archive        是否留下 `_撤卡留档\…\_撤销记录.json`
 */
function fixture(o) {
  const root = path.join(tmp, 'lib-' + Math.random().toString(36).slice(2, 8));
  const idx = path.join(root, '小甲', '数学', '_索引.json');
  const card = id => ({
    id, dir: id + '-合成题', question: '合成题 ' + id, answer: '2', studentAnswer: '3',
    status: '在册', difficulty: '中', errorCount: 1, reviews: [],
    blindStatus: '已通过', blindSolveAt: '2026-12-01', blindSolver: 't', blindNote: '', blindFingerprint: 'x',
    answerSource: '独立判卷',
  });
  /* M0002 已从索引移除（= 撤卡后的真实形态）；M0001/M0003 仍在册 */
  json(idx, { student: '小甲', subject: '数学', items: [card('M0001'), card('M0003')] });
  const batch = {
    paperId: PAPER, date: DAY, student: '小甲', subject: '数学',
    title: '小甲错题重做卷 2026-12-20·数学',
    items: ['M0001', 'M0002', 'M0003'], status: '待批改', results: {}, gradedAt: null,
    source: 'agent', note: '',
  };
  if (o.withdrawnFlag) batch.withdrawn = { M0002: { at: '2026-12-21', reason: '合成：原卷学生答对系误录', by: '_撤卡' } };
  json(path.join(root, '_组卷台账.json'), { note: '合成', batches: [batch], paperSeq: { P20261220: 1 } });
  if (o.archive) {
    const dir = path.join(root, '_撤卡留档', 'M0002-合成题-2026-12-21-合成误录');
    json(path.join(dir, '_撤销记录.json'), {
      cardId: 'M0002', cardDir: 'M0002-合成题', student: '小甲', subject: '数学',
      withdrawnAt: '2026-12-21', reason: '合成：原卷学生答对系误录',
      index: { file: '小甲/数学/_索引.json', shape: 'items', subject: '数学', position: 1 },
      card: card('M0002'), ledgers: [],
    });
  }
  return { root, idx };
}

function run(entry, args, root) {
  const env = Object.assign({}, process.env, {
    CTB_DATA: root,
    CTB_TXN_DIR: path.join(tmp, 'txn'),
    CTB_LEGACY_TXN_BASE: path.join(tmp, 'legacy'),
    LOCALAPPDATA: path.join(tmp, 'local'),
    CTB_PACKS: path.join(tmp, 'packs'),
  });
  delete env.CTB_LOCK_TOKEN;
  const r = spawnSync(process.execPath, [entry, ...args], { env, encoding: 'utf8', timeout: 120000, windowsHide: true });
  return { code: r.status == null ? -1 : r.status, out: String(r.stdout || ''), err: String(r.stderr || r.error || '') };
}
const allOut = r => r.out + r.err;
const batchOf = f => read(path.join(f.root, '_组卷台账.json')).batches.find(b => b.paperId === PAPER);
const itemOf = (f, id) => (read(f.idx).items || []).find(x => x.id === id) || null;

console.log('测试环境：' + E.describe());
console.log('\n══ A · 撤卡侧：撤卡必须在批次上登记「已撤出」，且不动 items/results/status ══');
{
  /* 这个场景要"卡目录还在、索引里有它"⇒ 走正常撤卡流程（不是 --补做）。 */
  const f = fixture({ withdrawnFlag: false, archive: false });
  const before = batchOf(f);
  const itemsBefore = JSON.stringify(before.items);
  const statusBefore = before.status;
  const resultsBefore = JSON.stringify(before.results || {});
  /* 把 M0002 的卡目录造出来，让撤卡能搬走它（撤卡要求目录存在） */
  const cardDir = path.join(f.root, '小甲', '数学', 'M0002-合成题');
  fs.mkdirSync(cardDir, { recursive: true });
  fs.writeFileSync(path.join(cardDir, '错题记录.md'), '# 合成卡\n', 'utf8');
  /* 索引里先补回 M0002（正常撤卡的前提），撤卡会把它移除 */
  const idx = read(f.idx);
  idx.items.splice(1, 0, {
    id: 'M0002', dir: 'M0002-合成题', question: '合成题 M0002', answer: '2', studentAnswer: '3',
    status: '在册', difficulty: '中', errorCount: 1, reviews: [],
    blindStatus: '已通过', blindSolveAt: '2026-12-01', blindSolver: 't', blindNote: '', blindFingerprint: 'x',
    answerSource: '独立判卷',
  });
  json(f.idx, idx);

  const r = run(withdrawTool, ['撤卡', '--card', '小甲|M0002', '--reason', '合成：原卷学生答对系误录'], f.root);
  A('A1 撤卡成功', r.code === 0, 'exit=' + r.code + ' ' + allOut(r).trim().split('\n').slice(-2).join(' | '));

  const after = batchOf(f);
  A('★ A2 批次上出现 withdrawn[M0002]（撤卡必须碰组卷台账）',
    !!(after.withdrawn && after.withdrawn.M0002), JSON.stringify(after.withdrawn));
  const todayLocal = (() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); })();
  A('★ A3 withdrawn 带撤卡日期与原因（下次批改不必再扫留档目录）',
    after.withdrawn && after.withdrawn.M0002 && after.withdrawn.M0002.at === todayLocal &&
    /合成：原卷学生答对系误录/.test(String((after.withdrawn.M0002 || {}).reason || '')),
    JSON.stringify(after.withdrawn && after.withdrawn.M0002));
  A('★★ A4 items 一个字节没动（题号是纸上印死的，删一条会让后面题号整体前移）',
    JSON.stringify(after.items) === itemsBefore, JSON.stringify(after.items));
  A('★ A5 status 没被撤卡改动（撤卡不是批改，不许顺手改批次状态）',
    after.status === statusBefore, after.status);
  A('A6 results 没被撤卡改动', JSON.stringify(after.results || {}) === resultsBefore, JSON.stringify(after.results));
  A('A7 索引里确实没有 M0002 了（撤卡真的移除了条目）',
    !(read(f.idx).items || []).some(x => x.id === 'M0002'));
  A('A8 留档目录写下了撤销记录（后续批改可据此兜底）',
    fs.existsSync(path.join(f.root, '_撤卡留档')) &&
    fs.readdirSync(path.join(f.root, '_撤卡留档')).some(n => /^M0002-/.test(n) &&
      fs.existsSync(path.join(f.root, '_撤卡留档', n, '_撤销记录.json'))));
}

console.log('\n══ B · 批改侧：带撤出卡的整卷必须能提交，其余题全部真落库 ══');
{
  const f = fixture({ withdrawnFlag: true, archive: true });
  const r = run(markTool, ['批改', '--paper', PAPER, '--results', 'M0001=对,M0002=对,M0003=错', '--date', '2026-12-22'], f.root);
  A('★★ B1 整卷批改成功退出（修前：整批 throw + 事务回滚）', r.code === 0,
    'exit=' + r.code + ' ' + allOut(r).trim().split('\n').slice(0, 2).join(' | '));
  const b = batchOf(f);
  A('★ B2 其余两题真落库（修前一道都不落）',
    (b.results || {}).M0001 === '对' && (b.results || {}).M0003 === '错',
    JSON.stringify(b.results));
  A('★ B3 撤出卡不写进 results（判分无处可写，写进去就是假账）',
    !Object.prototype.hasOwnProperty.call(b.results || {}, 'M0002'), JSON.stringify(b.results));
  A('B4 输出里明确报出「已撤出」并带原因（不静默吞）',
    /已撤出题库/.test(r.out) && /M0002/.test(r.out) && /合成：原卷学生答对系误录/.test(r.out),
    r.out.trim().split('\n').filter(l => /已撤出/.test(l)).join(' | '));

  const m1 = itemOf(f, 'M0001'), m3 = itemOf(f, 'M0003');
  A('★ C1 在册卡真拿到复习流水（M0001 一条对）',
    !!m1 && (m1.reviews || []).length === 1 && m1.reviews[0].result === '对' && m1.reviews[0].paper === PAPER,
    m1 ? JSON.stringify(m1.reviews) : 'M0001 不见了');
  A('★ C2 在册卡的建议复习日真被算出来（不是空）',
    !!m1 && /^\d{4}-\d{2}-\d{2}$/.test(String(m1.nextDue || '')), m1 && m1.nextDue);
  A('★ C3 判错的卡错误次数 +1（M0003）', !!m3 && Number(m3.errorCount) === 2, m3 && m3.errorCount);
  A('★★ C4 撤出卡**没有**被伪造出复习流水（索引里根本不该有它）', itemOf(f, 'M0002') === null);

  A('★ D1 批次判为「已批改」（撤出题算已处置，不许让这张卷永远停在"等你批改"）',
    b.status === '已批改', b.status);
  A('D2 批次写了 gradedAt', b.gradedAt === '2026-12-22', b.gradedAt);
  A('★ D3 批改侧把撤出结论写回批次（下次不必再扫留档目录）',
    !!(b.withdrawn && b.withdrawn.M0002 && b.withdrawn.M0002.at), JSON.stringify(b.withdrawn));

  /* 幂等：同一张卷再提交一次（家长可能重判），结果不变、不报错 */
  const r2 = run(markTool, ['批改', '--paper', PAPER, '--results', 'M0001=对,M0002=对,M0003=错', '--date', '2026-12-22'], f.root);
  A('E1 重复提交同一张卷幂等（不报错、不多记流水）',
    r2.code === 0 && (itemOf(f, 'M0001').reviews || []).length === 1, 'exit=' + r2.code);
}

console.log('\n══ F · 无撤卡证据的缺卡 ⇒ 仍必须响亮拒绝并整体回滚（不许放过"索引选错"）══');
{
  /* 批次 items 里有 M0002，但：索引里没有它 + 没有 withdrawn 标记 + 没有留档记录 */
  const f = fixture({ withdrawnFlag: false, archive: false });
  const r = run(markTool, ['批改', '--paper', PAPER, '--results', 'M0001=对,M0002=对,M0003=错', '--date', '2026-12-22'], f.root);
  A('★★ F1 非零退出', r.code !== 0, 'exit=' + r.code);
  A('★ F2 错误信息点名卡号（判词在头部，前端摘要要能捞到）',
    /编号 M0002 不在/.test(allOut(r)), allOut(r).trim().split('\n').filter(l => /Error:/.test(l)).join(' | '));
  const b = batchOf(f);
  A('★★ F3 事务整体回滚：批次仍待批改、results 里一题都没有',
    b.status === '待批改' && Object.keys(b.results || {}).length === 0,
    'status=' + b.status + ' results=' + JSON.stringify(b.results));
  A('★ F4 索引回滚：M0001 没拿到半截复习流水',
    (itemOf(f, 'M0001').reviews || []).length === 0, JSON.stringify(itemOf(f, 'M0001').reviews));
}

console.log('\n══ G · 历史数据兜底：批次没标记、只有 _撤卡留档 撤销记录时同样放行 ══');
{
  /* 真库里 2026-12-22 之前的撤卡都是这种形态（P20261015-01/P20261025-04/P20261107-07/
     P20261122-01/P20261122-03/P20261220-01 六个批次），必须靠留档记录兜底。 */
  const f = fixture({ withdrawnFlag: false, archive: true });
  const r = run(markTool, ['批改', '--paper', PAPER, '--results', 'M0001=对,M0002=错,M0003=对', '--date', '2026-12-22'], f.root);
  A('★★ G1 只凭留档撤销记录就放行（历史批次不必手工补标记）', r.code === 0,
    'exit=' + r.code + ' ' + allOut(r).trim().split('\n').slice(0, 2).join(' | '));
  A('G2 输出仍点名「已撤出」', /已撤出题库/.test(r.out) && /M0002/.test(r.out));
  const b = batchOf(f);
  A('G3 其余题落库 + 撤出卡无 results',
    (b.results || {}).M0001 === '对' && (b.results || {}).M0003 === '对' &&
    !Object.prototype.hasOwnProperty.call(b.results || {}, 'M0002'), JSON.stringify(b.results));
  A('G4 首次批改后把结论写回批次（之后不依赖留档目录仍在）',
    !!(b.withdrawn && b.withdrawn.M0002), JSON.stringify(b.withdrawn));
}

console.log('\n══ H · 阴性自证：掏掉「撤出证据」判据 ⇒ B 组必须变红 ══');
{
  const src = fs.readFileSync(markTool, 'utf8');
  const ANCHOR = 'function withdrawnEvidence(batch, id) {';
  A('前置：找到 withdrawnEvidence 函数锚点', src.includes(ANCHOR), '');
  const mutSrc = src.replace(ANCHOR, ANCHOR + '\n  return null;   // 变异：假装没有任何撤卡证据');
  A('前置：变异点唯一命中', mutSrc !== src, '');
  const mutDir = path.join(tmp, 'mut');
  fs.mkdirSync(mutDir, { recursive: true });
  for (const f of fs.readdirSync(toolsDir)) fs.copyFileSync(path.join(toolsDir, f), path.join(mutDir, f));
  fs.writeFileSync(path.join(mutDir, '_标记复习.mjs'), mutSrc, 'utf8');

  const f = fixture({ withdrawnFlag: true, archive: true });
  const r = run(path.join(mutDir, '_标记复习.mjs'), ['批改', '--paper', PAPER, '--results', 'M0001=对,M0002=对,M0003=错', '--date', '2026-12-22'], f.root);
  A('★★ H1 变异体（掏掉撤卡证据）重新变回"整卷报错"⇒ 判据真有牙齿',
    r.code !== 0 && /编号 M0002 不在/.test(allOut(r)),
    'exit=' + r.code + ' ' + allOut(r).trim().split('\n').filter(l => /Error:/.test(l)).join(' | '));
  const b = batchOf(f);
  A('H2 变异体下事务照旧整体回滚（证明 B 组不是恒真摆设）',
    b.status === '待批改' && Object.keys(b.results || {}).length === 0);
}

console.log(`\nRESULT=${worst ? 'FAIL' : 'PASS'} 断言=${passed} 失败=${worst}`);
process.exitCode = worst ? 1 : 0;
