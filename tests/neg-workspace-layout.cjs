#!/usr/bin/env node
/* 合成库、独立本机服务和无头 Edge：双主题、三个视口、全部视图的布局验收。 */
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), net = require('net');
const { spawn } = require('child_process');
const E = require('./_测试环境.cjs');
let total = 0, failed = 0;
const A = (name, ok, data) => { total++; if (!ok) failed++; console.log((ok ? '[OK] ' : '[FAIL] ') + name + (data ? ' ' + JSON.stringify(data) : '')); };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter(Boolean).map(p => path.join(p, 'Microsoft/Edge/Application/msedge.exe')).find(p => fs.existsSync(p));
function port() { return new Promise((resolve, reject) => { const s = net.createServer(); s.on('error', reject); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }
class Cdp {
  constructor(ws) { this.ws = ws; this.seq = 0; this.pending = new Map(); this.errors = []; ws.onmessage = ev => { const r = JSON.parse(ev.data); const p = this.pending.get(r.id); if (p) { this.pending.delete(r.id); clearTimeout(p.timer); r.error ? p.reject(new Error(JSON.stringify(r.error))) : p.resolve(r.result); } else if (r.method === 'Runtime.exceptionThrown') this.errors.push(r.params.exceptionDetails); }; }
  send(method, params = {}) { return new Promise((resolve, reject) => { const id = ++this.seq; const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('CDP 超时：' + method)); }, 20000); this.pending.set(id, { resolve, reject, timer }); this.ws.send(JSON.stringify({ id, method, params })); }); }
  async evaluate(expression) { const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails)); return r.result.value; }
}
(async () => {
  if (!edge) throw new Error('找不到 Edge，无法执行布局验收');
  const srv = await E.startServer();
  const debugPort = await port(), profile = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-layout-profile-'));
  const child = spawn(edge, ['--headless=new', '--edge-skip-compat-layer-relaunch', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=' + debugPort, '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore', windowsHide: true });
  let c;
  try {
    let target;
    const start = Date.now();
    while (!target && Date.now() - start < 20000) { try { target = (await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json()).find(p => p.type === 'page'); } catch { } if (!target) await pause(250); }
    if (!target) throw new Error('Edge 调试端口未就绪');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; }); c = new Cdp(ws);
    await c.send('Runtime.enable'); await c.send('Page.enable');
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: "localStorage.setItem('ctb2.seen','1');localStorage.setItem('ctb2.student',JSON.stringify('全部'));localStorage.removeItem('ctb2.side');" });
    await c.send('Page.navigate', { url: srv.base + '/index.html?ctbPort=' + srv.port });
    let ready = false;
    for (let i = 0; i < 80 && !ready; i++) { ready = await c.evaluate('!!(window.CTB&&CTB.model&&CTB.model.cards.length&&CTB.shell)'); if (!ready) await pause(250); }
    A('合成库界面启动成功', ready); if (!ready) throw new Error('页面未完成启动');
    const records = [];
    for (const width of [1536, 1024, 390]) {
      await c.send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: false });
      for (const theme of ['light', 'dark']) {
        for (const route of ['dash', 'bank', 'review', 'paper', 'pending', 'stats', 'packs', 'ingest']) {
          await c.evaluate(`CTB.shell.applyTheme(${JSON.stringify(theme)}); CTB.shell.route(${JSON.stringify(route)}); true`);
          await pause(80);
          const m = await c.evaluate(`(function(){
            const v=document.getElementById('view'),top=document.getElementById('topbar');
            const outside=[...top.querySelectorAll('button')].filter(x=>x.getClientRects().length&&!x.closest('#stuSeg')).filter(x=>{const r=x.getBoundingClientRect();return r.left<0||r.right>innerWidth+1}).map(x=>x.id);
            const primary=v.querySelector('.btn.primary');
            function luminance(s){const a=s.match(/[\\d.]+/g).slice(0,3).map(Number).map(x=>{x/=255;return x<=.04045?x/12.92:Math.pow((x+.055)/1.055,2.4)});return .2126*a[0]+.7152*a[1]+.0722*a[2]}
            let contrast=null;if(primary){const s=getComputedStyle(primary),a=luminance(s.backgroundColor),b=luminance(s.color);contrast=(Math.max(a,b)+.05)/(Math.min(a,b)+.05)}
            return {width:innerWidth,body:document.documentElement.scrollWidth,outside,error:/视图渲染出错/.test(v.textContent),primary:primary?primary.textContent.trim():null,contrast,search:document.getElementById('btnPalette').tagName,kpis:[...v.querySelectorAll('.kpi')].every(x=>x.tagName==='BUTTON')};
          })()`);
          records.push({ width, theme, route, ...m });
          A(width + ' ' + theme + ' ' + route + ' 无渲染错误和外壳溢出', !m.error && m.body <= width + 1 && !m.outside.length, m.error || m.body > width + 1 || m.outside.length ? m : null);
          if (route === 'dash') {
            A(width + ' ' + theme + ' 首页主按钮可读且概览支持键盘', m.contrast >= 4.5 && m.search === 'BUTTON' && m.kpis, { contrast: m.contrast });
            const shot = await c.send('Page.captureScreenshot', { format: 'png' });
            fs.writeFileSync(path.join(__dirname, 'out', 'workspace-' + width + '-' + theme + '.png'), Buffer.from(shot.data, 'base64'));
          }
        }
      }
    }
    await c.evaluate("CTB.shell.route('review');const n=document.createElement('div');n.id='revisionProbe';n.className='pd-review';n.innerHTML='<div class=rv-card>合成修订卡</div>';document.getElementById('view').appendChild(n);true");
    const minHeight = await c.evaluate("getComputedStyle(document.querySelector('#revisionProbe .rv-card')).minHeight");
    A('待办修订卡不继承复习题卡最小高度', minHeight === '0px' || minHeight === 'auto', { minHeight });
    A('遍历期间没有未捕获页面异常', c.errors.length === 0, c.errors.length ? c.errors : null);
    fs.writeFileSync(path.join(__dirname, 'out', 'workspace-layout.json'), JSON.stringify(records, null, 2) + '\n');
  } finally {
    if (c) c.ws.close();
    child.kill(); await srv.stop();
  }
  console.log('RESULT=' + (failed ? 'FAIL' : 'PASS') + ' 断言=' + total + ' 失败=' + failed);
  process.exitCode = failed ? 1 : 0;
})().catch(err => { console.error(err.stack || err); process.exitCode = 1; });
