/**
 * 拾光小册 · 开发壳所有权登记（唯一实现）
 *
 * 测试壳与正式程序使用同一个镜像名，不能用 `taskkill /IM` 猜测归属。
 * 登记绑定临时合成库、exe 路径、启动时间、测试轮次及 CDP 端口；关闭前
 * 再核对 PID、进程树和监听端口，任何证据不一致都 fail-closed。
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const DEFAULT_PORT = 9223;
const RUN_ENV = 'GN_DEV_RUN';
const CONTROLLER_ENV = 'GN_DEV_CONTROLLER_PID';
const EXE_NAME = '拾光小册.exe';

function devShellRegistryPath() {
  const tmp = process.env.TEMP || process.env.TMP || process.env.TMPDIR || 'C:\\Windows\\Temp';
  return path.join(tmp, 'gn-dev-shell.json');
}

function normalizePath(p) {
  if (!p) return '';
  try { return fs.realpathSync.native(String(p)).toLowerCase(); } catch { return path.resolve(String(p)).toLowerCase(); }
}

function tempRoot() { return normalizePath(os.tmpdir()); }

function isUnder(root, child) {
  const r = normalizePath(root), c = normalizePath(child);
  if (!r || !c || r === c) return false;
  const rel = path.relative(r, c);
  return !!rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

/** 测试库只能来自临时目录；用户运行区不是测试输入。 */
function isTestLibrary(libDir) {
  const dir = normalizePath(libDir);
  return isUnder(tempRoot(), dir) && fs.existsSync(dir);
}

function isFrozenLibrary(p) {
  return /(^|[\\/])错题本[^\\/]*([\\/]|$)|[\\/]GlimmerNote[\\/]数据([\\/]|$)/i.test(String(p || ''));
}

function beginDevRun(libDir) {
  if (!isTestLibrary(libDir)) throw new Error('开发壳只允许使用 %TEMP% 下的合成测试库，拒绝运行区或用户数据：' + String(libDir));
  const requestedData = process.env.CTB_DATA;
  if (requestedData && normalizePath(requestedData) !== normalizePath(libDir)) {
    throw new Error('开发壳拒绝 CTB_DATA 与合成测试库不一致：' + String(requestedData));
  }
  const token = process.env[RUN_ENV] || crypto.randomBytes(12).toString('hex');
  const controllerPid = Number(process.env[CONTROLLER_ENV]) > 0
    ? Number(process.env[CONTROLLER_ENV]) : process.pid;
  process.env[RUN_ENV] = token;
  process.env[CONTROLLER_ENV] = String(controllerPid);
  process.env.GN_DEV_LIB = normalizePath(libDir);
  process.env.CTB_DATA = path.resolve(String(libDir));
  return { token, controllerPid, lib: normalizePath(libDir) };
}

function currentControllerPid() {
  const n = Number(process.env[CONTROLLER_ENV]);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function runPowerShell(script, timeoutMs = 10000) {
  /* PowerShell 5.1 的管道输出按控制台码页编码；进程名/路径含中文时 UTF-8 解码会变成
     乱码，导致所有权核对永远「映像名不一致」。显式把成功流与输出编码锁到 UTF-8。 */
  const utf8 = '[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false);$OutputEncoding=[Console]::OutputEncoding;';
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', utf8 + script], {
    encoding: 'utf8', timeout: timeoutMs, windowsHide: true,
  });
  if (r.error || r.status !== 0) return null;
  try { return JSON.parse(String(r.stdout || '').trim()); } catch { return null; }
}

