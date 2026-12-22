'use strict';

/**
 * Co_Agents Office Session Consolidator
 * -------------------------------------------------------------------------
 * Ensures each multi-agent collaborative workflow (`collabThread`) appears as
 * strictly ONE multi-workstation office in the Task Office lobby:
 *  1. Indexes all subordinate step native session IDs (`step.sessionId` / `step.allSessionIds`)
 *  2. Identifies internal orchestration sessions (Antigravity Commander triage, scheduled Bots)
 *     and historical orphaned sub-step sessions via deterministic prompt/title fingerprints
 *  3. Aggregates live child broker approvals/questions and streaming progress up to the parent
 *     multi-workstation office and exact workstation `stepId`
 */

const INTERNAL_TRIAGE_RE = /你是\s*Co_Agents\s*作战室总参谋。请不要调用任何工具/;
const INTERNAL_BOT_TITLE_RE = /^Bot\s*·\s*\S+/;
const INTERNAL_BOT_PROMPT_RE = /你正在以常驻\s*Bot「[^」]+」的身份执行任务/;
const COLLAB_WORKER_TITLE_RE = /^协同工作目录：\s*\S+/;
const COLLAB_WORKER_BODY_RE = /协同工作目录：\s*[^\n]*（任务\s*ID:\s*collab-/;
const COLLAB_LEADER_TITLE_RE = /^你是本次(?:多\s*Agent\s*)?协同任务的\s*Leader/;
const COLLAB_LEADER_BODY_RE = /你是本次(?:多\s*Agent\s*)?协同任务的\s*Leader[（，]/;
const COLLAB_REVIEW_RE = /你是(?:异构|独立)\s*Code\s*Reviewer（第\s*\d+\/\d+\s*轮审查/;

function stripLeadingContextTags(text) {
  let s = String(text || '').trim();
  // Strip optional leading <repo_memory> or <agent_recent_sessions> blocks (including truncated titles)
  s = s.replace(/^(?:<(?:repo_memory|agent_recent_sessions)\b[\s\S]*?<\/(?:repo_memory|agent_recent_sessions)>\s*)+/i, '');
  s = s.replace(/^<(?:repo_memory|agent_recent_sessions)\b[^>]*>[\s\S]*?(?=协同工作目录：|你是本次|你是异构)/i, '');
  return s.trim();
}

