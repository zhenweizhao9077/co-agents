'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const broker = require('../interactive-broker');
const { dialect: agyDialect, parseRelativeResetWaitMs } = require('../connectors/dialects/antigravity');
const { dialect: wbDialect, parseShellStreams } = require('../connectors/dialects/workbuddy');
const dshAcp = require('../connectors/dsh-acp');
const collab = require('../collab');
const worktreeMgr = require('../worktree');
const quotaMonitor = require('../quota-monitor');
const hibernation = require('../hibernation');
const botMemory = require('../bot-memory');
const botsMgr = require('../bots');
const e2ee = require('../e2ee');
const mcpServer = require('../mcp-server');

test('1. Antigravity Dialect: interaction_* question, security warning, tool normalization & quota parsing', () => {
  // interaction_* must become a question with allowAutoApprove=false
  const qReq = agyDialect.classifyServerRequest('session/request_permission', {
    sessionId: 's1',
    toolCall: { toolCallId: 'interaction_123', title: '选择数据库引擎' },
    options: [{ optionId: 'pg', name: 'PostgreSQL' }, { optionId: 'sqlite', name: 'SQLite' }]
  }, { mapOptionLabel: o => ({ label: o.name, style: 'secondary' }), summarizeToolInput: () => 'choose' });
  assert.equal(qReq.payload.kind, 'question');
  assert.equal(qReq.payload.allowAutoApprove, false);
  assert.deepEqual(qReq.buildResult({ optionId: 'pg' }), { outcome: { outcome: 'selected', optionId: 'pg' } });

  // agy.security.warning extraction
  const pReq = agyDialect.classifyServerRequest('session/request_permission', {
    sessionId: 's1',
    toolCall: { toolCallId: 'tc_1', name: 'run_command', rawInput: { CommandLine: 'rm -rf /tmp/foo', Cwd: '/tmp' } },
    options: [{ optionId: 'allow_always', kind: 'allow_always', _meta: { 'agy.security.warning': { message: '高危全局放行警告' } } }]
  }, { mapOptionLabel: () => ({ label: '始终允许', style: 'secondary' }), summarizeToolInput: () => 'rm -rf /tmp/foo' });
  assert.equal(pReq.payload.kind, 'permission');
  assert.equal(pReq.payload.securityWarning, undefined);
  assert.equal(pReq.payload.upstreamSecurityHint, '高危全局放行警告');

  // Tool normalization
  const norm = agyDialect.normalizeToolUpdate({
    rawInput: { CommandLine: 'npm test', WorkingDirectory: '/repo' },
    rawOutput: { combinedOutput: 'PASS', exit_code: 0 }
  });
  assert.equal(norm.rawInput.command, 'npm test');
  assert.equal(norm.rawInput.cwd, '/repo');
  assert.equal(norm.rawOutput.stdout, 'PASS');
  assert.equal(norm.rawOutput.exitCode, 0);

  // Quota notice parsing
  assert.equal(parseRelativeResetWaitMs('Resets in 2h30m0s.'), (2 * 3600 + 30 * 60) * 1000);
  const now = 1_700_000_000_000;
  const parsed = agyDialect.parseQuotaNotice('⚠ Individual quota reached. Resets in 1h15m0s.', now);
  assert.equal(parsed.stopReason, 'rate_limit');
  assert.equal(parsed.resetsAt, now + 75 * 60 * 1000);
});

test('2. WorkBuddy/CodeBuddy Dialect: Bash stdout/stderr/exitCode normalization', () => {
  const streams = parseShellStreams('Stdout: hello\nStderr: boom\nExit Code: 2\nSignal: none');
  assert.deepEqual(streams, { stdout: 'hello', stderr: 'boom', exitCode: 2 });

  const norm = wbDialect.normalizeToolUpdate({
    status: 'completed',
    rawOutput: { type: 'text', text: 'Stdout: (empty)\nStderr: permission denied\nExit Code: 1\nSignal: null' },
    _meta: { 'codebuddy.ai/toolName': 'Bash', 'codebuddy.ai/rawResponse': { exitCode: 1 } }
  });
  assert.equal(norm.status, 'failed');
  assert.equal(norm.rawOutput.exitCode, 1);
  assert.equal(norm.rawOutput.stderr, 'permission denied');
});

