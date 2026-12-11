#!/usr/bin/env node
/**
 * 体检汇总回归：空的定位编号数组应通过，真实缺口和坏响应不能报绿；
 * 红框覆盖率只数在册且有整页的卡，孤儿/无整页的框不能抵消欠账。
 * 用临时合成库执行完整体检正文，仅注入兄弟工具的响应与 git 只读收据。
 * 不加载 _测试环境.cjs，不读取或依赖本机用户库。
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const SOURCE = path.resolve(__dirname, '..', 'src', 'tools', '_体检.mjs');
const body = fs.readFileSync(SOURCE, 'utf8').replace(/^import .*$/gm, '');
const tmpParent = fs.realpathSync.native(os.tmpdir());
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(tmpParent, 'gn-hc-summary-')));
const lib = path.join(tmp, 'lib');
const tools = path.join(tmp, 'app', 'tools');
fs.mkdirSync(path.join(lib, '学生A'), { recursive: true });
fs.mkdirSync(tools, { recursive: true });
const put = (name, value) => fs.writeFileSync(path.join(lib, name), JSON.stringify(value), 'utf8');
put('学生A/_索引.json', { student: '学生A', items: [{ id: 'M0001' }, { id: 'M0002' }, { id: 'M0003' }] });
put('_组卷台账.json', { batches: [{}] });
put('_盲解双路.json', { lanes: {} });
put('_状态.json', { dataHealth: { pending: 'ok' } });
fs.writeFileSync(path.join(lib, '首页.html'), '<!doctype html><title>fixture</title>', 'utf8');

let asserts = 0, fails = 0;
const A = (name, ok, detail = '') => {
  asserts++;
  console.log(`${ok ? '[OK]  ' : '[FAIL]'} ${name}${detail ? ' → ' + detail : ''}`);
  if (!ok) fails++;
};
const blankPending = () => ({ open: 0, noQref: [], noBox: [], byAsk: {} });
const ledger = () => ({ cards: {
  '学生A|M0001': { page: 'page.jpg', box: [0, 0, 0.2, 0.2] },
  '学生A|M0002': { page: 'page.jpg' },
  '学生A|M0003': { page: null, box: [0, 0, 0.2, 0.2] },
  '学生A|M9998': { page: null, box: [0, 0, 0.2, 0.2] },
  '学生A|M9999': { page: 'orphan.jpg', box: [0, 0, 0.2, 0.2] },
} });
put('_原卷台账.json', ledger());

function snapshot() {
  const rows = [];
  function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const fp = path.join(dir, e.name);
      if (e.isDirectory()) walk(fp);
      else rows.push([path.relative(lib, fp), crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex')]);
    }
  }
  walk(lib);
  return JSON.stringify(rows.sort((a, b) => a[0].localeCompare(b[0])));
}

/* 执行的就是生产 CLI 正文；替换 ESM import 以注入可控的 I/O，不重写汇总判据。 */
function run(pending, raw = false) {
  const out = [];
  const EXIT = {};
  let code = null;
  const spawnSync = (_exe, args) => {
    const file = path.basename(args[0]);
    let result = {};
    if (file === '_待确认.mjs' && args[1] === '门禁') {
      return { status: 0, stdout: raw ? pending : JSON.stringify(pending), stderr: '' };
    }
    if (file === '_盲解复核.mjs') result = { cards: { '学生A|M0001': '有效' } };
    if (file === '_闭环稽核.mjs') result = { summary: { total: 0, green: 0, red: 0, blocked: 0 } };
    return { status: 0, stdout: JSON.stringify(result), stderr: '' };
  };
  try {
    vm.runInNewContext(body, {
      fs, path, spawnSync,
      execFileSync: (_exe, args) => args.includes('log') ? 'fixture data: snapshot' : '',
      readJsonStrict: f => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')),
      libraryRoot: () => lib,
      toolPath: name => path.join(tools, name),
      TOOL_DIR: tools,
      APP_ROOT: path.dirname(tools),
      process: {
        argv: [process.execPath, SOURCE, '--json'], execPath: process.execPath, env: { CTB_DATA: lib },
        exit: n => { code = n; throw EXIT; },
      },
      console: { log: text => out.push(String(text)) },
    }, { filename: SOURCE, timeout: 10000 });
  } catch (err) { if (err !== EXIT) throw err; }
  if (code === null) throw new Error('体检没有走到统一退出点');
  return { code, report: JSON.parse(out.join('\n')) };
}
const item = (r, name) => r.report.progress.find(p => p.name === name);

