/* 错题本 2.0 · 统计分析
 * 原则（调研 C·JLA 综述 + 厂商 A/B 双面）：只呈现「负荷与风险」，不预测分数；每张图挂一个下一步动作；
 * 不做同伴排名。长期掌握由正式复习推导；FSRS 仅呈现本机影子比较，不消费其结果安排复习。 */
(function () {
  const U = CTB.util, M = CTB.model, H = CTB.host, S = CTB.shell;
  const V = CTB.views.stats = {};

  V.shadowPanel = function (shadow) {
    if (!shadow) return '';
    const header = '<div class="card" style="margin-bottom:16px"><div class="card-h"><b>本机记忆模型比较</b><span class="hint">全库正式复习 · 仅供观察</span></div>';
    if (!shadow.ok) return header + '<p role="alert">' + U.esc(shadow.error || '影子评估不可用') + '</p><p class="small muted">旧结果未作为本次评估展示；正式复习排程保持原样。</p></div>';
    const summary = shadow.summary || {}, metrics = shadow.metrics || {};
    const metric = n => Number.isFinite(n) ? n.toFixed(4) : '—';
    return header + '<p class="small muted">' + U.esc(shadow.algorithmVersion) + ' · ' + U.esc(shadow.generatedOn) +
      ' · 独立样本 ' + U.esc(summary.evaluatedCount || 0) + '，同日重复排除 ' + U.esc(summary.sameDayExcludedCount || 0) +
      '。只比较索引中仍保留的历史；突击不进入正式评估。</p>' +
      '<table style="width:100%"><thead><tr><th>模型</th><th>概率均方误差</th><th>对数损失</th></tr></thead><tbody>' +
      [['FSRS 默认参数', metrics.fsrs], ['此前独立日期通过率（平滑）', metrics.priorLaplacePassRate]].map(([name, row]) =>
        '<tr><td>' + name + '</td><td class="num">' + metric(row && row.brier) + '</td><td class="num">' + metric(row && row.logLoss) + '</td></tr>').join('') +
      '</tbody></table><p class="small muted">两项误差越低越好，无独立样本显示「—」。半对按费力通过处理；比较基线不是正式阶梯排程的概率。样本量小且复习同批相关，本表不证明学习收益，不改变建议复习日或掌握判定。</p></div>';
  };

  V.sub = () => '范围：' + M.student() + ' · 全库 ' + M.cards.length + ' 题';

  /* ★ 2026-11-13（批次 4 / 家长只读报告）：把统计页的核心三块做成**一张可打印的单页**。
     依据（审计建议）：家长只读报告导出（单文件 HTML/PDF，含**薄弱点 / 趋势 / 待复习清单**），
     并明确"**走导出文件、不上云**"——本仓的离线红线正好要求如此。
     实现路线是**复用既有通道**，不新增任何网络/落库动作：
       · 「🖨 打印家长报告」→ `S.printHtml`（系统打印对话框，可选「Microsoft Print to PDF」存单文件）；
       · 「📄 存为 PDF」→ `H.pdf`（**不依赖打印机**，直接落 `组卷\` 下的唯一文件名）。
     为什么写成**纯函数**：报告要能被测试直接断言（同 `V.printUnit` 的惯例）；
     而且它是**只读快照**——不写库、不改数据、不上传。
     `d` 的形状见 `V.render` 里组装的那一份（本函数只排版，不自己算数）。 */
  V.reportHtml = function (d) {
    const D = d || {};
    const pct = (n, total) => (total > 0 ? Math.round((n / total) * 100) : 0);
    const bar = (n, total, cls) => '<div class="rp-bar ' + (cls || '') + '"><i style="width:' + pct(n, total) + '%"></i></div>';
    const bars = (rows, total) => (rows || []).map(r =>
      '<div class="rp-row"><span class="rp-k">' + U.esc(r[0]) + '</span>' + bar(r[1], total) +
      '<span class="rp-n">' + r[1] + '</span></div>').join('');
    const maxV = Math.max(1, ...(D.vals || [1]));
    return '<div class="sheet rp">' +
      '<div class="rp-h"><h1>' + U.esc(D.student || '学生') + ' · 错题复习报告</h1>' +
      '<div class="rp-sub">' + U.esc(D.today || '') + '　｜　在册 ' + (D.total || 0) + ' 题' +
      (D.archived ? '（另有已归档 ' + D.archived + '）' : '') + '　｜　本报告为只读快照</div></div>' +

      '<h2>一、现在该做什么</h2>' +
      '<div class="rp-callout">' + (D.advice || '先把「到期」的题复习掉；错因分布见下。') + '</div>' +

      '<h2>二、薄弱点</h2>' +
      '<div class="rp-2col">' +
      '<div><b class="rp-cap">错因三层（K 知识 · L 逻辑 · S 习惯）</b>' +
      bars(D.layers || [], D.total) + '</div>' +
      '<div><b class="rp-cap">错因代码 Top ' + ((D.codes || []).length) + '</b>' +
      bars(D.codes || [], D.total) + '</div>' +
      '</div>' +
      '<b class="rp-cap">薄弱考点 Top ' + ((D.kp || []).length) + '（点题库"考点"可筛）</b>' +
      bars(D.kp || [], D.total) +

      '<h2>三、趋势（近 14 天入册）</h2>' +
      '<div class="rp-trend">' + (D.days || []).map((dd, i) =>
        '<div class="rp-col"><i style="height:' + Math.round(((D.vals || [])[i] || 0) / maxV * 100) + '%" title="' +
        (D.vals || [])[i] + ' 题"></i><span>' + U.esc(String(dd).slice(-2)) + '</span></div>').join('') + '</div>' +
      '<div class="rp-note">共 ' + (D.vals || []).reduce((a, b) => a + b, 0) + ' 题；柱子高低=当天新增错题数。</div>' +

      '<h2>四、待复习清单（逾期最久 ' + ((D.risk || []).length) + ' 题）</h2>' +
      ((D.risk || []).length
        ? '<table class="rp-tb"><tr><th>题号</th><th>题目</th><th>应复习日</th><th>逾期</th></tr>' +
          (D.risk || []).map(r => '<tr><td>' + U.esc(r.id) + '</td><td>' + U.esc(String(r.title || '').slice(0, 42)) +
            '</td><td>' + U.esc(r.due || '—') + '</td><td>' + (r.over || 0) + ' 天</td></tr>').join('') + '</table>'
        : '<div class="rp-note">暂无逾期题——判分入账后这里开始说话。</div>') +

      /* ★ 2026-12-09（W-2「本周与上周」）：报告此前是纯静态画像（薄弱点/趋势/清单），
         家长最想知道的"这周比上周进步没有"完全没有。取数在 V.render 里算好（本函数只排版，
         这是本文件既有约定 —— 见文件头注释与 reportHtml 的"纯函数"说明）。 */
      '<h2>五、本周与上周</h2>' +
      '<div class="rp-callout">' + U.esc((D.week && D.week.text) || '这两周都没有判分记录——判一次分，这里就会出现对比。') + '</div>' +

      '<div class="rp-foot">口径：错因编码含义以错题卡 `causeDesc` 为准；本报告由拾光小册在**本机**生成，' +
      '不含任何联网动作，可自行打印或存档。</div>' +
      '</div>';
  };

  V.render = function (el) {
    const cards = M.cardsOf().map(x => ({ ...x, c: x.card }));
    const inBook = cards.filter(x => M.dueInfo(x.c).code !== 'arch');

    /* 错因三层（F-15：LAYER 取值保护——非 K/L/S 的 causeLayer 不再让整页抛 TypeError）
       层归属走 M.causeLayerOf 唯一实现：causeCode 首字母优先（历史数据把「概念」「K1」
       写进 causeLayer 时仍能归到 K/L/S），编码不合法且层非法的计数到 badLayer 并可见。 */
    const layerCnt = { K: 0, L: 0, S: 0 };
    const codeCnt = {};
    let badLayer = 0;
    const layerOf = c => M.causeLayerOf(c);
    for (const x of inBook) {
      const lv = layerOf(x.c);
      if (lv) layerCnt[lv]++; else if (x.c.causeCode || x.c.causeLayer) badLayer++;
      const ck = M.causeKey(x.c); if (ck) codeCnt[ck] = (codeCnt[ck] || 0) + 1;
    }
    const layerItems = Object.entries(layerCnt).map(([k, v]) => ({ name: k + ' ' + M.LAYER[k].name, value: v, color: M.LAYER[k].color }));

    /* 学科 × 层 矩阵 */
    const subjects = [...new Set(inBook.map(x => x.subject))];
    const mat = { K: [], L: [], S: [] };
    for (const sj of subjects) for (const k of ['K', 'L', 'S']) mat[k].push(inBook.filter(x => x.subject === sj && layerOf(x.c) === k).length);

    /* 难度 */
    const diffCnt = M.DIFFS.map(d => inBook.filter(x => x.c.difficulty === d).length);

    /* 入册趋势（近 14 天） */
    const days = []; const vals = [];
    for (let i = 13; i >= 0; i--) { const d = U.addDays(U.today(), -i); days.push(U.fmtMd(d)); vals.push(inBook.filter(x => x.c.sourceDate === d).length); }

    /* 知识点弱项榜（minN=2）：实测 147 个知识点标签里 **82 个是单例（55.8%）**，
       单例标签是噪音（只出现一次＝构不成"弱项"）；minN≥2 后 65 个覆盖 82.6%。
       ⚠ 2026-10-11：此前传 1（单例也上榜，弱项榜被一次性标签灌满）。 */
    const kp = M.kpointRank(inBook.map(x => ({ card: x.c })), 2).slice(0, 12);

    /* 复习/风险 */
    let due = 0, overdue = 0, toReview = 0, mastered = 0, withNextDue = 0;
    const riskList = [];
    for (const x of inBook) {
      const d = M.dueInfo(x.c);
      if (x.c.nextDue) withNextDue++;
      if (d.code === 'due') { due++; if (d.overdue > 0) { overdue++; riskList.push({ x, dd: d }); } }
      if (x.c.reviewStatus === '复习中·待批改') toReview++;
      if (M.mastered(x.c)) mastered++;
    }
    /* ★ 2026-12-01（口径统一）：本页的「到期」是**账面到期**（建议日已到，含已掌握与待批改），
       与首页/复习流的「到期待复习」（到期且现在就能练）**不是同一个数**。
       修前三个界面各报各的（86 / 34 / 20），用户无法互相印证 ⇒ 现在：
         · 本页仍报账面到期（它要覆盖"所有该还账的题"，含暂时练不了的）；
         · 但**必须说清**账面到期里有多少现在练不了，并给出与复习流一致的"可练到期"数。
       `M.dueBuckets` 是唯一口径真源（AGENTS.md 红线 8：一份事实只住一个家）。 */
    const dueB = M.dueBuckets(cards);
    const eligible = M.reviewPool(cards).cards;
    const recentCount = M.recentMisses(eligible).length;
    const today = U.today(), counts = Array(7).fill(0);
    for (const x of eligible) {
      const delta = U.diffDays(today, x.card.nextDue || '');
      if (delta >= 1 && delta <= 7) counts[delta - 1]++;
    }
    const upcoming = counts.reduce((a, b) => a + b, 0);
    const nextWeek = '<div class="card" id="stNextWeek" style="margin-bottom:16px">' +
      '<div class="card-h"><b>未来 7 天 · 复习预告</b><span class="hint">按现有建议日，共 ' + upcoming + ' 题</span></div>' +
      '<div class="row" style="flex-wrap:wrap">' + counts.map((n, i) => '<div style="flex:1;min-width:4em"><span class="small muted">' +
        (i ? U.fmtMd(U.addDays(today, i + 1)) : '明天') + '</span><div class="num"><b>' + n + '</b> 题</div>' +
        '<div class="pbar"><i style="background:var(--brand);width:' + Math.round(n * 100 / Math.max(1, ...counts)) + '%"></i></div></div>').join('') + '</div>' +
      '<div class="row" style="margin-top:12px"><span class="small muted">仅计可练题，不含今天和逾期题。判分后会变化。</span>' +
      '<span class="tb-sp"></span>' + (recentCount ? '<button class="btn sm" id="stRecent">加练近 7 天错题 · ' + recentCount + ' 题</button>' : '') + '</div></div>';
    riskList.sort((a, b) => b.dd.overdue - a.dd.overdue);
    /* ⚠ 2026-10-11：到期环在 due=0 时一律显示 **0%**，会被读成"都掌握了"，
       而真实原因往往是"从未产生过到期日"（本库实测：201 张在册题 nextDue 全为空）。
       三态分开口径：due>0 → 到期 N；due=0 且全库无 nextDue → 未产生到期日；due=0 且有 nextDue → 已按时清空。 */
    const dueTri = !withNextDue ? 'none' : (due > 0 ? 'due' : 'clear');
    const dueRing = dueTri === 'none'
      ? { pct: 0, color: 'var(--text3)', sub: '到期 —（本范围 ' + inBook.length + ' 题都没有 nextDue：从未排过期，不是「都复习完了」）' }
      : { pct: U.pct(due, inBook.length), color: 'var(--bad)',
          sub: '到期 ' + due + '（逾期 ' + overdue + '）' +
            (dueB.duePractice !== due ? '；其中现在就能练 ' + dueB.duePractice : '') +
            (dueB.dueMastered ? '、已掌握待清 ' + dueB.dueMastered : '') +
            (dueB.duePending ? '、等批改 ' + dueB.duePending : '') +
            (dueB.dueBlocked ? '、暂不可练 ' + dueB.dueBlocked : '') };

    /* 双孩子对比（仅「全部」范围） */
    const cmp = M.isAll() ? M.students().map(k => {
      const cs = inBook.filter(x => x.kid === k);
      const mm = cs.filter(x => M.mastered(x.c)).length;
      return { k, n: cs.length, m: mm, p: U.pct(mm, cs.length) };
    }) : [];

    el.innerHTML =
      /* ★ 2026-11-13（批次 4 / 家长只读报告）：导出入口放在最上面 —— 它是这个页面的"出口动作"，
         而不是又一个统计卡（家长要的是"一份能带走/能打印的东西"）。
         ⚠ 「存为 PDF」需要桌面壳（`H.pdf`）；真浏览器下点了会明确提示，不静默。 */
      '<div class="row" style="margin-bottom:12px;gap:8px;align-items:center">' +
      '<button class="btn sm" id="stPrint" title="把薄弱点/趋势/待复习清单排成一张单页，送系统打印对话框（可选「Microsoft Print to PDF」存单文件）">🖨 打印家长报告</button>' +
      '<button class="btn sm" id="stPdf" title="不依赖打印机：直接生成单文件 PDF 落到 组卷\\ 下">📄 存为 PDF</button>' +
      '<span class="small muted">报告记录当前情况，不含答案，不会修改题库。</span>' +
      '</div>' +
      nextWeek +
      V.shadowPanel(M.state && M.state.fsrsShadow) +
      '<div class="grid g3" style="margin-bottom:16px">' +
      '<div class="card"><div class="card-h"><b>错因分布</b><span class="hint">知识 / 逻辑 / 习惯</span></div>' +
      '<div class="row" style="gap:18px;align-items:center">' + CTB.chart.donut(layerItems, { center: '题', size: 130, label: '错因分布', emptyText: '暂无错因层记录' }) +
      '<div class="legend" style="flex-direction:column;align-items:flex-start">' + layerItems.map(i => '<span><i style="background:' + i.color + '"></i>' + i.name + ' · ' + i.value + '（' + U.pct(i.value, inBook.length) + '%）</span>').join('') + '</div></div>' +
      '<div class="small muted" style="margin-top:10px">读法：K 高→先补概念再刷题；S 高→审题/检查习惯专项；L 高→说理与分类讨论训练。<b>下一步：</b><a data-go="bank">按层筛题去组卷</a></div></div>' +

      '<div class="card"><div class="card-h"><b>学科 × 错因层</b><span class="hint">看哪科的哪一层在漏</span></div>' +
      CTB.chart.bars(subjects, [
        { name: 'K', values: mat.K, color: 'var(--k)' }, { name: 'L', values: mat.L, color: 'var(--l)' }, { name: 'S', values: mat.S, color: 'var(--s)' }], { height: 130, emptyText: '暂无错因层记录' }) +
      '<div class="legend" style="margin-top:6px"><span><i style="background:var(--k)"></i>K</span><span><i style="background:var(--l)"></i>L</span><span><i style="background:var(--s)"></i>S</span></div></div>' +

      '<div class="card"><div class="card-h"><b>难度构成</b></div>' +
      CTB.chart.donut([{ name: '易', value: diffCnt[0], color: 'var(--d-easy)' }, { name: '中', value: diffCnt[1], color: 'var(--d-mid)' }, { name: '难', value: diffCnt[2], color: 'var(--d-hard)' }], { center: '题', size: 130, label: '难度分布', emptyText: '暂无难度记录' }) +
      '<div class="small muted" style="margin-top:8px">难>20% 时建议组卷压到 中易:难 = 6:3:1（先保正确率再上强度）。</div></div>' +

      '</div><div class="grid g-21" style="margin-bottom:16px">' +

      '<div class="card"><div class="card-h"><b>入册趋势（近 14 天）</b><span class="hint">每天新增错题数=作业批改节奏</span></div>' +
      CTB.chart.line(days, [{ name: '新增', values: vals, color: 'var(--brand)' }], { height: 130 }) + '</div>' +

      '<div class="card"><div class="card-h"><b>薄弱知识点' + (kp.length ? ' Top' + kp.length : '') + '</b><span class="hint">按题目数排序 · 点知识点查看相关题</span></div>' +
      (kp.length ? kp.map(([name, value]) =>
        /* 2026-11-09 考点联动：原先 hbars 只能看不能点；改同构 .kbar 按钮（样式类复用，button 默认样式就地复位），
           点击带 kp 跳题库（镜像下方 data-code 的跳转模式）⇒ 统计页的"薄弱"直接变成下一步动作。 */
        '<button class="kbar" data-kp="' + U.esc(name) + '" title="去题库按考点「' + U.esc(name) + '」筛题"' +
        ' style="cursor:pointer;width:100%;background:none;border:none;text-align:left;padding:3px 0;font:inherit">' +
        '<span class="kn" title="' + U.esc(name) + '">' + U.esc(name) + '</span>' +
        '<div class="pbar"><i style="width:' + (value / kp[0][1] * 100) + '%;background:var(--brand)"></i></div>' +
        '<span class="kv2">' + value + '</span></button>').join('')
      : '<div class="empty sm ready"><div class="e-ic">🏷️</div><b>还没有出现 ≥2 次的考点</b>' +
        '<div class="e-sub">同一知识点至少出现在两道题中才列入。题目尚未标注知识点时，这里也会留空。</div>' +
        '<div class="e-act"><a class="btn sm" data-go="bank">去题库浏览 →</a></div></div>') + '</div></div>' +

      '<div class="grid g-12">' +
      '<div class="card"><div class="card-h"><b>复习进度环</b></div>' +
      '<div class="row" style="gap:22px;justify-content:center;padding:8px 0">' +
      '<div style="text-align:center">' + CTB.chart.ring(U.pct(mastered, inBook.length), { size: 110, color: 'var(--ok)', label: '掌握率' }) + '<div class="small muted">掌握率 ' + mastered + '/' + inBook.length + '</div></div>' +
      '<div style="text-align:center">' + CTB.chart.ring(U.pct(toReview || 0, inBook.length), { size: 110, color: 'var(--warn)', label: '待批改占比' }) + '<div class="small muted">待批改 ' + toReview + '</div></div>' +
      '<div style="text-align:center">' + CTB.chart.ring(dueRing.pct, { size: 110, color: dueRing.color, label: '到期占比' }) + '<div class="small muted">' + dueRing.sub + '</div></div>' +
      '</div>' +
      (riskList.length ? '<div class="small" style="margin-top:10px"><b>逾期最久 Top' + Math.min(6, riskList.length) + '：</b>' +
        riskList.slice(0, 6).map(r => '<a class="tag bad" style="margin:2px" data-risk="' + U.esc(r.x.kid + '|' + r.x.c.id) + '" title="进入到期复习流（按逾期天数倒序；此标签展示卡号与逾期天数，不是精确跳转）">' + U.esc(r.x.c.id) + ' · ' + r.dd.overdue + '天</a>').join('') + '</div>' :
        '<div class="small muted" style="margin-top:10px">暂无逾期题——判分入账后这里开始说话。</div>') + '</div>' +

      '<div class="stack">' +
      (cmp.length ? '<div class="card"><div class="card-h"><b>两孩子对照</b><span class="hint">只做事实对比，不排名</span></div>' +
        cmp.map(c => '<div class="kbar"><span class="kn">' + U.esc(c.k) + '（' + c.n + ' 题）</span><div class="pbar"><i style="width:' + U.clamp(c.p, 2, 100) + '%;background:var(--brand)"></i></div><span class="kv2">' + c.m + ' 掌握</span></div>').join('') + '</div>' : '') +
      '<div class="card"><div class="card-h"><b>错因代码分布</b><span class="hint">数字=题数 · 点开按码筛题</span></div>' +
      '<div class="row">' + Object.entries(codeCnt).sort((a, b) => b[1] - a[1]).map(([code, n]) =>
        '<button class="chip" data-code="' + U.esc(code) + '"><span style="color:' + (M.LAYER[code[0]] ? M.LAYER[code[0]].color : 'var(--text3)') + '">●</span>' + U.esc(code) + '<b>×' + n + '</b></button>').join('') + '</div>' +
      '<div class="small muted" style="margin-top:8px">口径：层名（K/L/S）来自方案 c1；具体码含义以错题卡 causeDesc 为准，本界面不自造定义。</div></div>' +
      '<div class="card"><div class="card-h"><b>数据质量面板</b><span class="hint">门禁同源</span></div>' +
      '<div class="row" style="gap:16px">' +
      qc('待口述错因', M.cardsOf().filter(x => x.card.causeConfirmed === false).length, '问孩子后卡上打 ✓') +
      qc('盲解未过/存疑', M.cardsOf().filter(x => M.blindCls(x.card).ok !== true).length, '未过不进组卷池') +
      (badLayer ? qc('错因编码无法归层', badLayer, '按 causeCode 首字母修正后可归入 K/L/S') : '') +
      qc('未办结待办', M.pendingOpen().length, '工作台分区办结') +
      '</div></div>' +
      '</div></div>';

    const recent = U.$id('stRecent');
    if (recent) recent.onclick = () => S.route('review', { queue: 'recent', subject: '全部' });
    el.querySelectorAll('[data-code]').forEach(b => b.onclick = () => S.route('bank', { code: b.dataset.code }));
    el.querySelectorAll('[data-kp]').forEach(b => b.onclick = () => S.route('bank', { kp: b.dataset.kp }));
    el.querySelectorAll('[data-risk]').forEach(a => a.onclick = () => S.route('review', { queue: 'due' }));

    /* ★ 2026-11-13（批次 4 / 家长只读报告）：组装报告数据（**只喂已算好的数**，报告函数只排版）。 */
    /* ★ 2026-12-09（W-2）：家长报告的**周对比**数据。
       外部依据：RemNote 官方帮助中心「Preparing for an Exam」的 Exam Progress 提示框
       （给出完成百分比 / 已完成练习次数 / 总卡数），说明"进度对比"是这类产品的标配一维；
       本仓此前只有静态画像，缺"这周比上周怎么样"。
       口径（写清，免得后人算反）：`U.diffDays(r.date, U.today())` = 这条记录是**几天前**；
         本周 = 0..6 天前，上周 = 7..13 天前。
         正确率分子只数 `result === '对'`（半对不算通过，与 reviewPool/dueInfo 同口径）。
       ⚠ 零记录 / 上周为空时必须给"暂无"，**不许出现 0% 或 Infinity%** ——
         本文件上方 dueTri 那段注释记过这个教训：0% 会被家长读成"都掌握了"。 */
    const week = (function () {
      const today = U.today();
      const bucket = (fromAgo, toAgo) => {
        let n = 0, ok = 0;
        for (const x of cards) for (const r of (x.c.reviews || [])) {
          if (!r || typeof r !== 'object' || !r.date) continue;      // 脏数据可能混入 null 元素
          const dd = U.diffDays(r.date, today);
          if (dd == null || dd < 0) continue;                        // 日期非法 / 未来日期都不计入
          if (dd >= toAgo && dd < fromAgo) { n++; if (r.result === '对') ok++; }
        }
        return { n: n, ok: ok, rate: n ? Math.round(ok / n * 100) : null };
      };
      const cur = bucket(7, 0), prev = bucket(14, 7);
      const rateTxt = x => (x.rate == null ? '—' : x.rate + '%');
      let text;
      if (!cur.n && !prev.n) {
        text = '这两周都没有判分记录——判一次分，这里就会出现对比。';
      } else if (!prev.n) {
        text = '本周判分 ' + cur.n + ' 次（对 ' + cur.ok + ' 次，' + rateTxt(cur) + '）；上周无判分记录，暂无对比。';
      } else {
        const dn = cur.n - prev.n;
        const dr = (cur.rate == null || prev.rate == null) ? null : cur.rate - prev.rate;
        text = '本周判分 ' + cur.n + ' 次（对 ' + cur.ok + ' 次，' + rateTxt(cur) + '）；上周 ' + prev.n + ' 次（' + rateTxt(prev) + '）。' +
          '练习量 ' + (dn === 0 ? '与上周持平' : (dn > 0 ? '比上周多 ' + dn + ' 次' : '比上周少 ' + (-dn) + ' 次')) +
          (dr == null ? '' : (dr === 0 ? '，正确率持平' : (dr > 0 ? '，正确率高 ' + dr + ' 个百分点' : '，正确率低 ' + (-dr) + ' 个百分点'))) + '。';
      }
      return { cur: cur, prev: prev, text: text };
    })();
    const reportData = {
      student: M.student(), today: U.today(),
      total: inBook.length,
      archived: cards.length - inBook.length,
      week: week,
      layers: layerItems.map(i => [i.name, i.value]),
      codes: Object.entries(codeCnt).sort((a, b) => b[1] - a[1]).slice(0, 8),
      kp: (kp || []).slice(0, 8).map(k => [String(k.name || k.kp || k[0] || ''), Number(k.n || k.count || k[1] || 0)]),
      days: days, vals: vals,
      risk: (riskList || []).slice(0, 8).map(r => ({
        id: r.x.c.id, title: r.x.c.question || r.x.c.title || '',
        due: r.x.c.nextDue || '', over: r.dd.overdue,
      })),
      /* 一句"现在该做什么"：取三层里最高的那层给动作（与页面上那句"读法"同口径） */
      advice: (function () {
        const top = layerItems.slice().sort((a, b) => b.value - a.value)[0];
        if (!inBook.length) return '库里还没有题——先录几道错题，报告才有话可说。';
        if (!top || !top.value) return '错因还没记全：判分时顺手记一句"错在哪一步"，这份报告会立刻有指向。';
        const T = top.name[0];
        return '当前最漏的是 <b>' + U.esc(top.name) + '</b>（' + top.value + ' 题）——' +
          (T === 'K' ? '先补概念再刷题：把这一层的题连成一组讲一遍，再进复习。'
            : T === 'L' ? '做说理与分类讨论专项：要求每题写清依据与"为什么没有其它情况"。'
              : '做审题与检查习惯专项：圈关键词、写完回读一遍、单位与符号单独查。');
      })(),
    };
    const stPrint = U.$id('stPrint');
    if (stPrint) stPrint.onclick = () => S.printHtml(V.reportHtml(reportData),
      '已送入打印视图：家长报告（可在打印对话框里选「Microsoft Print to PDF」存成单文件）');
    const stPdf = U.$id('stPdf');
    if (stPdf) stPdf.onclick = async () => {
      if (H.mode !== 'shell' || typeof H.pdf !== 'function') { S.toast('存 PDF 需要桌面壳（真浏览器里请用「🖨 打印家长报告」）', 'warn'); return; }
      const old = stPdf.textContent;
      stPdf.disabled = true; stPdf.textContent = '📄 生成中…';
      try {
        /* 复用卷面那条**唯一注入出口**的纪律：先注入，再让宿主转 PDF。
           文件名带 HHmm（2026-10-11 的教训：固定文件名 + 文件正被 PDF 程序打开 ⇒ 必然失败且报错无线索）。 */
        U.$id('printArea').innerHTML = V.reportHtml(reportData);
        const hm = (function () { const dd = new Date(); return String(dd.getHours()).padStart(2, '0') + String(dd.getMinutes()).padStart(2, '0'); })();
        const name = '组卷\\' + U.today() + '-' + (M.student() || '学生') + '-家长报告-' + hm + '.pdf';
        /* 2026-11-21（页数编号）：报告标题透传壳侧打印页眉（页脚页码由引擎逐页计） */
        const r = await H.pdf(name, (M.student() || '学生') + '·家长报告 ' + U.today());
        if (!r || r.ok === false) throw new Error((r && r.error) || '壳返回失败');
        S.toast('已生成 ' + name + '（' + Math.round((r.bytes || 0) / 1024) + ' KB）', 'ok', 10000);
      } catch (e) {
        S.toast('没能生成 PDF（' + ((e && e.message) || e) + '）——请改用「🖨 打印家长报告」', 'warn', 12000);
      } finally { stPdf.disabled = false; stPdf.textContent = old; }
    };
  };
  function qc(label, n, hint) {
    return '<div style="min-width:150px"><b class="num" style="font-size:24px;color:' + (n ? 'var(--warn)' : 'var(--ok)') + '">' + n + '</b><div class="small">' + label + '<div class="muted" style="font-size:11px">' + hint + '</div></div></div>';
  }
})();