test('3. Live DSH ACP handshake (dsh --profile acp) & Desktop provider overlay inheritance', async () => {
  const dshDialect = require('../connectors/dialects/dsh');
  assert.equal(dshDialect.expandHome('~/Desktop/Demo', '/Users/tester'), '/Users/tester/Desktop/Demo');
  assert.equal(dshDialect.expandHome('~', '/Users/tester'), '/Users/tester');

  const sampleDesktopPatch = [
    '- id: ui-chat',
    '  name: "@deepseek-ai/dsh-client-ui-chat"',
    '  config:',
    '    transcriptView: detailed',
    '- id: agent-default-model',
    '  name: "@deepseek-ai/dsh-agent-default-model"',
    '  config:',
    '    provider: openai',
    '    model: demo-model-v1',
    '- id: llm-pi-ai',
    '  name: "@deepseek-ai/dsh-llm-pi-ai"',
    '  config:',
    '    providers:',
    '      openai:',
    '        apiKeyEnv: OPENAI_API_KEY'
  ].join('\n');

  const acpOverlay = dshDialect.extractDesktopProviderOverlay(sampleDesktopPatch, 'acp');
  assert.ok(acpOverlay.includes('- id: agent-default-model'));
  assert.ok(acpOverlay.includes('- id: llm-pi-ai'));
  assert.ok(acpOverlay.includes('- id: acp'));
  assert.ok(acpOverlay.includes('provider: openai'));
  assert.ok(acpOverlay.includes('model: demo-model-v1'));
  assert.equal(acpOverlay.includes('ui-chat'), false, 'UI-only desktop blocks must not be injected into ACP');

  const tmpDshHome = fs.mkdtempSync(path.join(os.tmpdir(), 'coagents-dsh-home-'));
  try {
    fs.mkdirSync(path.join(tmpDshHome, 'profiles', 'desktop'), { recursive: true });
    fs.mkdirSync(path.join(tmpDshHome, 'profiles', 'acp'), { recursive: true });
    fs.writeFileSync(path.join(tmpDshHome, 'profiles', 'desktop', 'cordis.patch.yml'), sampleDesktopPatch, 'utf8');
    fs.writeFileSync(path.join(tmpDshHome, 'profiles', 'acp', 'cordis.patch.yml'), '[]\n', 'utf8');

    const patchArgs = dshDialect.buildDshProviderPatchArgs('acp', { dshHome: tmpDshHome, outDir: tmpDshHome });
    assert.equal(patchArgs.length, 2);
    assert.equal(patchArgs[0], '--patch');
    assert.equal(fs.existsSync(patchArgs[1]), true);

    // Explicit ACP profile override must be respected (no overlay forced)
    fs.writeFileSync(path.join(tmpDshHome, 'profiles', 'acp', 'cordis.patch.yml'), '- id: acp\n  config:\n    provider: custom\n', 'utf8');
    const skippedArgs = dshDialect.buildDshProviderPatchArgs('acp', { dshHome: tmpDshHome, outDir: tmpDshHome });
    assert.deepEqual(skippedArgs, []);
  } finally {
    fs.rmSync(tmpDshHome, { recursive: true, force: true });
  }

  if (!dshAcp.isAvailable()) return; // skip live handshake gracefully if DSH not installed
  const initRes = await dshAcp.ensureStarted();
  assert.equal(initRes.agentInfo?.name, 'deepseek-harness-acp');
  const life = dshAcp.getLifecycleInfo();
  assert.equal(life.running, true);
  assert.equal(life.activeTurns, 0);
  const shut = dshAcp.shutdown('test_cleanup');
  assert.equal(shut.ok, true);
  assert.equal(shut.stopped, true);
});

