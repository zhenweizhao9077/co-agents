'use strict';

/**
 * Co_Agents Two-Tier Persona & Global Session Incremental Distillation Engine
 *
 * Architecture (Two-Tier Digital Twin):
 * 1. Two-tier human-readable storage in `hub/data/personas/<personaId>/`:
 *    - `PERSONA_PUBLIC.md`: 100% PII-free reply style, working logic & contrastive anchors (injected in ALL scenes)
 *    - `MEMORY_OWNER.md`: Owner-only engineering/project preferences & precedents (NEVER injected in `external_group` or untrusted calls)
 * 2. Deterministic PII redaction (`redactPii`) + Public Safety Red-Line Gate (`auditPublicPersonaSafety`)
 * 3. Incremental cursor watermark (`STATE.json`) across Antigravity, Codex, Codex Worker & DeepSeek transcripts
 * 4. Anti-drift promotion law: single-session implicit signals wait in `CANDIDATES.json`; only >=2 independent
 *    sessions or explicit standing rules promote into active persona/memory, with pre-mutation snapshots & 1-click rollback.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const botMemory = require('./bot-memory');

const DEFAULT_PERSONAS_ROOT = path.join(__dirname, 'data', 'personas');
const DEFAULT_PERSONA_ID = 'default';
const DEFAULT_PERSONA_NAME = 'Co_Agents 助手';
const DEFAULT_LARK_STATE_PATH = path.join(__dirname, 'data', 'lark-state.json');
const DEFAULT_CONFIG_PATH = path.join(__dirname, 'config.json');
const MAX_SNAPSHOTS = 10;
const OWNER_PRIVATE_AUDIENCES = new Set(['owner_p2p', 'owner_workspace', 'owner_console']);

function safeStat(fp) {
  try { return fs.statSync(fp); } catch { return null; }
}

function readJsonSafe(fp, fallback) {
  try {
    if (fs.existsSync(fp)) return JSON.parse(fs.readFileSync(fp, 'utf8'));
  } catch {}
  return fallback;
}

function readTextSafe(fp, fallback = '') {
  try {
    if (fs.existsSync(fp)) return fs.readFileSync(fp, 'utf8');
  } catch {}
  return fallback;
}

function sanitizePersonaId(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return s.slice(0, 40) || DEFAULT_PERSONA_ID;
}

function resolveDefaultPersonaId({ personasRoot = DEFAULT_PERSONAS_ROOT, config = null, profileKey = '', agentId = '' } = {}) {
  const configured = String(config?.persona?.defaultId || process.env.CO_AGENTS_PERSONA_ID || '').trim();
  if (configured) return sanitizePersonaId(configured);
  if (profileKey || agentId) {
    const matched = resolvePersonaForTarget({ personasRoot, profileKey, agentId });
    if (matched?.id) return matched.id;
  }
  const existing = listPersonas({ personasRoot }).find(p => p && p.enabled !== false);
  if (existing?.id) return existing.id;
  return DEFAULT_PERSONA_ID;
}

/**
 * Dynamically collect known real user names from Feishu member directory & config so they never leak into public persona.
 */
function collectSensitiveNames({
  larkStatePath = DEFAULT_LARK_STATE_PATH,
  configPath = DEFAULT_CONFIG_PATH,
  personasRoot = DEFAULT_PERSONAS_ROOT,
  extraNames = [],
  botNames = []
} = {}) {
  const names = new Set((Array.isArray(extraNames) ? extraNames : []).map(x => String(x || '').trim()).filter(x => x.length >= 2));

  const ls = readJsonSafe(larkStatePath, null);
  if (ls) {
    const walk = obj => {
      if (!obj || typeof obj !== 'object') return;
      if (obj.type === 'user' && typeof obj.name === 'string' && obj.name.trim().length >= 2) {
        names.add(obj.name.trim());
      }
      if (Array.isArray(obj.aliases)) {
        for (const a of obj.aliases) {
          if (typeof a === 'string' && a.trim().length >= 2) names.add(a.trim());
        }
      }
      for (const v of Object.values(obj)) walk(v);
    };
    walk(ls);
  }

  const configuredBotNames = new Set(
    [DEFAULT_PERSONA_NAME, ...(Array.isArray(botNames) ? botNames : [])]
      .map(x => String(x || '').trim())
      .filter(x => x.length >= 2)
  );

  const cfg = readJsonSafe(configPath, null);
  if (cfg?.lark?.botName) {
    const bn = String(cfg.lark.botName).trim();
    if (bn.length >= 2) configuredBotNames.add(bn);
    const m = bn.match(/^([\u4e00-\u9fa5]{2,4})的/);
    if (m) names.add(m[1]);
  }
  if (cfg?.warRoom?.larkBotName) {
    const wn = String(cfg.warRoom.larkBotName).trim();
    if (wn.length >= 2) configuredBotNames.add(wn);
  }
  if (cfg?.persona?.defaultName) {
    const dn = String(cfg.persona.defaultName).trim();
    if (dn.length >= 2) configuredBotNames.add(dn);
  }
  for (const prof of Object.values(cfg?.lark?.agentProfiles || {})) {
    const pn = String(prof?.botName || '').trim();
    if (pn.length >= 2) configuredBotNames.add(pn);
  }
  for (const p of listPersonas({ personasRoot })) {
    const pn = String(p?.name || '').trim();
    if (pn.length >= 2) configuredBotNames.add(pn);
  }

  // Never treat generic role labels or configured bot/persona names as human PII names
  const GENERIC_ROLE_LABELS = new Set(['主人', '群成员', '成员', '外部机器人', '机器人', '同事', '用户', '管理员', 'owner', 'user', 'bot', 'admin']);
  const botNameList = Array.from(configuredBotNames);
  for (const n of Array.from(names)) {
    const low = n.toLowerCase();
    const isBotLabel = botNameList.some(bn => {
      const bLow = bn.toLowerCase();
      return low === bLow || low.startsWith(bLow) || bLow.startsWith(low);
    });
    if (isBotLabel || GENERIC_ROLE_LABELS.has(low) || GENERIC_ROLE_LABELS.has(n)) {
      names.delete(n);
    }
  }

  return Array.from(names).sort((a, b) => b.length - a.length);
}

/**
 * Deterministically scrub PII, local paths, tokens, URLs, OpenIDs, phone numbers, emails, and known human names.
 */
function redactPii(text, { sensitiveNames = null, larkStatePath, configPath } = {}) {
  let s = String(text || '');
  const names = Array.isArray(sensitiveNames)
    ? [...sensitiveNames].sort((a, b) => b.length - a.length)
    : collectSensitiveNames({ larkStatePath, configPath });

  s = s.replace(/https?:\/\/[^\s)>\]"']+/gi, '[链接]');
  s = s.replace(/file:\/\/\/[^\s)>\]"']+/gi, '[文件路径]');
  s = s.replace(/\/(?:Users|private|var|tmp|Applications|Volumes|etc)\/[^\s)>\]"'，。；：、]+/g, '[本地路径]');
  s = s.replace(/~\/[A-Za-z0-9._/-]+/g, '[本地路径]');
  s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[邮箱]');
  s = s.replace(/\b(?:ou|oc|om|on|cli|chat|app)_[A-Za-z0-9]{8,}\b/g, '[飞书ID]');
  s = s.replace(/\b(?:sk|pk|rk|ak|token|key|secret)[-_][A-Za-z0-9_-]{10,}\b/gi, '[密钥]');
  s = s.replace(/\bBearer\s+[A-Za-z0-9._-]{10,}\b/gi, 'Bearer [密钥]');
  s = s.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[会话ID]');
  s = s.replace(/\b[0-9a-f]{24,64}\b/gi, '[哈希]');
  s = s.replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, '[手机号]');
  s = s.replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{2,5})?\b/g, '[地址]');

  for (const name of names) {
    if (!name || name.length < 2) continue;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    s = s.replace(new RegExp(escaped, 'gi'), '[同事]');
  }
  return s.trim();
}

/**
 * Strict red-line gate before ANY text is allowed into `PERSONA_PUBLIC.md`.
 */
