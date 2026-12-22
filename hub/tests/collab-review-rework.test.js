'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const collab = require('../collab');
const runner = require('../runner');
const broker = require('../interactive-broker');
const codexConnector = require('../connectors/codex');

test('CHANGES_REQUESTED clears stale review verdict, updates orchestration revision, and keeps thread running without fake paused/blocked state', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'co-rework-flow-'));
  const cfg = {
    agents: [
      { id: 'antigravity', name: 'Antigravity', tier: 'T1', enabled: true },
      { id: 'dsh', name: 'DSH', tier: 'T2', enabled: true }
    ]
  };

  let reviewCalls = 0;
  let workerCalls = 0;
  let capturedReworkSnapshot = null;

  const origExec = runner.executeAgent;
  runner.executeAgent = (agent, opts) => {
    const stepId = opts?.threadContext?.stepId || '';
    if (stepId === 't1') {
      workerCalls += 1;
      // On R2 worker start, capture live state of thread + broker.getNeedsYou()
      if (workerCalls === 2) {
        capturedReworkSnapshot = {
          threadStatus: thread.status,
          reviewStepState: thread.steps[1].state,
          reviewStepVerdict: thread.steps[1].verdict,
          reviewStepRejected: thread.steps[1].reviewRejected,
          workerAttempts: thread.steps[0].attempts,
          workerSteerNote: thread.steps[0].steerNote,
          orchCount: (thread.orchestrationHistory || []).length,
          needsYou: broker.getNeedsYouQueue({ threads: [], collabThreads: [thread] })
        };
      }
      return {
        cancel: () => true,
        detach: () => false,
        promise: Promise.resolve({
          ok: true,
          code: 0,
          text: workerCalls === 1 ? '完成第一版实现' : '已按审查意见修复完毕并验证通过',
          sessionId: `ag-w-${workerCalls}`
        })
      };
    }
    if (stepId === 't2') {
      reviewCalls += 1;
      return {
        cancel: () => true,
        detach: () => false,
        promise: Promise.resolve({
          ok: true,
          code: 0,
          text: reviewCalls === 1
            ? 'CHANGES_REQUESTED\n- [P1] 修复边界条件并补充单测'
            : 'APPROVED\n已复核修复与单测，全部通过。',
          sessionId: `dsh-r-${reviewCalls}`
        })
      };
    }
    return { cancel: () => true, detach: () => false, promise: Promise.resolve({ ok: true, code: 0, text: 'ok' }) };
  };

  const thread = collab.createCollabThread({
    agentIds: ['antigravity', 'dsh'],
    dir,
    prompt: '验证审核打回重写流转',
    mode: 'dag',
    useWorktree: false,
    skipAutoJoin: true,
    precomputedTasks: [
      { id: 't1', title: '实施修复', agentId: 'antigravity', role: 'worker', prompt: '实现功能' },
      { id: 't2', title: '独立审查', agentId: 'dsh', role: 'review', dependsOn: ['t1'], prompt: '审查代码' }
    ]
  }, cfg);

  try {
    collab.scheduleCollab({ thread, config: cfg, persistAndBroadcast: () => {} });
    // Wait for async step promises to settle through R1 -> rework -> R2 -> APPROVED
    for (let i = 0; i < 40 && thread.status !== 'idle'; i++) {
      await new Promise(r => setTimeout(r, 25));
    }

    assert.equal(workerCalls, 2, 'worker must run twice (initial + rework)');
    assert.equal(reviewCalls, 2, 'reviewer must run twice (R1 CHANGES_REQUESTED + R2 APPROVED)');
    assert.ok(capturedReworkSnapshot, 'must capture live state during rework');
    assert.equal(capturedReworkSnapshot.threadStatus, 'running', 'thread MUST stay running during rework, never paused');
    assert.equal(capturedReworkSnapshot.reviewStepState, 'pending', 'review step must wait in pending for R2');
    assert.equal(capturedReworkSnapshot.reviewStepVerdict, null, 'stale CHANGES_REQUESTED verdict MUST be cleared during rework');
    assert.equal(capturedReworkSnapshot.reviewStepRejected, false, 'reviewRejected MUST be false during rework');
    assert.equal(capturedReworkSnapshot.workerAttempts, 2, 'worker enters R2 cleanly without circuit break');
    assert.match(capturedReworkSnapshot.workerSteerNote, /修复边界条件/);
    assert.ok(capturedReworkSnapshot.orchCount >= 2, 'orchestrationHistory must record review_rework revision');
    assert.equal(
      capturedReworkSnapshot.needsYou.filter(n => n.kind === 'review_rejected').length,
      0,
      'broker.getNeedsYou MUST NOT show fake review_rejected blocker while rework is actively running'
    );
    assert.equal(thread.status, 'idle', 'thread converges cleanly to idle after R2 APPROVED');
    assert.equal(thread.steps[1].state, 'done');
    assert.equal(thread.steps[1].verdict, 'APPROVED');
  } finally {
    runner.executeAgent = origExec;
  }
});

