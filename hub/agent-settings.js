'use strict';

/**
 * Co_Agents 2.0 War Room — Fleet Tiers, Model Catalogs & 4-Level Approval Policy Registry
 *
 * Unifies heterogeneous local coding agents into 3 strategic compute tiers:
 *   - T1 (Frontier SOTA Workhorses): Antigravity (Gemini + War Room Commander), Codex Personal (OpenAI)
 *   - T2 (Quota-Protected Cross-Model Reviewer): DeepSeek Harness / DSH (reserved for review/critical checks)
 *   - T3 (High-Throughput Parallel Engines): Claude Code (Sonnet/Haiku default), Codex Worker (isolated CODEX_HOME)
 *
 * Unifies 4 approval intensity levels across all connectors & InteractiveBroker:
 *   - readonly  : Read-Only Sandbox (blocks writes & side-effect shell commands automatically)
 *   - ask       : Step-by-Step Ask (every write/shell tool waits in Needs You / IM card)
 *   - turbo     : Guardrailed Turbo (recommended: <1ms auto-approve safe workspace ops; Gate 0/1 always block)
 *   - full-auto : Full Autonomous (only blocks catastrophic system destruction / credential theft & explicit questions)
 */

const APPROVAL_LEVELS = [
  {
    id: 'readonly',
    label: '只读沙盒',
    shortLabel: '只读',
    desc: '仅允许读取与检索代码，任何写文件与副作用命令均自动拦截'
  },
  {
    id: 'ask',
    label: '谨慎询问',
    shortLabel: '每次询问',
    desc: '每次修改文件或执行命令均推送至作战室与移动卡片，人工确认后放行'
  },
  {
    id: 'turbo',
    label: '护栏自动',
    shortLabel: '护栏自动',
    desc: '推荐默认：项目内常规读写与测试秒级放行，提问澄清与高危红线 100% 拦截'
  },
  {
    id: 'full-auto',
    label: '完全自主',
    shortLabel: '完全放行',
    desc: '跨目录常规操作自动放行，仅拦截毁灭级命令（删库/改凭证）与主动提问'
  }
];

const TIER_META = {
  T1: {
    id: 'T1',
    name: 'T1 主力前沿 SOTA',
    badge: '主力 SOTA',
    desc: '核心架构攻坚、意图拆解与高难兜底'
  },
  T2: {
    id: 'T2',
    name: 'T2 异构审查专席',
    badge: '限量复核',
    desc: '配额保护，专职异构代码审查与关键卡点复核'
  },
  T3: {
    id: 'T3',
    name: 'T3 高并发双擎主力',
    badge: '并发主力',
    desc: '高性价比主力模型，承担常规开发、重构与并行铺量'
  },
  AUX: {
    id: 'AUX',
    name: '桌面辅助实例',
    badge: '辅助桌面',
    desc: '本地桌面联动实例'
  }
};

