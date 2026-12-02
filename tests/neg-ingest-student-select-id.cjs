#!/usr/bin/env node
/**
 * neg-ingest-student-select-id.cjs —— 录题页「孩子」下拉不得有两个同 id（2026-12-01 建）
 *
 * 背景（已由别人修好，本用例负责**钉住**）：
 *   `src/app/js/views/ingest.js` 第 2 步「孩子」与第 4 步「挂到」**共用 `id="igStudent"`**
 *   ⇒ `document.getElementById('igStudent')` 只返回**第一个**（第 2 步那个）
 *   ⇒ 用户在「挂到」里选了另一个孩子，卡却进了步骤 2 那个孩子名下，而界面全程显示「✔ 已入库」
 *   （错卡进错孩子的库 ⇒ 后面所有复习/统计全错，且**没有任何一处报错**）。
 *   修法：第 4 步改成 `id="igLandStudent"`，`onLand` 只读 `igLandStudent`。
 *
 * 本用例用**源码静态分析**（不起浏览器、不读用户库）证明：
 *   ① `id="igStudent"` 出现**恰好 1 次**；
 *   ② `id="igLandStudent"` 出现**恰好 1 次**；
 *   ③ `onLand` 函数体里读的是 `igLandStudent`，**不是** `igStudent`；
 *   ④ 全文件 `id="..."` **没有重复**（重复的必须点名报错）——
 *      这一条是**通用**护栏：将来任何新增控件复用了 id，本用例立刻红。
 *
 * ⚠ 必须**有牙齿**：本用例在**内存里的源码字符串**上做变异
 *   （把 `igLandStudent` 改回 `igStudent`），证明判据会红。
 *   **磁盘上的源码文件零变异**（最后一条断言专门核对这一点）。
 *
 * 用法：node tests\neg-ingest-student-select-id.cjs
 * 退出码：0=PASS / 1=FAIL
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const FILE = path.join(ROOT, 'src', 'app', 'js', 'views', 'ingest.js');

let fails = 0, total = 0;
const A = (n, ok, d) => {
  total++;
  console.log(`${ok ? '[OK]  ' : '[FAIL]'} ${n}${d !== undefined ? '  → ' + String(d).slice(0, 260) : ''}`);
  if (!ok) fails++;
};

const readSrc = () => fs.readFileSync(FILE, 'utf8');

/* 抽出某段函数的函数体（按大括号配平） */
function functionBody(src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(');
  const m = re.exec(src);
  if (!m) return null;
  const open = src.indexOf('{', m.index);
  if (open < 0) return null;
  let depth = 0, i = open;
  for (; i < src.length; i++) {
    const c = src[i];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return src.slice(open + 1, i); }
  }
  return null;
}

/* 只剥**注释**（`//` 与块注释），**保留所有字符串字面量**。
   为什么必须保留字符串：ingest.js 的界面是**字符串**拼出来的 HTML，
   `id="igStudent"` 就住在 `'…<select id="igStudent" …>'` 里面 ⇒ 剥了字符串就什么都测不到。
   为什么必须剥注释：onLand 的注释里**明确提到** `igStudent`
   （「不可读第 2 步那个 `igStudent`」）⇒ 不剥注释的话，"onLand 还在读 igStudent" 这条判据会假红。 */
function stripCommentsAndStrings(src) {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue; }
    out += c; i++;
  }
  return out;
}

/* 判据实现（可对任意源码字符串跑 —— 阴性自证就靠这个） */
function judge(src) {
  const code = stripCommentsAndStrings(src);
  /* ① id="igStudent" 恰好 1 次
     ⚠ 注意：`igLandStudent` 里**不含** `id="igStudent"` 这个子串（它是 `id="igLandStudent"`）。 */
  const idStudent = (code.match(/id="igStudent"/g) || []).length;
  const idLand = (code.match(/id="igLandStudent"/g) || []).length;
  /* ③ onLand 的函数体里读哪个 id */
  const body = functionBody(code, 'onLand');
  const readsLand = body ? /igLandStudent/.test(body) : false;
  const readsPlain = body ? /\bigStudent\b/.test(body.replace(/igLandStudent/g, '')) : false;
  /* ④ 全文件 id="..." 扫描：重复的**点名**报出来（带元素类型与行号） */
  const occ = new Map();      // id → [{tag,line}]
  code.split(/\r?\n/).forEach((line, i) => {
    for (const m of line.matchAll(/<(\w+)([^>]*?)\bid="([^"]+)"/g)) {
      const id = m[3];
      if (!occ.has(id)) occ.set(id, []);
      occ.get(id).push({ tag: m[1], line: i + 1 });
    }
  });
  const dupList = [...occ.entries()].filter(([, v]) => v.length > 1)
    .map(([id, v]) => ({ id, occ: v, tags: [...new Set(v.map(x => x.tag))] }));
  /* ★ 真正的缺陷类别：**两个 `<select>` 共用同一个 id** ⇒ getElementById 只返回第一个
     ⇒ 用户在第二个里选的东西被静默忽略（本仓真实事故：录题页「孩子」与「挂到」共用 igStudent，
       卡挂进了错的那个孩子名下）。 */
  const dupSelect = dupList.filter(d => d.tags.includes('select'));
  /* 其余重复（button/div）**允许**，但必须逐个点名并有据：
     它们分布在**互斥的渲染分支**里（同一时刻只渲染其中一支），不是同一个 DOM 里并存。 */
  const KNOWN_BRANCH_EXCLUSIVE = ['igOpenInbox', 'igRefresh', 'igMakePacket', 'igPacketBox'];
  const unexplained = dupList.filter(d => !KNOWN_BRANCH_EXCLUSIVE.includes(d.id));
  return { idStudent, idLand, readsLand, readsPlain, bodyFound: !!body, dupList, dupSelect, unexplained, totalIds: occ.size };
}