test('4. Collab Decision Gates, DAG Convergence, Circuit Breaker, Abandon, Switch Agent & Needs You Queue', () => {
  const cfg = {
    agents: [
      { id: 'codex-worker', name: 'Codex Worker', sub: 'Worker', type: 'codex' },
      { id: 'codex-personal', name: 'Codex', sub: '个人GPT', type: 'codex' }
    ]
  };
  const thread = collab.createCollabThread({
    agentIds: ['codex-worker', 'codex-personal'],
    dir: os.tmpdir(),
    prompt: '测试编排',
    mode: 'serial',
    useWorktree: false
  }, cfg);
  thread.steps[0].state = 'active';
  const noop = () => {};

  // Open Decision Gate
  const gRes = collab.openDecisionGate({
    thread,
    stepId: thread.steps[0].id,
    question: '是否改用 SQLite 持久化？',
    options: ['方案A: SQLite', '方案B: JSON 文件'],
    config: cfg,
    persistAndBroadcast: noop
  });
  assert.equal(gRes.ok, true);
  assert.equal(thread.steps[0].state, 'blocked');
  assert.equal(collab.evaluateDagConvergence(thread), 'stuck-blocked');

  // Appears in unified Needs You queue
  const queue = broker.getNeedsYouQueue({ collabThreads: [thread] });
  assert.equal(queue.some(q => q.kind === 'decision_gate' && q.id === gRes.gateId), true);

  // Stale or missing gateId must never resolve the current gate
  assert.equal(collab.resolveDecisionGate({
    thread,
    stepId: thread.steps[0].id,
    gateId: 'stale-gate',
    decision: 'reject',
    config: cfg,
    persistAndBroadcast: noop
  }).ok, false);
  assert.equal(thread.steps[0].decisionGate.status, 'pending');

  // Resolve Gate (reject -> skips step 0)
  const rRes = collab.resolveDecisionGate({
    thread,
    stepId: thread.steps[0].id,
    gateId: gRes.gateId,
    decision: 'reject',
    config: cfg,
    persistAndBroadcast: noop
  });
  assert.equal(rRes.ok, true);
  assert.equal(rRes.gateId, gRes.gateId);
  assert.equal(thread.steps[0].state, 'skipped');

  // Circuit breaker enforcement
  const step1 = thread.steps[1];
  step1.state = 'failed';
  step1.attempts = 3;
  step1.circuitBroken = true;
  const blockedRetry = collab.controlStep({ thread, stepId: step1.id, action: 'retry', config: cfg, persistAndBroadcast: noop });
  assert.equal(blockedRetry.ok, false);
  assert.equal(blockedRetry.circuitBroken, true);

  // Abandon fencing
  const abRes = collab.controlStep({ thread, stepId: step1.id, action: 'abandon', config: cfg, persistAndBroadcast: noop });
  assert.equal(abRes.ok, true);
  assert.equal(step1.state, 'abandoned');

  // Checkpoint update
  const cpRes = collab.updateStepCheckpoint({ thread, stepId: step1.id, status: 'in-review', comment: '完成接口自测', persistAndBroadcast: noop });
  assert.equal(cpRes.ok, true);
  assert.equal(step1.checkpoint.status, 'in-review');
});

