#!/usr/bin/env node
/* 搜索面板真实 shell 的内存行为回归；不启动浏览器、不读写用户库、不生成产物。
 * CSS 部分只核对源码契约与令牌对比度，不冒充浏览器布局验收。 */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const shell = read('src/app/js/shell.js'), css = read('src/app/css/app.css');
const tokens = read('src/app/css/tokens.css'), html = read('src/app/index.html');
let total = 0, failed = 0;
function A(name, ok) { total++; if (!ok) failed++; console.log((ok ? '[OK] ' : '[FAIL] ') + name); }
const decode = s => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/* 只模拟本测试所需的 DOM 原语；所有事件处理和路由调用均来自未裁剪的 shell.js。 */
function harness() {
  const nodes = new Map(), handlers = {}, store = new Map();
  let doc;
  class Node {
    constructor(id, tag = 'DIV') {
      this.id = id || ''; this.tagName = tag; this.attrs = {}; this.dataset = {}; this.children = [];
      this.parent = null; this.hidden = false; this.inert = false; this.disabled = false; this.isConnected = true;
      this._html = ''; this.textContent = ''; this.value = ''; this.style = { setProperty() {} };
      const classes = new Set();
      this.classList = { add: x => classes.add(x), remove: x => classes.delete(x), contains: x => classes.has(x), toggle: (x, on) => on ? classes.add(x) : classes.delete(x) };
      if (id) nodes.set(id, this);
    }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'class') String(v).split(/\s+/).forEach(x => this.classList.add(x)); if (k.startsWith('data-')) this.dataset[k.slice(5)] = String(v); }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    removeAttribute(k) { delete this.attrs[k]; }
    focus() { for (let p = this; p; p = p.parent) if (p.inert) return; doc.activeElement = this; }
    click() { if (!this.disabled && this.onclick) this.onclick({ target: this }); }
    getClientRects() { return this.hidden ? [] : [{}]; }
    scrollIntoView() { this.scrolled = true; }
    contains(el) { for (let p = el; p; p = p.parent) if (p === this) return true; return false; }
    closest() { for (let p = this; p; p = p.parent) if (['topbar', 'sidebar', 'view'].includes(p.id)) return p; return null; }
    appendChild(el) { el.parent = this; this.children.push(el); return el; }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(x => x !== this); this.isConnected = false; }
    querySelectorAll(selector) {
      const candidates = this.children;
      if (this.id === 'paletteDialog') return candidates.filter(x => /BUTTON|INPUT/.test(x.tagName) && !x.disabled);
      return candidates.filter(el => selector.split(',').some(part => {
        if (/^\w+$/.test(part.trim())) return el.tagName === part.trim().toUpperCase();
        if (part === '.nav-badge') return el.classList.contains('nav-badge');
        if (part.includes('.p-item') && !el.classList.contains('p-item')) return false;
        if (part.includes('.on') && !el.classList.contains('on')) return false;
        for (const attr of ['data-i', 'data-card']) if (part.includes('[' + attr + ']') && !el.hasAttribute(attr)) return false;
        return part.includes('.p-item');
      }));
    }
    querySelector(s) { return this.querySelectorAll(s)[0] || null; }
    set innerHTML(value) {
      this._html = String(value);
      for (const child of this.children) { child.isConnected = false; if (doc.activeElement === child) doc.activeElement = doc.body; }
      this.children = [];
      if (this.id === 'paletteList') {
        const re = /<div class="(p-item[^"]*)"([^>]*)>([\s\S]*?)<\/div>/g;
        let match;
        while ((match = re.exec(this._html))) {
          const el = new Node();
          match[1].split(/\s+/).forEach(c => el.classList.add(c));
          for (const a of match[2].matchAll(/([\w-]+)=(?:"([^"]*)"|'([^']*)')/g)) el.setAttribute(a[1], decode(a[2] || a[3]));
          el.textContent = decode(match[3].replace(/<[^>]*>/g, ''));
          this.appendChild(el);
        }
      } else if (['topbar', 'sidebar', 'view'].includes(this.id)) {
        for (const m of this._html.matchAll(/<(button|input|select|textarea)\b([^>]*)>/g)) {
          const id = /\bid="([^"]*)"/.exec(m[2]);
          const el = new Node(id && id[1], m[1].toUpperCase());
          for (const a of m[2].matchAll(/([\w-]+)=(?:"([^"]*)"|'([^']*)')/g)) el.setAttribute(a[1], decode(a[2] || a[3]));
          this.appendChild(el);
        }
      }
    }
    get innerHTML() { return this._html; }
  }
  doc = {
    body: new Node('body', 'BODY'), documentElement: new Node('html', 'HTML'),
    addEventListener: (name, fn) => { (handlers[name] || (handlers[name] = [])).push(fn); },
    removeEventListener() {}, querySelectorAll: selector => selector === '#sidebar .nav-item[data-r]' ? nodes.get('sidebar').children.filter(x => x.hasAttribute('data-r')) : [], querySelector: () => null,
    createElement: tag => new Node('', tag.toUpperCase()),
  };
  doc.documentElement.dataset = {};
  doc.activeElement = doc.body;
  ['app', 'sidebar', 'maincol', 'topbar', 'view', 'statusbar', 'drawerWrap', 'drawer', 'paletteWrap', 'paletteDialog', 'paletteInput', 'paletteList', 'paletteStatus', 'paletteMask', 'paletteClose', 'lightbox', 'dataHealthBanner', 'sideFoot', 'tbSub', 'btnPalette', 'btnTheme', 'btnRefresh', 'btnHelp', 'btnNewStu', 'btnSide'].forEach(id => new Node(id, /^btn|paletteClose/.test(id) ? 'BUTTON' : id === 'paletteInput' ? 'INPUT' : 'DIV'));
  const get = id => nodes.get(id);
  ['sidebar', 'maincol', 'drawerWrap', 'paletteWrap', 'lightbox'].forEach(id => get('app').appendChild(get(id)));
  ['topbar', 'view', 'statusbar'].forEach(id => get('maincol').appendChild(get(id)));
  ['paletteClose', 'paletteInput'].forEach(id => get('paletteDialog').appendChild(get(id)));
  get('paletteWrap').appendChild(get('paletteDialog'));
  ['paletteWrap', 'drawerWrap', 'lightbox'].forEach(id => { get(id).hidden = true; });
  get('topbar').appendChild(get('btnPalette'));
  const routes = [];
  const CTB = { util: { $id: get, esc, h: (tag, props) => { const el = new Node('', tag.toUpperCase()); Object.entries(props).forEach(([k, v]) => el.setAttribute(k, v)); return el; }, fuzzy: (q, text) => text.includes(q) ? 0 : -1, sjColor: () => 'var(--brand)', lsSet: (k, v) => store.set(k, v), lsGet: (k, v) => store.has(k) ? store.get(k) : v }, host: { mode: 'offline' }, model: {
    students: () => ['合成学生'], student: () => '全部', reviewPool: () => ({ due: [] }), basketCount: () => CTB.model._basketN || 0,
    pendingInScope: () => [], healthBad: () => [], healthText: () => '', inBookCount: () => 0, cardsOf: () => [], state: {},
    search: q => q === '合成题' ? [{ key: '合成学生|A0001', kid: '合成学生', subject: '数学', card: { id: 'A0001', question: '合成题 <script>不可执行</script>' } }] : [],
  }, views: { dash: { sub: () => '已选 ' + (CTB.model._basketN || 0) + ' 题', render: el => { el.innerHTML = '<button id="viewProbe">内容</button>'; } } } };
  const context = { CTB, document: doc, console, setTimeout, clearTimeout, URL, location: { href: 'file:///demo/index.html', hash: '' }, history: { replaceState() {} }, matchMedia: () => ({ matches: false }) };
  context.window = { addEventListener() {} };
  vm.runInNewContext(shell, context, { filename: 'shell.js' });
  const S = CTB.shell;
  const realRoute = S.route;
  S.route = (id, param) => routes.push({ id, param });
  function key(key, options) {
    const event = Object.assign({ key, target: doc.activeElement, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } }, options);
    if (event.target.onkeydown) event.target.onkeydown(event);
    if (!event.stopped) for (const fn of handlers.keydown || []) fn(event);
    return event;
  }
  return { S, get, doc, routes, key, realRoute, CTB };
}

