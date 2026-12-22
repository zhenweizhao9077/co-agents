'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

test('1. Native RFC 8291 Web Push encrypts aes128gcm payload & signs RFC 8292 VAPID ES256 header', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'co-agents-webpush-'));
  process.env.CO_AGENTS_DATA_DIR = tmpDir;
  delete require.cache[require.resolve('../store')];
  delete require.cache[require.resolve('../web-push')];
  const webPush = require('../web-push');

  try {
    const vapid = webPush.ensureVapidKeys();
    assert.equal(webPush.b64urlDecode(vapid.publicKey).length, 65, 'VAPID public key must be 65-byte uncompressed P-256');

    const uaEcdh = crypto.createECDH('prime256v1');
    const uaPub = webPush.b64urlEncode(uaEcdh.generateKeys());
    const authSecret = webPush.b64urlEncode(crypto.randomBytes(16));

    const message = JSON.stringify({ title: '🛡️ Approval Needed', body: 'git push origin main', threadId: 'claude-code:s1' });
    const encrypted = webPush.encryptAes128GcmPayload(message, uaPub, authSecret);
    const decrypted = webPush.decryptAes128GcmPayload(encrypted, uaEcdh, authSecret);
    assert.equal(decrypted, message, 'RFC 8291 aes128gcm round-trip must match byte-for-byte');

    let capturedReq = null;
    webPush.addSubscription({
      endpoint: 'https://push.example.com/send/sub-123',
      keys: { p256dh: uaPub, auth: authSecret }
    }, { userAgent: 'UnitTest-PWA' });

    const res = await webPush.sendNotificationToAll(
      { title: 'Test Push', body: 'Hello from Co_Agents' },
      {
        subject: 'mailto:test@example.com',
        fetchImpl: async (url, opts) => {
          capturedReq = { url, opts };
          return { status: 201 };
        }
      }
    );

    assert.equal(res.sent, 1);
    assert.ok(capturedReq);
    assert.equal(capturedReq.opts.headers['Content-Encoding'], 'aes128gcm');
    assert.match(capturedReq.opts.headers.Authorization, /^vapid t=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+, k=[A-Za-z0-9_-]+$/);
    const pushBodyJson = JSON.parse(webPush.decryptAes128GcmPayload(capturedReq.opts.body, uaEcdh, authSecret));
    assert.equal(pushBodyJson.title, 'Test Push');
  } finally {
    delete process.env.CO_AGENTS_DATA_DIR;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('2. Telegram Bridge enforces /pair Owner lock, dispatches tasks, pushes Needs You cards & resolves inline callbacks', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'co-agents-tg-'));
  process.env.CO_AGENTS_DATA_DIR = tmpDir;
  delete require.cache[require.resolve('../store')];
  delete require.cache[require.resolve('../telegram-bridge')];
  const { EventEmitter } = require('node:events');
  const { startTelegramBridge } = require('../telegram-bridge');

  const fakeBroker = new EventEmitter();
  const tgCalls = [];
  const hubCalls = [];
  let pendingUpdates = [
    // 1. Unauthorized message before pairing -> must be rejected
    { update_id: 1, message: { message_id: 10, from: { id: 999 }, chat: { id: 999 }, text: 'run rm -rf' } },
    // 2. Owner pairs with valid hub pairToken
    { update_id: 2, message: { message_id: 11, from: { id: 777 }, chat: { id: 777 }, text: '/pair secret-pair-token' } },
    // 3. Owner dispatches a task
    { update_id: 3, message: { message_id: 12, from: { id: 777 }, chat: { id: 777 }, message_thread_id: 42, text: 'Fix login race condition' } }
  ];

  let nextMsgId = 100;
  let bridge = null;

  const mockFetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('/botTEST_TOKEN/')) {
      const method = u.split('/botTEST_TOKEN/')[1];
      const body = opts.body ? JSON.parse(opts.body) : {};
      if (method === 'getUpdates') {
        if (pendingUpdates.length) {
          const batch = pendingUpdates.splice(0);
          return { ok: true, status: 200, json: async () => ({ ok: true, result: batch }) };
        }
        await new Promise(r => setTimeout(r, 40));
        return { ok: true, status: 200, json: async () => ({ ok: true, result: [] }) };
      }
      tgCalls.push({ method, body });
      return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: ++nextMsgId } }) };
    }

    // Mock local Hub calls
    const body = opts.body ? JSON.parse(opts.body) : null;
    hubCalls.push({ url: u, method: opts.method, headers: opts.headers, body });
    if (u.endsWith('/api/war-room/dispatch')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, threadId: 'claude-code:sess-1', routeSummary: 'L1 -> Claude Code' }) };
    }
    if (u.endsWith('/api/threads/claude-code%3Asess-1/respond')) {
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, status: 'running', title: 'Fix login race' }) };
  };

  try {
    bridge = startTelegramBridge({
      config: { telegram: { enabled: true, botToken: 'TEST_TOKEN' } },
      hubPort: 34210,
      broker: fakeBroker,
      getPairToken: () => 'secret-pair-token',
      deps: { fetchImpl: mockFetch, internalAuthToken: 'caint_test', pollTimeoutSeconds: 0 }
    });

    await new Promise(r => setTimeout(r, 120));

    assert.equal(bridge.getState().paired, true, 'Owner must be paired after valid /pair');
    assert.ok(tgCalls.some(c => c.method === 'sendMessage' && String(c.body.text).includes('Unauthorized')), 'Unpaired stranger blocked');
    assert.equal(hubCalls.filter(c => c.url.endsWith('/api/war-room/dispatch')).length, 1, 'Only paired Owner dispatch reached Hub');

    // Emit a Needs You permission request from broker
    fakeBroker.emit('change', {
      type: 'interaction_registered',
      threadId: 'claude-code:sess-1',
      agentId: 'claude-code',
      requestId: 'req-approve-1',
      kind: 'permission',
      title: 'Claude Code requests Bash',
      detail: 'npm test',
      options: [
        { id: 'allow_once', label: 'Allow Once' },
        { id: 'reject_once', label: 'Deny' }
      ]
    });

    await new Promise(r => setTimeout(r, 60));
    const approvalCard = tgCalls.find(c => c.method === 'sendMessage' && String(c.body.text).includes('Permission Approval'));
    assert.ok(approvalCard, 'Telegram pushed interactive approval card');

    // Simulate Owner tapping Allow Once button on phone
    pendingUpdates.push({
      update_id: 4,
      callback_query: {
        id: 'cbq-1',
        from: { id: 777 },
        message: { message_id: 103, chat: { id: 777 }, text: approvalCard.body.text },
        data: 'ix:req-approve-1:0'
      }
    });

    await new Promise(r => setTimeout(r, 120));
    const respondCall = hubCalls.find(c => c.url.endsWith('/api/threads/claude-code%3Asess-1/respond'));
    assert.ok(respondCall, 'Button tap invoked /api/threads/:id/respond');
    assert.equal(respondCall.body.requestId, 'req-approve-1');
    assert.equal(respondCall.body.optionId, 'allow_once');
  } finally {
    bridge?.stop();
    delete process.env.CO_AGENTS_DATA_DIR;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('3. Official Claude Code connector never injects internal gateway URLs or hardcoded fake tokens', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'connectors', 'claude-code.js'), 'utf8');
  assert.equal(src.includes('127.0.0.1:8790'), false, 'Must not hardcode private local gateway port');
  assert.equal(src.includes('ferry'), false, 'Must not hardcode internal auth tokens');
  const settings = require('../agent-settings');
  assert.equal(settings.BUILTIN_MODEL_CATALOGS['claude-code'].defaultModel, 'sonnet', 'Defaults to official Claude sonnet alias');
});

