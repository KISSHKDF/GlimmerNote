/* v2 · 门禁注入必须被真正消费。
 * 从零构造临时合成库和 PNG → 真盲解录入工具 → 真状态生成器 → 真前端模型。
 * 不读取/复制外部库或其中的旧 _状态.json；所有写盘都在 os.tmpdir，finally 清理。
 * 显式 admit 与盲解新鲜度必须同时有效；旧状态包缺派生准入/新鲜度时 fail-closed。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const vm = require('vm');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { paperPage } = require('../scripts/png-cjs.cjs');
const ROOT = path.resolve(__dirname, '..');
const APP = path.join(ROOT, 'src', 'app', 'js');
const readApp = f => fs.readFileSync(path.join(APP, f), 'utf8');
const model = readApp('model.js');
const clone = x => JSON.parse(JSON.stringify(x));
let fails = 0, total = 0;
const A = (n, ok, d) => { total++; console.log(`${ok ? '[OK]  ' : '[FAIL]'} ${n}${d !== undefined ? '  → ' + d : ''}`); if (!ok) fails++; };

function loadModel(source = model) {
  const ctx = { console };
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const f of ['util.js', 'host.js', 'model.js']) {
    vm.runInContext(f === 'model.js' ? source : readApp(f), ctx, { filename: f, timeout: 2000 });
  }
  return ctx.CTB.model;
}

const prefix = path.join(os.tmpdir(), 'gn-admit-consumption-');
const LIB = fs.mkdtempSync(prefix);
const savedEnv = { CTB_TEST_LIB: process.env.CTB_TEST_LIB, CTB_DATA: process.env.CTB_DATA };
try {
  /* 在加载环境底座之前钉死本次新建的空库，避免其默认探测真库。 */
  process.env.CTB_TEST_LIB = LIB;
  process.env.CTB_DATA = LIB;
  const E = require('./_测试环境.cjs');
  E.assertWritableLib('准入消费合成矩阵');
  const write = (rel, data) => {
    const abs = path.join(LIB, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, data);
  };
  const json = (rel, data) => write(rel, JSON.stringify(data, null, 2) + '\n');
  const run = (tool, args) => execFileSync(process.execPath, [E.tool(tool), ...args], {
    cwd: ROOT, encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: Object.assign({}, process.env, { CTB_TEST_LIB: LIB, CTB_DATA: LIB }),
  });
  const generate = () => JSON.parse(run('生成状态.mjs', ['--out', '-', '--quiet']));
  const key = (student, id) => student + '|' + id;
  const rows = [
    { id: 'C9001', name: '独立来源允许', admit: true, group: true, fresh: '有效' },
    { id: 'C9002', name: '仅红笔拒绝', source: '仅红笔', admit: false, group: false, fresh: '有效', why: /缺第二来源/ },
    { id: 'C9003', name: '缺第二来源拒绝', admit: false, group: false, fresh: '有效', why: /缺第二来源/ },
    { id: 'C9004', name: '单路待补拒绝', admit: false, group: false, fresh: '待双路', why: /盲解未过/ },
    { id: 'C9005', name: '两路不一致拒绝', admit: false, group: false, fresh: '不一致', why: /盲解未过/ },
    { id: 'C9006', name: '修正后允许', admit: true, group: true, fresh: '有效' },
    { id: 'C9007', name: '失效指纹使准入缓存失效', admit: false, group: false, fresh: '待重盲解', why: /盲解指纹未通过/ },
    { id: 'C9008', name: '异议未裁决拒绝', admit: false, group: false, fresh: '有效', why: /教师异议待裁决/ },
    { id: 'C9009', name: '已归档退出池', admit: true, group: false, fresh: '有效' },
    { id: 'C9010', name: '已掌握退出池', admit: true, group: false, fresh: '有效' },
  ].map(r => Object.assign({ student: '合成甲' }, r));
  rows.push({ student: '合成乙', id: 'C9001', name: '同编号不同学生拒绝', source: '仅红笔', admit: false, group: false, fresh: '有效', why: /缺第二来源/ });
  const indexes = new Map();
  const cardDir = r => r.student + '/数学/' + r.id;
  const indexRel = student => student + '/数学/_索引.json';
  for (const r of rows) {
    if (!indexes.has(r.student)) indexes.set(r.student, { student: r.student, grade: '九年级', subject: '数学', items: [] });
    const c = { id: r.id, dir: r.id, question: '计算 1 + 1。', answer: '2', status: '在册',
      blindStatus: '未盲解', answerSource: r.source || '独立判卷', reviews: [], passStreak: 0 };
    if (r.id === 'C9008') c.teacherConflict = { teacher: '3', adopted: '2', note: '合成异议' };
    if (r.id === 'C9009') c.status = '已归档';
    if (r.id === 'C9010') c.passStreak = 2;
    indexes.get(r.student).items.push(c);
    write(cardDir(r) + '/题干.html', '<div class="stem"><p>计算 1 + 1。</p></div>\n');
  }
  for (const [student, idx] of indexes) json(indexRel(student), idx);
  json('_待确认.json', { items: [] });
  json('_组卷台账.json', { batches: [] });
  json('_配图台账.json', { cards: Object.fromEntries(rows.map(r => [key(r.student, r.id), { need: false, kind: 'none' }])) });

  /* PNG 字节完全由编码器生成。旧路径只在反查表登记，不创建，也不从任何库取样。 */
  const image = paperPage(320, 480);
  const sha = crypto.createHash('sha256').update(image).digest('hex');
  const stored = '_原图/' + sha.slice(0, 2) + '/' + sha + '.png';
  const direct = '合成甲/原卷/整页 direct.png';
  const directImport = '_收件箱/原件 direct.png';
  const old = '_收件箱/旧的整页.png', oldImport = '_收件箱/旧的原件.png';
  for (const rel of [stored, direct, directImport]) write(rel, image);
  json('_原图台账.json', { objects: { [sha]: { sources: [old, oldImport] } } });
  const led = Object.fromEntries(rows.map(r => [key(r.student, r.id), { page: null, box: null, import: null, by: '合成消费测试' }]));
  Object.assign(led['合成甲|C9001'], { page: direct, box: [0.1, 0.2, 0.6, 0.3], import: directImport });
  Object.assign(led['合成甲|C9002'], { page: old, box: [0.2, 0.3, 0.5, 0.2], import: oldImport });
  led['合成甲|C9999'] = { page: '_收件箱/已撤卡.png', box: [0, 0, 1, 1], import: old };
  json('_原卷台账.json', { cards: led });

  /* 指纹与双路合成态只由真实录入工具产生，测试不复制其哈希或 composeStatus 实现。 */
  for (const student of indexes.keys()) {
    const own = rows.filter(r => r.student === student);
    for (const lane of ['1', '2']) {
      const results = own.filter(r => lane !== '2' || r.id !== 'C9004').map(r =>
        r.id + '=' + (lane === '2' && r.id === 'C9005' ? '不一致' : lane === '2' && r.id === 'C9006' ? '修正' : '一致')).join(',');
      run('_盲解复核.mjs', ['批量', '--student', student, '--lane', lane, '--results', results, '--solver', '合成独立路' + lane]);
    }
  }
  const idxPath = path.join(LIB, indexRel('合成甲'));
  const idx = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
  /* 录入工具会补缺失来源；在合成真源中单独制造缺字段，检验准入拒绝。 */
  delete idx.items.find(c => c.id === 'C9003').answerSource;
  json(indexRel('合成甲'), idx);
  write('合成甲/数学/C9007/题干.html', '<div class="stem"><p>计算 1 + 2。</p></div>\n');

  const st = generate();
  const M = loadModel();
  M.applyState(st);
  const find = (m, k) => m.cards.find(x => x.key === k);
  A('状态包来自本次真实生成器，且没有丢卡或收进撤卡留档', st._genBy === '生成状态.mjs' && M.cards.length === rows.length && !find(M, '合成甲|C9999'), M.cards.length + ' 张');
  const expectedKeys = rows.map(r => key(r.student, r.id)).sort();
  for (const sec of ['admit', 'blindFresh', 'figState']) {
    const v = st[sec];
    A('状态包有 ' + sec + ' 分区（扁平字典）', !!v && typeof v === 'object' && !Array.isArray(v));
    A(sec + ' 键集合恰为现存「学生|编号」，不含信封/元数据', JSON.stringify(Object.keys(v || {}).sort()) === JSON.stringify(expectedKeys));
  }
  A('状态包 dataHealth 各通道健康', !!st.dataHealth && Object.values(st.dataHealth).every(v => v === 'ok'), JSON.stringify(st.dataHealth));

  /* 原卷四字段逐卡核对；兜底来源由合成输入明确指定，不从现成状态包倒推期待值。 */
  const expectedOrig = new Map([
    ['合成甲|C9001', { page: direct, imp: directImport, via: 'direct' }],
    ['合成甲|C9002', { page: stored, imp: stored, via: 'store' }],
  ]);
  for (const [field, count] of [['origPage', expectedOrig.size], ['origBox', expectedOrig.size], ['origImport', expectedOrig.size]]) {
    const got = M.cards.filter(x => x.card[field]).length;
    A(field + ' 总数与合成台账现存可解析记录一致', got === count, got + '/' + count);
  }
  for (const [k, want] of expectedOrig) {
    const x = find(M, k), c = x.card;
    A(k + ' 原卷路径/解析方式/红框/定位人逐字段一致',
      decodeURIComponent(c.origPage) === want.page && c.origResolve === want.via &&
      decodeURIComponent(c.origImport) === want.imp && c.origImportResolve === want.via &&
      JSON.stringify(c.origBox) === JSON.stringify(led[k].box) && c.origBy === led[k].by);
    A(k + ' 真实 model.origOf 消费已编码路径与红框，且 PNG 真在盘上',
      M.origOf(x).orig === want.page && M.origOf(c).orig === want.page &&
      JSON.stringify(M.origOf(x).origBox) === JSON.stringify(led[k].box) &&
      fs.readFileSync(path.join(LIB, want.page)).equals(image));
  }

  /* 同一独立契约检查同时用于正例与阴性；不再另抄一份 probe 自证。 */
  const validOrig = c => !c.origPage || (['store', 'direct'].includes(c.origResolve) &&
    fs.existsSync(path.join(LIB, decodeURIComponent(c.origPage))));
  A('逐卡原卷路径必须有有效解析记录并真实可达', M.cards.every(x => validOrig(x.card)));
  for (const [name, c, ok] of [
    ['缺解析记录', { origPage: stored }, false],
    ['lost 却仍带路径', { origPage: stored, origResolve: 'lost' }, false],
    ['有效解析但路径不存在', { origPage: '_原图/不存在.png', origResolve: 'store' }, false],
    ['未知解析值', { origPage: stored, origResolve: 'unknown' }, false],
    ['合成保全 PNG + store', { origPage: stored, origResolve: 'store' }, true],
    ['合成保全 PNG + direct', { origPage: stored, origResolve: 'direct' }, true],
  ]) A('原卷正反对照 · ' + name, validOrig(c) === ok);

  for (const r of rows) {
    const k = key(r.student, r.id), x = find(M, k), a = M.admitOf(x);
    A('真实生成器→admitOf · ' + r.name, !!a && a.ok === r.admit && (!r.why || r.why.test(a.why)), JSON.stringify(a));
    A('真实 canGroup（裸卡/包装对象）· ' + r.name, M.canGroup(x) === r.group && M.canGroup(x.card) === r.group);
    A('真实 blindFreshOf · ' + r.name, M.blindFreshOf(x) === r.fresh && M.blindFreshOf(x.card) === r.fresh, M.blindFreshOf(x));
  }
  A('答案来源门禁真收紧：盲解有效仍被显式 admit 拒绝', M.blindOk(find(M, '合成甲|C9002')) === true && M.canGroup(find(M, '合成甲|C9002')) === false);
  A('失效指纹不被显式 admit=true 覆盖', M.blindOk(find(M, '合成甲|C9007')) === false && M.admitOf(find(M, '合成甲|C9007')).ok === false);

  /* 显式准入与旧包回退的边界矩阵：只改输入，始终调用真 model.js。 */
  const base = '合成甲|C9001';
  for (const p of [
    { name: '显式允许仍需盲解和新鲜指纹', admit: { ok: true }, status: '已通过', fresh: '待重盲解', want: false, explicit: true },
    { name: '显式拒绝不能被有效盲解覆盖', admit: { ok: false, why: '合成拒绝原因' }, status: '已通过', fresh: '有效', want: false, explicit: true },
    { name: '旧包缺 admit 分区，要求重新生成状态包', omit: true, status: '已通过', fresh: '有效', want: false },
    { name: '旧包缺本卡准入记录，要求重新生成状态包', status: '已修正', fresh: '有效', want: false },
    { name: '旧包未登记新鲜度拒绝', status: '已通过', want: false },
    { name: '显式允许但新鲜度缺失拒绝', admit: { ok: true }, status: '已通过', want: false, explicit: true },
    { name: '旧包指纹失效拒绝', status: '已通过', fresh: '待重盲解', want: false },
    { name: '旧包待双路拒绝', status: '待双路', fresh: '有效', want: false },
    { name: '旧包未知状态拒绝', status: '已通过但存疑', fresh: '有效', want: false },
    { name: '非布尔 admit 不算显式允许', admit: { ok: 'true' }, status: '未盲解', want: false },
  ]) {
    const s = clone(st);
    const c = s.data.find(k => k.name === '合成甲').subjects[0].items.find(c => c.id === 'C9001');
    c.blindStatus = p.status;
    if (p.omit) delete s.admit;
    else if (p.admit) s.admit[base] = p.admit;
    else delete s.admit[base];
    if (p.fresh === undefined) delete s.blindFresh[base]; else s.blindFresh[base] = p.fresh;
    M.applyState(s);
    const x = find(M, base);
    A('消费边界 · ' + p.name, M.canGroup(x) === p.want && M.canGroup(x.card) === p.want &&
      (p.explicit ? M.admitOf(x).ok === p.admit.ok : M.admitOf(x) === null));
    if (p.admit && p.admit.why) A('显式拒绝原因也被真实模型消费', M.admitWhy(x) === p.admit.why);
  }

  /* 健康判定也直接消费真实模型，不复制 healthOf 实现。 */
  M.applyState(clone(st));
  A('完整状态包经 applyState 判健康', M.healthOk() === true && M.healthOf(st).ok === true);
  for (const sec of ['admit', 'blindFresh', 'figState']) {
    const s = clone(st); delete s[sec]; M.applyState(s);
    A('阴性 · 缺 ' + sec + ' 分区必须降级并点名', M.healthOk() === false && M.healthBad().some(x => x.key === sec) && M.healthText().includes('缺该分区'));
  }
  const broken = clone(st);
  broken.dataHealth.admit = '准入输出缺 .admit';
  M.applyState(broken);
  A('阴性 · 通道报错必须降级且原因可见', M.healthOk() === false && M.healthText().includes('准入输出缺 .admit'));
  A('shell.js 保留降级红条渲染点', /function renderHealth\s*\(/.test(readApp('shell.js')));

  /* 真生产源码只在内存里变异：原矩阵必须能检出放过拒绝、误杀允许、缺分区静默三种退化。 */
  for (const [name, before, after, rejects] of [
    ['显式准入全部放行', 'return !!a && a.ok && M.blindOk(c);', 'return true;', m => rows.some(r => m.canGroup(find(m, key(r.student, r.id))) !== r.group)],
    ['显式准入全部拒绝', 'return !!a && a.ok && M.blindOk(c);', 'return false;', m => rows.some(r => m.canGroup(find(m, key(r.student, r.id))) !== r.group)],
    ['缺分区不再报告健康异常', "M.MISS_PARTITIONS = ['blindFresh', 'figState', 'admit'];", 'M.MISS_PARTITIONS = [];', m => {
      const s = clone(st); delete s.admit; m.applyState(s); return m.healthOk() === true;
    }],
  ]) {
    if (model.split(before).length !== 2) throw new Error('变异锚点不唯一：' + name);
    const mutant = loadModel(model.replace(before, after));
    mutant.applyState(clone(st));
    A('阴性自证 · 检出真实模型变异：' + name, rejects(mutant));
  }

  /* 真实寻址阴性：切断合成保全反查线索，再跑生成器，不能沿用上一次的成功结果。 */
  json('_原图台账.json', { objects: {} });
  const lost = generate();
  M.applyState(lost);
  const lostCard = find(M, '合成甲|C9002');
  A('阴性 · 真生成器在保全线索缺失时产 lost 与 null，不能留下死路径', lostCard.card.origResolve === 'lost' && lostCard.card.origPage === null &&
    lostCard.card.origImportResolve === 'lost' && lostCard.card.origImport === null && M.origOf(lostCard).orig === null);
  A('切断保全线索不会误伤 direct 原图', find(M, '合成甲|C9001').card.origResolve === 'direct' && M.origOf(find(M, '合成甲|C9001')).orig === direct);
} catch (e) {
  A('合成库真实消费链可执行', false, String(e.stack || e) + (e.stderr ? '\n' + String(e.stderr) : ''));
} finally {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  /* 只删除本次 mkdtemp 的绝对路径，不触碰调用者传入的 fixture 或用户库。 */
  if (path.dirname(path.resolve(LIB)) !== path.resolve(os.tmpdir()) || !path.resolve(LIB).startsWith(prefix)) throw new Error('拒绝清理非本次临时库：' + LIB);
  fs.rmSync(LIB, { recursive: true, force: true });
  A('finally 已清理本次合成库与资产', !fs.existsSync(LIB));
}

console.log(`\nRESULT=${fails ? 'FAIL(' + fails + ')' : 'PASS'}  断言=${total}  失败=${fails}`);
process.exit(fails ? 1 : 0);
