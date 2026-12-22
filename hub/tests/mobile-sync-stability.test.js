'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Minimal spec-faithful DOM tree implementation for exercising patchElementHtml / morphChildNodes
// without adding any external npm dependencies.
class MiniNode {
  constructor(nodeType, nodeName) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.parentNode = null;
    this.childNodes = [];
  }
  get firstChild() { return this.childNodes[0] || null; }
  get nextSibling() {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] || null) : null;
  }
  appendChild(child) { return this.insertBefore(child, null); }
  insertBefore(child, ref) {
    if (child.nodeType === 11) {
      const items = [...child.childNodes];
      for (const item of items) this.insertBefore(item, ref);
      return child;
    }
    if (child.parentNode) child.parentNode.removeChild(child);
    if (ref) {
      const idx = this.childNodes.indexOf(ref);
      if (idx >= 0) this.childNodes.splice(idx, 0, child);
      else this.childNodes.push(child);
    } else {
      this.childNodes.push(child);
    }
    child.parentNode = this;
    return child;
  }
  removeChild(child) {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  replaceChild(next, prev) {
    const idx = this.childNodes.indexOf(prev);
    if (idx < 0) return prev;
    if (next.parentNode) next.parentNode.removeChild(next);
    this.childNodes[idx] = next;
    next.parentNode = this;
    prev.parentNode = null;
    return prev;
  }
}

class MiniText extends MiniNode {
  constructor(value) {
    super(3, '#text');
    this.nodeValue = value;
  }
  get textContent() { return this.nodeValue; }
}

class MiniFragment extends MiniNode {
  constructor() { super(11, '#document-fragment'); }
}

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

function decodeEntities(s) {
  return String(s || '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseHtmlInto(parent, html) {
  parent.childNodes = [];
  const stack = [parent];
  const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>|([^<]+)/g;
  let m;
  while ((m = tokenRe.exec(String(html || '')))) {
    const cur = stack[stack.length - 1];
    if (m[1]) {
      const closeTag = m[1].toUpperCase();
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].tagName === closeTag) {
          stack.length = i;
          break;
        }
      }
    } else if (m[2]) {
      const tag = m[2].toLowerCase();
      const el = new MiniElement(tag);
      const attrStr = m[3] || '';
      const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
      let am;
      while ((am = attrRe.exec(attrStr))) {
        const val = am[2] ?? am[3] ?? am[4] ?? '';
        el.setAttribute(am[1], decodeEntities(val));
      }
      cur.appendChild(el);
      if (!m[4] && !VOID_TAGS.has(tag)) stack.push(el);
    } else if (m[5]) {
      cur.appendChild(new MiniText(decodeEntities(m[5])));
    }
  }
}

