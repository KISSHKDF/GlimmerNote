/* 阴性对照 BUG-02：证明 门禁 --json 与人类模式现在**同码同判**。
 * 自建临时合成台账，逐场景调用真实 CLI；不读取或复制用户库。
 * 阴性自证只在临时程序里恢复旧 JSON 退出码，依赖仍指向真实工具模块。
 * 场景结束逐字节还原合成台账，整个临时目录由 finally 清理。
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { spawnSync } from 'child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = path.join(ROOT, 'src', 'tools', '_待确认.mjs');
const LIB = fs.mkdtempSync(path.join(os.tmpdir(), 'ctb-pending-' + process.pid + '-'));
const SRC = path.join(LIB, '_待确认.json');
const MUTANT = path.join(LIB, 'old-json-exit.mjs');
let pass = 0, fail = 0;
const A = (l, ok, x = '') => { ok ? (pass++, console.log('  [OK]  ' + l + (x ? '  → ' + x : ''))) : (fail++, console.log('  [FAIL] ' + l + (x ? '  → ' + x : ''))); };

const item = (id, extra) => ({
  id, student: '学生甲', subject: '数学', cardId: 'M0001', kind: '口径确认', askWho: '孩子',
  question: '第1题写着「2+3=5」，这是你的答案吗？', raisedAt: '2026-10-12',
  status: '已确认', answer: '这是合成回答。', resolvedAt: '2026-10-12',
  verdict: '对', disposition: '无需处置', ...extra,
});
const ORIG = Buffer.from(JSON.stringify({ seq: 2, items: [item('T001'), item('T002', { status: '已作废', verdict: '', disposition: '' })] }, null, 2) + '\n');
/* 每次都从本测试自建的基准开始，场景之间没有存量欠账可串进来。 */
function withLedger(mutate, fn) {
  try {
    const j = JSON.parse(ORIG.toString('utf8').replace(/^\uFEFF/, ''));
    mutate(j);
    fs.writeFileSync(SRC, JSON.stringify(j, null, 2), 'utf8');
    return fn();
  } finally {
    fs.writeFileSync(SRC, ORIG);          // 逐字节还原
  }
}
const run = (args, tool = TOOL) => {
  const r = spawnSync(process.execPath, [tool, ...args], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 64e6, timeout: 30000,
    env: { ...process.env, CTB_DATA: LIB, CTB_TEST_LIB: LIB },
  });
  if (r.error || r.status === null) throw new Error('CLI 未正常结束：' + (r.error || r.signal));
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
};