const BUILTIN_MODEL_CATALOGS = {
  antigravity: {
    tier: 'T1',
    isCommander: true,
    maxConcurrentSessions: 2,
    defaultModel: 'gemini-2.5-pro',
    models: [
      {
        id: 'gemini-2.5-pro',
        label: 'Gemini 2.5 Pro (Deep · 主力)',
        family: 'gemini',
        costTier: 'T1',
        speed: 'deep',
        roles: ['architect', 'plan', 'deep_reasoning', 'backend'],
        specialty: '核心架构攻坚、统筹拆解与深度根因推理',
        recommended: true
      },
      {
        id: 'gemini-2.5-flash-thinking',
        label: 'Gemini 2.5 Flash Thinking (均衡)',
        family: 'gemini',
        costTier: 'T1',
        speed: 'balanced',
        roles: ['fullstack', 'frontend', 'backend', 'review'],
        specialty: '均衡全栈实现、UI 交互与代码审查',
        recommended: true
      },
      {
        id: 'gemini-2.5-flash',
        label: 'Gemini 2.5 Flash (极速)',
        family: 'gemini',
        costTier: 'T2',
        speed: 'fast',
        roles: ['fast_scan', 'docs', 'test', 'join', 'light_edit'],
        specialty: '极速代码检索、接口对齐、文档与轻量复核'
      }
    ]
  },
  'codex-personal': {
    tier: 'T1',
    maxConcurrentSessions: 2,
    defaultModel: 'o3',
    models: [
      {
        id: 'o3',
        label: 'OpenAI o3 (Deep)',
        family: 'gpt',
        costTier: 'T1',
        speed: 'deep',
        roles: ['architect', 'deep_reasoning', 'backend', 'security'],
        specialty: '硬核后端算法、并发锁安全与深度排障',
        recommended: true
      },
      {
        id: 'gpt-5-codex',
        label: 'GPT-5 Codex (Balanced)',
        family: 'gpt',
        costTier: 'T1',
        speed: 'balanced',
        roles: ['backend', 'refactor', 'review'],
        specialty: '稳健后端重构与接口契约实现'
      },
      {
        id: 'o4-mini',
        label: 'OpenAI o4-mini (Fast)',
        family: 'gpt',
        costTier: 'T1',
        speed: 'fast',
        roles: ['fast_scan', 'test', 'light_edit'],
        specialty: '快速补丁修复与验证'
      }
    ]
  },
  dsh: {
    tier: 'T2',
    quotaProtected: true,
    maxConcurrentSessions: 1,
    defaultModel: 'deepseek-reasoner',
    models: [
      {
        id: 'deepseek-reasoner',
        label: 'DeepSeek Reasoner (R1 · 异构审查)',
        family: 'deepseek',
        costTier: 'T2',
        speed: 'balanced',
        roles: ['review', 'security', 'verify'],
        specialty: '异构推理模型独立代码审查与边界把关',
        recommended: true
      },
      {
        id: 'o4-mini',
        label: 'o4-mini (跨模型复核)',
        family: 'gpt',
        costTier: 'T2',
        speed: 'balanced',
        roles: ['review', 'verify'],
        specialty: '跨模型逻辑与安全复核'
      },
      {
        id: 'deepseek-chat',
        label: 'DeepSeek V3 Chat (快速检索)',
        family: 'deepseek',
        costTier: 'T3',
        speed: 'fast',
        roles: ['fast_scan', 'test', 'worker'],
        specialty: '长上下文快速检索与测试校验'
      }
    ]
  },
  'claude-code': {
    tier: 'T3',
    maxConcurrentSessions: 3,
    defaultModel: 'sonnet',
    models: [
      {
        id: 'sonnet',
        label: 'Claude Sonnet (官方推荐主力)',
        family: 'claude',
        costTier: 'T3',
        speed: 'balanced',
        roles: ['fullstack', 'backend', 'frontend', 'refactor'],
        specialty: '官方 Claude Sonnet 全栈核心逻辑与重构主力',
        recommended: true
      },
      {
        id: 'haiku',
        label: 'Claude Haiku (极速并行)',
        family: 'claude',
        costTier: 'T3',
        speed: 'fast',
        roles: ['parallel_module', 'frontend', 'test', 'bulk', 'fast_scan', 'light_edit', 'docs'],
        specialty: '极速并行模块铺量、UI 组件与批量单测',
        recommended: true
      },
      {
        id: 'deepseek-chat',
        label: 'DeepSeek V3 (兼容网关异构复核)',
        family: 'deepseek',
        costTier: 'T3',
        speed: 'fast',
        roles: ['review', 'backend', 'test', 'cross_check'],
        specialty: '异构模型逻辑编码、单测与同端交叉自检',
        recommended: true
      },
      {
        id: 'opus',
        label: 'Claude Opus (手动 · 高配额消耗)',
        family: 'claude',
        costTier: 'T1',
        speed: 'deep',
        roles: ['deep_reasoning', 'review'],
        specialty: '高难架构兜底（消耗高阶额度）',
        quotaWarn: true
      }
    ]
  },
  'codex-worker': {
    tier: 'T3',
    maxConcurrentSessions: 3,
    defaultModel: 'codex-mini-latest',
    models: [
      {
        id: 'codex-mini-latest',
        label: 'Codex Mini (推荐并行主力)',
        family: 'gpt-mini',
        costTier: 'T3',
        speed: 'fast',
        roles: ['backend', 'refactor', 'test', 'parallel_module'],
        specialty: '后端接口、脚本工具与并行单测主力',
        recommended: true
      },
      {
        id: 'o4-mini',
        label: 'OpenAI o4-mini (均衡)',
        family: 'gpt',
        costTier: 'T3',
        speed: 'balanced',
        roles: ['fullstack', 'frontend', 'refactor', 'review'],
        specialty: '跨文件特性演进、前端联动与同端互补',
        recommended: true
      },
      {
        id: 'deepseek-chat',
        label: 'DeepSeek V3 (自定义端点)',
        family: 'deepseek',
        costTier: 'T3',
        speed: 'fast',
        roles: ['parallel_module', 'bulk', 'light_edit', 'fast_scan', 'docs'],
        specialty: '快速脚手架与常规子模块铺量'
      },
      {
        id: 'o3',
        label: 'OpenAI o3 (手动 · 高配额消耗)',
        family: 'gpt',
        costTier: 'T1',
        speed: 'deep',
        roles: ['deep_reasoning'],
        quotaWarn: true
      }
    ]
  }
};

