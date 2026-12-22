'use strict';

/**
 * Co_Agents 2.0 War Room — Antigravity Triage, Project-Affinity Routing & Seamless Escalation
 * -------------------------------------------------------------------------
 * Core orchestration brain for the default War Room:
 *  1. 0ms Fast-Path for explicit `@agent` mentions & follow-up continuations
 *  2. Automatic 5-Agent local project matching + per-agent project affinity ranking
 *  3. Antigravity Commander Triage (with hard timeout & quota circuit-breaker fallback to deterministic triage):
 *      - L1 (Light Single): Single best-matched T3 (Claude Code Doubao / Codex Worker DeepSeek) or T1 (AG / Codex)
 *      - L2 (Build + Review): T3/T1 Builder + T2 DSH (GPT) heterogeneous Code Review gate
 *      - L3 (Parallel Squad): Pre-decomposed DAG across T1 + T3 dual engines + Git Worktree isolation
 *  4. Active Repository Write-Lock Detection: automatically isolates concurrent same-repo missions in Git Worktrees
 *  5. Cross-Model Seamless Handoff / Escalation ("升舱接力"): hands off context + diff from any agent to another
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const projectRouter = require('./project-router');
const agyAcp = require('./connectors/antigravity-acp');
const {
  getWarRoomConfig,
  getModelDisplayLabel,
  normalizeModelForAgent,
  getModelSpec,
  getAgentConcurrencyCap,
  selectBestModelForTask,
  describeAgentCatalogForTriage
} = require('./agent-settings');
const contextEngine = require('./context-engine');
const repoMemory = require('./repo-memory');
const tokenEconomy = require('./token-economy');

const INTERNAL_TRIAGE_SESSIONS = new Set();
let internalSessionListener = null;

function setInternalSessionListener(fn) {
  internalSessionListener = typeof fn === 'function' ? fn : null;
}

function registerInternalTriageSession(agentId, sessionId) {
  const sid = String(sessionId || '').trim();
  if (!sid) return;
  const fullId = agentId ? `${agentId}:${sid}` : sid;
  INTERNAL_TRIAGE_SESSIONS.add(sid);
  INTERNAL_TRIAGE_SESSIONS.add(fullId);
  if (INTERNAL_TRIAGE_SESSIONS.size > 800) {
    const first = INTERNAL_TRIAGE_SESSIONS.values().next().value;
    if (first) INTERNAL_TRIAGE_SESSIONS.delete(first);
  }
  try {
    internalSessionListener?.(fullId, sid);
  } catch {}
}

function isInternalTriageSession(idOrRawId) {
  const v = String(idOrRawId || '').trim();
  return Boolean(v && INTERNAL_TRIAGE_SESSIONS.has(v));
}

const EXPLICIT_AGENT_MENTIONS = [
  { id: 'antigravity', tokens: ['antigravity', 'agy', 'ag', '主助手'] },
  { id: 'codex-personal', tokens: ['codex', 'cx', 'codex个人版', '助手CX'] },
  { id: 'dsh', tokens: ['dsh', 'ds', 'deepseek-harness', '助手DS'] },
  { id: 'claude-code', tokens: ['claude-code', 'claudecode', 'claude', 'cc'] },
  { id: 'codex-worker', tokens: ['codexworker', 'codex-worker', 'cw', 'tc', '助手CW'] },
  { id: 'workbuddy', tokens: ['workbuddy', 'wb'] },
  { id: 'doubaowork', tokens: ['doubaowork', '豆包工作'] }
];

const L3_COMPLEX_SIGNALS_RE = /(?:史诗|全栈|架构升级|多模块|前后端|同时修改|并行开发|拆解成|分阶段|全量重构|大改造|端到端重构|多个子系统|multi-agent|orchestrat|migration|重构整个)/i;
const L2_MEDIUM_SIGNALS_RE = /(?:重构|review|审查|评审|闭环|新增功能|新特性|联调|安全加固|性能优化|接口设计|状态机|并发问题|排查并修复|复杂\s*bug)/i;
const T1_DEEP_REASONING_RE = /(?:架构|核心算法|死锁|内存泄漏|安全漏洞|密码学|证明|深度排障|根因分析|系统设计|复杂推理|sota)/i;
const READONLY_QUERY_RE = /^(?:查一下|查看|看看|解释|总结|分析一下|为什么|什么是|帮我读|列出|有哪些|状态|进度)(?![\s\S]*(?:修改|重构|新增|写入|实现|修复|落地|创建代码))/i;
// Project-specific memory / link / deployment / status / continuation questions where the Project Owner is 5-10x faster than a cold agent
const PROJECT_CONTEXT_QUERY_RE = /(?:发一下|发我|给我发|哪里|在哪|地址|链接|url|端口|怎么启动|怎么访问|线上版|线上地址|部署|刚才|刚刚|上次|之前|改了哪|进度|状态|总结一下|查一下|查看|看看|为什么|解释一下|汇报|同步一下)(?![\s\S]*(?:并行开发|全量重构|多模块|前后端))/i;
// Explicit standalone/boilerplate offload tasks suitable for T3 even when a T1 Project Owner exists
const BULK_OFFLOAD_RE = /(?:补.*单测|补齐.*测试|单元测试|批量生成|mock\s*数据|加注释|代码格式化|lint|类型定义)/i;
const WRITE_MUTATION_INTENT_RE = /(?:修改|重构|新增|写入|实现|修复|落地|创建代码|补回|恢复|补.*单测|补齐.*测试|删除|删掉|移除|替换|升级代码|改造|加上|添加|改一下|改掉|改成|重写)/i;
const MULTI_SESSION_EXPLICIT_RE = /(?:多开|多会话|并行会话|开多个会话|多个工位|拆成.*(?:并行|会话|子任务)|分别并行)/i;

function extractParallelSubtasks(prompt, maxCount = 3) {
  const clean = String(prompt || '').trim();
  if (!clean) return [];
  const lines = clean.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const bulletLines = lines
    .filter(l => /^(?:[-*•]|\d+[.、)])\s+\S+/.test(l))
    .map(l => l.replace(/^(?:[-*•]|\d+[.、)])\s+/, '').trim())
    .filter(l => l.length >= 4);

  if (bulletLines.length >= 2) {
    return bulletLines.slice(0, maxCount).map((item, idx) => {
      const title = item.replace(/[：:，,。；;].*$/, '').trim().slice(0, 26) || `并行子任务 ${idx + 1}`;
      const isTestOrVerify = /(?:单测|测试|test|校验|验证|文档|mock)/i.test(item);
      const isFrontend = /(?:前端|页面|组件|卡片|样式|UI|视图|交互)/i.test(item);
      return {
        title,
        focusText: item,
        role: isTestOrVerify ? 'test' : (isFrontend ? 'frontend' : (idx === 0 ? 'worker' : 'parallel_module')),
        prompt: `总目标上下文：\n${clean}\n\n你当前独立会话负责的子任务（与其他工位并行执行，请聚焦本模块边界）：\n${item}`
      };
    });
  }

  return [
    {
      title: '核心模块与主链路实现',
      focusText: '核心业务逻辑、主接口契约与关键路径实现',
      role: 'worker',
      prompt: `负责本次需求的核心业务逻辑、主接口契约与关键路径实现：\n${clean}`
    },
    {
      title: '并行配套模块与边界单测',
      focusText: '并行配套辅助模块、异常边界处理与自动化单测验证',
      role: 'parallel_module',
      prompt: `与主链路工位并行推进：负责配套辅助模块/视图联动、异常边界处理与自动化单测验证（避免与核心主文件产生无谓重叠）：\n${clean}`
    }
  ];
}

/**
 * Validate per-task `modelOverride` against agent catalog, auto-pick task-specialized models when omitted,
 * enforce `allowSameAgentMultiSession` & per-agent concurrency soft caps (`T3<=3`, `T1<=2`, `DSH<=1`),
 * and guarantee clean fresh sessions (`freshSession: true`) on parallel & review seats.
 */
