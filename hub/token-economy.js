'use strict';

/**
 * Co_Agents Token Economy Engine v2.2 — SOTA-First Cost Weighting & Interaction-Tax Anti-Over-Orchestration
 * -------------------------------------------------------------------------
 * 1. Dual-Source Usage Normalization (`normalizeUsage` / `estimateTurnUsage`):
 *    - Prioritizes native protocol usage (`stream-json`, Codex `turn.completed`/rollout, ACP `result.usage`).
 *    - Falls back to calibrated CJK/ASCII deterministic token estimation (`source: 'estimated'`).
 *
 * 2. SOTA-First Asymmetric Cost Accounting:
 *    - Distinguishes scarce T1 SOTA models (`antigravity`, `codex-personal`, weight = 1.0) from
 *      quota-protected T2 review (`dsh`, weight = 0.12) and abundant T3 Bulk models (`claude-code` Doubao,
 *      `codex-worker` DeepSeek, weight = 0.06).
 *    - Computes Cache-Adjusted Net Tokens (`uncachedInput * 1.0 + cachedInput * 0.1 + output * 3.0`)
 *      so 95%-cached turns are accurately costed vs expensive uncached cold starts.
 *
 * 3. Core Task Cost vs Multi-Agent Interaction Tax (`coreNetTokens` vs `interactionNetTokens`):
 *    - Separates actual task work from coordination/interaction overhead (`plan`, `join`, `review`,
 *      ping-pong rework `round >= 2`, orchestration prompt wrappers, and extra cold-session repo loads).
 *    - Compares multi-agent weighted cost against a Single-Agent Warm-Session Baseline; triggers
 *      economical single-agent convergence or T3 offload whenever interaction tax outweighs single-agent execution.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { inferCostTierForModel } = require('./agent-settings');

const DEFAULT_LEDGER_PATH = path.join(__dirname, 'data', 'token-ledger.json');
const MAX_RECENT_TURNS = 500;
const MAX_TRACKED_THREADS = 250;

const DEFAULT_TASK_BUDGETS = {
  L1: 300000,
  L2: 700000,
  L3: 1800000,
  DEFAULT: 800000
};

// Primary SOTA Cache-Adjusted Net Token Budgets (1 unit = 1 uncached SOTA input token; 10 cached SOTA tokens = 1 unit)
const DEFAULT_SOTA_NET_BUDGETS = {
  L1: 95000,
  L2: 190000,
  L3: 360000,
  DEFAULT: 200000
};

const TIER_COST_WEIGHTS = {
  T1: 1.0,   // SOTA primary focus (Antigravity Opus/Gemini Pro, Codex GPT-Astra Ultra)
  T2: 0.12,  // Quota-protected free GPT heterogeneous review (DSH)
  T3: 0.06,  // Abundant / bulk workhorses (Claude Code Doubao, Codex Worker DeepSeek)
  AUX: 0.08
};

const SOTA_AGENT_IDS = new Set(['antigravity', 'codex-personal']);
const T2_AGENT_IDS = new Set(['dsh']);

const DEFAULT_STAGNATION_TOKENS = 80000;
const DEFAULT_SOTA_STAGNATION_TOKENS = 120000;

let ledgerCache = null;
let loadedLedgerPath = '';

function inferTierForAgent(agentId = '', explicitTier = '', config = null, modelId = '') {
  const cleanModel = String(modelId || '').trim();
  if (cleanModel) {
    const modelTier = inferCostTierForModel(agentId, cleanModel, '');
    if (modelTier && TIER_COST_WEIGHTS[String(modelTier).toUpperCase()] !== undefined) {
      return String(modelTier).toUpperCase();
    }
  }
  if (explicitTier && TIER_COST_WEIGHTS[String(explicitTier).toUpperCase()] !== undefined) {
    return String(explicitTier).toUpperCase();
  }
  const fromCfg = (config?.agents || []).find(a => a && a.id === agentId)?.tier;
  if (fromCfg && TIER_COST_WEIGHTS[String(fromCfg).toUpperCase()] !== undefined) {
    return String(fromCfg).toUpperCase();
  }
  if (SOTA_AGENT_IDS.has(agentId)) return 'T1';
  if (T2_AGENT_IDS.has(agentId)) return 'T2';
  return 'T3';
}

function inferTierForSeat({ agentId = '', model = '', explicitTier = '', config = null } = {}) {
  const cfgAgent = (config?.agents || []).find(a => a && a.id === agentId);
  const effModel = String(model || '').trim();
  return inferTierForAgent(agentId, explicitTier, config, effModel || (explicitTier ? '' : (cfgAgent?.defaultModel || '')));
}

function computeCacheAdjustedNetTokens(usage = {}) {
  const uncachedIn = Math.max(0, Number(usage.inputTokens) || 0);
  const cachedIn = Math.max(0, Number(usage.cachedInputTokens) || 0);
  const out = Math.max(0, Number(usage.outputTokens) || 0);
  return Math.max(0, Math.round(uncachedIn * 1.0 + cachedIn * 0.1 + out * 3.0));
}

function computeWeightedCostUnits(netTokens, tier = 'T3') {
  const w = TIER_COST_WEIGHTS[String(tier || 'T3').toUpperCase()] ?? TIER_COST_WEIGHTS.T3;
  return Math.max(0, Math.round((Number(netTokens) || 0) * w));
}

/**
 * Calibrated CJK + ASCII token estimator used ONLY when native connector usage is unavailable.
 */
