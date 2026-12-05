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
    const switched = await evalJs(`(() => {
      const want = ${JSON.stringify(stuName)};
      const list = (window.CTB && CTB.model && CTB.model.students) ? CTB.model.students() : [];
      if (list.indexOf(want) < 0) return 'no-such-student:' + list.join(',');
      CTB.model.student(want);
      return 'ok:' + want;
    })()`);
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
    } else A('合成冲突闭环有准确的目标条目', false);
  }
  try { ws.close(); } catch { }

  console.log('\nRESULT=' + (fail ? 'FAIL' : 'PASS') + ' 断言=' + (pass + fail) + (fail ? ' 失败=' + fail : ''));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('实机验证脚本异常：' + e.message); A('实机验证完整执行', false, e.message); console.log('RESULT=FAIL 断言=' + (pass + fail) + ' 失败=' + fail); process.exit(2); });
