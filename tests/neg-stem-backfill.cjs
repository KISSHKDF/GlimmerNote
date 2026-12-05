#!/usr/bin/env node
/**
 * 补题干回归：13 张合成卡先从 md 原题段完成真实双路登记，再补题干 HTML。
 * 守住题干来源切换后的指纹与有效性，并用 title 污染、改字、还原做真实门禁对照。
 * 不读 E.LIB 或共享夹具；所有写入只在本进程创建的 os.tmpdir() 子目录，finally 清理。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const TOOL = path.resolve(__dirname, '..', 'src', 'tools', '_盲解复核.mjs');
let fails = 0, total = 0;
const A = (n, ok, d) => { total++; console.log(`${ok ? '[OK]  ' : '[FAIL]'} ${n}${d !== undefined ? '  → ' + d : ''}`); if (!ok) fails++; };
const norm = t => String(t).replace(/\s+/g, ' ').trim();
const esc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/* 只抽纯函数；直接 import CLI 会解析 argv、取库锁并执行动作。 */
const toolSrc = fs.readFileSync(TOOL, 'utf8');
const stemFn = toolSrc.match(/export function stemToText\([^)]*\) \{[\s\S]*?\n\}/);
if (!stemFn) throw new Error('真工具中找不到 stemToText');
const stemToText = new Function('return (' + stemFn[0].replace('export function', 'function') + ')')();

const LIB = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-stem-backfill-'));
const STUDENT = '合成学生';
const indexPath = path.join(LIB, STUDENT, '_索引.json');
const lanesPath = path.join(LIB, '_盲解双路.json');
const toolEnv = { ...process.env, CTB_DATA: LIB, CTB_TEST_LIB: LIB };
const fixtures = [
  ['M0001', '数学', '计算 −8＋3＝______。', '-5'],
  ['M0002', '数学', '已知 x²＝9，且 x＞0，求 x＝______。', '3'],
  ['M0003', '数学', '比较 2 < 5 与 7 > 3，填「正确」或「错误」：______。', '正确'],
  ['M0004', '数学', '小册有 4 页，　又添 2 页，共______页。', '6'],
  ['C0001', '化学', '水的化学式是______。', 'H₂O'],
  ['C0002', '化学', '实验标签写作「A&B」，其中连接符是______。', '&'],
  ['C0003', '化学', '在 0 ℃ 时，将「固态」两个字抄写在______。', '固态'],
  ['E0001', '英语', 'Choose: I ______ a student. (am / is)', 'am'],
  ['E0002', '英语', 'Copy the word "book": ______.', 'book'],
  ['E0003', '英语', 'Complete: two plus three is ______.', 'five'],
  ['E0004', '英语', 'Copy the punctuation in A & B: ______.', '&'],
  ['E0005', '英语', 'Fill in: She has ______ apple. (a / an)', 'an'],
  ['E0006', '英语', 'Read the first line.\nCopy "hello" on the next line: ______.', 'hello'],
].map(([id, subject, original, answer]) => ({
  id, subject, original, answer,
  text: original.split('\n').map(s => s.trim()).join(' '),
  dir: `${id}-合成题`,
}));
for (const c of fixtures) {
  c.dirAbs = path.join(LIB, STUDENT, c.subject, c.dir);
  c.htmlPath = path.join(c.dirAbs, '题干.html');
  c.key = STUDENT + '|' + c.id;
  c.html = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"></head><body><p>' +
    c.original.split('\n').map(esc).join('</p>\n<p>') + '</p></body></html>\n';
}
function run(args) {
  const r = spawnSync(process.execPath, [TOOL, ...args], {
    env: toolEnv, cwd: LIB, encoding: 'utf8', maxBuffer: 8e6, timeout: 20000,
  });
  if (r.error) throw r.error;
  return { code: r.status, out: String(r.stdout || ''), err: String(r.stderr || '') };
}
function jsonRun(action) {
  const r = run([action, '--json']);
  try { return { ...r, json: JSON.parse(r.out.trim()) }; }
  catch { throw new Error(`${action} 输出非 JSON（exit=${r.code}）：${(r.out + r.err).slice(0, 400)}`); }
}
function gate(label, validCount) {
  const r = jsonRun('门禁');
  const j = r.json;
  const expectedCode = validCount === fixtures.length ? 0 : 1;
  A(`${label}：真实门禁退出码`, r.code === expectedCode && j.ok === (expectedCode === 0), `exit=${r.code} ok=${j.ok}`);
  A(`${label}：完整检查13张，准确计数有效卡`,
    j.checked === fixtures.length && j.liveCount === fixtures.length && j.okCount === validCount &&
    Object.keys(j.cards || {}).length === fixtures.length,
    `checked=${j.checked} live=${j.liveCount} ok=${j.okCount}`);
  A(`${label}：问题逐卡对应失效集合`, Array.isArray(j.problems) && j.problems.length === fixtures.length - validCount,
    JSON.stringify(j.problems));
  return j;
}
function fingerprints(label) {
  const r = jsonRun('现指纹');
  A(`${label}：真实CLI返回全部指纹`, r.code === 0 && r.json.count === fixtures.length && r.json.rows.length === fixtures.length,
    `exit=${r.code} count=${r.json.count}`);
  return new Map(r.json.rows.map(row => [row.key, row]));
}
function expectFresh(label, g, state) {
  for (const c of fixtures) A(`${c.id} ${label}`, g.cards[c.key] === state, g.cards[c.key]);
}
function writeHtml(transform = h => h) {
  for (const c of fixtures) fs.writeFileSync(c.htmlPath, transform(c.html, c), 'utf8');
}

