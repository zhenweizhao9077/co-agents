'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { startLarkBridge } = require('../lark-bridge');
const cards = require('../lark-cards');
const collab = require('../collab');
const { createCompletionWatcher } = require('../completion-watcher');

function makeTempStatePath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'co-lark-unified-'));
  return path.join(dir, 'lark-state.json');
}

function createMockBridge({ statePath, fetchImpl, failNextSend = () => false, seedState = null } = {}) {
  if (seedState) {
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, JSON.stringify(seedState, null, 2), 'utf8');
  }
  const cliCalls = [];
  const config = {
    port: 3210,
    defaultWorkspace: '/tmp',
    warRoom: {
      larkPrimaryProfile: 'co-antigravity',
      larkBotName: 'Co_Agents 助手',
      larkMirrorWebTasks: true
    },
    lark: {
      enabled: true,
      cliPath: '/usr/bin/true',
      profile: 'cli_pumpkin',
      appId: 'cli_pumpkin',
      botName: 'Co_Agents 助手',
      ownerOpenId: 'ou_owner_main',
      cardCallbacks: true,
      agentProfiles: {
        antigravity: {
          profile: 'co-antigravity',
          appId: 'cli_donggua',
          botName: 'Co_Agents 助手',
          warRoomPrimary: true
        },
        dsh: {
          profile: 'co-dsh',
          appId: 'cli_dsh',
          botName: 'DSH 助手'
        }
      }
    },
    agents: [
      { id: 'antigravity', name: 'Antigravity', sub: '主力参谋', enabled: true },
      { id: 'dsh', name: 'DSH', sub: '限量GPT', enabled: true },
      { id: 'codex-personal', name: 'Codex', sub: '个人GPT', enabled: true }
    ]
  };

  const bridge = startLarkBridge({
    config,
    hubPort: 3210,
    deps: {
      statePath,
      internalAuthToken: 'test-token',
      skipConsumers: true,
      skipSse: true,
      fetch: fetchImpl || (async () => ({ ok: true, status: 200, json: async () => ({ ok: true, messages: [] }) })),
      spawn: () => ({ stdout: { on() {} }, stderr: { on() {} }, on() {}, kill() {} }),
      execFile: (_bin, args, _opts, cb) => {
        const profileIdx = args.indexOf('--profile');
        const profile = profileIdx >= 0 ? args[profileIdx + 1] : '(default)';
        const isSend = args.includes('+messages-send') || args.includes('+messages-reply');
        cliCalls.push({ profile, args: [...args] });
        if (isSend && failNextSend(profile, args)) {
          return cb(new Error('network_timeout'), '', 'network_timeout');
        }
        const msgId = `om_mock_${cliCalls.length}`;
        const payload = { ok: true, data: { message_id: msgId, chat_id: `oc_p2p_${profile}` } };
        cb(null, JSON.stringify(payload), '');
      }
    }
  });
  return { bridge, cliCalls, config };
}

test('all approvals, desktop waitings, decision gates, and economy alerts route exclusively via Co_Agents 助手 (even with ownerOpenId only)', async () => {
  const statePath = makeTempStatePath();
  // Explicitly seed NO ownerP2pChatId, only ownerOpenId on manager profile (real production state!)
  const { bridge, cliCalls } = createMockBridge({ statePath });
  try {
    // 1) Interactive approval from DSH
    await bridge._test.handleHubSseEvent({
      type: 'interaction_registered',
      requestId: 'req_dsh_1',
      threadId: 'dsh:sess-1',
      agentId: 'dsh',
      kind: 'permission',
      title: '执行高危命令确认',
      detail: 'git push --force',
      options: [{ id: 'allow', label: '允许' }, { id: 'reject', label: '拒绝' }]
    });

    // 2) Decision gate opened (no collabChat / defaultNotifyChat -> must NOT be dropped!)
    await bridge._test.handleHubSseEvent({
      type: 'decision_gate_opened',
      gateId: 'gate_999',
      threadId: 'collab-1',
      stepId: 't2',
      stepLabel: '数据库变更',
      agentId: 'codex-personal',
      title: '是否执行表结构迁移',
      detail: '确认新增字段？',
      options: [{ id: 'approve', label: '同意迁移' }, { id: 'reject', label: '暂缓' }]
    });

    // 3) Desktop waiting detected
    await bridge._test.handleHubSseEvent({
      type: 'desktop_waiting_detected',
      id: 'desktop:antigravity:s1:0',
      threadId: 'antigravity:s1',
      agentId: 'antigravity',
      kind: 'question',
      title: 'Antigravity 桌面端提问',
      detail: '选择部署环境'
    });

    // 4) Economy guard tripped
    await bridge._test.handleHubSseEvent({
      type: 'economy_guard_tripped',
      threadId: 'collab-1',
      stepId: 't2',
      kind: 'sota_budget_cap_exceeded',
      detail: '触发 SOTA 成本护栏'
    });

    const sends = cliCalls.filter(c => c.args.includes('+messages-send'));
    assert.equal(sends.length, 4, 'all 4 approval/alert events must be sent without dropping decision_gate');
    for (const s of sends) {
      assert.equal(s.profile, 'cli_pumpkin', 'every approval/alert MUST be sent via Co_Agents 助手 (cli_pumpkin)');
    }
    // First send used --user-id ou_owner_main and cached chat_id for subsequent sends
    assert.ok(sends[0].args.includes('--user-id') && sends[0].args.includes('ou_owner_main'));
    assert.ok(sends[1].args.includes('--chat-id') && sends[1].args.includes('oc_p2p_cli_pumpkin'));
  } finally {
    bridge.stop();
  }
});