function normalizeAndGuardPlannedTasks(rawTasks = [], {
  fallbackPrompt = '',
  affinities = [],
  config = {},
  warRoomCfg = {},
  quotaMap = new Map(),
  enabledIds = []
} = {}) {
  if (!Array.isArray(rawTasks) || !rawTasks.length) return [];
  const allowMulti = warRoomCfg?.allowSameAgentMultiSession !== false;
  const healthyPool = enabledIds.filter(id => isAgentHealthy(id, config, quotaMap) && !(warRoomCfg?.protectDshQuota !== false && id === 'dsh'));

  const stageCountsByAgent = new Map(); // `${stage}:${agentId}` -> count
  const normalized = [];

  for (let idx = 0; idx < Math.min(8, rawTasks.length); idx++) {
    const t = rawTasks[idx] || {};
    const id = String(t.id || `t${idx + 1}`).replace(/[^a-zA-Z0-9_-]/g, '') || `t${idx + 1}`;
    const rawRole = String(t.role || '').trim().toLowerCase();
    const rawKind = String(t.kind || '').trim().toLowerCase();
    const explicitNonReadonly = t.readonly === false
      || (typeof t.approvalLevel === 'string' && t.approvalLevel.trim() && t.approvalLevel.trim().toLowerCase() !== 'readonly');
    const isReview = rawRole === 'review'
      || rawKind === 'review'
      || (!rawRole && !rawKind && t.stage === 2 && !explicitNonReadonly);
    const isPlan = !isReview && (
      rawRole === 'plan'
      || rawKind === 'plan'
      || (!rawRole && !rawKind && t.stage === 0 && !explicitNonReadonly)
    );
    const stage = typeof t.stage === 'number'
      ? Math.max(0, Math.min(2, Math.trunc(t.stage)))
      : (isPlan ? 0 : (isReview ? 2 : 1));
    const role = isReview ? 'review' : (isPlan ? 'plan' : (rawRole || 'worker'));

    let aid = enabledIds.includes(t.agentId) && isAgentHealthy(t.agentId, config, quotaMap)
      ? t.agentId
      : (healthyPool[idx % Math.max(1, healthyPool.length)] || enabledIds[0] || 'claude-code');

    const cap = allowMulti ? getAgentConcurrencyCap(aid, config, warRoomCfg) : 1;
    const stageKey = `${stage}:${aid}`;
    const curCount = stageCountsByAgent.get(stageKey) || 0;
    let extraDepId = '';

    if (curCount >= cap) {
      // Soft cap exceeded in this parallel wave -> prefer offloading to a healthy SAME-TIER sibling first (never needlessly burn T1 SOTA for T3 overflow!)
      const origAgentTier = (config.agents || []).find(a => a && a.id === aid)?.tier || 'T3';
      const altCandidates = healthyPool.filter(cand => {
        if (cand === aid) return false;
        const candCap = allowMulti ? getAgentConcurrencyCap(cand, config, warRoomCfg) : 1;
        return (stageCountsByAgent.get(`${stage}:${cand}`) || 0) < candCap;
      });
      const sameTierAlts = altCandidates.filter(cand => {
        const cTier = (config.agents || []).find(a => a && a.id === cand)?.tier || 'T3';
        return cTier === origAgentTier;
      });
      const targetPool = sameTierAlts.length > 0
        ? sameTierAlts
        : (origAgentTier === 'T3' ? [] : altCandidates);

      if (targetPool.length > 0) {
        aid = pickBestAgentInTier(targetPool, affinities, config, quotaMap, targetPool);
      } else {
        // No healthy same-tier sibling available -> serialize behind the earliest same-stage seat of this agent
        const prevSame = [...normalized].reverse().find(x => x.agentId === aid && x.stage === stage);
        if (prevSame) extraDepId = prevSame.id;
      }
    }

    const finalStageKey = `${stage}:${aid}`;
    stageCountsByAgent.set(finalStageKey, (stageCountsByAgent.get(finalStageKey) || 0) + 1);

    const agentObj = (config.agents || []).find(a => a && a.id === aid);
    // Find prior worker model on the same agent so review / parallel seats can pick heterogeneous or complementary models
    const priorSameAgentWorker = [...normalized].reverse().find(x => x.agentId === aid && x.role !== 'review');
    let modelOverride = '';
    const requestedModel = String(t.modelOverride || t.model || '').trim();
    if (requestedModel) {
      const cat = (require('./agent-settings').BUILTIN_MODEL_CATALOGS || {})[aid];
      const normReq = normalizeModelForAgent(aid, requestedModel);
      const validInCat = !cat || !Array.isArray(cat.models) || cat.models.some(m => m.id === normReq || m.id.toLowerCase() === normReq.toLowerCase());
      if (validInCat) modelOverride = normReq;
    }
    if (!modelOverride) {
      modelOverride = selectBestModelForTask(aid, {
        role,
        taskText: t.focusText || t.title || t.prompt || '',
        preferHeterogeneousFrom: isReview && priorSameAgentWorker ? priorSameAgentWorker.modelOverride : '',
        defaultModel: agentObj?.defaultModel || ''
      });
    }

    const deps = Array.isArray(t.dependsOn) ? t.dependsOn.map(String) : [];
    if (extraDepId && !deps.includes(extraDepId)) deps.push(extraDepId);
    const readonly = Boolean(t.readonly || isReview || isPlan || t.approvalLevel === 'readonly');

    normalized.push({
      id,
      title: String(t.title || `子任务 ${idx + 1}`).slice(0, 44),
      agentId: aid,
      modelOverride,
      approvalLevel: t.approvalLevel || (readonly ? 'readonly' : (agentObj?.approvalLevel || 'turbo')),
      role,
      stage,
      prompt: String(t.prompt || fallbackPrompt).trim(),
      dependsOn: deps,
      readonly,
      freshSession: isReview ? true : (t.freshSession !== false)
    });
  }

  const validIdSet = new Set(normalized.map(t => t.id));
  for (const t of normalized) {
    t.dependsOn = t.dependsOn.filter(d => validIdSet.has(d) && d !== t.id);
  }
  return normalized;
}

function isNonMutatingQuery(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  if (READONLY_QUERY_RE.test(s)) return true;
  if (PROJECT_CONTEXT_QUERY_RE.test(s) && !WRITE_MUTATION_INTENT_RE.test(s)) return true;
  return false;
}

function resolvePrimaryProjectOwner(affinities = [], config = {}, warRoomCfg = {}, quotaMap = new Map()) {
  const candidates = (affinities || []).filter(a => {
    if (!a || !a.hasProject || a.affinityScore <= 0) return false;
    if (warRoomCfg?.protectDshQuota !== false && a.agentId === 'dsh') return false;
    return isAgentHealthy(a.agentId, config, quotaMap);
  });
  return candidates[0] || null;
}

function formatAgeLabel(lastActiveAt, nowMs = Date.now()) {
  const ts = Number(lastActiveAt) || 0;
  if (!ts) return '无历史记录';
  const mins = Math.max(0, Math.round((nowMs - ts) / 60000));
  if (mins < 60) return `${mins || 1}分钟前活跃`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours}小时前活跃`;
  return `${Math.round(hours / 24)}天前活跃`;
}

function extractMentionedAgents(rawText, enabledAgentIds = []) {
  const text = String(rawText || '').trim();
  if (!text) return { agentIds: [], cleanedPrompt: '' };
  const validSet = new Set(enabledAgentIds);
  const found = [];

  for (const entry of EXPLICIT_AGENT_MENTIONS) {
    if (!validSet.has(entry.id)) continue;
    for (const tok of entry.tokens) {
      const escaped = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(?:^|\\s)@${escaped}(?=\\s|$|[，。,.!！？:：])`, 'i');
      if (re.test(text)) {
        if (!found.includes(entry.id)) found.push(entry.id);
        break;
      }
    }
  }

  let cleaned = text;
  if (found.length > 0) {
    for (const entry of EXPLICIT_AGENT_MENTIONS) {
      for (const tok of entry.tokens) {
        const escaped = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        cleaned = cleaned.replace(new RegExp(`^@${escaped}[\\s:：,，]+`, 'i'), '').trim();
      }
    }
  }

  return { agentIds: found, cleanedPrompt: cleaned || text };
}

function collectActiveRepoDirs(threads = [], homeDir = os.homedir()) {
  const activeCanonDirs = new Set();
  for (const t of threads || []) {
    if (!t || (t.status !== 'running' && t.status !== 'waiting')) continue;
    if (!t.dir || t.dir === '~') continue;
    const canon = projectRouter.canonicalizeDir(t.dir, homeDir);
    if (canon) activeCanonDirs.add(canon);
  }
  return activeCanonDirs;
}

function isGitRepository(dir) {
  if (!dir) return false;
  try {
    if (fs.existsSync(path.join(dir, '.git'))) return true;
    const out = execFileSync('git', ['-C', dir, 'rev-parse', '--is-inside-work-tree'], {
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore']
    }).toString('utf8').trim();
    return out === 'true';
  } catch {
    return false;
  }
}

function isAgentHealthy(agentId, config, quotaMap) {
  const agent = (config.agents || []).find(a => a && a.id === agentId && a.enabled !== false);
  if (!agent) return false;
  const q = quotaMap.get(agentId);
  if (q && q.status === 'rate_limited') return false;
  return true;
}

function pickBestAgentInTier(tierAgentIds, affinities, config, quotaMap, fallbackIds = []) {
  const healthy = tierAgentIds.filter(id => isAgentHealthy(id, config, quotaMap));
  const pool = healthy.length ? healthy : fallbackIds.filter(id => isAgentHealthy(id, config, quotaMap));
  if (!pool.length) return tierAgentIds[0] || fallbackIds[0] || 'antigravity';

  const affMap = new Map((affinities || []).map(a => [a.agentId, a.affinityScore]));
  const sorted = [...pool].sort((a, b) => (affMap.get(b) || 0) - (affMap.get(a) || 0));
  return sorted[0];
}

/**
 * Deterministic zero-latency fallback triage (used when autoTriage is off, explicit strategy is chosen,
 * or Antigravity LLM triage times out / hits rate limit).
 */
