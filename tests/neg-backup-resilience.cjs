#!/usr/bin/env node
/* 快照恢复的失败边界：只用临时合成库；Git 用临时索引/树对象，不需要提交或用户配置。 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');
const E = require('./_测试环境.cjs');
const tmp = E.allocTempDir('gn-testlib-');
process.env.CTB_DATA = tmp;
E.assertWritableLib('合成库快照恢复');
const env = { ...process.env };
for (const k of Object.keys(env)) if (/^GIT_|^CTB_LOCK_TOKEN$/i.test(k)) delete env[k];
Object.assign(env, {
  CTB_TXN_DIR: path.join(tmp, 'txn'), CTB_LEGACY_TXN_BASE: path.join(tmp, 'legacy'), LOCALAPPDATA: path.join(tmp, 'local'),
  GIT_CEILING_DIRECTORIES: tmp, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(tmp, 'no-global'),
  GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.quotePath', GIT_CONFIG_VALUE_0: 'false',
});
let total = 0, fails = 0;
function check(label, ok, result) {
  total++;
  if (!ok) fails++;
  console.log((ok ? '[OK] ' : '[FAIL] ') + label + (!ok && result ? ' → ' + result.stdout + result.stderr : ''));
}
function library(name) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir);
  return dir;
}
function run(dir, cmd, args, input) {
  const r = spawnSync(cmd, args, { cwd: dir, env: { ...env, CTB_DATA: dir }, input, encoding: 'utf8', windowsHide: true, timeout: 20000 });
  if (r.error || r.signal) throw r.error || new Error('异常退出：' + r.signal);
  return r;
}
const restore = (dir, ...args) => run(dir, process.execPath, [E.tool('_快照.mjs'), '--restore', ...args]);
function git(dir, args, input) {
  const r = run(dir, 'git', args, input);
  if (r.status !== 0) throw new Error('合成 Git 夹具失败：' + r.stderr);
  return r.stdout.trim();
}
const read = file => fs.readFileSync(file, 'utf8');
const key = '_原图台账.json';
const original = JSON.stringify({ objects: { a: { names: ['合成原名'] } } });
const current = JSON.stringify({ objects: { b: { names: ['合成更新'] } } });
const bak = '_备份-真源';

(async () => {
  const { backupJson, writeJsonAtomic } = await import(pathToFileURL(E.tool('_安全写.mjs')).href);
  {
    const dir = library('local'), file = path.join(dir, key);
    fs.writeFileSync(file, original);
    const backup = backupJson(file);
    fs.unlinkSync(file);
    const dry = restore(dir, key, '--dry');
    check('无 Git、目标已丢失：预览本地副本不落盘', dry.status === 0 && dry.stdout.includes(bak) && !fs.existsSync(file), dry);
    const r = restore(dir, key);
    check('无 Git、目标已丢失：从写前副本恢复原字节', r.status === 0 && fs.existsSync(file) && read(file) === original && read(backup) === original, r);
  }
  {
    const dir = library('students'), student = who => path.join(dir, who, '_索引.json');
    const make = (name, id) => ({ student: name, subjects: { 数学: { items: [{ id }] } } });
    for (const who of ['学生甲', '学生乙']) {
      writeJsonAtomic(student(who), make(who, 'M0001'));
      writeJsonAtomic(student(who), make(who, 'M0002'), { backup: true });
    }
    git(dir, ['init', '-q']);
    git(dir, ['add', '--', '学生甲/_索引.json']);
    const before = read(student('学生甲'));
    fs.unlinkSync(student('学生乙'));
    const r = restore(dir, '学生乙/_索引.json');
    check('明确给出乙的缺失路径：恢复乙，不按同名换人', r.status === 0 && fs.existsSync(student('学生乙')) &&
      JSON.stringify(JSON.parse(read(student('学生乙')))) === JSON.stringify(make('学生乙', 'M0001')), r);
    check('Git 唯一跟踪的甲索引逐字节未动', read(student('学生甲')) === before);
  }
  {
    const dir = library('neighbors'), file = path.join(dir, key), other = path.join(dir, '_原图台账-补充.json');
    fs.writeFileSync(file, current);
    fs.writeFileSync(other, original);
    const neighbor = backupJson(other);
    const r = restore(dir, key);
    check('同前缀的另一份台账不能充当恢复来源', r.status === 1 && /找不到.*可恢复来源/.test(r.stderr) && read(file) === current, r);
    fs.writeFileSync(path.join(dir, bak, '_原图台账-补充-pre-restore-.json.20261106210000.bak'), original);
    const otherPre = restore(dir, key);
    check('同前缀台账的恢复前留档也不能串用', otherPre.status === 1 && /找不到.*可恢复来源/.test(otherPre.stderr) && read(file) === current, otherPre);
    const old = backupJson(file, { keep: 1 });
    const last = backupJson(file, { keep: 1 });
    check('轮转保留同前缀其他真源的副本', fs.existsSync(neighbor) && read(neighbor) === original);
    check('轮转仍按 keep 只留本真源最新一份', old !== last && !fs.existsSync(old) && read(last) === current);
  }
  {
    const dir = library('git'), file = path.join(dir, key), archive = path.join(dir, bak);
    git(dir, ['init', '-q']);
    const tree = bytes => {
      const blob = git(dir, ['hash-object', '-w', '--stdin'], bytes);
      return git(dir, ['mktree'], '100644 blob ' + blob + '\t' + key + '\n');
    };
    const good = tree(original);
    fs.writeFileSync(file, current);
    fs.writeFileSync(archive, '合成障碍');
    const blocked = restore(dir, key, good);
    check('恢复前存档失败必须明确中止', blocked.status === 1 && /留档失败/.test(blocked.stderr), blocked);
    check('存档失败不覆盖现有台账和障碍文件', read(file) === current && read(archive) === '合成障碍');
    fs.unlinkSync(archive);
    fs.unlinkSync(file);
    const invalid = restore(dir, key, tree('{bad'));
    check('坏 JSON 恢复失败，原本不存在的目标不能留下坏文件', invalid.status === 1 && /不是合法 JSON/.test(invalid.stderr) && !fs.existsSync(file), invalid);
    fs.writeFileSync(file, current);
    const badKind = tree(JSON.stringify('非对象'));
    for (const force of [false, true]) {
      const args = force ? ['--force-restore', '--confirm-force=' + key] : [];
      const r = restore(dir, key, badKind, ...args);
      check((force ? '强制' : '普通') + '恢复也不能将台账对象换成字符串', r.status === 1 && /形状漂移/.test(r.stderr) && read(file) === current, r);
    }
    const ok = restore(dir, key, good);
    check('恢复正常对象成功且逐字节等于来源', ok.status === 0 && read(file) === original, ok);
    const copies = fs.readdirSync(archive).filter(n => n.includes('pre-restore'));
    check('每次覆盖前都独立留档，不互相覆盖', copies.length === 3 && copies.every(n => read(path.join(archive, n)) === current));
    const undo = restore(dir, key);
    check('本文件的恢复前留档仍可用于退回', undo.status === 0 && undo.stdout.includes('pre-restore') && read(file) === current, undo);
  }
})().catch(e => check('夹具执行完成：' + e.stack, false)).finally(() => {
  E.cleanupTempDirs();
  check('清理本轮合成库', !fs.existsSync(tmp));
  console.log('RESULT=' + (fails ? 'FAIL' : 'PASS') + ' 断言=' + total + ' 失败=' + fails);
  process.exitCode = fails ? 1 : 0;
});
