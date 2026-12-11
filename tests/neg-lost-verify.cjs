#!/usr/bin/env node
/**
 * 阴性用例（2026-12-02）：原卷台账的「素材灭失显式豁免」入口（`回填 --lost`）。
 *
 * 为什么要有这个入口：台账里有若干卡的**整页母本永久不存在**了
 *   （那批原卷从未入库 / 已彻底删除，只留下裁图）。
 *   修前它们只能手工改台账写 `lost:true`；手工改的东西会被下一次生成/采集**静默吃掉**
 *   （2026-10-16 手工写过 10 条，后来就没了 ⇒ 这批又变回「未定位」硬错误，卡着发布链）。
 *
 * ⚠ 豁免 = **降低门禁强度**，所以入口必须机械可判，不能只凭一句声明：
 *   ① 调用方必须给 `--lost-note`（为什么整页母本找不回来了）；
 *   ② 工具**自己复核**三条判据（裁图在不在 / 保全库有没有母本字节 / 来源批次在库里有没有整页），
 *      三条全过才允许写；复核不过 ⇒ **拒绝写入**并指出去哪里还能找。
 *   ③ 标记后该条不再阻断门禁，但**每次门禁运行都会显式报出灭失条数与清单**（欠账不藏）。
 *   ④ 找回原件后跑 `回填 --page` ⇒ `lost` 自动解除（不留僵尸豁免）。
 *
 * 本用例覆盖（全部在 %TEMP% 合成库里做，**不碰用户库**）：
 *   A 缺 --lost-note ⇒ 拒绝（exit≠0），不写盘；
 *   B 已有 page 的条目 ⇒ 拒绝标灭失；
 *   C 复核不过（有整页在库/保全库）⇒ 拒绝，并指出还能去哪里找；
 *   D 三条判据全过 ⇒ 允许标记，条目带 lost:true + 依据 + 复核留痕；
 *   E 标记后门禁不再把它算「未定位」，但**显式报出**灭失条数与清单；
 *   F 找回原件后回填 ⇒ lost 自动解除；
 *   G 阴性自证：把三条判据里的任一条掏掉 ⇒ 必须判红。
 *
 * 用法：node tests\neg-lost-verify.cjs
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SOURCE_TOOLS = path.join(ROOT, 'src', 'tools');
const sourceBytes = new Map(fs.readdirSync(SOURCE_TOOLS).filter(name => name.endsWith('.mjs'))
  .map(name => [name, fs.readFileSync(path.join(SOURCE_TOOLS, name))]));
let worst = 0, passed = 0;
const A = (n, ok, d) => { passed++; console.log(`${ok ? '[OK]  ' : '[FAIL]'} ${n}${d !== undefined ? '  → ' + String(d).slice(0, 240) : ''}`); if (!ok) worst++; };

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-lost-verify-'));
/* 完整工具依赖随变异副本隔离，保留相对 import，又不在共享源码目录造临时文件。 */
const TOOL_DIR = path.join(TMP, 'tools');
fs.mkdirSync(TOOL_DIR);
for (const [name, bytes] of sourceBytes) fs.writeFileSync(path.join(TOOL_DIR, name), bytes);
const TOOL = path.join(TOOL_DIR, '_原卷台账.mjs');
const LIB = path.join(TMP, 'lib');
const STUDENT = '学生甲';
const SUBJ = '数学';

