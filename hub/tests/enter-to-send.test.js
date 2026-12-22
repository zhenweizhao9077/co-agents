'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const LOCAL_APP_PATH = path.join(__dirname, '..', 'web', 'app.js');
const CLOUD_BUNDLE_CANDIDATES = [
  path.join(__dirname, '..', '..', 'cloud-relay-worker', 'src', 'office-bundle.generated.ts'),
  path.join(__dirname, '..', '..', 'cloud-app', 'client', 'src', 'pages', 'workbench', 'office-bundle.generated.ts'),
  path.join(__dirname, '..', '..', 'cloud-app-template', 'client', 'src', 'pages', 'workbench', 'office-bundle.generated.ts')
];
const CLOUD_BUNDLE_PATH = CLOUD_BUNDLE_CANDIDATES.find(p => fs.existsSync(p)) || CLOUD_BUNDLE_CANDIDATES[0];

function extractCloudAppJs(bundleTs) {
  const match = bundleTs.match(/export const OFFICE_APP_JS:\s*string\s*=\s*("(?:\\.|[^"\\])*");/);
  assert.ok(match, 'OFFICE_APP_JS export not found in office-bundle.generated.ts');
  return JSON.parse(match[1]);
}

function loadAppRuntime(source, filename) {
  const docListeners = new Map();
  const elementsById = new Map();
  const slotHtml = new Map();

  const makeMockNode = (id = '') => ({
    id,
    innerHTML: '',
    value: '',
    open: false,
    classList: {
      add() {},
      remove() {},
      toggle() {},
      contains() { return false; }
    },
    addEventListener() {},
    getBoundingClientRect() { return { left: 0, right: 0, top: 0, bottom: 0 }; },
    close() { this.open = false; },
    focus() {},
    setSelectionRange() {},
    closest() { return null; },
    matches() { return false; }
  });

  const viewEl = makeMockNode('view');
  const popupEl = makeMockNode('popup');
  const topEl = makeMockNode('top');
  elementsById.set('view', viewEl);
  elementsById.set('popup', popupEl);
  elementsById.set('top', topEl);

  const document = {
    hidden: false,
    activeElement: null,
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    querySelector(sel) {
      if (sel === '#view') return viewEl;
      if (sel === '#popup') return popupEl;
      if (sel === '#top') return topEl;
      if (sel.startsWith('#')) return elementsById.get(sel.slice(1)) || null;
      const slotMatch = sel.match(/^\[data-mention-slot="([^"]+)"\]$/);
      if (slotMatch) {
        const key = slotMatch[1];
        if (!slotHtml.has(key)) slotHtml.set(key, { innerHTML: '' });
        return slotHtml.get(key);
      }
      return null;
    },
    querySelectorAll() {
      return [];
    },
    getElementById(id) {
      return elementsById.get(id) || null;
    }
  };

  const storage = new Map();
  class MockEventSource {
    addEventListener() {}
    close() {}
  }
  class MockResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  function HTMLDialogElement() {}
  HTMLDialogElement.prototype = { closedBy: 'any' };

  const windowObj = {
    __COAGENTS_CLOUD_BRIDGE__: false,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => { storage.set(k, String(v)); },
      removeItem: (k) => { storage.delete(k); }
    },
    addEventListener() {},
    scrollTo() {},
    focus() {}
  };

  const sandbox = {
    window: windowObj,
    document,
    location: { hash: '', pathname: '/', search: '', href: 'http://127.0.0.1:3210/' },
    history: { replaceState() {}, pushState() {} },
    navigator: { userAgent: 'node-test' },
    HTMLDialogElement,
    EventSource: MockEventSource,
    ResizeObserver: MockResizeObserver,
    fetch: async () => ({
      ok: true,
      json: async () => ({
        agents: [],
        threads: [],
        projects: [],
        approvalLevels: [],
        quota: [],
        bots: [],
        needsYou: []
      })
    }),
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    requestAnimationFrame: () => 1,
    console,
    URL,
    URLSearchParams,
    Date,
    Math,
    JSON,
    Map,
    Set,
    Array,
    Object,
    Number,
    String,
    Boolean,
    RegExp,
    Error,
    Promise,
    encodeURIComponent,
    decodeURIComponent,
    parseInt,
    parseFloat,
    isNaN,
    isFinite
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(source, ctx, { filename });

  const helpers = vm.runInContext(
    `({
      shouldSubmitOnEnter,
      syncMentionFromInput,
      renderConsoleSidebar,
      getMentionState: () => mentionState,
      setAgents: (list) => { AGENTS = list; },
      setActiveThread: (id) => { activeThreadId = id; }
    })`,
    ctx
  );

  const keydownListeners = docListeners.get('keydown') || [];
  assert.ok(keydownListeners.length >= 1, `${filename}: expected document keydown listener`);

  function dispatchKeydown(overrides) {
    let prevented = Boolean(overrides.defaultPrevented);
    const ev = {
      key: 'Enter',
      keyCode: 13,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      ctrlKey: false,
      isComposing: false,
      repeat: false,
      ...overrides,
      get defaultPrevented() {
        return prevented;
      },
      preventDefault() {
        prevented = true;
      }
    };
    for (const fn of keydownListeners) fn(ev);
    return { defaultPrevented: prevented };
  }

  return {
    helpers,
    elementsById,
    dispatchKeydown
  };
}

