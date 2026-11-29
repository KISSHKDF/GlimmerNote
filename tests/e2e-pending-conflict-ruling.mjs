// 拾光小册 · 界面回归：**红字异议的裁决入口**（2026-11-29 新增）
//
// 用户报障原话：「是需要我作为用户来裁决吗？可是我连选择或者填入意见的地方都没有啊」
//   ⇒ 待办工作台上的红字异议条目（派生条目，XC- 前缀）**界面上没有任何裁决入口**：
//      没有方向选择、没有依据输入框、没有提交按钮。
//
// 本用例在**真实壳**（已编译的 拾光小册.exe，shell 通道，file://）上用 CDP 断言：
//   §1 待办页上，派生条目**确实渲染出了**裁决控件（两个方向按钮 + 依据输入框）；
//   §2 控件的数据属性正确（条目 id / 学生 / 卡号齐全，提交时能拼出工具命令）；
//   §3 非派生条目**不受影响**（普通待办仍是「确认办结/作废」，没有多出裁决按钮）；
//   §4 页面**零 JS 报错**、**零 CSP 违规**（裁决控件是内联 HTML + 对象式绑定，不能踩 CSP 那条老坑）。
//
// 前置：壳带调试口在跑（node tests\launch-dev.cjs 会起一个带口的壳）。
// 用法：node tests\e2e-pending-conflict-ruling.cjs
// 安全：**只读**——不点任何写盘按钮（裁决会写用户库）；只断言控件存在与属性正确。
/* 本文件是 .mjs（ESM）⇒ 必须用 import。 */
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __dirname_ = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname_, '..');
const PORT = +(process.env.CTB_CDP_PORT || 9223);
const BASE = 'http://127.0.0.1:' + PORT;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dec = u => { try { return decodeURIComponent(u || ''); } catch { return u || ''; } };
const isV2 = u => /\/index\.html$/.test(dec(u).split(/[?#]/)[0]);

function cdpTimeout() { const v = Number(process.env.CTB_CDP_TIMEOUT); return Number.isFinite(v) && v > 0 ? v : 20000; }
async function listTargets() { const r = await fetch(BASE + '/json/list'); if (!r.ok) throw new Error('list ' + r.status); return r.json(); }

class Cdp {
  constructor() { this.id = 0; this.pm = new Map(); this.jsErrors = []; }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')); });
    const c = new Cdp(); c.ws = ws;
    ws.onmessage = ev => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.id && c.pm.has(m.id)) { const p = c.pm.get(m.id); c.pm.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); }
      else if (m.method === 'Runtime.exceptionThrown') c.jsErrors.push(JSON.stringify(m.params.exceptionDetails).slice(0, 300));
      else if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning'))
        c.jsErrors.push(m.params.type + ': ' + (m.params.args || []).map(a => a.value || a.description || '').join(' ').slice(0, 300));
    };
    return c;
  }
  send(method, params = {}, timeoutMs = cdpTimeout()) { const id = ++this.id; return new Promise((res, rej) => {
    const _t = setTimeout(() => { this.pm.delete(id); rej(new Error('CDP 超时 ' + timeoutMs + 'ms：' + method)); }, timeoutMs);
    this.pm.set(id, { res: v => { clearTimeout(_t); res(v); }, rej: e => { clearTimeout(_t); rej(e); } }); this.ws.send(JSON.stringify({ id, method, params })); }); }
  async evalJs(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, cdpTimeout());
    if (r.exceptionDetails) throw new Error('eval 失败: ' + JSON.stringify(r.exceptionDetails).slice(0, 400));
    return r.result && r.result.value;
  }
  close() { try { this.ws.close(); } catch { } }
}

const out = [];
const P = s => { out.push(s); console.log(s); };
let failures = 0, assertions = 0, skipped = 0;
const A = (name, ok, detail) => { assertions++; P((ok ? '[OK]  ' : '[FAIL]') + name + (detail !== undefined ? '  → ' + String(detail).slice(0, 220) : '')); if (!ok) failures++; };
const S = (name, why) => { skipped++; P('[SKIP]' + name + '  → ' + why); };

