'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { InteractiveBroker } = require('../interactive-broker');
const office = require('../office-consolidator');
const relay = require('../relay-worker');
const e2ee = require('../e2ee');

const permission = {
  kind: 'permission', title: 'Demo permission', allowAutoApprove: true,
  options: [{ id: 'allow_once', label: '允许本次' }, { id: 'reject_once', label: '拒绝', style: 'danger' }]
};
const decision = { optionId: 'allow_once', decision: 'allow_once' };
const parent = {
  id: 'collab-demo', type: 'collab', steps: [
    { id: 'one', state: 'active', agentId: 'a', sessionId: '1', allSessionIds: ['1'] },
    { id: 'two', state: 'active', agentId: 'b', sessionId: '2' }
  ],
  delegatedThreadIds: ['b:2', 'd:3']
};

test('parallel children, same-session questions and direct requests remain independently addressable', () => {
  const broker = new InteractiveBroker();
  const results = [];
  const ids = ['a:1', 'a:1', 'b:2', 'd:3', parent.id].map(tid =>
    broker.registerInteraction(tid, permission, reply => results.push([tid, reply.requestId])));
  const live = office.findCollabChildLiveState(parent, broker);
  assert.equal(live.interaction, live.interactions[0]);
  assert.deepEqual(live.interactions.map(n => n.id), ids.slice(0, 4));
  assert.deepEqual(live.interactions.map(n => n.stepId), ['one', 'one', 'two', 'one']);
  assert.equal(office.resolveCollabParentForChild('wrong:2', [parent], broker), null);
  const target = { ...decision, requestId: ids[2], childThreadId: 'b:2', stepId: 'two' };
  const routes = office.collectCollabChildThreadIds(parent);
  const body = { ...target, _childThreadIds: routes };
  for (const [tid, payload] of [
    ['collab-other', body], [parent.id, JSON.parse(JSON.stringify(body))],
    [parent.id, { ...body, childThreadId: 'a:1' }], [parent.id, { ...body, stepId: 'one' }],
    ['a:1', decision], [parent.id, { ...body, optionId: 'unknown', decision: 'unknown' }]
  ]) assert.equal(broker.respond(tid, payload).ok, false);
  assert.deepEqual(results, []);
  assert.equal(broker.respond(parent.id, body).ok, true);
  assert.equal(broker.respond(parent.id, body).alreadyResolved, true);
  assert.equal(broker.respond('b:2', target).alreadyResolved, true);
  assert.equal(broker.respond('collab-other', body).ok, false);
  assert.equal(broker.respond(parent.id, { ...body, decision: 'reject_once', optionId: 'reject_once' }).ok, false);
  assert.deepEqual(results, [['b:2', ids[2]]]);
  assert.equal(broker.getAllInteractions().length, 4);
});

test('failed or re-entrant connector writes do not consume a request or grant automatic permissions', () => {
  const broker = new InteractiveBroker();
  const tid = 'a:demo';
  let attempts = 0;
  let nested;
  const requestId = broker.registerInteraction(tid, permission, () => {
    nested = broker.respond(tid, body);
    if (++attempts === 1) throw new Error('pipe closed');
  });
  const body = { requestId, ...decision, autoApproveThread: true };
  assert.equal(broker.respond(tid, { ...body, autoApproveThread: 'false' }).ok, false);
  assert.equal(broker.respond(tid, { ...body, decision: 'reject_once' }).ok, false);
  assert.match(broker.respond(tid, body).error, /pipe closed/);
  assert.equal(nested.ok, false);
  assert.equal(broker.getInteraction(tid).requestId, requestId);
  assert.equal(broker.autoApproveThreads.size, 0);
  assert.equal(broker.respond(tid, body).ok, true);
  assert.equal(broker.getInteraction(tid), null);
  assert.equal(broker.respond(tid, body).alreadyResolved, true);
  assert.equal(attempts, 2);
  assert.equal(broker.autoApproveThreads.has(tid), true);
});

test('cancellation, denial, answers and expired receipts cannot authorize unrelated work', () => {
  const broker = new InteractiveBroker();
  const tid = 'a:demo';
  const id = broker.registerInteraction(tid, permission, () => {
    broker.clearInteraction(tid);
    throw new Error('session closed');
  });
  assert.equal(broker.respond(tid, { requestId: id, ...decision }).ok, false);
  assert.equal(broker.getInteraction(tid), null);
  const rejectId = broker.registerInteraction(tid, permission, () => {});
  const reject = { requestId: rejectId, optionId: 'reject_once', autoApproveThread: true };
  assert.equal(broker.respond(tid, reject).autoApprovedThread, false);
  let reply;
  const requestId = broker.registerInteraction(tid, {
    kind: 'question', questions: [{ id: 'q1' }, { id: 'q2' }]
  }, r => { reply = r; });
  const answers = { q1: ['A', 'B'], q2: ['C'] };
  assert.equal(broker.respond(tid, { requestId, answers: { q1: ['A'] } }).ok, false);
  assert.equal(broker.respond(tid, { requestId, answers }).ok, true);
  assert.deepEqual(reply.answers, answers);
  assert.equal(broker.respond(tid, { requestId, answers: { q2: ['C'], q1: ['A', 'B'] } }).alreadyResolved, true);
  broker.recentlyResolved.get(requestId).at -= 600001;
  assert.equal(broker.respond(tid, { requestId, answers }).ok, false);
});