function estimateTokensFromText(text) {
  const s = String(text || '');
  if (!s) return 0;
  let cjkCount = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (
      (code >= 0x4E00 && code <= 0x9FFF)
      || (code >= 0x3400 && code <= 0x4DBF)
      || (code >= 0x3000 && code <= 0x303F)
      || (code >= 0xFF00 && code <= 0xFFEF)
    ) {
      cjkCount++;
    }
  }
  const asciiCount = Math.max(0, s.length - cjkCount);
  return Math.max(1, Math.ceil(cjkCount / 1.55 + asciiCount / 3.8));
}

function estimateTurnUsage({ prompt = '', text = '', thinking = '', tools = [] } = {}) {
  const toolText = Array.isArray(tools)
    ? tools.map(t => `${t?.name || ''} ${t?.summary || ''}`).join('\n')
    : '';
  const inputTokens = estimateTokensFromText(prompt);
  const outputTokens = estimateTokensFromText(text) + estimateTokensFromText(thinking) + estimateTokensFromText(toolText);
  return {
    inputTokens,
    cachedInputTokens: 0,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    costUsd: null,
    source: 'estimated'
  };
}

/**
 * Normalize heterogeneous native usage objects (Claude Code / OpenAI Codex / ACP) into a unified schema.
 */
function normalizeUsage(rawUsage, fallbackTexts = null) {
  if (rawUsage && typeof rawUsage === 'object') {
    const uncachedIn = Number(
      rawUsage.inputTokens
      ?? rawUsage.input_tokens
      ?? rawUsage.prompt_tokens
      ?? 0
    ) || 0;
    const cacheRead = Number(
      rawUsage.cachedInputTokens
      ?? rawUsage.cached_input_tokens
      ?? rawUsage.cache_read_input_tokens
      ?? rawUsage.prompt_tokens_details?.cached_tokens
      ?? 0
    ) || 0;
    const cacheCreate = Number(rawUsage.cache_creation_input_tokens ?? 0) || 0;
    const out = Number(
      rawUsage.outputTokens
      ?? rawUsage.output_tokens
      ?? rawUsage.completion_tokens
      ?? 0
    ) || 0;

    const isAnthropicShape = (
      rawUsage.cache_read_input_tokens !== undefined
      || rawUsage.cache_creation_input_tokens !== undefined
    );
    const baseTotalInput = isAnthropicShape
      ? (uncachedIn + cacheCreate + cacheRead)
      : Math.max(uncachedIn, cacheRead);
    const explicitTotal = Number(rawUsage.totalTokens ?? rawUsage.total_tokens ?? 0) || 0;
    // Multi-turn ACP agents (e.g. Antigravity) report cumulative totalTokens across internal tool turns
    // while inputTokens reflects the uncached delta; attribute repeated prefix tokens to implicit cache read.
    const implicitCacheRead = (cacheRead === 0 && explicitTotal > (baseTotalInput + out))
      ? (explicitTotal - baseTotalInput - out)
      : 0;
    const effectiveCacheRead = cacheRead + implicitCacheRead;
    const totalInput = baseTotalInput + implicitCacheRead;
    const effectiveUncachedInput = Math.max(0, totalInput - effectiveCacheRead);
    const totalTokens = explicitTotal > 0 ? explicitTotal : (totalInput + out);

    if (totalTokens > 0) {
      const base = {
        inputTokens: effectiveUncachedInput,
        cachedInputTokens: effectiveCacheRead,
        totalInputTokens: totalInput,
        outputTokens: out,
        totalTokens,
        costUsd: typeof rawUsage.costUsd === 'number'
          ? rawUsage.costUsd
          : (typeof rawUsage.total_cost_usd === 'number' ? rawUsage.total_cost_usd : null),
        source: rawUsage.source === 'estimated' ? 'estimated' : 'native'
      };
      base.netTokens = computeCacheAdjustedNetTokens(base);
      return base;
    }
  }

  if (fallbackTexts) {
    const est = estimateTurnUsage(fallbackTexts);
    const base = {
      ...est,
      totalInputTokens: est.inputTokens
    };
    base.netTokens = computeCacheAdjustedNetTokens(base);
    return base;
  }

  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    totalInputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    netTokens: 0,
    costUsd: null,
    source: 'estimated'
  };
}

/**
 * Decompose a single turn's token footprint into Core Task Execution vs Multi-Agent Interaction Tax.
 */