/** 读取 PID 的映像、父 PID 和 .NET ProcessStartTime ticks；PID 复用按精确实例时间挡住。 */
function inspectProcess(pid) {
  const n = Number(pid);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  const script = [
    '$ErrorActionPreference="SilentlyContinue"',
    '$p=Get-CimInstance Win32_Process -Filter "ProcessId=' + n + '"',
    'if($null -eq $p){exit 3}',
    '$proc=[System.Diagnostics.Process]::GetProcessById([int]$p.ProcessId)',
    '$ticks=[string]$proc.StartTime.ToUniversalTime().Ticks',
    '$proc.Dispose()',
    '[pscustomobject]@{pid=[int]$p.ProcessId;parentPid=[int]$p.ParentProcessId;name=[string]$p.Name;exePath=[string]$p.ExecutablePath;commandLine=[string]$p.CommandLine;startTimeTicks=$ticks}|ConvertTo-Json -Compress',
  ].join(';');
  return runPowerShell(script);
}

function listShellProcesses() {
  const script = [
    '$ErrorActionPreference="SilentlyContinue"',
    '$p=@(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq "拾光小册.exe" })',
    'if($p.Count -eq 0){\'[]\';exit 0}',
    '$p|ForEach-Object{$proc=[System.Diagnostics.Process]::GetProcessById([int]$_.ProcessId);$ticks=[string]$proc.StartTime.ToUniversalTime().Ticks;$proc.Dispose();[pscustomobject]@{pid=[int]$_.ProcessId;parentPid=[int]$_.ParentProcessId;name=[string]$_.Name;exePath=[string]$_.ExecutablePath;commandLine=[string]$_.CommandLine;startTimeTicks=$ticks}}|ConvertTo-Json -Compress',
  ].join(';');
  const v = runPowerShell(script);
  if (!v) throw new Error('无法可靠枚举拾光小册进程；拒绝假定 shell-free');
  return Array.isArray(v) ? v : [v];
}

/** netstat 取监听 PID；无法读取时不能安全关闭任何进程。 */
function portOwners(port = DEFAULT_PORT) {
  const r = spawnSync('netstat.exe', ['-ano', '-p', 'tcp'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  if (r.error || r.status !== 0) return { known: false, pids: [] };
  const pids = new Set();
  for (const line of String(r.stdout || '').split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 5 || cols[0].toUpperCase() !== 'TCP' || cols[3].toUpperCase() !== 'LISTENING') continue;
    const m = cols[1].match(/:(\d+)$/);
    if (m && Number(m[1]) === Number(port) && /^\d+$/.test(cols[4])) pids.add(Number(cols[4]));
  }
  return { known: true, pids: [...pids] };
}

function pidAlive(pid) {
  if (!Number.isFinite(Number(pid)) || Number(pid) <= 0) return false;
  const r = spawnSync('tasklist', ['/FI', 'PID eq ' + Number(pid), '/NH', '/FO', 'CSV'], { encoding: 'buffer', windowsHide: true });
  if (r.error || r.status == null || r.status !== 0) return null;
  const txt = Buffer.isBuffer(r.stdout) ? r.stdout.toString('latin1') : String(r.stdout || '');
  /* 无匹配时 tasklist 输出的是本地化提示（本机为 GBK），不能靠英文字面判断。
     只认「首列映像名、次列 PID」的 CSV 数据行；没有本 PID 数据行且退出码 0 ⇒ 进程不在。 */
  for (const line of txt.split(/\r?\n/)) {
    const m = line.match(/^"([^"]*)","(\d+)"/);
    if (m && Number(m[2]) === Number(pid)) return true;
  }
  return false;
}

function sameProcessInstance(a, b) {
  const left = String(a == null ? '' : a), right = String(b == null ? '' : b);
  return /^\d+$/.test(left) && /^\d+$/.test(right) && left === right;
}