function heuristicTriage({
  prompt,
  requestedStrategy = 'auto',
  project,
  affinities,
  config,
  warRoomCfg,
  quotaMap
}) {
  const clean = String(prompt || '').trim();
  const len = clean.length;
  const bulletCount = (clean.match(/(?:^|\n)\s*(?:[-*•]|\d+[.、)])\s+/g) || []).length;

  let difficulty = 'L1';
  if (requestedStrategy === 'l1' || requestedStrategy === 'single') difficulty = 'L1';
  else if (requestedStrategy === 'l2' || requestedStrategy === 'review') difficulty = 'L2';
  else if (requestedStrategy === 'l3' || requestedStrategy === 'dag') difficulty = 'L3';
  else {
    if (L3_COMPLEX_SIGNALS_RE.test(clean) || bulletCount >= 4 || len >= 360) {
      difficulty = 'L3';
    } else if (L2_MEDIUM_SIGNALS_RE.test(clean) || bulletCount >= 2 || len >= 140) {
      difficulty = 'L2';
    } else {
      difficulty = 'L1';
    }
  }

  const t3Ids = ['claude-code', 'codex-worker'];
  const t1Ids = ['antigravity', 'codex-personal'];
  const bestT3 = pickBestAgentInTier(t3Ids, affinities, config, quotaMap, t1Ids);
  const secondT3 = t3Ids.find(id => id !== bestT3 && isAgentHealthy(id, config, quotaMap)) || bestT3;
  const bestT1 = pickBestAgentInTier(t1Ids, affinities, config, quotaMap, t3Ids);
  const altT1 = t1Ids.find(id => id !== bestT1 && isAgentHealthy(id, config, quotaMap)) || bestT1;
  const dshAvailable = isAgentHealthy('dsh', config, quotaMap);

  const bestT3Aff = (affinities || []).find(a => a.agentId === bestT3);
  const primaryOwner = resolvePrimaryProjectOwner(affinities, config, warRoomCfg, quotaMap);
  const ownerLeadOverT3 = (primaryOwner?.affinityScore || 0) - (bestT3Aff?.affinityScore || 0);
  const isContextQuery = PROJECT_CONTEXT_QUERY_RE.test(clean) && !WRITE_MUTATION_INTENT_RE.test(clean);
  const isBulkOffload = BULK_OFFLOAD_RE.test(clean);
  const ownerDominatesProject = Boolean(
    project
    && primaryOwner
    && primaryOwner.agentId !== bestT3
    && primaryOwner.affinityScore >= 75
    && ownerLeadOverT3 >= 20
  );

  const projReasonSuffix = (project && bestT3Aff?.hasProject)
    ? `，并优先命中在「${project.name}」已有本地项目记录的实例`
    : (project ? `，自动定位至本地项目「${project.name}」` : '');

  if (difficulty === 'L1') {
    const needsT1 = T1_DEEP_REASONING_RE.test(clean);
    let chosen = bestT3;
    let ownerRoutedReason = '';

    if (project && primaryOwner && isContextQuery && primaryOwner.affinityScore >= 55) {
      chosen = primaryOwner.agentId;
      ownerRoutedReason = `项目记忆/状态直答：指派「${project.name}」主理人`;
    } else if (ownerDominatesProject && !isBulkOffload) {
      chosen = primaryOwner.agentId;
      ownerRoutedReason = `主理人熟手直派（亲和分 ${primaryOwner.affinityScore} vs T3 ${bestT3Aff?.affinityScore || 0}，免冷启动）：指派`;
    } else if (needsT1) {
      chosen = bestT1;
    }

    const agentObj = (config.agents || []).find(a => a.id === chosen);
    const smartRole = isNonMutatingQuery(clean)
      ? 'fast_scan'
      : (isBulkOffload ? 'bulk' : (needsT1 ? 'deep_reasoning' : 'worker'));
    const chosenModel = selectBestModelForTask(chosen, {
      role: smartRole,
      taskText: clean,
      defaultModel: agentObj?.defaultModel || ''
    });
    const modelLabel = getModelDisplayLabel(chosen, chosenModel);
    return {
      difficulty: 'L1',
      mode: 'single',
      useWorktree: false,
      selectedAgents: [chosen],
      recommendedModel: chosenModel,
      tasks: null,
      intentSummary: clean.slice(0, 36),
      reason: ownerRoutedReason
        ? `L1 ${ownerRoutedReason} ${agentObj?.name || chosen} (${modelLabel})`
        : needsT1
          ? `L1 深度逻辑单兵：指派 T1 主力 ${agentObj?.name || chosen} (${modelLabel})${projReasonSuffix}`
          : `L1 轻快单兵：指派 T3 管饱主力 ${agentObj?.name || chosen} (${modelLabel})${projReasonSuffix}，零 SOTA 配额损耗`
    };
  }

  if (difficulty === 'L2') {
    const needsT1Builder = T1_DEEP_REASONING_RE.test(clean);
    const preferOwnerBuilder = Boolean(ownerDominatesProject && ownerLeadOverT3 >= 25 && !isBulkOffload);
    const builder = preferOwnerBuilder
      ? primaryOwner.agentId
      : (needsT1Builder ? bestT1 : bestT3);
    // Prefer quota-protected T2 DSH for heterogeneous GPT review; if unavailable, allow same-agent fresh-session heterogeneous model review!
    const reviewer = dshAvailable
      ? 'dsh'
      : (isAgentHealthy(builder === bestT1 ? altT1 : bestT1, config, quotaMap) ? (builder === bestT1 ? altT1 : bestT1) : builder);
    const builderObj = (config.agents || []).find(a => a.id === builder);
    const reviewerObj = (config.agents || []).find(a => a.id === reviewer);
    const builderModel = selectBestModelForTask(builder, {
      role: needsT1Builder ? 'deep_reasoning' : 'worker',
      taskText: clean,
      defaultModel: builderObj?.defaultModel || ''
    });
    const reviewerModel = selectBestModelForTask(reviewer, {
      role: 'review',
      taskText: clean,
      preferHeterogeneousFrom: reviewer === builder ? builderModel : '',
      defaultModel: reviewerObj?.defaultModel || ''
    });
    const builderName = builderObj?.name || builder;
    const reviewerName = reviewerObj?.name || reviewer;
    const sameAgentMulti = builder === reviewer;
    const l2Tasks = sameAgentMulti
      ? [
          {
            id: 'build',
            title: '代码实现与自测',
            agentId: builder,
            modelOverride: builderModel,
            role: 'worker',
            stage: 1,
            prompt: clean,
            dependsOn: [],
            readonly: false,
            freshSession: true
          },
          {
            id: 'review',
            title: '同端异模独立审查',
            agentId: reviewer,
            modelOverride: reviewerModel,
            role: 'review',
            stage: 2,
            prompt: `请在新会话中以异构视角严格审查前序实现的代码正确性、边界条件与回归测试：\n${clean}`,
            dependsOn: ['build'],
            readonly: true,
            freshSession: true
          }
        ]
      : null;

    return {
      difficulty: 'L2',
      mode: 'review',
      useWorktree: !READONLY_QUERY_RE.test(clean),
      selectedAgents: sameAgentMulti ? [builder, reviewer] : [builder, reviewer],
      seatModels: { build: builderModel, review: reviewerModel },
      tasks: l2Tasks,
      intentSummary: clean.slice(0, 36),
      reason: sameAgentMulti
        ? `L2 同端双会话异模闭环：${builderName} 开会话 #1 (${getModelDisplayLabel(builder, builderModel)}) 实现 + 新会话 #2 (${getModelDisplayLabel(reviewer, reviewerModel)}) 独立把关`
        : (preferOwnerBuilder
            ? `L2 主理人开发+异构审查：由项目主理人 ${builderName} 实现，${reviewerName} 独立把关审查`
            : `L2 开发+异构审查闭环：由 ${builderName} 实现，${reviewerName} 独立把关审查${projReasonSuffix}`)
    };
  }

  // L3: Intelligent Multi-Session & Task-Specialized Model Parallel DAG
  // Breaks the 1-agent=1-subtask constraint: if one agent has significantly stronger project affinity
  // (or is best suited for multiple parallel modules), open multiple concurrent sessions on that agent
  // paired with task-specialized models (e.g. Seed-Evolving for core logic + Seed-Code UltraFast / DeepSeek for parallel modules & tests).
  const allowMultiSession = warRoomCfg?.allowSameAgentMultiSession !== false;
  const secondT3Aff = (affinities || []).find(a => a.agentId === secondT3);
  const bestT3DominatesSecondT3 = allowMultiSession && (
    secondT3 === bestT3
    || ((bestT3Aff?.affinityScore || 0) - (secondT3Aff?.affinityScore || 0) >= 20)
  );
  const needsT1Core = T1_DEEP_REASONING_RE.test(clean) || Boolean(ownerDominatesProject && ownerLeadOverT3 >= 25);

  const subSpecs = extractParallelSubtasks(clean, 3);
  const rawL3Tasks = [];

  if (needsT1Core) {
    const coreT1 = ownerDominatesProject ? primaryOwner.agentId : bestT1;
    const coreT1Obj = (config.agents || []).find(a => a.id === coreT1);
    rawL3Tasks.push({
      id: 't1',
      title: subSpecs[0]?.title || '核心架构与主模块攻坚',
      agentId: coreT1,
      modelOverride: selectBestModelForTask(coreT1, {
        role: 'deep_reasoning',
        taskText: subSpecs[0]?.focusText || subSpecs[0]?.title || clean,
        defaultModel: coreT1Obj?.defaultModel || ''
      }),
      role: 'worker',
      stage: 1,
      prompt: subSpecs[0]?.prompt || clean,
      dependsOn: [],
      readonly: false,
      freshSession: true
    });

    const parallelSpecs = subSpecs.slice(1);
    parallelSpecs.forEach((sp, idx) => {
      // Choose same-agent fast model (e.g. Antigravity Helium) if owner strongly dominates & fast scan/docs, otherwise high-affinity T3 multi-session
      const useOwnerFastSession = allowMultiSession
        && ownerDominatesProject
        && coreT1 === 'antigravity'
        && idx === 0
        && /(?:接口对齐|文档|轻量|校验|汇总)/.test(sp.title + sp.prompt);
      const workerAid = useOwnerFastSession
        ? coreT1
        : (bestT3DominatesSecondT3 || idx === 0 ? bestT3 : secondT3);
      const workerObj = (config.agents || []).find(a => a.id === workerAid);
      rawL3Tasks.push({
        id: `t${idx + 2}`,
        title: sp.title,
        agentId: workerAid,
        modelOverride: selectBestModelForTask(workerAid, {
          role: useOwnerFastSession ? 'fast_scan' : (sp.role || 'parallel_module'),
          taskText: sp.focusText || sp.title,
          defaultModel: workerObj?.defaultModel || ''
        }),
        role: sp.role || 'worker',
        stage: 1,
        prompt: sp.prompt,
        dependsOn: [],
        readonly: false,
        freshSession: true
      });
    });
  } else {
    // Pure T3 multi-session / dual-engine parallel fan-out (zero SOTA burn!)
    subSpecs.forEach((sp, idx) => {
      const workerAid = (bestT3DominatesSecondT3 || idx === 0)
        ? bestT3
        : (idx % 2 === 1 ? secondT3 : bestT3);
      const workerObj = (config.agents || []).find(a => a.id === workerAid);
      rawL3Tasks.push({
        id: `t${idx + 1}`,
        title: sp.title,
        agentId: workerAid,
        modelOverride: selectBestModelForTask(workerAid, {
          role: idx === 0 ? 'worker' : (sp.role || 'parallel_module'),
          taskText: sp.focusText || sp.title,
          defaultModel: workerObj?.defaultModel || ''
        }),
        role: sp.role || 'worker',
        stage: 1,
        prompt: sp.prompt,
        dependsOn: [],
        readonly: false,
        freshSession: true
      });
    });
  }

  // Stage 2 independent review gate: prefer DSH free GPT, or fresh-session heterogeneous model on bestT3
  const workerTaskIds = rawL3Tasks.map(t => t.id);
  const reviewAid = dshAvailable ? 'dsh' : bestT3;
  const reviewObj = (config.agents || []).find(a => a.id === reviewAid);
  const priorSameReviewWorker = rawL3Tasks.find(t => t.agentId === reviewAid);
  rawL3Tasks.push({
    id: `t${rawL3Tasks.length + 1}`,
    title: '异构交叉复核与集成检查',
    agentId: reviewAid,
    modelOverride: selectBestModelForTask(reviewAid, {
      role: 'review',
      taskText: clean,
      preferHeterogeneousFrom: priorSameReviewWorker?.modelOverride || '',
      defaultModel: reviewObj?.defaultModel || ''
    }),
    role: 'review',
    stage: 2,
    prompt: `请在新会话中交叉复核前序各并行工位的代码变更一致性、接口契约匹配度与回归测试覆盖：\n${clean}`,
    dependsOn: workerTaskIds,
    readonly: true,
    freshSession: true
  });

  const enabledIds = (config.agents || []).filter(a => a && a.enabled !== false).map(a => a.id);
  const guardedTasks = normalizeAndGuardPlannedTasks(rawL3Tasks, {
    fallbackPrompt: clean,
    affinities,
    config,
    warRoomCfg,
    quotaMap,
    enabledIds
  });
  const squad = Array.from(new Set(guardedTasks.map(t => t.agentId)));
  const multiSessionAgents = squad.filter(aid => guardedTasks.filter(t => t.agentId === aid).length >= 2);
  const multiTag = multiSessionAgents.length
    ? `（含 ${(config.agents || []).find(a => a.id === multiSessionAgents[0])?.name || multiSessionAgents[0]} 多开独立专长模型会话并行）`
    : '';

  return {
    difficulty: 'L3',
    mode: 'dag',
    useWorktree: true,
    selectedAgents: squad,
    tasks: guardedTasks,
    intentSummary: clean.slice(0, 36),
    reason: `L3 智能多会话并行编排：拆解 ${guardedTasks.length} 个工位按子任务自动选模并行执行${multiTag}`
  };
}