test('compact encrypted snapshots keep pending targets past both cutoffs and exclude the pairing URL', async () => {
  const threads = Array.from({ length: 95 }, (_, i) => ({
    id: 'room-' + i, type: i < 55 ? 'collab' : 'single', messages: [{ text: 'a'.repeat(12000) }]
  }));
  const needsYou = threads.slice(48, 80).map(t => ({ id: 'req-' + t.id, threadId: t.id }));
  needsYou[0].childThreadId = 'room-94';
  const snap = relay.fitSnapshot(await relay.buildRichSnapshot({
    threads, needsYou, network: { lanUrl: 'http://demo/?token=test-secret', localUrl: 'http://demo/' }
  }), true);
  assert.deepEqual(snap.needsYou, needsYou);
  for (const id of ['room-94', ...needsYou.map(n => n.threadId)]) assert.ok(snap.threads.some(t => t.id === id));
  assert.ok(Buffer.byteLength(JSON.stringify(e2ee.encryptEnvelope(snap, e2ee.generateKey()))) < 320000);
  assert.doesNotMatch(JSON.stringify(snap), /test-secret/);
});

const cfg = { machineId: 'mobile-test' };
function leased(body = { ...decision, requestId: 'r1' }, action = 'respond') {
  return { machineId: cfg.machineId, method: 'POST', id: 'cmd', leaseToken: 'a'.repeat(64),
    expiresAt: Date.now() + 25000, leaseExpiresAt: Date.now() + 60000,
    path: '/api/threads/collab-demo/' + action, body };
}

test('worker authenticates lease, machine, encrypted command and pairing before forwarding', async t => {
  const cmd = leased();
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    calls++;
    assert.equal(opts.headers.Authorization, 'Bearer mock-pair');
    assert.deepEqual(JSON.parse(opts.body), cmd.body);
    return Response.json({ error: 'owner only' }, { status: 403 });
  });
  const encrypted = { ...cfg, e2eeKey: e2ee.generateKey() };
  for (const [c, config, pair, status] of [
    [{ ...cmd, machineId: 'other' }, cfg, 'mock-pair', 403],
    [{ ...cmd, leaseExpiresAt: 1 }, cfg, 'mock-pair', 410],
    [cmd, cfg, '', 403], [cmd, encrypted, 'mock-pair', 403],
    [leased(decision), cfg, 'mock-pair', 400], [leased({ ...cmd.body, _childThreadIds: [] }), cfg, 'mock-pair', 400]
  ]) await assert.rejects(relay.executeLocalCommand(c, config, pair), { status });
  assert.equal(calls, 0);
  await assert.rejects(relay.executeLocalCommand(leased(e2ee.encryptEnvelope(cmd.body, encrypted.e2eeKey)), encrypted, 'mock-pair'),
    { status: 403, message: 'owner only' });
  assert.equal(calls, 1);
});

test('gate lock blocks parallel decisions and releases after mismatch; identical resolved gates are idempotent', async t => {
  const body = { stepId: 'one', gateId: 'g', action: 'resolve_gate', decision: 'go' };
  let gate = { gateId: 'new', status: 'pending' };
  let posts = 0;
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (opts.method === 'GET') return Response.json({ steps: [{ id: 'one', state: 'blocked', decisionGate: gate }] });
    posts++;
    gate = { ...gate, status: 'resolved', decision: 'go' };
    return Response.json({ ok: true });
  });
  const run = () => relay.executeLocalCommand(leased(body, 'control'), cfg, 'mock-pair');
  await assert.rejects(run(), { status: 409 });
  assert.equal(posts, 0);
  gate.gateId = 'g';
  const first = run();
  await assert.rejects(run(), { status: 409 });
  assert.equal((await first).ok, true);
  assert.equal((await run()).alreadyResolved, true);
  assert.equal(posts, 1);
});

test('lost result upload retries the same encrypted receipt without replaying the approval', async () => {
  const encrypted = { ...cfg, e2eeKey: e2ee.generateKey() };
  const cmd = leased();
  const sent = [];
  let executions = 0;
  let refreshes = 0;
  const hooks = {
    execute: async () => { executions++; return { ok: true, requestId: 'r1' }; },
    refresh: (_, force) => { assert.equal(force, true); refreshes++; },
    post: async (_, endpoint, data) => {
      sent.push(JSON.stringify(data));
      if (sent.length === 1) throw new Error('reply lost');
      return { accepted: true };
    }
  };
  await Promise.all([relay.handleCommand(encrypted, cmd, hooks), relay.handleCommand(encrypted, cmd, hooks)]);
  assert.equal(executions, 1);
  assert.equal(refreshes, 1);
  assert.equal(sent.length, 2);
  assert.equal(sent[0], sent[1]);
  assert.equal(JSON.parse(sent[0]).status, 'succeeded');
  assert.equal(e2ee.decryptEnvelope(JSON.parse(sent[0]).result, encrypted.e2eeKey).requestId, 'r1');
});