/** 纯判据，供合成回归验证 PID 复用、路径漂移和库串用都会拒绝。 */
function validateProcessOwnership(record, snapshot, opts = {}) {
  const fail = reason => ({ ok: false, reason });
  if (!record || !snapshot) return fail('缺少登记或进程快照');
  if (Number(record.pid) !== Number(snapshot.pid)) return fail('PID 不一致');
  if (String(snapshot.name || '').toLowerCase() !== EXE_NAME.toLowerCase()) return fail('映像名不一致');
  const expectedExe = opts.exePath || record.exePath;
  if (!expectedExe || normalizePath(expectedExe) !== normalizePath(snapshot.exePath)) return fail('映像路径不一致');
  if (!sameProcessInstance(record.startTimeTicks, snapshot.startTimeTicks)) return fail('精确进程启动时间不一致（PID 可能已复用）');
  if (!isTestLibrary(record.lib)) return fail('库根不是受控临时合成库');
  if (opts.libDir && normalizePath(opts.libDir) !== normalizePath(record.lib)) return fail('库根归属不一致');
  if (!record.runToken) return fail('缺少测试轮次标记');
  if (!opts.runToken || String(opts.runToken) !== String(record.runToken)) return fail('缺少或不匹配的当前测试轮次标记');
  return { ok: true, reason: '' };
}

function processInTree(pid, rootPid, maxDepth = 12, inspect = inspectProcess) {
  let cur = Number(pid), root = Number(rootPid);
  for (let i = 0; i < maxDepth && cur > 0; i++) {
    if (cur === root) return true;
    const p = inspect(cur);
    if (!p || Number(p.parentPid) === cur) return false;
    cur = Number(p.parentPid);
  }
  return false;
}

function portBelongsTo(record, owners, inspect = inspectProcess) {
  return !!(owners && owners.known && owners.pids.every(pid => processInTree(pid, record.pid, 12, inspect)));
}

function readDevShell() {
  try {
    const p = devShellRegistryPath();
    if (!fs.existsSync(p)) return null;
    const j = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
    return j && Number.isFinite(Number(j.pid)) ? j : null;
  } catch { return null; }
}

function writeRegistry(record) {
  const p = devShellRegistryPath(), tmp = p + '.' + process.pid + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
  if (fs.existsSync(p)) throw new Error('开发壳登记已存在，必须先安全认领或清除陈旧登记');
  let created = false;
  try {
    fs.writeFileSync(tmp, JSON.stringify(record, null, 1) + '\n', { encoding: 'utf8', flag: 'wx' });
    created = true;
    fs.renameSync(tmp, p);
  } catch (e) {
    if (created) { try { fs.unlinkSync(tmp); } catch { } }
    throw e;
  }
}

function rememberDevShell(pid, libDir, meta = {}) {
  try {
    const run = beginDevRun(libDir);
    const expectedExe = meta.exePath || path.join(__dirname, '..', 'src', 'app', EXE_NAME);
    const t0 = Date.now();
    let snapshot = null;
    while (Date.now() - t0 < 8000 && !snapshot) { snapshot = inspectProcess(pid); if (!snapshot) { const until = Date.now() + 200; while (Date.now() < until) { } } }
    const record = {
      pid: Number(pid), lib: normalizePath(libDir), exePath: normalizePath(expectedExe),
      startTimeTicks: snapshot && String(snapshot.startTimeTicks || ''), parentPid: snapshot && Number(snapshot.parentPid),
      controllerPid: Number(meta.controllerPid || run.controllerPid), runToken: String(meta.runToken || run.token),
      port: Number(meta.port || DEFAULT_PORT), at: new Date().toISOString(),
    };
    const check = validateProcessOwnership(record, snapshot, { exePath: expectedExe, libDir, runToken: record.runToken });
    if (!check.ok) return null;
    writeRegistry(record);
    return record;
  } catch { return null; }
}

function forgetDevShell() { try { fs.unlinkSync(devShellRegistryPath()); } catch { } }

function waitGone(pid, timeoutMs = 15000, port = DEFAULT_PORT) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const alive = pidAlive(pid), owners = portOwners(port);
    if (alive === false && owners.known && owners.pids.length === 0) return true;
    const until = Date.now() + 200; while (Date.now() < until) { }
  }
  const owners = portOwners(port);
  return pidAlive(pid) === false && owners.known && owners.pids.length === 0;
}

