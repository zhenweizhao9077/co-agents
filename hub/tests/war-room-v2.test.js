'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { EventEmitter } = require('node:events');

const agentSettings = require('../agent-settings');
const broker = require('../interactive-broker');
const projectRouter = require('../project-router');
const warRoom = require('../war-room');
const claudeConnector = require('../connectors/claude-code');
const larkBridge = require('../lark-bridge');

function buildMockConfig() {
  return {
    defaultWorkspace: '/Users/demo/Desktop/Co_Agents',
    warRoom: {
      commanderAgentId: 'antigravity',
      autoTriage: true,
      autoProjectMatch: true,
      autoWorktreeOnConflict: true,
      protectDshQuota: true,
      larkPrimaryProfile: 'co-antigravity',
      larkBotName: 'Co_Agents 助手',
      larkMirrorWebTasks: true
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

test('1. Fleet settings lock T3 defaults to Doubao & DeepSeek and enforce 4 approval levels in Broker', async () => {
  const cfg = buildMockConfig();
  const st = {};
  agentSettings.syncRuntimeSettings(cfg, st, broker);

  const cc = cfg.agents.find(a => a.id === 'claude-code');
  const tc = cfg.agents.find(a => a.id === 'codex-worker');
  assert.equal(cc.defaultModel, 'sonnet', 'Claude Code defaults to Doubao Seed-Evolving');
  assert.equal(tc.defaultModel, 'codex-mini-latest', 'Codex Worker defaults to DeepSeek V4.1 Flash');

  // Dynamic model alias & approval level update
  const upd = agentSettings.updateAgentSettings({
    config: cfg,
    state: st,
    broker,
    agentId: 'claude-code',
    patch: { defaultModel: 'deepseek', approvalLevel: 'readonly' }
  });
  assert.equal(upd.ok, true);
  assert.equal(upd.defaultModel, 'deepseek-chat');
  assert.equal(upd.approvalLevel, 'readonly');
  assert.equal(broker.getAgentApprovalLevel('claude-code'), 'readonly');

  // Verify `readonly` sandbox auto-approves read-only command and auto-rejects file writes
  const roTid = 'claude-code:test-ro-1';
  broker.setThreadContext(roTid, { audience: 'owner_console', callerRole: 'owner', agentId: 'claude-code' });

  const readDecision = await new Promise(resolve => {
    broker.registerInteraction(roTid, {
      kind: 'permission',
      agentId: 'claude-code',
      toolName: 'Bash',
      rawCommand: 'ls -la',
      options: [
        { id: 'allow_once', label: '允许', style: 'primary' },
        { id: 'reject_once', label: '拒绝', style: 'danger' }
      ]
    }, resolve);
  });
  assert.equal(readDecision.autoApproved, true, 'readonly sandbox auto-approves safe read-only commands');

  const writeDecision = await new Promise(resolve => {
    broker.registerInteraction(roTid, {
      kind: 'permission',
      agentId: 'claude-code',
      toolName: 'Write',
      isWriteOp: true,
      targetPaths: ['/tmp/blocked-by-readonly.txt'],
      options: [
        { id: 'allow_once', label: '允许', style: 'primary' },
        { id: 'reject_once', label: '拒绝', style: 'danger' }
      ]
    }, resolve);
  });
  assert.equal(writeDecision.autoRejected, true, 'readonly sandbox auto-rejects file write mutations');

  // Switch to `ask` -> queues interaction in Needs You instead of auto-approving
  agentSettings.updateAgentSettings({
    config: cfg,
    state: st,
    broker,
    agentId: 'claude-code',
    patch: { approvalLevel: 'ask' }
  });
  let askResolved = false;
  const reqId = broker.registerInteraction(roTid, {
    kind: 'permission',
    agentId: 'claude-code',
    toolName: 'Bash',
    rawCommand: 'pwd',
    options: [
      { id: 'allow_once', label: '允许', style: 'primary' },
      { id: 'reject_once', label: '拒绝', style: 'danger' }
    ]
  }, () => { askResolved = true; });
  assert.equal(askResolved, false, 'ask level must wait for human approval');
  assert.ok(broker.getInteraction(roTid), 'pending interaction queued');
  broker.respond(roTid, { requestId: reqId, optionId: 'allow_once' });
  assert.equal(askResolved, true);

  // Restore turbo
  broker.setAgentApprovalLevel('claude-code', 'turbo');
});

test('2. 5-Agent project discovery includes Claude Code & prioritizes existing project affinity in L1/L2/L3 triage', async () => {
  const cfg = buildMockConfig();
  const st = {};
  agentSettings.syncRuntimeSettings(cfg, st);

  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'coagents-wr-proj-'));
  const projA = path.join(tmpHome, 'Desktop', 'Interview');
  const projB = path.join(tmpHome, 'Desktop', 'Talent_Leads');
  fs.mkdirSync(projA, { recursive: true });
  fs.mkdirSync(projB, { recursive: true });

  // Write ~/.claude.json pointing Claude Code to Talent_Leads, while Codex Worker has Interview
  fs.writeFileSync(path.join(tmpHome, '.claude.json'), JSON.stringify({
    projects: {
      [projB]: { lastUpdated: Date.now() - 1800 * 1000, history: ['优化线索列表导入校验'] }
    }
  }), 'utf8');

  const claudeDiscovered = projectRouter.readClaudeProjects({ homeDir: tmpHome });
  assert.equal(claudeDiscovered.length, 1);
  assert.equal(claudeDiscovered[0].dir, projB);

  const discovered = projectRouter.discoverProjects({
    config: cfg,
    homeDir: tmpHome,
    deps: {
      readAntigravityProjects: () => [{ projectId: 'ag-int', name: 'Interview', dirs: [projA], recentTitles: ['约面排期规则'], lastActiveAt: Date.now() - 7200 * 1000 }],
      readCodexProjects: a => a.id === 'codex-worker'
        ? [{ projectId: 'tc-int', name: 'Interview', dirs: [projA], recentTitles: ['修复面试通知模板'], lastActiveAt: Date.now() - 600 * 1000 }]
        : [],
      readDshWorkspaces: () => [],
      readClaudeProjects: () => claudeDiscovered,
      extractWorkspaceDocHints: () => []
    }
  });

  // Case A: L1 task on Interview -> Codex Worker has Interview project history, Claude Code doesn't -> picks codex-worker!
  const l1Interview = await warRoom.planWarRoomMission({
    rawPrompt: '给约面skill补一个参数判空单测',
    allowLlmTriage: false,
    config: cfg,
    state: st,
    projects: discovered
  });
  assert.equal(l1Interview.project?.name, 'Interview');
  assert.equal(l1Interview.difficulty, 'L1');
  assert.deepEqual(l1Interview.agentIds, ['codex-worker'], 'Picks T3 Codex Worker because it already has Interview project context');

  // Case B: L1 task on Talent_Leads -> Claude Code has Talent_Leads history -> picks claude-code!
  const l1Leads = await warRoom.planWarRoomMission({
    rawPrompt: '给线索运营平台加一个导出按钮文案',
    allowLlmTriage: false,
    config: cfg,
    state: st,
    projects: discovered
  });
  assert.equal(l1Leads.project?.name, 'Talent_Leads');
  assert.equal(l1Leads.difficulty, 'L1');
  assert.deepEqual(l1Leads.agentIds, ['claude-code'], 'Picks T3 Claude Code because it already has Talent_Leads project context');

  // Case C: L2 review task -> T3 builder + quota-protected T2 DSH as reviewer
  const l2Plan = await warRoom.planWarRoomMission({
    rawPrompt: '重构线索运营平台的列表筛选状态机并做一次严格 Code Review 审查',
    allowLlmTriage: false,
    config: cfg,
    state: st,
    projects: discovered
  });
  assert.equal(l2Plan.difficulty, 'L2');
  assert.equal(l2Plan.mode, 'review');
  assert.equal(l2Plan.agentIds[0], 'claude-code');
  assert.equal(l2Plan.agentIds[1], 'dsh', 'Uses DSH specifically as L2 heterogeneous reviewer');

  // Case D: Explicit @Codex fast-path
  const explicitPlan = await warRoom.planWarRoomMission({
    rawPrompt: '@Codex #Interview 检查一下这里的并发锁边界',
    allowLlmTriage: false,
    config: cfg,
    state: st,
    projects: discovered
  });
  assert.equal(explicitPlan.triageSource, 'explicit_mention');
  assert.deepEqual(explicitPlan.agentIds, ['codex-personal']);
  assert.equal(explicitPlan.project?.name, 'Interview');

  fs.rmSync(tmpHome, { recursive: true, force: true });
});

test('3. Active same-repo write conflict automatically upgrades L1 mission to Git Worktree isolation & builds handoff package', async () => {
  const cfg = buildMockConfig();
  const st = {};
  agentSettings.syncRuntimeSettings(cfg, st);

  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'coagents-wr-git-'));
  execFileSync('git', ['init'], { cwd: tmpRepo, stdio: 'ignore' });
  fs.writeFileSync(path.join(tmpRepo, 'index.js'), 'console.log(1);\n', 'utf8');

  const planBusy = await warRoom.planWarRoomMission({
    rawPrompt: '新增一个辅助日志函数',
    requestedDir: tmpRepo,
    allowLlmTriage: false,
    config: cfg,
    state: st,
    existingThreads: [
      { id: 'claude-code:running-1', dir: tmpRepo, status: 'running' }
    ]
  });
  assert.equal(planBusy.difficulty, 'L1');
  assert.equal(planBusy.autoIsolatedConflict, true);
  assert.equal(planBusy.useWorktree, true, 'Automatically enables Git Worktree when another mission is active in the same repo');

  const handoffText = warRoom.buildCrossAgentHandoffPrompt({
    sourceThreadId: 'claude-code:s1',
    sourceAgentName: 'Claude Code',
    targetAgentName: 'Codex',
    dir: tmpRepo,
    title: '实现缓存过期清理',
    messages: [
      { from: 'me', text: '先写好基础缓存结构' },
      { from: 'claude-code', text: '已完成基础 Map 结构，剩并发锁未处理' }
    ],
    userInstruction: '请接手把并发锁与边界单测补齐'
  });
  assert.match(handoffText, /跨模型任务接续/);
  assert.match(handoffText, /index\.js/);
  assert.match(handoffText, /请接手把并发锁与边界单测补齐/);

  fs.rmSync(tmpRepo, { recursive: true, force: true });
});

