#!/usr/bin/env node
/* 阴性对照（2026-11-29 · 红字冲突假阳性风暴）：红字与采用答案**是否真冲突**的判据
 *
 * 起因（用户报障原话）：「是需要我作为用户来裁决吗？可是我连选择或者填入意见的地方都没有啊」
 *   —— 待办工作台一次冒出 10 条「红字异议」，用户点开发现**没有任何裁决入口**。
 *   逐条查证后：**10 条全是假阳性**（红笔只是划了一道线 / 打了个叉 / 写了个答案片段）。
 *
 * 根因：判据是 `normAns(红字) !== normAns(答案)` —— **纯字面不等**。
 *   而 `teacherAnswer` 的契约是「**红色批注的原文**」—— 红笔在卷面上本来就可以写：
 *     · 一段**描述**（"（本题红笔在孩子所选的 A 选项上划了一道线，未写文字）"）；
 *     · 答案的**一个片段**（"y<−2" / "m≥1，n≤−8" / "8"）。
 *   ⇒ **字面不等 ≠ 答案冲突** ⇒ 每张带红字的卡都挂一条假异议 ⇒ 工作台变成噪音。
 *
 * 本用例守两件事，**两个方向都必须有牙齿**：
 *   §1 **假阳性必须消掉**（噪声方向）：描述性红字、答案片段红字 ⇒ 不算冲突。
 *   §2 **真冲突必须抓住**（危险方向）：红字给出**与采用答案不同的答案主张** ⇒ 算冲突。
 *      ⚠ 这是底线：消得太狠 ⇒ 一张错的卡悄悄进组卷池 ⇒ 比"多一条待办"严重得多。
 *   §3 从零自造索引与卡面：假阳性、真冲突、索引已裁决、卡面已裁决分叉。
 *      通过真实派生桥验证每条异议是否出现，并用去掉裁决标记的反例证明防线有效。
 *   §4 改卡不许抹掉已裁决的记录（2026-11-29 第三个缺陷：改卡无条件重置 teacherConflict
 *      ⇒ 卡面写着"✔ 已裁决"、索引却显示未裁决 ⇒ 待办复活）。
 *      显式变更红字后旧裁决失效；新冲突不得继承裁决，变成无冲突须清除旧对象。
 *
 * 数据纪律：所有样本均为内存数据或自造的 %TEMP%\gn-testlib-* 夹具；
 *   已登记前缀 ⇒ 退出即清。不读取或复制用户库。
 * 运行：node tests\neg-ink-conflict-false-positive.cjs   （挂 unitTests）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const E = require('./_测试环境.cjs');

const REPO = E.REPO;
let pass = 0, fail = 0;
const A = (label, ok, detail) => {
  if (ok) { pass++; console.log('  [OK]   ' + label + (detail ? '  → ' + detail : '')); }
  else { fail++; console.log('  [FAIL] ' + label + (detail ? '  → ' + detail : '')); }
};

/* ── 判据本体是 ESM 模块（src\tools\_红字冲突.mjs），用动态 import 取它 ── */
(async function main() {
  const mod = await import('file:///' + path.join(REPO, 'src', 'tools', '_红字冲突.mjs').replace(/\\/g, '/'));
  const { isRealInkConflict, inkHasSubstance, looseInk, stripInkParens } = mod;

  /* ═══ §1 假阳性必须消掉（噪声方向）═══ */
  console.log('\n═══ §1 描述性红字 / 答案片段 ⇒ 不算冲突 ═══');
  const falsePositives = [
    ['英语·孩子错选上划线', '（本题红笔在孩子所选的 A 选项上划了一道线，未写文字）', 'C。His personal feelings influenced his music.'],
    ['英语·单词有圈划无全文', '（本题红笔在孩子写的单词上有改动，圈划了错处，未写完整单词）', 'succeed'],
    ['数学·红笔打叉并画图', '（红笔打叉并在旁画出正确构造图）', '(2) x² − mx + n² = 0 ⇔ x(m − x) = n²'],
    ['化学·仅划弧线无文字', '（本题红笔仅在选项字母处有少量勾划痕迹，无文字批注）', 'C'],
    ['英语·答题卡无红笔', '（本题答题卡与卷面均未见针对 79 空的红笔改写）', 'written'],
    /* 答案片段：红笔只订正了后半段 / 只写了一个式子 */
    ['数学·答案片段 y<−2', 'y<−2（红笔订正后半段）', 'y 的取值范围是 y>0 或 y<−2'],
    ['数学·答案片段 m≥1，n≤−8', 'm≥1，n≤−8（红笔划改「>」为「≥」、「<」为「≤」）', '(3) m≥1 且 n≤−8（临界点在开区间外，故等号可取）'],
    ['数学·数值+单位 8', '8', '每枚徽章降价 8 元时，5月份销售利润达 8400 元'],
    ['数学·数值+单位 12分钟', '12分钟', '(2)用时最多为12分钟'],
    ['数学·数值片段 −4', '-4', 'x₁+x₂=-4；x₁x₂=-3'],
  ];
  for (const [name, teacher, answer] of falsePositives) {
    A('假阳性消掉：' + name, !isRealInkConflict({ teacherAnswer: teacher, answer }),
      '红字=[' + teacher.slice(0, 34) + ']');
  }
  A('没有红字 ⇒ 不算冲突', !isRealInkConflict({ teacherAnswer: '', answer: 'C' }), '');
  A('红字是空串 ⇒ 不算冲突', !isRealInkConflict({ teacherAnswer: '   ', answer: 'C' }), '');
  A('描述性红字 ⇒ 去掉括注后无实质内容', !inkHasSubstance('（本题红笔在孩子所选的 A 选项上划了一道线，未写文字）'), '');
  A('带括注但前半有实质内容 ⇒ 有实质内容',
    inkHasSubstance('m≥1，n≤−8（红笔划改「>」为「≥」）'), '');

  /* ═══ §2 真冲突必须抓住（危险方向）═══ */
  console.log('\n═══ §2 真冲突必须仍被抓住（漏判 ⇒ 错卡进组卷池）═══');
  const trueConflicts = [
    ['符号不同 > vs ≥', 'k>−4且k≠0', 'k≥−4 且 k≠0'],
    ['数值不同 12 vs 13', '12', '13'],
    ['答案完全不同', 'B', 'C'],
    ['红字给了另一个式子', 'Smin=0.4m²', '(1)p=100/S；(2)S最小为0.4m²'],
    ['红字只写了一个解', 'x=-2', 'x₁=0，x₂=-2'],
    ['红字是另一套推导', 'r²=2²+(x+3)²=4²+x²', 'r=√65/2（约4.03）'],
    ['红字只写一段推导', '②解：CO₂中碳元素质量：8.8g×12/44=2.4g', 'D（m(蜡烛减少)＝m(H₂O)＋m(CO₂)−m(O₂)）'],
    ['红字是提醒而非答案但含实质主张', '要减去参加反应的O₂', 'D（蜡烛减少的质量＝参加反应的碳、氢质量）'],
    ['红字补写了另一个物质', '高锰酸钾', 'C（KMnO₄ 氧化 H₂SO₄ 制 O₂）'],
  ];
  for (const [name, teacher, answer] of trueConflicts) {
    A('真冲突抓住：' + name, isRealInkConflict({ teacherAnswer: teacher, answer }),
      '红字=[' + teacher.slice(0, 34) + ']');
  }
  /* 两个方向的**自证**：旧口径（纯字面不等）与新判据**各漏各的**。
     ⚠ 说清各自漏的是什么，别把两件事混成一句：
       · 旧口径：**不漏真冲突**（字面不等本来就抓得住冲突），但**疯狂误报假阳性** ——
         这才是噪音的来源（旧口径把 10 条假阳性全当冲突）。
       · 新判据：**消掉假阳性**，同时**仍抓住真冲突**（§2 逐条验过）。
     ⇒ 两者的差集恰好落在"旧口径误报、新判据不报"的那批上。 */
  {
    const legacy = (c) => typeof c.teacherAnswer === 'string' && c.teacherAnswer.trim() !== '' &&
      String(c.teacherAnswer).normalize('NFKC').replace(/\s+/g, '') !== String(c.answer).normalize('NFKC').replace(/\s+/g, '');
    const legacyFalse = falsePositives.filter(([n, t, a]) => legacy({ teacherAnswer: t, answer: a }));
    const newFalse = falsePositives.filter(([n, t, a]) => isRealInkConflict({ teacherAnswer: t, answer: a }));
    const legacyMiss = trueConflicts.filter(([n, t, a]) => !legacy({ teacherAnswer: t, answer: a }));
    const newMiss = trueConflicts.filter(([n, t, a]) => !isRealInkConflict({ teacherAnswer: t, answer: a }));
    A('★ 旧口径把这 ' + legacyFalse.length + ' 条假阳性全当冲突 ⇒ 噪音就是这么来的',
      legacyFalse.length === falsePositives.length && newFalse.length === 0,
      '旧口径误报 ' + legacyFalse.length + ' / 新判据误报 ' + newFalse.length);
    A('★ 新判据**没有漏掉任何一条真冲突**（漏判比误报严重得多）',
      newMiss.length === 0, '新判据漏 ' + newMiss.length + ' 例' + (newMiss.length ? '：' + newMiss.map(x => x[0]).join('、') : ''));
    A('（旧口径也不漏真冲突 —— 它的问题是误报，不是漏报；两者差集即本修复的净收益）',
      legacyMiss.length === 0, '旧口径漏 ' + legacyMiss.length + ' 例');
  }

  /* ═══ §3 真实派生桥读取合成索引与卡面（两种索引 / 两种卡片目录）═══ */
  console.log('\n═══ §3 合成冲突库：真冲突保留，假阳性与已裁决条目不复活 ═══');
  {
    const lib = E.allocTempDir('gn-testlib-');
    const mk = (id, teacherAnswer, answer, ruled = false) => ({
      id, dir: id + '-合成卡', teacherAnswer, answer,
      teacherConflict: { teacher: teacherAnswer, adopted: answer, at: '2026-11-01',
        ...(ruled ? { resolvedAt: '2026-11-02', resolvedAs: '官方答案' } : {}) },
    });
    const falseCards = falsePositives.map(([, teacher, answer], i) => mk('M' + (9100 + i), teacher, answer));
    const trueCards = trueConflicts.map(([, teacher, answer], i) => mk('M' + (9200 + i), teacher, answer));
    const resolved = mk('M9300', 'B', 'C', true);
    const splitNested = mk('M9301', 'B', 'C');
    const splitFlat = mk('M9302', '12', '13');
    const noConflict = { ...mk('M9303', 'B', 'C'), teacherConflict: null };
    const singleOpen = mk('M9400', 'B', 'C');
    const singleSplit = mk('M9401', 'B', 'C');
    const singleResolved = mk('M9402', 'B', 'C', true);
    const idx = path.join(lib, '测试甲', '_索引.json');
    const idxSingle = path.join(lib, '测试乙', '_索引.json');
    const write = (file, data) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 1), 'utf8');
    };
    const multi = { student: '测试甲', subjects: { 数学: { items: [
      ...falseCards, ...trueCards, resolved, splitNested, splitFlat, noConflict,
    ] } } };
    write(idx, multi);
    write(idxSingle, { student: '测试乙', subject: '数学', items: [singleOpen, singleSplit, singleResolved] });
    const ruledText = c => '# ' + c.id + '\n\n> 老师红笔：' + c.teacherAnswer + ' ✔ 已裁决（官方答案，2026-11-02）：合成裁决依据\n';
    const faces = [
      [splitNested, path.join(lib, '测试甲', '数学', splitNested.dir, '错题记录.md')],
      [splitFlat, path.join(lib, '测试甲', splitFlat.dir, '错题记录.md')],
      [singleSplit, path.join(lib, '测试乙', singleSplit.dir, '错题记录.md')],
    ];
    for (const [c, face] of faces) write(face, ruledText(c));
    const tracked = [idx, idxSingle, ...faces.map(([, file]) => file)];
    const before = tracked.map(file => fs.readFileSync(file));
    const loaded = JSON.parse(fs.readFileSync(idx, 'utf8')).subjects.数学.items;
    const tcCount = loaded.filter(c => c.teacherConflict).length;
    A('合成库带 teacherConflict 的卡实际落盘且非空', tcCount > 0 && tcCount === loaded.length - 1, tcCount + ' 张（多学科索引）');
    const loadedFalse = loaded.filter(c => falseCards.some(f => f.id === c.id));
    A('未裁决假阳性均经真实判据确认：真冲突数 = 0',
      loadedFalse.length === falsePositives.length && loadedFalse.every(c => !isRealInkConflict(c)), loadedFalse.length + ' 张');
    const loadedTrue = loaded.filter(c => trueCards.some(t => t.id === c.id));
    A('危险方向前置：落盘真冲突样本仍全部判真',
      loadedTrue.length === trueConflicts.length && loadedTrue.every(c => isRealInkConflict(c)), loadedTrue.length + ' 张');

    const { deriveConflictTodos } = await import('file:///' + path.join(REPO, 'src', 'tools', '_异议桥.mjs').replace(/\\/g, '/'));
    const derived = deriveConflictTodos(lib);
    const expected = [...trueCards.map(c => c.id), singleOpen.id].sort();
    const ids = rows => rows.map(d => d.cardId).sort();
    A('派生条目准确等于未裁决真冲突集合（不凭空多派、不漏派）',
      JSON.stringify(ids(derived)) === JSON.stringify(expected), ids(derived).join(','));
    for (const c of [...trueCards, singleOpen]) {
      A('真冲突确实生成一条待办 · ' + c.id, derived.filter(d => d.cardId === c.id).length === 1);
    }
    A('假阳性不再被派生成待办', !derived.some(d => falseCards.some(c => c.id === d.cardId)));
    A('索引已裁决的卡不再生成待办', !derived.some(d => [resolved.id, singleResolved.id].includes(d.cardId)));
    A('卡面已裁决、索引无 resolvedAt 的分叉卡不复活', faces.length > 0 && faces.every(([c]) => !derived.some(d => d.cardId === c.id)), faces.map(([c]) => c.id).join(','));
    A('没有 teacherConflict 对象的卡不凭空生成待办', !derived.some(d => d.cardId === noConflict.id));
    A('多学科和单学科索引均保留学生与学科', derived.length > 0 && derived.every(d => d.subject === '数学' && d.student === (d.cardId === singleOpen.id ? '测试乙' : '测试甲')));
    A('所有派生待办均使用系统裁决契约', derived.length > 0 && derived.every(d => d.derived === true && d.kind === '红字异议' && d.askWho === '系统' && /^XC-/.test(d.id)));
    A('派生桥读取后索引和卡面逐字节未变', tracked.every((file, i) => fs.readFileSync(file).equals(before[i])));
    A('重复派生的待办标识稳定', JSON.stringify(deriveConflictTodos(lib)) === JSON.stringify(derived));

    // 阴性自证：同一张真冲突卡只移除卡面裁决痕迹，待办必须重新出现。
    const [split, face] = faces[0];
    write(face, '# ' + split.id + '\n\n> 老师红笔：B\n');
    const revived = deriveConflictTodos(lib);
    A('阴性自证：去掉卡面裁决标记后，该真冲突必须重新派生',
      revived.length === derived.length + 1 && revived.filter(d => d.cardId === split.id).length === 1);
    write(face, ruledText(split));
    A('恢复卡面裁决标记后，派生集合回到原样', JSON.stringify(deriveConflictTodos(lib)) === JSON.stringify(derived));

    multi.subjects.数学.items.find(c => c.id === trueCards[0].id).teacherConflict.resolvedAt = '2026-11-03';
    write(idx, multi);
    const afterRuling = deriveConflictTodos(lib);
    A('真冲突新增索引裁决后立即从派生集合消失',
      afterRuling.length === derived.length - 1 && !afterRuling.some(d => d.cardId === trueCards[0].id));
  }

  /* ═══ §4 改卡不许抹掉已裁决的记录 ═══ */
  console.log('\n═══ §4 改卡不许抹掉已裁决的 teacherConflict ═══');
  {
    const BASE = E.allocTempDir('gn-testlib-');
    const tool = path.join(REPO, 'src', 'tools', '_录题入库.mjs');
    const stu = path.join(BASE, '测试生');
    fs.mkdirSync(path.join(stu, '数学', 'M9001-测试卡'), { recursive: true });
    fs.writeFileSync(path.join(stu, '_索引.json'), JSON.stringify({
      student: '测试生', grade: '九年级',
      subjects: { 数学: { items: [{
        id: 'M9001', dir: 'M9001-测试卡', question: '<p>测试题面</p>', answer: 'C',
        studentAnswer: 'A', answerSource: '官方答案', answerSourceNote: '菁优网同题页，答案 C',
        causeCode: 'K1', confidence: 'high', sourceImageSha256: '0'.repeat(64),
        teacherAnswer: 'B', inkAttribution: '老师',
        teacherConflict: { teacher: 'B', adopted: 'C', source: '官方答案', note: '与红字不一致', at: '2026-11-01',
          resolvedAt: '2026-11-02', resolvedAs: '官方答案', resolvedNote: '官方答案页逐字命中' },
      }] } },
    }, null, 1), 'utf8');
    fs.writeFileSync(path.join(stu, '数学', 'M9001-测试卡', '错题记录.md'),
      '# M9001\n\n## 正确答案\n\n**C**\n\n> 老师红笔：B ✔ 已裁决（官方答案，2026-11-02）：官方答案页逐字命中\n', 'utf8');

    /* 改卡：cards.json 里**不给** teacherAnswer（模拟"只改别的东西"）⇒
       修前会把整条 teacherConflict 置 null（连带 resolvedAt 一起丢）⇒ 待办复活。 */
    const cards = { cards: [{
      id: 'M9001', subject: '数学', title: '测试卡',
      questionText: '<p>测试题面（改后）</p>', answer: 'C', studentAnswer: 'A',
      answerSource: '官方答案', answerSourceNote: '菁优网同题页，答案 C',
      causeCode: 'K1', confidence: 'high', sourceImageSha256: '0'.repeat(64),
    }] };
    const cardsFile = path.join(BASE, 'cards.json');
    fs.writeFileSync(cardsFile, JSON.stringify(cards, null, 1), 'utf8');

    const env = Object.assign({}, process.env, { CTB_DATA: BASE, CTB_TXN_DIR: path.join(BASE, '_txn') });
    delete env.CTB_LOCK_TOKEN;
    const r = spawnSync(process.execPath, [tool, '改卡', 'M9001', '--file', cardsFile, '--student', '测试生', '--subject', '数学'],
      { encoding: 'utf8', maxBuffer: 32e6, env, cwd: REPO, windowsHide: true });
    A('改卡执行完成', r.status === 0, 'exit=' + r.status + ' ' + String(r.stderr || '').slice(-200));

    const after = JSON.parse(fs.readFileSync(path.join(stu, '_索引.json'), 'utf8').replace(/^\uFEFF/, ''));
    const it = after.subjects.数学.items.find(x => x.id === 'M9001');
    A('★ 已裁决的 teacherConflict **没被抹掉**（对象仍在）', !!it.teacherConflict, JSON.stringify(it.teacherConflict));
    A('★ 裁决痕迹 resolvedAt/resolvedAs 保留',
      it.teacherConflict && it.teacherConflict.resolvedAt === '2026-11-02' && it.teacherConflict.resolvedAs === '官方答案',
      JSON.stringify(it.teacherConflict));
  }

  /* 每种情形独立从已裁决 B/C 起步，防止前一用例结果成为下一用例的隐含前提。 */
  for (const sample of [
    { name: '仍冲突', teacher: 'D', changed: true, state: 'open' },
    { name: '变无冲突', teacher: 'C', changed: true, state: 'none' },
    { name: '归一化同值', teacher: ' Ｂ ', changed: false, state: 'resolved' },
  ]) {
    const base = E.allocTempDir('gn-testlib-');
    const idxFile = path.join(base, '测试生', '_索引.json');
    const cardDir = path.join(base, '测试生', '数学', 'M9001-测试卡');
    fs.mkdirSync(cardDir, { recursive: true });
    fs.writeFileSync(idxFile, JSON.stringify({
      student: '测试生', grade: '九年级', subjects: { 数学: { items: [{
        id: 'M9001', dir: 'M9001-测试卡', question: '测试题面', answer: 'C', studentAnswer: 'A',
        answerSource: '官方答案', answerSourceNote: '菁优网同题页，答案 C', causeCode: 'K1',
        confidence: 'high', sourceImageSha256: '0'.repeat(64), teacherAnswer: 'B', inkAttribution: '老师',
        teacherConflict: { teacher: 'B', adopted: 'C', source: '官方答案', note: '旧红字冲突', at: '2026-11-01',
          resolvedAt: '2026-11-02', resolvedAs: '官方答案', resolvedNote: '旧红字裁决依据' },
      }] } },
    }, null, 1), 'utf8');
    fs.writeFileSync(path.join(cardDir, '错题记录.md'), '# M9001\n\n## 正确答案\n\n**C**\n', 'utf8');
    const cardsFile = path.join(base, 'cards.json');
    fs.writeFileSync(cardsFile, JSON.stringify({ cards: [{
      id: 'M9001', subject: '数学', title: '测试卡', questionText: '测试题面', answer: 'C', studentAnswer: 'A',
      answerSource: '官方答案', answerSourceNote: '菁优网同题页，答案 C', causeCode: 'K1',
      confidence: 'high', sourceImageSha256: '0'.repeat(64), teacherAnswer: sample.teacher, inkAttribution: '老师',
      notes: '合成红字变更回归',
    }] }, null, 1), 'utf8');
    const env = Object.assign({}, process.env, { CTB_DATA: base, CTB_TXN_DIR: path.join(base, '_txn') });
    delete env.CTB_LOCK_TOKEN;
    const r = spawnSync(process.execPath, [path.join(REPO, 'src', 'tools', '_录题入库.mjs'),
      '改卡', 'M9001', '--file', cardsFile, '--student', '测试生', '--subject', '数学'],
    { encoding: 'utf8', maxBuffer: 32e6, env, cwd: REPO, windowsHide: true });
    const after = JSON.parse(fs.readFileSync(idxFile, 'utf8')).subjects.数学.items[0];
    const tc = after.teacherConflict;
    A('红字变更/' + sample.name + '：真实 CLI 成功', r.status === 0,
      'exit=' + r.status + ' ' + String(r.stderr || '').slice(-240));
    A('红字变更/' + sample.name + '：红字原文如实更新', after.teacherAnswer === sample.teacher, after.teacherAnswer);
    const stateOk = sample.state === 'none' ? tc === null : !!tc && tc.teacher === sample.teacher && tc.adopted === 'C' &&
      (sample.state === 'open'
        ? ['resolvedAt', 'resolvedAs', 'resolvedNote'].every(k => !Object.prototype.hasOwnProperty.call(tc, k))
        : tc.resolvedAt === '2026-11-02' && tc.resolvedAs === '官方答案' && tc.resolvedNote === '旧红字裁决依据');
    A('红字变更/' + sample.name + '：冲突与裁决状态符合新红字', stateOk, JSON.stringify(tc));
    const audit = String(r.stderr || '');
    A('红字变更/' + sample.name + '：仅实际变更允许失效并留下原因', sample.changed
      ? audit.includes('允许丢弃裁决痕迹') && audit.includes('红字内容已显式变更，旧裁决失效')
      : !audit.includes('允许丢弃裁决痕迹'), audit.slice(-240));
  }

  /* ═══ §5 索引写守卫：裁决痕迹不许被静默丢掉 ═══ */
  console.log('\n═══ §5 索引写守卫（裁决痕迹单调性保护）═══');
  {
    const { writeIndexGuarded, droppedAdjudications } = await import('file:///' + path.join(REPO, 'src', 'tools', '_安全写.mjs').replace(/\\/g, '/'));
    const mkIdx = (items) => ({ student: '甲', subjects: { 数学: { items } } });
    const ruled = { id: 'M9001', teacherConflict: { teacher: 'B', adopted: 'C', resolvedAt: '2026-11-02', resolvedAs: '官方答案' } };
    const kept = { id: 'M9001', teacherConflict: { teacher: 'B', adopted: 'C', resolvedAt: '2026-11-02', resolvedAs: '官方答案' } };

    A('守卫能识别"同卡丢裁决痕迹"',
      droppedAdjudications(mkIdx([ruled]), mkIdx([{ id: 'M9001', teacherConflict: null }])).length === 1, '');
    A('守卫对"裁决痕迹仍在"不误报',
      droppedAdjudications(mkIdx([ruled]), mkIdx([kept])).length === 0, '');
    A('守卫对"新增卡"不误报',
      droppedAdjudications(mkIdx([]), mkIdx([{ id: 'M9009', teacherConflict: null }])).length === 0, '');
    A('守卫对"旧卡本来就没裁过"不误报',
      droppedAdjudications(mkIdx([{ id: 'M9002', teacherConflict: { teacher: 'B' } }]), mkIdx([{ id: 'M9002', teacherConflict: null }])).length === 0, '');

    /* 写入口的**实际行为**：丢痕迹 ⇒ 抛错且**不写盘**；显式放行 ⇒ 写。 */
    const GUARD_DIR = E.allocTempDir('gn-testlib-');
    const tmpIdx = path.join(GUARD_DIR, 'guard-索引.json');
    fs.writeFileSync(tmpIdx, JSON.stringify(mkIdx([ruled]), null, 1), 'utf8');
    let wrote = false;
    let threw = null;
    try {
      writeIndexGuarded(tmpIdx, mkIdx([{ id: 'M9001', teacherConflict: null }]), {
        write: (f, o) => { wrote = true; fs.writeFileSync(f, JSON.stringify(o, null, 1), 'utf8'); },
        label: '测试',
      });
    } catch (e) { threw = e; }
    A('★ 守卫**拒绝写入**（响亮失败，不是静默丢）', !!threw && /裁决痕迹会被丢掉/.test(threw.message), threw ? threw.message.slice(0, 90) : '没抛错');
    A('★ 拒绝时**零写盘**（原文件原样）', wrote === false &&
      JSON.parse(fs.readFileSync(tmpIdx, 'utf8')).subjects.数学.items[0].teacherConflict.resolvedAt === '2026-11-02', '');

    let wrote2 = false;
    writeIndexGuarded(tmpIdx, mkIdx([{ id: 'M9001', teacherConflict: null }]), {
      write: (f, o) => { wrote2 = true; fs.writeFileSync(f, JSON.stringify(o, null, 1), 'utf8'); },
      allowDropAdjudication: true, label: '测试(显式放行)',
    });
    A('显式 allowDropAdjudication ⇒ 允许写入（留痕后放行）', wrote2 === true, '');
  }

  console.log('\nRESULT=' + (fail === 0 ? 'PASS' : 'FAIL') + ' 断言=' + (pass + fail) + (fail ? ' 失败=' + fail : ''));
  process.exit(fail === 0 ? 0 : 1);
})();
