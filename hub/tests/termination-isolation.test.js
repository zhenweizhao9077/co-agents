'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { Readable } = require('node:stream');
const { setImmediate: nextTick } = require('node:timers/promises');
const collab = require('../collab');
const runner = require('../runner');
const broker = require('../interactive-broker');
const dsh = require('../connectors/dsh');
const { AcpClient } = require('../connectors/acp-core');
const dshAcp = require('../connectors/dsh-acp');

const config = { agents: [
  { id: 'dsh', type: 'dsh', name: 'DSH' },
  { id: 'codex-test', type: 'codex', name: 'Codex' },
  { id: 'claude-test', type: 'claude-code', name: 'Claude' },
  { id: 'wb-test', type: 'workbuddy', name: 'WorkBuddy' }
] };
const persistAndBroadcast = () => {};

function office(t, id, steps) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'co-terminate-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return {
    id, dir, title: id, status: 'running', agentIds: ['dsh'], messages: [],
    steps: steps.map((s, i) => ({
      id: 't' + (i + 1), agentId: 'dsh', kind: 'worker', label: 'worker', state: 'pending', ...s
    }))
  };
}

// Exercise the real request handler without opening a port, starting watchers or reading live state.
function localApi(collabThreads) {
  const filename = require.resolve('../server');
  const load = createRequire(filename);
  const state = { pairToken: 'test', collabThreads };
  let handle;
  const stubs = {
    './store': { loadState: () => state, saveState() {} },
    './dashboard-qa': {},
    fs: { readFileSync: () => JSON.stringify(config) },
    http: { createServer(fn) { handle = fn; return { listen() {} }; } }
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    __dirname: path.dirname(filename), require: id => stubs[id] || load(id),
    console, setInterval() {}, setTimeout() {}
  }, { filename });
  return async (id, route, body = {}) => {
    const req = Object.assign(Readable.from([JSON.stringify(body)]), {
      method: 'POST', url: '/api/threads/' + encodeURIComponent(id) + '/' + route,
      headers: { authorization: 'Bearer test' }, socket: { remoteAddress: '127.0.0.1' }
    });
    let status, data;
    await handle(req, { writeHead(code) { status = code; }, end(json) { data = JSON.parse(json); } });
    assert.equal(status, 200, JSON.stringify(data));
    return data;
  };
}

function fakeRuns(t) {
  const runs = [];
  t.mock.method(runner, 'executeAgent', (_, options) => {
    let finish;
    const promise = new Promise(resolve => { finish = resolve; });
    const run = { options, promise, finish, cancel: t.mock.fn(() => false) };
    runs.push(run);
    return run;
  });
  return runs;
}

test('terminate_all on an already finished office never cancels its completed DSH review', async t => {
  const a = office(t, 'collab-archive', ['done', 'skipped', 'abandoned', 'terminated'].map(state =>
    ({ state, sessionId: state, allSessionIds: ['past'] })));
  const cancel = t.mock.method(dsh, 'cancelDshSession');
  const post = localApi([a]);
  const result = await post(a.id, 'control', { action: 'terminate_all' });
  assert.equal(cancel.mock.callCount(), 0);
  assert.equal(result.terminatedCount, 0);
  assert.deepEqual(a.steps.map(s => s.state), ['done', 'skipped', 'abandoned', 'terminated']);
  // The non-ACP connector returns an object synchronously when no process exists.
  const native = await post('dsh:inactive', 'cancel');
  assert.equal(native.ok, false);
  assert.match(native.error, /DeepSeek/);
  cancel.mock.mockImplementationOnce(async () => { throw new Error('ACP unavailable'); });
  assert.equal((await post('dsh:unavailable', 'cancel')).ok, false);
});

