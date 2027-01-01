#!/usr/bin/env node
/* 录题页：真实视图 + 合成内存 DOM/Host。用可控回包复现过期选图、乱序刷新和批次中断。 */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const { dom } = require('./neg-student-workflows.cjs');
const read = name => fs.readFileSync(path.join(__dirname, '../src/app/js', name), 'utf8');
const source = read('views/ingest.js');
const turn = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
function photo(name, hash = name[0]) {
  return { name, rel: '_收件箱/' + name, sha256: hash.repeat(64), bytes: 128 };
}
const a = photo('a.jpg'), b = photo('b.jpg'), c = photo('c.jpg');
function inbox(files, archived = []) {
  return { code: 0, out: JSON.stringify({ ok: true, total: files.length, archived, archivedCount: archived.length,
    batches: files.length ? [{ name: '合成批次', files }] : [] }) };
}
const tid = i => 't-20261231-101010-' + String(i).padStart(6, '0');
const ticket = i => ({ code: 0, out: '任务正文' + i, err: '任务记录：' + tid(i) });
const worksheet = { code: 0, out: JSON.stringify({ worksheet: '_录题/合成.md' }) };
function page() {
  const document = dom(), calls = [], packets = [];
  const $ = id => document.getElementById(id);
  const host = {
    list: async () => inbox([a, b, c]),
    assemble: async (_, i) => ticket(i),
    recipe(action, flags) {
      if (action === '收件箱') return this.list();
      if (action !== '组装') throw new Error('意外动作：' + action);
      calls.push(flags);
      return this.assemble(flags, calls.length);
    },
    worksheetWrite: async (...args) => { packets.push(args); return worksheet; },
  };
  const CTB = { host, shell: { toast() {}, refreshSub() {} }, views: { packs: { load: async () => ({ ok: true, packs: [] }) } },
    model: { student: () => '学生甲', students: () => ['学生甲', '学生乙'] } };
  const ctx = vm.createContext({ CTB, document, localStorage: { getItem: () => null, setItem() {} } });
  ctx.window = ctx;
  vm.runInContext(read('util.js'), ctx);
  vm.runInContext(source, ctx, { filename: 'ingest.js' });
  const view = CTB.views.ingest;
  const render = () => view.render(document.view);
  const boxes = () => document.querySelectorAll('input[data-rel]');
  const pick = (...photos) => {
    for (const file of photos) {
      const cb = boxes().find(el => el.dataset.rel === file.rel);
      cb.checked = true; cb.onchange();
    }
  };
  const selected = () => boxes().filter(el => el.checked).map(el => el.dataset.rel);
  const sent = () => calls.map(f => f.image);
  const change = (id, value) => { $(id).value = value; $(id).onchange(); };
  return { $, host, calls, packets, view, render, boxes, pick, selected, sent, change };
}

let total = 0, failed = 0;
function A(name, ok, detail) {
  total++; if (!ok) failed++;
  console.log((ok ? '[OK] ' : '[FAIL] ') + name + (!ok && detail !== undefined ? ' ' + JSON.stringify(detail) : ''));
}
const same = (actual, expected) => JSON.stringify(actual) === JSON.stringify(expected);

async function refreshSelection() {
  const e = page(); e.render(); await turn(); e.pick(a, b, c);
  const reply = deferred(); e.host.list = () => reply.promise;
  const refreshing = e.$('igRefresh').click();
  await e.$('igGen').onclick();
  A('刷新时旧列表不允许发任务，直接重入也无效', e.$('igGen').disabled && !e.calls.length, e.sent());
  reply.resolve(inbox([photo('b.jpg', 'e'), c], [a])); await refreshing;
  A('归档项被剔除，同名换图须重勾，未变化的勾选和提示保留',
    same(e.selected(), [c.rel]) && e.$('igPickHint').querySelector('b')?.textContent === '1', e.selected());
  await e.$('igGen').click();
  A('只提交可见且指纹未变的照片', same(e.sent(), [c.rel]) && e.calls[0].task === '1', e.sent());
  e.host.list = async () => inbox([], [c]);
  await e.$('igRefresh').click(); await e.$('igGen').click();
  A('归档后没有待办，预览不创建照片任务或工作单',
    !e.boxes().length && e.calls.filter(f => f.task || f.image).length === 1 && e.packets.length === 1, e.sent());
}

async function retryRead() {
  const e = page(); e.render(); await turn(); e.pick(a);
  e.host.list = async () => { throw new Error('合成读取错误'); };
  await e.$('igRefresh').click(); await e.$('igGen').onclick();
  A('读取失败明确给出原因，不能拿不可见的勾选生成任务',
    /合成读取错误/.test(e.$('igInboxBox').textContent) && /失败/.test(e.view.sub()) && e.$('igGen').disabled && !e.calls.length);
  e.host.list = async () => inbox([a]); await e.$('igRefresh')?.click();
  A('无需切页即可重试，恢复后不自动勾回旧照片',
    e.boxes().length === 1 && !e.selected().length && !e.$('igGen').disabled);
  if (e.boxes().length) { e.pick(a); await e.$('igGen').click(); }
  A('重试恢复后显式勾选才可提交', same(e.sent(), [a.rel]) && e.packets.length === 1 && e.$('igCopyDispatch') && same(e.selected(), [a.rel]), e.sent());
}

