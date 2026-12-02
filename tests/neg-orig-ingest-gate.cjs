#!/usr/bin/env node
/**
 * 阴性用例（2026-12-03）：**原图必须先有两个家，才许建卡**。
 *
 * 真实事故（2026-10-12 → 2026-12-02，两个月）：
 *   建卡脚本只把**裁好的单题图**写进卡目录，整页原件留在工作目录；
 *   次日（10-13 11:35）工作目录被删进回收站 ⇒ 整页母本**从未进过任何库** ⇒
 *   10 张卡在 10-16 被判「素材灭失」并豁免门禁，一路绿灯到 12-02 才从回收站捞回来。
 *   根子：入库时的原文是「找不到原图…**这不拦入库**（卡面内容已经齐了）」。
 *
 * 本用例钉住三件事：
 *   ① `_原图落库闸.mjs` 的判据**有牙齿**：缺工作家 ⇒ 红；缺保全家 ⇒ 红；
 *      两个家都在 ⇒ 绿；变异（判据改永假）⇒ 阴性对照必须红。
 *   ② `_录题入库.mjs` **行为级**：原图不在库内 ⇒ 真的 exit≠0 且**不建卡**（零写盘）。
 *   ③ `_录题入库.mjs` 原图在收件箱时 ⇒ **原图落进工作家 + 保全家**（两个家齐了才建卡）。
 *
 * 零真库依赖：全部夹具自建在 `%TEMP%`。
 * 用法：node tests\neg-orig-ingest-gate.cjs     （退出码 0=全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const E = require('./_测试环境.cjs');

let fails = 0, total = 0;
const A = (n, ok, d) => {
  total++;
  console.log(`${ok ? '[OK]  ' : '[FAIL]'} ${n}${d !== undefined ? '  → ' + String(d).slice(0, 260) : ''}`);
  if (!ok) fails++;
};
const ROOT = path.resolve(__dirname, '..');
const GATE = path.join(ROOT, 'src', 'tools', '_原图落库闸.mjs');
const GATE_SRC = fs.readFileSync(GATE, 'utf8');

/* 一张**真 JPEG**（最小合法 SOF0 头 + EOI）：裁图走 System.Drawing，读不出尺寸就裁不了。 */
const JPG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0a' +
  'HBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCABkAGQBAREA/8QAHwAAAQUBAQEBAQ' +
  'AAAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1Fh' +
  'ByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZ' +
  'WmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXG' +
  'x8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/APn+iiigD//Z', 'base64');

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

function runGate(lib, args) {
  const r = spawnSync(process.execPath, [GATE, ...args], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
    env: Object.assign({}, process.env, { CTB_DATA: lib }),
  });
  return { code: r.status == null ? -1 : r.status, out: String(r.stdout || ''), err: String(r.stderr || '') };
}
function runTool(name, args, lib) {
  const r = spawnSync(process.execPath, [E.tool(name), ...args], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    env: Object.assign({}, process.env, { CTB_DATA: lib }),
  });
  return { code: r.status == null ? -1 : r.status, out: String(r.stdout || ''), err: String(r.stderr || '') };
}
function lastLine(s) { const a = String(s).trim().split('\n'); return a[a.length - 1] || ''; }