test('cancel one office while the same agent and step ID in another office finish their DAG', async t => {
  const a = office(t, 'collab-1', [{ allSessionIds: ['peer', 'old'] }, { dependsOn: ['t1'] }]);
  const b = office(t, 'collab-10', [{}, { dependsOn: ['t1'] }]);
  const post = localApi([a, b]);
  const runs = fakeRuns(t);
  const cfg = { ...config, tokenLedgerPath: path.join(b.dir, 'ledger.json') };
  for (const thread of [a, b]) collab.scheduleCollab({ thread, config: cfg, persistAndBroadcast });
  runs[0].options.onSessionId('target');
  runs[1].options.onSessionId('peer');
  broker.startStream('dsh:peer', { label: 'busy' });
  const rid = broker.registerInteraction('dsh:peer', { kind: 'question', title: 'continue?' }, () => {});
  t.after(() => { broker.clearInteraction('dsh:peer'); broker.endStream('dsh:peer'); });
  const cancel = t.mock.method(dsh, 'cancelDshSession');
  const result = await post(a.id, 'cancel');
  await nextTick();
  assert.equal(result.terminatedCount, 2);
  assert.deepEqual(cancel.mock.calls.map(c => c.arguments[1]), ['target']);
  assert.equal(runs[0].cancel.mock.callCount(), 1);
  assert.equal(runs[1].cancel.mock.callCount(), 0);
  assert.equal(broker.getInteraction('dsh:peer')?.requestId, rid);
  assert.equal(broker.isStreaming('dsh:peer'), true);
  assert.equal(b.status, 'running');
  assert.equal(b.steps[0].state, 'active');
  runs[0].finish({ ok: false, sessionId: 'obsolete' });
  runs[1].finish({ ok: true, text: 'first result' });
  await nextTick();
  assert.equal(a.steps[0].sessionId, 'target');
  assert.equal(b.steps[1].state, 'active');
  runs[2].finish({ ok: true, text: 'second result' });
  await nextTick();
  assert.deepEqual(b.steps.map(s => s.state), ['done', 'done']);
  assert.equal(b.status, 'idle');
});

test('foreign session ownership and failing cancellations stay isolated', async t => {
  const a = office(t, 'collab-a', ['foreign', 'sibling', 'throw', 'reject', 'last'].map(sessionId =>
    ({ sessionId, state: 'paused' })));
  broker.setThreadContext('dsh:foreign', { parentThreadId: 'collab-b', stepId: 't1' });
  broker.setThreadContext('dsh:sibling', { parentThreadId: a.id, stepId: 'another' });
  const calls = [];
  const cancelChildSession = (_, sid) => {
    calls.push(sid);
    if (sid === 'throw') throw new Error('connector unavailable');
    if (sid === 'reject') return Promise.reject(new Error('connection closed'));
    return { ok: true };
  };
  collab.controlStep({ thread: a, config, action: 'terminate_all', cancelChildSession, persistAndBroadcast });
  await nextTick();
  assert.deepEqual(calls, ['throw', 'reject', 'last']);
  assert.equal(a.status, 'idle');
});

test('ACP handle cancels once, absorbs rejected requests and detaches from a reassigned session', async t => {
  const client = require('../connectors/dsh-acp');
  const thread = office(t, 'collab-acp', [{}, {}]);
  const args = { thread, config, persistAndBroadcast };
  const finish = [];
  t.mock.method(client, 'isAvailable', () => true);
  t.mock.method(client, 'sendPrompt', async ({ threadContext }) => ({
    ok: true, sessionId: 'acp-' + threadContext.stepId,
    promise: new Promise(resolve => finish.push(resolve))
  }));
  const cancel = t.mock.method(client, 'cancelSession', async () => { throw new Error('ACP offline'); });
  const fallback = t.mock.fn();
  collab.scheduleCollab(args);
  await nextTick();
  broker.setThreadContext('dsh:acp-t2', { parentThreadId: 'collab-other', stepId: 't2' });
  broker.startStream('dsh:acp-t2', { label: 'new owner' });
  t.after(() => broker.endStream('dsh:acp-t2'));
  collab.controlStep({ ...args, action: 'cancel_all', cancelChildSession: fallback });
  for (const resolve of finish) resolve({ ok: false, cancelled: true });
  await nextTick();
  assert.deepEqual(cancel.mock.calls.map(c => c.arguments), [['dsh', 'acp-t1']]);
  assert.equal(fallback.mock.callCount(), 0);
  assert.equal(broker.isStreaming('dsh:acp-t2'), true);
  assert.equal(broker.getThreadContext('dsh:acp-t2').parentThreadId, 'collab-other');
});

