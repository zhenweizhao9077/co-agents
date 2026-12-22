#!/usr/bin/env node
'use strict';

/**
 * Co_Agents Local MCP Server v3 (stdio JSON-RPC 2.0, zero external dependencies)
 * Enables Codex Worker, Codex, Antigravity, DeepSeek Harness, and WorkBuddy to share:
 * - Structured DAG plans, task results, review verdicts, file locks, and handoffs
 * - Orca-inspired Decision Gates (`ask_decision_gate`) & Worktree Checkpoints (`update_checkpoint`)
 *   that sync live to the local Co_Agents Hub while keeping 0 extra orchestration LLM tokens.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const contextEngine = require('./context-engine');
const repoMemory = require('./repo-memory');

const HUB_PORT = Number(process.env.CO_AGENTS_HUB_PORT || 3210);

function resolveDir(dir) {
  return (dir || process.cwd()).replace(/^~/, process.env.HOME || '');
}

function hubRequestJson(method, apiPath, body = null, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const headers = {};
    if (data) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(data);
    }
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: HUB_PORT,
        path: apiPath,
        method,
        headers,
        timeout: timeoutMs
      },
      res => {
        let raw = '';
        res.on('data', c => { raw += c.toString('utf8'); });
        res.on('end', () => {
          let parsed = null;
          try { parsed = raw ? JSON.parse(raw) : {}; } catch { parsed = { raw }; }
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(parsed);
          } else {
            reject(new Error(`Co_Agents Hub HTTP ${res.statusCode}: ${parsed?.error || raw.slice(0, 300)}`));
          }
        });
      }
    );
    req.on('error', err => reject(new Error(`无法连接本机 Co_Agents Hub (127.0.0.1:${HUB_PORT}): ${err.message}`)));
    req.on('timeout', () => {
      try { req.destroy(); } catch {}
      reject(new Error(`请求 Co_Agents Hub 超时 (${timeoutMs}ms): ${method} ${apiPath}`));
    });
    if (data) req.write(data);
    req.end();
  });
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function postHubAsync(apiPath, body) {
  try {
    const data = JSON.stringify(body || {});
    const req = http.request({
      hostname: '127.0.0.1',
      port: HUB_PORT,
      path: apiPath,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data)
      },
      timeout: 2500
    });
    req.on('error', () => {});
    req.on('timeout', () => { try { req.destroy(); } catch {} });
    req.write(data);
    req.end();
  } catch {}
}

function readThreadIdFromTasks(coDir) {
  try {
    const p = path.join(coDir, 'TASKS.json');
    if (fs.existsSync(p)) {
      const obj = JSON.parse(fs.readFileSync(p, 'utf8'));
      return obj?.threadId || null;
    }
  } catch {}
  return null;
}

const TOOLS = [
  {
    name: 'read_team_board',
    description: 'Read the shared .co_agents/BRIEF.md, PLAN.json, TASKS.json, GATES.json, CHECKPOINTS.json, LOCKS.json, REVIEW.json, and HANDOFF.md in a workspace directory.',
    inputSchema: {
      type: 'object',
      properties: {
        workspace: { type: 'string', description: 'Absolute path to the shared task directory' }
      },
      required: ['workspace']
    }
  },
  {
    name: 'submit_plan',
    description: 'Leader tool: submit a structured DAG task plan (.co_agents/PLAN.json) so Co_Agents Hub can fan-out parallel tasks with git worktree isolation.',
    inputSchema: {
      type: 'object',
      properties: {
        workspace: { type: 'string' },
        summary: { type: 'string', description: 'Overall architecture and decomposition summary' },
        tasks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              agentId: { type: 'string' },
              role: { type: 'string' },
              dependsOn: { type: 'array', items: { type: 'string' } },
              readonly: { type: 'boolean' },
              prompt: { type: 'string' }
            },
            required: ['id', 'title', 'agentId', 'prompt']
          }
        }
      },
      required: ['workspace', 'tasks']
    }
  },
  {
    name: 'report_task_result',
    description: 'Worker tool: record structured task completion status, changed files, test result, and concise handoff summary.',
    inputSchema: {
      type: 'object',
      properties: {
        workspace: { type: 'string' },
        taskId: { type: 'string' },
        agent: { type: 'string' },
        status: { type: 'string', enum: ['done', 'blocked', 'failed'] },
        changedFiles: { type: 'array', items: { type: 'string' } },
        testResult: { type: 'string' },
        summary: { type: 'string' }
      },
      required: ['workspace', 'agent', 'summary']
    }
  },
  {
    name: 'ask_decision_gate',
    description: 'Worker tool: open a human-in-the-loop Decision Gate when blocked on an architectural choice, ambiguous requirement, or risky change. Marks the task blocked and alerts the user via Web UI & Lark.',
    inputSchema: {
      type: 'object',
      properties: {
        workspace: { type: 'string' },
        threadId: { type: 'string', description: 'Optional collab threadId (auto-detected from TASKS.json if omitted)' },
        taskId: { type: 'string', description: 'Current step/task ID' },
        agent: { type: 'string', description: 'Requesting agent name or ID' },
        question: { type: 'string', description: 'Concise question requiring human decision' },
        options: { type: 'array', items: { type: 'string' }, description: '2-4 recommended decision options' }
      },
      required: ['workspace', 'question']
    }
  },
  {
    name: 'update_checkpoint',
    description: 'Worker tool: publish a lightweight Worktree/Task status checkpoint (todo | in-progress | in-review | blocked | completed) and 1-2 line progress comment visible on the Hub board.',
    inputSchema: {
      type: 'object',
      properties: {
        workspace: { type: 'string' },
        threadId: { type: 'string', description: 'Optional collab threadId (auto-detected from TASKS.json if omitted)' },
        taskId: { type: 'string' },
        agent: { type: 'string' },
        status: { type: 'string', enum: ['todo', 'in-progress', 'in-review', 'blocked', 'completed'] },
        comment: { type: 'string', description: 'First line: what just happened, where, and next step' }
      },
      required: ['workspace', 'comment']
    }
  },
  {
    name: 'submit_review',
    description: 'Reviewer tool: submit APPROVED or CHANGES_REQUESTED verdict to .co_agents/REVIEW.json for the Build<->Review gate.',
    inputSchema: {
      type: 'object',
      properties: {
        workspace: { type: 'string' },
        reviewer: { type: 'string' },
        verdict: { type: 'string', enum: ['APPROVED', 'CHANGES_REQUESTED'] },
        comments: { type: 'string' }
      },
      required: ['workspace', 'verdict', 'comments']
    }
  },
  {
    name: 'write_handoff',
    description: 'Append a concise handoff summary (<=500 words) to .co_agents/HANDOFF.md for the next agent.',
    inputSchema: {
      type: 'object',
      properties: {
        workspace: { type: 'string', description: 'Absolute path to the shared task directory' },
        agent: { type: 'string', description: 'Your agent name (e.g., Codex Worker, Codex, Antigravity)' },
        summary: { type: 'string', description: 'Concise summary of files changed, interfaces, and next steps' }
      },
      required: ['workspace', 'agent', 'summary']
    }
  },
  {
    name: 'claim_lock',
    description: 'Declare file/directory ownership in .co_agents/LOCKS.json to prevent concurrent edit conflicts.',
    inputSchema: {
      type: 'object',
      properties: {
        workspace: { type: 'string' },
        agent: { type: 'string' },
        paths: { type: 'array', items: { type: 'string' } }
      },
      required: ['workspace', 'agent', 'paths']
    }
  },
  {
    name: 'read_repo_memory',
    description: 'Read shared repository active memory (.co_agents/REPO_MEMORY.md) with line-hash refs (architecture, build/test commands, gotchas, conventions).',
    inputSchema: {
      type: 'object',
      properties: {
        workspace: { type: 'string', description: 'Absolute path to the repository or workspace directory' }
      },
      required: ['workspace']
    }
  },
  {
    name: 'remember_repo_fact',
    description: 'Persist or temporally supersede a shared repository fact in .co_agents/REPO_MEMORY.md across all heterogeneous agents. Matching `key` or `supersedesRef` automatically archives stale conflicting facts.',
    inputSchema: {
      type: 'object',
      properties: {
        workspace: { type: 'string', description: 'Absolute path to the repository or workspace directory' },
        text: { type: 'string', description: 'Concise verified technical fact, command, boundary, or pitfall' },
        section: { type: 'string', enum: ['architecture', 'commands', 'gotchas', 'conventions'], description: 'Target memory block (default: gotchas)' },
        key: { type: 'string', description: 'Optional semantic slot key (e.g. test_cmd, server_port, db_engine) to auto-retire outdated facts on the same slot' },
        supersedesRef: { type: 'string', description: 'Optional line-hash ref (e.g. L3#a1b2) to explicitly supersede' },
        agent: { type: 'string', description: 'Your agent identifier' }
      },
      required: ['workspace', 'text']
    }
  },
  {
    name: 'offload_artifact',
    description: 'Offload bulky tool outputs, test logs, or diffs to .co_agents/artifacts/ and get a compact inline summary + file pointer to keep context lean.',
    inputSchema: {
      type: 'object',
      properties: {
        workspace: { type: 'string' },
        label: { type: 'string', description: 'Short descriptive slug (e.g. test-log, schema-dump)' },
        content: { type: 'string', description: 'Full text payload to offload' },
        ext: { type: 'string', description: 'File extension (default: .md)' }
      },
      required: ['workspace', 'content']
    }
  },
  {
    name: 'delegate_to_agent',
    description: 'Dispatch a task to a sibling local agent managed by Co_Agents Hub (default: codex-personal, e.g., for Codex computer_use desktop operations or specialized Codex workflows). Returns the created threadId and optional initial status.',
    inputSchema: {
      type: 'object',
      properties: {
        agentId: { type: 'string', description: 'Target agent ID in Co_Agents Hub (default: codex-personal; others: codex-worker, dsh, doubaowork, workbuddy)' },
        prompt: { type: 'string', description: 'Clear task prompt, target app/window, expected deliverables, and safety constraints' },
        workspace: { type: 'string', description: 'Optional working directory (defaults to Co_Agents defaultWorkspace)' },
        callerThreadId: { type: 'string', description: 'Optional caller threadId so security audience taint is propagated accurately' },
        waitSeconds: { type: 'number', description: 'Optional seconds (0-45, default 0) to briefly poll for quick completion before returning threadId' }
      },
      required: ['prompt']
    }
  },
  {
    name: 'get_agent_thread',
    description: 'Inspect the live status, recent messages, liveProgress, and waitingAction (e.g., approval prompts) of a delegated Co_Agents Hub thread.',
    inputSchema: {
      type: 'object',
      properties: {
        threadId: { type: 'string', description: 'Thread ID returned by delegate_to_agent (e.g., codex-personal:<uuid>)' },
        tailMessages: { type: 'number', description: 'Number of latest messages to return (default: 6)' }
      },
      required: ['threadId']
    }
  },
  {
    name: 'send_agent_message',
    description: 'Send a follow-up instruction to an existing delegated Co_Agents Hub thread.',
    inputSchema: {
      type: 'object',
      properties: {
        threadId: { type: 'string', description: 'Existing thread ID (e.g., codex-personal:<uuid>)' },
        callerThreadId: { type: 'string', description: 'Optional caller threadId for security taint propagation' },
        prompt: { type: 'string', description: 'Follow-up message or clarification' }
      },
      required: ['threadId', 'prompt']
    }
  },
  {
    name: 'lark_list_chat_members',
    description: 'List known Feishu group members (users and bots) with their open_ids in the specified agent bot namespace. Works through local Co_Agents Hub without shell proxy TLS issues.',
    inputSchema: {
      type: 'object',
      properties: {
        chatId: { type: 'string', description: 'Feishu group chat_id (oc_xxx)' },
        agentId: { type: 'string', description: 'Agent ID whose Feishu bot identity to use (e.g., antigravity, codex-worker, codex-personal, dsh)' },
        profile: { type: 'string', description: 'Optional explicit lark-cli profile name (e.g., co-antigravity)' },
        refresh: { type: 'boolean', description: 'Force refresh from Feishu API if app has im:chat.members:read' }
      },
      required: ['chatId']
    }
  },
  {
    name: 'lark_send_message',
    description: 'Send a message directly to a Feishu group chat (main chat timeline by default, NOT trapped in a thread) as the Agent Feishu bot, automatically resolving `@MemberName` or `mentions[]` into real Feishu @mentions in that bot app namespace. Bypasses Antigravity shell HTTPS_PROXY TLS issues.',
    inputSchema: {
      type: 'object',
      properties: {
        chatId: { type: 'string', description: 'Target Feishu chat_id (oc_xxx)' },
        agentId: { type: 'string', description: 'Agent ID whose Feishu bot should speak (default: antigravity; others: codex-worker, codex-personal, dsh)' },
        profile: { type: 'string', description: 'Optional explicit lark-cli profile name (overrides agentId)' },
        text: { type: 'string', description: 'Plain text message content (inline @Name is auto-converted to real Feishu @mention)' },
        markdown: { type: 'string', description: 'Markdown message content (preferred for formatted summaries/reports; inline @Name is auto-converted to real Feishu @mention)' },
        mentions: { type: 'array', items: { type: 'string' }, description: 'Optional list of member/bot names (e.g. ["Jordan - Codex", "Jordan"]), "all", or verified open_ids to explicitly @mention' },
        asCard: { type: 'boolean', description: 'Send as Card 2.0 interactive card with real <at id=ou_xxx></at> mentions (default: false -> post/text message)' },
        cardTitle: { type: 'string', description: 'Optional card header title when asCard=true' },
        replyToMessageId: { type: 'string', description: 'Optional message_id (om_xxx) to quote-reply; omit to post directly to main group timeline' },
        replyInThread: { type: 'boolean', description: 'Only set true when intentionally replying inside a Feishu topic/thread (default: false)' },
        threadId: { type: 'string', description: 'Optional Hub threadId so the progress card avoids duplicate final output' }
      },
      required: ['chatId']
    }
  }
];

async function handleToolCall(name, args) {
  if (name === 'delegate_to_agent') {
    const agentId = (args?.agentId || 'codex-personal').trim();
    const prompt = String(args?.prompt || '').trim();
    if (!prompt) throw new Error('prompt is required');
    const effDir = args?.workspace ? resolveDir(args.workspace) : resolveDir('');
    const payload = { agentIds: [agentId], prompt, delegatedSubtask: true };
    if (args?.workspace) payload.dir = effDir;
    if (args?.callerThreadId) {
      payload.callerThreadId = String(args.callerThreadId).trim();
    } else if (effDir) {
      const boardCollabId = readThreadIdFromTasks(path.join(effDir, '.co_agents'));
      if (boardCollabId) payload.callerCollabId = boardCollabId;
    }
    const created = await hubRequestJson('POST', '/api/threads', payload, 30000);
    const threadId = created.id;
    const waitSec = Math.max(0, Math.min(45, Number(args?.waitSeconds) || 0));
    let snapshot = null;
    if (threadId && waitSec > 0) {
      const deadline = Date.now() + waitSec * 1000;
      while (Date.now() < deadline) {
        await sleep(2000);
        try {
          snapshot = await hubRequestJson('GET', `/api/threads/${encodeURIComponent(threadId)}`, null, 10000);
          if (snapshot?.status === 'idle' || snapshot?.waitingAction) break;
        } catch {
          break;
        }
      }
    }
    const msgs = Array.isArray(snapshot?.messages) ? snapshot.messages.slice(-4) : [];
    const summary = {
      threadId,
      agentId,
      status: snapshot?.status || created.status || 'running',
      liveProgress: snapshot?.liveProgress || null,
      waitingAction: snapshot?.waitingAction || null,
      latestMessages: msgs
    };
    return { content: [{ type: 'text', text: JSON.stringify(summary, null, 2) }] };
  }

  if (name === 'get_agent_thread') {
    const threadId = String(args?.threadId || '').trim();
    if (!threadId) throw new Error('threadId is required');
    const detail = await hubRequestJson('GET', `/api/threads/${encodeURIComponent(threadId)}`, null, 15000);
    const tail = Math.max(1, Math.min(20, Number(args?.tailMessages) || 6));
    const summary = {
      threadId: detail.id || threadId,
      status: detail.status || 'unknown',
      dir: detail.dir,
      liveProgress: detail.liveProgress || null,
      waitingAction: detail.waitingAction || null,
      messages: Array.isArray(detail.messages) ? detail.messages.slice(-tail) : []
    };
    return { content: [{ type: 'text', text: JSON.stringify(summary, null, 2) }] };
  }

  if (name === 'send_agent_message') {
    const threadId = String(args?.threadId || '').trim();
    const prompt = String(args?.prompt || '').trim();
    if (!threadId || !prompt) throw new Error('threadId and prompt are required');
    const body = { text: prompt, prompt };
    if (args?.callerThreadId) body.callerThreadId = String(args.callerThreadId).trim();
    const res = await hubRequestJson('POST', `/api/threads/${encodeURIComponent(threadId)}/messages`, body, 30000);
    return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
  }

  if (name === 'lark_list_chat_members') {
    const chatId = String(args?.chatId || '').trim();
    if (!chatId) throw new Error('chatId is required');
    const qs = new URLSearchParams();
    if (args?.agentId) qs.set('agentId', String(args.agentId).trim());
    if (args?.profile) qs.set('profile', String(args.profile).trim());
    if (args?.refresh) qs.set('refresh', '1');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const res = await hubRequestJson('GET', `/api/lark/chats/${encodeURIComponent(chatId)}/members${suffix}`, null, 15000);
    return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
  }

  if (name === 'lark_send_message') {
    const chatId = String(args?.chatId || '').trim();
    if (!chatId) throw new Error('chatId is required');
    const payload = {
      chatId,
      agentId: args?.agentId || 'antigravity',
      profile: args?.profile || '',
      text: args?.text || '',
      markdown: args?.markdown || '',
      mentions: Array.isArray(args?.mentions) ? args.mentions : [],
      asCard: Boolean(args?.asCard),
      cardTitle: args?.cardTitle || '',
      replyToMessageId: args?.replyToMessageId || '',
      replyInThread: Boolean(args?.replyInThread),
      threadId: args?.threadId || ''
    };
    if (!payload.text && !payload.markdown) {
      throw new Error('text or markdown is required');
    }
    const res = await hubRequestJson('POST', '/api/lark/send', payload, 20000);
    return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
  }

  const dir = resolveDir(args?.workspace);
  const coDir = path.join(dir, '.co_agents');

  if (name === 'read_team_board') {
    const readIf = f => {
      const p = path.join(coDir, f);
      return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '(none)';
    };
    const out = [
      '=== BRIEF.md ===',
      readIf('BRIEF.md'),
      '\n=== PLAN.json ===',
      readIf('PLAN.json'),
      '\n=== TASKS.json ===',
      readIf('TASKS.json'),
      '\n=== GATES.json ===',
      readIf('GATES.json'),
      '\n=== CHECKPOINTS.json ===',
      readIf('CHECKPOINTS.json'),
      '\n=== LOCKS.json ===',
      readIf('LOCKS.json'),
      '\n=== REVIEW.json ===',
      readIf('REVIEW.json'),
      '\n=== REPO_MEMORY.md ===',
      readIf('REPO_MEMORY.md'),
      '\n=== HANDOFF.md ===',
      readIf('HANDOFF.md')
    ].join('\n');
    return { content: [{ type: 'text', text: out }] };
  }

  if (name === 'read_repo_memory') {
    const info = repoMemory.readRepoMemory(dir);
    if (!info.exists) {
      return { content: [{ type: 'text', text: `No REPO_MEMORY.md found in ${dir} yet.` }] };
    }
    const formatted = info.facts.map(f => `${f.ref} ${f.raw.trim()}`).join('\n');
    return {
      content: [{
        type: 'text',
        text: `=== ${info.memoryPath} (${info.facts.length} active facts) ===\n${info.markdown}\n=== Line-Hash Refs ===\n${formatted}`
      }]
    };
  }

  if (name === 'remember_repo_fact') {
    const r = repoMemory.rememberRepoFact(dir, {
      text: args.text,
      section: args.section || 'gotchas',
      key: args.key || '',
      supersedesRef: args.supersedesRef || '',
      agentId: args.agent || ''
    });
    if (!r.ok) {
      throw new Error(r.error || 'Failed to record repo fact');
    }
    const msg = r.deduplicated
      ? `Fact already present in REPO_MEMORY.md (${r.ref}).`
      : `Recorded in REPO_MEMORY.md [${r.section}] as ${r.ref || 'new fact'}${r.supersededCount ? ` (temporally superseded ${r.supersededCount} stale fact: ${r.supersededRefs.join(', ')})` : ''}.`;
    return { content: [{ type: 'text', text: msg }] };
  }

  if (name === 'offload_artifact') {
    const off = contextEngine.offloadLargeOutput({
      workspaceDir: dir,
      label: args.label || 'mcp-offload',
      content: args.content || '',
      ext: args.ext || '.md',
      thresholdChars: 0 // always offload when explicitly invoked
    });
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          offloaded: off.offloaded,
          relativePath: off.relativePath,
          originalChars: off.originalChars,
          failureSignals: off.failureSignals,
          inlinePointer: off.inlineText
        }, null, 2)
      }]
    };
  }

  fs.mkdirSync(coDir, { recursive: true });

  if (name === 'submit_plan') {
    const p = path.join(coDir, 'PLAN.json');
    const payload = {
      summary: args.summary || '',
      tasks: Array.isArray(args.tasks) ? args.tasks : [],
      updatedAt: new Date().toISOString()
    };
    fs.writeFileSync(p, JSON.stringify(payload, null, 2), 'utf8');
    return { content: [{ type: 'text', text: `Plan saved to ${p} (${payload.tasks.length} tasks).` }] };
  }

  if (name === 'ask_decision_gate') {
    const gatesPath = path.join(coDir, 'GATES.json');
    let gates = [];
    try { gates = JSON.parse(fs.readFileSync(gatesPath, 'utf8')); } catch {}
    if (!Array.isArray(gates)) gates = [];
    const threadId = args.threadId || readThreadIdFromTasks(coDir);
    const gate = {
      gateId: `gate_${Date.now().toString(36)}`,
      threadId: threadId || '',
      taskId: args.taskId || '',
      agent: args.agent || 'worker',
      question: String(args.question || '').trim(),
      options: Array.isArray(args.options) ? args.options.map(String) : [],
      status: 'pending',
      createdAt: new Date().toISOString()
    };
    gates.push(gate);
    fs.writeFileSync(gatesPath, JSON.stringify(gates.slice(-50), null, 2), 'utf8');

    if (threadId) {
      postHubAsync(`/api/threads/${encodeURIComponent(threadId)}/control`, {
        stepId: gate.taskId,
        action: 'open_gate',
        question: gate.question,
        options: gate.options,
        requestedBy: gate.agent
      });
    }
    return {
      content: [{
        type: 'text',
        text: `Decision Gate ${gate.gateId} registered in ${gatesPath}. Pause and end your turn; Co_Agents Hub will notify the user and wake/resume your task once decided.`
      }]
    };
  }

  if (name === 'update_checkpoint') {
    const cpPath = path.join(coDir, 'CHECKPOINTS.json');
    let map = {};
    try { map = JSON.parse(fs.readFileSync(cpPath, 'utf8')); } catch {}
    if (!map || typeof map !== 'object' || Array.isArray(map)) map = {};
    const key = args.taskId || args.agent || 'default';
    const entry = {
      taskId: args.taskId || '',
      agent: args.agent || '',
      status: args.status || 'in-progress',
      comment: String(args.comment || '').trim().slice(0, 500),
      updatedAt: new Date().toISOString()
    };
    map[key] = entry;
    fs.writeFileSync(cpPath, JSON.stringify(map, null, 2), 'utf8');

    const threadId = args.threadId || readThreadIdFromTasks(coDir);
    if (threadId && entry.taskId) {
      postHubAsync(`/api/threads/${encodeURIComponent(threadId)}/control`, {
        stepId: entry.taskId,
        action: 'checkpoint',
        status: entry.status,
        comment: entry.comment
      });
    }
    return { content: [{ type: 'text', text: `Checkpoint updated for ${key} (${entry.status}): ${entry.comment}` }] };
  }

  if (name === 'report_task_result') {
    const resPath = path.join(coDir, 'RESULTS.json');
    let list = [];
    try { list = JSON.parse(fs.readFileSync(resPath, 'utf8')); } catch {}
    if (!Array.isArray(list)) list = [];
    const entry = {
      taskId: args.taskId || '',
      agent: args.agent,
      status: args.status || 'done',
      changedFiles: Array.isArray(args.changedFiles) ? args.changedFiles : [],
      testResult: args.testResult || '',
      summary: args.summary,
      reportedAt: new Date().toISOString()
    };
    list.push(entry);
    fs.writeFileSync(resPath, JSON.stringify(list, null, 2), 'utf8');

    const handoffPath = path.join(coDir, 'HANDOFF.md');
    const filesLine = entry.changedFiles.length ? `- 改动文件: ${entry.changedFiles.join(', ')}\n` : '';
    const testLine = entry.testResult ? `- 验证结果: ${entry.testResult}\n` : '';
    const off = contextEngine.offloadLargeOutput({
      workspaceDir: dir,
      label: `result-${entry.taskId || entry.agent || 'task'}`,
      content: String(entry.summary || ''),
      thresholdChars: 1800,
      inlinePreviewChars: 850
    });
    fs.appendFileSync(
      handoffPath,
      `\n## [${entry.agent}${entry.taskId ? ' · ' + entry.taskId : ''}] (${entry.status}) ${entry.reportedAt}\n${filesLine}${testLine}\n${off.inlineText}\n`,
      'utf8'
    );
    return { content: [{ type: 'text', text: `Task result recorded in ${resPath} and HANDOFF.md${off.offloaded ? ` (full payload offloaded to ${off.relativePath})` : ''}.` }] };
  }

  if (name === 'submit_review') {
    const p = path.join(coDir, 'REVIEW.json');
    const payload = {
      reviewer: args.reviewer || 'Reviewer',
      verdict: String(args.verdict || 'APPROVED').toUpperCase(),
      comments: args.comments || '',
      reviewedAt: new Date().toISOString()
    };
    fs.writeFileSync(p, JSON.stringify(payload, null, 2), 'utf8');
    return { content: [{ type: 'text', text: `Review verdict (${payload.verdict}) saved to ${p}.` }] };
  }

  if (name === 'write_handoff') {
    const p = path.join(coDir, 'HANDOFF.md');
    const off = contextEngine.offloadLargeOutput({
      workspaceDir: dir,
      label: `handoff-${args.agent || 'agent'}`,
      content: String(args.summary || ''),
      thresholdChars: 1800,
      inlinePreviewChars: 850
    });
    const block = `\n## [${args.agent}] ${new Date().toISOString()}\n\n${off.inlineText}\n`;
    fs.appendFileSync(p, block, 'utf8');
    return { content: [{ type: 'text', text: `Handoff recorded in ${p}${off.offloaded ? ` (full output offloaded to ${off.relativePath})` : ''}` }] };
  }

  if (name === 'claim_lock') {
    const p = path.join(coDir, 'LOCKS.json');
    let locks = {};
    try { locks = JSON.parse(fs.readFileSync(p, 'utf8')); } catch {}
    locks[args.agent] = { paths: args.paths, updatedAt: new Date().toISOString() };
    fs.writeFileSync(p, JSON.stringify(locks, null, 2), 'utf8');
    return { content: [{ type: 'text', text: `Locks updated for ${args.agent}: ${args.paths.join(', ')}` }] };
  }

  throw new Error(`Unknown tool: ${name}`);
}

let framingMode = 'ndjson';

function send(msg) {
  const json = JSON.stringify(msg);
  if (framingMode === 'content-length') {
    process.stdout.write(`Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n${json}`);
  } else {
    process.stdout.write(`${json}\n`);
  }
}

async function handleMessage(bodyRaw) {
  let req;
  try {
    req = JSON.parse(bodyRaw);
  } catch {
    return;
  }
  if (!req || typeof req !== 'object') return;
  try {
    if (req.method === 'initialize') {
      const clientVersion = req.params?.protocolVersion || '2024-11-05';
      send({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          protocolVersion: clientVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'co-agents-mcp', version: '3.1.0' }
        }
      });
    } else if (req.method === 'notifications/initialized') {
      // notification: no response required
    } else if (req.method === 'ping') {
      if (req.id !== undefined) send({ jsonrpc: '2.0', id: req.id, result: {} });
    } else if (req.method === 'tools/list') {
      send({ jsonrpc: '2.0', id: req.id, result: { tools: TOOLS } });
    } else if (req.method === 'tools/call') {
      const res = await handleToolCall(req.params?.name, req.params?.arguments);
      send({ jsonrpc: '2.0', id: req.id, result: res });
    } else if (req.id !== undefined) {
      send({ jsonrpc: '2.0', id: req.id, result: {} });
    }
  } catch (err) {
    if (req.id !== undefined) {
      send({
        jsonrpc: '2.0',
        id: req.id,
        error: { code: -32000, message: err?.message || String(err) }
      });
    }
  }
}

if (require.main === module) {
  let buffer = Buffer.alloc(0);
  process.stdin.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length > 0) {
      // Skip leading CR/LF/whitespace between frames
      let firstNonWs = 0;
      while (
        firstNonWs < buffer.length &&
        (buffer[firstNonWs] === 0x20 || buffer[firstNonWs] === 0x09 || buffer[firstNonWs] === 0x0d || buffer[firstNonWs] === 0x0a)
      ) {
        firstNonWs++;
      }
      if (firstNonWs > 0) {
        buffer = buffer.slice(firstNonWs);
        if (buffer.length === 0) break;
      }

      // Detect standard MCP newline-delimited JSON vs legacy Content-Length framing
      if (buffer[0] === 0x7b /* '{' */) {
        const nl = buffer.indexOf(0x0a);
        if (nl === -1) break;
        const line = buffer.slice(0, nl).toString('utf8').trim();
        buffer = buffer.slice(nl + 1);
        framingMode = 'ndjson';
        if (line) handleMessage(line);
        continue;
      }

      const headerEnd = buffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) break;
      const header = buffer.slice(0, headerEnd).toString('utf8');
      const match = header.match(/Content-Length:\s*(\d+)/i);
      if (!match) {
        buffer = buffer.slice(headerEnd + 4);
        continue;
      }
      const len = parseInt(match[1], 10);
      const bodyStart = headerEnd + 4;
      if (buffer.length < bodyStart + len) break;
      const bodyRaw = buffer.slice(bodyStart, bodyStart + len).toString('utf8');
      buffer = buffer.slice(bodyStart + len);
      framingMode = 'content-length';
      handleMessage(bodyRaw);
    }
  });
}

module.exports = { TOOLS, handleToolCall };