const ANTIGRAVITY_MODEL_ALIASES = {
  'pro': 'gemini-2.5-pro',
  'gemini-pro': 'gemini-2.5-pro',
  'gemini-2.5-pro': 'gemini-2.5-pro',
  'thinking': 'gemini-2.5-flash-thinking',
  'flash-thinking': 'gemini-2.5-flash-thinking',
  'flash': 'gemini-2.5-flash',
  'gemini-flash': 'gemini-2.5-flash',
  'gemini-2.5-flash': 'gemini-2.5-flash'
};

const CLAUDE_MODEL_ALIASES = {
  'default': 'sonnet',
  'claude-sonnet': 'sonnet',
  'claude-sonnet-4-5': 'sonnet',
  'claude-haiku': 'haiku',
  'claude-haiku-4-5': 'haiku',
  'claude-opus': 'opus',
  'claude-opus-4-5': 'opus',
  'deepseek': 'deepseek-chat',
  'deepseek-v3': 'deepseek-chat'
};

function normalizeApprovalLevel(raw, fallback = 'turbo') {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return fallback;
  if (s === 'readonly' || s === 'read-only' || s === 'read_only' || s === 'plan') return 'readonly';
  if (s === 'ask' || s === 'manual' || s === 'default' || s === 'request-review' || s === 'strict') return 'ask';
  if (s === 'full-auto' || s === 'full_auto' || s === 'turbo-unsafe' || s === 'turbo_unsafe' || s === 'unsafe' || s === 'bypass') {
    return 'full-auto';
  }
  if (s === 'turbo' || s === 'always-proceed' || s === 'always_proceed' || s === 'guardrailed-turbo' || s === 'guardrailed_turbo' || s === 'auto') {
    return 'turbo';
  }
  return fallback;
}

function normalizeModelForAgent(agentId, rawModel) {
  const m = String(rawModel || '').trim();
  if (!m) {
    return BUILTIN_MODEL_CATALOGS[agentId]?.defaultModel || '';
  }
  if (m === 'inherit' || m === 'native') {
    return '';
  }
  if (agentId === 'antigravity') {
    const low = m.toLowerCase();
    if (ANTIGRAVITY_MODEL_ALIASES[low]) return ANTIGRAVITY_MODEL_ALIASES[low];
  }
  if (agentId === 'claude-code') {
    const low = m.toLowerCase();
    if (CLAUDE_MODEL_ALIASES[low]) return CLAUDE_MODEL_ALIASES[low];
  }
  return m;
}

function getModelSpec(agentId, modelId = '') {
  const cat = BUILTIN_MODEL_CATALOGS[agentId];
  const norm = normalizeModelForAgent(agentId, modelId || cat?.defaultModel || '');
  if (cat && Array.isArray(cat.models)) {
    const hit = cat.models.find(x => x.id === norm || x.id.toLowerCase() === norm.toLowerCase());
    if (hit) return hit;
  }
  if (!norm) return null;
  const low = norm.toLowerCase();
  const isFrontierSota = /(?:^o3\b|gpt-5|gemini-2\.5-pro|opus)/i.test(low);
  return {
    id: norm,
    label: norm,
    family: /deepseek/i.test(low) ? 'deepseek' : (/claude|sonnet|haiku|opus/i.test(low) ? 'claude' : (/gemini/i.test(low) ? 'gemini' : (/gpt|^o[134]/i.test(low) ? 'gpt' : 'custom'))),
    costTier: isFrontierSota ? 'T1' : (cat?.tier || 'T3'),
    speed: /mini|haiku|flash|fast|lite/i.test(low) ? 'fast' : 'balanced',
    roles: ['worker']
  };
}

