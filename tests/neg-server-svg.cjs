#!/usr/bin/env node
/**
 * SVG 静态图片契约：真实 index → stemHtmlSafe 的 fig 兜底 → host.asset → img。
 * 零依赖；仅本机 headless Edge/CDP、临时合成库和本机计数器；19030..19039 选空闲口。
 * raw HTTP 的 Sec-Fetch-* 是故意伪造的协议样例，不能充当真实浏览器证据或本机认证。
 * 两个源码副本只在 svgImageRequest 首句加 return false / true；正式与阴性共用判据。
 * 导出给既有 CSP/白名单用例的装置不创建目录、不物化 _测试环境 的默认库。
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SERVER = path.join(ROOT, 'src', 'tools', '_服务端.mjs');
const SVG_FN = 'function svgImageRequest(req) {';
const STATIC_FN = 'function staticAllowed(relPath, req, realPath) {';
const STATIC_CALL = '!fromApp && !staticAllowed(rel, req, real)';
const TERNARY = 'const csp = o.sandbox ? LIB_CSP : APP_CSP;';
const IMAGE_HEADERS = Object.freeze({
  'Sec-Fetch-Dest': 'image', 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Site': 'same-origin',
});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const urlPath = rel => '/' + rel.split('/').map(encodeURIComponent).join('/');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function requestBytes(port, pathname, { method = 'GET', headers = {}, timeoutMs = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    const q = http.request({ host: '127.0.0.1', port, method,
      path: encodeURI(pathname).replace(/%25([0-9a-f]{2})/gi, '%$1'), headers }, r => {
      const chunks = [];
      r.on('data', d => chunks.push(d));
      r.on('error', reject);
      r.on('aborted', () => reject(new Error('响应中断：' + pathname)));
      r.on('end', () => {
        const body = Buffer.concat(chunks), text = body.toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { }
        resolve({ status: r.statusCode, headers: r.headers, body, text, json });
      });
    });
    q.on('error', reject);
    q.setTimeout(timeoutMs, () => q.destroy(new Error('请求超时：' + pathname)));
    q.end();
  });
}

/** 同时探测并暂占所需端口；占用不足即失败，不挪到未知端口或已有服务。 */
async function findFreePorts(count) {
  const held = [], ports = [];
  try {
    for (let p = 19030; p <= 19039 && ports.length < count; p++) {
      const s = net.createServer();
      const free = await new Promise((resolve, reject) => {
        s.once('error', e => e.code === 'EADDRINUSE' ? resolve(false) : reject(e));
        s.listen({ host: '127.0.0.1', port: p, exclusive: true }, () => resolve(true));
      });
      if (free) { held.push(s); ports.push(p); }
    }
    if (ports.length !== count) throw new Error('19030..19039 空闲端口不足，期望 ' + count);
    return ports;
  } finally { await Promise.all(held.map(s => new Promise(r => s.close(r)))); }
}

/** 建立有内容指纹的合成状态，避免预热无意跑生成器；绝不使用用户库。 */
function seedState(lib, data = []) {
  fs.mkdirSync(lib, { recursive: true });
  const pending = path.join(lib, '_待确认.json');
  fs.writeFileSync(pending, JSON.stringify({ items: [] }) + '\n', 'utf8');
  const st = fs.statSync(pending), raw = fs.readFileSync(pending);
  fs.writeFileSync(path.join(lib, '_状态.json'), JSON.stringify({
    generatedAt: '2026-01-01T00:00:00.000Z', data, pending: { items: [] },
    papers: { papers: [] }, admit: {}, blindFresh: {}, figState: {}, origPage: {},
    dataHealth: {}, _pendingSrc: { mtimeMs: st.mtimeMs, size: st.size,
      hash: crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16) },
  }) + '\n', 'utf8');
}

function fileSha(file) {
  const fd = fs.openSync(file, 'r'), h = crypto.createHash('sha256'), buf = Buffer.alloc(65536);
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
    return h.digest('hex');
  } finally { fs.closeSync(fd); }
}

/** 全库逐文件 SHA256，无状态文件例外。链接本身单列；目标的实体文件在本库原位置入账。 */
function librarySnapshot(lib) {
  const rows = [];
  (function walk(dir, rel) {
    for (const name of fs.readdirSync(dir).sort()) {
      const abs = path.join(dir, name), key = rel ? rel + '/' + name : name;
      const st = fs.lstatSync(abs);
      if (st.isSymbolicLink()) {
        const target = path.relative(lib, fs.readlinkSync(abs)).replace(/\\/g, '/');
        rows.push([key, 'link', sha(target)]);
      } else if (st.isDirectory()) walk(abs, key);
      else if (st.isFile()) rows.push([key, st.size, fileSha(abs)]);
      else throw new Error('快照遇到未知文件类型：' + key);
    }
  })(lib, '');
  if (!rows.some(r => r[0] === '_状态.json')) throw new Error('全库快照缺 _状态.json');
  return JSON.stringify(rows);
}

async function warmAndSnapshot(port, lib, request = requestBytes) {
  const home = await request(port, '/index.html');
  const token = /<meta name="__ctbToken" content="([0-9a-f]+)">/.exec(home.text);
  if (home.status !== 200 || !token) throw new Error('预热拿不到真实 index token，port=' + port);
  const state = await request(port, '/api/state', { headers: {
    'X-CTB-Token': token[1], 'Sec-Fetch-Dest': 'empty',
    'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Site': 'same-origin',
  } });
  if (state.status !== 200 || !state.json || !Array.isArray(state.json.data) || state.json.degraded) {
    throw new Error('合法 GET /api/state 预热失败，port=' + port + ' status=' + state.status);
  }
  return librarySnapshot(lib);
}

