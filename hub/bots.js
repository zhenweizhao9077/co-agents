'use strict';

/**
 * Co_Agents Persistent Bots & Zero-Dependency Cron Automation Scheduler
 * Adapted from stablyai/orca Bots (SOUL.md + MEMORY.md + schedules + isolated runs):
 * - Each bot lives in `hub/data/bots/<botId>/` with human-readable SOUL.md, MEMORY.md, bot.json, runs.json
 * - Supports standard 5-field cron (`m h dom mon dow`) or intervalMinutes without external deps
 * - Runs on user's own local CLI agents (0 extra control-plane tokens) & notifies Web UI / Lark
 */

const fs = require('fs');
const path = require('path');
const { executeAgent } = require('./runner');
const botMemory = require('./bot-memory');

const BOTS_ROOT = path.join(__dirname, 'data', 'bots');
const ACTIVE_BOT_RUNS = new Map(); // botId -> { runId, startedAt, cancel }
const INTERNAL_BOT_SESSIONS = new Set();
let internalBotSessionListener = null;

function setInternalBotSessionListener(fn) {
  internalBotSessionListener = typeof fn === 'function' ? fn : null;
}

function registerInternalBotSession(agentId, sessionId) {
  const sid = String(sessionId || '').trim();
  if (!sid) return;
  const fullId = agentId ? `${agentId}:${sid}` : sid;
  INTERNAL_BOT_SESSIONS.add(sid);
  INTERNAL_BOT_SESSIONS.add(fullId);
  if (INTERNAL_BOT_SESSIONS.size > 600) {
    const first = INTERNAL_BOT_SESSIONS.values().next().value;
    if (first) INTERNAL_BOT_SESSIONS.delete(first);
  }
  try {
    internalBotSessionListener?.(fullId, sid);
  } catch {}
}

function isInternalBotSession(idOrRawId) {
  const v = String(idOrRawId || '').trim();
  return Boolean(v && INTERNAL_BOT_SESSIONS.has(v));
}

function ensureBotsRoot() {
  fs.mkdirSync(BOTS_ROOT, { recursive: true });
}

function sanitizeBotId(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return s.slice(0, 40) || `bot-${Date.now().toString(36)}`;
}

function matchCronField(field, val) {
  const f = String(field || '*').trim();
  if (f === '*') return true;
  for (const part of f.split(',')) {
    const stepMatch = part.match(/^(.+)\/(\d+)$/);
    const base = stepMatch ? stepMatch[1] : part;
    const step = stepMatch ? Number(stepMatch[2]) : 1;
    if (step <= 0) continue;

    if (base === '*') {
      if (val % step === 0) return true;
      continue;
    }
    const rangeMatch = base.match(/^(\d+)-(\d+)$/);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (val >= start && val <= end && (val - start) % step === 0) return true;
      continue;
    }
    if (/^\d+$/.test(base) && Number(base) === val) return true;
  }
  return false;
}

function matchesCron(expr, date = new Date()) {
  const parts = String(expr || '').trim().split(/\s+/);
  if (parts.length !== 5) return false;
  const [m, h, dom, mon, dow] = parts;
  return (
    matchCronField(m, date.getMinutes()) &&
    matchCronField(h, date.getHours()) &&
    matchCronField(dom, date.getDate()) &&
    matchCronField(mon, date.getMonth() + 1) &&
    matchCronField(dow, date.getDay())
  );
}

