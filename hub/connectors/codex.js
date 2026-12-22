'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');
const broker = require('../interactive-broker');

function ensureCodexProjectRoot(codexHome, cwd, projectName = '') {
  if (!codexHome || !cwd || cwd === '~') return;
  const dbPath = path.join(codexHome, 'state_5.sqlite');
  if (!fs.existsSync(dbPath)) return;
  const absCwd = String(cwd).replace(/^~/, process.env.HOME || '');
  if (!fs.existsSync(absCwd)) return;

  const safeCwd = absCwd.replace(/'/g, "''");
  const baseName = path.basename(absCwd).replace(/'/g, "''");
  const displayName = String(projectName || path.basename(absCwd) || 'Project').trim().replace(/'/g, "''");

  try {
    // 1. Check if already linked in project_roots
    const existing = execFileSync(
      'sqlite3',
      [dbPath, `SELECT project_id FROM project_roots WHERE path = '${safeCwd}' LIMIT 1;`],
      { timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }
    ).toString('utf8').trim();
    if (existing) return;

    // 2. Try linking to an existing project with same folder basename (e.g. Codex Worker Isolated -> Desktop)
    const matchedProj = execFileSync(
      'sqlite3',
      [dbPath, `SELECT project_id FROM project_roots WHERE path LIKE '%/${baseName}' LIMIT 1;`],
      { timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }
    ).toString('utf8').trim();
    if (matchedProj) {
      const safePid = matchedProj.replace(/'/g, "''");
      execFileSync(
        'sqlite3',
        [dbPath, `INSERT OR IGNORE INTO project_roots (project_id, position, path) VALUES ('${safePid}', COALESCE((SELECT MAX(position)+1 FROM project_roots WHERE project_id='${safePid}'), 1), '${safeCwd}');`],
        { timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }
      );
      return;
    }

    // 3. Otherwise create a clean project entry so Codex / Codex Worker Desktop groups new sessions under it
    const newId = crypto.randomUUID();
    const nowMs = Date.now();
    const sql = [
      `INSERT OR IGNORE INTO projects (id, name, metadata, position, created_at_ms, updated_at_ms) ` +
      `VALUES ('${newId}', '${displayName}', '{}', COALESCE((SELECT MAX(position)+1 FROM projects), 0), ${nowMs}, ${nowMs});`,
      `INSERT OR IGNORE INTO project_roots (project_id, position, path) VALUES ('${newId}', 0, '${safeCwd}');`
    ].join('\n');
    execFileSync('sqlite3', [dbPath, sql], { timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {}
}

function promoteThreadToDesktopVisible(codexHome, sessionId, cwd, projectName = '') {
  if (!codexHome || !sessionId) return;
  const dbPath = path.join(codexHome, 'state_5.sqlite');
  if (!fs.existsSync(dbPath)) return;
  const safeId = String(sessionId).replace(/'/g, "''");
  try {
    execFileSync('sqlite3', [dbPath, `UPDATE threads SET source = 'vscode' WHERE id = '${safeId}' AND source = 'exec';`], { timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {}
  if (cwd && cwd !== '~') {
    ensureCodexProjectRoot(codexHome, cwd, projectName);
  }
}

const ACTIVE_RUNS = new Map(); // threadKey -> { proc, agentId, sessionId, startedAt, lastLine }

function safeStat(p) {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
}

function readTailLines(filePath, maxBytes = 256 * 1024) {
  const st = safeStat(filePath);
  if (!st || !st.isFile()) return [];
  const start = Math.max(0, st.size - maxBytes);
  const len = st.size - start;
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(filePath, 'r');
  try {
    fs.readSync(fd, buf, 0, len, start);
  } finally {
    fs.closeSync(fd);
  }
  const text = buf.toString('utf8');
  const lines = text.split('\n');
  if (start > 0 && lines.length > 1) lines.shift();
  return lines.filter(Boolean);
}

function findRolloutFile(codexHome, sessionId) {
  const sessionsRoot = path.join(codexHome, 'sessions');
  if (!safeStat(sessionsRoot)) return null;
  // Walk YYYY/MM/DD directories (most recent first)
  const years = (fs.readdirSync(sessionsRoot) || []).sort().reverse();
  for (const y of years) {
    const yp = path.join(sessionsRoot, y);
    if (!safeStat(yp)?.isDirectory()) continue;
    const months = (fs.readdirSync(yp) || []).sort().reverse();
    for (const m of months) {
      const mp = path.join(yp, m);
      if (!safeStat(mp)?.isDirectory()) continue;
      const days = (fs.readdirSync(mp) || []).sort().reverse();
      for (const d of days) {
        const dp = path.join(mp, d);
        if (!safeStat(dp)?.isDirectory()) continue;
        const files = fs.readdirSync(dp) || [];
        const hit = files.find(f => f.includes(sessionId) && f.endsWith('.jsonl'));
        if (hit) return path.join(dp, hit);
      }
    }
  }
  return null;
}

function extractTextFromContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const c of content) {
    if (!c) continue;
    if (typeof c === 'string') parts.push(c);
    else if (typeof c.text === 'string') parts.push(c.text);
    else if (typeof c.output_text === 'string') parts.push(c.output_text);
  }
  return parts.join('\n').trim();
}

function getRecentActiveRolloutIds(codexHome, windowMs = 90 * 1000) {
  const active = new Map(); // sessionId -> mtimeMs
  const sessionsRoot = path.join(codexHome, 'sessions');
  const now = Date.now();
  const d = new Date();
  const y = String(d.getFullYear());
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const todayDir = path.join(sessionsRoot, y, m, day);
  if (safeStat(todayDir)?.isDirectory()) {
    for (const f of fs.readdirSync(todayDir)) {
      if (!f.endsWith('.jsonl')) continue;
      const st = safeStat(path.join(todayDir, f));
      if (!st || now - st.mtimeMs > windowMs) continue;
      const match = f.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i);
      if (match) active.set(match[1], st.mtimeMs);
    }
  }
  return active;
}

function cleanCodexTitle(raw) {
  const s = String(raw || '')
    .replace(/<agent_recent_sessions>[\s\S]*?<\/agent_recent_sessions>\s*/gi, '')
    .replace(/<group_context>[\s\S]*?<\/group_context>\s*/gi, '')
    .replace(/<quoted_message[^>]*>[\s\S]*?<\/quoted_message>\s*/gi, '')
    .replace(/<lark_origin[^>]*>[\s\S]*?<\/lark_origin>\s*/gi, '')
    .replace(/<lark_security[^>]*>[\s\S]*?<\/lark_security>\s*/gi, '')
    .replace(/<untrusted_input[^>]*>([\s\S]*?)<\/untrusted_input>/gi, '$1')
    .replace(/<role>[\s\S]*?<\/role>\s*/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return (s || '未命名会话').slice(0, 40);
}

function isCodexSubagentRollout(codexHome, sessionId, threadName = '') {
  const cleanName = String(threadName || '').trim();
  if (/^Guardian\s+review$/i.test(cleanName)) return true;
  if (!codexHome || !sessionId) return false;
  const rolloutFile = findRolloutFile(codexHome, sessionId);
  if (!rolloutFile) return false;
  try {
    const fd = fs.openSync(rolloutFile, 'r');
    const buf = Buffer.alloc(4096);
    let bytes = 0;
    try {
      bytes = fs.readSync(fd, buf, 0, buf.length, 0);
    } finally {
      fs.closeSync(fd);
    }
    const firstLine = buf.toString('utf8', 0, bytes).split('\n')[0] || '';
    if (!firstLine) return false;
    const obj = JSON.parse(firstLine);
    const src = obj?.payload?.source ?? obj?.source;
    if (src && typeof src === 'object' && src.subagent) return true;
    if (typeof src === 'string' && src.includes('"subagent"')) return true;
  } catch {}
  return false;
}

function inspectCodexWaitingTail(codexHome, rawId) {
  if (!codexHome || !rawId) return null;
  const rollout = findRolloutFile(codexHome, rawId);
  if (!rollout) return null;
  const lines = readTailLines(rollout, 64 * 1024);
  const pendingCalls = new Map(); // call_id -> { name, args, callId }
  for (const line of lines) {
    try {
      const obj = JSON.parse(line);
      if (obj.type === 'response_item' && obj.payload) {
        const p = obj.payload;
        if (p.type === 'function_call' || p.type === 'custom_tool_call') {
          let parsedArgs = {};
          try {
            parsedArgs = typeof p.arguments === 'string' ? JSON.parse(p.arguments) : (p.arguments || {});
          } catch {}
          const cid = String(p.call_id || p.id || `${p.name || 'tool'}_${pendingCalls.size}`);
          pendingCalls.set(cid, { name: String(p.name || 'tool'), args: parsedArgs, callId: cid });
        } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
          const cid = String(p.call_id || p.id || '');
          if (cid) pendingCalls.delete(cid);
          else pendingCalls.clear();
        } else if (p.type === 'message' && (p.role === 'user' || p.role === 'assistant')) {
          pendingCalls.clear();
        }
      }
    } catch {}
  }
  if (!pendingCalls.size) return null;
  const last = Array.from(pendingCalls.values()).pop();
  if (!last) return null;
  if (/^(?:ask_question|ask_user|request_user_input)$/i.test(last.name)) {
    const rawQs = Array.isArray(last.args?.questions)
      ? last.args.questions
      : (last.args?.question ? [{ question: last.args.question, options: last.args.options }] : []);
    const questions = rawQs.map((q, idx) => ({
      id: String(q?.id || `q${idx + 1}`),
      header: q?.header ? String(q.header).trim() : `问题 ${idx + 1}`,
      question: String(q?.question || q?.prompt || '').trim(),
      isMultiSelect: Boolean(q?.is_multi_select || q?.isMultiSelect),
      options: Array.isArray(q?.options)
        ? q.options.map(o => (typeof o === 'string' ? { label: o } : { label: String(o?.label || o?.text || o?.value || '').trim() })).filter(o => o.label)
        : []
    })).filter(q => q.question);
    return {
      kind: 'ask_user',
      interactive: false,
      source: 'codex-desktop',
      stepIndex: last.callId,
      nativeRequestId: last.callId,
      title: 'Codex 桌面端提问等待确认',
      detail: questions.length ? questions.map((q, i) => `Q${i + 1}. ${q.question}`).join('\n') : (last.args?.prompt || last.name),
      questions: questions.length ? questions : undefined
    };
  }
  if (/^(?:request_approval|approval_request|confirm)$/i.test(last.name)) {
    return {
      kind: 'approval_needed',
      interactive: false,
      source: 'codex-desktop',
      stepIndex: last.callId,
      nativeRequestId: last.callId,
      title: 'Codex 桌面端权限批准',
      detail: String(last.args?.command || last.args?.reason || last.args?.detail || last.name).slice(0, 240)
    };
  }
  return null;
}

function listCodexSessions(agent, limit = 30) {
  const activeRollouts = getRecentActiveRolloutIds(agent.codexHome, 90 * 1000);
  const now = Date.now();
  const writerLocksDir = path.join(agent.codexHome, 'thread-writer-locks');

  // Prefer state_5.sqlite (real desktop threads with accurate title/cwd/updated_at; filters out source={"subagent":...})
  const dbPath = path.join(agent.codexHome, 'state_5.sqlite');
  let dbRows = [];
  if (safeStat(dbPath)?.isFile()) {
    try {
      const out = execFileSync(
        'sqlite3',
        ['-cmd', '.timeout 2500', '-json', dbPath, `SELECT id, title, cwd, updated_at, source FROM threads WHERE archived = 0 AND (source = 'vscode' OR source = 'exec') ORDER BY updated_at DESC LIMIT ${limit};`],
        { timeout: 4000 }
      ).toString('utf8').trim();
      if (out) dbRows = JSON.parse(out);
    } catch {}
  }

  if (dbRows.length) {
    return dbRows.map(item => {
      const key = `${agent.id}:${item.id}`;
      const activeRun = ACTIVE_RUNS.get(key);
      const rolloutMtime = activeRollouts.get(item.id);
      const lockStat = safeStat(path.join(writerLocksDir, `${item.id}.lock`));
      const recentlyLocked = lockStat && (now - lockStat.mtimeMs < 90 * 1000);
      const baseStatus = (activeRun || rolloutMtime || recentlyLocked) ? 'running' : 'idle';
      const waitingAction = baseStatus === 'running' ? inspectCodexWaitingTail(agent.codexHome, item.id) : null;
      const status = waitingAction ? 'waiting' : baseStatus;
      const updatedMs = rolloutMtime || (typeof item.updated_at === 'number' ? (item.updated_at > 1e12 ? item.updated_at : item.updated_at * 1000) : Date.parse(item.updated_at || '') || 0);
      return {
        id: key,
        rawId: item.id,
        type: 'single',
        agentIds: [agent.id],
        title: cleanCodexTitle(item.title),
        dir: item.cwd || '~',
        status,
        updatedAt: new Date(updatedMs).toISOString(),
        preview: waitingAction
          ? `待确认: ${String(waitingAction.detail || waitingAction.title || '').slice(0, 50)}`
          : (activeRun?.lastLine || (status === 'running' ? '正在执行任务...' : '点击查看历史或继续对话')),
        waitingAction: waitingAction || undefined,
        source: 'codex-sqlite'
      };
    });
  }

  const indexFile = path.join(agent.codexHome, 'session_index.jsonl');
  const lines = readTailLines(indexFile, 512 * 1024);
  const byId = new Map();
  for (const line of lines) {
    try {
      const item = JSON.parse(line);
      if (!item.id) continue;
      byId.set(item.id, item);
    } catch {}
  }

  const candidates = Array.from(byId.values())
    .sort((a, b) => new Date(b.updated_at || 0).getTime() - new Date(a.updated_at || 0).getTime());
  const sorted = [];
  for (const item of candidates) {
    if (sorted.length >= limit) break;
    if (isCodexSubagentRollout(agent.codexHome, item.id, item.thread_name)) continue;
    sorted.push(item);
  }

  return sorted.map(item => {
    const key = `${agent.id}:${item.id}`;
    const activeRun = ACTIVE_RUNS.get(key);
    const rolloutMtime = activeRollouts.get(item.id);
    const lockStat = safeStat(path.join(writerLocksDir, `${item.id}.lock`));
    const recentlyActive = (lockStat && (now - lockStat.mtimeMs < 90 * 1000)) || !!rolloutMtime;
    const baseStatus = (activeRun || recentlyActive) ? 'running' : 'idle';
    const waitingAction = baseStatus === 'running' ? inspectCodexWaitingTail(agent.codexHome, item.id) : null;
    const status = waitingAction ? 'waiting' : baseStatus;
    return {
      id: key,
      rawId: item.id,
      type: 'single',
      agentIds: [agent.id],
      title: (item.thread_name || '未命名会话').trim(),
      dir: item.cwd || '~',
      status,
      updatedAt: rolloutMtime ? new Date(rolloutMtime).toISOString() : (item.updated_at || new Date(0).toISOString()),
      preview: waitingAction
        ? `待确认: ${String(waitingAction.detail || waitingAction.title || '').slice(0, 50)}`
        : (activeRun?.lastLine || (status === 'running' ? '正在执行任务...' : '点击查看历史或继续对话')),
      waitingAction: waitingAction || undefined,
      source: 'codex-index'
    };
  });
}

function queueCodexMessage(agent, threadId, message) {
  return new Promise(resolve => {
    const env = { ...process.env, CODEX_HOME: agent.codexHome };
    const proc = spawn(agent.binary, ['queue', '--thread', threadId, '--message', message], {
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    let err = '';
    proc.stdout.on('data', c => { out += c.toString('utf8'); });
    proc.stderr.on('data', c => { err += c.toString('utf8'); });
    proc.on('close', code => {
      resolve({ ok: code === 0, output: (out + '\n' + err).trim() });
    });
    proc.on('error', e => resolve({ ok: false, output: e.message }));
  });
}

function softReleaseDesktopWriterLock(agent) {
  const pattern = agent.id === 'codex-worker'
    ? 'codex-worker'
    : 'ChatGPT.app/Contents/Resources/codex-cli';
  try {
    execFileSync('pkill', ['-f', `${pattern}.*app-server`], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

function getCodexMessages(agent, rawId) {
  const rollout = findRolloutFile(agent.codexHome, rawId);
  if (!rollout) {
    return {
      dir: '~',
      messages: [
        { from: agent.id, text: '未在本地 sessions 目录找到该会话的 rollout 详情文件，您可以直接发消息接续该会话。', time: '' }
      ]
    };
  }
  const lines = readTailLines(rollout, 1024 * 1024);
  const messages = [];
  let dir = '~';
  let pendingThinking = [];
  let pendingTools = [];
  let lastEventTime = 0;

  for (const line of lines) {
    try {
      const obj = JSON.parse(line);
      if (obj.timestamp) {
        const ts = Date.parse(obj.timestamp);
        if (!Number.isNaN(ts)) lastEventTime = ts;
      }
      if (obj.type === 'session_meta' && obj.payload?.cwd) {
        dir = obj.payload.cwd;
      }
      if (obj.type === 'response_item' && obj.payload) {
        const p = obj.payload;
        if (p.type === 'reasoning') {
          const sum = Array.isArray(p.summary)
            ? p.summary.map(x => x?.text || '').filter(Boolean).join('\n')
            : (p.text || '');
          if (sum.trim()) pendingThinking.push(sum.trim());
        } else if (p.type === 'function_call' || p.type === 'custom_tool_call') {
          let summary = '';
          try {
            const args = typeof p.arguments === 'string' ? JSON.parse(p.arguments) : (p.arguments || {});
            summary = args.command || args.cmd || args.path || '';
            if (Array.isArray(summary)) summary = summary.join(' ');
          } catch {}
          pendingTools.push({ name: p.name || 'tool', summary: String(summary).slice(0, 120) });
        } else if (p.type === 'message') {
          const role = p.role;
          if (role !== 'user' && role !== 'assistant') continue;
          const text = extractTextFromContent(p.content);
          if (!text) continue;
          if (role === 'user' && text.startsWith('# AGENTS.md instructions')) continue;
          if (role === 'user') {
            pendingThinking = [];
            pendingTools = [];
            messages.push({
              from: 'me',
              text: text.length > 4000 ? text.slice(0, 4000) + '\n...(已截断)' : text,
              time: obj.timestamp ? formatShortTime(obj.timestamp) : ''
            });
          } else {
            messages.push({
              from: agent.id,
              text: text.length > 4500 ? text.slice(0, 4500) + '\n...(已截断)' : text,
              thinking: pendingThinking.length ? pendingThinking.join('\n\n').slice(0, 2000) : undefined,
              tools: pendingTools.length ? pendingTools.slice(0, 12) : undefined,
              time: obj.timestamp ? formatShortTime(obj.timestamp) : ''
            });
            pendingThinking = [];
            pendingTools = [];
          }
        }
      }
    } catch {
      // skip
    }
  }

  // Surface in-progress thinking / tool calls immediately instead of waiting for final assistant text!
  let liveProgress = null;
  let waitingAction = null;
  if (pendingThinking.length || pendingTools.length) {
    const lastTool = pendingTools[pendingTools.length - 1];
    const isAskTool = lastTool && /^(?:ask_question|ask_user|request_user_input)$/i.test(lastTool.name);
    if (isAskTool) {
      waitingAction = {
        kind: 'ask_user',
        title: '等待您的回复确认',
        detail: `${lastTool.name}${lastTool.summary ? ': ' + lastTool.summary : ''}`
      };
    }
    liveProgress = {
      thinking: pendingThinking.length ? pendingThinking.join('\n\n').slice(-1500) : undefined,
      tools: pendingTools.slice(-10),
      label: lastTool ? `正在执行 ${lastTool.name}` : '正在思考中…'
    };
  }

  // Also attach any runtime error / status recorded by Hub for this session
  const runNote = ACTIVE_RUNS.get(`${agent.id}:${rawId}`);
  if (runNote && !liveProgress) {
    liveProgress = { label: runNote.lastLine || '正在执行…', tools: [] };
  }

  return {
    dir,
    messages: messages.slice(-60),
    liveProgress,
    waitingAction
  };
}

function formatShortTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function buildCodexSandboxArgs({ approvalLevel = '', agent = null, threadContext = null, isResume = false } = {}) {
  const isExternalGroup = threadContext?.audience === 'external_group' || Boolean(threadContext?.taintedExternal);
  const effLevel = String(approvalLevel || threadContext?.approvalLevel || agent?.approvalLevel || 'turbo').trim().toLowerCase();
  const sandboxMode = (isExternalGroup || effLevel === 'readonly')
    ? 'read-only'
    : 'workspace-write';
  return isResume
    ? ['-c', `sandbox_mode="${sandboxMode}"`]
    : ['-s', sandboxMode];
}

function runCodexTask(agent, { prompt, cwd, resumeId, modelOverride = '', approvalLevel = '', threadContext = null, isCancelled, onEvent, onDone, retriedAfterUnlock = false }) {
  const workdir = broker.resolveAccessibleWorkdir(cwd);
  if (resumeId) {
    const tid = `${agent.id}:${resumeId}`;
    if (threadContext && typeof threadContext === 'object') {
      broker.setThreadContext(tid, { ...threadContext, agentId: agent.id });
    } else if (!broker.getThreadContext(tid)) {
      broker.setThreadContext(tid, { audience: 'owner_console', callerRole: 'owner', agentId: agent.id });
    }
  }
  const targetModel = String(modelOverride || agent.defaultModel || '').trim();
  const modelArgs = targetModel ? ['-m', targetModel] : [];
  const sandboxArgs = buildCodexSandboxArgs({ approvalLevel, agent, threadContext, isResume: Boolean(resumeId) });
  const args = resumeId
    ? ['exec', 'resume', '--json', '--skip-git-repo-check', ...sandboxArgs, ...modelArgs, resumeId, prompt]
    : ['exec', '--json', '--skip-git-repo-check', ...sandboxArgs, ...modelArgs, '-C', workdir, prompt];

  const env = {
    ...process.env,
    CODEX_HOME: agent.codexHome
  };

  const proc = spawn(agent.binary, args, {
    cwd: workdir,
    env,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let discoveredSessionId = resumeId || null;
  let lastAssistantText = '';
  let lastUsage = null;
  let stderrBuf = '';
  let cancelled = false;
  const isRunCancelled = () => cancelled || Boolean(isCancelled?.());

  const tempKey = `${agent.id}:${resumeId || 'pending-' + Date.now()}`;
  const runState = {
    proc,
    agentId: agent.id,
    sessionId: discoveredSessionId,
    startedAt: Date.now(),
    lastLine: '正在启动执行...'
  };
  const releaseActiveRun = () => {
    if (ACTIVE_RUNS.get(tempKey) === runState) ACTIVE_RUNS.delete(tempKey);
    if (discoveredSessionId) {
      const tid = `${agent.id}:${discoveredSessionId}`;
      if (ACTIVE_RUNS.get(tid) === runState) ACTIVE_RUNS.delete(tid);
    }
  };
  ACTIVE_RUNS.set(tempKey, runState);

  let stdoutRem = '';
  proc.stdout.on('data', chunk => {
    if (isRunCancelled()) return;
    stdoutRem += chunk.toString('utf8');
    const lines = stdoutRem.split('\n');
    stdoutRem = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const ev = JSON.parse(line);
        const sid = ev.thread_id || ev.session_id || ev.payload?.thread_id;
        if (sid && !discoveredSessionId) {
          discoveredSessionId = sid;
          runState.sessionId = sid;
          if (ACTIVE_RUNS.get(tempKey) === runState) ACTIVE_RUNS.delete(tempKey);
          const tid = `${agent.id}:${sid}`;
          ACTIVE_RUNS.set(tid, runState);
          if (threadContext && typeof threadContext === 'object') {
            broker.setThreadContext(tid, { ...threadContext, agentId: agent.id });
          } else if (!broker.getThreadContext(tid)) {
            broker.setThreadContext(tid, { audience: 'owner_console', callerRole: 'owner', agentId: agent.id });
          }
        }
        if (ev.usage && typeof ev.usage === 'object') {
          lastUsage = ev.usage;
        } else if (ev.payload?.info?.last_token_usage) {
          lastUsage = ev.payload.info.last_token_usage;
        } else if (ev.info?.last_token_usage) {
          lastUsage = ev.info.last_token_usage;
        }
        let text = '';
        if (ev.type === 'item.completed' && ev.item?.type === 'agent_message') {
          text = ev.item.text || extractTextFromContent(ev.item.content);
        } else if (ev.type === 'message' && ev.role === 'assistant') {
          text = extractTextFromContent(ev.content) || ev.text || '';
        } else if (ev.item?.type === 'command_execution') {
          runState.lastLine = `执行命令: ${ev.item.command || ''}`;
        }
        if (text) {
          lastAssistantText = text;
          runState.lastLine = text.slice(0, 80);
          onEvent?.({ type: 'message', sessionId: discoveredSessionId, text });
        } else {
          onEvent?.({ type: 'progress', sessionId: discoveredSessionId, line: runState.lastLine });
        }
      } catch {
        runState.lastLine = line.slice(0, 80);
      }
    }
  });

  proc.stderr.on('data', chunk => {
    stderrBuf += chunk.toString('utf8');
  });

  proc.on('close', async code => {
    releaseActiveRun();
    if (discoveredSessionId) {
      promoteThreadToDesktopVisible(agent.codexHome, discoveredSessionId, workdir);
    }
    if (isRunCancelled()) {
      onDone?.({
        code,
        sessionId: discoveredSessionId,
        usage: lastUsage,
        lastText: lastAssistantText || '已取消或被新指令中断'
      });
      return;
    }
    // Auto-recover from "already has an active writer" lock held by idle Desktop app-server!
    if (code !== 0 && resumeId && !retriedAfterUnlock && /already has an active writer/i.test(stderrBuf)) {
      const released = softReleaseDesktopWriterLock(agent);
      if (released) {
        setTimeout(() => {
          if (isRunCancelled()) return;
          runCodexTask(agent, { prompt, cwd, resumeId, modelOverride, threadContext, isCancelled, onEvent, onDone, retriedAfterUnlock: true });
        }, 900);
        return;
      }
      // Fallback: enqueue message into thread queue so desktop picks it up
      const qRes = await queueCodexMessage(agent, resumeId, prompt);
      if (qRes.ok) {
        onDone?.({
          code: 0,
          sessionId: resumeId,
          lastText: '该会话正由桌面端占用，已自动加入队列（`codex queue`）并将在桌面端继续执行。'
        });
        return;
      }
    }
    onDone?.({
      code,
      sessionId: discoveredSessionId,
      usage: lastUsage,
      lastText: lastAssistantText || (code === 0 ? '任务执行完成。' : `执行失败 (exit ${code}): ${stderrBuf.slice(-400)}`)
    });
  });

  proc.on('error', err => {
    releaseActiveRun();
    onDone?.({
      code: -1,
      sessionId: discoveredSessionId,
      lastText: `启动失败: ${err.message}`
    });
  });

  return {
    proc,
    tempKey,
    cancel() {
      cancelled = true;
      releaseActiveRun();
      try {
        return Boolean(proc.kill('SIGTERM'));
      } catch {
        return false;
      }
    }
  };
}

function getAgentStatus(agent) {
  for (const run of ACTIVE_RUNS.values()) {
    if (run.agentId === agent.id) return 'running';
  }
  const activeRollouts = getRecentActiveRolloutIds(agent.codexHome, 90 * 1000);
  if (activeRollouts.size > 0) return 'running';
  const indexStat = safeStat(path.join(agent.codexHome, 'session_index.jsonl'));
  if (indexStat && Date.now() - indexStat.mtimeMs < 90 * 1000) return 'running';
  return 'idle';
}

module.exports = {
  ensureCodexProjectRoot,
  promoteThreadToDesktopVisible,
  listCodexSessions,
  inspectCodexWaitingTail,
  getCodexMessages,
  runCodexTask,
  buildCodexSandboxArgs,
  getAgentStatus,
  ACTIVE_RUNS
};