try {
  fs.writeFileSync(SRC, ORIG);
  const source = fs.readFileSync(TOOL, 'utf8');
  const exit = 'process.exit(gateFail ? 1 : 0);';
  if (source.split(exit).length !== 2) throw new Error('旧退出码变异锚点必须唯一');
  const oldSource = source.replace(exit, 'process.exit((opt.json ? pend.length : gateFail) ? 1 : 0);')
    .replace(/from '\.\/([^']+)'/g, (_, name) => "from '" + pathToFileURL(path.join(path.dirname(TOOL), name)).href + "'");
  fs.writeFileSync(MUTANT, oldSource, 'utf8');
  console.log('═══ BUG-02 门禁 --json 与人类模式退出码必须一致 ═══');

  /* 场景 1：无待确认、且闭环完整 ⇒ 两种模式都应 exit 0 */
  withLedger(() => {}, () => {
    const h = run(['门禁']), j = run(['门禁', '--json']);
    A('场景1 闭环完整：人类 exit 0', h.code === 0, '实测 ' + h.code);
    A('场景1 闭环完整：机器 exit 0', j.code === 0, '实测 ' + j.code);
    A('场景1 两种模式同码', h.code === j.code);
    const env = JSON.parse(j.out.trim());
    A('场景1 机器通道 ok=true', env.ok === true, 'ok=' + env.ok);
    A('场景1 真实已确认条目 closed=true，作废项不进欠账', env.doneTotal === 1 && env.doneItems[0].closed === true && env.noVerdict.length === 0 && env.noDisposition.length === 0);
  });

  /* 场景 2：待确认已清空、恰好一条「已确认」缺 verdict/disposition ⇒ 两种模式都必须 exit 1 */
  withLedger(j => {
    j.items[0].verdict = ''; j.items[0].disposition = '';
  }, () => {
    const h = run(['门禁']), j = run(['门禁', '--json']);
    console.log('    人类模式末行：' + h.out.trim().split(/\r?\n/).slice(-1)[0]);
    A('场景2 闭环缺口：人类 exit 1', h.code === 1, '实测 ' + h.code);
    A('场景2 闭环缺口：机器 exit 1（改前是 0 = 假绿灯）', j.code === 1, '实测 ' + j.code);
    A('★ 场景2 两种模式同码同判', h.code === j.code && h.code === 1);
    const env = JSON.parse(j.out.trim());
    A('场景2 机器通道 ok=false 且点名原因', env.ok === false && env.problems.some(p => /闭环未完成/.test(p)),
      JSON.stringify(env.problems));
    A('场景2 机器通道点名了具体条目', JSON.stringify(env.noVerdict) === '["T001"]', JSON.stringify(env.noVerdict));
    A('场景2 同一条目同时缺处置、closed=false', JSON.stringify(env.noDisposition) === '["T001"]' && env.doneItems[0].closed === false);
    const oldH = run(['门禁'], MUTANT), oldJ = run(['门禁', '--json'], MUTANT);
    A('【负向】真实 CLI 恢复旧退出逻辑后两种模式分叉', oldH.code === 1 && oldJ.code === 0);
    A('【负向】旧 JSON 虽然 ok=false 却 exit 0，能被同判判据抓住', JSON.parse(oldJ.out).ok === false && oldJ.code !== j.code);
  });

  /* 场景 3：仍有未确认项 ⇒ 两种模式都 exit 1（回归，防改坏原本就对的那条） */
  withLedger(j => {
    const t = j.items[0];
    t.status = '未确认'; t.answer = ''; t.resolvedAt = ''; t.verdict = ''; t.disposition = '';
  }, () => {
    const h = run(['门禁']), j = run(['门禁', '--json']);
    A('场景3 有待确认：人类 exit 1', h.code === 1, '实测 ' + h.code);
    A('场景3 有待确认：机器 exit 1', j.code === 1, '实测 ' + j.code);
    A('场景3 两种模式同码', h.code === j.code);
    const env = JSON.parse(j.out);
    A('场景3 实际未确认恰好一条，并以待确认原因阻断', env.open === 1 && env.ids.join(',') === 'T001' && env.problems.some(p => /待确认 1 条/.test(p)));
  });

  /* 分开缺判定/缺处置：不能让一次合并缺口掩盖任一半门禁失效。 */
  for (const field of ['verdict', 'disposition']) withLedger(j => {
    j.items[0][field] = '';
  }, () => {
    const h = run(['门禁']), j = run(['门禁', '--json']), env = JSON.parse(j.out);
    const ids = field === 'verdict' ? env.noVerdict : env.noDisposition;
    const other = field === 'verdict' ? env.noDisposition : env.noVerdict;
    A('仅缺 ' + field + '：两种模式同为 exit 1', h.code === 1 && j.code === 1);
    A('仅缺 ' + field + '：只点名对应缺口', ids.join(',') === 'T001' && other.length === 0 && env.doneItems[0].closed === false);
  });
  withLedger(j => { j.items.push({ ...j.items[0] }); }, () => {
    const h = run(['门禁']), j = run(['门禁', '--json']), env = JSON.parse(j.out);
    A('重号：无待确认和闭环缺口时，两种模式仍 exit 1', env.open === 0 && env.noVerdict.length === 0 && env.noDisposition.length === 0 && h.code === 1 && j.code === 1);
    A('重号：JSON 点名具体重号条目', env.ok === false && env.dupId.length === 1 && env.dupId[0].id === 'T001' && env.dupId[0].count === 2);
  });

  /* 收尾自证：所有场景均还原本测试的临时台账。 */
  const now = fs.readFileSync(SRC);
  A('收尾：临时合成台账已逐字节还原', now.equals(ORIG), now.length + 'B vs ' + ORIG.length + 'B');
} catch (e) {
  A('测试场景执行无异常', false, e.stack || String(e));
} finally {
  if (path.dirname(LIB) !== path.resolve(os.tmpdir()) || !path.basename(LIB).startsWith('ctb-pending-' + process.pid + '-')) throw new Error('拒绝清理非本测试临时目录：' + LIB);
  fs.rmSync(LIB, { recursive: true, force: true });
}
A('finally 已清除临时库与变异程序', !fs.existsSync(LIB));

console.log('\nRESULT=' + (fail ? 'FAIL' : 'PASS') + ' 断言=' + (pass + fail));
process.exit(fail ? 1 : 0);