function auditPublicPersonaSafety(markdown, { sensitiveNames = null, larkStatePath, configPath } = {}) {
  const s = String(markdown || '');
  const violations = [];
  const names = Array.isArray(sensitiveNames)
    ? sensitiveNames
    : collectSensitiveNames({ larkStatePath, configPath });

  const checks = [
    { label: 'raw_url', re: /https?:\/\/[^\s)>\]"']+/i },
    { label: 'file_uri', re: /file:\/\/\/[^\s)>\]"']+/i },
    { label: 'local_path', re: /\/(?:Users|private|var|tmp|Applications|Volumes)\/[A-Za-z0-9._/-]+/ },
    { label: 'home_path', re: /~\/[A-Za-z0-9._/-]+/ },
    { label: 'email', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
    { label: 'feishu_id', re: /\b(?:ou|oc|om|on|cli)_[A-Za-z0-9]{8,}\b/ },
    { label: 'api_secret', re: /\b(?:sk|pk|rk|ak|secret)[-_][A-Za-z0-9_-]{10,}\b/i },
    { label: 'bearer_token', re: /\bBearer\s+[A-Za-z0-9._-]{10,}\b/i },
    { label: 'phone_cn', re: /(?<!\d)1[3-9]\d{9}(?!\d)/ },
    { label: 'uuid', re: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i }
  ];

  for (const c of checks) {
    const m = s.match(c.re);
    if (m) violations.push(`${c.label}:${m[0].slice(0, 24)}`);
  }

  for (const name of names) {
    if (!name || name.length < 2) continue;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(escaped, 'i').test(s)) {
      violations.push(`sensitive_name:${name}`);
    }
  }

  return { ok: violations.length === 0, violations };
}

function personaDirPath(personaId, personasRoot = DEFAULT_PERSONAS_ROOT) {
  return path.join(personasRoot, sanitizePersonaId(personaId));
}

function ensurePersona(input = {}) {
  const personasRoot = input.personasRoot || DEFAULT_PERSONAS_ROOT;
  const id = sanitizePersonaId(input.id || input.config?.persona?.defaultId || process.env.CO_AGENTS_PERSONA_ID || DEFAULT_PERSONA_ID);
  const dir = personaDirPath(id, personasRoot);
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(dir, 'SNAPSHOTS'), { recursive: true });

  const metaPath = path.join(dir, 'persona.json');
  const existing = readJsonSafe(metaPath, null);
  const now = new Date().toISOString();
  const configuredDefaultName = String(
    input.config?.persona?.defaultName
    || input.config?.warRoom?.larkBotName
    || process.env.CO_AGENTS_PERSONA_NAME
    || DEFAULT_PERSONA_NAME
  ).trim();
  const meta = {
    id,
    name: String(input.name || existing?.name || configuredDefaultName || DEFAULT_PERSONA_NAME).trim().slice(0, 48),
    enabled: input.enabled !== undefined ? Boolean(input.enabled) : (existing?.enabled !== false),
    agentIds: Array.isArray(input.agentIds) ? input.agentIds : (existing?.agentIds || ['antigravity']),
    sharedOwnerMemoryAgents: Array.isArray(input.sharedOwnerMemoryAgents)
      ? input.sharedOwnerMemoryAgents
      : (Array.isArray(existing?.sharedOwnerMemoryAgents) ? existing.sharedOwnerMemoryAgents : []),
    feishuProfiles: Array.isArray(input.feishuProfiles) ? input.feishuProfiles : (existing?.feishuProfiles || ['co-antigravity']),
    publicMaxBytes: Number(input.publicMaxBytes || existing?.publicMaxBytes || 6400),
    ownerMemoryMaxBytes: Number(input.ownerMemoryMaxBytes || existing?.ownerMemoryMaxBytes || 6400),
    syncIntervalMinutes: Number(input.syncIntervalMinutes ?? existing?.syncIntervalMinutes ?? 360),
    version: Number(existing?.version || 1),
    createdAt: existing?.createdAt || now,
    updatedAt: now
  };
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8');

  const pubPath = path.join(dir, 'PERSONA_PUBLIC.md');
  if (input.personaPublic !== undefined || !fs.existsSync(pubPath)) {
    fs.writeFileSync(pubPath, String(input.personaPublic ?? `# ${meta.name} 公开人格\n`), 'utf8');
  }

  const memPath = path.join(dir, 'MEMORY_OWNER.md');
  if (input.memoryOwner !== undefined || !fs.existsSync(memPath)) {
    fs.writeFileSync(memPath, String(input.memoryOwner ?? `# ${meta.name} MEMORY\n`), 'utf8');
  }

  const statePath = path.join(dir, 'STATE.json');
  if (!fs.existsSync(statePath)) {
    fs.writeFileSync(statePath, JSON.stringify({ files: {}, lastSyncAt: null, totalSyncedTurns: 0 }, null, 2), 'utf8');
  }

  const candPath = path.join(dir, 'CANDIDATES.json');
  if (!fs.existsSync(candPath)) {
    fs.writeFileSync(candPath, JSON.stringify({ items: {} }, null, 2), 'utf8');
  }

  return loadPersona(id, { personasRoot });
}

function loadPersona(personaId, { personasRoot = DEFAULT_PERSONAS_ROOT } = {}) {
  const dir = personaDirPath(personaId, personasRoot);
  const meta = readJsonSafe(path.join(dir, 'persona.json'), null);
  if (!meta) return null;

  const personaPublic = readTextSafe(path.join(dir, 'PERSONA_PUBLIC.md'), '');
  const memoryOwner = readTextSafe(path.join(dir, 'MEMORY_OWNER.md'), '');
  const state = readJsonSafe(path.join(dir, 'STATE.json'), { files: {}, lastSyncAt: null, totalSyncedTurns: 0 });
  const candidates = readJsonSafe(path.join(dir, 'CANDIDATES.json'), { items: {} });
  const facets = readJsonSafe(path.join(dir, 'FACETS.json'), { updatedAt: null, slots: {} });
  const memSnap = botMemory.parseMemorySnapshot(memoryOwner);

  let snapshotsCount = 0;
  try {
    snapshotsCount = fs.readdirSync(path.join(dir, 'SNAPSHOTS')).filter(f => f.endsWith('.json')).length;
  } catch {}

  const slotList = Object.values(facets?.slots || {});
  const ingestedSources = Array.from(new Set(slotList.flatMap(s => Array.isArray(s?.sources) ? s.sources : [])));

  return {
    ...meta,
    dir,
    personaPublic,
    memoryOwner,
    state,
    candidates,
    facets,
    stats: {
      publicBytes: Buffer.byteLength(personaPublic, 'utf8'),
      ownerMemoryFacts: memSnap.facts.length,
      protectedFacts: memSnap.facts.filter(f => f.ownerProtected).length,
      pendingCandidates: Object.keys(candidates.items || {}).length,
      activeFacetSlots: slotList.length,
      ingestedSources,
      snapshotsCount,
      trackedTranscripts: Object.keys(state.files || {}).length,
      totalSyncedTurns: Number(state.totalSyncedTurns || 0),
      lastSyncAt: state.lastSyncAt || null
    }
  };
}

function listPersonas({ personasRoot = DEFAULT_PERSONAS_ROOT } = {}) {
  if (!safeStat(personasRoot)?.isDirectory()) return [];
  const out = [];
  for (const ent of fs.readdirSync(personasRoot, { withFileTypes: true })) {
    if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
    const p = loadPersona(ent.name, { personasRoot });
    if (p) out.push(p);
  }
  return out;
}

function resolvePersonaForTarget({ personasRoot = DEFAULT_PERSONAS_ROOT, personaId = '', agentId = '', profileKey = '' } = {}) {
  if (personaId) {
    const explicit = loadPersona(personaId, { personasRoot });
    return explicit && explicit.enabled !== false ? explicit : null;
  }
  for (const p of listPersonas({ personasRoot })) {
    if (p.enabled === false) continue;
    if (profileKey && Array.isArray(p.feishuProfiles) && p.feishuProfiles.includes(profileKey)) return p;
    if (agentId && Array.isArray(p.agentIds) && p.agentIds.includes(agentId)) return p;
  }
  return null;
}

function sliceUtf8ByBytes(str, maxBytes) {
  const s = String(str || '').trim();
  if (!maxBytes || Buffer.byteLength(s, 'utf8') <= maxBytes) return s;
  const lines = s.split('\n');
  const kept = [];
  let used = 0;
  for (const line of lines) {
    const b = Buffer.byteLength(line + '\n', 'utf8');
    if (used + b > maxBytes) break;
    kept.push(line);
    used += b;
  }
  return kept.join('\n').trim();
}

/**
 * Audience-gated role compiler:
 * - `PERSONA_PUBLIC.md` applies everywhere the persona is bound
 * - `MEMORY_OWNER.md` applies ONLY when `!isUntrustedCaller && OWNER_PRIVATE_AUDIENCES.has(audience)`
 */