function inferCostTierForModel(agentId, modelId = '', fallbackTier = '') {
  if (modelId) {
    const spec = getModelSpec(agentId, modelId);
    if (spec?.costTier) return spec.costTier;
  }
  if (fallbackTier) return String(fallbackTier).toUpperCase();
  return BUILTIN_MODEL_CATALOGS[agentId]?.tier || 'T3';
}

function getAgentConcurrencyCap(agentId, config = {}, warRoomCfg = {}) {
  const agent = (config?.agents || []).find(a => a && a.id === agentId);
  const cat = BUILTIN_MODEL_CATALOGS[agentId];
  if (agent?.quotaProtected || cat?.quotaProtected) return 1;
  if (typeof agent?.maxConcurrentSessions === 'number' && agent.maxConcurrentSessions >= 1) {
    return Math.min(6, Math.trunc(agent.maxConcurrentSessions));
  }
  const tier = String(agent?.tier || cat?.tier || 'T3').toUpperCase();
  if (tier === 'T1') {
    return Math.max(1, Math.min(4, Number(warRoomCfg?.maxConcurrentT1PerAgent) || cat?.maxConcurrentSessions || 2));
  }
  if (tier === 'T2') return 1;
  return Math.max(1, Math.min(6, Number(warRoomCfg?.maxConcurrentT3PerAgent) || cat?.maxConcurrentSessions || 3));
}

const SUBTASK_FAST_SIGNALS_RE = /(?:单测|测试|test|mock|扫描|快查|检索|文档|readme|注释|lint|格式化|汇总|轻量|样式微调|文案)/i;
const SUBTASK_FRONTEND_SIGNALS_RE = /(?:前端|页面|组件|样式|css|ui|布局|卡片|弹窗|表单|视图|交互)/i;
const SUBTASK_DEEP_SIGNALS_RE = /(?:架构|核心算法|死锁|并发锁|安全漏洞|内存泄漏|状态机|根因|深度排障|复杂推理|统筹拆解)/i;

/**
 * Select the most suitable model inside `agentId`'s catalog for a specific subtask role/profile.
 * Never auto-selects `quotaWarn` models unless explicitly requested via `allowQuotaWarn`.
 */
