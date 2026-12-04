#!/usr/bin/env node
/**
 * 阴性用例（2026-12-04）：**撤销错指**（`回填 --retract-page`）的三条纪律。
 *
 * 背景：逐卡复核实测出一类新问题 —— 一批卡的 `page` **指向的整页与它们的裁图毫无关系**
 *   （裁图出自另一份拍照材料，page 指着另一张卷子）。
 *   **错指比缺更坏**：缺整页会进「未定位」被门禁报红；错指则**门禁全绿、灯箱里显示别的题**。
 *   ⇒ 新增 `回填 --retract-page`（撤销错指），但撤销是**降低信息量**，必须机械可判。
 *
 * 本用例守：
 *   ① **必须给依据**：不给 `--retract-note` ⇒ 拒绝（不许空口声明）。
 *   ② **机械复核**：裁图与该整页**尺寸/形状对得上** ⇒ 拒绝撤销（不许把对的框拆了）。
 *   ③ **`--dry` 不写盘**：`回填` 以前无视 `--dry`（真写了盘）⇒ 现在必须不写。
 *
 * 零真库依赖：夹具自建在 %TEMP%。
 * 用法：node tests\neg-retract-page.cjs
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
const TOOL = path.join(ROOT, 'src', 'tools', '_原卷台账.mjs');

/* 造一张**真 JPEG**（运行时用 .NET 画，本仓 .gitignore 明令影像不进 fixtures） */
function makeJpg(dest, w, h) {
  const ps = [
    'param([string]$Out,[int]$W,[int]$H)',
    '$ErrorActionPreference=\'Stop\'',
    'Add-Type -AssemblyName System.Drawing',
    '$bmp = New-Object System.Drawing.Bitmap($W,$H)',
    '$g = [System.Drawing.Graphics]::FromImage($bmp)',
    '$g.Clear([System.Drawing.Color]::White)',
    '$font = New-Object System.Drawing.Font("Arial", 14)',
    '$g.DrawString("Q1 2+3=____ answer", $font, [System.Drawing.Brushes]::Black, 10, 20)',
    '$g.DrawString("Q2 5*6=____ answer", $font, [System.Drawing.Brushes]::Black, 10, 120)',
    '$g.Dispose()',
    '$bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Jpeg)',
    '$bmp.Dispose()',
  ].join("\r\n");
  const tmp = path.join(os.tmpdir(), 'gn-retract-fix-' + process.pid + '-' + Date.now() + '.ps1');
  try {
    fs.writeFileSync(tmp, '﻿' + ps, 'utf8');
    const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tmp,
      '-Out', dest, '-W', String(w), '-H', String(h)], { encoding: 'utf8', stdio: 'pipe' });
    if (r.status !== 0 || !fs.existsSync(dest)) throw new Error('造夹具图失败');
  } finally {
    try { fs.unlinkSync(tmp); } catch { }
  }
  return dest;
}

/**
 * 造一个最小库。
 * @param {number} pageW page 宽（像素）
 * @param {number} pageH page 高
 * @param {number} cropW 裁图宽
 * @param {number} cropH 裁图高
 */
