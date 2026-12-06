# AGENTS.md — 给 AI 协作方的最小作业面

> 本文件只写**不可从代码推断**的东西：红线、必须跑的检查、文档该往哪写。
> 其余细节一律给指针，不在此重述——重述就会漂移。用户文档见 `README.md`，开发者细节见 `CONTRIBUTING.md`。

## 身份

拾光小册：完全离线的本地错题本工具。**运行区是产物，不是源头**；真源永远是 `数据\`（用户库）与本仓库 `src\`。

## 设计红线（违反即返工，不接受"下次注意"）

1. **不在运行区 `GlimmerNote\app\` 里改任何文件**。改 `src\`，走 `scripts\build-release.ps1` → `deploy.ps1` → `verify-deploy.mjs`。
   运行区**不一定与仓库同级**：四个发布脚本按 `-ProdRoot`/`--prod` → 用户级环境变量 `GLIMMERNOTE_PROD` → 兜底 `<仓库上一级>\GlimmerNote` 解析（唯一实现 `scripts\_运行区.ps1`；表见 `docs\发布链路.md`）。**"运行区在哪"只能放环境变量**，不许写进任何 tracked 文件。
2. **部署只动 `app\`**。`数据\` 是用户的，任何脚本都不得写它（导入/补录类工具除外，且必须走 `_安全写.mjs`）。
3. **`answerSlots` 与 `answerMode` 只能由 `src\tools\_作答门禁.mjs` 写入**。手工改索引不算数，门禁会重新数空位对账并报红。
4. **不写死本机路径**（`D:\…`、`C:\Users\…`）。前端由 `src\app\js\host.js` 自推导，脚本用 `$PSScriptRoot`；`tests\portability.cjs` 会拦。
5. **测试不依赖真实用户数据**，一律走 `fixtures\`。
6. **不改写历史**：禁 `git reset --hard`、禁 `push --force` 到 `main`、禁 amend 已打 tag 的提交，回退只 `git revert`。
7. **文件编码与换行按类型分**（判据见 `CONTRIBUTING.md §五`）：
   `*.ps1`/`*.psm1` = **UTF-8 带 BOM + CRLF**（PS 5.1 读无 BOM 的 UTF-8 会按 GBK 解码 ⇒ 中文乱码 + 假语法错）；
   其余文本（`.js/.mjs/.cjs/.json/.md/.html/.css/.yml`）= **UTF-8 无 BOM + LF**。
   **禁止 UTF-16**——它会被 git 当二进制，而 `.gitattributes` 的 `text eol=crlf` 会往 UTF-16 码流里插游离 `0D`，
   导致**新克隆拿到的脚本语法错、而你本机永远看不见**（本轮真实事故，21+10 个解析错）。
   `node tools\lint.mjs` 已有编码/行尾断言，违反会红在提交前。
8. **一份事实只住一个家**：用户用法 → `README.md`；开发者流程 → `CONTRIBUTING.md`；契约规则 → `docs\作答契约.md`；历史 → `CHANGELOG.md`。同一句规则不在两处各写一份。
9. **不写会过期的当前状态**（"目前支持 X 版本""已修复"）。这类内容进 `CHANGELOG.md`，不进正文——它是文档最容易被写坏的一类。

## 每次改完必须跑（少一条就不算完成）

```powershell
powershell -File scripts\install-hooks.ps1   # 只需一次：把钩子路径指向 .githooks（core.hooksPath）
node tools\lint.mjs                 # 语法/编码/行尾/硬编码路径/调试残留
node tests\run.mjs quick            # 门禁主体（约 3 分钟；发版前跑 full）
node tests\portability.cjs          # 有没有写死本机路径
git diff --check                    # 行尾空白/换行污染
```

改了 `CHANGELOG.md`：每个版本条目**必须**有 `**变更分类**：…` 与 `**升级影响**：…` 两行（`tools\lint.mjs` 逐版校验）。

改了作答契约相关（`_作答门禁.mjs` / `_空位.mjs` / `answerSlots` 消费方）**另加**：

```powershell
node tests\neg-answer-slot-contract.cjs   # 两份实现对拍 + 阴性自证（门禁必须真的会红）
```

## 文档

- `README.md` 给用户（三区模型 / 常用命令 / 铁律 / 目录说明），改功能必须同步。
- `CONTRIBUTING.md` 给开发者（分支 / 提交 / 回退 / 禁止事项 / 自检）。
- `CHANGELOG.md` 记历史：**每个用户可见改动加一条**，版本号真源是 `VERSION.json`（日期制 `YYYY.MM.DD.NN`）。
- 断言数量以 `tests\run.mjs` 输出的 `RESULT=… 断言=N` 为准，不许自己数。

## 与用户协作

- 用户说中文，回复用中文；代码、注释、提交信息可用中文但须与既有风格一致。
- **只在真正不可逆的地方问**（口径收窄，用户 2026-11-06 复核：原写法把"删远端分支"一律当不可逆，问得没意义）：
  - **发版一条链不问、直接做到底**（用户 2026-11-19 明示：「以后不许再问，直接打tag,push,release」）：
    `commit` → **打 tag** → **push 到 `main`** → **发 GitHub Release**（附 zip + `.sha256`）全部自动执行，
    **禁止停在"要发版吗？"这类问句上**。前提是本地链路已按规跑完并留证：`tools\lint.mjs` PASS、
    `tests\run.mjs quick` 全绿（发版前 full）、`portability` 全过、`build-release` → `deploy` → `verify-deploy`
    零漂移、实机启动确认版本号。任何一步没过 ⇒ 修到过，不是跳过。
  - 仍必须先问的只剩**真正不可重建**的两类：**删带独有提交的分支**、**任何改写历史的动作**。
  - **可以自删**：已并入 `main` 的临时分支 —— **前置条件是机械可验的**：先 `git log main..<branch>` 验**独有提交数 = 0**（squash 合并的分支用"分支 tip 树 == main 对应提交树"替代，见日志校验脚本注释），再把分支 sha 记进 `~/.dsh/logs/gn-deleted-branches.log` 留谱，然后删（远端 ref 用 `DELETE /repos/{owner}/{repo}/git/refs/heads/<branch>`）。分支内容全在 `main`、sha 已知 ⇒ 删了随时能重建，不是不可逆。
    **⚠ 2026-12-06 起本仓不建任何分支**（pre-push 钩子机械拒绝非 main 分支推送）；此条删除纪律仅用于清理历史遗留或误建的分支，不是建分支的许可。
    **日志格式只有一种**（`2026-11-17` 统一，此前手工写成了 4 种、含 7 位短 sha，没法对账）：
    ```
    <YYYY-MM-DD HH:mm:ss> | 删除远端分支 <branch> @ <sha40> | unique=0 | <备注>
    ```
    五段四分隔、40 位小写 sha、`unique` 必须是 0、备注非占位符。格式由
    `~/.dsh/logs/gn-deleted-branches.check.mjs` 机械校验（exit 0=合规）；改日志后跑一次它，别靠眼睛。
- 本地 `build-release.ps1` → `deploy.ps1` → `verify-deploy.mjs` 属**日常链路，默认跑到底、不要问**（用户 2026-11-02 明示："本地打包→部署肯定跑到底，不要再问了"）。
- 报错先给根因与证据（文件:行），再给修法；不要只描述现象。
- **发现自己判断错了要当场说明并纠正**，不要悄悄改口——本仓库的历史事故多数来自"静默降级"。
