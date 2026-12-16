/* 错题本 2.0 · 今日总览（首页只放「现算的 TOP5+计数」，全量进工作台——a2 与既定教训：不做首页长墙） */
(function () {
  const U = CTB.util, M = CTB.model, S = CTB.shell;
  const V = CTB.views.dash = {};

  /* 热力图时间范围：默认近 12 周。原实现固定 53 周（近一年），本库现实是「近一年几乎全空」
     ⇒ 满屏灰格子，用户读到的不是「这段时间没动」，而是「这界面坏了 / 太空了」。
     0 = 近一年。选择记在 localStorage（`ctb2.heatWeeks`）。 */
  let heatWeeks = (function () { const v = U.lsGet('ctb2.heatWeeks', 12); return (v === 0 || v === 12 || v === 26) ? v : 12; })();

  function bucket() {
    const h = new Date().getHours();
    return h < 6 ? '夜深了' : h < 11 ? '早上好' : h < 14 ? '中午好' : h < 18 ? '下午好' : '晚上好';
  }
  V.sub = () => '范围：' + M.student();

  V.render = function (el) {
    const cards = M.cardsOf();
    const pool = M.reviewPool(cards);
    /* ★ 2026-12-01（口径统一）：到期/在册的数一律走 `M.dueBuckets` / `M.inBookCount`，
       不许在本页自己数一遍（那正是「同库三个到期数」的成因）。
       ⚠ 这里的 `due = pool.due.length` 与 `dueB.duePool` 是**同一个数**（model.js 的 dueBuckets
          里 `b.duePool = pool.due.length`）—— **同一个池、同一份数**，不是"本页自己数一遍"。
          首页报的是**复习流口径**（与「开始今日复习」按钮带进去的题数一致）；
          「现在就能练」（duePractice，扣掉在等批改的那批）是另一个口径，在 KPI 副标题里写清差额。
         ⚠ 保留这一行的**字面量**还有一条**机读**理由：
           `tests\neg-review-counts.cjs` 的阴性自证要靠它做变异
           （把它改回"本页自己 filter 一遍"的旧写法 ⇒ 必须让首页报出 46 而同池是 14 ⇒ 判据变红）。
           那个锚点一旦消失，用例会在"变异锚点不是唯一命中"处**崩**（而不是判红）⇒ 门禁失去牙齿。
           ⇒ 结论：**别把这一行删掉，也别把它写成别的形状**（要改判据口径请改 model.js 的 dueBuckets）。 */
    const dueB = M.dueBuckets(cards);
    const open = M.pendingInScope();
    const heat = M.heatValues(cards), streak = streakNow(heat);
    const bank = CTB.views.bank;
    const starred = bank && bank.isStarred ? cards.filter(bank.isStarred).length : 0;
    const due = pool.due.length;
    const overdueMax = dueB.overdueMax;
    let toDo = 0, mastered = 0, arch = 0, unrev = 0;
    for (const x of cards) {
      if (x.card.status === '已归档' || x.card.reviewStatus === '已归档') arch++;
      else if (M.mastered(x.card)) mastered++;
      else if (!x.card.reviewCount) unrev++;
      if (x.card.status !== '已归档' && x.card.reviewStatus === '复习中·待批改') toDo++;
    }
    const noCause = open.filter(i => i.kind === '错因口述').length;
    const needOral = cards.filter(x => x.card.causeConfirmed === false).length;
    const top = open.slice().sort((a, b) => (stale(b) || 0) - (stale(a) || 0)).slice(0, 5);
    /* ★ 2026-12-10（W-4）：考前冲刺计划的提示。**只读** model 的派生结论（口径唯一实现 =
       M.examPlan），首页不自己算天数；invalid/over 都显式出提示，绝不静默。 */
    const exam = M.examPlan();
    const kacts = [
      () => S.route('bank'),
      () => S.route('review', { queue: 'due' }),
      () => S.route('pending'),
      () => S.route('stats'),
    ];

    el.innerHTML =
      '<section class="today-hero" aria-label="今日学习">' +
      '<div class="today-copy"><div class="today-date">' + U.today() + ' · 星期' + '日一二三四五六'[new Date().getDay()] + '</div>' +
      '<h1>' + (!M.students().length ? '欢迎来到拾光小册' : !cards.length ? '从第一道错题开始' : due ? '今天有 ' + due + ' 道题待复习' : pool.unrev.length ? '试试还没练过的题' : '今天没有到期题') + '</h1>' +
      '<p>' + (!M.students().length ? '先为孩子建一本小册，再把散落的错题收进来。' : !cards.length ? '录入第一张照片，就能开始整理与复习。' : due ? '先独立重做，再翻开答案核对。' : pool.unrev.length ? '目前有 ' + pool.unrev.length + ' 道未复习的题可练。' : '可以回顾重点题，或把新错题收进来。') + '</p>' +
      (exam ? '<div class="small today-exam">' +
        U.esc(exam.text) +
        ((exam.phase === 'final' || exam.phase === 'catchup' || exam.phase === 'normal')
          ? ' <button class="btn xs" data-a="examGo">进入考前突击</button>' : '') + '</div>' : '') +
      '</div><div class="today-actions">' +
      (!M.students().length ? '<button class="btn primary" data-a="newStu">＋ 新建学生</button>' :
        !cards.length ? '<button class="btn primary" data-a="ingest">📥 录入第一道题</button>' :
          due ? '<button class="btn primary" data-a="revDue">开始今日复习（到期 ' + due + '） →</button>' : '<button class="btn primary" data-a="revPick">开始复习 →</button>') +
      (M.students().length && cards.length ? '<div class="today-secondary"><button class="btn ghost sm" data-a="ingest">录入新错题</button><button class="btn ghost sm" data-a="paper">组卷打印</button></div>' : '') +
      '</div></section>' +

      '<div class="grid g4 today-kpis">' +
      kpi(0, '在册错题', dueB.inBook, arch ? '另有 ' + arch + ' 题已归档' : '浏览与筛选') +
      kpi(1, '到期待复习', due, (overdueMax ? '最长逾期 ' + overdueMax + ' 天' : '按建议日期') +
        (dueB.dueMastered ? ' · 另有 ' + dueB.dueMastered + ' 题已掌握' : '') +
        (dueB.duePending ? ' · ' + dueB.duePending + ' 题等批改' : '')) +
      kpi(2, '未办结待办', open.length, noCause ? '待口述错因 ' + noCause + ' 条' : '查看工作台') +
      kpi(3, '已掌握', mastered, '连续答对 2 次') +
      '</div>' +

      '<div class="grid g-21" style="margin-bottom:16px">' +
      /* ⚠ 2026-10-11（穷举扫描提示级）：待办为空时原先印成「今日待办 TOP0」——"TOP0" 是噪音。
         有 1 条以上才显示 TOPn；为空时直接写「今日待办」（下面就是"待办清零了"的空态）。 */
      '<div class="card"><div class="card-h"><b>今日待办</b><span class="hint">积压最久优先</span>' +
      /* ⚠ 2026-12-01（C3-1）：补上「＋ 记一条」的入口。
         此前 `acts.addPend` 在表里但**模板里 0 个使用点** ⇒ 这条动作**永远点不到**（死动作）。
         证据（全仓）：`data-a="addPend"` 在 src/app/js 全域 0 命中，只有 dash.js 的 acts 表里有那个键；
         而 pending.js 的 `anchor:'new'` 分支也没有对应实现（pending 只认 `pd-*` 的锚点 id）。
         现在两边都补齐：首页给入口（放在「今日待办」卡的卡头动作位，与「☰ 工作台」并列 ——
         待办的**两个**动作是"去看台账"与"记一条"，同属一件事，放在一处才不割裂），
         pending.js 侧把 `anchor:'new'` 接到真正的「＋ 记一条新待办」表单（addDialog）。
         ⚠ 为什么不删：`addPend` 的语义（首页直接记一条待办）是**这个产品该有**的入口 ——
           待办工作台本身就有「＋ 记一条新待办」按钮，但用户在首页看到"刚拿不准的题当场记进台账"
           这句话时，手边没有入口 ⇒ 入口缺失比死代码更伤。 */
      '<span class="card-act"><button class="btn sm ghost" data-a="addPend">＋ 记一条</button>' +
      '<button class="btn sm" data-a="pend">☰ 工作台（共 ' + open.length + '）</button></span></div>' +
      (top.length ? top.map(pendRow).join('') : '<div class="empty ready"><div class="e-ic">🎉</div><b>待办清零了</b>' +
        '<div class="e-sub">没有挂起的疑问。刚拿不准的题当场记进台账，回头一条都不会漏。</div>' +
         '<div class="e-act"><button class="btn sm" data-a="paper">🧾 去组一张重做卷</button>' +
        '<button class="btn sm" data-a="pend">📋 看看台账</button></div></div>') +
      '</div>' +

      '<div class="card"><div class="card-h"><b>复习进度</b>' +
      (starred ? '<button class="btn sm ghost" data-a="starred">★ 我的重点（' + starred + '）</button>' : '') + '</div>' +
      '<div class="stack" style="gap:12px">' +
      meterRow('未复习', unrev, dueB.inBook, 'var(--brand)') +
      meterRow('复习中·待批改', toDo, dueB.inBook, 'var(--warn)') +
      meterRow('已掌握', mastered, dueB.inBook, 'var(--ok)') +
      '</div><div class="row" style="margin-top:16px">' +
      (due ? '<button class="btn sm" data-a="revDue">只练到期（' + due + '）</button>' : '') +
      '<button class="btn sm" data-a="revPick">自选范围复习</button>' +
      (toDo ? '<span class="small muted">' + toDo + ' 题等待批改 → <button class="btn xs ghost" data-a="paper">录入对错</button></span>' : '') +
      '</div></div></div>' +

      '<div class="grid g-21 today-insights">' +
      '<div class="card"><div class="card-h"><b>学习热力</b><span class="hint">入册和复习均计入</span>' +
      '<span class="card-act">' +
      '<span class="seg sm" id="hmSeg">' +
      [[12, '近 12 周'], [26, '近 26 周'], [0, '近一年']].map(([w, t]) =>
        '<button data-w="' + w + '"' + (heatWeeks === w ? ' class="on"' : '') + '>' + t + '</button>').join('') +
      '</span>' +
      '</span></div>' +
      CTB.chart.heatmap(heat, { weeks: heatWeeks, streak, rangeLabel: heatWeeks === 0 ? '近一年' : ('近 ' + heatWeeks + ' 周') }) + '</div>' +
      '<div class="card"><div class="card-h"><b>学科盘面</b><span class="hint">掌握数 / 在册数</span>' +
      '<span class="card-act"><button class="btn sm ghost" data-a="stats">更多分析 →</button></span></div>' +
      subjBars(cards) + '</div></div>';

    const acts = {
      /* ⚠ 2026-10-11 修：revPick 原先传 `{queue:'pick'}`，而 review 视图的 pools 里没有 'pick' 这个题源
         ⇒ 用户点「进入复习流」直接「视图渲染出错 Cannot read properties of undefined (reading '1')」。
         "'pick' 的语义" = 没有到期题时让用户从**全部未复习**里选 ⇒ 正确题源是 'all'。
         （review 侧也已加未知题源兜底，两处都改是为了"语义正确 + 纵深防御"。） */
      revDue: () => S.route('review', { queue: 'due' }), revPick: () => S.route('review', { queue: 'all' }),
      /* ★ 2026-12-10（W-4）：首页「进入考前冲刺」→ 复习流的 exam 题源。 */
      examGo: () => S.route('review', { queue: 'exam' }),
      starred: () => S.route('bank', { starOnly: true }), bank: () => S.route('bank'),
      paper: () => S.route('paper'), pend: () => S.route('pending'), stats: () => S.route('stats'), ingest: () => S.route('ingest'),
      /* ⚠ 2026-12-01（C3-1）：`addPend` 此前在本表里但模板里没有使用点 ⇒ 死动作。
         现在模板里有了「＋ 记一条」按钮（见上方「今日待办」卡头），这个键**真正接上了线**。
         语义 = 跳到待办工作台并**直接打开「＋ 记一条新待办」表单**（pending.js 的 anchor:'new' 分支）。 */
      addPend: () => S.route('pending', { anchor: 'new' }),
      /* ★ 2026-10-23（BUG#1）：空库唯一入口 —— 没有学生时首页直接给「＋ 新建学生」 */
      newStu: () => S.newStudent(),
    };
    el.querySelectorAll('[data-a]').forEach(a => a.onclick = e => { e.preventDefault(); acts[a.dataset.a] && acts[a.dataset.a](); });
    el.querySelectorAll('.kpi').forEach(k => k.onclick = () => kacts[+k.dataset.k]());
    el.querySelectorAll('[data-anchor]').forEach(a => a.onclick = e => { e.stopPropagation(); S.route('pending', { anchor: 'pd-' + a.dataset.anchor }); });
    const hmSeg = U.$id('hmSeg');
    if (hmSeg) hmSeg.querySelectorAll('button').forEach(b => b.onclick = () => {
      heatWeeks = +b.dataset.w; U.lsSet('ctb2.heatWeeks', heatWeeks);
      hmSeg.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
      const card = hmSeg.closest('.card');
      const wrap = card && card.querySelector('.hm-wrap');
      const side = card && card.querySelector('.hm-side');
      /* 只换图表本身，不整页重绘：重绘会把滚动位置和焦点一起丢掉 */
      const tmp = document.createElement('div');
      tmp.innerHTML = CTB.chart.heatmap(heat, { weeks: heatWeeks, streak: streakNow(heat), rangeLabel: heatWeeks === 0 ? '近一年' : ('近 ' + heatWeeks + ' 周') });
      if (wrap && wrap.parentNode) wrap.parentNode.replaceChild(tmp.querySelector('.hm-wrap'), wrap);
      if (side && side.parentNode) side.parentNode.replaceChild(tmp.querySelector('.hm-side'), side);
    });
    /* ⚠ 提示产生在 render 体内是历史遗留：render 每次 S.render() 都跑（路由/主题/切学生/
       autoReload/落库后重绘），原来因此堆出 5 条一模一样的面板提示（见 shell.js S.toast 段注释）。
       现在靠 S.toast 的「同键去重 + 冷却窗」兜住：key 里带上题数，题数不变就只显示一次，
       题数变了才算新消息。
       ★ 2026-11-14（用户报障「每次进程序都有这条提示，又没地方要我更改」）：
       冷却窗只挡渲染风暴，挡不住「程序重启」——toastReg 在内存里，重启即清零 ⇒ 同一数量
       每次启动都弹一次。而且这个数字的闭环此前根本不存在：全仓没有一处把 causeConfirmed
       置回 true（界面上没有按钮、判分也不回写）⇒ 它永远数出几百张，提示永远弹。
       两条修法：
       ① 数量已确认过的（同数量且未被关闭过）记进 localStorage，程序重启也不再重复弹；
          题数变了（新录的题 / 真的确认了一些）才弹新的。
       ② 真正的闭环在复习流：孩子判分时填了「转折点」笔记 = 他口述了当时怎么想 ⇒
          该卡错因自动确认（review.js grade() 侧，见那边的注释）。 */
    if (needOral) {
      /* U.lsGet 本身已 JSON.parse 并带默认值，直接用对象；这里不必再手动 parse。 */
      const seenKey = 'ctb2.needOralSeen';
      const seen = U.lsGet(seenKey, {}) || {};
      if (!seen[needOral]) {
        seen[needOral] = 1;
        U.lsSet(seenKey, seen);
        S.toast('提示：' + needOral + ' 题错因未经孩子口述确认（复习判分时填「转折点」即自动确认；卡详情里有 ⚠ 标记）', 'warn', 6000, 'dash.needOral:' + needOral, 300000);
      }
    }
  };

  const stale = p => U.diffDays(p.raisedAt || U.today(), U.today());
  function kpi(k, label, n, sub) {
    /* n=0 的卡降权：4 张卡里 3 张是 0，却和「201 在册」一样黑一样粗 ⇒ 眼睛分不出哪张是空的。
       0 不是坏消息，只是「还没开始」，所以只降字重与颜色，不做红/警示色。 */
    return '<button class="card kpi hover' + (n ? '' : ' zero') + '" data-k="' + k + '" aria-label="' + label + ' ' + n + (k === 2 ? ' 条' : ' 题') + '，查看详情">' +
      '<span class="kpi-n num">' + n + '</span><span class="kpi-l">' + label + '</span><span class="kpi-x">' + U.esc(sub) + '</span></button>';
  }
  function meterRow(name, n, total, color) {
    return '<div class="meter"><span style="min-width:120px" class="small">' + name + '</span>' +
      '<div class="pbar"><i style="width:' + U.pct(n, total) + '%;background:' + color + '"></i></div><span class="mv">' + n + '</span></div>';
  }
  function streakNow(heat) {
    const v = heat || {}; let n = 0, d = new Date();
    if (!v[U.dstr(d)]) d.setDate(d.getDate() - 1);
    for (;;) { if (!v[U.dstr(d)] || n > 400) break; n++; d.setDate(d.getDate() - 1); }
    return n;
  }
  function subjBars(cards) {
    const g = {};
    const hadCards = cards.length > 0;
    for (const x of cards) {
      if (x.card.status === '已归档' || x.card.reviewStatus === '已归档') continue;
      const k = x.kid + '·' + x.subject; g[k] = g[k] || { n: 0, m: 0 }; g[k].n++; if (M.mastered(x.card)) g[k].m++;
    }
    const rows = Object.entries(g).map(([k, v]) => {
      const p = U.pct(v.m, v.n);
      return '<div class="kbar"><span class="kn">' + U.esc(k) + '</span><div class="pbar"><i style="width:' + p + '%;background:' + U.sjColor((k.split('·')[1] || '')) + '"></i></div><span class="kv2">' + v.m + '/' + v.n + '</span></div>';
    });
    if (rows.length) return rows.join('');
    if (hadCards) return '<div class="empty sm ready"><div class="e-ic">🗃️</div><b>此范围暂无在册题</b>' +
      '<div class="e-sub">此范围的题都已归档；归档题保留在题库与统计中，但不计入在册进度。</div>' +
      '<div class="e-act"><button class="btn sm" data-a="bank">查看题库</button></div></div>';
    return '<div class="empty sm ready"><div class="e-ic">📥</div><b>这个范围还没有题</b>' +
      '<div class="e-sub">题库当前为空或筛选只选中了没有卡的学生。</div>' +
      '<div class="e-act"><button class="btn sm" data-a="stats">看看全库统计</button></div></div>';
  }
  function pendRow(p) {
    const st = stale(p);
    return '<div class="lrow" data-anchor="' + U.esc(p.id) + '"><span class="tag ' + (st == null || st >= 3 ? 'bad' : 'gray') + '">' + U.esc(p.id) + '</span>' +
      '<div class="lr-main"><div class="lr-t">' + U.esc((p.question || '').slice(0, 64)) + '</div>' +
      '<div class="lr-x">' + U.esc([p.student, p.subject, p.kind].filter(Boolean).join('·')) + '　' + (M.ASK_IC[p.askWho] || '') + U.esc(p.askWho || '') + ' · 挂起 ' + U.daysText(st) + '</div></div>' +
      '<button class="btn xs">办 »</button></div>';
  }
})();