class MiniElement extends MiniNode {
  constructor(tag) {
    super(1, tag.toUpperCase());
    this.tagName = tag.toUpperCase();
    this._attrs = new Map();
    this.dataset = {};
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this.scrollHeight = 400;
    this.clientHeight = 200;
    this.disabled = false;
    this.open = false;
    this.value = '';
    this.checked = false;
    this.selected = false;
    this._listeners = new Map();
  }
  get id() { return this._attrs.get('id') || ''; }
  get type() { return this._attrs.get('type') || ''; }
  get className() { return this._attrs.get('class') || ''; }
  get classList() {
    const self = this;
    const list = () => (self._attrs.get('class') || '').split(/\s+/).filter(Boolean);
    return {
      contains: cls => list().includes(cls),
      add: cls => {
        const s = new Set(list());
        s.add(cls);
        self.setAttribute('class', Array.from(s).join(' '));
      },
      remove: cls => {
        const s = new Set(list());
        s.delete(cls);
        self.setAttribute('class', Array.from(s).join(' '));
      },
      toggle: (cls, force) => {
        const has = list().includes(cls);
        if (force === true || (force === undefined && !has)) self.classList.add(cls);
        else self.classList.remove(cls);
      }
    };
  }
  get attributes() {
    return Array.from(this._attrs.entries()).map(([name, value]) => ({ name, value }));
  }
  getAttribute(name) { return this._attrs.has(name) ? this._attrs.get(name) : null; }
  hasAttribute(name) { return this._attrs.has(name); }
  setAttribute(name, value) {
    const str = String(value);
    this._attrs.set(name, str);
    if (name === 'open') this.open = true;
    if (name === 'disabled') this.disabled = true;
    if (name === 'value') this.value = str;
    if (name === 'checked') this.checked = true;
    if (name === 'selected') this.selected = true;
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[camel] = str;
    }
  }
  removeAttribute(name) {
    this._attrs.delete(name);
    if (name === 'open') this.open = false;
    if (name === 'disabled') this.disabled = false;
    if (name === 'checked') this.checked = false;
    if (name === 'selected') this.selected = false;
  }
  get textContent() {
    return this.childNodes.map(c => c.textContent || '').join('');
  }
  set textContent(v) {
    this.childNodes = [new MiniText(String(v))];
    this.childNodes[0].parentNode = this;
  }
  get innerHTML() {
    return this.childNodes.map(c => c.nodeType === 3 ? c.nodeValue : c.outerHTML).join('');
  }
  set innerHTML(html) {
    parseHtmlInto(this, html);
    if (this.tagName === 'TEXTAREA') this.value = this.textContent;
  }
  get outerHTML() {
    const tag = this.tagName.toLowerCase();
    const attrs = Array.from(this._attrs.entries()).map(([k, v]) => ` ${k}="${v}"`).join('');
    return `<${tag}${attrs}>${this.innerHTML}</${tag}>`;
  }
  contains(target) {
    let cur = target;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  matches(selector) {
    const parts = selector.trim().split(/\s+/);
    const simple = parts[parts.length - 1];
    if (simple.startsWith('#')) return this.id === simple.slice(1);
    if (simple.startsWith('.')) return this.classList.contains(simple.slice(1));
    const attrM = simple.match(/^([a-zA-Z0-9_-]*)\[([^\]]+)\]$/);
    if (attrM) {
      if (attrM[1] && this.tagName !== attrM[1].toUpperCase()) return false;
      const [k, rawV] = attrM[2].split('=');
      if (rawV === undefined) return this.hasAttribute(k);
      return this.getAttribute(k) === rawV.replace(/^["']|["']$/g, '');
    }
    const tagDot = simple.match(/^([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_-]+)$/);
    if (tagDot) return this.tagName === tagDot[1].toUpperCase() && this.classList.contains(tagDot[2]);
    return this.tagName === simple.toUpperCase();
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = node => {
      for (const ch of node.childNodes) {
        if (ch.nodeType === 1) {
          if (ch.matches(selector)) out.push(ch);
          walk(ch);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
  }
  showModal() { this.open = true; }
  close() {
    this.open = false;
    for (const fn of this._listeners.get('close') || []) fn({ type: 'close', target: this });
  }
  getBoundingClientRect() { return { x: 0, y: 0, left: 0, top: 0, right: 320, bottom: 200, width: 320, height: 200 }; }
}

class MiniTemplate extends MiniElement {
  constructor() {
    super('template');
    this.content = new MiniFragment();
  }
  set innerHTML(html) { parseHtmlInto(this.content, html); }
  get innerHTML() { return this.content.childNodes.map(c => c.nodeType === 3 ? c.nodeValue : c.outerHTML).join(''); }
}

function createRealDomHarness({ cloudBridge = true, boot, detail }) {
  const root = new MiniElement('body');
  const top = new MiniElement('header'); top.setAttribute('id', 'top');
  const view = new MiniElement('main'); view.setAttribute('id', 'view');
  const popup = new MiniElement('dialog'); popup.setAttribute('id', 'popup');
  const notice = new MiniElement('div'); notice.setAttribute('id', 'notice');
  root.appendChild(top); root.appendChild(view); root.appendChild(popup); root.appendChild(notice);

  const docListeners = new Map();
  const winListeners = new Map();
  const timers = new Map();
  const intervals = [];
  let timerId = 0;
  let nowMs = 1_700_000_000_000;
  let fetchCalls = [];
  let currentBoot = boot;
  let currentDetail = detail;

  const doc = {
    hidden: false,
    activeElement: null,
    createElement: tag => tag.toLowerCase() === 'template' ? new MiniTemplate() : new MiniElement(tag),
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
    getElementById: id => root.querySelector('#' + id),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    }
  };

  class MockDate extends Date {
    static now() { return nowMs; }
  }

  const win = {
    __COAGENTS_CLOUD_BRIDGE__: cloudBridge,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    scrollTo() {}
  };

  const ctx = vm.createContext({
    window: win,
    document: doc,
    Date: MockDate,
    HTMLDialogElement: class {},
    ResizeObserver: class { observe() {} disconnect() {} },
    EventSource: class { addEventListener() {} close() {} },
    location: { hash: '', search: '' },
    navigator: {},
    console,
    URL,
    URLSearchParams,
    matchMedia: () => ({ matches: true }),
    setTimeout(fn, ms = 0) {
      const id = ++timerId;
      timers.set(id, { fn, at: nowMs + ms });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    setInterval(fn, ms) {
      intervals.push({ fn, ms });
      return intervals.length;
    },
    requestAnimationFrame(fn) { fn(); return 1; },
    fetch: async url => {
      fetchCalls.push(String(url));
      if (url === '/api/bootstrap') return Response.json(currentBoot);
      return Response.json(currentDetail);
    }
  });

  vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8'), ctx);

  return {
    view,
    top,
    popup,
    doc,
    fetchCalls,
    intervals,
    setBoot(next) { currentBoot = next; },
    setDetail(next) { currentDetail = next; },
    advance(ms) {
      nowMs += ms;
      for (const [id, item] of [...timers.entries()]) {
        if (item.at <= nowMs) {
          timers.delete(id);
          item.fn();
        }
      }
    },
    fireDoc(type, ev = {}) {
      for (const fn of docListeners.get(type) || []) fn({ type, ...ev });
    },
    run: src => vm.runInContext(src, ctx)
  };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test('lobby sync patches existing room cards & SVGs in place without rebuilding untouched nodes', async () => {
  const mkThread = (id, title, status, subtaskTitle) => ({
    id, type: 'single', title, status, agentIds: ['antigravity'],
    preview: subtaskTitle, updatedAt: '2026-12-21T15:00:00.000Z',
    warRoomMeta: { subtaskTitle }
  });

  const h = createRealDomHarness({
    boot: {
      agents: [{ id: 'antigravity', name: 'Antigravity', status: 'running' }],
      threads: [
        mkThread('t-1', '任务一', 'running', '正在扫描代码'),
        mkThread('t-2', '任务二', 'idle', '已完成验收')
      ],
      needsYou: [], projects: []
    },
    detail: {}
  });
  await flush();

  const card1Before = h.view.querySelector('[data-sync-key="room:t-1"]');
  const card2Before = h.view.querySelector('[data-sync-key="room:t-2"]');
  const svg1Before = card1Before.querySelector('svg');
  const svg2Before = card2Before.querySelector('svg');
  assert.ok(card1Before && card2Before && svg1Before && svg2Before);
  assert.ok(svg1Before.getAttribute('data-art-sig'));

  // Background sync updates t-1 progress text and prepends a brand new room t-3
  h.setBoot({
    agents: [{ id: 'antigravity', name: 'Antigravity', status: 'running' }],
    threads: [
      mkThread('t-3', '新任务三', 'running', '刚启动'),
      mkThread('t-1', '任务一', 'running', '正在运行单测'),
      mkThread('t-2', '任务二', 'idle', '已完成验收')
    ],
    needsYou: [], projects: []
  });
  await h.run('fetchBootstrap(true)');
  await flush();

  const card1After = h.view.querySelector('[data-sync-key="room:t-1"]');
  const card2After = h.view.querySelector('[data-sync-key="room:t-2"]');
  const card3After = h.view.querySelector('[data-sync-key="room:t-3"]');
  assert.equal(card1After, card1Before, 'existing room card t-1 must be reused in place');
  assert.equal(card2After, card2Before, 'untouched room card t-2 must be reused in place');
  assert.equal(card1After.querySelector('svg'), svg1Before, 'identical pixel-art SVG must not be recreated');
  assert.equal(card2After.querySelector('svg'), svg2Before, 'untouched pixel-art SVG must not be recreated');
  assert.ok(card3After, 'newly added room card t-3 must be inserted');
  assert.match(card1After.textContent, /正在运行单测/);
});

test('room chat sync preserves DOM nodes, expanded <details> folds, and scroll position while streaming', async () => {
  const baseDetail = {
    id: 'room-chat',
    type: 'single',
    title: '流式对话测试',
    status: 'running',
    agentIds: ['antigravity'],
    messages: [
      { from: 'me', text: '排查抖动问题', time: '23:10' },
      { from: 'antigravity', text: '已定位根因', thinking: '检查 innerHTML 重建', time: '23:11' }
    ],
    liveProgress: { label: '写入修复代码', liveText: '第 1 步完成' }
  };

  const h = createRealDomHarness({
    boot: {
      agents: [{ id: 'antigravity', name: 'Antigravity', status: 'running' }],
      threads: [baseDetail], needsYou: [], projects: []
    },
    detail: baseDetail
  });
  await flush();

  await h.run("enterRoom('room-chat', '', 'chat')");
  await flush();

  const chatEl = h.view.querySelector('#chat-stage-scroll');
  const firstMsg = chatEl.querySelector('[data-sync-key="msg:room-chat:1:antigravity:23:11"]');
  const detailsEl = firstMsg.querySelector('details');
  assert.ok(detailsEl);

  // User expands the thinking <details> and scrolls up to read history (not at bottom)
  detailsEl.setAttribute('open', '');
  chatEl.scrollHeight = 900;
  chatEl.clientHeight = 300;
  chatEl.scrollTop = 120;

  // Live stream updates on background sync
  const nextDetail = {
    ...baseDetail,
    liveProgress: { label: '执行验证', liveText: '第 1 步完成\n第 2 步完成' }
  };
  h.setDetail(nextDetail);
  h.setBoot({
    agents: [{ id: 'antigravity', name: 'Antigravity', status: 'running' }],
    threads: [nextDetail], needsYou: [], projects: []
  });
  await h.run('fetchBootstrap(true)');
  await flush();

  const chatElAfter = h.view.querySelector('#chat-stage-scroll');
  assert.equal(chatElAfter, chatEl, 'chat container node must be reused');
  assert.equal(chatElAfter.querySelector('[data-sync-key="msg:room-chat:1:antigravity:23:11"]'), firstMsg, 'history message node must be reused');
  assert.equal(detailsEl.open, true, 'user-expanded <details> must remain open across sync ticks');
  assert.equal(chatElAfter.scrollTop, 120, 'reading scrollTop away from bottom must never reset');
  assert.match(chatElAfter.textContent, /第 2 步完成/);
});

test('touch scrolling defers background sync renders until gesture settles and inbox drawer patches incrementally', async () => {
  const mkBoot = subtaskTitle => ({
    agents: [{ id: 'antigravity', name: 'Antigravity', status: 'running' }],
    threads: [{
      id: 't-scroll', type: 'single', title: '滚动防抖验证', status: 'running',
      agentIds: ['antigravity'], preview: subtaskTitle, updatedAt: '2026-12-21T15:00:00.000Z',
      warRoomMeta: { subtaskTitle }
    }],
    needsYou: [], projects: []
  });

  const h = createRealDomHarness({ boot: mkBoot('初始文案'), detail: {} });
  await flush();

  // Simulate user touching & dragging on screen (not on a [data-act] button)
  h.fireDoc('touchstart', { target: {} });
  h.fireDoc('touchmove', { target: {} });

  h.setBoot(mkBoot('滑动中推送的新文案'));
  await h.run('fetchBootstrap(true)');
  await flush();
  assert.doesNotMatch(h.view.textContent, /滑动中推送的新文案/, 'background render must defer while finger is dragging');

  // User releases finger and scroll settles
  h.fireDoc('touchend', { target: {} });
  h.advance(350);
  assert.match(h.view.textContent, /滑动中推送的新文案/, 'deferred sync render must flush once touch scroll settles');

  // Open inbox drawer and verify incremental body patch keeps modalbody DOM node & scrollTop
  h.run('openInboxDialog(false)');
  const bodyBefore = h.popup.querySelector('.modalbody');
  assert.ok(bodyBefore);
  bodyBefore.scrollTop = 95;
  h.run('openInboxDialog(true)');
  assert.equal(h.popup.querySelector('.modalbody'), bodyBefore);
  assert.equal(bodyBefore.scrollTop, 95);
});

test('hidden tab pauses polling, visibilitychange resumes sync, and cloud lobby avoids redundant 3s bootstrap polls', async () => {
  const runningThread = {
    id: 't-run', type: 'single', title: '运行中', status: 'running',
    agentIds: ['antigravity'], updatedAt: '2026-12-21T15:00:00.000Z'
  };
  const h = createRealDomHarness({
    cloudBridge: true,
    boot: { agents: [], threads: [runningThread], needsYou: [], projects: [] },
    detail: runningThread
  });
  await flush();
  const initialFetches = h.fetchCalls.length;
  const pollTick = h.intervals[h.intervals.length - 1].fn;

  // In cloud bridge lobby view, parent shell already pushes diffs; 3s interval must NOT spam /api/bootstrap
  h.advance(5000);
  pollTick();
  await flush();
  assert.equal(h.fetchCalls.length, initialFetches, 'cloud lobby must not double-poll /api/bootstrap every 3s');

  // Entering active room: interval refreshes only room detail when visible, never when hidden
  await h.run("enterRoom('t-run', '', 'office')");
  await flush();
  const afterEnter = h.fetchCalls.length;

  h.doc.hidden = true;
  h.advance(4000);
  pollTick();
  await flush();
  assert.equal(h.fetchCalls.length, afterEnter, 'hidden tab must not poll');

  h.doc.hidden = false;
  h.advance(4000);
  pollTick();
  await flush();
  assert.equal(h.fetchCalls.length, afterEnter + 1);
  assert.match(h.fetchCalls[h.fetchCalls.length - 1], /^\/api\/threads\/t-run$/);

  // Returning to foreground via visibilitychange triggers fresh bootstrap sync
  const beforeVisible = h.fetchCalls.length;
  h.fireDoc('visibilitychange');
  await flush();
  assert.ok(h.fetchCalls.length > beforeVisible);
});

test('cloud shell and mobile CSS prevent topbar width jitter, viewport reflow spam, and dvh height jumps', () => {
  const webCssPath = path.join(__dirname, '..', 'web', 'style.css');
  const bundlePath = [
    path.join(__dirname, '..', '..', 'cloud-relay-worker', 'src', 'office-bundle.generated.ts'),
    path.join(__dirname, '..', '..', 'cloud-app', 'client', 'src', 'pages', 'workbench', 'office-bundle.generated.ts')
  ].find(p => fs.existsSync(p));
  assert.ok(bundlePath, 'cloud office bundle must exist');

  const webCss = fs.readFileSync(webCssPath, 'utf8');
  const bundle = fs.readFileSync(bundlePath, 'utf8');

  assert.match(webCss, /\.floor\s*\{[^}]*aspect-ratio:\s*5\s*\/\s*3;/, 'office floor locks 5/3 aspect ratio');
  assert.match(webCss, /\.chat-stage\s*\{[^}]*overflow-anchor:\s*auto;/, 'chat stage enables scroll anchoring');
  assert.match(webCss, /height:\s*clamp\(320px,\s*56svh,\s*520px\)/, 'mobile chat stage uses stable svh height');
  assert.match(bundle, /patchElementHtml/, 'cloud office bundle must include in-place DOM morphing');
});

test('morphChildNodes strictly isolates distinct data-sync-key nodes across approvals, lobby replacement, live-stream, and room switching', async () => {
  const mkDetail = (id, msgText, liveText) => ({
    id,
    type: 'single',
    title: `房间 ${id}`,
    status: 'running',
    agentIds: ['antigravity'],
    messages: [
      { from: 'me', text: '任务', time: '23:10' },
      { from: 'antigravity', text: msgText, thinking: `思考 ${id}`, time: '23:11' }
    ],
    liveProgress: liveText ? { label: '执行中', liveText } : null
  });

  const roomA = mkDetail('room-a', '房间 A 回复', '流式输出 A');
  const roomB = mkDetail('room-b', '房间 B 回复', '');

  const h = createRealDomHarness({
    boot: {
      agents: [{ id: 'antigravity', name: 'Antigravity', status: 'running' }],
      threads: [roomA, roomB],
      needsYou: [],
      projects: []
    },
    detail: roomA
  });
  await flush();

  // 1) Lobby replacement [room:room-a, room:room-b] -> [room:room-c, room:room-b]: only room-b reused
  const nodeA = h.view.querySelector('[data-sync-key="room:room-a"]');
  const nodeB = h.view.querySelector('[data-sync-key="room:room-b"]');
  const roomC = mkDetail('room-c', '房间 C 回复', '');
  h.setBoot({
    agents: [{ id: 'antigravity', name: 'Antigravity', status: 'running' }],
    threads: [roomC, roomB],
    needsYou: [],
    projects: []
  });
  await h.run('fetchBootstrap(true)');
  await flush();
  const nodeC = h.view.querySelector('[data-sync-key="room:room-c"]');
  const nodeBAfter = h.view.querySelector('[data-sync-key="room:room-b"]');
  assert.notEqual(nodeC, nodeA, 'room-c must NOT reuse room-a DOM node');
  assert.equal(nodeBAfter, nodeB, 'room-b must still be reused in place');

  // 2) Distinct answers:* keys must never reuse DOM nodes
  const container = h.doc.createElement('div');
  h.run('void 0'); // ensure ctx alive
  const patch = (html) => {
    const fn = h.run('patchElementHtml');
    fn(container, html);
  };
  patch('<div class="answers" data-sync-key="answers:req-1"><button>允许1</button></div>');
  const ans1 = container.querySelector('[data-sync-key="answers:req-1"]');
  patch('<div class="answers" data-sync-key="answers:req-2"><button>允许2</button></div>');
  const ans2 = container.querySelector('[data-sync-key="answers:req-2"]');
  assert.notEqual(ans2, ans1, 'answers:req-2 must NOT reuse answers:req-1 DOM node');

  // 3) live-stream replaced by a finalized msg:* node must NOT reuse live-stream DOM node
  patch('<div data-sync-key="live-stream"><details data-sync-key="live-think" open><summary>思考</summary></details></div>');
  const liveNode = container.querySelector('[data-sync-key="live-stream"]');
  patch('<div data-sync-key="msg:room-a:2:antigravity:23:12"><details data-sync-key="think"><summary>思考</summary></details></div>');
  const msgNode = container.querySelector('[data-sync-key="msg:room-a:2:antigravity:23:12"]');
  assert.notEqual(msgNode, liveNode, 'finalized msg node must NOT reuse live-stream node');
  assert.equal(msgNode.querySelector('details').open, false, 'live-think open state must not leak into finalized msg');

  // 4) Switching between two rooms in chat mode must NOT leak <details open> or scrollTop
  h.setBoot({
    agents: [{ id: 'antigravity', name: 'Antigravity', status: 'running' }],
    threads: [roomA, roomB],
    needsYou: [],
    projects: []
  });
  h.setDetail(roomA);
  await h.run("enterRoom('room-a', '', 'chat')");
  await flush();
  const chatA = h.view.querySelector('#chat-stage-scroll');
  const detailsA = chatA.querySelector('details');
  detailsA.setAttribute('open', '');
  chatA.scrollTop = 180;

  h.setDetail(roomB);
  await h.run("enterRoom('room-b', '', 'chat')");
  await flush();
  const chatB = h.view.querySelector('#chat-stage-scroll');
  const detailsB = chatB.querySelector('details');
  assert.notEqual(chatB, chatA, 'switching rooms must create a fresh chat container for room-b');
  assert.equal(detailsB.open, false, 'room-a expanded <details> must NOT leak into room-b');
  assert.notEqual(chatB.scrollTop, 180, 'room-a scrollTop must NOT leak into room-b');
});
