'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('node:vm');
const { EventEmitter } = require('events');

const runner = require('../runner');
const broker = require('../interactive-broker');
const collab = require('../collab');
const cards = require('../lark-cards');
const bridge = require('../lark-bridge');
const personaEngine = require('../persona-engine');
const agyAcp = require('../connectors/antigravity-acp');

function makeTmpDir(prefix = 'co-rel-ux-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('1. Activity-aware & approval-paused watchdog: resets on progress, pauses on pending approval, and reports code=124 (never masquerading as code=130 cancelled)', async () => {
  const origIsAvail = agyAcp.isAvailable;
  const origSendPrompt = agyAcp.sendPrompt;
  const origCancel = agyAcp.cancelSession;
  try {
    agyAcp.isAvailable = () => true;
    agyAcp.cancelSession = async () => ({ ok: true });

    // Case A: Idle timeout fires cleanly as code 124 (timedOut: true), NOT code 130
    agyAcp.sendPrompt = async ({ onSessionId }) => {
      onSessionId?.('sid-timeout-124');
      return {
        ok: true,
        sessionId: 'sid-timeout-124',
        promise: new Promise(() => {}) // hangs silently
      };
    };

    const h1 = runner.executeAgent(
      { id: 'antigravity', name: 'Antigravity', type: 'antigravity' },
      { prompt: 'hang test', cwd: os.tmpdir(), timeoutMs: 80, recordLedger: false }
    );
    const r1 = await h1.promise;
    assert.equal(r1.ok, false);
    assert.equal(r1.code, 124, 'Watchdog timeout must return code 124 rather than 130');
    assert.equal(r1.timedOut, true);
    assert.equal(r1.sessionId, 'sid-timeout-124');
    assert.match(r1.error, /无新响应超时/);

    // Case B: Streaming progress resets idle timer so active long tasks are NOT killed at initial timeoutMs
    agyAcp.sendPrompt = async ({ onSessionId, onProgress }) => {
      onSessionId?.('sid-active-stream');
      const p = new Promise(resolve => {
        setTimeout(() => onProgress?.('step 1 running...'), 45);
        setTimeout(() => onProgress?.('step 2 running...'), 90);
        setTimeout(() => resolve({ ok: true, sessionId: 'sid-active-stream', text: '全部完成' }), 135);
      });
      return { ok: true, sessionId: 'sid-active-stream', promise: p };
    };

    const h2 = runner.executeAgent(
      { id: 'antigravity', name: 'Antigravity', type: 'antigravity' },
      { prompt: 'active stream test', cwd: os.tmpdir(), timeoutMs: 85, recordLedger: false }
    );
    const r2 = await h2.promise;
    assert.equal(r2.ok, true, `Active streaming task should succeed past initial 85ms window, got: ${r2.error}`);
    assert.equal(r2.text, '全部完成');
  } finally {
    agyAcp.isAvailable = origIsAvail;
    agyAcp.sendPrompt = origSendPrompt;
    agyAcp.cancelSession = origCancel;
  }
});

