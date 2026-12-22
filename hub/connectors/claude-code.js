'use strict';

/**
 * Bidirectional Claude Code Full-Duplex Stream-JSON Connector
 * -------------------------------------------------------------------------
 * Drives local Claude Code CLI (`2.1.x+`) over `--input-format stream-json --output-format stream-json`
 * with `--permission-prompt-tool stdio`:
 *  - Compatible out-of-the-box with official Anthropic Claude Code login/API keys and optional custom endpoints
 *  - Real-time streaming `thinking`, `tool_use`, and assistant text into `interactive-broker`
 *  - Full 4-level approval gating (`readonly` / `ask` / `turbo` / `full-auto`) & remote approval cards
 *    via `control_request` (`can_use_tool`) <-> `control_response`
 *  - Interactive `AskUserQuestion` bridging
 *  - Native `--resume <sessionId>` multi-turn continuation & on-disk `~/.claude/projects` history discovery
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const broker = require('../interactive-broker');
const { normalizeModelForAgent, normalizeApprovalLevel } = require('../agent-settings');

const INDEX_PATH = path.join(__dirname, '..', 'data', 'claude-sessions.json');
const ACTIVE_PROCS = new Map(); // sessionId or tempKey -> { proc, sessionId, cwd, model, startedAt }

function safeStat(p) {
  try { return fs.statSync(p); } catch { return null; }
}

function findClaudeBinary(agent = {}) {
  const home = os.homedir();
  if (agent.binary && safeStat(agent.binary)?.isFile()) {
    return agent.binary;
  }

  // 1. Check Claude Desktop versioned native macOS bundles (newest version first)
  for (const appName of ['Claude']) {
    const verRoot = path.join(home, 'Library', 'Application Support', appName, 'claude-code');
    if (!safeStat(verRoot)?.isDirectory()) continue;
    try {
      const versions = fs.readdirSync(verRoot).sort().reverse();
      for (const ver of versions) {
        const vDir = path.join(verRoot, ver);
        if (!safeStat(vDir)?.isDirectory()) continue;
        const directBin = path.join(vDir, 'claude.app', 'Contents', 'MacOS', 'claude');
        if (safeStat(directBin)?.isFile()) return directBin;
        for (const hashDir of fs.readdirSync(vDir)) {
          const hashedBin = path.join(vDir, hashDir, 'claude.app', 'Contents', 'MacOS', 'claude');
          if (safeStat(hashedBin)?.isFile()) return hashedBin;
        }
      }
    } catch {}
  }

  // 2. Standard CLI paths
  const stdCandidates = [
    path.join(home, '.local', 'bin', 'claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude'
  ];
  for (const c of stdCandidates) {
    if (safeStat(c)?.isFile()) return c;
  }
  return '';
}

function loadSessionIndex() {
  try {
    if (fs.existsSync(INDEX_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(INDEX_PATH, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {}
  return { sessions: {} };
}

function saveSessionIndex(idx) {
  try {
    fs.mkdirSync(path.dirname(INDEX_PATH), { recursive: true });
    const entries = Object.entries(idx.sessions || {})
      .sort((a, b) => Date.parse(b[1]?.updatedAt || 0) - Date.parse(a[1]?.updatedAt || 0))
      .slice(0, 200);
    const trimmed = { sessions: Object.fromEntries(entries) };
    fs.writeFileSync(INDEX_PATH, JSON.stringify(trimmed, null, 2), 'utf8');
  } catch {}
}

function recordSessionMeta(sessionId, meta = {}) {
  if (!sessionId) return;
  const idx = loadSessionIndex();
  const prev = idx.sessions[sessionId] || {};
  idx.sessions[sessionId] = {
    sessionId,
    title: meta.title || prev.title || `Claude 会话 ${sessionId.slice(0, 8)}`,
    dir: meta.dir || prev.dir || '',
    model: meta.model || prev.model || '',
    preview: meta.preview !== undefined ? String(meta.preview).slice(0, 120) : (prev.preview || ''),
    updatedAt: new Date().toISOString(),
    createdAt: prev.createdAt || new Date().toISOString()
  };
  saveSessionIndex(idx);
}

function findSessionJsonlFile(sessionId, homeDir = os.homedir()) {
  if (!sessionId) return '';
  const projectsRoot = path.join(homeDir, '.claude', 'projects');
  if (!safeStat(projectsRoot)?.isDirectory()) return '';
  try {
    for (const dirName of fs.readdirSync(projectsRoot)) {
      const candidate = path.join(projectsRoot, dirName, `${sessionId}.jsonl`);
      if (safeStat(candidate)?.isFile()) return candidate;
    }
  } catch {}
  return '';
}

function cleanUserDisplayPrompt(raw) {
  return String(raw || '')
    .replace(/<agent_recent_sessions>[\s\S]*?<\/agent_recent_sessions>\s*/gi, '')
    .replace(/<group_context>[\s\S]*?<\/group_context>\s*/gi, '')
    .replace(/<quoted_message[^>]*>[\s\S]*?<\/quoted_message>\s*/gi, '')
    .replace(/<lark_origin[^>]*>[\s\S]*?<\/lark_origin>\s*/gi, '')
    .replace(/<lark_security[^>]*>[\s\S]*?<\/lark_security>\s*/gi, '')
    .replace(/<untrusted_input[^>]*>([\s\S]*?)<\/untrusted_input>/gi, '$1')
    .replace(/<role>[\s\S]*?<\/role>\s*/gi, '')
    .trim();
}

function formatShortTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function parseSessionTranscript(filePath, agentId = 'claude-code') {
  const st = safeStat(filePath);
  if (!st || !st.isFile()) return { dir: '', title: '', messages: [], isSubagent: false, parentSessionId: '' };
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split('\n').filter(Boolean);
  let dir = '';
  let firstUserTitle = '';
  let isSubagent = path.basename(filePath).startsWith('agent-');
  let parentSessionId = '';
  const messages = [];
  let curAssistant = null;
  const unansweredTools = new Map(); // tool_use_id -> { id, name, input }

  const flushAssistant = () => {
    if (!curAssistant) return;
    if (curAssistant.text || curAssistant.tools.length || curAssistant.thinking) {
      messages.push({
        from: agentId,
        text: curAssistant.text || (curAssistant.tools.length ? '已执行工具操作。' : ''),
        thinking: curAssistant.thinking ? curAssistant.thinking.slice(-2200) : undefined,
        tools: curAssistant.tools.length ? curAssistant.tools.slice(-15) : undefined,
        time: curAssistant.time
      });
    }
    curAssistant = null;
  };

  for (const line of lines) {
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }
    if (!dir && ev.cwd) dir = ev.cwd;
    if (ev.isSidechain === true) isSubagent = true;
    if (!parentSessionId && (ev.parentSessionId || ev.parent_session_id)) {
      parentSessionId = String(ev.parentSessionId || ev.parent_session_id).trim();
      if (parentSessionId) isSubagent = true;
    }

    if (ev.type === 'user' && ev.message?.role === 'user') {
      const content = ev.message.content;
      if (Array.isArray(content)) {
        for (const c of content) {
          if (c && c.type === 'tool_result' && c.tool_use_id) {
            unansweredTools.delete(String(c.tool_use_id));
          }
        }
      }
      // Skip pure tool_result user frames
      if (Array.isArray(content) && content.every(c => c && c.type === 'tool_result')) {
        continue;
      }
      unansweredTools.clear();
      flushAssistant();
      let userText = '';
      if (typeof content === 'string') {
        userText = content;
      } else if (Array.isArray(content)) {
        userText = content
          .filter(c => c && c.type === 'text' && c.text)
          .map(c => c.text)
          .join('\n');
      }
      const cleaned = cleanUserDisplayPrompt(userText);
      if (cleaned) {
        if (!firstUserTitle) firstUserTitle = cleaned.slice(0, 42);
        messages.push({
          from: 'me',
          text: cleaned,
          time: formatShortTime(ev.timestamp)
        });
      }
      continue;
    }

    if (ev.type === 'assistant' && Array.isArray(ev.message?.content)) {
      if (!curAssistant) {
        curAssistant = { text: '', thinking: '', tools: [], time: formatShortTime(ev.timestamp) };
      }
      if (ev.timestamp) curAssistant.time = formatShortTime(ev.timestamp);
      for (const block of ev.message.content) {
        if (!block) continue;
        if (block.type === 'thinking' && block.thinking) {
          curAssistant.thinking += (curAssistant.thinking ? '\n' : '') + block.thinking.trim();
        } else if (block.type === 'text' && block.text) {
          curAssistant.text += (curAssistant.text ? '\n' : '') + block.text;
        } else if (block.type === 'tool_use') {
          const inp = block.input || {};
          const summary = inp.command || inp.file_path || inp.path || inp.pattern || inp.description || '';
          const tId = String(block.id || `${block.name || 'Tool'}_${unansweredTools.size}`);
          unansweredTools.set(tId, { id: tId, name: block.name || 'Tool', input: inp });
          curAssistant.tools.push({
            id: block.id || block.name,
            name: block.name || 'Tool',
            summary: String(summary).slice(0, 120)
          });
        }
      }
    }
  }
  flushAssistant();

  let waitingAction = null;
  if (unansweredTools.size > 0) {
    const pendingAsk = Array.from(unansweredTools.values())
      .reverse()
      .find(t => /^AskUserQuestion|ask_question|ask_user$/i.test(String(t.name || '')));
    if (pendingAsk) {
      const rawQs = Array.isArray(pendingAsk.input?.questions) ? pendingAsk.input.questions : [];
      const questions = rawQs.map((q, idx) => ({
        id: String(q?.id || q?.header || `q_${idx}`),
        header: q?.header ? String(q.header).trim() : `问题 ${idx + 1}`,
        question: String(q?.question || '').trim(),
        isMultiSelect: Boolean(q?.multiSelect || q?.isMultiSelect || q?.is_multi_select),
        options: Array.isArray(q?.options)
          ? q.options.map(o => ({ label: String(o?.label || o || '').trim(), description: o?.description ? String(o.description).trim() : '' })).filter(o => o.label)
          : []
      })).filter(q => q.question);
      waitingAction = {
        kind: 'ask_user',
        interactive: false,
        source: 'claude-desktop',
        stepIndex: pendingAsk.id,
        nativeRequestId: pendingAsk.id,
        title: 'Claude Code 提问等待确认',
        detail: questions.length ? questions.map((q, i) => `Q${i + 1}. ${q.question}`).join('\n') : '等待您的回答以继续执行',
        questions: questions.length ? questions : undefined
      };
    }
  }

  return {
    dir,
    title: firstUserTitle,
    messages: messages.slice(-60),
    waitingAction,
    isSubagent,
    parentSessionId
  };
}