test('a delayed Codex interrupt cannot kill a replacement process with the same session ID', async t => {
  const { ACTIVE_RUNS } = require('../connectors/codex');
  const appServer = require('../connectors/codex-appserver');
  const id = 'codex-test:reuse';
  const replacement = { proc: { kill: t.mock.fn() } };
  ACTIVE_RUNS.set(id, { proc: { kill: t.mock.fn() } });
  t.after(() => ACTIVE_RUNS.delete(id));
  t.mock.method(appServer, 'getClient', () => ({
    async cancelTurn() {
      await nextTick();
      ACTIVE_RUNS.set(id, replacement);
      return { ok: true };
    }
  }));
  const post = localApi([]);
  const result = await post(id, 'cancel');
  assert.equal(result.cancelled, true);
  assert.equal(replacement.proc.kill.mock.callCount(), 0);
  assert.equal(ACTIVE_RUNS.get(id), replacement);
});

test('stopping before Codex reports a session ID targets only the live process, even after skip', async t => {
  const codex = require('../connectors/codex');
  const processes = [];
  t.mock.method(codex, 'runCodexTask', () => {
    const proc = { kill: t.mock.fn(() => true) };
    processes.push(proc);
    return { proc };
  });
  const a = office(t, 'collab-early', [{ agentId: 'codex-test' }]);
  const b = office(t, 'collab-peer', [{ agentId: 'codex-test' }]);
  const args = { config, persistAndBroadcast };
  for (const thread of [a, b]) collab.scheduleCollab({ ...args, thread });
  t.after(() => collab.controlStep({ ...args, thread: b, action: 'terminate_all' }));
  collab.controlStep({ ...args, thread: a, action: 'skip', stepId: 't1' });
  collab.controlStep({ ...args, thread: a, action: 'terminate_all' });
  await nextTick();
  assert.equal(a.steps[0].state, 'skipped');
  assert.equal(processes[0].kill.mock.callCount(), 1);
  assert.equal(processes[1].kill.mock.callCount(), 0);
  assert.equal(b.steps[0].state, 'active');
});

test('a stop while ACP is starting follows the pending turn without falling back to a different session', async t => {
  const client = require('../connectors/dsh-acp');
  const thread = office(t, 'collab-starting', [{ allSessionIds: ['past'] }, {}]);
  const args = { thread, config, persistAndBroadcast };
  const ready = [];
  t.mock.method(client, 'isAvailable', () => true);
  t.mock.method(client, 'sendPrompt', () => new Promise(resolve => ready.push(resolve)));
  const cancel = t.mock.method(client, 'cancelSession', async () => ({ ok: true }));
  const fallback = t.mock.fn();
  collab.scheduleCollab(args);
  const result = collab.controlStep({ ...args, action: 'terminate_all', cancelChildSession: fallback });
  assert.equal(result.stopVerified, false);
  broker.setThreadContext('dsh:reassigned', { parentThreadId: 'collab-other', stepId: 't2' });
  ready[0]({ ok: true, sessionId: 'just-started', promise: Promise.resolve({ ok: false }) });
  ready[1]({ ok: true, sessionId: 'reassigned', promise: Promise.resolve({ ok: false }) });
  await nextTick();
  assert.deepEqual(cancel.mock.calls.map(c => c.arguments), [['dsh', 'just-started']]);
  assert.equal(fallback.mock.callCount(), 0);
  assert.equal(thread.steps[0].state, 'terminated');
  assert.equal(thread.steps[0].sessionId, undefined);
});

