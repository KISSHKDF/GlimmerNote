#!/usr/bin/env node
/**
 * neg-tool-convergence.cjs —— 工具链判据收敛与超时纪律的机读断言（2026-12-01 立，审计 T1/T2/T3/T4/T5/T6/T7/T8）
 *
 * 本用例守八件事，每件都有**阴性自证**（把修复掏掉 ⇒ 对应断言必须红）：
 *
 *   T1 原卷台账 `keep()` 不得整份拷贝 prev
 *      改前 `out[c.key] = { ...prev, … }` ⇒ prev 的**所有**字段（含 `regions`/`lost`）原样带过去
 *      ⇒ `tests\neg-region-contract.cjs` 的阴性自证失效（白名单误加 regions ⇒ droppedRegions 不触发）
 *      ⇒ **门禁假绿**。现在 `keep()` 走与正常路径同款的 `unknownOf(prev)`。
 *   T2 三道门禁的**空真判据**（有索引却 0 张卡 ⇒ 判红，不许 exit 0 假绿）
 *   T3 所有 spawn/spawnSync/execFileSync 都**有 timeout**；超时**杀进程树**
 *   T4 `--refresh` 失败时**主动作也判红**（不许"报成功但状态包没刷新"）
 *   T5 待办指纹 / 图形签名：**同一判据只有一份实现**（两边 import 同一个模块）
 *   T6 题库发现：三处消费方**不再各写一份 findIndexes**
 *   T7 `_影像备份` 已退休 ⇒ 不许再出现在 `_原图.mjs` 的扫描排除名单里
 *   T8 原子写：服务端待办包 / 原图快照清单不许再用裸 `writeFileSync`
 *
 * 全部零依赖：只读本仓源码 + 自建 %TEMP% 夹具；不碰用户库。
 * 退出码 0=PASS / 1=FAIL。
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const TOOLS = path.join(REPO, 'src', 'tools');
const read = f => fs.readFileSync(path.join(TOOLS, f), 'utf8');

let total = 0, fails = 0;
const A = (name, ok, detail) => {
  total++;
  console.log((ok ? '[OK]  ' : '[FAIL]') + ' ' + name + (detail ? ' → ' + String(detail).slice(0, 220) : ''));
  if (!ok) fails++;
};
/* 剥掉注释，避免注释里的关键字被误判成代码 */
const code = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {

/* ══════════════ T1 · keep() 不得整份拷贝 prev ══════════════ */
console.log('══ T1 · 原卷台账 keep()：只走 unknownOf，不整份拷贝 prev ══');
{
  const c = code(read('_原卷台账.mjs'));
  const keepStart = c.indexOf('const keep = (c, prev, why) =>');
  A('T1 前置：找到 keep() 定义', keepStart >= 0);
  const keepBody = keepStart >= 0 ? c.slice(keepStart, keepStart + 1400) : '';
  const keepEnd = keepBody.indexOf('};');
  const keepFn = keepBody.slice(0, keepEnd > 0 ? keepEnd : keepBody.length);
  A('★ T1 keep() 里没有 `{ ...prev` 的整份拷贝（那会把 regions/lost 原样带过去，门禁假绿）',
    !/\{\s*\.\.\.prev\b/.test(keepFn), keepFn.slice(0, 160).replace(/\s+/g, ' '));
  A('★ T1 keep() 走与正常路径同款的 unknownOf(prev)（透传字段仍保留，豁免语义不丢）',
    /unknownOf\s*\(\s*prev\s*\)/.test(keepFn), 'unknownOf(prev) 命中=' + /unknownOf\s*\(\s*prev\s*\)/.test(keepFn));
  A('T1 前置：正常路径（out[c.key] = {…}）也在用 unknownOf(prev)（同一份合成逻辑）',
    /out\[c\.key\]\s*=\s*\{[\s\S]{0,600}unknownOf\(prev\)/.test(c));
  A('T1 前置：droppedRegions 断言还在（白名单误加 regions ⇒ 必须仍然红）',
    /droppedRegions/.test(c) && /重建会吃掉/.test(c));
}

/* ══════════════ T2 · 三道门禁的空真判据 ══════════════ */
console.log('\n══ T2 · 空真判据：有索引却 0 张卡 ⇒ 判红（不许 exit 0 假绿） ══');
{
  /* ② _作答门禁 */
  const ans = code(read('_作答门禁.mjs'));
  A('★ T2 _作答门禁 有 emptyButHasIndex 判据', /emptyButHasIndex/.test(ans));
  A('★ T2 _作答门禁 的 ok 不再只是 `block.length === 0`（空真会假绿）',
    /emptyButHasIndex/.test(ans) && /ok:\s*false/.test(ans),
    '空真分支的 ok 字段：' + (ans.match(/ok:\s*false[^,]*/g) || []).slice(0, 2).join(' | '));
  A('★ T2 _作答门禁 报红时写清归因（索引有 N 个文件但扫到 0 张卡）',
    /空真/.test(ans) && /索引有/.test(ans) && /扫到 0 张卡/.test(ans));
  /* ③ _配图门禁 */
  const fig = code(read('_配图门禁.mjs'));
  A('★ T2 _配图门禁 有 emptyButHasIndex 判据', /emptyButHasIndex/.test(fig));
  A('★ T2 _配图门禁 报红时写清归因', /空真/.test(fig) && /索引有/.test(fig) && /扫到 0 张卡/.test(fig));
  A('★ T2 _配图门禁 的 `清单 --json` 仍是纯 map（形状契约不许破）',
    /JSON\.stringify\(action\s*===\s*'清单'\s*\?\s*map\s*:/.test(fig));
  /* ④ _原卷台账 */
  const led = code(read('_原卷台账.mjs'));
  A('★ T2 _原卷台账 有 emptyButHasIndex 判据', /emptyButHasIndex/.test(led));
  A('★ T2 _原卷台账 报红时写清归因（索引文件数 + 台账条数）',
    /空真/.test(led) && /扫到索引文件/.test(led) && /扫到 0 张卡/.test(led));
  /* 行为级：合成一个"有索引、0 张卡"的库，三道门禁都必须 exit≠0 且输出点名"空真" */
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'gn-conv-'));
  const lib = path.join(tmp, 'lib');
  fs.mkdirSync(path.join(lib, '学生甲'), { recursive: true });
  fs.writeFileSync(path.join(lib, '学生甲', '_索引.json'),
    JSON.stringify({ student: '学生甲', subjects: {} }), 'utf8');
  fs.writeFileSync(path.join(lib, '_原卷台账.json'),
    JSON.stringify({ version: 1, cards: { '学生甲|M0001': { key: '学生甲|M0001', page: null, lost: true } } }), 'utf8');
  const env = Object.assign({}, process.env, { CTB_DATA: lib });
  for (const [tool, label] of [['_作答门禁.mjs', '作答契约'], ['_配图门禁.mjs', '配图'], ['_原卷台账.mjs', '原卷台账']]) {
    const r = spawnSync(process.execPath, [path.join(TOOLS, tool), '门禁'], { encoding: 'utf8', env, timeout: 120000 });
    const out = String(r.stdout || '') + String(r.stderr || '');
    A('★ T2 行为级：' + label + '门禁「有索引 0 张卡」⇒ exit≠0 且点名空真',
      r.status !== 0 && /空真/.test(out), 'exit=' + r.status + ' | ' + (out.split('\n').filter(l => /空真/.test(l))[0] || ''));
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}

/* ══════════════ T3 · 超时 + 杀进程树 ══════════════ */
console.log('\n══ T3 · 子进程超时：全部有 timeout；超时杀整棵进程树 ══');
{
  /* ① 共享模块存在且零副作用 */
  A('T3 前置：_子进程超时.mjs 存在', fs.existsSync(path.join(TOOLS, '_子进程超时.mjs')));
  const to = fs.existsSync(path.join(TOOLS, '_子进程超时.mjs')) ? code(read('_子进程超时.mjs')) : '';
  A('★ T3 共享模块零副作用（不解析 argv / 不读库根 / 不取锁）',
    !/process\.argv/.test(to) && !/libraryRoot\s*\(/.test(to) && !/acquireLibLock\s*\(/.test(to));
  A('★ T3 共享模块导出 killProcessTree（杀进程树）与 spawnSyncWithTimeout',
    /export function killProcessTree/.test(to) && /export function spawnSyncWithTimeout/.test(to));
  A('★ T3 Windows 用 taskkill /T /F 杀进程树', /taskkill/.test(to) && /\/T/.test(to) && /\/F/.test(to));

  /* ② 各工具的 spawn/exec 都带 timeout */
  const needTimeout = [
    ['_标记复习.mjs'], ['_盲解复核.mjs'], ['_体检.mjs'], ['_服务端.mjs'],
    ['_状态刷新.mjs'], ['生成状态.mjs'], ['_原卷台账.mjs'],
  ];
  for (const [f] of needTimeout) {
    const c = code(read(f));
    /* 超时来源：显式 `timeout:` 选项，或走共享档位（TIMEOUT.*）——两者都算"有超时" */
    const hasTimeout = /timeout\s*:/.test(c) || /TIMEOUT\.[A-Z_]+/.test(c)
      || /spawnSyncWithTimeout|spawnWithTimeout/.test(c);
    A('★ T3 ' + f + '：所有子进程调用都有超时（共享包装 / 直接 timeout）', hasTimeout,
      'timeout 字面量=' + /timeout\s*:/.test(c) + ' TIMEOUT 档位=' + /TIMEOUT\.[A-Z_]+/.test(c));
  }
  /* `_服务端.mjs` 的三处 spawn：都必须在超时分支里**杀进程树**（不许只 p.kill()） */
  const srvC = code(read('_服务端.mjs'));
  const killCalls = (srvC.match(/killProcessTree\s*\(/g) || []).length;
  const bareKills = (srvC.match(/\bp\.kill\s*\(/g) || []).length;
  A('★ T3 _服务端 的超时分支一律 killProcessTree（杀进程树），没有裸 p.kill()',
    killCalls >= 3 && bareKills === 0, 'killProcessTree=' + killCalls + ' 裸 p.kill=' + bareKills);
  /* ③ 行为级：永不退出的子进程必须被超时干掉，且**孙进程**不许继续跑 */
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'gn-conv-to-'));
  const marker = path.join(dir, 'mark.txt');
  fs.writeFileSync(marker, '');
  const gcCode = 'const fs=require("fs");setInterval(()=>fs.appendFileSync(process.argv[1],"G"),100)';
  const childCode = 'const{spawn}=require("child_process");spawn(process.execPath,["-e",' +
    JSON.stringify(gcCode) + ',process.argv[1]],{stdio:"ignore"});setInterval(()=>{},1000)';
  const probe = path.join(dir, 'probe.mjs');
  fs.writeFileSync(probe, [
    "import { spawnSyncWithTimeout } from 'file:///" + path.join(TOOLS, '_子进程超时.mjs').replace(/\\/g, '/') + "';",
    "const r = spawnSyncWithTimeout(process.execPath, ['-e', process.argv[2], process.argv[3]], { encoding: 'utf8' }, 2500);",
    "console.log(JSON.stringify({ timedOut: r.timedOut, treeKilled: r.treeKilled, reason: r.reason }));",
    '',
  ].join('\n'), 'utf8');
  const pr = spawnSync(process.execPath, [probe, childCode, marker], { encoding: 'utf8', timeout: 60000 });
  let probeJson = null;
  try { probeJson = JSON.parse(String(pr.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop()); } catch { }
  A('★ T3 行为级：永不退出的子进程 ⇒ 超时被识别（不是静默挂死）',
    !!(probeJson && probeJson.timedOut), probeJson ? probeJson.reason : ('探针没输出：' + String(pr.stderr || '').slice(0, 200)));
  A('★ T3 行为级：超时时**杀整棵进程树**（孙进程不再写盘）',
    !!(probeJson && probeJson.treeKilled), 'treeKilled=' + (probeJson && probeJson.treeKilled) + '｜' + (probeJson && probeJson.reason || '').slice(0, 160));
  await sleep(1200);
  const sizeAfter = fs.statSync(marker).size;
  await sleep(1200);
  const sizeLater = fs.statSync(marker).size;
  A('★ T3 行为级：超时后孙进程不再写盘（没有孤儿进程）',
    sizeAfter === sizeLater, '写入量 ' + sizeAfter + ' → ' + sizeLater);
  fs.rmSync(dir, { recursive: true, force: true });
}

/* ══════════════ T4 · --refresh 失败必须判红 ══════════════ */
console.log('\n══ T4 · --refresh 失败：主动作也判红（不许报成功但状态包没刷新） ══');
{
  for (const f of ['_标记复习.mjs', '_盲解复核.mjs']) {
    const c = code(read(f));
    A('★ T4 ' + f + '：区分 spawn 失败（status===null）与非零退出',
      /\.status\s*===\s*null/.test(c) && /\.status\s*!==\s*0/.test(c),
      (c.match(/\.status\s*[!=]==?\s*(?:null|0)/g) || []).join(' | '));
    A('★ T4 ' + f + '：超时时也判红', /timedOut/.test(c));
    A('★ T4 ' + f + '：失败时把 exitCode 置 1（主动作也判红）',
      /process\.exitCode\s*=\s*1/.test(c));
    A('★ T4 ' + f + '：明确告知"状态包未刷新，界面可能仍是旧数据"',
      /状态包\*\*未刷新\*\*/.test(c) && /旧数据/.test(c));
    A('★ T4 ' + f + '：不再用 stdio: \'ignore\' 把 stderr 吞掉',
      !/stdio:\s*'ignore'/.test(c) || /stdio:\s*\['ignore',\s*'pipe',\s*'pipe'\]/.test(c));
  }
}

/* ══════════════ T5 · 同一判据只有一份实现 ══════════════ */
console.log('\n══ T5 · 待办指纹 / 图形签名：两个消费方 import 同一个模块 ══');
{
  A('T5 前置：_待办指纹.mjs 存在', fs.existsSync(path.join(TOOLS, '_待办指纹.mjs')));
  A('T5 前置：_图形签名.mjs 存在', fs.existsSync(path.join(TOOLS, '_图形签名.mjs')));
  const fp = code(read('_待办指纹.mjs'));
  const sg = code(read('_图形签名.mjs'));
  A('★ T5 _待办指纹 零副作用（不解析 argv / 不读库根 / 不取锁）',
    !/process\.argv/.test(fp) && !/libraryRoot\s*\(/.test(fp) && !/acquireLibLock\s*\(/.test(fp));
  A('★ T5 _图形签名 零副作用',
    !/process\.argv/.test(sg) && !/libraryRoot\s*\(/.test(sg) && !/acquireLibLock\s*\(/.test(sg));
  A('★ T5 _待办指纹 导出 pendingHash / pendingFingerprintOf / pendingIsFresh',
    /export function pendingHash/.test(fp) && /export function pendingFingerprintOf/.test(fp) && /export function pendingIsFresh/.test(fp));
  A('★ T5 _图形签名 导出 figureSignatureOf（剥样式）/ figureSignatureV2（不剥）/ figureSignatureV3（+资产哈希）',
    /export function figureSignatureOf/.test(sg) && /export function figureSignatureV2/.test(sg) && /export function figureSignatureV3/.test(sg));

  const srv = code(read('_服务端.mjs'));
  const ref = code(read('_状态刷新.mjs'));
  A('★ T5 _服务端 import 了 _待办指纹（不再自己写 pendingHash 实现）',
    /import\s*\{[^}]*\bpendingHash\b[^}]*\}\s*from\s*'\.\/_待办指纹\.mjs'/.test(srv));
  A('★ T5 _状态刷新 import 了 _待办指纹（不再自己写 pendingFingerprint 实现）',
    /from\s*'\.\/_待办指纹\.mjs'/.test(ref));
  A('★ T5 _服务端 里没有本地 sha1 指纹实现（同一判据两份实现 ⇒ 必然漂移）',
    !/crypto\.createHash\('sha1'\)/.test(srv));
  A('★ T5 _状态刷新 里没有本地 sha1 指纹实现',
    !/crypto\.createHash\('sha1'\)/.test(ref));
  const ans = code(read('_作答门禁.mjs'));
  const blind = code(read('_盲解复核.mjs'));
  A('★ T5 _作答门禁 import 了 _图形签名（图形签名算法只有一份）',
    /from\s*'\.\/_图形签名\.mjs'/.test(ans));
  A('★ T5 _盲解复核 import 了 _图形签名',
    /from\s*'\.\/_图形签名\.mjs'/.test(blind));
  A('★ T5 _作答门禁 里没有本地 svg/img 抽取实现',
    !/matchAll\(\s*\/<svg/.test(ans) && !/matchAll\(\s*\/<img/.test(ans));
  A('★ T5 _盲解复核 里没有本地 svg/img 抽取实现',
    !/matchAll\(\s*\/<svg/.test(blind) && !/matchAll\(\s*\/<img/.test(blind));

  /* 行为级：两个口径都还在、且与历史实现逐字一致 */
  const M = require('node:module').createRequire(__filename)(path.join(TOOLS, '_图形签名.mjs'));
  const h = '<div><svg width="100" height="50" style="color:red"><rect/></svg><img src="a.png" width="20"></div>';
  const parts = [];
  for (const m of h.matchAll(/<svg[\s\S]*?<\/svg>/gi)) parts.push(m[0]);
  for (const m of h.matchAll(/<img\b[^>]*>/gi)) parts.push(m[0]);
  const histV2 = parts.map(s => s.replace(/\s+/g, ' ').trim()).join('\n');
  const histOf = parts.map(s => s.replace(/\s(?:width|height|style)\s*=\s*"[^"]*"/gi, '').replace(/\s+/g, ' ').trim()).join('\n');
  A('★ T5 行为级：figureSignatureV2 与历史（盲解）实现逐字一致（老卡指纹不失效）',
    M.figureSignatureV2(h) === histV2, JSON.stringify(M.figureSignatureV2(h)));
  A('★ T5 行为级：figureSignatureOf 与历史（作答契约）实现逐字一致（剥样式，防"修宽即失效"）',
    M.figureSignatureOf(h) === histOf, JSON.stringify(M.figureSignatureOf(h)));
  A('★ T5 行为级：两个口径**不同**（剥样式 vs 不剥）—— 统一后仍同时满足两个设计意图',
    M.figureSignatureOf(h) !== M.figureSignatureV2(h));
  const F = require('node:module').createRequire(__filename)(path.join(TOOLS, '_待办指纹.mjs'));
  const raw = Buffer.from('{"items":[]}');
  A('★ T5 行为级：pendingHash 与历史实现逐字一致（sha1 前 16 位）',
    F.pendingHash(raw) === crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16));
  /* ★ 参数形状：收**整个状态包**并自己取 `._pendingSrc`（2026-12-01 真踩过：
     调用方把"整个 state"当"记录"传 ⇒ rec.hash 恒 undefined ⇒ 永远判不 fresh
     ⇒ 每次都刷新+写盘，且服务端的判据失去意义 —— `neg-server-pending-fresh.cjs` 会红）。 */
  const rec = { mtimeMs: 1, size: 2, hash: 'abc' };
  A('★ T5 行为级：pendingIsFresh 收整个状态包 ⇒ 能正确取到 _pendingSrc（不会因传错形状而恒判 stale）',
    F.pendingIsFresh({ _pendingSrc: rec }, { mtimeMs: 9, size: 9, hash: 'abc' }) === true);
  A('★ T5 行为级：pendingIsFresh 收记录本身（老形状）也兼容',
    F.pendingIsFresh(rec, { mtimeMs: 9, size: 9, hash: 'abc' }) === true);
  A('★ T5 行为级：pendingIsFresh 无记录 ⇒ false（保守刷新一次）',
    F.pendingIsFresh(null, { mtimeMs: 1, size: 1, hash: 'x' }) === false);
  A('★ T5 行为级：pendingIsFresh 内容不同 ⇒ false',
    F.pendingIsFresh({ _pendingSrc: rec }, { mtimeMs: 9, size: 9, hash: 'zzz' }) === false);
  A('★ T5 行为级：pendingIsFresh 老记录（无 hash）且 stat 相等 ⇒ true（stat 退化口径）',
    F.pendingIsFresh({ _pendingSrc: { mtimeMs: 9, size: 9 } }, { mtimeMs: 9, size: 9, hash: 'zzz' }) === true);
}

/* ══════════════ T6 · 题库发现：一份实现 + 深度语义不变 ══════════════ */
console.log('\n══ T6 · 题库发现：两处消费方都不再各写一份 findIndexes ══');
{
  const disc = code(read('_题库发现.mjs'));
  A('T6 前置：_题库发现.mjs 导出 indexFiles 且**带 maxDepth 参数**',
    /export function indexFiles\s*\([^)]*maxDepth/.test(disc));
  A('T6 前置：_题库发现.mjs 导出 MAX_DEPTH_2（显式档位，消费方不写魔法数字）',
    /export const MAX_DEPTH_2/.test(disc));
  A('★ T6 _题库发现 零副作用',
    !/process\.argv/.test(disc) && !/libraryRoot\s*\(/.test(disc));
  A('★ T6 _题库发现 保留「作业/假期」跳过判据',
    /SKIP_DIR_RE\s*=\s*\/\(作业\|假期\)\//.test(disc));
  for (const f of ['_建学生.mjs', '生成状态.mjs']) {
    const c = code(read(f));
    A('★ T6 ' + f + '：import 了 _题库发现 的 indexFiles',
      /import\s*\{[^}]*\bindexFiles\b[^}]*\}\s*from\s*'\.\/_题库发现\.mjs'/.test(c));
    A('★ T6 ' + f + '：不再有本地 findIndexes 实现', !/function findIndexes\s*\(/.test(c));
    A('★ T6 ' + f + '：不再有本地 SKIP_DIR 名单', !/SKIP_DIR\b/.test(c));
    A('★ T6 ' + f + '：显式用 MAX_DEPTH_2（深度语义保持「最多 2 层」）', /MAX_DEPTH_2/.test(c));
  }
  /* 行为级：深度 2 与旧 findIndexes(base,2) 逐字对拍 */
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'gn-conv-lib-'));
  const mk = rel => { const d = path.join(tmp, rel); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, '_索引.json'), '{"student":"x"}', 'utf8'); };
  mk('学生甲'); mk(path.join('学生甲', '数学')); mk(path.join('学生甲', '数学', 'M0001')); mk('学生乙');
  mk(path.join('学生乙', '假期作业'));
  const D = require('node:module').createRequire(__filename)(path.join(TOOLS, '_题库发现.mjs'));
  const rel = a => a.map(f => path.relative(tmp, f).split(path.sep).join('/')).sort();
  const neu = rel(D.indexFiles(tmp, [], D.MAX_DEPTH_2));
  const expected = ['学生乙/_索引.json', '学生甲/_索引.json', '学生甲/数学/_索引.json'];
  A('★ T6 行为级：深度 2 的扫描范围 = 旧 findIndexes(base,2)（去掉「作业/假期」这一条）',
    JSON.stringify(neu) === JSON.stringify(expected), JSON.stringify(neu));
  A('★ T6 行为级：深度 2 **不**扫到第 3 层（语义没被放大）',
    !neu.some(x => x.split('/').length > 3), JSON.stringify(neu));
  A('★ T6 行为级：无限深度仍能扫到第 3 层（其余 8 个工具的历史行为不变）',
    rel(D.indexFiles(tmp)).some(x => x.split('/').length === 4));
  fs.rmSync(tmp, { recursive: true, force: true });
}

/* ══════════════ T7 · 已退休目录不许再被"跳过" ══════════════ */
console.log('\n══ T7 · _原图.mjs：已退休的 _影像备份 不许再出现在排除名单里 ══');
{
  const c = code(read('_原图.mjs'));
  A('★ T7 SCAN_EXCLUDE_DIRS 里没有 _影像备份（目录回来时必须被看见 ⇒ 与数据区门禁同口径）',
    !/SCAN_EXCLUDE_DIRS\s*=\s*new Set\(\[[^\]]*_影像备份/.test(c),
    (c.match(/SCAN_EXCLUDE_DIRS\s*=\s*new Set\(\[[^\]]*\]/) || [''])[0]);
  A('★ T7 SCAN_EXCLUDE_DIRS 里也没有 _影像备份 的其它写法（防"换个名字再跳一次"）',
    !/SCAN_EXCLUDE_DIRS[\s\S]{0,300}_影像备份/.test(c));
  A('★ T7 单份判据（cmdSingleHome）也不许再跳过 _影像备份',
    !/seg\[0\][^\n]*_影像备份/.test(c),
    (c.match(/if \(seg\[0\][^\n]*/g) || []).join(' | '));
  A('T7 前置：SCAN_EXCLUDE_DIRS 仍排除 _crops / tiles / _原图 / _快照（合法派生与自家目录）',
    /_crops/.test(c) && /tiles/.test(c) && /_原图/.test(c) && /_快照/.test(c));
  const dz = code(read('_数据区门禁.mjs'));
  A('T7 前置：_数据区门禁 的口径确实是「_影像备份 出现即红」',
    /_影像备份/.test(dz) && /出现即红/.test(dz));
}

/* ══════════════ T8 · 原子写 ══════════════ */
console.log('\n══ T8 · 原子写：服务端待办包 / 原图快照清单不许再裸写 ══');
{
  const srv = code(read('_服务端.mjs'));
  A('★ T8 _服务端 用 writeJsonAtomic 写待办包（不再是裸 writeFileSync）',
    /writeJsonAtomic\s*\(/.test(srv));
  A('★ T8 _服务端 不再用裸 writeFileSync 写待办包',
    !/writeFileSync\s*\(\s*tmp\s*,/.test(srv));
  const orig = code(read('_原图.mjs'));
  A('★ T8 _原图 用 writeTextAtomic 写快照清单（不再是裸 writeFileSync）',
    /writeTextAtomic\s*\(/.test(orig));
  A('★ T8 _原图 写快照清单那一处不再是裸 writeFileSync',
    !/writeFileSync\s*\(\s*path\.join\(SNAP_DIR/.test(orig));
  A('T8 前置：两个文件都 import 了 _安全写.mjs 的原子写函数',
    /from\s*'\.\/_安全写\.mjs'/.test(srv) && /from\s*'\.\/_安全写\.mjs'/.test(orig));
}

console.log(`\nRESULT=${fails ? 'FAIL(' + fails + ')' : 'PASS'}  断言=${total}  失败=${fails}`);
process.exit(fails ? 1 : 0);

})().catch(e => { console.error('用例自身异常：' + (e && e.stack || e)); process.exit(1); });