function listClaudeSessions(agent, limit = 25) {
  const agentId = agent?.id || 'claude-code';
  const home = os.homedir();
  const idx = loadSessionIndex();
  const seen = new Map(); // sessionId -> item

  // 1. Indexed Hub sessions
  for (const [sid, meta] of Object.entries(idx.sessions || {})) {
    const isRunning = ACTIVE_PROCS.has(sid);
    seen.set(sid, {
      id: `${agentId}:${sid}`,
      rawId: sid,
      type: 'single',
      agentIds: [agentId],
      title: meta.title || `Claude ${sid.slice(0, 8)}`,
      dir: meta.dir || '~',
      model: meta.model || undefined,
      status: isRunning ? 'running' : 'idle',
      updatedAt: meta.updatedAt || meta.createdAt || new Date().toISOString(),
      preview: meta.preview || 'Claude Code 会话'
    });
  }

  // 2. Discover native ~/.claude/projects/*/*.jsonl transcripts
  const projectsRoot = path.join(home, '.claude', 'projects');
  if (safeStat(projectsRoot)?.isDirectory()) {
    const jsonlFiles = [];
    try {
      for (const projFolder of fs.readdirSync(projectsRoot)) {
        if (projFolder.includes('scratch-workspaces')) continue;
        const pDir = path.join(projectsRoot, projFolder);
        if (!safeStat(pDir)?.isDirectory()) continue;
        for (const f of fs.readdirSync(pDir)) {
          if (!f.endsWith('.jsonl') || f.startsWith('agent-')) continue;
          const full = path.join(pDir, f);
          const st = safeStat(full);
          if (st?.isFile()) jsonlFiles.push({ sid: f.slice(0, -6), full, mtimeMs: st.mtimeMs });
        }
      }
    } catch {}

    jsonlFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const item of jsonlFiles) {
      if (seen.size >= limit && !seen.has(item.sid)) continue;
      if (seen.has(item.sid)) {
        const cur = seen.get(item.sid);
        if (item.mtimeMs > Date.parse(cur.updatedAt || 0)) {
          cur.updatedAt = new Date(item.mtimeMs).toISOString();
        }
        continue;
      }
      try {
        const parsed = parseSessionTranscript(item.full, agentId);
        if (parsed.isSubagent) continue;
        if (!parsed.messages.length) continue;
        const lastMsg = parsed.messages[parsed.messages.length - 1];
        const isRecent = (Date.now() - item.mtimeMs) < 10 * 60 * 1000;
        const activeWait = (ACTIVE_PROCS.has(item.sid) || isRecent) ? parsed.waitingAction : null;
        const stStatus = activeWait ? 'waiting' : (ACTIVE_PROCS.has(item.sid) ? 'running' : 'idle');
        seen.set(item.sid, {
          id: `${agentId}:${item.sid}`,
          rawId: item.sid,
          type: 'single',
          agentIds: [agentId],
          title: (parsed.title || `Claude ${item.sid.slice(0, 8)}`).slice(0, 36),
          dir: parsed.dir || '~',
          status: stStatus,
          updatedAt: new Date(item.mtimeMs).toISOString(),
          preview: activeWait
            ? `待确认: ${String(activeWait.detail || activeWait.title || '').slice(0, 50)}`
            : String(lastMsg?.text || 'Claude Code 会话').slice(0, 80),
          waitingAction: activeWait || undefined
        });
      } catch {}
    }
  }

  return Array.from(seen.values())
    .sort((a, b) => Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0))
    .slice(0, limit);
}

