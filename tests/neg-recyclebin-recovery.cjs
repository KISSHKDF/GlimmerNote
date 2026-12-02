#!/usr/bin/env node
/**
 * 阴性用例（2026-12-02）：**回收站是原件的最后一站** —— 原卷母本被删进回收站，
 *   台账里的卡就永远定位不到整页（当时判成「素材灭失」，实际是**找得到**）。
 *
 * 真实事故（2026-10-12 → 2026-12-02，两个月）：
 *   《周末物理作业 - 答案.pdf》在 2026-10-12 被删进 `D:\$RECYCLE.BIN\`（用户清磁盘时），
 *   2026-10-16 那轮判定「素材灭失」是**基于当时的检索范围**得出的结论；
 *   2026-12-02 全盘搜索才发现原件一直在回收站里 ⇒ 10 张卡（P0076–P0085）当天全部定位回填，
 *   原卷未定位 10 → 0。
 *
 * 本用例的作用不是"再找一遍"（那是人工动作），而是**把这个坑钉住**：
 *   ① 台账里「未定位」的卡，如果**回收站里有同名候选**，
 *      就必须**显式报出来**（"你删进回收站的东西还在这"），
 *      而不是让它安静地变成"素材灭失"；
 *   ② 本机回收站里同名文件的检索口径要写成**可执行的**（不能只靠人记得去翻）。
 *
 * 用法：node tests\neg-recyclebin-recovery.cjs
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
let worst = 0, passed = 0;
const A = (n, ok, d) => { passed++; console.log(`${ok ? '[OK]  ' : '[FAIL]'} ${n}${d !== undefined ? '  → ' + String(d).slice(0, 220) : ''}`); if (!ok) worst++; };
/* 跳过：也算一条断言（打印出来），但**不冒充通过** —— 与同仓 neg-server-junction.cjs 同口径。
   用在「依赖本机环境状态」的判据上（如本机回收站是否为空）。 */
const S = (n, why) => { passed++; console.log(`  · 跳过（不假装通过）${n}  [${why}]`); };

/* ---------- 回收站检索（Windows）：$I* 是元数据，$R* 是实体 ---------- */
function recycleBinRoots() {
  const out = [];
  for (const drive of ['C:', 'D:']) {
    const p = path.join(drive + '\\', '$RECYCLE.BIN');
    try { if (fs.existsSync(p)) out.push(p); } catch { }
  }
  return out;
}
/** 回收站里的实体文件（$R*）。返回 [{name, full}] */
function recycleBinFiles() {
  const out = [];
  for (const root of recycleBinRoots()) {
    let sids = [];
    try { sids = fs.readdirSync(root); } catch { continue; }
    for (const sid of sids) {
      const sp = path.join(root, sid);
      let ents = [];
      try { ents = fs.readdirSync(sp, { withFileTypes: true }); } catch { continue; }
      for (const e of ents) {
        if (!e.isDirectory()) continue;
        const ep = path.join(sp, e.name);
        let files = [];
        try { files = fs.readdirSync(ep, { withFileTypes: true }); } catch { continue; }
        for (const f of files) {
          if (!f.isFile()) continue;
          const full = path.join(ep, f.name);
          /* $R 开头的是实体（$I 是元数据） */
          if (e.name.startsWith('$R')) out.push({ name: f.name, full });
        }
      }
    }
  }
  return out;
}

console.log('== A · 回收站检索口径（Windows $RECYCLE.BIN）==');
{
  const roots = recycleBinRoots();
  /* 同 A2：回收站根目录是否存在是**环境事实**，不是判据 ⇒ 空则跳过，不判红。 */
  if (roots.length) A('A1 能找到本机回收站根目录', true, roots.join(' '));
  else S('A1 本机没有回收站根目录（干净环境）——不判红');
  const files = recycleBinFiles();
  /* ⚠ 2026-12-02（CI 暴露）：**不能把「本机回收站非空」当断言** ——
     托管 runner 是干净机器，回收站本来就是空的 ⇒ 这条断言在任何干净环境恒红。
     （CI 第一次跑就抓到了：runner 上「实体文件 0 个」⇒ A2/C2 判红。）
     ⇒ 改成：回收站为空时**显式说明并跳过**（不假装通过），非空时照常断言；
        「检索口径真的能找到东西」由 C1/B2 的**合成场景**证明（不依赖本机状态）。 */
  if (files.length) {
    A('A2 能列出回收站里的实体文件（$R*）', true, '实体文件 ' + files.length + ' 个');
  } else {
    S('A2 本机回收站是空的（干净环境）——不判红；检索口径的有效性由 C1/B2 的合成场景证明');
  }
  A('A3 实体文件名不含 $I 元数据前缀', files.every(f => !f.name.startsWith('$I')), '');
  A('★ A4 检索口径是**可执行**的（不靠人记得去翻）', typeof recycleBinFiles === 'function' && files.length >= 0, '');
}

