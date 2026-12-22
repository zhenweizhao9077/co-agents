'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const os = require('os');
const crypto = require('crypto');
const { URL } = require('url');

const { loadState, saveState, getDataDir } = require('./store');
const broker = require('./interactive-broker');
const uploads = require('./uploads');
const codexConnector = require('./connectors/codex');
const codexAppServer = require('./connectors/codex-appserver');
const claudeCodeConnector = require('./connectors/claude-code');
const agyConnector = require('./connectors/antigravity');
const agyAcp = require('./connectors/antigravity-acp');
const dshConnector = require('./connectors/dsh');
const dshAcp = require('./connectors/dsh-acp');
const workbuddyConnector = require('./connectors/workbuddy');
const doubaoConnector = require('./connectors/doubaowork');
const desktopConnector = require('./connectors/desktop');
const collab = require('./collab');
const worktreeMgr = require('./worktree');
const quotaMonitor = require('./quota-monitor');
const hibernation = require('./hibernation');
const botsMgr = require('./bots');
const personaEngine = require('./persona-engine');
const e2ee = require('./e2ee');
const projectRouter = require('./project-router');
const agentSettings = require('./agent-settings');
const warRoom = require('./war-room');
const repoMemory = require('./repo-memory');
const tokenEconomy = require('./token-economy');
const officeConsolidator = require('./office-consolidator');
const completionWatcher = require('./completion-watcher');
let DashboardQaManager = null;
try {
  ({ DashboardQaManager } = require('./dashboard-qa'));
} catch (err) {
  if (err?.code !== 'MODULE_NOT_FOUND') throw err;
}
const { startLarkBridge } = require('./lark-bridge');
const { startTelegramBridge } = require('./telegram-bridge');
const webPush = require('./web-push');

const RUNTIME_ENV = (typeof process !== 'undefined' && process && process.env) ? process.env : {};
const CONFIG_PATH = RUNTIME_ENV.CO_AGENTS_CONFIG
  ? path.resolve(RUNTIME_ENV.CO_AGENTS_CONFIG)
  : path.join(__dirname, 'config.json');
const WEB_DIR = path.join(__dirname, 'web');
const TASK_OUTPUTS_DIR = path.join(typeof getDataDir === 'function' ? getDataDir() : path.join(__dirname, 'data'), 'outputs');

function saveFullTaskOutput({ threadId = '', turnId = '', title = '', text = '', dir = '' } = {}) {
  const cleanText = String(text || '').trim();
  if (!cleanText) return '';
  try {
    fs.mkdirSync(TASK_OUTPUTS_DIR, { recursive: true });
    const safeThread = String(threadId || 'task').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 64);
    const safeTurn = String(turnId || Date.now().toString(36)).replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 48);
    const outPath = path.join(TASK_OUTPUTS_DIR, `${safeThread}_${safeTurn}.md`);
    const doc = [
      `# ${String(title || threadId || 'Task Output')}`,
      `- Thread ID: ${threadId}`,
      `- Turn ID: ${turnId}`,
      dir ? `- Workspace: ${dir}` : '',
      `- Saved At: ${new Date().toISOString()}`,
      '',
      cleanText
    ].filter(Boolean).join('\n');
    fs.writeFileSync(outPath, doc, 'utf8');
    return outPath;
  } catch {
    return '';
  }
}

function isSubordinateOrInternalThread(threadOrId) {
  const tid = typeof threadOrId === 'string' ? threadOrId : String(threadOrId?.id || '');
  if (!tid) return false;
  if (typeof threadOrId === 'object' && threadOrId?.type === 'collab') return true;
  const ctx = broker.getThreadContext(tid);
  if (ctx?.parentThreadId || ctx?.internalBot || ctx?.internalTriage) return true;
  const rawColon = tid.indexOf(':');
  const rawId = rawColon !== -1 ? tid.slice(rawColon + 1) : tid;
  for (const ct of state.collabThreads || []) {
    for (const s of ct.steps || []) {
      if (s.sessionId && (s.sessionId === rawId || `${s.agentId}:${s.sessionId}` === tid)) return true;
      if (Array.isArray(s.allSessionIds) && s.allSessionIds.includes(rawId)) return true;
      if (Array.isArray(s.delegatedThreadIds) && s.delegatedThreadIds.includes(tid)) return true;
    }
  }
  if (typeof officeConsolidator.isOrchestrationSubordinateOrInternalSession === 'function') {
    const obj = typeof threadOrId === 'object' ? threadOrId : { id: tid };
    if (officeConsolidator.isOrchestrationSubordinateOrInternalSession(obj, {
      collabThreads: state.collabThreads || [],
      internalSessionIds: state.internalSessionIds || {},
      threadContexts: state.threadContexts || {}
    })) return true;
  }
  return false;
}

let nativeCompletionWatcher = null;

function emitSingleTaskCompleted({
  threadId,
  agentId = '',
  ok = true,
  title = '',
  dir = '',
  origin = '',
  text = '',
  error = '',
  turnId = '',
  source = 'hub'
} = {}) {
  const tid = String(threadId || '').trim();
  if (!tid || isSubordinateOrInternalThread(tid)) return;
  const meta = state.warRoomThreadMeta?.[tid] || {};
  const resolvedAgentId = agentId || (tid.includes(':') ? tid.split(':')[0] : '');
  const finalText = String(text || error || '').trim();
  const effTurnId = completionWatcher.buildTurnId(tid, {
    text: finalText || (ok ? 'done' : 'failed'),
    explicitTurnId: turnId
  });
  nativeCompletionWatcher?.markEmitted(tid, effTurnId);
  const outputPath = finalText.length > 600
    ? saveFullTaskOutput({ threadId: tid, turnId: effTurnId, title: title || meta.intentSummary || tid, text: finalText, dir })
    : '';
  const deliverables = completionWatcher.extractDeliverables({ text: finalText, dir, outputPath });
  broadcast('update', {
    type: 'single_turn_completed',
    source,
    origin: origin || meta.origin || 'hub',
    threadId: tid,
    agentId: resolvedAgentId,
    turnId: effTurnId,
    ok: Boolean(ok),
    title: title || meta.intentSummary || tid,
    dir: dir || '',
    summary: finalText.slice(0, 1400),
    fullText: finalText,
    error: ok ? '' : String(error || finalText).slice(0, 320),
    deliverables,
    ts: Date.now()
  });
}

function loadConfig() {
  const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  if (RUNTIME_ENV.CO_AGENTS_PORT) {
    const envPort = Number(RUNTIME_ENV.CO_AGENTS_PORT);
    if (Number.isFinite(envPort) && envPort > 0) parsed.port = envPort;
  }
  if (RUNTIME_ENV.CO_AGENTS_HOST) {
    parsed.host = String(RUNTIME_ENV.CO_AGENTS_HOST).trim();
  }
  return parsed;
}

let config = loadConfig();
let state = loadState();
if (DashboardQaManager && !state.dashboardQaToken) {
  state.dashboardQaToken = 'dqa_' + crypto.randomBytes(20).toString('hex');
  saveState(state);
}
const dashboardQa = DashboardQaManager ? new DashboardQaManager({
  getAgent: () => (config.agents || []).find(a => a.id === 'codex-worker' && a.enabled),
  onSessionUpdate: threadId => {
    broadcast('update', { agentId: 'codex-worker', threadId: `codex-worker:${threadId}`, ts: Date.now() });
  }
}) : null;

function isAllowedDashboardOrigin(origin) {
  if (!origin) return false;
  if (origin === 'null') return true;
  if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(origin)) return true;
  const extra = Array.isArray(config.allowedOrigins) ? config.allowedOrigins : [];
  return extra.some(allowed => typeof allowed === 'string' && allowed.trim() === origin);
}

