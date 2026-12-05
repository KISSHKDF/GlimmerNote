#!/usr/bin/env node
'use strict';
/* 真子进程验证测试默认选库、父子进程同源与临时目录清理归属。 */
const fs = require('fs'), path = require('path'), os = require('os');
const { spawnSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const helper = path.join(__dirname, '_测试环境.cjs');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-env-isolation-'));
let total = 0, failed = 0;
const A = (name, ok, detail = '') => { total++; if (!ok) failed++; console.log((ok ? '[OK] ' : '[FAIL] ') + name + (detail ? ' → ' + detail : '')); };
const marker = 'GN_ENV_REPORT=';
const cleanEnv = () => {
  const e = { ...process.env, GLIMMERNOTE_PROD: path.join(base, 'prod') };
  delete e.CTB_TEST_LIB; delete e.CTB_DATA;
  return e;
};
function run(extra = {}, mutant = false) {
  const script = `
    const fs=require('fs'),path=require('path'),cp=require('child_process');
    const helper=${JSON.stringify(helper)};
    let E;
    if (${mutant}) {
      const Module=require('module'),m=new Module(helper,module);
      m.filename=helper;m.paths=module.paths;
      const src=fs.readFileSync(helper,'utf8');
      const anchor='process.env.CTB_TEST_LIB = m;';
      if(src.split(anchor).length!==3)throw Error('物化同步变异锚点不唯一');
      m._compile(src.split(anchor).join('/* 阴性：不向子进程同步物化路径 */'),helper);E=m.exports;
    } else E=require(helper);
    const child=cp.spawnSync(process.execPath,['-e',
      'const E=require('+JSON.stringify(helper)+');console.log('+JSON.stringify(${JSON.stringify(marker)})+'+JSON.stringify({lib:E.LIB,data:process.env.CTB_DATA,owned:E.isProcessOwnedFixture()}))'],
      {encoding:'utf8',env:process.env});
    if(child.status!==0)throw Error(child.stderr||child.stdout);
    const line=child.stdout.split(/\\r?\\n/).find(x=>x.startsWith(${JSON.stringify(marker)}));
    const c=JSON.parse(line.slice(${marker.length}));
    const man=JSON.parse(fs.readFileSync(path.join(E.LIB,'_影像清单.json'),'utf8'));
    const image=Object.keys(man.files)[0];
    console.log(${JSON.stringify(marker)}+JSON.stringify({lib:E.LIB,data:process.env.CTB_DATA,source:E.LIB_SOURCE,
      owned:E.isProcessOwnedFixture(),existsAfterChild:fs.existsSync(E.LIB),png:fs.readFileSync(path.join(E.LIB,image))[0]===137,child:c}));
  `;
  const r = spawnSync(process.execPath, ['-e', script], { cwd: ROOT, env: { ...cleanEnv(), ...extra }, encoding: 'utf8', timeout: 30000 });
  if (r.error) throw r.error;
  A('环境子进程正常退出', r.status === 0, String(r.stderr || '').slice(0, 180));
  const line = String(r.stdout || '').split(/\r?\n/).find(x => x.startsWith(marker));
  if (!line) throw new Error('缺环境回执：' + r.stdout + r.stderr);
  return JSON.parse(line.slice(marker.length));
}
try {
  const prodData = path.join(base, 'prod', '数据');
  fs.mkdirSync(prodData, { recursive: true });
  const sentinel = '{"sentinel":"用户库哨兵，不应作为测试输入"}\n';
  fs.writeFileSync(path.join(prodData, '_状态.json'), sentinel);
  for (const extra of [{}, { CTB_TEST_LIB: path.join(ROOT, 'fixtures', '库-形状') }]) {
    const r = run(extra);
    A('默认或显式fixture均选择临时合成数据', r.lib.startsWith(path.join(os.tmpdir(), 'gn-synthlib-')) && r.lib !== prodData, r.source);
    A('物化出的PNG确实存在', r.png === true);
    A('父进程CTB_DATA与实际测试库一致', r.data === r.lib);
    A('子进程复用同一测试库和工具库根', r.child.lib === r.lib && r.child.data === r.lib);
    A('只有物化者拥有清理权', r.owned === true && r.child.owned === false);
    A('子进程退出不删除父进程的库', r.existsAfterChild === true);
    A('物化者退出后清理自身库', !fs.existsSync(r.lib));
  }
  const explicit = require('./_合成库.cjs').materialize();
  try {
    const r = run({ CTB_TEST_LIB: explicit });
    A('显式临时合成库原路径被尊重', r.lib === explicit && r.child.lib === explicit);
    A('使用者不取得外部库清理权', r.owned === false && r.child.owned === false && fs.existsSync(explicit));
  } finally {
    if (!path.resolve(explicit).startsWith(path.join(os.tmpdir(), 'gn-synthlib-'))) throw new Error('拒绝清理意外路径');
    fs.rmSync(explicit, { recursive: true, force: true });
  }
  const bad = spawnSync(process.execPath, ['-e', 'require(' + JSON.stringify(helper) + ')'], {
    cwd: ROOT, encoding: 'utf8', env: { ...cleanEnv(), CTB_TEST_LIB: path.join(base, 'missing') }, timeout: 10000,
  });
  A('显式坏路径响亮失败而非回落', bad.status !== 0 && /CTB_TEST_LIB.*不存在/.test(bad.stderr));
  const negative = run({ CTB_TEST_LIB: path.join(ROOT, 'fixtures', '库-形状') }, true);
  A('阴性：移除路径同步会使父子库分叉', negative.lib !== negative.child.lib);
  A('阴性：分叉子库退出已清理，父库仍由父清理', negative.child.owned && negative.existsAfterChild && !fs.existsSync(negative.child.lib) && !fs.existsSync(negative.lib));
  A('运行区哨兵逐字未变', fs.readFileSync(path.join(prodData, '_状态.json'), 'utf8') === sentinel);
  const fixture = require('./_合成库.cjs').fixtureLibDir();
  const manifest = JSON.parse(fs.readFileSync(path.join(fixture, '_影像清单.json'), 'utf8'));
  A('仓库fixtures仍存在且清单内PNG均未写回', Object.keys(manifest.files).length > 0 && Object.keys(manifest.files).every(rel => !fs.existsSync(path.join(fixture, rel))));
  for (const target of [fixture, prodData]) {
    let rejected = false;
    try { require('./_合成库.cjs').prepareDesktopLibrary(target); } catch (e) { rejected = /只允许当前临时目录/.test(e.message); }
    A('桌面合成前置拒绝仓库夹具或运行区目标', rejected);
  }
} catch (e) { A('环境隔离测试完整执行', false, e.stack || String(e)); }
finally {
  if (path.resolve(base).startsWith(path.join(os.tmpdir(), 'gn-env-isolation-'))) fs.rmSync(base, { recursive: true, force: true });
  A('测试哨兵与临时目录已清理', !fs.existsSync(base));
}
console.log(`RESULT=${failed ? 'FAIL' : 'PASS'} 断言=${total} 失败=${failed}`);
process.exitCode = failed ? 1 : 0;