/** 一个只有收件箱的库（外加它需要的台账骨架） */
function makeLib() {
  const lib = E.allocTempDir('gn-origgate-');
  fs.mkdirSync(path.join(lib, '_收件箱', '2026-12-03-学生甲-数学-批次1'), { recursive: true });
  fs.writeFileSync(path.join(lib, '_收件箱', '2026-12-03-学生甲-数学-批次1', 'p001.jpg'), JPG);
  fs.mkdirSync(path.join(lib, '_原图'), { recursive: true });
  fs.writeFileSync(path.join(lib, '_原图台账.json'), JSON.stringify({ version: 1, objects: {} }, null, 1));
  return lib;
}
/** 把一张图放进保全家（内容寻址） */
function putStore(lib, abs) {
  const h = sha256(fs.readFileSync(abs));
  const bucket = path.join(lib, '_原图', h.slice(0, 2));
  fs.mkdirSync(bucket, { recursive: true });
  fs.copyFileSync(abs, path.join(bucket, h + '.jpg'));
  return h;
}
/** 造一条"已确认"的任务记录 + 一份合法回传 JSON */
function stageTask(lib, { withImage = true } = {}) {
  const imgRel = '_收件箱/2026-12-03-学生甲-数学-批次1/p001.jpg';
  const sha = sha256(fs.readFileSync(path.join(lib, imgRel)));
  const taskId = 't-20261203-120000-abcdef';
  fs.mkdirSync(path.join(lib, '_录题'), { recursive: true });
  const task = {
    schema: 'glimmernote.ingest-task/v1', taskId, createdAt: '2026-12-03T12:00:00+08:00',
    recipe: { id: 'ingest-page', version: '2.1.0', fingerprint: 'deadbeef' },
    cards: [], image: { sha256: sha, rel: withImage ? imgRel : '_收件箱/没有这张图.jpg' },
    subject: '数学',
    contractDigest: 'cafe1234', taskDigest: 'aaaa', taskText: '（测试）',
    confirmedAt: '2026-12-03T12:01:00+08:00',
  };
  fs.writeFileSync(path.join(lib, '_录题', taskId + '.json'), JSON.stringify(task, null, 1), 'utf8');
  const card = {
    subject: '数学', title: '闸门用例卡', source: '第一章 第3题', sourceDate: '2026-12-03',
    questionText: '1+1=____', studentAnswer: '3', answer: '2',
    answerSource: '独立判卷', answerSourceNote: '独立验算', teacherAnswer: '',
    causeCode: 'L1', causeNote: '计算错误', kpoints: ['有理数'], difficulty: '易',
    hasFigure: false, confidence: 'high', sourceImageSha256: sha, notes: '',
    bbox: [0.02, 0.29, 0.96, 0.08], answerMode: 'blank', answerSlots: ['2'],
  };
  const cardsFile = path.join(E.allocTempDir('gn-origgate-cards-'), 'cards.json');
  fs.writeFileSync(cardsFile, JSON.stringify({
    envelope: { schema: 'glimmernote.ingest-result/v1', taskId, imageSha256: sha },
    result: { pageSummary: { totalQuestions: 1, markedWrong: 1, unmarked: 0 }, cards: [card], skipped: [] },
  }, null, 1), 'utf8');
  return { taskId, cardsFile, sha, imgRel };
}
function readIdx(lib) {
  return JSON.parse(fs.readFileSync(path.join(lib, '学生甲', '_索引.json'), 'utf8').replace(/^\uFEFF/, ''));
}

console.log('仓库：' + ROOT + '\n');