function dashboardCorsHeaders(req) {
  const origin = req.headers.origin;
  const headers = {
    'Vary': 'Origin, Access-Control-Request-Private-Network',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Dashboard-Qa-Token',
    'Access-Control-Max-Age': '86400'
  };
  if (isAllowedDashboardOrigin(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  if (req.headers['access-control-request-private-network'] === 'true' || origin) {
    headers['Access-Control-Allow-Private-Network'] = 'true';
  }
  return headers;
}

function isDashboardQaAuthorized(req, urlObj) {
  const origin = req.headers.origin;
  if (origin && !isAllowedDashboardOrigin(origin)) return false;
  const headerToken = String(req.headers['x-dashboard-qa-token'] || urlObj.searchParams.get('qa_token') || '').trim();
  if (headerToken && headerToken === state.dashboardQaToken) return true;
  // Allow internal loopback calls without Origin (e.g., local Co_Agents cloud relay-worker.js)
  if (!origin && isLocalRequest(req)) return true;
  return false;
}
const defaultTurboAgentIds = (config.agents || [])
  .filter(a => a && a.enabled !== false && /^(?:turbo|always-proceed|guardrailed[-_]turbo|full[-_]auto)$/i.test(String(a.approvalLevel || '').trim()))
  .map(a => a.id);
broker.loadAutoApproveConfig({
  defaultAgents: defaultTurboAgentIds,
  overrides: state.autoApproveOverrides && typeof state.autoApproveOverrides === 'object' ? state.autoApproveOverrides : null,
  legacyAgents: Array.isArray(state.autoApproveAgents) ? state.autoApproveAgents : []
});
agentSettings.syncRuntimeSettings(config, state, broker);
if (!state.warRoomThreadMeta || typeof state.warRoomThreadMeta !== 'object') {
  state.warRoomThreadMeta = {};
}
if (state.threadContexts && typeof state.threadContexts === 'object') {
  broker.loadThreadContexts(state.threadContexts);
}
if (!Array.isArray(state.internalSessionIds)) {
  state.internalSessionIds = [];
}
const internalSessionSet = new Set(state.internalSessionIds.map(x => String(x || '').trim()).filter(Boolean));
function recordInternalSession(fullId, rawId) {
  let added = false;
  for (const val of [fullId, rawId]) {
    const clean = String(val || '').trim();
    if (clean && !internalSessionSet.has(clean)) {
      internalSessionSet.add(clean);
      state.internalSessionIds.push(clean);
      added = true;
    }
  }
  if (added) {
    if (state.internalSessionIds.length > 600) {
      state.internalSessionIds = state.internalSessionIds.slice(-450);
      internalSessionSet.clear();
      for (const item of state.internalSessionIds) internalSessionSet.add(item);
    }
    saveState(state);
  }
}
warRoom.setInternalSessionListener(recordInternalSession);
botsMgr.setInternalBotSessionListener(recordInternalSession);

function persistThreadContext(threadId, ctx) {
  if (!threadId || !ctx) return null;
  const saved = broker.setThreadContext(threadId, ctx);
  if (saved) {
    state.threadContexts = broker.exportThreadContexts(500);
    saveState(state);
  }
  return saved;
}

function saveWarRoomThreadMeta(threadId, meta) {
  if (!threadId || !meta) return;
  if (!state.warRoomThreadMeta || typeof state.warRoomThreadMeta !== 'object') {
    state.warRoomThreadMeta = {};
  }
  state.warRoomThreadMeta[threadId] = {
    ...meta,
    updatedAt: new Date().toISOString()
  };
  const entries = Object.entries(state.warRoomThreadMeta);
  if (entries.length > 300) {
    entries.sort((a, b) => Date.parse(b[1]?.updatedAt || 0) - Date.parse(a[1]?.updatedAt || 0));
    state.warRoomThreadMeta = Object.fromEntries(entries.slice(0, 250));
  }
  saveState(state);
}

async function launchSingleNativeOrLocalThread({
  agent,
  dir,
  prompt,
  displayPrompt,
  attachments = [],
  requestedProjectId = '',
  requestedProjectName = '',
  modelOverride = '',
  threadContext,
  warRoomMeta = null,
  rawPassthrough = false
}) {
  const isExternalGroupReq = threadContext.audience === 'external_group' || Boolean(threadContext.taintedExternal);
  if (!rawPassthrough && !isExternalGroupReq && dir && dir !== '~' && !String(prompt || '').includes('<repo_memory')) {
    const repoBlock = repoMemory.buildRepoMemoryPromptBlock(dir, {
      audience: threadContext.audience,
      taintedExternal: Boolean(threadContext.taintedExternal)
    });
    if (repoBlock) {
      prompt = `${repoBlock}\n\n${prompt}`;
    }
  }
  const makeFailClosedErr = reason => {
    const err = new Error(`外部群会话受 Fail-Closed 安全护栏保护：受控主通道暂不可用，已拒绝降级至非受控本地通道（${String(reason || 'unavailable').slice(0, 140)}）`);
    err.statusCode = 503;
    return err;
  };

  if (agent.type === 'codex') {
    try {
      const r = await codexAppServer.getClient(agent).sendPrompt({
        cwd: dir,
        text: prompt,
        attachments,
        projectName: requestedProjectName,
        modelOverride,
        threadContext
      });
      if (r.ok && r.threadId) {
        const nativeId = `${agent.id}:${r.threadId}`;
        persistThreadContext(nativeId, { ...threadContext, agentId: agent.id });
        if (warRoomMeta) saveWarRoomThreadMeta(nativeId, warRoomMeta);
        broadcast('update', { threadId: nativeId, ts: Date.now() });
        return {
          id: nativeId,
          rawId: r.threadId,
          type: 'single',
          agentIds: [agent.id],
          title: (warRoomMeta?.intentSummary || displayPrompt || attachments[0]?.name || '附件任务').slice(0, 32),
          dir,
          projectName: requestedProjectName || undefined,
          warRoomMeta: warRoomMeta || undefined,
          status: 'running',
          updatedAt: new Date().toISOString(),
          preview: `${agent.name} 正在执行…`,
          messages: [{ from: 'me', text: displayPrompt || prompt, attachments, time: nowHHMM() }]
        };
      }
      if (isExternalGroupReq) throw makeFailClosedErr('codex app-server did not return threadId');
    } catch (err) {
      if (err.statusCode === 503) throw err;
      console.error(`[Codex AppServer create fallback ${agent.id}]`, err.message);
      if (isExternalGroupReq) throw makeFailClosedErr(err.message);
    }
  } else if (agent.type === 'claude-code') {
    try {
      const convTitle = (warRoomMeta?.intentSummary || displayPrompt || attachments[0]?.name || 'Claude 任务').slice(0, 36);
      const r = await claudeCodeConnector.sendPrompt(agent, {
        cwd: dir,
        text: prompt,
        title: convTitle,
        modelOverride,
        threadContext,
        onDone: ({ ok, sessionId, usage, text: outText, thinking, tools, error }) => {
          const tid = `${agent.id}:${sessionId}`;
          if (!ok && error) threadRuntimeErrors.set(tid, error.slice(0, 320));
          else threadRuntimeErrors.delete(tid);
          tokenEconomy.recordTurnUsage({
            threadId: tid,
            agentId: agent.id,
            tier: agent.tier || 'T3',
            model: modelOverride || agent.defaultModel || '',
            difficulty: warRoomMeta?.difficulty || 'L1',
            usage,
            fallbackTexts: { prompt, text: outText || '', thinking: thinking || '', tools: tools || [] }
          });
          emitSingleTaskCompleted({
            threadId: tid,
            agentId: agent.id,
            ok: Boolean(ok),
            title: convTitle,
            dir,
            origin: warRoomMeta?.origin || threadContext?.origin || 'hub',
            text: outText || '',
            error: error || '',
            source: 'claude-code'
          });
        }
      });
      if (r.ok && r.sessionId) {
        const nativeId = `${agent.id}:${r.sessionId}`;
        persistThreadContext(nativeId, { ...threadContext, agentId: agent.id });
        if (warRoomMeta) saveWarRoomThreadMeta(nativeId, warRoomMeta);
        broadcast('update', { threadId: nativeId, ts: Date.now() });
        return {
          id: nativeId,
          rawId: r.sessionId,
          type: 'single',
          agentIds: [agent.id],
          title: convTitle,
          dir,
          projectName: requestedProjectName || undefined,
          warRoomMeta: warRoomMeta || undefined,
          status: 'running',
          updatedAt: new Date().toISOString(),
          preview: `${agent.name} (${agentSettings.getModelDisplayLabel(agent.id, r.model)}) 正在执行…`,
          messages: [{ from: 'me', text: displayPrompt || prompt, attachments, time: nowHHMM() }]
        };
      }
      if (isExternalGroupReq) throw makeFailClosedErr('claude-code did not return sessionId');
    } catch (err) {
      if (err.statusCode === 503) throw err;
      console.error('[Claude Code create error]', err.message);
      if (isExternalGroupReq) throw makeFailClosedErr(err.message);
    }
  } else if (agent.type === 'antigravity') {
    if (agyAcp.isAvailable(agent)) {
      const resolvedAgProj = requestedProjectId
        ? { projectId: requestedProjectId, name: requestedProjectName }
        : agyConnector.resolveProjectForDir(agent, dir);
      const agProjectId = resolvedAgProj?.projectId || '';
      const convTitle = (warRoomMeta?.intentSummary || displayPrompt || attachments[0]?.name || '附件任务').slice(0, 48);
      const agentForRun = modelOverride ? { ...agent, defaultModel: modelOverride } : agent;
      try {
        let preCreatedSessionId = '';
        if (agProjectId) {
          const pre = await agyConnector.createAntigravityConversation(agentForRun, {
            projectId: agProjectId,
            title: convTitle
          });
          if (pre.ok && pre.conversationId) {
            preCreatedSessionId = pre.conversationId;
          }
        }
        const r = await agyAcp.sendPrompt({
          agentId: agent.id,
          agentConfig: agentForRun,
          threadContext,
          sessionId: preCreatedSessionId || undefined,
          cwd: dir,
          text: prompt,
          attachments,
          onDone: ({ ok, sessionId, usage, text: outText, thinking, tools, error }) => {
            const tid = `${agent.id}:${sessionId}`;
            if (!ok && error) threadRuntimeErrors.set(tid, error.slice(0, 320));
            else threadRuntimeErrors.delete(tid);
            tokenEconomy.recordTurnUsage({
              threadId: tid,
              agentId: agent.id,
              tier: agent.tier || 'T1',
              model: agentForRun.defaultModel || '',
              difficulty: warRoomMeta?.difficulty || 'L1',
              usage,
              fallbackTexts: { prompt, text: outText || '', thinking: thinking || '', tools: tools || [] }
            });
            emitSingleTaskCompleted({
              threadId: tid,
              agentId: agent.id,
              ok: Boolean(ok),
              title: convTitle,
              dir,
              origin: warRoomMeta?.origin || threadContext?.origin || 'hub',
              text: outText || '',
              error: error || '',
              source: 'antigravity-acp'
            });
          }
        });
        if (r.ok && r.sessionId) {
          const nativeId = `${agent.id}:${r.sessionId}`;
          persistThreadContext(nativeId, { ...threadContext, agentId: agent.id });
          if (warRoomMeta) saveWarRoomThreadMeta(nativeId, warRoomMeta);
          broadcast('update', { threadId: nativeId, ts: Date.now() });
          return {
            id: nativeId,
            rawId: r.sessionId,
            type: 'single',
            agentIds: [agent.id],
            title: convTitle.slice(0, 32),
            dir,
            projectId: agProjectId || undefined,
            projectName: requestedProjectName || resolvedAgProj?.name || undefined,
            warRoomMeta: warRoomMeta || undefined,
            status: 'running',
            updatedAt: new Date().toISOString(),
            preview: 'Antigravity 正在思考…',
            messages: [{ from: 'me', text: displayPrompt || prompt, attachments, time: nowHHMM() }]
          };
        }
        if (isExternalGroupReq) throw makeFailClosedErr('antigravity ACP did not return sessionId');
      } catch (err) {
        if (err.statusCode === 503) throw err;
        console.error('[AGY ACP create fallback]', err.message);
        if (isExternalGroupReq) throw makeFailClosedErr(err.message);
      }
    } else if (isExternalGroupReq) {
      throw makeFailClosedErr('antigravity ACP unavailable');
    }
  } else if (agent.type === 'dsh') {
    const targetDshClient = dshAcp.getClientForAudience(threadContext.ownerVerifiedTurn ? 'owner_workspace' : threadContext.audience);
    const agentForRun = modelOverride ? { ...agent, defaultModel: modelOverride } : agent;
    if (targetDshClient.isAvailable(agentForRun)) {
      try {
        const r = await targetDshClient.sendPrompt({
          agentId: agent.id,
          agentConfig: agentForRun,
          threadContext,
          cwd: dir,
          text: prompt,
          attachments,
          onDone: ({ ok, sessionId, usage, text: outText, thinking, tools, error }) => {
            const tid = `${agent.id}:${sessionId}`;
            if (!ok && error) threadRuntimeErrors.set(tid, error.slice(0, 320));
            else threadRuntimeErrors.delete(tid);
            tokenEconomy.recordTurnUsage({
              threadId: tid,
              agentId: agent.id,
              tier: agent.tier || 'T2',
              model: agentForRun.defaultModel || '',
              difficulty: warRoomMeta?.difficulty || 'L1',
              usage,
              fallbackTexts: { prompt, text: outText || '', thinking: thinking || '', tools: tools || [] }
            });
            emitSingleTaskCompleted({
              threadId: tid,
              agentId: agent.id,
              ok: Boolean(ok),
              title: (warRoomMeta?.intentSummary || displayPrompt || attachments[0]?.name || '附件任务').slice(0, 32),
              dir,
              origin: warRoomMeta?.origin || threadContext?.origin || 'hub',
              text: outText || '',
              error: error || '',
              source: 'dsh-acp'
            });
          }
        });
        if (r.ok && r.sessionId) {
          const nativeId = `${agent.id}:${r.sessionId}`;
          persistThreadContext(nativeId, { ...threadContext, agentId: agent.id });
          if (warRoomMeta) saveWarRoomThreadMeta(nativeId, warRoomMeta);
          broadcast('update', { threadId: nativeId, ts: Date.now() });
          return {
            id: nativeId,
            rawId: r.sessionId,
            type: 'single',
            agentIds: [agent.id],
            title: (warRoomMeta?.intentSummary || displayPrompt || attachments[0]?.name || '附件任务').slice(0, 32),
            dir,
            warRoomMeta: warRoomMeta || undefined,
            status: 'running',
            updatedAt: new Date().toISOString(),
            preview: 'DSH 正在思考…',
            messages: [{ from: 'me', text: displayPrompt || prompt, attachments, time: nowHHMM() }]
          };
        }
        if (isExternalGroupReq) throw makeFailClosedErr('dsh read-only ACP did not return sessionId');
      } catch (err) {
        if (err.statusCode === 503) throw err;
        console.error('[DSH ACP create fallback]', err.message);
        if (isExternalGroupReq) throw makeFailClosedErr(err.message);
      }
    } else if (isExternalGroupReq) {
      throw makeFailClosedErr('dsh read-only ACP unavailable');
    }
  }

  if (isExternalGroupReq) {
    throw makeFailClosedErr(`unsupported unguarded agent type (${agent.type})`);
  }

  // Local fallback thread
  const localThread = {
    id: `local-${Date.now()}`,
    type: 'single',
    agentIds: [agent.id],
    title: (warRoomMeta?.intentSummary || displayPrompt || '新任务').slice(0, 32),
    dir,
    warRoomMeta: warRoomMeta || undefined,
    status: 'running',
    updatedAt: new Date().toISOString(),
    preview: `${agent.name} 已接单，正在执行...`,
    messages: [{ from: 'me', text: displayPrompt || prompt, time: nowHHMM() }]
  };
  state.localThreads.unshift(localThread);
  if (threadContext) {
    broker.setThreadContext(localThread.id, { ...threadContext, agentId: agent.id });
  }
  const syncLocalNativeContext = sid => {
    const cleanSid = String(sid || '').trim();
    if (!cleanSid || /^(?:dsh-)?pending-\d+$/i.test(cleanSid)) return;
    if (threadContext) {
      broker.setThreadContext(`${agent.id}:${cleanSid}`, { ...threadContext, agentId: agent.id });
    }
  };
  if (warRoomMeta) saveWarRoomThreadMeta(localThread.id, warRoomMeta);
  persistAndBroadcast();

  if (agent.type === 'codex') {
    codexConnector.runCodexTask(agent, {
      prompt,
      cwd: dir,
      modelOverride,
      threadContext,
      onEvent: ev => {
        if (ev.sessionId) {
          localThread.codexSessionId = ev.sessionId;
          syncLocalNativeContext(ev.sessionId);
        }
        if (ev.type === 'message' && ev.text) {
          localThread.preview = ev.text.slice(0, 70);
          persistAndBroadcast();
        }
      },
      onDone: ({ sessionId, usage, lastText }) => {
        if (sessionId) {
          localThread.codexSessionId = sessionId;
          syncLocalNativeContext(sessionId);
        }
        const effTid = sessionId ? `${agent.id}:${sessionId}` : localThread.id;
        tokenEconomy.recordTurnUsage({
          threadId: effTid,
          agentId: agent.id,
          tier: agent.tier || 'T3',
          model: modelOverride || agent.defaultModel || '',
          difficulty: warRoomMeta?.difficulty || 'L1',
          usage,
          fallbackTexts: { prompt, text: lastText || '' }
        });
        localThread.status = 'idle';
        localThread.updatedAt = new Date().toISOString();
        localThread.preview = lastText.slice(0, 70);
        localThread.messages.push({ from: agent.id, text: lastText, time: nowHHMM() });
        persistAndBroadcast();
        emitSingleTaskCompleted({
          threadId: effTid,
          agentId: agent.id,
          ok: true,
          title: localThread.title,
          dir,
          origin: warRoomMeta?.origin || threadContext?.origin || 'hub',
          text: lastText || '',
          source: 'codex-cli'
        });
      }
    });
  } else if (agent.type === 'antigravity') {
    const fallbackAgProj = requestedProjectId
      ? { projectId: requestedProjectId }
      : agyConnector.resolveProjectForDir(agent, dir);
    agyConnector.createAntigravityConversation(agent, {
      projectId: fallbackAgProj?.projectId || '',
      title: localThread.title,
      prompt
    }).then(r => {
      if (!r.ok) {
        localThread.status = 'idle';
        localThread.preview = r.error;
        localThread.messages.push({ from: agent.id, text: r.error, time: nowHHMM() });
        persistAndBroadcast();
        return;
      }
      localThread.agConversationId = r.conversationId;
      syncLocalNativeContext(r.conversationId);
      localThread.status = 'running';
      localThread.preview = 'Antigravity 正在思考回复...';
      persistAndBroadcast();
      agyConnector.watchAntigravityReply(agent, r.conversationId, {
        onReply: ({ text, done }) => {
          const last = localThread.messages[localThread.messages.length - 1];
          if (last && last.from === agent.id) {
            last.text = text;
            last.time = nowHHMM();
          } else {
            localThread.messages.push({ from: agent.id, text, time: nowHHMM() });
          }
          localThread.status = done ? 'idle' : 'running';
          localThread.updatedAt = new Date().toISOString();
          localThread.preview = text.slice(0, 70);
          persistAndBroadcast();
        }
      });
    });
  } else if (agent.type === 'dsh') {
    dshConnector.sendDshPrompt(agent, {
      cwd: dir,
      text: prompt,
      onSessionId: realSid => {
        if (realSid) {
          localThread.dshSessionId = realSid;
          syncLocalNativeContext(realSid);
        }
      }
    }).then(r => {
      if (!r.ok) {
        localThread.status = 'failed';
        localThread.runtimeError = r.error;
        localThread.preview = r.error;
        localThread.messages.push({ from: agent.id, text: r.error, time: nowHHMM() });
        persistAndBroadcast();
        return;
      }
      localThread.dshSessionId = r.sessionId;
      syncLocalNativeContext(r.sessionId);
      localThread.status = 'running';
      localThread.preview = 'DeepSeek Harness 正在执行中...';
      persistAndBroadcast();
      dshConnector.watchDshReply(agent, r.sessionId, {
        beforeCount: 0,
        onProgress: snippet => {
          if (snippet) {
            localThread.preview = String(snippet).slice(0, 80);
            persistAndBroadcast();
          }
        },
        onReply: ({ text: replyText, done, ok, error }) => {
          const failed = ok === false;
          localThread.status = done ? (failed ? 'failed' : 'idle') : 'running';
          if (failed && (error || replyText)) localThread.runtimeError = String(error || replyText).slice(0, 320);
          localThread.updatedAt = new Date().toISOString();
          localThread.preview = String(replyText || error || '').slice(0, 70);
          localThread.messages.push({ from: agent.id, text: replyText || error || '', time: nowHHMM() });
          persistAndBroadcast();
        }
      });
    });
  } else if (agent.type === 'workbuddy') {
    workbuddyConnector.runWorkBuddyTask(agent, {
      prompt,
      cwd: dir,
      onDone: ({ sessionId, lastText }) => {
        if (sessionId) localThread.wbSessionId = sessionId;
        localThread.status = 'idle';
        localThread.updatedAt = new Date().toISOString();
        localThread.preview = lastText.slice(0, 70);
        localThread.messages.push({ from: agent.id, text: lastText, time: nowHHMM() });
        persistAndBroadcast();
        emitSingleTaskCompleted({
          threadId: effTid,
          agentId: agent.id,
          ok: true,
          title: localThread.title,
          dir,
          origin: warRoomMeta?.origin || threadContext?.origin || 'hub',
          text: lastText || '',
          source: 'codex-cli'
        });
      }
    });
  } else if (agent.type === 'doubaowork') {
    doubaoConnector.sendDoubaoPrompt(agent, { text: prompt }).then(r => {
      localThread.status = 'idle';
      localThread.updatedAt = new Date().toISOString();
      const replyText = r.ok ? (r.reply || '已发送到豆包工作。') : r.error;
      localThread.preview = replyText.slice(0, 70);
      localThread.messages.push({ from: agent.id, text: replyText, time: nowHHMM() });
      persistAndBroadcast();
    });
  } else {
    const r = desktopConnector.dispatchToDesktopAgent(agent, { prompt, cwd: dir });
    localThread.status = 'idle';
    localThread.preview = r.note.slice(0, 70);
    localThread.messages.push({ from: agent.id, text: r.note, time: nowHHMM() });
    persistAndBroadcast();
  }

  return localThread;
}
let larkBridgeInstance = null;
let telegramBridgeInstance = null;
const INTERNAL_BRIDGE_TOKEN = 'caint_' + crypto.randomBytes(24).toString('hex');
const sseClients = new Set();
const threadRuntimeErrors = new Map(); // threadId -> string

broker.on('change', ev => {
  broadcast('update', { ...(ev || {}), ts: Date.now() });
});

// Wire real-time ACP quota/rate-limit notices directly into the zero-token quota monitor
agyAcp.setQuotaListener(ev => {
  quotaMonitor.recordQuotaEvent('antigravity', ev);
  broadcast('update', { type: 'quota_updated', agentId: 'antigravity', ts: Date.now() });
});
dshAcp.setQuotaListener(ev => {
  quotaMonitor.recordQuotaEvent('dsh', ev);
  broadcast('update', { type: 'quota_updated', agentId: 'dsh', ts: Date.now() });
});
if (dshAcp.readOnlyClient?.setQuotaListener) {
  dshAcp.readOnlyClient.setQuotaListener(ev => {
    quotaMonitor.recordQuotaEvent('dsh', ev);
    broadcast('update', { type: 'quota_updated', agentId: 'dsh', ts: Date.now() });
  });
}

// Configure safe idle agent process hibernation
hibernation.configure({
  enabled: config.hibernation?.enabled !== false,
  idleMinutes: Number(config.hibernation?.idleMinutes) || 30,
  getClients: () => [
    agyAcp,
    dshAcp,
    ...(dshAcp.readOnlyClient ? [dshAcp.readOnlyClient] : []),
    workbuddyConnector.workbuddyAcp,
    ...codexAppServer.getAllClients()
  ],
  getCollabThreads: () => state.collabThreads || [],
  onHibernate: rec => {
    console.log(`[Hibernation] Safely paused idle ${rec.displayName} (pid ${rec.pid}, idle ${rec.idleSeconds}s)`);
    broadcast('update', { type: 'agent_hibernated', ...rec, ts: Date.now() });
  }
});

function getRelayE2eeStatus() {
  try {
    const p = path.join(__dirname, 'data', 'relay-config.json');
    if (fs.existsSync(p)) {
      const cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (cfg?.e2eeKey) {
        return { enabled: true, fingerprint: e2ee.keyFingerprint(cfg.e2eeKey) };
      }
    }
  } catch {}
  return { enabled: false, fingerprint: null };
}

function recordRecentWorkspace(dir) {
  if (!dir || dir === '~') return;
  const resolved = dir.replace(/^~/, os.homedir());
  if (!fs.existsSync(resolved)) return;
  if (!Array.isArray(state.recentWorkspaces)) state.recentWorkspaces = [];
  state.recentWorkspaces = [resolved, ...state.recentWorkspaces.filter(d => d !== resolved)].slice(0, 12);
  saveState(state);
}

function collectRecentWorkspaces(threads = []) {
  const home = os.homedir();
  const seen = new Set();
  const list = [];
  const add = d => {
    if (!d || d === '~') return;
    const p = String(d).replace(/^~/, home);
    if (seen.has(p)) return;
    try {
      if (fs.existsSync(p) && fs.statSync(p).isDirectory()) {
        seen.add(p);
        list.push(p);
      }
    } catch {}
  };
  for (const d of (state.recentWorkspaces || [])) add(d);
  add(config.defaultWorkspace);
  for (const t of threads) {
    if (t.dir && t.dir !== home) add(t.dir);
    if (list.length >= 10) break;
  }
  return list.slice(0, 10);
}

function listHostDirectory(rawDir) {
  const home = os.homedir();
  const baseInput = (rawDir && String(rawDir).trim()) ? String(rawDir).trim() : (config.defaultWorkspace || home);
  let target = baseInput === '~' ? home : baseInput.replace(/^~\//, home + path.sep);
  target = path.resolve(target);

  // Security boundary: restrict browsing inside user's HOME directory (or /tmp)
  const allowedRoots = [home, '/tmp', '/private/tmp'];
  const inAllowed = allowedRoots.some(r => target === r || target.startsWith(r + path.sep));
  if (!inAllowed) target = home;

  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
    target = home;
  }

  const parent = (target !== home && target.startsWith(home + path.sep)) ? path.dirname(target) : null;
  const isGit = fs.existsSync(path.join(target, '.git'));

  const entries = [];
  try {
    const items = fs.readdirSync(target, { withFileTypes: true });
    for (const ent of items) {
      if (!ent.isDirectory()) continue;
      if (ent.name.startsWith('.')) continue;
      if (ent.name === 'node_modules' || ent.name === 'Library') continue;
      const full = path.join(target, ent.name);
      let gitFlag = false;
      try { gitFlag = fs.existsSync(path.join(full, '.git')); } catch {}
      entries.push({ name: ent.name, path: full, isGit: gitFlag });
    }
  } catch (err) {
    return { ok: false, error: `无法读取目录: ${err.message}` };
  }

  entries.sort((a, b) => {
    if (a.isGit !== b.isGit) return a.isGit ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-CN');
  });

  const quickRoots = [];
  const rootCandidates = [
    { label: 'Desktop', path: path.join(home, 'Desktop') },
    { label: 'Documents', path: path.join(home, 'Documents') },
    { label: 'Downloads', path: path.join(home, 'Downloads') },
    { label: 'Projects', path: path.join(home, 'Projects') },
    { label: 'Code', path: path.join(home, 'Code') },
    { label: 'Workspace', path: path.join(home, 'Workspace') },
    { label: '主目录 ~', path: home }
  ];
  for (const rc of rootCandidates) {
    try {
      if (fs.existsSync(rc.path) && fs.statSync(rc.path).isDirectory()) {
        quickRoots.push(rc);
      }
    } catch {}
  }

  return {
    ok: true,
    current: target,
    parent,
    home,
    isGit,
    quickRoots,
    recentDirs: collectRecentWorkspaces(),
    entries: entries.slice(0, 120)
  };
}

function createHostDirectory(parentRaw, nameRaw) {
  const home = os.homedir();
  const name = String(nameRaw || '').trim();
  if (!name || name === '.' || name === '..' || /[/\\:\0]/.test(name) || name.length > 80) {
    return { ok: false, error: '文件夹名称不合法' };
  }
  const parentBase = (parentRaw && String(parentRaw).trim()) ? String(parentRaw).trim() : home;
  const parent = path.resolve(parentBase === '~' ? home : parentBase.replace(/^~\//, home + path.sep));
  if (!(parent === home || parent.startsWith(home + path.sep))) {
    return { ok: false, error: '仅允许在用户主目录内新建文件夹' };
  }
  if (!fs.existsSync(parent) || !fs.statSync(parent).isDirectory()) {
    return { ok: false, error: '父目录不存在' };
  }
  const created = path.join(parent, name);
  try {
    fs.mkdirSync(created, { recursive: true });
    recordRecentWorkspace(created);
    return { ok: true, path: created, name };
  } catch (err) {
    return { ok: false, error: `创建失败: ${err.message}` };
  }
}

function getLanIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return '127.0.0.1';
}

function nowHHMM() {
  return new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function broadcast(event = 'update', payload = { ts: Date.now() }) {
  const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try { res.write(frame); } catch { sseClients.delete(res); }
  }
}

function persistAndBroadcast() {
  state.threadContexts = broker.exportThreadContexts(500);
  saveState(state);
  broadcast('update', { ts: Date.now() });
}

async function computeAgentsSummary() {
  const out = [];
  for (const a of config.agents.filter(x => x.enabled !== false)) {
    let status = 'idle';
    if (a.type === 'codex') status = codexConnector.getAgentStatus(a);
    else if (a.type === 'claude-code') status = claudeCodeConnector.getClaudeStatus(a);
    else if (a.type === 'antigravity') status = await agyConnector.getAntigravityStatus(a);
    else if (a.type === 'dsh') status = dshConnector.getDshStatus(a);
    else if (a.type === 'workbuddy') status = workbuddyConnector.getWorkBuddyStatus(a);
    else if (a.type === 'doubaowork') status = doubaoConnector.getDoubaoStatus(a);
    else status = desktopConnector.getDesktopAgentStatus(a);

    const hasRunningCollab = state.collabThreads.some(t => t.status === 'running' && t.agentIds.includes(a.id));
    if (hasRunningCollab) status = 'running';

    // Interactive broker takes priority for live streaming & pending remote approvals
    const allPending = broker.getAllInteractions();
    if (allPending.some(p => p.threadId.startsWith(`${a.id}:`))) {
      status = 'waiting';
    } else if (status === 'idle') {
      for (const tid of broker.streams.keys()) {
        if (tid.startsWith(`${a.id}:`)) {
          status = 'running';
          break;
        }
      }
    }

    out.push(agentSettings.enrichAgentSummary({
      id: a.id,
      name: a.name,
      sub: a.sub,
      avatar: a.avatar,
      tint: a.tint,
      type: a.type,
      defaultModel: a.defaultModel || undefined,
      approvalLevel: a.approvalLevel || undefined,
      status
    }, a));
  }
  return out;
}

function extractThreadLastAgentSummary(t) {
  const msgs = Array.isArray(t?.messages) ? t.messages : [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (!m || m.from === 'me') continue;
    const raw = String(m.text || '')
      .replace(/```[\s\S]*?```/g, ' [代码片段] ')
      .replace(/[#>*_`]+/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (raw) {
      return {
        lastAgentReply: raw.slice(0, 280),
        lastAgentFrom: String(m.from || ''),
        lastReplyAt: m.at || t.updatedAt || null
      };
    }
  }
  const steps = Array.isArray(t?.steps) ? t.steps : [];
  for (let i = steps.length - 1; i >= 0; i--) {
    const st = steps[i];
    if (!st) continue;
    if (st.state === 'failed' && st.error) {
      return {
        lastAgentReply: `执行失败：${String(st.error).replace(/\s+/g, ' ').trim()}`.slice(0, 280),
        lastAgentFrom: String(st.agentId || ''),
        lastReplyAt: st.finishedAt || st.updatedAt || t.updatedAt || null
      };
    }
    if ((st.state === 'done' || st.state === 'skipped') && st.checkpoint?.comment) {
      const txt = String(st.checkpoint.comment).replace(/\s+/g, ' ').trim();
      if (txt) {
        return {
          lastAgentReply: txt.slice(0, 280),
          lastAgentFrom: String(st.agentId || ''),
          lastReplyAt: st.finishedAt || st.updatedAt || t.updatedAt || null
        };
      }
    }
  }
  return {
    lastAgentReply: '',
    lastAgentFrom: '',
    lastReplyAt: null
  };
}

async function computeAllThreads() {
  const all = [];

  for (const t of state.collabThreads) {
    const lastSum = extractThreadLastAgentSummary(t);
    const failedStepCount = (!t.cancelled && Array.isArray(t.steps))
      ? t.steps.filter(s => s && s.state === 'failed').length
      : 0;
    all.push({
      id: t.id,
      type: 'collab',
      mode: t.mode || 'serial',
      squadName: t.squadName || '',
      useWorktree: Boolean(t.useWorktree),
      agentIds: t.agentIds,
      title: t.title,
      dir: t.dir,
      warRoomMeta: t.warRoomMeta || state.warRoomThreadMeta?.[t.id] || undefined,
      orchestrationVersion: t.orchestrationVersion || 1,
      orchestrationHistory: Array.isArray(t.orchestrationHistory) ? t.orchestrationHistory.slice(-10) : undefined,
      economyAlert: t.economyAlert || undefined,
      cancelled: Boolean(t.cancelled),
      terminatedAt: t.terminatedAt || undefined,
      tokenUsage: t.tokenUsage || undefined,
      status: t.status,
      updatedAt: t.updatedAt,
      preview: t.preview,
      lastAgentReply: lastSum.lastAgentReply || undefined,
      lastAgentFrom: lastSum.lastAgentFrom || undefined,
      lastReplyAt: lastSum.lastReplyAt || undefined,
      failedStepCount: failedStepCount || undefined,
      steps: t.steps
    });
  }

  const nativeCodexIds = new Set();
  const nativeClaudeIds = new Set();
  const nativeAgyIds = new Set();
  const nativeDshIds = new Set();
  const nativeThreads = [];

  for (const a of config.agents) {
    if (a.enabled === false) continue;
    if (a.type === 'codex') {
      const list = codexConnector.listCodexSessions(a, 25);
      for (const item of list) nativeCodexIds.add(item.rawId);
      nativeThreads.push(...list);
    } else if (a.type === 'claude-code') {
      const list = claudeCodeConnector.listClaudeSessions(a, 25);
      for (const item of list) nativeClaudeIds.add(item.rawId);
      nativeThreads.push(...list);
    } else if (a.type === 'antigravity') {
      const list = await agyConnector.listAntigravitySessions(a, 15);
      for (const item of list) nativeAgyIds.add(item.rawId);
      nativeThreads.push(...list);
    } else if (a.type === 'dsh') {
      const list = dshConnector.listDshSessions(a, 15);
      for (const item of list) nativeDshIds.add(item.rawId);
      nativeThreads.push(...list);
    } else if (a.type === 'workbuddy') {
      nativeThreads.push(...workbuddyConnector.listWorkBuddySessions(a, 15));
    } else if (a.type === 'doubaowork') {
      nativeThreads.push(...(await doubaoConnector.listDoubaoSessions(a)));
    }
  }

  const collabIndex = officeConsolidator.buildCollabChildIndex(state.collabThreads);

  for (const t of state.localThreads) {
    // Once the desktop app has persisted this native session, deduplicate so only the native synced thread shows
    if (t.codexSessionId && nativeCodexIds.has(t.codexSessionId)) continue;
    if (t.claudeSessionId && nativeClaudeIds.has(t.claudeSessionId)) continue;
    if (t.agConversationId && nativeAgyIds.has(t.agConversationId)) continue;
    if (t.dshSessionId && nativeDshIds.has(t.dshSessionId)) continue;
    if (officeConsolidator.isOrchestrationSubordinateOrInternalSession(t, { collabIndex, internalSessionSet, broker })) {
      continue;
    }
    const lastSum = extractThreadLastAgentSummary(t);
    all.push({
      id: t.id,
      type: 'single',
      agentIds: t.agentIds,
      title: t.title,
      dir: t.dir,
      status: t.status,
      updatedAt: t.updatedAt,
      preview: t.preview,
      lastAgentReply: lastSum.lastAgentReply || undefined,
      lastAgentFrom: lastSum.lastAgentFrom || undefined,
      lastReplyAt: lastSum.lastReplyAt || undefined
    });
  }

  for (const nt of nativeThreads) {
    if (officeConsolidator.isOrchestrationSubordinateOrInternalSession(nt, { collabIndex, internalSessionSet, broker })) {
      continue;
    }
    all.push(nt);
  }

  // Overlay live interactive broker waiting/streaming state & War Room metadata onto every thread
  const wrMetaMap = state.warRoomThreadMeta || {};
  for (const t of all) {
    if (!t.warRoomMeta && wrMetaMap[t.id]) {
      t.warRoomMeta = wrMetaMap[t.id];
    }
    if (!t.tokenUsage) {
      const tu = tokenEconomy.getThreadUsage(t.id);
      if (tu) {
        t.tokenUsage = {
          totalTokens: tu.totalTokens,
          netTokens: tu.netTokens,
          weightedCostUnits: tu.weightedCostUnits,
          sotaTokens: tu.sotaTokens,
          sotaNetTokens: tu.sotaNetTokens,
          bulkTokens: tu.bulkTokens,
          interactionTokens: tu.interactionTokens,
          interactionNetTokens: tu.interactionNetTokens,
          interactionPct: tu.interactionPct,
          exceedsSingleAgentCost: tu.exceedsSingleAgentCost,
          inputTokens: tu.inputTokens,
          cachedInputTokens: tu.cachedInputTokens,
          outputTokens: tu.outputTokens,
          cacheHitPct: tu.cacheHitPct,
          t3OffloadPct: tu.t3OffloadPct,
          sotaSharePct: tu.sotaSharePct,
          source: tu.source
        };
      }
    }
    if (t.type === 'collab') {
      const childLive = officeConsolidator.findCollabChildLiveState(t, broker);
      if (childLive.interaction) {
        t.status = 'waiting';
        t.waitingAction = childLive.interaction;
        t.preview = `待审批 (${childLive.interaction.stepLabel}): ${childLive.interaction.title}`;
      } else if (childLive.stream && t.status === 'running') {
        if (childLive.stream.label) {
          t.preview = `${childLive.stream.stepLabel}: ${childLive.stream.label}`;
        }
        t.liveProgress = {
          agentId: childLive.stream.agentId,
          stepId: childLive.stream.stepId,
          label: childLive.stream.label || '',
          thinking: childLive.stream.thinking || '',
          liveText: childLive.stream.text || '',
          tools: Array.isArray(childLive.stream.tools) ? childLive.stream.tools : []
        };
      }
      continue;
    }
    const inter = broker.getInteraction(t.id);
    const stream = broker.getStream(t.id);
    if (inter) {
      t.status = 'waiting';
      t.waitingAction = inter;
      t.preview = `待审批: ${inter.title}`;
    } else if (stream) {
      t.status = 'running';
      t.preview = stream.label || t.preview;
    }
  }

  all.sort((a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime());
  return all;
}

async function getThreadDetail(threadId) {
  const collabT = state.collabThreads.find(t => t.id === threadId);
  if (collabT) {
    const childLive = officeConsolidator.findCollabChildLiveState(collabT, broker);
    const blockedStep = (collabT.steps || []).find(s => s.state === 'blocked' && s.decisionGate?.status === 'pending');
    const failedStep = (collabT.steps || []).find(s => s.state === 'failed');
    let waitingAction = null;
    if (childLive.interaction) {
      waitingAction = childLive.interaction;
    } else if (blockedStep) {
      const g = blockedStep.decisionGate;
      waitingAction = {
        kind: 'decision_gate',
        interactive: true,
        gateId: g.gateId,
        stepId: blockedStep.id,
        title: `决策门禁 · ${blockedStep.title || blockedStep.label}`,
        detail: g.question,
        options: Array.isArray(g.options) && g.options.length
          ? g.options.map((o, idx) => ({ id: o, label: o, style: idx === 0 ? 'primary' : 'secondary' }))
          : [
              { id: '同意继续', label: '同意继续', style: 'primary' },
              { id: 'reject', label: '拒绝/跳过', style: 'danger' }
            ]
      };
    } else if (failedStep) {
      waitingAction = {
        kind: failedStep.circuitBroken ? 'circuit_broken' : 'collab_failed',
        stepId: failedStep.id,
        circuitBroken: Boolean(failedStep.circuitBroken),
        rateLimited: Boolean(failedStep.rateLimited),
        title: failedStep.circuitBroken
          ? `已熔断（连续失败 ${failedStep.attempts || 3} 次）· ${failedStep.title || failedStep.label}`
          : `协同环节「${failedStep.title || failedStep.label}」执行失败`,
        detail: failedStep.error || '该环节已中断，可点击下方按钮重试、切换 Agent 或跳过'
      };
    }
    const liveProgress = childLive.stream
      ? {
          ...(collabT.liveProgress || {}),
          agentId: childLive.stream.agentId,
          stepId: childLive.stream.stepId,
          label: childLive.stream.label || collabT.liveProgress?.label || '',
          thinking: childLive.stream.thinking || collabT.liveProgress?.thinking || '',
          liveText: childLive.stream.text || collabT.liveProgress?.liveText || '',
          tools: Array.isArray(childLive.stream.tools) ? childLive.stream.tools : (collabT.liveProgress?.tools || [])
        }
      : collabT.liveProgress;
    return {
      ...collabT,
      ...(childLive.interaction ? { status: 'waiting' } : {}),
      ...(liveProgress ? { liveProgress } : {}),
      waitingAction
    };
  }

  const localT = state.localThreads.find(t => t.id === threadId);
  if (localT) return localT;

  const colon = threadId.indexOf(':');
  if (colon === -1) return null;
  const agentId = threadId.slice(0, colon);
  const rawId = threadId.slice(colon + 1);
  const agent = config.agents.find(a => a.id === agentId);
  if (!agent) return null;

  if (agent.type === 'codex') {
    const list = codexConnector.listCodexSessions(agent, 60);
    const meta = list.find(x => x.id === threadId) || {
      id: threadId,
      rawId,
      type: 'single',
      agentIds: [agentId],
      title: `会话 ${rawId.slice(0, 8)}`,
      status: 'idle',
      updatedAt: new Date().toISOString()
    };
    const detail = codexConnector.getCodexMessages(agent, rawId);
    const liveInter = broker.getInteraction(threadId);
    const liveStream = broker.getStream(threadId);
    const waitingAction = liveInter || detail.waitingAction || null;
    const liveProgress = liveStream || detail.liveProgress || null;
    return {
      ...meta,
      status: waitingAction ? 'waiting' : (liveProgress ? 'running' : meta.status),
      dir: detail.dir || meta.dir,
      messages: detail.messages,
      liveProgress,
      waitingAction,
      runtimeError: threadRuntimeErrors.get(threadId) || null
    };
  }

  if (agent.type === 'claude-code') {
    const list = claudeCodeConnector.listClaudeSessions(agent, 50);
    const meta = list.find(x => x.id === threadId) || {
      id: threadId,
      rawId,
      type: 'single',
      agentIds: [agentId],
      title: `Claude ${rawId.slice(0, 8)}`,
      status: 'idle',
      updatedAt: new Date().toISOString()
    };
    const detail = claudeCodeConnector.getClaudeMessages(agent, rawId);
    const liveInter = broker.getInteraction(threadId);
    const liveStream = broker.getStream(threadId);
    return {
      ...meta,
      warRoomMeta: state.warRoomThreadMeta?.[threadId] || undefined,
      status: liveInter ? 'waiting' : (liveStream ? 'running' : meta.status),
      dir: (detail.dir && detail.dir !== '~') ? detail.dir : meta.dir,
      messages: detail.messages,
      liveProgress: liveStream || null,
      waitingAction: liveInter || null,
      runtimeError: threadRuntimeErrors.get(threadId) || null
    };
  }

  if (agent.type === 'antigravity') {
    const list = await agyConnector.listAntigravitySessions(agent, 30);
    const meta = list.find(x => x.id === threadId) || {
      id: threadId,
      rawId,
      type: 'single',
      agentIds: [agentId],
      title: `Antigravity ${rawId.slice(0, 8)}`,
      status: 'idle',
      updatedAt: new Date().toISOString()
    };
    const liveInter = broker.getInteraction(threadId);
    const liveStream = broker.getStream(threadId);
    const isRunning = Boolean(liveStream || liveInter || meta.status === 'running' || meta.status === 'waiting');
    const detail = agyConnector.getAntigravityMessages(agent, rawId, { isRunning });
    const waitingAction = liveInter || detail.waitingAction || null;
    const liveProgress = liveStream || detail.liveProgress || null;
    return {
      ...meta,
      status: waitingAction ? 'waiting' : (liveProgress ? 'running' : meta.status),
      dir: (meta.dir && meta.dir !== '~') ? meta.dir : detail.dir,
      messages: detail.messages,
      liveProgress,
      waitingAction,
      runtimeError: threadRuntimeErrors.get(threadId) || null
    };
  }

  if (agent.type === 'dsh') {
    const list = dshConnector.listDshSessions(agent, 30);
    const meta = list.find(x => x.id === threadId) || {
      id: threadId,
      rawId,
      type: 'single',
      agentIds: [agentId],
      title: `DeepSeek ${rawId.slice(0, 12)}`,
      status: 'idle',
      updatedAt: new Date().toISOString()
    };
    const detail = dshConnector.getDshMessages(agent, rawId);
    const liveInter = broker.getInteraction(threadId);
    const liveStream = broker.getStream(threadId);
    const waitingAction = liveInter || detail.waitingAction || null;
    const liveProgress = liveStream || detail.liveProgress || null;
    return {
      ...meta,
      status: waitingAction ? 'waiting' : (liveProgress ? 'running' : meta.status),
      dir: (meta.dir && meta.dir !== '~') ? meta.dir : detail.dir,
      messages: detail.messages,
      liveProgress,
      waitingAction,
      runtimeError: threadRuntimeErrors.get(threadId) || null
    };
  }

  if (agent.type === 'workbuddy') {
    const list = workbuddyConnector.listWorkBuddySessions(agent, 30);
    const meta = list.find(x => x.id === threadId) || {
      id: threadId,
      rawId,
      type: 'single',
      agentIds: [agentId],
      title: `WorkBuddy ${rawId.slice(0, 8)}`,
      status: 'idle',
      updatedAt: new Date().toISOString()
    };
    const detail = workbuddyConnector.getWorkBuddyMessages(agent, rawId);
    const liveInter = broker.getInteraction(threadId);
    const liveStream = broker.getStream(threadId);
    return {
      ...meta,
      status: liveInter ? 'waiting' : (liveStream ? 'running' : meta.status),
      dir: detail.dir,
      messages: detail.messages,
      liveProgress: liveStream || null,
      waitingAction: liveInter || null
    };
  }

  if (agent.type === 'doubaowork') {
    const detail = await doubaoConnector.getDoubaoMessages(agent);
    return {
      id: threadId,
      rawId,
      type: 'single',
      agentIds: [agentId],
      title: '豆包工作 · 桌面会话',
      dir: detail.dir,
      status: 'idle',
      updatedAt: new Date().toISOString(),
      messages: detail.messages
    };
  }

  return null;
}

function isLocalRequest(req) {
  const addr = req.socket.remoteAddress || '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function hasReverseProxyHeaders(req) {
  return Boolean(
    req.headers['x-forwarded-for']
    || req.headers['x-forwarded-host']
    || req.headers['x-real-ip']
    || req.headers['cf-connecting-ip']
    || req.headers['forwarded']
  );
}

function isLoopbackHostHeader(hostHeader) {
  const h = String(hostHeader || '').trim();
  if (!h) return false;
  return /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(h);
}

function isDirectLoopbackRequest(req) {
  return isLocalRequest(req) && !hasReverseProxyHeaders(req) && isLoopbackHostHeader(req.headers.host);
}

function hasValidPairToken(req, urlObj) {
  const tokenParam = urlObj.searchParams.get('token');
  const authHeader = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const cookie = req.headers.cookie || '';
  const cookieMatch = cookie.match(/co_agents_token=([^;]+)/);
  const token = tokenParam || authHeader || (cookieMatch ? cookieMatch[1] : '');
  return Boolean(token && token === state.pairToken);
}

function isLocalBrowserRequest(req) {
  if (!isDirectLoopbackRequest(req)) return false;
  // Never trust forgeable Origin/Referer/Sec-Fetch-Site headers while an external_group turn is active!
  if (!broker.hasActiveExternalGroupTurn()) {
    const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (secFetchSite === 'same-origin') return true;
    const origin = String(req.headers.origin || '');
    if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(origin)) return true;
    const referer = String(req.headers.referer || '');
    if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\//i.test(referer)) return true;
  }
  return false;
}

function isPrivilegedControlAuthorized(req, urlObj) {
  const internalHdr = String(req.headers['x-coagents-internal-token'] || '').trim();
  if (internalHdr && internalHdr === INTERNAL_BRIDGE_TOKEN) return true;
  if (hasValidPairToken(req, urlObj)) return true;
  if (isLocalBrowserRequest(req)) return true;
  return false;
}

function isAuthorized(req, urlObj) {
  if (hasValidPairToken(req, urlObj)) return true;
  if (isDirectLoopbackRequest(req)) return true;
  if (!config.requireAuthOnRemote && !hasReverseProxyHeaders(req) && isLoopbackHostHeader(req.headers.host)) return true;
  return false;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', c => {
      raw += c;
      if (raw.length > 2 * 1024 * 1024) reject(new Error('Body too large'));
    });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); }
      catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(JSON.stringify(data));
}