// Keep the real scheduler, runner, session load lock, turn ownership and cancellation.
// Only replace the ACP process and its wire protocol with controllable promises.
function inheritedTurn(t, kind, sid, onDispatch) {
  const client = new AcpClient({
    agentType: 'dsh', displayName: 'DSH', dialect: { resolveApprovalMode: () => 'default' }
  });
  const prompts = [];
  const cancels = [];
  const settings = [];
  let releaseLoad, finishPrompt;
  const load = new Promise(resolve => { releaseLoad = resolve; });
  const prompt = new Promise(resolve => { finishPrompt = resolve; });
  client.proc = {};
  client.isAvailable = () => true;
  client.ensureStarted = async () => {};
  client.rpc = async (method, params) => {
    if (method === 'session/resume') return load;
    if (method === 'session/set_model' || method === 'session/set_mode') {
      settings.push(method);
      return {};
    }
    if (method === 'session/prompt') {
      prompts.push(params.sessionId);
      onDispatch?.();
      return prompt;
    }
    throw new Error('Unexpected ACP request: ' + method);
  };
  client.notify = (method, params) => cancels.push([method, params.sessionId]);
  t.mock.method(dshAcp, 'getClientForAudience', () => client);

  const thread = office(t, 'collab-' + sid, [{ state: 'done', sessionId: sid }]);
  const tid = 'dsh:' + sid;
  const agent = { ...config.agents[0], defaultModel: 'test-model' };
  const cfg = { agents: [agent], tokenLedgerPath: path.join(thread.dir, 'ledger.json') };
  const args = { thread, config: cfg, persistAndBroadcast };
  const fallback = t.mock.fn();
  const stop = () => collab.controlStep({ ...args, action: 'terminate_all', cancelChildSession: fallback });
  broker.setThreadContext(tid, { parentThreadId: thread.id, stepId: 't1' });
  t.after(async () => {
    if (!thread.cancelled) stop();
    releaseLoad({});
    finishPrompt({ stopReason: 'cancelled' });
    await nextTick();
    broker.clearInteraction(tid);
    broker.endStream(tid);
  });
  if (kind === 'followup') {
    collab.handleCollabMessage({ ...args, text: 'continue', targetStepId: 't1' });
  } else {
    thread.steps.push({
      id: 't2', agentId: 'dsh', kind: 'worker', label: 'next', state: 'pending',
      dependsOn: ['t1'], reuseWarmSession: true
    });
    collab.scheduleCollab(args);
  }
  return { thread, tid, client, agent, settings, prompts, cancels, fallback, stop, releaseLoad };
}

for (const kind of ['reuseWarmSession', 'followup']) {
  test(kind + ': termination during ACP loading prevents dispatch and preserves the previous owner', async t => {
    const sid = 'loading-' + kind;
    const run = inheritedTurn(t, kind, sid);
    await nextTick();
    const [previous, current] = run.thread.steps;
    assert.equal(current.sessionId, sid);
    assert.equal(current.state, 'active');
    assert.equal(run.client.loadingSessions.has(sid), true);
    assert.equal(broker.getThreadContext(run.tid).stepId, previous.id);

    const result = run.stop();
    assert.equal(result.terminatedCount, 1);
    assert.equal(result.stopVerified, false);
    run.releaseLoad({});
    await nextTick();

    assert.deepEqual(run.prompts, []);
    assert.deepEqual(run.cancels, []);
    assert.deepEqual(run.settings, []);
    assert.equal(run.fallback.mock.callCount(), 0);
    assert.equal(run.client.loadingSessions.has(sid), false);
    assert.equal(run.client.activeTurns.has(sid), false);
    assert.equal(broker.isStreaming(run.tid), false);
    assert.equal(broker.getThreadContext(run.tid).stepId, previous.id);
    assert.deepEqual(run.thread.steps.map(s => s.state), ['done', 'terminated']);

    // The load succeeded. The next caller must still apply its own defaults.
    await run.client.ensureSessionLoaded(sid, run.thread.dir, run.agent);
    assert.deepEqual(run.settings, ['session/set_model', 'session/set_mode']);
  });
}

