/* 阴性对照：自造 820px 行内题图，经真实净化 / 组卷渲染后不得撑破卷面或抽屉。
 * 读取真实 CSS，headless Edge 实测屏幕和打印媒体；去掉 !important / 抽屉规则
 * 后必须重新量出溢出。所有卡片与 SVG 从零生成，不读取用户库或固定卡号。
 * 用法：node tests/neg-stem-img-fit.cjs
 */
'use strict';
const fs = require('fs');
const E = require('./_测试环境.cjs');
const path = require('path');
const vm = require('vm');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const ROOT = E.REPO;
const rd = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
const A = (label, ok, extra = '') => {
  if (ok) { pass++; console.log('  [OK]  ' + label + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  [FAIL] ' + label + (extra ? '  → ' + extra : '')); }
};

const CSS = rd('src/app/css/app.css');
const TOKENS = rd('src/app/css/tokens.css');
const fixture = E.allocTempDir('gn-testlib-');

/* ---------- 内存沙箱：载真实的 util/host/model ---------- */
const store = new Map();
const CTB = { util: {}, host: {}, model: {}, shell: {}, views: {} };
const sandbox = {
  console, JSON, Math, Date, Array, Object, String, Number, RegExp, Map, Set, WeakMap,
  isNaN, parseInt, parseFloat, encodeURIComponent, decodeURIComponent, CTB,
  localStorage: {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
  },
  window: { addEventListener() { } },
};
sandbox.globalThis = sandbox; sandbox.window = sandbox;
vm.createContext(sandbox);
for (const f of ['src/app/js/util.js', 'src/app/js/host.js', 'src/app/js/model.js', 'src/app/js/views/paper.js'])
  vm.runInContext(rd(f), sandbox, { filename: f });
const M = sandbox.CTB.model;

const MM2PX = 96 / 25.4;
const avail = (210 - 16 * 2) * MM2PX;          // .sheet 内容可用宽（px @96dpi）

/* ══ ① 合成超宽卡：实际 SVG 有 1200×600 像素，不用坏图占位 ══ */
console.log('═══ 合成卷面题图（行内 max-width:820px） ═══');
const image = path.join(fixture, '合成题图.svg');
fs.writeFileSync(image, '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="600" viewBox="0 0 1200 600">'
  + '<rect width="1200" height="600" fill="#eee"/><path d="M40 540L600 60L1160 540Z" fill="none" stroke="#333" stroke-width="8"/></svg>', 'utf8');
const card = {
  id: 'P9001', question: '观察合成示意图。', type: '选择题', answerMode: 'none', answer: 'A',
  stemHtml: '<div class="stem"><p>观察合成示意图。</p><img src="' + pathToFileURL(image).href
    + '" width="1200" height="600" style="max-width:820px" alt="合成题图"></div>',
};
const narrow = { ...card, id: 'P9002', stemHtml: card.stemHtml.replace('max-width:820px', 'max-width:260px').replace('width="1200"', 'width="260"') };
const html = M.stemHtmlSafe(card);
const declared = Number((html.match(/style="[^"]*max-width:\s*(\d+)px/) || [])[1] || 0);
A('前置：合成卡经真实 stemHtmlSafe 渲染出 <img> 且带行内 max-width:820px', /<img\b/.test(html) && declared === 820, 'declared=' + declared);
A('820px 确实超出纸面可用宽（' + avail.toFixed(0) + 'px）⇒ 行内 style 必须被压掉',
  declared > avail, '溢出 ' + (declared - avail).toFixed(0) + 'px');
const qSource = rd('src/app/js/views/paper.js').match(/function qHtml\(x, i, form\) \{[\s\S]*?\n  \}/);
A('组卷 qHtml 可从真实源码抽取', !!qSource);
if (!qSource) throw new Error('真实 qHtml 渲染入口未找到');
const qHtml = new Function('U', 'M', 'H', 'optsGrid', 'return (' + qSource[0] + ')')(
  sandbox.CTB.util, M, sandbox.CTB.host, sandbox.CTB.views.paper.optsGrid);
const paperWide = qHtml({ card }, 0, 'stem');
const paperNarrow = qHtml({ card: narrow }, 1, 'stem');
A('真实组卷渲染保留超宽图片与 q-stem 容器', /class="q-stem"/.test(paperWide) && /max-width:820px/.test(paperWide));

/* ══ ② 规则：纸面 img 必须能压过行内 style ══ */
console.log('\n═══ CSS 规则（删掉即红） ═══');
/* ⚠ 先剥掉注释再匹配：否则说明文字里的 `max-width:100%` 字样会把断言喂成恒真。 */
const RULES = CSS.replace(/\/\*[\s\S]*?\*\//g, '');
A('（判据自证）剥注释后仍有真规则被匹配到', /\.sheet[^{]*img\s*\{[^}]*\}/.test(RULES));
A('注释里出现的 max-width:100% 字样**未被**计入判据（正则已避开）',
  /\.sheet[^{]*img\s*\{[^}]*max-width:\s*100%\s*!important/.test(RULES), '剥注释后仍需 !important 才匹配');
A('纸面 img 的 max-width 带 !important（唯一能压过行内 style 的手段）',
  /\.sheet[^{]*img\s*\{[^}]*max-width:\s*100%\s*!important/.test(RULES));
A('纸面 img 带 height:auto（等比缩放，不压扁不变形）',
  /\.sheet[^{]*img\s*\{[^}]*height:\s*auto/.test(RULES));

/* ══ ③ 规则：抽屉侧也不能缺 ══ */
A('.stembox（抽屉题干）有 img 规则且带 !important',
  /\.stembox[^{]*img\s*\{[^}]*max-width:\s*100%\s*!important/.test(RULES));

/* ══ ④ 真浏览器屏幕 / 打印排版（浏览器不可达必须判红） ══ */
function findEdge() {
  const candidates = [];
  for (const root of [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]) {
    if (root) candidates.push(path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
  }
  return candidates.find(file => fs.existsSync(file)) || '';
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
class Cdp {
  constructor(ws) {
    this.ws = ws; this.seq = 0; this.pending = new Map();
    ws.onmessage = event => {
      const msg = JSON.parse(event.data);
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id); clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(JSON.stringify(msg.error))); else p.resolve(msg.result);
    };
  }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { ws.close(); reject(new Error('CDP 连接超时')); }, 10000);
      ws.onopen = () => { clearTimeout(timer); resolve(); };
      ws.onerror = () => { clearTimeout(timer); reject(new Error('CDP 连接失败')); };
    });
    return new Cdp(ws);
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('CDP 超时：' + method)); }, 10000);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
    return r.result && r.result.value;
  }
  close() {
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('CDP 会话已结束')); }
    this.pending.clear(); this.ws.close();
  }
}
const MEASURE = `(() => {
  return ['paper-wide', 'paper-narrow', 'drawer-wide'].map(id => {
    const root = document.getElementById(id);
    const img = root.querySelector('img');
    const container = root.querySelector('.q-stem') || root;
    const r = img.getBoundingClientRect(), c = container.getBoundingClientRect();
    const style = getComputedStyle(container);
    const right = c.right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth);
    return { id, loaded: img.complete && img.naturalWidth > 0,
      naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight,
      width: r.width, height: r.height,
      available: right - c.left - parseFloat(style.paddingLeft) - parseFloat(style.borderLeftWidth),
      over: r.right - right, ratioError: Math.abs(r.width / r.height - img.naturalWidth / img.naturalHeight) };
  });
})()`;

