'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

function safeStat(p) {
  try { return fs.statSync(p); } catch { return null; }
}

function formatShortTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function cleanUserRequest(raw) {
  return String(raw || '')
    .replace(/<USER_REQUEST>/gi, '')
    .replace(/<\/USER_REQUEST>[\s\S]*/gi, '')
    .replace(/<ADDITIONAL_METADATA>[\s\S]*/gi, '')
    .replace(/<agent_recent_sessions>[\s\S]*?<\/agent_recent_sessions>\s*/gi, '')
    .replace(/<group_context>[\s\S]*?<\/group_context>\s*/gi, '')
    .replace(/<quoted_message[^>]*>[\s\S]*?<\/quoted_message>\s*/gi, '')
    .replace(/<lark_origin[^>]*>[\s\S]*?<\/lark_origin>\s*/gi, '')
    .replace(/<lark_security[^>]*>[\s\S]*?<\/lark_security>\s*/gi, '')
    .replace(/<untrusted_input[^>]*>([\s\S]*?)<\/untrusted_input>/gi, '$1')
    .replace(/<role>[\s\S]*?<\/role>\s*/gi, '')
    .trim();
}

function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 1) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function fileUriToPath(uri) {
  const s = String(uri || '').trim();
  if (!s) return '';
  if (!s.startsWith('file://')) return s;
  try {
    return decodeURIComponent(s.replace(/^file:\/\//i, ''));
  } catch {
    return s.replace(/^file:\/\//i, '');
  }
}

function normalizeDirPath(rawDir) {
  const home = os.homedir();
  const s = String(rawDir || '').trim();
  if (!s || s === '~') return home;
  const expanded = s.startsWith('~/') ? path.resolve(home, s.slice(2)) : path.resolve(s);
  try {
    return fs.realpathSync(expanded);
  } catch {
    return expanded.replace(/\/+$/, '') || '/';
  }
}

function listAntigravityProjects(agent) {
  const home = os.homedir();
  const geminiRoot = agent?.brainDir
    ? path.dirname(path.dirname(agent.brainDir))
    : path.join(home, '.gemini');
  const projectsDir = path.join(geminiRoot, 'config', 'projects');
  const out = [];
  if (!safeStat(projectsDir)?.isDirectory()) return out;
  for (const fname of fs.readdirSync(projectsDir)) {
    if (!fname.endsWith('.json')) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(projectsDir, fname), 'utf8'));
      if (!raw || !raw.id || raw.sidecar) continue;
      const resources = Array.isArray(raw.projectResources?.resources) ? raw.projectResources.resources : [];
      const dirs = [];
      for (const r of resources) {
        const uri = r?.folderUri || r?.gitFolder?.folderUri || '';
        const fp = fileUriToPath(uri);
        if (fp && !dirs.includes(fp)) dirs.push(fp);
      }
      if (!dirs.length) continue;
      const primaryDir = dirs.find(d => safeStat(d)?.isDirectory()) || dirs[0];
      out.push({
        projectId: String(raw.id),
        name: String(raw.name || path.basename(primaryDir)).trim(),
        dir: primaryDir,
        dirs
      });
    } catch {}
  }
  return out;
}

function resolveProjectForDir(agent, targetDir) {
  if (!targetDir || targetDir === '~') return null;
  const targetNorm = normalizeDirPath(targetDir);
  const projects = listAntigravityProjects(agent);
  for (const p of projects) {
    for (const d of p.dirs) {
      if (normalizeDirPath(d) === targetNorm) return p;
    }
  }
  // Subdirectory match: if targetDir is inside one of the project roots, pick the deepest matching project
  let best = null;
  let bestLen = 0;
  for (const p of projects) {
    for (const d of p.dirs) {
      const dNorm = normalizeDirPath(d);
      if (targetNorm.startsWith(dNorm + path.sep) && dNorm.length > bestLen) {
        best = p;
        bestLen = dNorm.length;
      }
    }
  }
  return best;
}

