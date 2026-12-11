#!/usr/bin/env node
/**
 * 拾光小册 · 「不可判定主观题」回归。
 * 自行构造开放题、评分题、分点题与客观题，不读取用户库或核对某张真卡的当前状态。
 *
 * 本用例守：
 *   M. 判据本体（单元）：三条件同时成立才阻断 / 缺一条都放行 / 误伤防护；
 *   L. 接线：`_录题入库.mjs` 真的 import 了判据、真的当 problems 拒收；
 *   G. 门禁工具：真的 import 了判据；
 *   R. 临时合成库：实际 CLI 的发现、卡面读取、正反样本与退出码语义；
 *   N. 阴性自证：把判据的任一条件拆掉 ⇒ 必须不再阻断（证明它真的是"三条件同时成立"）。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { pathToFileURL } = require('url');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
let fails = 0, total = 0;
const A = (n, ok, d) => { total++; console.log(`${ok ? '[OK]  ' : '[FAIL]'} ${n}${d !== undefined ? '  → ' + String(d).slice(0, 220) : ''}`); if (!ok) fails++; };

let S = null;
(async () => {
  /* ⚠ 路径按 __dirname 推，不写死盘符（公开仓不许出现本机路径） */
  const modUrl = pathToFileURL(path.join(ROOT, 'src', 'tools', '_主观题.mjs')).href;
  S = await import(modUrl);
})().then(runAll).catch(e => { console.error('✖ 装载失败：', e.message); process.exit(1); });

