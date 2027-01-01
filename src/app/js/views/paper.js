/* 错题本 2.0 · 组卷工作台（题源=勾选篮 or 筛选直入；排卷走「答案折叠」：重排题干+自适应答题区；
   打印/落账分开两步：先「生成可打印卷」纸面重做（b1），回录才动台账；泄答案防线沿用 v1） */
(function () {
  const U = CTB.util, M = CTB.model, H = CTB.host, S = CTB.shell;
  const V = CTB.views.paper = {};
  let sheet = null;           // {scope, title, refs:[x], opts}
  let mode = 'compose';       // compose | preview | ledger
  let composeDraft = null, gradeGeneration = 0, commitBusy = false;

  V.sub = () => mode === 'ledger' ? '历史试卷与录入对错' : (sheet ? '卷「' + sheet.title + '」' + sheet.refs.length + ' 题' : '已选 ' + M.basketCount() + ' 题');

  V.onParam = function (p) { if (p && p.reset) { mode = 'compose'; sheet = null; composeDraft = null; } };

  V.render = function (el) {
    /* 顶栏切档只触发重绘。卷面属于生成它的选题槽（含「全部」），不能在新档
       继续打印/保存旧卷；已发起的提交仍由 commitPaper 持有自己的卷和槽。 */
    if (sheet && sheet.scope !== M.student()) {
      if (mode === 'preview') mode = sheet.batch ? 'ledger' : 'compose';
      sheet = null;
    }
    if (mode === 'ledger') return ledgerView(el).catch(e => console.error('[paper] 台账渲染失败：', e));
    if (mode === 'preview' && sheet) return previewView(el);
    composeView(el);
  };
  function steps(current) {
    return '<ol class="workflow-steps" aria-label="组卷步骤">' + ['选题', '预览试卷', '保存记录', '打印', '录入对错'].map((name, i) =>
      '<li' + (i === current ? ' aria-current="step"' : i < current ? ' class="done"' : '') + '>' + name + '</li>').join('') + '</ol>';
  }

  /* ---------- 配卷 ---------- */
  function composeView(el) {
    const basket = M.basketCards();
    const blocked = basket.filter(x => !M.canGroup(x.card));
    const subjects = [...new Set(M.cardsOf().map(x => x.subject))];
    const kids = [...new Set(basket.map(x => x.kid))];
    const draft = composeDraft && composeDraft.scope === M.student() ? composeDraft : {};
    const defTitle = (kids.join('、') || M.student()) + '错题重做卷 ' + U.today();   /* 默认卷名跟篮子走，不缓存旧学生 */
    el.innerHTML =
      steps(0) + '<div class="paper-layout">' +
      '<div class="card paper-options" style="align-self:start"><div class="card-h"><b>🧾 试卷设置</b></div>' +
      '<div class="stack" style="gap:12px">' +
      '<label class="opt-item" style="flex-wrap:wrap" for="ppTitle">试卷名称 <input type="text" id="ppTitle" style="flex:1;min-width:0;width:100%" value="' + U.esc(draft.title == null ? defTitle : draft.title) + '"></label>' +
      '<label class="opt-item" style="flex-wrap:wrap" for="ppForm">题面样式 <select id="ppForm" style="min-width:0;width:100%"><option value="stem">清晰印刷版（推荐）</option><option value="img">干净题干图片（缺图时用印刷版）</option></select></label>' +
      '<label class="opt-item"><input type="checkbox" id="ppAns" checked> 准备独立答案册，供家长批改</label>' +
      '<label class="opt-item"><input type="checkbox" id="ppInter" checked> 打乱同学科题目顺序</label>' +
      '<details class="paper-guidance"><summary>排版与题序说明</summary><p>按题型自动留答题区。题序只在生成预览时打乱一次，试卷、答案册和录入对错保持一致。</p></details>' +
      '</div></div>' +

      '<div class="card paper-selection"><div class="card-h"><b>🎯 已选题（' + basket.length + '）</b>' +
      '<span class="hint">从题库点「选入试卷」，或用下方按钮快速选题</span>' +
      '<span class="card-act">' +
      (H.mode === 'shell' ? '' : '<span class="small muted">浏览模式：试卷可预览、打印，复习记录需桌面版保存</span>') +
      '<button class="btn sm ghost" id="ppClear"' + (basket.length ? '' : ' disabled') + '>清空选择</button>' +
      '<button class="btn sm" id="ppPrev"' + (basket.length ? '' : ' disabled') + '>预览试卷</button></span></div>' +

      '<div class="stack" style="gap:10px">' +
      '<div id="ppRepeat"></div>' +
      (blocked.length ? '<div class="pp-note">⚠ ' + blocked.length + ' 题还需复核，暂不能保存到待批改：' + blocked.map(x => U.esc(x.card.id) + (M.admitWhy(x.card) ? '（' + U.esc(M.admitWhy(x.card)) + '）' : '')).join('、') + '</div>' : '') +
      '<div class="row"><span class="small muted">快速选题：</span>' +
      '<button class="btn xs" data-auto="due">全部到期题</button>' +
      '<button class="btn xs" data-auto="err">错2次以上的</button>' +
      subjects.map(s => '<button class="btn xs" data-auto="sj:' + U.esc(s) + '">' + U.esc(s) + '未复习</button>').join('') +
      '</div>' +
      /* ★ 2026-12-10（组卷难度按 ability 动态）：把"按孩子水平选题"做成一个**明确的入口**。
         判据全部在 `M.pickByAbility`（纯函数、可测），本页只负责收题数与回执，
         不在这里算任何难度 —— 视图里重算判据是本仓反复踩过的坑（M.LADDER 那次同型）。 */
      '<div class="row" style="align-items:center;gap:8px;flex-wrap:wrap">' +
      '<span class="small muted">按水平自动选题：</span>' +
      '<input type="number" id="ppAbleN" min="1" max="40" value="10" class="rv-cap" aria-label="按水平选几题" style="width:4.5em"> 题' +
      '<button class="btn sm" id="ppAble">⚖ 按当前水平挑（' + Math.round(M.ABLE_LO * 100) + '–' + Math.round(M.ABLE_HI * 100) + '% 把握）</button>' +
      '<span class="small muted">只从"已过组卷准入"的题里挑；预测把握落在窗口内的优先，学科轮转不偏科</span>' +
      '</div>' +
      '<div class="small muted">按当前学生分别保存选题。清空或移出只取消选择，不会删除题库卡片。</div>' +
      (basket.length ? '<div class="pp-lines">' + basket.map((x, i) => line(x, i)).join('') + '</div>'
        : '<div class="empty"><div class="e-ic">🧾</div><b>还没有选题</b><div class="e-sub">去题库点「选入试卷」，或点上面的快速选题。选好后即可预览。</div></div>' +
        '<div class="row"><button class="btn" data-go="bank">📚 去题库选题</button></div>') +
      '</div></div></div>' +

      /* 底部操作条（rc.5 找回 v1 的浮动条：下一步去哪，永远摆在眼前） */
      '<div class="card pp-basket" style="margin-top:16px"><div class="row">' +
      '<b style="font-size:16px">已选 <span class="num" style="color:var(--brand)">' + basket.length + '</span> 题</b>' +
      '<span class="small muted">下一步先看题面和答案册，再保存、打印</span>' +
      '<span class="tb-sp"></span>' +
      '<button class="btn ghost" id="pbClear2"' + (basket.length ? '' : ' disabled') + '>清空选择</button>' +
      '<button class="btn" id="pbLedger2">📒 历史试卷 / 录入对错</button>' +
      '<button class="btn primary" id="pbPrev2"' + (basket.length ? '' : ' disabled') + '>下一步：预览试卷 →</button>' +
      '</div></div>';

    U.$id('ppForm').value = draft.form || 'stem';
    U.$id('ppAns').checked = draft.ans !== false;
    U.$id('ppInter').checked = draft.inter !== false;
    const remember = () => { composeDraft = { scope: M.student(), title: U.$id('ppTitle').value, form: U.$id('ppForm').value, ans: U.$id('ppAns').checked, inter: U.$id('ppInter').checked }; };
    U.$id('ppTitle').oninput = remember;
    ['ppForm', 'ppAns', 'ppInter'].forEach(id => { U.$id(id).onchange = remember; });
    U.$id('ppClear').onclick = () => { remember(); M.basketClear(); sheet = null; S.render(); };
    el.querySelectorAll('[data-auto]').forEach(b => b.onclick = () => {
      const v = b.dataset.auto;
      let list = [];
      if (v === 'due') list = M.cardsOf().filter(x => M.dueInfo(x.card).code === 'due' && M.canGroup(x.card));
      else if (v === 'err') list = M.cardsOf().filter(x => (x.card.errorCount || 1) >= 2 && M.canGroup(x.card));
      else { const sj = v.slice(3); list = M.cardsOf().filter(x => x.subject === sj && !x.card.reviewCount && M.canGroup(x.card)); }
      const before = M.basketCount();
      const cur = new Set(M.basket()); list.forEach(x => cur.add(x.kid + '|' + x.card.id)); M.basketSet([...cur]);
      S.toast('新选入 ' + (M.basketCount() - before) + ' 题，已选共 ' + M.basketCount() + ' 题', 'ok');
      remember(); S.render();
    });
    U.$id('ppPrev').onclick = goPreview;
    /* ★ 2026-12-10：按水平自动选题。候选池 = 当前范围的可练池（`M.reviewPool` 已排除
       已掌握/已归档/准入不过），因此这里**不再**自己过滤门禁 —— 只有一份判据。 */
    const ableBtn = U.$id('ppAble');
    if (ableBtn) ableBtn.onclick = () => {
      remember();
      const nEl = U.$id('ppAbleN');
      const n = U.clamp(parseInt((nEl && nEl.value) || '10', 10) || 10, 1, 40);
      const pool = M.reviewPool(M.cardsOf()).cards;
      if (!pool.length) return S.toast('这个范围没有可练的题（已掌握/已归档/准入未过的都不算）', 'warn');
      const picked = M.pickByAbility(pool, n);
      if (!picked.length) return S.toast('没有挑出合适的题', 'warn');
      const cur = new Set(M.basket());
      const before = M.basketCount();
      picked.forEach(x => cur.add(x.kid + '|' + x.card.id));
      M.basketSet([...cur]);
      const pr = M.paperPredict(picked);
      S.toast('按当前水平挑入 ' + picked.length + ' 题（预计能做对约 ' + Math.round(pr.expected) + ' 题 · ' + pr.pct + '%）；'
        + '本次新增 ' + (M.basketCount() - before) + ' 题，已选共 ' + M.basketCount() + ' 题', 'ok', 9000);
      S.render();
    };
    U.$id('pbPrev2').onclick = goPreview;
    U.$id('pbClear2').onclick = () => { remember(); M.basketClear(); sheet = null; S.render(); };
    U.$id('pbLedger2').onclick = () => { mode = 'ledger'; S.render(); };
    function goPreview() {
      remember();
      /* 2026-10-16（P20261015-01 事故根因之一）：preview 模式下再次 goPreview 会**重新洗牌**——
         同一张卷预览一次、入账一次，中间任何一次重进预览都可能换序 ⇒ 卷面/答案册/台账三序分裂。
         现在：同一份 sheet 已存在且**题目集合**没变时，保留既有顺序（比集合不比顺序——洗牌后
         两者本就不同序）；要换序就「清空」重选或改篮子内容。 */
      const now = M.basketCards().filter(x => M.canGroup(x.card));
      const sameSet = sheet && sheet.refs && sheet.refs.length === now.length &&
        sheet.refs.every(x => now.some(y => y.kid === x.kid && y.card.id === x.card.id));
      if (sameSet) {
        sheet.title = U.$id('ppTitle').value.trim() || defTitle;
        sheet.form = U.$id('ppForm').value; sheet.ans = U.$id('ppAns').checked;
        S.toast('沿用这份试卷的题序，修改选题后可重新生成。', 'ok');
        mode = 'preview'; S.render(); return;
      }
      const refs = now;
      /* ⚠ 2026-10-28：这里原先写死一句「（都未过盲解？）」——实测抓到打脸场景：某个学生库里
         10 张卡**盲解全部已过**，被拦的是「答案来源」那道门，而用户只看到"盲解"两个字。
         照着这句去逐题核对盲解，只会越核对越糊涂（与 2026-10-25 那次同族：把一类原因
         说成另一类）。现在按真实构成分三种话说，并直接引用门禁给出的人话理由。 */
      if (!refs.length) {
        if (!basket.length) return S.toast('还没有选题，先去「题库浏览」点「选入试卷」', 'warn');
        const why = M.admitWhy(blocked[0] && blocked[0].card);
        const ids = blocked.map(x => x.card.id);
        return S.toast('已选 ' + basket.length + ' 题暂不能组卷' + (why ? '（' + why + '）' : '') +
          '，见上方黄条 · ' + ids.slice(0, 6).join('、') + (ids.length > 6 ? '…' : ''), 'warn', 9000);
      }
      /* 提交时按「学生|学科」拆成多个台账批次；纸面也必须按同一组顺序
         排列，否则篮子里交错选择（数学、物理、数学）会在历史复原时变成
         数学、数学、物理，回录题号就会指向另一道题。勾选打乱只改变组内
         顺序，未勾选也保持稳定分段——当前台账契约没有保存跨批交错元数据，
         不能把不可复原的交错顺序印出去。 */
      if (U.$id('ppInter').checked) shuffleWithin(refs);
      else groupWithin(refs);
      sheet = { scope: M.student(), title: U.$id('ppTitle').value.trim() || defTitle, refs, form: U.$id('ppForm').value, ans: U.$id('ppAns').checked };
      mode = 'preview'; S.render();
    }
    bindLines();
    /* 重复印卷自检（2026-10-24 用户报障：「我给学生A出了两次试卷，发现第一次与第二次题目是一样的」）：
       篮子是 localStorage 持久化的，入账后原来不清空 ⇒ 再进这页还是同一批题，一点预览+入账就再印一遍
       （实测 P20261021-01 与 P20261024-01 交集 30/30）。这里在配卷屏就把"近 7 天已经印过"的题标出来，
       并给一个按钮一键剔除；入账时工具侧还会再硬拦一次（双保险，工具是唯一入口）。 */
    loadLedgerCache().then(() => paintRepeat());
  }
  /* ---------- 近 7 天已印过的题（防重复组卷） ----------
     判据与工具侧 _标记复习.mjs 的「防重复组卷门禁」同口径：同一学生、日期在最近 REPEAT_DAYS 天内、
     非作废批次里出现过的题。工具那边是硬门禁（exit 2），这里只是"让人先看见"。
     ⚠ 2026-10-25（与工具侧同步）：**建议复习日已到（nextDue ≤ 今天）的题不算"重复"**。
     起因：复习流到期题落库被这道门禁拦死（全库实测 24/24 张到期题全被挡，可练到期题 = 0）。
     口径必须与工具逐字同判，否则界面标红、工具却放行（或反过来），两边会互相打脸。 */
  const REPEAT_DAYS = 7;
  let _ledgerCache = null, _ledgerError = '';
  function ledgerBatches() { return _ledgerCache || []; }
  function validLedgerDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const [y, m, d] = value.split('-').map(Number);
    const date = new Date(y, m - 1, d);
    return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d;
  }
  function parseLedgerText(text) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('台账文件为空');
    let led;
    try { led = JSON.parse(text); }
    catch (e) { throw new Error('台账 JSON 解析失败：' + e.message); }
    if (!led || typeof led !== 'object' || Array.isArray(led) || !Array.isArray(led.batches)) {
      throw new Error('台账结构无效：缺少 batches 数组');
    }
    for (let i = 0; i < led.batches.length; i++) {
      const b = led.batches[i];
      if (!b || typeof b !== 'object' || Array.isArray(b)) {
        throw new Error('台账结构无效：batches[' + i + '] 必须是对象');
      }
      if (typeof b.paperId !== 'string' || !b.paperId.trim() || b.paperId !== b.paperId.trim()) {
        throw new Error('台账结构无效：batches[' + i + '] 的 paperId 缺失或含首尾空白');
      }
      if (typeof b.student !== 'string' || !b.student.trim() || b.student !== b.student.trim()) {
        throw new Error('台账结构无效：batches[' + i + '] 的 student 缺失或含首尾空白');
      }
      if (!validLedgerDate(b.date)) {
        throw new Error('台账结构无效：batches[' + i + '] 的 date 必须是有效 YYYY-MM-DD 日期');
      }
      if (!Array.isArray(b.items) || !b.items.length || !b.items.every(id =>
        typeof id === 'string' && !!id.trim() && id === id.trim())) {
        throw new Error('台账结构无效：batches[' + i + '] 的 items 必须是非空规范题号数组');
      }
    }
    return led;
  }
  function loadLedgerCache() {
    return H.readFile('_组卷台账.json').then(r => {
      try { _ledgerCache = parseLedgerText(r && r.text).batches; _ledgerError = ''; }
      catch (e) { _ledgerCache = null; _ledgerError = e.message; }
      return _ledgerCache;
    }).catch(e => { _ledgerCache = null; _ledgerError = '台账读取失败：' + String(e && e.message || e); return null; });
  }
  /* key(kid|id) → {paperId,date,status}：取最近一次印它的批次 */
  function recentPrinted() {
    const since = U.addDays(U.today(), -REPEAT_DAYS);
    const m = {};
    for (const b of ledgerBatches()) {
      if (b.status === '已作废') continue;
      if (!b.date || String(b.date) < since) continue;
      for (const id of (b.items || [])) {
        const k = (b.student || '') + '|' + id;
        if (!m[k] || String(b.date) >= String(m[k].date)) m[k] = { paperId: b.paperId, date: b.date, status: b.status };
      }
    }
    return m;
  }
  /* 与工具侧 `dueOn(id)` 同口径：nextDue 有值且 ≤ 今天 ⇒ 系统已判"该复习了" ⇒ 不算重复印卷 */
  function isDueCard(x) {
    const nd = x && x.card && x.card.nextDue;
    return !!nd && String(nd) <= U.today();
  }
  function repeatOfBasket(refs = M.basketCards()) {
    const m = recentPrinted();
    return refs.filter(x => m[x.kid + '|' + x.card.id] && !isDueCard(x));
  }
  function paintRepeat() {
    const box = U.$id('ppRepeat');
    if (!box) return;
    if (_ledgerError) {
      box.innerHTML = '<div class="pp-note" style="border-left:4px solid var(--bad)">⚠ <b>防重复组卷提示不可用</b>：' + U.esc(_ledgerError) +
        '。保存时仍会由工具侧硬门禁重新检查；请先修复或恢复台账，避免依赖不完整的界面提示。</div>';
      return;
    }
    const rep = repeatOfBasket();
    if (!rep.length) { box.innerHTML = ''; return; }
    const m = recentPrinted();
    const detail = rep.map(x => {
      const r = m[x.kid + '|' + x.card.id];
      return U.esc(x.card.id) + '（' + U.esc(r.date) + ' ' + U.esc(r.paperId) + '）';
    }).join('、');
    box.innerHTML = '<div class="pp-note" style="border-left:4px solid var(--bad)">⚠ <b>已选题中有 ' + rep.length + ' 题最近 ' + REPEAT_DAYS + ' 天已经保存过试卷</b>（' + detail + '）。' +
      '同一套题短期内重印，孩子是照答案默写，这次判的「对」不代表掌握，会污染连对与建议复习日。' +
      '（建议复习日<b>已到期</b>的题不算重复，会自动放行——到期就是该练了。）' +
      '<br>纸卷丢了要原样重印 → 去「历史试卷」点「👁 看这张卷」，<b>不创建新的练习记录</b>。' +
      '<div class="row" style="margin-top:8px"><button class="btn sm" id="ppDropRep">取消选择这 ' + rep.length + ' 题</button>' +
      '<span class="small muted">保留这些题可继续预览；再次保存前仍会提示确认。</span></div></div>';
    const b = U.$id('ppDropRep');
    if (b) b.onclick = () => {
      const drop = new Set(rep.map(x => x.kid + '|' + x.card.id));
      M.basketSet(M.basket().filter(k => !drop.has(k)));
      S.toast('已剔除 ' + rep.length + ' 题（近 ' + REPEAT_DAYS + ' 天已保存过试卷）', 'ok');
      S.render();
    };
  }
  function shuffleWithin(refs) {
    const g = {};
    for (const x of refs) (g[x.kid + '|' + x.subject] = g[x.kid + '|' + x.subject] || []).push(x);
    const out = [];
    for (const k in g) {
      const arr = g[k];
      for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1));[arr[i], arr[j]] = [arr[j], arr[i]]; }
      out.push(...arr);
    }
    refs.length = 0; refs.push(...out);
  }
  function groupWithin(refs) {
    const g = {};
    for (const x of refs) (g[x.kid + '|' + x.subject] = g[x.kid + '|' + x.subject] || []).push(x);
    const out = [];
    for (const k in g) out.push(...g[k]);
    refs.length = 0; refs.push(...out);
  }
  function line(x, i) {
    return '<div class="pp-line"><span class="no">' + (i + 1) + '</span>' +
      '<span class="tag sj" style="background:' + U.sjColor(x.subject) + '"> ' + U.esc(x.subject) + '</span>' +
      '<span class="small num">' + U.esc(x.card.id) + '</span>' +
      '<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + U.esc(x.card.question) + '</span>' +
      '<span class="diff-' + U.esc(x.card.difficulty) + ' small strong">' + U.esc(x.card.difficulty || '') + '</span>' +
      '<button class="btn xs ghost" data-rm="' + U.esc(x.kid + '|' + x.card.id) + '" title="移出试卷" aria-label="移出试卷：' + U.esc(x.card.id) + '">✕</button></div>';
  }
  function bindLines() {
    document.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => {
      M.basketSet(M.basket().filter(k => k !== b.dataset.rm));   // 直接按键删（kid|id 唯一，无需再查卡）
      S.render();
    });
  }

  /* ---------- 卷面预览 ---------- */
  function previewView(el) {
    /* F-28：卷面渲染期间发生 M.applyState（autoReload 到点/换学生）时索引为 undefined → 此前整页抛错。
       现在先自检 sheet 形态，坏了就退回配卷屏（sheet 还在内存里，点「回编卷」还能恢复）。 */
    if (!sheet || !Array.isArray(sheet.refs) || !sheet.refs.length || !sheet.refs.every(x => x && x.card)) {
      mode = 'compose'; return composeView(el);
    }
    const refs = sheet.refs;
    /* F-29：此前只比**数量**（`Object.keys(committed).length >= groupKeys(refs).length`），
       篮子内容在两次入账之间变化时（数量恰好相同）会显示「已入账 ✓」而新题其实没入账。
       改成逐键核对，与 commitPaper 的 groups 构造同口径。 */
    const allCommitted = sheet.committed && groupKeys(refs).every(k => sheet.committed[k]);
    /* 从台账复原出来的卷（sheet.batch）：本来就是既成批次，**不能再入账一次**（会多建一张重复的卷）。 */
    const fromBatch = !!sheet.batch;
    el.innerHTML =
      /* 操作条吸顶（2026-10-24 用户报障：「回台账的按钮很小，不容易发现；更关键的是往下拉一段屏幕后这个按钮没跟下来」）：
         卷面很长（30 题），滚到第 11 题时顶部按钮已经滚出视野 ⇒ 想回台账只能一路滚回顶部。
         .pv-bar 用 position:sticky 钉在 #view 的滚动容器顶端，任何位置都能回退。 */
      steps(fromBatch || allCommitted ? 3 : 1) + '<div class="row pv-bar">' +
      '<button class="btn" id="pvBack">' + (fromBatch ? '← 历史试卷' : '← 返回选题') + '</button>' +
      '<span class="tb-sp"></span>' +
      '<button class="btn sm" id="pvLedger">📒 历史试卷 / 录入对错</button>' +
      (fromBatch ? '<span class="small muted">已在台账 ' + U.esc(sheet.batch) + ' ✓</span>'
        : H.mode === 'shell' ? '<button class="btn sm' + (allCommitted ? '' : ' primary') + '" id="pvCommit"' + (allCommitted || commitBusy ? ' disabled' : '') + '>💾 ' + (commitBusy ? '正在保存…' : allCommitted ? '已保存 ✓' : '保存到待批改') + '</button>' : '<span class="small muted">保存复习记录需桌面版</span>') +
      /* 2026-10-11 定版（按本机实测取舍，见 ISSUES I-031）：
         · **主按钮 = 打印（生成 PDF → 交给系统打印）** —— 唯一被证明能出纸的路：
           `PrintToPdfAsync` 出真 PDF，再用 shell 的 print 动词打印；
           **实测打印机自身计数器 7965→7968（真印了 3 页）**。用户要的「像 Word/WPS 点一下就出纸」就是它。
         · 预览按钮保留（Edge 打印预览，用户喜欢它的界面）。
         · WebView2 的 PrintAsync（不弹框直打）在本机恒定 OtherError + 0 字节空作业 ⇒ 不用。 */
      '<button class="btn sm' + (H.mode !== 'shell' || allCommitted || fromBatch ? ' primary' : '') + '" id="pvPrint"' + (commitBusy ? ' disabled' : '') + '>🖨 打印试卷（直接出纸）</button>' +
      '<button class="btn sm" id="pvPreview">👁 打印预览</button>' +
      (sheet.ans ? '<button class="btn sm" id="pvPrintAns">🖨 打印答案册（直接出纸）</button>' : '') +
      '</div>' +
      /* ⚠ 2026-10-24（用户实测事故：「我根本找不到在哪里把结果录回系统，也看不到我当初组的卷了」）：
         **打印与入账是两个独立按钮，打印不会建批次**。当时只点了打印（壳日志该时段 0 次 op=mark），
         台账里于是从来没有这张卷 ⇒「📒 台账/回录」空白 ⇒ 无处置结果。
         ⇒ 未入账就打印，必须在卷面上方**当场**警告：这是唯一能拦住"打完才发现没入账"的地方。 */
      (H.mode === 'shell' && !allCommitted && !fromBatch ? '<div class="pp-note" style="margin-bottom:14px">先点「保存到待批改」，再打印。保存后可在「历史试卷」录入对错；仅打印不会保存复习记录。</div>' : '') +
      /* 从台账复原时要说清"这就是当初那张卷"，否则用户会以为是新组的一张 */
      (fromBatch ? '<div class="pp-note" style="margin-bottom:14px;border-left:4px solid var(--ok)">📒 这是台账批次 <b>' + U.esc(sheet.batch) + '</b> 的卷面复原（' + U.esc(sheet.title) + ' · ' + refs.length + ' 题）——题序与保存时一致，可直接打印/重印或对答案册。'
        + (sheet.missing ? '其中 <b>' + sheet.missing + '</b> 题的卡已不在题库（题号照旧占位，不会串号）。' : '') + '要换题请回台账或重新组卷。</div>' : '') +
      '<details class="paper-guidance"><summary>打印与批改说明</summary><p>保存到待批改 → 打印试卷给孩子重做 → 对照答案册批改 → 在「历史试卷」录入对错。试卷只印干净题面和答题区，答案册须单独打印，交给家长保管。</p></details>' +
      /* ★ 2026-12-10（组卷难度按 ability 动态）：把"这份卷子对这个孩子有多难"**摆出来**。
         算在 `M.paperPredict`（唯一实现），本页只排版；预测依据是工具侧发的卡 `elo` 与按学科能力。
         ⚠ 只对**新卷**给预测：从台账复原的 `fromBatch` 卷是既成事实，再预测已无意义（题已做完）。 */
      (fromBatch ? '' : (function () {
        const pr = M.paperPredict(refs);
        if (!pr.n) return '';
        const tone = pr.pct >= 80 ? 'ok' : pr.pct >= 55 ? 'warn' : 'bad';
        const advice = pr.pct >= 90 ? '偏简单——下次可把「按水平自动选题」的题数调多，或挑更难的'
          : pr.pct < 40 ? '偏难——孩子可能做不出来；建议减少题数或改用按水平选题'
            : '把握适中（本工具以 55–90% 作为选题目标窗口，尚未作本地效果校准）';
        return '<div class="pp-note" style="margin-bottom:14px;border-left:4px solid var(--' + tone + ')">' +
          '⚖ <b>难度预估</b>：按当前水平，这份 ' + pr.n + ' 题预计能做对约 <b class="num">' +
          Math.round(pr.expected) + '</b> 题（<b class="num">' + pr.pct + '%</b>）—— ' + advice + '</div>';
      })()) +
      '<div class="sheets" id="pvSheets"></div>';
    U.$id('pvSheets').innerHTML = renderSheets();
    /* 复原卷的「返回」回台账（而不是回编卷：编卷屏是空白篮子，会让人以为卷子丢了） */
    U.$id('pvBack').onclick = () => { if (fromBatch) mode = 'ledger'; else mode = 'compose'; S.render(); };
    /* 主按钮 = 生成 PDF 并交给系统打印（唯一验证能出纸的路）；次按钮 = Edge 打印预览 */
    /* 2026-10-24：未入账就打印 = 台账里没有这张卷，事后无从回录。卷面上方已有常驻警告条，
       这里在每次点打印时再提示一次——用户常常不看说明直接点按钮。
       **只提示不硬拦**：先打一份看看版式是合理需求，硬拦会挡住正常操作。 */
    const printGuard = () => {
      if (H.mode !== 'shell' || allCommitted) return;
      S.toast('这张卷还未保存。要记录孩子的对错，请先点「保存到待批改」；仅打印不会创建复习记录。', 'warn', 10000);
    };
    U.$id('pvPrint').onclick = () => { printGuard(); doPdf('paper', 'print'); };
    const pv = U.$id('pvPreview'); if (pv) pv.onclick = () => { printGuard(); doPrint('paper'); };
    const pa = U.$id('pvPrintAns'); if (pa) pa.onclick = () => { printGuard(); doPdf('ans', 'print'); };
    U.$id('pvLedger').onclick = () => { mode = 'ledger'; S.render(); };
    const pc = U.$id('pvCommit'); if (pc) pc.onclick = commitPaper;
  }

  /* ---------- 组卷入账：按学生·学科分组走 _标记复习.mjs 组卷（唯一入口），门禁拦截可剔除重试 ---------- */
  function groupKeys(refs) {
    const g = {}; for (const x of refs) g[x.kid + '|' + x.subject] = (g[x.kid + '|' + x.subject] || 0) + 1; return Object.keys(g);
  }
  async function commitPaper() {
    if (commitBusy || !sheet || !sheet.refs || !sheet.refs.length) return;
    commitBusy = true;
    const target = sheet, scope = M.student(), startMode = mode, route = S.currentRoute();
    /* 写入中的回执归原卷；但需要再次确认时不能顶掉新学生、新卷或新抽屉。 */
    const canPrompt = () => {
      const drawer = U.$id('drawerWrap');
      return sheet === target && M.student() === scope && mode === startMode && S.currentRoute() === route && (!drawer || drawer.hidden);
    };
    S.render();
    try { await submitPaper(target, scope, canPrompt); }
    finally { commitBusy = false; if (S.currentRoute() === 'paper') S.render(); }
  }
  async function submitPaper(sheet, basketScope, canPrompt) {
    /* F-39：门禁降级（admit 读不到 ⇒ 界面用的是兜底盲解判据）时，入账前必须让用户知道
       ⚠ 2026-10-25 换 S.confirm：壳里原生 confirm 不可见且冻结整页（见 shell.js S.confirm 注释） */
    if (!M.healthOk() && !await S.confirm({
      title: '⚠ 数据检查暂不可用，仍要保存吗？',
      /* ★ 2026-11-04（M2）：`M.healthText()` 是**自由文本**（值来自 `dataHealth`，
         而 `dataHealth.papers` 拼着 **Node 的 JSON.parse 报错** —— 它会把输入的前 30 字符原样回显）
         ⇒ 绝不能原样进 innerHTML。
         改法：走 `bodyText`（**纯文本**，汇点负责转义），排版分隔用换行而不是 `<br>`。
         改前这里是 `body: M.healthText() + '<br><br>…'`（**没转义**），
         而同一段文案在 `views\review.js:422` 转了 —— 这就是"复制粘贴文案漏一处"。 */
      bodyText: M.healthText() + '\n\n现在无法读取完整检查结果。可以先重读数据；继续保存时，程序仍会检查题目并可能拒绝保存。',
      ok: '仍要保存', danger: true,
    })) return;
    /* 防重复印卷（2026-10-24 用户报障）：入账前把"近 7 天已印过"的题摆到眼前。
       这里只是**告知+给选择**，真正的硬门禁在工具侧 —— 它会 exit 2 拦下（需 --force 才放行）。
       为什么两道都要有：界面这道是让人当场知道，工具那道是保证任何入口（含命令行/别的界面）都逃不掉。 */
    await loadLedgerCache();
    const repNow = repeatOfBasket(sheet.refs);
    if ((_ledgerError || repNow.length) && !canPrompt()) {
      return S.toast('「' + sheet.title + '」需要确认，尚未保存。请返回原卷重试。', 'warn', 9000);
    }
    if (_ledgerError && !await S.confirm({
      title: '⚠ 防重复组卷提醒不可用，仍要尝试保存吗？',
      bodyText: '当前无法读取完整组卷台账，界面不能判断题目是否刚刚保存过试卷。继续不会绕过工具侧防重复硬门禁；工具仍会重新读取台账并拒绝危险重复。请尽快修复或恢复台账。\n\n原因：' + _ledgerError,
      ok: '继续尝试', danger: true,
    })) return;
    if (repNow.length) {
      const rm = recentPrinted();
      const lines = repNow.slice(0, 12).map(x => {
        const r = rm[x.kid + '|' + x.card.id] || {};
        return x.card.id + '（' + (r.date || '') + ' ' + (r.paperId || '') + '）';
      }).join('、');
      if (!await S.confirm({
        title: '⚠ 有 ' + repNow.length + ' 题近 ' + REPEAT_DAYS + ' 天已保存过试卷，仍要继续吗？',
        body: '<b>' + U.esc(lines) + (repNow.length > 12 ? ' …' : '') + '</b><br><br>' +
          '同一套题短期内重印，孩子是照答案默写，这次判的「对」不代表掌握。<br>' +
          '「继续保存」会再次检查重复题；取消后可返回选题并移出这些题。',
        ok: '继续保存', danger: true,
      })) {
        S.toast('已取消保存：请移出近 ' + REPEAT_DAYS + ' 天已练过的题，或等建议复习日到期再组卷。', 'warn', 9000);
        return;
      }
    }
    sheet.committed = sheet.committed || {};
    const groups = {};
    for (const x of sheet.refs) { const k = x.kid + '|' + x.subject; if (!sheet.committed[k]) (groups[k] = groups[k] || []).push(x); }
    const keys = Object.keys(groups);
    if (!keys.length) return S.toast('这份试卷已保存到待批改', 'ok');
    /* 门禁拦下时是否已被用户确认剔除重印题（避免重复弹两次确认） */
    let allowRepeat = false;
    /* ★ 2026-10-31（codex D03 修法第二版回归，external 复核抓出）：**已成功入账的题要累积记账**。
       按"剩余 groups"算清篮会漏掉"本轮早先已经成功的那一组"：
       跨学科时（数学成功 → 物理被拦 → 重试只提交物理）groups 里已无数学，
       于是数学那批题留在篮子里 ⇒ 下次进配卷屏又被抽出来再印一遍（正是 D03 想防的重复印卷）。
       判据：tests\neg-paper-reject-sync.cjs 的"跨学科：早成功的组也要从篮子摘掉"。 */
    const committedKeys = new Set();
    /* ★ 2026-11-21（合并录入）：同一次打印拆出的多个学科批次共用一个组号（G+毫秒，唯一即可）。
       台账页凭它把几行合成一个「录入对错」（题号按打印的整张纸连排）；单一批次不发组号。
       组号只串"同一次打印"；跨学生时各组只与同学生的批次合并（题库/判分按学生隔离）。 */
    /* 同一次打印拆成多批时，第一次提交会写入一个组号。若其中一批失败，
       下一次点击保存仍须沿用这个组号；否则历史页会把同一张纸拆成两张卷，
       题号复原也会再次丢失跨学科边界。单批次继续不发组号。 */
    const printGroup = sheet.printGroup || (keys.length > 1 ? 'G' + Date.now().toString(36) : '');
    if (printGroup) sheet.printGroup = printGroup;
    for (let attempt = 0; attempt < 5; attempt++) {
      let curKey = null;                 // F-30：只对「本次失败的那个批次」剔除，不牵连别的组
      try {
        for (const k of Object.keys(groups)) {
          curKey = k;
          const [kid, subject] = k.split('|');
          const ids = groups[k].map(x => x.card.id).join(',');
          /* ⚠ 2026-10-16（P20261015-01 实测事故）：界面洗过牌的顺序就是孩子拿到的卷面顺序，
             工具侧不能再自行交错重排——否则台账、卷面、答案册三种顺序并存，批改对不上题。
             显式传 --no-interleave 让工具只记账（v2.7 起工具默认也不重排，双保险）。
             洗牌只发生在「生成试卷预览」时，入账/打印/回录都沿用 sheet.refs 这一份。 */
          const args = { student: kid, subject, ids, title: sheet.title + '·' + subject, date: U.today(), note: '桌面版 2.0 自助组卷', interleave: '0' };
          if (printGroup) args.printGroup = printGroup;   // 合并录入：同一次打印的批次共用组号
          if (allowRepeat) args.force = '1';     // 用户已在确认框里明确同意"仍要重印"
          const r = await H.mark('组卷', args);
          /* ⚠ 2026-10-25（英语卷入账实测）：node 未捕获异常的 stderr 是「源码框+堆栈」，
             全文远超 400 字且「Error: …」那行在**头部**——旧的 slice(-400) 恰好把原因行切掉，
             界面 toast 只剩一段无头裸堆栈，用户连报错原因都看不见。
             2026-12-16：防重复拦截把题号写在第二行；摘要必须从完整原文补回这些编号，
             否则 catch 里的「仍要新建练习」确认分支拿不到 ids、永远进不去。 */
          if (!r || r.code !== 0) {
            const raw = String((r && (r.err || r.out)) || '组卷失败');
            throw new Error(U.toolErrSummary(raw, new Set(sheet.refs.map(x => x.card.id))));
          }
          /* 两位后缀只是显示宽度，不是批次号上限；第 100 张卷必须保留完整
             的 -100。回执解析失败时直接失败并保留当前 sheet，不能写入 '?'：
             '?' 是 truthy，会把未确认的批次伪装成已入账并阻止后续重试。 */
          const receiptText = String(r.out || '');
          const receiptIds = [...receiptText.matchAll(/(?:^|\n)\s*已入账\s+(P\d{8}-\d+)\b/g)].map(m => m[1]);
          const anyIds = [...new Set([...receiptText.matchAll(/\bP\d{8}-\d+\b/g)].map(m => m[0]))];
          /* 生产工具回执以「已入账 P...」为结构化锚点；合成/旧宿主若只回一个
             批次号仍兼容，但多号回执一律拒绝猜第一条，防止把历史号写到本组。 */
          const paperId = receiptIds.length === 1 ? receiptIds[0] : (receiptIds.length === 0 && anyIds.length === 1 ? anyIds[0] : null);
          if (!paperId) throw new Error('组卷成功但未解析到唯一完整批次回执：' + receiptText.slice(-300));
          const duplicate = Object.entries(sheet.committed).find(([other, id]) => other !== k && id === paperId);
          if (duplicate) throw new Error('组卷回执批次号重复：' + paperId + ' 已属于 ' + duplicate[0] + '，拒绝覆盖既有批次');
          sheet.committed[k] = paperId;
          /* 这一组真正入账了：把它涉及的题记进累积集合（后面清篮只按这个集合） */
          for (const x of groups[k]) committedKeys.add(x.kid + '|' + x.card.id);
          /* 分批提交时，前一组已经真实入账就应立即从选题篮摘掉。
             如果后一组随后失败或用户取消，已成功组不能继续留在篮子里造成
             下一次重印；失败组仍留在篮子，供用户修复后重试。最终收尾仍会
             再按 committedKeys 过滤一次，兼容跨学生/旧篮子实现。 */
          const committedLeft = M.basket(basketScope).filter(k => !committedKeys.has(k));
          if (committedLeft.length !== M.basket(basketScope).length) M.basketSet(committedLeft, basketScope);
          /* ★ 2026-10-31（external 复核发现）：**成功的组必须立刻从待提交表里摘掉**。
             否则后续某组被门禁拦下、`continue` 重进循环时，前面的组会被**重复组卷**
             （实测序列 T·数学 → T·物理(被拦) → T·数学 → T·物理），第二次数学会被
             「防重复组卷」拦下 exit 2，用户看到一句与操作无关的报错、两个批次各停一半。
             判据：tests\neg-paper-reject-sync.cjs 的"序列里数学只出现一次"。 */
          delete groups[k];
        }
        /* ★ 2026-10-24（重复印卷的第二层根因）：入账成功必须把**本卷已入账的题从篮子里摘掉**。
           原来不清空 ⇒ 篮子（localStorage）里还是这 30 题，下次进配卷屏直接再点预览+入账就再印一遍
           （P20261021-01 → P20261024-01 实测就是这条路）。清掉之后，"再组一卷"天然只剩还没印过的题。
           ★ 2026-10-31（codex D03）：清篮必须按**真正入账的那些题**（累积集合 committedKeys）算，
             不能再按 `sheet.refs`（会把被门禁剔除、根本没进台账的题也摘掉 = 静默少题），
             也不能按"剩余 groups"（会漏掉本轮早先已成功的组 = 已入账的题留在篮里再印一遍）。 */
        const doneKeys = committedKeys;
        const left = M.basket(basketScope).filter(k => !doneKeys.has(k));
        if (left.length !== M.basket(basketScope).length) M.basketSet(left, basketScope);
        _ledgerCache = null;                       // 台账已变，下次进配卷屏重新读
        S.toast('已保存到待批改：' + Object.values(sheet.committed).join('、') +
          '。做完后到「历史试卷」录入对错；本次题目已从已选题中移出。', 'ok', 9000);
        return;
      } catch (e) {
        /* F-30：错误文本里捞出来的编号必须**确实在本卷里**才允许剔除（此前会把批次号/无关卡号一起删）
           —— 壳/工具目前不返回结构化的 blocked 数组，这里做最小可用兜底：白名单限定在 sheet.refs 内，
           且只作用于失败的那一个批次。结构化契约见修复说明「需 Lead 接手」一节。 */
        const msg = String(e.message);
        if (!canPrompt()) return S.toast('「' + sheet.title + '」保存未完成：' + msg, 'bad', 9000);
        const inPaper = new Set(sheet.refs.map(x => x.card.id));
        const ids = [...new Set(msg.match(/[MPLCEY]\d{4}/g) || [])].filter(id => inPaper.has(id));
        /* 防重复门禁单独一条路：它的错误码/文案可辨识，允许"确认后 --force 重试" */
        if (/防重复组卷拦截/.test(msg) && ids.length && !allowRepeat) {
          if (await S.confirm({
            title: '⚠ ' + ids.length + ' 题近期已有练习记录',
            body: '<b>' + U.esc(ids.join('、')) + '</b><br><br>这些题最近 ' + REPEAT_DAYS + ' 天内已保存过试卷。仍要创建一次新的练习吗？之后录入的对错会影响复习安排。',
            ok: '仍要新建练习', danger: true,
          })) {
            allowRepeat = true; continue;
          }
          S.toast('已取消：请移出这些题，或在「历史试卷」里点「看这张卷」原样重印。', 'warn', 12000);
          S.render();
          return;
        }
        if (ids.length && curKey && groups[curKey] &&
          await S.confirm({
            title: ids.length + ' 题暂未通过保存检查',
            body: '<b>' + U.esc(ids.join('、')) + '</b><br><br>这些题的复核或答案来源尚未通过检查。将它们移出本卷，其余题继续保存到待批改吗？',
            ok: '剔除并继续',
          })) {
          /* ★ 2026-10-31（codex D03，已复现）：剔除必须**同时**改提交列表与卷面题源 `sheet.refs`。
             缺陷：旧实现只 `groups[curKey] = groups[curKey].filter(...)`，而
               ① 预览/打印/答案册都读 `sheet.refs`（renderSheets:435）⇒ 纸面仍印着被拦的题；
               ② 清篮用 `new Set(sheet.refs…)` ⇒ **没印出去的题也被从篮子里摘掉**，
                  用户以为印了、实际台账里没有；
               ③ 纸面第 2 题在台账里成为第 1 题 ⇒ 家长按卷面题号回录必然对错位置
                  （比缺一道题更坏：错的是复习流水）。
             修法：把被拒的卡号从 `sheet.refs` 同步摘掉并重绘卷面，让"提交/打印/答案册"共用同一份题序。
             判据：tests\neg-paper-reject-sync.cjs（掏掉同步必红）。 */
          /* ⚠ 键的口径是「学生|卡号」（kid 来自 curKey 的第一段），不是「学生|学科|卡号」——
             第一版按 curKey 拼整串，`sheet.refs.filter` 一条都匹配不上（静默不生效），
             由 tests\neg-paper-reject-sync.cjs 当场抓出。 */
          const kidOfKey = String(curKey).split('|')[0];
          const dropKeys = new Set(ids.map(id => kidOfKey + '|' + id));
          sheet.refs = sheet.refs.filter(x => !dropKeys.has(x.kid + '|' + x.card.id));
          groups[curKey] = groups[curKey].filter(x => !ids.includes(x.card.id));
          if (!groups[curKey].length) delete groups[curKey];
          if (!Object.keys(groups).length) { S.toast('剩余题目都未通过检查，这次没有保存新试卷。', 'warn'); return; }
          /* 卷面已变：立刻重绘卷面容器（否则用户点"打印"印的还是含被拦题的那一版）。
             ⚠ 只重绘 #pvSheets，不整页 S.render() —— 整页重绘会把用户刚看到的确认态与
               attempt 循环上下文一起冲掉；操作条上的"已入账"标记由收尾那次 S.render() 负责。 */
          const pvSheets = U.$id('pvSheets');
          if (pvSheets) pvSheets.innerHTML = renderSheets();
          continue;
        }
        S.toast('保存未完成：' + e.message, 'bad', 9000);
        S.render();
        return;
      }
    }
  }

  /* 共用卷面渲染（v1 教训：题干/答题区渲染只许一处实现，组卷与单题预览共用，防两处漂移） */
  /* ⚠ 2026-10-11（F-26，高）：`renderSheets()` 一次产出「试卷 + 答案册」，而 `🖨 打印 / 存 PDF`
     把两段一起塞进 #printArea ⇒ **孩子的重做卷背面直接印出答案**（v1 是「生成试卷」/「生成答案册」
     两个按钮两个视图、只印当前视图，分离设计本身就是泄答案防线的一环）。
     现在：试卷与答案册各自一个打印单元，默认打印只出试卷；答案册必须点自己的按钮（家长用）。 */
  function shHead(title, refs, opts) {
    opts = opts || {};
    return '<div class="sh-h"><h1>' + U.esc(opts.h1 || title) + '</h1>' +
      '<div class="sh-meta"><span>' + U.esc([...new Set(refs.map(x => x.kid))].join('、') || M.student()) + '</span>' +
      '<span>出题 ' + refs.length + ' 道</span><span>日期：' + U.today() + '</span>' +
      (opts.score === false ? '' : '<span>得分＿＿＿</span>') + '</div>' +
      (opts.req === false ? '' : '<div class="sh-meta" style="margin-top:2mm"><span>要求：先独立思考再写；卡住 5 分钟以上的题号圈出来</span></div>') +
      '</div>';
  }
  /* ★ 2026-11-13（批次 4 / 答案册「错在哪一步」）：把复习流水里的**转折点**打进答案册。
     为什么：家长批改时要看的不是"错了"（卷面上就有红叉），而是"**孩子当时是怎么想错的**"——
     `reviews[].note` 正是判分时问的那句"我想到哪一步、在哪拐错？"（复习屏收的口述）。
     改前这份数据只在复习屏以"✎ 转折点"图标悬停可见、并被拼进批改备注落库，
     **家长手里那份答案册上一个字都没有**。
     ⚠ 只显示**最近 2 次**：旧记录常已被后来的理解推翻（"当时以为是单位换算，后来发现是公式记错"），
       全量列出来会让家长照着过时的判断去讲题；超过 2 次时明确写出"共 N 次记录"。 */
  function traceLines(c) {
    const rs = (Array.isArray(c && c.reviews) ? c.reviews : []).filter(r => r && String(r.note || '').trim());
    if (!rs.length) return '';
    const shown = rs.slice(-2);
    return '<div class="trace"><b>错在哪一步：</b>' +
      shown.map(r => '（' + U.esc(r.date || '未记日期') + '）' + U.esc(String(r.note).slice(0, 140))).join('　') +
      (rs.length > shown.length
        ? '<span class="muted">　（共 ' + rs.length + ' 次记录，只显示最近 ' + shown.length + ' 次）</span>' : '') +
      '</div>';
  }
  /* 打印单元（纯函数，e2e 直接断言用；title 由这里 esc 一次，调用方传原文） */
  function paperHtml(title, refs, form) {
    let h = '<div class="sheet">' + shHead(title, refs);
    refs.forEach((x, i) => { h += qHtml(x, i, form); });
    return h + '</div>';
  }
  /* ⚠ 2026-10-25（用户报障三连的制度化，见 model.js「作答契约」段）：
     ①「答案好像不全」→ 答案册改为**逐空列出**（answerSlots），不再只印一段话；
     ②「在图上写出答案，所以组卷时这类题目不需要再留答题区」→ answerMode=figure/none 不留答题区；
     ③「下横线长度根本不够写答案」→ 空位宽度由 model.js applySlotWidths 按逐空答案撑宽。
     数据契约字段由工具 `_作答门禁.mjs` 唯一写入；本文件只消费，不做判定。 */
  function ansHtml(title, refs) {
    let h = '<div class="sheet">' + shHead(title, refs, { h1: '答案册（家长批改用）', score: false, req: false });
    refs.forEach((x, i) => {
      const c = x.card;
      /* 逐空行改走**唯一实现** M.slotAnswerLine（2026-11-08：原先三个界面各拼各的，
         抽屉与复习流漏掉了逐空 ⇒ 用户看到"题干 3 个空、答案只给一个"）。 */
      const slotLine = M.slotAnswerLine(c);
      const modeTip = String(c.answerMode || '') === 'figure'
        ? '<div class="small muted">（本题答案写在图上／按图形批改，卷面不留答题区）</div>' : '';
      h += '<div class="q"><div class="q-hd">' + (i + 1) + '．' + U.esc(c.id) + '　<span style="font-weight:400">' + U.esc(c.type || '') + '</span></div>' +
        '<div class="ans-a"><b>答案：</b>' + U.esc(c.answer || '—') + '</div>' + slotLine + modeTip +
        '<div class="why"><b>当时错答：</b>' + U.esc(c.studentAnswer || '—') + '　<b>错因：</b>' + U.esc(M.causeText(c)) + '　' + U.esc(c.causeDesc || '') + '</div>' +
        traceLines(c) + '</div>';
    });
    return h + '</div>';
  }
  /* 屏幕上可以同时看到两件（家长自己看），但**打印**永远只注入其中一件 */
  function renderSheets() { return paperHtml(sheet.title, sheet.refs, sheet.form) + (sheet.ans ? ansHtml(sheet.title, sheet.refs) : ''); }
  V.printUnit = function (kind) {
    if (!sheet) return '';
    return kind === 'ans' ? ansHtml(sheet.title, sheet.refs) : paperHtml(sheet.title, sheet.refs, sheet.form);
  };
  /* ★ 2026-11-12（批次 4 / 打印硬规则①）：选项按**内容宽度**自动 4 / 2 / 1 列。
     为什么在**打印期**做、不改数据：题干是净化过的 HTML，屏幕观感不该因此变化；而打印是"要落在纸上"
     的场景，列数排错就白费纸。规则借 [exam-zh] 的思路（**只借规则不抄代码**）：
     把同一段里的 A./B./C./D. 四个选项拆成独立项，按**最长选项的字数**决定列数——
       ≤8 字 ⇒ 4 列；≤16 字 ⇒ 2 列；更长 ⇒ 1 列。
     ⚠ 只在**四个选项齐全**时动手；识别不确定就**原样返回**（宁可不变，也不许把一道题排错）。
       选项内可能带 <i>/<sub> 等标签，所以量长度前先剥标签与实体。 */
  function optsGrid(html) {
    return String(html).replace(/<p class="stem-q">([\s\S]*?)<\/p>/g, function (m, inner) {
      const parts = inner.split(/(?=[A-D][.．、]\s*)/).map(s => s.trim()).filter(Boolean);
      const items = parts.filter(s => /^[A-D][.．、]/.test(s));
      if (items.length < 4) return m;                       // 不足四个 ⇒ 原样
      const plain = s => s.replace(/<[^>]+>/g, '').replace(/&[a-zA-Z#0-9]+;/g, 'x').trim();
      const maxLen = Math.max.apply(null, items.map(s => plain(s).length));
      const cols = maxLen <= 8 ? 4 : (maxLen <= 16 ? 2 : 1);
      return '<div class="stem-opts cols-' + cols + '">' +
        items.map(s => '<span class="opt">' + s + '</span>').join('') + '</div>';
    });
  }
  /* 暴露给 e2e 断言（纯函数，不触发打印对话框）——与 V.printUnit 同一惯例 */
  V.optsGrid = optsGrid;
  function qHtml(x, i, form) {
    const c = x.card;
    let stem;
    /* 泄答案防线（rc.3 修正）：原卷截图（含黑笔错解+红笔订正）绝不上重做卷——
       「裁净题干图」模式只许用 题干.jpg（stem），没有就降级印刷版题干/文字题干。
       F-27/F-57/F-58：题干走 M.stemHtmlSafe（唯一实现：白名单净化 + 相对图解析到卡片目录 + fig 兜底）。 */
    if (form === 'img' && c.stem) stem = '<div class="q-stem"><img src="' + U.esc(H.asset(c.stem)) + '"></div>';
    else stem = '<div class="q-stem">' + optsGrid(M.stemHtmlSafe(c) || M.stemFit(U.esc(c.question), c)) + '</div>';
    const t = (c.type || '') + (c.question || '');
    /* 答题区自适应（2026-10-16 修，用户 P20261015-01 实测两条）：
       ① 填空题「题干里已有坑」的（ASCII 下划线或 blank span）不再另留 90px 大框——
          原来两处都能写，C0002 印出来=题干里一个小坑 + 底下一个大空框，孩子在小坑里写
          字还挤不出去（下划线 6 个字符太窄）。现在：有坑 = 就地写（CSS 把坑加宽），
          无坑（如"写出符号表达式"整句作答类）才留答题条。
       ② stemHtmlSafe 会把 blank span 透传成 HTML，纯 question 文本里的 ______ 也能落坑——
          判据同时看两者（与 v1 answerSpaceOf 同思路，但"有坑不留框"比 v1 更进一步）。
       ★ 2026-10-25（用户 M0011 报障「在图上写出答案，所以组卷时这类题目不需要再留答题区」）：
         答题区改由**卡片显式契约** answerMode 决定，不再靠"题干里有没有坑"猜：
           figure（答案写在/画在图上）、none（选择/判断）→ 一律不留答题区（0 高匿名区，
           保持与既有 DOM 形状一致，e2e 断言不受影响）；
           blank（答案进横线）→ 也不另留大框；zone → 按题型/难度留。
         这张卡以前 type 是「解答题（集合填数）」⇒ 命中 220px 分支，孩子在图里填数的题被
         白印了一个大空框——正是这次点名的那类。 */
    const stemRaw = String(c.stemHtml || '') + String(c.question || '');
    const hasBlankInStem = /_{2,}|＿{2,}/.test(stemRaw) || /class="[^"]*blank/.test(String(c.stemHtml || ''));
    const mode = String(c.answerMode || '');
    let zone = '';
    if (mode === 'figure' || mode === 'none' || /选择|判断/.test(c.type || '')) zone = '<div class="anszone note" style="height:0"></div>';
    else if (mode === 'blank' || (/填空|默写/.test(c.type || '') && hasBlankInStem)) zone = '';
    else if (/填空|默写/.test(c.type || '')) zone = '<div class="anszone" style="height:90px"></div>';
    else if (/计算/.test(t)) zone = '<div class="anszone" style="height:180px"></div>';
    else if (/解答|应用|压轴|证明|简答/.test(t)) zone = '<div class="anszone" style="height:' + (c.difficulty === '难' ? 280 : 220) + 'px"></div>';
    else zone = '<div class="anszone" style="height:150px"></div>';
    return '<div class="q"><div class="q-hd">' + (i + 1) + '．（' + U.esc(c.id) + '）' + U.esc(c.type || '') + '　难度·' + U.esc(c.difficulty || '中') + '</div>' + stem + zone + '</div>';
  }

  /* 打印注入的**唯一出口**：一次只把「一个」打印单元塞进 #printArea。
     e2e 用纯函数 V.printUnit(kind) 做断言（不触发 window.print 对话框）。 */
  V.fillPrintArea = function (kind) {
    const area = U.$id('printArea');
    area.innerHTML = V.printUnit(kind);
    return area;
  };
  /* ⚠ 2026-10-11 修（用户实测报障：「点打印，打印机不应答」）——**根因是 WebView2 里 `window.print()` 是空操作**：
     桌面壳用的是 WebView2，浏览器打印对话框必须由**宿主**实现（官方 API `ICoreWebView2_16::ShowPrintUI`，
     WebView2 Win32 1.0.1518.46 起提供；本仓 SDK 1.0.2903.40、运行时 153.x，都支持）。
     原来这里只调 `window.print()` ⇒ 在壳里点了没有任何反应（不弹框也不报错）；
     而**穷举扫描把 print 打桩了**，这条路径从没被真跑过 —— 又一次"没被走过的路径"。
     现在：① 壳通道 → 调宿主 `print` op（C# 侧 `ShowPrintUI` 弹系统打印对话框）；
           ② 服务端/离线通道（真浏览器）→ 仍用 `window.print()`；
           ③ 宿主失败**不静默**：提示"请按 Ctrl+P"，并**保留**打印区不清空（WebView2 默认启用浏览器快捷键，Ctrl+P 能弹同一界面）。
     清空时机也改了：壳通道等对话框**关闭后**再清，否则卷面可能在对话框还开着时被清掉、印出空白。 */
  /* ★ 2026-11-13（批次 4 / 家长报告）：上面这段打印通道的实现已搬到 `S.printHtml`（shell.js）
     —— 家长报告（stats 视图）也要走同一条通道，而它是**修过两次真实报障**的代码，抄一份就是等着漂。
     事故全记录（含"400ms 清空打印区 ⇒ 送进队列的是空白作业"那条 Windows 打印服务日志铁证）
     随代码一起搬到了 shell.js。本文件只保留 `printUnit` / `fillPrintArea` 这些**卷面特有**的部分。 */
  function doPrint(kind) {
    S.printHtml(V.printUnit(kind), kind === 'ans'
      ? '已送入打印视图：只有答案册（家长批改用，别给孩子）'
      : '已送入打印视图：只有试卷（不含答案册）');
  }
  /* 存为 PDF（2026-10-11 新增）：**不依赖打印机** —— 直接把当前卷面写成 PDF 落到 组卷\ 下。
     起因：用户报「点打印没反应」，修好对话框后仍可能因打印机/驱动失败（实测这台机器的 HP 打印作业
     在队列里 `Printing, Retained`、总页数 0，而绕过应用直接用 Windows 打印同样卡住 ⇒ 问题在打印子系统）。
     所以给一条**必定可用**的路：先出 PDF（机器可验证：文件存在 + %PDF 头 + 页数），再打印或存档。
     只注入**一个**打印单元（沿用 F-26 泄答案防线：试卷 PDF 绝不含答案册）。 */
  async function doPdf(kind, open) {
    if (H.mode !== 'shell' || typeof H.pdf !== 'function') { S.toast('存 PDF 需要桌面壳', 'warn'); return; }
    const btn = U.$id(kind === 'ans' ? 'pvPrintAns' : 'pvPrint');
    const old = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = '📄 生成中…'; }
    try {
      V.fillPrintArea(kind);                      // 唯一出口：一次只注入一个单元
      const stamp = U.today();
      const who = M.student() || '学生';
      /* ⚠ 2026-10-11 实测教训：文件名**必须唯一**。原来固定叫「<日期>-<学生>-<重做卷>.pdf」，
         一旦该文件已存在、**而且正被 PDF 程序打开（文件被锁）**，PrintToPdfAsync 就返回 False
         （实测：用户那份 963KB 重做卷在 WPS 里开着 ⇒ 点打印必然失败，且报错毫无线索）。
         沿用成品卷 HHmm 命名；同一分钟仍可能重名，由壳拒绝覆盖。 */
      const hm = (function () { const d = new Date(); return String(d.getHours()).padStart(2, '0') + String(d.getMinutes()).padStart(2, '0'); })();
      const name = '组卷\\' + stamp + '-' + who + '-' + (kind === 'ans' ? '答案册' : '重做卷') + '-' + hm + '.pdf';
      /* 2026-11-21（页数编号）：卷名透传壳侧打印页眉；页脚页码由引擎逐页计（「第 x 页，共 y 页」）。
         试卷与答案册各带自己的名头，散页后不会对错册。 */
      const r = await H.pdf(name, (kind === 'ans' ? '答案册（家长批改用）· ' : '错题重做卷 · ') + (sheet.title || ''));
      if (!r || r.ok === false) {
        /* ⚠ 2026-10-11 实测：WebView2 **同一时刻只允许一个打印任务**。若「打印预览」还开着，
           PrintToPdfAsync 会立刻以 E_ABORT 失败（宿主返回 ok:false）——不是文件问题，是占用冲突。
           所以把原因说清楚并给出可执行动作，别让用户以为又坏了。 */
        throw new Error(((r && r.error) || '壳返回失败')
          + '（若你正开着「打印预览」，请先关掉它再点打印——WebView2 同一时刻只允许一个打印任务）');
      }
      S.toast('已生成 PDF：' + name + '（' + Math.round((r.bytes || 0) / 1024) + ' KB）'
        + (open === 'print' ? '，正在送往打印机…' : (open ? '，正在打开…' : '')), 'ok', 12000);
      /* 2026-10-11 定版：open==='print' ⇒ 交给**系统 print 动词**打印（本机 .pdf 关联 KWPS.PDF.9，
         其注册表里有 print 动词）；实测这份卷真印了 3 页（打印机计数器 7965→7968）。
         这是唯一被证明能出纸的路；WebView2 的 PrintAsync 在本机恒定 OtherError。 */
      if (open === 'print' && typeof H.printPdf === 'function') {
        const rp = await H.printPdf(name);
        if (!rp || rp.ok === false) throw new Error((rp && rp.error) || '交给系统打印失败');
        S.toast('已送往打印机（' + name + '）。没出纸就看打印队列，或用「👁 打印预览」', 'ok', 15000);
      } else if (open && typeof H.openFile === 'function') { try { await H.openFile(name); } catch (_) { } }
      else if (typeof H.reveal === 'function') { try { await H.reveal(name); } catch (_) { } }
    } catch (e) {
      S.toast('生成 PDF 失败：' + ((e && e.message) || e), 'bad', 12000);
      try { console.error('[pdf] 失败：', e); } catch (_) { }
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = old; }
      setTimeout(() => { const a = U.$id('printArea'); if (a) a.innerHTML = ''; }, 400);
    }
  }
  /* 单题打印版预览（v1「每道题都有按钮看印刷版」能力找回，rc.4）：纯预览，不建批次不改状态 */
  V.singlePreview = function (x) {
    const html = paperHtml('单题预览 · ' + x.card.id, [x], 'stem');   // F-31：esc 只在这里做一次
    S.drawer({
      title: '🖨 打印版预览 · ' + x.card.id,
      chips: '<span class="tag sj" style="background:' + U.sjColor(x.subject) + '">' + U.esc(x.kid + '·' + x.subject) + '</span>',
      /* ⚠ 2026-11-04：这段 body 是**程序自己拼的印刷版**（paperHtml 的产物），
         带 class/style/table 等排版标签 ⇒ 走受信 HTML 通道（body）。
         ⚠ 纪律：**用户数据走 bodyText**（汇点转义），程序拼的 HTML 才走 body。 */
      body: '<div class="small muted" style="margin-bottom:10px">这就是打印出来给孩子重做的样子（干净题干 + 自适应答题区，绝不含原卷笔迹）。纯预览：不建批次、不改状态。</div>' +
        '<div class="sheets" style="max-height:none">' + html + '</div>',
      footer: '<button class="btn" id="spClose">关闭</button><button class="btn primary" id="spPrint">🖨 打印这一题</button>',
      onMount: d => {
        d.querySelector('#spClose').onclick = S.closeDrawer;
        d.querySelector('#spPrint').onclick = () => S.printHtml(html);
      },
    });
  };

  /* ---------- 台账 / 回录 ----------
     ⚠ 2026-10-11 修（交互穷举扫描抓到的真缺陷，**确定性复现**）：
     `ledgerView` 是 async，`await H.readFile(...)` 之后才写 `U.$id('lgBox').innerHTML`。
     而 await 期间任何一次 `S.render()`（切学生 / 点侧栏 / 按 d r b p t s 快捷键 / 命令面板跳页 /
     autoReload 因焦点变化触发）都会把 `#lgBox` 换成孤儿节点 ⇒
       `TypeError: Cannot set properties of null (setting 'innerHTML')`，
     而且它是 **unhandled promise rejection**（S.render 的 try/catch 接不住），界面看着完全正常、只有 console 里有错。
     正常点击顺序就能撞上（扫描里 `paper:compose` 点 #pbLedger2、`paper:preview` 点 #pvLedger 各出现 1 次）。
     复现步骤：`S.route('paper',{reset:true})` → 点 `#pbLedger2` → 立刻 `S.route('paper',{reset:true})` → 900ms 后读异常。
     修法：① 每次写 DOM 前重新取一次并判空（拿不到就说明已被重渲染顶掉，直接放弃本次写入）；
           ② 用**代次令牌** `V.gen` 保证"只有最后一次渲染派发的异步写入能落地"；
           ③ 调用处 `.catch()` 兜底，别让它变成 unhandled rejection。 */
  let lgGen = 0;
  /* 台账行（2026-10-12 重排，用户报障「这个我整个看不懂」）：
     原先把 批次号/状态/日期/学生·学科/标题/题数 全挤进一行 ellipsis 文本，且**不按学生过滤**——
     顶栏切到学生A却列着学生B的 4 个批次；那 4 条还共用同一个标题、同一日期，用户根本分不清哪张是哪张。
     现在：① 按当前学生档过滤（「全部」= 都列并标出归属）；② 一行分两层：
        第 1 层是人话（「2026-10-11 保存的 30 道题」+ 判分进度），第 2 层才是元信息（学科/批次号/标题）。
        标题只有在**彼此不同时**才有意义 ⇒ 自动生成的「学生B错题重做卷 日期·学科」直接不显示。 */
  /* ★ 2026-11-21（合并录入）：同一次打印拆出的批次组（纯函数，门禁直接断言）。
     ★ 2026-11-22（显示层合并，用户定案「37 道题是一张卷子出来的，没必要在界面上分开展示」）：
     判据两条（缺一不可，宁可不并也别并错）：
       ① printGroup 相同且非空 —— 组号只由「一次界面组卷且拆了 ≥2 个学科批次」时签发；
       ② 同一个学生 —— 题库/判分/撤批按学生隔离，跨学生的两批不是同一张"卷"。
     与旧版（pendingPrintGroups）的差异：**不再要求组内仍有待批改**——分组是显示口径
     （一行 = 一张卷），已批改的组同样并成一行看进度；录不录得由行渲染另行判断。
     按「组号|学生」分桶（不靠台账相邻串链）：同一组号里若隔着别的学生的批次，
     同一学生的几批照样并上（实机验收踩过：相邻串链被隔断 ⇒ 按钮消失）。
     已作废批次不属于任何卷（撤批即删行，此状态仅防御）不进组。
     返回 Map(行键 → 该组全部批次数组，按传入顺序=台账顺序=打印顺序）。 */
  V.printGroups = function (batches) {
    const byKey = new Map();
    for (const b of (batches || [])) {
      if (!b || !b.printGroup || b.status === '已作废') continue;
      const k = JSON.stringify([b.printGroup, b.student]);
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(b);
    }
    const m = new Map();
    for (const arr of byKey.values()) {
      if (arr.length < 2) continue;                           // 组内只剩一批 ⇒ 旧行为单独一行
      /* 「全部」里多个学生可能各有两科，共用同一次打印的组号。行键冲突时
         用首批号消歧，合并录入也必须用这个行键，不能只按原组号取最后一组。 */
      let key = arr[0].printGroup;
      while (m.has(key)) key += '|' + arr[0].paperId;
      m.set(key, arr);
    }
    return m;
  };
  /* ★ 2026-11-22（显示层合并）：把批次列表折叠成「一行 = 一张卷」的显示单元（纯函数，门禁断言）。
     组内批次只保留**打印顺序的第一批**当 lead 行，其余整行藏掉（不是缩小，是不渲染）；
     lead 单元自带聚合信息（总题数/学科去重拼接），渲染层按它出整卷的行。
     无组号的批次原样保留为单批单元（旧行为逐字节不变）。 */
  V.ledgerUnits = function (batches, grpMap) {
    const covered = new Set();
    const leadOf = new Map();
    for (const [gid, g] of (grpMap || new Map())) {
      leadOf.set(g[0].paperId, { gid, g });
      for (let i = 1; i < g.length; i++) covered.add(g[i].paperId);
    }
    const units = [];
    for (const b of (batches || [])) {
      if (covered.has(b.paperId)) continue;                   // 组内非首行：整行藏掉
      if (leadOf.has(b.paperId)) {
        const { gid, g } = leadOf.get(b.paperId);
        units.push({
          lead: b, gid, batches: g, n: g.length,
          total: g.reduce((a, x) => a + (x.items || []).length, 0),
          subjects: [...new Set(g.map(x => x.subject || ''))].join('+'),
        });
      } else units.push({ b: b });
    }
    return units;
  };
  /* ★ 2026-11-22（显示层合并）：整卷复原 = 组内各批 items 按**打印顺序**连排成一张卷面（纯函数）。
     标题取组内公共前缀（界面入账的批次标题是「卷名·学科」）；committed 给每个真实批次的
     (学生|学科) 键都标上自己的批次号 ⇒ 预览判定已入账、不可能对这个卷面再次入账。 */
  V.groupToSheet = function (batches) {
    if (!batches || !batches.length) return null;
    const items = batches.flatMap(x => (x && x.items) || []);
    if (!items.length) return null;
    const first = batches[0];
    let title = first.title || '';
    if (batches.length > 1 && title.includes('·')) {
      const pre = title.slice(0, title.lastIndexOf('·'));
      if (batches.every(x => (x.title || '').startsWith(pre + '·'))) title = pre;
    }
    const sheet = V.batchToSheet({
      paperId: first.paperId, date: first.date, student: first.student,
      subject: [...new Set(batches.map(x => x.subject || ''))].join('+'),
      title: title, items: items,
    });
    if (!sheet) return null;
    sheet.results = Object.assign({}, ...batches.map(x => (x && x.results) || {}));   // 进度跨批聚合（仅展示用，不写库）
    sheet.committed = {};
    for (const b of batches) sheet.committed[(b.student || first.student) + '|' + (b.subject || '')] = b.paperId;
    sheet.batchIds = batches.map(x => x.paperId);              // 撤批/提示按整组匹配
    return sheet;
  };
  /* ★ 2026-11-22（显示层合并，重写）：一行 = 一张卷。u = V.ledgerUnits 的单元：
     单批单元 { b } 与旧版行为一致；组单元 { lead, gid, batches, n, total, subjects } 渲染整卷：
       · 题数/进度/状态按组聚合（总题数、已判总数、组内全批改才算已批改）；
       · 录入键：组内仍有待批改 ⇒ data-gradegroup（合并抽屉，题号连排）；全录完 ⇒ 无录入键；
       · 看这张卷/撤销都按整卷（data-open/data-revoke 取 lead 批次号，事件侧再展开整组）。
     未合并的单批行不渲染任何「同卷」标签——旧行为逐字节不变。 */
  V.ledgerRow = function (u, seq, isAll) {
    const grp = u.batches || null;
    const b = u.lead || u.b;
    if (!b) return '';
    const n = grp ? u.total : (b.items || []).length;
    const graded = grp
      ? u.batches.reduce((a, x) => a + Object.keys((x && x.results) || {}).length, 0)
      : Object.keys(b.results || {}).length;
    const done = grp ? u.batches.every(x => x.status === '已批改') : b.status === '已批改';
    const pending = !done;
    const who = isAll ? '<span class="tag sj">' + U.esc(b.student) + '</span>' : '';
    const gradeBtn = pending && H.mode === 'shell'
      ? (grp
        ? '<button class="btn sm primary" data-gradegroup="' + U.esc(u.gid) +
          '" title="这张卷跨学科拆成了 ' + u.n + ' 个批次（共 ' + u.total + ' 题），在这里按打印的整张纸一次录完">✍ 合并录入对错</button>'
        : '<button class="btn sm primary" data-grade="' + U.esc(b.paperId) + '">✍ 录入对错</button>')
      : '';
    return '<div class="lg-row' + (done ? ' done' : '') + '" title="' + U.esc(b.paperId + '　' + (b.title || '')) + '">' +
      '<div class="lg-main">' +
      '<div class="lg-t1"><b class="num">' + U.esc(String(seq)) + '</b>　' + U.esc(b.date || '') + ' 保存的 ' + n + ' 道题' +
      (graded ? '<span class="muted small">（已判 ' + graded + '/' + n + '）</span>' : '') + '</div>' +
      '<div class="lg-t2">' + who + '<span class="tag gray">' + U.esc(grp ? u.subjects : (b.subject || '')) + '</span>' +
      '<span class="small muted num">' + U.esc((b.paperId || '').replace('P', '')) + '</span>' +
      (b.title && !/错题重做卷 \d{4}-\d{2}-\d{2}·/.test(b.title) ? '<span class="small muted">' + U.esc(b.title) + '</span>' : '') +
      '</div></div>' +
      '<span class="tag ' + (done ? 'ok' : 'warn') + '">' + (done ? '已批改' : '等你批改') + '</span>' +
      /* ⚠ 2026-10-24（用户原话：「我根本找不到当初给孩子组卷子选的是哪几道题目」）：
         台账此前**只有计数**，关掉预览/重开程序后 `sheet` 就没了 ⇒ 这张卷在系统里彻底查不到内容，
         连"我当初组了哪 30 题"都无从看起（与"打印了但没入账"是同一个洞的另一半：
         那次是根本没入账，这次是入了账但没有回看入口）。
         现在每个批次都有「👁 看这张卷」：台账 items 就是印刷顺序（组卷入账显式 --no-interleave 保证），
         所以能从台账原样复原卷面（题干/答题区/答案册/打印），不必另存卷面快照。
         ★ 2026-11-22：组卷取 lead 批次号（显示键），事件侧按组号展开整卷复原。 */
      '<button class="btn sm" data-open="' + U.esc(b.paperId) + '">👁 看这张卷</button>' +
      gradeBtn +
      /* ↩ 撤销试卷（2026-10-24 用户要求「任何时候、任何阶段都可以撤销某张试卷」）：
         **不设 !done 条件**——已批改的卷同样能撤（撤＝该卷判分流水一并回滚）。
         只在桌面壳里出现（写通道 H.mark 在壳侧；浏览器网页版只读）。
         ★ 2026-11-22：组卷撤的是整卷（data-revoke 带 lead 号，事件侧展开整组逐批撤）。 */
      (H.mode === 'shell' ? '<button class="btn sm danger" data-revoke="' + U.esc(b.paperId) + '" title="撤销这张试卷：卷上的题全部恢复为未组卷（随时可撤，已批改的也能撤）">↩ 撤销试卷</button>' : '') +
      '</div>';
  };
  /* 从台账批次**原样复原**卷面对象（纯函数，门禁可直接断言）。
     关键不变量：`refs` 长度与顺序必须与 items 一一对应——题号是卷面上印死的，
     所以「库里的卡找不到」时**留占位**而不是跳过，否则后面所有题号整体前移，
     复原出的卷面就和当初印出去的那张对不上号了。 */
  V.batchToSheet = function (b) {
    if (!b || !Array.isArray(b.items) || !b.items.length) return null;
    const kid = b.student || '';
    let missing = 0;
    const refs = b.items.map(id => {
      const hit = M.cards.find(x => x.card.id === id && (!kid || x.kid === kid));
      if (hit) return hit;
      missing++;
      return {
        key: kid + '|' + id, kid: kid, subject: b.subject || '',
        card: {
          id: id, question: '（题库里找不到这张卡：' + id + '）', type: '', difficulty: '',
          answer: '—', stemHtml: '', stem: '', studentAnswer: '', causeLayer: '', causeCode: '', causeDesc: '',
        },
      };
    });
    const title = b.title || ((b.date || U.today()) + '-' + kid + '-' + (b.subject || '') + '-错题重做卷');
    /* committed 预置成「已入账」：这是台账里的既成批次，再点入账会多建一张重复的卷 */
    return { title: title, refs: refs, form: 'stem', ans: true, batch: b.paperId, missing: missing, committed: { [kid + '|' + (b.subject || '')]: b.paperId } };
  };
  async function ledgerView(el) {
    const myGen = ++lgGen;
    el.innerHTML = '<div class="card"><div class="card-h"><b>📒 组卷台账</b>' +
      '<span class="hint">保存到待批改的试卷会记在这里；仅打印不会保存记录。点「👁 看这张卷」回看或重印，点「✍ 录入对错」把结果写进题库。已批改的卷也可以撤销。</span>' +
      '<span class="card-act"><button class="btn sm ghost" id="lgBack">← 回编卷</button></span></div>' +
      '<div id="lgBox" class="stack" style="gap:10px"><div class="skel" style="height:24px"></div><div class="skel" style="height:24px"></div></div></div>';
    const back = U.$id('lgBack');
    /* 回编卷 = 离开台账语境：必须把复原出来的卷（sheet.batch）清掉，
       否则下次点「生成预览」时会误判成"这一批已入账"而不再建新批次。 */
    if (back) back.onclick = () => { sheet = null; mode = 'compose'; S.render(); };
    /* 统一的"安全写"：重取节点 + 判代次；被重渲染顶掉就静默放弃（不是错误，是正常的竞态） */
    const put = html => {
      if (myGen !== lgGen) return false;
      const box = U.$id('lgBox');
      if (!box) return false;
      box.innerHTML = html;
      return true;
    };
    let raw = null;
    try {
      const r = await H.readFile('_组卷台账.json');
      raw = r && r.text;
    } catch (e) { put('<div class="empty small">读台账失败（文件读不到）：' + U.esc(e.message) + '</div>'); return; }
    let led;
    try { led = parseLedgerText(raw); }
    catch (e) { put('<div class="empty small">台账不可用：' + U.esc(e.message) + '。请恢复或修复后重试。</div>'); return; }
    {
      /* ⚠ 2026-10-12（用户报障「顶栏选学生A却看着学生B的卷子」）：台账**按当前学生档过滤**。
         「全部」档下列全部并标出归属；具体孩子档只列他的批次。计数跟着过滤走，不报全库数。 */
      const all = (led.batches || []).slice().reverse();
      const cur = M.student(), isAll = M.isAll();
      const mine = isAll ? all : all.filter(b => b.student === cur);
      const othersWho = M.students().filter(s => s !== cur);
      /* 「第几次」按 (学生,日期) 计数，不能用全局序号：同一天印多张时，全局序号会被别的孩子插队。
         ★ 2026-11-22：计数按**显示单元**走（一张卷占一个号），组内其余批次不再领号。 */
      const dayCount = {};
      const daySeen = {};
      /* ★ 2026-11-22（显示层合并，用户定案「一张卷就是一行」）：组信息只算一次，且用
         V.printGroups（全批次、含已批改）而不是旧的"待批改组"——分组是显示口径。
         ⚠ 必须用台账**原始顺序**（= 打印顺序）分组，`mine` 是显示用的倒序副本——
         倒序分组会把组内题号排反，与纸面对不上。 */
      const grpMap = V.printGroups(led.batches || []);
      /* ★ 2026-11-22：显示单元 = 一行。「同一次打印」的几批折成一行（lead 行聚合整卷），
         组内其余批次整行藏掉；无组号的批次仍一行一批（旧行为）。 */
      const units = V.ledgerUnits(mine, grpMap);
      const unitCount = units.length;
      const othersUnits = all.length - mine.length;   // 仍按批次口径报"别的孩子"（与批次无关的孩子整卷不会混进来）
      const head = '<div class="lg-filter">当前看的是 <b>' + U.esc(isAll ? '全部学生' : cur) + '</b>：' + unitCount + ' 张卷' +
        (isAll ? '（全库共 ' + all.length + ' 个批次）'
          : (othersUnits ? '，另有 ' + othersUnits + ' 个批次属于 ' + U.esc(othersWho.join('、')) + '，切顶栏姓名看'
            : '')) + '</div>';
      /* 「第几次」按 (学生,日期) 计数，不能用全局序号：同一天印多张时，全局序号会被别的孩子插队。
         ★ 2026-11-22：计数按**显示单元**走（一张卷占一个号），组内其余批次不再领号。 */
      for (const u of units) { const b = u.lead || u.b; const k = b.student + '|' + b.date; dayCount[k] = (dayCount[k] || 0) + 1; }
      const numbered = units.map(u => {
        const b = u.lead || u.b;
        const k = b.student + '|' + b.date;
        daySeen[k] = (daySeen[k] || 0) + 1;
        return { u: u, seq: dayCount[k] > 1 ? (daySeen[k] + '/' + dayCount[k]) : '唯一' };
      });
      const body = units.length ? numbered.map(x => V.ledgerRow(x.u, x.seq, isAll)).join('')
        : '<div class="empty sm ready"><div class="e-ic">🧾</div><b>' + U.esc(cur) + '还没有保存过试卷</b>' +
        '<div class="e-sub">在预览页点「保存到待批改」后，这里会列出试卷的题数与批改状态。</div>' +
        '<div class="e-act"><a class="btn sm" data-go="paper">去组卷 →</a></div></div>';
      const ok = put(head + body);
      if (!ok) return;                                   // 已被重渲染顶掉：不写、不绑事件
      const allById = pid => mine.find(x => x.paperId === pid) || all.find(x => x.paperId === pid);
      U.$id('lgBox').querySelectorAll('[data-grade]').forEach(b => b.onclick = () => gradeDialog(b.dataset.grade, allById(b.dataset.grade)));
      /* ★ 2026-11-21（合并录入）：组行键 → 把整组批次交给抽屉（单批形态走上面 data-grade） */
      U.$id('lgBox').querySelectorAll('[data-gradegroup]').forEach(b => b.onclick = () => {
        const g = grpMap.get(b.dataset.gradegroup);
        if (g && g.length) gradeDialog(g.map(x => x.paperId), g);
      });
      /* 回看/重印：用台账 items 复原卷面（mode=preview 复原卷面渲染与打印通道，不新建任何真源）。
         ★ 2026-11-22：组行按整卷复原（V.groupToSheet：各批 items 连排=打印的整张纸）；
         单批行照旧 V.batchToSheet。 */
      U.$id('lgBox').querySelectorAll('[data-open]').forEach(b => b.onclick = () => {
        const pid = b.dataset.open;
        const g = [...grpMap.values()].find(g2 => g2[0].paperId === pid);
        const ns = g ? V.groupToSheet(g) : V.batchToSheet(allById(pid));
        if (!ns) return S.toast('这个批次没有题目记录，没法复原卷面', 'warn');
        ns.scope = cur; sheet = ns; mode = 'preview'; S.render();
        const label = g ? g.map(x => x.paperId).join('+') : pid;
        S.toast('已从台账复原 ' + label + '：' + ns.refs.length + ' 题' + (ns.missing ? '（其中 ' + ns.missing + ' 题的卡已不在库里，题号照旧保留）' : '') + '——可直接打印', 'ok', 9000);
      });
      /* ↩ 撤销试卷（任何时候、任何阶段；已批改的撤＝判分流水一并回滚，走工具唯一写入口「撤批」）。
         ★ 2026-11-22：组行撤整卷——确认框列整卷题列、提交按组内批次逐批「撤批」（revokeDialog 支持数组）。 */
      U.$id('lgBox').querySelectorAll('[data-revoke]').forEach(b => b.onclick = () => {
        const pid = b.dataset.revoke;
        const g = [...grpMap.values()].find(g2 => g2[0].paperId === pid);
        revokeDialog(pid, g || allById(pid));
      });
      const go = U.$id('lgBox').querySelector('[data-go]'); if (go) go.onclick = () => { sheet = null; mode = 'compose'; S.render(); };
    }
  }
  /* 回录批改的**每一行**（纯函数：抽屉渲染与门禁断言共用同一份，避免"测试抄一份"漂移）。
     ⚠ 2026-10-24 用户原话：「录入错题成绩时，没有题目编号，建议加上」。
     原文只显示题库内部编号（M0048），可家长手上拿的是**纸上印的题号**（1．、2．…）——
     30 行的抽屉里对不上号，只能靠数行数，数错一行就把对错记到别的题上（比不录更坏）。
     现在：首列方块 = **卷面题号**（与 paperHtml/ansHtml 的 (i+1) 同口径；台账 items 顺序＝印刷顺序，
     见 commitPaper 里 `--no-interleave` 那段注释），内部编号退居第二列。
     results 传批次已有结果：已录过的值就地标亮，但提交只写**本次点过**的题——
     重写未点的行会把它们的复习日期刷成今天（错题本的口径里，日期就是下次建议复习日的起点）。 */
  V.gradeRows = function (items, lookup, results, sectionOf, goneOf) {
    results = results || {};
    return (items || []).map(function (id, i) {
      const no = i + 1;
      const c = ((lookup && lookup(id)) || {}).card || {};
      const q = String(c.question || '');
      const prev = results[id] || '';
      const btn = v => '<button data-v="' + v + '"' + (prev === v ? ' class="on"' : '') + '>' + v + '</button>';
      /* ★ 2026-11-21（合并录入）：可选的分节标题（组内第 2 批起，在它的第一行前插一条）。
         标题只带学科名——纸上这几段题号是连排的，节标题不重置题号（题号口径=打印的整张纸）。 */
      const sec = sectionOf && i > 0 && sectionOf(i) ? '<div class="lg-gsec">' + U.esc(sectionOf(i)) + '</div>' : '';
      /* ★ 2026-12-22（用户报障「不能录入对错」）：**卡已不在题库**的行必须自己说出来。
         修前它长得和普通行一模一样（题干只是"（题干为空）"），用户照常点对错 ⇒
         提交后整批失败、且提示被截成裸堆栈 ⇒ 看起来像"录入功能坏了"。
         现在：行上直接标「题库里没有这张卡」，并说明判分不会写进复习流水。
         ⚠ 仍然保留三档按钮（不把行变成不可点）：真·数据缺陷（不是撤卡）时工具必须照旧响亮拒绝，
         这里只负责让原因在**点之前**就看得见。题号与 items 一一对应，绝不为缺卡而跳过（会整体串号）。 */
      const gone = !!(goneOf && goneOf(id));
      const goneTag = gone ? '<span class="tag warn" title="这张卡已不在题库（多半是撤卡留档）。判分无处可写，提交时工具会逐条报出，不会算进复习流水。">题库里没有这张卡</span>' : '';
      return sec + '<div class="lg-gline' + (prev ? ' done' : '') + (gone ? ' gone' : '') + '" data-no="' + no + '" data-id="' + U.esc(id) + '">' +
        '<span class="lg-no" title="卷面第 ' + no + ' 题">' + no + '</span>' +
        '<span class="lg-id small num" title="题库内部编号">' + U.esc(id) + '</span>' +
        '<span class="lg-q small" title="' + U.esc(q) + '">' + U.esc(q.slice(0, 50) || '（题干为空）') + '</span>' +
        goneTag +
        '<div class="seg sm" data-res="' + U.esc(id) + '">' + btn('对') + btn('半对') + btn('错') + '</div>' +
        '</div>';
    }).join('');
  };
  function gradeDialog(paperId, b, draft) {
    const generation = ++gradeGeneration;
    const originRoute = S.currentRoute ? S.currentRoute() : 'paper';
    let owner, keyHandler = null, confirming = false, submitting = false;
    /* ★ 2026-11-21（合并录入）：b 传**批次数组** = 合并模式（同一次打印拆出的几批一起录）。
       题号按组内各批 items 顺序**连排**（与打印的整张纸一致：台账 items 就是印刷顺序）；
       提交时按题回查所属批次拆开，仍走工具「批改」逐批落库（复习流水不合并，撤批/统计语义不变）。
       单批（字符串 paperId + 单个批次对象）行为与旧版逐字节一致。 */
    const isGroup = Array.isArray(paperId);
    const batches = isGroup ? b : [b];
    const items = isGroup ? batches.flatMap(x => (x && x.items) || []) : ((b && b.items) || []);
    /* saved = 本次回录弹窗里已经成功写入的判定（分批提交部分成功时也要记住）。
       没有它，后续「剩余全判对」会只看到开场时的旧 results，把已入账的错题重选成「对」。 */
    const saved = Object.assign({}, (draft && draft.saved) || {});
    const results = {};
    for (const x of batches) Object.assign(results, (x && x.results) || {});
    Object.assign(results, saved);
    const kid = (batches[0] && batches[0].student) || '';
    const lookup = id => M.cards.find(x => x.card.id === id && x.kid === kid);
    /* ★ 2026-12-22：卡已不在题库（多半是撤卡留档）——抽屉要**点之前**就标出来。
       判据只有一条：当前学生册里找不到这个 id。至于是"撤卡"还是"索引没读到"，
       由工具侧用 `_撤卡留档` 的撤销记录裁决（前端不猜，也不许替工具放行）。 */
    const goneOf = id => !lookup(id);
    const doneN = items.filter(id => results[id]).length;
    /* 题号 → 所属批次（提交拆分用）。合并模式里同 id 理论上不可能出现在两批（防重复门禁拦着），
       真出现了也只记第一处——同一题判两次本来就是脏数据。 */
    const ownerOf = {};
    if (isGroup) for (const x of batches) for (const id of (x.items || [])) if (!(id in ownerOf)) ownerOf[id] = x.paperId;
    /* 分节标题：组内第 2 批的第一行前标「── 数学（接着录）」之类；单批没有分节。 */
    const sectionOf = isGroup
      ? (i => { let acc = 0; for (let k = 1; k < batches.length; k++) { acc += (batches[k - 1].items || []).length; if (i === acc) return '── ' + (batches[k].subject || '') + '（接着录）'; } return null; })
      : null;
    const titleTxt = isGroup
      ? '同卷合并录入 · ' + kid + '（' + batches.map(x => x.subject || '').join('+') + ' · 共 ' + items.length + ' 题）'
      : '回录批改 · ' + paperId + (b ? '（' + b.student + ' · ' + (b.subject || '') + ' · ' + items.length + ' 题）' : '');
    owner = S.drawer({
      title: titleTxt,
      body: '<div class="small muted" style="margin-bottom:10px">左列方块＝<b>这张卷上印的题号</b>：纸面上第 3 题，就找左边写 3 的那行；' +
        '后面 <span class="num">M0048</span> 是题库内部编号。按题给结果（与 _标记复习.mjs 批改一致：对/半对/错）。' +
        (isGroup ? '这是<b>同一次打印拆成的 ' + batches.length + ' 个批次</b>，题号连着排，按纸上顺序一次录完。' : '') +
        (doneN ? '已有 <b>' + doneN + '</b> 题录过（按钮已亮），不重点它就不会被重写。' : '') + '</div>' +
        (function () {
          /* ★ 2026-12-22：把「哪几题已不在题库」提前说清（真库实测：某学生 2026-12-20 那张卷里的 M0159
             于 12-21 被撤卡留档，第二天整卷提交被它拖死，其它 45 题一并回滚）。 */
          const gone = items.filter(id => !lookup(id));
          if (!gone.length) return '';
          return '<div class="pp-note" style="margin-bottom:10px;border-left:4px solid var(--warn)"><b>' +
            gone.length + ' 题已不在题库</b>（' + U.esc(gone.join('、')) + '）：多半是撤卡留档。' +
            '这些行照常点对错也可以提交——工具会逐条报出来并跳过，<b>不写进复习流水</b>，其余题正常落库。' +
            '若这几题本该在册，请先查撤卡留档或索引，别在这里硬判。</div>';
        })() +
        /* ★ 2026-11-12（批次 3 / UX-14）：30 题以前要点 30 次。现在键盘一条龙：
           ↑↓ 移到某行、1/2/3 判对/半对/错并**自动跳下一行**、Ctrl+Enter 提交。
           提示写在最显眼处 —— 键盘功能"藏起来"等于没有。 */
        '<div class="small muted lg-keys" style="margin-bottom:10px">⌨ 键盘：<b>↑ ↓</b> 选题 · ' +
        '<b>1 / 2 / 3</b> 判「对 / 半对 / 错」并跳到下一题 · <b>Ctrl+Enter</b> 提交</div>' +
        '<div class="stack" style="gap:8px">' + V.gradeRows(items, lookup, results, sectionOf, goneOf) + '</div>' +
        '<div class="opt-item" style="margin-top:12px">备注 <input type="text" id="lgNote" style="flex:1" placeholder="可选：本次重做整体情况"></div>',
      footer: '<span class="small muted" style="flex:1">这次点了 <b id="lgDone">0</b> / ' + items.length +
        ' 题；只提交点过的（结果存本地临时，提交一次性写库）</span>' +
        '<button class="btn ghost" id="lgClear" title="撤掉本次点过的全部选择（已入库的结果不受影响）">清空本次</button>' +
        '<button class="btn" id="lgAllYes" title="把还没判的题全判成「对」——只在确实都对时用">剩余全判对</button>' +
        '<button class="btn" id="lgCancel">取消</button><button class="btn primary" id="lgSubmit">提交批改</button>',
      onClose: () => {
        if (keyHandler) document.removeEventListener('keydown', keyHandler);
        if (!confirming && gradeGeneration === generation) gradeGeneration++;
      },
      onMount: d => {
        const picked = Object.assign({}, (draft && draft.picked) || {});
        const current = () => gradeGeneration === generation && (!S.drawerIsCurrent || S.drawerIsCurrent(owner));
        const upd = () => { const el = U.$id('lgDone'); if (el) el.textContent = String(Object.keys(picked).length); };
        const rows = Array.prototype.slice.call(d.querySelectorAll('.lg-gline'));
        /* 判一题（点选与键盘共用**同一个**入口 —— 两条路各写一份必然漂，本仓 L-286 族） */
        const pick = (row, v) => {
          if (!row || submitting) return;
          const seg = row.querySelector('.seg[data-res]'); if (!seg) return;
          seg.querySelectorAll('button').forEach(x => x.classList.toggle('on', x.dataset.v === v));
          picked[seg.dataset.res] = v;
          row.classList.add('done');
          upd();
        };
        d.querySelectorAll('.seg[data-res]').forEach(seg => {
          seg.querySelectorAll('button').forEach(btn => btn.onclick = () => { if (current()) pick(btn.closest('.lg-gline'), btn.dataset.v); });
        });
        for (const row of rows) { const id = row.querySelector('.seg[data-res]').dataset.res; if (picked[id]) pick(row, picked[id]); }
        if (draft && U.$id('lgNote')) U.$id('lgNote').value = draft.note || '';

        /* ★ 2026-11-12（批次 3 / UX-14）：当前行（键盘焦点）——原来是"30 题点 30 次"。
           从第一道**还没录**的题开始（续录：批次分几次判完时，省得在 30 行里找）。 */
        /* ★ 2026-12-22：起点跳过「已不在题库」的行——判了也写不进复习流水，别把焦点停在死行上。 */
        const liveRow = r => !r.classList.contains('done') && !r.classList.contains('gone');
        let curI = rows.findIndex(liveRow);
        if (curI < 0) curI = Math.max(0, rows.findIndex(r => !r.classList.contains('done')));
        const setCur = i => {
          if (!rows.length) return;
          curI = Math.max(0, Math.min(rows.length - 1, i));
          rows.forEach((r, k) => r.classList.toggle('cur', k === curI));
          try { rows[curI].scrollIntoView({ block: 'nearest' }); } catch (_) { }
        };
        setCur(draft && Number.isInteger(draft.curI) ? draft.curI : curI);

        const KEY2V = { 1: '对', 2: '半对', 3: '错' };
        const keyFn = e => {
          /* 抽屉已被关掉 ⇒ 自行解绑（shell 的 closeDrawer 只管删节点，不会通知这里） */
          if (!current() || !document.body.contains(d)) { document.removeEventListener('keydown', keyFn); return; }
          if (submitting) return;
          const tag = (e.target && e.target.tagName) || '';
          if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;   // 备注框里打字不许被判分吞掉
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setCur(curI + (e.key === 'ArrowDown' ? 1 : -1)); return; }
          if (KEY2V[e.key]) { e.preventDefault(); pick(rows[curI], KEY2V[e.key]); setCur(curI + 1); return; }
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); const b = U.$id('lgSubmit'); if (b) b.click(); return; }
        };
        document.addEventListener('keydown', keyFn);
        keyHandler = keyFn;

        /* 批量入口：只在"孩子确实都做对了"时用，所以给二次确认（判错会写进复习排程，重判要再来一次） */
        U.$id('lgAllYes').onclick = async () => {
          if (!current() || submitting) return;
          /* ★ 2026-12-22：「题库里没有这张卡」的行**不参与批量判对**——
             它们判了也写不进复习流水（工具会跳过），把它算进"待判 N 题"只会让用户
             以为还有活没干完。其余行照旧。 */
          const rest = rows.filter(r => {
            const id = r.querySelector('.seg[data-res]').dataset.res;
            return !picked[id] && !results[id] && !goneOf(id);
          });
          if (!rest.length) return S.toast('没有待判的题了', 'warn');
          const resume = { picked: Object.assign({}, picked), note: U.$id('lgNote').value || '', curI };
          const version = S.drawerVersion ? S.drawerVersion() : null;
          confirming = true;
          const ok = await S.confirm({
            title: '把还没判的 ' + rest.length + ' 题全判成「对」？',
            body: '只在孩子确实都做对了时用。判分会被写进复习排程（判「对」会推后下次复习日），判多了要整批重判。',
            ok: '全判对', danger: true,
          });
          confirming = false;
          if (gradeGeneration !== generation || (S.currentRoute && S.currentRoute() !== originRoute) || (version !== null && S.drawerVersion() !== version + 1)) return;
          if (ok) rest.forEach(r => { resume.picked[r.querySelector('.seg[data-res]').dataset.res] = '对'; });
          gradeDialog(paperId, b, Object.assign({}, resume, { saved: Object.assign({}, saved) }));
          if (ok) S.toast('已把 ' + rest.length + ' 题判为「对」——记得核对一遍再提交', 'warn', 6000);
        };
        U.$id('lgClear').onclick = () => {
          if (!current() || submitting) return;
          Object.keys(picked).forEach(k => delete picked[k]);
          rows.forEach(r => {
            r.querySelectorAll('.seg button').forEach(x => x.classList.remove('on'));
            r.classList.remove('done');
          });
          upd();
          setCur(0);
        };
        U.$id('lgCancel').onclick = () => S.closeDrawer(owner);
        U.$id('lgSubmit').onclick = async () => {
          if (!current() || submitting) return;
          const pairs = Object.keys(picked).map(id => id + '=' + picked[id]);
          if (!pairs.length) return S.toast('一题都没判', 'warn');
          /* ★ 2026-11-21（合并录入）：单批一次写库；合并模式按题回查所属批次拆成多条「批改」，
             逐批落库（每批各自的复习流水/连对/建议日照旧；任一批失败先停下报清楚，不吞批）。 */
          const jobs = isGroup
            ? batches.map(x => ({ paper: x.paperId, pairs: pairs.filter(p => ownerOf[p.split('=')[0]] === x.paperId) }))
              .filter(j => j.pairs.length)
            : [{ paper: paperId, pairs: pairs }];
          const note = U.$id('lgNote').value || '桌面版回录';
          const button = U.$id('lgSubmit');
          submitting = true; button.disabled = true; button.textContent = '正在提交…';
          try {
            const outs = [];
            for (const j of jobs) {
              const r = await H.mark('批改', { paper: j.paper, results: j.pairs.join(','), date: U.today(), note: note });
              /* ★ 2026-12-22：**不许**只留尾部 300 字。node 未捕获异常的原文是「源码框 + 堆栈」，
                 真正的 `Error: …` 在**头部** —— `slice(-300)` 恰好把它切掉，
                 用户看到的是一段没头没尾的裸堆栈（"录入对错失败"那次现场就是这样）。
                 改用 U.toolErrSummary（唯一实现）：保留判词行 + 从完整原文捞回涉及题号。 */
              if (!r || r.code !== 0) {
                const raw = String((r && (r.err || r.out)) || '批改失败');
                throw new Error(j.paper + '：' + U.toolErrSummary(raw, new Set(j.pairs.map(p => p.split('=')[0]))));
              }
              j.pairs.forEach(p => {
                const eq = p.indexOf('='), id = p.slice(0, eq), value = p.slice(eq + 1);
                results[id] = value; saved[id] = value;
                delete picked[id];
              });
              upd();
              outs.push((r.out || '').replace(/\s+/g, ' ').trim().slice(0, 60));
            }
            S.toast('已批改（' + jobs.length + ' 批）：' + outs.join(' ｜ '), 'ok', 8000);
            S.closeDrawer(owner); S.render(); S.regenBackground();
          } catch (e) { S.toast('录入对错失败：' + e.message, 'bad', 8000); }
          finally { submitting = false; if (current()) { button.disabled = false; button.textContent = '提交批改'; } }
        };
      },
    });
  }

  /* ---------- 撤销试卷（2026-10-24 用户要求）----------
     用户原话：「应该设置一个用户任何时候、任何阶段都可以撤销某张试卷的权限，
     当撤销了某张试卷，该试卷上的题目应该恢复成未组卷状态」。
     语义（走 _标记复习.mjs「撤批」，唯一写入口，壳侧白名单已含）：
       · 批次行从台账移除——未批改的卷直接回组卷池；
       · 已批改的卷：该卷写进每张卡的判分流水 reviews[] 一并撤销、错误次数回退、
         连对/建议复习日按剩余记录重算 ⇒ 卷面状态整体回到组卷前；
       · 错题卡本体（题干/答案/错因/原卷图）不动；
       · 防重复门禁从此不再把这批题算作「最近印过」（台账行已移除）⇒ 立即可重新组卷。
     批次号不复用由工具侧 ledger.paperSeq 水印保证（撤掉最大号也不会被新卷领走）。 */
  /* 撤销确认的题目清单（纯函数，门禁直接断言）。与 V.gradeRows 同一条铁律：
     左列＝**卷面题号**（纸上印的第几题），按台账 items 顺序逐题占位——
     撤错卷比不撤更坏，所以确认框里必须能按纸质卷对号。 */
  V.revokeList = function (items, lookup, results) {
    results = results || {};
    return (items || []).map(function (id, i) {
      const no = i + 1;   /* 卷面题号（与 gradeRows/qHtml 同口径：题号印在纸上，缺卡也得占位） */
      const c = ((lookup && lookup(id)) || {}).card || {};
      const q = String(c.question || '');
      const res = results[id] || '';
      return '<div class="lg-gline' + (res ? ' done' : '') + '" data-no="' + no + '">' +
        '<span class="lg-no" title="卷面第 ' + no + ' 题">' + no + '</span>' +
        '<span class="lg-id small num">' + U.esc(id) + '</span>' +
        '<span class="lg-q small" title="' + U.esc(q) + '">' + U.esc(q.slice(0, 44) || '（题干为空）') + '</span>' +
        '<span class="small ' + (res ? 'num' : 'muted') + '">' + (res ? '已判：' + U.esc(res) : '未录') + '</span>' +
        '</div>';
    }).join('');
  };
  function revokeDialog(paperId, b) {
    /* ★ 2026-11-22（显示层合并）：b 传**批次数组** = 撤整卷（同一次打印拆出的几批一起退）。
       题列按组内 items 连排（= 打印的整张纸，与合并录入抽屉同口径）；提交按组内批次
       逐批走「撤批」（复习流水回滚语义与单批一致；任一批失败先停下报清楚，不吞批）。
       单批（单个批次对象）行为与旧版逐字节一致。 */
    const isGroup = Array.isArray(b);
    const batches = isGroup ? b : [b];
    const items = isGroup ? batches.flatMap(x => (x && x.items) || []) : ((b && b.items) || []);
    const results = isGroup ? Object.assign({}, ...batches.map(x => (x && x.results) || {})) : ((b && b.results) || {});
    const graded = items.filter(id => results[id]).length;
    const kid0 = (batches[0] && batches[0].student) || (b && b.student);
    const lookup = id => M.cards.find(x => x.card.id === id && x.kid === kid0);
    const stageText = graded
      ? '这张卷已经录了 <b>' + graded + '/' + items.length + '</b> 题的结果：撤销后这些 对/半对/错 <b>一并从题库回滚</b>（连对、错误次数、建议复习日按剩余记录重算，可能退出「已掌握」）。'
      : '这张卷还没有录过结果：撤销后纸卷上做的内容将<b>无处回录</b>（孩子已经或快要做完的话，想清楚再撤）。';
    const label = isGroup ? batches.map(x => x.paperId).join('+') : paperId;
    const subjTxt = isGroup ? [...new Set(batches.map(x => x.subject || ''))].join('+') : (b && b.subject);
    /* 每次撤批独立落盘。重试从第一条未确认的批次继续，不能再撤已经删除的批次。 */
    const ids = isGroup ? batches.map(x => x.paperId) : [paperId];
    let next = 0;
    const owner = S.drawer({
      title: '↩ 撤销试卷 · ' + label + (b ? '（' + kid0 + ' · ' + subjTxt + ' · ' + items.length + ' 题）' : ''),
      body: '<div class="pp-note" style="border-left:4px solid var(--bad)"><b>撤销 = 整卷退回</b>：' + (isGroup ? '这张卷（跨学科拆成了 ' + batches.length + ' 个批次，一起退）' : '这张卷') + '从台账移除，卷上的 ' + items.length +
        ' 道题<b>全部恢复为未组卷</b>，立刻可以组进新卷。' + stageText + '</div>' +
        '<div class="small muted" style="margin:12px 0 8px">这张卷上的题（左列＝纸面上印的题号）：</div>' +
        '<div class="stack" style="gap:6px;max-height:45vh;overflow:auto">' + V.revokeList(items, lookup, results) + '</div>' +
        '<div class="small muted" style="margin-top:10px">题卡本体（题干/答案/错因/原卷图）不动；纸质卷想留底可先「👁 看这张卷」重印一份。撤错了也不要紧：题目都在池子里，重新组卷即可。</div>',
      footer: '<span id="rgProgress" class="small muted" style="flex:1">任何时候都可以撤，包括已批改的卷。</span>' +
        '<button class="btn" id="rgCancel">先不撤</button><button class="btn danger" id="rgSubmit">↩ 确认撤销整卷</button>',
      onMount: d => {
        const btn = U.$id('rgSubmit');
        U.$id('rgCancel').onclick = () => S.closeDrawer(owner);
        btn.onclick = async () => {
          if (btn.disabled || !S.drawerIsCurrent(owner)) return;
          const start = next;
          btn.disabled = true; btn.textContent = '⏳ 撤销中…';
          try {
            /* ★ 2026-11-22：组卷逐批撤（台账批次语义不变）；单批一次撤。任一批失败先停下报清楚。 */
            for (; next < ids.length; next++) {
              const pid = ids[next];
              const r = await H.mark('撤批', { paper: pid });
              /* ★ 2026-12-22：同批改——撤批失败的原文同样是"头部有判词、尾部是堆栈"，
                 slice(-300) 会把原因切掉。走 U.toolErrSummary。 */
              if (!r || r.code !== 0) throw new Error(U.toolErrSummary(String((r && (r.err || r.out)) || '撤销失败')));
              _ledgerCache = null;
              if (sheet && (sheet.batch === pid || (sheet.batchIds || []).includes(pid) || Object.values(sheet.committed || {}).includes(pid))) sheet = null;
            }
            S.closeDrawer(owner);
            S.toast('已撤销 ' + label + '：卷上 ' + items.length + ' 题恢复为未组卷，可重新组卷', 'ok', 9000);
          } catch (e) {
            const progress = next ? '已撤销 ' + ids.slice(0, next).join('、') + '；未撤销 ' + ids.slice(next).join('、') + '。' : '';
            S.toast(progress + '撤销失败：' + e.message, 'bad', 10000);
            if (S.drawerIsCurrent(owner)) {
              if (progress) U.$id('rgProgress').textContent = progress;
              btn.disabled = false; btn.textContent = next ? '↩ 继续撤销剩余批次' : '↩ 确认撤销整卷';
            }
          } finally {
            /* 部分成功同样刷新历史和状态；即使用户关闭抽屉，也能从未撤的批次继续。 */
            if (next > start) {
              if (S.currentRoute() === 'paper') S.render();
              S.regenBackground();
            }
          }
        };
      },
    });
  }
})();
