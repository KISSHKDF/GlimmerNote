// 真实桌面写路径：状态(只读) → 组卷 → 批改 → regen → 增量校验 → 撤批 → regen → 基线恢复
// 仅允许临时物化的合成库；冻结拒写分支由 neg-e2e-frozen-lib.cjs 做阴性自证。
const fs = require('fs');
const path = require('path');
const os = require('os');
let E = null;
let fails = 0, total = 0;
let PAPER = null, CLEANED = false, EV = null, WS = null;
let CLEANUP = null, ENDING = false, REPORTED = false, ACTIVE_WRITE = null;
let verifyRollback = null, recoverPaper = null;
const PAPER_TITLE = 'E2E回归自动卷-' + process.pid + '-' + Date.now();
function cdpTimeout() { const v = Number(process.env.CTB_CDP_TIMEOUT); return Number.isFinite(v) && v > 0 ? v : 20000; }
function A(n, ok, d) {
  total++;
  console.log((ok ? '[OK]  ' : '[FAIL]') + n + (d !== undefined ? '  → ' + String(d).slice(0, 260) : ''));
  if (!ok) fails++;
  return !!ok;
}
function must(n, ok, d) {
  if (A(n, ok, d)) return;
  const e = new Error(n); e.asserted = true; throw e;
}
function canon(v) {
  if (Array.isArray(v)) return v.map(canon);
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])]));
}
const eq = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const FIELDS = ['reviews', 'reviewCount', 'reviewStatus', 'nextDue', 'errorCount', 'passStreak', 'lastReviewedAt', 'masteredAt'];
const snap = c => c ? Object.fromEntries(FIELDS.map(k => [k, c[k] === undefined ? null : c[k]])) : null;
function report(code, reason) {
  if (REPORTED) return;
  REPORTED = true;
  const detail = String(reason || fails || code || '').replace(/[\r\n]/g, ' ').slice(0, 240);
  console.log('RESULT=' + (code || fails ? 'FAIL(' + detail + ')' : 'PASS') + '  断言=' + total + '  失败=' + fails);
}
function finish(code, reason) {
  report(code, reason);
  if (WS) { try { WS.close(); } catch { } }
  process.exit(code || (fails ? 1 : 0));
}
async function cleanup(reason) {
  if (CLEANUP) return CLEANUP;
  CLEANUP = (async () => {
    // 信号若落在组卷响应之前，先等批次号登记，再撤批；不让在途写入逃过清理。
    if (ACTIVE_WRITE) { try { await ACTIVE_WRITE; } catch { } }
    if (CLEANED || !EV) return;
    try {
      // 组卷已写盘但 CDP 响应丢失时，只认本次唯一标题对应的新批次。
      if (!PAPER && recoverPaper) PAPER = recoverPaper();
      if (!PAPER) return;
      const r = await EV(`CTB.host.mark('撤批',{paper:${JSON.stringify(PAPER)}})`);
      const removed = A('异常清理：撤批 code=0', r && r.code === 0, reason + '；' + JSON.stringify(r));
      const st = await EV('CTB.host.regen()');
      const rebuilt = A('异常清理：regen 返回状态包', st && Array.isArray(st.data), st && st.generatedAt);
      const restored = rebuilt && verifyRollback ? await verifyRollback(st) : false;
      CLEANED = removed && rebuilt && restored;
    } catch (e) {
      A('异常清理完成', false, e.message);
      console.error('[清理] 撤批失败，请手工跑：node _标记复习.mjs 撤批 --paper ' + PAPER);
    }
  })();
  return CLEANUP;
}
async function abort(reason, e, code = 3) {
  if (ENDING) return;
  ENDING = true;
  if (!e || !e.asserted) A('用例完整执行', false, reason);
  if (e) console.error('EXC', e.stack || e);
  await cleanup(reason);
  finish(code, reason);
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { void abort('signal ' + sig, null, 130); });
process.on('uncaughtException', e => { void abort('uncaught ' + (e && e.message), e); });
process.on('unhandledRejection', e => { void abort('rejection ' + (e && e.message), e); });
process.on('exit', code => {
  if (!REPORTED) { A('退出前已完成闭环', false, 'exit=' + code); report(code || 1, '未完成闭环'); }
});