test('4. Claude Code binary discovery & Feishu Co_Agents 助手 War Room bidirectional P2P bridge', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coagents-lark-wr-'));
  const fakeClaudeBin = path.join(tmpDir, 'mock-claude');
  fs.writeFileSync(fakeClaudeBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const bin = claudeConnector.findClaudeBinary({ binary: fakeClaudeBin });
  assert.equal(bin, fakeClaudeBin, 'Claude Code binary discovery resolves configured executable');
  const statePath = path.join(tmpDir, 'lark-state.json');
  fs.writeFileSync(statePath, JSON.stringify({
    ownerOpenId: 'ou_owner_main',
    ownerOpenIds: {
      'co-antigravity': 'ou_owner_ag'
    },
    ownerP2pChatIds: {}
  }), 'utf8');

  const cfg = {
    ...buildMockConfig(),
    lark: {
      enabled: true,
      profile: 'cli_mgr',
      appId: 'cli_mgr',
      botName: 'Co_Agents 助手',
      ownerOpenId: 'ou_owner_main',
      agentProfiles: {
        antigravity: {
          profile: 'co-antigravity',
          appId: 'cli_ag',
          botName: 'Co_Agents 助手',
          botOpenId: 'ou_bot_ag',
          warRoomPrimary: true
        }
      }
    }
  };

  const sentCliCalls = [];
  const dispatchedBodies = [];
  const sseStream = new EventEmitter();

  const instance = larkBridge.startLarkBridge({
    config: cfg,
    hubPort: 3210,
    deps: {
      statePath,
      pollIntervalMs: 20,
      patchThrottleMs: 0,
      spawn: () => {
        const p = new EventEmitter();
        p.stdout = new EventEmitter();
        p.stderr = new EventEmitter();
        p.kill = () => {};
        return p;
      },
      execFile: (_cmd, args, _opts, cb) => {
        sentCliCalls.push(args);
        cb(null, JSON.stringify({ data: { message_id: `om_card_${sentCliCalls.length}`, chat_id: 'oc_p2p_ag' } }), '');
      },
      connectSse: onEv => {
        sseStream.on('ev', onEv);
        return () => sseStream.removeAllListeners('ev');
      },
      fetch: async (url, opts = {}) => {
        const u = String(url);
        if (u.endsWith('/api/war-room/dispatch')) {
          const body = JSON.parse(opts.body || '{}');
          dispatchedBodies.push(body);
          return {
            ok: true,
            status: 201,
            json: async () => ({
              ok: true,
              thread: {
                id: 'claude-code:wr-sess-1',
                type: 'single',
                agentIds: ['claude-code'],
                title: '补齐登录参数校验',
                dir: '/Users/demo/Desktop/Co_Agents',
                status: 'idle'
              },
              plan: {
                difficulty: 'L1',
                projectName: 'Co_Agents',
                reason: 'L1 轻快单兵：指派 Claude Code (豆包 Seed-Evolving)'
              }
            })
          };
        }
        if (u.includes('/api/threads/claude-code%3Awr-sess-1')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              id: 'claude-code:wr-sess-1',
              type: 'single',
              agentIds: ['claude-code'],
              title: '补齐登录参数校验',
              dir: '/Users/demo/Desktop/Co_Agents',
              status: 'idle',
              messages: [
                { from: 'me', text: '补齐登录参数校验' },
                { from: 'claude-code', text: '已完成登录参数判空与单测验证。' }
              ]
            })
          };
        }
        if (u.endsWith('/api/agents/settings')) {
          const body = JSON.parse(opts.body || '{}');
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              agentId: body.agentId,
              defaultModel: body.defaultModel || 'codex-mini-latest',
              modelLabel: body.defaultModel || 'DeepSeek V4.1 Flash',
              approvalLevel: body.approvalLevel || 'ask'
            })
          };
        }
        if (u.endsWith('/api/bootstrap')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              warRoom: cfg.warRoom,
              agents: cfg.agents,
              threads: [],
              needsYou: []
            })
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }
    }
  });

  const agProfile = instance.getStatus().profiles.find(p => p.key === 'co-antigravity');
  assert.ok(agProfile, 'co-antigravity profile registered');

  // A. Owner sends natural-language task in P2P to Co_Agents 助手 -> routes through War Room dispatch!
  await instance._test.handleIncomingMessage(
    { ...agProfile, role: 'agent', agentId: 'antigravity', profile: 'co-antigravity' },
    {
      chat_id: 'oc_p2p_ag',
      chat_type: 'p2p',
      message_id: 'om_user_1',
      sender_id: 'ou_owner_ag',
      sender_type: 'user',
      content: '帮我补齐登录参数校验'
    }
  );
  assert.equal(dispatchedBodies.length, 1, 'P2P message to Co_Agents 助手 dispatches through War Room');
  assert.equal(dispatchedBodies[0].origin, 'lark_war_room');

  // B. Owner configures model via Feishu `/model cc haiku`
  await instance._test.handleIncomingMessage(
    { ...agProfile, role: 'agent', agentId: 'antigravity', profile: 'co-antigravity' },
    {
      chat_id: 'oc_p2p_ag',
      chat_type: 'p2p',
      message_id: 'om_user_2',
      sender_id: 'ou_owner_ag',
      sender_type: 'user',
      content: '/model cc haiku'
    }
  );
  assert.ok(
    sentCliCalls.some(args => args.join(' ').includes('已更新 Claude Code 默认模型')),
    'Feishu /model command updates Claude Code model and replies confirmation'
  );

  // C. Web War Room task automatically mirrors progress card to Co_Agents 助手 private chat
  const beforeCalls = sentCliCalls.length;
  await instance._test.handleHubSseEvent({
    type: 'war_room_dispatched',
    origin: 'web_war_room',
    threadId: 'claude-code:wr-sess-1',
    warRoomMeta: { difficulty: 'L1', projectName: 'Co_Agents', reason: '网页派发测试' }
  });
  await new Promise(r => setTimeout(r, 80));
  assert.ok(sentCliCalls.length > beforeCalls, 'Web War Room task mirrors card to Co_Agents 助手 P2P');

  instance.stop();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('5. Task Offices: skipAutoJoin preserves exact 1:1 workstation topology, stage metadata & step-level update/pause controls', () => {
  const collab = require('../collab');
  const cfg = buildMockConfig();
  const thread = collab.createCollabThread({
    agentIds: ['antigravity', 'claude-code', 'codex-worker', 'dsh'],
    dir: '/Users/demo/Desktop/Co_Agents',
    prompt: '重构审批卡片并交叉复核',
    displayTitle: '重构审批卡片',
    mode: 'dag',
    useWorktree: true,
    skipAutoJoin: true,
    warRoomMeta: { officeTheme: 2, difficulty: 'L3' },
    precomputedTasks: [
      { id: 't1', agentId: 'antigravity', title: '拆解需求', stage: 0, dependsOn: [], readonly: true, effort: 2 },
      { id: 't2', agentId: 'claude-code', title: '卡片布局', stage: 1, dependsOn: ['t1'], modelOverride: 'sonnet', approvalLevel: 'turbo', effort: 1 },
      { id: 't3', agentId: 'codex-worker', title: '审批接口', stage: 1, dependsOn: ['t1'], modelOverride: 'codex-mini-latest', approvalLevel: 'turbo', effort: 0 },
      { id: 't4', agentId: 'dsh', title: '代码复核', stage: 2, dependsOn: ['t2', 't3'], readonly: true, approvalLevel: 'readonly', effort: 2 }
    ]
  }, cfg);

  assert.equal(thread.steps.length, 4, 'skipAutoJoin preserves exact 4 planned workstations without extra join step');
  assert.equal(thread.steps[1].stage, 1);
  assert.equal(thread.steps[3].stage, 2);
  assert.equal(thread.warRoomMeta.officeTheme, 2);

  let broadcasts = 0;
  const updRes = collab.controlStep({
    thread,
    stepId: 't2',
    action: 'update_step',
    payload: {
      title: '卡片响应式布局',
      modelOverride: 'haiku',
      approvalLevel: 'readonly',
      effort: 0
    },
    config: cfg,
    persistAndBroadcast: () => { broadcasts++; }
  });
  assert.equal(updRes.ok, true);
  assert.equal(thread.steps[1].title, '卡片响应式布局');
  assert.equal(thread.steps[1].readonly, true);
  assert.equal(thread.steps[1].effort, 0);
  assert.ok(broadcasts >= 1);

  const pauseRes = collab.controlStep({
    thread,
    stepId: 't2',
    action: 'pause',
    config: cfg,
    persistAndBroadcast: () => {}
  });
  assert.equal(pauseRes.ok, true);
  assert.equal(thread.steps[1].state, 'paused');
  assert.equal(thread.status, 'waiting', 'Paused step holds thread in waiting status instead of prematurely completing');
});

