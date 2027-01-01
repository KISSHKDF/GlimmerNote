/* 错题本 2.0 · 复习流（检索练习：先答后翻；判分口径=工具三态；落库仍走 _标记复习.mjs 唯一入口；
   a2 精神：不排期不推送——这里只是把「现在练什么、练完工具给什么建议日」讲清楚） */
(function () {
  const U = CTB.util, M = CTB.model, H = CTB.host, S = CTB.shell;
  const V = CTB.views.review = {};
  let reveal = false, noteVal = '', requeueWrong = U.lsGet('ctb2.rq', true), commitBusy = false;
/* ★ 2026-11-12（批次 4 / 答案遮罩）：两个"看得见但不许扫一眼就过"的开关。
   · longOpen：长答案（>400 字）默认折叠——它会把整屏撑满，翻页时反而看不到题；
   · maskOpen：遮罩风格为「模糊」时，答案先糊着，点一下才清晰（防"扫一眼就算会了"）。 */
let longOpen = false, maskOpen = false;
  let lastKey = null;   // 只在「换卡」时收起已翻开的答案；同卡重绘（主题/渲染）不吞状态
  /* ⚠ 2026-10-11（F-RB-4，中）：转折点笔记原先只存在 `noteVal` 这一个模块变量里，
     而 `card()` 每次重绘都执行 `noteVal = ''` ⇒ 翻答案后写下的笔记，遇到**任何**一次重绘
     （切主题 / autoReload 自动重读 / 落库后重绘 / 按 U 撤销）就被静默抹掉，
     判分时既看不到也不会随判分记入复习流水（探针实测 domBefore="我在这里拐错了" → domAfter=""）。
     现在按卡号存在 noteByKey 里：重绘原样回填，判分取用后清掉。 */
  let noteByKey = {}, noteSession = null;
  function inScope(s) {
    return !!s && (M.isAll() || s.queue.every(ref => ref.kid === M.student()));
  }
  /* ⚠ 2026-10-11（F-RB-9，高）：判分按钮的 onclick 是渲染时绑死在**那个 DOM 节点**上的。
     连点两下「对」时，第一下判完会重绘，但已脱离文档的旧节点仍然持有监听器，
     第二下就沿用到**下一题**上 ⇒ 实测 idx 0→2、results 两条「对」，
     而第二题用户**根本没翻开过答案**（等于凭空替孩子记了一个「对」并写进台账）。
     现在每颗按钮都带上渲染时那张卡的 key，grade() 先核对「还是不是同一张卡 / 答案是不是翻开着」。*/
  function grade(res, expectKey) {
    const s = M.session; if (!inScope(s) || M.sessionDone()) return;
    if (!reveal) return;                                       // 没翻开答案不许判分
    const x = s.queue[s.idx]; if (!x) return;
    if (expectKey && x.key !== expectKey) return;              // 陈旧按钮（渲染后已换卡）
    /* ★ 2026-11-14（口述确认闭环 · 用户报障「224 题错因未经孩子口述确认」永远弹）：
       孩子判分时填了「转折点」＝ 他口述了当时怎么想、在哪拐错 —— 这正是「错因口述确认」的定义。
       在此把口述写回本场判定（endSession → 批改 --note 已带转折点），并标记该卡错因已确认；
       落库侧（_标记复习.mjs 批改）见到 note 里有转折点 + 卡是 causeConfirmed=false 就置 true。
       没填转折点的不动（没口述就没确认，不代孩子确认）。 */
    /* ★ 2026-12-01：口述与「谁判的」**随判定事件一起落进 gradeLog**，
       由 `model.js::rebuildResults` 派生到 s.results。
       修前：判定写进 s.results 之后，这里再补写 note / causeConfirmedByNote；
       而「同一张卡判两次」时第二次会整条覆盖第一次 ⇒ 第一次的口述与 by 一起丢。
       现在：每次判定是一条独立事件，note/by/口述都挂在事件上 ⇒ 撤销与覆盖都不丢。 */
    M.sessionGrade(res, {
      requeue: requeueWrong,
      note: noteVal || '',
      causeConfirmedByNote: !!(noteVal && x.card.causeConfirmed === false),
    });
    delete noteByKey[x.key];
    reveal = false; noteVal = ''; longOpen = false; maskOpen = false;
    S.render();
  }
  /* F-47：causeLayer 只许进白名单类名（非 K/L/S 的取值此前直接进 class 属性位 = 属性逃逸面）。
     层归属与显示文本统一经 M.causeLayerOf / M.causeText（历史数据可能是「概念」「K1」等）。 */
  const layerCls = c => M.LAYER[M.causeLayerOf(c)] ? 'tag ' + M.causeLayerOf(c) : 'tag gray';
  /* ★ 2026-11-09 随机速测的洗牌缓存：**模块级**、键含 学生+学科+卡数 ——
     复核发现：放 setup() 闭包里时，任何整页重绘（切学生/自动重读/落库后重绘）都会重跑 setup
     ⇒ 随机池静默重洗，与"画界面不重抽、点「🎲 换一批」才重洗"的承诺矛盾。
     卡数进键 = 数据重读后卡集变了自动重洗（重洗可见，不是静默错配）。 */
  let randomCache = null;   // { key, list }
  let historyMode = false, historyRows = [], historyError = '', historyBusy = false;

  V.sub = () => M.session ? ('进行中 ' + Math.min(M.session.idx + 1, M.session.queue.length) + '/' + M.session.queue.length) : '选好范围，先答题再对答案';

  V.render = function (el) {
    if (noteSession !== M.session) {
      noteByKey = {}; noteSession = M.session; noteVal = ''; lastKey = null; reveal = false;
    }
    if (M.session && !inScope(M.session)) {
      reveal = false; lastKey = null;
      const owners = [...new Set(M.session.queue.map(x => x.kid))];
      const scope = owners.length === 1 && M.students().includes(owners[0]) ? owners[0] : '全部';
      el.innerHTML = '<div class="card empty ready"><b>另一位学生的复习尚未结束</b>' +
        '<div class="e-sub">上次进度已保留。请回到原范围继续、保存或结束，当前不会记录判分。</div>' +
        '<button class="btn primary" id="rvResumeScope">切回「' + U.esc(scope) + '」继续</button></div>';
      U.$id('rvResumeScope').onclick = () => { M.student(scope); S.render(); };
      return;
    }
    const key = M.session && !M.sessionDone() && M.session.queue[M.session.idx] ? M.session.queue[M.session.idx].key : null;
    if (key !== lastKey) { reveal = false; lastKey = key; longOpen = false; maskOpen = false; }
    if (!M.session && historyMode) return drawCramHistory(el);
    if (!M.session) return setup(el);
    if (M.sessionDone()) return summary(el);
    card(el);
  };

  /* ---------- 配置屏 ---------- */
  function setup(el) {
    const p = S.routeParam() || {};
    let src = p.queue || U.lsGet('ctb2.rvSrc', 'due');
    const all = M.cardsOf();
    const pool = M.reviewPool(all);
    const cards = pool.cards;
    const due = pool.due.slice().sort((a, b) => M.dueInfo(b.card).overdue - M.dueInfo(a.card).overdue);
    const unrev = pool.unrev.slice().sort((a, b) => String(a.card.sourceDate || '').localeCompare(b.card.sourceDate || ''));
    /* ⚠ 2026-10-25（同 bank.js:104 的同类错）：basketCards() 返回包装对象，必须取 .card。
       此前 `filter(M.canGroup)` 让"题源=组卷篮"永远空池。 */
    const basket = M.basketCards().filter(x => M.canGroup(x.card));
    /* ★ 2026-11-09 随机速测（对标公众号「火山错题本」第③页签的本地化版）：
       第 4 题源——从过准入的卡里随机抽，只在本屏对答案、不落库（session.quick 标记，结算屏分叉）。
       准入与既有三源同口径（只抽 M.canGroup 过了的卡），速测不落库但也不看未核验答案。 */
    const pools = { due: ['⏰ 到期优先', due], all: ['🗂 全部未复习', unrev], basket: ['🧾 已选题', basket], random: ['🎲 随机速测', cards] };
    pools.recent = ['近 7 天错题', M.recentMisses(cards)];
    /* ★ 2026-12-10（W-4 考前冲刺，对标 RemNote 官方 Exam Scheduler）：
       **只有配了考试计划才出现这个题源** —— 没有考试的孩子不该看到一个永远空的入口。
       计划无效/已过期时**不**挂这个池（由首页与设置处显式提示，不在这里假装能用）。 */
    const examPlan = M.examPlan();
    const examUsable = !!examPlan && (examPlan.phase === 'final' || examPlan.phase === 'catchup' || examPlan.phase === 'normal');
    if (examUsable) pools.exam = ['📅 考前突击', M.examPool(all)];
    /* ⚠ 2026-10-11 修（用户实测报错：总览点「进入复习流」→「视图渲染出错 Cannot read properties of undefined (reading '1')」）：
       总览的 CTA 走 `S.route('review', { queue: 'pick' })`，而 pools 只有 due/all/basket **没有 pick** ⇒
       下一行 `pools[src][1]` 直接 TypeError。侧栏切页不带参数（走 due）所以一直没暴露。
       这里加兜底：**任何未知题源都回落到 due**（含 localStorage 里残留的旧值），
       绝不让一个非法参数把整页打崩。 */
    if (typeof src !== 'string' || !Object.hasOwn(pools, src)) src = 'due';
    /* ⚠ 自动切换必须**跳过 exam**（2026-12-10）：冲刺池在常规期只出到期题，空池是**正常语义**
       （说明"这一科现在没有该复习的"），不该被悄悄换成"全部未复习"——那会把没掌握的题
       当成冲刺计划的一部分塞给孩子，与 RemNote "final review period" 的口径相反。 */
    if (src === 'due' && pools.due[1].length === 0 && pools.all[1].length) src = 'all';   // 到期池空着不拦人：自动切未复习
    const subjects = ['全部', ...new Set(M.cardsOf().map(x => x.subject))];
    let sj = p.subject || U.lsGet('ctb2.rvSj', '全部');
    if (!subjects.includes(sj)) { sj = '全部'; U.lsSet('ctb2.rvSj', sj); }
    const normalizeCap = v => Number.isFinite(v) && v > 0 ? U.clamp(Math.trunc(v), 1, 60) : 15;
    let cap = normalizeCap(U.lsGet('ctb2.rvCap', 15));
    let alternate = U.lsGet('ctb2.rvAlternate', true) !== false;
    const scopedPool = key => key === 'exam' || sj === '全部' ? pools[key][1] : pools[key][1].filter(x => x.subject === sj);

    /* 正常退出/准入警示要与当前学科筛选同范围；否则题源列表已按学科缩小，说明却仍报全学科数字。 */
    function poolInScope() {
      const subject = src === 'exam' ? examPlan.subject : sj;
      if (subject === '全部') return pool;
      return Object.fromEntries(Object.entries(pool).map(([name, list]) => [name, list.filter(x => x.subject === subject)]));
    }

    /* 随机池：洗牌结果按 学生+学科+卡数 记忆（模块级缓存，见文件头注）——
       画界面/切选项不重抽；点「🎲 换一批」或数据集变化才重洗。 */
    function shuffle(list) {
      const a = list.slice();
      for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; }
      return a;
    }
    function poolList() {
      if (src === 'random') {
        const key = M.student() + '|' + sj + '|' + JSON.stringify(cards.map(x => [x.key, x.card]));
        if (!randomCache || randomCache.key !== key) {
          const base = sj === '全部' ? cards : cards.filter(x => x.subject === sj);
          randomCache = { key, list: shuffle(base) };
        }
        return randomCache.list;
      }
      /* 考前冲刺：池子本身已按计划里的学科筛过 ⇒ **不再叠加**学科筛选
         （否则用户把学科切到别的科目就会得到一个"看着坏了"的空池）。 */
      return scopedPool(src);
    }
    function poolNotes() {
      const scope = poolInScope();
      const normal = [];
      if (scope.mastered.length) normal.push('已掌握 <b class="num">' + scope.mastered.length + '</b> 题');
      if (scope.archived.length) normal.push('已归档 <b class="num">' + scope.archived.length + '</b> 题');
      return (normal.length ? '<div class="small muted">' + normal.join('、') + '，不进入常规复习（正常状态）。</div>' : '') +
        (scope.blocked.length ? '<div class="small rv-warn">⚠ 另有 <b class="num">' + scope.blocked.length + '</b> 题暂不可练（准入校验未通过或不在册）——<button class="btn xs ghost" data-a="bank">去题库查看具体状态</button></div>' : '');
    }
    /* 空态三段式（沿用总览的设计语言：图标 +「现在是什么状态」+「所以你可以做什么」+ 一个可点下一步）。
       本仓铁律「空真不得报通过」：必须分清是**被筛掉/被门禁拦掉**还是**本来就没有**。
       ⚠ 2026-10-11（F-RB-12，中）：此前可练题 0 时界面只有一句「0 题进场」+ 一颗禁用按钮，
       用户读到的不是「为什么没题」而是「界面坏了」（探针实测 emptyEls=0、无 .ready、按钮 disabled）。 */
    function emptyBox() {
      const scope = poolInScope();
      const others = Object.keys(pools).filter(k => k !== src && scopedPool(k).length);
      if (!all.length) return '<div class="empty ready"><div class="e-ic">📚</div><b>这个范围还没有题</b>' +
        '<div class="e-sub">当前学生档里一张错题卡都没有——不是被筛掉，是题库这个范围本来就是空的。先切到有数据的学生，或去题库浏览确认导入情况。</div>' +
        '<div class="e-act"><button class="btn sm" data-a="allStu">看全部学生</button><button class="btn sm" data-a="bank">去题库浏览</button></div></div>';
      if (!cards.length) return '<div class="empty ready"><div class="e-ic">' + (scope.blocked.length ? '🔒' : '✅') + '</div><b>这个范围暂时没有可练的题</b>' +
        '<div class="e-sub">' + (scope.blocked.length ? '暂不可练的题数及已掌握、已归档数量见下方说明。可到题库逐张查看具体状态。' : '题目都已掌握或已归档，不需要进入常规复习。可到题库查看。') + '</div>' +
        '<div class="e-act"><button class="btn sm primary" data-a="bank">去题库查看</button></div></div>';
      return '<div class="empty ready"><div class="e-ic">🧺</div><b>这个「题源 × 学科」组合是空的</b>' +
        '<div class="e-sub">题源「' + U.esc(pools[src][0]) + '」' + (sj !== '全部' ? '配学科「' + U.esc(sj) + '」' : '') +
        '筛下来 0 题（本范围内可练共 <b class="num">' + scope.cards.length + '</b> 题）。换一个题源、或把学科切回「全部」就能开始。</div>' +
        '<div class="e-act">' + (sj !== '全部' ? '<button class="btn sm primary" data-a="sjAll">学科切回全部</button>' : '') +
        (others.length ? '<button class="btn sm' + (sj === '全部' ? ' primary' : '') + '" data-a="pool" data-v="' + others[0] + '">切到「' + U.esc(pools[others[0]][0]) + '」（<b class="num">' + scopedPool(others[0]).length + '</b> 题）</button>' : '') +
        '<button class="btn sm" data-a="bank">去题库浏览</button></div></div>';
    }
    function draw() {
      const list = poolList();
      const q = list.slice(0, cap);
      el.innerHTML =
        '<div class="rv"><div class="card"><div class="card-h"><b>🔁 开始复习</b><span class="hint">先自己重做 → 翻开对答案 → 记录对错</span></div>' +
        '<div class="stack">' +
        '<div><div class="small muted rv-lbl">题源</div><div class="seg" id="rvSrc" style="flex-wrap:wrap">' +
        Object.entries(pools).map(([k, v]) => '<button data-v="' + k + '"' + (k === src ? ' class="on"' : '') + '>' + v[0] + '<span class="cnt">' + scopedPool(k).length + '</span></button>').join('') + '</div></div>' +
        '<div><div class="small muted rv-lbl">' + (src === 'exam' ? '学科 · 按考试计划：' + U.esc(examPlan.subject) : '学科') + '</div><div class="chips" id="rvSj"' + (src === 'exam' ? ' hidden' : '') + '>' +
        subjects.map(s => '<span class="chip' + (s === sj ? ' on' : '') + '" role="button" tabindex="0" data-v="' + U.esc(s) + '">' + U.esc(s) + '</span>').join('') + '</div></div>' +
         '<details class="advanced-options"><summary>调整练习选项</summary><div class="opt-row"><div class="opt-item">本次上限 <input type="number" id="rvCap" min="1" max="60" value="' + cap + '" class="rv-cap"> 题</div>' +
        '<label class="opt-item"><input type="checkbox" id="rvIle"' + (alternate ? ' checked' : '') + '> 学科交错（同科不连排）</label>' +
         '<label class="opt-item"><input type="checkbox" id="rvRq"' + (requeueWrong ? ' checked' : '') + '> 判错的题队尾再做一遍</label></div></details>' +
        (H.mode !== 'shell' ? '<div class="pp-note">当前是' + ({ server: '浏览器（服务端通道）', offline: '离线' }[H.mode] || '未知') + '模式：可以练习，但判分结果不能写入题库。请用 <b>拾光小册.exe</b> 桌面版保存本次复习。</div>' : '') +
        /* ★ 2026-12-10（W-4 考前冲刺）：考试计划入口。**只写 localStorage，不落库、不走壳通道**
           （计划是"这次考前怎么练"的临时意图，不是题库数据；换机器/清缓存就该重新设）。
           设置项直接内联在这里而不是新开页面：它只影响这一个题源，多一层跳转反而藏起来。 */
         '<details class="advanced-options"' + (examPlan ? ' open' : '') + '><summary>📅 考试计划（考前突击题源）' +
        (examPlan && (examPlan.phase === 'final' || examPlan.phase === 'catchup' || examPlan.phase === 'normal')
          ? ' · ' + U.esc(examPlan.subject) + ' ' + U.esc(examPlan.date) + '（还有 ' + examPlan.daysLeft + ' 天）' : '') +
        '</summary><div class="opt-row">' +
        '<div class="opt-item">学科 <select id="rvExamSj" class="bk-sort" aria-label="考试学科">' +
        '<option value="">（不设计划）</option>' +
        subjects.filter(s => s !== '全部').map(s => '<option value="' + U.esc(s) + '"' +
          (examPlan && examPlan.subject === s ? ' selected' : '') + '>' + U.esc(s) + '</option>').join('') +
        '</select></div>' +
        '<div class="opt-item">考试日期 <input type="date" id="rvExamDate" value="' +
        U.esc(examPlan && U.parseDay(examPlan.date) != null ? examPlan.date : '') + '"></div>' +
        '</div>' +
        (examPlan && examPlan.phase === 'invalid' ? '<div class="small rv-warn">⚠ ' + U.esc(examPlan.text) + '</div>' : '') +
        (examPlan && examPlan.phase === 'over' ? '<div class="small muted">' + U.esc(examPlan.text) + '</div>' : '') +
        '<div class="small muted">考前 3 天内：这一科全部可练题都进队列（对标 RemNote 的"终末复盘"）；' +
         '考前 3–7 天：先清到期题与还没掌握的题。计划只存在本机浏览器里，不进题库、不上传。</div></details>' +
         '<div class="small muted">考前突击单独保存练习与撤销，不改建议复习日、掌握与长期能力。正式复习仍用「到期优先 / 全部未复习 / 已选题」。</div>' +
         '<button class="btn sm" id="rvCramHistory">📒 突击记录与撤销</button>' +
        '</div></div>' +
        '<div class="card">' + (q.length ?
          '<div class="row"><div class="rv-grow"><b class="num">' + q.length + '</b> 题进场' +
          /* ★ 2026-12-10（W-4）：考前冲刺题源的说明就是计划那句话（含距考试天数与阶段口径），
             其余题源保持原有说明文案不变。 */
          '<div class="small muted">' + (src === 'exam'
            ? U.esc(examPlan ? examPlan.text : '') + ' 本场是独立突击，保存后长期复习排程保持原样。'
            : src === 'due' ? '按建议复习日期排序，逾期较久的题优先。'
              : src === 'basket' ? '在题库选入的题，直接在屏幕上重做；也可以到组卷页打印。'
                : src === 'recent' ? '近 7 天最后一次正式判分为错或半对，最近的排在前面。仅加练，不写复习记录、不改建议日。'
                : src === 'random' ? '从可练的题里随机抽，答完只在本屏对答案，<b>不计入复习记录</b>，下次建议日期保持原样。'
                  : '未复习的题按入册顺序排列。') + '</div>' +
          poolNotes() +
          '</div>' +
          (src === 'random' ? '<button class="btn" id="rvReshuffle">🎲 换一批</button>' : '') +
          '<button class="btn primary" id="rvStart">▶ 开始（空格=翻答案 · 1/2/3=判分）</button>' +
          '<button class="btn" id="rvPaper">改用纸质卷（打印重做）</button></div>' :
          emptyBox() + poolNotes() + '<div class="row rv-empty-act"><span class="small muted">屏幕练不了时，也可以直接把题印成纸质卷重做：</span><button class="btn" id="rvPaper">改用纸质卷（打印重做）</button></div>') +
        '</div></div>';
      el.querySelectorAll('#rvSrc button').forEach(b => b.onclick = () => { src = b.dataset.v; U.lsSet('ctb2.rvSrc', src); draw(); });
      /* 键盘可达（F-RB-7）：chip 此前是裸 span（tabIndex -1），Tab 永远到不了 ⇒ 键盘用户筛不了学科 */
      el.querySelectorAll('#rvSj .chip').forEach(b => {
        b.onclick = () => { sj = b.dataset.v; U.lsSet('ctb2.rvSj', sj); draw(); };
        b.onkeydown = e => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); b.click(); }
        };
      });
      const acts = {
        bank: () => S.route('bank'),
        paper: () => S.route('paper'),
        sjAll: () => { sj = '全部'; U.lsSet('ctb2.rvSj', sj); draw(); },
        allStu: () => { M.student('全部'); S.render(); },
        pool: b => { src = b.dataset.v; U.lsSet('ctb2.rvSrc', src); draw(); },
      };
      el.querySelectorAll('[data-a]').forEach(b => b.onclick = () => (acts[b.dataset.a] || (() => { }))(b));
      const capEl = U.$id('rvCap');
      if (capEl) capEl.onchange = e => { cap = normalizeCap(+e.target.value); U.lsSet('ctb2.rvCap', cap); draw(); };
      U.$id('rvIle').onchange = e => { alternate = e.target.checked; U.lsSet('ctb2.rvAlternate', alternate); };
      /* 两个控件必须允许分步填写。保留有学科但未填日期的草稿，由 model 显示 invalid；
         重入 setup 才能重算 examPlan/pools，不能只 draw 闭包里的旧题源。 */
      const exSj = U.$id('rvExamSj'), exDate = U.$id('rvExamDate');
      if (exSj && exDate) {
        const saveExam = () => {
          const subject = String(exSj.value || '').trim();
          const date = String(exDate.value || '').trim();
          if (!subject) { U.lsDel(M.EXAM_KEY); }
          else { U.lsSet(M.EXAM_KEY, { subject: subject, date: date }); }
          U.lsSet('ctb2.rvSrc', subject && U.parseDay(date) != null ? 'exam' : 'due');
          S.render();
        };
        exSj.onchange = saveExam;
        exDate.onchange = saveExam;
      }
      U.$id('rvRq').onchange = e => { requeueWrong = e.target.checked; U.lsSet('ctb2.rq', requeueWrong); };
      const rs = U.$id('rvReshuffle');
      if (rs) rs.onclick = () => { randomCache = null; draw(); };
      const st = U.$id('rvStart');
      if (st) st.onclick = () => {
        if (M.session || U.$id('rvStart') !== st) return;
        const ile = U.$id('rvIle').checked;
        let list = q;
        if (ile) list = interleave(list);
        M.startSession(list, { quick: src === 'random' || src === 'recent', cram: src === 'exam' });
        /* ★ 2026-11-09 随机速测：场级标记——结算屏据此走"不落库"分叉（不写台账、不弹"判定丢失"）。 */
        S.render();
      };
      const pEl = U.$id('rvPaper'); if (pEl) pEl.onclick = () => S.route('paper');   // 空态分支可能不带它
      const history = U.$id('rvCramHistory'); if (history) history.onclick = () => { historyMode = true; loadCramHistory(); S.render(); };
    }
    draw();
  }
  async function loadCramHistory() {
    if (historyBusy) return;
    historyBusy = true; historyError = '';
    try {
      const r = await H.mark('突击记录', {});
      if (!r || r.code !== 0) throw new Error(String(r && (r.err || r.out) || '读取失败'));
      const parsed = JSON.parse(String(r.out || '').trim());
      if (!parsed || parsed.ok !== true || !Array.isArray(parsed.batches)) throw new Error('突击记录格式无效');
      historyRows = parsed.batches;
    } catch (e) { historyError = '突击记录读取失败：' + String(e.message || e); }
    finally { historyBusy = false; if (S.currentRoute() === 'review' && !M.session) S.render(); }
  }
  function drawCramHistory(el) {
    const rows = historyRows.filter(b => M.isAll() || b.student === M.student()).slice().reverse();
    el.innerHTML = '<div class="card"><div class="card-h"><b>📒 突击记录与撤销</b></div>' +
      '<p class="small muted">仅记录独立突击练习；不计入正式复习次数、掌握或能力，不改变下次建议日期。撤销保留原记录与撤销事件。</p>' +
      '<div class="row"><button class="btn" id="cramBack">← 返回复习</button><button class="btn" id="cramRefresh"' + (historyBusy ? ' disabled' : '') + '>' + (historyBusy ? '读取中…' : '重读突击记录') + '</button></div>' +
      (historyError ? '<p role="alert">' + U.esc(historyError) + '；修复后点重读。当前列表可能不是最新数据。</p>' : '') +
      (rows.length ? rows.map(b => '<div class="row" style="margin-top:12px;flex-wrap:wrap"><b class="num">' + U.esc(b.paperId) + '</b>' +
        '<span>' + U.esc(b.student + ' · ' + b.subject + ' · ' + b.date) + '</span>' +
        '<span>' + U.esc((b.items || []).length + ' 题 · ' + b.status) + '</span>' +
        '<span class="small muted">' + U.esc(Object.entries(b.results || {}).map(([id, result]) => id + '=' + result).join('、')) + '</span>' +
        (b.status === '已记录' && !historyError ? '<button class="btn sm" data-cram-undo="' + U.esc(b.paperId) + '">撤销这次突击</button>' : '') + '</div>').join('')
        : '<p class="muted">' + (historyBusy ? '正在读取…' : historyError ? '暂不能确认记录数量。' : '当前范围还没有突击记录。') + '</p>') + '</div>';
    U.$id('cramBack').onclick = () => { historyMode = false; S.render(); };
    U.$id('cramRefresh').onclick = () => { loadCramHistory(); S.render(); };
    el.querySelectorAll('[data-cram-undo]').forEach(b => b.onclick = async () => {
      const paper = b.dataset.cramUndo;
      if (!await S.confirm({ title: '撤销这次突击？', bodyText: paper + '\n保留练习与撤销记录。长期复习状态保持原样。', ok: '撤销突击', danger: true })) return;
      b.disabled = true;
      try {
        const r = await H.mark('撤突击', { paper, date: U.today(), by: S.kidMode() ? '孩子' : '家长' });
        if (!r || r.code !== 0) throw new Error(String(r && (r.err || r.out) || '撤销失败'));
        S.toast('已撤销突击：' + paper, 'ok');
        await loadCramHistory();
      } catch (e) { S.toast('撤销失败：' + String(e.message || e), 'bad', 10000); b.disabled = false; }
    });
  }
  function interleave(list) {
    const bySj = Object.create(null); for (const x of list) (bySj[x.subject] = bySj[x.subject] || []).push(x);
    const out = []; let go = true;
    while (go) { go = false; for (const k in bySj) if (bySj[k].length) { out.push(bySj[k].shift()); go = true; } }
    return out;
  }

  /* ---------- 下一建议日预告 ----------
     ⚠ 2026-10-11（F-RB-1，高）：此前这里自带一张表（M.LADDER=[1,3,7,15,…]）现算天数，
     而工具的唯一实现在 `_标记复习.mjs:181 intervalOf`（对 → LADDER_OK=[7,15,30,60,90]）。
     探针实测：全库 143 张可练卡 passStreak 全为 0，答对时界面写「下次≈1天后」，
     工具真正写进 nextDue 的是 **7 天** —— 在孩子做题的界面上承诺了一个错 6 天的日期，
     也是「视图里重算判据」的实证。现在一律走 M.previewIntervalOf（model 侧与工具同口径的唯一实现）。 */
  function previewIv(card, res) { return M.previewIntervalOf(card, res); }

  /* ---------- 单卡屏 ---------- */
  function card(el) {
    const s = M.session, x = s.queue[s.idx], c = x.card;
    const index = s.idx;
    const current = () => M.session === s && s.idx === index && inScope(s);
    const total = s.queue.length;
    const cnt = { '对': 0, '半对': 0, '错': 0 };
    for (const k in s.results) cnt[s.results[k].res]++;
    const staleDays = U.diffDays(c.sourceDate || U.today(), U.today());
    const imgForQ = c.stem || null;
    noteVal = noteByKey[x.key] || '';        // 本卡笔记回填（F-RB-4：重绘不再吞输入）
    const skippedN = M.sessionSkippedCount();
    /* 计数为 0 时降权：0 和 3 都上彩色徽章时，一眼看不出「这场其实还什么都没判」 */
    const ztag = (cls, label, n) => '<span class="tag ' + (n ? cls : 'gray') + ' num">' + label + ' ' + n + '</span>';
    el.innerHTML =
      '<div class="rv">' +
      '<div class="rv-bar"><button class="btn sm ghost" id="rvAbort">✕ 退出</button>' +
      '<div class="rv-prog"><i style="width:' + (s.idx / total * 100) + '%"></i></div>' +
      '<span class="small num rv-pos">' + (s.idx + 1) + ' / ' + total + '</span>' +
      /* ★ 2026-11-12（批次 3 / UX-11）：孩子模式开关。判据留在 CSS 一处（`body[data-kid="1"] .adm`），
         本页的家长向元素一律带 `adm` —— 新增元素忘了带，会被 tests\neg-kid-mode.cjs 的清单断言拦住。 */
      '<button class="btn sm ghost" id="rvKid" title="孩子模式：只留题面 / 答案 / 对错，隐藏错因码·入册天数·批次号·排程预测">' +
      (S.kidMode() ? '👀 家长视图' : '👦 孩子模式') + '</button>' +
      /* ★ 批次 4 / 答案遮罩：风格切换（'full' ↔ 'blur'），存 localStorage、不落库 */
      '<button class="btn sm ghost" id="rvMask" title="答案遮罩风格：「模糊」会先把答案糊住，点一下才清晰——防扫一眼就算会">' +
      (S.maskStyle() === 'blur' ? '🌫 遮罩：模糊' : '👁 遮罩：直显') + '</button></div>' +
      '<div class="row small"><span class="adm">' + ztag('ok', '对', cnt['对']) + ztag('warn', '半对', cnt['半对']) + ztag('bad', '错', cnt['错']) + '</span>' +
      '<span class="muted num">· 已坚持 ' + s.idx + ' 题</span>' +
      (skippedN ? '<span class="tag gray num">已跳过 ' + skippedN + '</span>' : '') +
      '<span class="tb-sp"></span><button class="btn xs ghost" id="rvUndo">↶ 撤上一题 (U)</button></div>' +

      '<div class="card rv-card">' +
      '<div class="rv-meta adm"><span class="tag sj" style="background:' + U.sjColor(x.subject) + '">' + U.esc(x.kid + '·' + x.subject) + '</span>' +
      '<b class="num">' + U.esc(c.id) + '</b><span class="tag gray">' + U.esc(c.type || '题目') + '</span>' +
      '<span class="diff-' + U.esc(c.difficulty) + ' diff-tag">' + U.esc(c.difficulty || '') + '</span>' +
      '<span class="' + layerCls(c) + '">' + U.esc(M.causeText(c)) + '</span>' +
      (c.errorCount > 1 ? '<span class="tag bad num">重做错过 ' + c.errorCount + ' 次</span>' : '') +
      (staleDays > 0 ? '<span class="tag gray num">入册 ' + staleDays + ' 天</span>' : '') +
      (M.dueInfo(c).code === 'due' ? '<span class="tag bad">' + M.dueInfo(c).label + '</span>' : '') + '</div>' +

      '<div class="rv-q">' +
      /* F-27/F-57/F-58：题干唯一实现（白名单净化 + 相对图解析到卡片目录 + fig 兜底） */
      '<div class="stembox"' + (M.stemHtmlSafe(c) ? '' : ' style="white-space:pre-wrap"') + '>' + (M.stemHtmlSafe(c) || U.esc(c.question)) + '</div>' +
      (imgForQ ? '<div class="rv-fig"><img class="rv-img" src="' + U.esc(H.asset(imgForQ)) + '" alt="题干图"></div>' : '') +
      (!c.stemHtml && !imgForQ && c.img ? '<div class="rv-fig"><img class="rv-img rv-blur" src="' + U.esc(H.asset(c.img)) + '" alt=""><div class="small muted rv-figcap">此题只有原卷图（带作答笔迹），翻开后才可见高清版</div></div>' : '') +
      '</div>' +

      '<div class="row rv-actions">' +
      (reveal ? '' : '<button class="btn primary rv-reveal" id="rvReveal">🎯 我答完了 → 翻开对答案（空格）</button>') +
      '<button class="btn" id="rvSkip">跳过本题 (N)</button>' +
      (c.img ? '<button class="btn ghost sm" id="rvImg" title="原卷图（含当时笔迹）">🖼 原卷</button>' : '') +
      '</div>' +
      (reveal ? revealBox(c, noteByKey[x.key] || '') : '') +
      '</div></div>';

    U.$id('rvAbort').onclick = async () => {
      /* 2026-10-25 换 S.confirm：壳里原生 confirm 不可见且冻结整页（见 shell.js S.confirm 注释） */
      if (current() && await S.confirm({ title: '退出并清空本场判定？', body: '未落库的判分将丢失。', ok: '退出并清空', danger: true }) && current()) { M.discardSession(); S.render(); }
    };
    /* ⚠ 2026-10-11（F-22）：此前 `splice(idx,1)` +「idx 回退」——跳过队尾那题时 idx 退 1，
       会**重新显示上一道已判过的题**（判定还在 results 里），用户以为跳题没生效。
       现在：用 skipped 集合标记、idx 单调前进（不改题目顺序，撤销栈的语义也保持不变）。 */
    U.$id('rvSkip').onclick = () => {
      if (!current()) return;
      /* ★ 2026-12-01：跳过改走 `M.sessionSkip`（进统一事件栈）——
         修前跳过只动 s.skipped + idx，撤销栈认不出它 ⇒「跳过 → 撤销」会退回**上一题**
         而不是那道被跳过的题（语义错位）。 */
      M.sessionSkip();
      S.render();
    };
    U.$id('rvUndo').onclick = () => { if (current()) { M.sessionUndo(); S.render(); } };
    /* ★ 2026-10-31（codex D04，已复现）：**按钮可能不存在**（`c.img` 为 null 时不渲染 `rvImg`），
       而这里无条件取 `.onclick` ⇒ TypeError ⇒ S.render 的 try/catch 把整个做题界面换成
       "视图渲染出错"，且异常发生在翻答案/判分按钮绑定**之前**（连判分都点不了）。
       `c.img` 为 null 是**合法常态**：`生成状态.mjs` 里 `o.img = fs.existsSync(原卷截图.jpg) ? … : null`，
       没截图的卡（只有题干.html、AI 直接出的题）就是没有。相邻的 rvReveal 早就判空了，这里漏掉。 */
    const rvImgBtn = U.$id('rvImg');
    if (rvImgBtn) rvImgBtn.onclick = () => S.lightbox([Object.assign({ src: H.asset(c.img), rel: c.img, title: c.id + ' 原卷（含笔迹，仅核对用）',
      chips: '<span class="tag warn">' + U.esc(c.id) + '</span>', q: c.question,
      hint: '判分前核对：红笔订正处即当时错误点。此图含答案，只在翻开后用。' }, M.origOf(c))]);
    const rv = U.$id('rvReveal'); if (rv) rv.onclick = () => { if (!current()) return; reveal = true; S.render(); };
    /* ★ 批次 3 / UX-11：孩子模式开关。⚠ 仍按本文件的老教训判空——`$id` 取不到就是 null。 */
    const kidBtn = U.$id('rvKid'); if (kidBtn) kidBtn.onclick = () => S.toggleKidMode();
    /* ★ 批次 4 / 答案遮罩：风格切换按钮（同样判空） */
    const maskBtn = U.$id('rvMask'); if (maskBtn) maskBtn.onclick = () => S.toggleMaskStyle();

    if (reveal) {
      /* 回填本卡已写的转折点（F-RB-4）：重绘不再吞掉用户输入 */
      const nb = U.$id('rvNote');
      if (nb) {
        nb.value = noteVal;
        nb.oninput = e => { if (!current()) return; noteVal = e.target.value; noteByKey[x.key] = noteVal; };
      }
      /* 判分按钮带上「渲染时那张卡的 key」：换卡后的陈旧点击一律作废（F-RB-9） */
      el.querySelectorAll('[data-grade]').forEach(b => b.onclick = () => current() && grade(b.dataset.grade, x.key));
      /* ★ 批次 4 / 答案遮罩：三个新控件的绑定（一律判空——本文件吃过"无条件取 .onclick"的亏） */
      const bLong = U.$id('rvLong'); if (bLong) bLong.onclick = () => { longOpen = !longOpen; S.render(); };
      const bUnmask = U.$id('rvUnmask'); if (bUnmask) bUnmask.onclick = () => { maskOpen = true; S.render(); };
      const bRemask = U.$id('rvRemask');
      if (bRemask) bRemask.onclick = () => { reveal = false; maskOpen = false; longOpen = false; S.render(); };
    }
  }

  /* ★ 2026-11-12（批次 4 / 答案遮罩，借 obsidian-mistake-notebook 的思路）：三件事——
     ① 长答案（>400 字）默认**折叠**：它会把整屏撑满，翻页时反而看不到题；
     ② 遮罩风格「模糊」时答案先糊着，**点一下才清晰**（那次点击是明确的"我要看了"）；
     ③ 「🙈 重新遮住」把答案收回去、退回到题面，逼自己再想一遍（与 U 的"撤销上一题"不同）。 */
  const LONG_ANS = 400;
  function revealBox(c, note) {
    const ans = String(c.answer || '');
    const long = ans.length > LONG_ANS;
    const shown = (long && !longOpen) ? ans.slice(0, LONG_ANS) + '…' : ans;
    const masked = S.maskStyle() === 'blur' && !maskOpen;
    return '<div class="reveal">' +
      '<div class="ans-wrap' + (masked ? ' masked' : '') + '"' + (masked ? ' id="rvUnmask" title="点一下看清答案（遮着是为了不让你扫一眼就过）"' : '') + '>' +
      '<div class="ans"><b>正确答案：</b>' + U.esc(shown || '—') + '</div>' +
      (long ? '<div class="small" style="margin:2px 0 6px"><button class="btn xs ghost" id="rvLong">' +
        (longOpen ? '收起答案' : '展开完整答案（共 ' + ans.length + ' 字）') + '</button></div>' : '') +
      /* 逐空行（唯一实现 M.slotAnswerLine）——复习流是判分的地方，N 个空只给一条文字答案
         就没法逐空核对（2026-11-08 用户报障：题干 3 个空、答案只给一个）。 */
      M.slotAnswerLine(c) +
      '<div class="wrong-ans"><b>当时错答：</b>' + U.esc(c.studentAnswer || '—') + '</div>' +
      '</div>' +
      (masked ? '<div class="small muted rv-maskhint">🙈 答案已遮罩 —— 点上面那块（或按 M）看清</div>' : '') +
      '<div class="cause-box"><span class="adm ' + layerCls(c) + '">' + U.esc(M.causeText(c)) + ' ' + (M.LAYER[M.causeLayerOf(c)] ? M.LAYER[M.causeLayerOf(c)].name : '') + '</span>' +
      '<div class="cause-x">' + U.esc(c.causeDesc || '（无错因说明）') + '</div>' +
      (c.causeConfirmed === false ? '<div class="small cause-warn adm">⚠ 错因未经孩子口述确认，判分前先问问当时怎么想的</div>' : '') + '</div>' +
      (c.img ? '<div class="ans-fig"><img class="rv-img rv-img-s" src="' + U.esc(H.asset(c.img)) + '" alt="原卷核对"></div>' : '') +
      '<input type="text" id="rvNote" class="rv-note" value="' + U.esc(note || '') + '" placeholder="转折点（可选，随判分记入复习流水）：我想到哪一步、在哪拐错？">' +
      '<div class="grades">' +
      '<button class="btn xs ghost" id="rvRemask" title="把答案收回去、退回题面，逼自己再想一遍（快捷键 B）">🙈 重新遮住 (B)</button>' +
      /* 随机速测不落库 ⇒ 不承诺"下次≈N天"（界面承诺与实际行为同口径；正常场次文案不变）。
         ★ 2026-11-12（批次 3 / UX-11）：**孩子模式**下同样不显示"下次≈N 天"——
         那是排程承诺（家长向信息），自评时看到它会诱导"挑好判的判对"（与 UX-10 同源）。 */
      (M.session && (M.session.quick || M.session.cram) || S.kidMode()
        ? '<button class="btn ok gr-yes" data-grade="对">✓ 对 (1)</button>' +
          '<button class="btn warn gr-half" data-grade="半对">◐ 半对 (2)</button>' +
          '<button class="btn danger gr-no" data-grade="错">✗ 错 (3)</button>'
        : '<button class="btn ok gr-yes" data-grade="对">✓ 对 · 下次≈' + previewIv(c, '对') + '天后 (1)</button>' +
          '<button class="btn warn gr-half" data-grade="半对">◐ 半对 · 下次≈3天 (2)</button>' +
          '<button class="btn danger gr-no" data-grade="错">✗ 错 · 下次≈1天 (3)</button>') +
      '</div></div>';
  }

  /* ---------- 键盘（做题界面的主通道） ----------
     ⚠ 2026-10-11（F-RB-5，中）焦点陷阱实测：焦点停在「跳过本题」上按空格时，
     keydown 里的 `preventDefault()` **拦不住 button 的空格激活**——浏览器对 button 的 Space
     是在 **keyup** 上派 click（探针实测 kdPrevented=true 而 kuPrevented=false，
     结果 idx 0→1：一次空格「翻开了答案」**并且**「跳过了这题」）。
     现在：keydown 处理过的那次空格，在 keyup 上再吞一次，保证「空格=翻答案」这条契约唯一。
     ⚠（F-RB-6，中）Esc 此前在复习流里完全无反应（探针实测 sessionAfter=true、route 仍是 review）——
     一个「做题界面」没有 Esc 退出途径。现在 Esc 交给同一个 ✕ 退出按钮（带确认，复用唯一实现）。
     ⚠ e.repeat：按住 1/N/U 会连发，此前会连判/连跳好几题（与 F-RB-9 同族）。 */
  let spaceHandled = false;
  document.addEventListener('keydown', e => {
    if (!inScope(M.session) || CTB.shell.currentRoute() !== 'review') return;
    if (!U.$id('view') || U.$id('drawerWrap').hidden === false || U.$id('lightbox').hidden === false || U.$id('paletteWrap').hidden === false) return;
    if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
    if (e.repeat) return;                                    // 按住不放不连发
    if (e.key === 'Escape') { const b = U.$id('rvAbort'); if (b) b.click(); return; }
    if (M.sessionDone()) return;
    if (e.key === ' ') {
      if (!reveal) { e.preventDefault(); spaceHandled = true; reveal = true; S.render(); }
      return;                                                // 已翻开：空格不再做别的
    }
    if (reveal && ['1', '2', '3'].includes(e.key)) {
      e.preventDefault();
      const x = M.session.queue[M.session.idx];
      grade(['对', '半对', '错'][+e.key - 1], x && x.key);     // 带当前卡 key（F-RB-9 同款防护）
      return;
    }
    /* ★ 批次 4 / 答案遮罩：B = 重新遮住（收回答案、退回题面再想一遍）；M = 模糊风格下看清 */
    if (e.key.toLowerCase() === 'b' && reveal) { e.preventDefault(); reveal = false; maskOpen = false; longOpen = false; S.render(); return; }
    if (e.key.toLowerCase() === 'm' && reveal && S.maskStyle() === 'blur' && !maskOpen) { e.preventDefault(); maskOpen = true; S.render(); return; }
    if (e.key.toLowerCase() === 'n') { const b = U.$id('rvSkip'); if (b) b.click(); return; }
    if (e.key.toLowerCase() === 'u' || e.key === 'ArrowLeft') { M.sessionUndo(); reveal = false; S.render(); }
  });
  /* keyup 兜底：把我们已处理掉的那次空格从 button 的激活路径上摘掉（F-RB-5） */
  document.addEventListener('keyup', e => {
    if (e.key !== ' ' || !spaceHandled) return;
    spaceHandled = false;
    e.preventDefault();
  });

  /* ---------- 结算屏 ---------- */
  function summary(el) {
    const s = M.session;
    const cnt = { '对': 0, '半对': 0, '错': 0 };
    const rows = [];
    for (const k in s.results) { const r = s.results[k]; cnt[r.res]++; rows.push(r); }
    /* ⚠ 2026-10-11（F-RB-8，中）：跳过的题此前在结算屏**完全不可见**（探针实测 4 题队列判 1 跳 3，
       结算屏只写「本场结束 · 1 题已判」）⇒ 用户以为本场就是 1 题，剩下 3 题不知去向，
       而「再来一场」又会把它们原样捞回来。现在：说清跳过几题，并给一个「只练跳过的」下一步。*/
    const skippedN = M.sessionSkippedCount();
    const skippedRefs = (() => {
      const seen = {}, out = [];
      for (const x of s.queue) { if (s.skipped && s.skipped[x.key] && !seen[x.key]) { seen[x.key] = 1; out.push(x); } }
      return out;
    })();
    /* ⚠ BUG-12（高·判定丢失）修复：
       `endSession` 会在「组卷成功、批改失败」时把该组判定搬进 `s.committed` 并从 `results` 摘走。
       原先这里只数 `rows = results`，于是这一屏会说"这场没有判定任何题"、
       而落库按钮的条件又是 `rows.length` ⇒ **按钮消失、判分永久丢失且无入口可补**
       （实测复现：判 2 题 → 组卷成功 → 批改失败 → rows=0 → 无按钮）。
       现在：凡"还有东西没写回台账"（results 或 committed 任一非空）都当作**待落库**，
       并把 committed 里已建批次的那几题显式列出来，让用户看得见"已建批、待补批改"。 */
    const pendingN = M.sessionPendingCount();
    const heldRows = [];
    for (const gk in (s.committed || {})) for (const r of ((s.committed[gk] && s.committed[gk].list) || [])) heldRows.push({ r: r, paperId: s.committed[gk].paperId });
    const ztag = (cls, label, n, big) => '<span class="tag ' + (n ? cls : 'gray') + ' num"' + (big ? ' style="font-size:var(--fs-md)"' : '') + '>' + label + ' <b>' + n + '</b></span>';
    el.innerHTML =
      '<div class="rv"><div class="card rv-done">' +
      '<div class="big">🏁</div><b class="rv-done-t">本场结束 · <span class="num">' + rows.length + '</span> 题已判' +
      (skippedN ? '<span class="muted rv-done-sk">（另 <span class="num">' + skippedN + '</span> 题跳过未判）</span>' : '') + '</b>' +
      '<div class="row rv-done-cnt">' + ztag('ok', '对', cnt['对'], 1) + ztag('warn', '半对', cnt['半对'], 1) + ztag('bad', '错', cnt['错'], 1) + '</div>' +
      '<div class="small muted rv-done-x">' + (s.quick
        ? '加练速测——本屏判分只帮你核对思路，<b>不写入复习记录</b>（建议日与组卷池都没动）。要计入复习请用「到期优先 / 全部未复习」的场。'
        : s.cram ? '📅 考前突击——仅保存本场练习，不改建议复习日、长期掌握、Elo 与正式复习统计。'
          : '「对」累计连对 2 次 = 已掌握；「错」下次建议回到 1 天档') + '</div>' +
      (heldRows.length ?
        '<div class="rv-rows"><div class="row small" style="color:var(--warn)"><b>已建批、待补批改 ' + heldRows.length + ' 题</b>' +
        '<span class="muted">上一轮试卷已保存，但结果未写入；点下面的「保存本次复习」只补录对错，不会重复建卷。</span></div>' +
        heldRows.map(h => '<div class="row small rv-row"><b class="num">' + U.esc(h.r.id) + '</b>' +
        '<span class="tag ' + (h.r.res === '对' ? 'ok' : h.r.res === '半对' ? 'warn' : 'bad') + '">' + h.r.res + '</span>' +
        '<span class="muted rv-row-k">' + U.esc(h.r.kid + '·' + h.r.subject) + '</span>' +
        '<span class="muted">批次 ' + U.esc(h.paperId) + '</span>' +
        (h.r.note ? '<span class="muted" title="' + U.esc(h.r.note) + '">✎ 转折点</span>' : '') +
        /* ★ 2026-11-13（批次 4 / UX-10）：这一条是**谁判的**。孩子自评的记录会显式标出来——
           家长扫一眼就知道哪些"对"是自评来的（数据自证，不用互相猜）。 */
        (h.r.by ? '<span class="muted rv-by" title="这次判分是谁做的">' + U.esc(h.r.by) + '判</span>' : '') + '</div>').join('') + '</div>' : '') +
      (rows.length ?
        '<div class="rv-rows">' + rows.map(r =>
          '<div class="row small rv-row"><b class="num">' + U.esc(r.id) + '</b>' +
          '<span class="tag ' + (r.res === '对' ? 'ok' : r.res === '半对' ? 'warn' : 'bad') + '">' + r.res + '</span>' +
          '<span class="muted rv-row-k">' + U.esc(r.kid + '·' + r.subject) + '</span>' +
          (r.note ? '<span class="muted" title="' + U.esc(r.note) + '">✎ 转折点</span>' : '') +
          (r.by ? '<span class="muted rv-by" title="这次判分是谁做的">' + U.esc(r.by) + '判</span>' : '') + '</div>').join('') + '</div>'
        : (heldRows.length ? '' :
          '<div class="empty ready sm"><div class="e-ic">📝</div><b>这场没有判定任何题</b>' +
          '<div class="e-sub">' + (skippedN ? '你把这 ' + skippedN + ' 题都跳过了，没有产生任何判定，所以没有东西要写回台账。' : '队列是空的，没有产生任何判定。') + '</div>' +
          '<div class="e-act">' + (skippedN ? '<button class="btn sm primary" id="rvRedoSkipped">只练这 ' + skippedN + ' 题</button>' : '') +
          '<button class="btn sm" id="rvMore2">重选范围</button></div></div>')) +
      '</div>' +
      (H.mode === 'shell' && pendingN && !s.quick ?
        '<div class="card"><div class="row"><div class="rv-grow"><b>' + (s.cram ? '保存本次突击' : '保存本次复习') + (heldRows.length ? '（待补对错 ' + heldRows.length + ' 题）' : '') + '</b><div class="small muted">' +
        (s.cram ? '保存独立练习记录，可在「突击记录与撤销」撤销；长期复习状态保持原样。' : '保存后更新复习记录和下次建议日期；已有试卷不会重复创建。') + '</div></div>' +
        '<button class="btn" id="rvDrop">丢弃本次判分</button><button class="btn primary" id="rvCommit">💾 ' + (s.cram ? '保存本次突击' : '保存本次复习') + '</button></div></div>' : '') +
      (skippedN && (rows.length || heldRows.length) ? '<div class="card"><div class="row"><div class="rv-grow"><b>还有 <span class="num">' + skippedN + '</span> 题跳过了</b>' +
        '<div class="small muted">跳过的题不会进本场判定（既不入账也不改变建议日），下次还会被捞出来。</div></div>' +
        '<button class="btn" id="rvRedoSkipped">只练这 ' + skippedN + ' 题</button></div></div>' : '') +
      '<div class="row"><button class="btn" id="rvMore">再来一场</button><span class="tb-sp"></span></div></div>';
    const c1 = U.$id('rvCommit'); if (c1) c1.onclick = () => { if (M.session === s && inScope(s)) return commit(); };
    const d1 = U.$id('rvDrop'); if (d1) d1.onclick = async () => {
      if (commitBusy) return S.toast('正在保存，请等待收据后再操作', 'warn');
      if (M.session === s && inScope(s) && await S.confirm({ title: '丢弃本次判分？', body: '未保存的判分将清空，题库和已有复习记录不会删除。', ok: '丢弃', danger: true }) && M.session === s && !commitBusy) { M.discardSession(); S.render(); }
    };
    /* ★ 2026-10-31（codex D02，已复现）：**"离开本场"必须与"丢弃不写"同口径**。
       三个入口**无条件** `M.session = null` —— 判分（含 BUG-12 那种"已建批、待补批改"的
       committed 信息）当场清空且不可恢复。用户点"再来一场"时的心理是"再做一场"，
       不是"把这场的判定扔了"，这是**静默丢数据**（本仓纪律：失败必须可见，删除必须确认）。
       修法：凡是还有未写回台账的东西（`M.sessionPendingCount() > 0`）就先问，
       与 rvDrop 用同一个 S.confirm 口径（壳里原生 confirm 会冻整页，只能用 S.confirm）。 */
    const leaveSession = async (next) => {
      if (commitBusy) return S.toast('正在保存，请等待收据后再操作', 'warn');
      /* 随机速测本来就"不落库"：判定不写台账是设计行为，不是丢失 ⇒ 不弹"判定会丢"确认。
         正常场次的口径不变（有未写回判定必须先问）。 */
      const pend = s.quick ? 0 : M.sessionPendingCount();
      if (pend > 0) {
        const ok = await S.confirm({
          title: '还有 ' + pend + ' 条判分尚未保存',
          body: '现在离开将丢掉这 ' + pend + ' 条本次判分，不会更新复习记录或建议日期。<br><br>点「取消」返回后，可以先保存本次复习。',
          ok: '仍然丢弃', danger: true,
        });
        if (!ok) return;
      }
      if (M.session !== s || !inScope(s) || commitBusy) return;
      M.discardSession();
      if (typeof next === 'function') next();
      S.render();
    };
    U.$id('rvMore').onclick = () => leaveSession();
    const m2 = U.$id('rvMore2'); if (m2) m2.onclick = () => leaveSession();
    el.querySelectorAll('#rvRedoSkipped').forEach(b => b.onclick = () => {
      if (!skippedRefs.length) return;
      /* 速测场的"只练跳过的"必须继承速测身份，否则新场会静默变成可落库的正常场。 */
      const wasQuick = !!s.quick, wasCram = !!s.cram;
      leaveSession(() => { M.startSession(skippedRefs, { quick: wasQuick, cram: wasCram }); });
    });
  }

  /* 工具侧拦截的**人话理由**（唯一实现）
     ⚠ 2026-10-25 修（用户实测报障，原话「这是什么意思？」）：
     这个弹窗原先把理由**写死**成一句「盲解 / 答案来源未归档」。后来新增的「防重复组卷」门禁
     也抛进同一个 catch ⇒ 弹窗把真实原因（「最近 7 天印过卷」）说成盲解/答案来源，
     用户既看不懂、也不知道该等什么。现在按工具原文分类，认不出来的才说「工具门禁」。 */
  function gateReason(msg) {
    const m = String(msg || '');
    if (/防重复组卷拦截/.test(m)) return '最近 7 天内印过卷（防重复印卷门禁）';
    if (/作答契约门禁/.test(m)) return '答案不全或图上作答未登记（作答契约门禁）';
    if (/答案来源门禁/.test(m)) return '答案缺第二来源（答案来源门禁）';
    if (/盲解/.test(m)) return '盲解未通过或结论已失效（盲解门禁）';
    return '工具门禁';
  }

  async function commit() {
    /* ★ 2026-11-09 纵深闸：随机速测场永不落库。当前唯一入口 rvCommit 的渲染条件已含 !s.quick
       （不可达），这行防未来新增入口绕过结算屏分支直接落库。 */
    if (M.session && M.session.quick) return;
    const submitting = M.session;
    /* ⚠ 2026-10-11（F-RB-2，高）：双击「落库」此前会**并发跑两遍 endSession**——
       两次都在第一个 await（mark('组卷')）之前读到了同一份 results，于是同一批题
       组了**两张卷**、回录两次（探针实测：组卷 ids=M0027,M0028 出现 2 次、批改 2 次）。
       台账里就会多出一张永远停在「待批改」的卷，孩子收到两张一样的卷。
       现在两道闸：① 入口重入直接返回；② 按钮立刻置灰（不等重绘）。 */
    if (commitBusy) return;
    /* ⚠ BUG-12（高）：原先只判 `results` 非空，而"组卷成功、批改失败"的判定已搬进 `committed`
       ⇒ 这一句会直接 return "本场还没有任何判定"，把用户**唯一**的补救入口堵死。
       判据改为"还有没有任何东西没写回台账"（results ∪ committed）。 */
    if (!M.sessionPendingCount()) { S.toast('本场还没有任何判定，无需落库', 'warn'); return; }
    /* F-39：门禁降级时先让用户知情再落库（工具侧判据仍在跑，可能被拒）
       2026-10-25 换 S.confirm：壳里原生 confirm 不可见且冻结整页 */
    if (!M.healthOk() && !await S.confirm({
      title: '⚠ 数据源降级，仍要落库吗？',
      body: U.esc(M.healthText()) + '<br><br>这道门禁现在是「读不到」而不是「通过了」。继续落库可能被工具拒。',
      ok: '仍要落库', danger: true,
    })) return;
    if (M.session !== submitting || !inScope(submitting) || commitBusy) return;
    commitBusy = true;
    const isCram = !!(M.session && M.session.cram);
    const cb = U.$id('rvCommit'); if (cb) { cb.disabled = true; cb.textContent = '⏳ 保存中…'; }
    S.toast('正在保存本次复习…');
    /* 用户在「防重复印卷」确认框里选「仍要落库」后，本场后续重试一律带 --force */
    let allowForce = false;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const papers = await M.endSession({ force: allowForce });
        /* ⚠ 2026-10-25 修（实测：判定被剔空后旧代码报绿色「已落库」）：
           endSession 返回 [] 表示**这一趟什么都没写进台账**（要么全被剔除、要么本来就没内容）。
           旧代码无条件 `S.toast('已落库：' + (... || '（剩余判定此前已入账）'))` ⇒ 用户看到"已落库"，
           其实判分已经丢了、台账一个字节没变。现在分开说，并把"判定已丢"讲明白。 */
        if (!papers.length) {
          commitBusy = false; M.discardSession();
          S.toast('本场没有写入任何内容（判定已在剔除时作废，台账未改动）', 'warn', 12000);
          S.render();
          return;
        }
        S.toast('已保存本次' + (isCram ? '突击（长期复习状态未改）' : '复习') + '：' + papers.join('；'), 'ok', 8000);
        commitBusy = false; M.discardSession();
        S.regenBackground();          // 非阻塞：后台重建磁盘快照（壳侧写闸排队）
        S.render();
        return;
      } catch (e) {
        if (isCram) {
          commitBusy = false;
          S.toast(String(e.message || e), 'bad', 12000); S.render(); return;
        }
        /* ⚠ 2026-10-11（F-21，高）：此前从**错误文本**里正则捞 `[MPLCEY]\d{4}`，命中即建议剔除。
           错误信息里出现批次号（P20261011 会命中 `P\d{4}`）或任何无关卡号时，会把与失败**无关**的
           判定一起从本场删掉（静默少落库）。现在两道闸：① 捞到的编号必须**确实在本场 results 里**；
           ② 只剔这些 id，且剔除前要求条数一致（不一致说明只是文本碰撞，不剔）。
           ⚠ 2026-10-12（BUG-05·同源·高）：本库有 31 个卡号跨学生重号，按**裸 id** 剔除会连
           另一个孩子的判定一起删掉。现在一律用完整键 `kid|id` 传给 sessionDrop；
           且**跨学生歧义的 id 直接拒绝剔除**（宁可让用户重试，也不静默删别人的判定）。
           结构化契约（壳返回 blocked:[ids]）见修复说明「需 Lead 接手」。 */
        const mineRows = M.session ? Object.values(M.session.results) : [];
        for (const gk in ((M.session && M.session.committed) || {})) for (const r of ((M.session.committed[gk] && M.session.committed[gk].list) || [])) mineRows.push(r);
        const mine = new Set(mineRows.map(r => r.id));
        const ids = [...new Set(String(e.message).match(/[MPLCEY]\d{4}/g) || [])].filter(id => mine.has(id));
        /* 歧义检查：同一裸 id 在本场命中多张卡（跨学生重号）⇒ 不能盲剔 */
        const ambiguous = ids.filter(id => M.sessionAmbiguous(id) > 1);
        const safeIds = ids.filter(id => !ambiguous.includes(id));
        const still = mineRows.filter(r => safeIds.includes(r.id));
        if (ambiguous.length) {
          commitBusy = false;
          S.toast('工具报出的 ' + ambiguous.join('、') + ' 在本场命中多张卡（两孩子同号），为免删错已**不剔除**。请到组卷工作台按批次号「撤批」后重做。', 'bad', 12000);
          S.render(); return;
        }
        const reason = gateReason(e.message);
        /* ① 防重复印卷：它的"剔除"没有意义（要的是"现在别练"或"确实要练"），
              所以给一颗「仍要落库」（--force，工具会打告警留痕），而不是把判定删掉。 */
        if (safeIds.length && /防重复组卷拦截/.test(String(e.message)) && !allowForce) {
          if (await S.confirm({
            title: '这些题最近印过（' + safeIds.length + ' 题）',
            body: '<b>' + U.esc(safeIds.join('、')) + '</b><br><br>' +
              '它们最近 7 天内已经印过卷，工具按「防重复印卷」拦下了。<br>' +
              '如果这些题的<b>建议复习日已经到期</b>（本该练的），选「仍要落库」即可；' +
              '否则建议选「取消」，等它们到期后再练（到期后这道门禁会自动放行）。<br>' +
              '<span class="small muted">工具原文：' + U.esc(String(e.message).slice(0, 300)) + '</span>',
            ok: '仍要落库', danger: true,
          })) { allowForce = true; continue; }
          commitBusy = false;
          S.toast('已取消落库：这些题等建议复习日到期后再练（到期后自动放行）', 'warn', 12000);
          S.render(); return;
        }
        /* ② 本场判定**全部**在拦下的名单里 ⇒ 剔除等于白练，不给这个选项 */
        if (safeIds.length && still.length && still.length === mineRows.length) {
          commitBusy = false;
          S.toast('这 ' + safeIds.length + ' 题就是本场全部判定（原因：' + reason + '）。剔掉等于本场白练，已不做剔除；判定保留在屏幕。' +
            '请按工具原文处理后重试。', 'bad', 14000);
          S.render(); return;
        }
        if (safeIds.length && still.length === safeIds.length &&
          await S.confirm({
            title: '工具门禁拦下 ' + safeIds.length + ' 题',
            body: '<b>' + U.esc(safeIds.join('、')) + '</b>（原因：' + U.esc(reason) + '）<br>' +
              '要把这些题从本场剔除、其余继续落库吗？<br>' +
              '<span class="small muted">取消 = 中止落库，判定保留在屏幕；被剔的判定会作废（本场不再写回）</span><br>' +
              '<span class="small muted">工具原文：' + U.esc(String(e.message).slice(0, 300)) + '</span>',
            ok: '剔除并继续',
          })) {
          /* 不把复习判定塞进 `pending.localSet` —— 那个库键是**待办编号 T###**，
             混入 kid|id 会让待办工作台出现打不开的条目（2026-10-12 修）。
             判定本来就在 `s.committed` 里，结算屏会把它连批次号一起列出来，用户点「落库」即可补批改。 */
          /* F-RB-10：剔除必须同时剪掉 committed 里那一组的 list，否则整组被剔空时
             endSession 会退回 committed.list 把被拦题又捞回来重新批改（永远失败、批次永久停待批改） */
          const n = M.sessionDrop(still.map(r => r.kid + '|' + r.id));
          S.toast('已剔除 ' + n + ' 题（本场将不再写回它们），重试落库…', 'warn');
          continue;
        }
        commitBusy = false;
        S.toast('落库未完成：' + e.message, 'bad', 10000);
        S.render();
        return;
      }
    }
    commitBusy = false; S.render();
  }
})();