test('writer contention never kills the desktop writer or submits an unconfirmed turn twice', async () => {
  const file = require.resolve('../connectors/codex-appserver');
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /\bpkill\b/);
  const client = require(file).getClient({ id: 'mobile-demo', name: 'Demo' });
  client.ensureStarted = async () => ({});
  const calls = [];
  client.rpc = async method => { calls.push(method); throw new Error('already has an active writer'); };
  const run = () => client.sendPrompt({ rawId: 'demo', text: 'mock' });
  const first = run();
  await assert.rejects(run(), /正在提交/);
  await assert.rejects(first, /active writer/);
  assert.deepEqual(calls, ['thread/resume', 'thread/resume']);
  client.resumedThreads.add('demo');
  client.activeTurns.set('demo', 'turn');
  client.rpc = async method => { calls.push(method); throw new Error('timeout'); };
  await assert.rejects(run(), /timeout/);
  assert.equal(client.dispatching.size, 0);
  assert.equal(client.activeTurns.get('demo'), 'turn');
  assert.deepEqual(calls.slice(2), ['turn/steer']);
});

// Exercise the real delegated DOM listeners and rendering code. No live Hub,
// browser profile, deployment or agent permissions are required.
function officePage(boot, detail, post) {
  const vm = require('node:vm');
  const listeners = new Map();
  const stub = () => {};
  const node = () => ({
    innerHTML: '', addEventListener: stub, close: stub, contains: () => false,
    classList: { add: stub, remove: stub, toggle: stub }
  });
  const nodes = { '#view': node(), '#top': node(), '#popup': node(), '#notice': node() };
  const ctx = vm.createContext({
    window: { __COAGENTS_CLOUD_BRIDGE__: true, addEventListener: stub, scrollTo: stub },
    document: {
      querySelector: s => nodes[s] || null, querySelectorAll: () => [],
      getElementById: id => nodes['#' + id] || null,
      addEventListener(type, handler) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(handler);
      }
    },
    HTMLDialogElement: class {}, ResizeObserver: class { observe() {} disconnect() {} },
    location: { hash: '', search: '' }, navigator: {}, console, URL, URLSearchParams,
    setTimeout: stub, clearTimeout: stub, setInterval: stub, requestAnimationFrame: stub,
    fetch: async (url, opts) => opts?.method === 'POST' ? post(url, JSON.parse(opts.body))
      : Response.json(url === '/api/bootstrap' ? boot : detail)
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8'), ctx);
  const button = act => ({
    ...node(), dataset: { act }, disabled: false,
    closest(selector) {
      if (selector === '[data-act]') return this;
      if (selector === '.answers') return { querySelectorAll: () => [this] };
      return null;
    }
  });
  const fire = (type, target) => Promise.all(listeners.get(type).map(fn => fn({ type, target })));
  return { run: src => vm.runInContext(src, ctx), fire, button, view: nodes['#view'], notice: nodes['#notice'] };
}

test('delayed mobile click survives refresh, unlocks on 403, then consumes only the selected same-seat request', async () => {
  const items = ['r1', 'r2'].map(id => ({
    ...permission, id, threadId: parent.id, childThreadId: 'a:1', stepId: 'one', actionType: 'respond', interactive: true
  }));
  const posts = [];
  let complete;
  const page = officePage({ threads: [], needsYou: items }, { ...parent, waitingAction: items[0] }, (url, body) => {
    posts.push({ url, body });
    return new Promise(resolve => { complete = resolve; });
  });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  await tick();
  await page.fire('click', page.button('jump-need:collab-demo:one:r2'));
  const act = 'perm-ans:collab-demo:r2:allow_once';
  assert.ok(page.view.innerHTML.includes(act));
  const btn = page.button(act);
  await page.fire('touchstart', btn);
  await page.fire('touchend', btn);
  const before = page.view.innerHTML;
  page.run('activeDetail.title="new title"; render(true)');
  assert.equal(page.view.innerHTML, before);
  assert.ok(page.run('pointerActHoldUntil - Date.now()') > 300);
  const first = page.fire('click', btn);
  await page.fire('click', btn);
  assert.equal(btn.disabled, true);
  assert.equal(posts.length, 1);
  complete(Response.json({ error: '无权限' }, { status: 403 }));
  await first;
  await tick();
  assert.match(page.notice.textContent, /无权限.*403/);
  assert.equal(btn.disabled, false);
  const retry = page.fire('click', btn);
  assert.deepEqual(posts[1], { url: '/api/threads/collab-demo/respond', body: {
    ...decision, autoApproveThread: false, childThreadId: 'a:1', stepId: 'one', requestId: 'r2'
  } });
  complete(Response.json({ ok: true, requestId: 'r2' }));
  await retry;
  await tick();
  await page.run('fetchBootstrap(true)');
  assert.ok(!page.view.innerHTML.includes(act));
  assert.match(page.view.innerHTML, /perm-ans:collab-demo:r1:/);
});

test('a gate supplied only by needsYou uses control and desktop prompts never offer broker approval', async () => {
  const gate = { id: 'g1', threadId: parent.id, stepId: 'two', actionType: 'resolve_gate', kind: 'decision_gate' };
  const desktop = { id: 'desk', threadId: 'local:1', interactive: false, actionType: 'desktop_prompt', kind: 'permission' };
  const posts = [];
  const page = officePage({ threads: [parent, { id: desktop.threadId, status: 'waiting' }], needsYou: [gate, desktop] },
    parent, (url, body) => { posts.push({ url, body }); return Response.json({ ok: false, error: '门禁已失效' }); });
  await new Promise(resolve => setImmediate(resolve));
  await page.fire('click', page.button('jump-need:collab-demo:two:g1'));
  const act = 'gate-ans:collab-demo:g1:two:reject';
  assert.ok(page.view.innerHTML.includes(act));
  await page.fire('click', page.button(act));
  assert.deepEqual(posts, [{ url: '/api/threads/collab-demo/control', body: {
    action: 'resolve_gate', gateId: 'g1', stepId: 'two', decision: 'reject', note: 'reject'
  } }]);
  assert.match(page.notice.textContent, /门禁已失效/);
  await page.fire('click', page.button('jump-need:local%3A1:main:desk'));
  assert.match(page.view.innerHTML, /waiting-takeover:local%3A1:desk/);
  assert.doesNotMatch(page.view.innerHTML, /perm-ans:|waiting-approve/);
});

// Compile only the transport functions when the companion cloud checkout is
// installed. The standalone Hub has no npm dependencies.
const cloud = path.resolve(__dirname, '../../cloud-app');
const tsPath = path.join(cloud, 'node_modules/typescript');
const cloudTest = fs.existsSync(tsPath) ? test : test.skip;
function loadTs(file, imports, globals = {}, extract = source => source) {
  const ts = require(tsPath);
  const { outputText } = ts.transpileModule(extract(fs.readFileSync(path.join(cloud, file), 'utf8')), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  });
  const exports = {};
  require('node:vm').runInNewContext(outputText, {
    exports, require: id => imports[id] || require(id), Buffer, URL, TextEncoder, TextDecoder, atob, btoa, ...globals
  });
  return exports;
}

