'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const agentSettings = require('../agent-settings');
const tokenEconomy = require('../token-economy');
const broker = require('../interactive-broker');
const { AcpClient } = require('../connectors/acp-core');
const warRoom = require('../war-room');
const collab = require('../collab');
const projectRouter = require('../project-router');

function buildMockConfig() {
  return {
    defaultWorkspace: '/Users/demo/Desktop/Co_Agents',
    warRoom: {
      commanderAgentId: 'antigravity',
      autoTriage: true,
      autoProjectMatch: true,
      autoWorktreeOnConflict: true,
      protectDshQuota: true,
      allowSameAgentMultiSession: true,
      maxConcurrentT3PerAgent: 3,
      maxConcurrentT1PerAgent: 2
    },
    agents: [
      { id: 'antigravity', name: 'Antigravity', sub: '主力参谋', avatar: 'AG', type: 'antigravity', tier: 'T1', isCommander: true, enabled: true },
      { id: 'codex-personal', name: 'Codex', sub: '个人GPT', avatar: 'CX', type: 'codex', tier: 'T1', enabled: true },
      { id: 'dsh', name: 'DSH', sub: '限量GPT', avatar: 'DS', type: 'dsh', tier: 'T2', quotaProtected: true, enabled: true },
      { id: 'claude-code', name: 'Claude Code', sub: '豆包主力', avatar: 'CC', type: 'claude-code', tier: 'T3', enabled: true },
      { id: 'codex-worker', name: 'Codex Worker', sub: 'DS主力', avatar: 'TC', type: 'codex', tier: 'T3', enabled: true }
    ]
  };
}

test('1. Task-specialized model router & model-level cost tiering pick optimal models per subtask within the same agent', () => {
  const cfg = buildMockConfig();
  agentSettings.syncRuntimeSettings(cfg, {});

  // Claude Code: core logic -> Seed-Evolving; parallel/test -> Seed-Code UltraFast; review after Doubao -> heterogeneous DeepSeek!
  const ccCore = agentSettings.selectBestModelForTask('claude-code', {
    role: 'worker',
    taskText: '重构订单状态机与跨模块事务核心逻辑'
  });
  const ccFast = agentSettings.selectBestModelForTask('claude-code', {
    role: 'test',
    taskText: '批量补齐边界单测与 mock 数据'
  });
  const ccHeteroReview = agentSettings.selectBestModelForTask('claude-code', {
    role: 'review',
    taskText: '独立审查前序状态机代码',
    preferHeterogeneousFrom: ccCore
  });

  assert.equal(ccCore, 'sonnet');
  assert.equal(ccFast, 'haiku');
  assert.equal(ccHeteroReview, 'deepseek-chat', 'Picks heterogeneous DeepSeek family when reviewing Doubao code on Claude Code');

  // Antigravity: deep architecture -> Neon XHigh (T1); quick read/docs -> Helium High (T2 lightweight cost)
  const agDeep = agentSettings.selectBestModelForTask('antigravity', {
    role: 'deep_reasoning',
    taskText: '排查分布式死锁根因并设计架构方案'
  });
  const agFast = agentSettings.selectBestModelForTask('antigravity', {
    role: 'fast_scan',
    taskText: '快速检索一下接口文档并汇总当前进度'
  });
  assert.equal(agDeep, 'gemini-2.5-pro');
  assert.equal(agFast, 'gemini-2.5-flash');

  // Model-level cost tiering distinguishes lightweight T2 model on T1 agent AND manual SOTA GPT model on T3 agent
  assert.equal(tokenEconomy.inferTierForSeat({ agentId: 'antigravity', model: 'gemini-2.5-pro', config: cfg }), 'T1');
  assert.equal(tokenEconomy.inferTierForSeat({ agentId: 'antigravity', model: 'gemini-2.5-flash', config: cfg }), 'T2');
  assert.equal(tokenEconomy.inferTierForSeat({ agentId: 'claude-code', model: 'haiku', config: cfg }), 'T3');
  assert.equal(tokenEconomy.inferTierForSeat({ agentId: 'claude-code', model: 'opus', config: cfg }), 'T1');

  // Economics evaluator does NOT collapse a high+low dual-session Antigravity plan (1 Neon XHigh + 1 Helium High)
  const dualAgEcon = tokenEconomy.evaluatePlanEconomics({
    prompt: '重构核心鉴权状态机并同步更新接口校验单测',
    mode: 'dag',
    difficulty: 'L3',
    selectedAgents: ['antigravity'],
    tasks: [
      { id: 't1', agentId: 'antigravity', modelOverride: 'gemini-2.5-pro', role: 'worker', dependsOn: [] },
      { id: 't2', agentId: 'antigravity', modelOverride: 'gemini-2.5-flash', role: 'worker', dependsOn: [] }
    ],
    config: cfg
  });
  assert.equal(dualAgEcon.sotaSeatsCount, 1, 'Only Neon XHigh counts as heavy T1 SOTA seat; Helium High is T2');
  assert.equal(dualAgEcon.excessSotaParallelSeats, false);
  assert.equal(dualAgEcon.shouldCollapseToSingle, false, 'Preserves genuine parallel dual-session execution');
});