function selectBestModelForTask(agentId, {
  role = 'worker',
  taskText = '',
  preferHeterogeneousFrom = '',
  allowQuotaWarn = false,
  defaultModel = ''
} = {}) {
  const cat = BUILTIN_MODEL_CATALOGS[agentId];
  const fallback = normalizeModelForAgent(agentId, defaultModel || cat?.defaultModel || '');
  if (!cat || !Array.isArray(cat.models) || !cat.models.length) {
    return fallback;
  }

  const pool = cat.models.filter(m => allowQuotaWarn || !m.quotaWarn);
  if (!pool.length) return fallback;

  const prevSpec = preferHeterogeneousFrom ? getModelSpec(agentId, preferHeterogeneousFrom) : null;
  const prevFamily = prevSpec?.family || (preferHeterogeneousFrom ? String(preferHeterogeneousFrom).toLowerCase() : '');
  const cleanText = String(taskText || '').trim();
  const normRole = String(role || 'worker').toLowerCase();

  const wantsReview = normRole === 'review' || normRole === 'cross_check' || normRole === 'verify';
  const wantsPlan = normRole === 'plan' || normRole === 'architect';
  const wantsJoin = normRole === 'join';
  const wantsFast = normRole === 'bulk' || normRole === 'test' || normRole === 'fast_scan' || normRole === 'docs' || wantsJoin || SUBTASK_FAST_SIGNALS_RE.test(cleanText);
  const wantsDeep = wantsPlan || normRole === 'deep_reasoning' || SUBTASK_DEEP_SIGNALS_RE.test(cleanText);
  const wantsFrontend = normRole === 'frontend' || SUBTASK_FRONTEND_SIGNALS_RE.test(cleanText);
  const wantsParallelModule = normRole === 'parallel_module';

  let best = pool[0];
  let bestScore = -999;

  for (const m of pool) {
    let score = m.id === fallback ? 8 : (m.recommended ? 5 : 0);
    const roles = Array.isArray(m.roles) ? m.roles : [];

    if (wantsReview) {
      if (roles.includes('review') || roles.includes('cross_check') || roles.includes('verify')) score += 22;
      if (prevFamily && m.family && m.family !== prevFamily) score += 28;
      if (prevSpec && m.id === prevSpec.id && pool.length > 1) score -= 15;
    } else if (wantsDeep) {
      if (m.speed === 'deep') score += 26;
      if (roles.includes('architect') || roles.includes('deep_reasoning') || roles.includes('plan')) score += 18;
      if (m.speed === 'fast') score -= 10;
    } else if (wantsJoin) {
      if (roles.includes('join') || m.speed === 'fast') score += 24;
    } else if (wantsFast) {
      if (m.speed === 'fast') score += 22;
      if (roles.includes('test') || roles.includes('bulk') || roles.includes('fast_scan')) score += 14;
      if (m.costTier === 'T3' || m.costTier === 'T2') score += 8;
    } else if (wantsParallelModule) {
      if (roles.includes('parallel_module')) score += 22;
      if (m.speed === 'fast') score += 12;
      if (prevSpec && m.id === prevSpec.id && prevFamily) {
        score -= 2;
      }
    } else if (wantsFrontend) {
      if (roles.includes('frontend') || roles.includes('fullstack')) score += 20;
    } else {
      if (roles.includes('fullstack') || roles.includes('backend') || roles.includes('refactor')) score += 14;
    }

    if (score > bestScore) {
      bestScore = score;
      best = m;
    }
  }

  return best?.id || fallback;
}

function describeAgentCatalogForTriage(agent, { affinityTag = '', quotaNote = '', config = {}, warRoomCfg = {} } = {}) {
  const id = agent.id;
  const cat = BUILTIN_MODEL_CATALOGS[id];
  const cap = getAgentConcurrencyCap(id, config, warRoomCfg);
  const models = (cat?.models || [])
    .filter(m => !m.quotaWarn)
    .slice(0, 4)
    .map(m => `${m.id}[${m.specialty || m.label}, 成本:${m.costTier || agent.tier}]`)
    .join(' | ');
  return `- ${id} (${agent.name}, 梯队:${agent.tier}, 可多开并发上限:${cap}会话, 默认模型:${agent.defaultModel || 'native'}, 项目亲和:${affinityTag}${quotaNote ? ', 注意:' + quotaNote : ''})${models ? `\n  可选专长模型: ${models}` : ''}`;
}

function getModelDisplayLabel(agentId, modelId) {
  const norm = normalizeModelForAgent(agentId, modelId);
  const cat = BUILTIN_MODEL_CATALOGS[agentId];
  if (cat && Array.isArray(cat.models)) {
    const hit = cat.models.find(x => x.id === norm || x.id.toLowerCase() === norm.toLowerCase());
    if (hit) return hit.label;
  }
  return norm || 'CLI 默认模型';
}