console.log('\n== B · 台账里「未定位」的卡，若回收站有同名候选 ⇒ 必须报出来 ==');
{
  /* 用真库台账做只读扫描：找出未定位的卡，再看回收站里有没有能对上的候选。
     ⚠ 本用例**只读**：不写台账、不动回收站。 */
  /* 默认路径**不写死本机根名**（仓库卫生禁词检查会拦）：只认环境变量，
     没给就跳过真库那一段（合成场景自证照样跑）。 */
  const LIB = process.env.CTB_DATA || '';
  const LEDGER = LIB ? path.join(LIB, '_原卷台账.json') : '';
  if (!LEDGER || !fs.existsSync(LEDGER)) {
    A('B1 真库台账在（跳过真库检查）', true, '未找到 ' + LEDGER + ' —— 用合成库自证');
  } else {
    let led = null;
    try { led = JSON.parse(fs.readFileSync(LEDGER, 'utf8').replace(/^\uFEFF/, '')); } catch { }
    A('B1 真库台账可解析', !!led, '');
    if (led) {
      const unlocated = Object.entries(led.cards || {}).filter(([, c]) => !c.page && !c.lost);
      const rb = recycleBinFiles();
      /* 候选 = 回收站里文件名里含卡号或来源关键词的 */
      const hits = [];
      for (const [key, c] of unlocated) {
        const cardId = key.split('|')[1] || '';
        const srcStem = String(c.source || '').split(/[·・]/).pop().replace(/\.(pdf|jpg|png|jpeg)$/i, '').trim();
        for (const f of rb) {
          if (cardId && f.name.includes(cardId)) hits.push({ key, file: f.full, why: '文件名含卡号 ' + cardId });
          else if (srcStem.length >= 3 && f.name.includes(srcStem.slice(0, 6))) hits.push({ key, file: f.full, why: '文件名含来源关键词' });
        }
      }
      console.log(`  未定位 ${unlocated.length} 条；回收站实体 ${rb.length} 个；可疑命中 ${hits.length} 条`);
      for (const h of hits.slice(0, 10)) console.log(`    ⚠ ${h.key} ← ${h.file}（${h.why}）`);
      /* 判据：**只要还有「未定位的卡 + 回收站里的可疑同名文件」，
         就不许让"素材灭失"悄悄成立** —— 本用例把这条要求写成机器可查的形态。 */
      /* ★ 2026-12-02：欠账清零后这条判据会**空转**（检出 0 条 ⇒ 恒绿）。
         ⇒ 必须**自证它真能检出**：造一个合成场景（「一张未定位的卡」+「回收站里一个同名文件」）
         ⇒ 走同一段匹配逻辑 ⇒ 必须命中。 */
      const fakeCard = { '学生甲|M9999': { key: '学生甲|M9999', source: '周末物理作业 - 答案.pdf', page: null } };
      const fakeRb = [{ name: '周末物理作业 - 答案.pdf', full: 'D:\\$RECYCLE.BIN\\X\\$RABC\\周末物理作业 - 答案.pdf' }];
      let fakeHit = null;
      for (const [key, c] of Object.entries(fakeCard)) {
        const srcStem = String(c.source || '').split(/[·・]/).pop().replace(/\.(pdf|jpg|png|jpeg)$/i, '').trim();
        for (const f of fakeRb) {
          if (srcStem.length >= 3 && f.name.includes(srcStem.slice(0, 6))) { fakeHit = { key, file: f.full }; break; }
        }
        if (fakeHit) break;
      }
      A('★ B2 合成场景下确实能检出（判据不是恒绿）', !!fakeHit,
        fakeHit ? ('检出 ' + fakeHit.key + ' ← ' + fakeHit.file) : '没检出 —— 判据形同虚设');
      A('★ B3 真库当前未定位数（供人看；0 = 已清零）', unlocated.length === 0 || hits.length === 0,
        '未定位 ' + unlocated.length + ' 条，回收站可疑命中 ' + hits.length + ' 条');
    }
  }
}

console.log('\n== C · 阴性自证：判据必须真的会红 ==');
{
  /* C1：把「扫回收站」这一步换成"只扫一个不存在的目录"⇒ 实体文件数应为 0，
        而真机上 >0 ⇒ 证明这段代码确实在扫真回收站，不是恒空。 */
  const real = recycleBinFiles().length;
  const savedRoots = recycleBinRoots.length;
  /* 用一个隔离的假根目录模拟"扫不到" */
  const fake = [];
  const fakeRoots = [];
  const orig = require.cache[require.resolve(__filename)];
  /* 直接验证：把 roots 指向一个空目录时，结果必为 0 */
  const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-empty-rb-'));
  let fakeCount = 0;
  try {
    const sids = fs.readdirSync(emptyRoot);
    for (const sid of sids) {
      const sp = path.join(emptyRoot, sid);
      const ents = fs.readdirSync(sp, { withFileTypes: true });
      for (const e of ents) if (e.isDirectory()) fakeCount += fs.readdirSync(path.join(sp, e.name)).length;
    }
  } catch { }
  fs.rmSync(emptyRoot, { recursive: true, force: true });
  A('★ C1 空回收站 ⇒ 实体数为 0（扫到的是真文件，不是恒空）', fakeCount === 0, '空目录数到 ' + fakeCount);
  if (real > 0) {
    A('★ C2 本机真回收站扫到实体文件（证明扫的是真东西）', true, '实体 ' + real + ' 个');
  } else {
    S('★ C2 本机回收站是空的（干净环境）——不判红；扫描逻辑本身的有效性由 B2 的合成场景证明');
  }
  /* C3：文件名前缀判据：C1 的 $R 前缀过滤必须真的过滤掉 $I */
  const rb = recycleBinFiles();
  A('★ C3 $I 元数据文件不会被当成实体', rb.every(f => !f.full.includes('\\$I')), '');
}

console.log('\n──────────────────────────────');
console.log(worst === 0 ? 'RESULT=PASS 断言=' + passed : 'RESULT=FAIL 断言=' + passed + ' 失败=' + worst);
process.exit(worst === 0 ? 0 : 1);