test('5. MCP Server v3 tools: ask_decision_gate & update_checkpoint write artifacts cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coagents-mcp-'));
  try {
    const g = await mcpServer.handleToolCall('ask_decision_gate', {
      workspace: tmpDir,
      taskId: 't1',
      agent: 'dsh',
      question: '需要迁移旧数据吗？',
      options: ['需要', '不需要']
    });
    assert.match(g.content[0].text, /Decision Gate/);
    const gates = JSON.parse(fs.readFileSync(path.join(tmpDir, '.co_agents', 'GATES.json'), 'utf8'));
    assert.equal(gates.length, 1);
    assert.equal(gates[0].question, '需要迁移旧数据吗？');

    const cp = await mcpServer.handleToolCall('update_checkpoint', {
      workspace: tmpDir,
      taskId: 't1',
      agent: 'dsh',
      status: 'in-progress',
      comment: '已复现问题，正在编写单元测试'
    });
    assert.match(cp.content[0].text, /Checkpoint updated/);
    const cps = JSON.parse(fs.readFileSync(path.join(tmpDir, '.co_agents', 'CHECKPOINTS.json'), 'utf8'));
    assert.equal(cps.t1.status, 'in-progress');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('6. Worktree Setup Hook (.env symlink + .co_agents/setup.sh) & line-numbered Unified Diff (tracked + untracked)', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'coagents-wt-'));
  try {
    execFileSync('git', ['init'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@coagents.local'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'ignore' });
    fs.writeFileSync(path.join(repo, 'app.js'), 'const a = 1;\nconst b = 2;\n', 'utf8');
    fs.writeFileSync(path.join(repo, '.env'), 'DEMO_KEY=123\n', 'utf8');
    fs.mkdirSync(path.join(repo, '.co_agents'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.co_agents', 'setup.sh'), '#!/bin/bash\necho "hook-ok" > .hook_ran\n', { mode: 0o755 });
    execFileSync('git', ['add', 'app.js'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' });

    const wt = worktreeMgr.createWorktree(repo, { threadId: 'collab-1', taskId: 't1', agentId: 'codex-worker' });
    assert.equal(wt.ok, true);
    assert.equal(fs.existsSync(path.join(wt.path, '.env')), true);
    assert.equal(wt.setupHook.ran, true);
    assert.equal(wt.setupHook.ok, true);
    assert.equal(fs.readFileSync(path.join(wt.path, '.hook_ran'), 'utf8').trim(), 'hook-ok');

    // Modify tracked file + create untracked file
    fs.writeFileSync(path.join(wt.path, 'app.js'), 'const a = 1;\nconst b = 42;\nconst c = 3;\n', 'utf8');
    fs.writeFileSync(path.join(wt.path, 'new-util.js'), 'module.exports = 99;\n', 'utf8');

    const diff = worktreeMgr.getWorktreeDiff(wt.path, wt.baseBranch);
    assert.equal(diff.ok, true);
    const appDiff = diff.files.find(f => f.path === 'app.js');
    const newDiff = diff.files.find(f => f.path === 'new-util.js');
    assert.ok(appDiff);
    assert.ok(newDiff);
    assert.equal(appDiff.additions, 2);
    assert.equal(appDiff.deletions, 1);
    assert.equal(newDiff.status, 'added');
    assert.equal(newDiff.hunks[0].lines[0].newLine, 1);

    const disc = worktreeMgr.discardWorktree(repo, wt.path, wt.branch);
    assert.equal(disc.ok, true);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('7. Bot Memory Engine: line-hash refs, owner rule protection & 25% max loss cap', () => {
  const md = [
    '# Bot MEMORY',
    '- 严禁自动合并到 main 分支（无日期 Owner 规则）',
    '- [2026-12-01] 接口 A 返回 500 已修复',
    '- [2026-12-02] 接口 B 延迟较高',
    '- [2026-12-03] 临时排查日志位置 /tmp/a.log',
    '- [2026-12-04] 项目使用 pnpm 12',
    '- [2026-12-05] 测试环境端口为 3210'
  ].join('\n');

  const snap = botMemory.parseMemorySnapshot(md);
  assert.equal(snap.facts.length, 6);
  assert.equal(snap.facts[0].ownerProtected, true);
  assert.equal(snap.facts[1].ownerProtected, false);

  // Attempt to retire owner-protected rule -> must be skipped!
  const ownerAttempt = botMemory.applyTidyUpOps(md, [{ op: 'retire', line: snap.facts[0].ref, reason: 'stale' }]);
  assert.equal(ownerAttempt.ok, true);
  assert.equal(ownerAttempt.removedCount, 0);
  assert.match(ownerAttempt.skipped[0], /Owner 保护/);

  // Attempt to retire 2/6 (33% > 25%) -> must be rejected by loss cap!
  const tooMany = botMemory.applyTidyUpOps(md, [
    { op: 'retire', line: snap.facts[1].ref, reason: 'done' },
    { op: 'retire', line: snap.facts[2].ref, reason: 'stale' }
  ]);
  assert.equal(tooMany.ok, false);
  assert.equal(tooMany.rejected, 'loss_cap_exceeded');

  // Valid retire of 1/6 (16.7% <= 25%) -> accepted & archived
  const valid = botMemory.applyTidyUpOps(md, [
    { op: 'retire', line: snap.facts[1].ref, reason: 'done' }
  ]);
  assert.equal(valid.ok, true);
  assert.equal(valid.removedCount, 1);
  assert.equal(valid.archived.length, 1);
  assert.equal(valid.nextMarkdown.includes('接口 A 返回 500 已修复'), false);
  assert.equal(valid.nextMarkdown.includes('严禁自动合并到 main 分支'), true);

  // Cron matcher sanity
  assert.equal(botsMgr.matchesCron('0 9 * * 1-5', new Date('2026-12-07T09:00:00')), true); // Monday 09:00
  assert.equal(botsMgr.matchesCron('0 9 * * 1-5', new Date('2026-12-06T09:00:00')), false); // Sunday
});

test('8. Quota Monitor & Hibernation Safety Gates', () => {
  const fakeCfg = {
    agents: [
      { id: 'codex-worker', name: 'Codex Worker', sub: 'Worker', type: 'codex', binary: process.execPath, enabled: true },
      { id: 'codex-personal', name: 'Codex', sub: '个人GPT', type: 'codex', binary: process.execPath, enabled: true },
      { id: 'antigravity', name: 'Antigravity', sub: 'IDE', type: 'antigravity', enabled: true }
    ]
  };
  quotaMonitor.recordQuotaEvent('antigravity', { status: 'rate_limited', resetsAt: Date.now() + 600000, message: 'Quota reached' });
  const roster = quotaMonitor.computeQuotaRoster(fakeCfg, { force: true });
  assert.equal(roster[0].agentId, 'antigravity'); // tightest sorted first
  assert.equal(roster[0].status, 'rate_limited');
  const workerSeat = roster.find(x => x.agentId === 'codex-worker');
  assert.deepEqual(workerSeat.fallbackAgentIds, ['codex-personal']);
  quotaMonitor.clearQuotaEvent('antigravity');

  // Hibernation safety gates
  let shutdownCalled = false;
  const mockClient = {
    activeTurns: 1,
    lastActivityAt: Date.now() - 60 * 60 * 1000,
    getLifecycleInfo() {
      return { agentType: 'mock', displayName: 'Mock', running: true, pid: 99999, activeTurns: this.activeTurns, pendingInteractions: 0, lastActivityAt: this.lastActivityAt, resumable: true };
    },
    shutdown() { shutdownCalled = true; return { ok: true, stopped: true }; }
  };
  hibernation.configure({ enabled: true, idleMinutes: 30, getClients: () => [mockClient], getCollabThreads: () => [] });
  // Must refuse when activeTurns > 0
  let res = hibernation.sweepNow();
  assert.equal(res[0].action, 'kept');
  assert.equal(res[0].reason, 'active_turns');
  assert.equal(shutdownCalled, false);
  // Once idle -> hibernates cleanly
  mockClient.activeTurns = 0;
  res = hibernation.sweepNow();
  assert.equal(res[0].action, 'hibernated');
  assert.equal(shutdownCalled, true);
});

test('9. E2EE v1: Node crypto <-> WebCrypto cross-runtime interoperability & tamper detection', async () => {
  const key = e2ee.generateKey();
  const payload = { hello: 'Co_Agents', secrets: ['token-123', '中文测试'], nested: { ok: true } };

  // Node encrypt -> Node decrypt
  const env = e2ee.encryptEnvelope(payload, key);
  assert.equal(e2ee.isEnvelope(env), true);
  assert.deepEqual(e2ee.decryptEnvelope(env, key), payload);

  // Tamper detection
  const tampered = { ...env, ct: Buffer.from('tampered').toString('base64') };
  assert.throws(() => e2ee.decryptEnvelope(tampered, key));

  // Cross-verify with WebCrypto API (exact same algorithm as cloud-app/client/src/pages/workbench/e2ee.ts)
  const subtle = globalThis.crypto.subtle;
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const km = await subtle.importKey('raw', enc.encode(key), { name: 'HKDF' }, false, ['deriveKey']);
  const aesKey = await subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode('co-agents-e2ee-v1-salt'), info: enc.encode('co-agents-e2ee-v1-aes256gcm') },
    km,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );

  // Decrypt Node-produced envelope in WebCrypto
  const ctBuf = Buffer.from(env.ct, 'base64');
  const tagBuf = Buffer.from(env.tag, 'base64');
  const combined = new Uint8Array(ctBuf.length + tagBuf.length);
  combined.set(ctBuf, 0);
  combined.set(tagBuf, ctBuf.length);
  const plainBuf = await subtle.decrypt(
    { name: 'AES-GCM', iv: Buffer.from(env.iv, 'base64'), additionalData: enc.encode('co-agents-e2ee-v1'), tagLength: 128 },
    aesKey,
    combined
  );
  assert.deepEqual(JSON.parse(dec.decode(plainBuf)), payload);

  // Encrypt in WebCrypto -> decrypt in Node
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const webOut = new Uint8Array(await subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode('co-agents-e2ee-v1'), tagLength: 128 },
    aesKey,
    enc.encode(JSON.stringify(payload))
  ));
  const webEnv = {
    __e2ee: 'v1',
    iv: Buffer.from(iv).toString('base64'),
    ct: Buffer.from(webOut.slice(0, webOut.length - 16)).toString('base64'),
    tag: Buffer.from(webOut.slice(webOut.length - 16)).toString('base64')
  };
  assert.deepEqual(e2ee.decryptEnvelope(webEnv, key), payload);
});

test('10. Antigravity defaultModel & approvalLevel (turbo) propagation through ACP client and hub config', async () => {
  const { AcpClient } = require('../connectors/acp-core');
  const agyAcp = require('../connectors/antigravity-acp');
  const agyDialectMod = require('../connectors/dialects/antigravity');

  // 1) Dialect normalization & config option mapping
  assert.equal(agyDialectMod.normalizeApprovalLevel('turbo'), 'turbo');
  assert.equal(agyDialectMod.normalizeApprovalLevel('always-proceed'), 'turbo');
  assert.equal(agyDialectMod.normalizeApprovalLevel('turbo-unsafe'), 'turbo-unsafe');
  assert.equal(agyDialectMod.resolveApprovalMode('turbo'), 'default');
  assert.equal(agyDialectMod.resolveApprovalMode('auto'), 'auto');
  assert.equal(agyDialectMod.resolveApprovalMode('request-review'), 'default');
  assert.deepEqual(agyDialectMod.buildModelConfigOptions('gemini-2.5-pro-xhigh'), [
    { configId: 'model', value: 'gemini-2.5-pro' },
    { configId: 'thought_level', value: 'xhigh' }
  ]);

  // 2) antigravity-acp resolveLaunch adds --dangerously-skip-permissions ONLY for explicit turbo-unsafe
  const turboSpec = agyAcp.resolveLaunch({ approvalLevel: 'turbo' });
  const unsafeSpec = agyAcp.resolveLaunch({ approvalLevel: 'turbo-unsafe' });
  const autoSpec = agyAcp.resolveLaunch({ approvalLevel: 'auto' });
  if (turboSpec) {
    assert.equal(turboSpec.args.includes('--dangerously-skip-permissions'), false);
    assert.equal(unsafeSpec.args.includes('--dangerously-skip-permissions'), true);
    assert.equal(autoSpec.args.includes('--dangerously-skip-permissions'), false);
  }

  // 3) AcpClient.applySessionDefaults sends session/set_model when model differs, skips when matched
  const calls = [];
  const fakeClient = new AcpClient({
    agentType: 'antigravity',
    displayName: 'Antigravity',
    dialect: agyDialectMod.dialect,
    resolveLaunch: () => null
  });
  fakeClient.rpc = async (method, params) => {
    calls.push({ method, params });
    return {};
  };

  await fakeClient.applySessionDefaults(
    'sess-1',
    { models: { currentModelId: 'gemini-2.5-flash' }, modes: { currentModeId: 'default' } },
    { defaultModel: 'gemini-2.5-pro', approvalLevel: 'turbo' }
  );
  assert.deepEqual(calls, [
    { method: 'session/set_model', params: { sessionId: 'sess-1', modelId: 'gemini-2.5-pro' } }
  ]);

  // Guardrailed turbo switches out of auto mode back into default mode so all tools route through Hub
  calls.length = 0;
  await fakeClient.applySessionDefaults(
    'sess-1b',
    { models: { currentModelId: 'gemini-2.5-pro' }, modes: { currentModeId: 'auto' } },
    { defaultModel: 'gemini-2.5-pro', approvalLevel: 'turbo' }
  );
  assert.deepEqual(calls, [
    { method: 'session/set_mode', params: { sessionId: 'sess-1b', modeId: 'default' } }
  ]);

  // Already matching model + non-turbo mode -> only session/set_mode is called
  calls.length = 0;
  await fakeClient.applySessionDefaults(
    'sess-2',
    { models: { currentModelId: 'gemini-2.5-pro' }, modes: { currentModeId: 'default' } },
    { defaultModel: 'gemini-2.5-pro', approvalLevel: 'auto' }
  );
  assert.deepEqual(calls, [
    { method: 'session/set_mode', params: { sessionId: 'sess-2', modeId: 'auto' } }
  ]);

  // Fallback to session/set_config_option if session/set_model fails
  calls.length = 0;
  fakeClient.rpc = async (method, params) => {
    calls.push({ method, params });
    if (method === 'session/set_model') throw new Error('unsupported');
    return {};
  };
  await fakeClient.applySessionDefaults(
    'sess-3',
    { models: { currentModelId: 'gemini-2.5-flash' } },
    { defaultModel: 'gemini-2.5-pro-xhigh', approvalLevel: 'turbo' }
  );
  assert.deepEqual(calls, [
    { method: 'session/set_model', params: { sessionId: 'sess-3', modelId: 'gemini-2.5-pro-xhigh' } },
    { method: 'session/set_config_option', params: { sessionId: 'sess-3', configId: 'model', value: 'gemini-2.5-pro' } },
    { method: 'session/set_config_option', params: { sessionId: 'sess-3', configId: 'thought_level', value: 'xhigh' } },
    { method: 'session/set_mode', params: { sessionId: 'sess-3', modeId: 'default' } }
  ]);

  // 4) Live hub/config.json (or template config.example.json in clean checkouts) verifies antigravity defaults
  const liveCfgPath = path.join(__dirname, '..', 'config.json');
  const isLiveCfg = fs.existsSync(liveCfgPath);
  const cfgPath = isLiveCfg ? liveCfgPath : path.join(__dirname, '..', 'config.example.json');
  const liveCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  const agy = (liveCfg.agents || []).find(a => a.id === 'antigravity');
  assert.ok(agy);
  if (isLiveCfg) {
    assert.equal(agy.defaultModel, 'gemini-2.5-pro');
  }
  assert.equal(agy.approvalLevel, 'turbo');
});

test('14. Permission approval regression: Antigravity optionId normalization (allow_once -> allow), transcript cache & frontend responsiveness guards', () => {
  const agyConnector = require('../connectors/antigravity');
  const { mapAcpOptionLabel } = require('../connectors/acp-core');

  // A) Antigravity ACP sends optionId: "allow" / "deny"; generic "allow_once" / "reject_once" must normalize cleanly
  const classified = agyDialect.classifyServerRequest('session/request_permission', {
    sessionId: 'sess-perm-1',
    toolCall: { name: 'edit_file', rawInput: { Path: '/Users/demo/Desktop/Co_Agents/hub/server.js' } },
    options: [
      { optionId: 'allow', kind: 'allow_once', name: 'Allow' },
      { optionId: 'deny', kind: 'reject_once', name: 'Deny' }
    ]
  }, { mapOptionLabel: mapAcpOptionLabel, summarizeToolInput: () => 'Path: server.js' });

  assert.deepEqual(classified.buildResult({ optionId: 'allow' }), {
    outcome: { outcome: 'selected', optionId: 'allow' }
  });
  assert.deepEqual(classified.buildResult({ optionId: 'allow_once' }), {
    outcome: { outcome: 'selected', optionId: 'allow' }
  });
  assert.deepEqual(classified.buildResult({ optionId: 'reject_once' }), {
    outcome: { outcome: 'selected', optionId: 'deny' }
  });

  // B) parseTranscript cache invalidates immediately when file grows
  const tmpFile = path.join(os.tmpdir(), `co-agy-cache-${Date.now()}.jsonl`);
  try {
    fs.writeFileSync(tmpFile, JSON.stringify({
      step_index: 1,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      content: '第一句测试'
    }) + '\n');
    const p1 = agyConnector.parseTranscript(tmpFile, 'antigravity', { isRunning: false });
    assert.equal(p1.messages.length, 1);

    fs.appendFileSync(tmpFile, JSON.stringify({
      step_index: 2,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      content: '第二句追加'
    }) + '\n');
    const p2 = agyConnector.parseTranscript(tmpFile, 'antigravity', { isRunning: false });
    assert.equal(p2.messages.length, 2);
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }

  // C) Frontend app.js includes pointer-down DOM protection, single-flight bootstrap & optimistic interaction clear
  const appJs = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.js'), 'utf8');
  assert.ok(appJs.includes('pointerActHoldUntil'), 'app.js must guard buttons during pointerdown->click');
  assert.ok(appJs.includes('optimisticallyClearInteraction'), 'app.js must optimistically clear resolved approvals');
  assert.ok(appJs.includes('pickPrimaryAllowOptionId'), 'app.js must resolve native allow optionId instead of hardcoding allow_once');
});