function syncRuntimeSettings(config, state, broker = null) {
  const saved = (state?.agentSettings && typeof state.agentSettings === 'object')
    ? state.agentSettings
    : {};
  const levelMap = {};

  for (const agent of (config.agents || [])) {
    if (!agent) continue;
    const cat = BUILTIN_MODEL_CATALOGS[agent.id] || null;
    const ov = saved[agent.id] && typeof saved[agent.id] === 'object' ? saved[agent.id] : {};

    if (!agent.tier) agent.tier = cat?.tier || 'AUX';
    if (cat?.isCommander && agent.isCommander === undefined) agent.isCommander = true;

    const rawModel = ov.defaultModel !== undefined
      ? ov.defaultModel
      : (agent.defaultModel !== undefined ? agent.defaultModel : (cat?.defaultModel || ''));
    agent.defaultModel = normalizeModelForAgent(agent.id, rawModel);

    const rawLevel = ov.approvalLevel || agent.approvalLevel || 'turbo';
    agent.approvalLevel = normalizeApprovalLevel(rawLevel, 'turbo');

    if (ov.quotaProtected !== undefined) {
      agent.quotaProtected = Boolean(ov.quotaProtected);
    } else if (agent.quotaProtected === undefined && cat?.quotaProtected) {
      agent.quotaProtected = true;
    }

    if (ov.warRoomEnabled !== undefined) {
      agent.warRoomEnabled = Boolean(ov.warRoomEnabled);
    } else if (agent.warRoomEnabled === undefined) {
      agent.warRoomEnabled = Boolean(cat);
    }

    levelMap[agent.id] = agent.approvalLevel;
  }

  if (broker && typeof broker.setAgentApprovalLevels === 'function') {
    broker.setAgentApprovalLevels(levelMap);
  }
  return levelMap;
}

function updateAgentSettings({ config, state, broker = null, agentId, patch = {} }) {
  const agent = (config.agents || []).find(a => a && a.id === agentId);
  if (!agent) {
    return { ok: false, error: `未找到 Agent: ${agentId}` };
  }
  if (!state.agentSettings || typeof state.agentSettings !== 'object') {
    state.agentSettings = {};
  }
  const cur = state.agentSettings[agentId] && typeof state.agentSettings[agentId] === 'object'
    ? { ...state.agentSettings[agentId] }
    : {};

  if (patch.defaultModel !== undefined) {
    const nextModel = normalizeModelForAgent(agentId, patch.defaultModel);
    cur.defaultModel = nextModel;
    agent.defaultModel = nextModel;
  }
  if (patch.approvalLevel !== undefined) {
    const nextLevel = normalizeApprovalLevel(patch.approvalLevel, agent.approvalLevel || 'turbo');
    cur.approvalLevel = nextLevel;
    agent.approvalLevel = nextLevel;
    if (broker && typeof broker.setAgentApprovalLevel === 'function') {
      broker.setAgentApprovalLevel(agentId, nextLevel);
    }
  }
  if (patch.quotaProtected !== undefined) {
    cur.quotaProtected = Boolean(patch.quotaProtected);
    agent.quotaProtected = cur.quotaProtected;
  }
  if (patch.warRoomEnabled !== undefined) {
    cur.warRoomEnabled = Boolean(patch.warRoomEnabled);
    agent.warRoomEnabled = cur.warRoomEnabled;
  }

  cur.updatedAt = new Date().toISOString();
  state.agentSettings[agentId] = cur;

  return {
    ok: true,
    agentId,
    defaultModel: agent.defaultModel,
    modelLabel: getModelDisplayLabel(agentId, agent.defaultModel),
    approvalLevel: agent.approvalLevel,
    quotaProtected: Boolean(agent.quotaProtected),
    warRoomEnabled: Boolean(agent.warRoomEnabled)
  };
}

function enrichAgentSummary(summary, configAgent) {
  const id = summary.id;
  const cat = BUILTIN_MODEL_CATALOGS[id] || null;
  const tierId = configAgent?.tier || cat?.tier || 'AUX';
  const tierInfo = TIER_META[tierId] || TIER_META.AUX;
  const effModel = normalizeModelForAgent(id, configAgent?.defaultModel || summary.defaultModel || cat?.defaultModel || '');
  const effLevel = normalizeApprovalLevel(configAgent?.approvalLevel || summary.approvalLevel || 'turbo');
  const availableModels = cat?.models ? [...cat.models] : [];
  if (effModel && !availableModels.some(m => m.id === effModel)) {
    availableModels.unshift({ id: effModel, label: effModel, family: 'custom' });
  }
  return {
    ...summary,
    tier: tierId,
    tierBadge: tierInfo.badge,
    tierName: tierInfo.name,
    isCommander: Boolean(configAgent?.isCommander || cat?.isCommander),
    warRoomPrimary: Boolean(configAgent?.warRoomEnabled ?? Boolean(cat)),
    quotaProtected: Boolean(configAgent?.quotaProtected ?? Boolean(cat?.quotaProtected)),
    defaultModel: effModel || undefined,
    modelLabel: getModelDisplayLabel(id, effModel),
    availableModels,
    approvalLevel: effLevel
  };
}

