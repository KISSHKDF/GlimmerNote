#!/usr/bin/env node
/** 原卷台账：生成/强制生成/采集不得抹掉已有定位；框只随同源原页流转。
 * 全部影像、台账、过程目录和锁状态都在本测试亲建的临时目录，不读写用户库。
 * 页 A/B 特意同尺寸、不同字节，避免“比名字/尺寸就算同源”的假修法通过。
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const TOOL = path.join(REPO, 'src', 'tools', '_原卷台账.mjs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-ledger-preserve-'));
const OLD_BOX = [0.1, 0.2, 0.4, 0.1];
const NEW_BOX = [0.5, 0.6, 0.2, 0.1];
const A_PAGE = '学生甲/原卷/a.png';
const A_ALIAS = '学生甲/原卷/a-copy.png';
const B_PAGE = '学生甲/原卷/b.png';
const GONE_PAGE = '_收件箱/已清理批次/absolute.png';
const CARD_DIR = id => '学生甲/数学/' + id;
const key = id => '学生甲|' + id;
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex').toUpperCase();
let total = 0, fails = 0;
function A(name, ok, detail) {
  total++;
  console.log((ok ? '[OK]  ' : '[FAIL]') + ' ' + name + (detail ? ' → ' + detail : ''));
  if (!ok) fails++;
}
function put(root, rel, bytes) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, bytes);
  return abs;
}
const wj = (root, rel, doc) => put(root, rel, JSON.stringify(doc, null, 1) + '\n');
const read = f => JSON.parse(fs.readFileSync(f, 'utf8'));
function png(w, h, tag = 0) {
  const b = Buffer.alloc(64);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(b);
  b.writeUInt32BE(13, 8); b.write('IHDR', 12); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  b[63] = tag;
  return b;
}
function make(name) {
  const dir = path.join(TMP, name), lib = path.join(dir, 'lib');
  fs.mkdirSync(lib, { recursive: true });
  const a = png(1200, 1800, 1), b = png(1200, 1800, 2), gone = png(1000, 1400, 3);
  put(lib, A_PAGE, a); put(lib, A_ALIAS, a); put(lib, B_PAGE, b);
  const sha = hash(gone), obj = '_原图/' + sha.slice(0, 2) + '/' + sha + '.png';
  put(lib, obj, gone);
  wj(lib, '_原图台账.json', { version: 1, objects: { [sha]: { bytes: gone.length, ext: 'png', sources: [GONE_PAGE] } } });
  const ids = ['M0001', 'M0002', 'M0003', 'M0004', 'M0005', 'M0006', 'M0007', 'M0008', 'M0009'];
  wj(lib, '学生甲/数学/_索引.json', { student: '学生甲', subject: '数学', items: ids.map(id => ({ id, dir: id, source: '合成卷 · 第1题' })) });
  const region = { role: '错误位置', x: 0.1, y: 0.2, w: 0.4, h: 0.1, pageSha: hash(a), imgW: 1200, imgH: 1800 };
  const cards = {};
  for (const id of ids) {
    put(lib, CARD_DIR(id) + '/原卷截图.jpg', png(480, 180));
    cards[key(id)] = { key: key(id), student: '学生甲', subject: '数学', cardDir: CARD_DIR(id), source: '旧来源',
      page: A_PAGE, box: OLD_BOX, import: A_ALIAS, by: '批次表题号区间', need: false,
      note: '历史定位依据', regions: [region], xMeta: { proof: 'keep-' + id } };
  }
  for (const id of ['M0003', 'M0004', 'M0008', 'M0009']) Object.assign(cards[key(id)], { page: null, box: null, import: null, regions: [] });
  cards[key('M0003')].lost = true;
  cards[key('M0005')].by = '手工';
  cards[key('M0005')].cardDir = '学生甲/数学/改名前目录';
  wj(lib, '_原卷台账.json', { version: 1, generatedAt: '2026-01-01T00:00:00.000Z', xRoot: { proof: 'root-metadata' }, cards });
  const sidecar = (id, src, box) => wj(lib, CARD_DIR(id) + '/_裁图记录.json', { src, srcPx: String(src).endsWith('absolute.png') ? '1000x1400' : '1200x1800', normBox: box, out: '原卷截图.jpg' });
  sidecar('M0002', B_PAGE);                  // 另一页且没框：不能拿旧框套 B
  sidecar('M0004', A_PAGE, NEW_BOX);         // 新条目仍能增量定位
  sidecar('M0006', A_ALIAS);                 // 不同路径、同字节：可沿用旧框
  sidecar('M0007', B_PAGE, NEW_BOX);         // 另一页即使有新框也不能挟旧 regions 改页
  sidecar('M0008', path.join(lib, GONE_PAGE), NEW_BOX); // 当前根绝对 src，原路径已清理但对象在保全库
  const env = { ...process.env, CTB_DATA: lib, GLIMMERNOTE_PROC: path.join(dir, 'proc'), CTB_TXN_DIR: path.join(dir, 'txn') };
  delete env.CTB_LOCK_TOKEN;
  return { dir, lib, env, sidecar, doc: () => read(path.join(lib, '_原卷台账.json')), entry: id => read(path.join(lib, '_原卷台账.json')).cards[key(id)] };
}
function run(fix, args, tool = TOOL) {
  const r = spawnSync(process.execPath, [tool, ...args], { cwd: REPO, encoding: 'utf8', maxBuffer: 16e6, env: fix.env });
  return { code: r.status, out: String(r.stdout || '') + String(r.stderr || '') };
}
function snap(root) {
  const files = [];
  function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else files.push([path.relative(root, abs), fs.statSync(abs).mtimeMs, hash(fs.readFileSync(abs))]);
    }
  }
  walk(root); return JSON.stringify(files.sort((a, b) => a[0].localeCompare(b[0])));
}
try {
  for (const [label, args] of [['生成', ['生成']], ['force', ['生成', '--force']], ['采集', ['采集']]]) {
    const f = make(label), r = run(f, args);
    A(label + ' 真跑成功', r.code === 0, r.code === 0 ? '' : r.out);
    const one = f.entry('M0001'), two = f.entry('M0002'), lost = f.entry('M0003');
    A(label + ' 非手工by且无sidecar仍保留原页/框/import/依据', one.page === A_PAGE && eq(one.box, OLD_BOX) && one.import === A_ALIAS && one.note === '历史定位依据');
    A(label + ' 元数据与regions保留', eq(one.xMeta, { proof: 'keep-M0001' }) && one.regions.length === 1 && one.regions[0].pageSha === hash(png(1200, 1800, 1)));
    A(label + ' lost与其依据保留', lost.lost === true && lost.page === null && lost.note === '历史定位依据' && lost.xMeta.proof === 'keep-M0003');
    A(label + ' 不同原页无新框时保留旧整条，绝不串框', two.page === A_PAGE && eq(two.box, OLD_BOX) && two.import === A_ALIAS);
    A(label + ' 不同原页有新框也不携旧regions换页', f.entry('M0007').page === A_PAGE && eq(f.entry('M0007').box, OLD_BOX));
    A(label + ' 同字节别名可保留原框与import', eq(f.entry('M0006').box, OLD_BOX) && f.entry('M0006').import === A_ALIAS);
    A(label + ' 新卡/未定位卡仍可定位', f.entry('M0004').page === A_PAGE && eq(f.entry('M0004').box, NEW_BOX));
    A(label + ' 当前绝对src转相对并从保全家找回', f.entry('M0008').page === GONE_PAGE && eq(f.entry('M0008').box, NEW_BOX), f.entry('M0008').note);
    A(label + ' 手工by元数据随索引更新卡目录', f.entry('M0005').cardDir === CARD_DIR('M0005') && f.entry('M0005').page === A_PAGE);
    A(label + ' 根级未知元数据保留', eq(f.doc().xRoot, { proof: 'root-metadata' }));
    A(label + ' 无证据新条目仍为未定位', f.entry('M0009').page === null);
    if (label !== '采集') A(label + ' 保留缺证/换页原因可见', /保留既有定位\/元数据/.test(r.out) && /候选原页与旧页未证同源/.test(r.out));
  }

  for (const args of [['生成', '--force', '--dry'], ['采集', '--dry']]) {
    const f = make('dry-' + args[0]), before = snap(f.lib), r = run(f, args);
    A(args.join(' ') + ' 成功且库内逐文件mtime/sha不变', r.code === 0 && snap(f.lib) === before);
    const preview = read(path.join(f.env.GLIMMERNOTE_PROC, '_原卷台账.dry.json'));
    A(args.join(' ') + ' 预览也保留旧定位与元数据', preview.cards[key('M0001')].page === A_PAGE && preview.cards[key('M0003')].lost === true);
  }

  {
    const f = make('history');
    f.sidecar('M0009', B_PAGE, NEW_BOX);
    f.sidecar('M0004', A_ALIAS, NEW_BOX);
    const hist = wj(f.dir, 'history.json', { cards: {
      [key('M0009')]: { page: A_PAGE, box: OLD_BOX, by: '合成历史' },
      [key('M0004')]: { page: A_PAGE, box: OLD_BOX, by: '合成历史' },
    } });
    const r = run(f, ['导入历史', '--from', hist]);
    A('历史导入不同原页只采用历史框', r.code === 0 && f.entry('M0009').page === A_PAGE && eq(f.entry('M0009').box, OLD_BOX));
    A('历史导入不同页坐标拒绝原因可见', /原页未证同源 1 条/.test(r.out));
    A('历史导入不同路径同字节允许采用sidecar框', eq(f.entry('M0004').box, NEW_BOX) && /框冲突 1 条/.test(r.out));
  }

  {
    const f = make('real-break');
    // 删除的只能是本夹具明确创建的页，断链之后定位必须留下，门禁必须点名报红。
    const abs = path.resolve(f.lib, A_PAGE);
    if (!abs.startsWith(path.resolve(TMP) + path.sep)) throw new Error('夹具删除路径越界');
    fs.unlinkSync(abs);
    const r = run(f, ['生成', '--force']);
    A('原页真的断链时仍保留定位依据', r.code === 0 && f.entry('M0001').page === A_PAGE && eq(f.entry('M0001').box, OLD_BOX));
    const g = run(f, ['门禁']);
    A('保留依据不等于豁免：门禁点名真实断链', g.code === 1 && /✗ 学生甲\|M0001 整页不在盘/.test(g.out), (g.out.match(/.*M0001 整页不在盘.*/) || [''])[0]);
  }

  for (const args of [['生成', '--force'], ['采集']]) {
    const f = make('bad-shape-' + args[0]);
    wj(f.lib, '_原卷台账.json', { cards: [] });
    const before = snap(f.lib), r = run(f, args);
    A(args.join(' ') + ' 也执行旧台账形状守卫且不写真源', r.code === 1 && /结构异常/.test(r.out) && snap(f.lib) === before);
  }

  // 阴性自证只改临时副本：摘掉不同页阻断，新框会携旧regions换页，本测试的对应判据必须红。
  {
    const f = make('mutant'), mut = path.join(f.dir, 'tools');
    const original = fs.readFileSync(TOOL, 'utf8');
    const anchor = 'if (prev && prev.page && r.page && !samePage) {';
    A('阴性自证锚点唯一', original.split(anchor).length === 2);
    const queue = ['_原卷台账.mjs'], seen = new Set();
    fs.mkdirSync(mut, { recursive: true });
    while (queue.length) {
      const name = queue.shift();
      if (seen.has(name)) continue;
      seen.add(name);
      const body = fs.readFileSync(path.join(REPO, 'src', 'tools', name), 'utf8');
      put(mut, name, name === '_原卷台账.mjs' ? body.replace(anchor, 'if (false) {') : body);
      for (const match of body.matchAll(/^import\s+[^\n]*?from\s+'\.\/([^']+\.mjs)'/gm)) queue.push(match[1]);
    }
    const r = run(f, ['生成', '--force'], path.join(mut, '_原卷台账.mjs'));
    A('摘掉换页保护后真跑成功并重现串页（对应正向判据必红）', r.code === 0 && f.entry('M0007').page === B_PAGE && f.entry('M0007').regions[0].pageSha !== hash(png(1200, 1800, 2)));
    A('阴性自证未改源码', fs.readFileSync(TOOL, 'utf8') === original);
  }
} catch (e) {
  A('测试正常完成', false, e.stack || e.message);
} finally {
  // TMP来自本进程mkdtemp，仍在删除前验证其绝对路径与父目录。
  const resolved = path.resolve(TMP);
  if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('gn-ledger-preserve-')) throw new Error('临时清理路径异常');
  fs.rmSync(resolved, { recursive: true, force: true });
}
console.log(`\nRESULT=${fails ? 'FAIL(' + fails + ')' : 'PASS'}  断言=${total}  失败=${fails}`);
process.exit(fails ? 1 : 0);
