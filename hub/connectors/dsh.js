'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const BRIDGE_URL = 'http://127.0.0.1:18791';

function safeStat(p) {
  try { return fs.statSync(p); } catch { return null; }
}

function formatShortTime(ts) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function stripInjectedBlocks(text) {
  return String(text || '')
    .replace(/<agent_recent_sessions>[\s\S]*?<\/agent_recent_sessions>\s*/gi, '')
    .replace(/<group_context>[\s\S]*?<\/group_context>\s*/gi, '')
    .replace(/<quoted_message[^>]*>[\s\S]*?<\/quoted_message>\s*/gi, '')
    .replace(/<lark_origin[^>]*>[\s\S]*?<\/lark_origin>\s*/gi, '')
    .replace(/<lark_security[^>]*>[\s\S]*?<\/lark_security>\s*/gi, '')
    .replace(/<untrusted_input[^>]*>([\s\S]*?)<\/untrusted_input>/gi, '$1')
    .replace(/<role>[\s\S]*?<\/role>\s*/gi, '')
    .trim();
}

function extractDshBlocks(content) {
  const thinking = [];
  const texts = [];
  const tools = [];
  if (typeof content === 'string') return { thinking: '', text: content.trim(), tools };
  if (!Array.isArray(content)) return { thinking: '', text: '', tools };
  for (const c of content) {
    if (!c) continue;
    if (c.type === 'reasoning' || c.type === 'thinking') {
      const t = c.text || c.thinking || '';
      if (t) thinking.push(t);
    } else if (c.type === 'tool-call' || c.type === 'tool_use') {
      tools.push({ name: c.name || c.toolName || 'tool', summary: '' });
    } else {
      const t = typeof c === 'string' ? c : c.text || c.value || '';
      if (t) texts.push(t);
    }
  }
  return {
    thinking: thinking.join('\n').trim(),
    text: texts.join('\n').trim(),
    tools
  };
}

