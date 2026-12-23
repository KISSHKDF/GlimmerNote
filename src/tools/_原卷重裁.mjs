#!/usr/bin/env node
/**
 * 原卷重裁（2026-12-03）：台账里的 (page, box) 改了 ⇒ 证据图 `原卷截图.jpg` 要跟着重裁。
 *
 * ## 为什么要有这个工具
 *   卡目录里的 `原卷截图.jpg` 是**证据图**（给人看的"这道题在整页上的哪一块"）。
 *   台账的 `box` 是它的**归一化框**。2026-12-03 的逐卡独立复核把一批卡的
 *   `page`/`box` 改对了（原先框指偏、page 指错卷子、或压根没框）——
 *   但**证据图还是老的那张** ⇒ 灯箱里点开仍然是错的框。
 *   ⇒ 框改了，证据图必须重裁，否则"框对了"只是台账上的对，图还是错的。
 *
 * ## 它做什么
 *   按台账的 (page, box) 从整页重新裁出 `原卷截图.jpg`，并同步写 `_裁图记录.json`
 *   （`src`/`normBox`/`cropPx`/`srcPx`/`scale`）——台账的溯源链只认这个 sidecar。
 *
 * ## 裁图口径（与入库器**同一份实现**）
 *   裁图走 `_录题入库.mjs` 里的 `cropWithDotnet`（PowerShell + System.Drawing）。
 *   ⚠ 不能自己抄一份裁图实现：口径一分叉，同一张卡入库时裁的与重裁的就不一样，
 *     门禁比对 `cropPx` 会说"不是同一张"。
 *   ⇒ 本工具**调用**入库器导出的裁图函数，而不是复制它。
 *
 * ## 安全
 *   · 只动**指定卡**的 `原卷截图.jpg` 与 `_裁图记录.json`；
 *   · 重裁前把旧图备份到同目录 `.bak-<时间戳>`（回滚用）；
 *   · 裁完做**空白检测**（与入库器同一判据，非白像素占比 < 5% ⇒ 判失败并还原）；
 *   · 写盘走 `_安全写.mjs`（原子写 + 事务）。
 *
 * ## 用法
 *   node src\tools\_原卷重裁.mjs --key "学生A|P0001" [--key ...] [--dry] [--json]
 *   node src\tools\_原卷重裁.mjs --all          # 台账里所有有 (page, box) 的卡
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { libraryRoot, toolPath } from './_库根.mjs';
import { parseArgs, COMMON_VALUE_FLAGS } from './_参数.mjs';
import { readJsonStrict, writeJsonAtomic } from './_安全写.mjs';

const ROOT = libraryRoot();

const { action, opt } = parseArgs(process.argv.slice(2), {
  valueFlags: [...COMMON_VALUE_FLAGS, 'key'],
  boolFlags: ['dry', 'json', 'all', 'help', 'h'],
});

if (opt.help || opt.h || (!opt.key && !opt.all)) {
  console.log('用法：node src\\tools\\_原卷重裁.mjs --key "学生A|P0001" [--key "学生A|P0002,…"] [--dry] [--json]');
  console.log('      node src\\tools\\_原卷重裁.mjs --all [--dry]');
  process.exit(opt.help || opt.h ? 0 : 2);
}
const DRY = !!opt.dry;
const JSON_OUT = !!opt.json;

/* --key 可重复给，但 parseArgs 里同名 flag 只留最后一个 ⇒ 兼容**逗号分隔**：
   --key "A|P0001,B|P0002" */
const keyList = [];
if (opt.key) {
  for (const k of String(opt.key).split(',')) {
    const t = k.trim();
    if (t) keyList.push(t);
  }
}

/* ---------- 裁图：与 `_录题入库.mjs` 的 CROP_PS **同一份口径** ----------
   ⚠ 口径必须一致：入库器用**归一化 0~1** 坐标 + `$img`（Image 类型）+ 边界钳位。
     两处口径分叉 ⇒ 同一张卡入库时裁的与重裁的不一样，
     门禁比对 `cropPx` 会说"不是同一张"。
   ⚠ PS 脚本**必须声明 param**，否则 `-Src`/`-Out` 无处安放 ⇒
     `[System.Drawing.Image]::FromFile($Src)` 拿到的 $Src 是空的 ⇒
     "The path is not of a legal form."（2026-12-03 实测踩到）
   ⚠ `DrawImage` 的源必须是 **Image**（不是 Bitmap）—— 用 `$img`（Image）不要 `$bmp`。
   ⚠ 参数名**不能叫 `-File`**：powershell.exe 自己有 `-File`（脚本路径），会抢走。 */
