#!/usr/bin/env node
/**
 * neg-paper-reject-sync.cjs —— 组卷"剔除被门禁拦下的题"必须同步卷面题源（2026-10-31 建，
 * 外部 codex 审查 D03 的护栏）
 *
 * 缺陷（修前实测）：
 *   卷面 E0001、E0002；工具拒绝 E0001；用户点「剔除并继续」⇒
 *   ① 只有 `groups[curKey]` 被过滤 ⇒ 提交给工具的只剩 E0002（这条是对的）；
 *   ② 但预览/打印/答案册都读 `sheet.refs`（renderSheets）⇒ **纸面仍印着被拦的 E0001**；
 *   ③ 清篮用的是 `new Set(sheet.refs…)` ⇒ **没入账的 E0001 也被从篮子里摘掉**，
 *      用户以为印过了，实际台账里没有、篮子也没了（静默少题）；
 *   ④ 纸面第 2 题（E0002）在台账里成了第 1 题 ⇒ 家长按卷面题号回录必然对错位置。
 *
 * 判据（三条主判据 + 一条正向 + 阴性自证）：
 *   ① 剔除后 `sheet.refs` 里不得再有被拒的卡；
 *   ② `renderSheets()`（= 打印/预览/答案册的唯一渲染源）里不得再出现被拒卡号；
 *   ③ 篮子只摘"真正入账的那些题"，被拒的题必须留在篮子里；
 *   ④ 正向：入账成功的题仍从篮子里摘掉（不能为修 ③ 把清篮整个废掉）；
 *   ⑤ 阴性自证：把"同步 sheet.refs"这段摘掉 ⇒ ①② 必须变红。
 *
 * 用法：node tests\neg-paper-reject-sync.cjs
 * 退出码：0=PASS / 1=FAIL
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { dom } = require('./neg-student-workflows.cjs');

const ROOT = path.resolve(__dirname, '..');
let worst = 0, passed = 0;
function A(name, ok, detail) {
  if (ok) { passed++; console.log('[OK]   ' + name + (detail ? '  → ' + String(detail).slice(0, 220) : '')); }
  else { worst++; console.log('[FAIL] ' + name + (detail ? '  → ' + String(detail).slice(0, 220) : '')); }
}
const read = f => fs.readFileSync(path.join(ROOT, 'src', 'app', 'js', f), 'utf8');

/** 载入真实前端 + 真实 paper.js（只在**内存**里给它补两个测试口，不改文件） */
function makeEnv(overrides) {
  const ov = overrides || {};
  const CTB = {};
  const store = {};
  const ctx = {
    CTB, console, setTimeout, clearTimeout, setInterval, clearInterval, Date, Math, JSON, Promise,
    localStorage: {
      getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; },
    },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
  };
  ctx.addEventListener = () => { };
  ctx.removeEventListener = () => { };
  ctx.window = ctx; ctx.globalThis = ctx; ctx.window.CTB = CTB;
  ctx.document = dom();
  const el = ctx.document.view;
  vm.createContext(ctx);
  const load = (f, src) => vm.runInContext(src || read(f), ctx, { filename: f });
  for (const f of ['util.js', 'host.js', 'model.js', 'shell.js']) load(f);

  /* paper.js 里 `sheet`/`commitPaper`/`renderSheets` 都是模块私有的：
     只在内存源码末尾补三个测试口（文件本身不动），见文件头说明。 */
  const patch = src => src.replace(/\}\)\(\);\s*$/,
    '  CTB.views.paper.__setSheet = s => { sheet = s; };\n'
    + '  CTB.views.paper.__getSheet = () => sheet;\n'
    + '  CTB.views.paper.__commit = commitPaper;\n'
    + '  CTB.views.paper.__grade = gradeDialog;\n'
    + '  CTB.views.paper.__renderSheets = renderSheets;\n'
    + '  CTB.views.paper.__loadLedgerCache = loadLedgerCache;\n'
    + '  CTB.views.paper.__paintRepeat = paintRepeat;\n'
    + '  CTB.views.paper.__ledgerError = () => _ledgerError;\n'
    + '})();\n');
  const paperSrc = ov['views/paper.js'] || read('views/paper.js');
  const patched = patch(paperSrc);
  CTB.views = CTB.views || {};
  load('views/paper.js', srcOr(ov['views/paper.js+patched'], patched));

  const { util: U, host: H, model: M, shell: S, views: V } = CTB;
  const calls = [];
  const confirmations = [];
  const repeatBox = { innerHTML: '' };
  H.readFile = async () => ({ text: JSON.stringify({ batches: [] }) });
  H.mark = async (op, a) => {
    calls.push({ op, ids: a.ids });
    /* 第一次调用：工具门禁拒绝 E0001；第二次（剔除后）：成功 */
    if (a.ids.includes('E0001')) return { code: 1, err: 'Error: 作答契约门禁 E0001：题干有 1 个空但没有逐空答案' };
    return { code: 0, out: '✔ 已组卷 P20261031-01' };
  };
  S.confirm = async x => { confirmations.push(x); return true; };
  const messages = [];
  S.toast = text => messages.push(text);
  S.render = () => { };
  U.$id = id => ctx.document.getElementById(id) || (id === 'ppRepeat' ? repeatBox : null);
  /* 篮子用内存实现（不碰浏览器 localStorage 的真实键名，避免污染） */
  let basket = [];
  M.basket = () => basket.slice();
  M.basketSet = list => { basket = list.slice(); };
  M.canGroup = () => true;
  M.state = { papers: [] };
  return { CTB, U, H, M, S, V, calls, confirmations, messages, repeatBox, el, setBasket: l => { basket = l.slice(); }, basket: () => basket.slice() };
}
const srcOr = (a, b) => a || b;