function readZstdSession(zstdPath, agentId) {
  const messages = [];
  let cwd = '~';
  let title = '';
  let createdAt = Date.now();
  let liveProgress = null;
  let waitingAction = null;
  let lastFinalAssistantText = '';
  let finalAssistantCount = 0;
  let parentSessionId = '';
  let origin = '';
  let delegationDepth = 0;
  let hasSubagentDescriptor = false;
  const childSessionIds = [];
  try {
    const raw = zlib.zstdDecompressSync(fs.readFileSync(zstdPath)).toString('utf8');
    let openTurn = false;
    let lastTool = null;
    let lastTime = 0;
    let explicitApproval = null;
    for (const line of raw.split('\n').filter(Boolean)) {
      try {
        const ev = JSON.parse(line);
        if (ev.time) lastTime = ev.time;
        if (ev.type === 'session') {
          if (ev.cwd) cwd = ev.cwd;
          if (ev.createdAt) createdAt = ev.createdAt;
          if (ev.parentSession || ev.parentSessionId || ev.parentId) {
            parentSessionId = String(ev.parentSession || ev.parentSessionId || ev.parentId).trim();
          }
          if (ev.origin) origin = String(ev.origin).trim();
          if (ev.delegationDepth !== undefined) delegationDepth = Number(ev.delegationDepth) || 0;
        }
        if (ev.type === 'subagent/descriptor') {
          hasSubagentDescriptor = true;
        }
        if (ev.type === 'subagent/catalog' && ev.data?.childId) {
          const cid = String(ev.data.childId).trim();
          if (cid && !childSessionIds.includes(cid)) childSessionIds.push(cid);
        }
        if (ev.type === 'session/title' && ev.data?.title) {
          title = ev.data.title;
        }
        if (ev.type === 'turn/start' || ev.type === 'step/start') { openTurn = true; }
        if (ev.type === 'turn/end') { openTurn = false; lastTool = null; explicitApproval = null; }
        if (ev.type === 'approval/asked') {
          openTurn = true;
          const reason = ev.data?.reason || ev.data?.message || ev.data?.tool || '需要在 DeepSeek Harness 桌面端点击批准';
          const nativeRequestId = String(ev.data?.requestId || ev.data?.approvalId || ev.data?.id || ev.id || '').trim();
          const options = Array.isArray(ev.data?.options) ? ev.data.options : undefined;
          explicitApproval = {
            kind: 'approval_needed',
            interactive: false,
            source: 'dsh-desktop',
            stepIndex: nativeRequestId || undefined,
            nativeRequestId: nativeRequestId || undefined,
            options,
            title: '等待 DeepSeek 桌面端权限批准',
            detail: String(reason).slice(0, 240)
          };
        } else if (ev.type === 'approval/resolved' || ev.type === 'tool/result') {
          explicitApproval = null;
        } else if (ev.type === 'user/message') {
          if (ev.data?.source?.kind !== 'user') continue;
          openTurn = true;
          explicitApproval = null;
          lastTool = null;
          const b = extractDshBlocks(ev.data?.content);
          const cleanUser = stripInjectedBlocks(b.text);
          if (cleanUser && !cleanUser.startsWith('<system-reminder>')) {
            messages.push({
              from: 'me',
              text: cleanUser.slice(0, 3500),
              time: ev.time ? formatShortTime(ev.time) : ''
            });
          }
        } else if (ev.type === 'assistant/message') {
          const b = extractDshBlocks(ev.data?.message?.content || ev.data?.content);
          const hasRealText = Boolean(b.text && b.text.trim());
          const hasTools = b.tools.length > 0;
          if (hasTools) {
            lastTool = b.tools[b.tools.length - 1];
          } else if (hasRealText) {
            lastTool = null;
            openTurn = false;
            explicitApproval = null;
            lastFinalAssistantText = b.text.trim();
            finalAssistantCount += 1;
          }
          if (hasRealText || b.thinking || hasTools) {
            messages.push({
              from: agentId,
              text: (hasRealText ? b.text : `（执行工具: ${b.tools.map(t => t.name).join(', ')}）`).slice(0, 4500),
              thinking: b.thinking ? b.thinking.slice(0, 2000) : undefined,
              tools: hasTools ? b.tools.slice(0, 12) : undefined,
              isFinal: hasRealText && !hasTools,
              time: ev.time ? formatShortTime(ev.time) : ''
            });
          }
        }
      } catch {}
    }
    if (explicitApproval) {
      waitingAction = explicitApproval;
      liveProgress = {
        label: `⚠️ ${explicitApproval.title}：${explicitApproval.detail.slice(0, 80)}`,
        tools: lastTool ? [lastTool] : []
      };
    } else if (openTurn) {
      const isAsk = lastTool && /^(?:ask_question|ask_user|request_user_input)$/i.test(lastTool.name);
      if (isAsk) {
        waitingAction = {
          kind: 'ask_user',
          interactive: false,
          source: 'dsh-desktop',
          title: 'DeepSeek 等待您回答问题',
          detail: lastTool.name
        };
      }
      liveProgress = {
        label: lastTool ? `正在执行 ${lastTool.name}` : '正在思考执行中…',
        tools: lastTool ? [lastTool] : []
      };
    }
  } catch {}
  const isSubagent = Boolean(
    delegationDepth > 0
    || origin === 'subagent'
    || parentSessionId
    || hasSubagentDescriptor
  );
  return {
    cwd,
    title,
    createdAt,
    messages,
    liveProgress,
    waitingAction,
    lastFinalAssistantText,
    finalAssistantCount,
    isSubagent,
    parentSessionId,
    origin,
    delegationDepth,
    childSessionIds
  };
}

