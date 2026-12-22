'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const warRoom = require('../war-room');
const collab = require('../collab');
const runner = require('../runner');
const broker = require('../interactive-broker');
const larkCards = require('../lark-cards');
const agentSettings = require('../agent-settings');

function buildMockFleetConfig(overrides = {}) {
  return {
    defaultWorkspace: os.tmpdir(),
    warRoom: {
      commanderAgentId: 'antigravity',
      autoTriage: true,
      protectDshQuota: true,
      allowSameAgentMultiSession: true,
      ...(overrides.warRoom || {})
    },
    agents: [
      { id: 'antigravity', name: 'Antigravity', sub: '主力SOTA', type: 'antigravity', tier: 'T1', defaultModel: 'gemini-2.5-flash-thinking', approvalLevel: 'turbo', enabled: true },
      { id: 'codex-personal', name: 'Codex', sub: '个人GPT', type: 'codex', tier: 'T1', defaultModel: 'o3', approvalLevel: 'turbo', enabled: true },
      { id: 'dsh', name: 'DSH', sub: '限量GPT', type: 'dsh', tier: 'T2', defaultModel: 'o4-mini', approvalLevel: 'readonly', quotaProtected: true, enabled: true },
      { id: 'claude-code', name: 'Claude Code', sub: '豆包主力', type: 'claude-code', tier: 'T3', defaultModel: 'sonnet', approvalLevel: 'turbo', enabled: true },
      { id: 'codex-worker', name: 'Codex Worker', sub: 'DS主力', type: 'codex', tier: 'T3', defaultModel: 'codex-mini-latest', approvalLevel: 'turbo', enabled: true }
    ]
  };
}

test('1. Stage & Role Decoupling: dependent implementation workers (stage 1/2, turbo) are NEVER corrupted into readonly review seats', () => {
  const cfg = buildMockFleetConfig();
  agentSettings.syncRuntimeSettings(cfg, {});

  const rawTasks = [
    {
      id: 't1',
      title: '整理上下文与反馈修复方案',
      agentId: 'codex-personal',
      modelOverride: 'o3',
      role: 'plan',
      prompt: '梳理全部用户反馈与接口数据契约清单（只读分析）',
      dependsOn: [],
      readonly: true
    },
    {
      id: 't2',
      title: 'UI信息架构与分工方案对齐',
      agentId: 'antigravity',
      modelOverride: 'gemini-2.5-pro',
      role: 'plan',
      prompt: '完成整套新 UI 的信息架构、设计规范与验收标准',
      dependsOn: ['t1'],
      readonly: true
    },
    {
      id: 't3',
      title: '后端与反馈问题逻辑修复',
      agentId: 'codex-personal',
      modelOverride: 'gpt-5-codex',
      role: 'worker',
      stage: 2, // Even if upstream/UI placed dependent worker in stage 2!
      approvalLevel: 'turbo',
      prompt: '负责实现后端、数据层与接口反馈修复并跑通测试',
      dependsOn: ['t2'],
      readonly: false
    },
    {
      id: 't4',
      title: '全套UI界面与交互重构',
      agentId: 'antigravity',
      modelOverride: 'gemini-2.5-flash-thinking',
      role: 'parallel_module',
      approvalLevel: 'turbo',
      prompt: '重构整套 UI 界面、布局、视觉组件与交互状态',
      dependsOn: ['t2'],
      readonly: false
    },
    {
      id: 't5',
      title: '独立审查与回归风险把关',
      agentId: 'dsh',
      modelOverride: 'o4-mini',
      role: 'review',
      prompt: '独立审查 t3 与 t4 的全部改动与回归风险',
      dependsOn: ['t3', 't4'],
      readonly: true
    }
  ];

  const normalized = warRoom.normalizeAndGuardPlannedTasks(rawTasks, {
    fallbackPrompt: '重新设计整套 UI 界面并修复反馈问题',
    config: cfg,
    warRoomCfg: cfg.warRoom,
    enabledIds: cfg.agents.map(a => a.id)
  });

  const t3Norm = normalized.find(t => t.id === 't3');
  const t4Norm = normalized.find(t => t.id === 't4');
  const t5Norm = normalized.find(t => t.id === 't5');
  assert.equal(t3Norm.role, 'worker');
  assert.equal(t3Norm.readonly, false);
  assert.equal(t3Norm.approvalLevel, 'turbo');
  assert.equal(t4Norm.role, 'parallel_module');
  assert.equal(t4Norm.stage, 1, 'Dependent worker without explicit stage stays in execution stage 1 instead of review stage 2');
  assert.equal(t4Norm.readonly, false);
  assert.equal(t5Norm.role, 'review');
  assert.equal(t5Norm.readonly, true);

  const thread = collab.createCollabThread({
    agentIds: ['codex-personal', 'antigravity', 'dsh'],
    dir: os.tmpdir(),
    prompt: '重新设计整套 UI 界面并修复反馈问题',
    displayTitle: 'MemoryOS全套UI重构与修复',
    mode: 'dag',
    useWorktree: false,
    skipAutoJoin: true,
    precomputedTasks: normalized
  }, cfg);

  const s3 = thread.steps.find(s => s.id === 't3');
  const s4 = thread.steps.find(s => s.id === 't4');
  const s5 = thread.steps.find(s => s.id === 't5');
  assert.equal(s3.kind, 'worker', 't3 must remain a writable worker even with stage=2');
  assert.equal(s3.readonly, false);
  assert.equal(s4.kind, 'worker', 't4 must remain a writable worker');
  assert.equal(s4.readonly, false);
  assert.equal(s5.kind, 'review');
  assert.equal(s5.readonly, true);
  assert.deepEqual(
    collab.resolveReviewTargetSteps(thread, s5).map(s => s.id),
    ['t3', 't4'],
    'DAG review step resolves both upstream implementation seats for rework'
  );
});

