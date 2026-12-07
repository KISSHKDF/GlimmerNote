#!/usr/bin/env node
'use strict';
/* 题干形状的合成行为回归：真实前端模型 + 可读性工具 + v2盲解门禁。
 * 每个 A 都执行一项可失败的检查，断言数不再冒用调用者库里的卡片数。 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const vm = require('vm');
const { pathToFileURL } = require('url');
const { spawnSync } = require('child_process');

/* 先隔离后加载 E，避免默认选库接触真库，也不复制/修改 fixtures 本体。 */
const LIB = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-tmp-' + process.pid + '-stemshape-'));
process.env.CTB_TEST_LIB = LIB;
process.env.CTB_DATA = LIB;
const E = require('./_测试环境.cjs');
E.registerTempDir(LIB);
E.assertWritableLib('合成题干形状与图形层回归');
const TOOL_ENV = { ...process.env, CTB_TEST_LIB: LIB, CTB_DATA: LIB };
let total = 0, fails = 0;
function A(name, ok, detail = '') {
  total++;
  console.log(`${ok ? '[OK]' : '[FAIL]'} ${name}${detail ? ' → ' + detail : ''}`);
  if (!ok) fails++;
}
const norm = s => String(s).replace(/\s+/g, ' ').trim();
const fp = (text, figure) => crypto.createHash('sha256')
  .update(norm(String(text) + '\u0000' + figure), 'utf8').digest('hex').slice(0, 12);
const json = (p, value) => fs.writeFileSync(p, JSON.stringify(value, null, 2) + '\n');
function runJson(tool, expectedExit, args = []) {
  const r = spawnSync(process.execPath, [E.tool(tool), '门禁', '--json', ...args], {
    cwd: LIB, env: TOOL_ENV, encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024,
  });
  A(`${tool} 正常启动且未超时`, !r.error && !r.signal, r.error ? r.error.message : String(r.signal || ''));
  if (r.error || r.signal) throw r.error || new Error('工具被信号终止：' + r.signal);
  A(`${tool} exit=${expectedExit}`, r.status === expectedExit, `实际=${r.status}`);
  try { return JSON.parse(r.stdout); }
  catch { throw new Error(`${tool} 未返回 JSON：${String(r.stderr || r.stdout).slice(0, 500)}`); }
}
function loadStemToText() {
  const src = fs.readFileSync(E.tool('_盲解复核.mjs'), 'utf8');
  const hit = src.match(/^export function stemToText\(html\) \{[\s\S]*?^\}/m);
  if (!hit) throw new Error('真实 stemToText 导出未找到');
  return vm.runInNewContext('(' + hit[0].replace(/^export /, '') + ')', {}, { timeout: 1000 });
}
function loadModel() {
  const store = new Map();
  const sandbox = { console, localStorage: {
    getItem: k => store.has(k) ? store.get(k) : null,
    setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k),
  }, addEventListener() {} };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const f of ['util.js', 'host.js', 'model.js']) {
    vm.runInContext(fs.readFileSync(path.join(E.REPO, 'src', 'app', 'js', f), 'utf8'), sandbox, { filename: f, timeout: 5000 });
  }
  sandbox.CTB.model.applyState({ data: [] });
  sandbox.CTB.host.mode = 'shell';
  sandbox.CTB.host.dataRootUrl = 'file:///SYNTHETIC/';
  return sandbox.CTB.model;
}

