#!/usr/bin/env node
/* 开发壳进程归属：只用注入的合成进程快照；本测试不枚举、启动、关闭任何真实进程。 */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const E = require('./_测试环境.cjs');
const shell = require('./_开发壳登记.cjs');
const launcher = fs.readFileSync(path.join(__dirname, 'launch-dev.cjs'), 'utf8');

let passed = 0, failed = 0;
function A(name, ok, detail) {
  console.log(`${ok ? '[OK]  ' : '[FAIL]'} ${name}${detail === undefined ? '' : ' → ' + String(detail).slice(0, 220)}`);
  if (ok) passed++; else failed++;
}
function throws(fn) { try { fn(); return false; } catch { return true; } }

const lib = E.allocTempDir('gn-testlib-');
const exe = path.join(os.tmpdir(), 'gn-shell-fixture', '拾光小册.exe');
function record(overrides = {}) {
  return Object.assign({ pid: 424242, lib, exePath: exe, startTimeTicks: '638000000000000000',
    controllerPid: process.pid, runToken: 'synthetic-run', port: 9223 }, overrides);
}
function snapshot(overrides = {}) {
  return Object.assign({ pid: 424242, parentPid: process.pid, name: '拾光小册.exe',
    exePath: exe, commandLine: 'synthetic test process', startTimeTicks: '638000000000000000' }, overrides);
}
function claim(deps = {}, reg = record()) {
  return shell.claimExclusiveShell(Object.assign({
    readRegistry: () => reg,
    controllerPid: process.pid,
    runToken: 'synthetic-run',
    pidAlive: pid => Number(pid) === Number(process.pid) || Number(pid) === Number(reg.pid),
    inspectProcess: pid => Number(pid) === Number(reg.pid) ? snapshot({ pid: Number(pid) }) : null,
    portOwners: () => ({ known: true, pids: [] }),
    portBelongsTo: () => true,
    closeProcess() { },
    waitGone: () => true,
    forgetDevShell() { },
  }, deps));
}

console.log('═══ ① shell-free 判据：运行壳无论有无端口都阻断 ═══');
const activeNoPort = shell.shellFreeStatus([{ pid: 5001 }], { known: true, pids: [] });
A('登记/未登记的运行壳即使没有 CDP 监听也不算 free', !activeNoPort.ok, activeNoPort.reason);
A('未知调试端口所有者状态 fail-closed', !shell.shellFreeStatus([], { known: false, pids: [] }).ok);
A('无壳且端口确认空闲时通过', shell.shellFreeStatus([], { known: true, pids: [] }).ok);
A('assertShellFree 对正在运行的壳拒绝而不关进程', throws(() => shell.assertShellFree({
  listShellProcesses: () => [{ pid: 5001 }], portOwners: () => ({ known: true, pids: [] }),
})));

console.log('\n═══ ② claim：死登记仅在端口空闲时清理 ═══');
let forgotten = 0, killed = 0;
const stale = claim({ pidAlive: () => false, inspectProcess: () => null,
  portOwners: () => ({ known: true, pids: [] }), forgetDevShell: () => { forgotten++; },
  closeProcess: () => { killed++; } });
A('PID 已死且端口空闲时回收 stale 登记，不杀任何进程', stale.stale && !stale.blocked && forgotten === 1 && killed === 0, stale);
forgotten = 0; killed = 0;
const staleBusy = claim({ pidAlive: () => false, inspectProcess: () => null,
  portOwners: () => ({ known: true, pids: [9001] }), forgetDevShell: () => { forgotten++; },
  closeProcess: () => { killed++; } });
A('PID 已死但端口仍有 listener 时阻断且保留登记', staleBusy.blocked && forgotten === 0 && killed === 0, staleBusy);

console.log('\n═══ ③ claim：活动壳必须证明完整身份且仅按 PID 认领 ═══');
let closeCount = 0, forgetCount = 0;
const owned = claim({ closeProcess: pid => { if (pid === 424242) closeCount++; },
  forgetDevShell: () => { forgetCount++; } });
A('身份匹配的本轮登记壳仅按记录 PID 关闭', owned.closed && !owned.blocked && closeCount === 1 && forgetCount === 1, owned);
closeCount = 0;
const foreignController = claim({ pidAlive: pid => [process.pid, 424242, 7007].includes(Number(pid)) }, record({ controllerPid: 7007 }));
A('另一活跃测试轮次的登记壳不被接管', foreignController.blocked && closeCount === 0, foreignController);
const wrongExe = claim({ closeProcess: () => { closeCount++; } }, record({ exePath: path.join(os.tmpdir(), 'other.exe') }));
A('可执行路径漂移时拒绝关闭', wrongExe.blocked && closeCount === 0, wrongExe);
const unknownListener = claim({ portOwners: () => ({ known: true, pids: [9002] }),
  portBelongsTo: () => false, closeProcess: () => { closeCount++; } });
