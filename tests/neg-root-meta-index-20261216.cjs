#!/usr/bin/env node
/* 2026-12-16 回归：库根元数据 `_索引.json` 不是学生册。
 *
 * 现场：`fixtures\库-最小\_索引.json` 与 `make-demo-lib.mjs` 写出的根索引是
 * `{schemaVersion, students, grades, subjectDirs}`（库级名册），没有 `student/items/subjects`。
 * `_题库发现.mjs::indexFiles` 把它也当学生册返回 ⇒ `_标记复习.mjs` 的严格索引校验在
 * 「组卷准入」通道抛「安全读 结构异常」⇒ `生成状态.mjs` 整体失败、`make-demo-lib.mjs`
 * 无法生成演示库。修复：只跳过**起始目录**里该元数据形态；真正的根学生册（带 `student`
 * 或 `items`/`subjects`）照常返回；损坏/未知形状不猜测跳过，交给严格读取响亮报错。
 *
 * 零库依赖：只读仓内源码 + 临时目录自建夹具；不写仓库、不碰真实数据。
 */
'use strict';
const fs = require('fs'), path = require('path'), os = require('os');
const { pathToFileURL } = require('url');
const { spawnSync } = require('child_process');
const E = require('./_测试环境.cjs');
const ROOT = path.resolve(__dirname, '..');
const DISCOVERY = pathToFileURL(path.join(ROOT, 'src/tools/_题库发现.mjs')).href;
let total = 0, failed = 0;
function A(name, ok, detail) {
  total++; if (!ok) failed++;
  console.log((ok ? '[OK]   ' : '[FAIL] ') + name + (!ok && detail !== undefined ? '  → ' + detail : ''));
}
const rel = (base, files) => files.map(f => path.relative(base, f).split(path.sep).join('/')).sort();
const write = (p, obj) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(obj), 'utf8'); };