for (const owner of ['original turn', 'same-step retry', 'other office']) {
  test('termination between ACP dispatch and runner binding: ' + owner, async t => {
    const sid = 'dispatched-' + owner.replaceAll(' ', '-');
    const replacement = Symbol('replacement turn');
    let requestId;
    const run = inheritedTurn(t, 'reuseWarmSession', sid, () => {
      // The prompt has been written, but sendPrompt has not yet returned its handle.
      if (owner === 'other office') {
        broker.setThreadContext(run.tid, { parentThreadId: 'collab-peer', stepId: 't2' });
      }
      if (owner === 'same-step retry') run.client.activeTurns.set(sid, replacement);
      requestId = broker.registerInteraction(run.tid, { kind: 'question', title: 'continue?' }, () => {});
      run.stop();
    });
    run.releaseLoad({});
    await nextTick();
    assert.deepEqual(run.prompts, [sid]);
    assert.equal(run.thread.steps[1].state, 'terminated');
    assert.equal(run.fallback.mock.callCount(), 0);
    if (owner === 'original turn') {
      assert.deepEqual(run.cancels, [['session/cancel', sid]]);
      assert.equal(run.client.activeTurns.has(sid), false);
      assert.equal(broker.getInteraction(run.tid), null);
      assert.equal(broker.isStreaming(run.tid), false);
    } else {
      assert.deepEqual(run.cancels, []);
      assert.equal(run.client.activeTurns.has(sid), true);
      assert.equal(broker.getInteraction(run.tid)?.requestId, requestId);
      assert.equal(broker.isStreaming(run.tid), true);
      if (owner === 'same-step retry') assert.equal(run.client.activeTurns.get(sid), replacement);
      else assert.equal(broker.getThreadContext(run.tid).parentThreadId, 'collab-peer');
    }
  });
}

test('late callbacks after partial termination cannot overwrite a resumed step or release its handle', async t => {
  const thread = office(t, 'collab-retry', [{}, {}]);
  const cfg = { ...config, tokenLedgerPath: path.join(thread.dir, 'ledger.json') };
  const args = { thread, config: cfg, persistAndBroadcast, stepId: 't1' };
  const runs = fakeRuns(t);
  collab.scheduleCollab(args);
  collab.controlStep({ ...args, action: 'terminate_step' });
  assert.equal(thread.steps[0].state, 'terminated');
  collab.controlStep({ ...args, action: 'resume' });
  runs[2].options.onSessionId('new');
  runs[0].options.onSessionId('stale');
  runs[0].options.onProgress('stale');
  runs[0].finish({ ok: false, cancelled: true, sessionId: 'stale' });
  await nextTick();
  assert.equal(thread.steps[0].sessionId, 'new');
  assert.notEqual(thread.steps[0].progress, 'stale');
  assert.equal(thread.steps[0].state, 'active');
  collab.controlStep({ ...args, action: 'terminate_steps', payload: { stepIds: ['t1'] } });
  assert.equal(runs[2].cancel.mock.callCount(), 1);
  assert.equal(runs[1].cancel.mock.callCount(), 0);
  runs[2].finish({ ok: false, cancelled: true });
  runs[1].finish({ ok: true, text: 'sibling completed' });
  await nextTick();
  assert.deepEqual(thread.steps.map(s => s.state), ['terminated', 'done']);
});

test('new ACP session: termination during session/new skips defaults, context binding and prompt dispatch', async t => {
  const client = new AcpClient({
    agentType: 'dsh', displayName: 'DSH', dialect: { resolveApprovalMode: () => 'default' }
  });
  const rpcs = [];
  let releaseNew;
  const newSession = new Promise(resolve => { releaseNew = resolve; });
  client.proc = {};
  client.isAvailable = () => true;
  client.ensureStarted = async () => {};
  client.rpc = async method => {
    rpcs.push(method);
    if (method === 'session/new') return newSession;
    return {};
  };
  t.mock.method(dshAcp, 'getClientForAudience', () => client);

  const thread = office(t, 'collab-fresh-acp', [{}]);
  const agent = { ...config.agents[0], defaultModel: 'test-model' };
  const cfg = { agents: [agent], tokenLedgerPath: path.join(thread.dir, 'ledger.json') };
  const args = { thread, config: cfg, persistAndBroadcast };
  const fallback = t.mock.fn();
  collab.scheduleCollab(args);
  await nextTick();

  const res = collab.controlStep({ ...args, action: 'terminate_all', cancelChildSession: fallback });
  assert.equal(res.terminatedCount, 1);
  assert.equal(res.stopVerified, false);

  releaseNew({ sessionId: 'fresh-acp-sid' });
  await nextTick();

  assert.deepEqual(rpcs, ['session/new']);
  assert.equal(fallback.mock.callCount(), 0);
  assert.equal(client.activeTurns.has('fresh-acp-sid'), false);
  assert.equal(broker.getThreadContext('dsh:fresh-acp-sid'), null);
  assert.equal(broker.isStreaming('dsh:fresh-acp-sid'), false);
  assert.equal(thread.steps[0].state, 'terminated');
  assert.equal(thread.steps[0].sessionId, undefined);
});