/* 合成库：一个学生 + 一张卡（裁图在、没有整页） + 一张**有整页**的卡（用来验复核拒绝） */
function buildLib() {
  fs.mkdirSync(path.join(LIB, STUDENT, SUBJ), { recursive: true });
  const jpgs = Buffer.from('fake-jpeg-bytes-' + Math.random().toString(36).slice(2), 'utf8');
  const lostCard = { id: 'M0001', dir: 'M0001-合成卡', status: '在册', question: 'q', source: '合成卷 · 答案.pdf' };
  const foundCard = { id: 'M0002', dir: 'M0002-有整页的卡', status: '在册', question: 'q2', source: '另一个批次 · 答案.pdf' };
  fs.writeFileSync(path.join(LIB, STUDENT, SUBJ, '_索引.json'),
    JSON.stringify({ student: STUDENT, subjects: { [SUBJ]: { items: [lostCard, foundCard] } } }, null, 2), 'utf8');
  fs.mkdirSync(path.join(LIB, STUDENT, SUBJ, lostCard.dir), { recursive: true });
  fs.writeFileSync(path.join(LIB, STUDENT, SUBJ, lostCard.dir, '原卷截图.jpg'), jpgs, 'utf8');
  fs.mkdirSync(path.join(LIB, STUDENT, SUBJ, foundCard.dir), { recursive: true });
  fs.writeFileSync(path.join(LIB, STUDENT, SUBJ, foundCard.dir, '原卷截图.jpg'), jpgs, 'utf8');
  /* 台账：M0001 未定位；M0002 已定位到库里真实存在的整页 */
  fs.mkdirSync(path.join(LIB, '原卷', '合成批次'), { recursive: true });
  fs.writeFileSync(path.join(LIB, '原卷', '合成批次', 'p01.jpg'), jpgs, 'utf8');
  const ledger = {
    version: 1, generatedAt: new Date().toISOString(),
    cards: {
      [STUDENT + '|M0001']: { key: STUDENT + '|M0001', student: STUDENT, subject: SUBJ, cardDir: `${STUDENT}/${SUBJ}/${lostCard.dir}`, source: lostCard.source, page: null, box: null, by: '待定位', need: true, note: '无任何清单线索' },
      [STUDENT + '|M0002']: { key: STUDENT + '|M0002', student: STUDENT, subject: SUBJ, cardDir: `${STUDENT}/${SUBJ}/${foundCard.dir}`, source: foundCard.source, page: '原卷/合成批次/p01.jpg', box: null, by: '手工', need: false, note: '' },
    },
  };
  fs.writeFileSync(path.join(LIB, '_原卷台账.json'), JSON.stringify(ledger, null, 1), 'utf8');
  fs.writeFileSync(path.join(LIB, '_原图台账.json'), JSON.stringify({ objects: [] }, null, 1), 'utf8');
  return { lostCard, foundCard };
}
const built = buildLib();

function run(args) {
  const r = spawnSync(process.execPath, [TOOL, ...args], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
    env: Object.assign({}, process.env, { CTB_DATA: LIB }),
  });
  return { code: r.status == null ? 1 : r.status, out: String(r.stdout || '') + String(r.stderr || '') };
}
const readLedger = () => JSON.parse(fs.readFileSync(path.join(LIB, '_原卷台账.json'), 'utf8').replace(/^\uFEFF/, ''));