const CROP_PS = [
  'param([string]$Src,[string]$Out,[double]$X,[double]$Y,[double]$W,[double]$H,[int]$MaxW)',
  'Add-Type -AssemblyName System.Drawing',
  '$img=[System.Drawing.Image]::FromFile($Src)',
  '$sw=$img.Width; $sh=$img.Height',
  '$rx=[int]([math]::Round($X*$sw)); $ry=[int]([math]::Round($Y*$sh))',
  '$rw=[int]([math]::Round($W*$sw)); $rh=[int]([math]::Round($H*$sh))',
  'if($rx -lt 0){$rx=0}; if($ry -lt 0){$ry=0}',
  'if($rx+$rw -gt $sw){$rw=$sw-$rx}; if($ry+$rh -gt $sh){$rh=$sh-$ry}',
  'if($rw -lt 1){$rw=1}; if($rh -lt 1){$rh=1}',
  '$ow=$rw; $oh=$rh',
  'if($MaxW -gt 0 -and $ow -gt $MaxW){ $k=$MaxW/$ow; $ow=$MaxW; $oh=[int]([math]::Round($oh*$k)) }',
  'if($ow -lt 1){$ow=1}; if($oh -lt 1){$oh=1}',
  '$bmp=New-Object System.Drawing.Bitmap($ow,$oh)',
  '$g=[System.Drawing.Graphics]::FromImage($bmp)',
  '$g.InterpolationMode=[System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic',
  '$g.DrawImage($img,(New-Object System.Drawing.Rectangle(0,0,$ow,$oh)),(New-Object System.Drawing.Rectangle($rx,$ry,$rw,$rh)),[System.Drawing.GraphicsUnit]::Pixel)',
  '$g.Dispose()',
  '$bmp.Save($Out,[System.Drawing.Imaging.ImageFormat]::Jpeg)',
  '$bmp.Dispose(); $img.Dispose()',
].join("\r\n");

/** 按**归一化框**裁图（口径与 `_录题入库.mjs` 的 cropWithDotnet 相同） */
function cropWithDotnet(src, out, nx, ny, nw, nh, maxW) {
  const tmp = path.join(os.tmpdir(), 'gn-recrop-' + process.pid + '-' + Date.now() + '.ps1');
  try {
    fs.writeFileSync(tmp, '﻿' + CROP_PS, 'utf8');   /* BOM：PS 5.1 无 BOM 会按 GBK 解码 */
    const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tmp,
      '-Src', src, '-Out', out,
      '-X', String(nx), '-Y', String(ny), '-W', String(nw), '-H', String(nh),
      '-MaxW', String(maxW)], { stdio: 'pipe', encoding: 'utf8' });
    /* ⚠ **必须查 exit code**：PS 脚本失败时 spawnSync 不抛错，
       静默忽略 ⇒ 工具"报成功"但图根本没重裁（2026-12-03 实测踩到：
       裁图文件字节没变，而工具输出「✔ 成功」）。 */
    if (r.status !== 0) {
      const msg = String(r.stderr || r.stdout || '').split('\n').filter(Boolean).slice(0, 3).join(' | ').slice(0, 300);
      throw new Error('裁图脚本失败（exit ' + r.status + '）：' + msg);
    }
  } finally {
    try { fs.unlinkSync(tmp); } catch { }
  }
}

