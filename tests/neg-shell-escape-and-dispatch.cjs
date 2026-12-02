#!/usr/bin/env node
/**
 * neg-shell-escape-and-dispatch.cjs —— 桌面壳的两条机读断言（2026-12-01 建）
 *
 * 守两件事，都是「当前安全但**无防回归**」的形态 ⇒ 这一条就是那个防回归：
 *
 *   ① C4：Esc / EscJs 的输出**只进 JSON 字符串值**，不进 HTML 上下文。
 *      事实（取证）：
 *        · `HostBridge.Esc`（:1487）转义 `\ " \n \r \t` 与所有 <0x20 控制字符，**不转义 `<` `>`**；
 *        · `ShellForm.EscJs`（:2254）同上。
 *        · `Md.Esc`（:2865）是**另一个**函数，它**确实**转义 `& < >`（HTML 转义）——
 *          那才是真正进 HTML 的那个（`Md.ToHtml` 拼 `<title>` 与表格）。
 *      为什么当前安全：Esc/EscJs 的输出只出现在
 *        · JSON 字符串值位置（`"{\"ok\":false,\"error\":\"" + Esc(x) + "\"}"` 这类），
 *        · 以及 `PostWebMessageAsJson` 的 `data:` 里（**JSON 上下文**，不是 HTML）；
 *        而 `<` `>` 在 JSON 字符串字面量里**无害**（只有 U+2028/2029 在 JS 字面量里有坑，
 *          但那也不是 HTML 注入）。
 *      真正的危险是「把 untrusted 文本拼进 HTML 标签」——那由 `Md.Esc`（HTML 转义）与前端的
 *      `U.esc` 负责，不是这两个函数。
 *      ⇒ 本用例的判据不是「Esc 必须转义 `<`>`」（那会改变既有行为、且在 JSON 语境里无意义），
 *        而是**「所有 Esc/EscJs 的调用点都不得把结果拼进 HTML 上下文」**——
 *        一旦将来有人写 `resp = "<div>" + Esc(userText) + "</div>"`，本用例立刻红。
 *
 *   ② C1：壳的 op 分派体**必须有顶层 try/catch**，且失败响应形状前端认得。
 *      起因（真实症状）：`bridge.ReadState()` 读文件被占用/权限异常时抛 ⇒ 异常从分派体逃逸
 *      ⇒ 前端**既不 resolve 也不 reject** ⇒ 一直等到 host.js 的 180 秒桥超时，界面停在 boot 态；
 *      而且壳日志里**没有这一行**（排查者看不到原因）。
 *      判据：
 *        · 分派链必须被包在 try/catch 里（`catch` 里构造 `ok:false` 的结构化响应）；
 *        · 失败响应必须带 `ok:false` + `error`/`err`（前端 host.js `bridge()` 的判据：
 *          `data.ok === false` ⇒ `reject(new Error(data.error || data.err || data.regenError))`）；
 *        · `ReadState()` 必须**读不到就返回 null**（走既有的 Rebuild 兜底）而不是抛。
 *
 * 阴性自证（**有牙齿**）：在**内存里的源码字符串**上做变异
 *   （① 把某处 Esc 的结果拼进 HTML；② 把分派体的 catch 去掉），
 *   证明本用例的判据会红。**磁盘上的源码文件零变异。**
 *
 * 用法：node tests\neg-shell-escape-and-dispatch.cjs
 * 退出码：0=PASS / 1=FAIL
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SHELL = path.join(ROOT, 'src', 'shell', 'CTBShellV2.cs');
const HOST = path.join(ROOT, 'src', 'app', 'js', 'host.js');

let fails = 0, total = 0;
const A = (n, ok, d) => {
  total++;
  console.log(`${ok ? '[OK]  ' : '[FAIL]'} ${n}${d !== undefined ? '  → ' + String(d).slice(0, 260) : ''}`);
  if (!ok) fails++;
};

const readShell = () => fs.readFileSync(SHELL, 'utf8');
const readHost = () => fs.readFileSync(HOST, 'utf8');

/* ════════════ ① Esc / EscJs 的调用点不得进 HTML 上下文 ════════════ */
console.log('═══ ① C4：Esc / EscJs 的输出只进 JSON 字符串值 ═══');

/* 判定"HTML 上下文"的信号：调用结果被拼进含 HTML 标签/属性的字符串里。 */
const HTML_CTX = [
  /<\s*(div|span|script|style|title|body|html|br|b|i|a|p|table|td|th|input|button)\b/i,
  /on[a-z]+\s*=/i,          // 事件属性位
  /\bhref\s*=/i,
  /innerHTML|outerHTML/,
];