function getClaudeMessages(agent, rawId) {
  const agentId = agent?.id || 'claude-code';
  const idx = loadSessionIndex();
  const meta = idx.sessions?.[rawId] || null;
  const filePath = findSessionJsonlFile(rawId);
  if (filePath) {
    const parsed = parseSessionTranscript(filePath, agentId);
    return {
      dir: parsed.dir || meta?.dir || '',
      messages: parsed.messages
    };
  }
  return {
    dir: meta?.dir || '',
    messages: []
  };
}

function buildPermissionPayload(agent, reqObj, workdir) {
  const toolName = String(reqObj?.tool_name || reqObj?.display_name || 'Tool').trim();
  const inp = (reqObj?.input && typeof reqObj.input === 'object') ? reqObj.input : {};

  // Handle interactive AskUserQuestion natively as Gate 0 user_input!
  if (/^AskUserQuestion$/i.test(toolName)) {
    const rawQs = Array.isArray(inp.questions) ? inp.questions : [];
    const questions = rawQs.map((q, idx) => ({
      id: q.id || q.header || `q_${idx}`,
      header: q.header || '',
      question: q.question || '请确认您的选择',
      options: Array.isArray(q.options)
        ? q.options.map(o => ({ label: o.label || String(o), description: o.description || '' }))
        : []
    }));
    return {
      isQuestion: true,
      payload: {
        kind: 'user_input',
        source: 'claude_question',
        agentId: agent.id,
        agentType: 'claude-code',
        allowAutoApprove: false,
        title: `${agent.name} 提问确认`,
        detail: questions.map(q => q.question).join('\n') || '请回答问题以继续执行',
        questions
      }
    };
  }

  const rawCommand = typeof inp.command === 'string' ? inp.command.trim() : '';
  const targetPaths = [];
  for (const k of ['file_path', 'path', 'notebook_path', 'cwd']) {
    if (typeof inp[k] === 'string' && inp[k].trim()) targetPaths.push(inp[k].trim());
  }
  if (!targetPaths.length && workdir) targetPaths.push(workdir);
  const isWriteOp = /^(?:Write|Edit|MultiEdit|NotebookEdit|Delete)$/i.test(toolName);
  const detailParts = [];
  if (inp.description) detailParts.push(`说明: ${inp.description}`);
  if (rawCommand) detailParts.push(rawCommand);
  if (inp.file_path || inp.path) detailParts.push(`文件: ${inp.file_path || inp.path}`);
  if (!detailParts.length && reqObj?.description) detailParts.push(String(reqObj.description));

  return {
    isQuestion: false,
    payload: {
      kind: 'permission',
      source: 'claude_stdio_permission',
      agentId: agent.id,
      agentType: 'claude-code',
      toolName,
      rawCommand,
      targetPaths,
      rawInput: { ...inp, cwd: workdir },
      isWriteOp,
      title: `${agent.name} 请求执行 ${toolName}`,
      detail: detailParts.join('\n').slice(0, 500) || `请求调用 ${toolName}`,
      options: [
        { id: 'allow_once', label: '允许本次', style: 'primary' },
        { id: 'reject_once', label: '拒绝', style: 'danger' }
      ]
    }
  };
}

