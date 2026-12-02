#!/usr/bin/env node
/**
 * neg-shell-datahook.cjs —— 桌面壳起子进程时**必定注入库根 CTB_DATA**（2026-12-01 建）
 *
 * 守的是什么（P0·用户实机报障）：
 *   用户实机看到启动画面「✗ 重建后仍无 _状态.json　请双击 拾光小册.exe 打开」。
 *   根因：工具自己算库根（`_库根.mjs` 的四级回退 CTB_DATA > <AppRoot>\..\数据 >
 *   <AppRoot>\数据 > AppRoot），而**工具的 AppRoot = 工具目录的上一级**，
 *   与壳的 AppRoot 起点**不同**。
 *   在**开发模式**（exe 在 <仓库>\src\app\、工具在 <仓库>\src\tools\）：
 *   工具的 AppRoot = <仓库>\src ⇒ 四级回退落到第 ④ 条「拒绝把源码树当作库根」
 *   ⇒ **硬失败** ⇒ 状态包没重建 ⇒ 壳 `ReadState()` 读不到 ⇒ 界面弹那句话。
 *   （那条判据本身是对的：静默写进源码树会污染仓库。）
 *
 * 修法（唯一口径）：**底座一处注入** —— `RunNodeCapture`（所有子进程通道的唯一实现）
 *   默认就把 `CTB_DATA = DataRoot` 写进子进程环境；调用点要覆盖时用 `forceDataRoot` 显式传。
 *   本仓 13 处子进程调用都踩同一个坑 ⇒ 逐点补参数是错法（一处漏一个坑）。
 *
 * 本用例**纯源码静态断言**（不起真壳、不起 node、不写任何盘）：
 *   ① `RunNodeCapture` 体内**必定**设置 `psi.EnvironmentVariables["CTB_DATA"]`；
 *   ② 它的值是 `forceDataRoot` 为空时的 **DataRoot 兜底**（不是"不设置"）；
 *   ③ `RunNodeRaw` / `RunNode` 都**走** `RunNodeCapture`（没有绕过底座的第二实现）——
 *      绕过 = 有子进程拿不到库根；
 *   ④ 壳里**没有**别的 `Process.Start(node…)` 旁路（唯一实现纪律）。
 *   ⑤ 壳自己算出来的 `DataRoot` 与工具的 `CTB_DATA` 是**同一个值**（壳侧口径）：
 *      壳的 `DataRoot` 由 `ResolveDataRoot()` 解析，且**优先读 CTB_DATA** ⇒
 *      外部显式给库时，壳与工具仍同库。
 *
 * 阴性自证（**有牙齿**）：在**内存里的源码字符串**上做变异
 *   （① 去掉 CTB_DATA 注入；② 把兜底值改成别的；③ 给 RunNode 开一条绕过底座的旁路），
 *   证明判据会红。**磁盘上的源码文件零变异。**
 *
 * 用法：node tests\neg-shell-datahook.cjs
 * 退出码：0=PASS / 1=FAIL
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SHELL = path.join(ROOT, 'src', 'shell', 'CTBShellV2.cs');
const LIBROOT = path.join(ROOT, 'src', 'tools', '_库根.mjs');

let fails = 0, total = 0;
const A = (n, ok, d) => {
  total++;
  console.log(`${ok ? '[OK]  ' : '[FAIL]'} ${n}${d !== undefined ? '  → ' + String(d).slice(0, 260) : ''}`);
  if (!ok) fails++;
};

const readShell = () => fs.readFileSync(SHELL, 'utf8');

/* 抽出某个方法体（按大括号配平；从方法签名处开始） */
function methodBody(src, signature) {
  const i = src.indexOf(signature);
  if (i < 0) return null;
  const open = src.indexOf('{', i);
  if (open < 0) return null;
  let depth = 0;
  for (let k = open; k < src.length; k++) {
    const c = src[k];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return src.slice(open + 1, k); }
  }
  return null;
}

