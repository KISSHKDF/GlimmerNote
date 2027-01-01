/* 错题本 2.0 · 题库浏览：多维筛选 + 全文搜 + 详情抽屉（复习史/错题记录/原卷定位） */
(function () {
  const U = CTB.util, M = CTB.model, H = CTB.host, S = CTB.shell;
  const V = CTB.views.bank = {};

  const DEFAULT = { q: '', subject: '全部', diff: '全部', layer: '全部', stage: '全部', state: '全部', blind: '全部', code: '', kp: '', hasImg: false, starOnly: false, sort: 'new' };
  const savedFilters = U.lsGet('ctb2.filters', {});
  let f = Object.assign({}, DEFAULT);
  if (savedFilters && typeof savedFilters === 'object' && !Array.isArray(savedFilters)) {
    for (const k of Object.keys(DEFAULT)) if (typeof savedFilters[k] === typeof DEFAULT[k]) f[k] = savedFilters[k];
  }
  if (!['new', 'old', 'err', 'id', 'due'].includes(f.sort)) f.sort = DEFAULT.sort;
  let mdRequest = 0;
  const save = () => U.lsSet('ctb2.filters', f);

  /* 重点是当前设备的学习意图，不改题库、准入或正式复习记录。
     键含学生、学科、卡号，避免同号卡跨学生/学科串在一起；保存须读回确认，不能静默“已收藏”。 */
  const STAR_KEY = 'ctb2.starred';
  function decodeStars(raw) {
    const value = raw === null ? [] : JSON.parse(raw);
    if (!Array.isArray(value) || value.some(k => typeof k !== 'string')) throw new Error('重点记录格式异常');
    return new Set(value);
  }
  let stars = new Set(), starRevision = 0, starStorageHealthy = true;
  function readStars() {
    try { stars = decodeStars(localStorage.getItem(STAR_KEY)); starRevision++; starStorageHealthy = true; }
    catch (_) { stars = new Set(); starRevision++; starStorageHealthy = false; return false; }
    return true;
  }
  function warnStarStorage() {
    S.toast('本机重点记录格式异常：当前暂按“无重点”显示，未覆盖原存储；请检查本机存储后再修改。',
      'bad', 9000, 'bank.starStorageCorrupt', 60000);
  }
  readStars();
  V.starKey = x => JSON.stringify([x.kid, x.subject, x.card.id]);
  V.isStarred = x => stars.size > 0 && stars.has(V.starKey(x));
  V.toggleStar = function (x) {
    const key = V.starKey(x); let turnOn, writeAccepted = false, readbackFailed = false;
    try {
      const next = decodeStars(localStorage.getItem(STAR_KEY));
      /* storage 事件异步跨标签派发；以刚读到的持久值决定 toggle，不能用可能过期的内存快照。 */
      turnOn = !next.has(key);
      if (turnOn) next.add(key); else next.delete(key);
      const encoded = JSON.stringify([...next]);
      localStorage.setItem(STAR_KEY, encoded);
      writeAccepted = true;
      let persisted;
      try { persisted = localStorage.getItem(STAR_KEY); }
      catch (e) { readbackFailed = true; throw e; }
      if (persisted !== encoded) throw new Error('存储读回内容与本次请求不一致');
      stars = next; starRevision++;
    } catch (e) {
      /* 写入可能已经提交，但读回确认失败；不能继续显示旧 Set，也不能让筛选缓存沿用旧重点。
         重新读取持久态：读得出就按它同步，仍读不出则 readStars fail-closed 为无重点。 */
      const readable = readStars();
      if (S.currentRoute && S.currentRoute() === 'bank') {
        renderList();
        if (!readable) warnStarStorage();
      }
      const status = !writeAccepted ? '重点未能保存' : readbackFailed
        ? '重点状态未能确认（写入可能已经生效）'
        : '重点状态未能确认（本机存储与本次请求不一致）';
      throw new Error(status + '，请检查本机存储后重试（' + e.message + '）');
    }
    return turnOn;
  };
  if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('storage', e => {
    if (e.key !== STAR_KEY && e.key !== null) return;
    const ok = readStars();
    if (S.currentRoute && S.currentRoute() === 'bank') {
      renderList();
      if (!ok) warnStarStorage();
    }
  });

  /* 同一次渲染会为顶栏、计数和列表重复筛选/排序。缓存只跟当前数据对象、筛选、学生、
     日期和重点版本走；不缓存可变的卡片内容，也不跨重读/日期切换复用到期判定。 */
  let filterCache = null;

  V.sub = () => { const n = filtered().length; return '筛选出 ' + n + ' 题'; };

  function filtered() {
    const signature = JSON.stringify([M.student(), U.today(), f, starRevision]);
    if (filterCache && filterCache.state === M.state && filterCache.cards === M.cards && filterCache.signature === signature) return filterCache.list;
    let cs = M.cardsOf();
    if (f.starOnly) cs = cs.filter(V.isStarred);
    if (f.code) cs = cs.filter(x => M.causeKey(x.card) === f.code);
    /* ★ 2026-11-13（批次 4 / 错因阶段维）：按"错在解题的哪一步"筛。
       ⚠ 这里**不能**用空串表示"全部"：老卡与"拿不准"的卡恰好就是空值，
         所以"未填"是一个**显式选项**（找那些还没定阶段的卡，正是要补录的清单）。 */
    if (f.stage !== '全部') {
      cs = cs.filter(x => f.stage === '未填' ? !x.card.causeStage : String(x.card.causeStage || '') === f.stage);
    }
    /* 考点筛选（2026-11-09）：stats 薄弱考点榜点进来就是这个值；与错因代码筛选同层级的精确匹配。
       kpoints 缺失/为空的卡在选了考点后自然被滤掉——不是缺陷，是口径（有标签才谈得上按标签筛）。 */
    if (f.kp) cs = cs.filter(x => (x.card.kpoints || []).includes(f.kp));
    if (f.subject !== '全部') cs = cs.filter(x => x.subject === f.subject);
    if (f.diff !== '全部') cs = cs.filter(x => x.card.difficulty === f.diff);
    if (f.layer !== '全部') cs = cs.filter(x => M.causeLayerOf(x.card) === f.layer);
    if (f.blind === 'ok') cs = cs.filter(x => M.blindCls(x.card).ok === true);
    if (f.blind === 'no') cs = cs.filter(x => M.blindCls(x.card).ok !== true);
    if (f.hasImg) cs = cs.filter(x => x.card.img);
    if (f.state !== '全部') cs = cs.filter(x => stateOf(x.card) === f.state);
    if (f.q.trim()) {
      const q = f.q.trim().toLowerCase();
      cs = cs.filter(x => [x.card.id, x.card.question, x.card.type, x.card.source, x.card.causeDesc, (x.card.kpoints || []).join(' ')].join(' ').toLowerCase().includes(q));
    }
    const overdue = f.sort === 'due' ? new Map(cs.map(x => [x, M.dueInfo(x.card).overdue || 0])) : null;
    const cmp = {
      new: (a, b) => String(b.card.sourceDate || '').localeCompare(a.card.sourceDate || ''),
      old: (a, b) => String(a.card.sourceDate || '').localeCompare(b.card.sourceDate || ''),
      err: (a, b) => (b.card.errorCount || 1) - (a.card.errorCount || 1),
      id: (a, b) => a.card.id.localeCompare(b.card.id),
      due: (a, b) => overdue.get(b) - overdue.get(a) || String(a.card.nextDue || '~').localeCompare(b.card.nextDue || '~'),
    }[f.sort];
    const list = cs.slice().sort(cmp);
    filterCache = { state: M.state, cards: M.cards, signature, list };
    return list;
  }
  function stateOf(c, info) {
    if (c.status === '已归档' || c.reviewStatus === '已归档') return '已归档';
    if (M.mastered(c)) return '已掌握';
    if (c.reviewStatus === '复习中·待批改') return '待批改';
    const d = info || M.dueInfo(c);
    if (d.code === 'due') return '到期';
    if (c.reviewCount) return '复习中';
    return '未复习';
  }
  /* ★ 2026-12-01（口径统一 · 互斥划分说明）：
     本页的「状态」筛选是**互斥划分**（一张卡只落一个桶，判定顺序：已归档 > 已掌握 >
     待批改 > 到期 > 复习中 > 未复习）⇒ 「状态=到期」筛出来的数**必然小于**首页的
     「到期待复习」——差额就是「已掌握但建议日没清」与「印过卷在等家长批改」那两类。
     这不是 bug，是**两个不同的数**；但修前界面上一个字都没说 ⇒ 用户看到
     「统计页 86 / 复习流 34 / 题库筛 20」会以为数据在丢。
     现在把差额写进筛选台，让三个数能互相印证（唯一口径真源 = `M.dueBuckets`）。 */
  function stateGapNote() {
    const b = M.dueBuckets(M.cardsOf());
    if (!b.dueAll) return '';
    const parts = [];
    if (b.duePractice !== b.dueAll) parts.push('现在就能练 <b class="num">' + b.duePractice + '</b>');
    if (b.dueMastered) parts.push('已掌握待清 <b class="num">' + b.dueMastered + '</b>');
    if (b.duePending) parts.push('等批改 <b class="num">' + b.duePending + '</b>');
    if (!parts.length) return '';
    return '<div class="small muted" style="margin-top:6px">ℹ 账面到期 <b class="num">' + b.dueAll + '</b> 题；' +
      '本页「状态」筛选按互斥划分显示，每题只显示一种状态：' +
      parts.join('、') + (b.dueBlocked ? '、暂不可练 <b class="num">' + b.dueBlocked + '</b>' : '') + '。</div>';
  }

  V.render = function (el) {
    const all = M.cardsOf();
    const subjects = ['全部'].concat([...new Set(all.map(x => x.subject))]);
    filterCache = null;
    if (!starStorageHealthy) warnStarStorage();
    const fn = filtered().length;
    const advancedN = ['diff', 'layer', 'stage', 'blind'].filter(k => f[k] !== '全部').length + (f.kp ? 1 : 0) + (f.code ? 1 : 0);
    /* ★ 2026-10-26 重做筛选台（用户截图原话「这个界面好丑啊，就不能改漂亮点嘛」）。
       旧结构的毛病：四行胶囊各自把第一个"全部"当标签用 ⇒ 每行起点不齐、错因和状态挤一行、
       盲解和"只有图"挤一行；搜索框/下拉/按钮三种控件高矮不一。
       新结构：一行搜索条（搜索 + 只有图 + 排序 + 重置）+ 五行**带标签列**的筛选行，
       标签列固定 38px ⇒ 五行的胶囊左边缘对齐；胶囊统一 26px 高、选中态用品牌软底。 */
    const row = (label, inner) => '<div class="bk-frow"><span class="bk-flabel">' + label + '</span>' + inner + '</div>';
    el.innerHTML =
      '<div class="card bk-filters">' +
      '<div class="bk-searchrow">' +
      '<span class="bk-search"><span class="bk-search-ic">🔍</span>' +
      '<input id="bkQ" type="text" class="bk-q" aria-label="搜索题干、编号、知识点或来源" placeholder="搜题干 / 编号 / 知识点 / 来源" value="' + U.esc(f.q) + '"></span>' +
      '<button class="chip bk-imgchip' + (f.starOnly ? ' on' : '') + '" aria-pressed="' + f.starOnly + '" data-k="starOnly" title="只看这台设备上标为重点的题，不影响复习日期">☆ 只看重点</button>' +
      '<button class="chip bk-imgchip' + (f.hasImg ? ' on' : '') + '" aria-pressed="' + f.hasImg + '" data-k="hasImg" title="只留有原卷截图的题">🖼 只有图</button>' +
      '<select id="bkSort" class="bk-sort" aria-label="题目排序">' + opt([['new', '最新入册'], ['old', '最早入册'], ['due', '到期最优先'], ['err', '错得最多'], ['id', '按编号']], f.sort) + '</select>' +
      '<button class="btn sm ghost bk-reset" id="bkReset">重置筛选</button></div>' +
      '<div class="bk-frows">' +
      row('学科', chipRow('subject', subjects, f.subject)) +
      row('状态', chipRow('state', ['全部', '未复习', '到期', '复习中', '待批改', '已掌握', '已归档'], f.state)) +
      '<details class="advanced-options"' + (advancedN ? ' open' : '') + '><summary>更多筛选' + (advancedN ? ' · 已启用 ' + advancedN + ' 项' : ' · 难度、错因与考点') + '</summary><div class="stack" style="gap:8px">' +
      row('难度', chipRow('diff', ['全部'].concat(M.DIFFS), f.diff)) +
      row('错因', '<div class="chips">' +
        '<button class="chip' + (f.layer === '全部' ? ' on' : '') + '" aria-pressed="' + (f.layer === '全部') + '" data-k="layer" data-v="全部">全部</button>' +
        ['K', 'L', 'S'].map(k => '<button class="chip' + (f.layer === k ? ' on' : '') + '" aria-pressed="' + (f.layer === k) + '" data-k="layer" data-v="' + k + '" title="' + M.LAYER[k].name + '"><span class="chip-dot" style="background:' + M.LAYER[k].color + '"></span>' + k + ' ' + M.LAYER[k].name + '</button>').join('') + '</div>') +
      /* ★ 2026-11-13（批次 4 / 错因阶段维）：'未填' 是显式选项 —— 点它就是要一份"还没定阶段的清单"。
         title 里写清这一维与 K/L/S 正交，免得用户以为它是错因层的别名。 */
      row('阶段', chipRow('stage', ['全部', '审题', '转化', '求解', '书写', '未填'], f.stage,
        v => v === '未填' ? '未填' : v === '全部' ? '全部' : v)) +
      row('盲解', chipRow('blind', ['全部', 'ok', 'no'], f.blind, v => v === 'ok' ? '已通过' : v === 'no' ? '未过 / 存疑' : '全部')) +
      row('考点', kpSelect(all)) +
      '</div></details></div></div>' +
      stateGapNote() +
      '<div class="row bk-bar"><span class="small muted" id="bkCount">' + countHtml(fn) + '</span>' +
      '<span class="small muted">' + (f.starOnly ? '重点只保存在本机，可直接练习或组卷。' : '点题目看详情，点 ☆ 标为重点') + '</span>' +
      '<span class="tb-sp"></span><button class="btn sm" id="bkAddBasket">＋ 选入筛选结果（前 30 题）</button>' +
      '<button class="btn sm" id="bkReviewSel">🔁 练习筛选结果</button></div>' +
      '<div id="bkList"></div>' +
      '<div class="selection-summary" aria-label="已选题目"><div><b id="bkSelected" role="status" aria-live="polite"></b>' +
      '<div class="small muted">按当前学生分别保存选题，可组卷打印，也可在屏幕上复习；移出不会删除卡片。</div></div>' +
      '<span class="tb-sp"></span><button class="btn sm" id="bkReviewBasket">用已选题复习</button>' +
      '<button class="btn primary" id="bkOpenSelected">查看已选题 →</button></div>';

    if (f.code) {
      el.insertAdjacentHTML('afterbegin', '<div class="row bk-codebar"><span class="tag info">错因代码筛选：<b>' + U.esc(f.code) + '</b></span><button class="btn xs ghost" id="clrCode">✕ 取消此筛选</button></div>');
      U.$id('clrCode').onclick = () => { f.code = ''; save(); S.render(); };
    }
    renderList();
    const search = U.$id('bkQ');
    const refreshSearch = U.debounce(() => {
      if (U.$id('bkQ') !== search) return;  // 离页或重绘后，旧输入不能再碰新视图
      renderList();
    }, 200);
    search.oninput = e => { f.q = String(e.target.value || ''); save(); refreshSearch(); };
    U.$id('bkSort').onchange = e => { f.sort = e.target.value; save(); renderList(); };
    /* 考点下拉（2026-11-09）：改动走 renderList 不整页重绘（与排序/搜索同口径）；来源面板词汇按频次排。 */
    const kpEl = U.$id('bkKp');
    if (kpEl) kpEl.onchange = e => { f.kp = e.target.value; save(); renderList(); };
    U.$id('bkReset').onclick = () => { f = Object.assign({}, DEFAULT); save(); S.render(); };
    /* 键盘可达（F-RB-7）：chip 此前是裸 span（tabIndex -1，实测 25/25 不可 Tab） */
    el.querySelectorAll('.chip[data-k]').forEach(c => {
      c.onclick = () => {
        const k = c.dataset.k;
        if (k === 'hasImg' || k === 'starOnly') f[k] = !f[k]; else f[k] = c.dataset.v;
        const v = c.dataset.v;
        save(); S.render();
        const next = Array.from(document.querySelectorAll('.chip[data-k]')).find(x => x.dataset.k === k && x.dataset.v === v);
        if (next) next.focus({ preventScroll: true });
      };
    });
    U.$id('bkOpenSelected').onclick = () => S.route('paper', { reset: true });
    U.$id('bkReviewBasket').onclick = () => startReview(M.basketCards().filter(x => M.canGroup(x.card)));
    U.$id('bkReviewSel').onclick = () => {
      /* ⚠ BUG-15（中）：此前直接 `startSession(filtered())` **没过准入门禁** ——
         同文件 :263 的"单题复习"有门禁，三条入口只有这条漏了
         （实测 202 张里 59 张 canGroup=false，含 1 张已归档）。
      /* ⚠ 2026-10-25（用户连点 3 次都见「这批题都没过准入」，回查全库全是绿的）：
         旧文案把两种不同情形说成同一句话——①筛选后本来就 **0 题**（如筛「盲解未过/存疑」、
         「待批改」，而该生全库盲✓）；②有题但全被 canGroup 拦。0 题时说"都没过准入"是
         冤枉数据，用户逐题核对全绿反而更糊涂。现在两态分开说，且把被拦原因**按门禁逐项
         计数**，让提示自己拿出证据（与工具侧同口径：在册/未掌握/盲解/答案来源）。 */
      const all = filtered();
      /* ⚠ 2026-10-25（第三轮报障的元凶）：`filtered()` 返回的是**包装对象** {key,kid,subject,card}，
         旧写法 `all.filter(M.canGroup)` 把包装对象直接喂给要裸卡的 canGroup
         ⇒ `status` 取不到 ⇒ inBook 恒 false ⇒ **每道题都被判"没过准入"**
         （实测 177/177 题门禁全绿却全被拦）。必须显式传 `x.card`。 */
      const list = all.filter(x => M.canGroup(x.card));
      if (!list.length) {
        if (!all.length) {
          return S.toast('当前筛选筛出 0 题，开不了复习会——放宽筛选（如把「状态/盲解」切回·全部）再试', 'warn', 7000);
        }
        const why = {};
        for (const x of all) {
          const c = x.card;
          const a = M.admitOf(c);
          let r;
          if (!M.inBook(c)) r = '非在册（撤卡/归档）';
          else if (M.mastered(c)) r = '已掌握（不回锅）';
          else if (a && !a.ok) r = M.admitWhy(c) || '准入未过';
          else {
            /* 残余桶细分：盲解状态词 vs 指纹新鲜度，别再笼统说"盲解未过" */
            const bm = M.blindCls(c);
            const fv = M.blindFreshOf(c);
            r = bm.ok !== true ? ('盲解状态:' + (c.blindStatus || '空'))
              : (fv !== undefined && fv !== '有效') ? ('盲解指纹:' + fv)
              : '未知拦截(数据异常)';
          }
          why[r] = (why[r] || 0) + 1;
        }
        const brief = Object.keys(why).sort((p, q) => why[q] - why[p])
          .map(k => k + ' ' + why[k] + '题').join('，');
        /* 探针（2026-10-25）：F-60 修好后"全被拦"应当极罕见。只在真出现"未知拦截"桶时
           才把原始值摆出来 —— 上次正是靠它一眼看出「指纹=有效、准入=过却仍被拦」，
           从而把排查从"数据质量"拉到"入参类型"。平时不打扰用户。 */
        let probe = '';
        if (why['未知拦截(数据异常)']) {
          const c0 = all[0].card, k0 = (M.keyOf && M.keyOf.get(c0)) || '(无键)';
          const rawBF = ((M.state && M.state.blindFresh) || {})[k0];
          const rawAD = ((M.state && M.state.admit) || {})[k0];
          probe = ' ［样例 ' + c0.id + ' 键=' + k0 + '，盲=' + (c0.blindStatus || '空')
            + '，指纹=' + (rawBF === undefined ? '缺' : rawBF)
            + '，准入=' + (rawAD ? (rawAD.ok ? '过' : rawAD.why) : '缺') + '］';
        }
        return S.toast('这 ' + all.length + ' 题全被拦：' + brief + '。' + probe + ' 先补门禁/点⟳重刷，或换筛选范围', 'warn', 12000);
      }
      startReview(interleave(list));
    };
    U.$id('bkAddBasket').onclick = () => {
      const cur = new Set(M.basket());
      for (const x of filtered().slice(0, 30)) cur.add(x.kid + '|' + x.card.id);
      const before = M.basketCount();
      M.basketSet([...cur]);
      renderList();
      S.toast('新选入 ' + (M.basketCount() - before) + ' 题，已选共 ' + M.basketCount() + ' 题', 'ok');
    };
  };
  function startReview(list, options) {
    if (M.session) {
      S.toast('上次复习还在，已打开原进度。请先继续、保存或结束本场，再开始新练习。', 'warn', 7000);
      S.closeDrawer(); S.route('review'); return;
    }
    if (!list.length) return S.toast('已选题里暂时没有可练的题，请先查看题目的复核状态。', 'warn');
    M.startSession(list, options); S.closeDrawer(); S.route('review');
  }
  V.onParam = function (p) {
    if (!p) return;
    if (p.starOnly === true) { f = Object.assign({}, DEFAULT, { starOnly: true }); save(); return; }
    if (p.code) { f = Object.assign({}, DEFAULT, { code: p.code }); save(); return; }
    /* 考点联动入口（2026-11-09）：stats 薄弱知识点榜点击带 kp 进来（镜像 p.code 模式） */
    if (p.kp) { f = Object.assign({}, DEFAULT, { kp: p.kp }); save(); return; }
    /* ⚠ 2026-12-01（C3-2 清理）：此前这里还有一条 `if (p.blind) { f.blind = p.blind; f.q=''; ... }`。
       它是**永远进不去的死分支** ——
         · 全仓 `route('bank', {blind: ...})` 的产出者**0 个**（本次发版把复习流里的「按盲解未过筛出来看原因」
           按钮删了；取证：src/app/js 全域搜 `blind:` 且带 route 的命中 0 处，
           唯一提到它的只有 tests\verify-v2-route-cta.cjs 的**注释**）；
         · 且 `neg-review-counts.cjs` 还专门断言「界面上不得再出现 `bankBlind` 入口」⇒ 那个按钮确实没了。
       ⇒ 留着它只会让人以为"还能从外部跳进来按盲解筛"。
       ⚠ 但 `f.blind` **这个筛选状态本身要留着** —— 题库页的「盲解」筛选胶囊行（见上方
         `chipRow('blind', ['全部','ok','no'], ...)`）仍在用它，删了会让那个筛选器永远失效。
         删的只是**路由参数入口**，不是筛选能力。 */
    if (p.openKey) { const x = M.cards.find(c => c.key === p.openKey); if (x) openCard(x); }
  };

  function opt(arr, sel) { return arr.map(([v, t]) => '<option value="' + U.esc(v) + '"' + (v === sel ? ' selected' : '') + '>' + U.esc(t) + '</option>').join(''); }
  /* 考点下拉（2026-11-09）：词汇=当前学生范围卡的 kpoints 并集，按出现次数降序（同数按 zh 拼音）。
     计数展示让"这个考点有几张卡"一眼可见；值进属性位必须 esc（F-48 同款纪律）。 */
  function kpSelect(all) {
    const freq = Object.create(null);
    for (const x of all) for (const k of (x.card.kpoints || [])) { if (k) freq[k] = (freq[k] || 0) + 1; }
    const entries = Object.entries(freq).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'));
    return '<select id="bkKp" class="bk-sort" aria-label="按考点筛选"><option value=""' + (f.kp ? '' : ' selected') + '>全部考点</option>' +
      entries.map(([k, n]) => '<option value="' + U.esc(k) + '"' + (k === f.kp ? ' selected' : '') + '>' + U.esc(k) + '（' + n + '）</option>').join('') +
      '</select>';
  }
  /* 一行筛选片（2026-10-26 重做）：标签由外层的 .bk-flabel 提供，这里只出胶囊。
     调用方用 row('学科', chipRow(...)) 把标签列与胶囊列拼起来 ⇒ 各行左边缘对齐。 */
  function chipRow(key, vals, cur, lb) {
    /* F-48：`v`（学科名/状态名，来自 _索引.json）此前**两处都未 esc** —— 既进 data-v 属性位，也进文本位。
       学科名含 `"` 会属性逃逸 + 点该 chip 还会把半截值写进 f.subject。
       F-RB-7：补 role/tabindex，让 chip 能 Tab 到、回车/空格可激活。 */
    return '<div class="chips">' + vals.map(v => '<button class="chip' + (v === cur ? ' on' : '') + '" aria-pressed="' + (v === cur) + '" data-k="' + U.esc(key) + '" data-v="' + U.esc(v) + '">' + (lb ? lb(v) : U.esc(v)) + '</button>').join('') + '</div>';
  }
  /* 错因层白名单（F-47）：causeLayer 只许进白名单类名，非法值既不进 class 也不显示。
     层名统一经 M.causeLayerOf（causeCode 首字母优先），显示文本统一经 M.causeText。 */
  function layerCls(c) { const v = M.causeLayerOf(c); return M.LAYER[v] ? 'tag ' + v : 'tag gray'; }
  function layerText(c) { return M.causeText(c); }
  function interleave(list) {           // 交错：同科目不连排（interleaving 练习效应，方向性共识）
    const bySj = Object.create(null); for (const x of list) (bySj[x.subject] = bySj[x.subject] || []).push(x);
    const out = []; let go = true;
    while (go) { go = false; for (const k in bySj) if (bySj[k].length) { out.push(bySj[k].shift()); go = true; } }
    return out;
  }

  /* 计数条片段（唯一来源）：renderList 与 V.render 共用，避免「列表已过滤、计数还是旧值」 */
  function countHtml(n) {
    const total = M.cardsOf().length;
    return '共 <b class="num">' + n + '</b> 题' +
      (n !== total ? '（本范围 <b class="num">' + total + '</b> 题，筛掉 <b class="num">' + (total - n) + '</b>）' : '');
  }
  function renderSelection(picked) {
    const selected = U.$id('bkSelected');
    const ready = picked.filter(x => M.canGroup(x.card)).length;
    if (selected) selected.textContent = '已选 ' + picked.length + ' 题' + (ready !== picked.length ? ' · 可练 ' + ready + ' 题，待处理 ' + (picked.length - ready) + ' 题' : '');
    const rev = U.$id('bkReviewBasket'); if (rev) rev.disabled = ready === 0;
    if (S.refreshNavSummary) S.refreshNavSummary(); else S.refreshSub();
  }
  function renderList() {
    const box = U.$id('bkList');
    if (!box) return;
    const list = filtered();
    const cEl = U.$id('bkCount'); if (cEl) cEl.innerHTML = countHtml(list.length);
    const picked = M.basketCards(), selectedKeys = new Set(picked.map(x => x.key));
    const visible = list.map(x => row(x, selectedKeys.has(x.key)));
    box.innerHTML = list.length ? visible.join('') : emptyBox();
    renderSelection(picked);
    const bulk = U.$id('bkAddBasket'); if (bulk) bulk.disabled = list.length === 0;
    const study = U.$id('bkReviewSel'); if (study) study.disabled = list.length === 0;
    /* 键盘可达（F-RB-7）：行此前是裸 div（实测 202/202 不可 Tab），键盘用户只能看不能用。
       绑定走**事件委托**：逐行绑定是 202 行 × 2 = 404 个监听器，委托后只剩 1 组，
       行为等价（先判行内按钮，再判行本体）。
       性能口径（_probe\_perf-ab.cjs，202 卡、15 次采样、热身 6 次）：委托中位 6.6~7.1ms、
       逐行绑定中位 5.1~7.1ms —— **同一噪声带**，委托是结构上的省，不敢称提速。 */
    const byKey = new Map(list.map(x => [x.key, x]));
    const byStar = new Map(list.map(x => [V.starKey(x), x]));
    box.onclick = e => {
      const t = e.target;
      const action = t.closest && t.closest('[data-a]');
      if (action) {
        const a = action.dataset.a;
        if (a === 'reset') { f = Object.assign({}, DEFAULT); save(); S.render(); }
        else if (a === 'clearQ') { f.q = ''; f.code = ''; f.kp = ''; save(); S.render(); }
        else if (a === 'allStu') { M.student('全部'); S.render(); }
        else if (a === 'reload') S.reload();
        else if (a === 'ingest') S.route('ingest');
        return;
      }
      const pb = t.closest && t.closest('[data-print]');
      if (pb) { const x = byKey.get(pb.dataset.print); if (x) CTB.views.paper.singlePreview(x); return; }
      const star = t.closest && t.closest('[data-star]');
      if (star) {
        const x = byStar.get(star.dataset.star); if (!x) return;
        let on;
        try { on = V.toggleStar(x); } catch (err) { S.toast(err.message, 'bad', 9000); return; }
        if (f.starOnly) {
          renderList();
          const next = box.querySelector('[data-star]') || document.querySelector('[data-k="starOnly"]');
          if (next) next.focus({ preventScroll: true });
        } else {
          star.setAttribute('aria-pressed', String(on)); star.classList.toggle('on', on);
          star.setAttribute('aria-label', starLabel(x, on)); star.title = on ? '取消重点' : '标为重点';
          star.textContent = on ? '★' : '☆';
        }
        return;
      }
      const bb = t.closest && t.closest('[data-basket]');
      if (bb) {
        const key = bb.dataset.key;
        const wasSelected = bb.getAttribute('aria-pressed') === 'true';
        M.basketToggle(byKey.get(key));
        const current = M.basketCards(), chosen = current.some(x => x.key === key);
        if (chosen === wasSelected) S.toast('选题没有保存，请检查本机存储后重试。', 'warn');
        bb.setAttribute('aria-pressed', String(chosen)); bb.classList.toggle('ok', chosen);
        bb.textContent = chosen ? '✓ 已选入' : '＋ 选入试卷';
        bb.title = chosen ? '移出试卷' : '选好后到已选题预览、打印';
        renderSelection(current); bb.focus({ preventScroll: true });
        return;
      }
      const r = t.closest && t.closest('.lrow');
      if (r) { const x = byKey.get(r.dataset.k); if (x) openCard(x); }
    };
    box.onkeydown = e => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const r = e.target.closest && e.target.closest('.lrow');
      if (!r || e.target !== r) return;        /* 行内按钮自己处理，别抢它的键 */
      e.preventDefault();
      const x = byKey.get(r.dataset.k); if (x) openCard(x);
    };
  }
  /* 空态三段式（沿用总览的设计语言）。
     ⚠ 2026-10-11（F-RB-3，高）**本仓铁律「空真不得报通过」**：此前无论哪种零结果，
     都只印一句「没有符合条件的题 / 换个筛选或清空搜索」——探针实测「筛选挡掉 202 题」
     与「这个范围本来一张卡都没有」两个场景的文案**逐字符相同**。
     在后者上那句建议是错的（没有筛选可换、也没有搜索可清），用户会以为数据丢了。
     现在按「有数据的 0」与「还没开始的 0」分开，并各给一个可点的下一步。 */
  function emptyBox() {
    const total = M.cardsOf().length;
    if (!total) {
      return '<div class="card"><div class="empty ready"><div class="e-ic">📚</div><b>这个范围还没有错题卡</b>' +
        '<div class="e-sub">不是筛选挡掉的——当前学生档里本来就没有卡（全库共 <b class="num">' + M.cards.length + '</b> 张）。' +
        '可以录入新错题；若确实刚导入，点「重读数据」刷新。</div>' +
        '<div class="e-act"><button class="btn sm primary" data-a="ingest">录入第一道题</button>' +
        (M.cards.length ? '<button class="btn sm" data-a="allStu">看全部学生</button>' : '') +
        '<button class="btn sm" data-a="reload">⟳ 重读数据</button></div></div></div>';
    }
    /* 有数据的 0：说清「本范围 N 题，被哪些筛选挡掉」，并给最省事的一步 */
    const active = [];
    if (f.q.trim()) active.push('搜索「' + U.esc(f.q.trim()) + '」');
    if (f.code) active.push('错因代码 ' + U.esc(f.code));
    if (f.subject !== '全部') active.push('学科 ' + U.esc(f.subject));
    if (f.diff !== '全部') active.push('难度 ' + U.esc(f.diff));
    if (f.layer !== '全部') active.push('错因层 ' + U.esc(f.layer));
    if (f.stage !== '全部') active.push('阶段 ' + U.esc(f.stage));
    if (f.state !== '全部') active.push('状态 ' + U.esc(f.state));
    if (f.blind !== '全部') active.push('盲解 ' + (f.blind === 'ok' ? '已通过' : '未过/存疑'));
    if (f.kp) active.push('考点 ' + U.esc(f.kp));       // 2026-11-09：新筛选项必须同步空态清单（F-RB-3 空态不得说谎）
    if (f.hasImg) active.push('只有图');
    if (f.starOnly) active.push('只看重点（在题目右侧点 ☆ 标记）');
    return '<div class="card"><div class="empty ready"><div class="e-ic">🔍</div><b>筛选把 ' + total + ' 题全挡掉了</b>' +
      '<div class="e-sub">这个范围<b>有</b> <b class="num">' + total + '</b> 张卡，是下面这 <b class="num">' + active.length + '</b> 个条件同时生效筛成了 0 条：' +
      active.join(' ＋ ') + '。试试清除搜索或重置筛选。</div>' +
      '<div class="e-act"><button class="btn sm primary" data-a="reset">重置全部筛选</button>' +
      ((f.q.trim() || f.code || f.kp) ? '<button class="btn sm" data-a="clearQ">只清搜索/错因代码/考点</button>' : '') +
      '</div></div></div>';
  }
  function reviewPending(c) {
    const a = M.admitOf(c), fresh = M.blindFreshOf(c);
    return M.blindCls(c).ok === true && (!a || fresh !== '有效' ||
      (!a.ok && /快录严谨复核|盲解门禁未通过|盲解指纹未通过/.test(a.why || '')));
  }
  function starLabel(x, on) { return (on ? '取消重点 ' : '标为重点 ') + x.kid + ' ' + x.subject + ' ' + x.card.id; }
  function row(x, inBasket) {
    const c = x.card, d = M.dueInfo(c), st = stateOf(c, d);
    const bm = M.blindCls(c);
    const star = V.isStarred(x);
    return '<div class="lrow" role="button" tabindex="0" data-k="' + U.esc(x.key) + '" title="点击/回车看详情">' +
      (c.img ? '<img class="thumb" loading="lazy" data-thumb="' + U.esc(H.asset(c.img)) + '" src="' + U.esc(H.asset(c.img)) + '" alt="">' : '<div class="thumb thumb-no">无图</div>') +
      '<div class="lr-main"><div class="lr-t"><b class="num">' + U.esc(c.id) + '</b>　' + U.esc(c.question) + '</div>' +
      '<div class="lr-x">' + U.esc(c.type || '题目') + ' · ' + U.esc(c.source || '') + ' · ' + U.esc(c.sourceDate || '') + '</div></div>' +
      '<span class="' + layerCls(c) + '" title="错因三层">' + U.esc(layerText(c)) + (c.causeConfirmed === false ? ' ⚠' : '') + '</span>' +
      '<span class="diff-' + U.esc(c.difficulty) + ' diff-tag">' + U.esc(c.difficulty || '') + '</span>' +
      '<span class="tag ' + ({ '到期': 'bad', '待批改': 'warn', '已掌握': 'ok', '已归档': 'gray', '未复习': 'gray', '复习中': 'info' }[st]) + '">' + st + (d.code === 'due' ? '·' + d.label : '') + '</span>' +
      (bm.ok === true && reviewPending(c) ? '<span class="tag warn" title="历史盲解通过，当前复核未完成或证据已变化；暂不能正式组卷">复核待完成</span>'
        : bm.ok === true ? '<span class="tag ok" title="盲解已通过">盲✓</span>'
        : (c.blindStatus === '未盲解' || c.blindStatus === '待双路')
          ? '<span class="tag warn" title="答案仍是初判，独立双路复核通过后才能正式组卷">初判待复核</span>'
          : '<span class="tag bad" title="盲解未过：组卷会被工具拦">盲✗</span>') +
      (c.errorCount > 1 ? '<span class="tag bad num" title="重做再错次数">错×' + c.errorCount + '</span>' : '') +
      '<button class="btn xs ghost star-toggle' + (star ? ' on' : '') + '" data-star="' + U.esc(V.starKey(x)) + '" aria-pressed="' + star + '" aria-label="' + U.esc(starLabel(x, star)) + '" title="' + (star ? '取消重点' : '标为重点') + '">' + (star ? '★' : '☆') + '</button>' +
      '<button class="btn xs ghost" data-print="' + U.esc(x.key) + '" title="打印版预览（这题印出来什么样）" aria-label="预览 ' + U.esc(c.id) + ' 的打印版">🖨</button>' +
      '<button class="btn xs' + (inBasket ? ' ok' : '') + '" data-basket="1" data-key="' + U.esc(x.key) + '" aria-pressed="' + inBasket + '" title="' + (inBasket ? '移出试卷' : '选好后到已选题预览、打印') + '">' + (inBasket ? '✓ 已选入' : '＋ 选入试卷') + '</button>' +
      '</div>';
  }

  /* ---------- 详情抽屉 ---------- */
  function openCard(x) {
    if (!x) return;
    const c = x.card;
    const related = M.relatedPractice(x).slice(0, 5);
    const pendingRel = M.pendingOpen().filter(p => p.cardId === c.id && p.student === x.kid);
    const figKey = x.kid + '|' + c.id, fig = (M.state.figState || {})[figKey], blindFresh = (M.state.blindFresh || {})[figKey];
    const owner = S.drawer({
      title: c.id + ' · ' + (c.type || '题目'),
      chips: '<span class="' + layerCls(c) + '">' + U.esc(layerText(c)) + '</span>' +
        '<span class="tag sj" style="background:' + U.sjColor(x.subject) + '">' + U.esc(x.kid + '·' + x.subject) + '</span>',
      body:
        '<div class="sect"><h4>题干（印刷版）</h4>' +
        /* F-27/F-57/F-58：题干唯一实现（净化 + 相对图解析到卡片目录 + fig 兜底） */
        '<div class="stembox">' + (M.stemHtmlSafe(c) || U.esc(c.question)) + '</div>' +
        (c.stem ? '<div class="row" style="margin-top:10px"><img class="thumb thumb-lg" src="' + U.esc(H.asset(c.stem)) + '" data-open="' + U.esc(c.stem) + '" title="点开大图" style="cursor:zoom-in"><span class="small muted">裁净题干图（可点开）</span></div>' : '') +
        '</div>' +
        '<div class="sect"><h4>答案与当时错答</h4>' +
        '<div class="ans"><b>正确：</b>' + U.esc(c.answer || '—') + '</div>' +
        /* 逐空行（唯一实现 M.slotAnswerLine）：题干有 N 个空时，光一条 answer 文字看不出每空填什么
           —— 2026-11-08 用户报障「题干给了 3 个空，答案只给出一个」指的就是这里。 */
        M.slotAnswerLine(c) +
        '<div class="wrong-ans"><b>孩子错答：</b>' + U.esc(c.studentAnswer || '—') + '</div>' +
        '<div class="cause-box"><span class="' + layerCls(c) + '">' + U.esc(layerText(c)) + '</span> ' +
        (c.causeConfirmed === false ? '<span class="tag warn">⚠ 待孩子口述确认</span>' : '<span class="tag ok">错因已确认</span>') +
        '<div style="margin-top:6px">' + U.esc(c.causeDesc || '（未写错因说明）') + '</div></div></div>' +
        '<div class="sect"><h4>属性</h4><dl class="kv">' +
        kv('来源', U.esc(c.source || '') + '（' + U.esc(c.sourceDate || '') + '）') +
        kv('知识点', (c.kpoints || []).map(k => '<span class="tag gray">' + U.esc(k) + '</span>').join(' ') || '—') +
        kv('难度', U.esc(c.difficulty || '—')) +
        kv('错误次数', c.errorCount || 1) +
        kv('状态', U.esc(c.status || '') + ' / ' + U.esc(c.reviewStatus || '')) +
        kv('复习', (c.reviewCount || 0) + ' 次 · 连对 ' + (c.passStreak || 0)) +
        /* ⚠ 2026-10-31（codex D01，已复现）：日期字段是**元数据回显**，不走题干净化器，
           只能靠 U.esc 转义。原实现这两个字段直接拼串 ⇒ 索引里一旦出现
           `<img src=x onerror=…>`（AI 写坏 / 手工编辑 / 外部导入），打开卡片详情就执行脚本。
           同一块里其它字段都过了 U.esc，只有这两处漏了 —— 这正是"逐个字段手写转义"的结构性风险；
           本文件的新增字段一律先 U.esc 再接字符串（判据见 tests\neg-meta-escape.cjs）。 */
        kv('下次建议', U.esc(c.nextDue || '—') + (c.lastReviewedAt ? '（上次 ' + U.esc(c.lastReviewedAt) + '）' : '')) +
        kv('盲解', U.esc(c.blindStatus || '未盲解') + (c.blindSolveAt ? '（' + U.esc(c.blindSolveAt) + '）' : '') + (blindFresh ? ' · 指纹' + U.esc(blindFresh) : '') +
          (reviewPending(c) ? '<div class="small muted">复核待完成：历史盲解状态不代表当前证据仍有效，严谨复核完成后才能正式组卷。</div>'
            : (c.blindStatus === '未盲解' || c.blindStatus === '待双路') ? '<div class="small muted">初判待复核：答案尚未完成独立双路复核，暂不能正式组卷。</div>' : '')) +
        kv('配图', fig ? U.esc(fig.state || '—') : '未登记') +
        '</dl></div>' +
        '<div class="sect"><h4>复习流水</h4>' +
        ((c.reviews || []).filter(r => r && typeof r === 'object').length ? '<div>' + c.reviews.filter(r => r && typeof r === 'object').slice().reverse().map(r =>
          '<div class="row" style="gap:8px;padding:5px 0;border-bottom:1px dashed var(--line)"><span class="num small muted">' + U.esc(r.date) + '</span>' +
          '<span class="tag ' + (r.result === '对' ? 'ok' : r.result === '半对' ? 'warn' : 'bad') + '">' + U.esc(r.result) + '</span>' +
          '<span class="small num">' + U.esc(r.paper || '') + '</span><span class="small muted">' + U.esc(r.note || '') + '</span></div>').join('') + '</div>'
          : '<div class="empty sm ready"><div class="e-ic">🔁</div><b>还没有复习记录</b>' +
          '<div class="e-sub">保存屏幕复习的判分，或先保存试卷再录入对错，才会出现复习记录。仅打印不会记账。</div>' +
          '<div class="e-act"><a class="btn sm" data-go="review">去做一场复习 →</a></div></div>') +
        '</div>' +
        (pendingRel.length ? '<div class="sect"><h4>关联待办（' + pendingRel.length + '）</h4>' + pendingRel.map(p =>
          '<div class="lrow" data-pend="' + U.esc(p.id) + '"><span class="tag gray">' + U.esc(p.id) + '</span><div class="lr-main"><div class="lr-t">' + U.esc(p.question.slice(0, 80)) + '</div><div class="lr-x">' + U.esc(p.kind + ' · 问' + p.askWho) + '</div></div><button class="btn xs">去办 »</button></div>').join('') + '</div>' : '') +
        '<div class="sect"><h4>原卷证据</h4>' +
        (c.img ? '<img class="thumb thumb-lg" src="' + U.esc(H.asset(c.img)) + '" data-open="' + U.esc(c.img) + '" style="cursor:zoom-in">' : '<span class="small muted">无原卷截图</span>') +
        '</div>',
      footer:
        (c.img || c.stem ? '<button class="btn sm" id="dvImg">🔍 大图看原卷</button>' : '') +
        '<button class="btn sm" id="dvPrint">🖨 打印版预览</button>' +
        (c.md ? '<button class="btn sm" id="dvMd">📄 错题记录.md</button>' : '') +
        (related.length ? '<button class="btn sm" id="dvRelated" title="同一学生、同一学科，仅从已核验的题库中选取，不改复习计划">同考点加练 ' + related.length + ' 题</button>' : '') +
        '<button class="btn sm' + (M.basketHas(x) ? ' ok' : '') + '" id="dvBasket" aria-pressed="' + M.basketHas(x) + '">🧾 ' + (M.basketHas(x) ? '移出试卷' : '选入试卷') + '</button>' +
        (M.canGroup(c) ? '<button class="btn sm primary" id="dvReview">🔁 单题复习</button>' : '<span class="small muted" style="margin-left:auto">' + U.esc(M.admitWhy(c) || '盲解未过') + '，组卷/复习会被工具拦</span>'),
      onMount: d => {
        const bP = d.querySelector('#dvPrint'); if (bP) bP.onclick = () => CTB.views.paper.singlePreview(x);
        const lbItem = (rel, title) => Object.assign({
          src: H.asset(rel), rel, title,
          chips: '<span class="tag warn">' + U.esc(c.id) + '</span><span class="' + layerCls(c) + '">' + U.esc(layerText(c)) + '</span>',
          q: c.question,
          detail: '正确答案：' + (c.answer || '—') + (M.slotAnswerLine(c) ? '　｜　逐空：' + M.slotAnswerText(c) : '') + '　｜　当时错答：' + (c.studentAnswer || '—') + '　｜　错因：' + (c.causeDesc || '—'),
          hint: '这是从原图（整页）上按题裁下的单题图（含孩子黑笔作答与红笔订正），仅用于核对，勿用于重做（泄答案防线）。看细节用这张，看这题在第几页/旁边是什么就按 P 切原图。',
        }, M.origOf(c));
        d.querySelectorAll('[data-open]').forEach(t => t.onclick = () => S.lightbox([lbItem(t.dataset.open, c.id + ' 原卷')]));
        const bImg = d.querySelector('#dvImg'); if (bImg) bImg.onclick = () => S.lightbox([lbItem(c.img || c.stem, c.id + ' 原卷大图')]);
        const bMd = d.querySelector('#dvMd'); if (bMd) bMd.onclick = () => showMd(c, owner);
        const bB = d.querySelector('#dvBasket'); if (bB) bB.onclick = () => { M.basketToggle(x); S.closeDrawer(); S.render(); };
        const bR = d.querySelector('#dvReview'); if (bR) bR.onclick = () => startReview([x]);
        const more = d.querySelector('#dvRelated');
        if (more) more.onclick = () => {
          const current = M.cardsOf().find(y => V.starKey(y) === V.starKey(x));
          if (!current) return S.toast('当前学生或题目已变更，请重新选择。', 'warn');
          startReview(M.relatedPractice(current).slice(0, 5), { quick: true });
        };
        d.querySelectorAll('[data-pend]').forEach(p => p.onclick = () => { S.closeDrawer(); S.route('pending', { anchor: 'pd-' + p.dataset.pend }); });
      },
    });
  }
  function kv(k, v) { return '<dt>' + k + '</dt><dd>' + v + '</dd>'; }
  function showMd(c, owner) {
    const request = ++mdRequest;
    H.readFile(M.relPathTmp(c.md)).then(r => {
      if (request !== mdRequest || !S.drawerIsCurrent(owner)) return;
      S.drawer({ title: c.id + ' · 错题记录', body: '<div class="mdv">' + CTB.md(r.text || '') + '</div>' });
    }).catch(e => { if (request === mdRequest && S.drawerIsCurrent(owner)) S.toast('读取失败：' + e.message, 'bad'); });
  }
  M.relPathTmp = rel => H.relPath(rel);   /* 与 host.relPath 同一实现，这里只是取用别名 */
})();
