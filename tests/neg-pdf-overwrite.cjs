#!/usr/bin/env node
/* 只编译壳内真实 pdf 分支和 JSON 转义方法；打印引擎、UI 派发和路径解析均为临时合成桩。
 * 测试只给临时目录下固定相对路径，不加载题库、不启动桌面壳、不调用 WebView2。 */
'use strict';
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { execFileSync } = require('node:child_process');
const source = fs.readFileSync(path.join(__dirname, '../src/shell/CTBShellV2.cs'), 'utf8');
const csc = ['Framework64', 'Framework'].map(name => path.join(process.env.SystemRoot || '', 'Microsoft.NET', name, 'v4.0.30319', 'csc.exe')).find(p => fs.existsSync(p));
if (!csc && process.platform !== 'win32') { console.log('RESULT=SKIP(需 Windows .NET Framework csc)'); process.exit(0); }
if (!csc) throw new Error('找不到桌面壳要求的 .NET Framework csc.exe');
const base = fs.realpathSync(os.tmpdir());
const scratch = fs.mkdtempSync(path.join(base, 'gn-tmp-' + process.pid + '-'));
const filename = '2026-12-20-学生甲-重做卷-1637.pdf';
let total = 0, failed = 0;
function A(name, ok, detail) {
  total++; if (!ok) failed++;
  console.log((ok ? '[OK] ' : '[FAIL] ') + name + (ok ? '' : ' → ' + JSON.stringify(detail)));
}
function section(start, end) {
  const i = source.indexOf(start), j = source.indexOf(end, i + start.length);
  if (i < 0 || j < 0) throw new Error('不能抽取真实壳逻辑：' + start);
  return source.slice(i, j);
}
function replaceOnce(text, anchor, replacement) {
  if (text.split(anchor).length !== 2) throw new Error('变异锚点缺失或不唯一：' + anchor);
  return text.replace(anchor, replacement);
}
function compile(label, branch) {
  const folder = path.join(scratch, label); fs.mkdirSync(folder);
  const esc = section('static string EscJs(string s)', '// ---- 托盘 ----');
  const code = [
    "using System;",
    "using System.IO;",
    "using System.Threading;",
    "using System.Threading.Tasks;",
    "using System.Text;",
    "using Microsoft.Web.WebView2.Core;",
    "namespace Microsoft.Web.WebView2.Core {",
    "    class CoreWebView2PrintSettings { public bool ShouldPrintHeaderAndFooter; public string HeaderTitle, FooterUri; }",
    "}",
    "static class HostBridge { public static void Log(string s) {} }",
    "class Stub : SynchronizationContext",
    "{",
    "    static readonly Stub bridge = new Stub(), wv = bridge;",
    "    Stub CoreWebView2 { get { return this; } }",
    "    Stub Environment { get { return this; } }",
    "    static string scenario, requested, actual;",
    "    static int calls;",
    "    static bool headers;",
    "    static Action queued;",
    "    static readonly TaskCompletionSource<bool> late = new TaskCompletionSource<bool>();",
    "    static readonly ManualResetEvent completed = new ManualResetEvent(false);",
    "    public override void OperationCompleted() { completed.Set(); }",
    "    static string ExtractStringTop(string raw, string key) { return key == \"title\" ? \"合成卷\" : raw; }",
    "    bool TryResolveInsideRoot(string rel, out string abs, out string why)",
    "    { abs = requested = Path.GetFullPath(rel); why = null; return true; }",
    "    static void BeginInvoke(Action fn) { if (scenario == \"queued\") queued = fn; else fn(); }",
    "    CoreWebView2PrintSettings CreatePrintSettings() { return new CoreWebView2PrintSettings(); }",
    "    Task<bool> PrintToPdfAsync(string file, CoreWebView2PrintSettings ps)",
    "    {",
    "        calls++; actual = file;",
    "        headers = ps != null && ps.ShouldPrintHeaderAndFooter && ps.HeaderTitle == \"合成卷\" && ps.FooterUri == \" \";",
    "        if (scenario == \"missing\") return Task.FromResult(true);",
    "        if (scenario == \"race\") File.WriteAllText(requested, \"other\");",
    "        File.WriteAllText(file, scenario == \"empty\" ? \"\" : \"new-pdf\");",
    "        if (scenario == \"throw\") throw new IOException(\"合成输出错误\");",
    "        if (scenario == \"late\") return late.Task;",
    "        return Task.FromResult(scenario != \"failed\");",
    "    }",
    esc,
    "    static string Export(string raw)",
    "    {",
    "        string op = \"pdf\", resp = null;",
    branch,
    "        return resp;",
    "    }",
    "    static void Main(string[] args)",
    "    {",
    "        Console.OutputEncoding = new UTF8Encoding(false);",
    "        SetSynchronizationContext(bridge);",
    "        scenario = args[0];",
    "        string answer = Export(args[1]);",
    "        if (queued != null) queued();",
    "        if (scenario == \"late\") { File.WriteAllText(actual, \"late-pdf\"); late.SetResult(true); }",
    "        if ((calls > 0 || queued != null) && !completed.WaitOne(5000)) throw new Exception(\"异步回调未完成\");",
    "        Console.WriteLine(answer);",
    "        Console.WriteLine(calls);",
    "        Console.WriteLine(actual ?? \"-\");",
    "        Console.WriteLine(headers);",
    "    }",
    "}",
  ].join('\n');
  fs.writeFileSync(path.join(folder, 'Fixture.cs'), code, 'utf8');
  execFileSync(csc, ['/nologo', '/target:exe', '/codepage:65001', '/out:Fixture.exe', 'Fixture.cs'], { cwd: folder, timeout: 30000 });
  return scenario => {
    const cwd = path.join(folder, scenario); fs.mkdirSync(cwd);
    const rel = path.join('组卷', filename), target = path.join(cwd, rel), dir = path.dirname(target);
    if (scenario === 'existing') { fs.mkdirSync(dir); fs.writeFileSync(target, 'original'); }
    const out = execFileSync(path.join(folder, 'Fixture.exe'), [scenario, rel], { cwd, encoding: 'utf8', timeout: 15000 });
    const [answer, calls, actual, headers] = out.trim().split(/\r?\n/);
    return { result: JSON.parse(answer), calls: Number(calls), actual, headers: headers === 'True', rel, target, dir,
      content: fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null,
      leftovers: fs.existsSync(dir) ? fs.readdirSync(dir).filter(x => x !== filename) : [] };
  };
}