/* ═════════ A · 闸门本体的判据 ═════════ */
console.log('═══ A · `_原图落库闸.mjs` 的判据 ═══');
{
  const lib = makeLib();
  const imgAbs = path.join(lib, '_收件箱', '2026-12-03-学生甲-数学-批次1', 'p001.jpg');
  const workRel = '学生甲/数学/原卷/2026-12-03-学生甲-数学-批次1/p001.jpg';
  const workAbs = path.join(lib, workRel);
  fs.mkdirSync(path.dirname(workAbs), { recursive: true });
  fs.copyFileSync(imgAbs, workAbs);
  putStore(lib, workAbs);

  const r = runGate(lib, ['--src', workRel, '--student', '学生甲', '--subject', '数学', '--batch', '2026-12-03-学生甲-数学-批次1']);
  A('A1 两个家都在 ⇒ exit 0', r.code === 0, 'exit=' + r.code + ' ' + lastLine(r.out + r.err));
  A('A2 输出明说"两个家都在"', /两个家都在/.test(r.out), lastLine(r.out + r.err));

  /* 缺工作家 */
  const lib2 = makeLib();
  const img2 = path.join(lib2, '_收件箱', '2026-12-03-学生甲-数学-批次1', 'p001.jpg');
  putStore(lib2, img2);
  const r2 = runGate(lib2, ['--src', '_收件箱/2026-12-03-学生甲-数学-批次1/p001.jpg', '--student', '学生甲', '--subject', '数学', '--batch', '2026-12-03-学生甲-数学-批次1']);
  A('A3 ★ 保全家有、工作家没有 ⇒ exit≠0', r2.code !== 0, 'exit=' + r2.code);
  A('A4 报错点名"工作家"', /工作家/.test(r2.out + r2.err), lastLine(r2.out + r2.err));

  /* 缺保全家 */
  const lib3 = makeLib();
  const work3 = path.join(lib3, '学生甲', '数学', '原卷', '2026-12-03-学生甲-数学-批次1', 'p001.jpg');
  fs.mkdirSync(path.dirname(work3), { recursive: true });
  fs.copyFileSync(path.join(lib3, '_收件箱', '2026-12-03-学生甲-数学-批次1', 'p001.jpg'), work3);
  const r3 = runGate(lib3, ['--src', '学生甲/数学/原卷/2026-12-03-学生甲-数学-批次1/p001.jpg', '--student', '学生甲', '--subject', '数学', '--batch', '2026-12-03-学生甲-数学-批次1']);
  A('A5 ★ 工作家有、保全家没有 ⇒ exit≠0', r3.code !== 0, 'exit=' + r3.code);
  A('A6 报错点名"保全家"', /保全家/.test(r3.out + r3.err), lastLine(r3.out + r3.err));

  /* 原图压根不在库内 */
  const lib4 = makeLib();
  const r4 = runGate(lib4, ['--src', '_收件箱/没有这张图.jpg', '--student', '学生甲', '--subject', '数学']);
  A('A7 原图不在库内 ⇒ exit≠0', r4.code !== 0, 'exit=' + r4.code);
  A('A8 报错点名"不在库内"', /不在库内/.test(r4.out + r4.err), lastLine(r4.out + r4.err));

  /* --place 只建议 */
  const lib5 = makeLib();
  const r5 = runGate(lib5, ['--src', '_收件箱/2026-12-03-学生甲-数学-批次1/p001.jpg', '--student', '学生甲', '--subject', '数学', '--place']);
  A('A9 --place ⇒ exit 0（只建议，不判红）', r5.code === 0, 'exit=' + r5.code);
  A('A10 --place 仍给出建议落点', /建议放到工作家/.test(r5.out + r5.err), lastLine(r5.out + r5.err));
}

/* ═════════ B · 变异自证：判据改永假 ⇒ 阴性对照必须红 ═════════ */
console.log('\n═══ B · 变异自证（证明 A 段判据有牙齿）═══');
{
  const lib = makeLib();
  const workRel = '学生甲/数学/原卷/2026-12-03-学生甲-数学-批次1/p001.jpg';
  const workAbs = path.join(lib, workRel);
  fs.mkdirSync(path.dirname(workAbs), { recursive: true });
  fs.copyFileSync(path.join(lib, '_收件箱', '2026-12-03-学生甲-数学-批次1', 'p001.jpg'), workAbs);
  putStore(lib, workAbs);
  const mutated = GATE_SRC.replace(
    'if (fs.existsSync(whAbs) && sha256File(whAbs) === result.sha) {',
    'if (false) {'
  );
  if (mutated === GATE_SRC) {
    A('B1 变异命中（改的是"工作家齐备"那条判据）', false, 'patch 未命中 ⇒ 判据位置变了，测试要跟着改');
  } else {
    const mutPath = path.join(lib, '_mut.mjs');
    fs.writeFileSync(mutPath, mutated);
    const r = spawnSync(process.execPath, [mutPath, '--src', workRel, '--student', '学生甲', '--subject', '数学', '--batch', '2026-12-03-学生甲-数学-批次1'], {
      cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
      env: Object.assign({}, process.env, { CTB_DATA: lib }),
    });
    A('B1 变异命中（改的是"工作家齐备"那条判据）', true);
    A('B2 ★ 变异后那个"两个家都在"的库 ⇒ 判红（判据是活的，不是恒真）', r.status !== 0, 'exit=' + r.status);
  }
}

