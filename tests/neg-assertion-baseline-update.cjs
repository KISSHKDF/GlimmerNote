#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { writeIfSuccessful } = require('./_断言基线.cjs');

let passed = 0, failed = 0;
const A = (name, ok, detail) => {
  console.log((ok ? '[OK]  ' : '[FAIL]') + ' ' + name + (detail ? ' → ' + detail : ''));
  if (ok) passed++; else failed++;
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-assertion-baseline-'));
try {
  const file = path.join(dir, 'baseline.json');
  const initial = { fixture: { oldCase: 9 }, quick: { quickCase: 44 } };
  const bytes = JSON.stringify(initial, null, 1) + '\n';
  fs.writeFileSync(file, bytes, 'utf8');

  let r = writeIfSuccessful({ file, baseline: initial, mode: 'fixture', seen: { oldCase: 17 }, unreported: [], exitCode: 1 });
  A('失败退出码阻止基线更新并保留原字节', !r.ok && fs.readFileSync(file, 'utf8') === bytes, r.reason);

  r = writeIfSuccessful({ file, baseline: initial, mode: 'fixture', seen: {}, unreported: [], exitCode: 0 });
  A('没有运行用例时拒绝清空分档', !r.ok && fs.readFileSync(file, 'utf8') === bytes, r.reason);

  r = writeIfSuccessful({ file, baseline: initial, mode: 'fixture', seen: { oldCase: 17 }, unreported: ['unknown.cjs'], exitCode: 0 });
  A('有未申报用例时拒绝更新', !r.ok && fs.readFileSync(file, 'utf8') === bytes, r.reason);

  r = writeIfSuccessful({ file, baseline: initial, mode: 'fixture', seen: { oldCase: 8, newCase: 25 }, unreported: [], exitCode: 0 });
  A('即使退出码为零且总数增加，单例下降仍拒写整份基线', !r.ok && fs.readFileSync(file, 'utf8') === bytes, r.reason);

  r = writeIfSuccessful({ file, baseline: initial, mode: 'fixture', seen: { oldCase: 17 }, unreported: [], exitCode: 0 });
  const updated = JSON.parse(fs.readFileSync(file, 'utf8'));
  A('全绿且可对账时只更新当前档并保留其它档', r.ok && updated.fixture.oldCase === 17 && updated.quick.quickCase === 44,
    JSON.stringify(updated));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\nRESULT=' + (failed ? 'FAIL' : 'PASS') + ' 断言=' + passed + ' 失败=' + failed);
process.exit(failed ? 1 : 0);