cloudTest('relay policy binds approvals to a machine and rejects stale, forged or conflicting input', () => {
  const { validateRelayRequest } = loadTs('server/modules/relay/relay-policy.ts', {
    '@nestjs/common': require(path.join(cloud, 'node_modules/@nestjs/common')),
    '@shared/api.interface': loadTs('shared/api.interface.ts', {})
  });
  const input = { clientId: 'approval_1', machineId: 'mock', method: 'POST',
    path: '/api/threads/a%3A1/respond', body: { ...decision, requestId: 'r1' } };
  assert.deepEqual(validateRelayRequest(input).body, input.body);
  const gate = { ...input, path: '/api/threads/demo/control', body: {
    action: 'resolve_gate', stepId: 's', gateId: 'g', decision: 'go' } };
  assert.deepEqual(validateRelayRequest(gate).body, gate.body);
  for (const bad of [
    { ...input, machineId: '' }, { ...input, body: decision }, { ...gate, body: { ...gate.body, gateId: '' } },
    { ...input, body: { ...input.body, _childThreadIds: ['x'] } },
    { ...input, body: { ...input.body, decision: 'reject_once' } },
    { ...input, body: { ...input.body, autoApproveThread: 'true' } },
    { ...input, body: { requestId: 'r1', answers: { q: [] } } }
  ]) assert.throws(() => validateRelayRequest(bad), err => err.status === 400);
});

cloudTest('mobile relay retries an uncertain encrypted request byte-for-byte, surfaces HTTP errors and renews after failure', async () => {
  const base = 'client/src/pages/workbench/';
  const key = e2ee.generateKey();
  const window = { crypto: require('node:crypto').webcrypto, localStorage: { getItem: () => key } };
  const codec = loadTs(base + 'e2ee.ts', {}, { window });
  const posts = [];
  const axiosForBackend = async ({ data }) => {
    posts.push(data);
    if (posts.length === 1) throw new Error('lost response');
    if (posts.length === 2) return { data: {
      status: 'failed', result: e2ee.encryptEnvelope({ httpStatus: 403, error: '拒绝访问' }, key)
    } };
    return { data: { status: 'succeeded', result: e2ee.encryptEnvelope({ ok: true }, key) } };
  };
  const client = loadTs(base + 'WorkbenchPage.tsx', {}, { ...codec, window, axiosForBackend }, src =>
    src.slice(src.indexOf('function makeClientId()'), src.indexOf('function buildOfficeIframeDoc(')) +
      '\nexport { callRelayCommand };');
  const send = () => client.callRelayCommand('/api/threads/a%3A1/respond', 'POST', { requestId: 'r1', ...decision }, 'mock');
  await assert.rejects(send(), /lost response/);
  await assert.rejects(send(), { message: '拒绝访问', status: 403 });
  assert.equal((await send()).ok, true);
  assert.deepEqual(posts[0], posts[1]);
  assert.match(posts[0].clientId, /^[a-zA-Z0-9_-]{1,120}$/);
  assert.notEqual(posts[1].clientId, posts[2].clientId);
  assert.deepEqual(e2ee.decryptEnvelope(posts[2].body, key), { requestId: 'r1', ...decision });
});

