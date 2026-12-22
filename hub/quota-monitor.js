'use strict';

/**
 * Co_Agents Zero-Token Quota & Rate-Limit Monitor (adapted from stablyai/orca usage-tracking & codex-hot-swap)
 * - Never sends billable LLM probes; reads local rollout telemetry + captures real-time ACP/CLI rate-limit notices
 * - Supports Codex multi-account isolated CODEX_HOME inspection & config.toml health backup
 * - Ranks providers by tightest quota first and suggests one-click fallback accounts
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const liveEvents = new Map(); // agentId -> { status, resetsAt, message, observedAt, windows }
const configBackups = new Map(); // agentId -> { healthyContent, backedUpAt }
let cachedRoster = { at: 0, items: [] };

function safeStat(p) {
  try { return fs.statSync(p); } catch { return null; }
}

function readTail(filePath, maxBytes = 65536) {
  try {
    const st = fs.statSync(filePath);
    const size = st.size;
    const start = Math.max(0, size - maxBytes);
    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      return buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

function findRecentRolloutFiles(codexHome, limit = 3) {
  const sessionsDir = path.join(codexHome, 'sessions');
  if (!safeStat(sessionsDir)?.isDirectory()) return [];
  const files = [];
  function walk(dir, depth = 0) {
    if (depth > 4) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile() && ent.name.endsWith('.jsonl')) {
        const st = safeStat(full);
        if (st && st.size > 0) files.push({ path: full, mtimeMs: st.mtimeMs });
      }
    }
  }
  walk(sessionsDir, 0);
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return files.slice(0, limit);
}

function parseCodexQuotaFromRollouts(agent) {
  if (!agent.codexHome) return null;
  const home = agent.codexHome.replace(/^~/, os.homedir());

  // Mirror / protect config.toml health (inspired by Orca codex-hot-swap)
  let configWarning = null;
  const cfgPath = path.join(home, 'config.toml');
  const cfgStat = safeStat(cfgPath);
  if (cfgStat && cfgStat.size > 0) {
    try {
      const txt = fs.readFileSync(cfgPath, 'utf8');
      if (txt.trim()) {
        configBackups.set(agent.id, { healthyContent: txt, backedUpAt: Date.now() });
      }
    } catch {}
  } else if (configBackups.has(agent.id)) {
    configWarning = `检测到 ${cfgPath} 为空或不可读，已保留上次健康快照`;
  }

  const recent = findRecentRolloutFiles(home, 3);
  let primaryPct = null;
  let primaryResetsAt = null;
  let secondaryPct = null;
  let secondaryResetsAt = null;
  let lastTotalTokens = null;
  let lastObservedAt = null;

  for (const f of recent) {
    const tail = readTail(f.path, 96 * 1024);
    const lines = tail.split('\n').reverse();
    for (const line of lines) {
      if (!line.includes('rate_limits') && !line.includes('token_count')) continue;
      try {
        const obj = JSON.parse(line);
        const payload = obj.payload || obj;
        const rl = payload.rate_limits || payload.info?.rate_limits;
        if (rl && typeof rl === 'object') {
          if (rl.primary && typeof rl.primary.used_percent === 'number' && primaryPct === null) {
            primaryPct = Math.round(rl.primary.used_percent);
            if (rl.primary.resets_at) primaryResetsAt = rl.primary.resets_at * (rl.primary.resets_at < 1e12 ? 1000 : 1);
          }
          if (rl.secondary && typeof rl.secondary.used_percent === 'number' && secondaryPct === null) {
            secondaryPct = Math.round(rl.secondary.used_percent);
            if (rl.secondary.resets_at) secondaryResetsAt = rl.secondary.resets_at * (rl.secondary.resets_at < 1e12 ? 1000 : 1);
          }
          if (!lastObservedAt) lastObservedAt = obj.timestamp ? new Date(obj.timestamp).getTime() : f.mtimeMs;
        }
        const total = payload.info?.total_token_usage?.total_tokens;
        if (typeof total === 'number' && lastTotalTokens === null) {
          lastTotalTokens = total;
        }
        if (primaryPct !== null && secondaryPct !== null) break;
      } catch {}
    }
    if (primaryPct !== null || secondaryPct !== null) break;
  }

  const windows = [];
  if (primaryPct !== null) windows.push({ label: '5h 窗口', usedPct: primaryPct, resetsAt: primaryResetsAt });
  if (secondaryPct !== null) windows.push({ label: '周窗口', usedPct: secondaryPct, resetsAt: secondaryResetsAt });
  const tightest = windows.length ? windows.reduce((a, b) => (b.usedPct > a.usedPct ? b : a), windows[0]) : null;

  return {
    usedPct: tightest ? tightest.usedPct : null,
    resetsAt: tightest ? tightest.resetsAt : null,
    windows,
    lastTotalTokens,
    configWarning,
    observedAt: lastObservedAt || null
  };
}

function recordQuotaEvent(agentId, event = {}) {
  if (!agentId) return;
  const now = Date.now();
  liveEvents.set(agentId, {
    status: event.status || 'rate_limited',
    resetsAt: event.resetsAt || null,
    message: String(event.message || '').slice(0, 260),
    observedAt: event.observedAt || now
  });
  cachedRoster.at = 0; // invalidate cache immediately
}

function clearQuotaEvent(agentId) {
  liveEvents.delete(agentId);
  cachedRoster.at = 0;
}

function computeQuotaRoster(config, { force = false } = {}) {
  const now = Date.now();
  if (!force && now - cachedRoster.at < 15000 && cachedRoster.items.length) {
    return cachedRoster.items;
  }

  const enabledAgents = (config?.agents || []).filter(a => a.enabled !== false);
  const codexIds = enabledAgents.filter(a => a.type === 'codex').map(a => a.id);
  const items = [];

  for (const a of enabledAgents) {
    let live = liveEvents.get(a.id) || liveEvents.get(a.type) || null;
    if (live && live.resetsAt && live.resetsAt <= now) {
      // Reset window has elapsed -> clear stale rate limit
      liveEvents.delete(a.id);
      liveEvents.delete(a.type);
      live = null;
    }

    let usedPct = null;
    let resetsAt = live?.resetsAt || null;
    let windows = [];
    let configWarning = null;
    let status = live?.status || 'ok';
    let detail = live?.message || '';

    if (a.type === 'codex') {
      const parsed = parseCodexQuotaFromRollouts(a);
      if (parsed) {
        usedPct = parsed.usedPct;
        windows = parsed.windows || [];
        configWarning = parsed.configWarning;
        if (!resetsAt && parsed.resetsAt) resetsAt = parsed.resetsAt;
        if (usedPct !== null && usedPct >= 100 && (!resetsAt || resetsAt > now)) {
          status = 'rate_limited';
        } else if (usedPct !== null && usedPct >= 80 && status === 'ok') {
          status = 'warning';
        }
      }
      if (!a.binary || !safeStat(a.binary)) {
        status = 'unavailable';
        detail = '未找到 CLI 二进制';
      }
    } else if (a.type === 'antigravity') {
      const brainOk = a.brainDir && safeStat(a.brainDir)?.isDirectory();
      if (!brainOk && status === 'ok') status = 'unknown';
    } else if (a.type === 'dsh') {
      const sessOk = a.sessionsDir && safeStat(a.sessionsDir)?.isDirectory();
      if (!sessOk && status === 'ok') status = 'unknown';
    }

    // Suggest hot-swap fallback agents (same family first, then other active coding agents)
    const fallbackAgentIds = a.type === 'codex'
      ? codexIds.filter(id => id !== a.id)
      : enabledAgents.filter(other => other.id !== a.id && ['codex', 'antigravity', 'dsh'].includes(other.type)).map(o => o.id).slice(0, 2);

    items.push({
      agentId: a.id,
      name: a.type === 'codex' ? `${a.name} (${a.sub})` : a.name,
      type: a.type,
      status, // 'ok' | 'warning' | 'rate_limited' | 'unavailable' | 'unknown'
      usedPct,
      resetsAt,
      windows,
      detail,
      configWarning,
      fallbackAgentIds,
      checkedAt: now
    });
  }

  // Sort tightest limit first (Orca usage roster ordering)
  const rank = { rate_limited: 0, warning: 1, ok: 2, unknown: 3, unavailable: 4 };
  items.sort((a, b) => {
    const rDiff = (rank[a.status] ?? 9) - (rank[b.status] ?? 9);
    if (rDiff !== 0) return rDiff;
    return (b.usedPct ?? -1) - (a.usedPct ?? -1);
  });

  cachedRoster = { at: now, items };
  return items;
}

module.exports = {
  recordQuotaEvent,
  clearQuotaEvent,
  computeQuotaRoster,
  parseCodexQuotaFromRollouts
};