function botDirPath(botId) {
  return path.join(BOTS_ROOT, sanitizeBotId(botId));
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

function extractBotDeliverables(text, outputPath = '') {
  const s = String(text || '');
  const links = [];
  const files = [];
  const urlRe = /https?:\/\/[^\s)>"'`]+/gi;
  let m;
  while ((m = urlRe.exec(s)) !== null) {
    const u = m[0].replace(/[.,;!?]+$/, '');
    if (u && !links.includes(u) && links.length < 8) links.push(u);
  }
  const fileRe = /(?:file:\/\/)?((?:\/Users\/|~\/|\.?\/)?[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+\.[a-zA-Z0-9]{1,8})/g;
  while ((m = fileRe.exec(s)) !== null) {
    const fp = m[1];
    if (fp && !fp.startsWith('http') && !files.includes(fp) && files.length < 10) files.push(fp);
  }
  return {
    outputPath: outputPath || '',
    links,
    files
  };
}

function readBotRunOutput(botId, runId) {
  const safeBot = sanitizeBotId(botId);
  const safeRun = String(runId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeBot || !safeRun) return null;
  const outFile = path.join(botDirPath(safeBot), 'outputs', `${safeRun}.md`);
  if (!fs.existsSync(outFile)) return null;
  return {
    path: outFile,
    content: readTextSafe(outFile, '')
  };
}

function loadBot(botId) {
  const dir = botDirPath(botId);
  const metaPath = path.join(dir, 'bot.json');
  if (!fs.existsSync(metaPath)) return null;
  const meta = readJsonSafe(metaPath, null);
  if (!meta) return null;
  const soul = readTextSafe(path.join(dir, 'SOUL.md'), '');
  const memory = readTextSafe(path.join(dir, 'MEMORY.md'), '');
  const runs = readJsonSafe(path.join(dir, 'runs.json'), []);
  const memSnap = botMemory.parseMemorySnapshot(memory);
  const active = ACTIVE_BOT_RUNS.get(meta.id);

  return {
    ...meta,
    dir,
    soul,
    memory,
    memoryStats: {
      totalFacts: memSnap.facts.length,
      protectedFacts: memSnap.facts.filter(f => f.ownerProtected).length
    },
    running: Boolean(active),
    activeRunId: active?.runId || null,
    runs: Array.isArray(runs) ? runs.slice(0, 20) : []
  };
}

function listBots() {
  ensureBotsRoot();
  const out = [];
  let entries = [];
  try { entries = fs.readdirSync(BOTS_ROOT, { withFileTypes: true }); } catch { return out; }
  for (const ent of entries) {
    if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
    const b = loadBot(ent.name);
    if (b) out.push(b);
  }
  out.sort((a, b) => new Date(b.updatedAt || b.createdAt || 0).getTime() - new Date(a.updatedAt || a.createdAt || 0).getTime());
  return out;
}

function createOrUpdateBot(input = {}, defaultWorkspace = process.cwd()) {
  ensureBotsRoot();
  const id = sanitizeBotId(input.id || input.name || `bot-${Date.now().toString(36)}`);
  const dir = botDirPath(id);
  fs.mkdirSync(dir, { recursive: true });

  const existing = readJsonSafe(path.join(dir, 'bot.json'), null);
  const now = new Date().toISOString();
  const meta = {
    id,
    name: String(input.name || existing?.name || id).trim().slice(0, 48),
    avatar: String(input.avatar || existing?.avatar || '🤖').slice(0, 4),
    tint: String(input.tint || existing?.tint || '#334155'),
    description: String(input.description ?? existing?.description ?? '').trim().slice(0, 200),
    agentId: String(input.agentId || existing?.agentId || 'codex-worker'),
    workspace: String(input.workspace || existing?.workspace || defaultWorkspace).trim(),
    permissionMode: ['ask', 'auto'].includes(input.permissionMode) ? input.permissionMode : (existing?.permissionMode || 'ask'),
    notifyLark: input.notifyLark !== undefined ? Boolean(input.notifyLark) : (existing?.notifyLark !== false),
    defaultPrompt: String(input.defaultPrompt ?? existing?.defaultPrompt ?? '').trim(),
    schedule: {
      enabled: Boolean(input.schedule?.enabled ?? existing?.schedule?.enabled ?? false),
      cron: String(input.schedule?.cron ?? existing?.schedule?.cron ?? '').trim(),
      intervalMinutes: Number(input.schedule?.intervalMinutes ?? existing?.schedule?.intervalMinutes ?? 0) || 0,
      lastRunAt: existing?.schedule?.lastRunAt || null
    },
    createdAt: existing?.createdAt || now,
    updatedAt: now
  };
  fs.writeFileSync(path.join(dir, 'bot.json'), JSON.stringify(meta, null, 2), 'utf8');

  const soulPath = path.join(dir, 'SOUL.md');
  if (input.soul !== undefined || !fs.existsSync(soulPath)) {
    const defaultSoul = [
      `# ${meta.name}`,
      '',
      `## 职责`,
      meta.description || '按需巡检工作区、总结变更并汇报需要人类关注的风险与建议。',
      '',
      '## 边界与安全规则',
      '- 默认只读分析与汇报，涉及破坏性命令或对外发布前必须等待人类确认。',
      '- 输出精简结论（不超过 500 字），直击重点与下一步行动。'
    ].join('\n');
    fs.writeFileSync(soulPath, String(input.soul !== undefined ? input.soul : defaultSoul), 'utf8');
  }

  const memPath = path.join(dir, 'MEMORY.md');
  if (input.memory !== undefined || !fs.existsSync(memPath)) {
    const defaultMem = [
      `# ${meta.name} MEMORY`,
      '',
      '- 始终先检查最新 git status 与近期变更再下结论（Owner 永久规则，禁止自动删除）',
      ''
    ].join('\n');
    fs.writeFileSync(memPath, String(input.memory !== undefined ? input.memory : defaultMem), 'utf8');
  }

  return loadBot(id);
}

function deleteBot(botId) {
  const id = sanitizeBotId(botId);
  const active = ACTIVE_BOT_RUNS.get(id);
  if (active) {
    try { active.cancel?.(); } catch {}
    ACTIVE_BOT_RUNS.delete(id);
  }
  const dir = botDirPath(id);
  if (!fs.existsSync(dir)) return { ok: false, error: '未找到指定 Bot' };
  fs.rmSync(dir, { recursive: true, force: true });
  return { ok: true, id };
}

function appendBotMemory(botId, text, opts = {}) {
  const b = loadBot(botId);
  if (!b) return { ok: false, error: '未找到指定 Bot' };
  return botMemory.appendMemoryFact(path.join(b.dir, 'MEMORY.md'), text, opts);
}

function tidyBotMemory(botId, ops = []) {
  const b = loadBot(botId);
  if (!b) return { ok: false, error: '未找到指定 Bot' };
  const result = botMemory.applyTidyUpOps(b.memory, ops);
  if (result.ok) {
    botMemory.persistTidyUpResult(b.dir, result);
  }
  return result;
}

function runBot(botId, { trigger = 'manual', prompt = '', config, onEvent } = {}) {
  const bot = loadBot(botId);
  if (!bot) return { ok: false, error: `未找到 Bot: ${botId}` };
  if (ACTIVE_BOT_RUNS.has(bot.id)) {
    return { ok: false, error: `Bot「${bot.name}」正在执行中，请稍候` };
  }
  const agent = (config?.agents || []).find(a => a.id === bot.agentId);
  if (!agent) return { ok: false, error: `Bot 绑定的 Agent 不存在: ${bot.agentId}` };

  const taskPrompt = String(prompt || bot.defaultPrompt || '请根据你的 SOUL.md 职责执行一次例行巡检并汇报核心发现。').trim();
  const fullPrompt = [
    `你正在以常驻 Bot「${bot.name}」的身份执行任务（触发源：${trigger}，权限模式：${bot.permissionMode}）。`,
    '',
    '=== SOUL.md（你的职责与边界）===',
    bot.soul.slice(0, 4000),
    '',
    '=== MEMORY.md（你的长期记忆）===',
    bot.memory.slice(0, 6000),
    '',
    '=== 本次任务指令 ===',
    taskPrompt,
    '',
    '（提示：若本次发现了值得长期记住的新事实，请在回复末尾单独用 `[REMEMBER] <一句话事实>` 标注，最多 2 条。）'
  ].join('\n');

  const runId = `botrun_${Date.now().toString(36)}`;
  const startedAt = new Date().toISOString();
  const handle = executeAgent(agent, {
    prompt: fullPrompt,
    cwd: bot.workspace,
    title: `Bot · ${bot.name}`,
    threadContext: {
      audience: 'owner_console',
      callerRole: 'owner',
      agentId: agent.id,
      internalBot: true
    },
    onSessionId: sid => registerInternalBotSession(agent.id, sid)
  });

  ACTIVE_BOT_RUNS.set(bot.id, { runId, startedAt, cancel: handle.cancel });

  // Persist lastRunAt immediately to prevent double-trigger in the same minute
  const metaPath = path.join(bot.dir, 'bot.json');
  const meta = readJsonSafe(metaPath, {});
  meta.schedule = { ...(meta.schedule || {}), lastRunAt: startedAt };
  meta.updatedAt = startedAt;
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8');

  onEvent?.({ type: 'bot_run_started', botId: bot.id, botName: bot.name, runId, trigger });

  handle.promise.then(res => {
    ACTIVE_BOT_RUNS.delete(bot.id);
    if (res?.sessionId) {
      registerInternalBotSession(agent.id, res.sessionId);
    }
    const finishedAt = new Date().toISOString();
    const outText = String(res.text || res.error || '执行完成').trim();

    // Auto-extract explicit [REMEMBER] lines into dated MEMORY.md facts
    const addedMemories = [];
    for (const line of outText.split('\n')) {
      const m = line.match(/^\s*(?:[-*]\s*)?\[REMEMBER\]\s*(.+)$/i);
      if (m && addedMemories.length < 2) {
        const added = appendBotMemory(bot.id, m[1].trim());
        if (added.ok && added.added) addedMemories.push(added.added);
      }
    }

    // Save full untruncated run output to disk so notifications & UI can reference the complete deliverable
    let outputPath = '';
    try {
      const outDir = path.join(bot.dir, 'outputs');
      fs.mkdirSync(outDir, { recursive: true });
      outputPath = path.join(outDir, `${runId}.md`);
      const fullDoc = [
        `# Bot Run: ${bot.name} (${bot.id})`,
        `- Run ID: ${runId}`,
        `- Agent: ${bot.agentId}`,
        `- Workspace: ${bot.workspace || ''}`,
        `- Trigger: ${trigger}`,
        `- Status: ${res.ok ? 'ok' : 'failed'}`,
        `- Started: ${startedAt}`,
        `- Finished: ${finishedAt}`,
        '',
        outText
      ].join('\n');
      fs.writeFileSync(outputPath, fullDoc, 'utf8');
    } catch {
      outputPath = '';
    }
    const deliverables = extractBotDeliverables(outText, outputPath);

    const runsPath = path.join(bot.dir, 'runs.json');
    const runs = readJsonSafe(runsPath, []);
    const record = {
      runId,
      trigger,
      agentId: bot.agentId,
      ok: Boolean(res.ok),
      startedAt,
      finishedAt,
      summary: outText.slice(0, 1800),
      outputPath: outputPath || undefined,
      outputLength: outText.length,
      deliverables,
      addedMemories,
      error: res.ok ? null : (res.error || '执行失败')
    };
    const nextRuns = [record, ...(Array.isArray(runs) ? runs : [])].slice(0, 30);
    fs.writeFileSync(runsPath, JSON.stringify(nextRuns, null, 2), 'utf8');

    onEvent?.({
      type: 'bot_run_completed',
      botId: bot.id,
      botName: bot.name,
      avatar: bot.avatar || '🤖',
      agentId: bot.agentId,
      workspace: bot.workspace || '',
      trigger,
      notifyLark: bot.notifyLark,
      runId,
      ok: record.ok,
      summary: record.summary.slice(0, 1200),
      fullText: outText,
      outputPath: outputPath || '',
      outputLength: outText.length,
      deliverables,
      error: record.error
    });
  });

  return { ok: true, runId, botId: bot.id, startedAt };
}

let schedulerTimer = null;
let lastCheckedMinuteKey = '';

function startScheduler({ getConfig, onEvent }) {
  if (schedulerTimer) clearInterval(schedulerTimer);
  schedulerTimer = setInterval(() => {
    const now = new Date();
    const minuteKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}-${now.getHours()}-${now.getMinutes()}`;
    if (minuteKey === lastCheckedMinuteKey) return;
    lastCheckedMinuteKey = minuteKey;

    const config = getConfig?.();
    if (!config) return;
    for (const bot of listBots()) {
      if (!bot.schedule?.enabled || bot.running) continue;
      let due = false;
      if (bot.schedule.cron && matchesCron(bot.schedule.cron, now)) {
        due = true;
      } else if (bot.schedule.intervalMinutes > 0) {
        const lastMs = bot.schedule.lastRunAt ? new Date(bot.schedule.lastRunAt).getTime() : 0;
        if (Date.now() - lastMs >= bot.schedule.intervalMinutes * 60 * 1000) {
          due = true;
        }
      }
      if (due) {
        runBot(bot.id, { trigger: 'schedule', config, onEvent });
      }
    }
  }, 20000);
  if (schedulerTimer.unref) schedulerTimer.unref();
}

function stopScheduler() {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}

module.exports = {
  BOTS_ROOT,
  setInternalBotSessionListener,
  registerInternalBotSession,
  isInternalBotSession,
  matchesCron,
  listBots,
  loadBot,
  createOrUpdateBot,
  deleteBot,
  appendBotMemory,
  tidyBotMemory,
  runBot,
  readBotRunOutput,
  extractBotDeliverables,
  startScheduler,
  stopScheduler
};