test('2. War Room multi-session triage opens multiple specialized sessions on high-affinity or explicitly named single agent & enforces concurrency caps', async () => {
  const cfg = buildMockConfig();
  const st = {};
  agentSettings.syncRuntimeSettings(cfg, st);

  const now = Date.now();
  const leadsProj = {
    key: 'talent-leads',
    name: 'Talent_Leads',
    dir: '/tmp/talent-leads-multi',
    canonicalDir: projectRouter.canonicalizeDir('/tmp/talent-leads-multi'),
    dirs: ['/tmp/talent-leads-multi'],
    aliases: ['Talent_Leads', '线索平台'],
    tokens: ['talent', 'leads', '线索平台'],
    summaries: [],
    lastActiveAt: now - 300 * 1000,
    sources: ['claude-code'],
    agentRefs: {
      'claude-code': { lastActiveAt: now - 300 * 1000 }
    }
  };

  // 2A) High-affinity T3 multi-session L3: Claude Code has strong project affinity while Codex Worker has 0 -> opens multiple parallel Claude Code sessions with specialized models!
  const l3MultiPlan = await warRoom.planWarRoomMission({
    rawPrompt: '全栈改造线索平台导出链路：\n1. 重构后端分页导出主接口与流式缓冲\n2. 新增前端导出进度卡片组件与交互状态\n3. 补齐导出超时与空数据边界单测',
    allowLlmTriage: false,
    config: cfg,
    state: st,
    projects: [leadsProj]
  });

  assert.equal(l3MultiPlan.difficulty, 'L3');
  assert.equal(l3MultiPlan.mode, 'dag');
  assert.ok(Array.isArray(l3MultiPlan.precomputedTasks) && l3MultiPlan.precomputedTasks.length === 4);
  const ccSeats = l3MultiPlan.precomputedTasks.filter(t => t.agentId === 'claude-code');
  assert.ok(ccSeats.length >= 2, 'High-affinity Claude Code runs multiple parallel sessions in the same mission');
  const ccModels = new Set(ccSeats.map(t => t.modelOverride));
  assert.ok(ccModels.size >= 2, `Assigns distinct specialized models across same-agent sessions: ${[...ccModels].join(', ')}`);

  // 2B) Explicit @claude-code multi-session request opens parallel sessions + heterogeneous DeepSeek review session on Claude Code
  const explicitMulti = await warRoom.planWarRoomMission({
    rawPrompt: '@claude-code 多开并行会话拆成子任务：\n- 实现审批回调签名校验逻辑\n- 补齐签名异常与重放攻击单测',
    allowLlmTriage: false,
    config: cfg,
    state: st
  });
  assert.equal(explicitMulti.triageSource, 'explicit_mention');
  assert.equal(explicitMulti.mode, 'dag');
  assert.ok(explicitMulti.precomputedTasks.length === 3);
  assert.ok(explicitMulti.precomputedTasks.every(t => t.agentId === 'claude-code'));
  const reviewSeat = explicitMulti.precomputedTasks.find(t => t.role === 'review');
  assert.ok(reviewSeat);
  assert.equal(reviewSeat.freshSession, true);
  assert.equal(reviewSeat.readonly, true);
  assert.equal(reviewSeat.modelOverride, 'deepseek-chat', 'Review session switches to heterogeneous DeepSeek model');

  // 2C) Concurrency soft-cap guard: 4 parallel Claude Code tasks (cap=3) offloads the 4th seat to healthy sibling Codex Worker
  const guarded = warRoom.normalizeAndGuardPlannedTasks([
    { id: 't1', title: '模块A', agentId: 'claude-code', stage: 1, dependsOn: [] },
    { id: 't2', title: '模块B', agentId: 'claude-code', stage: 1, dependsOn: [] },
    { id: 't3', title: '模块C', agentId: 'claude-code', stage: 1, dependsOn: [] },
    { id: 't4', title: '模块D', agentId: 'claude-code', stage: 1, dependsOn: [] }
  ], {
    fallbackPrompt: '并行开发四个独立模块',
    config: cfg,
    warRoomCfg: agentSettings.getWarRoomConfig(cfg, st),
    quotaMap: new Map(),
    enabledIds: cfg.agents.map(a => a.id)
  });
  assert.equal(guarded.filter(t => t.agentId === 'claude-code').length, 3, 'Caps concurrent Claude Code sessions at 3');
  assert.equal(guarded[3].agentId, 'codex-worker', 'Smoothly offloads overflow 4th parallel seat to sibling T3 agent');
});

