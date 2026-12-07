#!/usr/bin/env node
/* 真实模型 + 内存存储：恢复坏草稿不覆盖现有会话、不清空原始证据。 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(ROOT, 'src/app/js', name), 'utf8');
const source = read('model.js');
const util = read('util.js');
let assertions = 0, failures = 0;
function A(name, ok) { assertions++; if (!ok) failures++; console.log((ok ? '[OK] ' : '[FAIL] ') + name); }
function boot(code = source) {
  const store = new Map();
  let writes = 0;
  const ctx = {
    console,
    localStorage: {
      getItem: k => store.has(k) ? store.get(k) : null,
      setItem: (k, value) => { writes++; store.set(k, String(value)); },
      removeItem: k => { writes++; store.delete(k); },
    },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(util, ctx);
  ctx.CTB.host = {};
  vm.runInContext(code, ctx);
  const M = ctx.CTB.model;
  M.applyState({
    data: [{ name: '测试生', subjects: [{ name: '数学', items: ['M0001', 'M0002'].map(id => ({ id, status: '在册', question: '合成题' })) }] }],
    admit: {}, blindFresh: {}, figState: {},
  });
  return { M, store, writes: () => writes };
}
const ref = id => ({ kid: '测试生', subject: '数学', id });
const result = id => ({ ...ref(id), res: '对', date: '2026-12-01', by: '家长', note: '合成笔记' });
function snapshot() {
  return { refs: [ref('M0001'), ref('M0002')], idx: 1, results: { '测试生|数学|M0001': result('M0001') } };
}
function failureProbe(raw, code = source) {
  const e = boot(code);
  e.M.startSession(e.M.cards.slice(1));
  e.M.sessionGrade('错');
  const session = e.M.session, before = JSON.stringify(session);
  e.store.set(e.M.SESSION_KEY, raw);
  const writes = e.writes();
  let error;
  try { e.M.restoreSession(); } catch (err) { error = err; }
  return {
    error,
    sameSession: e.M.session === session && JSON.stringify(e.M.session) === before,
    sameStorage: e.store.get(e.M.SESSION_KEY) === raw && e.writes() === writes,
  };
}
const bad = [
  ['JSON损坏', '{'],
  ['快照null', 'null'],
  ['refs缺失', JSON.stringify({})],
  ['refs空且仍有判分', JSON.stringify({ ...snapshot(), refs: [] })],
  ['refs含null', JSON.stringify({ ...snapshot(), refs: [null] })],
  ['refs缺身份', JSON.stringify({ ...snapshot(), refs: [{ id: 'M0001' }] })],
  ['进度小数', JSON.stringify({ ...snapshot(), idx: 0.5 })],
  ['进度越界', JSON.stringify({ ...snapshot(), idx: 3 })],
  ['results非映射', JSON.stringify({ ...snapshot(), results: [] })],
  ['results含null', JSON.stringify({ ...snapshot(), results: { '测试生|数学|M0001': null } })],
  ['判分状态非法', JSON.stringify({ ...snapshot(), results: { '测试生|数学|M0001': { ...result('M0001'), res: '通过' } } })],
  ['判分身份不在队列', JSON.stringify({ ...snapshot(), results: { '测试生|数学|M0003': result('M0003') } })],
  ['判分键不匹配', JSON.stringify({ ...snapshot(), results: { bad: result('M0001') } })],
  ['committed组为null', JSON.stringify({ ...snapshot(), committed: { '测试生|数学': null } })],
  ['committed列表为null', JSON.stringify({ ...snapshot(), committed: { '测试生|数学': { paperId: 'P20261201-01', list: null } } })],
  ['committed条目为null', JSON.stringify({ ...snapshot(), committed: { '测试生|数学': { paperId: 'P20261201-01', list: [null] } } })],
  ['gradeLog条目为null', JSON.stringify({ ...snapshot(), gradeLog: [null] })],
  ['skipped非映射', JSON.stringify({ ...snapshot(), skipped: 1 })],
];
for (const [name, raw] of bad) {
  const p = failureProbe(raw);
  A(name + '：抛出可读恢复错误', p.error && /复习会话恢复失败.*原草稿已保留/.test(p.error.message));
  A(name + '：现有会话和原始存储均不变', p.sameSession && p.sameStorage);
}
{
  const e = boot();
  A('没有草稿时不恢复、不写存储', e.M.restoreSession().restored === false && e.writes() === 0 && e.M.session === null);
  e.store.set(e.M.SESSION_KEY, JSON.stringify(snapshot()));
  const r = e.M.restoreSession();
  A('旧草稿缺gradeLog也可恢复判分及笔记', r.restored && e.M.session.idx === 1 && e.M.session.results['测试生|数学|M0001'].note === '合成笔记');
  e.M.sessionUndo();
  A('旧草稿恢复后可撤销', e.M.session.idx === 0 && e.M.sessionPendingCount() === 0);
}
{
  const e = boot();
  e.store.set(e.M.SESSION_KEY, JSON.stringify({ refs: [ref('M9999')], idx: 1, results: { '测试生|数学|M9999': result('M9999') } }));
  const r = e.M.restoreSession();
  A('合法草稿全部卡确已撤卡时保留既有不恢复、清键契约', !r.restored && r.dropped === 1 && !e.store.has(e.M.SESSION_KEY) && e.M.session === null);
}
{
  const e = boot();
  const s = snapshot();
  s.quick = true;
  s.refs.push({ ...ref('M0001'), _rq: 1 });
  s.committed = { '测试生|数学': { paperId: 'P20261201-01', list: [result('M0001')] } };
  e.store.set(e.M.SESSION_KEY, JSON.stringify(s));
  e.M.cards = e.M.cards.filter(x => x.card.id === 'M0001');
  const r = e.M.restoreSession();
  A('删卡后仍保留存活题、重做标记和速测身份', r.restored && r.dropped === 1 && e.M.session.quick && e.M.session.queue.length === 2 && e.M.session.queue[1]._rq === 1);
  A('已建批判定保留且不重复出现在results', e.M.session.committed['测试生|数学'].paperId === 'P20261201-01' && e.M.sessionPendingCount() === 1 && Object.keys(e.M.session.results).length === 0);
}
{
  const unsafe = source.replace('    validateSessionSnapshot(saved);', '')
    .replace('    const candidate = {', '    const candidate = M.session = {');
  A('旧行为阴性锚点可移除校验并提前覆盖会话', unsafe !== source && source.split('    validateSessionSnapshot(saved);').length === 2 && source.split('    const candidate = {').length === 2);
  const raw = JSON.stringify({ ...snapshot(), committed: { bad: null } });
  const p = failureProbe(raw, unsafe);
  A('旧行为暴露半恢复会话，现有会话保留判据确实失败', p.error && !p.sameSession && p.sameStorage && !/复习会话恢复失败/.test(p.error.message));
}
A('用例没有改写磁盘模型源码', read('model.js') === source);
console.log('RESULT=' + (failures ? 'FAIL' : 'PASS') + ' 断言=' + assertions + ' 失败=' + failures);
process.exitCode = failures ? 1 : 0;