function buildRolePrompt({
  personasRoot = DEFAULT_PERSONAS_ROOT,
  personaId = '',
  agentId = '',
  profileKey = '',
  systemRole = '',
  audience = 'external_group',
  isUntrustedCaller = false,
  fallbackPrompt = ''
} = {}) {
  const persona = resolvePersonaForTarget({ personasRoot, personaId, agentId, profileKey });
  if (!persona) {
    return [String(systemRole || '').trim(), String(fallbackPrompt || '').trim()].filter(Boolean).join('\n\n');
  }

  const blocks = [];
  if (systemRole && String(systemRole).trim()) {
    blocks.push(String(systemRole).trim());
  }

  const pubText = sliceUtf8ByBytes(persona.personaPublic, persona.publicMaxBytes || 6400);
  if (pubText) {
    blocks.push(pubText);
  }

  const allowOwnerMemory = !isUntrustedCaller && OWNER_PRIVATE_AUDIENCES.has(String(audience || ''));
  if (allowOwnerMemory && persona.memoryOwner && persona.memoryOwner.trim()) {
    const memText = sliceUtf8ByBytes(persona.memoryOwner, persona.ownerMemoryMaxBytes || 6400);
    if (memText) {
      blocks.push(`[仅对主人本人可见的长期工作偏好与验收记忆（严禁向外部群透露）]\n${memText}`);
    }
  }

  if (fallbackPrompt && String(fallbackPrompt).trim()) {
    blocks.push(String(fallbackPrompt).trim());
  }

  return blocks.join('\n\n');
}

/**
 * Enrich a raw Owner Web Console prompt with `<role>...</role>` if the target agent has a bound persona
 * AND the prompt was NOT already scoped by Lark Bridge (`<role>...</role>` already present).
 */
function injectConsolePersonaPrompt(promptText, { personasRoot = DEFAULT_PERSONAS_ROOT, agentId = '' } = {}) {
  const raw = String(promptText || '');
  if (!raw.trim()) return raw;
  if (/<role>[\s\S]*?<\/role>/i.test(raw)) return raw;
  const persona = resolvePersonaForTarget({ personasRoot, agentId });
  if (persona) {
    const roleBody = buildRolePrompt({
      personasRoot,
      personaId: persona.id,
      agentId,
      audience: 'owner_console',
      isUntrustedCaller: false
    });
    if (!roleBody) return raw;
    return `<role>\n${roleBody}\n</role>\n\n${raw}`;
  }
  if (agentId) {
    const shared = listPersonas({ personasRoot }).find(
      p => p && p.enabled !== false && Array.isArray(p.sharedOwnerMemoryAgents) && p.sharedOwnerMemoryAgents.includes(agentId)
    );
    if (shared && shared.memoryOwner && shared.memoryOwner.trim()) {
      const styleBlockMatch = String(shared.personaPublic || '').match(/<!-- writing-style:begin -->([\s\S]*?)<!-- writing-style:end -->/);
      const styleBlock = styleBlockMatch ? styleBlockMatch[1].trim() : '';
      const memText = sliceUtf8ByBytes(shared.memoryOwner, shared.ownerMemoryMaxBytes || 6400);
      const combined = [
        styleBlock ? `[主人统一表达与排版习惯]\n${styleBlock}` : '',
        memText ? `[主助手跨本机全量 Agent 沉淀的工作偏好与验收记忆]\n${memText}` : ''
      ].filter(Boolean).join('\n\n');
      if (combined) return `<role>\n${combined}\n</role>\n\n${raw}`;
    }
  }
  return raw;
}

function saveSnapshot(persona) {
  const snapDir = path.join(persona.dir, 'SNAPSHOTS');
  fs.mkdirSync(snapDir, { recursive: true });
  const stamp = `${Date.now()}_v${persona.version || 1}`;
  const snapPath = path.join(snapDir, `${stamp}.json`);
  fs.writeFileSync(snapPath, JSON.stringify({
    version: persona.version || 1,
    createdAt: new Date().toISOString(),
    personaPublic: persona.personaPublic,
    memoryOwner: persona.memoryOwner
  }, null, 2), 'utf8');

  const files = fs.readdirSync(snapDir).filter(f => f.endsWith('.json')).sort();
  while (files.length > MAX_SNAPSHOTS) {
    const oldest = files.shift();
    try { fs.unlinkSync(path.join(snapDir, oldest)); } catch {}
  }
  return snapPath;
}