test('Feishu Decision Gate card button and /decide forward exact gateId to real collab.controlStep and reject stale gateId', async () => {
  const statePath = makeTempStatePath();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'co-gate-e2e-'));
  const cfg = {
    agents: [{ id: 'antigravity', name: 'Antigravity', enabled: true }]
  };
  const thread = collab.createCollabThread({
    agentIds: ['antigravity'],
    dir,
    prompt: 'gate e2e',
    mode: 'dag',
    useWorktree: false,
    skipAutoJoin: true,
    precomputedTasks: [{ id: 't1', title: '实施', agentId: 'antigravity', prompt: 'do work' }]
  }, cfg);
  thread.steps[0].state = 'blocked';
  thread.steps[0].decisionGate = {
    gateId: 'gate_live_2',
    status: 'pending',
    question: '是否上线？',
    options: ['同意上线', '暂缓'],
    createdAt: new Date().toISOString()
  };

  const controlRequests = [];
  const { bridge } = createMockBridge({
    statePath,
    seedState: {
      ownerOpenIds: { cli_pumpkin: 'ou_owner_main' },
      ownerP2pChatIds: { cli_pumpkin: 'oc_p2p_cli_pumpkin' }
    },
    fetchImpl: async (url, init = {}) => {
      if (String(url).endsWith('/control')) {
        const body = JSON.parse(init.body || '{}');
        controlRequests.push(body);
        const result = collab.controlStep({
          thread,
          stepId: body.stepId,
          action: body.action,
          payload: body,
          config: cfg,
          persistAndBroadcast: () => {}
        });
        return {
          ok: Boolean(result.ok),
          status: result.ok ? 200 : (result.statusCode || 400),
          json: async () => result
        };
      }
      if (String(url).endsWith('/api/bootstrap')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            needsYou: [
              { id: 'gate_live_2', threadId: thread.id, stepId: 't1', stepLabel: '实施', actionType: 'resolve_gate', options: [{ id: '同意上线', label: '同意上线' }] },
              { id: 'gate_other_3', threadId: 'collab-other', stepId: 't2', stepLabel: '其他门禁', actionType: 'resolve_gate', options: [{ id: '同意', label: '同意' }] }
            ]
          })
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
  });

  try {
    // 1) Generate real Feishu card and extract button callback value for STALE gateId -> rejected!
    const staleCard = cards.buildNeedsYouCard({
      item: {
        id: 'gate_old_1',
        gateId: 'gate_old_1',
        threadId: thread.id,
        stepId: 't1',
        kind: 'decision_gate',
        title: '旧门禁',
        detail: '旧问题',
        options: [{ id: '暂缓', label: '暂缓' }],
        actionType: 'resolve_gate'
      }
    });
    const staleBtn = JSON.stringify(staleCard).match(/"coAction":"resolve_gate"[^}]+/);
    assert.ok(staleBtn, 'card must contain resolve_gate callback');
    const staleVal = JSON.parse(`{${staleBtn[0]}}`);
    assert.equal(staleVal.gateId, 'gate_old_1');

    const pumpkin = bridge._test.profiles.find(p => p.key === 'cli_pumpkin');
    await bridge._test.handleCardAction(pumpkin, {
      event: {
        action: { value: staleVal },
        operator: { open_id: 'ou_owner_main' },
        context: { open_chat_id: 'oc_p2p_cli_pumpkin', open_message_id: 'om_1' },
        token: 'tok_1'
      }
    });
    assert.equal(controlRequests[0].gateId, 'gate_old_1');
    assert.equal(thread.steps[0].decisionGate.status, 'pending', 'stale gate card MUST NOT resolve current live gate');

    // 2) Multi-gate /decide without explicit gateId MUST ask user to specify instead of blindly picking first
    await bridge._test.handleIncomingMessage(pumpkin, {
      chat_id: 'oc_p2p_cli_pumpkin',
      chat_type: 'p2p',
      message_id: 'om_cmd_1',
      sender_id: 'ou_owner_main',
      sender_type: 'user',
      content: '/decide 同意上线'
    });
    assert.equal(controlRequests.length, 1, 'ambiguous /decide across multiple gates must NOT blindly resolve');

    // 3) Real live card button carries gate_live_2 -> succeeds and resumes step
    const liveCard = cards.buildNeedsYouCard({
      item: {
        id: 'gate_live_2',
        gateId: 'gate_live_2',
        threadId: thread.id,
        stepId: 't1',
        kind: 'decision_gate',
        title: '上线门禁',
        detail: '是否上线？',
        options: [{ id: '同意上线', label: '同意上线' }],
        actionType: 'resolve_gate'
      }
    });
    const liveBtn = JSON.stringify(liveCard).match(/"coAction":"resolve_gate"[^}]+/);
    const liveVal = JSON.parse(`{${liveBtn[0]}}`);
    await bridge._test.handleCardAction(pumpkin, {
      event: {
        action: { value: liveVal },
        operator: { open_id: 'ou_owner_main' },
        context: { open_chat_id: 'oc_p2p_cli_pumpkin', open_message_id: 'om_2' },
        token: 'tok_2'
      }
    });
    assert.equal(controlRequests[1].gateId, 'gate_live_2');
    assert.equal(thread.steps[0].decisionGate.status, 'resolved');
  } finally {
    bridge.stop();
  }
});

