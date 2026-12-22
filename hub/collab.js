'use strict';

/**
 * Co_Agents Multi-Agent Swarm & DAG Orchestration Engine (v2)
 * Inspired by Multica Squads, DAG Fan-Out, Joined Wakeups, Git Worktree Isolation,
 * Build<->Review Gates, and Mid-Flight Steering — while keeping 0 extra orchestration LLM tokens.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const runner = require('./runner');
const { resolveDir } = runner;
const worktreeMgr = require('./worktree');
const broker = require('./interactive-broker');
const contextEngine = require('./context-engine');
const repoMemory = require('./repo-memory');
const tokenEconomy = require('./token-economy');
const {
  normalizeModelForAgent,
  getModelDisplayLabel,
  selectBestModelForTask
} = require('./agent-settings');

// Active execution handles keyed by `${threadId}:${stepId}` for steering/cancellation
const ACTIVE_HANDLES = new Map();
const MAX_START_ATTEMPTS = 3; // Orca circuit breaker: stop auto-retry after 3 failed starts

function nowHHMM() {
  return new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function getAgent(config, agentId) {
  return (config.agents || []).find(a => a.id === agentId);
}

function agentDisplayName(config, agentId) {
  const a = getAgent(config, agentId);
  if (!a) return agentId;
  return a.id.startsWith('codex') ? `${a.name}(${a.sub})` : a.name;
}

function agentShortTag(config, agentId) {
  const a = getAgent(config, agentId);
  if (a?.avatar) return String(a.avatar).toUpperCase();
  if (agentId === 'antigravity') return 'AG';
  if (agentId === 'codex-personal') return 'CX';
  if (agentId === 'claude-code') return 'CC';
  if (agentId === 'codex-worker') return 'TC';
  if (agentId === 'dsh') return 'DS';
  return String(agentId || 'AG').slice(0, 3).toUpperCase();
}

/**
 * Assign disambiguated seat ordinals (`#1`, `#2`, ...) & `@CC#1` aliases whenever the SAME agent
 * runs multiple concurrent or staged sessions inside one collaboration office.
 * Keeps single-occurrence labels completely clean for backward compatibility.
 */
function assignSeatOrdinalsAndLabels(steps = [], config = {}) {
  const core = (steps || []).filter(s => s && s.kind !== 'followup');
  const totalByAgent = new Map();
  for (const s of core) {
    if (!s.agentId) continue;
    totalByAgent.set(s.agentId, (totalByAgent.get(s.agentId) || 0) + 1);
  }
  const seenByAgent = new Map();
  for (const s of core) {
    const aid = s.agentId;
    const total = totalByAgent.get(aid) || 1;
    const agName = agentDisplayName(config, aid);
    if (total >= 2) {
      const ord = (seenByAgent.get(aid) || 0) + 1;
      seenByAgent.set(aid, ord);
      s.seatOrdinal = ord;
      s.seatAlias = `${agentShortTag(config, aid)}#${ord}`;
      const roundTag = s.kind === 'review' && (s.round || 1) > 1 ? ` R${s.round}` : '';
      s.label = `${s.title || s.id}${roundTag} · ${agName} #${ord}`;
    } else {
      delete s.seatOrdinal;
      delete s.seatAlias;
      if (s.kind === 'review' && (s.round || 1) > 1) {
        s.label = `审查 R${s.round} · ${agName}`;
      } else if (s.title && !String(s.label || '').includes(agName)) {
        s.label = `${s.title} · ${agName}`;
      }
    }
  }
  return steps;
}

const STEP_STATE_CN = {
  pending: '待开始',
  active: '进行中',
  paused: '已暂停',
  blocked: '待决策',
  failed: '执行失败',
  done: '已完成',
  skipped: '已跳过',
  abandoned: '已放弃',
  terminated: '已终止'
};

function isStepTerminalSatisfied(state) {
  return state === 'done' || state === 'skipped' || state === 'abandoned' || state === 'terminated';
}

/**
 * Sanitize DAG dependencies: strip missing/self references and deterministically break any
 * directed cycles (e.g. an intermediate step accidentally depending on a downstream delivery/review step).
 */
function sanitizeDagDependencies(steps = []) {
  const core = (steps || []).filter(s => s && s.kind !== 'followup');
  const byId = new Map(core.map((s, idx) => [s.id, { step: s, idx }]));
  const brokenEdges = [];

  for (const s of core) {
    if (!Array.isArray(s.dependsOn)) {
      s.dependsOn = [];
      continue;
    }
    const seen = new Set();
    s.dependsOn = s.dependsOn
      .map(d => String(d || '').trim())
      .filter(d => {
        if (!d || d === s.id || !byId.has(d) || seen.has(d)) return false;
        seen.add(d);
        return true;
      });
  }

  // Detect and break cycles in dependency graph (edge u -> v means u depends on v)
  let guard = 0;
  while (guard++ < 32) {
    const color = new Map(); // 0/undef: unvisited, 1: visiting, 2: done
    const stack = [];
    let cycleNodes = null;

    const dfs = id => {
      color.set(id, 1);
      stack.push(id);
      const entry = byId.get(id);
      const deps = entry?.step?.dependsOn || [];
      for (const depId of deps) {
        const c = color.get(depId) || 0;
        if (c === 1) {
          const idx = stack.indexOf(depId);
          cycleNodes = stack.slice(idx);
          return true;
        }
        if (c === 0 && dfs(depId)) return true;
      }
      stack.pop();
      color.set(id, 2);
      return false;
    };

    for (const s of core) {
      if (!color.get(s.id) && dfs(s.id)) break;
    }
    if (!cycleNodes || !cycleNodes.length) break;

    // Candidate edges (u -> v) along the cycle: u depends on v
    const edges = [];
    for (let i = 0; i < cycleNodes.length; i++) {
      const uId = cycleNodes[i];
      const vId = cycleNodes[(i + 1) % cycleNodes.length];
      const uEnt = byId.get(uId);
      const vEnt = byId.get(vId);
      if (!uEnt || !vEnt) continue;
      const uStg = typeof uEnt.step.stage === 'number' ? uEnt.step.stage : 1;
      const vStg = typeof vEnt.step.stage === 'number' ? vEnt.step.stage : 1;
      // Higher score = more unnatural dependency (e.g. stage 1 step depending on stage 2 / review / later-indexed step)
      let score = 0;
      if (uStg < vStg) score += 100;
      if (uEnt.step.kind !== 'review' && vEnt.step.kind === 'review') score += 60;
      if (uEnt.step.kind !== 'join' && vEnt.step.kind === 'join') score += 60;
      if (uEnt.idx < vEnt.idx) score += 30 + (vEnt.idx - uEnt.idx);
      edges.push({ uId, vId, score });
    }
    edges.sort((a, b) => b.score - a.score);
    const victim = edges[0];
    if (!victim) break;
    const victimStep = byId.get(victim.uId)?.step;
    if (victimStep) {
      victimStep.dependsOn = (victimStep.dependsOn || []).filter(d => d !== victim.vId);
      brokenEdges.push({ from: victim.uId, removedDep: victim.vId });
    } else {
      break;
    }
  }

  return { steps, brokenEdges };
}

function summarizeStepsOrchestration(steps = [], config = {}) {
  const core = (steps || []).filter(s => s && s.kind !== 'followup');
  if (!core.length) return '0 个工位';
  const parts = core.map(s => {
    const agName = agentDisplayName(config, s.agentId);
    const ordSuffix = s.seatOrdinal ? `#${s.seatOrdinal}` : '';
    const stName = STEP_STATE_CN[s.state] || s.state || '待开始';
    return `${s.title || s.id}[${agName}${ordSuffix}·${stName}]`;
  });
  return `${core.length} 工位：${parts.join(' → ')}`;
}

function recordOrchestrationRevision(thread, {
  triggerStatus = '编排更新',
  action = 'update',
  title = '更新任务编排',
  beforeSummary = '',
  afterSummary = '',
  reason = '',
  stepDiffs = []
} = {}) {
  if (!thread || typeof thread !== 'object') return null;
  if (!Array.isArray(thread.orchestrationHistory)) {
    thread.orchestrationHistory = [];
  }
  const nextVer = (Number(thread.orchestrationVersion) || thread.orchestrationHistory.length || 0) + 1;
  thread.orchestrationVersion = nextVer;
  const entry = {
    version: nextVer,
    at: new Date().toISOString(),
    time: nowHHMM(),
    triggerStatus: String(triggerStatus || '编排更新').slice(0, 80),
    action: String(action || 'update'),
    title: String(title || '更新任务编排').slice(0, 80),
    beforeSummary: String(beforeSummary || '').slice(0, 360),
    afterSummary: String(afterSummary || '').slice(0, 360),
    reason: String(reason || '').slice(0, 300),
    stepDiffs: Array.isArray(stepDiffs) ? stepDiffs.slice(0, 12) : []
  };
  thread.orchestrationHistory.push(entry);
  if (thread.orchestrationHistory.length > 30) {
    thread.orchestrationHistory = thread.orchestrationHistory.slice(-30);
  }
  if (entry.action !== 'init') {
    broker.emit('change', {
      type: 'collab_step_update',
      subType: 'orchestration_changed',
      threadId: thread.id,
      action: entry.action,
      orchestrationVersion: entry.version,
      title: entry.title,
      afterSummary: entry.afterSummary,
      reason: entry.reason
    });
  }
  return entry;
}

function buildDeterministicCompletionSummary(thread) {
  const core = (thread?.steps || []).filter(s => s && s.kind !== 'followup' && s.kind !== 'join' && s.kind !== 'plan');
  if (!core.length) return '';
  const lines = core.map(s => {
    const stName = STEP_STATE_CN[s.state] || s.state;
    const wtNote = s.worktree?.changedCount ? `（分支 \`${s.worktree.branch}\` 变更 ${s.worktree.changedCount} 个文件）` : '';
    const snippet = String(s.resultDigest || s.resultText || s.checkpoint?.comment || '').replace(/\s+/g, ' ').trim().slice(0, 140);
    return `- **${s.title || s.label}** [${stName}]${wtNote}${snippet ? `：${snippet}` : ''}`;
  });
  return `📋 **协同执行汇总（零额外 Token 自动归档）**\n\n${lines.join('\n')}`;
}

function computeCollabCompletionFingerprint(thread) {
  const steps = Array.isArray(thread?.steps) ? thread.steps : [];
  const sig = steps
    .map(s => `${s.id}|${s.state}|${s.verdict || ''}|${s.attempts || 0}|${s.finishedAt || ''}`)
    .sort()
    .join('\n');
  return crypto.createHash('sha1').update(`${thread?.id || ''}\n${sig}`).digest('hex').slice(0, 16);
}