function decomposeInteractionOverhead(normUsage, {
  stepKind = 'worker',
  round = 1,
  priorDistinctSteps = 0,
  isFirstTurnOnStep = true,
  orchestrationOverheadTokens = 0
} = {}) {
  const net = normUsage.netTokens ?? computeCacheAdjustedNetTokens(normUsage);
  const raw = normUsage.totalTokens || 0;

  // 1. Pure coordination steps (Leader plan / Leader join / Cross-Agent review) -> 100% interaction overhead
  if (stepKind === 'plan' || stepKind === 'join' || stepKind === 'review') {
    return {
      interactionTokens: raw,
      coreTokens: 0,
      interactionNetTokens: net,
      coreNetTokens: 0
    };
  }

  // 2. Multi-round ping-pong rework (`round >= 2`) -> ~65% of rework turn is inter-agent review/fix overhead
  if ((Number(round) || 1) >= 2) {
    const interNet = Math.min(net, Math.max(orchestrationOverheadTokens, Math.round(net * 0.65)));
    const interRaw = Math.min(raw, Math.max(orchestrationOverheadTokens, Math.round(raw * 0.65)));
    return {
      interactionTokens: interRaw,
      coreTokens: Math.max(0, raw - interRaw),
      interactionNetTokens: interNet,
      coreNetTokens: Math.max(0, net - interNet)
    };
  }

  // 3. Multi-agent parallel/serial worker #2..#N: orchestration wrapper + duplicate cold repo load tax
  let interIn = Math.min(normUsage.inputTokens || 0, Math.max(0, Number(orchestrationOverheadTokens) || 0));
  if (priorDistinctSteps >= 1 && isFirstTurnOnStep) {
    const remainingUncached = Math.max(0, (normUsage.inputTokens || 0) - interIn);
    // Conservative cold-start duplicate repository context load tax (~up to 18k uncached tokens per extra agent)
    const coldDupTax = Math.min(remainingUncached, 18000);
    interIn += coldDupTax;
  }

  const interNet = Math.min(net, interIn);
  const interRaw = Math.min(raw, interIn);
  return {
    interactionTokens: interRaw,
    coreTokens: Math.max(0, raw - interRaw),
    interactionNetTokens: interNet,
    coreNetTokens: Math.max(0, net - interNet)
  };
}

function createEmptyLedger() {
  return {
    version: 2,
    updatedAt: new Date().toISOString(),
    totals: {
      turns: 0,
      nativeTurns: 0,
      estimatedTurns: 0,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      netTokens: 0,
      weightedCostUnits: 0,
      sotaTokens: 0,
      sotaNetTokens: 0,
      bulkTokens: 0,
      bulkNetTokens: 0,
      interactionTokens: 0,
      interactionNetTokens: 0,
      sotaInteractionNetTokens: 0
    },
    byDay: {},
    byAgent: {},
    byTier: {},
    threads: {},
    recentTurns: []
  };
}

function loadLedger(ledgerPath = DEFAULT_LEDGER_PATH) {
  if (ledgerCache && loadedLedgerPath === ledgerPath) {
    return ledgerCache;
  }
  loadedLedgerPath = ledgerPath;
  try {
    if (fs.existsSync(ledgerPath)) {
      const parsed = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
      if (parsed && typeof parsed === 'object' && parsed.totals) {
        ledgerCache = parsed;
        return ledgerCache;
      }
    }
  } catch {}
  ledgerCache = createEmptyLedger();
  return ledgerCache;
}