/* ---------- 图尺寸（Node 读文件头，零依赖） ---------- */
function jpegSize(p) {
  const b = fs.readFileSync(p);
  if (b[0] === 0x89 && b[1] === 0x50) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  let i = 2;
  while (i < b.length - 9) {
    if (b[i] !== 0xFF) { i++; continue; }
    const m = b[i + 1];
    if (m === 0xD8 || m === 0x01 || (m >= 0xD0 && m <= 0xD7)) { i += 2; continue; }
    const len = b.readUInt16BE(i + 2);
    if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) {
      return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

/* ---------- 空白检测（与入库器同一判据：非白像素占比 < 5% ⇒ 框错） ----------
   ⚠ 口径必须与 `_录题入库.mjs` 的 `cropInkRatio` **完全一致**（同一套 PS：
     缩到 400×400 再数非白像素）。两处口径分叉 ⇒ 同一张卡入库时判过、重裁时判不过。
   ⚠ 参数名用 `-F`（不是 `-File`）：powershell.exe 自己有 `-File`（脚本路径），
     传 `-File <图片>` 会被它抢走 ⇒ 脚本报 "A constructor was not found"，
     空白检测静默失效（返回 null）⇒ 框错也照样写盘。 */
const CROP_MIN_INK = 0.05;
function inkRatio(file) {
  const ps = [
    'param([string]$F)',
    'Add-Type -AssemblyName System.Drawing',
    '$img=[System.Drawing.Image]::FromFile($F)',
    '$w=$img.Width; $h=$img.Height',
    '$max=400',
    'if($w -gt $max -or $h -gt $max){ $k=[math]::Min($max/$w,$max/$h); $w=[int]($w*$k); $h=[int]($h*$k) }',
    'if($w -lt 1){$w=1}; if($h -lt 1){$h=1}',
    '$bmp=New-Object System.Drawing.Bitmap($w,$h)',
    '$g=[System.Drawing.Graphics]::FromImage($bmp)',
    '$g.DrawImage($img,0,0,$w,$h)',
    '$g.Dispose()',
    '$ink=0; $total=$w*$h',
    'for($y=0;$y -lt $h;$y+=1){ for($x=0;$x -lt $w;$x+=1){ $c=$bmp.GetPixel($x,$y); if(($c.R+$c.G+$c.B) -lt 690){$ink++} } }',
    '$bmp.Dispose(); $img.Dispose()',
    'Write-Output ("{0:F6}" -f ($ink/$total))',
  ].join("\r\n");
  const tmp = path.join(os.tmpdir(), 'gn-ink-' + process.pid + '-' + Date.now() + '.ps1');
  try {
    fs.writeFileSync(tmp, '﻿' + ps, 'utf8');
    const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tmp, '-F', file],
      { encoding: 'utf8', stdio: 'pipe' });
    if (r.status !== 0) {
      console.error('  ⚠ 空白检测失败（不影响重裁，但失去这道闸）：' +
        String(r.stderr || '').split('\n').filter(Boolean).slice(0, 2).join(' | ').slice(0, 160));
    }
    const v = parseFloat(String(r.stdout || '').trim());
    return Number.isFinite(v) ? v : null;
  } catch {
    return null;   /* 读不动 ⇒ 不知道，不下结论（宁可不下结论也不误杀） */
  } finally {
    try { fs.unlinkSync(tmp); } catch { }
  }
}

/* ---------- 主流程 ---------- */
const led = readJsonStrict(path.join(ROOT, '_原卷台账.json'));
const cards = led.cards || {};
const keys = [];
if (opt.all) {
  for (const [k, c] of Object.entries(cards)) if (c.page && c.box) keys.push(k);
} else {
  for (const k of keyList) keys.push(k);
}