function makeLib(pageW, pageH, cropW, cropH) {
  const lib = E.allocTempDir('gn-retract-');
  const pageRel = '学生甲/数学/原卷/2026-12-04-学生甲-数学-批次1/p001.jpg';
  const cardDir = '学生甲/数学/M0001-测试题';
  fs.mkdirSync(path.join(lib, '学生甲', '数学', '原卷', '2026-12-04-学生甲-数学-批次1'), { recursive: true });
  fs.mkdirSync(path.join(lib, '学生甲', '数学', 'M0001-测试题'), { recursive: true });
  makeJpg(path.join(lib, pageRel.replace(/\//g, path.sep)), pageW, pageH);
  makeJpg(path.join(lib, cardDir.replace(/\//g, path.sep), '原卷截图.jpg'), cropW, cropH);
  const led = {
    version: 1, generatedAt: new Date().toISOString(),
    cards: {
      '学生甲|M0001': {
        key: '学生甲|M0001', student: '学生甲', subject: '数学', cardDir,
        source: '测试卷 · 第1题', page: pageRel, box: [0.1, 0.1, 0.5, 0.5],
        by: '测试', need: false, note: '',
      },
    },
  };
  fs.writeFileSync(path.join(lib, '_原卷台账.json'), JSON.stringify(led, null, 1), 'utf8');
  /* 索引也要有：`_原卷台账.mjs 门禁` 靠索引认卡 ——
     没有索引时门禁会报「空真：扫到索引文件 0 个…门禁没有任何被检查的对象」，
     那是门禁**拒绝空过**，不是"通过" ⇒ 夹具必须把索引一起造出来。 */
  fs.writeFileSync(path.join(lib, '学生甲', '_索引.json'), JSON.stringify({
    student: '学生甲', grade: '七年级',
    subjects: { 数学: { items: [{ id: 'M0001', dir: 'M0001-测试题', source: '测试卷 · 第1题' }] } },
  }, null, 1), 'utf8');
  return lib;
}

function run(lib, args) {
  const r = spawnSync(process.execPath, [TOOL, ...args], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
    env: Object.assign({}, process.env, { CTB_DATA: lib }),
  });
  return { code: r.status, out: String(r.stdout || ''), err: String(r.stderr || '') };
}
function ledgerSha(lib) {
  return require('crypto').createHash('sha256')
    .update(fs.readFileSync(path.join(lib, '_原卷台账.json'))).digest('hex');
}

console.log('仓库：' + ROOT + '\n');

/* ═════════ A · 不给依据 ⇒ 拒绝 ═════════ */
console.log('\n═══ A · 撤销必须给依据 ═══');
{
  const lib = makeLib(2000, 1400, 1200, 300);
  const before = ledgerSha(lib);
  const r = run(lib, ['回填', '--key', '学生甲|M0001', '--retract-page']);
  A('A1 不给 --retract-note ⇒ exit≠0', r.code !== 0, 'exit=' + r.code);
  A('A2 报错说清"必须给依据"', /retract-note/.test(r.out + r.err), (r.out + r.err).split('\n')[0]);
  A('A3 台账未被改动', ledgerSha(lib) === before);
}

/* ═════════ B · 机械复核：形状对得上 ⇒ 拒绝撤销 ═════════ */
console.log('\n═══ B · 裁图与整页对得上 ⇒ 不许撤销 ═══');
{
  /* 裁图 1200×300 装在 2000×1400 的整页里 ⇒ 形状对得上 ⇒ 不能撤 */
  const lib = makeLib(2000, 1400, 1200, 300);
  const before = ledgerSha(lib);
  const r = run(lib, ['回填', '--key', '学生甲|M0001', '--retract-page',
    '--retract-note', '测试：这张其实对得上', '--dry']);
  A('B1 形状对得上 ⇒ exit≠0', r.code !== 0, 'exit=' + r.code + ' ' + (r.out + r.err).split('\n')[0].slice(0, 100));
  A('B2 报错说"不足以认定指错"', /不足以认定|对得上/.test(r.out + r.err), (r.out + r.err).split('\n')[0].slice(0, 140));
  A('B3 台账未被改动', ledgerSha(lib) === before);
}

/* ═════════ C · 机械复核：裁图比整页还大 ⇒ 允许撤销 ═════════ */
console.log('\n═══ C · 裁图比整页还大 ⇒ 判定错指，可撤销 ═══');
{
  /* 裁图 2400×600 装不进 2000×1400 的整页（宽超了）⇒ 不可能出自它 */
  const lib = makeLib(2000, 1400, 2400, 600);
  const before = ledgerSha(lib);
  const r = run(lib, ['回填', '--key', '学生甲|M0001', '--retract-page',
    '--retract-note', '测试：裁图比整页还宽，不可能出自它', '--dry']);
  A('C1 复核通过 ⇒ 预演 exit 0', r.code === 0, 'exit=' + r.code + ' ' + (r.out + r.err).split('\n')[0].slice(0, 100));
  A('C2 ★ --dry 没写盘', ledgerSha(lib) === before, 'sha 前=' + before.slice(0, 12) + ' 后=' + ledgerSha(lib).slice(0, 12));
  A('C3 输出明说"未写"', /未写/.test(r.out + r.err), (r.out + r.err).split('\n')[0].slice(0, 120));
}

/* ═════════ D · 真撤销：page/box 清空 + 显式进未定位 ═════════ */
console.log('\n═══ D · 真撤销 ═══');
{
  const lib = makeLib(2000, 1400, 2400, 600);
  const r = run(lib, ['回填', '--key', '学生甲|M0001', '--retract-page',
    '--retract-note', '测试：裁图比整页还宽，不可能出自它']);
  A('D1 撤销 exit 0', r.code === 0, 'exit=' + r.code + ' ' + (r.out + r.err).split('\n')[0].slice(0, 120));
  const led = JSON.parse(fs.readFileSync(path.join(lib, '_原卷台账.json'), 'utf8'));
  const c = led.cards['学生甲|M0001'];
  A('D2 page 已清空', !c.page, JSON.stringify(c.page));
  A('D3 box 已清空', !c.box, JSON.stringify(c.box));
  A('D4 留下 retractedFrom（可追回原指向）', c.retractedFrom === '学生甲/数学/原卷/2026-12-04-学生甲-数学-批次1/p001.jpg', String(c.retractedFrom));
  A('D5 标记 need（进未定位）', c.need === true, String(c.need));
  /* 门禁必须把它报出来（不许静默） */
  const g = run(lib, ['门禁']);
  A('D6 ★ 门禁显式报出"未定位 1"', /未定位 1/.test(g.out + g.err), (g.out + g.err).split('\n').filter(l => /未定位/.test(l)).slice(0, 1)[0]);
}

console.log(`\nRESULT=${fails ? 'FAIL(' + fails + ')' : 'PASS'} 断言=${total} 失败=${fails}`);
process.exit(fails ? 1 : 0);