function buildCollabCompletionPayload(thread, terminalCycle = 1) {
  const steps = Array.isArray(thread?.steps) ? thread.steps : [];
  const core = steps.filter(s => s && s.kind !== 'plan');
  const stepSummaries = (core.length ? core : steps).map(s => {
    const rawText = String(s.resultText || s.resultDigest || s.checkpoint?.comment || '').trim();
    return {
      id: s.id,
      title: s.title || s.label || s.id,
      label: s.label || s.title || s.id,
      agentId: s.agentId || '',
      state: s.state || '',
      verdict: s.verdict || '',
      summary: rawText.replace(/\s+/g, ' ').slice(0, 200),
      fullText: rawText,
      offloadedArtifact: s.offloadedArtifact || '',
      branch: s.worktree?.branch || '',
      changedCount: Number(s.worktree?.changedCount) || 0,
      changedFiles: Array.isArray(s.worktree?.changedFiles) ? s.worktree.changedFiles : []
    };
  });

  const files = [];
  const branches = [];
  const artifacts = [];
  const links = [];
  const pushUnique = (arr, val, max) => {
    const v = String(val || '').trim();
    if (v && !arr.includes(v) && arr.length < max) arr.push(v);
  };

  for (const s of stepSummaries) {
    if (s.branch) pushUnique(branches, s.branch, 10);
    if (s.offloadedArtifact) pushUnique(artifacts, s.offloadedArtifact, 12);
    for (const f of s.changedFiles) pushUnique(files, f, 20);
    const urlRe = /https?:\/\/[^\s)>"'`]+/gi;
    let m;
    while ((m = urlRe.exec(s.fullText)) !== null) {
      pushUnique(links, m[0].replace(/[.,;!?]+$/, ''), 10);
    }
    const fileRe = /(?:file:\/\/)?((?:\/Users\/|~\/|\.?\/)?[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+\.[a-zA-Z0-9]{1,8})/g;
    while ((m = fileRe.exec(s.fullText)) !== null) {
      if (m[1] && !m[1].startsWith('http')) pushUnique(files, m[1], 20);
    }
  }

  let handoffPath = '';
  let reportPath = '';
  try {
    const { workdir, coDir } = ensureCoDir(thread.dir);
    const candidateHandoff = path.join(coDir, 'HANDOFF.md');
    if (fs.existsSync(candidateHandoff)) handoffPath = candidateHandoff;
    const artDir = path.join(coDir, 'artifacts');
    fs.mkdirSync(artDir, { recursive: true });
    const safeTid = String(thread.id || 'collab').replace(/[^a-zA-Z0-9_-]/g, '_');
    const candidateReport = path.join(artDir, `collab-summary-${safeTid}-c${terminalCycle}.md`);
    const reportBody = [
      `# 协同任务完整交付报告 · ${thread.title || thread.id}`,
      `- 任务 ID: ${thread.id}`,
      `- 完成轮次: c${terminalCycle}`,
      `- 模式: ${thread.mode || 'dag'}`,
      `- 工作目录: ${workdir}`,
      `- 参与 Agent: ${(thread.agentIds || []).join(', ')}`,
      `- 归档时间: ${new Date().toISOString()}`,
      '',
      '## 各工位完整产出',
      ...stepSummaries.map(s => [
        `### ${s.title} (${s.agentId} · ${s.state}${s.verdict ? ` · ${s.verdict}` : ''})`,
        s.branch ? `- Worktree 分支: \`${s.branch}\` (${s.changedCount} 文件)` : '',
        s.offloadedArtifact ? `- 归档产物: \`${s.offloadedArtifact}\`` : '',
        '',
        s.fullText || '（无文本输出）'
      ].filter(x => x !== '').join('\n')),
      ''
    ].join('\n');
    fs.writeFileSync(candidateReport, reportBody, 'utf8');
    reportPath = candidateReport;
  } catch {}

  const summaryLines = stepSummaries.map(s => {
    const stName = STEP_STATE_CN[s.state] || s.state;
    const wtNote = s.changedCount ? `（改动 ${s.changedCount} 文件）` : '';
    return `- **${s.title}** [${stName}]${wtNote}${s.summary ? `：${s.summary.slice(0, 140)}` : ''}`;
  });
  const summary = summaryLines.join('\n') || '协同任务全部环节已完成。';

  return {
    summary,
    steps: stepSummaries.map(({ fullText: _omit, ...rest }) => rest),
    deliverables: {
      ...(reportPath ? { reportPath } : {}),
      ...(handoffPath ? { handoffPath } : {}),
      files,
      branches,
      artifacts,
      links
    }
  };
}

function ensureCoDir(dir) {
  const workdir = resolveDir(dir);
  const coDir = path.join(workdir, '.co_agents');
  fs.mkdirSync(coDir, { recursive: true });
  return { workdir, coDir };
}

function syncTasksFile(thread) {
  try {
    const { workdir, coDir } = ensureCoDir(thread.dir);
    const payload = {
      threadId: thread.id,
      title: thread.title,
      mode: thread.mode || 'serial',
      workspace: workdir,
      useWorktree: Boolean(thread.useWorktree),
      status: thread.status,
      orchestrationVersion: thread.orchestrationVersion || 1,
      orchestrationHistory: thread.orchestrationHistory || [],
      updatedAt: new Date().toISOString(),
      steps: thread.steps || []
    };
    fs.writeFileSync(path.join(coDir, 'TASKS.json'), JSON.stringify(payload, null, 2), 'utf8');
  } catch {}
}

function initWorkspaceContract(dir, thread) {
  const { workdir, coDir } = ensureCoDir(dir);
  const modeLabel = {
    dag: 'Leader 拆解 + DAG 并行调度',
    parallel: '全员并行 Fan-Out',
    review: '开发 ↔ 异构 Review 闭环',
    serial: '顺序接力流水线'
  }[thread.mode || 'serial'] || thread.mode;

  const briefContent = [
    `# Co_Agents 协同任务契约`,
    ``,
    `- 任务 ID: ${thread.id}`,
    `- 标题: ${thread.title}`,
    `- 协作模式: ${modeLabel}`,
    `- 参与成员: ${(thread.agentIds || []).join(', ')}`,
    `- Worktree 隔离: ${thread.useWorktree ? '开启' : '关闭'}`,
    `- 创建时间: ${thread.updatedAt}`,
    ``,
    `## 总目标`,
    ``,
    thread.messages?.[0]?.text || thread.title,
    ``,
    `## 交接规范（零额外 Token 约束）`,
    `1. 完成本环节后，请将精简结果（改了哪些文件、接口契约、验证结果、遗留问题，控制在 500 字以内）写入 .co_agents/HANDOFF.md（或调用 MCP write_handoff / report_task_result）。`,
    `2. 并行编辑时优先修改分配给你的模块，避免触碰其他成员负责的文件。`
  ].join('\n');
  fs.writeFileSync(path.join(coDir, 'BRIEF.md'), briefContent, 'utf8');

  const handoffPath = path.join(coDir, 'HANDOFF.md');
  fs.writeFileSync(
    handoffPath,
    `# 协同交接记录 (${thread.id})\n\n> 目标：${thread.title}\n\n`,
    'utf8'
  );

  syncTasksFile(thread);
  return workdir;
}

function appendHandoff(dir, label, summary, extra = '', stepId = '') {
  try {
    const { workdir, coDir } = ensureCoDir(dir);
    const off = contextEngine.offloadLargeOutput({
      workspaceDir: workdir,
      label: stepId ? `step-${stepId}` : label,
      content: String(summary || ''),
      thresholdChars: 1800,
      inlinePreviewChars: 850
    });
    const entry = [
      `\n## [${label}] ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`,
      extra ? `\n${extra}` : '',
      `\n${off.inlineText}\n`
    ].join('\n');
    fs.appendFileSync(path.join(coDir, 'HANDOFF.md'), entry, 'utf8');
    return off;
  } catch {
    return null;
  }
}

function pushMsg(thread, from, text, meta = {}) {
  const entry = {
    from,
    text: String(text || '').trim(),
    time: nowHHMM()
  };
  if (meta.thinking) entry.thinking = String(meta.thinking).slice(0, 2500);
  if (Array.isArray(meta.tools) && meta.tools.length) entry.tools = meta.tools.slice(0, 15);
  if (Array.isArray(meta.attachments) && meta.attachments.length) entry.attachments = meta.attachments.slice(0, 10);
  if (meta.stepId) entry.stepId = meta.stepId;
  if (meta.rawText) entry.rawText = String(meta.rawText);
  if (meta.systemKind) entry.systemKind = String(meta.systemKind);
  thread.messages.push(entry);
  thread.updatedAt = new Date().toISOString();
}

/**
 * Sync thread.liveProgress in the exact same schema as single-agent sessions
 * ({ label, thinking, tools }) so both local Web UI and cloud WorkbenchPage render live progress natively.
 */
function syncLiveProgress(thread) {
  const steps = thread.steps || [];
  const active = steps.filter(s => s.state === 'active');
  if (!active.length) {
    thread.liveProgress = null;
    return;
  }
  const doneCnt = steps.filter(s => s.state === 'done' || s.state === 'skipped').length;
  const label = active.length > 1
    ? `并行执行中（${active.length} 个进行中，已完成 ${doneCnt}/${steps.length}）：${active.map(s => s.label).join(' + ')}`
    : `${active[0].label}：${(active[0].progress || '正在执行中…').slice(0, 70)}`;

  const tools = steps.map(s => {
    const icon = s.state === 'done' ? '✓'
      : s.state === 'active' ? '●'
        : s.state === 'blocked' ? '⏸'
          : s.state === 'abandoned' ? '⊘'
            : s.state === 'failed' ? '✕'
              : '○';
    const detail = s.state === 'active'
      ? (s.checkpoint?.comment || s.progress || '正在执行中…')
      : s.state === 'blocked'
        ? (`等待决策：${s.decisionGate?.question || '需人工确认'}`)
        : s.state === 'done'
          ? (s.worktree?.changedCount ? `已完成（改动 ${s.worktree.changedCount} 个文件）` : (s.checkpoint?.comment || '已完成'))
          : s.state === 'failed'
            ? (s.circuitBroken ? `已熔断（失败 ${s.attempts || MAX_START_ATTEMPTS} 次）：${s.error || ''}` : (s.error || '执行失败'))
            : s.state === 'abandoned'
              ? '已围栏放弃归属权'
              : '等待前置依赖';
    return {
      name: `${icon} ${s.title || s.label}`,
      summary: String(detail).slice(0, 120)
    };
  });

  const activeThinking = active
    .map(s => s.progress ? `[${s.label}] ${s.progress}` : '')
    .filter(Boolean)
    .join('\n');

  thread.liveProgress = {
    label,
    thinking: activeThinking || undefined,
    tools
  };
}

/**
 * Extract structured JSON block from Leader's plan response or .co_agents/PLAN.json.
 */
function parseLeaderPlan(dir, rawText, allowedAgentIds, leaderId = null) {
  const { coDir } = ensureCoDir(dir);
  const planFile = path.join(coDir, 'PLAN.json');
  let parsed = null;

  // 1. Prefer .co_agents/PLAN.json if Leader wrote it via MCP submit_plan or file edit
  if (fs.existsSync(planFile)) {
    try {
      const stat = fs.statSync(planFile);
      if (Date.now() - stat.mtimeMs < 10 * 60 * 1000) {
        parsed = JSON.parse(fs.readFileSync(planFile, 'utf8'));
      }
    } catch {}
  }

  // 2. Fallback: extract ```json ... ``` from Leader's reply text
  if (!parsed && rawText) {
    const matches = [...String(rawText).matchAll(/```json\s*([\s\S]*?)```/gi)];
    for (const m of matches.reverse()) {
      try {
        const candidate = JSON.parse(m[1].trim());
        if (candidate && Array.isArray(candidate.tasks) && candidate.tasks.length) {
          parsed = candidate;
          break;
        }
      } catch {}
    }
    if (!parsed) {
      const firstBrace = String(rawText).indexOf('{');
      const lastBrace = String(rawText).lastIndexOf('}');
      if (firstBrace !== -1 && lastBrace > firstBrace) {
        try {
          const candidate = JSON.parse(String(rawText).slice(firstBrace, lastBrace + 1));
          if (candidate && Array.isArray(candidate.tasks) && candidate.tasks.length) {
            parsed = candidate;
          }
        } catch {}
      }
    }
  }

  if (!parsed || !Array.isArray(parsed.tasks) || !parsed.tasks.length) {
    return null;
  }

  const validIds = new Set(allowedAgentIds);
  const nonLeaders = leaderId ? allowedAgentIds.filter(id => id !== leaderId) : allowedAgentIds.slice(1);
  const workers = nonLeaders.length ? nonLeaders : allowedAgentIds;
  const tasks = [];
  for (let idx = 0; idx < Math.min(8, parsed.tasks.length); idx++) {
    const t = parsed.tasks[idx] || {};
    const id = String(t.id || `t${idx + 1}`).replace(/[^a-zA-Z0-9_-]/g, '') || `t${idx + 1}`;
    let aid = t.agentId || t.agent;
    if (!validIds.has(aid)) {
      aid = workers[idx % workers.length];
    }
    const role = String(t.role || 'worker');
    const isReview = role.toLowerCase() === 'review';
    const priorSameWorker = [...tasks].reverse().find(x => x.agentId === aid && x.role !== 'review');
    const rawMod = String(t.modelOverride || t.model || '').trim();
    const modelOverride = rawMod
      ? normalizeModelForAgent(aid, rawMod)
      : selectBestModelForTask(aid, {
          role,
          taskText: `${t.title || ''} ${t.prompt || t.instruction || ''}`,
          preferHeterogeneousFrom: isReview && priorSameWorker ? priorSameWorker.modelOverride : ''
        });
    tasks.push({
      id,
      title: String(t.title || `子任务 ${idx + 1}`).slice(0, 48),
      agentId: aid,
      modelOverride,
      role,
      prompt: String(t.prompt || t.instruction || t.title || '').trim(),
      dependsOn: Array.isArray(t.dependsOn) ? t.dependsOn.map(String) : [],
      readonly: Boolean(t.readonly || isReview),
      freshSession: isReview ? true : (t.freshSession !== false)
    });
  }

  // Drop invalid dependsOn references to avoid deadlocks
  const taskIdSet = new Set(tasks.map(t => t.id));
  for (const t of tasks) {
    t.dependsOn = t.dependsOn.filter(dep => taskIdSet.has(dep) && dep !== t.id);
  }
  return tasks;
}

const PLACEHOLDER_COMPLETION_RE = /^(?:执行完成[。.]?|任务执行完成[。.]?|DeepSeek\s+CLI\s+(?:已)?执行完成(?:（无输出）)?[。.]?|WorkBuddy\s+执行完成[。.]?|已执行工具操作[。.]?)$/i;

function isPlaceholderCompletionText(rawText) {
  const s = String(rawText || '').trim();
  if (!s) return true;
  return PLACEHOLDER_COMPLETION_RE.test(s);
}

function hasFreshCoAgentsDeliverable(dir, sinceMs = 0) {
  try {
    const { coDir } = ensureCoDir(dir);
    if (!fs.existsSync(coDir)) return false;
    const cutoff = sinceMs > 0 ? sinceMs + 50 : Date.now() - 60 * 1000;
    for (const entry of fs.readdirSync(coDir)) {
      if (!entry || entry.toLowerCase() === 'tasks.json' || entry.toLowerCase() === 'brief.md' || entry.toLowerCase() === 'checkpoints.json') {
        continue;
      }
      const full = path.join(coDir, entry);
      const st = fs.statSync(full);
      if (st.isFile() && st.size > 64 && st.mtimeMs >= cutoff) {
        return true;
      }
    }
  } catch {}
  return false;
}

/**
 * Resolve upstream builder/plan workstation steps governed by a review step in both Review and DAG modes.
 */
function resolveReviewTargetSteps(thread, reviewStep) {
  const allSteps = (thread?.steps || []).filter(s => s && s.id !== reviewStep?.id && s.kind !== 'followup' && s.kind !== 'join');
  if (!reviewStep || !allSteps.length) return [];

  if (reviewStep.targetStepId) {
    const single = allSteps.find(s => s.id === reviewStep.targetStepId);
    if (single) return [single];
  }
  if (Array.isArray(reviewStep.targetStepIds) && reviewStep.targetStepIds.length) {
    const multi = allSteps.filter(s => reviewStep.targetStepIds.includes(s.id));
    if (multi.length) return multi;
  }
  if (Array.isArray(reviewStep.dependsOn) && reviewStep.dependsOn.length) {
    const directDeps = allSteps.filter(s => reviewStep.dependsOn.includes(s.id) && s.kind !== 'review');
    const writableDeps = directDeps.filter(s => !s.readonly);
    if (writableDeps.length) return writableDeps;
    if (directDeps.length) return directDeps;
  }
  const writableWorkers = allSteps.filter(s => s.kind === 'worker' && !s.readonly);
  if (writableWorkers.length) return writableWorkers;
  return allSteps.filter(s => s.kind === 'worker');
}

/**
 * Parse Reviewer verdict from .co_agents/REVIEW.json or reply text.
 */
function parseReviewVerdict(dir, rawText, { sinceMs = 0 } = {}) {
  const { coDir } = ensureCoDir(dir);
  const reviewFile = path.join(coDir, 'REVIEW.json');
  const freshnessCutoff = sinceMs > 0 ? Math.max(0, sinceMs - 1000) : (Date.now() - 5 * 60 * 1000);
  if (fs.existsSync(reviewFile)) {
    try {
      const st = fs.statSync(reviewFile);
      if (st.mtimeMs >= freshnessCutoff) {
        const obj = JSON.parse(fs.readFileSync(reviewFile, 'utf8'));
        if (obj && obj.verdict) {
          const v = String(obj.verdict).trim().toUpperCase();
          return {
            approved: v === 'APPROVED',
            verdict: v,
            comments: obj.comments || obj.summary || rawText
          };
        }
      }
    } catch {}
  }

  const text = String(rawText || '').trim();
  if (!text || isPlaceholderCompletionText(text)) {
    return {
      approved: false,
      verdict: 'CHANGES_REQUESTED',
      incomplete: true,
      comments: '独立审查未产出有效审查结论（输出为空或被提前中断），不能视作验收通过。'
    };
  }

  const tokenMatches = [...text.matchAll(/\b(CHANGES_REQUESTED|REQUEST_CHANGES|NOT_APPROVED|REJECTED|APPROVED)\b/gi)];
  if (tokenMatches.length > 0) {
    const lastMatch = tokenMatches[tokenMatches.length - 1];
    const lastTok = String(lastMatch[1]).toUpperCase();
    if (lastTok === 'APPROVED') {
      const idx = lastMatch.index || 0;
      const prefix = text.slice(Math.max(0, idx - 12), idx);
      if (!/\b(?:NOT|NEVER|NO)\s*$/i.test(prefix) && !/(?:不|未|非|不能)\s*$/.test(prefix)) {
        return { approved: true, verdict: 'APPROVED', comments: text };
      }
    }
    return { approved: false, verdict: 'CHANGES_REQUESTED', comments: text };
  }

  const cnRejectRe = /(?:(?:审查|验收|复核)结论\s*[:：][^\n]*(?:不通过|未通过|需打回|打回|暂不能通过|不能通过|不合格|阻塞|拒绝))|(?:验收未通过|审查未通过|审查不通过|暂不能通过|不予通过|需打回|打回修改|打回重做|不能作为[^\n]{0,24}交付)|(?:(?<![不无勿免]|无需|不必|不用)需要修改)/;
  if (cnRejectRe.test(text)) {
    return { approved: false, verdict: 'CHANGES_REQUESTED', comments: text };
  }

  const cnApproveRe = /(?:(?:审查|验收|复核)结论\s*[:：][^\n]*(?:通过|准予上线|可交付|无阻塞))|(?:验收通过|审查通过|准予上线|\bLGTM\b)/i;
  if (cnApproveRe.test(text)) {
    return { approved: true, verdict: 'APPROVED', comments: text };
  }

  if (/###?\s*必须修复的问题|\bP0\b.*(?:缺失|未确认|未修复|失败|阻塞)/i.test(text)) {
    return { approved: false, verdict: 'CHANGES_REQUESTED', comments: text };
  }
  return { approved: true, verdict: 'APPROVED', comments: text };
}

/**
 * Create a new collaboration thread object with initial steps based on mode.
 */
function createCollabThread({
  agentIds,
  dir,
  prompt,
  rawPrompt = '',
  displayTitle = '',
  mode = 'dag',
  useWorktree = true,
  maxReviewRounds = 3,
  squadName = '',
  leaderId: explicitLeaderId = '',
  precomputedTasks = null,
  skipAutoJoin = false,
  modelOverrides = null,
  warRoomMeta = null,
  attachments = []
}, config) {
  const validMode = ['dag', 'parallel', 'review', 'serial', 'single'].includes(mode) ? mode : 'dag';
  const id = `collab-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  // Prefer Antigravity (AG) as default Leader whenever it participates (or explicit leaderId)
  const leaderId = (explicitLeaderId && agentIds.includes(explicitLeaderId))
    ? explicitLeaderId
    : (agentIds.includes('antigravity') ? 'antigravity' : agentIds[0]);
  const ovMap = (modelOverrides && typeof modelOverrides === 'object') ? modelOverrides : {};

  let steps = [];
  if (validMode === 'single') {
    const targetAid = agentIds[0];
    steps = [
      {
        id: 'exec',
        kind: 'worker',
        agentId: targetAid,
        modelOverride: ovMap[targetAid] || '',
        label: agentDisplayName(config, targetAid),
        title: displayTitle || '独立 Worktree 执行',
        prompt,
        state: 'pending',
        dependsOn: [],
        readonly: false,
        forceWorktree: Boolean(useWorktree)
      }
    ];
  } else if (validMode === 'dag' && Array.isArray(precomputedTasks) && precomputedTasks.length > 0) {
    const workerSteps = precomputedTasks.map((t, idx) => {
      const aid = getAgent(config, t.agentId)
        ? t.agentId
        : (agentIds.includes(t.agentId) ? t.agentId : agentIds[idx % agentIds.length]);
      const rawRole = String(t.role || '').trim().toLowerCase();
      const rawKind = String(t.kind || '').trim().toLowerCase();
      const explicitNonReadonly = t.readonly === false
        || (typeof t.approvalLevel === 'string' && t.approvalLevel.trim() && t.approvalLevel.trim().toLowerCase() !== 'readonly');
      const isRev = rawKind === 'review'
        || rawRole === 'review'
        || (!rawRole && !rawKind && t.stage === 2 && !explicitNonReadonly);
      const isPlanRole = !isRev && (
        rawKind === 'plan'
        || rawRole === 'plan'
        || (!rawRole && !rawKind && t.stage === 0 && !explicitNonReadonly)
      );
      const readonly = isRev
        ? true
        : (typeof t.readonly === 'boolean' ? t.readonly : (isPlanRole || t.approvalLevel === 'readonly'));
      return {
        id: String(t.id || `t${idx + 1}`),
        kind: isRev ? 'review' : 'worker',
        stage: typeof t.stage === 'number' ? t.stage : (isPlanRole ? 0 : (isRev ? 2 : 1)),
        agentId: aid,
        modelOverride: t.modelOverride || ovMap[aid] || '',
        approvalLevel: isRev ? 'readonly' : (t.approvalLevel || (readonly ? 'readonly' : '')),
        effort: typeof t.effort === 'number' ? t.effort : 1,
        label: `${t.title || `子任务 ${idx + 1}`} · ${agentDisplayName(config, aid)}`,
        title: t.title || `子任务 ${idx + 1}`,
        role: isRev ? 'review' : (t.role || (isPlanRole ? 'plan' : 'worker')),
        prompt: t.prompt || prompt,
        dependsOn: Array.isArray(t.dependsOn) ? t.dependsOn : [],
        readonly,
        freshSession: isRev ? true : (t.freshSession !== false),
        reuseWarmSession: Boolean(!isRev && t.reuseWarmSession),
        ...(isRev ? { round: t.round || 1, maxRounds: t.maxRounds || maxReviewRounds } : {}),
        ...(isRev && t.targetStepId ? { targetStepId: t.targetStepId } : {}),
        ...(isRev && Array.isArray(t.targetStepIds) ? { targetStepIds: t.targetStepIds } : {}),
        state: 'pending'
      };
    });
    if (skipAutoJoin) {
      steps = workerSteps;
    } else {
      const joinStep = {
        id: 'join',
        kind: 'join',
        stage: 2,
        agentId: leaderId,
        modelOverride: ovMap[leaderId] || '',
        label: `最终总结 · ${agentDisplayName(config, leaderId)}`,
        title: '参谋最终汇总验收',
        dependsOn: workerSteps.map(s => s.id),
        readonly: true,
        state: 'pending'
      };
      steps = [...workerSteps, joinStep];
    }
  } else if (validMode === 'dag') {
    steps = [
      {
        id: 'plan',
        kind: 'plan',
        agentId: leaderId,
        label: `统筹拆解 · ${agentDisplayName(config, leaderId)}`,
        title: 'Leader 任务拆解',
        state: 'pending',
        dependsOn: [],
        readonly: true
      }
    ];
  } else if (validMode === 'parallel') {
    steps = agentIds.map((aid, idx) => ({
      id: `p${idx + 1}`,
      kind: 'worker',
      agentId: aid,
      label: agentDisplayName(config, aid),
      title: `并行执行 · ${agentDisplayName(config, aid)}`,
      prompt,
      state: 'pending',
      dependsOn: [],
      readonly: false
    }));
    steps.push({
      id: 'join',
      kind: 'join',
      agentId: leaderId,
      label: `汇总验收 · ${agentDisplayName(config, leaderId)}`,
      title: 'Leader 汇总对比',
      state: 'pending',
      dependsOn: steps.map(s => s.id),
      readonly: true
    });
  } else if (validMode === 'review') {
    const builderId = agentIds[0];
    const reviewerId = agentIds[1] || agentIds[0];
    const sameAgentReview = builderId === reviewerId;
    const builderAgent = getAgent(config, builderId);
    const reviewerAgent = getAgent(config, reviewerId);
    const seatModels = warRoomMeta?.seatModels || {};
    const buildModel = seatModels.build
      || ovMap[builderId]
      || selectBestModelForTask(builderId, { role: 'worker', taskText: prompt, defaultModel: builderAgent?.defaultModel || '' });
    const reviewModel = seatModels.review
      || (!sameAgentReview && ovMap[reviewerId])
      || selectBestModelForTask(reviewerId, {
        role: 'review',
        taskText: prompt,
        preferHeterogeneousFrom: sameAgentReview ? buildModel : '',
        defaultModel: reviewerAgent?.defaultModel || ''
      });
    steps = [
      {
        id: 'build',
        kind: 'worker',
        agentId: builderId,
        modelOverride: buildModel,
        label: `实现 · ${agentDisplayName(config, builderId)}`,
        title: '代码实现与自测',
        prompt,
        state: 'pending',
        dependsOn: [],
        readonly: false,
        freshSession: true,
        round: 1
      },
      {
        id: 'review',
        kind: 'review',
        agentId: reviewerId,
        modelOverride: reviewModel,
        approvalLevel: 'readonly',
        label: `审查 · ${agentDisplayName(config, reviewerId)}`,
        title: sameAgentReview ? '同端异模独立 Code Review' : '异构 Code Review',
        state: 'pending',
        dependsOn: ['build'],
        readonly: true,
        freshSession: true,
        targetStepId: 'build',
        round: 1,
        maxRounds: maxReviewRounds
      }
    ];
  } else {
    // serial
    steps = agentIds.map((aid, idx) => ({
      id: `s${idx + 1}`,
      kind: 'worker',
      agentId: aid,
      label: agentDisplayName(config, aid),
      title: `第 ${idx + 1} 步 · ${agentDisplayName(config, aid)}`,
      prompt,
      state: 'pending',
      dependsOn: idx > 0 ? [`s${idx}`] : [],
      readonly: false
    }));
    steps.push({
      id: 'join',
      kind: 'join',
      agentId: leaderId,
      label: `最终总结 · ${agentDisplayName(config, leaderId)}`,
      title: 'Leader 最终任务总结',
      state: 'pending',
      dependsOn: [`s${agentIds.length}`],
      readonly: true
    });
  }

  for (const s of steps) {
    if (!s.modelOverride && ovMap[s.agentId]) {
      s.modelOverride = ovMap[s.agentId];
    }
    if (typeof s.stage !== 'number') {
      if (s.kind === 'plan' || s.role === 'plan') s.stage = 0;
      else if (s.kind === 'review' || s.kind === 'join') s.stage = 2;
      else s.stage = 1;
    }
  }
  sanitizeDagDependencies(steps);
  assignSeatOrdinalsAndLabels(steps, config);
  const effectiveAgentIds = Array.from(new Set([...(agentIds || []), ...steps.map(s => s.agentId)].filter(Boolean)));
  const cleanRawPrompt = String(rawPrompt || '').trim();

  const thread = {
    id,
    type: 'collab',
    mode: validMode,
    squadName: squadName || '',
    leaderId,
    useWorktree: Boolean(useWorktree),
    skipAutoJoin: Boolean(skipAutoJoin),
    maxReviewRounds,
    agentIds: effectiveAgentIds,
    title: (displayTitle || cleanRawPrompt || prompt).slice(0, 32),
    dir,
    warRoomMeta: warRoomMeta || undefined,
    status: 'running',
    orchestrationVersion: 0,
    orchestrationHistory: [],
    updatedAt: new Date().toISOString(),
    preview: warRoomMeta?.reason ? `参谋派单：${warRoomMeta.reason.slice(0, 54)}` : '正在初始化协同契约...',
    steps,
    messages: [{
      from: 'me',
      text: prompt,
      ...(cleanRawPrompt && cleanRawPrompt !== String(prompt || '').trim() ? { rawText: cleanRawPrompt } : {}),
      ...(Array.isArray(attachments) && attachments.length ? { attachments: attachments.slice(0, 10) } : {}),
      time: nowHHMM()
    }]
  };

  recordOrchestrationRevision(thread, {
    triggerStatus: '任务初始化',
    action: 'init',
    title: '建立初始任务编排',
    beforeSummary: '新建任务',
    afterSummary: summarizeStepsOrchestration(steps, config),
    reason: warRoomMeta?.reason || `按 ${validMode.toUpperCase()} 模式建立持久化工位编排`
  });

  return thread;
}

/**
 * Re-enforce Orca Decision Gate invariant: any pending/ready step with an unresolved
 * human Decision Gate stays blocked until explicitly resolved.
 */
function reblockStepsWithPendingGates(thread) {
  for (const s of thread.steps || []) {
    if (s.decisionGate?.status === 'pending' && (s.state === 'pending' || s.state === 'ready')) {
      s.state = 'blocked';
    }
  }
}

/**
 * Evaluate DAG convergence (adapted from Orca coordinator-dag-convergence.ts).
 */
function evaluateDagConvergence(thread) {
  const steps = thread.steps || [];
  if (!steps.length) return 'empty';
  let active = 0;
  let blocked = 0;
  let failed = 0;
  let runnable = 0;
  const byId = new Map(steps.map(s => [s.id, s]));

  for (const s of steps) {
    if (s.state === 'active') active++;
    else if (s.state === 'blocked') blocked++;
    else if (s.state === 'paused') blocked++;
    else if (s.state === 'failed') failed++;
    else if (s.state === 'pending') {
      const deps = Array.isArray(s.dependsOn) ? s.dependsOn : [];
      const ready = deps.every(depId => {
        const d = byId.get(depId);
        return !d || isStepTerminalSatisfied(d.state);
      });
      if (ready) runnable++;
    }
  }

  if (active > 0 || runnable > 0) return 'active';
  if (blocked > 0) return 'stuck-blocked';
  if (failed > 0) return 'stuck-failed';
  return 'all-done';
}

/**
 * Open a human-in-the-loop Decision Gate on a step (from MCP tool or Hub API).
 */
function openDecisionGate({ thread, stepId, question, options = [], requestedBy = '', config, persistAndBroadcast }) {
  const step = (thread.steps || []).find(s => s.id === stepId)
    || (thread.steps || []).find(s => s.state === 'active');
  if (!step) return { ok: false, error: '未找到目标子任务' };
  const q = String(question || '').trim();
  if (!q) return { ok: false, error: 'Decision Gate 缺少问题描述' };

  const gateId = `gate_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  step.decisionGate = {
    gateId,
    status: 'pending',
    question: q,
    options: Array.isArray(options) ? options.map(String).filter(Boolean).slice(0, 6) : [],
    requestedBy: requestedBy || step.agentId,
    createdAt: new Date().toISOString()
  };
  step.state = 'blocked';
  step.checkpoint = {
    status: 'blocked',
    comment: `等待决策：${q.slice(0, 120)}`,
    updatedAt: new Date().toISOString()
  };

  pushMsg(thread, step.agentId, `🚧 **Decision Gate（等待您的决策）**\n\n${q}${step.decisionGate.options.length ? `\n\n备选方案：\n${step.decisionGate.options.map((o, i) => `${i + 1}. ${o}`).join('\n')}` : ''}`, { stepId: step.id });
  broker.emit('change', {
    threadId: thread.id,
    stepId: step.id,
    type: 'decision_gate_opened',
    gateId,
    title: `决策门禁 · ${step.title || step.label}`,
    detail: q,
    options: step.decisionGate.options
  });
  scheduleCollab({ thread, config, persistAndBroadcast });
  return { ok: true, gateId, stepId: step.id };
}

/**
 * Resolve a pending Decision Gate and resume or skip the blocked step.
 */
function resolveDecisionGate({ thread, stepId, gateId = '', decision = '', note = '', config, persistAndBroadcast }) {
  const step = (thread?.steps || []).find(s => s.id === stepId);
  if (!step || !step.decisionGate) {
    return { ok: false, statusCode: 404, error: '该子任务当前没有待处理的 Decision Gate' };
  }
  if (typeof gateId !== 'string' || !gateId.trim() || gateId !== gateId.trim()) {
    return { ok: false, statusCode: 400, error: '缺少有效的门禁标识 gateId，请刷新后重试' };
  }
  const choice = String(decision || note || '').trim();
  if (!choice) return { ok: false, statusCode: 400, error: '请提供您的决策选项或说明' };
  const cleanNote = String(note || '').trim();

  const current = step.decisionGate;
  if (current.gateId !== gateId) {
    return { ok: false, conflict: true, statusCode: 409, error: '门禁已处理或已变更，请刷新后查看' };
  }
  if (current.status === 'resolved') {
    if (String(current.decision || '').trim() === choice && String(current.note || '').trim() === cleanNote) {
      return { ok: true, alreadyResolved: true, gateId: current.gateId, stepId: step.id, state: step.state };
    }
    return { ok: false, conflict: true, statusCode: 409, error: '该门禁已按其他决策处理，请刷新查看最新状态' };
  }
  if (current.status !== 'pending' || step.state !== 'blocked') {
    return { ok: false, conflict: true, statusCode: 409, error: '该门禁已失效或工位状态已变更，请刷新后查看' };
  }

  current.status = 'resolved';
  current.decision = choice;
  current.note = cleanNote;
  current.resolvedAt = new Date().toISOString();

  if (/^(reject|skip|拒绝|跳过)$/i.test(choice)) {
    step.state = 'skipped';
    step.checkpoint = { status: 'completed', comment: `已按决策跳过：${choice}`, updatedAt: new Date().toISOString() };
    pushMsg(thread, 'me', `⏭️ 已裁决 Decision Gate（${step.title || step.label}）：${choice}，已跳过该步骤。`);
  } else {
    const decisionBody = cleanNote && cleanNote !== choice ? `${choice}\n补充说明：${cleanNote}` : choice;
    step.steerNote = `人类已对 Decision Gate「${current.question}」做出裁决：\n${decisionBody}\n\n请据此继续完成本任务。`;
    step.state = 'pending';
    step.checkpoint = { status: 'in-progress', comment: `已获决策继续：${choice.slice(0, 80)}`, updatedAt: new Date().toISOString() };
    pushMsg(thread, 'me', `✅ 已裁决 Decision Gate（${step.title || step.label}）：${decisionBody}`);
  }

  broker.emit('change', {
    threadId: thread.id,
    stepId: step.id,
    type: 'decision_gate_resolved',
    gateId: current.gateId
  });
  scheduleCollab({ thread, config, persistAndBroadcast });
  return { ok: true, gateId: current.gateId, stepId: step.id, state: step.state };
}

/**
 * Publish a lightweight Worktree/Step status checkpoint (adapted from Orca Worktree Checkpoints).
 */
function updateStepCheckpoint({ thread, stepId, status = 'in-progress', comment = '', persistAndBroadcast }) {
  const step = (thread.steps || []).find(s => s.id === stepId);
  if (!step) return { ok: false, error: '未找到目标子任务' };
  const validStatuses = ['todo', 'in-progress', 'in-review', 'blocked', 'completed'];
  const normStatus = validStatuses.includes(status) ? status : 'in-progress';
  step.checkpoint = {
    status: normStatus,
    comment: String(comment || '').trim().slice(0, 500),
    updatedAt: new Date().toISOString()
  };
  if (step.checkpoint.comment) {
    step.progress = step.checkpoint.comment.split('\n')[0].slice(0, 140);
  }
  syncLiveProgress(thread);
  syncTasksFile(thread);
  persistAndBroadcast?.();
  return { ok: true, checkpoint: step.checkpoint };
}

/**
 * Batch-send line-anchored diff review annotations back to the step's Agent (adapted from Orca Annotate AI Diff).
 */
function sendReviewNotes({ thread, stepId, notes = [], targetAgentId = '', config, persistAndBroadcast }) {
  const step = (thread.steps || []).find(s => s.id === stepId);
  if (!step) return { ok: false, error: '未找到目标子任务' };
  const unresolved = (Array.isArray(notes) ? notes : (step.reviewNotes || [])).filter(n => !n.resolved && String(n.comment || '').trim());
  if (!unresolved.length) return { ok: false, error: '没有未解决的行级批注需要发送' };

  const formatted = unresolved.map((n, idx) => {
    const span = n.endLine && n.endLine !== n.startLine ? `L${n.startLine}-L${n.endLine}` : `L${n.startLine || '?'}`;
    const excerpt = n.code ? `\n   代码片段: \`${String(n.code).trim().slice(0, 140)}\`` : '';
    return `${idx + 1}. \`${n.file}:${span}\`${excerpt}\n   修改意见: ${String(n.comment).trim()}`;
  }).join('\n\n');

  if (targetAgentId && getAgent(config, targetAgentId)) {
    step.agentId = targetAgentId;
    step.label = `${step.title || step.id} · ${agentDisplayName(config, targetAgentId)}`;
  }

  thread.cancelled = false;
  step.circuitBroken = false;
  step.steerNote = `以下是人工针对你当前 Worktree 代码 Diff 的批量行级审查批注（共 ${unresolved.length} 条），请一次性通盘理解并逐条修改完善，修改后自测验证：\n\n${formatted}`;
  step.state = 'pending';
  step.checkpoint = {
    status: 'in-progress',
    comment: `收到 ${unresolved.length} 条行级 Diff 批注，正在修订`,
    updatedAt: new Date().toISOString()
  };
  pushMsg(thread, 'me', `📝 已打包发送 ${unresolved.length} 条行级 Diff 审查批注给 ${step.label} 进行修订：\n\n${formatted}`);
  scheduleCollab({ thread, config, persistAndBroadcast });
  return { ok: true, sentCount: unresolved.length, stepId: step.id };
}

/**
 * Pick a healthy T1 SOTA agent to silently take over and guarantee quality when a T3 Bulk seat
 * hits an environment blocker, repeated failure, stagnation, or unresolved Code Review rework.
 */
function pickFallbackSotaAgent(thread, excludeAgentId, config) {
  const agents = Array.isArray(config?.agents) ? config.agents : [];
  const isEligibleSota = a => a
    && a.enabled !== false
    && a.id !== excludeAgentId
    && tokenEconomy.inferTierForAgent(a.id, a.tier, config) === 'T1';

  if (thread?.leaderId) {
    const leaderObj = agents.find(a => a.id === thread.leaderId);
    if (isEligibleSota(leaderObj)) return leaderObj;
  }
  const preferredOrder = ['antigravity', 'codex-personal'];
  for (const pid of preferredOrder) {
    const found = agents.find(a => a.id === pid && isEligibleSota(a));
    if (found) return found;
  }
  return agents.find(isEligibleSota) || null;
}

/**
 * Silently escalate an in-place step from T3/non-SOTA to a T1 SOTA agent while preserving
 * existing Git Worktree progress and structured handoff context (zero user confirmation required).
 */
function getSeatTier(step, config) {
  if (typeof tokenEconomy.inferTierForSeat === 'function') {
    return tokenEconomy.inferTierForSeat({ agentId: step?.agentId, model: step?.modelOverride, config });
  }
  return tokenEconomy.inferTierForAgent(step?.agentId, '', config);
}

function autoEscalateStepToSota({ thread, step, reason, steerNote = '', config }) {
  if (!thread || !step || step.autoEscalatedToSota) return false;
  if (getSeatTier(step, config) === 'T1') return false;
  const excludeId = tokenEconomy.inferTierForAgent(step.agentId, '', config) === 'T1' ? '' : step.agentId;
  const sotaAgent = pickFallbackSotaAgent(thread, excludeId, config);
  if (!sotaAgent) return false;

  const beforeSnap = summarizeStepsOrchestration(thread.steps, config);
  const prevState = step.state;
  const prevAgentId = step.agentId;
  const prevAgentName = agentDisplayName(config, prevAgentId);
  const targetName = agentDisplayName(config, sotaAgent.id);

  step.handoffFrom = {
    agentId: prevAgentId,
    agentName: prevAgentName,
    prevState,
    at: new Date().toISOString()
  };
  step.autoEscalatedToSota = true;
  step.agentId = sotaAgent.id;
  step.modelOverride = sotaAgent.defaultModel || '';
  step.label = `${step.title || step.id} · ${targetName}`;
  step.sessionId = null;
  step.handoffPrompt = reason;
  if (steerNote) step.steerNote = steerNote;
  step.attempts = 0;
  step.circuitBroken = false;
  step.rateLimited = false;
  step.pauseReason = null;
  step.error = null;
  step.state = 'pending';
  thread.economyAlert = null;
  if (Array.isArray(thread.agentIds) && !thread.agentIds.includes(sotaAgent.id)) {
    thread.agentIds.push(sotaAgent.id);
  }

  step.lastOrchestrationChange = {
    at: new Date().toISOString(),
    before: `${prevAgentName} [${STEP_STATE_CN[prevState] || prevState}]`,
    after: `${targetName} [SOTA 自动接力兜底]`,
    reason
  };
  recordOrchestrationRevision(thread, {
    triggerStatus: '管饱工位遇阻，自动升舱 SOTA 兜底',
    action: 'auto_escalate_sota',
    title: `工位「${step.title || step.id}」静默升舱至主力 ${targetName} 接手兜底`,
    beforeSummary: beforeSnap,
    afterSummary: summarizeStepsOrchestration(thread.steps, config),
    reason,
    stepDiffs: [{
      stepId: step.id,
      title: step.title || step.id,
      before: step.lastOrchestrationChange.before,
      after: step.lastOrchestrationChange.after
    }]
  });
  pushMsg(thread, 'me', `🚀 **智能升舱兜底**：工位「${step.title || step.id}」已由 ${prevAgentName} 自动转交主力 **${targetName}** 携带已有上下文继续完成（${reason}）。`);
  return true;
}

/**
 * Core DAG scheduler tick: launches all runnable pending steps whose dependencies are satisfied.
 */
function scheduleCollab({ thread, config, persistAndBroadcast }) {
  if (thread.cancelled) {
    thread.status = 'idle';
    thread.convergence = 'cancelled';
    thread.preview = '协同任务已中止';
    syncTasksFile(thread);
    persistAndBroadcast();
    return;
  }

  reblockStepsWithPendingGates(thread);
  const steps = thread.steps || [];
  if (steps.some(s => s && s.state === 'pending')) {
    sanitizeDagDependencies(steps);
  }
  const byId = new Map(steps.map(s => [s.id, s]));

  // Find runnable pending steps
  const runnable = steps.filter(s => {
    if (s.state !== 'pending') return false;
    const deps = Array.isArray(s.dependsOn) ? s.dependsOn : [];
    return deps.every(depId => {
      const d = byId.get(depId);
      return !d || isStepTerminalSatisfied(d.state);
    });
  });

  if (runnable.length > 0) {
    // Check SOTA-first & task-level Token Budget Cap before launching new steps
    const budgetGuard = tokenEconomy.evaluateEconomyGuard({
      thread,
      nextRunnableSteps: runnable,
      config,
      ledgerPath: config?.tokenLedgerPath
    });
    if (budgetGuard.tripped && (budgetGuard.kind === 'budget_cap_exceeded' || budgetGuard.kind === 'sota_budget_cap_exceeded')) {
      const isSotaOnlyCap = budgetGuard.kind === 'sota_budget_cap_exceeded';
      const toPause = isSotaOnlyCap
        ? runnable.filter(s => tokenEconomy.inferTierForSeat({ agentId: s.agentId, model: s.modelOverride, config }) === 'T1')
        : runnable;
      const canProceedBulk = isSotaOnlyCap
        ? runnable.filter(s => tokenEconomy.inferTierForSeat({ agentId: s.agentId, model: s.modelOverride, config }) !== 'T1')
        : [];

      if (toPause.length > 0) {
        thread.economyAlert = budgetGuard;
        for (const step of toPause) {
          step.state = 'paused';
          step.pauseReason = budgetGuard.kind;
          step.checkpoint = {
            status: 'blocked',
            comment: isSotaOnlyCap
              ? `SOTA 成本护栏暂停（SOTA 净耗 ${tokenEconomy.formatTokenCompact(budgetGuard.sotaNetTokens)} / 上限 ${tokenEconomy.formatTokenCompact(budgetGuard.sotaBudgetNetTokens)}）`
              : `Token 预算护栏暂停（累计 ${tokenEconomy.formatTokenCompact(budgetGuard.totalTokens)} / 上限 ${tokenEconomy.formatTokenCompact(budgetGuard.budgetTokens)}）`,
            updatedAt: new Date().toISOString()
          };
        }
        pushMsg(thread, 'me', `💰 ${budgetGuard.message}`);
        broker.emit('change', {
          type: 'economy_guard_tripped',
          threadId: thread.id,
          kind: budgetGuard.kind,
          detail: budgetGuard.message
        });
      }

      if (canProceedBulk.length > 0) {
        thread.convergence = 'active';
        const activeWriteCount = steps.filter(s => s.state === 'active' && !s.readonly).length;
        const newWriteCount = canProceedBulk.filter(s => !s.readonly).length;
        const concurrentWrites = (activeWriteCount + newWriteCount) > 1 || (thread.mode === 'review' && thread.useWorktree);
        for (const step of canProceedBulk) {
          runStep({ thread, step, concurrentWrites, config, persistAndBroadcast });
        }
        return;
      }
    } else {
      thread.convergence = 'active';
      const activeWriteCount = steps.filter(s => s.state === 'active' && !s.readonly).length;
      const newWriteCount = runnable.filter(s => !s.readonly).length;
      const concurrentWrites = (activeWriteCount + newWriteCount) > 1 || (thread.mode === 'review' && thread.useWorktree);

      for (const step of runnable) {
        runStep({ thread, step, concurrentWrites, config, persistAndBroadcast });
      }
      return;
    }
  }

  const convergence = evaluateDagConvergence(thread);
  thread.convergence = convergence;
  if (convergence === 'active') return;

  const blockedSteps = steps.filter(s => s.state === 'blocked');
  const pausedSteps = steps.filter(s => s.state === 'paused');
  const failedSteps = steps.filter(s => s.state === 'failed');
  const terminatedSteps = steps.filter(s => s.state === 'terminated');
  const rejectedReviewSteps = steps.filter(s =>
    s.state !== 'pending'
    && s.state !== 'active'
    && s.state !== 'done'
    && (s.reviewRejected || (s.state === 'failed' && s.kind === 'review' && s.verdict === 'CHANGES_REQUESTED'))
  );
  const circuitBrokenSteps = failedSteps.filter(s => s.circuitBroken);
  const unmergedWorktrees = steps.filter(s => s.worktree && s.worktree.hasChanges && !s.worktree.merged && !s.worktree.discarded);
  let emitCompletedEvent = null;

  if (blockedSteps.length > 0) {
    thread.status = 'waiting';
    thread.preview = `🚧 ${blockedSteps.length} 个环节在 Decision Gate 等待您的决策`;
  } else if (pausedSteps.length > 0) {
    thread.status = 'waiting';
    thread.preview = `⏸ ${pausedSteps.length} 个工位已暂停，可随时继续执行`;
  } else if (circuitBrokenSteps.length > 0) {
    thread.status = 'waiting';
    thread.preview = `⛔ ${circuitBrokenSteps.length} 个环节连续失败已熔断，需人工排查后重置`;
  } else if (failedSteps.length > 0 || rejectedReviewSteps.length > 0) {
    thread.status = 'waiting';
    const hasReviewReject = rejectedReviewSteps.length > 0;
    thread.preview = hasReviewReject
      ? `⚠️ 独立审查验收未通过（CHANGES_REQUESTED），请确认修复意见或继续返工`
      : `${failedSteps.length} 个环节失败，可点击单步重试、切号或跳过`;
  } else if (unmergedWorktrees.length > 0) {
    if (!thread.completionSynthesized && !steps.some(s => s.kind === 'join') && steps.filter(s => s.kind !== 'followup').length > 1) {
      thread.completionSynthesized = true;
      const synth = buildDeterministicCompletionSummary(thread);
      if (synth) pushMsg(thread, thread.leaderId || thread.agentIds?.[0] || 'me', synth);
    }
    thread.status = 'waiting';
    thread.preview = `协同执行完毕，有 ${unmergedWorktrees.length} 个 Worktree 分支待审查合并`;
    if (steps.length > 0 && terminatedSteps.length === 0 && steps.every(s => isStepTerminalSatisfied(s.state))) {
      const fp = computeCollabCompletionFingerprint(thread);
      if (thread.lastCompletedFingerprint !== fp) {
        thread.terminalCycle = (Number(thread.terminalCycle) || 0) + 1;
        thread.lastCompletedFingerprint = fp;
        const payload = buildCollabCompletionPayload(thread, thread.terminalCycle);
        emitCompletedEvent = {
          type: 'collab_completed',
          threadId: thread.id,
          terminalCycle: thread.terminalCycle,
          completionKey: `collab:${thread.id}:c${thread.terminalCycle}`,
          outcome: 'ready_to_merge',
          title: thread.title,
          mode: thread.mode || 'dag',
          dir: thread.dir || '',
          origin: thread.warRoomMeta?.origin || 'hub',
          projectName: thread.warRoomMeta?.projectName || '',
          agentIds: Array.isArray(thread.agentIds) ? thread.agentIds : [],
          summary: payload.summary,
          steps: payload.steps,
          deliverables: payload.deliverables,
          unmergedWorktreeCount: unmergedWorktrees.length
        };
      }
    }
  } else {
    if (!thread.completionSynthesized && !steps.some(s => s.kind === 'join') && steps.filter(s => s.kind !== 'followup').length > 1) {
      thread.completionSynthesized = true;
      const synth = buildDeterministicCompletionSummary(thread);
      if (synth) pushMsg(thread, thread.leaderId || thread.agentIds?.[0] || 'me', synth);
    }
    thread.status = 'idle';
    thread.preview = terminatedSteps.length > 0
      ? '协同任务已结束（已完成工位结果已保留）'
      : '协同任务全部环节已完成';
    if (steps.length > 0 && terminatedSteps.length === 0 && steps.every(s => isStepTerminalSatisfied(s.state))) {
      const fp = computeCollabCompletionFingerprint(thread);
      if (thread.lastCompletedFingerprint !== fp) {
        thread.terminalCycle = (Number(thread.terminalCycle) || 0) + 1;
        thread.lastCompletedFingerprint = fp;
        const payload = buildCollabCompletionPayload(thread, thread.terminalCycle);
        emitCompletedEvent = {
          type: 'collab_completed',
          threadId: thread.id,
          terminalCycle: thread.terminalCycle,
          completionKey: `collab:${thread.id}:c${thread.terminalCycle}`,
          outcome: 'completed',
          title: thread.title,
          mode: thread.mode || 'dag',
          dir: thread.dir || '',
          origin: thread.warRoomMeta?.origin || 'hub',
          projectName: thread.warRoomMeta?.projectName || '',
          agentIds: Array.isArray(thread.agentIds) ? thread.agentIds : [],
          summary: payload.summary,
          steps: payload.steps,
          deliverables: payload.deliverables,
          unmergedWorktreeCount: 0
        };
      }
    }
  }
  syncLiveProgress(thread);
  syncTasksFile(thread);
  persistAndBroadcast();
  if (emitCompletedEvent) {
    broker.emit('change', emitCompletedEvent);
  }
}

function buildStepPrompt(thread, step, config) {
  const userGoal = thread.messages?.[0]?.text || thread.title;
  const rootDir = resolveDir(thread.dir);
  const workdir = step.worktree?.path || rootDir;
  const repoMemBlock = repoMemory.buildRepoMemoryPromptBlock(rootDir, { audience: 'owner_console' });
  const memPrefix = repoMemBlock ? `${repoMemBlock}\n\n` : '';

  if (step.kind === 'plan') {
    const memberDesc = (thread.agentIds || []).map(aid => {
      const a = getAgent(config, aid);
      const cat = (require('./agent-settings').BUILTIN_MODEL_CATALOGS || {})[aid];
      const modHint = (cat?.models || []).filter(m => !m.quotaWarn).slice(0, 3).map(m => m.id).join(' / ');
      return `- \`${aid}\`: ${a ? `${a.name} (${a.sub}, type=${a.type}${modHint ? `, 可选模型: ${modHint}` : ''})` : aid}`;
    }).join('\n');

    return memPrefix + [
      `你是本次多 Agent 协同任务的 Leader（统筹者）。工作目录：${workdir}`,
      `可用团队成员（支持同一 Agent 多开独立会话并行承担多个子任务，并按子任务选择最合适的模型）：`,
      memberDesc,
      ``,
      `总目标：`,
      userGoal,
      ``,
      `请先快速阅读项目结构，然后输出一个结构化的分工计划 JSON（用 \`\`\`json 代码块包裹，也可同时写入 .co_agents/PLAN.json）。`,
      `尽量把互相独立的子任务设为无依赖（dependsOn: []）以便系统多会话并行调度执行；同一个最适配的 Agent 可分配多个子任务并搭配不同专长模型。格式如下：`,
      '```json',
      '{',
      '  "summary": "整体架构与多会话分工思路",',
      '  "tasks": [',
      '    {',
      '      "id": "t1",',
      '      "title": "子任务简短标题",',
      '      "agentId": "成员ID（可从上方列表选取，允许同一成员多开会话接多个子任务）",',
      '      "modelOverride": "该成员下匹配本子任务的模型ID（可选）",',
      '      "role": "backend|frontend|parallel_module|research|test|review",',
      '      "dependsOn": [],',
      '      "readonly": false,',
      '      "freshSession": true,',
      '      "prompt": "给该独立会话的清晰、可执行具体指令与验收标准"',
      '    }',
      '  ]',
      '}',
      '```',
      `注意：子任务数量控制在 2~5 个，确保文件边界清晰不重叠；审查类子任务请设 readonly: true, freshSession: true。`
    ].join('\n');
  }

  if (step.kind === 'join') {
    const completedSummary = (thread.steps || [])
      .filter(s => s.id !== step.id && s.kind === 'worker')
      .map(s => {
        const diffInfo = s.worktree?.changedCount
          ? `（Worktree 分支 ${s.worktree.branch}，改动 ${s.worktree.changedCount} 个文件）`
          : '';
        const bodyDigest = s.offloadedArtifact
          ? `${(s.resultDigest || s.resultText || '无输出').slice(0, 700)}\n> 完整输出文件：\`${s.offloadedArtifact}\``
          : (s.resultText || '无输出').slice(0, 800);
        return `### ${s.title} [${s.label}] (${s.state}) ${diffInfo}\n${bodyDigest}`;
      }).join('\n\n');

    return memPrefix + [
      `你是本次协同任务的 Leader，所有成员的执行已结束（工作目录：${rootDir}）。`,
      `用户的原始目标：${userGoal}`,
      ``,
      `各成员产出记录：`,
      completedSummary,
      ``,
      `请直接给用户输出一份**清晰易读的最终任务总结**（不要堆砌原始日志，用简洁中文分段）：`,
      `### 1. 最终结论`,
      `（用 2~3 句话直接回答用户的核心问题或说明最终交付结果）`,
      `### 2. 各成员关键发现 / 产出`,
      `（每个成员 1~2 句话提炼要点；若某成员被审批阻塞或未完成也明确说明）`,
      `### 3. 遗留事项与下一步建议`,
      `（如有代码改动分支待合并、或需用户确认的事项，简明列出）`
    ].join('\n');
  }

  if (step.kind === 'review') {
    const targets = step.targetStepId
      ? [(thread.steps || []).find(s => s.id === step.targetStepId)].filter(Boolean)
      : (Array.isArray(step.dependsOn) && step.dependsOn.length
          ? (thread.steps || []).filter(s => step.dependsOn.includes(s.id))
          : (thread.steps || []).filter(s => s.id !== step.id && s.kind === 'worker'));
    const primaryTarget = targets[0] || null;
    const targetBlocks = targets.map(t => {
      const tPath = t.worktree?.path || rootDir;
      const cFiles = (t.worktree?.changedFiles || []).join(', ');
      const dStat = t.worktree?.diffStat || '';
      const vNote = t.worktree?.verification
        ? (t.worktree.verification.ok
            ? `静态/脚本验证预检：已通过（校验 ${t.worktree.verification.checkedFiles || 0} 个变更文件）`
            : `静态/脚本验证预检未通过：${t.worktree.verification.error}`)
        : '';
      return [
        `### 工位 ${t.label || t.title}（目录：${tPath}）`,
        cFiles ? `变更文件：${cFiles}` : '',
        dStat ? `Diff 统计：\n${dStat}` : '',
        vNote,
        `交付说明：\n${(t.resultDigest || t.resultText || '无').slice(0, 1100)}`
      ].filter(Boolean).join('\n');
    }).join('\n\n');

    return memPrefix + [
      `你是独立 Code Reviewer（第 ${step.round || 1}/${step.maxRounds || 2} 轮审查，当前运行在干净隔离的新会话中）。`,
      primaryTarget && targets.length === 1
        ? `请审查 ${primaryTarget.label || 'Builder'} 在目录 ${primaryTarget.worktree?.path || rootDir} 完成的工作。`
        : `请交叉审查以下 ${targets.length} 个前序并行工位完成的工作。`,
      ``,
      `原始任务目标：${userGoal}`,
      targetBlocks,
      ``,
      `请以零预设盲信的独立视角严格审查代码正确性、跨模块接口一致性、边界条件、安全与需求吻合度。`,
      `在回复末尾必须明确给出以下两种结论之一：`,
      `- 若通过：输出 \`APPROVED\` 并简述验证结论`,
      `- 若需打回修改：输出 \`CHANGES_REQUESTED\` 并逐条列出必须修复的具体问题清单`
    ].filter(Boolean).join('\n');
  }

  // One-shot in-place cross-agent handoff package (consumes handoffPrompt once on the fresh agent session)
  if (step.handoffPrompt) {
    const hp = step.handoffPrompt;
    delete step.handoffPrompt;
    return hp;
  }

  // Warm-session delta diet: when resuming an existing native session (`step.sessionId`),
  // avoid re-injecting static <repo_memory> + BRIEF.md headers to save interaction tokens & preserve 100% prefix cache hit!
  if (step.sessionId && step.steerNote && step.kind === 'worker') {
    return `【增量指令 / 修订要求】（请基于当前会话已有上下文直接执行，减少不必要重复读取）：\n${step.steerNote}`;
  }

  // Worker step (dag / parallel / review-build / serial)
  const collabGuide = step.readonly
    ? `当前工位为只读规划/分析模式（禁止修改业务代码）：请先按需阅读 .co_agents/BRIEF.md 与 .co_agents/HANDOFF.md；可调用 MCP \`update_checkpoint\` 打卡进展、调用 \`write_handoff\` 或写入 .co_agents/ 目录交接文档，若遇需人工拍板的分歧可调用 \`ask_decision_gate\`；**必须在最终回复正文中直接输出完整方案与核心结论**（严禁仅回复“执行完成”）。`
    : `请先按需阅读 .co_agents/BRIEF.md 与 .co_agents/HANDOFF.md；关键节点可调用 MCP \`update_checkpoint\` 打卡进展；发现值得长期沉淀的仓库坑点可调用 MCP \`remember_repo_fact\`；若遇需人工拍板的分歧请调用 MCP \`ask_decision_gate\` 挂起等待决策；完成后把精简交接摘要追加到 .co_agents/HANDOFF.md。`;
  const prefix = memPrefix + [
    `协同工作目录：${workdir}（任务 ID: ${thread.id}，当前步骤 ID: ${step.id}）`,
    step.worktree?.mode === 'worktree' ? `（已为你分配独立 Git Worktree 分支：${step.worktree.branch}，可放心并行修改代码）` : '',
    collabGuide
  ].filter(Boolean).join('\n');

  if (step.steerNote) {
    return `${prefix}\n\n【最新纠偏 / 审查修改意见】：\n${step.steerNote}\n\n原任务说明：\n${step.prompt || userGoal}`;
  }
  return `${prefix}\n\n你的任务指令：\n${step.prompt || userGoal}`;
}

function runStep({ thread, step, concurrentWrites, config, persistAndBroadcast }) {
  const agent = getAgent(config, step.agentId);
  if (!agent) {
    step.state = 'failed';
    step.error = `未找到 Agent: ${step.agentId}`;
    scheduleCollab({ thread, config, persistAndBroadcast });
    return;
  }

  // Provision git worktree for isolated parallel / review / conflict-guarded writes
  if (thread.useWorktree && !step.readonly && (concurrentWrites || step.forceWorktree) && !step.worktree) {
    const wt = worktreeMgr.createWorktree(resolveDir(thread.dir), {
      threadId: thread.id,
      taskId: step.id,
      agentId: agent.id
    });
    if (wt.ok) {
      step.worktree = {
        mode: 'worktree',
        repoRoot: wt.repoRoot,
        baseBranch: wt.baseBranch,
        branch: wt.branch,
        path: wt.path,
        hasChanges: false,
        changedFiles: [],
        changedCount: 0,
        diffStat: '',
        merged: false,
        discarded: false
      };
    } else {
      step.worktreeNote = wt.reason;
    }
  }

  step.state = 'active';
  step.attempts = (step.attempts || 0) + 1;
  step.rateLimited = false;
  step.startedAt = new Date().toISOString();
  step.error = null;
  step.checkpoint = {
    status: 'in-progress',
    comment: `第 ${step.attempts} 次执行中…`,
    updatedAt: new Date().toISOString()
  };
  thread.status = 'running';
  const activeLabels = (thread.steps || []).filter(s => s.state === 'active').map(s => s.label);
  thread.preview = activeLabels.length > 1
    ? `并行执行中（${activeLabels.length} 个）：${activeLabels.join(' + ')}`
    : `${step.label} 正在执行...`;
  syncLiveProgress(thread);
  syncTasksFile(thread);
  persistAndBroadcast();
  broker.emit('change', {
    type: 'collab_step_update',
    threadId: thread.id,
    stepId: step.id,
    stepLabel: step.label,
    stepTitle: step.title,
    agentId: agent.id,
    state: 'active',
    attempt: step.attempts
  });

  // Session Continuity vs Clean Fresh-Session Isolation Rule:
  // - Same-stage parallel steps & ALL `review` steps NEVER inherit another step's sessionId (clean context, zero anchoring bias).
  // - A staged continuation worker with `reuseWarmSession === true` (same agent, same workdir, same model) may warm-resume its completed dependency's session!
  let effectiveResumeId = step.sessionId || null;
  if (!effectiveResumeId && step.reuseWarmSession && step.kind === 'worker' && !step.freshSession && !step.worktree) {
    const depSet = new Set(Array.isArray(step.dependsOn) ? step.dependsOn : []);
    const warmDep = [...(thread.steps || [])].reverse().find(s =>
      depSet.has(s.id)
      && s.agentId === agent.id
      && s.kind === 'worker'
      && s.state === 'done'
      && s.sessionId
      && !s.worktree
      && (s.modelOverride || '') === (step.modelOverride || '')
    );
    if (warmDep?.sessionId) {
      effectiveResumeId = warmDep.sessionId;
      step.sessionId = warmDep.sessionId;
    }
  }

  const prompt = buildStepPrompt(thread, step, config);
  const execCwd = step.worktree?.path || resolveDir(thread.dir);
  const handleKey = `${thread.id}:${step.id}`;
  const effStepApproval = step.approvalLevel || (step.readonly ? 'readonly' : '');
  const stepThreadContext = {
    audience: 'owner_console',
    callerRole: 'owner',
    agentId: agent.id,
    parentThreadId: thread.id,
    stepId: step.id,
    ...(effStepApproval ? { approvalLevel: effStepApproval } : {})
  };
  const recordStepSessionId = sid => {
    const cleanSid = String(sid || '').trim();
    if (!cleanSid || /^(?:dsh-)?pending-\d+$/i.test(cleanSid)) return false;
    const changed = step.sessionId !== cleanSid || !Array.isArray(step.allSessionIds) || !step.allSessionIds.includes(cleanSid);
    step.sessionId = cleanSid;
    if (!Array.isArray(step.allSessionIds)) step.allSessionIds = [];
    if (!step.allSessionIds.includes(cleanSid)) step.allSessionIds.push(cleanSid);
    broker.setThreadContext(`${agent.id}:${cleanSid}`, stepThreadContext);
    return changed;
  };

  // A retry may already own the same (thread, step) when the old run calls back.
  // Some connectors report their session synchronously, before executeAgent returns.
  let handle;
  const isCurrentRun = () => !handle || ACTIVE_HANDLES.get(handleKey) === handle;
  handle = runner.executeAgent(agent, {
    prompt,
    cwd: execCwd,
    title: `${thread.title} · ${step.title || step.label}`,
    resumeId: effectiveResumeId,
    modelOverride: step.modelOverride || '',
    approvalLevel: effStepApproval,
    threadContext: stepThreadContext,
    recordLedger: false,
    ledgerThreadId: thread.id,
    ledgerStepId: step.id,
    onSessionId: sid => {
      if (isCurrentRun() && recordStepSessionId(sid)) {
        syncTasksFile(thread);
        persistAndBroadcast();
      }
    },
    onProgress: snippet => {
      if (!isCurrentRun()) return;
      step.progress = snippet;
      thread.preview = `${step.label}: ${snippet.slice(0, 56)}`;
      syncLiveProgress(thread);
      persistAndBroadcast();
    }
  });

  ACTIVE_HANDLES.set(handleKey, handle);

  handle.promise.then(res => {
    if (!isCurrentRun()) return;
    ACTIVE_HANDLES.delete(handleKey);
    if (thread.cancelled || step.state === 'abandoned') return;
    if (res?.sessionId) recordStepSessionId(res.sessionId);

    step.finishedAt = new Date().toISOString();

    // Collect git diff stats, pre-merge verification gate & dry-run conflict check if inside a worktree
    let changedFilesCount = null;
    let diffFingerprint = '';
    if (step.worktree?.mode === 'worktree') {
      const summary = worktreeMgr.getWorktreeSummary(step.worktree.path, step.worktree.baseBranch);
      Object.assign(step.worktree, summary);
      changedFilesCount = summary.changedCount || 0;
      diffFingerprint = tokenEconomy.computeDiffFingerprint(summary.diffStat, summary.changedFiles);
      if (summary.hasChanges) {
        step.worktree.verification = worktreeMgr.verifyWorktreeBeforeMerge(step.worktree.path, {
          baseBranch: step.worktree.baseBranch
        });
      }
    }

    // Record step & mission token usage into persistent SOTA-first FinOps ledger
    const coreTaskText = step.prompt || thread.messages?.[0]?.text || thread.title || '';
    const orchestrationOverheadTokens = step.kind === 'worker'
      ? Math.max(0, tokenEconomy.estimateTokensFromText(prompt) - tokenEconomy.estimateTokensFromText(coreTaskText))
      : 0;
    const ledgerRes = tokenEconomy.recordTurnUsage({
      threadId: thread.id,
      stepId: step.id,
      stepKind: step.kind || 'worker',
      round: step.round || step.attempts || 1,
      orchestrationOverheadTokens,
      agentId: agent.id,
      tier: agent.tier || '',
      model: step.modelOverride || agent.defaultModel || '',
      difficulty: thread.warRoomMeta?.difficulty || '',
      usage: res.usage,
      fallbackTexts: {
        prompt,
        text: res.text || '',
        thinking: res.thinking || '',
        tools: res.tools || []
      },
      changedFilesCount,
      diffFingerprint
    }, { ledgerPath: config?.tokenLedgerPath });

    if (ledgerRes.ok) {
      step.tokenUsage = ledgerRes.usage;
      thread.tokenUsage = ledgerRes.threadUsage;
    }

    // If the worker opened a pending Decision Gate during execution, keep step blocked instead of marking done
    if (step.state === 'blocked' && step.decisionGate?.status === 'pending') {
      syncTasksFile(thread);
      persistAndBroadcast();
      scheduleCollab({ thread, config, persistAndBroadcast });
      return;
    }

    if (!res.ok) {
      const timedOut = res.code === 124 || Boolean(res.timedOut);
      const isNonSotaWorker = step.kind !== 'followup'
        && !step.readonly
        && getSeatTier(step, config) !== 'T1';
      const errText = String(res.error || '');
      const userInterrupted = !timedOut && (
        Boolean(res.cancelled)
        || /已取消|被新指令中断|user_terminated|cancelled|aborted/i.test(errText)
      );
      if (timedOut && (step.attempts || 1) < 2 && step.kind !== 'followup') {
        step.state = 'pending';
        step.error = null;
        step.steerNote = '前序执行因长时间无新响应触发超时保护，已保留原会话与工作区现场，请接着未完成部分继续执行并输出最终结果。';
        step.checkpoint = {
          status: 'in-progress',
          comment: '响应超时自动从会话断点续跑（第 2 次尝试）…',
          updatedAt: new Date().toISOString()
        };
        pushMsg(thread, 'me', `⏱️ 工位「${step.title || step.label}」响应超时，已自动从原会话断点续跑一次。`, {
          stepId: step.id,
          systemKind: 'auto_retry'
        });
        syncTasksFile(thread);
        persistAndBroadcast();
        broker.emit('change', {
          type: 'collab_step_update',
          subType: 'timeout_auto_retry',
          threadId: thread.id,
          stepId: step.id,
          stepLabel: step.label,
          stepTitle: step.title,
          agentId: agent.id,
          state: 'pending',
          attempt: step.attempts
        });
        scheduleCollab({ thread, config, persistAndBroadcast });
        return;
      }
      const blockedByEnvOrQuota = Boolean(res.rateLimited)
        || /sandbox|read-only|permission denied|blocked|not allowed/i.test(errText);
      if (!userInterrupted && isNonSotaWorker && !step.autoEscalatedToSota && (blockedByEnvOrQuota || (step.attempts || 1) >= 2)) {
        const escalated = autoEscalateStepToSota({
          thread,
          step,
          reason: `${agentDisplayName(config, agent.id)} 执行受阻（${errText.slice(0, 96) || `exit ${res.code}`}），自动切换主力 SOTA 兜底保质交付`,
          config
        });
        if (escalated) {
          syncTasksFile(thread);
          persistAndBroadcast();
          scheduleCollab({ thread, config, persistAndBroadcast });
          return;
        }
      }

      step.state = 'failed';
      step.rateLimited = Boolean(res.rateLimited);
      step.resetsAt = res.resetsAt || null;
      step.stopVerified = res.stopVerified !== false;
      step.error = res.error || `执行失败 (exit ${res.code})`;
      if ((step.attempts || 1) >= MAX_START_ATTEMPTS) {
        step.circuitBroken = true;
      }
      const breakerNote = step.circuitBroken
        ? `\n\n⛔ 已连续失败 ${step.attempts} 次触发熔断器（Circuit Breaker），已停止自动重试。请排查原因后点击「重置并重试」或「切换 Agent」。`
        : '';
      const quotaNote = step.rateLimited
        ? `\n\n⚠️ 检测到额度/限流触发，建议一键切换至备用账号或等待重置。`
        : '';
      const livenessNote = !step.stopVerified
        ? `\n\n⚠️ 原进程退出状态无法完全证实（unverifiable liveness），如需放弃归属请使用「围栏放弃 (Abandon)」。`
        : '';
      step.checkpoint = {
        status: 'blocked',
        comment: `执行失败：${String(step.error).slice(0, 100)}`,
        updatedAt: new Date().toISOString()
      };
      pushMsg(thread, agent.id, `【${step.title || step.label} 失败】\n${step.error}${quotaNote}${breakerNote}${livenessNote}`, { stepId: step.id });
      syncTasksFile(thread);
      persistAndBroadcast();
      broker.emit('change', {
        type: 'collab_step_update',
        threadId: thread.id,
        stepId: step.id,
        stepLabel: step.label,
        stepTitle: step.title,
        agentId: agent.id,
        state: 'failed',
        circuitBroken: Boolean(step.circuitBroken),
        attempt: step.attempts,
        error: String(step.error || '').slice(0, 600)
      });
      scheduleCollab({ thread, config, persistAndBroadcast });
      return;
    }

    const rawOutText = String(res.text || '').trim();
    const stepStartedMs = Date.parse(step.startedAt || '') || 0;
    const emptyOrPlaceholder = isPlaceholderCompletionText(rawOutText);
    const hasCodeDiff = Boolean(step.worktree?.hasChanges);
    const hasCoDeliverable = emptyOrPlaceholder ? hasFreshCoAgentsDeliverable(thread.dir, stepStartedMs) : true;
    const requiresSubstantiveOutput = step.kind === 'plan' || step.kind === 'review' || step.role === 'plan' || Boolean(step.readonly);

    if (emptyOrPlaceholder && !hasCodeDiff && !hasCoDeliverable && requiresSubstantiveOutput) {
      if ((step.attempts || 1) < 2) {
        step.state = 'pending';
        step.steerNote = '上一次执行未产出任何有效正文方案或 .co_agents/ 交接文档（可能因工具调用中断提前结束）。请直接读取所需文件，并在最终回复正文中完整输出你的方案或审查结论（切勿仅回复“执行完成”）。';
        step.checkpoint = {
          status: 'in-progress',
          comment: '首次输出为空，自动重试补齐有效交付内容…',
          updatedAt: new Date().toISOString()
        };
        syncTasksFile(thread);
        persistAndBroadcast();
        scheduleCollab({ thread, config, persistAndBroadcast });
        return;
      }
      step.state = 'failed';
      step.error = '工位未产出有效方案或审查结论（输出为空且无交接产物），已拦截下游盲目放行';
      if ((step.attempts || 1) >= MAX_START_ATTEMPTS) {
        step.circuitBroken = true;
      }
      step.checkpoint = {
        status: 'blocked',
        comment: `未产出有效交付：${step.error.slice(0, 80)}`,
        updatedAt: new Date().toISOString()
      };
      pushMsg(thread, agent.id, `【${step.title || step.label} 未通过交付门禁】\n${step.error}`, { stepId: step.id });
      syncTasksFile(thread);
      persistAndBroadcast();
      broker.emit('change', {
        type: 'collab_step_update',
        threadId: thread.id,
        stepId: step.id,
        stepLabel: step.label,
        stepTitle: step.title,
        agentId: agent.id,
        state: 'failed',
        circuitBroken: Boolean(step.circuitBroken),
        attempt: step.attempts,
        error: step.error
      });
      scheduleCollab({ thread, config, persistAndBroadcast });
      return;
    }

    const outText = rawOutText || '执行完成。';
    step.resultText = outText;
    if (res.thinking) step.thinking = String(res.thinking).slice(0, 2500);
    if (Array.isArray(res.tools) && res.tools.length) step.tools = res.tools.slice(0, 20);
    step.circuitBroken = false;

    const verifyBadge = step.worktree?.verification
      ? (step.worktree.verification.ok ? ' · ✓ 语法校验通过' : ' · ⚠️ 语法校验存在问题')
      : '';
    const diffBanner = step.worktree?.changedCount
      ? `\n\n> Worktree 分支 \`${step.worktree.branch}\`：改动 ${step.worktree.changedCount} 个文件（${step.worktree.changedFiles.slice(0, 6).join(', ')}）${verifyBadge}`
      : '';
    const displayBody = step.kind === 'join'
      ? `📋 **最终任务总结**\n\n${outText}`
      : `【${step.title || step.label}】\n${outText}${diffBanner}`;
    pushMsg(thread, agent.id, displayBody, {
      stepId: step.id,
      thinking: res.thinking,
      tools: res.tools
    });
    const offRes = appendHandoff(thread.dir, step.label, outText, diffBanner, step.id);
    if (offRes?.offloaded) {
      step.offloadedArtifact = offRes.relativePath;
      step.resultDigest = offRes.inlineText;
    }

    // Mode-specific post-step transitions (with explicit before/after orchestration revision audit!)
    if (step.kind === 'review') {
      const verdict = parseReviewVerdict(thread.dir, outText, { sinceMs: stepStartedMs });
      step.verdict = verdict.verdict;
      const targetBuilders = resolveReviewTargetSteps(thread, step);
      const primaryBuilder = targetBuilders[0] || null;

      if (verdict.approved) {
        step.reviewRejected = false;
        step.error = null;
        step.state = 'done';
        step.checkpoint = {
          status: 'completed',
          comment: `审查验收通过 (${verdict.verdict || 'APPROVED'})`,
          updatedAt: new Date().toISOString()
        };

        // Post-repair Sleep-Time Consolidation: if review passed on round >= 2, record verified repair lesson
        const steeredBuilder = targetBuilders.find(b => b?.steerNote);
        if ((step.round || 1) >= 2 && steeredBuilder?.steerNote) {
          const firstIssueLine = String(steeredBuilder.steerNote)
            .split(/\r?\n/)
            .map(l => l.trim())
            .find(l => l && !l.startsWith('Code Review（') && l.length >= 12);
          if (firstIssueLine) {
            repoMemory.recordRepairCandidate(resolveDir(thread.dir), {
              threadId: thread.id,
              agentId: step.agentId,
              lesson: `Code Review 修复沉淀：${firstIssueLine}`
            });
          }
        }

        if (thread.requireLlmJoin && !(thread.steps || []).some(s => s.kind === 'join')) {
          thread.steps.push({
            id: 'join',
            kind: 'join',
            stage: 2,
            agentId: thread.leaderId,
            label: `最终总结 · ${agentDisplayName(config, thread.leaderId)}`,
            title: 'Leader 最终任务总结',
            dependsOn: [step.id],
            readonly: true,
            state: 'pending'
          });
        }

        broker.emit('change', {
          type: 'collab_step_update',
          threadId: thread.id,
          stepId: step.id,
          stepLabel: step.label,
          stepTitle: step.title,
          agentId: agent.id,
          state: 'done',
          verdict: step.verdict,
          attempt: step.attempts,
          changedCount: 0,
          summary: String(outText || '').slice(0, 1200)
        });
      } else {
        const currentRound = step.round || 1;
        const maxRounds = step.maxRounds || thread.maxReviewRounds || 3;
        const reviewFixNote = `Code Review（第 ${currentRound} 轮）验收未通过，请对照你的职责边界逐条修复以下问题并自测验证：\n${verdict.comments}`;
        let reworkScheduled = false;
        let pausedByStagnation = false;

        const resetForNextRound = (nextRound, extraStepDiffs = []) => {
          const beforeSnap = summarizeStepsOrchestration(thread.steps, config);
          const stepDiffs = [...extraStepDiffs];
          for (const b of targetBuilders) {
            const prevState = b.state;
            b.round = nextRound;
            b.state = 'pending';
            b.error = null;
            b.pauseReason = null;
            b.circuitBroken = false;
            b.rateLimited = false;
            b.steerNote = reviewFixNote;
            b.checkpoint = {
              status: 'in-progress',
              comment: `收到第 ${currentRound} 轮审查打回意见，进入 R${nextRound} 修复`,
              updatedAt: new Date().toISOString()
            };
            stepDiffs.push({
              stepId: b.id,
              title: b.title || b.id,
              before: `${agentDisplayName(config, b.agentId)} [${STEP_STATE_CN[prevState] || prevState}]`,
              after: `${agentDisplayName(config, b.agentId)} [R${nextRound} 打回修复]`
            });
          }
          step.round = nextRound;
          step.state = 'pending';
          step.verdict = null;
          step.reviewRejected = false;
          step.error = null;
          step.circuitBroken = false;
          step.pauseReason = null;
          step.checkpoint = {
            status: 'in-review',
            comment: `第 ${currentRound} 轮审查未通过 (CHANGES_REQUESTED)，等待上游修复后 R${nextRound} 复审`,
            updatedAt: new Date().toISOString()
          };
          thread.cancelled = false;
          thread.status = 'running';
          thread.convergence = 'active';
          thread.preview = `🔄 审查打回修复中（R${nextRound}/${Math.max(maxRounds, nextRound)}）：${targetBuilders.map(b => b.title || b.id).join('、')}`;
          assignSeatOrdinalsAndLabels(thread.steps, config);
          recordOrchestrationRevision(thread, {
            triggerStatus: `第 ${currentRound} 轮审查未通过 (CHANGES_REQUESTED)`,
            action: 'review_rework',
            title: `审查打回进入 R${nextRound} 修复并自动复审`,
            beforeSummary: beforeSnap,
            afterSummary: summarizeStepsOrchestration(thread.steps, config),
            reason: `将审查问题清单回传上游工位（${targetBuilders.map(b => b.title || b.id).join('、')}）原地修复并自动触发 R${nextRound} 复审`,
            stepDiffs
          });
        };

        if (targetBuilders.length > 0) {
          const econGuard = primaryBuilder
            ? tokenEconomy.evaluateEconomyGuard({
                thread,
                step: primaryBuilder,
                checkReviewPingPong: true,
                config,
                ledgerPath: config?.tokenLedgerPath
              })
            : { tripped: false };
          const isStagnated = Boolean(econGuard.tripped && econGuard.kind === 'zero_progress_stagnation');
          const nonSotaBuilders = targetBuilders.filter(b => getSeatTier(b, config) !== 'T1' && !b.autoEscalatedToSota);

          if (currentRound < maxRounds) {
            if (isStagnated) {
              let escalatedAny = false;
              for (const nb of nonSotaBuilders) {
                if (autoEscalateStepToSota({
                  thread,
                  step: nb,
                  reason: '管饱模型连续修订无有效代码进展，自动升舱主力 SOTA 逐条修复审查问题',
                  steerNote: reviewFixNote,
                  config
                })) {
                  escalatedAny = true;
                }
              }
              if (escalatedAny) {
                const nextRound = currentRound + 1;
                resetForNextRound(nextRound);
                reworkScheduled = true;
              } else if (primaryBuilder) {
                pausedByStagnation = true;
                thread.economyAlert = econGuard;
                primaryBuilder.state = 'paused';
                primaryBuilder.pauseReason = 'zero_progress_stagnation';
                primaryBuilder.checkpoint = {
                  status: 'blocked',
                  comment: '连续多轮零改动防卡死暂停',
                  updatedAt: new Date().toISOString()
                };
                pushMsg(thread, 'me', `🛑 ${econGuard.message}`);
                broker.emit('change', {
                  type: 'economy_guard_tripped',
                  threadId: thread.id,
                  stepId: primaryBuilder.id,
                  kind: econGuard.kind,
                  detail: econGuard.message
                });
              }
            } else {
              const nextRound = currentRound + 1;
              resetForNextRound(nextRound);
              pushMsg(thread, 'me', `🔄 触发自动打回修复（第 ${nextRound}/${maxRounds} 轮）：已更新编排状态，将审查修改意见回传给 ${targetBuilders.map(b => b.label).join('、')} 原地修复并继续执行。`);
              reworkScheduled = true;
            }
          } else if (nonSotaBuilders.length > 0) {
            let escalatedAny = false;
            for (const nb of nonSotaBuilders) {
              if (autoEscalateStepToSota({
                thread,
                step: nb,
                reason: `管饱工位经 ${currentRound} 轮审查仍存在未闭合问题，自动升舱主力 SOTA 兜底修复并复审`,
                steerNote: reviewFixNote,
                config
              })) {
                escalatedAny = true;
              }
            }
            if (escalatedAny) {
              const nextRound = currentRound + 1;
              step.maxRounds = nextRound;
              resetForNextRound(nextRound);
              reworkScheduled = true;
            }
          }
        }

        if (reworkScheduled) {
          broker.emit('change', {
            type: 'collab_step_update',
            threadId: thread.id,
            stepId: step.id,
            stepLabel: step.label,
            stepTitle: step.title,
            agentId: agent.id,
            state: 'pending',
            verdict: step.verdict,
            attempt: step.attempts,
            summary: `第 ${currentRound} 轮审查未通过，已打回上游修复`
          });
        } else {
          // Never mark an unapproved review as `done`! Block downstream & hold thread in waiting state.
          step.state = 'failed';
          step.reviewRejected = true;
          step.error = pausedByStagnation
            ? '独立审查未通过且上游连续零改动触发防空转保护，请人工确认或转交处理'
            : `独立审查验收未通过（${verdict.verdict || 'CHANGES_REQUESTED'}），需修复问题后重新复审`;
          step.checkpoint = {
            status: 'blocked',
            comment: `验收未通过（${verdict.verdict || 'CHANGES_REQUESTED'}），待修复后复审`,
            updatedAt: new Date().toISOString()
          };
          broker.emit('change', {
            type: 'collab_step_update',
            threadId: thread.id,
            stepId: step.id,
            stepLabel: step.label,
            stepTitle: step.title,
            agentId: agent.id,
            state: 'failed',
            verdict: step.verdict,
            reviewRejected: true,
            attempt: step.attempts,
            error: step.error,
            summary: String(outText || '').slice(0, 1200)
          });
        }
      }

      syncTasksFile(thread);
      persistAndBroadcast();
      scheduleCollab({ thread, config, persistAndBroadcast });
      return;
    }

    step.state = 'done';
    step.checkpoint = {
      status: step.worktree?.hasChanges ? 'in-review' : 'completed',
      comment: step.worktree?.changedCount
        ? `完成并修改 ${step.worktree.changedCount} 个文件，待审查合并`
        : '执行完成',
      updatedAt: new Date().toISOString()
    };

    if (step.kind === 'plan') {
      const beforeSnap = summarizeStepsOrchestration(thread.steps, config);
      const planTasks = parseLeaderPlan(thread.dir, outText, thread.agentIds, thread.leaderId);
      if (planTasks && planTasks.length) {
        const workerSteps = planTasks.map(t => {
          const rawRole = String(t.role || '').trim().toLowerCase();
          const isRev = rawRole === 'review';
          const isPlanRole = rawRole === 'plan';
          return {
            id: t.id,
            kind: isRev ? 'review' : 'worker',
            stage: isPlanRole ? 0 : (isRev ? 2 : 1),
            agentId: t.agentId,
            modelOverride: t.modelOverride || '',
            approvalLevel: isRev || t.readonly ? 'readonly' : '',
            label: `${t.title} · ${agentDisplayName(config, t.agentId)}`,
            title: t.title,
            role: t.role,
            prompt: t.prompt,
            dependsOn: t.dependsOn,
            readonly: Boolean(t.readonly || isRev),
            freshSession: isRev ? true : (t.freshSession !== false),
            ...(isRev ? { round: 1, maxRounds: thread.maxReviewRounds || 2 } : {}),
            state: 'pending'
          };
        });
        if (thread.skipAutoJoin !== false && !thread.requireLlmJoin) {
          thread.steps.push(...workerSteps);
        } else {
          const joinStep = {
            id: 'join',
            kind: 'join',
            stage: 2,
            agentId: thread.leaderId,
            label: `最终总结 · ${agentDisplayName(config, thread.leaderId)}`,
            title: 'Leader 最终任务总结',
            dependsOn: workerSteps.map(s => s.id),
            readonly: true,
            state: 'pending'
          };
          thread.steps.push(...workerSteps, joinStep);
        }
        sanitizeDagDependencies(thread.steps);
        assignSeatOrdinalsAndLabels(thread.steps, config);
        recordOrchestrationRevision(thread, {
          triggerStatus: 'Leader 拆解完成 (done)',
          action: 'plan_expand',
          title: `按拆解结果展开 ${workerSteps.length} 个执行工位`,
          beforeSummary: beforeSnap,
          afterSummary: summarizeStepsOrchestration(thread.steps, config),
          reason: `依据 Leader 调研结果动态生成子任务拓扑${thread.skipAutoJoin !== false ? '（已启用零 Token 自动汇总以节省 SOTA 轮次）' : ''}`
        });
      } else {
        const others = (thread.agentIds || []).filter(aid => aid !== thread.leaderId);
        const fallbackWorkers = (others.length ? others : [thread.leaderId]).map((aid, idx) => ({
          id: `w${idx + 1}`,
          kind: 'worker',
          stage: 1,
          agentId: aid,
          label: agentDisplayName(config, aid),
          title: `协同执行 · ${agentDisplayName(config, aid)}`,
          prompt: `请结合 Leader 的分析与 .co_agents/HANDOFF.md 完成你的部分：\n${thread.messages?.[0]?.rawText || thread.messages?.[0]?.text || thread.title}`,
          dependsOn: [],
          readonly: false,
          state: 'pending'
        }));
        thread.steps.push(...fallbackWorkers);
        sanitizeDagDependencies(thread.steps);
        recordOrchestrationRevision(thread, {
          triggerStatus: 'Leader 拆解完成 (兜底并行)',
          action: 'plan_expand_fallback',
          title: `展开 ${fallbackWorkers.length} 个并行执行工位`,
          beforeSummary: beforeSnap,
          afterSummary: summarizeStepsOrchestration(thread.steps, config),
          reason: 'Leader 未输出结构化 JSON，自动按参战成员并行展开并启用零 Token 汇总'
        });
      }
    }

    broker.emit('change', {
      type: 'collab_step_update',
      threadId: thread.id,
      stepId: step.id,
      stepLabel: step.label,
      stepTitle: step.title,
      agentId: agent.id,
      state: 'done',
      attempt: step.attempts,
      changedCount: step.worktree?.changedCount || 0,
      summary: String(outText || '').slice(0, 1200)
    });

    syncTasksFile(thread);
    persistAndBroadcast();
    scheduleCollab({ thread, config, persistAndBroadcast });
  });
}

/**
 * Handle follow-up message in a collab thread:
 * - Supports step-targeted follow-ups & steering (`targetStepId`, `@t1`, `@CC#2`, `@claude-code#2`) when an agent runs multiple sessions!
 * - Supports `@Agent1 @Agent2` multi-mention parallel dispatch
 * - Supports mid-flight Steering if the targeted workstation is currently running
 */
function resolveCollabMessageTargetSteps(thread, text, targetStepId, config) {
  const coreSteps = (thread.steps || []).filter(s => s && s.kind !== 'followup');
  if (!coreSteps.length) return [];

  // 1. Explicit UI-selected step target (when user didn't explicitly @mention a different agent/seat)
  const lowerText = String(text || '').toLowerCase();
  const hasAtSign = /@[a-zA-Z0-9_\u4e00-\u9fa5#-]+/.test(lowerText);
  if (targetStepId && !hasAtSign) {
    const hit = coreSteps.find(s => s.id === targetStepId);
    if (hit) return [hit];
  }

  // 2. `@all` / `@所有人` -> target all active steps, or one latest session per distinct step/seat
  if (/@(all|所有人|全部)(?=\s|$|[，。,.!！？:：])/i.test(text)) {
    const activeOnes = coreSteps.filter(s => s.state === 'active');
    return activeOnes.length ? activeOnes : coreSteps;
  }

  const matchedSteps = [];
  const addStep = st => {
    if (st && !matchedSteps.some(x => x.id === st.id)) matchedSteps.push(st);
  };

  // 3. Exact seat/step mentions: `@t2`, `@CC#2`, `@claude-code#2`, `@Claude Code#1`
  for (const s of coreSteps) {
    const stepTokens = [s.id, s.seatAlias].filter(Boolean).map(x => String(x).toLowerCase());
    if (s.seatOrdinal) {
      const a = getAgent(config, s.agentId);
      const baseAliases = [a?.name, a?.id, a?.avatar, a?.sub, agentShortTag(config, s.agentId)]
        .filter(Boolean)
        .map(x => String(x).toLowerCase());
      if (s.agentId === 'antigravity') baseAliases.push('agy', 'ag');
      if (s.agentId === 'codex-worker') baseAliases.push('codexworker', 'cw', 'tc');
      if (s.agentId === 'claude-code') baseAliases.push('claude', 'claudecode', 'cc');
      if (s.agentId === 'dsh') baseAliases.push('deepseek', 'ds');
      for (const ba of baseAliases) {
        stepTokens.push(`${ba}#${s.seatOrdinal}`, `${ba}-${s.seatOrdinal}`);
      }
    }
    for (const tok of stepTokens) {
      const escaped = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`(?:^|\\s)@${escaped}(?=\\s|$|[，。,.!！？:：])`, 'i').test(lowerText)) {
        addStep(s);
        break;
      }
    }
  }
  if (matchedSteps.length > 0) return matchedSteps;

  // 4. Agent-level `@Agent` mention -> disambiguate among same-agent multi-session seats via UI targetStepId or title keyword
  const mentionedAgentIds = [];
  for (const aid of thread.agentIds || []) {
    const a = getAgent(config, aid);
    if (!a) continue;
    const aliases = [a.name, a.id, a.avatar, a.sub]
      .filter(Boolean)
      .map(x => String(x).toLowerCase());
    if (aid === 'antigravity') aliases.push('agy');
    if (aid === 'codex-worker') aliases.push('codexworker', 'cw');
    if (aid === 'claude-code') aliases.push('claude', 'claudecode', 'cc');
    if (aid === 'dsh') aliases.push('deepseek');
    const hit = aliases.some(alias => {
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`@${escaped}(?=\\s|$|[，。,.!！？:：])`, 'i').test(lowerText);
    });
    if (hit && !mentionedAgentIds.includes(aid)) mentionedAgentIds.push(aid);
  }

  const pickBestSeatForAgent = aid => {
    const candidates = coreSteps.filter(s => s.agentId === aid);
    if (!candidates.length) return null;
    if (candidates.length === 1) return candidates[0];
    if (targetStepId) {
      const uiHit = candidates.find(s => s.id === targetStepId);
      if (uiHit) return uiHit;
    }
    // Match seat title keywords in message text
    const titleHit = candidates.find(s => {
      const cleanTitle = String(s.title || '').trim().toLowerCase();
      return cleanTitle.length >= 2 && lowerText.includes(cleanTitle);
    });
    if (titleHit) return titleHit;
    const activeHit = candidates.find(s => s.state === 'active');
    if (activeHit) return activeHit;
    return [...candidates].reverse().find(s => s.sessionId) || candidates[candidates.length - 1];
  };

  if (mentionedAgentIds.length > 0) {
    for (const aid of mentionedAgentIds) {
      addStep(pickBestSeatForAgent(aid));
    }
    if (matchedSteps.length > 0) return matchedSteps;
  }

  // 5. Default fallback: UI selected step, currently active step, or leader/primary seat
  if (targetStepId) {
    const uiStep = coreSteps.find(s => s.id === targetStepId);
    if (uiStep) return [uiStep];
  }
  const singleActive = coreSteps.filter(s => s.state === 'active');
  if (singleActive.length === 1) return singleActive;
  const fallbackAid = thread.leaderId || thread.agentIds?.[0];
  const fbSeat = pickBestSeatForAgent(fallbackAid) || coreSteps[0];
  return fbSeat ? [fbSeat] : [];
}