test('3. Per-session modelOverride in ACP & per-session approvalLevel isolation in InteractiveBroker', async () => {
  // 3A) AcpClient applies independent `session/set_model` calls across concurrent sessions on the same daemon
  const rpcLog = [];
  const client = new AcpClient({
    agentType: 'antigravity',
    displayName: 'Antigravity',
    dialect: {
      resolveApprovalMode: lvl => (lvl === 'readonly' || lvl === 'turbo' ? 'default' : '')
    }
  });
  let seq = 0;
  client.ensureStarted = async () => {};
  client.rpc = async (method, params) => {
    rpcLog.push({ method, params });
    if (method === 'session/new') {
      seq += 1;
      return {
        sessionId: `agy-sess-${seq}`,
        models: { currentModelId: 'gemini-2.5-flash-thinking' },
        modes: { currentModeId: 'default' }
      };
    }
    return { ok: true };
  };

  const s1 = await client.createSession({
    agentId: 'antigravity',
    cwd: '/tmp',
    agentConfig: { defaultModel: 'gemini-2.5-flash-thinking', approvalLevel: 'turbo' },
    modelOverride: 'gemini-2.5-pro',
    approvalLevel: 'turbo'
  });
  const s2 = await client.createSession({
    agentId: 'antigravity',
    cwd: '/tmp',
    agentConfig: { defaultModel: 'gemini-2.5-flash-thinking', approvalLevel: 'turbo' },
    modelOverride: 'gemini-2.5-flash',
    approvalLevel: 'readonly'
  });

  assert.equal(s1.sessionId, 'agy-sess-1');
  assert.equal(s2.sessionId, 'agy-sess-2');
  const setModels = rpcLog.filter(r => r.method === 'session/set_model');
  assert.deepEqual(setModels, [
    { method: 'session/set_model', params: { sessionId: 'agy-sess-1', modelId: 'gemini-2.5-pro' } },
    { method: 'session/set_model', params: { sessionId: 'agy-sess-2', modelId: 'gemini-2.5-flash' } }
  ]);

  // 3B) InteractiveBroker isolates `turbo` worker session vs `readonly` review session running concurrently on the SAME agent!
  broker.setAgentApprovalLevel('claude-code', 'turbo');
  const workerTid = 'claude-code:multi-sess-worker';
  const reviewTid = 'claude-code:multi-sess-review';
  broker.setThreadContext(workerTid, {
    audience: 'owner_console',
    callerRole: 'owner',
    agentId: 'claude-code',
    approvalLevel: 'turbo'
  });
  broker.setThreadContext(reviewTid, {
    audience: 'owner_console',
    callerRole: 'owner',
    agentId: 'claude-code',
    approvalLevel: 'readonly'
  });

  const workerWrite = await new Promise(resolve => {
    broker.registerInteraction(workerTid, {
      kind: 'permission',
      agentId: 'claude-code',
      toolName: 'Write',
      isWriteOp: true,
      targetPaths: ['/Users/demo/Desktop/Co_Agents/hub/demo-safe.txt'],
      options: [
        { id: 'allow_once', label: '允许', style: 'primary' },
        { id: 'reject_once', label: '拒绝', style: 'danger' }
      ]
    }, resolve);
  });
  assert.equal(workerWrite.autoApproved, true, 'Turbo worker session auto-approves safe workspace write');

  const reviewWrite = await new Promise(resolve => {
    broker.registerInteraction(reviewTid, {
      kind: 'permission',
      agentId: 'claude-code',
      toolName: 'Write',
      isWriteOp: true,
      targetPaths: ['/Users/demo/Desktop/Co_Agents/hub/demo-safe.txt'],
      options: [
        { id: 'allow_once', label: '允许', style: 'primary' },
        { id: 'reject_once', label: '拒绝', style: 'danger' }
      ]
    }, resolve);
  });
  assert.equal(reviewWrite.autoRejected, true, 'Readonly review session on the SAME agent blocks file mutations independently');
});

