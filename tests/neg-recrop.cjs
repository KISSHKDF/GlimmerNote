#!/usr/bin/env node
/**
 * 阴性用例（2026-12-03）：**原卷重裁**工具的三条纪律。
 *
 * 背景：2026-12-03 的逐卡独立复核定位，把一批卡的 (page, box) 改对了，
 *   但卡目录里的 `原卷截图.jpg`（证据图）还是老的那张 ⇒ 灯箱里点开仍然是错的框。
 *   ⇒ 新增 `src/tools/_原卷重裁.mjs`：按台账的 (page, box) 重裁证据图并同步 sidecar。
 *
 * 本用例守三件事（都出过真事故）：
 *   ① **框对了，图也得跟着对**：重裁后 `原卷截图.jpg` 必须真的变了，
 *      且 `_裁图记录.json` 的 normBox/cropPx/srcPx 与台账一致（溯源链只认它）。
 *   ② **框错 ⇒ 不许写盘**：台账的框指向空白时，重裁必须**拒绝并还原旧图**
 *      （不能拿一张空白图覆盖掉原来那张还能看的）。
 *   ③ **不留垃圾**：重裁**不得**在卡目录里留下 `*.bak-*` 备份
 *      （2026-12-03 实测：一次重裁 171 张就在卡目录里留下 255 个 `.bak-`
 *        ⇒ 数据区门禁 G7「库内任何位置不留 *.bak-*」直接判红）。
 *
 * 零真库依赖：夹具自建在 %TEMP%。
 * 用法：node tests\neg-recrop.cjs
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const E = require('./_测试环境.cjs');

let fails = 0, total = 0;
const A = (n, ok, d) => {
  total++;
  console.log(`${ok ? '[OK]  ' : '[FAIL]'} ${n}${d !== undefined ? '  → ' + String(d).slice(0, 220) : ''}`);
  if (!ok) fails++;
};
const ROOT = path.resolve(__dirname, '..');
const TOOL = path.join(ROOT, 'src', 'tools', '_原卷重裁.mjs');

/* 夹具图在**运行时用 .NET 自己画**一张（System.Drawing ⇒ 同一套解码器，天然合法）。
   ⚠ 为什么不用现成的 JPEG 字节块：
     ① 本仓 `.gitignore` 明令**影像不进 fixtures**（jpg / png 一律忽略）⇒
        内联 base64 也会让新克隆的机器缺素材；
     ② 之前内联过一段"最小 SOF0 头"当 JPEG —— 那是**坏字节**
        （System.Drawing 报 "Bogus marker length" ⇒ 裁图脚本读不出尺寸）。
   ⇒ 运行时画一张 320×240 白底黑字图（两道题），大小 ~3KB，不入库。 */
function makeFixtureJpg(dest) {
  const ps = [
    'param([string]$Out)',
    '$ErrorActionPreference=\'Stop\'',
    'Add-Type -AssemblyName System.Drawing',
    '$bmp = New-Object System.Drawing.Bitmap(320,240)',
    '$g = [System.Drawing.Graphics]::FromImage($bmp)',
    '$g.Clear([System.Drawing.Color]::White)',
    '$font = New-Object System.Drawing.Font("Arial", 18)',
    '$g.DrawString("Q1 2+3=____ answer", $font, [System.Drawing.Brushes]::Black, 20, 40)',
    '$g.DrawString("Q2 5*6=____ answer", $font, [System.Drawing.Brushes]::Black, 20, 120)',
    '$g.Dispose()',
    '$bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Jpeg)',
    '$bmp.Dispose()',
  ].join("\r\n");
  const tmp = path.join(os.tmpdir(), 'gn-recrop-fix-' + process.pid + '-' + Date.now() + '.ps1');
  try {
    fs.writeFileSync(tmp, '﻿' + ps, 'utf8');   /* BOM：PS 5.1 无 BOM 会按 GBK 解码 */
    const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tmp, '-Out', dest],
      { encoding: 'utf8', stdio: 'pipe' });
    if (r.status !== 0 || !fs.existsSync(dest)) {
      throw new Error('造夹具图失败：' + String(r.stderr || '').slice(0, 200));
    }
  } finally {
    try { fs.unlinkSync(tmp); } catch { }
  }
  return dest;
}

function run(lib, args) {
  const r = spawnSync(process.execPath, [TOOL, ...args], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
    env: Object.assign({}, process.env, { CTB_DATA: lib }),
  });
  return { code: r.status, out: String(r.stdout || ''), err: String(r.stderr || '') };
}

