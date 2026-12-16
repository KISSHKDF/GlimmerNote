/* 错题本 2.0 · 待办工作台（v2.0b「页内办结」体验的重构版：按「问谁」分区 + 证据图定位 + 直连落库 + 办结包导出兜底）
   2.0.0-rc.2：点证据图进入「带问题上下文的灯箱办结流」——图上看红框，图下看这条在问什么、怎么判、就地写结论办结，办完自动跳下一条 */
(function () {
  const U = CTB.util, M = CTB.model, H = CTB.host, S = CTB.shell;
  const V = CTB.views.pending = {};
  let askFilter = '全部', kindFilter = '全部', showDone = false;
  let viewList = [];      // 当前筛选+排序后的展示列表（灯箱画廊与列表同序）

  const isGlobal = p => !String(p.student || '').trim() && (p.askWho === '系统' || p.kind === '系统维护');
  function scopeItems(items) {
    return M.pendingInScope(items);
  }

  /* ★ 2026-11-05：顶栏也要报欠账 —— 只看「未办结 N 条」会让人以为一切正常，
     而真相是「回了但没人执行」的条目堆在另一个看不见的抽屉里。 */
  V.sub = () => {
    const n = scopeItems(M.pendingOpen()).length;
    const owes = owesList().length;
    return '范围：' + M.student() + ' · 未办结 ' + n + ' 条' + (owes ? '（欠账 ' + owes + ' 条待执行）' : '') + (showDone ? '（含已办结展示）' : '');
  };

  V.render = function (el) {
    const open = scopeItems(M.pendingOpen());
    const byAsk = Object.fromEntries(M.ASK_ORDER.map(a => [a, open.filter(p => p.askWho === a)]));
    const sp = (M.state && M.state.pending) || {};
    const scopeIds = new Set(open.concat(scopeItems(M.pendingDone())).map(p => p.id));
    const noQref = new Set((sp.noQref || []).filter(id => scopeIds.has(id))), noBox = new Set((sp.noBox || []).filter(id => scopeIds.has(id)));
    const dupId = (sp.dupId || []).filter(d => scopeIds.has(d.id));
    const items = items4view(open);

    el.innerHTML =
      '<div class="askbar">' + M.ASK_ORDER.map(a =>
        '<button type="button" class="askstat' + (askFilter === a ? ' on' : '') + (byAsk[a].length >= 5 ? ' stuck' : '') + '" style="text-align:left;font:inherit;color:inherit" aria-pressed="' + (askFilter === a) + '" data-ask="' + a + '">' +
        '<b class="num">' + M.ASK_IC[a] + ' ' + byAsk[a].length + '</b><i>问' + a + ' · ' + U.esc(M.ASK_HINT[a]) + '</i></button>').join('') +
      '<button type="button" class="askstat' + (askFilter === '全部' ? ' on' : '') + '" style="text-align:left;font:inherit;color:inherit" aria-pressed="' + (askFilter === '全部') + '" data-ask="全部"><b class="num">Σ ' + open.length + '</b><i>全部 · 积压≥5 的区域标红</i></button>' +
      '</div>' +

      '<div class="row" style="margin-bottom:12px">' +
      '<div class="chips" id="pdKinds">' + ['全部'].concat(M.KINDS).map(k => '<button type="button" class="chip' + (k === kindFilter ? ' on' : '') + '" aria-pressed="' + (k === kindFilter) + '" data-v="' + U.esc(k) + '">' + U.esc(k) + '</button>').join('') + '</div>' +
      '<span class="tb-sp"></span>' +
      '<label class="opt-item small"><input type="checkbox" id="pdDone"' + (showDone ? ' checked' : '') + '> 显示已办结</label>' +
      '<button class="btn sm" id="pdExport">📤 导出办结包</button>' +
      '<button class="btn sm" id="pdAdd">＋ 记一条新待办</button>' +
      '</div>' +

      ((noQref.size || noBox.size) ? '<div class="pp-note" style="margin-bottom:12px">⚠ 数据完备性：缺题号 ' + noQref.size + ' 条、缺红框 ' + noBox.size + ' 条（题号与证据图是必有字段；可让 agent 跑 <code>定位 --auto</code> 补齐）</div>' : '') +
      /* ★ 2026-11-05（用户报障「没人看、没人懂」）：把「回了但没人执行」的欠账**摆到台面上**。
         此前这条信息只存在于门禁的 stdout 里，界面上完全看不见 ⇒ 用户以为回话没被记下，
         或以为记下了就等于办完了。现在它是一条常驻横幅，条数与 id 都写清楚。 */
      owesBanner() +
      /* 2026-10-21：编号重号必须在工作台显式报红。重号时「确认办结」会打到另一条（多为已作废那条），
         表现是"点了没反应/办完还在"，而界面还给绿灯——这条横幅就是让那种静默失效无处藏。 */
      (dupId.length ? '<div class="pp-note bad" style="margin-bottom:12px">⛔ 台账编号重号 ' + dupId.map(d => U.esc(d.id) + '×' + d.count).join('、') + '：同一编号有多条，办结可能落到另一条上（办完不消失）。请让 agent 给拆出来的新条目重新取号。</div>' : '') +
      '<div id="pdList"></div>';

    el.querySelectorAll('[data-ask]').forEach(a => a.onclick = () => { askFilter = a.dataset.ask; S.render(); });
    el.querySelectorAll('#pdKinds .chip').forEach(c => c.onclick = () => { kindFilter = c.dataset.v; S.render(); });
    U.$id('pdDone').onchange = e => { showDone = e.target.checked; S.render(); };
    U.$id('pdExport').onclick = V.exportPkg;
    U.$id('pdAdd').onclick = addDialog;

    const box = U.$id('pdList');
    viewList = items;
    box.innerHTML = items.length ? items.map(p => itemHtml(p, noQref, noBox)).join('')
      : '<div class="card"><div class="empty ready"><div class="e-ic">🧹</div><b>这个分区干净了</b>' +
      '<div class="e-sub">' + (open.length ? '换个「问谁」筛选，还有 ' + open.length + ' 条在其它分区。' : '没有挂起的疑问。新拿不准的问题随时记进来，办结后自动留痕。') + '</div>' +
      '<div class="e-act"><a class="btn sm" data-go="bank">去题库挑几条 →</a></div></div></div>';
    bind(box);
    const p = S.routeParam();
    if (p && p.anchor) {
      /* ⚠ 2026-12-01（C3-1）：`anchor:'new'` 是**「打开新建表单」**的语义，不是滚动锚点。
         此前这里只有滚动逻辑（`U.$id(p.anchor)` 找列表里的条目 id）⇒ `anchor:'new'` 找不到任何
         元素 ⇒ 什么都不发生 ⇒ 首页那个 `addPend` 动作（现在有了「＋ 记一条」按钮）点了没反应。
         现在：`anchor:'new'` 直接打开「＋ 记一条新待办」表单（与工具栏「pdAdd」按钮同一条路）。 */
      if (p.anchor === 'new') {
        addDialog();
        S.route('pending'); // 清 param
      } else {
        const t = U.$id(p.anchor);
        if (t) { t.scrollIntoView({ block: 'center' }); t.classList.add('anchor'); setTimeout(() => t.classList.remove('anchor'), 1800); }
        S.route('pending'); // 清 param
      }
    }
  };

  function items4view(open) {
    let items = askFilter === '全部' ? open.slice() : (open.filter(i => i.askWho === askFilter));
    if (kindFilter !== '全部') items = items.filter(i => i.kind === kindFilter);
    if (showDone) {
      /* F-37：已办结此前按「挂起天数」混排进未办结里，且 `slice(-40)` 依赖台账尾部顺序（列表不稳定）。
         现在：未办结在前、已办结在后按 resolvedAt 倒序，两段各自稳定。
         ★ 2026-11-05：已办结条目改从 `M.pendingDone()` 取（状态包的 `doneItems`）——
         此前它们压根不在 `items` 里，「显示已办结」勾了也是空的（用户报障「没人看、没人懂」）。 */
      const done = scopeItems(M.pendingDone()).filter(p => kindFilter === '全部' || p.kind === kindFilter)
        .sort((a, b) => String(b.resolvedAt || '').localeCompare(String(a.resolvedAt || ''))).slice(0, 40);
      const staleness = x => U.diffDays(x.raisedAt || '2026-01-01', U.today());
      const openSorted = items.slice().sort((a, b) => (staleness(b) || 0) - (staleness(a) || 0));
      const doneSorted = done.slice().sort((a, b) => String(b.resolvedAt || '').localeCompare(String(a.resolvedAt || '')));
      if (askFilter !== '全部') return openSorted;      // 已办结不参与「问谁」分区（分区是未办结的工作面）
      return openSorted.concat(doneSorted);
    }
    const staleness = x => U.diffDays(x.raisedAt || '2026-01-01', U.today());
    return items.sort((a, b) => (staleness(b) || 0) - (staleness(a) || 0));
  }

  function itemHtml(p, noQref, noBox) {
    const stale = U.diffDays(p.raisedAt || U.today(), U.today());
    const done = p.status && p.status !== '未确认';
    const redBar = noQref.has(p.id) ? '<span class="tag bad" title="门禁口径：缺题号">缺题号</span>' : '';
    /* ★ 2026-11-05（用户报障「没人看、没人懂」）：已办结条目要**明确说清你的回话有没有被执行**。
       `closed=false` = 你回答了，但没人补判定/处置（欠账）—— 这正是此前"问了白问"的真相，
       界面必须把它显式喊出来，不许再让"办结"看起来像"办完"。 */
    const owes = done && p.closed === false;
    /* ★ 2026-11-26：标出**派生条目**（红字异议）。为什么要有这个标记：
       派生条目虽然**渲染**了证据图（evBlock 的 derived 分支），但**不进灯箱画廊**
       （buildGallery 的 `!p.derived`）⇒ 点它的图只会弹一句 toast，灯箱打不开。
       ⇒ 标记出来，别的消费方（测试、将来的脚本）就能按同一口径判断"这条能不能进灯箱"。 */
    return '<div class="pd-item' + (owes ? ' owes' : '') + '" id="pd-' + U.esc(p.id) + '"' +
      (p.derived ? ' data-derived="1"' : '') + (isGlobal(p) ? ' data-global="1"' : '') + '>' +
      '<div class="pd-top"><span class="tag ' + (done ? 'gray' : stale == null || stale >= 3 ? 'bad' : 'warn') + '">' + U.esc(p.id) + '</span>' +
      '<span class="tag gray">' + U.esc(p.kind || '') + '</span>' +
      '<span class="tag info">' + (M.ASK_IC[p.askWho] || '') + ' 问' + U.esc(p.askWho || '') + '</span>' +
      '<span class="small num muted">' + U.esc(isGlobal(p) ? '全局系统项' : (p.student || '未分配学生')) + (p.subject ? '·' + U.esc(p.subject) : '') + (p.cardId ? ' · ' + U.esc(p.cardId) : '') + '</span>' +
      '<span class="small muted">' + U.esc(p.raisedAt || '') + ' · 挂起 ' + U.daysText(stale) + '</span>' + redBar +
      (p.qRef ? '<span class="tag ok">' + U.esc(p.qRef) + '</span>' : '') +
      (done ? '<span class="tag ' + (p.status === '已确认' ? 'ok' : '') + '" style="margin-left:auto">' + U.esc(p.status) + '</span>' : '') +
      '</div>' +
      '<div class="pd-q">' + U.esc(p.question || '') + '</div>' +
      (p.detail ? '<div class="pd-x">' + U.esc(p.detail) + '</div>' : '') +
      (p.source ? '<div class="small muted" style="margin-top:6px">来源：' + U.esc(p.source) + (p.evidenceNote ? ' · ' + U.esc(p.evidenceNote) : '') + '</div>' : '') +
      (done ? doneBlock(p, owes) : '') +
      evBlock(p) +
      pairBlock(p) +
      reviewBlock(p) +
      /* ★ 2026-11-14（异议桥）：派生条目没有台账行，办结/作废必然落库失败 ——
         不渲染那两个按钮，换成裁决指引（裁决落库后条目随状态包重建自动消失）。 */
      (p.derived ? derivedFoot(p) :
      (done ? '' :
        '<div class="pd-note"><textarea data-ans="' + U.esc(p.id) + '" placeholder="结论/答案（办结必填，作废必写理由）：孩子口述了什么 / 放大原卷看到了什么 / 老师怎么答…" rows="2"></textarea></div>' +
        '<div class="pd-foot">' +
        '<button class="btn sm ok" data-solve="' + U.esc(p.id) + '">✓ 确认办结</button>' +
        '<button class="btn sm danger" data-void="' + U.esc(p.id) + '">🗑 作废</button>' +
        '<button class="btn sm ghost" data-copy="' + U.esc(p.id) + '">📋 复制为本地结论（导出办结包再同步）</button>' +
        (p.cardId && /\w/.test(p.cardId) ? '<button class="btn sm ghost" data-card="' + U.esc(p.student) + '|' + U.esc(p.cardId) + '">🔍 去关联卡</button>' : '') +
        '<span class="localflag small" data-flag="' + U.esc(p.id) + '"></span></div>')) +
      '</div>';
  }

  /* ---------- 派生条目的操作条（2026-11-14 异议桥 → 2026-11-29 补裁决入口）----------
     裁决是唯一出口（_标记复习.mjs 异议裁决）。
     ★ 2026-11-29（用户报障原话：「是需要我作为用户来裁决吗？可是我连选择或者填入意见的地方都没有啊」）：
       原实现只给「去关联卡」+ 一行"裁决命令在详情里" ⇒ **界面上没有任何裁决入口**：
       没有方向选择、没有依据输入框、没有提交按钮 ⇒ 用户只能去命令行手敲命令。
       现在：**界面上直接裁决** —— 两个方向的按钮（官方答案 / 红字参考）+ 依据输入框。
       为什么不给「确认办结/作废」按钮：它们写的是 _待确认.json（真源），
       而派生条目在台账里没有行 ⇒ 必失败（这条约束保持不变）。 */
  function derivedFoot(p) {
    return '<div class="pd-foot" data-cf="' + U.esc(p.id) + '">' +
      '<div class="pd-note"><textarea data-cfnote="' + U.esc(p.id) + '" placeholder="裁决依据（必填）：独立解法的关键步骤 / 官方答案页出处 —— 例：独立复算得 x=8，与官方答案页一致" rows="2"></textarea></div>' +
      '<div class="pd-foot">' +
      '<button class="btn sm ok" data-cfsolve="官方答案" data-cf="' + U.esc(p.id) + '">✓ 保留采用答案（官方答案）</button>' +
      '<button class="btn sm warn" data-cfsolve="红字参考" data-cf="' + U.esc(p.id) + '">📝 只把红字记为参考</button>' +
      (p.cardId && /\w/.test(p.cardId) ? '<button class="btn sm ghost" data-card="' + U.esc(p.student) + '|' + U.esc(p.cardId) + '">🔍 去关联卡</button>' : '') +
      '<span class="small muted" style="flex:1">裁决后本条自动消失。红字**只能作参考**，不作定案标准（卷面红字绝大部分不是老师批的）。</span>' +
      '</div></div>';
  }

  /* ---------- 「回了但没人执行」欠账横幅（2026-11-05）----------
     判据：已办结（status≠未确认）但 `closed !== true`（判定或处置缺一）⇒ 欠账。
     数据源：状态包的 `doneItems`（`门禁 --json` 新增）。 */
  function owesList() {
    return scopeItems(M.pendingDone()).filter(p => p.status !== '已作废' && p.closed !== true);
  }
  function owesBanner() {
    const list = owesList();
    if (!list.length) return '';
    const ids = list.map(p => p.id);
    const show = ids.slice(0, 12).join('、');
    return '<div class="pp-note bad owes-banner" style="margin-bottom:12px">' +
      '⛔ <b>有 ' + list.length + ' 条待办：你回答过了，但没人把它执行完</b>' +
      '（判定「对/错/无法判定」与处置「建卡/撤卡/核销」缺一或全缺）。' +
      '<br>这些回答已经原样存在台账里，没有丢；但<b>结论落了库 ≠ 回话生效</b>。' +
      '<br>受影响：' + U.esc(show) + (ids.length > 12 ? ' 等' : '') +
      '<br>修法：让 agent 接手补这两步（说一句「把待办欠账清掉」即可）；' +
      '或勾选「显示已办结」逐条看你的原话与执行状态。' +
      '</div>';
  }

  /* ---------- 已办结条目：你的回话 + 它有没有被执行（2026-11-05）---------- */
  function doneBlock(p, owes) {
    let h = '<div class="ans" style="margin-top:8px"><b>你的回答：</b>' + U.esc(p.answer || '（空）');
    if (p.resolvedAt) h += '　<span class="small muted">· ' + U.esc(p.resolvedAt) + '</span>';
    h += '</div>';
    if (owes) {
      /* 欠账：回话落了库，但判定/处置没人补 ⇒ 明说，不许让"办结"看着像"办完"。 */
      h += '<div class="pd-owes">⚠ <b>这条还没被执行</b>：你的回答已存进台账，但' +
        '「判定」（把回答翻成 对/错/无法判定）与「处置」（该建卡还是该撤卡）还没人做。' +
        '<br>需要 agent 接手补这两步 —— 说一声「把待办欠账清掉」即可。' +
        (p.verdict ? '（判定已有，缺处置）' : (p.disposition ? '（处置已有，缺判定）' : '（两步都缺）')) +
        '</div>';
      return h;
    }
    const vd = p.verdict ? U.esc(p.verdict) : '';
    const dp = p.disposition ? U.esc(p.disposition) : '';
    if (vd || dp) {
      h += '<div class="ans" style="margin-top:6px"><b>已按你的口径执行：</b>' +
        (vd ? '判定 <b>' + vd + '</b>' : '') +
        (vd && dp ? '　→　' : '') +
        (dp ? '处置 <b>' + dp + '</b>' : '') +
        '</div>';
      if (p.verdictNote) h += '<div class="small muted" style="margin-top:4px">判定依据：' + U.esc(p.verdictNote) + '</div>';
      if (p.dispositionNote) h += '<div class="small muted" style="margin-top:4px">处置说明：' + U.esc(p.dispositionNote) + '</div>';
    }
    return h;
  }

  /* ---------- 证据图：坏了要喊出来，不许静默破图（v2.5，2026-10-10） ----------
     起因：用户看到 T086 待办里只有一张加载失败的破图 + 点不动的「打开原图」，
     报「这个待办有问题，没有图形链接」。根因是台账里那条 evidence 写成了通配符路径
     （P0034-＊/原卷截图.jpg，文件永远不存在），而界面只会干等 <img> 加载失败。
     现在三重防线：① 状态包带 evidenceOk=false 时直接渲染红块，根本不发那个请求；
                  ② 加载途中失败 onerror 兜底，把破图换成可读的红块（含路径与补图命令）；
                  ③ 图不可用时不给「打开原图」死按钮——那按钮点了只会静默失败。 */
  function evMissHtml(p, why) {
    return '<div class="pd-evmiss">' +
      '⚠ <b>证据图不可用</b>（' + U.esc(why) + '）：<code>' + U.esc(p.evidence || '（空）') + '</code>' +
      '<br>补法：<code>node _待确认.mjs 定位 --id ' + U.esc(p.id) + ' --evidence "九年级/&lt;学科&gt;/&lt;卡目录&gt;/原卷截图.jpg" --box "x,y,w,h"</code>' +
      '<br>全库自查：<code>node _待确认.mjs 证据</code></div>';
  }
  function evBlock(p) {
    /* ★ 2026-11-14（异议桥）：派生条目缺图不渲染"补图"红块 —— 那条 `定位` 命令写的是 T 台账，
       对没有台账行的派生条目必然失败；图随"去关联卡"看即可。 */
    if (p.derived) {
      if (p.evidence && p.evidenceOk !== false) {
        return '<div class="pd-img">' +
          '<img loading="lazy" class="pd-ev" data-zoom="' + U.esc(p.evidence) + '" data-rel="' + U.esc(p.evidence) + '" data-box="" src="' + U.esc(H.asset(p.evidence)) + '" alt="证据图">' +
          '<button class="btn xs ghost" data-open="' + U.esc(p.evidence) + '">🗂 打开截图</button></div>';
      }
      return '';
    }
    if (!p.evidence) return evMissHtml(p, '缺图（必有字段）');
    if (p.evidenceOk === false) return evMissHtml(p, '文件不在或路径非法');
    /* F-38：图坏了要喊出来，但**不许连「🗂 打开原图」一起删掉**（用户还要靠它去核对/补图）；
       红块里保留按钮 + 一个「重试加载」。 */
    return '<div class="pd-img">' +
      '<img loading="lazy" class="pd-ev" data-zoom="' + U.esc(p.evidence) + '" data-rel="' + U.esc(p.evidence) + '" data-box="' + U.esc((p.box || []).join(',')) + '" src="' + U.esc(H.asset(p.evidence)) + '" alt="证据图">' +
      /* 2026-10-16 口径（用户定案：裁图=截图，原图=整页）：这张开的是**证据截图**，
         不是原图；原图在灯箱里（点图 → ⇄ 原图）。此前写「打开原图」就是把截图冒充原图。 */
      '<button class="btn xs ghost" data-open="' + U.esc(p.evidence) + '">🗂 打开截图</button></div>';
  }
  /* F-38 的失败兜底钩子。★ 2026-11-03（B-1 修复）：**不再由内联 onerror 调用** —— 新程序页 CSP
     （script-src 无 'unsafe-inline'）会把内联事件处理器整条拦掉（真浏览器实测：属性式处理器
     0 次触发 + 控制台逐字报 "Executing inline event handler violates …"），于是这道防线静默失效、
     退回用户当初报障的"静默破图"。现在由 bind() 在渲染后**对象式绑定**挂上（见 bind() 里的时序说明）。
     语义没变：只把 <img> 换成红块，**保留外层的 .pd-img 与「🗂 打开截图」**，并给一个重试入口。 */
  CTB.pendingEvErr = function (img) {
    if (!img || !img.parentNode) return;
    const rel = img.getAttribute('data-rel') || '';
    const box = img.getAttribute('data-box') || '';
    const red = U.h('div', { class: 'pd-evmiss', html:
      '⚠ <b>证据图加载失败</b>（文件不存在或路径非法）：<code>' + U.esc(rel) + '</code>' +
      (box ? '　红框：<code>' + U.esc(box) + '</code>' : '') +
      '<br>这条待办现在看不到题，请补图或换图：<code>node _待确认.mjs 定位 --id … --evidence "…/原卷截图.jpg"</code>' });
    const retry = U.h('button', { class: 'btn xs ghost', text: '⟳ 重试加载' });
    retry.onclick = () => { red.remove(); img.style.display = ''; img.src = H.asset(rel) + (rel.indexOf('?') < 0 ? '?r=' + Date.now() : '&r=' + Date.now()); };
    red.appendChild(retry);
    img.style.display = 'none';
    img.parentNode.insertBefore(red, img);
  };

  function bind(box) {
    /* ★ 2026-11-03（B-1 修复）：`.pd-ev` 的加载失败兜底原先写成内联 `onerror="CTB.pendingEvErr(this)"`，
       被新程序页 CSP 整条拦掉 ⇒ F-38「证据图坏了要喊出来」的第二道防线静默失效（退回静默破图）。
       改成渲染后对象式绑定。时序为什么安全：`box.innerHTML = …` 只是**发起**图片请求，error/load
       事件由事件循环派发，所以紧随其后的同步 bind() 一定先挂上钩子（"图片可能在 bind() 之前就已失败"
       这句话只描述得了内联属性时代的不可能态 —— 属性随元素一起被解析，永远比任何外部绑定早）。
       这一类回归由 tests\neg-v2-ingest-task-e2e.cjs 的「零 CSP 违规」+「DOM 无内联事件属性」两条兜住。 */
    box.querySelectorAll('img.pd-ev').forEach(img => { img.onerror = () => CTB.pendingEvErr(img); });
    box.querySelectorAll('[data-zoom]').forEach(img => img.onclick = () => {
      const host = img.closest('.pd-item');
      openLbAt(host ? host.id.replace(/^pd-/, '') : null);
    });
    box.querySelectorAll('[data-open]').forEach(b => b.onclick = () => H.openFile(b.dataset.open));
    box.querySelectorAll('[data-copy]').forEach(b => b.onclick = () => {
      const ta = box.querySelector('[data-ans="' + b.dataset.copy + '"]');
      if (!ta.value.trim()) return S.toast('先写结论', 'warn');
      V.localSet(b.dataset.copy, { action: '答', answer: ta.value.trim() });
      box.querySelector('[data-flag="' + b.dataset.copy + '"]').textContent = '✔ 已存本地结论（导出包待同步）';
      S.toast('已记入本地办结草稿；点右上「导出办结包」或直接「落库」', 'ok');
    });
    box.querySelectorAll('[data-solve]').forEach(b => b.onclick = () => resolve(b.dataset.solve, '答'));
    box.querySelectorAll('[data-void]').forEach(b => b.onclick = () => resolve(b.dataset.void, '作废'));
    /* ★ 2026-11-29：派生条目（红字异议）的**界面裁决入口**（用户报障：界面上没有裁决的地方）。 */
    box.querySelectorAll('[data-cfsolve]').forEach(b => b.onclick = () => resolveConflict(b.dataset.cf, b.dataset.cfsolve));
    box.querySelectorAll('[data-card]').forEach(b => b.onclick = () => {
      const [kid, cid] = b.dataset.card.split('|');
      const x = M.cards.find(c => c.kid === kid && c.card.id === cid);
      if (!x) return S.toast('关联卡不在当前范围（或还没入册）', 'warn');
      S.route('bank', { openKey: x.key });
    });
    /* ★ 2026-11-03（批次 4）：原图并排（整页 + 区域高亮）与候选修订的接线。
       时序同 `.pd-ev`：`innerHTML` 只发起图片请求，load 事件由事件循环派发 ⇒ 紧随其后的同步绑定一定先挂上。 */
    box.querySelectorAll('[data-pair]').forEach(w => bindPair(w));
    box.querySelectorAll('[data-rvload]').forEach(b => b.onclick = () => loadReview(b.dataset.rvload, b));
  }

  /* ---------- 原图并排：左＝整页原卷（区域高亮）／右＝证据截图（批次 4） ----------
     为什么要有它：批次 2 把"区域"（角色 + 归一化坐标 + 页归属）做进了契约，但界面上一直只有
     证据截图那一张 —— 看不出"这一块在整页的哪儿、周边还有什么条件"。并排显示 = 让人一眼对上。
     换算**不在这里做**：调 `S.regionPx`（唯一实现在 shell.js，与灯箱同源）。 */
  const ROLE_NAME = { 错误位置: '错误位置', 公共条件: '公共条件', 配图: '配图' };
  /* ★ 2026-11-04（真机看出问题后修）：**区域不在待办上，在卡上**。
     起因（用无头浏览器把渲染后的 DOM 抓下来核对时发现）：待办条目只有 `origPage/origBox`（一个旧红框），
     区域 `regions[]`（角色分层）是挂在**卡**上的（`_原卷台账.json` → 生成状态 的 `origRegions`）。
     我第一版只读 `p.origRegions` ⇒ 永远取不到 ⇒ 界面静默退化成"红框对准（无角色记录）"，
     看起来像"这台机器没有区域数据"，其实是**接线少了一条**。
     现在两条路都走，并且**把来源显示出来**（不许静默）：
       ① 待办自带区域（无卡待办可用 `定位` 登记自己的区域）；
       ② 否则按 `学生|卡号` 去卡上取（与"去关联卡"按钮、灯箱同一条查找口径）。 */
  function regionsOf(p) {
    if (Array.isArray(p.origRegions) && p.origRegions.length) return { regions: p.origRegions, from: '待办登记' };
    const x = (M.cards || []).find(c => String(c.kid) === String(p.student) && String(c.card && c.card.id) === String(p.cardId));
    const r = x && x.card && x.card.origRegions;
    if (Array.isArray(r) && r.length) return { regions: r, from: '关联卡 ' + U.esc(p.student) + '·' + U.esc(p.cardId) };
    return { regions: [], from: null };
  }
  function pairBlock(p) {
    /* ★ 2026-11-14（异议桥）：派生条目不走原图并排（区域来自台账/卡的对位链，派生条目未登记，
       画出来只会是一块"缺整页路径"的红提示——信息量为零）。 */
    if (p.derived) return '';
    const ro = regionsOf(p);
    const regions = ro.regions;
    const hasOrig = !!p.origPage;
    const boxOnly = !regions.length && Array.isArray(p.origBox) && p.origBox.length === 4;
    if (!hasOrig && !regions.length && !boxOnly) return '';
    if (!hasOrig) {
      /* 有区域/红框但**没有整页路径**：不许画一张空图（那是静默失败），直接说清缺什么。 */
      return '<div class="pd-pair" data-pair="' + U.esc(p.id) + '">' +
        '<div class="pair-hd">原图并排</div>' +
        '<div class="pd-evmiss">⚠ 有区域记录（' + (regions.length || 1) + ' 块）但**拿不到整页原卷路径**（`origPage` 为空）——' +
        '不能画一张空图充数。<br>补法：<code>node _待确认.mjs 定位 --id ' + U.esc(p.id) + ' --page "&lt;库内相对路径&gt;" --box "x,y,w,h"</code></div></div>';
    }
    const chips = regions.length
      ? regions.map((r, i) => '<span class="rp-chip ' + S.roleClass(r.role) + '" data-rp="' + i + '">' +
        U.esc(ROLE_NAME[r.role] || r.role || '（无角色）') + '</span>').join('')
      : '<span class="rp-chip r-other" data-rp="0">红框对准（无角色记录）</span>';
    return '<div class="pd-pair" data-pair="' + U.esc(p.id) + '" data-region-from="' + U.esc(ro.from || '（无）') + '">' +
      '<div class="pair-hd">原图并排　<span class="small muted">左＝整页原卷，右＝证据截图；点左侧小标签可只看某一角色</span></div>' +
      '<div class="pair-row">' +
      '<div class="pair-col"><div class="pair-cap">整页原卷' + (regions.length ? '（' + regions.length + ' 块区域）' : '') +
      (ro.from ? '　<span class="small muted">区域来源：' + ro.from + '</span>' : '') + '</div>' +
      '<div class="pair-wrap"><img class="pair-orig" alt="整页原卷" src="' + U.esc(H.asset(p.origPage)) + '"' +
      ' data-regions="' + U.esc(JSON.stringify(regions.length ? regions : (boxOnly ? [{ role: '', x: p.origBox[0], y: p.origBox[1], w: p.origBox[2], h: p.origBox[3] }] : []))) + '">' +
      '<div class="pair-boxes"></div></div>' +
      '<div class="pair-legend">' + chips + '</div></div>' +
      '<div class="pair-col"><div class="pair-cap">证据截图</div>' +
      (p.evidence && p.evidenceOk !== false
        ? '<div class="pair-wrap"><img class="pair-ev" alt="证据截图" src="' + U.esc(H.asset(p.evidence)) + '"></div>'
        : '<div class="pd-evmiss">⚠ 证据截图不可用（' + U.esc(p.evidenceOk === false ? '文件不在或路径非法' : '缺图（必有字段）') + '）</div>') +
      '</div></div></div>';
  }
  /** 把归一化区域画成像素框。**必须等图 load**（没有 naturalWidth 算不出像素）；算不出/字段非法 ⇒ 明说，不静默。 */
  function bindPair(w) {
    const img = w.querySelector('img.pair-orig');
    if (!img) return;
    const holder = w.querySelector('.pair-boxes');
    let regions = [];
    try { regions = JSON.parse(img.dataset.regions || '[]'); } catch { regions = []; }
    const draw = () => {
      holder.innerHTML = '';
      if (!img.naturalWidth) {
        holder.innerHTML = '<div class="pair-warn">⚠ 整页原卷量不出尺寸（文件读不出宽高）——区域无法定位</div>';
        return;
      }
      let bad = 0;
      regions.forEach((r, i) => {
        const px = S.regionPx(r, img);
        if (!px) { bad++; return; }
        const [x, y, ww, hh] = px;
        const d = document.createElement('div');
        d.className = 'pair-box ' + S.roleClass(r.role);
        d.style.left = (x / img.naturalWidth * 100) + '%';
        d.style.top = (y / img.naturalHeight * 100) + '%';
        d.style.width = (ww / img.naturalWidth * 100) + '%';
        d.style.height = (hh / img.naturalHeight * 100) + '%';
        d.title = (ROLE_NAME[r.role] || r.role || '区域') + '　x=' + r.x + ' y=' + r.y + ' w=' + r.w + ' h=' + r.h;
        d.dataset.rp = String(i);
        holder.appendChild(d);
      });
      if (bad) {
        const e = document.createElement('div');
        e.className = 'pair-warn';
        e.textContent = '⚠ 有 ' + bad + ' 块区域坐标不合法（算不出像素框）——已跳过，请核对记录';
        holder.appendChild(e);
      }
      /* 只看某一角色：点标签切换（多选语义 = 高亮该角色，其余变淡；再点还原） */
      w.querySelectorAll('.rp-chip').forEach((c) => {
        c.onclick = () => {
          const on = c.classList.toggle('on');
          w.querySelectorAll('.rp-chip').forEach((o) => { if (o !== c) o.classList.remove('on'); });
          holder.querySelectorAll('.pair-box').forEach((b) => b.classList.toggle('dim', on && b.dataset.rp !== c.dataset.rp));
        };
      });
    };
    img.onerror = () => {
      holder.innerHTML = '<div class="pair-warn">⚠ 整页原卷打不开（路径：' + U.esc(img.getAttribute('src') || '') + '）——区域无法核对</div>';
    };
    if (img.complete && img.naturalWidth) draw(); else img.onload = draw;
  }

  /* ---------- 候选修订 + 正式写入入口（批次 4） ----------
     两段式（与 `_待确认.mjs` 一致）：候选是**草案**，`采用` 才是写库。
     为什么按需加载而不是渲染时全拉：每条待办一次壳往返，待办列表几十条 ⇒ 打开页面就几十次进程调用。
     ⚠ 失败/空/现值缺失一律**上屏原文**，不许静默降级。 */
  function reviewBlock(p) {
    /* ★ 2026-11-14（异议桥）：派生条目没有台账 id，查候选修订（按 id 查 _待确认.json）必然空 —— 不渲染。 */
    if (p.derived) return '';
    return '<div class="pd-review" data-review="' + U.esc(p.id) + '">' +
      '<div class="pair-hd">候选修订　<span class="small muted">草案 → 人工看 → 点「采用」才写进库</span></div>' +
      '<div class="rv-body small muted">未读。点下面按钮读这条待办的候选与修订链。</div>' +
      '<div class="pd-foot"><button class="btn sm ghost" data-rvload="' + U.esc(p.id) + '">🔍 查候选修订</button></div>' +
      '</div>';
  }
  function rvStatusTag(st) {
    return st === '已采用' ? '<span class="tag ok">已采用</span>' : st === '已作废' ? '<span class="tag gray">已作废</span>' : '<span class="tag warn">待采用</span>';
  }
  function rvHtml(j) {
    const cs = Array.isArray(j.candidates) ? j.candidates : [];
    const rs = Array.isArray(j.revisions) ? j.revisions : [];
    if (!cs.length && !rs.length) return '<div class="rv-body small muted">这条待办还没有候选修订，也没有修订链记录。</div>';
    const cands = cs.map((c) => {
      const grey = c.status !== '待采用';
      return '<div class="rv-card' + (grey ? ' grey' : '') + '" data-cand="' + U.esc(c.candId) + '">' +
        '<div class="rv-top">' + rvStatusTag(c.status) + '<span class="tag info">' + U.esc(c.kind) + '</span>' +
        '<span class="small num">' + U.esc(c.target) + '</span><span class="small muted">' + U.esc(c.candId) + ' · ' + U.esc(c.at || '') + '</span></div>' +
        '<div class="rv-sum">' + U.esc(c.summary || '') + '</div>' +
        '<div class="rv-pair">' +
        '<div class="rv-side"><div class="rv-cap">现值' + (c.currentPresence === 'read' ? '（' + U.esc(c.currentFrom || '') + '）' : '') + '</div>' +
        '<pre class="rv-pre">' + U.esc(c.currentPresence === 'read' ? (c.current || '') : ('（读不到：' + (c.currentWhy || '未说明') + '）')) + '</pre></div>' +
        '<div class="rv-side"><div class="rv-cap">候选</div><pre class="rv-pre">' + U.esc(c.payload || '') + '</pre></div>' +
        '</div>' +
        (grey ? '<div class="small muted">' + U.esc(c.reason || '（无说明）') + '</div>'
          : '<div class="pd-foot"><button class="btn sm" data-rvadopt="' + U.esc(c.candId) + '">✅ 采用（写进库）</button>' +
            '<button class="btn sm ghost" data-rvdry="' + U.esc(c.candId) + '">先看会写什么（不写盘）</button></div>') +
        '</div>';
    }).join('');
    const revs = rs.length
      ? '<div class="rv-revs"><div class="rv-cap">修订链（只增不改）</div>' + rs.map((r) =>
        '<div class="small">' + U.esc(r.at || '') + ' · ' + U.esc(r.candId || '') + ' · ' + U.esc(r.kind || '') + ' ' + U.esc(r.target || '') +
        '　写入：' + U.esc((r.written || []).join('、')) + '</div>').join('') + '</div>'
      : '';
    return '<div class="rv-count small muted">候选 ' + cs.length + '（待采用 ' + (j.counts && j.counts.pending || 0) +
      ' / 已采用 ' + (j.counts && j.counts.adopted || 0) + ' / 已作废 ' + (j.counts && j.counts.void || 0) + '）· 修订链 ' + rs.length + ' 条</div>' +
      cands + revs;
  }
  async function loadReview(id, btn) {
    const w = btn.closest('.pd-review');
    const body = w.querySelector('.rv-body');
    const foot = w.querySelector('.pd-foot');
    btn.disabled = true;
    body.className = 'rv-body small muted';
    body.textContent = '读取中…';
    try {
      const j = await H.reviewList(id);
      body.className = 'rv-body';
      body.innerHTML = rvHtml(j);
      bindReview(w, id);
    } catch (e) {
      /* 失败**上屏工具原文**（含退出码），不吞、不美化 */
      body.className = 'rv-body rv-err';
      body.textContent = '✖ ' + (e && e.message ? e.message : String(e));
    } finally { btn.disabled = false; if (foot) foot.style.display = ''; }
  }
  function bindReview(w, id) {
    w.querySelectorAll('[data-rvdry]').forEach((b) => b.onclick = () => adopt(id, b.dataset.rvdry, true, w));
    w.querySelectorAll('[data-rvadopt]').forEach((b) => b.onclick = () => adopt(id, b.dataset.rvadopt, false, w));
  }
  async function adopt(id, candId, dry, w) {
    const card = w.querySelector('[data-cand="' + candId + '"]');
    const out = card ? card.querySelector('.rv-out') || (() => {
      const d = document.createElement('pre'); d.className = 'rv-out'; card.appendChild(d); return d;
    })() : null;
    if (!dry) {
      /* ★ 2026-11-04（外部复核实测 N1 附带）：candId 取自 DOM data-rvadopt（未做形状校验），
         修前原样拼进 body ⇒ 任何被塞进 data 属性的 HTML 都会进 innerHTML。
         走 bodyText（纯文本，汇点转义）——adopt 只用它展示人话确认，不需要富文本。 */
      const ok = await S.confirm({
        title: '采用这条候选修订？', danger: false, ok: '采用（写进库）', cancel: '取消',
        bodyText: '候选 ' + candId + '\n\n这会把修订正文写进库：`_修订\\<类型>\\<目标>\\' + candId + '.md`，' +
          '并在这条待办上追加一条修订链记录。**不会**改写卡正文/配方/流程文件。',
      });
      if (!ok) return;
    }
    if (out) out.textContent = '执行中…';
    try {
      const j = await H.reviewAdopt(id, candId, dry);
      const txt = (dry ? '（不写盘）' : '✅ 已写入：') + (j.written || [j.relPath]).filter(Boolean).join('、') +
        (j.idempotent ? '　（幂等：之前已采用过，未重复写）' : '') + '\n' + JSON.stringify(j, null, 1);
      if (out) out.textContent = txt;
      S.toast(dry ? '已列出将写入的内容（未写盘）' : '已采用，写进库并留痕', 'ok');
      if (!dry) { const b = w.querySelector('[data-rvload]'); if (b) loadReview(id, b); }
    } catch (e) {
      if (out) out.textContent = '✖ ' + (e && e.message ? e.message : String(e));
      S.toast(dry ? '预演失败' : '采用失败（详情见下方原文）', 'bad');
    }
  }

  /* ---------- 灯箱办结流（rc.2：图上有红框，图下有这条的问题/判法/办结操作） ---------- */
  const howto = p => ({
    原卷: '这条能当场定：点图进灯箱按 P 切「原图（整页）」放大看红框区域，把看到的具体特征写进结论（如「黑笔在 A 处起笔，支点选 A」），点确认办结。',
    /* 2026-10-19 用户口径：家里两个都是男孩，指代一律用「他」，禁用「TA」——
       这条回话 2026-10-16 就写在 T092 的结论里（"学生A与学生B都是男孩，可以用他"），
       但结论没人消费、界面文案一直挂着 TA（L-373③ 的又一次显形：回话落库 ≠ 回话生效）。 */
    孩子: '这条要问孩子：拿着这张图问他当时怎么想的，把口述原话记进结论再办结。',
    老师: '这条要问老师：可在灯箱按 ⇄ 切到原图（整页）后截图发老师，答复记进结论后办结。',
    系统: '这条是数据/工具待修项：写清修法办结，或注明已由谁处理。',
  }[p.askWho] || '看图判断，把结论写进下方再办结。');
  /* 2026-10-15 用户口径：裁图=截图；原图=这道题所在的原始整页。灯箱切换按钮与 🗂 都按此语义。 */
  function buildGallery() {
    /* evidenceOk === false（文件不在/路径非法）不进灯箱——进去只会是一块空白，
       而灯箱本来就该是「看图办结」的地方。列表里那些条目会显示红块和补图命令。
       ★ 2026-11-14（异议桥）：派生条目也不进 —— 灯箱的办结按钮写 T 台账，对派生条目必失败。 */
    return scopeItems(viewList).filter(p => !p.derived && p.evidence && p.evidenceOk !== false && (!p.status || p.status === '未确认'));
  }
  function gItem(p, readOnly) {
    /* 2026-10-15 用户指正：待办灯箱此前 orig=证据图自身 ⇒ 「⇄/🗂」开到的还是裁图，永远到不了整页。
       现在按 student|cardId 反查题卡，接原图溯源（M.origOf，与卡片/复习流同一实现）。
       2026-10-16 补第二级回落（T097~T105 实测）：**无卡待办**（cardId 空，"先补录题干再建卡"那类）
       反查不到卡 ⇒ 仍回落裁图。现在回落到台账待办级 origPage/origBox（_待确认.mjs 定位 --origpage 登记，
       门禁 --json 透传）——两级都接不通才回落裁图，且 origBy 会如实写「待办证据图」。 */
    let orig = null, origBox = null, origBy = null;
    const x = (p.cardId && /\w/.test(p.cardId || ''))
      ? M.cards.find(c => c.kid === (p.student || '') && c.card.id === p.cardId) : null;
    const three = x ? M.origOf(x.card) : null;
    /* v2.7（2026-10-19）修：优先级必须**先看待办自己登记的整页**，再退到题卡的整页。
       起因（用户原话）：「错题库中的待办，你提出的问题，与你给出的切图，完全不对应」。
       实测 39 条未确认里 25 条「待办问的题」与「题卡是哪道题」根本不在同一页
       （例：T154 问第 8 页，题卡 E0011 在第 12 页）——旧代码先走 M.origOf(卡)，
       于是「⇄ 原图」开到的永远是**卡所在的那页**，还是错的。
       现在：p.origPage（待办级整页，_待确认.mjs 定位 --origpage 登记）优先，
       卡整页只在待办没登记时才兜底。 */
    if (p.origPage && p.origPage !== p.evidence) {
      orig = p.origPage;                                     // 原始相对路径，H.asset 会整段 encodeURI（与 evidence 同通道）
      origBox = (p.origBox && p.origBox.length === 4) ? p.origBox : null;
      origBy = '待办登记的整页';
    } else if (three && three.orig && three.orig !== p.evidence) {
      orig = three.orig; origBox = three.origBox; origBy = three.origBy || '原卷台账';
    }
    const hasOrig = !!orig;
    /* ★ 2026-11-03（批次 2 · 区域契约 §6，docs\区域契约.md）：把后端读取侧附加的坐标字段送到灯箱。
       形状来自 W4：`boxNorm`（0~1 归一化，与 `box` 是**同一块区域**）+ `imgW/imgH`（登记该坐标时那张图的显示宽高）。
       `shell.js` 的 `lbFocusPx` 在这两个都可用时走归一化路，否则回落 `box`（缺字段不报错、不猜）。
       ⚠ 本处**只加字段**：下面 `box:` 的语义一个字不改（用例钉住）。
       数值统一 `Number()` 容错（后端将来给字符串 "800" 也认）；给不出可用数值时**不静默当 0** ——
       在徽章上说明"按像素框显示"，用户至少知道坐标是退化的，而不是以为红框对准了。 */
    const bwN = Number(p.imgW), bhN = Number(p.imgH);
    const bNorm = (p.boxNorm && p.boxNorm.length === 4) ? p.boxNorm : null;
    const bNormOk = !!bNorm && bwN > 0 && bhN > 0;
    const bPix = (p.box && p.box.length === 4) ? p.box : null;
    /* 后端量不出尺寸时给的是 `boxNormWhy`（具体原因，**不写 0**，见 _待确认.mjs / _服务端.mjs）。
       有框却没归一化坐标 ⇒ 把原因摆到徽章上（用户能问"为什么这个红框算不出坐标"，
       而"声明了没人读"正是本仓老毛病）；本来就没框的记录不提示，免得噪音。 */
    const bWhy = String(p.boxNormWhy || '').trim();
    const bNormNote = (bNorm && !bNormOk)
      ? '<span class="tag warn" title="归一化框算不出像素：imgW/imgH 缺失或不可用">坐标字段不全：按像素框显示</span>'
      : ((!bNorm && bWhy && bPix)
        ? '<span class="tag warn" title="' + U.esc(bWhy) + '">红框按像素显示（算不出归一化坐标）</span>'
        : '');
    return {
      src: H.asset(p.evidence), rel: p.evidence,
      orig: hasOrig ? orig : p.evidence,
      origBox: hasOrig ? origBox : null,
      origBy: hasOrig ? origBy : '待办证据图',
      title: '待办 ' + p.id + ' · ' + (isGlobal(p) ? '全局系统项' : (p.student || '未分配学生')) + (p.subject ? '·' + p.subject : '') + ' · ' + (p.source || ''),
      chips: '<span class="tag warn">' + U.esc(p.id) + '</span><span class="tag gray">' + U.esc(p.kind || '') + '</span>' +
        '<span class="tag info">' + (M.ASK_IC[p.askWho] || '') + ' 问' + U.esc(p.askWho || '') + '</span>' +
        (p.qRef ? '<span class="tag ok">📍 ' + U.esc(p.qRef) + '</span>' : '') + bNormNote,
      q: p.question, detail: p.detail || '', hint: howto(p),
      box: (p.box && p.box.length === 4) ? p.box : null,
      /* 只在这两个有值时才给数：没有 = 0 ⇒ shell 侧 `w > 0 && h > 0` 判据自然回落像素框。 */
      boxNorm: bNorm, imgW: bNormOk ? bwN : 0, imgH: bNormOk ? bhN : 0,
      foot: readOnly
        ? '<span class="small muted">只读查看：此条不在未办结画廊中；本次查看不会办结其它待办。</span>'
        : '<textarea id="lbAns" rows="2" placeholder="结论/答案（办结必填，作废必写理由）：放大后看到了什么 / 孩子口述了什么 / 老师怎么答…"></textarea>' +
          '<button class="btn ok" data-lbsolve>✓ 确认办结</button><button class="btn danger" data-lbvoid>🗑 作废</button>' +
          '<span class="small">Esc 关闭 ｜ ←→ 换条 ｜ 办结后自动跳下一条</span>',
      onMount: readOnly ? null : el => {
        const ta = el.querySelector('#lbAns');
        el.querySelector('[data-lbsolve]').onclick = () => resolve(p.id, '答', ta.value, true);
        el.querySelector('[data-lbvoid]').onclick = () => resolve(p.id, '作废', ta.value, true);
        if (ta) ta.focus();
      },
    };
  }
  function openLbAt(id, forcedIdx) {
    const g = buildGallery();
    if (forcedIdx == null && id) {
      const idx = g.findIndex(p => p.id === id);
      /* Array.map 会把 (item, index, array) 全部实参传给回调；gItem 的第二参是 readOnly，
         不能直接把它当 map 回调，否则第 2 条起 index 都是 truthy，变成只读灯箱。 */
      if (idx >= 0) { S.lightbox(g.map(p => gItem(p, false)), idx); return; }
      /* 已办结与派生异议不属于可办结画廊。点它们的图仍只读打开自身证据，不能把 -1
         夹成第 0 项，否则用户对着异议/已办结图片操作时会办结另一条普通待办。 */
      const target = viewList.find(p => p.id === id);
      if (!target) return S.toast('这条待办已不在当前列表', 'warn');
      S.lightbox([gItem(target, true)], 0);
      return;
    }
    if (!g.length) return S.toast('这个范围里没有带证据图的未办结待办', 'warn');
    const idx = forcedIdx != null ? forcedIdx : 0;
    S.lightbox(g.map(p => gItem(p, false)), idx);
  }

  /* ---------- 红字异议：界面裁决（2026-11-29 新增）----------
     用户报障原话：「是需要我作为用户来裁决吗？可是我连选择或者填入意见的地方都没有啊」
     ⇒ 之前派生条目**没有任何裁决入口**（没方向按钮、没依据框、没提交），只能命令行手敲。

     裁决的两个方向（`_标记复习.mjs 异议裁决` 的唯一两个取值，2026-11-07 起「老师定案」已废除）：
       · `官方答案` —— 保留采用答案（权威性来自独立来源：独立判卷 / 官方答案页，与红笔无关）；
       · `红字参考` —— 不采信红字。若采用答案仅来自红字，工具会清空它。
     ⚠ 两者都**必须**写依据（`--note`）：工具侧硬性要求，界面这边也先拦一道。 */
  async function resolveConflict(id, as) {
    const p = viewList.find(x => x.id === id);
    if (!p) return S.toast('这条已不在当前列表（可能刚被别人裁决掉了）', 'warn');
    const ta = document.querySelector('[data-cfnote="' + id + '"]');
    const note = (ta ? ta.value : '').trim();
    if (!note) {
      S.toast('裁决必须写依据（独立解法的关键步骤 / 官方答案页出处）—— 留痕才能复查', 'warn');
      if (ta) ta.focus();
      return;
    }
    if (H.mode !== 'shell' && H.mode !== 'server') {
      return S.toast('裁决需要桌面壳通道（拾光小册.exe）—— 网页版只能看，不能落库', 'warn', 7000);
    }
    try {
      const st = await H.conflictResolve({ student: p.student, ids: p.cardId, as, note });
      /* 壳回 {ok, code, out, err, state}。`ok===false` ⇒ 工具拒绝（代码非 0）；
         `ok===true` 但 `code!==0` ⇒ 也算失败（壳已透传工具真实退出码，D-01 审计口径）。 */
      if (!st || st.ok !== true) throw new Error((st && (st.error || st.toolOut)) || '未收到裁决回执');
      if (st.code != null && Number(st.code) !== 0) throw new Error(st.err || st.out || ('工具退出码 ' + st.code));
      try {
        if (st.stateRefreshError) throw new Error(st.stateRefreshError);
        M.applyState(st.state);
      } catch (e) {
        /* 磁盘上的旧许可已随裁决撤销，页面里仍可能留有先前的快照。 */
        if (M.state && Array.isArray(M.state.data)) {
          const key = p.student + '|' + p.cardId;
          const state = Object.assign({}, M.state);
          state.admit = Object.assign({}, state.admit);
          state.admit[key] = { ok: false, why: '裁决后状态未更新，请全量重建' };
          state.blindFresh = Object.assign({}, state.blindFresh);
          state.blindFresh[key] = '待重盲解';
          M.applyState(state);
          S.render();
        }
        S.toast('裁决已保存，状态更新失败。请按 Ctrl+K 选择「全量重建」，无需重复裁决。' + e.message, 'warn', 10000);
        return;
      }
      S.toast('已裁决 ' + p.cardId + '（' + as + '）—— 这条待办已自动消失', 'ok');
      S.render();
    } catch (e) {
      S.toast('裁决失败：' + e.message, 'bad', 9000);
    }
  }

  async function resolve(id, action, answerIn, fromLb) {
    /* ★ 2026-11-14（异议桥）：派生条目在台账里没有行，写它必然 missing —— 前端先拦下，
       给出真正的出口（异议裁决），不让用户点完按钮才吃一条"台账里没有这个编号"。
       ★ 2026-11-29：现在派生条目**有**裁决按钮了（见 resolveConflict），这条提示改成指路。 */
    const dv = viewList.find(p => p.id === id);
    if (dv && dv.derived) { S.toast('这条是自动推进的红字异议 —— 用它自己的「保留采用答案 / 只把红字记为参考」按钮裁决（写下依据后点）', 'warn', 8000); return; }
    let answer = answerIn != null ? String(answerIn).trim() : '';
    if (answerIn == null) { const ta = document.querySelector('[data-ans="' + id + '"]'); answer = (ta ? ta.value : '').trim(); }
    if (!answer) { S.toast(action === '作废' ? '作废必须写理由（防无留痕作废）' : '先写结论再办结', 'warn'); if (!fromLb) { const ta = document.querySelector('[data-ans="' + id + '"]'); ta && ta.focus(); } return; }
    if (H.mode !== 'shell' && H.mode !== 'server') { V.localSet(id, { action, answer }); S.toast('离线：已存本地，导出包可交 agent 落库', 'warn'); return; }
    try {
      const st = await H.pendingResolve([{ id, action, answer }]);
      if (st && st.ok === false) throw new Error(st.error || '工具拒绝');
      /* ⚠ 2026-10-11（F-34 + F-33）：此前先 `M.applyState(pkg)` 再 `V.localDel(id)`——
         applyState 抛错时 catch 会**又写一遍本地草稿**并提示「落库失败」，而其实已落库（界面自相矛盾）。
         现在：① 先按逐条 `results` 判这条到底落没落库（`ok` 才算）；② 落库确认后先清草稿；
         ③ applyState 单独 try（状态包坏了不该把「已落库」说成失败）。 */
      const oc = M.pkgOutcome(st && st.results, [id]);
      const hasResults = !!(st && Array.isArray(st.results) && st.results.length);
      /* ⚠ 2026-10-21 修（用户报障「办完之后还会弹出来，不能消失」的**第三个**根因）：
         旧判据是 `hasResults && 没落库 → 报错` ⇒ **results 为空时直接放行**，照弹绿字「已落库」
         并清掉本地草稿。而 results 为空恰恰说明"没拿到逐条结果"，落没落库一无所知——
         桌面壳解析器只认 T0xx（见 CTBShellV2.ParseResults 的注释）时，T1xx 就是这种情况，
         用户看到成功、待办不动，连本地草稿也被清了（重试的线索一并丢失）。
         现在：**拿不到逐条结果 = 落库未证实**，一律报错并保留草稿，不许再假报成功。 */
      if (!hasResults) throw new Error('工具没有返回逐条落库结果，无法确认这条是否已落库');
      if (oc.del.indexOf(id) < 0) throw new Error('工具未落库：' + statusCn(oc.keep.length ? oc.keep[0].status : 'unknown'));
      V.localDel(id);
      try { M.applyState((st && st.state) || st); }
      catch (e2) {
        console.error(e2);
        S.toast('已落库 ' + id + '，但状态包应用失败：' + e2.message + '——点右上 ⟳ 重刷', 'warn', 9000);
      }
      S.toast('已落库 ' + id + '（工具幂等，重复提交不会双计）', 'ok');
      S.render();
      if (fromLb) {                        // 办结流：自动推进到下一条（原位置顺延）
        const pos = (S.lbIndex ? S.lbIndex() : 0) || 0;
        const g = buildGallery();
        if (!g.length) { S.closeLightbox(); S.toast('本范围未办结待办已清零 🎉', 'ok', 6000); }
        else openLbAt(null, Math.min(pos, g.length - 1));
      }
    } catch (e) { V.localSet(id, { action, answer }); S.toast('直连落库失败：' + e.message + '（已存本地，可走导出包）', 'bad', 7000); }
  }

  /* ---------- 本地办结草稿（localStorage 临时台账；导出包/同步后清） ---------- */
  V.localGet = () => U.lsGet('ctb2.pendingLocal', {});
  V.localSet = (id, v) => { const m = V.localGet(); m[id] = v; U.lsSet('ctb2.pendingLocal', m); };
  V.localDel = id => { const m = V.localGet(); if (m[id]) { delete m[id]; U.lsSet('ctb2.pendingLocal', m); } };
  /* 逐条结果落账（F-33 的核心，抽出来是为了能被断言直接调用）：
     只清 `status==='ok'` 条目的本地草稿，missing/skipped 一律**保留**并把原因说给用户听。
     ⚠ 2026-10-11（F-33，高）：此前 exportPkg 只看 `st.ok === false`（壳返回 `results:[{status:'missing'}]`
     时 ok 恒为 true）就 `lsDel('ctb2.pendingLocal')` **抹掉全部未落库结论** ⇒ 被拒那条永久丢失。
     判据（M.pkgOutcome）与结果分类同源一处，不在这里重算。 */
  V.applyPkgResults = function (results, ids) {
    const oc = M.pkgOutcome(results, ids);
    for (const id of oc.del) V.localDel(id);
    return { cleared: oc.del, kept: oc.keep, unknown: oc.keep.filter(k => k.status === 'unknown').map(k => k.id) };
  };
  /* ---------- 复制（WebView2 里 navigator.clipboard 常不可用，三层兜底） ----------
     ⚠ 2026-12-01（C3-5）：此前这里是 `try { await navigator.clipboard.writeText(txt); } catch (e) { }`
     —— **空 catch**。同仓 `ingest.js:77` 的 `copyText` 明确写了「WebView2 里 navigator.clipboard 常不可用」
     并做了 `execCommand('copy')` 兜底；这里没有 ⇒ 复制失败时**界面全程显示绿色成功提示**，
     用户以为办结包已复制，粘出来是**空的**（而且没有任何一处说"复制失败了"）。
     现在：与 ingest.js **同款**三层兜底（clipboard → execCommand → 失败），
     且失败时**明确提示**（不许静默），文案说明"文件已下载、复制失败、请手动打开文件"。 */
  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) { /* 落到下一层 */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed'; ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) { return false; }
  }
  V.exportPkg = async function () {
    const local = V.localGet();
    const ids = Object.keys(local);
    if (!ids.length) return S.toast('本地没有未导出的结论（在每条待办里先写结论再点「复制为本地结论」或落库失败自动进）', 'warn');
    const pkg = { exportedAt: new Date().toISOString(), tool: 'ctb-v2', resolves: ids.map(id => ({ id, action: local[id].action, answer: local[id].answer })) };
    const txt = JSON.stringify(pkg, null, 1);
    /* 复制**不许静默**：成功与否都要有话说（见上面 copyText 的注释）。 */
    const copied = await copyText(txt);
    const blob = new Blob([txt], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'ctb-pending-' + U.today() + '.json';
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    if (!copied) {
      /* 文件**已经下载**了（上面的 a.click()），只是没进剪贴板 ⇒ 文案必须说清"复制失败、请手动打开文件"，
         绝不能让用户以为"整件事失败了"或"已经复制好了"。 */
      S.toast('文件已下载（复制失败，请手动打开 ctb-pending-' + U.today() + '.json）', 'warn', 9000);
    }
    if (H.mode === 'shell' || H.mode === 'server') {
      /* 2026-10-25 换 S.confirm：壳里原生 confirm 不可见且冻结整页（见 shell.js S.confirm 注释） */
      if (await S.confirm({
        title: '办结包已生成，现在直接落库吗？',
        body: '检测到落库通道。只清除<b>成功</b>条目的本地草稿；被工具拒的会原样保留。',
        ok: '直接落库',
      })) {
        try {
          const st = await H.pendingResolve(pkg.resolves);
          if (st && st.ok === false) throw new Error(st.error || '工具拒绝');
          const rr = V.applyPkgResults(st && st.results, ids);
          M.applyState((st && st.state) || st);
          S.toast('办结包已提交：落库 ' + rr.cleared.length + ' 条' +
            (rr.kept.length ? '，保留 ' + rr.kept.length + ' 条（' + rr.kept.map(k => k.id + '：' + statusCn(k.status)).join('；') + '）——这几条没落库，草稿还在' : ''),
            rr.kept.length ? 'warn' : 'ok', rr.kept.length ? 12000 : 5000);
          S.render(); return;
        } catch (e) { S.toast('落库失败：' + e.message + '（本地草稿全部保留）', 'bad', 9000); }
      }
    } else {
      S.toast('办结包已导出：把文件放进题库根目录后告诉 agent「同步办结包」即可落库', '', 7000);
    }
  };
  /* 结果状态 → 人话（ok/skipped/missing/unknown 是壳与工具的唯一口径） */
  function statusCn(s) {
    return { ok: '已落库', skipped: '已是终态被跳过', missing: '台账里没有这个编号', unknown: '未返回该条结果' }[s] || s;
  }

  /* ---------- 加待办 ---------- */
  /* _待确认.mjs 加 --box 的唯一口径是证据图源图像素；工具 parseBox 对四个坐标取整，
     再要求宽高为正。本页同步取整，并拒绝 0~1 小数落成零宽高的框；不能静默丢弃无效输入。 */
  function boxPixels(s) {
    const raw = String(s || '').trim();
    if (!raw) return { ok: true, value: '' };
    const parts = raw.split(/[,，\s]+/).filter(Boolean).map(Number);
    if (parts.length !== 4 || parts.some(n => !Number.isFinite(n))) return { ok: false };
    /* 旧版误导用户输入 0~1 归一化框。round 后 0.2,0.2,0.7,0.7 会伪装成
       0,0,1,1（左上角 1×1 像素）并误通过；像素契约下将“全部在 0~1 且至少一个小数”的
       形状明确视为误输。0/1 整数仍按像素解释，避免封死真实的极小像素框。 */
    if (parts.every(n => n >= 0 && n <= 1) && parts.some(n => !Number.isInteger(n))) return { ok: false };
    const px = parts.map(Math.round);
    const [x, y, w, h] = px;
    if (x < 0 || y < 0 || w <= 0 || h <= 0) return { ok: false };
    return { ok: true, value: px.join(',') };
  }
  function addDialog() {
    const kids = M.students();
    S.drawer({
      title: '＋ 记一条新待办（进 _待确认.json 唯一真源）',
      body: '<div class="stack" style="gap:11px">' +
        '<div class="opt-item">学生 <select id="paKid">' + kids.map(k => '<option' + (k === M.student() ? ' selected' : '') + '>' + U.esc(k) + '</option>').join('') + '</select>' +
        '　学科 <input type="text" id="paSubj" style="width:110px" placeholder="数学"></div>' +
        '<div class="opt-item">关联卡号 <input type="text" id="paCard" style="width:120px" placeholder="P0012">　类型 <select id="paKind">' + M.KINDS.map(k => '<option>' + k + '</option>').join('') + '</select>' +
        '　问谁 <select id="paAsk">' + M.ASK_ORDER.map(k => '<option>' + k + '</option>').join('') + '</select></div>' +
        '<textarea id="paQ" maxlength="800" placeholder="问题一句话（必填）"></textarea>' +
        /* ★ 2026-11-03（批次 3 §2.2）：把家长/用户的「为什么纠正」引到类型「经验线索」上 ——
           这类条目以后能按白名单整理成**先看、再决定分享**的公开草稿
           （工具侧：`纠因 --id Txxx --why "原话"`，或 `加 --kind 经验线索 --detail "原话"`）。
           契约要求这一行放在 paD（说明）输入框**上方**：写在下面会被当成"备注"忽略掉。 */
        '<div class="small muted">如果是你对某道题/某条方法的纠正，把<b>为什么</b>写在这里，类型选「经验线索」—— 这条以后可以整理成公开草稿。</div>' +
        '<textarea id="paD" maxlength="2000" placeholder="证据/影响（可选）" rows="2"></textarea>' +
        /* F-35：C# AddFlag 支持 --box、_待确认.mjs:322 也读 opt.box，此前表单没有它 ⇒
           新建条目永远没有高亮框（灯箱里看不到红框）。现在补上并透传。 */
        '<div class="opt-item">题号 qRef <input type="text" id="paQref" style="flex:1" placeholder="第12(2)题（留空按卡号自动推导）">　来源 <input type="text" id="paSrc" style="flex:1" placeholder="哪张卷/哪次课"></div>' +
        '<div class="opt-item">证据图红框 <input type="text" id="paBox" style="width:190px" placeholder="x,y,w,h（证据图像素，可留空）">　' +
        '<span class="small muted">--box 用证据图像素坐标（左上角起）；整页 --origbox 才是 0~1 归一化。留空则没有红框。</span></div>' +
        '<div class="opt-item">证据图相对路径 <input type="text" id="paEv" style="flex:1" placeholder="九年级/原卷/xxx.jpg（强烈建议给）"></div>' +
        (H.mode !== 'shell' ? '<div class="pp-note">当前非桌面壳通道，加条目会失败（落库需 <b>拾光小册.exe</b>）。</div>' : '') +
        '</div>',
      footer: '<span class="small muted" style="flex:1">门禁规矩：拿不准的当场记，别只在脑子里记</span><button class="btn" id="paCancel">取消</button><button class="btn primary" id="paOk">记入台账</button>',
      onMount: () => {
        U.$id('paCancel').onclick = S.closeDrawer;
        U.$id('paOk').onclick = async () => {
          const q = U.$id('paQ').value.trim();
          if (!q) return S.toast('问题不能空', 'warn');
          const boxResult = boxPixels(U.$id('paBox').value);
          if (!boxResult.ok) {
        S.toast('红框必须是 x,y,w,h 四个证据图像素坐标（x/y≥0、宽高取整后>0）；0~1 小数归一化框不能填在 --box（0/1整数仍按像素解释）。', 'warn', 7000);
            U.$id('paBox').focus();
            return;
          }
          const fields = {
            student: U.$id('paKid').value, subject: U.$id('paSubj').value.trim(), card: U.$id('paCard').value.trim(),
            kind: U.$id('paKind').value, ask: U.$id('paAsk').value, q, detail: U.$id('paD').value.trim(),
            source: U.$id('paSrc').value.trim(), qref: U.$id('paQref').value.trim(),
            evidence: U.$id('paEv').value.trim(), box: boxResult.value, date: U.today(),
          };
          try {
            const r = await H.pendingAdd(fields);
            if (!r || r.ok === false) throw new Error((r && (r.error || r.out) || '工具拒绝').slice(0, 300));
            S.closeDrawer();
            M.applyState(r.state || await H.getState());
            S.toast('已记入台账（' + (r.newId || 'Txxx') + '）', 'ok'); S.render();
          } catch (e) { S.toast('加待办失败：' + e.message, 'bad', 7000); }
        };
      },
    });
  }
})();
