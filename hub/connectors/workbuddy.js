'use strict';

/**
 * WorkBuddy / CodeBuddy Connector
 * - Supports live streaming via `--output-format stream-json --include-partial-messages` into InteractiveBroker
 * - Applies Orca-derived CodeBuddy dialect normalization for Bash stdout/stderr/exitCode
 * - Exposes optional ACP client (`workbuddyAcp`) and instant `cancelWorkBuddySession`
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const broker = require('../interactive-broker');
const { AcpClient } = require('./acp-core');
const { dialect: codebuddyDialect, parseShellStreams } = require('./dialects/workbuddy');

const ACTIVE_WB = new Map(); // runKey -> proc
const DEFAULT_CLI_PATH = '/Applications/WorkBuddy AI.app/Contents/Resources/app.asar.unpacked/cli/dist/codebuddy-lite-wb.mjs';

const workbuddyAcp = new AcpClient({
  agentType: 'workbuddy',
  displayName: 'WorkBuddy',
  dialect: codebuddyDialect,
  initTimeoutMs: 8000,
  resolveLaunch: agentConfig => {
    const cliPath = agentConfig?.cliPath || DEFAULT_CLI_PATH;
    if (!fs.existsSync(cliPath)) return null;
    return {
      command: process.execPath,
      args: [cliPath, '--acp']
    };
  }
});

function safeStat(p) {
  try { return fs.statSync(p); } catch { return null; }
}

function formatShortTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function findWorkBuddyFiles(projectsRoot) {
  const list = [];
  if (!safeStat(projectsRoot)?.isDirectory()) return list;
  for (const proj of fs.readdirSync(projectsRoot)) {
    const pDir = path.join(projectsRoot, proj);
    if (!safeStat(pDir)?.isDirectory()) continue;
    for (const f of fs.readdirSync(pDir)) {
      if (!f.endsWith('.jsonl')) continue;
      const fp = path.join(pDir, f);
      const st = safeStat(fp);
      if (st && st.isFile() && st.size > 0) {
        list.push({ sessionId: f.replace(/\.jsonl$/, ''), proj, fp, st });
      }
    }
  }
  return list.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
}

function parseWorkBuddyJsonl(fp, agentId) {
  const messages = [];
  let cwd = '~';
  let title = '';
  try {
    const raw = fs.readFileSync(fp, 'utf8');
    for (const line of raw.split('\n').filter(Boolean)) {
      try {
        const obj = JSON.parse(line);
        if (obj.cwd) cwd = obj.cwd;
        if (obj.type === 'ai-title' && obj.aiTitle) {
          title = obj.aiTitle;
        }
        const role = obj.role || obj.message?.role || obj.type;
        const content = obj.content || obj.message?.content || obj.text;
        let text = '';
        if (typeof content === 'string') text = content;
        else if (Array.isArray(content)) {
          text = content.map(c => c?.text || (typeof c === 'string' ? c : '')).filter(Boolean).join('\n');
        }
        text = text.replace(/<system-reminder[\s\S]*?<\/system-reminder>/gi, '').trim();
        if (!text) continue;
        if (role === 'user' || role === 'human') {
          messages.push({ from: 'me', text: text.trim().slice(0, 3500), time: obj.timestamp ? formatShortTime(obj.timestamp) : '' });
        } else if (role === 'assistant') {
          messages.push({ from: agentId, text: text.trim().slice(0, 3500), time: obj.timestamp ? formatShortTime(obj.timestamp) : '' });
        }
      } catch {}
    }
  } catch {}
  return { cwd, title, messages };
}

function listWorkBuddySessions(agent, limit = 20) {
  const root = agent.projectsDir || path.join(process.env.HOME || '', '.workbuddy-ai', 'projects');
  return findWorkBuddyFiles(root).slice(0, limit).map(({ sessionId, fp, st }) => {
    const parsed = parseWorkBuddyJsonl(fp, agent.id);
    const firstUser = parsed.messages.find(m => m.from === 'me');
    const lastMsg = parsed.messages[parsed.messages.length - 1];
    return {
      id: `${agent.id}:${sessionId}`,
      rawId: sessionId,
      type: 'single',
      agentIds: [agent.id],
      title: parsed.title || (firstUser ? firstUser.text.slice(0, 28) : `WorkBuddy ${sessionId.slice(0, 8)}`),
      dir: parsed.cwd,
      status: ACTIVE_WB.has(sessionId) ? 'running' : 'idle',
      updatedAt: st.mtime.toISOString(),
      preview: lastMsg ? lastMsg.text.slice(0, 60) : 'WorkBuddy 会话',
      source: 'workbuddy-jsonl'
    };
  });
}

function getWorkBuddyMessages(agent, rawId) {
  const root = agent.projectsDir || path.join(process.env.HOME || '', '.codebuddy', 'projects');
  const hit = findWorkBuddyFiles(root).find(x => x.sessionId === rawId);
  if (!hit) return { dir: '~', messages: [{ from: agent.id, text: '未找到本地会话记录。', time: '' }] };
  const parsed = parseWorkBuddyJsonl(hit.fp, agent.id);
  return { dir: parsed.cwd, messages: parsed.messages.slice(-60) };
}

function runWorkBuddyTask(agent, { prompt, cwd, resumeId, onProgress, onDone }) {
  const cliPath = agent.cliPath || DEFAULT_CLI_PATH;
  const workdir = broker.resolveAccessibleWorkdir(cwd);
  const args = [cliPath, '-p', '--output-format', 'stream-json', '--include-partial-messages'];
  if (resumeId) args.push('-r', resumeId);
  args.push(prompt);

  const proc = spawn(process.execPath, args, {
    cwd: workdir,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let currentSid = resumeId || 'wb-' + Date.now();
  let cancelled = false;
  const threadId = () => `${agent.id}:${currentSid}`;
  const releaseActiveProc = () => {
    if (ACTIVE_WB.get(currentSid) === proc) {
      ACTIVE_WB.delete(currentSid);
      broker.endStream(threadId());
    }
  };
  ACTIVE_WB.set(currentSid, proc);
  broker.startStream(threadId(), { label: 'WorkBuddy 正在执行中…' });

  let out = '';
  let err = '';
  let lineBuf = '';
  let streamedText = '';
  let finalResult = '';
  const seenTools = [];

  proc.stdout.on('data', chunk => {
    if (cancelled) return;
    const s = chunk.toString('utf8');
    out += s;
    lineBuf += s;
    const lines = lineBuf.split('\n');
    lineBuf = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const ev = JSON.parse(trimmed);
        const sid = ev.session_id || ev.sessionId;
        if (sid && sid !== currentSid) {
          releaseActiveProc();
          currentSid = sid;
          ACTIVE_WB.set(currentSid, proc);
          broker.startStream(threadId(), { label: 'WorkBuddy 正在执行中…' });
        }
        if (ev.type === 'result' && (ev.result || ev.text)) {
          finalResult = String(ev.result || ev.text);
        } else if (ev.type === 'assistant' && Array.isArray(ev.message?.content)) {
          for (const block of ev.message.content) {
            if (block.type === 'text' && block.text) {
              streamedText = block.text;
              broker.updateStream(threadId(), st => {
                st.text = streamedText;
                st.label = 'WorkBuddy 正在生成回复…';
              });
              onProgress?.(streamedText.slice(0, 120));
            } else if (block.type === 'tool_use') {
              const tName = block.name || 'tool';
              seenTools.push({ name: tName, summary: JSON.stringify(block.input || {}).slice(0, 100) });
              broker.updateStream(threadId(), st => {
                st.tools.push({ name: tName, summary: JSON.stringify(block.input || {}).slice(0, 100) });
                st.label = `WorkBuddy 正在执行 ${tName}`;
              });
              onProgress?.(`正在执行 ${tName}`);
            }
          }
        } else if (ev.type === 'stream_event' && ev.event?.delta?.text) {
          streamedText += ev.event.delta.text;
          broker.updateStream(threadId(), st => {
            st.text = streamedText;
            st.label = 'WorkBuddy 正在生成回复…';
          });
        } else if (ev.type === 'tool_result' && typeof ev.content === 'string') {
          const parsedShell = parseShellStreams(ev.content);
          if (parsedShell && parsedShell.exitCode !== 0) {
            broker.updateStream(threadId(), st => {
              st.label = `命令退出码 ${parsedShell.exitCode}`;
            });
          }
        }
      } catch {}
    }
  });
  proc.stderr.on('data', c => { err += c.toString('utf8'); });

  proc.on('close', code => {
    releaseActiveProc();
    const combined = (out + '\n' + err).trim();
    if (combined.includes('Authentication required')) {
      return onDone?.({
        code: code ?? 1,
        sessionId: currentSid.startsWith('wb-') ? resumeId : currentSid,
        lastText: 'WorkBuddy CLI 尚未完成登录授权。请在 Mac 终端运行一次：`node "/Applications/WorkBuddy AI.app/Contents/Resources/app.asar.unpacked/cli/dist/codebuddy-lite-wb.mjs"` 并执行 `/login` 完成授权，之后即可永久互通。'
      });
    }
    const reply = finalResult || streamedText;
    if (reply) {
      return onDone?.({
        code: code ?? 0,
        sessionId: currentSid.startsWith('wb-') ? resumeId : currentSid,
        tools: seenTools.length ? seenTools : undefined,
        lastText: String(reply).trim()
      });
    }
    try {
      const parsed = JSON.parse(out.trim());
      const fallback = parsed.result || parsed.text || parsed.content || out.trim();
      return onDone?.({ code: code ?? 0, sessionId: parsed.session_id || parsed.sessionId || resumeId, lastText: String(fallback) });
    } catch {
      return onDone?.({ code: code ?? 0, sessionId: resumeId, lastText: combined.slice(-1500) || 'WorkBuddy 执行完成。' });
    }
  });

  proc.on('error', e => {
    releaseActiveProc();
    onDone?.({ code: 1, sessionId: resumeId, lastText: `WorkBuddy 启动失败: ${e.message}` });
  });

  return {
    cancel() {
      cancelled = true;
      releaseActiveProc();
      try { proc.kill('SIGTERM'); } catch {}
    }
  };
}

function cancelWorkBuddySession(agent, sessionId) {
  const threadId = `${agent.id}:${sessionId}`;
  broker.clearInteraction(threadId, 'user_cancelled');
  const proc = ACTIVE_WB.get(sessionId);
  if (proc) {
    try { proc.kill('SIGTERM'); } catch {}
    ACTIVE_WB.delete(sessionId);
    broker.endStream(threadId);
    return { ok: true };
  }
  broker.endStream(threadId);
  return { ok: false, error: '当前没有活动中的 WorkBuddy 任务进程' };
}

function getWorkBuddyStatus() {
  return ACTIVE_WB.size > 0 || workbuddyAcp.getLifecycleInfo().activeTurns > 0 ? 'running' : 'idle';
}

module.exports = {
  listWorkBuddySessions,
  getWorkBuddyMessages,
  runWorkBuddyTask,
  cancelWorkBuddySession,
  getWorkBuddyStatus,
  workbuddyAcp
};