A('端口归属不在登记进程树内时拒绝关闭', unknownListener.blocked && closeCount === 0, unknownListener);
const noRegistration = claim({ readRegistry: () => null, closeProcess: () => { closeCount++; } }, null);
A('无登记时不猜测关闭任何同名程序', !noRegistration.blocked && !noRegistration.closed && closeCount === 0, noRegistration);
const nearReuseRecord = record({ controllerPid: 7007,
  startTimeTicks: String(BigInt(record().startTimeTicks) + 5000000n) });
let reuseClosed = 0;
const nearReuse = claim({
  pidAlive: pid => Number(pid) === 424242,
  inspectProcess: () => snapshot(),
  portOwners: () => ({ known: true, pids: [] }),
  closeProcess: () => { reuseClosed++; },
}, nearReuseRecord);
A('PID 复用且启动时间只差 50ms、旧控制器已死、无端口时仍拒绝并不关闭',
  nearReuse.blocked && reuseClosed === 0, nearReuse);
const ownedRecord = record(), ownedSnapshot = snapshot();
A('本轮拥有的端口/库/随机标记组合通过', shell.assertOwnedDevPort(lib, {
  readDevShell: () => ownedRecord, inspectProcess: () => ownedSnapshot,
  portOwners: () => ({ known: true, pids: [ownedRecord.pid] }),
  processInTree: (pid, root) => Number(pid) === Number(root), runToken: 'synthetic-run',
}) === true);
A('本轮标记不匹配时拒绝把其他测试壳当作自己的', throws(() => shell.assertOwnedDevPort(lib, {
  readDevShell: () => ownedRecord, inspectProcess: () => ownedSnapshot,
  portOwners: () => ({ known: true, pids: [ownedRecord.pid] }),
  processInTree: (pid, root) => Number(pid) === Number(root), runToken: 'different-run',
})));

console.log('\n═══ ④ 夹具清理必须保留活壳库与未知登记状态 ═══');
A('拒绝把系统临时目录之外的路径登记为可自动删除夹具', throws(() => E.registerTempDir(path.dirname(lib))));
const upperCaseRecord = record({ lib: lib.toUpperCase() });
const liveUse = E.devShellUsesDir(lib, { registryExists: () => true, readDevShell: () => upperCaseRecord, pidAlive: () => true });
A('活壳库根路径按 Windows 大小写不敏感识别', liveUse === true, liveUse);
const unknownUse = E.devShellUsesDir(lib, { registryExists: () => true, readDevShell: () => upperCaseRecord, pidAlive: () => null });
A('PID 状态未知时不把壳库判成可清理', unknownUse === null, unknownUse);
let remains = upperCaseRecord;
const deadBlocked = E.devShellUsesDir(lib, { registryExists: () => true, readDevShell: () => remains, pidAlive: () => false,
  claimExclusiveShell: () => ({ blocked: true }) });
A('死 PID 但不能确认端口状态时保留壳库', deadBlocked === null, deadBlocked);
const deadCleared = E.devShellUsesDir(lib, { registryExists: () => true, readDevShell: () => remains, pidAlive: () => false,
  claimExclusiveShell: () => { remains = null; return { blocked: false }; } });
A('死 PID 且安全认领已清掉登记后允许回收夹具', deadCleared === false, deadCleared);

console.log('\n═══ ⑤ launcher 静态接线护栏 ═══');
A('launcher 不再使用 taskkill /IM 镜像名强杀', !/taskkill[^\n]*\/IM|['"]\/IM['"]/.test(launcher));
A('所有权登记失败会抛错而非报告成功', /if\s*\(!record\)\s*throw/.test(launcher));
A('开发壳必须等待端口就绪并核对登记归属', /assertOwnedDevPort\(SHELL_LIB\)/.test(launcher) && /未就绪或端口归属不符/.test(launcher));
A('默认物化库使用独立 keep 副本，避免退出钩子删活库', /E\.isProcessOwnedFixture\(\)/.test(launcher) && /keep:\s*true/.test(launcher));

console.log(`RESULT=${failed ? 'FAIL' : 'PASS'} 断言=${passed + failed} 失败=${failed}`);
process.exitCode = failed ? 1 : 0;