const collision = event => event.result.ok === false && /同名.*下一分钟/.test(event.result.error);
const protectedRace = event => event.content === 'other' && collision(event) && !event.leftovers.length;
try {
  const op = section('if (op == "pdf")', 'else if (op == "printDirect")');
  const branch = replaceOnce(op, 'tcs.Task.Wait(60000)', 'tcs.Task.Wait(30)');  // 只缩短超时，打印回调由测试显式释放
  const run = compile('normal', branch);
  const first = run('saved');
  A('成功只发布非空成品，回执路径和字节与实际输出相符', first.result.ok === true && first.result.path === first.rel &&
    Number(first.result.bytes) === Buffer.byteLength('new-pdf') && first.content === 'new-pdf' && !first.leftovers.length, first);
  A('打印引擎只接触同目录临时文件，保留卷名、页码开关和空白页脚', first.calls === 1 && first.headers &&
    first.actual !== first.target && path.dirname(first.actual) === first.dir, first);
  const existing = run('existing');
  A('同名卷保留原字节，提示下一分钟，不启动输出', existing.calls === 0 && existing.content === 'original' &&
    collision(existing) && !existing.leftovers.length, existing);
  const raced = run('race');
  A('渲染期间另一导出先落盘，不覆盖、回报冲突并清理临时件', raced.calls === 1 && protectedRace(raced), raced);
  for (const [scenario, label] of [['empty', '引擎返回成功但文件为空'], ['missing', '返回成功但未写文件'],
    ['throw', '写到一半抛错'], ['failed', '写到一半返回失败'], ['late', '超时后引擎才写完'], ['queued', '超时后 UI 才执行']]) {
    const out = run(scenario);
    const timedOut = scenario === 'late' || scenario === 'queued';
    A(label + '：显式失败，不留成品或临时文件', out.result.ok === false && !!out.result.error &&
      (!timedOut || out.result.error.includes('超时')) && out.calls === (scenario === 'queued' ? 0 : 1) &&
      out.content === null && !out.leftovers.length, out);
  }
  /* 阴性：在沙盒里把最终发布改为可覆盖拷贝，必须重现抢写丢卷。 */
  const broken = compile('mutated', replaceOnce(branch, 'File.Move(tmpPdf, abs);', 'File.Copy(tmpPdf, abs, true);'));
  const overwritten = broken('race');
  A('阴性：允许覆盖后，抢先生成的原件被覆盖，原判据确实能抓到', overwritten.content === 'new-pdf' && !protectedRace(overwritten), overwritten);
} finally {
  if (path.dirname(scratch) !== base || fs.realpathSync(scratch) !== scratch) throw new Error('临时目录已变化，拒绝清理');
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log('RESULT=' + (failed ? 'FAIL' : 'PASS') + ' 断言=' + total + ' 失败=' + failed);
process.exitCode = failed ? 1 : 0;