function extractJsonObject(rawText) {
  const s = String(rawText || '').trim();
  if (!s) return null;
  const codeBlock = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidateStr = codeBlock ? codeBlock[1].trim() : s;
  const first = candidateStr.indexOf('{');
  const last = candidateStr.lastIndexOf('}');
  if (first === -1 || last <= first) return null;
  try {
    return JSON.parse(candidateStr.slice(first, last + 1));
  } catch {
    return null;
  }
}

function buildCandidateProjectsPromptDesc(candidateProjects = [], maxCount = 25) {
  return (candidateProjects || []).slice(0, maxCount).map(p => {
    const nameLow = String(p.name || '').trim().toLowerCase();
    const extraAliases = (p.aliases || [])
      .filter(a => a && String(a).trim().toLowerCase() !== nameLow)
      .slice(0, 6);
    const titleHint = (p.recentTitles || [])
      .filter(Boolean)
      .slice(0, 2)
      .map(t => String(t).replace(/\s+/g, ' ').slice(0, 32))
      .join(' / ');
    const parts = [
      `- key="${p.key}" name="${p.name}" dir="${p.dir}"`,
      extraAliases.length ? `别名:[${extraAliases.join(',')}]` : '',
      titleHint ? `近期:${titleHint}` : '',
      `已有上下文Agent:${Object.keys(p.agentRefs || {}).join(',') || '无'}`
    ].filter(Boolean);
    return parts.join(' ');
  }).join('\n');
}

/**
 * Ask the War Room Commander (Antigravity ACP) to autonomously judge whether a mission needs
 * multi-seat orchestration or single-agent execution, verify target local project, and plan
 * per-seat agents/models without hardcoded routing rules overriding its judgment.
 */
