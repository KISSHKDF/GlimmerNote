/**
 * 拾光小册 · 题库发现（`_索引.json` 的扫描）——**零副作用共享模块**（2026-11-12 立，审计 F05）
 *
 * 为什么单独成文件：这段逻辑原先在 **8 个工具里各抄一份**：
 *   `_录题入库` / `_作答门禁` / `_配图门禁` / `_着重号门禁` / `_变式` / `_题干门禁` / `_盲解复核` / `_标记复习`。
 *   2026-11-12 按归一化哈希实测：它们是 **3 种实现** —— 6 处逐字一致、一份**漏了「作业/假期」跳过行**
 *   （`_录题入库.mjs`：于是**入库会往"其余门禁扫不到"的目录里写卡**，而两边自测都绿）、
 *   一份只是排版不同（`_标记复习.mjs`）。
 *   症状形态与判据⑦那次同类：**同一规则多处实现，改一处漏一处，且各自的测试都绿**。
 *
 * ★ 2026-12-01（审计 T6）：**还有两份没收敛**：
 *   · `_建学生.mjs::findIndexes(base, depth)` —— 无跳过名单（会把"作业/假期"目录算进来）
 *   · `生成状态.mjs::findIndexes(base, depth)` —— 有 `SKIP_DIR` 名单但**缺「作业/假期」跳过**
 *   ⇒ 状态包会把 `作业`/`假期` 目录下的卡也收进来，而其它工具扫不到 ⇒ **两边分母不同**
 *     （真库实测这类目录有 6 个，形如 `<学生>\原卷\<批次名含"作业">`）。
 *   两处都改为 import 本模块的 `indexFiles`。
 *
 * ⚠ 关于**深度**（T6 的坑）：`生成状态.mjs` 的旧实现是 `findIndexes(base, 2)` = **最多 2 层**，
 *   而本模块原先的 `indexFiles` 是**无限深度** ⇒ 直接换会改变扫描范围（多扫到深层目录）。
 *   ⇒ 新增 `maxDepth` 参数：**显式保留「最多 2 层」语义**，两处消费方都传同一个值。
 *
 * ⚠ 本文件必须保持**零副作用**（不解析 argv、不读库根）：它被 8+ 个 CLI 工具 import，
 *   一旦带上启动副作用，import 方就会继承（本仓已两次踩到，见 L-729）。
 *   判断方法：`Select-String -Path src\tools\_题库发现.mjs -Pattern 'parseArgs\(|libraryRoot\(|process\.argv'` 必须 0 命中。
 */
import fs from 'fs';
import path from 'path';

/** 「作业 / 假期」类目录：**原始试卷档案**，不是题库卡目录 ⇒ 不进扫描。
 *  （2026-11-12 之前 `_录题入库.mjs` 漏了这一行，导致它与其余 7 处口径不一致。） */
export const SKIP_DIR_RE = /(作业|假期)/;

/** 递归收集库里的全部 `_索引.json` 路径。
 *
 *  @param {string} dir      起始目录
 *  @param {string[]} acc    累加器（递归用）
 *  @param {number} maxDepth **最多向下递归几层目录**（`dir` 本身算第 0 层）：
 *        · 省略 / `Infinity` = 无限深度（历史行为，其余 8 个工具依赖它）
 *        · `2` = 只看 `dir`、`dir\<子目录>`、`dir\<子目录>\<孙目录>` 三层
 *          （`生成状态.mjs` / `_建学生.mjs` 的历史语义：库根\学生、库根\学生\学科）
 *   ⚠ 层数口径已用**实测对拍**校准（见 `tests\neg-libfind-convergence.cjs`）：
 *     旧 `findIndexes(base, 2)` 找的是 `base\<子>\_索引.json` 与 `base\<子>\<孙>\_索引.json`；
 *     本实现**额外**认 `base\_索引.json`（第 0 层）—— 那才是"库根自己就是一份学生册"的形态
 *     （`fixtures\库-最小\_索引.json` 就是这种），漏掉它才是缺陷。
 *
 *  ⚠ 目录名以 `_` / `.` 开头 ⇒ 跳过**目录**；但**文件**要单独判 `_索引.json`
 *    —— 否则 `_索引.json` 自己被 `_` 前缀规则挡掉，一个学生都找不到。 */
export function indexFiles(dir, acc = [], maxDepth = Infinity) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) { if (e.name === '_索引.json') acc.push(path.join(dir, e.name)); continue; }
    if (e.name.startsWith('_') || e.name.startsWith('.')) continue;
    if (SKIP_DIR_RE.test(e.name)) continue;
    if (maxDepth > 0) indexFiles(path.join(dir, e.name), acc, maxDepth - 1);
  }
  return acc;
}

/** 常用档位：最多 2 层（`库根\学生\_索引.json` 与 `库根\学生\学科\_索引.json`）。
 *  显式命名 ⇒ 消费方不必自己写魔法数字，也不会各写各的深度。 */
export const MAX_DEPTH_2 = 2;