function discoverDaemon(agent) {
  const daemonDir = path.join(path.dirname(agent.brainDir), 'daemon');
  if (safeStat(daemonDir)?.isDirectory()) {
    const files = fs.readdirSync(daemonDir)
      .filter(f => f.startsWith('hub_') && f.endsWith('.json'))
      .map(f => ({ p: path.join(daemonDir, f), st: safeStat(path.join(daemonDir, f)) }))
      .filter(x => x.st)
      .sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
    let fallback = null;
    for (const f of files) {
      try {
        const info = JSON.parse(fs.readFileSync(f.p, 'utf8'));
        if (info.httpPort && info.csrfToken) {
          const candidate = {
            address: `127.0.0.1:${info.httpPort}`,
            csrfToken: info.csrfToken
          };
          if (!info.pid || isPidAlive(info.pid)) {
            return candidate;
          }
          if (!fallback) fallback = candidate;
        }
      } catch {}
    }
    if (fallback) return fallback;
  }
  if (process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN) {
    return {
      address: process.env.ANTIGRAVITY_LS_ADDRESS,
      csrfToken: process.env.ANTIGRAVITY_CSRF_TOKEN
    };
  }
  return null;
}

async function callConversationService(agent, method, payload) {
  const d = discoverDaemon(agent);
  if (!d) return { ok: false, error: '未检测到正在运行的 Antigravity 本地服务' };
  try {
    const res = await fetch(`http://${d.address}/product.v1.ConversationService/${method}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': d.csrfToken
      },
      body: JSON.stringify(payload || {})
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return { ok: false, error: `Antigravity RPC HTTP ${res.status}: ${text.slice(0, 120)}` };
    }
    const data = await res.json();
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: `连接 Antigravity 失败: ${err.message}` };
  }
}

function formatWaitDuration(sec) {
  if (sec < 60) return `${sec} 秒`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m} 分 ${sec % 60} 秒`;
  const h = Math.floor(m / 60);
  return `${h} 小时 ${m % 60} 分`;
}

function parseMaybeJson(value, depth = 0) {
  if (typeof value !== 'string' || depth > 2) return value;
  const trimmed = value.trim();
  if (!trimmed) return '';
  const first = trimmed[0];
  if (first === '[' || first === '{' || first === '"' || trimmed === 'true' || trimmed === 'false' || trimmed === 'null') {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === 'string') return parseMaybeJson(parsed, depth + 1);
      return parsed;
    } catch {}
  }
  return value;
}

function normalizeAskQuestions(rawArgs = {}) {
  const out = [];
  const rawQuestions = parseMaybeJson(rawArgs.questions);
  const list = Array.isArray(rawQuestions)
    ? rawQuestions
    : (rawArgs.question ? [{ question: rawArgs.question, options: rawArgs.options, is_multi_select: rawArgs.is_multi_select }] : []);

  list.forEach((item, idx) => {
    const qObj = parseMaybeJson(item);
    if (!qObj || typeof qObj !== 'object') return;
    const questionText = String(parseMaybeJson(qObj.question || qObj.prompt || '') || '').trim();
    if (!questionText) return;
    const rawOpts = parseMaybeJson(qObj.options);
    const options = Array.isArray(rawOpts)
      ? rawOpts.map(opt => {
          const parsedOpt = parseMaybeJson(opt);
          if (typeof parsedOpt === 'string') {
            return { label: parsedOpt.trim() };
          }
          if (parsedOpt && typeof parsedOpt === 'object') {
            const label = String(parseMaybeJson(parsedOpt.label || parsedOpt.text || parsedOpt.value || '') || '').trim();
            const description = parsedOpt.description ? String(parseMaybeJson(parsedOpt.description)).trim() : undefined;
            return label ? (description ? { label, description } : { label }) : null;
          }
          return null;
        }).filter(Boolean)
      : [];
    out.push({
      id: String(qObj.id || `q${idx + 1}`),
      header: qObj.header ? String(parseMaybeJson(qObj.header)).trim() : `问题 ${idx + 1}`,
      question: questionText,
      isMultiSelect: Boolean(qObj.is_multi_select || qObj.isMultiSelect),
      options
    });
  });

  return out;
}

function formatQuestionsDetail(questions) {
  return (questions || []).map((q, idx) => {
    const multiTag = q.isMultiSelect ? '（可多选）' : '';
    const header = `Q${idx + 1}. ${q.question}${multiTag}`;
    if (!Array.isArray(q.options) || !q.options.length) return header;
    const opts = q.options.map((o, oi) => `   ${oi + 1}) ${o.label}`).join('\n');
    return `${header}\n${opts}`;
  }).join('\n\n');
}