async function measure(edge, variants) {
  const { killProcessTree } = await import(pathToFileURL(E.tool('_子进程超时.mjs')).href);
  const port = await E.freePort();
  const proc = spawn(edge, ['--headless=new', '--edge-skip-compat-layer-relaunch', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--remote-debugging-port=' + port, '--user-data-dir=' + path.join(fixture, 'edge-profile'),
    '--window-size=1100,1600', 'about:blank'], { stdio: 'ignore', windowsHide: true, detached: process.platform !== 'win32' });
  /* 先订阅 close，避免关闭后才监听而错过事件；exit 不保证子进程句柄已释放。 */
  const closed = new Promise(resolve => proc.once('close', () => resolve(true)));
  let launchError = null;
  proc.on('error', e => { launchError = e; });
  let cdp;
  try {
    let target;
    for (let i = 0; i < 80 && !target; i++) {
      if (launchError) throw launchError;
      if (proc.exitCode !== null) throw new Error('Edge 提前退出：' + proc.exitCode);
      try {
        const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(1000) })).json();
        target = pages.find(t => t.type === 'page');
      } catch { }
      if (!target) await pause(100);
    }
    if (!target) throw new Error('Edge 调试口未就绪');
    cdp = await Cdp.connect(target.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    const out = {};
    for (const [name, css] of Object.entries(variants)) {
      const file = path.join(fixture, name + '.html');
      fs.writeFileSync(file, '<!doctype html><html><head><meta charset="utf-8"><style>' + TOKENS + '\n' + css
        + '</style><style>html,body{margin:0;padding:0}.print-area{display:block!important}</style></head><body>'
        + '<div id="printArea" class="print-area"><div class="sheet"><div id="paper-wide">' + paperWide
        + '</div><div id="paper-narrow">' + paperNarrow + '</div></div></div>'
        + '<div class="stembox" id="drawer-wide" style="width:320px">' + html + '</div></body></html>', 'utf8');
      const url = pathToFileURL(file).href;
      await cdp.send('Page.navigate', { url });
      let ready = false;
      for (let i = 0; i < 50 && !ready; i++) {
        ready = await cdp.evaluate('location.href === ' + JSON.stringify(url) + ' && document.readyState === "complete"');
        if (!ready) await pause(100);
      }
      if (!ready) throw new Error('合成排版页未加载：' + name);
      await cdp.evaluate('(async () => { await document.fonts.ready; await Promise.all(Array.from(document.images, img => img.decode())); return true; })()');
      for (const media of ['screen', 'print']) {
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: media === 'print' ? Math.round(avail) : 1100,
          height: 1600, deviceScaleFactor: 1, mobile: false });
        await cdp.send('Emulation.setEmulatedMedia', { media });
        out[name + '-' + media] = await cdp.evaluate(MEASURE);
      }
    }
    return out;
  } finally {
    if (cdp) cdp.close();
    /* 在父进程仍在时按本轮 pid 关整棵树；先 Browser.close / 裸 kill 会漏掉持有 profile 的子进程。 */
    if (proc.pid) {
      const stopped = killProcessTree(proc.pid);
      if (!stopped.killed) throw new Error('本轮 Edge 进程树关闭失败：' + stopped.note);
    }
    let closeTimer;
    const closeReceived = await Promise.race([closed, new Promise(resolve => { closeTimer = setTimeout(() => resolve(false), 5000); })]);
    clearTimeout(closeTimer);
    if (!closeReceived) throw new Error('本轮 Edge 进程树关闭后 5 秒内未收到 close');
  }
}

