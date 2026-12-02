#!/usr/bin/env node
/**
 * 闭环稽核：处置「已补建卡」必须与索引中的实际卡片证据一致。
 * T227 / M0179 现场形态：判错或部分对，补建后重新指向在册卡；required() 因在册状态
 * 反转为「无需处置」，但已登记的补建动作仍是有效完成，须由局部稽核分支接受。
 * 同时防止仅凭「已补建卡」文字伪闭环，以及对题后未撤卡被放行。
 * 全部数据写入本测试自建的系统临时目录，不读取或修改用户库。
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const TOOL = path.join(REPO, 'src', 'tools', '_闭环稽核.mjs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-closure-add-'));
const LIB = path.join(TMP, 'lib');
const INDEX = path.join(LIB, '学生A', '数学', '_索引.json');
const PENDING = path.join(LIB, '_待确认.json');
const CARD = { id: 'M0179', dir: 'M0179-合成夹具', source: '合成卷 · 第1题' };
let total = 0, fails = 0;
function A(name, ok, detail = '') {
  total++;
  console.log(`${ok ? '[OK]  ' : '[FAIL]'} ${name}${detail ? ' → ' + detail : ''}`);
  if (!ok) fails++;
}
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
}
function run({ verdict, disposition, cardPresent }) {
  writeJson(INDEX, { student: '学生A', subject: '数学', items: cardPresent ? [CARD] : [] });
  writeJson(PENDING, { items: [{ id: 'T227', status: '已确认', student: '学生A', subject: '数学',
    cardId: 'M0179', kind: '合成回归', verdict, disposition }] });
  const r = spawnSync(process.execPath, [TOOL, '--json'], {
    cwd: REPO, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, CTB_DATA: LIB },
  });
  let json = null;
  try { json = JSON.parse(String(r.stdout || '').trim()); } catch { }
  return { code: r.status == null ? 1 : r.status, json, output: String(r.stdout || '') + String(r.stderr || '') };
}
try {
  fs.mkdirSync(LIB, { recursive: true });
  const wrong = run({ verdict: '错', disposition: '已补建卡', cardPresent: true });
  A('错 + 索引确有 M0179 + 已补建卡 => GREEN', wrong.code === 0 && wrong.json?.rows?.[0]?.state === 'GREEN', wrong.json?.rows?.[0]?.why || wrong.output);
  A('GREEN 解释包含实际索引卡号证据', /找到卡 M0179/.test(wrong.json?.rows?.[0]?.why || ''));

  const partial = run({ verdict: '部分对', disposition: '已补建卡', cardPresent: true });
  A('部分对 + 索引确有 M0179 + 已补建卡 => GREEN', partial.code === 0 && partial.json?.rows?.[0]?.state === 'GREEN', partial.json?.rows?.[0]?.why || partial.output);

  const phantom = run({ verdict: '错', disposition: '已补建卡', cardPresent: false });
  A('错 + 索引无卡 + 已补建卡 => RED（不得只信处置文字）', phantom.code === 1 && phantom.json?.rows?.[0]?.state === 'RED', phantom.json?.rows?.[0]?.why || phantom.output);
  A('伪闭环原因明确要求实际卡片证据', /未找到对应卡.*补建完成证据/.test(phantom.json?.rows?.[0]?.why || ''));

  const correct = run({ verdict: '对', disposition: '已补建卡', cardPresent: true });
  A('对 + 在册 + 已补建卡仍为 RED（该撤卡而非补建）', correct.code === 1 && correct.json?.rows?.[0]?.state === 'RED', correct.json?.rows?.[0]?.why || correct.output);
} catch (e) {
  A('测试正常完成', false, e.stack || e.message);
} finally {
  const resolved = path.resolve(TMP);
  if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('gn-closure-add-')) {
    throw new Error('拒绝清理非本测试分配的临时目录');
  }
  fs.rmSync(resolved, { recursive: true, force: true });
}
console.log(`\nRESULT=${fails ? 'FAIL(' + fails + ')' : 'PASS'} 断言=${total} 失败=${fails}`);
process.exit(fails ? 1 : 0);