test('all completion summaries (single, bot, collab_completed) route exclusively via 主助手, suppress mid-collab spam, persist dedup ONLY after success', async () => {
  const statePath = makeTempStatePath();
  let failBudget = 2; // fail both sendCard and its fallbackText on the first attempt
  const { bridge, cliCalls } = createMockBridge({
    statePath,
    seedState: {
      ownerOpenIds: {
        cli_pumpkin: 'ou_owner_main',
        'co-antigravity': 'ou_owner_donggua'
      },
      ownerP2pChatIds: {
        'co-antigravity': 'oc_p2p_donggua'
      }
    },
    failNextSend: () => {
      if (failBudget > 0) {
        failBudget -= 1;
        return true;
      }
      return false;
    }
  });

  try {
    // 1) Mid-collab step completions MUST produce 0 sendCard messages (no spam!)
    await bridge._test.handleHubSseEvent({
      type: 'collab_step_update',
      threadId: 'collab-99',
      stepId: 't1',
      agentId: 'antigravity',
      state: 'done',
      summary: 't1 done'
    });
    assert.equal(cliCalls.filter(c => c.args.includes('+messages-send')).length, 0, 'mid-collab step done must NOT spam');

    // 2) collab_completed first attempt fails to send -> must NOT burn dedup key, retry succeeds via 主助手!
    const collabDoneEv = {
      type: 'collab_completed',
      threadId: 'collab-99',
      terminalCycle: 1,
      completionKey: 'collab:collab-99:c1',
      outcome: 'done',
      title: '全链路发布任务',
      dir: '/Users/demo/Desktop/Co_Agents',
      origin: 'web_task_office',
      agentIds: ['antigravity', 'dsh'],
      summary: '全部修复并验证通过',
      deliverables: { files: ['hub/lark-bridge.js'], links: ['https://example.com/app'] }
    };
    await bridge._test.handleHubSseEvent(collabDoneEv);
    assert.equal(Boolean(bridge._test.persisted.notifiedCompletions['collab:collab-99:c1']), false, 'failed send must NOT mark completion as notified');

    await bridge._test.handleHubSseEvent(collabDoneEv);
    assert.equal(Boolean(bridge._test.persisted.notifiedCompletions['collab:collab-99:c1']), true, 'successful send must persist dedup marker');

    // Replaying the same collab_completed after restart must NOT double-send
    const sendsAfterFirst = cliCalls.filter(c => c.args.includes('+messages-send')).length;
    await bridge._test.handleHubSseEvent(collabDoneEv);
    assert.equal(cliCalls.filter(c => c.args.includes('+messages-send')).length, sendsAfterFirst);

    // 3) Single-session completion from web_task_office + Bot completion -> both sent via 主助手 (co-antigravity)
    await bridge._test.handleHubSseEvent({
      type: 'single_turn_completed',
      threadId: 'codex-personal:s-42',
      agentId: 'codex-personal',
      turnId: 'turn_1_abc',
      ok: true,
      origin: 'web_task_office',
      title: '单会话测试',
      summary: '单任务已完成',
      deliverables: { outputPath: '/tmp/out.md', files: ['hub/server.js'] }
    });
    await bridge._test.handleHubSseEvent({
      type: 'bot_run_completed',
      notifyLark: true,
      runId: 'botrun_1',
      botId: 'bot-daily',
      botName: '每日巡检',
      agentId: 'antigravity',
      ok: true,
      summary: '巡检无异常',
      outputPath: '/tmp/botrun_1.md',
      deliverables: { outputPath: '/tmp/botrun_1.md', files: [], links: [] }
    });

    const sends = cliCalls.filter(c => c.args.includes('+messages-send'));
    // Expected: 2 failed (card+fallback) + 1 succeeded collab_completed + 1 single_turn_completed + 1 bot_run_completed = 5 send attempts, all on co-antigravity
    assert.equal(sends.length, 5);
    for (const s of sends) {
      assert.equal(s.profile, 'co-antigravity', 'all completion summaries MUST route via 主助手 (co-antigravity)');
    }
  } finally {
    bridge.stop();
  }

  // 4) Simulate Hub restart loading persisted lark-state.json -> dedup survives restart!
  const { bridge: restarted, cliCalls: restartedCalls } = createMockBridge({ statePath });
  try {
    await restarted._test.handleHubSseEvent({
      type: 'collab_completed',
      threadId: 'collab-99',
      terminalCycle: 1,
      completionKey: 'collab:collab-99:c1',
      outcome: 'done',
      title: '全链路发布任务',
      summary: '重放不应再发'
    });
    assert.equal(restartedCalls.filter(c => c.args.includes('+messages-send')).length, 0, 'persisted dedup must prevent duplicate send after Hub restart');
  } finally {
    restarted.stop();
  }
});