async function runAntigravityLlmTriage({
  prompt,
  matchedProject,
  isDefaultFallback = false,
  candidateProjects,
  affinities,
  config,
  warRoomCfg,
  quotaMap,
  timeoutMs = 25000,
  llmTriageRunner = null
}) {
  const startedAt = Date.now();
  const triageModel = String(warRoomCfg?.triageModel || 'gemini-2.5-flash').trim() || 'gemini-2.5-flash';
  const commander = (config.agents || []).find(a => a && a.id === warRoomCfg.commanderAgentId && a.enabled !== false);
  const metaBase = {
    commanderAgentId: commander?.id || warRoomCfg.commanderAgentId || 'antigravity',
    model: triageModel,
    latencyMs: 0,
    fallbackReason: ''
  };

  if (!llmTriageRunner) {
    if (!commander || commander.type !== 'antigravity' || !agyAcp.isAvailable(commander)) {
      return { plan: null, meta: { ...metaBase, fallbackReason: 'commander_unavailable' } };
    }
    if (!isAgentHealthy(commander.id, config, quotaMap)) {
      return { plan: null, meta: { ...metaBase, fallbackReason: 'commander_unhealthy' } };
    }
    // ACP supports multiplexed concurrent sessions; only circuit-break on extreme saturation,
    // never skip commander judgment just because 1-2 user sessions or approvals are active!
    const life = agyAcp.getLifecycleInfo();
    const maxConcurrent = Math.max(2, Number(warRoomCfg?.triageMaxConcurrentTurns) || 8);
    if (life.activeTurns >= maxConcurrent) {
      console.warn(`[War Room Triage] skipped: commander overloaded (activeTurns=${life.activeTurns} >= ${maxConcurrent})`);
      return { plan: null, meta: { ...metaBase, fallbackReason: `commander_overloaded(${life.activeTurns})` } };
    }
  }

  const availableAgentsDesc = (config.agents || [])
    .filter(a => a && a.enabled !== false && a.tier !== 'AUX' && isAgentHealthy(a.id, config, quotaMap))
    .map(a => {
      const aff = (affinities || []).find(x => x.agentId === a.id);
      const affTag = aff?.hasProject
        ? `亲和分=${aff.affinityScore}/100(${formatAgeLabel(aff.lastActiveAt)})`
        : '亲和分=0(无该项目历史上下文)';
      const quotaNote = a.quotaProtected ? '限量免费GPT，单任务最多1路，仅用于审查或关键复核，勿派单兵杂活' : '';
      return describeAgentCatalogForTriage(a, { affinityTag: affTag, quotaNote, config, warRoomCfg });
    })
    .join('\n');

  const projCandidatesDesc = buildCandidateProjectsPromptDesc(candidateProjects, 25);

  const prelimProjectDesc = matchedProject
    ? (isDefaultFallback
      ? `暂落默认目录 key="${matchedProject.key}" (${matchedProject.name} -> ${matchedProject.dir})【未确定归属，请先按业务域分流】`
      : `key="${matchedProject.key}" (${matchedProject.name} -> ${matchedProject.dir})`)
    : '默认工作区【未确定归属，请先按业务域分流】';

  const triagePrompt = [
    '你是 Co_Agents 任务办公室的总控主脑（Commander）。系统已移除写死分流规则，将是否需要编排、拆解几个工位、选哪几个 Agent 与模型的决策权完全交给你。',
    '请不要调用任何工具、不要读写文件，直接根据任务本身自主判断并仅输出一个 JSON 对象：',
    '',
    `【用户任务】\n${prompt.slice(0, 1200)}`,
    '',
    `【初步匹配的本地项目】\n${prelimProjectDesc}`,
    `【全部候选本地项目】\n${projCandidatesDesc || '无'}`,
    '',
    `【可用 Agent 实例与旗下专长模型矩阵】\n${availableAgentsDesc}`,
    '',
    '【主控自主编排准则】',
    '0. 项目预排分流：当初步匹配为「暂落默认目录」时，请对照【全部候选本地项目】的别名与近期主题把任务准确分流到对应 `projectKey`；仅当任务确实指向默认目录或无特定项目归属时保留默认 `projectKey`。',
    '1. 自主判断是否需要编排（`needOrchestration: true | false`）：不要按固定字数或套话盲判，请按真实工作量、风险与并行收益做独立判断：',
    '   - 单工位直派（`needOrchestration: false`, `difficulty: "L1"`, `mode: "single"`）：纯信息问答、查链接/状态/进展、解释原因，或影响面极小、无需独立复核的单点微调。',
    '   - 开发 + 独立复核（`needOrchestration: true`, `difficulty: "L2"`, `mode: "review"`）：涉及真实代码修复、补回缺失功能、新增特性、改接口/关键配置或逻辑重构，适合主力实现 + 独立新会话异构复核（优先免费 T2 `dsh`，或同一 Agent 新会话切异构模型）。',
    '   - 多工位协同编排（`needOrchestration: true`, `difficulty: "L3"`, `mode: "dag"` 或 `"parallel"`）：涉及前后端联动、多模块改造、调研/实现/测试/复核链路、或明显可拆为 2~5 个无文件冲突并行子任务的需求，请直接给出职责清晰的 `tasks` 列表。',
    '2. 灵活调度与同端多开：既可跨 Agent 协同，也可在最熟项目的同一 Agent 上通过【多开独立会话】承担多个并行或分阶段工位（遵循并发软上限：T3<=3路，T1<=2路，dsh<=1路），每个工位选定最契合该子任务的 `agentId` 与 `modelOverride`。',
    '3. 项目亲和与算力配比：参考各 Agent 在该项目的亲和分（项目主理人熟门熟路可免冷启动）；合理组合 T1 前沿核心、T3 管饱双擎（豆包/DeepSeek）与 T2 免费 `dsh` 审查；审查工位一律设 `readonly: true, freshSession: true`；绝不把 `dsh` 派作 L1 唯一单兵。',
    '',
    '仅输出如下 JSON（严禁任何额外文字或解释）：',
    '{"needOrchestration":true,"difficulty":"L1|L2|L3","intentSummary":"18字内意图标题","projectKey":"匹配的projectKey或空","mode":"single|review|dag|parallel","useWorktree":false,"selectedAgents":["agentId"],"recommendedModel":"单工位时推荐的modelId","reason":"45字内说明为何编排或为何单兵、以及选人选模依据","tasks":[{"id":"t1","title":"步骤名","agentId":"agentId","modelOverride":"该Agent下的模型ID","role":"plan|worker|parallel_module|test|review","prompt":"给该独立会话的具体执行指令","dependsOn":[],"readonly":false,"freshSession":true}]}',
    '（注：单工位 `mode="single"` 时 `tasks` 填 `[]`；凡 `needOrchestration=true` 时请尽量填写清晰的 `tasks` 列表，方便用户与工作台直接按工位执行）'
  ].join('\n');

  if (typeof llmTriageRunner === 'function') {
    try {
      const injected = await llmTriageRunner({
        prompt,
        triagePrompt,
        matchedProject,
        isDefaultFallback,
        candidateProjects,
        affinities,
        config,
        warRoomCfg,
        triageModel
      });
      const latencyMs = Date.now() - startedAt;
      if (injected && typeof injected === 'object') {
        return { plan: injected, meta: { ...metaBase, latencyMs, ok: true } };
      }
      return { plan: null, meta: { ...metaBase, latencyMs, ok: false, fallbackReason: 'empty_runner_result' } };
    } catch (err) {
      const latencyMs = Date.now() - startedAt;
      return { plan: null, meta: { ...metaBase, latencyMs, ok: false, fallbackReason: `runner_error:${err?.message || 'unknown'}` } };
    }
  }

  let sessionId = '';
  let timer = null;
  try {
    const triagePromise = (async () => {
      const sendRes = await agyAcp.sendPrompt({
        agentId: commander.id,
        agentConfig: commander,
        modelOverride: triageModel,
        approvalLevel: 'readonly',
        cwd: isDefaultFallback
          ? (config.defaultWorkspace || os.homedir())
          : (matchedProject?.dir || config.defaultWorkspace || os.homedir()),
        text: triagePrompt,
        threadContext: {
          audience: 'owner_console',
          callerRole: 'owner',
          agentId: commander.id,
          internalTriage: true,
          approvalLevel: 'readonly'
        },
        onSessionId: sid => {
          sessionId = sid;
          registerInternalTriageSession(commander.id, sid);
        }
      });
      sessionId = sendRes?.sessionId || sessionId || '';
      if (sessionId) {
        registerInternalTriageSession(commander.id, sessionId);
      }
      const turn = await sendRes.promise;
      if (!turn?.ok || !turn.text) {
        return { __failReason: turn?.rateLimited ? 'commander_rate_limited' : (turn?.error || 'empty_commander_response') };
      }
      const parsed = extractJsonObject(turn.text);
      if (!parsed) {
        return { __failReason: 'invalid_commander_json' };
      }
      return parsed;
    })();

    const timeoutPromise = new Promise(resolve => {
      timer = setTimeout(() => resolve({ __failReason: `timeout_${timeoutMs}ms` }), timeoutMs);
    });

    const winner = await Promise.race([triagePromise, timeoutPromise]);
    clearTimeout(timer);
    const latencyMs = Date.now() - startedAt;
    if (winner && winner.__failReason) {
      if (String(winner.__failReason).startsWith('timeout_') && sessionId) {
        void agyAcp.cancelSession(commander.id, sessionId).catch(() => {});
      }
      console.warn(`[War Room Triage] commander fallback (${winner.__failReason}, ${latencyMs}ms, model=${triageModel})`);
      return { plan: null, meta: { ...metaBase, latencyMs, ok: false, fallbackReason: winner.__failReason } };
    }
    if (winner && typeof winner === 'object') {
      console.log(`[War Room Triage] commander decided diff=${winner.difficulty} mode=${winner.mode} orch=${winner.needOrchestration} tasks=${Array.isArray(winner.tasks) ? winner.tasks.length : 0} (${latencyMs}ms, model=${triageModel})`);
      return { plan: winner, meta: { ...metaBase, latencyMs, ok: true } };
    }
    return { plan: null, meta: { ...metaBase, latencyMs, ok: false, fallbackReason: 'invalid_commander_result' } };
  } catch (err) {
    if (timer) clearTimeout(timer);
    const latencyMs = Date.now() - startedAt;
    const reason = `error:${String(err?.message || err).slice(0, 80)}`;
    console.warn(`[War Room Triage] commander exception (${reason}, ${latencyMs}ms)`);
    return { plan: null, meta: { ...metaBase, latencyMs, ok: false, fallbackReason: reason } };
  }
}

/**
 * Main entry: Triage a War Room user mission into an immediately executable dispatch plan.
 */
