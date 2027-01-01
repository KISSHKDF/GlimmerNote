#!/usr/bin/env node
/**
 * neg-lookup-gate.cjs —— 检索留痕 `lookup`（2026-12-26 立）
 *
 * 检索状态不能只靠自由文本判断。
 *
 * 本用例守四件事：
 *   ① `lookupIssues()` 纯函数：4 种 outcome 的正例通过；缺 lookup / 空 queries / 学生化名 /
 *      路径 / URL / outcome 与 answerSource 打架 / 命中一致无出处 / 命中冲突无分歧 ⇒ 必须点名；
 *   ② 四份 ingest schema 都把 lookup 放进 required，且 `_配方.mjs 校验` 真的会拒没带 lookup 的卡；
 *   ③ 入库器 + 绑定校验 + 体检 源码锚点（判据唯一真源 `_来源.mjs`，不各写一份）；
 *   ④ 阴性自证：把门禁调用摘掉，判据必须判否。
 * 退出码 0=PASS / 1=FAIL。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { execFileSync } = require('child_process');
const E = require('./_测试环境.cjs');

let passed = 0, failed = 0;
function A(name, ok, detail) {
  if (ok) { passed++; console.log('[OK]   ' + name + (detail ? '  → ' + String(detail).slice(0, 180) : '')); }
  else { failed++; console.log('[FAIL] ' + name + (detail ? '  → ' + String(detail).slice(0, 180) : '')); }
}

const RECIPES = path.join(E.REPO, 'src', 'recipes');
const SRC = path.join(E.REPO, 'src', 'tools');
const read = p => fs.readFileSync(path.join(E.REPO, p), 'utf8');
const readRec = (id, f) => fs.readFileSync(path.join(RECIPES, id, f), 'utf8');

(async () => {
  const src = await import(pathToFileURL(path.join(SRC, '_来源.mjs')).href);
  const li = src.lookupIssues;
  const { LOOKUP_OUTCOMES, LOOKUP_VERSION_FLOORS } = src;

  console.log('测试环境：' + E.describe());

  console.log('\n══ ① 纯函数 lookupIssues（真源 _来源.mjs）══');
  A('导出 LOOKUP_OUTCOMES 四值', JSON.stringify(LOOKUP_OUTCOMES) === JSON.stringify(['命中一致', '命中冲突', '无命中', '未联网']));

  const base = (over = {}) => Object.assign({ answerSource: '独立判卷', answerSourceNote: '独立解出', notes: '' }, over);
  A('无命中 + 独立判卷 ⇒ 通过',
    li(base({ lookup: { queries: ['如图点A B C在直线l上以下说法正确的个数'], outcome: '无命中', note: '未找到逐字同题' } })).length === 0);
  A('未联网 + queries 空 + 独立判卷 ⇒ 通过',
    li(base({ lookup: { queries: [], outcome: '未联网', note: '无网络' } })).length === 0);
  A('命中一致 + 官方答案 + site ⇒ 通过',
    li(base({ answerSource: '官方答案', answerSourceNote: '菁优网同题页，答案 x=1', lookup: { queries: ['已知 x+1=2 求 x'], outcome: '命中一致', site: 'jyeoo.com', url: 'https://www.jyeoo.com/1', note: '逐字一致' } })).length === 0);
  A('命中冲突 + 独立判卷 + notes 写分歧 ⇒ 通过',
    li(base({ notes: '网上答案分歧：站点A说 x=1，独立解法 x=2', lookup: { queries: ['已知 x+1=2 求 x'], outcome: '命中冲突', note: '冲突' } })).length === 0);

  A('缺 lookup（require=true）⇒ 点名', li(base()).some(x => /缺 lookup/.test(x)));
  A('缺 lookup（require=false，老任务）⇒ 放行', li(base(), { require: false }).length === 0);
  A('缺失或损坏的版本号不会被认作旧配方', ['', '2.x.1', '2..1'].every(version => src.lookupGateRequired({ id: 'ingest-page', version })));
  A('已知旧版与当前版按版本区分', !src.lookupGateRequired({ id: 'ingest-page', version: '2.5.9' }) && src.lookupGateRequired({ id: 'ingest-page', version: '2.6.0' }));
  A('非文本的出处不能作为官方依据', li(base({ answerSource: '官方答案', lookup: { queries: ['合成检索题'], outcome: '命中一致', site: {} } })).length > 0);
  A('即使绕开结构层也拒绝超长检索与契约外字段', li(base({ lookup: { queries: ['甲'.repeat(301)], outcome: '无命中', extra: true } })).length === 2);
  A('无命中但 queries=[] ⇒ 点名', li(base({ lookup: { queries: [], outcome: '无命中' } })).some(x => /queries 为空/.test(x)));
  A('queries 含学生化名 ⇒ 点名', li(base({ lookup: { queries: ['学生甲的数学题 线段'], outcome: '无命中' } }), { student: '学生甲' }).some(x => /化名/.test(x)));
  A('queries 含盘符路径 ⇒ 点名', li(base({ lookup: { queries: ['D:\\作业\\12.23.jpg 的题'], outcome: '无命中' } })).some(x => /路径/.test(x)));
  A('queries 含网址 ⇒ 点名', li(base({ lookup: { queries: ['https://example.com 数学题'], outcome: '无命中' } })).some(x => /网址/.test(x)));
  A('非法的 outcome ⇒ 点名', li(base({ lookup: { queries: ['题干文字检索'], outcome: '查过了' } })).some(x => /outcome/.test(x)));
  A('命中一致但 answerSource=独立判卷 ⇒ 点名', li(base({ lookup: { queries: ['题干文字检索'], outcome: '命中一致', site: 'x' } })).some(x => /answerSource/.test(x)));
  A('命中一致但无 site/url ⇒ 点名', li(base({ answerSource: '官方答案', answerSourceNote: '菁优网', lookup: { queries: ['题干文字检索'], outcome: '命中一致' } })).some(x => /site/.test(x)));
  A('无命中却写 官方答案 ⇒ 点名', li(base({ answerSource: '官方答案', lookup: { queries: ['题干文字检索'], outcome: '无命中' } })).some(x => /官方答案/.test(x)));
  A('未联网却写 官方答案 ⇒ 点名', li(base({ answerSource: '官方答案', lookup: { queries: [], outcome: '未联网' } })).some(x => /官方答案/.test(x)));
  A('命中冲突却写 官方答案 ⇒ 点名', li(base({ answerSource: '官方答案', lookup: { queries: ['题干文字检索'], outcome: '命中冲突', note: '冲突' } })).some(x => /官方答案/.test(x)));
  A('命中冲突但没写分歧 ⇒ 点名', li(base({ lookup: { queries: ['题干文字检索'], outcome: '命中冲突' } })).some(x => /分歧/.test(x)));

  console.log('\n══ ② schema 必填 + 真校验器行为（_配方.mjs 校验）══');
  for (const id of ['ingest-page', 'ingest-single', 'ingest-independent', 'ingest-auto']) {
    const sch = JSON.parse(readRec(id, 'schema.json'));
    const it = sch.properties.cards.items;
    A(id + '：required 含 lookup 且 properties 有定义',
      Array.isArray(it.required) && it.required.includes('lookup') && !!it.properties.lookup);
  }

  const tmp = E.allocTempDir('gn-lookup-');
  const cardWith = (withLookup) => {
    const c = {
      subject: '数学', title: '探测卡', questionText: '1+1=?', studentAnswer: '3',
      answerSource: '独立判卷', answerSourceNote: '独立解出', causeCode: 'K1', confidence: 'high',
      sourceImageSha256: '0'.repeat(64), teacherAnswer: '',
    };
    if (withLookup) c.lookup = { queries: ['1+1等于几 小学数学'], outcome: '无命中' };
    return c;
  };
  const writeOne = (name, card) => {
    const f = path.join(tmp, name);
    fs.writeFileSync(f, JSON.stringify({ cards: [card] }), 'utf8');
    return f;
  };
  const engine = (args) => {
    try {
      return { code: 0, out: execFileSync(process.execPath, [path.join(SRC, '_配方.mjs'), ...args], { encoding: 'utf8', maxBuffer: 16e6 }) };
    } catch (e) { return { code: e.status == null ? 1 : e.status, out: String(e.stdout || '') + String(e.stderr || '') }; }
  };
  const okWith = engine(['校验', '--in', writeOne('with.json', cardWith(true)), '--recipe', 'ingest-single']);
  A('_配方.mjs 校验：带合法 lookup 的卡通过', okWith.code === 0, okWith.out.slice(0, 120));
  const noLookup = engine(['校验', '--in', writeOne('without.json', cardWith(false)), '--recipe', 'ingest-single']);
  A('_配方.mjs 校验：缺 lookup 的卡被拒且点名字段', noLookup.code === 1 && /lookup/.test(noLookup.out), noLookup.out.slice(0, 160));

  console.log('\n══ ③ 源码锚点：唯一真源 + 入库/绑定/体检接入 ══');
  const ingest = read('src/tools/_录题入库.mjs');
  const taskSrc = read('src/tools/_录题任务.mjs');
  const bodySrc = read('src/tools/_体检.mjs');
  const coreSrc = read('src/recipes/_core/base.md');
  A('入库器 import lookupIssues/lookupGateRequired', /lookupIssues,\s*lookupGateRequired/.test(ingest));
  A('入库器在 problems 循环里调用 lookupIssues（带 student 与版本门闸）', /lookupIssues\(c,\s*\{\s*student,\s*require:\s*lookupGateRequired\(/.test(ingest));
  A('入库器把 lookup 写进索引条目', /it\.lookup\s*=|lookup:\s*\(c\.lookup/.test(ingest));
  A('入库器把 lookup 纳入幂等摘要', /lookup:\s*c\.lookup/.test(ingest));
  A('绑定校验 import lookupIssues/lookupGateRequired', /lookupIssues,\s*lookupGateRequired/.test(taskSrc));
  A('绑定校验对当前版本任务调用 lookupIssues', /lookupIssues\(c,\s*\{\s*student:\s*rec\.student/.test(taskSrc));
  A('体检有 lookup 覆盖数（info，可比）', /检索留痕 lookup/.test(bodySrc));
  A('核心层 base.md 写有 look 硬门禁 10a', /10a\.\s*\*\*每张卡都必须写 `lookup`/.test(coreSrc));
  for (const id of ['ingest-page', 'ingest-single', 'ingest-independent', 'ingest-auto']) {
    const meta = JSON.parse(readRec(id, 'meta.json'));
    A(id + ' meta.version = ' + LOOKUP_VERSION_FLOORS[id] + ' 且 changelog 首条记 lookup',
      meta.version === LOOKUP_VERSION_FLOORS[id] && /lookup/.test(String((meta.changelog || [])[0] && meta.changelog[0].note || '')));
    A(id + ' prompt 含 lookup 示例 + checklist 含必检项',
      readRec(id, 'prompt.md').includes('"lookup"') && readRec(id, 'checklist.md').includes('lookup'));
  }

  console.log('\n══ ④ 阴性自证：门禁调用被摘掉时判据必须判否 ══');
  const mutated = ingest.replace('lookupIssues(c, { student, require: lookupGateRequired(task && task.recipe) })', '[]');
  A('变异点命中', mutated !== ingest);
  A('★ 摘掉后「入库器调用 lookupIssues」判据必须判否', !/lookupIssues\(c,\s*\{\s*student,\s*require:\s*lookupGateRequired\(/.test(mutated));
  const mutatedTask = taskSrc.replace('lookupIssues(c, { student: rec.student || \'\' })', '[]');
  A('★ 摘掉绑定校验调用后判据必须判否', mutatedTask !== taskSrc && !/lookupIssues\(c,\s*\{\s*student:\s*rec\.student/.test(mutatedTask));

  console.log(`\n[neg-lookup-gate] 断言=${passed} 失败=${failed}`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
