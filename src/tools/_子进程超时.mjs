/**
 * 拾光小册 · 子进程超时与**进程树**终止（2026-12-01 立，审计 T3）
 *
 * 为什么需要：
 *   本仓多处 `spawn` / `spawnSync` **没有 timeout** ⇒ 子进程卡住 = 永久挂死
 *   （既不报错也不放行；用户界面看起来就是"点了没反应"）。
 *   更隐蔽的是：只杀直接子进程**不杀进程树**——
 *   生成器的门禁子进程（`_原卷台账.mjs 门禁` 等）会成为**孤儿**继续跑，
 *   甚至**继续写盘**（台账/状态包），于是"超时了"却还有半截写入 ⇒ 数据不一致。
 *
 *   ⇒ 超时必须**杀整棵进程树**：
 *     · Windows：`taskkill /PID <pid> /T /F`（/T = 含子进程，/F = 强杀）
 *     · 其它：用**进程组**（`detached: true` 建独立组 ⇒ `process.kill(-pid, 'SIGKILL')`）
 *
 *   实测（Windows / Node 26，本机四组对照各测 3 秒增量）：
 *     · `spawnSync` 自带 timeout 超时后，孙进程**已死**（libuv 在 Windows 上用 Job Object
 *       把子进程挂在父进程下，父进程被杀 ⇒ 整组被杀）；但这是**平台相关**的实现细节，
 *       不是契约 ⇒ 仍然显式 taskkill /T 兜底。
 *     · `spawn`（异步）+ `taskkill /T /F` ⇒ 孙进程确实被杀（增量 0B）。
 *     · `spawn`（异步）+ 只 `p.kill()` ⇒ 在本机也杀掉了（Job Object），但**跨平台不保证**
 *       （POSIX 上只杀直接子进程）⇒ 一律走"杀进程树"这条。
 *
 * ⚠ 本文件必须保持**零副作用**（不解析 argv、不读库根、不取锁、不写盘）：
 *   它被多个 CLI 工具 import（含 `_服务端.mjs`）。判断方法：
 *   `Select-String -Path src\tools\_子进程超时.mjs -Pattern 'process\.argv|libraryRoot\(|acquireLibLock\('` 必须 0 命中。
 */
import { execFileSync, spawnSync, spawn } from 'child_process';

/* ---------- 超时档位（毫秒）----------
 * 口径：子进程 IO / 门禁类给 120000～300000；图像处理类给更长。
 * 为什么要有档位而不是一个数：门禁扫全库是秒级～分钟级，180s 足够；
 * 而图像处理（配图深检、裁图）要逐张解码像素，600s 才不误杀。 */
export const TIMEOUT = {
  /** 门禁 --json（盲解/作答/题干）：全库扫一遍，秒级～分钟级 */
  GATE: 180000,
  /** 状态包生成器（整库重写）：分钟级 */
  GENERATOR: 300000,
  /** 通用 IO（子命令、读文件） */
  IO: 120000,
  /** 图像处理（配图深检、裁图）：逐张解码像素，给足 */
  IMAGE: 600000,
};

/* ---------- 杀进程树 ---------- */

/** 这个 pid 还活着吗？（Windows 与 POSIX 都可用：发信号 0 只做存在性检查） */
function pidAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (e) { return !!(e && e.code === 'EPERM'); }   /* EPERM = 活着但没权限 */
}

/** Windows：用 taskkill 杀整棵树。
 *  `taskkill` 自己也可能失败（进程已退、权限不足）⇒ **绝不让它抛出去打断主流程**。
 *  ⚠ "进程已经没了"也算成功：那说明树已经没了（`spawnSync` 超时时自己会先杀直接子进程），
 *    这时 taskkill 报 "not found" 是**结果正确、手段已无必要**，不该被记成"树杀失败"。 */
function killTreeWindows(pid) {
  try {
    execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'],
      { stdio: 'ignore', timeout: 20000, windowsHide: true });
    return { killed: true, note: 'taskkill /T /F 成功' };
  } catch {
    if (!pidAlive(pid)) return { killed: true, note: '进程树已不存在（直接子进程已被终止 ⇒ 整棵已随之消失）' };
    /* 权限不足 / taskkill 不可用 ⇒ 退回直接 kill（至少杀掉直接子进程） */
    try { process.kill(pid, 'SIGKILL'); return { killed: true, note: 'taskkill 失败，退回直接 kill' }; }
    catch { return { killed: false, note: 'taskkill 失败且直接 kill 也失败' }; }
  }
}

/** 非 Windows：用进程组杀（要求 spawn 时 `detached: true` ⇒ 子进程自成进程组组长）。 */
function killTreePosix(pid) {
  try {
    /* 负 pid = 整个进程组（Node 文档：'SIGKILL' 发给组内所有进程） */
    process.kill(-pid, 'SIGKILL');
    return { killed: true, note: '进程组 SIGKILL 成功' };
  } catch {
    if (!pidAlive(pid)) return { killed: true, note: '进程树已不存在' };
    try { process.kill(pid, 'SIGKILL'); return { killed: true, note: '进程组杀失败，退回直接 kill' }; }
    catch { return { killed: false, note: '进程组杀与直接 kill 都失败' }; }
  }
}