function runAll() {
  const { judgeOpenSubjective, hasOpenTypeWord, hasObjectiveGround } = S;

  console.log('── 判据本体（单元）──');

  /* M1：合成开放题同时满足三个条件 ⇒ 必须阻断。 */
  const openCard = {
    question: '小树在风中生长的故事给你什么启示？请谈一谈。',
    answer: '遇到困难要坚持，也要调整方法。',
    studentAnswer: '要勇敢。',
    causeNote: '答得空泛，只泛泛谈了勇敢。',
    teacherAnswer: '',
    notes: '',
  };
  const v1 = judgeOpenSubjective(openCard);
  A('M1 合成开放题 ⇒ 判不可判定（阻断）', v1.blocked === true, v1.code);
  A('M1b 阻断证据链完整（三条都在）', v1.evidence.length >= 3, v1.evidence.join(' | '));

  /* M2：卡面若**有具体分数** ⇒ 放行（孩子有可核对的评分依据）。 */
  const withScore = { ...openCard, answer: '本题得分6，按已登记的评分结果对照。' };
  A('M2 有具体分数（得分6）⇒ 放行', judgeOpenSubjective(withScore).blocked === false);

  /* M3：卡面若**有可枚举采分点清单** ⇒ 放行 */
  const withPoints = { ...openCard, answer: '① 坚持观察；② 调整方法。' };
  A('M3 有可枚举采分点清单 ⇒ 放行', judgeOpenSubjective(withPoints).blocked === false);

  /* M4：题干**不是**开放题型（客观题）⇒ 放行（哪怕答案长、判错点笼统） */
  const objective = { ...openCard, question: '计算 6 × 7。' };
  A('M4 客观题题干 ⇒ 放行', judgeOpenSubjective(objective).blocked === false);

  /* M5：「错在哪一步」**具体** ⇒ 放行（判错点可客观指认） */
  const specificCause = { ...openCard, causeNote: '把原文的「向左」抄成了「向右」，方向相反。' };
  A('M5 判错点具体 ⇒ 放行', judgeOpenSubjective(specificCause).blocked === false);

  /* M6：答案来源注记不属于判错依据，哪怕里面有分数或分点。 */
  const noteOnly = { ...openCard, answerSourceNote: '①坚持；②调整方法。得分6；漏掉两个采分点。' };
  A('M6 只有 answerSourceNote 提到「采分点」⇒ 仍判不可判定（不被误放行）', judgeOpenSubjective(noteOnly).blocked === true);

  /* M7：辅助函数 */
  A('M7 hasOpenTypeWord 命中「启示」', hasOpenTypeWord(openCard.question) === true);
  A('M7b hasOpenTypeWord 不命中客观题', hasOpenTypeWord(objective.question) === false);
  A('M7c hasObjectiveGround 不扫 answerSourceNote', hasObjectiveGround(noteOnly).ok === false);

  console.log('\n── 接线（入库器真的拒收）──');

  /* L1：入库器 import 了判据 */
  const ingestSrc = fs.readFileSync(path.join(ROOT, 'src', 'tools', '_录题入库.mjs'), 'utf8');
  A('L1 _录题入库.mjs import 了 _主观题.mjs', /import\s*\{[^}]*judgeOpenSubjective[^}]*\}\s*from\s*'\.\/_主观题\.mjs'/.test(ingestSrc));
  A('L1b 入库器把它当 problems 拒收', /judgeOpenSubjective\(/.test(ingestSrc) && /openSubj\.blocked/.test(ingestSrc));

  console.log('\n── 门禁工具接线 ──');

  /* G1：门禁工具 import 判据 */
  const gateSrc = fs.readFileSync(path.join(ROOT, 'src', 'tools', '_主观题门禁.mjs'), 'utf8');
  A('G1 _主观题门禁.mjs import 了 _主观题.mjs', /from\s*'\.\/_主观题\.mjs'/.test(gateSrc));
  A('G1b 门禁工具存在', fs.existsSync(path.join(ROOT, 'src', 'tools', '_主观题门禁.mjs')));
  A('G1c 撤卡工具存在', fs.existsSync(path.join(ROOT, 'src', 'tools', '_撤卡.mjs')));

  console.log('\n── 阴性自证：判据必须真的会红 ──');

  /* N1：先确认无客观依据的基线会阻断；M2/M3 与 R4 验证补依据后真正转绿。 */
  const brokenNoGround = judgeOpenSubjective({ ...openCard });
  A('N1 基线：无客观依据的开放题确实被阻断', brokenNoGround.blocked === true);

  /* N2：把 ①（题型词）拆掉 ⇒ 必放行 */
  const noOpenWord = { ...openCard, question: '这棵树长在什么方向？请作答。' };
  A('N2 去掉题型词 ⇒ 不再阻断（① 真的在起作用）', judgeOpenSubjective(noOpenWord).blocked === false);

  /* N3：把 ③（笼统判错点）拆掉 ⇒ 必放行 */
  const specific = { ...openCard, causeNote: '把原文的「东风」写成「西风」，抄错了方向。' };
  A('N3 判错点变具体 ⇒ 不再阻断（③ 真的在起作用）', judgeOpenSubjective(specific).blocked === false);

  /* N4：判据本体被改坏（把三条件恒真）时，本用例应能抓到 —— 用一个"应该放行却会被判阻断"的样本 */
  A('N4 客观题不会被误伤（题干无题型词 ⇒ 恒放行）', judgeOpenSubjective(objective).blocked === false);

  console.log('\n── 临时合成库：真实 CLI 正反对照 ──');
  const parent = fs.realpathSync.native(os.tmpdir());
  const lib = fs.realpathSync.native(fs.mkdtempSync(path.join(parent, 'gn-open-subjective-')));
  try {
    const index = path.join(lib, '学生甲', '_索引.json');
    const cards = [objective, withScore, withPoints, specificCause].map((c, i) => ({
      ...c, id: 'T' + i, dir: 'T' + i,
    }));
    const writeCards = () => {
      fs.mkdirSync(path.dirname(index), { recursive: true });
      fs.writeFileSync(index, JSON.stringify({ student: '学生甲', subjects: { 语文: { items: cards } } }), 'utf8');
      for (const c of cards) {
        const dir = path.join(lib, '学生甲', '语文', c.dir);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, '错题记录.md'), c.recordText || '## 错在哪一步\n\n' + c.causeNote + '\n', 'utf8');
      }
    };
    const run = (json = true) => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'src', 'tools', '_主观题门禁.mjs'), '门禁', ...(json ? ['--json'] : [])], {
        cwd: lib, env: { ...process.env, CTB_DATA: lib, CTB_TEST_LIB: lib }, encoding: 'utf8', timeout: 10000,
      });
      if (r.error) throw r.error;
      return { code: r.status, text: r.stdout + r.stderr, report: json ? JSON.parse(r.stdout) : null };
    };
    writeCards();
    const before = fs.readFileSync(index, 'utf8');
    const good = run();
    A('R1 纯正例库：真实门禁退出0', good.code === 0, good.text);
    A('R1a 正例库实际发现全部四张卡', good.report.checked === 4, good.report.checked);
    A('R1b 客观题与可判定开放题均不阻断', good.report.ok === true && good.report.blocked === 0);
    for (const c of cards.slice(1)) A('R1c 可判定开放题未被误伤：' + c.id,
      good.report.reported.some(r => r.key === '学生甲|' + c.id));
    A('R1d 门禁只读，索引字节不变', fs.readFileSync(index, 'utf8') === before);

    /* 索引不给 causeNote，强制验证 CLI 真从卡面「错在哪一步」取到笼统判错点。 */
    cards.push({ ...openCard, causeNote: '', id: 'T-BLOCK', dir: 'T-BLOCK', recordText: '## 错在哪一步\n\n' + openCard.causeNote + '\n' });
    writeCards();
    const bad = run();
    A('R2 加入不可判定题：真实门禁退出1', bad.code === 1, bad.text);
    A('R2a 阻断数恰好1且没有漏发现卡', bad.report.ok === false && bad.report.blocked === 1 && bad.report.checked === 5);
    A('R2b 阻断码及卡号来自真正判据', bad.report.problems.length === 1 && bad.report.problems[0].key === '学生甲|T-BLOCK' && bad.report.problems[0].code === 'open-subjective');
    A('R2c 从卡面取判错点后仍给出三条证据', bad.report.problems[0].evidence.length >= 3);
    const human = run(false);
    A('R3 人类输出与JSON模式同样退出1', human.code === bad.code && human.text.includes('学生甲|T-BLOCK'));

    cards[cards.length - 1].answer = withScore.answer;
    writeCards();
    const repaired = run();
    A('R4 只补客观评分依据便恢复放行', repaired.code === 0 && repaired.report.blocked === 0 && repaired.report.checked === 5);
    A('R4a 补依据后的候选仍在报告中', repaired.report.reported.some(r => r.key === '学生甲|T-BLOCK'));
  } finally {
    if (path.dirname(lib) !== parent || !path.basename(lib).startsWith('gn-open-subjective-') || fs.realpathSync.native(lib) !== lib) throw new Error('拒绝清理非本用例临时目录');
    fs.rmSync(lib, { recursive: true, force: true });
  }

  console.log(`\nRESULT=${fails ? 'FAIL(' + fails + ')' : 'PASS'}  断言=${total}  失败=${fails}`);
  process.exit(fails ? 1 : 0);
}
