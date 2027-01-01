// ============================================================================
// 错题本桌面壳（CTB Shell V2）— 正式版 2.0（2026-10-12 由试用转正，v1 已归档至 _archive\v1-20261012）
// 加载 file:///…/v2/index.html（v1 时代旧布局；现为 AppRoot\index.html）。
// 本目录自足：ctb.ico、wv2-sdk、运行库均在 _桌面v2 内，不再依赖 v1 的 _桌面\。
//
// 桥协议（JS 发 {id,op,payload}；壳回 {ctb:'resp',id,ok,data}；事件 {ctb:'evt'}）：
//   hello          → {version:"2.0"}
//   state          → _状态.json 原文（缺失触发全量重建）
//   regen          → 重跑 生成状态.mjs（Node 生成器；PowerShell 版已退役），返回新状态包
//   pendingResolve → payload.resolves=[{id,action,answer}] → _待确认.mjs 同步 + 刷 pending → {ok,results,state}
//   pendingAdd     → payload 扁平字符串 → _待确认.mjs 加 + 刷 pending → {ok,newId,state,toolOut}
//   mark           → payload.action∈{组卷,批改,撤批,归档,撤归档,状态} + 扁平 flag → _标记复习.mjs → {ok,code,out,err}
//   recipe         → payload.action∈{清单,收件箱,找图,组装,校验,自检,指纹} + 扁平 flag → _配方.mjs → {ok,code,out,err}
//                    （code 是工具的**真实退出码**：校验通过=0 / 拒收=1 / 参数错=2；2026-10-29 R2 修）
//   readFile       → payload.path（题库根内相对路径）→ {ok,text}
//   openFile       → payload.path → 类型准入（图片/pdf 交系统程序；.md 走内置阅读器；其余只"定位文件"）
//                    → 真打开才 {ok:true}；不存在/系统程序打不开/类型被拒 → {ok:false,error}（R3/R4）
//   quit           → 退出
// 安全：只读/只跑「既有 CLI 工具」，壳自身不解析/改写任何 JSON 真源；mark/pending 全走唯一写入入口。
// ============================================================================
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace CTBShell2
{
    public class HostBridge
    {
        /* ════════════════════════════════════════════════════════════════════════
           ★ 2026-10-23 两个根分离（架构设计 §2.1）：程序与数据物理分开
              AppRoot  = exe 所在目录（程序：exe / dll / index.html / tools\）——只读
              DataRoot = 用户库（_状态.json 与各工具的真源）——可读可写
           老实现只有一个 Root，程序和数据都从它推导，于是连带四个死结：
             · 装进 Program Files 写不了；· 一份程序只能配一份数据；
             · 升级必须覆盖用户数据；· 靠「九年级 / 七年级-某某」这种目录名自证自己是题库根，
               陌生人换个名字就认不出来，然后掉进"上溯一级"的静默兜底，指向无关目录。
           现在：**两者永不互相推导** —— 程序文件只从 AppRoot 找，用户数据只从 DataRoot 读写。
           ════════════════════════════════════════════════════════════════════════ */

        /// <summary>程序目录 = exe 所在目录。只读，绝不往里写用户数据。</summary>
        public static readonly string AppRoot = ResolveAppRoot();

        /// <summary>用户库目录。所有写操作只落这里。</summary>
        public static readonly string DataRoot = ResolveDataRoot();

        static string ResolveAppRoot()
        {
            try { return Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory); }
            catch
            {
                try { return Path.GetFullPath(Path.GetDirectoryName(Application.ExecutablePath)); }
                catch { return "."; }
            }
        }

        /* DataRoot 优先级：CTB_DATA 环境变量 > AppRoot\..\数据 > AppRoot\数据 > AppRoot（老布局）。
           最后那条兜底是给"程序与数据还混在一个目录"的老库用的 —— 迁移期只读兼容，老库一行不改。 */
        static string ResolveDataRoot()
        {
            try
            {
                string env = Environment.GetEnvironmentVariable("CTB_DATA");
                if (!string.IsNullOrEmpty(env)) return Path.GetFullPath(env);
            }
            catch { }
            try
            {
                string up1 = Path.GetFullPath(Path.Combine(AppRoot, ".."));
                string cand = Path.Combine(up1, "数据");
                if (Directory.Exists(cand)) return cand;
                cand = Path.Combine(AppRoot, "数据");
                if (Directory.Exists(cand)) return cand;
            }
            catch { }
            return AppRoot;   // 老布局：程序与数据同目录
        }

        /* 工具脚本查找：返回**第一个存在的**；都不存在就返回新布局路径，让报错信息指向正确位置。
           三个候选（顺序即优先级）：
             ① <AppRoot>\tools\           发布包（运行区 app\tools\）
             ② <AppRoot>\..\tools\        开发区（<仓库>\src\app 的上一级 = <仓库>\src\tools\）
             ③ <DataRoot>\<文件名>         老布局（程序与数据同目录，工具散在库根）
           ★ 2026-10-23：补 ② 之前，开发态 AppRoot\tools 不存在 ⇒ 直接落到 ③，
             而当时 DataRoot 是冻结区，库根里正好躺着**旧工具副本** ⇒ 开发态一直"碰巧能跑"，
             实际执行的是冻结区 2026-10-16/21 的旧版工具（开发版是 10-23）。
             换成运行区库（纯数据、根目录无工具）后当场 Cannot find module。
             ② 与 _库根.mjs 的 TOOL_DIR 同口径（工具住在 <AppRoot>\tools 或 <仓库>\src\tools）。 */
        public static string ToolPath(string fileName)
        {
            try
            {
                string p = Path.Combine(AppRoot, "tools", fileName);
                if (File.Exists(p)) return p;
                p = Path.Combine(Path.GetFullPath(Path.Combine(AppRoot, "..")), "tools", fileName);
                if (File.Exists(p)) return p;
                p = Path.Combine(DataRoot, fileName);
                if (File.Exists(p)) return p;
            }
            catch { }
            return Path.Combine(AppRoot, "tools", fileName);
        }

        /// <summary>数据文件绝对路径（一律落在 DataRoot 内）。</summary>
        public static string DataPath(string fileName) { return Path.Combine(DataRoot, fileName); }

        /* 程序自己的临时数据（日志 / WebView2 用户数据 / 中转文件）→ %LOCALAPPDATA%\拾光小册\
           为什么不放 AppRoot：程序目录可能只读（Program Files / U 盘只读），写那里会失败。 */
        public static string UserDataDir
        {
            get
            {
                try
                {
                    string b = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                    if (string.IsNullOrEmpty(b)) b = Path.GetTempPath();
                    return Path.Combine(b, "拾光小册");
                }
                catch { return Path.GetTempPath(); }
            }
        }

        // 写串行闸：regen/pendingResolve/pendingAdd/mark 全部排队执行（生成器实测 ~10 秒，并发必互踩）
        public static readonly System.Threading.SemaphoreSlim WriteGate = new System.Threading.SemaphoreSlim(1, 1);

        /* ★ 日志轮转（2026-10-12 加）：原先只有 AppendAllText，永不删 —— 长跑必然膨胀。
           超过阈值就把当前文件改名为 .1（只保留一代），再新建。
           阈值可由 CTB_LOG_MAX_MB 覆盖（MB），默认 5。 */
        static long ComputeLogMaxBytes()
        {
            try {
                long mb = 5;
                string s = Environment.GetEnvironmentVariable("CTB_LOG_MAX_MB");
                long t;
                if (!string.IsNullOrEmpty(s) && long.TryParse(s, out t) && t > 0) mb = t;
                return mb * 1024L * 1024L;
            } catch { return 5L * 1024L * 1024L; }
        }
        static readonly long LogMaxBytes = ComputeLogMaxBytes();

        static string LogPath { get { return Path.Combine(UserDataDir, "shell.log"); } }
        /* ★ 2026-10-30 加：日志必须「写不进去也不静默」。
           事件（用户报障「双击没反应 + 初始化失败」，2026-10-30）：查
           %LOCALAPPDATA%\拾光小册\shell.log，**一条新记录都没有** —— 旧实现把写失败
           整条吞进 `catch { }`，于是「日志缺失」本身把唯一的线索抹掉了，排查只能猜。
           写失败的真实成因是程序跑在 Windows **低完整性**上下文里（详见 InitWeb 的注释），
           但这不是唯一成因：权限、磁盘满、杀软独占句柄都会这样。所以按顺序试三个落点：
             ① %LOCALAPPDATA%\拾光小册\shell.log   正常情况（程序自己的临时数据）
             ② <程序目录>\shell.log                 程序目录可写时的退路
             ③ %TEMP%\拾光小册-shell.log            全都写不进时的最后退路
           三条全失败 ⇒ 原因进 LastLogError，由启动失败对话框带出来，不再无声。 */
        public static string LastLogError = null;
        static string LogTarget(int i)
        {
            if (i == 0) return LogPath;
            if (i == 1) return Path.Combine(AppRoot, "shell.log");
            return Path.Combine(Path.GetTempPath(), "拾光小册-shell.log");
        }
        public static void Log(string s)
        {
            string line = DateTime.Now.ToString("HH:mm:ss.fff ") + s + "\r\n";
            var errs = new StringBuilder();
            for (int i = 0; i < 3; i++)
            {
                string p;
                try { p = LogTarget(i); }
                catch (Exception ex) { errs.Append("[").Append(i).Append("] ").Append(ex.Message).Append("; "); continue; }
                try
                {
                    Directory.CreateDirectory(Path.GetDirectoryName(p));
                    try
                    {
                        var fi = new FileInfo(p);
                        if (fi.Exists && fi.Length > LogMaxBytes)
                        {
                            string old = p + ".1";
                            try { if (File.Exists(old)) File.Delete(old); } catch { }
                            File.Move(p, old);      // 只保留一代，避免轮转文件自己无限堆
                        }
                    }
                    catch { }
                    File.AppendAllText(p, line, Encoding.UTF8);
                    if (i > 0) LastLogError = "日志已降级写入：" + p + "（前面的落点写不进去：" + errs + "）";
                    return;
                }
                catch (Exception ex)
                {
                    errs.Append("[").Append(p).Append("] ").Append(ex.GetType().Name).Append(": ").Append(ex.Message).Append("; ");
                }
            }
            LastLogError = "日志三个落点都写不进去：" + errs;
        }

        /* ⚠ 2026-12-01（C1 修复·读侧兜底）：此前 `File.ReadAllText` **没有**任何保护 ——
           文件被占用（杀毒/同步盘/索引器）、权限不足、编码异常、磁盘错 ⇒ 直接抛 IOException/
           UnauthorizedAccessException。而 `op=="state"` 走的就是这里 ⇒ 抛异常 ⇒ **前端既不 resolve
           也不 reject**，一直等到 host.js 的 180 秒桥超时，界面停在 boot 态（用户只看到"转圈"）；
           壳日志里也**没有这一行**（分派体没有顶层 try/catch，异常直接飞出去）⇒ 用户与排查者都看不到原因。

           修法：**读不到就返回 null**，让调用方走既有的兜底路径 ——
             · `op=="state"`：null ⇒ 走 `bridge.Rebuild()`（空库给空状态包 / 有库则重跑生成器）；
             · `CreateStudent` / `ConflictResolve`：null ⇒ 不拼 state（前端自己重读）。
           ⚠ 语义边界：**只把"读不出来"降级成 null，不把"读到了空内容"当成功** ——
             空文件（0 字节）读出来是 ""，那不是 null，调用方照旧按"状态包畸形"处理，不静默放过。 */
        public string ReadState()
        {
            string p = DataPath("_状态.json");
            try
            {
                if (!File.Exists(p)) return null;
                return File.ReadAllText(p, Encoding.UTF8);
            }
            catch (Exception ex)
            {
                /* 读失败必须**留痕**（原来这一格连日志都没有 ⇒ 排查只能靠猜）：
                   记下类型+消息+路径，不抛 —— 抛了就是 C1 描述的"前端永远等超时"。 */
                Log("ReadState FAILED " + p + " ← " + ex.GetType().Name + ": " + ex.Message);
                return null;
            }
        }

        /* 空库兜底（2026-10-23）：DataRoot 里**既没有 _状态.json、也没有任何数据真源迹象**时，
           返回一个形状合法的空状态包，让界面正常渲染"还没有错题"而不是红屏。
           落点是架构设计 §5.2「空库也能正常显示（现在这里是红屏）」。
           ⚠ 只在"真的什么都没有"时生效：只要还有 _待确认.json / 学生目录 / 索引，
             就绝不冒充空库 —— 那等于把用户数据静默藏起来。 */
        public static bool LibraryIsEmpty()
        {
            try
            {
                if (File.Exists(DataPath("_状态.json"))) return false;
                if (File.Exists(DataPath("_待确认.json"))) return false;
                if (File.Exists(DataPath("_索引.json"))) return false;
                if (File.Exists(DataPath("library.json"))) return false;
                string[] names = { "students", "九年级", "数据" };
                foreach (string n in names)
                {
                    if (Directory.Exists(Path.Combine(DataRoot, n))) return false;
                }
                /* ★ 2026-10-23（用户实测 BUG#1 的第二层）：**按"有没有索引"判空，而不是按固定目录名**。
                   起因：上面那份硬编码目录名只覆盖历史库（students/九年级/数据），而"新建学生"
                   建出来的目录叫 `<年级>-<姓名>`（如 `七年级-小明`）—— 判空看不见它 ⇒ 建完学生后
                   重建仍走"空库兜底"，界面永远显示 0 个孩子（实测：磁盘已写对、界面不更新）。
                   现在与 生成状态.mjs 的 findIndexes 同口径：任意一层或两层的目录里有 `_索引.json`
                   就说明库里有数据。下划线/点开头是程序保留区，跳过。 */
                foreach (string d in Directory.GetDirectories(DataRoot))
                {
                    string name = Path.GetFileName(d);
                    if (name.StartsWith("_") || name.StartsWith(".")) continue;
                    if (File.Exists(Path.Combine(d, "_索引.json"))) return false;
                    try
                    {
                        foreach (string sub in Directory.GetDirectories(d))
                        {
                            if (File.Exists(Path.Combine(sub, "_索引.json"))) return false;
                        }
                    }
                    catch { }
                }
                return true;
            }
            catch { return false; }
        }

        /* 程序版本串：打包时 scripts\build-release.ps1 会在程序根生成 版本.json。
           开发态没打包就返回 "dev" —— 与前端 js/version.js 的兜底口径一致。 */
        public static string AppVersionString()
        {
            try
            {
                string p = Path.Combine(AppRoot, "版本.json");
                if (File.Exists(p))
                {
                    string tj = File.ReadAllText(p, Encoding.UTF8).TrimStart('\uFEFF');
                    Match m = Regex.Match(tj, "\"version\"\\s*:\\s*\"([^\"]{1,32})\"");
                    if (m.Success) return m.Groups[1].Value;
                }
            }
            catch { }
            return "dev";
        }

        /* 端口真源（2026-10-29 R2 SC-09 / SC-07）：程序根 `端口.json` 的 default 字段。
           为什么选"一处 JSON + 各方读取"而不是共享一个模块：
             · C# 壳读不了 .mjs 常量；前端（file:// 打开的页面）既不能 import Node 模块、
               也不能 fetch 本地 json（跨源被禁）⇒ 三端唯一共同可读的介质就是**程序目录下的一份 json**
               （本仓已有同款先例：`版本.json`，同样由 C# 读、由打包脚本生成）。
             · 前端那一端由壳注入（AddScriptToExecuteOnDocumentCreatedAsync 的
               window.__ctbPortDefault）与 hello 回执两条路带过去，见 ResolveSrvPort 的调用点。
           口径：CTB_PORT 环境变量**优先**（回归用例要起独立端口实例，这是唯一合法的临时覆盖）；
           真源读不到 ⇒ **不猜**，返回 null（http 导航白名单随之整个关掉：fail-loud 记日志 + fail-safe 拒绝）。
           ⚠ 这里绝不再写一个"默认 7187"的兜底 —— 各处各写一份默认值正是本条缺陷的根因。 */
        static string _srvPortCache = null;
        static bool _srvPortResolved = false;
        public static string ResolveSrvPort()
        {
            if (_srvPortResolved) return _srvPortCache;
            _srvPortResolved = true;
            _srvPortCache = ReadSrvPort();
            return _srvPortCache;
        }
        static string ReadSrvPort()
        {
            string env = Environment.GetEnvironmentVariable("CTB_PORT");
            if (!string.IsNullOrEmpty(env) && Regex.IsMatch(env, "^[0-9]{1,5}$")) return env;
            string p = Path.Combine(AppRoot, "端口.json");
            try
            {
                if (!File.Exists(p)) { Log("端口真源缺失：" + p + "（http 导航白名单关闭，本机服务端通道不可用）"); return null; }
                string tj = File.ReadAllText(p, Encoding.UTF8).TrimStart('\uFEFF');
                Match m = Regex.Match(tj, "\"default\"\\s*:\\s*([0-9]{1,5})");
                if (m.Success) return m.Groups[1].Value;
                Log("端口真源形状异常（读不到 default 数字）：" + p);
            }
            catch (Exception ex) { Log("端口真源读取失败：" + p + " ← " + ex.Message); }
            return null;
        }

        public static string EmptyState()
        {
            string ts = DateTime.Now.ToString("yyyy-MM-ddTHH:mm:sszzz");
            return "{\"version\":1,\"generatedAt\":\"" + ts + "\",\"empty\":true"
                 + ",\"data\":[],\"papers\":[]"
                 + ",\"blindFresh\":{},\"figState\":{},\"admit\":{}"
                 + ",\"pending\":{\"items\":[],\"open\":0,\"byAsk\":{},\"ids\":[]}"
                 + ",\"_pendingSrc\":{}"
                 + ",\"dataHealth\":{\"data\":\"ok\",\"pending\":\"ok\",\"blindFresh\":\"ok\",\"figState\":\"ok\"}}";
        }

        // ---- op: state / regen ----
        // 机器级重建互斥：跨进程串行（防「页面 regen + 外部手跑生成器」并写同一文件——2026-10-08 实测竞态会写坏 _状态.json）
        static readonly System.Threading.Mutex RegenMachineMutex = new System.Threading.Mutex(false, @"Global\CTB-Regen-Mutex");
        public string Rebuild()
        {
            if (!WriteGate.Wait(1200000)) return "{\"ok\":false,\"regenError\":\"等待写入闸超时（另有落库/重建在跑）\"}";
            bool held = false;
            try
            {
                try { held = RegenMachineMutex.WaitOne(TimeSpan.FromMinutes(10)); }
                catch (AbandonedMutexException) { held = true; }   // 上一持有者崩溃：接管即视为拿到
                if (!held) return "{\"ok\":false,\"regenError\":\"另一进程正在重建（等待 10 分钟仍占用），稍后再试\"}";
                /* ★ 2026-12-01（C2 清理）：状态生成器**只有 Node 版一个**（`生成状态.mjs`）。
                   此前这里还有一条"退回老的 `_生成首页.ps1`"的分支，但**那个文件全仓 0 命中、已不存在**
                   （PowerShell 生成器早已退役，见 src\app\js\shell.js:136-138 的同源注释）
                   ⇒ `hasPs1` 恒 false ⇒ 那整段 PowerShell 分支**永不执行**（纯死代码），
                   而且报错文案只提 `生成状态.mjs`、不提 ps1 ⇒ 排查者会去找一个**不存在的文件**。
                   现在：删掉 `genPs1`/`hasPs1` 与整段 PowerShell 分支，只留 Node 一条路。
                   ⚠ 行为逐字不变：`hasMjs` 路径（跑生成器 → 读状态包）的动作与顺序**完全没动**；
                     唯一的变化是"生成器不存在"时的报错仍然只提 `生成状态.mjs`（与改前一致）。 */
                string genMjs = ToolPath("生成状态.mjs");
                bool hasMjs = File.Exists(genMjs);

                /* ★ 2026-10-23：**空库先判空，再决定要不要跑生成器**。
                   原先只有"连生成器都找不到"才走空库兜底；库是空的但生成器在时照样跑生成器。
                   而生成器自己算库根（_库根.mjs）与壳算 DataRoot 是两套推导，在"开发树 / 首次运行"
                   这种既非发布布局、也非老布局的场景下会算到**不同目录** ⇒ 生成器把状态包写到 A，
                   壳却去 B 读 ⇒ 界面红屏「状态包形态异常（缺 data 数组）」。
                   实测场景：刚 clone 完按 README 直接跑 src\app\拾光小册.exe（没有 数据\ 目录）。
                   现在：库确实是空的就直接给形状合法的空状态包 —— 界面正常显示"还没有错题"，
                   这也正是架构设计 §5.2 的要求。判空仍然严格（见 LibraryIsEmpty：有任何真源就不算空）。 */
                if (LibraryIsEmpty()) { Log("regen: 空库 → 返回空状态包（不跑生成器）"); return EmptyState(); }

                if (!hasMjs)
                {
                    throw new Exception("找不到状态生成器：期望 " + genMjs + "（库里有数据却没有生成器，拒绝冒充空库）");
                }
                Log("regen: 走 Node 生成器 " + genMjs);
                /* ★ 2026-12-01（P0·用户报障「重建后仍无 _状态.json」·开发模式必现）：
                   **必须把库根显式注入子进程**（CTB_DATA = DataRoot）。
                   起因：生成器自己算库根（`_库根.mjs` 的四级回退：CTB_DATA > <AppRoot>\..\数据 >
                   <AppRoot>\数据 > AppRoot），而壳这边算的是自己的 `DataRoot`（同一套优先级，
                   但**起点不同**：生成器的 AppRoot = 工具目录的上一级）。
                   在**开发模式**下（跑的是 <仓库>\src\app\拾光小册.exe，工具在 <仓库>\src\tools\），
                   生成器的 AppRoot = <仓库>\src ⇒ 四级回退落到第 ④ 条
                   「拒绝把源码树当作库根」⇒ **硬失败**（那条判据本身是对的：
                   静默写进源码树会污染仓库）⇒ 状态包没重建 ⇒ 壳 `ReadState()` 读不到
                   ⇒ 界面弹「重建后仍无 _状态.json」。
                   修法：这里显式传库根（`forceDataRoot`），让生成器与壳**必定**指向同一个库。
                   ⚠ 发布包模式下 CTB_DATA 也照样传 = 无害（指向同一个 DataRoot），
                     且让"壳以为库在 A、工具以为库在 B"这一类漂移**从根上不可能发生**。 */
                {
                    int gcode; string gerr;
                    string gout = RunNodeCapture(new[] { genMjs }, 300000, DataRoot, out gcode, out gerr);
                    if (gcode == 124) throw new Exception("node 生成器 300s 未退出，已强制结束");
                    /* 各门禁的业务拒绝由生成器内部消费。生成器本身异常退出时，
                       不得把磁盘上残留的旧快照作为本轮重建成功的证据。 */
                    if (gcode != 0)
                    {
                        string why = ((gerr ?? "").Trim().Length > 0 ? gerr.Trim() : (gout ?? "").Trim());
                        throw new Exception("状态生成器失败（退出码 " + gcode + "）：" + (why.Length > 600 ? why.Substring(0, 600) + "…" : why));
                    }
                }
                string s = ReadState();
                if (s == null) throw new Exception("重建后仍无 _状态.json（生成器退出码正常，但库 " + DataRoot + " 里没有 _状态.json）");
                return s;
            }
            catch (Exception ex)
            {
                return "{\"ok\":false,\"regenError\":\"" + Esc(ex.Message) + "\"}";
            }
            finally { if (held) { try { RegenMachineMutex.ReleaseMutex(); } catch { } } WriteGate.Release(); }
        }

        // ---- op: pendingResolve（与 v1 同契约，页面两版通用）----
        public string PendingResolve(string payload)
        {
            string results = "[]";
            if (!WriteGate.Wait(1200000)) return "{\"ok\":false,\"error\":\"等待写入闸超时（另有落库/重建在跑）\"}";
            bool held = false;
            try
            {
                try { held = RegenMachineMutex.WaitOne(TimeSpan.FromMinutes(10)); } catch (AbandonedMutexException) { held = true; }
                if (!held) return "{\"ok\":false,\"error\":\"另一进程正在重建/刷盘，稍后再试\"}";
                string tmp = Path.Combine(Path.GetTempPath(), "gn-pending-" + DateTime.Now.Ticks + ".json");
                Log("pendingResolve tmp=" + tmp);
                string pkg = "{\"exportedAt\":\"" + DateTime.UtcNow.ToString("o") + "\",\"tool\":\"gn-shell\",\"resolves\":" + ExtractArray(payload, "resolves") + "}";
                File.WriteAllText(tmp, pkg, new UTF8Encoding(false));
                try
                {
                    /* 写入动作必须检查真实退出码：RunNode 的既有 0/1
                       （门禁通过/有未通过项）语义保留给其它调用方，不能用于办结。 */
                    int syncCode; string syncErr;
                    string out1 = RunNodeRaw(new[] { ToolPath("_待确认.mjs"), "同步", "--file", tmp }, 180000, out syncCode, out syncErr);
                    if (syncCode != 0)
                        throw new Exception("待办同步失败（退出码 " + syncCode + "）：" +
                            ((syncErr ?? "").Trim().Length > 0 ? syncErr.Trim() : (out1 ?? "").Trim()));
                    results = ParseResults(out1);
                }
                finally { try { File.Delete(tmp); } catch { } }
                int refreshCode; string refreshErr;
                string out2 = RunNodeRaw(new[] { ToolPath("_状态刷新.mjs"), "pending" }, 120000, out refreshCode, out refreshErr);
                if (refreshCode != 0)
                    throw new Exception("待办状态刷新失败（退出码 " + refreshCode + "）：" +
                        ((refreshErr ?? "").Trim().Length > 0 ? refreshErr.Trim() : (out2 ?? "").Trim()));
                return "{\"ok\":true,\"results\":" + results + ",\"state\":" + out2 + "}";
            }
            catch (Exception ex)
            {
                return "{\"ok\":false,\"error\":\"" + Esc(ex.Message) + "\"}";
            }
            finally { if (held) { try { RegenMachineMutex.ReleaseMutex(); } catch { } } WriteGate.Release(); }
        }

        // ---- op: pendingAdd → _待确认.mjs 加（字段全走白名单 flag）----
        public string PendingAdd(string payload)
        {
            if (!WriteGate.Wait(1200000)) return "{\"ok\":false,\"error\":\"等待写入闸超时（另有落库/重建在跑）\"}";
            bool held = false;
            try
            {
                try { held = RegenMachineMutex.WaitOne(TimeSpan.FromMinutes(10)); } catch (AbandonedMutexException) { held = true; }
                if (!held) return "{\"ok\":false,\"error\":\"另一进程正在重建/刷盘，稍后再试\"}";
                var args = new List<string> { ToolPath("_待确认.mjs"), "加" };
                AddFlag(args, payload, "student", "--student");
                AddFlag(args, payload, "subject", "--subject");
                AddFlag(args, payload, "card", "--card");
                AddFlag(args, payload, "kind", "--kind");
                AddFlag(args, payload, "ask", "--ask");
                AddFlag(args, payload, "q", "--q");
                AddFlag(args, payload, "detail", "--detail");
                AddFlag(args, payload, "source", "--source");
                AddFlag(args, payload, "date", "--date");
                AddFlag(args, payload, "qref", "--qref");
                AddFlag(args, payload, "box", "--box");
                AddFlag(args, payload, "evidence", "--evidence");
                int addCode; string addErr;
                string out1 = RunNodeRaw(args.ToArray(), 120000, out addCode, out addErr);
                if (addCode != 0)
                    throw new Exception("待办添加失败（退出码 " + addCode + "）:" +
                        ((addErr ?? "").Trim().Length > 0 ? addErr.Trim() : (out1 ?? "").Trim()));
                int refreshCode; string refreshErr;
                string out2 = RunNodeRaw(new[] { ToolPath("_状态刷新.mjs"), "pending" }, 120000, out refreshCode, out refreshErr);
                if (refreshCode != 0)
                    throw new Exception("待办状态刷新失败（退出码 " + refreshCode + "）:" +
                        ((refreshErr ?? "").Trim().Length > 0 ? refreshErr.Trim() : (out2 ?? "").Trim()));
                string newId = "";
                Match m = Regex.Match(out1 ?? "", "(?m)^\\s*已加\\s+(T[0-9]{3,})\\b");
                if (!m.Success) throw new Exception("待办添加已退出成功，但 stdout 中缺少「已加 T编号」回执，不能确认新编号。");
                newId = m.Groups[1].Value;
                return "{\"ok\":true,\"newId\":\"" + newId + "\",\"toolOut\":\"" + Esc(TrimTail(out1)) + "\",\"state\":" + out2 + "}";
            }
            catch (Exception ex)
            {
                return "{\"ok\":false,\"error\":\"" + Esc(ex.Message) + "\"}";
            }
            finally { if (held) { try { RegenMachineMutex.ReleaseMutex(); } catch { } } WriteGate.Release(); }
        }

        // ---- op: createStudent → _建学生.mjs（空库第一步：先有孩子，才有卡）----
        /* 只做两件事：① 把三个字段原样交给工具（校验与落盘都在工具里，壳不重写业务）；
                       ② 建完立刻全量重建状态包，把新学生送到界面。
           为什么重建而不是只刷 pending：学生列表来自 state.data，而 data 只有生成器会产出。 */
        public string CreateStudent(string payload)
        {
            if (!WriteGate.Wait(1200000)) return "{\"ok\":false,\"error\":\"等待写入闸超时（另有落库/重建在跑）\"}";
            bool held = false;
            try
            {
                try { held = RegenMachineMutex.WaitOne(TimeSpan.FromMinutes(10)); } catch (AbandonedMutexException) { held = true; }
                if (!held) return "{\"ok\":false,\"error\":\"另一进程正在重建/刷盘，稍后再试\"}";
                var args = new List<string> { ToolPath("_建学生.mjs"), "--json" };
                AddFlag(args, payload, "name", "--name");
                AddFlag(args, payload, "grade", "--grade");
                AddFlag(args, payload, "subject", "--subject");
                string out1 = RunNode(args.ToArray(), 120000);
                string tail = TrimTail(out1);
                Match m = Regex.Match(out1 ?? "", "\"ok\"\\s*:\\s*true");
                if (!m.Success) return "{\"ok\":false,\"error\":\"" + Esc(tail) + "\"}";

                /* ⚠ 不能在这里调 Rebuild()：本方法已经持有 WriteGate + RegenMachineMutex，
                   而 Rebuild() 开头会**再申请同一把写闸** ⇒ 自己等自己，通道永远不返回
                   （2026-10-24 实测：直接调 CTB.host.createStudent 挂死，壳日志里连 op 响应都没有）。
                   正确做法与 Rebuild 内部一致：自己跑生成器、自己读状态包。 */
                string st = null;
                string genMjs2 = ToolPath("生成状态.mjs");
                if (File.Exists(genMjs2))
                {
                    RunNode(new[] { genMjs2 }, 300000);
                    st = ReadState();
                }
                if (st == null) st = LibraryIsEmpty() ? EmptyState() : null;
                if (st == null) return "{\"ok\":false,\"error\":\"学生已建好，但状态包重建失败（重开程序会重新生成）\"}";
                return "{\"ok\":true,\"toolOut\":\"" + Esc(tail) + "\",\"state\":" + st + "}";
            }
            catch (Exception ex)
            {
                return "{\"ok\":false,\"error\":\"" + Esc(ex.Message) + "\"}";
            }
            finally { if (held) { try { RegenMachineMutex.ReleaseMutex(); } catch { } } WriteGate.Release(); }
        }

        // ---- op: mark → _标记复习.mjs（动作与 flag 双白名单，壳不解释语义）----
        /* ★ 2026-11-29：「异议裁决」进白名单 —— 界面上终于能给红字异议一个**真的裁决出口**。
           起因（用户报障原话）：「是需要我作为用户来裁决吗？可是我连选择或者填入意见的地方都没有啊」
           ⇒ 派生条目（XC-）在台账里没有行，前端一直不渲染「确认办结/作废」（点了必报"台账里没有这个编号"），
           唯一的出口是命令行 `node _标记复习.mjs 异议裁决 …` ⇒ 用户在界面上无路可走。
           现在：界面上直接裁决（两个方向 + 依据框），壳只做**透明转发**（语义与校验全在工具侧，
           与 MARK_ACTIONS 的既有纪律一致）。`--as` 只有两个取值：「官方答案」/「红字参考」
           （「老师定案」已于 2026-11-07 废除，工具侧响亮拒绝）。 */
        static readonly HashSet<string> MARK_ACTIONS = new HashSet<string> { "组卷", "批改", "撤批", "归档", "撤归档", "状态", "异议裁决", "突击", "撤突击", "突击记录" };
        public string Mark(string payload)
        {
            string action0 = ExtractString(payload, "action");
            if (!MARK_ACTIONS.Contains(action0)) return "{\"ok\":true,\"code\":2,\"out\":\"\",\"err\":\"白名单外的动作：" + Esc(action0) + "\"}";
            if (!WriteGate.Wait(1200000)) return "{\"ok\":true,\"code\":124,\"out\":\"\",\"err\":\"等待写入闸超时（另有落库/重建在跑）\"}";
            bool held = false;
            try
            {
                // 机器级互斥（F-05）：写闸只在本进程内串行，跨进程的「外部手跑生成器」只能靠这具名互斥体挡住
                try { held = RegenMachineMutex.WaitOne(TimeSpan.FromMinutes(10)); } catch (AbandonedMutexException) { held = true; }
                if (!held) return "{\"ok\":true,\"code\":125,\"out\":\"\",\"err\":\"另一进程正在重建/刷盘，稍后再试\"}";
                string action = action0;
                var args = new List<string> { ToolPath("_标记复习.mjs"), action };
                if (action == "突击记录") args.Add("--json");
                AddFlag(args, payload, "student", "--student");
                AddFlag(args, payload, "subject", "--subject");
                AddFlag(args, payload, "ids", "--ids");
                AddFlag(args, payload, "title", "--title");
                AddFlag(args, payload, "date", "--date");
                AddFlag(args, payload, "note", "--note");
                /* ★ 2026-11-13（批次 4 / UX-10「谁判的」）：把"这次谁判的"透传给 _标记复习.mjs 批改。
                   白名单（家长/孩子/AI辅助/空）由**工具侧**校验，壳只做透明转发——与既有纪律一致。 */
                AddFlag(args, payload, "by", "--by");
                AddFlag(args, payload, "paper", "--paper");
                AddFlag(args, payload, "results", "--results");
                /* ★ 2026-11-14（口述确认闭环）：批改时随发的「本次判分中孩子填了转折点的编号清单」。
                   壳只做透明转发（语义/校验在 _标记复习.mjs 工具侧），与 by 透传同一纪律。 */
                AddFlag(args, payload, "causeConfirmed", "--cause-confirmed");
                /* ★ 2026-11-21（合并录入）：组卷随发的「同一次打印」组号，透明转发（与 causeConfirmed 同纪律）。 */
                AddFlag(args, payload, "printGroup", "--print-group");
                AddFlag(args, payload, "session", "--session");
                AddFlag(args, payload, "reason", "--reason");
                AddFlag(args, payload, "at", "--at");
                AddFlag(args, payload, "to", "--to");
                /* ★ 2026-11-29：异议裁决的 `--as`（官方答案 / 红字参考）—— 只在动作=异议裁决时有意义。
                   壳只透传，取值校验在工具侧（那里对「老师定案」有响亮拒绝，比壳白名单更合适）。 */
                AddFlag(args, payload, "as", "--as");
                string force = ExtractString(payload, "force");
                if (force == "1" || force == "true") args.Add("--force");
                // v2.7（2026-10-16）：组卷洗牌权在界面。界面洗过牌的卷面顺序必须原样入账，
                // 工具侧不得再交错重排（台账≠卷面 ⇒ 批改对不上题，P20261015-01 实测事故）。
                // interleave="0"（界面洗牌后）→ --no-interleave；"1" → --interleave；缺省 → 工具默认（不重排）。
                string inter = ExtractString(payload, "interleave");
                if (inter == "0" || inter == "false") args.Add("--no-interleave");
                else if (inter == "1" || inter == "true") args.Add("--interleave");
                string code = "0", stdout = "", stderr = "";
                /* ★ 2026-11-12（F02）：进程代码收敛到 `RunNodeCapture` —— 本处原先自己 new ProcessStartInfo
                   + 同步 `ReadToEnd`，与 `RunNodeRaw` 是**同一实现的两份**，而且超时判据同样不可达
                   （下面那段老注释其实已经承认："ReadToEnd 先阻塞读完 ⇒ WaitForExit(ms) 的返回值永远用不上"）。
                   现在两处共用一份：异步读两路 + 有界等待 + 超时 Kill。行为保持：
                   超时记 code=124；D-09 那行"无条件覆盖 code"随收敛一并消失（code 只由分支决定）。 */
                int mkCode; string mkErr;
                stdout = RunNodeCapture(args.ToArray(), 180000, null, out mkCode, out mkErr);
                stderr = mkErr;
                code = mkCode.ToString();
                if (mkCode == 124) stderr = (stderr ?? "") + "\n（写闸即将释放）";
                HostBridge.Log("mark " + action + " exit=" + code + " out=" + SliceForLog((stdout ?? "").Replace("\r\n", " | ")));
                return "{\"ok\":true,\"code\":" + code + ",\"out\":\"" + Esc(stdout) + "\",\"err\":\"" + Esc(stderr) + "\"}";
            }
            catch (Exception ex)
            {
                return "{\"ok\":false,\"code\":-1,\"out\":\"\",\"err\":\"" + Esc(ex.Message) + "\"}";
            }
            finally { if (held) { try { RegenMachineMutex.ReleaseMutex(); } catch { } } WriteGate.Release(); }
        }

        // ---- op: conflictResolve → _标记复习.mjs 异议裁决（2026-11-29 新增）----
        /* 为什么要有这个通道（用户报障原话：「是需要我作为用户来裁决吗？可是我连选择或者填入意见的地方都没有啊」）：
           派生条目（红字异议）在 _待确认.json 台账里**没有行** ⇒ 前端不能给它「确认办结/作废」按钮
           （点了必然 "台账里没有这个编号"）⇒ 此前唯一的出口是命令行手敲 `node _标记复习.mjs 异议裁决 …`，
           用户在界面上**无路可走**。现在：界面上直接裁决。
           纪律与既有通道一致：
             · 壳**只做透明转发**（参数逐个映射，语义与校验全在工具侧）；
             · 写用户库 ⇒ 进写闸 + 机器级互斥（与 pendingResolve/pendingAdd 同口径）；
             · 裁决成功后**全量重建状态包**（答案/盲解新鲜度/准入与派生条目一起更新，界面才能立刻反映）。
           返回 {ok, code, out, err, state}：前端据此提示成功/失败。 */
        public string ConflictResolve(string payload)
        {
            string student = ExtractString(payload, "student");
            string ids = ExtractString(payload, "ids");
            /* ⚠ 2026-11-29：变量名**不能叫 as** —— 那是 C# 关键字（`x as Type`）。
               写完编译才报错：CS1041「标识符"as"为关键字」。改名为 asOf。 */
            string asOf = ExtractString(payload, "as");
            string note = ExtractString(payload, "note");
            /* 白名单：`--as` 只有两个方向（「老师定案」已于 2026-11-07 废除，工具侧也会响亮拒绝，
               这里先拦一道，给出更清楚的人话）。 */
            if (asOf != "官方答案" && asOf != "红字参考")
                return "{\"ok\":false,\"error\":\"裁决方向只能是「官方答案」或「红字参考」（红字只作参考，不作定案标准）\"}";
            if (string.IsNullOrEmpty(student) || string.IsNullOrEmpty(ids))
                return "{\"ok\":false,\"error\":\"裁决需要学生与卡号\"}";
            if (string.IsNullOrEmpty(note))
                return "{\"ok\":false,\"error\":\"裁决必须写明依据（独立解法的关键步骤 / 官方答案页出处）\"}";
            if (!WriteGate.Wait(1200000)) return "{\"ok\":false,\"error\":\"等待写入闸超时（另有落库/重建在跑）\"}";
            bool held = false;
            try
            {
                try { held = RegenMachineMutex.WaitOne(TimeSpan.FromMinutes(10)); } catch (AbandonedMutexException) { held = true; }
                if (!held) return "{\"ok\":false,\"error\":\"另一进程正在重建/刷盘，稍后再试\"}";
                var args = new List<string> { ToolPath("_标记复习.mjs"), "异议裁决" };
                AddFlag(args, payload, "student", "--student");
                AddFlag(args, payload, "ids", "--ids");
                AddFlag(args, payload, "as", "--as");
                AddFlag(args, payload, "note", "--note");
                int code; string err;
                string out1 = RunNodeCapture(args.ToArray(), 180000, null, out code, out err);
                HostBridge.Log("conflictResolve " + student + " " + ids + " as=" + asOf + " exit=" + code + " out=" + SliceForLog((out1 ?? "").Replace("\r\n", " | ")));
                if (code != 0)
                    return "{\"ok\":false,\"code\":" + code + ",\"error\":\"" + Esc(TrimTail(err + "\\n" + out1)) + "\"}";
                /* 裁决落库后**全量重建**状态包：红字参考可能清空采用答案，不能只刷 pending，
                   否则旧 admit/blindFresh 会继续让界面把这张卡当作可准入。
                   注意这里调用的是 `_状态刷新.mjs all`：它用 execFileSync 调生成器；子进程非零时
                   刷新器会在重读/输出状态包之前抛错。门禁的业务拒绝已由生成器内部处理。 */
                string state = null;
                string stateRefreshError = null;
                try
                {
                    int refreshCode; string refreshErr; string refreshOut;
                    refreshOut = RunNodeCapture(new[] { ToolPath("_状态刷新.mjs"), "all" }, 300000, null, out refreshCode, out refreshErr);
                    if (refreshCode != 0)
                    {
                        string why = ((refreshErr ?? "").Trim().Length > 0 ? refreshErr : refreshOut) ?? "";
                        throw new Exception("状态包全量刷新失败（退出码 " + refreshCode + "）：「" + TrimTail(why) + "」");
                    }
                    if (String.IsNullOrWhiteSpace(refreshOut)) throw new Exception("状态包全量刷新后没有返回新状态");
                    state = refreshOut;
                }
                catch (Exception se) { stateRefreshError = se.Message; HostBridge.Log("conflictResolve 状态刷新失败：" + se.Message); }
                /* ⚠ 2026-11-29（neg-shell-args 的源码级门禁抓到的）：**不许硬编码 code:0**。
                   D-01 审计的原始缺陷：工具拒收时壳仍回 {"ok":true,"code":0} ⇒ 页面按 code===0
                   渲染绿色「✔ 成功」，其下却印着「✖ 失败」。⇒ 这里回**工具的真实退出码**。 */
                string resp = "{\"ok\":true,\"code\":" + code + ",\"out\":\"" + Esc(TrimTail(out1)) + "\",\"err\":\"" + Esc(TrimTail(err)) + "\"";
                resp += state != null ? ",\"state\":" + state : "";
                resp += stateRefreshError != null ? ",\"stateRefreshError\":\"" + Esc(stateRefreshError) + "\"" : "";
                return resp + "}";
            }
            catch (Exception ex)
            {
                return "{\"ok\":false,\"error\":\"" + Esc(ex.Message) + "\"}";
            }
            finally { if (held) { try { RegenMachineMutex.ReleaseMutex(); } catch { } } WriteGate.Release(); }
        }

        // ---- 数据目录包含性校验（唯一实现）：readFile / openFile / revealFile 三个 op 共用（F-03）----
        // 为什么不用裸 StartsWith(root)：`…\错题本-X` 与 `…\错题本` 同前缀，兄弟目录会被漏放（F-04 同类语义）；
        // 为什么必须显式判越界：Path.Combine(root, "C:\Windows\System32\calc.exe") 会**直接返回第二参**（.NET 语义）。
        // 2026-10-23：边界从"一个 Root"改成 DataRoot（用户库）—— 程序目录不再允许页面随便读。
        /* ★ 2026-10-30（审计 S07）：**重解析点**判据 —— 上面那版只做字符串前缀比较，而
           `Path.GetFullPath` **不解析** NTFS 重解析点（junction / symlink），`File.ReadAllText` /
           `Process.Start` 却**会跟随**它 ⇒ "路径字符串在库内"与"实际读到的东西在库外"可以同时成立。
           审计实测：库内 `mklink /J link C:\Windows` 之后 readFile("link\\win.ini") 读到库外原文
           （HTTP 侧 `_服务端.mjs` 早在 R2 H-08-B 补了 realpath，C# 桥这一侧一直缺对应保护）。
           现在三段判据，**全部通过才放行**：
             ① 未解析路径必须在**未解析的**库根内（老判据保留：它挡 `..` / 绝对路径 / 同前缀兄弟目录）；
             ② 取"最近存在的祖先"的**真实路径**（`GetFinalPathNameByHandle`），把不存在的尾部按原名拼回；
             ③ ②的结果对 **{未解析的库根, 库根的真实路径} 两个根各比一次**，任一命中即放行。
           为什么必须有 ③：**库根本身可能就是 junction**（迁移期 `<AppRoot>\..\数据` 常是）——
           只把 target 的真实路径与未解析的根比较，会把**所有正常路径**判成越界（审计给的最小修法就踩这个坑）；
           反过来只与 root 的 realpath 比，则在"根是普通目录、库内有一条 junction"时放走越界读。
           ⚠ 目标**不存在**时（写 PDF / 建目录是常态）绝不能跳过校验：上溯到最近存在的祖先再解析，
             否则"写一个还不存在的库外文件"就绕过了重解析点判据。 */
        public bool TryResolveInsideRoot(string rel, out string abs, out string why)
        {
            abs = null; why = null;
            if (string.IsNullOrEmpty(rel)) { why = "path 为空"; return false; }
            string rootFull;
            try { rootFull = Path.GetFullPath(DataRoot); }
            catch (Exception ex) { why = "库目录不可用：" + ex.Message; return false; }
            string cand;
            try { cand = Path.GetFullPath(Path.Combine(rootFull, rel.Replace('/', Path.DirectorySeparatorChar))); }
            catch (Exception ex) { abs = null; why = "路径非法：" + ex.Message; return false; }
            if (!IsUnderDir(cand, rootFull))
            { abs = null; why = "越界拒绝（只允许库目录内路径）：" + rel; return false; }

            string candReal, rootReal, rpWhy;
            if (!TryResolveRealPath(cand, out candReal, out rpWhy))
            { abs = null; why = "无法校验（重解析点解析失败）：" + rel + " ← " + rpWhy; return false; }
            if (!TryResolveRealPath(rootFull, out rootReal, out rpWhy))
            { abs = null; why = "库目录无法校验（重解析点解析失败）：" + rootFull + " ← " + rpWhy; return false; }
            if (!IsUnderDir(candReal, rootFull) && !IsUnderDir(candReal, rootReal))
            { abs = null; why = "越界拒绝（经重解析点后落在库外）：" + rel + " → " + candReal; return false; }
            abs = cand;
            return true;
        }

        /* 严格包含性：p 必须**在** root 之内（等于 root 本身算越界 —— 调用方要的是一个文件/子项）。
           必须带分隔符比较：`…\错题本-X` 与 `…\错题本` 同前缀，裸 StartsWith 会放走兄弟目录。
           ★ 2026-11-02（R5）：改成 public —— NavGuard 的资源白名单要**复用**这一份实现
             （对程序目录与库目录各比一次），不在另一处再写一份前缀比较。 */
        public static bool IsUnderDir(string p, string root)
        {
            if (string.IsNullOrEmpty(p) || string.IsNullOrEmpty(root)) return false;
            string a = p.TrimEnd('\\', '/');
            string b = root.TrimEnd('\\', '/');
            if (a.Length == 0 || b.Length == 0 || a.Length <= b.Length) return false;
            if (!a.StartsWith(b, StringComparison.OrdinalIgnoreCase)) return false;
            return a[b.Length] == '\\' || a[b.Length] == '/';
        }

        /* 真实路径：对**存在**的目标问内核要最终路径（junction / symlink 一次解析到底，链式也认）；
           目标不存在时（写操作的常态）上溯到**最近存在的祖先**解析，再把不存在的尾部按原名拼回；
           于是"写一个还不存在的库外文件"同样会被 ②③ 判成越界。 */
        static bool TryResolveRealPath(string full, out string real, out string why)
        {
            real = null; why = null;
            try
            {
                string cur = Path.GetFullPath(full);
                var tail = new List<string>();
                while (true)
                {
                    if (File.Exists(cur) || Directory.Exists(cur))
                    {
                        string f, fwhy;
                        if (!TryFinalPath(cur, out f, out fwhy)) { why = "祖先 " + cur + " ← " + fwhy; return false; }
                        for (int i = tail.Count - 1; i >= 0; i--) f = Path.Combine(f, tail[i]);
                        real = Path.GetFullPath(f);
                        return true;
                    }
                    string up = Path.GetDirectoryName(cur);
                    if (string.IsNullOrEmpty(up) || string.Equals(up, cur, StringComparison.OrdinalIgnoreCase))
                    {
                        /* 连根都不存在（未挂载的盘符等）：没有可解析的重解析点，按规范化路径返回 */
                        real = Path.GetFullPath(full);
                        return true;
                    }
                    tail.Add(Path.GetFileName(cur));
                    cur = up;
                }
            }
            catch (Exception ex) { why = ex.GetType().Name + ": " + ex.Message; return false; }
        }

        /* .NET Framework 4 没有 ResolveLinkTarget，只能问内核：开句柄 → GetFinalPathNameByHandle。
           参数要点：access 只要 FILE_READ_ATTRIBUTES（拿不到退 0 再试，查路径不需要读数据权限）；
           FILE_FLAG_BACKUP_SEMANTICS 才开得了**目录**；共享读写删，免得与资源管理器/杀软互锁。 */
        const uint FILE_READ_ATTRIBUTES = 0x0080;
        const uint FILE_SHARE_ALL = 0x0007;
        const uint OPEN_EXISTING = 3;
        const uint FILE_FLAG_BACKUP_SEMANTICS = 0x02000000;
        const uint FILE_NAME_NORMALIZED_DOS = 0;
        static readonly IntPtr INVALID_HANDLE = new IntPtr(-1);

        [System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError = true, CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
        static extern IntPtr CreateFileW(string lpFileName, uint dwDesiredAccess, uint dwShareMode,
            IntPtr lpSecurityAttributes, uint dwCreationDisposition, uint dwFlagsAndAttributes, IntPtr hTemplateFile);
        [System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError = true, CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
        static extern uint GetFinalPathNameByHandleW(IntPtr hFile, StringBuilder lpszFilePath, uint cchFilePath, uint dwFlags);
        [System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError = true)]
        static extern bool CloseHandle(IntPtr hObject);

        static bool TryFinalPath(string path, out string finalPath, out string why)
        {
            finalPath = null; why = null;
            IntPtr h = INVALID_HANDLE;
            try
            {
                h = CreateFileW(path, FILE_READ_ATTRIBUTES, FILE_SHARE_ALL, IntPtr.Zero, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, IntPtr.Zero);
                if (h == INVALID_HANDLE)
                    h = CreateFileW(path, 0, FILE_SHARE_ALL, IntPtr.Zero, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, IntPtr.Zero);
                if (h == INVALID_HANDLE)
                { why = "CreateFile 失败（Win32 " + System.Runtime.InteropServices.Marshal.GetLastWin32Error() + "）"; return false; }
                var sb = new StringBuilder(1024);
                uint n = GetFinalPathNameByHandleW(h, sb, (uint)sb.Capacity, FILE_NAME_NORMALIZED_DOS);
                if (n == 0)
                { why = "GetFinalPathNameByHandle 失败（Win32 " + System.Runtime.InteropServices.Marshal.GetLastWin32Error() + "）"; return false; }
                if (n >= (uint)sb.Capacity)
                {
                    sb = new StringBuilder((int)n + 8);
                    n = GetFinalPathNameByHandleW(h, sb, (uint)sb.Capacity, FILE_NAME_NORMALIZED_DOS);
                    if (n == 0 || n >= (uint)sb.Capacity) { why = "GetFinalPathNameByHandle 二次读取失败"; return false; }
                }
                finalPath = StripExtendedPrefix(sb.ToString());
                return true;
            }
            catch (Exception ex) { why = ex.GetType().Name + ": " + ex.Message; return false; }
            finally { if (h != INVALID_HANDLE) { try { CloseHandle(h); } catch { } } }
        }

        /* GetFinalPathNameByHandle 返回 `\\?\D:\x`（UNC 形态 `\\?\UNC\server\share`）——
           去掉扩展前缀才能与 Path.GetFullPath 的形态比较，否则**每个**路径都会被判越界。 */
        static string StripExtendedPrefix(string p)
        {
            if (string.IsNullOrEmpty(p)) return p;
            if (p.StartsWith("\\\\?\\UNC\\", StringComparison.OrdinalIgnoreCase)) return "\\\\" + p.Substring(8);
            if (p.StartsWith("\\\\?\\", StringComparison.Ordinal)) return p.Substring(4);
            return p;
        }

        // ---- op: recipe → _配方.mjs（动作白名单；壳不解释语义，只做透明转发）----
        /* 2026-10-27 新增：界面「录题」页的通道。
           设计要点（为什么是"透明转发"而不是壳里判逻辑）：
             · 壳不认识"配方/学科/错因"，它只负责把白名单动作 + 白名单参数转成命令行；
             · 配方在哪、怎么拼、怎么校验，全由 _配方.mjs 决定 —— 这样加一条反例不用重编壳。
           安全边界：
             · 动作白名单（清单/收件箱/找图/组装/校验/自检/指纹），别的一律拒；
             · 参数逐个 AddFlag（不接受任意拼接）；
             · 库根**显式**用 --data 传进去，不依赖环境变量继承；
             · **不进写闸**：本工具只读配方与收件箱、只写调用方指定的临时文件，不写用户库。
           超时 60s：组装是一次纯文本拼接，校验是一次 JSON 比对，都远低于这个量级。 */
        /* ★ 2026-11-02：白名单由 6 个补到 7 个，加入「找图」（按内容指纹定位收件箱原图）。
           起因：引擎 `_配方.mjs` 的 switch 早就有 7 个子命令，壳的 RECIPE_ACTIONS 只列了 6 个，
           差集 {找图} 静默存在 —— 前端只能退回"内存里按 sha 查表"（`ingest.js:158`），
           照片被导入改名后再想按指纹找回那一张就走不通。两个清单**必须**同集合，
           `tests\neg-shell-args.mjs` 现在有一条机读的差集断言钉住它（不再靠人眼比对）。 */
        static readonly HashSet<string> RECIPE_ACTIONS = new HashSet<string> { "清单", "收件箱", "找图", "组装", "校验", "自检", "指纹" };
        /* ★ 2026-11-03（批次 2「经验包试点」）：选卡串 `<packId>/<cardId>@<version>` 的形状门禁。
           与 TASK_ID_SHAPE 同一条纪律：页面传来的东西先过形状，形状不对在**壳层**就回 code=2，
           而不是落到 `_经验包.mjs` 里变成"包不存在"（同码不同因，用户看不出是自己打错了）。
           `packId` 可以多段（例 `family-a/shared-stem`），`cardId` 是**最后一段**，`version` 必须是 x.y.z。
           ⚠ 每段的**首字符不许是 `.`**：首版写成 `[A-Za-z0-9._\-]+` 时 `../evil/card@1.0.0`
             能整条通过形状门禁（`.` 属于字符类，`..` 自然合法）——`tests\neg-shell-card-passthrough.mjs`
             在真 exe 上当场抓到。路径穿越的第一道拦在**形状**上，比只靠下游 realpath 判据更早、更好归因；
             下游 `_经验包.mjs` 另有包含性判据（纵深，不互相替代）。 */
        static readonly System.Text.RegularExpressions.Regex CARD_SEL_SHAPE =
            new System.Text.RegularExpressions.Regex(@"^[A-Za-z0-9_\-][A-Za-z0-9._\-]*(/[A-Za-z0-9_\-][A-Za-z0-9._\-]*)+@[0-9]+\.[0-9]+\.[0-9]+$");
        /* ★ 2026-11-16（批次 B）：学生化名形状门禁（与上面选卡串同族的第一道形状防线）。
            中文/字母/数字/连字符/下划线，2-24 字——不含引号、分号、空白、路径分隔符。 */
        static readonly System.Text.RegularExpressions.Regex STUDENT_SHAPE =
            new System.Text.RegularExpressions.Regex(@"^[\p{L}0-9_\-]{2,24}$");
        public string Recipe(string payload)
        {
            string action = ExtractString(payload, "action");
            if (!RECIPE_ACTIONS.Contains(action))
                return "{\"ok\":false,\"code\":2,\"out\":\"\",\"err\":\"白名单外的动作：" + Esc(action) + "\"}";
            string tmp = null;
            try
            {
                var args = new List<string> { ToolPath("_配方.mjs"), action };
                AddFlag(args, payload, "recipe", "--recipe");
                AddFlag(args, payload, "subject", "--subject");
                AddFlag(args, payload, "textbook", "--textbook");
                AddFlag(args, payload, "image", "--image");
                /* 找图（2026-11-02 加）用的唯一参数：payload.sha = 内容指纹（64 位 sha256，或它的前 12 位起）。
                   与上面四处同一条路：**固定键名 → 固定 flag** 的逐项映射，壳不解析这个值的语义，
                   也**不接受** payload 里出现的任意其他键 —— 没有通用透传、没有反射、不拼命令行字符串
                   （值一律作为独立 argv 元素交给 QuoteArgs，注入不进 flag 位）。
                   格式校验（^[0-9a-f]{12,64}$）在 `_配方.mjs` 的 cmdLocate 里做：非法值返回 2，
                   壳按真实退出码回 code=2，前端据此显示拒绝原因而不是"找不到图"。
                   找图是只读动作（不改名/不移动/不删除/不写任何文件），因此不进写闸。 */
                AddFlag(args, payload, "sha", "--sha");
                /* ★ 2026-11-03（批次 2「经验包试点」）：选卡透传。
                   交付物要求"能装、能选、能停、能回退"，"选"这一半必须送到引擎才算数 ——
                   与批次 1 的 `--task` 同族（动作在引擎里有、壳没有通道）。两条纪律不变：
                     · 固定键名 → 固定 flag 的逐项映射，无通用透传、无反射、不拼命令行字符串；
                     · 值一律作为**独立 argv 元素**，注入不进 flag 位。
                   形状：`payload.cards` = 逗号分隔的 `<packId>/<cardId>@<version>`（可多项）。
                   为什么用逗号而不是数组：桥上的 payload 是**扁平字符串表**（ExtractString 语义），
                   数组要另造一套解析；选卡串本身不含逗号（CARD_SEL_SHAPE 已钉死字符集），
                   逗号分隔无歧义，且每项仍先过形状正则 —— 不合法的项**当场**回 code=2。
                   冲突策略 `payload.cardConflict`（deny/first/all）走常规 AddFlag；
                   合法值由 `_配方.mjs` 判（本层不解释语义，只透传），语义判定归引擎那一份实现。
                   两个键都**只在 `组装` 动作**下生效：指纹/收件箱/校验/自检收选卡参数没有意义，
                   放行会让"传了但没用"变成静默忽略。 */
                if (action == "组装")
                {
                    AddFlag(args, payload, "cardConflict", "--card-conflict");
                    string cards = ExtractString(payload, "cards");
                    if (!string.IsNullOrEmpty(cards))
                    {
                        foreach (string raw in cards.Split(','))
                        {
                            string sel = raw.Trim();
                            if (sel.Length == 0) continue;
                            if (!CARD_SEL_SHAPE.IsMatch(sel))
                                return "{\"ok\":false,\"code\":2,\"out\":\"\",\"err\":\"选卡串形状不对（应为 <包id>/<卡id>@<主>.<次>.<修订>，例 family-a/shared-stem/shared-stem@1.0.0）：" + Esc(sel) + "\"}";
                            args.Add("--card"); args.Add(sel);
                        }
                    }
                    /* ★ 2026-11-16（对外开放 v2 批次 B）：学生化名透传（--student）。
                       页面在生成前已选学生，随任务记录落盘 + 进 v3 指引第 6 步入库命令。
                       与选卡同一条纪律：固定键名 → 固定 flag；学生化名走**白名单字符集**形状门禁
                       （化名是家长取的中文名/昵称，允许中文、字母数字、连字符——不含引号/分号/
                       路径分隔符这类能改变 argv 语义的字符；值仍是独立 argv 元素，双保险）。 */
                    string stu = ExtractString(payload, "student");
                    if (!string.IsNullOrEmpty(stu))
                    {
                        if (!STUDENT_SHAPE.IsMatch(stu))
                            return "{\"ok\":false,\"code\":2,\"out\":\"\",\"err\":\"学生化名形状不对（只允许中文、字母、数字、连字符、下划线，2-24 字）：" + Esc(stu) + "\"}";
                        args.Add("--student"); args.Add(stu);
                    }
                }
                /* ★ 2026-11-03（批次 1 收尾「页面接线」）：`--task` 布尔透传 —— 录题页「生成任务单」
                   勾了照片时带 task=1，引擎 `组装 --task` 会落一条任务记录（<库根>\_录题\<taskId>.json，
                   用户数据，走 _安全写）并把任务号写进任务单、要求 AI 用外层信封回传。
                   与 json→--json 同一条路：**固定键名的布尔开关**（匹配才加 flag，值本身不进 argv），
                   不是通用透传；"只在勾了照片时才发 task=1"由页面侧控制（没选图时记录里的
                   image.sha256 会是 null，绑定校验无从对图）。 */
                if (ExtractString(payload, "task") == "1") args.Add("--task");
                /* 校验/自检的输入：页面传的是**文本**（用户从自己的 AI 粘回来的 JSON），
                   先落临时文件再让工具读 —— 避免把上万字符塞进命令行（Windows 命令行上限 32767）。 */
                string text = ExtractString(payload, "text");
                if (!string.IsNullOrEmpty(text))
                {
                    tmp = Path.Combine(Path.GetTempPath(), "gn-recipe-" + DateTime.Now.Ticks + ".json");
                    File.WriteAllText(tmp, text, new UTF8Encoding(false));
                    args.Add("--in"); args.Add(tmp);
                }
                args.Add("--data"); args.Add(DataRoot);
                if (ExtractString(payload, "json") == "1") args.Add("--json");

                /* ★ 2026-10-29（R2 SC-02 / D-01）：回**真实退出码**，不再硬编码 code:0。
                   与同文件 Mark() 同口径（ok = 通道成功；code = 工具退出码），也与
                   tests\neg-recipe-contract.cjs 钉住的契约一致：校验通过=0 / 拒收=1 / 参数错=2。
                   改前：无论工具退出 0 还是 1，这里都回 {"ok":true,"code":0,...} ⇒
                   ingest.js:313 按 code===0 判 ⇒ 「✖ 校验未通过」被渲染成绿色「✔ 校验通过」。 */
                int exit; string se;
                string so = RunNodeRaw(args.ToArray(), 60000, out exit, out se);
                Log("recipe " + action + " exit=" + exit + " out=" + SliceForLog((so ?? "").Replace("\r\n", " | ")) +
                    (string.IsNullOrEmpty(se) ? "" : " err=" + SliceForLog((se ?? "").Replace("\r\n", " | "))));
                return "{\"ok\":true,\"code\":" + exit + ",\"out\":\"" + Esc(so ?? "") + "\",\"err\":\"" + Esc(se ?? "") + "\"}";
            }
            catch (Exception ex)
            {
                /* 走到这里只剩"进程起不来/参数非法"这类真错误（exit 2 已由上面的 code 如实带回，
                   不再是异常）⇒ ok:false + code:-1，页面走"请求失败"分支并显示原文。 */
                Log("recipe " + action + " FAILED: " + ex.Message);
                return "{\"ok\":false,\"code\":-1,\"out\":\"\",\"err\":\"" + Esc(ex.Message) + "\"}";
            }
            finally { if (tmp != null) { try { File.Delete(tmp); } catch { } } }
        }

        /* ★ 2026-11-03（批次 1 收尾「页面接线」）：录题任务的两个新 op。
           起因：批次 1 交付了 `_录题任务.mjs 绑定校验`（三层校验：格式 / 与任务及原图匹配 / 人工确认），
           但页面把参数送不进来 —— 与"找图"同族的问题（动作在引擎里有、壳没有通道）。
           设计与 Recipe() 同一条纪律：
             · 固定键名 → 固定 argv 的**逐项映射**，无通用透传、无反射、不拼命令行字符串；
             · taskId 先过**形状门禁**（`t-YYYYMMDD-HHmmss-6位hex`，即 `_录题任务.mjs newTaskId` 的形状）
               再进 argv —— 值作为独立 argv 元素交给 QuoteArgs 本就注入不进 flag 位，这里再按形状拒一次，
               让"页面传来垃圾"在壳层就回 code=2，而不是落到工具侧变成"任务不存在"（同码不同因）；
             · 两把 op 都显式 `--data` 注入库根（`_录题任务.mjs` 的 --data 与 _配方.mjs 同口径）；
             · 回**真实退出码**（0/1/2/3，3=与任务不匹配），页面据此渲染三层结论。
           写读分界：绑定校验**只读**（临时文件除外）⇒ 不进写闸；确认会写用户库
           （`_录题\<taskId>.json` 的 confirmedAt）⇒ 与 pendingResolve/pendingAdd 同口径进写闸。 */
        static readonly System.Text.RegularExpressions.Regex TASK_ID_SHAPE =
            new System.Text.RegularExpressions.Regex("^t-[0-9]{8}-[0-9]{6}-[0-9a-f]{6}$");
        private bool TaskIdOk(string id) { return !string.IsNullOrEmpty(id) && TASK_ID_SHAPE.IsMatch(id); }

        // ---- op: taskCheck（`_录题任务.mjs 绑定校验`，只读）----
        public string TaskCheck(string payload)
        {
            string taskId = ExtractString(payload, "taskId");
            if (!TaskIdOk(taskId))
                return "{\"ok\":false,\"code\":2,\"out\":\"\",\"err\":\"taskId 形状不对（应为 t-日期-时间-6位hex）：" + Esc(taskId ?? "") + "\"}";
            string tmp = null;
            try
            {
                string text = ExtractString(payload, "text");
                if (string.IsNullOrEmpty(text))
                    return "{\"ok\":false,\"code\":2,\"out\":\"\",\"err\":\"缺少 text（AI 回传的 JSON 全文）\"}";
                var args = new List<string> { ToolPath("_录题任务.mjs"), "绑定校验", taskId };
                tmp = Path.Combine(Path.GetTempPath(), "gn-task-check-" + DateTime.Now.Ticks + ".json");
                File.WriteAllText(tmp, text, new UTF8Encoding(false));
                args.Add("--in"); args.Add(tmp);
                args.Add("--data"); args.Add(DataRoot);
                int exit; string se;
                string so = RunNodeRaw(args.ToArray(), 60000, out exit, out se);
                Log("taskCheck " + taskId + " exit=" + exit + " out=" + SliceForDiag((so ?? "").Replace("\r\n", " | ")) +
                    (string.IsNullOrEmpty(se) ? "" : " err=" + SliceForDiag((se ?? "").Replace("\r\n", " | "))));
                return "{\"ok\":true,\"code\":" + exit + ",\"out\":\"" + Esc(so ?? "") + "\",\"err\":\"" + Esc(se ?? "") + "\"}";
            }
            catch (Exception ex)
            {
                Log("taskCheck " + taskId + " FAILED: " + ex.Message);
                return "{\"ok\":false,\"code\":-1,\"out\":\"\",\"err\":\"" + Esc(ex.Message) + "\"}";
            }
            finally { if (tmp != null) { try { File.Delete(tmp); } catch { } } }
        }

        // ---- op: taskConfirm（`_录题任务.mjs 确认`，写用户库 ⇒ 进写闸）----
        public string TaskConfirm(string payload)
        {
            string taskId = ExtractString(payload, "taskId");
            if (!TaskIdOk(taskId))
                return "{\"ok\":false,\"code\":2,\"out\":\"\",\"err\":\"taskId 形状不对（应为 t-日期-时间-6位hex）：" + Esc(taskId ?? "") + "\"}";
            if (!WriteGate.Wait(1200000)) return "{\"ok\":false,\"code\":2,\"out\":\"\",\"err\":\"等待写入闸超时（另有落库/重建在跑）\"}";
            try
            {
                var args = new List<string> { ToolPath("_录题任务.mjs"), "确认", taskId };
                AddFlag(args, payload, "note", "--note");
                /* ★ 2026-11-16（批次 B / A-2）：确认者透传（--by human|agent）。
                    页面的"我确认"按钮不带 by（缺省 human，行为不变）；"AGENT 将代确认"的
                    程序化路径才带 by=agent。合法值由引擎判（白名单外 exit 2），壳只拦形状外的垃圾。 */
                string by = ExtractString(payload, "by");
                if (!string.IsNullOrEmpty(by))
                {
                    if (by != "human" && by != "agent")
                        return "{\"ok\":false,\"code\":2,\"out\":\"\",\"err\":\"--by 只接受 human 或 agent：" + Esc(by) + "\"}";
                    args.Add("--by"); args.Add(by);
                }
                args.Add("--data"); args.Add(DataRoot);
                int exit; string se;
                string so = RunNodeRaw(args.ToArray(), 60000, out exit, out se);
                Log("taskConfirm " + taskId + " exit=" + exit + " out=" + SliceForLog((so ?? "").Replace("\r\n", " | ")));
                return "{\"ok\":true,\"code\":" + exit + ",\"out\":\"" + Esc(so ?? "") + "\",\"err\":\"" + Esc(se ?? "") + "\"}";
            }
            catch (Exception ex)
            {
                Log("taskConfirm " + taskId + " FAILED: " + ex.Message);
                return "{\"ok\":false,\"code\":-1,\"out\":\"\",\"err\":\"" + Esc(ex.Message) + "\"}";
            }
            /* ⚠ 2026-11-04（外部复核实测 P0·Critical）：**取闸必须放闸**。
               此处原先**没有** WriteGate.Release() ⇒ 一次 taskConfirm 调用（哪怕它自己
               以 exit 2 失败、什么也没写）就永久占住壳的写闸 ⇒ 此后组卷/批改/归档/
               办结/新建学生全部排队等 20 分钟（WriteGate.Wait(1200000)）后超时，
               用户看到的是"点了没反应"，直到重启程序。
               实测：e2e-ui.mjs 每次都调 taskConfirm ⇒ 每次跑界面回归都把写闸焊死
               ⇒ 紧随其后的 e2e-writepath 拿不到桥响应 ⇒ `tests\run.mjs full` 恒 exit 3。
               判据见 tests\neg-shell-writegate.cjs（取闸/放闸必须一一配对 + 阴性自证）。 */
            finally { WriteGate.Release(); }
        }

        /* ★ 2026-11-04：录题**入库**通道（把校验通过的 cards.json 落成真错题卡）。
           为什么必须有它（实测）：录题页走完「生成任务单 → 校验 → 人工确认」就**结束**了，
           页面自己写着「本页不落库」——因为当时仓内**没有任何东西能把 JSON 变成卡**。
           实测后果：2026-11-04 19:36 那次录题，任务记录 `t-20261104-193617-a063bc.json`
           的 `cards` 是**空数组**（校验用的 JSON 只在页面过了一遍，从没存进记录），
           库里**零张新卡**。用户点完「确认本任务」什么也没发生。
           本 op 补上这条链的最后一段。

           与 TaskCheck/TaskConfirm 同一条纪律：
             · 固定键名 → 固定 argv 的**逐项映射**，无通用透传、无反射、不拼命令行字符串；
             · taskId 先过**形状门禁**（与 TaskConfirm 同一个正则），再进 argv；
             · 显式 `--data` 注入库根（`_录题入库.mjs` 认 `--data`）；
             · 回**真实退出码**（0 成功 / 1 前置不通过或门禁未过 / 2 用法错 / 3 与任务不匹配）。

           写读分界：**写用户库**（卡目录 + 学科 `_索引.json` + 任务记录）⇒ **进写闸**，
           且放闸**必须挂在 finally 上**（2026-11-04 P0·Critical 同族坑，见上 TaskConfirm 的注释）。

           正文走**临时文件**：cards.json 可能几十 KB，塞 argv 会撞 Windows 32K 上限。 */
        public string IngestLand(string payload)
        {
            string taskId = ExtractString(payload, "taskId");
            if (!TaskIdOk(taskId))
                return "{\"ok\":false,\"code\":2,\"out\":\"\",\"err\":\"taskId 形状不对（应为 t-日期-时间-6位hex）：" + Esc(taskId ?? "") + "\"}";
            string student = ExtractString(payload, "student");
            if (string.IsNullOrEmpty(student))
                return "{\"ok\":false,\"code\":2,\"out\":\"\",\"err\":\"缺少 student（卡要挂在谁名下——程序不猜）\"}";
            string subject = ExtractString(payload, "subject");
            string tmp = null;
            bool gated = false;
            try
            {
                string text = ExtractString(payload, "text");
                if (string.IsNullOrEmpty(text))
                    return "{\"ok\":false,\"code\":2,\"out\":\"\",\"err\":\"缺少 text（AI 回传的 JSON 全文）\"}";
                var args = new List<string> { ToolPath("_录题入库.mjs"), "入库", taskId };
                tmp = Path.Combine(Path.GetTempPath(), "gn-ingest-land-" + DateTime.Now.Ticks + ".json");
                File.WriteAllText(tmp, text, new UTF8Encoding(false));
                args.Add("--file"); args.Add(tmp);
                args.Add("--student"); args.Add(student);
                if (!string.IsNullOrEmpty(subject)) { args.Add("--subject"); args.Add(subject); }
                args.Add("--data"); args.Add(DataRoot);
                if (!WriteGate.Wait(1200000)) return "{\"ok\":false,\"code\":2,\"out\":\"\",\"err\":\"等待写入闸超时（另有落库/重建在跑）\"}";
                gated = true;
                int exit; string se;
                string so = RunNodeRaw(args.ToArray(), 300000, out exit, out se);
                Log("ingestLand " + taskId + " student=" + student + " exit=" + exit + " out=" + SliceForDiag((so ?? "").Replace("\r\n", " | ")) +
                    (string.IsNullOrEmpty(se) ? "" : " err=" + SliceForDiag((se ?? "").Replace("\r\n", " | "))));
                return "{\"ok\":true,\"code\":" + exit + ",\"out\":\"" + Esc(so ?? "") + "\",\"err\":\"" + Esc(se ?? "") + "\"}";
            }
            catch (Exception ex)
            {
                Log("ingestLand " + taskId + " FAILED: " + ex.Message);
                return "{\"ok\":false,\"code\":-1,\"out\":\"\",\"err\":\"" + Esc(ex.Message) + "\"}";
            }
            finally { if (gated) { WriteGate.Release(); } if (tmp != null) { try { File.Delete(tmp); } catch { } } }
        }

        /* ★ 2026-11-16（对外开放 v2 批次 B）：批次工作单落盘通道（`_录题任务.mjs 工作单`）。
           为什么要有它：录题页勾多张图逐张生成任务后，"把这批交给 AGENT"需要一份整批总纲
           （出网纪律 + 环境明文 + 任务清单 + 进度骨架），页面自己拼不出（任务记录在库里）——
           与 taskConfirm/ingestLand 同族：动作在工具里有、壳没有通道就等于没有。
           纪律同上：固定键名 → 固定 argv 逐项映射；taskId 逐个过形状门禁；显式 --data；
           回真实退出码。写读分界：写**新建**文件（<库根>\_录题\工作单-<W号>.md，用户数据）⇒ 进写闸，
           finally 放闸（2026-11-04 P0·Critical 同族坑）。 */
        public string WorksheetWrite(string payload)
        {
            string tasks = ExtractString(payload, "tasks");
            if (string.IsNullOrEmpty(tasks))
                return "{\"ok\":false,\"code\":2,\"out\":\"\",\"err\":\"缺少 tasks（逗号分隔的 taskId 列表）\"}";
            var ids = new List<string>();
            foreach (string raw in tasks.Split(','))
            {
                string id = raw.Trim();
                if (id.Length == 0) continue;
                if (!TaskIdOk(id))
                    return "{\"ok\":false,\"code\":2,\"out\":\"\",\"err\":\"taskId 形状不对（应为 t-日期-时间-6位hex）：" + Esc(id) + "\"}";
                ids.Add(id);
            }
            if (ids.Count == 0)
                return "{\"ok\":false,\"code\":2,\"out\":\"\",\"err\":\"tasks 里没有任何合法 taskId\"}";
            string student = ExtractString(payload, "student");
            if (!string.IsNullOrEmpty(student) && !STUDENT_SHAPE.IsMatch(student))
                return "{\"ok\":false,\"code\":2,\"out\":\"\",\"err\":\"学生化名形状不对（只允许中文、字母、数字、连字符、下划线，2-24 字）：" + Esc(student) + "\"}";
            if (!WriteGate.Wait(1200000)) return "{\"ok\":false,\"code\":2,\"out\":\"\",\"err\":\"等待写入闸超时（另有落库/重建在跑）\"}";
            bool gated = false;
            try
            {
                var args = new List<string> { ToolPath("_录题任务.mjs"), "工作单" };
                args.AddRange(ids);
                if (!string.IsNullOrEmpty(student)) { args.Add("--student"); args.Add(student); }
                AddFlag(args, payload, "subject", "--subject");
                args.Add("--data"); args.Add(DataRoot);
                if (ExtractString(payload, "json") == "1") args.Add("--json");
                gated = true;
                int exit; string se;
                string so = RunNodeRaw(args.ToArray(), 60000, out exit, out se);
                Log("worksheetWrite n=" + ids.Count + " exit=" + exit + " out=" + SliceForDiag((so ?? "").Replace("\r\n", " | ")) +
                    (string.IsNullOrEmpty(se) ? "" : " err=" + SliceForDiag((se ?? "").Replace("\r\n", " | "))));
                return "{\"ok\":true,\"code\":" + exit + ",\"out\":\"" + Esc(so ?? "") + "\",\"err\":\"" + Esc(se ?? "") + "\"}";
            }
            catch (Exception ex)
            {
                Log("worksheetWrite FAILED: " + ex.Message);
                return "{\"ok\":false,\"code\":-1,\"out\":\"\",\"err\":\"" + Esc(ex.Message) + "\"}";
            }
            finally { if (gated) { WriteGate.Release(); } }
        }

        /* ★ 2026-11-03（批次 4「审核与正式入库」）：人工修订通道（候选 / 修订链 / 正式写入）。
           与 TaskCheck/TaskConfirm 同一条纪律：固定键名 → 固定 argv 的逐项映射，无通用透传、无反射。
           三把 op：
             · reviewList      只读：`_待确认.mjs 修订 --id <T> --json`（候选 + 修订链）
             · reviewCandidate 写库：`_待确认.mjs 候选 --id <T> --kind <k> --target <t> --payload-file <tmp>`
                               （正文走**临时文件**：修订内容可能上千字，塞 argv 会撞 Windows 32K 上限）
             · reviewAdopt     写库（**正式写入入口**）：`_待确认.mjs 采用 --id <T> --candidate <candId> [--dry]`
           写读分界：只有 reviewList 是只读；另两把写用户库 ⇒ 与 pendingResolve/pendingAdd 同口径**进写闸**。
           ⚠ `_待确认.mjs` **不认 `--data`**（它只读 CTB_DATA）⇒ 这三把 op 必须把 DataRoot 显式注入子进程环境，
             否则"壳以为库在 A、工具以为库在 B"（本仓 2026-10-31 吃过这个亏）。 */
        static readonly System.Text.RegularExpressions.Regex PENDING_ID_SHAPE =
            new System.Text.RegularExpressions.Regex("^T[0-9]{3,6}$");
        static readonly System.Text.RegularExpressions.Regex CAND_ID_SHAPE =
            new System.Text.RegularExpressions.Regex("^c-[0-9a-f]{12}$");
        private bool PendingIdOk(string id) { return !string.IsNullOrEmpty(id) && PENDING_ID_SHAPE.IsMatch(id); }
        private bool CandIdOk(string id) { return !string.IsNullOrEmpty(id) && CAND_ID_SHAPE.IsMatch(id); }
        private static readonly System.Collections.Generic.HashSet<string> REVIEW_KINDS =
            new System.Collections.Generic.HashSet<string> { "卡", "配方", "流程" };

        // ---- op: reviewList（`_待确认.mjs 修订`，只读）----
        public string ReviewList(string payload)
        {
            string id = ExtractString(payload, "pendingId");
            if (!PendingIdOk(id))
                return "{\"ok\":false,\"code\":2,\"out\":\"\",\"err\":\"待办编号形状不对（应为 T + 3~6 位数字）：" + Esc(id ?? "") + "\"}";
            try
            {
                var args = new List<string> { ToolPath("_待确认.mjs"), "修订", "--id", id, "--json" };
                int exit; string se;
                string so = RunNodeRaw(args.ToArray(), 60000, out exit, out se, DataRoot);
                Log("reviewList " + id + " exit=" + exit + " out=" + SliceForLog((so ?? "").Replace("\r\n", " | ")));
                return "{\"ok\":true,\"code\":" + exit + ",\"out\":\"" + Esc(so ?? "") + "\",\"err\":\"" + Esc(se ?? "") + "\"}";
            }
            catch (Exception ex)
            {
                Log("reviewList " + id + " FAILED: " + ex.Message);
                return "{\"ok\":false,\"code\":-1,\"out\":\"\",\"err\":\"" + Esc(ex.Message) + "\"}";
            }
        }

        // ---- op: reviewCandidate（`_待确认.mjs 候选`，写库 ⇒ 进写闸）----
        public string ReviewCandidate(string payload)
        {
            string id = ExtractString(payload, "pendingId");
            if (!PendingIdOk(id))
                return "{\"ok\":false,\"code\":2,\"out\":\"\",\"err\":\"待办编号形状不对（应为 T + 3~6 位数字）：" + Esc(id ?? "") + "\"}";
            string kind = ExtractString(payload, "kind");
            if (string.IsNullOrEmpty(kind) || !REVIEW_KINDS.Contains(kind))
                return "{\"ok\":false,\"code\":2,\"out\":\"\",\"err\":\"kind 必须是 卡 / 配方 / 流程，收到：" + Esc(kind ?? "") + "\"}";
            string target = ExtractString(payload, "target");
            if (string.IsNullOrEmpty(target))
                return "{\"ok\":false,\"code\":2,\"out\":\"\",\"err\":\"缺少 target（卡号 / 配方 id / 流程名）\"}";
            string text = ExtractString(payload, "text");
            if (string.IsNullOrEmpty(text))
                return "{\"ok\":false,\"code\":2,\"out\":\"\",\"err\":\"缺少 text（候选修订正文）\"}";
            if (!WriteGate.Wait(1200000)) return "{\"ok\":false,\"code\":2,\"out\":\"\",\"err\":\"等待写入闸超时（另有落库/重建在跑）\"}";
            string tmp = null;
            try
            {
                var args = new List<string> { ToolPath("_待确认.mjs"), "候选", "--id", id, "--kind", kind, "--target", target };
                tmp = Path.Combine(Path.GetTempPath(), "gn-review-cand-" + DateTime.Now.Ticks + ".txt");
                File.WriteAllText(tmp, text, new UTF8Encoding(false));
                args.Add("--payload-file"); args.Add(tmp);
                int exit; string se;
                string so = RunNodeRaw(args.ToArray(), 60000, out exit, out se, DataRoot);
                Log("reviewCandidate " + id + " " + kind + " exit=" + exit + " out=" + SliceForLog((so ?? "").Replace("\r\n", " | ")));
                return "{\"ok\":true,\"code\":" + exit + ",\"out\":\"" + Esc(so ?? "") + "\",\"err\":\"" + Esc(se ?? "") + "\"}";
            }
            catch (Exception ex)
            {
                Log("reviewCandidate " + id + " FAILED: " + ex.Message);
                return "{\"ok\":false,\"code\":-1,\"out\":\"\",\"err\":\"" + Esc(ex.Message) + "\"}";
            }
            finally
            {
                /* ⚠ 2026-11-04（外部复核实测 P0·Critical）：取闸必须放闸。
                   此处原先的 finally **只删临时文件、不放写闸** ⇒ 一次 reviewCandidate
                   调用就永久占住壳的写闸（此后所有写操作排队 20 分钟）。
                   判据见 tests\neg-shell-writegate.cjs。 */
                if (tmp != null) { try { File.Delete(tmp); } catch { } }
                WriteGate.Release();
            }
        }

        // ---- op: reviewAdopt（`_待确认.mjs 采用` = 正式写入入口，写库 ⇒ 进写闸）----
        public string ReviewAdopt(string payload)
        {
            string id = ExtractString(payload, "pendingId");
            if (!PendingIdOk(id))
                return "{\"ok\":false,\"code\":2,\"out\":\"\",\"err\":\"待办编号形状不对（应为 T + 3~6 位数字）：" + Esc(id ?? "") + "\"}";
            string candId = ExtractString(payload, "candId");
            if (!CandIdOk(candId))
                return "{\"ok\":false,\"code\":2,\"out\":\"\",\"err\":\"候选号形状不对（应为 c- + 12 位小写 hex）：" + Esc(candId ?? "") + "\"}";
            if (!WriteGate.Wait(1200000)) return "{\"ok\":false,\"code\":2,\"out\":\"\",\"err\":\"等待写入闸超时（另有落库/重建在跑）\"}";
            try
            {
                var args = new List<string> { ToolPath("_待确认.mjs"), "采用", "--id", id, "--candidate", candId };
                if (ExtractString(payload, "dry") == "1") args.Add("--dry");
                int exit; string se;
                string so = RunNodeRaw(args.ToArray(), 180000, out exit, out se, DataRoot);
                Log("reviewAdopt " + id + " " + candId + " exit=" + exit + " out=" + SliceForLog((so ?? "").Replace("\r\n", " | ")));
                return "{\"ok\":true,\"code\":" + exit + ",\"out\":\"" + Esc(so ?? "") + "\",\"err\":\"" + Esc(se ?? "") + "\"}";
            }
            catch (Exception ex)
            {
                Log("reviewAdopt " + id + " FAILED: " + ex.Message);
                return "{\"ok\":false,\"code\":-1,\"out\":\"\",\"err\":\"" + Esc(ex.Message) + "\"}";
            }
            /* ⚠ 2026-11-04（外部复核实测 P0·Critical）：取闸必须放闸。
               此处原先**连 finally 都没有** ⇒ 一次 reviewAdopt 调用就永久占住壳的写闸。
               reviewAdopt 是「审核与正式入库」的**正式写入入口**，用户点一下就把写闸焊死。
               判据见 tests\neg-shell-writegate.cjs。 */
            finally { WriteGate.Release(); }
        }

        // ---- op: readFile（限题库根内，≤4MB）----
        public string ReadFile(string payload)
        {
            try
            {
                string rel = ExtractString(payload, "path");
                string abs, why;
                if (!TryResolveInsideRoot(rel, out abs, out why)) throw new Exception(why);
                var fi = new FileInfo(abs);
                if (!fi.Exists) throw new Exception("文件不存在：" + rel);
                if (fi.Length > 4 * 1024 * 1024) throw new Exception("文件过大（>4MB）：" + rel);
                string text = File.ReadAllText(abs, Encoding.UTF8);
                return "{\"ok\":true,\"text\":\"" + Esc(text) + "\"}";
            }
            catch (Exception ex)
            {
                return "{\"ok\":false,\"error\":\"" + Esc(ex.Message) + "\"}";
            }
        }

        // ---------------- 小工具 ----------------
        /* ★ 2026-11-04（外部复核实测 F06）：AddFlag 拒绝以 `--` 开头的值。
           修前：前端把 `note="--force"` 送进来时，这里原样拼出 `--note --force` ——
           QuoteArgs 只防 shell 分词，不防 Node argv 解析；已迁移到 _参数.mjs 的工具靠
           "已知带值 flag 无条件消费下一个参数"兜住了，没迁移的旗舰工具（_标记复习）
           则直接中招（--force 被凭空打开，四道门禁全绕过）。
           双保险：C# 侧在此拒绝形状非法的值（fail-loud，回 ok:false 给前端），
           Node 侧 _参数.mjs 仍然兜底 —— 两道防线互相独立。 */
        static void AddFlag(List<string> args, string payload, string key, string flag)
        {
            string v = ExtractString(payload, key);
            if (!string.IsNullOrEmpty(v))
            {
                if (v.StartsWith("--"))
                    throw new ArgumentException("字段 " + key + " 的值不允许以 -- 开头（会被解析成另一个开关）：\"" + v + "\"");
                args.Add(flag); args.Add(v);
            }
        }
        static string TrimTail(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            s = s.Replace("\r\n", " | ");
            return s.Length > 400 ? s.Substring(s.Length - 400) : s;
        }
        static string SliceForLog(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            return s.Length > 300 ? s.Substring(0, 300) : s;
        }
        /* ★ 2026-11-04（外部复核整改配套）：诊断用的**完整**输出切片。
           为什么要有它：SliceForLog 只留**前** 300 字，而工具的失败原因往往在**后面**
           （"绑定校验 · 任务 …" 之后才是"① 格式：**不通过**"和真因）⇒
           切片把真因切掉了，日志里只剩一句无害的开头，排查时完全看不出为什么失败。
           这不是给门禁放宽，是给**排障**留证据（只在会失败的几个 op 上用）。 */
        static string SliceForDiag(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            return s.Length > 2000 ? s.Substring(0, 2000) + "…(截断)" : s;
        }

        /* 分片（唯一实现；tests\chunk-roundtrip.cjs 与之同构并逐字符比对）：
           ① 片长按 UTF-8 字节预算算，单条 postMessage 不再逼近 1MB 线（F-02）；
           ② **绝不把代理对切成两半**：切两半时 Chromium 会把孤代理换成 U+FFFD；更致命的是旧实现 len-- 之后
              游标仍按原片长前进 ⇒ 尾部静默少发字符（F-01 实测「已发送 1433599/1433600，完整=false」）。
           不变量：string.Concat(SplitByByteBudget(s, b)) 与 s **逐字符相等**；片数与片长只由本函数算，调用方不得另算 n。 */
        public static List<string> SplitByByteBudget(string s, int byteBudget)
        {
            var parts = new List<string>();
            if (s == null) return parts;
            if (s.Length == 0) { parts.Add(""); return parts; }
            int pos = 0;
            while (pos < s.Length)
            {
                int len = 0, used = 0;
                while (pos + len < s.Length)
                {
                    char c = s[pos + len];
                    bool pair = char.IsHighSurrogate(c) && pos + len + 1 < s.Length && char.IsLowSurrogate(s[pos + len + 1]);
                    // 字节数口径必须与 Encoding.UTF8.GetByteCount 一致：代理对 4；孤代理按替换字符 U+FFFD 算 3
                    int cb = pair ? 4 : (char.IsSurrogate(c) ? 3 : (c < 0x80 ? 1 : (c < 0x800 ? 2 : 3)));
                    if (len > 0 && used + cb > byteBudget) break;   // 满片即止；len==0 时至少收 1 个字符，保证游标一定前进
                    used += cb;
                    len += pair ? 2 : 1;
                }
                parts.Add(s.Substring(pos, len));
                pos += len;
            }
            return parts;
        }

        /* 跑 node 子进程、把 stdout/stderr/退出码一并拿回的**唯一实现**（2026-11-12 修 F02）。
           改前的形态（两处各一份，Mark 那处的注释自己都写着"ReadToEnd 先阻塞读完 ⇒ WaitForExit(ms)
           的返回值永远用不上"）：
               stdout = p.StandardOutput.ReadToEnd();      // 子进程不关流 ⇒ 这里永久阻塞
               stderr = p.StandardError.ReadToEnd();       // 而且两流**同步**读：谁先写满管道就互相等
               if (!p.WaitForExit(timeoutMs)) { Kill(); }  // ← 走到这里子进程通常已退出 ⇒ 超时判据不可达
           ⇒ 工具一卡死：界面永远转圈，而 WriteGate 在 finally 里释放不掉（此后所有写入排队等死），
             "超时杀进程"从未真正生效过。
           现在：**两路异步读**（互不阻塞、也不会被对方写满管道卡住）+ `WaitForExit(timeoutMs)` 判超时
           → `Kill()` + 有界等流收尾（拿到多少算多少，绝不无限等）。
           outCode：真实退出码；**超时被杀记 124**（与既有契约同码）且**不抛**，由调用方决定怎么报。 */
        string RunNodeCapture(string[] args, int timeoutMs, string forceDataRoot, out int outCode, out string outErr)
        {
            var psi = new ProcessStartInfo
            {
                FileName = "node.exe",
                Arguments = QuoteArgs(args),
                UseShellExecute = false,
                CreateNoWindow = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            /* ★ 2026-11-03（批次 4）：个别工具**不认 `--data`**（`_待确认.mjs` 只读 CTB_DATA）⇒ 由壳把库根
               显式注入子进程环境，避免"壳以为库在 A、工具以为库在 B"。只在调用方显式给了库根时设置，
               其余调用照旧继承环境（行为不变）。
               ★★ 2026-12-01（P0·用户报障「重建后仍无 _状态.json」·开发模式必现）：
               **默认就注入 DataRoot**（`forceDataRoot` 为空时用 DataRoot 兜底）。
               起因：工具自己算库根（`_库根.mjs` 的四级回退 CTB_DATA > <AppRoot>\..\数据 >
               <AppRoot>\数据 > AppRoot），而**它的 AppRoot = 工具目录的上一级**，与壳的 AppRoot 起点不同。
               在**开发模式**下（exe 在 <仓库>\src\app\、工具在 <仓库>\src\tools\）：
               工具的 AppRoot = <仓库>\src ⇒ 四级回退落到第 ④ 条「拒绝把源码树当作库根」⇒ **硬失败**
               （那条判据本身是对的：静默写进源码树会污染仓库）⇒ 状态包没重建 ⇒ 界面弹
               「重建后仍无 _状态.json」。
               本仓 13 处子进程调用都踩同一个坑 ⇒ **在底座一处注入**，而不是逐点补参数。
               ⚠ 传的是壳自己解析出来的 `DataRoot`，与工具**独立解析**的结果在发布包布局下本就一致
               （发布包：AppRoot\..\数据）；开发模式下则是壳唯一正确的那个 ⇒ 两边必定同库。 */
            psi.EnvironmentVariables["CTB_DATA"] = string.IsNullOrEmpty(forceDataRoot) ? DataRoot : forceDataRoot;
            using (var p = Process.Start(psi))
            {
                var soTask = p.StandardOutput.ReadToEndAsync();
                var seTask = p.StandardError.ReadToEndAsync();
                if (!p.WaitForExit(timeoutMs))
                {
                    try { p.Kill(); } catch { }
                    try { p.WaitForExit(5000); } catch { }
                    outCode = 124;
                    outErr = (BoundedResult(seTask) ?? "") + "\n[超时] node 子进程 " + (timeoutMs / 1000) + "s 未退出，已强制结束";
                    return BoundedResult(soTask);
                }
                outCode = p.ExitCode;
                outErr = BoundedResult(seTask);
                return BoundedResult(soTask);
            }
        }

        /** 等异步读取收尾，**有界**：超时或异常一律返回已拿到的部分（拿不到就是空串）。
            为什么不用 `await`：本文件是同步的 WinForms 消息循环代码，`await` 会把调用点变成异步、
            牵动一大片调用链；而这里的等待发生在子进程**已经退出或已被杀**之后，流必然收尾 ⇒
            有界 `Wait` 足够，且不会造成新的阻塞风险。 */
        static string BoundedResult(Task<string> t)
        {
            try { return t.Wait(5000) ? (t.Result ?? "") : ""; }
            catch { return ""; }
        }

        /* 跑 node 的**唯一底座**：返回值仍是 stdout，但退出码与 stderr 一并带出。
           为什么要有 outCode（2026-10-29 R2 SC-02 / D-01）：原实现把退出码在**返回处就丢掉了**，
           而 `_配方.mjs 校验` 的退出码是被测试钉死的契约（tests\neg-recipe-contract.cjs:141/160：
           通过=0 / 拒收=1 / 参数错=2）。丢掉它 ⇒ Recipe() 只能硬编码 code:0 ⇒
           页面把"拒收"渲染成绿色「✔ 校验通过」（失败被讲成成功，L1 阻断项）。
           outCode = 进程真实退出码；超时被杀记 124（与 Mark 同码）且**不抛**，由包装决定怎么报。
           ★ 2026-11-12（F02）：进程代码本身收敛到 `RunNodeCapture`（异步读 + 超时必达），本方法只保留签名。 */
        string RunNodeRaw(string[] args, int timeoutMs, out int outCode, out string outErr, string forceDataRoot = null)
        {
            return RunNodeCapture(args, timeoutMs, forceDataRoot, out outCode, out outErr);
        }

        /* 门禁语义包装（既有调用方的口径**不变**）：0/1 均正常（1=有未通过项）；其他=失败（抛错）。
           需要真实退出码的调用方（Recipe）直接用 RunNodeRaw —— 不要在这里加分支，
           也不要再复制一份进程代码（同一事实两个实现正是 SC-07 要收敛的东西）。 */
        string RunNode(string[] args, int timeoutMs)
        {
            int code; string se;
            string so = RunNodeRaw(args, timeoutMs, out code, out se);
            if (code == 124) throw new Exception("node 子进程 " + (timeoutMs / 1000) + "s 未退出，已强制结束");
            if (code != 0 && code != 1)
                throw new Exception("node 退出码 " + code + "：" + ((se ?? "").Trim().Length > 0 ? se.Trim() : (so ?? "").Trim()));
            return so;
        }
/// <summary>真正懂 JSON 字符串转义的取值器（唯一实现，两个 ExtractString 共用）。
        /// 逐字符扫描：找 "key"，跳到冒号后必须是引号，再按 JSON 规则读到闭合引号
        /// —— \" 不算闭合、\\ 跳两字符、\uXXXX 解成字符。找不到或不是字符串 → false。</summary>
        public static bool TryReadJsonString(string json, string key, out string value)
        {
            value = null;
            if (string.IsNullOrEmpty(json) || string.IsNullOrEmpty(key)) return false;
            string pat = "\"" + key + "\"";
            int k = json.IndexOf(pat, StringComparison.Ordinal);
            if (k < 0) return false;
            int i = k + pat.Length;
            while (i < json.Length && char.IsWhiteSpace(json[i])) i++;
            if (i >= json.Length || json[i] != ':') return false;
            i++;
            while (i < json.Length && char.IsWhiteSpace(json[i])) i++;
            if (i >= json.Length || json[i] != '"') return false;    // 非字符串 → 不取
            i++;
            var sb = new StringBuilder();
            while (i < json.Length)
            {
                char c = json[i];
                if (c == '"') { value = sb.ToString(); return true; }   // 正常闭合
                if (c == '\\')
                {
                    if (i + 1 >= json.Length) return false;             // 悬空反斜杠 = 坏 JSON
                    char n = json[i + 1];
                    switch (n)
                    {
                        case '"': sb.Append('"'); i += 2; break;
                        case '\\': sb.Append('\\'); i += 2; break;
                        case '/': sb.Append('/'); i += 2; break;
                        case 'n': sb.Append('\n'); i += 2; break;
                        case 'r': sb.Append('\r'); i += 2; break;
                        case 't': sb.Append('\t'); i += 2; break;
                        case 'b': sb.Append('\b'); i += 2; break;
                        case 'f': sb.Append('\f'); i += 2; break;
                        case 'u':
                            if (i + 5 < json.Length)
                            {
                                int code;
                                if (int.TryParse(json.Substring(i + 2, 4), System.Globalization.NumberStyles.HexNumber,
                                                 System.Globalization.CultureInfo.InvariantCulture, out code))
                                { sb.Append((char)code); i += 6; }
                                else return false;
                            }
                            else return false;
                            break;
                        default: sb.Append(n); i += 2; break;
                    }
                    continue;
                }
                sb.Append(c); i++;
            }
            return false;                                                 // 没闭合 → 坏 JSON，不给半个值
        }

/// <summary>把参数拼成 Windows 命令行（CRT 规则）：先把每个参数里的反斜杠与引号
        /// 按 CRT 规则转义，再用双引号包住。
        /// ⚠ 2026-10-12 修（审计 BUG-13·高 的第二环）：原实现把 " 换成 \"（Linux 风格）。
        /// Windows 规则不同：先转义反斜杠、再转义引号，且**结尾处的反斜杠要翻倍**；
        /// 否则"内容以 \ 结尾 + 闭合引号"会把闭合引号吃掉，后一个参数被吞进本参数
        /// （实测 node 收到 ["--note","本卷不含 \" --date 2026-10-12"] ⇒ --date 丢失）。
        /// 回归见 tests/neg-shell-args.cjs（引号/反斜杠/尾随反斜杠/中文/空串）。</summary>
        static string QuoteArgs(string[] args)
        {
            var sb = new StringBuilder();
            for (int i = 0; i < args.Length; i++)
            {
                if (i > 0) sb.Append(' ');
                sb.Append('"');
                string a = args[i] ?? "";
                for (int k = 0; k < a.Length; k++)
                {
                    int bs = 0;
                    while (k < a.Length && a[k] == '\\') { bs++; k++; }
                    if (k == a.Length) { sb.Append('\\', bs * 2); k--; break; }    // 收尾反斜杠：翻倍
                    if (a[k] == '"') { sb.Append('\\', bs * 2 + 1); sb.Append('"'); }  // 引号前补一个
                    else { sb.Append('\\', bs); sb.Append(a[k]); }
                }
                sb.Append('"');
            }
            return sb.ToString();
        }
        public static string Esc(string s)
        {
            if (s == null) return "";
            var sb = new StringBuilder();
            foreach (char c in s)
            {
                switch (c)
                {
                    case '\\': sb.Append("\\\\"); break;
                    case '"': sb.Append("\\\""); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < ' ') sb.Append("\\u").Append(((int)c).ToString("x4"));
                        else sb.Append(c);
                        break;
                }
            }
            return sb.ToString();
        }
/// <summary>⚠ 2026-10-12 修（审计 BUG-13·高）：原实现是"找下一个引号"，**不认转义** ——
        /// 家长在批改备注里写一个英文双引号（如 见"P3"），浏览器发来的是 \"，
        /// 于是闭合引号判错位置 ⇒ 值被截断/清空；再叠加 QuoteArgs 用 Linux 风格转义，
        /// 截断产物以反斜杠结尾会把闭合引号吃掉 ⇒ 实测 note 变成空字符串，
        /// 而工具退出码仍是 0、界面照报"已落库" ⇒ **静默数据损坏**。现统一走 TryReadJsonString。</summary>
        static string ExtractString(string json, string key)
        {
            string v;
            return TryReadJsonString(json, key, out v) ? v : "";
        }
        /* ⚠ 2026-10-29（R2 审计 SC-01(5)）：这里原有那个「按字符还原转义」的静态方法（35 行）。
           它已被 TryReadJsonString 取代（上面 ExtractString 的注释就是那次修复写的），
           全仓零引用（只有定义行本身命中）—— 死代码删掉。
           留着的代价是维护者以为"转义还原还有第二条路"，而那条路从来没被走过。 */
        static string ExtractArray(string json, string key)
        {
            if (json == null) return "[]";
            string pat = "\"" + key + "\"";
            int k = json.IndexOf(pat, StringComparison.Ordinal);
            if (k < 0) return "[]";
            int c = json.IndexOf('[', k);
            if (c < 0) return "[]";
            int depth = 0, i = c;
            bool inStr = false, esc = false;
            for (; i < json.Length; i++)
            {
                char ch = json[i];
                if (inStr) { if (esc) esc = false; else if (ch == '\\') esc = true; else if (ch == '"') inStr = false; continue; }
                if (ch == '"') inStr = true;
                else if (ch == '[') depth++;
                else if (ch == ']') { depth--; if (depth == 0) return json.Substring(c, i - c + 1); }
            }
            return "[]";
        }
        /* 解析 `_待确认.mjs 同步` 的 stdout，逐行产出 {id,status,line}。
         *
         * ⚠ 2026-10-21 修（用户报障「待办办完之后还会弹出来，不能消失」的**第二个**根因）：
         *   旧实现用 `line.IndexOf("T0")` 找编号 ⇒ 只认 **T001~T099**。台账编号早已涨到 T196，
         *   T1xx 的行一个都匹配不上 ⇒ results 恒为 `[]`。而前端把「results 为空」当成"没拿到逐条结果"
         *   而不报错，于是照常弹绿字「已落库 Txxx（工具幂等，重复提交不会双计）」并清本地草稿，
         *   实际上工具那边可能是「↔ 已是已作废，跳过」——用户看到成功、待办却原地不动。
         *   现改为：`T` + **至少 3 位数字**（不限定首位），逐字符扫描到非数字为止，编号长度自适应。
         *   契约：本函数只认「行首状态符 + 编号」的行；一行都解析不出 ⇒ 返回 "[]"，
         *   前端据此必须报错（见 v2\js\views\pending.js 的 hasResults 判据）。 */
        static string ParseResults(string stdout)
        {
            var sb = new StringBuilder("[");
            bool first = true;
            if (stdout != null)
            {
                foreach (var rawLine in stdout.Split('\n'))
                {
                    string line = rawLine.Trim();
                    if (line.Length < 5) continue;
                    /* 只认带状态符的行：✔(U+2714) 落库 / ↔(U+2194) 跳过 / ✖(U+2716) 不存在。
                       不带状态符的行（如「同步完成：…」汇总行）一律不当结果。 */
                    char mark = line[0];
                    if (mark != '✔' && mark != '↔' && mark != '✖') continue;
                    string id = ScanId(line);
                    if (id == null) continue;
                    string status = mark == '↔' ? "skipped" : (mark == '✖' ? "missing" : "ok");
                    if (!first) sb.Append(",");
                    first = false;
                    sb.Append("{\"id\":\"").Append(id).Append("\",\"status\":\"").Append(status)
                      .Append("\",\"line\":\"").Append(Esc(line)).Append("\"}");
                }
            }
            sb.Append("]");
            return sb.ToString();
        }
        /* 从一行里扫出第一个「T + ≥3 位数字」的编号（T001…T999…T1000 都能认） */
        static string ScanId(string line)
        {
            for (int i = 0; i <= line.Length - 4; i++)
            {
                if (line[i] != 'T') continue;
                int j = i + 1, digits = 0;
                while (j < line.Length && IsDigit(line[j])) { j++; digits++; }
                if (digits >= 3) return line.Substring(i, j - i);
            }
            return null;
        }
        static bool IsDigit(char c) { return c >= '0' && c <= '9'; }
    }

    // ============================================================================
    public class ShellForm : Form
    {
        WebView2 wv;
        HostBridge bridge;
        NotifyIcon tray;
        CoreWebView2Environment env;
        bool dueNotified = false;
        /* ★ 2026-10-30（审计 S03）：入口页与端口真源的**运行期副本**。
           导航白名单（NavigationStarting）与消息桥来源校验（OnWebMessage）读的是同一对字段，
           不在两处各算一次 —— 否则两条判据迟早漂移成"一个放行、一个拒绝"。
           homePagePath=null / srvPortValue=null 会**全部拒绝**（fail-safe：宁可不通，不可错放）。 */
        string homePagePath = null;
        string srvPortValue = null;
        bool srcLogged = false;   // 只记一次"来源校验已生效"，免得每次消息都刷日志

        public ShellForm()
        {
            bridge = new HostBridge();
            Text = "拾光小册";
            Width = 1500; Height = 950;
            StartPosition = FormStartPosition.CenterScreen;
            WindowState = FormWindowState.Maximized;
            try
            {
                /* 图标在程序目录（AppRoot）。老布局下它躺在 _桌面v2\ 里，一并兼容。 */
                string icoPath = Path.Combine(HostBridge.AppRoot, "ctb.ico");
                if (!File.Exists(icoPath)) icoPath = Path.Combine(HostBridge.AppRoot, "_桌面v2", "ctb.ico");
                if (File.Exists(icoPath)) { Icon = new System.Drawing.Icon(icoPath, 32, 32); ShowIcon = true; }
                else Icon = System.Drawing.SystemIcons.Application;
            }
            catch { Icon = System.Drawing.SystemIcons.Application; }
            Font = new System.Drawing.Font("Microsoft YaHei UI", 9F);
            wv = new WebView2 { Dock = DockStyle.Fill };
            Controls.Add(wv);
            InitWeb();
            Shown += (s, e) => { InitTray(); CheckDueReminder(); };
        }

        async void InitWeb()
        {
            try
            {
                string udf = Path.Combine(HostBridge.UserDataDir, "wv2-profile");
                HostBridge.Log("creating env, udf=" + udf);
                /* 2026-10-12（搬迁工作区后实测）：只靠环境变量 WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
                   传调试参数，**新用户数据目录下不再生效**（9223 起不来，测试门禁的 CDP 步骤卡住）。
                   改为显式读该环境变量并塞进 CoreWebView2EnvironmentOptions；
                   环境变量为空时 opts=null ⇒ **日常使用行为与原来完全一致**，只是给开发/测试留了可靠开关。 */
                string extraArgs = Environment.GetEnvironmentVariable("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS");
                CoreWebView2EnvironmentOptions envOpts = string.IsNullOrEmpty(extraArgs)
                    ? null
                    : new CoreWebView2EnvironmentOptions { AdditionalBrowserArguments = extraArgs };
                if (envOpts != null) HostBridge.Log("extra browser args: " + extraArgs);
                /* ★ 2026-10-30 加：用户数据目录「一个不行换下一个」，且每条失败都留痕。
                   事件（用户 2026-10-30 报障，两张截图）：①双击先被 Windows SmartScreen 拦住
                   （「Windows 已保护你的电脑…发行者 CTB Local Signer」）；②放行后弹
                   「拾光小册 · 初始化失败 / 请求的资源在使用中。(异常来自 HRESULT:0x800700AA)」。
                   实测根因**不是**"目录被别的进程锁着"（当时的排查第一反应，已排除：没有第二个
                   实例、没有 msedgewebview2 子进程、profile 里也没有被独占的句柄）：
                   运行区目录（程序根 `app\` 的上一级）整棵树被打了 Windows **低强制性完整性标签**
                   （S:AI(ML;OICIID;NW;;;LW)，DSH 文件沙箱授权的常驻副作用，会继承给新写入文件），
                   于是 拾光小册.exe 也带低标签 ⇒ 进程以**低完整性**跑（实测令牌 IL=0x1000）
                   ⇒ 写不了中完整性的 %LOCALAPPDATA% ⇒ WebView2 建不出用户数据目录，
                   报出来的就是 0x800700AA/ERROR_BUSY。同一原因也让 shell.log 写不进去。
                   对照实验：把同一份 app 复制到不带标签的目录、标签置 Medium，进程 IL=0x2000，
                   WebView2 正常 ready ⇒ 单一根因、两个症状。
                   所以这里加的是**可诊断性**而不是"绕过"：候选目录逐个试，每次失败把路径 +
                   异常类型 + HRESULT 写进日志，再用最后一条异常走原有失败弹窗。 */
                var udfCandidates = new List<string> { udf, Path.Combine(HostBridge.AppRoot, "wv2-profile") };
                Exception lastEnvErr = null;
                foreach (string cand in udfCandidates)
                {
                    try
                    {
                        if (cand != udf) HostBridge.Log("creating env（降级重试）, udf=" + cand);
                        env = await CoreWebView2Environment.CreateAsync(null, cand, envOpts);
                        await wv.EnsureCoreWebView2Async(env);
                        if (cand != udf) HostBridge.Log("已降级到备用用户数据目录：" + cand);
                        lastEnvErr = null;
                        break;
                    }
                    catch (Exception ex)
                    {
                        lastEnvErr = ex;
                        HostBridge.Log("creating env FAILED at " + cand + " : " + ex.GetType().Name + ": " + ex.Message
                            + " (HRESULT=0x" + (ex.HResult & 0xFFFFFFFF).ToString("X8") + ")");
                    }
                }
                if (lastEnvErr != null) throw lastEnvErr;
                HostBridge.Log("webview ready");
                wv.CoreWebView2.WebMessageReceived += OnWebMessage;
                await wv.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(
                    "window.ctbHost={postMessage:function(s){window.chrome.webview.postMessage(s);}};");
                /* ★ 2026-10-29（R2 SC-09）：把端口真源解析出来的值**注入页面**。
                   为什么必须由壳注入：页面是 file:// 打开的 —— 不能 fetch 本地 json、不能 import
                   Node 模块，只能靠注入（与本仓 `版本.js` 注入 window.__GNOTE_VERSION__ 同一手法）。
                   覆盖顺序仍是：?ctbPort= → localStorage → 这里的注入值 → location.port（服务端模式）。 */
                string srvPort = HostBridge.ResolveSrvPort();
                if (!string.IsNullOrEmpty(srvPort))
                    await wv.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(
                        "window.__ctbPortDefault='" + srvPort + "';");
                /* 前端入口：新布局就在程序根（app\index.html）；老布局在 app\v2\index.html，一并兼容。 */
                string homePath = Path.Combine(HostBridge.AppRoot, "index.html");
                if (!File.Exists(homePath)) homePath = Path.Combine(HostBridge.AppRoot, "v2", "index.html");
                if (!File.Exists(homePath)) throw new Exception("找不到界面文件：期望 " + Path.Combine(HostBridge.AppRoot, "index.html") + "（程序目录不完整？）");
                string home = new Uri(homePath).AbsoluteUri;
                /* ★ 2026-10-29（R2 SC-09/SC-07 端口真源收敛）：端口不再在本文件写死。
                   真源 = 程序根 `端口.json` 的 default，CTB_PORT 环境变量优先（见 ResolveSrvPort）。
                   C# 不能 import 前端/Node 的模块 ⇒ 走"一处 JSON 真源 + 各方读取"。
                   真源读不到 ⇒ **不猜**：端口置空 ⇒ 下方导航白名单关掉整个 http 一侧
                   （fail-loud 记日志 + fail-safe 拒绝），而不是退回一个写死的默认端口。 */
                /* ★ 2026-10-30（审计 S03 导航白名单）：
                   改前判据是**字符串前缀** `u.StartsWith("http://127.0.0.1:"+srvPort)`，两个缺陷：
                     ① `http://127.0.0.1:7187@attacker.example/` 会**通过**（userinfo 形态：真正的
                        host 是 attacker.example，字符串却以白名单前缀开头）—— 审计实测；
                     ② 只要**以该端口数字开头**的主机名也会误放（`http://127.0.0.1:71870/` 一类）。
                   而且 file: 分支只有"等于入口就放行"、"其余一律 Dispatch 给系统程序"，
                   **没有默认拒绝** ⇒ 任意 file: 链接都能触发外部程序。
                   现在：判据统一走 `NavGuard`（Uri 严格解析 → scheme / userinfo / host / 真实端口），
                   非 {本应用入口页, 本机服务端同源} 一律 Cancel；file: 只在**库根内**才转交
                   内置阅读器/系统程序（历史产品行为），库外 file: 与其它 scheme 全部拒绝并留痕。 */
                homePagePath = homePath;
                srvPortValue = srvPort;
                HostBridge.Log("navigation whitelist = file:" + NavGuard.EntryPath(homePath)
                    + " + http://127.0.0.1:" + (string.IsNullOrEmpty(srvPort) ? "(关闭：端口真源不可读)" : srvPort) + "/");
                wv.CoreWebView2.NavigationStarting += (s, e) =>
                {
                    string u = e.Uri, nwhy;
                    if (NavGuard.IsAllowedNavigation(u, homePagePath, srvPortValue, out nwhy)) return;
                    HostBridge.Log("REJECT nav: " + u + " ← " + nwhy);
                    e.Cancel = true;
                    /* 库内 file:（题干.md / 原卷截图…）仍交内置阅读器或系统程序 —— 这是历史产品行为；
                       库外 file: 与所有非白名单 scheme **一律不转发**（转发 = 白名单形同虚设）。 */
                    Uri nu;
                    string pwhy;
                    if (NavGuard.TryParse(u, out nu, out pwhy) && nu.Scheme == Uri.UriSchemeFile)
                    {
                        string p = LocalLinks.FileUriToPath(u), abs, why2;
                        if (p != null && bridge.TryResolveInsideRoot(p, out abs, out why2))
                        {
                            /* ★ 2026-11-02（R3/R4）：与 openFile **同一条判据**（类型准入在 Dispatch 内唯一实现）。
                               导航链没有"回执"可回，所以只把结果记进日志；类型被拒时同样只定位不打开。 */
                            LocalLinks.OpenResult r = LocalLinks.Dispatch(this, env, u);
                            HostBridge.Log("nav: 库内 file: " + (r.Ok ? "已打开 " : "未打开（" + (r.Err ?? "") + "）") + u);
                        }
                        else HostBridge.Log("nav: 库外 file: 链接不转发：" + u);
                    }
                };
                wv.CoreWebView2.NewWindowRequested += (s, e) =>
                {
                    /* ★ 2026-10-30（S03）：新窗口同样只允许"库内 file:"（内置阅读器/系统程序），
                       其它 scheme 一律不转发 —— 改前这里对任意 URI 无条件 Dispatch。 */
                    e.Handled = true;
                    Uri nw;
                    string pwhy;
                    if (!NavGuard.TryParse(e.Uri, out nw, out pwhy))
                    {
                        HostBridge.Log("REJECT new-window: " + e.Uri + " ← " + pwhy);
                        return;
                    }
                    if (nw.Scheme != Uri.UriSchemeFile)
                    {
                        HostBridge.Log("REJECT new-window（非 file: 不转发）：" + e.Uri);
                        return;
                    }
                    string p = LocalLinks.FileUriToPath(e.Uri), abs, why2;
                    if (p != null && bridge.TryResolveInsideRoot(p, out abs, out why2))
                    {
                        /* ★ 2026-11-02（R3/R4）：同 openFile 的判据（见上一条注释）。 */
                        LocalLinks.OpenResult r = LocalLinks.Dispatch(this, env, e.Uri);
                        HostBridge.Log("new-window: 库内 file: " + (r.Ok ? "已打开 " : "未打开（" + (r.Err ?? "") + "）") + e.Uri);
                    }
                    else HostBridge.Log("REJECT new-window（库外 file:）：" + e.Uri);
                };

                /* ★ 2026-11-02（审计 A1 桌面侧 → R5）：**资源请求白名单**（新机制）。
                   判据本体在 NavGuard.IsAllowedResource（为什么需要、放行哪些，注释都写在那里）。
                   挂载点的三条硬要求：
                     ① 过滤器用 `"*"` + `CoreWebView2WebResourceContext.All` —— 只拦某几类会留下
                        "其余 scheme 照样出网"的口子；`e.Response` 不设就是**原样放行**，命中白名单时
                        什么都不做（语义与开销都最省）。
                     ② 必须在 `Navigate(home)` **之前**挂上：挂晚了首屏 js/css/图片已经出去了。
                     ③ 非白名单一律造一个 403 空响应。.NET 包装里**没有** Cancel API，
                        可用形态是 `args.Response`（可写）+ 环境对象的
                        `CoreWebView2Environment.CreateWebResourceResponse(Stream, int StatusCode,
                        string ReasonPhrase, string Headers)` —— 已按本仓 SDK 1.0.2903.40
                        （vendor\webview2\Microsoft.Web.WebView2.Core.dll）逐个核对签名。
                   ⚠ 事件在 UI 线程触发：处理器里**不许**阻塞（这里只做一次纯函数判定 + 赋值）。 */
                wv.CoreWebView2.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
                wv.CoreWebView2.WebResourceRequested += (s, e) =>
                {
                    string ru = null;
                    try { ru = e.Request.Uri; } catch (Exception ex) { HostBridge.Log("resource: 读 e.Request.Uri 失败 " + ex.Message); }
                    string rwhy;
                    if (NavGuard.IsAllowedResource(ru, srvPortValue, out rwhy)) return;
                    HostBridge.Log("REJECT resource: " + (ru ?? "(null)") + " ← " + rwhy);
                    try { e.Response = env.CreateWebResourceResponse(null, 403, "Forbidden", "text/plain; charset=utf-8"); }
                    catch (Exception ex) { HostBridge.Log("REJECT resource: 构造 403 响应失败 " + ex.Message); }
                };
                HostBridge.Log("resource whitelist = file:{" + HostBridge.AppRoot + ", " + HostBridge.DataRoot
                    + "} + http://127.0.0.1:" + (string.IsNullOrEmpty(srvPort) ? "(关闭：端口真源不可读)" : srvPort)
                    + "/ + data: + blob: + about:blank");

                /* ★ 2026-10-12 开发期禁用缓存（修"改了 JS 不生效"，实测踩到）。
                   起因：改了 v2\js\host.js 后重跑门禁，页面仍在用**旧脚本** ——
                   `file://` 下 WebView2 照样缓存 JS/CSS。表现极隐蔽：门禁 FAIL 里显示的 URL
                   还带着本该已被修掉的旧拼接结果，让人以为"我的修复没写对"，
                   其实代码早就改了、只是没加载。
                   做法：`CTB_DEV=1` 时调用 `CoreWebView2.Profile.ClearBrowsingDataAsync`
                   把磁盘缓存清掉（对 <script>/<img>/<link> 全部生效，不只是 fetch）。
                   日常使用不加该环境变量 ⇒ 行为与从前完全一致（仍走缓存，启动更快）。 */
                bool devMode = string.Equals(Environment.GetEnvironmentVariable("CTB_DEV"), "1", StringComparison.OrdinalIgnoreCase);
                if (devMode)
                {
                    try
                    {
                        wv.CoreWebView2.Profile.ClearBrowsingDataAsync(
                            Microsoft.Web.WebView2.Core.CoreWebView2BrowsingDataKinds.DiskCache).Wait(3000);
                        HostBridge.Log("dev mode: 已清浏览缓存（CTB_DEV=1），确保加载最新 JS/CSS");
                    }
                    catch (Exception ex) { HostBridge.Log("dev mode 清缓存失败（不影响功能）：" + ex.Message); }
                }

                wv.CoreWebView2.Navigate(home);
                HostBridge.Log("navigated: " + home);
            }
            catch (Exception ex)
            {
                HostBridge.Log("InitWeb FAILED: " + ex);
                /* ★ 2026-10-30 加：失败提示要能直接指向"最可能的那种原因"，而不是只说删目录。
                   成因与实测过程见上面 CreateAsync 前那段注释（低完整性标签导致 0x800700AA）。
                   提示里同时带出「日志降级到哪」和「三个落点都写不进去时的原因」——
                   2026-10-30 那次排查最大的坑就是日志本身静默消失。 */
                var lines = new List<string>();
                lines.Add(ex.Message);
                lines.Add("");
                lines.Add("常见原因与处置：");
                lines.Add("· 请求的资源在使用中 / 0x800700AA：微信/浏览器等正在或曾经占用同一个数据目录，");
                lines.Add("  或本程序所在目录被 Windows 打上了「低强制性完整性标签」（这时进程权限不足，");
                lines.Add("  既建不了数据目录也写不了日志）。命令提示符里执行");
                lines.Add("     icacls \"<程序目录>\" /setintegritylevel (OI)(CI)M /T");
                lines.Add("  把整棵树恢复成中完整性即可；先确认路径再执行。");
                lines.Add("· 若反复失败：删除 %LOCALAPPDATA%\\拾光小册\\wv2-profile 后重开。");
                lines.Add("");
                lines.Add("日志：%LOCALAPPDATA%\\拾光小册\\shell.log（也可能降级写到程序目录）。");
                if (!string.IsNullOrEmpty(HostBridge.LastLogError)) lines.Add("日志状态：" + HostBridge.LastLogError);
                MessageBox.Show(string.Join("\r\n", lines.ToArray()), "拾光小册 · 初始化失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
                Close();
            }
        }

        void OnWebMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            string raw;
            try { raw = e.TryGetWebMessageAsString(); } catch { HostBridge.Log("webmessage: read failed"); return; }
            string id = HostBridge_Extract(raw, "id");
            string op = HostBridge_Extract(raw, "op");
            /* ★ 2026-10-30（审计 S03 消息桥来源校验）：改前**没有**这道检查 ——
               InitWeb 向文档注入 window.ctbHost（AddScriptToExecuteOnDocumentCreatedApi 无条件注入），
               而 OnWebMessage 直接按 op 分发业务命令（readFile / regen / mark / pendingResolve /
               createStudent / recipe / openFile / revealFile / pdf / print …）⇒ 只要有一刻
               顶层文档不是你自己的页面（S01 注入成功、导航被绕过、链接带进来的外部页），
               它就能以"本应用"的身份读写题库、起进程。现在每次处理前先核 e.Source：
               必须是**本应用入口页**（file:，按规范化后的本地路径比）或**本机服务端同源**
               （http + userinfo 为空 + host ∈ {127.0.0.1, localhost} + 端口 = 真源端口），
               否则记日志 + 回 {"ok":false,"error":...}，**不进入任何业务分支**。
               ⚠ 两个实测形态（一次性 C# 探针，file:// 页面 postMessage）决定了判据写法：
                  · Source 会长成 `file:///D:/…/index.html`（LocalPath 已是解码后的本地路径，
                    含中文/空格的百分号编码不用自己再解）；
                  · 页面一旦 `history.replaceState(null,'','#bank')`（本仓 shell.js:28 就这条），
                    Source 变成 `file:///D:/…/index.html#bank` —— 所以**不能拿整串比**，
                    必须取 Uri.LocalPath（它天然丢掉 query 与 fragment），否则改一次 hash 后
                    全站消息都会被判不受信任（那才是更坏的 bug）。 */
            string src = null;
            try { src = e.Source; } catch (Exception ex) { HostBridge.Log("webmessage: 读 e.Source 失败 " + ex.Message); }
            string srcWhy;
            if (!NavGuard.IsTrustedSource(src, homePagePath, srvPortValue, out srcWhy))
            {
                HostBridge.Log("webmessage REJECT id=" + id + " op=" + op + " source=" + (src == null ? "(null)" : src) + " ← " + srcWhy);
                PostToWeb(id, "{\"ok\":false,\"error\":\"消息来源不受信任（已拒绝）：" + EscJs(srcWhy) + "\"}");
                return;
            }
            if (!srcLogged)
            {
                srcLogged = true;
                HostBridge.Log("webmessage 来源校验已生效，首个可信 source=" + src);
            }
            int pk = raw.IndexOf("\"payload\"");
            string payload = pk < 0 ? "{}" : ExtractObjectRaw(raw, pk);

            System.Threading.Tasks.Task.Run(() =>
            {
                string resp = null;
                /* ★ 2026-12-01（C1 修复·分派体顶层兜底）：此前这个 Task.Run 里**只有各 op 内部**的
                   try/catch，**分派体本身没有兜底**。⇒ 任何一个"没被内部 try 包住"的抛异常
                   （`bridge.ReadState()` 就是这样一个：文件被占用/权限异常时 `File.ReadAllText` 直接抛）
                   都会让整个 lambda 带着异常逃逸：**前端既不 resolve 也不 reject**（壳没回包），
                   一直等到 host.js 的 180 秒桥超时，界面停在 boot 态；而且**壳日志里也没有这一行**
                   （异常没经过任何 Log）⇒ 用户看到"一直转圈"，排查者看不到任何原因。

                   修法：整条分派链抽成独立方法 `DispatchOp`，那里**包一层 try/catch**；
                   catch 里把异常转成**结构化失败响应**回给前端。
                   响应形状**沿用本文件既有约定**（`{"ok":false,"error":"…"}`，见 openFile/revealFile/pdf
                   等分支），并按前端 host.js `bridge()` 的判据核对过：
                     · host.js 先看**信封层** `m.ok`（壳回包固定 true）；
                     · 再看**业务层** `data.ok === false` ⇒ reject(new Error(data.error || data.err || data.regenError))。
                   ⇒ `{"ok":false,"code":-1,"error":"…","err":"…"}` 落在业务层，前端**立刻 reject**，
                     界面直接显示原因，**不再等 180 秒超时**。
                   ⚠ `code` 用 -1（非 0）：工具类通道的约定是「code 是工具的真实退出码，0=成功」，
                     这里不是工具退出而是**壳自身异常**，给非 0 才能让任何按 `code!==0` 判失败的消费点
                     也把它当失败（而不是"没给 code ⇒ undefined"这种巧合）。 */
                try
                {
                    resp = DispatchOp(op, payload, raw);
                }
                catch (Exception ex)
                {
                    /* 兜底响应本身也必须能安全转义（异常消息里可能有引号/换行/控制字符）。 */
                    string why = ex.GetType().Name + ": " + ex.Message;
                    HostBridge.Log("op FAILED id=" + id + " op=" + op + " ← " + why);
                    resp = "{\"ok\":false,\"code\":-1,\"error\":\"" + EscJs(why) + "\",\"err\":\"" + EscJs(why) + "\"}";
                }
                if (resp == null) return;
                HostBridge.Log("responding id=" + id + " op=" + op + " bytes=" + resp.Length);
                BeginInvoke((Action)(() => PostToWeb(id, resp)));
            });
        }

        /* ★ 2026-12-01（C1）：op 分派链的唯一实现 —— 从 OnWebMessage 的 Task.Run 里抽出来，
           目的是让**整条链**能被一层 try/catch 包住（见 OnWebMessage 里的说明）。
           抽出来不改变任何分支的行为：分支体逐字照搬，只有缩进从 16 空格变成 12 空格。
           ⚠ EscJs：产出的是 **JSON 字符串字面量**里的内容（不是 HTML），
              `<` `>` 在 JSON 字符串里无害 —— 取证见 tests\neg-shell-escape-and-dispatch.cjs。 */
        string DispatchOp(string op, string payload, string raw)
        {
            string resp = null;
            if (op == "hello") resp = "{\"version\":\"" + EscJs(HostBridge.AppVersionString()) + "\",\"appRoot\":\"" + EscJs(HostBridge.AppRoot) + "\",\"dataRoot\":\"" + EscJs(HostBridge.DataRoot) + "\",\"port\":\"" + EscJs(HostBridge.ResolveSrvPort() ?? "") + "\"}";
            else if (op == "state") { string s = bridge.ReadState(); resp = s != null ? s : bridge.Rebuild(); }
            else if (op == "regen") resp = bridge.Rebuild();
            else if (op == "pendingResolve") resp = bridge.PendingResolve(payload);
            else if (op == "pendingAdd") resp = bridge.PendingAdd(payload);
            /* ★ 2026-11-03（批次 4）：人工修订通道 —— 候选（写）/ 修订链（只读）/ 正式写入（写）。 */
            else if (op == "reviewList") resp = bridge.ReviewList(payload);
            else if (op == "reviewCandidate") resp = bridge.ReviewCandidate(payload);
            else if (op == "reviewAdopt") resp = bridge.ReviewAdopt(payload);
            /* ★ 2026-10-23 新增：新建学生（空库第一步）。
               起因（用户实测 BUG#1）：空库里没有任何地方能建"孩子"，新用户进门就堵死。 */
            else if (op == "createStudent") resp = bridge.CreateStudent(payload);
            else if (op == "mark") resp = bridge.Mark(payload);
            /* ★ 2026-11-29：红字异议的界面裁决通道（用户在待办工作台直接裁决）。
               透明转发到 _标记复习.mjs 异议裁决，见 HostBridge.ConflictResolve 的注释。 */
            else if (op == "conflictResolve") resp = bridge.ConflictResolve(payload);
            /* ★ 2026-10-27 新增：配方层通道（界面「录题」页）。
               壳只做透明转发，配方逻辑全在 _配方.mjs —— 加一条反例不需要重编壳。 */
            else if (op == "recipe") resp = bridge.Recipe(payload);
            /* ★ 2026-11-03（批次 1 收尾「页面接线」）：录题任务通道（三层校验 / 人工确认）。
               白名单纪律同 recipe：op 名固定、参数逐项映射，见 HostBridge.TaskCheck/TaskConfirm。 */
            else if (op == "taskCheck") resp = bridge.TaskCheck(payload);
            else if (op == "taskConfirm") resp = bridge.TaskConfirm(payload);
            /* ★ 2026-11-04：录题**入库**通道（校验通过 + 已确认 ⇒ 落成真错题卡）。
               白名单纪律同上，见 HostBridge.IngestLand。写用户库 ⇒ 进写闸。 */
            else if (op == "ingestLand") resp = bridge.IngestLand(payload);
            else if (op == "worksheetWrite") resp = bridge.WorksheetWrite(payload);
            else if (op == "readFile") resp = bridge.ReadFile(payload);
            else if (op == "openFile")
            {
                /* 越界一律拒（F-03）：Path.Combine 对绝对路径「直接返回第二参」，不校验就能拿系统程序开任意 exe。
                   ★ 2026-11-02（审计 A2/A3 → R3/R4）：门禁之后还有**类型准入**（唯一实现在
                   LocalLinks.RouteFor：图片/pdf 交系统程序、.md 走内置阅读器、其余只定位不打开），
                   且回执按**真实结果**给 —— 改前只要过了路径门禁就回 {"ok":true}，
                   于是"文件不存在 / 系统程序打不开 / 类型被拒"在页面上全变成"成功但没反应"。 */
                string rel = ExtractStringTop(raw, "path"), abs, why;
                if (!bridge.TryResolveInsideRoot(rel, out abs, out why))
                {
                    HostBridge.Log("openFile REJECTED: " + rel + " ← " + why);
                    resp = "{\"ok\":false,\"error\":\"" + EscJs(why) + "\"}";
                }
                else
                {
                    try
                    {
                        LocalLinks.OpenResult r = LocalLinks.Dispatch(this, env, new Uri(abs).AbsoluteUri);
                        HostBridge.Log("openFile " + rel + " → " + (r.Ok ? "ok" : "失败：" + r.Err));
                        resp = r.Ok ? "{\"ok\":true}" : "{\"ok\":false,\"error\":\"" + EscJs(r.Err) + "\"}";
                    }
                    catch (Exception ex)
                    {
                        HostBridge.Log("openFile FAILED: " + rel + " ← " + ex.Message);
                        resp = "{\"ok\":false,\"error\":\"" + EscJs(ex.Message) + "\"}";
                    }
                }
            }
            else if (op == "revealFile")
            {
                string rel = ExtractStringTop(raw, "path"), abs, why;
                if (!bridge.TryResolveInsideRoot(rel, out abs, out why))
                {
                    // 与 e2e「壳侧 revealFile op 已装载」探针同口径：越界也写 reveal FAILED，日志可被断言看见
                    HostBridge.Log("reveal FAILED [" + rel + "]: " + why);
                    resp = "{\"ok\":false,\"error\":\"" + EscJs(why) + "\"}";
                }
                else resp = LocalLinks.Reveal(abs) ? "{\"ok\":true}" : "{\"ok\":false,\"error\":\"资源管理器打不开该路径（文件不存在）\"}";
            }
            else if (op == "print")
            {
                /* ⚠ 2026-10-11 新增（用户实测报障：「点打印，打印机不应答」）：
                   WebView2 里 `window.print()` 是**空操作** —— 打印对话框必须由宿主实现。
                   官方 API：ICoreWebView2_16::ShowPrintUI（WebView2 Win32 1.0.1518.46 起；
                   本仓 SDK 1.0.2903.40 / 运行时 153.x 均支持，见 WebView2.idl:3238）。
                   kind=system → 系统打印对话框（可直接选打印机）；kind=browser → 浏览器打印预览。
                   必须在 UI 线程调用。对话框是异步的：这里**立刻回执**（不等它关闭），
                   页面侧据回执决定何时清空打印区，避免把桥堵住 10 分钟。 */
                try
                {
                    string kind = ExtractStringTop(raw, "kind");
                    CoreWebView2PrintDialogKind dlg = (kind == "browser")
                        ? CoreWebView2PrintDialogKind.Browser
                        : CoreWebView2PrintDialogKind.System;
                    HostBridge.Log("print: ShowPrintUI(" + dlg + ")");
                    BeginInvoke((Action)(() =>
                    {
                        try
                        {
                            /* ⚠ .NET 包装里 ShowPrintUI 返回 **void**（不是 Task），不能 await；
                               而且它在"对话框弹出"时就返回、**不是**等用户关掉它 ⇒ 页面侧**不能**靠回执去清空打印区
                               （那样会在对话框还开着时把卷面清掉）。页面侧改为：壳通道下保留卷面不清，
                               顺便让 Ctrl+P 这条退路也能印出正确内容。 */
                            wv.CoreWebView2.ShowPrintUI(dlg);
                            HostBridge.Log("print: dialog shown");
                            /* ★ 2026-11-27（用户报障「点『关闭』反应特别慢」—— 实测复盘）：
                               壳的**浏览器式**打印预览（edge://print）开着时，**主页面一个鼠标事件都收不到**
                               （CDP Input 派发 0 命中，连页面里临时放的探针按钮也收不到 click；
                               关掉预览后立刻恢复）⇒ 用户回到主界面点「关闭」，那一下**根本没送到页面**
                               ⇒ 抽屉纹丝不动 ⇒ 表现为「点了没反应 / 特别慢」，而页面侧毫无线索。
                               ⚠ 壳侧**给不出**"预览已关闭"的信号：WebView2 SDK 1.0.2903.40 只有
                               ShowPrintUI/PrintAsync/PrintToPdf*，**无对话框事件**；实测该预览也
                               **不是独立 Win32 窗口**（枚举可见窗口只有主窗「拾光小册」）⇒ 窗口标题判据同样不成立。
                               ⇒ 所以修法全部落在**页面侧**（src/app/js/shell.js 的 S.printLock）：
                               页面自己判断"输入回来了"（能收到点击 ⇒ 预览已关）并撤遮罩。 */
                        }
                        catch (Exception ex) { HostBridge.Log("print FAILED: " + ex.Message); }
                    }));
                    resp = "{\"ok\":true,\"mode\":\"showprintui\",\"kind\":\"" + EscJs(kind == "browser" ? "browser" : "system") + "\"}";
                }
                catch (Exception ex)
                {
                    HostBridge.Log("print FAILED: " + ex.Message);
                    resp = "{\"ok\":false,\"error\":\"" + EscJs(ex.Message) + "\"}";
                }
            }
            else if (op == "pdf")
            {
                /* 2026-10-11 新增（用户报障「点打印没反应」的**根治性替代路**）：
                   用户目标是「打出来给孩子纸面重做」，而打印对话框能否成功还取决于打印机/驱动。
                   PrintToPdfAsync 把当前卷面直接写成 PDF —— **不依赖任何打印机**，
                   产物可用系统默认 PDF 阅读器打开再打印，也可存档/发到打印店。
                   路径必须落在题库根内（复用唯一实现 TryResolveInsideRoot，防越界写）。
                   PrintToPdfAsync 要在 UI 线程发起，而本分派跑在 Task.Run 里 ⇒
                   用 TaskCompletionSource + BeginInvoke 桥接，并**等它完成**再回执（页面才知道何时去打开文件）。 */
                string rel = ExtractStringTop(raw, "path"), abs, why;
                if (!bridge.TryResolveInsideRoot(rel, out abs, out why))
                {
                    HostBridge.Log("pdf REJECTED: " + rel + " ← " + why);
                    resp = "{\"ok\":false,\"error\":\"" + EscJs(why) + "\"}";
                }
                else
                {
                    /* 成品名只到分钟。提前报重名；并发时仍由同目录 File.Move 保证不覆盖。 */
                    const string collision = "同名 PDF 已存在，原文件已保留。请等到下一分钟再试。";
                    string dir = Path.GetDirectoryName(abs);
                    string tmpPdf = Path.Combine(dir, "." + Guid.NewGuid().ToString("N") + ".tmp.pdf");
                    Action cleanup = () =>
                    {
                        try { File.Delete(tmpPdf); }
                        catch (Exception ex) { HostBridge.Log("pdf: 临时文件清理失败：" + ex.Message); }
                    };
                    try
                    {
                        if (File.Exists(abs)) throw new IOException(collision);
                        Directory.CreateDirectory(dir);
                        var tcs = new System.Threading.Tasks.TaskCompletionSource<bool>();
                        /* 2026-11-21（用户要求「孩子试卷与家长答案册都要有页数编号」）：
                           原来传 null（默认设置）= 无页眉页脚 ⇒ 多页卷的 PDF 和纸面都没有页码，
                           散页后无法复原顺序，答案册与试卷页页对不上。
                           Chromium 打印管线的 CSS @page 边框盒计数器（@bottom-center 等）不被
                           WebView2 支持 ⇒ 页码只能走引擎自带打印页脚：「第 x 页，共 y 页」
                           由引擎逐页计、天然准确（随系统语言，zh-CN 即中文）。
                           页眉 = 前端透传的卷名（HeaderTitle 显式覆盖 document.title，否则
                           试卷/答案册/家长报告的页眉全都印页面标题「拾光小册」，无法区分）；
                           页脚左侧默认印本地 file:/// 路径（隐私红线），FooterUri 显式清空，
                           被拒则退应用名。设置构造失败退回 null（= 原行为，无页码但能出 PDF）。 */
                        string docTitle = ExtractStringTop(raw, "title");
                        BeginInvoke((Action)(async () =>
                        {
                            if (tcs.Task.IsCanceled) return;   // 排队期间已超时，不再发起打印
                            /* 2026-11-21 实测（部署壳日志）：设置构造原本放在外面的分派线程
                               （Task.Run），env 的 RCW 跨线程 QI ICoreWebView2Environment6 抛
                               InvalidCastException（Unable to cast to …Environment6）⇒ 每次都
                               静默退回 null、页码不出现。 PrintToPdfAsync 本来就要求 UI 线程，
                               设置构造同属一条路 —— 一起挪进 BeginInvoke，并改用与官方示例
                               同源的 wv.CoreWebView2.Environment（控件已就绪的真实环境对象）。 */
                            Microsoft.Web.WebView2.Core.CoreWebView2PrintSettings psPdf = null;
                            try
                            {
                                psPdf = wv.CoreWebView2.Environment.CreatePrintSettings();
                                psPdf.ShouldPrintHeaderAndFooter = true;
                                psPdf.HeaderTitle = string.IsNullOrEmpty(docTitle) ? "拾光小册" : docTitle;
                                try { psPdf.FooterUri = " "; }
                                catch (Exception exF)
                                {
                                    HostBridge.Log("pdf: FooterUri 空格被拒（" + exF.Message + "），页脚左侧改印应用名");
                                    try { psPdf.FooterUri = "拾光小册"; } catch (Exception) { }
                                }
                                HostBridge.Log("pdf: 已启用打印页眉页脚（页眉=" + psPdf.HeaderTitle + "，页脚=页码）");
                            }
                            catch (Exception exPs)
                            {
                                psPdf = null;
                                HostBridge.Log("pdf: 打印设置构造失败，本次退回默认（无页码）← " + exPs.Message);
                            }
                            try
                            {
                                bool okPdf = await wv.CoreWebView2.PrintToPdfAsync(tmpPdf, psPdf);
                                HostBridge.Log("pdf: PrintToPdfAsync -> " + okPdf + " " + abs);
                                tcs.TrySetResult(okPdf);
                            }
                            catch (Exception ex) { HostBridge.Log("pdf FAILED: " + ex.Message); tcs.TrySetException(ex); }
                            /* 引擎不支持取消：超时后即使迟到写完，也只能清理临时文件。 */
                            finally { if (tcs.Task.IsCanceled) cleanup(); }
                        }));
                        if (!tcs.Task.Wait(60000))
                        {
                            tcs.TrySetCanceled();
                            throw new TimeoutException("生成 PDF 超时（60s）");
                        }
                        if (!tcs.Task.Result) throw new IOException("PrintToPdfAsync 返回 false");
                        var pdf = new FileInfo(tmpPdf);
                        if (!pdf.Exists || pdf.Length == 0) throw new IOException("未生成有效的 PDF 文件，请重试");
                        long bytes = pdf.Length;
                        File.Move(tmpPdf, abs);
                        resp = "{\"ok\":true,\"path\":\"" + EscJs(rel) + "\",\"bytes\":\"" + bytes + "\"}";
                    }
                    catch (Exception ex)
                    {
                        HostBridge.Log("pdf FAILED: " + ex.Message);
                        string error = ex is IOException && File.Exists(abs) ? collision : ex.GetBaseException().Message;
                        resp = "{\"ok\":false,\"error\":\"" + EscJs(error) + "\"}";
                    }
                    finally { cleanup(); }
                }
            }
            else if (op == "printDirect")
            {
                /* 2026-10-11 新增（用户要求「像 Word/WPS 那样点一下就打」）：
                   WebView2 的 PrintAsync 直接打到指定打印机、**不弹任何对话框**，
                   这正是 Word/WPS 的体验；而 ShowPrintUI 只是打开预览、要用户再点一次打印。
                   实现要点：PrintSettings 来自 CoreWebView2Environment.CreatePrintSettings()；
                   不传 printer 就用系统默认打印机；PrintAsync 的返回值是打印状态枚举，
                   可直接区分「成功 / 打印机不可用 / 其他错误」，便于如实回执给页面。 */
                try
                {
                    string want = ExtractStringTop(raw, "printer");
                    var tcsP = new System.Threading.Tasks.TaskCompletionSource<string>();
                    BeginInvoke((Action)(async () =>
                    {
                        try
                        {
                            var ps = env.CreatePrintSettings();
                            if (string.IsNullOrEmpty(want))
                            {
                                /* 不传名字时必须解析**系统默认打印机名**：
                                   PrintAsync 需要明确的 PrinterName，空名字会被判无效设置 ⇒ OtherError + 0 页空作业（实测）。 */
                                try { want = new System.Drawing.Printing.PrinterSettings().PrinterName; }
                                catch (Exception ex2) { HostBridge.Log("printDirect: 取默认打印机失败 " + ex2.Message); }
                            }
                            if (!string.IsNullOrEmpty(want)) ps.PrinterName = want;
                            else HostBridge.Log("printDirect: 警告——没拿到打印机名，可能失败");
                            /* 实测：只设 PrinterName 时 status=OtherError（1.5 秒即返回 ⇒ 被快速判为"设置对该打印机无效"，
                               官方文档口径：E_INVALIDARG + OTHER_ERROR）。怀疑默认页面尺寸/边距对这个 IPP 类驱动无效，
                               所以显式给 A4 与常规边距/缩放（单位：英寸）。 */
                            try
                            {
                                ps.PageWidth = 8.27;      // A4 210mm
                                ps.PageHeight = 11.69;    // A4 297mm
                                ps.MarginTop = 0.4; ps.MarginBottom = 0.4; ps.MarginLeft = 0.4; ps.MarginRight = 0.4;
                                ps.ScaleFactor = 1.0;
                                ps.ShouldPrintBackgrounds = true;
                                ps.ShouldPrintHeaderAndFooter = false;
                                HostBridge.Log("printDirect: 已设 A4 " + ps.PageWidth + "x" + ps.PageHeight + " in, bg=" + ps.ShouldPrintBackgrounds);
                            }
                            catch (Exception ex3) { HostBridge.Log("printDirect: 设打印参数失败 " + ex3.Message); }
                            HostBridge.Log("printDirect: PrintAsync printer=" + (string.IsNullOrEmpty(want) ? "(default)" : want));
                            var status = await wv.CoreWebView2.PrintAsync(ps);
                            HostBridge.Log("printDirect: status=" + status);
                            tcsP.TrySetResult(status.ToString());
                        }
                        catch (Exception ex) { HostBridge.Log("printDirect FAILED: " + ex.Message); tcsP.TrySetException(ex); }
                    }));
                    if (!tcsP.Task.Wait(180000)) resp = "{\"ok\":false,\"error\":\"直接打印超时（180s）\"}";
                    else
                    {
                        /* ★ 2026-12-09（B-05）：WebView2 PrintAsync 状态必须如实回执——
                           本机实测 status 恒为 OtherError 且生成 0 字节空作业（见下文 printPdf 注释），
                           修前无论什么状态都写 ok:true ⇒ 违反本仓「失败必须说失败」铁律。
                           现在只有 Succeeded 才判成功，其他状态一律 ok:false 并带 status；printPdf 的路径不动。 */
                        string st = tcsP.Task.Result;
                        if (st == "Succeeded") resp = "{\"ok\":true,\"status\":\"" + EscJs(st) + "\"}";
                        else resp = "{\"ok\":false,\"status\":\"" + EscJs(st) + "\",\"error\":\"直接打印失败（WebView2 PrintAsync 返回 " + EscJs(st) + "）\"}";
                    }
                }
                catch (Exception ex)
                {
                    HostBridge.Log("printDirect FAILED: " + ex.Message);
                    resp = "{\"ok\":false,\"error\":\"" + EscJs(ex.Message) + "\"}";
                }
            }
            else if (op == "printPdf")
            {
                /* 2026-10-11 新增：**把已生成的 PDF 交给系统打印** —— 用户要的「像 Word/WPS 点一下就出纸」。
                   为什么不用 WebView2 的 PrintAsync：实测在本机恒定 status=OtherError 且生成 0 字节空作业
                   （显式传打印机名 + A4 参数后仍失败）；而 PrintToPdfAsync 同内容却正常。
                   为什么用 shell 的 print 动词：本机 .pdf 关联到 KWPS.PDF.9，其注册表里**有 print 动词**
                   （wps.exe /prometheus /pdf /n /p "%1"）。实测用它打印那份 963KB 重做卷，
                   打印机自身计数器 TotalImpressions 7965→7968（**真的印了 3 页**）。
                   路径必须落在题库根内（复用唯一实现 TryResolveInsideRoot）。 */
                string rel = ExtractStringTop(raw, "path"), abs, why, pext;
                if (!bridge.TryResolveInsideRoot(rel, out abs, out why))
                {
                    HostBridge.Log("printPdf REJECTED: " + rel + " ← " + why);
                    resp = "{\"ok\":false,\"error\":\"" + EscJs(why) + "\"}";
                }
                else if (!File.Exists(abs)) resp = "{\"ok\":false,\"error\":\"PDF 不存在：" + EscJs(rel) + "\"}";
                /* ★ 2026-11-02（R3 同一条判据，附带）：这里也是一处"把库内文件交给 ShellExecute"
                   （`Verb=print`），改前同样没有类型准入 —— payload.path 是页面给的，
                   传一个库内 .bat 进来就会走系统关联的 print 动词。复用同一张表：
                   非图片/PDF 一律不交系统程序（本功能实际只用 .pdf，行为不变）。 */
                else if (LocalLinks.RouteFor(abs, out pext) != LocalLinks.OpenRoute.System)
                    resp = "{\"ok\":false,\"error\":\"该类型不交系统程序（printPdf 走 R3 的类型准入）：" + EscJs(rel) + "\"}";
                else
                {
                    try
                    {
                        var psi = new System.Diagnostics.ProcessStartInfo(abs);
                        psi.Verb = "print";
                        psi.UseShellExecute = true;
                        System.Diagnostics.Process.Start(psi);
                        HostBridge.Log("printPdf: shell print verb -> " + abs);
                        resp = "{\"ok\":true,\"mode\":\"shell-print-verb\",\"path\":\"" + EscJs(rel) + "\"}";
                    }
                    catch (Exception ex)
                    {
                        HostBridge.Log("printPdf FAILED: " + ex.Message);
                        resp = "{\"ok\":false,\"error\":\"" + EscJs(ex.Message) + "\"}";
                    }
                }
            }
            else if (op == "quit")
            {
                resp = "{\"ok\":true}";
                BeginInvoke((Action)(() => { try { if (tray != null) tray.Visible = false; } catch { } Application.Exit(); }));
            }
            else resp = "{\"ok\":false,\"error\":\"unknown op\"}";
            return resp;
        }


        // PostWebMessageAsJson 有 1MB 硬限（_状态.json 已 1.3MB+，还会涨）→ 大响应切片传输，页面侧重组。
        // 预算按 **UTF-8 字节数**算（F-02）：题库中文/emoji 占比高时「字符数」会低估真实体积，且 Esc 把 " 变 \" 还会再胀一倍。
        const int MSG_LIMIT_BYTES = 256 * 1024;
        void PostToWeb(string id, string resp)
        {
            try
            {
                if (resp == null) return;
                int bytes = Encoding.UTF8.GetByteCount(resp);
                if (bytes <= MSG_LIMIT_BYTES)
                {
                    wv.CoreWebView2.PostWebMessageAsJson("{\"ctb\":\"resp\",\"id\":\"" + id + "\",\"ok\":true,\"data\":" + resp + "}");
                    return;
                }
                var parts = HostBridge.SplitByByteBudget(resp, MSG_LIMIT_BYTES);
                int n = parts.Count;   // n = **实际片数**（旧实现按算出来的原 n 发、len-- 后游标多走 1 ⇒ 尾部静默丢字符，F-01）
                for (int i = 0; i < n; i++)
                {
                    wv.CoreWebView2.PostWebMessageAsJson("{\"ctb\":\"resp-part\",\"id\":\"" + id + "\",\"i\":" + i + ",\"n\":" + n + ",\"part\":\"" + HostBridge.Esc(parts[i]) + "\"}");
                }
                HostBridge.Log("posted CHUNKED id=" + id + " chars=" + resp.Length + " bytes=" + bytes + " parts=" + n);
            }
            catch (Exception ex) { HostBridge.Log("post failed: " + ex.Message); }
        }

        // 复用桥小工具（静态壳方法薄封装，避免把解析器设为 public 后到处调）
        static string HostBridge_Extract(string json, string key)
        {
            string pat = "\"" + key + "\"";
            int k = json.IndexOf(pat, StringComparison.Ordinal);
            if (k < 0) return "";
            int colon = json.IndexOf(':', k + pat.Length);
            int q1 = json.IndexOf('"', colon + 1);
            if (q1 < 0) return "";
            int q2 = json.IndexOf('"', q1 + 1);
            return q2 < 0 ? "" : json.Substring(q1 + 1, q2 - q1 - 1);
        }
/// <summary>与 ExtractString 同源。旧版比它还差一档：连反斜杠都不还原
        /// （路径含 \ 时得到 a\\b 错路径、含引号时被截断成"含\"）。现统一走 TryReadJsonString。</summary>
        static string ExtractStringTop(string json, string key)
        {
            string v;
            return HostBridge.TryReadJsonString(json, key, out v) ? v : "";
        }
        static string ExtractObjectRaw(string json, int from)
        {
            int c = json.IndexOf('{', from);
            if (c < 0) return "{}";
            int depth = 0; bool inStr = false, esc = false;
            for (int i = c; i < json.Length; i++)
            {
                char ch = json[i];
                if (inStr) { if (esc) esc = false; else if (ch == '\\') esc = true; else if (ch == '"') inStr = false; continue; }
                if (ch == '"') inStr = true;
                else if (ch == '{') depth++;
                else if (ch == '}') { depth--; if (depth == 0) return json.Substring(c, i - c + 1); }
            }
            return "{}";
        }
/// <summary>把字符串塞进 JSON 字面量位置时做最小转义。
        /// ⚠ 2026-10-12 修（审计 BUG-17·中）：原实现只处理 \ / " / CR / LF，
        /// **漏掉 TAB、BS、NUL 等其余控制字符**；而 JSON.parse 对裸控制字符一律 THROWS。
        /// 调用点里 `why`（越界拒绝原因）含**前端可控的 rel**、ex.Message 含文件路径，
        /// 一旦带 TAB，壳回执就是非法 JSON ⇒ 前端 host.js 的 catch 吞掉后该请求
        /// 既不 resolve 也不 reject ⇒ 一直卡到 30 秒超时。同文件的 Esc（:414）早就做全了，
        /// 这里纯属漏网。现按同一口径：所有 &lt;0x20 走 \u00XX。</summary>
        static string EscJs(string s)
        {
            if (s == null) return "";
            var sb = new StringBuilder();
            foreach (char c in s)
            {
                switch (c)
                {
                    case '\\': sb.Append("\\\\"); break;
                    case '"': sb.Append("\\\""); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    case '\b': sb.Append("\\b"); break;
                    case '\f': sb.Append("\\f"); break;
                    default:
                        if (c < ' ') sb.Append("\\u").Append(((int)c).ToString("x4"));
                        else sb.Append(c);
                        break;
                }
            }
            return sb.ToString();
        }

        // ---- 托盘 ----
        void InitTray()
        {
            System.Drawing.Icon trayIcon = null;
            try
            {
                string icoPath = Path.Combine(HostBridge.AppRoot, "ctb.ico");
                if (!File.Exists(icoPath)) icoPath = Path.Combine(HostBridge.AppRoot, "_桌面v2", "ctb.ico");
                if (File.Exists(icoPath)) trayIcon = new System.Drawing.Icon(icoPath, 16, 16);
            }
            catch { }
            tray = new NotifyIcon { Icon = trayIcon ?? System.Drawing.SystemIcons.Shield, Text = "拾光小册 · 双击打开", Visible = true };
            var menu = new ContextMenuStrip();
            menu.Items.Add("打开拾光小册", null, (s, e) => RestoreFromTray());
            menu.Items.Add("刷新数据（只读重进）", null, (s, e) => { try { wv.CoreWebView2.PostWebMessageAsJson("{\"ctb\":\"evt\",\"evt\":\"refresh\"}"); } catch { } });
            menu.Items.Add("全量重建（约 10 秒，后台跑）", null, (s, e) =>
            {
                System.Threading.Tasks.Task.Run(() =>
                {
                    bridge.Rebuild();
                    try { BeginInvoke((Action)(() => { try { wv.CoreWebView2.PostWebMessageAsJson("{\"ctb\":\"evt\",\"evt\":\"refresh\"}"); } catch { } })); } catch { }
                });
            });
            menu.Items.Add("重载界面", null, (s, e) => wv.CoreWebView2.Reload());
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("退出", null, (s, e) => { tray.Visible = false; Application.Exit(); });
            tray.ContextMenuStrip = menu;
            tray.DoubleClick += (s, e) => RestoreFromTray();
            uint msg = NativeMethods.RegisterWindowMessage("TaskbarCreated");
            NativeMethods.TaskbarCreatedMsg = msg;
            new RestoreTrayHelper(tray, this);
        }
        internal class NativeMethods
        {
            [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint RegisterWindowMessage(string m);
            public static uint TaskbarCreatedMsg;
        }
        internal class RestoreTrayHelper : System.Windows.Forms.NativeWindow
        {
            NotifyIcon tray; ShellForm form;
            public RestoreTrayHelper(NotifyIcon t, ShellForm f) { tray = t; form = f; this.CreateHandle(new CreateParams()); }
            protected override void WndProc(ref Message m)
            {
                if (NativeMethods.TaskbarCreatedMsg != 0 && m.Msg == (int)NativeMethods.TaskbarCreatedMsg)
                { try { tray.Visible = false; tray.Visible = true; } catch { } }
                base.WndProc(ref m);
            }
        }
        public void RestoreFromTray()
        {
            if (!Visible) Show();
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Maximized;
            Activate();
        }
        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            base.OnFormClosing(e);
            if (tray != null) tray.Visible = false;
        }

        // ---- 到期气泡提醒（与 v1 同语义，独立 dueNotified）----
        void CheckDueReminder()
        {
            var t = new System.Windows.Forms.Timer { Interval = 90000 };
            t.Tick += (s, e) =>
            {
                t.Stop();
                if (dueNotified) return;
                dueNotified = true;
                try
                {
                    string stateJson = bridge.ReadState();
                    if (stateJson == null) return;
                    int due = CountDue(stateJson);
                    if (due > 0) tray.ShowBalloonTip(5000, "拾光小册 · 复习提醒", "今天有 " + due + " 题到建议复习日，开复习流清一清。", ToolTipIcon.Info);
                }
                catch { }
            };
            t.Start();
        }
        static int CountDue(string stateJson)
        {
            int due = 0;
            string today = DateTime.Now.ToString("yyyy-MM-dd");
            int i = 0;
            while ((i = stateJson.IndexOf("\"nextDue\":", i, StringComparison.Ordinal)) >= 0)
            {
                int q1 = stateJson.IndexOf('"', i + 10);
                if (q1 < 0) break;
                int q2 = stateJson.IndexOf('"', q1 + 1);
                if (q2 < 0) break;
                string d = stateJson.Substring(q1 + 1, q2 - q1 - 1);
                if (d.Length == 10 && string.CompareOrdinal(d, today) <= 0) due++;
                i = q2;
            }
            return due;
        }

        /* ★ 全局崩溃兜底（2026-10-12 加）—— 这是"崩了不留痕"的根治。
           改之前：grep ThreadException|UnhandledException 零命中，Main() 外无 try。
           UI 线程上任何未捕获异常 ⇒ 进程直接闪退，**不弹窗、不写日志、不留 dump**，
           用户只看到"程序自己关掉了"，原因随之消失（复现不了也修不了）。
           现在三道兜底：
             ① UI 线程未捕获异常（ThreadException）—— 写完整日志 + 弹可读提示（含日志路径）+ 不吞掉后续
             ② 非 UI 线程/无法捕获的（AppDomain.UnhandledException）—— 写日志 + 记录是否终止
             ③ Main() 整体包 try —— 启动期异常（窗口构造失败等）也能留痕并提示
           提示里给"打开日志目录"的按钮：让用户能直接把原因交回来。 */
        /* ⚠ 安装时机（实测踩到，勿改）：SetUnhandledExceptionMode **必须在创建任何控件之前**调用，
           否则抛 InvalidOperationException："只要在线程上创建了任何控件，则线程异常模式将不能再有任何更改。"
           （2026-10-12 首次实机启动即命中，此前只在非实机路径上编译过。）
           所以拆成两半：Main() 里先设模式，再构造窗口，最后挂事件。 */
        static void SetExceptionMode()
        {
            try { Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException); }
            catch (Exception ex) { try { HostBridge.Log("[崩溃兜底] SetUnhandledExceptionMode 失败（模式沿用默认）：" + ex.Message); } catch { } }
        }

        static void InstallCrashHandlers(ShellForm form)
        {
            // 模式已在 Main() 里设好（见 SetExceptionMode 的注释）；这里只挂事件
            Application.ThreadException += (s, e) =>
            {
                try
                {
                    HostBridge.Log("=== 未捕获异常（UI 线程）===\r\n" + e.Exception);
                }
                catch { }
                try
                {
                    MessageBox.Show(form,
                        "拾光小册遇到一个问题，已记下详细信息：\r\n\r\n" +
                        (e.Exception != null ? e.Exception.Message : "(无消息)") +
                        "\r\n\r\n点击「是」打开日志目录，把它连同现象告诉我。\r\n数据不会因此损坏（写入走原子写 + 写前备份）。",
                        "拾光小册", MessageBoxButtons.YesNo, MessageBoxIcon.Error);
                    string logDir = HostBridge.UserDataDir;
                    try { if (form != null && form.IsHandleCreated) LocalLinks.Reveal(logDir); } catch { }
                }
                catch { }
            };
            AppDomain.CurrentDomain.UnhandledException += (s, e) =>
            {
                try
                {
                    var ex = e.ExceptionObject as Exception;
                    HostBridge.Log("=== 未捕获异常（AppDomain，IsTerminating=" + e.IsTerminating + "）===\r\n" + (ex != null ? ex.ToString() : e.ExceptionObject));
                }
                catch { }
            };
        }

        [STAThread]
        static void Main()
        {
            try
            {
                bool createdNew;
                using (var mutex = new System.Threading.Mutex(true, "CTBShellV2_SingleInstance", out createdNew))
                using (var wake = new System.Threading.EventWaitHandle(false, System.Threading.EventResetMode.AutoReset, "CTBShellV2_Wake"))
                {
                    if (!createdNew) { wake.Set(); return; }
                    ShellForm form = null;
                    System.Threading.ThreadPool.RegisterWaitForSingleObject(wake,
                        (s, t) => { try { if (form != null && form.IsHandleCreated) form.BeginInvoke((Action)(() => form.RestoreFromTray())); } catch { } },
                        null, -1, false);
                    Application.EnableVisualStyles();
                    Application.SetCompatibleTextRenderingDefault(false);
                    try
                    {
                        SetExceptionMode();       // 必须在 new ShellForm() 之前（会创建控件）
                        form = new ShellForm();
                    }
                    catch (Exception ex)   // 窗口构造期失败（缺 WebView2 运行时等）：留痕 + 说清怎么办
                    {
                        HostBridge.Log("=== 启动失败（窗口构造）===\r\n" + ex);
                        MessageBox.Show(
                            "拾光小册启动失败：\r\n\r\n" + ex.Message +
                            "\r\n\r\n日志：\r\n" + Path.Combine(HostBridge.UserDataDir, "shell.log") +
                            "\r\n\r\n若提示缺少 WebView2 运行时，请先安装微软官方 Evergreen Runtime 后重试。",
                            "拾光小册", MessageBoxButtons.OK, MessageBoxIcon.Error);
                        return;
                    }
                    InstallCrashHandlers(form);
                    Application.Run(form);
                }
            }
            catch (Exception ex)
            {
                try { HostBridge.Log("=== Main 致命异常 ===\r\n" + ex); } catch { }
                try
                {
                    MessageBox.Show("拾光小册遇到严重问题：\r\n\r\n" + ex.Message +
                        "\r\n\r\n详细信息已写入 _桌面v2/shell-v2.log",
                        "拾光小册", MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
                catch { }
            }
        }
    }

    // ============================================================================
    // ★ 2026-10-30（审计 S03）：**导航白名单 + 消息桥来源校验的唯一实现**
    //
    // 为什么要单列一个类：这两条判据（一处管"页面能导航到哪"，一处管"谁的话才算数"）
    // 必须永不变形地一致 —— 各写一份，迟早一个放行一个拒绝。判据共用 IsAppOrigin。
    //
    // 允许的两个来源（其它一律拒，且**默认拒绝**）：
    //   ① 本应用入口页：file: URI，且规范化后的本地路径 == 入口 index.html 的本地路径；
    //   ② 本机服务端同源：scheme 必须是 http（不是 https）、userinfo 必须为空、
    //      host ∈ {127.0.0.1, localhost}、port == 端口真源（读不到 ⇒ http 一侧整体关闭）。
    //
    // 为什么必须是 **Uri 严格解析**而不是字符串前缀（改前的写法）：
    //   `http://127.0.0.1:7187@attacker.example/` —— 真正的 host 是 attacker.example，
    //   但字符串以 `http://127.0.0.1:7187` 开头 ⇒ 裸 StartsWith 判据会**放行**（审计实测）；
    //   `http://127.0.0.1:71870/` 一类"端口数字开头"的主机名同理。
    //   Uri 解析后：Scheme=Host=Port 各是各的字段，userinfo 单列可查 ⇒ 这几种伪装的结构差异没法藏。
    //
    // 为什么入口页不能用"整串 URI 相等"：页面 `history.replaceState(null,'','#bank')` 之后
    //   e.Source 会变成 `file:///D:/…/index.html#bank`（实测），整串比会判"来源不受信任" ⇒
    //   改一次 hash 全站瘫痪。所以入口比较走 Uri.LocalPath（天然丢掉 query/fragment）。
    // ============================================================================
    public static class NavGuard
    {
        /* 解析 + scheme 白名单。file: / http: 之外一律拒（含 about:/data:/blob:/javascript:/ms-* 等）。 */
        public static bool TryParse(string raw, out Uri u, out string why)
        {
            u = null; why = null;
            if (string.IsNullOrEmpty(raw)) { why = "来源为空"; return false; }
            Uri parsed;
            if (!Uri.TryCreate(raw, UriKind.Absolute, out parsed) || parsed == null)
            { why = "不是合法的绝对 URI：" + Trim(raw); return false; }
            if (parsed.Scheme != Uri.UriSchemeFile && parsed.Scheme != Uri.UriSchemeHttp)
            { why = "scheme 不在白名单（只允许 file/http）：" + parsed.Scheme; return false; }
            if (parsed.Scheme == Uri.UriSchemeHttp && !string.IsNullOrEmpty(parsed.UserInfo))
            { why = "URI 含 userinfo（`用户@主机` 是伪装端口的常见手法）：" + Trim(parsed.UserInfo); return false; }
            u = parsed;
            return true;
        }

        /* 入口页的规范化本地路径（比较基准；导航白名单与来源校验共用）。 */
        public static string EntryPath(string homePath)
        {
            if (string.IsNullOrEmpty(homePath)) return null;
            try { return Path.GetFullPath(homePath).TrimEnd('\\', '/'); }
            catch { return homePath.TrimEnd('\\', '/'); }
        }

        public static bool IsEntryFile(Uri u, string homePath)
        {
            if (u == null || u.Scheme != Uri.UriSchemeFile) return false;
            if (!string.IsNullOrEmpty(u.Host)) return false;   // file://host/share 形态（UNC）不认
            string p = LocalPathOf(u);
            if (string.IsNullOrEmpty(p)) return false;
            string full, entry = EntryPath(homePath);
            if (entry == null) return false;
            try { full = Path.GetFullPath(p); } catch { return false; }
            return string.Equals(full.TrimEnd('\\', '/'), entry, StringComparison.OrdinalIgnoreCase);
        }

        /* file: URI 的本地路径。**不能直接用 u.LocalPath**：.NET 对 file 方案会把 `?query` 留在
           LocalPath 里（实测 `file:///C:/x/index.html?x=1#y` → LocalPath=`C:\x\index.html?x=1`，
           片段反而被丢掉）。Windows 文件名不可能含 `?`，所以按首个 `?`/`#` 截断是安全的 ——
           否则页面一旦带查询串（host.js 支持 `?ctbPort=`），入口页就会被判成"来源不受信任"。 */
        public static string LocalPathOf(Uri u)
        {
            if (u == null) return null;
            string p;
            try { p = u.LocalPath; } catch { return null; }
            if (string.IsNullOrEmpty(p)) return null;
            int cut = p.IndexOf('?');
            if (cut < 0) cut = p.IndexOf('#');
            if (cut >= 0) p = p.Substring(0, cut);
            return p;
        }

        public static bool IsSrvOrigin(Uri u, string srvPort)
        {
            if (u == null || u.Scheme != Uri.UriSchemeHttp) return false;
            if (!string.IsNullOrEmpty(u.UserInfo)) return false;
            if (!string.Equals(u.Host, "127.0.0.1", StringComparison.OrdinalIgnoreCase)
                && !string.Equals(u.Host, "localhost", StringComparison.OrdinalIgnoreCase)) return false;
            int want;
            if (string.IsNullOrEmpty(srvPort) || !int.TryParse(srvPort, out want) || want <= 0) return false;
            return u.Port == want;
        }

        /* 两个入口共同的判据：是本应用入口页，或本机服务端同源。 */
        static bool IsAppOrigin(Uri u, string homePath, string srvPort, out string why)
        {
            if (u.Scheme == Uri.UriSchemeFile)
            {
                if (IsEntryFile(u, homePath)) { why = null; return true; }
                why = "file: 只允许本应用入口页（" + (EntryPath(homePath) ?? "(入口未知)") + "），实际 " + u.LocalPath;
                return false;
            }
            if (IsSrvOrigin(u, srvPort)) { why = null; return true; }
            why = string.IsNullOrEmpty(srvPort)
                ? "本机服务端端口真源不可读 ⇒ http 来源一律拒（实际 " + u.Host + ":" + u.Port + "）"
                : "不是本机服务端同源（要求 host 为 127.0.0.1/localhost 且端口 " + srvPort + "，实际 " + u.Host + ":" + u.Port + "）";
            return false;
        }

        /// <summary>导航白名单：允许否。仅这两类放行，其余 Cancel。</summary>
        public static bool IsAllowedNavigation(string raw, string homePath, string srvPort, out string why)
        {
            why = null;
            Uri u;
            if (!TryParse(raw, out u, out why)) return false;
            return IsAppOrigin(u, homePath, srvPort, out why);
        }

        /// <summary>消息桥来源校验：e.Source 必须是这两类之一。</summary>
        public static bool IsTrustedSource(string raw, string homePath, string srvPort, out string why)
        {
            why = null;
            Uri u;
            if (!TryParse(raw, out u, out why)) return false;
            return IsAppOrigin(u, homePath, srvPort, out why);
        }

        /* ══════════════════════════════════════════════════════════════════════
           ★ 2026-11-02（审计 A1 桌面侧 → R5）：**资源请求白名单**（唯一实现）
           为什么要它：NavigationStarting 只守**顶级导航**。文档一旦进了 WebView2（页面自身、
           库内题干 html、md 渲染出的阅读器页面），它里面的 `<img src=http://…>`、
           `<link rel=stylesheet>`、`<script src=…>`、fetch/XHR 全是**子资源请求** ——
           导航白名单一个都看不见 ⇒ 库内容可以把"谁在用、什么时候在用"打到外部服务器
           （离线工具的出网口被数据打开）。这条判据把所有子资源请求也过一遍。
           放行面只有这几类（其余一律 403 + 日志）：
             ① `file:` —— **程序目录内**（界面自身的 index.html / js / css / 图标；入口页也在这里，
                所以下面不再单列"入口页"）或**库目录内**（题目照片、原卷图、题干 html 这些资产
                都在库里，不放行就是整站白屏）。包含性复用本文件唯一的实现 `HostBridge.IsUnderDir`
                （与 `TryResolveInsideRoot` 第 ① 步同一份，不在两处各写一遍前缀比较）。
             ② `http://127.0.0.1:<srvPort>` / `http://localhost:<srvPort>` —— 本机服务端同源
                （复用 `IsSrvOrigin`：host 白名单 + userinfo 必须为空 + 端口必须等于真源）。
             ③ `data:` —— 库内确有 data: URI（真库实测 1 处：`国庆假期作业1\第4题-错题卡.html`）。
             ④ `blob:` —— 唯一用例是 `pending.js` 的"导出办结包"（`URL.createObjectURL` + `a.download`）。
                blob 由页面自己在**进程内**造出来，不带来源、也到不了网络；拦它只会把导出弄坏。
             ⑤ `about:blank` —— 空 iframe / 内联空文档。
             ⑥ `devtools:` —— 开发者工具前端（本机专用 scheme，**没有任何出网能力**）。
                不放行的话 F12 打开 DevTools 时它自己的资源请求会被当"外部请求"拦掉，
                表现成"F12 打不开 / 空白面板"—— 纯 UX 回归、零安全收益。2026-11-02 Lead 裁决放行。
           明确拒：一切外部 http(s)、https（离线工具没有"远程来源"这一说）、ws/wss、ftp:、
           `javascript:`、`ms-appx:`、`chrome-extension:`、`file://host/…`（UNC/共享形态）等。
           ⚠ 这一层**不是**重解析点（junction）判据：库内一条指向库外的 junction 仍可能作为
             子资源被读进来。但出网的通道（导航 / 子资源 / fetch-XHR / WebSocket）现在全被堵，
             读到的东西出不去；重解析点的硬化仍在 `TryResolveInsideRoot` 那一层（导航与 openFile 走它，
             本条判据的上游也只放行到"库内路径"）。这是**已知残余风险**，写在这里而不是装作没有。
           ⚠ 挂载位置必须是 CoreWebView2 ready 之后、`Navigate(home)` 之前（见 InitWeb 里的说明）。
           ══════════════════════════════════════════════════════════════════════ */
        public static bool IsAllowedResource(string uri, string srvPort, out string why)
        {
            why = null;
            if (string.IsNullOrEmpty(uri)) { why = "资源 URI 为空"; return false; }
            Uri u;
            if (!Uri.TryCreate(uri, UriKind.Absolute, out u) || u == null)
            { why = "不是合法的绝对 URI：" + Trim(uri); return false; }
            string scheme = (u.Scheme ?? "").ToLowerInvariant();
            if (scheme == Uri.UriSchemeFile) return IsAllowedFileResource(u, out why);
            if (scheme == Uri.UriSchemeHttp)
            {
                if (IsSrvOrigin(u, srvPort)) return true;
                why = string.IsNullOrEmpty(srvPort)
                    ? "本机服务端端口真源不可读 ⇒ 一切 http 资源拒（实际 " + u.Host + ":" + u.Port + "）"
                    : "不是本机服务端同源（要求 host 为 127.0.0.1/localhost 且端口 " + srvPort + "，实际 " + u.Host + ":" + u.Port + "）";
                return false;
            }
            if (scheme == "data") return true;
            if (scheme == "blob") return true;                       // 见类注释 ④
            if (scheme == "devtools") return true;                   // 见类注释 ⑥（F12 的 UX，无出网能力）
            if (scheme == "about")
            {
                if (string.Equals(u.AbsolutePath, "blank", StringComparison.OrdinalIgnoreCase)) return true;
                why = "about: 只放行 about:blank，实际 " + Trim(u.AbsoluteUri);
                return false;
            }
            if (scheme == Uri.UriSchemeHttps)
            { why = "https 一律不放行（离线工具没有任何远程来源）：" + Trim(u.Host); return false; }
            why = "scheme 不在资源白名单（只放行 file:（程序目录/库目录内）、本机 http、data:、blob:、devtools:、about:blank）：" + scheme;
            return false;
        }

        /* file: 资源：必须在**程序目录**（界面自身）或**库目录**（题库资产）之内。
           `file://host/share` 指的是一台远端主机上的共享，不是本机目录 ⇒ 不认。
           目标**不存在**也照判（前缀判据只看路径，与文件在不在无关）。 */
        static bool IsAllowedFileResource(Uri u, out string why)
        {
            why = null;
            if (!string.IsNullOrEmpty(u.Host))
            { why = "file://host/…（UNC/共享）形态不放行：" + Trim(u.AbsoluteUri); return false; }
            string p = LocalPathOf(u);
            if (string.IsNullOrEmpty(p)) { why = "file: 资源路径无法解析：" + Trim(u.AbsoluteUri); return false; }
            string full;
            try { full = Path.GetFullPath(p); } catch (Exception ex) { why = "file: 资源路径非法：" + ex.Message; return false; }
            if (HostBridge.IsUnderDir(full, HostBridge.AppRoot)) return true;
            if (HostBridge.IsUnderDir(full, HostBridge.DataRoot)) return true;
            why = "file: 只允许程序目录或库目录内的资源（程序 " + HostBridge.AppRoot
                + " ／ 库 " + HostBridge.DataRoot + "），实际 " + full;
            return false;
        }

        static string Trim(string s)
        {
            if (s == null) return "";
            return s.Length > 120 ? s.Substring(0, 120) + "…" : s;
        }
    }

    // 本地文件分发 + 内置 md 阅读器（与 v1 同实现；v2 独立一份，互不影响）
    // ============================================================================
    public static class LocalLinks
    {
        static void Log(string s) { HostBridge.Log(s); }
        public static string NormalizePath(string p)
        {
            try { return Path.GetFullPath(p).TrimEnd('\\', '/'); } catch { return p ?? ""; }
        }
        public static string FileUriToPath(string uri)
        {
            if (string.IsNullOrEmpty(uri)) return null;
            try { var u = new Uri(uri); if (u.IsFile && u.LocalPath.Length > 0) return u.LocalPath; } catch { }
            try
            {
                string s = uri;
                int colon = s.IndexOf(':');
                if (colon >= 0) s = s.Substring(colon + 1);
                if (s.StartsWith("///")) s = s.Substring(2);
                else if (s.StartsWith("//")) { int k = s.IndexOf('/', 2); s = (k < 0) ? "" : s.Substring(k); }
                s = Uri.UnescapeDataString(s);
                if (s.StartsWith("/") && s.Length > 2 && s[2] == ':') s = s.Substring(1);
                return s.Replace('/', '\\');
            }
            catch { return null; }
        }
        /* 在资源管理器里选中该文件（灯箱 📁 位置 按钮）。
           失败**不弹模态框**：返回 false 让页面自己 toast——测试门禁也要调这条，弹窗会把自动化卡死。 */
        public static bool Reveal(string relOrAbs)
        {
            string full = relOrAbs ?? "";
            try
            {
                if (string.IsNullOrEmpty(full)) throw new FileNotFoundException("空路径");
                if (!Path.IsPathRooted(full)) full = Path.Combine(HostBridge.DataRoot, full.Replace('/', Path.DirectorySeparatorChar));
                full = Path.GetFullPath(full);
                ProcessStartInfo psi;
                if (File.Exists(full)) psi = new ProcessStartInfo { FileName = "explorer.exe", Arguments = "/select,\"" + full + "\"", UseShellExecute = true };
                else if (Directory.Exists(full)) psi = new ProcessStartInfo { FileName = full, UseShellExecute = true };
                else throw new FileNotFoundException("找不到：" + full);
                Process.Start(psi);
                Log("reveal OK: " + full);
                return true;
            }
            catch (Exception ex) { Log("reveal FAILED [" + full + "]: " + ex.Message); return false; }
        }
        /* ══════════════════════════════════════════════════════════════════════
           ★ 2026-11-02（审计 A2 → R3）：**类型准入**（唯一实现，三条链路共用）
           三条能把"库内文件"交出去的通路，判据只此一份，不许各写一遍：
             ① openFile op（消息桥分派里那一段）
             ② NavigationStarting 里库内 file: 链接的转交
             ③ NewWindowRequested 里库内 file: 链接的转交
           规则（看扩展名，不看内容 —— 内容是攻击者可控的，扩展名是文件系统给的）：
             · .md                      → 内置 ViewerForm（现状不变）
             · 表里那 9 个图片/PDF 扩展名 → 交系统关联程序
             · **其余一律不交系统程序**，只在资源管理器里定位（Reveal）
           为什么连 .html/.htm/.xhtml/.svg 都不放行：它们由系统**浏览器**以 file:// 打开，
           而系统浏览器里没有本仓服务端那套 `sandbox; default-src 'none'` 的 CSP（R1）——
           页面里的 <script> 会真的执行，file:// 文档还能读到库内其它文件的路径信息。
           "库内 html 归浏览器打开"这条历史行为正是把库内容送进一个无 CSP 环境。
           审计实测（A2）：改前库内 `E5_证明可被启动.bat` 被 ShellExecute 真的执行了（marker 文件为证）。
           ══════════════════════════════════════════════════════════════════════ */

        /// <summary>唯一一份「哪些扩展名可以交系统关联程序」的表（其余一律不交）。</summary>
        public static readonly HashSet<string> SystemOpenExt = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            ".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".tif", ".tiff", ".pdf",
        };

        /// <summary>打开方式：Viewer=内置 md 阅读器；System=系统关联程序；Reveal=只在资源管理器里定位。</summary>
        public enum OpenRoute { Viewer, System, Reveal }

        /// <summary>路径 → 打开方式（唯一实现：openFile / 导航 file: / 新窗口 file: 都走它）。</summary>
        public static OpenRoute RouteFor(string path, out string ext)
        {
            ext = "";
            if (string.IsNullOrEmpty(path)) return OpenRoute.Reveal;
            try { ext = Path.GetExtension(path); } catch { ext = ""; }
            if (ext == null) ext = "";
            if (ext.Equals(".md", StringComparison.OrdinalIgnoreCase)) return OpenRoute.Viewer;
            if (SystemOpenExt.Contains(ext)) return OpenRoute.System;
            return OpenRoute.Reveal;
        }

        /* ★ 2026-11-02（审计 A3 → R4）：打开结果。Ok=**真的打开了**；Err=失败原因（原样进回执）。
           改前 Dispatch/OpenWithSystem 都是 void 且各自 catch 掉异常 ⇒ openFile 只要过了路径门禁
           就回 {"ok":true}（前端 host.js 按 `data.ok === false` 判失败，于是"点了没反应"在页面上
           一律显示成成功）。 */
        public struct OpenResult
        {
            public bool Ok;
            public string Err;
            public static OpenResult Good() { OpenResult r; r.Ok = true; r.Err = null; return r; }
            public static OpenResult Fail(string err) { OpenResult r; r.Ok = false; r.Err = err; return r; }
        }

        /// <summary>按 URI 打开库内文件。返回值必须被调用方用上（失败要如实回执）。</summary>
        public static OpenResult Dispatch(Form owner, CoreWebView2Environment env, string uri)
        {
            try
            {
                if (string.IsNullOrEmpty(uri)) { Log("dispatch: empty uri"); return OpenResult.Fail("空 URI"); }
                if (uri.StartsWith("http", StringComparison.OrdinalIgnoreCase)) return OpenWithSystem(owner, uri);
                if (!uri.StartsWith("file:", StringComparison.OrdinalIgnoreCase)) { Log("dispatch: 不支持的 URI " + uri); return OpenResult.Fail("不支持的 URI：" + uri); }
                string p = FileUriToPath(uri);
                if (string.IsNullOrEmpty(p)) { Log("dispatch: 解码失败 " + uri); Warn(owner, "打不开：无法解析路径\n" + uri); return OpenResult.Fail("无法解析路径：" + uri); }
                if (!File.Exists(p)) { Log("dispatch: 文件不存在 " + p); Warn(owner, "打不开：文件不存在\n" + p); return OpenResult.Fail("文件不存在：" + RelPath(p)); }
                string ext;
                OpenRoute route = RouteFor(p, out ext);
                if (route == OpenRoute.Viewer)
                {
                    /* .md 只走内置阅读器：**不再**在失败后掉进 OpenWithSystem（那是把 .md 又交回系统程序）。
                       打开成功才算 ok；失败也要 ok:false。 */
                    try
                    {
                        string md = File.ReadAllText(p, Encoding.UTF8);
                        string name = Path.GetFileName(Path.GetDirectoryName(p));
                        new ViewerForm(env, Md.ToHtml(md, name, RelPath(p))).Show();
                        Log("md viewer opened: " + p);
                        return OpenResult.Good();
                    }
                    catch (Exception ex)
                    {
                        Log("md viewer FAILED: " + ex.Message);
                        Warn(owner, "内置阅读器打不开：\n" + p + "\n\n" + ex.Message);
                        return OpenResult.Fail("内置阅读器打不开：" + ex.Message);
                    }
                }
                if (route == OpenRoute.System) return OpenWithSystem(owner, p);
                /* 类型被拒：**不交系统程序**，只在资源管理器里定位（用户仍能自己决定怎么处理）。
                   回执必须是 ok:false —— 这不是"打开成功"，页面前端靠回执判失败并提示（不再静默）。
                   这一路**不弹模态框**：定位本身是成功动作，页面的 toast 就是用户可见反馈。 */
                string rel = RelPath(p);
                if (Reveal(p)) { Log("dispatch: 类型不直接打开（" + ext + "），已定位 " + p); return OpenResult.Fail("该类型不直接打开，已在文件夹中定位：" + rel); }
                Log("dispatch: 类型不直接打开（" + ext + "），且定位失败 " + p);
                return OpenResult.Fail("该类型不直接打开，且在文件夹中定位失败：" + rel);
            }
            catch (Exception ex) { Log("dispatch FAILED [" + uri + "]: " + ex); Warn(owner, ex.Message); return OpenResult.Fail(ex.Message); }
        }
        public static string RelPath(string path)
        {
            try
            {
                string baseDir = NormalizePath(HostBridge.DataRoot);
                string full = NormalizePath(path);
                if (full.Length > baseDir.Length && full.StartsWith(baseDir, StringComparison.OrdinalIgnoreCase))
                    return full.Substring(baseDir.Length).TrimStart('\\', '/');
                return full;
            }
            catch { return path; }
        }
        /// <summary>交系统关联程序打开。**唯一**一处「把文件交给 ShellExecute 打开」；返回值即真实成败。
        /// （`Reveal` 也用了 `UseShellExecute`，但它跑的是 `explorer.exe /select` —— 只定位，不打开文件。）</summary>
        public static OpenResult OpenWithSystem(Form owner, string target)
        {
            /* 纵深防御：调用方（Dispatch）已经判过一次类型，这里再判一次 —— 将来谁新增一条调用链
               而忘了走 Dispatch，也不至于把 .bat/.exe/.lnk 直接交给 ShellExecute。
               只对**本机已存在的文件路径**判（http 链接形态没有扩展名语义，不在这里管）。 */
            string ext = "";
            if (!string.IsNullOrEmpty(target) && File.Exists(target) && RouteFor(target, out ext) != OpenRoute.System)
            {
                Log("openWithSystem REFUSED（类型不在放行表 " + ext + "）: " + target);
                return OpenResult.Fail("该类型不交系统程序：" + RelPath(target));
            }
            try { Process.Start(new ProcessStartInfo { FileName = target, UseShellExecute = true }); Log("openWithSystem OK: " + target); return OpenResult.Good(); }
            catch (Exception ex) { Log("openWithSystem FAILED [" + target + "]: " + ex.Message); Warn(owner, "系统程序打不开：\n" + target + "\n\n" + ex.Message); return OpenResult.Fail("系统程序打不开：" + ex.Message); }
        }
        static void Warn(Form owner, string msg)
        {
            try
            {
                if (owner != null && owner.IsHandleCreated) owner.BeginInvoke((Action)(() => MessageBox.Show(owner, msg, "拾光小册 · 打开失败", MessageBoxButtons.OK, MessageBoxIcon.Warning)));
                else MessageBox.Show(msg, "拾光小册 · 打开失败", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
            catch { }
        }
    }

    // 极简 Markdown → HTML（与 v1 同语义：只有「| 开头 + 次行分隔行」才算表，其余绝不丢行）
    public static class Md
    {
        static string Esc(string s) { return (s ?? "").Replace("&", "&amp;").Replace("<", "&lt;").Replace(">", "&gt;"); }
        static string Inline(string s)
        {
            s = Esc(s);
            s = Regex.Replace(s, @"\*\*([^*]+)\*\*", "<strong>$1</strong>");
            s = Regex.Replace(s, @"`([^`]+)`", "<code>$1</code>");
            return s;
        }
        static List<string> Cells(string line)
        {
            string t = line.Trim().Trim('|');
            var cells = new List<string>();
            foreach (string c in t.Split('|')) cells.Add(c.Trim());
            return cells;
        }
        static bool IsTableSep(string line)
        {
            string t = line.Trim();
            if (!t.StartsWith("|")) return false;
            return Regex.IsMatch(t, @"^\|[\s:\-|]+\|$");
        }
        const string CSS =
            "<style>:root{color-scheme:light dark}*{box-sizing:border-box}"
          + "body{margin:0;padding:26px 30px;background:#f5f7fc;color:#1b2233;font:15px/1.85 'Microsoft YaHei UI',system-ui,sans-serif}"
          + ".wrap{max-width:880px;margin:0 auto;background:#fff;border:1px solid #e4e9f2;border-radius:14px;padding:26px 30px}"
          + "h1{font-size:22px;border-bottom:2px solid #eaf0ff;padding-bottom:8px}h2{font-size:16.5px;border-left:4px solid #5f7cf9;padding-left:9px}"
          + "blockquote{background:#f0f4ff;border-left:4px solid #7d97ff;padding:8px 14px;border-radius:0 8px 8px 0}"
          + "table{border-collapse:collapse}th,td{border:1px solid #dfe5f0;padding:6px 11px}th{background:#eef2f9}"
          + "@media (prefers-color-scheme:dark){body{background:#0a0f1e;color:#dfe5f2}.wrap{background:#141b2e;border-color:#243053}th{background:#1c2543}}</style>";
        public static string ToHtml(string md, string name, string relPath)
        {
            return "<!doctype html><html lang='zh-CN'><head><meta charset='utf-8'><title>" + Esc(name) + " · 错题记录</title>" + CSS
              + "</head><body><div class='wrap'>" + Body(md) + "</div></body></html>";
        }
        public static string Body(string md)
        {
            string[] lines = (md ?? "").Replace("\r\n", "\n").Replace('\r', '\n').Split('\n');
            var sb = new StringBuilder();
            int i = 0;
            while (i < lines.Length)
            {
                string L = lines[i];
                if (L.Trim().Length == 0) { i++; continue; }
                if (Regex.IsMatch(L, @"^-{3,}\s*$")) { sb.Append("<hr>"); i++; continue; }
                if (L.TrimStart().StartsWith("|") && i + 1 < lines.Length && IsTableSep(lines[i + 1]))
                {
                    sb.Append("<table><thead><tr>");
                    foreach (string c in Cells(L)) sb.Append("<th>").Append(Inline(c)).Append("</th>");
                    sb.Append("</tr></thead><tbody>");
                    i += 2;
                    while (i < lines.Length && lines[i].TrimStart().StartsWith("|"))
                    {
                        var cs = Cells(lines[i]);
                        if (cs.Count == 1 && cs[0].Length == 0) { i++; continue; }
                        sb.Append("<tr>");
                        foreach (string c in cs) sb.Append("<td>").Append(Inline(c)).Append("</td>");
                        sb.Append("</tr>");
                        i++;
                    }
                    sb.Append("</tbody></table>");
                    continue;
                }
                Match hm = Regex.Match(L, @"^\s*(#{1,6})\s+(.*)$");
                if (hm.Success) { int lv = hm.Groups[1].Value.Length; sb.Append("<h").Append(lv).Append('>').Append(Inline(hm.Groups[2].Value)).Append("</h").Append(lv).Append('>'); i++; continue; }
                if (L.TrimStart().StartsWith(">"))
                {
                    var q = new List<string>();
                    while (i < lines.Length && lines[i].TrimStart().StartsWith(">"))
                    {
                        string t = lines[i].TrimStart().Substring(1);
                        if (t.StartsWith(" ")) t = t.Substring(1);
                        q.Add(Inline(t)); i++;
                    }
                    sb.Append("<blockquote>").Append(string.Join("<br>", q.ToArray())).Append("</blockquote>");
                    continue;
                }
                if (Regex.IsMatch(L, @"^\s*\d+\.\s"))
                {
                    sb.Append("<ol>");
                    while (i < lines.Length && Regex.IsMatch(lines[i], @"^\s*\d+\.\s")) { sb.Append("<li>").Append(Inline(Regex.Replace(lines[i], @"^\s*\d+\.\s", ""))).Append("</li>"); i++; }
                    sb.Append("</ol>");
                    continue;
                }
                if (Regex.IsMatch(L, @"^\s*[-*+]\s"))
                {
                    sb.Append("<ul>");
                    while (i < lines.Length && Regex.IsMatch(lines[i], @"^\s*[-*+]\s")) { sb.Append("<li>").Append(Inline(Regex.Replace(lines[i], @"^\s*[-*+]\s", ""))).Append("</li>"); i++; }
                    sb.Append("</ul>");
                    continue;
                }
                var para = new List<string>();
                while (i < lines.Length)
                {
                    string t = lines[i];
                    if (t.Trim().Length == 0) break;
                    if (Regex.IsMatch(t, @"^-{3,}\s*$")) break;
                    if (t.TrimStart().StartsWith(">")) break;
                    if (t.TrimStart().StartsWith("|") && i + 1 < lines.Length && IsTableSep(lines[i + 1])) break;
                    if (Regex.IsMatch(t, @"^\s*#{1,6}\s")) break;
                    if (Regex.IsMatch(t, @"^\s*\d+\.\s") || Regex.IsMatch(t, @"^\s*[-*+]\s")) break;
                    para.Add(Inline(t)); i++;
                }
                if (para.Count == 0) { para.Add(Inline(lines[i])); i++; }
                sb.Append("<p>").Append(string.Join("<br>", para.ToArray())).Append("</p>");
            }
            return sb.ToString();
        }
    }

    public class ViewerForm : Form
    {
        WebView2 wv;
        readonly CoreWebView2Environment env;
        readonly string html;
        public ViewerForm(CoreWebView2Environment environment, string pageHtml)
        {
            env = environment; html = pageHtml;
            Text = "错题记录 · 拾光小册";
            Width = 1020; Height = 880;
            StartPosition = FormStartPosition.CenterScreen;
            wv = new WebView2 { Dock = DockStyle.Fill };
            Controls.Add(wv);
            try
            {
                string icoPath = Path.Combine(HostBridge.AppRoot, "ctb.ico");
            if (!File.Exists(icoPath)) icoPath = Path.Combine(HostBridge.AppRoot, "_桌面v2", "ctb.ico");
                if (File.Exists(icoPath)) Icon = new System.Drawing.Icon(icoPath, 32, 32);
            }
            catch { }
            Shown += async (s, e) =>
            {
                try
                {
                    await wv.EnsureCoreWebView2Async(env);
                    wv.CoreWebView2.Settings.AreDevToolsEnabled = false;
                    wv.CoreWebView2.Settings.AreDefaultContextMenusEnabled = false;
                    await wv.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(
                        "window.addEventListener('keydown',function(e){if(e.key==='Escape'){try{window.chrome.webview.postMessage('close');}catch(_){}}});");
                    wv.CoreWebView2.WebMessageReceived += (a, b) => { try { if (b.TryGetWebMessageAsString() == "close") Close(); } catch { } };
                    wv.CoreWebView2.NavigateToString(html);
                }
                catch (Exception ex)
                {
                    HostBridge.Log("viewer FAILED: " + ex);
                    MessageBox.Show(ex.Message, "错题记录窗口打开失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    Close();
                }
            };
        }
    }
}