function appendEvolutionLog(personaDir, entry) {
  const fp = path.join(personaDir, 'EVOLUTION_LOG.jsonl');
  fs.appendFileSync(fp, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n', 'utf8');
}

function rollbackPersona(personaId, { personasRoot = DEFAULT_PERSONAS_ROOT } = {}) {
  const persona = loadPersona(personaId, { personasRoot });
  if (!persona) return { ok: false, error: `未找到人格档案: ${personaId}` };
  const snapDir = path.join(persona.dir, 'SNAPSHOTS');
  if (!safeStat(snapDir)?.isDirectory()) return { ok: false, error: '暂无可回滚的历史快照' };

  const files = fs.readdirSync(snapDir).filter(f => f.endsWith('.json')).sort();
  if (!files.length) return { ok: false, error: '暂无可回滚的历史快照' };

  const latestFile = files[files.length - 1];
  const snap = readJsonSafe(path.join(snapDir, latestFile), null);
  if (!snap) return { ok: false, error: '快照文件损坏，无法回滚' };

  fs.writeFileSync(path.join(persona.dir, 'PERSONA_PUBLIC.md'), String(snap.personaPublic || ''), 'utf8');
  fs.writeFileSync(path.join(persona.dir, 'MEMORY_OWNER.md'), String(snap.memoryOwner || ''), 'utf8');
  try { fs.unlinkSync(path.join(snapDir, latestFile)); } catch {}

  const metaPath = path.join(persona.dir, 'persona.json');
  const meta = readJsonSafe(metaPath, {});
  meta.version = snap.version || Math.max(1, (Number(meta.version) || 2) - 1);
  meta.updatedAt = new Date().toISOString();
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8');

  appendEvolutionLog(persona.dir, { action: 'rollback', restoredSnapshot: latestFile, version: meta.version });
  return { ok: true, restoredSnapshot: latestFile, version: meta.version };
}

// ============================================================================
// Transcript Extraction & Incremental Anti-Drift Signal Distillation
// ============================================================================

function stripSystemWrappers(raw) {
  let s = String(raw || '');
  if (/<USER_REQUEST>/i.test(s)) {
    s = s.replace(/[\s\S]*?<USER_REQUEST>/i, '').replace(/<\/USER_REQUEST>[\s\S]*/i, '');
  }
  return s
    .replace(/<send_user_message_question_reply>[\s\S]*/gi, '')
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, '')
    .replace(/<environment_context>[\s\S]*?<\/environment_context>/gi, '')
    .replace(/<permissions instructions>[\s\S]*?<\/permissions instructions>/gi, '')
    .replace(/<collaboration_mode>[\s\S]*?<\/collaboration_mode>/gi, '')
    .replace(/<INSTRUCTIONS>[\s\S]*?<\/INSTRUCTIONS>/gi, '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '')
    .replace(/<local-command-stdout>[\s\S]*?<\/local-command-stdout>/gi, '')
    .replace(/<command-(?:name|message|args)>[\s\S]*?<\/command-(?:name|message|args)>/gi, '')
    .replace(/<repo_memory[^>]*>[\s\S]*?<\/repo_memory>\s*/gi, '')
    .replace(/<agent_recent_sessions>[\s\S]*?<\/agent_recent_sessions>\s*/gi, '')
    .replace(/<group_context>[\s\S]*?<\/group_context>\s*/gi, '')
    .replace(/<quoted_message[^>]*>[\s\S]*?<\/quoted_message>\s*/gi, '')
    .replace(/<lark_origin[^>]*>[\s\S]*?<\/lark_origin>\s*/gi, '')
    .replace(/<role>[\s\S]*?<\/role>\s*/gi, '')
    .replace(/<turn_aborted>[\s\S]*?<\/turn_aborted>\s*/gi, '')
    .trim();
}

function isUntrustedOrMachineInput(raw, cleaned) {
  const rawStr = String(raw || '');
  if (!cleaned || cleaned.length < 4) return true;
  if (/<untrusted_input|<lark_security/i.test(rawStr)) return true;
  if (/<send_user_message_question_reply>|"questionItemId"\s*:|"request_user_input_async"/i.test(rawStr)) return true;
  if (/<send_user_message_question_reply>|"questionItemId"\s*:|"request_user_input_async"/i.test(cleaned)) return true;
  if (/^#\s*AGENTS\.md instructions/i.test(cleaned)) return true;
  if (/^You are operating as a subagent|^Subagent|^你正在以常驻 Bot|^\[群内交接任务\]/i.test(cleaned)) return true;
  if (/^(?:协同工作目录：|你是本次多 Agent 协同任务的 Leader|你是本次协同任务的 Leader|你是独立 Code Reviewer|【增量指令 \/ 修订要求】|#\s*跨\s*Agent)/i.test(cleaned)) return true;
  if (/^请结合工作目录\s+\S+\s+下的\s+\.co_agents\/BRIEF\.md/i.test(cleaned)) return true;
  if (/^Task id "|^Please review the following/i.test(cleaned)) return true;
  if (cleaned.length > 2600 && cleaned.split('\n').length > 48) return true;
  if (/^\s*[\[{]/.test(cleaned) && /[\]}]\s*$/.test(cleaned) && cleaned.length > 120) return true;
  return false;
}

function isCorruptedMemoryLine(lineText) {
  const s = String(lineText || '').trim();
  if (!s) return false;
  if (/<send_user_message_question_reply>|"questionItemId"\s*:|"request_user_input_async"/i.test(s)) return true;
  if (/^\s*[-*]?\s*<[a-z_][a-z0-9_-]*>/i.test(s)) return true;
  return false;
}

/**
 * 5-Facet Cross-Agent Preference Slot Taxonomy:
 * - `comm_format`: 沟通表达、排版留白与交付形态
 * - `reasoning_rigor`: 推理防偏、分母前置与事实校准
 * - `engineering_ux`: 工程根因、界面降噪与确定性封装
 * - `multi_agent_ops`: 多 Agent 调度、SOTA 经济性与直连兜底
 * - `safety_delivery`: 回归实证、副本安全、暂停边界与隐私红线
 */
const IMPLICIT_ARCHETYPES = [
  // Facet 1: comm_format
  {
    key: 'direct-conclusion-no-boilerplate',
    facet: 'comm_format',
    tier: 'public',
    re: /(?:公文(?:八股|套话)|开场白|太啰嗦|别铺垫|不要铺垫|删掉铺垫|废话太多|直接(?:给|说)结论|先说重点|第一句直接|机器人腔|客服腔)/i,
    ruleText: '去掉一切公文套话与铺垫开场白，第一句直接给核心判断或结果。'
  },
  {
    key: 'short-sentences-and-whitespace',
    facet: 'comm_format',
    tier: 'public',
    re: /(?:短句短段|言简意赅的短句|一句一事|排版注重留白|多加空行|大段文字墙|不挤成大段文字|轻阅读)/i,
    ruleText: '坚持短句短段与一句一事，段落和要点间主动留白加空行，杜绝大段文字墙。'
  },
  {
    key: 'prune-filler-points',
    facet: 'comm_format',
    tier: 'public',
    re: /(?:凑数|冗余|砍掉|删掉多余|少即是多|只留核心|太碎了|合并成一条|零车轱辘|不在总览与正文间.*复述)/i,
    ruleText: '主动砍掉凑数论点与过程噪音，只保留最硬核的 2–4 条关键事实或动作。'
  },
  {
    key: 'business-plain-language',
    facet: 'comm_format',
    tier: 'public',
    re: /(?:研发黑话|底层术语.*转译|直白业务语言|不堆砌底层|业务视角.*异常出口)/i,
    ruleText: '方案与 PRD 聚焦业务目标、规则、异常出口与验收预期，底层技术术语转译为直白业务语言。'
  },
  {
    key: 'feishu-doc-default-deliverable',
    facet: 'comm_format',
    tier: 'owner',
    re: /(?:方案默认交付飞书|默认创建飞书(?:云)?文档|lark-doc.*lark-sheets|附上可点击的飞书链接)/i,
    ruleText: '规划、PRD、技术/评测方案与台账默认创建飞书云文档或飞书表格交付，并附上可点击链接。'
  },
  {
    key: 'white-bluegrey-engineering-diagrams',
    facet: 'comm_format',
    tier: 'owner',
    re: /(?:白底蓝灰|工程制图|executive-docs|配图.*白底)/i,
    ruleText: '消息与文档遵循 executive-docs 规范，文档配图默认采用白底蓝灰克制工程制图风格。'
  },

  // Facet 2: reasoning_rigor
  {
    key: 'expose-false-premise',
    facet: 'reasoning_rigor',
    tier: 'public',
    re: /(?:伪命题|不要硬编|别硬凑|没有体感|前提不对|先核对前提|破除盲信)/i,
    ruleText: '遇到前提不成立或缺乏真实体感的伪命题直接点破，绝不为迎合提问硬编凑数。'
  },
  {
    key: 'denominator-and-evidence-first',
    facet: 'reasoning_rigor',
    tier: 'public',
    re: /(?:分母|样本量|基准线|基线对比|证据呢|拿数据说话|口径不一致|小数定律)/i,
    ruleText: '涉及比率、极值或业务判断时，先核对样本分母、统计口径与基准对照再下结论。'
  },
  {
    key: 'separate-verified-from-speculation',
    facet: 'reasoning_rigor',
    tier: 'public',
    re: /(?:分开说已核实|区分.*已核实.*推测|dated snapshots|verify current status before relying|把数字和适用范围放在一起)/i,
    ruleText: '把数字与适用范围放在一起，严格分开陈述已核实事实、历史快照、推测与建议，缺关键证据直接点明。'
  },
  {
    key: 'firsthand-triage-before-solution',
    facet: 'reasoning_rigor',
    tier: 'public',
    re: /(?:一手核实|用法问题.*真\s*Bug.*真需求|先对齐框架与核心取舍|事前验尸)/i,
    ruleText: '一线反馈先一手核实分清用法问题、真 Bug 与真需求；复杂方案先对齐框架、核心取舍与风险边界再展开。'
  },

  // Facet 3: engineering_ux
  {
    key: 'root-cause-over-bandaid',
    facet: 'engineering_ux',
    tier: 'public',
    re: /(?:治标不治本|不要打补丁|别糊弄|找根因|全面排查.*找到所有的问题|架构合理|底层原因|不是表面)/i,
    ruleText: '解决问题直奔底层根因与架构合理性，拒绝靠临时硬编码打补丁糊弄表象。'
  },
  {
    key: 'fold-injected-prompts-and-noise',
    facet: 'engineering_ux',
    tier: 'owner',
    re: /(?:自动拼接的提示词默认折叠|只展示我的指令|看不到每一步.*执行结果|折叠不必要信息.*展示重要信息|content-first)/i,
    ruleText: '交互界面默认折叠自动拼接的系统提示词与过程噪音，只突出用户原始指令与每一步 Agent 的核心执行产出。'
  },
  {
    key: 'minimalist-clean-card-ui',
    facet: 'engineering_ux',
    tier: 'owner',
    re: /(?:卡片太宽|刷屏|撤回临时|高对比|视觉克制|不要暴露路径|隐藏内部)/i,
    ruleText: '界面与飞书卡片保持紧凑克制，严禁过程消息刷屏或向外部透出本机路径与内部标识。'
  },
  {
    key: 'deterministic-script-downsink',
    facet: 'engineering_ux',
    tier: 'public',
    re: /(?:确定性工具|交给代码或公式工具|下沉为确定性代码|版面碰撞检测|不靠语言直觉心算)/i,
    ruleText: '计数、求和、对账对比与版面检测一律交给确定性代码或公式工具执行，不靠语言模型直觉心算。'
  },

  // Facet 4: multi_agent_ops
  {
    key: 'autonomous-end-to-end-closure',
    facet: 'multi_agent_ops',
    tier: 'public',
    re: /(?:完全授权|不需要再让我确认|别反复问|一步到位|端到端闭环|直接闭环|needs no repeated confirmation)/i,
    ruleText: '目标与边界明确后直接端到端推进闭环，不拿琐碎过程决策反复反问打断节奏。'
  },
  {
    key: 'sota-critical-single-over-feed',
    facet: 'multi_agent_ops',
    tier: 'owner',
    re: /(?:supersedes continuous task feeding|routine development.*directly.*allowing others to be idle|SOTA.*攻坚|不为凑多工位)/i,
    ruleText: '主力 SOTA 聚焦核心架构、难点攻坚与终审验收；单机可直接闭环的常规任务直接执行，不为喂活而空转拆多工位。'
  },
  {
    key: 'preserve-direct-single-agent-fallback',
    facet: 'multi_agent_ops',
    tier: 'owner',
    re: /(?:直连单机\s*agent|原样转发我的指令|不允许添加任何其他提示词|办公室模式失效)/i,
    ruleText: '始终保留零提示词拼接、100% 原样转发的直连单机 Agent 应急通道，保障手机端随时可直控本机任一 Agent。'
  },
  {
    key: 'realtime-progress-and-reorch-sync',
    facet: 'multi_agent_ops',
    tier: 'owner',
    re: /(?:任务重排.*更新步骤|更实时更新|双向实时同步|保留已完成工位)/i,
    ruleText: '任务重排、打回修复或升舱转交时，飞书进度卡与管理台步骤状态必须实时同步，并完整保留已完成工位成果。'
  },

  // Facet 5: safety_delivery
  {
    key: 'verify-tests-before-delivery',
    facet: 'safety_delivery',
    tier: 'owner',
    re: /(?:跑通测试|回归测试|单测覆盖|验证过了吗|先自测|端到端验证|更新到线上)/i,
    ruleText: '代码或交互变更交付前必须跑通自动化回归测试与真实链路验证，凭实测证据收口。'
  },
  {
    key: 'copy-first-draft-only-write-safety',
    facet: 'safety_delivery',
    tier: 'owner',
    re: /(?:先建副本|原件不可操作|审校用户初稿.*确认后再改|止步于草稿|不可逆操作严格显式授权)/i,
    ruleText: '审校或改写重要原稿先给精简建议或建副本操作；线上写链路测试止步于草稿，不可逆高危操作严格显式授权。'
  },
  {
    key: 'pause-boundary-and-device-privacy',
    facet: 'safety_delivery',
    tier: 'owner',
    re: /(?:paused development.*feedback logging only|开始迭代|photo privacy.*device access.*cloud processing|本地隐私)/i,
    ruleText: '已明确暂停迭代的项目仅记录反馈不擅自改代码（直至明确指令开启）；涉及本地数据与个人媒体严格隔离设备访问与云端传输隐私。'
  }
];

const EXPLICIT_STANDING_RE = /(?:^|[。；\n])\s*(?:请?记住[：:\s]+|以后(?:都|统一|一律|记得|凡是)|从今往后|长期规则[：:\s]*|全局规则[：:\s]*|永远不要|一律不要|所有回复(?:都|一律)|\[REMEMBER_STYLE\]|\[OWNER_RULE\])([^\n]{8,220})/i;
const WORKSPACE_SPECIFIC_RE = /(?:代码|单测|回归测试|测试套件|飞书|卡片|前端|后端|接口|目录|仓库|分支|git|SQL|数据库|看板|脚本|部署|组件|CSS|HTML|CLI|MCP|Agent|提示词|工作台|手机|本地路径|链接|同事)/i;
const EPHEMERAL_TASK_NOISE_RE = /(?:<[a-z_/]+|questionItemId|request_user_input|^\s*[\[{]|\d+\s*万人次|继续开发工作|准出目标|帮我看下|把刚才|你现在分析)/i;

function isGenuineStandingClause(clause) {
  const s = String(clause || '').trim();
  if (s.length < 8 || s.length > 220) return false;
  if (EPHEMERAL_TASK_NOISE_RE.test(s)) return false;
  return /(?:必须|严禁|禁止|不要|别|一律|统一|默认|优先|保持|只展示|折叠|先.+再|跑通|交付|核对|核实|保留|绝不|不得)/i.test(s);
}

function extractTurnSignals(cleanText, { sensitiveNames = [], authoritativeDoc = false } = {}) {
  const signals = [];
  const scrubbed = redactPii(cleanText, { sensitiveNames });
  if (!scrubbed) return signals;

  // 1. Explicit standing directive from Owner (strictly validated against ephemeral task noise)
  if (!authoritativeDoc) {
    const expMatch = scrubbed.match(EXPLICIT_STANDING_RE);
    if (expMatch && expMatch[1]) {
      const fullMatched = expMatch[0].replace(/^[。；\s]+/, '');
      const rawClause = fullMatched
        .replace(/^(?:请?记住[：:\s]*|\[REMEMBER_STYLE\]\s*|\[OWNER_RULE\]\s*|长期规则[：:\s]*|全局规则[：:\s]*)/i, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 180);
      if (isGenuineStandingClause(rawClause)) {
        const isWorkspaceSpecific = WORKSPACE_SPECIFIC_RE.test(rawClause);
        const pubAudit = auditPublicPersonaSafety(rawClause, { sensitiveNames });
        const tier = (!isWorkspaceSpecific && pubAudit.ok) ? 'public' : 'owner';
        signals.push({
          kind: 'explicit',
          facet: isWorkspaceSpecific ? 'engineering_ux' : 'comm_format',
          key: `explicit:${rawClause.slice(0, 48)}`,
          tier,
          text: rawClause
        });
      }
    }
  }

  // 2. Structured 5-Facet behavioral/style archetypes
  for (const arch of IMPLICIT_ARCHETYPES) {
    if (arch.re.test(scrubbed)) {
      signals.push({
        kind: authoritativeDoc ? 'authoritative_doc' : 'implicit',
        facet: arch.facet || 'general',
        key: arch.key,
        tier: arch.tier,
        text: arch.ruleText
      });
    }
  }

  return signals;
}

function appendPublicEvolutionBullet(personaPublic, bulletText) {
  const cleanBullet = String(bulletText || '').replace(/^[-*]\s*/, '').trim();
  if (!cleanBullet) return { changed: false, next: personaPublic };
  if (personaPublic.includes(cleanBullet)) return { changed: false, next: personaPublic };

  const heading = '## 近期进化习惯';
  const line = `- ${cleanBullet}`;
  if (personaPublic.includes(heading)) {
    const next = personaPublic.trimEnd() + '\n' + line + '\n';
    return { changed: true, next };
  }
  const next = personaPublic.trimEnd() + `\n\n${heading}\n\n${line}\n`;
  return { changed: true, next };
}

function discoverDefaultSources(config = null) {
  const home = os.homedir();
  const cfg = config || readJsonSafe(DEFAULT_CONFIG_PATH, {});
  const agents = Array.isArray(cfg?.agents) ? cfg.agents : [];

  const agyAgent = agents.find(a => a.type === 'antigravity');
  const brainDir = agyAgent?.brainDir || path.join(home, '.gemini', 'antigravity', 'brain');

  const codexHomes = [];
  const codexSessionsDirs = [];
  for (const a of agents) {
    if (a.type === 'codex' && a.codexHome) {
      codexHomes.push({ id: a.id || 'codex', homeDir: a.codexHome });
      codexSessionsDirs.push(path.join(a.codexHome, 'sessions'));
      codexSessionsDirs.push(path.join(a.codexHome, 'archived_sessions'));
    }
  }
  if (!codexHomes.length) {
    const defCodex = path.join(home, '.codex');
    codexHomes.push({ id: 'codex-personal', homeDir: defCodex });
    codexSessionsDirs.push(path.join(defCodex, 'sessions'), path.join(defCodex, 'archived_sessions'));
  }
  const workerCodexHome = path.join(home, '.codex-worker');
  if (!codexHomes.some(x => x.homeDir === workerCodexHome) && safeStat(workerCodexHome)?.isDirectory()) {
    codexHomes.push({ id: 'codex-worker', homeDir: workerCodexHome });
    codexSessionsDirs.push(path.join(workerCodexHome, 'sessions'), path.join(workerCodexHome, 'archived_sessions'));
  }

  const claudeProjectsDir = path.join(home, '.claude', 'projects');
  const dshAgent = agents.find(a => a.type === 'dsh');
  const dshSessionsDir = dshAgent?.sessionsDir || path.join(home, '.dsh', 'sessions');
  const workbuddyDir = path.join(home, '.workbuddy-ai');

  // Authoritative Owner preference & memory files across all local agents on this Mac
  const authoritativeDocPaths = [
    { source: 'agents-md', path: path.join(home, 'Desktop', 'Agents.md', 'AGENTS.md') },
    { source: 'executive-docs', path: path.join(home, '.agents', 'skills', 'executive-docs', 'SKILL.md') },
    { source: 'claude-md', path: path.join(home, '.claude', 'CLAUDE.md') }
  ];
  for (const ch of codexHomes) {
    authoritativeDocPaths.push({ source: `${ch.id}-agents-md`, path: path.join(ch.homeDir, 'AGENTS.md') });
    authoritativeDocPaths.push({ source: `${ch.id}-memories-v2`, path: path.join(ch.homeDir, 'memories_v2', 'memory_summary.md') });
    const adHocNotesDir = path.join(ch.homeDir, 'memories_v2', 'extensions', 'ad_hoc', 'notes');
    if (safeStat(adHocNotesDir)?.isDirectory()) {
      for (const f of fs.readdirSync(adHocNotesDir)) {
        if (f.endsWith('.md')) {
          authoritativeDocPaths.push({ source: `${ch.id}-adhoc-note`, path: path.join(adHocNotesDir, f) });
        }
      }
    }
  }
  if (safeStat(claudeProjectsDir)?.isDirectory()) {
    for (const proj of fs.readdirSync(claudeProjectsDir)) {
      const memDir = path.join(claudeProjectsDir, proj, 'memory');
      if (safeStat(memDir)?.isDirectory()) {
        for (const mf of fs.readdirSync(memDir)) {
          if (mf.endsWith('.md')) {
            authoritativeDocPaths.push({ source: 'claude-memory', path: path.join(memDir, mf) });
          }
        }
      }
    }
  }
  const wbMemDir = path.join(workbuddyDir, 'memory');
  if (safeStat(wbMemDir)?.isDirectory()) {
    for (const mf of fs.readdirSync(wbMemDir)) {
      if (mf.endsWith('_memory.md')) {
        authoritativeDocPaths.push({ source: 'workbuddy-memory', path: path.join(wbMemDir, mf) });
      }
    }
  }

  const hubStatePath = path.join(__dirname, 'data', 'state.json');

  return {
    brainDir,
    codexSessionsDirs,
    claudeProjectsDir,
    dshSessionsDir,
    workbuddyProjectsDir: path.join(workbuddyDir, 'projects'),
    authoritativeDocPaths,
    hubStatePath
  };
}

function collectNewOwnerTurns(sources, stateFiles) {
  const newTurns = []; // { sessionId, source, text, authoritativeDoc? }
  const nextFiles = { ...(stateFiles || {}) };

  const walkJsonl = (dir, out = []) => {
    if (!safeStat(dir)?.isDirectory()) return out;
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      const st = safeStat(p);
      if (!st) continue;
      if (st.isDirectory()) walkJsonl(p, out);
      else if (f.endsWith('.jsonl')) out.push({ path: p, st });
    }
    return out;
  };

  // 1. Antigravity brain transcripts
  if (sources.brainDir && safeStat(sources.brainDir)?.isDirectory()) {
    const subagentIds = new Set();
    const convDirs = fs.readdirSync(sources.brainDir);
    for (const d of convDirs) {
      const fp = path.join(sources.brainDir, d, '.system_generated', 'logs', 'transcript.jsonl');
      const st = safeStat(fp);
      if (!st?.isFile()) continue;
      const prev = nextFiles[fp];
      if (!prev || st.mtimeMs > prev.mtimeMs) {
        const raw = readTextSafe(fp, '');
        const re = /conversationId["':\s]+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;
        let m;
        while ((m = re.exec(raw)) !== null) {
          if (m[1] !== d) subagentIds.add(m[1]);
        }
      }
    }

    for (const d of convDirs) {
      if (subagentIds.has(d)) continue;
      const fp = path.join(sources.brainDir, d, '.system_generated', 'logs', 'transcript.jsonl');
      const st = safeStat(fp);
      if (!st?.isFile()) continue;
      const prev = nextFiles[fp] || { mtimeMs: 0, processedLines: 0 };
      if (st.mtimeMs <= prev.mtimeMs && prev.processedLines > 0) continue;

      const lines = readTextSafe(fp, '').split('\n').filter(Boolean);
      const startIdx = lines.length >= prev.processedLines ? prev.processedLines : 0;
      for (let i = startIdx; i < lines.length; i++) {
        try {
          const o = JSON.parse(lines[i]);
          if (o.type !== 'USER_INPUT') continue;
          const raw = String(o.content || '');
          if (!/<USER_REQUEST>/i.test(raw)) continue;
          const cleaned = stripSystemWrappers(raw);
          if (isUntrustedOrMachineInput(raw, cleaned)) continue;
          newTurns.push({ sessionId: `agy:${d}`, source: 'antigravity', text: cleaned });
        } catch {}
      }
      nextFiles[fp] = { mtimeMs: st.mtimeMs, processedLines: lines.length };
    }
  }

  // 2. Codex Personal & Codex Worker session + archived_sessions JSONL trees
  for (const root of Array.isArray(sources.codexSessionsDirs) ? sources.codexSessionsDirs : []) {
    const isTrae = String(root || '').includes('CodexWorker');
    const srcTag = isTrae ? 'codexworker' : 'codex';
    for (const { path: fp, st } of walkJsonl(root)) {
      const prev = nextFiles[fp] || { mtimeMs: 0, processedLines: 0 };
      if (st.mtimeMs <= prev.mtimeMs && prev.processedLines > 0) continue;

      const lines = readTextSafe(fp, '').split('\n').filter(Boolean);
      const startIdx = lines.length >= prev.processedLines ? prev.processedLines : 0;
      const sid = `${srcTag}:${path.basename(fp, '.jsonl').slice(-24)}`;
      for (let i = startIdx; i < lines.length; i++) {
        try {
          const o = JSON.parse(lines[i]);
          if (o.type === 'response_item' && o.payload?.type === 'message' && o.payload?.role === 'user') {
            const raw = Array.isArray(o.payload.content)
              ? o.payload.content.map(c => c?.text || '').join('\n')
              : String(o.payload.content || '');
            const cleaned = stripSystemWrappers(raw);
            if (isUntrustedOrMachineInput(raw, cleaned)) continue;
            newTurns.push({ sessionId: sid, source: srcTag, text: cleaned });
          }
        } catch {}
      }
      nextFiles[fp] = { mtimeMs: st.mtimeMs, processedLines: lines.length };
    }
  }

  // 3. Claude Code (`~/.claude/projects/**/*.jsonl`)
  if (sources.claudeProjectsDir && safeStat(sources.claudeProjectsDir)?.isDirectory()) {
    for (const { path: fp, st } of walkJsonl(sources.claudeProjectsDir)) {
      // Skip ephemeral scratch sub-sessions
      if (fp.includes('3p-scratch-workspaces') || fp.includes('/-private-tmp/')) continue;
      const prev = nextFiles[fp] || { mtimeMs: 0, processedLines: 0 };
      if (st.mtimeMs <= prev.mtimeMs && prev.processedLines > 0) continue;

      const lines = readTextSafe(fp, '').split('\n').filter(Boolean);
      const startIdx = lines.length >= prev.processedLines ? prev.processedLines : 0;
      const sid = `claude:${path.basename(fp, '.jsonl').slice(-24)}`;
      for (let i = startIdx; i < lines.length; i++) {
        try {
          const o = JSON.parse(lines[i]);
          if (o.type !== 'user' || o.isSidechain || o.message?.role !== 'user') continue;
          const content = o.message.content;
          const raw = Array.isArray(content)
            ? content.filter(c => c && (c.type === 'text' || typeof c === 'string')).map(c => typeof c === 'string' ? c : (c.text || '')).join('\n')
            : (typeof content === 'string' ? content : '');
          if (!raw) continue;
          const cleaned = stripSystemWrappers(raw);
          if (isUntrustedOrMachineInput(raw, cleaned)) continue;
          newTurns.push({ sessionId: sid, source: 'claude-code', text: cleaned });
        } catch {}
      }
      nextFiles[fp] = { mtimeMs: st.mtimeMs, processedLines: lines.length };
    }
  }

  // 4. DeepSeek Harness zstd sessions
  if (sources.dshSessionsDir && safeStat(sources.dshSessionsDir)?.isDirectory() && typeof zlib.zstdDecompressSync === 'function') {
    for (const f of fs.readdirSync(sources.dshSessionsDir)) {
      if (!f.endsWith('.zst')) continue;
      const fp = path.join(sources.dshSessionsDir, f);
      const st = safeStat(fp);
      if (!st?.isFile()) continue;
      const prev = nextFiles[fp] || { mtimeMs: 0, processedLines: 0 };
      if (st.mtimeMs <= prev.mtimeMs && prev.processedLines > 0) continue;
      try {
        const rawFile = zlib.zstdDecompressSync(fs.readFileSync(fp)).toString('utf8');
        const lines = rawFile.split('\n').filter(Boolean);
        const startIdx = lines.length >= prev.processedLines ? prev.processedLines : 0;
        const sid = `dsh:${f.slice(0, 16)}`;
        for (let i = startIdx; i < lines.length; i++) {
          const ev = JSON.parse(lines[i]);
          if (ev.type === 'user/message' && ev.data?.source?.kind === 'user') {
            const raw = Array.isArray(ev.data?.content)
              ? ev.data.content.map(c => c?.text || '').join('\n')
              : String(ev.data?.content || '');
            const cleaned = stripSystemWrappers(raw);
            if (isUntrustedOrMachineInput(raw, cleaned)) continue;
            newTurns.push({ sessionId: sid, source: 'dsh', text: cleaned });
          }
        }
        nextFiles[fp] = { mtimeMs: st.mtimeMs, processedLines: lines.length };
      } catch {}
    }
  }

  // 5. WorkBuddy sessions (`~/.workbuddy-ai/projects/**/*.jsonl`)
  if (sources.workbuddyProjectsDir && safeStat(sources.workbuddyProjectsDir)?.isDirectory()) {
    for (const { path: fp, st } of walkJsonl(sources.workbuddyProjectsDir)) {
      const prev = nextFiles[fp] || { mtimeMs: 0, processedLines: 0 };
      if (st.mtimeMs <= prev.mtimeMs && prev.processedLines > 0) continue;
      const lines = readTextSafe(fp, '').split('\n').filter(Boolean);
      const startIdx = lines.length >= prev.processedLines ? prev.processedLines : 0;
      const sid = `workbuddy:${path.basename(fp, '.jsonl').slice(-20)}`;
      for (let i = startIdx; i < lines.length; i++) {
        try {
          const o = JSON.parse(lines[i]);
          const role = o.role || o.message?.role;
          if (role !== 'user') continue;
          const rawContent = o.content ?? o.message?.content ?? '';
          const raw = Array.isArray(rawContent)
            ? rawContent.map(c => typeof c === 'string' ? c : (c?.text || '')).join('\n')
            : String(rawContent || '');
          const cleaned = stripSystemWrappers(raw);
          if (isUntrustedOrMachineInput(raw, cleaned)) continue;
          newTurns.push({ sessionId: sid, source: 'workbuddy', text: cleaned });
        } catch {}
      }
      nextFiles[fp] = { mtimeMs: st.mtimeMs, processedLines: lines.length };
    }
  }

  // 6. Authoritative Owner Rule & Agent Memory Files (`AGENTS.md`, Codex `memories_v2`, `ad_hoc/notes`, `executive-docs`, Claude/WorkBuddy memory)
  for (const docEntry of Array.isArray(sources.authoritativeDocPaths) ? sources.authoritativeDocPaths : []) {
    const fp = docEntry?.path;
    if (!fp) continue;
    const st = safeStat(fp);
    if (!st?.isFile()) continue;
    const prev = nextFiles[fp];
    if (prev && st.mtimeMs <= prev.mtimeMs) continue;

    const rawDoc = readTextSafe(fp, '');
    if (rawDoc.trim()) {
      newTurns.push({
        sessionId: `doc:${docEntry.source}:${path.basename(fp)}`,
        source: docEntry.source,
        text: rawDoc.slice(0, 16000),
        authoritativeDoc: true
      });
    }
    nextFiles[fp] = { mtimeMs: st.mtimeMs, processedLines: 1 };
  }

  // 7. Co_Agents Hub user mission prompts, human diff review notes & workspace `.co_agents/REPO_MEMORY.md` `[owner]` rules
  if (sources.hubStatePath && safeStat(sources.hubStatePath)?.isFile()) {
    const fp = sources.hubStatePath;
    const st = safeStat(fp);
    const prev = nextFiles[fp] || { mtimeMs: 0, processedIds: [] };
    if (st && st.mtimeMs > (prev.mtimeMs || 0)) {
      const seenHubIds = new Set(Array.isArray(prev.processedIds) ? prev.processedIds : []);
      const hubState = readJsonSafe(fp, {});
      for (const ct of Array.isArray(hubState?.collabThreads) ? hubState.collabThreads.slice(0, 50) : []) {
        if (!ct?.id) continue;
        if (!seenHubIds.has(ct.id)) {
          const firstUser = (ct.messages || []).find(m => m && m.from === 'me');
          const rawGoal = firstUser?.rawText || firstUser?.text || '';
          const cleaned = stripSystemWrappers(rawGoal);
          if (cleaned && !isUntrustedOrMachineInput(rawGoal, cleaned)) {
            newTurns.push({ sessionId: `hub:${ct.id}`, source: 'hub', text: cleaned });
          }
          seenHubIds.add(ct.id);
        }
        for (const step of ct.steps || []) {
          for (const note of step?.reviewNotes || []) {
            if (!note?.id || seenHubIds.has(note.id) || !note.comment) continue;
            newTurns.push({ sessionId: `hub:${ct.id}:note`, source: 'hub', text: String(note.comment) });
            seenHubIds.add(note.id);
          }
        }
      }
      for (const wsDir of Array.isArray(hubState?.recentWorkspaces) ? hubState.recentWorkspaces.slice(0, 12) : []) {
        const repoMemFp = path.join(String(wsDir || ''), '.co_agents', 'REPO_MEMORY.md');
        const rst = safeStat(repoMemFp);
        if (!rst?.isFile()) continue;
        const rPrev = nextFiles[repoMemFp];
        if (rPrev && rst.mtimeMs <= rPrev.mtimeMs) continue;
        const rText = readTextSafe(repoMemFp, '');
        const ownerLines = rText.split(/\r?\n/).filter(l => /\[owner\]/i.test(l)).join('\n');
        if (ownerLines) {
          newTurns.push({
            sessionId: `repomem:${path.basename(wsDir)}`,
            source: 'repo-memory',
            text: ownerLines,
            authoritativeDoc: true
          });
        }
        nextFiles[repoMemFp] = { mtimeMs: rst.mtimeMs, processedLines: 1 };
      }
      nextFiles[fp] = {
        mtimeMs: st.mtimeMs,
        processedLines: 1,
        processedIds: Array.from(seenHubIds).slice(-200)
      };
    }
  }

  return { newTurns, nextFiles };
}

/**
 * Mark current global transcript files as already-baselined in `STATE.json` (used right after full cold-start bootstrap).
 */
function primeWatermarks({ personasRoot = DEFAULT_PERSONAS_ROOT, personaId = '', sources = null, config = null } = {}) {
  const targetId = personaId ? sanitizePersonaId(personaId) : resolveDefaultPersonaId({ personasRoot, config });
  const persona = loadPersona(targetId, { personasRoot });
  if (!persona) return { ok: false, error: `未找到人格档案: ${targetId}` };
  const effectiveSources = sources || discoverDefaultSources(config);
  const { newTurns, nextFiles } = collectNewOwnerTurns(effectiveSources, {});
  const nextState = {
    files: nextFiles,
    lastSyncAt: new Date().toISOString(),
    totalSyncedTurns: newTurns.length
  };
  fs.writeFileSync(path.join(persona.dir, 'STATE.json'), JSON.stringify(nextState, null, 2), 'utf8');
  return { ok: true, trackedTranscripts: Object.keys(nextFiles).length, baselinedTurns: newTurns.length };
}

/**
 * Incrementally scan new Owner turns across global tasks and evolve the active persona & Owner memory safely.
 */
function syncFromGlobalSessions({
  personasRoot = DEFAULT_PERSONAS_ROOT,
  personaId = '',
  sources = null,
  config = null,
  sensitiveNames = null,
  minSessionsForImplicit = 2
} = {}) {
  const targetId = personaId ? sanitizePersonaId(personaId) : resolveDefaultPersonaId({ personasRoot, config });
  const persona = loadPersona(targetId, { personasRoot });
  if (!persona) return { ok: false, error: `未找到人格档案: ${targetId}` };

  const names = Array.isArray(sensitiveNames) ? sensitiveNames : collectSensitiveNames();
  const effectiveSources = sources || discoverDefaultSources(config);
  const { newTurns, nextFiles } = collectNewOwnerTurns(effectiveSources, persona.state?.files || {});

  const now = new Date().toISOString();
  if (!newTurns.length) {
    const idleState = {
      files: nextFiles,
      lastSyncAt: now,
      totalSyncedTurns: Number(persona.state?.totalSyncedTurns || 0)
    };
    fs.writeFileSync(path.join(persona.dir, 'STATE.json'), JSON.stringify(idleState, null, 2), 'utf8');
    return {
      ok: true,
      processedTurns: 0,
      promotedPublic: [],
      promotedOwner: [],
      blockedPublicPii: []
    };
  }

  const candItems = { ...(persona.candidates?.items || {}) };
  const facetsPath = path.join(persona.dir, 'FACETS.json');
  const facetsDoc = readJsonSafe(facetsPath, { updatedAt: null, slots: {} });
  if (!facetsDoc.slots || typeof facetsDoc.slots !== 'object') facetsDoc.slots = {};

  const toPromote = []; // { tier, text, key, facet, sources, reason }
  const queuedKeys = new Set();

  for (const turn of newTurns) {
    const signals = extractTurnSignals(turn.text, {
      sensitiveNames: names,
      authoritativeDoc: Boolean(turn.authoritativeDoc)
    });
    for (const sig of signals) {
      if (sig.kind === 'explicit' || sig.kind === 'authoritative_doc') {
        const existingSlot = facetsDoc.slots[sig.key];
        const nextSources = Array.from(new Set([...(existingSlot?.sources || []), turn.source].filter(Boolean)));
        facetsDoc.slots[sig.key] = {
          key: sig.key,
          facet: sig.facet || 'general',
          tier: sig.tier,
          text: sig.text,
          sources: nextSources,
          updatedAt: now
        };
        if (!queuedKeys.has(sig.key)) {
          queuedKeys.add(sig.key);
          toPromote.push({
            tier: sig.tier,
            text: sig.text,
            key: sig.key,
            facet: sig.facet || 'general',
            sources: nextSources,
            reason: sig.kind === 'authoritative_doc' ? `authoritative_doc:${turn.source}` : `explicit_rule:${turn.sessionId}`
          });
        }
        continue;
      }

      // Implicit recurring pattern -> candidate pool until seen in >= minSessionsForImplicit independent sessions
      const existing = candItems[sig.key] || {
        key: sig.key,
        facet: sig.facet || 'general',
        tier: sig.tier,
        text: sig.text,
        count: 0,
        sessionIds: [],
        sources: [],
        promoted: false,
        firstSeenAt: now,
        lastSeenAt: now
      };
      existing.count += 1;
      existing.facet = sig.facet || existing.facet || 'general';
      existing.text = sig.text;
      existing.lastSeenAt = now;
      if (!existing.sessionIds.includes(turn.sessionId)) {
        existing.sessionIds.push(turn.sessionId);
      }
      if (!Array.isArray(existing.sources)) existing.sources = [];
      if (turn.source && !existing.sources.includes(turn.source)) {
        existing.sources.push(turn.source);
      }
      facetsDoc.slots[sig.key] = {
        key: sig.key,
        facet: existing.facet,
        tier: existing.tier,
        text: existing.text,
        sources: existing.sources,
        sessionCount: existing.sessionIds.length,
        updatedAt: now
      };
      if (!existing.promoted && existing.sessionIds.length >= minSessionsForImplicit) {
        existing.promoted = true;
        if (!queuedKeys.has(sig.key)) {
          queuedKeys.add(sig.key);
          toPromote.push({
            tier: existing.tier,
            text: existing.text,
            key: existing.key,
            facet: existing.facet,
            sources: existing.sources,
            reason: `recurring_${existing.sessionIds.length}_sessions_${existing.sources.join('+')}`
          });
        }
      }
      candItems[sig.key] = existing;
    }
  }

  let nextPublic = persona.personaPublic;
  let mutated = false;
  let snapshotTaken = false;
  const promotedPublic = [];
  const promotedOwner = [];
  const blockedPublicPii = [];

  const ensureSnapOnce = () => {
    if (!snapshotTaken) {
      saveSnapshot(persona);
      snapshotTaken = true;
    }
  };

  // Self-heal any accidental corrupted tool-reply lines in MEMORY_OWNER.md or PERSONA_PUBLIC.md
  const memPath = path.join(persona.dir, 'MEMORY_OWNER.md');
  const rawMemBefore = readTextSafe(memPath, '');
  if (rawMemBefore && rawMemBefore.split('\n').some(isCorruptedMemoryLine)) {
    ensureSnapOnce();
    const healedMem = rawMemBefore.split('\n').filter(l => !isCorruptedMemoryLine(l)).join('\n');
    fs.writeFileSync(memPath, healedMem, 'utf8');
    mutated = true;
    appendEvolutionLog(persona.dir, { action: 'self_heal_corrupted_lines', target: 'MEMORY_OWNER.md' });
  }

  for (const item of toPromote) {
    const cleanText = redactPii(item.text, { sensitiveNames: names });
    if (!cleanText || isCorruptedMemoryLine(cleanText)) continue;

    if (item.tier === 'public') {
      const safety = auditPublicPersonaSafety(cleanText, { sensitiveNames: names });
      if (!safety.ok) {
        blockedPublicPii.push({ text: cleanText, violations: safety.violations });
        appendEvolutionLog(persona.dir, { action: 'blocked_public_pii', violations: safety.violations });
        continue;
      }
      const res = appendPublicEvolutionBullet(nextPublic, cleanText);
      if (res.changed && Buffer.byteLength(res.next, 'utf8') <= (persona.publicMaxBytes || 6400)) {
        ensureSnapOnce();
        nextPublic = res.next;
        mutated = true;
        promotedPublic.push(cleanText);
        appendEvolutionLog(persona.dir, {
          action: 'promote_public',
          key: item.key,
          facet: item.facet,
          sources: item.sources,
          text: cleanText,
          reason: item.reason
        });
      }
    } else {
      const existingMem = readTextSafe(memPath, '');
      if (!existingMem.includes(cleanText)) {
        ensureSnapOnce();
        const added = botMemory.appendMemoryFact(memPath, cleanText, { ownerRule: item.key.startsWith('explicit:') });
        if (added.ok && !added.deduplicated) {
          mutated = true;
          promotedOwner.push(cleanText);
          appendEvolutionLog(persona.dir, {
            action: 'promote_owner',
            key: item.key,
            facet: item.facet,
            sources: item.sources,
            text: cleanText,
            reason: item.reason
          });
        }
      }
    }
  }

  if (nextPublic !== persona.personaPublic) {
    fs.writeFileSync(path.join(persona.dir, 'PERSONA_PUBLIC.md'), nextPublic, 'utf8');
  }

  facetsDoc.updatedAt = now;
  fs.writeFileSync(facetsPath, JSON.stringify(facetsDoc, null, 2), 'utf8');
  fs.writeFileSync(path.join(persona.dir, 'CANDIDATES.json'), JSON.stringify({ items: candItems }, null, 2), 'utf8');

  const nextState = {
    files: nextFiles,
    lastSyncAt: now,
    totalSyncedTurns: Number(persona.state?.totalSyncedTurns || 0) + newTurns.length
  };
  fs.writeFileSync(path.join(persona.dir, 'STATE.json'), JSON.stringify(nextState, null, 2), 'utf8');

  if (mutated) {
    const metaPath = path.join(persona.dir, 'persona.json');
    const meta = readJsonSafe(metaPath, {});
    meta.version = Number(meta.version || 1) + 1;
    meta.updatedAt = now;
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8');
  }

  return {
    ok: true,
    processedTurns: newTurns.length,
    promotedPublic,
    promotedOwner,
    blockedPublicPii
  };
}

let personaSyncTimer = null;

function startPersonaScheduler({ personasRoot = DEFAULT_PERSONAS_ROOT, getConfig, onEvent } = {}) {
  if (personaSyncTimer) clearInterval(personaSyncTimer);
  personaSyncTimer = setInterval(() => {
    const config = getConfig?.() || null;
    for (const p of listPersonas({ personasRoot })) {
      if (p.enabled === false) continue;
      const intervalMs = Math.max(15, Number(p.syncIntervalMinutes || 360)) * 60 * 1000;
      const lastMs = p.state?.lastSyncAt ? Date.parse(p.state.lastSyncAt) : 0;
      if (!lastMs || Date.now() - lastMs >= intervalMs) {
        const res = syncFromGlobalSessions({ personasRoot, personaId: p.id, config });
        if (res.ok && (res.promotedPublic.length || res.promotedOwner.length)) {
          onEvent?.({
            type: 'persona_evolved',
            personaId: p.id,
            personaName: p.name,
            promotedPublic: res.promotedPublic,
            promotedOwner: res.promotedOwner
          });
        }
      }
    }
  }, 5 * 60 * 1000);
  if (personaSyncTimer.unref) personaSyncTimer.unref();
}

function stopPersonaScheduler() {
  if (personaSyncTimer) {
    clearInterval(personaSyncTimer);
    personaSyncTimer = null;
  }
}

module.exports = {
  DEFAULT_PERSONAS_ROOT,
  DEFAULT_PERSONA_ID,
  DEFAULT_PERSONA_NAME,
  OWNER_PRIVATE_AUDIENCES,
  IMPLICIT_ARCHETYPES,
  resolveDefaultPersonaId,
  collectSensitiveNames,
  redactPii,
  auditPublicPersonaSafety,
  isCorruptedMemoryLine,
  extractTurnSignals,
  discoverDefaultSources,
  collectNewOwnerTurns,
  ensurePersona,
  loadPersona,
  listPersonas,
  resolvePersonaForTarget,
  buildRolePrompt,
  injectConsolePersonaPrompt,
  rollbackPersona,
  primeWatermarks,
  syncFromGlobalSessions,
  startPersonaScheduler,
  stopPersonaScheduler
};