test('completion-watcher seeds baseline with 0 backfill, filters collab subordinates, and emits once on running->idle', async () => {
  let threads = [
    { id: 'antigravity:old-idle', status: 'idle', agentIds: ['antigravity'], title: '历史会话' },
    { id: 'antigravity:active-1', status: 'running', agentIds: ['antigravity'], title: '原生桌面任务' },
    { id: 'codex-personal:sub-1', status: 'running', agentIds: ['codex-personal'], title: '协同子步骤' }
  ];
  const emitted = [];
  const watcher = createCompletionWatcher({
    listThreads: async () => threads,
    getThreadDetail: async id => ({
      id,
      title: '原生桌面任务',
      dir: '/tmp/demo',
      agentIds: [id.split(':')[0]],
      messages: [{ from: 'me', text: '干活' }, { from: 'antigravity', text: '原生任务已完整产出 https://example.com/res' }]
    }),
    isSubordinate: t => String(t.id || '').includes('sub-1'),
    onCompleted: ev => emitted.push(ev)
  });

  // First tick: seed only, 0 notifications
  await watcher.tick();
  assert.equal(emitted.length, 0);

  // Both active-1 and sub-1 transition to idle
  threads = [
    { id: 'antigravity:old-idle', status: 'idle', agentIds: ['antigravity'], title: '历史会话' },
    { id: 'antigravity:active-1', status: 'idle', agentIds: ['antigravity'], title: '原生桌面任务' },
    { id: 'codex-personal:sub-1', status: 'idle', agentIds: ['codex-personal'], title: '协同子步骤' }
  ];
  await watcher.tick();
  assert.equal(emitted.length, 1, 'only non-subordinate native session emits completion');
  assert.equal(emitted[0].threadId, 'antigravity:active-1');
  assert.ok(emitted[0].deliverables.links.includes('https://example.com/res'));

  // Subsequent idle tick must not re-emit
  await watcher.tick();
  assert.equal(emitted.length, 1);
});
