#!/usr/bin/env node
/* 待办 --box 的唯一坐标契约：证据图像素；0~1 归一化小数不能被 round 成 1px 后混入。 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { spawnSync } = require('child_process');
const E = require('./_测试环境.cjs');

let passed = 0, failed = 0;
function A(name, ok, detail) {
  console.log(`${ok ? '[OK]  ' : '[FAIL]'} ${name}${detail === undefined ? '' : ' → ' + String(detail).slice(0, 220)}`);
  if (ok) passed++; else failed++;
}
function run(lib, args) {
  const env = Object.assign({}, process.env, { CTB_DATA: lib, CTB_TEST_LIB: lib, CTB_TXN_DIR: path.join(lib, '_txn') });
  delete env.CTB_LOCK_TOKEN;
  const r = spawnSync(process.execPath, [E.tool('_待确认.mjs'), ...args], { cwd: E.REPO, encoding: 'utf8', env, timeout: 30000 });
  return { code: r.status == null ? -1 : r.status, out: String(r.stdout || ''), err: String(r.stderr || '') };
}
function bytes(file) { return fs.existsSync(file) ? fs.readFileSync(file) : null; }

/* normEvidenceBox 只读真实文件头；仍在本用例自己的临时库内生成完整 PNG，
   并生成带 EXIF orientation=6 的 JPEG，验证边界以显示宽高而非存储宽高判定。 */
const CRC_T = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); t[n] = c; }
  return t;
})();
function crc32(buf) { let c = 0xFFFFFFFF; for (const b of buf) c = CRC_T[(c ^ b) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function pngChunk(type, data) {
  const t = Buffer.from(type, 'ascii'), len = Buffer.alloc(4), crc = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function writePng(file, w, h) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0;
  const raw = Buffer.alloc((w + 1) * h);
  fs.writeFileSync(file, Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0)),
  ]));
}
function jpegSeg(marker, payload) {
  const len = Buffer.alloc(2); len.writeUInt16BE(payload.length + 2, 0);
  return Buffer.concat([Buffer.from([0xFF, marker]), len, payload]);
}
function app1ExifOrientation(orientation) {
  const tiff = Buffer.alloc(26);
  tiff.write('II', 0, 'ascii'); tiff.writeUInt16LE(42, 2); tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8); tiff.writeUInt16LE(0x0112, 10); tiff.writeUInt16LE(3, 12);
  tiff.writeUInt32LE(1, 14); tiff.writeUInt16LE(orientation, 18); tiff.writeUInt16LE(0, 20); tiff.writeUInt32LE(0, 22);
  return jpegSeg(0xE1, Buffer.concat([Buffer.from('Exif\0\0', 'binary'), tiff]));
}
function writeJpeg(file, w, h, orientation) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const parts = [Buffer.from([0xFF, 0xD8]), jpegSeg(0xE0, Buffer.concat([Buffer.from('JFIF\0', 'binary'), Buffer.from([1, 1, 0, 0, 1, 0, 1, 0, 0])]))];
  if (orientation != null) parts.push(app1ExifOrientation(orientation));
  parts.push(jpegSeg(0xDB, Buffer.concat([Buffer.from([0]), Buffer.alloc(64, 16), Buffer.from([1]), Buffer.alloc(64, 16)])));
  const sof = Buffer.alloc(15); sof[0] = 8; sof.writeUInt16BE(h, 1); sof.writeUInt16BE(w, 3); sof[5] = 3;
  sof[6] = 1; sof[7] = 0x11; sof[8] = 0; sof[9] = 2; sof[10] = 0x11; sof[11] = 1; sof[12] = 3; sof[13] = 0x11; sof[14] = 1;
  parts.push(jpegSeg(0xC0, sof));
  const sos = Buffer.alloc(10); sos[0] = 3; sos[1] = 1; sos[2] = 0; sos[3] = 2; sos[4] = 0x11; sos[5] = 1; sos[6] = 3; sos[7] = 0x11; sos[8] = 1; sos[9] = 0;
  parts.push(jpegSeg(0xDA, sos), Buffer.alloc(8), Buffer.from([0xFF, 0xD9]));
  fs.writeFileSync(file, Buffer.concat(parts));
}

const lib = E.makeTempLib(null);
const student = E.firstStudentWithCards(lib);
if (!student) throw new Error('合成库没有可用学生，不能执行坐标回归');
const ledger = path.join(lib, '_待确认.json');
const evidenceRel = '_测试框/证据-80x60.png';
const exifRel = '_测试框/证据-横拍-exif6.jpg';
const unsupportedRel = '_测试框/证据-未支持格式.txt';
writePng(path.join(lib, evidenceRel), 80, 60);
writeJpeg(path.join(lib, exifRel), 80, 60, 6); // 显示尺寸交换为 60x80。
fs.writeFileSync(path.join(lib, unsupportedRel), '不是受支持的图片文件头\n', 'utf8');
let serial = 0;
const create = (box, evidence = evidenceRel) => run(lib, ['加', '--student', student, '--ask', '系统', '--kind', '系统维护',
  '--q', '合成待办坐标测试-' + (++serial), '--box', box, ...(evidence ? ['--evidence', evidence] : []), '--force']);