try {
  const before = snapshot();
  const empty = run(blankPending());
  A('空编号数组：待办题号/红框通过', item(empty, '待办题号/红框齐备')?.ok === true);
  A('空编号数组：明确显示两个零', item(empty, '待办题号/红框齐备')?.detail === '缺题号 0 / 缺红框 0');
  A('未确认数为0：台账清空通过', item(empty, '待确认台账清空')?.ok === true);
  const coverage = item(empty, '红框覆盖率（在册卡）');
  A('孤儿和无整页的框不抵消在册欠账', coverage?.ok === false && coverage.detail === '整页 2 张 / 有红框 1 张 / 待补 1 张');
  A('红框名称不带固定历史数字', !empty.report.progress.some(p => /111/.test(p.name)));
  A('只有进度欠账不改变硬门禁退出码', empty.code === 0 && empty.report.hardBad === 0 && empty.report.progressBad === 1);

  const gap = run({ open: 2, noQref: ['T001'], noBox: ['T002'], byAsk: {} });
  A('有定位缺口：保留未通过', item(gap, '待办题号/红框齐备')?.ok === false);
  A('有定位缺口：按数组长度报数量', item(gap, '待办题号/红框齐备')?.detail === '缺题号 1 / 缺红框 1');
  A('有未确认条目：台账清空不通过', item(gap, '待确认台账清空')?.ok === false);

  const malformed = [
    ['缺少noQref', { open: 0, noBox: [] }],
    ['缺少noBox', { open: 0, noQref: [] }],
    ['数字冒充数组', { open: 0, noQref: 0, noBox: 0 }],
    ['null冒充数组', { open: 0, noQref: null, noBox: null }],
    ['对象冒充数组', { open: 0, noQref: {}, noBox: [] }],
    ['编号不是字符串', { open: 0, noQref: [1], noBox: [] }],
    ['空编号', { open: 0, noQref: [], noBox: [''] }],
  ];
  for (const [name, value] of malformed) {
    const p = item(run(value), '待办题号/红框齐备');
    A(`${name}：显式报形状异常`, p?.ok === false && /形状异常/.test(p.detail));
  }
  for (const [name, value] of [['缺少open', undefined], ['字符串open', '0'], ['负数open', -1]]) {
    const p = blankPending();
    if (value === undefined) delete p.open; else p.open = value;
    const result = item(run(p), '待确认台账清空');
    A(`${name}：不能假报清空`, result?.ok === false && /形状异常/.test(result.detail));
  }
  for (const [name, value] of [['空输出', ''], ['损坏JSON', '{'], ['null响应', 'null']]) {
    const broken = run(value, true);
    A(`${name}：定位进度项仍在且未通过`, item(broken, '待办题号/红框齐备')?.ok === false);
    A(`${name}：清空进度项仍在且未通过`, item(broken, '待确认台账清空')?.ok === false);
  }

  const completeLedger = ledger();
  completeLedger.cards['学生A|M0002'].box = [0, 0, 0.2, 0.2];
  put('_原卷台账.json', completeLedger);
  const complete = item(run(blankPending()), '红框覆盖率（在册卡）');
  A('补齐在册框后通过，仍不计孤儿', complete?.ok === true && complete.detail === '整页 2 张 / 有红框 2 张 / 待补 0 张');
  put('_原卷台账.json', ledger());
  A('全部体检执行保持合成库字节不变', snapshot() === before);
} finally {
  /* 删除前核实它仍是本用例在系统临时目录亲自分配的绝对路径。 */
  if (path.dirname(tmp) !== tmpParent || !path.basename(tmp).startsWith('gn-hc-summary-') || fs.realpathSync.native(tmp) !== tmp) {
    throw new Error('拒绝清理非本用例临时目录');
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`\nRESULT=${fails ? 'FAIL' : 'PASS'} 断言=${asserts} 失败=${fails}`);
process.exit(fails ? 1 : 0);
