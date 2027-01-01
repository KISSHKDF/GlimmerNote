#!/usr/bin/env node
/* 快录界面：真实视图与模型，合成内存 DOM / Host；不读照片、不启动服务、不写用户库。
 * 阴性对照只改内存源码，验证学生串线及“已落盘却报未写盘”必须被原判据抓住。
 * --browser：独立无头 Edge 直接读取 file:// 源页面，内存 fixture 验证三个 CSS 视口与双主题。
 */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const os = require('os'), { spawn } = require('child_process'), { pathToFileURL } = require('url');
const { dom } = require('./neg-student-workflows.cjs');
const ROOT = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, 'src/app/js', file), 'utf8');
const ingestSource = read('views/ingest.js'), bankSource = read('views/bank.js');
let total = 0, failed = 0;
function A(name, ok, data) {
  total++; if (!ok) failed++;
  console.log((ok ? '[OK] ' : '[FAIL] ') + name + (data === undefined ? '' : ' ' + JSON.stringify(data)));
}
async function flush() { for (let i = 0; i < 15; i++) await Promise.resolve(); }
function replaceOnce(source, from, to) {
  if (source.split(from).length !== 2) throw new Error('变异锚点必须唯一：' + from);
  return source.replace(from, to);
}
const taskId = 't-20261206-101010-aabbcc';
const queue = {
  items: [
    ...['pending', 'processing', 'retry', 'completed', 'blocked'].map((status, i) => ({ taskId: 'A' + i, student: '孩子A', status })),
    { taskId: 'A5', student: '孩子A', status: 'pending' },
    { taskId: 'B0', student: '孩子B', status: 'completed' },
    { taskId: 'B1', student: '孩子B', status: 'retry' },
  ],
  summary: { pending: 999, processing: 999, retry: 999, completed: 999, blocked: 999 },
};
function env(source = ingestSource, view = 'ingest') {
  const document = dom(), storage = new Map(), messages = [], copied = [], packets = [], recipes = [];
  let regenerated = 0, rebuilt = 0, reloaded = 0, written = 0, drawer = null, nextState = null;
  const privatePath = ['X:', 'synthetic-private-root', '_录题', '工作单-合成.md'].join('\\');
  const H = {
    mode: 'shell', asset: value => 'fixture/' + value, relPath: value => value,
    recipe: async (action, flags) => {
      recipes.push({ action, flags });
      if (action === '收件箱') return { code: 0, out: JSON.stringify({ total: 1, batches: [{ name: '合成批次', files: [{ name: 'synthetic.jpg', rel: '_收件箱/synthetic.jpg', bytes: 100, sha256: 'a'.repeat(64) }] }] }) };
      if (action === '组装') return { code: 0, out: '合成任务正文', err: '任务记录：' + taskId };
      throw new Error('禁止未打桩通道：' + action);
    },
    worksheetWrite: async (...args) => { packets.push(args); return { code: 0, out: JSON.stringify({ worksheet: privatePath }) }; },
    taskCheck: async () => ({ code: 0, out: '仅格式校验（信封已识别）\n② 与任务及原图匹配：通过\n③ 内容已人工确认：已确认' }),
    ingestLand: async () => { written++; return { code: 0, out: '✔ 已入库 1 张卡' }; },
  };
  const S = {
    toast: (...args) => messages.push(args), refreshSub() {},
    reload: () => { reloaded++; }, regenBackground: () => { regenerated++; },
    drawer: value => { drawer = value; return {}; },
  };
  const ctx = {
    console, document, CTB: { host: H, shell: S, views: {} },
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    navigator: { clipboard: { writeText: async text => copied.push(text) } },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    setTimeout() { return 0; }, clearTimeout() {},
  };
  ctx.window = ctx; vm.createContext(ctx);
  vm.runInContext(read('util.js'), ctx, { filename: 'util.js' });
  vm.runInContext(read('model.js'), ctx, { filename: 'model.js' });
  ctx.CTB.model.applyState({ data: ['孩子A', '孩子B'].map(name => ({ name, subjects: [] })), reviewQueue: JSON.parse(JSON.stringify(queue)), pending: { items: [] }, figState: {}, blindFresh: {}, admit: {} });
  const snapshot = JSON.parse(JSON.stringify(ctx.CTB.model.state));
  H.getState = async () => { reloaded++; return JSON.parse(JSON.stringify(snapshot)); };
  H.regen = async () => { rebuilt++; return JSON.parse(JSON.stringify(nextState || snapshot)); };
  ctx.CTB.model.student('孩子A');
  ctx.CTB.views.packs = { load: async () => ({ ok: true, packs: [] }) };
  vm.runInContext(source, ctx, { filename: view + '.js' });
  S.render = () => ctx.CTB.views[view].render(document.view);
  /* 使用真实外壳实现，验证重建回包确实进入model并重画，不能只数一次stub调用。 */
  const shellSource = read('shell.js');
  for (const name of ['reload', 'regen']) {
    const method = new RegExp('S\\.' + name + ' = async function[\\s\\S]*?\\n  \\};').exec(shellSource);
    if (!method) throw new Error('外壳方法锚点缺失：' + name);
    new Function('S', 'H', 'M', method[0])(S, H, ctx.CTB.model);
  }
  return { document, H, S, M: ctx.CTB.model, V: ctx.CTB.views[view], messages, copied, packets, recipes, privatePath,
    $: id => document.getElementById(id), counts: () => ({ regenerated, rebuilt, reloaded, written }), drawer: () => drawer,
    setNextState: value => { nextState = value; }, packs: ctx.CTB.views.packs };
}
function statusCounts(e) {
  return Object.fromEntries(e.$('igReviewQueue').querySelectorAll('[data-review-status]').map(node => [node.dataset.reviewStatus, Number(node.querySelector('b').textContent)]));
}
async function render(e) { e.S.render(); await flush(); }
async function generated(e) {
  await render(e);
  const cb = e.document.view.querySelector('input[data-rel]'); cb.checked = true; cb.onchange();
  await e.$('igGen').click(); await flush();
}
async function delayedBatch(source, stage, during) {
  const e = env(source); await render(e);
  const cb = e.document.view.querySelector('input[data-rel]'); cb.checked = true; cb.onchange();
  let release;
  if (stage === 'recipe') {
    const original = e.H.recipe;
    e.H.recipe = (action, flags) => action === '组装'
      ? new Promise(resolve => { release = () => resolve({ code: 0, out: '孩子A的合成任务', err: '任务记录：' + taskId }); })
      : original(action, flags);
  } else {
    const original = e.H.worksheetWrite;
    e.H.worksheetWrite = (...args) => new Promise(resolve => { release = async () => resolve(await original(...args)); });
  }
  const work = e.$('igGen').click(); await flush();
  if (!release) throw new Error('延迟任务没有到达预期通道：' + stage);
  await during(e); await release(); await work; await flush();
  return e;
}
async function refreshedCounts(source = ingestSource) {
  const e = env(source); await render(e);
  const next = JSON.parse(JSON.stringify(e.M.state));
  next.reviewQueue.items[0].status = 'completed'; e.setNextState(next);
  await e.$('igReviewReload').click(); await flush();
  return { e, counts: statusCounts(e) };
}
async function obsoletePacket(source = ingestSource) {
  const e = env(source); await generated(e);
  const original = e.H.worksheetWrite;
  let release;
  e.H.worksheetWrite = (...args) => {
    if (!release) return new Promise(resolve => { release = () => resolve({ code: 0, out: JSON.stringify({ worksheet: '_录题/工作单-旧批次.md' }) }); });
    return original(...args);
  };
  const old = e.$('igMakePacket').click(); await flush();
  const recipe = e.H.recipe;
  e.H.recipe = (action, flags) => action === '组装'
    ? Promise.resolve({ code: 0, out: '新的合成任务', err: '任务记录：t-20261206-111111-ccbbaa' }) : recipe(action, flags);
  await e.$('igGen').click(); await flush();
  release(); await old; await flush();
  return e;
}
async function failedRegeneration(kind, source = ingestSource) {
  const e = env(source);
  let enabled = true, failing = false;
  e.packs.load = async () => ({ ok: true, packs: [{ id: 'fixture', version: '1.0.0', enabled }] });
  const recipe = e.H.recipe;
  e.H.recipe = async (action, flags) => {
    if (action === '校验') return { code: 0, out: '仅格式通过' };
    if (action === '组装' && failing) {
      if (kind === 'throw') throw new Error('合成工具异常');
      return { code: 2, out: '', err: '合成组装失败' };
    }
    return recipe(action, flags);
  };
  await render(e);
  const cb = e.document.view.querySelector('input[data-rel]'); cb.checked = true; cb.onchange();
  const pick = e.document.view.querySelector('input[data-pack]'); pick.value = 'one'; pick.oninput();
  await e.$('igGen').click(); await flush();
  if (kind === 'selection') { enabled = false; await e.$('igPacksReload').click(); await flush(); }
  else failing = true;
  /* 连续两次失败仍须只追溯上次成功任务，不把失败尝试当成有效句柄。 */
  await e.$('igGen').click(); await flush(); await e.$('igGen').click(); await flush();
  const failedHtml = e.$('igTaskBox').textContent;
  const checked = [];
  e.H.taskCheck = async id => { checked.push(id); return { code: 0, out: '仅格式校验（信封已识别）\n② 与任务及原图匹配：通过\n③ 内容已人工确认：**未确认**' }; };
  e.$('igIn').value = '{"envelope":{"taskId":"' + taskId + '"},"result":{}}';
  await e.$('igCheck').click(); await flush();
  const bound = checked[0] === taskId && !!e.$('igConfirm') && /绑定校验通过/.test(e.$('igResult').textContent);
  e.M.student('孩子B'); await render(e);
  const otherTask = e.$('igTaskBox').textContent;
  e.$('igIn').value = '{"envelope":{"taskId":"' + taskId + '"},"result":{}}';
  await e.$('igCheck').click(); await flush();
  const isolated = checked.length === (bound ? 1 : 0) && !e.$('igConfirm') && !otherTask.includes(taskId);
  e.M.student('孩子A'); await render(e);
  return { e, bound, isolated, failedHtml, restored: e.$('igTaskBox').textContent };
}
async function landed(reply, source = ingestSource) {
  const e = env(source); await generated(e);
  e.$('igIn').value = '{"envelope":{},"result":{}}';
  await e.$('igCheck').click(); await flush();
  if (!e.$('igLand')) throw new Error('前提失败：真实绑定校验路径没有入库按钮');
  e.H.ingestLand = async () => reply;
  await e.$('igLand').click(); await flush();
  return { e, html: e.$('igResult').innerHTML, text: e.$('igResult').textContent };
}
/* 校验/确认的“上下文锁定”：仅用步骤 2 孩子下拉切换（不是整页重绘），
   并让 taskCheck/taskConfirm 晚于切换返回。旧实现会显示 A 的确认入口却对新孩子 B 写 confirmedAt。 */