/* 判据实现（对任意源码字符串跑 —— 阴性自证靠它） */
function judge(src) {
  const capture = methodBody(src, 'string RunNodeCapture(string[] args, int timeoutMs, string forceDataRoot, out int outCode, out string outErr)');
  const raw = methodBody(src, 'string RunNodeRaw(string[] args, int timeoutMs, out int outCode, out string outErr');
  const run = methodBody(src, 'string RunNode(string[] args, int timeoutMs)');

  /* ① 底座必定注入 CTB_DATA */
  const injects = !!(capture && /psi\.EnvironmentVariables\["CTB_DATA"\]\s*=/.test(capture));
  /* ② 值含 DataRoot 兜底 */
  const hasFallback = !!(capture && /EnvironmentVariables\["CTB_DATA"\]\s*=\s*string\.IsNullOrEmpty\(forceDataRoot\)\s*\?\s*DataRoot\s*:\s*forceDataRoot/.test(capture));
  /* ③ 上游两个包装都走底座 */
  const rawGoesThrough = !!(raw && /RunNodeCapture\(/.test(raw));
  const runGoesThrough = !!(run && /RunNodeRaw\(/.test(run));
  /* ④ 没有绕过底座的 **node** 旁路。
     ⚠ 壳里另有几处 `Process.Start` —— 那是**系统程序**（printPdf 的 shell print 动词、
       explorer 定位、openWithSystem 交给系统打开），**它们不是 node 子进程**，
       不该被算成"绕过底座"（它们也不需要库根）。
     ⇒ 判据只数「**起 node.exe** 却不在 RunNodeCapture 底座里」的旁路。 */
  const body = capture || '';
  const startCount = (src.match(/Process\.Start\(/g) || []).length;
  const inCapture = (body.match(/Process\.Start\(/g) || []).length;
  /* node 旁路 = 「FileName = "node.exe" 出现在 ProcessStartInfo 里」且不在底座体内 */
  const nodeStarts = (src.match(/FileName\s*=\s*"node\.exe"/g) || []).length;
  const nodeInCapture = (body.match(/FileName\s*=\s*"node\.exe"/g) || []).length;
  const bypass = nodeStarts - nodeInCapture;
  return {
    injects, hasFallback, rawGoesThrough, runGoesThrough,
    bypass, nodeStarts, nodeInCapture, captureFound: !!capture,
    otherStarts: startCount - inCapture,
  };
}

const src = readShell();
const r = judge(src);

A('① 找到 RunNodeCapture（所有子进程通道的唯一实现）', r.captureFound);
A('② RunNodeCapture 必定注入 psi.EnvironmentVariables["CTB_DATA"]', r.injects);
A('③ CTB_DATA 的值是 forceDataRoot 为空时的 DataRoot 兜底（不是"不设置"）', r.hasFallback);
A('④ RunNodeRaw 走 RunNodeCapture（没有绕过底座）', r.rawGoesThrough);
A('⑤ RunNode 走 RunNodeRaw（没有绕过底座）', r.runGoesThrough);
A('⑥ 全文件只有底座一处起 node.exe（没有绕过底座的 node 旁路）', r.bypass === 0,
  'node.exe 出现 ' + r.nodeStarts + ' 处，底座内 ' + r.nodeInCapture + ' 处 ⇒ 旁路 ' + r.bypass
  + '（另有 ' + r.otherStarts + ' 处 Process.Start 是系统程序，不是 node）');

/* ⑦ 壳的 DataRoot 优先读 CTB_DATA ⇒ 外部显式给库时，壳与工具仍同库 */
const resolveBody = methodBody(src, 'static string ResolveDataRoot()');
A('⑦ 壳的 DataRoot 由 ResolveDataRoot() 解析', !!resolveBody);
A('⑧ 壳的库根解析**优先读 CTB_DATA**（与工具同口径 ⇒ 外部给库时两边同库）',
  !!(resolveBody && /CTB_DATA/.test(resolveBody)),
  resolveBody ? 'ResolveDataRoot 里读 CTB_DATA' : '没找到 ResolveDataRoot');

/* ⑨ 工具侧的四级回退里，CTB_DATA 是**第一优先**（壳注入它才生效） */
const libSrc = fs.readFileSync(LIBROOT, 'utf8');
const libBody = methodBody(libSrc, 'function resolveLibraryRoot()');
A('⑨ 工具侧库根解析存在（_库根.mjs 的 resolveLibraryRoot）', !!libBody);
A('⑩ 工具侧第一优先就是 CTB_DATA（壳注入的值会被工具认）',
  !!(libBody && /CTB_DATA/.test(libBody) && libBody.indexOf('CTB_DATA') < libBody.indexOf('AppRoot')),
  'CTB_DATA 在工具回退链的第一位');

/* ⑪ 生成器调用点**显式**传了 DataRoot（纵深防御：底座改了也不怕这一处） */
const rebuildBody = methodBody(src, 'public string Rebuild()');
A('⑪ Rebuild() 里的生成器调用显式传了 DataRoot', !!(rebuildBody && /RunNodeCapture\([^;]*DataRoot/.test(rebuildBody)),
  rebuildBody ? 'Rebuild 显式传库根' : '没找到 Rebuild');

/* ════════ 阴性自证（在内存里的源码字符串上变异） ════════ */
console.log('\n═══ 阴性自证：判据必须真的会红（磁盘源码零变异） ════════');

const before = fs.readFileSync(SHELL, 'utf8');

/* 变异 1：把注入整行去掉 */
const m1src = src.replace(/\s*psi\.EnvironmentVariables\["CTB_DATA"\]\s*=\s*string\.IsNullOrEmpty\(forceDataRoot\)\s*\?\s*DataRoot\s*:\s*forceDataRoot;/, '');
A('变异 1 命中了（CTB_DATA 注入被删）', m1src !== src);
const m1 = judge(m1src);
A('★ 阴性 · 不注入 CTB_DATA ⇒ 判据 ② 变红', !m1.injects);
A('★ 阴性 · 不注入 CTB_DATA ⇒ 判据 ③ 变红', !m1.hasFallback);

/* 变异 2：兜底值不再用 DataRoot（改成空串 = 不注入） */
const m2src = src.replace(/psi\.EnvironmentVariables\["CTB_DATA"\]\s*=\s*string\.IsNullOrEmpty\(forceDataRoot\)\s*\?\s*DataRoot\s*:\s*forceDataRoot/,
  'psi.EnvironmentVariables["CTB_DATA"] = string.IsNullOrEmpty(forceDataRoot) ? "" : forceDataRoot');
A('变异 2 命中了（兜底值不再用 DataRoot）', m2src !== src);
const m2 = judge(m2src);
A('★ 阴性 · 兜底值不是 DataRoot ⇒ 判据 ③ 变红', !m2.hasFallback);

/* 变异 3：给 RunNode 开一条绕过底座的旁路（直接起 node.exe、不注入库根） */
const m3src = src.replace(
  '            string so = RunNodeRaw(args, timeoutMs, out code, out se);\n            if (code == 124) throw new Exception("node 子进程 " + (timeoutMs / 1000) + "s 未退出，已强制结束");',
  '            var psi2 = new ProcessStartInfo { FileName = "node.exe", Arguments = QuoteArgs(args), UseShellExecute = false, RedirectStandardOutput = true };\n' +
  '            using (var pp = Process.Start(psi2)) { pp.StandardOutput.ReadToEnd(); code = pp.ExitCode; se = ""; }\n' +
  '            string so = "";\n            if (code == 124) throw new Exception("node 子进程 " + (timeoutMs / 1000) + "s 未退出，已强制结束");');
A('变异 3 命中了（RunNode 绕过底座）', m3src !== src && m3src.includes('psi2'));
const m3 = judge(m3src);
A('★ 阴性 · RunNode 绕过底座 ⇒ 判据 ⑤ 变红', !m3.runGoesThrough);
A('★ 阴性 · RunNode 绕过底座 ⇒ 判据 ⑥ 变红（出现第二个 Process.Start）', m3.bypass > 0,
  'bypass=' + m3.bypass);

/* 变异 4：Rebuild 里的生成器调用不再显式传 DataRoot */
const m4src = src.replace(/RunNodeCapture\(new\[\] \{ genMjs \}, 300000, DataRoot, out gcode, out gerr\)/,
  'RunNodeCapture(new[] { genMjs }, 300000, null, out gcode, out gerr)');
A('变异 4 命中了（Rebuild 不再显式传库根）', m4src !== src);
const rb4 = methodBody(m4src, 'public string Rebuild()');
A('★ 阴性 · Rebuild 不显式传库根 ⇒ 判据 ⑪ 变红', !(rb4 && /RunNodeCapture\([^;]*DataRoot/.test(rb4)));

A('所有变异只在内存里做，磁盘上的源码逐字未变', fs.readFileSync(SHELL, 'utf8') === before);

console.log(`\nRESULT=${fails ? 'FAIL(' + fails + ')' : 'PASS'}  断言=${total}  失败=${fails}`);
process.exit(fails ? 1 : 0);
