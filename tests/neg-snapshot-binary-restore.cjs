#!/usr/bin/env node
/* 快照的撤卡留档含图片：真跑 Git→恢复CLI，逐字节与sha核对，并复现UTF-8去修复损坏。 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { spawnSync } = require('child_process');
const REPO = path.resolve(__dirname, '..');
process.env.CTB_TEST_LIB = path.join(REPO, 'fixtures', '库-形状');
const E = require('./_测试环境.cjs');
const tmp = E.allocTempDir('gn-tmp-');
const tools = path.join(tmp, 'tools');
E.copyToolDeps(['_快照.mjs'], tools);
const tool = path.join(tools, '_快照.mjs');
const source = fs.readFileSync(tool, 'utf8');
let total = 0, failed = 0;
const A = (label, ok, detail = '') => { total++; if (!ok) failed++; console.log((ok ? '[OK] ' : '[FAIL] ') + label + (detail ? ' → ' + detail : '')); };
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aTwAAAABJRU5ErkJggg==', 'base64');
const imgRel = '_撤卡留档/2026-12-06-合成归档/原卷截图.png';
const mdRel = '合成甲/数学/M0001-合成题/错题记录.md';
const jsonRel = '合成甲/_索引.json';
const files = [[imgRel, png], [mdRel, Buffer.from('# 合成题\n\n中文内容与换行必须原样恢复。\n')], [jsonRel, Buffer.from(JSON.stringify({ student: '合成甲', subjects: { 数学: { items: [{ id: 'M0001' }] } } }) + '\n')]];
function git(root, args) {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 20000, windowsHide: true });
  if (r.status !== 0) throw new Error('临时Git夹具构造失败：' + String(r.stderr || r.error || ''));
}
function fixture(label) {
  const root = path.join(tmp, label); fs.mkdirSync(root, { recursive: true });
  git(root, ['init', '--quiet']);
  for (const [rel, bytes] of files) { const abs = path.join(root, rel); fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, bytes); }
  git(root, ['add', '.']);
  git(root, ['-c', 'user.name=SyntheticFixture', '-c', 'user.email=fixture@example.invalid', '-c', 'core.hooksPath=NUL', '-c', 'commit.gpgSign=false', 'commit', '--quiet', '-m', 'data: synthetic snapshot']);
  return root;
}
function restore(root, rel, entry = tool, preload = '') {
  const env = { ...process.env, CTB_DATA: root, CTB_TXN_DIR: path.join(tmp, 'txn'), CTB_LEGACY_TXN_BASE: path.join(tmp, 'legacy'), LOCALAPPDATA: path.join(tmp, 'local'), CTB_PACKS: path.join(tmp, 'packs') };
  delete env.CTB_LOCK_TOKEN;
  const r = spawnSync(process.execPath, [...(preload ? ['--import', pathToFileURL(preload).href] : []), entry, '--restore', rel], { env, encoding: 'utf8', timeout: 30000, windowsHide: true });
  return { code: r.status, out: String(r.stdout || ''), err: String(r.stderr || r.error || '') };
}
const root = fixture('restore');
for (const [rel, bytes] of files) {
  const abs = path.join(root, rel); fs.writeFileSync(abs, '合成损坏');
  const r = restore(root, rel), after = fs.readFileSync(abs);
  A('真实CLI恢复 ' + path.basename(rel) + ' 成功', r.code === 0, r.out.trim());
  A(path.basename(rel) + '逐字节及sha均等于Git来源', bytes.equals(after) && sha(bytes) === sha(after), bytes.length + 'B → ' + after.length + 'B sha=' + sha(after));
  if (rel === imgRel) A('图片不会进入文本缩水判据', !/文本内容校验/.test(r.out));
}

const fixed = 'writeBytesAtomic(abs, content);';
const old = "writeBytesAtomic(abs, Buffer.from(content.toString('utf8')));";
const mutant = path.join(tools, '_快照去修复.mjs');
const mutated = source.replace(fixed, old);
A('UTF-8去修复接点存在且唯一', source.split(fixed).length - 1 === 1 && mutated !== source);
fs.writeFileSync(mutant, mutated);
const badRoot = fixture('mutated');
fs.writeFileSync(path.join(badRoot, imgRel), '合成损坏');
const r = restore(badRoot, imgRel, mutant), bad = fs.readFileSync(path.join(badRoot, imgRel));
A('去修复负例：图片sha不符，恢复拒绝假成功', r.code !== 0 && /写回字节与恢复来源不一致/.test(r.err) && sha(bad) !== sha(png), 'exit=' + r.code);
A('字节校验失败会退回恢复前内容', bad.equals(Buffer.from('合成损坏')));
const decoded = Buffer.from(png.toString('utf8'));
A('独立阴性证据：旧UTF-8路径必损坏PNG头与sha', decoded.length !== png.length && sha(decoded) !== sha(png) && !decoded.subarray(0, 8).equals(png.subarray(0, 8)), png.length + 'B → ' + decoded.length + 'B');
const occupiedRoot = fixture('occupied');
const occupiedTarget = path.join(occupiedRoot, imgRel), marker = path.join(tmp, 'rename-attempts.txt');
fs.writeFileSync(occupiedTarget, '合成损坏');
const preload = path.join(tmp, 'inject-rename.mjs');
fs.writeFileSync(preload, [
  "import fs from 'node:fs';",
  'const target=' + JSON.stringify(occupiedTarget) + ', marker=' + JSON.stringify(marker) + ';',
  'const original=fs.renameSync; let attempts=0;',
  'fs.renameSync=function(from,to){if(String(to)===target){fs.writeFileSync(marker,String(++attempts));if(attempts===1){const e=new Error("EPERM injected transient reader");e.code="EPERM";throw e;}}return original(from,to);};',
].join('\n'));
const retried = restore(occupiedRoot, imgRel, tool, preload);
A('恢复图片遇短暂EPERM仍通过真实原子替换重试', retried.code === 0 && fs.readFileSync(occupiedTarget).equals(png), retried.err);
A('故障装置确实触发至少两次替换尝试', fs.existsSync(marker) && Number(fs.readFileSync(marker, 'utf8')) >= 2);
console.log('\nRESULT=' + (failed ? 'FAIL' : 'PASS') + ' 断言=' + total + ' 失败=' + failed);
process.exitCode = failed ? 1 : 0;
