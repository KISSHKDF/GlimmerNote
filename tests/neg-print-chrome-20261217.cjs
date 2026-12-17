#!/usr/bin/env node
/**
 * 2026-12-17 打印页面残留 skip-link 回归。
 *
 * 2026-12-17 全量核实的真实浏览器打印：单题预览 M0001 的 printToPDF 第 1 页页脚
 * 出现无障碍跳转链接「跳到主要内容」，并把答案区挤到第二页。根因是
 * index.html 的 `.skip-link` 在 `#app` 之外，旧 `@media print { #app>*{display:none} }`
 * 管不到它；屏幕态的 translateY(-180%) 在分页媒体里仍被印出。
 *
 * 断言：
 *   A. @media print 显式 `display:none !important` 隐藏 .skip-link；
 *   B. 根因夹具：index.html 的 skip-link 确实在 #app 之前（在 #app 外）；
 *   C. 原有打印隔离仍保留（#app 子节点仍被隐藏）；
 *   D. 屏幕态不隐藏 skip-link（不能为了打印把无障碍入口砍掉）；
 *   E. 阴性自证：从 CSS 中删掉打印隐藏规则 → A 判据变红。
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..');
const css = fs.readFileSync(path.join(ROOT, 'src', 'app', 'css', 'app.css'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'src', 'app', 'index.html'), 'utf8');
const PRINT_HIDE = /@media\s+print\s*\{[^{}]*\.skip-link\s*\{[^}]*display\s*:\s*none\s*!important[^}]*\}/;
let total = 0, failed = 0;
function A(name, ok, detail) {
  total++; if (!ok) failed++;
  console.log((ok ? '  ✓ ' : '  ✗ ') + name + (ok || !detail ? '' : ' — ' + detail));
}
A('打印媒体显式隐藏 .skip-link', PRINT_HIDE.test(css));
A('根因夹具：.skip-link 在 #app 之外（#app>* 管不到）',
  html.indexOf('class="skip-link"') > -1 &&
  html.indexOf('class="skip-link"') < html.indexOf('<div id="app"'),
  'skip-link 或 #app 位置变了，需重新核对根因');
A('既有打印隔离保留：#app 直接子节点仍隐藏',
  /@media print\s*\{[\s\S]*?#app>\*\{display:none !important\}/.test(css));
A('屏幕态 skip-link 仍可聚焦（未被全局隐藏）',
  !/(^|[^@])\s*\.skip-link\s*\{[^}]*display\s*:\s*none/.test(css.replace(PRINT_HIDE, '')));
const mutated = css.replace(PRINT_HIDE, '');
A('阴性自证：删掉打印隐藏规则 ⇒ 判据变红', !PRINT_HIDE.test(mutated));
console.log('\nRESULT=' + (failed ? 'FAIL(' + failed + ')' : 'PASS') + ' 断言=' + total);
process.exit(failed ? 1 : 0);