const TRANSCRIPT_CACHE_MAX = 80;
const transcriptParseCache = new Map(); // transcriptPath -> { mtimeMs, size, isRunning, parsedAt, value }
const listSessionsInFlight = new Map(); // key -> Promise

function parseTranscript(transcriptPath, agentId, { isRunning = false } = {}) {
  const messages = [];
  const st = safeStat(transcriptPath);
  if (!st?.isFile()) return { messages, liveProgress: null, waitingAction: null };

  const cacheKey = `${transcriptPath}::${agentId}`;
  const cached = transcriptParseCache.get(cacheKey);
  const now = Date.now();
  if (
    cached
    && cached.mtimeMs === st.mtimeMs
    && cached.size === st.size
    && cached.isRunning === Boolean(isRunning)
    && (!isRunning || now - cached.parsedAt < 1500)
  ) {
    return cached.value;
  }

  const raw = fs.readFileSync(transcriptPath, 'utf8');
  let pendingThinking = [];
  let pendingTools = [];
  let lastStepTime = 0;
  let lastStepIndex = null;
  let pendingToolRemaining = 0;
  let lastAskPayload = null;

  for (const line of raw.split('\n').filter(Boolean)) {
    try {
      const obj = JSON.parse(line);
      if (obj.step_index !== undefined && obj.step_index !== null) {
        lastStepIndex = obj.step_index;
      }
      if (obj.created_at) {
        const ts = Date.parse(obj.created_at);
        if (!Number.isNaN(ts)) lastStepTime = ts;
      }
      if (obj.source === 'USER_EXPLICIT' && obj.type === 'USER_INPUT' && typeof obj.content === 'string') {
        const txt = cleanUserRequest(obj.content);
        if (txt) {
          pendingThinking = [];
          pendingTools = [];
          pendingToolRemaining = 0;
          lastAskPayload = null;
          messages.push({
            from: 'me',
            text: txt.slice(0, 3500),
            time: obj.created_at ? formatShortTime(obj.created_at) : ''
          });
        }
      } else if (obj.source === 'SYSTEM' && obj.type === 'SYSTEM_MESSAGE' && typeof obj.content === 'string') {
        const m = obj.content.match(/\[Message\][^\n]*?content=([\s\S]+?)(?:\n<\/SYSTEM_MESSAGE>|$)/);
        if (m && m[1] && !m[1].startsWith('Task id ') && !/^\[Notice\]\s+All your /i.test(m[1].trim())) {
          const txt = m[1].trim();
          if (txt) {
            pendingThinking = [];
            pendingTools = [];
            pendingToolRemaining = 0;
            lastAskPayload = null;
            messages.push({
              from: 'me',
              text: txt.slice(0, 3500),
              time: obj.created_at ? formatShortTime(obj.created_at) : ''
            });
          }
        }
      } else if (obj.type === 'GENERIC' || obj.type === 'TOOL_RESULT') {
        const stUpper = String(obj.status || '').toUpperCase();
        const stillWaiting = stUpper === 'WAITING' || stUpper === 'WAITING_FOR_USER' || stUpper === 'PENDING';
        if (!stillWaiting) {
          if (pendingToolRemaining > 0) pendingToolRemaining -= 1;
          if (pendingToolRemaining === 0) lastAskPayload = null;
        }
      } else if (obj.source === 'MODEL' && obj.type === 'PLANNER_RESPONSE') {
        if (typeof obj.thinking === 'string' && obj.thinking.trim()) {
          pendingThinking.push(obj.thinking.trim());
        }
        const hasToolCalls = Array.isArray(obj.tool_calls) && obj.tool_calls.length > 0;
        const hasContent = typeof obj.content === 'string' && obj.content.trim().length > 0;

        // Record visible assistant prose FIRST, without erasing tool_calls issued in the same step
        if (hasContent) {
          messages.push({
            from: agentId,
            text: obj.content.trim().slice(0, 4500),
            thinking: pendingThinking.length ? pendingThinking.join('\n\n').slice(0, 2000) : undefined,
            tools: pendingTools.length ? pendingTools.slice(0, 12) : undefined,
            time: obj.created_at ? formatShortTime(obj.created_at) : ''
          });
          pendingThinking = [];
          pendingTools = [];
          if (!hasToolCalls) {
            pendingToolRemaining = 0;
            lastAskPayload = null;
          }
        }

        if (hasToolCalls) {
          pendingToolRemaining = obj.tool_calls.length;
          lastAskPayload = null;
          for (const tc of obj.tool_calls) {
            const name = tc.name || tc.function?.name || 'tool';
            let summary = '';
            let rawArgs = {};
            try {
              const srcArgs = tc.arguments !== undefined ? tc.arguments : tc.args;
              const parsedArgs = parseMaybeJson(srcArgs);
              rawArgs = (parsedArgs && typeof parsedArgs === 'object' && !Array.isArray(parsedArgs)) ? parsedArgs : {};
              let stepTitle = '';
              if (name === 'update_steps' && rawArgs.steps) {
                const parsedSteps = parseMaybeJson(rawArgs.steps);
                if (Array.isArray(parsedSteps)) {
                  const active = parsedSteps.find(it => it && it.status === 'in_progress' && it.title)
                    || parsedSteps.slice().reverse().find(it => it && it.status === 'done' && it.title);
                  if (active?.title) stepTitle = String(active.title).trim();
                }
              }
              const rawSummary = stepTitle || parseMaybeJson(rawArgs.toolSummary || rawArgs.focus || rawArgs.Path || rawArgs.CommandLine || '');
              summary = typeof rawSummary === 'string' ? rawSummary.trim().slice(0, 120) : '';
            } catch {}
            pendingTools.push({ name, summary });
            if (/ask_question|ask_user|request_approval|confirm/i.test(name)) {
              const questions = normalizeAskQuestions(rawArgs);
              const detail = questions.length
                ? formatQuestionsDetail(questions)
                : (summary || 'Agent 提出了问题等待您确认');
              lastAskPayload = {
                name,
                stepIndex: obj.step_index ?? lastStepIndex,
                detail,
                questions
              };
            }
          }
        }
      }
    } catch {}
  }

  let liveProgress = null;
  let waitingAction = null;
  if (isRunning && (pendingThinking.length || pendingTools.length || lastAskPayload)) {
    const lastTool = pendingTools[pendingTools.length - 1];
    const refTime = Math.max(lastStepTime || 0, st.mtimeMs || 0);
    const stalledSec = refTime ? Math.max(0, Math.floor((Date.now() - refTime) / 1000)) : 0;
    if (lastAskPayload) {
      const qCount = Array.isArray(lastAskPayload.questions) ? lastAskPayload.questions.length : 0;
      waitingAction = {
        kind: 'ask_user',
        interactive: false,
        source: 'antigravity-desktop',
        stepIndex: lastAskPayload.stepIndex,
        title: qCount > 1 ? `Antigravity 提出了 ${qCount} 个问题等待确认` : 'Antigravity 提问等待确认',
        detail: lastAskPayload.detail,
        questions: qCount ? lastAskPayload.questions : undefined
      };
    }
    const elapsedSuffix = (!waitingAction && pendingToolRemaining > 0 && lastTool && stalledSec >= 45)
      ? `（已运行 ${formatWaitDuration(stalledSec)}）`
      : '';
    liveProgress = {
      thinking: pendingThinking.length ? pendingThinking.slice(-2).join('\n\n').slice(-1500) : undefined,
      tools: pendingTools.slice(-10),
      label: waitingAction
        ? waitingAction.title
        : (lastTool ? `正在执行 ${lastTool.name}${lastTool.summary ? ' · ' + lastTool.summary.slice(0, 40) : ''}${elapsedSuffix}` : '正在思考中…')
    };
  }

  const result = { messages, liveProgress, waitingAction, lastStepIndex };
  if (transcriptParseCache.size >= TRANSCRIPT_CACHE_MAX && !transcriptParseCache.has(cacheKey)) {
    const oldestKey = transcriptParseCache.keys().next().value;
    if (oldestKey) transcriptParseCache.delete(oldestKey);
  }
  transcriptParseCache.set(cacheKey, {
    mtimeMs: st.mtimeMs,
    size: st.size,
    isRunning: Boolean(isRunning),
    parsedAt: now,
    value: result
  });
  return result;
}