function findAllDshSessions(sessionsRoot) {
  const found = [];
  if (!safeStat(sessionsRoot)?.isDirectory()) return found;
  for (const wsDir of fs.readdirSync(sessionsRoot)) {
    const wsPath = path.join(sessionsRoot, wsDir);
    if (!safeStat(wsPath)?.isDirectory()) continue;
    for (const sessDir of fs.readdirSync(wsPath)) {
      const zstdPath = path.join(wsPath, sessDir, 'session.v4.jsonl.zstd');
      const st = safeStat(zstdPath);
      if (st?.isFile()) {
        found.push({ sessionId: sessDir, zstdPath, st });
      }
    }
  }
  return found.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
}

function listDshSessions(agent, limit = 20, opts = {}) {
  const includeSubagents = Boolean(opts && opts.includeSubagents);
  const root = agent.sessionsDir || path.join(process.env.HOME || '', '.dsh', 'sessions');
  const all = findAllDshSessions(root);
  const results = [];
  for (const { sessionId, zstdPath, st } of all) {
    if (results.length >= limit) break;
    const parsed = readZstdSession(zstdPath, agent.id);
    // Skip internal DSH subagent sessions (delegationDepth > 0 / origin === 'subagent' / parentSession)
    // so subordinate review/research subagents never leak into the lobby as shadow 1-seat offices
    if (!includeSubagents && parsed.isSubagent) continue;
    // Skip empty desktop workspace seed drafts that have zero conversation turns
    if (!parsed.messages.length && !parsed.liveProgress && !parsed.waitingAction) continue;
    const firstUser = parsed.messages.find(m => m.from === 'me');
    const lastMsg = parsed.messages[parsed.messages.length - 1];
    const cleanTitle = stripInjectedBlocks(parsed.title || '');
    const title = (cleanTitle && !cleanTitle.startsWith('<'))
      ? cleanTitle
      : (firstUser ? firstUser.text.replace(/\s+/g, ' ').slice(0, 28) : `DeepSeek ${sessionId.slice(0, 14)}`);
    const ageMs = Date.now() - st.mtimeMs;
    const status = parsed.waitingAction
      ? 'waiting'
      : (parsed.liveProgress && ageMs < 10 * 60 * 1000)
        ? 'running'
        : 'idle';
    const preview = parsed.waitingAction
      ? `待确认: ${String(parsed.waitingAction.detail || parsed.waitingAction.title || '').slice(0, 50)}`
      : (status === 'running' && parsed.liveProgress?.label)
        ? parsed.liveProgress.label
        : (lastMsg ? lastMsg.text.replace(/\s+/g, ' ').slice(0, 60) : 'DeepSeek Harness 本地会话');
    results.push({
      id: `${agent.id}:${sessionId}`,
      rawId: sessionId,
      type: 'single',
      agentIds: [agent.id],
      title,
      dir: parsed.cwd,
      status,
      updatedAt: st.mtime.toISOString(),
      preview,
      waitingAction: status === 'waiting' ? parsed.waitingAction : undefined,
      isSubagent: parsed.isSubagent || undefined,
      parentSessionId: parsed.parentSessionId || undefined,
      delegationDepth: parsed.delegationDepth || undefined,
      childSessionIds: parsed.childSessionIds?.length ? parsed.childSessionIds : undefined,
      source: 'dsh-zstd'
    });
  }
  return results;
}

function getDshMessages(agent, rawId) {
  const root = agent.sessionsDir || path.join(process.env.HOME || '', '.dsh', 'sessions');
  const hit = findAllDshSessions(root).find(x => x.sessionId === rawId);
  if (!hit) {
    return { dir: '~', messages: [{ from: agent.id, text: '未找到本地会话文件。', time: '' }], finalAssistantCount: 0 };
  }
  const parsed = readZstdSession(hit.zstdPath, agent.id);
  return {
    dir: parsed.cwd,
    messages: parsed.messages.length ? parsed.messages.slice(-60) : [{ from: agent.id, text: '该会话尚未包含文本对话记录。', time: '' }],
    liveProgress: parsed.liveProgress,
    waitingAction: parsed.waitingAction,
    lastFinalAssistantText: parsed.lastFinalAssistantText,
    finalAssistantCount: parsed.finalAssistantCount
  };
}