function refs(ids) {
  return ids.map(id => ({ kid: '测试生', subject: '数学', card: { id, question: id + ' 的题干', kpoints: [] } }));
}

(async () => {
  const ALL = ['E0001', 'E0002'];

  console.log('\n== 交错选题与跨批次回执：题序/重试/唯一性 ==');
  {
    const env = makeEnv();
    const cards = refs(['M0001', 'P0001', 'M0002']);
    cards[1].subject = '物理'; cards[2].subject = '数学';
    env.M.state = { data: [{ name: '测试生', subjects: [] }], papers: [] };
    env.M.cards = cards;
    env.setBasket(cards.map(x => x.kid + '|' + x.card.id));
    env.V.paper.__render = env.V.paper.render;
    env.V.paper.render(env.el);
    env.U.$id('ppInter').checked = false;
    env.U.$id('ppPrev').click();
    const ordered = env.V.paper.__getSheet().refs.map(x => x.card.id).join(',');
    A('交错篮子关闭打乱时按批次稳定分段（数学、数学、物理）', ordered === 'M0001,M0002,P0001', ordered);

    env.H.mark = async (op, a) => {
      env.calls.push({ op, subject: a.subject, ids: a.ids, printGroup: a.printGroup });
      if (env.calls.length === 2) return { code: 1, err: '合成临时失败' };
      const pid = env.calls.length === 1 ? 'P20261215-100' : 'P20261215-101';
      return { code: 0, out: '已入账 ' + pid + '（测试生 · ' + a.subject + ' · 待批改）' };
    };
    await env.V.paper.__commit();
    const first = env.V.paper.__getSheet();
    const firstGroup = env.calls[0].printGroup;
    const basketAfterPartial = env.basket();
    await env.V.paper.__commit();
    const second = env.V.paper.__getSheet();
    A('部分失败后重试沿用同一 printGroup，首批回执不被覆盖', firstGroup && env.calls[1].printGroup === firstGroup && env.calls[2].printGroup === firstGroup && second.committed['测试生|数学'] === 'P20261215-100' && second.committed['测试生|物理'] === 'P20261215-101', env.calls.map(x => x.printGroup));
    A('首批入账、第二批失败后：只摘首批题，失败批次仍留在篮子',
      JSON.stringify(basketAfterPartial) === JSON.stringify(['测试生|P0001']), JSON.stringify(basketAfterPartial));
    A('第二批重试成功后两批题都已入账，篮子为空', env.basket().length === 0, JSON.stringify(env.basket()));
  }

  {
    const env = makeEnv();
    const cards = refs(['M0001', 'P0001']); cards[1].subject = '物理';
    env.M.state = { data: [{ name: '测试生', subjects: [] }], papers: [] };
    env.M.cards = cards; env.setBasket(cards.map(x => x.kid + '|' + x.card.id));
    env.V.paper.__setSheet({ title: '重复回执', ans: true, form: {}, refs: cards });
    env.H.mark = async (op, a) => ({ code: 0, out: '历史行\n已入账 P20261215-100（测试生 · ' + a.subject + ' · 待批改）' });
    await env.V.paper.__commit();
    const committed = env.V.paper.__getSheet().committed || {};
    A('第二批收到已存在的批次号时拒绝覆盖第一批回执', committed['测试生|数学'] === 'P20261215-100' && !committed['测试生|物理'], JSON.stringify(committed));
    A('重复回执失败不清除未确认题，也不伪造成功提示', JSON.stringify(env.basket()) === JSON.stringify(['测试生|P0001']) && env.messages.some(x => /批次号重复/.test(String(x))), JSON.stringify(env.basket()));
  }

  /* 基线：一题都不拦时，两题都入账、篮子清空 */
  {
    const env = makeEnv();
    env.setBasket(['测试生|E0001', '测试生|E0002']);
    env.H.mark = async (op, a) => { env.calls.push({ op, ids: a.ids }); return { code: 0, out: '✔ P20261031-09' }; };
    env.V.paper.__setSheet({ title: '测试卷', ans: true, form: {}, refs: refs(ALL) });
    await env.V.paper.__commit();
    A('正向基线 · 两题都入账时篮子被清空', env.basket().length === 0, '剩余 ' + JSON.stringify(env.basket()));
    A('正向基线 · 卷面仍含两题', /E0001/.test(env.V.paper.__renderSheets()) && /E0002/.test(env.V.paper.__renderSheets()), '');
  }

  /* 防重复提醒必须区分「空台账」与「台账读坏/读不到」：工具侧硬门禁仍保护写入，
     但 UI 不得把失败伪装成没有历史、也不得静默继续。 */
  console.log('\n== 台账读取失败不可伪装成空历史 ==');
  {
    const env = makeEnv();
    env.H.readFile = async () => { throw new Error('权限不足 <测试>'); };
    const batches = await env.V.paper.__loadLedgerCache();
    env.V.paper.__paintRepeat();
    A('读失败时缓存不是空数组（不能冒充无历史）', batches === null, String(batches));
    A('读失败原因进入明确错误状态', /台账读取失败/.test(env.V.paper.__ledgerError()), env.V.paper.__ledgerError());
    A('配卷页显示防重复提示不可用且安全转义错误文本', /防重复组卷提示不可用/.test(env.repeatBox.innerHTML) && !env.repeatBox.innerHTML.includes('<测试>'), env.repeatBox.innerHTML);

    env.S.confirm = async x => { env.confirmations.push(x); return false; };
    env.V.paper.__setSheet({ title: '失败提示测试卷', ans: true, form: {}, refs: refs(['E0001']) });
    await env.V.paper.__commit();
    A('保存前明确询问是否继续，并说明工具侧硬门禁仍在', env.confirmations.some(x => /防重复组卷提醒不可用/.test(x.title) && /工具侧防重复硬门禁/.test(x.bodyText || '')));
    A('用户取消后没有调用写入工具', env.calls.length === 0, 'mark调用=' + env.calls.length);
  }

  {
    const env = makeEnv();
    env.H.readFile = async () => ({ text: '{"batches":{}}' });
    const batches = await env.V.paper.__loadLedgerCache();
    env.V.paper.__paintRepeat();
    A('结构损坏时拒绝接受非数组 batches', batches === null && /缺少 batches 数组/.test(env.V.paper.__ledgerError()));
    A('结构损坏时显示不可用状态而非「无重复题」', /防重复组卷提示不可用/.test(env.repeatBox.innerHTML));
  }

  console.log('\n== UI 台账字段契约与工具侧一致：坏历史必须显式不可用 ==');
  {
    const base = { paperId: 'P20261210-01', student: '测试生', date: '2026-12-10', items: ['M0001'], status: '待批改' };
    const corruptions = [
      ['缺少 paperId', b => { delete b.paperId; }],
      ['paperId 有首尾空白', b => { b.paperId = ' ' + b.paperId + ' '; }],
      ['缺少 student', b => { delete b.student; }],
      ['student 有首尾空白', b => { b.student = ' 测试生 '; }],
      ['缺少 date', b => { delete b.date; }],
      ['date 有首尾空白', b => { b.date = ' 2026-12-10 '; }],
      ['不存在的日期', b => { b.date = '2026-02-30'; }],
      ['items 为空', b => { b.items = []; }],
      ['items 含 null', b => { b.items = [null]; }],
      ['题号有首尾空白', b => { b.items = [' M0001 ']; }],
    ];
    for (const [label, corrupt] of corruptions) {
      const batch = JSON.parse(JSON.stringify(base));
      corrupt(batch);
      const env = makeEnv();
      env.H.readFile = async () => ({ text: JSON.stringify({ batches: [batch] }) });
      const batches = await env.V.paper.__loadLedgerCache();
      env.V.paper.__paintRepeat();
      A('★ ' + label + ' 被 UI 判为台账不可用（非空历史不能当空历史）',
        batches === null && !!env.V.paper.__ledgerError());
      A(label + ' 在配卷页显示不可用提示而非无重复题', /防重复组卷提示不可用/.test(env.repeatBox.innerHTML));
    }
  }

  {
    const env = makeEnv();
    env.H.readFile = async () => ({ text: JSON.stringify({ batches: [] }) });
    const batches = await env.V.paper.__loadLedgerCache();
    env.V.paper.__paintRepeat();
    A('真实空台账仍是正常空数组', Array.isArray(batches) && batches.length === 0 && !env.V.paper.__ledgerError());
    A('真实空台账不显示读取故障提示', !/防重复组卷提示不可用/.test(env.repeatBox.innerHTML));
  }

  /* 主判据：E0001 被拦 ⇒ 剔除并继续 */
  console.log('\n== 主判据：门禁拦下 E0001，用户选「剔除并继续」==');
  const env = makeEnv();
  env.setBasket(['测试生|E0001', '测试生|E0002']);
  env.V.paper.__setSheet({ title: '测试卷', ans: true, form: {}, refs: refs(ALL) });
  await env.V.paper.__commit();
  const sheetAfter = env.V.paper.__getSheet();
  const refIds = sheetAfter.refs.map(x => x.card.id);
  const rendered = env.V.paper.__renderSheets();
  console.log('  工具调用：' + JSON.stringify(env.calls));
  console.log('  剔除后 sheet.refs = ' + JSON.stringify(refIds));
  A('工具确实收到了两次调用（先全量、再剔除后重试）', env.calls.length === 2, JSON.stringify(env.calls.map(c => c.ids)));
  A('★ ③/① 被拒的 E0001 已从 sheet.refs 摘掉', !refIds.includes('E0001'), JSON.stringify(refIds));
  A('★ ② 打印/预览/答案册不再出现被拒卡号（纸面与台账同一份题序）',
    !/E0001/.test(rendered), (/E0001/.test(rendered) ? '渲染里仍有 E0001' : '干净'));
  A('★ ② 卷面仍保留入账成功的 E0002', /E0002/.test(rendered), '');
  A('★ ④ 篮子只摘真正入账的题：E0002 已摘、被拒的 E0001 仍在篮子里',
    JSON.stringify(env.basket()) === JSON.stringify(['测试生|E0001']), '篮子=' + JSON.stringify(env.basket()));

  /* 阴性自证：把"同步 sheet.refs"这段摘掉 ⇒ ①② 必须变红 */
  console.log('\n== 阴性自证：摘掉"同步 sheet.refs" ==');
  const src = read('views/paper.js');
  /* 掏法：把"按 kid|卡号 过滤 sheet.refs"这一句换回"什么都不做"（= 旧行为）。
     ⚠ 不要用整段多行正则匹配：实现里的注释/键口径改一次就匹配不上，
       于是"掏不动"被静默当成通过（第一版就这么失灵的）。这里用**单句**替换 + 失败即红。 */
  const needle = '          sheet.refs = sheet.refs.filter(x => !dropKeys.has(x.kid + \'|\' + x.card.id));';
  const broken = src.includes(needle) ? src.replace(needle, '          /* [阴性自证] 故意不同步 sheet.refs */') : src;
  A('阴性自证 · 判据能被"摘掉同步"打红（掏得动）', broken !== src,
    broken === src ? '替换点没匹配到 —— 用例与实现脱钩，必须修用例' : '已构造坏版本');
  if (broken !== src) {
    const bad = makeEnv({ 'views/paper.js': broken });
    bad.setBasket(['测试生|E0001', '测试生|E0002']);
    bad.V.paper.__setSheet({ title: '测试卷', ans: true, form: {}, refs: refs(ALL) });
    await bad.V.paper.__commit();
    const badRefIds = bad.V.paper.__getSheet().refs.map(x => x.card.id);
    const badRendered = bad.V.paper.__renderSheets();
    A('阴性自证 · 坏版本下 sheet.refs 仍含被拒题（= 主判据①会红）',
      badRefIds.includes('E0001'), JSON.stringify(badRefIds));
    A('阴性自证 · 坏版本下打印卷仍印着被拒题（= 主判据②会红）',
      /E0001/.test(badRendered), /E0001/.test(badRendered) ? '渲染里出现 E0001（复现成功）' : '没复现出来');
  }

  /* 新判据（external 复核抓出的第二版回归）：**跨学科**时"本轮早先成功的那一组"也要从篮子摘掉。
     场景：数学组先成功 → 物理组被门禁拦 → 用户剔除后重试只提交物理。
     按"剩余 groups"算清篮时 groups 里已无数学 ⇒ 数学那批题留在篮子里 ⇒ 下次又被抽出来再印一遍。 */
  console.log('\n== 跨学科：早成功的组也要从篮子摘掉 ==');
  {
    const env = makeEnv();
    env.setBasket(['测试生|E0001', '测试生|E0002', '测试生|P0001']);
    /* 数学组成功；物理组先被拦，重试成功 */
    let call = 0;
    env.H.mark = async (op, a) => {
      call++;
      env.calls.push({ op, ids: a.ids, subject: a.subject });
      if (a.subject === '数学') return { code: 0, out: '✔ P20261031-11' };
      if (call === 2) return { code: 1, err: 'Error: 作答契约门禁 E0002：答案不全' };
      return { code: 0, out: '✔ P20261031-12' };
    };
    env.V.paper.__setSheet({
      title: '跨学科卷', ans: true, form: {},
      refs: [
        { kid: '测试生', subject: '数学', card: { id: 'E0001', question: 'q', kpoints: [] } },
        { kid: '测试生', subject: '物理', card: { id: 'E0002', question: 'q', kpoints: [] } },
        { kid: '测试生', subject: '物理', card: { id: 'P0001', question: 'q', kpoints: [] } },
      ],
    });
    await env.V.paper.__commit();
    const left = env.basket();
    console.log('  篮子剩余 = ' + JSON.stringify(left) + '；工具调用 = ' + JSON.stringify(env.calls.map(c => c.subject + ':' + c.ids)));
    A('★ 数学组（早成功）的题已从篮子摘掉', !left.includes('测试生|E0001'), JSON.stringify(left));
    A('★ 物理组（重试成功）的题也已摘掉', !left.includes('测试生|P0001'), JSON.stringify(left));
    A('★ 被门禁拒掉的那题仍留在篮子（它没入账）', left.includes('测试生|E0002'), JSON.stringify(left));
    A('★ 剔除重试没有对已成功组重复组卷（序列里数学只出现一次）',
      env.calls.filter(c => c.subject === '数学').length === 1,
      JSON.stringify(env.calls.map(c => c.subject)));
  }

  /* 防重复门禁把题号放在第二行；错误摘要不能只留首行，否则 ids 为空 ⇒
     用户看得见拦截却永远点不到「仍要新建练习」，纸卷重印只能误绕或放弃。 */
  console.log('\n== 防重复门禁：题号在次行时提示与确认仍可用 ==');
  {
    const env = makeEnv();
    env.setBasket(['测试生|E0001', '测试生|E0002']);
    env.H.mark = async (op, a) => {
      env.calls.push({ op, ids: a.ids, force: a.force });
      if (!a.force) {
        return { code: 2, err: '✖ 防重复组卷拦截：1/2 题在最近 7 天内已经印过卷（自 2026-12-09 起）\n' +
          '   E0001[P20261215-01 2026-12-15 待批改]\n' +
          '   为什么拦：同一套题短期内重印 = 孩子照答案默写，第 2 次的「对」不反映掌握。\n' +
          '   怎么办：到期后再练、换题，或到台账重印原卷。\n' +
          '   确需重印加 --force。' };
      }
      return { code: 0, out: '已入账 P20261216-01（测试生 · 数学 · 2 题 · 待批改）' };
    };
    env.V.paper.__setSheet({ title: '重复印卷确认', ans: true, form: {}, refs: refs(ALL) });
    await env.V.paper.__commit();
    const confirm = env.confirmations.find(x => /近期已有练习记录/.test(x.title || ''));
    A('防重复题号只在次行：仍能弹出带题号的确认框',
      !!confirm && /E0001/.test(confirm.body || '') && !/E0002/.test(confirm.body || ''),
      JSON.stringify(env.confirmations.map(x => x.title)));
    A('确认后带 --force 重试，且没有误剔除未拦截的题',
      env.calls.length === 2 && env.calls[0].force === undefined && env.calls[1].force === '1' &&
      env.V.paper.__getSheet().refs.length === 2,
      JSON.stringify(env.calls));
  }

  /* 阴性自证：掏掉“每一批成功后立即清篮”——后续批次失败返回时，
     已经入账的早期批次必须仍会从篮子消失。仅变异收尾 committedKeys 不够，
     因为当前逐批清篮已经覆盖了这个行为，旧的变异与判据不再形成因果对照。 */
  console.log('\n== 阴性自证：掏掉逐批即时清篮 ==');
  {
    const srcPaper = read('views/paper.js');
    const needle = [
      '          const committedLeft = M.basket(basketScope).filter(k => !committedKeys.has(k));',
      '          if (committedLeft.length !== M.basket(basketScope).length) M.basketSet(committedLeft, basketScope);',
    ].join('\n');
    const broken = srcPaper.replace(needle, '           /* [阴性自证] 逐批成功后故意不清篮 */');
    A('阴性自证 · 即时清篮变异锚点唯一命中', broken !== srcPaper && srcPaper.split(needle).length - 1 === 1,
      broken === srcPaper ? '替换点没匹配到 —— 用例与实现脱钩，必须修用例' : '已构造坏版本');
    if (broken !== srcPaper) {
      const env = makeEnv({ 'views/paper.js': broken });
      const cards = refs(['M0001', 'P0001', 'M0002']);
      cards[1].subject = '物理'; cards[2].subject = '数学';
      env.M.state = { data: [{ name: '测试生', subjects: [] }], papers: [] };
      env.M.cards = cards;
      env.setBasket(cards.map(x => x.kid + '|' + x.card.id));
      let call = 0;
      env.H.mark = async (op, a) => {
        call++;
        if (a.subject === '数学') return { code: 0, out: '已入账 P20261031-11' };
        return { code: 1, err: '合成临时失败' };
      };
      env.V.paper.__setSheet({
        title: '跨学科卷', ans: true, form: {},
        refs: [
          { kid: '测试生', subject: '数学', card: { id: 'M0001', question: 'q', kpoints: [] } },
          { kid: '测试生', subject: '物理', card: { id: 'P0001', question: 'q', kpoints: [] } },
          { kid: '测试生', subject: '数学', card: { id: 'M0002', question: 'q', kpoints: [] } },
        ],
      });
      await env.V.paper.__commit();
      A('阴性自证 · 先成功的数学批后续遇到失败时仍留在篮子（主判据会红）',
        call === 2 && env.basket().includes('测试生|M0001') && env.basket().includes('测试生|M0002'),
        'calls=' + call + ' 篮子=' + JSON.stringify(env.basket()));
    }
  }

  console.log('\n──────────────────────────────');
  console.log(worst === 0 ? 'RESULT=PASS 断言=' + passed : 'RESULT=FAIL 断言=' + passed + ' 失败=' + worst);
  process.exit(worst === 0 ? 0 : 1);
})().catch(e => { console.error('✖ 用例自身异常：' + (e && e.stack || e)); process.exit(1); });
