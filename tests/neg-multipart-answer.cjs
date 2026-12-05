#!/usr/bin/env node
/**
 * 多问整题的答案覆盖回归（2026-11-26 建）—— 「答案册只答了错的那一问」的永久护栏。
 *
 * 历史根因（录题口径的缺口）：
 *   录题配方只规定「**收哪一问**」（只收错的那一问），没规定「**答案要答哪一问**」
 *   ⇒ `answer` 只登记了错的那一问的答案；
 *   而印刷版题干里 (1)(2) 两问都在（卷面让孩子做两问）⇒ 家长拿答案册**判不了另一问**。
 *   本用例从零构造两问算术题，不再依赖用户卡号或用户库的整改状态。
 *
 * 断言分四段：
 *   M. 判据本身（单元）：被问/被引用/选择/合卡/只印一问 —— 逐条钉死边界；
 *   N. **阴性自证**：故意造一张"只答第二问"的卡，判定必须报红
 *      （否则门禁永远绿 = 假门禁；同 L-175「可选工具 ≠ 机械化」）；
 *   L. 接线：门禁 `judge` 里必须真的调这个判据（源码级断言，防"判据写了但没接"）；
 *   R. 渲染：答案册里必须能看见逐问标注（用真渲染代码跑，验证纸面效果）。
 *
 * 只读仓库源码；写盘仅限自建临时合成库，不起壳。退出码 0=全绿。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');
/* 固定使用仓库合成库的物化/清扫工具，直接单跑也不探测用户库。 */
process.env.CTB_TEST_LIB = require('./_合成库.cjs').fixtureLibDir();
const E = require('./_测试环境.cjs');

const ROOT = path.resolve(__dirname, '..');
const LIB = E.allocTempDir();
let fails = 0, total = 0;
const A = (n, ok, d) => { total++; console.log(`${ok ? '[OK]  ' : '[FAIL]'} ${n}${d !== undefined ? '  → ' + String(d).slice(0, 220) : ''}`); if (!ok) fails++; };

/* ---------- Node 侧实现（ESM，动态 import） ---------- */
let K = null;
(async () => {
  K = await import(path.join(ROOT, 'src', 'tools', '_小问.mjs').replace(/\\/g, '/').replace(/^([A-Za-z]):/, 'file:///$1:'));
})().then(runAll).catch(e => { console.error('✖ 装载 _小问.mjs 失败：', e.message); process.exit(1); });

/* ---------- 装载浏览器侧真实代码（与 neg-answer-slot-contract.cjs 同法） ---------- */
function loadV2() {
  const ctx = { console };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const f of ['util.js', 'host.js', 'model.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'src', 'app', 'js', f), 'utf8'), ctx, { filename: f });
  }
  ctx.CTB.views = {};
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src', 'app', 'js', 'views', 'paper.js'), 'utf8'), ctx, { filename: 'views/paper.js' });
  return ctx.CTB;
}
const CTB = loadV2();
const U = CTB.util, M = CTB.model;

function indexFiles(dir, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) { if (e.name === '_索引.json') acc.push(path.join(dir, e.name)); continue; }
    if (e.name.startsWith('_') || e.name.startsWith('.')) continue;
    indexFiles(path.join(dir, e.name), acc);
  }
  return acc;
}
function allCards() {
  const out = [];
  for (const f of indexFiles(LIB)) {
    const j = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
    const base = path.dirname(f);
    const push = (it, subject, dirAbs) => out.push({ item: it, subject, dirAbs, key: (j.student || '?') + '|' + it.id });
    if (Array.isArray(j.items)) for (const it of j.items) push(it, j.subject || '', path.join(base, it.dir || it.id));
    if (j.subjects) for (const [n, v] of Object.entries(j.subjects)) for (const it of (v.items || [])) push(it, n, path.join(base, n, it.dir || it.id));
  }
  return out;
}
const stemOf = x => { const p = path.join(x.dirAbs, '题干.html'); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '') : ''; };

