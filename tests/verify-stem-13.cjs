#!/usr/bin/env node
'use strict';
/* 旧脚本按真实卡数量报断言、无条件 PASS。这里用独立预期文本 + 真 CLI
 * 验证 md → HTML 补题干的行为；不发现、不复制调用者指定的任何库。 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const vm = require('vm');
const { pathToFileURL } = require('url');
const { spawnSync } = require('child_process');

/* 必须在加载测试环境前隔离：其默认选库可能命中真库。gn-tmp- 是已登记前缀。 */
const LIB = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-tmp-' + process.pid + '-stem13-'));
process.env.CTB_TEST_LIB = LIB;
process.env.CTB_DATA = LIB;
const E = require('./_测试环境.cjs');
E.registerTempDir(LIB);
E.assertWritableLib('合成题干等价性回归');
const TOOL = E.tool('_盲解复核.mjs');
const TOOL_ENV = { ...process.env, CTB_TEST_LIB: LIB, CTB_DATA: LIB };
let total = 0, fails = 0;
function A(name, ok, detail = '') {
  total++;
  console.log(`${ok ? '[OK]' : '[FAIL]'} ${name}${detail ? ' → ' + detail : ''}`);
  if (!ok) fails++;
}
const norm = s => String(s).replace(/\s+/g, ' ').trim();
const fp = (text, figure = '') => crypto.createHash('sha256')
  .update(norm(String(text) + '\u0000' + figure), 'utf8').digest('hex').slice(0, 12);
const json = (p, value) => fs.writeFileSync(p, JSON.stringify(value, null, 2) + '\n');

/* CLI 模块顶层会取库锁、解析 argv，不能当纯模块 import。
 * 仅把真实导出的纯函数原样放进 VM；盘上门禁另由真实 CLI 复验，预期文本独立手写。 */
function loadStemToText() {
  const src = fs.readFileSync(TOOL, 'utf8');
  const hit = src.match(/^export function stemToText\(html\) \{[\s\S]*?^\}/m);
  if (!hit) throw new Error('真实 stemToText 导出未找到');
  return vm.runInNewContext('(' + hit[0].replace(/^export /, '') + ')', {}, { timeout: 1000 });
}
function runJson(action, expectedExit) {
  const r = spawnSync(process.execPath, [TOOL, action, '--json'], {
    cwd: LIB, env: TOOL_ENV, encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024,
  });
  A(`${action} 正常启动且未超时`, !r.error && !r.signal, r.error ? r.error.message : String(r.signal || ''));
  if (r.error || r.signal) throw r.error || new Error('工具被信号终止：' + r.signal);
  A(`${action} exit=${expectedExit}`, r.status === expectedExit, `实际=${r.status}`);
  let result;
  try { result = JSON.parse(r.stdout); }
  catch { throw new Error(`${action} 未返回 JSON：${String(r.stderr || r.stdout).slice(0, 500)}`); }
  return result;
}