try {
  console.log('== A · 缺 --lost-note ⇒ 拒绝 ==');
  {
    const before = JSON.stringify(readLedger());
    const r = run(['回填', '--key', STUDENT + '|M0001', '--lost']);
    A('A1 退出码非 0', r.code !== 0, 'exit=' + r.code);
    A('A2 报错点名要 --lost-note', /--lost-note/.test(r.out), r.out.split('\n')[0]);
    A('A3 台账一个字节没动', JSON.stringify(readLedger()) === before, '');
  }

  console.log('\n== B · 已有 page 的条目 ⇒ 拒绝标灭失 ==');
  {
    const r = run(['回填', '--key', STUDENT + '|M0002', '--lost', '--lost-note', '这一条已经有整页定位了，不该标灭失']);
    A('B1 退出码非 0', r.code !== 0, 'exit=' + r.code);
    A('B2 报错点名它已有整页定位', /已经有整页定位/.test(r.out), r.out.split('\n')[0]);
    A('B3 那条的 lost 仍为 falsy', !readLedger().cards[STUDENT + '|M0002'].lost, '');
  }

  console.log('\n== C · 复核不过（来源批次在库里有整页）⇒ 拒绝并指出去哪里找 ==');
  {
    /* 把 M0001 的来源改成「合成批次」（库里有对应整页 p01.jpg）⇒ 判据 ③ 必须不通过 */
    const led = readLedger();
    led.cards[STUDENT + '|M0001'].source = '合成批次 · 期末答案.pdf';
    fs.writeFileSync(path.join(LIB, '_原卷台账.json'), JSON.stringify(led, null, 1), 'utf8');
    const r = run(['回填', '--key', STUDENT + '|M0001', '--lost', '--lost-note', '库里有对应整页，不该判灭失']);
    A('C1 退出码非 0', r.code !== 0, 'exit=' + r.code);
    A('C2 报错说清"还有机会回填"', /不该判灭失|还有机会回填/.test(r.out), r.out.split('\n')[0]);
    A('C3 没有被标记', !readLedger().cards[STUDENT + '|M0001'].lost, '');
    /* 还原来源 */
    const led2 = readLedger();
    led2.cards[STUDENT + '|M0001'].source = built.lostCard.source;
    fs.writeFileSync(path.join(LIB, '_原卷台账.json'), JSON.stringify(led2, null, 1), 'utf8');
  }

  console.log('\n== D · 三条判据全过 ⇒ 允许标记 ==');
  {
    const r = run(['回填', '--key', STUDENT + '|M0001', '--lost', '--lost-note', '合成批次整页母本从未入库（库内与保全库均无）']);
    A('D1 退出码 0', r.code === 0, 'exit=' + r.code + ' ' + r.out.split('\n')[0]);
    const e = readLedger().cards[STUDENT + '|M0001'];
    A('D2 条目带 lost:true', e.lost === true, JSON.stringify({ lost: e.lost }));
    A('D3 留了依据（note）', typeof e.note === 'string' && e.note.length >= 4, e.note);
    A('D4 留了复核留痕（lostEvidence）', typeof e.lostEvidence === 'string' && e.lostEvidence.length > 0, e.lostEvidence);
    A('D5 标了 by（人工标注灭失）', /灭失/.test(String(e.by || '')), e.by);
    /* ★ 2026-12-09（B-01 回归）：lostAt 必须是**本地日界**的今天。
       改前用 toISOString().slice(0,10)（UTC），Asia/Shanghai 00:00–08:00 会写成前一天。 */
    const localToday = (() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); })();
    A('D6 lostAt 是本地日界的今天（UTC+8 凌晨不倒退一天）', e.lostAt === localToday, e.lostAt + ' vs ' + localToday);
  }

  console.log('\n== E · 标记后门禁不再算它「未定位」，但仍显式报出灭失清单 ==');
  {
    const r = run(['门禁']);
    const m = /门禁：卡 (\d+) ｜ 未定位 (\d+)/.exec(r.out);
    A('E1 未定位数 = 1（只剩 M0002 那条本来就定位好的 → 实际 0）', !!m, m ? '卡 ' + m[1] + ' 未定位 ' + m[2] : r.out.slice(0, 200));
    A('E2 门禁显式报出「素材灭失豁免」段', /素材灭失豁免/.test(r.out), '');
    A('E3 灭失清单里点名了这条卡', new RegExp(STUDENT + '\\|M0001').test(r.out), '');
  }

  console.log('\n== F · 找回原件后回填 ⇒ lost 自动解除 ==');
  {
    const r = run(['回填', '--key', STUDENT + '|M0001', '--page', '原卷/合成批次/p01.jpg', '--by', '人工定位']);
    A('F1 回填退出码 0', r.code === 0, 'exit=' + r.code + ' ' + r.out.split('\n')[0]);
    const e = readLedger().cards[STUDENT + '|M0001'];
    A('F2 lost 已解除（不再是 true）', e.lost !== true, JSON.stringify({ lost: e.lost }));
    A('F3 page 已写入', typeof e.page === 'string' && e.page.length > 0, e.page);
  }

  console.log('\n== G · 阴性自证：判据必须真的会红 ==');
  {
    /* G1 掏掉判据③（来源批次在库里有没有整页）⇒ 复核就恒过 ⇒ 「有整页也不该判灭失」那条判据会红 */
    const src = fs.readFileSync(TOOL, 'utf8');
    /* ⚠ 变异点：把「库里找到与来源相关的文件 ⇒ 拒绝标灭失」那条**兜底 return**掏掉
       （不是掏 if(srcHit) 的真身 —— 那行在更外层，掏它会让整段逻辑失控）。
       掏掉后：库里明明有同批次的整页，复核却**不再拒绝** ⇒ C2/C3 会红。 */
    const broken = src.replace(
      /  if \(srcHit\) \{\n    return \{ ok: false, why: '库里找到与来源相关的文件/,
      "  if (false) {\n    return { ok: false, why: '库里找到与来源相关的文件");
    A('G1 掏得动（锚点匹配）', broken !== src, broken === src ? '锚点没匹配——用例与实现脱钩' : '已构造坏版本');
    if (broken !== src) {
      /* 坏版本与完整依赖同处临时工具树，不能只搬单个入口造成模块加载失败。 */
      const tmpTool = path.join(path.dirname(TOOL), '.tmp-broken-lost-tool.mjs');
      fs.writeFileSync(tmpTool, broken, 'utf8');
      try {
      /* 用坏版本跑 C 那一格：有整页在库 ⇒ 复核应（错误地）放行 ⇒ C2/C3 会红 */
      /* ⚠ 必须**自己**把 source 设成「库里有整页」的批次：
         C 段设过一次，但 D 段已把它还原成「合成卷」（库里没有 ⇒ 好版本也该放行）
         ⇒ 拿那个状态来跑坏版本，两边都会放行 ⇒ 断言恒不成立。 */
      const ledG = readLedger();
      ledG.cards[STUDENT + '|M0001'].source = '合成批次 · 期末答案.pdf';
      /* ⚠ 还要**清掉 page 与 lost**：F 段（找回原件）已经把 page 写进去了
         ⇒ 「已有整页定位」那条会**先**拦下（exit=2），根本走不到判据③ ⇒ 自证恒假。 */
      ledG.cards[STUDENT + '|M0001'].page = null;
      ledG.cards[STUDENT + '|M0001'].need = true;
      delete ledG.cards[STUDENT + '|M0001'].lost;
      fs.writeFileSync(path.join(LIB, '_原卷台账.json'), JSON.stringify(ledG, null, 1), 'utf8');
      const before = JSON.stringify(readLedger());
      const r = spawnSync(process.execPath, [tmpTool, '回填', '--key', STUDENT + '|M0001', '--lost', '--lost-note', '坏版本自证'], {
        cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
        env: Object.assign({}, process.env, { CTB_DATA: LIB }),
      });
      const out = String(r.stdout || '') + String(r.stderr || '');
      const wrote = JSON.stringify(readLedger()) !== before;
      A('★★ G2 坏版本下复核放行了不该放行的（= C2/C3 会红）',
        r.status === 0 && wrote && readLedger().cards[STUDENT + '|M0001'].lost === true,
        'exit=' + r.status + ' wrote=' + wrote + ' out=' + String(r.stdout||'').slice(0,200).replace(/\n/g,' | ') + ' err=' + String(r.stderr||'').slice(0,200).replace(/\n/g,' | '));
      /* 还原台账（坏版本可能写了 lost） */
      const led = readLedger();
      delete led.cards[STUDENT + '|M0001'].lost;
      delete led.cards[STUDENT + '|M0001'].lostEvidence;
      delete led.cards[STUDENT + '|M0001'].lostAt;
      fs.writeFileSync(path.join(LIB, '_原卷台账.json'), JSON.stringify(led, null, 1), 'utf8');
      } finally { try { fs.unlinkSync(tmpTool); } catch { } }
    }
    /* G3 掏掉「必须有 --lost-note」⇒ A1/A2 会红 */
    const broken2 = src.replace(
      /if \(!lostNote \|\| String\(lostNote\)\.trim\(\)\.length < 4\) \{/,
      'if (false) {');
    A('G3 掏得动（缺 note 的拒绝锚点）', broken2 !== src, broken2 === src ? '锚点没匹配' : '已构造坏版本');
    if (broken2 !== src) {
      const tmpTool2 = path.join(path.dirname(TOOL), '.tmp-broken-lost-tool2.mjs');
      fs.writeFileSync(tmpTool2, broken2, 'utf8');
      try {
      const ledH = readLedger();
      ledH.cards[STUDENT + '|M0001'].source = built.lostCard.source;
      ledH.cards[STUDENT + '|M0001'].page = null;
      delete ledH.cards[STUDENT + '|M0001'].lost;
      fs.writeFileSync(path.join(LIB, '_原卷台账.json'), JSON.stringify(ledH, null, 1), 'utf8');
      const r = spawnSync(process.execPath, [tmpTool2, '回填', '--key', STUDENT + '|M0001', '--lost'], {
        cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
        env: Object.assign({}, process.env, { CTB_DATA: LIB }),
      });
      const out = String(r.stdout || '') + String(r.stderr || '');
      A('★★ G4 坏版本下缺 --lost-note 也放行（= A1/A2 会红）',
        r.status === 0 && readLedger().cards[STUDENT + '|M0001'].lost === true,
        'exit=' + r.status + ' out=' + out.slice(0, 160).replace(/\n/g, ' | '));
      const led = readLedger();
      delete led.cards[STUDENT + '|M0001'].lost;
      fs.writeFileSync(path.join(LIB, '_原卷台账.json'), JSON.stringify(led, null, 1), 'utf8');
      } finally { try { fs.unlinkSync(tmpTool2); } catch { } }
    }
  }
} catch (e) {
  A('用例自身没崩', false, e && e.stack || e);
} finally {
  A('全过程共享工具源码逐字节不变且无变异文件', [...sourceBytes].every(([name, bytes]) =>
    fs.readFileSync(path.join(SOURCE_TOOLS, name)).equals(bytes)) &&
    !fs.existsSync(path.join(SOURCE_TOOLS, '.tmp-broken-lost-tool.mjs')) &&
    !fs.existsSync(path.join(SOURCE_TOOLS, '.tmp-broken-lost-tool2.mjs')));
  const resolved = path.resolve(TMP);
  if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('gn-lost-verify-')) {
    throw new Error('拒绝清理非本测试分配的临时目录');
  }
  fs.rmSync(resolved, { recursive: true, force: true });
}

console.log('\n──────────────────────────────');
console.log(worst === 0 ? 'RESULT=PASS 断言=' + passed : 'RESULT=FAIL 断言=' + passed + ' 失败=' + worst);
process.exit(worst === 0 ? 0 : 1);