/** 删除前验证绝对路径、临时父目录、前缀和非链接；只供本用例亲自 mkdtemp 的根。 */
function removeOwnedTemp(dir, prefix) {
  const abs = path.resolve(dir), parent = fs.realpathSync.native(os.tmpdir());
  if (path.dirname(abs).toLowerCase() !== parent.toLowerCase() || !path.basename(abs).startsWith(prefix)) {
    throw new Error('拒绝清理未核定临时路径');
  }
  if (!fs.existsSync(abs)) return;
  if (fs.lstatSync(abs).isSymbolicLink() || fs.realpathSync.native(abs).toLowerCase() !== abs.toLowerCase()) {
    throw new Error('拒绝清理重解析临时根');
  }
  fs.rmSync(abs, { recursive: true, force: true });
}

function declOf(src, name) {
  const key = 'const ' + name + ' = ', start = src.indexOf(key);
  if (start < 0) throw new Error('缺源码 CSP 声明：' + name);
  let q = '', j = start + key.length;
  for (; j < src.length; j++) {
    const c = src[j];
    if (q) { if (c === '\\') j++; else if (c === q) q = ''; }
    else if (c === '"' || c === "'" || c === '`') q = c;
    else if (c === ';') break;
  }
  if (j === src.length) throw new Error('CSP 声明未闭合：' + name);
  return new Function('PORT', 'return ' + src.slice(start + key.length, j));
}

function startAt(server, port, lib, observer) {
  const proc = spawn(process.execPath, observer ? ['--require', observer, server] : [server], { cwd: ROOT, windowsHide: true,
    stdio: observer ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'],
    env: Object.assign({}, process.env, { CTB_PORT: String(port), CTB_DATA: lib }) });
  const s = { proc, port, out: '', err: '', error: null, wire: [] };
  if (observer) proc.on('message', m => { if (m && m.kind === 'svg-http-observed') s.wire.push(m); });
  proc.stdout.on('data', d => { s.out += d; });
  proc.stderr.on('data', d => { s.err += d; });
  proc.on('error', e => { s.error = e; });
  s.stop = async () => {
    if (proc.exitCode !== null || proc.signalCode !== null || !proc.pid) return;
    const done = new Promise(resolve => proc.once('close', resolve));
    proc.kill();
    await Promise.race([done, sleep(2000)]);
    if (proc.exitCode === null && proc.signalCode === null) throw new Error('自有服务进程未退出：port=' + port);
  };
  return s;
}
async function ready(s) {
  const until = Date.now() + 20000;
  while (Date.now() < until) {
    if (s.error || s.proc.exitCode !== null) throw new Error('测试服务启动失败：port=' + s.port);
    try {
      if ((await requestBytes(s.port, '/health', { timeoutMs: 800 })).status === 200 &&
        s.out.includes('[ctb-server] http://127.0.0.1:' + s.port)) return;
    } catch { }
    await sleep(100);
  }
  throw new Error('自有服务 health 超时：port=' + s.port);
}

function cdpConnect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url), pending = new Map();
    const c = { events: [], id: 0, ws, owners: new Map(), attachErrors: [] };
    ws.onopen = () => resolve(c);
    ws.onerror = () => reject(new Error('CDP 连接失败'));
    ws.onclose = () => { for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error('CDP 断开')); } pending.clear(); };
    ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id); pending.delete(m.id); clearTimeout(p.timer);
        if (m.error) p.reject(new Error(JSON.stringify(m.error))); else p.resolve(m.result);
      } else if (m.method) {
        c.events.push(m);
        // 跨站 iframe 可能转 OOPIF；在它恢复前开启网络事件，归并到创建它的页面。
        if (m.method === 'Target.attachedToTarget' && c.owners.has(m.sessionId)) {
          const page = c.owners.get(m.sessionId), sid = m.params.sessionId;
          page.sessions.add(sid); c.owners.set(sid, page);
          (async () => {
            try {
              await c.send('Network.enable', {}, sid);
              await c.send('Runtime.enable', {}, sid);
              await c.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sid);
            } catch (e) { c.attachErrors.push(String(e.message)); }
            finally { try { await c.send('Runtime.runIfWaitingForDebugger', {}, sid); } catch (e) { c.attachErrors.push(String(e.message)); } }
          })();
        }
      }
    };
    c.send = (method, params = {}, sessionId) => new Promise((ok, bad) => {
      const id = ++c.id;
      const timer = setTimeout(() => { pending.delete(id); bad(new Error('CDP 超时：' + method)); }, 15000);
      pending.set(id, { resolve: ok, reject: bad, timer });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
    c.close = () => ws.close();
  });
}
async function evalPage(c, page, expression) {
  const r = await c.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, page.sid);
  if (r.exceptionDetails) throw new Error('浏览器求值失败：' + r.exceptionDetails.text);
  return r.result.value;
}
async function newPage(c) {
  const t = await c.send('Target.createTarget', { url: 'about:blank' });
  const at = await c.send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
  const page = { id: t.targetId, sid: at.sessionId, sessions: new Set([at.sessionId]) };
  c.owners.set(page.sid, page);
  for (const method of ['Network.enable', 'Page.enable', 'Runtime.enable']) await c.send(method, {}, page.sid);
  await c.send('Network.setCacheDisabled', { cacheDisabled: true }, page.sid);
  await c.send('Runtime.addBinding', { name: '__svgProbe' }, page.sid);
  await c.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, page.sid);
  return page;
}
async function waitPage(c, page, expression, ms = 12000) {
  const until = Date.now() + ms;
  do {
    if (await evalPage(c, page, expression)) return;
    await sleep(100);
  } while (Date.now() < until);
  throw new Error('真实页面条件超时');
}
const pageEvents = (c, page, from) => c.events.slice(from).filter(e => page.sessions.has(e.sessionId));
const lowerHeaders = headers => Object.fromEntries(Object.entries(headers || {}).map(([k, v]) => [k.toLowerCase(), v]));