async function planWarRoomMission({
  rawPrompt = '',
  requestedDir = '',
  requestedProjectKey = '',
  requestedStrategy = 'auto', // 'auto' | 'l1' | 'l2' | 'l3'
  requestedAgentIds = [],
  modelOverrides = {},
  chatType = 'p2p',
  chatName = '',
  allowLlmTriage = true,
  projectOnly = false,
  llmTriageRunner = null,
  config = {},
  state = {},
  projects = [],
  quotaRoster = [],
  existingThreads = []
} = {}) {
  const warRoomCfg = getWarRoomConfig(config, state);
  const enabledAgents = (config.agents || []).filter(a => a && a.enabled !== false);
  const enabledIds = enabledAgents.map(a => a.id);
  const primaryIds = enabledAgents.filter(a => a.tier !== 'AUX').map(a => a.id);
  const quotaMap = new Map((quotaRoster || []).map(q => [q.agentId, q]));

  // 1. Check explicit @agent mentions in prompt
  const mentionParsed = extractMentionedAgents(rawPrompt, enabledIds);
  const explicitAgentIds = (Array.isArray(requestedAgentIds) && requestedAgentIds.length)
    ? requestedAgentIds.filter(id => enabledIds.includes(id))
    : mentionParsed.agentIds;
  const cleanPrompt = mentionParsed.cleanedPrompt || String(rawPrompt || '').trim();

  // 2. Match target local project across all 5 agents' local project registries
  let matchedProject = null;
  let targetDir = '';
  let projectMatchReason = '';
  let projectMatchSource = 'default_workspace';
  let projectMatchConfidence = 'fallback';
  let isDefaultWorkspaceFallback = true;
  let reroutedFromDefault = false;
  let finalPrompt = cleanPrompt;

  if (requestedProjectKey) {
    matchedProject = projectRouter.findProjectByIdentifier(requestedProjectKey, projects);
    if (matchedProject) {
      targetDir = matchedProject.dir;
      projectMatchReason = `手动选定项目「${matchedProject.name}」`;
      projectMatchSource = 'manual_select';
      projectMatchConfidence = 'explicit';
      isDefaultWorkspaceFallback = false;
    }
  }
  if (!matchedProject && requestedDir && requestedDir !== '~') {
    const expanded = projectRouter.expandHome(requestedDir);
    matchedProject = projectRouter.findProjectByIdentifier(expanded, projects);
    targetDir = matchedProject?.dir || expanded;
    projectMatchReason = matchedProject
      ? `指定目录匹配项目「${matchedProject.name}」`
      : `指定工作目录 ${path.basename(targetDir)}`;
    projectMatchSource = 'requested_dir';
    projectMatchConfidence = 'explicit';
    isDefaultWorkspaceFallback = false;
  }
  if (!targetDir && warRoomCfg.autoProjectMatch !== false) {
    const routed = projectRouter.routeMessageToProject({
      text: cleanPrompt,
      chatType,
      chatName,
      projects,
      defaultWorkspace: config.defaultWorkspace,
      ambiguousConfirm: false
    });
    matchedProject = routed.project || null;
    targetDir = routed.dir || config.defaultWorkspace;
    projectMatchReason = routed.reason || '';
    projectMatchSource = routed.source || (routed.decision === 'default' ? 'default_workspace' : 'prompt_intent');
    projectMatchConfidence = routed.confidence || (routed.decision === 'default' ? 'fallback' : 'medium');
    isDefaultWorkspaceFallback = routed.decision === 'default' || projectMatchSource === 'default_workspace';
    if (routed.cleanedPrompt) finalPrompt = routed.cleanedPrompt;
  }
  if (!targetDir) {
    targetDir = projectRouter.expandHome(config.defaultWorkspace || '~');
    projectMatchSource = 'default_workspace';
    projectMatchConfidence = 'fallback';
    isDefaultWorkspaceFallback = true;
  }

  let affinities = projectRouter.computeProjectAgentAffinities(matchedProject, primaryIds, { existingThreads });

  // 2.5. Lightweight project-only preview (0ms, zero hardcoded orchestration guess & zero LLM burn)
  if (projectOnly) {
    const matchedExistingAgents = affinities.filter(a => a.hasProject).map(a => a.agentId);
    return {
      ok: true,
      projectOnly: true,
      prompt: finalPrompt,
      dir: targetDir,
      project: matchedProject
        ? {
            key: matchedProject.key,
            name: matchedProject.name,
            dir: matchedProject.dir,
            existingAgents: matchedExistingAgents
          }
        : null,
      projectName: matchedProject?.name || path.basename(targetDir),
      projectMatchReason,
      projectMatchSource,
      projectMatchConfidence,
      isDefaultWorkspaceFallback,
      reroutedFromDefault: false,
      explicitAgentIds,
      commanderAgentId: warRoomCfg.commanderAgentId || 'antigravity',
      triageSource: explicitAgentIds.length ? 'explicit_mention' : 'commander_pending'
    };
  }

  // 3. Fast-Path when user explicitly named target agent(s)
  let plan = null;
  let triageSource = 'deterministic';

  const explicitMultiSessionSignal = MULTI_SESSION_EXPLICIT_RE.test(finalPrompt);
  if (explicitAgentIds.length === 1) {
    const aid = explicitAgentIds[0];
    const aObj = enabledAgents.find(a => a.id === aid);
    const wantsMultiOnSingleAgent = requestedStrategy === 'l3'
      || requestedStrategy === 'dag'
      || (requestedStrategy === 'auto' && explicitMultiSessionSignal);
    const wantsReviewOnSingleAgent = requestedStrategy === 'l2' || requestedStrategy === 'review';

    if (wantsMultiOnSingleAgent && warRoomCfg.allowSameAgentMultiSession !== false) {
      const cap = Math.max(2, getAgentConcurrencyCap(aid, config, warRoomCfg));
      const subSpecs = extractParallelSubtasks(finalPrompt, Math.min(3, cap));
      const rawTasks = subSpecs.map((sp, idx) => ({
        id: `t${idx + 1}`,
        title: sp.title,
        agentId: aid,
        modelOverride: modelOverrides?.[aid] || selectBestModelForTask(aid, {
          role: idx === 0 ? 'worker' : (sp.role || 'parallel_module'),
          taskText: sp.focusText || sp.title,
          defaultModel: aObj?.defaultModel || ''
        }),
        role: sp.role || 'worker',
        stage: 1,
        prompt: sp.prompt,
        dependsOn: [],
        readonly: false,
        freshSession: true
      }));
      const workerIds = rawTasks.map(t => t.id);
      rawTasks.push({
        id: `t${rawTasks.length + 1}`,
        title: '异构新会话独立复核',
        agentId: aid,
        modelOverride: selectBestModelForTask(aid, {
          role: 'review',
          taskText: finalPrompt,
          preferHeterogeneousFrom: rawTasks[0]?.modelOverride || '',
          defaultModel: aObj?.defaultModel || ''
        }),
        role: 'review',
        stage: 2,
        prompt: `请在全新独立会话中交叉复核前序各并行会话的代码变更一致性与边界安全：\n${finalPrompt}`,
        dependsOn: workerIds,
        readonly: true,
        freshSession: true
      });
      plan = {
        difficulty: 'L3',
        mode: 'dag',
        useWorktree: true,
        selectedAgents: [aid],
        tasks: rawTasks,
        intentSummary: finalPrompt.slice(0, 36),
        reason: `点名 ${aObj?.name || aid} 多开 ${rawTasks.length} 个独立会话（按子任务自动搭配专长模型并行 + 异构复核）`
      };
      triageSource = 'explicit_mention';
    } else if (wantsReviewOnSingleAgent) {
      const buildMod = modelOverrides?.[aid] || selectBestModelForTask(aid, {
        role: 'worker',
        taskText: finalPrompt,
        defaultModel: aObj?.defaultModel || ''
      });
      const revMod = selectBestModelForTask(aid, {
        role: 'review',
        taskText: finalPrompt,
        preferHeterogeneousFrom: buildMod,
        defaultModel: aObj?.defaultModel || ''
      });
      plan = {
        difficulty: 'L2',
        mode: 'review',
        useWorktree: true,
        selectedAgents: [aid],
        seatModels: { build: buildMod, review: revMod },
        tasks: [
          {
            id: 'build',
            title: '代码实现与自测',
            agentId: aid,
            modelOverride: buildMod,
            role: 'worker',
            stage: 1,
            prompt: finalPrompt,
            dependsOn: [],
            readonly: false,
            freshSession: true
          },
          {
            id: 'review',
            title: '同端异模新会话审查',
            agentId: aid,
            modelOverride: revMod,
            role: 'review',
            stage: 2,
            prompt: `请在干净新会话中用异构模型审查前序实现的正确性与边界条件：\n${finalPrompt}`,
            dependsOn: ['build'],
            readonly: true,
            freshSession: true
          }
        ],
        intentSummary: finalPrompt.slice(0, 36),
        reason: `点名 ${aObj?.name || aid} 双开会话闭环：${getModelDisplayLabel(aid, buildMod)} 开发 + ${getModelDisplayLabel(aid, revMod)} 独立审查`
      };
      triageSource = 'explicit_mention';
    } else if (requestedStrategy === 'auto' || requestedStrategy === 'l1' || requestedStrategy === 'single') {
      const chosenMod = modelOverrides?.[aid] || selectBestModelForTask(aid, {
        role: isNonMutatingQuery(finalPrompt) ? 'fast_scan' : (BULK_OFFLOAD_RE.test(finalPrompt) ? 'bulk' : 'worker'),
        taskText: finalPrompt,
        defaultModel: aObj?.defaultModel || ''
      });
      plan = {
        difficulty: 'L1',
        mode: 'single',
        useWorktree: false,
        selectedAgents: [aid],
        recommendedModel: chosenMod,
        tasks: null,
        intentSummary: finalPrompt.slice(0, 36),
        reason: `直派点名实例 ${aObj?.name || aid} (${getModelDisplayLabel(aid, chosenMod)})`
      };
      triageSource = 'explicit_mention';
    }
  } else if (explicitAgentIds.length > 1) {
    const mode = requestedStrategy === 'review' || requestedStrategy === 'l2'
      ? 'review'
      : (requestedStrategy === 'parallel' ? 'parallel' : 'dag');
    plan = {
      difficulty: mode === 'review' ? 'L2' : 'L3',
      mode,
      useWorktree: mode !== 'parallel',
      selectedAgents: explicitAgentIds,
      tasks: null,
      intentSummary: finalPrompt.slice(0, 36),
      reason: `按点名组合 (${explicitAgentIds.join(' + ')}) 启动 ${mode.toUpperCase()} 协同`
    };
    triageSource = 'explicit_mention';
  }

  // 4. Commander Agent Autonomous Orchestration Triage (when autoTriage is enabled & not explicitly fixed)
  let llmTriageAttempted = false;
  let triageMeta = {
    commanderAgentId: warRoomCfg.commanderAgentId || 'antigravity',
    model: String(warRoomCfg.triageModel || 'gemini-2.5-flash').trim() || 'gemini-2.5-flash',
    latencyMs: 0,
    fallbackReason: '',
    usedCommander: false
  };

  if (!plan && allowLlmTriage && warRoomCfg.autoTriage !== false && requestedStrategy === 'auto') {
    llmTriageAttempted = true;
    const llmOutcome = await runAntigravityLlmTriage({
      prompt: finalPrompt,
      matchedProject,
      isDefaultFallback: isDefaultWorkspaceFallback,
      candidateProjects: projects,
      affinities,
      config,
      warRoomCfg,
      quotaMap,
      timeoutMs: warRoomCfg.triageTimeoutMs || 25000,
      llmTriageRunner
    });
    const llmPlan = llmOutcome?.plan || null;
    if (llmOutcome?.meta) {
      triageMeta = { ...triageMeta, ...llmOutcome.meta };
    }

    if (llmPlan) {
      // Allow Commander triage to refine / pre-route project match if user didn't explicitly lock directory
      if (!requestedDir && !requestedProjectKey && llmPlan.projectKey) {
        const refined = projectRouter.findProjectByIdentifier(llmPlan.projectKey, projects);
        if (refined) {
          const prevCanon = projectRouter.canonicalizeDir(targetDir);
          const nextCanon = projectRouter.canonicalizeDir(refined.dir);
          const wasDefault = isDefaultWorkspaceFallback;
          matchedProject = refined;
          targetDir = refined.dir;
          affinities = projectRouter.computeProjectAgentAffinities(matchedProject, primaryIds, { existingThreads });
          projectMatchSource = 'antigravity_llm';
          projectMatchConfidence = 'high';
          isDefaultWorkspaceFallback = false;
          if (wasDefault && prevCanon !== nextCanon) {
            reroutedFromDefault = true;
            projectMatchReason = `主控参谋预排从默认目录分流至本地项目「${refined.name}」`;
          } else {
            projectMatchReason = `主控参谋匹配本地项目「${refined.name}」`;
          }
        }
      }

      const rawTasks = Array.isArray(llmPlan.tasks) ? llmPlan.tasks : [];
      const validSelected = (Array.isArray(llmPlan.selectedAgents) ? llmPlan.selectedAgents : [])
        .filter(id => enabledIds.includes(id) && isAgentHealthy(id, config, quotaMap));

      // Respect Commander's orchestration decision directly (never let hardcoded L1/regex rules veto it!)
      let safeAgents = [...validSelected];
      let preTasks = null;
      if (rawTasks.length > 0) {
        preTasks = normalizeAndGuardPlannedTasks(rawTasks, {
          fallbackPrompt: finalPrompt,
          affinities,
          config,
          warRoomCfg,
          quotaMap,
          enabledIds
        });
        for (const t of preTasks) {
          if (!safeAgents.includes(t.agentId)) safeAgents.push(t.agentId);
        }
      }

      const rawMode = String(llmPlan.mode || '').toLowerCase();
      const hasMultiTasks = Array.isArray(preTasks) && preTasks.length > 1;
      const hasReviewTask = Array.isArray(preTasks) && preTasks.some(t => t.role === 'review' || t.kind === 'review');
      const commanderWantsOrchestration = llmPlan.needOrchestration === true
        || hasMultiTasks
        || ['review', 'dag', 'parallel', 'serial'].includes(rawMode)
        || safeAgents.length > 1;

      let mode = 'single';
      if (commanderWantsOrchestration) {
        if (['review', 'dag', 'parallel', 'serial'].includes(rawMode)) {
          mode = rawMode;
        } else if (hasMultiTasks) {
          mode = (preTasks.length === 2 && hasReviewTask) ? 'review' : 'dag';
        } else {
          mode = safeAgents.length >= 3 ? 'dag' : 'review';
        }
      }

      // Normalize difficulty to stay consistent with Commander's actual orchestration topology
      let diff = ['L1', 'L2', 'L3'].includes(String(llmPlan.difficulty || '').toUpperCase())
        ? String(llmPlan.difficulty).toUpperCase()
        : '';
      if (!commanderWantsOrchestration) {
        diff = 'L1';
      } else if (!diff || diff === 'L1') {
        const seatCount = Math.max(preTasks ? preTasks.length : 0, safeAgents.length);
        diff = (mode === 'review' && seatCount <= 2) ? 'L2' : (seatCount >= 3 ? 'L3' : 'L2');
      }

      // Safety-only guard: never leave an empty seat or burn quota-protected DSH as sole L1 worker
      if (mode === 'single' && warRoomCfg.protectDshQuota && safeAgents.length === 1 && safeAgents[0] === 'dsh') {
        safeAgents = [pickBestAgentInTier(['claude-code', 'codex-worker'], affinities, config, quotaMap, ['antigravity', 'codex-personal'])];
      }
      if (!safeAgents.length) {
        safeAgents = [pickBestAgentInTier(['claude-code', 'codex-worker'], affinities, config, quotaMap, ['antigravity', 'codex-personal'])];
      }

      // If Commander chose single mode with 1 task entry, inherit its agent/model cleanly without spawning multi-step collab
      let singleSeatModel = llmPlan.recommendedModel || '';
      if (mode === 'single' && Array.isArray(preTasks) && preTasks.length === 1) {
        safeAgents = [preTasks[0].agentId];
        if (!singleSeatModel && preTasks[0].modelOverride) singleSeatModel = preTasks[0].modelOverride;
        preTasks = null;
      }

      const recL1Model = mode === 'single'
        ? normalizeModelForAgent(
            safeAgents[0],
            singleSeatModel || selectBestModelForTask(safeAgents[0], {
              role: isNonMutatingQuery(finalPrompt) ? 'fast_scan' : 'worker',
              taskText: finalPrompt,
              defaultModel: enabledAgents.find(a => a.id === safeAgents[0])?.defaultModel || ''
            })
          )
        : '';

      plan = {
        difficulty: diff,
        mode,
        useWorktree: mode !== 'single' ? (llmPlan.useWorktree !== false) : false,
        selectedAgents: safeAgents,
        recommendedModel: recL1Model || undefined,
        tasks: mode !== 'single' ? preTasks : null,
        intentSummary: String(llmPlan.intentSummary || finalPrompt.slice(0, 32)).slice(0, 42),
        reason: String(llmPlan.reason || `主控 Agent 自主判定为 ${diff} (${mode})`).slice(0, 140)
      };
      triageSource = 'antigravity_llm';
      triageMeta.usedCommander = true;
      triageMeta.fallbackReason = '';
    }
  }

  // 5. Offline / Emergency Fallback (used ONLY when allowLlmTriage=false, explicit l1/l2/l3, or Commander unavailable)
  if (!plan) {
    plan = heuristicTriage({
      prompt: finalPrompt,
      requestedStrategy,
      project: matchedProject,
      affinities,
      config,
      warRoomCfg,
      quotaMap
    });
    triageSource = llmTriageAttempted ? 'heuristic_fallback' : 'heuristic_fast';
    if (llmTriageAttempted && triageMeta.fallbackReason) {
      plan.reason = `主控暂不可用（${triageMeta.fallbackReason}），已兜底：${plan.reason}`;
    }
  }

  // 5.5. Advisory Token Economics (NEVER overrides Commander's own orchestration decision!)
  // Only applies silent heuristic offload when falling back to deterministic triage (not Commander LLM or explicit @mentions).
  const primaryOwnerForEcon = resolvePrimaryProjectOwner(affinities, config, warRoomCfg, quotaMap);
  let planEconomics = tokenEconomy.evaluatePlanEconomics({
    prompt: finalPrompt,
    mode: plan.mode,
    difficulty: plan.difficulty,
    selectedAgents: plan.selectedAgents,
    tasks: plan.tasks,
    primaryOwnerId: primaryOwnerForEcon?.agentId || '',
    config
  });

  if (
    requestedStrategy === 'auto'
    && triageSource !== 'explicit_mention'
    && triageSource !== 'antigravity_llm'
    && warRoomCfg.autoEconomize !== false
  ) {
    if (
      plan.mode === 'review'
      && Array.isArray(plan.selectedAgents)
      && plan.selectedAgents.length >= 2
      && plan.selectedAgents.filter(aid => tokenEconomy.inferTierForAgent(aid, '', config) === 'T1').length >= 2
      && isAgentHealthy('dsh', config, quotaMap)
    ) {
      plan.selectedAgents = [plan.selectedAgents[0], 'dsh'];
      if (Array.isArray(plan.tasks) && plan.tasks.length >= 2) {
        const dshObj = enabledAgents.find(a => a.id === 'dsh');
        plan.tasks = plan.tasks.map((t, idx) => (idx === plan.tasks.length - 1 || t.role === 'review'
          ? { ...t, agentId: 'dsh', modelOverride: dshObj?.defaultModel || '' }
          : t));
      }
      plan.reason = `${plan.reason}（已静默指派 DSH 异构审查把关，免除重复 SOTA 审查消耗）`;
      planEconomics = {
        ...tokenEconomy.evaluatePlanEconomics({
          prompt: finalPrompt,
          mode: plan.mode,
          difficulty: plan.difficulty,
          selectedAgents: plan.selectedAgents,
          tasks: plan.tasks,
          primaryOwnerId: primaryOwnerForEcon?.agentId || '',
          config
        }),
        economized: true,
        economizeAction: 'routed_reviewer_to_dsh'
      };
    } else if (plan.mode !== 'review' && planEconomics.shouldCollapseToSingle) {
      const econAid = planEconomics.recommendedSingleAgentId;
      const econAgentObj = enabledAgents.find(a => a.id === econAid);
      plan = {
        difficulty: 'L1',
        mode: 'single',
        useWorktree: false,
        selectedAgents: [econAid],
        tasks: null,
        intentSummary: plan.intentSummary,
        reason: `智能单兵直派：交由 ${econAgentObj?.name || econAid} 热缓存一镜到底执行，免去跨工位重复加载`
      };
      planEconomics = {
        ...tokenEconomy.evaluatePlanEconomics({
          prompt: finalPrompt,
          mode: plan.mode,
          difficulty: plan.difficulty,
          selectedAgents: plan.selectedAgents,
          primaryOwnerId: primaryOwnerForEcon?.agentId || '',
          config
        }),
        economized: true,
        economizeAction: 'collapsed_to_single',
        savedPct: planEconomics.sotaSavingPct
      };
    } else if (planEconomics.excessSotaParallelSeats) {
      const affMap = new Map((affinities || []).map(a => [a.agentId, a.affinityScore || 0]));
      const healthyBulks = ['claude-code', 'codex-worker']
        .filter(id => isAgentHealthy(id, config, quotaMap) && tokenEconomy.inferTierForAgent(id, '', config) === 'T3')
        .sort((a, b) => (affMap.get(b) || 0) - (affMap.get(a) || 0));
      if (healthyBulks.length > 0) {
        let keptFirstSota = false;
        let bulkCursor = 0;
        const nextBulk = () => {
          const picked = healthyBulks[bulkCursor % healthyBulks.length];
          bulkCursor++;
          return picked;
        };
        if (Array.isArray(plan.tasks) && plan.tasks.length) {
          plan.tasks = plan.tasks.map(t => {
            const seatTier = tokenEconomy.inferTierForSeat({ agentId: t.agentId, model: t.modelOverride, config });
            if (seatTier === 'T1') {
              if (!keptFirstSota) {
                keptFirstSota = true;
                return t;
              }
              const targetBulk = nextBulk();
              const bulkObj = enabledAgents.find(a => a.id === targetBulk);
              return {
                ...t,
                agentId: targetBulk,
                modelOverride: selectBestModelForTask(targetBulk, {
                  role: t.role || 'parallel_module',
                  taskText: t.prompt || finalPrompt,
                  defaultModel: bulkObj?.defaultModel || ''
                })
              };
            }
            return t;
          });
          plan.selectedAgents = Array.from(new Set(plan.tasks.map(t => t.agentId)));
        } else if (Array.isArray(plan.selectedAgents)) {
          const remapped = [];
          for (const aid of plan.selectedAgents) {
            if (tokenEconomy.inferTierForAgent(aid, '', config) === 'T1') {
              if (!keptFirstSota) {
                keptFirstSota = true;
                remapped.push(aid);
              } else {
                for (const bid of healthyBulks) {
                  if (!remapped.includes(bid)) remapped.push(bid);
                }
              }
            } else if (!remapped.includes(aid)) {
              remapped.push(aid);
            }
          }
          plan.selectedAgents = remapped;
        }
        plan.reason = `${plan.reason}（SOTA 攻坚核心工位，并行子工位已静默分流至 T3 专长模型）`;
        planEconomics = {
          ...tokenEconomy.evaluatePlanEconomics({
            prompt: finalPrompt,
            mode: plan.mode,
            difficulty: plan.difficulty,
            selectedAgents: plan.selectedAgents,
            tasks: plan.tasks,
            primaryOwnerId: primaryOwnerForEcon?.agentId || '',
            config
          }),
          economized: true,
          economizeAction: 'offloaded_secondary_sota_to_t3'
        };
      }
    }
  }

  // 6. Active Same-Repository Write-Lock Guard (Pre-mortem Defense #2):
  // If another active mission is currently running in the exact same Git repository,
  // automatically isolate this new write mission inside a dedicated Git Worktree!
  const activeCanonDirs = collectActiveRepoDirs(existingThreads);
  const targetCanon = projectRouter.canonicalizeDir(targetDir);
  const repoBusy = Boolean(targetCanon && activeCanonDirs.has(targetCanon));
  const isReadOnlyQuery = isNonMutatingQuery(finalPrompt);
  let autoIsolatedConflict = false;

  if (
    warRoomCfg.autoWorktreeOnConflict !== false
    && repoBusy
    && !isReadOnlyQuery
    && isGitRepository(targetDir)
  ) {
    plan.useWorktree = true;
    autoIsolatedConflict = true;
  }

  const nativeProjectId = matchedProject
    ? projectRouter.getAgentNativeProjectId?.(matchedProject, plan.selectedAgents[0])
      || matchedProject.agentRefs?.[plan.selectedAgents[0]]?.projectId
      || matchedProject.agentRefs?.antigravity?.projectId
      || ''
    : '';

  const matchedExistingAgents = affinities.filter(a => a.hasProject).map(a => a.agentId);

  return {
    ok: true,
    prompt: finalPrompt,
    title: plan.intentSummary || finalPrompt.slice(0, 32),
    dir: targetDir,
    project: matchedProject
      ? {
          key: matchedProject.key,
          name: matchedProject.name,
          dir: matchedProject.dir,
          existingAgents: matchedExistingAgents
        }
      : null,
    projectId: nativeProjectId,
    projectName: matchedProject?.name || path.basename(targetDir),
    projectMatchReason,
    projectMatchSource,
    projectMatchConfidence,
    isDefaultWorkspaceFallback,
    reroutedFromDefault,
    affinities,
    difficulty: plan.difficulty,
    mode: plan.mode,
    useWorktree: Boolean(plan.useWorktree),
    autoIsolatedConflict,
    agentIds: plan.selectedAgents,
    recommendedModel: plan.recommendedModel || '',
    seatModels: plan.seatModels || null,
    precomputedTasks: plan.tasks || null,
    modelOverrides: modelOverrides || {},
    economics: planEconomics,
    needOrchestration: plan.mode !== 'single' || (Array.isArray(plan.tasks) && plan.tasks.length > 1) || (plan.selectedAgents?.length || 0) > 1,
    triageSource,
    triageMeta,
    reason: autoIsolatedConflict
      ? `${plan.reason}（检测到同仓库并行任务，已自动开启 Worktree 隔离防覆盖）`
      : plan.reason
  };
}