function saveLedger(ledger, ledgerPath = DEFAULT_LEDGER_PATH) {
  try {
    fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
    ledger.updatedAt = new Date().toISOString();
    const tmp = `${ledgerPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(ledger, null, 2), 'utf8');
    fs.renameSync(tmp, ledgerPath);
  } catch {}
}

function resetLedgerCache() {
  ledgerCache = null;
  loadedLedgerPath = '';
}

function addBucketMetrics(bucket, usage, { tier = 'T3', split = null } = {}) {
  const normTier = String(tier || 'T3').toUpperCase();
  const isSota = normTier === 'T1';
  const net = usage.netTokens ?? computeCacheAdjustedNetTokens(usage);
  const weighted = computeWeightedCostUnits(net, normTier);
  const interRaw = split?.interactionTokens || 0;
  const interNet = split?.interactionNetTokens || 0;
  const interWeighted = computeWeightedCostUnits(interNet, normTier);

  bucket.turns = (bucket.turns || 0) + 1;
  if (usage.source === 'native') bucket.nativeTurns = (bucket.nativeTurns || 0) + 1;
  else bucket.estimatedTurns = (bucket.estimatedTurns || 0) + 1;
  bucket.inputTokens = (bucket.inputTokens || 0) + usage.inputTokens;
  bucket.cachedInputTokens = (bucket.cachedInputTokens || 0) + usage.cachedInputTokens;
  bucket.outputTokens = (bucket.outputTokens || 0) + usage.outputTokens;
  bucket.totalTokens = (bucket.totalTokens || 0) + usage.totalTokens;
  bucket.netTokens = (bucket.netTokens || 0) + net;
  bucket.weightedCostUnits = (bucket.weightedCostUnits || 0) + weighted;

  if (isSota) {
    bucket.sotaTokens = (bucket.sotaTokens || 0) + usage.totalTokens;
    bucket.sotaNetTokens = (bucket.sotaNetTokens || 0) + net;
    bucket.sotaInteractionNetTokens = (bucket.sotaInteractionNetTokens || 0) + interNet;
  } else {
    bucket.bulkTokens = (bucket.bulkTokens || 0) + usage.totalTokens;
    bucket.bulkNetTokens = (bucket.bulkNetTokens || 0) + net;
  }

  bucket.interactionTokens = (bucket.interactionTokens || 0) + interRaw;
  bucket.interactionNetTokens = (bucket.interactionNetTokens || 0) + interNet;
  bucket.interactionWeightedUnits = (bucket.interactionWeightedUnits || 0) + interWeighted;

  if (typeof usage.costUsd === 'number') {
    bucket.costUsd = Number(((bucket.costUsd || 0) + usage.costUsd).toFixed(6));
  }
}

function computeCacheHitPct(bucket) {
  if (!bucket) return 0;
  const denom = (bucket.inputTokens || 0) + (bucket.cachedInputTokens || 0);
  if (denom <= 0) return 0;
  return Math.round(((bucket.cachedInputTokens || 0) / denom) * 100);
}

function computeDiffFingerprint(diffStat = '', changedFiles = []) {
  const raw = `${(changedFiles || []).slice().sort().join('|')}::${String(diffStat || '').trim()}`;
  if (!raw || raw === '::') return 'clean';
  return crypto.createHash('sha1').update(raw).digest('hex').slice(0, 12);
}

/**
 * Record a completed or failed agent turn into the persistent Token Economy Ledger.
 */
function recordTurnUsage({
  threadId = '',
  stepId = '',
  stepKind = 'worker',
  round = 1,
  orchestrationOverheadTokens = 0,
  agentId = 'unknown',
  tier = '',
  model = '',
  difficulty = '',
  usage = null,
  fallbackTexts = null,
  changedFilesCount = null,
  diffFingerprint = ''
} = {}, { ledgerPath = DEFAULT_LEDGER_PATH } = {}) {
  const norm = normalizeUsage(usage, fallbackTexts);
  if (norm.totalTokens <= 0) return { ok: false, skipped: true, usage: norm };

  const ledger = loadLedger(ledgerPath);
  const dayKey = new Date().toISOString().slice(0, 10);
  const normTier = inferTierForAgent(agentId, tier, null, model);

  const existingThread = threadId ? ledger.threads[threadId] : null;
  const existingStepIds = existingThread?.steps ? Object.keys(existingThread.steps) : [];
  const isFirstTurnOnStep = !stepId || !existingThread?.steps?.[stepId];
  const priorDistinctSteps = stepId
    ? existingStepIds.filter(id => id !== stepId).length
    : 0;

  const split = decomposeInteractionOverhead(norm, {
    stepKind,
    round,
    priorDistinctSteps,
    isFirstTurnOnStep,
    orchestrationOverheadTokens
  });

  norm.tier = normTier;
  norm.weightedCostUnits = computeWeightedCostUnits(norm.netTokens, normTier);
  norm.interactionTokens = split.interactionTokens;
  norm.interactionNetTokens = split.interactionNetTokens;

  addBucketMetrics(ledger.totals, norm, { tier: normTier, split });

  if (!ledger.byDay[dayKey]) ledger.byDay[dayKey] = {};
  addBucketMetrics(ledger.byDay[dayKey], norm, { tier: normTier, split });
  const dayKeys = Object.keys(ledger.byDay).sort();
  while (dayKeys.length > 30) {
    delete ledger.byDay[dayKeys.shift()];
  }

  if (!ledger.byAgent[agentId]) ledger.byAgent[agentId] = { agentId, tier: normTier };
  addBucketMetrics(ledger.byAgent[agentId], norm, { tier: normTier, split });

  if (!ledger.byTier[normTier]) ledger.byTier[normTier] = { tier: normTier };
  addBucketMetrics(ledger.byTier[normTier], norm, { tier: normTier, split });

  if (threadId) {
    if (!ledger.threads[threadId]) {
      ledger.threads[threadId] = {
        threadId,
        difficulty: difficulty || '',
        updatedAt: new Date().toISOString(),
        byTier: {},
        steps: {}
      };
    }
    const th = ledger.threads[threadId];
    if (difficulty && !th.difficulty) th.difficulty = difficulty;
    th.updatedAt = new Date().toISOString();
    addBucketMetrics(th, norm, { tier: normTier, split });

    if (!th.byTier[normTier]) th.byTier[normTier] = {};
    addBucketMetrics(th.byTier[normTier], norm, { tier: normTier, split });

    if (stepId) {
      if (!th.steps[stepId]) {
        th.steps[stepId] = {
          stepId,
          stepKind,
          agentId,
          tier: normTier,
          history: []
        };
      }
      const st = th.steps[stepId];
      st.agentId = agentId;
      st.tier = normTier;
      st.stepKind = stepKind || st.stepKind || 'worker';
      addBucketMetrics(st, norm, { tier: normTier, split });
      st.history = (st.history || []).slice(-5);
      st.history.push({
        at: new Date().toISOString(),
        tokens: norm.totalTokens,
        netTokens: norm.netTokens,
        interactionNetTokens: split.interactionNetTokens,
        changedFilesCount,
        diffFingerprint: diffFingerprint || null
      });
    }

    const tEntries = Object.entries(ledger.threads);
    if (tEntries.length > MAX_TRACKED_THREADS) {
      tEntries.sort((a, b) => Date.parse(b[1]?.updatedAt || 0) - Date.parse(a[1]?.updatedAt || 0));
      ledger.threads = Object.fromEntries(tEntries.slice(0, MAX_TRACKED_THREADS));
    }
  }

  ledger.recentTurns.unshift({
    at: new Date().toISOString(),
    threadId: threadId || null,
    stepId: stepId || null,
    stepKind,
    agentId,
    tier: normTier,
    model: model || null,
    ...norm
  });
  ledger.recentTurns = ledger.recentTurns.slice(0, MAX_RECENT_TURNS);

  saveLedger(ledger, ledgerPath);
  return {
    ok: true,
    usage: norm,
    threadUsage: threadId ? getThreadUsage(threadId, { ledgerPath }) : null
  };
}

function getThreadUsage(threadId, { ledgerPath = DEFAULT_LEDGER_PATH } = {}) {
  if (!threadId) return null;
  const ledger = loadLedger(ledgerPath);
  const th = ledger.threads[threadId];
  if (!th) return null;
  const t3Tokens = th.byTier?.T3?.totalTokens || 0;
  const sotaTokens = th.sotaTokens ?? (th.byTier?.T1?.totalTokens || 0);
  const sotaNetTokens = th.sotaNetTokens ?? computeCacheAdjustedNetTokens(th.byTier?.T1 || {});
  const bulkTokens = th.bulkTokens ?? ((th.totalTokens || 0) - sotaTokens);
  const netTokens = th.netTokens ?? computeCacheAdjustedNetTokens(th);
  const interactionNetTokens = th.interactionNetTokens || 0;
  const coreNetTokens = Math.max(0, netTokens - interactionNetTokens);
  const weightedCostUnits = th.weightedCostUnits ?? (
    computeWeightedCostUnits(sotaNetTokens, 'T1')
    + computeWeightedCostUnits(computeCacheAdjustedNetTokens(th.byTier?.T2 || {}), 'T2')
    + computeWeightedCostUnits(computeCacheAdjustedNetTokens(th.byTier?.T3 || {}), 'T3')
  );
  const interactionWeightedUnits = th.interactionWeightedUnits || 0;
  const coreWeightedUnits = Math.max(0, weightedCostUnits - interactionWeightedUnits);
  const stepCount = Object.keys(th.steps || {}).length;
  // Single-agent warm-cache baseline avoids coordination turns + duplicate cold repo loads
  const singleAgentBaselineWeighted = Math.max(8000, coreWeightedUnits);
  const interactionPct = netTokens > 0 ? Math.round((interactionNetTokens / netTokens) * 100) : 0;
  const exceedsSingleAgentCost = (stepCount >= 2 || (th.turns || 0) >= 2)
    && weightedCostUnits > 15000
    && (interactionWeightedUnits >= coreWeightedUnits || weightedCostUnits > Math.round(singleAgentBaselineWeighted * 1.45));

  return {
    threadId,
    turns: th.turns || 0,
    nativeTurns: th.nativeTurns || 0,
    estimatedTurns: th.estimatedTurns || 0,
    inputTokens: th.inputTokens || 0,
    cachedInputTokens: th.cachedInputTokens || 0,
    outputTokens: th.outputTokens || 0,
    totalTokens: th.totalTokens || 0,
    netTokens,
    weightedCostUnits,
    sotaTokens,
    sotaNetTokens,
    sotaInteractionNetTokens: th.sotaInteractionNetTokens || 0,
    bulkTokens,
    bulkNetTokens: th.bulkNetTokens ?? Math.max(0, netTokens - sotaNetTokens),
    interactionTokens: th.interactionTokens || 0,
    interactionNetTokens,
    interactionWeightedUnits,
    coreNetTokens,
    coreWeightedUnits,
    singleAgentBaselineWeighted,
    interactionPct,
    exceedsSingleAgentCost,
    costUsd: th.costUsd ?? null,
    cacheHitPct: computeCacheHitPct(th),
    t3OffloadPct: th.totalTokens > 0 ? Math.round((t3Tokens / th.totalTokens) * 100) : 0,
    sotaSharePct: netTokens > 0 ? Math.round((sotaNetTokens / netTokens) * 100) : 0,
    source: (th.nativeTurns || 0) > 0 && (th.estimatedTurns || 0) === 0
      ? 'native'
      : ((th.nativeTurns || 0) > 0 ? 'mixed' : 'estimated'),
    steps: th.steps || {},
    updatedAt: th.updatedAt
  };
}

function getEconomySummary({ config = {}, ledgerPath = DEFAULT_LEDGER_PATH } = {}) {
  const ledger = loadLedger(ledgerPath);
  const todayKey = new Date().toISOString().slice(0, 10);
  const today = ledger.byDay[todayKey] || {
    turns: 0,
    nativeTurns: 0,
    estimatedTurns: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    netTokens: 0,
    sotaTokens: 0,
    sotaNetTokens: 0,
    bulkTokens: 0,
    interactionNetTokens: 0
  };

  const t3Total = ledger.byTier?.T3?.totalTokens || 0;
  const sotaTotal = ledger.totals?.sotaTokens ?? (ledger.byTier?.T1?.totalTokens || 0);
  const sotaNetTotal = ledger.totals?.sotaNetTokens ?? computeCacheAdjustedNetTokens(ledger.byTier?.T1 || {});
  const allTotal = ledger.totals?.totalTokens || 0;
  const allNet = ledger.totals?.netTokens ?? computeCacheAdjustedNetTokens(ledger.totals || {});
  const budgets = {
    ...DEFAULT_TASK_BUDGETS,
    ...(config?.warRoom?.tokenBudgets || {})
  };
  const sotaNetBudgets = {
    ...DEFAULT_SOTA_NET_BUDGETS,
    ...(config?.warRoom?.sotaNetBudgets || {})
  };

  const todayNet = today.netTokens ?? computeCacheAdjustedNetTokens(today);
  const todaySotaNet = today.sotaNetTokens ?? 0;
  const todayInterNet = today.interactionNetTokens ?? 0;

  return {
    updatedAt: ledger.updatedAt,
    tierWeights: TIER_COST_WEIGHTS,
    today: {
      date: todayKey,
      ...today,
      netTokens: todayNet,
      sotaNetTokens: todaySotaNet,
      interactionPct: todayNet > 0 ? Math.round((todayInterNet / todayNet) * 100) : 0,
      cacheHitPct: computeCacheHitPct(today)
    },
    totals: {
      ...ledger.totals,
      netTokens: allNet,
      sotaTokens: sotaTotal,
      sotaNetTokens: sotaNetTotal,
      cacheHitPct: computeCacheHitPct(ledger.totals),
      t3OffloadPct: allTotal > 0 ? Math.round((t3Total / allTotal) * 100) : 0,
      interactionPct: allNet > 0 ? Math.round(((ledger.totals?.interactionNetTokens || 0) / allNet) * 100) : 0
    },
    byTier: ledger.byTier,
    byAgent: Object.values(ledger.byAgent).sort((a, b) => (b.weightedCostUnits || b.totalTokens || 0) - (a.weightedCostUnits || a.totalTokens || 0)),
    budgets,
    sotaNetBudgets,
    stagnationThresholdTokens: Number(config?.warRoom?.stagnationThresholdTokens) || DEFAULT_STAGNATION_TOKENS
  };
}

/**
 * Pre-Dispatch Plan Economics Evaluator (`evaluatePlanEconomics`):
 * Estimates SOTA vs T3 Bulk net cost and Multi-Agent Interaction Tax BEFORE launching an office.
 * Identifies when multi-agent coordination costs MORE (in SOTA-weighted units) than a single warm-cache agent!
 */
function evaluatePlanEconomics({
  prompt = '',
  mode = 'single',
  difficulty = 'L1',
  selectedAgents = [],
  tasks = null,
  primaryOwnerId = '',
  config = {}
} = {}) {
  const cleanPrompt = String(prompt || '').trim();
  const promptTok = estimateTokensFromText(cleanPrompt);
  const explicitMultiModule = /(?:全栈|多模块|前后端|同时修改|并行开发|拆解成|分阶段|多个子系统|multi-agent)/i.test(cleanPrompt);
  const explicitReviewIntent = /(?:review|审查|评审|复核)/i.test(cleanPrompt);

  // Build normalized virtual seats (evaluated by each seat's ACTUAL selected model costTier, supporting same-agent multi-session!)
  let seats = [];
  if (Array.isArray(tasks) && tasks.length > 0) {
    seats = tasks.map(t => {
      const aid = t.agentId || 'claude-code';
      const mod = t.modelOverride || t.model || '';
      return {
        agentId: aid,
        model: mod,
        tier: inferTierForSeat({ agentId: aid, model: mod, config }),
        role: t.role || ((t.stage === 2 && (t.readonly || t.approvalLevel === 'readonly')) ? 'review' : (t.stage === 0 ? 'plan' : 'worker')),
        dependsOn: Array.isArray(t.dependsOn) ? t.dependsOn : []
      };
    });
  } else if (mode === 'review' && selectedAgents.length >= 2) {
    seats = [
      { agentId: selectedAgents[0], tier: inferTierForSeat({ agentId: selectedAgents[0], config }), role: 'worker', dependsOn: [] },
      { agentId: selectedAgents[1], tier: inferTierForSeat({ agentId: selectedAgents[1], config }), role: 'review', dependsOn: ['build'] }
    ];
  } else if (selectedAgents.length > 1) {
    seats = selectedAgents.map((aid, idx) => ({
      agentId: aid,
      tier: inferTierForSeat({ agentId: aid, config }),
      role: idx === 0 ? 'worker' : (aid === 'dsh' ? 'review' : 'worker'),
      dependsOn: []
    }));
  } else {
    const aid = selectedAgents[0] || primaryOwnerId || 'claude-code';
    seats = [{ agentId: aid, tier: inferTierForSeat({ agentId: aid, config }), role: 'worker', dependsOn: [] }];
  }

  const parallelWorkerSeats = seats.filter(s => s.role === 'worker' && (!s.dependsOn || s.dependsOn.length === 0));
  const hasGenuineParallelWorkers = parallelWorkerSeats.length >= 2;

  // Estimate per-seat cache-adjusted net tokens:
  // - Seat #1 core repo load + execution: ~28k–46k net tokens depending on complexity
  // - Each additional seat incurs ~18k cold-context reload + ~4k handoff wrapper = ~22k interaction net tokens!
  const baseWorkNet = difficulty === 'L3' ? 52000 : difficulty === 'L2' ? 34000 : 22000;
  const workerCount = Math.max(1, seats.filter(s => s.role === 'worker').length);
  const perWorkerCoreNet = Math.round(baseWorkNet / Math.pow(workerCount, 0.72));

  let estSotaNetTokens = 0;
  let estBulkNetTokens = 0;
  let estInteractionNetTokens = 0;
  let estCoreNetTokens = 0;
  let estMultiWeightedCost = 0;
  let estInteractionWeightedCost = 0;

  seats.forEach((seat, idx) => {
    const isCoord = seat.role === 'plan' || seat.role === 'review' || seat.role === 'join';
    const seatCore = isCoord ? 0 : perWorkerCoreNet;
    const seatInter = isCoord
      ? 19000
      : (idx === 0 ? 0 : (18000 + Math.min(6000, promptTok * 2)));
    const seatTotal = seatCore + seatInter;

    estCoreNetTokens += seatCore;
    estInteractionNetTokens += seatInter;
    if (seat.tier === 'T1') estSotaNetTokens += seatTotal;
    else estBulkNetTokens += seatTotal;

    estMultiWeightedCost += computeWeightedCostUnits(seatTotal, seat.tier);
    estInteractionWeightedCost += computeWeightedCostUnits(seatInter, seat.tier);
  });

  // Single-Agent Warm-Session Baseline: 1 session loads repo once (0 inter-agent handoffs, 0 cold reloads!)
  const hasAnySota = seats.some(s => s.tier === 'T1');
  const recommendedSingleAgentId = hasAnySota
    ? (primaryOwnerId && inferTierForAgent(primaryOwnerId, '', config) === 'T1'
        ? primaryOwnerId
        : (seats.find(s => s.tier === 'T1')?.agentId || 'codex-personal'))
    : (seats[0]?.agentId || 'claude-code');
  const singleTier = inferTierForAgent(recommendedSingleAgentId, '', config);
  const estSingleNetTokens = Math.round(baseWorkNet * 1.05);
  const estSingleWeightedCost = computeWeightedCostUnits(estSingleNetTokens, singleTier);

  const sotaSeatsCount = seats.filter(s => s.tier === 'T1').length;
  const estTotalNet = estCoreNetTokens + estInteractionNetTokens;
  const estInteractionPct = estTotalNet > 0 ? Math.round((estInteractionNetTokens / estTotalNet) * 100) : 0;

  // Condition 1: Multi-agent SOTA interaction cost alone >= 85% of single-agent cost, OR multi-agent SOTA cost > 1.3x single-agent without explicit multi-module/review signal or genuine low-cost parallel workers
  const interactionOutweighsSingle = seats.length > 1
    && sotaSeatsCount >= 1
    && !explicitMultiModule
    && !(hasGenuineParallelWorkers && sotaSeatsCount <= 1)
    && !(mode === 'review' && explicitReviewIntent && sotaSeatsCount <= 1)
    && (
      estInteractionWeightedCost >= Math.round(estSingleWeightedCost * 0.85)
      || (sotaSeatsCount >= 2 && estMultiWeightedCost > Math.round(estSingleWeightedCost * 1.3))
    );

  // Condition 2: Even on true multi-module L3, having >=2 heavy T1-model seats burns double cold SOTA quota when sibling seats can offload to T3/T2 fast models
  const excessSotaParallelSeats = seats.length >= 3 && sotaSeatsCount >= 2;
  const sotaSavingPct = estMultiWeightedCost > estSingleWeightedCost && estMultiWeightedCost > 0
    ? Math.max(15, Math.min(85, Math.round(((estMultiWeightedCost - estSingleWeightedCost) / estMultiWeightedCost) * 100)))
    : 0;

  let economicalAdvice = '';
  if (interactionOutweighsSingle) {
    economicalAdvice = `跨 Agent 协同交互开销（预估占比 ${estInteractionPct}%）已高于单 Agent 一镜到底热缓存成本，收敛为单工位可省约 ${sotaSavingPct}% SOTA 净成本并减少交接轮次。`;
  } else if (excessSotaParallelSeats) {
    economicalAdvice = `当前编排含 ${sotaSeatsCount} 个昂贵 SOTA 工位，建议仅保留 1 个 SOTA 核心工位，其余并行子任务分流至 T3（豆包 / DeepSeek）管饱模型以大幅压降 SOTA 消耗。`;
  }

  return {
    seatCount: seats.length,
    sotaSeatsCount,
    estSotaNetTokens,
    estBulkNetTokens,
    estCoreNetTokens,
    estInteractionNetTokens,
    estInteractionPct,
    estMultiWeightedCost,
    estInteractionWeightedCost,
    estSingleNetTokens,
    estSingleWeightedCost,
    recommendedSingleAgentId,
    shouldCollapseToSingle: interactionOutweighsSingle,
    excessSotaParallelSeats,
    sotaSavingPct,
    economicalAdvice
  };
}

/**
 * Evaluate silent quality & routing guards for a collaboration thread/step:
 * - Zero user-interruption by default (`enforceBudgetPause` defaults to false: no mid-mission budget pause popups,
 *   and never prematurely terminates unapproved Code Review loops due to interaction cost).
 * - `zero_progress_stagnation`: if a T3/non-SOTA step spins >=2 rounds with 0 code progress, signals silent
 *   auto-escalation to T1 SOTA (`action: 'auto_escalate_to_sota'`); only halts if T1 SOTA itself is stuck in a dead loop.
 */
function evaluateEconomyGuard({
  thread,
  step = null,
  nextRunnableSteps = [],
  checkReviewPingPong = false,
  config = {},
  ledgerPath = DEFAULT_LEDGER_PATH
} = {}) {
  if (!thread || !thread.id) return { tripped: false };
  const thUsage = getThreadUsage(thread.id, { ledgerPath });
  if (!thUsage) return { tripped: false };

  const budgets = {
    ...DEFAULT_TASK_BUDGETS,
    ...(config?.warRoom?.tokenBudgets || {})
  };
  const sotaNetBudgets = {
    ...DEFAULT_SOTA_NET_BUDGETS,
    ...(config?.warRoom?.sotaNetBudgets || {})
  };
  const diffLevel = String(thread.warRoomMeta?.difficulty || '').toUpperCase();
  const baseBudget = Number(thread.tokenBudgetOverride)
    || budgets[diffLevel]
    || (thread.mode === 'dag' ? budgets.L3 : (thread.mode === 'review' ? budgets.L2 : budgets.L1));
  const sotaNetBudget = Number(thread.sotaNetBudgetOverride)
    || sotaNetBudgets[diffLevel]
    || (thread.mode === 'dag' ? sotaNetBudgets.L3 : (thread.mode === 'review' ? sotaNetBudgets.L2 : sotaNetBudgets.L1));
  const enforceBudgetPause = Boolean(config?.warRoom?.enforceBudgetPause);

  // 1. Step-level Zero-Progress Stagnation Guard:
  //    - Non-SOTA (T3/lightweight) stagnation -> silently auto-escalate to T1 SOTA without pausing for user confirmation!
  //    - T1 SOTA true dead-loop -> stop infinite 0-diff retries.
  if (step && !step.readonly && step.kind === 'worker') {
    const stepRec = thUsage.steps?.[step.id];
    const hist = stepRec?.history || [];
    const isStepSota = inferTierForSeat({
      agentId: step.agentId,
      model: step.modelOverride,
      explicitTier: stepRec?.tier,
      config
    }) === 'T1';
    const configuredStag = Number(config?.warRoom?.stagnationThresholdTokens);
    const stagThreshold = configuredStag || (isStepSota ? DEFAULT_SOTA_STAGNATION_TOKENS : DEFAULT_STAGNATION_TOKENS);

    if (hist.length >= 2 && (stepRec.totalTokens || 0) >= stagThreshold) {
      const last = hist[hist.length - 1];
      const prev = hist[hist.length - 2];
      const bothZeroChanges = (last.changedFilesCount === 0 && prev.changedFilesCount === 0);
      const identicalDiff = Boolean(
        last.diffFingerprint
        && prev.diffFingerprint
        && last.diffFingerprint === prev.diffFingerprint
      );
      if (bothZeroChanges || identicalDiff) {
        return {
          tripped: true,
          kind: 'zero_progress_stagnation',
          action: isStepSota ? 'halt_dead_loop' : 'auto_escalate_to_sota',
          suggestEscalation: !isStepSota,
          stepId: step.id,
          stepTokens: stepRec.totalTokens,
          thresholdTokens: stagThreshold,
          message: isStepSota
            ? `空转防卡死保护：工位「${step.title || step.label}」连续 ${hist.length} 轮无新增代码改动，已停止无效循环。`
            : `管饱工位「${step.title || step.label}」连续 ${hist.length} 轮无新增有效代码改动，系统自动升舱至 T1 SOTA 主力接手完成。`
        };
      }
    }
  }

  // 2. Optional hard budget pause ONLY when explicitly opted in via `warRoom.enforceBudgetPause === true`.
  //    Default is silent smart routing (zero manual confirmation prompts).
  if (enforceBudgetPause && !thread.budgetCapApproved) {
    const hasUpcomingSotaStep = Array.isArray(nextRunnableSteps) && nextRunnableSteps.length > 0
      ? nextRunnableSteps.some(s => inferTierForSeat({ agentId: s.agentId, model: s.modelOverride, config }) === 'T1')
      : (thUsage.sotaNetTokens > 0);
    if (sotaNetBudget > 0 && thUsage.sotaNetTokens > sotaNetBudget && hasUpcomingSotaStep) {
      return {
        tripped: true,
        kind: 'sota_budget_cap_exceeded',
        sotaOnly: true,
        sotaNetTokens: thUsage.sotaNetTokens,
        sotaTokens: thUsage.sotaTokens,
        sotaBudgetNetTokens: sotaNetBudget,
        totalTokens: thUsage.totalTokens,
        budgetTokens: baseBudget,
        message: `SOTA 成本护栏触发：当前 T1 SOTA 净消耗折算 ${formatTokenCompact(thUsage.sotaNetTokens)}（已超上限 ${formatTokenCompact(sotaNetBudget)}）。`
      };
    }
    if (baseBudget > 0 && thUsage.totalTokens > baseBudget) {
      return {
        tripped: true,
        kind: 'budget_cap_exceeded',
        totalTokens: thUsage.totalTokens,
        sotaNetTokens: thUsage.sotaNetTokens,
        budgetTokens: baseBudget,
        message: `单任务 Token 预算护栏触发：当前累计消耗 ${formatTokenCompact(thUsage.totalTokens)} tokens（已超上限 ${formatTokenCompact(baseBudget)}）。`
      };
    }
  }

  return {
    tripped: false,
    totalTokens: thUsage.totalTokens,
    sotaNetTokens: thUsage.sotaNetTokens,
    interactionPct: thUsage.interactionPct,
    exceedsSingleAgentCost: thUsage.exceedsSingleAgentCost,
    budgetTokens: baseBudget,
    sotaBudgetNetTokens: sotaNetBudget
  };
}

function formatTokenCompact(n) {
  const num = Number(n) || 0;
  if (num >= 1000000) return `${(num / 1000000).toFixed(2)}M`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
  return String(num);
}

module.exports = {
  DEFAULT_LEDGER_PATH,
  DEFAULT_TASK_BUDGETS,
  DEFAULT_SOTA_NET_BUDGETS,
  TIER_COST_WEIGHTS,
  DEFAULT_STAGNATION_TOKENS,
  DEFAULT_SOTA_STAGNATION_TOKENS,
  inferTierForAgent,
  inferTierForSeat,
  computeCacheAdjustedNetTokens,
  computeWeightedCostUnits,
  estimateTokensFromText,
  estimateTurnUsage,
  normalizeUsage,
  decomposeInteractionOverhead,
  evaluatePlanEconomics,
  computeDiffFingerprint,
  recordTurnUsage,
  getThreadUsage,
  getEconomySummary,
  evaluateEconomyGuard,
  formatTokenCompact,
  resetLedgerCache
};
