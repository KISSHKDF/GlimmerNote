/* 错题本 2.0 · 基础工具（全局命名空间 CTB） */
window.CTB = window.CTB || {};
(function () {
  const U = CTB.util = {};

  /* ---- HTML 转义（所有动态文本必须过 esc，防注入错文里出现的 < & 等） ---- */
  U.esc = s => (s == null ? '' : String(s))
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  /* ---- DOM：轻量创建（字符串模板路线为主，这里只兜复杂交互节点） ---- */
  U.h = function (tag, attrs, inner) {
    const el = document.createElement(tag);
    if (attrs) for (const k in attrs) {
      if (k === 'class') el.className = attrs[k];
      else if (k.startsWith('on') && typeof attrs[k] === 'function') el.addEventListener(k.slice(2), attrs[k]);
      else if (k === 'html') el.innerHTML = attrs[k];
      else if (k === 'text') el.textContent = attrs[k];
      else if (attrs[k] != null) el.setAttribute(k, attrs[k]);
    }
    if (inner != null) el.innerHTML = inner;
    return el;
  };
  U.$ = sel => document.querySelector(sel);
  U.$id = id => document.getElementById(id);

  /* 工具失败输出摘要（唯一实现）：保留首个错误判词行，并从**完整原文**捞回本次涉及的卡号。
     工具的门禁输出常把题号放在第二行（如防重复拦截）；只截首行或尾 400 字会让
     paper/review 的「确认后重试」拿不到 ids。knownIds 是本轮操作涉及的卡号，避免把
     批次号等字母数字串误当题号。 */
  U.toolErrSummary = function (raw, knownIds) {
    const s = String(raw == null ? '' : raw);
    const lines = s.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const key = lines.find(l => /^(Error:|TypeError:|SyntaxError:|RangeError:|ReferenceError:|✖)/.test(l));
    let msg = key ? key.slice(0, 300) : s.slice(-400);
    const ids = [...new Set(s.match(/\b[MPLCEY]\d{4,}\b/g) || [])].filter(id => !knownIds || knownIds.has(id));
    if (ids.length && !ids.every(id => msg.includes(id))) msg += '（涉及题号：' + ids.join('、') + '）';
    return msg;
  };

  /* ---- 路径（**唯一实现**）：索引里的 img/stem/md/origPage/evidence 是百分号编码形态，
     host.relPath 与 model 侧算「卡片目录」都走这里；禁止各写一份（此前 host.relPath 与
     bank.js 的 relPathTmp 已经是一份实现的两个门面，不要再长出第三份）。 ---- */
  U.decPath = function (rel) {
    if (rel == null || rel === '') return '';
    try { return decodeURIComponent(String(rel).replace(/^\.?\//, '')); } catch (e) { return String(rel); }
  };

  /* ---- 日期 ---- */
  U.dstr = d => { d = d instanceof Date ? d : new Date(d); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  U.today = () => U.dstr(new Date());
  U.addDays = (ds, n) => { const x = new Date(ds + 'T00:00:00'); x.setDate(x.getDate() + n); return U.dstr(x); };
  /* ⚠ 2026-10-11（F-11）：此前 `new Date(a + 'T00:00:00')` 对非法值产 NaN——
     `'2026/10/11'`/`'2026-13-45'` → NaN（首页显示「最长逾期 NaN 天」、待办显示「挂起 NaN 天」），
     `20261011`/`{}` → `String(123)` 后拼串 → 更会直接抛 TypeError 把整个视图打成「渲染出错」。
     现在：只认 YYYY-MM-DD（工具侧 nextDue/raisedAt 的唯一形态），其它一律返回 **null**（不是 NaN、不抛）。 */
  U.parseDay = function (ds) {
    if (typeof ds !== 'string') return null;
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(ds.trim());
    if (!m) return null;
    const y = +m[1], mo = +m[2], d = +m[3];
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    const t = Date.UTC(y, mo - 1, d), back = new Date(t);
    if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
    return t;
  };
  U.diffDays = function (a, b) {
    const da = U.parseDay(a), db = U.parseDay(b == null ? U.today() : b);
    if (da == null || db == null) return null;
    return Math.round((db - da) / 864e5);
  };
  U.fmtMd = ds => (typeof ds === 'string' && ds) ? ds.slice(5).replace('-', '/') : '—';
  /* 天数的人话（null=日期非法，不写成 NaN 也不写成 0） */
  U.daysText = n => (n == null ? '日期非法' : n + ' 天');

  /* ---- 存储（localStorage 只做「未同步的临时台账」，磁盘真源在工具侧） ---- */
  U.lsGet = (k, dft) => { try { const v = localStorage.getItem(k); return v == null ? dft : JSON.parse(v); } catch (e) { return dft; } };
  U.lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } };
  U.lsDel = k => { try { localStorage.removeItem(k); } catch (e) { } };

  /* ---- misc ---- */
  U.clamp = (n, a, b) => Math.max(a, Math.min(b, n));
  U.pct = (a, b) => b ? Math.round(a / b * 100) : 0;
  U.debounce = (fn, ms) => { let t; return function () { clearTimeout(t); const a = arguments, s = this; t = setTimeout(() => fn.apply(s, a), ms); }; };
  /* ⚠ 2026-12-01（C3-4 清理）：`U.uid` 与 `U.count` 已删除。
     依据（全仓含 tests/ 逐符号统计，定义即唯一引用）：
       · `U.uid`  —— 只有本行定义，全仓 0 调用点；
       · `U.count` —— 唯一调用点是 `M.distBy`（model.js），而 `M.distBy` 本轮也已删（同样 0 调用点）
         ⇒ 两个一起删，不留"孤儿工具函数"。
     ⚠ 真在用的同类：需要临时 id 的地方（如 `M.sessionDrop` 用的 `kid|id` 键）都是**现算**的，
       没有第二个"生成 id"的实现需要保留。 */
  U.sortEntries = (m, dir) => Object.entries(m).sort((a, b) => dir === 'asc' ? a[1] - b[1] : b[1] - a[1]);
  /* 简易模糊匹配（命令面板/搜索）：子序列 + 前缀加权 */
  U.fuzzy = function (q, text) {
    q = q.toLowerCase(); text = (text || '').toLowerCase();
    if (!q) return 0;
    const direct = text.indexOf(q);
    if (direct >= 0) return 1000 - direct;
    let qi = 0, score = 0, gap = 0;
    for (let ti = 0; ti < text.length && qi < q.length; ti++) {
      if (text[ti] === q[qi]) { score += 10 - Math.min(9, gap); qi++; gap = 0; } else if (qi > 0) gap++;
    }
    return qi === q.length ? score : -1;
  };
  /* 学科色：tokens 里预置，未预置学科按名称哈希派生 hue */
  U.sjColor = function (name) {
    const v = getComputedStyle(document.documentElement).getPropertyValue('--sj-' + name);
    if (v && v.trim()) return v.trim();
    let h = 0; for (const ch of name) h = (h * 31 + ch.codePointAt(0)) % 360;
    return 'hsl(' + h + ' 58% 46%)';
  };
})();