function serveStatic(res, reqPath, extraHeaders = {}) {
  const safePath = reqPath === '/' ? '/index.html' : reqPath;
  const fullPath = path.join(WEB_DIR, path.normalize(safePath).replace(/^(\.\.[/\\])+/, ''));
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }
  const ext = path.extname(fullPath).toLowerCase();
  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.ico': 'image/x-icon'
  }[ext] || 'application/octet-stream';
  const headers = {
    'Content-Type': mime,
    ...((ext === '.html' || ext === '.js' || ext === '.css') ? { 'Cache-Control': 'no-cache' } : {}),
    ...extraHeaders
  };
  res.writeHead(200, headers);
  fs.createReadStream(fullPath).pipe(res);
}

// Watch desktop session indexes & transcripts for zero-token instant UI & Feishu updates
const activeDesktopWaitings = new Map(); // threadId -> { id, threadTitle }
let desktopScanInFlight = false;
let desktopScanTimer = null;

function buildDesktopWaitKey(threadId, wa) {
  if (wa.stepIndex !== undefined && wa.stepIndex !== null) {
    return `desktop:${threadId}:${wa.stepIndex}`;
  }
  const sig = crypto.createHash('sha1').update(`${wa.kind || ''}|${wa.title || ''}|${wa.detail || ''}`).digest('hex').slice(0, 10);
  return `desktop:${threadId}:${sig}`;
}