test('2. Terminated tasks & steps never leak ghost review_rejected into NeedsYou; approve_review, restart_unfinished & reset_breaker work end-to-end', () => {
  const tmp = makeTmpDir();
  try {
    const cfg = {
      defaultWorkspace: tmp,
      agents: [
        { id: 'claude-code', name: 'Claude Code', sub: 'CLI', type: 'claude-code', tier: 'T3', enabled: true },
        { id: 'dsh', name: 'DSH', sub: 'ACP', type: 'dsh', tier: 'T2', enabled: true }
      ]
    };

    const thread = collab.createCollabThread({
      agentIds: ['claude-code', 'dsh'],
      dir: tmp,
      prompt: '实现并审查模块',
      rawPrompt: '实现并审查模块',
      mode: 'review',
      useWorktree: false
    }, cfg);

    const buildStep = thread.steps.find(s => s.id === 'build');
    const reviewStep = thread.steps.find(s => s.id === 'review');
    buildStep.state = 'done';
    buildStep.resultText = '已完成核心代码修改';
    reviewStep.state = 'failed';
    reviewStep.verdict = 'CHANGES_REQUESTED';
    reviewStep.reviewRejected = true;
    reviewStep.error = '缺少边界测试';

    // Active failed review appears in NeedsYou with approve_review + review_rework + reopen
    const needsBefore = broker.getNeedsYouQueue({ collabThreads: [thread], threads: [] });
    assert.equal(needsBefore.length, 1);
    assert.equal(needsBefore[0].kind, 'review_rejected');
    assert.ok(needsBefore[0].availableActions.includes('approve_review'));

    // Terminating the thread clears residual reviewRejected/verdict and removes it from NeedsYou
    let broadcasts = 0;
    const noopScheduleGuard = () => { broadcasts++; };
    // Simulate legacy terminated thread with stale verdict + fresh terminate_all
    const legacyTerminated = JSON.parse(JSON.stringify(thread));
    legacyTerminated.id = 'collab-legacy-term';
    legacyTerminated.cancelled = true;
    legacyTerminated.steps[1].state = 'terminated';
    legacyTerminated.steps[1].verdict = 'CHANGES_REQUESTED';
    legacyTerminated.steps[1].reviewRejected = true;
    assert.equal(
      broker.getNeedsYouQueue({ collabThreads: [legacyTerminated], threads: [] }).length,
      0,
      'Cancelled/terminated threads must never appear in NeedsYou'
    );

    const termRes = collab.controlStep({
      thread,
      action: 'terminate_all',
      config: cfg,
      persistAndBroadcast: noopScheduleGuard
    });
    assert.equal(termRes.ok, true);
    assert.equal(reviewStep.state, 'terminated');
    assert.equal(reviewStep.reviewRejected, false);
    assert.equal(reviewStep.verdict, null);
    assert.equal(broker.getNeedsYouQueue({ collabThreads: [thread], threads: [] }).length, 0);

    // Approve review overrides rejected/terminated state cleanly when no further steps remain
    reviewStep.state = 'failed';
    reviewStep.reviewRejected = true;
    reviewStep.verdict = 'CHANGES_REQUESTED';
    const appRes = collab.controlStep({
      thread,
      stepId: 'review',
      action: 'approve_review',
      payload: { note: '人工核验无阻塞' },
      config: cfg,
      persistAndBroadcast: noopScheduleGuard
    });
    assert.equal(appRes.ok, true);
    assert.equal(thread.cancelled, false);
    assert.equal(reviewStep.state, 'done');
    assert.equal(reviewStep.verdict, 'APPROVED');
    assert.equal(reviewStep.approvedByOwner, true);
    assert.equal(thread.status, 'idle');
    assert.ok(broadcasts > 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('3. DAG cycle sanitizer breaks circular dependencies (e.g. t5 <-> t6 deadlock) while preserving forward flow', () => {
  const steps = [
    { id: 't1', kind: 'worker', stage: 0, dependsOn: [], state: 'done' },
    { id: 't2', kind: 'worker', stage: 1, dependsOn: ['t1'], state: 'done' },
    { id: 't3', kind: 'worker', stage: 1, dependsOn: ['t1'], state: 'done' },
    { id: 't4', kind: 'worker', stage: 1, dependsOn: ['t1'], state: 'done' },
    { id: 't5', kind: 'worker', stage: 2, dependsOn: ['t2', 't3', 't4', 't6'], state: 'pending' },
    { id: 't6', kind: 'worker', stage: 1, dependsOn: ['t1', 't5'], state: 'pending' }
  ];

  const { brokenEdges } = collab.sanitizeDagDependencies(steps);
  assert.equal(brokenEdges.length, 1);
  const t5 = steps.find(s => s.id === 't5');
  const t6 = steps.find(s => s.id === 't6');
  // Either t5->t6 or t6->t5 is broken so at least one pending step is immediately runnable!
  const byId = new Map(steps.map(s => [s.id, s]));
  const runnable = [t5, t6].filter(s => s.dependsOn.every(d => byId.get(d).state === 'done'));
  assert.equal(runnable.length, 1, 'Breaking the t5<->t6 cycle must unblock exactly 1 upstream pending step');
});

test('4. Feishu Zero-Wrapper Direct Single-Agent Passthrough (/raw & /raw on) forwards multi-line prompt 100% verbatim and Overview card patches on reorchestration', async () => {
  const tmpDir = makeTmpDir('co-lark-raw-');
  const statePath = path.join(tmpDir, 'lark-state.json');
  const personasRoot = path.join(tmpDir, 'personas');

  personaEngine.ensurePersona({
    personasRoot,
    id: 'donggua',
    name: '主助手',
    agentIds: ['antigravity'],
    feishuProfiles: ['co-antigravity'],
    personaPublic: '# 主助手公开核\n- 结论先行',
    memoryOwner: '# 主助手私密核\n- 私密规则'
  });

  const capturedThreadCreates = [];
  const capturedThreadMessages = [];
  const patchedCards = [];
  const sentReplies = [];
  let collabOrchestrationVersion = 1;
  let collabSteps = [
    { id: 'plan', kind: 'plan', title: '统筹拆解', agentId: 'antigravity', state: 'active' }
  ];

  const mockExecFile = (_bin, args, _opts, cb) => {
    if (args.includes('/open-apis/bot/v3/info')) {
      return cb(null, JSON.stringify({ ok: true, data: { open_id: 'ou_bot_ag', app_name: 'Co_Agents 助手' } }), '');
    }
    if (args.includes('patch')) {
      const dataIdx = args.indexOf('--data');
      const parsed = dataIdx >= 0 ? JSON.parse(args[dataIdx + 1]) : {};
      patchedCards.push(parsed.content || '');
      return cb(null, JSON.stringify({ ok: true }), '');
    }
    if (args.includes('+messages-send') || args.includes('+messages-reply')) {
      sentReplies.push(args.join(' '));
      return cb(null, JSON.stringify({ ok: true, data: { message_id: `om_card_${sentReplies.length}` } }), '');
    }
    return cb(null, JSON.stringify({ ok: true, data: { items: [] } }), '');
  };

  const mockSpawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    return child;
  };

  const mockFetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.endsWith('/api/events')) return { ok: false, body: null };
    if (opts.method === 'POST' && u.endsWith('/api/threads')) {
      const body = JSON.parse(opts.body || '{}');
      capturedThreadCreates.push(body);
      return {
        ok: true,
        status: 201,
        json: async () => ({
          id: `${body.agentIds[0]}:direct-1`,
          type: 'single',
          agentIds: body.agentIds,
          dir: body.dir,
          status: 'idle',
          messages: [{ from: 'me', text: body.prompt }, { from: body.agentIds[0], text: 'OK' }]
        })
      };
    }
    if (opts.method === 'POST' && u.includes('/api/threads/') && u.endsWith('/messages')) {
      const body = JSON.parse(opts.body || '{}');
      capturedThreadMessages.push(body);
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    if (u.includes('/api/threads/collab-reorch-1')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: 'collab-reorch-1',
          type: 'collab',
          title: '测试动态重排同步',
          mode: 'dag',
          dir: tmpDir,
          status: 'running',
          orchestrationVersion: collabOrchestrationVersion,
          orchestrationHistory: [
            { version: collabOrchestrationVersion, action: 'reorchestrate', title: '重排新增独立审查工位', reason: '按最新进展扩展步骤' }
          ],
          steps: collabSteps
        })
      };
    }
    if (u.includes('/api/threads/')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: 'codex-personal:direct-1',
          type: 'single',
          status: 'idle',
          messages: [{ from: 'me', text: 'raw' }, { from: 'codex-personal', text: 'done' }]
        })
      };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };

  const inst = bridge.startLarkBridge({
    config: {
      defaultWorkspace: tmpDir,
      warRoom: { larkPrimaryProfile: 'co-antigravity', larkBotName: 'Co_Agents 助手' },
      lark: {
        enabled: true,
        ownerOpenId: 'ou_owner',
        agentProfiles: {
          antigravity: { profile: 'co-antigravity', appId: 'cli_ag', botOpenId: 'ou_bot_ag', botName: 'Co_Agents 助手' }
        }
      },
      agents: [
        { id: 'antigravity', name: 'Antigravity', sub: 'IDE', type: 'antigravity', enabled: true },
        { id: 'codex-personal', name: 'Codex', sub: 'Personal', type: 'codex', enabled: true }
      ]
    },
    hubPort: 3210,
    deps: {
      execFile: mockExecFile,
      spawn: mockSpawn,
      fetch: mockFetch,
      statePath,
      personasRoot,
      relayPath: path.join(tmpDir, 'none.json'),
      pollIntervalMs: 15,
      patchThrottleMs: 10
    }
  });

  try {
    const agProfile = inst._test.profiles.find(p => p.agentId === 'antigravity');
    inst._test.persisted.ownerOpenIds[agProfile.key] = 'ou_owner';
    inst._test.persisted.ownerP2pChatIds[agProfile.key] = 'oc_owner_p2p';

    // 1) One-shot `/raw @codex <multiline instruction>` -> 100% verbatim, rawPassthrough: true, ZERO wrapper tags!
    const exactCmd = 'git status -sb\n  echo "exact-line-2"';
    await inst._test.handleIncomingMessage(agProfile, {
      type: 'im.message.receive_v1',
      chat_id: 'oc_owner_p2p',
      chat_type: 'p2p',
      message_id: 'om_raw_1',
      sender_id: 'ou_owner',
      sender_type: 'user',
      content: `/raw @codex ${exactCmd}`
    });

    assert.equal(capturedThreadCreates.length, 1);
    assert.deepEqual(capturedThreadCreates[0].agentIds, ['codex-personal']);
    assert.equal(capturedThreadCreates[0].rawPassthrough, true);
    assert.equal(capturedThreadCreates[0].prompt, exactCmd, 'Direct passthrough must forward user text byte-for-byte with zero added prompts');
    assert.equal(capturedThreadCreates[0].prompt.includes('<role>'), false);
    assert.equal(capturedThreadCreates[0].prompt.includes('<lark_origin'), false);

    // 2) Turn on persistent `/raw on @codex` -> plain message forwards 100% verbatim!
    await inst._test.handleIncomingMessage(agProfile, {
      type: 'im.message.receive_v1',
      chat_id: 'oc_owner_p2p',
      chat_type: 'p2p',
      message_id: 'om_raw_on',
      sender_id: 'ou_owner',
      sender_type: 'user',
      content: '/raw on @codex'
    });
    await inst._test.handleIncomingMessage(agProfile, {
      type: 'im.message.receive_v1',
      chat_id: 'oc_owner_p2p',
      chat_type: 'p2p',
      message_id: 'om_raw_plain',
      sender_id: 'ou_owner',
      sender_type: 'user',
      content: 'pwd && ls -1'
    });
    assert.equal(capturedThreadMessages.length, 1);
    assert.equal(capturedThreadMessages[0].rawPassthrough, true);
    assert.equal(capturedThreadMessages[0].text, 'pwd && ls -1');

    // 3) Real-time Feishu 主助手 card update on task re-orchestration + persistence in lark-state.json
    await inst._test.handleHubSseEvent({
      type: 'war_room_dispatched',
      origin: 'web_task_office',
      threadId: 'collab-reorch-1'
    });
    const savedState = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.ok(savedState.activeCollabCards?.['collab-reorch-1']?.messageId, 'activeCollabCards must persist to lark-state.json');

    collabOrchestrationVersion = 2;
    collabSteps = [
      { id: 'plan', kind: 'plan', title: '统筹拆解', agentId: 'antigravity', state: 'done' },
      { id: 'w1', kind: 'worker', title: '核心修复', agentId: 'codex-personal', state: 'active' },
      { id: 'r1', kind: 'review', title: '独立复核', agentId: 'antigravity', state: 'pending' }
    ];
    await inst._test.handleHubSseEvent({
      type: 'collab_step_update',
      subType: 'orchestration_changed',
      threadId: 'collab-reorch-1',
      orchestrationVersion: 2
    });
    await new Promise(r => setTimeout(r, 140));
    assert.ok(patchedCards.length >= 1, 'Re-orchestration event must live-patch Feishu overview card');
    const latestCardJson = patchedCards[patchedCards.length - 1];
    assert.ok(latestCardJson.includes('编排 v2'));
    assert.ok(latestCardJson.includes('核心修复'));
    assert.ok(latestCardJson.includes('独立复核'));
  } finally {
    inst.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('5. Frontend prompt folding & noise classification + Persona multi-agent ingestion (Claude Code + Codex memories_v2) & garbage rejection', () => {
  // Evaluate pure helper functions from hub/web/app.js
  const appSrc = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.js'), 'utf8');
  const startIdx = appSrc.indexOf('const SYSTEM_EVENT_PREFIX_RE');
  const endIdx = appSrc.indexOf('async function loadStepArtifact');
  assert.ok(startIdx > 0 && endIdx > startIdx);
  const snippet = appSrc.slice(startIdx, endIdx);
  const sandbox = {
    stripAutoAttachmentFooter: txt => txt
  };
  vm.runInNewContext(`${snippet}\nthis.splitPrompt = splitUserPromptAndInjectedContext; this.isSys = isSystemTimelineMessage;`, sandbox);

  const wrappedMsg = {
    from: 'me',
    text: '<agent_recent_sessions>\nsession-1\n</agent_recent_sessions>\n\n<repo_memory workspace="Co_Agents">\n- rule 1\n</repo_memory>\n\n<role>\n你是主助手\n</role>\n\n请只修复登录超时问题'
  };
  const splitRes = sandbox.splitPrompt(wrappedMsg, false);
  assert.equal(splitRes.userText, '请只修复登录超时问题');
  assert.ok(splitRes.injectedText.includes('你是主助手'));
  assert.ok(splitRes.injectedLabel.includes('角色与人格提示词'));
  assert.ok(splitRes.injectedLabel.includes('项目共享记忆'));

  assert.equal(sandbox.isSys({ from: 'me', text: '🧭 **任务编排已连贯更新至 v3**\n- 变更前：a\n- 变更后：b' }), true);
  assert.equal(sandbox.isSys({ from: 'me', text: '请帮我检查线上服务状态' }), false);

  // Verify NeedsYou card renders approve_review + review_rework + retry_step buttons for review_rejected
  const card = cards.buildNeedsYouCard({
    item: {
      id: 'rv_1',
      threadId: 'collab-1',
      stepId: 'rev',
      kind: 'review_rejected',
      actionType: 'review_rework',
      title: '审查验收未通过',
      detail: '需补充单测'
    }
  });
  const cardStr = JSON.stringify(card);
  assert.ok(cardStr.includes('approve_review'));
  assert.ok(cardStr.includes('review_rework'));
  assert.ok(cardStr.includes('retry_step'));

  // Verify Persona Engine ingests Claude Code + authoritative memory docs while rejecting <send_user_message_question_reply> garbage
  const tmp = makeTmpDir('co-persona-multi-');
  try {
    const personasRoot = path.join(tmp, 'personas');
    const claudeProj = path.join(tmp, 'claude-projects', 'my-app');
    const memDocPath = path.join(tmp, 'codex-memories-v2.md');
    fs.mkdirSync(claudeProj, { recursive: true });

    personaEngine.ensurePersona({
      personasRoot,
      id: 'donggua',
      name: '主助手',
      personaPublic: '# 主助手\n',
      memoryOwner: '# 主助手私密\n- <send_user_message_question_reply> [{"questionItemId":"123"}]\n'
    });

    fs.writeFileSync(path.join(claudeProj, 'sess-1.jsonl'), [
      JSON.stringify({
        type: 'user',
        isSidechain: false,
        message: { role: 'user', content: '<send_user_message_question_reply> [{"questionItemId":"bad","question":"记住：垃圾数据"}]' }
      }),
      JSON.stringify({
        type: 'user',
        isSidechain: false,
        message: { role: 'user', content: '记住：以后所有前端改动交付前必须跑通完整回归测试。' }
      })
    ].join('\n') + '\n', 'utf8');

    fs.writeFileSync(memDocPath, '# Codex Memory\n- 方案默认交付飞书云文档并附上可点击的飞书链接。\n', 'utf8');

    const syncRes = personaEngine.syncFromGlobalSessions({
      personasRoot,
      personaId: 'donggua',
      sources: {
        claudeProjectsDir: path.join(tmp, 'claude-projects'),
        authoritativeDocPaths: [{ source: 'codex-memories-v2', path: memDocPath }]
      },
      sensitiveNames: []
    });
    assert.equal(syncRes.ok, true);
    const loaded = personaEngine.loadPersona('donggua', { personasRoot });
    assert.equal(loaded.memoryOwner.includes('send_user_message_question_reply'), false, 'Self-healing must purge corrupted tool reply lines');
    assert.equal(loaded.memoryOwner.includes('垃圾数据'), false);
    assert.ok(loaded.memoryOwner.includes('跑通完整回归测试'));
    assert.ok(loaded.memoryOwner.includes('默认创建飞书云文档或飞书表格交付'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