// 被动记录真实服务端收到的原始头；不把 CDP 的某个重定向 hop 当成另一次响应的请求。
function wireHeaders(record) {
  const raw = record && record.rawHeaders;
  if (!Array.isArray(raw) || raw.length % 2) return {};
  const pairs = [];
  for (let i = 0; i < raw.length; i += 2) pairs.push([String(raw[i]).toLowerCase(), String(raw[i + 1])]);
  if (['sec-fetch-dest', 'sec-fetch-mode', 'sec-fetch-site'].some(k => pairs.filter(p => p[0] === k).length !== 1)) return {};
  return Object.fromEntries(pairs);
}
function wireContext(record, status, dest, mode, site) {
  const h = wireHeaders(record);
  return !!record && record.method === 'GET' && record.status === status && h['sec-fetch-dest'] === dest &&
    h['sec-fetch-mode'] === mode && h['sec-fetch-site'] === site;
}

function imageEvidence(events, url) {
  const response = events.find(e => e.method === 'Network.responseReceived' && e.params.response.url === url);
  if (!response) return { status: 0, type: '', headers: {} };
  const id = response.params.requestId;
  const extra = events.find(e => e.method === 'Network.requestWillBeSentExtraInfo' && e.params.requestId === id);
  return { status: response.params.response.status, type: response.params.type, id,
    headers: lowerHeaders(extra && extra.params.headers), responseHeaders: lowerHeaders(response.params.response.headers) };
}
/** 正式和强 false 替身使用同一个显示判据：尺寸、Image 200、真实 ExtraInfo 头必须一起成立。 */
function displayed(r) {
  return r.dom.fallback && r.dom.realAsset && r.dom.complete && r.dom.width === r.wantW && r.dom.height === r.wantH &&
    r.net.type === 'Image' && r.net.status === 200 && r.net.headers['sec-fetch-dest'] === 'image' &&
    r.net.headers['sec-fetch-mode'] === 'no-cors' && r.net.headers['sec-fetch-site'] === 'same-origin';
}
/** 正式和强 true 替身使用同一个文档拒绝判据，完全不靠 CSP 是否阻止执行来冒充 403。 */
function responseStatus(events, url) {
  const r = events.find(e => e.method === 'Network.responseReceived' && e.params.response.url === url);
  if (r) return r.params.response.status;
  // XFO/CORP 拦截时 responseReceived 可能缺席；ExtraInfo 是实际 HTTP 状态，按 requestId 关联。
  const requests = events.filter(e => e.method === 'Network.requestWillBeSent' && e.params.request.url === url);
  const ids = new Set(requests.map(e => e.params.requestId));
  const extra = events.find(e => e.method === 'Network.responseReceivedExtraInfo' && ids.has(e.params.requestId));
  return extra ? extra.params.statusCode : 0;
}
const documentDenied = (events, url) => responseStatus(events, url) === 403;

async function renderFig(c, page, rel, wantW, wantH) {
  const from = c.events.length;
  const dom = await evalPage(c, page, `(async function () {
    const card = {id:'SVG-SYNTHETIC', question:'合成题面', stemHtml:'<p>合成题面</p>', fig:${JSON.stringify(rel)}};
    const host = document.createElement('div'); host.id = 'svg-contract';
    const old = document.getElementById(host.id); if (old) old.remove();
    host.innerHTML = CTB.model.stemHtmlSafe(card); document.body.appendChild(host);
    const img = host.querySelector('.stem-figure > img');
    if (!img) return {fallback:false, realAsset:false};
    await new Promise(resolve => {
      if (img.complete) return resolve();
      const timer = setTimeout(resolve, 8000);
      img.addEventListener('load', () => {clearTimeout(timer); resolve();}, {once:true});
      img.addEventListener('error', () => {clearTimeout(timer); resolve();}, {once:true});
    });
    return {fallback:host.querySelectorAll('img').length === 1 && !/<(img|svg)\\b/i.test(card.stemHtml),
      realAsset:img.src === CTB.host.asset(card.fig), src:img.src, complete:img.complete,
      width:img.naturalWidth, height:img.naturalHeight, inlineRan:String(window.__svgScriptRan),
      foreignRan:String(window.__svgForeignRan)};
  })()`);
  // ExtraInfo 可早于或晚于 responseReceived；同 requestId 合并后再裁决，绝不造 Sec-Fetch 证据。
  const until = Date.now() + 3000;
  let events;
  do {
    events = pageEvents(c, page, from);
    const evidence = imageEvidence(events, dom.src);
    if (evidence.id && evidence.headers['sec-fetch-dest']) break;
    await sleep(50);
  } while (Date.now() < until);
  return { dom, net: imageEvidence(events, dom.src), events, wantW, wantH };
}

function edgeCandidates() {
  return [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean)
    .map(p => path.join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe')).filter(p => fs.existsSync(p));
}
function edgePids(profile) {
  const escaped = profile.replace(/'/g, "''");
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "Get-CimInstance Win32_Process -Filter \"Name='msedge.exe'\" | Where-Object { $_.CommandLine -like '*--user-data-dir=" + escaped + "*' } | Select-Object -ExpandProperty ProcessId"],
  { encoding: 'utf8', windowsHide: true });
  if (r.error || r.status !== 0) throw new Error('Edge 归属查询失败，不能声称残余为 0');
  return String(r.stdout).split(/\s+/).filter(x => /^\d+$/.test(x));
}
async function closeOwnEdge(edge, profile, cdp) {
  if (cdp) { try { await cdp.send('Browser.close'); } catch { } cdp.close(); }
  if (edge && edge.exitCode === null && edge.signalCode === null) edge.kill();
  for (let i = 0; i < 4; i++) {
    const pids = edgePids(profile);
    if (!pids.length) return;
    for (const pid of pids) {
      const k = spawnSync('taskkill.exe', ['/F', '/T', '/PID', pid], { stdio: 'ignore', windowsHide: true });
      if (k.error) throw new Error('自有 Edge 清理失败');
    }
    await sleep(200);
  }
  throw new Error('自有 headless Edge 未全部退出');
}