async function scanDesktopWaitingSessions() {
  if (desktopScanInFlight) return;
  desktopScanInFlight = true;
  try {
    const currentThreads = [];
    for (const a of config.agents) {
      if (a.type === 'antigravity') {
        try {
          currentThreads.push(...(await agyConnector.listAntigravitySessions(a, 15)));
        } catch {}
      } else if (a.type === 'dsh') {
        try {
          currentThreads.push(...dshConnector.listDshSessions(a, 10));
        } catch {}
      } else if (a.type === 'codex') {
        try {
          currentThreads.push(...codexConnector.listCodexSessions(a, 10));
        } catch {}
      } else if (a.type === 'claude-code' && typeof claudeCodeConnector.listClaudeSessions === 'function') {
        try {
          currentThreads.push(...claudeCodeConnector.listClaudeSessions(a, 10));
        } catch {}
      } else if (a.type === 'workbuddy' && typeof workbuddyConnector.listWorkBuddySessions === 'function') {
        try {
          currentThreads.push(...workbuddyConnector.listWorkBuddySessions(a, 10));
        } catch {}
      }
    }

    const seenNow = new Set();
    for (const t of currentThreads) {
      if (!t || t.status !== 'waiting' || !t.waitingAction) continue;
      if (broker.getInteraction(t.id)) continue; // live interactive broker already emits interaction_registered
      const wa = t.waitingAction;
      if (wa.interactive) continue;
      const waitKey = buildDesktopWaitKey(t.id, wa);
      seenNow.add(t.id);
      const prev = activeDesktopWaitings.get(t.id);
      if (!prev || prev.id !== waitKey) {
        activeDesktopWaitings.set(t.id, { id: waitKey, threadTitle: t.title || t.id });
        broadcast('update', {
          type: 'desktop_waiting_detected',
          id: waitKey,
          threadId: t.id,
          threadTitle: t.title || t.id,
          workspace: t.dir || '',
          agentId: Array.isArray(t.agentIds) ? (t.agentIds[0] || '') : '',
          kind: wa.kind === 'ask_user' ? 'question' : 'permission',
          title: wa.title || '桌面端会话等待确认',
          detail: wa.detail || '',
          questions: Array.isArray(wa.questions) ? wa.questions : undefined,
          interactive: false,
          source: wa.source || 'desktop',
          actionType: 'desktop_prompt',
          ts: Date.now()
        });
      }
    }

    for (const [tid, prev] of activeDesktopWaitings.entries()) {
      if (!seenNow.has(tid)) {
        activeDesktopWaitings.delete(tid);
        broadcast('update', {
          type: 'desktop_waiting_cleared',
          id: prev.id,
          threadId: tid,
          ts: Date.now()
        });
      }
    }
  } finally {
    desktopScanInFlight = false;
  }
}

function scheduleDesktopWaitingScan(delayMs = 1200) {
  if (desktopScanTimer) clearTimeout(desktopScanTimer);
  desktopScanTimer = setTimeout(() => {
    desktopScanTimer = null;
    void scanDesktopWaitingSessions();
  }, delayMs);
}

function setupWatchers() {
  for (const a of config.agents) {
    if (a.type === 'codex' && a.codexHome) {
      const idx = path.join(a.codexHome, 'session_index.jsonl');
      if (fs.existsSync(idx)) {
        try {
          fs.watch(idx, () => {
            broadcast('update', { agentId: a.id, ts: Date.now() });
            scheduleDesktopWaitingScan(1200);
          });
        } catch {}
      }
    }
    if (a.type === 'antigravity' && a.brainDir && fs.existsSync(a.brainDir)) {
      const onBrainChange = (_ev, filename) => {
        if (filename && !/transcript\.jsonl$/i.test(String(filename))) return;
        broadcast('update', { agentId: a.id, ts: Date.now() });
        scheduleDesktopWaitingScan(1000);
      };
      try {
        fs.watch(a.brainDir, { recursive: true }, onBrainChange);
      } catch {
        try {
          fs.watch(a.brainDir, () => {
            broadcast('update', { agentId: a.id, ts: Date.now() });
            scheduleDesktopWaitingScan(1000);
          });
        } catch {}
      }
    }
  }
  // Periodic lightweight fallback (6s) so native IDE questions/approvals always surface promptly
  setInterval(() => void scanDesktopWaitingSessions(), 6000);
  setTimeout(() => void scanDesktopWaitingSessions(), 2000);

  // Native & Single-Session Completion Watcher (first tick seeds baseline only, 0 historical backfill)
  nativeCompletionWatcher = completionWatcher.createCompletionWatcher({
    listThreads: async () => {
      const all = [];
      for (const a of config.agents || []) {
        if (!a || a.enabled === false) continue;
        try {
          if (a.type === 'antigravity') all.push(...(await agyConnector.listAntigravitySessions(a, 12)));
          else if (a.type === 'codex') all.push(...codexConnector.listCodexSessions(a, 12));
          else if (a.type === 'dsh') all.push(...dshConnector.listDshSessions(a, 10));
          else if (a.type === 'claude-code' && typeof claudeCodeConnector.listClaudeSessions === 'function') all.push(...claudeCodeConnector.listClaudeSessions(a, 10));
          else if (a.type === 'workbuddy' && typeof workbuddyConnector.listWorkBuddySessions === 'function') all.push(...workbuddyConnector.listWorkBuddySessions(a, 10));
        } catch {}
      }
      return all;
    },
    getThreadDetail: async tid => {
      const colon = String(tid || '').indexOf(':');
      if (colon === -1) return null;
      const aid = tid.slice(0, colon);
      const rawId = tid.slice(colon + 1);
      const agent = (config.agents || []).find(a => a.id === aid);
      if (!agent) return null;
      try {
        if (agent.type === 'codex') return { id: tid, agentIds: [aid], ...codexConnector.getCodexMessages(agent, rawId), warRoomMeta: state.warRoomThreadMeta?.[tid] };
        if (agent.type === 'antigravity') return { id: tid, agentIds: [aid], ...(await agyConnector.getAntigravityMessages(agent, rawId)), warRoomMeta: state.warRoomThreadMeta?.[tid] };
        if (agent.type === 'dsh') return { id: tid, agentIds: [aid], ...dshConnector.getDshMessages(agent, rawId), warRoomMeta: state.warRoomThreadMeta?.[tid] };
        if (agent.type === 'claude-code' && typeof claudeCodeConnector.getClaudeMessages === 'function') return { id: tid, agentIds: [aid], ...claudeCodeConnector.getClaudeMessages(agent, rawId), warRoomMeta: state.warRoomThreadMeta?.[tid] };
        if (agent.type === 'workbuddy' && typeof workbuddyConnector.getWorkBuddyMessages === 'function') return { id: tid, agentIds: [aid], ...workbuddyConnector.getWorkBuddyMessages(agent, rawId), warRoomMeta: state.warRoomThreadMeta?.[tid] };
      } catch {}
      return null;
    },
    isSubordinate: t => isSubordinateOrInternalThread(t),
    saveFullOutput: saveFullTaskOutput,
    onCompleted: payload => {
      broadcast('update', payload);
    }
  });
  setTimeout(() => void nativeCompletionWatcher.tick(), 2500);
  setInterval(() => void nativeCompletionWatcher.tick(), 8000);
}

if (typeof process !== 'undefined' && typeof process.on === 'function') {
  process.on('unhandledRejection', err => {
    console.error('[Co_Agents Hub] Unhandled rejection:', err?.message || err);
  });
}