test('controlStep action=review_rework re-dispatches upstream worker and resets review step after maxReviewRounds exceeded', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'co-manual-rework-'));
  const cfg = {
    agents: [
      { id: 'antigravity', name: 'Antigravity', tier: 'T1', enabled: true },
      { id: 'dsh', name: 'DSH', tier: 'T2', enabled: true }
    ]
  };
  let workerRan = 0;
  let reviewRan = 0;
  const origExec = runner.executeAgent;
  runner.executeAgent = (_agent, opts) => {
    const sid = opts?.threadContext?.stepId;
    if (sid === 't1') workerRan += 1;
    if (sid === 't2') reviewRan += 1;
    return {
      cancel: () => true,
      detach: () => false,
      promise: Promise.resolve({
        ok: true,
        code: 0,
        text: sid === 't2' ? 'APPROVED\n已确认通过' : '已完成二次修复'
      })
    };
  };

  try {
    const thread = collab.createCollabThread({
      agentIds: ['antigravity', 'dsh'],
      dir,
      prompt: '超出轮次后继续打回',
      mode: 'dag',
      useWorktree: false,
      maxReviewRounds: 2,
      skipAutoJoin: true,
      precomputedTasks: [
        { id: 't1', title: '实施', agentId: 'antigravity', role: 'worker', prompt: '写代码' },
        { id: 't2', title: '审查', agentId: 'dsh', role: 'review', dependsOn: ['t1'], prompt: '审代码' }
      ]
    }, cfg);
    thread.steps[0].state = 'done';
    thread.steps[1].state = 'failed';
    thread.steps[1].round = 2;
    thread.steps[1].maxRounds = 2;
    thread.steps[1].verdict = 'CHANGES_REQUESTED';
    thread.steps[1].reviewRejected = true;
    thread.steps[1].resultText = 'CHANGES_REQUESTED\n- 还有一处边界没改';
    thread.status = 'waiting';

    const r = collab.controlStep({
      thread,
      stepId: 't2',
      action: 'review_rework',
      payload: { note: '请彻底修完边界问题' },
      config: cfg,
      persistAndBroadcast: () => {}
    });
    assert.equal(r.ok, true);
    for (let i = 0; i < 30 && thread.status !== 'idle'; i++) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(workerRan, 1, 'upstream worker must re-run');
    assert.equal(reviewRan, 1, 'review must re-run after worker completes');
    assert.equal(thread.status, 'idle');
    assert.equal(thread.steps[1].verdict, 'APPROVED');
  } finally {
    runner.executeAgent = origExec;
  }
});

test('codex buildCodexSandboxArgs grants workspace-write to owner workers and read-only to readonly/external_group', () => {
  assert.deepEqual(
    codexConnector.buildCodexSandboxArgs({ approvalLevel: 'turbo', threadContext: { audience: 'owner_console' }, isResume: false }),
    ['-s', 'workspace-write']
  );
  assert.deepEqual(
    codexConnector.buildCodexSandboxArgs({ approvalLevel: 'turbo', threadContext: { audience: 'owner_console' }, isResume: true }),
    ['-c', 'sandbox_mode="workspace-write"']
  );
  assert.deepEqual(
    codexConnector.buildCodexSandboxArgs({ approvalLevel: 'readonly', threadContext: { audience: 'owner_console' }, isResume: false }),
    ['-s', 'read-only']
  );
  assert.deepEqual(
    codexConnector.buildCodexSandboxArgs({ approvalLevel: 'turbo', threadContext: { audience: 'external_group' }, isResume: false }),
    ['-s', 'read-only']
  );
  assert.deepEqual(
    codexConnector.buildCodexSandboxArgs({ approvalLevel: 'turbo', threadContext: { audience: 'external_group' }, isResume: true }),
    ['-c', 'sandbox_mode="read-only"']
  );
});
