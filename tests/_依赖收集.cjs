/* 依赖收集的共享辅助（2026-12-03）：把源码里的**注释**去掉，
 * 并让**文档示例里的伪 import** 不会被当真 import 扫到
 * （`_路径护栏.mjs` 的用法说明里就写着 `from './_工具/_路径护栏.mjs'`，
 *   那只是一段**字符串**，真去读会 ENOENT —— 而 `_工具/` 这个目录并不存在）。
 *
 * ⚠ 关键：**不能**把字符串内容整段抹掉 —— import 路径本身就在引号里，
 *   抹了就再也匹配不到 `from './x.mjs'`。
 *   口径：字符串内容若是**相对路径形态**（`'./…'`）就**原样保留**；
 *   其余字面量换成等长占位（不可被当路径扫到）。
 */
'use strict';

const REL_PATH = /^\.\//;   // 只有 './…' 形态才算路径

/**
 * 去掉注释；把"不是相对路径"的字符串内容换成等长占位符。
 * @param {string} src
 * @returns {string}
 */
function stripLiterals(src) {
  let out = '', i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') { out += ' '; i++; } continue; }
    if (c === '/' && d === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { out += ' '; i++; } i += 2; out += '  '; continue; }
    if (c === '"' || c === "'" || c === String.fromCharCode(96)) {
      const q = c;
      const start = i + 1;
      let j = start;
      while (j < n && src[j] !== q) { if (src[j] === '\\') j++; j++; }
      const body = src.slice(start, j);
      /* 只有 './…' 形态原样保留（真 import 路径）；其余（文档示例、消息文案）⇒ 占位 */
      const keep = REL_PATH.test(body);
      out += q + (keep ? body : ' '.repeat(body.length)) + (j < n ? q : '');
      i = (j < n ? j + 1 : n);
      continue;
    }
    out += c; i++;
  }
  return out;
}

/**
 * 收集一个模块的依赖（相对 import + toolPath 按路径调起的同目录兄弟工具）。
 * @param {string} body      模块源码
 * @param {Set<string>} deps 已收集的（就地加）
 * @param {string[]} queue   待处理的队列（就地加）
 */
function collectDeps(body, deps, queue) {
  const code = stripLiterals(body);
  /* import：单引号形态（仓库主流写法） */
  for (const m of code.matchAll(/from\s+'\.\/([^']+\.mjs)'/g)) {
    if (!deps.has(m[1])) { deps.add(m[1]); queue.push(m[1]); }
  }
  /* toolPath 按路径调起的同目录兄弟工具：**单引号与双引号都要认**。
     ⚠ 这里扫的是**原始源码**（不是 stripLiterals 后的 code）——
       stripLiterals 会把 `'_原图.mjs'` 这种**不含斜杠**的字面量换成占位（它不是 './…' 形态），
       于是 toolPath 的参数就看不见了 ⇒ 扫不到 ⇒ 变异体 "Cannot find module"。
       （真正要防的是**文档示例里的伪 import**，那种一定带 './' 前缀，
         所以只对 import 那趟用 stripLiterals 后的 code，toolPath 这趟用原文。） */
  for (const m of body.matchAll(/toolPath\(\s*['"]([^'"/\\]+\.mjs)['"]\s*\)/g)) {
    if (!deps.has(m[1])) { deps.add(m[1]); queue.push(m[1]); }
  }
}

module.exports = { stripLiterals, collectDeps };