async function main() {
  let asserts = 0, fails = 0;
  const A = (name, cond, detail = '') => {
    asserts++; if (!cond) fails++;
    console.log('  ' + (cond ? '✔ ' : '✖ ') + name + (detail ? ' [' + detail + ']' : ''));
  };
  const out = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'gn-svg-' + process.pid + '-'));
  const lib = path.join(out, 'lib'), outside = path.join(out, 'outside'), profile = path.join(out, 'edge-profile');
  const observer = path.join(out, 'observe-http.cjs');
  const servers = [], snapshots = [], hits = [];
  let edge = null, cdp = null, counter = null, edgeAttempted = false;
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="40"><style>rect{fill:#257a52}</style><rect width="64" height="40"/><!--SVG-SOURCE--></svg>\n';
  const nonce = crypto.randomBytes(10).toString('hex');
  const rel = '九年级/物理/P0001-合成/题图.svg', evilRel = '九年级/物理/P0002-合成/恶意.svg';
  const w = (name, body) => { const dest = path.join(lib, ...name.split('/')); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, body); return dest; };
  let wantSvg;
  function svgHeaders(r, origin = false) {
    const h = r.headers, vary = String(h.vary || '').toLowerCase().split(/,\s*/);
    return h['content-security-policy'] === wantSvg && h['x-content-type-options'] === 'nosniff' &&
      h['cache-control'] === 'no-store' && h['cross-origin-resource-policy'] === 'same-origin' &&
      ['sec-fetch-dest', 'sec-fetch-mode', 'sec-fetch-site'].every(k => vary.includes(k)) && (!origin || vary.includes('origin'));
  }
  async function launch(server, port, label) {
    const s = startAt(server, port, lib, observer); servers.push(s); await ready(s);
    const snap = await warmAndSnapshot(port, lib); snapshots.push({ label, snap });
    console.log('EVIDENCE ' + JSON.stringify({ arm: label, warm: 'token GET /api/state 200', files: JSON.parse(snap).length, librarySha256: sha(snap) }));
    return s;
  }
  async function openApp(port) {
    const page = await newPage(cdp);
    await cdp.send('Page.navigate', { url: 'http://127.0.0.1:' + port + '/index.html' }, page.sid);
    await waitPage(cdp, page, '!!(window.CTB && CTB.host.mode === "server" && CTB.model.state && CTB.model.stemHtmlSafe && CTB.host.asset)');
    return page;
  }
  try {
    // Node 内置诊断通道只观察 request/response；不替换 handler、不设置请求头或响应内容。
    fs.writeFileSync(observer, "'use strict';\n" +
      "require('node:diagnostics_channel').channel('http.server.request.start').subscribe(({request, response}) => {\n" +
      "  const url = request.url, method = request.method, rawHeaders = request.rawHeaders.slice();\n" +
      "  response.once('finish', () => { if (process.connected) process.send({kind:'svg-http-observed', url, method, rawHeaders, status:response.statusCode}, error => { if (error) console.error('SVG_HTTP_OBSERVER_ERROR ' + error.code); }); });\n" +
      "});\n", 'utf8');
    const sample = { method: 'GET', status: 403, rawHeaders: ['Sec-Fetch-Dest', 'iframe', 'Sec-Fetch-Mode', 'navigate', 'Sec-Fetch-Site', 'cross-site'] };
    A('请求头判据真实完整样例能通过', wireContext(sample, 403, 'iframe', 'navigate', 'cross-site'));
    A('请求头判据缺任一真实 Metadata 都判红', [0, 2, 4].every(i => !wireContext({ ...sample,
      rawHeaders: sample.rawHeaders.filter((_, j) => j < i || j > i + 1) }, 403, 'iframe', 'navigate', 'cross-site')));
    A('请求头判据逐个拒绝错误 Metadata、方法与状态', [0, 2, 4].every(i => !wireContext({ ...sample,
      rawHeaders: sample.rawHeaders.map((v, j) => j === i + 1 ? 'wrong-context' : v) }, 403, 'iframe', 'navigate', 'cross-site')) &&
      !wireContext({ ...sample, method: 'POST' }, 403, 'iframe', 'navigate', 'cross-site') &&
      !wireContext({ ...sample, status: 200 }, 403, 'iframe', 'navigate', 'cross-site'));
    A('请求头判据拒绝每一种重复 Metadata', [0, 2, 4].every(i => !wireContext({ ...sample,
      rawHeaders: [...sample.rawHeaders, ...sample.rawHeaders.slice(i, i + 2)] }, 403, 'iframe', 'navigate', 'cross-site')));
    A('请求头判据拒绝错上下文与空观察结果', !wireContext(sample, 403, 'image', 'no-cors', 'same-origin') &&
      !wireContext(undefined, 403, 'iframe', 'navigate', 'cross-site'));
    const [port, countPort, debugPort, mutantPort] = await findFreePorts(4);
    const src = fs.readFileSync(SERVER, 'utf8');
    for (const anchor of [SVG_FN, STATIC_FN, STATIC_CALL, TERNARY]) {
      if (src.split(anchor).length !== 2) throw new Error('源码锚点必须唯一：' + anchor);
    }
    wantSvg = declOf(src, 'SVG_CSP')(port);
    const directives = new Map(wantSvg.split(';').map(x => x.trim().split(/\s+/)).filter(x => x[0]).map(([k, ...v]) => [k, v.join(' ')]));
    A('SVG CSP 是无权限 sandbox + default-src none + 仅内联样式', directives.get('sandbox') === '' &&
      directives.get('default-src') === "'none'" && directives.get('style-src') === "'unsafe-inline'");
    A('SVG 不开放 img/font/connect/script 等源', [...directives.keys()].filter(k => k.endsWith('-src'))
      .every(k => ['default-src', 'style-src'].includes(k)));
    fs.mkdirSync(outside); fs.mkdirSync(profile);
    seedState(lib);
    w(rel, svg); w('upper.SVG', svg); w('local.png', require('../scripts/png-cjs.cjs').pngGray(2, 2, () => 100));
    const external = 'http://localhost:' + countPort + '/evil/';
    const evil = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="96" height="64" onload="__svgProbe(\'onload\')">' +
      '<!--' + nonce + '--><style>@import url("' + external + 'import.css");' +
      '@font-face{font-family:probe;src:url("' + external + 'font.woff2")}text{font-family:probe}' +
      'rect{fill:#258;background-image:url("' + external + 'background.png")}</style>' +
      '<script>globalThis.__svgScriptRan=1;__svgProbe("script");fetch("' + external + 'script-fetch")</script>' +
      '<script xlink:href="' + external + 'external.js"/>' +
      '<image href="' + external + 'image.png" width="10" height="10"/>' +
      '<foreignObject width="60" height="30"><div xmlns="http://www.w3.org/1999/xhtml">' +
      '<script>globalThis.__svgForeignRan=1;__svgProbe("foreign");</script>' +
      '<img src="' + external + 'foreign.png" onerror="__svgProbe(\'foreign-error\')"/></div></foreignObject>' +
      '<rect x="60" width="36" height="64"/><text x="1" y="50">合成</text></svg>\n';
    w(evilRel, evil);
    const denied = ['.hidden/a.svg', '_内部/a.svg', '_原图/_快照/a.svg', '.hidden.svg', '_private.svg', 'saved.bak-1.svg', '题干.html'];
    for (const name of denied) w(name, name.endsWith('.html') ? '<p>' + nonce + '</p>' : svg);
    const outsideFile = path.join(outside, 'outside.svg'); fs.writeFileSync(outsideFile, svg);
    // 建不出链接就是装置失效，响亮失败，不以 SKIP/假 0 交付。
    fs.symlinkSync(path.join(lib, ...rel.split('/')), path.join(lib, 'alias.png'), 'file');
    fs.symlinkSync(path.join(lib, 'local.png'), path.join(lib, 'alias.svg'), 'file');
    fs.symlinkSync(outside, path.join(lib, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
    for (const [name, size] of [['boundary.svg', 64 * 1024 * 1024], ['large.svg', 64 * 1024 * 1024 + 1]]) {
      const fd = fs.openSync(w(name, svg), 'r+');
      try { fs.ftruncateSync(fd, size); } finally { fs.closeSync(fd); }
    }
    counter = http.createServer((rq, rs) => {
      hits.push({ path: rq.url, ua: String(rq.headers['user-agent'] || '') });
      const target = 'http://127.0.0.1:' + port + urlPath(rel);
      if (rq.url === '/selfcheck.html') {
        rs.writeHead(200, { 'Content-Type': 'text/html' });
        return rs.end('<!doctype html><title>counter-positive</title><img id="positive" src="/positive.png">' +
          '<script>__svgProbe("positive");</script>');
      }
      if (rq.url === '/contexts.html') {
        rs.writeHead(200, { 'Content-Type': 'text/html' });
        const contextUrl = kind => target + '?ctx=' + kind + '&probe=' + nonce;
        return rs.end('<!doctype html><title>contexts</title>' +
          '<iframe src="' + contextUrl('iframe') + '"></iframe><object type="image/svg+xml" data="' + contextUrl('object') + '"></object>' +
          '<img src="' + contextUrl('cross-site') + '"><script>fetch(' + JSON.stringify(contextUrl('cross-fetch')) + ',{mode:"no-cors"});</script>');
      }
      if (/\.css(?:\?|$)/.test(rq.url)) { rs.writeHead(200, { 'Content-Type': 'text/css' }); return rs.end('body{color:red}'); }
      if (/\.js(?:\?|$)/.test(rq.url)) { rs.writeHead(200, { 'Content-Type': 'text/javascript' }); return rs.end('__svgProbe("external");'); }
      rs.writeHead(200, { 'Content-Type': 'image/png' });
      rs.end(require('../scripts/png-cjs.cjs').pngGray(2, 2, () => 20));
    });
    await new Promise((resolve, reject) => { counter.once('error', reject); counter.listen(countPort, '127.0.0.1', resolve); });
    const realServer = await launch(SERVER, port, 'real');
    const assetPath = urlPath(rel);
    for (const name of [rel, 'upper.SVG', evilRel]) {
      const r = await requestBytes(port, urlPath(name), { headers: IMAGE_HEADERS });
      A('raw 协议正例 ' + name + ' → 200 + SVG 专用头', r.status === 200 && r.headers['content-type'] === 'image/svg+xml' && svgHeaders(r));
      A('raw 协议正例源字节完全相同', r.body.equals(fs.readFileSync(path.join(lib, ...name.split('/')))));
    }
    const origin = await requestBytes(port, assetPath, { headers: Object.assign({ Origin: 'http://127.0.0.1:' + port }, IMAGE_HEADERS) });
    A('Vary 合并 Origin 和三种 Fetch Metadata', origin.status === 200 && svgHeaders(origin, true));
    const matrices = [
      ['raw 无 metadata', {}],
      ...Object.keys(IMAGE_HEADERS).map(k => ['raw 缺 ' + k, Object.fromEntries(Object.entries(IMAGE_HEADERS).filter(([key]) => key !== k))]),
      ...['document', 'iframe', 'object', 'empty', 'Image'].map(dest => ['raw dest=' + dest, Object.assign({}, IMAGE_HEADERS, { 'Sec-Fetch-Dest': dest })]),
      ...['cors', 'navigate', 'same-origin'].map(mode => ['raw mode=' + mode, Object.assign({}, IMAGE_HEADERS, { 'Sec-Fetch-Mode': mode })]),
      ...['cross-site', 'same-site', 'none'].map(site => ['raw site=' + site, Object.assign({}, IMAGE_HEADERS, { 'Sec-Fetch-Site': site })]),
    ];
    for (const [name, headers] of matrices) {
      const r = await requestBytes(port, assetPath, { headers });
      A(name + ' GET → 403，无 SVG 正文', r.status === 403 && !r.text.includes('SVG-SOURCE'));
    }
    for (const [method, status] of [['HEAD', 404], ['POST', 404], ['OPTIONS', 204]]) {
      const r = await requestBytes(port, assetPath, { method, headers: IMAGE_HEADERS });
      A(method + ' 保持静态路由语义 ' + status + '，无 SVG 正文', r.status === status && !r.text.includes('SVG-SOURCE'));
    }
    for (const name of [...denied, 'alias.png', 'alias.svg', 'escape/outside.svg']) {
      const r = await requestBytes(port, urlPath(name), { headers: IMAGE_HEADERS });
      A('metadata 齐全也拒绝 ' + name, r.status === 403 && !r.text.includes('SVG-SOURCE') && !r.text.includes(nonce));
    }
    const traversal = await requestBytes(port, '/..%2foutside%2foutside.svg', { headers: IMAGE_HEADERS });
    A('编码路径包含性仍拒绝越界', traversal.status === 403 && !traversal.text.includes('SVG-SOURCE'));
    for (const headers of [IMAGE_HEADERS, Object.assign({}, IMAGE_HEADERS, { Range: 'bytes=0-31' })]) {
      const r = await requestBytes(port, '/large.svg', { headers });
      A('64MiB+1 即使 Range 很小仍 413，不回退', r.status === 413 && !r.text.includes('SVG-SOURCE'));
    }
    const boundary = await requestBytes(port, '/boundary.svg', { headers: Object.assign({}, IMAGE_HEADERS, { Range: 'bytes=0-31' }) });
    A('恰好 64MiB 仍可单段 206', boundary.status === 206 && boundary.body.equals(Buffer.from(svg).subarray(0, 32)) && svgHeaders(boundary));
    for (const [range, status, body] of [
      ['bytes=0-15', 206, Buffer.from(svg).subarray(0, 16)],
      ['bytes=-8', 206, Buffer.from(svg).subarray(-8)],
      ['bytes=999999-', 416, Buffer.alloc(0)],
      ['bytes=0-1,5-6', 200, Buffer.from(svg)], ['items=0-1', 200, Buffer.from(svg)],
    ]) {
      const r = await requestBytes(port, assetPath, { headers: Object.assign({}, IMAGE_HEADERS, { Range: range }) });
      A('SVG Range ' + range + ' → ' + status + '，字节与安全头不回退', r.status === status && r.body.equals(body) && svgHeaders(r));
      if (status === 206) A('206 Content-Range 与 Accept-Ranges 完整', /^bytes \d+-\d+\/\d+$/.test(r.headers['content-range']) && r.headers['accept-ranges'] === 'bytes');
    }
    const deniedRange = await requestBytes(port, assetPath, { headers: { Range: 'bytes=0-15' } });
    A('Range 不能绕过缺 metadata 的 403', deniedRange.status === 403 && !deniedRange.text.includes('SVG-SOURCE'));

    const candidates = edgeCandidates();
    if (!candidates.length || typeof WebSocket !== 'function') throw new Error('缺本机 Edge 或 Node 内置 WebSocket；FAIL，不能 SKIP');
    edgeAttempted = true;
    edge = spawn(candidates[0], ['--headless=new', '--edge-skip-compat-layer-relaunch', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--disable-extensions', '--disable-sync', '--disable-background-networking',
      '--user-data-dir=' + profile, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=' + debugPort,
      '--remote-allow-origins=*', 'about:blank'], { stdio: 'ignore', windowsHide: true });
    let edgeError = null; edge.on('error', e => { edgeError = e; });
    let version = null;
    for (let i = 0; i < 80 && !version; i++) {
      if (edgeError || edge.exitCode !== null) throw new Error('headless Edge 启动失败');
      try { version = (await requestBytes(debugPort, '/json/version', { timeoutMs: 500 })).json; } catch { }
      if (!version) await sleep(100);
    }
    if (!version || !version.webSocketDebuggerUrl) throw new Error('CDP 未就绪');
    cdp = await cdpConnect(version.webSocketDebuggerUrl);
    A('Edge 进程归属查询正控：存活时确实能查到本 profile', edgePids(profile).length > 0);
    const positive = await newPage(cdp), positiveFrom = cdp.events.length;
    await cdp.send('Page.navigate', { url: 'http://localhost:' + countPort + '/selfcheck.html' }, positive.sid);
    await waitPage(cdp, positive, '!!(document.getElementById("positive") && document.getElementById("positive").naturalWidth === 2)');
    await sleep(200);
    A('真正浏览器计数器正控：图片加载 + 服务端收到 Edge 请求 + CDP Image 200',
      hits.some(h => h.path === '/positive.png' && h.ua.length > 0) &&
      imageEvidence(pageEvents(cdp, positive, positiveFrom), 'http://localhost:' + countPort + '/positive.png').status === 200);
    A('脚本探针正控：同一 Runtime binding 真能收到浏览器执行信号', pageEvents(cdp, positive, positiveFrom)
      .some(e => e.method === 'Runtime.bindingCalled' && e.params.name === '__svgProbe' && e.params.payload === 'positive'));
    console.log('EVIDENCE ' + JSON.stringify({ arm: 'counter-positive', browser: version.Browser,
      received: hits.filter(h => h.path === '/positive.png').map(h => ({ path: h.path, hasBrowserUa: h.ua.length > 0 })) }));
    await cdp.send('Target.closeTarget', { targetId: positive.id });

    const page = await openApp(port);
    for (const [name, width, height] of [[rel, 64, 40], [evilRel, 96, 64]]) {
      const wireFrom = realServer.wire.length;
      const r = await renderFig(cdp, page, name, width, height);
      A('真实 fig→stemHtmlSafe→host.asset→img 显示 ' + name, displayed(r),
        'natural=' + r.dom.width + 'x' + r.dom.height + ' status=' + r.net.status + ' type=' + r.net.type);
      A('真实浏览器响应 SVG_CSP/no-store/nosniff/CORP/Vary 完整', svgHeaders({ headers: r.net.responseHeaders || {} }));
      if (!r.net.id) throw new Error('真实图片响应缺失，无法查原字节');
      const body = await cdp.send('Network.getResponseBody', { requestId: r.net.id }, page.sid);
      A('浏览器收到的 SVG 正文等于源字节', Buffer.from(body.body, body.base64Encoded ? 'base64' : 'utf8').equals(fs.readFileSync(path.join(lib, ...name.split('/')))));
      A('恶意内容没有执行绑定或污染应用全局', r.dom.inlineRan === 'undefined' && r.dom.foreignRan === 'undefined' &&
        !r.events.some(e => e.method === 'Runtime.bindingCalled' && e.params.name === '__svgProbe'));
      const requestPath = new URL(r.dom.src).pathname;
      const wireUntil = Date.now() + 3000;
      while (Date.now() < wireUntil && !realServer.wire.slice(wireFrom).some(x => x.url === requestPath)) await sleep(50);
      const wire = realServer.wire.slice(wireFrom).filter(x => x.url === requestPath);
      A('被动请求观察正控：真实配图 GET 的实际三头和 200 完整', wire.length === 1 &&
        wireContext(wire[0], 200, 'image', 'no-cors', 'same-origin'));
      console.log('EVIDENCE ' + JSON.stringify({ arm: name === rel ? 'fig' : 'malicious-fig', type: r.net.type, status: r.net.status,
        naturalWidth: r.dom.width, naturalHeight: r.dom.height,
        metadataSource: 'Network.requestWillBeSentExtraInfo', metadata: Object.fromEntries(Object.entries(r.net.headers).filter(([k]) => k.startsWith('sec-fetch-'))) }));
    }
    await sleep(1000);
    A('恶意 SVG script/foreignObject/image/font/@import 均无外联', hits.filter(h => h.path.startsWith('/evil/')).length === 0);
    A('CDP 也未收到恶意 SVG 子资源成功响应', !cdp.events.some(e => e.method === 'Network.responseReceived' && e.params.response.url.includes('/evil/')));
    const fetchFrom = cdp.events.length, fetchUrl = 'http://127.0.0.1:' + port + assetPath + '?ctx=fetch';
    const fetchStatus = await evalPage(cdp, page, 'fetch(' + JSON.stringify(fetchUrl) + ').then(r=>r.status)');
    A('真实应用同源 fetch SVG → 403', fetchStatus === 403 && documentDenied(pageEvents(cdp, page, fetchFrom), fetchUrl));
    const nav = await newPage(cdp), navUrl = 'http://127.0.0.1:' + port + assetPath;
    const navFrom = cdp.events.length;
    await cdp.send('Page.navigate', { url: navUrl }, nav.sid); await sleep(700);
    A('真实 SVG 文档导航 → 403（同一文档判据）', documentDenied(pageEvents(cdp, nav, navFrom), navUrl));
    await cdp.send('Target.closeTarget', { targetId: nav.id });
    const contexts = await newPage(cdp), contextFrom = cdp.events.length;
    await cdp.send('Page.navigate', { url: 'http://localhost:' + countPort + '/contexts.html' }, contexts.sid);
    const contextsExpected = { iframe: ['iframe', 'navigate'], object: ['object', 'navigate'],
      'cross-site': ['image', 'no-cors'], 'cross-fetch': ['empty', 'no-cors'] };
    const contextUrl = kind => 'http://127.0.0.1:' + port + assetPath + '?ctx=' + kind + '&probe=' + nonce;
    const contextsUntil = Date.now() + 8000;
    while (Date.now() < contextsUntil && !Object.keys(contextsExpected).every(kind => {
      const target = contextUrl(kind);
      const events = pageEvents(cdp, contexts, contextFrom);
      return responseStatus(events, target) && realServer.wire.some(x => x.url === new URL(target).pathname + new URL(target).search);
    })) await sleep(100);
    for (const [kind, [dest, mode]] of Object.entries(contextsExpected)) {
      const target = contextUrl(kind);
      const events = pageEvents(cdp, contexts, contextFrom);
      A('真正浏览器 ' + kind + ' 请求到达服务端并收到 403', documentDenied(events, target));
      const sent = events.find(e => e.method === 'Network.requestWillBeSent' && e.params.request.url === target);
      const extra = sent && events.find(e => e.method === 'Network.requestWillBeSentExtraInfo' && e.params.requestId === sent.params.requestId);
      const wire = realServer.wire.filter(x => x.url === new URL(target).pathname + new URL(target).search);
      const metadata = wireHeaders(wire[0]);
      A(kind + ' 的实际请求严格为 ' + dest + '/' + mode + '/cross-site', wire.length === 1 &&
        wireContext(wire[0], 403, dest, mode, 'cross-site'));
      console.log('EVIDENCE ' + JSON.stringify({ arm: kind, status: responseStatus(events, target),
        metadataSource: 'server request.rawHeaders via diagnostics_channel', wireMatches: wire.length,
        metadata: Object.fromEntries(Object.entries(metadata).filter(([k]) => k.startsWith('sec-fetch-'))),
        cdpExtraInfoDiagnosticCandidate: extra ? Object.fromEntries(Object.entries(lowerHeaders(extra.params.headers))
          .filter(([k]) => k.startsWith('sec-fetch-'))) : null }));
    }
    A('OOPIF 网络装置没有初始化失败', cdp.attachErrors.length === 0, cdp.attachErrors.join(' / '));
    await cdp.send('Target.closeTarget', { targetId: contexts.id });
    await cdp.send('Target.closeTarget', { targetId: page.id });

    // 完整复制真实程序；不替换 model/host/index/CSP/白名单，只改 helper 的首句。
    for (const [label, forced] of [['old-403', false], ['gate-bypassed', true]]) {
      const repo = path.join(out, label), tools = path.join(repo, 'src', 'tools');
      fs.mkdirSync(path.dirname(tools), { recursive: true });
      fs.cpSync(path.join(ROOT, 'src', 'tools'), tools, { recursive: true });
      fs.cpSync(path.join(ROOT, 'src', 'app'), path.join(repo, 'src', 'app'), { recursive: true });
      const changed = src.replace(SVG_FN, SVG_FN + '\n  return ' + forced + '; // 阴性自证：helper 首句');
      const js = path.join(tools, '_服务端.mjs'); fs.writeFileSync(js, changed, 'utf8');
      A(label + ' 替身精确只增加 helper 首句', changed.replace(SVG_FN + '\n  return ' + forced + '; // 阴性自证：helper 首句', SVG_FN) === src &&
        changed.includes(STATIC_CALL) && changed.includes(STATIC_FN) && changed.includes(TERNARY));
      const s = await launch(js, mutantPort, label);
      try {
        const p = await openApp(mutantPort), r = await renderFig(cdp, p, rel, 64, 40);
        if (!forced) A('可信阴性：旧 403 必须令同一个图片显示判据红', !displayed(r) && r.net.status === 403 && r.dom.width === 0 && r.dom.height === 0);
        else A('绕闸替身的图片装置仍正常（排除服务/浏览器失败假红）', displayed(r));
        await cdp.send('Target.closeTarget', { targetId: p.id });
        const doc = await newPage(cdp), docUrl = 'http://127.0.0.1:' + mutantPort + assetPath, from = cdp.events.length;
        await cdp.send('Page.navigate', { url: docUrl }, doc.sid); await sleep(700);
        const ev = pageEvents(cdp, doc, from);
        if (forced) {
          A('可信阴性：强 true 必须令同一个文档 403 判据红', !documentDenied(ev, docUrl) && responseStatus(ev, docUrl) === 200);
          const h = await requestBytes(mutantPort, '/题干.html');
          A('强 true 仍保留 HTML 白名单拒绝', h.status === 403 && !h.text.includes(nonce));
          const raw = await requestBytes(mutantPort, assetPath);
          A('强 true 保留 SVG 专用 CSP 与原字节', raw.status === 200 && svgHeaders(raw) && raw.body.equals(Buffer.from(svg)));
        } else A('旧 403 替身的文档拒绝判据仍绿', documentDenied(ev, docUrl));
        console.log('EVIDENCE ' + JSON.stringify({ arm: label, imageJudge: displayed(r), document403Judge: documentDenied(ev, docUrl), imageStatus: r.net.status }));
        await cdp.send('Target.closeTarget', { targetId: doc.id });
      } finally { await s.stop(); }
    }
  } catch (e) {
    A('装置或契约异常：响亮 FAIL，不 SKIP', false, String(e && e.message || e).replaceAll(out, '<temp>'));
  } finally {
    try { if (edgeAttempted) { await closeOwnEdge(edge, profile, cdp); A('仅本 profile 的 headless Edge 已全部退出', true); } }
    catch (e) { A('自有 Edge 清理失败', false, String(e.message)); }
    for (const s of servers.reverse()) { try { await s.stop(); } catch (e) { A('自有服务清理失败', false, String(e.message)); } }
    A('被动观察 IPC 未报告传输错误', servers.every(s => !s.err.includes('SVG_HTTP_OBSERVER_ERROR')));
    if (counter && counter.listening) await new Promise(resolve => counter.close(resolve));
    for (const { label, snap } of snapshots) {
      try { A(label + ' 预热后全库逐文件 SHA256 不变（包括状态文件）', librarySnapshot(lib) === snap); }
      catch (e) { A(label + ' 全库 SHA256 对账异常', false, String(e.message)); }
    }
    try { removeOwnedTemp(out, 'gn-svg-'); A('仅核过的自建临时目录已删除', !fs.existsSync(out)); }
    catch (e) { A('临时目录清理失败', false, String(e.message)); }
  }
  console.log('\nRESULT=' + (fails ? 'FAIL(' + fails + ')' : 'PASS') + ' SVG 图片上下文与浏览器安全 断言=' + asserts);
  process.exitCode = fails ? 1 : 0;
}

module.exports = { requestBytes, findFreePorts, seedState, librarySnapshot, warmAndSnapshot, removeOwnedTemp };
if (require.main === module) main().catch(e => {
  console.error('RESULT=FAIL SVG 装置初始化失败 断言=1 [' + String(e && e.message || e) + ']');
  process.exitCode = 1;
});