test('6. Owner-First Routing & Zero-Token Cross-Agent Shared Context Pulse', async () => {
  const repoMemory = require('../repo-memory');
  const cfg = buildMockConfig();
  const now = Date.now();
  const coProject = {
    key: 'co-agents',
    name: 'Co_Agents',
    dir: '/Users/demo/Desktop/Co_Agents',
    canonicalDir: projectRouter.canonicalizeDir('/Users/demo/Desktop/Co_Agents'),
    dirs: ['/Users/demo/Desktop/Co_Agents'],
    aliases: ['Co_Agents', 'co_agents', 'co-agents'],
    tokens: ['co', 'agents', 'co_agents'],
    summaries: [],
    lastActiveAt: now - 5 * 60 * 1000,
    sources: ['antigravity', 'codex-worker'],
    agentRefs: {
      'antigravity': { projectId: 'agy-co', lastActiveAt: now - 5 * 60 * 1000 },
      'codex-worker': { lastActiveAt: now - 34 * 86400 * 1000 }
    }
  };
  const activeOwnerThreads = [
    {
      id: 'agy:recent-1',
      dir: '/Users/demo/Desktop/Co_Agents',
      agentIds: ['antigravity'],
      status: 'idle',
      title: '升级任务办公室与线上妙搭桥接',
      preview: '已完成妙搭云端工作台 app_demo 对接与视觉重构',
      updatedAt: new Date(now - 3 * 60 * 1000).toISOString()
    }
  ];

  // Case 6A: Project link / status query on Co_Agents -> MUST route to primary owner Antigravity without cloning a Worktree even if repo has running threads
  const runningOwnerThreads = [
    { ...activeOwnerThreads[0], status: 'running' }
  ];
  const linkPlan = await warRoom.planWarRoomMission({
    rawPrompt: '给我发一下co_agents线上版链接',
    config: cfg,
    projects: [coProject],
    existingThreads: runningOwnerThreads,
    allowLlmTriage: false
  });
  assert.equal(linkPlan.difficulty, 'L1');
  assert.deepEqual(linkPlan.agentIds, ['antigravity'], 'Project link/context query routes directly to active owner Antigravity');
  assert.equal(linkPlan.useWorktree, false, 'Non-mutating project link query skips redundant Git Worktree cloning');
  assert.match(linkPlan.reason, /主理人/);

  // Case 6B: General feature tweak where Antigravity dominates affinity (lead >= 20 over stale T3) -> routes to Antigravity
  const featurePlan = await warRoom.planWarRoomMission({
    rawPrompt: '调整 Co_Agents 顶栏状态徽章间距',
    config: cfg,
    projects: [coProject],
    existingThreads: activeOwnerThreads,
    allowLlmTriage: false
  });
  assert.deepEqual(featurePlan.agentIds, ['antigravity'], 'Owner-dominated repo avoids cold-starting stale T3 for regular edits');

  // Case 6C: Explicit standalone unit-test / bulk offload task -> still offloads to T3 capacity engine
  const bulkPlan = await warRoom.planWarRoomMission({
    rawPrompt: '给 Co_Agents 补一个参数判空单测',
    config: cfg,
    projects: [coProject],
    existingThreads: activeOwnerThreads,
    allowLlmTriage: false
  });
  assert.ok(
    ['codex-worker', 'claude-code'].includes(bulkPlan.agentIds[0]),
    `Standalone unit test offloads to T3 capacity engine, got ${bulkPlan.agentIds[0]}`
  );

  // Case 6D: Zero-Token Cross-Agent Shared Context Pulse shares REPO_MEMORY + Antigravity session to Codex Worker, and blocks external leakage
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'co-pulse-test-'));
  try {
    repoMemory.rememberRepoFact(tmpRepo, {
      section: 'architecture',
      key: 'online_url',
      text: '妙搭云端远程工作台应用 ID 为 app_demo，本地服务端口 3210',
      agentId: 'antigravity'
    });
    const pulse = warRoom.buildCrossAgentProjectPulse({
      dir: tmpRepo,
      projectName: 'Co_Agents',
      targetAgentId: 'codex-worker',
      existingThreads: [
        {
          id: 'agy:1',
          dir: tmpRepo,
          agentIds: ['antigravity'],
          title: '部署线上版工作台',
          preview: '已连通 cloud-relay 至 app_demo (token=sk-secret1234567890abcdef)',
          updatedAt: new Date(now - 120 * 1000).toISOString()
        }
      ],
      config: cfg,
      audience: 'owner_console',
      taintedExternal: false
    });
    assert.match(pulse, /^<agent_recent_sessions>/);
    assert.match(pulse, /app_demo/);
    assert.match(pulse, /Antigravity/);
    assert.doesNotMatch(pulse, /sk-secret1234567890abcdef/, 'Secrets are scrubbed from cross-agent pulse');

    const blockedExternal = warRoom.buildCrossAgentProjectPulse({
      dir: tmpRepo,
      projectName: 'Co_Agents',
      targetAgentId: 'codex-worker',
      existingThreads: [],
      config: cfg,
      audience: 'external_group'
    });
    assert.equal(blockedExternal, '', 'External audience strictly receives empty pulse');
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test('7. True Commander-driven orchestration: Commander decides orchestration without hardcoded/economize overrides, supports projectOnly preview', async () => {
  const cfg = buildMockConfig();
  const st = {};
  agentSettings.syncRuntimeSettings(cfg, st);

  // 7A) Default War Room config exposes fast triageModel, 25s timeout & high concurrency cap
  const wrCfg = agentSettings.getWarRoomConfig(cfg, st);
  assert.equal(wrCfg.triageModel, 'gemini-2.5-flash');
  assert.equal(wrCfg.triageTimeoutMs, 25000);
  assert.equal(wrCfg.triageMaxConcurrentTurns, 8);

  const now = Date.now();
  const coProject = {
    key: 'co_agents',
    name: 'Co_Agents',
    dir: '/Users/demo/Desktop/Co_Agents',
    canonicalDir: projectRouter.canonicalizeDir('/Users/demo/Desktop/Co_Agents'),
    dirs: ['/Users/demo/Desktop/Co_Agents'],
    aliases: ['Co_Agents', '工作台'],
    tokens: ['co_agents', '工作台'],
    summaries: [],
    lastActiveAt: now - 300 * 1000,
    sources: ['antigravity', 'claude-code'],
    agentRefs: {
      antigravity: { lastActiveAt: now - 300 * 1000 },
      'claude-code': { lastActiveAt: now - 10 * 86400 * 1000 }
    }
  };

  // 7B) Short prompt with "为什么...补回": Commander decides 2-seat DAG (even with 2 T1/SOTA seats or short text)
  // MUST NOT be collapsed back to single by hardcoded regex or autoEconomize!
  const commanderOrch = await warRoom.planWarRoomMission({
    rawPrompt: '为什么更新后没有手机端上传图片视频功能了？补回',
    allowLlmTriage: true,
    config: cfg,
    state: st,
    projects: [coProject],
    llmTriageRunner: async () => ({
      needOrchestration: true,
      difficulty: 'L2',
      intentSummary: '恢复手机端多媒体上传功能',
      projectKey: 'co_agents',
      mode: 'dag',
      useWorktree: true,
      selectedAgents: ['antigravity', 'codex-personal'],
      reason: '需要恢复前后端上传链路并独立复核，主控拆为双工位协同',
      tasks: [
        { id: 't1', title: '排查并恢复上传链路', agentId: 'antigravity', role: 'worker', stage: 1, dependsOn: [], prompt: '恢复前后端上传接口与入口' },
        { id: 't2', title: '独立回归复核', agentId: 'codex-personal', role: 'review', stage: 2, dependsOn: ['t1'], readonly: true, freshSession: true, prompt: '复核上传回归与边界' }
      ]
    })
  });
  assert.equal(commanderOrch.triageSource, 'antigravity_llm');
  assert.equal(commanderOrch.triageMeta.usedCommander, true);
  assert.equal(commanderOrch.needOrchestration, true);
  assert.equal(commanderOrch.mode, 'dag');
  assert.equal(commanderOrch.precomputedTasks.length, 2, 'Commander multi-seat DAG must NEVER be collapsed to single by autoEconomize');
  assert.deepEqual(commanderOrch.agentIds, ['antigravity', 'codex-personal'], 'Commander chosen agents must not be overwritten');

  // 7C) Commander decides single-agent execution for pure simple question -> respected cleanly
  const commanderSingle = await warRoom.planWarRoomMission({
    rawPrompt: '帮我查下本地 Hub 监听在哪个端口',
    allowLlmTriage: true,
    config: cfg,
    state: st,
    projects: [coProject],
    llmTriageRunner: async () => ({
      needOrchestration: false,
      difficulty: 'L1',
      intentSummary: '查询本地 Hub 端口',
      projectKey: 'co_agents',
      mode: 'single',
      selectedAgents: ['claude-code'],
      recommendedModel: 'sonnet',
      reason: '纯配置查询，单工位直答即可',
      tasks: []
    })
  });
  assert.equal(commanderSingle.triageSource, 'antigravity_llm');
  assert.equal(commanderSingle.needOrchestration, false);
  assert.equal(commanderSingle.mode, 'single');
  assert.deepEqual(commanderSingle.agentIds, ['claude-code'], 'Commander single-agent choice is NOT overwritten by Owner-First regex');

  // 7D) Even if Commander writes difficulty="L1" with >=2 tasks, preserve Commander's multi-seat tasks
  const commanderImplicitMulti = await warRoom.planWarRoomMission({
    rawPrompt: '顺手把按钮文案改了顺便补个单测',
    allowLlmTriage: true,
    config: cfg,
    state: st,
    projects: [coProject],
    llmTriageRunner: async () => ({
      difficulty: 'L1',
      mode: 'single',
      selectedAgents: ['claude-code', 'codex-worker'],
      tasks: [
        { id: 't1', title: '调整按钮文案', agentId: 'claude-code', role: 'worker', dependsOn: [] },
        { id: 't2', title: '补齐 UI 单测', agentId: 'codex-worker', role: 'test', dependsOn: [] }
      ],
      reason: '两个独立子任务可并行完成'
    })
  });
  assert.equal(commanderImplicitMulti.triageSource, 'antigravity_llm');
  assert.equal(commanderImplicitMulti.needOrchestration, true);
  assert.notEqual(commanderImplicitMulti.mode, 'single');
  assert.equal(commanderImplicitMulti.precomputedTasks.length, 2);

  // 7E) Fallback when Commander fails exposes heuristic_fallback + fallbackReason (no silent swallowing)
  const fallbackPlan = await warRoom.planWarRoomMission({
    rawPrompt: '之前的工作台支持手机端上传图片视频文件，为什么更新后没有这个功能了？补回',
    allowLlmTriage: true,
    config: cfg,
    state: st,
    projects: [coProject],
    llmTriageRunner: async () => null
  });
  assert.equal(fallbackPlan.triageSource, 'heuristic_fallback');
  assert.equal(fallbackPlan.triageMeta.usedCommander, false);
  assert.equal(fallbackPlan.triageMeta.fallbackReason, 'empty_runner_result');
  assert.doesNotMatch(fallbackPlan.reason, /项目记忆\/状态直答/, 'Write-mutation prompt ("补回") must not be misclassified as readonly context query');

  // 7F) projectOnly preview returns matched project without hardcoded orchestration guess or LLM invocation
  let llmCalled = false;
  const preview = await warRoom.planWarRoomMission({
    rawPrompt: '帮我改下工作台首页布局',
    projectOnly: true,
    allowLlmTriage: true,
    config: cfg,
    state: st,
    projects: [coProject],
    llmTriageRunner: async () => { llmCalled = true; return {}; }
  });
  assert.equal(llmCalled, false, 'projectOnly preview must not invoke Commander LLM');
  assert.equal(preview.projectOnly, true);
  assert.equal(preview.projectName, 'Co_Agents');
  assert.equal(preview.triageSource, 'commander_pending');
});
