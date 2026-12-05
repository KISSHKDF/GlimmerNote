#!/usr/bin/env node
/* 抽屉 owner / 确认队列回归：真实 shell.js + 纯内存 DOM，不起服务、不读用户库。
 * 用法：node tests/neg-shell-drawer-owner.cjs
 * 外来抽屉替换确认框时，本轮 active 与 queued 确认按取消结算，不能留下隐藏 pending。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.resolve(__dirname, '..');
let passed = 0, failed = 0;
function A(name, ok, detail) {
  if (ok) passed++; else failed++;
  console.log((ok ? '[OK]   ' : '[FAIL] ') + name + (detail ? ' → ' + detail : ''));
}

function env(mutate) {
  const nodes = new Map(), handlers = new Map();
  function add(type, fn) {
    const list = handlers.get(type) || [];
    list.push(fn); handlers.set(type, list);
  }
  function remove(type, fn) {
    handlers.set(type, (handlers.get(type) || []).filter(x => x !== fn));
  }
  function node(id) {
    const el = {
      id, hidden: true, onclick: null, dataset: {}, style: {}, textContent: '',
      addEventListener() {}, setAttribute() {}, focus() {},
      click() { if (typeof this.onclick === 'function') return this.onclick({ target: this }); },
      _html: '', _children: [],
      set innerHTML(html) {
        this._html = String(html);
        for (const child of this._children) nodes.delete(child);
        this._children = [];
        for (const match of this._html.matchAll(/\bid="([^"]+)"/g)) {
          nodes.set(match[1], node(match[1])); this._children.push(match[1]);
        }
      },
      get innerHTML() { return this._html; },
    };
    return el;
  }
  for (const id of ['drawerWrap', 'drawer', 'drawerMask', 'lightbox', 'paletteWrap']) nodes.set(id, node(id));
  const ctx = {
    console, setTimeout, clearTimeout,
    localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    location: { href: 'file:///fixture/app/index.html', search: '', port: '', hash: '' },
    history: { replaceState() {} },
    document: {
      getElementById(id) { return nodes.get(id) || null; },
      querySelector() { return null; }, querySelectorAll() { return []; },
      createElement() { return node(''); },
      addEventListener: add, removeEventListener: remove,
      documentElement: { dataset: {} }, body: { dataset: {} },
    },
    addEventListener() {}, removeEventListener() {},
    getComputedStyle() { return { getPropertyValue() { return ''; } }; },
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const file of ['util.js', 'host.js', 'model.js', 'shell.js']) {
    let source = fs.readFileSync(path.join(ROOT, 'src/app/js', file), 'utf8');
    if (file === 'shell.js' && mutate) source = mutate(source);
    vm.runInContext(source, ctx, { filename: file });
  }
  const S = ctx.CTB.shell;
  S.toast = () => {};
  return {
    S, nodes, ctx,
    key(ev) { for (const fn of [...(handlers.get('keydown') || [])]) fn(Object.assign({ target: { tagName: 'BODY' }, preventDefault() {}, stopPropagation() {} }, ev)); },
    listenerCount: () => (handlers.get('keydown') || []).length,
    escape() {
      const ev = { key: 'Escape', target: { tagName: 'BODY' }, stopPropagation() {}, preventDefault() {} };
      for (const fn of [...(handlers.get('keydown') || [])]) fn(ev);
    },
    click(id) {
      const el = nodes.get(id);
      if (!el || typeof el.onclick !== 'function') throw new Error('按钮未绑定：' + id);
      el.click();
    },
  };
}
function track(promise) {
  const state = { value: 'pending', calls: 0 };
  promise.then(value => { state.value = value; state.calls++; });
  return state;
}
async function flush() { for (let i = 0; i < 6; i++) await Promise.resolve(); }

(async () => {
  for (const [name, action, expected] of [
    ['确定', e => e.click('cfOk'), true],
    ['取消', e => e.click('cfCancel'), false],
    ['关闭按钮', e => e.click('drawerClose'), false],
    ['遮罩', e => e.click('drawerMask'), false],
    ['Esc', e => e.escape(), false],
  ]) {
    const e = env(), listeners = e.listenerCount();
    const result = track(e.S.confirm({ title: name }));
    action(e); await flush();
    A(name + '只结算一次', result.value === expected && result.calls === 1, JSON.stringify(result));
    A(name + '释放 busy 与按键监听', !e.S.confirmBusy && e.listenerCount() === listeners);
    A(name + '关闭确认抽屉', e.nodes.get('drawerWrap').hidden === true);
  }

  {
    const e = env();
    const one = track(e.S.confirm({ title: 'one' }));
    const two = track(e.S.confirm({ title: 'two' }));
    const three = track(e.S.confirm({ title: 'three' }));
    e.click('cfOk'); await flush();
    A('FIFO：确定 one 后显示 two', one.value === true && two.value === 'pending' && /two/.test(e.nodes.get('drawer').innerHTML));
    e.click('cfCancel'); await flush();
    A('FIFO：取消 two 后显示 three', two.value === false && three.value === 'pending' && /three/.test(e.nodes.get('drawer').innerHTML));
    e.click('cfOk'); await flush();
    A('FIFO：队列完成无残留', three.value === true && !e.S.confirmBusy && e.S.confirmQueue.length === 0);
    A('FIFO：每个 Promise 只结算一次', [one, two, three].every(x => x.calls === 1));
  }

  for (const queuedCount of [0, 2]) {
    const e = env(), listeners = e.listenerCount();
    const results = [track(e.S.confirm({ title: 'active' }))];
    for (let i = 0; i < queuedCount; i++) results.push(track(e.S.confirm({ title: 'queued-' + i })));
    e.S.help(); await flush();
    A('帮助替换确认（排队 ' + queuedCount + '）：全部按取消结算', results.every(x => x.value === false && x.calls === 1), JSON.stringify(results));
    A('帮助替换确认（排队 ' + queuedCount + '）：无隐藏 busy/队列', !e.S.confirmBusy && e.S.confirmQueue.length === 0);
    A('帮助替换确认（排队 ' + queuedCount + '）：新 owner 仍可见', !e.nodes.get('drawerWrap').hidden && /帮助/.test(e.nodes.get('drawer').innerHTML));
    A('帮助替换确认（排队 ' + queuedCount + '）：旧 Esc 监听已释放', e.listenerCount() === listeners);
    e.S.closeDrawer();
    const next = track(e.S.confirm({ title: 'new confirm' }));
    const ok = e.nodes.get('cfOk');
    if (ok && typeof ok.onclick === 'function') ok.click();
    await flush();
    A('替换后可再次确认（排队 ' + queuedCount + '）', next.value === true && !e.S.confirmBusy, JSON.stringify(next));
  }

  {
    const e = env();
    const first = e.S.drawer({ title: '旧面板' });
    const second = e.S.drawer({ title: '新面板' });
    A('抽屉 owner 随打开递增，旧 owner 不再有效', first !== second && !e.S.drawerIsCurrent(first) && e.S.drawerIsCurrent(second));
    A('旧异步回调不能关闭新 owner', e.S.closeDrawer(first) === false && e.S.drawerIsCurrent(second));
    e.S.closeDrawer(second);
    A('关闭后 owner 立即失效', !e.S.drawerIsCurrent(second));
  }

  {
    const e = env();
    const M = e.ctx.CTB.model;
    e.S.render = () => {};
    e.ctx.CTB.views.review = { render() {} };
    e.ctx.CTB.views.bank = { render() {} };
    e.S.route('review');
    M.session = { queue: [{ key: '合成卡' }], idx: 0 };
    e.key({ key: 'b' });
    A('复习中的 B 交给局部遮答案快捷键，不跳题库', e.S.currentRoute() === 'review');
    M.session = null;
    e.key({ key: 'b', ctrlKey: true });
    A('Ctrl+B 不误触页面跳转', e.S.currentRoute() === 'review');
    e.key({ key: 'b', target: { tagName: 'DIV', isContentEditable: true } });
    A('可编辑文本中的 B 不跳页', e.S.currentRoute() === 'review');
    e.S.help();
    e.key({ key: 'b' });
    A('抽屉打开时单字母导航不穿透', e.S.currentRoute() === 'review');
    e.S.closeDrawer();
    e.key({ key: 'b' });
    A('没有会话与抽屉时 B 仍能打开题库', e.S.currentRoute() === 'bank');
  }

  {
    const marker = "if (drawerOwner !== null) S.closeDrawer(undefined, 'replace');";
    let mutated = false;
    const e = env(source => {
      if (source.split(marker).length !== 2) throw new Error('阴性锚点不唯一');
      mutated = true; return source.replace(marker, '/* 模拟旧版直接覆盖抽屉 */');
    });
    const result = track(e.S.confirm({ title: '旧确认' }));
    e.S.help(); await flush();
    A('阴性：旧版覆盖行为重现隐藏 pending 与 busy', mutated && result.value === 'pending' && e.S.confirmBusy);
  }

  console.log('RESULT=' + (failed ? 'FAIL' : 'PASS') + ' 断言=' + (passed + failed) + ' 失败=' + failed);
  process.exitCode = failed ? 1 : 0;
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