const H = harness(), { S, get, doc, key } = H;
get('btnPalette').focus();
get('lightbox').inert = true;
S.palette();
A('搜索打开后输入框获得焦点', doc.activeElement === get('paletteInput'));
A('模态搜索让后台内容不可交互', get('sidebar').inert === true && get('maincol').inert === true);
A('打开搜索不把搜索面板本身设为 inert', get('paletteWrap').inert === false);
A('combobox 展开状态与当前选项同步', get('paletteInput').getAttribute('aria-expanded') === 'true' && /^paletteOption\d+$/.test(get('paletteInput').getAttribute('aria-activedescendant')));
const options = get('paletteList').querySelectorAll('.p-item[data-i],.p-item[data-card]');
A('搜索结果每项都有 option 角色且仅首项选中', options.every(x => x.getAttribute('role') === 'option') && options.filter(x => x.getAttribute('aria-selected') === 'true').length === 1);
key('ArrowDown');
A('方向键同步视觉、ARIA 和滚动目标', options[1].classList.contains('on') && options[1].getAttribute('aria-selected') === 'true' && get('paletteInput').getAttribute('aria-activedescendant') === options[1].id && options[1].scrolled === true);
key('Tab');
A('搜索末端 Tab 回到关闭按钮', doc.activeElement === get('paletteClose'));
key('Tab', { shiftKey: true });
A('搜索首端 Shift Tab 回到输入框', doc.activeElement === get('paletteInput'));
const escaped = key('Escape');
A('Esc 关闭搜索且恢复触发按钮焦点', get('paletteWrap').hidden && doc.activeElement === get('btnPalette'));
A('Esc 停止传播，不继续关闭后台抽屉', escaped.stopped === true);
A('关闭恢复后台原有 inert 状态', get('maincol').inert === false && get('lightbox').inert === true);
A('关闭时清掉 combobox 的展开和活动项状态', get('paletteInput').getAttribute('aria-expanded') === 'false' && !get('paletteInput').hasAttribute('aria-activedescendant'));