async function latestRead() {
  const e = page(), initial = deferred(); let reads = 0;
  e.host.list = () => { reads++; return initial.promise; };
  e.render(); e.view.onShow(); initial.resolve(inbox([a])); await turn();
  A('首屏渲染和切入钩子共用一次读取', reads === 1 && e.boxes().length === 1, reads);
  for (const fail of [false, true]) {
    const old = deferred(); e.host.list = () => old.promise;
    const slow = e.$('igRefresh').click();
    e.host.list = async () => inbox([b, c]); e.render(); e.view.onShow(); await turn();
    e.pick(c);
    if (fail) old.reject(new Error('旧请求失败')); else old.resolve(inbox([a]));
    await slow; await turn();
    A('重绘前的迟到' + (fail ? '失败' : '成功') + '不能回写列表、数量和勾选',
      e.view.pendingCount() === 2 && same(e.boxes().map(el => el.dataset.rel), [b.rel, c.rel]) &&
      same(e.selected(), [c.rel]) && !e.$('igGen').disabled, e.$('igInboxBox').textContent);
  }
}

async function overlap(finishFirst) {
  const e = page(), scan = deferred(), assemble = deferred();
  e.render(); await turn(); e.pick(a);
  e.host.list = () => scan.promise; e.host.assemble = () => assemble.promise;
  const active = e.$('igGen').click(), refresh = e.$('igRefresh').click();
  const finishTask = async () => { assemble.resolve(ticket(1)); await active; };
  const finishScan = async () => { scan.resolve(inbox([b])); await refresh; };
  if (finishFirst === '任务') await finishTask(); else await finishScan();
  const busy = e.$('igGen').disabled;
  const duplicate = e.$('igGen').onclick();
  if (finishFirst === '任务') await finishScan(); else await finishTask();
  await duplicate;
  A(finishFirst + '先返回不能解除另一操作的忙态，均结束后恢复',
    busy && !e.$('igGen').disabled && same(e.sent(), [a.rel]) && e.packets.length === 1 && !e.selected().length, e.sent());
}

async function partial(kind) {
  const e = page(); e.render(); await turn(); e.pick(a, b, c);
  e.host.assemble = async (flags, i) => {
    if (flags.image !== b.rel) return ticket(i);
    if (kind === '异常') throw new Error('第二张失败');
    return { code: 2, err: '第二张失败' };
  };
  await e.$('igGen').click();
  A(kind + '：中间照片失败不漏后续任务，逐张显示结果',
    same(e.sent(), [a.rel, b.rel, c.rel]) && /第二张失败/.test(e.$('igTaskBox').textContent) &&
    e.$('igTaskBox').querySelectorAll('tr').length === 3, e.sent());
  A(kind + '：工作单只包含成功任务，派发入口可见',
    same(e.packets, [[tid(1) + ',' + tid(3), '学生甲', '数学']]) && e.$('igCopyDispatch'), e.packets);
  A(kind + '：未手动调整选择时只留下失败照片', same(e.selected(), [b.rel]), e.selected());
  e.host.assemble = async (_, i) => ticket(i);
  await e.$('igGen').click();
  A(kind + '：直接重试不重复提交成功照片',
    same(e.sent(), [a.rel, b.rel, c.rel, b.rel]) && e.packets[1]?.[0] === tid(4), e.sent());
}

async function pendingBatch() {
  const e = page(), middle = deferred(), write = deferred();
  e.render(); await turn(); e.pick(a, b);
  e.host.assemble = async (flags, i) => flags.image === b.rel ? middle.promise : ticket(i);
  e.host.worksheetWrite = (...args) => { e.packets.push(args); return write.promise; };
  const running = e.$('igGen').click(); await turn();
  e.pick(c); await e.$('igGen').onclick();
  middle.reject(new Error('中途失败')); await turn();
  A('等待期间用户选择下一批，旧回包不覆写，也不多发任务',
    same(e.selected(), [a.rel, b.rel, c.rel]) && same(e.sent(), [a.rel, b.rel]), e.sent());
  await e.$('igMakePacket')?.onclick(); await e.$('igGen').onclick();
  A('生成与工作单在途时重复提交均无效', e.calls.length === 2 && e.packets.length === 1, e.packets);
  write.reject(new Error('合成写入失败')); await running;
  A('工作单失败可从原任务重试，主按钮解除忙态',
    !e.$('igGen').disabled && /合成写入失败/.test(e.$('igPacketBox')?.textContent));
  e.change('igStudent', '学生乙');
  A('切换学生不显示上一批任务或重试入口', !e.$('igMakePacket') && !e.$('igTaskBox').textContent.includes(tid(1)));
  e.change('igStudent', '学生甲'); e.change('igSubject', '物理');
  e.host.worksheetWrite = async (...args) => { e.packets.push(args); return worksheet; };
  await e.$('igMakePacket')?.click();
  A('切回后只重试原工作单，不重新组装，归属固定',
    e.calls.length === 2 && e.packets.length === 2 && same(e.packets[1], [tid(1), '学生甲', '数学']) && e.$('igCopyDispatch'), e.packets);
}

process.exitCode = 1;  // 未兑现的 Promise 不得让 Node 无断言退出却显示成功。
(async () => {
  await refreshSelection(); await retryRead(); await latestRead();
  await overlap('任务'); await overlap('刷新');
  await partial('异常'); await partial('非零退出'); await pendingBatch();
  console.log('RESULT=' + (failed ? 'FAIL' : 'PASS') + ' 断言=' + total + ' 失败=' + failed);
  process.exitCode = failed ? 1 : 0;
})().catch(e => { console.error(e.stack || e); process.exitCode = 1; });