test('abandon detaches handle watchdog without cancelling; pause respects foreign session ownership', async t => {
  const handles = [];
  t.mock.method(runner, 'executeAgent', () => {
    const h = {
      promise: new Promise(() => {}),
      detach: t.mock.fn(() => false),
      cancel: t.mock.fn(() => false)
    };
    handles.push(h);
    return h;
  });

  const a = office(t, 'collab-abandon', [{}]);
  const cfg = { ...config, tokenLedgerPath: path.join(a.dir, 'ledger.json') };
  collab.scheduleCollab({ thread: a, config: cfg, persistAndBroadcast });
  collab.controlStep({ thread: a, stepId: 't1', action: 'abandon', config: cfg, persistAndBroadcast });
  assert.equal(a.steps[0].state, 'abandoned');
  assert.equal(handles[0].detach.mock.callCount(), 1);
  assert.equal(handles[0].cancel.mock.callCount(), 0);

  const b = office(t, 'collab-pause-foreign', [{ sessionId: 'reassigned-pause-sid' }]);
  const tid = 'dsh:reassigned-pause-sid';
  collab.scheduleCollab({ thread: b, config: cfg, persistAndBroadcast });
  broker.setThreadContext(tid, { parentThreadId: 'collab-peer-owner', stepId: 't1' });
  broker.startStream(tid, { label: 'peer running' });
  const rid = broker.registerInteraction(tid, { kind: 'question', title: 'peer?' }, () => {});
  t.after(() => { broker.clearInteraction(tid); broker.endStream(tid); });
  const fallback = t.mock.fn();
  collab.controlStep({ thread: b, stepId: 't1', action: 'pause', config: cfg, cancelChildSession: fallback, persistAndBroadcast });
  assert.equal(b.steps[0].state, 'paused');
  assert.equal(handles[1].detach.mock.callCount(), 1);
  assert.equal(handles[1].cancel.mock.callCount(), 0);
  assert.equal(fallback.mock.callCount(), 0);
  assert.equal(broker.getInteraction(tid)?.requestId, rid);
  assert.equal(broker.isStreaming(tid), true);
});

test('Antigravity fallback does not leak watcher when cancelled during dispatch', async t => {
  const agyConnector = require('../connectors/antigravity');
  const agyAcp = require('../connectors/antigravity-acp');
  let releaseSend;
  t.mock.method(agyAcp, 'isAvailable', () => false);
  t.mock.method(agyConnector, 'getAntigravityMessages', () => ({ messages: [] }));
  t.mock.method(agyConnector, 'sendAntigravityMessage', () => new Promise(r => { releaseSend = r; }));
  const watch = t.mock.method(agyConnector, 'watchAntigravityReply', () => () => {});

  const h = runner.executeAgent({ id: 'antigravity', type: 'antigravity', name: 'AGY' }, {
    prompt: 'check', cwd: os.tmpdir(), resumeId: 'conv-fallback-cancel'
  });
  await nextTick();
  h.cancel();
  releaseSend({ ok: true });
  await nextTick();
  assert.equal(watch.mock.callCount(), 0);
});