(async () => {
  console.log('\n═══ headless Edge：真实纸面 / 抽屉排版及阴性自证 ═══');
  const edge = findEdge();
  A('真实浏览器可用（缺失必须判红）', !!edge);
  if (!edge) return;
  const paperRule = /\.sheet \.q-stem img,\.sheet \.stem img,\.sheet \.stem-figure img\{[^}]*\}/;
  const drawerRule = /\.stembox img\{[^}]*\}/;
  const weakPaper = CSS.replace(paperRule, rule => rule.replace(/\s*!important/, ''));
  const noDrawer = CSS.replace(drawerRule, '');
  A('阴性变异一：仅移除纸面 img 的 !important', weakPaper !== CSS);
  A('阴性变异二：仅移除抽屉 img 封顶规则', noDrawer !== CSS);
  const out = await measure(edge, { real: CSS, weakPaper, noDrawer });
  for (const media of ['screen', 'print']) {
    const rows = out['real-' + media];
    A(media + '：三张图片均实际加载合成 SVG（1200×600）', rows.length === 3 && rows.every(r => r.loaded && r.naturalWidth === 1200 && r.naturalHeight === 600));
    for (const id of ['paper-wide', 'paper-narrow', ...(media === 'screen' ? ['drawer-wide'] : [])]) {
      const row = rows.find(r => r.id === id);
      A(media + '：' + id + ' 不溢出容器', row.width > 0 && row.over <= 1 && row.width <= row.available + 1,
        'width=' + row.width.toFixed(2) + ' / available=' + row.available.toFixed(2) + ' / over=' + row.over.toFixed(2));
      A(media + '：' + id + ' 等比缩放', row.height > 0 && row.ratioError < 0.01, 'ratioError=' + row.ratioError.toFixed(4));
    }
    const wide = rows.find(r => r.id === 'paper-wide');
    const small = rows.find(r => r.id === 'paper-narrow');
    A(media + '：纸面内容宽与 A4 页边距一致', Math.abs(wide.available - avail) <= 2, '实测=' + wide.available.toFixed(2));
    A(media + '：窄图片保持 260px，不被强行拉宽', Math.abs(small.width - 260) <= 1);
    const bad = out['weakPaper-' + media].find(r => r.id === 'paper-wide');
    A(media + ' 阴性自证：去掉 !important 后同一图片重新溢出 >100px', bad.loaded && bad.over > 100,
      'width=' + bad.width.toFixed(2) + ' / over=' + bad.over.toFixed(2));
  }
  const drawer = out['noDrawer-screen'].find(r => r.id === 'drawer-wide');
  A('抽屉阴性自证：去掉封顶规则后同一图片重新溢出 >400px', drawer.loaded && drawer.over > 400,
    'width=' + drawer.width.toFixed(2) + ' / over=' + drawer.over.toFixed(2));
})().catch(e => {
  A('真实浏览器排版执行完成', false, e.stack || String(e));
}).finally(async () => {
  /* Windows 进程退出后，profile 的文件句柄仍可能短暂占用。只重试本轮登记的 fixture，
     真实删不掉仍由下方原清理断言判红；cleanupTempDirs 失败也会清登记，每轮须重新登记。 */
  const deadline = Date.now() + 10000;
  do {
    E.registerTempDir(fixture);
    E.cleanupTempDirs();
    if (!fs.existsSync(fixture) || Date.now() >= deadline) break;
    await pause(100);
  } while (true);
  A('合成图片、排版页和浏览器配置目录已安全清理', !fs.existsSync(fixture));
  console.log('\nRESULT=' + (fail === 0 ? 'PASS' : 'FAIL') + ' 断言=' + (pass + fail) + ' 失败=' + fail);
  process.exitCode = fail === 0 ? 0 : 1;
});
