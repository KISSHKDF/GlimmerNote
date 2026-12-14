/* 错题本 2.0 · 数据通道（三形态自适应：桌面壳直连 → 本机服务端 → 离线只读）
 * 协议与 v1 桌面壳同族：JS 发 {id,op,payload} 字符串；壳回 {ctb:'resp',id,ok,data}（PostWebMessageAsJson）。 */
(function () {
  const H = CTB.host = {};
  H.mode = 'boot';          // shell | server | offline
  H.root = '';              // 资产 URL 前缀（程序侧 / 服务端）
  /* ★ 2026-10-23：程序与数据分家后，题面照片、原卷图、题干.html 都在**库目录**里，
     不在页面所在目录。资产前缀必须用壳报回来的 dataRoot，不能再从页面 URL 推。 */
  H.dataRoot = '';          // 库目录绝对路径（壳报回来的原样，供状态条显示）
  H.dataRootUrl = '';       // 库目录的 file:// 前缀（拼资产 URL 用）
  H.lastError = '';

  /* ★ 2026-10-12 路径自推导：原先把库前缀写死成一个绝对 file:// 路径（URL 编码的中文路径），
     目录一挪前端就指向不存在的位置。现在从**页面自身 URL** 推导：
     页面在 <题库根>/v2/index.html ⇒ 上溯两级就是题库根，转成 file URI 即资产前缀。
     页面若被以其它路径打开（如服务端 http 模式），下面 server 模式会用 origin，同样不依赖硬编码盘符。

     ⚠ 两个坑（都是实测踩到的）：
       坑1 **不能用 `new URL('../..', location.href)`** —— 本机实测它返回的是**库根的上级**（`file:///D:/…/`），
            中文目录名"错题本"在 URL 构造时被吃掉（location.href 里是 %E9%94%99…，`..` 回退后
            base 落到库根的上级目录），于是所有图片 ERR_FILE_NOT_FOUND（原卷图、红框坐标全取不到）。
       坑2 **file:// 的 `URL.origin` 是字符串 `"null"`**，不是空串；`origin + path` 会拼出
            `null/D:/…` 这种废串。所以 file:// 必须**整串手工拼**，不能用 origin。 */
  function rootFromLocation() {
    try {
      var href = location.href;
      var i = href.indexOf('://');
      if (i < 0) return '';
      var scheme = href.slice(0, i + 3);                 // 'file://' 或 'http://'
      var rest = href.slice(i + 3);
      var q = rest.search(/[?#]/);                        // 去掉查询串与锚点
      if (q >= 0) rest = rest.slice(0, q);
      var pathPart = decodeURIComponent(rest);            // file:// 后是 /D:/…；http 后是 127.0.0.1:7187/…
      // 去掉文件名（index.html），再退一级（v2 → 题库根）
      var rootPath = pathPart.replace(/[^/]*$/, '').replace(/v2\/$/, '');
      if (!rootPath) return scheme;                        // 退化：至少给出 scheme
      // ★ 必须补尾斜杠：资产 URL 是 root + 相对路径，缺斜杠会拼成
      //   file:///…/v2/index.html七年级-学生B/…（门禁实测就是这个 ERR）。
      if (rootPath.charAt(rootPath.length - 1) !== '/') rootPath += '/';
      return scheme + encodeURI(rootPath);
    } catch (e) { return ''; }
  }
  H.rootFromLocation = rootFromLocation;

  /* 绝对目录路径 → file:// 前缀。为什么不直接 new URL('file://' + p)：
     Windows 路径里的中文/空格必须逐段百分号编码，且 file:// 的 origin 是字符串 "null"，
     随手拼会得到 "null/D:/…" 这种废串（上面坑2 记过）。这里整串手工拼。 */
  function fileUrlOfDir(abs) {
    try {
      if (!abs) return '';
      var p = String(abs).replace(/\\/g, '/');
      if (p.charAt(1) === ':') p = '/' + p;                 // D:/a → /D:/a
      if (p.charAt(p.length - 1) !== '/') p += '/';
      return 'file://' + encodeURI(p).replace(/#/g, '%23').replace(/\?/g, '%3F');
    } catch (e) { return ''; }
  }
  H.fileUrlOfDir = fileUrlOfDir;

  /* 端口：唯一真源是**程序根 `端口.json`**（C# 壳读它，再由两条路给到页面：
     ① 壳注入的 window.__ctbPortDefault（首屏就有）；② hello 回执的 port（见 H.init））。
     页面的覆盖顺序（与壳同口径）：?ctbPort= → localStorage → 壳注入/回执值 → location.port（服务端直连）。
     ★ 2026-10-29 R2 SC-09：这里**不再写死 7187**。原来 5 处各写一份默认值，改端口要动 5 个文件；
     现在前端一个默认值都不留 —— 拿不到就返回 ''，probeServer() 直接判"没有服务端"（**不猜**，
     宁可落离线模式，也不去连一个自己臆想的端口）。 */
  H.port = (function () {
    try {
      const q = new URLSearchParams(location.search).get('ctbPort');
      if (q && /^\d+$/.test(q)) { try { localStorage.setItem('ctb.port', q); } catch (e) { } return q; }
      const saved = localStorage.getItem('ctb.port');
      if (saved && /^\d+$/.test(saved)) return saved;
      const inj = window.__ctbPortDefault;
      if (inj && /^\d+$/.test(String(inj))) return String(inj);
      /* 服务端/浏览器直连：当前页面的端口就是服务端端口（http://127.0.0.1:<port>/index.html） */
      if (location.port && /^\d+$/.test(location.port)) return location.port;
    } catch (e) { }
    return '';
  })();
  H.serverOrigin = H.port ? ('http://127.0.0.1:' + H.port) : '';
  /* ★ 2026-10-30 S02：服务端本轮启动的**随机 token**，由服务端注入的 index.html 给出
     （2026-11-03 起是 `<meta name="__ctbToken" content="…">`，注入点在 </head> 之前 ⇒ 早于本文件执行；
      原来是内联 <script>，被程序页 CSP 的 script-src 'self' 拦掉后才改的——见 _服务端.mjs 同日注释）。
     为什么要有它：服务端已取消对 `Origin: null` 的信任（不透明源与 file:// 在 HTTP 层不可区分），
     光靠 Origin 只剩"浏览器替我们填的自述"，本机网页仍能伪造请求头。token 是"只有本服务页面
     才拿到"的那一半证据，所有 /api/* 请求必须带上（见下面 apiFetch）。
     ⚠ 拿不到 token ≠ 服务端坏了：它等于"这个页面不是服务端发出来的"（file:// 直开 / 桌面壳），
     此时**不进 server 模式**（见 probeServer），免得落进"health 通、每个 /api 都 403"的半死状态。 */
  H.token = (function () {
    try {
      const m = document.querySelector('meta[name="__ctbToken"]');
      const t = m && m.content;
      /* 只认服务端生成的那种十六进制串（长度给足余量）：注入失败/被别的页面写成花串时按"没有"处理 */
      return (t && /^[0-9a-f]{16,128}$/i.test(String(t))) ? String(t) : '';
    } catch (e) { return ''; }
  })();
  /* 服务端状态降级（2026-10-30 B01）：`GET /api/state` 读不出磁盘 `_状态.json` 时会在响应体里带
     `degraded` / `degradedDetail`。页面不能把它当正常数据吞掉（那正是这次审计要修掉的"静默降级"），
     所以在通道层就记住它，由状态条（shell.js statusbar）显示出来。null = 本通道没有降级。 */
  H.degraded = null;
  /* 端口来源的自我说明（状态条/排障用；只描述"这个值是从哪来的"，不参与逻辑）。 */
  H.portSource = (function () {
    try {
      const q = new URLSearchParams(location.search).get('ctbPort');
      if (q && /^\d+$/.test(q)) return '?ctbPort=';
      if (localStorage.getItem('ctb.port')) return 'localStorage';
      if (window.__ctbPortDefault) return '端口.json（壳注入）';
      if (location.port && /^\d+$/.test(location.port)) return '页面端口';
    } catch (e) { }
    return '未取得';
  })();

  /* ---------- 通道探测 ---------- */
  async function probeServer() {
    if (!H.serverOrigin) return false;   /* 端口未知（端口真源没读到）⇒ 不猜、不试（R2 SC-09） */
    /* ★ 2026-10-30 S02：没有 token 就**不认**这个服务端。token 只由服务端注入的 index.html 提供，
       所以"没 token"的真实含义是"这个页面不是服务端发的"（file:// 直开、桌面壳里的那份）。
       改前这类页面靠服务端信任 `Origin: null` 才读得到数据；那条信任已按审计 S02 取消，
       继续硬连只会得到一个"health 通、/api/* 全 403"的半死状态（用户看到的是空白界面 + 一堆 403）。
       现在直接判"没有服务端" → 落到 offline 模式，界面说"离线（无数据）"，是**诚实**的降级。
       桌面壳那条路不受影响：它走 postMessage（H.mode='shell'），根本不探测 HTTP 服务端。 */
    if (!H.token) return false;
    try {
      const r = await fetch(H.serverOrigin + '/health', { cache: 'no-store' });
      return r.ok;
    } catch (e) { return false; }
  }
  /* ★ 2026-10-30 S02/S06：server 模式下**所有** /api/* 请求的唯一出口。
     集中一处加 `X-CTB-Token`（改前四处 fetch 各写一份 header，加一个鉴权头就得改四遍，
     漏一处就是"某个功能莫名 403"）；顺带统一 `cache:'no-store'`。
     ⚠ 只给 /api/* 用：静态资源（图/题干/css）不带 token，也不需要。 */
  /* ★ 2026-12-01（C3-6）：`apiFetch` 此前**没有任何超时** —— 服务端挂死（工具进程卡住、
     端口被别的东西占住、连接建了但响应不来）时，前端就一直等，界面永远停在"正在读…"。
     桌面壳通道有 180 秒桥超时兜着，网络通道却**没有** ⇒ 同一个症状在两种形态下表现完全不同
     （壳模式最终会超时报错，网页模式**永不停**）。
     现在：加 `AbortController` + 定时器，给一个**明确**的网络通道超时，并抛**可归因**的错误。

     为什么是 30 秒：与该文件既有桥超时（180 秒）协调 —— 桥超时覆盖的是「壳跑一个真工具」
     （重建状态包实测十几秒、批改写盘更久），给 180 秒有据；而网络通道读的是**已生成的静态状态包**
     （本机服务端 `GET /api/state` 实测 1–80ms），30 秒已经是三个数量级的余量。
     ⚠ 口径不统一会让"同一个操作在两种形态下超时时间差 6 倍"变成新的困惑源，所以这里显式写死并注释理由。

     ⚠ 超时错误必须**可归因**：只说"请求失败"用户无从下手 ⇒ 错误消息带上
       ① 走的是哪条通道（服务端 /api/xxx）、② 超时多少秒、③ 原始原因（AbortError ⇒ 超时）。
     抛出的 Error 带 `timeoutMs` 标记，便于调用方与测试区分「超时」与「真失败」。 */
  const API_FETCH_TIMEOUT_MS = 30000;
  function apiFetch(pathAndQuery, opts) {
    if (H.mode !== 'server') return Promise.reject(new Error('未连接数据通道'));
    const o = Object.assign({}, opts || {});
    const h = Object.assign({}, o.headers || {});
    if (H.token) h['X-CTB-Token'] = H.token;
    o.headers = h;
    o.cache = 'no-store';
    /* 调用方自带的 signal 不覆盖（那是他自己的取消语义）——本函数只保证"一定会有终点"。 */
    const hasOwnSignal = !!(o.signal && typeof o.signal.addEventListener === 'function');
    const ctrl = (typeof AbortController === 'function') ? new AbortController() : null;
    if (ctrl && !hasOwnSignal) o.signal = ctrl.signal;
    const timeoutMs = Number(o.timeoutMs) > 0 ? Number(o.timeoutMs) : API_FETCH_TIMEOUT_MS;
    delete o.timeoutMs;
    let timer = null;
    let timedOut = false;
    if (ctrl) {
      timer = setTimeout(() => { timedOut = true; try { ctrl.abort(); } catch (e) { } }, timeoutMs);
    }
    return fetch(H.root + pathAndQuery, o).then(
      r => { if (timer) clearTimeout(timer); return r; },
      e => {
        if (timer) clearTimeout(timer);
        if (timedOut) {
          const err = new Error('服务端请求超时（' + Math.round(timeoutMs / 1000) + ' 秒）：' + pathAndQuery
            + ' —— 本机服务端没有回应（生成器可能正卡在某个工具上，或端口被别的程序占住）。'
            + '可稍后重试，或改用「拾光小册.exe」桌面壳打开。');
          err.timeoutMs = timeoutMs;
          err.timedOut = true;
          throw err;
        }
        throw e;
      });
  }
  H.apiFetch = apiFetch;
  /* 把服务端给的降级标记搬到通道层（同时 console.error 留痕；状态条会显示）。
     为什么在通道层记、而不是让每个调用方自己判：调用方有 6 处渲染点，漏一处就变成静默。 */
  function noteDegraded(j) {
    if (!j || typeof j !== 'object') return j;
    if (j.degraded) {
      H.degraded = { code: String(j.degraded), detail: String(j.degradedDetail || ''), at: Date.now() };
      try { console.error('[host] 服务端数据降级：' + H.degraded.code + '　' + H.degraded.detail); } catch (e) { }
    } else if (Array.isArray(j.data)) {
      /* 只有"完整状态包"才清降级标记：POST /api/pending 返回的 {ok,results,state} 里没有 degraded，
         拿它清标记会把上一次真降级悄悄洗白。 */
      H.degraded = null;
    }
    return j;
  }
  H.init = async function () {
    if (window.ctbHost && window.chrome && window.chrome.webview) {
      H.mode = 'shell';
      H.root = rootFromLocation();
      window.chrome.webview.addEventListener('message', ev => {
        let m; try { m = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data; } catch (e) { return; }
        if (m && m.ctb === 'resp' && pending[m.id]) { pending[m.id](m); delete pending[m.id]; }
        if (m && m.ctb === 'resp-part') {                       // 大响应分片（PostWebMessageAsJson 有 1MB 硬限）
          const p = parts[m.id] || (parts[m.id] = { n: m.n, got: 0, buf: [] });
          if (!p.buf[m.i]) p.got++;
          p.buf[m.i] = m.part;
          if (p.got === p.n) {
            delete parts[m.id];
            let full = null;
            try { full = JSON.parse(p.buf.join('')); } catch (e) { full = { ok: false, error: '分片重组失败：' + e.message }; }
            if (pending[m.id]) { pending[m.id]({ ok: true, data: full }); delete pending[m.id]; }
          }
          return;
        }
        if (m && m.ctb === 'evt' && H.onEvent) H.onEvent(m);
      });
      /* 壳就绪握手（顺带核对壳版本语义） */
      try {
        const r = await bridge('hello', {}, 5000);
        if (r && r.version) H.shellVersion = r.version;
        /* 壳报回来的库目录 = 用户数据真正所在。有它就用它，没有才退回页面推出来的前缀。 */
        if (r && r.dataRoot) { H.dataRoot = r.dataRoot; H.dataRootUrl = fileUrlOfDir(r.dataRoot); }
        if (r && r.appRoot) H.appRoot = r.appRoot;
        /* 端口真源（2026-10-29 R2 SC-09）：壳读程序根 `端口.json` 得到的端口是权威值，
           页面不再自带默认值。壳模式下它只用于状态条显示与"服务端直连"探测，
           但值必须与壳一致 —— 否则"页面认新端口、壳拦旧端口"的老毛病会复现。 */
        if (r && r.port) { H.port = String(r.port); H.serverOrigin = 'http://127.0.0.1:' + H.port; H.portSource = '端口.json（壳 hello）'; }
      } catch (e) { }
      return;
    }
    if (await probeServer()) {
      H.mode = 'server'; H.root = H.serverOrigin + '/'; return;
    }
    H.mode = 'offline';
  };

  /* ---------- 桌面壳桥 ---------- */
  const pending = {};
  const parts = {};
  let seq = 0;
  function bridge(op, payload, timeoutMs) {
    return new Promise((resolve, reject) => {
      const id = 'v2-' + (++seq) + '-' + Date.now().toString(36);
      const t = setTimeout(() => { if (pending[id]) { delete pending[id]; reject(new Error('桌面壳响应超时（op=' + op + '）')); } }, timeoutMs || 120000);
      pending[id] = function (m) {
        clearTimeout(t);
        /* ① 通道层失败：带上壳给的原因，别再只回一句"壳通道失败 op=X"
              （R2 SC-03：壳早就算出根因放在 error/err 里，桥在最后一步把它丢了 ⇒
               所有壳侧失败到界面都没有 file:line 或数据坐标，只能猜）。 */
        if (!m.ok) return reject(new Error((m && (m.error || m.err)) || ('壳通道失败 op=' + op)));
        const data = m.data;
        /* ② 业务层失败：壳把工具失败包在 data.ok=false 里（readFile/regen/openFile/revealFile/recipe…）
              —— 以前只有这句注释、代码没做（R2 SC-11 观察 1），于是唯一按注释信任它的消费点
              （ingest.js 的 loadInbox）把失败当成了成功。现在照注释执行：也 reject，并带上壳的原文。 */
        if (data && data.ok === false) {
          const why = data.error || data.err || data.regenError || ('壳返回失败 op=' + op);
          return reject(new Error(String(why)));
        }
        resolve(data);
      };
      window.ctbHost.postMessage(JSON.stringify({ id, op, payload: payload || {} }));
    });
  }

  /* ---------- 资产 URL（img/md 字段可能已百分号编码；pending.evidence 是原始相对路径） ---------- */
  /* ★ 2026-10-29（R2 I-02/I-03 代码半边）：**拒绝 http(s) 资产**。
     改前这一分支把数据里的远程 URL 原样当 `<img src>`（本文件 15 处渲染点都走 H.asset）⇒
     只要库里出现一条 `img: "https://…"`，打开题库页就会向外部服务器发请求（离线工具的
     网络出口被数据打开）。当前导入流程只写本地相对路径，所以这一分支**本来就没有数据产出者**
     —— 保住它等于留一条无人看守的出网口。
     现在：返回 ''（fail-safe：`<img src="">` 不会发请求），**并且**由门禁层 fail-loud
     （`_配图门禁.mjs 门禁` 里对配图路径出现 `http(s):` 直接报红，见该文件 `远程图` 判据）
     —— 只在渲染层静默返回空串会变成新的静默失败。 */
  H.asset = function (rel) {
    if (!rel) return '';
    if (/^https?:/i.test(rel)) return '';
    let r = String(rel).replace(/^\.?\//, '');
    /* 含 %-两位十六进制 视为已编码，原样拼接；否则整段 encodeURI（保留 / 与非 ASCII 转义） */
    const encoded = /%[0-9a-fA-F]{2}/.test(r);
    const tail = encoded ? r : encodeURI(r).replace(/#/g, '%23');
    /* 壳通道：资产在库目录；服务端模式：H.root 就是服务端根；离线：退回页面同级。 */
    const base = (H.mode === 'shell' && H.dataRootUrl) ? H.dataRootUrl : H.root;
    return base + tail;
  };
  /* 相对路径（未编码形态，供壳 openFile/md 用）。**唯一实现**在 util.decPath**（v2 两处曾各写一份） */
  H.relPath = function (rel) { return CTB.util.decPath(rel); };

  /* ---------- 业务动作（统一 Promise；失败抛 Error） ---------- */
  H.getState = async function () {
    if (H.mode === 'shell') return bridge('state', {}, 180000);
    if (H.mode === 'server') {
      const r = await apiFetch('api/state');
      if (!r.ok) throw new Error('服务端 /api/state → ' + r.status);
      return noteDegraded(await r.json());
    }
    throw new Error('未连接数据通道');
  };
  /* 待办办结落库：resolves=[{id,action:'答'|'作废',answer}] → 返回 {ok,results,state}
     ⚠ 2026-10-11（F-33 配套）：服务端此前只回 `j.state`，逐条结果 `results`（ok/skipped/missing）
     在半路被丢掉 ⇒ 页面无法逐条核对，只能"整体成功/失败"。现在与桌面壳同形返回。 */
  H.pendingResolve = async function (resolves) {
    if (H.mode === 'shell') return bridge('pendingResolve', { resolves }, 180000);
    if (H.mode === 'server') {
      const r = await apiFetch('api/pending', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ resolves }) });
      const j = await r.json(); if (!j.ok) throw new Error(j.toolOut || j.error || '落库失败');
      return { ok: true, results: j.results || [], state: noteDegraded(j.state) || await H.getState() };
    }
    throw new Error('离线模式只能查看，不能落库（请用桌面壳 拾光小册.exe 打开）');
  };
  /* 待办加条：fields 全为扁平字符串 */
  H.pendingAdd = async function (fields) {
    if (H.mode === 'shell') return bridge('pendingAdd', fields, 120000);
    throw new Error('加待办需桌面壳通道');
  };
  /* ★ 2026-11-29（新增，用户报障「连选择或者填入意见的地方都没有」）：
     **红字异议裁决**通道。
     起因：派生条目（XC-）在台账里没有行 ⇒ 前端一直不渲染「确认办结/作废」按钮
     （点了必报"台账里没有这个编号"），只留一行"裁决命令在详情里"⇒
     **用户在界面上没有任何裁决入口**，只能去命令行手敲 `node _标记复习.mjs 异议裁决 …`。
     现在：界面直接给两个方向的按钮 + 依据输入框，走壳通道执行同一个工具动作。
     契约：payload = {student, ids, as:'官方答案'|'红字参考', note}
     —— `as` 只有这两个方向（「老师定案」已在 2026-11-07 废除，见 _标记复习.mjs 的响亮拒绝）。 */
  H.conflictResolve = async function (payload) {
    // 裁决和全量重建依次执行，各自最长 180 秒和 300 秒，另留回包时间。
    if (H.mode === 'shell') return bridge('conflictResolve', payload, 510000);
    throw new Error('红字异议裁决需要桌面壳通道（拾光小册.exe）');
  };
  /* ★ 2026-10-23 新增：新建学生（空库第一步）。
     起因（用户实测 BUG#1）：空库里没有任何地方能建"孩子"，新用户进门就堵死。
     校验与落盘都在工具 _建学生.mjs 里，壳只做通道；返回带重建后的 state。 */
  H.createStudent = async function (fields) {
    if (H.mode === 'shell') return bridge('createStudent', fields, 300000);
    throw new Error('新建学生需要桌面壳通道（拾光小册.exe）');
  };
  /* 复习/组卷写入：action ∈ 组卷|批改|撤批|归档|撤归档|状态（白名单在壳侧），flags 全为扁平字符串 */
  H.mark = async function (action, flags) {
    const payload = Object.assign({ action }, flags || {});
    if (H.mode === 'shell') return bridge('mark', payload, 180000);
    throw new Error('「' + action + '」需要桌面壳通道（拾光小册.exe）；浏览器网页版当前只支持查看与待办办结');
  };
  /* 配方层通道（2026-10-27）：action ∈ 清单|收件箱|组装|校验|自检|指纹（白名单在壳侧）。
     壳只做透明转发 —— 配方怎么拼、输出怎么校验，全在 src\recipes\ 与 _配方.mjs 里。
     返回 {ok,code,out,err}：out 是工具 stdout 原文（组装时就是整份任务单，校验时是逐条报告）。
     为什么不做成"壳返回结构化 JSON"：那会逼壳去理解配方格式，加一条反例就得重编壳。
     ★ 2026-11-03（批次 2 · 经验包）：选卡也走这条通道，payload 里那两个键只是**原样透传**
     （选卡串与冲突策略）；它们的形状门禁与语义分别在壳与 `_配方.mjs`，本层不加任何语义。 */
  H.recipe = async function (action, flags) {
    const payload = Object.assign({ action }, flags || {});
    if (H.mode === 'shell') return bridge('recipe', payload, 120000);
    throw new Error('「录题」需要桌面壳通道（拾光小册.exe）。程序不联网，配方任务单请在本机程序里生成。');
  };
  /* 录题任务通道（2026-11-03 批次 1 收尾「页面接线」）：三层校验与人工确认。
     与 H.recipe 同口径：壳透明转发，校验语义全在 _录题任务.mjs（退出码 0 通过 / 1 格式 /
     2 任务不存在或用法 / 3 与任务不匹配 —— 见 docs\录题任务契约.md）。 */
  H.taskCheck = async function (taskId, text) {
    if (H.mode === 'shell') return bridge('taskCheck', { taskId: taskId, text: text }, 120000);
    throw new Error('「绑定校验」需要桌面壳通道（拾光小册.exe）。');
  };
  /* 第三层"人工确认"只能由人写（确认会落 confirmedAt）——这是显式按钮，不是校验的副产品。 */
  H.taskConfirm = async function (taskId, note) {
    if (H.mode === 'shell') return bridge('taskConfirm', { taskId: taskId, note: note || '' }, 120000);
    throw new Error('「任务确认」需要桌面壳通道（拾光小册.exe）。');
  };
  /* ★ 2026-11-04：录题**入库**通道（把校验通过的 JSON 落成真错题卡）。
     为什么需要它：录题页走完「校验 + 人工确认」以前就**结束**了，页面写着「本页不落库」——
     因为仓内当时**没有任何东西能把 JSON 变成卡**。实测 2026-11-04 19:36 那次录题：
     任务记录 cards 是空数组、库里零张新卡，用户点完「确认」什么也没发生。
     语义全在 `src\tools\_录题入库.mjs`（退出码 0 成功 / 1 前置不通过或门禁未过 /
     2 用法错 / 3 与任务不匹配 —— 见 docs\录题任务契约.md）。
     ⚠ 写用户库（卡目录 + 学科索引 + 任务记录）⇒ **只有桌面壳能做**（同 taskConfirm）。 */
  H.ingestLand = async function (taskId, text, student, subject) {
    if (H.mode === 'shell') return bridge('ingestLand', { taskId: taskId, text: text, student: student, subject: subject || '' }, 300000);
    throw new Error('「建卡入库」需要桌面壳通道（拾光小册.exe）。');
  };
  /* ★ 2026-11-16（批次 B）：批次工作单落盘（`_录题任务.mjs 工作单`，op 见 CTBShellV2.WorksheetWrite）。
     写用户库（<库根>\_录题\工作单-<W号>.md，新建文件）⇒ 只有桌面壳能做（同 ingestLand）。
     tasks = 逗号分隔的 taskId 列表；student/subject 随单落工作单封面。 */
  H.worksheetWrite = async function (tasks, student, subject) {
    if (H.mode === 'shell') return bridge('worksheetWrite', { tasks: tasks, student: student || '', subject: subject || '', json: '1' }, 120000);
    throw new Error('「生成 AGENT 任务包」需要桌面壳通道（拾光小册.exe）。');
  };
  /* ★ 2026-11-03（批次 4「审核与正式入库」）：人工修订通道（候选 / 修订链 / 正式写入）。
     与壳侧三把 op 一一对应，分工同 `_待确认.mjs`：
       · reviewList      只读（读候选与修订链）
       · reviewCandidate 写用户库（登记候选）⇒ 壳侧进写闸
       · reviewAdopt     **正式写入入口**（把候选采纳进 `_修订\`）⇒ 壳侧进写闸
     ⚠ 服务端/离线模式一律**不写**：这两把是"改用户库"的动作，只有桌面壳能做（同 taskConfirm）。
     ⚠ 回传形状：壳给 `{ok, code, out, err}`，其中 `out` 是工具 stdout（`--json` 时是 JSON 文本）。
       这里统一解析：`code !== 0` 或解析失败 ⇒ 抛错并把**工具原文**带出去（界面照原样上屏，不许吞）。 */
  function reviewJson(res, what) {
    const so = (res && typeof res.out === 'string') ? res.out : '';
    /* ⚠ 解析口径：`_待确认.mjs 候选/修订/采用 --json` 的**人读行仍打在 stdout 上**，JSON 是**最后一行**
       （与 `_原图.mjs`/`_经验草稿.mjs` 那种"`--json` 时人读走 stderr"的写法不同 —— 已登记为待统一的偏差）。
       所以这里**按最后一行解析**，并优先取最后一个以 `{` 开头的行；不许假设 stdout 是纯 JSON
       （那会在真机上表现为"读了候选却报解析失败"，而 JSON 就明明白白在上面几行）。 */
    let j = null;
    const lines = so.split(/\r?\n/).filter((l) => l.trim());
    for (let i = lines.length - 1; i >= 0 && !j; i--) {
      const t = lines[i].trim();
      if (t.startsWith('{')) { try { j = JSON.parse(t); } catch { /* 继续往前找 */ } }
    }
    if (!res || res.code !== 0 || !j) {
      const raw = [so, (res && res.err) || ''].filter(Boolean).join('\n').trim();
      const e = new Error('「' + what + '」失败（exit=' + ((res && res.code) != null ? res.code : '?') + '）：\n' + (raw || '（工具没有输出）'));
      e.code = res ? res.code : -1;
      e.raw = raw;
      throw e;
    }
    return j;
  }
  H.reviewList = async function (pendingId) {
    if (H.mode !== 'shell') throw new Error('「候选修订」需要桌面壳通道（拾光小册.exe）。');
    return reviewJson(await bridge('reviewList', { pendingId: pendingId }, 120000), '读候选修订');
  };
  H.reviewCandidate = async function (pendingId, kind, target, text) {
    if (H.mode !== 'shell') throw new Error('「登记候选修订」需要桌面壳通道（拾光小册.exe）。');
    return reviewJson(await bridge('reviewCandidate', { pendingId: pendingId, kind: kind, target: target, text: text }, 180000), '登记候选修订');
  };
  H.reviewAdopt = async function (pendingId, candId, dry) {
    if (H.mode !== 'shell') throw new Error('「正式写入」需要桌面壳通道（拾光小册.exe）。');
    return reviewJson(await bridge('reviewAdopt', { pendingId: pendingId, candId: candId, dry: dry ? '1' : '' }, 300000), '正式写入');
  };
  /* 全量重建（生成器重跑），返回新 state；生成器实测十几秒（656 卡库 6.72s），超时给 2 分钟。
     历史上曾按"约 5 分钟"给 630s：文案与实测差 45 倍，卡住的是失败反馈（真超时=壳侧已死）。 */
  H.regen = async function () {
    if (H.mode === 'shell') return bridge('regen', {}, 120000);
    if (H.mode === 'server') {
      /* ★ 2026-10-30 S06：服务端现在只收 `application/json`（与 /api/pending 同口径），
         并且同一来源 1 秒内重复触发会 429。所以这里必须带 JSON 体 —— 改前是不带 body 的裸 POST，
         改后会 415。429 的文案要能直接给用户看（"等它结束再点"），不要吞成"重建失败"。 */
      const r = await apiFetch('api/state', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
      if (r.status === 429) {
        let why = '重建过于频繁';
        try { const j = await r.json(); why = j.error || why; } catch (e) { }
        throw new Error(why);
      }
      if (!r.ok) throw new Error('重建失败');
      return noteDegraded(await r.json());
    }
    throw new Error('离线模式不能重建');
  };
  /* 读题库内文本文件（错题记录.md 抽屉用） */
  H.readFile = async function (relPath) {
    if (H.mode === 'shell') return bridge('readFile', { path: relPath }, 60000);
    if (H.mode === 'server') {
      /* 静态路径不走 apiFetch 的语义（它是给 /api/* 用的），但**同样**没有鉴权头需求：
         服务端只在浏览器访问 /api/* 时才强制 token。这里用 apiFetch 只是为了让"服务端模式的
         fetch 出口只有一处"这条规则成立，将来加公共头不会漏掉这一路。 */
      const r = await apiFetch(encodeURI(relPath));
      if (!r.ok) throw new Error('读取失败');
      return { ok: true, text: await r.text() };
    }
    throw new Error('离线模式不能读文件');
  };
  /* 交系统/内置阅读器打开（图片/PDF/md）。索引里的 img/origPage 是**百分号编码**形态，
     壳侧 Path.Combine 不做反转义（旧路径靠 new Uri() 顺带解了才没出事），所以这里统一还原成解码相对路径。 */
  H.openFile = function (relPath) {
    const p = H.relPath(relPath);
    if (H.mode === 'shell') return bridge('openFile', { path: p }, 30000);
    window.open(H.asset(relPath), '_blank');
  };
  /* 在文件夹中显示（资源管理器选中该文件）；非壳环境退化为直接打开该文件 */
  H.reveal = function (relPath) {
    if (!relPath) return Promise.resolve({ ok: false, error: '无路径' });
    const p = H.relPath(relPath);
    if (H.mode === 'shell') return bridge('revealFile', { path: p }, 30000)
      .catch(e => { if (CTB.shell && CTB.shell.toast) CTB.shell.toast('资源管理器打不开：' + e.message, 'bad'); });
    window.open(H.asset(relPath), '_blank'); return Promise.resolve({ ok: true });
  };
  H.quit = function () { if (H.mode === 'shell') return bridge('quit', {}, 5000); window.close(); };
  /* 打印（2026-10-11 新增，同日按用户实测反馈定默认值）：
     WebView2 里 `window.print()` 是**空操作**，必须让宿主调 `CoreWebView2.ShowPrintUI`。
     kind 取值：
       · 'browser'（**默认**）→ Edge 打印预览，**渲染在应用窗口内部**（含纸张预览/份数/边距/另存为 PDF）。
         用户实测反馈「原来那个打印界面很好」——就是它；因为是页内浮层，**不会被应用窗口挡在后面**。
       · 'system' → Windows 系统打印对话框（独立窗口）。实测**会弹在应用窗口后面**，用户看不见就以为
         "点了没反应"（壳日志里 5 次连点即由此而来）⇒ 不再作默认。
     返回的 Promise 在**对话框弹出后**即 resolve（宿主 `ShowPrintUI` 是同步 void，不等用户关框），
     所以调用方**不能**靠它清空打印区；超时给 10 分钟以防对话框停留很久。 */
  H.print = function (kind) { return bridge('print', { kind: kind || 'browser' }, 600000); };
  /* 直接打印（2026-10-11 新增，用户要求「像 Word/WPS 点一下就出纸」）：
     走宿主 `PrintAsync` —— **不弹任何对话框**，直接打到指定打印机（不传=系统默认）。
     返回 `{ok, status}`，status 是打印状态枚举（如 Succeeded / PrinterUnavailable），
     页面据此给出"已送往打印机"或"打印机不可用"的**明确**反馈，而不是像以前那样静默。
     超时给 3 分钟（真实打印大卷会久）。 */
  H.printDirect = function (printer) { return bridge('printDirect', { printer: printer || '' }, 200000); };
  /* 把已生成的 PDF 交给系统打印（2026-10-11 新增，用户要的「像 Word/WPS 点一下就出纸」）：
     走 shell 的 print 动词（本机 .pdf 关联 KWPS.PDF.9，其注册表里有 print 动词）。
     实测用它打印那份 963KB 重做卷 → 打印机自身计数器 7965→7968（真印了 3 页）。
     与 printDirect（WebView2 PrintAsync）的区别：后者在本机恒定 OtherError、只生成 0 字节空作业。 */
  H.printPdf = function (relPath) { return bridge('printPdf', { path: relPath }, 60000); };
  /* 存为 PDF（2026-11-21 起第二参 title 可选）：**不依赖打印机** —— 用户目标是"打出来给孩子做"，
     但打印对话框能否成功还取决于打印机/驱动。PrintToPdfAsync 直接出 PDF，可再打印/存档/发打印店。
     relPath 必须落在题库根内（壳侧用 TryResolveInsideRoot 校验，越界拒绝）。
     title = 打印页眉的卷名（2026-11-21：壳启用打印页眉页脚，页脚是引擎逐页计的页码，
     页眉不传就都印「拾光小册」，试卷/答案册/报告无法区分）。 */
  H.pdf = function (relPath, title) { return bridge('pdf', { path: relPath, title: title || '' }, 120000); };
})();