try {
  console.log('独立临时合成库 =', LIB);
  const subjects = {};
  for (const c of fixtures) {
    fs.mkdirSync(c.dirAbs, { recursive: true });
    fs.writeFileSync(path.join(c.dirAbs, '错题记录.md'),
      `# ${c.id} 合成题\n\n**原题**：${c.original}\n\n**正解**：${c.answer}\n`, 'utf8');
    const sub = subjects[c.subject] || (subjects[c.subject] = { items: [] });
    sub.items.push({ id: c.id, dir: c.dir, question: '索引摘要不可替代完整原题', answer: c.answer, status: '在册' });
  }
  fs.writeFileSync(indexPath, JSON.stringify({ student: STUDENT, grade: '合成年级', subjects }, null, 2) + '\n', 'utf8');
  A('固定13张合成卡覆盖数学/化学/英语', fixtures.length === 13 && Object.keys(subjects).length === 3);
  A('登记前13张均没有题干HTML', fixtures.every(c => !fs.existsSync(c.htmlPath)));
  A('初始索引不预填盲解字段', !/blind/.test(fs.readFileSync(indexPath, 'utf8')));

  console.log('\n=== 补HTML前：从md原题段真实登记两路 ===');
  const results = fixtures.map(c => c.id + '=一致').join(',');
  for (const lane of ['1', '2']) {
    const r = run(['批量', '--student', STUDENT, '--results', results, '--lane', lane,
      '--solver', '合成回归-第' + lane + '路', '--note', '合成固定题验证工具登记与题干来源切换']);
    A(`第${lane}路由真实CLI登记13张`, r.code === 0, (r.out + r.err).trim().slice(0, 180));
  }
  const before = gate('补HTML前', fixtures.length);
  expectFresh('md来源盲解有效', before, '有效');
  const beforeFp = fingerprints('补HTML前');
  const indexBefore = fs.readFileSync(indexPath);
  const lanesBefore = fs.readFileSync(lanesPath);
  const lanes = JSON.parse(lanesBefore.toString('utf8')).lanes;
  for (const c of fixtures) {
    const rec = lanes[c.key];
    const fp = beforeFp.get(c.key);
    A(`${c.id} 真实双路台账与v3指纹一致`, !!rec && !!fp && fp.match && fp.ver === 3 &&
      rec.lane1.fp === fp.recorded && rec.lane2.fp === fp.recorded &&
      rec.lane1.solver !== rec.lane2.solver && rec.lane1.fpVer === 3 && rec.lane2.fpVer === 3,
      fp && fp.recorded);
  }
  A('没有假设指纹或v1回退', !before.meta.assumedFp && !before.meta.fpV1);

  console.log('\n=== 补HTML后：真实stemToText与CLI前后对照 ===');
  writeHtml();
  for (const c of fixtures) {
    const buf = fs.readFileSync(c.htmlPath);
    const html = buf.toString('utf8');
    A(`${c.id} HTML无BOM/无替换符`, !(buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) && !html.includes('\uFFFD'));
    A(`${c.id} 真实stemToText保留完整md原题`, norm(stemToText(html)) === norm(c.text), norm(stemToText(html)));
  }
  const after = gate('补HTML后', fixtures.length);
  expectFresh('补HTML后仍有效', after, '有效');
  A('补HTML前后门禁计数与meta一致', ['checked', 'liveCount', 'okCount'].every(k => before[k] === after[k]) &&
    JSON.stringify(before.meta) === JSON.stringify(after.meta));
  const afterFp = fingerprints('补HTML后');
  for (const c of fixtures) {
    const prev = beforeFp.get(c.key), now = afterFp.get(c.key);
    A(`${c.id} 从md切换HTML后指纹未变`, !!prev && !!now && now.match && now.current === prev.current && now.recorded === prev.recorded,
      now && now.current);
  }

  console.log('\n=== 阴性对照：title文字污染必须逐卡失效 ===');
  writeHtml(h => h.replace('</head>', '<title>题干</title></head>'));
  A('title污染已写入全部13张且真实抽取出污染文字', fixtures.every(c =>
    stemToText(fs.readFileSync(c.htmlPath, 'utf8')).startsWith('题干')));
  const titleBad = gate('title污染', 0);
  expectFresh('title污染被真实门禁拦截', titleBad, '待重盲解');

  console.log('\n=== 阴性对照：题干改一字必须逐卡失效 ===');
  writeHtml((h, c) => h.replace(esc(c.original.split('\n')[0]), esc('改' + c.original.slice(1).split('\n')[0])));
  A('改字扰动已写入全部13张且没有残留title', fixtures.every(c => {
    const h = fs.readFileSync(c.htmlPath, 'utf8');
    return !h.includes('<title>') && norm(stemToText(h)) !== norm(c.text);
  }));
  const textBad = gate('改字污染', 0);
  expectFresh('改字被真实门禁拦截', textBad, '待重盲解');

  console.log('\n=== 还原：不重登记即可恢复原有有效性 ===');
  writeHtml();
  const restored = gate('恢复原HTML', fixtures.length);
  expectFresh('还原后重新有效', restored, '有效');
  A('全部只读校验未改写原索引或双路台账', indexBefore.equals(fs.readFileSync(indexPath)) && lanesBefore.equals(fs.readFileSync(lanesPath)));
} catch (e) {
  A('合成回归完整执行', false, e.stack || String(e));
} finally {
  fs.rmSync(LIB, { recursive: true, force: true });
  A('finally已清理本进程临时库', !fs.existsSync(LIB));
}
console.log(`\nRESULT=${fails ? 'FAIL(' + fails + ')' : 'PASS'} 断言=${total} 失败=${fails}`);
process.exitCode = fails ? 1 : 0;