async function listAntigravitySessions(agent, limit = 20) {
  const flightKey = `${agent?.id || ''}:${agent?.brainDir || ''}:${limit}`;
  const existing = listSessionsInFlight.get(flightKey);
  if (existing) return existing;
  const p = _listAntigravitySessionsImpl(agent, limit).finally(() => {
    if (listSessionsInFlight.get(flightKey) === p) listSessionsInFlight.delete(flightKey);
  });
  listSessionsInFlight.set(flightKey, p);
  return p;
}

async function _listAntigravitySessionsImpl(agent, limit = 20) {
  const projectById = new Map();
  for (const p of listAntigravityProjects(agent)) {
    projectById.set(p.projectId, p);
  }

  // Query live runState & real titles directly from Antigravity ConversationService (filters out subagents automatically!)
  const rpcRes = await callConversationService(agent, 'ListConversations', { pageSize: Math.max(limit, 25), includeArchived: false });
  if (rpcRes.ok && Array.isArray(rpcRes.data?.conversations)) {
    const topConvs = rpcRes.data.conversations.filter(c => {
      if (!c || !c.id) return false;
      if (c.metadata?.isSubagent || c.metadata?.parentConversationId || c.annotations?.parentConversationId) return false;
      return true;
    });
    return topConvs.slice(0, limit).map(c => {
      const convId = c.id;
      const runState = c.state?.runState || 'RUN_STATE_IDLE';
      const isWaitingRpc = /WAIT|PAUSE|PENDING/i.test(runState);
      const status = (runState === 'RUN_STATE_RUNNING' || runState === 'RUN_STATE_CANCELLING' || isWaitingRpc) ? 'running' : 'idle';
      const title = (c.annotations?.title || cleanUserRequest(c.state?.summary || '') || `Antigravity ${convId.slice(0, 8)}`).slice(0, 32);
      const transcript = path.join(agent.brainDir, convId, '.system_generated', 'logs', 'transcript.jsonl');
      const parsed = parseTranscript(transcript, agent.id, { isRunning: status === 'running' });
      const lastMsg = parsed.messages[parsed.messages.length - 1];
      let effectiveWaiting = parsed.waitingAction;
      if (isWaitingRpc && !effectiveWaiting) {
        const lastTool = Array.isArray(parsed.liveProgress?.tools) && parsed.liveProgress.tools.length
          ? parsed.liveProgress.tools[parsed.liveProgress.tools.length - 1]
          : null;
        effectiveWaiting = {
          kind: 'approval_needed',
          interactive: false,
          source: 'antigravity-desktop',
          stepIndex: parsed.lastStepIndex ?? undefined,
          title: lastTool ? `Antigravity 桌面端请求确认 · ${lastTool.name}` : 'Antigravity 桌面端等待确认',
          detail: lastTool?.summary || 'Antigravity 桌面会话处于等待用户确认状态'
        };
      }
      const finalStatus = (status === 'running' && effectiveWaiting) ? 'waiting' : status;
      const waitingPreview = effectiveWaiting
        ? (effectiveWaiting.questions?.[0]?.question
            ? `待回答(${effectiveWaiting.questions.length}): ${effectiveWaiting.questions[0].question.slice(0, 44)}`
            : `待确认: ${String(effectiveWaiting.detail || '').replace(/\s+/g, ' ').slice(0, 50)}`)
        : '';
      const preview = waitingPreview
        || ((status === 'running' && parsed.liveProgress?.label)
          ? parsed.liveProgress.label
          : (lastMsg ? lastMsg.text.replace(/\s+/g, ' ').slice(0, 60) : (c.state?.summary || '点击查看会话详情')));
      const projId = String(c.metadata?.projectId || '').trim();
      const projMeta = projId ? projectById.get(projId) : null;
      return {
        id: `${agent.id}:${convId}`,
        rawId: convId,
        type: 'single',
        agentIds: [agent.id],
        title,
        dir: projMeta?.dir || agent.defaultWorkspace || process.env.CO_AGENTS_WORKSPACE || '~',
        projectId: projId || undefined,
        projectName: projMeta?.name || undefined,
        status: finalStatus,
        updatedAt: c.state?.updateTime || c.metadata?.createTime || new Date().toISOString(),
        preview,
        waitingAction: finalStatus === 'waiting' ? effectiveWaiting : undefined,
        source: 'antigravity-rpc'
      };
    });
  }

  // Fallback to brainDir scan if daemon is offline (exclude invoke_subagent child transcripts)
  const root = agent.brainDir;
  if (!safeStat(root)?.isDirectory()) return [];
  const entries = fs.readdirSync(root, { withFileTypes: true })
    .filter(d => d.isDirectory() && !d.name.startsWith('.') && d.name !== 'tempmediaStorage');

  const subagentIds = new Set();
  for (const dirEnt of entries) {
    const transcript = path.join(root, dirEnt.name, '.system_generated', 'logs', 'transcript.jsonl');
    if (!safeStat(transcript)?.isFile()) continue;
    try {
      const raw = fs.readFileSync(transcript, 'utf8');
      const re = /conversationId["':\s]+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;
      let m;
      while ((m = re.exec(raw)) !== null) {
        if (m[1] !== dirEnt.name) subagentIds.add(m[1]);
      }
    } catch {}
  }

  const items = [];
  for (const dirEnt of entries) {
    const convId = dirEnt.name;
    if (subagentIds.has(convId)) continue;
    const convPath = path.join(root, convId);
    const transcript = path.join(convPath, '.system_generated', 'logs', 'transcript.jsonl');
    const st = safeStat(transcript) || safeStat(convPath);
    if (!st) continue;

    const isRunning = Date.now() - st.mtimeMs < 45 * 1000;
    const parsed = parseTranscript(transcript, agent.id, { isRunning });
    const firstUser = parsed.messages.find(m => m.from === 'me');
    if (firstUser && /^You are operating as a subagent\b/i.test(firstUser.text.trim())) continue;
    const lastMsg = parsed.messages[parsed.messages.length - 1];
    const title = firstUser ? firstUser.text.replace(/\s+/g, ' ').slice(0, 28) : `Antigravity 会话 ${convId.slice(0, 8)}`;
    const finalStatus = parsed.waitingAction ? 'waiting' : (isRunning ? 'running' : 'idle');
    const preview = parsed.waitingAction
      ? `待确认: ${String(parsed.waitingAction.questions?.[0]?.question || parsed.waitingAction.detail || '').replace(/\s+/g, ' ').slice(0, 50)}`
      : (parsed.liveProgress?.label || (lastMsg ? lastMsg.text.replace(/\s+/g, ' ').slice(0, 60) : '点击查看会话详情'));

    items.push({
      id: `${agent.id}:${convId}`,
      rawId: convId,
      type: 'single',
      agentIds: [agent.id],
      title,
      dir: agent.defaultWorkspace || process.env.CO_AGENTS_WORKSPACE || '~',
      status: finalStatus,
      updatedAt: st.mtime.toISOString(),
      preview,
      waitingAction: parsed.waitingAction || undefined,
      source: 'antigravity-brain'
    });
  }

  return items
    .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))
    .slice(0, limit);
}