/**
 * Build a rich, structured 5-part cross-agent continuation ("升舱 / 转交接续") package
 * carrying North-Star goal, live git diff/status, extracted error signals, attempted tool trace,
 * shared repo memory, and compacted conversation history.
 */
function buildCrossAgentHandoffPackage({
  sourceThreadId,
  sourceAgentName,
  targetAgentName,
  dir,
  title,
  messages = [],
  runtimeError = '',
  audience = 'owner_console',
  userInstruction = ''
}) {
  const repoMemoryBlock = dir
    ? repoMemory.buildRepoMemoryPromptBlock(dir, { audience })
    : '';
  return contextEngine.buildStructuredHandoffPackage({
    sourceThreadId,
    sourceAgentName,
    targetAgentName,
    dir,
    title,
    messages,
    runtimeError,
    repoMemoryBlock,
    userInstruction
  });
}

function buildCrossAgentHandoffPrompt(opts = {}) {
  return buildCrossAgentHandoffPackage(opts).prompt;
}

/**
 * Zero-Token Cross-Agent Project Context Pulse:
 * Automatically synthesizes recent sessions from OTHER agents in the same repo,
 * recent git commits/status, and `.co_agents/REPO_MEMORY.md` facts into `<agent_recent_sessions>`
 * (which all 5 connectors natively strip from UI chat bubbles & titles while feeding full context to the model).
 * Strictly returns '' for `external_group` or tainted turns.
 */