function makeFormTarget(id, formId = 'intervene', extra = {}) {
  let submitCount = 0;
  const form = formId
    ? {
        id: formId,
        requestSubmit() {
          submitCount += 1;
        }
      }
    : null;
  const target = {
    id,
    form,
    value: '',
    selectionStart: 0,
    focus() {},
    setSelectionRange(start) {
      this.selectionStart = start;
    },
    ...extra
  };
  return {
    target,
    get submitCount() {
      return submitCount;
    },
    reset() {
      submitCount = 0;
    }
  };
}

test('Local hub/web/app.js and cloud office-bundle.generated.ts embed identical workbench JS', () => {
  const localJs = fs.readFileSync(LOCAL_APP_PATH, 'utf8');
  const cloudTs = fs.readFileSync(CLOUD_BUNDLE_PATH, 'utf8');
  const cloudJs = extractCloudAppJs(cloudTs);
  assert.equal(cloudJs, localJs, 'Cloud bundle OFFICE_APP_JS must match hub/web/app.js exactly');
});

for (const variant of ['local', 'cloud']) {
  test(`Enter-to-send key matrix, IME/mention guards, and UI attributes (${variant})`, () => {
    const source = variant === 'local'
      ? fs.readFileSync(LOCAL_APP_PATH, 'utf8')
      : extractCloudAppJs(fs.readFileSync(CLOUD_BUNDLE_PATH, 'utf8'));
    const rt = loadAppRuntime(source, variant === 'local' ? 'hub/web/app.js' : 'office-bundle.generated.ts');

    const orders = makeFormTarget('orders', 'intervene');
    rt.elementsById.set('orders', orders.target);

    // 1. Plain Enter in #orders submits and prevents newline
    orders.reset();
    let res = rt.dispatchKeydown({ target: orders.target, key: 'Enter' });
    assert.equal(orders.submitCount, 1, 'plain Enter in #orders must submit once');
    assert.equal(res.defaultPrevented, true, 'plain Enter in #orders must prevent default newline');

    // 2. Shift+Enter and Alt+Enter keep newline behavior (no submit, no preventDefault)
    for (const combo of [{ shiftKey: true }, { altKey: true }]) {
      orders.reset();
      res = rt.dispatchKeydown({ target: orders.target, key: 'Enter', ...combo });
      assert.equal(orders.submitCount, 0, `${JSON.stringify(combo)} in #orders must not submit`);
      assert.equal(res.defaultPrevented, false, `${JSON.stringify(combo)} in #orders must keep default newline`);
    }

    // 3. Cmd+Enter and Ctrl+Enter continue to submit
    for (const combo of [{ metaKey: true }, { ctrlKey: true }]) {
      orders.reset();
      res = rt.dispatchKeydown({ target: orders.target, key: 'Enter', ...combo });
      assert.equal(orders.submitCount, 1, `${JSON.stringify(combo)} in #orders must submit once`);
      assert.equal(res.defaultPrevented, true, `${JSON.stringify(combo)} in #orders must prevent default`);
    }

    // 4. IME composition guards: standard isComposing and Safari keyCode===229
    for (const imeEvent of [
      { isComposing: true, keyCode: 13 },
      { isComposing: false, keyCode: 229 }
    ]) {
      orders.reset();
      res = rt.dispatchKeydown({ target: orders.target, key: 'Enter', ...imeEvent });
      assert.equal(orders.submitCount, 0, `IME event ${JSON.stringify(imeEvent)} must not submit`);
      assert.equal(res.defaultPrevented, false, `IME event ${JSON.stringify(imeEvent)} must not prevent default`);
    }

    // 5. Key repeat & already defaultPrevented events do not submit
    orders.reset();
    res = rt.dispatchKeydown({ target: orders.target, key: 'Enter', repeat: true });
    assert.equal(orders.submitCount, 0, 'repeated Enter keydown must not submit');
    assert.equal(res.defaultPrevented, false);

    orders.reset();
    res = rt.dispatchKeydown({ target: orders.target, key: 'Enter', defaultPrevented: true });
    assert.equal(orders.submitCount, 0, 'already prevented Enter must not submit');

    // 6. @ mention popover selection takes precedence over Enter-to-send
    rt.helpers.setAgents([
      { id: 'antigravity', name: 'Antigravity', sub: 'AG', status: 'running' },
      { id: 'dsh', name: 'DSH', sub: 'Review', status: 'idle' }
    ]);
    rt.helpers.setActiveThread('room-1');
    orders.target.value = '@Ant';
    orders.target.selectionStart = 4;
    rt.helpers.syncMentionFromInput(orders.target);
    assert.equal(rt.helpers.getMentionState().open, true, 'mention popover should open on @Ant');

    orders.reset();
    res = rt.dispatchKeydown({ target: orders.target, key: 'Enter' });
    assert.equal(orders.submitCount, 0, 'Enter while @ mention popover is open must not submit');
    assert.equal(res.defaultPrevented, true, 'Enter while @ mention popover is open must prevent newline');
    assert.equal(orders.target.value, '@Antigravity ', 'Enter must apply selected @ mention');
    assert.equal(rt.helpers.getMentionState().open, false, 'mention popover must close after selection');

    // Subsequent Enter after mention selection now submits normally
    orders.reset();
    res = rt.dispatchKeydown({ target: orders.target, key: 'Enter' });
    assert.equal(orders.submitCount, 1, 'Enter after closing @ mention popover must submit');
    assert.equal(res.defaultPrevented, true);

    // 7. Other form textareas & inputs keep existing behavior
    const editDesc = makeFormTarget('', 'editnode');
    res = rt.dispatchKeydown({ target: editDesc.target, key: 'Enter' });
    assert.equal(editDesc.submitCount, 0, 'plain Enter in other textarea must not submit');
    assert.equal(res.defaultPrevented, false, 'plain Enter in other textarea must keep newline');

    res = rt.dispatchKeydown({ target: editDesc.target, key: 'Enter', metaKey: true });
    assert.equal(editDesc.submitCount, 1, 'Cmd+Enter in other form textarea must still submit');
    assert.equal(res.defaultPrevented, true);

    editDesc.reset();
    res = rt.dispatchKeydown({ target: editDesc.target, key: 'Enter', ctrlKey: true });
    assert.equal(editDesc.submitCount, 1, 'Ctrl+Enter in other form textarea must still submit');
    assert.equal(res.defaultPrevented, true);

    const goalInput = makeFormTarget('goal', 'quick');
    res = rt.dispatchKeydown({ target: goalInput.target, key: 'Enter' });
    assert.equal(goalInput.submitCount, 0, 'plain Enter in #goal must rely on native input submission without custom hijack');
    assert.equal(res.defaultPrevented, false);

    // Detached textarea without form never throws
    const detachedOrders = makeFormTarget('orders', null);
    res = rt.dispatchKeydown({ target: detachedOrders.target, key: 'Enter' });
    assert.equal(res.defaultPrevented, false);

    // 8. Rendered console sidebar contains updated shortcut hint, enterkeyhint="send", and accessible label/submit button
    const html = rt.helpers.renderConsoleSidebar(
      {
        id: 'room-1',
        type: 'single',
        jobs: [
          {
            stepId: 's1',
            agentId: 'antigravity',
            a: 0,
            s: 'run',
            title: '测试任务',
            now: '运行中',
            pct: 50,
            modelId: 'gemini-2.5-pro',
            permLevel: 'turbo',
            effort: 2
          }
        ]
      },
      {
        stepId: 's1',
        agentId: 'antigravity',
        a: 0,
        s: 'run',
        title: '测试任务',
        now: '运行中',
        pct: 50,
        modelId: 'gemini-2.5-pro',
        permLevel: 'turbo',
        effort: 2
      }
    );
    assert.ok(html.includes('Enter 发送 · Shift+Enter 换行'), 'sidebar hint must describe Enter send / Shift+Enter newline');
    assert.ok(!html.includes('⌘+Enter'), 'legacy ⌘+Enter hint must be removed');
    assert.match(html, /<label for="orders">/, 'accessible label for #orders must be present');
    assert.match(html, /<textarea[^>]*id="orders"[^>]*enterkeyhint="send"/, '#orders textarea must set enterkeyhint="send"');
    assert.match(html, /<button type="submit"[^>]*aria-label="发送指令"/, 'explicit submit button must be present');
  });
}
