'use strict';
/**
 * _合成库.cjs — 把 fixtures 的文本合成库「物化」成可跑门禁的临时库（★ 2026-10-25）
 *
 * 为什么需要：合成库的影像（原卷整页/题图/证据图）**不进 git**（.gitignore 挡全部 png；
 * 2026-10-25 刚删掉 fixtures png 的反向口子——真卷影像会静默入库）。但 _原卷台账/_待确认
 * 等门禁要"图真的在盘上"。解法：仓库里只存文本（索引/台账/题干/svg）+ 一份影像清单契约
 * （_影像清单.json），测试启动时把整库复制到临时目录并**现场生成 PNG**。
 *
 * 用法：
 *   const { materialize } = require('./_合成库.cjs');
 *   const lib = materialize();                 // fixtures\库-形状 → %TEMP%\gn-synthlib-xxx（含 PNG）
 *   process.env.CTB_TEST_LIB = lib;            // 门禁随后用它
 * 单测（CLI）：node tests\_合成库.cjs   → 自检物化 + 三门禁跑绿才算过
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync, spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');

/* fixtures 里的合成库（按优先序：形状库 > 最小库） */
function fixtureLibDir() {
  for (const d of ['库-形状', '库-最小']) {
    const p = path.join(REPO, 'fixtures', d);
    if (fs.existsSync(path.join(p, '_索引.json')) || fs.existsSync(path.join(p, '九年级-学生甲', '数学', '_索引.json'))) return p;
  }
  throw new Error('[_合成库] fixtures 里没有可用合成库（库-形状 / 库-最小）');
}

/**
 * 物化：复制文本 + 按清单生成 PNG。返回临时库绝对路径（调用方用完自删，或留给门禁进程）。
 * @param opts { keep?: boolean } keep=true 时不删既有物化产物（复用同一个目录，供多进程共享）
 */
function materialize(opts) {
  const o = opts || {};
  const src = fixtureLibDir();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-synthlib-'));
  fs.cpSync(src, dir, { recursive: true });

  const manifest = path.join(dir, '_影像清单.json');
  if (fs.existsSync(manifest)) {
    /* PNG 编码器是 ESM，cjs 这儿用动态 import 拿（Node ≥14.8 都支持） */
    const { pngGray, paperPage, figureGraph } = require('../scripts/png-cjs.cjs');
    const list = JSON.parse(fs.readFileSync(manifest, 'utf8').replace(/^\uFEFF/, '')).files || {};
    let n = 0;
    for (const [rel, meta] of Object.entries(list)) {
      const dst = path.join(dir, ...rel.split('/'));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      let buf;
      if (meta.kind === 'paper') buf = paperPage(meta.w, meta.h);
      else if (meta.kind === 'figure') buf = figureGraph(meta.w, meta.h);
      else buf = pngGray(meta.w, meta.h, () => 200);
      fs.writeFileSync(dst, buf);
      n++;
    }
    if (!n) throw new Error('[_合成库] 影像清单是空的，物化不出图（生成器与清单漂移？）');
  }
  refreshSynthetic(dir);
  return dir;
}

/* 占位指纹不是可组卷数据。仅在临时合成库中通过真实工具登记回执并重建状态，
   这些已知合成题的预置结果只用于机制回归，不代表真实题目已完成独立盲解。 */
function refreshSynthetic(dir, migrate = false) {
  const students = new Map();
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!/^[_.]/.test(e.name)) walk(p); continue; }
      if (e.name !== '_索引.json') continue;
      const j = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (!j.student) continue;
      const rows = Array.isArray(j.items) ? j.items : Object.values(j.subjects || {}).flatMap(s => s.items || []);
      if (!students.has(j.student)) students.set(j.student, []);
      students.get(j.student).push(...rows.map(c => c.id));
    }
  })(dir);
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-synth-state-'));
  const env = { ...process.env, CTB_DATA: dir, CTB_TEST_LIB: dir, CTB_LOCK_TOKEN: '',
    CTB_TXN_DIR: stateDir, CTB_LEGACY_TXN_BASE: path.join(stateDir, 'legacy') };
  const tool = (name, args) => {
    const r = spawnSync(process.execPath, [path.join(REPO, 'src', 'tools', name), ...args], {
      cwd: REPO, env, encoding: 'utf8', timeout: 30000, maxBuffer: 32 * 1024 * 1024,
    });
    if (r.error || r.status !== 0) throw r.error || new Error('合成库准备失败：' + name + '\n' + r.stdout + r.stderr);
  };
  try {
    if (migrate) tool('_标记复习.mjs', ['迁移']);
    for (const [student, ids] of students) for (const lane of ['1', '2']) {
      tool('_盲解复核.mjs', ['批量', '--student', student, '--lane', lane, '--layer', 'fig',
        '--date', '2026-10-25', '--solver', '合成回归路' + lane, '--results', ids.map(id => id + '=一致').join(',')]);
    }
    tool('生成状态.mjs', ['--data', dir, '--quiet']);
  } catch (e) {
    if (path.resolve(dir).startsWith(path.join(os.tmpdir(), 'gn-synthlib-'))) fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  } finally {
    if (path.resolve(stateDir).startsWith(path.join(os.tmpdir(), 'gn-synth-state-'))) fs.rmSync(stateDir, { recursive: true, force: true });
  }
}