function handleCollabMessage({ thread, text, rawText = '', rawPassthrough = false, targetStepId = '', attachments = [], config, persistAndBroadcast }) {
  pushMsg(thread, 'me', text, {
    attachments,
    ...(rawText && rawText !== text ? { rawText } : {})
  });

  const targetSteps = resolveCollabMessageTargetSteps(thread, text, targetStepId, config);
  if (!targetSteps.length) {
    const fallbackAid = thread.leaderId || thread.agentIds?.[0] || 'claude-code';
    targetSteps.push({
      id: '__adhoc__',
      agentId: fallbackAid,
      label: agentDisplayName(config, fallbackAid),
      modelOverride: '',
      sessionId: null,
      state: 'idle'
    });
  }

  thread.status = 'running';
  thread.preview = targetSteps.length > 1
    ? `并行追问 ${targetSteps.length} 个会话工位...`
    : `${targetSteps[0].label || agentDisplayName(config, targetSteps[0].agentId)} 正在处理追问...`;
  persistAndBroadcast();

  for (const targetStep of targetSteps) {
    const targetId = targetStep.agentId;
    // Check if THIS SPECIFIC workstation session is currently active -> Mid-flight Steering on that exact session!
    if (targetStep.id !== '__adhoc__' && targetStep.state === 'active') {
      const handleKey = `${thread.id}:${targetStep.id}`;
      const existing = ACTIVE_HANDLES.get(handleKey);
      if (existing) {
        ACTIVE_HANDLES.delete(handleKey);
        existing.cancel();
      }
      targetStep.steerNote = text;
      targetStep.state = 'pending';
      pushMsg(thread, 'me', `⚡ 已向工位「${targetStep.label}」发送定向中途纠偏（Steering），该会话正带着新指令继续执行。`, { stepId: targetStep.id });
      scheduleCollab({ thread, config, persistAndBroadcast });
      continue;
    }

    // Otherwise create an ad-hoc follow-up step bound to THAT specific workstation's sessionId, worktree & modelOverride!
    const latestFollowForSeat = targetStep.id !== '__adhoc__'
      ? [...(thread.steps || [])].reverse().find(s => s.kind === 'followup' && s.parentStepId === targetStep.id && s.sessionId)
      : null;
    const resumeSessionId = latestFollowForSeat?.sessionId
      || targetStep.sessionId
      || ([...(thread.steps || [])].reverse().find(s => s.agentId === targetId && s.sessionId)?.sessionId)
      || null;
    const seatSuffix = targetStep.seatOrdinal ? ` #${targetStep.seatOrdinal}` : '';
    const followWorkdir = targetStep.worktree?.path || thread.dir;
    const followStep = {
      id: `f-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      kind: 'followup',
      parentStepId: targetStep.id !== '__adhoc__' ? targetStep.id : undefined,
      agentId: targetId,
      modelOverride: targetStep.modelOverride || '',
      approvalLevel: 'readonly',
      label: `追问 · ${agentDisplayName(config, targetId)}${seatSuffix}`,
      title: targetStep.title ? `追问 · ${targetStep.title.slice(0, 20)}` : '追问回复',
      prompt: rawPassthrough
        ? text
        : `请结合工作目录 ${followWorkdir} 下的 .co_agents/BRIEF.md 与 .co_agents/HANDOFF.md 处理最新指令：\n${text}`,
      sessionId: resumeSessionId,
      ...(targetStep.worktree ? { worktree: targetStep.worktree } : {}),
      dependsOn: [],
      readonly: true,
      state: 'pending'
    };
    thread.steps.push(followStep);
    runStep({ thread, step: followStep, concurrentWrites: false, config, persistAndBroadcast });
  }
}

/**
 * Retry a failed or completed step, or skip a failed step, or cancel the whole thread.
 */
function controlStep({ thread, stepId, action, payload = {}, config, cancelChildSession = null, persistAndBroadcast }) {
  // controlStep is synchronous. Contain both thrown errors and rejected connector
  // promises here so a failed best-effort stop cannot take down the shared Hub.
  const requestChildCancellation = async (agentId, sid) => {
    try {
      await cancelChildSession(agentId, sid);
    } catch (err) {
      console.warn(`[Collab] Failed to cancel ${thread.id} / ${agentId}: ${err?.message || err}`);
    }
  };
  const stopStepProcesses = s => {
    const key = `${thread.id}:${s.id}`;
    const h = ACTIVE_HANDLES.get(key);
    // A skipped step can still have a live handle. Without one, never replay
    // cancellation against a finished step or a queued step's previous turn.
    if (!h && !['active', 'paused', 'blocked'].includes(s.state)
        && !(s.state === 'failed' && s.stopVerified === false)) return true;
    ACTIVE_HANDLES.delete(key);

    // A warm worker or follow-up already has the previous step's SID while
    // loading. Stop this exact run without touching the previous owner's session.
    if (h?.awaitingTurn) return h.cancel();

    // allSessionIds is history. A past session can now belong to a different
    // agent, office or follow-up step, even when its old step still has a sid.
    const sid = s.sessionId;
    const childTid = sid && s.agentId ? `${s.agentId}:${sid}` : null;
    if (childTid && runner.isForeignStepSession(childTid, thread.id, s.id)) {
      h?.detach?.();
      return false;
    }

    const stopVerified = h ? h.cancel() : false;
    // A turn-bound cancellation owns its own cleanup. Clearing by SID here
    // could consume approvals for a retry that has already replaced that turn.
    if (childTid && !h?.cancelPending) {
      broker.clearInteraction(childTid, 'user_terminated');
      broker.endStream(childTid);
      if (!stopVerified && cancelChildSession) void requestChildCancellation(s.agentId, sid);
    }
    return stopVerified;
  };

  if (action === 'terminate_all' || ((action === 'cancel_all' || action === 'cancel' || action === 'stop') && payload.terminate)) {
    const beforeSnap = summarizeStepsOrchestration(thread.steps, config);
    thread.cancelled = true;
    thread.terminatedAt = new Date().toISOString();
    const unverified = [];
    const terminatedLabels = [];
    const stepDiffs = [];

    for (const s of thread.steps || []) {
      const prevState = s.state;
      const verified = stopStepProcesses(s);
      if (isStepTerminalSatisfied(prevState)) continue;
      if (!verified && prevState === 'active') unverified.push(s.label);
      s.state = 'terminated';
      s.terminatedAt = thread.terminatedAt;
      s.pauseReason = null;
      s.reviewRejected = false;
      s.circuitBroken = false;
      s.verdict = null;
      s.error = null;
      if (s.decisionGate?.status === 'pending') {
        s.decisionGate.status = 'cancelled';
      }
      s.checkpoint = {
        status: 'completed',
        comment: '已一键结束本工位任务',
        updatedAt: thread.terminatedAt
      };
      terminatedLabels.push(s.title || s.label);
      stepDiffs.push({
        stepId: s.id,
        title: s.title || s.label,
        before: `${agentDisplayName(config, s.agentId)} [${STEP_STATE_CN[prevState] || prevState}]`,
        after: `${agentDisplayName(config, s.agentId)} [已终止]`
      });
    }

    thread.status = 'idle';
    thread.liveProgress = null;
    thread.preview = terminatedLabels.length
      ? `⏹ 已一键结束 ${terminatedLabels.length} 个未完成工位（已完成产出已保留）`
      : '⏹ 任务已结束';
    recordOrchestrationRevision(thread, {
      triggerStatus: '人工一键结束全部未完成任务',
      action: 'terminate_all',
      title: `一键结束全部未完成工位 (${terminatedLabels.length} 个)`,
      beforeSummary: beforeSnap,
      afterSummary: summarizeStepsOrchestration(thread.steps, config),
      reason: String(payload.reason || '用户点击一键结束，终止所有未完成 Agent 并保留已完成成果'),
      stepDiffs
    });
    pushMsg(thread, 'me', `⏹ 已一键结束全部未完成工位${terminatedLabels.length ? `（${terminatedLabels.join('、')}）` : ''}，前期已完成工位记录与代码现场完整保留。`);
    syncTasksFile(thread);
    persistAndBroadcast();
    return {
      ok: true,
      terminatedCount: terminatedLabels.length,
      stopVerified: unverified.length === 0,
      message: `已一键结束 ${terminatedLabels.length} 个未完成工位`
    };
  }

  if (action === 'terminate_steps' || action === 'terminate_step') {
    const rawIds = Array.isArray(payload.stepIds) && payload.stepIds.length
      ? payload.stepIds.map(String)
      : (stepId ? [String(stepId)] : []);
    if (!rawIds.length) return { ok: false, error: '请选择至少一个需要结束的工位' };

    const targetSet = new Set(rawIds);
    const beforeSnap = summarizeStepsOrchestration(thread.steps, config);
    const terminatedLabels = [];
    const stepDiffs = [];
    const nowIso = new Date().toISOString();

    for (const s of thread.steps || []) {
      if (!targetSet.has(s.id)) continue;
      const prevState = s.state;
      stopStepProcesses(s);
      if (isStepTerminalSatisfied(prevState)) continue;
      s.state = 'terminated';
      s.terminatedAt = nowIso;
      s.pauseReason = null;
      s.reviewRejected = false;
      s.circuitBroken = false;
      s.verdict = null;
      s.error = null;
      if (s.decisionGate?.status === 'pending') {
        s.decisionGate.status = 'cancelled';
      }
      s.checkpoint = {
        status: 'completed',
        comment: '已手动结束该工位',
        updatedAt: nowIso
      };
      terminatedLabels.push(s.title || s.label);
      stepDiffs.push({
        stepId: s.id,
        title: s.title || s.label,
        before: `${agentDisplayName(config, s.agentId)} [${STEP_STATE_CN[prevState] || prevState}]`,
        after: `${agentDisplayName(config, s.agentId)} [已终止]`
      });
    }

    if (!terminatedLabels.length) {
      return { ok: true, terminatedCount: 0, message: '所选工位均已完成或已终止' };
    }

    // Check if any non-terminal steps remain; if none, mark thread cleanly idle without setting thread.cancelled (so partial termination doesn't block remaining steps!)
    const hasRemainingWork = (thread.steps || []).some(
      s => s.kind !== 'followup' && !isStepTerminalSatisfied(s.state)
    );
    if (!hasRemainingWork) {
      thread.liveProgress = null;
    }

    recordOrchestrationRevision(thread, {
      triggerStatus: '人工定向结束部分工位',
      action: 'terminate_steps',
      title: `结束 ${terminatedLabels.length} 个指定工位：${terminatedLabels.join('、')}`,
      beforeSummary: beforeSnap,
      afterSummary: summarizeStepsOrchestration(thread.steps, config),
      reason: String(payload.reason || (hasRemainingWork ? '定向终止所选工位，其余工位按持久编排继续推进' : '所选未完成工位均已结束，本办公室归档完成')),
      stepDiffs
    });
    pushMsg(thread, 'me', `⏹ 已定向结束工位：${terminatedLabels.join('、')}${hasRemainingWork ? '（其余未选工位继续保留原编排推进）' : '（所有工位已结束）'}。`);
    scheduleCollab({ thread, config, persistAndBroadcast });
    return {
      ok: true,
      terminatedCount: terminatedLabels.length,
      hasRemainingWork,
      message: `已结束 ${terminatedLabels.length} 个工位`
    };
  }

  if (action === 'cancel_all' || action === 'cancel' || action === 'stop') {
    thread.cancelled = true;
    const unverified = [];
    for (const s of thread.steps || []) {
      const verified = stopStepProcesses(s);
      if (!verified && s.state === 'active') unverified.push(s.label);
      if (s.state === 'active') {
        s.state = 'failed';
        s.error = '已手动中止';
      }
    }
    thread.status = 'idle';
    thread.liveProgress = null;
    thread.preview = unverified.length ? `已请求中止（${unverified.length} 个进程退出待核实）` : '已手动中止协同任务';
    syncTasksFile(thread);
    persistAndBroadcast();
    return {
      ok: true,
      stopVerified: unverified.length === 0,
      message: unverified.length
        ? `已发送中止信号，以下环节进程存活不可验证：${unverified.join(', ')}`
        : '已中止全部执行中的子任务'
    };
  }

  if (action === 'approve_budget') {
    thread.budgetCapApproved = true;
    if (typeof payload.newBudgetTokens === 'number' && payload.newBudgetTokens > 0) {
      thread.tokenBudgetOverride = Math.trunc(payload.newBudgetTokens);
      thread.budgetCapApproved = false;
    }
    if (typeof payload.newSotaNetBudget === 'number' && payload.newSotaNetBudget > 0) {
      thread.sotaNetBudgetOverride = Math.trunc(payload.newSotaNetBudget);
      thread.budgetCapApproved = false;
    }
    thread.economyAlert = null;
    for (const s of thread.steps || []) {
      if (s.state === 'paused' && (s.pauseReason === 'budget_cap_exceeded' || s.pauseReason === 'sota_budget_cap_exceeded')) {
        s.state = 'pending';
        s.pauseReason = null;
      }
    }
    pushMsg(thread, 'me', `✅ 已放行当前协同任务 Token 预算护栏，恢复后续环节调度。`);
    scheduleCollab({ thread, config, persistAndBroadcast });
    return { ok: true, message: '已放行 Token 预算护栏并恢复调度' };
  }

  if (action === 'downgrade_sota_to_t3') {
    const bulkCandidates = ['claude-code', 'codex-worker'].filter(id => {
      const a = getAgent(config, id);
      return a && a.enabled !== false;
    });
    const fallbackAgentId = payload.targetAgentId && getAgent(config, payload.targetAgentId)
      ? payload.targetAgentId
      : (bulkCandidates[0] || 'claude-code');
    const targetAgent = getAgent(config, fallbackAgentId);
    if (!targetAgent) return { ok: false, error: '未找到可用的 T3 管饱模型实例' };

    const beforeSnap = summarizeStepsOrchestration(thread.steps, config);
    const stepDiffs = [];
    let switchedCount = 0;

    for (const s of thread.steps || []) {
      if (isStepTerminalSatisfied(s.state) || s.kind === 'followup') continue;
      if (tokenEconomy.inferTierForSeat({ agentId: s.agentId, model: s.modelOverride, config }) !== 'T1') continue;
      const prevState = s.state;
      const prevAgentName = agentDisplayName(config, s.agentId);
      if (prevState === 'active') stopStepProcesses(s);
      s.agentId = targetAgent.id;
      s.modelOverride = selectBestModelForTask(targetAgent.id, {
        role: s.role || (s.kind === 'review' ? 'review' : 'worker'),
        taskText: `${s.title || ''} ${s.prompt || ''}`,
        defaultModel: targetAgent.defaultModel || ''
      });
      s.label = `${s.title || s.id} · ${agentDisplayName(config, targetAgent.id)}`;
      s.sessionId = null;
      if (s.state === 'paused' && (s.pauseReason === 'sota_budget_cap_exceeded' || s.pauseReason === 'budget_cap_exceeded')) {
        s.state = 'pending';
        s.pauseReason = null;
      } else if (prevState === 'active') {
        s.state = 'pending';
      }
      if (!thread.agentIds.includes(targetAgent.id)) thread.agentIds.push(targetAgent.id);
      switchedCount++;
      stepDiffs.push({
        stepId: s.id,
        title: s.title || s.label,
        before: `${prevAgentName} [${STEP_STATE_CN[prevState] || prevState}]`,
        after: `${agentDisplayName(config, targetAgent.id)} (T3 管饱)`
      });
    }

    thread.economyAlert = null;
    if (switchedCount > 0) {
      assignSeatOrdinalsAndLabels(thread.steps, config);
      recordOrchestrationRevision(thread, {
        triggerStatus: 'SOTA 成本优化降档',
        action: 'downgrade_sota_to_t3',
        title: `将 ${switchedCount} 个未完成 SOTA 工位降档至 ${agentDisplayName(config, targetAgent.id)}`,
        beforeSummary: beforeSnap,
        afterSummary: summarizeStepsOrchestration(thread.steps, config),
        reason: '优先保护 SOTA 模型成本，将剩余执行工位无缝切换至量大管饱 T3 模型继续推进',
        stepDiffs
      });
      pushMsg(thread, 'me', `🪙 已将 ${switchedCount} 个未完成 SOTA 工位一键切换至 **${agentDisplayName(config, targetAgent.id)}**（T3 管饱模型），零新增 SOTA 消耗继续执行。`);
      scheduleCollab({ thread, config, persistAndBroadcast });
    }
    return { ok: true, switchedCount, targetAgentId: targetAgent.id };
  }

  if (action === 'reorchestrate') {
    const incomingTasks = Array.isArray(payload.tasks) ? payload.tasks.slice(0, 8) : [];
    if (!incomingTasks.length) return { ok: false, error: '至少需要保留 1 个工位' };
    const beforeSnap = summarizeStepsOrchestration(thread.steps, config);
    const existingById = new Map((thread.steps || []).map(s => [s.id, s]));
    const followups = (thread.steps || []).filter(s => s.kind === 'followup');
    const stepDiffs = [];
    const nextCoreSteps = [];
    const keptIds = new Set();

    // Build stage groups for dependencies
    const cleaned = incomingTasks.map((t, idx) => ({
      id: String(t.stepId || t.id || `t_rev_${Date.now().toString(36)}_${idx + 1}`),
      agentId: String(t.agentId || 'claude-code').trim(),
      title: String(t.title || `工位 ${idx + 1}`).trim().slice(0, 48),
      prompt: String(t.prompt || '').trim(),
      stage: Math.max(0, Math.min(2, Number(t.stage ?? 1) || 0)),
      role: String(t.role || '').trim(),
      kind: String(t.kind || '').trim(),
      dependsOn: Array.isArray(t.dependsOn) ? t.dependsOn.map(String).filter(Boolean) : null,
      readonly: typeof t.readonly === 'boolean' ? t.readonly : undefined,
      modelOverride: String(t.modelOverride || '').trim(),
      approvalLevel: String(t.approvalLevel || '').trim(),
      effort: typeof t.effort === 'number' ? Math.max(0, Math.min(2, Math.trunc(t.effort))) : 1
    })).sort((a, b) => a.stage - b.stage);

    const allCleanedIds = new Set(cleaned.map(t => t.id));
    const presentStages = Array.from(new Set(cleaned.map(t => t.stage))).sort((a, b) => a - b);
    const idsByStage = new Map();
    for (const stg of presentStages) {
      idsByStage.set(stg, cleaned.filter(t => t.stage === stg).map(t => t.id));
    }

    for (const item of cleaned) {
      const sIdx = presentStages.indexOf(item.stage);
      const prevStage = sIdx > 0 ? presentStages[sIdx - 1] : -1;
      const stageDependsOn = prevStage >= 0 ? (idsByStage.get(prevStage) || []) : [];
      const prev = existingById.get(item.id);
      const explicitDeps = item.dependsOn
        ? item.dependsOn.filter(d => d !== item.id && allCleanedIds.has(d))
        : null;
      const dependsOn = (explicitDeps && (!prev || prev.stage === item.stage))
        ? Array.from(new Set([...stageDependsOn, ...explicitDeps]))
        : stageDependsOn;

      if (prev) {
        keptIds.add(prev.id);
        // Never overwrite or reset already finished/terminated steps (unless they were reviewRejected)!
        if (isStepTerminalSatisfied(prev.state)) {
          nextCoreSteps.push(prev);
          continue;
        }
        const beforeDesc = `${prev.title}[${agentDisplayName(config, prev.agentId)}·${STEP_STATE_CN[prev.state] || prev.state}]`;
        const agentChanged = prev.agentId !== item.agentId && getAgent(config, item.agentId);
        if (agentChanged) {
          if (prev.state === 'active') stopStepProcesses(prev);
          prev.agentId = item.agentId;
          prev.sessionId = null;
          if (prev.state === 'active') prev.state = 'pending';
          if (!thread.agentIds.includes(item.agentId)) thread.agentIds.push(item.agentId);
        }
        prev.title = item.title || prev.title;
        prev.label = `${prev.title} · ${agentDisplayName(config, prev.agentId)}`;
        if (item.prompt) prev.prompt = item.prompt;
        prev.stage = item.stage;
        prev.dependsOn = dependsOn;
        prev.modelOverride = item.modelOverride;
        if (item.role) prev.role = item.role;
        if (item.kind === 'review' || item.role.toLowerCase() === 'review') {
          prev.kind = 'review';
          prev.role = 'review';
          prev.readonly = true;
          prev.approvalLevel = 'readonly';
        } else if (item.approvalLevel) {
          prev.approvalLevel = item.approvalLevel;
          prev.readonly = item.approvalLevel === 'readonly';
          if (!prev.readonly && prev.kind === 'review' && item.role.toLowerCase() !== 'review') {
            prev.kind = 'worker';
            if (prev.role === 'review') prev.role = 'worker';
          }
        }
        prev.effort = item.effort;
        const afterDesc = `${prev.title}[${agentDisplayName(config, prev.agentId)}·${STEP_STATE_CN[prev.state] || prev.state}]`;
        if (beforeDesc !== afterDesc) {
          stepDiffs.push({ stepId: prev.id, title: prev.title, before: beforeDesc, after: afterDesc });
        }
        nextCoreSteps.push(prev);
      } else {
        const aid = getAgent(config, item.agentId) ? item.agentId : (thread.agentIds[0] || 'claude-code');
        if (!thread.agentIds.includes(aid)) thread.agentIds.push(aid);
        const rawRole = item.role.toLowerCase();
        const rawKind = item.kind.toLowerCase();
        const explicitNonReadonly = item.readonly === false
          || (Boolean(item.approvalLevel) && item.approvalLevel.toLowerCase() !== 'readonly');
        const isRev = rawKind === 'review'
          || rawRole === 'review'
          || (!rawRole && !rawKind && item.stage === 2 && !explicitNonReadonly);
        const isPlanRole = !isRev && (
          rawKind === 'plan'
          || rawRole === 'plan'
          || (!rawRole && !rawKind && item.stage === 0 && !explicitNonReadonly)
        );
        const readonly = isRev
          ? true
          : (typeof item.readonly === 'boolean' ? item.readonly : (isPlanRole || item.approvalLevel === 'readonly'));
        const newStep = {
          id: item.id,
          kind: isRev ? 'review' : 'worker',
          stage: item.stage,
          agentId: aid,
          modelOverride: item.modelOverride,
          approvalLevel: isRev ? 'readonly' : (item.approvalLevel || (readonly ? 'readonly' : 'turbo')),
          effort: item.effort,
          label: `${item.title} · ${agentDisplayName(config, aid)}`,
          title: item.title,
          role: isRev ? 'review' : (item.role || (isPlanRole ? 'plan' : 'worker')),
          prompt: item.prompt || thread.messages?.[0]?.text || thread.title,
          dependsOn,
          readonly,
          ...(isRev ? { round: 1, maxRounds: thread.maxReviewRounds || 2, freshSession: true } : {}),
          state: 'pending'
        };
        stepDiffs.push({
          stepId: newStep.id,
          title: newStep.title,
          before: '无（新增工位）',
          after: `${newStep.title}[${agentDisplayName(config, aid)}·待开始]`
        });
        nextCoreSteps.push(newStep);
      }
    }

    // Preserve any completed steps that weren't in payload, and terminate removed unfinished steps cleanly
    for (const oldStep of thread.steps || []) {
      if (oldStep.kind === 'followup' || keptIds.has(oldStep.id)) continue;
      if (isStepTerminalSatisfied(oldStep.state)) {
        nextCoreSteps.unshift(oldStep);
      } else {
        const prevState = oldStep.state;
        stopStepProcesses(oldStep);
        oldStep.state = 'terminated';
        oldStep.terminatedAt = new Date().toISOString();
        stepDiffs.push({
          stepId: oldStep.id,
          title: oldStep.title || oldStep.label,
          before: `${oldStep.title}[${agentDisplayName(config, oldStep.agentId)}·${STEP_STATE_CN[prevState] || prevState}]`,
          after: '已从编排移除并终止'
        });
      }
    }

    assignSeatOrdinalsAndLabels(nextCoreSteps, config);
    sanitizeDagDependencies(nextCoreSteps);
    thread.steps = [...nextCoreSteps, ...followups];
    if (payload.autoStart) {
      thread.cancelled = false;
      thread.terminatedAt = null;
    }
    const rev = recordOrchestrationRevision(thread, {
      triggerStatus: `运行中重编排 (${thread.status})`,
      action: 'reorchestrate',
      title: `原办公室持续重编排（保留已完成工位）`,
      beforeSummary: beforeSnap,
      afterSummary: summarizeStepsOrchestration(thread.steps, config),
      reason: String(payload.reason || '基于当前实际执行进展调整未完成工位分工与执行策略'),
      stepDiffs
    });
    pushMsg(thread, 'me', `🧭 **任务编排已连贯更新至 v${rev.version}**\n- 变更前：${rev.beforeSummary}\n- 变更后：${rev.afterSummary}\n- 变更说明：${rev.reason}`, {
      systemKind: 'orchestration_revision'
    });
    if (payload.autoStart) {
      scheduleCollab({ thread, config, persistAndBroadcast });
    } else {
      syncTasksFile(thread);
      persistAndBroadcast();
    }
    return { ok: true, revision: rev, steps: thread.steps };
  }

  if (action === 'restart_unfinished') {
    const targetIds = Array.isArray(payload.stepIds) && payload.stepIds.length
      ? new Set(payload.stepIds.map(String))
      : null;
    const beforeSnap = summarizeStepsOrchestration(thread.steps, config);
    const restartedLabels = [];
    const stepDiffs = [];
    const nowIso = new Date().toISOString();

    for (const s of thread.steps || []) {
      if (!s || s.kind === 'followup') continue;
      if (targetIds && !targetIds.has(s.id)) continue;
      const isRestartable = s.state === 'failed'
        || s.state === 'terminated'
        || s.state === 'paused'
        || s.state === 'blocked'
        || Boolean(s.reviewRejected);
      if (!isRestartable) continue;
      const prevState = s.state;
      if (prevState === 'active') stopStepProcesses(s);
      if (payload.freshSession) s.sessionId = null;
      s.state = 'pending';
      s.attempts = 0;
      s.circuitBroken = false;
      s.rateLimited = false;
      s.reviewRejected = false;
      s.verdict = null;
      s.error = null;
      s.pauseReason = null;
      s.terminatedAt = null;
      if (s.decisionGate?.status === 'cancelled') s.decisionGate = null;
      s.checkpoint = {
        status: 'todo',
        comment: '已重新激活等待调度执行',
        updatedAt: nowIso
      };
      restartedLabels.push(s.title || s.label);
      stepDiffs.push({
        stepId: s.id,
        title: s.title || s.label,
        before: `${agentDisplayName(config, s.agentId)} [${STEP_STATE_CN[prevState] || prevState}]`,
        after: `${agentDisplayName(config, s.agentId)} [重新启动]`
      });
    }

    if (!restartedLabels.length) {
      return { ok: false, error: '当前没有未完成或失败/已终止的工位可重启' };
    }

    thread.cancelled = false;
    thread.terminatedAt = null;
    thread.economyAlert = null;
    thread.status = 'running';
    thread.convergence = 'active';
    sanitizeDagDependencies(thread.steps);
    const rev = recordOrchestrationRevision(thread, {
      triggerStatus: '人工重启未完成工位',
      action: 'restart_unfinished',
      title: `一键重启 ${restartedLabels.length} 个未完成工位`,
      beforeSummary: beforeSnap,
      afterSummary: summarizeStepsOrchestration(thread.steps, config),
      reason: String(payload.reason || '保留已完成工位成果与会话断点，重新拉起未完成工位继续执行'),
      stepDiffs
    });
    pushMsg(thread, 'me', `▶ 已重启 ${restartedLabels.length} 个未完成工位（${restartedLabels.join('、')}），已完成工位成果完整保留。`, {
      systemKind: 'orchestration_revision'
    });
    scheduleCollab({ thread, config, persistAndBroadcast });
    return {
      ok: true,
      restartedCount: restartedLabels.length,
      revision: rev,
      message: `已重启 ${restartedLabels.length} 个未完成工位`
    };
  }

  if (action === 'open_gate') {
    return openDecisionGate({
      thread,
      stepId,
      question: payload.question,
      options: payload.options,
      requestedBy: payload.requestedBy,
      config,
      persistAndBroadcast
    });
  }

  const step = (thread.steps || []).find(s => s.id === stepId);
  if (!step) return { ok: false, error: '未找到指定子任务' };

  if (action === 'resolve_gate') {
    if (payload.decision !== undefined && payload.optionId !== undefined
      && String(payload.decision).trim() !== String(payload.optionId).trim()) {
      return { ok: false, statusCode: 400, error: '决策选项相互冲突，请刷新后重试' };
    }
    return resolveDecisionGate({
      thread,
      stepId,
      gateId: payload.gateId,
      decision: payload.decision || payload.optionId,
      note: payload.note || '',
      config,
      persistAndBroadcast
    });
  }

  if (action === 'checkpoint') {
    return updateStepCheckpoint({
      thread,
      stepId,
      status: payload.status,
      comment: payload.comment,
      persistAndBroadcast
    });
  }

  if (action === 'abandon') {
    // Fence the assignment without falsely claiming the underlying OS process exited
    const handleKey = `${thread.id}:${step.id}`;
    const h = ACTIVE_HANDLES.get(handleKey);
    ACTIVE_HANDLES.delete(handleKey);
    h?.detach?.();
    step.state = 'abandoned';
    step.abandonedAt = new Date().toISOString();
    step.checkpoint = { status: 'completed', comment: '已围栏放弃归属权（原进程结果不再消费）', updatedAt: new Date().toISOString() };
    pushMsg(thread, 'me', `⊘ 已对「${step.title || step.label}」执行围栏放弃（Abandon），其后续输出将被忽略，不会污染当前任务。`);
    scheduleCollab({ thread, config, persistAndBroadcast });
    return { ok: true, message: `已围栏放弃 ${step.label}` };
  }

  if (action === 'review_rework') {
    const targetBuilders = resolveReviewTargetSteps(thread, step);
    if (!targetBuilders.length) {
      return { ok: false, error: '未找到可打回修复的上游工位' };
    }
    const beforeSnap = summarizeStepsOrchestration(thread.steps, config);
    const nextRound = (step.round || 1) + 1;
    step.maxRounds = Math.max(step.maxRounds || thread.maxReviewRounds || 3, nextRound);
    const extraNote = String(payload.note || payload.instruction || '').trim();
    const reviewFixNote = [
      `Code Review（R${nextRound - 1}）验收未通过，已发起 R${nextRound} 打回修复。请逐条修复以下审查问题并自测验证：`,
      step.resultText || step.error || '请对照最近一轮审查意见修复问题。',
      extraNote ? `补充要求：${extraNote}` : ''
    ].filter(Boolean).join('\n');

    const stepDiffs = [];
    for (const b of targetBuilders) {
      const prevState = b.state;
      if (prevState === 'active') stopStepProcesses(b);
      b.round = nextRound;
      b.state = 'pending';
      b.attempts = 0;
      b.error = null;
      b.pauseReason = null;
      b.circuitBroken = false;
      b.rateLimited = false;
      b.steerNote = reviewFixNote;
      b.checkpoint = {
        status: 'in-progress',
        comment: `已打回进入 R${nextRound} 修复…`,
        updatedAt: new Date().toISOString()
      };
      stepDiffs.push({
        stepId: b.id,
        title: b.title || b.id,
        before: `${agentDisplayName(config, b.agentId)} [${STEP_STATE_CN[prevState] || prevState}]`,
        after: `${agentDisplayName(config, b.agentId)} [R${nextRound} 打回修复]`
      });
    }
    if (step.state === 'active') stopStepProcesses(step);
    step.round = nextRound;
    step.state = 'pending';
    step.attempts = 0;
    step.verdict = null;
    step.reviewRejected = false;
    step.circuitBroken = false;
    step.pauseReason = null;
    step.error = null;
    step.checkpoint = {
      status: 'in-review',
      comment: `等待上游完成 R${nextRound} 修复后自动复审`,
      updatedAt: new Date().toISOString()
    };
    thread.cancelled = false;
    thread.status = 'running';
    thread.convergence = 'active';
    thread.economyAlert = null;
    assignSeatOrdinalsAndLabels(thread.steps, config);
    const rev = recordOrchestrationRevision(thread, {
      triggerStatus: `审查未通过触发 R${nextRound} 打回修复`,
      action: 'review_rework',
      title: `打回上游工位（${targetBuilders.map(b => b.title || b.id).join('、')}）进入 R${nextRound} 修复`,
      beforeSummary: beforeSnap,
      afterSummary: summarizeStepsOrchestration(thread.steps, config),
      reason: extraNote || '按审查意见打回上游修复并自动复审',
      stepDiffs
    });
    pushMsg(thread, 'me', `🔄 已发起第 ${nextRound} 轮打回修复（编排 v${rev.version}）：已将审查意见回传给 ${targetBuilders.map(b => b.label).join('、')}，修复完成后自动复审。`);
    scheduleCollab({ thread, config, persistAndBroadcast });
    return { ok: true, revision: rev, message: `已打回上游进入 R${nextRound} 修复并自动复审` };
  }

  if (action === 'reset_breaker') {
    action = 'reopen';
  }

  const reviveDownstreamTerminatedDependents = rootStepId => {
    if (payload.keepTerminated) return;
    const revived = new Set([rootStepId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const s of thread.steps || []) {
        if (!s || s.kind === 'followup' || s.state !== 'terminated' || revived.has(s.id)) continue;
        const deps = Array.isArray(s.dependsOn) ? s.dependsOn : [];
        if (deps.some(d => revived.has(d)) && (!s.resultText || (s.attempts || 0) === 0 || s.kind === 'review' || s.kind === 'join')) {
          s.state = 'pending';
          s.terminatedAt = null;
          s.error = null;
          s.verdict = null;
          s.reviewRejected = false;
          revived.add(s.id);
          changed = true;
        }
      }
    }
  };

  if (action === 'approve_review') {
    const beforeSnap = summarizeStepsOrchestration(thread.steps, config);
    const prevState = step.state;
    if (prevState === 'active') stopStepProcesses(step);
    thread.cancelled = false;
    thread.terminatedAt = null;
    thread.economyAlert = null;
    step.state = 'done';
    step.verdict = 'APPROVED';
    step.approvedByOwner = true;
    step.reviewRejected = false;
    step.circuitBroken = false;
    step.pauseReason = null;
    step.error = null;
    step.finishedAt = step.finishedAt || new Date().toISOString();
    step.checkpoint = {
      status: 'completed',
      comment: '人工审批确认通过 (APPROVED)',
      updatedAt: new Date().toISOString()
    };
    reviveDownstreamTerminatedDependents(step.id);
    sanitizeDagDependencies(thread.steps);
    const note = String(payload.note || '').trim();
    const rev = recordOrchestrationRevision(thread, {
      triggerStatus: '人工审批放行审查工位',
      action: 'approve_review',
      title: `人工批准放行「${step.title || step.label}」`,
      beforeSummary: beforeSnap,
      afterSummary: summarizeStepsOrchestration(thread.steps, config),
      reason: note || 'Owner 人工确认审查项无需阻塞，直接批准通过并推进后续环节',
      stepDiffs: [{
        stepId: step.id,
        title: step.title || step.label,
        before: `${agentDisplayName(config, step.agentId)} [${STEP_STATE_CN[prevState] || prevState}]`,
        after: `${agentDisplayName(config, step.agentId)} [人工批准通过]`
      }]
    });
    pushMsg(thread, 'me', `✅ 已人工批准通过「${step.title || step.label}」${note ? `（备注：${note}）` : ''}，继续推进后续环节。`, {
      stepId: step.id
    });
    scheduleCollab({ thread, config, persistAndBroadcast });
    return { ok: true, revision: rev, message: `已批准通过 ${step.title || step.label}` };
  }

  if (action === 'reopen') {
    // Explicit human-directed reset after circuit breaker
    thread.cancelled = false;
    thread.terminatedAt = null;
    step.attempts = 0;
    step.circuitBroken = false;
    step.rateLimited = false;
    step.pauseReason = null;
    step.verdict = null;
    step.reviewRejected = false;
    step.terminatedAt = null;
    step.state = 'pending';
    step.error = null;
    reviveDownstreamTerminatedDependents(step.id);
    sanitizeDagDependencies(thread.steps);
    pushMsg(thread, 'me', `🔄 人工已重置「${step.title || step.label}」状态并重新拉起执行。`, { stepId: step.id });
    broker.emit('change', {
      type: 'collab_step_update',
      subType: 'reopened',
      threadId: thread.id,
      stepId: step.id,
      stepLabel: step.label,
      stepTitle: step.title,
      agentId: step.agentId,
      state: 'pending'
    });
    scheduleCollab({ thread, config, persistAndBroadcast });
    return { ok: true, message: `已重置熔断并重新调度 ${step.label}` };
  }

  if (action === 'handoff_step') {
    const newAgentId = payload.targetAgentId || payload.agentId;
    const targetAgent = getAgent(config, newAgentId);
    if (!targetAgent) return { ok: false, error: `未找到目标 Agent: ${newAgentId}` };
    const beforeSnap = summarizeStepsOrchestration(thread.steps, config);
    const prevState = step.state;
    const prevAgentId = step.agentId;
    const prevAgentName = agentDisplayName(config, prevAgentId);
    if (prevState === 'active') stopStepProcesses(step);

    step.handoffFrom = {
      agentId: prevAgentId,
      agentName: prevAgentName,
      prevState,
      at: new Date().toISOString()
    };
    step.agentId = targetAgent.id;
    if (typeof payload.modelOverride === 'string') {
      step.modelOverride = payload.modelOverride.trim();
    } else {
      step.modelOverride = targetAgent.defaultModel || '';
    }
    if (typeof payload.approvalLevel === 'string' && payload.approvalLevel.trim()) {
      const nextPerm = step.kind === 'review' ? 'readonly' : payload.approvalLevel.trim();
      step.approvalLevel = nextPerm;
      step.readonly = step.approvalLevel === 'readonly';
    }
    if (typeof payload.effort === 'number') {
      step.effort = Math.max(0, Math.min(2, Math.trunc(payload.effort)));
    }
    step.label = `${step.title || step.id} · ${agentDisplayName(config, targetAgent.id)}`;
    step.sessionId = null;
    step.handoffPrompt = payload.handoffPrompt || '';
    step.attempts = 0;
    step.circuitBroken = false;
    step.rateLimited = false;
    step.pauseReason = null;
    step.verdict = null;
    step.reviewRejected = false;
    step.error = null;
    step.state = 'pending';
    thread.cancelled = false;
    if (!thread.agentIds.includes(targetAgent.id)) {
      thread.agentIds.push(targetAgent.id);
    }
    assignSeatOrdinalsAndLabels(thread.steps, config);

    const changeReason = String(payload.instruction || payload.reason || `由 ${prevAgentName} 携带五维结构化蒸馏包原位转交至 ${agentDisplayName(config, targetAgent.id)} 无缝接续`);
    step.lastOrchestrationChange = {
      at: new Date().toISOString(),
      before: `${prevAgentName} [${STEP_STATE_CN[prevState] || prevState}]`,
      after: `${agentDisplayName(config, targetAgent.id)} [原位接续]`,
      reason: changeReason
    };
    const rev = recordOrchestrationRevision(thread, {
      triggerStatus: `工位状态「${STEP_STATE_CN[prevState] || prevState}」触发原位转交`,
      action: 'handoff_step',
      title: `工位「${step.title}」由 ${prevAgentName} 原位转交 ${agentDisplayName(config, targetAgent.id)}`,
      beforeSummary: beforeSnap,
      afterSummary: summarizeStepsOrchestration(thread.steps, config),
      reason: changeReason,
      stepDiffs: [{
        stepId: step.id,
        title: step.title,
        before: step.lastOrchestrationChange.before,
        after: step.lastOrchestrationChange.after
      }]
    });
    pushMsg(thread, 'me', `🔀 **工位原位转交接续（编排 v${rev.version}，保留当前办公室全部上下文）**\n- 工位：${step.title}\n- 变更前：${step.lastOrchestrationChange.before}\n- 变更后：${step.lastOrchestrationChange.after}\n- 说明：${changeReason}`);
    scheduleCollab({ thread, config, persistAndBroadcast });
    return { ok: true, step, revision: rev, message: `已在当前办公室原位转交至 ${agentDisplayName(config, targetAgent.id)}` };
  }

  if (action === 'switch_agent') {
    const newAgentId = payload.agentId;
    const targetAgent = getAgent(config, newAgentId);
    if (!targetAgent) return { ok: false, error: `未找到目标 Agent: ${newAgentId}` };
    const beforeSnap = summarizeStepsOrchestration(thread.steps, config);
    const prevState = step.state;
    const oldLabel = step.label;
    const oldAgentName = agentDisplayName(config, step.agentId);
    if (prevState === 'active') stopStepProcesses(step);
    step.agentId = targetAgent.id;
    step.label = `${step.title || step.id} · ${agentDisplayName(config, targetAgent.id)}`;
    step.sessionId = null; // Fresh session on new account/agent
    step.attempts = 0;
    step.circuitBroken = false;
    step.rateLimited = false;
    step.pauseReason = null;
    step.verdict = null;
    step.reviewRejected = false;
    step.error = null;
    if (!thread.agentIds.includes(targetAgent.id)) {
      thread.agentIds.push(targetAgent.id);
    }
    assignSeatOrdinalsAndLabels(thread.steps, config);
    // Preserve paused/done state unless explicitly told to autoStart or step was failed/active!
    const shouldStart = payload.autoStart !== false && (prevState === 'failed' || prevState === 'active' || payload.autoStart === true);
    if (shouldStart) {
      step.state = 'pending';
      thread.cancelled = false;
    }
    recordOrchestrationRevision(thread, {
      triggerStatus: `工位状态「${STEP_STATE_CN[prevState] || prevState}」切换执行 Agent`,
      action: 'switch_agent',
      title: `工位「${step.title || step.id}」切换为 ${agentDisplayName(config, targetAgent.id)}`,
      beforeSummary: beforeSnap,
      afterSummary: summarizeStepsOrchestration(thread.steps, config),
      reason: String(payload.reason || `执行实例由 ${oldAgentName} 切换为 ${agentDisplayName(config, targetAgent.id)}`),
      stepDiffs: [{
        stepId: step.id,
        title: step.title || step.id,
        before: `${oldAgentName} [${STEP_STATE_CN[prevState] || prevState}]`,
        after: `${agentDisplayName(config, targetAgent.id)} [${STEP_STATE_CN[step.state] || step.state}]`
      }]
    });
    pushMsg(thread, 'me', `🔀 已将「${oldLabel}」切换至 **${agentDisplayName(config, targetAgent.id)}**${shouldStart ? ' 并重新调度执行' : `（保持当前「${STEP_STATE_CN[step.state] || step.state}」状态）`}。`);
    if (shouldStart) {
      scheduleCollab({ thread, config, persistAndBroadcast });
    } else {
      syncTasksFile(thread);
      persistAndBroadcast();
    }
    return { ok: true, message: `已切换至 ${agentDisplayName(config, targetAgent.id)}` };
  }

  if (action === 'retry') {
    if (step.circuitBroken) {
      return {
        ok: false,
        circuitBroken: true,
        error: `该环节已连续失败 ${step.attempts} 次触发熔断器，请排查原因后使用人工重置（reopen）或切换 Agent（switch_agent）`
      };
    }
    thread.cancelled = false;
    thread.terminatedAt = null;
    step.state = 'pending';
    step.verdict = null;
    step.reviewRejected = false;
    step.pauseReason = null;
    step.terminatedAt = null;
    step.error = null;
    reviveDownstreamTerminatedDependents(step.id);
    sanitizeDagDependencies(thread.steps);
    broker.emit('change', {
      type: 'collab_step_update',
      subType: 'retried',
      threadId: thread.id,
      stepId: step.id,
      stepLabel: step.label,
      stepTitle: step.title,
      agentId: step.agentId,
      state: 'pending'
    });
    scheduleCollab({ thread, config, persistAndBroadcast });
    return { ok: true, message: `已重新调度 ${step.label}` };
  }

  if (action === 'pause') {
    if (ACTIVE_HANDLES.has(`${thread.id}:${step.id}`) || step.state === 'active') {
      stopStepProcesses(step);
    }
    step.state = 'paused';
    pushMsg(thread, 'me', `⏸ 已暂停工位「${step.title || step.label}」。`, { stepId: step.id });
    const otherActive = (thread.steps || []).some(s => s.id !== step.id && s.state === 'active');
    thread.status = otherActive ? 'running' : 'waiting';
    thread.preview = `⏸ 工位「${step.title || step.label}」已暂停，可随时继续执行`;
    syncLiveProgress(thread);
    syncTasksFile(thread);
    persistAndBroadcast();
    broker.emit('change', {
      type: 'collab_step_update',
      subType: 'paused',
      threadId: thread.id,
      stepId: step.id,
      stepLabel: step.label,
      stepTitle: step.title,
      agentId: step.agentId,
      state: 'paused'
    });
    return { ok: true, message: `已暂停 ${step.label}` };
  }

  if (action === 'resume') {
    thread.cancelled = false;
    thread.terminatedAt = null;
    if (step.pauseReason === 'budget_cap_exceeded' || step.pauseReason === 'sota_budget_cap_exceeded') {
      thread.budgetCapApproved = true;
      thread.economyAlert = null;
    }
    step.pauseReason = null;
    step.terminatedAt = null;
    step.state = 'pending';
    step.error = null;
    reviveDownstreamTerminatedDependents(step.id);
    sanitizeDagDependencies(thread.steps);
    pushMsg(thread, 'me', `▶ 已恢复工位「${step.title || step.label}」继续执行。`, { stepId: step.id });
    broker.emit('change', {
      type: 'collab_step_update',
      subType: 'resumed',
      threadId: thread.id,
      stepId: step.id,
      stepLabel: step.label,
      stepTitle: step.title,
      agentId: step.agentId,
      state: 'pending'
    });
    scheduleCollab({ thread, config, persistAndBroadcast });
    return { ok: true, message: `已恢复 ${step.label}` };
  }

  if (action === 'update_step') {
    const beforeSnap = summarizeStepsOrchestration(thread.steps, config);
    const prevDesc = `${step.title || step.id}[${agentDisplayName(config, step.agentId)} · ${step.modelOverride || '默认模型'}]`;
    const changes = [];
    if (typeof payload.agentId === 'string' && payload.agentId.trim() && payload.agentId.trim() !== step.agentId) {
      const nextAg = getAgent(config, payload.agentId.trim());
      if (nextAg) {
        changes.push(`Agent: ${agentDisplayName(config, step.agentId)} → ${agentDisplayName(config, nextAg.id)}`);
        step.agentId = nextAg.id;
        step.sessionId = null;
        if (!thread.agentIds.includes(nextAg.id)) thread.agentIds.push(nextAg.id);
      }
    }
    if (typeof payload.title === 'string' && payload.title.trim()) {
      const nextTitle = payload.title.trim().slice(0, 48);
      if (nextTitle !== step.title) changes.push(`名称: ${step.title} → ${nextTitle}`);
      step.title = nextTitle;
    }
    if (typeof payload.prompt === 'string' && payload.prompt.trim()) {
      if (payload.prompt.trim() !== step.prompt) changes.push('更新具体执行要求');
      step.prompt = payload.prompt.trim();
    }
    if (typeof payload.modelOverride === 'string') {
      const nextMod = payload.modelOverride.trim();
      if (nextMod !== (step.modelOverride || '')) {
        changes.push(`模型: ${step.modelOverride || '默认'} → ${nextMod || '默认'}`);
        // If step hasn't finished and model changed on a non-ACP CLI agent, or user explicitly wants clean model run
        if (payload.resetSessionOnModelChange) step.sessionId = null;
      }
      step.modelOverride = nextMod;
    }
    assignSeatOrdinalsAndLabels(thread.steps, config);
    if (typeof payload.approvalLevel === 'string' && payload.approvalLevel.trim()) {
      const nextPerm = payload.approvalLevel.trim();
      if (nextPerm !== (step.approvalLevel || '')) changes.push(`权限: ${step.approvalLevel || '默认'} → ${nextPerm}`);
      step.approvalLevel = nextPerm;
      step.readonly = step.approvalLevel === 'readonly';
    }
    if (typeof payload.effort === 'number') {
      step.effort = Math.max(0, Math.min(2, Math.trunc(payload.effort)));
    }
    const afterDesc = `${step.title || step.id}[${agentDisplayName(config, step.agentId)} · ${step.modelOverride || '默认模型'}]`;
    if (changes.length > 0) {
      step.lastOrchestrationChange = {
        at: new Date().toISOString(),
        before: prevDesc,
        after: afterDesc,
        reason: String(payload.reason || changes.join('；'))
      };
      recordOrchestrationRevision(thread, {
        triggerStatus: `工位状态「${STEP_STATE_CN[step.state] || step.state}」微调配置`,
        action: 'update_step',
        title: `调整工位「${step.title}」配置（保持状态不变）`,
        beforeSummary: beforeSnap,
        afterSummary: summarizeStepsOrchestration(thread.steps, config),
        reason: String(payload.reason || changes.join('；')),
        stepDiffs: [{ stepId: step.id, title: step.title, before: prevDesc, after: afterDesc }]
      });
    }
    syncTasksFile(thread);
    persistAndBroadcast();
    return { ok: true, step };
  }

  if (action === 'skip') {
    step.state = 'skipped';
    step.reviewRejected = false;
    step.circuitBroken = false;
    step.error = null;
    broker.emit('change', {
      type: 'collab_step_update',
      subType: 'skipped',
      threadId: thread.id,
      stepId: step.id,
      stepLabel: step.label,
      stepTitle: step.title,
      agentId: step.agentId,
      state: 'skipped'
    });
    scheduleCollab({ thread, config, persistAndBroadcast });
    return { ok: true, message: `已跳过 ${step.label}` };
  }

  if (action === 'merge') {
    if (!step.worktree || step.worktree.mode !== 'worktree') {
      return { ok: false, error: '该子任务未使用 Worktree 隔离分支' };
    }
    const r = worktreeMgr.mergeWorktree(
      step.worktree.repoRoot,
      step.worktree.path,
      step.worktree.branch,
      `Co_Agents: merge ${step.title || step.label}`,
      {
        baseBranch: step.worktree.baseBranch || 'HEAD',
        skipVerify: Boolean(payload.skipVerify),
        verifyCommand: payload.verifyCommand || ''
      }
    );
    if (r.verification) {
      step.worktree.verification = r.verification;
    }
    if (r.ok) {
      step.worktree.merged = true;
      pushMsg(thread, 'me', `✅ 已合并 Worktree 分支 \`${step.worktree.branch}\`：${r.message}`);
      scheduleCollab({ thread, config, persistAndBroadcast });
    } else if (r.verificationFailed) {
      pushMsg(thread, 'me', `🛡️ Worktree 合并前验证门禁拦截（\`${step.worktree.branch}\`）：\n${r.error}`);
      persistAndBroadcast();
    }
    return r;
  }

  if (action === 'discard') {
    if (!step.worktree || step.worktree.mode !== 'worktree') {
      return { ok: false, error: '该子任务未使用 Worktree' };
    }
    const r = worktreeMgr.discardWorktree(step.worktree.repoRoot, step.worktree.path, step.worktree.branch);
    if (r.ok) {
      step.worktree.discarded = true;
      pushMsg(thread, 'me', `🗑️ 已丢弃 Worktree 分支 \`${step.worktree.branch}\``);
      scheduleCollab({ thread, config, persistAndBroadcast });
    }
    return r;
  }

  return { ok: false, error: `未知操作: ${action}` };
}