async function ingestTaskContext(source = ingestSource) {
  const e = env(source); await render(e);
  const taskB = 't-20261206-121212-ddeeff';
  const baseRecipe = e.H.recipe;
  e.H.recipe = async (action, flags) => {
    if (action === '组装') return { code: 0, out: '合成任务正文', err: '任务记录：' + (flags.student === '孩子B' ? taskB : taskId) };
    return baseRecipe(action, flags);
  };
  const pickPhoto = () => { const cb = e.document.view.querySelector('input[data-rel]'); cb.checked = true; cb.onchange(); };
  pickPhoto(); await e.$('igGen').click(); await flush();
  e.$('igStudent').value = '孩子B'; e.$('igStudent').onchange();
  pickPhoto(); await e.$('igGen').click(); await flush();
  e.$('igStudent').value = '孩子A'; e.$('igStudent').onchange();
  e.$('igIn').value = '{"envelope":{},"result":{}}';
  const checkOk = '仅格式校验（信封已识别）\n② 与任务及原图匹配：通过\n③ 内容已人工确认：**未确认**';
  e.H.taskCheck = async () => ({ code: 0, out: checkOk });
  await e.$('igCheck').click(); await flush();
  const shownForA = /绑定校验通过/.test(e.$('igResult').textContent) && !!e.$('igConfirm');
  e.$('igStudent').value = '孩子B'; e.$('igStudent').onchange();
  const clearedOnSwitch = e.$('igResult').textContent.trim() === '' && !e.$('igConfirm');

  e.$('igStudent').value = '孩子A'; e.$('igStudent').onchange();
  let releaseCheck; const checked = [];
  e.H.taskCheck = id => { checked.push(id); return new Promise(res => { releaseCheck = res; }); };
  const pendingCheck = e.$('igCheck').click(); await flush();
  const checkStartedForA = checked.length === 1 && checked[0] === taskId;
  e.$('igStudent').value = '孩子B'; e.$('igStudent').onchange();
  releaseCheck({ code: 0, out: checkOk });
  await pendingCheck; await flush();
  const lateDiscarded = e.$('igResult').textContent.trim() === '' && !e.$('igConfirm');

  e.$('igStudent').value = '孩子A'; e.$('igStudent').onchange();
  e.H.taskCheck = async () => ({ code: 0, out: checkOk });
  await e.$('igCheck').click(); await flush();
  let releaseConfirm; const confirmed = [];
  e.H.taskConfirm = id => { confirmed.push(id); return new Promise(res => { releaseConfirm = res; }); };
  let laterChecks = 0;
  const baseCheck = e.H.taskCheck;
  e.H.taskCheck = async id => { laterChecks++; return baseCheck(id); };
  const pendingConfirm = e.$('igConfirm').click(); await flush();
  e.$('igStudent').value = '孩子B'; e.$('igStudent').onchange();
  releaseConfirm({ code: 0, out: '已确认' });
  await pendingConfirm; await flush();
  return {
    shownForA, clearedOnSwitch, checkStartedForA, lateDiscarded,
    confirmHitA: confirmed.length === 1 && confirmed[0] === taskId,
    confirmNoCrossCheck: laterChecks === 0 && e.$('igResult').textContent.trim() === '',
  };
}
function retained(result) {
  return /卡已入库/.test(result.text) && /请勿重复录题/.test(result.text) && !/没有写盘/.test(result.text);
}
function bankEnv() {
  const e = env(bankSource, 'bank');
  const statuses = ['未盲解', '待双路', '已通过', '不一致'];
  const cards = statuses.map((blindStatus, i) => ({ id: 'M' + i, question: '合成题 ' + i, status: '在册', blindStatus }));
  e.M.applyState({ data: [{ name: '孩子A', subjects: [{ name: '数学', items: cards }] }], pending: { items: [] }, figState: {},
    blindFresh: Object.fromEntries(cards.map(c => ['孩子A|' + c.id, c.blindStatus === '已通过' ? '有效' : '待双路'])),
    admit: Object.fromEntries(cards.map(c => ['孩子A|' + c.id, { ok: c.blindStatus === '已通过', why: c.blindStatus === '已通过' ? '' : '待复核' }])) });
  return { e, cards };
}
async function browserGeometry() {
  const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter(Boolean)
    .map(dir => path.join(dir, 'Microsoft/Edge/Application/msedge.exe')).find(file => fs.existsSync(file));
  if (!edge) throw new Error('--browser 需要本机 Edge，不静默跳过几何验证');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-quick-ui-'));
  const profile = path.join(out, 'profile'), activeFile = path.join(profile, 'DevToolsActivePort');
  const cssFile = path.join(ROOT, 'src/app/css/app.css'), originalCss = fs.readFileSync(cssFile, 'utf8');
  const browser = spawn(edge, ['--headless=new', '--edge-skip-compat-layer-relaunch', '--disable-gpu', '--disable-background-networking', '--no-first-run',
    '--no-default-browser-check', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  let c;
  class Cdp {
    constructor(ws) {
      this.ws = ws; this.seq = 0; this.pending = new Map(); this.errors = []; this.styles = [];
      ws.onmessage = event => {
        const m = JSON.parse(event.data), p = this.pending.get(m.id);
        if (p) { clearTimeout(p.timer); this.pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); }
        else if (m.method === 'Runtime.exceptionThrown') this.errors.push(m.params.exceptionDetails.text);
        else if (m.method === 'CSS.styleSheetAdded') this.styles.push(m.params.header);
      };
    }
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const id = ++this.seq, timer = setTimeout(() => { this.pending.delete(id); reject(new Error('CDP 超时：' + method)); }, 10000);
        this.pending.set(id, { resolve, reject, timer }); this.ws.send(JSON.stringify({ id, method, params }));
      });
    }
    async evaluate(expression) {
      const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
      return r.result.value;
    }
  }
  const measure = `(()=>{
    const view=document.getElementById('view'), row=view.querySelector('#bkList>.lrow');
    const main=row&&row.querySelector('.lr-main'), label=row&&row.querySelector('.tag.warn');
    return {width:innerWidth,body:document.documentElement.scrollWidth,viewWidth:view.clientWidth,viewScroll:view.scrollWidth,
      titleWidth:main?main.getBoundingClientRect().width:null,labelHeight:label?label.getBoundingClientRect().height:null,
      labelLine:label?parseFloat(getComputedStyle(label).lineHeight):null};
  })()`;
  const fits = m => m.body <= m.width + 1 && m.viewScroll <= m.viewWidth + 1;
  const readable = m => fits(m) && m.titleWidth >= 140 && m.labelHeight <= m.labelLine + 4;
  try {
    for (let i = 0; i < 100 && !fs.existsSync(activeFile); i++) await pause(100);
    if (!fs.existsSync(activeFile)) throw new Error('Edge 调试口未就绪');
    const port = fs.readFileSync(activeFile, 'utf8').split(/\r?\n/)[0];
    const target = (await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()).find(page => page.type === 'page');
    if (!target) throw new Error('Edge 页面未就绪');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; }); c = new Cdp(ws);
    await c.send('Runtime.enable'); await c.send('Page.enable');
    await c.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    /* 阻止真实 boot，再在页面对象已加载后安装所有 Host stub，保证不会探测服务或读用户状态包。 */
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: "document.addEventListener('DOMContentLoaded',event=>event.stopImmediatePropagation(),true);localStorage.setItem('ctb2.seen','true');localStorage.removeItem('ctb2.side');localStorage.removeItem('ctb2.filters');" });
    await c.send('Page.navigate', { url: pathToFileURL(path.join(ROOT, 'src/app/index.html')).href });
    let ready = false;
    for (let i = 0; i < 100 && !ready; i++) { ready = await c.evaluate('!!(window.CTB&&CTB.views&&CTB.views.ingest&&CTB.views.bank)'); if (!ready) await pause(100); }
    A('浏览器前提：真实file页面模块已加载', ready); if (!ready) throw new Error('源页面模块未就绪');
    await c.evaluate(`(()=>{
      CTB.host.mode='shell';CTB.host.recipe=async()=>({code:0,out:JSON.stringify({total:0,batches:[]})});
      CTB.views.packs.load=async()=>({ok:true,packs:[]});CTB.host.getState=async()=>CTB.model.state;
      CTB.shell.autoReload=()=>{};CTB.shell.regenBackground=()=>{};
      CTB.model.applyState({data:[{name:'合成学生',subjects:[{name:'数学',items:[{id:'M0001',question:'这是合成题：计算一加一的结果',status:'在册',blindStatus:'未盲解',difficulty:'易',causeLayer:'K',type:'计算题',source:'合成演示'}]}]}],
        reviewQueue:{items:['pending','processing','retry','completed','blocked'].map((status,i)=>({taskId:'T'+i,student:'合成学生',status}))},
        pending:{items:[]},figState:{},blindFresh:{},admit:{'合成学生|M0001':{ok:false,why:'未完成双路复核'}}});
      CTB.model.student('合成学生');document.getElementById('boot').remove();document.getElementById('app').hidden=false;CTB.shell.mount();return true;
    })()`);
    const records = [];
    for (const width of [390, 1024, 1536]) {
      await c.send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: false });
      for (const theme of ['light', 'dark']) for (const route of ['ingest', 'bank']) {
        await c.evaluate(`CTB.shell.applyTheme('${theme}');CTB.shell.route('${route}');true`); await pause(80);
        const m = await c.evaluate(measure); records.push({ route, theme, ...m });
        A(width + ' ' + theme + ' ' + route + ' 内部滚动容器无溢出' + (route === 'bank' ? '且题干可见、标签不竖排' : ''), route === 'bank' ? readable(m) : fits(m), m);
        if (width === 390) {
          const shot = await c.send('Page.captureScreenshot', { format: 'png' });
          fs.writeFileSync(path.join(out, route + '-' + theme + '-390.png'), Buffer.from(shot.data, 'base64'));
        }
      }
    }
    await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    await c.evaluate("CTB.shell.route('bank');true"); await pause(80);
    /* file:// 外部样式表的 CSSOM 不可由页面脚本读取；通过 CDP 仅替换该测试页的样式内存。 */
    await c.send('DOM.enable'); await c.send('CSS.enable');
    const sheet = c.styles.find(item => decodeURIComponent(item.sourceURL).endsWith('/css/app.css'));
    if (!sheet) throw new Error('没有找到真实页面 app.css 样式表');
    /* 题库响应式规则可分布在多个断点；全部摘掉才模拟没有内部防挤压的旧布局。 */
    const narrowRules = originalCss.match(/#bkList[^{}]*\{[^{}]*\}/g) || [];
    if (!narrowRules.length) throw new Error('窄窗规则阴性变异未命中');
    await c.send('CSS.setStyleSheetText', { styleSheetId: sheet.styleSheetId, text: originalCss.replace(/#bkList[^{}]*\{[^{}]*\}/g, '') });
    const old = await c.evaluate(measure);
    A('阴性：浏览器内移除窄窗规则，原几何判据必红', !readable(old), old);
    A('真实浏览器遍历没有未捕获异常', c.errors.length === 0, c.errors);
    A('浏览器阴性变异没有覆盖源码样式', fs.readFileSync(cssFile, 'utf8') === originalCss);
    fs.writeFileSync(path.join(out, 'geometry.json'), JSON.stringify({ records, negative: old, errors: c.errors }, null, 2) + '\n');
    console.log('BROWSER_ARTIFACTS=' + out);
  } finally { if (c) c.ws.close(); browser.kill(); }
}
(async () => {
  const e = env(); await render(e);
  A('默认录题解释快录初判与严谨复核的区别', /默认快录/.test(e.document.view.textContent) && /初判不等于严谨复核/.test(e.document.view.textContent));
  A('快录不增加模式选择', !e.document.view.querySelector('select[data-ingest-mode]') && e.$('igStudent') && e.$('igSubject'));
  const a = statusCounts(e);
  A('孩子A的五种状态按本人任务重算，忽略全局summary', JSON.stringify(a) === JSON.stringify({ pending: 2, processing: 1, retry: 1, completed: 1, blocked: 1 }), a);
  A('队列摘要支持动态播报，刷新为原生键盘按钮', e.$('igReviewQueue').querySelector('[aria-live="polite"]') && e.$('igReviewReload').tagName === 'BUTTON');
  await e.$('igReviewReload').click(); A('重读进度调用现有重建入口，不触发录题入库', e.counts().rebuilt === 1 && e.counts().reloaded === 0 && e.counts().regenerated === 0 && e.counts().written === 0);
  e.M.student('孩子B'); await render(e);
  const b = statusCounts(e);
  A('切换学生即时更新摘要，不显示另一学生任务', b.pending === 0 && b.retry === 1 && b.completed === 1 && b.processing === 0 && b.blocked === 0, b);
  e.M.student('全部'); await render(e);
  const all = statusCounts(e);
  A('全部学生摘要覆盖两名学生的任务', Object.values(all).reduce((sum, n) => sum + n, 0) === 8 && all.completed === 2 && all.retry === 2, all);
  e.M.state.reviewQueue.items[0].reason = e.privatePath;
  e.M.state.reviewQueue.items[0].leaseToken = 'synthetic-lease-secret';
  await render(e);
  A('摘要不渲染内部位置和租约内容', !e.$('igReviewQueue').textContent.includes(e.privatePath) && !e.$('igReviewQueue').textContent.includes('synthetic-lease-secret'));
  e.M.state.reviewQueue = null; await render(e);
  A('缺分区明确说进度不可用，不伪报全部完成', /暂不可用/.test(e.$('igReviewQueue').textContent) && !e.$('igReviewQueue').querySelector('[data-review-status="completed"]'));
  e.M.state.reviewQueue = { items: [], error: e.privatePath }; await render(e);
  A('队列读取失败不被当成空队列，错误不泄漏路径', /暂不可用/.test(e.$('igReviewQueue').textContent) && !e.$('igReviewQueue').textContent.includes(e.privatePath));
  e.M.state.reviewQueue = { ok: false, items: [], summary: {} }; await render(e);
  A('生成器失败回包ok:false即使items为空也不伪报空队列', /暂不可用/.test(e.$('igReviewQueue').textContent) && !/暂无快录/.test(e.$('igReviewQueue').textContent));
  e.M.state.reviewQueue = { items: [] }; await render(e);
  A('空快录队列不声称旧题均已复核', /暂无快录复核任务/.test(e.$('igReviewQueue').textContent) && /旧题/.test(e.$('igReviewQueue').textContent));
  e.M.state.reviewQueue = { items: [{ student: '孩子A', status: 'future-status' }] }; await render(e);
  A('未知状态被明确标记，不能静默掉任务', /状态待更新 1/.test(e.$('igReviewQueue').textContent));
  e.M.state.reviewQueue = { items: [{ student: '孩子A', status: 'blocked', needsPageReview: true }, { student: '孩子B', status: 'blocked', needsPageReview: true }] }; e.M.student('孩子A'); await render(e);
  A('已录卡仍有待补判题单独说明且按当前孩子计数', e.$('igReviewQueue').querySelector('[data-page-review="1"]') && /已录卡复核通过也不表示整页已判完/.test(e.$('igReviewQueue').textContent));
  const fresh = await refreshedCounts();
  A('重读进度真实应用新回包，pending转completed立即可见', fresh.counts.pending === 1 && fresh.counts.completed === 2 && fresh.e.counts().rebuilt === 1, fresh.counts);

  const gen = env(); await generated(gen);
  A('单图真实生成路径仍产生一份任务包', gen.recipes.filter(call => call.action === '组装').length === 1 && gen.packets.length === 1);
  A('派发区说明先快录后复核，不承诺立即盲解完成', /先完成快录/.test(gen.$('igPacketBox').textContent) && !/跑完全部录题与盲解/.test(gen.$('igPacketBox').textContent));
  A('派发区只显示库内工作单位置', !gen.$('igPacketBox').textContent.includes('synthetic-private-root') && gen.$('igPacketBox').textContent.includes('_录题/工作单-合成.md'));
  await gen.$('igCopyDispatch').click();
  A('复制仍保留本机AGENT可用的完整定位', gen.copied[0] === '请读取并执行 ' + gen.privatePath);
  const switched = await delayedBatch(ingestSource, 'recipe', async e => { e.M.student('孩子B'); await render(e); });
  A('延迟的孩子A结果不进入孩子B页面，工作单仍按A完成', !switched.$('igCopyDispatch') && !switched.$('igTaskBox').textContent.includes(taskId) && switched.packets[0][1] === '孩子A');
  switched.M.student('孩子A'); await render(switched);
  A('切回孩子A恢复固定归属及可用派发按钮', switched.$('igTaskBox').querySelector('[data-ingest-owner="孩子A"]') && switched.$('igCopyDispatch'));
  for (const stage of ['recipe', 'worksheet']) {
    const away = await delayedBatch(ingestSource, stage, async e => { e.document.view.innerHTML = '<div id="otherPage">另一页</div>'; });
    A(stage + '等待时离页仍生成工作单，不用页面容器作写入前提', away.packets.length === 1 && away.messages.every(m => !/找不到任务包容器/.test(m[0])));
    await render(away); await away.$('igCopyDispatch')?.click();
    A(stage + '完成后回页恢复结果和真实复制事件', away.$('igTaskBox').querySelector('[data-ingest-owner="孩子A"]') && away.copied[0] === '请读取并执行 ' + away.privatePath);
  }
  const obsolete = await obsoletePacket();
  A('同孩子上一批慢工作单回包不覆盖新批派发结果', !obsolete.$('igPacketBox').textContent.includes('工作单-旧批次') && obsolete.$('igTaskBox').textContent.includes('t-20261206-111111-ccbbaa'));
  const handoff = await ingestTaskContext();
  A('录题校验结果仅切孩子下拉后立即清除确认入口', handoff.shownForA && handoff.clearedOnSwitch, handoff);
  A('录题校验的迟到回执被丢弃，不挂到新孩子任务上', handoff.checkStartedForA && handoff.lateDiscarded, handoff);
  A('录题确认锁定点击时任务，迟到返回不触发新孩子校验', handoff.confirmHitA && handoff.confirmNoCrossCheck, handoff);
  for (const kind of ['selection', 'tool', 'throw']) {
    const failed = await failedRegeneration(kind);
    A(kind + '新生成连续失败后仍绑定本人上次有效任务并保留确认入口', failed.bound);
    A(kind + '失败提示明确旧任务仍可用，切换孩子不借用该句柄，返回仍保留', failed.isolated && /本次未生成，可继续上次成功任务/.test(failed.failedHtml) && /本次未生成，可继续上次成功任务/.test(failed.restored) && failed.restored.includes(taskId));
  }

  const ok = await landed({ code: 0, out: '✔ 已入库 1 张卡' });
  A('入库成功明确初判待复核，后台重建只走stub', /初判待复核/.test(ok.text) && /独立双路复核/.test(ok.text) && ok.e.counts().regenerated === 1);
  const zero = await landed({ code: 0, out: JSON.stringify({ ok: true, landed: 0, zeroPage: true, needsPageReview: false }) });
  A('机器0卡回包不显示初判卡已入库', /本页无错题（0 卡）/.test(zero.text) && !/初判待复核/.test(zero.text) && zero.e.counts().regenerated === 0);
  const pendingZeroReply = { code: 0, out: JSON.stringify({ ok: true, landed: 0, zeroPage: true, needsPageReview: true }) };
  const pagePending = result => /本页未收录错题，仍有题待确认/.test(result.text) && !/本页无错题|闭环完成/.test(result.text);
  const pendingZero = await landed(pendingZeroReply);
  A('0卡但仍待确认不能伪报全对，并立即重建需处理进度', pagePending(pendingZero) && pendingZero.e.counts().regenerated === 1);
  const directPending = await landed({ code: 0, needsPageReview: true, out: '✔ 已登记：本页无错题（0 卡）——闭环完成' });
  A('直接回包待确认标记优先于旧工具文字，不回显旧闭环声明', pagePending(directPending) && directPending.e.messages.every(message => !/本页无错题|闭环完成/.test(message[0])));
  const textPending = await landed({ code: 0, out: '✔ 已登记：本页未收录错题（0 卡），仍有题待确认' });
  A('桌面文本通道的待确认0卡也显示需处理状态', pagePending(textPending));
  const partialReply = { code: 1, out: JSON.stringify({ ok: false, landed: true, cards: ['M9000'], gates: [{ label: '配图门禁', ok: false }] }), err: '' };
  const partial = await landed(partialReply);
  A('P0：非零退出码与landed:true如实显示已入库，禁止重录', retained(partial), partial.text);
  A('P0：已落盘但后续失败仍刷新已保存卡片', partial.e.counts().regenerated === 1);
  const textPartial = await landed({ code: 1, out: '✔ 已入库 1 张卡（孩子A · 数学）：M9000', err: '⚠ 有 1 道门禁没过（卡已入库，内容在；请按门禁输出补齐）' });
  A('P0：桌面文本通道也保留已落盘事实', retained(textPartial));
  const mismatch = await landed({ code: 3, out: '与任务不匹配', err: '' });
  A('任务错配仍明确没有写盘，不触发重建', /与任务不匹配/.test(mismatch.text) && /没有写盘/.test(mismatch.text) && mismatch.e.counts().regenerated === 0);
  const unknown = await landed({ code: 1, out: '工具异常，写入状态未知', err: '' });
  A('未知失败不凭退出码断言没有写盘', /入库未完成/.test(unknown.text) && !/没有写盘/.test(unknown.text) && unknown.e.counts().regenerated === 0);
  const quoted = await landed({ code: 1, out: '', err: '✖ 未写入，输入内容含“卡已入库”字样' });
  A('失败信息引用已入库字样不能冒充工具落盘回执', /入库未完成/.test(quoted.text) && !/请勿重复录题/.test(quoted.text) && quoted.e.counts().regenerated === 0);

  const { e: bank, cards } = bankEnv(); await render(bank);
  const rows = bank.$('bkList').querySelectorAll('.lrow');
  const currentCards = bank.M.cardsOf().map(item => item.card);
  A('未盲解与待双路卡显示初判待复核', rows.slice(0, 2).every(row => /初判待复核/.test(row.textContent)));
  A('已通过与不一致保持各自结果，不冒充初判待复核', /盲✓/.test(rows[2].textContent) && /盲✗/.test(rows[3].textContent) && rows.slice(2).every(row => !/初判待复核/.test(row.textContent)));
  A('正式组卷仍拦未盲解、待双路和不一致，已通过卡可用', currentCards.map(card => bank.M.canGroup(card)).join(',') === 'false,false,true,false');
  bank.V.onParam({ openKey: '孩子A|M0' });
  A('卡详情解释初判且不提供单题复习入口', /初判待复核/.test(bank.drawer().body) && !/id="dvReview"/.test(bank.drawer().footer));
  bank.M.state.admit['孩子A|M2'] = { ok: false, why: '快录严谨复核未完成或证据已变化' };
  await render(bank);
  A('历史盲解通过但当前队列未完成不再显示绿色通过', /复核待完成/.test(bank.$('bkList').querySelectorAll('.lrow')[2].textContent) && !/盲✓/.test(bank.$('bkList').querySelectorAll('.lrow')[2].textContent) && !bank.M.canGroup(currentCards[2]));
  bank.V.onParam({ openKey: '孩子A|M2' });
  A('详情保留历史通过并解释当前证据需复核', /已通过/.test(bank.drawer().body) && /复核待完成/.test(bank.drawer().body) && !/id="dvReview"/.test(bank.drawer().footer));
  bank.M.state.admit['孩子A|M2'] = { ok: true, why: '' };
  bank.M.state.blindFresh['孩子A|M2'] = '已失效';
  await render(bank);
  A('指纹失效也不继续显示绿色通过', /复核待完成/.test(bank.$('bkList').querySelectorAll('.lrow')[2].textContent));
  bank.M.state.blindFresh['孩子A|M2'] = '有效';
  delete bank.M.state.admit['孩子A|M2'];
  await render(bank);
  A('缺少卡级准入记录时显示复核待完成并禁止组卷', /复核待完成/.test(bank.$('bkList').querySelectorAll('.lrow')[2].textContent) && !bank.M.canGroup(currentCards[2]));
  A('缺少卡级准入记录显示可执行的状态包修复理由', /缺少准入记录/.test(bank.M.admitWhy(currentCards[2])));

  const unscoped = replaceOnce(ingestSource, "(scope === '全部' || item.student === scope)", 'true');
  const oldScope = env(unscoped); await render(oldScope);
  A('阴性：去掉学生过滤后，同一摘要判据发现串线', JSON.stringify(statusCounts(oldScope)) !== JSON.stringify(a));
  const staleRefresh = replaceOnce(ingestSource, 'reviewReload.onclick = () => S.regen();', 'reviewReload.onclick = () => S.reload();');
  const stale = await refreshedCounts(staleRefresh);
  A('阴性：旧缓存重读不反映任务变化，新鲜度判据必红', stale.counts.pending !== 1 || stale.counts.completed !== 2, stale.counts);
  const oldProjection = replaceOnce(ingestSource, 'async function renderSingle(one, run) {\n    if (!batchVisible(run)) return;', 'async function renderSingle(one, run) {');
  const crossed = await delayedBatch(oldProjection, 'recipe', async e => { e.M.student('孩子B'); await render(e); });
  A('阴性：移除归属守卫，延迟结果串孩子被同一DOM判据抓住', crossed.$('igTaskBox').textContent.includes(taskId));
  const domRequired = replaceOnce(ingestSource, 'async function makeWorkPacket(run) {', "async function makeWorkPacket(run) {\n    if (!U.$id('igPacketBox')) return;");
  const dropped = await delayedBatch(domRequired, 'recipe', async e => { e.document.view.innerHTML = '<div>另一页</div>'; });
  A('阴性：恢复DOM作为工作单前提，离页任务确实丢工作单', dropped.packets.length === 0);
  const stalePacket = replaceOnce(ingestSource, 'if (!run || !run.packet || !batchVisible(run)) return;', 'if (!run || !run.packet) return;');
  const overwritten = await obsoletePacket(stalePacket);
  A('阴性：去掉批次身份守卫，上一批慢工作单会覆盖新批结果', overwritten.$('igPacketBox').textContent.includes('工作单-旧批次'));
  const droppedPrevious = replaceOnce(ingestSource, 'const shown = run.errorHtml ? run.previous : run;', 'const shown = run.errorHtml ? null : run;');
  A('阴性：恢复失败时丢有效任务的旧行为，绑定及确认入口判据必红', !(await failedRegeneration('selection', droppedPrevious)).bound);
  const oldFailure = replaceOnce(ingestSource, '} else if (landedResult(out, err)) {', '} else if (false) {')
    .replace('✖ 入库未完成（退出码 ', '✖ 没有写盘（退出码 ');
  const lying = await landed(partialReply, oldFailure);
  A('阴性：恢复按退出码判断未写盘，原P0判据必红', !retained(lying));
  const zeroMeansRight = replaceOnce(ingestSource, 'if (needsPageReview) {', 'if (false) {');
  A('阴性：移除待确认分支后，同一0卡判据必红', !pagePending(await landed(pendingZeroReply, zeroMeansRight)));
  A('内存变异没有覆盖生产源码', read('views/ingest.js') === ingestSource && read('views/bank.js') === bankSource);
  if (process.argv.includes('--browser')) await browserGeometry();
  console.log('RESULT=' + (failed ? 'FAIL' : 'PASS') + ' 断言=' + total + ' 失败=' + failed);
  process.exitCode = failed ? 1 : 0;
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