(async () => {
  E = require('./_测试环境.cjs');
  // 冻结守卫必须先于 CDP；保留本段边界供 neg-e2e-frozen-lib.cjs 临时变异自证。
  const gate = E.guardWriteTest('e2e-writepath.cjs');
  if (gate.skip) {
    REPORTED = true;
    console.log('RESULT=SKIP(' + gate.reason + ')' + '  断言=' + total + '  失败=' + fails);
    console.log('  冻结区拒绝真写盘；请把 CTB_TEST_LIB 指向临时合成库，由 full 统一准备并启动桌面壳。');
    process.exit(0);
  }

  const r = await fetch('http://127.0.0.1:9223/json/list');
  const ts = await r.json();
  const t = ts.find(x => E.isAppUrl(decodeURIComponent(x.url || '')));
  must('CDP 找到真实桌面页面', t && E.isFileAppUrl(t.url), t ? t.url : 'NO TARGET');
  const ws = WS = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error('CDP 连接超时')), cdpTimeout());
    ws.onopen = () => { clearTimeout(timer); res(); };
    ws.onerror = e => { clearTimeout(timer); rej(e); };
  });
  let id = 0; const q = new Map();
  const send = (m, p = {}) => new Promise((res, rej) => {
    const i = ++id;
    const timer = setTimeout(() => { q.delete(i); rej(new Error('CDP 超时 ' + cdpTimeout() + 'ms：' + m)); }, cdpTimeout());
    q.set(i, { res: v => { clearTimeout(timer); res(v); }, rej: e => { clearTimeout(timer); rej(e); } });
    ws.send(JSON.stringify({ id: i, method: m, params: p }));
  });
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && q.has(m.id)) { const p = q.get(m.id); q.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); } };
  ws.onclose = () => { for (const p of q.values()) p.rej(new Error('CDP 连接已关闭')); q.clear(); };
  EV = async expression => {
    const v = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (v.exceptionDetails) throw new Error('page exc: ' + JSON.stringify(v.exceptionDetails).slice(0, 300));
    return v.result && v.result.value;
  };
  const ev = expression => { if (ENDING) throw new Error('用例正在退出'); return EV(expression); };
  await send('Runtime.enable');

  const host = await ev('({mode:CTB.host.mode,root:CTB.host.dataRoot})');
  const root = fs.realpathSync.native(E.LIB), temp = fs.realpathSync.native(os.tmpdir());
  const manifestPath = path.join(root, '_影像清单.json');
  const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : null;
  must('写盘库是 TEMP 下物化的合成库', path.basename(root).startsWith('gn-synthlib-') && fs.realpathSync.native(path.dirname(root)) === temp &&
    manifest && manifest.files && Object.keys(manifest.files).length > 0, root);
  must('真实桌面桥与测试进程指向同一合成库', host && host.mode === 'shell' && !!host.root &&
    fs.realpathSync.native(host.root) === root && fs.realpathSync.native(process.env.CTB_DATA || E.LIB) === root, JSON.stringify(host));

  console.log('--- [1] mark 状态（只读）---');
  const r1 = await ev(`CTB.host.mark('状态',{})`);
  must('页面写通道未残留打桩', !(r1 && /SWEEP-STUB|打桩，未写盘/.test(String(r1.out || ''))), r1 && r1.out);
  must('状态动作 code=0', r1 && r1.code === 0, r1 && (r1.out || r1.err || '').slice(0, 100));

  // 严格按学生、学科分组；缺样本一律 FAIL，不跨科补题、不关闭防重门禁。
  // 首题还要保证本次判「对」不会升级掌握，否则无法保留原「已复习·通过」行为断言。
  const pick = JSON.parse(await ev(`(function(){
    var M=CTB.model, all=M.cards, pending={},recent={},groups={};
    var day=new Date().toISOString().slice(0,10), cutoff=new Date(Date.now()-7*86400000).toISOString().slice(0,10);
    var counts={total:all.length,admitted:0,pending:0,recent:0,missingKpoints:0,eligible:0};
    (M.state.papers||[]).forEach(function(b){
      (b.items||[]).forEach(function(id){
        var key=b.student+'|'+id;
        if(b.status==='待批改')pending[key]=1;
        if(String(b.date||'')>=cutoff)recent[key]=1;
      });
    });
    all.forEach(function(x){
      var c=x.card,a=M.admitOf(c),key=x.kid+'|'+c.id;
      if(!M.canGroup(c)||!a||a.ok!==true)return;
      counts.admitted++;
      if(pending[key]||c.reviewStatus==='复习中·待批改'){counts.pending++;return;}
      if(recent[key]){counts.recent++;return;}
      if(!Array.isArray(c.kpoints)||!c.kpoints.length){counts.missingKpoints++;return;}
      counts.eligible++;
      var groupKey=JSON.stringify([x.kid,x.subject]);
      (groups[groupKey]=groups[groupKey]||[]).push(x);
    });
    var pools=Object.keys(groups).map(function(k){return groups[k]}).sort(function(a,b){return b.length-a.length});
    counts.groups=pools.map(function(g){return {student:g[0].kid,subject:g[0].subject,count:g.length,
      passProbes:g.filter(function(x){return !x.card.passStreak&&!(x.card.reviews||[]).some(function(r){return r.result==='对'})}).length};});
    for(var i=0;i<pools.length;i++){
      var pool=pools[i];
      var first=pool.find(function(x){return !x.card.passStreak&&!(x.card.reviews||[]).some(function(r){return r.result==='对'})});
      if(pool.length<3||!first)continue;
      var rest=pool.filter(function(x){return x!==first}).sort(function(a,b){return (a.card.reviews||[]).length-(b.card.reviews||[]).length});
      var selected=[first].concat(rest.slice(0,3));
      var tags={};selected.forEach(function(x){x.card.kpoints.forEach(function(k){tags[k]=1})});
      if(Object.keys(tags).length<2)continue;
      return JSON.stringify({ids:selected.map(function(x){return x.card.id}),student:first.kid,subject:first.subject,day:day,counts:counts});
    }
    return JSON.stringify({err:'同学生同学科至少3题、首题可验通过且至少2种考点的样本不足',counts:counts});
  })()`));
  console.log('选卡真实计数：' + JSON.stringify(pick.counts));
  must('闭环样本齐备（同学生同学科 ≥3 张）', !pick.err && Array.isArray(pick.ids) && pick.ids.length >= 3 && new Set(pick.ids).size === pick.ids.length,
    pick.err || pick.ids.join(','));
  const IDS = pick.ids.join(',');
  const selectedDisk = () => {
    const rows = [];
    E.eachCard(root, x => { if (x.student === pick.student && x.subject === pick.subject && pick.ids.includes(x.item.id)) rows.push({ id: x.item.id, state: snap(x.item) }); });
    return pick.ids.map(id => { const hits = rows.filter(x => x.id === id); return hits.length === 1 ? hits[0].state : null; });
  };
  const liveExpr = `(function(){var ids=${JSON.stringify(pick.ids)};return ids.map(function(id){var xs=CTB.model.cards.filter(function(x){return x.kid===${JSON.stringify(pick.student)}&&x.subject===${JSON.stringify(pick.subject)}&&x.card.id===id});if(xs.length!==1)return null;var c=xs[0].card,o={};${JSON.stringify(FIELDS)}.forEach(function(k){o[k]=c[k]===undefined?null:c[k]});return o})})()`;
  const before = selectedDisk();
  const liveBefore = await ev(liveExpr);
  console.log('写入前复习基线：' + JSON.stringify(pick.ids.map((id, i) => ({ id, ...before[i] }))));
  must('基线：选卡在真实索引和模型中逐字段一致', before.every(Boolean) && eq(before, liveBefore), IDS);
  must('基线：历史次数、日期和错误次数可校验', before.every(c => Array.isArray(c.reviews) && c.reviewCount === c.reviews.length &&
    Number.isInteger(c.errorCount) && c.errorCount >= 1 && c.reviews.length < 50 &&
    c.reviews.every(rv => rv && /^\d{4}-\d{2}-\d{2}$/.test(rv.date) && rv.date <= pick.day && ['对', '半对', '错'].includes(rv.result))),
  before.map((c, i) => pick.ids[i] + ':reviews=' + (c && c.reviews && c.reviews.length) + '/reviewCount=' + (c && c.reviewCount) + '/errorCount=' + (c && c.errorCount)).join('；'));
  const ledgerPath = path.join(root, '_组卷台账.json');
  const ledgerBefore = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  must('基线：组卷台账可读取且含 batches 数组', Array.isArray(ledgerBefore.batches), ledgerPath);

  // 新的独立突击必须走真实桌面桥；主台账/索引都逐字节保持不变。
  const indexBytes = new Map();
  for (const rel of E.findIndexes(root)) { const file = path.join(root, rel); indexBytes.set(file, fs.readFileSync(file)); }
  const ledgerBytes = fs.readFileSync(ledgerPath);
  const cramSession = 'desktop-cram-' + process.pid + '-' + Date.now();
  const cramPayload = { student: pick.student, subject: pick.subject, date: pick.day,
    session: cramSession, results: pick.ids.slice(0, 2).map((id, i) => id + '=' + (i ? '错' : '对')).join(','), by: '家长', note: '桌面突击合成回归' };
  const cram = await ev(`CTB.host.mark('突击',${JSON.stringify(cramPayload)})`);
  must('真实桌面突击写入成功', cram && cram.code === 0, cram && (cram.out || cram.err));
  const cramPaper = (String(cram.out || '').match(/C\d{8}-\d+/) || [])[0];
  must('真实桌面突击返回C批次收据', !!cramPaper);
  const cramAgain = await ev(`CTB.host.mark('突击',${JSON.stringify(cramPayload)})`);
  A('桌面同会话重试返回同一突击批次', cramAgain && cramAgain.code === 0 && String(cramAgain.out || '').includes(cramPaper));
  const cramHistory = await ev("CTB.host.mark('突击记录',{})");
  let cramRecord; try { cramRecord = JSON.parse(cramHistory.out); } catch { }
  must('桌面突击查询是可解析JSON且包含唯一已记录批次', cramHistory && cramHistory.code === 0 && cramRecord && cramRecord.batches.filter(b => b.paperId === cramPaper && b.status === '已记录').length === 1);
  const undoCram = await ev(`CTB.host.mark('撤突击',{paper:${JSON.stringify(cramPaper)},date:${JSON.stringify(pick.day)},by:'家长'})`);
  must('桌面突击撤销成功', undoCram && undoCram.code === 0);
  const afterCram = await ev("CTB.host.mark('突击记录',{})");
  const afterCramHistory = JSON.parse(afterCram.out);
  A('桌面突击撤销保留原事件与undo关联', afterCramHistory.batches.some(b => b.paperId === cramPaper && b.status === '已撤销') && afterCramHistory.events.some(e => e.type === 'undo' && e.paperId === cramPaper));
  A('独立突击全过程不改主台账和任何索引字节', fs.readFileSync(ledgerPath).equals(ledgerBytes) && [...indexBytes].every(([file, bytes]) => fs.readFileSync(file).equals(bytes)));
  recoverPaper = () => {
    const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    const matches = ledger.batches.filter(b => b.title === PAPER_TITLE && b.student === pick.student && b.subject === pick.subject &&
      !ledgerBefore.batches.some(old => old.paperId === b.paperId));
    if (matches.length > 1) throw new Error('清理找到多个同标记批次，拒绝猜测：' + matches.map(b => b.paperId).join(','));
    return matches.length === 1 ? matches[0].paperId : null;
  };
  verifyRollback = async st => {
    const failBefore = fails;
    await EV(`CTB.model.applyState(${JSON.stringify(st).replace(/</g, '\\u003c')})`);
    const live = await EV(liveExpr), disk = selectedDisk();
    const first = live && live[0];
    A('复原：首题 reviewCount / reviewStatus / nextDue / errorCount 回到采样基线', !!first &&
      ['reviewCount', 'reviewStatus', 'nextDue', 'errorCount'].every(k => eq(first[k], before[0][k])), JSON.stringify(first));
    for (let i = 0; i < pick.ids.length; i++) {
      A(pick.ids[i] + ' 撤批后完整复习态与历史逐字段恢复（模型+写盘）', eq(live && live[i], before[i]) && eq(disk[i], before[i]),
        FIELDS.filter(k => !eq((live && live[i] || {})[k], before[i][k]) || !eq((disk[i] || {})[k], before[i][k])).join(',') || '全部一致');
    }
    const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    const ledAfter = await EV(`CTB.host.readFile('_组卷台账.json').then(function(r){var j=JSON.parse(r.text);return j.batches.filter(function(b){return b.paperId===${JSON.stringify(PAPER)}}).length})`);
    A('台账中测试批次已清除', ledAfter === 0 && !ledger.batches.some(b => b.paperId === PAPER), ledAfter);
    A('台账既有批次完整保留', eq(ledger.batches, ledgerBefore.batches), '跑前=' + ledgerBefore.batches.length + ' / 跑后=' + ledger.batches.length);
    return fails === failBefore;
  };

  E.assertWritableLib('e2e-writepath 组卷（写 _组卷台账.json 与索引 reviews[]）');
  console.log(`--- [2] 组卷（${pick.student}/${pick.subject} ${IDS}）---`);
  ACTIVE_WRITE = ev(`CTB.host.mark('组卷',{student:${JSON.stringify(pick.student)},subject:${JSON.stringify(pick.subject)},ids:${JSON.stringify(IDS)},title:${JSON.stringify(PAPER_TITLE)},date:${JSON.stringify(pick.day)},note:'e2e 写路径回归，测毕撤批'})`).then(out => {
    PAPER = recoverPaper();
    return out;
  });
  const r2 = await ACTIVE_WRITE;
  A('组卷 code=0', r2 && r2.code === 0, r2 && (r2.out || r2.err || '').slice(0, 200));
  const printedPaper = (String(r2 && r2.out || '').match(/P\d{8}-\d{2}/) || [null])[0];
  must('解析到批次号', !!PAPER && printedPaper === PAPER, '输出=' + printedPaper + ' / 写盘=' + PAPER);
  must('组卷成功后继续批改', r2 && r2.code === 0);
  const paper = PAPER;
  const buf = await ev(`CTB.host.readFile('_组卷台账.json').then(function(r){return r.text})`);
  const led = JSON.parse(buf);
  const batch = (led.batches || []).find(b => b.paperId === paper);
  must('台账里能找到本批次', !!batch);
  must('组卷条目为同学生同学科的全部选卡', batch.student === pick.student && batch.subject === pick.subject &&
    Array.isArray(batch.items) && eq([...batch.items].sort(), [...pick.ids].sort()), JSON.stringify(batch));
  A('组卷结果真实写盘', eq(JSON.parse(fs.readFileSync(ledgerPath, 'utf8')).batches, led.batches));

  // 保留原交错行为判据；前置保证 ≥3 题且有考点，不再走条件豁免。
  const kp = await ev(`(function(){var ids=${JSON.stringify(batch.items)};return ids.map(function(id){return CTB.model.cards.find(function(x){return x.kid===${JSON.stringify(pick.student)}&&x.subject===${JSON.stringify(pick.subject)}&&x.card.id===id}).card.kpoints})})()`);
  must('交错断言前置：≥3 题且考点齐备', kp.length >= 3 && kp.every(a => Array.isArray(a) && a.length));
  const share = (a, b) => a.some(x => b.includes(x));
  const cnt = arr => { let n = 0; for (let i = 1; i < arr.length; i++) if (share(arr[i], arr[i - 1])) n++; return n; };
  const raw = pick.ids.map(id => kp[batch.items.indexOf(id)]);
  const nRaw = cnt(raw), nOut = cnt(kp);
  A('交错组卷：按考点交错，相邻同考点对数不高于原序', nOut <= nRaw, `实交 ${nOut} 对 / 原序 ${nRaw} 对`);
  if (nOut) console.log(`   交错残留 ${nOut}/${kp.length - 1} 对相邻题考点有交集（贪心边界）`);

  console.log('--- [3] 批改（对/半对）---');
  ACTIVE_WRITE = ev(`CTB.host.mark('批改',{paper:${JSON.stringify(paper)},results:${JSON.stringify(pick.ids.map((id, i) => id + '=' + (i === 0 ? '对' : '半对')).join(','))},date:${JSON.stringify(pick.day)},note:'e2e 回归'})`);
  const r3 = await ACTIVE_WRITE;
  A('批改 code=0', r3 && r3.code === 0, r3 && (r3.out || r3.err || '').slice(0, 260));
  console.log('--- [4] regen（全量重建）---');
  const t0 = Date.now(), st4 = await ev('CTB.host.regen()');
  console.log('regen 用时', ((Date.now() - t0) / 1000).toFixed(1) + 's');
  must('regen 返回状态包', st4 && Array.isArray(st4.data), st4 && st4.generatedAt);
  await ev(`CTB.model.applyState(${JSON.stringify(st4).replace(/</g, '\\u003c')})`);
  const after = await ev(liveExpr), diskAfter = selectedDisk();
  const o4 = after && after[0];
  A('首题 reviewCount=基线+1 / 已复习·通过 / nextDue 已排', !!o4 && o4.reviewCount === before[0].reviewCount + 1 &&
    o4.reviewStatus === '已复习·通过' && !!o4.nextDue, JSON.stringify(o4));
  A(`${pick.ids[1]} 半对 → 已复习·半对`, after && after[1] && after[1].reviewStatus === '已复习·半对', after && after[1] && after[1].reviewStatus);
  for (let i = 0; i < pick.ids.length; i++) {
    const c = after && after[i], expected = i === 0 ? '对' : '半对';
    const added = c && c.reviews.filter(rv => rv.paper === paper);
    A(pick.ids[i] + ' 批改增量真实写盘且原历史不变', !!c && eq(c, diskAfter[i]) && c.reviewCount === before[i].reviewCount + 1 &&
      added.length === 1 && added[0].result === expected && added[0].date === pick.day &&
      eq(c.reviews.filter(rv => rv.paper !== paper), before[i].reviews) && c.errorCount === before[i].errorCount &&
      c.reviewStatus === (i === 0 ? '已复习·通过' : '已复习·半对') && !!c.nextDue, JSON.stringify(c));
  }

  console.log('--- [5] 撤批（回滚本测试批次）---');
  ACTIVE_WRITE = ev(`CTB.host.mark('撤批',{paper:${JSON.stringify(paper)}})`);
  const r5 = await ACTIVE_WRITE;
  const removed = A('撤批 code=0', r5 && r5.code === 0, r5 && (r5.out || r5.err || '').slice(0, 200));
  const st6 = await ev('CTB.host.regen()');
  must('撤批后 regen 返回状态包', st6 && Array.isArray(st6.data), st6 && st6.generatedAt);
  CLEANED = await verifyRollback(st6) && removed;
  if (fails) await cleanup('行为断言失败');
  finish(fails ? 1 : 0);
})().catch(e => abort('异常 ' + (e && e.message), e));