/**
 * Durable Execution Recovery: called once on Hub daemon startup to rescue any collabThreads
 * that were mid-flight (`status === 'running'` or `step.state === 'active'`) when the previous
 * Hub process exited. Preserves `sessionId` and Git Worktree state so zero progress is lost.
 */
function recoverInterruptedCollabThreads({
  collabThreads = [],
  config = {},
  persistAndBroadcast = () => {},
  autoResume = false
} = {}) {
  const recovered = [];
  for (const thread of collabThreads || []) {
    if (!thread || thread.cancelled) continue;
    const steps = thread.steps || [];
    const orphanedActive = steps.filter(s => s.state === 'active' && !ACTIVE_HANDLES.has(`${thread.id}:${s.id}`));
    const hasRunnablePending = steps.some(s => {
      if (s.state !== 'pending') return false;
      const deps = Array.isArray(s.dependsOn) ? s.dependsOn : [];
      return deps.every(depId => {
        const d = steps.find(x => x.id === depId);
        return !d || isStepTerminalSatisfied(d.state);
      });
    });

    if (!orphanedActive.length && !(thread.status === 'running' && hasRunnablePending)) {
      continue;
    }

    for (const s of orphanedActive) {
      if (s.worktree?.mode === 'worktree' && s.worktree.path) {
        const summary = worktreeMgr.getWorktreeSummary(s.worktree.path, s.worktree.baseBranch);
        Object.assign(s.worktree, summary);
      }
      if (autoResume && (s.attempts || 0) < MAX_START_ATTEMPTS) {
        s.state = 'pending';
        s.steerNote = s.steerNote
          || '系统检测到服务重启导致前序执行中断，已保留工作区现场与原会话 ID，请核查当前进度并继续完成剩余部分。';
        s.checkpoint = {
          status: 'in-progress',
          comment: 'Hub 重启后自动从断点恢复续跑…',
          updatedAt: new Date().toISOString()
        };
      } else {
        s.state = 'paused';
        s.pauseReason = 'daemon_restart_checkpoint';
        s.checkpoint = {
          status: 'blocked',
          comment: 'Hub 重启断点已保存（保留原会话与 Worktree 现场），点击继续即可原位接续',
          updatedAt: new Date().toISOString()
        };
      }
    }

    if (orphanedActive.length && !autoResume) {
      pushMsg(
        thread,
        'me',
        `💾 守护进程重启断点保护：已为您保留 ${orphanedActive.map(s => `「${s.title || s.label}」`).join('、')} 的会话 ID 与代码现场，点击继续即可零丢失接续。`
      );
    }

    scheduleCollab({ thread, config, persistAndBroadcast });
    recovered.push({
      threadId: thread.id,
      orphanedSteps: orphanedActive.map(s => s.id),
      resumedAutomatically: Boolean(autoResume)
    });
  }
  return recovered;
}

// Legacy alias kept for backward compatibility
function runCollabStep({ thread, config, persistAndBroadcast }) {
  scheduleCollab({ thread, config, persistAndBroadcast });
}

module.exports = {
  MAX_START_ATTEMPTS,
  isStepTerminalSatisfied,
  sanitizeDagDependencies,
  isPlaceholderCompletionText,
  parseReviewVerdict,
  resolveReviewTargetSteps,
  assignSeatOrdinalsAndLabels,
  resolveCollabMessageTargetSteps,
  summarizeStepsOrchestration,
  recordOrchestrationRevision,
  createCollabThread,
  initWorkspaceContract,
  autoEscalateStepToSota,
  scheduleCollab,
  runCollabStep,
  handleCollabMessage,
  controlStep,
  evaluateDagConvergence,
  computeCollabCompletionFingerprint,
  buildCollabCompletionPayload,
  openDecisionGate,
  resolveDecisionGate,
  updateStepCheckpoint,
  sendReviewNotes,
  recoverInterruptedCollabThreads,
  resolveDir
};