(async () => {
  const M = await import(DISCOVERY);
  const base = E.allocTempDir('gn-rootmeta-');
  const meta = { schemaVersion: 1, students: ['学生A'], grades: ['九年级'], subjectDirs: { '九年级/数学': '数学' } };
  const root = path.join(base, 'meta');
  write(path.join(root, '_索引.json'), meta);
  write(path.join(root, '九年级', '_索引.json'), { student: '学生A', grade: '九年级', subjects: { 数学: { items: [{ id: 'S0001' }] } } });
  write(path.join(root, '学生甲', '_索引.json'), { student: '学生甲', items: [] });
  let got = rel(root, M.indexFiles(root));
  A('库根元数据 `_索引.json`（students 数组、无 student）被跳过', !got.includes('_索引.json'), JSON.stringify(got));
  A('学生目录索引与年级索引仍全部发现', got.includes('九年级/_索引.json') && got.includes('学生甲/_索引.json'), JSON.stringify(got));

  const studentRoot = path.join(base, 'student-root');
  write(path.join(studentRoot, '_索引.json'), { student: '学生乙', subject: '数学', items: [{ id: 'M1' }] });
  got = rel(studentRoot, M.indexFiles(studentRoot));
  A('真正的根学生册（带 student/items）不被误跳过', got.includes('_索引.json'), JSON.stringify(got));

  const nested = path.join(base, 'nested');
  write(path.join(nested, '学生丙', '_索引.json'), meta);
  got = rel(nested, M.indexFiles(nested));
  A('元数据形状只认起始目录：学生目录里同形状文件仍交给严格读取（不静默丢）', got.includes('学生丙/_索引.json'), JSON.stringify(got));

  const broken = path.join(base, 'broken');
  fs.mkdirSync(broken, { recursive: true });
  fs.writeFileSync(path.join(broken, '_索引.json'), '{broken', 'utf8');
  got = rel(broken, M.indexFiles(broken));
  A('损坏的根索引不被猜测跳过（下游会响亮报错，不静默当没有）', got.includes('_索引.json'), JSON.stringify(got));

  /* 真工具链回归：复制最小夹具，跑真生成器必须成功并产出 1 学生 / 2 卡 / fsrsShadow 可用。 */
  const mini = path.join(base, 'mini');
  fs.cpSync(path.join(ROOT, 'fixtures/库-最小'), mini, { recursive: true });
  const gen = spawnSync(process.execPath, [path.join(ROOT, 'src/tools/生成状态.mjs'), '--data', mini, '--quiet'], {
    cwd: ROOT, env: { ...process.env, CTB_DATA: mini }, encoding: 'utf8', timeout: 120000,
  });
  A('真生成器在最小夹具（含根元数据 `_索引.json`）上退出 0', gen.status === 0, (gen.stderr || '').slice(-240));
  let st = null;
  try { st = JSON.parse(fs.readFileSync(path.join(mini, '_状态.json'), 'utf8')); } catch { }
  const miniCards = st ? st.data.reduce((n, s) => n + (s.subjects || []).reduce((m, x) => m + (x.items || []).length, 0), 0) : -1;
  A('最小夹具生成结果 = 学生A / 2 卡，且 fsrsShadow.ok=true（旧索引形状不再使影子失败）',
    !!st && st.data.length === 1 && st.data[0].name === '学生A' && miniCards === 2 && st.fsrsShadow && st.fsrsShadow.ok === true,
    st ? ('students=' + st.data.map(s => s.name).join(',') + ' cards=' + miniCards + ' fsrs=' + (st.fsrsShadow && st.fsrsShadow.ok)) : 'no state');

  /* 演示库生成脚本整链：根元数据是它写出来的，成功时 2 学生/18 卡/影子可算。 */
  const demo = path.join(base, 'demo');
  const mk = spawnSync(process.execPath, [path.join(ROOT, 'scripts/make-demo-lib.mjs'), '--out', demo], {
    cwd: ROOT, encoding: 'utf8', timeout: 120000,
  });
  let ds = null;
  try { ds = JSON.parse(fs.readFileSync(path.join(demo, '_状态.json'), 'utf8')); } catch { }
  const demoCards = ds ? ds.data.reduce((n, s) => n + (s.subjects || []).reduce((m, x) => m + (x.items || []).length, 0), 0) : -1;
  A('make-demo-lib.mjs 实跑退出 0，产出 2 学生 / 18 卡，fsrsShadow.ok=true 且评估样本 >0',
    mk.status === 0 && !!ds && ds.data.length === 2 && demoCards === 18 && ds.fsrsShadow && ds.fsrsShadow.ok === true && ds.fsrsShadow.summary.evaluatedCount > 0,
    mk.status !== 0 ? (mk.stderr || mk.stdout || '').slice(-240) : JSON.stringify(ds && ds.fsrsShadow && ds.fsrsShadow.summary));

  /* 阴性自证：把起始目录元数据跳过判据改成恒假（旧行为）→ 根元数据会被当学生册返回。 */
  const src = fs.readFileSync(path.join(ROOT, 'src/tools/_题库发现.mjs'), 'utf8');
  const mutated = src.replace('function isRootMetadataIndex(file) {', 'function isRootMetadataIndex(file) { return false;');
  if (mutated === src) throw new Error('阴性变异锚点失效');
  const mdir = path.join(base, 'mut');
  fs.mkdirSync(mdir, { recursive: true });
  fs.writeFileSync(path.join(mdir, '_题库发现.mjs'), mutated, 'utf8');
  const Old = await import(pathToFileURL(path.join(mdir, '_题库发现.mjs')).href);
  got = rel(root, Old.indexFiles(root));
  A('阴性自证：旧行为会把根元数据当学生册返回（⇒ 触发下游严格读取失败）', got.includes('_索引.json'), JSON.stringify(got));

  console.log('\nRESULT=' + (failed ? 'FAIL(' + failed + ')' : 'PASS') + ' 断言=' + total);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e && e.stack || e); process.exit(1); });