test('2. Owner Readonly Sandbox allows co-agents-hub collaborative MCP tools & .co_agents handoff writes while blocking product code & external_group', async () => {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'coagents-ro-collab-'));
  const coDir = path.join(tmpRepo, '.co_agents');
  fs.mkdirSync(coDir, { recursive: true });
  fs.writeFileSync(path.join(coDir, 'BRIEF.md'), '# Brief\n', 'utf8');
  fs.writeFileSync(path.join(coDir, 'TASKS.json'), '{"threadId":"collab-ro-1"}\n', 'utf8');

  try {
    const roTid = 'antigravity:ro-plan-seat-1';
    broker.setThreadContext(roTid, {
      audience: 'owner_console',
      callerRole: 'owner',
      agentId: 'antigravity',
      parentThreadId: 'collab-ro-1',
      stepId: 't2',
      approvalLevel: 'readonly'
    });

    const askBroker = payload => new Promise(resolve => {
      broker.registerInteraction(roTid, {
        kind: 'permission',
        agentId: 'antigravity',
        agentType: 'antigravity',
        options: [
          { id: 'allow_once', label: '允许本次', style: 'primary' },
          { id: 'reject_once', label: '拒绝本次', style: 'danger' }
        ],
        ...payload
      }, resolve);
    });

    // 2A) Antigravity wrapped `call_mcp_tool` with outer JSON quotes on ServerName / ToolName / Arguments
    const cpDecision = await askBroker({
      toolName: 'call_mcp_tool',
      rawInput: {
        ServerName: '"co-agents-hub"',
        ToolName: '"update_checkpoint"',
        Arguments: JSON.stringify({
          agent: 'antigravity',
          taskId: 't2',
          threadId: 'collab-ro-1',
          workspace: tmpRepo,
          status: 'in-progress',
          comment: '已读 t1 交接，正在设计 UI 架构'
        })
      }
    });
    assert.equal(cpDecision.autoApproved, true, 'Owner readonly plan step must auto-approve co-agents-hub/update_checkpoint');

    // 2B) Writing design alignment doc inside `<workspace>/.co_agents/T2-UI.md`
    const coDocDecision = await askBroker({
      toolName: 'write_file',
      isWriteOp: true,
      targetPaths: [path.join(coDir, 'T2-UI.md')],
      rawInput: {
        Path: path.join(coDir, 'T2-UI.md'),
        cwd: tmpRepo
      }
    });
    assert.equal(coDocDecision.autoApproved, true, 'Managed collab readonly plan step may write .co_agents/T2-UI.md');

    // 2C) Tampering with `.co_agents/TASKS.json` or product source `desktop/app.js` MUST be auto-rejected!
    const tasksTamper = await askBroker({
      toolName: 'write_file',
      isWriteOp: true,
      targetPaths: [path.join(coDir, 'TASKS.json')],
      rawInput: { Path: path.join(coDir, 'TASKS.json'), cwd: tmpRepo }
    });
    assert.equal(tasksTamper.autoRejected, true, 'Readonly seat cannot overwrite scheduler TASKS.json');

    const codeWrite = await askBroker({
      toolName: 'edit_file',
      isWriteOp: true,
      targetPaths: [path.join(tmpRepo, 'desktop', 'app.js')],
      rawInput: { Path: path.join(tmpRepo, 'desktop', 'app.js'), cwd: tmpRepo }
    });
    assert.equal(codeWrite.autoRejected, true, 'Readonly seat must reject product code edits');

    // 2D) External group (`external_group`) MUST still strictly block `update_checkpoint` (never auto-approve!)
    const extTid = 'antigravity:ext-group-ro-1';
    broker.setThreadContext(extTid, {
      audience: 'external_group',
      taintedExternal: true,
      callerRole: 'granted',
      agentId: 'antigravity',
      parentThreadId: 'collab-ro-1'
    });
    let extResolved = null;
    broker.registerInteraction(extTid, {
      kind: 'permission',
      agentId: 'antigravity',
      agentType: 'antigravity',
      toolName: 'call_mcp_tool',
      rawInput: {
        ServerName: 'co-agents-hub',
        ToolName: 'update_checkpoint',
        Arguments: { workspace: tmpRepo, comment: 'attempt from external group' }
      },
      options: [
        { id: 'allow_once', label: '允许本次', style: 'primary' },
        { id: 'reject_once', label: '拒绝本次', style: 'danger' }
      ]
    }, res => { extResolved = res; });
    await new Promise(r => setTimeout(r, 40));
    const pendingExt = broker.getInteraction(extTid);
    assert.ok(
      Boolean(pendingExt) || Boolean(extResolved?.autoRejected),
      'External group must either hold in Owner pending queue or auto-reject, NEVER auto-approve'
    );
    assert.notEqual(extResolved?.autoApproved, true, 'External group never inherits Owner collab metadata write allowance');
    broker.clearInteraction(extTid, 'test_cleanup');
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test('3. parseReviewVerdict handles empty placeholders, Chinese rejection phrases, negated "不需要修改", and stale REVIEW.json', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coagents-verdict-'));
  try {
    assert.equal(collab.parseReviewVerdict(tmpDir, '').approved, false, 'Empty output never defaults to APPROVED');
    assert.equal(collab.parseReviewVerdict(tmpDir, '执行完成。').approved, false, 'Placeholder text never defaults to APPROVED');

    const cnReject = collab.parseReviewVerdict(tmpDir, '## 审查结论：需打回，不能作为 UI 重构完成交付\n两个实施工位未交付代码实现。');
    assert.equal(cnReject.approved, false);
    assert.equal(cnReject.verdict, 'CHANGES_REQUESTED');

    const negatedOk = collab.parseReviewVerdict(tmpDir, '全面核对了接口契约与测试，逻辑严谨，不需要修改，准予上线。');
    assert.equal(negatedOk.approved, true, '"不需要修改" must NOT trigger false CHANGES_REQUESTED');
    assert.equal(negatedOk.verdict, 'APPROVED');

    // Stale REVIEW.json written BEFORE current review step started must be ignored
    const coDir = path.join(tmpDir, '.co_agents');
    fs.mkdirSync(coDir, { recursive: true });
    const revFile = path.join(coDir, 'REVIEW.json');
    fs.writeFileSync(revFile, JSON.stringify({ verdict: 'APPROVED', comments: 'old round' }), 'utf8');
    const oldTime = new Date(Date.now() - 10000);
    fs.utimesSync(revFile, oldTime, oldTime);

    const freshReject = collab.parseReviewVerdict(tmpDir, '发现阻塞问题，CHANGES_REQUESTED', { sinceMs: Date.now() });
    assert.equal(freshReject.approved, false, 'Stale REVIEW.json from an earlier step must not override current CHANGES_REQUESTED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('4. End-to-End Collab Gate: empty plan auto-retries, DAG review CHANGES_REQUESTED triggers rework or blocks false green completion', async () => {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'coagents-e2e-gate-'));
  const origExecute = runner.executeAgent;
  const cfg = {
    ...buildMockFleetConfig(),
    tokenLedgerPath: path.join(tmpRepo, 'test-token-ledger.json')
  };

  try {
    const origCalls = [];

    // Scenario A: DAG review exhausts maxReviewRounds (1 round) with CHANGES_REQUESTED -> MUST block (state='failed', reviewRejected=true, thread.status='waiting', NO green summary!)
    let planAttempt = 0;
    runner.executeAgent = (agent, opts) => {
      origCalls.push({ agentId: agent.id, stepId: opts.ledgerStepId, prompt: opts.prompt });
      if (opts.ledgerStepId === 't1') {
        planAttempt++;
        if (planAttempt === 1) {
          // First attempt simulates interrupted empty turn ("") -> should auto-retry instead of passing "执行完成。" downstream!
          return {
            promise: Promise.resolve({ ok: true, code: 0, text: '', sessionId: 'ag-empty-1' }),
            cancel: () => true
          };
        }
        return {
          promise: Promise.resolve({
            ok: true,
            code: 0,
            text: '已完成 UI 信息架构与 Δ1-Δ3 契约对齐方案，明确前后端文件边界。',
            sessionId: 'ag-plan-ok'
          }),
          cancel: () => true
        };
      }
      if (opts.ledgerStepId === 't2' || opts.ledgerStepId === 't3') {
        return {
          promise: Promise.resolve({
            ok: true,
            code: 0,
            text: `已完成 ${opts.ledgerStepId} 模块代码重构与单测验证。`,
            sessionId: `${agent.id}-${opts.ledgerStepId}`
          }),
          cancel: () => true
        };
      }
      // t4 DSH review rejects with CHANGES_REQUESTED
      return {
        promise: Promise.resolve({
          ok: true,
          code: 0,
          text: '## 审查结论：需打回\n发现写出前未复验票据且弹窗忙态锁定缺失。\nCHANGES_REQUESTED',
          sessionId: 'dsh-rev-1'
        }),
        cancel: () => true
      };
    };

    const thread = collab.createCollabThread({
      agentIds: ['antigravity', 'codex-personal', 'dsh'],
      dir: tmpRepo,
      prompt: '重构 UI 并修复隐私锁定风险',
      displayTitle: '验收未通过阻断测试',
      mode: 'dag',
      useWorktree: false,
      maxReviewRounds: 1,
      skipAutoJoin: true,
      precomputedTasks: [
        { id: 't1', agentId: 'antigravity', title: '方案对齐', role: 'plan', dependsOn: [], readonly: true },
        { id: 't2', agentId: 'codex-personal', title: '后端修复', role: 'worker', dependsOn: ['t1'], readonly: false, approvalLevel: 'turbo' },
        { id: 't3', agentId: 'antigravity', title: '前端重构', role: 'parallel_module', dependsOn: ['t1'], readonly: false, approvalLevel: 'turbo' },
        { id: 't4', agentId: 'dsh', title: '独立把关', role: 'review', dependsOn: ['t2', 't3'], readonly: true }
      ]
    }, cfg);
    collab.initWorkspaceContract(tmpRepo, thread);

    await new Promise((resolve, reject) => {
      const tmr = setTimeout(() => reject(new Error(`Scenario A timed out: status=${thread.status}, conv=${thread.convergence}`)), 3000);
      collab.scheduleCollab({
        thread,
        config: cfg,
        persistAndBroadcast: () => {
          const conv = collab.evaluateDagConvergence(thread);
          if (conv !== 'active' && thread.status !== 'running') {
            clearTimeout(tmr);
            resolve();
          }
        }
      });
    });

    assert.equal(planAttempt, 2, 'Empty first output on readonly plan step must auto-retry instead of silently passing');
    const revStep = thread.steps.find(s => s.id === 't4');
    assert.equal(revStep.verdict, 'CHANGES_REQUESTED');
    assert.equal(revStep.reviewRejected, true);
    assert.equal(revStep.state, 'failed', 'Rejected final review must NEVER be marked state="done"');
    assert.equal(thread.status, 'waiting', 'Thread with unapproved review must hold in waiting status instead of idle done');
    assert.ok(!thread.completionSynthesized, 'False green "协同执行汇总（零额外 Token 自动归档）" must NOT be emitted when review is rejected');
    assert.match(thread.preview, /验收未通过/);

    // Verify Needs You queue & Lark overview card surface rejection instead of green "全部完成"
    const needs = broker.getNeedsYouQueue({ collabThreads: [thread], threads: [] });
    assert.ok(needs.some(n => n.threadId === thread.id && n.kind === 'review_rejected'), 'Needs You inbox surfaces rejected review');

    const card = larkCards.buildCollabOverviewCard({ thread, webUrl: 'http://127.0.0.1:3210' });
    const cardJson = JSON.stringify(card);
    assert.match(cardJson, /验收未通过/);
    assert.doesNotMatch(cardJson, /全部完成/);

    // Scenario B: With maxReviewRounds=2, Round 1 CHANGES_REQUESTED automatically sends both t2 & t3 back for Round 2 rework and passes on Round 2 APPROVED!
    let reviewRoundCalls = 0;
    runner.executeAgent = (agent, opts) => {
      if (opts.ledgerStepId === 't4') {
        reviewRoundCalls++;
        if (reviewRoundCalls === 1) {
          return {
            promise: Promise.resolve({
              ok: true,
              code: 0,
              text: '第 1 轮发现清理卡片选择器冲突，请修复。\nCHANGES_REQUESTED',
              sessionId: 'dsh-r1'
            }),
            cancel: () => true
          };
        }
        return {
          promise: Promise.resolve({
            ok: true,
            code: 0,
            text: '第 2 轮复核确认独立容器已修复且回归测试通过。\nAPPROVED',
            sessionId: 'dsh-r2'
          }),
          cancel: () => true
        };
      }
      return {
        promise: Promise.resolve({
          ok: true,
          code: 0,
          text: `${opts.ledgerStepId} 已按最新要求完成实现与修复。`,
          sessionId: `${agent.id}-${opts.ledgerStepId}-r`
        }),
        cancel: () => true
      };
    };

    const threadRework = collab.createCollabThread({
      agentIds: ['codex-personal', 'antigravity', 'dsh'],
      dir: tmpRepo,
      prompt: '前后端联动修复并通过 DSH 复核',
      displayTitle: '自动返工闭环测试',
      mode: 'dag',
      useWorktree: false,
      maxReviewRounds: 2,
      skipAutoJoin: true,
      precomputedTasks: [
        { id: 't2', agentId: 'codex-personal', title: '后端修复', role: 'worker', dependsOn: [], readonly: false, approvalLevel: 'turbo' },
        { id: 't3', agentId: 'antigravity', title: '前端重构', role: 'parallel_module', dependsOn: [], readonly: false, approvalLevel: 'turbo' },
        { id: 't4', agentId: 'dsh', title: '独立把关', role: 'review', dependsOn: ['t2', 't3'], readonly: true }
      ]
    }, cfg);
    collab.initWorkspaceContract(tmpRepo, threadRework);

    await new Promise((resolve, reject) => {
      const tmr = setTimeout(() => reject(new Error(`Scenario B timed out: status=${threadRework.status}, conv=${threadRework.convergence}`)), 3000);
      collab.scheduleCollab({
        thread: threadRework,
        config: cfg,
        persistAndBroadcast: () => {
          const conv = collab.evaluateDagConvergence(threadRework);
          if (conv === 'all-done' && threadRework.status === 'idle') {
            clearTimeout(tmr);
            resolve();
          }
        }
      });
    });

    assert.equal(reviewRoundCalls, 2, 'DAG review automatically re-runs after upstream builders complete Round 2 rework');
    assert.equal(threadRework.steps.find(s => s.id === 't2').attempts, 2);
    assert.equal(threadRework.steps.find(s => s.id === 't3').attempts, 2);
    assert.equal(threadRework.steps.find(s => s.id === 't4').verdict, 'APPROVED');
    assert.equal(threadRework.steps.find(s => s.id === 't4').state, 'done');
    assert.equal(threadRework.status, 'idle');
    assert.equal(threadRework.completionSynthesized, true);
  } finally {
    runner.executeAgent = origExecute;
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});
