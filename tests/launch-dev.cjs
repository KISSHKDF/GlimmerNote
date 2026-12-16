const path = require('path');
/* 只认领已登记的测试壳 → 等进程/端口释放 → 重编译 → 带调试端口拉起
 *
 * ⚠ 2026-10-11 修「门禁抖动」的真实根因（本轮实测 3 次 full：2 绿 1 抖）：
 *   旧实现是 `taskkill` → 死等 2000ms → build → spawn。两个致命假设都错：
 *     ① `taskkill` 返回 ≠ 进程已退出。旧壳可能还在收尾（WebView2 子进程/单实例互斥体/文件锁仍在），
 *        于是新壳起来时**撞上单实例互斥体直接退出**（进程表里看不到它，但端口还开着）；
 *     ② 2000ms 是拍的，不是等的。旧壳一死，`run.mjs` 的 `waitPort(9223)` 可能连到**这个正在死的旧壳**上并立刻"成功"，
 *        于是 e2e 打到一半壳消失 ⇒ 无任何 `[FAIL]` 的 `TypeError: fetch failed`。
 *   现在：**轮询到进程真的消失**（最多 15s）→ **等到 9223 确实关闭**（最多 10s）→ 再编译、再拉起。
 *   顺序不能反：不等端口关闭，waitPort 就仍可能命中旧壳。
 *   诚实声明：这样改消除了上面两个竞态，但**不能证明**抖动已根除（本次未复现原抖动）；
 *   它把"猜测的等待"换成了"观察到的状态"，这本身是可验证的改进。
 */
const cp = require('child_process');
const net = require('net');
const fs = require('fs');
/* ★ 2026-10-23：测试环境（仓库 / 工具 / 库根）——拉起壳时要显式指定库根 */
const E = require('./_测试环境.cjs');

const ROOT = path.resolve(__dirname, '..');   // 2026-10-12：原写死真库绝对路径，改为自推导
const EXE = path.join(ROOT, 'src', 'app', '拾光小册.exe');
const BUILD = path.join(ROOT, 'src', 'shell', 'build.ps1');
const PORT = 9223;
const sleep = ms => new Promise(r => setTimeout(r, ms));

function portUp(port) {
  return new Promise(res => {
    const s = net.connect(port, '127.0.0.1');
    const done = v => { try { s.destroy(); } catch { } res(v); };
    s.on('connect', () => done(true));
    s.on('error', () => done(false));
    s.setTimeout(1200, () => done(false));
  });
}
(async () => {
  const shell = require('./_开发壳登记.cjs');
  let child = null, registered = false;
  try {
    const run = shell.beginDevRun(E.LIB);
    if (E.isFrozen(E.LIB)) throw new Error('拒绝从冻结区/运行区复制真实用户题库启动开发壳；请使用仓库 fixtures 合成库');
    let SHELL_LIB = E.LIB;
    /* 默认 fixtures 物化库由本进程所有，exit 会清理它；开发壳是脱离子进程，必须使用
       独立 keep 副本，避免父子进程一退出就把壳正在使用的库删掉。显式传入的临时库则由调用方管理。 */
    if (E.isProcessOwnedFixture()) {
      SHELL_LIB = E.makeTempLib(null, { copyCardFiles: true, keep: true, copyOrigPages: true });
      process.env.CTB_TEST_LIB = SHELL_LIB;
      console.log('=== ⓪ 默认合成库已复制为壳专用临时库 ===');
      console.log('   原物化库：' + E.LIB);
      console.log('   壳与工具共用：' + SHELL_LIB);
    } else {
      console.log('=== ⓪ 开发壳使用显式临时合成库：' + SHELL_LIB + ' ===');
    }
    if (!shell.isTestLibrary(SHELL_LIB)) throw new Error('拒绝开发壳库根不在系统临时目录下：' + SHELL_LIB);
    process.env.CTB_DATA = SHELL_LIB;
    process.env.CTB_TEST_LIB = SHELL_LIB;

    const prior = shell.claimExclusiveShell();
    if (prior.blocked) throw new Error('不能安全认领上一次开发壳：' + prior.note);
    shell.assertShellFree();

    console.log('=== ① 确认开发壳 exe 可写 ===');
    const t0 = Date.now();
    let writable = false;
    while (Date.now() - t0 < 15000) {
      try { fs.closeSync(fs.openSync(EXE, 'r+')); writable = true; break; } catch { await sleep(300); }
    }
    if (!writable) throw new Error('开发壳 exe 仍不可写，拒绝编译');

    /* 壳启动也可能被用户手动打开的正式程序挡住；启动前二次确认，不能同名强杀。 */
    shell.assertShellFree();
    console.log('=== ② 重编译开发壳 ===');
    const b = cp.spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', BUILD], { encoding: 'utf8', windowsHide: true });
    process.stdout.write(String(b.stdout || '') + String(b.stderr || ''));
    if (b.error || b.status !== 0) throw new Error('开发壳 build.ps1 失败，status=' + b.status);

    console.log('=== ③ 拉起并登记（CDP 9223 + CTB_DEV=1）===');
    child = cp.spawn(EXE, [], {
      detached: true, stdio: 'ignore',
      env: Object.assign({}, process.env, {
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`,
        CTB_DEV: '1', CTB_DATA: SHELL_LIB, CTB_TEST_LIB: SHELL_LIB,
        GN_DEV_RUN: run.token, GN_DEV_CONTROLLER_PID: String(run.controllerPid), GN_DEV_LIB: SHELL_LIB,
      }),
    });
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    if (!child.pid) throw new Error('开发壳启动后没有 PID');
    const record = shell.rememberDevShell(child.pid, SHELL_LIB, {
      exePath: EXE, port: PORT, runToken: run.token, controllerPid: run.controllerPid,
    });
    if (!record) throw new Error('开发壳所有权登记失败；拒绝返回成功');
    registered = true;
    child.unref();

    const readyAt = Date.now();
    let ready = false;
    while (Date.now() - readyAt < 20000) {
      if (!shell.pidAlive(child.pid)) throw new Error('开发壳进程在调试端口就绪前退出');
      if (await portUp(PORT)) {
        shell.assertOwnedDevPort(SHELL_LIB);
        ready = true; break;
      }
      await sleep(200);
    }
    if (!ready) throw new Error('开发壳在 20 秒内未就绪或端口归属不符');
    console.log('开发壳就绪且身份/库/端口已核验 pid=' + child.pid);
  } catch (e) {
    if (child && !registered) {
      try { child.kill(); } catch { }
      const stopAt = Date.now() + 15000;
      let state = shell.pidAlive(child.pid);
      while (state !== false && Date.now() < stopAt) {
        await sleep(200);
        state = shell.pidAlive(child.pid);
        if (state !== false) { try { child.kill(); } catch { } }
      }
      if (state !== false) console.error('⚠ 未登记子进程仍无法确认退出，保留临时库并报告 pid=' + child.pid);
    } else if (registered) {
      const cleanup = require('./_开发壳登记.cjs').claimExclusiveShell();
      if (cleanup.blocked) console.error('开发壳失败后的安全清理被阻断：' + cleanup.note);
    }
    throw e;
  }
})().catch(e => { console.error('✖ 开发壳启动失败：' + String((e && e.stack) || e)); process.exitCode = 1; });