test('4. Collab multi-session seat ordinals (#1/#2), fresh review session isolation, and @CC#2 / targetStepId targeted steering & follow-ups', () => {
  const cfg = buildMockConfig();
  agentSettings.syncRuntimeSettings(cfg, {});

  const thread = collab.createCollabThread({
    agentIds: ['claude-code'],
    dir: '/Users/demo/Desktop/Co_Agents',
    prompt: '并行改造列表筛选与导出接口并独立复核',
    displayTitle: '多会话并行改造',
    mode: 'dag',
    useWorktree: false,
    skipAutoJoin: true,
    precomputedTasks: [
      { id: 't1', agentId: 'claude-code', title: '列表筛选组件', stage: 1, dependsOn: [], modelOverride: 'sonnet' },
      { id: 't2', agentId: 'claude-code', title: '导出流式接口', stage: 1, dependsOn: [], modelOverride: 'haiku' },
      { id: 't3', agentId: 'claude-code', title: '异构交叉复核', stage: 2, role: 'review', dependsOn: ['t1', 't2'], modelOverride: 'deepseek-chat', readonly: true }
    ]
  }, cfg);

  assert.equal(thread.steps.length, 3);
  assert.equal(thread.steps[0].seatOrdinal, 1);
  assert.equal(thread.steps[0].seatAlias, 'CC#1');
  assert.match(thread.steps[0].label, /Claude Code #1/);
  assert.equal(thread.steps[1].seatOrdinal, 2);
  assert.equal(thread.steps[1].seatAlias, 'CC#2');
  assert.match(thread.steps[1].label, /Claude Code #2/);
  assert.equal(thread.steps[2].seatOrdinal, 3);
  assert.equal(thread.steps[2].seatAlias, 'CC#3');
  assert.equal(thread.steps[2].freshSession, true, 'Same-agent review step enforces clean fresh session');
  assert.equal(thread.steps[2].readonly, true);

  // Simulate distinct active/completed native session IDs on each Claude Code seat
  thread.steps[0].sessionId = 'cc-sess-filter-1';
  thread.steps[0].state = 'done';
  thread.steps[1].sessionId = 'cc-sess-export-2';
  thread.steps[1].state = 'done';
  thread.steps[2].sessionId = 'cc-sess-review-3';
  thread.steps[2].state = 'done';

  // Targeted resolution via `@CC#2`, `@claude-code#3`, `targetStepId`, and title keyword disambiguation
  const byAlias = collab.resolveCollabMessageTargetSteps(thread, '@CC#2 导出大文件时加一下分块 flush', '', cfg);
  assert.equal(byAlias.length, 1);
  assert.equal(byAlias[0].id, 't2');
  assert.equal(byAlias[0].sessionId, 'cc-sess-export-2');

  const byAgentOrd = collab.resolveCollabMessageTargetSteps(thread, '@claude-code#3 请重点核对边界空指针', '', cfg);
  assert.equal(byAgentOrd.length, 1);
  assert.equal(byAgentOrd[0].id, 't3');

  const byUiTarget = collab.resolveCollabMessageTargetSteps(thread, '这里顺便看下空数组返回格式', 't1', cfg);
  assert.equal(byUiTarget.length, 1);
  assert.equal(byUiTarget[0].id, 't1');

  const byTitleKeyword = collab.resolveCollabMessageTargetSteps(thread, '@Claude 导出流式接口需要兼容 CSV BOM 头', '', cfg);
  assert.equal(byTitleKeyword.length, 1);
  assert.equal(byTitleKeyword[0].id, 't2', 'Disambiguates @Claude among 3 same-agent seats using seat title keyword');
});
