/**
 * 拾光小册 · 待办指纹（`_待确认.json` 的新鲜度判据）——**零副作用共享模块**（2026-12-01 立，审计 T5）
 *
 * 为什么单独成文件（AGENTS.md 红线 8「一份事实只住一个家」）：
 *   这条判据原先有**两份独立实现**：
 *     · `_服务端.mjs::pendingHash(raw)`（`sha1` 前 16 位）
 *     · `_状态刷新.mjs::pendingFingerprint()`（`mtimeMs` + `size` + `sha1` 前 16 位）
 *   两份**目前逐字相同**，但"逐字相同"只靠 `docs\服务端安全边界.md:204` 的**文字**保证 ——
 *   改一边忘了另一边，没有任何机器判据会红。这就是「同一判据两份实现 ⇒ 必然漂移」的经典形态
 *   （本仓 L-286 家族：两份实现必然漂移，必须有单一真源）。
 *   ⇒ 修法：把算法抽到这里，**两边都 import 同一个函数**。
 *
 * ⚠ 本文件必须保持**零副作用**（不解析 argv、不读库根、不取锁、不写盘）：
 *   `_服务端.mjs` 要 import 它，而服务端**不能** import `_状态刷新.mjs` ——
 *   后者导入期就会 `libraryRoot()` + `acquireLibLock()`（服务端本来要靠 spawn 它的子命令干活，
 *   import 它会当场抢占库锁，见 `_服务端.mjs` 顶部注释与 `_区域坐标.mjs` 的同类先例）。
 *   判断方法：`Select-String -Path src\tools\_待办指纹.mjs -Pattern 'process\.argv|libraryRoot\(|acquireLibLock\(|writeFileSync\('` 必须 0 命中。
 */
import fs from 'fs';
import crypto from 'crypto';

/** 内容哈希判据：`sha1(内容)` 的**前 16 位**（与历史口径一字不改）。
 *  截断长度是既有契约（`_状态.json._pendingSrc.hash` 的形状），改它会让全库指纹失效。 */
export const PENDING_HASH_LEN = 16;

/** 台账内容 → 指纹（纯函数；`raw` 可以是 Buffer 或字符串）。
 *  ⚠ 内容级判据：只比 mtime 会被"同一毫秒内的重写""touch 改时间不改内容"骗过
 *    （本仓教训 L-332 同族）；哈希是内容级判据。 */
export function pendingHash(raw) {
  return crypto.createHash('sha1').update(raw).digest('hex').slice(0, PENDING_HASH_LEN);
}

/** 台账**文件** → 指纹记录 `{mtimeMs, size, hash}`。
 *  ⚠ 本函数**只碰传入的那个文件**，不读库根、不解析环境变量 —— 调用方自己决定路径。 */
export function pendingFingerprintOf(file) {
  const st = fs.statSync(file);
  const raw = fs.readFileSync(file);
  return { mtimeMs: st.mtimeMs, size: st.size, hash: pendingHash(raw) };
}

/** 指纹记录是否与现状一致（内容级优先；老记录无 hash 时退化为 stat 判据）。
 *
 *  ⚠ **参数形状故意做成"只可能对"**：第一个参数收**整个状态包**（`{_pendingSrc:{…}}`），
 *    本函数自己取 `._pendingSrc`。这样调用方**不可能**把"整个 state"误当成"记录"传进来
 *    （2026-12-01 真踩过：`pendingIsFresh(state, fp)` ⇒ `rec.hash` 恒 undefined
 *    ⇒ 永远判不 fresh ⇒ 每次都刷新+写盘，且服务端的判据失去意义）。
 *    收"记录"的老形状也兼容（没有 `_pendingSrc` 键时按记录本身处理）。
 *
 *  @param {object} stateOrRec 状态包（含 `_pendingSrc`）或指纹记录本身
 *  @param {object} fp          `pendingFingerprintOf()` 的结果
 */
export function pendingIsFresh(stateOrRec, fp) {
  if (!stateOrRec) return false;                            // 无记录（含生成器刚重写过状态包）→ 保守刷新一次
  const rec = (stateOrRec && typeof stateOrRec === 'object' && '_pendingSrc' in stateOrRec)
    ? stateOrRec._pendingSrc
    : stateOrRec;
  if (!rec) return false;
  if (rec.hash && rec.hash === fp.hash) return true;         // 内容级判据
  return rec.mtimeMs === fp.mtimeMs && rec.size === fp.size;  // 老记录无 hash：退化为 stat 判据
}