function getWarRoomConfig(config, state) {
  const base = (config.warRoom && typeof config.warRoom === 'object') ? config.warRoom : {};
  const saved = (state?.warRoomConfig && typeof state.warRoomConfig === 'object') ? state.warRoomConfig : {};
  return {
    commanderAgentId: saved.commanderAgentId || base.commanderAgentId || 'antigravity',
    autoTriage: saved.autoTriage !== undefined ? Boolean(saved.autoTriage) : (base.autoTriage !== false),
    autoProjectMatch: saved.autoProjectMatch !== undefined ? Boolean(saved.autoProjectMatch) : (base.autoProjectMatch !== false),
    autoWorktreeOnConflict: saved.autoWorktreeOnConflict !== undefined ? Boolean(saved.autoWorktreeOnConflict) : (base.autoWorktreeOnConflict !== false),
    protectDshQuota: saved.protectDshQuota !== undefined ? Boolean(saved.protectDshQuota) : (base.protectDshQuota !== false),
    larkPrimaryProfile: saved.larkPrimaryProfile || base.larkPrimaryProfile || 'co-antigravity',
    larkBotName: saved.larkBotName || base.larkBotName || 'Co_Agents 助手',
    larkMirrorWebTasks: saved.larkMirrorWebTasks !== undefined ? Boolean(saved.larkMirrorWebTasks) : (base.larkMirrorWebTasks !== false),
    triageTimeoutMs: Number(saved.triageTimeoutMs || base.triageTimeoutMs) || 25000,
    triageModel: String(saved.triageModel || base.triageModel || 'gemini-2.5-flash').trim() || 'gemini-2.5-flash',
    triageMaxConcurrentTurns: Math.max(2, Math.min(16, Number(saved.triageMaxConcurrentTurns || base.triageMaxConcurrentTurns) || 8)),
    allowSameAgentMultiSession: saved.allowSameAgentMultiSession !== undefined
      ? Boolean(saved.allowSameAgentMultiSession)
      : (base.allowSameAgentMultiSession !== false),
    maxConcurrentT3PerAgent: Math.max(1, Math.min(6, Number(saved.maxConcurrentT3PerAgent || base.maxConcurrentT3PerAgent) || 3)),
    maxConcurrentT1PerAgent: Math.max(1, Math.min(4, Number(saved.maxConcurrentT1PerAgent || base.maxConcurrentT1PerAgent) || 2))
  };
}

function updateWarRoomConfig(config, state, patch = {}) {
  if (!state.warRoomConfig || typeof state.warRoomConfig !== 'object') {
    state.warRoomConfig = {};
  }
  const allowedKeys = [
    'commanderAgentId',
    'autoTriage',
    'autoProjectMatch',
    'autoWorktreeOnConflict',
    'protectDshQuota',
    'larkPrimaryProfile',
    'larkBotName',
    'larkMirrorWebTasks',
    'triageTimeoutMs',
    'triageModel',
    'triageMaxConcurrentTurns',
    'allowSameAgentMultiSession',
    'maxConcurrentT3PerAgent',
    'maxConcurrentT1PerAgent'
  ];
  for (const k of allowedKeys) {
    if (patch[k] !== undefined) {
      state.warRoomConfig[k] = patch[k];
    }
  }
  state.warRoomConfig.updatedAt = new Date().toISOString();
  return getWarRoomConfig(config, state);
}

module.exports = {
  APPROVAL_LEVELS,
  TIER_META,
  BUILTIN_MODEL_CATALOGS,
  CLAUDE_MODEL_ALIASES,
  normalizeApprovalLevel,
  normalizeModelForAgent,
  getModelSpec,
  inferCostTierForModel,
  getAgentConcurrencyCap,
  selectBestModelForTask,
  describeAgentCatalogForTriage,
  getModelDisplayLabel,
  syncRuntimeSettings,
  updateAgentSettings,
  enrichAgentSummary,
  getWarRoomConfig,
  updateWarRoomConfig
};
