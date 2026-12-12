#!/usr/bin/env node
/**
 * 真实桌面壳（WebView2）通道内的目视验收 —— 2026-10-11
 *
 * 为什么单独做这一步：之前所有截图都走**服务端 7187 通道**（headless Edge + setDeviceMetricsOverride），
 * 而用户实际使用的是 **WebView2 壳的 file:// 通道**。CSS/JS 同一份、e2e 也真跑在壳上，但"没在壳里亲眼看过"
 * 是唯一剩下的证据缺口。本脚本连壳的 CDP（9223），在**真实壳**里截图并核对两处修复。
 *
 * 用法：先 `node tests/launch-dev.cjs`（拉壳 + CDP 9223），再 `node tests/verify-shell-visual.cjs`
 * 产物：_probe\shell-shots\*.png
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');   // 2026-10-12：原写死真库绝对路径，改为自推导
/* ★ 2026-10-23：页面 URL 判据走唯一实现（老布局 /v2/index.html 已搬到 src\app\index.html） */
const E = require('./_测试环境.cjs');
/* ★ 2026-10-12：单次 CDP 调用超时（基础设施缺陷修复）。
   原 send() 挂上 pending 就永远不超时，而 evalJs 用 awaitPromise:true ——
   页面里只要有一个卡住的 Promise，整条门禁就无限期挂住（实测卡过 20~40 分钟，只能人工 kill）。
   门禁必须永远能自己跑完。覆盖：CTB_CDP_TIMEOUT（毫秒，默认 20000）。 */
