/**
 * 拾光小册 · 图形签名（题面里图形的规范化签名）——**零副作用共享模块**（2026-12-01 立，审计 T5）
 *
 * 为什么单独成文件（AGENTS.md 红线 8「一份事实只住一个家」）：
 *   图形签名原先有**两份独立实现**，且**口径不同**：
 *     · `_作答门禁.mjs::figureSignatureOf(stemHtml)` —— 剥掉 `width/height/style`（"修宽即失效"防线）
 *     · `_盲解复核.mjs::figureSignatureV2(x)`       —— **不剥**（v2 历史口径，改了就让 73 张老卡集体失效）
 *   两份各写各的 ⇒ 下次改一处漏一处，判据必然漂移。
 *
 * ★ 统一后的口径与**两个设计意图同时满足**（这是本次收敛最关键的一点）：
 *   · 作答契约（`_作答门禁.mjs`）：意图 = 「**题干变了**（含换图）答案就失效」。
 *     它算的是"题干 + 图形"绑定 ⇒ 图形片段的**排版属性**（width/height/style）必须剥掉：
 *     否则跑一次 `修宽`（只改排版宽度、不改语义）就会让全库指纹失效，
 *     人会因此学会"看到红就刷指纹"，门禁随之退化成一枚橡皮图章。
 *   · 盲解复核（`_盲解复核.mjs`）：意图 = 「**换图即失效**」。
 *     它的 v2 口径**历史地**不剥 width/height/style；v3 另加外链图资产的内容哈希。
 *     ⇒ 统一后**不能**把 v2 改成剥样式的口径：那会让全库 73 张图形卡的旧结论一次性全部失效
 *     （实测：跑盲解门禁 exit 1，73 张变"待重盲解"），而其中绝大多数的图根本没换过 ——
 *     这是"用真问题掩盖真问题"，且把发版链路锁死。
 *
 *   ⇒ 所以：**算法本体只有一份**（下面的 `figureSignatureParts` / `normalizeFigureParts`），
 *     但**两个具名导出**保留各自的历史口径：
 *       · `figureSignatureOf(stemHtml)`  = 剥样式（作答契约用）
 *       · `figureSignatureV2(stemHtml)`  = 不剥样式（盲解 v2 用，**逐字等于历史实现**）
 *       · `figureSignatureV3(stemHtml, assets)` = v2 + 外链图资产内容哈希（盲解 v3 用）
 *     差别只有"要不要剥样式"这一个开关，**抽取/拼接/空白规范化三步完全共用** ⇒ 不会再漂移。
 *
 * ⚠ 本文件必须保持**零副作用**（不解析 argv、不读库根、不取锁、不写盘）：
 *   它被 `_作答门禁.mjs` 与 `_盲解复核.mjs` 同时 import。
 *   判断方法：`Select-String -Path src\tools\_图形签名.mjs -Pattern 'process\.argv|libraryRoot\(|acquireLibLock\('` 必须 0 命中。
 */
import crypto from 'crypto';

/** 题干 HTML 里的图形片段（内联 `<svg>` / `<img>`）——抽取口径唯一实现。 */
export function figureSignatureParts(stemHtml) {
  const parts = [];
  const h = String(stemHtml || '');
  for (const m of h.matchAll(/<svg[\s\S]*?<\/svg>/gi)) parts.push(m[0]);
  for (const m of h.matchAll(/<img\b[^>]*>/gi)) parts.push(m[0]);
  return parts;
}

/** 剥掉图形片段里的排版属性（width/height/style）——"只改排版不改语义 ⇒ 指纹不变"的防线。 */
export function stripFigureStyle(s) {
  return String(s).replace(/\s(?:width|height|style)\s*=\s*"[^"]*"/gi, '');
}

/** 空白规范化 + 拼接（两套口径共用同一份实现，只有"要不要剥样式"不同）。 */
export function normalizeFigureParts(parts, { stripStyle = false } = {}) {
  return parts
    .map(s => (stripStyle ? stripFigureStyle(s) : String(s)).replace(/\s+/g, ' ').trim())
    .join('\n');
}

/** 外链图资产的内容哈希（盲解 v3 的"换图即失效"）——唯一实现。
 *  `assets` = [{name, bytes}]；bytes 读不动就跳过（不误杀）。 */
export function figureAssetLines(assets) {
  const out = [];
  for (const a of assets || []) {
    if (!a || !a.name) continue;
    let buf = null;
    try { buf = a.bytes; } catch { buf = null; }
    if (!buf) continue;
    out.push(`[asset:${a.name}:#${crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16)}]`);
  }
  return out;
}

/* ══════════ 三个具名导出（各自的**历史口径一字不改**） ══════════ */

/** 作答契约用：**剥样式**。题干变了（含换图）⇒ 指纹变 ⇒ 答案失效。 */
export function figureSignatureOf(stemHtml) {
  return normalizeFigureParts(figureSignatureParts(stemHtml), { stripStyle: true });
}

/** 盲解 v2 用：**不剥样式**（逐字等于历史 `figureSignatureV2` 的结果）。 */
export function figureSignatureV2(stemHtml) {
  return normalizeFigureParts(figureSignatureParts(stemHtml), { stripStyle: false });
}

/** 盲解 v3 用：v2 + 外链图资产内容哈希（"换图即失效"）。 */
export function figureSignatureV3(stemHtml, assets) {
  const parts = figureSignatureParts(stemHtml);
  return normalizeFigureParts(parts.concat(figureAssetLines(assets)), { stripStyle: false });
}