function buildCrossAgentProjectPulse({
  dir = '',
  projectName = '',
  targetAgentId = '',
  existingThreads = [],
  config = {},
  audience = 'owner_console',
  taintedExternal = false,
  maxChars = 2200
} = {}) {
  if (!dir || dir === '~' || audience === 'external_group' || taintedExternal) {
    return '';
  }
  const targetCanon = projectRouter.canonicalizeDir(dir);
  if (!targetCanon) return '';

  const agentNameMap = new Map((config.agents || []).map(a => [a.id, a.name || a.id]));
  const sections = [];

  // 1. Shared Repository Core Memory (.co_agents/REPO_MEMORY.md)
  const memInfo = repoMemory.readRepoMemory(dir);
  if (memInfo.exists && Array.isArray(memInfo.facts) && memInfo.facts.length > 0) {
    const coreLines = memInfo.facts
      .slice(0, 10)
      .map(f => `- [${f.section}] ${repoMemory.scrubSecrets(f.text)}`)
      .join('\n');
    if (coreLines) {
      sections.push(`【项目共享速查卡 (.co_agents/REPO_MEMORY.md)】\n${coreLines}`);
    }
  }

  // 2. Recent Cross-Agent Activity in this exact repository
  const repoThreads = (existingThreads || [])
    .filter(t => t && t.dir && t.dir !== '~' && projectRouter.canonicalizeDir(t.dir) === targetCanon)
    .sort((a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || ''));

  // Prioritize threads from OTHER agents so cross-agent context transfers seamlessly, plus recent threads overall
  const crossThreads = repoThreads.filter(t => !(t.agentIds || []).includes(targetAgentId)).slice(0, 4);
  const sameThreads = repoThreads.filter(t => (t.agentIds || []).includes(targetAgentId)).slice(0, 2);
  const picked = [...crossThreads, ...sameThreads]
    .sort((a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || ''))
    .slice(0, 5);

  if (picked.length > 0) {
    const lines = picked.map(t => {
      const who = (t.agentIds || []).map(id => agentNameMap.get(id) || id).join('+');
      const age = formatAgeLabel(Date.parse(t.updatedAt || '') || 0);
      const cleanTitle = repoMemory.scrubSecrets(String(t.title || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 48);
      const cleanPrev = repoMemory.scrubSecrets(String(t.preview || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 110);
      return `- [${age} · ${who}] ${cleanTitle}${cleanPrev && cleanPrev !== cleanTitle ? ' — ' + cleanPrev : ''}`;
    });
    sections.push(`【本仓库近期跨 Agent 会话脉络】\n${lines.join('\n')}`);
  }

  // 3. Fast Read-Only Git Trajectory (last 4 commits + working tree summary)
  if (isGitRepository(dir)) {
    try {
      const logOut = execFileSync('git', ['-C', dir, 'log', '-n', '4', '--oneline'], {
        timeout: 600,
        stdio: ['ignore', 'pipe', 'ignore']
      }).toString('utf8').trim();
      const stOut = execFileSync('git', ['-C', dir, 'status', '--short'], {
        timeout: 600,
        stdio: ['ignore', 'pipe', 'ignore']
      }).toString('utf8').trim();
      const stLines = stOut ? stOut.split(/\r?\n/).slice(0, 8).join('\n') : '';
      const gitParts = [];
      if (logOut) gitParts.push(`最近提交:\n${logOut}`);
      if (stLines) gitParts.push(`未提交变更摘要:\n${stLines}`);
      if (gitParts.length) {
        sections.push(`【Git 实时快照】\n${repoMemory.scrubSecrets(gitParts.join('\n'))}`);
      }
    } catch {}
  }

  if (!sections.length) return '';
  let body = sections.join('\n\n');
  if (body.length > maxChars) body = body.slice(0, maxChars) + '…';
  const label = projectName || path.basename(dir);
  return `<agent_recent_sessions>\n以下为本地项目「${label}」的跨 Agent 共享记忆与近期开发脉络（供快速定位上下文，无需重复全仓盲搜）：\n\n${body}\n</agent_recent_sessions>`;
}

module.exports = {
  PROJECT_CONTEXT_QUERY_RE,
  BULK_OFFLOAD_RE,
  setInternalSessionListener,
  registerInternalTriageSession,
  isInternalTriageSession,
  extractMentionedAgents,
  extractParallelSubtasks,
  normalizeAndGuardPlannedTasks,
  collectActiveRepoDirs,
  isGitRepository,
  resolvePrimaryProjectOwner,
  buildCandidateProjectsPromptDesc,
  heuristicTriage,
  planWarRoomMission,
  buildCrossAgentProjectPulse,
  buildCrossAgentHandoffPackage,
  buildCrossAgentHandoffPrompt
};