test('worker calibrates cloud serverTime clock skew without accepting genuinely expired approvals', async t => {
  // Simulate Mac clock running 60s ahead of cloud server: raw Date.now() > expiresAt,
  // but serverTime-adjusted clockOffsetMs (-60000) keeps a fresh 25s command valid.
  const skewMs = -60000;
  const freshInServerClock = {
    ...leased(),
    expiresAt: Date.now() + skewMs + 20000,
    leaseExpiresAt: Date.now() + skewMs + 55000
  };
  const expiredInServerClock = {
    ...leased(),
    expiresAt: Date.now() + skewMs - 1000,
    leaseExpiresAt: Date.now() + skewMs + 55000
  };
  let forwarded = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    forwarded++;
    return Response.json({ ok: true, requestId: 'r1' });
  });
  await assert.rejects(relay.executeLocalCommand(freshInServerClock, cfg, 'mock-pair', 0), { status: 410 });
  const okRes = await relay.executeLocalCommand(freshInServerClock, cfg, 'mock-pair', skewMs);
  assert.equal(okRes.ok, true);
  await assert.rejects(relay.executeLocalCommand(expiredInServerClock, cfg, 'mock-pair', skewMs), { status: 410 });
  assert.equal(forwarded, 1);
});

test('text-node taps, post-clear DOM morph safety, and interleaved gate targeting stay reliable on mobile', async () => {
  const gate = { id: 'g1', threadId: parent.id, stepId: 'one', actionType: 'resolve_gate', kind: 'decision_gate' };
  const inter = { ...permission, id: 'r1', threadId: parent.id, childThreadId: 'a:1', stepId: 'one', actionType: 'respond', interactive: true };
  const posts = [];
  const page = officePage(
    { threads: [parent], needsYou: [inter, gate] },
    { ...parent, waitingAction: inter },
    (url, body) => {
      posts.push({ url, body });
      return Response.json({ ok: true, requestId: body.requestId, gateId: body.gateId });
    }
  );
  const tick = () => new Promise(resolve => setImmediate(resolve));
  await tick();
  await page.fire('click', page.button('jump-need:collab-demo:one:r1'));
  // Simulate WebView firing touchstart/click with a TextNode target (no .closest method)
  const approveBtn = page.button('perm-ans:collab-demo:r1:allow_once');
  approveBtn.innerHTML = '旧按钮文案';
  const textNodeTarget = { parentElement: approveBtn };
  await page.fire('touchstart', textNodeTarget);
  await page.fire('touchend', textNodeTarget);
  assert.ok(page.run('pointerActHoldUntil - Date.now()') > 450);
  // Also simulate DOM morphing reusing approveBtn for the next queued request during render()
  const origInnerDesc = Object.getOwnPropertyDescriptor(approveBtn, 'innerHTML');
  const clickP = page.fire('click', textNodeTarget);
  // Once optimistic clear runs inside post resolution, pretend morph updated this node for r2/g1:
  approveBtn.innerHTML = '已切换新工位按钮';
  await clickP;
  await tick();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, '/api/threads/collab-demo/respond');
  // Because optimistic clear re-rendered the room, unlock() must NOT rewrite a morphed node's innerHTML back to stale text
  assert.equal(approveBtn.innerHTML, '已切换新工位按钮');
  assert.ok(origInnerDesc);
  // Now resolve the gate that was queued behind r1 on the same seat
  await page.fire('click', page.button('gate-ans:collab-demo:g1:one:approve'));
  await tick();
  assert.equal(posts.length, 2);
  assert.equal(posts[1].url, '/api/threads/collab-demo/control');
  assert.equal(posts[1].body.gateId, 'g1');
});