function escCallSites(src) {
  /* 逐行找出含 Esc(...)/EscJs(...) 的**可执行**行（跳过纯注释行）。
     ⚠ `Md.Esc`（HTML 转义）与 `HostBridge.Esc`（JSON 转义）是**两个不同的函数**：
       Md.Esc 本身就转义 & < >，它的调用点**本来就是**进 HTML 的
       （`Md.ToHtml` 拼 `<title>` 与表格）⇒ 必须排除，否则会把"正确的那一个"误判成注入点。
       判据：调用点所在的行必须**不是** `Md` 类里的 Esc（那一行的 Esc 调用出现在
       `Md` 静态类的作用域内）——用「该行所在方法是否属于 Md 类」来区分太脆，
       改用更直接的判据：`Md.Esc` 的三个调用点都在 `Md` 类体内，
       而 `HostBridge.Esc` 的调用点都在 `HostBridge` 类体内 ⇒ 按**类作用域**切分后再扫。 */
  const out = [];
  const lines = src.split(/\r?\n/);
  let scope = 'other';
  lines.forEach((line, i) => {
    const t = line.trim();
    /* 类作用域切换（缩进不参与匹配） */
    if (/^(public|internal|private)?\s*(static\s+)?class\s+\w+/.test(t)) {
      scope = /class\s+Md\b/.test(t) ? 'md' : 'other';
    }
    if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return;
    if (!/\bEsc(Js)?\s*\(/.test(line)) return;
    if (scope === 'md') return;              // Md.Esc = HTML 转义，本来就该进 HTML
    out.push({ line: i + 1, text: line });
  });
  return out;
}

function htmlContextHits(sites) {
  const bad = [];
  for (const s of sites) {
    /* 只看**同一次字符串拼接**里、Esc 调用**之前**出现的 HTML 片段
       （Esc 的产物本身落在引号里的 JSON 字符串位置 ⇒ 它前面若已有 HTML 标签/属性位，就是真注入点）。 */
    const idx = s.text.search(/\bEsc(Js)?\s*\(/);
    const before = s.text.slice(0, idx);
    for (const re of HTML_CTX) {
      if (re.test(before)) { bad.push(s.line + ': ' + s.text.trim().slice(0, 140)); break; }
    }
  }
  return bad;
}

const shellSrc = readShell();
const escSites = escCallSites(shellSrc);
const escBad = htmlContextHits(escSites);
A('① Esc/EscJs 调用点数量可解析（> 0）', escSites.length > 0, escSites.length + ' 处');
A('① 所有 Esc/EscJs 调用点都不在 HTML 上下文里（输出只进 JSON 字符串值）',
  escBad.length === 0, escBad.length ? escBad.join(' | ') : escSites.length + ' 处全部合规');

/* ①b：确认"进 HTML 的那个转义函数"确实转义了 < > —— 这是 Esc/EscJs 可以不转义的前提。 */
const mdEsc = /static string Esc\(string s\) \{ return \(s \?\? ""\)\.Replace\("&", "&amp;"\)\.Replace\("<", "&lt;"\)\.Replace\(">", "&gt;"\); \}/.exec(shellSrc);
A('①b Md.Esc（真正进 HTML 的那个）确实转义 & < >', !!mdEsc, mdEsc ? 'Md.Esc 已转义' : '找不到 Md.Esc 的 HTML 转义实现');

/* ①c：Js 侧对齐 —— 前端拿到壳的失败响应后，错误文本会进 toast/innerHTML。
   前端自己用 U.esc 转义（util.js 的 esc 转义 & < > " '）⇒ 壳那边不转义 < > 也不会注入。 */
const utilSrc = fs.readFileSync(path.join(ROOT, 'src', 'app', 'js', 'util.js'), 'utf8');
/* 用字符串判定（正则里出现裸 `>` 在 JS 正则字面量里是合法的，但为了可读性走 includes） */
const utilEscOk = utilSrc.includes("replace(/&/g, '&amp;')")
  && utilSrc.includes("replace(/</g, '&lt;')")
  && utilSrc.includes("replace(/>/g, '&gt;')");
A('①c 前端 U.esc 转义 & < >（壳的错误文本进界面时由它兜住）', utilEscOk, utilEscOk ? 'U.esc 合规' : 'U.esc 形状变了');

/* ════════════ ② 分派体必须有顶层 try/catch ════════════ */
console.log('\n═══ ② C1：分派体顶层兜底 + 前端认得的失败形状 ═══');

const dispatchIdx = shellSrc.indexOf('string DispatchOp(');
A('② 分派链被抽成独立方法 DispatchOp（可整体包 try/catch）', dispatchIdx >= 0, dispatchIdx >= 0 ? '找到 DispatchOp' : '找不到 DispatchOp');

/* 取 **webmessage 分派**的 Task.Run 体（不是托盘菜单那个 —— 壳里有两处 Task.Run：
   一处是 OnWebMessage 的消息分派（本用例要守的），另一处是托盘「全量重建」菜单。
   判据：分派那一处紧跟在 `HostBridge_Extract(raw, "op")` 之后）。 */
const dispatchAnchor = shellSrc.indexOf('HostBridge_Extract(raw, "op")');
A('② webmessage 分派入口在（OnWebMessage 里取 op）', dispatchAnchor >= 0, dispatchAnchor);
const taskIdx = shellSrc.indexOf('System.Threading.Tasks.Task.Run(() =>', dispatchAnchor);
A('② Task.Run 分派体存在', taskIdx >= 0, taskIdx);

const taskBody = taskIdx >= 0 ? shellSrc.slice(taskIdx, shellIdxSafe(shellSrc, taskIdx)) : '';
function shellIdxSafe(s, i) {
  const e = s.indexOf('\n            });', i);
  return e < 0 ? s.length : e;
}
A('② 分派体里有 try { … DispatchOp(…) } catch（顶层兜底在场）',
  /try\s*\{[\s\S]{0,400}?DispatchOp\(/.test(taskBody) && /catch\s*\(Exception/.test(taskBody),
  /DispatchOp\(/.test(taskBody) ? '找到 try/catch' : '缺 try/catch');

/* ②b：catch 里必须构造结构化失败响应（ok:false + error/err），否则前端仍会等超时
   （C# 源码里的字面量长这样：resp = "{\"ok\":false,\"code\":-1,…}" ⇒ 匹配时要带上那个反斜杠） */
A('②b catch 里构造了 {"ok":false,…} 的结构化失败响应',
  /catch\s*\(Exception ex\)\s*\{[\s\S]{0,800}?\\"ok\\":false/.test(taskBody),
  (/\\"ok\\":false/.test(taskBody) ? '找到 ok:false 响应' : '缺结构化失败响应'));

A('②c 失败响应同时带 error 与 err（前端按 error || err 取，两边都能拿到）',
  /\\"error\\":\\"[\s\S]{0,300}?\\"err\\":\\"/.test(taskBody) || /\\"err\\":\\"[\s\S]{0,300}?\\"error\\":\\"/.test(taskBody),
  'error+err');

A('②d 失败响应带非 0 的 code（工具类通道按 code!==0 判失败）',
  /\\"code\\":-1/.test(taskBody) || /\\"code\\":[1-9]/.test(taskBody),
  'code 非 0');

/* ②e：catch 里必须写壳日志（原来这一格连日志都没有 ⇒ 排查看不到原因） */
A('②e catch 里写了壳日志（HostBridge.Log）',
  /catch\s*\(Exception ex\)\s*\{[\s\S]{0,600}?HostBridge\.Log\(/.test(taskBody),
  'HostBridge.Log 在 catch 里');

/* ②f：ReadState 必须读不到就返回 null（走既有的 Rebuild 兜底），不许抛 */
const readStateBody = (() => {
  const i = shellSrc.indexOf('public string ReadState()');
  if (i < 0) return '';
  const e = shellSrc.indexOf('\n        }', i);
  return shellSrc.slice(i, e < 0 ? i + 900 : e);
})();
A('②f ReadState() 存在', readStateBody.length > 0);
A('②g ReadState() 有 try/catch 且读失败返回 null（不抛）',
  /catch\s*\(Exception/.test(readStateBody) && /return null;/.test(readStateBody.split('catch')[1] || ''),
  'catch → return null');
A('②h ReadState() 读失败会写壳日志（留痕，不再无声）',
  /Log\(/.test(readStateBody.split('catch')[1] || ''),
  'Log 在 catch 里');

/* ════════════ ③ 前端 host.js 的判据必须认这个形状 ════════════ */
console.log('\n═══ ③ 前端 host.js 的失败判据 ═══');
const hostSrc = readHost();
A('③ host.js 的 bridge() 会 reject 业务层失败（data.ok === false）',
  /data\s*&&\s*data\.ok\s*===\s*false/.test(hostSrc), 'data.ok === false');
A('③ host.js 取错误文本的字段顺序是 error || err || regenError',
  /data\.error\s*\|\|\s*data\.err\s*\|\|\s*data\.regenError/.test(hostSrc), 'error || err || regenError');

/* ③b：apiFetch 必须有超时（否则服务端挂死时前端永远等） */
A('③b host.js 的 apiFetch 用了 AbortController（网络通道有超时）',
  /function apiFetch\([\s\S]{0,2000}?AbortController/.test(hostSrc), 'AbortController 在 apiFetch 里');
A('③c apiFetch 的超时值是明确写死的（30s，与桥超时 180s 口径协调）',
  /API_FETCH_TIMEOUT_MS\s*=\s*30000/.test(hostSrc), 'API_FETCH_TIMEOUT_MS = 30000');
A('③d 超时抛的是可归因错误（带通道/路径/时长）',
  /服务端请求超时/.test(hostSrc) && /timedOut\s*=\s*true/.test(hostSrc), '可归因');

/* ════════════ ④ 阴性自证（在内存里的源码字符串上变异） ════════════ */
console.log('\n═══ ④ 阴性自证：判据必须真的会红（磁盘源码零变异） ═══');

const before = fs.readFileSync(SHELL, 'utf8');
const beforeHost = fs.readFileSync(HOST, 'utf8');

/* 变异 1：把某个 Esc 的结果拼进 HTML 上下文（模拟"将来有人这么写"） */
const mutatedHtml = shellSrc.replace(
  'resp = "{\\"ok\\":false,\\"error\\":\\"" + EscJs(ex.Message) + "\\"}";',
  'resp = "<div class=\'x\'>" + EscJs(ex.Message) + "</div>";');
A('变异 1 命中了（Esc 的结果被拼进 HTML 标签）', mutatedHtml !== shellSrc);
const mutatedHtmlHits = htmlContextHits(escCallSites(mutatedHtml));
A('★ 阴性 · 把 Esc 的输出拼进 HTML ⇒ 判据 ① 变红',
  mutatedHtmlHits.length > 0, mutatedHtmlHits[0] || '没红（判据没牙齿！）');

/* 变异 2：把分派体的 catch 去掉（模拟"回退到修前"） */
const mutatedCatch = taskBody.replace(/\n\s*catch\s*\(Exception ex\)\s*\{[\s\S]*?\n\s*\}\n/, '\n');
A('变异 2 命中了（分派体没有 catch 了）', mutatedCatch !== taskBody && !/catch\s*\(Exception/.test(mutatedCatch),
  /catch/.test(mutatedCatch) ? '还有 catch' : 'catch 已去掉');
A('★ 阴性 · 分派体没有顶层 catch ⇒ 判据 ② 变红',
  !/try\s*\{[\s\S]{0,400}?DispatchOp\(/.test(mutatedCatch) || !/catch\s*\(Exception/.test(mutatedCatch),
  '已变红');

/* 变异 3：ReadState 去掉 try/catch（模拟"回退到修前"） */
const mutatedRead = shellSrc.replace(
  /public string ReadState\(\)\s*\{[\s\S]*?\n        \}/,
  'public string ReadState()\n        {\n            string p = DataPath("_状态.json");\n            if (!File.Exists(p)) return null;\n            return File.ReadAllText(p, Encoding.UTF8);\n        }');
A('变异 3 命中了（ReadState 又会抛了）', mutatedRead !== shellSrc);
const mrBody = (() => {
  const i = mutatedRead.indexOf('public string ReadState()');
  const e = mutatedRead.indexOf('\n        }', i);
  return mutatedRead.slice(i, e);
})();
A('★ 阴性 · ReadState 去掉保护 ⇒ 判据 ②g 变红',
  !/catch\s*\(Exception/.test(mrBody) || !/return null;/.test((mrBody.split('catch')[1] || '')),
  '已变红');

/* 变异 4：host.js 的 apiFetch 去掉 AbortController（模拟"回退到修前"） */
const mutatedHost = hostSrc.replace(/\s*const ctrl = \(typeof AbortController === 'function'\)[\s\S]*?delete o\.timeoutMs;/, '\n    delete o.timeoutMs;');
A('变异 4 命中了（apiFetch 没有 AbortController 了）', mutatedHost !== hostSrc);
A('★ 阴性 · apiFetch 去掉超时 ⇒ 判据 ③b 变红',
  !/function apiFetch\([\s\S]{0,2000}?AbortController/.test(mutatedHost), '已变红');

/* 变异 5：前端不再认业务层失败（回到"只等超时"的老行为） */
const mutatedHost2 = hostSrc.replace(/if\s*\(data\s*&&\s*data\.ok\s*===\s*false\)\s*\{[\s\S]*?\n\s*\}/, '');
A('变异 5 命中了（前端不认业务层失败了）', mutatedHost2 !== hostSrc);
A('★ 阴性 · 前端不认 ok:false ⇒ 判据 ③ 变红',
  !/data\s*&&\s*data\.ok\s*===\s*false/.test(mutatedHost2), '已变红');

/* ════════════ ⑤ 磁盘源码零变异 ════════════ */
A('所有变异只在内存里做，磁盘上的源码逐字未变',
  fs.readFileSync(SHELL, 'utf8') === before && fs.readFileSync(HOST, 'utf8') === beforeHost);

console.log(`\nRESULT=${fails ? 'FAIL(' + fails + ')' : 'PASS'}  断言=${total}  失败=${fails}`);
process.exit(fails ? 1 : 0);