function runGate(args) {
  const r = spawnSync(process.execPath, [E.tool('_作答门禁.mjs'), ...args], {
    cwd: ROOT, encoding: 'utf8', timeout: 30000, windowsHide: true,
    env: { ...process.env, CTB_DATA: LIB, CTB_TEST_LIB: LIB },
  });
  if (r.error || r.status === null) throw r.error || new Error('作答门禁未正常退出');
  return { code: r.status, out: String(r.stdout || ''), err: String(r.stderr || '') };
}

function runAll() {
  const student = '合成学生';
  const card = { id: 'T9101', dir: 'T9101-两问算术', question: '(1)求5+7；(2)求3×6。', answer: '(1) 12；(2) 18', type: '解答题', source: '合成算术卷 · 第1题' };
  const base = path.join(LIB, '八年级-合成学生');
  const dir = path.join(base, '数学', card.dir);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(base, '_索引.json'), JSON.stringify({ student, subjects: { 数学: { items: [card] } } }) + '\n', 'utf8');
  fs.writeFileSync(path.join(dir, '题干.html'), '<div class="stem"><p class="stem-lead">(1)求5+7；(2)求3×6。</p></div>\n', 'utf8');
  const declared = runGate(['补登', '--card', student + '|' + card.id, '--mode', 'zone', '--scope', 'full']);
  if (declared.code !== 0) throw new Error(declared.out + declared.err);
  const cards = allCards();
  console.log(`自建合成库 ${LIB}：${cards.length} 张卡\n`);

  /* ================= M. 判据本身（单元） ================= */
  {
    /* M1 两问都被问（都是解答题，段内无空位）⇒ 缺标注就是缺口 */
    const h2 = '<div class="stem"><p class="stem-lead">(1)求月平均增长率；(2)求降价多少元。</p></div>';
    const r2 = K.multiPartCoverage({ answer: '降价8元' }, { stemHtml: h2 });
    A('M1 两问解答题：只答一问 ⇒ 判为缺口', r2.multi === true && r2.missing.length === 2, `缺 ${r2.missingText}`);

    /* M2 逐问标注齐全 ⇒ 通过 */
    const ok2 = K.multiPartCoverage({ answer: '(1) 月平均增长率25%；(2) 降价8元' }, { stemHtml: h2 });
    A('M2 逐问标注齐全 ⇒ 通过', ok2.multi === true && ok2.missing.length === 0, `覆盖 ${ok2.covered.join(',')}`);

    /* M3 「被引用」的小问不算被问（由第(1)问求得 ⇒ (1) 只是依赖） */
    const h3 = '<div class="stem"><p class="stem-lead">7．(2) 求 3(2m²−3mn−5m−1) 的值（由第(1)问求得）．</p></div>';
    const r3 = K.multiPartCoverage({ answer: '25' }, { stemHtml: h3 });
    A('M3 被引用的小问不算「被问」', r3.multi === false, r3.reason);

    /* M4 只印了 (2)、编号不连续 ⇒ 不是多问整题 */
    const h4 = '<div class="stem"><p class="stem-lead">(2) 求当 x=5 时的函数值。</p></div>';
    const r4 = K.multiPartCoverage({ answer: '12.6' }, { stemHtml: h4 });
    A('M4 编号不连续（只印一问）⇒ 不是多问整题', r4.multi === false, r4.reason);

    /* M5 选择题豁免：(1)(2)(3)(4) 是待判断的说法，答案是 A */
    const h5 = '<div class="stem"><p class="stem-lead">下列说法：(1)长度相等的弧是等弧，(2)相等的圆心角所对的弧相等，(3)劣弧一定比优弧短，(4)直径是圆中最长的弦。其中正确的有（ ）</p></div>';
    const r5 = K.multiPartCoverage({ answer: 'A', answerMode: 'none' }, { stemHtml: h5 });
    A('M5 选择题（answerMode=none）豁免', r5.multi === false, r5.reason);

    /* M6 合卡豁免（answerScope=partial） */
    const h6 = '<div class="stem"><p class="stem-lead">(1) 求 x 的值；(2) 求 y 的值。</p></div>';
    const r6 = K.multiPartCoverage({ answer: 'x=1', answerScope: 'partial' }, { stemHtml: h6 });
    A('M6 合卡（answerScope=partial）豁免', r6.multi === false, r6.reason);

    /* M7 有空位的小问走逐空通道 ⇒ 不要求主答案标注（只有没空位的那一问被要求） */
    const h7 = '<div class="stem"><p class="stem-lead">(1) 填空<span class="blank"></span>；(2) 求 y 的值。</p></div>';
    const r7 = K.multiPartCoverage({ answer: 'x=1', answerSlots: ['x'], answerMode: 'blank' }, { stemHtml: h7 });
    A('M7 有空位的小问走逐空通道 ⇒ 只报没空位的那一问',
      r7.multi === true && r7.missing.length === 1 && r7.missing[0] === 2,
      `问 ${r7.asked.join(',')} / 缺 ${r7.missingText}`);

    const sample = cards.find(x => x.item.id === card.id);
    const coverage = sample && K.multiPartCoverage(sample.item, { stemHtml: stemOf(sample) });
    A('M8 从合成索引和题干读出的两问整题能被覆盖，且逐问答案齐全',
      !!coverage && coverage.multi === true && coverage.asked.join(',') === '1,2' && coverage.missing.length === 0,
      coverage ? `问 ${coverage.asked.join(',')} / 缺 ${coverage.missingText || '无'}` : '合成卡未被读出');

    /* M9 库级正例必须实际检查到多问卡，不能以空库的 0 缺口假绿。 */
    const flagged = [];
    for (const x of cards) {
      const stem = stemOf(x);
      if (!stem) continue;
      const r = K.multiPartCoverage(x.item, { stemHtml: stem });
      if (r.multi && r.missing.length) flagged.push({ x, r });
    }
    A('M9 合成库：多问整题的主答案已全部逐问标注（0 缺口）', cards.length === 1 && !!coverage && coverage.multi && flagged.length === 0,
      `${flagged.length} 张命中：${flagged.map(f => f.x.key).join(' ')}`);
  }

  /* ================= N. 阴性自证（门禁必须真的会红） ================= */
  {
    /* 判据边界仍保留，另在临时库上真跑门禁证明接线会阻断。 */
    const fakeStem = '<div class="stem"><p class="stem-lead">(1)求月平均增长率；(2)求降价多少元。</p></div>';
    const fakeCard = { id: 'T-MP', answer: '(2) 降价8元', answerMode: 'zone', answerScope: 'full' };
    const rr = K.multiPartCoverage(fakeCard, { stemHtml: fakeStem });
    A('N1 阴性：只答第二问 ⇒ 缺口非空（门禁据此报红）', rr.missing.length === 1 && rr.missing[0] === 1, `缺 ${rr.missingText}`);
    /* N2 补上第一问后 ⇒ 缺口清空（修完就绿，证明这条判据可被"改数据"满足，不是死红） */
    const fixed = { ...fakeCard, answer: '(1) 月平均增长率25%；(2) 降价8元' };
    const rf = K.multiPartCoverage(fixed, { stemHtml: fakeStem });
    A('N2 阴性对照：补齐第一问 ⇒ 通过', rf.missing.length === 0, `缺 ${rf.missingText}`);

    const changed = runGate(['补登', '--card', student + '|' + card.id, '--answer', '(2) 18']);
    if (changed.code !== 0) throw new Error(changed.out + changed.err);
    const badGate = runGate(['门禁', '--json']);
    const badJson = JSON.parse(badGate.out);
    A('N3 真门禁：只答第二问 ⇒ exit 1，且明确阻断缺失的第一问',
      badGate.code === 1 && badJson.ok === false && badJson.stats.total === 1 && badJson.stats.block === 1 &&
      badJson.cards[student + '|' + card.id].ok === false && badJson.problems.some(p => p.includes(card.id) && /第\s*1\s*问/.test(p)),
      `exit=${badGate.code} ${badJson.problems.join('；')}`);
    const repaired = runGate(['补登', '--card', student + '|' + card.id, '--answer', card.answer]);
    if (repaired.code !== 0) throw new Error(repaired.out + repaired.err);
    const goodGate = runGate(['门禁', '--json']);
    const goodJson = JSON.parse(goodGate.out);
    A('N4 真门禁：同卡补齐第一问 ⇒ exit 0，实际检查1张卡且0阻断',
      goodGate.code === 0 && goodJson.ok === true && goodJson.stats.total === 1 && goodJson.stats.block === 0 && goodJson.cards[student + '|' + card.id].ok === true,
      `exit=${goodGate.code} ${JSON.stringify(goodJson.stats)}`);
  }

  /* ================= L. 接线（判据必须真的接进门禁） ================= */
  {
    const src = fs.readFileSync(path.join(ROOT, 'src', 'tools', '_作答门禁.mjs'), 'utf8');
    A('L1 门禁 import 了 _小问.mjs', /import\s*\{[^}]*multiPartCoverage[^}]*\}\s*from\s*'\.\/_小问\.mjs'/.test(src));
    A('L2 门禁的 judge 里真的调了 multiPartCoverage', /multiPartCoverage\s*\(/.test(src));
    A('L3 门禁把缺口当成 problems（阻断级）', /multiPartCoverage[\s\S]{0,400}?problems\.push/.test(src));
    /* L4 配方规则必须写明「只收错的那一问 ≠ 答案只答那一问」 */
    const recipes = ['ingest-page', 'ingest-single', 'ingest-independent', 'ingest-auto'];
    const missingRule = recipes.filter(r => {
      const p = path.join(ROOT, 'src', 'recipes', r, 'prompt.md');
      if (!fs.existsSync(p)) return true;
      const t = fs.readFileSync(p, 'utf8');
      return !/答案只答错的那一问|逐问标注/.test(t);
    });
    A('L4 四个配方的提示词都写明了「答案要逐问标注」', missingRule.length === 0,
      missingRule.length ? '缺：' + missingRule.join(' ') : '全有');
    /* L5 官方经验包要有这条卡 */
    const packP = path.join(ROOT, 'src', '官方经验包', 'glimmer-official', 'core', '1.1.0', 'pack.json');
    const pk = JSON.parse(fs.readFileSync(packP, 'utf8').replace(/^\uFEFF/, ''));
    A('L5 官方经验包收录了「多问整题：答案要逐问标注」',
      (pk.cards || []).some(c => c.id === 'multipart-answer-per-question'),
      (pk.cards || []).map(c => c.id).join(','));
  }

  /* ================= R. 渲染（纸面效果：用真渲染代码跑） ================= */
  {
    const src = fs.readFileSync(path.join(ROOT, 'src', 'app', 'js', 'views', 'paper.js'), 'utf8');
    const m = src.match(/function ansHtml\(title, refs\) \{[\s\S]*?\n  \}/);
    const mT = src.match(/function traceLines\(c\) \{[\s\S]*?\n  \}/);
    A('R0 ansHtml 可抽取', !!m && !!mT);
    if (m && mT) {
      const traceLines = new Function('U', 'return (' + mT[0].replace(/^function traceLines/, 'function') + ')')(U);
      const ansHtml = new Function('U', 'M', 'H', 'shHead', 'traceLines', 'return (' + m[0].replace(/^function ansHtml/, 'function') + ')')(
        U, M, CTB.host, (t) => '<div class="sh-h"></div>', traceLines);
      const renderedCard = allCards()[0].item;
      const html = ansHtml('合成算术卷', [{ kid: student, card: renderedCard }]);
      const plain = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      A('R1 答案册印出逐问标注（家长看得见哪句答哪一问）',
        plain.includes('(1) 12') && plain.includes('(2) 18') && plain.includes(card.id),
        plain.slice(0, 200));
      const broken = ansHtml('合成算术卷', [{ kid: student, card: { ...renderedCard, answer: '(2) 18' } }]);
      A('R2 纸面阴性：同卡删去第一问答案后，答案册确实缺第一问标注',
        broken.includes('(2) 18') && !broken.includes('(1) 12') && html.includes('(1) 12'));
    }
  }

  console.log(`\nRESULT=${fails === 0 ? 'PASS' : 'FAIL'} 断言=${total}`);
  if (fails) process.exitCode = 1;
}