S.palette('>肯定没有的功能');
A('零结果不保留悬空活动项，且有明确状态文字', !get('paletteInput').hasAttribute('aria-activedescendant') && get('paletteStatus').textContent === '没有匹配结果');
key('ArrowDown'); key('Enter');
A('零结果方向键或回车不会触发命令', H.routes.length === 0);
key('Escape');
S.palette('>题库浏览');
key('Enter', { isComposing: true });
A('中文输入法确认候选时不提前执行命令', H.routes.length === 0 && !get('paletteWrap').hidden);
key('Enter');
A('回车执行匹配导航并退出模态', H.routes.length === 1 && H.routes[0].id === 'bank' && get('paletteWrap').hidden && get('maincol').inert === false);
S.palette('合成题');
const result = get('paletteList').querySelector('.p-item[data-card]');
A('题干中的标记转义后作为文本显示', !!result && get('paletteList').innerHTML.includes('&lt;script&gt;') && !get('paletteList').innerHTML.includes('<script>'));
key('Enter');
A('题目结果导航带准确的学生卡片键', H.routes[1].id === 'bank' && H.routes[1].param.openKey === '合成学生|A0001');
S.palette(); get('paletteMask').click();
A('点击遮罩也恢复触发点与非模态内容', get('paletteWrap').hidden && doc.activeElement === get('btnPalette') && get('maincol').inert === false);
S.palette(); get('paletteClose').click();
A('显式关闭按钮支持取消搜索', get('paletteWrap').hidden && doc.activeElement === get('btnPalette'));
get('lightbox').hidden = false;
S.palette(); get('paletteClose').focus(); key('Escape');
A('叠在看图层上的搜索优先响应 Esc，不关闭底层看图', get('paletteWrap').hidden && !get('lightbox').hidden);
get('lightbox').hidden = true;