/**
 * Launch or resume a Claude Code turn with full-duplex streaming & broker permission gating.
 * Returns `{ ok, sessionId, promise, cancel }`.
 */
async function sendPrompt(agent, {
  sessionId = '',
  cwd = '',
  text = '',
  title = '',
  modelOverride = '',
  approvalLevel = '',
  threadContext = null,
  isCancelled,
  onProgress,
  onSessionId,
  onDone
} = {}) {
  const rawRequestedModel = String(modelOverride || agent.defaultModel || '').trim();
  const effectiveModel = rawRequestedModel
    ? normalizeModelForAgent(agent.id || 'claude-code', rawRequestedModel)
    : '';
  if (isCancelled?.()) {
    return {
      ok: false,
      cancelled: true,
      sessionId: sessionId || '',
      model: effectiveModel || 'native',
      promise: Promise.resolve({ ok: false, cancelled: true, sessionId: sessionId || '' }),
      cancel: () => true
    };
  }
  const bin = findClaudeBinary(agent);
  if (!bin) {
    throw new Error('Claude Code binary not found (checked PATH, ~/.local/bin/claude, Homebrew, and Claude Desktop)');
  }

  const workdir = broker.resolveAccessibleWorkdir(cwd);
  const effApproval = normalizeApprovalLevel(approvalLevel || threadContext?.approvalLevel || agent.approvalLevel, 'turbo');
  const isExternalGroup = threadContext?.audience === 'external_group' || Boolean(threadContext?.taintedExternal);

  const args = [
    '-p',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--permission-prompt-tool', 'stdio',
    '--permission-mode', 'default'
  ];
  if (effectiveModel && effectiveModel !== 'native' && effectiveModel !== 'inherit') {
    args.push('--model', effectiveModel);
  }

  if (effApproval === 'readonly' || isExternalGroup) {
    args.push('--disallowedTools', 'Write,Edit,MultiEdit,NotebookEdit');
  }
  if (sessionId) {
    args.push('--resume', sessionId);
  }

  const env = {
    ...process.env,
    HOME: os.homedir(),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1'
  };
  if (agent.baseUrl) {
    env.ANTHROPIC_BASE_URL = agent.baseUrl;
  }
  if (agent.apiKey) {
    env.ANTHROPIC_API_KEY = agent.apiKey;
  }

  const proc = spawn(bin, args, {
    cwd: workdir,
    env,
    stdio: ['pipe', 'pipe', 'pipe']
  });

  let resolvedSessionId = sessionId || '';
  let cancelledByCaller = false;
  const isTurnCancelled = () => cancelledByCaller || Boolean(isCancelled?.());
  const tempKey = resolvedSessionId || `pending-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const procEntry = {
    proc,
    agentId: agent.id,
    sessionId: resolvedSessionId,
    cwd: workdir,
    model: effectiveModel,
    startedAt: Date.now()
  };
  ACTIVE_PROCS.set(tempKey, procEntry);

  const cleanTitle = (title || cleanUserDisplayPrompt(text) || 'Claude Code 任务').slice(0, 40);
  const bindSessionId = sid => {
    if (!sid || isTurnCancelled()) return;
    if (!resolvedSessionId) {
      resolvedSessionId = sid;
      procEntry.sessionId = sid;
      if (ACTIVE_PROCS.get(tempKey) === procEntry) ACTIVE_PROCS.delete(tempKey);
      ACTIVE_PROCS.set(sid, procEntry);
      onSessionId?.(sid);
    }
    const tid = `${agent.id}:${sid}`;
    if (threadContext && typeof threadContext === 'object') {
      broker.setThreadContext(tid, { ...threadContext, agentId: agent.id });
    } else if (!broker.getThreadContext(tid)) {
      broker.setThreadContext(tid, { audience: 'owner_console', callerRole: 'owner', agentId: agent.id });
    }
    if (!broker.getStream(tid)) {
      broker.startStream(tid, { label: `${agent.name} (${effectiveModel.replace(/^claude-/, '')}) 正在思考…` });
    }
    recordSessionMeta(sid, { title: cleanTitle, dir: workdir, model: effectiveModel });
  };

  if (resolvedSessionId) bindSessionId(resolvedSessionId);

  // wait briefly for init frame so callers of POST /api/threads immediately receive the real sessionId!
  let initResolve = null;
  const initReady = resolvedSessionId
    ? Promise.resolve(resolvedSessionId)
    : new Promise(r => {
        initResolve = r;
        setTimeout(() => r(''), 4500);
      });

  let buf = '';
  let stderrBuf = '';
  let finalResultText = '';
  let accText = '';
  let accThinking = '';
  const accTools = [];
  let finished = false;

  const writeControlResponse = (requestId, respPayload) => {
    if (!proc.stdin || proc.stdin.destroyed) return;
    try {
      proc.stdin.write(JSON.stringify({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: requestId,
          response: respPayload
        }
      }) + '\n');
    } catch {}
  };

  const turnPromise = new Promise(resolve => {
    const finishTurn = payload => {
      if (finished) return;
      finished = true;
      if (ACTIVE_PROCS.get(tempKey) === procEntry) ACTIVE_PROCS.delete(tempKey);
      // Only clear shared session state if a retry has not replaced this process.
      if (resolvedSessionId && ACTIVE_PROCS.get(resolvedSessionId) === procEntry) {
        ACTIVE_PROCS.delete(resolvedSessionId);
        const tid = `${agent.id}:${resolvedSessionId}`;
        broker.clearInteraction(tid, 'turn_completed');
        broker.endStream(tid);
        recordSessionMeta(resolvedSessionId, {
          dir: workdir,
          model: effectiveModel,
          preview: payload.text || payload.error || '执行完成'
        });
      }
      if (initResolve) initResolve(resolvedSessionId);
      try { if (!proc.killed) proc.kill('SIGTERM'); } catch {}
      onDone?.(payload);
      resolve(payload);
    };

    proc.stdout.on('data', chunk => {
      if (finished || isTurnCancelled()) return;
      buf += chunk.toString('utf8');
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let msg;
        try { msg = JSON.parse(trimmed); } catch { continue; }

        const sid = msg.session_id || resolvedSessionId;
        if (sid && !resolvedSessionId) {
          bindSessionId(sid);
          if (initResolve) {
            initResolve(sid);
            initResolve = null;
          }
        }
        const threadId = resolvedSessionId ? `${agent.id}:${resolvedSessionId}` : `${agent.id}:unknown`;

        if (msg.type === 'control_request' && msg.request?.subtype === 'can_use_tool') {
          const reqObj = msg.request;
          const built = buildPermissionPayload(agent, reqObj, workdir);
          broker.registerInteraction(threadId, built.payload, response => {
            if (built.isQuestion) {
              if (response?.cancelled) {
                writeControlResponse(msg.request_id, { behavior: 'deny', message: '用户取消了回答' });
                return;
              }
              const answers = {};
              const qs = built.payload.questions || [];
              if (response?.answers && typeof response.answers === 'object') {
                for (const q of qs) {
                  const v = response.answers[q.id];
                  answers[q.question || q.id] = Array.isArray(v) ? v.join(', ') : String(v || '');
                }
              } else {
                const textAns = String(response?.text || response?.optionId || '确认继续');
                for (const q of qs) answers[q.question || q.id] = textAns;
              }
              writeControlResponse(msg.request_id, {
                behavior: 'allow',
                updatedInput: { ...(reqObj.input || {}), answers }
              });
              return;
            }

            const denied = Boolean(
              response?.cancelled
              || response?.autoRejected
              || /^(?:reject|decline|deny|abort|cancel)/i.test(String(response?.optionId || response?.decision || ''))
            );
            if (denied) {
              writeControlResponse(msg.request_id, {
                behavior: 'deny',
                message: response?.reason || '操作已被 Co_Agents 安全门禁或主人拒绝'
              });
            } else {
              writeControlResponse(msg.request_id, {
                behavior: 'allow',
                updatedInput: reqObj.input || {}
              });
            }
          });
          continue;
        }

        if (msg.type === 'assistant' && Array.isArray(msg.message?.content)) {
          for (const block of msg.message.content) {
            if (!block) continue;
            if (block.type === 'thinking' && block.thinking) {
              accThinking += (accThinking ? '\n' : '') + block.thinking;
              if (resolvedSessionId) {
                broker.updateStream(threadId, s => {
                  s.thinking = accThinking.slice(-2400);
                  if (!s.tools.length) s.label = `${agent.name} 正在思考…`;
                });
              }
            } else if (block.type === 'tool_use') {
              const inp = block.input || {};
              const summary = inp.command || inp.file_path || inp.path || inp.pattern || inp.description || '';
              const toolItem = {
                id: block.id || block.name,
                name: block.name || 'Tool',
                summary: String(summary).slice(0, 120)
              };
              accTools.push(toolItem);
              const label = `正在执行 ${toolItem.name}${toolItem.summary ? ' · ' + toolItem.summary.slice(0, 42) : ''}`;
              onProgress?.(label);
              if (resolvedSessionId) {
                broker.updateStream(threadId, s => {
                  s.tools.push(toolItem);
                  s.label = label;
                });
              }
            } else if (block.type === 'text' && block.text) {
              accText = block.text;
              onProgress?.(block.text.slice(0, 120));
              if (resolvedSessionId) {
                broker.updateStream(threadId, s => {
                  s.text = accText;
                  s.label = `${agent.name} 正在生成回复…`;
                });
              }
            }
          }
          continue;
        }

        if (msg.type === 'result') {
          const isErr = msg.is_error === true || msg.subtype === 'error';
          if (typeof msg.result === 'string' && msg.result.trim()) {
            finalResultText = msg.result.trim();
          }
          const outText = finalResultText || accText || '';
          const rateLimited = /(?:rate limit|429|quota|too many requests)/i.test(outText + ' ' + stderrBuf);
          const rawUsage = msg.usage
            ? {
                ...msg.usage,
                total_cost_usd: typeof msg.total_cost_usd === 'number' ? msg.total_cost_usd : undefined
              }
            : null;
          finishTurn({
            ok: !isErr,
            sessionId: resolvedSessionId,
            model: effectiveModel,
            rateLimited,
            usage: rawUsage,
            text: outText,
            thinking: accThinking ? accThinking.slice(-2400) : undefined,
            tools: accTools.length ? accTools.slice(-15) : undefined,
            error: isErr ? (outText || stderrBuf.slice(-320) || 'Claude Code 执行失败') : null
          });
        }
      }
    });

    proc.stderr.on('data', chunk => {
      stderrBuf += chunk.toString('utf8');
    });

    proc.on('close', code => {
      if (finished) return;
      const outText = finalResultText || accText || '';
      const ok = (code === 0 || Boolean(outText)) && code !== 130;
      const cleanErr = stderrBuf
        .split('\n')
        .filter(l => l.trim() && !l.includes('[claude-code:unrecognized_model]'))
        .join('\n')
        .slice(-360);
      finishTurn({
        ok,
        sessionId: resolvedSessionId,
        model: effectiveModel,
        rateLimited: !ok && /(?:rate limit|429|quota|too many requests)/i.test(cleanErr),
        text: outText,
        thinking: accThinking ? accThinking.slice(-2400) : undefined,
        tools: accTools.length ? accTools.slice(-15) : undefined,
        error: ok ? null : (cleanErr || outText || `Claude Code 退出 (code ${code})`)
      });
    });

    proc.on('error', err => {
      finishTurn({
        ok: false,
        sessionId: resolvedSessionId,
        model: effectiveModel,
        rateLimited: false,
        text: '',
        error: `Claude Code 启动失败: ${err.message}`
      });
    });
  });

  // Send user prompt frame immediately
  try {
    proc.stdin.write(JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content: text
      }
    }) + '\n');
  } catch (err) {
    try { proc.kill('SIGTERM'); } catch {}
    throw err;
  }

  const initialSid = await initReady;
  return {
    ok: true,
    sessionId: initialSid || resolvedSessionId,
    model: effectiveModel,
    promise: turnPromise,
    cancel: () => {
      cancelledByCaller = true;
      if (ACTIVE_PROCS.get(tempKey) === procEntry) ACTIVE_PROCS.delete(tempKey);
      if (resolvedSessionId && ACTIVE_PROCS.get(resolvedSessionId) === procEntry) {
        ACTIVE_PROCS.delete(resolvedSessionId);
        const tid = `${agent.id}:${resolvedSessionId}`;
        broker.clearInteraction(tid, 'user_cancelled');
        broker.endStream(tid);
      }
      try {
        proc.kill('SIGTERM');
        return true;
      } catch {
        return false;
      }
    }
  };
}

function cancelClaudeSession(agentId, rawId) {
  const entry = ACTIVE_PROCS.get(rawId);
  const tid = `${agentId || 'claude-code'}:${rawId}`;
  broker.clearInteraction(tid, 'user_cancelled');
  broker.endStream(tid);
  if (!entry || !entry.proc) {
    return { ok: false, error: '当前 Claude Code 会话未在活动执行中' };
  }
  ACTIVE_PROCS.delete(rawId);
  try {
    entry.proc.kill('SIGTERM');
    return { ok: true, cancelled: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function getClaudeStatus(agent) {
  const aid = agent?.id || 'claude-code';
  for (const entry of ACTIVE_PROCS.values()) {
    if (entry.agentId === aid) return 'running';
  }
  return 'idle';
}

module.exports = {
  findClaudeBinary,
  parseSessionTranscript,
  listClaudeSessions,
  getClaudeMessages,
  sendPrompt,
  cancelClaudeSession,
  getClaudeStatus,
  ACTIVE_PROCS
};