const server = http.createServer(async (req, res) => {
  let urlObj;
  try {
    const safeUrl = String(req.url || '/').replace(/^\/{2,}/, '/');
    const safeHost = String(req.headers.host || 'localhost').replace(/[^a-zA-Z0-9._:\-[\]]/g, '') || 'localhost';
    urlObj = new URL(safeUrl, `http://${safeHost}`);
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Malformed request URL' }));
    return;
  }
  const pathname = urlObj.pathname;

  // Allow token-in-query pairing to set HttpOnly cookie and redirect cleanly
  if (pathname === '/' && urlObj.searchParams.get('token') === state.pairToken) {
    res.writeHead(302, {
      'Set-Cookie': `co_agents_token=${state.pairToken}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000`,
      Location: '/'
    });
    res.end();
    return;
  }

  // Scoped Smart Data Q&A endpoints for optional local dashboard module (strictly read-only + guarded)
  if (pathname.startsWith('/api/dashboard-qa/')) {
    if (!dashboardQa) {
      return sendJson(res, 404, { ok: false, error: 'Dashboard QA module not installed' });
    }
    const cors = dashboardCorsHeaders(req);
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      res.end();
      return;
    }
    if (!isDashboardQaAuthorized(req, urlObj)) {
      return sendJson(res, 401, { ok: false, error: 'Unauthorized dashboard Q&A request.' }, cors);
    }
    try {
      if (req.method === 'GET' && pathname === '/api/dashboard-qa/health') {
        const board = urlObj.searchParams.get('board') || '';
        return sendJson(res, 200, dashboardQa.health(board), cors);
      }
      if (req.method === 'POST' && pathname === '/api/dashboard-qa/ask') {
        const body = await readJsonBody(req);
        const clientKey = `${req.socket.remoteAddress || 'local'}:${body.board || ''}`;
        const out = dashboardQa.ask({
          board: body.board,
          question: body.question,
          sessionId: body.sessionId,
          view: body.view,
          clientKey
        });
        return sendJson(res, out.httpStatus, out.payload, cors);
      }
      if (req.method === 'GET' && pathname.startsWith('/api/dashboard-qa/jobs/')) {
        const jobId = decodeURIComponent(pathname.slice('/api/dashboard-qa/jobs/'.length));
        const job = dashboardQa.getJob(jobId);
        if (!job) return sendJson(res, 404, { ok: false, error: '查询任务不存在或已过期' }, cors);
        return sendJson(res, 200, job, cors);
      }
      return sendJson(res, 404, { ok: false, error: 'Dashboard QA endpoint not found' }, cors);
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err.message || String(err) }, cors);
    }
  }

  if (pathname.startsWith('/api/')) {
    if (!isAuthorized(req, urlObj)) {
      return sendJson(res, 401, { error: 'Unauthorized. Open pairing URL from Mac first.' });
    }

    try {
      if (req.method === 'GET' && pathname === '/api/bootstrap') {
        const isPrivBootstrap = isPrivilegedControlAuthorized(req, urlObj);
        if (!isPrivBootstrap && broker.hasActiveExternalGroupTurn()) {
          return sendJson(res, 403, { error: 'Security blocked: /api/bootstrap is restricted while an external_group turn is active.' });
        }
        const lanIp = getLanIp();
        const threads = await computeAllThreads();
        const needsYou = broker.getNeedsYouQueue({ collabThreads: state.collabThreads, threads });
        const quota = quotaMonitor.computeQuotaRoster(config);
        const bots = botsMgr.listBots().map(b => ({
          id: b.id,
          name: b.name,
          avatar: b.avatar,
          tint: b.tint,
          description: b.description,
          agentId: b.agentId,
          running: b.running,
          schedule: b.schedule,
          memoryStats: b.memoryStats,
          lastRun: b.runs?.[0] || null
        }));
        const personas = personaEngine.listPersonas().map(p => ({
          id: p.id,
          name: p.name,
          version: p.version,
          enabled: p.enabled !== false,
          agentIds: p.agentIds || [],
          feishuProfiles: p.feishuProfiles || [],
          stats: p.stats
        }));
        const customAliases = larkBridgeInstance?.getProjectAliases?.() || {};
        const discoveredProjects = projectRouter.discoverProjects({ config, customAliases }).slice(0, 30).map(p => ({
          key: p.key,
          name: p.name,
          dir: p.dir,
          existingAgents: Object.keys(p.agentRefs || {}),
          lastActiveAt: p.lastActiveAt
        }));
        return sendJson(res, 200, {
          agents: await computeAgentsSummary(),
          approvalLevels: agentSettings.APPROVAL_LEVELS,
          warRoom: agentSettings.getWarRoomConfig(config, state),
          projects: discoveredProjects,
          squads: config.squads || [],
          threads,
          needsYou,
          quota,
          tokenEconomy: tokenEconomy.getEconomySummary({ config }),
          bots,
          personas,
          hibernation: hibernation.getStatus(),
          autoApprove: broker.getAutoApproveStatus(),
          e2ee: getRelayE2eeStatus(),
          lark: larkBridgeInstance?.getStatus?.() || { enabled: false, profiles: [] },
          defaultWorkspace: config.defaultWorkspace,
          recentWorkspaces: collectRecentWorkspaces(threads),
          network: {
            lanUrl: isPrivBootstrap ? `http://${lanIp}:${config.port}/?token=${state.pairToken}` : `http://${lanIp}:${config.port}`,
            localUrl: `http://127.0.0.1:${config.port}`,
            port: config.port
          }
        });
      }

      if (req.method === 'GET' && pathname === '/api/quota') {
        return sendJson(res, 200, { ok: true, items: quotaMonitor.computeQuotaRoster(config) });
      }

      if (req.method === 'GET' && pathname === '/api/token-economy') {
        const tid = urlObj.searchParams.get('threadId') || '';
        if (tid) {
          return sendJson(res, 200, {
            ok: true,
            threadId: tid,
            usage: tokenEconomy.getThreadUsage(tid)
          });
        }
        return sendJson(res, 200, {
          ok: true,
          summary: tokenEconomy.getEconomySummary({ config })
        });
      }

      if (req.method === 'GET' && pathname === '/api/repo-memory') {
        if (!isPrivilegedControlAuthorized(req, urlObj)) {
          return sendJson(res, 403, { error: 'Repo memory inspection requires Owner authorization.' });
        }
        const dirParam = (urlObj.searchParams.get('dir') || config.defaultWorkspace).replace(/^~/, os.homedir());
        const info = repoMemory.readRepoMemory(dirParam);
        return sendJson(res, 200, { ok: true, dir: dirParam, ...info });
      }

      if (req.method === 'POST' && pathname === '/api/repo-memory') {
        if (!isPrivilegedControlAuthorized(req, urlObj)) {
          return sendJson(res, 403, { error: 'Repo memory mutation requires Owner authorization.' });
        }
        const body = await readJsonBody(req);
        const dirParam = String(body?.dir || config.defaultWorkspace).replace(/^~/, os.homedir());
        const action = String(body?.action || 'remember').toLowerCase();
        if (action === 'tidy') {
          const r = repoMemory.tidyRepoMemory(dirParam, Array.isArray(body.ops) ? body.ops : []);
          return sendJson(res, r.ok ? 200 : 400, r);
        }
        const r = repoMemory.rememberRepoFact(dirParam, {
          text: body?.text || '',
          section: body?.section || 'gotchas',
          key: body?.key || '',
          supersedesRef: body?.supersedesRef || '',
          ownerRule: body?.ownerRule !== false,
          agentId: body?.agentId || 'owner'
        });
        return sendJson(res, r.ok ? 200 : 400, r);
      }

      if (req.method === 'GET' && pathname === '/api/lark/status') {
        return sendJson(res, 200, { ok: true, ...(larkBridgeInstance?.getStatus?.() || { enabled: false, profiles: [] }) });
      }

      if (req.method === 'GET' && pathname.startsWith('/api/lark/chats/') && pathname.endsWith('/members')) {
        if (!larkBridgeInstance?.listChatMembers) {
          return sendJson(res, 503, { ok: false, error: 'Lark Bridge is not enabled' });
        }
        const chatId = decodeURIComponent(pathname.slice('/api/lark/chats/'.length, -'/members'.length));
        const agentId = urlObj.searchParams.get('agentId') || '';
        const profile = urlObj.searchParams.get('profile') || '';
        const force = urlObj.searchParams.get('refresh') === '1';
        const r = await larkBridgeInstance.listChatMembers({ chatId, agentId, profile, force });
        return sendJson(res, r.ok ? 200 : 400, r);
      }

      if (req.method === 'POST' && pathname === '/api/lark/send') {
        if (!larkBridgeInstance?.sendDirectMessage) {
          return sendJson(res, 503, { ok: false, error: 'Lark Bridge is not enabled' });
        }
        const body = await readJsonBody(req);
        const privilegedSend = isPrivilegedControlAuthorized(req, urlObj);
        if (!privilegedSend) {
          if (broker.hasActiveExternalGroupTurn()) {
            return sendJson(res, 403, { ok: false, error: 'Security blocked: unprivileged /api/lark/send is forbidden while an external_group turn is active' });
          }
          const tid = String(body?.threadId || '').trim();
          const targetCid = String(body?.chatId || '').trim();
          const tCtx = tid ? broker.getThreadContext(tid) : null;
          if (!tid || !tCtx) {
            return sendJson(res, 403, { ok: false, error: 'Security blocked: unprivileged /api/lark/send requires a registered threadId' });
          }
          if (tCtx.audience === 'external_group' || tCtx.taintedExternal) {
            return sendJson(res, 403, { ok: false, error: 'Security blocked: external_group thread requires Owner approval for /api/lark/send' });
          }
          if (!tCtx.originChatId || !targetCid || tCtx.originChatId !== targetCid) {
            return sendJson(res, 403, { ok: false, error: 'Security blocked: /api/lark/send cannot send across chats without Owner authorization' });
          }
        }
        const r = await larkBridgeInstance.sendDirectMessage(body || {});
        return sendJson(res, r.ok ? 200 : 400, r);
      }

      if (req.method === 'GET' && pathname === '/api/projects') {
        const force = urlObj.searchParams.get('refresh') === '1';
        const customAliases = larkBridgeInstance?.getProjectAliases?.() || {};
        const projects = projectRouter.discoverProjects({ config, customAliases, force });
        return sendJson(res, 200, {
          ok: true,
          projects: projects.map(p => ({
            key: p.key,
            name: p.name,
            dir: p.dir,
            dirs: p.dirs,
            aliases: p.aliases,
            sources: p.sources,
            agentRefs: p.agentRefs,
            lastActiveAt: p.lastActiveAt
          }))
        });
      }

      if (req.method === 'POST' && pathname === '/api/projects/route') {
        const body = await readJsonBody(req);
        const customAliases = larkBridgeInstance?.getProjectAliases?.() || {};
        const projects = projectRouter.discoverProjects({ config, customAliases });
        const result = projectRouter.routeMessageToProject({
          text: body.text || '',
          chatType: body.chatType || 'p2p',
          chatName: body.chatName || '',
          chatDescription: body.chatDescription || '',
          groupCfg: body.groupCfg || null,
          groupContextText: body.groupContextText || '',
          agentId: body.agentId || '',
          projects,
          defaultWorkspace: config.defaultWorkspace
        });
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (req.method === 'POST' && pathname === '/api/agents/settings') {
        if (!isPrivilegedControlAuthorized(req, urlObj)) {
          return sendJson(res, 403, { error: 'Privileged control endpoint requires authorization.' });
        }
        const body = await readJsonBody(req);
        const agentId = String(body?.agentId || '').trim();
        if (!agentId) return sendJson(res, 400, { error: 'agentId is required' });
        const result = agentSettings.updateAgentSettings({
          config,
          state,
          broker,
          agentId,
          patch: {
            defaultModel: body.defaultModel,
            approvalLevel: body.approvalLevel,
            quotaProtected: body.quotaProtected,
            warRoomEnabled: body.warRoomEnabled
          }
        });
        if (!result.ok) return sendJson(res, 404, result);
        if (agentId === 'antigravity' && body.defaultModel) {
          agyAcp.ensureAcpAppDataDir(result.defaultModel);
        }
        const autoSt = broker.getAutoApproveStatus();
        state.autoApproveAgents = autoSt.agents;
        state.autoApproveOverrides = autoSt.overrides;
        saveState(state);
        broadcast('update', { type: 'agent_settings_updated', agentId, ...result, ts: Date.now() });
        return sendJson(res, 200, result);
      }

      if (req.method === 'GET' && pathname === '/api/war-room/config') {
        return sendJson(res, 200, {
          ok: true,
          warRoom: agentSettings.getWarRoomConfig(config, state),
          approvalLevels: agentSettings.APPROVAL_LEVELS
        });
      }

      if (req.method === 'POST' && pathname === '/api/war-room/config') {
        if (!isPrivilegedControlAuthorized(req, urlObj)) {
          return sendJson(res, 403, { error: 'Privileged control endpoint requires authorization.' });
        }
        const body = await readJsonBody(req);
        const nextCfg = agentSettings.updateWarRoomConfig(config, state, body || {});
        saveState(state);
        broadcast('update', { type: 'war_room_config_updated', warRoom: nextCfg, ts: Date.now() });
        return sendJson(res, 200, { ok: true, warRoom: nextCfg });
      }

      if (req.method === 'POST' && pathname === '/api/war-room/triage') {
        const body = await readJsonBody(req);
        const customAliases = larkBridgeInstance?.getProjectAliases?.() || {};
        const projects = projectRouter.discoverProjects({ config, customAliases });
        const quotaRoster = quotaMonitor.computeQuotaRoster(config);
        const existingThreads = await computeAllThreads();
        const projectOnly = Boolean(body.projectOnly);
        const plan = await warRoom.planWarRoomMission({
          rawPrompt: body.prompt || body.text || '',
          requestedDir: body.dir || '',
          requestedProjectKey: body.projectKey || '',
          requestedStrategy: body.strategy || 'auto',
          requestedAgentIds: Array.isArray(body.agentIds) ? body.agentIds : [],
          modelOverrides: body.modelOverrides || {},
          allowLlmTriage: projectOnly ? false : (body.allowLlmTriage !== false),
          projectOnly,
          config,
          state,
          projects,
          quotaRoster,
          existingThreads
        });
        return sendJson(res, 200, plan);
      }

      if (req.method === 'POST' && pathname === '/api/war-room/dispatch') {
        if (!isPrivilegedControlAuthorized(req, urlObj)) {
          return sendJson(res, 403, { error: 'War Room dispatch requires Owner authorization.' });
        }
        const body = await readJsonBody(req);
        const rawPrompt = String(body.prompt || '').trim();
        const attachments = uploads.resolveAttachments(body.attachments);
        if (!rawPrompt && !attachments.length) {
          return sendJson(res, 400, { error: 'prompt or attachments is required' });
        }
        const customAliases = larkBridgeInstance?.getProjectAliases?.() || {};
        const projects = projectRouter.discoverProjects({ config, customAliases });
        const quotaRoster = quotaMonitor.computeQuotaRoster(config);
        const existingThreads = await computeAllThreads();

        const hasCustomTasks = Array.isArray(body.customTasks) && body.customTasks.length > 0;
        const plan = await warRoom.planWarRoomMission({
          rawPrompt,
          requestedDir: body.dir || '',
          requestedProjectKey: body.projectKey || '',
          requestedStrategy: body.strategy || 'auto',
          requestedAgentIds: Array.isArray(body.agentIds) ? body.agentIds : [],
          modelOverrides: body.modelOverrides || {},
          chatType: body.chatType || 'p2p',
          chatName: body.chatName || '',
          allowLlmTriage: hasCustomTasks ? false : (body.allowLlmTriage !== false),
          config,
          state,
          projects,
          quotaRoster,
          existingThreads
        });

        let skipAutoJoin = body.requireLlmJoin === true ? false : true;
        if (hasCustomTasks) {
          const cleaned = body.customTasks
            .slice(0, 8)
            .map((t, idx) => ({
              id: String(t.stepId || t.id || `t${idx + 1}`).replace(/[^a-zA-Z0-9_-]/g, '') || `t${idx + 1}`,
              agentId: String(t.agentId || 'claude-code').trim(),
              title: String(t.title || `工位 ${idx + 1}`).trim().slice(0, 48),
              prompt: String(t.prompt || rawPrompt).trim(),
              stage: Math.max(0, Math.min(2, Number(t.stage ?? 1) || 0)),
              role: String(t.role || '').trim(),
              kind: String(t.kind || '').trim(),
              dependsOn: Array.isArray(t.dependsOn) ? t.dependsOn.map(String).filter(Boolean) : null,
              readonly: typeof t.readonly === 'boolean' ? t.readonly : undefined,
              modelOverride: String(t.modelOverride || '').trim(),
              approvalLevel: String(t.approvalLevel || '').trim(),
              effort: typeof t.effort === 'number' ? Math.max(0, Math.min(2, Math.trunc(t.effort))) : 1,
              freshSession: t.freshSession !== false,
              reuseWarmSession: Boolean(t.reuseWarmSession)
            }))
            .sort((a, b) => a.stage - b.stage);

          if (body.title && String(body.title).trim()) {
            plan.title = String(body.title).trim().slice(0, 40);
          }

          if (cleaned.length === 1) {
            const singleTask = cleaned[0];
            plan.difficulty = 'L1';
            plan.mode = 'single';
            plan.agentIds = [singleTask.agentId];
            if (singleTask.prompt && singleTask.prompt !== rawPrompt) {
              plan.prompt = `${rawPrompt}\n\n具体执行要求：${singleTask.prompt}`;
            }
            if (singleTask.modelOverride) {
              plan.modelOverrides = { ...plan.modelOverrides, [singleTask.agentId]: singleTask.modelOverride };
            }
            plan.customStepMeta = singleTask;
          } else {
            const allTaskIds = new Set(cleaned.map(t => t.id));
            const presentStages = Array.from(new Set(cleaned.map(t => t.stage))).sort((a, b) => a - b);
            const idsByStage = new Map();
            for (const stg of presentStages) {
              idsByStage.set(stg, cleaned.filter(t => t.stage === stg).map(t => t.id));
            }
            const dagTasks = cleaned.map(t => {
              const sIdx = presentStages.indexOf(t.stage);
              const prevStage = sIdx > 0 ? presentStages[sIdx - 1] : -1;
              const stageDeps = prevStage >= 0 ? (idsByStage.get(prevStage) || []) : [];
              const explicitDeps = t.dependsOn
                ? t.dependsOn.filter(d => d !== t.id && allTaskIds.has(d))
                : [];
              const dependsOn = explicitDeps.length
                ? Array.from(new Set([...stageDeps, ...explicitDeps]))
                : stageDeps;
              const rawRole = t.role.toLowerCase();
              const rawKind = t.kind.toLowerCase();
              const explicitNonReadonly = t.readonly === false
                || (Boolean(t.approvalLevel) && t.approvalLevel.toLowerCase() !== 'readonly');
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
                ...t,
                kind: isRev ? 'review' : 'worker',
                role: isRev ? 'review' : (t.role || (isPlanRole ? 'plan' : 'worker')),
                approvalLevel: isRev ? 'readonly' : (t.approvalLevel || (readonly ? 'readonly' : 'turbo')),
                dependsOn,
                readonly
              };
            });
            const uniqueAgents = Array.from(new Set(dagTasks.map(t => t.agentId)));
            plan.difficulty = dagTasks.length >= 3 ? 'L3' : 'L2';
            plan.mode = 'dag';
            plan.useWorktree = body.useWorktree !== false;
            plan.agentIds = uniqueAgents;
            plan.precomputedTasks = dagTasks;
            skipAutoJoin = true;
          }
        }

        const dir = plan.dir || config.defaultWorkspace;
        recordRecentWorkspace(dir);

        const officeTheme = typeof body.officeTheme === 'number'
          ? Math.abs(Math.trunc(body.officeTheme)) % 4
          : undefined;

        const effectiveTriageSource = hasCustomTasks
          ? (String(body.planTriageSource || '').trim() || 'manual_office_plan')
          : plan.triageSource;
        const effectiveReason = hasCustomTasks && String(body.planReason || '').trim()
          ? String(body.planReason).trim().slice(0, 160)
          : plan.reason;

        const warRoomMeta = {
          origin: body.origin || 'web_war_room',
          difficulty: plan.difficulty,
          mode: plan.mode,
          needOrchestration: Boolean(plan.needOrchestration || plan.mode !== 'single' || (Array.isArray(plan.precomputedTasks) && plan.precomputedTasks.length > 1)),
          intentSummary: plan.title,
          officeTheme,
          customStepMeta: plan.customStepMeta || undefined,
          seatModels: plan.seatModels || undefined,
          recommendedModel: plan.recommendedModel || undefined,
          projectKey: plan.project?.key || '',
          projectName: plan.projectName || '',
          existingAgents: plan.project?.existingAgents || [],
          projectMatchReason: plan.projectMatchReason || '',
          triageSource: effectiveTriageSource,
          triageMeta: plan.triageMeta || undefined,
          triageFallbackReason: plan.triageMeta?.fallbackReason || '',
          autoIsolatedConflict: Boolean(plan.autoIsolatedConflict),
          reason: effectiveReason,
          selectedAgents: plan.agentIds,
          dispatchedAt: new Date().toISOString()
        };

        let formattedPrompt = uploads.formatAttachmentsPrompt(plan.prompt, attachments);
        // Inject 0-token Cross-Agent Shared Context Pulse when prompt doesn't already carry <agent_recent_sessions>
        if (!/<agent_recent_sessions>/i.test(formattedPrompt)) {
          const primaryTargetAid = plan.agentIds?.[0] || '';
          const sharedPulse = warRoom.buildCrossAgentProjectPulse({
            dir,
            projectName: plan.projectName,
            targetAgentId: primaryTargetAid,
            existingThreads,
            config,
            audience: 'owner_console',
            taintedExternal: false
          });
          if (sharedPulse) {
            formattedPrompt = `${sharedPulse}\n\n${formattedPrompt}`;
          }
        }
        let createdThread = null;

        // Multi-agent, same-agent multi-session DAG/Review, OR conflict-isolated Git Worktree mission -> Collab Engine
        const hasMultiSteps = Array.isArray(plan.precomputedTasks) && plan.precomputedTasks.length > 1;
        if (plan.agentIds.length > 1 || hasMultiSteps || plan.mode !== 'single' || plan.useWorktree) {
          const collabMode = (plan.agentIds.length === 1 && !hasMultiSteps && plan.mode === 'single') ? 'single' : plan.mode;
          const defaultReviewRounds = Number(body.maxReviewRounds) || 2;
          const thread = collab.createCollabThread({
            agentIds: plan.agentIds,
            dir,
            prompt: formattedPrompt,
            rawPrompt: plan.prompt,
            displayTitle: plan.title || attachments[0]?.name || '附件任务',
            mode: collabMode,
            useWorktree: plan.useWorktree,
            maxReviewRounds: defaultReviewRounds,
            squadName: body.squadName || `${plan.difficulty} · ${plan.projectName || '作战任务'}`,
            precomputedTasks: plan.precomputedTasks,
            skipAutoJoin,
            modelOverrides: plan.modelOverrides,
            warRoomMeta,
            attachments
          }, config);
          state.collabThreads.unshift(thread);
          saveWarRoomThreadMeta(thread.id, warRoomMeta);
          collab.initWorkspaceContract(dir, thread);
          persistAndBroadcast();
          collab.scheduleCollab({ thread, config, persistAndBroadcast });
          createdThread = thread;
        } else {
          // Fast single-agent native execution
          const targetAid = plan.agentIds[0];
          const agent = config.agents.find(a => a.id === targetAid);
          if (!agent) return sendJson(res, 404, { error: `Agent not found: ${targetAid}` });
          if (!body.skipPersona) {
            formattedPrompt = personaEngine.injectConsolePersonaPrompt(formattedPrompt, { agentId: targetAid });
          }
          const threadContext = {
            audience: 'owner_console',
            callerRole: 'owner',
            agentId: targetAid,
            originChatId: String(body.originChatId || '').trim()
          };
          createdThread = await launchSingleNativeOrLocalThread({
            agent,
            dir,
            prompt: formattedPrompt,
            displayPrompt: plan.prompt,
            attachments,
            requestedProjectId: plan.projectId || '',
            requestedProjectName: plan.projectName || '',
            modelOverride: plan.modelOverrides?.[targetAid] || plan.recommendedModel || '',
            threadContext,
            warRoomMeta
          });
        }

        // Emit SSE event so Feishu Co_Agents 助手 automatically mirrors Web War Room tasks!
        broadcast('update', {
          type: 'war_room_dispatched',
          threadId: createdThread.id,
          origin: warRoomMeta.origin,
          originChatId: body.originChatId || '',
          title: createdThread.title,
          dir,
          warRoomMeta,
          ts: Date.now()
        });

        return sendJson(res, 201, {
          ok: true,
          thread: createdThread,
          plan: warRoomMeta
        });
      }

      if (req.method === 'POST' && pathname === '/api/war-room/handoff') {
        if (!isPrivilegedControlAuthorized(req, urlObj)) {
          return sendJson(res, 403, { error: 'Cross-model handoff requires Owner authorization.' });
        }
        const body = await readJsonBody(req);
        const sourceThreadId = String(body.sourceThreadId || '').trim();
        const targetAgentId = String(body.targetAgentId || '').trim();
        const userInstruction = String(body.instruction || body.prompt || '').trim();
        if (!sourceThreadId || !targetAgentId) {
          return sendJson(res, 400, { error: 'sourceThreadId and targetAgentId are required' });
        }
        const targetAgent = config.agents.find(a => a && a.id === targetAgentId && a.enabled !== false);
        if (!targetAgent) return sendJson(res, 404, { error: `未找到目标 Agent: ${targetAgentId}` });

        const sourceDetail = await getThreadDetail(sourceThreadId);
        if (!sourceDetail) return sendJson(res, 404, { error: '未找到源任务会话' });

        // Persistent In-Place Workstation Handoff for Collab Offices (keeps existing multi-seat orchestration intact!)
        const collabSource = state.collabThreads.find(t => t.id === sourceThreadId);
        if (collabSource && body.inPlace !== false) {
          const targetStep = (body.stepId && (collabSource.steps || []).find(s => s.id === body.stepId))
            || (collabSource.steps || []).find(s => !collab.isStepTerminalSatisfied(s.state))
            || (collabSource.steps || [])[0];
          if (targetStep) {
            const stepAgentObj = config.agents.find(a => a.id === targetStep.agentId);
            const stepDir = targetStep.worktree?.path || ((collabSource.dir && collabSource.dir !== '~') ? collabSource.dir : config.defaultWorkspace);
            const handoffPkg = warRoom.buildCrossAgentHandoffPackage({
              sourceThreadId,
              sourceAgentName: stepAgentObj?.name || targetStep.agentId || '前序工位',
              targetAgentName: targetAgent.name,
              dir: stepDir,
              title: `${collabSource.title} · ${targetStep.title || targetStep.label}`,
              messages: collabSource.messages || [],
              runtimeError: targetStep.error || '',
              userInstruction: userInstruction || `请接续完成工位「${targetStep.title || targetStep.label}」剩余任务：\n${targetStep.prompt || collabSource.title}`
            });
            const r = collab.controlStep({
              thread: collabSource,
              stepId: targetStep.id,
              action: 'handoff_step',
              payload: {
                targetAgentId,
                modelOverride: body.modelOverride || '',
                approvalLevel: body.approvalLevel || '',
                effort: body.effort,
                instruction: userInstruction,
                handoffPrompt: handoffPkg.prompt
              },
              config,
              cancelChildSession: cancelNativeAgentSession,
              persistAndBroadcast
            });
            if (!r.ok) return sendJson(res, 400, r);
            return sendJson(res, 200, {
              ok: true,
              inPlace: true,
              stepId: targetStep.id,
              revision: r.revision,
              thread: collabSource
            });
          }
        }

        const sourceAid = Array.isArray(sourceDetail.agentIds) ? sourceDetail.agentIds[0] : '';
        const sourceAgentObj = config.agents.find(a => a.id === sourceAid);
        const dir = (sourceDetail.dir && sourceDetail.dir !== '~') ? sourceDetail.dir : config.defaultWorkspace;

        const handoffPkg = warRoom.buildCrossAgentHandoffPackage({
          sourceThreadId,
          sourceAgentName: sourceAgentObj?.name || sourceAid || '前序协同组',
          targetAgentName: targetAgent.name,
          dir,
          title: sourceDetail.title,
          messages: sourceDetail.messages || [],
          runtimeError: sourceDetail.runtimeError || '',
          userInstruction
        });
        const handoffPrompt = handoffPkg.prompt;

        const warRoomMeta = {
          origin: body.origin || 'web_war_room',
          difficulty: 'HANDOFF',
          mode: 'single',
          intentSummary: `接力 · ${sourceDetail.title || sourceThreadId}`.slice(0, 34),
          projectName: path.basename(dir),
          handoffFromThreadId: sourceThreadId,
          handoffFromAgent: sourceAgentObj?.name || sourceAid,
          handoffStats: handoffPkg.meta,
          reason: `由 ${sourceAgentObj?.name || sourceAid} 升舱/转交至 ${targetAgent.name} 无缝接续`,
          selectedAgents: [targetAgentId],
          dispatchedAt: new Date().toISOString()
        };

        const threadContext = {
          audience: 'owner_console',
          callerRole: 'owner',
          agentId: targetAgentId
        };
        const created = await launchSingleNativeOrLocalThread({
          agent: targetAgent,
          dir,
          prompt: handoffPrompt,
          displayPrompt: userInstruction || `接续任务：${sourceDetail.title}`,
          requestedProjectName: path.basename(dir),
          modelOverride: body.modelOverride || '',
          threadContext,
          warRoomMeta
        });

        broadcast('update', {
          type: 'war_room_dispatched',
          threadId: created.id,
          origin: warRoomMeta.origin,
          title: created.title,
          dir,
          warRoomMeta,
          ts: Date.now()
        });

        return sendJson(res, 201, { ok: true, thread: created, warRoomMeta });
      }

      if (req.method === 'POST' && pathname === '/api/war-room/thread-meta') {
        if (!isPrivilegedControlAuthorized(req, urlObj)) {
          return sendJson(res, 403, { error: 'Privileged control endpoint requires authorization.' });
        }
        const body = await readJsonBody(req);
        const tid = String(body?.threadId || '').trim();
        if (!tid) return sendJson(res, 400, { error: 'threadId is required' });
        const prev = state.warRoomThreadMeta?.[tid] || {};
        const patch = {};
        if (typeof body.officeTheme === 'number') patch.officeTheme = Math.abs(Math.trunc(body.officeTheme)) % 4;
        if (typeof body.modelOverride === 'string') patch.modelOverride = body.modelOverride.trim();
        if (typeof body.approvalLevel === 'string') patch.approvalLevel = body.approvalLevel.trim();
        if (typeof body.effort === 'number') patch.effort = Math.max(0, Math.min(2, Math.trunc(body.effort)));
        if (typeof body.subtaskTitle === 'string') patch.subtaskTitle = body.subtaskTitle.trim().slice(0, 48);
        if (typeof body.subtaskDesc === 'string') patch.subtaskDesc = body.subtaskDesc.trim();
        const nextMeta = { ...prev, ...patch };
        saveWarRoomThreadMeta(tid, nextMeta);
        const collabT = state.collabThreads.find(t => t.id === tid);
        if (collabT) {
          collabT.warRoomMeta = { ...(collabT.warRoomMeta || {}), ...patch };
          saveState(state);
        }
        broadcast('update', { type: 'thread_meta_updated', threadId: tid, warRoomMeta: nextMeta, ts: Date.now() });
        return sendJson(res, 200, { ok: true, warRoomMeta: nextMeta });
      }

      if (req.method === 'GET' && pathname === '/api/auto-approve') {
        return sendJson(res, 200, { ok: true, ...broker.getAutoApproveStatus() });
      }

      if (req.method === 'POST' && pathname === '/api/auto-approve') {
        if (!isPrivilegedControlAuthorized(req, urlObj)) {
          return sendJson(res, 403, { error: 'Privileged control endpoint requires authorization.' });
        }
        const body = await readJsonBody(req);
        const enabled = body?.enabled !== false;
        const agentId = typeof body?.agentId === 'string' ? body.agentId.trim() : '';
        const threadId = typeof body?.threadId === 'string' ? body.threadId.trim() : '';
        if (agentId === 'all') {
          for (const a of (config.agents || [])) {
            if (a && a.enabled !== false) broker.setAutoApprove({ agentId: a.id, enabled });
          }
        } else {
          broker.setAutoApprove({ threadId, agentId, enabled });
        }
        const autoSt = broker.getAutoApproveStatus();
        state.autoApproveAgents = autoSt.agents;
        state.autoApproveOverrides = autoSt.overrides;
        saveState(state);
        broadcast('update', { type: 'auto_approve_updated', ts: Date.now() });
        return sendJson(res, 200, { ok: true, ...autoSt });
      }

      if (req.method === 'POST' && pathname === '/api/quota/refresh') {
        const items = quotaMonitor.computeQuotaRoster(config, { force: true });
        broadcast('update', { type: 'quota_updated', ts: Date.now() });
        return sendJson(res, 200, { ok: true, items });
      }

      if (req.method === 'GET' && pathname === '/api/hibernation') {
        return sendJson(res, 200, { ok: true, ...hibernation.getStatus() });
      }

      if (req.method === 'POST' && pathname === '/api/hibernation/config') {
        if (!isPrivilegedControlAuthorized(req, urlObj)) {
          return sendJson(res, 403, { error: 'Privileged control endpoint requires authorization.' });
        }
        const body = await readJsonBody(req);
        hibernation.configure({
          enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
          idleMinutes: body.idleMinutes !== undefined ? Number(body.idleMinutes) : undefined
        });
        broadcast('update', { type: 'hibernation_updated', ts: Date.now() });
        return sendJson(res, 200, { ok: true, ...hibernation.getStatus() });
      }

      if (req.method === 'POST' && pathname === '/api/hibernation/sweep') {
        if (!isPrivilegedControlAuthorized(req, urlObj)) {
          return sendJson(res, 403, { error: 'Privileged control endpoint requires authorization.' });
        }
        const body = await readJsonBody(req);
        const results = hibernation.sweepNow({ forceIdle: Boolean(body?.forceIdle) });
        broadcast('update', { type: 'hibernation_swept', ts: Date.now() });
        return sendJson(res, 200, { ok: true, results, status: hibernation.getStatus() });
      }

      if (req.method === 'GET' && pathname === '/api/bots') {
        return sendJson(res, 200, { ok: true, bots: botsMgr.listBots() });
      }

      if (req.method === 'POST' && pathname === '/api/bots') {
        if (!isPrivilegedControlAuthorized(req, urlObj)) {
          return sendJson(res, 403, { error: 'Privileged control endpoint requires authorization.' });
        }
        const body = await readJsonBody(req);
        const bot = botsMgr.createOrUpdateBot(body || {}, config.defaultWorkspace);
        broadcast('update', { type: 'bots_updated', botId: bot.id, ts: Date.now() });
        return sendJson(res, 201, { ok: true, bot });
      }

      const botDetailMatch = pathname.match(/^\/api\/bots\/([^/]+)$/);
      if (botDetailMatch) {
        const botId = decodeURIComponent(botDetailMatch[1]);
        if (req.method === 'GET') {
          const bot = botsMgr.loadBot(botId);
          if (!bot) return sendJson(res, 404, { error: 'Bot not found' });
          return sendJson(res, 200, { ok: true, bot });
        }
        if (req.method === 'DELETE') {
          if (!isPrivilegedControlAuthorized(req, urlObj)) {
            return sendJson(res, 403, { error: 'Privileged control endpoint requires authorization.' });
          }
          const r = botsMgr.deleteBot(botId);
          broadcast('update', { type: 'bots_updated', botId, ts: Date.now() });
          return sendJson(res, r.ok ? 200 : 404, r);
        }
      }

      const botActionMatch = pathname.match(/^\/api\/bots\/([^/]+)\/(run|memory|tidy)$/);
      if (req.method === 'POST' && botActionMatch) {
        if (!isPrivilegedControlAuthorized(req, urlObj)) {
          return sendJson(res, 403, { error: 'Privileged control endpoint requires authorization.' });
        }
        const botId = decodeURIComponent(botActionMatch[1]);
        const action = botActionMatch[2];
        const body = await readJsonBody(req);
        if (action === 'run') {
          const r = botsMgr.runBot(botId, {
            trigger: body.trigger || 'manual',
            prompt: body.prompt || '',
            config,
            onEvent: ev => broadcast('update', { ...ev, ts: Date.now() })
          });
          return sendJson(res, r.ok ? 200 : 400, r);
        }
        if (action === 'memory') {
          const r = botsMgr.appendBotMemory(botId, body.text, { ownerRule: Boolean(body.ownerRule), date: body.date });
          broadcast('update', { type: 'bots_updated', botId, ts: Date.now() });
          return sendJson(res, r.ok ? 200 : 400, r);
        }
        if (action === 'tidy') {
          const r = botsMgr.tidyBotMemory(botId, body.ops || []);
          broadcast('update', { type: 'bots_updated', botId, ts: Date.now() });
          return sendJson(res, r.ok ? 200 : 400, r);
        }
      }

      if (req.method === 'GET' && pathname === '/api/personas') {
        const list = personaEngine.listPersonas().map(p => ({
          id: p.id,
          name: p.name,
          version: p.version,
          enabled: p.enabled !== false,
          agentIds: p.agentIds || [],
          feishuProfiles: p.feishuProfiles || [],
          stats: p.stats
        }));
        return sendJson(res, 200, { ok: true, personas: list });
      }

      const personaDetailMatch = pathname.match(/^\/api\/personas\/([^/]+)$/);
      if (req.method === 'GET' && personaDetailMatch) {
        if (!isPrivilegedControlAuthorized(req, urlObj)) {
          return sendJson(res, 403, { error: 'Privileged control endpoint requires authorization.' });
        }
        const pid = decodeURIComponent(personaDetailMatch[1]);
        const p = personaEngine.loadPersona(pid);
        if (!p) return sendJson(res, 404, { error: 'Persona not found' });
        return sendJson(res, 200, { ok: true, persona: p });
      }

      const personaActionMatch = pathname.match(/^\/api\/personas\/([^/]+)\/(sync|rollback)$/);
      if (req.method === 'POST' && personaActionMatch) {
        if (!isPrivilegedControlAuthorized(req, urlObj)) {
          return sendJson(res, 403, { error: 'Privileged control endpoint requires authorization.' });
        }
        const pid = decodeURIComponent(personaActionMatch[1]);
        const action = personaActionMatch[2];
        if (action === 'sync') {
          const r = personaEngine.syncFromGlobalSessions({ personaId: pid, config });
          if (r.ok && ((r.promotedPublic || []).length || (r.promotedOwner || []).length)) {
            broadcast('update', {
              type: 'persona_evolved',
              personaId: pid,
              promotedPublic: r.promotedPublic,
              promotedOwner: r.promotedOwner,
              ts: Date.now()
            });
          }
          return sendJson(res, r.ok ? 200 : 400, r);
        }
        if (action === 'rollback') {
          const r = personaEngine.rollbackPersona(pid);
          if (r.ok) broadcast('update', { type: 'personas_updated', personaId: pid, ts: Date.now() });
          return sendJson(res, r.ok ? 200 : 400, r);
        }
      }

      const stepDiffMatch = pathname.match(/^\/api\/threads\/([^/]+)\/steps\/([^/]+)\/diff$/);
      if (req.method === 'GET' && stepDiffMatch) {
        const tid = decodeURIComponent(stepDiffMatch[1]);
        const sid = decodeURIComponent(stepDiffMatch[2]);
        const collabT = state.collabThreads.find(t => t.id === tid);
        if (!collabT) return sendJson(res, 404, { error: 'Collab thread not found' });
        const step = (collabT.steps || []).find(s => s.id === sid);
        if (!step) return sendJson(res, 404, { error: 'Step not found' });
        const wtPath = step.worktree?.path || collabT.dir;
        const baseBranch = step.worktree?.baseBranch || 'HEAD';
        const diff = worktreeMgr.getWorktreeDiff(wtPath, baseBranch);
        return sendJson(res, diff.ok ? 200 : 400, {
          ...diff,
          threadId: tid,
          stepId: sid,
          stepLabel: step.title || step.label,
          agentId: step.agentId,
          reviewNotes: Array.isArray(step.reviewNotes) ? step.reviewNotes : []
        });
      }

      const stepReviewMatch = pathname.match(/^\/api\/threads\/([^/]+)\/steps\/([^/]+)\/review-notes$/);
      if (req.method === 'POST' && stepReviewMatch) {
        if (!isPrivilegedControlAuthorized(req, urlObj)) {
          return sendJson(res, 403, { error: 'Privileged control endpoint requires authorization.' });
        }
        const tid = decodeURIComponent(stepReviewMatch[1]);
        const sid = decodeURIComponent(stepReviewMatch[2]);
        const body = await readJsonBody(req);
        const collabT = state.collabThreads.find(t => t.id === tid);
        if (!collabT) return sendJson(res, 404, { error: 'Collab thread not found' });
        const step = (collabT.steps || []).find(s => s.id === sid);
        if (!step) return sendJson(res, 404, { error: 'Step not found' });
        if (!Array.isArray(step.reviewNotes)) step.reviewNotes = [];

        if (body.action === 'add') {
          const note = {
            id: `note_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            file: String(body.file || ''),
            startLine: Number(body.startLine) || 1,
            endLine: Number(body.endLine || body.startLine) || 1,
            code: String(body.code || '').slice(0, 200),
            comment: String(body.comment || '').trim(),
            resolved: false,
            createdAt: new Date().toISOString()
          };
          if (!note.file || !note.comment) return sendJson(res, 400, { error: 'file and comment are required' });
          step.reviewNotes.push(note);
          persistAndBroadcast();
          return sendJson(res, 200, { ok: true, note, reviewNotes: step.reviewNotes });
        }
        if (body.action === 'toggle_resolve' && body.noteId) {
          const target = step.reviewNotes.find(n => n.id === body.noteId);
          if (!target) return sendJson(res, 404, { error: 'Note not found' });
          target.resolved = !target.resolved;
          persistAndBroadcast();
          return sendJson(res, 200, { ok: true, note: target, reviewNotes: step.reviewNotes });
        }
        if (body.action === 'delete' && body.noteId) {
          step.reviewNotes = step.reviewNotes.filter(n => n.id !== body.noteId);
          persistAndBroadcast();
          return sendJson(res, 200, { ok: true, reviewNotes: step.reviewNotes });
        }
        if (body.action === 'send' || body.sendToAgent) {
          const r = collab.sendReviewNotes({
            thread: collabT,
            stepId: sid,
            notes: Array.isArray(body.notes) ? body.notes : step.reviewNotes,
            targetAgentId: body.targetAgentId || '',
            config,
            persistAndBroadcast
          });
          return sendJson(res, r.ok ? 200 : 400, r);
        }
        return sendJson(res, 400, { error: 'Unsupported review-notes action' });
      }

      if (req.method === 'GET' && pathname === '/api/fs/list') {
        const dirParam = urlObj.searchParams.get('dir') || '';
        const r = listHostDirectory(dirParam);
        return sendJson(res, r.ok ? 200 : 400, r);
      }

      if (req.method === 'POST' && pathname === '/api/fs/mkdir') {
        if (!isPrivilegedControlAuthorized(req, urlObj)) {
          return sendJson(res, 403, { error: 'Privileged control endpoint requires authorization.' });
        }
        const body = await readJsonBody(req);
        const r = createHostDirectory(body.parent, body.name);
        return sendJson(res, r.ok ? 200 : 400, r);
      }

      if (req.method === 'GET' && pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive'
        });
        res.write(`event: connected\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
        return;
      }

      if (req.method === 'POST' && pathname === '/api/uploads/init') {
        const body = await readJsonBody(req);
        const r = uploads.initUpload(body || {});
        return sendJson(res, r.ok ? 200 : 400, r);
      }

      if (req.method === 'POST' && pathname === '/api/uploads/chunk') {
        const body = await readJsonBody(req);
        const r = uploads.appendChunk(body || {});
        return sendJson(res, r.ok ? 200 : 400, r);
      }

      if (req.method === 'POST' && pathname === '/api/uploads/finish') {
        const body = await readJsonBody(req);
        const r = uploads.finishUpload(body || {});
        return sendJson(res, r.ok ? 200 : 400, r);
      }

      if (req.method === 'POST' && pathname === '/api/sync-desktop') {
        if (!isPrivilegedControlAuthorized(req, urlObj)) {
          return sendJson(res, 403, { error: 'Privileged control endpoint requires authorization.' });
        }
        const body = await readJsonBody(req);
        const agentId = body.agentId;
        const agent = config.agents.find(a => a.id === agentId);
        if (!agent || agent.type !== 'codex') {
          return sendJson(res, 400, { error: 'Only codex / codexworker support desktop refresh' });
        }
        const { execFile } = require('child_process');
        const pattern = agent.id === 'codex-worker'
          ? 'codex-worker'
          : 'ChatGPT.app/Contents/Resources/codex-cli';
        // Soft-restart only the background codex app-server child; the Desktop app auto-respawns it in <1s and reloads the full sidebar list without closing the window!
        execFile('pkill', ['-f', `${pattern}.*app-server`], () => {
          broadcast('update', { agentId, ts: Date.now() });
          sendJson(res, 200, { ok: true, message: `已触发 ${agent.name} 桌面端无感刷新（窗口不会关闭）` });
        });
        return;
      }

      const sessionArtifactMatch = pathname.match(/^\/api\/(?:sessions|threads)\/([^/]+)\/artifacts$/);
      if (req.method === 'GET' && sessionArtifactMatch) {
        const sid = decodeURIComponent(sessionArtifactMatch[1]);
        if (!isPrivilegedControlAuthorized(req, urlObj) && broker.hasActiveExternalGroupTurn()) {
          return sendJson(res, 403, { ok: false, error: 'Security blocked while external_group turn is active.' });
        }
        const tCtx = broker.getThreadContext(sid);
        if (!isPrivilegedControlAuthorized(req, urlObj) && (tCtx?.audience === 'external_group' || tCtx?.taintedExternal)) {
          return sendJson(res, 403, { ok: false, error: 'Artifact inspection requires Owner authorization.' });
        }
        const detail = await getThreadDetail(sid);
        if (!detail) return sendJson(res, 404, { ok: false, error: 'Session not found' });
        const baseDir = path.resolve(String(detail.dir || config.defaultWorkspace).replace(/^~/, os.homedir()));
        const coRoot = path.join(baseDir, '.co_agents');
        const reqRel = String(urlObj.searchParams.get('path') || '').trim();
        if (!reqRel) return sendJson(res, 400, { ok: false, error: 'path query parameter is required' });
        const candidate = path.isAbsolute(reqRel) ? path.resolve(reqRel) : path.resolve(baseDir, reqRel);
        const stepRoots = Array.isArray(detail.steps)
          ? detail.steps.map(s => s?.worktree?.path ? path.join(path.resolve(s.worktree.path), '.co_agents') : '').filter(Boolean)
          : [];
        const allowedCoRoots = [coRoot, ...stepRoots];
        const insideAllowed = allowedCoRoots.some(r => candidate === r || candidate.startsWith(r + path.sep));
        if (!insideAllowed) {
          return sendJson(res, 403, { ok: false, error: '仅允许读取工作区 .co_agents/ 下的交付产物文件' });
        }
        if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
          return sendJson(res, 404, { ok: false, error: '产物文件不存在或已被清理' });
        }
        const stat = fs.statSync(candidate);
        const maxBytes = Math.min(256 * 1024, Math.max(4096, Number(urlObj.searchParams.get('maxBytes')) || 120 * 1024));
        const fd = fs.openSync(candidate, 'r');
        let content = '';
        try {
          const buf = Buffer.alloc(Math.min(stat.size, maxBytes));
          const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
          content = buf.subarray(0, bytesRead).toString('utf8');
        } finally {
          fs.closeSync(fd);
        }
        return sendJson(res, 200, {
          ok: true,
          path: reqRel,
          resolvedPath: candidate,
          totalBytes: stat.size,
          truncated: stat.size > maxBytes,
          content
        });
      }

      if (req.method === 'GET' && pathname.startsWith('/api/threads/')) {
        const id = decodeURIComponent(pathname.slice('/api/threads/'.length));
        if (!isPrivilegedControlAuthorized(req, urlObj) && broker.hasActiveExternalGroupTurn()) {
          const tCtx = broker.getThreadContext(id);
          if (!tCtx || (tCtx.audience !== 'external_group' && !tCtx.taintedExternal)) {
            return sendJson(res, 403, { error: 'Security blocked: reading non-external threads is forbidden while an external_group turn is active.' });
          }
        }
        const detail = await getThreadDetail(id);
        if (!detail) return sendJson(res, 404, { error: 'Thread not found' });
        return sendJson(res, 200, detail);
      }

      if (req.method === 'POST' && pathname === '/api/threads') {
        const body = await readJsonBody(req);
        const agentIds = Array.isArray(body.agentIds) ? body.agentIds.filter(Boolean) : [];
        const dir = (body.dir || config.defaultWorkspace).trim();
        const requestedProjectId = String(body.projectId || '').trim();
        const requestedProjectName = String(body.projectName || '').trim();
        const rawPassthrough = Boolean(body.rawPassthrough);
        if (rawPassthrough) {
          if (!isPrivilegedControlAuthorized(req, urlObj)) {
            return sendJson(res, 403, { error: 'Direct raw passthrough channel requires Owner authorization.' });
          }
          if (agentIds.length !== 1) {
            return sendJson(res, 400, { error: '直连单机模式必须且仅能指定 1 个目标 Agent' });
          }
        }
        const verbatimInput = typeof body.prompt === 'string' ? body.prompt : String(body.prompt || '');
        const rawPrompt = rawPassthrough ? verbatimInput : verbatimInput.trim();
        const displayPrompt = rawPassthrough
          ? verbatimInput
          : (rawPrompt
            .replace(/<agent_recent_sessions>[\s\S]*?<\/agent_recent_sessions>\s*/gi, '')
            .replace(/<group_context>[\s\S]*?<\/group_context>\s*/gi, '')
            .replace(/<quoted_message[^>]*>[\s\S]*?<\/quoted_message>\s*/gi, '')
            .replace(/<lark_origin[^>]*>[\s\S]*?<\/lark_origin>\s*/gi, '')
            .replace(/<lark_security[^>]*>[\s\S]*?<\/lark_security>\s*/gi, '')
            .replace(/<untrusted_input[^>]*>([\s\S]*?)<\/untrusted_input>/gi, '$1')
            .replace(/<role>[\s\S]*?<\/role>\s*/gi, '')
            .trim() || rawPrompt);
        const attachments = uploads.resolveAttachments(body.attachments);
        let prompt = (rawPassthrough && !attachments.length)
          ? verbatimInput
          : uploads.formatAttachmentsPrompt(rawPrompt, attachments);
        if (!agentIds.length || (!prompt.trim() && !attachments.length)) {
          return sendJson(res, 400, { error: 'agentIds and prompt or attachments are required' });
        }
        if (!rawPassthrough && !body.skipPersona && agentIds.length === 1 && (!body.mode || body.mode === 'single')) {
          prompt = personaEngine.injectConsolePersonaPrompt(prompt, { agentId: agentIds[0] });
        }
        recordRecentWorkspace(dir);

        // Multi-agent collab thread (DAG / Parallel / Review Gate / Serial) — Owner/privileged only
        if (!rawPassthrough && (agentIds.length > 1 || (body.mode && body.mode !== 'single'))) {
          if (!isPrivilegedControlAuthorized(req, urlObj)) {
            return sendJson(res, 403, { error: 'Privileged control endpoint requires authorization for multi-agent collab threads.' });
          }
          const thread = collab.createCollabThread({
            agentIds,
            dir,
            prompt,
            mode: body.mode || 'dag',
            useWorktree: body.useWorktree !== false,
            maxReviewRounds: Number(body.maxReviewRounds) || 2,
            squadName: body.squadName || ''
          }, config);
          state.collabThreads.unshift(thread);
          collab.initWorkspaceContract(dir, thread);
          persistAndBroadcast();
          collab.scheduleCollab({ thread, config, persistAndBroadcast });
          return sendJson(res, 201, thread);
        }

        // Single-agent task
        const agent = config.agents.find(a => a.id === agentIds[0]);
        if (!agent) return sendJson(res, 404, { error: 'Agent not found' });

        const callerThreadId = String(body.callerThreadId || '').trim();
        const callerContext = callerThreadId ? broker.getThreadContext(callerThreadId) : null;
        const threadContext = broker.resolveIncomingThreadContext({
          privileged: isPrivilegedControlAuthorized(req, urlObj),
          body,
          hasActiveExternalTurn: broker.hasActiveExternalGroupTurn(),
          callerContext
        });

        // If dispatched from an active multi-workstation collab office (e.g. via MCP delegate_to_agent),
        // bind parentThreadId so the delegated worker consolidates under the parent multi-seat office instead of creating a shadow 1-seat office!
        let parentCollabThread = null;
        let parentStepId = '';
        if (callerThreadId.startsWith('collab-')) {
          parentCollabThread = state.collabThreads.find(t => t && t.id === callerThreadId) || null;
        } else if (callerContext?.parentThreadId) {
          parentCollabThread = state.collabThreads.find(t => t && t.id === callerContext.parentThreadId) || null;
          parentStepId = callerContext.stepId || '';
        } else if (body.delegatedSubtask) {
          const hintedCollabId = String(body.callerCollabId || '').trim();
          if (hintedCollabId) {
            parentCollabThread = state.collabThreads.find(t => t && t.id === hintedCollabId && t.status === 'running') || null;
          }
          if (!parentCollabThread && dir) {
            const normTargetDir = path.resolve(dir.replace(/^~/, process.env.HOME || ''));
            parentCollabThread = state.collabThreads.find(t => {
              if (!t || t.status !== 'running') return false;
              const tDir = t.dir ? path.resolve(String(t.dir).replace(/^~/, process.env.HOME || '')) : '';
              if (tDir && tDir === normTargetDir) return true;
              return (t.steps || []).some(s => s?.worktree?.path && path.resolve(s.worktree.path) === normTargetDir);
            }) || null;
          }
        }
        if (parentCollabThread) {
          threadContext.parentThreadId = parentCollabThread.id;
          if (!parentStepId) {
            const activeStep = (parentCollabThread.steps || []).find(s => s?.state === 'active');
            if (activeStep?.id) parentStepId = activeStep.id;
          }
          if (parentStepId) threadContext.stepId = parentStepId;
        }

        const directWarRoomMeta = rawPassthrough
          ? {
              origin: String(body.origin || 'direct_passthrough'),
              difficulty: 'DIRECT',
              mode: 'single',
              needOrchestration: false,
              rawPassthrough: true,
              directMode: true,
              intentSummary: (verbatimInput.trim() || attachments[0]?.name || '直连单机指令').slice(0, 32),
              projectName: requestedProjectName || path.basename(dir),
              reason: '直连单机 Agent 应急通道（原样转发 · 零提示词拼接）',
              selectedAgents: [agent.id],
              dispatchedAt: new Date().toISOString()
            }
          : null;

        try {
          const created = await launchSingleNativeOrLocalThread({
            agent,
            dir,
            prompt,
            displayPrompt,
            attachments,
            requestedProjectId,
            requestedProjectName,
            modelOverride: String(body.model || body.modelOverride || '').trim(),
            threadContext,
            warRoomMeta: directWarRoomMeta,
            rawPassthrough
          });
          if (parentCollabThread && created?.id) {
            if (!Array.isArray(parentCollabThread.delegatedThreadIds)) {
              parentCollabThread.delegatedThreadIds = [];
            }
            if (!parentCollabThread.delegatedThreadIds.includes(created.id)) {
              parentCollabThread.delegatedThreadIds.push(created.id);
              persistAndBroadcast();
            }
          }
          return sendJson(res, 201, created);
        } catch (err) {
          if (err.statusCode === 503) {
            return sendJson(res, 503, { error: err.message });
          }
          throw err;
        }
      }

      if (req.method === 'POST' && pathname.endsWith('/respond') && pathname.startsWith('/api/threads/')) {
        if (!isPrivilegedControlAuthorized(req, urlObj)) {
          return sendJson(res, 403, { error: 'Approval response requires owner authorization.' });
        }
        const id = decodeURIComponent(pathname.slice('/api/threads/'.length, -'/respond'.length));
        const body = await readJsonBody(req);
        const collabT = state.collabThreads.find(t => t.id === id);
        const payload = collabT
          ? { ...(body || {}), _childThreadIds: officeConsolidator.collectCollabChildThreadIds(collabT) }
          : (body || {});
        const r = broker.respond(id, payload);
        broadcast('update', { threadId: id, ts: Date.now() });
        return sendJson(res, r.ok ? 200 : 400, r);
      }

      async function cancelNativeAgentSession(agentId, rawId) {
        if (!agentId || !rawId) return { ok: false, cancelled: false };
        const fullId = `${agentId}:${rawId}`;
        broker.clearInteraction(fullId, 'user_cancelled');
        broker.endStream(fullId);
        threadRuntimeErrors.delete(fullId);
        const agent = config.agents.find(a => a.id === agentId);
        if (!agent) return { ok: false, cancelled: false };
        if (agent.type === 'antigravity' || agent.type === 'dsh') {
          // DSH CLI and inactive sessions return plain results, ACP returns a Promise.
          try {
            return await (agent.type === 'dsh'
              ? dshConnector.cancelDshSession(agent, rawId)
              : agyAcp.cancelSession(agentId, rawId));
          } catch {
            return { ok: false, cancelled: false };
          }
        }
        if (agent.type === 'codex') {
          let cancelled = false;
          const run = codexConnector.ACTIVE_RUNS?.get(fullId);
          try {
            const r = await codexAppServer.getClient(agent).cancelTurn(rawId);
            if (r.ok) cancelled = true;
          } catch {}
          // A retry can replace the CLI process while turn/interrupt is in flight.
          if (run?.proc && codexConnector.ACTIVE_RUNS.get(fullId) === run) {
            try { run.proc.kill('SIGTERM'); } catch {}
            codexConnector.ACTIVE_RUNS.delete(fullId);
            cancelled = true;
          }
          return { ok: true, cancelled };
        }
        if (agent.type === 'claude-code') {
          try {
            return await claudeCodeConnector.cancelClaudeSession(agentId, rawId);
          } catch {
            return { ok: false, cancelled: false };
          }
        }
        if (agent.type === 'workbuddy') {
          try {
            return await workbuddyConnector.cancelWorkBuddySession(agent, rawId);
          } catch {
            return { ok: false, cancelled: false };
          }
        }
        return { ok: false, cancelled: false };
      }

      if (req.method === 'POST' && pathname.endsWith('/cancel') && pathname.startsWith('/api/threads/')) {
        if (!isPrivilegedControlAuthorized(req, urlObj)) {
          return sendJson(res, 403, { error: 'Cancel endpoint requires owner authorization.' });
        }
        const id = decodeURIComponent(pathname.slice('/api/threads/'.length, -'/cancel'.length));
        const body = await readJsonBody(req).catch(() => ({}));
        broker.clearInteraction(id, 'user_cancelled');
        broker.endStream(id);
        const collabT = state.collabThreads.find(t => t.id === id);
        if (collabT) {
          const r = collab.controlStep({
            thread: collabT,
            action: body?.terminate !== false ? 'terminate_all' : 'cancel_all',
            payload: { terminate: body?.terminate !== false, reason: body?.reason || '' },
            config,
            cancelChildSession: cancelNativeAgentSession,
            persistAndBroadcast
          });
          return sendJson(res, r.ok ? 200 : 400, r);
        }
        const colon = id.indexOf(':');
        if (colon !== -1) {
          const agentId = id.slice(0, colon);
          const rawId = id.slice(colon + 1);
          const r = await cancelNativeAgentSession(agentId, rawId);
          const prevMeta = state.warRoomThreadMeta?.[id] || {};
          saveWarRoomThreadMeta(id, { ...prevMeta, terminatedAt: new Date().toISOString() });
          broadcast('update', { threadId: id, ts: Date.now() });
          return sendJson(res, 200, { ok: true, ...r });
        }
        return sendJson(res, 400, { ok: false, error: '当前会话类型暂不支持远程中止' });
      }

      if (req.method === 'POST' && pathname === '/api/desktop-waiting-signal') {
        if (!isLocalRequest(req)) {
          return sendJson(res, 403, { ok: false, error: 'Loopback only' });
        }
        const body = await readJsonBody(req);
        const tid = String(body?.threadId || '').trim();
        if (!tid) return sendJson(res, 400, { ok: false, error: 'threadId required' });
        const wa = {
          kind: body.kind || 'approval_needed',
          title: body.title || '桌面端权限确认',
          detail: body.detail || '',
          source: body.source || 'desktop-hook',
          stepIndex: body.stepIndex
        };
        const waitKey = buildDesktopWaitKey(tid, wa);
        activeDesktopWaitings.set(tid, { id: waitKey, threadTitle: body.threadTitle || tid });
        broadcast('update', {
          type: 'desktop_waiting_detected',
          id: waitKey,
          threadId: tid,
          threadTitle: body.threadTitle || tid,
          workspace: body.workspace || '',
          agentId: body.agentId || (tid.includes(':') ? tid.split(':')[0] : 'antigravity'),
          kind: wa.kind === 'ask_user' ? 'question' : 'permission',
          title: wa.title,
          detail: wa.detail,
          questions: Array.isArray(body.questions) ? body.questions : undefined,
          interactive: false,
          source: wa.source,
          actionType: 'desktop_prompt',
          ts: Date.now()
        });
        return sendJson(res, 200, { ok: true, id: waitKey });
      }

      if (req.method === 'POST' && pathname === '/api/desktop-waiting/check') {
        if (!isPrivilegedControlAuthorized(req, urlObj)) {
          return sendJson(res, 403, { ok: false, error: 'Owner authorization required' });
        }
        const body = await readJsonBody(req).catch(() => ({}));
        const tid = String(body?.threadId || '').trim();
        const waitId = String(body?.waitId || '').trim();
        await scanDesktopWaitingSessions();
        const cur = tid ? activeDesktopWaitings.get(tid) : null;
        const stillWaiting = Boolean(cur && (!waitId || cur.id === waitId));
        return sendJson(res, 200, { ok: true, stillWaiting, currentWaitId: cur?.id || '' });
      }

      if (req.method === 'POST' && pathname.endsWith('/control') && pathname.startsWith('/api/threads/')) {
        const id = decodeURIComponent(pathname.slice('/api/threads/'.length, -'/control'.length));
        const body = await readJsonBody(req);
        const actName = String(body?.action || '').trim();
        if ([
          'resolve_gate', 'merge', 'discard', 'reset_breaker', 'reopen', 'retry', 'review_rework', 'approve_review',
          'restart_unfinished', 'skip', 'abandon', 'cancel', 'stop', 'switch_agent', 'cancel_all', 'terminate_all',
          'terminate_steps', 'terminate_step', 'handoff_step', 'reorchestrate', 'downgrade_sota_to_t3',
          'approve_budget', 'pause', 'resume', 'update_step'
        ].includes(actName)) {
          if (!isPrivilegedControlAuthorized(req, urlObj)) {
            return sendJson(res, 403, { error: 'Privileged thread control requires owner authorization.' });
          }
        }
        const collabT = state.collabThreads.find(t => t.id === id);
        if (!collabT) return sendJson(res, 404, { error: 'Collab thread not found' });
        const result = collab.controlStep({
          thread: collabT,
          stepId: body.stepId,
          action: body.action,
          payload: body,
          config,
          cancelChildSession: cancelNativeAgentSession,
          persistAndBroadcast
        });
        const httpStatus = result.ok ? 200 : (Number(result.statusCode) >= 400 ? Number(result.statusCode) : 400);
        return sendJson(res, httpStatus, result);
      }

      if (req.method === 'POST' && pathname.endsWith('/messages') && pathname.startsWith('/api/threads/')) {
        const id = decodeURIComponent(pathname.slice('/api/threads/'.length, -'/messages'.length));
        const body = await readJsonBody(req);
        const isRawPassthrough = Boolean(body.rawPassthrough || state.warRoomThreadMeta?.[id]?.rawPassthrough);
        if (body.rawPassthrough && !isPrivilegedControlAuthorized(req, urlObj)) {
          return sendJson(res, 403, { error: 'Direct raw passthrough requires Owner authorization.' });
        }
        const verbatimMsg = typeof body.text === 'string' ? body.text : String(body.text || '');
        const rawText = isRawPassthrough ? verbatimMsg : verbatimMsg.trim();
        const attachments = uploads.resolveAttachments(body.attachments);
        const text = (isRawPassthrough && !attachments.length)
          ? verbatimMsg
          : uploads.formatAttachmentsPrompt(rawText, attachments);
        if (!text.trim() && !attachments.length) return sendJson(res, 400, { error: 'text or attachments is required' });
        if (body.rawPassthrough && !state.warRoomThreadMeta?.[id]?.rawPassthrough) {
          saveWarRoomThreadMeta(id, {
            ...(state.warRoomThreadMeta?.[id] || {}),
            rawPassthrough: true,
            directMode: true
          });
        }

        // 1. Collab thread reply (supports multi-@mention parallel dispatch & mid-flight steering)
        const collabT = state.collabThreads.find(t => t.id === id);
        if (collabT) {
          if (!isPrivilegedControlAuthorized(req, urlObj)) {
            return sendJson(res, 403, { error: 'Privileged control endpoint requires authorization for collab thread messages.' });
          }
          collab.handleCollabMessage({
            thread: collabT,
            text,
            rawText: verbatimMsg.trim(),
            rawPassthrough: isRawPassthrough,
            targetStepId: String(body.targetStepId || body.stepId || '').trim(),
            attachments,
            config,
            persistAndBroadcast
          });
          return sendJson(res, 200, { ok: true });
        }

        // 2. Local thread reply
        const localT = state.localThreads.find(t => t.id === id);
        if (localT) {
          const localCallerTid = String(body.callerThreadId || '').trim();
          const localCtx = broker.resolveIncomingThreadContext({
            privileged: isPrivilegedControlAuthorized(req, urlObj),
            body,
            existingContext: broker.getThreadContext(id),
            hasActiveExternalTurn: broker.hasActiveExternalGroupTurn(),
            callerContext: localCallerTid ? broker.getThreadContext(localCallerTid) : null
          });
          if (localCtx.audience === 'external_group' || localCtx.taintedExternal) {
            return sendJson(res, 503, {
              error: '外部群会话受 Fail-Closed 安全护栏保护：非受控本地通道不支持外部群续聊。'
            });
          }
          const agent = config.agents.find(a => a.id === localT.agentIds[0]);
          localT.messages.push({
            from: 'me',
            text,
            ...(attachments.length ? { attachments } : {}),
            time: nowHHMM()
          });
          localT.status = 'running';
          localT.updatedAt = new Date().toISOString();
          localT.preview = '正在接续执行...';
          persistAndBroadcast();

          if (agent?.type === 'codex') {
            codexConnector.runCodexTask(agent, {
              prompt: text,
              cwd: localT.dir,
              resumeId: localT.codexSessionId,
              onDone: ({ sessionId, lastText }) => {
                if (sessionId) localT.codexSessionId = sessionId;
                localT.status = 'idle';
                localT.updatedAt = new Date().toISOString();
                localT.preview = lastText.slice(0, 70);
                localT.messages.push({ from: agent.id, text: lastText, time: nowHHMM() });
                persistAndBroadcast();
              }
            });
          } else if (agent?.type === 'antigravity' && localT.agConversationId) {
            const sendRes = await agyConnector.sendAntigravityMessage(agent, localT.agConversationId, text);
            if (!sendRes.ok) {
              localT.status = 'idle';
              localT.messages.push({ from: agent.id, text: `续聊发送失败: ${sendRes.error}`, time: nowHHMM() });
              persistAndBroadcast();
              return sendJson(res, 500, { error: sendRes.error });
            }
            const beforeCount = localT.messages.filter(m => m.from === agent.id).length;
            agyConnector.watchAntigravityReply(agent, localT.agConversationId, {
              onReply: ({ text: replyText, done }) => {
                const curCount = localT.messages.filter(m => m.from === agent.id).length;
                if (curCount === beforeCount) {
                  localT.messages.push({ from: agent.id, text: replyText, time: nowHHMM() });
                } else {
                  const last = localT.messages[localT.messages.length - 1];
                  if (last && last.from === agent.id) {
                    last.text = replyText;
                    last.time = nowHHMM();
                  }
                }
                localT.status = done ? 'idle' : 'running';
                localT.updatedAt = new Date().toISOString();
                localT.preview = replyText.slice(0, 70);
                persistAndBroadcast();
              }
            });
          } else if (agent?.type === 'dsh') {
            const r = await dshConnector.sendDshPrompt(agent, {
              sessionId: localT.dshSessionId,
              cwd: localT.dir,
              text,
              history: localT.messages.slice(0, -1)
            });
            localT.status = 'idle';
            localT.updatedAt = new Date().toISOString();
            if (r.sessionId) localT.dshSessionId = r.sessionId;
            const replyText = r.ok ? (r.reply || '已发送。') : r.error;
            localT.preview = replyText.slice(0, 70);
            localT.messages.push({ from: agent.id, text: replyText, time: nowHHMM() });
            persistAndBroadcast();
          } else if (agent?.type === 'workbuddy') {
            workbuddyConnector.runWorkBuddyTask(agent, {
              prompt: text,
              cwd: localT.dir,
              resumeId: localT.wbSessionId,
              onDone: ({ sessionId, lastText }) => {
                if (sessionId) localT.wbSessionId = sessionId;
                localT.status = 'idle';
                localT.updatedAt = new Date().toISOString();
                localT.preview = lastText.slice(0, 70);
                localT.messages.push({ from: agent.id, text: lastText, time: nowHHMM() });
                persistAndBroadcast();
              }
            });
          } else if (agent?.type === 'doubaowork') {
            const r = await doubaoConnector.sendDoubaoPrompt(agent, { text });
            localT.status = 'idle';
            const replyText = r.ok ? (r.reply || '已发送到豆包工作。') : r.error;
            localT.preview = replyText.slice(0, 70);
            localT.messages.push({ from: agent.id, text: replyText, time: nowHHMM() });
            persistAndBroadcast();
          } else if (agent) {
            const r = desktopConnector.dispatchToDesktopAgent(agent, { prompt: text, cwd: localT.dir });
            localT.status = 'idle';
            localT.messages.push({ from: agent.id, text: r.note, time: nowHHMM() });
            persistAndBroadcast();
          }
          return sendJson(res, 200, { ok: true });
        }

        // 3. Existing Codex, Antigravity or DSH session in-place resume
        const colon = id.indexOf(':');
        if (colon !== -1) {
          const agentId = id.slice(0, colon);
          const rawId = id.slice(colon + 1);
          const agent = config.agents.find(a => a.id === agentId);
          const callerThreadId = String(body.callerThreadId || '').trim();
          const resumeContext = broker.resolveIncomingThreadContext({
            privileged: isPrivilegedControlAuthorized(req, urlObj),
            body,
            existingContext: broker.getThreadContext(id),
            hasActiveExternalTurn: broker.hasActiveExternalGroupTurn(),
            callerContext: callerThreadId ? broker.getThreadContext(callerThreadId) : null
          });
          persistThreadContext(id, { ...resumeContext, agentId });
          const isExternalResume = resumeContext.audience === 'external_group' || Boolean(resumeContext.taintedExternal);
          const failClosedResume = reason => sendJson(res, 503, {
            error: `外部群会话受 Fail-Closed 安全护栏保护：受控主通道暂不可用，已拒绝降级至非受控本地通道（${String(reason || 'unavailable').slice(0, 140)}）`
          });

          if (agent?.type === 'codex') {
            threadRuntimeErrors.delete(id);
            const existingDetail = codexConnector.getCodexMessages(agent, rawId);
            const workdir = existingDetail.dir && existingDetail.dir !== '~' ? existingDetail.dir : config.defaultWorkspace;
            try {
              const r = await codexAppServer.getClient(agent).sendPrompt({ rawId, cwd: workdir, text, attachments, threadContext: resumeContext });
              broadcast('update', { threadId: id, ts: Date.now() });
              return sendJson(res, 200, { ok: true, resumed: rawId, interactive: true, steered: Boolean(r.steered) });
            } catch (err) {
              console.error(`[Codex AppServer resume fallback ${id}]`, err.message);
              if (isExternalResume) return failClosedResume(err.message);
            }
            // Fallback to codex exec resume if App-Server is unavailable (Owner only)
            codexConnector.runCodexTask(agent, {
              prompt: text,
              cwd: workdir,
              resumeId: rawId,
              onEvent: () => broadcast('update', { threadId: id, ts: Date.now() }),
              onDone: ({ code, lastText }) => {
                if (code !== 0) {
                  const errMsg = (lastText || `Codex 执行异常退出 (code ${code})`).slice(0, 320);
                  threadRuntimeErrors.set(id, errMsg);
                  console.error(`[Codex Resume Error ${id}]`, errMsg);
                } else {
                  threadRuntimeErrors.delete(id);
                }
                broadcast('update', { threadId: id, ts: Date.now() });
              }
            });
            broadcast('update', { threadId: id, ts: Date.now() });
            return sendJson(res, 200, { ok: true, resumed: rawId });
          }
          if (agent?.type === 'claude-code') {
            threadRuntimeErrors.delete(id);
            const existingCc = claudeCodeConnector.getClaudeMessages(agent, rawId);
            const workdir = existingCc.dir && existingCc.dir !== '~' ? existingCc.dir : config.defaultWorkspace;
            try {
              const r = await claudeCodeConnector.sendPrompt(agent, {
                sessionId: rawId,
                cwd: workdir,
                text,
                modelOverride: String(body.model || body.modelOverride || '').trim(),
                threadContext: resumeContext,
                onDone: ({ ok, sessionId, text: outText, error }) => {
                  const tid = `${agentId}:${sessionId}`;
                  if (!ok && error) threadRuntimeErrors.set(tid, error.slice(0, 320));
                  else threadRuntimeErrors.delete(tid);
                  emitSingleTaskCompleted({
                    threadId: tid,
                    agentId,
                    ok: Boolean(ok),
                    dir: workdir,
                    origin: resumeContext?.origin || 'hub',
                    text: outText || '',
                    error: error || '',
                    source: 'claude-code-resume'
                  });
                }
              });
              broadcast('update', { threadId: id, ts: Date.now() });
              return sendJson(res, 200, { ok: true, resumed: r.sessionId || rawId, interactive: true });
            } catch (err) {
              if (isExternalResume) return failClosedResume(err.message);
              return sendJson(res, 500, { error: err.message });
            }
          }
          if (agent?.type === 'antigravity') {
            threadRuntimeErrors.delete(id);
            let resumeDir = config.defaultWorkspace;
            try {
              const agList = await agyConnector.listAntigravitySessions(agent, 40);
              const found = agList.find(x => x.rawId === rawId);
              if (found?.dir && found.dir !== '~') resumeDir = found.dir;
            } catch {}
            if (agyAcp.isAvailable(agent)) {
              try {
                const r = await agyAcp.sendPrompt({
                  agentId,
                  agentConfig: agent,
                  threadContext: resumeContext,
                  sessionId: rawId,
                  cwd: resumeDir,
                  text,
                  attachments,
                  onDone: ({ ok, sessionId, text: outText, error }) => {
                    const tid = `${agentId}:${sessionId}`;
                    if (!ok && error) threadRuntimeErrors.set(tid, error.slice(0, 320));
                    else threadRuntimeErrors.delete(tid);
                    emitSingleTaskCompleted({
                      threadId: tid,
                      agentId,
                      ok: Boolean(ok),
                      dir: resumeDir,
                      origin: resumeContext?.origin || 'hub',
                      text: outText || '',
                      error: error || '',
                      source: 'antigravity-acp-resume'
                    });
                  }
                });
                if (r?.sessionId && r.sessionId !== rawId) {
                  persistThreadContext(`${agentId}:${r.sessionId}`, { ...resumeContext, agentId });
                }
                broadcast('update', { threadId: id, ts: Date.now() });
                return sendJson(res, 200, { ok: true, resumed: r.sessionId, interactive: true });
              } catch (err) {
                console.error(`[AGY ACP resume fallback ${id}]`, err.message);
                if (isExternalResume) return failClosedResume(err.message);
              }
            } else if (isExternalResume) {
              return failClosedResume('antigravity ACP unavailable');
            }
            const sendRes = await agyConnector.sendAntigravityMessage(agent, rawId, text);
            if (!sendRes.ok) {
              return sendJson(res, 500, { error: sendRes.error });
            }
            broadcast('update', { threadId: id, ts: Date.now() });
            agyConnector.watchAntigravityReply(agent, rawId, {
              onReply: () => broadcast('update', { threadId: id, ts: Date.now() })
            });
            return sendJson(res, 200, { ok: true, resumed: rawId });
          }
          if (agent?.type === 'dsh') {
            threadRuntimeErrors.delete(id);
            const existingDsh = dshConnector.getDshMessages(agent, rawId);
            const workdir = existingDsh.dir && existingDsh.dir !== '~' ? existingDsh.dir : config.defaultWorkspace;
            const targetDshClient = dshAcp.getClientForAudience(resumeContext.ownerVerifiedTurn ? 'owner_workspace' : resumeContext.audience);
            if (targetDshClient.isAvailable(agent)) {
              try {
                const r = await targetDshClient.sendPrompt({
                  agentId,
                  agentConfig: agent,
                  threadContext: resumeContext,
                  sessionId: rawId,
                  cwd: workdir,
                  text,
                  attachments,
                  onDone: ({ ok, sessionId, text: outText, error }) => {
                    const tid = `${agentId}:${sessionId}`;
                    if (!ok && error) threadRuntimeErrors.set(tid, error.slice(0, 320));
                    else threadRuntimeErrors.delete(tid);
                    emitSingleTaskCompleted({
                      threadId: tid,
                      agentId,
                      ok: Boolean(ok),
                      dir: workdir,
                      origin: resumeContext?.origin || 'hub',
                      text: outText || '',
                      error: error || '',
                      source: 'dsh-acp-resume'
                    });
                  }
                });
                if (r?.sessionId && r.sessionId !== rawId) {
                  persistThreadContext(`${agentId}:${r.sessionId}`, { ...resumeContext, agentId });
                }
                broadcast('update', { threadId: id, ts: Date.now() });
                return sendJson(res, 200, { ok: true, resumed: r.sessionId, interactive: true });
              } catch (err) {
                console.error(`[DSH ACP resume fallback ${id}]`, err.message);
                if (isExternalResume) return failClosedResume(err.message);
              }
            } else if (isExternalResume) {
              return failClosedResume('dsh read-only ACP unavailable');
            }
            const before = existingDsh.finalAssistantCount || 0;
            const r = await dshConnector.sendDshPrompt(agent, { sessionId: rawId, cwd: workdir, text });
            if (!r.ok) return sendJson(res, 500, { error: r.error });
            broadcast('update', { threadId: id, ts: Date.now() });
            dshConnector.watchDshReply(agent, rawId, {
              beforeCount: before,
              onReply: ({ ok, error, text: replyText }) => {
                if (ok === false && (error || replyText)) {
                  threadRuntimeErrors.set(id, String(error || replyText).slice(0, 320));
                } else {
                  threadRuntimeErrors.delete(id);
                }
                broadcast('update', { threadId: id, ts: Date.now() });
              }
            });
            return sendJson(res, 200, { ok: true, resumed: rawId });
          }
          if (agent?.type === 'workbuddy') {
            if (isExternalResume) return failClosedResume('workbuddy does not support Guardrailed Turbo');
            workbuddyConnector.runWorkBuddyTask(agent, {
              prompt: text,
              resumeId: rawId,
              onDone: () => broadcast('update', { threadId: id, ts: Date.now() })
            });
            broadcast('update', { threadId: id, ts: Date.now() });
            return sendJson(res, 200, { ok: true, resumed: rawId });
          }
          if (agent?.type === 'doubaowork') {
            if (isExternalResume) return failClosedResume('doubaowork does not support Guardrailed Turbo');
            const r = await doubaoConnector.sendDoubaoPrompt(agent, { text });
            if (!r.ok) return sendJson(res, 500, { error: r.error });
            broadcast('update', { threadId: id, ts: Date.now() });
            return sendJson(res, 200, { ok: true, reply: r.reply });
          }
        }

        return sendJson(res, 404, { error: 'Thread not resumable' });
      }

      if (req.method === 'GET' && pathname === '/api/push/vapid-public-key') {
        const keys = webPush.ensureVapidKeys();
        const subs = webPush.loadSubscriptions();
        return sendJson(res, 200, {
          ok: true,
          enabled: config.webPush?.enabled !== false,
          publicKey: keys.publicKey,
          subscriberCount: subs.length
        });
      }

      if (req.method === 'POST' && pathname === '/api/push/subscribe') {
        if (!isPrivilegedControlAuthorized(req, urlObj)) {
          return sendJson(res, 403, { ok: false, error: 'Owner authorization required' });
        }
        const body = await readJsonBody(req);
        const result = webPush.addSubscription(body?.subscription || body, {
          userAgent: req.headers['user-agent'] || ''
        });
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/push/unsubscribe') {
        if (!isPrivilegedControlAuthorized(req, urlObj)) {
          return sendJson(res, 403, { ok: false, error: 'Owner authorization required' });
        }
        const body = await readJsonBody(req);
        const result = webPush.removeSubscription(String(body?.endpoint || ''));
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/push/test') {
        if (!isPrivilegedControlAuthorized(req, urlObj)) {
          return sendJson(res, 403, { ok: false, error: 'Owner authorization required' });
        }
        const result = await webPush.sendNotificationToAll({
          title: '🔔 Co_Agents Web Push Connected',
          body: 'Lock-screen approval notifications are active.',
          url: '/',
          ts: Date.now()
        }, { subject: config.webPush?.subject || 'mailto:admin@co-agents.local' });
        return sendJson(res, 200, result);
      }

      if (req.method === 'GET' && pathname === '/api/telegram/status') {
        return sendJson(res, 200, {
          ok: true,
          enabled: Boolean(telegramBridgeInstance?.enabled),
          ...(telegramBridgeInstance?.getState?.() || {})
        });
      }

      return sendJson(res, 404, { error: 'API route not found' });
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  // Static UI (allow apple-touch-icon / manifest / favicon without cookie so iOS home screen fetches icon cleanly)
  const isPublicAsset = /^\/(apple-touch-icon\.png|icon-\d+\.png|favicon\.(?:png|svg|ico)|manifest\.json|sw\.js)$/.test(pathname);
  if (!isPublicAsset && !isAuthorized(req, urlObj)) {
    res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<h3>Co_Agents Pairing Required</h3><p>Open with the pairing token URL shown in your local Hub terminal.</p>');
    return;
  }
  const staticExtraHeaders = {};
  if (
    req.method === 'GET'
    && pathname === '/'
    && isDirectLoopbackRequest(req)
    && !hasValidPairToken(req, urlObj)
    && String(req.headers['sec-fetch-mode'] || '').toLowerCase() === 'navigate'
    && String(req.headers['sec-fetch-dest'] || '').toLowerCase() === 'document'
  ) {
    staticExtraHeaders['Set-Cookie'] = `co_agents_token=${state.pairToken}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`;
  }
  serveStatic(res, pathname, staticExtraHeaders);
});

setupWatchers();
server.listen(config.port, config.host, () => {
  const lanIp = getLanIp();
  console.log(`[Co_Agents Hub] Running on http://127.0.0.1:${config.port}`);
  console.log(`[Co_Agents Hub] Mobile / LAN Pairing URL: http://${lanIp}:${config.port}/?token=${state.pairToken}`);
  // Durable DAG Recovery: rescue any mid-flight collab missions interrupted by daemon restart
  const recoveredCollabs = collab.recoverInterruptedCollabThreads({
    collabThreads: state.collabThreads,
    config,
    persistAndBroadcast,
    autoResume: Boolean(config.warRoom?.autoResumeOnRestart)
  });
  if (recoveredCollabs.length) {
    console.log(`[Co_Agents Hub] Durable DAG checkpoint protected ${recoveredCollabs.length} interrupted collab thread(s).`);
  }
  hibernation.start();
  botsMgr.startScheduler({
    getConfig: () => config,
    onEvent: ev => broadcast('update', { ...ev, ts: Date.now() })
  });
  personaEngine.startPersonaScheduler({
    getConfig: () => config,
    onEvent: ev => broadcast('update', { ...ev, ts: Date.now() })
  });
  try {
    webPush.attachWebPushWatcher({ broker, getConfig: () => config });
  } catch (err) {
    console.error('[Web Push] init error:', err?.message || err);
  }
  try {
    telegramBridgeInstance = startTelegramBridge({
      config,
      hubPort: config.port,
      broker,
      getPairToken: () => state.pairToken,
      deps: { internalAuthToken: INTERNAL_BRIDGE_TOKEN }
    });
  } catch (err) {
    console.error('[Telegram Bridge] init error:', err?.message || err);
  }
  try {
    larkBridgeInstance = startLarkBridge({ config, hubPort: config.port, deps: { internalAuthToken: INTERNAL_BRIDGE_TOKEN } });
  } catch (err) {
    console.error('[Lark Bridge] init error:', err?.message || err);
  }
});
