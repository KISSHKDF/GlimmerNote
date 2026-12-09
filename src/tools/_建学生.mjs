#!/usr/bin/env node
/**
 * 拾光小册 · 新建学生
 *
 * ⚠ 2026-10-24 改版（用户指正）：
 *   上一版要求「姓名 + 年级 + 学科」。用户一句话点破：**要这个程序的人，肯定每个学科都要录入错题**。
 *   建学生时问"哪一科"是把顺序搞反了 —— 学科不是"人"的属性，是"题"的属性。
 *   一个孩子天然有 数学/语文/英语/物理/化学……，问学科等于逼用户为同一个孩子重复建好几次。
 *
 * 所以现在最少信息只有两项，且只有第一项必填：
 *   ① 姓名（必填）—— 用来区分孩子；只存在本机
 *   ② 年级（可留空）—— 只用于显示与统计分组；跨学年改它，不动任何卡
 *
 * 数据形态（学生级一份索引，学科**按需长出来**）：
 *   <库根>\<姓名>\_索引.json
 *     { student, grade, subjects: {}, note, updatedAt }
 *   之后录某门课的题时，`subjects[该学科] = { items: [ ... ] }` 自动出现；
 *   卡目录 = <库根>\<姓名>\<学科>\<卡目录>\。
 *   这与库里既有的多学科形态（如 九年级\_索引.json）完全一致，生成器直接认，不用改它。
 *
 * 用法：
 *   node _建学生.mjs --name 小明 --grade 七年级
 *   node _建学生.mjs --name 小明                  （年级留空）
 *   node _建学生.mjs --name 小明 --grade 七年级 --json
 *
 * 退出码：0=建好（或就是同一个孩子，幂等）；2=参数/冲突被拒；1=其它错误。
 */
import fs from 'fs';
import path from 'path';
import { libraryRoot } from './_库根.mjs';
import { writeJsonAtomic, acquireLibLock } from './_安全写.mjs';
/* ★ 2026-11-04（M1·实测）：参数解析改走**唯一实现** `_参数.mjs`。 */
import { parseArgs, COMMON_VALUE_FLAGS } from './_参数.mjs';
/* ★ 2026-12-01（T6 判据收敛）：题库发现的**唯一真源**（含「作业/假期」跳过 + 深度档位）。 */
import { indexFiles, MAX_DEPTH_2 } from './_题库发现.mjs';

const ROOT = libraryRoot();
/* ★ 2026-10-30（外部审计 D02）：跨进程写锁（壳 / HTTP 服务端 / 命令行三条通道共用同一把，见 _安全写.mjs）。
   本工具是「读出来 → 改内存 → 写回去」的模式：没有这把锁时，另一个通道可以在两者之间插进来，
   两边各写一份原子文件，**后完成的那个把前一个的修改整段丢掉**（审计复现的现场）。
   锁从进程启动持有到退出（工具都是短命进程，登记式持锁最省事也最少漏）。 */
const __releaseLibLock = acquireLibLock(ROOT, { label: '_建学生' });
process.on('exit', __releaseLibLock);
const argv = process.argv.slice(2);
/* ★ 2026-11-04（M1·实测）：参数解析改走**唯一实现** `_参数.mjs`。
   本工具**没有动作名**（argv[0] 永远是 flag），故 `start: 0`（不预留动作槽）。
   已知带值 flag **无条件消费下一个参数**（哪怕它长得像 flag）。 */
const { opt } = parseArgs(argv, {
  valueFlags: [
    ...COMMON_VALUE_FLAGS,
    // 本工具专属的带值 flag（**布尔开关不要列进来**：json 是开关）
  ],
  start: 0,
  /* ★ 2026-11-05（PR #13 复审 ①）：写盘工具一律严格模式 —— 拼错的开关（如 --dryy）当场报错，绝不静默丢弃后真写盘。
     清单 = 本文件用到的布尔开关（机扫 opt.x / val('x') 后人工核对），新增开关必须同步加进来，否则会被拒。 */
  boolFlags: ['json', 'help', 'h'],
});
/* 取值语义与改前 `valOf` 一致：给了 flag 但没给值 ⇒ 回落默认值（不是 `true`）。 */
const valOf = (k, d) => { const v = opt[k]; return (v === undefined || v === true) ? d : v; };
const JSON_OUT = !!opt.json;

const name = String(valOf('name', '') || '').trim();
const grade = String(valOf('grade', '') || '').trim();

function die(msg, code = 2) {
  if (JSON_OUT) process.stdout.write(JSON.stringify({ ok: false, error: msg }) + '\n');
  else console.error('✖ ' + msg);
  process.exit(code);
}