console.log('═══ 后台 --box 像素/归一化契约（仅临时合成库）═══');
for (const value of ['0.1,0.1,0.2,0.2', '0.2,0.2,0.7,0.7']) {
  const before = bytes(ledger);
  const r = create(value);
  A('--加 拒绝归一化小数 ' + value, r.code !== 0 && /0~1 归一化小数|像素坐标/.test(r.err + r.out), (r.err + r.out).trim());
  const after = bytes(ledger);
  A('拒绝 ' + value + ' 时 _待确认.json 字节不变', before === null ? after === null : before.equals(after));
}

const beforeOutSeed = bytes(ledger);
const seed = create('63,10,20,20');
A('--加 越出已测证据图尺寸+2px 容差 ⇒ exit 2', seed.code === 2 && /超出图片范围/.test(seed.err + seed.out),
  (seed.err + seed.out).trim());
A('拒绝越界 --box 时台账字节不变', beforeOutSeed.equals(bytes(ledger)));
const seedValid = create('10,10,20,20');
if (seedValid.code !== 0) throw new Error('创建定位坐标正对照失败：' + (seedValid.err + seedValid.out));
const seedJson = JSON.parse(fs.readFileSync(ledger, 'utf8').replace(/^\uFEFF/, ''));
const seedId = seedJson.items[seedJson.items.length - 1].id;
const beforeLocation = bytes(ledger);
const normalizedLocation = run(lib, ['定位', '--id', seedId, '--box', '0.2,0.2,0.7,0.7']);
A('定位也在写入前拒绝会 round 成 0,0,1,1 的归一化小数', normalizedLocation.code !== 0 && /0~1 归一化小数|像素坐标/.test(normalizedLocation.err + normalizedLocation.out),
  (normalizedLocation.err + normalizedLocation.out).trim());
const afterLocation = bytes(ledger);
A('定位拒绝归一化小数时台账字节不变', beforeLocation === null ? afterLocation === null : beforeLocation.equals(afterLocation));
const locationOut = run(lib, ['定位', '--id', seedId, '--box', '63,10,20,20']);
A('定位在写盘前拒绝超出证据图 2px 容差的像素框', locationOut.code === 2 && /超出图片范围/.test(locationOut.err + locationOut.out),
  (locationOut.err + locationOut.out).trim());
A('定位拒绝越界框时台账字节不变', beforeLocation.equals(bytes(ledger)));

const beforeNoEvidence = bytes(ledger);
const noEvidence = create('10,10,20,20', null);
A('--加 有框但没有证据图路径 ⇒ 明示无法核验并保留像素回退', noEvidence.code === 0 && /没有证据图路径/.test(noEvidence.err + noEvidence.out),
  (noEvidence.err + noEvidence.out).trim());
A('无证据图时仍以像素坐标保存（不伪造 boxNorm）', (() => {
  const j = JSON.parse(fs.readFileSync(ledger, 'utf8').replace(/^\uFEFF/, ''));
  const it = j.items[j.items.length - 1]; return !beforeNoEvidence.equals(bytes(ledger)) && it.evidence === '' &&
    JSON.stringify(it.box) === '[10,10,20,20]' && it.boxNorm === undefined;
})());

const missingEvidence = create('10,10,20,20', '_测试框/不存在.png');
A('--加 证据图不存在 ⇒ 明示原因并保留像素回退', missingEvidence.code === 0 && /不在盘/.test(missingEvidence.err + missingEvidence.out),
  (missingEvidence.err + missingEvidence.out).trim());
A('证据图不存在时仍保存原像素框、不写伪造归一化字段', (() => {
  const j = JSON.parse(fs.readFileSync(ledger, 'utf8').replace(/^\uFEFF/, ''));
  const it = j.items[j.items.length - 1]; return it.evidence === '_测试框/不存在.png' &&
    JSON.stringify(it.box) === '[10,10,20,20]' && it.boxNorm === undefined;
})());

const unreadable = create('10,10,20,20', unsupportedRel);
A('--加 证据图尺寸不可读 ⇒ 明示原因并保留像素框', unreadable.code === 0 && /读不出文件头/.test(unreadable.err + unreadable.out),
  (unreadable.err + unreadable.out).trim());

const largerSeed = create('50,10,20,10');
if (largerSeed.code !== 0) throw new Error('创建更换证据图测试前置失败：' + (largerSeed.err + largerSeed.out));
const largerSeedDoc = JSON.parse(fs.readFileSync(ledger, 'utf8').replace(/^\uFEFF/, ''));
const largerSeedId = largerSeedDoc.items[largerSeedDoc.items.length - 1].id;
const beforeEvidenceSwap = bytes(ledger);
const changedEvidence = run(lib, ['定位', '--id', largerSeedId, '--evidence', exifRel]);
A('更换为更窄的横拍 EXIF 图片时，沿用旧 box 必须按显示宽高重新校验',
  changedEvidence.code === 2 && /超出图片范围/.test(changedEvidence.err + changedEvidence.out),
  (changedEvidence.err + changedEvidence.out).trim());