const src = readSrc();
const r = judge(src);

A('① id="igStudent" 在 ingest.js 里出现恰好 1 次', r.idStudent === 1, '实际 ' + r.idStudent + ' 次');
A('② id="igLandStudent" 在 ingest.js 里出现恰好 1 次', r.idLand === 1, '实际 ' + r.idLand + ' 次');
A('③ onLand 函数体找得到', r.bodyFound);
A('③ onLand 读的是 igLandStudent', r.readsLand);
A('③ onLand 不再读 igStudent（旧的下拉）', !r.readsPlain);
A('④ ingest.js 里没有两个 <select> 共用同一个 id', r.dupSelect.length === 0,
  r.dupSelect.length ? '重复：' + r.dupSelect.map(d => d.id).join('、') : '共 ' + r.totalIds + ' 个 id');
A('④ 其余重复 id 全在已知的互斥分支名单里（无未解释的新重复）', r.unexplained.length === 0,
  r.unexplained.length ? '未解释：' + r.unexplained.map(d => d.id).join('、')
    : '重复 id 共 ' + r.dupList.length + ' 个（全部互斥分支）：'
      + r.dupList.map(d => d.id + '[' + d.tags.join('/') + ']').join('、'));

/* 额外：第 2 步的「孩子」下拉仍必须存在且被 onGenerate 用（不许两个都改名） */
const code = stripCommentsAndStrings(src);
A('⑤ 第 2 步的 igStudent 下拉仍在（只改了第 4 步那个）',
  /id="igStudent"/.test(code) && /id="igLandStudent"/.test(code), '两个 id 各 1 个');

/* ════════ 阴性自证：在内存里的源码字符串上变异 ════════ */
console.log('\n═══ 阴性自证：判据必须真的会红（磁盘源码零变异） ════════');

const before = fs.readFileSync(FILE, 'utf8');

/* 变异 1：把第 4 步的 igLandStudent 改回 igStudent（= 复现原 BUG：两个下拉共用一个 id） */
const mutated1 = src.replace(/id="igLandStudent"/g, 'id="igStudent"');
A('变异 1 命中了（第 4 步改回 igStudent）', mutated1 !== src && mutated1.includes('id="igStudent"'));
const m1 = judge(mutated1);
A('★ 阴性 · 两个下拉共用 igStudent ⇒ 判据 ① 变红', m1.idStudent === 2 && m1.idStudent !== 1,
  'idStudent=' + m1.idStudent);
A('★ 阴性 · 两个下拉共用 igStudent ⇒ 判据 ② 变红（igLandStudent 消失）', m1.idLand === 0,
  'idLand=' + m1.idLand);
A('★ 阴性 · 两个下拉共用 igStudent ⇒ 判据 ④ 变红（两个 <select> 重名，点名报错）',
  m1.dupSelect.some(d => d.id === 'igStudent'),
  'dupSelect=' + m1.dupSelect.map(d => d.id).join('、'));

/* 变异 2：把 onLand 改回去读 igStudent（id 对了但读错了 ⇒ 还是挂错孩子） */
const mutated2 = src.replace(/(const landSel = U\.\$id\(')igLandStudent('\))/, "$1igStudent$2");
A('变异 2 命中了（onLand 改读 igStudent）', mutated2 !== src);
const m2 = judge(mutated2);
A('★ 阴性 · onLand 读 igStudent ⇒ 判据 ③ 变红', !m2.readsLand && m2.readsPlain,
  'readsLand=' + m2.readsLand + ' readsPlain=' + m2.readsPlain);

/* 变异 3：把某个 select 改成与另一个 select 同名（证明 ④ 是通用护栏，不是只查 igStudent） */
const mutated3 = src.replace(/id="igSubject"/g, 'id="igStudent"');
A('变异 3 命中了（igSubject 改成 igStudent ⇒ 两个 select 重名）', mutated3 !== src);
const m3 = judge(mutated3);
A('★ 阴性 · 任何两个 select 重名 ⇒ 判据 ④ 变红', m3.dupSelect.length > 0,
  'dupSelect=' + m3.dupSelect.map(d => d.id).join('、'));

/* 变异 4：造一个不在互斥分支名单里的新重复（证明 ④ 的"未解释重复"判据也会红） */
const mutated4 = src.replace(/id="igToggle"/g, 'id="igCopy"');
A('变异 4 命中了（igToggle 改成 igCopy ⇒ 新的未解释重复）', mutated4 !== src);
const m4 = judge(mutated4);
A('★ 阴性 · 新的未解释重复 id ⇒ 判据 ④ 的名单判据变红', m4.unexplained.length > 0,
  'unexplained=' + m4.unexplained.map(d => d.id).join('、'));

A('所有变异只在内存里做，磁盘上的源码逐字未变', fs.readFileSync(FILE, 'utf8') === before);

console.log(`\nRESULT=${fails ? 'FAIL(' + fails + ')' : 'PASS'}  断言=${total}  失败=${fails}`);
process.exit(fails ? 1 : 0);