function collectStepSessionIds(step) {
  if (!step || typeof step !== 'object') return [];
  const out = [];
  const seen = new Set();
  const push = val => {
    const v = String(val || '').trim();
    if (v && !seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  };
  push(step.sessionId);
  if (Array.isArray(step.allSessionIds)) {
    for (const sid of step.allSessionIds) push(sid);
  }
  return out;
}

// Only server-constructed arrays carry provenance. A JSON request may include
// a field named _childThreadIds, but cannot manufacture this association.
const trustedRoutes = new WeakMap();

function orderedSteps(thread) {
  return [...(thread.steps || [])].sort((a, b) =>
    Number(b?.state === 'active') - Number(a?.state === 'active'));
}

function collectCollabChildThreadIds(collabThread) {
  if (!collabThread || typeof collabThread !== 'object') return [];
  const routes = new Map();
  const steps = orderedSteps(collabThread);
  for (const step of steps) {
    const aid = String(step?.agentId || '').trim();
    if (!aid) continue;
    for (const sid of collectStepSessionIds(step)) {
      const tid = `${aid}:${sid}`;
      if (!routes.has(tid)) routes.set(tid, step.id || '');
    }
  }
  const delegated = collabThread.delegatedThreadIds;
  for (const raw of Array.isArray(delegated) ? delegated : []) {
    const tid = String(raw || '').trim();
    if (tid && !routes.has(tid)) routes.set(tid, steps[0]?.id || '');
  }
  const ids = [...routes.keys()];
  if (collabThread.id) trustedRoutes.set(ids, { parentId: collabThread.id, routes });
  return ids;
}

function getTrustedChildRoutes(ids, parentId) {
  const info = trustedRoutes.get(ids);
  return info && info.parentId === parentId ? info.routes : null;
}

function buildCollabChildIndex(collabThreads = []) {
  const byFullId = new Map();
  const byRawId = new Map();
  const collabTitles = [];
  const seenTitlePrefixes = new Set();

  for (const thread of collabThreads || []) {
    if (!thread || typeof thread !== 'object') continue;
    const cleanThreadTitle = String(thread.title || '').trim();
    if (cleanThreadTitle.length >= 3) {
      const prefix = `${cleanThreadTitle} · `;
      if (!seenTitlePrefixes.has(prefix)) {
        seenTitlePrefixes.add(prefix);
        collabTitles.push({ id: thread.id, title: cleanThreadTitle, prefix });
      }
    }

    for (const step of orderedSteps(thread)) {
      const aid = String(step?.agentId || '').trim();
      for (const sid of collectStepSessionIds(step)) {
        if (!byRawId.has(sid)) {
          byRawId.set(sid, { thread, step });
        }
        if (aid) {
          const fullId = `${aid}:${sid}`;
          if (!byFullId.has(fullId)) {
            byFullId.set(fullId, { thread, step });
          }
        }
      }
    }

    if (Array.isArray(thread.delegatedThreadIds)) {
      const activeStep = (thread.steps || []).find(s => s?.state === 'active') || (thread.steps || [])[0] || null;
      for (const rawDelegated of thread.delegatedThreadIds) {
        const dtid = String(rawDelegated || '').trim();
        if (!dtid) continue;
        if (!byFullId.has(dtid)) {
          byFullId.set(dtid, { thread, step: activeStep });
        }
        const colon = dtid.indexOf(':');
        const rawPart = colon !== -1 ? dtid.slice(colon + 1) : dtid;
        if (rawPart && !byRawId.has(rawPart)) {
          byRawId.set(rawPart, { thread, step: activeStep });
        }
      }
    }
  }

  return { byFullId, byRawId, collabTitles };
}

function resolveCollabParentForChild(childThreadId, collabThreads = [], broker = null) {
  const tid = String(childThreadId || '').trim();
  if (!tid) return null;
  const ctx = broker?.getThreadContext?.(tid) || null;
  if (ctx?.parentThreadId) {
    const parent = (collabThreads || []).find(t => t && t.id === ctx.parentThreadId);
    if (parent) {
      const step = (parent.steps || []).find(s => s.id === ctx.stepId)
        || buildCollabChildIndex([parent]).byFullId.get(tid)?.step
        || orderedSteps(parent).find(s => s.agentId === ctx.agentId)
        || null;
      return { thread: parent, step };
    }
    return null;
  }
  const idx = buildCollabChildIndex(collabThreads);
  // An identical raw session ID in another agent is not the same child.
  return idx.byFullId.get(tid) || (!tid.includes(':') && idx.byRawId.get(tid)) || null;
}

function isOrchestrationSubordinateOrInternalSession(t, { collabIndex = null, internalSessionSet = null, broker = null } = {}) {
  if (!t || t.type === 'collab') return false;

  // 0. Native agent-internal subagent / sidechain / child delegation session
  if (
    t.isSubagent === true
    || Number(t.delegationDepth) > 0
    || String(t.origin || '').trim().toLowerCase() === 'subagent'
    || Boolean(String(t.parentSessionId || t.parentThreadId || '').trim())
  ) {
    return true;
  }

  const tid = String(t.id || '').trim();
  const colon = tid.indexOf(':');
  const rawCandidates = [
    t.rawId,
    colon !== -1 ? tid.slice(colon + 1) : '',
    t.codexSessionId,
    t.claudeSessionId,
    t.agConversationId,
    t.dshSessionId
  ].map(x => String(x || '').trim()).filter(Boolean);

  // 1. Exact Collab step child session match
  if (collabIndex) {
    if (tid && collabIndex.byFullId.has(tid)) return true;
    for (const rid of rawCandidates) {
      if (collabIndex.byRawId.has(rid)) return true;
    }
  }

  // 2. Exact internal session registry match (War Room Commander triage / background Bots)
  if (internalSessionSet) {
    if (tid && internalSessionSet.has(tid)) return true;
    for (const rid of rawCandidates) {
      if (internalSessionSet.has(rid)) return true;
    }
  }

  // 3. Broker persisted threadContext provenance match
  if (tid && broker?.getThreadContext) {
    const ctx = broker.getThreadContext(tid);
    if (ctx && (ctx.parentThreadId || ctx.internalTriage || ctx.internalBot)) {
      return true;
    }
  }

  // 4. Deterministic orchestration prompt & title fingerprints (cleans up historical shadow 1-seat offices)
  const title = String(t.title || '').trim();
  const preview = String(t.preview || '').trim();
  const combined = `${title}\n${preview}`;
  const cleanTitle = stripLeadingContextTags(title);

  if (INTERNAL_TRIAGE_RE.test(combined)) return true;
  if (INTERNAL_BOT_TITLE_RE.test(cleanTitle) || INTERNAL_BOT_PROMPT_RE.test(combined)) return true;
  if (COLLAB_WORKER_TITLE_RE.test(cleanTitle) || COLLAB_WORKER_BODY_RE.test(combined)) return true;
  if (COLLAB_LEADER_TITLE_RE.test(cleanTitle) || COLLAB_LEADER_BODY_RE.test(combined)) return true;
  if (COLLAB_REVIEW_RE.test(cleanTitle) || COLLAB_REVIEW_RE.test(combined)) return true;

  if (title && collabIndex?.collabTitles?.length) {
    for (const ct of collabIndex.collabTitles) {
      if (title.startsWith(ct.prefix) && title.length > ct.prefix.length) {
        return true;
      }
    }
  }

  return false;
}

function findCollabChildLiveState(collabThread, broker) {
  const interactions = [];
  let stream = null;
  if (!Array.isArray(collabThread?.steps) || !broker) {
    return { interaction: null, interactions, stream };
  }

  const steps = orderedSteps(collabThread);
  const ids = collectCollabChildThreadIds(collabThread);
  const routes = getTrustedChildRoutes(ids, collabThread.id);
  const pending = new Map();
  for (const item of broker.getAllInteractions?.() || []) {
    const tid = item.threadId;
    if (!pending.has(tid)) pending.set(tid, []);
    pending.get(tid).push(item);
    // Newly delegated sessions can register before their parent persists the ID.
    if (!routes?.has(tid) && collabThread.id &&
        broker.getThreadContext?.(tid)?.parentThreadId === collabThread.id && !ids.includes(tid)) ids.push(tid);
  }

  for (const tid of ids) {
    const ctx = broker.getThreadContext?.(tid);
    if (ctx?.parentThreadId && ctx.parentThreadId !== collabThread.id) continue;
    const step = steps.find(s => s.id === ctx?.stepId)
      || steps.find(s => s.id === routes?.get(tid))
      || steps.find(s => s.agentId === ctx?.agentId) || steps[0];
    const direct = step && collectStepSessionIds(step).some(sid => `${step.agentId}:${sid}` === tid);
    const label = step?.title || step?.label || step?.id || '';
    const route = {
      stepId: step?.id || '',
      stepLabel: direct ? label : (label ? label + ' · 委托子任务' : '委托子任务'),
      agentId: tid.includes(':') ? tid.split(':')[0] : (step?.agentId || ''),
      childThreadId: tid
    };
    const items = pending.get(tid) || [broker.getInteraction?.(tid)];
    for (const item of items) {
      if (item) interactions.push({ ...item, id: item.requestId || item.id, ...route });
    }
    if (!stream && (!direct || step?.state === 'active')) {
      const st = broker.getStream?.(tid);
      if (st) stream = { ...st, ...route };
    }
  }

  return { interaction: interactions[0] || null, interactions, stream };
}

module.exports = {
  collectStepSessionIds,
  collectCollabChildThreadIds,
  getTrustedChildRoutes,
  buildCollabChildIndex,
  resolveCollabParentForChild,
  isOrchestrationSubordinateOrInternalSession,
  findCollabChildLiveState
};