/** 以同一个 Windows Process 句柄复核并关闭壳，避免「先查 PID、后按 PID 命令」的复用竞态。 */
function closeVerifiedShell(record) {
  const pid = Number(record && record.pid), startTimeTicks = String(record && record.startTimeTicks || '');
  if (!Number.isSafeInteger(pid) || pid <= 0 || !/^\d+$/.test(startTimeTicks) || !record.exePath) return false;
  const payload = Buffer.from(JSON.stringify({ pid, exePath: String(record.exePath), startTimeTicks }), 'utf8').toString('base64');
  const script = [
    "$ErrorActionPreference='Stop'",
    "$x=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + payload + "'))|ConvertFrom-Json",
    '$p=[System.Diagnostics.Process]::GetProcessById([int]$x.pid)',
    "$actual=[System.IO.Path]::GetFullPath($p.MainModule.FileName).TrimEnd('\\').ToLowerInvariant()",
    "$expected=[System.IO.Path]::GetFullPath([string]$x.exePath).TrimEnd('\\').ToLowerInvariant()",
    '$startedTicks=[string]$p.StartTime.ToUniversalTime().Ticks',
    "if(($p.ProcessName + '.exe') -ne '拾光小册.exe' -or $actual -ne $expected -or $startedTicks -cne [string]$x.startTimeTicks){$p.Dispose();exit 4}",
    '$p.Kill(); $p.Dispose(); exit 0',
  ].join(';');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true, timeout: 10000,
  });
  return !r.error && r.status === 0;
}

function shellFreeStatus(shells, owners) {
  if (!Array.isArray(shells)) return { ok: false, reason: '无法读取拾光小册进程列表' };
  if (shells.length) return { ok: false, reason: '拾光小册进程仍在运行（包括无调试端口的实例）' };
  if (!owners || owners.known !== true) return { ok: false, reason: '无法核对调试端口所有者' };
  if (!Array.isArray(owners.pids) || owners.pids.length) return { ok: false, reason: '调试端口仍被占用' };
  return { ok: true, reason: '' };
}

