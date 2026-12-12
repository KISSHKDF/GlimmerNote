#!/usr/bin/env node
/**
 * 着重号（"加点字"）回归（2026-10-25 晚建）——「打点能力」的永久护栏。
 *
 * 用户原话（指着印出来的 Y0001 试卷）：
 *   「从印刷体来看，你的打点能力很差，全库都是这样，如何加强？」
 * 事故根因（实测，不是标错字）：
 *   题干用 `<span class="rd">制</span>` 标加点字，全库 14 处 / 3 张卡，
 *   而 `app.css` **从来没有 `.rd` 规则**（新旧两版都没有）⇒ 加点字被当普通字印出来。
 *   第二层：`.rd` 被语文着重号（点在下）与数学循环节（点在上）混用，混在一起必有一类印错。
 *
 * 断言分四段：
 *   S. 样式：`.rd` 规则存在、真的画出点（伪元素 + 圆角/背景）、没被 display:none 藏起来；
 *      `.rd-above` 把点改到字上方。
 *   R. 渲染链路：真前端净化后 class 不被吞（否则样式再对也没用）；盲解清稿把标记变成"字+组合点"，
 *      老写法 `class="rd"` 与新写法 `class="rd rd-above"` 都必须保留这个语义。
 *   L. 合成样本：明确构造语文点下与数学点上两类卡，题面要求「加点」必须有标记。
 *   D. 阴性自证：没有样式 / 样式被藏 / 题面要加点却没标记 / 两个字一个标记 —— 判定函数必须报红
 *      （否则门禁永远绿 = 假门禁，同 L-175）。
 *
 * 样本只在内存与临时合成库中构造，不读用户库、不起壳。退出码 0=全绿。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');
const E = require('./_测试环境.cjs');

const ROOT = path.resolve(__dirname, '..');
let fails = 0, total = 0;   /* ★ 2026-11-13：total 供 `断言=N` 对账用 */
const A = (n, ok, d) => { total++; console.log(`${ok ? '[OK]  ' : '[FAIL]'} ${n}${d !== undefined ? '  → ' + String(d).slice(0, 200) : ''}`); if (!ok) fails++; };

/* ---------- 装载浏览器侧真实代码 ---------- */
function loadV2() {
  const ctx = { console };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const f of ['util.js', 'host.js', 'model.js']) vm.runInContext(fs.readFileSync(path.join(ROOT, 'src', 'app', 'js', f), 'utf8'), ctx, { filename: f });
  ctx.CTB.views = {};
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src', 'app', 'js', 'views', 'paper.js'), 'utf8'), ctx, { filename: 'views/paper.js' });
  return ctx.CTB;
}
const CTB = loadV2();
const M = CTB.model;

/* CLI 模块在 import 时会解析库根并执行动作；只装载其中无副作用的真实函数正文。
 * 锚点缺失或重复就失败，不复刻判据，也不给模块访问环境中的 CTB_DATA。 */
function sourceBetween(file, start, end) {
  const text = fs.readFileSync(path.join(ROOT, 'src', 'tools', file), 'utf8');
  const at = text.indexOf(start), to = text.indexOf(end, at + start.length);
  if (at < 0 || to < 0 || text.indexOf(start, at + start.length) >= 0) throw new Error(file + ' 的纯函数边界失效');
  return text.slice(at, to).replace(/^export /gm, '');
}
const logic = {};
vm.runInNewContext(
  sourceBetween('_着重号门禁.mjs', 'export const DOT_WORDS', '/* ---------- CLI ---------- */') +
  '\nthis.GATE = { judgeCard, judgeCss };\n' +
  sourceBetween('_盲解复核.mjs', 'export function stemToText(html)', 'function stemOf(x)') +
  '\nthis.BLIND = { stemToText };', logic, { filename: '真实着重号与清稿函数', timeout: 10000 });
const { GATE, BLIND } = logic;
const SAMPLES = [
  { key: '合成|点下', subject: '语文', question: '读出加点字的读音。',
    stem: '<div class="stem"><p>读出加点字的读音：<span class="rd">春</span><span class="rd">风</span>。</p></div>' },
  { key: '合成|点上', subject: '数学', question: '把循环小数写成分数。',
    stem: '<div class="stem"><p>把循环小数 0.<span class="rd rd-above">3</span><span class="rd rd-above">6</span> 写成分数。</p></div>' },
];