/* ═════════ C · 行为级：原图不在库内 ⇒ 真的拒绝入库 ═════════ */
console.log('\n═══ C · 行为级：没有原图 ⇒ 拒绝入库（行为级·引擎）═══');
{
  const lib = makeLib();
  /* 建学生（空库），再喂一条**原图路径失效**的任务 */
  runTool('_建学生.mjs', ['--name', '学生甲', '--grade', '七年级', '--json'], lib);
  const { taskId, cardsFile } = stageTask(lib, { withImage: false });
  const before = fs.existsSync(path.join(lib, '学生甲', '数学'));
  const r = runTool('_录题入库.mjs', ['入库', taskId, '--file', cardsFile, '--student', '学生甲', '--subject', '数学'], lib);
  A('C1 ★ 原图不在库内 ⇒ 入库 exit≠0（修前：只打一句警告就照入）', r.code !== 0, 'exit=' + r.code + ' ' + lastLine(r.out + r.err));
  A('C2 报错点名"找不到原图"', /找不到原图/.test(r.out + r.err), lastLine(r.out + r.err));
  A('C3 报错说清"拒绝入库"', /拒绝入库/.test(r.out + r.err), lastLine(r.out + r.err));
  const after = fs.existsSync(path.join(lib, '学生甲', '数学'));
  A('C4 ★ 没建卡（学科目录都没长出来 ⇒ 零写盘）', !after && !before, 'before=' + before + ' after=' + after);
  let idxExists = false, cardCount = -1;
  try { const ix = readIdx(lib); idxExists = true; cardCount = ((ix.subjects['数学'] || {}).items || []).length; } catch { }
  A('C5 索引里没有多出卡', cardCount === 0 || cardCount === -1, 'cards=' + cardCount + ' idxExists=' + idxExists);
}

/* ═════════ D · 行为级：原图在收件箱 ⇒ 落进工作家 + 保全家 ═════════ */
console.log('\n═══ D · 行为级：入库时原图自动落两个家 ═══');
{
  const lib = makeLib();
  runTool('_建学生.mjs', ['--name', '学生甲', '--grade', '七年级', '--json'], lib);
  const { taskId, cardsFile, imgRel } = stageTask(lib, { withImage: true });
  const r = runTool('_录题入库.mjs', ['入库', taskId, '--file', cardsFile, '--student', '学生甲', '--subject', '数学'], lib);
  A('D1 原图在收件箱时入库成功', r.code === 0, 'exit=' + r.code + ' ' + lastLine(r.out + r.err));
  A('D2 输出说"原图已落工作家"', /已落工作家/.test(r.out + r.err), lastLine(r.out + r.err));
  A('D3 输出说"原图已进保全家"', /已进保全家/.test(r.out + r.err), lastLine(r.out + r.err));

  const workRel = '学生甲/数学/原卷/2026-12-03-学生甲-数学-批次1/p001.jpg';
  A('D4 ★ 工作家真的有这份字节', fs.existsSync(path.join(lib, workRel)), workRel);

  const sha = sha256(fs.readFileSync(path.join(lib, '_收件箱', '2026-12-03-学生甲-数学-批次1', 'p001.jpg')));
  const storeAbs = path.join(lib, '_原图', sha.slice(0, 2), sha + '.jpg');
  A('D5 ★ 保全家真的有这份字节（内容寻址）', fs.existsSync(storeAbs), storeAbs);

  /* 台账里这张卡的 page 应指向工作家那份 */
  const ledPath = path.join(lib, '_原卷台账.json');
  let page = null;
  try {
    const led = JSON.parse(fs.readFileSync(ledPath, 'utf8').replace(/^\uFEFF/, ''));
    const c = Object.values(led.cards || {}).find(x => x.key === '学生甲|M0001');
    if (c) page = c.page;
  } catch { }
  A('D6 台账里这张卡的 page 指向工作家', page === workRel, 'page=' + page);

  /* 数据区门禁必须全绿 */
  const g = runTool('_数据区门禁.mjs', [], lib);
  A('D7 ★ 入库产物过数据区门禁 exit 0', g.code === 0, 'exit=' + g.code + ' ' + (g.out + g.err).replace(/\s+/g, ' ').slice(0, 260));
}

console.log(`\nRESULT=${fails ? 'FAIL(' + fails + ')' : 'PASS'} 断言=${total} 失败=${fails}`);
process.exit(fails ? 1 : 0);