test('passive status badges never shadow interactive approvals, multi-pending hint shows, and delegated approvals stay reachable', async () => {
  const passive = { id: 'cb_1', threadId: parent.id, stepId: 'one', kind: 'circuit_broken', actionType: 'reopen', title: '已熔断' };
  const active1 = { ...permission, id: 'r_act_1', threadId: parent.id, childThreadId: 'a:1', stepId: 'one', actionType: 'respond', interactive: true };
  const active2 = { ...permission, id: 'r_act_2', threadId: parent.id, childThreadId: 'a:1', stepId: 'one', actionType: 'respond', interactive: true };
  const delegated = { ...permission, id: 'r_del_1', threadId: parent.id, childThreadId: 'ext:9', agentId: 'ext', actionType: 'respond', interactive: true };
  const page = officePage(
    { threads: [parent], needsYou: [passive, active1, active2] },
    parent,
    () => Response.json({ ok: true })
  );
  const tick = () => new Promise(resolve => setImmediate(resolve));
  await tick();
  await page.fire('click', page.button('enter:collab-demo'));
  await tick();
  assert.match(page.view.innerHTML, /perm-ans:collab-demo:r_act_1:allow_once/);
  assert.match(page.view.innerHTML, /本工位另有 1 项待确认/);

  const pageDel = officePage(
    { threads: [parent], needsYou: [delegated] },
    parent,
    () => Response.json({ ok: true })
  );
  await tick();
  await pageDel.fire('click', pageDel.button('enter:collab-demo'));
  await tick();
  assert.match(pageDel.view.innerHTML, /perm-ans:collab-demo:r_del_1:allow_once/);
});

test('broker canonicalizes nested content keys for idempotent retries and upload chunks skip forced heartbeat', async () => {
  const broker = new InteractiveBroker();
  const tid = 'codex-demo:1';
  const reqId = broker.registerInteraction(tid, {
    kind: 'question',
    source: 'codex_mcp_elicitation',
    allowAutoApprove: false,
    title: 'MCP Confirm',
    options: [{ id: 'accept', label: '同意' }, { id: 'decline', label: '拒绝' }]
  }, () => {});
  assert.equal(broker.respond(tid, { requestId: reqId, optionId: 'accept', content: { b: 2, a: { y: 1, x: 0 } } }).ok, true);
  assert.equal(broker.respond(tid, { requestId: reqId, optionId: 'accept', content: { a: { x: 0, y: 1 }, b: 2 } }).alreadyResolved, true);
  assert.equal(broker.respond(tid, { requestId: reqId, optionId: 'accept', content: { a: { x: 9, y: 1 }, b: 2 } }).ok, false);

  let refreshes = 0;
  const uploadCmd = { ...leased({ uploadId: 'u1', index: 0, data: 'AA==' }), path: '/api/uploads/chunk' };
  await relay.handleCommand(cfg, uploadCmd, {
    execute: async () => ({ ok: true }),
    refresh: () => { refreshes++; },
    post: async () => ({ accepted: true })
  });
  assert.equal(refreshes, 0);
});