function runAll() {
  const css = fs.readFileSync(path.join(ROOT, 'src', 'app', 'css', 'app.css'), 'utf8');
  console.log(`内存合成样本：${SAMPLES.length} 张卡（点下/点上各一张）\n`);

  /* ================= S. 样式 ================= */
  {
    const j = GATE.judgeCss(css);
    A('S1 app.css 里有 .rd 规则且真的画点（2026-10-25 事故判据）', j.ok, j.problems.map(p => p.code).join(',') || 'OK');
    A('S2 着重号点在字下方（bottom 取负值）', /\.rd::after\s*\{[^}]*bottom\s*:\s*-/.test(css), 'bottom 为负');
    A('S3 循环节把点改到字上方（.rd-above 覆盖 bottom/top）',
      /\.rd-above::after\s*\{[^}]*bottom\s*:\s*auto/.test(css) && /\.rd-above::after\s*\{[^}]*top\s*:\s*-/.test(css), '有');
    A('S4 点的颜色跟随文字（currentColor，不写死成灰）', /\.rd::after\s*\{[^}]*background\s*:\s*currentColor/.test(css), '有');
  }

  /* ================= R. 渲染链路 ================= */
  {
    /* 真前端净化：class 必须透传（STEM_ATTRS 白名单里有 class） */
    const html = '<div class="stem"><p class="stem-lead">A. 增其旧<span class="rd">制</span>　B. 四<span class="rd">时</span>之景不同</p></div>';
    const card = Object.assign({ id: 'T-RD', stemHtml: html, answerMode: 'none', type: '选择题' });
    const out = M.stemHtmlSafe(card);
    A('R1 净化后 rd 标记仍在（class 不被白名单吞掉）', (out.match(/class="rd"/g) || []).length === 2, out.slice(0, 160));

    /* 盲解清稿：老写法与新写法都必须变成"字 + 组合点 U+0307" */
    const t1 = BLIND.stemToText(html);
    A('R2 清稿保留加点语义（class="rd" → 字+组合点）', t1.indexOf('\u0307') >= 0 && /制\u0307/.test(t1), JSON.stringify(t1.slice(0, 40)));
    const htmlAbove = '<p>2.0<span class="rd rd-above">5</span><span class="rd rd-above">0</span></p>';
    const t2 = BLIND.stemToText(htmlAbove);
    A('R3 清稿同样认新写法（rd rd-above 不被漏掉）', /5\u0307/.test(t2) && /0\u0307/.test(t2), JSON.stringify(t2));
    /* 老数据逐字等价：改正则前后同一张卡必须得到同一段清稿 */
    const oldStyle = '<p>A.<span class="rd">制</span></p>';
    A('R4 放宽正则对老数据逐字等价（同输入同输出）',
      BLIND.stemToText(oldStyle) === 'A.制\u0307', '与固定清稿逐字相同');
    const safeAbove = M.stemHtmlSafe({ id: 'T-ABOVE', stemHtml: htmlAbove, answerMode: 'none', type: '计算题' });
    A('R5 前端净化保留循环节的 rd-above 修饰类',
      GATE.judgeCard({ stem: safeAbove }).marks.filter(m => m.above).length === 2, safeAbove);
  }

  /* ================= L. 合成正例 ================= */
  {
    /* 每个样本先经过真实前端净化，再交给生产门禁，覆盖标记在渲染链路里被吞的回归。 */
    const rows = SAMPLES.map(x => Object.assign({ key: x.key, subject: x.subject },
      GATE.judgeCard({ stem: M.stemHtmlSafe({ id: x.key, stemHtml: x.stem, answerMode: 'none', type: '填空题' }), question: x.question })));
    const withMarks = rows.filter(r => r.marks.length);
    const saysDot = rows.filter(r => r.saysDot);
    const bad = rows.filter(r => !r.ok && !r.archived);
    A('L0 合成样本有题面要求加点的卡（否则本段等于没测）', saysDot.length >= 1, `${saysDot.length} 张：${saysDot.map(r => r.key).join(' ')}`);
    A('L1 题面要求加点的卡都有标记', saysDot.every(r => r.marks.filter(m => !m.inSvg).length > 0), saysDot.filter(r => !r.marks.filter(m => !m.inSvg).length).map(r => r.key).join(' ') || '全齐');
    A('L2 标记一律一字一个（多字等于没标）', rows.every(r => !r.problems.some(p => p.code === 'dot-multi')), bad.map(r => r.key).join(' ') || '全绿');
    A('L3 合成正例门禁绿（含真实样式）', bad.length === 0 && GATE.judgeCss(css).ok, bad.length ? bad.map(r => `${r.key}:${r.problems.map(p => p.code).join(',')}`).join(' ') : '全绿');
    /* 语文着重号必须点在字下；数学循环节点在字上 —— 两类都要有实例（说明没混用） */
    const below = withMarks.filter(r => r.marks.some(m => !m.above));
    const above = withMarks.filter(r => r.marks.some(m => m.above));
    A('L4 着重号（点在下）与循环节（点在上）都有实例', below.length > 0 && above.length > 0,
      `点在下 ${below.length} 张：${below.map(r => r.key).join(' ')} ｜ 点在上 ${above.length} 张：${above.map(r => r.key).join(' ')}`);
    A('L5 语文样本全部点下，数学样本全部点上且各有两个标记', rows.every(r =>
      r.marks.length === 2 && r.marks.every(m => m.above === (r.subject === '数学'))));
  }

  /* ================= D. 阴性自证 ================= */
  {
    const g1 = GATE.judgeCard({ stem: '<p>下列句中加点字词古今义相同的一项是（　）</p><p>A. 增其旧制</p>', question: '' });
    A('D1 题面说加点却无标记 → 报红', !g1.ok && g1.problems.some(p => p.code === 'dot-missing'), g1.problems.map(p => p.code).join(',') || '未报红');

    const g2 = GATE.judgeCard({ stem: '<p>下列加点字</p><p><span class="rd">旧制</span></p>' });
    A('D2 一个标记点两个字 → 报红', !g2.ok && g2.problems.some(p => p.code === 'dot-multi'), g2.problems.map(p => p.code).join(',') || '未报红');

    const g3 = GATE.judgeCss('/* 没有 rd 规则 */\n.blank{min-width:3em}');
    A('D3 CSS 里删掉 .rd 规则 → 报红（本次事故复现）', !g3.ok && g3.problems.some(p => p.code === 'style-missing'), g3.problems.map(p => p.code).join(',') || '未报红');

    const g4 = GATE.judgeCss('.rd{display:none}');
    A('D4 .rd 被藏起来 → 报红', !g4.ok && g4.problems.some(p => p.code === 'style-hidden'), g4.problems.map(p => p.code).join(',') || '未报红');

    const g5 = GATE.judgeCss('.rd{position:relative}');
    A('D5 .rd 规则在但不画点 → 报红', !g5.ok && g5.problems.some(p => p.code === 'style-invisible'), g5.problems.map(p => p.code).join(',') || '未报红');

    const g6 = GATE.judgeCard({ stem: '<p>加点字</p><svg viewBox="0 0 10 10"><span class="rd">制</span></svg>' });
    A('D6 标记写进 svg 里 → 报红', !g6.ok && g6.problems.some(p => p.code === 'dot-in-svg'), g6.problems.map(p => p.code).join(',') || '未报红');

    const stripped = SAMPLES[0].stem.replace(/<span class="rd">([^<]*)<\/span>/g, '$1');
    const g7 = GATE.judgeCard({ stem: stripped, question: SAMPLES[0].question });
    A('D7 从同一合成正例去掉标记 → dot-missing', !g7.ok && g7.problems.some(p => p.code === 'dot-missing'));
    const wrongSide = GATE.judgeCard({ stem: SAMPLES[1].stem.replace(/ rd-above/g, '') });
    A('D8 循环节丢失点上修饰类 → 明确警告位置错用', wrongSide.warns.some(w => w.includes('循环节')) && wrongSide.marks.every(m => !m.above));
    for (const [name, body] of [
      ['content:none', "content:none;width:1em;height:1em;background:currentColor"],
      ['宽度为0', "content:'';width:0;height:1em;background:currentColor"],
      ['高度为0', "content:'';width:1em;height:0;background:currentColor"],
      ['缺绘制形态', "content:'';width:1em;height:1em"],
    ]) {
      const broken = GATE.judgeCss('.rd{position:relative}.rd::after{' + body + '}.other{background:red;border-radius:50%}');
      A('D9 ' + name + ' 不能借别处背景或圆角假绿', !broken.ok && broken.problems.some(p => p.code === 'style-invisible'));
    }
  }

  /* ================= C. 真实 CLI 的开发/部署布局 ================= */
  {
    const wf = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, 'utf8'); };
    const run = (tool, lib) => {
      const r = spawnSync(process.execPath, [tool, '门禁', '--json'], {
        encoding: 'utf8', timeout: 10000,
        env: Object.assign({}, process.env, { CTB_DATA: lib }),
      });
      let json = null;
      try { json = JSON.parse(r.stdout); } catch { }
      return { code: r.status, json, err: r.error ? r.error.message : r.stderr };
    };
    for (const layout of ['源码', '部署']) for (const folder of ['plain', '路径 含空格%#']) {
      const base = path.join(E.allocTempDir('gn-testlib-'), folder);
      const app = path.join(base, layout === '源码' ? 'src' : 'app');
      const tools = path.join(app, 'tools');
      const web = layout === '源码' ? path.join(app, 'app') : app;
      E.copyToolDeps(['_着重号门禁.mjs'], tools);
      wf(path.join(web, 'index.html'), '<!doctype html>\n');
      const cssFile = path.join(web, 'css', 'app.css');
      wf(cssFile, css);
      const lib = path.join(base, 'data');
      wf(path.join(lib, '_索引.json'), JSON.stringify({ student: '合成', subject: '语文', items: [
        { id: 'Y0001', dir: 'Y0001-加点', question: SAMPLES[0].question },
      ] }));
      const stemFile = path.join(lib, 'Y0001-加点', '题干.html');
      wf(stemFile, SAMPLES[0].stem);
      const tool = path.join(tools, '_着重号门禁.mjs');
      const tag = layout + '/' + folder;
      const good = run(tool, lib);
      A('C1 ' + tag + '：真实 CLI 正确读取界面根 CSS，合法卡全绿',
        good.code === 0 && good.json && good.json.ok && good.json.style.ok
        && good.json.stats.total === 1 && good.json.stats.withMarks === 1,
        'exit=' + good.code + ' ' + (good.json ? JSON.stringify(good.json.style) : good.err));

      /* 部署时即使错误的 app/app/css 里有好样式，也不能掩盖实际界面样式损坏。 */
      if (layout === '部署') wf(path.join(web, 'app', 'css', 'app.css'), css);
      wf(cssFile, '.other{background:red}\n');
      const badCss = run(tool, lib);
      A('C2 ' + tag + '：实际 CSS 缺 .rd 仍 exit 1（不借错误目录样式变绿）',
        badCss.code === 1 && badCss.json && !badCss.json.ok && !badCss.json.style.ok
        && badCss.json.style.problems.some(p => p.code === 'style-missing'),
        'exit=' + badCss.code);

      wf(cssFile, css);
      wf(stemFile, '<p>读出加点字的读音：春风。</p>');
      const badCard = run(tool, lib);
      A('C3 ' + tag + '：样式正常而题面缺标记仍 exit 1',
        badCard.code === 1 && badCard.json && !badCard.json.ok && badCard.json.style.ok
        && badCard.json.stats.block === 1 && badCard.json.cards['合成|Y0001'].ok === false,
        'exit=' + badCard.code);
    }
  }

  console.log(`\nRESULT=${fails ? 'FAIL(' + fails + ')' : 'PASS'}` + '  断言=' + total + '  失败=' + fails);
  process.exit(fails ? 1 : 0);
}

runAll();
