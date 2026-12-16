// 拾光小册 · 实机验证：红字异议的**界面裁决入口**（2026-11-29）
//
// 目的：e2e-pending-conflict-ruling.mjs 在**真库**上跑，而真库当前 0 条未裁决红字异议
//   （2026-11-29 清理了 10 条假阳性）⇒ 它的 §1/§2 是 SKIP。
//   ⇒ 本脚本在**副本库**（makeTempLib，不碰真库）上造一条**真冲突**卡
//   （红字给出与采用答案不同的答案主张），让它被异议桥自动推进成派生待办，
//   再起一个带调试口的开发壳，**在真实界面上**断言裁决控件确实存在。
//
// ⚠ 全程只写副本库；真库只读。
// 用法：node tests\verify-pending-conflict-ruling-live.cjs
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');
const E = require('./_测试环境.cjs');

const REPO = E.REPO;
let pass = 0, fail = 0;
const A = (label, ok, detail) => {
  if (ok) { pass++; console.log('  [OK]   ' + label + (detail ? '  → ' + detail : '')); }
  else { fail++; console.log('  [FAIL] ' + label + (detail ? '  → ' + detail : '')); }
};

(async function main() {
  const shell = require('./_开发壳登记.cjs');
  if (!process.env.GN_DEV_RUN) {
    shell.beginDevRun(E.LIB);
    process.prependListener('exit', () => shell.claimExclusiveShell());
  }
  console.log('\n═══ §0 建副本库（不碰真库）═══');
  // 年级级和学科级索引都从统一发现入口取，目录名不能冒充student字段。
  const candidates = E.findIndexes().map(rel => ({ rel, doc: JSON.parse(fs.readFileSync(E.lib(rel), 'utf8')) }))
    .filter(x => x.doc.student && ((x.doc.items || []).length || Object.values(x.doc.subjects || {}).some(v => (v.items || []).length)));
  candidates.sort((a, b) => Number(b.doc.subject === '数学' || !!b.doc.subjects?.数学) - Number(a.doc.subject === '数学' || !!a.doc.subjects?.数学));
  A('合成库存在可构造冲突的真实索引', candidates.length > 0);
  if (!candidates.length) throw new Error('缺少合成样本索引');
  const selected = candidates[0], stuName = selected.doc.student;
  const lib = E.makeTempLib(null, { copyCardFiles: true, copyOrigPages: true, keep: true });
  console.log('  副本库：' + lib);

  /* ── 造一条**真冲突**卡：红字给出与采用答案不同的答案主张 ── */
  console.log('\n═══ §1 在副本库造一条真冲突卡 ═══');
  const idxPath = path.join(lib, selected.rel);
  const j = JSON.parse(fs.readFileSync(idxPath, 'utf8').replace(/^\uFEFF/, ''));
  const mathItems = (j.subjects && j.subjects['数学'] && j.subjects['数学'].items) || (j.items || []);
  const target = mathItems.find(x => x && x.id && x.dir);
  A('副本中存在非空的冲突卡对象', !!target);
  if (!target) throw new Error('缺少冲突卡对象');
  /* 这条回归关注裁决/状态，不应因为某个合成卡恰好没有旧证据图而失去
     派生条目。副本里补一张自有合成证据图，仍不触碰真库。 */
  const evidencePath = path.join(path.dirname(idxPath), j.subjects ? '数学' : '', String(target.dir), '原卷截图.jpg');
  if (!fs.existsSync(evidencePath)) {
    fs.mkdirSync(path.dirname(evidencePath), { recursive: true });
    fs.writeFileSync(evidencePath, require('../scripts/png-cjs.cjs').pngGray(120, 72, (x, y) => (x + y) % 200));
  }
  target.teacherAnswer = 'B';
  target.inkAttribution = '老师';
  target.teacherConflict = {
    teacher: 'B', adopted: target.answer || 'C', source: target.answerSource || '官方答案',
    note: '实机验证样本：红字给出与采用答案不同的答案主张', at: '2026-11-29',
  };
  fs.writeFileSync(idxPath, JSON.stringify(j, null, 1), 'utf8');
  A('已在副本库给 ' + target.id + ' 挂上真冲突', true, target.id);

  /* ── 把副本里的**待办台账清空** ──
     为什么要清：makeTempLib 会把真库的 `_待确认.json` 整份复制过来（里面是**真库全部学生**的
     224 条历史待办，含别的学生）⇒ ① 界面默认显示第一个学生，可能不是我改的那个；
     ② 就算切对了学生，普通待办也会混在派生条目旁边，干扰"派生条目在场"这条断言。
     ⇒ 这里只清**副本**的台账（真源只读），让副本里只剩我造的那条派生待办。 */
  const ledgerPath = path.join(lib, '_待确认.json');
  if (fs.existsSync(ledgerPath)) {
    const led = JSON.parse(fs.readFileSync(ledgerPath, 'utf8').replace(/^\uFEFF/, ''));
    led.items = [];
    fs.writeFileSync(ledgerPath, JSON.stringify(led, null, 1), 'utf8');
    A('已清空副本库的待办台账（只留派生条目，避免干扰）', true, '');
  }

  /* ── 生成状态包（让派生待办进包）── */
  console.log('\n═══ §2 生成状态包（派生待办进包）═══');
  const env = Object.assign({}, process.env, { CTB_DATA: lib, CTB_TXN_DIR: path.join(lib, '_txn') });
  delete env.CTB_LOCK_TOKEN;
  /* ⚠ 顺序与**写盘**两件事都要对（2026-11-29 实测踩到）：
     ① **先清台账、再生成状态包**（反过来的话状态包里留着"清台账前"的普通待办）；
     ② 生成器要**写盘**（默认模式），**不能**用 `--out -`（那是输出到 stdout、**不写 _状态.json**）
        ⇒ 壳启动时读盘上那份**旧**状态包 ⇒ 界面上是旧待办、派生条目 0 条。 */
  const gen = spawnSync(process.execPath, [path.join(REPO, 'src', 'tools', '生成状态.mjs')],
    { encoding: 'utf8', maxBuffer: 128e6, env, cwd: REPO, windowsHide: true });
  A('真实生成器成功生成冲突状态', gen.status === 0, gen.status ? String(gen.stderr || '').slice(-200) : '');
  /* 再从盘上读回状态包来断言（**不用 --out - 的 stdout**，那是另一个进程里的快照） */
  let state = null;
  try { state = JSON.parse(fs.readFileSync(path.join(lib, '_状态.json'), 'utf8').replace(/^\uFEFF/, '')); } catch (e) { }
  const derived = ((state && state.pending && state.pending.items) || []).filter(x => x.derived);
  A('★ 真冲突卡被推进成派生待办（askWho=系统 / derived=true）', derived.length >= 1,
    derived.map(d => d.cardId + '/' + d.askWho).join(','));
  A('★ 盘上的状态包里派生条目在场（壳启动时读的就是它）', derived.length >= 1,
    'pending.open=' + ((state && state.pending && state.pending.open) || 0));
  if (derived.length) {
    A('★ 派生条目带证据图（灯箱/看图可用）', !!derived[0].evidence, derived[0].evidence);
  }

  /* ── 起一个带调试口的开发壳（用副本库当库根）── */
  console.log('\n═══ §3 起开发壳（带 9223 调试口，库根=副本库）═══');
  /* ⚠ 必须设 **CTB_TEST_LIB**（不是 CTB_DATA）：`launch-dev.cjs` 用 `E.LIB` 当壳的库根，
     而 E.LIB 读的是 **CTB_TEST_LIB**；只有当真库是"冻结区"时它才自建副本。
     ⇒ 设了 CTB_TEST_LIB=副本 ⇒ 壳与工具看**同一份**副本（否则壳看真库、工具看副本 ⇒ 页面与包对不上）。 */
  const launch = spawnSync(process.execPath, [path.join(REPO, 'tests', 'launch-dev.cjs')],
    {
      encoding: 'utf8', maxBuffer: 16e6,
      env: Object.assign({}, process.env, { CTB_TEST_LIB: lib, CTB_DATA: lib, CTB_TXN_DIR: path.join(lib, '_txn') }),
      cwd: REPO, windowsHide: true, timeout: 180000,
    });
  A('launch-dev 启动', launch.status === 0, 'exit=' + launch.status + ' ' + String(launch.stderr || '').slice(-200));
  if (launch.status !== 0) throw new Error('副本壳启动失败，已停止界面验证');
  shell.assertOwnedDevPort(lib);
  const launchOut = String(launch.stdout || '');
  A('★ 壳的库根 = 我的副本（不是真库）', launchOut.indexOf(lib) >= 0, launchOut.split(/\r?\n/).filter(l => /库根|副本库|冻结/.test(l)).join(' | ').slice(0, 160));

  /* 等调试口就绪 */
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    try {
      const r = await fetch('http://127.0.0.1:9223/json/list');
      const ts = await r.json();
      up = ts.some(t => /\/index\.html$/.test(decodeURIComponent(t.url || '').split(/[?#]/)[0]) && t.type === 'page');
    } catch (e) { }
    if (!up) await new Promise(r => setTimeout(r, 500));
  }
  A('调试口就绪 · 页面在场', up, '');
  if (!up) {
    console.log('  → 壳没起来（可能被占用）；本用例的 §4 会 SKIP');
    console.log('RESULT=' + (fail ? 'FAIL' : 'PASS') + ' 断言=' + (pass + fail));
    process.exit(fail ? 1 : 0);
  }

  /* ── 在真实界面上断言裁决控件 ── */
  console.log('\n═══ §4 真实界面上裁决控件在场 ═══');
  /* ⚠ Node 22+ 有**全局 WebSocket**（不用 require('ws')）。之前写成
     `const { default: WebSocket } = { default: null }` ⇒ "WebSocket is not a constructor"。 */
  if (typeof WebSocket === 'undefined') {
    console.log('  → 本机 Node 没有全局 WebSocket ⇒ §4 跳过（不是失败）');
    console.log('RESULT=' + (fail ? 'FAIL' : 'PASS') + ' 断言=' + (pass + fail));
    process.exit(fail ? 1 : 0);
  }
  const targets = await (await fetch('http://127.0.0.1:9223/json/list')).json();
  const page = targets.find(t => /\/index\.html$/.test(decodeURIComponent(t.url || '').split(/[?#]/)[0]) && t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')); });
  let msgId = 0; const pend = new Map(); const jsErrors = [];
  ws.onmessage = ev => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (m.id && pend.has(m.id)) { const p = pend.get(m.id); pend.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); }
    else if (m.method === 'Runtime.exceptionThrown') jsErrors.push(String(m.params.exceptionDetails).slice(0, 200));
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') jsErrors.push('console.error: ' + String(m.params.args || '').slice(0, 200));
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const id = ++msgId; const t = setTimeout(() => rej(new Error('CDP 超时 ' + method)), 30000);
    pend.set(id, { res: v => { clearTimeout(t); res(v); }, rej: e => { clearTimeout(t); rej(e); } });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evalJs = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('eval 失败: ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
    return r.result && r.result.value;
  };
  await send('Runtime.enable'); await send('Page.enable');
  /* 等页面起来 */
  let booted = false;
  for (let i = 0; i < 60 && !booted; i++) {
    try { booted = await evalJs(`!!(window.CTB&&CTB.model&&CTB.model.cards)`); } catch (e) { }
    if (!booted) await new Promise(r => setTimeout(r, 500));
  }
  A('页面启动完成', booted, '');
  if (booted) {
    /* 切到**我们造了真冲突的那个学生**（界面默认停在第一个学生，未必是它）。 */
     let switched = '';
     const switchStarted = Date.now();
     while (Date.now() - switchStarted < 30000 && String(switched).indexOf('ok:') !== 0) {
       switched = await evalJs(`(() => {
         const want = ${JSON.stringify(stuName)};
         const list = (window.CTB && CTB.model && CTB.model.students) ? CTB.model.students() : [];
         if (list.indexOf(want) < 0) return 'waiting:' + list.join(',');
         CTB.model.student(want);
         return 'ok:' + want;
       })()`);
       if (String(switched).indexOf('ok:') !== 0) await new Promise(r => setTimeout(r, 500));
     }
    A('切到样本学生', String(switched || '').indexOf('ok:') === 0, switched);
    await evalJs(`CTB.shell.route('pending'); true`);
    await new Promise(r => setTimeout(r, 1500));
    const dom = await evalJs(`(() => {
      const items = Array.from(document.querySelectorAll('#pdList .pd-item'));
      const dv = items.filter(el => el.getAttribute('data-derived') === '1');
      const btns = dv.flatMap(el => Array.from(el.querySelectorAll('[data-cfsolve]')));
      const notes = dv.map(el => el.querySelectorAll('[data-cfnote]').length);
      return {
        total: items.length, derived: dv.length,
        twoButtons: dv.filter(el => el.querySelectorAll('[data-cfsolve]').length >= 2).length,
        withNote: notes.filter(n => n >= 1).length,
        asValues: btns.map(b => b.getAttribute('data-cfsolve')),
        labels: btns.map(b => b.textContent.trim()),
        cfIds: btns.map(b => b.getAttribute('data-cf')),
        noteIds: dv.map(el => { const t = el.querySelector('[data-cfnote]'); return t ? t.getAttribute('data-cfnote') : null; }),
        hasChannel: !!(window.CTB && CTB.host && CTB.host.conflictResolve),
        inlineHandlers: Array.from(document.querySelectorAll('#pdList *')).filter(el => {
          for (const a of Array.from(el.attributes)) if (a.name.startsWith('on')) return true; return false;
        }).length,
      };
    })()`);
    console.log('  DOM：待办 ' + dom.total + ' 条（派生 ' + dom.derived + '）');
    A('★ 派生条目在场', dom.derived >= 1, String(dom.derived));
    A('★ 每个派生条目有**两个方向**按钮', dom.derived > 0 && dom.twoButtons === dom.derived, dom.twoButtons + '/' + dom.derived);
    A('★ 每个派生条目有**依据输入框**', dom.derived > 0 && dom.withNote === dom.derived, dom.withNote + '/' + dom.derived);
    A('★ 两个方向取值正确（官方答案 / 红字参考）',
      dom.asValues.length >= 2 && dom.asValues.every(v => v === '官方答案' || v === '红字参考'), JSON.stringify(dom.asValues));
    A('★ 按钮文案说清两个方向',
      dom.labels.some(l => /采用答案/.test(l)) && dom.labels.some(l => /红字/.test(l)), JSON.stringify(dom.labels));
    A('★ 按钮与依据框 id 配对', dom.cfIds.length > 0 && dom.cfIds.every(id => dom.noteIds.includes(id)),
      JSON.stringify(dom.cfIds) + ' vs ' + JSON.stringify(dom.noteIds));
    A('★ 宿主通道 conflictResolve 存在', dom.hasChannel === true, '');
    A('★ 零内联事件属性（CSP 不会拦掉绑定）', dom.inlineHandlers === 0, String(dom.inlineHandlers));
    A('★ 页面零 JS 报错', jsErrors.length === 0, jsErrors.slice(0, 2).join(' | '));
    const conflict = derived.find(x => x.student === stuName && x.cardId === target.id);
    if (conflict) {
      const note = '合成回归依据：本测试构造红字B与合成题预置答案不同，仅验证保留采用答案的裁决写回与派生消失。';
      const clicked = await evalJs(`(() => {
        const id = ${JSON.stringify(conflict.id)};
        const note = document.querySelector('[data-cfnote="' + id + '"]');
        const button = document.querySelector('[data-cf="' + id + '"][data-cfsolve="官方答案"]');
        if (!note || !button) return false;
        note.value = ${JSON.stringify(note)};
        note.dispatchEvent(new Event('input', { bubbles: true }));
        button.click(); return true;
      })()`);
      A('合成冲突真实点击裁决按钮（未打桩）', clicked === true);
      let landed = null, cleared = false;
      const started = Date.now();
      while (Date.now() - started < 45000) {
        const after = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
        const items = after.subjects ? Object.values(after.subjects).flatMap(s => s.items || []) : after.items || [];
        landed = items.find(x => x.id === target.id);
        cleared = await evalJs(`!CTB.model.pendingOpen().some(x => x.id === ${JSON.stringify(conflict.id)})`);
        if (landed?.teacherConflict?.resolvedAt && cleared) break;
        await new Promise(r => setTimeout(r, 200));
      }
      A('真实CLI在副本索引记录裁决方向与依据', !!landed?.teacherConflict?.resolvedAt && landed.teacherConflict.resolvedAs === '官方答案' && landed.teacherConflict.resolvedNote === note);
      A('保留采用答案时原答案不被红字替换', landed?.answer === target.answer);
      A('裁决后真实界面派生待办自动消失', cleared === true);
      const diskState = JSON.parse(fs.readFileSync(path.join(lib, '_状态.json'), 'utf8'));
       A('裁决后磁盘状态包结构有效且不再派生该条目', Array.isArray(diskState.pending?.items) && !diskState.pending.items.some(x => x.id === conflict.id));
       A('裁决完整闭环没有页面异常', jsErrors.length === 0, jsErrors.slice(0, 2).join(' | '));

       /* ── 红字参考回归：裁决会清空采用答案，旧 pending 增量不能留下旧准入 ──
          先重新造一份待裁决冲突并生成状态包，再只改索引里的答案为红字内容，
          让壳启动时读到「派生待办仍在、旧状态仍有效」的陈旧状态；真实点击
          「红字参考」后，ConflictResolve 必须走 _状态刷新.mjs all，状态包里的
          admit/blindFresh 与前端 canGroup 不能继续沿用旧值。 */
       const idxAgain = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
       const againItems = idxAgain.subjects ? Object.values(idxAgain.subjects).flatMap(s => s.items || []) : (idxAgain.items || []);
       const again = againItems.find(x => x.id === target.id);
       const oldAnswer = String(again.answer || 'C');
       again.answer = oldAnswer;
       again.teacherAnswer = 'B';
       again.inkAttribution = '老师';
       again.teacherConflict = { teacher: 'B', adopted: oldAnswer, source: '官方答案', note: '红字参考陈旧状态回归', at: '2026-12-14' };
       fs.writeFileSync(idxPath, JSON.stringify(idxAgain, null, 1), 'utf8');
       const regenAgain = spawnSync(process.execPath, [path.join(REPO, 'src', 'tools', '生成状态.mjs')],
         { encoding: 'utf8', maxBuffer: 128e6, env, cwd: REPO, windowsHide: true });
       A('红字参考回归：第二份冲突状态包生成成功', regenAgain.status === 0, String(regenAgain.stderr || '').slice(-200));
       const stateAgain = JSON.parse(fs.readFileSync(path.join(lib, '_状态.json'), 'utf8').replace(/^\uFEFF/, ''));
       const derivedAgain = (stateAgain.pending?.items || []).find(x => x.derived && x.cardId === target.id);
       A('红字参考回归：第二份派生待办在状态包中', !!derivedAgain, derivedAgain ? derivedAgain.id : 'missing');
       /* 只改索引答案，不重建状态包，复现 UI 看到旧 admit/blindFresh 的现场。 */
       const staleIdx = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
       const staleItems = staleIdx.subjects ? Object.values(staleIdx.subjects).flatMap(s => s.items || []) : (staleIdx.items || []);
       const staleCard = staleItems.find(x => x.id === target.id);
       staleCard.answer = 'B';
       fs.writeFileSync(idxPath, JSON.stringify(staleIdx, null, 1), 'utf8');
       await evalJs('location.reload(); true');
       await new Promise(r => setTimeout(r, 1800));
       await evalJs(`CTB.model.student(${JSON.stringify(stuName)}); CTB.shell.route('pending'); true`);
       await new Promise(r => setTimeout(r, 900));
       const staleDom = await evalJs(`(() => {
         const rows = Array.from(document.querySelectorAll('#pdList .pd-item'));
         const xs = rows.filter(el => el.getAttribute('data-derived') === '1' && el.textContent.includes(${JSON.stringify(target.id)}));
         const cf = xs[0] ? xs[0].querySelector('[data-cf]') : null;
         return { n: xs.length, id: cf ? cf.getAttribute('data-cf') : null };
       })()`);
       A('红字参考回归：陈旧状态仍显示待裁决入口（前置成立）', staleDom.n >= 1 && !!staleDom.id, JSON.stringify(staleDom));
       const refNote = '红字参考回归依据：红字只作参考，不作为采用答案。';
       const refClicked = await evalJs(`(() => {
         const id = ${JSON.stringify(staleDom.id)};
         const note = document.querySelector('[data-cfnote="' + id + '"]');
         const button = document.querySelector('[data-cf="' + id + '"][data-cfsolve="红字参考"]');
         if (!note || !button) return false;
         note.value = ${JSON.stringify(refNote)};
         note.dispatchEvent(new Event('input', { bubbles: true }));
         button.click(); return true;
       })()`);
       A('红字参考回归：真实点击按钮', refClicked === true);
       let refState = null, refCard = null, refCleared = false, refUiBlocked = false;
       const refStarted = Date.now();
       while (Date.now() - refStarted < 45000) {
         const ixNow = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
         const nowItems = ixNow.subjects ? Object.values(ixNow.subjects).flatMap(s => s.items || []) : (ixNow.items || []);
         refCard = nowItems.find(x => x.id === target.id);
         refState = JSON.parse(fs.readFileSync(path.join(lib, '_状态.json'), 'utf8').replace(/^\uFEFF/, ''));
         refCleared = refCard?.answer === '' && refCard?.teacherConflict?.resolvedAs === '红字参考' &&
           !(refState.pending?.items || []).some(x => x.derived && x.cardId === target.id);
         if (refCleared) {
           refUiBlocked = await evalJs(`(() => {
             const rows = CTB.model.cardsOf ? CTB.model.cardsOf() : [];
             const row = rows.find(x => x && x.kid === ${JSON.stringify(stuName)} && x.card && x.card.id === ${JSON.stringify(target.id)});
              return !!(row && row.card.answer === '' && CTB.model.canGroup(row.card) === false &&
                CTB.model.blindFreshOf(row.card) === '待重盲解' && !CTB.model.pendingOpen().some(x => x.id === ${JSON.stringify(derivedAgain.id)}));
           })()`);
           if (refUiBlocked) break;
         }
         await new Promise(r => setTimeout(r, 250));
       }
       const refKey = stuName + '|' + target.id;
       A('红字参考回归：答案被清空且派生待办消失', refCleared, JSON.stringify({ answer: refCard?.answer, resolvedAs: refCard?.teacherConflict?.resolvedAs }));
        A('红字参考回归：全量状态重建后 admit 明确拒绝', !!refState?.admit?.[refKey] && refState.admit[refKey].ok === false, JSON.stringify(refState?.admit?.[refKey]));
         A('红字参考回归：全量状态重建后 blindFresh 明确失效', refState?.blindFresh?.[refKey] === '待重盲解', String(refState?.blindFresh?.[refKey]));
        A('红字参考回归：前端 canGroup 同步变为拒绝', refUiBlocked === true, String(refUiBlocked));

        /* 在合成副本中让真实生成器读取损坏的双路台账。裁决本身不依赖该台账。 */
        const staleForFailure = JSON.parse(JSON.stringify(stateAgain));
        const staleRow = staleForFailure.data.flatMap(k => (k.subjects || []).flatMap(s =>
          (s.items || []).map(card => ({ kid: k.name, card })))).find(x => x.kid === stuName && x.card.id === target.id);
        if (staleRow) {
          Object.assign(staleRow.card, { status: '在册', reviewStatus: '未复习', passStreak: 0, blindStatus: '已通过' });
          staleForFailure.admit = Object.assign({}, staleForFailure.admit, { [refKey]: { ok: true, why: '' } });
          staleForFailure.blindFresh = Object.assign({}, staleForFailure.blindFresh, { [refKey]: '有效' });
        }
        const cache = path.join(lib, '_状态.json');
        fs.writeFileSync(idxPath, JSON.stringify(staleIdx, null, 1));
        fs.writeFileSync(cache, JSON.stringify(staleForFailure));
        await evalJs(`(async () => { await CTB.shell.reload(true); CTB.shell.route('pending'); return true; })()`);
        const failurePre = await evalJs(`(() => {
          const row = CTB.model.cards.find(x => x.key === ${JSON.stringify(refKey)});
          return { present: !!row, student: CTB.model.student(), cardStatus: row && row.card.status,
            admit: row && CTB.model.admitOf(row.card), fresh: row && CTB.model.blindFreshOf(row.card), can: row && CTB.model.canGroup(row.card),
            pending: CTB.model.pendingOpen().map(x => x.cardId || x.id) };
        })()`);
        A('刷新失败回归前置：已构造旧缓存仍准入（判据非恒假）', !!staleRow && !!derivedAgain &&
          failurePre.present === true && failurePre.admit?.ok === true && failurePre.fresh === '有效' && failurePre.can === true,
          JSON.stringify(failurePre));
        const lanePath = path.join(lib, '_盲解双路.json');
        const savedLanes = fs.readFileSync(lanePath);
        const failedDom = await evalJs(`(() => {
          const row = Array.from(document.querySelectorAll('#pdList .pd-item')).find(el =>
            el.getAttribute('data-derived') === '1' && el.textContent.includes(${JSON.stringify(target.id)}));
          const button = row && row.querySelector('[data-cfsolve="红字参考"]');
          return { id: button && button.getAttribute('data-cf') };
        })()`);
        let failureClicked, retryRejected;
        try {
          fs.writeFileSync(lanePath, '{"lanes":null}');
          failureClicked = failedDom && failedDom.id ? await evalJs(`(async () => {
          const id = ${JSON.stringify(failedDom.id)};
          const note = document.querySelector('[data-cfnote="' + id + '"]');
          const button = document.querySelector('[data-cf="' + id + '"][data-cfsolve="红字参考"]');
          if (!note || !button || typeof button.onclick !== 'function') return false;
          note.value = '刷新失败隔离回归：不得沿用旧准入';
          const original = CTB.host.conflictResolve;
          let received;
          CTB.host.conflictResolve = async data => { received = await original(data); return received; };
          try { await button.onclick(); } finally { CTB.host.conflictResolve = original; }
          return received?.ok === true && received.code === 0 && !received.state && /退出码 1/.test(received.stateRefreshError);
        })()`) : false;
          retryRejected = await evalJs('CTB.shell.regen().then(ok => ok === false)');
        } finally { fs.writeFileSync(lanePath, savedLanes); }
        A('刷新失败回归：真实裁决成功，刷新器退出 1 不返回旧快照', failureClicked === true, JSON.stringify(failedDom));
        A('刷新失败回归：直接重建也如实报告生成器失败', retryRejected === true);
        const failedGate = await evalJs(`(() => {
          const row = CTB.model.cardsOf().find(x => x.kid === ${JSON.stringify(stuName)} && x.card.id === ${JSON.stringify(target.id)});
          return row ? { can: CTB.model.canGroup(row.card), admit: CTB.model.admitOf(row.card), fresh: CTB.model.blindFreshOf(row.card) } : null;
        })()`);
        A('刷新失败回归：前端立即撤销旧准入并要求重盲解', !!failedGate && failedGate.can === false &&
          failedGate.admit?.ok === false && failedGate.fresh === '待重盲解', JSON.stringify(failedGate));
        const afterFailure = JSON.parse(fs.readFileSync(cache, 'utf8'));
        const otherKeys = Object.keys(staleForFailure.admit).filter(key => key !== refKey);
        A('刷新失败回归：磁盘旧快照仅撤销裁决卡的许可', !Object.hasOwn(afterFailure.admit, refKey) &&
          !Object.hasOwn(afterFailure.blindFresh, refKey) && otherKeys.length > 0 && otherKeys.every(key =>
            afterFailure.admit[key]?.ok === staleForFailure.admit[key].ok && afterFailure.blindFresh[key] === staleForFailure.blindFresh[key]));
        const reloaded = await evalJs(`(async () => {
          const m = CTB.model, key = ${JSON.stringify(refKey)};
          await CTB.shell.reload(true);
          const old = m.cards.find(x => x.key === key);
          const blocked = !!old && !m.admitOf(old.card) && !m.canGroup(old.card);
          const rebuilt = await CTB.shell.regen();
          const now = m.cards.find(x => x.key === key);
          return {blocked, rebuilt, fresh:m.blindFreshOf(now.card), can:m.canGroup(now.card), cleared:now.card.answer === '' &&
            !m.pendingOpen().some(x => x.id === ${JSON.stringify(derivedAgain.id)})};
        })()`);
        A('刷新失败回归：重读磁盘后仍不可选', reloaded.blocked, JSON.stringify(reloaded));
        A('恢复双路台账后全量重建成功，无须重复裁决', reloaded.rebuilt && reloaded.cleared && !reloaded.can && reloaded.fresh === '待重盲解');
      } else A('合成冲突闭环有准确的目标条目', false);
  }
  try { ws.close(); } catch { }

  console.log('\nRESULT=' + (fail ? 'FAIL' : 'PASS') + ' 断言=' + (pass + fail) + (fail ? ' 失败=' + fail : ''));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('实机验证脚本异常：' + e.message); A('实机验证完整执行', false, e.message); console.log('RESULT=FAIL 断言=' + (pass + fail) + ' 失败=' + fail); process.exit(2); });