async function main() {
  const stemToText = loadStemToText();
  const { figureSignatureV2 } = await import(pathToFileURL(E.tool('_图形签名.mjs')).href);
  const gate = await import(pathToFileURL(E.tool('_题干门禁.mjs')).href);
  const M = loadModel();
  const shapes = [
    { name: 'SVG路径', html: '<svg viewBox="0 0 40 30"><path d="M0 0 L10 10" stroke="#333"/></svg>', from: 'L10 10', to: 'L20 10', svgs: 1, imgs: 0 },
    { name: 'SVG圆半径', html: '<svg viewBox="0 0 40 30"><circle cx="8" cy="9" r="3" fill="none"/></svg>', from: 'r="3"', to: 'r="4"', svgs: 1, imgs: 0 },
    { name: 'SVG矩形宽度', html: '<svg viewBox="0 0 40 30"><rect x="1" y="2" width="10" height="8" fill="#aaa"/></svg>', from: 'width="10"', to: 'width="12"', svgs: 1, imgs: 0 },
    { name: 'SVG图内标签', html: '<svg viewBox="0 0 40 30"><text x="1" y="12">A____B</text></svg>', from: 'A____B', to: 'A____C', svgs: 1, imgs: 0 },
    { name: '相对图片', html: '<img src="题图.svg" alt="示意图">', from: '题图.svg', to: '另一图.svg', svgs: 0, imgs: 1 },
    { name: 'SVG与图片混排', html: '<svg viewBox="0 0 40 30"><line x1="0" y1="0" x2="20" y2="10" stroke="black"/></svg><img src="题图.svg" alt="辅助图">', from: 'y2="10"', to: 'y2="20"', svgs: 1, imgs: 1 },
  ];
  const bodies = [
    ['中文单段', '<p>请根据图示计算，并说明理由。</p>'],
    ['不等号实体', '<p>已知 x&lt;3 且 y&gt;0，请根据图示回答。</p>'],
    ['正文换行', '<p>请观察图形。<br>再写出结论。</p>'],
  ];
  const times = [
    { name: 'mtime前一天', day: '2026-11-24', mtime: new Date(2026, 10, 23, 12), suspect: false },
    { name: 'mtime同日末尾', day: '2026-11-24', mtime: new Date(2026, 10, 24, 23, 59), suspect: false },
    { name: 'mtime次日零点', day: '2026-11-24', mtime: new Date(2026, 10, 25, 0), suspect: true },
    { name: '无效盲解日期', day: '未登记日期', mtime: new Date(2026, 10, 25, 12), suspect: false },
  ];
  const student = '合成图形';
  const base = path.join(LIB, '九年级-合成图形');
  const items = [], cases = [], lanes = {};
  for (const shape of shapes) for (const [bodyName, body] of bodies) for (const time of times) {
    const id = 'G' + String(cases.length + 1).padStart(4, '0');
    const rel = `九年级-合成图形/数学/${id}-图形用例`;
    const dir = path.join(LIB, rel);
    const html = '<div class="stem">' + body + shape.html + '</div>';
    const item = { id, dir: id + '-图形用例', status: '在册', question: '请根据图示计算。',
      blindStatus: '已通过', blindSolveAt: time.day, blindFingerprintVer: 2,
      blindFingerprint: fp(stemToText(html), figureSignatureV2(html)) };
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '错题记录.md'), '# 合成图形\n\n**原题**：请根据图示计算。\n\n**正确答案**：污染边界用答案\n');
    for (const name of ['题图.svg', '另一图.svg']) fs.writeFileSync(path.join(dir, name), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 30"><path d="M0 0 L10 10"/></svg>');
    const key = student + '|' + id;
    lanes[key] = Object.fromEntries(['lane1', 'lane2'].map(ln => [ln, {
      verdict: '已通过', at: '2026-11-24', solver: '合成回归-' + ln, fp: item.blindFingerprint, fpVer: 2, layer: 'fig',
    }]));
    cases.push({ id, key, dir, html, item, rel, shape, time,
      changed: html.replace(shape.from, shape.to), poisoned: html + '<p>&lt;u&gt;污染标记&lt;/u&gt;</p>',
      label: `${id} ${shape.name}/${bodyName}/${time.name}` });
    items.push(item);
  }
  json(path.join(base, '_索引.json'), { student, subjects: { 数学: { items } } });
  const lanePath = path.join(LIB, '_盲解双路.json');
  const saveLanes = () => json(lanePath, { lanes });
  saveLanes();
  const writeStems = field => {
    for (const c of cases) {
      const p = path.join(c.dir, '题干.html');
      fs.writeFileSync(p, c[field]);
      fs.utimesSync(p, c.time.mtime, c.time.mtime);
    }
  };
  console.log(`合成形状矩阵：${shapes.length}种图形 × ${bodies.length}种正文 × ${times.length}种mtime边界 = ${cases.length}张；真模型与真工具。`);
  writeStems('html');
  const readable = runJson('_题干门禁.mjs', 0);
  const baseline = runJson('_盲解复核.mjs', 0);
  A('可读性工具完整扫描且不阻断', readable.ok && readable.stats.total === cases.length && readable.problems.length === 0);
  A('v2盲解基线完整有效', baseline.ok && baseline.checked === cases.length && baseline.okCount === cases.length && !baseline.meta.fpV1);
  for (const c of cases) {
    const disk = fs.readFileSync(path.join(c.dir, '题干.html'), 'utf8');
    const card = { id: c.id, stemHtml: disk, md: c.rel + '/错题记录.md', fig: c.rel + '/题图.svg' };
    const safe = M.stemHtmlSafe(card);
    A(c.label + ' 盘上UTF8无BOM且无替换符', disk.charCodeAt(0) !== 0xFEFF && !disk.includes('\uFFFD'));
    A(c.label + ' 盘上为stem片段', /class="stem"/.test(disk) && !/<(?:html|head|body)\b/i.test(disk));
    A(c.label + ' 真实可读性工具判通过', readable.cards[c.key] && readable.cards[c.key].ok);
    A(c.label + ' 真实v2门禁判有效', baseline.cards[c.key] === '有效');
    A(c.label + ' 真模型裸卡与包装卡同判', safe === M.stemHtmlSafe({ card }));
    A(c.label + ' 真模型保留题干文本与实体', norm(stemToText(safe)) === norm(stemToText(disk)));
    A(c.label + ' 真模型保留SVG且不重复补图', (safe.match(/<svg\b/gi) || []).length === c.shape.svgs && (safe.match(/<img\b/gi) || []).length === c.shape.imgs);
    if (c.shape.imgs) A(c.label + ' 相对图片解析到本卡目录', decodeURIComponent(safe).includes('src="file:///SYNTHETIC/' + c.rel + '/题图.svg"'));
    if (c.shape.name === 'SVG图内标签') A(c.label + ' 图内横线不误转答题空位', safe.includes('A____B') && !/class="blank"/.test(safe));
  }
  /* mtimeSuspectIds 只列前20个，按18张的小组调用，逐张检查告警归属而非只比汇总。 */
  for (const time of times) {
    const group = cases.filter(c => c.time === time);
    const r = runJson('_盲解复核.mjs', 0, ['--ids', group.map(c => c.id).join(',')]);
    A(time.name + ' mtime只告警不阻断且数量准确', r.ok && r.checked === group.length && (r.meta.mtimeSuspect || 0) === (time.suspect ? group.length : 0));
    for (const c of group) A(c.label + ' mtime逐卡告警边界准确', (r.meta.mtimeSuspectIds || []).includes(c.id) === time.suspect);
  }

  writeStems('changed');
  const changed = runJson('_盲解复核.mjs', 1);
  A('阴性：仅改图形也必须阻断全部合成卡', !changed.ok && changed.okCount === 0 && changed.problems.length === cases.length);
  for (const c of cases) {
    A(c.label + ' 图形对照前提：纯文本不变', stemToText(c.html) === stemToText(c.changed));
    A(c.label + ' 图形对照前提：v2图形签名改变', figureSignatureV2(c.html) !== figureSignatureV2(c.changed));
    A(c.label + ' 真工具逐卡判图形指纹失效', changed.cards[c.key] === '待重盲解');
    A(c.label + ' 失效问题准确点名', changed.problems.includes(c.key + '[待重盲解]'));
  }

  writeStems('html');
  for (const rec of Object.values(lanes)) rec.lane2.layer = 'text';
  saveLanes();
  const oneLayer = runJson('_盲解复核.mjs', 1);
  A('阴性：新批次缺第二路图形层阻断', !oneLayer.ok && oneLayer.problems.length === cases.length);
  for (const c of cases) {
    A(c.label + ' 图形层对照与题干新鲜度独立', oneLayer.cards[c.key] === '有效');
    A(c.label + ' 缺第二路图形层准确点名', oneLayer.problems.includes(c.key + '[图形题只有一路跑了图形层]'));
  }
  for (const rec of Object.values(lanes)) for (const lane of Object.values(rec)) { lane.at = '2026-11-21'; lane.layer = 'text'; }
  saveLanes();
  const historical = runJson('_盲解复核.mjs', 0);
  A('切换日前历史缺图形层可见且不阻断', historical.ok && historical.meta.figLayerMissing === cases.length && historical.problems.length === 0);
  for (const c of cases) A(c.label + ' 历史图形层告警不篡改指纹新鲜度', historical.cards[c.key] === '有效');
  for (const rec of Object.values(lanes)) for (const lane of Object.values(rec)) { lane.at = '2026-11-24'; lane.layer = 'fig'; }
  saveLanes();

  writeStems('poisoned');
  const polluted = runJson('_题干门禁.mjs', 1);
  A('阴性：实体化标签污染必须阻断', !polluted.ok && polluted.stats.block === cases.length && polluted.problems.length === cases.length);
  for (const c of cases) {
    const judged = gate.judgeCard({ stem: c.poisoned });
    A(c.label + ' 真实判据定位entity-tag污染', !judged.ok && judged.problems.some(p => p.code === 'entity-tag'));
    A(c.label + ' 真实CLI逐卡拒绝污染题面', polluted.cards[c.key] && !polluted.cards[c.key].ok);
  }
  writeStems('html');
  const restored = runJson('_盲解复核.mjs', 0);
  const clean = runJson('_题干门禁.mjs', 0);
  A('还原后两门禁问题均清零', restored.ok && clean.ok && !restored.problems.length && !clean.problems.length);
  for (const c of cases) A(c.label + ' 还原后逐卡新鲜且可读', restored.cards[c.key] === '有效' && clean.cards[c.key] && clean.cards[c.key].ok);
  const floor = require('./断言基线.json').quick[path.basename(__filename)];
  const finalTotal = total + 1;  // 基线是 RESULT 的总数，包含下面这条预算检查本身
  A('实际逐断言数不低于保留的旧下限', finalTotal >= floor, `${finalTotal} >= ${floor}`);
}

main().catch(e => A('测试执行完整', false, e.stack || String(e))).finally(() => {
  console.log(`\nRESULT=${fails ? 'FAIL' : 'PASS'}  断言=${total}  失败=${fails}`);
  process.exitCode = fails ? 1 : 0;
});
