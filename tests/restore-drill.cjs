#!/usr/bin/env node
/**
 * 恢复能力演练：从零构造合成真源，走真实安全写与快照恢复。
 * 覆盖本地备份、git 历史、无恢复点、形状损坏与未知参数；不读取用户库。
 * 所有演练目录均登记到测试环境，正常退出和异常退出都会安全清理。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');
const E = require('./_测试环境.cjs');

let fails = 0, oks = 0;
const A = (label, cond, detail = '') => {
  if (cond) { oks++; console.log('  [OK]  ' + label + (detail ? '  → ' + detail : '')); }
  else { fails++; console.log('  [FAIL] ' + label + (detail ? '  → ' + detail : '')); }
};
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const output = r => String(r.stdout || '') + String(r.stderr || '') + (r.error ? '\n' + r.error.message : '');
const sandbox = E.allocTempDir('ctb-restore-drill-');
const mini = path.join(sandbox, 'repo');
fs.mkdirSync(mini);
const env = { ...process.env, CTB_DATA: mini, CTB_TXN_DIR: path.join(sandbox, '_txn'), GIT_CONFIG_NOSYSTEM: '1' };
delete env.CTB_LOCK_TOKEN;
// 外层 git 环境不能把这份隔离仓库的写入重定向到调用者的仓库。
for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[k];
const runG = (...args) => {
  const r = spawnSync('git', ['-C', mini, ...args], { encoding: 'utf8', env, windowsHide: true });
  if (r.status !== 0) throw new Error('演练 git ' + args.join(' ') + '：' + output(r));
  return String(r.stdout || '').trim();
};
const runSnap = (...args) => spawnSync(process.execPath, [E.tool('_快照.mjs'), ...args], {
  encoding: 'utf8', cwd: mini, env, windowsHide: true, timeout: 30000, maxBuffer: 16e6,
});
const commit = message => { runG('add', '-A'); runG('commit', '-q', '-m', 'data: ' + message); };
const history = rel => runG('log', '--format=%H', '--', rel).split(/\r?\n/).filter(Boolean);
const backups = file => {
  const dir = path.join(path.dirname(file), '_备份-真源');
  const key = path.basename(file).replace(/\.json$/, '') + '-';
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter(n => n.startsWith(key)).map(n => path.join(dir, n)) : [];
};

(async () => {
  const { writeJsonAtomic } = await import(pathToFileURL(E.tool('_安全写.mjs')).href);
  console.log('═══ ① 合成真源的恢复点覆盖：真实写前备份 + 隔离 git ═══');
  runG('init', '-q');
  runG('config', 'user.email', 'restore-drill@example.invalid');
  runG('config', 'user.name', 'restore-drill');
  runG('config', 'core.autocrlf', 'false');
  runG('config', 'commit.gpgsign', 'false');
  runG('config', 'core.hooksPath', path.join(sandbox, 'no-hooks'));
  A('隔离仓库根确为本次临时库', path.resolve(runG('rev-parse', '--show-toplevel')) === mini);

  const sources = [
    ['_组卷台账.json', { batches: [{ id: 'P-TEST-01', title: '合成演练卷' }] }],
    ['_待确认.json', { items: [{ id: 'T-TEST-01', status: '未确认' }] }],
    ['_配图台账.json', { cards: { '测试生|数学|M9001': { figure: '合成图' } } }],
    ['_原卷台账.json', { cards: { '测试生|数学|M9001': { page: '合成页' } } }],
    ['_原图台账.json', { objects: { ['0'.repeat(64)]: { names: ['合成原图'] } } }],
    ['_盲解双路.json', { lanes: { '测试生|数学|M9001': { a: '1', b: '1' } } }],
    ['_笔形台账.json', { items: [{ id: 'M9001', ink: '合成批注' }] }],
    ['测试生/_索引.json', { student: '测试生', subjects: { 数学: { items: [{ id: 'M9001', answer: '1' }] } } }],
  ];
  for (const [rel, obj] of sources) {
    const abs = path.join(mini, rel);
    writeJsonAtomic(abs, { ...obj, note: '写前合成版本' });
    const before = fs.readFileSync(abs);
    writeJsonAtomic(abs, { ...obj, note: '写后合成版本' }, { backup: true });
    A('写前副本逐字节保全 · ' + rel,
      backups(abs).some(f => fs.readFileSync(f).equals(before)), '真实 writeJsonAtomic(backup:true)');
  }
  for (const dir of ['_修订', '_撤卡留档']) {
    fs.mkdirSync(path.join(mini, dir));
    fs.writeFileSync(path.join(mini, dir, '演练记录.md'), '# 合成留档\n\n本记录仅供恢复演练。\n', 'utf8');
  }
  commit('合成真源恢复基线');
  const sourcePaths = [...sources.map(([rel]) => rel), '_修订', '_撤卡留档'];
  for (const rel of sourcePaths) {
    const abs = path.join(mini, rel);
    const local = fs.statSync(abs).isFile() ? backups(abs).length : 0;
    const git = history(rel).length;
    A('可恢复 · ' + rel, local > 0 || git > 0, '本地备份 ' + local + ' 份 / git 历史 ' + git + ' 个提交');
  }
  A('索引发现走合成学生目录', E.findIndexes(mini).includes('测试生/_索引.json'));

  console.log('\n═══ ② 仅本地备份：真实写前备份 → 破坏 → 快照回读 ═══');
  const localRel = '仅本地/_待确认.json';
  const localAbs = path.join(mini, localRel);
  writeJsonAtomic(localAbs, { items: [{ id: 'T-LOCAL-01', note: '合成备份原文' }] });
  const localGood = fs.readFileSync(localAbs);
  writeJsonAtomic(localAbs, { items: [{ id: 'T-LOCAL-02', note: '修改后的合成版本' }] }, { backup: true });
  A('本地分支前置：没有该文件的 git 历史', history(localRel).length === 0);
  A('本地分支前置：安全写确实留住旧字节', backups(localAbs).some(f => fs.readFileSync(f).equals(localGood)));
  const broken = '{ "items": [ ← 合成的截断 JSON';
  fs.writeFileSync(localAbs, broken, 'utf8');
  const localResult = runSnap('--restore', localRel);
  A('无 git 历史时从真实本地备份恢复成功', localResult.status === 0, output(localResult).trim());
  A('恢复来源确为 _备份-真源', /来源：.*_备份-真源/.test(output(localResult)));
  A('本地备份恢复后逐字节相等', fs.readFileSync(localAbs).equals(localGood));
  A('恢复前的坏文件仍留档可追溯', backups(localAbs).some(f => fs.readFileSync(f, 'utf8') === broken));

  console.log('\n═══ ③ 无任何恢复点必须拒绝，且当前文件不变 ═══');
  const missingRel = '无恢复点/_待确认.json';
  const missingAbs = path.join(mini, missingRel);
  writeJsonAtomic(missingAbs, { items: [{ id: 'T-NO-BACKUP' }] });
  const missingBefore = sha(missingAbs);
  const missing = runSnap('--restore', missingRel);
  A('无恢复点前置：本地备份和 git 都为空', backups(missingAbs).length === 0 && history(missingRel).length === 0);
  A('无恢复点必须判红并明确原因', missing.status === 1 && /找不到.*任何可恢复来源/.test(output(missing)), output(missing).trim());
  A('拒绝恢复没有改动当前真源', sha(missingAbs) === missingBefore);

  console.log('\n═══ ④ git 历史恢复：dry 零写入，真恢复逐字节一致 ═══');
  const dbRel = '_组卷台账.json';
  const dbAbs = path.join(mini, dbRel);
  const good = fs.readFileSync(dbAbs);
  fs.writeFileSync(dbAbs, broken, 'utf8');
  A('演练前置：当前内容确已破坏', !fs.readFileSync(dbAbs).equals(good));
  const beforeDry = sha(dbAbs);
  const dry = runSnap('--restore', dbRel, '--dry');
  A('--dry 成功且没有执行写入', dry.status === 0 && sha(dbAbs) === beforeDry, output(dry).trim());
  const restored = runSnap('--restore', dbRel);
  A('git 恢复命令 exit 0', restored.status === 0, output(restored).trim());
  A('git 恢复来源明确来自提交', /来源：最近含它的提交/.test(output(restored)));
  A('git 恢复后内容逐字节相等', fs.readFileSync(dbAbs).equals(good));
  const j = JSON.parse(fs.readFileSync(dbAbs, 'utf8'));
  A('恢复后的 batches 完整且保留合成题号', j.batches.length === 1 && j.batches[0].id === 'P-TEST-01');

  console.log('\n═══ ⑤ 历史坏形状 / 掏空版本必须拒绝并自动退回 ═══');
  for (const [label, badValue, diagnostic] of [
    ['batches 变字符串', { ...JSON.parse(good), batches: '这不是数组' }, /形状漂移/],
    ['batches 被掏空', { ...JSON.parse(good), batches: [] }, /内容被掏空/],
  ]) {
    fs.writeFileSync(dbAbs, JSON.stringify(badValue, null, 2) + '\n', 'utf8');
    commit(label);
    const badVersion = runG('rev-parse', 'HEAD');
    fs.writeFileSync(dbAbs, good);
    commit('正确合成版本');
    const beforeCount = runG('rev-list', '--count', 'HEAD');
    const rejected = runSnap('--restore', dbRel, badVersion);
    A(label + '恢复必须判红', rejected.status === 1 && diagnostic.test(output(rejected)), output(rejected).trim());
    A(label + '被拦后自动退回原字节', fs.readFileSync(dbAbs).equals(good));
    A(label + '被拦明确告知已自动退回', /已自动退回/.test(output(rejected)));
    A(label + '被拦没有偷偷产生 git 提交', runG('rev-list', '--count', 'HEAD') === beforeCount);
  }

  console.log('\n═══ ⑥ 未知参数必须 exit 2，文件和历史零变化 ═══');
  const beforeFlags = sha(dbAbs);
  const beforeCount = runG('rev-list', '--count', 'HEAD');
  for (const flag of ['--restor', '--resotre', '--recover', '--undo']) {
    const r = runSnap(flag);
    A('未知参数 ' + flag + ' → exit 2', r.status === 2 && /未知参数/.test(output(r)), 'status=' + r.status);
  }
  A('连发未知参数后真源未改动', sha(dbAbs) === beforeFlags);
  A('连发未知参数未产生新提交', runG('rev-list', '--count', 'HEAD') === beforeCount);
})().catch(e => {
  A('恢复演练执行完成', false, e.stack || String(e));
}).finally(() => {
  E.cleanupTempDirs();
  A('本进程登记的临时演练库已安全清理', !fs.existsSync(sandbox));
  console.log('\nRESULT=' + (fails === 0 ? 'PASS' : 'FAIL') + ' 断言=' + (oks + fails) + (fails ? ' 失败=' + fails : ''));
  process.exitCode = fails === 0 ? 0 : 1;
});
