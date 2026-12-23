#!/usr/bin/env node
/**
 * 题图同题门禁（_题图同题.mjs）回归。
 *
 * M0159 事故根因：旧门禁只查「图存在/非空白/框在页内」，不查「图是卡面这道题」。
 * 新门禁把人工/OCR 同题核验写成带 hash 的证据：
 *   imgSha（当前截图）、qSha（当前题干）、loc（整页+台账红框+裁图框）任一变化即失效。
 * 本用例全部在 %TEMP% 合成库上跑真实 CLI；不读用户真库、不依赖 OCR/浏览器/网络。
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TOOL = path.join(ROOT, 'src', 'tools', '_题图同题.mjs');
const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-sameq-gate-'));
const LIB = path.join(BASE, 'lib');
let pass = 0, fail = 0;
const A = (name, ok, detail) => { console.log(`${ok ? '[OK]   ' : '[FAIL] '}${name}${detail ? '  → ' + detail : ''}`); ok ? pass++ : fail++; };
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const put = (file, obj) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(obj, null, 1) + '\n', 'utf8'); };
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const env = { ...process.env, CTB_DATA: LIB };
function run(args, { expect = 0 } = {}) {
  const r = spawnSync(process.execPath, [TOOL, ...args], { encoding: 'utf8', env, timeout: 30000 });
  let json = null;
  try { json = JSON.parse(String(r.stdout || '').trim().split(/\r?\n/).pop()); } catch { }
  if (expect !== null && r.status !== expect) throw new Error(`exit ${r.status} (want ${expect}) args=${args.join(' ')}\n${r.stdout}\n${r.stderr}`);
  return { code: r.status, out: r.stdout || '', err: r.stderr || '', json };
}
const gate = opts => run(['门禁', '--json', ...(opts || [])], { expect: null });

function makeCard(key, id) {
  const student = key.split('|')[0];
  const dirRel = `${student}/数学/${id}-合成题`;
  const dir = path.join(LIB, dirRel);
  fs.mkdirSync(path.join(dir, '原卷'), { recursive: true });
  const pageRel = `${dirRel}/原卷/页.png`;
  fs.writeFileSync(path.join(LIB, pageRel), Buffer.from('synthetic-page-' + id));
  fs.writeFileSync(path.join(dir, '原卷截图.jpg'), Buffer.from('synthetic-shot-' + id + '-v1'));
  fs.writeFileSync(path.join(dir, '题干.html'), '<div class="stem"><p>计算 1+1。</p></div>\n');
  put(path.join(dir, '_裁图记录.json'), { src: pageRel, out: '原卷截图.jpg', normBox: [0.1, 0.2, 0.8, 0.3], srcPx: { w: 100, h: 100 } });
  return { key, student, id, dirRel, dir, pageRel };
}

function setup() {
  fs.mkdirSync(path.join(LIB, '学生甲', '数学'), { recursive: true });
  fs.mkdirSync(path.join(LIB, '学生乙', '数学'), { recursive: true });
  const a = makeCard('学生甲|M0001', 'M0001');
  const b = makeCard('学生甲|M0002', 'M0002');
  const c = makeCard('学生乙|M0001', 'M0001');
  put(path.join(LIB, '学生甲', '_索引.json'), { student: '学生甲', subjects: { 数学: { items: [
    { id: 'M0001', dir: a.dirRel.split('/').pop(), status: '在册', question: '计算 1+1。' },
    { id: 'M0002', dir: b.dirRel.split('/').pop(), status: '在册', question: '计算 2+2。' },
  ] } } });
  put(path.join(LIB, '学生乙', '_索引.json'), { student: '学生乙', subjects: { 数学: { items: [
    { id: 'M0001', dir: c.dirRel.split('/').pop(), status: '在册', question: '计算 3+3。' },
  ] } } });
  put(path.join(LIB, '_原卷台账.json'), { version: 1, cards: {
    [a.key]: { key: a.key, page: a.pageRel, box: [0.1, 0.2, 0.8, 0.3] },
    [b.key]: { key: b.key, page: b.pageRel, box: [0.1, 0.2, 0.8, 0.3] },
    [c.key]: { key: c.key, page: c.pageRel, box: [0.1, 0.2, 0.8, 0.3] },
  } });
  return { a, b, c };
}
function importEntries(entries, expect = 0) {
  const file = path.join(BASE, 'import-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.json');
  put(file, entries);
  return run(['导入', '--from', file], { expect });
}
function resetLedger(cards) {
  return importEntries([
    { key: cards.a.key, status: 'verified', evidence: '合成夹具：回原页目视同题 + OCR 关键词命中' },
    { key: cards.b.key, status: 'text_match', evidence: '合成夹具：题干文本在截图内命中' },
    { key: cards.c.key, status: 'text_in_box', evidence: '合成夹具：c 卡题干文本在框内命中' },
  ]);
}

try {
  const cards = setup();

  // 1) 没有核验台账：不能静默通过
  let r = gate();
  A('缺核验台账时门禁拒绝（fail-closed）', r.code === 1 && r.json && r.json.ok === false && r.json.problems.some(p => /缺失/.test(p)), r.out);

  // 2) 首次导入
  r = resetLedger(cards);
  A('首次导入 3 条同题核验成功', r.code === 0 && /导入 3 条/.test(r.out), r.out.trim());
  r = gate();
  A('合法核验：3/3 通过且 exit 0', r.code === 0 && r.json.ok === true && r.json.checked === 3 && r.json.passed === 3, r.out);
  r = run(['状态', '--json']);
  A('状态命令汇总与门禁一致', r.code === 0 && r.json.passed === 3 && r.json.total === 3, r.out);

  // 3) 截图改变 ⇒ imgSha 失效
  const shot = path.join(cards.a.dir, '原卷截图.jpg');
  const shotV1 = fs.readFileSync(shot);
  fs.writeFileSync(shot, Buffer.from('synthetic-shot-M0001-v2'));
  r = gate();
  A('换截图后旧核验失效（imgSha）', r.code === 1 && r.json.problems.some(p => p.startsWith('学生甲|M0001') && /原卷截图已变/.test(p)), r.out);
  fs.writeFileSync(shot, shotV1);

  // 4) 题干改变 ⇒ qSha 失效
  const idxFile = path.join(LIB, '学生甲', '_索引.json');
  const idxV1 = read(idxFile);
  const idxV2 = JSON.parse(JSON.stringify(idxV1));
  idxV2.subjects.数学.items[0].question = '计算 1+2。';
  put(idxFile, idxV2);
  r = gate();
  A('改题干后旧核验失效（qSha）', r.code === 1 && r.json.problems.some(p => p.startsWith('学生甲|M0001') && /题干已变/.test(p)), r.out);
  put(idxFile, idxV1);

  // 5) 原卷台账红框改变 ⇒ loc 失效
  const origFile = path.join(LIB, '_原卷台账.json');
  const origV1 = read(origFile);
  const origV2 = JSON.parse(JSON.stringify(origV1));
  origV2.cards['学生甲|M0001'].box = [0.1, 0.19, 0.8, 0.3];
  put(origFile, origV2);
  r = gate();
  A('改台账红框后旧核验失效（loc）', r.code === 1 && r.json.problems.some(p => p.startsWith('学生甲|M0001') && /红框|位置|已变/.test(p)), r.out);
  put(origFile, origV1);

  // 6) 裁图记录侧框改变 ⇒ loc 失效
  const sideFile = path.join(cards.b.dir, '_裁图记录.json');
  const sideV1 = read(sideFile);
  const sideV2 = JSON.parse(JSON.stringify(sideV1));
  sideV2.normBox = [0.1, 0.21, 0.8, 0.3];
  put(sideFile, sideV2);
  r = gate();
  A('改裁图记录 normBox 后旧核验失效（loc）', r.code === 1 && r.json.problems.some(p => p.startsWith('学生甲|M0002') && /已变/.test(p)), r.out);
  put(sideFile, sideV1);

  // 7) 原卷台账 page 改变 ⇒ loc 失效
  const origV3 = JSON.parse(JSON.stringify(origV1));
  origV3.cards['学生乙|M0001'].page = '学生乙/数学/另一页.png';
  put(origFile, origV3);
  r = gate();
  A('改台账 page 后旧核验失效（loc）', r.code === 1 && r.json.problems.some(p => p.startsWith('学生乙|M0001') && /已变/.test(p)), r.out);
  put(origFile, origV1);

  // 8) 核验记录本身：状态、证据、缺项均拒绝
  const ledFile = path.join(LIB, '_工具', '题图核对.json');
  const ledV1 = read(ledFile);
  const ledBadStatus = JSON.parse(JSON.stringify(ledV1));
  ledBadStatus.entries['学生甲|M0001'].status = 'unresolved_evidence';
  put(ledFile, ledBadStatus);
  r = gate();
  A('核对状态 unresolved 必须拒绝', r.code === 1 && r.json.problems.some(p => /题图同题状态=unresolved_evidence/.test(p)), r.out);
  const ledNoEvidence = JSON.parse(JSON.stringify(ledV1));
  ledNoEvidence.entries['学生甲|M0001'].evidence = '';
  put(ledFile, ledNoEvidence);
  r = gate();
  A('核对记录缺 evidence 必须拒绝', r.code === 1 && r.json.problems.some(p => /缺同题证据/.test(p)), r.out);
  const ledNoEntry = JSON.parse(JSON.stringify(ledV1));
  delete ledNoEntry.entries['学生甲|M0001'];
  put(ledFile, ledNoEntry);
  r = gate();
  A('缺逐卡核验记录必须拒绝', r.code === 1 && r.json.problems.some(p => /未核验/.test(p)), r.out);
  put(ledFile, ledV1);

  // 9) 登记/导入校验 & 单卡重新登记
  r = run(['登记', '--key', '学生甲|M0001', '--status', 'verified', '--evidence', '单卡重新核验：目视与题干一致'], { expect: 0 });
  A('单卡重新登记成功', r.code === 0 && /登记 1 条/.test(r.out), r.out.trim());
  r = gate();
  A('重新登记后门禁恢复通过', r.code === 0 && r.json.passed === 3, r.out);
  r = run(['登记', '--key', '学生甲|M0001', '--status', 'verified', '--evidence', ''], { expect: 1 });
  A('登记缺 evidence 被拒绝', r.code === 1 && /缺 evidence/.test(r.err), r.err.trim());
  r = run(['登记', '--key', '学生甲|M9999', '--status', 'verified', '--evidence', 'x'], { expect: 1 });
  A('登记不存在的卡被拒绝', r.code === 1 && /无此卡/.test(r.err), r.err.trim());
  r = importEntries([{ key: '学生甲|M0001', status: 'unresolved_hard', evidence: 'x' }], 1);
  A('导入非法状态被拒绝且不写盘', r.code === 1 && /非法 status/.test(r.err), r.err.trim());

  // 10) 学生筛选/空集
  r = gate(['--student', '不存在']);
  A('筛选命中 0 张不算通过', r.code === 1 && r.json.problems.some(p => /空集/.test(p)), r.out);
  r = gate(['--student', '不存在', '--allow-empty']);
  A('显式 --allow-empty 允许空集（仍须有核验台账）', r.code === 0 && r.json.checked === 0, r.out);

  console.log(`RESULT=${fail ? 'FAIL' : 'PASS'} 断言=${pass + fail} 通过=${pass} 失败=${fail}`);
  process.exitCode = fail ? 1 : 0;
} catch (e) {
  console.error(e.stack || e);
  console.log(`RESULT=FAIL 断言=${pass + fail} 通过=${pass} 失败=${fail + 1}`);
  process.exitCode = 1;
} finally {
  try { fs.rmSync(BASE, { recursive: true, force: true }); } catch { }
}