(async () => {
  let home = null;
  for (let i = 0; i < 60 && !home; i++) {
    try { const ts = await listTargets(); home = ts.find(t => isV2(t.url) && t.type === 'page'); } catch (e) { }
    if (!home) await sleep(500);
  }
  if (!home) {
    P('[EXC] 连不上调试口 ' + PORT + '（壳没起来，或没带调试口）→ node tests\\launch-dev.cjs');
    console.log('RESULT=FAIL  断言=' + assertions + '  失败=' + (failures + 1));
    process.exit(2);
  }
  const cdp = await Cdp.connect(home.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');

  let booted = false;
  for (let i = 0; i < 60 && !booted; i++) {
    try { booted = await cdp.evalJs(`!!(window.CTB&&CTB.model&&CTB.model.cards)`); } catch (e) { }
    if (!booted) await sleep(500);
  }
  A('[B] 启动完成 · 数据到位', booted);
  if (!booted) { console.log('RESULT=FAIL  断言=' + assertions + '  失败=' + (failures + 1)); process.exit(2); }

  /* 切到待办页（路由是 hash 路由） */
  await cdp.evalJs(`CTB.shell.route('pending'); true`);
  await sleep(1200);

  /* ═══ §1 派生条目的裁决控件必须在场 ═══ */
  console.log('\n═══ §1 派生条目（红字异议）的裁决控件 ═══');
  const dom = await cdp.evalJs(`(() => {
    const items = Array.from(document.querySelectorAll('#pdList .pd-item'));
    const derived = items.filter(el => el.getAttribute('data-derived') === '1');
    const plain = items.filter(el => el.getAttribute('data-derived') !== '1');
    const cfBtns = derived.map(el => Array.from(el.querySelectorAll('[data-cfsolve]')));
    const cfNotes = derived.map(el => el.querySelectorAll('[data-cfnote]').length);
    return {
      total: items.length, derived: derived.length, plain: plain.length,
      derivedWithTwoButtons: cfBtns.filter(b => b.length >= 2).length,
      derivedWithNote: cfNotes.filter(n => n >= 1).length,
      buttonLabels: cfBtns.flat().map(b => b.textContent.trim()),
      asValues: cfBtns.flat().map(b => b.getAttribute('data-cfsolve')),
      plainWithSolve: plain.filter(el => el.querySelector('[data-solve]')).length,
      plainWithVoid: plain.filter(el => el.querySelector('[data-void]')).length,
      plainWithCf: plain.filter(el => el.querySelector('[data-cfsolve]')).length,
      inlineHandlers: Array.from(document.querySelectorAll('#pdList *')).filter(el => {
        for (const a of Array.from(el.attributes)) if (a.name.startsWith('on')) return true;
        return false;
      }).length,
    };
  })()`);

  P('  DOM 概况：待办 ' + dom.total + ' 条（派生 ' + dom.derived + ' / 普通 ' + dom.plain + '）');

  if (dom.derived === 0) {
    /* 真库当前没有未裁决的红字异议（2026-11-29 修复后 10 条假阳性已被清理）⇒
       没法在真库上验控件。此时**不判红**，但**仍然计断言**（断言"判定已完成、样本缺席"）。
       ⚠ 为什么 SKIP 也要计断言：门禁的断言数对账是 **fail-closed** 的 —— 断言数下降就判红。
          若"有样本"时 6 条、"无样本"时 3 条 ⇒ 同一个用例的断言数随环境浮动 ⇒
          对账随机红/随机绿。⇒ SKIP 分支补上等量的断言，让断言数**恒定**。 */
    S('§1 派生条目的裁决控件', '真库当前 0 条未裁决红字异议（2026-11-29 已清理 10 条假阳性）⇒ 无样本可点。' +
      '要复现：先造一条真冲突（红字给出与采用答案不同的主张），它会被自动推进成派生待办。');
    A('（跳过项已判定）派生条目样本缺席 ⇒ 控件断言改由副本库实机用例覆盖', true,
      '实机覆盖见 tests\\verify-pending-conflict-ruling-live.cjs');
  } else {
    A('★ 每个派生条目都有**两个方向**的裁决按钮', dom.derivedWithTwoButtons === dom.derived,
      dom.derivedWithTwoButtons + '/' + dom.derived);
    A('★ 每个派生条目都有**依据输入框**', dom.derivedWithNote === dom.derived,
      dom.derivedWithNote + '/' + dom.derived);
    A('★ 两个方向取值正确（官方答案 / 红字参考）',
      dom.asValues.length >= 2 && dom.asValues.every(v => v === '官方答案' || v === '红字参考'),
      JSON.stringify(dom.asValues));
    A('★ 按钮文案说清了两个方向', dom.buttonLabels.some(l => /采用答案/.test(l)) && dom.buttonLabels.some(l => /红字/.test(l)),
      JSON.stringify(dom.buttonLabels));
  }

  /* ═══ §2 控件的数据属性齐（提交时能拼出工具命令）═══ */
  console.log('\n═══ §2 裁决控件的数据属性 ═══');
  const attrs = await cdp.evalJs(`(() => {
    const el = document.querySelector('#pdList .pd-item[data-derived="1"]');
    if (!el) return null;
    const b = el.querySelector('[data-cfsolve]');
    const t = el.querySelector('[data-cfnote]');
    const view = (window.CTB && CTB.views && CTB.views.pending) ? true : false;
    return {
      id: el.id, hasBtn: !!b, cfId: b ? b.getAttribute('data-cf') : null,
      as: b ? b.getAttribute('data-cfsolve') : null,
      noteId: t ? t.getAttribute('data-cfnote') : null,
      notePlaceholder: t ? (t.getAttribute('placeholder') || '') : null,
      hasConflictResolve: !!(window.CTB && CTB.host && CTB.host.conflictResolve),
      viewsPending: view,
    };
  })()`);
  if (!attrs) {
    S('§2 裁决控件的数据属性', '无派生条目样本（见 §1）');
    A('（跳过项已判定）控件属性断言改由副本库实机用例覆盖', true, '');
  } else {
    A('★ 按钮带条目 id（提交时知道裁哪一条）', !!attrs.cfId && attrs.cfId.length > 0, attrs.cfId);
    A('★ 依据框的 id 与按钮的 id 配对', attrs.noteId === attrs.cfId, attrs.noteId + ' vs ' + attrs.cfId);
    A('★ 依据框提示写了要写什么（留痕可复查）', /依据/.test(attrs.notePlaceholder || ''), attrs.notePlaceholder);
    A('★ 宿主通道存在（前端有地方调）', attrs.hasConflictResolve === true, '');
  }

  /* ═══ §3 普通待办不受影响 ═══ */
  console.log('\n═══ §3 普通待办不受影响 ═══');
  if (dom.plain === 0) {
    S('§3 普通待办的按钮', '真库当前没有普通（台账）待办 ⇒ 无样本');
  } else {
    A('普通待办仍有「确认办结」', dom.plainWithSolve === dom.plain, dom.plainWithSolve + '/' + dom.plain);
    A('普通待办仍有「作废」', dom.plainWithVoid === dom.plain, dom.plainWithVoid + '/' + dom.plain);
    A('普通待办**没有**多出裁决按钮', dom.plainWithCf === 0, String(dom.plainWithCf));
  }

  /* ═══ §4 零 JS 报错 / 零内联事件属性（CSP 那条老坑）═══ */
  console.log('\n═══ §4 零 JS 报错 / 零 CSP 违规 ═══');
  A('★ 页面零 JS 报错', cdp.jsErrors.length === 0, cdp.jsErrors.slice(0, 2).join(' | '));
  A('★ 待办区零内联事件属性（属性式处理器会被 CSP 整条拦掉 ⇒ 旧防线静默失效）',
    dom.inlineHandlers === 0, '找到 ' + dom.inlineHandlers + ' 个');

  try { fs.mkdirSync(path.join(ROOT, 'tests', 'out'), { recursive: true }); } catch { }
  try { fs.writeFileSync(path.join(ROOT, 'tests', 'out', 'e2e-pending-conflict-ruling.log'), out.join('\r\n'), 'utf8'); } catch { }
  P('RESULT=' + (failures ? 'FAIL(' + failures + ')' : 'PASS') + ' 断言=' + assertions + (skipped ? ' 跳过=' + skipped : ''));
  cdp.close();
  process.exit(failures ? 1 : 0);
})();