S.applyTheme('dark');
A('深色主题按钮说清下一次动作及当前状态', get('btnTheme').getAttribute('aria-pressed') === 'true' && get('btnTheme').getAttribute('aria-label') === '切换到浅色主题');
S.applyTheme('light');
A('浅色主题按钮说清下一次动作及当前状态', get('btnTheme').getAttribute('aria-pressed') === 'false' && get('btnTheme').getAttribute('aria-label') === '切换到深色主题');
S.render();
get('btnTheme').focus();
S.render();
A('同页重绘后焦点返回替换后的同一控件', doc.activeElement === get('btnTheme') && doc.activeElement.isConnected);
A('渲染出的导航沿用已授权的动作术语', get('sidebar').innerHTML.includes('开始复习') && get('sidebar').innerHTML.includes('组卷打印'));
get('btnPalette').focus(); S.palette();
S.render();
S.closePalette();
A('搜索期间后台重绘后仍可返回新版触发按钮', doc.activeElement === get('btnPalette') && doc.activeElement.isConnected);
const viewBefore = get('view').innerHTML, focusBefore = doc.activeElement;
H.CTB.model._basketN = 3;
S.refreshNavSummary();
const paperNav = get('sidebar').children.find(x => x.dataset.r === 'paper');
A('页内选择后轻量更新侧栏已选数量', paperNav.querySelector('.nav-badge').textContent === '3' && paperNav.getAttribute('aria-label').includes('已选 3 题'));
A('页内选择后同步状态条与顶栏副标题', get('statusbar').innerHTML.includes('已选入试卷') && get('statusbar').innerHTML.includes('>3</b> 题') && get('tbSub').textContent === '已选 3 题');
H.CTB.model._basketN = 1;
S.refreshNavSummary();
A('选择数量减少时复用原徽章并更新', paperNav.querySelectorAll('.nav-badge').length === 1 && paperNav.querySelector('.nav-badge').textContent === '1');
H.CTB.model._basketN = 0;
S.refreshNavSummary();
A('清空已选题后删除角标且保持明确可访问名称', !paperNav.querySelector('.nav-badge') && paperNav.getAttribute('aria-label').includes('已选 0 题'));
A('清空选择后同步移除状态条数量并刷新副标题', !get('statusbar').innerHTML.includes('已选入试卷') && get('tbSub').textContent === '已选 0 题');
A('轻量摘要刷新不重建视图或移动焦点', get('view').innerHTML === viewBefore && doc.activeElement === focusBefore);

const inputRule = /input\[type=number\],input\[type=text\],input\[type=date\],select,textarea\s*\{([^}]+)\}/.exec(css);
A('输入控件不覆盖全局 focus-visible 的 outline', !!inputRule && !/outline\s*:\s*(none|0)\b/.test(inputRule[1]) && /input:focus-visible[^}]*outline:2px solid var\(--focus\)/.test(tokens));
A('搜索面板具有显式标题、对话框和结果列表语义', /id="paletteDialog"[^>]*role="dialog"[^>]*aria-labelledby="paletteTitle"/.test(html) && /id="paletteTitle" for="paletteInput"/.test(html) && /id="paletteList"[^>]*role="listbox"/.test(html));
A('搜索仍遵守脚本 CSP 且没有内联事件处理器', /script-src 'self' file:;/.test(html) && !/\son\w+\s*=/.test(html));
A('已选题操作条明确避开固定状态条', /\.selection-summary\{[^}]*position:sticky;bottom:calc\(var\(--status-h\)/.test(css));
A('组卷双栏明确在中窄窗口折为单栏', /\.paper-layout\{[^}]*grid-template-columns:minmax\(260px,320px\) minmax\(0,1fr\)/.test(css) && /max-width:1100px[\s\S]*?\.paper-layout\{grid-template-columns:minmax\(0,1fr\)\}/.test(css));
A('窄窗保持44px图标操作目标而非缩成30px', /#topbar \.iconbtn,#topbar \.search\{width:var\(--control-h\);height:var\(--control-h\)/.test(css) && /--control-h:2\.75rem/.test(tokens));
A('搜索面板层级高于看图层，避免模态输入藏在底下', Number(/\.palette-wrap\{[^}]*z-index:(\d+)/.exec(css)[1]) > Number(/\.lightbox\{[^}]*z-index:(\d+)/.exec(css)[1]));

function definitions(block) { return Object.fromEntries([...block.matchAll(/--([\w-]+):([^;]+);/g)].map(m => [m[1], m[2].trim()])); }
function luminance(hex) {
  const a = hex.slice(1).match(/../g).map(n => parseInt(n, 16) / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  return .2126 * a[0] + .7152 * a[1] + .0722 * a[2];
}
function contrast(a, b) { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); }
const light = definitions(/:root\{([\s\S]*?)\n\}/.exec(tokens)[1]);
const dark = Object.assign({}, light, definitions(/html\[data-theme="dark"\]\{([\s\S]*?)\n\}/.exec(tokens)[1]));
for (const [theme, defs] of [['浅色', light], ['深色', dark]]) {
  for (const bg of ['bg', 'surface', 'surface2', 'surface3']) A(theme + '辅助说明在' + bg + '上的令牌对比度达到4.5', contrast(defs.text3, defs[bg]) >= 4.5);
  A(theme + '主按钮文字令牌对比度达到4.5', contrast(defs['action-text'].length === 4 ? '#ffffff' : defs['action-text'], defs.action) >= 4.5);
}
console.log('RESULT=' + (failed ? 'FAIL' : 'PASS') + ' 断言=' + total + ' 失败=' + failed);
process.exitCode = failed ? 1 : 0;
