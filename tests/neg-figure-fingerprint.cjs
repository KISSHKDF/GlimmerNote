#!/usr/bin/env node
'use strict';
/* 图形指纹真实CLI对照：独立合成库，v3两路登记，旧v1兼容和图资产变异。 */
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const { spawnSync } = require('child_process');
const E = require('./_测试环境.cjs');
const REPO = path.resolve(__dirname, '..'), TOOL = path.join(REPO, 'src/tools/_盲解复核.mjs');
const toolSource = fs.readFileSync(TOOL, 'utf8');
const textStart = toolSource.indexOf('export function stemToText('), textEnd = toolSource.indexOf('\nfunction stemOf(', textStart);
if (textStart < 0 || textEnd < 0) throw new Error('真实纯文本转换器锚点缺失');
const stemToText = require('vm').runInNewContext('(' + toolSource.slice(textStart, textEnd).replace(/^export /, '') + ')');
const base = E.allocTempDir('gn-figure-proof-');
const lib = path.join(base, 'library'), student = '图形合成';
const home = path.join(lib, '九年级-图形合成'), indexFile = path.join(home, '_索引.json');
const ids = ['G0001', 'G0002'], plain = '观察图形并求角。';
const original = '<div class="stem"><p>' + plain + '</p><svg viewBox="0 0 80 60"><circle cx="30" cy="30" r="12"/></svg></div>';
const changed = original.replace('r="12"', 'r="18"');
let total = 0, fails = 0;
const A = (name, ok, detail = '') => { total++; if (!ok) fails++; console.log((ok ? '[OK] ' : '[FAIL] ') + name + (detail ? ' → ' + detail : '')); };
const json = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 1) + '\n');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const dirOf = id => path.join(home, '数学', id + '-图形');
const stem = id => path.join(dirOf(id), '题干.html');
const env = { ...process.env, CTB_DATA: lib, CTB_TEST_LIB: lib, CTB_TXN_DIR: path.join(base, 'state'), CTB_LEGACY_TXN_BASE: path.join(base, 'legacy'), CTB_LOCK_TOKEN: '' };
function run(args) {
  const r = spawnSync(process.execPath, [TOOL, ...args], { env, cwd: REPO, encoding: 'utf8', timeout: 30000, maxBuffer: 16e6 });
  if (r.error) throw r.error;
  return { code: r.status, out: String(r.stdout || ''), err: String(r.stderr || '') };
}
function gate(id) {
  const r = run(['门禁', '--json', '--student', student, '--ids', id]);
  let value; try { value = JSON.parse(r.out); } catch { throw new Error('真实门禁未返回JSON：' + r.out + r.err); }
  return { ...r, value, state: value.cards[student + '|' + id] };
}
try {
  const items = ids.map(id => ({ id, dir: id + '-图形', question: plain, answer: '合成答案', status: '在册', type: '几何', hasFigure: true, answerSource: '独立判卷', reviews: [] }));
  for (const id of ids) { fs.mkdirSync(dirOf(id), { recursive: true }); fs.writeFileSync(stem(id), original); }
  json(indexFile, { student, grade: '九年级', subjects: { 数学: { items } } });
  for (const lane of ['1', '2']) {
    const r = run(['批量', '--student', student, '--lane', lane, '--layer', 'fig', '--date', '2026-12-05', '--solver', '合成回归路' + lane, '--results', ids.map(id => id + '=一致').join(',')]);
    A('真实CLI登记第' + lane + '路成功', r.code === 0, r.code ? r.err + r.out : '');
  }
  const index = readJson(indexFile), laneFile = path.join(lib, '_盲解双路.json'), lanes = readJson(laneFile);
  A('新回执实际采用v3且两路均为图形层', index.subjects.数学.items.every(c => c.blindFingerprintVer === 3) && Object.values(lanes.lanes).every(r => r.lane1.layer === 'fig' && r.lane2.layer === 'fig'));
  // 历史v1是受控阴性：同一纯文字、合法旧指纹，不能冒充已升级图形保护。
  const old = index.subjects.数学.items.find(c => c.id === 'G0002');
  old.blindFingerprintVer = 1;
  old.blindFingerprint = crypto.createHash('sha256').update(stemToText(original).replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 12);
  for (const rec of Object.values(lanes.lanes[student + '|G0002'])) { rec.fp = old.blindFingerprint; rec.fpVer = 1; }
  json(indexFile, index); json(laneFile, lanes);
  A('新图形基线有效', gate('G0001').state === '有效');
  const oldBefore = gate('G0002');
  A('历史v1基线有效且明确报告保护较弱', oldBefore.state === '有效' && oldBefore.value.meta.fpV1 === 1);
  const textOnly = stemToText;
  A('图形变异保持全部文字逐字相同', textOnly(original) === textOnly(changed));
  A('变异真的改变SVG几何', original !== changed && changed.includes('r="18"'));
  ids.forEach(id => fs.writeFileSync(stem(id), changed));
  const now = gate('G0001');
  A('只改图形使v3真实门禁exit1且判待重盲解', now.code === 1 && now.state === '待重盲解');
  A('阴性：旧v1对同一图形变异仍有效', gate('G0002').state === '有效');
  ids.forEach(id => fs.writeFileSync(stem(id), original));
  A('还原图形后v3恢复有效', gate('G0001').state === '有效');
  A('原始题干逐字节恢复', ids.every(id => fs.readFileSync(stem(id), 'utf8') === original));
  const { pngGray } = require('../scripts/png-cjs.cjs');
  const asset = path.join(dirOf('G0001'), '题图.jpg');
  fs.writeFileSync(asset, pngGray(24, 24, () => 200));
  for (const lane of ['1', '2']) {
    const r = run(['批量', '--student', student, '--lane', lane, '--layer', 'fig', '--date', '2026-12-05', '--results', 'G0001=一致']);
    A('图资产场景第' + lane + '路真实重新登记', r.code === 0);
  }
  const assetOriginal = fs.readFileSync(asset);
  A('图资产登记后基线有效', gate('G0001').state === '有效');
  fs.writeFileSync(asset, pngGray(24, 24, () => 100));
  A('外链图变异不改变题干文本字节', fs.readFileSync(stem('G0001'), 'utf8') === original);
  A('只换图资产字节也会判待重盲解', gate('G0001').state === '待重盲解');
  fs.writeFileSync(asset, assetOriginal);
  A('图资产字节还原后真实门禁恢复有效', gate('G0001').state === '有效');
} catch (e) { A('完整对照正常执行', false, e.stack || String(e)); }
finally {
  if (path.dirname(path.resolve(base)) === path.resolve(os.tmpdir()) && path.basename(base).startsWith('gn-figure-proof-')) fs.rmSync(base, { recursive: true, force: true });
  A('只清理本进程合成数据且无共享备份', !fs.existsSync(base));
}
console.log(`RESULT=${fails ? 'FAIL' : 'PASS'} 断言=${total} 失败=${fails}`);
process.exitCode = fails ? 1 : 0;