test('4. Portable Cloud Relay Core pairs machine, stores E2EE encrypted snapshot & wakes long-polling on command', async () => {
  const { startSelfHostedRelay } = await import('../../cloud-relay-worker/node-server.mjs');
  const e2ee = require('../e2ee');

  const relay = await startSelfHostedRelay({ port: 0, host: '127.0.0.1', apiKey: 'relay-test-secret' });
  try {
    const authHeaders = { 'Content-Type': 'application/json', Authorization: 'Bearer relay-test-secret' };

    // 1. Unauthorized request rejected
    const unauth = await fetch(`${relay.url}/api/relay/machines`);
    assert.equal(unauth.status, 401);

    // 2. Mint 1-time pairing ticket
    const tRes = await fetch(`${relay.url}/api/relay/ticket`, { method: 'POST', headers: authHeaders }).then(r => r.json());
    assert.equal(tRes.ok, true);

    // 3. Machine claims pairing ticket
    const machineSecret = crypto.randomBytes(32).toString('hex');
    const pRes = await fetch(`${relay.url}/openapi/relay/machine/pair`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ ticket: tRes.ticket, machineName: 'Test-Mac', machineSecret })
    }).then(r => r.json());
    assert.equal(pRes.ok, true);
    assert.match(pRes.machineId, /^mac_/);

    // 4. Machine uploads E2EE encrypted snapshot
    const e2eeKey = e2ee.generateKey();
    const plainSnap = { agents: [{ id: 'claude-code', name: 'Claude Code' }], threads: [], needsYou: [] };
    const encryptedSnap = e2ee.encryptEnvelope(plainSnap, e2eeKey);

    const hb = await fetch(`${relay.url}/openapi/relay/machine/heartbeat`, {
      method: 'POST',
      headers: { ...authHeaders, 'x-coagents-machine-secret': machineSecret },
      body: JSON.stringify({ machineId: pRes.machineId, version: '2.2.0-e2ee', snapshot: encryptedSnap })
    }).then(r => r.json());
    assert.equal(hb.ok, true);

    // Verify relay only holds ciphertext
    const snapRes = await fetch(`${relay.url}/api/relay/snapshot`, { headers: authHeaders }).then(r => r.json());
    assert.equal(snapRes.snapshot.__e2ee, 'v1');
    assert.deepEqual(e2ee.decryptEnvelope(snapRes.snapshot, e2eeKey), plainSnap);

    // 5. Machine starts long-polling while mobile dispatches a command -> 0ms instant wakeup & receipt round-trip
    const pollPromise = fetch(`${relay.url}/openapi/relay/machine/poll`, {
      method: 'POST',
      headers: { ...authHeaders, 'x-coagents-machine-secret': machineSecret },
      body: JSON.stringify({ machineId: pRes.machineId, maxCommands: 3, holdMs: 5000 })
    }).then(r => r.json());

    await new Promise(r => setTimeout(r, 40));

    const mobileCmdPromise = fetch(`${relay.url}/api/relay/command`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        machineId: pRes.machineId,
        method: 'POST',
        path: '/api/war-room/dispatch',
        body: e2ee.encryptEnvelope({ text: 'hello via e2ee' }, e2eeKey)
      })
    }).then(r => r.json());

    const polled = await pollPromise;
    assert.equal(polled.commands.length, 1);
    const leasedCmd = polled.commands[0];
    assert.equal(e2ee.decryptEnvelope(leasedCmd.body, e2eeKey).text, 'hello via e2ee');

    // Machine posts encrypted receipt
    await fetch(`${relay.url}/openapi/relay/machine/result`, {
      method: 'POST',
      headers: { ...authHeaders, 'x-coagents-machine-secret': machineSecret },
      body: JSON.stringify({
        machineId: pRes.machineId,
        commandId: leasedCmd.id,
        leaseToken: leasedCmd.leaseToken,
        status: 'succeeded',
        result: e2ee.encryptEnvelope({ ok: true, threadId: 'claude-code:e2e' }, e2eeKey)
      })
    });

    const mobileOut = await mobileCmdPromise;
    assert.equal(mobileOut.ok, true);
    assert.equal(e2ee.decryptEnvelope(mobileOut.result, e2eeKey).threadId, 'claude-code:e2e');
  } finally {
    await relay.close();
  }
});