/** 杀一个 pid 及其**整棵进程树**（跨平台）。
 *  ⚠ Windows 上 `process.kill(pid)` 只杀直接进程 ⇒ 必须走 taskkill /T。
 *  @returns {{killed:boolean, note:string}} `killed` = **树确实没了**（不是"手段成功执行"）。 */
export function killProcessTree(pid) {
  if (!pid) return { killed: false, note: '没有 pid' };
  return process.platform === 'win32' ? killTreeWindows(pid) : killTreePosix(pid);
}

/* ---------- spawnSync 包装（带超时 + 杀进程树）---------- */

/** 同步跑一个子进程，**强制超时**；超时就杀整棵树并**响亮失败**。
 *
 *  @param {string} exe       可执行文件
 *  @param {string[]} args    参数
 *  @param {object} opts      透传给 spawnSync 的选项（timeout 会被本函数接管）
 *  @param {number} timeoutMs 超时毫秒数（显式给出 ⇒ 不许"忘了传"）
 *  @returns {{status:number|null, stdout:string, stderr:string, error:Error|null,
 *             timedOut:boolean, treeKilled:boolean, timeoutMs:number, reason:string}}
 */
export function spawnSyncWithTimeout(exe, args, opts = {}, timeoutMs = TIMEOUT.GATE) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error('[子进程超时] timeoutMs 必须是正整数（不许"忘了传"）：' + timeoutMs);
  }
  const r = spawnSync(exe, args, Object.assign({}, opts, { timeout: timeoutMs, killSignal: 'SIGKILL' }));
  /* Node 的 spawnSync 超时后：status=null、signal='SIGKILL'、error.code='ETIMEDOUT'。
     不同 Node 版本略有差异 ⇒ 三条判据都查，宁可误判超时也不许漏判（漏判 = 永久挂死）。 */
  const timedOut = !!(r.error && (r.error.code === 'ETIMEDOUT' || /timed out/i.test(String(r.error.message || ''))))
    || (r.status === null && !!r.signal);
  let treeKilled = false;
  let treeNote = '';
  if (timedOut && r.pid) {
    /* 杀整棵树（Windows: taskkill /T /F；POSIX: 进程组）——孙进程不许变孤儿继续写盘。 */
    const kt = killProcessTree(r.pid);
    treeKilled = kt.killed;
    treeNote = kt.note;
  }
  return {
    status: r.status,
    stdout: String(r.stdout || ''),
    stderr: String(r.stderr || ''),
    error: r.error || null,
    timedOut,
    treeKilled,
    treeNote,
    timeoutMs,
    reason: timedOut
      ? '子进程超时（' + timeoutMs + 'ms）已终止整棵进程树（pid=' + (r.pid || '?') + '，' + treeNote + '）：' + exe + ' ' + args.join(' ')
      : '',
  };
}

/* ---------- spawn（异步）包装（带超时 + 杀进程树）---------- */

/** 异步跑一个子进程（收集 stdout/stderr），**强制超时**；超时就杀整棵树并 reject。
 *
 *  ⚠ 为什么不给 spawn 传 `detached: true` 作为默认：
 *     POSIX 上 `process.kill(-pid)` 需要子进程自成进程组（= detached）才有效；
 *     而 Windows 上 detached 会让子进程**脱离**父进程的 Job Object ⇒ 反而更容易变孤儿。
 *     ⇒ 折中：POSIX 用 detached（进程组 kill 才成立），Windows 不 detached（靠 taskkill /T）。
 *
 *  @param {string} exe
 *  @param {string[]} args
 *  @param {object} opts     透传给 spawn 的选项（stdio/stdio 继承等）
 *  @param {number} timeoutMs
 *  @param {number} maxOut   stdout 字节上限（等价 execFileSync 的 maxBuffer）
 *  @returns {Promise<{code:number|null, out:string, err:string}>}
 */
export function spawnWithTimeout(exe, args, opts = {}, timeoutMs = TIMEOUT.GATE, maxOut = 64 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const useDetached = process.platform !== 'win32';
    const p = spawn(exe, args, Object.assign({ detached: useDetached }, opts));
    let out = '', err = '', done = false, timedOut = false, overflow = false;
    const t = setTimeout(() => {
      if (done) return;
      timedOut = true;
      try { killProcessTree(p.pid); } catch { /* 已经退了 */ }
    }, timeoutMs);
    if (p.stdout) p.stdout.on('data', d => {
      if (overflow) return;
      if (out.length + d.length > maxOut) { overflow = true; try { killProcessTree(p.pid); } catch { } return; }
      out += d;
    });
    if (p.stderr) p.stderr.on('data', d => { if (err.length < 64 * 1024) err += d; });
    p.on('error', e => { if (!done) { done = true; clearTimeout(t); reject(e); } });
    p.on('close', code => {
      if (done) return;
      done = true; clearTimeout(t);
      if (timedOut) return reject(new Error('子进程超时（' + timeoutMs + 'ms）已终止整棵进程树：' + exe + ' ' + args.join(' ')));
      if (overflow) return reject(new Error('子进程输出超过 ' + maxOut + ' 字节（等价 maxBuffer 上限）：' + exe + ' ' + args.join(' ')));
      resolve({ code, out, err });
    });
  });
}