test('codex app-server exit clears pending interactions even before turn/started registers activeTurns', async () => {
  const os = require('node:os');
  const broker = require('../interactive-broker');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-close-'));
  const stubBin = path.join(tmpDir, 'stub-codex.js');
  fs.writeFileSync(stubBin, `#!/usr/bin/env node
process.stdin.setEncoding('utf8');
let buf = '';
process.stdin.on('data', chunk => {
  buf += chunk;
  for (const line of buf.split('\\n')) {
    if (!line.trim()) continue;
    try {
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n');
      }
    } catch {}
  }
  buf = '';
});
`, { mode: 0o755 });
  try {
    const client = require('../connectors/codex-appserver').getClient({
      id: 'codex-close-test', name: 'CloseTest', binary: stubBin, codexHome: tmpDir
    });
    await client.ensureStarted();
    const tid = 'codex-close-test:raw-early';
    const reqId = broker.registerInteraction(tid, permission, () => {});
    assert.ok(reqId);
    assert.equal(broker.getInteraction(tid).requestId, reqId);
    client.resumedThreads.add('raw-early');
    const exited = new Promise(resolve => client.proc.once('close', resolve));
    client.proc.kill('SIGTERM');
    await exited;
    assert.equal(broker.getInteraction(tid), null);
    assert.equal(client.resumedThreads.size, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

cloudTest('relay policy rejects untrimmed control action; mobile relay evicts cache on 4xx and recovers from indeterminate approvals only', async () => {
  const { validateRelayRequest } = loadTs('server/modules/relay/relay-policy.ts', {
    '@nestjs/common': require(path.join(cloud, 'node_modules/@nestjs/common')),
    '@shared/api.interface': loadTs('shared/api.interface.ts', {})
  });
  assert.throws(() => validateRelayRequest({
    clientId: 'ctrl_1', machineId: 'mock', method: 'POST',
    path: '/api/threads/demo/control', body: { action: ' reopen ' }
  }), err => err.status === 400);

  const base = 'client/src/pages/workbench/';
  const key = e2ee.generateKey();
  const window = { crypto: require('node:crypto').webcrypto, localStorage: { getItem: () => key } };
  const codec = loadTs(base + 'e2ee.ts', {}, { window });
  const respondPosts = [];
  const reopenPosts = [];
  let mode = 'http409';
  const axiosForBackend = async ({ data }) => {
    if (data.path.endsWith('/respond')) {
      respondPosts.push(data);
      if (mode === 'http409') {
        mode = 'indeterminate';
        throw Object.assign(new Error('conflict'), { response: { status: 409, data: { message: '请求冲突' } } });
      }
      if (mode === 'indeterminate') {
        mode = 'ok';
        return { data: { status: 'indeterminate', error: '本机回执未确认' } };
      }
      return { data: { status: 'succeeded', result: e2ee.encryptEnvelope({ ok: true }, key) } };
    }
    reopenPosts.push(data);
    return { data: { status: 'indeterminate', error: '结果待核实' } };
  };
  const client = loadTs(base + 'WorkbenchPage.tsx', {}, { ...codec, window, axiosForBackend }, src =>
    src.slice(src.indexOf('function makeClientId()'), src.indexOf('function buildOfficeIframeDoc(')) +
      '\nexport { callRelayCommand };');
  const sendApproval = () => client.callRelayCommand('/api/threads/a%3A1/respond', 'POST', { requestId: 'r_ind', ...decision }, 'mock');
  await assert.rejects(sendApproval(), /conflict/);
  await assert.rejects(sendApproval(), { status: 504 });
  assert.equal((await sendApproval()).ok, true);
  // 409 evicted prepared cache -> new ciphertext/clientId; indeterminate on /respond also renewed clientId
  assert.notEqual(respondPosts[0].clientId, respondPosts[1].clientId);
  assert.notEqual(respondPosts[1].clientId, respondPosts[2].clientId);

  // Non-idempotent /control (reopen) stays fenced with the same clientId on indeterminate
  const sendReopen = () => client.callRelayCommand('/api/threads/collab-1/control', 'POST', { action: 'reopen', stepId: 't1' }, 'mock');
  await assert.rejects(sendReopen(), { status: 504 });
  await assert.rejects(sendReopen(), { status: 504 });
  assert.equal(reopenPosts[0].clientId, reopenPosts[1].clientId);
});

test('real collab.controlStep enforces atomic gateId matching, idempotent retry, and blocks stale or conflicting decisions', () => {
  const collab = require('../collab');
  const noop = () => {};
  const mockCfg = { agents: [{ id: 'a', name: 'Agent A', type: 'codex' }] };
  const thread = {
    id: 'collab-gate-atomic',
    type: 'collab',
    title: '门禁原子校验测试',
    dir: __dirname,
    status: 'running',
    messages: [],
    steps: [
      { id: 'one', title: '步骤一', label: '步骤一', agentId: 'a', state: 'active', dependsOn: [] }
    ]
  };
  const gOld = collab.openDecisionGate({
    thread, stepId: 'one', question: '旧门禁问题？', options: ['approve', 'reject'], config: mockCfg, persistAndBroadcast: noop
  });
  assert.equal(gOld.ok, true);
  // Replace with a newer gate on the same step
  const gNew = collab.openDecisionGate({
    thread, stepId: 'one', question: '新门禁问题？', options: ['approve', 'reject'], config: mockCfg, persistAndBroadcast: noop
  });
  assert.equal(gNew.ok, true);
  assert.notEqual(gOld.gateId, gNew.gateId);

  // 1) Old gateId must NOT resolve new-gate
  const staleRes = collab.controlStep({
    thread, stepId: 'one', action: 'resolve_gate',
    payload: { gateId: gOld.gateId, decision: 'reject', note: 'reject' },
    config: mockCfg, persistAndBroadcast: noop
  });
  assert.equal(staleRes.ok, false);
  assert.equal(staleRes.statusCode, 409);
  assert.equal(thread.steps[0].decisionGate.gateId, gNew.gateId);
  assert.equal(thread.steps[0].decisionGate.status, 'pending');
  assert.equal(thread.steps[0].state, 'blocked');

  // 2) Missing / untrimmed gateId or conflicting decision/optionId rejected
  for (const payload of [
    { decision: 'reject' },
    { gateId: '', decision: 'reject' },
    { gateId: ` ${gNew.gateId} `, decision: 'reject' },
    { gateId: gNew.gateId, decision: 'approve', optionId: 'reject' }
  ]) {
    const bad = collab.controlStep({
      thread, stepId: 'one', action: 'resolve_gate', payload, config: mockCfg, persistAndBroadcast: noop
    });
    assert.equal(bad.ok, false);
    assert.equal(bad.statusCode, 400);
  }
  assert.equal(thread.steps[0].decisionGate.status, 'pending');
  assert.equal(thread.steps[0].state, 'blocked');

  // 3) Valid new-gate resolution succeeds and returns exact gateId
  const msgCountBefore = thread.messages.length;
  const okRes = collab.controlStep({
    thread, stepId: 'one', action: 'resolve_gate',
    payload: { gateId: gNew.gateId, decision: 'reject', note: 'reject' },
    config: mockCfg, persistAndBroadcast: noop
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.gateId, gNew.gateId);
  assert.equal(okRes.state, 'skipped');
  assert.equal(thread.steps[0].decisionGate.status, 'resolved');
  const msgCountAfter = thread.messages.length;
  assert.equal(msgCountAfter, msgCountBefore + 1);

  // 4) Identical retry on same resolved gate is idempotent with zero side effects
  const retrySame = collab.controlStep({
    thread, stepId: 'one', action: 'resolve_gate',
    payload: { gateId: gNew.gateId, decision: 'reject', note: 'reject' },
    config: mockCfg, persistAndBroadcast: noop
  });
  assert.equal(retrySame.ok, true);
  assert.equal(retrySame.alreadyResolved, true);
  assert.equal(retrySame.gateId, gNew.gateId);
  assert.equal(thread.messages.length, msgCountAfter);

  // 5) Conflicting decision or note on same resolved gate is rejected without mutating state
  for (const payload of [
    { gateId: gNew.gateId, decision: 'approve', note: 'approve' },
    { gateId: gNew.gateId, decision: 'reject', note: 'other-note' }
  ]) {
    const conflict = collab.controlStep({
      thread, stepId: 'one', action: 'resolve_gate', payload, config: mockCfg, persistAndBroadcast: noop
    });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.statusCode, 409);
  }
  assert.equal(thread.steps[0].decisionGate.decision, 'reject');
  assert.equal(thread.steps[0].state, 'skipped');

  // 6) Cancelled gate cannot be resolved
  const gCancel = collab.openDecisionGate({
    thread, stepId: 'one', question: '取消门禁测试？', options: ['approve', 'reject'], config: mockCfg, persistAndBroadcast: noop
  });
  thread.steps[0].decisionGate.status = 'cancelled';
  const cancelledRes = collab.controlStep({
    thread, stepId: 'one', action: 'resolve_gate',
    payload: { gateId: gCancel.gateId, decision: 'approve', note: 'approve' },
    config: mockCfg, persistAndBroadcast: noop
  });
  assert.equal(cancelledRes.ok, false);
  assert.equal(cancelledRes.statusCode, 409);
});

test('relay-worker GET->POST gate replacement race is blocked atomically by real Hub controlStep', async t => {
  const collab = require('../collab');
  const noop = () => {};
  const mockCfg = { agents: [{ id: 'a', name: 'Agent A', type: 'codex' }] };
  const thread = {
    id: 'collab-demo',
    type: 'collab',
    title: 'TOCTOU 竞态验证',
    dir: __dirname,
    status: 'running',
    messages: [],
    steps: [
      { id: 'one', title: '步骤一', label: '步骤一', agentId: 'a', state: 'active', dependsOn: [] }
    ]
  };
  const gOld = collab.openDecisionGate({
    thread, stepId: 'one', question: '旧门禁？', options: ['approve', 'reject'], config: mockCfg, persistAndBroadcast: noop
  });
  let gNew = null;
  let replacedBetweenGetAndPost = false;

  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (opts.method === 'GET') {
      const snapshot = JSON.parse(JSON.stringify(thread));
      // Simulate TOCTOU race: right after GET pre-check reads old-gate, a new gate replaces it before POST lands!
      if (!replacedBetweenGetAndPost) {
        replacedBetweenGetAndPost = true;
        gNew = collab.openDecisionGate({
          thread, stepId: 'one', question: '新门禁？', options: ['approve', 'reject'], config: mockCfg, persistAndBroadcast: noop
        });
      }
      return Response.json(snapshot);
    }
    const payload = JSON.parse(opts.body);
    const r = collab.controlStep({
      thread, stepId: payload.stepId, action: payload.action, payload, config: mockCfg, persistAndBroadcast: noop
    });
    return Response.json(r, { status: r.ok ? 200 : 400 });
  });

  // Old gate passes worker GET pre-check, then hits real collab.controlStep -> atomically rejected with 409!
  await assert.rejects(
    relay.executeLocalCommand(leased({ action: 'resolve_gate', stepId: 'one', gateId: gOld.gateId, decision: 'reject', note: 'reject' }, 'control'), cfg, 'mock-pair'),
    { status: 409 }
  );
  assert.ok(gNew?.gateId);
  assert.equal(thread.steps[0].decisionGate.gateId, gNew.gateId);
  assert.equal(thread.steps[0].decisionGate.status, 'pending');
  assert.equal(thread.steps[0].state, 'blocked');

  // Submitting the real current new-gate succeeds, and identical retry is idempotent
  const resolved = await relay.executeLocalCommand(
    leased({ action: 'resolve_gate', stepId: 'one', gateId: gNew.gateId, decision: 'reject', note: 'reject' }, 'control'),
    cfg, 'mock-pair'
  );
  assert.equal(resolved.ok, true);
  assert.equal(resolved.gateId, gNew.gateId);
  assert.equal(thread.steps[0].state, 'skipped');

  const replayed = await relay.executeLocalCommand(
    leased({ action: 'resolve_gate', stepId: 'one', gateId: gNew.gateId, decision: 'reject', note: 'reject' }, 'control'),
    cfg, 'mock-pair'
  );
  assert.equal(replayed.ok, true);
  assert.equal(replayed.alreadyResolved, true);
});
