#!/usr/bin/env node
/* 独立合成库/Edge/CDP：选题流程、可见几何与真实键盘焦点；宿主写入和打印均为内存桩。 */
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), net = require('net');
const { spawn } = require('child_process');
const { createHash } = require('crypto');
// 不继承 full 或开发壳的库；只把本进程新物化的合成库传给现有服务入口。
const fixture = require('./_合成库.cjs').materialize();
process.env.CTB_TEST_LIB = fixture;
process.env.CTB_DATA = fixture;
const E = require('./_测试环境.cjs');
E.registerTempDir(fixture);
const out = path.join(__dirname, 'out');
fs.mkdirSync(out, { recursive: true });
const stateProbe = process.argv.includes('--state-probe');
const report = { assertions: [], screenshots: [], cases: [], blockedRequests: [], getRequests: [], apiReads: [], errors: [], cleanup: {}, stateSamples: [] };
function sampleState(stage) {
  const data = JSON.parse(fs.readFileSync(path.join(fixture, '_状态.json'), 'utf8'));
  report.stateSamples.push({ stage, at: new Date().toISOString(), data });
  return data;
}
function valueType(v) { return v === undefined ? 'missing' : v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v; }
function stateDiff(a, b, key = '$', rows = []) {
  if (JSON.stringify(a) === JSON.stringify(b)) return rows;
  if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) stateDiff(a[k], b[k], key + (Array.isArray(a) ? '[' + k + ']' : '.' + k), rows);
  } else rows.push({ path: key, beforeType: valueType(a), afterType: valueType(b), before: a, after: b });
  return rows;
}
function initialRefreshVerdict(before, after, expectedFingerprint, latestAt) {
  const diff = stateDiff(before, after), paths = diff.map(row => row.path).sort();
  const allowed = ['$.generatedAt', '$._pendingSrc.mtimeMs', '$._pendingSrc.size', '$._pendingSrc.hash'].sort();
  const fp = after && after._pendingSrc, oldFp = before && before._pendingSrc;
  const emptyBefore = oldFp && typeof oldFp === 'object' && !Array.isArray(oldFp) && Object.keys(oldFp).length === 0;
  const exactFingerprint = fp && Object.keys(fp).sort().join(',') === Object.keys(expectedFingerprint).sort().join(',')
    && Object.entries(expectedFingerprint).every(([key, value]) => fp[key] === value);
  const oldTime = Date.parse(before && before.generatedAt), newTime = Date.parse(after && after.generatedAt);
  const validTime = Number.isFinite(oldTime) && Number.isFinite(newTime) && newTime > oldTime && newTime <= latestAt;
  return { ok: !!(emptyBefore && exactFingerprint && validTime && JSON.stringify(paths) === JSON.stringify(allowed)), diff };
}
let total = 0, failed = 0;
function A(name, ok, data) {
  total++; if (!ok) failed++;
  report.assertions.push({ name, ok: !!ok, ...(data === undefined ? {} : { actual: data }) });
  console.log((ok ? '[OK] ' : '[FAIL] ') + name + (!ok && data !== undefined ? ' ' + JSON.stringify(data) : ''));
}
function must(name, ok, data) {
  A(name, ok, data);
  if (!ok) throw new Error(name);
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer(); s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}
function snapshot(dir) {
  const rows = [];
  function walk(d, rel) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const name = rel ? rel + '/' + e.name : e.name, abs = path.join(d, e.name);
      if (e.isDirectory()) walk(abs, name);
      else if (e.isFile()) rows.push([name, createHash('sha256').update(fs.readFileSync(abs)).digest('hex')]);
    }
  }
  walk(dir, '');
  return JSON.stringify(rows.sort((a, b) => a[0].localeCompare(b[0])));
}
function changedFiles(before, after) {
  const oldFiles = new Map(JSON.parse(before)), newFiles = new Map(JSON.parse(after));
  return [...new Set([...oldFiles.keys(), ...newFiles.keys()])].filter(name => oldFiles.get(name) !== newFiles.get(name));
}
class Cdp {
  constructor(ws) {
    this.ws = ws; this.seq = 0; this.pending = new Map(); this.errors = []; this.browserLogs = [];
    ws.onmessage = ev => {
      const r = JSON.parse(ev.data), p = this.pending.get(r.id);
      if (p) {
        this.pending.delete(r.id); clearTimeout(p.timer);
        r.error ? p.reject(new Error(JSON.stringify(r.error))) : p.resolve(r.result);
      } else if (r.method === 'Runtime.exceptionThrown') this.errors.push(r.params.exceptionDetails);
      else if (r.method === 'Log.entryAdded' && r.params.entry.level === 'error') this.browserLogs.push(r.params.entry);
      else if (r.method === 'Fetch.requestPaused') {
        const q = r.params;
        if (q.request.method === 'GET') { const u = new URL(q.request.url); report.getRequests.push({ pathname: decodeURIComponent(u.pathname), search: u.search, at: new Date().toISOString() }); }
        if (!['GET', 'HEAD'].includes(q.request.method)) {
          report.blockedRequests.push({ method: q.request.method, pathname: new URL(q.request.url).pathname });
          this.send('Fetch.failRequest', { requestId: q.requestId, errorReason: 'BlockedByClient' }).catch(e => this.errors.push(String(e)));
        } else this.send('Fetch.continueRequest', { requestId: q.requestId }).catch(e => this.errors.push(String(e)));
      }
    };
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('CDP 超时：' + method)); }, 15000);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
    return r.result.value;
  }
}
const geometry = `(function(){
  window.probeRect = el => { if(!el)return null; const r=el.getBoundingClientRect();return {x:r.x,y:r.y,left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height,visible:!!el.getClientRects().length}; };
  window.probeInView = el => { if(!el)return false;const r=probeRect(el),v=probeRect(document.getElementById('view'));return r.visible&&r.width>0&&r.height>0&&r.left>=v.left-1&&r.right<=v.right+1&&r.top>=v.top-1&&r.bottom<=v.bottom+1&&r.bottom<=innerHeight; };
  window.probeOutline = el => {const s=getComputedStyle(el);return {focus:el===document.activeElement,visible:el.matches(':focus-visible'),style:s.outlineStyle,width:parseFloat(s.outlineWidth),color:s.outlineColor};};
  document.addEventListener('keydown',e=>window.probeKeys.push({key:e.key,composing:e.isComposing,trusted:e.isTrusted}),true);
  window.probeKeys=[];window.probeComposition=[];
  document.addEventListener('compositionstart',e=>probeComposition.push({type:e.type,trusted:e.isTrusted}),true);
  document.addEventListener('compositionend',e=>probeComposition.push({type:e.type,trusted:e.isTrusted}),true);
  return true;
})()`;
const installHostStubs = `(function(){
  const H=CTB.host;
  window.probeHostCalls=[];window.probeOriginalMode=H.mode;window.probeOriginalRead=H.readFile;
  window.probePaperSeq=0;
  H.readFile=async rel=>rel==='_组卷台账.json'?{text:'{"batches":[]}'}:probeOriginalRead(rel);
  H.mark=async(action,args)=>{probeHostCalls.push({op:'mark',action,args});const id='P20990101-'+String(++window.probePaperSeq).padStart(2,'0');return {code:0,out:'已入账 '+id};};
  H.pdf=async(name,title)=>{probeHostCalls.push({op:'pdf',name,title,html:document.getElementById('printArea').innerHTML});return {ok:true,bytes:1024};};
  H.printPdf=async name=>{probeHostCalls.push({op:'printPdf',name});return {ok:true};};
  H.print=async()=>{probeHostCalls.push({op:'print',html:document.getElementById('printArea').innerHTML});return {ok:true};};
  H.openFile=H.reveal=async()=>{throw new Error('测试禁止打开真实文件');};
  window.print=()=>{throw new Error('测试禁止真实浏览器打印');};
  return true;
})()`;
async function run() {
  const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter(Boolean)
    .map(p => path.join(p, 'Microsoft/Edge/Application/msedge.exe')).find(p => fs.existsSync(p));
  if (!edge) throw new Error('找不到 Edge');
  let srv, child, c, profile;
  const stateBefore = sampleState('合成库物化与E加载后、服务启动前');
  const before = snapshot(fixture);
  try {
    srv = await E.startServer({ data: fixture });
    must('服务启动与health探测保持合成库所有文件字节不变', snapshot(fixture) === before);
    // Node fetch 也可能带 Sec-Fetch-*；先走程序根签发口，再确认 API 真读成功，403 不能算零写入证据。
    const home = await fetch(srv.base + '/index.html', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
    const homeType = home.headers.get('content-type') || '', html = await home.text();
    const tokens = [...html.matchAll(/<meta name="__ctbToken" content="([0-9a-f]{16,128})">/g)];
    const homeReceipt = { pathname: '/index.html', status: home.status, contentType: homeType, tokenPresent: tokens.length === 1 };
    report.apiReads.push(homeReceipt);
    must('程序根GET返回200/HTML且提供唯一会话token', home.status === 200 && /^text\/html\b/i.test(homeType) && tokens.length === 1, homeReceipt);
    const token = tokens[0][1]; // 仅保留在当前进程内，收据和日志都不输出 token。
    async function getState(stage) {
      const res = await fetch(srv.base + '/api/state', { headers: { 'X-CTB-Token': token }, cache: 'no-store', signal: AbortSignal.timeout(30000) });
      const contentType = res.headers.get('content-type') || '', text = await res.text();
      let data; try { data = JSON.parse(text); } catch { }
      const validState = !!(data && data.version === stateBefore.version && Array.isArray(data.data) && data.data.length
        && Array.isArray(data.papers) && data.pending && Array.isArray(data.pending.items) && Number.isFinite(Date.parse(data.generatedAt))
        && !data.error && !data.degraded && !data.stateStale && !data.stateUnreadable && !data.pendingStale);
      const receipt = { stage, pathname: '/api/state', status: res.status, contentType, validState };
      report.apiReads.push(receipt);
      must(stage + '返回200/JSON且含完整未降级状态包', res.status === 200 && /^application\/json\b/i.test(contentType) && validState, receipt);
      return data;
    }
    const pendingFile = path.join(fixture, '_待确认.json'), pendingStat = fs.statSync(pendingFile);
    const expectedFingerprint = { mtimeMs: pendingStat.mtimeMs, size: pendingStat.size,
      hash: createHash('sha1').update(fs.readFileSync(pendingFile)).digest('hex').slice(0, 16) };
    // 生成器显式留下空 _pendingSrc；首次合法 GET 会补派生指纹并更新 generatedAt。
    // 只准这一次、这四个具名字段变化；题库/台账/其他状态字段仍全量对账。
    const firstResponse = await getState('首次认证GET');
    const firstState = sampleState('首次认证GET完成、浏览器启动前'), firstSnapshot = snapshot(fixture);
    const firstVerdict = initialRefreshVerdict(stateBefore, firstState, expectedFingerprint, Date.now());
    report.initialRefresh = { stateDiff: firstVerdict.diff, expectedFingerprint, changedFixtureFiles: changedFiles(before, firstSnapshot) };
    must('首次GET仅更新generatedAt并按当前待办字节补齐三个指纹字段', firstVerdict.ok, report.initialRefresh);
    must('首次GET除状态派生包外所有合成库文件字节不变', JSON.stringify(report.initialRefresh.changedFixtureFiles) === JSON.stringify(['_状态.json']), report.initialRefresh.changedFixtureFiles);
    must('首次GET响应与落盘的派生时间及指纹一致', firstResponse.generatedAt === firstState.generatedAt
      && Object.entries(expectedFingerprint).every(([key, value]) => firstResponse._pendingSrc?.[key] === value));
    // 内存阴性对照：防止将这个具名例外退化成忽略整份 _状态.json。
    const rejectCases = [
      ['业务分区变化', s => { s.pending.open = Number(s.pending.open || 0) + 1; }],
      ['错误来源指纹', s => { s._pendingSrc.hash = 'invalid'; }],
      ['额外状态字段', s => { s.unexpected = true; }],
      ['派生时间倒退', s => { s.generatedAt = stateBefore.generatedAt; }],
    ].map(([name, mutate]) => {
      const candidate = JSON.parse(JSON.stringify(firstState)); mutate(candidate);
      return { name, rejected: !initialRefreshVerdict(stateBefore, candidate, expectedFingerprint, Date.now()).ok };
    });
    must('首次刷新例外拒绝业务字段/错误指纹/未知字段/时间异常', rejectCases.every(row => row.rejected), rejectCases);
    await getState('预热后复读GET');
    const uiStateBefore = sampleState('复读确认稳定、浏览器启动前'), uiBefore = snapshot(fixture);
    report.stabilityChangedFixtureFiles = changedFiles(firstSnapshot, uiBefore);
    must('预热后复读GET保持包括状态包在内的所有文件字节不变', uiBefore === firstSnapshot, report.stabilityChangedFixtureFiles);
    const debugPort = await freePort();
    profile = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-selection-profile-' + process.pid + '-'));
    child = spawn(edge, ['--headless=new', '--edge-skip-compat-layer-relaunch', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--remote-debugging-port=' + debugPort, '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore', windowsHide: true });
    let target;
    for (let i = 0; i < 80 && !target; i++) {
      try { target = (await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json()).find(p => p.type === 'page'); } catch { }
      if (!target) await pause(200);
    }
    if (!target) throw new Error('独立 Edge 调试端口未就绪');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    c = new Cdp(ws);
    await c.send('Runtime.enable'); await c.send('Page.enable'); await c.send('Log.enable');
    await c.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: "localStorage.setItem('ctb2.seen','1');localStorage.setItem('ctb2.student',JSON.stringify('全部'));localStorage.removeItem('ctb2.side');localStorage.removeItem('ctb2.filters');" });
    await c.send('Page.navigate', { url: srv.base + '/index.html?ctbPort=' + srv.port });
    async function until(expression, timeout = 5000) {
      const start = Date.now();
      do { if (await c.evaluate(expression)) return true; await pause(50); } while (Date.now() - start < timeout);
      return false;
    }
    A('独立合成库启动且有可组卷题', await until('!!(window.CTB&&CTB.shell&&CTB.model.cards.length&&CTB.model.cards.some(x=>CTB.model.canGroup(x.card)))', 20000));
    sampleState('真实浏览器boot完成、交互前');
    must('预热后真实浏览器boot保持合成库所有文件字节不变', snapshot(fixture) === uiBefore);
    await c.evaluate(geometry); await c.evaluate(installHostStubs);
    const q = s => JSON.stringify(s);
    async function click(selector) {
      await c.evaluate("document.querySelectorAll('.toast').forEach(x=>x.click());true");
      await pause(120);
      await c.evaluate(`(function(){const el=document.querySelector(${q(selector)});if(!el)throw new Error('找不到按钮：'+${q(selector)});el.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});return true;})()`);
      await c.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
      const p = await c.evaluate(`(function(){const el=document.querySelector(${q(selector)}),r=el.getBoundingClientRect();const x=r.left+r.width/2,y=r.top+r.height/2;return {x,y,disabled:!!el.disabled,hit:el===document.elementFromPoint(x,y)||el.contains(document.elementFromPoint(x,y))};})()`);
      if (p.disabled || !p.hit) throw new Error('按钮不能实际点击：' + selector + ' ' + JSON.stringify(p));
      await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
      await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    }
    async function key(name, modifiers = 0, codeOverride) {
      const codes = { Tab: 9, Escape: 27, Enter: 13, ArrowDown: 40, ArrowUp: 38 };
      const params = { key: name, code: name, windowsVirtualKeyCode: codeOverride || codes[name], modifiers, ...(name === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}) };
      await c.send('Input.dispatchKeyEvent', { type: 'keyDown', ...params });
      await c.send('Input.dispatchKeyEvent', { type: 'keyUp', ...params });
    }
    async function shot(name) {
      if (stateProbe) return;
      await pause(80);
      const png = await c.send('Page.captureScreenshot', { format: 'png' });
      const rel = 'tests/out/upgrade-' + name + '.png';
      fs.writeFileSync(path.join(E.REPO, rel), Buffer.from(png.data, 'base64')); report.screenshots.push(rel);
    }
    async function summary() {
      return c.evaluate(`({count:CTB.model.basketCount(),selected:document.getElementById('bkSelected').textContent,pressed:document.querySelectorAll('#bkList [data-basket][aria-pressed="true"]').length,status:document.querySelector('#statusbar .sb-selection .num')?.textContent||'0',badge:document.querySelector('.nav-item[data-r="paper"] .nav-badge')?.textContent||'0',focusKey:document.activeElement?.dataset.key,focusBasket:document.activeElement?.hasAttribute('data-basket')})`);
    }
    for (const width of stateProbe ? [390] : [390, 768, 1024, 1536]) {
      await c.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
      for (const theme of stateProbe ? ['light'] : ['light', 'dark']) {
        const label = width + ' ' + theme, current = { width, theme };
        report.cases.push(current);
        await c.evaluate(`CTB.host.mode=probeOriginalMode;CTB.shell.applyTheme(${q(theme)});CTB.model.basketClear();CTB.shell.route('bank');true`);
        await click('#bkReset'); await pause(60);
        const rows = await c.evaluate('document.querySelectorAll("#bkList [data-basket]").length');
        A(label + ' 题库有真实可选行', rows > 1, { rows });
        const firstKey = await c.evaluate('document.querySelector("#bkList [data-basket]").dataset.key');
        await click('#bkList [data-basket]');
        let m = await summary(); current.single = m;
        A(label + ' 单选即时同步状态/侧栏/状态条', m.count === 1 && /^已选 1 题/.test(m.selected) && m.pressed === 1 && m.status === '1' && m.badge === '1', m);
        A(label + ' 单选重绘后焦点仍在同题按钮', m.focusBasket && m.focusKey === firstKey, m);
        await key('Enter'); await pause(30); m = await summary();
        A(label + ' 真实回车移出且焦点保留', m.count === 0 && m.pressed === 0 && /^已选 0 题/.test(m.selected) && m.focusKey === firstKey, m);
        await click('#bkAddBasket'); m = await summary(); current.bulk = m;
        const bulkN = Math.min(rows, 30);
        A(label + ' 批选即时同步且不重复选入', m.count === bulkN && m.pressed === bulkN && m.status === String(bulkN) && m.badge === String(bulkN) && m.selected.startsWith('已选 ' + bulkN + ' 题'), m);
        await click('#bkAddBasket'); m = await summary();
        A(label + ' 重复批选数量守恒', m.count === bulkN && m.pressed === bulkN, m);
        await c.evaluate("document.querySelectorAll('.toast').forEach(x=>x.click());document.getElementById('view').scrollTo({top:0,behavior:'instant'});true");
        await shot('bank-' + width + '-' + theme);
        await c.evaluate("(function(){const v=document.getElementById('view');v.scrollTo({top:v.scrollHeight,behavior:'instant'});return true;})()");
        await pause(60);
        const bankGeo = await c.evaluate(`(function(){const v=document.getElementById('view'),bar=document.querySelector('.selection-summary'),last=document.querySelector('#bkList .lrow:last-child');return {body:document.documentElement.scrollWidth,view:probeRect(v),bar:probeRect(bar),last:probeRect(last),buttons:[...bar.querySelectorAll('button')].map(el=>({id:el.id,rect:probeRect(el),inView:probeInView(el)})),lastHit:last.contains(document.elementFromPoint(last.getBoundingClientRect().left+20,last.getBoundingClientRect().bottom-5))};})()`);
        current.bankGeometry = bankGeo;
        A(label + ' 选择条不遮住滚到底的末行', bankGeo.last.visible && bankGeo.last.width > 0 && bankGeo.last.top >= bankGeo.view.top && bankGeo.last.bottom <= bankGeo.bar.top + 1 && bankGeo.lastHit, bankGeo);
        A(label + ' 选择条所有按钮在视口内且无横向溢出', bankGeo.body <= width + 1 && bankGeo.buttons.length === 2 && bankGeo.buttons.every(b => b.inView), bankGeo);
        await shot('bank-bottom-' + width + '-' + theme);
        await click('#bkQ'); await c.send('Input.insertText', { text: '不存在的专项检索词' });
        A(label + ' 搜索零结果真实更新且禁用批选', await until('document.querySelectorAll("#bkList .lrow").length===0&&!!document.querySelector("#bkList [data-a=reset]")&&document.getElementById("bkAddBasket").disabled'));
        const emptyText = await c.evaluate('document.getElementById("bkList").textContent');
        A(label + ' 空态说明条件和可操作重置', /筛选把.*题全挡掉了/.test(emptyText) && /不存在的专项检索词/.test(emptyText), emptyText);
        await click('#bkList [data-a=reset]');
        A(label + ' 空态重置恢复题目和空搜索', await c.evaluate(`document.querySelectorAll('#bkList .lrow').length===${rows}&&document.getElementById('bkQ').value===''&&!document.getElementById('bkAddBasket').disabled`));
        await click('#bkQ');
        const outline = await c.evaluate('probeOutline(document.getElementById("bkQ"))');
        A(label + ' 搜索框焦点环可见', outline.focus && outline.visible && outline.style !== 'none' && outline.width >= 2 && outline.color !== 'rgba(0, 0, 0, 0)', outline);
        // 明确在防抖窗口内离页，再等旧回调结束；不得误碰 paper 的 DOM。
        await c.send('Input.insertText', { text: '离页防抖' });
        await c.evaluate("CTB.shell.route('paper',{reset:true});true"); await pause(260);
        A(label + ' 搜索防抖离页无错误且仍在组卷页', await c.evaluate("CTB.shell.currentRoute()==='paper'&&!!document.querySelector('.paper-layout')&&!/视图渲染出错/.test(document.getElementById('view').textContent)"));
        await c.evaluate("CTB.host.mode='shell';CTB.shell.route('paper',{reset:true});document.getElementById('view').scrollTo({top:0,behavior:'instant'});true");
        const paperGeo = await c.evaluate(`(function(){const l=document.querySelector('.paper-layout'),s=document.querySelector('.paper-selection'),o=document.querySelector('.paper-options'),steps=[...document.querySelectorAll('.workflow-steps>li')];return {selection:probeRect(s),options:probeRect(o),columns:getComputedStyle(l).gridTemplateColumns,body:document.documentElement.scrollWidth,steps:steps.map(x=>({text:x.textContent.trim(),current:x.getAttribute('aria-current'),rect:probeRect(x)})),preview:probeRect(document.getElementById('ppPrev')),primary:[...document.querySelectorAll('#view .btn.primary')].map(x=>x.id)};})()`);
        current.paperGeometry = paperGeo;
        A(label + ' 组卷布局可见且无横向溢出', paperGeo.body <= width + 1 && paperGeo.selection.width > 0 && paperGeo.options.width > 0, paperGeo);
        A(label + (width > 1100 ? ' 桌面设置和已选题双栏' : ' 窄窗已选题优先且设置在下'), width > 1100
          ? Math.abs(paperGeo.selection.top - paperGeo.options.top) <= 1 && paperGeo.options.right < paperGeo.selection.left && paperGeo.selection.width > paperGeo.options.width
          : paperGeo.selection.bottom < paperGeo.options.top && Math.abs(paperGeo.selection.left - paperGeo.options.left) <= 1, paperGeo);
        A(label + ' 五步条唯一当前步骤为选题', paperGeo.steps.length === 5 && paperGeo.steps.filter(s => s.current === 'step').length === 1 && paperGeo.steps[0].current === 'step' && paperGeo.steps.every(s => s.rect.width > 0 && s.rect.left >= 0 && s.rect.right <= width + 1), paperGeo.steps);
        A(label + ' 配卷唯一主按钮为下一步预览', paperGeo.primary.length === 1 && paperGeo.primary[0] === 'pbPrev2', paperGeo.primary);
        await shot('paper-' + width + '-' + theme);
        const readyCount = await c.evaluate('CTB.model.basketCards().filter(x=>CTB.model.canGroup(x.card)).length');
        A(label + ' 已选题中有真实准入样本', readyCount > 0, { readyCount });
        await click('#ppPrev');
        A(label + ' 顶部预览入口实际生成卷面', await until("!!document.getElementById('pvSheets')&&document.getElementById('pvSheets').children.length>0"));
        let hierarchy = await c.evaluate(`({primary:[...document.querySelectorAll('#view .btn.primary')].map(x=>x.id),current:[...document.querySelectorAll('.workflow-steps>li')].findIndex(x=>x.getAttribute('aria-current')==='step'),buttons:['pvCommit','pvPrint','pvPreview','pvPrintAns'].map(id=>({id,rect:probeRect(document.getElementById(id))}))})`);
        A(label + ' 未保存预览唯一主按钮为保存且第二步激活', hierarchy.primary.length === 1 && hierarchy.primary[0] === 'pvCommit' && hierarchy.current === 1, hierarchy);
        A(label + ' 保存打印预览答案册按钮都实际布局且不越界', hierarchy.buttons.every(b => b.rect && b.rect.visible && b.rect.width > 0 && b.rect.left >= 0 && b.rect.right <= width + 1), hierarchy);
        await click('#pvBack'); await click('#pbPrev2');
        A(label + ' 底部主预览入口也能进入卷面', await until("!!document.getElementById('pvCommit')"));
        const callsBefore = await c.evaluate('probeHostCalls.length');
        await click('#pvCommit');
        A(label + ' 保存真实UI回调走模拟宿主并完成', await until("document.getElementById('pvCommit')?.disabled&&/已保存/.test(document.getElementById('pvCommit').textContent)&&document.getElementById('pvPrint').classList.contains('primary')"));
        hierarchy = await c.evaluate(`({primary:[...document.querySelectorAll('#view .btn.primary')].map(x=>x.id),current:[...document.querySelectorAll('.workflow-steps>li')].findIndex(x=>x.getAttribute('aria-current')==='step'),basket:CTB.model.basketCount(),marks:probeHostCalls.slice(${callsBefore}).filter(x=>x.op==='mark').map(x=>({action:x.action,ids:x.args.ids}))})`);
        current.saved = hierarchy;
        A(label + ' 已保存后唯一主按钮为打印且第四步激活', hierarchy.primary.length === 1 && hierarchy.primary[0] === 'pvPrint' && hierarchy.current === 3 && hierarchy.marks.length > 0 && hierarchy.marks.every(x => x.action === '组卷' && x.ids), hierarchy);
        await c.evaluate("document.querySelectorAll('.toast').forEach(x=>x.click());document.getElementById('view').scrollTo({top:0,behavior:'instant'});true");
        await shot('paper-preview-' + width + '-' + theme);
        const printBefore = await c.evaluate('probeHostCalls.length');
        await click('#pvPrint'); await until("!document.getElementById('pvPrint').disabled");
        await click('#pvPrintAns'); await until("!document.getElementById('pvPrintAns').disabled");
        await click('#pvPreview'); await pause(30);
        const prints = await c.evaluate(`probeHostCalls.slice(${printBefore}).map(x=>({op:x.op,name:x.name,title:x.title,htmlLength:(x.html||'').length}))`);
        A(label + ' 试卷答案册打印与打印预览仅触发内存桩', prints.filter(x => x.op === 'pdf').length === 2 && prints.filter(x => x.op === 'printPdf').length === 2 && prints.filter(x => x.op === 'print').length === 1 && prints.filter(x => x.op === 'pdf' || x.op === 'print').every(x => x.htmlLength > 0), prints);
        await c.evaluate("CTB.shell.printLock(false);CTB.host.mode=probeOriginalMode;CTB.shell.route('bank');document.getElementById('bkReset').click();document.getElementById('bkQ').focus();CTB.shell.palette();true");
        const palette = await c.evaluate(`({focus:document.activeElement.id,outline:probeOutline(document.getElementById('paletteInput')),inert:[...document.getElementById('app').children].filter(x=>x.id!=='paletteWrap').every(x=>x.inert),expanded:document.getElementById('paletteInput').getAttribute('aria-expanded')})`);
        A(label + ' 命令面板输入获焦/焦点环/背景inert', palette.focus === 'paletteInput' && palette.outline.visible && palette.outline.width >= 2 && palette.outline.style !== 'none' && palette.inert && palette.expanded === 'true', palette);
        await key('Tab'); const tab1 = await c.evaluate('document.activeElement.id');
        await key('Tab'); const tab2 = await c.evaluate('document.activeElement.id');
        await key('Tab', 8); const shiftTab = await c.evaluate('document.activeElement.id');
        A(label + ' 真实Tab与ShiftTab限定在面板内循环', tab1 === 'paletteClose' && tab2 === 'paletteInput' && shiftTab === 'paletteClose', { tab1, tab2, shiftTab });
        await key('Escape');
        A(label + ' 真实Esc关闭并归还搜索框焦点', await c.evaluate("document.getElementById('paletteWrap').hidden&&document.activeElement.id==='bkQ'&&![...document.getElementById('app').children].some(x=>x.inert)"));
        await c.evaluate('CTB.shell.palette();probeKeys=[];probeComposition=[];true');
        await c.send('Input.imeSetComposition', { text: '题库', selectionStart: 2, selectionEnd: 2 });
        await key('Enter', 0, 229);
        const ime = await c.evaluate(`({open:!document.getElementById('paletteWrap').hidden,route:CTB.shell.currentRoute(),focus:document.activeElement.id,keys:probeKeys.slice(),composition:probeComposition.slice(),value:document.getElementById('paletteInput').value})`);
        current.ime = ime;
        A(label + ' 真实中文预编辑和组合态回车不执行命令', ime.open && ime.route === 'bank' && ime.focus === 'paletteInput' && ime.value === '题库' && ime.keys.some(x => x.key === 'Enter' && x.composing && x.trusted) && ime.composition.some(x => x.type === 'compositionstart' && x.trusted), ime);
        await c.send('Input.insertText', { text: '题库' });
        await key('Escape');
        A(label + ' 中文组合提交后Esc正常关闭', await c.evaluate("document.getElementById('paletteWrap').hidden&&document.activeElement.id==='bkQ'"));
        A(label + ' 本轮无未捕获页面异常', c.errors.length === 0, c.errors);
        sampleState(label + '交互完成');
      }
    }
    A('整个专项零真实写请求', report.blockedRequests.length === 0, report.blockedRequests);
    const after = snapshot(fixture);
    report.changedFixtureFiles = changedFiles(uiBefore, after);
    report.stateDiff = stateDiff(uiStateBefore, sampleState('最终文件对账'));
    A('预热后整个浏览器专项保持合成库所有文件字节不变', after === uiBefore, report.changedFixtureFiles);
  } finally {
    if (c) {
      report.errors = c.errors;
      report.browserLogs = c.browserLogs;
      await c.send('Browser.close').catch(() => {});
      c.ws.close();
    }
    if (child && child.exitCode === null) child.kill();
    if (srv) await srv.stop();
    function alive(proc) { if(!proc)return false;try { process.kill(proc.pid,0);return true; }catch { return false; } }
    for (let i = 0; i < 30 && (alive(child) || (srv && alive(srv.proc))); i++) await pause(100);
    report.cleanup.edgeStopped = !alive(child);
    report.cleanup.serverStopped = !srv || !alive(srv.proc);
    if (profile) {
      // 只删除本进程刚创建、且身份前缀吻合的临时 Edge 配置目录。
      if (path.dirname(profile) !== os.tmpdir() || !path.basename(profile).startsWith('gn-selection-profile-')) throw new Error('拒绝清理意外路径');
      for (let i = 0; i < 15; i++) {
        try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch { await pause(100); }
      }
      report.cleanup.profileRemoved = !fs.existsSync(profile);
    }
    A('只启动的Edge与服务端均已回收', report.cleanup.edgeStopped && report.cleanup.serverStopped && report.cleanup.profileRemoved, report.cleanup);
  }
}
run().catch(err => { report.fatal = err.stack || String(err); A('专项完整执行', false, report.fatal); }).finally(() => {
  report.total = total; report.failed = failed; report.result = failed ? 'FAIL' : 'PASS';
  fs.writeFileSync(path.join(out, stateProbe ? 'upgrade-state-probe.json' : 'upgrade-selection-browser.json'), JSON.stringify(report, null, 2) + '\n');
  console.log('RESULT=' + report.result + ' 断言=' + total + ' 失败=' + failed);
  process.exitCode = failed ? 1 : 0;
});
