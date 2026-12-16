#!/usr/bin/env node
/* 学生流程行为回归：真实视图 + 合成内存 DOM/通道；不启动服务、不读写用户库。
 * 阴性对照只改内存源码，恢复旧默认/实时归属/全库待办行为后，原判据必须失败。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(ROOT, 'src/app/js', name), 'utf8');
const ingestSource = read('views/ingest.js'), pendingSource = read('views/pending.js');
let passed = 0, failed = 0;
function A(name, ok, detail) {
  if (ok) passed++; else failed++;
  console.log((ok ? '[OK]   ' : '[FAIL] ') + name + (detail === undefined ? '' : ' → ' + JSON.stringify(detail)));
}
const decode = s => String(s).replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
function simple(el, selector) {
  const tag = selector.match(/^[a-z][\w-]*/i);
  if (tag && el.tagName !== tag[0].toUpperCase()) return false;
  for (const m of selector.matchAll(/#([\w-]+)/g)) if (el.id !== m[1]) return false;
  for (const m of selector.matchAll(/\.([\w-]+)/g)) if (!el.classList.contains(m[1])) return false;
  for (const m of selector.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)) {
    const actual = el.getAttribute(m[1]);
    if (actual == null || (m[2] !== undefined && actual !== m[2])) return false;
  }
  return true;
}
function matches(el, selector) {
  return selector.split(',').some(part => {
    const parts = part.trim().split(/\s+/);
    let cur = el;
    if (!simple(cur, parts.pop())) return false;
    while (parts.length) {
      const wanted = parts.pop(); cur = cur.parentNode;
      while (cur && !simple(cur, wanted)) cur = cur.parentNode;
      if (!cur) return false;
    }
    return true;
  });
}
function dom() {
  function node(tag = 'div') {
    const n = {
      tagName: tag.toUpperCase(), id: '', className: '', attrs: {}, dataset: {}, style: {},
      children: [], parentNode: null, value: '', checked: false, disabled: false, hidden: false,
      _html: '', _text: '', onclick: null, onchange: null, oninput: null,
      setAttribute(k, v) {
        v = String(v); this.attrs[k] = v;
        if (k === 'id') this.id = v;
        if (k === 'class') this.className = v;
        if (k === 'value') this.value = v;
        if (k === 'checked') this.checked = true;
        if (k === 'disabled') this.disabled = true;
        if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
      },
      getAttribute(k) { return Object.hasOwn(this.attrs, k) ? this.attrs[k] : null; },
      appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
      querySelectorAll(selector) {
        const out = [];
        function walk(p) { for (const c of p.children) { if (matches(c, selector)) out.push(c); walk(c); } }
        walk(this); return out;
      },
      querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
      closest(selector) { let cur = this; while (cur) { if (matches(cur, selector)) return cur; cur = cur.parentNode; } return null; },
      contains(c) { while (c) { if (c === this) return true; c = c.parentNode; } return false; },
      click() { if (!this.disabled && this.onclick) return this.onclick({ target: this, preventDefault() {}, stopPropagation() {} }); },
      focus() {}, scrollIntoView() {}, addEventListener() {}, removeEventListener() {},
    };
    n.classList = {
      contains: c => n.className.split(/\s+/).includes(c),
      toggle(c, on) { const set = new Set(n.className.split(/\s+/).filter(Boolean)); if (on === undefined) on = !set.has(c); if (on) set.add(c); else set.delete(c); n.className = [...set].join(' '); },
      add(c) { this.toggle(c, true); }, remove(c) { this.toggle(c, false); },
    };
    Object.defineProperty(n, 'textContent', {
      get() { return this._text + this.children.map(c => c.textContent).join(''); },
      set(text) { this._text = String(text); this.children = []; },
    });
    Object.defineProperty(n, 'innerHTML', {
      get() { return this._html; },
      set(html) {
        this._html = String(html); this._text = ''; this.children = [];
        const stack = [this];
        for (const token of this._html.matchAll(/<!--[\s\S]*?-->|<[^>]+>|[^<]+/g)) {
          const t = token[0];
          if (t.startsWith('<!--')) continue;
          if (t.startsWith('</')) { if (stack.length > 1) stack.pop(); continue; }
          if (!t.startsWith('<')) { stack[stack.length - 1]._text += decode(t); continue; }
          const open = /^<([\w-]+)/.exec(t); if (!open) continue;
          const c = node(open[1]);
          const attrs = t.slice(open[0].length, t.length - 1);
          for (const a of attrs.matchAll(/([\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) c.setAttribute(a[1], decode(a[2] ?? a[3] ?? a[4] ?? ''));
          stack[stack.length - 1].appendChild(c);
          if (!/^(INPUT|IMG|BR|HR|META|LINK)$/.test(c.tagName) && !t.endsWith('/>')) stack.push(c);
        }
        for (const sel of (this.tagName === 'SELECT' ? [this] : []).concat(this.querySelectorAll('select'))) {
          const options = sel.querySelectorAll('option');
          const opt = options.find(o => o.getAttribute('selected') != null) || options[0];
          sel.value = opt ? (opt.getAttribute('value') ?? opt.textContent) : '';
        }
      },
    });
    return n;
  }
  const body = node('body'), view = body.appendChild(node()); view.setAttribute('id', 'view');
  return {
    body, view, createElement: node, documentElement: { dataset: {} },
    getElementById(id) { return body.querySelector('#' + id); },
    querySelector(s) { return body.querySelector(s); }, querySelectorAll(s) { return body.querySelectorAll(s); },
    addEventListener() {}, removeEventListener() {},
  };
}
const inbox = { total: 2, batches: [{ name: '合成批次', files: ['one.jpg', 'two.jpg'].map((name, i) => ({ name, rel: '_收件箱/' + name, bytes: 100, sha256: String(i).repeat(64) })) }] };
function env(source, viewName) {
  const document = dom(), storage = new Map(), messages = [], galleries = [];
  const lightboxIndexes = [], pendingAdds = [];
  let drawer = null;
  const H = {
    mode: 'shell', asset: x => 'fixture/' + x, relPath: x => x,
    recipe: async action => {
      if (action === '收件箱') return { code: 0, out: JSON.stringify(inbox) };
      throw new Error('禁止未打桩通道：' + action);
    },
    pendingAdd: async fields => { pendingAdds.push(fields); return { ok: false, error: '合成夹具阻止写盘' }; },
  };
  const S = {
    toast: (...args) => messages.push(args), routeParam: () => null, refreshSub() {},
    lightbox: (items, idx) => { galleries.push(items); lightboxIndexes.push(idx); },
    drawer: options => {
      drawer = options;
      const shell = document.createElement('div');
      shell.innerHTML = options.body + options.footer;
      document.body.appendChild(shell);
      options.onMount && options.onMount(shell);
    },
    closeDrawer() {},
  };
  const ctx = {
    console, document, CTB: { host: H, shell: S, views: {} },
    localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    setTimeout() { return 0; }, clearTimeout() {},
  };
  ctx.window = ctx; vm.createContext(ctx);
  vm.runInContext(read('util.js'), ctx, { filename: 'util.js' });
  vm.runInContext(read('model.js'), ctx, { filename: 'model.js' });
  ctx.CTB.model.applyState({ data: ['孩子A', '孩子B'].map(name => ({ name, subjects: [] })), pending: { items: [], doneItems: [] }, figState: {}, blindFresh: {}, admit: {} });
  ctx.CTB.views.packs = { load: async () => ({ ok: true, packs: [{ id: 'fixture', version: '1.0.0', enabled: true }] }), srcText: () => '合成经验包' };
  const instrumented = viewName === 'pending'
    ? source.replace(/\}\)\(\);\s*$/, 'V.__openLbAt = openLbAt;})();')
    : source;
  if (viewName === 'pending' && !instrumented.includes('V.__openLbAt = openLbAt;')) throw new Error('待办测试挂钩锚点失效');
  vm.runInContext(instrumented, ctx, { filename: viewName + '.js' });
  S.render = () => ctx.CTB.views[viewName].render(document.view);
  return { ctx, document, H, S, M: ctx.CTB.model, V: ctx.CTB.views[viewName], messages, galleries, lightboxIndexes, pendingAdds, drawer: () => drawer, $: id => document.getElementById(id) };
}
async function flush() { for (let i = 0; i < 12; i++) await Promise.resolve(); }
function change(e, id, value) { const el = e.$(id); el.value = value; if (el.onchange) el.onchange({ target: el }); }
async function selection(source) {
  const e = env(source, 'ingest'); e.M.student('孩子B'); e.S.render(); await flush();
  const first = e.$('igStudent').value;
  change(e, 'igStudent', '孩子A'); e.S.render(); await flush();
  const redraw = e.$('igStudent').value;
  e.M.student('孩子A'); e.S.render(); await flush();
  const scopeA = e.$('igStudent').value;
  change(e, 'igStudent', '孩子B'); e.S.render(); await flush();
  const memoryB = e.$('igStudent').value;
  e.M.student('孩子B'); e.S.render(); await flush();
  const scopeB = e.$('igStudent').value;
  e.M.student('全部'); e.S.render(); await flush();
  return { first, redraw, scopeA, memoryB, scopeB, all: e.$('igStudent').value };
}
async function batch(source) {
  const e = env(source, 'ingest'); e.M.student('孩子A'); e.S.render(); await flush();
  for (const cb of e.document.view.querySelectorAll('input[data-rel]')) { cb.checked = true; cb.onchange({ target: cb }); }
  const card = e.document.view.querySelector('input[data-pack]'); card.value = 'one'; card.oninput();
  const calls = [], packets = [];
  let release;
  const result = i => ({ code: 0, out: '合成任务正文', err: '任务记录：t-20261205-00000' + i + '-aaaaaa' });
  e.H.recipe = (action, flags) => {
    if (action === '收件箱') return Promise.resolve({ code: 0, out: JSON.stringify(inbox) });
    if (action !== '组装') throw new Error('禁止未打桩通道：' + action);
    calls.push({ ...flags });
    return calls.length === 1 ? new Promise(resolve => { release = resolve; }) : Promise.resolve(result(2));
  };
  e.H.worksheetWrite = async (...args) => { packets.push(args); return { code: 0, out: JSON.stringify({ worksheet: 'fixture/worksheet.md' }) }; };
  const work = e.$('igGen').click(); await flush();
  change(e, 'igStudent', '孩子B'); change(e, 'igSubject', '物理'); change(e, 'igConflict', 'all');
  card.value = 'two'; card.oninput();
  e.M.student('孩子B'); e.S.render(); await flush();
  const busyOnRedraw = e.$('igGen').disabled;
  await e.$('igGen').onclick();
  const beforeRelease = calls.length;
  release(result(1)); await work; await flush();
  const enabledAfter = !e.$('igGen').disabled;
  const isolated = !e.$('igMakePacket') && !e.$('igTaskBox').textContent.includes('t-20261205');
  e.M.student('孩子A'); e.S.render(); await flush();
  const restored = e.$('igTaskBox').querySelector('[data-ingest-owner="孩子A"]') && e.$('igMakePacket');
  await e.$('igMakePacket').click();
  return { calls, packets, busyOnRedraw, beforeRelease, enabledAfter, isolated, restored: !!restored };
}
const entry = (id, student, askWho, kind = '其他', done = false) => ({
  id, student, askWho, kind, question: '合成待办 ' + id, source: '合成来源',
  status: done ? '已确认' : '未确认', closed: false, raisedAt: '2026-01-01', resolvedAt: '2026-12-01',
  evidence: id + '.jpg', evidenceOk: true,
});
function pendingFixture(e) {
  const open = [entry('T101', '孩子A', '孩子', '错因口述'), entry('T102', '孩子B', '老师'), entry('T103', '', '系统', '系统维护'), entry('T104', '', '孩子')];
  const done = [entry('T201', '孩子A', '孩子', '错因口述', true), entry('T202', '孩子B', '老师', '其他', true), entry('T203', '', '系统', '系统维护', true)];
  e.M.state.pending = { items: open, doneItems: done, noQref: ['T101', 'T102'], noBox: ['T102', 'T103'], dupId: [{ id: 'T102', count: 2 }] };
  /* 模型接口按全库提供；明确验证视图自己的范围判据，不依赖其他并行修复。 */
  e.M.pendingOpen = () => open;
  e.M.pendingDone = () => done;
}
function ids(e) { return e.$('pdList').querySelectorAll('.pd-item').map(n => n.id.slice(3)).sort(); }
function pending(source, student) {
  const e = env(source, 'pending'); pendingFixture(e); e.M.student(student); e.S.render();
  const openIds = ids(e), sub = e.V.sub(), html = e.document.view.innerHTML;
  const asks = e.document.view.querySelectorAll('[data-ask]');
  const native = asks.every(n => n.tagName === 'BUTTON') && e.$('pdKinds').querySelectorAll('.chip').every(n => n.tagName === 'BUTTON');
  const count = asks.find(n => n.dataset.ask === '全部').textContent;
  const askCounts = Object.fromEntries(asks.map(n => [n.dataset.ask, n.textContent]));
  const globalLabel = e.$('pd-T103')?.textContent.includes('全局系统项');
  e.document.querySelector('#pd-T101 [data-zoom]')?.click();
  const gallery = (e.galleries[0] || []).map(x => x.title);
  e.$('pdDone').checked = true; e.$('pdDone').onchange({ target: e.$('pdDone') });
  const doneIds = ids(e);
  const kind = e.$('pdKinds').querySelectorAll('.chip').find(n => n.dataset.v === '错因口述'); kind.click();
  const kindIds = ids(e);
  e.$('pdKinds').querySelectorAll('.chip').find(n => n.dataset.v === '全部').click();
  e.document.view.querySelectorAll('[data-ask]').find(n => n.dataset.ask === '系统').click();
  const systemIds = ids(e);
  return { openIds, doneIds, kindIds, systemIds, sub, html, native, count, askCounts, globalLabel, gallery };
}
function pendingImageFallback(source) {
  const e = env(source, 'pending');
  const done = entry('T801', '孩子A', '孩子', '錯誤已辦結', true);
  const derived = Object.assign(entry('T802', '孩子A', '孩子', '红字异议'), { derived: true });
  const open = [entry('T800', '孩子A', '孩子', '普通待办'), derived];
  e.M.pendingOpen = () => open;
  e.M.pendingDone = () => [done];
  e.M.student('孩子A'); e.S.render();
  e.$('pdDone').checked = true; e.$('pdDone').onchange({ target: e.$('pdDone') });
  for (const id of ['T801', 'T802']) {
    e.document.querySelector('#pd-' + id + ' [data-zoom]').click();
  }
  return e;
}
async function pendingGalleryActions(source) {
  const e = env(source, 'pending');
  const open = [entry('T901', '孩子A', '孩子'), entry('T902', '孩子A', '孩子'), entry('T903', '孩子A', '孩子')];
  const done = [];
  e.M.pendingOpen = () => open;
  e.M.pendingDone = () => done;
  e.M.student('孩子A');
  let currentIndex = 0;
  e.S.lbIndex = () => currentIndex;
  e.S.lightbox = (items, index) => { e.galleries.push(items); currentIndex = index; };
  e.H.pendingResolve = async resolves => {
    const r = resolves[0], at = open.findIndex(p => p.id === r.id);
    if (at < 0) return { ok: false, error: 'not found' };
    const [p] = open.splice(at, 1); done.push(Object.assign({}, p, { status: '已确认' }));
    return { ok: true, results: [{ id: r.id, status: 'ok' }], state: { data: [], pending: { items: open, doneItems: done }, figState: {}, blindFresh: {}, admit: {} } };
  };
  e.M.applyState = state => { e.M.state = state; };
  e.S.render();

  e.V.__openLbAt('T902');
  const secondEntry = e.galleries.at(-1)?.[1];
  const secondActionable = !!secondEntry && /data-lbsolve/.test(secondEntry.foot) && typeof secondEntry.onMount === 'function';

  e.V.__openLbAt('T901');
  const firstEntry = e.galleries.at(-1)?.[0];
  const box = e.document.createElement('div'); box.innerHTML = firstEntry.foot; firstEntry.onMount(box);
  box.querySelector('#lbAns').value = '合成办结结论';
  await box.querySelector('[data-lbsolve]').click();
  const advanced = e.galleries.at(-1)?.[0];
  return { secondActionable, advancedTo: advanced?.title || '', advancedActionable: !!advanced && /data-lbsolve/.test(advanced.foot) && typeof advanced.onMount === 'function' };
}
async function addPendingWithBox(source, value) {
  const e = env(source, 'pending'); e.M.student('孩子A'); e.S.render();
  e.V.render(e.document.view);
  e.$('pdAdd').click();
  e.$('paQ').value = '合成框坐标问题';
  e.$('paBox').value = value;
  await e.$('paOk').click(); await flush();
  return e;
}
function replaceOnce(src, from, to) {
  if (src.split(from).length !== 2) throw new Error('变异锚点必须唯一：' + from.slice(0, 80));
  return src.replace(from, to);
}
module.exports = { dom };
if (require.main === module) (async () => {
  const selected = await selection(ingestSource);
  A('录题默认跟随当前孩子B', selected.first === '孩子B', selected);
  A('同一范围重绘保留显式选择（两个方向）', selected.redraw === '孩子A' && selected.memoryB === '孩子B');
  A('切换顶栏范围采用新范围，全部保留最近选择', selected.scopeA === '孩子A' && selected.scopeB === '孩子B' && selected.all === '孩子B');
  const empty = env(ingestSource, 'ingest'); empty.M.state.data = []; empty.S.render(); await flush();
  A('空库孩子下拉禁用且无伪造默认学生', empty.$('igStudent').disabled && empty.$('igStudent').value === '');
  const generated = await batch(ingestSource);
  A('两张图均沿用点击时的学生和学科', generated.calls.length === 2 && generated.calls.every(c => c.student === '孩子A' && c.subject === '数学'), generated.calls);
  A('选卡和冲突策略也沿用批次快照', generated.calls.every(c => c.cards === 'fixture/one@1.0.0' && c.cardConflict === 'deny'));
  A('自动和手动工作单都使用生成时归属', generated.packets.length === 2 && generated.packets.every(p => p[1] === '孩子A' && p[2] === '数学'), generated.packets);
  A('重绘中生成按钮仍忙且拒绝重入，结束恢复', generated.busyOnRedraw && generated.beforeRelease === 1 && generated.enabledAfter);
  A('异步完成不把孩子A任务投进孩子B页面，回A可恢复带归属的任务', generated.isolated && generated.restored);
  const pa = pending(pendingSource, '孩子A'), pb = pending(pendingSource, '孩子B'), all = pending(pendingSource, '全部');
  A('待办孩子A只含本人及全局系统项', pa.openIds.join(',') === 'T101,T103', pa.openIds);
  A('待办孩子B只含本人及全局系统项', pb.openIds.join(',') === 'T102,T103', pb.openIds);
  A('全部范围保留全部待办', all.openIds.join(',') === 'T101,T102,T103,T104', all.openIds);
  A('已办结也过滤学生，全局系统项保留', pa.doneIds.join(',') === 'T101,T103,T201,T203', pa.doneIds);
  A('类型筛选同时约束已办结和未办结', pa.kindIds.join(',') === 'T101,T201', pa.kindIds);
  A('分区和顶栏计数与学生范围一致', pa.count.includes('Σ 2') && /未办结 2 条.*欠账 2 条/.test(pa.sub), { count: pa.count, sub: pa.sub });
  A('问谁分区计数排除另一孩子，按钮仍能筛选', / 0问老师/.test(pa.askCounts['老师']) && / 1问系统/.test(pa.askCounts['系统']) && pa.systemIds.join(',') === 'T103', pa.askCounts);
  A('欠账不泄露另一学生编号', !pa.html.includes('T202') && pa.html.includes('T201') && pa.html.includes('T203'));
  A('诊断数量与重号提示按范围过滤', /缺题号 1 条、缺红框 1 条/.test(pa.html) && !pa.html.includes('台账编号重号'), pa.html.match(/缺题号[^<]+/)?.[0]);
  A('全局系统项明确标识', pa.globalLabel);
  A('画廊只包含本人及全局系统项', pa.gallery.length === 2 && pa.gallery.some(t => t.includes('T101')) && pa.gallery.some(t => t.includes('全局系统项')) && pa.gallery.every(t => !t.includes('T102')), pa.gallery);
  A('问谁和类型使用原生button', pa.native);

  const fallback = pendingImageFallback(pendingSource);
  A('已办结图找不到可办结画廊项时，只读打开它自身图片且不带办结入口',
    fallback.galleries.length === 2 && fallback.galleries.every((items, i) => items.length === 1 &&
      items[0].src === 'fixture/T80' + (i + 1) + '.jpg' && /只读查看/.test(items[0].foot) &&
      !/data-lbsolve|data-lbvoid/.test(items[0].foot) && !items[0].onMount),
    fallback.galleries.map(items => ({ src: items[0] && items[0].src, foot: items[0] && items[0].foot })));
  A('画廊回落保留点击条目定位，不回落到普通待办第0项',
    fallback.lightboxIndexes.join(',') === '0,0' && fallback.galleries.every(items => !items[0].title.includes('T800')),
    fallback.lightboxIndexes);

  const galleryActions = await pendingGalleryActions(pendingSource);
  A('普通未办结画廊的第2条仍可办结（map 索引不得误作只读参数）', galleryActions.secondActionable, galleryActions);
  A('办结第1条后自动推进到下一条，后续仍保留办结操作',
    galleryActions.advancedTo.includes('T902') && galleryActions.advancedActionable, galleryActions);

  const badBox = await addPendingWithBox(pendingSource, '0.1,0.1,0.2,0.2');
  A('新增待办拒绝把 0~1 归一化数当证据图像素写入',
    badBox.pendingAdds.length === 0 && /像素/.test(badBox.messages.map(x => x[0]).join(' ')));
  const normalizedPixel = await addPendingWithBox(pendingSource, '0.2,0.2,0.7,0.7');
  A('归一化小数即使 round 成 1×1 像素也拒绝，避免错框落库',
    normalizedPixel.pendingAdds.length === 0 && /0~1 小数归一化框/.test(normalizedPixel.messages.map(x => x[0]).join(' ')));
  const tinyPixel = await addPendingWithBox(pendingSource, '0,0,1,1');
  A('明确的 0/1 整数仍按像素框接受', tinyPixel.pendingAdds.length === 1 && tinyPixel.pendingAdds[0].box === '0,0,1,1');
  const pixelBox = await addPendingWithBox(pendingSource, '80,60,240,120');
  A('新增待办按像素契约发送证据框，不做归一化换算',
    pixelBox.pendingAdds.length === 1 && pixelBox.pendingAdds[0].box === '80,60,240,120', pixelBox.pendingAdds[0]);
  const roundedBox = await addPendingWithBox(pendingSource, '10.4,20.6,30.2,40.7');
  A('像素框的小数与 _待确认.mjs parseBox 一样按整数取整',
    roundedBox.pendingAdds.length === 1 && roundedBox.pendingAdds[0].box === '10,21,30,41', roundedBox.pendingAdds[0]);

  const oldStudents = ingestSource.replace(/    function paintStudents\(\) \{[\s\S]*?\n    \}\n    paintStudents\(\);/, `    function paintStudents() {
      const kids = M.students();
      kidSel.innerHTML = kids.map(k => '<option value="' + U.esc(k) + '">' + U.esc(k) + '</option>').join('');
      kidSel.disabled = !kids.length;
    }
    paintStudents();`);
  if (oldStudents === ingestSource) throw new Error('旧学生下拉变异未命中');
  const oldSelection = await selection(oldStudents);
  A('阴性：旧下拉默认及重绘行为被同一判据抓到', oldSelection.first !== '孩子B' && oldSelection.memoryB !== '孩子B' && oldSelection.scopeB !== '孩子B', oldSelection);
  let live = replaceOnce(ingestSource, 'const kid = batchScope.student;', "const kid = (U.$id('igStudent') && U.$id('igStudent').value) || '';");
  live = replaceOnce(live, 'subject: batchScope.subject };', 'subject: st.subject };');
  const liveResult = await batch(live);
  A('阴性：每张实时读取下拉会串学生/学科，批次判据变红', !liveResult.calls.every(c => c.student === '孩子A' && c.subject === '数学'), liveResult.calls);
  const livePacket = replaceOnce(ingestSource, 'const batchScope = run ? run.scope : st.batchScope;', "const batchScope = { student: (U.$id('igStudent') && U.$id('igStudent').value) || '', subject: st.subject };");
  const packetResult = await batch(livePacket);
  A('阴性：工作单实时读取归属被同一判据抓到', !packetResult.packets.every(p => p[1] === '孩子A' && p[2] === '数学'), packetResult.packets);
  const unscoped = replaceOnce(pendingSource, 'return M.pendingInScope(items);', 'return (items || []).slice();');
  const oldPending = pending(unscoped, '孩子A');
  A('阴性：旧全库待办使列表、已办结、欠账、画廊串线', oldPending.openIds.includes('T102') && oldPending.doneIds.includes('T202') && oldPending.html.includes('T202') && oldPending.gallery.some(t => t.includes('T102')), oldPending.openIds);
  const wrongGalleryFallback = replaceOnce(pendingSource,
    'S.lightbox([gItem(target, true)], 0);', 'S.lightbox(g.map(gItem), Math.max(0, g.findIndex(p => p.id === id)));');
  const oldGallery = pendingImageFallback(wrongGalleryFallback);
  A('阴性：找不到目标时回落画廊第0项，已办结/异议图片错关联会被抓到',
    oldGallery.galleries.some(items => items.length !== 1 || items[0].title.includes('T800')));
  const noBoxGuard = replaceOnce(pendingSource, 'if (!boxResult.ok) {', 'if (false) {');
  const normalizedLeak = await addPendingWithBox(noBoxGuard, '0.1,0.1,0.2,0.2');
  A('阴性：移除像素框输入门禁会把归一化数字送往 --box',
    normalizedLeak.pendingAdds.length === 1 && normalizedLeak.pendingAdds[0].box !== '80,60,240,120');
  A('内存变异没有修改生产源码', read('views/ingest.js') === ingestSource && read('views/pending.js') === pendingSource);
  console.log('RESULT=' + (failed ? 'FAIL' : 'PASS') + ' 断言=' + (passed + failed) + ' 失败=' + failed);
  process.exitCode = failed ? 1 : 0;
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