A('更换证据图导致越界时台账字节不变', beforeEvidenceSwap.equals(bytes(ledger)));

const tiny = create('0,0,1,1');
A('明确整数 0,0,1,1 按最小像素框接受', tiny.code === 0, (tiny.err + tiny.out).trim());
const j = JSON.parse(fs.readFileSync(ledger, 'utf8').replace(/^\uFEFF/, ''));
const last = j.items[j.items.length - 1];
A('最小像素框以原整数坐标保存', !!last && JSON.stringify(last.box) === '[0,0,1,1]', last && last.box);
const tinyId = last.id;
const tinyAlign = run(lib, ['对位', '--json']);
let tinyReport = null; try { tinyReport = JSON.parse(tinyAlign.out); } catch { }
const tinyRow = tinyReport && tinyReport.rows.find(x => x.id === tinyId);
A('对位不把合法整数 0,0,1,1 误报成归一化框', !!tinyRow && tinyRow.problems.length === 0, JSON.stringify(tinyRow));
const beforeAudit = bytes(ledger);
const legacyDoc = JSON.parse(fs.readFileSync(ledger, 'utf8').replace(/^\uFEFF/, ''));
legacyDoc.items.find(x => x.id === tinyId).box = [-1, 0, 1, 1];
fs.writeFileSync(ledger, JSON.stringify(legacyDoc, null, 2) + '\n', 'utf8');
const negativeAlign = run(lib, ['对位', '--json']);
let negativeReport = null; try { negativeReport = JSON.parse(negativeAlign.out); } catch { }
const negativeRow = negativeReport && negativeReport.rows.find(x => x.id === tinyId);
A('对位识别历史/外部负 x/y 像素框（不依赖写入器）', !!negativeRow && negativeRow.problems.some(p => /x\/y 像素坐标不能小于 0/.test(p)), JSON.stringify(negativeRow));
const exifLegacy = JSON.parse(beforeAudit.toString('utf8').replace(/^\uFEFF/, ''));
const exifLegacyItem = exifLegacy.items.find(x => x.id === tinyId);
exifLegacyItem.box = [63, 10, 1, 1]; exifLegacyItem.evidence = exifRel;
fs.writeFileSync(ledger, JSON.stringify(exifLegacy, null, 2) + '\n', 'utf8');
const exifReadAudit = run(lib, ['对位', '--json']);
let exifReadReport = null; try { exifReadReport = JSON.parse(exifReadAudit.out); } catch { }
const exifReadRow = exifReadReport && exifReadReport.rows.find(x => x.id === tinyId);
A('历史 EXIF 框对位按显示宽度 60 检查，而不是存储宽度 80', !!exifReadRow && exifReadRow.problems.some(p => /超出图片范围/.test(p)), JSON.stringify(exifReadRow));
fs.writeFileSync(ledger, beforeAudit);

const normal = create('10,10,20,20');
A('正常像素框接受', normal.code === 0, (normal.err + normal.out).trim());
const j2 = JSON.parse(fs.readFileSync(ledger, 'utf8').replace(/^\uFEFF/, ''));
A('正常像素框逐值保留', JSON.stringify(j2.items[j2.items.length - 1].box) === '[10,10,20,20]', j2.items[j2.items.length - 1].box);

const edge = create('60,40,22,22');
A('正常图片边界 +2px 容差范围内接受（80x60 图）', edge.code === 0, (edge.err + edge.out).trim());
const edgeRejectBefore = bytes(ledger);
const edgeReject = create('61,40,22,22');
A('正常图片超出 +2px 容差即拒绝', edgeReject.code === 2 && /超出图片范围/.test(edgeReject.err + edgeReject.out),
  (edgeReject.err + edgeReject.out).trim());
A('拒绝边界外框时台账字节不变', edgeRejectBefore.equals(bytes(ledger)));

const exifEdge = create('38,58,24,24', exifRel);
A('EXIF=6 按显示尺寸 60x80 与 ±2px 容差接受边界框', exifEdge.code === 0, (exifEdge.err + exifEdge.out).trim());
const exifRejectBefore = bytes(ledger);
const exifReject = create('39,58,24,24', exifRel);
A('EXIF=6 的显示宽度边界外 1px ⇒ 拒绝（不能用存储宽度放行）', exifReject.code === 2 && /超出图片范围/.test(exifReject.err + exifReject.out),
  (exifReject.err + exifReject.out).trim());
A('拒绝 EXIF 显示边界外框时台账字节不变', exifRejectBefore.equals(bytes(ledger)));

console.log(`RESULT=${failed ? 'FAIL' : 'PASS'} 断言=${passed + failed} 失败=${failed}`);
process.exitCode = failed ? 1 : 0;