const { spawn } = require('child_process');
const broker = require('../interactive-broker');
const { findDshBinary, expandHome, buildDshProviderPatchArgs } = require('./dialects/dsh');

const ACTIVE_DSH_PROCS = new Map(); // sessionId -> proc
const HEADLESS_RUNS = new Map(); // sessionId -> { done, ok, text, error, realSessionId }

function runDshHeadless(agent, { sessionId, cwd, text, onSessionId }) {
  const dshBin = findDshBinary();
  if (!dshBin) {
    return { ok: false, error: 'DeepSeek Harness 桌面端未启动且未找到 dsh CLI' };
  }
  const workdir = broker.resolveAccessibleWorkdir(cwd);
  const patchArgs = buildDshProviderPatchArgs('headless');
  const args = ['--profile', 'headless', ...patchArgs, '--json'];
  if (sessionId) args.push('--session-id', sessionId);
  args.push(text);

  const proc = spawn(dshBin, args, {
    cwd: workdir,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  const initialSid = sessionId || `dsh-pending-${Date.now()}`;
  let activeSid = initialSid;
  const runState = { done: false, ok: false, text: '', error: '', realSessionId: sessionId || '' };
  HEADLESS_RUNS.set(initialSid, runState);

  const getThreadId = () => `${agent.id}:${activeSid}`;
  ACTIVE_DSH_PROCS.set(activeSid, proc);
  broker.startStream(getThreadId(), { label: 'DeepSeek Harness (Headless) 正在执行…' });

  let buf = '';
  let errBuf = '';
  let textBuf = '';
  proc.stdout.on('data', chunk => {
    buf += chunk.toString('utf8');
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const ev = JSON.parse(line);
        const sid = ev.sessionId || ev.session_id || ev.payload?.sessionId;
        if (sid && sid !== activeSid) {
          if (ACTIVE_DSH_PROCS.get(activeSid) === proc) {
            ACTIVE_DSH_PROCS.delete(activeSid);
            broker.endStream(getThreadId());
          }
          activeSid = sid;
          runState.realSessionId = sid;
          HEADLESS_RUNS.set(sid, runState);
          ACTIVE_DSH_PROCS.set(activeSid, proc);
          broker.startStream(getThreadId(), { label: 'DeepSeek Harness 正在执行…' });
          onSessionId?.(sid);
        }
        const t = String(ev.type || '');
        if (/tool/i.test(t) && (ev.name || ev.toolName)) {
          const name = ev.name || ev.toolName;
          broker.updateStream(getThreadId(), s => {
            s.tools.push({ name, summary: String(ev.summary || ev.input || '').slice(0, 100) });
            s.label = `正在执行 ${name}`;
          });
        } else if (ev.delta || ev.text || ev.content) {
          const piece = String(ev.delta || ev.text || (typeof ev.content === 'string' ? ev.content : ''));
          if (piece) {
            textBuf += piece;
            broker.updateStream(getThreadId(), s => {
              s.text += piece;
              s.label = 'DeepSeek 正在生成回复…';
            });
          }
        }
      } catch {
        textBuf += `${line}\n`;
      }
    }
  });
  proc.stderr.on('data', chunk => { errBuf += chunk.toString('utf8'); });
  proc.on('close', code => {
    if (ACTIVE_DSH_PROCS.get(activeSid) === proc) {
      ACTIVE_DSH_PROCS.delete(activeSid);
      broker.endStream(getThreadId());
    }
    if (buf.trim()) {
      try {
        const ev = JSON.parse(buf.trim());
        const piece = String(ev.delta || ev.text || (typeof ev.content === 'string' ? ev.content : ''));
        if (piece) textBuf += piece;
      } catch {
        textBuf += buf.trim();
      }
    }
    runState.done = true;
    runState.ok = code === 0;
    runState.text = textBuf.trim();
    if (code !== 0) {
      runState.error = (errBuf.trim() || textBuf.trim() || `DeepSeek CLI 退出异常 (code ${code})`).slice(0, 360);
      console.error(`[DSH Headless error code=${code}]`, runState.error);
    }
  });
  proc.on('error', err => {
    if (ACTIVE_DSH_PROCS.get(activeSid) === proc) {
      ACTIVE_DSH_PROCS.delete(activeSid);
      broker.endStream(getThreadId());
    }
    runState.done = true;
    runState.ok = false;
    runState.error = `启动 dsh CLI 失败：${err.message}`;
  });

  return { ok: true, sessionId: initialSid, mode: 'headless' };
}