async function main() {
  const stemToText = loadStemToText();
  const { figureSignatureV2 } = await import(pathToFileURL(E.tool('_图形签名.mjs')).href);
  const samples = [
    { name: '中文全角与负号', html: '<p>请计算：−3²＋（5－2）×4，结果为____。</p>', text: '请计算：−3²＋（5－2）×4，结果为____。', from: '−3²', to: '−4²' },
    { name: '不等号与和号实体', html: '<p>若 x&lt;2 且 y&gt;−1，请写出 x&amp;y。</p>', text: '若 x<2 且 y>−1，请写出 x&y。', from: 'x&lt;2', to: 'x&lt;3' },
    { name: '引号与空格实体', html: '<p>请把 &quot;春风&quot;&nbsp;&amp;&nbsp;&quot;细雨&quot; 连成一句话。</p>', text: '请把 "春风" & "细雨" 连成一句话。', from: '春风', to: '秋雨' },
    { name: '上标', html: '<p>已知 x<sup>2</sup>＝9，求 x。</p>', text: '已知 x^(2)＝9，求 x。', from: '＝9', to: '＝16' },
    { name: '竖式分数', html: '<p>计算 <span class="fr"><span class="nu">a+2</span><span class="de">b−1</span></span> 的值。</p>', text: '计算 (a+2)/(b−1) 的值。', from: 'a+2', to: 'a+3' },
    { name: '空位标记', html: '<p>填写 <span class="blank"></span>，并说明理由。</p>', text: '填写 ________，并说明理由。', from: '并说明理由', to: '并写出单位' },
    { name: '组合着重号', html: '<p>写出循环小数 0.<span class="rd rd-above">6</span> 的循环节。</p>', text: '写出循环小数 0.6\u0307 的循环节。', from: '0.', to: '1.' },
    { name: '显式换行', html: '<p>请阅读第一行。<br>再填写第二行。</p>', text: '请阅读第一行。\n再填写第二行。', from: '第一行', to: '第三行' },
  ];
  const wrappers = [
    ['div片段', h => `<div class="stem">${h}</div>`],
    ['article片段', h => `<article class="stem">${h}</article>`],
    ['section与首尾空白', h => `<section class="stem">\n\t${h}\n</section>`],
    ['嵌套div', h => `<div class="stem"><div>${h}</div></div>`],
  ];
  const records = [
    { name: 'LF空行终止', eol: '\n', colon: '：', stop: '\n\n**正确答案**：答案污染标记' },
    { name: 'CRLF标题终止', eol: '\r\n', colon: ': ', stop: '\r\n## 解析\r\n答案污染标记' },
    { name: 'LF粗体字段终止', eol: '\n', colon: '： ', stop: '\n**正确答案**：答案污染标记' },
  ];
  const cases = [];
  const indexes = [
    { student: '合成甲', subjects: { 数学: { items: [] } } },
    { student: '合成乙', subject: '数学', items: [] },
  ];
  const bases = [path.join(LIB, '九年级-合成甲'), path.join(LIB, '八年级-合成乙', '数学')];
  const lanes = {};
  for (const sample of samples) for (const [wrapName, wrap] of wrappers) for (const rec of records) {
    const n = cases.length + 1, group = n % 2, id = 'T' + String(n).padStart(4, '0');
    const index = indexes[group];
    const item = { id, dir: id + '-合成题干', question: '索引摘要污染标记', status: '在册',
      blindStatus: '已通过', blindSolveAt: '2026-11-24', blindFingerprintVer: 2, blindFingerprint: fp(sample.text) };
    const dir = path.join(bases[group], group === 0 ? '数学' : '', item.dir);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '错题记录.md'), '# 合成题\n\n**原题**' + rec.colon + sample.text.split('\n').join(rec.eol) + rec.stop + rec.eol);
    (group === 0 ? index.subjects.数学.items : index.items).push(item);
    const key = index.student + '|' + id;
    lanes[key] = Object.fromEntries(['lane1', 'lane2'].map(ln => [ln, {
      verdict: '已通过', at: '2026-11-24', solver: '合成回归-' + ln, fp: item.blindFingerprint, fpVer: 2, layer: 'text',
    }]));
    const html = wrap(sample.html);
    cases.push({ key, id, dir, html, changed: wrap(sample.html.replace(sample.from, sample.to)), item,
      label: `${id} ${sample.name}/${wrapName}/${rec.name}`, expected: sample.text });
  }
  indexes.forEach((index, i) => { fs.mkdirSync(bases[i], { recursive: true }); json(path.join(bases[i], '_索引.json'), index); });
  json(path.join(LIB, '_盲解双路.json'), { lanes });
  console.log(`合成行为矩阵：${samples.length}类文本 × ${wrappers.length}种片段 × ${records.length}种md边界 = ${cases.length}张；全部临时 v2 指纹。`);

  for (const c of cases) {
    A(c.label + ' 真实文本转换符合独立预期', norm(stemToText(c.html)) === norm(c.expected));
    A(c.label + ' v2指纹与md来源一致', fp(stemToText(c.html), figureSignatureV2(c.html)) === c.item.blindFingerprint);
  }
  const baseline = runJson('门禁', 0);
  A('md基线覆盖所有合成卡且无问题', baseline.ok && baseline.checked === cases.length && baseline.problems.length === 0);
  for (const c of cases) A(c.label + ' md原题有效且不含后续答案', baseline.cards[c.key] === '有效');

  const writeStems = field => {
    for (const c of cases) {
      const p = path.join(c.dir, '题干.html');
      fs.writeFileSync(p, c[field]);
      const at = new Date(2026, 10, 24, 12);
      fs.utimesSync(p, at, at);
    }
  };
  writeStems('html');
  const equivalent = runJson('门禁', 0);
  A('等价HTML补齐后门禁仍通过', equivalent.ok && equivalent.okCount === cases.length && equivalent.problems.length === 0);
  for (const c of cases) A(c.label + ' HTML优先于污染摘要且仍有效', equivalent.cards[c.key] === '有效');
  const current = runJson('现指纹', 0);
  const byKey = new Map(current.rows.map(r => [r.key, r]));
  for (const c of cases) {
    const r = byKey.get(c.key);
    A(c.label + ' 真实工具现指纹逐张匹配v2', !!r && r.ver === 2 && r.current === c.item.blindFingerprint && r.match);
  }

  writeStems('changed');
  const changed = runJson('门禁', 1);
  A('阴性：改条件使整库阻断，exit1仍返回JSON', !changed.ok && changed.okCount === 0 && changed.problems.length === cases.length);
  for (const c of cases) {
    A(c.label + ' 阴性前提：改动确实改变题干文本', norm(stemToText(c.changed)) !== norm(c.expected));
    A(c.label + ' 条件变化被逐卡判待重盲解', changed.cards[c.key] === '待重盲解');
    A(c.label + ' 阻断问题准确点名', changed.problems.includes(c.key + '[待重盲解]'));
  }
  for (const c of cases) c.poisoned = '<!doctype html><html><head><title>题干污染</title></head><body>' + c.html + '</body></html>';
  writeStems('poisoned');
  const poisoned = runJson('门禁', 1);
  A('阴性：整篇文档title污染使门禁阻断', !poisoned.ok && poisoned.okCount === 0);
  for (const c of cases) A(c.label + ' title污染进入真实指纹并失效', poisoned.cards[c.key] === '待重盲解');

  writeStems('html');
  const restored = runJson('门禁', 0);
  A('还原后问题清零且无mtime告警', restored.ok && restored.problems.length === 0 && !restored.meta.mtimeSuspect);
  for (const c of cases) A(c.label + ' 还原后逐张恢复有效', restored.cards[c.key] === '有效');
  const floor = require('./断言基线.json').quick[path.basename(__filename)];
  const finalTotal = total + 1;  // 基线是 RESULT 的总数，包含下面这条预算检查本身
  A('实际逐断言数不低于保留的旧下限', finalTotal >= floor, `${finalTotal} >= ${floor}`);
}

main().catch(e => A('测试执行完整', false, e.stack || String(e))).finally(() => {
  console.log(`\nRESULT=${fails ? 'FAIL' : 'PASS'}  断言=${total}  失败=${fails}`);
  process.exitCode = fails ? 1 : 0;
});