function claimExclusiveShell(opts = {}) {
  const readRegistry = opts.readRegistry || readDevShell;
  const isAlive = opts.pidAlive || pidAlive;
  const inspect = opts.inspectProcess || inspectProcess;
  const getPortOwners = opts.portOwners || portOwners;
  const ownsPort = opts.portBelongsTo || ((record, owners) => portBelongsTo(record, owners, inspect));
  const forget = opts.forgetDevShell || forgetDevShell;
  const activeController = opts.controllerPid === undefined ? currentControllerPid() : Number(opts.controllerPid);
  const reg = readRegistry();
  if (!reg) return { closed: false, blocked: false, pid: null, note: '没有登记的开发壳（不杀任何进程）' };
  const port = Number(reg.port || opts.port || DEFAULT_PORT);
  const shellState = isAlive(reg.pid);
  if (shellState === false) {
    const owners = getPortOwners(port);
    if (!owners.known) return { closed: false, blocked: true, stale: true, pid: Number(reg.pid), note: '陈旧壳登记但无法核对调试端口（登记保留）' };
    if (owners.pids.length) return { closed: false, blocked: true, stale: true, pid: Number(reg.pid), note: '登记进程已退出但调试端口仍被占用（登记保留）' };
    forget();
    return { closed: false, blocked: false, stale: true, pid: Number(reg.pid), note: '已清除进程已退出且调试端口空闲的陈旧登记' };
  }
  if (shellState !== true) return { closed: false, blocked: true, pid: Number(reg.pid), note: '无法确认登记壳 PID 存活状态（不做接管）' };
  const controllerState = reg.controllerPid ? isAlive(reg.controllerPid) : false;
  if (reg.controllerPid && controllerState !== false && Number(reg.controllerPid) !== activeController) {
    return { closed: false, blocked: true, pid: Number(reg.pid), note: '另一轮测试仍在使用登记壳（不杀任何进程）' };
  }
  const activeRunToken = opts.runToken === undefined ? process.env[RUN_ENV] : opts.runToken;
  const check = validateProcessOwnership(reg, inspect(reg.pid), {
    exePath: opts.exePath || reg.exePath, libDir: opts.libDir, runToken: activeRunToken,
  });
  if (!check.ok) return { closed: false, blocked: true, pid: Number(reg.pid), note: '拒绝接管登记壳：' + check.reason };
  const owners = getPortOwners(port);
  if (!owners.known) return { closed: false, blocked: true, pid: Number(reg.pid), note: '无法核对调试端口所有者（不杀任何进程）' };
  if (!ownsPort(reg, owners)) return { closed: false, blocked: true, pid: Number(reg.pid), note: '调试端口被未知进程占用或无法核对（不杀任何进程）' };
  let closeOk;
  if (typeof opts.closeProcess === 'function') { opts.closeProcess(Number(reg.pid)); closeOk = true; }
  else closeOk = closeVerifiedShell(reg);
  if (!closeOk) return { closed: false, blocked: true, pid: Number(reg.pid), note: '关闭前精确实例复核未通过（不关闭、不清理登记）' };
  const gone = typeof opts.waitGone === 'function'
    ? opts.waitGone(Number(reg.pid), opts.timeoutMs || 15000, port)
    : waitGone(reg.pid, opts.timeoutMs || 15000, port);
  if (gone) {
    forget();
    return { closed: true, blocked: false, pid: Number(reg.pid), note: '已关闭登记在册且身份核对一致的开发壳 pid=' + reg.pid };
  }
  return { closed: false, blocked: true, pid: Number(reg.pid), note: '登记壳未完全退出或调试端口未释放（现场保留）' };
}

function assertShellFree(opts = {}) {
  const list = opts.listShellProcesses || listShellProcesses;
  const getPortOwners = opts.portOwners || portOwners;
  const shells = list();
  const owners = getPortOwners(Number(opts.port || DEFAULT_PORT));
  const check = shellFreeStatus(shells, owners);
  if (!check.ok) throw new Error(check.reason + (shells && shells.length ? '：' + shells.map(p => p.pid).join(',') : ''));
  return true;
}

function assertOwnedDevPort(libDir, opts = {}) {
  const readRegistry = opts.readDevShell || readDevShell;
  const reg = readRegistry();
  if (!reg) throw new Error('没有登记的开发壳');
  const inspect = opts.inspectProcess || inspectProcess;
  const getPortOwners = opts.portOwners || portOwners;
  const check = validateProcessOwnership(reg, inspect(reg.pid), {
    exePath: opts.exePath || reg.exePath, libDir,
    runToken: opts.runToken === undefined ? process.env[RUN_ENV] : opts.runToken,
  });
  if (!check.ok) throw new Error('开发壳身份不一致：' + check.reason);
  const owners = getPortOwners(Number(opts.port || reg.port || DEFAULT_PORT));
  if (!owners.known) throw new Error('无法核对调试端口所有者');
  if (opts.requireListening !== false && owners.pids.length === 0) throw new Error('调试端口尚未监听');
  const inTree = opts.processInTree || ((pid, root) => processInTree(pid, root, 12, inspect));
  if (!owners.pids.every(pid => inTree(pid, reg.pid))) throw new Error('调试端口被登记壳之外的进程占用');
  return true;
}

module.exports = {
  devShellRegistryPath, beginDevRun, isTestLibrary, inspectProcess, listShellProcesses,
  portOwners, validateProcessOwnership, processInTree, shellFreeStatus, closeVerifiedShell, rememberDevShell, readDevShell,
  forgetDevShell, pidAlive, claimExclusiveShell, assertShellFree, assertOwnedDevPort,
};
