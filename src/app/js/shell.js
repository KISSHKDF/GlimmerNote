/* 错题本 2.0 · 应用外壳：侧栏 + 顶栏 + 路由 + 抽屉 + 命令面板 + 灯箱 + Toast + 状态条 */
(function () {
  const S = CTB.shell = {};
  const U = CTB.util, H = CTB.host, M = CTB.model;
  CTB.views = CTB.views || {};

  const ROUTES = [
    { id: 'dash', ic: '🏠', name: '今日总览', group: '学习' },
    { id: 'review', ic: '🔁', name: '开始复习', badge: () => dueCount() },
    { id: 'bank', ic: '📚', name: '题库浏览' },
    /* ⚠ 2026-10-12：badge 走 `M.basketCount()`（配卷屏同口径），此前用 `basket().length`
       数 localStorage 键数，与配卷屏的「能配成卷的题数」分叉（同屏 5 vs 0）。 */
    { id: 'paper', ic: '🧾', name: '组卷打印', badge: () => M.basketCount(), gray: true },
    /* ★ 2026-10-27 新增「录题」：程序不带大脑，但把「怎么把照片变成错题卡」随包交付。
       放在题库之后、组卷之前 —— 用户的实际顺序是「录进来 → 挑题组卷」。
       badge 走内存里的收件箱数（进过本页才知道）；没进过就不显示角标，不额外起进程。 */
    { id: 'ingest', ic: '📥', name: '录题', badge: () => ingestPending() },
    /* ★ 2026-11-03（批次 2 · 经验包）：只读入口 —— 看装了哪些「方法卡」包、怎么装、怎么停。
       放「录题」之后：录题页要选卡，用户在这里先看清本机有什么包、哪个是坏的。
       本页不装不停用不遍历目录（装=手工复制文件夹，停=包目录里放 `.停用` 文件），理由见 views/packs.js 头部。 */
    { id: 'pending', ic: '📋', name: '待办工作台', badge: () => M.pendingInScope().length, group: '管理' },
    { id: 'stats', ic: '📊', name: '统计分析' },
    { id: 'packs', ic: '📦', name: '经验包' },
  ];
  /* 本地线图标，收窄侧栏后仍保留可访问名称和完整点击区域。 */
  const navPaths = {
    dash: 'M3 10 12 3l9 7v10H3z M9 20v-7h6v7',
    review: 'M20 10a8 8 0 1 0-2 8 M20 4v6h-6 M9 12l2 2 4-5',
    bank: 'M4 4h4v16H4z M11 4v16 M14 5l4-1 3 15-4 1z',
    paper: 'M6 9V3h12v6 M6 17H3V9h18v8h-3 M6 14h12v7H6z M17 11.5h1',
    ingest: 'M4 7h4l2-3h4l2 3h4a1 1 0 0 1 1 1v11H3V8a1 1 0 0 1 1-1 M16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
    pending: 'M8 5H4v16h16V5h-4 M8 3h8v4H8z M8 13l3 3 5-6',
    stats: 'M4 4v16h17 M8 16v-4 M13 16V6 M18 16V9',
    packs: 'M3 7l9-4 9 4v10l-9 4-9-4z M3 7l9 4 9-4 M12 11v10 M8 5l9 4',
    search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6',
  };
  const icon = id => '<svg aria-hidden="true" class="ui-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' + navPaths[id] + '"/></svg>';
  let route = 'dash', routeParam = null, renderGeneration = 0;
  let paletteReturnFocus = null, paletteInertTargets = [];
  S.currentRoute = () => route;
  S.routeParam = () => routeParam;
  S.route = function (id, param) {
    if (id.startsWith('#')) id = id.slice(1);
    if (!CTB.views[id]) id = 'dash';
    const changed = route !== id;
    if (changed) S.closeDrawer();
    route = id; routeParam = param || null;
    if (location.hash.slice(1) !== id) { history.replaceState(null, '', '#' + id); }
    S.render();
    if (changed) {
      const view = U.$id('view');
      if (view) { view.scrollTop = 0; if (view.focus) view.focus({ preventScroll: true }); }
    }
  };

  function dueCount() {
    return M.reviewPool().due.length;
  }
  /* 收件箱角标（2026-10-27）：只读内存里录题页缓存下来的数字。
     刻意**不在这里起进程去读收件箱** —— 侧栏每次重绘都跑一次 node 会把界面拖垮。
     进过「录题」页之后才知道有多少张；没进过就不显示角标。 */
  function ingestPending() {
    const v = CTB.views.ingest;
    const n = v && v.pendingCount ? v.pendingCount() : 0;
    return n > 0 ? n : 0;
  }

  /* ================= 顶栏 ================= */
  function topbar() {
    const r = ROUTES.find(x => x.id === route);
    const seg = ['全部'].concat(M.students());
    const cur = M.student();
    const dark = S.theme() === 'dark', nextTheme = dark ? '浅色' : '深色';
    return '<div class="tb-title">' + (r ? r.name : '拾光小册') + '</div>' +
      '<div class="tb-sub" id="tbSub"></div>' +
      '<div class="tb-sp"></div>' +
      '<div class="seg" id="stuSeg" role="group" aria-label="学生范围">' + seg.map(s => '<button data-s="' + U.esc(s) + '" aria-pressed="' + (s === cur) + '"' + (s === cur ? ' class="on"' : '') + '>' + U.esc(s) + '</button>').join('') +
      /* ★ 2026-10-23（BUG#1）：学生分段右侧常驻一个「＋」——空库时它是唯一入口，
         有学生时它是"再加一个孩子"的入口（家长两个孩子很常见）。 */
      '<button class="iconbtn" id="btnNewStu" title="新建学生" aria-label="新建学生">＋</button></div>' +
      '<button class="search" id="btnPalette" aria-label="搜索题目或命令" aria-keyshortcuts="Control+k Meta+k">' + icon('search') + '<span class="search-label">搜索题目或命令</span><kbd>Ctrl K</kbd></button>' +
      '<button class="iconbtn" id="btnTheme" title="切换到' + nextTheme + '主题" aria-label="切换到' + nextTheme + '主题" aria-pressed="' + dark + '">◐</button>' +
      '<button class="iconbtn" id="btnRefresh" title="重刷数据（从磁盘重读，不动文件）" aria-label="重读数据">⟳</button>' +
      '<button class="iconbtn" id="btnHelp" title="帮助与快捷键（?）" aria-label="帮助与快捷键">?</button>';
  }
  function bindTopbar() {
    document.querySelectorAll('#stuSeg button[data-s]').forEach(b => b.onclick = () => { M.student(b.dataset.s); S.render(); });
    const ns = U.$id('btnNewStu'); if (ns) ns.onclick = () => S.newStudent();
    U.$id('btnPalette').onclick = () => S.palette();
    U.$id('btnTheme').onclick = () => S.toggleTheme();
    U.$id('btnRefresh').onclick = () => S.reload(false);
    U.$id('btnHelp').onclick = () => S.help();
  }

  /* ================= 侧栏 ================= */
  function sidebar() {
    const mini = document.documentElement.dataset.side === 'mini';
    U.$id('sidebar').innerHTML =
      '<div class="brand"><div class="brand-logo">拾</div><div class="brand-txt"><b>拾光小册</b><i>' + (CTB.version || '') + '</i></div></div>' +
      ROUTES.map(r => {
        const n = r.badge ? r.badge() : 0;
        return (r.group ? '<div class="nav-group">' + r.group + '</div>' : '') +
          '<button class="nav-item' + (r.id === route ? ' on' : '') + '" data-r="' + r.id + '" title="' + r.name + '" aria-label="' + r.name + '"' + (r.id === route ? ' aria-current="page"' : '') + '>' +
          '<span class="ic">' + icon(r.id) + '</span><span class="side-label">' + r.name + '</span>' +
          (n ? '<span class="nav-badge' + (r.gray ? ' gray' : '') + '">' + n + '</span>' : '') + '</button>';
      }).join('') +
      '<button class="nav-item" id="btnSide" title="' + (mini ? '展开主导航' : '收起主导航') + '" aria-label="' + (mini ? '展开主导航' : '收起主导航') + '" aria-expanded="' + (!mini) + '"><span class="ic" aria-hidden="true">⇄</span><span class="side-label">' + (mini ? '展开导航' : '收起导航') + '</span></button>' +
      '<div class="side-foot" id="sideFoot"></div>';
    document.querySelectorAll('.nav-item[data-r]').forEach(b => b.onclick = () => S.route(b.dataset.r));
    U.$id('btnSide').onclick = () => {
      const expand = document.documentElement.dataset.side === 'mini';
      document.documentElement.dataset.side = expand ? '' : 'mini';
      U.lsSet('ctb2.side', expand ? 'full' : 'mini');
      const toggle = U.$id('btnSide');
      toggle.setAttribute('aria-expanded', String(expand));
      toggle.setAttribute('aria-label', expand ? '收起主导航' : '展开主导航');
      toggle.title = expand ? '收起主导航' : '展开主导航';
      const label = toggle.querySelector('.side-label'); if (label) label.textContent = expand ? '收起导航' : '展开导航';
    };
  }

  /* ================= 状态条 ================= */
  function statusbar(extra) {
    /* 端口不在前端写默认值（2026-10-29 R2 SC-09）：真源是 src\app\端口.json，
       由壳注入后经 H.port 带进来。拿不到就显示 "—"，不去猜一个可能错的默认端口。 */
    const modeTxt = { shell: ['ok', '数据保存在本机'], server: ['ok', '本机浏览模式'], offline: ['off', '尚未读取数据'], boot: ['off', '连接中'] }[H.mode] || ['', H.mode];
    const gen = M.state && M.state.generatedAt ? new Date(M.state.generatedAt).toLocaleString('zh-CN', { hour12: false }) : '—';
    const bad = M.healthBad();
    const basketN = M.basketCount();
    /* ★ 2026-10-30 B01：服务端数据降级必须**在界面上看得见**。
       起因：`GET /api/state` 读不出磁盘 `_状态.json`（写坏/被删/权限）时，服务端改前静默返回
       旧内存快照 + 200，界面上一切正常 —— 用户看到的"今日总览"可能早于磁盘上的最新改动。
       现在服务端会带 `degraded`，host.js 在通道层记进 `H.degraded`，这里把它渲染成一条红字。
       为什么不塞进 M.health（dataHealth）：那不是"某道门禁读不到"，而是"整份状态包是旧的"，
       混进去会让人以为是某个门禁坏了；分开显示才能一眼归因。 */
    const hd = H.degraded;
    /* ★ 2026-12-01（口径统一）：状态条原写 `M.cards.length`（**含已归档** 662），
       而首页 KPI 写 `cards.length - arch`（655）⇒ 同屏两个「在册」数，用户不知哪个是真的。
       现在统一走 `M.inBookCount()`（不含已归档），与首页一致；已归档的另计一行（不藏数据）。 */
    const inBookN = M.inBookCount();
    const archN = M.cardsOf().length - inBookN;
    U.$id('statusbar').innerHTML =
      '<span><i class="dot ' + modeTxt[0] + '"></i>' + modeTxt[1] + '</span>' +
      '<span>在册 <b class="num">' + inBookN + '</b> 题' +
        (archN ? '<span class="muted">（已归档 ' + archN + '）</span>' : '') + '</span>' +
      (basketN ? '<span class="sb-selection">已选入试卷 <b class="num">' + basketN + '</b> 题</span>' : '') +
      '<span class="sb-detail">未办结待办 <b class="num">' + M.pendingInScope().length + '</b></span>' +
      (bad.length ? '<span class="sb-bad" title="' + U.esc(M.healthText()) + '">⚠ 门禁降级 ' + bad.length + ' 项</span>' : '') +
      (hd ? '<span class="sb-bad" title="' + U.esc(hd.detail || '') + '">⚠ 数据可能不是最新（' + U.esc(hd.code) + '）</span>' : '') +
      '<span class="sb-detail">数据生成 <b>' + U.esc(gen) + '</b></span>' +
      (extra ? '<span>' + U.esc(extra) + '</span>' : '') +
      '<span class="sb-detail" style="margin-left:auto">按 <kbd>?</kbd> 看快捷键</span>';
  }

  /* ================= 数据源健康红条（F-39，高） =================
     `_状态.json.dataHealth` 在 v2 此前零引用（实测 grep 0 命中）：admit/blindFresh/figState 解包失败时
     v2 静默按空表运行 —— 两道硬门禁在界面上失效而用户完全看不到（2026-10-10「界面选得动、工具一提交
     就拒」的复发形态）。v1 首页有 #dataHealthBanner 红条，这里补上同口径的一段（文案取 v1 原话）。
     容器由本函数自建（不放 index.html：本次改动范围限定 v2\js 与 v2\css）。 */
  function healthBanner() {
    let el = U.$id('dataHealthBanner');
    if (!el) {
      el = U.h('div', { id: 'dataHealthBanner', class: 'health-banner', 'data-health-bad': '1' });
      const view = U.$id('view');
      const host = (view && view.parentNode) || document.body;
      if (view) host.insertBefore(el, view); else host.appendChild(el);
    }
    return el;
  }
  function renderHealth() {
    const el = healthBanner();
    const bad = M.healthBad();
    if (!bad.length) { el.hidden = true; el.innerHTML = ''; document.documentElement.removeAttribute('data-health-bad'); return; }
    el.hidden = false;
    document.documentElement.setAttribute('data-health-bad', '1');
    /* 2026-10-27 修：修法文案原先写「重跑 node _生成首页.ps1」—— 那是已退役的 PowerShell 生成器，
       现在的唯一生产者是 Node 的 生成状态.mjs（见该文件头注释）。照旧文案去修只会白跑一趟。
       影响描述也改成"分两档说清"：门禁类缺口才影响准入；原卷溯源缺了只影响溯源，不影响能不能入卷。 */
    const gateKeys = bad.filter(b => M.MISS_PARTITIONS.includes(b.key)).length;
    el.innerHTML = '⚠ <b>数据源读取降级</b>，以下项目读不到（<b>不是通过了，是读不到</b>）：' +
      U.esc(M.healthText()) +
      '<div class="hb-sub">' +
      (gateKeys ? '影响：组卷/复习流的准入判定会退回兜底口径（比工具松），入账时可能被工具拒。' : '') +
      (gateKeys ? '' : '影响：数据仍可用，但相关判据在界面上不生效，别把它当成"全部正常"。') +
      '修法：在程序里点右上角「重读数据」，或重跑 <code>node 生成状态.mjs</code>；' +
      '详见 <code>_状态.json</code> 的 <code>dataHealth</code>。</div>';
  }

  /* ================= 主题 ================= */
  S.theme = () => document.documentElement.dataset.theme || 'light';
  S.applyTheme = function (t) {
    document.documentElement.dataset.theme = t;
    U.lsSet('ctb2.theme', t);
    const b = U.$id('btnTheme');
    if (b) {
      const next = t === 'dark' ? '浅色' : '深色';
      b.setAttribute('aria-pressed', String(t === 'dark'));
      b.setAttribute('aria-label', '切换到' + next + '主题');
      b.title = '切换到' + next + '主题';
    }
  };
  S.toggleTheme = function () { S.applyTheme(S.theme() === 'dark' ? 'light' : 'dark'); S.render(); };

  /* ================= 孩子模式（2026-11-12 批次 3 / UX-11）=================
     为什么要有：做题屏原先混着**家长向**信息 —— 错因码 K/L/S、入册天数、批次号、难度标签、
     工具名，以及「下次≈N 天后」这种排程承诺（审计 UX-11）。孩子看这些既看不懂，
     又会被"还有几天"带偏；而家长恰恰需要它们。⇒ 一套界面两种视图：
     孩子模式只留「题面 / 答案 / 对错」三件事，并把题干与按钮放大。

     ⚠ 收口方式：家长向元素**一律带 class `adm`**，由 CSS 的
     `body[data-kid="1"] .adm{display:none}` **一处**隐藏 —— 不散写成 `style="display:none"`，
     否则以后新增的家长向元素会因为"忘了加判断"而漏进孩子视图（本仓 L-286 族）。
     状态存 localStorage（下次进做题屏仍生效），**不落库、不写索引**。 */
  S.kidMode = () => U.lsGet('gn.kidMode', false) === true;
  S.applyKidMode = function (on) {
    if (on) document.body.dataset.kid = '1'; else delete document.body.dataset.kid;
    U.lsSet('gn.kidMode', !!on);
  };
  S.toggleKidMode = function () { S.applyKidMode(!S.kidMode()); S.render(); };

  /* ================= 答案遮罩风格（2026-11-12 批次 4）=================
     为什么要有：翻开答案后"扫一眼就算会了"是复习里最常见的自欺。两种风格：
       · `full`（默认）：答案直接显示（与改前一致）；
       · `blur`：答案先糊着，**点一下才清晰** —— 那一次点击是明确的"我要看了"。
     另有一条与风格无关的：长答案（>400 字）默认**折叠**，避免把整屏撑满（见 review.js）。
     偏好存 localStorage，不落库。 */
  S.maskStyle = () => (U.lsGet('gn.maskStyle', 'full') === 'blur' ? 'blur' : 'full');
  S.toggleMaskStyle = function () { U.lsSet('gn.maskStyle', S.maskStyle() === 'blur' ? 'full' : 'blur'); S.render(); };

  /* 同页重绘后把焦点还给同一控件；对话框的新焦点优先，不恢复已消失的题目。 */
  function rememberFocus() {
    const active = document.activeElement;
    if (!active || !active.closest) return null;
    const host = active.closest('#topbar,#sidebar,#view');
    if (!host || host === active) return null;
    const attrs = ['data-r', 'data-s', 'data-k', 'data-v', 'data-key', 'data-basket', 'data-print', 'data-auto', 'data-a', 'data-go'];
    const signature = attrs.filter(k => active.hasAttribute(k)).map(k => [k, active.getAttribute(k)]);
    if (!active.id && !signature.length) return null;
    return { active, host: host.id, id: active.id, tag: active.tagName, signature };
  }
  function restoreFocus(saved) {
    if (!saved || saved.active.isConnected !== false) return;
    if (!U.$id('drawerWrap').hidden || !U.$id('paletteWrap').hidden || !U.$id('lightbox').hidden) return;
    const current = document.activeElement;
    if (current && current !== document.body && current !== document.documentElement) return;
    const host = U.$id(saved.host); if (!host) return;
    const target = saved.id ? U.$id(saved.id) : [...host.querySelectorAll(saved.tag)].find(node =>
      saved.signature.every(([key, value]) => node.getAttribute(key) === value));
    if (target && !target.disabled && host.contains(target) && target.focus) target.focus({ preventScroll: true });
  }

  /* ================= 渲染主流程 ================= */
  S.render = function () {
    const generation = ++renderGeneration;
    const savedFocus = rememberFocus();
    try {
      sidebar();
      U.$id('topbar').innerHTML = topbar();
      bindTopbar();
    } catch (e) {
      /* F-40：sidebar/topbar 此前在 try 之外，一次异常把导航一起带走（只能重开窗口）。
         现在至少渲染一个能点的「重载界面」面板，不留空白。 */
      console.error(e);
      const sb = U.$id('sidebar');
      if (sb) sb.innerHTML = '<div class="side-foot">界面外壳渲染出错：<b>' + U.esc(e.message) + '</b></div>';
      const tb0 = U.$id('topbar');
      if (tb0) {
        tb0.innerHTML = '<div class="tb-title">⚠ 界面出错</div><span class="tb-sp"></span>';
        /* ★ 2026-11-03（B-1 修复）：原先是内联 `onclick="location.reload()"` 属性 —— 新程序页 CSP
           （script-src 'self' file:，无 'unsafe-inline'）会**整条拦掉**内联事件处理器。真浏览器实测：
           属性式 onclick 0 次触发、同一元素 addEventListener 1 次触发，控制台逐字报
           "Executing inline event handler violates the following Content Security Policy directive
            'script-src 'self' file:'" ⇒ F-40 的「复活」按钮点了没有任何反应（兜底路径恰好在最需要它时失效）。
           现在用 U.h 建元素 + 对象式绑定（元素对象就在手边，不再多查一次 DOM），CSP 不用放宽。
           tests\neg-v2-ingest-task-e2e.cjs 的「渲染后 DOM 不得有内联事件属性」+「零 CSP 违规」两条钉住这一类回归。 */
        const btn = U.h('button', { class: 'btn sm', text: '⟳ 重载界面' });
        btn.onclick = () => location.reload();
        tb0.appendChild(btn);
      }
    }
    const el = U.$id('view');
    const v = CTB.views[route] || CTB.views.dash;
    el.innerHTML = '';
    /* ⚠ 2026-10-11 修（真壳验收抓到的第三个真 bug：`RangeError: Maximum call stack size exceeded`）：
       原先写法是 `if (routeParam && v.onParam) { v.onParam(routeParam); } routeParam = null;` ——
       **参数在 onParam 返回之后才清**。而 bank.js 的 onParam 内部会自己再调 `S.render()`
       （`p.code`/`p.blind` 两个分支都是 `…save(); S.render(); return;`）⇒ 重入的 S.render() 看到
       routeParam **仍然非空** ⇒ 又调 onParam ⇒ **无限递归**（每次点「按盲解未过筛」都烧一次栈；
       因为那层 try/catch 把 RangeError 吞成 console.error，界面看着"没坏"，最隐蔽）。
       现在：**先把参数取走再调 onParam**（重入时 routeParam 已是 null，递归自然终止）；
       视图若在 `render()` 内自己读 `S.routeParam()`（如 review 读 queue），参数保留到渲染结束再清。 */
    if (routeParam && v.onParam) { const pNow = routeParam; routeParam = null; try { v.onParam(pNow); } catch (e) { console.error(e); } }
    try { v.render(el); } catch (e) {
      console.error(e);
      el.innerHTML = '<div class="card"><div class="empty"><div class="e-ic">⚠️</div><b>视图渲染出错</b><div class="small">' + U.esc(e.message) + '</div></div></div>';
    }
    /* 视图可选的「切入钩子」（2026-10-27 加，首个使用者是录题页）。
       为什么用微任务延后：钩子会去跑工具（读收件箱），同步跑会把首屏卡住；
       而它自己出错也绝不能影响 render 尾部那些（renderHealth / statusbar / 顶栏副标题）。 */
    if (typeof v.onShow === 'function') {
      Promise.resolve().then(() => {
        if (generation === renderGeneration && CTB.views[route] === v) return v.onShow();
      }).catch(e => console.error(e));
    }
    routeParam = null;   // 视图在 render 内读过参数的（review 的 queue）到此为止
    /* ⚠ 2026-10-11 修（页面内 CTA 全遍历回归抓到的第二个真 bug）：
       `#sideFoot` 在某些形态下不存在（如侧栏渲染失败/窄窗折叠/异常分支只重写了 `#sidebar`），
       这里直接 `.innerHTML=` 就会抛 `Cannot set properties of null`——而且它抛在 render 的**尾部**，
       会让 `renderHealth()` / `statusbar()` / 顶栏副标题**全部不执行**（界面看着像卡住）。
       改为存在性判断，缺失则跳过（派生信息，不该因它打断渲染收尾）。 */
    const sf = U.$id('sideFoot');
    /* ⚠ 2026-10-11（穷举扫描提示级）：题库根路径原先直接塞进 `<b>`，窄侧栏下会**断词折行**成
       「…MY\错 / 题本」。路径不该在词内被打断 ⇒ `word-break:keep-all` + 仅在真放不下时 `overflow-wrap:anywhere`，
       并用 11px 降低存在感。
       ★ 2026-10-12：路径改由运行时推导（H.rootFromLocation），原先写死真库绝对路径 ——
       程序搬到别处后这里会显示**错误的**题库路径，比不显示更糟。 */
    if (sf) {
      var rootPath = '';
      try {
        /* ★ 2026-10-23：路径改由运行时推导（H.rootFromLocation），原先写死真库绝对路径 ——
           程序搬到别处后这里会显示**错误的**题库路径，比不显示更糟。
           ★ 2026-10-23 二次修正：程序与数据分家后，页面所在目录是**程序目录**，
           而用户数据在库目录。壳会把 dataRoot 报上来，有它就显示它。 */
        if (H.dataRoot) {
          rootPath = H.dataRoot;
        } else {
          // file:///D:/X/数据/  →  D:\X\数据
          rootPath = decodeURIComponent(new URL(H.root || location.href).pathname).replace(/^\/([a-z]:)/i, '$1').replace(/\//g, '\\').replace(/\\$/, '');
        }
      } catch (e) { rootPath = '(当前目录)'; }
      sf.innerHTML = '<span class="local-note"><i class="dot ok"></i>离线使用 · 本机保存</span>' +
        '<details class="local-details"><summary>数据位置与通道</summary><div class="wrap-any">' +
        U.esc(rootPath) + '<br>' + ({ shell: '桌面壳', server: '本机服务端', offline: '未连接' }[H.mode] || '') + '</div></details>';
    }
    renderHealth();
    try { statusbar(); } catch (e) { console.error(e); }
    refreshSub();
    restoreFocus(savedFocus);
  };

  /* 顶栏副标题（2026-10-30 抽出成函数，供视图在**数据异步到位之后**再刷一次）。
   * 起因：录题页的收件箱是 onShow 里异步读的，而 S.render() 在这一步之前就把 sub() 求了值 ⇒
   *   副标题永远停在初始态「收件箱空着」，哪怕列表里明明有 80 张待处理（真机截图里一眼可见）。
   *   这类"派生数字取早了一帧"的错，光看代码看不出，只能靠界面回归。 */
  function refreshSub() {
    const tbs = U.$id('tbSub');
    if (!tbs) return;
    const v = CTB.views[route] || CTB.views.dash;
    const sub = v && v.sub;
    tbs.textContent = sub ? (typeof sub === 'function' ? sub() : sub) : '';
  }
  S.refreshSub = refreshSub;
  /* 选题等页内操作只刷新派生摘要，不重建视图，也不移动当前焦点。 */
  S.refreshNavSummary = function () {
    document.querySelectorAll('#sidebar .nav-item[data-r]').forEach(button => {
      const r = ROUTES.find(item => item.id === button.dataset.r);
      if (!r || !r.badge) return;
      const count = r.badge();
      let badge = button.querySelector('.nav-badge');
      if (count) {
        if (!badge) {
          badge = U.h('span', { class: 'nav-badge' + (r.gray ? ' gray' : '') });
          button.appendChild(badge);
        }
        badge.textContent = String(count);
      } else if (badge) badge.remove();
      button.setAttribute('aria-label', r.name + (r.id === 'paper' ? '，已选 ' + count + ' 题' : count ? '，' + count + ' 项待处理' : ''));
    });
    refreshSub();
    try { statusbar(); } catch (e) { console.error(e); }
  };

  /* ================= 数据重载 ================= */
  S.reload = async function (silent) {
    if (!silent) S.toast('正在重读数据…');
    try {
      const st = await H.getState();
      M.applyState(st);
      S.render();
      if (!silent) S.toast('数据已刷新', 'ok');
    } catch (e) { S.toast('刷新失败：' + e.message, 'bad'); }
  };
  /* v2.5（2026-10-10）自动重读：起因——T086 的证据图路径在磁盘上早已修好，
     可界面里一直是那张破图，因为壳只在启动时取一次状态、之后再也不看磁盘，
     用户点了几次「打开原图」都静默失败（shell-v2.log 里连刷三条「文件不存在」）。
     规矩：窗口重新获得焦点时比对状态包指纹，变了才重读——不打断正在写的结论。 */
  S.autoReloadDoneAt = 0;
  S.autoReloadBusy = false;
  function dirtyInput() {
    /* 正在写字就别把 DOM 重建掉（会把用户输入抹了）。有内容即视为「在写」。
       ⚠ 2026-10-11（F-42）：选择器此前只覆盖 textarea 与 `input[type=text]` ⇒
       用户正在改 `#rvCap`(number)、`#ppForm`(select)、`#bkSort`(select) 或抽屉里的 `#lgNote`
       会被 S.render() 静默重置。现在把 #view/#drawer 里的 input/select/textarea 全算进来。 */
    for (const el of document.querySelectorAll('#view textarea, #view input, #view select, #drawer textarea, #drawer input, #drawer select, #lightbox textarea, #lightbox input')) {
      if (el.value && String(el.value).trim()) return true;
    }
    return false;
  }
  S.autoReload = async function (force) {
    if (S.autoReloadBusy) return;
    if (H.mode !== 'shell' && H.mode !== 'server') return;
    if (!force && Date.now() - S.autoReloadDoneAt < 8000) return;    // 焦点抖动别反复拉 1MB 状态包
    S.autoReloadDoneAt = Date.now();
    S.autoReloadBusy = true;
    try {
      const st = await H.getState();
      const cur = M.state && M.state.generatedAt;
      if (!st || !st.generatedAt || st.generatedAt === cur) return;   // 磁盘没变 → 什么都不做
      if (dirtyInput()) { S.toast('磁盘上的数据已更新，但你在写结论——写完点右上 ⟳ 刷新', 'warn', 9000); return; }
      M.applyState(st); S.render();
      S.toast('检测到磁盘数据更新，已自动重读', 'ok', 5000);
    } catch (e) { /* 自动重读失败不打扰用户；右上 ⟳ 仍可手动重试 */ }
    finally { S.autoReloadBusy = false; }
  };
  S.regen = async function () {
    S.toast('全量重建中（生成器重跑，通常十几秒，库大时更久）…', 'warn', 9000);
    try { const st = await H.regen(); if (!st || !Array.isArray(st.data)) throw new Error((st && st.regenError) || '重建返回异常'); M.applyState(st); S.render(); S.toast('重建完成', 'ok'); return true; }
    catch (e) { S.toast('重建失败：' + e.message, 'bad', 8000); return false; }
  };
  /* 非阻塞后台重建：落库后调用；期间可继续浏览，完成后自动刷新界面。壳侧写闸排队，不会互踩。 */
  S.regenBusy = false;
  S.regenBackground = function () {
    if (S.regenBusy) { S.toast('已有重建在后台进行（排队中）', 'warn'); return; }
    if (H.mode !== 'shell' && H.mode !== 'server') return;
    S.regenBusy = true;
    S.toast('数据已写盘；后台重建中（通常十几秒），可继续浏览，完成后自动刷新', 'warn', 9000);
    H.regen().then(st => {
      if (st && Array.isArray(st.data)) { M.applyState(st); S.render(); S.toast('后台重建完成，磁盘快照已更新', 'ok'); }
      else S.toast('后台重建返回异常：' + ((st && st.regenError) || '未知') + '——可从托盘「全量重建」补刀', 'bad', 9000);
    }).catch(e => S.toast('后台重建失败：' + e.message + '——可从托盘「全量重建」补刀', 'bad', 9000))
      .finally(() => { S.regenBusy = false; });
  };
  /* 壳事件（托盘菜单等） */
  H.onEvent = function (m) { if (m.evt === 'refresh') S.reload(true); };
  /* 打印预览关闭探测（**兜底**）：主窗口重新获得焦点时，若打印遮罩还开着就收掉它。
     ⚠ 2026-11-27（用户报障「点『关闭』反应特别慢」—— 实测复盘）：
     预览开着时，**主页面一个鼠标事件都收不到**（原生层吃掉了全部输入）⇒
     用户回到主界面点「关闭」，那一下**根本没送到页面** ⇒ 抽屉纹丝不动 ⇒「点了没反应」。
     ⇒ 撤场的**主判据**是页面侧那个「输入回来了吗」探针（见 S.printLock 处的 armPrintInputProbe）：
        页面一旦收到任何 click，就说明预览已关 ⇒ 立刻撤遮罩。
     ⇒ 这里保留 focus 这条作为**兜底**（有的机器上确实会触发），并把延迟从 600ms 缩到 150ms：
        600ms 在"用户已经回到主界面"的体感里是明显的空档。
     ⚠ 只在遮罩确实开着时才做事（否则每次失焦/获焦都白跑一次）。 */
  window.addEventListener('focus', () => {
    const pl = U.$id('printLock');
    if (pl && !pl.hidden) setTimeout(() => {
      /* 再确认一次：可能壳侧看门狗已经撤了 */
      const p2 = U.$id('printLock');
      if (p2 && !p2.hidden) S.printLock(false);
    }, 150);
  });

  /* ================= Toast =================
     2026-10-11 重做。起因（用户报）：右上角同时堆了 5 条一模一样的面板提示，
     把右侧「🎯 复习闭环/复习面板」整块盖住——**重复未去重 + 遮挡内容**，两件都不是审美。
     机制：提示的产生点在视图 render 体内（见 dash.js），而 render 每次 S.render() 都会跑
     （点侧栏 / 切学生 / 切主题 / autoReload 自动重读 / 落库后重绘 …）；原实现来一条 append 一条
     ⇒ 渲染 N 次就堆 N 条。运行期实测：连做 5 次 dash 渲染 → 5 条同文案 toast，浮层高 271px。
     现在的规矩：
       ① 同键去重：同一条（同 key）在屏上只保留一条，重复到达只累加 ×N 并续期，不再堆。
       ② 冷却窗  ：传了 dedupeMs 的同键提示，过期后在窗口内不再重播（渲染风暴不会反复吵）。
       ③ 同屏上限：最多 TOAST_MAX 条，超了从最旧的开始退场。
       ④ 不遮正文：浮层锚右下角（样式在 app.css 的 .toasts），每条可点关。
     参数：msg, type, ms, key(同键标识，缺省 type|msg), dedupeMs(冷却毫秒，缺省 0=只在屏上去重)
     返回：本次对应的 DOM 节点；被冷却窗丢弃时返回 null。 */
  const TOAST_MAX = 2;
  const toastReg = new Map();          // key → {node, timer, at}
  function toastDismiss(node, key) {
    const e = key && toastReg.get(key);
    if (e && e.node === node) { if (e.timer) clearTimeout(e.timer); toastReg.delete(key); }
    if (!node || !node.isConnected) return;
    node.classList.add('out');
    setTimeout(() => { if (node.isConnected) node.remove(); }, 320);
  }
  S.toast = function (msg, type, ms, key, dedupeMs) {
    const box = U.$id('toasts');
    if (!box) return null;
    /* 登记表剪枝：节点若已被外部移除（回归脚本会直接 `#toasts.innerHTML=''`），
       就不能再当作「还在屏上」——否则后续同键提示会被永久吞掉，
       那不叫去重，叫**静默丢消息**（比重复更糟）。 */
    for (const [k, e] of [...toastReg]) if (!e.node.isConnected) { if (e.timer) clearTimeout(e.timer); toastReg.delete(k); }
    const ttl = ms || 3600;
    const k = 't:' + (key || ((type || '') + '|' + msg));
    const prev = toastReg.get(k);
    if (prev && prev.node.isConnected) {
      if (dedupeMs) return prev.node;                                  // ② 冷却窗内：不再重播
      const n = (+(prev.node.dataset.n || '1')) + 1;                    // ① 只累加次数
      prev.node.dataset.n = String(n);
      let b = prev.node.querySelector('.t-n');
      if (!b) { b = U.h('span', { class: 't-n' }); prev.node.insertBefore(b, prev.node.querySelector('.t-x')); }
      b.textContent = '×' + n;
      if (prev.timer) clearTimeout(prev.timer);
      prev.timer = setTimeout(() => toastDismiss(prev.node, k), ttl);
      prev.at = Date.now();
      return prev.node;
    }
    if (prev && dedupeMs && Date.now() - (prev.at || 0) < dedupeMs) return null;   // ②
    const live = [...box.querySelectorAll('.toast:not(.out)')];                     // ③
    if (live.length >= TOAST_MAX) for (const old of live.slice(0, live.length - TOAST_MAX + 1)) {
      const ok = [...toastReg.keys()].find(x => toastReg.get(x).node === old);
      toastDismiss(old, ok || undefined);
    }
    const t = U.h('div', { class: 'toast ' + (type || ''), 'data-n': '1' });
    t.appendChild(U.h('span', { class: 't-m', text: msg }));
    t.appendChild(U.h('button', { class: 't-x', title: '关闭这条提示', 'aria-label': '关闭提示', text: '✕' }));
    const entry = { node: t, at: Date.now(), timer: 0 };
    toastReg.set(k, entry);
    entry.timer = setTimeout(() => toastDismiss(t, k), ttl);
    t.onclick = () => toastDismiss(t, k);
    box.appendChild(t);
    return t;
  };

  /* ================= 打印预览遮罩（防「看不见的预览吃掉所有点击」） =================
     ⚠ 2026-10-25 修（用户报障「打印之后点什么都没反应」的根因）：
     壳的 `ShowPrintUI(Browser)` 弹的页内打印预览（edge://print）是盖在 WebView 上的
     原生层——它开着时**主窗口所有鼠标输入都被它吃掉**（实测 CDP Input 与系统级
     SendInput 双路验证），但用户往往以为预览已关/没意识到它开着，对着主界面连点
     全部无反应，只能重启。
     现在：打开打印预览的同时盖一个**页内全屏遮罩**说明状况，把「看不见的坑」变成
     「看得见的墙」；预览关闭（主窗口重新获得焦点）后遮罩自动退场。
     解除判据用焦点：预览层开着时主窗口失焦，用户关掉预览（点取消/打印完成）后窗口
     重新获焦 ⇒ focus 事件 + 短延迟解除。兜底：10 分钟自动解除（防极端情况下锁死）。
     遮罩本身可点（点了提示「请先关闭打印预览」），不冒充可交互。

     ★ 2026-11-27 修（用户报障「点击『关闭』时，反应特别慢」——**实测复盘**）：
     复现链条（壳日志 + CDP/OS 双路取证，见 CHANGELOG 2026.11.27.02）：
       16:29:50 用户点「🖨 打印这一题」⇒ 壳 `ShowPrintUI(Browser)` 弹**浏览器式打印预览**；
       该预览是**盖在主窗口里的整屏原生层**（实测截图：它就是主窗口的内容区，
       底下压着我们的抽屉；OS 级枚举可见窗口只有主窗「拾光小册」⇒ **不是独立窗口**），
       开着期间**主页面一个鼠标事件都收不到**（CDP Input 派发 0 命中，连页面里
       临时放的探针按钮也收不到 click）⇒ 用户回到主界面点「关闭」，
       **那一下根本没送到页面** ⇒ 抽屉纹丝不动 ⇒ 表现为「点了没反应 / 特别慢」。
     ⇒ 关键结论：**不能指望用户再点一次**，也不能指望壳来通知 ——
       WebView2 SDK 1.0.2903.40 没有"打印预览已关闭"的回调（只有 ShowPrintUI /
       PrintAsync / PrintToPdf*），窗口标题判据也不成立（预览不是独立 Win32 窗口）。
     ⇒ 所以修法**全部落在页面侧**，用**「输入回来了没有」这个可自证的信号**：
       ① **探针**：预览开着时，页面在**捕获阶段**监听 click —— 收不到就说明输入还被预览占着；
          一旦收到（哪怕是用户点预览外的某个地方），就说明预览已经关了 ⇒ **立刻撤遮罩**。
       ② 探针是**一次性**的：撤完遮罩就摘掉，不长期占着捕获阶段。
       ③ focus 事件仍保留为**兜底**（有的机器上确实会触发）。
       ④ 遮罩上的提示文案说清"关掉预览后主界面会自动恢复"（原本就有，保持）。 */
  let printLockTimer = 0;
  /* 「输入回来了吗」探针（2026-11-27）。
     预览开着时页面**收不到任何鼠标事件** ⇒ 页面无从知道用户是不是已经把预览关了。
     ⇒ 装一个**捕获阶段**的 click 监听：预览关掉后，用户在主界面的**第一下点击**
     （哪怕点的是别处）会到达页面 ⇒ 那一刻就说明"输入回来了" ⇒ 立刻撤遮罩 + 撤探针。
     ⚠ 为什么用 click 而不是 focus：实测 focus 在"预览是同窗口内嵌层"时**不可靠**
       （不触发/触发得太晚），而 click 是**必然**会到的（用户总要再点一下才能继续用）。
     ⚠ 探针**只装一次、且不改变任何行为**：它在捕获阶段跑，**不 preventDefault、
       不 stopPropagation** ⇒ 用户那一下点击照常生效（点「关闭」就真的会关抽屉）。
     ⚠ 探针期间**不要**撤遮罩：用户那一下点击可能正是要打在遮罩上的 ⇒ 遮罩还在才点得到。
        撤遮罩必须等"再下一次"点击？—— 不。撤遮罩与"那一下生效"是同一件事：
        遮罩撤了，用户下一次点击才能打到下面的按钮。而用户此刻点的若是遮罩本身，
        遮罩的 onclick 会提示"请先关闭打印预览"——语义正确。 */
  let printInputProbe = null;
  function armPrintInputProbe() {
    if (printInputProbe) return;
    const probe = function (e) {
      /* 收到了 click ⇒ **输入已经回到页面**（预览已关；实测预览关掉后点击立刻恢复）。
         ⇒ 撤遮罩，让主界面当场可点。
         ⚠ 不干预这次点击（不 preventDefault / 不 stopPropagation）——
            用户那一下若是按「关闭」，就让它真的生效。
         ⚠ 顺序很重要：先撤遮罩再让这次点击继续 ⇒ 遮罩不会把它吃掉。 */
      disarmPrintInputProbe();
      S.printLock(false);
    };
    printInputProbe = probe;
    document.addEventListener('click', probe, true);
  }
  function disarmPrintInputProbe() {
    if (!printInputProbe) return;
    document.removeEventListener('click', printInputProbe, true);
    printInputProbe = null;
  }
  S.printLock = function (on) {
    let el = U.$id('printLock');
    if (on) {
      if (!el) {
        el = U.h('div', { id: 'printLock', class: 'print-lock' });
        el.innerHTML = '<div class="print-lock-card"><div class="e-ic">🖨</div>' +
          '<b>打印预览已打开</b>' +
          '<div class="small muted">预览窗口还开着时，主界面暂时点不动。<br>请在预览里完成打印或点「取消」关闭它，<br>关闭后这里会自动恢复。</div>' +
          '<button class="btn" id="printLockClose">知道了，先关预览</button></div>';
        U.$id('app').appendChild(el);
        el.onclick = () => S.toast('请先关闭打印预览（点预览左下角的「取消」或右上角 ✕），主界面就会恢复', 'warn', 6000);
        /* 遮罩里的按钮：点了只提示，**不假装**能关掉预览（页面管不了原生层）。 */
        const pb = U.$id('printLockClose');
        if (pb) pb.onclick = (e) => {
          e.stopPropagation();
          S.toast('请在打印预览窗口里点「取消」或右上角 ✕ 关掉它，关掉后主界面立刻恢复', 'warn', 7000);
        };
      }
      el.hidden = false;
      clearTimeout(printLockTimer);
      printLockTimer = setTimeout(() => S.printLock(false), 600000);   // 兜底：10 分钟自动解除
      armPrintInputProbe();
      return;
    }
    clearTimeout(printLockTimer);
    disarmPrintInputProbe();
    if (el) el.hidden = true;
  };

  /* ══════════ 打印注入的**唯一出口**（2026-11-13 从 paper.js 搬来共用）══════════
     为什么搬：家长报告（stats 视图）也要走同一条打印通道。这段逻辑原先私有在 paper.js 里，
     别的视图想打印只能再抄一份——而它是**修过两次真实报障**的代码，抄一份就是等着漂。
     原始记录（2026-10-11 用户两次实测报障「点打印没反应」）：
     ⚠ 根因是 **WebView2 里 `window.print()` 是空操作**：浏览器打印对话框必须由宿主实现
       （官方 API `ICoreWebView2_16::ShowPrintUI`）。原来只调 window.print() ⇒ 在壳里点了
       没有任何反应（不弹框也不报错）；而穷举扫描把 print 打桩了，这条路径从没被真跑过。
     现在：① 壳通道 → 调宿主 `print` op（C# 侧 ShowPrintUI 弹系统打印对话框）；
           ② 服务端/离线通道（真浏览器）→ 仍用 `window.print()`；
           ③ 宿主失败**不静默**：提示"请按 Ctrl+P"，并**保留**打印区不清空。
     ⚠⚠ 铁律：壳通道下**绝不自动清空** `#printArea`。曾因 400ms 后清空 ⇒ 送进打印队列的是
       **空白作业**（Windows 打印服务日志实证：作业页数 0、字节 0，而打印机与驱动一切正常）。
       清空只发生在"下一次注入新内容"时（赋值覆盖），这样 Ctrl+P 这条退路也始终能印出正确内容。 */
  S.printHtml = function (html, tip) {
    const area = U.$id('printArea');
    area.innerHTML = html;
    const isShell = (typeof H !== 'undefined') && H.mode === 'shell' && typeof H.print === 'function';
    if (isShell) {
      S.toast(tip || '已送入打印视图，正在打开打印预览…', 'ok');
      /* 预览打开的同时盖打印遮罩（S.printLock）——预览层开着时主窗口输入全被它吃掉，
         不遮住说明，用户只会觉得「点了没反应」（详见 S.printLock 注释）。
         预览关闭（主窗口重新获焦）后遮罩自动解除。 */
      S.printLock(true);
      H.print().then(r => {
        if (r && r.ok === false) throw new Error(r.error || '宿主打印不可用');
      }).catch(e => {
        S.printLock(false);   /* 没弹成预览就没有「看不见的层」，遮罩立即撤 */
        S.toast('没能打开打印预览（' + ((e && e.message) || e) + '）——请按 Ctrl+P 打印，内容已备好', 'warn', 12000);
        try { console.error('[print] 宿主打印失败：', e); } catch (_) { }
      });
      return;
    }
    S.toast(tip || '已送入打印视图（Ctrl+P 可存 PDF）', 'ok');
    setTimeout(() => { window.print(); setTimeout(() => { area.innerHTML = ''; }, 600); }, 120);
  };

  /* ================= 页内确认框（替代 window.confirm） =================
     ⚠ 2026-10-25 修（用户报障「点台账/回录必卡一阵」的根因）：
     WebView2 WinForms 壳里 `window.confirm` / `alert` 的原生对话框**不渲染**——
     对话框事件挂起期间页面 JS 主线程被完全冻结（实测 CDP evaluate 全部超时 3s+，
     PrintWindow 截图证实主窗口无任何弹窗、FindWindow 也找不到 #32770 对话框），
     用户看到的就是「点了没反应、卡一阵」。组卷入账的防重复确认、复习流落库的
     门禁剔除确认都会走到这条路。
     现在统一换成**页内自绘确认抽屉**（复用 S.drawer 的遮罩与样式），Promise 化：
     `await S.confirm({title, body, ok, cancel, danger})` → true/false。
     Esc/点遮罩 = 取消（与原生语义一致）。同屏只允许一个确认框（重复调用排队等待，
     防止连点叠框）。 */
  S.confirmBusy = false;
  S.confirmQueue = [];
  S.confirm = function (opts) {
    opts = opts || {};
    if (S.confirmBusy) {   // 已开着：排队（连点/并发触发时按序应答，不叠框）
      return new Promise(res => S.confirmQueue.push({ opts: opts, res: res }));
    }
    return S._confirmOpen(opts);
  };
  S._confirmNext = function () {
    const next = S.confirmQueue.shift();
    if (next) S._confirmOpen(next.opts).then(next.res);
  };
  S._confirmOpen = function (opts) {
    S.confirmBusy = true;
    return new Promise(resolve => {
      /* 防双触发判据必须是**本对话框**的 closed 标志，不能用全局 confirmBusy：
         settle 链尾会先弹下一个确认框（_confirmNext → confirmBusy=true），
         若用全局判据，closeDrawer 触发的 onClose→settle(false) 会把**新框**错杀
         （probe28 实测：点 OK 后 busy 仍 true、抽屉残留旧标题、队列堆积不消化）。 */
      let closed = false;
      let owner = null;
      const settle = (v, reason) => {
        if (closed) return;
        closed = true;
        S.confirmBusy = false;
        document.removeEventListener('keydown', escFn);
        if (reason === 'replace') {
          for (const next of S.confirmQueue.splice(0)) next.res(false);
        } else S.closeDrawer(owner);
        resolve(v);
        if (reason !== 'replace') S._confirmNext();
      };
      const escFn = e => { if (e.key === 'Escape') { e.stopPropagation(); settle(false); } };
      /* ★ 2026-11-04（外部复核实测 N1·严重）：bodyText 在这里**降级成 body** 是旁路。
         修前：`noteInner = String(opts.bodyText).replace(换行→<br>)`，然后以 `body:`（受信 HTML）
         传给 S.drawer —— 而抽屉只对 `bodyText` 分支转义（:503），`body` 原样进 innerHTML。
         于是 `S.confirm({bodyText})` 的转义**完全无效**：paper.js 的 healthText
         （值来自 dataHealth，拼着 Node JSON.parse 报错的前 30 字符回显）带着
         `<img src=x onerror=…>` 一路进 innerHTML —— M2 的修复在唯一真实调用点上失效。
         修法：bodyText **原样透传**给抽屉的 `bodyText` 分支（转义在抽屉汇点做一次，
         与注释"转义只在抽屉汇点做一次"真正一致），这里只负责换行排版交给抽屉。
         直测用例：tests\neg-confirm-html-sanitize.cjs ⑤（S.confirm({bodyText}) 12 载荷）。 */
      /* ★ 2026-11-04（外部复核实测 N1·严重）：bodyText 在这里**降级成 body** 是旁路。
         修前：`noteInner = String(opts.bodyText).replace(换行→<br>)`，然后以 `body:`（受信 HTML）
         传给 S.drawer —— 而抽屉只对 `bodyText` 分支转义（:503），`body` 原样进 innerHTML。
         于是 `S.confirm({bodyText})` 的转义**完全无效**：paper.js 的 healthText
         （值来自 dataHealth，拼着 Node JSON.parse 报错的前 30 字符回显）带着
         `<img src=x onerror=…>` 一路进 innerHTML —— M2 的修复在唯一真实调用点上失效。
         修法：`...notePayload` 让 bodyText **原样走抽屉的 bodyText 分支**（转义在抽屉汇点
         做一次，与注释"转义只在抽屉汇点做一次"真正一致）；noteInner 只用于外层
         pp-note 装饰框 —— 它**必须**基于转义后的文本，这里直接复用抽屉转义过的产物
         （见下方 body 组装）。直测用例：tests\neg-confirm-html-sanitize.cjs ⑤。 */
      const notePayload = (opts.bodyText != null) ? { bodyText: opts.bodyText } : { body: String(opts.body || '') };
      /* 外层装饰框的正文：bodyText 时**不能再拼原始文本**（会二次进 innerHTML）——
         让抽屉先转义，这里拿转义产物包一层边框。抽屉汇点 = S.drawer（bodyHtml），
         但装饰框要求在 body 传 HTML ⇒ 换个做法：bodyText 时不传装饰 body，
         抽屉的 bodyText 分支已带转义 + <br>；装饰边框由 confirm 自建一层
         —— 用 **text 汇点**做不到（这里是字符串拼 HTML），所以退而求其次：
         在 bodyText 分支下边框交给抽屉的既有样式，body 参数留空。
         （实测：pp-note 边框只是视觉提示，danger 红边在标题与按钮上已表达；
          两全的做法是给 drawer 增加 noteStyle 选项，见抽屉汇点。） */
      owner = S.drawer({
        title: opts.title || '请确认',
        ...notePayload,
        noteStyle: opts.bodyText != null ? (opts.danger ? 'bad' : 'warn') : undefined,
        footer: '<span class="small muted" style="flex:1"></span>' +
          '<button class="btn" id="cfCancel">' + U.esc(opts.cancel || '取消') + '</button>' +
          '<button class="btn ' + (opts.danger ? 'danger' : 'primary') + '" id="cfOk">' + U.esc(opts.ok || '确定') + '</button>',
        onClose: reason => settle(false, reason),
        onMount: d => {
          U.$id('cfCancel').onclick = () => settle(false);
          U.$id('cfOk').onclick = () => settle(true);
          document.addEventListener('keydown', escFn);
        },
      });
    });
  };

  /* ================= 抽屉 ================= */
  let drawerCloser = null, drawerOwner = null, drawerSequence = 0, drawerReturnFocus = null;
  /* ★ 2026-11-04（外部复核实测 M2）：**HTML 汇点的契约**。
     抽屉的 body 是**程序自己拼的 HTML 片段**（调用方合法地传 `<b>`/`<br>`/`<table>`/`<input>`，
     还带 class/style 排版）⇒ 汇点**不能**整体转义、也不能用标签白名单净化
     （那会把 class/style 剥掉、把 table 丢掉 ⇒ 界面坏掉。实测：那么改之后
      `e2e-ui.mjs` 的「单题打印预览渲染成纸面」当场红 —— 纸面排版确实坏了）。
     真正的风险是**用户数据**被原样拼进 HTML。既有做法是"调用方各自 `U.esc`"，
     而本仓已栽过两次同族（`bank.js` 的 lastReviewedAt/blindSolveAt、`paper.js:276` 的
     M.healthText()）—— 都是"复制粘贴文案时漏一处"，逐个调用点补必然复发。

     所以把**契约写清楚 + 护栏做在能机械检查的地方**：
       · `body`     = **受信 HTML**（程序拼的），调用方自负转义责任（这是现状，已 widespread）；
       · `bodyText` = **纯文本**，汇点负责转义 —— 想放动态内容就用它，不用自己记着转义。
     配套门禁 `tests\neg-confirm-html-sanitize.cjs`：
       ① 静态：所有把 `M.healthText()`（自由文本）塞进 body 的地方必须走 `bodyText` 或 `U.esc`；
       ② 动态：12 种载荷进 `bodyText` 都不许残留可执行标签；
       ③ 回归：合法富文本必须原样保留（不许为了安全把界面搞坏）。
     ⚠ 纪律：**用户数据走 `bodyText`（汇点转义），程序拼的 HTML 才走 `body`。** */
  S.drawer = function (opts) {
    /* 替换也是关闭：先结算原 owner，确认队列按取消清空，不能把 busy 留在隐藏层。 */
    if (drawerOwner !== null) S.closeDrawer(undefined, 'replace');
    const wrap = U.$id('drawerWrap');
    const owner = ++drawerSequence;
    drawerOwner = owner;
    drawerReturnFocus = document.activeElement;
    wrap.hidden = false;
    /* bodyText（纯文本，汇点转义）与 body（受信 HTML）二选一；两个都给时 bodyText 优先。
       换行转 <br>：纯文本里的换行在 HTML 里不换行 ⇒ 确认框会挤成一坨。
       ★ 2026-11-04（N1）：新增 noteStyle —— 确认框的装饰边框（warn/bad 色条）由**汇点**统一包，
       调用方不再把 bodyText 拼进自己的 body HTML（那是 N1 旁路的根源）。 */
    const bodyHtml = (opts.bodyText != null)
      ? '<div class="pp-note" style="margin:0;' + (opts.noteStyle === 'bad' ? 'border-left:4px solid var(--bad)' : opts.noteStyle === 'warn' ? 'border-left:4px solid var(--warn)' : '') + '">' +
        U.esc(String(opts.bodyText)).replace(/\r?\n/g, '<br>') + '</div>'
      : String(opts.body || '');
    U.$id('drawer').innerHTML =
      '<div class="drawer-h"><b id="drawerTitle">' + U.esc(opts.title || '') + '</b>' +
      (opts.chips || '') +
      '<button class="iconbtn" id="drawerClose" aria-label="关闭面板">✕</button></div>' +
      '<div class="drawer-b">' + bodyHtml + '</div>' +
      (opts.footer ? '<div class="drawer-f">' + opts.footer + '</div>' : '');
    U.$id('drawerClose').onclick = () => S.closeDrawer(owner);
    U.$id('drawerMask').onclick = () => S.closeDrawer(owner);
    drawerCloser = opts.onClose || null;
    if (opts.onMount) opts.onMount(U.$id('drawer'));
    const dialog = U.$id('drawer');
    if (dialog.contains && !dialog.contains(document.activeElement) && dialog.focus) dialog.focus({ preventScroll: true });
    return owner;
  };
  S.drawerIsCurrent = owner => owner === drawerOwner && !U.$id('drawerWrap').hidden;
  S.drawerVersion = () => drawerSequence;
  S.closeDrawer = function (owner, reason) {
    if (typeof owner === 'number' && owner !== drawerOwner) return false;
    const closer = drawerCloser, returnFocus = drawerReturnFocus;
    drawerCloser = null; drawerOwner = null; drawerReturnFocus = null;
    const wrap = U.$id('drawerWrap'), drawer = U.$id('drawer');
    if (wrap) wrap.hidden = true;
    if (drawer) drawer.innerHTML = '';
    if (closer) closer(reason);
    if (reason !== 'replace' && returnFocus && returnFocus.isConnected !== false && returnFocus.focus) returnFocus.focus({ preventScroll: true });
    return true;
  };

  /* ================= 新建学生（空库第一步） =================
     ★ 2026-10-23 新增（用户实测 BUG#1）：空库里没有任何地方能建"孩子"，
       界面全是空态、新用户进门就堵死。这个表单是全库唯一的"从零开始"入口。
     业务全在工具 src/tools/_建学生.mjs（校验/落盘/防重名），界面只负责收字段。

     ★ 2026-10-24 改版（用户指正）：**不再问学科**。
       「要这个程序的人，肯定每个学科都要录入错题」—— 学科不是"人"的属性，是"题"的属性；
       建学生时问哪一科，等于让用户为同一个孩子重复建好几次。现在只收 姓名（必填）+ 年级（可留空），
       学科在录题时按需长出来（`subjects[那门课]` 自动出现）。
     年级用下拉而不是自由输入：它会进索引并显示在页头，写错就得手工收拾；但它**不进目录名**，
       所以选错了随时能改，不会产生一个搬不动的目录。 */
  const GRADES = ['一年级', '二年级', '三年级', '四年级', '五年级', '六年级',
    '七年级', '八年级', '九年级', '高一', '高二', '高三'];
  S.newStudent = function () {
    const opt = (arr, def) => arr.map((x) => '<option' + (x === def ? ' selected' : '') + '>' + U.esc(x) + '</option>').join('');
    /* 年级默认：库里已有学生的年级 +1（换学年最常用），否则七年级 */
    const guess = (function () {
      for (const k of (M.state && M.state.data) || []) {
        if (!k || !k.grade) continue;
        const i = GRADES.indexOf(k.grade);
        if (i >= 0 && i + 1 < GRADES.length) return GRADES[i + 1];
        if (i >= 0) return k.grade;
      }
      return '七年级';
    })();
    S.drawer({
      title: '＋ 新建学生',
      body: '<div class="stack" style="gap:12px">' +
        '<div class="opt-item">孩子叫什么　<input type="text" id="nsName" maxlength="20" style="width:170px" placeholder="小明（小名也行）"></div>' +
        '<div class="opt-item">几年级　　　<select id="nsGrade"><option value="">（先不填）</option>' + opt(GRADES, guess) + '</select>' +
        '　<span class="small muted">只用于显示与统计；选错随时能改</span></div>' +
        '<div class="pp-note">建好之后就可以往里录题了。<b>不用选学科</b> —— ' +
        '录哪门课的题，那门课就自动出现在题库和统计里（一个孩子本来就会有好几门课）。</div>' +
        (H.mode !== 'shell' ? '<div class="pp-note">当前不是桌面壳通道，新建学生会失败（落库需要 <b>拾光小册.exe</b>）。</div>' : '') +
        '</div>',
      footer: '<span class="small muted" style="flex:1">姓名只存在你自己的电脑上，不上传</span>' +
        '<button class="btn" id="nsCancel">取消</button><button class="btn primary" id="nsOk">建好了</button>',
      onMount: () => {
        const nameEl = U.$id('nsName');
        if (nameEl) nameEl.focus();
        U.$id('nsCancel').onclick = S.closeDrawer;
        const submit = async () => {
          const name = String(U.$id('nsName').value || '').trim();
          const grade = U.$id('nsGrade').value || '';
          if (!name) { S.toast('先填个名字（可以是小名）', 'warn'); nameEl && nameEl.focus(); return; }
          const btn = U.$id('nsOk');
          if (btn) { btn.disabled = true; btn.textContent = '正在建…'; }
          try {
            const r = await H.createStudent({ name, grade });
            if (!r || r.ok === false) throw new Error((r && (r.error || r.out) || '工具拒绝').slice(0, 300));
            S.closeDrawer();
            M.applyState(r.state || await H.getState());
            M.student(name);            // 建完直接切到这孩子，省得用户再点一次
            S.toast('已建好：' + name + (grade ? '（' + grade + '）' : '') + ' —— 现在可以往里录题了', 'ok', 6000);
            S.render();
          } catch (e) {
            if (btn) { btn.disabled = false; btn.textContent = '建好了'; }
            S.toast('新建学生失败：' + ((e && e.message) || e), 'bad', 9000);
          }
        };
        U.$id('nsOk').onclick = submit;
        if (nameEl) nameEl.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } };
      },
    });
  };

  /* ================= 灯箱（裁图 ⇄ 原图 + 红框定位 + 问题上下文/就地办结） =================
     界面上只有两个看图概念（2026-10-15 用户定案）：**裁图** = 按题裁下的单题图；
     **原图** = 这道题所在的那一整页。
     item 字段：src 当前显示图 URL ｜ rel 裁图相对路径 ｜ orig 原图（整页）相对路径 ｜ origBox 归一化红框[x,y,w,h]
               ｜ origBy 溯源规则 ｜ title ｜ box 裁图像素红框[x,y,w,h]
               ｜ ★ 2026-11-03（批次 2 · 区域契约）：boxNorm 归一化红框[0~1] + imgW/imgH 登记时的显示宽高
                 —— 与 `box` **等价**（boxNorm×imgW === box），缺任一项即回落 `box`（见 lbFocusPx）
               ｜ chips HTML 徽章 ｜ q 问题正文 ｜ detail 补充 ｜ hint 怎么办指引 ｜ foot HTML 操作区 ｜ onMount(el) 绑事件
     语义铁律（2026-10-09）：🗂 只打开**整页**，绝不打裁图冒充原图；
     未定位到整页时按钮显式禁用并说明原因，不静默降级——「按钮写着原图、打开是特写」就是这次的坑。
     ⚠ 2026-11-01 下线「📥 原件」（origImport）。理由是全库实测，不是感觉：346 条 import 与 origPage
       **逐字节相同**（其中 114 条干脆指向同一个文件），内容不同的 0 条；而真正会不同的那种情况
       （库里那页被动过）根本写不进这个字段——_原卷台账.mjs:503 匹配失败时沿用上轮旧值。
       ⇒ 它对用户零信息量，还制造了「同一个界面，有的学生每张都有这颗按钮、有的学生一大半没有」的困惑
       （覆盖与否纯看台账旧记录，与功能无关）。
       数据层 `import` 字段与台账对账**照旧保留**（它是「这道题的原图从哪来」的登记字段），只是不再暴露到界面。 */
  let lb = null;
  const lbBase = p => String(p || '').split('/').pop();
  const lbCur = () => (lb ? lb.items[lb.idx] : null);
  S.lightbox = function (items, idx) {
    if (typeof items === 'string') items = [{ src: items }];
    idx = idx || 0;
    lb = { items, idx, scale: 1, ox: 0, oy: 0, drag: null, mode: 'crop' };
    const el = U.$id('lightbox'); el.hidden = false;
    el.innerHTML =
      '<div class="lb-hd"><b id="lbTitle"></b><span id="lbChips"></span><span class="x" id="lbNote"></span>' +
      '<div class="lb-tools">' +
      '<button class="iconbtn" id="lbMode" title="在「裁图」与「原图（整页）」之间切换（快捷键 P）">⇄ 原图</button>' +
      '<button class="iconbtn" id="lbFit" title="复位">⤢</button>' +
      '<button class="iconbtn" id="lbZoomOut" title="缩小">－</button>' +
      '<button class="iconbtn" id="lbZoomIn" title="放大（滚轮）">＋</button>' +
      '<button class="iconbtn" id="lbOpen" title="用系统程序打开原图（整页）">🗂 原图</button>' +
      '<button class="iconbtn" id="lbReveal" title="在文件夹中显示">📁 位置</button>' +
      '<button class="iconbtn" id="lbClose" title="关闭（Esc）">✕</button></div></div>' +
      '<div class="lb-src" id="lbSrc"></div>' +
      '<div class="lb-stage" id="lbStage"><div id="lbWrap" style="position:absolute;transform-origin:0 0"><img id="lbImg" alt=""><div class="lb-box" id="lbBox" hidden></div></div></div>' +
      '<div class="lb-ctx" id="lbCtx"></div>';
    U.$id('lbClose').onclick = S.closeLightbox;
    U.$id('lbFit').onclick = () => { lb.scale = 1; lb.ox = 0; lb.oy = 0; applyTf(); };
    U.$id('lbZoomIn').onclick = () => zoomAt(1.25);
    U.$id('lbZoomOut').onclick = () => zoomAt(0.8);
    U.$id('lbMode').onclick = () => S.lbToggleMode();
    U.$id('lbOpen').onclick = () => { const it = lbCur(); if (it && it.orig) H.openFile(it.orig); };
    U.$id('lbReveal').onclick = () => { const it = lbCur(); if (!it) return; H.reveal(lb.mode === 'orig' && it.orig ? it.orig : (it.rel || it.orig)); };
    /* ⚠ 2026-10-12（BUG-16·中）：原先这里是 `el.addEventListener('keydown', lbKey)`，
       而 el 是 index.html 里的**常驻节点** `#lightbox`，关闭只清 innerHTML（:447）
       ⇒ 每开一次灯箱就叠加一个监听器。实测开过 13 次后按一次 `→`，页码从 0 跳到 **13**；
       `P` 切图也会叠执行（按 13 次只反一次）。
       待办办结流每办结一条就自动开一次灯箱（pending.js:234），累积很快。
       现在：用 `onkeydown =`（赋值语义，同一节点只有一个）替代 addEventListener。 */
    el.onkeydown = lbKey;
    el.tabIndex = -1; el.focus();
    const stage = U.$id('lbStage');
    stage.addEventListener('wheel', e => { e.preventDefault(); zoomAt(e.deltaY < 0 ? 1.18 : 0.85, e.offsetX, e.offsetY); });
    stage.addEventListener('pointerdown', e => { lb.drag = { x: e.clientX - lb.ox, y: e.clientY - lb.oy }; stage.classList.add('grabbing'); stage.setPointerCapture(e.pointerId); });
    stage.addEventListener('pointermove', e => { if (!lb || !lb.drag) return; lb.ox = e.clientX - lb.drag.x; lb.oy = e.clientY - lb.drag.y; applyTf(); });
    stage.addEventListener('pointerup', () => { lb && (lb.drag = null); stage.classList.remove('grabbing'); });
    loadLb();
  };
  S.lbToggleMode = function () {
    const it = lbCur(); if (!it || !it.orig || it.orig === it.rel) return;
    lb.mode = lb.mode === 'orig' ? 'crop' : 'orig';
    loadLb();
  };
  S.lbMode = () => (lb ? lb.mode : null);
  S.lbState = () => (lb ? { idx: lb.idx, n: lb.items.length, mode: lb.mode } : null);
  function lbKey(e) {
    if (!lb) return;
    if (/TEXTAREA|INPUT/.test(e.target.tagName)) { if (e.key === 'Escape') e.target.blur(); return; }   // 正在写结论：方向键归文本，Esc 先退输入框
    if (e.key === 'Escape') S.closeLightbox();
    if (e.key === 'p' || e.key === 'P') { S.lbToggleMode(); return; }
    if (e.key === 'ArrowRight' && lb.idx < lb.items.length - 1) { lb.idx++; loadLb(); }
    if (e.key === 'ArrowLeft' && lb.idx > 0) { lb.idx--; loadLb(); }
  }
  function zoomAt(f, cx, cy) {
    const ns = U.clamp(lb.scale * f, 0.2, 12);
    if (cx != null) { lb.ox = cx - (cx - lb.ox) * (ns / lb.scale); lb.oy = cy - (cy - lb.oy) * (ns / lb.scale); }
    lb.scale = ns; applyTf();
  }
  function applyTf() { if (lb) U.$id('lbWrap').style.transform = 'translate(' + lb.ox + 'px,' + lb.oy + 'px) scale(' + lb.scale + ')'; }
  /* 归一化红框（台账口径 0~1）→ 当前图像素（灯箱口径源图像素），两套坐标只在 onload 时才凑齐 */
  const normToPx = (b, img) => (b && b.length === 4 ? [b[0] * img.naturalWidth, b[1] * img.naturalHeight, b[2] * img.naturalWidth, b[3] * img.naturalHeight] : null);
  /* ★ 2026-11-03（批次 2 · 区域契约，docs\区域契约.md）：灯箱统一坐标系。
     条目可带 `boxNorm`（0~1 归一化）+ `imgW/imgH`（登记该坐标时那张图的显示宽高）。
     给了就按它换算像素；契约要求这条路与旧 `box` 像素路**逐值等价**（boxNorm×imgW === box），
     所以两条路只在字段缺失时分叉 —— 缺 `boxNorm`/`imgW`/`imgH`（或给了 0、非数字）就走原 `box` 路，
     **不报错、不猜**：旧记录（磁盘旧值不迁移）只有像素 box，照样能开灯箱。
     整页（showOrig）走 `origBox`：它本来就是 0~1，基准是整页原图自身（naturalWidth），两条路都不动。 */
  function boxNormPx(b, w, h) {
    if (!(b && b.length === 4)) return null;
    if (!(w > 0) || !(h > 0)) return null;
    return [b[0] * w, b[1] * h, b[2] * w, b[3] * h];
  }
  function lbFocusPx(it, img, showOrig) {
    if (showOrig) return normToPx(it.origBox, img);
    return boxNormPx(it.boxNorm, it.imgW, it.imgH) || ((it.box && it.box.length === 4) ? it.box : null);
  }
  function loadLb() {
    const it = lb.items[lb.idx];
    const showOrig = lb.mode === 'orig' && !!it.orig;
    U.$id('lbTitle').textContent = it.title || '原卷';
    U.$id('lbChips').innerHTML = it.chips || '';
    U.$id('lbNote').textContent = lb.items.length > 1 ? (lb.idx + 1) + ' / ' + lb.items.length : '';
    /* 能打开什么就摆什么；打不开的说清为什么，禁装「原图」 */
    const canSwitch = !!it.orig && it.orig !== it.rel;
    const modeBtn = U.$id('lbMode');
    modeBtn.style.display = canSwitch ? '' : 'none';
    modeBtn.textContent = showOrig ? '⇄ 裁图' : '⇄ 原图';
    const openBtn = U.$id('lbOpen');
    openBtn.style.display = (it.rel || it.orig) ? '' : 'none';
    openBtn.disabled = !it.orig;
    openBtn.title = it.orig ? '用系统程序打开原图（整页）：' + it.orig : '这张卡还没定位到原图（台账标「未定位」），只能看裁图';
    U.$id('lbReveal').style.display = (it.rel || it.orig) ? '' : 'none';
    U.$id('lbSrc').innerHTML = showOrig
      ? '<span class="tag ok">原图（整页）</span><code>' + U.esc(it.orig) + '</code>' +
        (it.origBy ? '<span class="muted small">溯源：' + U.esc(it.origBy) + '</span>' : '') +
        (it.origBox ? '<span class="muted small">红框=这道题，已对准</span>' : '<span class="muted small">原图已定位，题目位置未登记（无红框）</span>')
      : ((it.rel ? '<span class="tag gray">裁图</span><code>' + U.esc(it.rel) + '</code>' : '') +
        (canSwitch ? '<span class="muted small">⇄ 原图（P）看这一刀是从哪一页裁的；要读清字就看裁图，它比整页同一位置大一倍</span>' : (it.orig ? '' : '<span class="tag warn">未定位到原图</span>')));
    /* 上下文面板：这条在问什么 → 就看这块图，绝不让用户对着图猜任务 */
    let ctx = '';
    if (it.q) ctx += '<div class="lb-q">' + U.esc(it.q) + '</div>';
    if (it.detail) ctx += '<div class="lb-d">' + U.esc(it.detail) + '</div>';
    if (it.hint) ctx += '<div class="lb-hint">🧭 ' + U.esc(it.hint) + '</div>';
    /* ★ 2026-11-04（外部复核实测 N1 附带）：`it.cap` 修前**未转义**原样进 innerHTML。
       现状全仓无生产者（死字段），但灯箱是通用汇点 —— 谁明天往 items 里塞一条带
       动态文本的 cap 就是同一个坑（本仓已栽过 paper.js/review.js 两族"漏一处"）。
       防御性收口：cap 与 q/detail/hint 同走 U.esc；需要富文本的调用方继续用 foot（受信）。 */
    if (it.cap) ctx += '<div class="lb-d">' + U.esc(String(it.cap)) + '</div>';
    const ctxEl = U.$id('lbCtx');
    ctxEl.innerHTML = ctx || (it.foot ? '' : '<div class="lb-d muted">对照红框区域查看</div>');
    if (it.foot) ctxEl.innerHTML += '<div class="lb-foot" id="lbFoot">' + it.foot + '</div>';
    ctxEl.scrollTop = 0;
    if (it.onMount) it.onMount(ctxEl);
    const img = U.$id('lbImg');
    img.onload = () => {
      if (!lb) return;
      const stage = U.$id('lbStage'), r = stage.getBoundingClientRect();
      const fit = Math.min((r.width - 40) / img.naturalWidth, (r.height - 40) / img.naturalHeight, 1.4);
      lb.scale = fit;
      let focus = lbFocusPx(it, img, showOrig);   // 两条坐标路统一在 lbFocusPx 里（契约 §6）
      if (focus) {
        const bw = Math.max(1, focus[2]), bh = Math.max(1, focus[3]);
        lb.scale = U.clamp(Math.min(r.width * 0.8 / bw, r.height * 0.8 / bh), 0.3, 10);
        const bx = focus[0] + bw / 2, by = focus[1] + bh / 2;
        lb.ox = r.width / 2 - bx * lb.scale; lb.oy = r.height / 2 - by * lb.scale;
      } else { lb.ox = (r.width - img.naturalWidth * lb.scale) / 2; lb.oy = (r.height - img.naturalHeight * lb.scale) / 2; }
      const bx = U.$id('lbBox');
      if (focus) { bx.hidden = false; bx.style.left = focus[0] + 'px'; bx.style.top = focus[1] + 'px'; bx.style.width = Math.max(10, focus[2]) + 'px'; bx.style.height = Math.max(10, focus[3]) + 'px'; }
      else bx.hidden = true;
      applyTf();
    };
    img.src = showOrig ? H.asset(it.orig) : it.src;
  }

  S.closeLightbox = function () { lb = null; U.$id('lightbox').hidden = true; U.$id('lightbox').innerHTML = ''; };
  S.lbIndex = () => (lb ? lb.idx : 0);
  /* ★ 2026-11-03（批次 4「原图并排 + 区域高亮」）：把"区域 → 像素框"的换算**外供一份**。
     唯一实现**仍在本文件**（`normToPx` / `boxNormPx`）—— `pending.js` 的并排视图调它，
     绝不在那边另写一套（两份换算必然漂移，本仓 L-286 家族记过账）。
     入参：区域对象 `{x,y,w,h}`（0~1 归一化，基准是**该区域自己那张页**）＋**已加载完的 <img>**
     （要 naturalWidth/naturalHeight，所以必须在 load 之后调）。读不出尺寸/字段非法 ⇒ null（调用方给具体原因）。
     ⚠ 位置刻意放在 `loadLb()` **之后**：`tests\neg-pack-ui-wiring.cjs` 按锚点切
     `'const normToPx =' … 'function loadLb()'` 这段去 eval，往外供区里塞东西会让那段切片多出对 `S` 的引用
     （实测：`S is not defined`，整轮 quick 红）。外供 API 与别的 `S.*` 放一起，既合语法也保住老用例的窗口。 */
  S.regionPx = function (region, img) {
    if (!region || !img || !img.naturalWidth || !img.naturalHeight) return null;
    const b = [region.x, region.y, region.w, region.h];
    if (!b.every((v) => typeof v === 'number' && isFinite(v))) return null;
    return normToPx(b, img);
  };
  /* 角色 → CSS 类（错误位置/公共条件/配图；未知角色不许当"错误位置"渲染，给 r-other） */
  S.roleClass = function (role) {
    return role === '错误位置' ? 'r-err' : role === '公共条件' ? 'r-cond' : role === '配图' ? 'r-fig' : 'r-other';
  };

  /* ================= 命令面板 ================= */
  S.palette = function (q0) {
    const wrap = U.$id('paletteWrap');
    if (wrap.hidden) {
      paletteReturnFocus = document.activeElement;
      const app = U.$id('app');
      paletteInertTargets = (app && app.children ? [...app.children] : []).filter(el => el.id !== 'paletteWrap').map(el => [el, el.inert]);
      paletteInertTargets.forEach(([el]) => { el.inert = true; });
    }
    wrap.hidden = false;
    const input = U.$id('paletteInput'), list = U.$id('paletteList');
    input.setAttribute('aria-expanded', 'true');
    input.value = q0 || '';
    input.focus();
    const close = U.$id('paletteClose'); if (close) close.onclick = S.closePalette;
    const cmds = [
      { t: '→ 今日总览', run: () => S.route('dash') }, { t: '→ 开始复习', run: () => S.route('review') },
      { t: '→ 题库浏览', run: () => S.route('bank') }, { t: '→ 组卷打印', run: () => S.route('paper') },
      { t: '→ 待办工作台', run: () => S.route('pending') }, { t: '→ 统计分析', run: () => S.route('stats') },
      { t: '→ 录题（整理错题照片）', run: () => S.route('ingest') }, { t: '→ 经验包（方法卡）', run: () => S.route('packs') },
      { t: '🎨 切换深浅主题', run: () => S.toggleTheme() },
      { t: '⟳ 重刷数据（只读重进）', run: () => S.reload() },
      { t: '🔧 全量重建（重跑生成器，慢）', run: () => S.regen() },
      { t: '📤 导出待办办结包', run: () => CTB.views.pending.exportPkg && CTB.views.pending.exportPkg() },
      { t: '❔ 帮助与快捷键', run: () => S.help() },
    ];
    if (H.mode === 'shell') cmds.push({ t: '⏻ 退出拾光小册', run: () => H.quit() });
    function draw() {
      const q = input.value.trim();
      let html = '';
      if (q.startsWith('>')) {
        const hits = cmds.filter(c => U.fuzzy(q.slice(1), c.t) >= 0 || !q.slice(1).trim());
        html = '<div class="p-sect">命令</div>' + hits.map((c, i) => '<div class="p-item' + (i === 0 ? ' on' : '') + '" data-i="' + cmds.indexOf(c) + '"><span>⌘</span><b>' + U.esc(c.t) + '</b></div>').join('');
      } else {
        const cs = cmds.filter(c => U.fuzzy(q, c.t) >= 0);
        if (q) {
          const cards = M.search(q, 12);
          html = '<div class="p-sect">题目（' + cards.length + '）</div>' + cards.map(x =>
            '<div class="p-item" data-card="' + U.esc(x.key) + '"><span style="color:' + U.sjColor(x.subject) + '">●</span><b>' + U.esc(x.card.id) + '</b><span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + U.esc(x.card.question) + '</span><span class="p-x">' + U.esc(x.kid + '·' + x.subject) + '</span></div>').join('');
          html += '<div class="p-sect">命令</div>' + cs.slice(0, 6).map(c => '<div class="p-item" data-i="' + cmds.indexOf(c) + '"><span>⌘</span><b>' + U.esc(c.t) + '</b></div>').join('');
        } else {
          html = '<div class="p-sect">导航与命令</div>' + cmds.map(c => '<div class="p-item" data-i="' + cmds.indexOf(c) + '"><span>⌘</span><b>' + U.esc(c.t) + '</b></div>').join('') +
            '<div class="p-sect">提示</div><div class="p-item muted" style="cursor:default">直接输入题干/知识点关键字搜题；&gt; 前缀只跑命令</div>';
        }
      }
      list.innerHTML = html || '<div class="p-sect">无匹配</div>';
      const options = [...list.querySelectorAll('.p-item[data-i],.p-item[data-card]')];
      options.forEach((el, i) => {
        el.id = 'paletteOption' + i;
        el.setAttribute('role', 'option');
        el.setAttribute('aria-selected', String(el.classList.contains('on')));
        el.tabIndex = -1;
      });
      list.querySelectorAll('.p-item[data-i]').forEach(el => el.onclick = () => { const c = cmds[+el.dataset.i]; S.closePalette(); c && c.run(); });
      list.querySelectorAll('.p-item[data-card]').forEach(el => el.onclick = () => { S.closePalette(); S.route('bank', { openKey: el.dataset.card }); });
      /* F-51：`draw()` 原来只在 `>` 命令分支给第一项加 `.on`，非 `>` 分支不加 ⇒
         onkeydown 里 `list.querySelector('.p-item.on')` 为 null ⇒ **打开面板直接按 Enter 没反应**。
         统一在 draw() 末尾给首个可选项补 `.on`。 */
      const first = list.querySelector('.p-item[data-i], .p-item[data-card]');
      if (first && !list.querySelector('.p-item.on')) first.classList.add('on');
      const active = list.querySelector('.p-item.on[data-i],.p-item.on[data-card]');
      options.forEach(el => el.setAttribute('aria-selected', String(el === active)));
      if (active) input.setAttribute('aria-activedescendant', active.id);
      else input.removeAttribute('aria-activedescendant');
      const status = U.$id('paletteStatus');
      if (status) status.textContent = options.length
        ? '找到 ' + options.length + ' 项' + (active ? '，当前选中：' + active.textContent.trim() : '')
        : (q ? '没有匹配结果' : '没有可用命令');
    }
    input.oninput = draw;
    input.onkeydown = e => {
      if (e.isComposing) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); S.closePalette(); return; }
      const items = [...list.querySelectorAll('.p-item[data-i],.p-item[data-card]')];
      const on = list.querySelector('.p-item.on');
      let i = items.indexOf(on);
      if (e.key === 'Enter') { if (on) { e.preventDefault(); on.click(); } return; }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      if (!items.length) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); i = Math.min(items.length - 1, i + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); i = Math.max(0, i - 1); }
      items.forEach(el => el.classList.remove('on'));
      if (items[i]) {
        items[i].classList.add('on');
        items[i].setAttribute('aria-selected', 'true');
        items.forEach(el => { if (el !== items[i]) el.setAttribute('aria-selected', 'false'); });
        input.setAttribute('aria-activedescendant', items[i].id);
        const status = U.$id('paletteStatus'); if (status) status.textContent = '找到 ' + items.length + ' 项，当前选中：' + items[i].textContent.trim();
        items[i].scrollIntoView({ block: 'nearest' });
      }
    };
    U.$id('paletteMask').onclick = S.closePalette;
    draw();
  };
  S.closePalette = function () {
    const wrap = U.$id('paletteWrap');
    if (!wrap || wrap.hidden) return;
    wrap.hidden = true;
    const input = U.$id('paletteInput'); if (input) { input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); }
    paletteInertTargets.forEach(([el, wasInert]) => { if (el) el.inert = wasInert; });
    paletteInertTargets = [];
    const ret = paletteReturnFocus; paletteReturnFocus = null;
    const target = (ret && ret.isConnected !== false ? ret : ret && ret.id ? U.$id(ret.id) : null) || U.$id('btnPalette') || U.$id('view');
    if (target && !target.disabled && target.focus) target.focus({ preventScroll: true });
  };

  /* ================= 帮助 ================= */
  S.help = function () {
    S.drawer({
      title: '使用帮助与快捷键',
      body: '<div class="mdv" style="font-size:13.8px">' +
        '<h3 style="margin-top:0">常用流程</h3><ol>' +
        '<li><b>开始使用：</b>先新建学生，再到「录题」放入照片并生成任务包。</li>' +
        '<li><b>屏幕复习：</b>选好题源后开始，先独立做题，再翻答案并如实判分，结束后保存本次复习。</li>' +
        '<li><b>组卷打印：</b>在题库把题选入试卷，回到组卷预览；保存后可在台账录入对错。</li>' +
        '<li><b>记录疑问：</b>到待办工作台记下问题，补充结论后确认办结。</li>' +
        '</ol><p>「选入试卷」只把题加入本机的临时选题列表；预览不等于保存，保存试卷后才能回看和录入对错。</p>' +
        '<h3 style="margin-top:0">键盘</h3><table class="tbl"><tbody>' +
        '<tr><td><kbd>Ctrl</kbd><kbd>K</kbd></td><td>命令面板：搜题 / 跳页 / 执行命令</td></tr>' +
        '<tr><td><kbd>1</kbd><kbd>2</kbd><kbd>3</kbd>（复习中）</td><td>判定：对 / 半对 / 错（空格=翻开答案）</td></tr>' +
        '<tr><td><kbd>←</kbd><kbd>→</kbd>（灯箱内）</td><td>多图翻页；滚轮缩放、拖拽平移</td></tr>' +
        '<tr><td><kbd>Esc</kbd></td><td>关闭抽屉/灯箱/面板</td></tr>' +
        '<tr><td><kbd>?</kbd></td><td>本页</td></tr>' +
        '</tbody></table>' +
        '<h3>数据与离线使用</h3><ul>' +
        '<li>数据保存在本机。桌面版可保存学习记录；浏览器模式可查看和模拟练习，判分不会写入记录。</li>' +
        '<li>试卷与答案册分别打印，答案册供家长批改使用。</li>' +
        '<li>深浅主题可从右上角切换；按 <kbd>Ctrl</kbd><kbd>K</kbd> 可搜索题目或打开功能。</li>' +
        '</ul></div>',
    });
  };

  /* ================= 全局快捷键 ================= */
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      if (!U.$id('paletteWrap').hidden) return S.closePalette();
      if (!U.$id('lightbox').hidden) return S.closeLightbox();
      if (!U.$id('drawerWrap').hidden) return S.closeDrawer();
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); if (U.$id('paletteWrap').hidden) S.palette(); else S.closePalette(); return; }
    if (e.key === 'Tab' && !U.$id('paletteWrap').hidden) {
      const dialog = U.$id('paletteDialog');
      const focusable = [...dialog.querySelectorAll('button:not([disabled]),input:not([disabled])')].filter(x => x.getClientRects().length);
      const first = focusable[0], last = focusable[focusable.length - 1];
      if (!first) { e.preventDefault(); dialog.focus(); }
      else if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || document.activeElement === dialog)) { e.preventDefault(); first.focus(); }
      return;
    }
    if (e.key === 'Tab' && !U.$id('drawerWrap').hidden) {
      const dialog = U.$id('drawer');
      const focusable = dialog.querySelectorAll ? [...dialog.querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href],[tabindex="0"]')].filter(x => x.getClientRects().length) : [];
      const first = focusable[0], last = focusable[focusable.length - 1];
      if (!first) { e.preventDefault(); dialog.focus(); }
      else if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || document.activeElement === dialog)) { e.preventDefault(); first.focus(); }
      return;
    }
    if (!U.$id('paletteWrap').hidden) return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    if (e.target && (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || e.target.isContentEditable)) return;
    if (!U.$id('paletteWrap').hidden || !U.$id('lightbox').hidden) return;
    if (!U.$id('drawerWrap').hidden) return;
    if (e.key === '?') { S.help(); return; }
    /* B 在正在做题时属于「重新遮住答案」，交给 review 的局部键盘处理。 */
    if (route === 'review' && M.session && !M.sessionDone() && e.key.toLowerCase() === 'b') return;
    const map = { d: 'dash', r: 'review', b: 'bank', p: 'paper', t: 'pending', s: 'stats' };
    if (map[e.key.toLowerCase()]) S.route(map[e.key.toLowerCase()]);
  });

  /* ================= 挂载 ================= */
  S.mount = function () {
    const savedTheme = U.lsGet('ctb2.theme', null) || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    S.applyTheme(savedTheme);
    S.applyKidMode(S.kidMode());          // ★ 批次 3 / UX-11：孩子模式随上次选择恢复（只读 localStorage）
    if (U.lsGet('ctb2.side', 'full') === 'mini') document.documentElement.dataset.side = 'mini';
    const h = (location.hash || '#dash').slice(1);
    route = CTB.views[h] ? h : 'dash';
    document.addEventListener('click', e => {           // 站内 a[data-go] 委托
      const a = e.target.closest && e.target.closest('[data-go]');
      if (a) { e.preventDefault(); S.route(a.dataset.go); }
    });
    S.render();
    /* 固定状态条可能因字号或窄窗换行，粘底操作条跟随其真实高度留出位置。 */
    if (typeof ResizeObserver === 'function') {
      const bar = U.$id('statusbar');
      const observer = new ResizeObserver(entries => {
        const entry = entries[0];
        if (!entry) return;
        const height = entry.target.getBoundingClientRect().height;
        if (height > 0) document.documentElement.style.setProperty('--status-h', Math.ceil(height) + 'px');
      });
      if (bar) observer.observe(bar);
    }
  };
})();