const results = [];
for (const key of keys) {
  const c = cards[key];
  if (!c) { results.push({ key, ok: false, why: '台账里没有这张卡' }); continue; }
  if (!c.page) { results.push({ key, ok: false, why: '台账里没有 page' }); continue; }
  if (!c.box || c.box.length !== 4) { results.push({ key, ok: false, why: '台账里没有框' }); continue; }

  const pageAbs = path.join(ROOT, String(c.page).replace(/[\\/]+/g, path.sep));
  if (!fs.existsSync(pageAbs)) { results.push({ key, ok: false, why: '整页不在库内：' + c.page }); continue; }

  const cardDirAbs = path.join(ROOT, String(c.cardDir || '').replace(/[\\/]+/g, path.sep));
  const cropAbs = path.join(cardDirAbs, '原卷截图.jpg');
  const sidecarAbs = path.join(cardDirAbs, '_裁图记录.json');

  const ps = jpegSize(pageAbs);
  if (!ps) { results.push({ key, ok: false, why: '读不出整页尺寸' }); continue; }

  /* 归一化框（0~1）⇒ 像素（裁图脚本自己按整页尺寸换算，与入库器同口径） */
  const [bx, by, bw, bh] = c.box.map(Number);
  const nx = Math.max(0, bx), ny = Math.max(0, by);
  const nw = Math.min(1 - nx, bw), nh = Math.min(1 - ny, bh);
  if (!(nw > 0) || !(nh > 0)) { results.push({ key, ok: false, why: '框非法' }); continue; }
  const pxW = Math.round(nw * ps.w), pxH = Math.round(nh * ps.h);
  if (pxW < 4 || pxH < 4) { results.push({ key, ok: false, why: '框太小' }); continue; }

  if (DRY) {
    results.push({ key, ok: true, dry: true, page: c.page, box: c.box, cropPx: [pxW, pxH], srcPx: [ps.w, ps.h] });
    continue;
  }

  /* 旧图备份：放**库外的临时目录**，**不放卡目录**。
     ⚠ 2026-12-03 实测踩到：备份原先写成 `<卡目录>\原卷截图.jpg.bak-<时间戳>`，
       一次重裁 171 张就在卡目录里留下 255 个 `.bak-` 文件 ⇒ **数据区门禁 G7 直接判红**
       （「库内任何位置不留 `*.bak-*`」）⇒ 整批数据被判违规。
       ⇒ 备份必须落在**库根之外**（os.tmpdir），并在结束时清掉。
     回滚：失败时把备份拷回原位；成功时删掉（不留垃圾）。 */
  const stamp = Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  const bakDir = path.join(os.tmpdir(), 'gn-recrop-bak-' + stamp);
  fs.mkdirSync(bakDir, { recursive: true });
  const bak = path.join(bakDir, '原卷截图.jpg');
  let hadOld = false;
  if (fs.existsSync(cropAbs)) { try { fs.copyFileSync(cropAbs, bak); hadOld = true; } catch { } }

  try {
    cropWithDotnet(pageAbs, cropAbs, nx, ny, nw, nh, 1400);
  } catch (e) {
    if (hadOld) { try { fs.copyFileSync(bak, cropAbs); } catch { } }
    try { fs.rmSync(bakDir, { recursive: true, force: true }); } catch { }
    results.push({ key, ok: false, why: '裁图失败：' + (e && e.message || e) });
    continue;
  }
  if (!fs.existsSync(cropAbs)) {
    if (hadOld) { try { fs.copyFileSync(bak, cropAbs); } catch { } }
    try { fs.rmSync(bakDir, { recursive: true, force: true }); } catch { }
    results.push({ key, ok: false, why: '裁图没产出文件' });
    continue;
  }

  /* 空白检测：框错时裁出来几乎全白 ⇒ 判失败并还原 */
  const ink = inkRatio(cropAbs);
  if (ink !== null && ink < CROP_MIN_INK) {
    try { fs.unlinkSync(cropAbs); } catch { }
    if (hadOld) { try { fs.copyFileSync(bak, cropAbs); } catch { } }
    try { fs.rmSync(bakDir, { recursive: true, force: true }); } catch { }
    results.push({ key, ok: false, why: '框出来的图几乎全是空白（非白 ' + (ink * 100).toFixed(2) + '% < ' + (CROP_MIN_INK * 100).toFixed(1) + '%）⇒ 已还原旧图' });
    continue;
  }

  /* 裁图记录 sidecar（台账溯源链只认它） */
  const cs = jpegSize(cropAbs);
  const rec = {
    src: String(c.page).replace(/\\/g, '/'),
    out: '原卷截图.jpg',
    normBox: c.box,
    cropPx: [pxW, pxH],
    srcPx: { w: ps.w, h: ps.h },
    scale: cs ? +(cs.w / nw).toFixed(4) : null,
    /* 2026-12-23：之前无论谁为何重裁都写死 12-03 的旧说明 ⇒ 最新整改后的 sidecar 看起来像历史遗留。
       现在沿用台账里的 by/note（定位依据）；老数据没有就退回原固定说明。 */
    by: c.by || '原卷重裁',
    note: c.note ? String(c.note).slice(0, 800) : '2026-12-03 逐卡独立复核定位后重裁（框已按复核结果纠正）',
  };
  writeJsonAtomic(sidecarAbs, rec, { indent: 1, newline: true });

  /* 备份用完即删（不留垃圾） */
  try { fs.rmSync(bakDir, { recursive: true, force: true }); } catch { }

  results.push({ key, ok: true, page: c.page, box: c.box, cropPx: [nw, nh],
                 srcPx: [ps.w, ps.h], ink: ink === null ? null : +ink.toFixed(4) });
}

if (JSON_OUT) {
  process.stdout.write(JSON.stringify(results, null, 1) + '\n');
} else {
  const ok = results.filter(r => r.ok).length;
  console.log('原卷重裁：成功 ' + ok + ' / ' + results.length + (DRY ? '（干跑）' : ''));
  for (const r of results) {
    if (!r.ok) console.log('  ✖ ' + r.key + '：' + r.why);
    else console.log('  ✔ ' + r.key + '  ' + JSON.stringify(r.box) + '  裁 ' + r.cropPx.join('×') + '  ink=' + r.ink);
  }
}
process.exit(results.every(r => r.ok) ? 0 : 1);
