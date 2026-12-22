'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const contextEngine = require('../context-engine');
const repoMemory = require('../repo-memory');
const tokenEconomy = require('../token-economy');
const worktreeMgr = require('../worktree');
const collab = require('../collab');
const warRoom = require('../war-room');
const mcpServer = require('../mcp-server');
const officeConsolidator = require('../office-consolidator');
const broker = require('../interactive-broker');

test('1. Context Engine: large output offloading & 5-part structured escalation package', () => {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'coagents-ctx-'));
  try {
    execFileSync('git', ['init'], { cwd: tmpRepo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@coagents.local'], { cwd: tmpRepo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: tmpRepo, stdio: 'ignore' });
    fs.writeFileSync(path.join(tmpRepo, 'auth.js'), 'function login() { return true; }\n', 'utf8');
    execFileSync('git', ['add', 'auth.js'], { cwd: tmpRepo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: tmpRepo, stdio: 'ignore' });

    // Create uncommitted edits
    fs.writeFileSync(path.join(tmpRepo, 'auth.js'), 'function login(token) {\n  if (!token) throw new Error("missing");\n  return true;\n}\n', 'utf8');

    // 1A) Large output offloading preserves full payload on disk & extracts genuine failure signals (ignoring "0 errors")
    const hugeLog = [
      'Build finished with 0 errors in compile step.',
      ...Array.from({ length: 120 }, (_, i) => `[trace ${i}] checking module chunk ${i} ... ok`),
      'TypeError: Cannot read properties of undefined (reading "refreshToken") at auth.js:42',
      'AssertionError: expected status 200 to equal 401'
    ].join('\n');

    const off = contextEngine.offloadLargeOutput({
      workspaceDir: tmpRepo,
      label: 'unit-test-run',
      content: hugeLog,
      thresholdChars: 1000,
      inlinePreviewChars: 450
    });
    assert.equal(off.offloaded, true);
    assert.ok(off.relativePath.startsWith('.co_agents/artifacts/unit-test-run-'));
    assert.equal(fs.readFileSync(off.artifactPath, 'utf8'), hugeLog, '100% original payload preserved on disk');
    assert.ok(off.savedChars > 1000);
    assert.equal(off.failureSignals.some(s => s.includes('0 errors')), false, 'Filters benign "0 errors"');
    assert.equal(off.failureSignals.some(s => s.includes('TypeError: Cannot read properties')), true);

    // 1B) Repo memory + 8-turn conversation -> structured escalation package
    repoMemory.rememberRepoFact(tmpRepo, {
      text: '认证模块测试命令：node --test tests/auth.test.js',
      section: 'commands',
      key: 'test_cmd',
      ownerRule: true
    });

    const messages = [
      { from: 'me', text: '北极星总目标：修复 OAuth 并发刷新 Token 竞态死锁并补齐单测' },
      { from: 'claude-code', text: '我先查看目录结构', tools: [{ name: 'Bash', summary: 'ls -la src/' }] },
      { from: 'me', text: '注意不要引入第三方锁库' },
      { from: 'claude-code', text: '好的，准备使用内存 Promise 单飞队列', tools: [{ name: 'Read', summary: 'auth.js' }] },
      { from: 'me', text: '跑一下并发测试看看' },
      { from: 'claude-code', text: '测试报错：TypeError: refreshLock is not a function', tools: [{ name: 'Bash', summary: 'node --test auth.test.js' }] },
      { from: 'me', text: '重试修复一下导出签名' },
      { from: 'claude-code', text: '依然卡在边界竞态，请求升舱支援' }
    ];

    const pkg = warRoom.buildCrossAgentHandoffPackage({
      sourceThreadId: 'claude-code:sess-99',
      sourceAgentName: 'Claude Code',
      targetAgentName: 'Codex',
      dir: tmpRepo,
      title: '修复 OAuth 并发刷新死锁',
      messages,
      userInstruction: '请接手定位竞态根因并收尾'
    });

    assert.equal(pkg.meta.compactedTurns, 4, 'Compacts first 4 turns while keeping latest 4 verbatim');
    assert.equal(pkg.meta.hasGitChanges, true);
    assert.ok(pkg.meta.failureSignalCount >= 1);
    assert.equal(pkg.meta.attemptedActionCount, 3);
    assert.match(pkg.prompt, /<repo_memory/);
    assert.match(pkg.prompt, /北极星总目标：修复 OAuth 并发刷新 Token 竞态死锁/);
    assert.match(pkg.prompt, /TypeError: refreshLock is not a function/);
    assert.match(pkg.prompt, /早期轮次压缩轨迹（已压缩 4 轮）/);
    assert.match(pkg.prompt, /\+function login\(token\)/);
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test('2. Shared Repo Memory: bi-temporal conflict superseding, secret scrubbing, owner protection, external isolation & sleep-time promotion', () => {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'coagents-mem-'));
  try {
    // 2A) Bi-temporal superseding on matching semantic slot (`server_port`)
    const r1 = repoMemory.rememberRepoFact(tmpRepo, {
      text: '本地开发监听端口为 3000，Bearer sk-1234567890abcdefghijklmnop',
      section: 'commands',
      date: '2026-12-01',
      agentId: 'codex-worker'
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.key, 'server_port');
    assert.equal(r1.added.includes('sk-1234567890'), false, 'Secrets must be deterministically scrubbed');
    assert.equal(r1.added.includes('[REDACTED_SECRET]'), true);

    const r2 = repoMemory.rememberRepoFact(tmpRepo, {
      text: '本地开发监听端口为 3210（已由 3000 迁移）',
      section: 'commands',
      date: '2026-12-21',
      agentId: 'antigravity'
    });
    assert.equal(r2.ok, true);
    assert.equal(r2.supersededCount, 1, 'Outdated server_port fact automatically superseded');

    const active = repoMemory.readRepoMemory(tmpRepo);
    assert.equal(active.facts.length, 1);
    assert.equal(active.markdown.includes('端口为 3000'), false, 'Stale port removed from active memory');
    assert.equal(active.markdown.includes('3210'), true);

    const archiveMd = fs.readFileSync(path.join(tmpRepo, '.co_agents', 'REPO_MEMORY_ARCHIVE.md'), 'utf8');
    assert.match(archiveMd, /valid_from:2026-12-01 \| invalidated_at:2026-12-21/);

    // 2B) Owner-protected rule cannot be overwritten by automated agent call
    const ownerFact = repoMemory.rememberRepoFact(tmpRepo, {
      text: '严禁修改线上迁移历史目录 migrations/',
      section: 'architecture',
      key: 'migration_lock',
      ownerRule: true
    });
    assert.equal(ownerFact.ok, true);

    const agentOverwriteAttempt = repoMemory.rememberRepoFact(tmpRepo, {
      text: '可以随意修改 migrations/',
      section: 'architecture',
      key: 'migration_lock',
      ownerRule: false,
      agentId: 'claude-code'
    });
    assert.equal(agentOverwriteAttempt.ok, false);
    assert.equal(agentOverwriteAttempt.rejected, 'owner_protected_conflict');

    // 2C) External group isolation (100% zero leakage)
    assert.equal(repoMemory.buildRepoMemoryPromptBlock(tmpRepo, { audience: 'external_group' }), '');
    assert.equal(repoMemory.buildRepoMemoryPromptBlock(tmpRepo, { audience: 'owner_workspace', taintedExternal: true }), '');
    assert.match(repoMemory.buildRepoMemoryPromptBlock(tmpRepo, { audience: 'owner_console' }), /3210/);

    // 2D) Sleep-time repair candidate requires >= 2 distinct threads before promotion
    const c1 = repoMemory.recordRepairCandidate(tmpRepo, {
      threadId: 'collab-1',
      agentId: 'dsh',
      categoryKey: 'sqlite_wal_busy',
      lesson: 'SQLite 并发读取需设置 busy_timeout >= 3000ms 防 SQLITE_BUSY'
    });
    assert.equal(c1.promoted, false);

    const c2SameThread = repoMemory.recordRepairCandidate(tmpRepo, {
      threadId: 'collab-1',
      agentId: 'dsh',
      categoryKey: 'sqlite_wal_busy',
      lesson: 'SQLite 并发读取需设置 busy_timeout >= 3000ms 防 SQLITE_BUSY'
    });
    assert.equal(c2SameThread.promoted, false, 'Same thread recurrence does not prematurely promote');

    const c3SecondThread = repoMemory.recordRepairCandidate(tmpRepo, {
      threadId: 'collab-2',
      agentId: 'antigravity',
      categoryKey: 'sqlite_wal_busy',
      lesson: 'SQLite 并发读取需设置 busy_timeout >= 3000ms 防 SQLITE_BUSY'
    });
    assert.equal(c3SecondThread.promoted, true, 'Promotes automatically once verified across 2 distinct threads');
    assert.match(repoMemory.readRepoMemory(tmpRepo).markdown, /busy_timeout >= 3000ms/);
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test('3. Task Management: Worktree Pre-Merge Verification Gate, dry-run conflict check & Durable DAG Recovery', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'coagents-gate-'));
  try {
    execFileSync('git', ['init'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@coagents.local'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'ignore' });
    fs.writeFileSync(path.join(repo, 'service.js'), 'module.exports = { ok: true };\n', 'utf8');
    execFileSync('git', ['add', 'service.js'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' });

    const wt = worktreeMgr.createWorktree(repo, { threadId: 'collab-v', taskId: 't1', agentId: 'claude-code' });
    assert.equal(wt.ok, true);

    // 3A) Write broken JS syntax inside worktree -> mergeWorktree MUST block before polluting main!
    fs.writeFileSync(path.join(wt.path, 'service.js'), 'module.exports = { ok: ;\n', 'utf8');
    const blockedMerge = worktreeMgr.mergeWorktree(repo, wt.path, wt.branch, 'try merge broken');
    assert.equal(blockedMerge.ok, false);
    assert.equal(blockedMerge.verificationFailed, true);
    assert.match(blockedMerge.error, /JS 语法校验失败/);
    assert.equal(fs.readFileSync(path.join(repo, 'service.js'), 'utf8'), 'module.exports = { ok: true };\n', 'Main branch untouched');

    // 3B) Fix syntax, commit in worktree, and create conflicting commit on main -> dry-run checkMergeConflicts detects without touching working tree
    fs.writeFileSync(path.join(wt.path, 'service.js'), 'module.exports = { ok: true, mode: "worktree" };\n', 'utf8');
    execFileSync('git', ['add', 'service.js'], { cwd: wt.path, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'wt edit'], { cwd: wt.path, stdio: 'ignore' });

    fs.writeFileSync(path.join(repo, 'service.js'), 'module.exports = { ok: true, mode: "main" };\n', 'utf8');
    execFileSync('git', ['add', 'service.js'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'main edit'], { cwd: repo, stdio: 'ignore' });

    const dryCheck = worktreeMgr.checkMergeConflicts(repo, wt.branch);
    assert.equal(dryCheck.ok, true);
    assert.equal(dryCheck.hasConflicts, true);
    assert.ok(dryCheck.conflictFiles.includes('service.js'));

    // 3C) Durable DAG Recovery rescues orphaned active steps while preserving sessionId & worktree changes
    const cfg = {
      agents: [{ id: 'claude-code', name: 'Claude Code', sub: '豆包', type: 'claude-code', tier: 'T3' }]
    };
    const interruptedThread = {
      id: 'collab-crash-1',
      type: 'collab',
      mode: 'dag',
      dir: repo,
      status: 'running',
      agentIds: ['claude-code'],
      steps: [
        {
          id: 't1',
          kind: 'worker',
          agentId: 'claude-code',
          label: '实现接口 · Claude Code',
          title: '实现接口',
          state: 'active',
          attempts: 1,
          sessionId: 'sess-preserved-123',
          worktree: {
            mode: 'worktree',
            repoRoot: repo,
            baseBranch: wt.baseBranch,
            branch: wt.branch,
            path: wt.path
          }
        },
        {
          id: 't2',
          kind: 'worker',
          agentId: 'claude-code',
          label: '补测试 · Claude Code',
          title: '补测试',
          dependsOn: ['t1'],
          state: 'pending'
        }
      ],
      messages: [{ from: 'me', text: '测试断点保护' }]
    };

    const recovered = collab.recoverInterruptedCollabThreads({
      collabThreads: [interruptedThread],
      config: cfg,
      persistAndBroadcast: () => {},
      autoResume: false
    });
    assert.equal(recovered.length, 1);
    assert.equal(interruptedThread.steps[0].state, 'paused');
    assert.equal(interruptedThread.steps[0].pauseReason, 'daemon_restart_checkpoint');
    assert.equal(interruptedThread.steps[0].sessionId, 'sess-preserved-123', 'Preserves sessionId across restart');
    assert.equal(interruptedThread.status, 'waiting');

    worktreeMgr.discardWorktree(repo, wt.path, wt.branch);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('4. Token Economy: native Anthropic/OpenAI usage normalization, Cache Hit, T3 Offload, Budget Cap & Zero-Progress Stagnation ROI Guard', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coagents-econ-'));
  const ledgerPath = path.join(tmpDir, 'ledger.json');
  tokenEconomy.resetLedgerCache();

  try {
    // 4A) Anthropic-shaped usage (uncached input + cache_read_input_tokens) on T3
    const r1 = tokenEconomy.recordTurnUsage({
      threadId: 'collab-econ-1',
      stepId: 'build',
      agentId: 'claude-code',
      tier: 'T3',
      model: 'sonnet',
      difficulty: 'L2',
      usage: {
        input_tokens: 10000,
        cache_read_input_tokens: 40000,
        output_tokens: 5000
      },
      changedFilesCount: 1,
      diffFingerprint: 'fp_same_1'
    }, { ledgerPath });
    assert.equal(r1.ok, true);
    assert.equal(r1.usage.source, 'native');
    assert.equal(r1.usage.totalTokens, 55000);
    assert.equal(r1.threadUsage.cacheHitPct, 80, '40k / (10k + 40k) = 80% prompt cache hit rate');

    // 4B) Second round on same step with identical diffFingerprint pushing step over stagnation threshold (80k)
    tokenEconomy.recordTurnUsage({
      threadId: 'collab-econ-1',
      stepId: 'build',
      agentId: 'claude-code',
      tier: 'T3',
      model: 'sonnet',
      difficulty: 'L2',
      usage: {
        input_tokens: 15000,
        cache_read_input_tokens: 20000,
        output_tokens: 6000
      },
      changedFilesCount: 1,
      diffFingerprint: 'fp_same_1'
    }, { ledgerPath });

    const mockThread = {
      id: 'collab-econ-1',
      mode: 'review',
      warRoomMeta: { difficulty: 'L2' },
      steps: [
        { id: 'build', kind: 'worker', title: '列表状态机重构', readonly: false, state: 'done' },
        { id: 'next', kind: 'worker', title: '下游任务', readonly: false, state: 'pending', dependsOn: ['build'] }
      ],
      messages: []
    };

    // Stagnation guard detects T3 spinning and signals silent auto-escalation to T1 SOTA!
    const stag = tokenEconomy.evaluateEconomyGuard({
      thread: mockThread,
      step: mockThread.steps[0],
      config: { warRoom: { stagnationThresholdTokens: 80000 } },
      ledgerPath
    });
    assert.equal(stag.tripped, true);
    assert.equal(stag.kind, 'zero_progress_stagnation');
    assert.equal(stag.action, 'auto_escalate_to_sota');
    assert.equal(stag.suggestEscalation, true);

    // 4C) Default behavior is ZERO budget pause interruption (even when totalTokens 96k > budget 90k)!
    const silentCfg = {
      tokenLedgerPath: ledgerPath,
      warRoom: {
        tokenBudgets: { L2: 90000 } // current thread total is 96,000 > 90,000, but enforceBudgetPause defaults to false
      },
      agents: [{ id: 'claude-code', name: 'Claude Code', sub: '豆包', type: 'claude-code', tier: 'T3' }]
    };
    const silentGuard = tokenEconomy.evaluateEconomyGuard({
      thread: mockThread,
      nextRunnableSteps: [mockThread.steps[1]],
      config: silentCfg,
      ledgerPath
    });
    assert.equal(silentGuard.tripped, false, 'Zero user-interruption by default: exceeding token budget never pauses mission');

    // Only when `enforceBudgetPause: true` is explicitly opted in does scheduleCollab pause
    const optInPauseCfg = {
      ...silentCfg,
      warRoom: {
        ...silentCfg.warRoom,
        enforceBudgetPause: true
      }
    };
    collab.scheduleCollab({
      thread: mockThread,
      config: optInPauseCfg,
      persistAndBroadcast: () => {}
    });
    assert.equal(mockThread.steps[1].state, 'paused', 'Opt-in enforceBudgetPause pauses downstream step');
    assert.equal(mockThread.steps[1].pauseReason, 'budget_cap_exceeded');

    // Summary reflects 100% T3 offload ratio
    const summary = tokenEconomy.getEconomySummary({ config: silentCfg, ledgerPath });
    assert.equal(summary.totals.totalTokens, 96000);
    assert.equal(summary.totals.t3OffloadPct, 100);
  } finally {
    tokenEconomy.resetLedgerCache();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('5. MCP Server v3.1 exposes & executes read_repo_memory, remember_repo_fact & offload_artifact', async () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'coagents-mcp-v31-'));
  try {
    const toolNames = mcpServer.TOOLS.map(t => t.name);
    assert.ok(toolNames.includes('read_repo_memory'));
    assert.ok(toolNames.includes('remember_repo_fact'));
    assert.ok(toolNames.includes('offload_artifact'));

    const rem = await mcpServer.handleToolCall('remember_repo_fact', {
      workspace: tmpWs,
      text: '包管理器统一使用 pnpm，禁止混用 npm lockfile',
      section: 'conventions',
      agent: 'antigravity'
    });
    assert.match(rem.content[0].text, /Recorded in REPO_MEMORY\.md/);

    const rd = await mcpServer.handleToolCall('read_repo_memory', { workspace: tmpWs });
    assert.match(rd.content[0].text, /包管理器统一使用 pnpm/);
    assert.match(rd.content[0].text, /L1#[0-9a-f]{4}/);

    const off = await mcpServer.handleToolCall('offload_artifact', {
      workspace: tmpWs,
      label: 'db-explain',
      content: 'Seq Scan on candidates (cost=0.00..99420.12)\nError: statement timeout'
    });
    const parsedOff = JSON.parse(off.content[0].text);
    assert.equal(parsedOff.offloaded, true);
    assert.ok(parsedOff.relativePath.includes('db-explain'));
    assert.equal(parsedOff.failureSignals.length, 1);
  } finally {
    fs.rmSync(tmpWs, { recursive: true, force: true });
  }
});

test('6. Office Session Consolidator: hides subordinate collab step sessions, Commander triage & historical shadow offices while preserving genuine single sessions', () => {
  const collabThreads = [
    {
      id: 'collab-1796224386880',
      type: 'collab',
      mode: 'dag',
      title: 'AG把我们正在进行的约面skill验收任务的完整上下文对',
      steps: [
        { id: 't1', agentId: 'antigravity', title: '梳理上下文', sessionId: 'd8456883-1111-2222-3333-444444444444', allSessionIds: ['d8456883-1111-2222-3333-444444444444'] },
        { id: 't2', agentId: 'codex-personal', title: '实现校验逻辑', sessionId: '01a23a11-aaaa-bbbb-cccc-dddddddddddd', allSessionIds: ['01a23a11-0000-0000-0000-000000000000', '01a23a11-aaaa-bbbb-cccc-dddddddddddd'] },
        { id: 't3', agentId: 'dsh', title: '异构审查', sessionId: '' }
      ]
    }
  ];

  const collabIndex = officeConsolidator.buildCollabChildIndex(collabThreads);
  const internalSessionSet = new Set(['antigravity:triage-live-001', 'triage-live-001']);
  broker.setThreadContext('claude-code:ctx-linked-sub', {
    audience: 'owner_console',
    callerRole: 'owner',
    agentId: 'claude-code',
    parentThreadId: 'collab-1796224386880',
    stepId: 't2'
  });

  const candidateSingles = [
    // 1. Exact child sessionId match
    { id: 'antigravity:d8456883-1111-2222-3333-444444444444', rawId: 'd8456883-1111-2222-3333-444444444444', type: 'single', title: '任意标题' },
    // 2. Previous retry sessionId stored in allSessionIds
    { id: 'codex-personal:01a23a11-0000-0000-0000-000000000000', rawId: '01a23a11-0000-0000-0000-000000000000', type: 'single', title: '重试前旧会话' },
    // 3. Exact registered internal triage session
    { id: 'antigravity:triage-live-001', rawId: 'triage-live-001', type: 'single', title: 'New Conversation' },
    // 4. Broker threadContext parentThreadId provenance
    { id: 'claude-code:ctx-linked-sub', rawId: 'ctx-linked-sub', type: 'single', title: '前端组件修改' },
    // 5. Historical orphan Commander triage session (prompt fingerprint)
    { id: 'antigravity:ca979240-ee2c-4d54-a0a1-7503902db030', type: 'single', title: '会话 ca979240', preview: '你是 Co_Agents 作战室总参谋。请不要调用任何工具、不要读写文件' },
    // 6. Historical orphan collab worker step with <repo_memory> wrapper
    { id: 'codex-worker:01a29870-orphan', type: 'single', title: '<repo_memory project="Co_Agents">...</repo_memory>\n协同工作目录：/Users/demo/Desktop/Co_Agents（任务 ID: collab-old）' },
    // 7. Historical orphan Antigravity pre-created child step title ("<collab.title> · <step.title>")
    { id: 'antigravity:precreated-orphan-9', type: 'single', title: 'AG把我们正在进行的约面skill验收任务的完整上下文对 · 异构审查' },
    // 8. Historical orphan review step
    { id: 'dsh:rev-orphan-1', type: 'single', title: '你是异构 Code Reviewer（第 1/2 轮审查）。请审查 Builder 完成的工作。' },
    // 9. Scheduled background Bot run
    { id: 'codex-worker:bot-1', type: 'single', title: 'Bot · 每日巡检哨兵' },
    // 10. Genuine standalone user single-agent session -> MUST KEEP!
    { id: 'antigravity:user-real-1', rawId: 'user-real-1', type: 'single', title: '帮我查一下约面看板今天的灰度漏斗转化率', preview: '排除产研后总发起 48 次' },
    // 11. Genuine standalone Codex session -> MUST KEEP!
    { id: 'codex-personal:user-real-2', rawId: 'user-real-2', type: 'single', title: '修复飞书表格导出的日期时区偏移 bug', preview: '已统一转为 Asia/Shanghai' }
  ];

  const visible = candidateSingles.filter(
    t => !officeConsolidator.isOrchestrationSubordinateOrInternalSession(t, { collabIndex, internalSessionSet, broker })
  );

  assert.deepEqual(
    visible.map(t => t.id),
    ['antigravity:user-real-1', 'codex-personal:user-real-2'],
    'All subordinate, triage, bot, and orphan shadow 1-seat sessions are hidden while real user single offices remain intact'
  );
});

test('7. Parent Multi-Agent Office Approval & Stream Bubbling: child connector interaction bubbles to parent collab office & resolves via parent threadId', async () => {
  const childTid = 'claude-code:child-bubble-777';
  const parentThread = {
    id: 'collab-bubble-parent-1',
    type: 'collab',
    mode: 'dag',
    title: '多路并行重构任务办公室',
    status: 'running',
    steps: [
      { id: 't1', agentId: 'codex-personal', title: '后端接口', label: '后端接口 · Codex', state: 'done', sessionId: 'cx-101' },
      { id: 't2', agentId: 'claude-code', title: '前端交互与单测', label: '前端交互 · Claude', state: 'active', sessionId: 'child-bubble-777', allSessionIds: ['child-bubble-777'] }
    ]
  };

  broker.setThreadContext(childTid, {
    audience: 'owner_console',
    callerRole: 'owner',
    agentId: 'claude-code',
    parentThreadId: parentThread.id,
    stepId: 't2'
  });

  broker.updateStream(childTid, {
    label: '正在运行前端组件回归测试…',
    thinking: '检查工位状态切换与审批按钮渲染',
    text: '已通过 12 个断言'
  });

  let resolvedDecision = null;
  const reqId = broker.registerInteraction(
    childTid,
    {
      kind: 'question',
      agentId: 'claude-code',
      title: '确认是否覆盖旧样式快照',
      detail: '发现 2 处快照差异，请选择处理方式',
      questions: [
        {
          id: 'q_snap',
          question: '如何处理旧样式快照？',
          options: [{ label: '更新快照' }, { label: '保留旧快照' }]
        }
      ]
    },
    ans => {
      resolvedDecision = ans;
    }
  );

  try {
    // 7A) Live state lookup bubbles both interaction and stream onto parent collab thread & exact stepId
    const childLive = officeConsolidator.findCollabChildLiveState(parentThread, broker);
    assert.ok(childLive.interaction, 'Finds pending child interaction');
    assert.equal(childLive.interaction.stepId, 't2');
    assert.equal(childLive.interaction.childThreadId, childTid);
    assert.ok(childLive.stream, 'Finds live child stream');
    assert.equal(childLive.stream.label, '正在运行前端组件回归测试…');

    // 7B) NeedsYou queue emits parent collab threadId + stepId so clicking pending item opens the multi-agent office at seat t2
    const queue = broker.getNeedsYouQueue({ collabThreads: [parentThread], threads: [parentThread] });
    const hit = queue.find(x => x.id === reqId);
    assert.ok(hit, 'Child interaction appears in NeedsYou queue');
    assert.equal(hit.threadId, parentThread.id, 'Bubbled to parent collab office threadId');
    assert.equal(hit.childThreadId, childTid);
    assert.equal(hit.stepId, 't2');
    assert.equal(hit.stepLabel, '前端交互与单测');
    assert.equal(hit.threadTitle, '多路并行重构任务办公室');

    // 7C) Responding to parent collab office threadId resolves the exact child session promise
    const resp = broker.respond(parentThread.id, {
      requestId: reqId,
      answers: { q_snap: '更新快照' },
      _childThreadIds: officeConsolidator.collectCollabChildThreadIds(parentThread)
    });
    assert.equal(resp.ok, true);
    assert.equal(resp.threadId, childTid);
    assert.deepEqual(resolvedDecision?.answers, { q_snap: '更新快照' });
    assert.equal(broker.getInteraction(childTid), null);
  } finally {
    broker.clearInteraction(childTid, 'test_cleanup');
    broker.endStream(childTid);
  }
});

test('8. 1-Click Full/Partial Termination & Persistent Orchestration Continuity with Before/After Revision Ledger', () => {
  const cfg = {
    agents: [
      { id: 'antigravity', name: 'Antigravity', sub: '主力参谋', type: 'antigravity', tier: 'T1', enabled: true },
      { id: 'codex-personal', name: 'Codex', sub: '个人GPT', type: 'codex', tier: 'T1', enabled: true },
      { id: 'claude-code', name: 'Claude Code', sub: '豆包主力', type: 'claude-code', tier: 'T3', defaultModel: 'sonnet', enabled: true },
      { id: 'codex-worker', name: 'Codex Worker', sub: 'DS主力', type: 'codex', tier: 'T3', defaultModel: 'codex-mini-latest', enabled: true },
      { id: 'dsh', name: 'DSH', sub: '限量GPT', type: 'dsh', tier: 'T2', enabled: true }
    ]
  };

  const thread = collab.createCollabThread({
    agentIds: ['antigravity', 'codex-personal', 'claude-code', 'dsh'],
    dir: os.tmpdir(),
    prompt: '持久编排与部分工位终止测试',
    displayTitle: '持久编排验收',
    mode: 'dag',
    useWorktree: false,
    skipAutoJoin: true,
    precomputedTasks: [
      { id: 't1', agentId: 'antigravity', title: '拆解上下文', stage: 0, dependsOn: [], readonly: true },
      { id: 't2', agentId: 'codex-personal', title: '浏览器接续执行', stage: 1, dependsOn: ['t1'], readonly: false },
      { id: 't3', agentId: 'claude-code', title: '增量单测校验', stage: 1, dependsOn: ['t1'], readonly: false },
      { id: 't4', agentId: 'dsh', title: '最终交叉复核', stage: 2, dependsOn: ['t2', 't3'], readonly: true }
    ]
  }, cfg);

  // Baseline v1 orchestration recorded at init
  assert.equal(thread.orchestrationVersion, 1);
  assert.equal(thread.orchestrationHistory.length, 1);
  assert.equal(thread.orchestrationHistory[0].action, 'init');

  // Simulate t1 finished, t2 paused with sessionId, t3 paused, t4 pending
  thread.steps[0].state = 'done';
  thread.steps[1].state = 'paused';
  thread.steps[1].sessionId = 'cx-sess-paused-4';
  thread.steps[2].state = 'paused';
  thread.steps[2].sessionId = 'cc-sess-paused-3';

  // 8A) Updating step config (`update_step`) keeps `paused` status intact and records before/after diff
  collab.controlStep({
    thread,
    stepId: 't3',
    action: 'update_step',
    payload: { title: '核心回归单测校验', effort: 2 },
    config: cfg,
    persistAndBroadcast: () => {}
  });
  assert.equal(thread.steps[2].state, 'paused', 'Config edit never unexpectedly resets step execution state');
  assert.equal(thread.orchestrationVersion, 2);
  assert.match(thread.orchestrationHistory[1].beforeSummary, /增量单测校验/);
  assert.match(thread.orchestrationHistory[1].afterSummary, /核心回归单测校验/);

  // 8B) Partial termination (`terminate_steps` on t2 only) kills child session, preserves t1=`done` & t3=`paused`
  const killedSessions = [];
  const partialTerm = collab.controlStep({
    thread,
    action: 'terminate_steps',
    payload: { stepIds: ['t2'], reason: '定向结束浏览器工位，保留单测与复核工位' },
    config: cfg,
    cancelChildSession: (aid, sid) => killedSessions.push(`${aid}:${sid}`),
    persistAndBroadcast: () => {}
  });
  assert.equal(partialTerm.ok, true);
  assert.equal(partialTerm.terminatedCount, 1);
  assert.deepEqual(killedSessions, ['codex-personal:cx-sess-paused-4']);
  assert.equal(thread.steps[0].state, 'done', 'Completed seat preserved');
  assert.equal(thread.steps[1].state, 'terminated', 'Selected seat terminated');
  assert.equal(thread.steps[2].state, 'paused', 'Unselected paused seat untouched');
  assert.equal(thread.steps[3].state, 'pending', 'Downstream seat remains in persistent topology');
  assert.equal(thread.orchestrationHistory.at(-1).action, 'terminate_steps');
  assert.equal(thread.orchestrationHistory.at(-1).stepDiffs[0].stepId, 't2');

  // 8C) In-place Re-orchestration (`reorchestrate` without autoStart) locks done/terminated seats & records explicit reason
  const reorch = collab.controlStep({
    thread,
    action: 'reorchestrate',
    payload: {
      autoStart: false,
      reason: '根据前期实测结果新增线上冒烟工位',
      tasks: [
        { stepId: 't1', agentId: 'antigravity', title: '尝试篡改已完成标题', stage: 0 },
        { stepId: 't2', agentId: 'codex-personal', title: '浏览器接续执行', stage: 1 },
        { stepId: 't3', agentId: 'codex-worker', title: '核心回归与线上冒烟', stage: 1 },
        { stepId: 't5_new', agentId: 'dsh', title: '发布前清点', stage: 2 }
      ]
    },
    config: cfg,
    persistAndBroadcast: () => {}
  });
  assert.equal(reorch.ok, true);
  assert.equal(thread.steps.find(s => s.id === 't1').title, '拆解上下文', 'Completed step is locked and never overwritten');
  assert.equal(thread.steps.find(s => s.id === 't3').agentId, 'codex-worker');
  assert.ok(thread.steps.find(s => s.id === 't5_new'), 'New step added to persistent office');
  assert.equal(thread.orchestrationHistory.at(-1).reason, '根据前期实测结果新增线上冒烟工位');

  // 8D) 1-Click Terminate All (`terminate_all`) ends all remaining unfinished seats while preserving t1=`done`
  const fullTerm = collab.controlStep({
    thread,
    action: 'terminate_all',
    config: cfg,
    persistAndBroadcast: () => {}
  });
  assert.equal(fullTerm.ok, true);
  assert.equal(thread.steps.find(s => s.id === 't1').state, 'done', 'Completed work preserved after terminate_all');
  assert.equal(thread.steps.filter(s => s.state !== 'done' && s.state !== 'terminated').length, 0);
  assert.equal(thread.status, 'idle');
});

test('9. SOTA-First Token Economics & Interaction-Tax Anti-Over-Orchestration: collapses high-interaction SOTA plans, pauses/downgrades SOTA cap while letting T3 run', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coagents-sota-econ-'));
  const ledgerPath = path.join(tmpDir, 'ledger.json');
  tokenEconomy.resetLedgerCache();

  const cfg = {
    tokenLedgerPath: ledgerPath,
    warRoom: {
      sotaNetBudgets: { L2: 80000 }
    },
    agents: [
      { id: 'antigravity', name: 'Antigravity', sub: '主力参谋', type: 'antigravity', tier: 'T1', enabled: true },
      { id: 'codex-personal', name: 'Codex', sub: '个人GPT', type: 'codex', tier: 'T1', enabled: true },
      { id: 'claude-code', name: 'Claude Code', sub: '豆包主力', type: 'claude-code', tier: 'T3', defaultModel: 'sonnet', enabled: true },
      { id: 'dsh', name: 'DSH', sub: '限量GPT', type: 'dsh', tier: 'T2', enabled: true }
    ]
  };

  try {
    // 9A) Pre-dispatch economics detects when splitting a single-module task across 2 SOTA agents has interaction cost > single agent
    const overSplitEval = tokenEconomy.evaluatePlanEconomics({
      prompt: '修复导出按钮点击后的 loading 状态复位问题',
      mode: 'dag',
      difficulty: 'L2',
      selectedAgents: ['antigravity', 'codex-personal'],
      tasks: [
        { id: 'p1', agentId: 'antigravity', role: 'plan' },
        { id: 'w1', agentId: 'codex-personal', role: 'worker' },
        { id: 'r1', agentId: 'antigravity', role: 'review' }
      ],
      primaryOwnerId: 'codex-personal',
      config: cfg
    });
    assert.equal(overSplitEval.shouldCollapseToSingle, true, 'Detects multi-SOTA interaction overhead > single warm-session SOTA execution');
    assert.ok(overSplitEval.sotaSavingPct >= 25);

    // Conversely, T3 Builder + T2 DSH Reviewer on an explicit review request has 0 SOTA cost and does NOT collapse
    const cheapReviewEval = tokenEconomy.evaluatePlanEconomics({
      prompt: '重构筛选状态机并做一次严格 Code Review 审查',
      mode: 'review',
      difficulty: 'L2',
      selectedAgents: ['claude-code', 'dsh'],
      config: cfg
    });
    assert.equal(cheapReviewEval.estSotaNetTokens, 0);
    assert.equal(cheapReviewEval.shouldCollapseToSingle, false);

    // 9B) Runtime SOTA Net Budget & Interaction-Tax decomposition
    // Turn 1: T1 SOTA `plan` step burns 50k uncached + 10k output -> net = 50k + 30k = 80k (100% interaction overhead)
    tokenEconomy.recordTurnUsage({
      threadId: 'collab-sota-guard-1',
      stepId: 'plan',
      stepKind: 'plan',
      agentId: 'antigravity',
      tier: 'T1',
      difficulty: 'L2',
      usage: { input_tokens: 50000, cache_read_input_tokens: 0, output_tokens: 10000 }
    }, { ledgerPath });

    // Turn 2: T1 SOTA worker with 90% cache hit (10k uncached + 90k cached + 5k output -> net = 10k + 9k + 15k = 34k)
    // Total SOTA net = 114k > L2 SOTA cap (80k)!
    const turn2 = tokenEconomy.recordTurnUsage({
      threadId: 'collab-sota-guard-1',
      stepId: 'w1',
      stepKind: 'worker',
      agentId: 'codex-personal',
      tier: 'T1',
      difficulty: 'L2',
      usage: { input_tokens: 100000, cached_input_tokens: 90000, output_tokens: 5000 }
    }, { ledgerPath });

    assert.equal(turn2.threadUsage.sotaNetTokens, 114000);
    assert.ok(turn2.threadUsage.interactionPct >= 70, 'Accurately tracks high interaction overhead share');
    assert.equal(turn2.threadUsage.exceedsSingleAgentCost, true);

    const mockThread = {
      id: 'collab-sota-guard-1',
      mode: 'dag',
      agentIds: ['antigravity', 'codex-personal', 'claude-code'],
      warRoomMeta: { difficulty: 'L2' },
      steps: [
        { id: 'plan', kind: 'plan', agentId: 'antigravity', state: 'done' },
        { id: 'w1', kind: 'worker', agentId: 'codex-personal', state: 'done' },
        { id: 'w2_sota', kind: 'worker', title: '剩余SOTA模块', agentId: 'codex-personal', state: 'pending', dependsOn: ['w1'] }
      ],
      messages: []
    };

    // Multi-turn ACP implicit cache normalization: cumulative totalTokens (2.05M) with uncached delta (145k) + out (25k)
    const acpNorm = tokenEconomy.normalizeUsage({
      inputTokens: 145544,
      cachedInputTokens: 0,
      outputTokens: 25803,
      totalTokens: 2050033
    });
    assert.equal(acpNorm.inputTokens, 145544);
    assert.equal(acpNorm.cachedInputTokens, 1878686);
    assert.equal(acpNorm.totalTokens, 2050033);

    // Default guard NEVER blocks upcoming SOTA or T3 steps (zero manual confirmation overhead)
    const defaultNoPause = tokenEconomy.evaluateEconomyGuard({
      thread: mockThread,
      nextRunnableSteps: [mockThread.steps[2]],
      config: cfg,
      ledgerPath
    });
    assert.equal(defaultNoPause.tripped, false, 'Default silent mode never interrupts user with SOTA budget pause');

    // Explicit opt-in `enforceBudgetPause: true` still supports hard cap on upcoming SOTA steps while letting T3 run
    const strictCfg = { ...cfg, warRoom: { ...cfg.warRoom, enforceBudgetPause: true } };
    const sotaGuard = tokenEconomy.evaluateEconomyGuard({
      thread: mockThread,
      nextRunnableSteps: [mockThread.steps[2]],
      config: strictCfg,
      ledgerPath
    });
    assert.equal(sotaGuard.tripped, true);
    assert.equal(sotaGuard.kind, 'sota_budget_cap_exceeded');

    const t3OnlyGuard = tokenEconomy.evaluateEconomyGuard({
      thread: mockThread,
      nextRunnableSteps: [{ id: 'w3_bulk', agentId: 'claude-code' }],
      config: strictCfg,
      ledgerPath
    });
    assert.equal(t3OnlyGuard.tripped, false, 'Abundant T3 Bulk steps are NOT blocked by SOTA budget cap');

    // Silent T3 -> T1 SOTA quality guarantee (`autoEscalateStepToSota`): escalates blocked T3 worker in-place
    const t3BlockedStep = {
      id: 'w_t3_stuck',
      kind: 'worker',
      title: '同步脚本实现',
      agentId: 'claude-code',
      state: 'failed',
      attempts: 2
    };
    mockThread.steps.push(t3BlockedStep);
    const escalated = collab.autoEscalateStepToSota({
      thread: mockThread,
      step: t3BlockedStep,
      reason: '管饱模型沙箱受阻，自动升舱主力 SOTA 接手兜底',
      config: cfg
    });
    assert.equal(escalated, true);
    assert.equal(t3BlockedStep.agentId, 'antigravity');
    assert.equal(t3BlockedStep.state, 'pending');
    assert.equal(t3BlockedStep.autoEscalatedToSota, true);
    assert.equal(t3BlockedStep.handoffFrom.agentId, 'claude-code');
    assert.equal(mockThread.orchestrationHistory.at(-1).action, 'auto_escalate_sota');
  } finally {
    tokenEconomy.resetLedgerCache();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('10. Shadow 1-Seat Prevention: filters DSH native zstd subagents, Codex fallback subagents, and consolidates MCP delegated_to_agent child threads', () => {
  const zlib = require('zlib');
  const dshConnector = require('../connectors/dsh');
  const codexConnector = require('../connectors/codex');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'co-shadow-subagent-'));
  try {
    // 10A) DSH native subagent (`origin: "subagent"`, `delegationDepth: 1`, `parentSession`) vs genuine top-level DSH session
    if (typeof zlib.zstdCompressSync === 'function' && typeof zlib.zstdDecompressSync === 'function') {
      const dshSessionsRoot = path.join(tmpRoot, 'dsh-sessions');
      const wsDir = path.join(dshSessionsRoot, '--Users-test-Co_Agents--');
      const writeDshZstd = (sid, lines) => {
        const dir = path.join(wsDir, sid);
        fs.mkdirSync(dir, { recursive: true });
        const payload = zlib.zstdCompressSync(Buffer.from(lines.map(x => JSON.stringify(x)).join('\n') + '\n', 'utf8'));
        fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), payload);
      };

      writeDshZstd('parent-top-001', [
        { type: 'session', version: 4, id: 'parent-top-001', createdAt: Date.now() - 5000, cwd: '/tmp/repo', delegationDepth: 0 },
        { type: 'user/message', time: Date.now() - 4500, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '真实独立单工位查询任务' }] } },
        { type: 'assistant/message', time: Date.now() - 4000, data: { content: [{ type: 'text', text: '已完成独立查询。' }] } }
      ]);

      writeDshZstd('subagent-shadow-002', [
        {
          type: 'session',
          version: 4,
          id: 'subagent-shadow-002',
          createdAt: Date.now() - 2000,
          cwd: '/tmp/repo',
          parentSession: 'eb4a65cb-d1b1-4b73-9bdd-8863da1454bc',
          origin: 'subagent',
          delegationDepth: 1
        },
        { type: 'subagent/descriptor', seq: 0, time: Date.now() - 1990, data: { mode: 'continuable', provider: 'spawn', label: '审查后端改动与接口' } },
        { type: 'user/message', time: Date.now() - 1900, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '只读独立审查 /Users/demo/Desk' }] } },
        { type: 'assistant/message', time: Date.now() - 1000, data: { content: [{ type: 'text', text: '同意当前优先级，无异议。' }] } }
      ]);

      const visibleDsh = dshConnector.listDshSessions({ id: 'dsh', sessionsDir: dshSessionsRoot }, 20);
      assert.deepEqual(
        visibleDsh.map(s => s.rawId),
        ['parent-top-001'],
        'DSH native subagent zstd sessions must never appear as standalone 1-seat offices'
      );

      const rawWithSubagents = dshConnector.listDshSessions({ id: 'dsh', sessionsDir: dshSessionsRoot }, 20, { includeSubagents: true });
      const shadowEntry = rawWithSubagents.find(s => s.rawId === 'subagent-shadow-002');
      assert.ok(shadowEntry);
      assert.equal(shadowEntry.isSubagent, true);
      assert.equal(
        officeConsolidator.isOrchestrationSubordinateOrInternalSession(shadowEntry, {}),
        true,
        'Office consolidator also catches any subagent/parentSession-tagged item as a second line of defense'
      );
    }

    // 10B) Codex fallback `session_index.jsonl` filters internal Guardian review & subagent rollouts
    const codexHome = path.join(tmpRoot, 'codex-home');
    const now = new Date();
    const dayDir = path.join(
      codexHome,
      'sessions',
      String(now.getFullYear()),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0')
    );
    fs.mkdirSync(dayDir, { recursive: true });
    const subRolloutId = '01a298b0-1111-74d1-b7c7-f0649352e10c';
    const userRolloutId = '01a298b0-2222-74d1-b7c7-f0649352e10c';
    fs.writeFileSync(
      path.join(dayDir, `rollout-${subRolloutId}.jsonl`),
      JSON.stringify({ type: 'session_meta', payload: { id: subRolloutId, source: { subagent: { thread_spawn: { parent_thread_id: 'p1', depth: 1 } } } } }) + '\n'
    );
    fs.writeFileSync(
      path.join(dayDir, `rollout-${userRolloutId}.jsonl`),
      JSON.stringify({ type: 'session_meta', payload: { id: userRolloutId, source: 'vscode' } }) + '\n'
    );
    fs.writeFileSync(
      path.join(codexHome, 'session_index.jsonl'),
      [
        JSON.stringify({ id: '01a298b0-0000-74d1-b7c7-f0649352e10c', thread_name: 'Guardian review', updated_at: now.toISOString() }),
        JSON.stringify({ id: subRolloutId, thread_name: '并行只读核验子代理', updated_at: now.toISOString() }),
        JSON.stringify({ id: userRolloutId, thread_name: '真实用户独立会话', updated_at: now.toISOString() })
      ].join('\n') + '\n'
    );
    const visibleCodex = codexConnector.listCodexSessions({ id: 'codex-personal', codexHome }, 10);
    assert.deepEqual(
      visibleCodex.map(s => s.rawId),
      [userRolloutId],
      'Codex session_index fallback excludes Guardian review and subagent rollouts'
    );

    // 10C) MCP delegate_to_agent child thread consolidated into parent multi-seat collab office
    const delegatedTid = 'codex-personal:delegated-sub-888';
    const parentCollab = {
      id: 'collab-delegated-parent-1',
      type: 'collab',
      mode: 'dag',
      title: '多工位全流程测试',
      status: 'running',
      steps: [
        { id: 't1', agentId: 'antigravity', title: '主控拆解', state: 'active', sessionId: 'ag-step-1' }
      ],
      delegatedThreadIds: [delegatedTid]
    };
    const idx = officeConsolidator.buildCollabChildIndex([parentCollab]);
    assert.equal(
      officeConsolidator.isOrchestrationSubordinateOrInternalSession(
        { id: delegatedTid, rawId: 'delegated-sub-888', type: 'single', title: '委托执行桌面截图核验' },
        { collabIndex: idx, broker }
      ),
      true,
      'Delegated child thread linked to an active collab office is hidden from standalone 1-seat cards'
    );

    const reqId = broker.registerInteraction(
      delegatedTid,
      { kind: 'approval', agentId: 'codex-personal', title: '确认执行桌面窗口截图' },
      () => {}
    );
    try {
      const live = officeConsolidator.findCollabChildLiveState(parentCollab, broker);
      assert.ok(live.interaction, 'Delegated child approval bubbles up to parent multi-seat office');
      assert.equal(live.interaction.childThreadId, delegatedTid);
      const childIds = officeConsolidator.collectCollabChildThreadIds(parentCollab);
      assert.ok(childIds.includes(delegatedTid));
    } finally {
      broker.clearInteraction(delegatedTid, 'test_cleanup');
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