test('Codex cancelled run never wipes a replacement retry or triggers writer-lock unlock', async t => {
  const codex = require('../connectors/codex');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'co-codex-stub-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const stubBin = path.join(tmpDir, 'fake-codex.js');
  // Registers SIGTERM handler and emits active-writer lock stderr before signalling ready.
  fs.writeFileSync(stubBin, [
    `#!${process.execPath}`,
    'process.on("SIGTERM", () => setTimeout(() => process.exit(1), 25));',
    'process.stderr.write("already has an active writer\\n", () => {',
    '  process.stdout.write(JSON.stringify({ type: "progress" }) + "\\n");',
    '});',
    'setTimeout(() => process.exit(1), 5000);'
  ].join('\n'), { mode: 0o755 });

  const sid = 'codex-race-sid';
  const tid = `codex-test:${sid}`;
  const replacement = { proc: { kill: t.mock.fn() }, agentId: 'codex-test', sessionId: sid };
  let markReady, donePayload;
  const readyPromise = new Promise(resolve => { markReady = resolve; });
  const donePromise = new Promise(resolve => { donePayload = resolve; });
  const run = codex.runCodexTask(
    { id: 'codex-test', type: 'codex', name: 'Codex', binary: stubBin, codexHome: tmpDir },
    { prompt: 'hi', cwd: tmpDir, resumeId: sid, onEvent: () => markReady(), onDone: donePayload }
  );
  t.after(() => codex.ACTIVE_RUNS.delete(tid));

  await readyPromise;
  assert.equal(run.cancel(), true);
  codex.ACTIVE_RUNS.set(tid, replacement);
  const res = await donePromise;
  assert.equal(res.code, 1);
  assert.match(res.lastText, /已取消/);
  assert.equal(codex.ACTIVE_RUNS.get(tid), replacement);
  assert.equal(replacement.proc.kill.mock.callCount(), 0);
});

test('Claude Code late exit after cancel preserves replacement retry process, approval and stream', async t => {
  const claude = require('../connectors/claude-code');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'co-claude-stub-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const stubBin = path.join(tmpDir, 'fake-claude.js');
  fs.writeFileSync(stubBin, [
    `#!${process.execPath}`,
    'process.on("SIGTERM", () => setTimeout(() => process.exit(130), 25));',
    'process.stdout.write(JSON.stringify({ type: "assistant", session_id: "cc-retry-race", message: { content: [{ type: "text", text: "ready" }] } }) + "\\n");',
    'setTimeout(() => process.exit(0), 5000);'
  ].join('\n'), { mode: 0o755 });

  // Prevent test runs from mutating hub/data/claude-sessions.json on disk.
  const origWrite = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (filePath, ...rest) => {
    if (String(filePath).endsWith('claude-sessions.json')) return;
    return origWrite.call(fs, filePath, ...rest);
  });

  const sid = 'cc-retry-race';
  const tid = `claude-test:${sid}`;
  let markReady;
  const readyPromise = new Promise(resolve => { markReady = resolve; });
  const run1 = await claude.sendPrompt(
    { id: 'claude-test', type: 'claude-code', name: 'Claude', binary: stubBin },
    { sessionId: sid, cwd: tmpDir, text: 'first turn', onProgress: () => markReady() }
  );
  t.after(() => {
    claude.ACTIVE_PROCS.delete(sid);
    broker.clearInteraction(tid);
    broker.endStream(tid);
  });

  await readyPromise;
  assert.equal(run1.cancel(), true);
  const replacement = { proc: { kill: t.mock.fn() }, agentId: 'claude-test', sessionId: sid };
  claude.ACTIVE_PROCS.set(sid, replacement);
  broker.startStream(tid, { label: 'second turn running' });
  const rid = broker.registerInteraction(tid, { kind: 'permission', title: 'approve?' }, () => {});

  const res = await run1.promise;
  assert.equal(res.ok, false);
  assert.equal(claude.ACTIVE_PROCS.get(sid), replacement);
  assert.equal(broker.getInteraction(tid)?.requestId, rid);
  assert.equal(broker.isStreaming(tid), true);
});

test('cancelNativeAgentSession absorbs throws from claude-code and workbuddy connectors', async t => {
  const claude = require('../connectors/claude-code');
  const workbuddy = require('../connectors/workbuddy');
  t.mock.method(claude, 'cancelClaudeSession', () => { throw new Error('claude offline'); });
  t.mock.method(workbuddy, 'cancelWorkBuddySession', () => { throw new Error('workbuddy offline'); });
  const post = localApi([]);
  const r1 = await post('claude-test:boom', 'cancel');
  const r2 = await post('wb-test:boom', 'cancel');
  assert.equal(r1.cancelled, false);
  assert.equal(r2.cancelled, false);
});
