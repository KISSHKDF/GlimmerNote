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
 *   §3 真库回归：真库 40 张带 teacherConflict 的卡，逐条核对判据输出
 *      （**只读**，不写用户库）。
 *   §4 改卡不许抹掉已裁决的记录（2026-11-29 第三个缺陷：改卡无条件重置 teacherConflict
 *      ⇒ 卡面写着"✔ 已裁决"、索引却显示未裁决 ⇒ 待办复活）。
 *
 * 数据纪律：§1/§2/§4 全在 %TEMP%\gn-testlib-* 夹具里跑（已登记前缀 ⇒ 退出即清）；
 *   §3 只**读**真库。**不碰用户真库**。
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

  /* ═══ §3 真库回归（只读）═══ */
  console.log('\n═══ §3 真库回归：真库 40 张带 teacherConflict 的卡 ═══');
  {
    const lib = process.env.CTB_REAL_LIB || E.LIB;
    /* ⚠ 学生目录名**不能硬编码**（隐私红线：真实化名不得进代码仓；repo-hygiene 会判红）。
       ⇒ 动态取库里第一个有卡的学生。 */
    let stuName = '';
    try {
      for (const d of fs.readdirSync(lib, { withFileTypes: true })) {
        if (!d.isDirectory() || d.name.startsWith('_') || d.name.startsWith('.')) continue;
        if (fs.existsSync(path.join(lib, d.name, '_索引.json'))) { stuName = d.name; break; }
      }
    } catch (e) { }
    const idx = stuName ? path.join(lib, stuName, '_索引.json') : '';
    if (!fs.existsSync(idx)) {
      A('真库不可达（跳过 §3，不判红）', true, '未找到 ' + idx);
    } else {
      const j = JSON.parse(fs.readFileSync(idx, 'utf8').replace(/^\uFEFF/, ''));
      let total = 0, openOnes = [], openReal = 0;
      for (const sn of Object.keys(j.subjects || {})) {
        for (const it of j.subjects[sn].items || []) {
          if (!it.teacherConflict) continue;
          total++;
          if (!it.teacherConflict.resolvedAt) {
            openOnes.push(it.id);
            if (isRealInkConflict(it)) openReal++;
          }
        }
      }
      A('真库带 teacherConflict 的卡 > 0', total > 0, total + ' 张');
      A('★ 未裁决的 ' + openOnes.length + ' 条里，真冲突数 = 0（这批全是假阳性）',
        openReal === 0, '真冲突 ' + openReal + ' 条：' + openOnes.filter(id => {
          const sn = Object.keys(j.subjects).find(s => (j.subjects[s].items || []).some(x => x.id === id));
          const it = (j.subjects[sn].items || []).find(x => x.id === id);
          return isRealInkConflict(it);
        }).join(','));

      /* 关键回归：**卡面已裁决、索引却没 resolvedAt** 的卡（本次事故的形态）
         —— 这就是"待办复活"的现场。断言它们**不再被派生**。
         ⚠ 判据写成**通用**的（不写死具体卡号）：凡卡面红字行有「✔ 已裁决」痕迹、
           而索引里 teacherConflict 没有 resolvedAt 的卡 ⇒ 一律不该再派生。 */
      const { deriveConflictTodos } = await import('file:///' + path.join(REPO, 'src', 'tools', '_异议桥.mjs').replace(/\\/g, '/'));
      const derived = deriveConflictTodos(lib);
      /* 找出「卡面已裁决但索引无 resolvedAt」的卡（分叉现场） */
      const split = [];
      for (const sn of Object.keys(j.subjects || {})) {
        for (const it of j.subjects[sn].items || []) {
          if (!it.teacherConflict || it.teacherConflict.resolvedAt) continue;
          const dirs = [];
          if (sn) dirs.push(path.join(lib, stuName, sn, String(it.dir || ''), '错题记录.md'));
          dirs.push(path.join(lib, stuName, String(it.dir || ''), '错题记录.md'));
          for (const md of dirs) {
            let txt = '';
            try { txt = fs.readFileSync(md, 'utf8'); } catch { continue; }
            if (/✔\s*已裁决/.test(txt)) { split.push(it.id); break; }
          }
        }
      }
      const revived = derived.filter(d => split.indexOf(d.cardId) >= 0);
      A('★ 卡面已裁决、索引无 resolvedAt 的卡（' + split.length + ' 张）不再复活成待办（卡面 ✔ 已裁决 兜底生效）',
        revived.length === 0, '分叉卡 ' + split.join(',') + '；复活 ' + revived.map(d => d.cardId).join(','));

      /* 判据 ③ 的"描述性红字"必须让这些条目**根本不被派生**（新判据下的假阳性）——
         但派生桥是读**卡上的 teacherConflict**，不是重算判据 ⇒ 它们仍会派生，
         除非卡面已裁决。所以本断言只针对"已裁决"这一条，不混两件事。 */
      A('派生条目总数 ≤ 未裁决冲突数（不凭空多派）',
        derived.length <= openOnes.length + 1, '派生 ' + derived.length + ' / 未裁决 ' + openOnes.length);
    }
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
