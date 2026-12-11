#!/usr/bin/env node
/**
 * 改卡保留人工增补段落：样本完全合成，不依赖某张真卡或用户库。
 * 直接执行当前生产源码中的 buildRecord、extraSectionsOf 和改卡合并语句，
 * 不在测试里复制筛选判据；保全库兜底也在 TEMP 中用合成字节执行真实寻址器。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const vm = require('vm');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..');
const ingestSrc = fs.readFileSync(path.join(ROOT, 'src', 'tools', '_录题入库.mjs'), 'utf8');
let fails = 0, total = 0;
const A = (n, ok, d) => { total++; console.log(`${ok ? '[OK]  ' : '[FAIL]'} ${n}${d !== undefined ? '  → ' + String(d).slice(0, 220) : ''}`); if (!ok) fails++; };

function between(text, start, end) {
  const at = text.indexOf(start), to = text.indexOf(end, at + start.length);
  if (at < 0 || to < 0 || text.indexOf(start, at + start.length) >= 0) throw new Error('生产函数抽取边界失效：' + start);
  return text.slice(at, to);
}

async function runAll() {
  const parent = fs.realpathSync.native(os.tmpdir());
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(parent, 'gn-extra-sections-')));
  const oldData = process.env.CTB_DATA;
  process.env.CTB_DATA = tmp;
  try {
    /* 只求值真实的卡面函数及其标题常量，不启动录题 CLI，不掉包判据。 */
    const ctx = { fs, path };
    vm.runInNewContext(between(ingestSrc, 'function buildRecord(id, c, meta)', '/* ───────────────── 裁图') +
      '\nthis.buildRecord = buildRecord; this.extraSectionsOf = extraSectionsOf; this.recipeOfRecord = recipeOfRecord;', ctx, { filename: '_录题入库.mjs 的真实卡面函数', timeout: 10000 });
    const merge = ingestSrc.match(/^\s*tx\.writeText\(path\.join\(abs, '错题记录\.md'\),[^\n]*\);/gm) || [];
    if (merge.length !== 1) throw new Error('改卡合并语句缺失或不唯一');
    const meta = { recipe: 'synthetic', recipeVer: '1', fingerprint: 'fixture', date: '2000-01-01' };
    const oldCard = {
      title: '合成减法题', causeCode: 'L1', source: '合成卷', questionText: '计算 8 − 14。',
      studentAnswer: '6', causeNote: '只减绝对值，漏掉结果的负号。', answer: '−6', notes: '旧转录注',
    };
    const newCard = { ...oldCard, questionText: '计算 9 − 15，并说明符号。', studentAnswer: '9 − 15 ＝ 6',
      causeNote: '被减数小于减数，结果应为负数。', answer: '−6（负六）', notes: '新转录注' };
    const extrasText = '## 给孩子的记忆口诀\n\n> 先比大小，再定符号。\n\n## 举一反三（变式题，组卷时抽取）\n\n1. 计算 7 − 12。\n';
    const sample = ctx.buildRecord('T-EXTRA', oldCard, meta).replace(/\n*$/, '\n\n') + extrasText;
    const facePath = path.join(tmp, '错题记录.md');
    fs.writeFileSync(facePath, sample, 'utf8');
    const pick = text => {
      const file = path.join(tmp, '样本.md');
      fs.writeFileSync(file, text, 'utf8');
      return ctx.extraSectionsOf(file);
    };
    const kept = ctx.extraSectionsOf(facePath);

    console.log('── 判据本体：真实生产函数 + 合成卡面 ──');
    A('M1 人工增补段（记忆口诀/举一反三）被保留', kept.length === 2, kept.map(s => s.split('\n')[0]).join('、'));
    A('M2 工具负责的原题/错解/答案/转录注不保留',
      !kept.some(s => /^## (原题|孩子的错解|错在哪一步|正确答案|转录注)/.test(s)));
    A('M3 保留整段标题与正文，内容逐字不变', kept.join('\n\n') === extrasText.trim());
    const toolOnly = ctx.buildRecord('T-PLAIN', oldCard, meta);
    A('M4 只有工具生成段落的卡面保留0段', pick(toolOnly).length === 0);

    console.log('\n── 接线 ──');
    A('L1 改卡实际调用 extraSectionsOf', /extraSectionsOf\(/.test(ingestSrc) && /保留卡面上的人手增补段落/.test(ingestSrc));
    A('L2 保留段落实际接回卡面', /extras\.length\s*\?\s*\(rec\.replace/.test(ingestSrc) || /extras\.join/.test(ingestSrc));
    A('L3 buildRecord 支持 mnemonic', /if \(c\.mnemonic\)/.test(ingestSrc) && /## 给孩子的记忆口诀/.test(ingestSrc));
    A('L4 buildRecord 支持 variantsNote', /if \(c\.variantsNote\)/.test(ingestSrc) && /## 举一反三/.test(ingestSrc));
    A('L5 原图查找接上保全库兜底的唯一实现', /resolveByPath/.test(ingestSrc) && /原图按内容从保全库找回/.test(ingestSrc));
    A('L6 保全库兜底只认字节相同的对象', /sha256\(fs\.readFileSync\(abs\)\) === sha/.test(ingestSrc));

    console.log('\n── 真实卡面生成与改卡合并语句 ──');
    const prev = ctx.recipeOfRecord(tmp);
    const rec = ctx.buildRecord('T-EXTRA', newCard, { ...meta, ...prev });
    const save = (file, base, preserved) => vm.runInNewContext(merge[0], {
      tx: { writeText: (target, text) => { if (target !== file) throw new Error('合并语句写出临时卡面'); fs.writeFileSync(target, text, 'utf8'); } },
      path, abs: path.dirname(file), rec: base, extras: preserved,
    }, { timeout: 10000 });
    save(facePath, rec, kept);
    const face = fs.readFileSync(facePath, 'utf8');
    for (const title of ['原题', '孩子的错解', '错在哪一步', '正确答案', '给孩子的记忆口诀', '举一反三']) {
      A('R0 生成并合并后的卡面含「' + title + '」段', face.includes('## ' + title));
    }
    A('R1 孩子的错解由本次字段重写', face.includes(newCard.studentAnswer) && !face.includes('\n\n6\n\n'));
    A('R1b 原题由本次字段重写，不接回旧题', face.includes(newCard.questionText) && !face.includes(oldCard.questionText));
    A('R1c 判错点由本次字段重写，不接回旧解释', face.includes(newCard.causeNote) && !face.includes(oldCard.causeNote));
    A('R2 转录注由本次字段重写', face.includes(newCard.notes) && !face.includes(oldCard.notes));
    A('R3 人工增补段接回后保持原有顺序与字节', face.endsWith(kept.join('\n\n') + '\n'));
    A('R4 改卡保留原有判定来源元数据', face.includes('配方 synthetic v1 · 指纹 fixture') && face.includes(meta.date));
    A('R5 正确答案取本次字段', face.includes('**' + newCard.answer + '**') && !face.includes('**' + oldCard.answer + '**'));

    const fields = ctx.buildRecord('T-FIELDS', { ...newCard, mnemonic: '合成新口诀', variantsNote: '合成新变式' }, meta);
    A('R6 mnemonic 字段实际生成口诀标题与正文', /## 给孩子的记忆口诀\n\n合成新口诀/.test(fields));
    A('R7 variantsNote 字段实际生成变式标题与正文', /## 举一反三[^\n]*\n\n合成新变式/.test(fields));

    console.log('\n── 原图兜底：合成字节，不裁真实试卷 ──');
    const bytes = Buffer.from('synthetic-original-page', 'utf8');
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    const objectRel = '_原图/' + sha.slice(0, 2) + '/' + sha + '.bin';
    const objectPath = path.join(tmp, objectRel);
    fs.mkdirSync(path.dirname(objectPath), { recursive: true });
    fs.writeFileSync(objectPath, bytes);
    fs.writeFileSync(path.join(tmp, '_原图台账.json'), JSON.stringify({ objects: { [sha]: { sources: ['已失效/合成页.bin'] } } }), 'utf8');
    const originals = await import(pathToFileURL(path.join(ROOT, 'src', 'tools', '_原图寻址.mjs')).href);
    const resolved = originals.resolveByPath('已失效/合成页.bin');
    A('R8 原路径失效时真实寻址器能从保全库找回', resolved?.via === 'store' && resolved.path === objectRel, resolved?.path);
    A('R9 找回路径确实指向同一份字节', !!resolved && fs.readFileSync(path.join(tmp, resolved.path)).equals(bytes));

    console.log('\n── 阴性自证与边界 ──');
    const beforeFix = rec;
    A('N1 模拟旧版整份重写会丢两个人工段，正例断言必须红', ctx.extraSectionsOf(facePath).length === 2 && pick(beforeFix).length === 0);
    A('N2 合并语句确实保留了两个人工标题', face.includes('## 给孩子的记忆口诀') && face.includes('## 举一反三'));
    fs.writeFileSync(objectPath, Buffer.alloc(bytes.length, 0));
    A('N3 文件名和长度相同但字节被篡改，真实寻址器拒绝兜底', originals.resolveByPath('已失效/合成页.bin') === null);
    for (const title of ['记忆口诀', '变式题']) {
      const text = '## ' + title + '（人工补充）\n\n原样保留：A > B。\n';
      A('N4 支持人工标题别名「' + title + '」且不截掉正文', pick(text).join('\n\n') === text.trim());
    }
    A('N5 未声明的多余栏目不会被当成人工保留段', pick(toolOnly + '\n## 随手草稿\n\n不属于保留契约。\n').length === 0);
    A('N6 缺失卡面不会凭空生成增补段', ctx.extraSectionsOf(path.join(tmp, '不存在.md')).length === 0);
    const plainPath = path.join(tmp, '无增补', '错题记录.md');
    fs.mkdirSync(path.dirname(plainPath), { recursive: true });
    save(plainPath, rec, []);
    A('N7 无增补时合并结果与新卡面逐字相同', fs.readFileSync(plainPath, 'utf8') === rec);
    const titled = '## 正确完整过程（旧）\n\n不应接回。\n\n## 记忆口诀\n\n必须保留。\n\n## 转录注（旧）\n\n不应接回。\n';
    A('N8 人工段夹在工具段之间仍只保留人工段', pick(titled).join('\n\n') === '## 记忆口诀\n\n必须保留。');
  } finally {
    if (oldData === undefined) delete process.env.CTB_DATA; else process.env.CTB_DATA = oldData;
    if (path.dirname(tmp) !== parent || !path.basename(tmp).startsWith('gn-extra-sections-') || fs.realpathSync.native(tmp) !== tmp) throw new Error('拒绝清理非本用例临时目录');
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`\nRESULT=${fails ? 'FAIL' : 'PASS'} 断言=${total} 失败=${fails}`);
  process.exitCode = fails ? 1 : 0;
}

runAll().catch(e => { console.error('✖ 合成改卡回归失败：', e.stack || e); process.exitCode = 1; });