function cdpTimeout() { const v = Number(process.env.CTB_CDP_TIMEOUT); return Number.isFinite(v) && v > 0 ? v : 20000; }
const PORT = +(process.env.CTB_CDP_PORT || 9223);
const BASE = 'http://127.0.0.1:' + PORT;
const OUT = path.join(ROOT, '_probe', 'shell-shots');
function osWindowMonitor() {
  const exe = path.join(ROOT, 'src', 'app', '拾光小册.exe').replace(/'/g, "''");
  const command = [
    "$ErrorActionPreference='Stop'",
    'Add-Type \'using System; using System.Runtime.InteropServices; public static class WindowDpi { [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h); [DllImport("user32.dll")] public static extern IntPtr GetWindowDpiAwarenessContext(IntPtr h); [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c); }\'',
    'Add-Type -AssemblyName System.Windows.Forms',
    `$p=@(Get-Process -Name '拾光小册' -ErrorAction Stop | Where-Object {$_.Path -eq '${exe}' -and $_.MainWindowHandle -ne 0})`,
    'if($p.Count -ne 1){throw "Expected one development shell window"}',
    '$h=$p[0].MainWindowHandle',
    '$previous=[WindowDpi]::SetThreadDpiAwarenessContext([WindowDpi]::GetWindowDpiAwarenessContext($h))',
    'if($previous -eq [intptr]::Zero){throw "Cannot read host monitor bounds"}',
    'try {$b=[System.Windows.Forms.Screen]::FromHandle($h).Bounds; $dpi=[WindowDpi]::GetDpiForWindow($h)} finally {[void][WindowDpi]::SetThreadDpiAwarenessContext($previous)}',
    '$previous=[WindowDpi]::SetThreadDpiAwarenessContext([intptr](-4))',
    'if($previous -eq [intptr]::Zero){throw "Cannot read physical monitor bounds"}',
    'try {$physical=[System.Windows.Forms.Screen]::FromHandle($h).Bounds} finally {[void][WindowDpi]::SetThreadDpiAwarenessContext($previous)}',
    '[pscustomobject]@{pid=$p[0].Id;x=$b.X;y=$b.Y;width=$b.Width;height=$b.Height;physicalWidth=$physical.Width;physicalHeight=$physical.Height;dpi=$dpi}|ConvertTo-Json -Compress',
  ].join('; ');
  const text = require('child_process').execFileSync('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', command],
    { encoding: 'utf8', timeout: 10000, windowsHide: true }).trim();
  return JSON.parse(text);
}
function pixelDimensionsMatch(cssW, cssH, dpr, pixels) {
  const tolerance = Math.max(2, dpr);
  return [cssW, cssH, dpr, pixels.width, pixels.height].every(x => Number.isFinite(x) && x > 0) &&
    Math.abs(cssW * dpr - pixels.width) <= tolerance &&
    Math.abs(cssH * dpr - pixels.height) <= tolerance;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dec = u => { try { return decodeURIComponent(u || ''); } catch { return u || ''; } };
let fails = 0, skips = 0, total = 0;   /* ★ 2026-11-13：total 供 `断言=N` 对账用（run.mjs 的断言数对账 fail-closed） */
const A = (n, ok, d) => { total++; console.log(`${ok ? '[OK]  ' : '[FAIL]'} ${n}${d !== undefined ? '  → ' + String(d).slice(0, 200) : ''}`); if (!ok) fails++; };
const S = (n, why) => { skips++; console.log(`[SKIP]${n}  → ${why}`); };

async function listTargets() { const r = await fetch(BASE + '/json/list'); if (!r.ok) throw new Error('list ' + r.status); return r.json(); }
class Cdp {
  constructor() { this.id = 0; this.pm = new Map(); this.jsErrors = []; }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')); });
    const c = new Cdp(); c.ws = ws;
    ws.onmessage = ev => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.id && c.pm.has(m.id)) { const p = c.pm.get(m.id); c.pm.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); }
      else if (m.method === 'Runtime.exceptionThrown') c.jsErrors.push(JSON.stringify(m.params.exceptionDetails).slice(0, 300));
      else if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning')) c.jsErrors.push(m.params.type + ': ' + (m.params.args || []).map(a => a.value || a.description || '').join(' ').slice(0, 300));
    };
    return c;
  }
  send(method, params = {}, timeoutMs = cdpTimeout()) { const id = ++this.id; return new Promise((res, rej) => {
      const _t = setTimeout(() => { this.pm.delete(id); rej(new Error('CDP 超时 ' + timeoutMs + 'ms：' + method)); }, timeoutMs);
      this.pm.set(id, { res: v => { clearTimeout(_t); res(v); }, rej: e => { clearTimeout(_t); rej(e); } }); this.ws.send(JSON.stringify({ id, method, params })); }); }
  async evalJs(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, cdpTimeout());
    if (r.exceptionDetails) throw new Error('eval 失败: ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
    return r.result && r.result.value;
  }
  async shot(f) { const r = await this.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(OUT, f), Buffer.from(r.data, 'base64')); return path.join(OUT, f); }
  close() { try { this.ws.close(); } catch { } }
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  /* ★ 2026-11-13（定案「13 断言 1 失败」）：改了这里，改前是
   *     find(t => /v2\/index\.html/.test(...)) || find(t => t.type === 'page')
   *   两个缺陷叠在一起：
   *     ① 第一选择器的 `/v2/index.html` 是**老布局**（本文件 L15 的注释早就写明它已搬到
   *        src\app\index.html）⇒ 永远不匹配 ⇒ 实际一直靠兜底在工作；
   *     ② 兜底 `find(t.type === 'page')` 会拿到 WebView2 起来瞬间那个 **about:blank**，
   *        于是连上空白页 ⇒ `[FAIL] 真实壳是 file:// 通道` ⇒ `RESULT=FAIL(1) 断言=13 失败=1`。
   *        实证：拉壳后不睡直接跑，必现（见 _测试环境.cjs 里 waitAppPageTarget 的注释）。
   *   现在：只认 app 页面 + 有界等待（唯一实现 E.waitAppPageTarget），等不到就**显式判红**，
   *   不再静默退化成空白页——"拿错页面"必须红在说清原因的那条断言上。 */
  /* ★ 2026-11-19（用例间相互拖死）：full 里本用例排在 `verify-v2-route-cta.cjs` 之后，
     而后者偶发 CDP 超时（`Execution context was destroyed`）会把壳拖死/关掉 ⇒
     本用例拿到的 target 列表为空 ⇒ 判红。**那是环境被杀，不是产品缺陷**（单跑两者都 PASS）。
     修法：等不到就先**自己拉起壳**再等一次（launch-dev 是幂等的：先杀旧壳再起），
     拉完仍拿不到才判红——这样用例不再依赖"前一个用例有没有把壳弄活"。 */
  let { page: pg, targets, waitedMs } = await E.waitAppPageTarget(BASE, { timeoutMs: 20000 });
  if (!pg) {
    console.log('（CDP ' + PORT + ' 上没有 app page target —— 多半是前一个用例把壳拖死了，自行拉起一次）');
    try {
      require('child_process').execFileSync(process.execPath, [path.join(__dirname, 'launch-dev.cjs')],
        { cwd: ROOT, stdio: 'pipe', timeout: 180000 });
    } catch (e) {
      console.log('  拉起开发壳失败：' + String((e && e.message) || e).slice(0, 200));
    }
    ({ page: pg, targets, waitedMs } = await E.waitAppPageTarget(BASE, { timeoutMs: 30000 }));
  }
  if (!pg) {
    const seen = (Array.isArray(targets) ? targets : []).map(t => t.type + ':' + dec(t.url).slice(0, 60));
    console.log('[FAIL] 20s 内没等到真正的 app page target（CDP ' + PORT + '）—— 现有 target：' + JSON.stringify(seen));
    console.log('       判据只认 <…>/index.html（E.isAppUrl 唯一实现）。壳没起/页面没导航完，本用例无从量测。');
    console.log('RESULT=FAIL(1) 断言=1');
    process.exit(1);
  }
  if (waitedMs > 1500) console.log('（等 app page target 用了 ' + waitedMs + 'ms —— 壳刚起来时先有 about:blank，属正常现象）');
  console.log('通道 =', E.isFileAppUrl(dec(pg.url)) ? '真实桌面壳 file:// ✔' : '非壳页面：' + pg.url);
  console.log('URL =', dec(pg.url).slice(0, 120));

  const c = await Cdp.connect(pg.webSocketDebuggerUrl);
  await c.send('Runtime.enable'); await c.send('Page.enable');

  /* ★ 2026-11-13（同一条纪律的第二层）：**URL 对了 ≠ 页面能用了**。
     实测：拿到 file:///…index.html 只用了 2799ms，但此刻页面还在 boot
     （`ctbMode` 仍是 `boot`、`CTB.model.cards` 为空、侧栏还没渲染）⇒
     后面三条断言红成
       · [FAIL] 走的是桌面壳通道 → boot
       · [FAIL] 连点 5 次后提示不堆叠 → 可见 undefined 条
       · [FAIL] 「学科盘面」标题不是一字一行 → {"found":false}
     这三条**都不是产品缺陷**，是"在对象就绪之前就量它"。同族缺陷本会话已记过两次
     （page target 选错、断言数清账），所以这里一次做对：
     **先有界等 boot 完成（≤25s），并把等待结果作为一条显式断言**；等不到就红在它上面，
     不会把"没准备好"伪装成"功能坏了"。判据与 e2e-ui / neg-v2-pagesmoke 同口径
     （`CTB.model.cards` 非空 = 数据到位 = boot 真的走完）。 */
  let booted = false, bootTries = 0;
  for (; bootTries < 50 && !booted; bootTries++) {
    try { booted = await c.evalJs('!!(window.CTB && CTB.model && CTB.model.cards && CTB.model.cards.length)'); } catch { }
    if (!booted) await sleep(500);
  }
  A('★ 页面已完成 boot（拿到卡片数据，侧栏/视图才量得准）', booted,
    booted ? ('等了 ' + (bootTries * 500) + 'ms，卡片 ' +
      (await c.evalJs('CTB.model.cards.length')) + ' 张') : '25s 内 boot 未完成');
  if (!booted) {
    c.close();
    console.log('\nRESULT=FAIL(' + fails + ')  断言=' + total + '  失败=' + fails);
    process.exit(1);
  }

  /* ① 真实窗口的 CSS 视口（这一步就是要量真壳，而不是 headless 设的）
   *
   * ★ 2026-10-12 重写判据。改之前这里写死了两台机器的常量：
   *     A('真实壳视口符合"1500 宽 + 125% 缩放"预期', V.w >= 1400 && V.w <= 1600)
   *     A('DPR = 1.25（系统 125% 缩放）', Math.abs(V.dpr - 1.25) < 0.01)
   *   它们测的是"当年那台 1920×1080 + 125% 缩放的机器"，**不是产品属性**。
   *   后果实测：本机是 3072×1728 + 150% ⇒ 恒红 ⇒ 门禁长期红 ⇒ 真回归被淹没
   *   （同 L-175「可选工具 ≠ 机械化」的变种：不是没挂，是挂了但永远红）。
   *
   * 现在测真正该测的**不变量**（换任何机器都成立）：
   *     · CSS 视口宽 ≤ 屏幕宽（窗口不可能比屏幕还宽）
   *     · CSS 视口 = 屏幕宽 × 剩余比例，且内缩量在合理范围（窗体确实铺满了屏幕）
   *     · CSS 视口 × dpr 与实际截图像素一致（独立于宿主 DPI）
   *     · CSS 屏幕 × dpr 与 OS 按开发壳 HWND 及其 DPI 上下文读出的边界一致
   */
  const vp = await c.evalJs(`JSON.stringify({w:innerWidth,h:innerHeight,dpr:devicePixelRatio,screenW:screen.width,screenH:screen.height,aw:outerWidth,ah:outerHeight})`);
  console.log('== 真实壳视口 ==', vp);
  const V = JSON.parse(vp);

  A('真实壳是 file:// 通道（不是本机服务端）', E.isFileAppUrl(dec(pg.url)), dec(pg.url));

  // 不变量 1：视口宽不得超过屏幕宽
  A('★ CSS 视口宽 ≤ 屏幕宽（窗口没跑出屏幕）', V.w <= V.screenW + 1, `innerWidth=${V.w} screen.width=${V.screenW}`);
  // 不变量 2：窗体确实铺满了屏幕（内缩量很小），但没有超出
  const inset = V.screenW - V.w;
  /* ⚠ 2026-12-02：容差要与**不变量 1 一致**（那边是 `V.w <= V.screenW + 1`）。
     修前这里写死 `inset >= 0` ⇒ 同一组数据在两条不变量上给出相反的结论（自相矛盾）：
     Chromium 的 `innerWidth` 可能比 `screen.width` 大 1px（边框像素口径差），
     实测本机内缩=-1px ⇒ 不变量 1 通过、不变量 2 判红。
     ⇒ 判据统一成「内缩 ≥ -1px（允许 1px 边框差）且 ≤ 8% 屏宽」。 */
  A('★ 窗口铺满屏幕（左右内缩 ≤ 8% 屏宽，容许 1px 边框差）', inset >= -1 && inset <= V.screenW * 0.08, `内缩=${inset}px / 屏宽=${V.screenW}`);
  /* 不变量 3：dpr 自洽 + 与同一显示器的 OS 物理边界相符。
      ⚠⚠ 这里连踩两个坑，必须写下来：
        坑1：`screen.width` 在 Chromium 里**已经是 CSS 像素**（本机实测 screen.width=2458 == innerWidth=2458，
             而 Windows 报的**物理**分辨率是 3072 = 2458×1.25）。所以判"有没有把设备像素当 CSS 像素"
             **不能**写成 `w ≈ screen.width / dpr` —— 我第一版就这么写，又造出一条恒红断言。
        坑2：物理像素**不能要求是 8 的倍数**。Chromium 的 CSS 宽是取整过的（2458），
             乘 1.25 得 3072.5 而不是 3072。要求整除同样会恒红（我第二版的错）。
      坑3："桌面常见分辨率至少 1280px"不是产品不变量；小屏设备也可能是真实桌面。
      正确判法：先用实际截图核 DPR，再按开发壳 HWND 的 DPI 上下文比较显示器边界。
      DPI 不感知宿主会被 Windows 虚拟化：本机宿主 1097×617 对应物理 1920×1080；
      宿主 DPI=96 不是 WebView2 DPR（1.25），两者不能强制相等。 */
  const monitor = osWindowMonitor();
  const png = Buffer.from((await c.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
  const raster = { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
  const screenOk = (w, h, d) => pixelDimensionsMatch(w, h, d, monitor);
  const rasterOk = d => pixelDimensionsMatch(V.w, V.h, d, raster);
  const wrongDpr = V.dpr + 0.25;
  console.log('== 开发壳 HWND 所在显示器（Windows）==', JSON.stringify(monitor));
  A('★ dpr 与实际截图像素 / CSS 视口自洽', rasterOk(V.dpr), `CSS=${V.w}×${V.h}；截图=${raster.width}×${raster.height}；dpr=${V.dpr}`);
  A('★ CSS 屏幕 × dpr 与同一显示器 OS 宿主坐标边界相符',
    screenOk(V.screenW, V.screenH, V.dpr),
    `浏览器≈${Math.round(V.screenW * V.dpr)}×${Math.round(V.screenH * V.dpr)}；OS宿主=${monitor.width}×${monitor.height}；OS物理=${monitor.physicalWidth}×${monitor.physicalHeight}`);
  A('★ 自证 · 判据有牙齿（错误 dpr 不匹配实际截图）',
    !rasterOk(wrongDpr) && rasterOk(V.dpr),
    `坏 dpr=${wrongDpr}→${rasterOk(wrongDpr)}；实测 dpr=${V.dpr}→${rasterOk(V.dpr)}`);
  // 自证二：错误 DPR 与错误宽度都必须被同一显示器边界判据拒绝。
  const wrongWidth = V.screenW + Math.max(100, Math.round(V.screenW * 0.1));
  A('★ 自证二 · 物理像素判据有牙齿（错 dpr 与错宽度都判红）',
    screenOk(V.screenW, V.screenH, V.dpr) &&
    !screenOk(V.screenW, V.screenH, wrongDpr) &&
    !screenOk(wrongWidth, V.screenH, V.dpr),
    `OS宿主=${monitor.width}×${monitor.height}；正确=${screenOk(V.screenW, V.screenH, V.dpr)}；坏dpr→${screenOk(V.screenW, V.screenH, wrongDpr)}；错误宽=${wrongWidth}→${screenOk(wrongWidth, V.screenH, V.dpr)}`);

  /* ② 通道标识：宿主模式应为 shell */
  const mode = await c.evalJs(`String(window.ctbMode||(CTB.host&&CTB.host.mode)||'?')`);
  console.log('== 宿主模式 ==', mode);
  A('走的是桌面壳通道（ctbHost/postMessage）', /shell/i.test(mode), mode);

  /* ③ 两处修复在真壳里的复验 —— ⚠ 必须是**有牙齿**的断言：
     第一版写成"当前可见提示 ≤2 条"⇒ 当时可见 0 条也判通过（**空真**，正是本仓铁律禁止的那类）。
     第二版改为连点侧栏「今日总览」5 次 —— 但它依赖"库里恰好有会触发 toast 的数据"：
     实测 full 跑出 `断言=13`（无 toast 可观察走 S() 不计数）而基线是 14，
     **断言数随库数据漂移**，对账 fail-closed 当场判红（抓得对）。
     ⇒ 现在**自己造前提**：直接调 `CTB.shell.toast()` 发同一文案 5 次。
       去重键是 `t:<type>|<msg>`（shell.js:377），同 key 只累加 ×N、不新增节点
       ⇒ 无论库里有什么数据，都能稳定量到"同文案不堆叠"，断言数恒定（不再随数据漂移）。 */
  const provoke = await c.evalJs(`(async function(){
    if (!(window.CTB && CTB.shell && typeof CTB.shell.toast === 'function'))
      return JSON.stringify({clicked:0,err:'没有 CTB.shell.toast'});
    var box=document.getElementById('toasts');
    if(!box) return JSON.stringify({clicked:0,err:'没有 #toasts 容器'});
    /* 先清空：把上一轮遗留的提示清掉，保证量的是本次这 5 次 */
    box.innerHTML='';
    var MSG='__probe_toast_dedupe__';
    for(var i=0;i<5;i++){ CTB.shell.toast(MSG,'warn',9000); await new Promise(function(r){setTimeout(r,120)}); }
    await new Promise(function(r){setTimeout(r,400)});
    /* ⚠ 选择器口径（我自己踩过）：容器 id=toasts / class=toasts 自身也匹配星号通配的 class 选择器，
       用它计数会把容器算成一条提示（假阳性：误报"2 条重复"）。必须用 #toasts 的直接子元素 .toast 精确选取。 */
    var vis=[].slice.call(box.querySelectorAll(':scope > .toast')).filter(function(e){return !e.classList.contains('out')});
    var texts=vis.map(function(e){ var m=e.querySelector('.t-m'); return (m?m.textContent:e.textContent||'').trim().replace(/\\s+/g,' ').slice(0,60)});
    var r={clicked:5,visible:vis.length,texts:texts,uniq:new Set(texts).size,
      stackTop:vis.length?Math.round(Math.min.apply(null,vis.map(function(e){return e.getBoundingClientRect().top}))):null,
      stackH:vis.length?Math.round(vis.reduce(function(a,e){return a+e.getBoundingClientRect().height},0)):0};
    /* 收尾：把探针提示清掉，不给后续断言留脏状态 */
    box.innerHTML='';
    return JSON.stringify(r);
  })()`);
  console.log('== 主动复现提示堆叠（同文案连发 5 次）==', provoke);
  const PR = JSON.parse(provoke);
  /* 前提自证：探针**确实**发出了 5 次（否则下面两条是空真） */
  A('★ 探针前提成立：同文案确实发了 5 次（不是空跑）', PR.clicked === 5, JSON.stringify(PR).slice(0, 200));
  A('★ 连发 5 次后提示不堆叠（同屏可见 ≤2 条）', PR.visible >= 1 && PR.visible <= 2, `可见 ${PR.visible} 条，累计高 ${PR.stackH}px`);
  /* 「提示不重复」：去重键相同 ⇒ 只应有 1 条可见（×5），不是 5 条同文案。
     这条现在**恒可量测**（前提由我们自己造），不再有 S() 空真分支 ⇒ 断言数稳定。 */
  A('★ 提示文案不重复（同 key 只累加 ×N，不新增节点）', PR.visible === 1 && PR.uniq === 1,
    `可见 ${PR.visible} 条 / 去重后 ${PR.uniq} 条 / 文案 ${JSON.stringify(PR.texts)}`);

  /* ④ 截图 + 切换断言。按稳定 data-r 点击真实导航，同时验证路由、活动导航与用户可见标题。
     旧探针以文案寻找按钮，菜单改名后根本没点击，还把上一页截图误挂到下一页名称下。 */
  const VIEWS = { dash: '今日总览', review: '开始复习', bank: '题库浏览', paper: '组卷打印', pending: '待办工作台', stats: '统计分析' };
  const curView = () => c.evalJs(`(function(){
    var title=document.querySelector('.tb-title'), active=document.querySelector('#sidebar .nav-item[aria-current="page"]');
    return {route:window.CTB&&CTB.shell&&CTB.shell.currentRoute(), title:title?(title.textContent||'').trim():'', active:active?active.dataset.r:''};
  })()`);
  async function go(id) {
    const before = await curView();
    const how = await c.evalJs(`(function(){
      var hit=document.querySelector('#sidebar .nav-item[data-r="'+${JSON.stringify(id)}+'"]');
      if(hit){hit.click();return 'sidebar';}
      return 'none';
    })()`);
    await sleep(900);
    const after = await curView();
    console.log(`   切「${VIEWS[id]}」：${before.title || '(空)'} → ${after.title || '(空)'}  [${how}]`);
    return how === 'sidebar' && after.route === id && after.active === id && after.title.includes(VIEWS[id]);
  }
  async function theme(t) { try { await c.evalJs(`(function(){document.documentElement.setAttribute('data-theme', ${JSON.stringify(t)}); try{localStorage.setItem('ctb2.theme', ${JSON.stringify(t)})}catch(e){} return 1})()`); } catch (e) { } await sleep(500); }

  /* 「学科盘面」几何：第一版选择器没命中就悄悄跳过 ⇒ 也是空真。改为**全文本搜索**且找不到即失败。
     ★ 2026-11-19（full 实测抓到的时序缺陷）：这条量的是**首页**上的「学科盘面」标题，
     但 full 跑进来时页面停在 `#stats`（统计分析视图）—— 该标题只在首页渲染 ⇒
     全文本搜索找不到 ⇒ `{"found":false}` 判红。单跑时恰好停在首页，所以此前没暴露。
     修法：量之前**先切回首页**（用同一个 go()，它已带"切换后必须匹配到目标视图名"的校验），
     切不过去就在那条上红，而不是把"页面不对"算成"标题样式坏了"。
     ⚠ 这段必须放在 go/curView 定义**之后**（const/函数声明不提升，提前调用会 ReferenceError）。 */
  const homeOk = await go('dash');
  A('★ 量「学科盘面」前先切回首页（否则量的是别的视图，空真/假红都不可信）', homeOk,
    '切回首页=' + (homeOk ? '✔' : '✘'));
  const grid = await c.evalJs(`(function(){
    var all=[].slice.call(document.querySelectorAll('*'));
    var hits=all.filter(function(e){
      if(!/学科盘面/.test(e.textContent||'')) return false;
      return ![].slice.call(e.children).some(function(ch){return /学科盘面/.test(ch.textContent||'')});
    });
    if(!hits.length) return JSON.stringify({found:false});
    var t=hits[0], r=t.getBoundingClientRect(), lh=parseFloat(getComputedStyle(t).lineHeight)||20;
    return JSON.stringify({found:true,tag:t.tagName,w:Math.round(r.width),h:Math.round(r.height),lh:Math.round(lh),
      lines:Math.max(1,Math.round(r.height/lh)), text:(t.textContent||'').trim().slice(0,20)});
  })()`);
  console.log('== 「学科盘面」标题几何（真壳）==', grid);
  const G = JSON.parse(grid);
  A('★「学科盘面」标题在真壳里不是一字一行', G.found === true && G.w > 60 && G.lines <= 1, JSON.stringify(G));

  const shots = [];
  const navOk = [];
  const dashOk = await go('dash'); await theme('light'); shots.push(await c.shot('shell-1-dash-light.png')); navOk.push([VIEWS.dash, dashOk]);
  await theme('dark'); shots.push(await c.shot('shell-2-dash-dark.png'));
  await theme('light');
  for (const [id, name] of [['bank', 'shell-3-bank.png'], ['review', 'shell-4-review.png'], ['paper', 'shell-5-paper.png'], ['pending', 'shell-6-pending.png'], ['stats', 'shell-7-stats.png']]) {
    const ok = await go(id); shots.push(await c.shot(name)); navOk.push([VIEWS[id], ok]);
  }
  await go('dash'); await theme('light');
  A('★ 视图切换都真的生效（不是同一页反复截图）', navOk.every(x => x[1]), navOk.map(x => `${x[0]}:${x[1] ? '✔' : '✘'}`).join(' '));

  /* ⑤ 真壳里不得有 JS 异常 */
  A('真壳内无 JS 异常/console error', c.jsErrors.length === 0, c.jsErrors.slice(0, 3).join(' | ') || '0 条');

  console.log('\n截图：'); shots.forEach(s => console.log('  ' + s));
  c.close();
  console.log(`\nRESULT=${fails ? 'FAIL(' + fails + ')' : 'PASS'}  断言=${total}  失败=${fails}`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.log('EXC ' + (e && e.stack || e)); process.exit(1); });