/** 造一个最小库：一张整页 + 一张卡（旧裁图）+ 台账 */
function makeLib(box, jpgPath) {
  const lib = E.allocTempDir('gn-recrop-');
  const pageRel = '学生甲/数学/原卷/2026-12-03-学生甲-数学-批次1/p001.jpg';
  const cardDir = '学生甲/数学/M0001-测试题';
  fs.mkdirSync(path.join(lib, '学生甲', '数学', '原卷', '2026-12-03-学生甲-数学-批次1'), { recursive: true });
  fs.mkdirSync(path.join(lib, '学生甲', '数学', 'M0001-测试题'), { recursive: true });
  fs.writeFileSync(path.join(lib, pageRel.replace(/\//g, path.sep)), fs.readFileSync(jpgPath));
  const cropAbs = path.join(lib, cardDir.replace(/\//g, path.sep), '原卷截图.jpg');
  /* 旧图用**另一份**字节（不能与整页同字节）：
     否则裁出来的 50×50 与旧图逐字节相同 ⇒ A2「图真的变了」会假红。 */
  fs.writeFileSync(cropAbs, Buffer.concat([fs.readFileSync(jpgPath), Buffer.from([0x00, 0x01, 0x02, 0x03])]));
  const led = {
    version: 1, generatedAt: new Date().toISOString(),
    cards: {
      '学生甲|M0001': {
        key: '学生甲|M0001', student: '学生甲', subject: '数学', cardDir,
        source: '测试卷 · 第1题', page: pageRel, box: box, by: '测试', need: false, note: '',
      },
    },
  };
  fs.writeFileSync(path.join(lib, '_原卷台账.json'), JSON.stringify(led, null, 1), 'utf8');
  return { lib, cropAbs, cardDir };
}

console.log('仓库：' + ROOT + '\n');

/* 夹具图（运行时画一张，不进仓库） */
const jpgPath = path.join(E.allocTempDir('gn-recrop-fix-'), '夹具.jpg');
makeFixtureJpg(jpgPath);

/* ═════════ A · 正常重裁：图变了 + sidecar 对得上 ═════════ */
console.log('\n═══ A · 正常重裁：证据图跟着框一起变 ═══');
{
  const { lib, cropAbs, cardDir } = makeLib([0.1, 0.1, 0.5, 0.5], jpgPath);
  const before = fs.readFileSync(cropAbs);
  const r = run(lib, ['--key', '学生甲|M0001']);
  A('A1 重裁 exit 0', r.code === 0, 'exit=' + r.code + ' ' + (r.out + r.err).slice(0, 200));
  const after = fs.readFileSync(cropAbs);
  A('A2 ★ 证据图真的变了（不是"跑了个寂寞"）', !before.equals(after),
    'before=' + before.length + 'B after=' + after.length + 'B');
  const sidecar = path.join(lib, cardDir.replace(/\//g, path.sep), '_裁图记录.json');
  A('A3 sidecar 写出来了', fs.existsSync(sidecar), sidecar);
  if (fs.existsSync(sidecar)) {
    const rec = JSON.parse(fs.readFileSync(sidecar, 'utf8'));
    A('A4 sidecar 的 src 指向整页', /原卷/.test(String(rec.src)), String(rec.src));
    A('A5 sidecar 的 normBox 与台账一致',
      Array.isArray(rec.normBox) && rec.normBox.length === 4 &&
      Math.abs(rec.normBox[0] - 0.1) < 1e-6 && Math.abs(rec.normBox[2] - 0.5) < 1e-6,
      JSON.stringify(rec.normBox));
    A('A6 sidecar 有 cropPx/srcPx（溯源链要靠它们核对尺寸）',
      Array.isArray(rec.cropPx) && rec.cropPx.length === 2 && rec.srcPx && rec.srcPx.w > 0,
      JSON.stringify({ cropPx: rec.cropPx, srcPx: rec.srcPx }));
  }
}

/* ═════════ B · 框错（指向空白）⇒ 拒绝并还原 ═════════ */
console.log('\n═══ B · 框错 ⇒ 拒绝写盘并还原旧图 ═══');
{
  /* 框指向整页最角落（几乎全是白）⇒ 空白检测应当拦下 */
  const { lib, cropAbs } = makeLib([0.96, 0.96, 0.02, 0.02], jpgPath);
  const before = fs.readFileSync(cropAbs);
  const r = run(lib, ['--key', '学生甲|M0001']);
  const after = fs.existsSync(cropAbs) ? fs.readFileSync(cropAbs) : null;
  A('B1 框错时 exit≠0 或明确报空白', r.code !== 0 || /空白/.test(r.out + r.err),
    'exit=' + r.code + ' ' + (r.out + r.err).split('\n').filter(Boolean).slice(-1)[0]);
  A('B2 ★ 旧图没被空白图覆盖（要么没写，要么还原了）',
    after === null || before.equals(after),
    'before=' + before.length + 'B after=' + (after ? after.length : 'null') + 'B');
}

/* ═════════ C · 不留垃圾：卡目录里不得出现 *.bak-* ═════════ */
console.log('\n═══ C · 不留垃圾（2026-12-03 实测踩到：255 个 .bak- ⇒ G7 判红）═══');
{
  const { lib } = makeLib([0.1, 0.1, 0.5, 0.5], jpgPath);
  run(lib, ['--key', '学生甲|M0001']);
  const baks = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.bak-/i.test(e.name)) baks.push(p);
    }
  };
  walk(lib);
  A('C1 ★ 库内没有 .bak-* 备份文件', baks.length === 0, baks.slice(0, 3).join(' | '));
  const tmpBaks = fs.existsSync(os.tmpdir())
    ? fs.readdirSync(os.tmpdir()).filter(n => /^gn-recrop-bak-/.test(n)) : [];
  A('C2 临时备份目录用完即删', tmpBaks.length === 0, tmpBaks.slice(0, 3).join(' | '));
}

console.log(`\nRESULT=${fails ? 'FAIL(' + fails + ')' : 'PASS'} 断言=${total} 失败=${fails}`);
process.exit(fails ? 1 : 0);