async function isBridgeOnline() {
  try {
    const res = await fetch(`${BRIDGE_URL}/health`, { signal: AbortSignal.timeout(800) });
    if (!res.ok) return false;
    const data = await res.json().catch(() => ({}));
    return Boolean(data.ok && data.hasSessionController);
  } catch {
    return false;
  }
}

async function sendDshPrompt(agent, { sessionId, cwd, text, onSessionId }) {
  const absCwd = expandHome(cwd);
  // 1. Prefer live DeepSeek Harness desktop Cordis Bridge (18791) when desktop app is open
  try {
    const res = await fetch(`${BRIDGE_URL}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, cwd: absCwd, text }),
      signal: AbortSignal.timeout(8000)
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.sessionId) {
      onSessionId?.(data.sessionId);
      return { ok: true, sessionId: data.sessionId, mode: 'desktop' };
    }
    if (!res.ok) {
      console.error(`[DSH Bridge HTTP ${res.status}]`, data.error || 'unknown bridge error');
    }
  } catch (err) {
    console.error('[DSH Bridge unavailable]', err?.message || err);
  }

  // 2. Seamless automatic fallback to official `dsh --profile headless --patch <desktop-overlay> --json`
  return runDshHeadless(agent, { sessionId, cwd: absCwd, text, onSessionId });
}

function cancelDshSession(agent, sessionId) {
  const dshAcp = require('./dsh-acp');
  const threadId = `${agent.id}:${sessionId}`;
  broker.clearInteraction(threadId, 'user_cancelled');
  if (dshAcp.readOnlyClient?.loadedSessions?.has(sessionId)) {
    return dshAcp.readOnlyClient.cancelSession(agent.id, sessionId);
  }
  if (dshAcp.loadedSessions && dshAcp.loadedSessions.has(sessionId)) {
    return dshAcp.cancelSession(agent.id, sessionId);
  }
  const proc = ACTIVE_DSH_PROCS.get(sessionId);
  if (proc) {
    try { proc.kill('SIGTERM'); } catch {}
    ACTIVE_DSH_PROCS.delete(sessionId);
    broker.endStream(threadId);
    return { ok: true };
  }
  broker.endStream(threadId);
  return { ok: false, error: '当前没有活动中的 DeepSeek 任务进程' };
}

function watchDshReply(agent, sessionId, { beforeCount = 0, onProgress, onReply, timeoutMs = 600000 }) {
  const start = Date.now();
  let lastProgress = '';
  let stopped = false;

  const timer = setInterval(() => {
    if (stopped) return;
    const runState = HEADLESS_RUNS.get(sessionId);
    const effectiveSid = (runState && runState.realSessionId) ? runState.realSessionId : sessionId;

    // Fast-finish if headless CLI exited with error or stdout text (never hang 10 min on a dead process!)
    if (runState && runState.done) {
      stopped = true;
      clearInterval(timer);
      HEADLESS_RUNS.delete(sessionId);
      if (runState.realSessionId) HEADLESS_RUNS.delete(runState.realSessionId);
      if (!runState.ok) {
        onReply?.({ text: runState.error || 'DeepSeek CLI 执行失败', done: true, ok: false, error: runState.error, sessionId: effectiveSid });
        return;
      }
      const detailAfter = effectiveSid ? getDshMessages(agent, effectiveSid) : null;
      const finalText = (detailAfter && (detailAfter.finalAssistantCount || 0) > beforeCount && detailAfter.lastFinalAssistantText)
        ? detailAfter.lastFinalAssistantText
        : (runState.text || 'DeepSeek CLI 已执行完成（无输出）。');
      onReply?.({ text: finalText, done: true, ok: true, sessionId: effectiveSid });
      return;
    }

    const detail = getDshMessages(agent, effectiveSid);

    if (detail.waitingAction) {
      const wLabel = `⚠️ ${detail.waitingAction.title}：${detail.waitingAction.detail}`;
      if (wLabel !== lastProgress) {
        lastProgress = wLabel;
        onProgress?.(wLabel);
      }
    } else if (detail.liveProgress?.label && detail.liveProgress.label !== lastProgress) {
      lastProgress = detail.liveProgress.label;
      onProgress?.(lastProgress);
    }

    // Only finish when a genuine non-tool final assistant reply arrives!
    if ((detail.finalAssistantCount || 0) > beforeCount && detail.lastFinalAssistantText) {
      stopped = true;
      clearInterval(timer);
      HEADLESS_RUNS.delete(sessionId);
      onReply?.({ text: detail.lastFinalAssistantText, done: true, ok: true, sessionId: effectiveSid });
      return;
    }

    if (Date.now() - start > timeoutMs) {
      stopped = true;
      clearInterval(timer);
      HEADLESS_RUNS.delete(sessionId);
      const fallback = detail.waitingAction
        ? `DeepSeek Harness 正在等待桌面端权限批准：${detail.waitingAction.detail}`
        : 'DeepSeek Harness 执行超时，请打开桌面端查看详情。';
      onReply?.({ text: fallback, done: true, ok: false, error: fallback });
    }
  }, 1200);

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

async function respondDshNativeWaiting(_agent, { sessionId = '', requestId = '', decision = '', answers = null } = {}) {
  if (!sessionId && !requestId) {
    return { ok: false, resolved: false, error: '缺少 DSH 会话或原生请求标识' };
  }
  try {
    const res = await fetch(`${BRIDGE_URL}/approval`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId,
        requestId,
        decision,
        ...(answers ? { answers } : {})
      }),
      signal: AbortSignal.timeout(5000)
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.ok !== false && data?.resolved !== false) {
      return { ok: true, resolved: true, method: 'dsh_bridge_native', receipt: data };
    }
    return {
      ok: false,
      resolved: false,
      nativeUnsupported: res.status === 404 || res.status === 501,
      error: data?.error || `DSH 桌面桥接不支持原生审批回调 (HTTP ${res.status})`
    };
  } catch (err) {
    return {
      ok: false,
      resolved: false,
      nativeUnsupported: true,
      error: `DSH 桌面桥接不可用：${err?.message || err}`
    };
  }
}

function getDshStatus(agent) {
  const dshAcp = require('./dsh-acp');
  if ((dshAcp.getLifecycleInfo().activeTurns || 0) > 0) return 'running';
  if ((dshAcp.readOnlyClient?.getLifecycleInfo?.().activeTurns || 0) > 0) return 'running';
  const list = listDshSessions(agent, 3);
  return list.some(x => x.status === 'running') ? 'running' : 'idle';
}

module.exports = {
  isBridgeOnline,
  readZstdSession,
  listDshSessions,
  getDshMessages,
  sendDshPrompt,
  respondDshNativeWaiting,
  cancelDshSession,
  watchDshReply,
  getDshStatus
};