/** 桌面闭环需要完整影像与记录；单元测试仍保留原来的缺文件/灭失形状。
 * 只在所有单元用例跑完后增强同一份临时库，绝不改仓库夹具或用户库。
 */
function prepareDesktopLibrary(root) {
  const dir = path.resolve(root), temp = fs.realpathSync.native(os.tmpdir());
  if (!path.basename(dir).startsWith('gn-synthlib-') || fs.realpathSync.native(path.dirname(dir)) !== temp || fs.realpathSync.native(dir) !== dir) {
    throw new Error('桌面合成前置只允许当前临时目录下的物化库');
  }
  const manifestFile = path.join(dir, '_影像清单.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  if (!manifest.files || !Object.keys(manifest.files).length) throw new Error('缺少合成影像清单');
  if (manifest.desktopPrepared) return manifest.desktopPrepared;
  const indexes = [], rows = [];
  (function walk(base) {
    for (const e of fs.readdirSync(base, { withFileTypes: true })) {
      const file = path.join(base, e.name);
      if (e.isDirectory()) { if (!/^[_.]/.test(e.name)) walk(file); continue; }
      if (e.name !== '_索引.json') continue;
      const index = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!index.student) continue;
      indexes.push({ file, index });
      const add = (card, subject, home) => rows.push({ card, subject, student: index.student, home, cardDir: path.join(home, card.dir || card.id) });
      if (Array.isArray(index.items)) index.items.forEach(c => add(c, index.subject || path.basename(base), base));
      else for (const [subject, part] of Object.entries(index.subjects || {})) (part.items || []).forEach(c => add(c, subject, path.join(base, subject)));
    }
  })(dir);
  if (!rows.length) throw new Error('桌面合成前置没有卡片对象');
  const { paperPage } = require('../scripts/png-cjs.cjs');
  const pageBytes = paperPage(800, 1100), pages = new Map();
  for (const row of rows) {
    const page = path.join(row.home, '原卷', '合成桌面回归', 'page.png');
    if (!pages.has(page)) {
      fs.mkdirSync(path.dirname(page), { recursive: true });
      fs.writeFileSync(page, pageBytes); pages.set(page, true);
    }
    row.page = page;
  }
  // 从同一合成整页真裁一块 JPEG，浏览器同时验证编码、尺寸及红框几何。
  const first = rows[0], crop = path.join(first.cardDir, '原卷截图.jpg');
  fs.mkdirSync(first.cardDir, { recursive: true });
  const quote = s => "'" + s.replace(/'/g, "''") + "'";
  const ps = [
    'Add-Type -AssemblyName System.Drawing',
    '$page=[System.Drawing.Image]::FromFile(' + quote(first.page) + ')',
    '$bitmap=New-Object System.Drawing.Bitmap(640,220)',
    '$graphics=[System.Drawing.Graphics]::FromImage($bitmap)',
    '$graphics.DrawImage($page,[System.Drawing.Rectangle]::new(0,0,640,220),[System.Drawing.Rectangle]::new(80,110,640,220),[System.Drawing.GraphicsUnit]::Pixel)',
    '$bitmap.Save(' + quote(crop) + ',[System.Drawing.Imaging.ImageFormat]::Jpeg)',
    '$graphics.Dispose();$bitmap.Dispose();$page.Dispose()',
  ].join('\n');
  const jpeg = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], { encoding: 'utf8', timeout: 30000 });
  if (jpeg.error || jpeg.status !== 0) throw jpeg.error || new Error('桌面合成裁图失败：' + jpeg.stderr);
  const cropBytes = fs.readFileSync(crop);
  if (cropBytes[0] !== 255 || cropBytes[1] !== 216) throw new Error('桌面合成裁图不是JPEG');
  const ledgerFile = path.join(dir, '_原卷台账.json');
  const ledger = JSON.parse(fs.readFileSync(ledgerFile, 'utf8'));
  for (const row of rows) {
    fs.mkdirSync(row.cardDir, { recursive: true });
    fs.writeFileSync(path.join(row.cardDir, '原卷截图.jpg'), cropBytes);
    fs.writeFileSync(path.join(row.cardDir, '错题记录.md'), '# ' + row.card.id + ' · 合成桌面验收\n\n本记录仅用于界面桥读取、记录面板和相对路径回归，不含真实学生或卷面。\n\n题目：' + (row.card.question || '') + '\n\n答案：' + (row.card.answer || '') + '\n');
    const key = row.student + '|' + row.card.id;
    ledger.cards[key] = { ...ledger.cards[key], key, student: row.student, subject: row.subject,
      cardDir: path.relative(dir, row.cardDir).replace(/\\/g, '/'), source: row.card.source || '合成桌面验收',
      page: path.relative(dir, row.page).replace(/\\/g, '/'), box: [0.1, 0.1, 0.8, 0.2], import: null, by: '合成桌面验收' };
    delete ledger.cards[key].lost;
    row.card.reviews = (row.card.reviews || []).map(r => r.date ? r : { ...r, date: String(r.at || '2026-09-01').slice(0, 10), result: r.pass ? '对' : '错', by: '家长' });
    // 无历史卡没有可派生的排程；旧形状样本里的示例日期只用于单元边界。
    if (!row.card.reviews.length) row.card.nextDue = '';
  }
  for (const { file, index } of indexes) fs.writeFileSync(file, JSON.stringify(index, null, 1) + '\n');
  fs.writeFileSync(ledgerFile, JSON.stringify(ledger, null, 1) + '\n');
  refreshSynthetic(dir, true);
  const result = { cards: rows.length, pages: pages.size, crops: rows.length, records: rows.length };
  manifest.desktopPrepared = result;
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 1) + '\n');
  return result;
}