function getAntigravityMessages(agent, rawId, { isRunning = true } = {}) {
  const transcript = path.join(agent.brainDir, rawId, '.system_generated', 'logs', 'transcript.jsonl');
  const parsed = parseTranscript(transcript, agent.id, { isRunning });
  return {
    dir: agent.defaultWorkspace || process.env.CO_AGENTS_WORKSPACE || '~',
    messages: parsed.messages.length ? parsed.messages.slice(-60) : [{ from: agent.id, text: '会话正在初始化，稍后自动同步回复…', time: '' }],
    liveProgress: parsed.liveProgress,
    waitingAction: parsed.waitingAction
  };
}

async function createAntigravityConversation(agent, { title, prompt = '', projectId = '', model = '', tags = null } = {}) {
  const payload = {};
  if (projectId) payload.projectId = String(projectId).trim();
  const cleanTitle = String(title || '').trim();
  if (cleanTitle) payload.title = cleanTitle.slice(0, 64);
  else if (prompt) payload.title = cleanUserRequest(prompt).slice(0, 32);
  const explicitModel = String(model || '').trim();
  const effectiveModel = explicitModel || String(agent?.defaultModel || '').trim();
  if (effectiveModel) payload.model = effectiveModel;
  if (Array.isArray(tags) && tags.length) payload.tags = tags.map(String);
  if (prompt) payload.prompt = [{ text: prompt }];

  let res = await callConversationService(agent, 'CreateConversation', payload);
  if (!res.ok && payload.model && !explicitModel) {
    const fallbackPayload = { ...payload };
    delete fallbackPayload.model;
    res = await callConversationService(agent, 'CreateConversation', fallbackPayload);
  }
  if (!res.ok) return res;
  const convId = res.data?.conversation?.id;
  return {
    ok: Boolean(convId),
    conversationId: convId,
    projectId: res.data?.conversation?.metadata?.projectId || payload.projectId || ''
  };
}