/* ---------- 参数校验（姓名会变成磁盘目录名，宁严不松）---------- */
if (!name) die('缺少 --name（孩子叫什么）');
const BAD = /[\\/:*?"<>|\r\n\t]/;
if (BAD.test(name)) die('姓名不能包含这些字符：\\ / : * ? " < > |');
if (name.length > 20) die('姓名太长（最多 20 字）');
if (name === '.' || name === '..') die('姓名不能是 . 或 ..');
if (/^[._]/.test(name)) die('姓名不能以 . 或 _ 开头（下划线开头是程序保留区，生成器会跳过）');
if (grade) {
  if (BAD.test(grade)) die('年级不能包含这些字符：\\ / : * ? " < > |');
  if (grade.length > 20) die('年级太长（最多 20 字）');
  if (/^[._]/.test(grade)) die('年级不能以 . 或 _ 开头');
}

/* ---------- 重名检查（与 生成状态.mjs 同口径：扫两层找 _索引.json 比 student 字段）----------
 * ★ 2026-12-01（T6 判据收敛）：原先这里是**另一份** `findIndexes(base, depth)` 实现，
 *   **没有跳过名单** ⇒ 会把「作业/假期」类目录也算进来（而其它工具都跳过）⇒ 分母不一致。
 *   现在统一 import `_题库发现.mjs` 的 `indexFiles`（唯一真源，含「作业/假期」跳过）。
 *   ⚠ 深度语义保持「最多 2 层」（旧 `findIndexes(ROOT, 2)` 的口径）——
 *     `_题库发现.mjs` 新增的 `maxDepth` 参数口径已用实测对拍校准。 */
const readJson = (p) => {
  let t = fs.readFileSync(p, 'utf8');
  if (t.charCodeAt(0) === 0xFEFF) t = t.slice(1);
  return JSON.parse(t);
};

const stuDir = path.join(ROOT, name);
const idxPath = path.join(stuDir, '_索引.json');

/* 已经就是这个孩子（同目录同名）→ 幂等；若这次带了年级而之前没填/不同，顺手补上 */
if (fs.existsSync(idxPath)) {
  let cur = null;
  try { cur = readJson(idxPath); } catch { }
  if (cur && String(cur.student || '').trim() === name) {
    let updated = false;
    if (grade && String(cur.grade || '') !== grade) {
      /* 只补/改年级，绝不动 subjects（那是人家的题库） */
      const prevGrade = String(cur.grade || '');
      cur.grade = grade;
      cur.updatedAt = new Date().toISOString();
      /* ★ 2026-10-29（R2 审计 D-05）：写盘失败**必须说失败**，不许吞。
         改前 catch 掉之后：① 人读文案说"无需重复创建"（读起来像本来就对）；
         ② JSON 回 ok:true 且 grade 是**内存里改过、磁盘上没有**的值 ⇒ 自动化据此认为年级已生效；
         ③ 退出码 0。三方一致地讲成功。写盘失败是真实可能的（Windows 上目标被占用正是
         writeJsonAtomic 设计 renameWithRetry 的原因），所以这里退化为"如实报错 + 回滚内存值"。 */
      try { writeJsonAtomic(idxPath, cur, { backup: false }); updated = true; }
      catch (e) {
        cur.grade = prevGrade;                    // 别把没落盘的值回显出去
        die('补年级失败：' + e.message + '（磁盘上的年级仍是「' + prevGrade + '」，未改动）', 1);
      }
    }
    if (JSON_OUT) {
      process.stdout.write(JSON.stringify({
        ok: true, existed: true, updated, student: name, grade: cur.grade || '',
        index: path.relative(ROOT, idxPath).split(path.sep).join('/'),
        subjects: Object.keys(cur.subjects || {}),
      }) + '\n');
    } else {
      console.log('ℹ 已经有「' + name + '」了' + (updated ? '（已把年级补成 ' + grade + '）' : '，无需重复创建') + '：' + idxPath);
    }
    process.exit(0);
  }
  die('目录「' + name + '」已存在，里面还有一份不认识的 _索引.json（student=' + (cur && cur.student) + '）。' +
    '请换个名字，或先手工核对那个目录。');
}

/* 别处已有同名学生（历史库目录名可能是 <年级>-<姓名>）→ 拒 */
for (const f of indexFiles(ROOT, [], MAX_DEPTH_2)) {
  let j = null;
  try { j = readJson(f); } catch { continue; }
  if (String(j.student || '').trim() === name) {
    die('库里已经有叫「' + name + '」的孩子了（' + (j.grade || '未设年级') + '，目录 ' +
      path.relative(ROOT, path.dirname(f)) + '）。同名会让界面把两个身份合成一个，' +
      '请换个小名区分（比如「' + name + '2」）。');
  }
}

/* ---------- 落盘 ---------- */
const now = new Date();
/* ★ 2026-12-09：本地日界（toISOString 是 UTC，UTC+8 凌晨会写成前一天）；updatedAt 仍是完整 UTC 时间戳。 */
const today = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' +
  String(now.getDate()).padStart(2, '0');
const doc = {
  student: name,
  grade: grade || '',
  subjects: {},
  note: '由「新建学生」创建（' + today + '）。学科不用现在定；录哪门课的题，那门课就自动出现在题库与统计里。',
  updatedAt: now.toISOString(),
};

try {
  fs.mkdirSync(stuDir, { recursive: true });
  writeJsonAtomic(idxPath, doc, { backup: false });
} catch (e) {
  die('建目录/写索引失败：' + String((e && e.message) || e), 1);
}

/* ---------- 回读自检 ---------- */
try {
  const back = readJson(idxPath);
  if (back.student !== name || !back.subjects || typeof back.subjects !== 'object' || Array.isArray(back.subjects)) {
    die('写完回读形状不对：' + JSON.stringify(back).slice(0, 200), 1);
  }
} catch (e) {
  die('写完回读失败：' + String((e && e.message) || e), 1);
}

if (JSON_OUT) {
  process.stdout.write(JSON.stringify({
    ok: true, created: true, student: name, grade: grade || '',
    dir: name, index: path.relative(ROOT, idxPath).split(path.sep).join('/'),
    subjects: [],
  }) + '\n');
} else {
  console.log('✔ 已建学生：' + name + (grade ? '（' + grade + '）' : '（未设年级）'));
  console.log('  目录：' + name + path.sep);
  console.log('  学科不用现在定 —— 之后录哪门课的题，那门课就自动出现。');
}