/* ───────────── CLI 自检：物化 + 三道数据门禁全绿才 exit 0 ───────────── */
if (require.main === module) {
  let bad = 0;
  const A = (n, ok, d = '') => { console.log((ok ? '  [OK]  ' : '  [FAIL] ') + n + (d ? '  → ' + d : '')); if (!ok) bad++; };
  const lib = materialize();
  console.log('[_合成库] 物化到 ' + lib);
  try {
    const man = JSON.parse(fs.readFileSync(path.join(lib, '_影像清单.json'), 'utf8')).files || {};
    A('清单里的 PNG 全部真的在盘上', Object.keys(man).every(rel => {
      const p = path.join(lib, ...rel.split('/'));
      const b = fs.existsSync(p) && fs.readFileSync(p);
      return b && b[0] === 0x89 && b[1] === 0x50;
    }), Object.keys(man).length + ' 张');
    A('原卷台账引用的 page 全部存在', (() => {
      const led = JSON.parse(fs.readFileSync(path.join(lib, '_原卷台账.json'), 'utf8'));
      return Object.values(led.cards).filter(e => e.page).every(e => fs.existsSync(path.join(lib, ...e.page.split('/'))));
    })(), '');
    A('待确认证据图存在', (() => {
      const j = JSON.parse(fs.readFileSync(path.join(lib, '_待确认.json'), 'utf8'));
      return j.items.every(t => !t.evidence || fs.existsSync(path.join(lib, ...t.evidence.split('/'))));
    })(), '');

    /* 三道数据门禁（quick 的前三项，正是干净克隆上原本 SKIP 的） */
    const env = Object.assign({}, process.env, { CTB_DATA: lib, CTB_TEST_LIB: lib });
    const run = (tool, args) => {
      try {
        const out = execFileSync(process.execPath, [path.join(REPO, 'src', 'tools', tool), ...args], { encoding: 'utf8', env, maxBuffer: 32 * 1024 * 1024 });
        return { code: 0, out };
      } catch (e) { return { code: e.status == null ? -1 : e.status, out: String(e.stdout || '') + String(e.stderr || '') }; }
    };
    const g1 = run('_原卷台账.mjs', ['门禁']);
    A('_原卷台账 门禁 exit 0', g1.code === 0, (g1.out.match(/门禁：卡 \d+[^\r\n]*/) || [''])[0].slice(0, 80) || g1.out.split(/\r?\n/).filter(l => /✗|✖/.test(l)).slice(0, 2).join(' | ').slice(0, 160));
    const g2 = run('_待确认.mjs', ['证据']);
    A('_待确认 证据门禁 exit 0', g2.code === 0, (g2.out.match(/证据图覆盖[^\r\n]*/) || [''])[0]);
    const g3 = run('_配图门禁.mjs', ['门禁']);
    A('_配图门禁 门禁 exit 0', g3.code === 0, (g3.out.match(/配图状态[^\r\n]*/) || [''])[0]);

    /* 物化图再次生成必须逐字节稳定（可复现构建的图形状版本） */
    const lib2 = materialize();
    const man2 = JSON.parse(fs.readFileSync(path.join(lib2, '_影像清单.json'), 'utf8')).files || {};
    const stable = Object.keys(man2).every(rel => fs.readFileSync(path.join(lib2, ...rel.split('/'))).equals(fs.readFileSync(path.join(lib, ...rel.split('/')))));
    A('两次物化 PNG 逐字节相同（可复现）', stable, '');
    fs.rmSync(lib2, { recursive: true, force: true });
  } finally {
    fs.rmSync(lib, { recursive: true, force: true });
  }
  console.log('\nRESULT=' + (bad ? 'FAIL' : 'PASS'));
  process.exit(bad ? 1 : 0);
}

module.exports = { materialize, fixtureLibDir, prepareDesktopLibrary };