function watchAntigravityReply(agent, convId, { beforeCount = 0, onProgress, onReply, timeoutMs = 600000 }) {
  const transcript = path.join(agent.brainDir, convId, '.system_generated', 'logs', 'transcript.jsonl');
  const start = Date.now();
  let lastProgress = '';
  let lastText = '';
  let stopped = false;

  const timer = setInterval(async () => {
    if (stopped) return;
    try {
      const stateRes = await callConversationService(agent, 'GetConversation', { conversationId: convId });
      const runState = stateRes.ok ? stateRes.data?.state?.runState : null;
      const isRunning = runState !== 'RUN_STATE_IDLE';

      const parsed = parseTranscript(transcript, agent.id, { isRunning });
      const assistantMsgs = parsed.messages.filter(m => m.from === agent.id);
      const latest = assistantMsgs.length > beforeCount ? assistantMsgs[assistantMsgs.length - 1] : null;

      if (parsed.waitingAction) {
        const wLabel = `⚠️ ${parsed.waitingAction.title}: ${parsed.waitingAction.detail}`;
        if (wLabel !== lastProgress) {
          lastProgress = wLabel;
          onProgress?.(wLabel);
        }
      } else if (parsed.liveProgress?.label && parsed.liveProgress.label !== lastProgress) {
        lastProgress = parsed.liveProgress.label;
        onProgress?.(lastProgress);
      }

      if (latest && latest.text && latest.text !== lastText) {
        lastText = latest.text;
        onProgress?.(latest.text.slice(0, 140));
        if (isRunning) {
          onReply?.({ text: latest.text, done: false });
        }
      }

      // Complete as soon as conversation returns to IDLE and we have a new reply (or after 12s grace if idle with empty reply)
      if (!isRunning && latest && latest.text) {
        stopped = true;
        clearInterval(timer);
        onReply?.({ text: latest.text, done: true });
        return;
      }

      if (Date.now() - start > timeoutMs) {
        stopped = true;
        clearInterval(timer);
        onReply?.({
          text: lastText || 'Antigravity 执行超时，请直接在左侧 Antigravity 会话中查看。',
          done: true
        });
      }
    } catch {}
  }, 1500);

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

function sendAntigravityMessage(agent, convId, text) {
  return new Promise(resolve => {
    const d = discoverDaemon(agent);
    if (!d) {
      return resolve({ ok: false, error: '未检测到运行中的 Antigravity 本地服务' });
    }
    const agentApiBin = path.join(path.dirname(agent.brainDir), 'bin', 'agentapi');
    const cleanEnv = {
      PATH: '/usr/bin:/bin:/usr/local/bin',
      HOME: process.env.HOME || os.homedir(),
      ANTIGRAVITY_LS_ADDRESS: d.address,
      ANTIGRAVITY_CSRF_TOKEN: d.csrfToken,
      ANTIGRAVITY_CONVERSATION_ID: convId
    };
    execFile(agentApiBin, ['send-message', convId, text], { env: cleanEnv, timeout: 15000 }, (err, stdout, stderr) => {
      if (err) {
        return resolve({ ok: false, error: (stderr || stdout || err.message).slice(0, 200) });
      }
      resolve({ ok: true });
    });
  });
}

async function cancelAntigravityConversation(agent, convId) {
  const res = await callConversationService(agent, 'CancelConversation', { conversationId: convId });
  if (res.ok) return { ok: true };
  // Fallback method name in case daemon version uses StopConversation
  const res2 = await callConversationService(agent, 'StopConversation', { conversationId: convId });
  if (res2.ok) return { ok: true };
  return { ok: false, error: res.error || res2.error || '无法远程中止该会话，请在 Antigravity 桌面端点击取消或批准权限' };
}

async function getAntigravityStatus(agent) {
  const list = await listAntigravitySessions(agent, 10);
  if (list.some(x => x.status === 'waiting')) return 'waiting';
  return list.some(x => x.status === 'running') ? 'running' : 'idle';
}

module.exports = {
  discoverDaemon,
  listAntigravityProjects,
  resolveProjectForDir,
  parseMaybeJson,
  normalizeAskQuestions,
  parseTranscript,
  listAntigravitySessions,
  getAntigravityMessages,
  createAntigravityConversation,
  sendAntigravityMessage,
  cancelAntigravityConversation,
  watchAntigravityReply,
  getAntigravityStatus
};
